import 'reflect-metadata';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { SessionsService } from '../src/auth/sessions.service.js';
import { loadConfig } from '../src/config/config.js';

// Looks inside the class, so it changes together with the class.
it('removes expired sessions', async () => {
  const sessions = new SessionsService({ ...loadConfig(), SESSION_TTL_SECONDS: 1 });
  for (let userId = 1; userId <= 100; userId += 1) sessions.create(userId);
  await sleep(1100);
  sessions.create(1);
  expect(sessions['sessions'].size).toBe(1);
});
