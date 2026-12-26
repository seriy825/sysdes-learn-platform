import { BadRequestException, Injectable, type PipeTransform } from '@nestjs/common';

export function parseId(value: string | number | undefined): number | null {
  if (!/^[1-9]\d*$/.test(String(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

@Injectable()
export class ParseIdPipe implements PipeTransform<string | number, number> {
  // The global ValidationPipe runs first and has already converted digits to a number.
  transform(value: string | number): number {
    const id = parseId(value);
    if (id === null) throw new BadRequestException('id must be a positive integer');
    return id;
  }
}
