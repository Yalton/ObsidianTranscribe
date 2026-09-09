# Obsidian Local Whisper MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Flatpak-compatible Obsidian desktop plugin that records microphone audio, transcribes it through the configured LAN Whisper API, and safely inserts the result at the captured cursor.

**Architecture:** Browser recording, multipart encoding, Whisper transport, editor recovery, and Obsidian UI integration live in separate focused modules. A controller coordinates an explicit `idle | recording | transcribing` state machine while dependencies sit behind narrow interfaces for deterministic tests.

**Tech Stack:** TypeScript 7, Obsidian API 1.13, esbuild, Vitest 4, jsdom 30, MediaRecorder, and Obsidian `requestUrl`.

**Spec:** `docs/superpowers/specs/2026-08-20-obsidian-local-whisper-design.md`

## Global Constraints

- Version `0.1.0` is desktop-only and targets Obsidian installed through Flatpak on Fedora.
- Default API URL is `http://192.168.50.149:8001` and default endpoint is `/v1/audio/transcriptions/`.
- Upload exactly one multipart field named `file`; parse a non-empty JSON string at `text`.
- Send `Authorization: Bearer <token>` only when a token is configured, and never log or display the token.
- Use Obsidian `requestUrl` with an `ArrayBuffer` multipart body; do not require server CORS changes.
- Never invoke Python, FFmpeg, a shell, Whisper, or any host executable from the plugin.
- Never save recorded audio to disk or send it anywhere except the configured endpoint.
- Capture the editor target before upload; recover successful text through clipboard and then a copyable modal if insertion fails.
- Release microphone tracks after stop, recording failure, cancellation, and plugin unload.
- A client timeout stops waiting and ignores a late response; it cannot cancel Obsidian `requestUrl` server-side work.
- MVP insertion is cursor/selection replacement only. Language, append mode, voice-note mode, timestamps, connection testing, audio-file transcription, archiving, and smart formatting remain out of scope.

## File Structure

- `package.json`: build, typecheck, test, and development commands with pinned development dependencies.
- `tsconfig.json`: strict browser/ES2022 TypeScript configuration.
- `vitest.config.ts`: jsdom test discovery and Obsidian test alias.
- `esbuild.config.mjs`: development/watch and production bundles with `obsidian` externalized.
- `manifest.json`: Obsidian plugin metadata for version 0.1.0.
- `styles.css`: theme-aware active recording state and recovery modal styling.
- `src/types.ts`: settings, controller, transport, status, and insertion interfaces.
- `src/settings-model.ts`: pure defaults, merging, validation, and URL joining.
- `src/multipart.ts`: byte-correct multipart request encoding.
- `src/recorder.ts`: MediaRecorder lifecycle and microphone cleanup.
- `src/whisper-client.ts`: timed Obsidian transport and safe response/error mapping.
- `src/editor.ts`: insertion-target capture and no-loss recovery.
- `src/controller.ts`: workflow state machine independent of Obsidian UI classes.
- `src/status.ts`: notices, persistent status bar, ribbon state, and recovery modal.
- `src/settings.ts`: Obsidian settings tab and persistence callbacks.
- `src/main.ts`: plugin lifecycle and dependency composition.
- `test/obsidian.ts`: small runtime mock used by Vitest.
- `test/*.test.ts`: focused unit and orchestration tests.
- `README.md`: build, install, configure, Flatpak permission, and acceptance instructions.

---

### Task 1: Project Scaffold and Settings Model

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `esbuild.config.mjs`
- Create: `manifest.json`
- Create: `.gitignore`
- Create: `src/types.ts`
- Create: `src/settings-model.ts`
- Create: `test/settings-model.test.ts`
- Create: `test/obsidian.ts`

**Interfaces:**
- Produces: `WhisperPluginSettings`, `DEFAULT_SETTINGS`, `loadSettings(data)`, `validateSettings(settings)`, and `joinEndpoint(apiUrl, endpoint)`.
- Consumes: no project interfaces.

