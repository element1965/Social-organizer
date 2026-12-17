import { useCallback, useEffect, useRef, useState } from 'react';
import { trpc } from '../../lib/trpc';
import { buildWebInviteUrl } from '../../lib/inviteUrl';

/** Each way of sending holds its own ready link, so a tap opens the share sheet or messenger at once. */
export type InviteSlot = 'share' | 'wa' | 'tg';
const SLOTS: InviteSlot[] = ['share', 'wa', 'tg'];
type Tokens = Partial<Record<InviteSlot, string>>;

const storageKey = (userId: string) => `so.inviteTokens.${userId}`;

function readStored(userId: string): Tokens {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '{}') as Record<string, unknown>;
    const out: Tokens = {};
    for (const slot of SLOTS) {
      const value = parsed[slot];
      if (typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)) out[slot] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function store(userId: string, tokens: Tokens): void {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(tokens));
  } catch {
    /* private mode: the links are minted again next visit */
  }
}

/**
 * One-time personal invite links (owner decision 2026-12-17): every copy or share sends a new link that
 * works for one person. A link is minted ahead for each way of sending (the tap must open the sheet or the
 * messenger right away, without waiting for the server) and kept until it is used; then the next one is made.
 * Unused links never expire, so one kept on this device for the next visit is fine.
 */
export function useOneTimeInvites(userId: string | null | undefined) {
  const generate = trpc.invite.generate.useMutation({ meta: { notifyOnError: false } });
  const mint = useRef(generate.mutateAsync);
  mint.current = generate.mutateAsync;
  const [tokens, setTokens] = useState<Tokens>(() => (userId ? readStored(userId) : {}));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const minting = useRef(new Set<InviteSlot>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!userId) return;
    setTokens(readStored(userId));
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    for (const slot of SLOTS) {
      if (tokens[slot] || minting.current.has(slot)) continue;
      minting.current.add(slot);
      mint.current()
        .then(({ token }) => {
          if (!mounted.current) return;
          setFailed(false);
          setTokens((previous) => {
            if (previous[slot]) return previous;
            const next = { ...previous, [slot]: token };
            store(userId, next);
            return next;
          });
        })
        .catch(() => {
          if (mounted.current) setFailed(true);
        })
        .finally(() => minting.current.delete(slot));
    }
  }, [userId, tokens, attempt]);

  /** The ready link for this way of sending, or null while it is being made. */
  const urlFor = useCallback((slot: InviteSlot) => (tokens[slot] ? buildWebInviteUrl(tokens[slot]!) : null), [tokens]);

  /** The link went out: forget it here and make the next one. */
  const consume = useCallback((slot: InviteSlot) => {
    if (!userId) return;
    setTokens((previous) => {
      if (!previous[slot]) return previous;
      const next = { ...previous };
      delete next[slot];
      store(userId, next);
      return next;
    });
  }, [userId]);

  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  return { urlFor, consume, failed, retry };
}
