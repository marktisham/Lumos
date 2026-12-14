import util from 'util';

/**
 * Keep credentials out of logs.
 *
 * Axios errors carry the request config and the raw request, so printing one (console.error('...', err),
 * util.inspect, or JSON.stringify through its toJSON) writes the Authorization header: a Schwab Bearer
 * token, the Basic app key and secret on a token call, or the E*TRADE OAuth header. describeError turns an
 * error into a short line without those parts, and redactSecrets masks any credential that still gets
 * into a string.
 */

export const REDACTED = '[REDACTED]';

// Names whose values are credentials, in key=value, key: value, "key":"value" and escaped-JSON forms
const SECRET_KEYS =
  'access_token|refresh_token|id_token|client_secret|consumer_?secret|consumer_?key|app_?key|app_?secret|' +
  'token_?secret|password|cron_?token|code_verifier|secret';

const PATTERNS: Array<[RegExp, string]> = [
  // Authorization header values: "Bearer <token>" and "Basic <base64 of key:secret>"
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=@-]{6,}/g, `$1 ${REDACTED}`],
  // OAuth 1.0a header and query parameters (oauth_token, oauth_signature, oauth_consumer_key, ...)
  [/\b(oauth_[a-z_]+)(\s*=\s*)(\\?["']?)([^"'\\&\s,]+)/gi, `$1$2$3${REDACTED}`],
  // Credential fields in objects, JSON and form bodies
  [new RegExp(`(\\\\?["']?\\b(?:${SECRET_KEYS})\\\\?["']?\\s*[:=]\\s*\\\\?["']?)([^"'\\\\&\\s,}]+)`, 'gi'), `$1${REDACTED}`],
  // Credentials passed in URL query strings (the cron token, OAuth codes, E*TRADE's authorize key/token)
  [/([?&](?:auth|code|token|key|access_token|refresh_token|client_secret)=)([^&\s"'\\]+)/gi, `$1${REDACTED}`],
];

/** Mask credentials in text: Authorization header values, OAuth parameters, secret fields and URL tokens. */
export function redactSecrets(text: string): string {
  let result = text;
  for (const [pattern, replacement] of PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

function isAxiosError(err: unknown): err is {
  isAxiosError: true;
  name: string;
  message: string;
  code?: string;
  config?: { method?: string; url?: string };
  response?: { status?: number; data?: unknown };
} {
  return !!err && typeof err === 'object' && (err as any).isAxiosError === true;
}

const MAX_RESPONSE_BODY = 500;

function describeResponseBody(data: unknown): string {
  if (data === undefined || data === null || data === '') return '';
  let text: string;
  if (typeof data === 'string') {
    text = data;
  } else {
    try {
      text = JSON.stringify(data);
    } catch {
      text = String(data);
    }
  }
  return text.length > MAX_RESPONSE_BODY ? `${text.slice(0, MAX_RESPONSE_BODY)}…` : text;
}

/**
 * One line describing an error that is safe to log. For an Axios error it gives the message, HTTP status,
 * method, URL and the start of the response body, and leaves out the request config and headers.
 * Other errors give their stack.
 */
export function describeError(err: unknown): string {
  if (isAxiosError(err)) {
    const parts = [`${err.name || 'AxiosError'}: ${err.message}`];
    const status = err.response?.status;
    if (status) parts.push(`(HTTP ${status})`);
    const method = err.config?.method ? err.config.method.toUpperCase() : '';
    if (err.config?.url) parts.push(`${method} ${err.config.url}`.trim());
    if (err.code) parts.push(`code=${err.code}`);
    const body = describeResponseBody(err.response?.data);
    if (body) parts.push(`response=${body}`);
    return redactSecrets(parts.join(' '));
  }
  if (err instanceof Error) {
    return redactSecrets(err.stack || `${err.name}: ${err.message}`);
  }
  if (typeof err === 'string') {
    return redactSecrets(err);
  }
  try {
    return redactSecrets(JSON.stringify(err));
  } catch {
    return redactSecrets(String(err));
  }
}

/**
 * Format console arguments the way console.log does, but with errors described safely and credentials
 * masked.
 */
export function formatLogArgs(args: unknown[]): string {
  const safeArgs = args.map(arg => (arg instanceof Error || isAxiosError(arg) ? describeError(arg) : arg));
  return redactSecrets(util.formatWithOptions({ depth: 4, breakLength: Infinity }, ...safeArgs));
}

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;
let consoleRedactionInstalled = false;

/**
 * Route console.log/info/warn/error/debug through formatLogArgs, so a raw error or credential passed to
 * the console anywhere (including in dependencies) is written without credentials. Safe to call more
 * than once.
 */
export function installConsoleRedaction(): void {
  if (consoleRedactionInstalled) return;
  consoleRedactionInstalled = true;
  for (const method of CONSOLE_METHODS) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => original(formatLogArgs(args));
  }
}
