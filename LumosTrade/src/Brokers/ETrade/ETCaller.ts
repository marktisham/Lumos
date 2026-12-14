

import { describeError } from '../../utils/LogRedaction';
import { OAuth1Client } from '../../utils/OAuth1Client';
import { loadModuleConfig } from '../../utils/moduleConfig';
import { BrokerCaller, TimeRemaining } from '../BrokerCaller';
import { LumosDatastore } from '../../utils/LumosDatastore';
import { DateUtils } from '../../utils/DateUtils';
import { SecretManager } from '../../utils/SecretManager';
import axios from 'axios';
import OAuth from 'oauth-1.0a';
import crypto from 'crypto';

export class ETCaller extends BrokerCaller {

  private static get EtradeDatastoreKey(): string { return loadModuleConfig().get('brokers.etrade.oauth1.DatastoreKey'); }

  /**
   * Initiate OAuth1 flow by getting a request token from E*TRADE.
   * Returns the authorization URL that the user should visit to authorize the app.
   * The request token is stored temporarily in-memory for the next step.
   */
  public static async InitiateOAuth1Flow(): Promise<{ authUrl: string; requestToken: string; requestTokenSecret: string }> {
    const secrets = await SecretManager.getSecrets();
    const consumerKey = secrets.Brokers.etrade.consumerKey;
    const consumerSecret = secrets.Brokers.etrade.consumerSecret;
    const config = loadModuleConfig();
    const requestTokenUrl: string = config.get('brokers.etrade.oauth1.getRequestToken');
    const authorizeUrl: string = config.get('brokers.etrade.oauth1.authorize');

    const oauth = new OAuth({
      consumer: { key: consumerKey, secret: consumerSecret },
      signature_method: 'HMAC-SHA1',
      hash_function(base_string, key) {
        return crypto.createHmac('sha1', key).update(base_string).digest('base64');
      },
    });

    const requestData = {
      url: requestTokenUrl,
      method: 'GET',
      data: { oauth_callback: 'oob' }, // out-of-band: manual verification code entry
    };

    const authHeader = oauth.toHeader(oauth.authorize(requestData));

    try {
      const response = await axios.get(requestTokenUrl, {
        headers: {
          ...authHeader,
        },
      });

      const params = new URLSearchParams(response.data);
      const requestToken = params.get('oauth_token');
      const requestTokenSecret = params.get('oauth_token_secret');

      if (!requestToken || !requestTokenSecret) {
        throw new Error('Failed to get request token from E*TRADE');
      }

      const authUrl = `${authorizeUrl}?key=${consumerKey}&token=${encodeURIComponent(requestToken)}`;

      return { authUrl, requestToken, requestTokenSecret };
    } catch (error: any) {
      console.error('Error initiating E*TRADE OAuth1 flow:', describeError(error));
      throw error;
    }
  }

  /**
   * Complete OAuth1 flow by exchanging the verification code for an access token.
   * Stores the access token in Datastore with an expiration date.
   * @param verificationCode The verification code provided by E*TRADE after user authorization
   * @param requestToken The request token from the initiate step
   * @param requestTokenSecret The request token secret from the initiate step
   */
  public static async CompleteOAuth1Flow(
    verificationCode: string,
    requestToken: string,
    requestTokenSecret: string
  ): Promise<void> {
    const secrets = await SecretManager.getSecrets();
    const consumerKey = secrets.Brokers.etrade.consumerKey;
    const consumerSecret = secrets.Brokers.etrade.consumerSecret;
    const tokenExpiresDays = secrets.Brokers.etrade.tokenExpiresDays;
    const config = loadModuleConfig();
    const accessTokenUrl: string = config.get('brokers.etrade.oauth1.getAccessToken');

    const oauth = new OAuth({
      consumer: { key: consumerKey, secret: consumerSecret },
      signature_method: 'HMAC-SHA1',
      hash_function(base_string, key) {
        return crypto.createHmac('sha1', key).update(base_string).digest('base64');
      },
    });

    const requestData = {
      url: `${accessTokenUrl}?oauth_verifier=${verificationCode}`,
      method: 'GET',
    };

    const token = { key: requestToken, secret: requestTokenSecret };
    const authHeader = oauth.toHeader(oauth.authorize(requestData, token));

    try {
      const response = await axios.get(requestData.url, {
        headers: {
          ...authHeader,
        },
      });

      const params = new URLSearchParams(response.data);
      const accessToken = params.get('oauth_token');
      const accessTokenSecret = params.get('oauth_token_secret');

      if (!accessToken || !accessTokenSecret) {
        throw new Error('Failed to get access token from E*TRADE');
      }

      // Calculate token expiration date (midnight Eastern Time of expiration day)
      const expirationDate = new Date();
      expirationDate.setDate(expirationDate.getDate() + tokenExpiresDays);
      const expirationDateString = DateUtils.ToDateStringInTimeZone(expirationDate, 'America/New_York');
      const midnightEastern = DateUtils.GetEasternStartOfDayUTC(expirationDateString!);

      // Store the access token in Datastore
      const datastoreHelper = new LumosDatastore(true);
      await datastoreHelper.Set(ETCaller.EtradeDatastoreKey, {
        accessToken,
        accessTokenSecret,
        tokenExpirationDate: midnightEastern.toISOString(),
        LastUpdate: new Date().toISOString()
      });

      console.log('E*TRADE OAuth1 tokens successfully stored in Datastore');

      // Reset the ETClient's cached OAuth client to force re-initialization with new tokens
      const { ETClient } = await import('./ETClient');
      ETClient.ResetOAuthClient();
    } catch (error: any) {
      console.error('Error completing E*TRADE OAuth1 flow:', describeError(error));
      throw error;
    }
  }

