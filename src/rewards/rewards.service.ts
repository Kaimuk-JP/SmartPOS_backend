import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { CreateRewardDto, UpdateRewardDto, RedeemRewardDto } from './dto/reward.dto';
import { Reward, RewardRedemption } from './interfaces/reward.interface';
import { StaffLogsService } from '../staff-logs/staff-logs.service';
import { PaginationDto } from '../common/dto/pagination.dto';

@Injectable()
export class RewardsService {
    constructor(
        private readonly supabaseService: SupabaseService,
        private readonly staffLogsService: StaffLogsService
    ) { }

    async findPaginated(
        paginationDto: PaginationDto,
        shopId?: string
    ): Promise<{ data: Reward[], total: number, limit: number, offset: number, nextPage: number | null }> {
        const { limit = 10, offset = 0 } = paginationDto;
        const from = offset;
        const to = offset + limit - 1;

        let query = this.supabaseService
            .getClient()
            .from('rewards')
            .select('*', { count: 'exact' });

        if (shopId) {
            query = query.eq('shop_id', shopId);
        }

        const { data, error, count } = await query
            .order('created_at', { ascending: false })
            .range(from, to);

        if (error) {
            console.error('Error in findPaginated rewards:', error);
            return { data: [], total: 0, limit, offset, nextPage: null };
        }

        const total = count || 0;
        const hasNext = offset + limit < total;

        return {
            data: (data || []).map(this.mapToReward),
            total,
            limit,
            offset,
            nextPage: hasNext ? offset + limit : null
        };
    }

    async findAll(shopId?: string): Promise<Reward[]> {
        let query = this.supabaseService
            .getClient()
            .from('rewards')
            .select('*')
            .order('created_at', { ascending: false });

        if (shopId) {
            query = query.eq('shop_id', shopId);
        }

        const { data, error } = await query;

        if (error) return [];
        return (data || []).map(this.mapToReward);
    }

    async findActive(shopId?: string): Promise<Reward[]> {
        let query = this.supabaseService
            .getClient()
            .from('rewards')
            .select('*')
            .eq('active', true)
            .gt('stock', 0)
            .order('created_at', { ascending: false });

        if (shopId) {
            query = query.eq('shop_id', shopId);
        }

        const { data, error } = await query;

        if (error) return [];
        return (data || []).map(this.mapToReward);
    }

    async findOne(id: number): Promise<Reward | null> {
        const { data, error } = await this.supabaseService
            .getClient()
            .from('rewards')
            .select('*')
            .eq('id', id)
            .single();

        if (error) return null;
        return this.mapToReward(data);
    }

    async create(dto: CreateRewardDto, userId?: number, shopId?: string): Promise<Reward> {
        const insertData: any = {
            name: dto.title,
            description: dto.description,
            points_required: dto.pointsRequired,
            stock: dto.stock,
            image_url: dto.imageUrl,
            active: true,
        };

        if (shopId) insertData.shop_id = shopId;

        const { data, error } = await this.supabaseService
            .getClient()
            .from('rewards')
            .insert([insertData])
            .select()
            .single();

        if (error) throw error;

        if (userId) {
            await this.staffLogsService.createLog(userId, 'CREATE_REWARD', {
                rewardId: data.id,
                title: data.name
            });
        }

        return this.mapToReward(data);
    }

    async update(id: number, dto: UpdateRewardDto, userId?: number): Promise<Reward | null> {
        const updateData: Record<string, unknown> = {};
        if (dto.title) updateData.name = dto.title;
        if (dto.description) updateData.description = dto.description;
        if (dto.pointsRequired !== undefined) updateData.points_required = dto.pointsRequired;
        if (dto.stock !== undefined) updateData.stock = dto.stock;
        if (dto.imageUrl) updateData.image_url = dto.imageUrl;
        if (dto.isActive !== undefined) updateData.active = dto.isActive;

        const { data, error } = await this.supabaseService
            .getClient()
            .from('rewards')
            .update(updateData)
            .eq('id', id)
            .select()
            .single();

        if (error) return null;

        if (userId) {
            await this.staffLogsService.createLog(userId, 'UPDATE_REWARD', {
                rewardId: id,
                updates: updateData
            });
        }

        return this.mapToReward(data);
    }

    async delete(id: number, userId?: number): Promise<boolean> {
        // Get reward info before delete for logging
        const { data: reward } = await this.supabaseService.getClient()
            .from('rewards')
            .select('name')
            .eq('id', id)
            .single();

        const { error } = await this.supabaseService
            .getClient()
            .from('rewards')
            .delete()
            .eq('id', id);

        if (!error && userId && reward) {
            await this.staffLogsService.createLog(userId, 'DELETE_REWARD', {
                rewardId: id,
                title: reward.name
            });
        }

        return !error;
    }

    async redeem(dto: RedeemRewardDto, shopId: string, userId?: number): Promise<RewardRedemption> {
        // ตัดแต้ม ตัดสต็อก และบันทึกประวัติในธุรกรรมเดียว (local/db/05-reward-redeem.sql)
        const { data, error } = await this.supabaseService.getClient().rpc('pos_redeem_reward', {
            p_customer_id: dto.customerId,
            p_reward_id: dto.rewardId,
            p_shop_id: shopId,
        });
        if (error) {
            if (error.code === 'SPRWD' || error.code === 'SPPTS') {
                throw new HttpException(error.message, HttpStatus.BAD_REQUEST);
            }
            throw error;
        }

        if (userId) {
            await this.staffLogsService.createLog(userId, 'REDEEM_REWARD', {
                rewardId: dto.rewardId,
                customerId: dto.customerId,
                pointsUsed: data.points_spent,
            });
        }

        return this.mapToRedemption(data);
    }

    async getRedemptionsByCustomer(customerId: number): Promise<RewardRedemption[]> {
        const { data, error } = await this.supabaseService
            .getClient()
            .from('reward_redemptions')
            .select('*')
            .eq('customer_id', customerId)
            .order('redeemed_at', { ascending: false });

        if (error) return [];
        return (data || []).map(this.mapToRedemption);
    }

    private mapToReward(data: Record<string, unknown>): Reward {
        return {
            id: data.id as number,
            title: data.name as string,
            description: data.description as string,
            pointsRequired: data.points_required as number,
            stock: data.stock as number,
            imageUrl: data.image_url as string,
            isActive: data.active as boolean,
            createdAt: new Date(data.created_at as string),
            updatedAt: new Date(data.created_at as string), // ตาราง rewards ไม่มี updated_at
        };
    }

    private mapToRedemption(data: Record<string, unknown>): RewardRedemption {
        return {
            id: data.id as number,
            customerId: data.customer_id as number,
            rewardId: data.reward_id as number,
            pointsUsed: data.points_spent as number,
            status: data.status as 'pending' | 'claimed' | 'cancelled',
            createdAt: new Date(data.redeemed_at as string),
        };
    }
}
