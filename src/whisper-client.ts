import { buildMultipartAudio } from "./multipart";
import type { RecordedAudio } from "./recorder";
import { joinEndpoint } from "./settings-model";
import type { WhisperPluginSettings } from "./types";

export interface RequestTransportOptions {
  url: string;
  method: string;
  contentType: string;
  body: ArrayBuffer;
  headers: Record<string, string>;
}

export interface RequestTransportResponse {
  status: number;
  text: string;
}

export interface RequestTransport {
  request(options: RequestTransportOptions): Promise<RequestTransportResponse>;
}

export class WhisperClient {
  constructor(
    private readonly settings: WhisperPluginSettings,
    private readonly transport: RequestTransport,
  ) {}

  async transcribe(recording: RecordedAudio): Promise<string> {
    const { body, contentType } = await buildMultipartAudio(recording.blob, recording.filename);
    const url = joinEndpoint(this.settings.apiUrl, this.settings.endpoint);
    const headers: Record<string, string> = {};
    if (this.settings.apiToken) {
      headers.Authorization = `Bearer ${this.settings.apiToken}`;
    }

    const response = await this.send({ url, method: "POST", contentType, body, headers });
    return this.parseResponse(response);
  }

  private async send(options: RequestTransportOptions): Promise<RequestTransportResponse> {
    const timeoutSeconds = this.settings.timeoutSeconds;
    const timeoutError = new Error(`Whisper request timed out after ${timeoutSeconds} seconds.`);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const requestPromise = this.transport.request(options);
    // Attach a handler immediately so a transport failure that lands after the
    // timeout has already won the race never becomes an unhandled rejection.
    requestPromise.catch(() => {});

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(timeoutError), timeoutSeconds * 1000);
    });

    try {
      return await Promise.race([requestPromise, timeoutPromise]);
    } catch (error) {
      if (error === timeoutError) {
        throw error;
      }
      throw new Error("Unable to connect to the Whisper server.");
    } finally {
      clearTimeout(timer);
    }
  }

  private parseResponse(response: RequestTransportResponse): string {
    const { status, text } = response;

    if (status === 401 || status === 403) {
      throw new Error("The Whisper API token was rejected.");
    }
    if (status >= 400) {
      throw new Error(`Whisper server returned HTTP ${status}.`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("Whisper returned an invalid response.");
    }

    const spokenText = this.extractText(parsed);
    if (spokenText === undefined) {
      throw new Error("Whisper returned an invalid response.");
    }

    return spokenText;
  }

  private extractText(parsed: unknown): string | undefined {
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }

    const value = (parsed as Record<string, unknown>).text;
    if (typeof value !== "string" || value.trim().length === 0) {
      return undefined;
    }

    return value;
  }
}
