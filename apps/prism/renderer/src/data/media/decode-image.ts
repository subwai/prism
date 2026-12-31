/**
 * Resolves once the image at `url` has loaded and decoded, so it can paint at once. Rejects if it
 * can't, or once `signal` aborts, which also stops the load.
 */
export async function decodeImage(url: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const image = new Image();
  const decoded = new AbortController();
  // Without a source, Chromium cancels the request, and `decode` rejects.
  signal?.addEventListener('abort', () => image.removeAttribute('src'), {
    signal: decoded.signal,
  });
  image.src = url;
  try {
    await image.decode();
  } finally {
    decoded.abort();
  }
}
