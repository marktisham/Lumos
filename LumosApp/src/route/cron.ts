import { Router, Request, Response } from 'express';
import { AccountImport, Conductor, OptionExpectedMove, BrokerCaller, PlaceOrderHelper, ErrorHelper, DataHealthCheck } from 'lumostrade';

/** Run the data health check, which logs any issues it finds. Its own failure never fails the caller. */
async function runDataHealthCheck(): Promise<number | null> {
  try {
    return (await DataHealthCheck.RunAndReport()).length;
  } catch (error) {
    ErrorHelper.LogErrorForGCP(error, 'Data health check failed');
    return null;
  }
}

const router: Router = Router();

router.get('/', async (req: Request, res: Response) => {
  const op = req.query.op;

  if (!op) {
    return res.status(400).json({ success: false, message: 'Missing "op" parameter' });
  }

  try {
    switch (op) {   
      case 'refresh':
        // Throttle broker load so the cron job has a higher chance of running
        // successfully without hitting broker API rate limits.
        const conductorError = await Conductor.RefreshTheWorld(false, 5);
        // Check the data the refresh just wrote; issues are logged as errors
        await runDataHealthCheck();
        const failureMessage = conductorError.FormatFailures();
        if (failureMessage) {
          ErrorHelper.LogErrorForGCP(new Error(`Broker refresh completed with failures: ${failureMessage}`), 'Broker refresh completed with failures');
          // Report the run as failed so Cloud Scheduler shows it. The accounts that succeeded keep their updates.
          return res.status(500).json({ success: false, message: failureMessage });
        }
        return res.status(200).json({ success: true, message: 'Broker data refreshed successfully' });

      case 'dataCheck': {
        // Run the data health check on its own; issues are logged as errors and listed here
        const issues = await DataHealthCheck.Run();
        const report = DataHealthCheck.FormatIssues(issues);
        if (report) {
          ErrorHelper.LogErrorForGCP(new Error(report), 'DataHealthCheck');
        }
        return res.status(200).json({ success: true, issues: issues.length, message: report ?? 'No data issues found' });
      }

      case 'expectedMoves':
        // Update expected moves for registered symbols
        await OptionExpectedMove.UpdateExpectedMoves();
        return res.status(200).json({ success: true, message: 'Expected moves updated successfully' });

      case 'testAccessTokens':
        // Trigger a check of broker access token expirations
        await BrokerCaller.CheckIfAccessTokensExpireSoon();
        return res.status(200).json({ success: true, message: 'Access token expiration check triggered' });

      case 'processOrders':
        // Trigger execution of pending orders for extended hours trading
        await PlaceOrderHelper.ProcessOrders();
        return res.status(200).json({ success: true, message: 'Place orders processed successfully' });

      case 'testError':
        // Test error logging via ErrorHelper — message taken from "msg" query string param
        {
          const msg = typeof req.query.msg === 'string' ? req.query.msg : String(req.query.msg || '');
          if (!msg) {
            return res.status(400).json({ success: false, message: 'Missing "msg" query parameter' });
          }
          ErrorHelper.LogErrorForGCP(msg, 'testError');
          return res.status(200).json({ success: true, message: 'Test error logged' });
        }

      default:
        return res.status(400).json({ success: false, message: `Unknown operation: ${op}` });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'An unknown error occurred';
    ErrorHelper.LogErrorForGCP(error, `Cron operation "${op}" failed`);
    return res.status(500).json({ success: false, message });
  }
});

export default router;
