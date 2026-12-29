import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';

@Injectable()
export class PromotionProductsService {
    constructor(private readonly supabaseService: SupabaseService) { }

    // Get products for a specific promotion
    async getProductsByPromotion(promotionId: number): Promise<number[]> {
        const { data, error } = await this.supabaseService
            .getClient()
            .from('promotion_products')
            .select('product_id')
            .eq('promotion_id', promotionId);

        if (error) {
            console.error('Error fetching promotion products:', error);
            return [];
        }
        return data.map((item: any) => item.product_id);
    }

    // Get promotions for a specific product (for auto-apply)
    // Set products for a promotion (replace all)
    async setProductsForPromotion(promotionId: number, productIds: number[]): Promise<void> {
        // Delete existing
        await this.supabaseService
            .getClient()
            .from('promotion_products')
            .delete()
            .eq('promotion_id', promotionId);

        // Insert new
        if (productIds.length > 0) {
            const rows = productIds.map(productId => ({
                promotion_id: promotionId,
                product_id: productId,
            }));

            const { error } = await this.supabaseService
                .getClient()
                .from('promotion_products')
                .insert(rows);

            if (error) {
                console.error('Error inserting promotion products:', error);
                throw error;
            }
        }
    }

    // Add a product to a promotion
    // Remove a product from a promotion
}