- [ ] **Step 1: Create the build and test scaffold**

Use package scripts `dev`, `build`, `typecheck`, `test`, and `test:watch`. Pin `obsidian@1.13.1`, `esbuild@0.28.2`, `typescript@7.0.2`, `vitest@4.1.11`, `jsdom@30.0.1`, and `@types/node@26.2.0`. Configure esbuild to bundle `src/main.ts` to `main.js` as CommonJS, externalize `obsidian`, enable sourcemaps only outside production, and define `process.env.NODE_ENV`.

Set the manifest fields to:

```json
{
  "id": "obsidian-local-whisper",
  "name": "Local Whisper",
  "version": "0.1.0",
  "minAppVersion": "1.5.0",
  "description": "Record speech and transcribe it with a self-hosted Whisper API.",
  "author": "yalt",
  "isDesktopOnly": true
}
```

- [ ] **Step 2: Write failing settings tests**

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, joinEndpoint, loadSettings, validateSettings } from "../src/settings-model";

describe("settings model", () => {
  it("merges persisted values over safe defaults", () => {
    expect(loadSettings({ endpoint: "/custom" })).toEqual({
      ...DEFAULT_SETTINGS,
      endpoint: "/custom",
    });
  });

  it("joins the configured URL without duplicate slashes", () => {
    expect(joinEndpoint("http://192.168.50.149:8001/", "/v1/audio/transcriptions/"))
      .toBe("http://192.168.50.149:8001/v1/audio/transcriptions/");
  });

  it.each([
    [{ ...DEFAULT_SETTINGS, apiUrl: "file:///tmp/api" }, "http or https"],
    [{ ...DEFAULT_SETTINGS, endpoint: "" }, "endpoint"],
    [{ ...DEFAULT_SETTINGS, timeoutSeconds: 0 }, "timeout"],
  ])("rejects invalid settings", (settings, message) => {
    expect(() => validateSettings(settings)).toThrow(message);
  });
});
```

- [ ] **Step 3: Run the settings test to verify it fails**

Run: `npm install && npm test -- test/settings-model.test.ts`

Expected: FAIL because `src/settings-model.ts` does not exist.

- [ ] **Step 4: Implement the settings types and pure model**

Define:

```ts
export interface WhisperPluginSettings {
  apiUrl: string;
  endpoint: string;
  apiToken: string;
  timeoutSeconds: number;
}

export type TranscriptionState = "idle" | "recording" | "transcribing";
```

Use exact defaults from Global Constraints. `loadSettings` accepts `unknown`, copies only correctly typed known properties, and falls back per field. `validateSettings` parses `apiUrl` with `new URL`, permits only `http:` and `https:`, trims and requires the endpoint, and requires a finite positive timeout. `joinEndpoint` validates first, removes trailing base slashes and leading endpoint slashes, and preserves the endpoint's trailing slash.

- [ ] **Step 5: Run initial verification**

Run: `npm test -- test/settings-model.test.ts && npm run typecheck && npm run build`

Expected: all commands PASS and `main.js` is emitted once a temporary minimal `src/main.ts` exporting an empty Obsidian `Plugin` subclass is present.

- [ ] **Step 6: Commit the scaffold**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts esbuild.config.mjs manifest.json .gitignore src/main.ts src/types.ts src/settings-model.ts test/settings-model.test.ts test/obsidian.ts
git commit -m "build: scaffold local whisper plugin"
```

### Task 2: Multipart Audio Encoder

**Files:**
- Create: `src/multipart.ts`
- Create: `test/multipart.test.ts`

**Interfaces:**
- Produces: `buildMultipartAudio(audio: Blob, filename: string, boundary?: string): Promise<{ body: ArrayBuffer; contentType: string }>`.
- Consumes: standard `Blob`, `TextEncoder`, and `Uint8Array` only.

