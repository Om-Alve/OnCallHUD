import { describe, expect, it } from "vitest";
import { DeepgramTranscriber } from "./deepgram";

function scriptedFetch(response: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response;
  };
  return { calls, fetchImpl };
}

describe("DeepgramTranscriber", () => {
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
