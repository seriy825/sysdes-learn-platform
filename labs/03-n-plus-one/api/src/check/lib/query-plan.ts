import type { SelectQueryBuilder } from 'typeorm';

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Shared Hit Blocks': number;
  'Shared Read Blocks': number;
  Plans?: PlanNode[];
}

export interface PlanSummary {
  sequentiallyScanned: Set<string>;
  /** Pages of 8 KB that the whole query touched, in the cache or on disk. */
  pages: number;
}

export async function summarizePlan(query: SelectQueryBuilder<object>): Promise<PlanSummary> {
  const [sql, parameters] = query.getQueryAndParameters();
  const rows = await query.connection.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }[]>(
    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
    parameters,
  );
  const root = rows[0]?.['QUERY PLAN'][0].Plan;
  if (!root) throw new Error('PostgreSQL returned an empty plan');

  const sequentiallyScanned = new Set<string>();
  const visit = (node: PlanNode): void => {
    if (node['Node Type'] === 'Seq Scan' && node['Relation Name']) {
      sequentiallyScanned.add(node['Relation Name']);
    }
    node.Plans?.forEach(visit);
  };
  visit(root);
  // The counters of a node include its children.
  return { sequentiallyScanned, pages: root['Shared Hit Blocks'] + root['Shared Read Blocks'] };
}
