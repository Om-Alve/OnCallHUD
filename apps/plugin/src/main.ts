import { AudioInputSource, waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { VOICE_MAX_PCM_BYTES, VOICE_SAMPLE_RATE } from "@oncall-hud/protocol";
import { parseServerMessage } from "@oncall-hud/protocol/v2";
import { joinPcm, pcmBytes, pcmLevel, toBase64 } from "./audio";
import { parseConfig } from "./config";
import { GlassDriver } from "./glass";
import { toAppEvent } from "./input";
import { textContents } from "./page";
import { readSaved, type WebStorage, writeSaved } from "./persist";
import { nextTickIn, reduce, render } from "./reduce";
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

async function main(): Promise<void> {
  const config = parseConfig(import.meta.env.VITE_SERVER_URL, import.meta.env.VITE_HUD_TOKEN);
  if (!import.meta.env.VITE_HUD_TOKEN) console.warn("[config] VITE_HUD_TOKEN is not set");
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
    onError: (message) => console.warn(`[glass] ${message}`),
  });

  let state = initialState(Date.now());
  let tickTimer: ReturnType<typeof setTimeout> | null = null;

  // One timer, rescheduled after every event for exactly as long as the state allows.
  const scheduleTick = (): void => {
    if (tickTimer !== null) clearTimeout(tickTimer);
    tickTimer = setTimeout(() => dispatch({ type: "tick" }), nextTickIn(state));
  };

  const dispatch = (event: AppEvent): void => {
    const step = reduce(state, event, Date.now());
    state = step.state;
    glass.submit(render(state));
    for (const effect of step.effects) run(effect);
    scheduleTick();
  };

  const socket = new HudSocket({
    url: config.socketUrl,
    protocols: config.socketProtocols,
    onEvent: dispatch,
    onWarning: (message) => console.warn(`[socket] ${message}`),
  });

  const hydrate = async (): Promise<void> => {
    try {
      const response = await fetch(`${config.httpBase}/api/incidents/active`, {
        headers: config.apiHeaders,
      });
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

  const closeMic = (): void => {
    if (chunks === null) return;
    recorded = joinPcm(chunks, VOICE_MAX_PCM_BYTES);
    chunks = null;
    bridge.audioControl(false).catch((error) => {
      console.warn(`[voice] audioControl(false) threw: ${String(error)}`);
    });
  };

  const sendVoice = (incidentId: string): void => {
    const pcm = recorded;
    recorded = null;
    if (pcm === null) return;
    if (import.meta.env.DEV) {
      console.log(`[voice] ${JSON.stringify({ bytes: pcm.length, ms: pcm.length / 32 })}`);
    }
    socket.send({
      type: "VOICE_TWEAK",
      incidentId,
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
        sendVoice(effect.incidentId);
        break;
      case "persist":
        writeSaved(bridge, web, effect.message, Date.now(), (m) => console.warn(`[persist] ${m}`));
        break;
    }
  }

  bridge.onEvenHubEvent((payload) => {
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
  const saved = await readSaved(bridge, web, RESTORE_TIMEOUT_MS, (m) =>
    console.warn(`[restore] ${m}`),
  );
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
}

void main();
