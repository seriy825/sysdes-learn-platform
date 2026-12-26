import { setTimeout as sleep } from 'node:timers/promises';
import { runChecks } from '../check/check.js';
import { printResults } from '../check/lib/report.js';
import dataSource from '../database/data-source.js';
import { run } from './run.js';

const apiUrl = process.env.API_URL ?? 'http://api:3000';
// PostgreSQL refuses new connections with this code while all of them are taken.
const TOO_MANY_CONNECTIONS = '53300';
const PATIENCE_MS = 60_000;

const deadline = performance.now() + PATIENCE_MS;

/** An earlier load may still occupy the database for a while. */
async function connectPatiently(): Promise<boolean> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await dataSource.initialize();
      return true;
    } catch (error) {
      // Anything else is reported by `run`, which tries once more.
      if ((error as { code?: string }).code !== TOO_MANY_CONNECTIONS) return true;
      if (performance.now() > deadline) return false;
      if (attempt === 1) console.log('PostgreSQL has no free connection yet, waiting...');
      await sleep(1000);
    }
  }
}

async function isHealthy(): Promise<boolean> {
  const signal = AbortSignal.timeout(5000);
  const response = await fetch(`${apiUrl}/api/health`, { signal }).catch(() => null);
  return response?.ok ?? false;
}

// Exit codes: 0 passed, 1 not passed, 2 the check could not run.
if (await connectPatiently()) {
  await run(
    async () => {
      while (!(await isHealthy())) {
        if (performance.now() > deadline) throw new Error('The API does not respond. Run make up.');
        await sleep(1000);
      }

      const { results, epilogue } = await runChecks({ dataSource, apiUrl });
      process.exitCode = printResults(results) ? 0 : 1;
      if (epilogue) console.log(epilogue);
    },
    { failureCode: 2 },
  );
} else {
  printResults([
    {
      title: 'PostgreSQL accepts a new connection',
      passed: false,
      detail: `Every attempt in ${PATIENCE_MS / 1000} s was refused, so the other checks did not run.`,
      hint: 'If make load is running, stop it. Otherwise look at pg_stat_activity: who holds the connections?',
    },
  ]);
  process.exitCode = 1;
}
