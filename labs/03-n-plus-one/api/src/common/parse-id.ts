import { BadRequestException, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

export function parseId(value: string | undefined): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

/** Reads the raw path segment: the global ValidationPipe would turn "0x10" into 16 first. */
export const IdParam = createParamDecorator((name: string, context: ExecutionContext): number => {
  const { params } = context.switchToHttp().getRequest<Request<Record<string, string>>>();
  const id = parseId(params[name]);
  if (id === null) throw new BadRequestException(`${name} must be a positive integer`);
  return id;
});
