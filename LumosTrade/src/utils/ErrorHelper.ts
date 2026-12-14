// ErrorHelper.ts
// Utility for formatting errors in a Google Cloud log-friendly way

import { describeError, redactSecrets } from './LogRedaction';

export class ErrorHelper {
  /**
   * Formats an error for Google Cloud log explorer parsing
   * @param err The error object or string
   * @param context Optional context string for additional info
   * @returns A string formatted for Google Cloud logs
   */
  static formatForCloud(err: unknown, context?: string): string {
    // describeError leaves out an Axios error's request headers and masks any credential in the text
    const message = describeError(err);
    const logObj: Record<string, any> = {
      severity: 'ERROR',
      message,
      filter: 'Lumos',
    };
    if (context) logObj.context = redactSecrets(context);
    return JSON.stringify(logObj);
  }

  /**
   * Formats an error or message and logs it to console.error in a GCP-friendly format.
   * @param err The error object or message to log
   * @param context Optional context string
   */
  static LogErrorForGCP(err: unknown, context?: string): void {
    const formatted = ErrorHelper.formatForCloud(err, context);
    console.error(formatted);
  }
}

