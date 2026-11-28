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
  formatPairingCode,
  parseServerMessage,
  VOICE_MAX_PCM_BYTES,
  VOICE_SAMPLE_RATE,
} from "@oncall-hud/protocol";
import { joinPcm, pcmBytes, pcmLevel, toBase64 } from "./audio";
import {
  type Config,
  deviceAuth,
  isTailscale,
  parseConfig,
  parseServerAddress,
  serverFromLink,
} from "./config";
import { GlassDriver } from "./glass";
import { toAppEvent } from "./input";
import { textContents } from "./page";
import { Pairing, type PairView } from "./pairing";
import {
  forgetDevice,
  forgetServer,
  readDevice,
  readSaved,
  readServer,
  type StoredDevice,
  type WebStorage,
  writeDevice,
  writeSaved,
  writeServer,
} from "./persist";
import { type PhonePage, phonePage } from "./phone";
import { nextTickIn, reduce, render } from "./reduce";
import { renderPair, renderSetup } from "./screens/pair";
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
  bridge: EvenAppBridge;
  web: WebStorage | null;
  glass: GlassDriver;
  phone: PhonePage;
  /** Where the bridge's events go: the setup or pairing screen or the HUD, whichever runs. */
  setInput(handler: (payload: EvenHubEvent) => void): void;
}

/** The server this session talks to. `leave` is the phone's "Change server", which ends the
 * session; it is null in a build packed for one server, which has nothing to change to. */
interface Session {
  config: Config;
  left: AbortSignal;
  leave: (() => void) | null;
}

const whenLeft = (signal: AbortSignal) =>
  new Promise<null>((resolve) => {
    if (signal.aborted) resolve(null);
    else signal.addEventListener("abort", () => resolve(null), { once: true });
  });

/** Where `pnpm dev:server` listens. Only the dev server uses it: a production bundle must not
 * hold an address outside its network whitelist. */
const DEV_SERVER_URL = "http://localhost:8787";

/** The server a build was packed for, or the development default; null in the published build,
 * where the wearer enters it. */
function builtInServer(): Config | null {
  const packed = import.meta.env.VITE_SERVER_URL;
  if (packed !== undefined && packed !== "") return parseConfig(packed);
  return import.meta.env.DEV ? parseConfig(DEV_SERVER_URL) : null;
}

/**
 * The server saved by an earlier launch, or else the one the wearer now enters on the phone while
 * the lens says to look there. `link` is the address of a "#server=" link: it replaces the saved
 * one, and when it is not empty it is entered as typed.
 */
async function chooseServer(shell: Shell, link: string | null): Promise<Config> {
  const { bridge, web, glass, phone } = shell;
  if (link !== null) forgetServer(bridge, web, warn("persist"));
  const saved =
    link === null ? await readServer(bridge, web, RESTORE_TIMEOUT_MS, warn("restore")) : null;
  if (saved !== null) return parseConfig(saved);
  glass.submit(renderSetup());
  shell.setInput((payload) => {
    if (toAppEvent(payload)?.type === "double_tap") void bridge.shutDownPageContainer(1);
  });
  let typed = link === "" ? null : link;
  let error: string | null = null;
  for (;;) {
    const address = parseServerAddress(typed ?? (await phone.askServer(error)));
    typed = null;
    if (address.ok) {
      writeServer(bridge, web, address.origin, warn("persist"));
      return parseConfig(address.origin);
    }
    error = address.error;
  }
}

/** What the phone says while the lens shows the pairing screen. */
function pairingLines(view: PairView, session: Session): string[] {
  const { httpBase, ownerPageUrl } = session.config;
  if (view.kind !== "unreachable") {
    return [`Pairing with ${httpBase}.`, `Approve this code at ${ownerPageUrl}.`];
  }
  const lines = [
    `Cannot reach ${httpBase}.`,
    "Check that the server is running and that Tailscale is on on this phone.",
  ];
  // Only an address the wearer chose can be one this build is not allowed to reach.
  if (session.leave !== null && !isTailscale(httpBase)) {
    lines.push(
      "From the Even Hub store, this app can only reach Tailscale addresses such as my-server.my-tailnet.ts.net, on the default port or 8787.",
    );
  }
  return lines;
}

