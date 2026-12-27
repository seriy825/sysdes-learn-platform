import 'reflect-metadata';
import { setTimeout as sleep } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, it } from 'vitest';
import { cookieOf, createApp } from './create-app.js';

let app: NestExpressApplication;

beforeAll(async () => {
  app = await createApp({ SESSION_TTL_SECONDS: 1 });
});

afterAll(() => app.close());

it('answers 401 when the session has expired', async () => {
  const dataSource = app.get(DataSource);
  await dataSource.query('TRUNCATE users RESTART IDENTITY CASCADE');
  await dataSource.query(`INSERT INTO users (email, name) VALUES ('alice@example.com', 'Alice')`);
  const http = () => request(app.getHttpServer());

  const cookie = cookieOf(await http().post('/api/auth/login').send({ userId: 1 }).expect(200));
  await http().get('/api/users/me').set('Cookie', cookie).expect(200);
  await sleep(1100);
  await http().get('/api/users/me').set('Cookie', cookie).expect(401);
});
