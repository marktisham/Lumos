import { Request, Response, NextFunction, RequestHandler } from 'express';

/**
 * Wrap an async Express handler or middleware so a rejected promise goes to the
 * error handler. Express 4 ignores the promise an async handler returns, so a
 * rejection would otherwise be unhandled, and Node exits on unhandled rejections:
 * one failed database call would take the whole instance down.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}
