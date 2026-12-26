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
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40],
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
      const route = (request.route as { path?: string } | undefined)?.path ?? 'unmatched';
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
