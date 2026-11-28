import { createHmac, timingSafeEqual } from 'node:crypto';

const sign = (payload: string, secret: string): string => createHmac('sha256', secret).update(payload).digest('base64url');

/** A signed, tamper-proof token for one address. Goes in every unsubscribe link. */
export function makeToken(email: string, secret: string): string {
  if (!secret || secret.length < 32) throw new Error('UNSUBSCRIBE_SECRET must be at least 32 characters');
  const payload = Buffer.from(email.trim().toLowerCase()).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

/** Returns the address, or null if the token is invalid or was changed. */
export function verifyToken(token: string, secret: string): string | null {
  const [payload, sig] = String(token).split('.');
  if (!payload || !sig || !secret) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return Buffer.from(payload, 'base64url').toString();
}

export const unsubscribeUrl = (baseUrl: string, email: string, secret: string): string =>
  `${baseUrl.replace(/\/$/, '')}/u/${makeToken(email, secret)}`;
