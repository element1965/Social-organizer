/** Runs `work` in the browser's idle time, `delay` ms from now at the earliest. Returns a function that calls it off. */
export function whenIdle(work: () => void, delay: number): () => void {
  let idle: number | undefined;
  const timer = window.setTimeout(() => {
    // Safari has no requestIdleCallback
    if (typeof window.requestIdleCallback !== 'function') work();
    else idle = window.requestIdleCallback(work, { timeout: 2000 });
  }, delay);
  return () => {
    window.clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
  };
}
