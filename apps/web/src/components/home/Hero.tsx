import { useRef, type PointerEvent, type RefObject } from 'react';
import { Out } from './parts';
import { Portrait, useLivePortraits } from './portraits';
import { Rich, type Words } from './copy';
import type { Network } from './useNetwork';

/** The faces that go with the network on a wide screen; LandingPage moves them with every drawn frame. */
export function ChainFaces({ words, layer }: { words: Words; layer: RefObject<HTMLDivElement | null> }) {
  const { chain } = words.copy.hero;
  useLivePortraits(layer);
  return (
    <div className="home-faces" ref={layer} aria-hidden="true">
      {chain.map((name, i) => <span key={i} className={i ? undefined : 'you'}><Portrait who={i} /><b>{name}</b></span>)}
      {chain.slice(1).map((_, i) => <i key={i}>{i + 1}</i>)}
    </div>
  );
}

/** The same chain as a row under the picture: on a phone, and without WebGL. */
function ChainRow({ words }: { words: Words }) {
  const row = useRef<HTMLOListElement>(null);
  useLivePortraits(row);
  return <ol ref={row}>{words.copy.hero.chain.map((name, i) => <li key={i} className={i ? undefined : 'you'}><Portrait who={i} /><span>{name}</span></li>)}</ol>;
}

/** What it is, beside the network with the four handshakes between you and a stranger. */
export function Hero({ words, network, anchored, picture }: {
  words: Words;
  network: RefObject<Network | null>;
  /** The faces stand on the network itself, so the row under it is only for screen readers. */
  anchored: boolean;
  /** Without WebGL a still picture of the app's graph stands in. */
  picture: boolean;
}) {
  const { hero } = words.copy;
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    network.current?.turn({ x: event.movementX, y: event.pointerType === 'mouse' ? event.movementY : 0 });
  };
  const grab = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button || !network.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    network.current.turn({ x: 0, y: 0 });
  };
  return (
    <section className="home-night home-hero dark" id="top" data-part="hero" data-scene="hero" aria-labelledby="home-title">
      <div className="home-wrap">
        <div className="opening" data-words>
          <h1 id="home-title" tabIndex={-1}>{hero.title}{words.gap}<em>{hero.titleAccent}</em></h1>
          <p className="lead">{hero.scale} <Out href="https://arxiv.org/abs/1111.4570">{hero.proof}</Out></p>
        </div>
        <figure>
          <div className="stage" data-stage role="img" aria-label={hero.network} onPointerDown={grab} onPointerMove={drag} onLostPointerCapture={() => network.current?.turn(null)}>
            {picture ? <img src="/landing/app/circle-graph-dark.webp" alt="" /> : null}
          </div>
          <figcaption className={anchored ? 'anchored' : undefined}>
            {anchored ? <ol>{hero.chain.map((name, i) => <li key={i}>{name}</li>)}</ol> : <ChainRow words={words} />}
            <p>{hero.chainLength}</p>
          </figcaption>
        </figure>
        <div className="reasons" data-words>
          <p className="security">
            {hero.sharedLoss} <strong>{hero.security}</strong> <a href="#history" aria-label={hero.securityProofLabel}>{hero.proof}</a>
          </p>
          <p>{hero.latent}</p>
          <p><Rich text={hero.limit} /> <Out className="dunbar" href="https://www.cambridge.org/core/journals/behavioral-and-brain-sciences/article/abs/coevolution-of-neocortical-size-group-size-and-language-in-humans/4290FF4D7362511136B9A15A96E74FEF">{hero.dunbar}</Out></p>
        </div>
      </div>
    </section>
  );
}
