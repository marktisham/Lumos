import util from 'util';
import { AxiosError, AxiosHeaders } from 'axios';
import { redactSecrets, describeError, formatLogArgs, installConsoleRedaction, REDACTED } from '../utils/LogRedaction';
import { SCHCaller } from '../Brokers/Schwab/SCHCaller';
import { ETCaller } from '../Brokers/ETrade/ETCaller';
import { ConsoleLogger } from '../utils/ConsoleLogger';
import { ErrorHelper } from '../utils/ErrorHelper';
import { LogHelper } from '../utils/LogHelper';

// Fake credentials, shaped like the real ones
const BEARER = 'I0.b2F1dGgtYWNjZXNzLXRva2VuLWZha2UtdmFsdWUtZm9yLXRlc3Rz@';
const BASIC = Buffer.from('FAKEAPPKEY1234567890:FAKEAPPSECRET123').toString('base64');
const OAUTH_TOKEN = 'kAfakeOauthTokenValue0123456789abcdefghij==';
const OAUTH_SIG = '66fakeSignatureValue%3D';
const CONSUMER_KEY = '40fakeconsumerkey000000000000000';
const OAUTH_HEADER =
  `OAuth oauth_consumer_key="${CONSUMER_KEY}", oauth_nonce="abc123nonce", oauth_signature="${OAUTH_SIG}", ` +
  `oauth_signature_method="HMAC-SHA1", oauth_timestamp="1797224400", oauth_token="${OAUTH_TOKEN}", oauth_version="1.0"`;
const SECRETS = [BEARER, BASIC, OAUTH_TOKEN, OAUTH_SIG, CONSUMER_KEY];

/** A real AxiosError with the request config and raw request that axios attaches, as seen in the logs. */
function axiosErrorWithAuth(authorization: string, status = 500): AxiosError {
  const headers = new AxiosHeaders({ Authorization: authorization, Accept: 'application/json' });
  const config: any = { method: 'get', url: 'https://api.example.com/trader/v1/accounts/ABC/orders?status=FILLED', headers };
  const request = { _header: `GET /trader/v1/accounts/ABC/orders HTTP/1.1\r\nAuthorization: ${authorization}\r\nHost: api.example.com\r\n\r\n` };
  const response: any = { status, statusText: 'Server Error', headers: {}, config, data: { message: 'upstream failure' } };
  return new AxiosError('Request failed with status code ' + status, 'ERR_BAD_RESPONSE', config, request, response);
}

function expectNoSecrets(text: string) {
  for (const secret of SECRETS) {
    expect(text).not.toContain(secret);
  }
}

/** Everything the given console method was called with, formatted the way Node prints it. */
function printed(spy: jest.SpyInstance): string {
  return spy.mock.calls.map(args => util.format(...args)).join('\n');
}

describe('redactSecrets', () => {
  it.each([
    [`Authorization: Bearer ${BEARER}`],
    [`'Authorization: Basic ${BASIC}'`],
    [`Authorization: '${OAUTH_HEADER}'`],
    [JSON.stringify({ message: `Authorization: ${OAUTH_HEADER}` })],
    [JSON.stringify({ headers: { Authorization: `Bearer ${BEARER}` } })],
    [`{"access_token":"${BEARER}","refresh_token":"${OAUTH_TOKEN}"}`],
    [`grant_type=authorization_code&client_secret=${CONSUMER_KEY}&code=${OAUTH_TOKEN}`],
    [`https://us.etrade.com/e/t/etws/authorize?key=${CONSUMER_KEY}&token=${OAUTH_TOKEN}`],
    [`https://lumos.example/cron?auth=${OAUTH_TOKEN}&op=refresh`],
    [`{ consumerSecret: '${CONSUMER_KEY}', appKey: "${OAUTH_TOKEN}", password: '${BEARER}' }`],
  ])('should mask credentials in %s', (text) => {
    const result = redactSecrets(text);
    expectNoSecrets(result);
    expect(result).toContain(REDACTED);
  });

  it('should keep JSON valid', () => {
    const json = JSON.stringify({ message: `Authorization: Bearer ${BEARER}`, access_token: OAUTH_TOKEN, n: 1 });
    expect(() => JSON.parse(redactSecrets(json))).not.toThrow();
  });

  it('should leave ordinary text alone', () => {
    const text = 'Imported 12 orders for account Brokerage (AccountID=3), Symbol=SPY, Price=512.25';
    expect(redactSecrets(text)).toBe(text);
  });
});