  /**
   * Check if E*TRADE OAuth tokens are stored in Datastore and return time remaining.
   * Returns TimeRemaining object if authorized and token is valid, null otherwise.
   */
  public static async IsAuthorized(): Promise<TimeRemaining | null> {
    try {
      const datastoreHelper = new LumosDatastore(true);
      const accessTokenRecord: any = await datastoreHelper.Get(ETCaller.EtradeDatastoreKey);
      
      if (!accessTokenRecord || !accessTokenRecord.accessToken || !accessTokenRecord.accessTokenSecret) {
        return null;
      }

      return ETCaller.calculateTimeRemaining(accessTokenRecord.tokenExpirationDate);
    } catch (error) {
      console.error('Error checking E*TRADE authorization status:', describeError(error));
      return null;
    }
  }

  /**
   * Get the E*TRADE access token expiration date from Datastore.
   * Returns Date object if token exists, or null if not found.
   */
  public static async GetAccessTokenExpiration(): Promise<Date | null> {
    try {
      const datastoreHelper = new LumosDatastore(true);
      const accessTokenRecord: any = await datastoreHelper.Get(ETCaller.EtradeDatastoreKey);
      
      if (!accessTokenRecord) {
        return null;
      }

      if (accessTokenRecord.tokenExpirationDate) {
        return new Date(accessTokenRecord.tokenExpirationDate);
      }

      // Fallback: if tokenExpirationDate is not set, calculate from LastUpdate + TokenExpiresDays
      if (accessTokenRecord.LastUpdate) {
        const secrets = await SecretManager.getSecrets();
        const tokenExpiresDays = secrets.Brokers.etrade.tokenExpiresDays;
        const lastUpdate = new Date(accessTokenRecord.LastUpdate);
        lastUpdate.setDate(lastUpdate.getDate() + tokenExpiresDays);
        const expirationDateString = DateUtils.ToDateStringInTimeZone(lastUpdate, 'America/New_York');
        const midnightEastern = DateUtils.GetEasternStartOfDayUTC(expirationDateString!);
        return midnightEastern;
      }

      return null;
    } catch (error) {
      console.error('Error getting E*TRADE token expiration:', describeError(error));
      return null;
    }
  }

  // GET the supplied URL, renewing the access token if expired
  public static async Get(oauthClient: OAuth1Client, url: string, retryCount: number = 1): Promise<any> {
    let attempt = 0;
    while (attempt < retryCount) {
      try {
        const response = await oauthClient.get(url);
        return response;

      } catch (error: any) {
        if (ETCaller.isExpiredTokenError(error)) {
          // Token expired, renew and retry once
          await ETCaller.renewAccessToken(oauthClient);
          const response = await oauthClient.get(url);
          return response;
        } else {
          attempt++;
          if (attempt < retryCount) {
            console.warn(`ETCaller.Get: Error on attempt ${attempt} of ${retryCount} for URL ${url}. Retrying in 5 seconds... ${describeError(error)}`);
            await new Promise(res => setTimeout(res, 5000));
            continue;
          }
          console.error(`ETCaller.Get: Failed after ${retryCount} attempts for URL ${url}. ${describeError(error)}`);
          throw error;
        }
      }
    }
  }

  // POST the supplied URL, renewing the access token if expired
  public static async Post(oauthClient: OAuth1Client, url: string, data?: any, responseMapper?: (data: any) => any): Promise<any> {
    try {
      const response = await oauthClient.post(url, data);
      return responseMapper ? responseMapper(response.data) : response;
    } catch (error: any) {
      if (!ETCaller.isExpiredTokenError(error)) {
        throw error;
      }
    }
    await ETCaller.renewAccessToken(oauthClient);
    const response = await oauthClient.post(url, data);
    return responseMapper ? responseMapper(response.data) : response;
  }

