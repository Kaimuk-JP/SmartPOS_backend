// test กับ PostgreSQL จริง: ฟังก์ชัน pos_create_sale ใน local/db/04-sales-atomic-create.sql
// รันเฉพาะเมื่อตั้ง TEST_DATABASE_URL (ฐานข้อมูลที่มีตารางของ SmartPOS แล้ว เช่นที่ restore จาก pg_dump ของมือถือ
// หรือชุด docker compose ใน local/) ไม่ตั้งก็ข้ามทั้งไฟล์
//
//   TEST_DATABASE_URL=postgres://user@127.0.0.1:5432/smartpos npm run test:db
//
// test จะลง migration 04 ให้เอง (รันซ้ำได้) สร้างข้อมูลทดสอบของตัวเอง (ร้าน TEST-...) แล้วลบทิ้งตอนจบ
// ข้อมูลเดิมในฐานข้อมูลไม่ถูกแก้ แต่ไม่ควรชี้ไปที่ฐานข้อมูลของร้านจริง
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client, Pool, PoolClient } from 'pg';

const url = process.env.TEST_DATABASE_URL;
const describeDb = url ? describe : describe.skip;

jest.setTimeout(60000);

interface Fixture {
  shopId: string;
  prefix: string;
  productIds: number[];
  prices: Record<number, number>;
  promoProduct: number;
  customerId: number;
  couponCode: string;
  lastCouponCode: string;
}

