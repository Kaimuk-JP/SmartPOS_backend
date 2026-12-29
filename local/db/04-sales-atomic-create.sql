-- บันทึกบิลขายทั้งก้อนใน transaction เดียว (เรียกจาก backend: SalesService.create -> rpc('pos_create_sale'))
--
-- ปัญหาเดิม: backend เขียนหัวบิล รายการ สต็อก ประวัติสต็อก แต้มลูกค้า และคูปอง แยกกันทีละคำสั่ง
--   - ล้มกลางทางแล้วเหลือบิลครึ่งเดียว
--   - แต้ม/สต็อก/คูปองใช้วิธีอ่านค่าเดิมแล้วเขียนกลับ สองบิลพร้อมกันแล้วค่าหาย
--   - ยอดเงินรับจากหน้าจอแล้วบันทึกตรงๆ
--   - stock_transactions ไม่มีคอลัมน์ sale_id และ customers ไม่มี updated_at
--     ทำให้ประวัติสต็อกและแต้มลูกค้าไม่ถูกบันทึกเลย (error ถูกกลืน)
--
-- ไฟล์นี้รันซ้ำได้ (IF NOT EXISTS / CREATE OR REPLACE) ไม่ลบหรือแก้ข้อมูลเดิม
-- ยอดที่คิดได้ต้องตรงกับหน้าจอขาย (SmartPOS_frontend: app/sale/page.tsx, components/sale/PaymentModal.tsx)
-- test ฐานข้อมูล (src/sales/sales.db.spec.ts) ตรวจตัวเลขของกฎแต่ละข้อ

-- 1) ประวัติสต็อกผูกกับบิล (backend เดิมพยายามเขียนคอลัมน์นี้อยู่แล้วแต่ไม่มีในตาราง)
ALTER TABLE public.stock_transactions
    ADD COLUMN IF NOT EXISTS sale_id BIGINT REFERENCES public.sales(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS stock_transactions_sale_id_idx ON public.stock_transactions (sale_id);

-- 2) กฎของร้าน

-- 100 บาท = 1 แต้ม ปัดเศษทิ้ง
CREATE OR REPLACE FUNCTION public.pos_points_earned(p_total NUMERIC)
RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$
    SELECT floor(p_total / 100)::INTEGER
$$;

-- ทุก 1000 แต้ม ลด 10 บาท
CREATE OR REPLACE FUNCTION public.pos_points_discount(p_points INTEGER)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT (floor(p_points / 1000.0) * 10)::NUMERIC
$$;

-- ส่วนลดโปรโมชันต่อบรรทัด: percentage = % ของราคารวมบรรทัด, แบบอื่น = บาทต่อชิ้น
CREATE OR REPLACE FUNCTION public.pos_promotion_line_discount(
    p_price NUMERIC, p_qty INTEGER, p_type TEXT, p_value NUMERIC)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE
        WHEN p_type IS NULL THEN 0
        WHEN p_type = 'percentage' THEN p_price * p_qty * coalesce(p_value, 0) / 100
        ELSE coalesce(p_value, 0) * p_qty
    END
$$;

-- ส่วนลดคูปอง คิดจากยอดหลังหักโปรโมชันและแต้ม: percentage ไม่เกินยอด, แบบอื่น = บาทตามค่า
CREATE OR REPLACE FUNCTION public.pos_coupon_discount(p_amount NUMERIC, p_type TEXT, p_value NUMERIC)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE
        WHEN p_type = 'percentage' THEN least(p_amount * coalesce(p_value, 0) / 100, p_amount)
        ELSE coalesce(p_value, 0)
    END
$$;

