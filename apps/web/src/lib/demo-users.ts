/** Reserved by db/seed.sql: the same people exist in every seed profile. */
export const DEMO_USERS = [
  { id: 2, label: 'Обычный' },
  { id: 1, label: 'Тяжёлый (много заказов)' },
  { id: 3, label: 'Без заказов' },
] as const;

export type DemoUserId = (typeof DEMO_USERS)[number]['id'];

export const DEMO_USER_COOKIE = 'demo_user';

export function parseDemoUser(value: string | undefined): DemoUserId {
  return DEMO_USERS.find((user) => String(user.id) === value)?.id ?? DEMO_USERS[0].id;
}
