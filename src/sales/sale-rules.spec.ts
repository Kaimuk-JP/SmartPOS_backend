import {
  billPrefix,
  computeSaleTotals,
  couponDiscount,
  couponProblem,
  CouponRule,
  pickBestPromotion,
  pointsDiscount,
  pointsEarned,
  promotionLineDiscount,
  roundMoney,
  totalsMatch,
} from './sale-rules';

describe('sale-rules', () => {
  describe('pointsEarned (100 บาท = 1 แต้ม)', () => {
    it.each([
      [0, 0],
      [99.99, 0],
      [100, 1],
      [199.99, 1],
      [406.61, 4],
      [1000, 10],
    ])('ยอด %p ได้ %p แต้ม', (total, points) => {
      expect(pointsEarned(total)).toBe(points);
    });
  });

  describe('pointsDiscount (1000 แต้ม = 10 บาท)', () => {
    it.each([
      [0, 0],
      [999, 0],
      [1000, 10],
      [1500, 10],
      [3000, 30],
    ])('ใช้ %p แต้ม ลด %p บาท', (points, baht) => {
      expect(pointsDiscount(points)).toBe(baht);
    });
  });

  describe('promotionLineDiscount', () => {
    it('ไม่มีโปรโมชัน ไม่ลด', () => {
      expect(promotionLineDiscount(100, 2, null)).toBe(0);
    });
    it('percentage ลดเป็น % ของราคารวมบรรทัด', () => {
      expect(
        promotionLineDiscount(150, 3, {
          id: 1,
          discountType: 'percentage',
          discountValue: 10,
        }),
      ).toBe(45);
    });
    it('fixed_amount ลดเป็นบาทต่อชิ้น', () => {
      expect(
        promotionLineDiscount(150, 3, {
          id: 1,
          discountType: 'fixed_amount',
          discountValue: 20,
        }),
      ).toBe(60);
    });
    it('ชนิดอื่นถือเป็นบาทต่อชิ้นเหมือนหน้าจอ', () => {
      expect(
        promotionLineDiscount(150, 2, {
          id: 1,
          discountType: 'fixed',
          discountValue: 5,
        }),
      ).toBe(10);
    });
  });

  describe('pickBestPromotion', () => {
    it('ไม่มีโปรโมชัน คืน null', () => {
      expect(pickBestPromotion([])).toBeNull();
    });
    it('เลือก discount_value มากสุด เทียบตัวเลขตรงๆ (20 บาท ชนะ 10%)', () => {
      const best = pickBestPromotion([
        { id: 1, discountType: 'percentage', discountValue: 10 },
        { id: 2, discountType: 'fixed_amount', discountValue: 20 },
      ]);
      expect(best?.id).toBe(2);
    });
    it('ค่าเท่ากัน เลือกตัวที่สร้างทีหลัง', () => {
      const best = pickBestPromotion([
        {
          id: 5,
          discountType: 'percentage',
          discountValue: 10,
          createdAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 3,
          discountType: 'percentage',
          discountValue: 10,
          createdAt: '2026-02-01T00:00:00Z',
        },
      ]);
      expect(best?.id).toBe(3);
    });
  });

  describe('coupon', () => {
    const base: CouponRule = {
      code: 'WELCOME001',
      discountType: 'fixed_amount',
      discountValue: 47,
      minSpend: 100,
      maxUsage: 10,
      currentUsage: 0,
      expiryDate: '2027-01-14T10:02:59Z',
      isActive: true,
    };
    const now = new Date('2026-12-26T00:00:00Z');

    it('ใช้ได้', () => {
      expect(couponProblem(base, 150, now)).toBeNull();
    });
    it('ปิดใช้งาน', () => {
      expect(couponProblem({ ...base, isActive: false }, 150, now)).toBe(
        'inactive',
      );
    });
    it('ใช้ครบแล้ว', () => {
      expect(couponProblem({ ...base, currentUsage: 10 }, 150, now)).toBe(
        'used_up',
      );
    });
    it('ไม่กำหนดจำนวนครั้ง ถือว่าใช้ไม่ได้ (เหมือน CouponsService.validate)', () => {
      expect(couponProblem({ ...base, maxUsage: null }, 150, now)).toBe(
        'used_up',
      );
    });
    it('ไม่ถึงยอดขั้นต่ำ', () => {
      expect(couponProblem(base, 99.99, now)).toBe('min_spend');
    });
    it('หมดอายุ', () => {
      expect(couponProblem(base, 150, new Date('2027-02-01T00:00:00Z'))).toBe(
        'expired',
      );
    });
    it('percentage ไม่เกินยอด', () => {
      expect(
        couponDiscount(200, { discountType: 'percentage', discountValue: 10 }),
      ).toBe(20);
      expect(
        couponDiscount(200, { discountType: 'percentage', discountValue: 150 }),
      ).toBe(200);
    });
    it('fixed ลดตามค่า', () => {
      expect(
        couponDiscount(200, {
          discountType: 'fixed_amount',
          discountValue: 47,
        }),
      ).toBe(47);
    });
  });

  describe('computeSaleTotals', () => {
    it('ไม่มีส่วนลด', () => {
      const t = computeSaleTotals(
        [
          { productId: 2197, price: 161.23, quantity: 2 },
          { productId: 10, price: 84.15, quantity: 1 },
        ],
        0,
      );
      expect(t).toEqual({
        subtotal: 406.61,
        promotionDiscount: 0,
        pointsDiscount: 0,
        couponDiscount: 0,
        discount: 0,
        total: 406.61,
        pointsEarned: 4,
      });
    });

    it('โปรโมชัน + แต้ม (หักครั้งเดียว) + คูปองคิดจากยอดหลังหักแล้ว', () => {
      const t = computeSaleTotals(
        [
          {
            productId: 1,
            price: 100,
            quantity: 3,
            promotion: { id: 1, discountType: 'percentage', discountValue: 10 },
          },
          {
            productId: 2,
            price: 50,
            quantity: 2,
            promotion: {
              id: 2,
              discountType: 'fixed_amount',
              discountValue: 5,
            },
          },
        ],
        2000,
        { discountType: 'percentage', discountValue: 10 },
      );
      // ราคารวม 400, โปร 30 + 10 = 40, แต้ม 20 -> 340, คูปอง 10% = 34 -> 306
      expect(t.subtotal).toBe(400);
      expect(t.promotionDiscount).toBe(40);
      expect(t.pointsDiscount).toBe(20);
      expect(t.couponDiscount).toBe(34);
      expect(t.total).toBe(306);
      expect(t.discount).toBe(94);
      expect(t.pointsEarned).toBe(3);
    });

    it('ส่วนลดเกินยอด ยอดสุทธิเป็น 0', () => {
      const t = computeSaleTotals(
        [{ productId: 1, price: 30, quantity: 1 }],
        0,
        {
          discountType: 'fixed_amount',
          discountValue: 47,
        },
      );
      expect(t.total).toBe(0);
      expect(t.discount).toBe(30);
      expect(t.pointsEarned).toBe(0);
    });

    it('ปัดเศษทศนิยม 2 ตำแหน่งแบบครึ่งขึ้น', () => {
      // 33.35 * 1 * 15% = 5.0025 -> 33.35 - 5.0025 = 28.3475 -> 28.35
      const t = computeSaleTotals(
        [
          {
            productId: 1,
            price: 33.35,
            quantity: 1,
            promotion: { id: 1, discountType: 'percentage', discountValue: 15 },
          },
        ],
        0,
      );
      expect(t.total).toBe(28.35);
    });
  });

  describe('roundMoney', () => {
    it.each([
      [1.005, 1.01],
      [2.675, 2.68],
      [0.1 + 0.2, 0.3],
      [-1.005, -1.01],
      [0, 0],
    ])('%p -> %p', (input, expected) => {
      expect(roundMoney(input)).toBe(expected);
    });
  });

  describe('totalsMatch', () => {
    it('ต่างไม่เกิน 1 สตางค์ ถือว่าตรง', () => {
      expect(totalsMatch(100.01, 100)).toBe(true);
      expect(totalsMatch(99.99, 100)).toBe(true);
      expect(totalsMatch(489.99999999, 490)).toBe(true);
    });
    it('ต่างเกิน 1 สตางค์ ไม่ตรง', () => {
      expect(totalsMatch(100.02, 100)).toBe(false);
      expect(totalsMatch(480, 490)).toBe(false);
    });
  });

  describe('billPrefix', () => {
    const date = new Date(2026, 11, 26); // 26 ธ.ค. 2569
    it('สองคำ ใช้ตัวแรกของสองคำแรก', () => {
      expect(billPrefix('Meow Loan', date)).toBe('ml261269');
    });
    it('คำเดียว ใช้สองตัวแรก', () => {
      expect(billPrefix('SmartPOS', date)).toBe('sm261269');
    });
    it('ไม่มีชื่อร้าน ใช้ ss', () => {
      expect(billPrefix(undefined, date)).toBe('ss261269');
    });
  });
});
