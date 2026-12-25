import type { Campaign } from '@so/shared';
import type { SupportedLanguage } from '@so/i18n';
import { APPLE_BUNDLE_ID } from '../deployment.js';
import { resolveExternalIdentity } from './identity.service.js';
import crypto from 'node:crypto';
import type { PrismaClient } from '@so/db';
import { issueSignInTokens } from './session.service.js';

// Sign in with Apple is verified entirely from the id_token returned by Apple's
// web OAuth flow (response_type=code id_token, response_mode=form_post). We verify
// the JWT signature against Apple's public keys (JWKS) — no client secret / .p8 key
// is needed because we never exchange the authorization code.

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys';

// Accepted audiences: the web Services ID (web/native browser flow) and, as a
// fallback, the native app bundle id (in case a native id_token ever reaches here).
const APPLE_SERVICE_ID = process.env.APPLE_SERVICE_ID || '';

export interface AppleUserData {
  sub: string;
  email: string | null;
  email_verified: boolean;
}

interface AppleJwk {
  kty: string;
  kid: string;
  use: string;
  alg: string;
  n: string;
  e: string;
}

let jwksCache: { keys: AppleJwk[]; fetchedAt: number } | null = null;
const JWKS_TTL_MS = 60 * 60 * 1000; // 1 hour

async function getAppleKeys(): Promise<AppleJwk[]> {
  if (jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const res = await fetch(APPLE_KEYS_URL);
  if (!res.ok) throw new Error(`Apple JWKS fetch failed: ${res.status}`);
  const data = (await res.json()) as { keys: AppleJwk[] };
  jwksCache = { keys: data.keys, fetchedAt: Date.now() };
  return data.keys;
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

/**
 * Verify an Apple id_token (JWT, RS256) against Apple's published public keys.
 * Returns the user claims, or null if the token is invalid.
 */
export async function verifyAppleIdToken(idToken: string): Promise<AppleUserData | null> {
  try {
    const parts = idToken.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];

    const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as { kid: string; alg: string };
    if (header.alg !== 'RS256') return null;

    const keys = await getAppleKeys();
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      // Key may have rotated — refresh once and retry
      jwksCache = null;
      const fresh = await getAppleKeys();
      const retry = fresh.find((k) => k.kid === header.kid);
      if (!retry) return null;
      return verifyWithJwk(retry, headerB64, payloadB64, signatureB64);
    }
    return verifyWithJwk(jwk, headerB64, payloadB64, signatureB64);
  } catch (err) {
    console.error('[Apple] Token verification failed:', err);
    return null;
  }
}

function verifyWithJwk(
  jwk: AppleJwk,
  headerB64: string,
  payloadB64: string,
  signatureB64: string,
): AppleUserData | null {
  const publicKey = crypto.createPublicKey({ key: jwk as unknown as crypto.JsonWebKey, format: 'jwk' });
  const signingInput = `${headerB64}.${payloadB64}`;
  const valid = crypto.verify(
    'RSA-SHA256',
    Buffer.from(signingInput),
    publicKey,
    base64UrlDecode(signatureB64),
  );
  if (!valid) return null;

  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as {
    iss: string;
    aud: string;
    exp: number;
    sub: string;
    email?: string;
    email_verified?: boolean | string;
  };

  if (payload.iss !== APPLE_ISSUER) return null;
  const allowedAud = [APPLE_SERVICE_ID, APPLE_BUNDLE_ID].filter(Boolean);
  if (!allowedAud.includes(payload.aud)) {
    console.error('[Apple] Unexpected aud:', payload.aud, 'allowed:', allowedAud);
    return null;
  }
  if (!payload.exp || payload.exp * 1000 < Date.now()) return null;
  if (!payload.sub) return null;

  return {
    sub: payload.sub,
    email: payload.email ?? null,
    email_verified: payload.email_verified === true || payload.email_verified === 'true',
  };
}

/**
 * Find or create a user for an Apple identity. Mirrors the Google flow:
 * 1. existing PlatformAccount(APPLE, sub) → that user
 * 2. verified email → link to user with same email, else create
 * 3. otherwise → create a new user without email
 * Never attaches by a link code: the code came in the `state`, which anyone who builds the link can choose, so a
 * crafted link moved the Apple ID of whoever opened it to another account (SEC-5).
 */
export async function findOrCreateAppleUser(
  db: PrismaClient,
  apple: AppleUserData,
  displayName: string | null,
  campaign?: Campaign,
  language?: SupportedLanguage,
): Promise<{ accessToken: string; refreshToken: string; userId: string; isNew: boolean }> {
  const name = displayName || (apple.email ? apple.email.split('@')[0] : '') || `User_${apple.sub.slice(0, 8)}`;

  // 1–3. Known Apple account, same proven e-mail, or a new person (SO-21).
  // AccountExistsError propagates: the caller tells the person to sign in the old way.
  const { userId, isNew } = await resolveExternalIdentity(db, {
    platform: 'APPLE',
    campaign,
    language,
    platformId: apple.sub,
    verifiedEmail: apple.email_verified && apple.email ? apple.email : null,
    name,
  });
  return { ...(await issueSignInTokens(db, userId)), userId, isNew };
}

