import {
  AudioInputSource,
  type EvenAppBridge,
  type EvenHubEvent,
  waitForEvenAppBridge,
} from "@evenrealities/even_hub_sdk";
import {
  type AuthRefusal,
  AuthRefusalSchema,
  DEVICE_REVOKED_CLOSE_CODE,
  parseServerMessage,
  VOICE_MAX_PCM_BYTES,
  VOICE_SAMPLE_RATE,
} from "@oncall-hud/protocol";
import { joinPcm, pcmBytes, pcmLevel, toBase64 } from "./audio";
import { type Config, deviceAuth, parseConfig } from "./config";
import { GlassDriver } from "./glass";
import { toAppEvent } from "./input";
import { textContents } from "./page";
import { Pairing, type PairView } from "./pairing";
import {
  forgetDevice,
  readDevice,
  readSaved,
  type StoredDevice,
  type WebStorage,
  writeDevice,
  writeSaved,
} from "./persist";
import { nextTickIn, reduce, render } from "./reduce";
import { renderPair } from "./screens/pair";
import { HudSocket } from "./socket";
import { type AppEvent, type Effect, initialState } from "./state";

const RESTORE_TIMEOUT_MS = 500;

/** The WebView's localStorage, or null where touching it throws (storage disabled). */
function webStorage(): WebStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const warn = (tag: string) => (message: string) => console.warn(`[${tag}] ${message}`);

interface Shell {
  config: Config;
  bridge: EvenAppBridge;
  web: WebStorage | null;
  glass: GlassDriver;
  /** Where the bridge's events go: the pairing screen or the HUD, whichever runs. */
  setInput(handler: (payload: EvenHubEvent) => void): void;
}

/** Shows a pairing code until the owner approves it, and returns the device token. */
async function pair(shell: Shell, refusal: AuthRefusal | null): Promise<StoredDevice> {
  const { config, bridge, glass } = shell;
  let view: PairView = { kind: "asking" };
  const show = () => glass.submit(renderPair(view, refusal, config.ownerPageUrl, Date.now()));
  const pairing = new Pairing({
    httpBase: config.httpBase,
    fetch: (url, init) => fetch(url, init),
    now: Date.now,
    schedule: (fn, ms) => setTimeout(fn, ms),
    cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    show: (next) => {
      view = next;
      show();
    },
    onWarning: warn("pair"),
  });
  shell.setInput((payload) => {
    const event = toAppEvent(payload);
    if (event?.type === "tap") pairing.tap();
    if (event?.type === "double_tap") void bridge.shutDownPageContainer(1);
  });
  // The countdowns on the unreachable and limited screens.
  const ticker = setInterval(() => {
    if (view.kind === "unreachable" || view.kind === "limited") show();
  }, 1000);
  const paired = await pairing.run();
  clearInterval(ticker);
  return { server: config.httpBase, ...paired };
}

