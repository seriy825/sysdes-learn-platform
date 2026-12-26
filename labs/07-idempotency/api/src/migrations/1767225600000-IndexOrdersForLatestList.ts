import { MigrationInterface, QueryRunner } from 'typeorm';

export class IndexOrdersForLatestList1767225600000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX orders_user_id_created_at_id_idx
        ON orders (user_id, created_at DESC, id DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX order_items_order_id_idx ON order_items (order_id)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX order_items_order_id_idx`);
    await queryRunner.query(`DROP INDEX orders_user_id_created_at_id_idx`);
  }
}
