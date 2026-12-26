// กฎของร้านสำหรับคิดยอดบิล เป็นฟังก์ชันล้วน (ไม่แตะฐานข้อมูล) มี unit test ใน sale-rules.spec.ts
//
// ตอนบันทึกบิลจริง ฐานข้อมูลคิดยอดเองในฟังก์ชัน pos_create_sale (local/db/04-sales-atomic-create.sql)
// ฟังก์ชัน SQL ชื่อ pos_* ในไฟล์นั้นต้องให้ผลเหมือนฟังก์ชันในไฟล์นี้ทุกตัว
// ถ้าแก้กฎ ต้องแก้ทั้งสองที่ แล้วรัน test ฐานข้อมูล (sales.db.spec.ts) ซึ่งเทียบผลสองฝั่งให้
//
// กฎทั้งหมดยกมาจากหน้าจอขาย (SmartPOS_frontend: app/sale/page.tsx, components/sale/PaymentModal.tsx)
// และ CouponsService.validate ไม่ได้ตั้งกฎใหม่

/** ทุก 100 บาทของยอดสุทธิ ได้ 1 แต้ม (ปัดเศษทิ้ง) */
export const BAHT_PER_POINT = 100;
/** แลกแต้มทีละ 1000 แต้ม ได้ส่วนลด 10 บาท */
export const POINTS_PER_REDEEM_STEP = 1000;
export const BAHT_PER_REDEEM_STEP = 10;
/** ยอดที่หน้าจอส่งมาต่างจากที่ระบบคิดได้ไม่เกินเท่านี้ (เผื่อเศษทศนิยมของ JavaScript) */
export const TOTAL_TOLERANCE = 0.01;

// 'percentage' หรือ 'fixed_amount' (ค่าอื่นถือเป็นบาทต่อชิ้นเหมือนหน้าจอ)
export type DiscountType = string;

export interface PromotionRule {
  id: number;
  discountType: DiscountType;
  discountValue: number;
  createdAt?: string | Date;
}

export interface CouponRule {
  code: string;
  discountType: DiscountType;
  discountValue: number;
  minSpend: number | null;
  maxUsage: number | null;
  currentUsage: number | null;
  expiryDate: string | Date | null;
  isActive: boolean | null;
}

export interface PricedLine {
  productId: number;
  price: number;
  quantity: number;
  promotion?: PromotionRule | null;
}

export interface SaleTotals {
  subtotal: number;
  promotionDiscount: number;
  pointsDiscount: number;
  couponDiscount: number;
  /** ส่วนลดรวมที่บันทึกในบิล = subtotal - total */
  discount: number;
  total: number;
  pointsEarned: number;
}

export function roundMoney(value: number): number {
  // ปัดครึ่งขึ้นที่ทศนิยม 2 ตำแหน่ง แบบเดียวกับ round(numeric, 2) ของ PostgreSQL
  // ใช้การเลื่อนจุดผ่านสตริง (1.005 -> "1.005e2") เพื่อไม่ให้เศษของเลขทศนิยมฐานสองปัดผิดทาง
  const abs = Math.abs(value);
  if (abs < 1e-6) return 0;
  const rounded = Number(Math.round(Number(`${abs}e2`)) + 'e-2');
  return value < 0 ? -rounded : rounded;
}

/** แต้มที่ได้จากยอดสุทธิของบิล: 100 บาท = 1 แต้ม */
export function pointsEarned(total: number): number {
  return Math.floor(total / BAHT_PER_POINT);
}

/** ส่วนลดจากการแลกแต้ม: ทุก 1000 แต้ม ลด 10 บาท เศษที่ไม่ถึง 1000 ไม่ได้ส่วนลด */
export function pointsDiscount(pointsRedeemed: number): number {
  return (
    Math.floor(pointsRedeemed / POINTS_PER_REDEEM_STEP) * BAHT_PER_REDEEM_STEP
  );
}

/**
 * ส่วนลดโปรโมชันของสินค้าหนึ่งบรรทัด
 * percentage: ลดเป็นเปอร์เซ็นต์ของราคารวมบรรทัด
 * แบบอื่น (fixed_amount): ลดเป็นบาทต่อชิ้น
 */
export function promotionLineDiscount(
  price: number,
  quantity: number,
  promotion?: PromotionRule | null,
): number {
  if (!promotion) return 0;
  const value = promotion.discountValue || 0;
  if (promotion.discountType === 'percentage') {
    return (price * quantity * value) / 100;
  }
  return value * quantity;
}

