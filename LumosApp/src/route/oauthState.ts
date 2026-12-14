/*
 * Copyright 2026 Mark Isham
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import crypto from 'crypto';
import { Request, Response } from 'express';

// OAuth2 `state` for the Schwab sign-in (CSRF protection for the callback).
//
// The Brokers page puts a random state on the Schwab authorize link and in a
// short-lived cookie. When Schwab redirects back to /brokers?code=...&state=...,
// the code is exchanged only if the returned state matches the cookie. Without
// this, a page on another site could send a signed-in user to
// /brokers?code=<attacker's code> and connect the attacker's Schwab account.
//
// The cookie is SameSite=Lax, not Strict: Schwab's redirect back is a
// cross-site navigation, and a Strict cookie would not be sent with it.

export const OAUTH_STATE_COOKIE = 'lumos_schwab_oauth_state';
const STATE_MAX_AGE_MS = 15 * 60 * 1000;
const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url

function cookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV !== 'development',
    sameSite: 'lax' as const,
    path: '/brokers',
  };
}

/**
 * The state to put on the authorize link. Reuses a valid state already in the
 * cookie (so two open Brokers tabs both work) and refreshes its lifetime.
 */
export function issueOAuthState(req: Request, res: Response): string {
  const existing = req.cookies?.[OAUTH_STATE_COOKIE];
  const state = typeof existing === 'string' && STATE_PATTERN.test(existing)
    ? existing
    : crypto.randomBytes(32).toString('base64url');
  res.cookie(OAUTH_STATE_COOKIE, state, { ...cookieOptions(), maxAge: STATE_MAX_AGE_MS });
  return state;
}

/**
 * True if the callback's state matches the cookie. Clears the cookie either
 * way, so each state can be used for only one code exchange.
 */
export function consumeOAuthState(req: Request, res: Response): boolean {
  const expected = req.cookies?.[OAUTH_STATE_COOKIE];
  const received = req.query.state;
  res.clearCookie(OAUTH_STATE_COOKIE, cookieOptions());
  if (req.cookies) delete req.cookies[OAUTH_STATE_COOKIE]; // never reissue a used state
  if (typeof expected !== 'string' || !STATE_PATTERN.test(expected)) return false;
  if (typeof received !== 'string' || received.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
}

/** Add the state to an authorize URL without re-encoding its other parameters. */
export function withOAuthState(authUrl: string, state: string): string {
  if (!authUrl || authUrl === '#') return authUrl;
  const separator = authUrl.includes('?') ? '&' : '?';
  return `${authUrl}${separator}state=${encodeURIComponent(state)}`;
}
