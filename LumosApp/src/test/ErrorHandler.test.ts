import path from 'path';
import http from 'http';
import express from 'express';
import { errorHandler } from '../route/error';

// The error alert extracts jsonPayload.message from ERROR logs on lumos-app as an incident label. Anything
// an unauthenticated sender controls must never reach an ERROR log, or they can open a new incident per
// distinct value and use up the alert's daily cap.
const ATTACKER_TEXT = 'ATTACKER-CHOSEN-TEXT-7f3a';

let server: http.Server;
let port: number;
let errorSpy: jest.SpyInstance;
let warnSpy: jest.SpyInstance;
let logSpy: jest.SpyInstance;

function send(method: string, urlPath: string, body?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; type: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, res => {
      let data = '';
      res.on('data', d => (data += d));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: data, type: String(res.headers['content-type'] || '') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function allLogged(): string {
  return [errorSpy, warnSpy, logSpy].flatMap(spy => spy.mock.calls.map(args => args.join(' '))).join('\n');
}

beforeAll(done => {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.post('/login', (req, res) => res.send('ok'));
  app.get('/boom', () => { throw new Error('database exploded'); });
  app.get('/request/boom', () => { throw new Error('database exploded'); });
  app.use(errorHandler);
  server = app.listen(0, '127.0.0.1', () => {
    port = (server.address() as any).port;
    done();
  });
});

afterAll(done => { server.close(done); });

beforeEach(() => {
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('a request body that does not parse', () => {
  it.each([
    ['application/json', ATTACKER_TEXT],
    ['application/json', `{"a": "${ATTACKER_TEXT}`],
  ])('should be rejected without logging an error or the sender\'s text (%s)', async (contentType, body) => {
    const res = await send('POST', `/login?${ATTACKER_TEXT}=1`, body, { 'content-type': contentType });
    expect(res.status).toBe(400);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(allLogged()).not.toContain(ATTACKER_TEXT);
    expect(allLogged()).not.toContain('ATTACKER');
    expect(res.body).not.toContain('ATTACKER');
    expect(res.body).not.toContain('SyntaxError');
  });

  it('should log fixed text at WARNING', async () => {
    await send('POST', '/login', ATTACKER_TEXT, { 'content-type': 'application/json' });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(warnSpy.mock.calls[0][0]);
    expect(entry.severity).toBe('WARNING');
    expect(entry.message).toBe('Rejected a request that could not be processed');
    expect(entry.status).toBe(400);
  });
});

describe('a server error', () => {
  it('should be logged as an ERROR with its details', async () => {
    await send('GET', '/boom');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(errorSpy.mock.calls[0][0]);
    expect(entry.severity).toBe('ERROR');
    expect(entry.message).toContain('database exploded');
  });

  it('should show a generic page without the message or stack', async () => {
    const res = await send('GET', '/boom', undefined, { accept: 'text/html' });
    expect(res.status).toBe(500);
    expect(res.type).toContain('text/html');
    expect(res.body).not.toContain('database exploded');
    expect(res.body).not.toMatch(/at .*\.(ts|js):\d+/);
    expect(res.body).toMatch(/Error reference: [0-9a-f]{12}/);
    // The reference on the page is the one in the log, so the error can be found
    const ref = res.body.match(/Error reference: ([0-9a-f]{12})/)![1];
    expect(errorSpy.mock.calls[0][0]).toContain(ref);
  });

  it('should answer /request/ routes with JSON and no details', async () => {
    const res = await send('GET', '/request/boom');
    expect(res.status).toBe(500);
    const body = JSON.parse(res.body);
    expect(body.error).toBe('Internal server error');
    expect(res.body).not.toContain('database exploded');
    expect(body.errorId).toMatch(/^[0-9a-f]{12}$/);
  });
});
