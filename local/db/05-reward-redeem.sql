-- แลกของรางวัลในธุรกรรมเดียว: ตัดแต้ม ตัดสต็อก และบันทึกประวัติ สำเร็จพร้อมกันหรือไม่เกิดอะไรเลย
-- เดิม backend ทำทีละขั้นผ่าน PostgREST และใช้ชื่อคอลัมน์ผิด (points_used, title, is_active)
-- ลูกค้าเลยโดนตัดแต้มแต่ไม่มีประวัติแลก และกดซ้ำเร็วๆ แลกเกินแต้มได้
-- รันบนมือถือก่อน merge: psql -d smartpos -f 05-reward-redeem.sql
CREATE OR REPLACE FUNCTION public.pos_redeem_reward(p_customer_id bigint, p_reward_id bigint, p_shop_id text)
RETURNS public.reward_redemptions
LANGUAGE plpgsql
AS $$
DECLARE
    v_cost integer;
    v_row public.reward_redemptions;
BEGIN
    -- ล็อกแถวของรางวัลไว้ คำขอแลกชิ้นเดียวกันที่มาพร้อมกันจะรอคิว
    SELECT points_required INTO v_cost
    FROM public.rewards
    WHERE id = p_reward_id AND shop_id = p_shop_id AND active AND stock > 0
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ของรางวัลหมดหรือไม่พบ' USING ERRCODE = 'SPRWD';
    END IF;

    -- เงื่อนไข points >= v_cost อยู่ใน UPDATE เดียว จึงแลกเกินแต้มที่มีไม่ได้
    UPDATE public.customers SET points = points - v_cost
    WHERE id = p_customer_id AND shop_id = p_shop_id AND points >= v_cost;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'แต้มไม่พอหรือไม่พบลูกค้า' USING ERRCODE = 'SPPTS';
    END IF;

    UPDATE public.rewards SET stock = stock - 1 WHERE id = p_reward_id;

    INSERT INTO public.reward_redemptions (customer_id, reward_id, points_spent, status)
    VALUES (p_customer_id, p_reward_id, v_cost, 'completed') -- พนักงานแลกให้ที่หน้าร้าน ลูกค้าได้ของทันที
    RETURNING * INTO v_row;
    RETURN v_row;
END;
$$;

-- เรียกได้เฉพาะ backend (service_role) เท่านั้น
REVOKE ALL ON FUNCTION public.pos_redeem_reward(bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_redeem_reward(bigint, bigint, text) TO service_role;

NOTIFY pgrst, 'reload schema';
