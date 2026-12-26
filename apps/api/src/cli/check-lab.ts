import dataSource from '../database/data-source.js';
import { checkLab02, printIndexCost } from '../labs/lab-02.js';
import { printResults } from '../labs/report.js';

const lab = process.argv[2];
const apiUrl = process.env.API_URL ?? 'http://api:3000';

if (lab !== '02') {
  console.error('Для этого урока автоматической проверки нет. Доступна: make check LAB=02');
  process.exit(1);
}

try {
  await dataSource.initialize();
  const passed = printResults(await checkLab02(dataSource, apiUrl));
  await printIndexCost(dataSource);
  process.exitCode = passed ? 0 : 1;
} catch (error) {
  console.error(`Проверка не выполнена: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (dataSource.isInitialized) await dataSource.destroy();
}
