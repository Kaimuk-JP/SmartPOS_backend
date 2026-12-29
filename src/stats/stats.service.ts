import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';

// ตัวเลขนับบนหน้า dashboard ยอดขาย ต้นทุน และกำไร มาจาก /sales/dashboard
@Injectable()
export class StatsService {
    constructor(private readonly supabase: SupabaseService) { }

    async getDashboardStats(shopId?: string) {
        const client = this.supabase.getClient();

        let customerQuery = client
            .from('customers')
            .select('*', { count: 'exact', head: true });
        if (shopId) customerQuery = customerQuery.eq('shop_id', shopId);

        let promoQuery = client
            .from('promotions')
            .select('*', { count: 'exact', head: true })
            .eq('is_active', true);
        if (shopId) promoQuery = promoQuery.eq('shop_id', shopId);

        let couponQuery = client
            .from('coupons')
            .select('*', { count: 'exact', head: true });
        if (shopId) couponQuery = couponQuery.eq('shop_id', shopId);

        const [{ count: customerCount }, { count: promoCount }, { count: couponCount }] =
            await Promise.all([customerQuery, promoQuery, couponQuery]);

        return {
            customerCount: customerCount || 0,
            promoCount: promoCount || 0,
            couponCount: couponCount || 0,
        };
    }
}
