import { Modal, type App } from "obsidian";
import type { RecoverySink } from "./editor";
import type { StatusSink, TranscriptionState } from "./types";

const STATUS_TEXT: Record<TranscriptionState, string> = {
  idle: "",
  recording: "Recording…",
  transcribing: "Transcribing…",
};

const RECORDING_CLASS = "local-whisper-recording";
const RECORDING_STARTED_MESSAGE = "Recording started.";
const MODAL_TITLE = "Transcription";
const COPY_BUTTON_LABEL = "Copy transcription";
const COPY_SUCCEEDED_MESSAGE = "Transcription copied to the clipboard.";
const COPY_FAILED_MESSAGE = "Copying failed. Select the transcription above and copy it manually.";

export interface StatusSinkDependencies {
  statusEl: HTMLElement;
  ribbonEl: HTMLElement;
  showNotice: (message: string) => void;
  writeClipboard: (text: string) => Promise<void>;
  openCopyModal: (text: string) => void;
}

/**
 * The plugin's only user-facing output channel: status-bar text, ribbon
 * highlight, notices, and the two no-loss recovery routes. It never receives a
 * settings object, so no token can reach the UI.
 */
export class ObsidianStatusSink implements StatusSink, RecoverySink {
  private currentState: TranscriptionState = "idle";
  private disposed = false;

  constructor(private readonly dependencies: StatusSinkDependencies) {
    this.render();
  }

  setState(state: TranscriptionState): void {
    if (this.disposed) {
      return;
    }

    // The design calls for a notice confirming that recording began; it is
    // raised on the transition only, never on a repeated report of the state.
    const justStartedRecording = state === "recording" && this.currentState !== "recording";
    this.currentState = state;
    this.render();

    if (justStartedRecording) {
      this.dependencies.showNotice(RECORDING_STARTED_MESSAGE);
    }
  }

  notice(message: string): void {
    if (this.disposed) {
      return;
    }

    this.dependencies.showNotice(message);
  }

  error(message: string): void {
    this.notice(message);
  }

  async writeClipboard(text: string): Promise<void> {
    // Unlike the other methods, this keeps working after dispose(): the
    // system clipboard is not plugin-scoped UI, and a transcription that
    // arrives after unload with no valid editor to insert into must still
    // reach the clipboard rather than being silently discarded.
    await this.dependencies.writeClipboard(text);
  }

  showCopyModal(text: string): void {
    if (this.disposed) {
      return;
    }

    this.dependencies.openCopyModal(text);
  }

  /**
   * Called from onunload. A transcription that is already uploading cannot be
   * cancelled, so the controller can still report its outcome through this sink
   * after the plugin has been torn down. From here on every method except
   * writeClipboard is inert, so a detached status element is never written to
   * and no notice or recovery modal appears for a plugin that is no longer
   * loaded. writeClipboard keeps working so a successful transcription is
   * never silently discarded even if the captured editor is also gone.
   */
  dispose(): void {
    this.disposed = true;
  }

  private render(): void {
    const { statusEl, ribbonEl } = this.dependencies;
    const idle = this.currentState === "idle";

    statusEl.textContent = STATUS_TEXT[this.currentState];
    statusEl.style.display = idle ? "none" : "";
    ribbonEl.classList.toggle(RECORDING_CLASS, this.currentState === "recording");
  }
}

export interface RecoveryModalDependencies {
  copy: (text: string) => Promise<void>;
  showNotice: (message: string) => void;
}

/**
 * Last-resort recovery UI, shown only when both insertion and the clipboard
 * failed. The transcription stays readable and selectable on screen so a
 * successful server result is never silently discarded.
 */
export class TranscriptionRecoveryModal extends Modal {
  constructor(
    app: App,
    private readonly text: string,
    private readonly dependencies: RecoveryModalDependencies,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.textContent = MODAL_TITLE;

    const textArea = document.createElement("textarea");
    textArea.className = "local-whisper-recovery-text";
    textArea.readOnly = true;
    textArea.value = this.text;

    const copyButton = document.createElement("button");
    copyButton.textContent = COPY_BUTTON_LABEL;
    copyButton.addEventListener("click", () => {
      void this.copyTranscription();
    });

    this.contentEl.append(textArea, copyButton);
  }

  onClose(): void {
    this.contentEl.replaceChildren();
  }

  private async copyTranscription(): Promise<void> {
    try {
      await this.dependencies.copy(this.text);
      this.dependencies.showNotice(COPY_SUCCEEDED_MESSAGE);
    } catch {
      this.dependencies.showNotice(COPY_FAILED_MESSAGE);
    }
  }
}
