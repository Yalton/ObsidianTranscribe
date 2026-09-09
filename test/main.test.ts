import type { App, PluginManifest } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TranscriptionController, type RecorderLike, type TranscriptionClient } from "../src/controller";
import { captureInsertionTarget, type RecoverySink } from "../src/editor";
import LocalWhisperPlugin, { createActiveEditorProvider, createRequestTransport } from "../src/main";
import type { RecordedAudio } from "../src/recorder";
import { LocalWhisperSettingTab } from "../src/settings";
import { DEFAULT_SETTINGS } from "../src/settings-model";
import type { StatusSink, WhisperPluginSettings } from "../src/types";
import {
  MarkdownView,
  Notice,
  requestUrlCalls,
  resetObsidianMock,
  setRequestUrlResponse,
  type Plugin as MockPlugin,
} from "./obsidian";

const clipboardWriteText = vi.fn<(text: string) => Promise<void>>();

function fakeEditor() {
  return {
    getCursor: vi.fn(() => ({ line: 0, ch: 0 })),
    replaceRange: vi.fn(),
    getValue: vi.fn(() => "document contents"),
  };
}

/** Mirrors an Obsidian Markdown view: one editor, whose file can be swapped. */
function fakeView(editor: ReturnType<typeof fakeEditor> = fakeEditor(), path = "Notes/A.md") {
  return { editor, file: { path } as { path: string } | null };
}

function fakeApp(view: { editor: unknown } | null = null) {
  return {
    workspace: {
      getActiveViewOfType: vi.fn((type: unknown) => (type === MarkdownView ? view : null)),
    },
  };
}

async function loadPlugin(storedData?: unknown) {
  const app = fakeApp();
  const plugin = new LocalWhisperPlugin(app as unknown as App, {} as PluginManifest);
  const registry = plugin as unknown as MockPlugin;
  registry.storedData = storedData;
  await plugin.onload();

  return {
    plugin,
    registry,
    statusEl: registry.statusBarItems[0],
    ribbonEl: registry.ribbonIcons[0].el,
    status: plugin.status!,
  };
}

function displaySettings(registry: MockPlugin): HTMLElement {
  const tab = registry.settingTabs[0] as unknown as LocalWhisperSettingTab;
  tab.display();
  return tab.containerEl;
}

