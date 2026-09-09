import type { WhisperPluginSettings } from "./types";

export const DEFAULT_SETTINGS: WhisperPluginSettings = {
  apiUrl: "http://192.168.50.149:8001",
  endpoint: "/v1/audio/transcriptions/",
  apiToken: "",
  timeoutSeconds: 120,
};

export function loadSettings(data: unknown): WhisperPluginSettings {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ...DEFAULT_SETTINGS };
  }

  const persisted = data as Record<string, unknown>;
  return {
    apiUrl: typeof persisted.apiUrl === "string" ? persisted.apiUrl : DEFAULT_SETTINGS.apiUrl,
    endpoint: typeof persisted.endpoint === "string" ? persisted.endpoint : DEFAULT_SETTINGS.endpoint,
    apiToken: typeof persisted.apiToken === "string" ? persisted.apiToken : DEFAULT_SETTINGS.apiToken,
    timeoutSeconds:
      typeof persisted.timeoutSeconds === "number"
        ? persisted.timeoutSeconds
        : DEFAULT_SETTINGS.timeoutSeconds,
  };
}

export function validateSettings(settings: WhisperPluginSettings): void {
  let url: URL;
  try {
    url = new URL(settings.apiUrl);
  } catch {
    throw new Error("API URL must be a valid http or https URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("API URL must use http or https.");
  }

  if (settings.endpoint.trim().length === 0) {
    throw new Error("A non-empty endpoint is required.");
  }

  if (!Number.isFinite(settings.timeoutSeconds) || settings.timeoutSeconds <= 0) {
    throw new Error("A positive finite timeout is required.");
  }
}

export function joinEndpoint(apiUrl: string, endpoint: string): string {
  validateSettings({ ...DEFAULT_SETTINGS, apiUrl, endpoint });
  return `${apiUrl.replace(/\/+$/, "")}/${endpoint.trim().replace(/^\/+/, "")}`;
}
