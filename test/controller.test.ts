import { describe, expect, it, vi } from "vitest";
import {
  TranscriptionController,
  type ActiveEditorProvider,
  type RecorderLike,
  type TranscriptionClient,
} from "../src/controller";
import type { EditorLike, EditorPosition, RecoverySink } from "../src/editor";
import type { RecordedAudio } from "../src/recorder";
import type { StatusSink } from "../src/types";

type Fake<T> = T & Record<keyof T, ReturnType<typeof vi.fn>>;

function fakeStatus(): Fake<StatusSink> {
  return {
    setState: vi.fn(),
    notice: vi.fn(),
    error: vi.fn(),
  } as unknown as Fake<StatusSink>;
}

function recording(): RecordedAudio {
  return { blob: new Blob(["audio"], { type: "audio/webm" }), filename: "recording.webm" };
}

function fakeRecorder(): Fake<RecorderLike> {
  return {
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(recording()),
    cancel: vi.fn(),
  } as unknown as Fake<RecorderLike>;
}

function fakeClient(): Fake<TranscriptionClient> {
  return {
    transcribe: vi.fn().mockResolvedValue("transcribed text"),
  } as unknown as Fake<TranscriptionClient>;
}

function fakeEditor(): Fake<EditorLike> {
  const cursors = { from: { line: 0, ch: 0 }, to: { line: 0, ch: 0 } };
  return {
    getCursor: vi.fn((mode: "from" | "to") => cursors[mode] as EditorPosition),
    replaceRange: vi.fn(),
    getValue: vi.fn(() => "document contents"),
    getDocumentId: vi.fn(() => "Notes/A.md"),
  } as unknown as Fake<EditorLike>;
}

function fakeEditorProvider(editor: EditorLike | undefined): Fake<ActiveEditorProvider> {
  return {
    getActiveEditor: vi.fn(() => editor),
  } as unknown as Fake<ActiveEditorProvider>;
}

function fakeRecovery(): Fake<RecoverySink> {
  return {
    writeClipboard: vi.fn().mockResolvedValue(undefined),
    showCopyModal: vi.fn(),
  } as unknown as Fake<RecoverySink>;
}

function createController(overrides: { editor?: EditorLike | Fake<EditorLike> } = {}) {
  const recorder = fakeRecorder();
  const client = fakeClient();
  const editor = "editor" in overrides ? overrides.editor : fakeEditor();
  const editorProvider = fakeEditorProvider(editor);
  const recovery = fakeRecovery();
  const status = fakeStatus();
  const controller = new TranscriptionController({
    recorder,
    client,
    editorProvider,
    recovery,
    status,
  });

  return { controller, recorder, client, editorProvider, recovery, status };
}

