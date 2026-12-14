import fs from 'fs';
import path from 'path';
import ejs from 'ejs';
import ts from 'typescript';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { JSDOM } = require('jsdom');

// The brokers page as the browser gets it: the real template, the real
// htmlUtils and brokersClient scripts (compiled from TypeScript), in jsdom.

const SRC = path.join(__dirname, '..');

function compile(rel: string): string {
  const source = fs.readFileSync(path.join(SRC, rel), 'utf8');
  return ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.None } }).outputText;
}

const HTML_UTILS = compile('public/common/htmlUtils.ts');
const BROKERS_CLIENT = compile('public/brokersClient.ts');

function renderPage(overrides: Record<string, unknown> = {}): string {
  const broker = { isAuthorized: true, authUrl: 'https://api.schwabapi.com/v1/oauth/authorize?client_id=K', timeRemaining: { days: 6, hours: 2, minutes: 3 }, tokenExpired: false, secretsValid: true };
  return ejs.render(fs.readFileSync(path.join(SRC, 'views/brokers.ejs'), 'utf8'), {
    title: 'Broker Settings',
    schwab: broker,
    etrade: { ...broker, timeRemaining: { days: 0, hours: 5, minutes: 0 } },
    anyBrokersAuthorized: true,
    appBaseUrl: 'https://lumos.example',
    cspNonce: 'n',
    statusMessage: '',
    statusType: '',
    ...overrides,
  });
}

type FetchReply = { ok?: boolean; status?: number; body: unknown } | Error;

function loadPage(url: string, replies: FetchReply[] = [], overrides: Record<string, unknown> = {}) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${renderPage(overrides)}</body></html>`, { url, runScripts: 'outside-only' });
  const { window } = dom;
  const calls: { url: string; body: any }[] = [];
  window.fetch = async (input: string, init: any) => {
    calls.push({ url: input, body: init.body ? JSON.parse(init.body) : undefined });
    const reply = replies.shift();
    if (!reply) throw new window.Error('unexpected fetch');
    // Throw the page's own Error type, as a browser's fetch would
    if (reply instanceof Error) throw new window.TypeError(reply.message);
    return { ok: reply.ok ?? true, status: reply.status ?? 200, json: async () => reply.body };
  };
  window.console.log = () => {};
  window.eval(HTML_UTILS);
  window.eval(BROKERS_CLIENT);
  window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  return { window, document: window.document as Document, calls };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('Refresh', () => {
  test('there is a Refresh button that reloads a clean /brokers', () => {
    const { document } = loadPage('https://lumos.example/brokers');
    const refresh = document.getElementById('brokersRefreshButton') as HTMLAnchorElement;
    expect(refresh).not.toBeNull();
    expect(refresh.getAttribute('href')).toBe('/brokers');
    expect(document.body.textContent).toMatch(/Status as of \d{1,2}:\d{2}:\d{2} (AM|PM) ET/);
  });

  test('after the Schwab callback, the spent code and state are removed from the address bar', () => {
    const { window } = loadPage('https://lumos.example/brokers?code=SPENT&state=abc&session=s1');
    expect(window.location.href).toBe('https://lumos.example/brokers');
  });

  test('other query parameters are left alone', () => {
    const { window } = loadPage('https://lumos.example/brokers?tab=x');
    expect(window.location.href).toBe('https://lumos.example/brokers?tab=x');
  });
});

describe('Test connection', () => {
  test('each broker has its own Test connection button', () => {
    const { document } = loadPage('https://lumos.example/brokers');
    const brokers = [...document.querySelectorAll('[data-test-broker]')].map(b => b.getAttribute('data-test-broker'));
    expect(brokers).toEqual(['etrade', 'schwab']);
  });

  test('the button is hidden when the broker has no API keys', () => {
    const { document } = loadPage('https://lumos.example/brokers', [], {
      etrade: { isAuthorized: false, authUrl: '#', timeRemaining: null, tokenExpired: true, secretsValid: false },
    });
    expect(document.querySelector('[data-test-broker="etrade"]')).toBeNull();
    expect(document.querySelector('[data-test-broker="schwab"]')).not.toBeNull();
  });

  test('a working connection shows the account count', async () => {
    const { document, calls } = loadPage('https://lumos.example/brokers', [
      { body: { success: true, connected: true, accountCount: 3, elapsedMs: 412, checkedAt: '2026-12-14T18:00:00Z' } },
    ]);
    (document.querySelector('[data-test-broker="schwab"]') as HTMLButtonElement).click();
    await flush();
    expect(calls).toEqual([{ url: '/request/brokers', body: { action: 'test-connection', broker: 'schwab' } }]);
    const result = document.querySelector('[data-test-result="schwab"]')!;
    expect(result.querySelector('.alert-success')).not.toBeNull();
    expect(result.textContent).toContain('Schwab connection works.');
    expect(result.textContent).toContain('Schwab returned 3 accounts in 412 ms.');
    expect(result.textContent).toMatch(/Checked 1:00:00 PM ET/);
    // The other broker's result area is untouched
    expect(document.querySelector('[data-test-result="etrade"]')!.textContent).toBe('');
  });

  test('a failed connection shows the broker error as text, never as HTML', async () => {
    const { document } = loadPage('https://lumos.example/brokers', [
      { body: { success: true, connected: false, error: '<img src=x onerror="alert(1)"> token rejected' } },
    ]);
    (document.querySelector('[data-test-broker="etrade"]') as HTMLButtonElement).click();
    await flush();
    const result = document.querySelector('[data-test-result="etrade"]')!;
    expect(result.querySelector('.alert-danger')).not.toBeNull();
    expect(result.textContent).toContain('E*TRADE connection failed.');
    expect(result.textContent).toContain('<img src=x onerror="alert(1)"> token rejected');
    expect(result.querySelector('img')).toBeNull();
  });

  test('a network failure is reported, and the button is usable again', async () => {
    const { document } = loadPage('https://lumos.example/brokers', [new Error('offline')]);
    const button = document.querySelector('[data-test-broker="schwab"]') as HTMLButtonElement;
    const label = button.innerHTML;
    button.click();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Testing...');
    await flush();
    expect(document.querySelector('[data-test-result="schwab"]')!.textContent).toContain('Could not reach Lumos: offline');
    expect(button.disabled).toBe(false);
    expect(button.innerHTML).toBe(label);
  });

  test('a server error status is reported', async () => {
    const { document } = loadPage('https://lumos.example/brokers', [{ ok: false, status: 500, body: { success: false } }]);
    (document.querySelector('[data-test-broker="schwab"]') as HTMLButtonElement).click();
    await flush();
    expect(document.querySelector('[data-test-result="schwab"]')!.textContent).toContain('HTTP 500');
  });
});

describe('Import broker data status', () => {
  test('server messages are escaped', async () => {
    const { document, calls } = loadPage('https://lumos.example/brokers', [
      { body: { success: false, message: '<b>bad</b>', error: '<img src=x>' } },
    ]);
    (document.getElementById('fullResyncButton') as HTMLButtonElement).click();
    await flush();
    expect(calls.map(c => c.url)).toEqual(['/request/fullResync']);
    const status = document.getElementById('resyncStatus')!;
    expect(status.textContent).toContain('<b>bad</b>');
    expect(status.querySelector('b, img')).toBeNull();
  });
});
