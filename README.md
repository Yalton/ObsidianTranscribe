# Local Whisper

An Obsidian desktop plugin that records microphone audio and transcribes it
through a self-hosted Whisper API on your LAN. The transcribed text is
inserted at the cursor or replaces the current selection in the note that
was active when recording started.

- Version `0.1.0`, desktop-only.
- Targets Obsidian installed through Flatpak on Fedora.
- Recordings are never written to disk and are never sent anywhere except
  the Whisper endpoint you configure in settings. Audio lives only in
  memory for the duration of a recording and upload.

## What this MVP does not do

This is an intentionally small first release. It does not offer language
selection, an append mode, a voice-note mode, timestamps, a connection-test
button, transcription of existing audio files, archiving of recordings, or
any smart formatting of the transcribed text. Insertion always replaces the
captured cursor position or selection in the note that was active when
recording began.

## Requirements

- Obsidian desktop (this MVP targets Obsidian installed through Flatpak on
  Fedora; it is desktop-only and will not run on mobile).
- Node.js and npm, to build the plugin from source.
- A Whisper-compatible transcription API reachable from your machine, with
  bearer-token authentication, exposing an endpoint that accepts a
  multipart upload in a field named `file` and returns JSON containing a
  `text` field.

## Build

```bash
npm install
npm test
npm run typecheck
npm run build
```

`npm run build` produces `main.js` alongside the checked-in `manifest.json`
and `styles.css`.

## Install into a vault

Copy the three distributable files into your vault's plugin folder:

```text
<Vault>/.obsidian/plugins/obsidian-local-whisper/main.js
<Vault>/.obsidian/plugins/obsidian-local-whisper/manifest.json
<Vault>/.obsidian/plugins/obsidian-local-whisper/styles.css
```

Create the `obsidian-local-whisper` folder if it does not already exist.
Copy the real files in rather than symlinking from a path outside the
Flatpak sandbox's visible filesystem — a symlink target outside the
sandbox will not resolve inside Flatpak Obsidian.

Then, in Obsidian, open **Settings → Community plugins** and enable
**Local Whisper**.

## Configure

Open **Settings → Local Whisper** and fill in:

- **Whisper API URL** — the base URL of your Whisper server, for example
  `http://192.168.50.149:8001`.
- **Endpoint** — the transcription path appended to the API URL, for
  example `/v1/audio/transcriptions/`.
- **API token** — sent as `Authorization: Bearer <token>`. Leave empty if
  your server does not require one.
- **Request timeout (seconds)** — how long to wait for a transcription
  before giving up.

### Optional hotkey

The command **Start / Stop Voice Transcription** has no hotkey bound by
default. Assign one yourself in **Settings → Hotkeys** if you want one.

## Use

Start and stop recording either from the command palette
(**Start / Stop Voice Transcription**) or by clicking the microphone icon
in the ribbon — both trigger the same start/stop behavior. While active,
the status bar shows `Recording…` and then `Transcribing…`. Only one
recording or transcription can be in progress at a time.

When the transcription returns, it is inserted at the cursor position or
in place of the selection that was current in the note where recording
began — not wherever the cursor happens to be when the result arrives. If
that note or selection is no longer available (for example, because you
switched to a different note or the tab was closed), the transcription is
never dropped: the plugin falls back to copying it to the clipboard, and
if that also fails, it shows a modal containing the text so you can copy
it manually.

Timeouts, authentication failures, server errors, malformed responses, and
a missing editor each produce a clear notice rather than failing silently.

Recording silence or background noise can still insert text: the deployed
Whisper model is known to hallucinate short phrases (observed: a
one-second silent fixture returned `" Thank you."` with a
`language_probability` of `0.2257`) rather than returning empty text, so a
successful-looking insertion is not proof it heard you correctly.

## Troubleshooting microphone access on Flatpak

If recording fails to start because the microphone is unavailable, check
whether Flatpak Obsidian actually has microphone permission:

```bash
flatpak info --show-permissions md.obsidian.Obsidian
```

Look for `microphone` (or `pulseaudio`) in the listed permissions. If it
is missing, grant it with Flatseal or `flatpak override`.

## Manual acceptance test (Flatpak Obsidian)

Automated tests cannot exercise a real microphone or a live network
service, so this MVP requires one manual pass in Flatpak Obsidian before a
release is considered verified:

1. Copy `main.js`, `manifest.json`, and `styles.css` into the vault plugin
   folder.
2. Enable the plugin and enter the bearer token.
3. Open a Markdown note and place the cursor.
4. Start recording through the command or ribbon, speak a short phrase,
   and stop.
5. Confirm persistent recording status, microphone release, successful
   transcription, and insertion at the saved cursor.
6. Repeat while switching notes during transcription and confirm that the
   text is not inserted into the newly focused note (it should go to the
   originally captured note, or to the clipboard/modal recovery path if
   that note is no longer available).

**Note on step 4:** the deployed Whisper model is known to hallucinate a
short phrase (observed: `" Thank you."`) when given silence or background
noise, rather than returning empty text. Getting inserted text back after
step 4 is therefore not by itself proof that the model heard your spoken
phrase correctly — read back the inserted text and confirm it actually
matches what you said, rather than just confirming that some text
appeared.

## Automated release verification

Before a release, run:

```bash
npm test && npm run typecheck && npm run build && git diff --check
```

This expects: all tests pass, TypeScript reports no errors, `main.js` is
produced, and Git reports no whitespace errors.

## Live API smoke test

`scripts/live-smoke.sh` is an opt-in, non-sensitive contract check against
your real Whisper server. It is separate developer tooling, not plugin
code, and is never run automatically. It generates a one-second silent WAV
fixture locally (only in a temporary directory, cleaned up on exit),
uploads it, and checks that the response has the expected shape.

Run it with your token supplied through the environment — never commit a
real token anywhere, including in this file:

```bash
WHISPER_API_TOKEN="<your token>" npm run smoke:live
```

`WHISPER_API_URL` is optional and defaults to
`http://192.168.50.149:8001/v1/audio/transcriptions/`; set it to override
the target server.

The script prints `Whisper API returned a valid transcription response.`
and exits `0` when the server is reachable, the token is accepted, the
HTTP response is a success status, and the JSON body has a string `text`
property — whether or not that string is empty. A silent fixture is
expected to yield empty text, so the script reports empty vs. non-empty
text as a separate line for you to read. Neither outcome by itself proves
the server transcribes speech correctly: an empty result is simply the
expected case for silence, and a non-empty result is not proof of a real
transcription either, because Whisper models can hallucinate short text
on silence or noise instead of returning nothing — this deployment has
been observed doing exactly that, returning `" Thank you."` for the
silent fixture. Only a spoken-audio recording (see the manual acceptance
test above), checked against what was actually said, can confirm the
server transcribes speech correctly. The script exits `1`, with an
explanatory message on stderr and no useful stdout, if the token is
missing, the server is unreachable, the server returns a non-2xx status,
or the response body does not parse as JSON with a string `text`
property. The token itself is never printed, logged, or written to a file
by this script.
