# Obsidian Local Whisper Plugin Specification

## 1. Project Overview

### Working Name
**Obsidian Local Whisper**

### Purpose
Create a lightweight Obsidian plugin that allows the user to record speech directly inside Obsidian, send the resulting audio file to a self-hosted Whisper transcription API running on another machine on the local network, and insert the returned transcription into the currently active Markdown document.

The plugin should avoid all third-party transcription services.

The primary design goal is simplicity:

```text
Microphone
    ↓
Obsidian Plugin
    ↓
Audio Recording
    ↓
Local Network Whisper API
    ↓
Transcribed Text
    ↓
Current Obsidian Note
```

The plugin must work reliably with Obsidian installed through Flatpak on Fedora.

---

## 2. Core Goals

The plugin should:

1. Record microphone audio directly from Obsidian.
2. Send the completed recording to a configurable Whisper API endpoint.
3. Receive transcription text from the API.
4. Insert the transcription at the current cursor position.
5. Work with Obsidian installed through Flatpak.
6. Require no local Whisper installation inside the Obsidian environment.
7. Require no local FFmpeg or Python execution from the plugin.
8. Allow the Whisper API URL to be configured through Obsidian settings.
9. Provide clear recording and transcription status feedback.
10. Remain small and easy to maintain.

---

## 3. Non-Goals

The initial version should **not** attempt to:

- Run Whisper locally inside Obsidian.
- Manage Whisper models.
- Execute host Python scripts.
- Execute FFmpeg from the Flatpak.
- Perform speaker diarization.
- Perform real-time streaming transcription.
- Automatically summarize or rewrite dictated text.
- Use OpenAI, Google, AssemblyAI, or other hosted transcription APIs.
- Provide a full audio editor.

These may be considered later.

---

## 4. Target Environment

Primary development environment:

```text
OS: Fedora Linux
Obsidian: Flatpak installation
Plugin language: TypeScript
Runtime: Obsidian / Electron
Whisper: Remote self-hosted API
Network: Local LAN
Vault: Local filesystem
```

The Whisper service is expected to run on another machine accessible through an address such as:

```text
http://192.168.1.50:8000
```

or:

```text
http://whisper-server.local:8000
```

---

## 5. High-Level Architecture

```text
┌──────────────────────────────┐
│           Obsidian           │
│                              │
│  ┌────────────────────────┐  │
│  │ Local Whisper Plugin   │  │
│  │                        │  │
│  │ Recorder               │  │
│  │ API Client             │  │
│  │ Editor Integration     │  │
│  │ Settings               │  │
│  └───────────┬────────────┘  │
└──────────────┼───────────────┘
               │
               │ HTTP
               │ Audio file
               ▼
┌──────────────────────────────┐
│      Whisper API Server      │
│                              │
│  Audio → Whisper → Text      │
└──────────────┬───────────────┘
               │
               │ JSON response
               ▼
        Insert into note
```

Obsidian should function only as the recording and client interface.

All transcription processing remains server-side.

---

## 6. Primary Workflow

### 6.1 Start Recording

The user activates:

```text
Start Voice Transcription
```

using either:

- Command Palette
- Ribbon microphone button
- Configurable hotkey

The plugin requests microphone access using:

```ts
navigator.mediaDevices.getUserMedia({
    audio: true
});
```

The plugin then starts a `MediaRecorder`.

---

### 6.2 Record Audio

Audio chunks are stored in memory:

```ts
const chunks: Blob[] = [];

recorder.ondataavailable = event => {
    chunks.push(event.data);
};
```

The plugin should display an obvious recording state.

Example:

```text
🎙 Recording...
```

The ribbon icon may also visually indicate the active state.

---

### 6.3 Stop Recording

The same command/button should stop the active recording.

Example interaction:

```text
Ctrl + Shift + R
    ↓
Recording starts

Ctrl + Shift + R
    ↓
Recording stops
```

After stopping:

```text
Recording
    ↓
Create Blob
    ↓
Send to Whisper API
```

---

## 7. Audio Handling

The plugin should use the browser/Electron `MediaRecorder` API.

Preferred output:

```text
audio/webm
```

or whichever supported audio MIME type the runtime provides.

The plugin should **not** convert the recording locally.

Because the Whisper API is expected to accept common audio/video formats, the raw recorded file should be uploaded directly.

