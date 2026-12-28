/** Thresholds for creating a request (collection). Single source for the server checks and the UI progress. */
// ASK_MIN_DIRECT / ASK_MIN_NETWORK live in @so/shared
// No amount cap: a request above what the network can help with gets a UI warning only (decision 2026-11-09).

/** Stable message keys carried in TRPCError.message so the UI can map them to copy. */
export const ASK_ERRORS = {
  locked: 'ASK_LOCKED',
} as const;
