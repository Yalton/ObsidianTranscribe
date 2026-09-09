import { MarkdownView, Notice, Plugin, requestUrl, type App } from "obsidian";
import { TranscriptionController, type ActiveEditorProvider } from "./controller";
import type { EditorLike } from "./editor";
import { AudioRecorder } from "./recorder";
import { LocalWhisperSettingTab, type SettingsHost } from "./settings";
import { DEFAULT_SETTINGS, loadSettings } from "./settings-model";
import { ObsidianStatusSink, TranscriptionRecoveryModal } from "./status";
import type { WhisperPluginSettings } from "./types";
import { WhisperClient, type RequestTransport } from "./whisper-client";

const COMMAND_ID = "toggle-local-whisper-transcription";
const COMMAND_NAME = "Start / Stop Voice Transcription";
const RIBBON_ICON = "mic";
const RIBBON_TOOLTIP = "Local Whisper Transcription";

/**
 * Obsidian's requestUrl uploads from the desktop process, so the LAN Whisper
 * server needs no CORS configuration. `throw: false` keeps HTTP error statuses
 * as data, letting WhisperClient map them to its own user-facing messages.
 */
export function createRequestTransport(): RequestTransport {
  return {
    async request(options) {
      const response = await requestUrl({ ...options, throw: false });
      return { status: response.status, text: response.text };
    },
  };
}

/**
 * Adapts a Markdown view to the editor abstraction src/editor.ts inserts
 * through. The view is held rather than its editor because an Obsidian editor
 * belongs to the leaf (tab): switching notes in that tab reuses both the view
 * and the editor and swaps the file into them. Every accessor therefore reads
 * through the live view, so `getDocumentId` reports the file on screen at the
 * moment it is called and a note switch during transcription is detectable.
 */
function createViewEditorAdapter(view: MarkdownView): EditorLike {
  return {
    getCursor: (mode) => view.editor.getCursor(mode),
    replaceRange: (text, from, to) => view.editor.replaceRange(text, from, to),
    getValue: () => view.editor.getValue(),
    getDocumentId: () => view.file?.path,
  };
}

/** The MVP inserts into the active Markdown editor only. */
export function createActiveEditorProvider(app: App): ActiveEditorProvider {
  return {
    getActiveEditor: () => {
      const view = app.workspace.getActiveViewOfType(MarkdownView);
      // Checked rather than just `view ? ... : undefined` so a view without an
      // editor still yields undefined, preserving captureInsertionTarget's
      // `!editor` guard and its clean "No active Markdown editor." notice
      // instead of surfacing a raw TypeError from an always-truthy adapter.
      return view?.editor ? createViewEditorAdapter(view) : undefined;
    },
  };
}

/**
 * Composition root: the only module that touches Obsidian APIs directly. It
 * builds one recorder, client, status sink, and controller, and routes both the
 * command and the ribbon through that single controller.
 */
export default class LocalWhisperPlugin extends Plugin implements SettingsHost {
  // WhisperClient and the settings tab hold this object by reference, so saved
  // settings are committed into it rather than replacing it.
  readonly settings: WhisperPluginSettings = { ...DEFAULT_SETTINGS };
  controller: TranscriptionController | undefined;
  status: ObsidianStatusSink | undefined;

  async onload(): Promise<void> {
    Object.assign(this.settings, loadSettings(await this.loadData()));

    const showNotice = (message: string): void => {
      new Notice(message);
    };
    const writeClipboard = async (text: string): Promise<void> => {
      await navigator.clipboard.writeText(text);
    };

    const statusEl = this.addStatusBarItem();
    const ribbonEl = this.addRibbonIcon(RIBBON_ICON, RIBBON_TOOLTIP, () => {
      void this.toggleTranscription();
    });

    this.status = new ObsidianStatusSink({
      statusEl,
      ribbonEl,
      showNotice,
      writeClipboard,
      openCopyModal: (text) =>
        new TranscriptionRecoveryModal(this.app, text, { copy: writeClipboard, showNotice }).open(),
    });

    this.controller = new TranscriptionController({
      recorder: new AudioRecorder({
        getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
        MediaRecorder: window.MediaRecorder,
        clock: () => new Date(),
      }),
      client: new WhisperClient(this.settings, createRequestTransport()),
      editorProvider: createActiveEditorProvider(this.app),
      recovery: this.status,
      status: this.status,
    });

    this.addCommand({
      id: COMMAND_ID,
      name: COMMAND_NAME,
      callback: () => {
        void this.toggleTranscription();
      },
    });

    this.addSettingTab(new LocalWhisperSettingTab(this, showNotice));
  }

  onunload(): void {
    // Releases the microphone; an upload already in flight cannot be cancelled,
    // so the sinks are made inert instead of left attached to removed UI.
    this.controller?.cancel();
    this.status?.dispose();
  }

  getSettings(): WhisperPluginSettings {
    return this.settings;
  }

  async saveSettings(settings: WhisperPluginSettings): Promise<void> {
    Object.assign(this.settings, settings);
    await this.saveData({ ...this.settings });
  }

  /** The single workflow path shared by the command and the ribbon icon. */
  private async toggleTranscription(): Promise<void> {
    await this.controller?.toggle();
  }
}
