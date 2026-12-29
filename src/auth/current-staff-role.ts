import { ServiceUnavailableException } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';

export const STAFF_ROLES = ['admin', 'staff', 'superadmin'];

// โทเคนพนักงานอายุ 7 วัน จึงอ่าน role ล่าสุดจากฐานข้อมูลทุกคำขอ: พนักงานที่ถูกปิด (role 'disabled') หรือถูกลบใช้โทเคนเดิมต่อไม่ได้
// คืน null เมื่อไม่ใช่พนักงานที่ใช้งานได้ ฐานข้อมูลล่มให้ตอบ 503 ไม่ใช่ 401 หน้าเว็บจะได้ไม่เด้งออกจากระบบ
export async function currentStaffRole(supabase: SupabaseService, id: unknown): Promise<string | null> {
  const { data, error } = await supabase.getClient().from('admins').select('role').eq('id', id).maybeSingle();
  if (error) throw new ServiceUnavailableException('ตรวจสิทธิ์ไม่ได้ ลองใหม่อีกครั้ง');
  return data && STAFF_ROLES.includes(data.role) ? data.role : null;
}
