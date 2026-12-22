import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import type { NetworksData } from './data';
import { NetworksScene, type NetworksInsets } from './scene';

export type { NetworksInsets };

export interface AllNetworksGraphProps {
  data: NetworksData;
  sceneTheme: 'light' | 'dark';
  /** Position of the chosen person, or null */
  person: number | null;
  /** The chosen network by its place in `data.networks` (`networks.length` is the people without links), or null */
  network: number | null;
  /** A tap on a person, or on empty space (null) */
  onPerson: (person: number | null) => void;
  /** 0..1 while the people are being placed */
  onProgress?: (progress: number) => void;
  /** UI over the canvas, in CSS px: the picture is centred in what is left */
  insets: NetworksInsets;
  /** No motion of its own, besides what `prefers-reduced-motion` already asks for */
  motionPaused?: boolean;
  /** Accessible name of the picture */
  label: string;
  deletedLabel: string;
  aloneLabel: string;
  /** Language of the numbers on the picture */
  language: string;
}

export interface AllNetworksGraphHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
}

/**
 * Every network at once, also the ones that are not connected to each other. NetworkGraph is built around one
 * person (rings by depth, a layout kept per centre, several three.js objects per person); here there is no
 * centre and there may be ten thousand people, so this is a separate, much plainer scene. See scene.ts.
 */
export const AllNetworksGraph = forwardRef<AllNetworksGraphHandle, AllNetworksGraphProps>(function AllNetworksGraph(
  { data, sceneTheme, person, network, onPerson, onProgress, insets, motionPaused = false, label, deletedLabel, aloneLabel, language },
  ref,
) {
  const boxRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<NetworksScene | null>(null);
  const latest = useRef({ onPerson, onProgress, sceneTheme, person, network, insets, motionPaused, deletedLabel, aloneLabel, language });
  latest.current = { onPerson, onProgress, sceneTheme, person, network, insets, motionPaused, deletedLabel, aloneLabel, language };

  useLayoutEffect(() => {
    const box = boxRef.current!;
    // A canvas of its own for every scene: a disposed WebGL context cannot be used again
    const canvas = document.createElement('canvas');
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;outline-offset:-3px';
    canvas.className = 'so-focus';
    box.prepend(canvas);
    const now = latest.current;
    const scene = new NetworksScene(
      canvas, labelsRef.current!, data,
      { deleted: now.deletedLabel, alone: now.aloneLabel, language: now.language },
      {
        onPerson: (p) => latest.current.onPerson(p),
        onProgress: (p) => latest.current.onProgress?.(p),
      },
      { width: box.clientWidth, height: box.clientHeight },
      now.insets,
    );
    sceneRef.current = scene;

    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const calm = () => scene.setReduced(still.matches || latest.current.motionPaused);
    calm();
    still.addEventListener('change', calm);
    scene.setTheme(now.sceneTheme);
    scene.setInsets(now.insets);
    scene.select(now.person, now.network, false);
    scene.restoreView();

    const observer = new ResizeObserver(() => scene.resize(box.clientWidth, box.clientHeight));
    observer.observe(box);
    return () => {
      still.removeEventListener('change', calm);
      observer.disconnect();
      scene.dispose();
      canvas.remove();
      sceneRef.current = null;
    };
  }, [data]);

  useEffect(() => {
    sceneRef.current?.setReduced(motionPaused || window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }, [motionPaused]);
  useEffect(() => sceneRef.current?.setTheme(sceneTheme), [sceneTheme]);
  useEffect(() => sceneRef.current?.setTexts({ deleted: deletedLabel, alone: aloneLabel, language }), [deletedLabel, aloneLabel, language]);
  useEffect(() => {
    boxRef.current?.querySelector('canvas')?.setAttribute('aria-label', label);
  }, [label, data]);
  const { top, right, bottom, left } = insets;
  useEffect(() => sceneRef.current?.setInsets({ top, right, bottom, left }), [top, right, bottom, left]);
  // The first selection is applied when the scene is made
  const shown = useRef({ data, person, network });
  useEffect(() => {
    const before = shown.current;
    shown.current = { data, person, network };
    if (before.data === data && (before.person !== person || before.network !== network)) {
      sceneRef.current?.select(person, network, true);
    }
  }, [data, person, network]);

  useImperativeHandle(ref, () => ({
    zoomIn: () => sceneRef.current?.zoom(0.7),
    zoomOut: () => sceneRef.current?.zoom(1 / 0.7),
    fit: () => sceneRef.current?.fit(true),
  }), []);

  return (
    <div ref={boxRef} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
      <div ref={labelsRef} aria-hidden dir="ltr" style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }} />
    </div>
  );
});