Example:

```ts
const audioBlob = new Blob(chunks, {
    type: recorder.mimeType
});
```

Filename example:

```text
obsidian-recording-2026-08-20T12-45-00.webm
```

---

## 8. Whisper API Integration

### 8.1 Configuration

The plugin should expose settings for:

```text
API URL
Endpoint Path
API Key / Token
Request Timeout
Language
```

Example:

```text
API URL:
http://192.168.1.50:8000

Endpoint:
 /transcribe
```

Combined:

```text
http://192.168.1.50:8000/transcribe
```

---

## 9. Suggested API Contract

The plugin should support a multipart upload.

Example request:

```http
POST /transcribe
Content-Type: multipart/form-data
```

Form data:

```text
file = recording.webm
```

Optional parameters:

```text
language=en
task=transcribe
```

Expected response:

```json
{
  "text": "This is the transcribed text."
}
```

The plugin should initially assume that the transcription resides at:

```text
response.text
```

This may later be made configurable if needed.

---

## 10. API Client

A dedicated API client should handle network communication.

Example interface:

```ts
interface TranscriptionClient {
    transcribe(audio: Blob): Promise<string>;
}
```

Potential implementation:

```ts
class WhisperClient implements TranscriptionClient {
    constructor(private settings: WhisperSettings) {}

    async transcribe(audio: Blob): Promise<string> {
        const form = new FormData();

        form.append(
            "file",
            audio,
            "recording.webm"
        );

        const response = await fetch(
            `${this.settings.apiUrl}${this.settings.endpoint}`,
            {
                method: "POST",
                body: form
            }
        );

        if (!response.ok) {
            throw new Error(
                `Whisper API returned ${response.status}`
            );
        }

        const result = await response.json();

        return result.text;
    }
}
```

If browser-style `fetch()` causes networking or CORS issues inside Obsidian, the plugin should use Obsidian's network APIs where appropriate.

---

## 11. Editor Integration

Once transcription succeeds, the result should be inserted into the currently active Markdown editor.

Example:

```ts
const editor =
    this.app.workspace.activeEditor?.editor;

if (!editor) {
    throw new Error("No active editor");
}

editor.replaceSelection(transcription);
```

Default behavior:

```text
Insert at current cursor position
```

If text is selected, replacing the selected region is acceptable.

---

## 12. Insert Modes

The plugin should support several insertion modes.

### Mode 1 — Cursor

Default.

```text
Insert transcription at current cursor position.
```

### Mode 2 — Append

Append transcription to the bottom of the active note.

### Mode 3 — Voice Note

Insert a timestamped block.

Example:

```markdown
## 12:45 PM

This is the transcription of the voice note.
```

The initial MVP only requires **Cursor Mode**.

---

## 13. Commands

The plugin should register the following commands.

### MVP

```text
Start / Stop Voice Transcription
```

The command should behave as a toggle.

```text
Not Recording → Start
Recording     → Stop
```

### Later Commands

```text
Start Voice Transcription
Stop Voice Transcription
Cancel Voice Transcription
Transcribe Audio File
```

---

## 14. Ribbon Button

Add a microphone icon to the Obsidian ribbon.

Behavior:

```text
Click while idle
    ↓
Start recording

Click while recording
    ↓
Stop recording
```

Tooltip:

```text
Local Whisper Transcription
```

---

## 15. Hotkeys

Commands should be registered through Obsidian's command API so the user can assign normal Obsidian hotkeys.

Suggested hotkey:

```text
Ctrl + Shift + R
```

The plugin should not hard-code the hotkey.

---

## 16. Status Feedback

The user should always know which stage the plugin is in.

Possible states:

```ts
enum TranscriptionState {
    Idle,
    Recording,
    Uploading,
    Transcribing,
    Complete,
    Error
}
```

Example notifications:

```text
🎙 Recording...

Sending recording...

Transcribing...

Transcription inserted.

Transcription failed.
```

Recording status should ideally remain visible until recording stops.

---

## 17. Settings

Example settings model:

```ts
interface WhisperPluginSettings {
    apiUrl: string;
    endpoint: string;

    apiKey?: string;

    language?: string;

    insertMode:
        | "cursor"
        | "append"
        | "voice-note";

    addTimestamp: boolean;

    timeoutSeconds: number;
}
```