/** The HUD for a paired device, until the server refuses its token; resolves with why. */
async function runHud(shell: Shell, stored: StoredDevice): Promise<AuthRefusal> {
  const { config, bridge, web, glass } = shell;
  const auth = deviceAuth(stored.token);
  let refuse: (refusal: AuthRefusal) => void = () => {};
  const refused = new Promise<AuthRefusal>((resolve) => {
    refuse = resolve;
  });

  let state = initialState(Date.now());
  let tickTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  // One timer, rescheduled after every event for exactly as long as the state allows.
  const scheduleTick = (): void => {
    if (tickTimer !== null) clearTimeout(tickTimer);
    tickTimer = setTimeout(() => dispatch({ type: "tick" }), nextTickIn(state));
  };

  const dispatch = (event: AppEvent): void => {
    if (stopped) return;
    const step = reduce(state, event, Date.now());
    state = step.state;
    glass.submit(render(state));
    for (const effect of step.effects) run(effect);
    scheduleTick();
  };

  /** The server's reason in a 401's body; any other answer is not a refusal. */
  const refusalOf = async (response: Response): Promise<AuthRefusal | null> => {
    if (response.status !== 401) return null;
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const parsed = AuthRefusalSchema.safeParse(body?.error);
    return parsed.success ? parsed.data : "unknown_device";
  };

  const stop = (refusal: AuthRefusal): void => {
    if (stopped) return;
    stopped = true;
    if (tickTimer !== null) clearTimeout(tickTimer);
    closeMic();
    socket.close();
    window.removeEventListener("pagehide", closeMic);
    refuse(refusal);
  };

  // A refused upgrade looks like a lost network to the WebSocket API, so after a close the plugin
  // asks over HTTP whether its token is still good.
  const checkDevice = async (): Promise<void> => {
    try {
      const response = await fetch(`${config.httpBase}/api/device`, { headers: auth.apiHeaders });
      const refusal = await refusalOf(response);
      if (refusal !== null) stop(refusal);
    } catch {}
  };

  const socket = new HudSocket({
    url: config.socketUrl,
    protocols: auth.socketProtocols,
    onEvent: dispatch,
    onWarning: warn("socket"),
    onClose: (code) => {
      if (code === DEVICE_REVOKED_CLOSE_CODE) stop("device_revoked");
      else void checkDevice();
    },
  });

  const hydrate = async (): Promise<void> => {
    try {
      const response = await fetch(`${config.httpBase}/api/incidents/active`, {
        headers: auth.apiHeaders,
      });
      const refusal = await refusalOf(response);
      if (refusal !== null) {
        stop(refusal);
        return;
      }
      const parsed = parseServerMessage(await response.json());
      if (parsed.ok) dispatch({ type: "hydrated", message: parsed.message });
      else console.warn(`[hydrate] unexpected body: ${parsed.error}`);
    } catch (error) {
      console.warn(`[hydrate] failed: ${String(error)}`);
    }
  };

  // The recording lives here, outside the reducer: chunks while the microphone is open, then the
  // finished recording until send_voice takes it.
  let chunks: Uint8Array[] | null = null;
  let recorded: Uint8Array | null = null;

  const openMic = (): void => {
    chunks = [];
    recorded = null;
    bridge.audioControl(true, AudioInputSource.Glasses).then(
      (ok) => {
        if (!ok) console.warn("[voice] the glasses microphone did not open");
      },
      (error) => console.warn(`[voice] audioControl(true) threw: ${String(error)}`),
    );
  };

  function closeMic(): void {
    if (chunks === null) return;
    recorded = joinPcm(chunks, VOICE_MAX_PCM_BYTES);
    chunks = null;
    bridge.audioControl(false).catch((error) => {
      console.warn(`[voice] audioControl(false) threw: ${String(error)}`);
    });
  }

  const sendVoice = (incidentId: string, take: number): void => {
    const pcm = recorded;
    recorded = null;
    if (pcm === null) return;
    if (import.meta.env.DEV) {
      console.log(
        `[voice] ${JSON.stringify({ bytes: pcm.length, ms: (pcm.length / 2 / VOICE_SAMPLE_RATE) * 1000 })}`,
      );
    }
    socket.send({
      type: "VOICE_TWEAK",
      incidentId,
      take,
      sampleRate: VOICE_SAMPLE_RATE,
      pcmBase64: toBase64(pcm),
    });
  };

  function run(effect: Effect): void {
    if (import.meta.env.DEV) console.log(`[effect] ${JSON.stringify(effect)}`);
    switch (effect.type) {
      case "send":
        socket.send(effect.message);
        break;
      case "exit":
        void bridge.shutDownPageContainer(1);
        break;
      case "hydrate":
        void hydrate();
        break;
      case "disconnect":
        closeMic();
        socket.close();
        break;
      case "mic_start":
        openMic();
        break;
      case "mic_stop":
        closeMic();
        break;
      case "send_voice":
        sendVoice(effect.incidentId, effect.take);
        break;
      case "persist":
        writeSaved(bridge, web, effect.message, Date.now(), warn("persist"));
        break;
    }
  }

  shell.setInput((payload) => {
    if (payload.audioEvent !== undefined) {
      const pcm = pcmBytes(payload.audioEvent.audioPcm);
      // Chunks that arrive after the stop (the host flushes its buffer) are not part of the take.
      if (pcm === null || chunks === null) return;
      chunks.push(pcm);
      dispatch({ type: "audio_level", level: pcmLevel(pcm) });
      return;
    }
    const event = toAppEvent(payload);
    if (event !== null) dispatch(event);
  });
  // The page can go away without an exit event (the simulator sends none); never leave the
  // microphone open behind it.
  window.addEventListener("pagehide", closeMic);

  // The saved board goes on the lens before the socket starts, so a cold start shows the last
  // incidents at once instead of a connecting screen.
  const saved = await readSaved(bridge, web, RESTORE_TIMEOUT_MS, warn("restore"));
  if (saved === null) {
    glass.submit(render(state));
    scheduleTick();
  } else {
    if (import.meta.env.DEV) {
      const { source, savedAt, message } = saved;
      console.log(`[restore] ${JSON.stringify({ source, savedAt, type: message.type })}`);
    }
    dispatch({ type: "restored", message: saved.message, savedAt: saved.savedAt });
  }
  socket.start();
  return refused;
}

async function main(): Promise<void> {
  const config = parseConfig(import.meta.env.VITE_SERVER_URL);
  const bridge = await waitForEvenAppBridge();
  const web = webStorage();

  const glass = new GlassDriver(bridge, {
    onApplied: (page, via) => {
      if (import.meta.env.DEV) {
        console.log(
          `[page] ${JSON.stringify({ screen: page.screen, via, texts: textContents(page) })}`,
        );
      }
    },
    onError: warn("glass"),
  });

  let input: (payload: EvenHubEvent) => void = () => {};
  bridge.onEvenHubEvent((payload) => input(payload));
  const shell: Shell = {
    config,
    bridge,
    web,
    glass,
    setInput: (handler) => {
      input = handler;
    },
  };

  // A device token from an earlier launch connects at once; without one, or once the server
  // refuses it, the glasses pair, and the board saved under the old token is forgotten.
  let stored = await readDevice(bridge, web, config.httpBase, RESTORE_TIMEOUT_MS, warn("restore"));
  let refusal: AuthRefusal | null = null;
  for (;;) {
    if (stored === null) {
      stored = await pair(shell, refusal);
      writeDevice(bridge, web, stored, warn("persist"));
    }
    refusal = await runHud(shell, stored);
    console.warn(`[auth] the server refused the device token: ${refusal}`);
    forgetDevice(bridge, web, warn("persist"));
    stored = null;
  }
}

void main();
