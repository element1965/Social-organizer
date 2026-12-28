import type { AnchorHTMLAttributes, ReactNode } from 'react';

const ext = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** A link that leaves the site, with a drawn arrow that stays with the last word. */
export function Out({ children, className, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a {...ext} {...rest} className={`home-out${className ? ` ${className}` : ''}`}>
      {children}{'⁠'}<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 9 9 3M4.2 3H9v4.8" /></svg>
    </a>
  );
}

export function Choice<T extends string>({ value, options, onPick, label, big }: {
  value: T;
  options: readonly (readonly [T, ReactNode])[];
  onPick: (value: T) => void;
  label?: string;
  big?: boolean;
}) {
  return (
    <div className={`home-choice${big ? ' big' : ''}`} role="group" aria-label={label}>
      {options.map(([id, name]) => (
        <button key={id} type="button" aria-pressed={value === id} onClick={() => onPick(id)}>{name}</button>
      ))}
    </div>
  );
}

/** Stops and starts the network; on every stage it moves on. */
export function Motion({ paused, label, onPress }: { paused: boolean; label: string; onPress: () => void }) {
  return <button type="button" className="home-round motion" aria-label={label} title={label} onClick={onPress}><PlayIcon paused={paused} /></button>;
}

function PlayIcon({ paused }: { paused: boolean }) {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true">
      {paused ? <path d="M6 3.8v12.4c0 .6.7 1 1.2.7l9.4-6.2a.8.8 0 0 0 0-1.4L7.2 3.1c-.5-.3-1.2.1-1.2.7Z" /> : <path d="M5 4h3.4v12H5zM11.6 4H15v12h-3.4z" />}
    </svg>
  );
}
