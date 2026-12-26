import type { SelectQueryBuilder } from 'typeorm';

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  Plans?: PlanNode[];
}

export interface PlanSummary {
  sequentiallyScanned: Set<string>;
  /** The largest number of rows that any single step had to process. */
  maxRowsProcessed: number;
}

export async function summarizePlan(query: SelectQueryBuilder<object>): Promise<PlanSummary> {
  const [sql, parameters] = query.getQueryAndParameters();
  const rows = await query.connection.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }[]>(
    `EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
    parameters,
  );
  const root = rows[0]?.['QUERY PLAN'][0].Plan;
  if (!root) throw new Error('PostgreSQL returned an empty plan');

  const summary: PlanSummary = { sequentiallyScanned: new Set(), maxRowsProcessed: 0 };
  const visit = (node: PlanNode): void => {
    if (node['Node Type'] === 'Seq Scan' && node['Relation Name']) {
      summary.sequentiallyScanned.add(node['Relation Name']);
    }
    const processed =
      (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)) * node['Actual Loops'];
    summary.maxRowsProcessed = Math.max(summary.maxRowsProcessed, Math.round(processed));
    node.Plans?.forEach(visit);
  };
  visit(root);
  return summary;
}
