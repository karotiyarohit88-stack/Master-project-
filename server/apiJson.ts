import type { ErrorRequestHandler, RequestHandler } from 'express';

/**
 * Express 4 does not forward rejected async route promises automatically.
 * Wrap async handlers so all failures reach the centralized JSON error handler.
 */
export function asyncRoute(handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

/** Keep unmatched API paths in the JSON API contract instead of the SPA HTML fallback. */
export const apiNotFoundHandler: RequestHandler = (req, res, next) => {
  if (req.path !== '/api' && !req.path.startsWith('/api/')) return next();
  return res.status(404).json({
    error: 'API route not found.',
    code: 'API_NOT_FOUND'
  });
};

/**
 * Normalize JSON parser and async route errors. Never expose stack traces,
 * provider messages, SQL details, or other internal exception text.
 */
export const apiJsonErrorHandler: ErrorRequestHandler = (error: any, req, res, next) => {
  const isApiRequest = req.originalUrl === '/api' || req.originalUrl.startsWith('/api/');
  if (!isApiRequest) return next(error);

  const suppliedStatus = Number(error?.status ?? error?.statusCode);
  const status = Number.isInteger(suppliedStatus) && suppliedStatus >= 400 && suppliedStatus <= 599
    ? suppliedStatus
    : 500;

  if (status === 400 && (error?.type === 'entity.parse.failed' || error instanceof SyntaxError)) {
    return res.status(400).json({
      error: 'Request body must contain valid JSON.',
      code: 'INVALID_JSON'
    });
  }
  if (status === 413 || error?.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Request body is too large.',
      code: 'PAYLOAD_TOO_LARGE'
    });
  }

  return res.status(status).json({
    error: status >= 500 ? 'The API request could not be completed.' : 'The API request is invalid.',
    code: status >= 500 ? 'API_INTERNAL_ERROR' : 'API_REQUEST_ERROR'
  });
};
