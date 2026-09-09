import { describe, expect, it, vi } from "vitest";
import { AudioRecorder, type MediaRecorderConstructor } from "../src/recorder";

class FakeMediaRecorder extends EventTarget {
  static supportedTypes = new Set<string>();
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported(type: string): boolean {
    return FakeMediaRecorder.supportedTypes.has(type);
  }

  readonly mimeType: string;
  readonly start = vi.fn();
  readonly stop = vi.fn();

  constructor(
    _stream: MediaStream,
    options?: MediaRecorderOptions,
  ) {
    super();
    this.mimeType = options?.mimeType ?? "";
    FakeMediaRecorder.instances.push(this);
  }

  emitData(data: Blob): void {
    this.dispatchEvent(new BlobEvent("dataavailable", { data }));
  }

  emitStop(): void {
    this.dispatchEvent(new Event("stop"));
  }

  emitError(): void {
    this.dispatchEvent(new Event("error"));
  }

  static reset(supportedTypes: string[] = []): void {
    FakeMediaRecorder.supportedTypes = new Set(supportedTypes);
    FakeMediaRecorder.instances = [];
  }
}

function createRecorder() {
  FakeMediaRecorder.reset(["audio/webm;codecs=opus"]);
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  const recorder = new AudioRecorder({
    getUserMedia,
    MediaRecorder: FakeMediaRecorder as unknown as MediaRecorderConstructor,
    clock: () => new Date("2026-08-20T17:00:00.000Z"),
  });

  return { recorder, getUserMedia, track };
}

describe("AudioRecorder", () => {
  it("returns captured WebM audio after data and stop events", async () => {
    const { recorder, track } = createRecorder();

    await recorder.start();
    expect(recorder.isRecording()).toBe(true);

    const resultPromise = recorder.stop();
    const fake = FakeMediaRecorder.instances[0];
    fake.emitData(new Blob(["audio"], { type: "audio/webm" }));
    fake.emitStop();

    await expect(resultPromise).resolves.toMatchObject({
      filename: "obsidian-recording-2026-08-20T17-00-00-000Z.webm",
    });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(recorder.isRecording()).toBe(false);
  });

  it("observes a synchronous stop event emitted by MediaRecorder.stop", async () => {
    const { recorder, track } = createRecorder();
    await recorder.start();
    const fake = FakeMediaRecorder.instances[0];
    fake.stop.mockImplementationOnce(() => {
      fake.emitData(new Blob(["audio"], { type: "audio/webm" }));
      fake.emitStop();
    });

    await expect(recorder.stop()).resolves.toMatchObject({ filename: expect.stringMatching(/\.webm$/) });
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("rejects a second start while recording", async () => {
    const { recorder, getUserMedia } = createRecorder();
    await recorder.start();

    await expect(recorder.start()).rejects.toThrow("already in progress");
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it("rejects a second start while microphone access is pending", async () => {
    FakeMediaRecorder.reset(["audio/webm;codecs=opus"]);
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    let resolveMediaStream!: (value: MediaStream) => void;
    const getUserMedia = vi.fn(
      () => new Promise<MediaStream>((resolve) => {
        resolveMediaStream = resolve;
      }),
    );
    const recorder = new AudioRecorder({
      getUserMedia,
      MediaRecorder: FakeMediaRecorder as unknown as MediaRecorderConstructor,
      clock: () => new Date("2026-08-20T17:00:00.000Z"),
    });

    const firstStart = recorder.start();
    const secondStart = recorder.start();

    expect(getUserMedia).toHaveBeenCalledOnce();
    await expect(secondStart).rejects.toThrow("already in progress");
    resolveMediaStream(stream);
    await firstStart;
    recorder.cancel();
  });

  it("releases the microphone and does not start recording when cancelled while start is pending", async () => {
    FakeMediaRecorder.reset(["audio/webm;codecs=opus"]);
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    let resolveMediaStream!: (value: MediaStream) => void;
    const getUserMedia = vi.fn(
      () => new Promise<MediaStream>((resolve) => {
        resolveMediaStream = resolve;
      }),
    );
    const recorder = new AudioRecorder({
      getUserMedia,
      MediaRecorder: FakeMediaRecorder as unknown as MediaRecorderConstructor,
      clock: () => new Date("2026-08-20T17:00:00.000Z"),
    });

    const startPromise = recorder.start();
    recorder.cancel();
    resolveMediaStream(stream);

    await expect(startPromise).rejects.toThrow("Recording was cancelled.");
    expect(track.stop).toHaveBeenCalledOnce();
    expect(FakeMediaRecorder.instances).toHaveLength(0);
    expect(recorder.isRecording()).toBe(false);
  });

  it("rejects stop while idle", async () => {
    const { recorder } = createRecorder();

    await expect(recorder.stop()).rejects.toThrow("No recording is in progress.");
  });

  it("cancels a recording and stops every track exactly once", async () => {
    const { recorder, track } = createRecorder();
    await recorder.start();
    const fake = FakeMediaRecorder.instances[0];

    recorder.cancel();
    fake.emitStop();

    expect(fake.stop).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(recorder.isRecording()).toBe(false);
  });

  it("rejects a pending stop when the recording is cancelled", async () => {
    const { recorder, track } = createRecorder();
    await recorder.start();
    const resultPromise = recorder.stop();
    let rejection: Error | undefined;
    void resultPromise.catch((error: Error) => {
      rejection = error;
    });

    recorder.cancel();
    await Promise.resolve();

    expect(rejection?.message).toBe("Recording was cancelled.");
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("cleans up tracks when the recorder errors", async () => {
    const { recorder, track } = createRecorder();
    await recorder.start();
    const fake = FakeMediaRecorder.instances[0];

    fake.emitError();
    fake.emitStop();

    expect(track.stop).toHaveBeenCalledOnce();
    expect(recorder.isRecording()).toBe(false);
  });

  it("rejects a zero-byte final recording", async () => {
    const { recorder, track } = createRecorder();
    await recorder.start();
    const resultPromise = recorder.stop();
    const fake = FakeMediaRecorder.instances[0];
    fake.emitData(new Blob([], { type: "audio/webm" }));
    fake.emitStop();

    await expect(resultPromise).rejects.toThrow("No audio was captured.");
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it.each([
    [["audio/webm", "audio/ogg;codecs=opus"], "audio/webm", ".webm"],
    [["audio/ogg;codecs=opus"], "audio/ogg;codecs=opus", ".ogg"],
    [[], "", ".bin"],
  ])("selects the preferred supported MIME type %j", async (supportedTypes, mimeType, extension) => {
    const { recorder } = createRecorder();
    FakeMediaRecorder.reset(supportedTypes);

    await recorder.start();
    const fake = FakeMediaRecorder.instances[0];
    expect(fake.mimeType).toBe(mimeType);
    const resultPromise = recorder.stop();
    fake.emitData(new Blob(["audio"], { type: mimeType }));
    fake.emitStop();

    await expect(resultPromise).resolves.toMatchObject({ filename: expect.stringMatching(new RegExp(`\\${extension}$`)) });
  });
});
