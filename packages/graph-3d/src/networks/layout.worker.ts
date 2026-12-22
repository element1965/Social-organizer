import { layoutNetworks, type LayoutJob } from './layout.js';

// The package is compiled with the DOM types, where `self` is a window: only these two are used.
const port = self as unknown as {
  onmessage: ((event: { data: LayoutJob }) => void) | null;
  postMessage: (message: unknown, transfer: Transferable[]) => void;
};

port.onmessage = ({ data }) => {
  for (const part of layoutNetworks(data, 120, () => performance.now())) {
    if (part) port.postMessage(part, [part.xyz.buffer as ArrayBuffer]);
  }
};
