# Explainer figures

Pure SVG/React ports of `docs/redesign/mockups/v2/figures.js`. Colors come from the `--so-*` token triplets, so both
themes switch by themselves. Under `prefers-reduced-motion` they render the final state (no transitions, no moving dot).

```tsx
import { useState } from 'react';
import { OrbitFigure } from './index';
import { usePlayOnEnter } from '../site/hooks';

function OrbitExample() {
  const [depth, setDepth] = useState<0 | 1 | 2>(0);
  const play = usePlayOnEnter<0 | 1 | 2>(setDepth, [0, 1, 2], 900);
  return <div ref={play.ref}><OrbitFigure depth={depth} /></div>;
}
```

- `OrbitFigure depth={0|1|2}`: handshake rings. viewBox 440x440.
- `ChainFigure step={0|1|2}`, `JoinFigure step={0|1}`: optional `onSelect` makes people tappable. viewBox 400x110.
- Every figure takes `labels` (partial); defaults are Russian (`*_LABELS_RU`). Wire i18n by passing translated strings.

Note: figures depend on the v2 token semantics (`--so-line` is the ink base color; hairlines are `rgb(var(--so-line) / .14|.24)`).