/** Shows a pairing code until the owner approves it, and returns the device token; null when the
 * wearer left for another server first. */
async function pair(
  shell: Shell,
  session: Session,
  refusal: AuthRefusal | null,
): Promise<StoredDevice | null> {
  const { bridge, glass, phone } = shell;
  const { config } = session;
  let view: PairView = { kind: "asking" };
  const show = () => {
    glass.submit(renderPair(view, refusal, config.ownerPageUrl, Date.now()));
    phone.showServer(
      pairingLines(view, session),
      session.leave,
      view.kind === "code" ? formatPairingCode(view.code) : null,
    );
  };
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
  const paired = await Promise.race([pairing.run(), whenLeft(session.left)]);
  clearInterval(ticker);
  pairing.stop();
  return paired === null ? null : { server: config.httpBase, ...paired };
}

/** Why the HUD ended: the server refused the device token, or the wearer left for another server. */
type HudEnd = AuthRefusal | "left";

/** The HUD for a paired device, until the server refuses its token or the wearer leaves. */
async function runHud(shell: Shell, session: Session, stored: StoredDevice): Promise<HudEnd> {
  const { bridge, web, glass } = shell;
  const { config } = session;
  const auth = deviceAuth(stored.token);
  let end: (why: HudEnd) => void = () => {};
  const ended = new Promise<HudEnd>((resolve) => {
    end = resolve;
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

  const stop = (why: HudEnd): void => {
    if (stopped) return;
    stopped = true;
    if (tickTimer !== null) clearTimeout(tickTimer);
    closeMic();
    socket.close();
    window.removeEventListener("pagehide", closeMic);
    end(why);
  };
  void whenLeft(session.left).then(() => stop("left"));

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
  return ended;
}

async function main(): Promise<void> {
  const packed = builtInServer();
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
    bridge,
    web,
    glass,
    phone: phonePage(document),
    setInput: (handler) => {
      input = handler;
    },
  };

  let link = serverFromLink(window.location.hash);
  for (;;) {
    const leaving = new AbortController();
    const session: Session =
      packed !== null
        ? { config: packed, left: leaving.signal, leave: null }
        : {
            config: await chooseServer(shell, link),
            left: leaving.signal,
            leave: () => leaving.abort(),
          };
    await runSession(shell, session);
    // Only "Change server" ends a session: the next one forgets this server and asks for another.
    link = "";
  }
}

/** Pairs with the session's server when the glasses hold no token for it, then runs the HUD; a
 * refused token is forgotten and paired again. Returns when the wearer leaves for another server. */
async function runSession(shell: Shell, session: Session): Promise<void> {
  const { bridge, web, phone } = shell;
  const { httpBase } = session.config;
  // A device token from an earlier launch connects at once; without one, or once the server
  // refuses it, the glasses pair, and the board saved under the old token is forgotten.
  let stored = await readDevice(bridge, web, httpBase, RESTORE_TIMEOUT_MS, warn("restore"));
  let refusal: AuthRefusal | null = null;
  while (!session.left.aborted) {
    if (stored === null) {
      stored = await pair(shell, session, refusal);
      if (stored === null) return;
      writeDevice(bridge, web, stored, warn("persist"));
    }
    phone.showServer([`Paired with ${httpBase} as ${stored.device.name}.`], session.leave);
    const end = await runHud(shell, session, stored);
    if (end === "left") return;
    refusal = end;
    console.warn(`[auth] the server refused the device token: ${refusal}`);
    forgetDevice(bridge, web, warn("persist"));
    stored = null;
  }
}

void main();
