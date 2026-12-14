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
import { Request, Response, NextFunction, RequestHandler } from 'express';

// Security headers for every response, including a Content-Security-Policy.
//
// The CSP's main job is to stop data leaving the page through content the
// page loads on its own: chat output is model-written and can be steered by
// prompt injection, so images, fetches and form posts may only go to this
// site (plus the Highcharts export server for chart downloads). Scripts must
// come from this site or the pinned CDN, or carry the per-request nonce
// (res.locals.cspNonce) that every inline <script> in the views uses.
//
// Set LUMOS_CSP_REPORT_ONLY=true to send the policy as report-only (the browser
// logs violations to the console but blocks nothing), as an escape hatch if a
// page turns out to need something the policy does not allow.

// Every CDN script is pinned to an exact version with an integrity hash
const SCRIPT_HOSTS = ['https://cdn.jsdelivr.net'];
const STYLE_HOSTS = ['https://cdnjs.cloudflare.com']; // Font Awesome
const FONT_HOSTS = ['https://cdnjs.cloudflare.com'];
const FORM_HOSTS = ['https://export.highcharts.com']; // Highcharts server-side export fallback

export function buildContentSecurityPolicy(nonce: string): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", `'nonce-${nonce}'`, ...SCRIPT_HOSTS],
    'script-src-attr': ["'none'"],
    // Bootstrap, Highcharts and the views set inline styles
    'style-src': ["'self'", "'unsafe-inline'", ...STYLE_HOSTS],
    'font-src': ["'self'", 'data:', ...FONT_HOSTS],
    'img-src': ["'self'", 'data:', 'blob:'],
    'connect-src': ["'self'"],
    'media-src': ["'none'"],
    'object-src': ["'none'"],
    'frame-src': ["'none'"],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'", ...FORM_HOSTS],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}

export function securityHeaders(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const nonce = crypto.randomBytes(16).toString('base64');
    res.locals.cspNonce = nonce;

    const cspHeader = process.env.LUMOS_CSP_REPORT_ONLY === 'true'
      ? 'Content-Security-Policy-Report-Only'
      : 'Content-Security-Policy';
    res.setHeader(cspHeader, buildContentSecurityPolicy(nonce));

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Keeps the reference to the broker sign-in window the Brokers page opens
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    if (process.env.NODE_ENV !== 'development') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    next();
  };
}