describe('describeError', () => {
  it('should describe an Axios error without its headers', () => {
    const text = describeError(axiosErrorWithAuth(`Bearer ${BEARER}`));
    expectNoSecrets(text);
    expect(text).toContain('HTTP 500');
    expect(text).toContain('GET https://api.example.com/trader/v1/accounts/ABC/orders');
    expect(text).toContain('upstream failure');
  });

  it('should give the stack of an ordinary error', () => {
    const text = describeError(new Error('boom'));
    expect(text).toContain('Error: boom');
    expect(text).toContain('LogRedaction.test');
  });
});

describe('formatLogArgs', () => {
  it('should format like console.log, without credentials', () => {
    const text = formatLogArgs(['Failed for %s:', 'SPY', axiosErrorWithAuth(`Basic ${BASIC}`), { password: 'hunter2hunter2' }]);
    expect(text.startsWith('Failed for SPY:')).toBe(true);
    expectNoSecrets(text);
    expect(text).not.toContain('hunter2hunter2');
  });
});

describe('broker callers', () => {
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it('should not log the Schwab Bearer token when a GET fails', async () => {
    const err = axiosErrorWithAuth(`Bearer ${BEARER}`);
    const client: any = { get: jest.fn().mockRejectedValue(err) };
    await expect(SCHCaller.Get(client, 'https://api.example.com/trader/v1/accounts/ABC/orders', 1)).rejects.toBe(err);
    const output = printed(warnSpy) + printed(errorSpy);
    expect(output).toContain('SCHCaller.Get');
    expectNoSecrets(output);
  });

  it('should not log the E*TRADE OAuth header when a GET fails', async () => {
    const err = axiosErrorWithAuth(OAUTH_HEADER);
    const client: any = { get: jest.fn().mockRejectedValue(err) };
    await expect(ETCaller.Get(client, 'https://api.example.com/v1/accounts/ABC/transactions', 1)).rejects.toBe(err);
    const output = printed(warnSpy) + printed(errorSpy);
    expect(output).toContain('ETCaller.Get');
    expectNoSecrets(output);
  });
});

describe('ConsoleLogger', () => {
  it('should not capture credentials from a logged Axios error', () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const logger = new ConsoleLogger();
    logger.StartCapture();
    try {
      console.error('Refresh failed:', axiosErrorWithAuth(`Basic ${BASIC}`));
    } finally {
      logger.StopCapture();
      jest.restoreAllMocks();
    }
    const captured = logger.GetLogsAsText();
    expect(captured).toContain('Refresh failed:');
    expectNoSecrets(captured);
  });
});

describe('ErrorHelper and LogHelper', () => {
  afterEach(() => jest.restoreAllMocks());

  it('should not put credentials in a GCP error line', () => {
    const line = ErrorHelper.formatForCloud(axiosErrorWithAuth(`Bearer ${BEARER}`), `Calling https://x.example/cron?auth=${OAUTH_TOKEN}`);
    expectNoSecrets(line);
    expect(JSON.parse(line).severity).toBe('ERROR');
  });

  it('should not put credentials in a GCP info line', () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    LogHelper.LogForGCP(`Token refreshed: Bearer ${BEARER}`, { detail: { access_token: OAUTH_TOKEN }, err: axiosErrorWithAuth(`Basic ${BASIC}`) });
    const line = printed(logSpy);
    expectNoSecrets(line);
    expect(JSON.parse(line).severity).toBe('INFO');
  });
});

describe('installConsoleRedaction', () => {
  it('should mask credentials passed to the console anywhere', () => {
    const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const originals = methods.map(m => console[m]);
    const written: string[] = [];
    for (const m of methods) {
      (console as any)[m] = (...args: unknown[]) => written.push(util.format(...args));
    }
    try {
      installConsoleRedaction();
      installConsoleRedaction(); // second call must not wrap twice
      console.error('Error exchanging authorization code:', axiosErrorWithAuth(`Basic ${BASIC}`, 400));
      console.log(`Authorization: '${OAUTH_HEADER}'`);
      console.warn({ headers: { Authorization: `Bearer ${BEARER}` } });
    } finally {
      methods.forEach((m, i) => ((console as any)[m] = originals[i]));
    }
    expect(written).toHaveLength(3);
    expectNoSecrets(written.join('\n'));
    expect(written[0]).toContain('Error exchanging authorization code:');
    expect(written[0]).toContain('HTTP 400');
  });
});
