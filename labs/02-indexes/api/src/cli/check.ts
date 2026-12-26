import { runChecks } from '../check/check.js';
import { printResults } from '../check/lib/report.js';
import { run } from './run.js';

const apiUrl = process.env.API_URL ?? 'http://api:3000';

// Exit codes: 0 passed, 1 not passed, 2 the check could not run.
await run(
  async (dataSource) => {
    const health = await fetch(`${apiUrl}/api/health`).catch(() => null);
    if (!health?.ok) throw new Error('API не отвечает. Запустите приложение: make up.');

    const { results, epilogue } = await runChecks({ dataSource, apiUrl });
    process.exitCode = printResults(results) ? 0 : 1;
    if (epilogue) console.log(epilogue);
  },
  { failureCode: 2 },
);
