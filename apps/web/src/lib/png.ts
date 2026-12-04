/** "data:image/png;base64,..." from a signature pad → bytes; null for anything else. */
export function pngFromDataUrl(dataUrl: unknown): Buffer | null {
  if (typeof dataUrl !== 'string' || dataUrl.length > 600_000) return null;
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  return m ? Buffer.from(m[1]!, 'base64') : null;
}
