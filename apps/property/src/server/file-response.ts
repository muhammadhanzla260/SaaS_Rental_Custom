/**
 * A private file as a response. PDFs and photos open in the browser; anything else downloads. Nothing
 * served here can run scripts, and nothing is kept in a shared cache.
 */
/** Above this a response is sent as a stream: the host refuses a single response body over 4.5 MB (QA AM-02). */
const STREAM_ABOVE = 4 * 1024 * 1024;
const PIECE = 512 * 1024;

/** The bytes as a body: whole when small, in pieces when big. */
export function fileBody(bytes: Buffer): BodyInit {
  if (bytes.length <= STREAM_ABOVE) return new Uint8Array(bytes);
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (at >= bytes.length) { c.close(); return; }
      c.enqueue(new Uint8Array(bytes.subarray(at, at + PIECE)));
      at += PIECE;
    },
  });
}

export function privateFileResponse(file: { filename: string; mime: string; bytes: Buffer }, download = false) {
  const safeName = file.filename.replace(/[^\w. -]/g, '_') || 'file';
  const inline = !download && (file.mime === 'application/pdf' || /^image\/(jpeg|png|webp|gif)$/.test(file.mime));
  const streamed = file.bytes.length > STREAM_ABOVE;
  return new Response(fileBody(file.bytes), {
    headers: {
      'Content-Type': file.mime,
      ...(streamed ? {} : { 'Content-Length': String(file.bytes.length) }),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
      // A sandboxed page cannot show a PDF, so PDFs go without the sandbox (they cannot run scripts here anyway).
      ...(file.mime === 'application/pdf' ? {} : { 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }),
    },
  });
}
