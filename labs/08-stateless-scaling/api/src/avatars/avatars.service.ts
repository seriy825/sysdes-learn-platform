import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Config } from '../config/config.js';

@Injectable()
export class AvatarsService implements OnModuleInit {
  constructor(private readonly config: Config) {}

  async onModuleInit(): Promise<void> {
    await mkdir(this.config.AVATAR_DIR, { recursive: true });
  }

  async find(userId: number): Promise<Buffer | null> {
    return readFile(this.pathOf(userId)).catch(nullIfMissing);
  }

  /** Writes next to the final file and renames, so a reader never gets half of a photo. */
  async save(userId: number, image: Buffer): Promise<void> {
    const temporary = `${this.pathOf(userId)}.${randomUUID()}`;
    try {
      await writeFile(temporary, image);
      await rename(temporary, this.pathOf(userId));
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  /** Returns false when there was no photo. */
  async delete(userId: number): Promise<boolean> {
    const removed = await rm(this.pathOf(userId)).catch(nullIfMissing);
    return removed !== null;
  }

  private pathOf(userId: number): string {
    return join(this.config.AVATAR_DIR, `${userId}.jpg`);
  }
}

function nullIfMissing(error: NodeJS.ErrnoException): null {
  if (error.code === 'ENOENT') return null;
  throw error;
}
