/** Reserved by the seed: the same people exist in every seed profile. */
export const DEMO_USERS = [
  { id: 2, label: 'Ordinary' },
  { id: 1, label: 'Many orders' },
  { id: 3, label: 'No orders' },
] as const;

export type DemoUserId = (typeof DEMO_USERS)[number]['id'];

export const DEMO_USER_COOKIE = 'demo_user';

export function parseDemoUser(value: string | undefined): DemoUserId {
  return DEMO_USERS.find((user) => String(user.id) === value)?.id ?? DEMO_USERS[0].id;
}
