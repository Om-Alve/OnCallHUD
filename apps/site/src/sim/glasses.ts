// The glasses half of the simulation: the plugin's own reducer, run the way runHud in
// apps/plugin/src/main.ts runs it. One AppState, every event through `reduce`, its effects run,
// and one tick timer rescheduled after every event for as long as `nextTickIn` allows. The bridge,
// the socket and the microphone are replaced by the in-page link and a simulated level meter.
import {
  type BoardMessage,
  type ClientMessage,
  VOICE_MAX_PCM_BYTES,
  VOICE_SAMPLE_RATE,
} from "@oncall-hud/protocol";
import { toBase64 } from "../../../plugin/src/audio";
import { nextTickIn, reduce } from "../../../plugin/src/reduce";
import { type AppEvent, type AppState, type Effect, initialState } from "../../../plugin/src/state";
import type { Timers } from "./timers";

/** How often the microphone delivers a chunk, and so a level. */
const MIC_CHUNK_MS = 100;

export interface GlassesLink {
  /** Puts a message on the socket; it is lost when the socket is not open. */
  send(message: ClientMessage): void;
  /** Asks for the board over HTTP, as the plugin does when the socket stays quiet. */
  hydrate(): void;
}

/** A level that moves like speech: two slow waves and a quick flutter, the same every take. */
function speechLevel(chunk: number): number {
  const level =
    0.42 +
    0.2 * Math.sin(chunk * 0.7) +
    0.12 * Math.sin(chunk * 1.9 + 1) +
    0.06 * Math.sin(chunk * 5.3);
  return Math.round(Math.max(0.05, Math.min(0.95, level)) * 100) / 100;
}

export class Glasses {
  state: AppState = initialState(Date.now());
  micOpen = false;
  /** The last board saved for a restart; kept, as the plugin keeps it, but never read here. */
  saved: BoardMessage | null = null;
  private stopped = false;
  private cancelTick: (() => void) | null = null;
  private cancelMic: (() => void) | null = null;
  private micSince = 0;
  /** The length of the finished recording until send_voice takes it. */
  private recordedMs: number | null = null;

  constructor(
    private readonly timers: Timers,
    private readonly link: GlassesLink,
    private readonly changed: () => void,
  ) {
    this.scheduleTick();
  }

  dispatch(event: AppEvent): void {
    if (this.stopped) return;
    const step = reduce(this.state, event, Date.now());
    this.state = step.state;
    for (const effect of step.effects) this.run(effect);
    this.scheduleTick();
    this.changed();
  }

  stop(): void {
    this.stopped = true;
    this.cancelTick?.();
    this.cancelMic?.();
    this.micOpen = false;
  }

  private scheduleTick(): void {
    this.cancelTick?.();
    this.cancelTick = this.timers.set(
      () => this.dispatch({ type: "tick" }),
      nextTickIn(this.state),
    );
  }

  private run(effect: Effect): void {
    switch (effect.type) {
      case "send":
        this.link.send(effect.message);
        return;
      case "hydrate":
        this.link.hydrate();
        return;
      case "persist":
        this.saved = effect.message;
        return;
      case "mic_start":
        this.openMic();
        return;
      case "mic_stop":
      case "disconnect":
        this.closeMic();
        return;
      case "send_voice":
        this.sendVoice(effect.incidentId, effect.take);
        return;
      case "exit":
        // Even Hub would close the plugin; the demo's glasses stay on.
        return;
    }
  }

  private openMic(): void {
    this.micOpen = true;
    this.micSince = Date.now();
    this.recordedMs = null;
    let chunk = 0;
    const feed = () => {
      this.cancelMic = this.timers.set(() => {
        if (!this.micOpen) return;
        chunk += 1;
        feed();
        this.dispatch({ type: "audio_level", level: speechLevel(chunk) });
      }, MIC_CHUNK_MS);
    };
    feed();
  }

  private closeMic(): void {
    if (!this.micOpen) return;
    this.micOpen = false;
    this.recordedMs = Date.now() - this.micSince;
    this.cancelMic?.();
    this.cancelMic = null;
  }

  /** The recording goes out as the plugin sends it: 16-bit PCM at 16 kHz, base64. The simulated
   * microphone records silence of the length the ring was held; the transcriber is scripted. */
  private sendVoice(incidentId: string, take: number): void {
    const ms = this.recordedMs;
    this.recordedMs = null;
    if (ms === null) return;
    const bytes = Math.min(VOICE_MAX_PCM_BYTES, Math.round((ms * VOICE_SAMPLE_RATE) / 1000) * 2);
    const pcm = new Uint8Array(bytes & ~1);
    this.link.send({
      type: "VOICE_TWEAK",
      incidentId,
      take,
      sampleRate: VOICE_SAMPLE_RATE,
      pcmBase64: toBase64(pcm),
    });
  }
}