function inputFor(containerEl: HTMLElement, name: string): HTMLInputElement {
  const input = containerEl.querySelector<HTMLInputElement>(`[data-setting-name="${name}"] input`);
  if (!input) {
    throw new Error(`No input rendered for setting "${name}".`);
  }
  return input;
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

function blur(input: HTMLInputElement): void {
  input.dispatchEvent(new FocusEvent("blur"));
}

/** Clears the field and types the value one character at a time, as a user does. */
function retype(input: HTMLInputElement, value: string): void {
  typeInto(input, "");
  for (let length = 1; length <= value.length; length += 1) {
    typeInto(input, value.slice(0, length));
  }
}

function recoveryTextArea(): HTMLTextAreaElement | null {
  return document.body.querySelector<HTMLTextAreaElement>("textarea.local-whisper-recovery-text");
}

function copyButton(): HTMLButtonElement {
  const button = Array.from(document.body.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === "Copy transcription",
  );
  if (!button) {
    throw new Error("No copy button rendered.");
  }
  return button;
}

beforeEach(() => {
  resetObsidianMock();
  clipboardWriteText.mockReset();
  clipboardWriteText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: clipboardWriteText },
    configurable: true,
  });
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("LocalWhisperPlugin.onload", () => {
  it("merges saved settings over the defaults", async () => {
    const { plugin } = await loadPlugin({ apiUrl: "http://10.0.0.5:9000", timeoutSeconds: 45 });

    expect(plugin.settings).toEqual({
      apiUrl: "http://10.0.0.5:9000",
      endpoint: DEFAULT_SETTINGS.endpoint,
      apiToken: "",
      timeoutSeconds: 45,
    });
  });

  it("falls back to the defaults when nothing is saved", async () => {
    const { plugin } = await loadPlugin();

    expect(plugin.settings).toEqual(DEFAULT_SETTINGS);
  });

  it("registers a single toggle command", async () => {
    const { registry } = await loadPlugin();

    expect(registry.commands).toHaveLength(1);
    expect(registry.commands[0].id).toBe("toggle-local-whisper-transcription");
    expect(registry.commands[0].name).toBe("Start / Stop Voice Transcription");
  });

  it("adds a single mic ribbon icon", async () => {
    const { registry } = await loadPlugin();

    expect(registry.ribbonIcons).toHaveLength(1);
    expect(registry.ribbonIcons[0].icon).toBe("mic");
    expect(registry.ribbonIcons[0].title).toBe("Local Whisper Transcription");
  });

  it("creates one status bar item and one settings tab", async () => {
    const { registry } = await loadPlugin();

    expect(registry.statusBarItems).toHaveLength(1);
    expect(registry.settingTabs).toHaveLength(1);
    expect(registry.settingTabs[0]).toBeInstanceOf(LocalWhisperSettingTab);
  });

  it("routes the command and the ribbon to the same controller", async () => {
    const { plugin, registry } = await loadPlugin();
    const toggle = vi.spyOn(plugin.controller!, "toggle").mockResolvedValue(undefined);

    registry.commands[0].callback?.();
    registry.ribbonIcons[0].callback(new MouseEvent("click"));

    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("starts with a hidden status bar item", async () => {
    const { statusEl, ribbonEl } = await loadPlugin();

    expect(statusEl.textContent).toBe("");
    expect(statusEl.style.display).toBe("none");
    expect(ribbonEl.classList.contains("local-whisper-recording")).toBe(false);
  });
});

describe("LocalWhisperPlugin.onunload", () => {
  it("cancels the controller so the microphone is released", async () => {
    const { plugin } = await loadPlugin();
    const cancel = vi.spyOn(plugin.controller!, "cancel");

    plugin.onunload();

    expect(cancel).toHaveBeenCalledOnce();
  });

  it("makes the status and recovery sinks inert, except writeClipboard which keeps working", async () => {
    const { plugin, statusEl, ribbonEl, status } = await loadPlugin();
    plugin.onunload();
    Notice.messages.length = 0;

    // A transcription already uploading cannot be cancelled, so it can still
    // report back through these sinks after the plugin is torn down. The
    // clipboard write is the one exception: it is the last no-loss recovery
    // route still reachable once the plugin (and possibly the captured
    // editor) is gone, so it must still actually write.
    status.setState("recording");
    status.notice("Transcription inserted.");
    status.error("Transcription failed.");
    status.showCopyModal("recovered transcription");
    await expect(status.writeClipboard("recovered transcription")).resolves.toBeUndefined();

    expect(Notice.messages).toEqual([]);
    expect(statusEl.textContent).toBe("");
    expect(ribbonEl.classList.contains("local-whisper-recording")).toBe(false);
    expect(recoveryTextArea()).toBeNull();
    expect(clipboardWriteText).toHaveBeenCalledExactlyOnceWith("recovered transcription");
  });
});

describe("ObsidianStatusSink", () => {
  it("shows recording state in the status bar and on the ribbon", async () => {
    const { status, statusEl, ribbonEl } = await loadPlugin();

    status.setState("recording");

    expect(statusEl.textContent).toBe("Recording…");
    expect(statusEl.style.display).toBe("");
    expect(ribbonEl.classList.contains("local-whisper-recording")).toBe(true);
    expect(Notice.messages).toEqual(["Recording started."]);
  });

  it("shows transcribing state without the recording highlight", async () => {
    const { status, statusEl, ribbonEl } = await loadPlugin();

    status.setState("recording");
    status.setState("transcribing");

    expect(statusEl.textContent).toBe("Transcribing…");
    expect(statusEl.style.display).toBe("");
    expect(ribbonEl.classList.contains("local-whisper-recording")).toBe(false);
  });

  it("hides the status bar item again when idle", async () => {
    const { status, statusEl, ribbonEl } = await loadPlugin();

    status.setState("recording");
    status.setState("idle");

    expect(statusEl.textContent).toBe("");
    expect(statusEl.style.display).toBe("none");
    expect(ribbonEl.classList.contains("local-whisper-recording")).toBe(false);
  });

  it("shows notices and errors to the user", async () => {
    const { status } = await loadPlugin();

    status.notice("Transcription inserted.");
    status.error("Whisper server returned HTTP 500.");

    expect(Notice.messages).toEqual(["Transcription inserted.", "Whisper server returned HTTP 500."]);
  });

  it("writes recovered transcriptions to the system clipboard", async () => {
    const { status } = await loadPlugin();

    await status.writeClipboard("recovered transcription");

    expect(clipboardWriteText).toHaveBeenCalledExactlyOnceWith("recovered transcription");
  });

  it("shows an unreachable transcription in a copyable modal", async () => {
    const { status } = await loadPlugin();

    status.showCopyModal("recovered transcription");

    expect(recoveryTextArea()?.value).toBe("recovered transcription");
    expect(recoveryTextArea()?.readOnly).toBe(true);

    copyButton().click();
    await vi.waitFor(() => {
      expect(clipboardWriteText).toHaveBeenCalledExactlyOnceWith("recovered transcription");
    });
  });

  it("reports a failed modal copy instead of losing the transcription", async () => {
    const { status } = await loadPlugin();
    clipboardWriteText.mockRejectedValue(new Error("clipboard unavailable"));

    status.showCopyModal("recovered transcription");
    copyButton().click();

    await vi.waitFor(() => {
      expect(Notice.messages).toHaveLength(1);
    });
    expect(Notice.messages[0]).toContain("manually");
    expect(recoveryTextArea()?.value).toBe("recovered transcription");
  });
});

describe("LocalWhisperSettingTab", () => {
  it("renders the four supported settings with a password token field", async () => {
    const { registry } = await loadPlugin({ apiUrl: "http://10.0.0.5:9000", apiToken: "s3cret-token" });
    const containerEl = displaySettings(registry);

    expect(inputFor(containerEl, "Whisper API URL").value).toBe("http://10.0.0.5:9000");
    expect(inputFor(containerEl, "Endpoint").value).toBe(DEFAULT_SETTINGS.endpoint);
    expect(inputFor(containerEl, "API token").type).toBe("password");
    expect(inputFor(containerEl, "API token").value).toBe("s3cret-token");
    expect(inputFor(containerEl, "Request timeout (seconds)").value).toBe(String(DEFAULT_SETTINGS.timeoutSeconds));
  });

  it("saves a valid change and keeps the settings object the client holds", async () => {
    const { plugin, registry } = await loadPlugin();
    const settingsObject = plugin.settings;
    const containerEl = displaySettings(registry);

    typeInto(inputFor(containerEl, "Whisper API URL"), " http://10.0.0.5:9000 ");

    await vi.waitFor(() => {
      expect(registry.savedData).toHaveLength(1);
    });
    expect(registry.savedData[0]).toEqual({ ...DEFAULT_SETTINGS, apiUrl: "http://10.0.0.5:9000" });
    expect(plugin.settings.apiUrl).toBe("http://10.0.0.5:9000");
    expect(plugin.settings).toBe(settingsObject);
  });

  it("saves the API token without echoing it", async () => {
    const { plugin, registry } = await loadPlugin();
    const containerEl = displaySettings(registry);

    typeInto(inputFor(containerEl, "API token"), "s3cret-token");

    await vi.waitFor(() => {
      expect(registry.savedData).toHaveLength(1);
    });
    expect(plugin.settings.apiToken).toBe("s3cret-token");
    expect(Notice.messages).toEqual([]);
  });

  it.each([
    { name: "Whisper API URL", value: "ftp://10.0.0.5", expected: "API URL must use http or https." },
    { name: "Endpoint", value: "   ", expected: "A non-empty endpoint is required." },
    {
      name: "Request timeout (seconds)",
      value: "not a number",
      expected: "A positive finite timeout is required.",
    },
  ])("rejects an invalid $name without saving or leaking the token", async ({ name, value, expected }) => {
    const { plugin, registry } = await loadPlugin({ apiToken: "s3cret-token" });
    const containerEl = displaySettings(registry);

    const input = inputFor(containerEl, name);
    typeInto(input, value);
    blur(input);

    expect(Notice.messages).toEqual([expected]);
    expect(registry.savedData).toEqual([]);
    expect(plugin.settings).toEqual({ ...DEFAULT_SETTINGS, apiToken: "s3cret-token" });
  });

  it("stays silent while a field is cleared and retyped", async () => {
    const { plugin, registry } = await loadPlugin();
    const containerEl = displaySettings(registry);
    const apiUrl = inputFor(containerEl, "Whisper API URL");

    // Every intermediate value here is invalid; only the last one is not.
    retype(apiUrl, "http://10.0.0.5:9000");

    expect(Notice.messages).toEqual([]);
    blur(apiUrl);
    expect(Notice.messages).toEqual([]);
    await vi.waitFor(() => {
      expect(plugin.settings.apiUrl).toBe("http://10.0.0.5:9000");
    });
  });

  it("reports an invalid field once, when it loses focus", async () => {
    const { plugin, registry } = await loadPlugin();
    const containerEl = displaySettings(registry);
    const endpoint = inputFor(containerEl, "Endpoint");

    retype(endpoint, "  ");
    expect(Notice.messages).toEqual([]);

    blur(endpoint);

    expect(Notice.messages).toEqual(["A non-empty endpoint is required."]);
    expect(registry.savedData).toEqual([]);
    expect(plugin.settings.endpoint).toBe(DEFAULT_SETTINGS.endpoint);
  });

  it("keeps overlapping saves in order so the last keystroke wins", async () => {
    const { plugin, registry } = await loadPlugin();
    const containerEl = displaySettings(registry);
    const timeout = inputFor(containerEl, "Request timeout (seconds)");
    const persisted: number[] = [];
    let delayMs = 20;

    // The first write is slow and the second is instant, so unserialized saves
    // would land in the wrong order and leave the stale value on disk.
    vi.spyOn(plugin, "saveData").mockImplementation(async (data: unknown) => {
      const wait = delayMs;
      delayMs = 0;
      await new Promise((resolve) => setTimeout(resolve, wait));
      persisted.push((data as WhisperPluginSettings).timeoutSeconds);
    });

    typeInto(timeout, "30");
    typeInto(timeout, "300");

    await vi.waitFor(() => {
      expect(persisted).toHaveLength(2);
    });
    expect(persisted).toEqual([30, 300]);
    expect(plugin.settings.timeoutSeconds).toBe(300);
  });
});

describe("createRequestTransport", () => {
  it("sends the request through requestUrl without throwing on error statuses", async () => {
    setRequestUrlResponse({ status: 503, text: "service unavailable" });
    const body = new ArrayBuffer(4);

    const response = await createRequestTransport().request({
      url: "http://10.0.0.5:9000/v1/audio/transcriptions/",
      method: "POST",
      contentType: "multipart/form-data; boundary=abc",
      body,
      headers: { Authorization: "Bearer placeholder-token" },
    });

    expect(response).toEqual({ status: 503, text: "service unavailable" });
    expect(requestUrlCalls).toEqual([
      {
        url: "http://10.0.0.5:9000/v1/audio/transcriptions/",
        method: "POST",
        contentType: "multipart/form-data; boundary=abc",
        body,
        headers: { Authorization: "Bearer placeholder-token" },
        throw: false,
      },
    ]);
  });
});

describe("createActiveEditorProvider", () => {
  it("delegates to the editor of the active Markdown view", () => {
    const editor = fakeEditor();
    const app = fakeApp(fakeView(editor));

    const active = createActiveEditorProvider(app as unknown as App).getActiveEditor()!;

    expect(active.getCursor("from")).toEqual({ line: 0, ch: 0 });
    expect(active.getValue()).toBe("document contents");
    active.replaceRange("text", { line: 0, ch: 0 }, { line: 0, ch: 0 });
    expect(editor.replaceRange).toHaveBeenCalledExactlyOnceWith(
      "text",
      { line: 0, ch: 0 },
      { line: 0, ch: 0 },
    );
    expect(app.workspace.getActiveViewOfType).toHaveBeenCalledExactlyOnceWith(MarkdownView);
  });

  it("reports the file the view is displaying at the moment it is asked", () => {
    const view = fakeView();
    const app = fakeApp(view);

    const active = createActiveEditorProvider(app as unknown as App).getActiveEditor()!;

    expect(active.getDocumentId()).toBe("Notes/A.md");

    // Obsidian reuses the view and its editor across a note switch, swapping
    // only the file; the identity must follow the file, not the instance.
    view.file = { path: "Notes/B.md" };
    expect(active.getDocumentId()).toBe("Notes/B.md");
  });

  it("reports an undefined document for a view with no file", () => {
    const view = fakeView();
    view.file = null;
    const app = fakeApp(view);

    expect(
      createActiveEditorProvider(app as unknown as App).getActiveEditor()!.getDocumentId(),
    ).toBeUndefined();
  });

  it("returns undefined when no Markdown view is active", () => {
    const app = fakeApp(null);

    expect(createActiveEditorProvider(app as unknown as App).getActiveEditor()).toBeUndefined();
  });

  it("returns undefined, not a truthy adapter, when the active view has no editor", () => {
    // MarkdownView.editor is non-optional in obsidian.d.ts, so this is
    // practically unreachable in production. It guards a real contract the
    // fix could otherwise have broken: createViewEditorAdapter's return value
    // is an object and therefore always truthy, so wrapping unconditionally
    // would turn a clean "No active Markdown editor." notice into a raw
    // TypeError once the adapter's methods touched the missing editor.
    const view = fakeView();
    (view as { editor: unknown }).editor = undefined;
    const app = fakeApp(view);

    const provider = createActiveEditorProvider(app as unknown as App);

    expect(provider.getActiveEditor()).toBeUndefined();
    expect(() => captureInsertionTarget(provider.getActiveEditor())).toThrow("No active Markdown editor.");
  });
});

describe("TranscriptionController wired to the real createActiveEditorProvider", () => {
  it("never inserts, and reports the clipboard notice, when the note is switched mid-transcription", async () => {
    // This is the seam the retarget bug actually lived on: a real
    // ActiveEditorProvider (which reads the live view) feeding a real
    // TranscriptionController. Neither editor.test.ts (which fakes the
    // provider) nor the createActiveEditorProvider tests above (which never
    // drive a transcription) exercise this composition; a fake single-editor
    // provider could not express the retarget at all, which is exactly why
    // this bug survived 89 passing tests.
    const editor = fakeEditor();
    const view = fakeView(editor, "Notes/A.md");
    const app = fakeApp(view);
    const editorProvider = createActiveEditorProvider(app as unknown as App);

    const recorder: RecorderLike = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue({
        blob: new Blob(["audio"], { type: "audio/webm" }),
        filename: "recording.webm",
      } satisfies RecordedAudio),
      cancel: vi.fn(),
    };
    const client: TranscriptionClient = {
      // Obsidian reuses the leaf's view and editor and swaps the file into
      // them; simulating that swap here, mid-upload, is what production does
      // while "Transcribing…" is showing.
      transcribe: vi.fn(async () => {
        view.file = { path: "Notes/B.md" };
        return "transcribed text";
      }),
    };
    const recovery: RecoverySink = {
      writeClipboard: vi.fn().mockResolvedValue(undefined),
      showCopyModal: vi.fn(),
    };
    const status: StatusSink = {
      setState: vi.fn(),
      notice: vi.fn(),
      error: vi.fn(),
    };

    const controller = new TranscriptionController({ recorder, client, editorProvider, recovery, status });

    await controller.toggle(); // idle -> recording
    await controller.toggle(); // recording -> transcribing -> idle

    expect(editor.replaceRange).not.toHaveBeenCalled();
    expect(status.notice).toHaveBeenCalledWith(
      "The editor changed, so the transcription was copied to the clipboard.",
    );
    expect(status.notice).not.toHaveBeenCalledWith("Transcription inserted.");
    expect(recovery.writeClipboard).toHaveBeenCalledExactlyOnceWith("transcribed text");
  });
});
