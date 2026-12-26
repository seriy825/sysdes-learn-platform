import { run } from './run.js';

// With a name given, only that migration may be reverted.
const expected = process.argv[2];

await run(async (dataSource) => {
  const applied = await dataSource.query<{ name: string }[]>(
    'SELECT name FROM migrations ORDER BY id DESC',
  );
  const last = applied[0]?.name;
  if (!last || applied.length === 1) {
    throw new Error('Nothing to revert: only the initial schema is applied.');
  }
  if (expected && last !== expected) {
    throw new Error(`The last applied migration is a different one: ${last}. Revert it first.`);
  }
  const migration = dataSource.migrations.find(({ name, constructor }) =>
    [name, constructor.name].includes(last),
  );
  if (!migration) {
    throw new Error(
      `Migration ${last} is applied, but its file is missing. Restore the file and try again.`,
    );
  }

  // The TypeORM command ignores the `transaction` flag of the migration when it reverts.
  await dataSource.undoLastMigration({
    transaction: migration.transaction === false ? 'none' : 'each',
  });
  console.log(`Reverted migration ${last}.`);
});
