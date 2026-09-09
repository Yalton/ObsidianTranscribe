export async function buildMultipartAudio(
  audio: Blob,
  filename: string,
  boundary: string = crypto.randomUUID(),
): Promise<{ body: ArrayBuffer; contentType: string }> {
  if (/[\r\n"\\/]/.test(filename)) {
    throw new Error("Filename contains unsafe multipart characters.");
  }

  const mimeType = audio.type || "application/octet-stream";
  const prefix = new TextEncoder().encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
  );
  const audioBytes = new Uint8Array(await audio.arrayBuffer());
  const suffix = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
  const bytes = new Uint8Array(prefix.length + audioBytes.length + suffix.length);

  bytes.set(prefix);
  bytes.set(audioBytes, prefix.length);
  bytes.set(suffix, prefix.length + audioBytes.length);

  return {
    body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}
