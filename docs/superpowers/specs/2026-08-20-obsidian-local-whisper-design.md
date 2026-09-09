# Obsidian Local Whisper MVP Design

## Purpose

Build version 0.1.0 of an Obsidian desktop plugin that records microphone audio, sends the recording only to a configurable self-hosted Whisper-compatible service, and inserts the returned transcription at the user's cursor. The primary deployment target is Obsidian installed through Flatpak on Fedora.

This design refines `obsidian-local-whisper-spec.md` around the API running at `192.168.50.149`. It deliberately limits the first release to recording, transcription, cursor insertion, essential configuration, visible status, and failure recovery.

## MVP Scope

Version 0.1.0 includes:

- A single `Start / Stop Voice Transcription` command exposed to Obsidian's hotkey system.
- A microphone ribbon button that invokes the same toggle operation.
- In-memory recording through `navigator.mediaDevices.getUserMedia` and `MediaRecorder`.
- Direct upload of the recorded browser-supported audio format without local conversion.
- Configurable server URL, endpoint, bearer token, and request timeout.
- Cursor-position insertion into a Markdown editor.
- Visible recording, transcription, completion, and error feedback.
- Cleanup of microphone resources on stop, failure, cancellation during unload, and plugin unload.
- Recovery of a completed transcription through the clipboard if its original editor target becomes unusable.

The MVP excludes append and voice-note insertion modes, timestamps, language selection, connection testing, audio-file transcription, recording timers, audio archiving, model controls, and smart formatting.

## Live API Contract

Read-only inspection on 2026-08-20 found the transcription service published at:

```text
http://192.168.50.149:8001
```

The client targets this default endpoint:

```text
POST /v1/audio/transcriptions/
Authorization: Bearer <configured token>
Content-Type: multipart/form-data; boundary=<generated boundary>
```

The request contains one required multipart part named `file`. The service accepts the uploaded file's original filename and MIME type. The client requests the default response format and does not send model, timestamp, or language fields in the MVP.

A successful response is JSON containing a string `text` property. Other response metadata is ignored. Authentication is required by the deployed service, so bearer-token configuration is part of the MVP even though the original specification deferred it to Phase 2.

The server exposes no CORS middleware. The plugin therefore uses Obsidian's `requestUrl` transport and encodes the multipart body into an `ArrayBuffer`, avoiding renderer CORS restrictions while remaining inside Obsidian's supported API surface. The plugin does not modify the server.

## Architecture

The source is divided into focused units:

- `src/recorder.ts`: owns microphone acquisition, MIME selection, `MediaRecorder`, audio chunks, state checks, and stream cleanup.
- `src/multipart.ts`: converts a Blob and metadata into a multipart `ArrayBuffer` plus content-type header. It has no Obsidian dependency.
- `src/whisper-client.ts`: combines the configured URL, performs the timed request, applies bearer authentication, and parses the response.
- `src/editor.ts`: captures an insertion target and inserts or recovers transcription text.
- `src/settings.ts`: defines defaults, loads and saves plugin data, and renders the settings tab.
- `src/status.ts`: manages the status-bar item and user notices without exposing secrets.
- `src/main.ts`: owns plugin lifecycle, command and ribbon registration, and workflow coordination.
- `src/types.ts`: contains shared settings, state, transport, and insertion-target types.

The recorder, transport, and editor integration expose narrow interfaces. This permits deterministic tests with fake browser and Obsidian dependencies and keeps orchestration separate from platform details.

## State Model and Concurrency

The controller uses four operational states:

```text
idle -> recording -> transcribing -> idle
  |         |              |
  +---------+--------------+-> error -> idle
```

`complete` is feedback, not a durable state. Completion returns the controller to `idle` after insertion. A command or ribbon click during `transcribing` does not start another recording and instead reports that transcription is already in progress.

The only toggle transitions are:

- `idle`: start recording.
- `recording`: stop and transcribe.
- `transcribing`: reject the duplicate action with a notice.

All command and ribbon entry points call the same guarded controller method. This prevents two recorders, double stops, and duplicate uploads.

## Recording Flow

On start, the recorder requests a microphone-only media stream. It selects the first supported candidate from browser WebM/Opus MIME types, falling back to the runtime's default when none is explicitly supported. It then creates one `MediaRecorder`, subscribes to data and error events, and begins recording.

The status-bar item remains visible for the recording duration, and the ribbon button receives a CSS class representing its active state. A notice confirms that recording began.

On stop, the recorder waits for the recorder's final data event and stop event, creates a Blob using the recorder's actual MIME type, and releases every media-stream track in a `finally` path. Empty recordings are rejected before upload. The generated filename uses a filesystem-safe UTC timestamp and an extension derived from the MIME type, normally `.webm`.

On plugin unload, an active recorder is cancelled and all tracks are stopped. Unload does not initiate an upload.

## Transcription and Insertion Flow

When the user stops recording, the controller first captures the active Markdown editor and its current cursor/selection target. Capturing before the network request ensures that a later workspace focus change does not silently redirect dictated text into a different note.

The controller then:

1. Stops recording and obtains the audio Blob.
2. Changes status to `transcribing`.
3. Builds one multipart body with the `file` field.
4. Sends it through Obsidian `requestUrl` with a client-side timeout and optional bearer header.
5. Requires a successful HTTP status and a non-empty string `text` in the decoded JSON body.
6. Inserts the text at the captured selection or cursor.
7. Reports completion and returns to `idle`.

