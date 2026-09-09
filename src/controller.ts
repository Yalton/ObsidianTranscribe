import {
  captureInsertionTarget,
  insertOrRecover,
  type EditorLike,
  type InsertionRoute,
  type RecoverySink,
} from "./editor";
import type { RecordedAudio } from "./recorder";
import type { StatusSink, TranscriptionState } from "./types";

const MICROPHONE_PERMISSION_MESSAGE =
  "Microphone permission denied. Check Obsidian's Flatpak microphone permission.";
const ALREADY_TRANSCRIBING_MESSAGE = "A transcription is already in progress.";
const GENERIC_FAILURE_MESSAGE = "Transcription failed.";

const INSERTION_NOTICES: Record<InsertionRoute, string> = {
  inserted: "Transcription inserted.",
  clipboard: "The editor changed, so the transcription was copied to the clipboard.",
  modal: "The editor changed. Copy the transcription from the open dialog.",
};

export interface RecorderLike {
  start(): Promise<void>;
  stop(): Promise<RecordedAudio>;
  cancel(): void;
}

export interface TranscriptionClient {
  transcribe(recording: RecordedAudio): Promise<string>;
}

export interface ActiveEditorProvider {
  getActiveEditor(): EditorLike | undefined;
}

export interface TranscriptionControllerDependencies {
  recorder: RecorderLike;
  client: TranscriptionClient;
  editorProvider: ActiveEditorProvider;
  recovery: RecoverySink;
  status: StatusSink;
}

function isNotAllowedError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "NotAllowedError";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : GENERIC_FAILURE_MESSAGE;
}

/**
 * Drives the idle -> recording -> transcribing -> idle workflow. Every
 * dependency arrives injected behind a narrow interface so the state machine
 * is deterministically testable and stays free of Obsidian UI classes; Task 7
 * wires it to the real ribbon, status bar, command, and notices.
 */
export class TranscriptionController {
  private currentState: TranscriptionState = "idle";

  // recorder.start() is awaited while currentState is still "idle" (it only
  // becomes "recording" on success), so the idle check alone cannot tell a
  // truly idle controller apart from one mid-permission-prompt. This flag
  // covers that window: it lets cancel() forward to recorder.cancel() while
  // start() is pending, and lets a second toggle() during that window show
  // the "already in progress" notice instead of re-entering recorder.start()
  // and surfacing its "already in progress" rejection as an error.
  private startInFlight = false;
  private startCancelled = false;

  constructor(private readonly dependencies: TranscriptionControllerDependencies) {}

  get state(): TranscriptionState {
    return this.currentState;
  }

  async toggle(): Promise<void> {
    if (this.startInFlight) {
      this.dependencies.status.notice(ALREADY_TRANSCRIBING_MESSAGE);
      return;
    }

    if (this.currentState === "idle") {
      await this.startRecording();
      return;
    }

    if (this.currentState === "recording") {
      await this.stopAndTranscribe();
      return;
    }

    this.dependencies.status.notice(ALREADY_TRANSCRIBING_MESSAGE);
  }

  /**
   * Safe to call from any state, including idle: releases the microphone and
   * returns to idle whenever a recording is in flight or still starting up
   * (the getUserMedia permission prompt plus device acquisition can take
   * seconds, or hang indefinitely). A transcription already in flight cannot
   * be cancelled (the upload cannot be aborted server-side), so it is left to
   * finish and restore idle on its own.
   */
  cancel(): void {
    if (this.startInFlight) {
      this.startCancelled = true;
      this.dependencies.recorder.cancel();
      return;
    }

    if (this.currentState !== "recording") {
      return;
    }

    this.dependencies.recorder.cancel();
    this.setState("idle");
  }

  private async startRecording(): Promise<void> {
    this.startInFlight = true;
    this.startCancelled = false;
    try {
      await this.dependencies.recorder.start();
      this.setState("recording");
    } catch (error) {
      if (!this.startCancelled) {
        const message = isNotAllowedError(error) ? MICROPHONE_PERMISSION_MESSAGE : describeError(error);
        this.dependencies.status.error(message);
      }
    } finally {
      this.startInFlight = false;
      this.startCancelled = false;
    }
  }

  private async stopAndTranscribe(): Promise<void> {
    // Capture the target before recorder.stop() so a closed/changed editor
    // cancels the recording before any upload, not after.
    let target;
    try {
      target = captureInsertionTarget(this.dependencies.editorProvider.getActiveEditor());
    } catch (error) {
      this.dependencies.recorder.cancel();
      // captureInsertionTarget's error is a generic precondition message; the
      // recording-was-discarded context belongs here, since only this call
      // site knows a just-finished recording is being thrown away.
      this.dependencies.status.error(`${describeError(error)} The recording was discarded.`);
      this.setState("idle");
      return;
    }

    this.setState("transcribing");
    try {
      const recording = await this.dependencies.recorder.stop();
      const text = await this.dependencies.client.transcribe(recording);
      const route = await insertOrRecover(target, text, this.dependencies.recovery);
      this.dependencies.status.notice(INSERTION_NOTICES[route]);
    } catch (error) {
      this.dependencies.status.error(describeError(error));
    } finally {
      this.setState("idle");
    }
  }

  private setState(next: TranscriptionState): void {
    this.currentState = next;
    this.dependencies.status.setState(next);
  }
}
