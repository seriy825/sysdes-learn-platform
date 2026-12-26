import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { collectDefaultMetrics, Histogram, Registry } from 'prom-client';
import { requestContext } from './logger.js';

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

const duration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration by route',
  labelNames: ['method', 'route', 'status'] as const,
  // Percentiles are interpolated inside a bucket, so the steps stay small up to 15 seconds.
  buckets: [
    0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20,
    30,
  ],
  registers: [registry],
});

/** Gives every request an id and writes one log line and one histogram sample for it. */
export function requestObserver(logger: Logger) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const startedAt = performance.now();
    const incomingId = request.get('x-request-id');
    const requestId = incomingId && /^[\w-]{1,64}$/.test(incomingId) ? incomingId : randomUUID();
    response.setHeader('X-Request-Id', requestId);

    response.once('close', () => {
      const durationMs = performance.now() - startedAt;
      // The pattern, not the URL: every distinct label value is a separate time series.
      const pattern = (request.route as { path?: string } | undefined)?.path;
      // Nest answers unknown paths from its own catch-all route.
      const route = !pattern || pattern.startsWith('*') ? 'unmatched' : pattern;
      // 499: the client went away before the response was ready.
      const status = response.writableFinished ? response.statusCode : 499;

      duration.observe({ method: request.method, route, status }, durationMs / 1000);
      logger.info(
        { requestId, method: request.method, route, status, durationMs: +durationMs.toFixed(1) },
        'request',
      );
    });
    requestContext.run({ requestId }, next);
  };
}
