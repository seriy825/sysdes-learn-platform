import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Config } from '../config/config.js';

interface Session {
  userId: number;
  expiresAt: number;
}

@Injectable()
export class SessionsService {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly config: Config) {}

  create(userId: number): string {
    this.removeExpired();
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + this.config.SESSION_TTL_SECONDS * 1000;
    this.sessions.set(token, { userId, expiresAt });
    return token;
  }

  findUserId(token: string): number | null {
    const session = this.sessions.get(token);
    return session && session.expiresAt > Date.now() ? session.userId : null;
  }

  delete(token: string): void {
    this.sessions.delete(token);
  }

  /** A Map keeps insertion order and all sessions live equally long, so the oldest come first. */
  private removeExpired(): void {
    for (const [token, { expiresAt }] of this.sessions) {
      if (expiresAt > Date.now()) return;
      this.sessions.delete(token);
    }
  }
}
