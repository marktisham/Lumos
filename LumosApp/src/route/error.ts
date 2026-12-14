import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { ErrorHelper } from 'lumostrade';

/** The HTTP status an error carries (body-parser and http-errors set err.status), or 500. */
function errorStatus(err: any): number {
  const status = Number(err?.status ?? err?.statusCode);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

/** body-parser's error type (e.g. "entity.parse.failed"), only if it is one of its fixed identifiers. */
function errorType(err: any): string | undefined {
  const type = err?.type;
  return typeof type === 'string' && /^[a-z]+(\.[a-z]+){0,3}$/.test(type) ? type : undefined;
}

function wantsJson(req: Request): boolean {
  return req.path.startsWith('/request/') || req.accepts(['html', 'json']) === 'json';
}

/**
 * Error handler to be used directly in app.
 *
 * Client errors (a body that doesn't parse, one that is too large, a malformed URL) come from whoever sent
 * the request, who may not be signed in. They are logged at WARNING with fixed text, so they can't raise
 * the error alert or put their text into its labels. Server errors are logged at ERROR with their details.
 * Neither shows the error's message or stack to the browser; the page gives a reference to find it in the log.
 */
export function errorHandler(err: any, req: Request, res: Response, next: NextFunction) {
  const status = errorStatus(err);
  const errorId = crypto.randomBytes(6).toString('hex');

  if (status < 500) {
    console.warn(JSON.stringify({
      severity: 'WARNING',
      message: 'Rejected a request that could not be processed',
      status,
      type: errorType(err),
      errorId,
      filter: 'Lumos',
    }));
  } else {
    console.error(ErrorHelper.formatForCloud(err, `Express errorHandler: ${req.method} ${req.path} (errorId ${errorId})`));
  }

  if (res.headersSent) {
    return next(err);
  }

  res.status(status);
  if (wantsJson(req)) {
    res.json({ error: status < 500 ? 'Bad request' : 'Internal server error', errorId });
    return;
  }
  res.render('error', { status, errorId, title: 'Error', showNavbar: false });
}
