let liveScanners = 0;

/** True while a camera scan session is live; the shake detector stays quiet then. */
export function isScannerActive(): boolean {
  return liveScanners > 0;
}

/** Counts one live scan session (lib/scanner.ts). Returns the function that ends it. */
export function scannerStarted(): () => void {
  liveScanners += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    liveScanners = Math.max(0, liveScanners - 1);
  };
}
