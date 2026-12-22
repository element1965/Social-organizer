import { layoutNetworks, type LayoutJob, type LayoutPart } from './layout';

/** Time the layout may take from one frame when it has to run on the page. */
const SLICE_MS = 7;

/** Runs the layout in a worker, or in short slices on the page where a worker cannot start. Returns a stop. */
export function runLayout(job: LayoutJob, onPart: (part: LayoutPart) => void): () => void {
  let stop = () => {};
  const slices = () => {
    const parts = layoutNetworks(job, 120, () => performance.now());
    let timer = 0;
    const run = () => {
      const until = performance.now() + SLICE_MS;
      while (performance.now() < until) {
        const next = parts.next();
        if (next.done) return;
        if (next.value) onPart(next.value);
      }
      timer = window.setTimeout(run, 0);
    };
    run();
    stop = () => window.clearTimeout(timer);
  };
  try {
    const worker = new Worker(new URL('./layout.worker.js', import.meta.url), { type: 'module' });
    let answered = false;
    worker.onmessage = (event: MessageEvent<LayoutPart>) => {
      answered = true;
      onPart(event.data);
      if (event.data.progress >= 1) worker.terminate();
    };
    worker.onerror = (event) => {
      worker.terminate();
      // The script did not load: start again on the page
      if (!answered) slices();
      else console.error('[AllNetworksGraph] the layout stopped:', event.message);
    };
    stop = () => worker.terminate();
    worker.postMessage(job);
  } catch {
    slices();
  }
  return () => stop();
}
