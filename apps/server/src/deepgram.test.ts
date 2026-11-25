import { describe, expect, it } from "vitest";
import { DeepgramTranscriber } from "./deepgram";

// Trimmed from a real /v1/listen response for the stt-smoke sentence.
const SAMPLE_RESPONSE = {
  metadata: { request_id: "4c2e1f7a", duration: 3.1, channels: 1 },
  results: {
    channels: [
      {
        alternatives: [
          {
            transcript: "Also log a warning to Sentry before returning 400.",
            confidence: 0.99,
            words: [],
          },
        ],
      },
    ],
  },
};

function scriptedFetch(response: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response;
  };
  return { calls, fetchImpl };
}

describe("DeepgramTranscriber", () => {
  it("posts raw linear16 PCM with its rate and reads the first transcript", async () => {
    const { calls, fetchImpl } = scriptedFetch(Response.json(SAMPLE_RESPONSE));
    const transcriber = new DeepgramTranscriber({ apiKey: "dg-key", model: "nova-3" }, fetchImpl);
    const pcm = new Uint8Array([1, 0, 255, 255]);

    expect(await transcriber.transcribe(pcm, 16000)).toBe(
      "Also log a warning to Sentry before returning 400.",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://api.deepgram.com/v1/listen?model=nova-3&language=en&encoding=linear16&sample_rate=16000&channels=1&smart_format=true",
    );
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toEqual({
      Authorization: "Token dg-key",
      "Content-Type": "application/octet-stream",
    });
    expect(Array.from(calls[0]?.init.body as Uint8Array)).toEqual([1, 0, 255, 255]);
  });

  it("returns an empty string when Deepgram heard no words", async () => {
    const silent = { results: { channels: [{ alternatives: [{ transcript: "" }] }] } };
    const { fetchImpl } = scriptedFetch(Response.json(silent));
    const transcriber = new DeepgramTranscriber({ apiKey: "k", model: "nova-3" }, fetchImpl);
    expect(await transcriber.transcribe(new Uint8Array(4), 16000)).toBe("");
  });

  it("throws with the status and the start of the body on an error", async () => {
    const { fetchImpl } = scriptedFetch(
      new Response('{"err_code":"INVALID_AUTH","err_msg":"Invalid credentials."}', {
        status: 401,
      }),
    );
    const transcriber = new DeepgramTranscriber({ apiKey: "bad", model: "nova-3" }, fetchImpl);
    await expect(transcriber.transcribe(new Uint8Array(4), 16000)).rejects.toThrow(
      'Deepgram answered 401: {"err_code":"INVALID_AUTH","err_msg":"Invalid credentials."}',
    );
  });
});