- [ ] **Step 1: Write the failing multipart test**

```ts
import { expect, it } from "vitest";
import { buildMultipartAudio } from "../src/multipart";

it("encodes metadata and binary audio without string conversion", async () => {
  const audio = new Blob([new Uint8Array([0, 255, 10, 13])], { type: "audio/webm;codecs=opus" });
  const result = await buildMultipartAudio(audio, "recording.webm", "test-boundary");
  const bytes = new Uint8Array(result.body);
  const prefix = new TextDecoder().decode(bytes.slice(0, bytes.indexOf(0)));

  expect(result.contentType).toBe("multipart/form-data; boundary=test-boundary");
  expect(prefix).toContain('name="file"; filename="recording.webm"');
  expect(prefix).toContain("Content-Type: audio/webm;codecs=opus");
  expect(Array.from(bytes)).toContain(255);
  expect(new TextDecoder().decode(bytes.slice(-21))).toBe("--test-boundary--\r\n");
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- test/multipart.test.ts`

Expected: FAIL because `buildMultipartAudio` is missing.

- [ ] **Step 3: Implement the encoder**

Generate boundaries with `crypto.randomUUID()` when none is injected. Reject CR, LF, double quotes, and path separators in filenames. Encode the multipart prefix and suffix with `TextEncoder`, copy the Blob's `arrayBuffer()` bytes between them, and return a sliced `ArrayBuffer` whose length exactly matches the three byte ranges. Use `application/octet-stream` when `audio.type` is empty.

- [ ] **Step 4: Add hostile-filename and empty-MIME tests**

Assert that `bad\r\nname.webm`, `../name.webm`, and `name".webm` reject, and that an untyped Blob produces `Content-Type: application/octet-stream`.

- [ ] **Step 5: Run verification and commit**

Run: `npm test -- test/multipart.test.ts && npm run typecheck`

Expected: PASS.

```bash
git add src/multipart.ts test/multipart.test.ts
git commit -m "feat: encode multipart audio uploads"
```

### Task 3: Audio Recorder Lifecycle

**Files:**
- Create: `src/recorder.ts`
- Create: `test/recorder.test.ts`

**Interfaces:**
- Produces: `AudioRecorder.start(): Promise<void>`, `stop(): Promise<RecordedAudio>`, `cancel(): void`, and `isRecording(): boolean`.
- Produces type: `RecordedAudio = { blob: Blob; filename: string }`.
- Consumes injected `getUserMedia`, `MediaRecorder` constructor, and clock so tests never access a real microphone.

- [ ] **Step 1: Write failing recorder lifecycle tests**

Create a fake recorder that emits `dataavailable` and `stop`. Assert:

```ts
await recorder.start();
expect(recorder.isRecording()).toBe(true);
const resultPromise = recorder.stop();
fake.emitData(new Blob(["audio"], { type: "audio/webm" }));
fake.emitStop();
await expect(resultPromise).resolves.toMatchObject({ filename: "obsidian-recording-2026-08-20T17-00-00-000Z.webm" });
expect(track.stop).toHaveBeenCalledOnce();
expect(recorder.isRecording()).toBe(false);
```

