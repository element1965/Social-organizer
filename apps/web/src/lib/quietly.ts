let running = 0;
let failures = 0;

/**
 * Loads code the page does without for now (main.tsx, App.tsx). When it does not come, the page on screen stays:
 * the reload after a missing file (`vite:preloadError`, main.tsx) is only for files a screen waits for. Rejects like
 * `work`, so the caller can try again.
 */
export async function quietly(work: () => Promise<unknown>): Promise<void> {
  running++;
  try {
    await work();
  } catch (error) {
    failures++;
    // Nobody asked about this failure (offline, or no file was missing): it must not excuse a later one
    setTimeout(() => { failures = Math.max(0, failures - 1); }, 100);
    throw error;
  } finally {
    running--;
  }
}

/**
 * Calls `needed` when the file that has just failed to load is one a screen waits for. The event does not name the
 * file in every browser, but a quiet load rejects right after its own event, before the next task.
 */
export function unlessQuiet(needed: () => void): void {
  if (running === 0) {
    needed();
    return;
  }
  setTimeout(() => {
    if (failures > 0) failures--;
    else needed();
  }, 0);
}
