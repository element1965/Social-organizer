export type TelegramAuthData = {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  auth_date: number;
  hash: string;
};

/** The signed data from the return fragment; null when the person cancelled or the fragment is not Telegram's. */
export function readTelegramAuthResult(hash: string): TelegramAuthData | null {
  const encoded = /[#?&]tgAuthResult=([A-Za-z0-9\-_=]*)$/.exec(hash)?.[1];
  if (!encoded) return null;
  try {
    const binary = atob(encoded.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/'));
    // Names arrive as UTF-8 bytes
    const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))) as unknown;
    if (!data || typeof data !== 'object') return null;
    const { id, hash: signature } = data as Partial<TelegramAuthData>;
    return typeof id === 'number' && typeof signature === 'string' ? (data as TelegramAuthData) : null;
  } catch {
    return null;
  }
}
