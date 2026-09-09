import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/settings-model";
import type { RecordedAudio } from "../src/recorder";
import { WhisperClient, type RequestTransport, type RequestTransportResponse } from "../src/whisper-client";

function recording(): RecordedAudio {
  return { blob: new Blob(["audio-bytes"], { type: "audio/webm" }), filename: "recording.webm" };
}

function fakeTransport(
  impl: (options: Parameters<RequestTransport["request"]>[0]) => Promise<RequestTransportResponse>,
): RequestTransport & { request: ReturnType<typeof vi.fn> } {
  return { request: vi.fn(impl) };
}

describe("WhisperClient", () => {
  it("sends a single POST with the joined URL, multipart body, and bearer token", async () => {
    const transport = fakeTransport(async () => ({
      status: 200,
      text: JSON.stringify({ text: " spoken words " }),
    }));
    const client = new WhisperClient({ ...DEFAULT_SETTINGS, apiToken: "secret" }, transport);

    const result = await client.transcribe(recording());

    expect(result).toBe(" spoken words ");
    expect(transport.request).toHaveBeenCalledOnce();
    const options = transport.request.mock.calls[0][0];
    expect(options.method).toBe("POST");
    expect(options.url).toBe("http://192.168.50.149:8001/v1/audio/transcriptions/");
    expect(options.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(options.body).toBeInstanceOf(ArrayBuffer);
    expect(options.headers.Authorization).toBe("Bearer secret");
  });

  it("omits the Authorization header when no token is configured", async () => {
    const transport = fakeTransport(async () => ({
      status: 200,
      text: JSON.stringify({ text: "hello" }),
    }));
    const client = new WhisperClient({ ...DEFAULT_SETTINGS, apiToken: "" }, transport);

    await client.transcribe(recording());

    const options = transport.request.mock.calls[0][0];
    expect("Authorization" in options.headers).toBe(false);
  });

  it("never places the API token in a thrown error", async () => {
    const transport = fakeTransport(async () => ({ status: 401, text: "" }));
    const client = new WhisperClient({ ...DEFAULT_SETTINGS, apiToken: "super-secret-token" }, transport);

    let error: Error | undefined;
    try {
      await client.transcribe(recording());
    } catch (thrown) {
      error = thrown as Error;
    }

    expect(error).toBeDefined();
    expect(error?.message.includes("super-secret-token")).toBe(false);
  });

  it.each([401, 403])("reports authentication rejection for HTTP %i", async (status) => {
    const transport = fakeTransport(async () => ({ status, text: "" }));
    const client = new WhisperClient({ ...DEFAULT_SETTINGS, apiToken: "secret" }, transport);

    await expect(client.transcribe(recording())).rejects.toThrow("The Whisper API token was rejected.");
  });

  it("reports the HTTP status for other server errors", async () => {
    const transport = fakeTransport(async () => ({ status: 500, text: "Internal Server Error" }));
    const client = new WhisperClient(DEFAULT_SETTINGS, transport);

    await expect(client.transcribe(recording())).rejects.toThrow("Whisper server returned HTTP 500.");
  });

  it("reports an invalid response for malformed JSON", async () => {
    const transport = fakeTransport(async () => ({ status: 200, text: "not json" }));
    const client = new WhisperClient(DEFAULT_SETTINGS, transport);

    await expect(client.transcribe(recording())).rejects.toThrow("Whisper returned an invalid response.");
  });

  it.each([
    ["{}", "a missing text field"],
    [JSON.stringify({ text: "" }), "an empty text field"],
    [JSON.stringify({ text: "   " }), "a whitespace-only text field"],
    [JSON.stringify({ text: 123 }), "a non-string text field"],
    ["[]", "a JSON array instead of an object"],
    ["null", "a JSON null"],
  ])("reports an invalid response for %s", async (text) => {
    const transport = fakeTransport(async () => ({ status: 200, text }));
    const client = new WhisperClient(DEFAULT_SETTINGS, transport);

    await expect(client.transcribe(recording())).rejects.toThrow("Whisper returned an invalid response.");
  });

  it("reports a connection failure when the transport rejects", async () => {
    const transport = fakeTransport(() => Promise.reject(new Error("ECONNREFUSED")));
    const client = new WhisperClient(DEFAULT_SETTINGS, transport);

    await expect(client.transcribe(recording())).rejects.toThrow("Unable to connect to the Whisper server.");
  });

  it("times out and ignores a late transport failure without an unhandled rejection", async () => {
    vi.useFakeTimers();
    try {
      let rejectRequest!: (error: Error) => void;
      const transport = fakeTransport(
        () =>
          new Promise<RequestTransportResponse>((_resolve, reject) => {
            rejectRequest = reject;
          }),
      );
      const client = new WhisperClient({ ...DEFAULT_SETTINGS, timeoutSeconds: 5 }, transport);

      const pending = client.transcribe(recording());
      const assertion = expect(pending).rejects.toThrow("Whisper request timed out after 5 seconds.");

      await vi.advanceTimersByTimeAsync(5000);
      await assertion;

      // The transport eventually fails after the client already gave up; this must not
      // surface as an unhandled rejection anywhere in the process.
      rejectRequest(new Error("late failure"));
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("times out and ignores a late successful response", async () => {
    vi.useFakeTimers();
    try {
      let resolveRequest!: (response: RequestTransportResponse) => void;
      const transport = fakeTransport(
        () =>
          new Promise<RequestTransportResponse>((resolve) => {
            resolveRequest = resolve;
          }),
      );
      const client = new WhisperClient({ ...DEFAULT_SETTINGS, timeoutSeconds: 5 }, transport);

      const pending = client.transcribe(recording());
      const assertion = expect(pending).rejects.toThrow("Whisper request timed out after 5 seconds.");

      await vi.advanceTimersByTimeAsync(5000);
      await assertion;

      resolveRequest({ status: 200, text: JSON.stringify({ text: "too late" }) });
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
