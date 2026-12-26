export interface LoadResult {
  requests: number;
  failures: number;
  p95: number;
}

export function percentile(values: number[], share: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * share) - 1] ?? Number.NaN;
}

/** Keeps `concurrency` requests in flight for `seconds`, then waits for the last ones. */
export async function runLoad(
  send: (index: number) => Promise<Response>,
  { concurrency, seconds }: { concurrency: number; seconds: number },
): Promise<LoadResult> {
  const durations: number[] = [];
  let failures = 0;
  let next = 0;
  const deadline = performance.now() + seconds * 1000;

  const worker = async (): Promise<void> => {
    while (performance.now() < deadline) {
      const startedAt = performance.now();
      try {
        const response = await send(next++);
        await response.arrayBuffer();
        if (!response.ok) failures += 1;
      } catch {
        failures += 1;
      }
      durations.push(performance.now() - startedAt);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { requests: durations.length, failures, p95: percentile(durations, 0.95) };
}