Defaults:

```ts
const DEFAULT_SETTINGS: WhisperPluginSettings = {
    apiUrl: "http://localhost:8000",
    endpoint: "/transcribe",

    language: "auto",

    insertMode: "cursor",

    addTimestamp: false,

    timeoutSeconds: 120
};
```

---

## 18. Settings UI

Settings page:

```text
Local Whisper
────────────────────────────────

Whisper API URL
[ http://192.168.1.50:8000 ]

Endpoint
[ /transcribe ]

API Key
[ ************************ ]

Language
[ Auto ▼ ]

Insert Mode
[ Current Cursor ▼ ]

Add Timestamp
[ ]

Request Timeout
[ 120 ] seconds

[Test Connection]
```

---

## 19. Test Connection

A test button should verify that Obsidian can reach the Whisper service.

Example result:

```text
Whisper server reachable.
```

or:

```text
Could not connect to Whisper server.
```

Ideally the Whisper API should expose:

```http
GET /health
```

Response:

```json
{
  "status": "ok"
}
```

If no health endpoint exists, connection testing may be omitted from the MVP.

---

## 20. Flatpak Considerations

The plugin must be designed with Flatpak limitations in mind.

### Allowed

The design should rely on:

```text
Microphone access
Network access
Vault file access
Electron APIs
Obsidian APIs
```

### Avoid

The plugin should avoid invoking:

```text
python
ffmpeg
whisper
bash
host executables
external binaries
```

from within Obsidian.

Those operations are unnecessary because transcription processing occurs on the external Whisper server.

---

## 21. Flatpak Debugging

If microphone access fails:

```bash
flatpak info --show-permissions md.obsidian.Obsidian
```

Flatseal may also be used to inspect Obsidian Flatpak permissions.

Potential areas to inspect:

```text
Microphone
Audio
Network
Filesystem
```

---

## 22. Plugin Installation

Plugin directory:

```text
<Vault>/.obsidian/plugins/obsidian-local-whisper/
```

Required files:

```text
main.js
manifest.json
styles.css
```

Example:

```text
MyVault/
└── .obsidian/
    └── plugins/
        └── obsidian-local-whisper/
            ├── main.js
            ├── manifest.json
            └── styles.css
```

Avoid depending on symlinks during early development because Flatpak filesystem restrictions may produce unexpected behavior when symlink targets exist outside permitted paths.

Prefer copying compiled files directly into the plugin directory.

---

## 23. Development Structure

Recommended source layout:

```text
obsidian-local-whisper/
├── src/
│   ├── main.ts
│   ├── recorder.ts
│   ├── whisper-client.ts
│   ├── settings.ts
│   ├── editor.ts
│   └── types.ts
│
├── manifest.json
├── styles.css
├── esbuild.config.mjs
├── package.json
├── tsconfig.json
└── README.md
```

---

## 24. Module Responsibilities

### `main.ts`

Responsibilities:

```text
Plugin lifecycle
Commands
Ribbon icon
State coordination
```

---

### `recorder.ts`

Responsibilities:

```text
Microphone access
MediaRecorder
Audio chunks
Start recording
Stop recording
Cancel recording
```

Example API:

```ts
class AudioRecorder {

    async start(): Promise<void>;

    async stop(): Promise<Blob>;

    cancel(): void;

    isRecording(): boolean;
}
```

---

### `whisper-client.ts`

Responsibilities:

```text
HTTP communication
Authentication
Multipart upload
Response parsing
Timeout handling
```

---

### `editor.ts`

Responsibilities:

```text
Insert transcription
Append transcription
Voice note formatting
```

---

### `settings.ts`

Responsibilities:

```text
Plugin settings model
Defaults
Settings UI
Persistence
```

---

## 25. Main Controller Flow

Pseudo-code:

```ts
async toggleRecording() {

    if (!recorder.isRecording()) {

        await recorder.start();

        setState("recording");

        return;
    }

    setState("uploading");

    const audio = await recorder.stop();

    setState("transcribing");

    const text = await whisper.transcribe(audio);

    insertIntoEditor(text);

    setState("complete");
}
```

---

## 26. Error Handling

The plugin should handle:

### Microphone failure

```text
Microphone permission denied.
```

### API unreachable

```text
Unable to connect to Whisper server.
```

