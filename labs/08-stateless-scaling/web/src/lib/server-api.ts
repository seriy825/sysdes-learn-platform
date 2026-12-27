import 'server-only';
import { headers } from 'next/headers';
import { apiUrl } from './api-url';
import type { Account, User } from './types';

/** Returns null when the API answers 400 or 404, so that pages can show "not found". */
export async function getFromApi<T>(path: string): Promise<T | null> {
  const response = await fetch(`${apiUrl()}/api${path}`, { cache: 'no-store' });
  if (response.status === 400 || response.status === 404) return null;
  if (!response.ok) throw new Error(`API answered ${response.status} for ${path}`);
  return (await response.json()) as T;
}

/** Asks the API who the visitor is. Never throws: the layout shows the account on every page. */
export async function getAccount(): Promise<Account> {
  try {
    const me = await fetchAsVisitor('/users/me');
    if (me.status === 401) return { kind: 'signed-out' };
    if (!me.ok) return { kind: 'unavailable' };
    const user = (await me.json()) as User;
    return { kind: 'signed-in', user, photo: await getPhoto() };
  } catch {
    return { kind: 'unavailable' };
  }
}

/** The photo is a few kilobytes, so it travels inside the page as a data: address. */
export async function getPhoto(): Promise<string | null> {
  const response = await fetchAsVisitor('/users/me/avatar');
  if (!response.ok) return null;
  const image = Buffer.from(await response.arrayBuffer());
  return `data:image/jpeg;base64,${image.toString('base64')}`;
}

async function fetchAsVisitor(path: string): Promise<Response> {
  const cookie = (await headers()).get('cookie') ?? '';
  return fetch(`${apiUrl()}/api${path}`, { cache: 'no-store', headers: { cookie } });
}
