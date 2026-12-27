import type { CookieOptions, Request } from 'express';

export const SESSION_COOKIE = 'session';

// On a site with HTTPS add `secure: true`. The course runs on plain HTTP.
export const sessionCookieOptions: CookieOptions = { httpOnly: true, sameSite: 'lax', path: '/' };

export function readSessionToken(request: Request): string | null {
  return /(?:^|; *)session=([\w-]+)(?:;|$)/.exec(request.get('cookie') ?? '')?.[1] ?? null;
}
