import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

/**
 * `React.lazy` whose code can be loaded before the first render with `prepare()`. A prepared component renders at
 * once: plain `lazy` suspends even when its module is in memory, and after any Suspense fallback React holds the
 * next screen back for 300 ms. Without `prepare()`, or when it failed, it is plain `lazy`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PreparedLazy<T extends ComponentType<any>> = LazyExoticComponent<T> & { prepare: () => Promise<void> };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function preparedLazy<T extends ComponentType<any>>(load: () => Promise<T>): PreparedLazy<T> {
  let ready: T | null = null;
  // `lazy` takes an answer given inside `then` as already loaded, and does not suspend
  const loaded = (component: T) => ({
    then: (resolve: (module: { default: T }) => void) => resolve({ default: component }),
  }) as unknown as Promise<{ default: T }>;
  const component = lazy(() => (ready ? loaded(ready) : load().then((found) => ({ default: found }))));
  return Object.assign(component, {
    prepare: () => load().then((found) => {
      ready = found;
    }),
  });
}
