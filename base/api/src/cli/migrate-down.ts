import { run } from './run.js';

// With a name given, only that migration may be reverted.
const expected = process.argv[2];

await run(async (dataSource) => {
  const applied = await dataSource.query<{ name: string }[]>(
    'SELECT name FROM migrations ORDER BY id DESC',
  );
  const last = applied[0]?.name;
  if (!last || applied.length === 1) {
    throw new Error('Откатывать нечего: применена только начальная схема.');
  }
  if (expected && last !== expected) {
    throw new Error(`Последней применена другая миграция: ${last}. Сначала откатите её.`);
  }
  const migration = dataSource.migrations.find(({ name, constructor }) =>
    [name, constructor.name].includes(last),
  );
  if (!migration) {
    throw new Error(`Миграция ${last} применена, но её файла нет. Верните файл и повторите.`);
  }

  // The TypeORM command ignores the `transaction` flag of the migration when it reverts.
  await dataSource.undoLastMigration({
    transaction: migration.transaction === false ? 'none' : 'each',
  });
  console.log(`Откачена миграция ${last}.`);
});
