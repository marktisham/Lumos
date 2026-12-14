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

import { Request, Response } from 'express';

// Cross-site request forgery defense for state-changing requests.
//
// 1. A write (anything but GET/HEAD/OPTIONS) must come from this site: its
//    Origin header, or failing that its Referer, must name this host. Browsers
//    send Origin on every cross-site write, so a page on another site cannot
//    pass. Requests with neither header (curl, server-to-server) are allowed
//    unless the browser's Sec-Fetch-Site says they are cross-site.
// 2. Writes to /request/* must be JSON (or carry no body). An HTML form can
//    only send urlencoded, multipart or text/plain bodies, and a cross-site
//    fetch with a JSON content type needs a CORS preflight this app never
//    grants.
//
// SameSite=Strict on the session cookie is a third, independent layer.

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function hostOf(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.host.toLowerCase();
  } catch {
    return null;
  }
}

/** Why a write should be refused as cross-site, or null if it is same-site. */
export function crossSiteReason(req: Request): string | null {
  if (SAFE_METHODS.has(req.method)) return null;

  const host = (req.get('host') || '').toLowerCase();
  const origin = req.get('origin');
  const referer = req.get('referer');

  if (origin !== undefined) {
    // "null" is sent by sandboxed frames, data: URLs and some redirects
    if (!host || hostOf(origin) !== host) return 'origin';
    return null;
  }
  if (referer !== undefined) {
    if (!host || hostOf(referer) !== host) return 'referer';
    return null;
  }
  const fetchSite = (req.get('sec-fetch-site') || '').toLowerCase();
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return 'sec-fetch-site';
  return null;
}

/** True when a write to /request/* has a body that is not JSON. */
export function isNonJsonRequestBody(req: Request): boolean {
  if (SAFE_METHODS.has(req.method)) return false;
  if (!req.path.startsWith('/request/')) return false;
  const contentType = req.get('content-type');
  if (contentType === undefined) return false;
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  return mediaType !== 'application/json';
}

function wantsJson(req: Request): boolean {
  return req.path.startsWith('/request/') || (req.get('accept') || '').includes('application/json');
}

function logRefusal(reason: string, status: number): void {
  // Only fixed strings: nothing from the request reaches the log line
  console.warn(JSON.stringify({
    severity: 'WARNING',
    message: 'Refused a cross-site or non-JSON write request',
    reason,
    status,
    filter: 'Lumos',
  }));
}

/**
 * Refuse cross-site writes and non-JSON writes to /request/*.
 * Returns true if the response has been sent and the request must stop here.
 */
export function rejectUnsafeWrite(req: Request, res: Response): boolean {
  const reason = crossSiteReason(req);
  if (reason) {
    logRefusal(reason, 403);
    if (wantsJson(req)) res.status(403).json({ error: 'Cross-site request refused' });
    else res.status(403).type('text/plain').send('Cross-site request refused');
    return true;
  }
  if (isNonJsonRequestBody(req)) {
    logRefusal('content-type', 415);
    res.status(415).json({ error: 'Request body must be JSON' });
    return true;
  }
  return false;
}
