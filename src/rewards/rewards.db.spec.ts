// test กับ PostgreSQL จริง: pos_redeem_reward (local/db/05) และ pos_add_stock (local/db/06)
// รันเฉพาะเมื่อตั้ง TEST_DATABASE_URL เหมือน sales.db.spec.ts ไม่ตั้งก็ข้ามทั้งไฟล์
// ลง migration ให้เอง สร้างข้อมูลของร้าน TEST-... แล้วลบทิ้งตอนจบ ไม่ควรชี้ไปที่ฐานข้อมูลของร้านจริง
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';

const url = process.env.TEST_DATABASE_URL;
const describeDb = url ? describe : describe.skip;

jest.setTimeout(60000);

describeDb('pos_redeem_reward และ pos_add_stock (PostgreSQL)', () => {
  let pool: Pool;
  const shopId = `TEST-RW-${Date.now().toString(36)}`;
  const otherShop = `${shopId}-B`;
  let customerId: number;
  let rewardId: number;
  let otherRewardId: number;
  let productId: number;

  const one = async <T = any>(sql: string, params: unknown[] = []): Promise<T> =>
    (await pool.query(sql, params)).rows[0] as T;

  async function redeem(customer: number, reward: number, shop = shopId) {
    const c = await pool.connect();
    try {
      await c.query('SET ROLE service_role'); // สิทธิ์เดียวกับ backend
      return (await c.query('SELECT * FROM pos_redeem_reward($1, $2, $3)', [customer, reward, shop])).rows[0];
    } finally {
      await c.query('RESET ROLE');
      c.release();
    }
  }

  const state = async () => ({
    points: (await one(`SELECT points FROM customers WHERE id = $1`, [customerId])).points,
    stock: (await one(`SELECT stock FROM rewards WHERE id = $1`, [rewardId])).stock,
    redemptions: Number((await one(`SELECT count(*) FROM reward_redemptions WHERE customer_id = $1`, [customerId])).count),
  });

  beforeAll(async () => {
    pool = new Pool({ connectionString: url });
    for (const f of ['05-reward-redeem.sql', '06-add-stock.sql']) {
      await pool.query(readFileSync(join(__dirname, '../../local/db', f), 'utf8'));
    }
    customerId = (await one(
      `INSERT INTO customers (shop_id, name, phone, points) VALUES ($1, 'ทดสอบ', $2, 250) RETURNING id`,
      [shopId, `09${Date.now() % 1e8}`],
    )).id;
    rewardId = (await one(
      `INSERT INTO rewards (shop_id, name, points_required, stock, active) VALUES ($1, 'แก้ว', 100, 2, true) RETURNING id`,
      [shopId],
    )).id;
    otherRewardId = (await one(
      `INSERT INTO rewards (shop_id, name, points_required, stock, active) VALUES ($1, 'ร้านอื่น', 1, 5, true) RETURNING id`,
      [otherShop],
    )).id;
    productId = (await one(
      `INSERT INTO products (shop_id, name, price, stock) VALUES ($1, 'ทดสอบ', 10, 5) RETURNING id`,
      [shopId],
    )).id;
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM reward_redemptions WHERE customer_id = $1`, [customerId]);
    await pool.query(`DELETE FROM rewards WHERE shop_id IN ($1, $2)`, [shopId, otherShop]);
    await pool.query(`DELETE FROM customers WHERE id = $1`, [customerId]);
    await pool.query(`DELETE FROM stock_transactions WHERE product_id = $1`, [productId]);
    await pool.query(`DELETE FROM products WHERE id = $1`, [productId]);
    await pool.end();
  });

  it('แลกสำเร็จ: ตัดแต้ม ตัดสต็อก และบันทึกประวัติพร้อมกัน', async () => {
    const row = await redeem(customerId, rewardId);
    expect(row.points_spent).toBe(100);
    expect(row.status).toBe('completed');
    expect(await state()).toEqual({ points: 150, stock: 1, redemptions: 1 });
  });

  it('แลกพร้อมกันสองครั้งเมื่อแต้มพอแค่ครั้งเดียว: สำเร็จครั้งเดียว', async () => {
    await pool.query(`UPDATE customers SET points = 100 WHERE id = $1`, [customerId]);
    await pool.query(`UPDATE rewards SET stock = 5 WHERE id = $1`, [rewardId]);
    const results = await Promise.allSettled([redeem(customerId, rewardId), redeem(customerId, rewardId)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await state()).toEqual({ points: 0, stock: 4, redemptions: 2 });
  });

  it('แต้มไม่พอ หรือของรางวัลเป็นของร้านอื่น: ปฏิเสธและไม่มีอะไรเปลี่ยน', async () => {
    const before = await state();
    await expect(redeem(customerId, rewardId)).rejects.toMatchObject({ code: 'SPPTS' });
    await expect(redeem(customerId, otherRewardId)).rejects.toMatchObject({ code: 'SPRWD' });
    expect(await state()).toEqual(before);
  });

  it('เติมสต็อก: บวกจากค่าล่าสุดในฐานข้อมูล ปฏิเสธจำนวนติดลบและสินค้าร้านอื่น', async () => {
    await pool.query(`UPDATE products SET stock = 3 WHERE id = $1`, [productId]); // เหมือนบิลเพิ่งตัดสต็อกไป
    const row = await one(`SELECT * FROM pos_add_stock($1, 10, $2)`, [productId, shopId]);
    expect(row.stock).toBe(13);
    await expect(pool.query(`SELECT pos_add_stock($1, -5, $2)`, [productId, shopId])).rejects.toMatchObject({ code: 'SPINV' });
    await expect(pool.query(`SELECT pos_add_stock($1, 5, $2)`, [productId, otherShop])).rejects.toMatchObject({ code: 'SPPRD' });
    expect((await one(`SELECT stock FROM products WHERE id = $1`, [productId])).stock).toBe(13);
    expect(Number((await one(`SELECT count(*) FROM stock_transactions WHERE product_id = $1`, [productId])).count)).toBe(1);
  });
});