describe("TranscriptionController", () => {
  it("starts recording from idle", async () => {
    const { controller, recorder, status } = createController();

    expect(controller.state).toBe("idle");
    await controller.toggle();

    expect(recorder.start).toHaveBeenCalledOnce();
    expect(controller.state).toBe("recording");
    expect(status.setState).toHaveBeenCalledExactlyOnceWith("recording");
  });

  it("translates a NotAllowedError from recorder.start into a Flatpak-specific message and stays idle", async () => {
    const { controller, recorder, status } = createController();
    const notAllowed = Object.assign(new Error("denied"), { name: "NotAllowedError" });
    recorder.start.mockRejectedValueOnce(notAllowed);

    await controller.toggle();

    expect(controller.state).toBe("idle");
    expect(status.error).toHaveBeenCalledExactlyOnceWith(
      "Microphone permission denied. Check Obsidian's Flatpak microphone permission.",
    );
    expect(status.setState).not.toHaveBeenCalled();
  });

  it("displays the safe message for any other recorder.start failure and stays idle", async () => {
    const { controller, recorder, status } = createController();
    recorder.start.mockRejectedValueOnce(new Error("A recording is already in progress."));

    await controller.toggle();

    expect(controller.state).toBe("idle");
    expect(status.error).toHaveBeenCalledExactlyOnceWith("A recording is already in progress.");
  });

  it("captures the editor target, stops, transcribes, inserts, and returns to idle", async () => {
    const editor = fakeEditor();
    const order: string[] = [];
    editor.getCursor.mockImplementation((mode: "from" | "to") => {
      order.push("getCursor");
      return { line: 0, ch: 0 };
    });
    const { controller, recorder, client, status } = createController({ editor });
    recorder.stop.mockImplementation(async () => {
      order.push("stop");
      return recording();
    });
    client.transcribe.mockImplementation(async () => {
      order.push("transcribe");
      return "hello world";
    });

    await controller.toggle(); // idle -> recording
    await controller.toggle(); // recording -> transcribing -> idle

    expect(order).toEqual(["getCursor", "getCursor", "stop", "transcribe"]);
    expect(editor.replaceRange).toHaveBeenCalledExactlyOnceWith(
      "hello world",
      { line: 0, ch: 0 },
      { line: 0, ch: 0 },
    );
    expect(controller.state).toBe("idle");
    expect(status.setState.mock.calls).toEqual([["recording"], ["transcribing"], ["idle"]]);
    expect(status.notice).toHaveBeenCalledExactlyOnceWith("Transcription inserted.");
  });

  it("shows the clipboard-recovery notice when insertion falls back to the clipboard", async () => {
    const editor = fakeEditor();
    editor.replaceRange.mockImplementation(() => {
      throw new Error("editor is gone");
    });
    const { controller, recovery, status } = createController({ editor });

    await controller.toggle();
    await controller.toggle();

    expect(recovery.writeClipboard).toHaveBeenCalledOnce();
    expect(status.notice).toHaveBeenCalledExactlyOnceWith(
      "The editor changed, so the transcription was copied to the clipboard.",
    );
    expect(controller.state).toBe("idle");
  });

  it("shows the modal-recovery notice when clipboard recovery also fails", async () => {
    const editor = fakeEditor();
    editor.replaceRange.mockImplementation(() => {
      throw new Error("editor is gone");
    });
    const { controller, recovery, status } = createController({ editor });
    recovery.writeClipboard.mockRejectedValueOnce(new Error("clipboard denied"));

    await controller.toggle();
    await controller.toggle();

    expect(recovery.showCopyModal).toHaveBeenCalledOnce();
    expect(status.notice).toHaveBeenCalledExactlyOnceWith(
      "The editor changed. Copy the transcription from the open dialog.",
    );
    expect(controller.state).toBe("idle");
  });

  it("cancels the recording, shows an error, and returns to idle without uploading when there is no active editor", async () => {
    const { controller, recorder, client, status } = createController({ editor: undefined });

    await controller.toggle(); // idle -> recording
    await controller.toggle(); // recording -> missing editor

    expect(recorder.cancel).toHaveBeenCalledOnce();
    expect(recorder.stop).not.toHaveBeenCalled();
    expect(client.transcribe).not.toHaveBeenCalled();
    expect(controller.state).toBe("idle");
    expect(status.error).toHaveBeenCalledExactlyOnceWith("No active Markdown editor. The recording was discarded.");
    expect(status.setState.mock.calls).toEqual([["recording"], ["idle"]]);
  });

  it.each([
    ["recorder.stop", (deps: ReturnType<typeof createController>) => deps.recorder.stop.mockRejectedValueOnce(new Error("Recording failed."))],
    ["client.transcribe", (deps: ReturnType<typeof createController>) => deps.client.transcribe.mockRejectedValueOnce(new Error("Whisper server returned HTTP 500."))],
  ])("shows an error notice and returns to idle when %s fails", async (_label, setup) => {
    const deps = createController();
    setup(deps);

    await deps.controller.toggle();
    await deps.controller.toggle();

    expect(deps.status.error).toHaveBeenCalledOnce();
    expect(deps.controller.state).toBe("idle");
  });

  it("shows an error notice and returns to idle when insertion recovery itself throws", async () => {
    const editor = fakeEditor();
    editor.replaceRange.mockImplementation(() => {
      throw new Error("editor is gone");
    });
    const { controller, recovery, status } = createController({ editor });
    recovery.writeClipboard.mockRejectedValueOnce(new Error("clipboard denied"));
    recovery.showCopyModal.mockImplementation(() => {
      throw new Error("dialog failed");
    });

    await controller.toggle();
    await controller.toggle();

    expect(status.error).toHaveBeenCalledExactlyOnceWith("dialog failed");
    expect(controller.state).toBe("idle");
  });

  it("displays a generic failure message for a non-Error rejection", async () => {
    const { controller, recorder, status } = createController();
    recorder.stop.mockRejectedValueOnce("boom");

    await controller.toggle();
    await controller.toggle();

    expect(status.error).toHaveBeenCalledExactlyOnceWith("Transcription failed.");
    expect(controller.state).toBe("idle");
  });

  it("does not start or upload anything on a second toggle while transcribing, and finishes once the deferred transcription resolves", async () => {
    const { controller, recorder, client, status } = createController();
    let resolveTranscribe!: (text: string) => void;
    client.transcribe.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveTranscribe = resolve;
      }),
    );

    await controller.toggle(); // idle -> recording

    void controller.toggle(); // recording -> transcribing (stop resolves quickly; transcribe is deferred)
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.state).toBe("transcribing");
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(client.transcribe).toHaveBeenCalledOnce();

    await controller.toggle(); // transcribing -> notice only

    expect(recorder.start).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(client.transcribe).toHaveBeenCalledOnce();
    expect(controller.state).toBe("transcribing");
    expect(status.notice).toHaveBeenCalledExactlyOnceWith("A transcription is already in progress.");

    resolveTranscribe("finished text");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(controller.state).toBe("idle");
  });

  it("cancels the recorder and returns to idle without uploading on cancel() while recording", async () => {
    const { controller, recorder, client, status } = createController();

    await controller.toggle(); // idle -> recording
    controller.cancel();

    expect(recorder.cancel).toHaveBeenCalledOnce();
    expect(recorder.stop).not.toHaveBeenCalled();
    expect(client.transcribe).not.toHaveBeenCalled();
    expect(controller.state).toBe("idle");
    expect(status.setState.mock.calls).toEqual([["recording"], ["idle"]]);
  });

  it("does nothing when cancel() is called while idle", () => {
    const { controller, recorder, status } = createController();

    controller.cancel();

    expect(recorder.cancel).not.toHaveBeenCalled();
    expect(status.setState).not.toHaveBeenCalled();
    expect(controller.state).toBe("idle");
  });

  it("forwards cancel() to recorder.cancel() while recorder.start() is still pending, settling at idle without an error notice", async () => {
    const { controller, recorder, status } = createController();
    let rejectStart!: (error: Error) => void;
    recorder.start.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectStart = reject;
      }),
    );

    const togglePromise = controller.toggle(); // idle -> starting (recorder.start() pending)
    controller.cancel();

    expect(recorder.cancel).toHaveBeenCalledOnce();
    expect(controller.state).toBe("idle");

    // Mirrors how AudioRecorder.start() actually rejects once cancelRequested
    // is observed after getUserMedia resolves.
    rejectStart(new Error("Recording was cancelled."));
    await togglePromise;

    expect(controller.state).toBe("idle");
    expect(status.error).not.toHaveBeenCalled();
    expect(status.setState).not.toHaveBeenCalled();
  });

  it("shows the already-in-progress notice on a second toggle while recorder.start() is still pending, without starting a second recording", async () => {
    const { controller, recorder, status } = createController();
    let resolveStart!: () => void;
    recorder.start.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      }),
    );

    const firstToggle = controller.toggle(); // idle -> starting (recorder.start() pending)
    await controller.toggle(); // second toggle while starting

    expect(recorder.start).toHaveBeenCalledOnce();
    expect(status.notice).toHaveBeenCalledExactlyOnceWith("A transcription is already in progress.");
    expect(controller.state).toBe("idle");

    resolveStart();
    await firstToggle;

    expect(controller.state).toBe("recording");
  });
});
