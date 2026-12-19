/**
 * A private file as a response. PDFs and photos open in the browser; anything else downloads. Nothing
 * served here can run scripts, and nothing is kept in a shared cache.
 */
export function privateFileResponse(file: { filename: string; mime: string; bytes: Buffer }, download = false) {
  const safeName = file.filename.replace(/[^\w. -]/g, '_') || 'file';
  const inline = !download && (file.mime === 'application/pdf' || /^image\/(jpeg|png|webp|gif)$/.test(file.mime));
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      'Content-Type': file.mime,
      'Content-Length': String(file.bytes.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
      // A sandboxed page cannot show a PDF, so PDFs go without the sandbox (they cannot run scripts here anyway).
      ...(file.mime === 'application/pdf' ? {} : { 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }),
    },
  });
}
