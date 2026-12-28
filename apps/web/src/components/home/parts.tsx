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
