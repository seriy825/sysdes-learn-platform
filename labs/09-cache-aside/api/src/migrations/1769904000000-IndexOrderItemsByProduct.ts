import { MigrationInterface, QueryRunner } from 'typeorm';

export class IndexOrderItemsByProduct1769904000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX order_items_product_id_order_id_idx ON order_items (product_id, order_id)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX order_items_product_id_order_id_idx`);
  }
}
