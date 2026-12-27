'use server';

import { getPhoto } from './server-api';

/** For the browser right after a sign-in, before the next page load. */
export async function loadPhoto(): Promise<string | null> {
  return getPhoto().catch(() => null);
}