### API error

```text
Whisper server returned HTTP 500.
```

### Invalid response

```text
Whisper response did not contain transcription text.
```

### No editor

```text
No active Markdown editor.
```

### Timeout

```text
Transcription request timed out.
```

The plugin must never silently discard a completed transcription.

---

## 27. Recording Cleanup

When recording ends, microphone tracks should always be stopped.

Example:

```ts
stream.getTracks().forEach(track => {
    track.stop();
});
```

Cleanup should occur after:

```text
successful recording
cancel
plugin unload
recording error
```

---

## 28. Security

The intended server is a trusted machine on the local network.

However, configuration should support:

```text
HTTP
HTTPS
Optional bearer token
```

Example:

```http
Authorization: Bearer <token>
```

The token should be stored using normal Obsidian plugin settings storage.

The plugin should never send audio anywhere except the configured endpoint.

---

## 29. MVP Scope

Version `0.1.0` should contain only:

```text
Microphone recording
Start/stop command
Ribbon microphone button
Whisper API URL setting
Multipart audio upload
Transcription response parsing
Insert at cursor
Basic status notifications
Basic error handling
```

This should be implemented before adding additional functionality.

---

## 30. Phase 2

After the MVP is stable:

```text
Hotkey-oriented dictation
Append mode
Voice Note mode
Timestamp support
API authentication
Language configuration
Test Connection button
Recording timer
Cancel recording
```

---

## 31. Phase 3

Possible later features:

### Transcribe Existing Audio

Right-click an audio file:

```text
Transcribe with Local Whisper
```

Supported inputs may include:

```text
.wav
.mp3
.m4a
.webm
.ogg
.mp4
.mkv
```

The actual supported formats are determined by the Whisper API.

---

### Automatic Companion Notes

Example:

```text
meeting-recording.mp3
meeting-recording.md
```

---

### Audio Archiving

Optionally save recorded audio into:

```text
Vault/Attachments/Voice/
```

Example:

```text
2026-08-20-124500.webm
```

and optionally embed it:

```markdown
![[2026-08-20-124500.webm]]
```

---

### Prompt Presets

If supported by the Whisper API:

```text
General Dictation
Programming
Journal
Meeting
Technical Notes
```

These could provide different Whisper prompts or configuration.

---

### Smart Formatting

A later processing stage could optionally turn transcription into Markdown structures.

Example spoken input:

```text
Create a heading called tasks.
Buy groceries.
Fix the server.
Finish the plugin.
```

Possible output:

```markdown
## Tasks

- Buy groceries
- Fix the server
- Finish the plugin
```

This should remain separate from the core transcription functionality.

---

## 32. Future Voice Command Layer

A future extension could distinguish between:

```text
Dictation Mode
Command Mode
```

Example:

```text
"Create a heading called Development Notes."
```

Command mode could invoke Obsidian editor actions rather than inserting literal text.

This should not be part of the MVP because it introduces ambiguity and additional complexity.

---

## 33. Suggested Manifest

Example:

```json
{
  "id": "obsidian-local-whisper",
  "name": "Local Whisper",
  "version": "0.1.0",
  "minAppVersion": "1.5.0",
  "description": "Record speech and transcribe it using a self-hosted Whisper API.",
  "author": "Dalton Bailey",
  "isDesktopOnly": true
}
```

The initial implementation should be desktop-only.

---

## 34. Success Criteria

The MVP is successful when the following workflow works reliably:

```text
1. Open Obsidian.

2. Open a Markdown note.

3. Place cursor somewhere in the note.

4. Press the transcription hotkey.

5. Speak.

6. Press the hotkey again.

7. Audio is sent to the local Whisper server.

8. Whisper generates transcription.

9. Transcription is returned.

10. Text appears at the cursor.
```

No manual file export, browser interface, copy/paste operation, or external transcription service should be required.

---

## 35. Design Principle

The plugin should remain deliberately thin.

```text
Obsidian owns:
    Recording
    UX
    Editor interaction

Whisper Server owns:
    Audio decoding
    Format conversion
    Model execution
    Transcription
```

This separation avoids unnecessary Flatpak complexity and allows the Whisper backend to evolve independently from the Obsidian plugin.

The core system should remain:

```text
record()
    ↓
transcribe()
    ↓
insert()
```
