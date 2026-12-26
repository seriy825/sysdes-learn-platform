import type { DataSource } from 'typeorm';
import dataSource from '../database/data-source.js';

/** Runs a command with an open database and turns any failure into one readable line. */
export async function run(
  command: (dataSource: DataSource) => Promise<void>,
  { failureCode = 1 } = {},
): Promise<void> {
  try {
    if (!dataSource.isInitialized) {
      await dataSource.initialize().catch((error: unknown) => {
        throw new Error('The database is not available. Run make up.', { cause: error });
      });
    }
    await command(dataSource);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = failureCode;
  } finally {
    if (dataSource.isInitialized) await dataSource.destroy();
  }
}
