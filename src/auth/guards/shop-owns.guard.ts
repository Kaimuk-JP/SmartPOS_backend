import { CanActivate, ExecutionContext, Injectable, mixin, NotFoundException, Type } from '@nestjs/common';
import { SupabaseService } from '../../supabase/supabase.service';

// ให้ผ่านเฉพาะเมื่อแถว id (จาก :param) ของ table เป็นของร้านเดียวกับพนักงานที่ล็อกอิน ไม่งั้นตอบ 404
// ใส่ต่อท้ายใน @UseGuards(...) หลัง JwtAuthGuard หรือ StaffOrMemberGuard
// via: ตารางที่ถือ shop_id แทน เช่นบิลอ้างร้านผ่านพนักงาน ('admins') รูปสินค้าผ่านสินค้า ('products')
export function ShopOwns(table: string, param = 'id', via?: string): Type<CanActivate> {
  @Injectable()
  class ShopOwnsGuard implements CanActivate {
    constructor(private readonly supabase: SupabaseService) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
      const req = context.switchToHttp().getRequest();
      // สมาชิกผ่าน StaffOrMemberGuard มาแล้ว ซึ่งให้ดูได้เฉพาะข้อมูลของตัวเอง
      if (!req.user && req.member) return true;

      const shopId = req.user?.shopId;
      if (!shopId) throw new NotFoundException();

      let query = this.supabase
        .getClient()
        .from(table)
        .select(via ? `id, owner:${via}!inner(shop_id)` : 'id')
        .eq('id', req.params[param]);
      query = via ? query.eq('owner.shop_id', shopId) : query.eq('shop_id', shopId);

      const { data } = await query.maybeSingle();
      if (!data) throw new NotFoundException();
      return true;
    }
  }
  return mixin(ShopOwnsGuard);
}
