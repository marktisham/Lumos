import { Request, Response } from 'express';
import { safeNextPath } from '../route/session';

export default function loginController(req: Request, res: Response, render: (viewName: string, data?: any) => void) {
  const error = req.query.error;
  // Carried into the form so the login lands on the page that was asked for
  const next = safeNextPath(req.query.next);
  render('login', { error, next });
}