describeDb('pos_create_sale (PostgreSQL)', () => {
  let pool: Pool;
  let fx: Fixture;
  let useServiceRole = false;
  const tag = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

  async function connect(): Promise<PoolClient> {
    const c = await pool.connect();
    // เรียกด้วยสิทธิ์เดียวกับ backend ผ่าน PostgREST
    if (useServiceRole) await c.query('SET ROLE service_role');
    return c;
  }

  async function createSale(
    c: PoolClient | Client,
    sale: Record<string, unknown>,
  ) {
    const { rows } = await c.query(
      'SELECT public.pos_create_sale($1::jsonb) AS r',
      [JSON.stringify(sale)],
    );
    return rows[0].r as {
      id: number;
      bill_number: string;
      subtotal: number;
      discount: number;
      total: number;
      points_earned: number;
      customer_points: number | null;
    };
  }

  async function scalar<T = unknown>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T> {
    const { rows } = await pool.query(sql, params);
    return Object.values(rows[0])[0] as T;
  }

  async function snapshot() {
    return {
      sales: Number(
        await scalar(`SELECT count(*) FROM sales WHERE bill_number LIKE $1`, [
          `${fx.prefix}%`,
        ]),
      ),
      txns: Number(
        await scalar(
          `SELECT count(*) FROM stock_transactions WHERE product_id = ANY($1::bigint[])`,
          [fx.productIds],
        ),
      ),
      stock: await scalar<number[]>(
        `SELECT array_agg(stock ORDER BY id) FROM products WHERE id = ANY($1::bigint[])`,
        [fx.productIds],
      ),
      customer: (
        await pool.query(
          `SELECT points, total_spent::float8 AS spent FROM customers WHERE id = $1`,
          [fx.customerId],
        )
      ).rows[0],
      coupon: Number(
        await scalar(`SELECT current_usage FROM coupons WHERE code = $1`, [
          fx.couponCode,
        ]),
      ),
    };
  }

  function sale(
    items: Array<[number, number]>,
    extra: Record<string, unknown> = {},
  ) {
    // สินค้าที่ใช้กับ helper นี้ไม่มีโปรโมชัน: ยอด = ราคารวม - ส่วนลดแต้ม (1000 แต้ม = 10 บาท)
    const gross = items.reduce((s, [id, q]) => s + fx.prices[id] * q, 0);
    const points = Number(extra.points_redeemed || 0);
    const total = Math.round((gross - Math.floor(points / 1000) * 10) * 100) / 100;
    return {
      items: items.map(([product_id, quantity]) => ({ product_id, quantity })),
      staff_id: null,
      shop_id: fx.shopId,
      bill_prefix: fx.prefix,
      client_total: total,
      payment_method: 'cash',
      ...extra,
    };
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 12 });
    const migration = readFileSync(
      join(__dirname, '..', '..', 'local', 'db', '04-sales-atomic-create.sql'),
      'utf8',
    );
    await pool.query('SET client_min_messages = warning; ' + migration);
    useServiceRole = Boolean(
      await scalar(
        `SELECT count(*)::int FROM pg_roles WHERE rolname = 'service_role'`,
      ),
    );

    const shopId = `TEST-${tag}`;
    const prices = [161.23, 84.15, 33.35, 100, 49.5];
    const productIds: number[] = [];
    const priceMap: Record<number, number> = {};
    for (const [i, price] of prices.entries()) {
      const { rows } = await pool.query(
        `INSERT INTO products (shop_id, name, price, stock) VALUES ($1, $2, $3, 50) RETURNING id`,
        [shopId, `test-${tag}-${i}`, price],
      );
      productIds.push(Number(rows[0].id));
      priceMap[Number(rows[0].id)] = price;
    }
    const { rows: c } = await pool.query(
      `INSERT INTO customers (shop_id, name, phone, points, total_spent) VALUES ($1, 'ทดสอบ', $2, 5000, 0) RETURNING id`,
      [shopId, `T${tag}`],
    );
    const couponCode = `T${tag}`.toUpperCase();
    const lastCouponCode = `L${tag}`.toUpperCase();
    await pool.query(
      `INSERT INTO coupons (shop_id, code, discount_type, discount_value, min_spend, max_usage, current_usage, expiry_date, is_active)
       VALUES ($1, $2, 'percentage', 10, 100, 100, 0, now() + interval '1 day', true),
              ($1, $3, 'fixed_amount', 20, 0, 1, 0, now() + interval '1 day', true)`,
      [shopId, couponCode, lastCouponCode],
    );
    // โปรโมชันที่ใช้ได้ตอนนี้กับสินค้าตัวที่ 3 (33.35 บาท) สองตัว: 15% กับ 5 บาท -> เลือก 15 (ค่ามากกว่า)
    const { rows: promos } = await pool.query(
      `INSERT INTO promotions (shop_id, name, discount_type, discount_value, start_date, end_date, is_active)
       VALUES ($1, 'p15', 'percentage', 15, now() - interval '1 day', now() + interval '1 day', true),
              ($1, 'p5', 'fixed_amount', 5, now() - interval '1 day', now() + interval '1 day', true),
              ($1, 'expired', 'fixed_amount', 30, now() - interval '3 day', now() - interval '1 day', true)
       RETURNING id`,
      [shopId],
    );
    for (const p of promos) {
      await pool.query(
        `INSERT INTO promotion_products (promotion_id, product_id) VALUES ($1, $2)`,
        [p.id, productIds[2]],
      );
    }

    fx = {
      shopId,
      prefix: `zz${tag}`,
      productIds,
      prices: priceMap,
      promoProduct: productIds[2],
      customerId: Number(c[0].id),
      couponCode,
      lastCouponCode,
    };
  });

  afterAll(async () => {
    if (fx) {
      const ids = `SELECT id FROM sales WHERE bill_number LIKE '${fx.prefix}%'`;
      await pool.query(
        `DELETE FROM stock_transactions WHERE sale_id IN (${ids}) OR product_id = ANY($1::bigint[])`,
        [fx.productIds],
      );
      await pool.query(`DELETE FROM sales WHERE bill_number LIKE $1`, [
        `${fx.prefix}%`,
      ]);
      await pool.query(`DELETE FROM promotions WHERE shop_id = $1`, [
        fx.shopId,
      ]);
      await pool.query(`DELETE FROM coupons WHERE shop_id = $1`, [fx.shopId]);
      await pool.query(`DELETE FROM customers WHERE id = $1`, [fx.customerId]);
      await pool.query(`DELETE FROM products WHERE id = ANY($1::bigint[])`, [
        fx.productIds,
      ]);
    }
    await pool?.end();
  });

  it('บันทึกครบทุกส่วน: หัวบิล รายการ ตัดสต็อก ประวัติสต็อก แต้มลูกค้า', async () => {
    const before = await snapshot();
    const c = await connect();
    try {
      const [a, b] = fx.productIds;
      const r = await createSale(
        c,
        sale(
          [
            [a, 2],
            [b, 1],
          ],
          { customer_id: fx.customerId },
        ),
      );
      expect(r.bill_number).toBe(`${fx.prefix}0001`);
      expect(Number(r.total)).toBe(406.61);
      expect(r.points_earned).toBe(4);

      const items = await pool.query(
        `SELECT product_id, quantity, price::float8, subtotal::float8 FROM sale_items WHERE sale_id = $1 ORDER BY id`,
        [r.id],
      );
      expect(items.rows).toEqual([
        { product_id: String(a), quantity: 2, price: 161.23, subtotal: 322.46 },
        { product_id: String(b), quantity: 1, price: 84.15, subtotal: 84.15 },
      ]);
      const txns = await pool.query(
        `SELECT product_id, qty, type, sale_id FROM stock_transactions WHERE sale_id = $1 ORDER BY id`,
        [r.id],
      );
      expect(txns.rows).toEqual([
        { product_id: String(a), qty: 2, type: 'OUT', sale_id: String(r.id) },
        { product_id: String(b), qty: 1, type: 'OUT', sale_id: String(r.id) },
      ]);

      const after = await snapshot();
      expect(after.stock[0]).toBe(before.stock[0] - 2);
      expect(after.stock[1]).toBe(before.stock[1] - 1);
      expect(after.customer.points).toBe(before.customer.points + 4);
      expect(after.customer.spent).toBeCloseTo(
        before.customer.spent + 406.61,
        2,
      );
    } finally {
      c.release();
    }
  });

  it('ราคาและยอดคิดจากฐานข้อมูล (โปรโมชัน แต้ม คูปอง)', async () => {
    const c = await connect();
    try {
      await c.query('BEGIN');
      const [a, , p] = fx.productIds;
      const items: Array<[number, number]> = [
        [p, 3],
        [a, 1],
      ];
      // 33.35 x 3 = 100.05 ลด 15% = 15.0075, บวก 161.23 -> ราคารวม 261.28
      // หักโปร 15.0075 และแต้ม 10 บาท = 236.2725, คูปอง 10% = 23.62725 -> 212.64525 ปัดเป็น 212.65
      const expected = { subtotal: 261.28, total: 212.65, discount: 48.63, pointsEarned: 2 };
      const r = await createSale(
        c,
        sale(items, {
          customer_id: fx.customerId,
          points_redeemed: 1000,
          coupon_code: fx.couponCode.toLowerCase(),
          client_total: expected.total,
        }),
      );
      expect(Number(r.subtotal)).toBe(expected.subtotal);
      expect(Number(r.total)).toBe(expected.total);
      expect(Number(r.discount)).toBeCloseTo(expected.discount, 2);
      expect(r.points_earned).toBe(expected.pointsEarned);
      const row = await c.query(
        `SELECT coupon_code, points_redeemed FROM sales WHERE id = $1`,
        [r.id],
      );
      expect(row.rows[0]).toEqual({
        coupon_code: fx.couponCode,
        points_redeemed: 1000,
      });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('ฟังก์ชันกฎใน SQL: แต้ม โปรโมชัน คูปอง', async () => {
    for (const [total, points] of [
      [0, 0],
      [99.99, 0],
      [100, 1],
      [406.61, 4],
      [1999.99, 19],
    ]) {
      expect(
        await scalar(`SELECT pos_points_earned($1::numeric)`, [total]),
      ).toBe(points);
    }
    for (const [pts, baht] of [
      [0, 0],
      [999, 0],
      [1000, 10],
      [1500, 10],
      [3000, 30],
    ]) {
      expect(
        Number(await scalar(`SELECT pos_points_discount($1::int)`, [pts])),
      ).toBe(baht);
    }
    for (const [price, qty, type, value, expected] of [
      [33.35, 3, 'percentage', 15, 15.0075],
      [100, 2, 'fixed_amount', 20, 40],
      [50, 1, 'fixed', 5, 5],
    ] as const) {
      const sql = Number(
        await scalar(`SELECT pos_promotion_line_discount($1, $2, $3, $4)`, [
          price,
          qty,
          type,
          value,
        ]),
      );
      expect(sql).toBeCloseTo(expected, 6);
    }
    for (const [amount, type, value, expected] of [
      [200, 'percentage', 10, 20],
      [200, 'percentage', 150, 200],
      [200, 'fixed_amount', 47, 47],
    ] as const) {
      const sql = Number(
        await scalar(`SELECT pos_coupon_discount($1, $2, $3)`, [
          amount,
          type,
          value,
        ]),
      );
      expect(sql).toBeCloseTo(expected, 6);
    }
  });

  it('สองบิลพร้อมกัน ลูกค้าคนเดียว: แต้มและยอดซื้อสะสมถูก ไม่หาย', async () => {
    const before = await snapshot();
    const [a, b, , d, e] = fx.productIds;
    const c1 = await connect();
    const c2 = await connect();
    try {
      // บิลแรกค้าง transaction ไว้ (ล็อกแถวลูกค้า) แล้วยิงบิลที่สองต่างร้านต่างสินค้า ให้ชนกันที่แถวลูกค้าเท่านั้น
      await c1.query('BEGIN');
      const r1 = await createSale(
        c1,
        sale(
          [
            [a, 1],
            [d, 2],
          ],
          { customer_id: fx.customerId, points_redeemed: 1000 },
        ),
      );
      const p2 = createSale(
        c2,
        sale(
          [
            [b, 3],
            [e, 1],
          ],
          {
            customer_id: fx.customerId,
            points_redeemed: 2000,
            bill_prefix: `${fx.prefix}b`,
          },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      await c1.query('COMMIT');
      const r2 = await p2;

      const after = await snapshot();
      expect(after.customer.points).toBe(
        before.customer.points +
          r1.points_earned +
          r2.points_earned -
          1000 -
          2000,
      );
      expect(after.customer.spent).toBeCloseTo(
        before.customer.spent + Number(r1.total) + Number(r2.total),
        2,
      );
    } finally {
      c1.release();
      c2.release();
    }
  });

  it('ยิงพร้อมกัน 10 บิล: เลขบิลไม่ซ้ำ สต็อกและแต้มถูกครบ', async () => {
    const before = await snapshot();
    const [a, b] = fx.productIds;
    const clients = await Promise.all(
      Array.from({ length: 10 }, () => connect()),
    );
    try {
      const results = await Promise.all(
        clients.map((c) =>
          createSale(
            c,
            sale(
              [
                [a, 1],
                [b, 1],
              ],
              { customer_id: fx.customerId },
            ),
          ),
        ),
      );
      const bills = results.map((r) => r.bill_number);
      expect(new Set(bills).size).toBe(10);

      const after = await snapshot();
      expect(after.stock[0]).toBe(before.stock[0] - 10);
      expect(after.stock[1]).toBe(before.stock[1] - 10);
      const earned = results.reduce((s, r) => s + r.points_earned, 0);
      expect(after.customer.points).toBe(before.customer.points + earned);
      expect(after.txns).toBe(before.txns + 20);
    } finally {
      clients.forEach((c) => c.release());
    }
  });

  it('ล้มกลางทาง (แต้มไม่พอ ตรวจหลังเขียนบิล รายการ สต็อกแล้ว): ไม่เหลืออะไรเลย', async () => {
    const before = await snapshot();
    const c = await connect();
    try {
      const [a] = fx.productIds;
      const huge =
        before.customer.points +
        1000 -
        ((before.customer.points + 1000) % 1000);
      // ยอดที่หน้าจอส่งมาถูกต้อง ผ่านการเทียบยอด เขียนบิลไปแล้ว แล้วไปล้มที่ขั้นแต้มลูกค้า (ขั้นสุดท้าย)
      await expect(
        createSale(
          c,
          sale([[a, 1]], { customer_id: fx.customerId, points_redeemed: huge }),
        ),
      ).rejects.toMatchObject({ code: 'SPPTS' });
    } finally {
      c.release();
    }
    expect(await snapshot()).toEqual(before);
  });

  it('ล้มกลางทาง (สินค้าไม่มีในระบบ): ไม่เหลืออะไรเลย', async () => {
    const before = await snapshot();
    const c = await connect();
    try {
      await expect(
        createSale(c, {
          ...sale([[fx.productIds[0], 1]], { customer_id: fx.customerId }),
          items: [
            { product_id: fx.productIds[0], quantity: 1 },
            { product_id: -1, quantity: 1 },
          ],
        }),
      ).rejects.toMatchObject({ code: 'SPPRD' });
    } finally {
      c.release();
    }
    expect(await snapshot()).toEqual(before);
  });

  it('สินค้าหรือลูกค้าของร้านอื่น: ปฏิเสธ ไม่แตะสต็อกและแต้มของร้านนั้น', async () => {
    const other = `OTHER-${tag}`;
    const { rows: p } = await pool.query(
      `INSERT INTO products (shop_id, name, price, stock) VALUES ($1, $2, 10, 50) RETURNING id`,
      [other, `other-${tag}`],
    );
    const { rows: cu } = await pool.query(
      `INSERT INTO customers (shop_id, name, phone, points, total_spent) VALUES ($1, 'อีกร้าน', $2, 5000, 0) RETURNING id`,
      [other, `O${tag}`],
    );
    const otherProduct = Number(p[0].id);
    const otherCustomer = Number(cu[0].id);
    const before = await snapshot();
    const c = await connect();
    try {
      await expect(
        createSale(c, {
          ...sale([[fx.productIds[0], 1]]),
          items: [{ product_id: otherProduct, quantity: 1 }],
          client_total: 10,
        }),
      ).rejects.toMatchObject({ code: 'SPPRD' });
      await expect(
        createSale(
          c,
          sale([[fx.productIds[0], 1]], {
            customer_id: otherCustomer,
            points_redeemed: 1000,
          }),
        ),
      ).rejects.toMatchObject({ code: 'SPCUS' });
      await expect(
        createSale(c, { ...sale([[fx.productIds[0], 1]]), shop_id: null }),
      ).rejects.toMatchObject({ code: 'SPINV' });
      expect(
        Number(await scalar(`SELECT stock FROM products WHERE id = $1`, [otherProduct])),
      ).toBe(50);
      expect(
        Number(await scalar(`SELECT points FROM customers WHERE id = $1`, [otherCustomer])),
      ).toBe(5000);
    } finally {
      c.release();
      await pool.query(`DELETE FROM customers WHERE id = $1`, [otherCustomer]);
      await pool.query(`DELETE FROM products WHERE id = $1`, [otherProduct]);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('บิลที่ไม่ใช่ completed: ปฏิเสธ ไม่ตัดสต็อก ไม่ให้แต้ม', async () => {
    const before = await snapshot();
    const c = await connect();
    try {
      await expect(
        createSale(
          c,
          sale([[fx.productIds[0], 1]], {
            customer_id: fx.customerId,
            status: 'cancelled',
          }),
        ),
      ).rejects.toMatchObject({ code: 'SPINV' });
    } finally {
      c.release();
    }
    expect(await snapshot()).toEqual(before);
  });

  it('ยอดหน้าจอไม่ตรงกับราคาในระบบ: ปฏิเสธพร้อมยอดที่ถูก ไม่บันทึก', async () => {
    const before = await snapshot();
    const c = await connect();
    try {
      const [a] = fx.productIds;
      const err = await createSale(
        c,
        sale([[a, 1]], { client_total: 150 }),
      ).catch((e) => e);
      expect(err.code).toBe('SPMIS');
      expect(JSON.parse(err.detail)).toMatchObject({
        total: 161.23,
        client_total: 150,
      });
    } finally {
      c.release();
    }
    expect(await snapshot()).toEqual(before);
  });

  it('คูปองใบสุดท้าย สองบิลพร้อมกัน: ได้บิลเดียว อีกบิลถูกปฏิเสธ', async () => {
    const [a] = fx.productIds;
    const [c1, c2] = await Promise.all([connect(), connect()]);
    try {
      const make = (prefix: string) => {
        const s = sale([[a, 1]], {
          coupon_code: fx.lastCouponCode,
          bill_prefix: prefix,
        });
        return {
          ...s,
          client_total: Math.round((Number(s.client_total) - 20) * 100) / 100,
        };
      };
      const results = await Promise.allSettled([
        createSale(c1, make(`${fx.prefix}c`)),
        createSale(c2, make(`${fx.prefix}d`)),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find(
        (r) => r.status === 'rejected',
      ) as PromiseRejectedResult;
      expect(rejected.reason.code).toBe('SPCPN');
      expect(
        Number(
          await scalar(`SELECT current_usage FROM coupons WHERE code = $1`, [
            fx.lastCouponCode,
          ]),
        ),
      ).toBe(1);
    } finally {
      c1.release();
      c2.release();
    }
  });
});
