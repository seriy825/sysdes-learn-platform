import { MigrationInterface, QueryRunner } from 'typeorm';

export class IndexProductsForFeed1769904000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX products_created_at_id_idx ON products (created_at DESC, id DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX products_created_at_id_idx`);
  }
}