Replacing a selection is acceptable cursor-mode behavior. The plugin inserts the API text verbatim; it performs no rewriting, Markdown conversion, or automatic whitespace normalization in version 0.1.0.

If the captured target cannot accept the result after the API succeeds, the editor helper writes the transcription to the system clipboard and shows a notice explaining that it was copied instead. If clipboard recovery also fails, the complete transcription is shown in a copyable modal so successful server output is never silently discarded.

## Configuration

The settings model contains:

```ts
interface WhisperPluginSettings {
  apiUrl: string;
  endpoint: string;
  apiToken: string;
  timeoutSeconds: number;
}
```

Defaults are:

```text
API URL: http://192.168.50.149:8001
Endpoint: /v1/audio/transcriptions/
API token: empty
Timeout: 120 seconds
```

The URL joiner removes duplicate boundary slashes without altering the protocol. Settings validation requires an `http:` or `https:` base URL, a non-empty endpoint, and a positive finite timeout. The token is saved through standard Obsidian plugin data storage and displayed through a password input. It is never included in errors, notices, or diagnostic logging.

The plugin sends recorded audio only to the combined configured URL. It invokes no executable, shell, Python process, FFmpeg process, hosted transcription provider, or unrelated network destination.

## Error Handling

Failures are mapped to actionable messages while retaining safe diagnostic details:

- Missing or denied microphone permission: explain that microphone access is required and mention Flatpak permissions.
- Unsupported or failed recording: report that recording could not start or complete and clean up every track.
- Missing Markdown editor at stop time: stop and clean up the recording, but do not upload audio because no insertion destination exists.
- Empty audio Blob: report that no audio was captured and do not upload.
- Timeout: stop waiting, identify the configured timeout, and ignore any later response. Obsidian's supported `requestUrl` API does not expose cancellation, so the server may finish processing that upload in the background.
- Network failure: report that the configured Whisper server could not be reached.
- HTTP 401/403: report that the API token was rejected.
- Other non-success HTTP status: include only the status code and a bounded, non-sensitive server detail when available.
- Invalid JSON or absent/empty `text`: report an invalid Whisper response.
- Lost editor after successful transcription: recover through clipboard, then a copyable modal.

Every failure returns the controller to `idle`, clears active visual state, and leaves the command usable. Error handling never logs the authorization header or settings object.

## User Interface

The plugin registers:

- Command: `Start / Stop Voice Transcription`.
- Ribbon icon: Obsidian's `mic` icon with tooltip `Local Whisper Transcription`.
- Status-bar text while active: `Recording…` or `Transcribing…`.
- Settings tab: server URL, endpoint, bearer token, and timeout inputs.

The command has no hard-coded hotkey. Users assign one using Obsidian's normal hotkey settings. A small stylesheet highlights the ribbon button during recording and avoids theme-specific fixed colors.

## Build and Packaging

The project uses TypeScript, the current Obsidian API type package, esbuild, Vitest, and a DOM-capable test environment where browser APIs are needed. The distributable plugin consists of:

```text
main.js
manifest.json
styles.css
```

The manifest identifies a desktop-only plugin at version `0.1.0`. Development scripts cover type checking, unit tests, production build, and watch mode. Installation documentation favors copying compiled files into the vault plugin directory instead of symlinking from outside Flatpak-visible paths.

## Testing Strategy

Automated tests cover:

- MIME selection, start/stop behavior, final chunk collection, empty recording rejection, and cleanup on every recorder exit path.
- Byte-correct multipart boundaries, headers, filename, MIME type, and file payload.
- URL joining, bearer-header creation, timeouts, HTTP status mapping, JSON parsing, and response validation.
- Controller state transitions and rejection of duplicate actions.
- Capturing a cursor target before upload, replacing a selection, and fallback recovery when the target becomes invalid.
- Settings defaults, persistence merging, and validation.

Verification requires lint-free type checking, the complete unit suite, and a production esbuild bundle. A live smoke test sends a generated, non-sensitive audio fixture to the configured LAN API and confirms a non-empty `text` response without printing the configured token.

One manual acceptance test remains necessary in Flatpak Obsidian:

1. Copy `main.js`, `manifest.json`, and `styles.css` into the vault plugin folder.
2. Enable the plugin and enter the bearer token.
3. Open a Markdown note and place the cursor.
4. Start recording through the command or ribbon, speak a short phrase, and stop.
5. Confirm persistent recording status, microphone release, successful transcription, and insertion at the saved cursor.
6. Repeat while switching notes during transcription and confirm that text is not inserted into the newly focused note.

## Acceptance Criteria

The MVP is complete when:

- It records and transcribes a short phrase from Flatpak Obsidian through the live LAN service.
- The result is inserted at the captured cursor or recovered visibly if insertion becomes impossible.
- The ribbon and command implement the same start/stop behavior.
- Concurrent recording or transcription operations cannot occur.
- Microphone tracks are released after stop, error, unload, and cancellation.
- Timeouts, authentication failures, server failures, malformed responses, and missing editors produce clear notices.
- No audio is saved to disk or sent anywhere except the configured endpoint.
- All automated checks and the production build pass.
