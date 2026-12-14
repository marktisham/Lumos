import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import expressLayouts from 'express-ejs-layouts';
import { securityHeaders, buildContentSecurityPolicy } from '../route/securityHeaders';

const SRC = path.join(__dirname, '..');
const VIEWS = path.join(SRC, 'views');
const TEMPLATES = path.join(SRC, 'templates');

type Reply = { status: number; body: string; headers: http.IncomingHttpHeaders };

function get(port: number, urlPath: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ status: res.statusCode || 0, body, headers: res.headers }));
    }).on('error', reject);
  });
}

function directive(csp: string, name: string): string[] {
  const found = csp.split(';').map(d => d.trim()).find(d => d.startsWith(`${name} `));
  return found ? found.split(/\s+/).slice(1) : [];
}

function cspNonce(csp: string): string {
  const token = directive(csp, 'script-src').find(v => v.startsWith("'nonce-"));
  if (!token) throw new Error('no nonce in script-src');
  return token.slice("'nonce-".length, -1);
}

let server: http.Server;
let port: number;
const savedEnv = { ...process.env };

beforeAll(done => {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', VIEWS);
  app.locals.cspNonce = '';
  app.use(securityHeaders());
  app.use(expressLayouts);
  app.set('layout', path.join(TEMPLATES, 'master.ejs'));
  app.get('/plain', (req, res) => res.send('ok'));
  // The real home view inside the real master layout
  app.get('/home', (req, res) => res.render('home', {
    title: 'Home',
    message: 'Welcome',
    environment: 'test',
    demoMode: false,
    showNavbar: false,
    sections: [
      { title: 'Accounts', icon: 'fa-solid fa-wallet', cards: [{ icon: 'x', url: '/accounts', label: 'Accounts', description: 'd', shortcuts: [{ url: '/accounts?bookmark=a', label: 'A' }] }] },
      { title: 'Trades', icon: 'fa-solid fa-chart-line', cards: [{ icon: 'x', url: '/trades', label: 'Trades', description: 'd', shortcuts: [] }] },
    ],
  }));
  server = app.listen(0, '127.0.0.1', () => {
    port = (server.address() as any).port;
    done();
  });
});

afterAll(done => { server.close(done); });
afterEach(() => { process.env = { ...savedEnv }; });

describe('Content-Security-Policy', () => {
  test('is sent on every response', async () => {
    const r = await get(port, '/plain');
    expect(r.headers['content-security-policy']).toBeDefined();
  });

  test('images, fetches and frames may only come from this site', () => {
    const csp = buildContentSecurityPolicy('abc');
    expect(directive(csp, 'img-src')).toEqual(["'self'", 'data:', 'blob:']);
    expect(directive(csp, 'connect-src')).toEqual(["'self'"]);
    expect(directive(csp, 'frame-src')).toEqual(["'none'"]);
    expect(directive(csp, 'object-src')).toEqual(["'none'"]);
    expect(directive(csp, 'media-src')).toEqual(["'none'"]);
    expect(directive(csp, 'frame-ancestors')).toEqual(["'none'"]);
    expect(directive(csp, 'base-uri')).toEqual(["'self'"]);
  });

  test('scripts: no unsafe-inline, no unsafe-eval, no wildcard hosts', () => {
    const scriptSrc = directive(buildContentSecurityPolicy('abc'), 'script-src');
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    expect(scriptSrc.some(v => v.includes('*') || v === 'https:' || v === 'http:')).toBe(false);
    expect(directive(buildContentSecurityPolicy('abc'), 'script-src-attr')).toEqual(["'none'"]);
  });

  test('the nonce is fresh on every response', async () => {
    const a = cspNonce((await get(port, '/plain')).headers['content-security-policy'] as string);
    const b = cspNonce((await get(port, '/plain')).headers['content-security-policy'] as string);
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(a).not.toBe(b);
  });

  test('LUMOS_CSP_REPORT_ONLY=true switches to report-only', async () => {
    process.env.LUMOS_CSP_REPORT_ONLY = 'true';
    const r = await get(port, '/plain');
    expect(r.headers['content-security-policy']).toBeUndefined();
    expect(r.headers['content-security-policy-report-only']).toBeDefined();
  });
});

describe('other security headers', () => {
  test('are set', async () => {
    const r = await get(port, '/plain');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(r.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
    expect(r.headers['permissions-policy']).toContain('camera=()');
    expect(r.headers['strict-transport-security']).toBe('max-age=31536000');
  });

  test('HSTS is not sent in development', async () => {
    process.env.NODE_ENV = 'development';
    const r = await get(port, '/plain');
    expect(r.headers['strict-transport-security']).toBeUndefined();
  });
});

describe('rendered pages work under the policy', () => {
  test('every inline script on the home page carries this response\'s nonce', async () => {
    const r = await get(port, '/home');
    expect(r.status).toBe(200);
    const nonce = cspNonce(r.headers['content-security-policy'] as string);
    const inline = [...r.body.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>/g)];
    expect(inline.length).toBeGreaterThanOrEqual(2); // master's flags + the home tabs
    for (const m of inline) expect(m[1]).toContain(`nonce="${nonce}"`);
  });

  test('home tabs render without Alpine', async () => {
    const r = await get(port, '/home');
    expect(r.body).not.toMatch(/alpinejs|x-data|x-show|@click/);
    expect(r.body).toContain('data-home-tab="accounts"');
    expect(r.body).toContain('data-home-panel="trades" hidden');
  });
});

describe('templates stay inside the policy', () => {
  const files = [VIEWS, TEMPLATES].flatMap(dir =>
    fs.readdirSync(dir).filter(f => f.endsWith('.ejs')).map(f => path.join(dir, f)));
  const csp = buildContentSecurityPolicy('x');
  const scriptHosts = directive(csp, 'script-src').filter(v => v.startsWith('https://'));
  const styleHosts = directive(csp, 'style-src').filter(v => v.startsWith('https://'));

  test.each(files.map(f => [path.relative(SRC, f), f]))('%s', (_name, file) => {
    const text = fs.readFileSync(file, 'utf8');
    // Attributes may contain EJS tags (<%= ... %>), whose '>' does not end the tag
    for (const m of text.matchAll(/<script\b((?:<%[\s\S]*?%>|[^>])*)>/g)) {
      const attrs = m[1];
      const src = /\bsrc="([^"]+)"/.exec(attrs);
      if (!src) {
        expect(attrs).toContain('nonce="<%= cspNonce %>"');
      } else if (/^https?:/.test(src[1])) {
        expect(scriptHosts).toContain(new URL(src[1]).origin);
      }
    }
    for (const m of text.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="(https?:[^"]+)"/g)) {
      expect(styleHosts).toContain(new URL(m[1]).origin);
    }
    // Inline handlers and Alpine directives would need unsafe-inline / unsafe-eval
    expect(text).not.toMatch(/\son[a-z]+\s*=\s*["']/i);
    expect(text).not.toMatch(/\sx-(data|show|on|bind|init|model|transition)[\s=:]|\s@[a-z]+[.=]/);
    expect(text).not.toMatch(/href\s*=\s*["']javascript:/i);
  });
});
