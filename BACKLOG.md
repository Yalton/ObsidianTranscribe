# Backlog — deferred after the 0.1.0 MVP

Everything here was found during the 0.1.0 build, reviewed, and deliberately deferred.
None of it blocks the MVP. Ordered roughly by value.

## Known behaviour worth deciding on

**Whisper hallucinates on silence.** The deployed `faster-whisper large-v3` returned
`" Thank you."` for a one-second silent fixture (`language_probability` 0.2257). Recording
without speaking therefore inserts text at the cursor. The plugin inserts what the server
returns, verbatim, by design.

A client-side guard is the wrong fix: it would either duplicate VAD in the renderer or
blocklist phrases, and both start eating legitimate dictated speech. The right gate is
server-side, where the decoder's `language_probability` already exists and is not currently
exposed to the client. The cheap opt-in middle ground is a "discard transcriptions shorter
than N characters" setting.

## Correctness

**A rename mid-transcription diverts a correct insertion to the clipboard.**
`src/main.ts` uses the file *path* as the captured document identity, so renaming the note
while transcription is in flight reads as a mismatch. Safe but conservative. Fix without
leaking an Obsidian type into `src/editor.ts`: keep a module-local `WeakMap<TFile, string>`
in `main.ts` that mints a stable opaque id per `TFile`, and return that instead of `.path`.

**A destroyed leaf with a live detached editor still accepts a write.** If the captured
leaf is destroyed but its `MarkdownView` keeps a live detached editor and a stale `file`,
the identity check passes and the text goes into an editor that never reaches disk — lost,
with a "Transcription inserted." notice. Pre-existing; the one scenario the document-identity
check does not cover. Not a wrong-document write.

**`src/controller.ts` suppresses any `recorder.start()` rejection once a cancel was
requested during the start window**, not just `"Recording was cancelled."`, so a genuine
`NotAllowedError` / `NotReadableError` arriving in that window is dropped. Currently
unobservable: `onunload()` disposes the status sink synchronously, so the late rejection is
swallowed regardless. Do **not** fix this by matching on the error *message* — that couples
`controller.ts` to a string literal in `recorder.ts` that no test would catch if renamed.
Give the recorder a discriminable rejection instead
(`Object.assign(new Error("Recording was cancelled."), { name: "RecordingCancelledError" })`,
checked via `error.name`, mirroring how `isNotAllowedError` already discriminates).

**A `MediaRecorder` error mid-recording is dropped on the floor.** `src/recorder.ts`'s
`onError` releases the microphone correctly, but `completion` is undefined mid-recording so
nothing reaches the controller: the status bar keeps showing `Recording…` with the mic
already released, and the user only finds out when they toggle and get
`"No recording is in progress."` There is no error channel from recorder to controller at
all. Add an `onError` callback to `AudioRecorderDependencies`.

## Robustness and polish

- `src/whisper-client.ts` calls `transport.request()` outside its `try`, so a transport that
  throws synchronously would bypass the `"Unable to connect to the Whisper server."` mapping.
  The only production transport is `async`, so this is currently unreachable.
- Non-auth HTTP errors carry no server detail. The spec asked for "the status code and a
  bounded, non-sensitive server detail when available"; a FastAPI 422 currently surfaces only
  `"Whisper server returned HTTP 422."` `text.slice(0, 200)` would restore the diagnosability.
- `src/main.ts`'s `saveSettings` mutates in-memory settings before persistence succeeds, so a
  failed `saveData` leaves `WhisperClient` on an unsaved value while the tab reports failure.
- Every keystroke that happens to parse as valid is persisted (`http://1` is a valid URL), so
  typing a host writes `data.json` a dozen times. Debounce, or save on blur alongside the
  existing validation report.
- The recovery cascade in `src/editor.ts` has bare `catch` blocks with no diagnostics, so a
  fallback fires with zero signal about why. A `console.warn` is safe there — the caught error
  comes from the editor or clipboard, never from settings.
- `src/controller.ts` says "A transcription is already in progress." when a second toggle
  lands during the microphone-permission window, where no transcription is in progress yet.
- `scripts/live-smoke.sh` passes the token via `curl -H`, briefly visible in
  `/proc/<pid>/cmdline` (world-readable on Fedora). `curl -K -` reading
  `header = "Authorization: Bearer ..."` from a heredoc on stdin avoids both the process list
  and a disk write.
- No lint/format script exists. A handful of long lines in `test/` would be wrapped by one.
- `src/settings.ts`'s `INVALID_VALUE_MESSAGE` is unreachable given `validateSettings` only
  throws `Error`.

## Testing

- Insertion-position drift *within* the same document is unhandled and untested: edits made
  between capture and insertion can shift the captured coordinates.
- `src/status.ts`'s `justStartedRecording` guard has no test for the repeat case (currently
  unreachable — the controller only reaches `recording` from `idle`).
- Test lookups use `data-setting-name`, an attribute invented by the test mock that real
  Obsidian does not render.

## Distribution

The plugin is installed by copying `main.js`, `manifest.json`, and `styles.css` into
`<Vault>/.obsidian/plugins/obsidian-local-whisper/`. To make it BRAT-installable it needs its
own GitHub repo with a tagged release containing those three files. The community registry
additionally needs a PR against `obsidianmd/obsidian-releases`, and review there would likely
push back on the hardcoded LAN default.