Also assert double-start rejects, stop-while-idle rejects, `cancel()` stops tracks, recorder errors clean up, and a zero-byte final Blob rejects with `No audio was captured.`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/recorder.test.ts`

Expected: FAIL because `AudioRecorder` is missing.

- [ ] **Step 3: Implement MIME selection and recording**

Prefer in order `audio/webm;codecs=opus`, then `audio/webm`, then `audio/ogg;codecs=opus`; omit the constructor MIME option if none is supported. Store only non-empty chunks. `stop()` installs one completion promise before calling `MediaRecorder.stop()`, resolves after the stop event, and always stops every stream track exactly once. Format UTC filenames by replacing `:` and `.` with `-`; map WebM to `.webm`, Ogg to `.ogg`, and unknown formats to `.bin`.

- [ ] **Step 4: Run verification and commit**

Run: `npm test -- test/recorder.test.ts && npm run typecheck`

Expected: PASS.

```bash
git add src/recorder.ts test/recorder.test.ts
git commit -m "feat: add microphone recording lifecycle"
```

### Task 4: Whisper API Client

**Files:**
- Create: `src/whisper-client.ts`
- Create: `test/whisper-client.test.ts`

**Interfaces:**
- Produces: `WhisperClient.transcribe(recording: RecordedAudio): Promise<string>`.
- Consumes: `WhisperPluginSettings`, `buildMultipartAudio`, and injected `RequestTransport` with `request(options): Promise<{ status: number; text: string }>`.

- [ ] **Step 1: Write failing request-contract tests**

Use a fake transport and assert the request has method `POST`, the joined live default URL, multipart content type, `ArrayBuffer` body, and `Authorization: Bearer secret` without placing `secret` in a thrown error. Return `{"text":" spoken words "}` and expect the exact string `" spoken words "` so API text remains verbatim.

Add tests for no token header when blank, 401/403 authentication messages, HTTP 500, malformed JSON, missing/blank `text`, network rejection, and timeout using fake timers.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/whisper-client.test.ts`

Expected: FAIL because `WhisperClient` is missing.

- [ ] **Step 3: Implement safe transport and response parsing**

Use `Promise.race` between the injected transport promise and a timer rejection. Clear the timer in `finally`; attach a rejection handler to the original request so a post-timeout failure does not become unhandled. Parse `response.text` with `JSON.parse`, narrow from `unknown`, and require a non-empty trimmed value while returning the original untrimmed text. Bound any server detail to 200 characters and never include request headers or settings in errors.

Map errors to these stable messages:

```text
Whisper request timed out after <n> seconds.
Unable to connect to the Whisper server.
The Whisper API token was rejected.
Whisper server returned HTTP <status>.
Whisper returned an invalid response.
```

- [ ] **Step 4: Run verification and commit**

Run: `npm test -- test/whisper-client.test.ts && npm run typecheck`

Expected: PASS.

```bash
git add src/whisper-client.ts test/whisper-client.test.ts
git commit -m "feat: add whisper transcription client"
```

### Task 5: Editor Target and No-Loss Recovery

**Files:**
- Create: `src/editor.ts`
- Create: `test/editor.test.ts`

**Interfaces:**
- Produces: `captureInsertionTarget(editor: EditorLike | undefined): InsertionTarget` and `insertOrRecover(target, text, recovery): Promise<"inserted" | "clipboard" | "modal">`.
- Consumes: `EditorLike` exposing `getCursor("from" | "to")`, `replaceRange`, and `getValue`; `RecoverySink` exposing `writeClipboard(text)` and `showCopyModal(text)`.

- [ ] **Step 1: Write failing editor tests**

