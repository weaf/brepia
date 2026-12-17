/**
 * Convert a canvas PNG data URL to a Blob without a network request.
 *
 * Brepia's CSP intentionally forbids data: in connect-src, so fetch(dataUrl)
 * fails even though the browser successfully rendered the image. Do not
 * weaken the CSP or put the encoded preview into persisted chat messages.
 */
export function pngDataUrlToBlob(dataUrl: string): Blob {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) {
    throw new Error('Expected a base64-encoded PNG data URL');
  }
  const encoded = dataUrl.slice(prefix.length);
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error('Invalid base64 PNG data URL');
  }

  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: 'image/png' });
}