-- 3) บันทึกบิล
--
-- p_sale (jsonb):
--   items            [{product_id, quantity, product_name?}]  ราคาใช้ของ products ในฐานข้อมูลเท่านั้น
--   customer_id      ลูกค้า (ไม่บังคับ)
--   staff_id         พนักงาน
--   shop_id          ร้านของพนักงาน (บังคับ) สินค้า ลูกค้า โปรโมชัน คูปอง ต้องเป็นของร้านนี้
--   bill_prefix      ส่วนหน้าเลขบิล (อักษรย่อร้าน + วันที่) เลขลำดับ 4 หลักออกที่นี่
--   points_redeemed  แต้มที่ลูกค้าใช้
--   coupon_code      รหัสคูปอง (ไม่บังคับ)
--   client_total     ยอดสุทธิที่หน้าจอเก็บเงิน ต้องตรงกับที่คิดได้ (คลาดได้ไม่เกิน 0.01)
--   payment_method, amount_received, status
--
-- ผิดพลาดแล้วยกเลิกทั้งบิล ส่ง SQLSTATE ของตัวเองให้ backend แปลงเป็น HTTP:
--   SPINV ข้อมูลไม่ถูกต้อง     SPPRD ไม่พบสินค้า          SPCUS ไม่พบลูกค้า
--   SPPTS แต้มไม่พอ             SPCPN คูปองใช้ไม่ได้       SPMIS ยอดไม่ตรงกับราคาในระบบ (DETAIL เป็น json ยอดที่ถูก)
--
-- ลำดับการล็อก (กัน deadlock): เลขบิล -> สินค้า (เรียงตาม id) -> คูปอง -> ลูกค้า
CREATE OR REPLACE FUNCTION public.pos_create_sale(p_sale JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_items           JSONB   := p_sale -> 'items';
    v_customer_id     BIGINT  := nullif(p_sale ->> 'customer_id', '')::BIGINT;
    v_staff_id        BIGINT  := nullif(p_sale ->> 'staff_id', '')::BIGINT;
    v_shop_id         TEXT    := nullif(p_sale ->> 'shop_id', '');
    v_bill_prefix     TEXT    := coalesce(nullif(p_sale ->> 'bill_prefix', ''), 'ss');
    v_coupon_code     TEXT    := upper(nullif(btrim(p_sale ->> 'coupon_code'), ''));
    v_payment_method  TEXT    := coalesce(nullif(p_sale ->> 'payment_method', ''), 'cash');
    v_status          TEXT    := coalesce(nullif(p_sale ->> 'status', ''), 'completed');
    v_points_raw      NUMERIC := coalesce(nullif(p_sale ->> 'points_redeemed', '')::NUMERIC, 0);
    v_client_total    NUMERIC := nullif(p_sale ->> 'client_total', '')::NUMERIC;
    v_amount_received NUMERIC := nullif(p_sale ->> 'amount_received', '')::NUMERIC;

    v_points_redeemed INTEGER;
    v_missing_product BIGINT;
    v_bad_qty         INTEGER;
    v_subtotal        NUMERIC;
    v_promo_discount  NUMERIC;
    v_points_discount NUMERIC;
    v_before_coupon   NUMERIC;
    v_coupon          public.coupons%ROWTYPE;
    v_coupon_discount NUMERIC := 0;
    v_total           NUMERIC;
    v_points_earned   INTEGER;
    v_last_bill       TEXT;
    v_seq             INTEGER;
    v_bill_number     TEXT;
    v_sale_id         BIGINT;
    v_new_points      INTEGER;
BEGIN
    -- ตรวจข้อมูลที่ส่งมา
    IF v_items IS NULL OR jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'บิลต้องมีสินค้าอย่างน้อย 1 รายการ' USING ERRCODE = 'SPINV';
    END IF;

    SELECT count(*) INTO v_bad_qty
    FROM jsonb_to_recordset(v_items) AS i(product_id BIGINT, quantity NUMERIC)
    WHERE i.product_id IS NULL OR i.quantity IS NULL OR i.quantity <= 0 OR i.quantity <> trunc(i.quantity);
    IF v_bad_qty > 0 THEN
        RAISE EXCEPTION 'จำนวนสินค้าต้องเป็นจำนวนเต็มมากกว่า 0' USING ERRCODE = 'SPINV';
    END IF;

    IF v_points_raw < 0 OR v_points_raw <> trunc(v_points_raw) THEN
        RAISE EXCEPTION 'แต้มที่ใช้ต้องเป็นจำนวนเต็มไม่ติดลบ' USING ERRCODE = 'SPINV';
    END IF;
    v_points_redeemed := v_points_raw::INTEGER;

    IF v_points_redeemed > 0 AND v_customer_id IS NULL THEN
        RAISE EXCEPTION 'ต้องเลือกสมาชิกก่อนใช้แต้ม' USING ERRCODE = 'SPINV';
    END IF;

    -- บิลที่ไม่ใช่ completed ไม่ถูกนับในรายงาน จึงห้ามตัดสต็อก ให้แต้ม หรือนับคูปอง
    IF v_status <> 'completed' THEN
        RAISE EXCEPTION 'บันทึกได้เฉพาะบิลที่ขายเสร็จ (completed)' USING ERRCODE = 'SPINV';
    END IF;

    IF v_client_total IS NULL THEN
        RAISE EXCEPTION 'ไม่มียอดสุทธิจากหน้าจอ' USING ERRCODE = 'SPINV';
    END IF;

    -- สินค้า ลูกค้า โปรโมชัน และคูปอง ต้องเป็นของร้านนี้เท่านั้น ไม่งั้นพนักงานร้านหนึ่งตัดสต็อกหรือแต้มของอีกร้านได้
    IF v_shop_id IS NULL THEN
        RAISE EXCEPTION 'ไม่รู้ว่าบิลนี้เป็นของร้านไหน' USING ERRCODE = 'SPINV';
    END IF;

    -- เลขบิล: ล็อกตามส่วนหน้า (ร้าน+วัน) ให้สองบิลพร้อมกันไม่ได้เลขซ้ำ ปล่อยล็อกเมื่อ commit/rollback
    PERFORM pg_advisory_xact_lock(hashtext('pos_create_sale:' || v_bill_prefix));

    -- ล็อกแถวสินค้าตามลำดับ id ราคาจะไม่เปลี่ยนจนกว่าบิลนี้เสร็จ
    PERFORM 1 FROM public.products p
    WHERE p.id IN (SELECT (e ->> 'product_id')::BIGINT FROM jsonb_array_elements(v_items) e)
      AND p.shop_id = v_shop_id
    ORDER BY p.id
    FOR UPDATE;

    SELECT i.product_id INTO v_missing_product
    FROM jsonb_to_recordset(v_items) AS i(product_id BIGINT)
    LEFT JOIN public.products p ON p.id = i.product_id AND p.shop_id = v_shop_id
    WHERE p.id IS NULL
    LIMIT 1;
    IF v_missing_product IS NOT NULL THEN
        RAISE EXCEPTION 'ไม่พบสินค้า id %', v_missing_product USING ERRCODE = 'SPPRD';
    END IF;

    -- คิดยอดจากราคาในฐานข้อมูล + โปรโมชันที่ใช้ได้ตอนนี้ของร้าน
    SELECT coalesce(sum(p.price * i.quantity::INTEGER), 0),
           coalesce(sum(public.pos_promotion_line_discount(p.price, i.quantity::INTEGER,
                                                           promo.discount_type, promo.discount_value)), 0)
      INTO v_subtotal, v_promo_discount
    FROM jsonb_to_recordset(v_items) AS i(product_id BIGINT, quantity NUMERIC)
    JOIN public.products p ON p.id = i.product_id
    LEFT JOIN LATERAL (
        SELECT pr.discount_type, pr.discount_value
        FROM public.promotion_products pp
        JOIN public.promotions pr ON pr.id = pp.promotion_id
        WHERE pp.product_id = i.product_id
          AND pr.is_active
          AND pr.start_date <= now()
          AND pr.end_date >= now()
          AND pr.shop_id = v_shop_id
        ORDER BY pr.discount_value DESC, pr.created_at DESC, pr.id DESC
        LIMIT 1
    ) promo ON TRUE;

    v_points_discount := public.pos_points_discount(v_points_redeemed);
    v_before_coupon := greatest(0, v_subtotal - v_promo_discount - v_points_discount);

    -- คูปอง: ตรวจเงื่อนไขแบบเดียวกับ CouponsService.validate บนแถวที่ล็อกไว้
    IF v_coupon_code IS NOT NULL THEN
        SELECT * INTO v_coupon
        FROM public.coupons c
        WHERE c.code = v_coupon_code
          AND c.shop_id = v_shop_id
        LIMIT 1
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'ไม่พบคูปอง %', v_coupon_code USING ERRCODE = 'SPCPN';
        END IF;
        IF NOT coalesce(v_coupon.is_active, FALSE) THEN
            RAISE EXCEPTION 'คูปองถูกปิดใช้งาน' USING ERRCODE = 'SPCPN';
        END IF;
        IF coalesce(v_coupon.current_usage, 0) >= coalesce(v_coupon.max_usage, 0) THEN
            RAISE EXCEPTION 'คูปองถูกใช้ครบแล้ว' USING ERRCODE = 'SPCPN';
        END IF;
        IF v_before_coupon < coalesce(v_coupon.min_spend, 0) THEN
            RAISE EXCEPTION 'ต้องซื้อขั้นต่ำ % บาท', v_coupon.min_spend USING ERRCODE = 'SPCPN';
        END IF;
        IF v_coupon.expiry_date IS NOT NULL AND now() > v_coupon.expiry_date THEN
            RAISE EXCEPTION 'คูปองหมดอายุ' USING ERRCODE = 'SPCPN';
        END IF;

        v_coupon_discount := public.pos_coupon_discount(v_before_coupon, v_coupon.discount_type, v_coupon.discount_value);
    END IF;

    v_total := round(greatest(0, v_before_coupon - v_coupon_discount), 2);
    v_subtotal := round(v_subtotal, 2);
    v_points_earned := public.pos_points_earned(v_total);

    IF abs(v_client_total - v_total) > 0.01 THEN
        RAISE EXCEPTION 'ยอดเงินไม่ตรงกับราคาในระบบ (หน้าจอ % บาท, ระบบคิดได้ % บาท)', v_client_total, v_total
            USING ERRCODE = 'SPMIS',
                  DETAIL = jsonb_build_object(
                      'client_total', v_client_total,
                      'subtotal', v_subtotal,
                      'promotion_discount', round(v_promo_discount, 2),
                      'points_discount', v_points_discount,
                      'coupon_discount', round(v_coupon_discount, 2),
                      'total', v_total
                  )::TEXT;
    END IF;

    -- เลขบิลถัดไปของวันนี้: นับเฉพาะเลขบิลที่เป็น ส่วนหน้า + ตัวเลข 4 หลักพอดี
    -- (ของเดิมใช้ LIKE 'ส่วนหน้า%' ซึ่งไปจับเลขบิลแบบ ...ERR123 หรือส่วนหน้าที่ยาวกว่า แล้วออกเลขซ้ำได้)
    SELECT s.bill_number INTO v_last_bill
    FROM public.sales s
    WHERE left(s.bill_number, length(v_bill_prefix)) = v_bill_prefix
      AND length(s.bill_number) = length(v_bill_prefix) + 4
      AND right(s.bill_number, 4) ~ '^[0-9]{4}$'
      AND s.created_at >= now() - interval '2 days'   -- ส่วนหน้ามีวันที่อยู่แล้ว ช่วงนี้ให้ใช้ index created_at แทนการอ่านทั้งตาราง
    ORDER BY s.bill_number DESC
    LIMIT 1;

    v_seq := coalesce(right(v_last_bill, 4)::INTEGER, 0) + 1;
    v_bill_number := v_bill_prefix || lpad(v_seq::TEXT, 4, '0');

    IF v_amount_received IS NULL OR v_amount_received = 0 THEN
        v_amount_received := v_total;
    END IF;

    -- หัวบิล
    INSERT INTO public.sales (
        bill_number, customer_id, staff_id, subtotal, discount, total,
        amount_received, change_amount, payment_method, coupon_code, points_redeemed, status)
    VALUES (
        v_bill_number, v_customer_id, v_staff_id, v_subtotal, v_subtotal - v_total, v_total,
        v_amount_received, v_amount_received - v_total, v_payment_method,
        CASE WHEN v_coupon_code IS NULL THEN NULL ELSE v_coupon.code END,
        v_points_redeemed, v_status)
    RETURNING id INTO v_sale_id;

    -- รายการสินค้า (ตามลำดับที่หน้าจอส่งมา)
    INSERT INTO public.sale_items (sale_id, product_id, product_name, price, quantity, subtotal)
    SELECT v_sale_id, p.id, coalesce(p.name, e.item ->> 'product_name'), p.price,
           (e.item ->> 'quantity')::INTEGER, p.price * (e.item ->> 'quantity')::INTEGER
    FROM jsonb_array_elements(v_items) WITH ORDINALITY AS e(item, ord)
    JOIN public.products p ON p.id = (e.item ->> 'product_id')::BIGINT
    ORDER BY e.ord;

    -- ตัดสต็อกแบบอะตอมมิก (แถวล็อกไว้แล้ว) ยอมให้ติดลบเหมือนเดิม
    UPDATE public.products p
    SET stock = coalesce(p.stock, 0) - q.qty,
        updated_at = now()
    FROM (
        SELECT i.product_id, sum(i.quantity)::INTEGER AS qty
        FROM jsonb_to_recordset(v_items) AS i(product_id BIGINT, quantity NUMERIC)
        GROUP BY i.product_id
    ) q
    WHERE p.id = q.product_id;

    INSERT INTO public.stock_transactions (product_id, qty, type, reason, sale_id)
    SELECT (e.item ->> 'product_id')::BIGINT, (e.item ->> 'quantity')::INTEGER, 'OUT', 'Sale #' || v_bill_number, v_sale_id
    FROM jsonb_array_elements(v_items) WITH ORDINALITY AS e(item, ord)
    ORDER BY e.ord;

    -- นับการใช้คูปอง
    IF v_coupon_code IS NOT NULL THEN
        UPDATE public.coupons
        SET current_usage = coalesce(current_usage, 0) + 1
        WHERE id = v_coupon.id
          AND coalesce(current_usage, 0) < coalesce(max_usage, 0);
        IF NOT FOUND THEN
            RAISE EXCEPTION 'คูปองถูกใช้ครบแล้ว' USING ERRCODE = 'SPCPN';
        END IF;
    END IF;

    -- แต้มและยอดซื้อสะสม: บวกลบในคำสั่งเดียว และต้องมีแต้มพอ
    IF v_customer_id IS NOT NULL THEN
        UPDATE public.customers
        SET points = coalesce(points, 0) + v_points_earned - v_points_redeemed,
            total_spent = coalesce(total_spent, 0) + v_total
        WHERE id = v_customer_id
          AND shop_id = v_shop_id
          AND coalesce(points, 0) >= v_points_redeemed
        RETURNING points INTO v_new_points;

        IF NOT FOUND THEN
            IF EXISTS (SELECT 1 FROM public.customers WHERE id = v_customer_id AND shop_id = v_shop_id) THEN
                RAISE EXCEPTION 'แต้มของลูกค้าไม่พอ' USING ERRCODE = 'SPPTS';
            END IF;
            RAISE EXCEPTION 'ไม่พบลูกค้า id %', v_customer_id USING ERRCODE = 'SPCUS';
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'id', v_sale_id,
        'bill_number', v_bill_number,
        'subtotal', v_subtotal,
        'discount', v_subtotal - v_total,
        'total', v_total,
        'points_earned', v_points_earned,
        'points_redeemed', v_points_redeemed,
        'customer_points', v_new_points
    );
END;
$$;

-- เรียกได้เฉพาะ backend (service_role) เหมือนตารางอื่น
REVOKE ALL ON FUNCTION public.pos_create_sale(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_create_sale(JSONB) TO service_role;
REVOKE ALL ON FUNCTION public.pos_points_earned(NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_points_discount(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_promotion_line_discount(NUMERIC, INTEGER, TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_coupon_discount(NUMERIC, TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_points_earned(NUMERIC) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_points_discount(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_promotion_line_discount(NUMERIC, INTEGER, TEXT, NUMERIC) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_coupon_discount(NUMERIC, TEXT, NUMERIC) TO service_role;

NOTIFY pgrst, 'reload schema';
