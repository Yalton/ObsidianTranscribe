export interface RecordedAudio {
  blob: Blob;
  filename: string;
}

interface RecorderEventTarget {
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

export interface MediaRecorderInstance extends RecorderEventTarget {
  readonly mimeType: string;
  start(): void;
  stop(): void;
}

export interface MediaRecorderConstructor {
  new (stream: MediaStream, options?: MediaRecorderOptions): MediaRecorderInstance;
  isTypeSupported?(mimeType: string): boolean;
}

export interface AudioRecorderDependencies {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  MediaRecorder: MediaRecorderConstructor;
  clock: () => Date;
}

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];

export class AudioRecorder {
  private stream: MediaStream | undefined;
  private mediaRecorder: MediaRecorderInstance | undefined;
  private chunks: Blob[] = [];
  private completion: {
    resolve: (audio: RecordedAudio) => void;
    reject: (error: Error) => void;
  } | undefined;
  private selectedMimeType = "";
  private isStarting = false;
  private cancelRequested = false;

  private readonly onDataAvailable = (event: Event): void => {
    const data = (event as BlobEvent).data;
    if (data?.size > 0) {
      this.chunks.push(data);
    }
  };

  private readonly onStop = (): void => {
    const completion = this.completion;
    if (!completion) {
      this.cleanup();
      return;
    }

    const mimeType = this.mediaRecorder?.mimeType || this.selectedMimeType;
    const blob = new Blob(this.chunks, { type: mimeType });
    this.cleanup();

    if (blob.size === 0) {
      completion.reject(new Error("No audio was captured."));
      return;
    }

    completion.resolve({
      blob,
      filename: this.filenameFor(mimeType),
    });
  };

  private readonly onError = (): void => {
    const completion = this.completion;
    this.cleanup();
    completion?.reject(new Error("Recording failed."));
  };

  constructor(private readonly dependencies: AudioRecorderDependencies) {}

  async start(): Promise<void> {
    if (this.isRecording() || this.isStarting) {
      throw new Error("A recording is already in progress.");
    }

    this.isStarting = true;

    try {
      this.stream = await this.dependencies.getUserMedia({ audio: true });
      if (this.cancelRequested) {
        throw new Error("Recording was cancelled.");
      }
      this.selectedMimeType = this.chooseMimeType();
      this.mediaRecorder = new this.dependencies.MediaRecorder(
        this.stream,
        this.selectedMimeType ? { mimeType: this.selectedMimeType } : undefined,
      );
      this.chunks = [];
      this.mediaRecorder.addEventListener("dataavailable", this.onDataAvailable);
      this.mediaRecorder.addEventListener("stop", this.onStop);
      this.mediaRecorder.addEventListener("error", this.onError);
      this.mediaRecorder.start();
    } catch (error) {
      this.cleanup();
      throw error;
    } finally {
      this.isStarting = false;
      this.cancelRequested = false;
    }
  }

  stop(): Promise<RecordedAudio> {
    const mediaRecorder = this.mediaRecorder;
    if (!mediaRecorder) {
      return Promise.reject(new Error("No recording is in progress."));
    }
    if (this.completion) {
      return Promise.reject(new Error("A recording is already stopping."));
    }

    let resolveCompletion!: (audio: RecordedAudio) => void;
    let rejectCompletion!: (error: Error) => void;
    const result = new Promise<RecordedAudio>((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });
    this.completion = { resolve: resolveCompletion, reject: rejectCompletion };

    try {
      mediaRecorder.stop();
    } catch (error) {
      const completion = this.completion;
      this.cleanup();
      completion?.reject(error instanceof Error ? error : new Error("Recording failed."));
    }

    return result;
  }

  cancel(): void {
    const mediaRecorder = this.mediaRecorder;
    if (!mediaRecorder) {
      if (this.isStarting) {
        this.cancelRequested = true;
      }
      return;
    }

    const completion = this.completion;
    this.cleanup();
    completion?.reject(new Error("Recording was cancelled."));
    try {
      mediaRecorder.stop();
    } catch {
      // Tracks have already been stopped; there is no caller to notify.
    }
  }

  isRecording(): boolean {
    return this.mediaRecorder !== undefined;
  }

  private chooseMimeType(): string {
    const supported = this.dependencies.MediaRecorder.isTypeSupported;
    if (!supported) {
      return "";
    }

    return MIME_CANDIDATES.find((mimeType) => supported(mimeType)) ?? "";
  }

  private cleanup(): void {
    const stream = this.stream;
    const mediaRecorder = this.mediaRecorder;

    this.stream = undefined;
    this.mediaRecorder = undefined;
    this.completion = undefined;
    this.chunks = [];
    this.selectedMimeType = "";

    if (mediaRecorder) {
      mediaRecorder.removeEventListener("dataavailable", this.onDataAvailable);
      mediaRecorder.removeEventListener("stop", this.onStop);
      mediaRecorder.removeEventListener("error", this.onError);
    }
    stream?.getTracks().forEach((track) => track.stop());
  }

  private filenameFor(mimeType: string): string {
    const extension = mimeType.toLowerCase().startsWith("audio/webm")
      ? "webm"
      : mimeType.toLowerCase().startsWith("audio/ogg")
        ? "ogg"
        : "bin";
    const timestamp = this.dependencies.clock().toISOString().replace(/[:.]/g, "-");

    return `obsidian-recording-${timestamp}.${extension}`;
  }
}
