import { type NextRequest, NextResponse } from 'next/server';
import { apiUrl } from '@/lib/api-url';

/** The browser talks only to this origin; the API address is a runtime setting of the server. */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  return NextResponse.rewrite(new URL(pathname + search, apiUrl()));
}

export const config = { matcher: '/api/:path*' };
