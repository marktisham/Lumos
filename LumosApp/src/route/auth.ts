import path from 'path';
import crypto from 'crypto';
import { Request, Response, NextFunction, RequestHandler } from 'express';
import { SecretManager, LogHelper } from 'lumostrade';
import { ZeroStateManager } from '../utils/ZeroStateManager';
import { asyncHandler } from './asyncHandler';
import {
  createSessionValue, verifySessionValue, passwordMatches, sessionCookieOptions, safeNextPath,
  isCrossSiteNavigation, sendSameSiteLoginHop,
} from './session';
import { isLoginBlocked, recordLoginFailure, recordLoginSuccess } from './loginRateLimit';
import { rejectUnsafeWrite } from './csrf';

// ============================================================================
// CONSTANTS AND TYPES
// ============================================================================

export const AUTH_COOKIE = 'lumos_auth';

/** Request header that carries the cron token (Cloud Scheduler sends it; it is never put in the URL). */
export const CRON_TOKEN_HEADER = 'X-Lumos-Cron-Token';

// ============================================================================
// EXPORTED AUTHENTICATION FUNCTIONS
// ============================================================================

/**
 * Register login and logout routes on the Express app.
 * Handles GET /login (display form), POST /login (authenticate), and GET /logout.
 */
export function registerAuthRoutes(app: import('express').Express) {
  // Login GET: show login form, or go straight on if already signed in (for example after the
  // same-site hop that follows a link from another site)
  app.get('/login', asyncHandler(async (req, res) => {
    if (await isAuthenticated(req)) {
      return res.redirect(safeNextPath(req.query.next));
    }
    const controller = await import(path.join(__dirname, '../controllers/login.js'));
    if (typeof controller.default === 'function') {
      return controller.default(req, res, (viewName: string, data: any = {}) => {
        res.render(viewName, { ...data, layout: 'master' });
      });
    }
    res.status(500).send('Login controller missing');
  }));

  // Login POST: check password, set cookie
  app.post('/login', asyncHandler(handleLoginPost));

  // Logout: clear cookie and redirect to login
  app.get('/logout', (req, res) => {
    const { maxAge, ...clearOptions } = sessionCookieOptions();
    res.clearCookie(AUTH_COOKIE, clearOptions);
    res.redirect('/login');
  });
}

/**
 * Check if a request has a valid session cookie: correctly signed and not expired.
 */
export async function isAuthenticated(req: Request): Promise<boolean> {
  return (await verifySessionValue(req.cookies?.[AUTH_COOKIE])) !== null;
}

/**
 * Express middleware to enforce authentication on protected routes.
 * Handles cron auth, public paths, static assets, and redirects unauthenticated users to login.
 */
export function authMiddleware(publicPaths: string[] = ['/login', '/logout']): RequestHandler {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    // Refuse dot segments before anything else. A path like /login/../request/placeOrders would otherwise
    // pass as the public /login page and then be mapped to a protected handler.
    if (hasDotSegment(req.path)) {
      return res.status(400).send('Bad request');
    }
    // Refuse cross-site writes (CSRF), including to the public login route
    if (rejectUnsafeWrite(req, res)) return;

    // Cron jobs authenticate with a token in the X-Lumos-Cron-Token header. A token in the URL is
    // refused, even a correct one: URLs are written to request logs, headers are not.
    if (req.path.startsWith('/cron')) {
      if (req.query.auth !== undefined) {
        return res.status(400).json({ success: false, message: `Send the cron token in the ${CRON_TOKEN_HEADER} header, not in the URL` });
      }
      const secrets = await SecretManager.getSecrets();
      if (!passwordMatches(req.get(CRON_TOKEN_HEADER), secrets.LumosApp.auth.cronToken)) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
      return next();
    }

    // Allow all static assets in /public, /bootstrap, and /styles.css to be served without auth
    if (
      req.path.startsWith('/public/') ||
      req.path.startsWith('/bootstrap/') ||
      req.path === '/styles.css' ||
      req.path === '/common/htmlUtils.js' ||
      req.path === '/brokersClient.js'
    ) {
      return next();
    }

    // Allow login/logout routes without auth (exact match, so /loginx or /login/anything is not public)
    if (publicPaths.some(p => req.path === p || req.path === `${p}/`)) return next();

    // All other pages must be authenticated
    if (await isAuthenticated(req)) {
      return handleAuthenticatedPageAccess(req, res, next);
    }
    // Not authenticated. A page load from another site arrives without the SameSite=Strict cookie, so move
    // to the login page from this site, which then sends a signed-in user on to the page.
    if (isCrossSiteNavigation(req)) {
      return sendSameSiteLoginHop(res, req.originalUrl);
    }
    return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  });
}

// ============================================================================
// AUTHENTICATION HELPERS
// ============================================================================

/**
 * Extract the user ID from the session cookie.
 * Returns null if the cookie is missing or invalid.
 */
