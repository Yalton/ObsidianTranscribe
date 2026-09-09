export interface WhisperPluginSettings {
  apiUrl: string;
  endpoint: string;
  apiToken: string;
  timeoutSeconds: number;
}

export type TranscriptionState = "idle" | "recording" | "transcribing";

/**
 * Notified by the controller on every state transition and every user-facing
 * outcome. Implemented by the Obsidian composition layer (status bar text,
 * ribbon styling, and notices); the controller never touches Obsidian UI
 * classes directly.
 */
export interface StatusSink {
  setState(state: TranscriptionState): void;
  notice(message: string): void;
  error(message: string): void;
}
