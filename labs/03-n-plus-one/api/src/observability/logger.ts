import { AsyncLocalStorage } from 'node:async_hooks';
import type { LoggerService } from '@nestjs/common';
import { type Logger, pino } from 'pino';

export const requestContext = new AsyncLocalStorage<{ requestId: string }>();

/** Every line written while a request is handled carries its id. */
export function createLogger(level: string): Logger {
  return pino({ level, base: null, mixin: () => ({ ...requestContext.getStore() }) });
}

export class NestLogger implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(message: unknown, context?: string): void {
    this.logger.info({ context }, String(message));
  }

  warn(message: unknown, context?: string): void {
    this.logger.warn({ context }, String(message));
  }

  error(message: unknown, stack?: string, context?: string): void {
    // Nest passes unhandled exceptions as the message itself.
    const trace = message instanceof Error ? message.stack : stack;
    this.logger.error({ context, stack: trace }, String(message));
  }
}
