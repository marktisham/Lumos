import crypto from 'crypto';
import { promisify } from 'util';
import { CookieOptions, Request, Response } from 'express';
import { SecretManager } from 'lumostrade';

/**
 * Signed session cookies.
 *
 * The cookie value is "v1.<issuedAtMs>.<uid>.<signature>", where the signature is an HMAC-SHA256 of the
 * rest under a server-side key. The cookie holds nothing derived from the password alone, expires on the
 * server after SESSION_MAX_AGE_MS, and every session ends when the key changes.
 *
 * The key comes from LumosApp.auth.sessionSecret in the lumos secret if it is set (recommended: a long
 * random value). Otherwise it is derived from the password with scrypt, so changing the password signs
 * everyone out, and guessing the password from a stolen cookie costs a scrypt per guess.
 */

export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_VERSION = 'v1';
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const UID_PATTERN = /^\d+-[0-9a-f]{16}$/;

const scrypt = promisify(crypto.scrypt) as (password: string, salt: string, keylen: number, options: crypto.ScryptOptions) => Promise<Buffer>;

let cachedKey: { source: string; key: Buffer } | null = null;

function sha256(text: string): Buffer {
  return crypto.createHash('sha256').update(text, 'utf8').digest();
}

async function getSessionKey(): Promise<Buffer> {
  const secrets = await SecretManager.getSecrets();
  const auth = secrets.LumosApp.auth as { password: string; sessionSecret?: string };
  const sessionSecret = typeof auth.sessionSecret === 'string' && auth.sessionSecret.length > 0 ? auth.sessionSecret : null;
  const source = sessionSecret
    ? `secret:${sha256(sessionSecret).toString('hex')}`
    : `password:${sha256(auth.password).toString('hex')}`;
  if (cachedKey && cachedKey.source === source) {
    return cachedKey.key;
  }
  const key = sessionSecret
    ? crypto.createHmac('sha256', 'lumos-session-v1').update(sessionSecret, 'utf8').digest()
    : await scrypt(auth.password, 'lumos-session-v1', 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  cachedKey = { source, key };
  return key;
}

function sign(key: Buffer, payload: string): string {
  return crypto.createHmac('sha256', key).update(payload, 'utf8').digest('base64url');
}

/** A new session cookie value for uid. */
export async function createSessionValue(uid: string, issuedAt: number = Date.now()): Promise<string> {
  const payload = `${SESSION_VERSION}.${issuedAt}.${uid}`;
  return `${payload}.${sign(await getSessionKey(), payload)}`;
}

/** The session's uid if the value is a well-formed, correctly signed and unexpired session, else null. */
export async function verifySessionValue(value: unknown, now: number = Date.now()): Promise<{ uid: string } | null> {
  if (typeof value !== 'string' || value.length > 200) return null;
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const [version, issuedAtText, uid, signature] = parts;
  if (version !== SESSION_VERSION || !/^\d{1,15}$/.test(issuedAtText) || !UID_PATTERN.test(uid)) return null;

  const expected = Buffer.from(sign(await getSessionKey(), `${version}.${issuedAtText}.${uid}`));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;

  const issuedAt = Number(issuedAtText);
  if (issuedAt > now + CLOCK_SKEW_MS || now - issuedAt > SESSION_MAX_AGE_MS) return null;
  return { uid };
}

/** Compare a submitted password with the real one in constant time. */
export function passwordMatches(submitted: unknown, correct: string): boolean {
  if (typeof submitted !== 'string' || typeof correct !== 'string') return false;
  return crypto.timingSafeEqual(sha256(submitted), sha256(correct));
}

/**
 * Options for the session cookie. SameSite=Strict keeps the browser from sending it with requests that
 * start on another site. Secure keeps it off plain HTTP, except in local development.
 */
export function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV !== 'development',
    sameSite: 'strict',
    maxAge: SESSION_MAX_AGE_MS,
    path: '/',
  };
}

/**
 * A relative path on this site to return to after login, or "/" for anything else. Refuses absolute and
 * scheme-relative URLs ("https://x", "//x", "/\x") so the login page can't send someone to another site.
 */
export function safeNextPath(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2000) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return '/';
  return raw;
}

/** True for a top-level page load that started on another site (a link in an email, another tab's site). */
export function isCrossSiteNavigation(req: Request): boolean {
  return req.method === 'GET' && req.get('sec-fetch-site') === 'cross-site' && req.get('sec-fetch-mode') === 'navigate';
}

/**
 * Answer a cross-site page load without a session. With SameSite=Strict the browser leaves the cookie off
 * such a request, so instead of redirecting (which stays cross-site) this page moves to the login page from
 * this site. That request carries the cookie, and the login page forwards a signed-in user to `next`.
 */
export function sendSameSiteLoginHop(res: Response, nextPath: string): void {
  const target = `/login?next=${encodeURIComponent(safeNextPath(nextPath))}`;
  res.status(200)
    .set('Cache-Control', 'no-store')
    .type('html')
    .send(`<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=${target}"><title>Lumos Trade</title></head>` +
      `<body><a href="${target}">Continue to Lumos Trade</a></body></html>`);
}
