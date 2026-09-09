import { PluginSettingTab, Setting, type Plugin, type TextComponent } from "obsidian";
import { DEFAULT_SETTINGS, validateSettings } from "./settings-model";
import type { WhisperPluginSettings } from "./types";

const INVALID_VALUE_MESSAGE = "That setting value is invalid.";
const SAVE_FAILED_MESSAGE = "The settings could not be saved.";

export interface SettingsHost {
  getSettings(): WhisperPluginSettings;
  saveSettings(settings: WhisperPluginSettings): Promise<void>;
}

/**
 * Renders the four supported settings. Each edit is validated on its own copy
 * of the settings, so an invalid entry is reported and discarded instead of
 * being persisted. Validation messages describe the rule rather than the value,
 * which keeps the API token out of every notice.
 */
export class LocalWhisperSettingTab extends PluginSettingTab {
  private pendingSave: Promise<void> = Promise.resolve();

  constructor(
    private readonly host: Plugin & SettingsHost,
    private readonly showNotice: (message: string) => void,
  ) {
    super(host.app, host);
  }

  display(): void {
    const settings = this.host.getSettings();
    this.containerEl.replaceChildren();

    new Setting(this.containerEl)
      .setName("Whisper API URL")
      .setDesc("Base URL of the Whisper server on your network.")
      .addText((text) => {
        text.setPlaceholder(DEFAULT_SETTINGS.apiUrl).setValue(settings.apiUrl);
        this.bind(text, (value) => ({ apiUrl: value.trim() }));
      });

    new Setting(this.containerEl)
      .setName("Endpoint")
      .setDesc("Transcription path appended to the API URL.")
      .addText((text) => {
        text.setPlaceholder(DEFAULT_SETTINGS.endpoint).setValue(settings.endpoint);
        this.bind(text, (value) => ({ endpoint: value.trim() }));
      });

    new Setting(this.containerEl)
      .setName("API token")
      .setDesc("Sent as a bearer token. Leave empty if the server does not require one.")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(settings.apiToken);
        this.bind(text, (value) => ({ apiToken: value.trim() }));
      });

    new Setting(this.containerEl)
      .setName("Request timeout (seconds)")
      .setDesc("How long to wait for a transcription before giving up.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.setPlaceholder(String(DEFAULT_SETTINGS.timeoutSeconds)).setValue(String(settings.timeoutSeconds));
        this.bind(text, (value) => ({ timeoutSeconds: Number(value) }));
      });
  }

  /**
   * Obsidian wires onChange to the input event, so it fires on every keystroke.
   * A valid value is therefore saved as soon as it is typed, but the validation
   * notice waits until the field loses focus: clearing a field to retype it
   * passes through many invalid intermediate values, and reporting each one
   * would stack a notice per character.
   */
  private bind(text: TextComponent, read: (value: string) => Partial<WhisperPluginSettings>): void {
    text.onChange((value) => this.commit(read(value)));
    text.inputEl.addEventListener("blur", () => this.report(read(text.inputEl.value)));
  }

  private commit(change: Partial<WhisperPluginSettings>): void {
    const next = { ...this.host.getSettings(), ...change };
    if (this.validationError(next)) {
      return;
    }

    // Chained so that two saves started a keystroke apart cannot overlap or
    // land out of order, leaving a stale value on disk.
    this.pendingSave = this.pendingSave
      .then(() => this.host.saveSettings(next))
      .catch(() => this.showNotice(SAVE_FAILED_MESSAGE));
  }

  private report(change: Partial<WhisperPluginSettings>): void {
    const message = this.validationError({ ...this.host.getSettings(), ...change });
    if (message) {
      this.showNotice(message);
    }
  }

  private validationError(settings: WhisperPluginSettings): string | undefined {
    try {
      validateSettings(settings);
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : INVALID_VALUE_MESSAGE;
    }
  }
}