Assert capture fails with `No active Markdown editor.`, freezes both selection endpoints before upload, and calls `replaceRange(text, from, to)` on success. Make `replaceRange` throw and assert clipboard recovery. Make clipboard writing also reject and assert the modal receives the complete text.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/editor.test.ts`

Expected: FAIL because editor helpers are missing.

- [ ] **Step 3: Implement insertion and recovery**

Store the editor reference plus copied `{ line, ch }` endpoint objects. Before inserting, touch `editor.getValue()` to detect a disposed editor, then replace the captured range. Never fall through from successful insertion to recovery. If insertion throws, try clipboard; if that throws, invoke the copyable modal. Return the recovery route for controller notices.

- [ ] **Step 4: Run verification and commit**

Run: `npm test -- test/editor.test.ts && npm run typecheck`

Expected: PASS.

```bash
git add src/editor.ts test/editor.test.ts
git commit -m "feat: preserve transcription insertion targets"
```

### Task 6: Workflow Controller and Status Contract

**Files:**
- Create: `src/controller.ts`
- Create: `test/controller.test.ts`
- Modify: `src/types.ts`

**Interfaces:**
- Produces: `TranscriptionController.toggle(): Promise<void>`, `cancel(): void`, and read-only `state: TranscriptionState`.
- Consumes: recorder, transcription client, active-editor provider, editor recovery helper, and `StatusSink` methods `setState`, `notice`, and `error`.

- [ ] **Step 1: Write failing state-machine tests**

Cover these exact flows:

```text
idle toggle -> recorder.start -> recording
recording toggle -> capture target -> recorder.stop -> transcribing -> transcribe -> insert -> idle
transcribing toggle -> notice only
missing editor while recording -> recorder.cancel -> error notice -> idle, with no upload
any stop/upload/insert failure -> error notice -> idle
cancel/unload while recording -> recorder.cancel -> idle, with no upload
```

Use a deferred transcription promise to prove a second toggle cannot start or upload anything. Assert editor capture occurs before `recorder.stop()` and therefore before network work.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/controller.test.ts`

Expected: FAIL because `TranscriptionController` is missing.

- [ ] **Step 3: Implement the controller**

Keep state private and expose a getter. Route every transition through `setState`, which updates the sink. On start, translate microphone `NotAllowedError` to `Microphone permission denied. Check Obsidian's Flatpak microphone permission.`. On successful insertion show `Transcription inserted.`; on clipboard recovery show `The editor changed, so the transcription was copied to the clipboard.`; on modal recovery show `The editor changed. Copy the transcription from the open dialog.`.

Use `try/catch/finally` around the stop/transcribe path so `idle` is restored once. Do not pass full error objects to logging. For expected `Error` instances, display their safe message; for unknown failures display `Transcription failed.`.

- [ ] **Step 4: Run verification and commit**

Run: `npm test -- test/controller.test.ts && npm run typecheck`

Expected: PASS.

```bash
git add src/controller.ts src/types.ts test/controller.test.ts
git commit -m "feat: coordinate transcription workflow"
```

### Task 7: Obsidian UI Composition and Settings

**Files:**
- Replace: `src/main.ts`
- Create: `src/status.ts`
- Create: `src/settings.ts`
- Create: `test/main.test.ts`
- Create: `styles.css`

**Interfaces:**
- Produces: default `LocalWhisperPlugin extends Plugin`, `LocalWhisperSettingTab`, and `ObsidianStatusSink`.
- Consumes: all interfaces completed in Tasks 1–6 and Obsidian `Plugin`, `PluginSettingTab`, `Setting`, `Notice`, `Modal`, `requestUrl`, and `MarkdownView` APIs.

- [ ] **Step 1: Expand the Obsidian mock and write failing composition tests**

Assert `onload()`:

- merges saved settings;
- registers one command with ID `toggle-local-whisper-transcription` and name `Start / Stop Voice Transcription`;
- adds one `mic` ribbon icon with tooltip `Local Whisper Transcription`;
- creates a status bar item and settings tab;
- routes command and ribbon callbacks to the same controller instance.

Assert `onunload()` calls controller cancellation. Test status changes set text to `Recording…`/`Transcribing…`, hide it in idle, and toggle `local-whisper-recording` only for recording.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/main.test.ts`

Expected: FAIL because production composition is incomplete.

- [ ] **Step 3: Implement status UI and recovery modal**

`ObsidianStatusSink` owns the status element, ribbon element, notices, clipboard callback, and modal factory. The modal renders transcription in a readonly textarea with a `Copy transcription` button. CSS uses Obsidian variables:

```css
.local-whisper-recording {
  color: var(--text-error);
  background-color: var(--background-modifier-error-hover);
}

