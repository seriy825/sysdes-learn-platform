export interface CheckResult {
  title: string;
  passed: boolean;
  detail: string;
  hint: string;
}

export interface CheckReport {
  results: CheckResult[];
  /** Printed after the verdict and never affects it. */
  epilogue?: string;
}

export function printResults(results: CheckResult[]): boolean {
  for (const { title, passed, detail, hint } of results) {
    console.log(`${passed ? '✅' : '❌'} ${title}\n   ${detail}`);
    if (!passed) console.log(`   Подсказка: ${hint}`);
  }
  const failed = results.filter((result) => !result.passed).length;
  console.log(
    failed === 0
      ? `\nИтог: пройдено, все проверки (${results.length}) зелёные.`
      : `\nИтог: не пройдено, проблем: ${failed} из ${results.length}.`,
  );
  return failed === 0;
}
