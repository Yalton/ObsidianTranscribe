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
  expect(new TextDecoder().decode(bytes.slice(-21))).toBe("\r\n--test-boundary--\r\n");
});

it.each(["bad\r\nname.webm", "../name.webm", 'name".webm'])(
  "rejects hostile filename %j",
  async (filename) => {
    await expect(buildMultipartAudio(new Blob(["audio"]), filename, "test-boundary")).rejects.toThrow();
  },
);

it("uses the binary MIME fallback for an untyped Blob", async () => {
  const result = await buildMultipartAudio(new Blob(["audio"]), "recording.webm", "test-boundary");

  expect(new TextDecoder().decode(result.body)).toContain("Content-Type: application/octet-stream");
});
