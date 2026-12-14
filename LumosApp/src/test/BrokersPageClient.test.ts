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

describe('Test connections', () => {
  const noKeys = { isAuthorized: false, authUrl: '#', timeRemaining: null, tokenExpired: true, secretsValid: false };
  const click = (document: Document) => (document.getElementById('testConnectionsButton') as HTMLButtonElement).click();
  const row = (document: Document, broker: string) => document.querySelector(`[data-test-result="${broker}"]`)!;

  test('one green button in the page header tests every broker; the cards have none of their own', () => {
    const { document } = loadPage('https://lumos.example/brokers');
    const buttons = document.querySelectorAll('#testConnectionsButton');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('data-test-brokers')).toBe('etrade,schwab');
    expect(buttons[0].closest('.card-body')!.firstElementChild!.contains(buttons[0])).toBe(true);
    expect(buttons[0].classList.contains('btn-success')).toBe(true);
    expect(buttons[0].className).not.toMatch(/primary/);
    expect(document.querySelectorAll('[data-test-broker]')).toHaveLength(0);
  });

  test('each broker has its own result area inside its section, hidden until a test runs', () => {
    const { document } = loadPage('https://lumos.example/brokers');
    const sections = [...document.querySelectorAll('h3')].map(h => h.closest('.border.rounded')!);
    expect(sections.map(s => s.querySelector('h3')!.textContent)).toEqual(['E*TRADE API', 'Charles Schwab API']);
    expect(sections[0].querySelector('[data-test-result="etrade"]')).not.toBeNull();
    expect(sections[1].querySelector('[data-test-result="schwab"]')).not.toBeNull();
    for (const broker of ['etrade', 'schwab']) {
      expect(document.querySelectorAll(`[data-test-result="${broker}"]`)).toHaveLength(1);
      expect(row(document, broker).classList.contains('d-none')).toBe(true);
    }
  });

  test('a broker without API keys is left out, and with none the button is hidden', () => {
    const one = loadPage('https://lumos.example/brokers', [], { etrade: noKeys });
    expect(one.document.getElementById('testConnectionsButton')!.getAttribute('data-test-brokers')).toBe('schwab');
    const none = loadPage('https://lumos.example/brokers', [], { etrade: noKeys, schwab: noKeys });
    expect(none.document.getElementById('testConnectionsButton')).toBeNull();
  });

  test('one click tests both brokers and shows a row for each', async () => {
    const { document, calls } = loadPage('https://lumos.example/brokers', [
      { body: { success: true, connected: true, accountCount: 1, elapsedMs: 300, checkedAt: '2026-12-14T18:00:00Z' } },
      { body: { success: true, connected: true, accountCount: 3, elapsedMs: 412, checkedAt: '2026-12-14T18:00:00Z' } },
    ]);
    const button = document.getElementById('testConnectionsButton') as HTMLButtonElement;
    const label = button.innerHTML;
    click(document);

    // While waiting: the button is busy and each broker shows a placeholder
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Testing...');
    expect(row(document, 'etrade').classList.contains('d-none')).toBe(false);
    expect(row(document, 'schwab').classList.contains('d-none')).toBe(false);
    expect(row(document, 'etrade').textContent).toContain('Testing E*TRADE...');
    expect(row(document, 'schwab').textContent).toContain('Testing Schwab...');

    await flush();
    expect(calls).toEqual([
      { url: '/request/brokers', body: { action: 'test-connection', broker: 'etrade' } },
      { url: '/request/brokers', body: { action: 'test-connection', broker: 'schwab' } },
    ]);
    expect(row(document, 'etrade').textContent).toContain('E*TRADE returned 1 account in 300 ms.');
    expect(row(document, 'schwab').querySelector('.alert-success')).not.toBeNull();
    expect(row(document, 'schwab').textContent).toContain('Schwab connection works.');
    expect(row(document, 'schwab').textContent).toContain('Schwab returned 3 accounts in 412 ms.');
    expect(row(document, 'schwab').textContent).toMatch(/Checked 1:00:00 PM ET/);
    expect(button.disabled).toBe(false);
    expect(button.innerHTML).toBe(label);
  });

  test('one broker failing does not hide the other, and its error is shown as text, never as HTML', async () => {
    const { document } = loadPage('https://lumos.example/brokers', [
      { body: { success: true, connected: false, error: '<img src=x onerror="alert(1)"> token rejected' } },
      { body: { success: true, connected: true, accountCount: 2, elapsedMs: 100 } },
    ]);
    click(document);
    await flush();
    const etrade = row(document, 'etrade');
    expect(etrade.querySelector('.alert-danger')).not.toBeNull();
    expect(etrade.textContent).toContain('E*TRADE connection failed.');
    expect(etrade.textContent).toContain('<img src=x onerror="alert(1)"> token rejected');
    expect(etrade.querySelector('img')).toBeNull();
    expect(row(document, 'schwab').textContent).toContain('Schwab connection works.');
  });

  test('network and server errors are reported per broker', async () => {
    const { document } = loadPage('https://lumos.example/brokers', [
      new Error('offline'),
      { ok: false, status: 500, body: { success: false } },
    ]);
    click(document);
    await flush();
    expect(row(document, 'etrade').textContent).toContain('Could not reach Lumos: offline');
    expect(row(document, 'schwab').textContent).toContain('HTTP 500');
    expect((document.getElementById('testConnectionsButton') as HTMLButtonElement).disabled).toBe(false);
  });

  test('testing again replaces the previous results', async () => {
    const ok = { body: { success: true, connected: true, accountCount: 1, elapsedMs: 1 } };
    const { document } = loadPage('https://lumos.example/brokers', [ok, ok, ok, ok], { etrade: noKeys });
    click(document);
    await flush();
    click(document);
    await flush();
    expect(document.querySelector('[data-test-result="etrade"]')).toBeNull();
    expect(row(document, 'schwab').querySelectorAll('.alert')).toHaveLength(1);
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
