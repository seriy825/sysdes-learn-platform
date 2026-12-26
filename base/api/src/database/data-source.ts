import 'reflect-metadata';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { loadConfig } from '../config/config.js';
import { dataSourceOptions } from './data-source-options.js';

export default new DataSource({
  ...dataSourceOptions(loadConfig()),
  migrations: [join(import.meta.dirname, '..', 'migrations', '*.js')],
  // One transaction per migration, so that a single migration can opt out of it.
  migrationsTransactionMode: 'each',
});
