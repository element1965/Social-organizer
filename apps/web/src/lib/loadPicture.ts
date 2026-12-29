/** Seconds to wait before each next attempt; the last one repeats. A release leaves the site silent for about ten. */
const WAITS = [1, 2, 4, 8, 15, 30];
const ATTEMPTS = 12;

/**
 * Loads a picture that is drawn by code and asks again when the request fails. The browser never does: a page opened
 * while the server is being replaced, or on a weak connection, would stay without it. Returns what stops the attempts.
 */
export function loadPicture(image: HTMLImageElement, src: string, onLoad: () => void): () => void {
  let failed = 0;
  let timer = 0;
  image.onload = onLoad;
  image.onerror = () => {
    if (++failed >= ATTEMPTS) return;
    // A new address, so a failure the browser remembers for the old one does not count.
    timer = window.setTimeout(() => {
      image.src = `${src}${src.includes('?') ? '&' : '?'}again=${failed}`;
    }, WAITS[Math.min(failed, WAITS.length) - 1]! * 1000);
  };
  image.src = src;
  return () => {
    clearTimeout(timer);
    image.onload = null;
    image.onerror = null;
  };
}
