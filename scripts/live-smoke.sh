#!/usr/bin/env bash
#
# Opt-in live contract check for the LAN Whisper API described in README.md.
# This is standalone developer tooling, not plugin code: it runs under Node
# and curl on the developer's machine and is invoked manually via
# `npm run smoke:live`. It is never run automatically, never invoked by the
# plugin, and its fixture is never saved outside a temporary directory.
#
# Requirements:
#   - WHISPER_API_TOKEN must be exported in the environment. Its value is
#     never printed, logged, or written to a file by this script, and shell
#     tracing (`set -x`) is intentionally never enabled here.
#   - Optionally, WHISPER_API_URL overrides the default LAN endpoint.
#   - curl and node must be on PATH.
#
# What this proves and what it does not:
#   A one-second silent WAV fixture is generated locally and uploaded. A
#   successful run confirms the server is reachable, the token is accepted,
#   the HTTP response is a success status, and the JSON body has a string
#   `text` property -- even if that string is empty, which is the expected
#   result for silence. It cannot prove the server actually transcribes
#   speech: only the manual spoken-audio acceptance test in README.md can
#   prove a non-empty transcription. So this script succeeds whenever the
#   response has a valid transcription-contract shape, and it separately and
#   clearly reports whether the returned text was empty or non-empty so a
#   human reading the output can tell the difference.
#
# Exit codes:
#   0 - HTTP success and the response body is a valid transcription contract
#       (a JSON object with a string "text" property), whether or not that
#       string is empty.
#   1 - WHISPER_API_TOKEN is unset, the request could not reach the server,
#       the server returned a non-2xx HTTP status, or the response body did
#       not parse as JSON with a string "text" property.

set -euo pipefail

DEFAULT_WHISPER_API_URL="http://192.168.50.149:8001/v1/audio/transcriptions/"
WHISPER_API_URL="${WHISPER_API_URL:-$DEFAULT_WHISPER_API_URL}"

if [ -z "${WHISPER_API_TOKEN:-}" ]; then
  echo "Error: WHISPER_API_TOKEN is not set." >&2
  echo "Export it before running this script, e.g.:" >&2
  echo "  WHISPER_API_TOKEN=\"<token>\" npm run smoke:live" >&2
  echo "Its value is read from the environment only; this script never prints it." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

FIXTURE_WAV="$TMP_DIR/fixture.wav"
RESPONSE_JSON="$TMP_DIR/response.json"
GENERATOR="$TMP_DIR/generate-silence-wav.cjs"
PARSER="$TMP_DIR/parse-response.cjs"

# --- Checked-in JavaScript snippet: generates a one-second, 16 kHz, mono,
# 16-bit PCM WAV fixture of silence using only Node standard APIs (fs/Buffer).
# Written to the temp dir at run time so nothing lands in the repo. ---
cat >"$GENERATOR" <<'NODE_EOF'
"use strict";
const fs = require("fs");

const outPath = process.argv[2];
const sampleRate = 16000;
const durationSeconds = 1;
const numChannels = 1;
const bitsPerSample = 16;

const numSamples = sampleRate * durationSeconds;
const blockAlign = (numChannels * bitsPerSample) / 8;
const byteRate = sampleRate * blockAlign;
const dataSize = numSamples * blockAlign;

const header = Buffer.alloc(44);
header.write("RIFF", 0, "ascii");
header.writeUInt32LE(36 + dataSize, 4);
header.write("WAVE", 8, "ascii");
header.write("fmt ", 12, "ascii");
header.writeUInt32LE(16, 16); // fmt chunk size for PCM
header.writeUInt16LE(1, 20); // audio format: PCM
header.writeUInt16LE(numChannels, 22);
header.writeUInt32LE(sampleRate, 24);
header.writeUInt32LE(byteRate, 28);
header.writeUInt16LE(blockAlign, 32);
header.writeUInt16LE(bitsPerSample, 34);
header.write("data", 36, "ascii");
header.writeUInt32LE(dataSize, 40);

// Silence: every sample is zero.
const data = Buffer.alloc(dataSize);

fs.writeFileSync(outPath, Buffer.concat([header, data]));
NODE_EOF

node "$GENERATOR" "$FIXTURE_WAV"

if ! HTTP_STATUS="$(curl -sS -o "$RESPONSE_JSON" -w '%{http_code}' \
  --max-time 30 \
  -X POST \
  -H "Authorization: Bearer ${WHISPER_API_TOKEN}" \
  -F "file=@${FIXTURE_WAV};type=audio/wav" \
  "$WHISPER_API_URL")"; then
  echo "Error: could not reach ${WHISPER_API_URL}." >&2
  exit 1
fi

if [ "$HTTP_STATUS" -lt 200 ] || [ "$HTTP_STATUS" -ge 300 ]; then
  echo "Error: Whisper API request failed with HTTP status ${HTTP_STATUS}." >&2
  exit 1
fi

# --- Checked-in JavaScript snippet: validates the response contract and
# reports, without ever touching the token, whether the returned text was
# empty or non-empty. ---
cat >"$PARSER" <<'NODE_EOF'
"use strict";
const fs = require("fs");

const responsePath = process.argv[2];
let parsed;
try {
  parsed = JSON.parse(fs.readFileSync(responsePath, "utf8"));
} catch {
  console.error("Error: response body was not valid JSON.");
  process.exit(1);
}

if (typeof parsed !== "object" || parsed === null || typeof parsed.text !== "string") {
  console.error('Error: response JSON did not contain a string "text" property.');
  process.exit(1);
}

console.log("Whisper API returned a valid transcription response.");
if (parsed.text.length > 0) {
  console.log(
    "Transcription text: non-empty. This does not by itself prove correct " +
      "transcription: Whisper models can hallucinate text on silence or " +
      "noise (observed on this deployment: a silent fixture returning " +
      "\" Thank you.\"), and this fixture is silent. Only the manual " +
      "spoken-audio acceptance test can confirm real transcription.",
  );
} else {
  console.log(
    "Transcription text: empty. This is expected for a silent fixture and does " +
      "not indicate failure; only a spoken-audio fixture (manual acceptance " +
      "test) can prove a non-empty transcription.",
  );
}
NODE_EOF

node "$PARSER" "$RESPONSE_JSON"
