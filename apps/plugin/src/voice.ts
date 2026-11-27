import { type ServerMessage, VOICE_MAX_RECORDING_MS } from "@oncall-hud/protocol";
import type { Effect, InputEvent } from "./state";
import type { CardNav, CardOf, Lens, Voice } from "./view";

/** A release sooner than this is a slip of the finger, not speech. */
const VOICE_MIN_MS = 400;
/** How long the lens waits for the server's answer: the transcript of a take, then the board
 * showing the revision once the words are sent. An ERROR ends either wait. */
const VOICE_ANSWER_TIMEOUT_MS = 8000;

const VOICE_HINTS = {
  slip: "Too short · hold the ring while you speak",
  cancelled: "Voice tweak cancelled · nothing sent",
  noAnswer: "No answer from the server · hold and speak again",
  lostWhileRecording: "Connection lost · nothing sent",
  lostWhileSending: "Connection lost · hold and speak again",
} as const;

export interface VoiceNav {
  card: CardOf<"ready">;
  effects: Effect[];
}

type ReadyCard = CardOf<"ready">;

function withVoice(card: ReadyCard, voice: Voice): ReadyCard {
  return { ...card, nav: { open: "voice", cursor: card.nav.cursor, voice } };
}

/** The cockpit, optionally with a hint about how the voice screen ended. */
export function toCockpit(card: ReadyCard, hint?: string): ReadyCard {
  const nav: CardNav =
    hint === undefined
      ? { open: "cockpit", cursor: card.nav.cursor }
      : { open: "cockpit", cursor: card.nav.cursor, hint };
  return { ...card, nav };
}

export function startRecording(card: ReadyCard, now: number): ReadyCard {
  return withVoice(card, { kind: "recording", since: now, level: 0 });
}

/** Ends a recording: too short is a slip and sends nothing, otherwise the audio goes out once, to
 * be transcribed. The take is numbered by when it began. */
function finish(card: ReadyCard, since: number, now: number): VoiceNav {
  const heldMs = now - since;
  if (heldMs < VOICE_MIN_MS) return { card: toCockpit(card, VOICE_HINTS.slip), effects: [] };
  return {
    card: withVoice(card, { kind: "transcribing", since: now, take: since, heldMs }),
    effects: [{ type: "send_voice", incidentId: card.incident.incidentId, take: since }],
  };
}

export function voiceInput(
  card: ReadyCard,
  voice: Voice,
  event: InputEvent,
  now: number,
): VoiceNav {
  const stay = { card, effects: [] };
  switch (voice.kind) {
    case "idle":
      if (event.type === "hold_start") return { card: startRecording(card, now), effects: [] };
      if (event.type === "double_tap") return { card: toCockpit(card), effects: [] };
      return stay;
    case "recording":
      if (event.type === "hold_end" || event.type === "tap") return finish(card, voice.since, now);
      if (event.type === "double_tap") {
        return { card: toCockpit(card, VOICE_HINTS.cancelled), effects: [] };
      }
      return stay;
    case "transcribing":
      // The transcript of a take the wearer left is dropped when it arrives.
      if (event.type === "double_tap") {
        return { card: toCockpit(card, VOICE_HINTS.cancelled), effects: [] };
      }
      return stay;
    case "review":
      if (event.type === "tap") {
        const { transcript } = voice;
        const incidentId = card.incident.incidentId;
        return {
          card: withVoice(card, { kind: "sending", since: now, transcript }),
          effects: [
            {
              type: "send",
              message: { type: "TWEAK_TEXT", incidentId, instruction: transcript, via: "voice" },
            },
          ],
        };
      }
      if (event.type === "hold_start") return { card: startRecording(card, now), effects: [] };
      if (event.type === "double_tap") {
        return { card: toCockpit(card, VOICE_HINTS.cancelled), effects: [] };
      }
      return stay;
    case "sending":
      if (event.type === "double_tap") return { card: toCockpit(card), effects: [] };
      return stay;
  }
}

/** The focused card when it is a ready card on its voice screen. */
function voiceCard(lens: Lens): (ReadyCard & { nav: { open: "voice" } }) | null {
  const card = lens.focus;
  if (card === null || card.phase !== "ready" || card.nav.open !== "voice") return null;
  return card as ReadyCard & { nav: { open: "voice" } };
}

function withCard(lens: Lens, card: ReadyCard): Lens {
  return { ...lens, focus: card };
}

/** Time-driven voice changes: the automatic stop at the recording limit and the answer timeout. */
export function advanceVoice(lens: Lens, now: number): { lens: Lens; effects: Effect[] } {
  const card = voiceCard(lens);
  if (card === null) return { lens, effects: [] };
  const { voice } = card.nav;
  if (voice.kind === "recording" && now - voice.since >= VOICE_MAX_RECORDING_MS) {
    const done = finish(card, voice.since, now);
    return { lens: withCard(lens, done.card), effects: done.effects };
  }
  const waiting = voice.kind === "transcribing" || voice.kind === "sending";
  if (waiting && now - voice.since >= VOICE_ANSWER_TIMEOUT_MS) {
    return { lens: withCard(lens, toCockpit(card, VOICE_HINTS.noAnswer)), effects: [] };
  }
  return { lens, effects: [] };
}

/** Ms until the next voice deadline, or null when the voice screen has none. */
export function voiceTickIn(lens: Lens, now: number, frameMs: number): number | null {
  const card = voiceCard(lens);
  if (card === null) return null;
  const { voice } = card.nav;
  if (voice.kind === "recording") {
    return Math.max(0, Math.min(frameMs, voice.since + VOICE_MAX_RECORDING_MS - now));
  }
  if (voice.kind === "transcribing" || voice.kind === "sending") {
    return Math.max(0, voice.since + VOICE_ANSWER_TIMEOUT_MS - now);
  }
  return null;
}

/** The voice screen after the socket dropped: recording stops unsent and a pending answer is given
 * up. Words under review stay: they are already here, and send once the lens is live again. */
export function voiceAfterSocketLoss(lens: Lens): Lens {
  const card = voiceCard(lens);
  if (card === null) return lens;
  switch (card.nav.voice.kind) {
    case "idle":
    case "review":
      return lens;
    case "recording":
      return withCard(lens, toCockpit(card, VOICE_HINTS.lostWhileRecording));
    case "transcribing":
    case "sending":
      return withCard(lens, toCockpit(card, VOICE_HINTS.lostWhileSending));
  }
}

/** Leaves the voice screen, if it is open, for the cockpit. */
export function leaveVoice(lens: Lens): Lens {
  const card = voiceCard(lens);
  return card === null ? lens : withCard(lens, toCockpit(card));
}

/** Shows the words of the take the voice screen is waiting on; any other transcript is late. */
export function withTranscript(
  lens: Lens,
  heard: Extract<ServerMessage, { type: "TRANSCRIPT" }>,
): Lens {
  const card = voiceCard(lens);
  if (card === null || card.incident.incidentId !== heard.incidentId) return lens;
  const { voice } = card.nav;
  if (voice.kind !== "transcribing" || voice.take !== heard.take) return lens;
  return withCard(lens, withVoice(card, { kind: "review", transcript: heard.transcript }));
}

export function withLevel(lens: Lens, level: number): Lens {
  const card = voiceCard(lens);
  if (card === null) return lens;
  const { voice } = card.nav;
  if (voice.kind !== "recording") return lens;
  return withCard(lens, withVoice(card, { ...voice, level }));
}
