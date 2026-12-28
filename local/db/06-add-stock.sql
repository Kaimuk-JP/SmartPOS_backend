-- เติมสต็อกด้วยคำสั่งเดียว: stock = stock + qty แล้วบันทึกประวัติในธุรกรรมเดียวกัน
-- เดิม backend อ่านสต็อกแล้วเขียนค่าใหม่กลับ ถ้ามีบิลตัดสต็อกตัวเดียวกันระหว่างนั้น ยอดที่บิลตัดจะถูกทับหาย
-- รันบนมือถือก่อน merge: psql -d smartpos -f 06-add-stock.sql
CREATE OR REPLACE FUNCTION public.pos_add_stock(p_product_id bigint, p_qty integer, p_shop_id text)
RETURNS public.products
LANGUAGE plpgsql
AS $$
DECLARE
    v_row public.products;
BEGIN
    IF p_qty IS NULL OR p_qty < 1 THEN
        RAISE EXCEPTION 'จำนวนที่เติมต้องมากกว่า 0' USING ERRCODE = 'SPINV';
    END IF;

    UPDATE public.products SET stock = COALESCE(stock, 0) + p_qty
    WHERE id = p_product_id AND shop_id = p_shop_id
    RETURNING * INTO v_row;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ไม่พบสินค้า' USING ERRCODE = 'SPPRD';
    END IF;

    INSERT INTO public.stock_transactions (product_id, qty, type, reason)
    VALUES (p_product_id, p_qty, 'IN', 'Manual Add');
    RETURN v_row;
END;
$$;

-- เรียกได้เฉพาะ backend (service_role) เท่านั้น
REVOKE ALL ON FUNCTION public.pos_add_stock(bigint, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_add_stock(bigint, integer, text) TO service_role;

NOTIFY pgrst, 'reload schema';
