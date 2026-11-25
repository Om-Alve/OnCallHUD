import type { Transcriber } from "./ports";

export interface DeepgramConfig {
  apiKey: string;
  model: string;
}

export const DEEPGRAM_LISTEN_URL = "https://api.deepgram.com/v1/listen";
const TIMEOUT_MS = 10_000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

interface ListenResponse {
  results?: { channels?: { alternatives?: { transcript?: string }[] }[] };
}

/** Deepgram's pre-recorded endpoint with the raw PCM as the body; one request per tweak. */
export class DeepgramTranscriber implements Transcriber {
  constructor(
    private readonly config: DeepgramConfig,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  async transcribe(pcm: Uint8Array, sampleRate: number): Promise<string> {
    const query = new URLSearchParams({
      model: this.config.model,
      language: "en",
      // Raw audio has no header, so Deepgram needs the encoding, rate and channel count spelled out.
      encoding: "linear16",
      sample_rate: String(sampleRate),
      channels: "1",
      // Writes "four hundred" as "400" and adds punctuation, so the instruction reads like typed text.
      smart_format: "true",
    });
    const response = await this.fetchImpl(`${DEEPGRAM_LISTEN_URL}?${query}`, {
      method: "POST",
      headers: {
        Authorization: `Token ${this.config.apiKey}`,
        "Content-Type": "application/octet-stream",
      },
      body: new Uint8Array(pcm),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 200);
      throw new Error(`Deepgram answered ${response.status}: ${detail}`);
    }
    const body = (await response.json()) as ListenResponse;
    return body.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? "";
  }
}