/**
 * ถ้าสินค้าอยู่ในหลายโปรโมชัน หน้าจอเลือกตัวที่ discount_value มากที่สุด
 * (เทียบตัวเลขตรงๆ ไม่สนว่าเป็นเปอร์เซ็นต์หรือบาท) ถ้าเท่ากันเลือกตัวที่สร้างทีหลัง แล้วตาม id มากกว่า
 */
export function pickBestPromotion(
  promotions: PromotionRule[],
): PromotionRule | null {
  if (!promotions.length) return null;
  const time = (p: PromotionRule) =>
    p.createdAt ? new Date(p.createdAt).getTime() : 0;
  return [...promotions].sort(
    (a, b) =>
      (b.discountValue || 0) - (a.discountValue || 0) ||
      time(b) - time(a) ||
      b.id - a.id,
  )[0];
}

/** ส่วนลดคูปอง คิดจากยอดหลังหักโปรโมชันและแต้มแล้ว (ยอดที่หน้าจอส่งไปตรวจคูปอง) */
export function couponDiscount(
  amount: number,
  coupon: Pick<CouponRule, 'discountType' | 'discountValue'>,
): number {
  const value = coupon.discountValue || 0;
  if (coupon.discountType === 'percentage') {
    return Math.min((amount * value) / 100, amount);
  }
  return value;
}

export type CouponProblem = 'inactive' | 'used_up' | 'min_spend' | 'expired';

/** เงื่อนไขเดียวกับ CouponsService.validate คืน null ถ้าใช้ได้ */
export function couponProblem(
  coupon: CouponRule,
  amount: number,
  now: Date,
): CouponProblem | null {
  if (!coupon.isActive) return 'inactive';
  if ((coupon.currentUsage || 0) >= (coupon.maxUsage || 0)) return 'used_up';
  if (amount < (coupon.minSpend || 0)) return 'min_spend';
  if (coupon.expiryDate && now > new Date(coupon.expiryDate)) return 'expired';
  return null;
}

/**
 * คิดยอดบิลทั้งก้อน
 * ยอดก่อนคูปอง = max(0, ราคารวม - โปรโมชัน - ส่วนลดแต้ม)
 * ยอดสุทธิ = max(0, ยอดก่อนคูปอง - คูปอง) ปัดทศนิยม 2 ตำแหน่ง
 */
export function computeSaleTotals(
  lines: PricedLine[],
  pointsRedeemed: number,
  coupon?: Pick<CouponRule, 'discountType' | 'discountValue'> | null,
): SaleTotals {
  const subtotal = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
  const promotionDiscount = lines.reduce(
    (sum, l) => sum + promotionLineDiscount(l.price, l.quantity, l.promotion),
    0,
  );
  const pDiscount = pointsDiscount(pointsRedeemed);
  const beforeCoupon = Math.max(0, subtotal - promotionDiscount - pDiscount);
  const cDiscount = coupon ? couponDiscount(beforeCoupon, coupon) : 0;
  const total = roundMoney(Math.max(0, beforeCoupon - cDiscount));
  const roundedSubtotal = roundMoney(subtotal);
  return {
    subtotal: roundedSubtotal,
    promotionDiscount: roundMoney(promotionDiscount),
    pointsDiscount: pDiscount,
    couponDiscount: roundMoney(cDiscount),
    discount: roundMoney(roundedSubtotal - total),
    total,
    pointsEarned: pointsEarned(total),
  };
}

/** ยอดที่หน้าจอส่งมาตรงกับที่ระบบคิดหรือไม่ */
export function totalsMatch(clientTotal: number, serverTotal: number): boolean {
  return Math.abs(clientTotal - serverTotal) <= TOTAL_TOLERANCE + 1e-9;
}

/**
 * ส่วนหน้าของเลขบิล: อักษรย่อร้าน + วันเดือนปี พ.ศ. 2 หลัก เช่น "Meow Loan" วันที่ 26/12/2569 -> "ml261269"
 * เลขลำดับ 4 หลักต่อท้ายให้ฐานข้อมูลออกเอง (ใน transaction เดียวกับการบันทึกบิล)
 */
export function billPrefix(shopName: string | undefined, date: Date): string {
  const day = date.getDate().toString().padStart(2, '0');
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const yearBE = (date.getFullYear() + 543).toString().slice(-2);

  let prefix = 'ss';
  if (shopName) {
    const parts = shopName.trim().split(/\s+/);
    if (parts.length >= 2) {
      prefix = (parts[0][0] + parts[1][0]).toLowerCase();
    } else {
      prefix = shopName.substring(0, 2).toLowerCase();
    }
  }
  return `${prefix}${day}${month}${yearBE}`;
}
