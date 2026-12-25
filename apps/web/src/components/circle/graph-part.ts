import { preparedLazy } from '../../lib/preparedLazy';

/** The 3D graph, a chunk of its own. The start of the app loads it ahead for the Circle (App.tsx). */
export const LazyNetworkGraph = preparedLazy(() => import('@so/graph-3d').then((m) => m.NetworkGraph));