async function getUserIdFromCookie(req: Request): Promise<string | null> {
  const session = await verifySessionValue(req.cookies?.[AUTH_COOKIE]);
  return session ? session.uid : null;
}

// ============================================================================
// REQUEST HANDLERS
// ============================================================================

/**
 * Handle POST /login request: validate password, create auth cookie, and log the result.
 * On success, redirects to the requested page or home.
 * On failure, redirects back to login with an error flag.
 */
async function handleLoginPost(req: Request, res: Response): Promise<void> {
  const submittedPassword = req.body?.password;
  const secrets = await SecretManager.getSecrets();
  const correctPassword = secrets.LumosApp.auth.password;
  const clientIp = getClientIp(req);

  // Too many recent failures: refuse without checking the password, so guessing gains nothing
  if (isLoginBlocked(clientIp)) {
    LogHelper.LogForGCP('Failed login attempt', {
      ip: clientIp,
      reason: 'rate limited',
    });
    return res.redirect('/login?error=locked');
  }

  if (passwordMatches(submittedPassword, correctPassword)) {
    recordLoginSuccess(clientIp);

    // Generate unique user ID and create a signed session cookie (30 days)
    const uid = generateUserId();
    res.cookie(AUTH_COOKIE, await createSessionValue(uid), sessionCookieOptions());
    
    // Log successful login
    LogHelper.LogForGCP('New user login', {
      uid,
      ip: clientIp,
      userAgent: req.headers['user-agent'] || 'unknown',
      referer: req.headers['referer'] || 'none',
    });
    
    return res.redirect(safeNextPath(req.query.next));
  }

  // Failed login
  recordLoginFailure(clientIp);
  LogHelper.LogForGCP('Failed login attempt', {
    ip: clientIp,
    userAgent: req.headers['user-agent'] || 'unknown',
    referer: req.headers['referer'] || 'none',
  });
  
  return res.redirect('/login?error=1');
}

/**
 * Handle authenticated page access: check zero state, log page visits, and redirect if necessary.
 * This is called after the user has been verified as authenticated.
 */
async function handleAuthenticatedPageAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  const inZeroState = await ZeroStateManager.checkZeroState();
  res.locals.showNavbar = true;
  res.locals.inZeroState = inZeroState;
  
  // Log authenticated page visit (excluding static resources)
  if (shouldLogPageVisit(req.path)) {
    const uid = await getUserIdFromCookie(req);
    const clientIp = getClientIp(req);
    LogHelper.LogForGCP(`Page visited: ${req.path}`, {
      uid: uid || 'unknown',
      ip: clientIp,
      path: req.path,
      method: req.method,
      userAgent: req.headers['user-agent'] || 'unknown',
      referer: req.headers['referer'] || 'none',
    });
  }
  
  // In zero state, redirect all pages to brokers settings (except API/request routes)
  if (inZeroState && req.path !== '/brokers' && !req.path.startsWith('/request/') && !req.path.startsWith('/cron')) {
    return res.redirect('/brokers');
  }
  
  return next();
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * True if the path has a "." or ".." segment, raw or percent-encoded, or a backslash. Browsers and
 * Cloud Run's front end normalize these away, so a request that still has one is not from the app's pages.
 */
export function hasDotSegment(requestPath: string): boolean {
  let decoded = requestPath;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return true;
  }
  return decoded.includes('\\') || decoded.split('/').some(segment => segment === '.' || segment === '..');
}

/**
 * Extract the client IP address from the request.
 * Cloud Run's front end appends the address it received the request from to X-Forwarded-For, so the last
 * entry is the real client; earlier entries are whatever the client sent and can't be trusted.
 * Falls back to the socket address when the header is absent (local runs).
 */
function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const header = Array.isArray(forwarded) ? forwarded.join(',') : forwarded;
  const last = header?.split(',').map(part => part.trim()).filter(Boolean).pop();
  return last || req.ip || req.socket.remoteAddress || 'unknown';
}

/**
 * Generate a unique user ID based on current timestamp and random data.
 * Format: {timestamp}-{16-char-hex}
 */
function generateUserId(): string {
  const timestamp = Date.now();
  const random = crypto.randomBytes(8).toString('hex');
  return `${timestamp}-${random}`;
}

/**
 * Determine if a page visit should be logged.
 * Returns false for static resources (JS, CSS, images, etc.) and special paths.
 */
function shouldLogPageVisit(path: string): boolean {
  // Exclude static resources by extension
  const staticExtensions = ['.js', '.css', '.ico', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.woff', '.woff2', '.ttf', '.map', '.json'];
  if (staticExtensions.some(ext => path.endsWith(ext))) {
    return false;
  }
  
  // Exclude specific paths
  if (path.startsWith('/.well-known/') || path.startsWith('/request/')) {
    return false;
  }
  
  return true;
}