.local-whisper-recovery-text {
  width: 100%;
  min-height: 12rem;
  resize: vertical;
}
```

- [ ] **Step 4: Implement settings persistence and UI**

Render text inputs for `Whisper API URL` and `Endpoint`, a password input for `API token`, and a numeric input for `Request timeout (seconds)`. On change, update a copied settings object, validate it, save only valid values with `plugin.saveData`, and show a notice for invalid input without leaking the token. Do not add connection testing or language controls.

- [ ] **Step 5: Compose the plugin**

Adapt Obsidian `requestUrl({ ...options, throw: false })` to the transport interface. Obtain the active editor only from `app.workspace.getActiveViewOfType(MarkdownView)?.editor`. Construct one recorder, client, status sink, and controller. Keep no second workflow path in the ribbon callback.

- [ ] **Step 6: Run verification and commit**

Run: `npm test -- test/main.test.ts && npm test && npm run typecheck && npm run build`

Expected: all tests PASS and production `main.js` builds with no bundled `obsidian` module.

```bash
git add src/main.ts src/status.ts src/settings.ts test/main.test.ts test/obsidian.ts styles.css
git commit -m "feat: integrate local whisper with Obsidian"
```

### Task 8: Documentation, Live Smoke Test, and Release Verification

**Files:**
- Create: `README.md`
- Create: `scripts/live-smoke.sh`
- Modify: `.gitignore`

**Interfaces:**
- Produces: documented installation flow and an opt-in live contract check.
- Consumes: built `main.js`, `manifest.json`, `styles.css`, `WHISPER_API_TOKEN`, and optional `WHISPER_API_URL`.

- [ ] **Step 1: Add a token-safe live smoke script**

The script must use `set -euo pipefail`, require `WHISPER_API_TOKEN` without echoing it, default `WHISPER_API_URL` to `http://192.168.50.149:8001/v1/audio/transcriptions/`, create a temporary directory with `mktemp -d`, and clean it with a trap. Generate a one-second WAV fixture with a small checked-in JavaScript snippet using only Node standard APIs, upload it with curl field `file`, parse JSON with Node, and print only whether a non-empty `text` property was returned. Do not enable shell tracing.

- [ ] **Step 2: Write installation and acceptance documentation**

Document:

```text
npm install
npm test
npm run typecheck
npm run build
```

Explain copying `main.js`, `manifest.json`, and `styles.css` to `<Vault>/.obsidian/plugins/obsidian-local-whisper/`, entering the URL/endpoint/token in settings, assigning an optional Obsidian hotkey, and checking `flatpak info --show-permissions md.obsidian.Obsidian` if microphone access fails. Include the six manual checks from the design's acceptance test and explicitly state that recordings remain in memory.

- [ ] **Step 3: Run automated release verification**

Run: `npm test && npm run typecheck && npm run build && git diff --check`

Expected: all tests PASS, TypeScript reports no errors, `main.js` is produced, and Git reports no whitespace errors.

- [ ] **Step 4: Run the opt-in live API smoke test**

Obtain the token without printing it, then run:

```bash
WHISPER_API_TOKEN="<token supplied through the environment>" npm run smoke:live
```

Expected: exit code 0 and `Whisper API returned a valid transcription response.`. A silent fixture may yield an empty transcription; if so, replace it with a short non-sensitive spoken fixture and rerun without committing the fixture.

- [ ] **Step 5: Perform Flatpak Obsidian acceptance testing**

Copy the three release files into a test vault, enable the plugin, configure the token, record a short phrase, and verify cursor insertion and microphone release. During a second transcription switch notes and verify the result goes to the captured editor or the documented clipboard/modal recovery path, never the newly active note.

- [ ] **Step 6: Commit documentation and smoke tooling**

```bash
git add README.md scripts/live-smoke.sh .gitignore
git commit -m "docs: add local whisper setup and verification"
```

- [ ] **Step 7: Record final evidence**

Run: `git status --short && git log --oneline -8`

Expected: only pre-existing unrelated files remain untracked or modified, and the implementation commits appear in task order.