  /**
   * POST that also retries when E*TRADE fails on its side (see IsTransientError).
   * Only for requests that are safe to repeat, such as an order preview: never for placing an order.
   */
  public static async PostWithRetry(
    oauthClient: OAuth1Client,
    url: string,
    data?: any,
    retryDelaysMs: number[] = [2000, 5000]
  ): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await ETCaller.Post(oauthClient, url, data);
      } catch (error: any) {
        if (attempt >= retryDelaysMs.length || !ETCaller.IsTransientError(error)) throw error;
        const delay = retryDelaysMs[attempt];
        console.warn(`E*TRADE POST ${ETCaller.urlPath(url)} failed with a transient error (${ETCaller.DescribeErrorResponse(error)}); retrying in ${delay / 1000}s (${attempt + 1} of ${retryDelaysMs.length})`);
        await new Promise(res => setTimeout(res, delay));
      }
    }
  }

  /**
   * True when a failed request looks like a fault on E*TRADE's side rather than an answer from its API:
   * no response at all (network error or timeout), any 5xx, or a 404 that carries no E*TRADE API error
   * (E*TRADE's gateway sometimes returns an HTML "HTTP Status 404 – Not Found" page for a valid URL).
   * A 5xx that carries an E*TRADE API error is treated as transient too: E*TRADE uses 500 for some
   * rejections, but repeating a request that is safe to repeat costs only a few seconds.
   */
  public static IsTransientError(error: any): boolean {
    const status: number | undefined = error?.response?.status;
    if (status === undefined) return !!error?.isAxiosError || !!error?.code;
    if (status >= 500) return true;
    if (status === 404) return !ETCaller.HasETradeApiError(error.response.data);
    return false;
  }

  /** True when a response body is an E*TRADE API error (XML or JSON with an error message). */
  public static HasETradeApiError(data: any): boolean {
    if (typeof data === 'string') return /<message>[^<]+<\/message>/.test(data);
    return !!(data && typeof data === 'object' && data.Error?.message);
  }

  /**
   * Short description of a failed response for logs, e.g. `HTTP 404, text/html: "HTTP Status 404 – Not Found ..."`.
   * HTML tags are stripped and the body is cut to a few hundred characters.
   */
  public static DescribeErrorResponse(error: any): string {
    const response = error?.response;
    if (!response) return error?.code ? `no response (${error.code})` : 'no response';
    const parts: string[] = [`HTTP ${response.status}`];
    const contentType = response.headers?.['content-type'];
    if (contentType) parts.push(String(contentType).split(';')[0]);
    let body = response.data;
    if (body !== undefined && body !== null && body !== '') {
      if (typeof body !== 'string') {
        try { body = JSON.stringify(body); } catch { body = String(body); }
      }
      const text = (body as string)
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const maxLength = 300;
      parts.push(text ? `"${text.length > maxLength ? text.slice(0, maxLength) + '...' : text}"` : 'empty body');
    } else {
      parts.push('empty body');
    }
    return parts.join(', ');
  }

  // The path of a URL without its host or query, for logs
  private static urlPath(url: string): string {
    try { return new URL(url).pathname; } catch { return url; }
  }

  // PUT the supplied URL, renewing the access token if expired
  public static async Put(oauthClient: OAuth1Client, url: string, data?: any, responseMapper?: (data: any) => any): Promise<any> {
    try {
      const response = await oauthClient.put(url, data);
      return responseMapper ? responseMapper(response.data) : response;
    } catch (error: any) {
      if (!ETCaller.isExpiredTokenError(error)) {
        throw error;
      }
    }
    await ETCaller.renewAccessToken(oauthClient);
    const response = await oauthClient.put(url, data);
    return responseMapper ? responseMapper(response.data) : response;
  }

  // DELETE the supplied URL, renewing the access token if expired
  public static async Delete(oauthClient: OAuth1Client, url: string, responseMapper?: (data: any) => any): Promise<any> {
    try {
      const response = await oauthClient.delete(url);
      return responseMapper ? responseMapper(response.data) : response;
    } catch (error: any) {
      if (!ETCaller.isExpiredTokenError(error)) {
        throw error;
      }
    }
    await ETCaller.renewAccessToken(oauthClient);
    const response = await oauthClient.delete(url);
    return responseMapper ? responseMapper(response.data) : response;
  }

  private static async renewAccessToken(oauthClient: OAuth1Client): Promise<void> {
    console.log('E*TRADE access token expired, renewing...');
    const renewUrl = loadModuleConfig().get('brokers.etrade.url.renewAccessToken');
    await oauthClient.get(renewUrl);
    console.log('Access token renewed. Retrying original request...');
  }

  private static isExpiredTokenError(error: any): boolean {
    return error.status === 401 && error.response?.data?.includes("token_rejected");
  }
}
