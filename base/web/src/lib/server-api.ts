import 'server-only';
import { apiUrl } from './api-url';

/** Returns null when the API answers 400 or 404, so that pages can show "not found". */
export async function getFromApi<T>(path: string): Promise<T | null> {
  const response = await fetch(`${apiUrl()}/api${path}`, { cache: 'no-store' });
  if (response.status === 400 || response.status === 404) return null;
  if (!response.ok) throw new Error(`API answered ${response.status} for ${path}`);
  return (await response.json()) as T;
}
