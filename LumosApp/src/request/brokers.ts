import { Request, Response } from 'express';
import { ETCaller, ETClient, SCHCaller, SCHClient, TimeRemaining, redactSecrets } from 'lumostrade';

type BrokerKey = 'etrade' | 'schwab';

/**
 * Check that a broker connection works end to end: the stored token is present
 * and the broker answers an authenticated, read-only API call (list accounts).
 * Nothing is written to the database. As with any broker call, an expired
 * access token is refreshed the same way imports and AutoTrade refresh it.
 */
async function testBrokerConnection(broker: BrokerKey) {
  const checkedAt = new Date().toISOString();
  const timeRemaining: TimeRemaining | null = broker === 'etrade'
    ? await ETCaller.IsAuthorized()
    : await SCHCaller.IsAuthorized();

  if (!timeRemaining) {
    return {
      success: true, broker, connected: false, checkedAt, timeRemaining,
      error: 'Not authorized: no stored access token. Use the Authorize button first.',
    };
  }

  const started = Date.now();
  try {
    const client = broker === 'etrade' ? new ETClient() : new SCHClient();
    const accounts = await client.GetAccounts();
    return {
      success: true, broker, connected: true, checkedAt, timeRemaining,
      accountCount: accounts.length,
      elapsedMs: Date.now() - started,
    };
  } catch (error: any) {
    // Broker error text can echo request details; mask anything secret-shaped
    const message = redactSecrets(String(error?.message || error || 'Unknown error')).slice(0, 500);
    return {
      success: true, broker, connected: false, checkedAt, timeRemaining,
      elapsedMs: Date.now() - started,
      error: message,
    };
  }
}

export default async function brokersRequest(req: Request, res: Response) {
  const { action } = req.body;

  try {
    if (action === 'etrade-initiate-auth') {
      // Initiate OAuth1 flow and return the authorization URL and tokens
      const result = await ETCaller.InitiateOAuth1Flow();
      
      // Store request token in secure httpOnly cookies for later use
      res.cookie('etradeRequestToken', result.requestToken, {
        httpOnly: true,
        secure: true,
        maxAge: 10 * 60 * 1000, // 10 minutes
      });
      res.cookie('etradeRequestTokenSecret', result.requestTokenSecret, {
        httpOnly: true,
        secure: true,
        maxAge: 10 * 60 * 1000, // 10 minutes
      });
      
      return res.json({
        success: true,
        authUrl: result.authUrl,
      });
    } else if (action === 'etrade-complete-auth') {
      // Complete OAuth1 flow with verification code
      const { verificationCode } = req.body;
      
      if (!verificationCode) {
        return res.status(400).json({
          success: false,
          error: 'Verification code is required',
        });
      }
      
      // Retrieve request token from cookies
      const requestToken = req.cookies.etradeRequestToken;
      const requestTokenSecret = req.cookies.etradeRequestTokenSecret;
      
      if (!requestToken || !requestTokenSecret) {
        return res.status(400).json({
          success: false,
          error: 'Session expired. Please restart the authorization process.',
        });
      }
      
      await ETCaller.CompleteOAuth1Flow(verificationCode, requestToken, requestTokenSecret);
      
      // Clear cookies
      res.clearCookie('etradeRequestToken');
      res.clearCookie('etradeRequestTokenSecret');
      
      return res.json({
        success: true,
        message: 'E*TRADE API has been authorized successfully!',
      });
    } else if (action === 'test-connection') {
      const { broker } = req.body;
      if (broker !== 'etrade' && broker !== 'schwab') {
        return res.status(400).json({
          success: false,
          error: 'Invalid broker specified',
        });
      }
      return res.json(await testBrokerConnection(broker));
    } else if (action === 'import-accounts') {
      // Import accounts from the specified broker
      const { broker } = req.body;
      
      if (!broker || (broker !== 'etrade' && broker !== 'schwab')) {
        return res.status(400).json({
          success: false,
          error: 'Invalid broker specified',
        });
      }
      
      try {
        let accounts;
        if (broker === 'etrade') {
          const etClient = new ETClient();
          accounts = await etClient.ImportAccounts();
        } else {
          const schClient = new SCHClient();
          accounts = await schClient.ImportAccounts();
        }
        
        return res.json({
          success: true,
          accountCount: accounts.length,
        });
      } catch (error: any) {
        console.error(`Error importing accounts from ${broker}:`, error);
        return res.status(500).json({
          success: false,
          error: error.message || 'Failed to import accounts',
        });
      }
    } else {
      return res.status(400).json({
        success: false,
        error: 'Invalid action',
      });
    }
  } catch (error: any) {
    console.error('Error in brokers request handler:', error);
    return res.status(500).json({
      success: false,
      error: error.message || 'An unexpected error occurred',
    });
  }
}
