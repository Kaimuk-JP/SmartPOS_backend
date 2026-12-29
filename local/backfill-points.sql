-- คืนแต้มที่ลูกค้าควรได้จากบิลเก่า (บิลก่อน 04-sales-atomic-create.sql ไม่เคยให้แต้มเพราะ backend เดิมพัง)
-- ใช้ครั้งเดียวหลังรัน 04 แล้ว ไม่อยู่ใน local/db/ จึงไม่ถูกรันเองตอนสร้างฐานข้อมูลใหม่
--
-- กฎ: แต้ม = ผลรวม floor(total/100) ของบิล completed ลบแต้มที่ใช้ในบิล ลบแต้มที่แลกของรางวัล
--
-- ขั้นที่ 1 (อ่านอย่างเดียว): ดูก่อนว่าแต่ละคนจะเปลี่ยนเท่าไร
--   psql -d smartpos -f backfill-points.sql
-- แอดมินอาจแก้แต้มด้วยมือไปแล้ว ถ้าตัวเลขไหนแปลก ให้แก้คนนั้นเองแทนการรันขั้นที่ 2
--
-- ขั้นที่ 2 (เขียนจริง): รันอีกครั้งพร้อม -v apply=1
--   psql -d smartpos -v apply=1 -f backfill-points.sql

\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE backfill ON COMMIT DROP AS
SELECT c.id, c.name, c.points AS current_points,
       GREATEST(0,
           COALESCE((SELECT sum(floor(s.total / 100)) - sum(COALESCE(s.points_redeemed, 0))
                     FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed'), 0)
         - COALESCE((SELECT sum(r.points_spent) FROM reward_redemptions r WHERE r.customer_id = c.id), 0)
       )::int AS new_points
FROM customers c;

SELECT id, name, current_points, new_points, new_points - current_points AS change
FROM backfill WHERE new_points <> current_points ORDER BY id;

\if :{?apply}
UPDATE customers c SET points = b.new_points FROM backfill b WHERE b.id = c.id AND b.new_points <> c.points;
COMMIT;
\else
ROLLBACK;
\echo 'ยังไม่ได้เขียนอะไร ดูตัวเลขด้านบนแล้วรันอีกครั้งด้วย -v apply=1'
\endif
