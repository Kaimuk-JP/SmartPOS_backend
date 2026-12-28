import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { CreateSaleDto, UpdateSaleDto } from './dto/sale.dto';
import { Sale } from './interfaces/sale.interface';
import { PaginationDto } from '../common/dto/pagination.dto';
import { StaffLogsService } from '../staff-logs/staff-logs.service';

/**
 * ส่วนหน้าของเลขบิล: อักษรย่อร้าน + วันเดือนปี พ.ศ. 2 หลัก เช่น "Meow Loan" วันที่ 26/12/2569 -> "ml261269"
 * เลขลำดับ 4 หลักต่อท้ายให้ฐานข้อมูลออกเอง (ใน transaction เดียวกับการบันทึกบิล)
 */
function billPrefix(shopName: string | undefined, date: Date): string {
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

interface DbError {
    code?: string;
    message?: string;
    details?: string | null;
    hint?: string | null;
}

/** แปลง error จาก pos_create_sale (SQLSTATE ของเราเอง ดู local/db/04-sales-atomic-create.sql) เป็น HTTP */
export function toSaleHttpException(error: DbError): HttpException {
    const message = error.message || 'บันทึกการขายไม่สำเร็จ';
    switch (error.code) {
        case 'SPMIS': {
            let expected: unknown = null;
            try {
                expected = error.details ? JSON.parse(error.details) : null;
            } catch {
                expected = error.details;
            }
            return new HttpException(
                { statusCode: HttpStatus.CONFLICT, code: 'TOTAL_MISMATCH', message, expected },
                HttpStatus.CONFLICT,
            );
        }
        case 'SPPTS':
            return new HttpException(
                { statusCode: HttpStatus.CONFLICT, code: 'INSUFFICIENT_POINTS', message },
                HttpStatus.CONFLICT,
            );
        case 'SPCPN':
            return new HttpException(
                { statusCode: HttpStatus.CONFLICT, code: 'COUPON_INVALID', message },
                HttpStatus.CONFLICT,
            );
        case 'SPINV':
        case 'SPPRD':
        case 'SPCUS':
            return new HttpException(
                { statusCode: HttpStatus.BAD_REQUEST, code: 'INVALID_SALE', message },
                HttpStatus.BAD_REQUEST,
            );
        case 'PGRST202':
            // PostgREST หาฟังก์ชันไม่เจอ: ยังไม่ได้ลง migration
            console.error('pos_create_sale not found: run local/db/04-sales-atomic-create.sql', error);
            return new HttpException(
                'ฐานข้อมูลยังไม่มีฟังก์ชัน pos_create_sale (ยังไม่ได้ลง migration 04)',
                HttpStatus.INTERNAL_SERVER_ERROR,
            );
        default:
            console.error('pos_create_sale failed:', error);
            return new HttpException('บันทึกการขายไม่สำเร็จ', HttpStatus.INTERNAL_SERVER_ERROR);
    }
}

@Injectable()
export class SalesService {
    constructor(
        private readonly supabaseService: SupabaseService,
        private readonly staffLogsService: StaffLogsService,
    ) { }

    async findAll(
        paginationDto: PaginationDto,
        shopId?: string,
        params?: {
            status?: string;
            customerId?: number;
            search?: string;
            startDate?: string;
            endDate?: string;
        }
    ): Promise<{ data: Sale[], total: number, limit: number, offset: number, nextPage: number | null }> {
        const { limit = 20, offset = 0 } = paginationDto;
        const from = offset;
        const to = offset + limit - 1;

        let query = this.supabaseService
            .getClient()
            .from('sales')
            .select('*, sale_items(*), customers(*), staff:admins!inner(id, name, shop_id)', { count: 'exact' });

        if (shopId) {
            query = query.eq('staff.shop_id', shopId);
        }

        if (params?.status) {
            query = query.eq('status', params.status);
        }

        if (params?.customerId) {
            query = query.eq('customer_id', params.customerId);
        }

        if (params?.search) {
            // Search by bill number or customer name/phone if joined
            query = query.ilike('bill_number', `%${params.search}%`);
        }

        if (params?.startDate) {
            query = query.gte('created_at', params.startDate);
        }

        if (params?.endDate) {
            query = query.lte('created_at', params.endDate);
        }

        const { data, error, count } = await query
            .order('created_at', { ascending: false })
            .range(from, to);

        if (error) {
            console.error('Supabase Error fetching sales:', error);
            return { data: [], total: 0, limit, offset, nextPage: null };
        }

        const total = count || 0;
        const hasNext = offset + limit < total;

        return {
            data: (data || []).map(item => this.mapToSale(item)),
            total,
            limit,
            offset,
            nextPage: hasNext ? offset + limit : null
        };
    }

    async findOne(id: number): Promise<Sale | null> {
        const { data, error } = await this.supabaseService
            .getClient()
            .from('sales')
            .select('*, sale_items(*), customers(*), staff:admins(id, name)')
            .eq('id', id)
            .single();

        if (error || !data) return null;
        return this.mapToSale(data);
    }

    async findByBillNumber(billNumber: string, shopId?: string): Promise<Sale | null> {
        let query = this.supabaseService
            .getClient()
            .from('sales')
            .select('*, sale_items(*), customers(*), staff:admins!inner(id, name, shop_id)')
            .eq('bill_number', billNumber);

        if (shopId) {
            query = query.eq('staff.shop_id', shopId);
        }

        const { data, error } = await query.single();

        if (error || !data) return null;
        return this.mapToSale(data);
    }

    // findByCustomer doesn't necessarily need shopId because customers can buy across shops? 
    // Wait, requirement is isolation. If a customer buys in Shop A, Admin Shop B shouldn't see it?
    // Data model: Sales have staff_id. So we CAN filter.
    async findByCustomer(customerId: number, shopId?: string): Promise<Sale[]> {
        let query = this.supabaseService
            .getClient()
            .from('sales')
            .select('*, sale_items(*), staff:admins!inner(shop_id)')
            .eq('customer_id', customerId);

        if (shopId) {
            query = query.eq('staff.shop_id', shopId);
        }

        const { data, error } = await query.order('created_at', { ascending: false });

        if (error) return [];
        return (data || []).map(item => this.mapToSale(item));
    }

    async findByStatus(status: string, shopId?: string): Promise<Sale[]> {
        let query = this.supabaseService
            .getClient()
            .from('sales')
            .select('*, sale_items(*), staff:admins!inner(shop_id)')
            .eq('status', status);

        if (shopId) {
            query = query.eq('staff.shop_id', shopId);
        }

        const { data, error } = await query.order('created_at', { ascending: false });

        if (error) return [];
        return (data || []).map(item => this.mapToSale(item));
    }

    async getTodaySales(shopId?: string): Promise<Sale[]> {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        let query = this.supabaseService
            .getClient()
            .from('sales')
            .select('*, sale_items(*), staff:admins!inner(shop_id)')
            .gte('created_at', today.toISOString())
            .eq('status', 'completed');

        if (shopId) {
            query = query.eq('staff.shop_id', shopId);
        }

        const { data, error } = await query.order('created_at', { ascending: false });

        if (error) return [];
        return (data || []).map(item => this.mapToSale(item));
    }

    /**
     * บันทึกบิลขาย: ทุกขั้น (หัวบิล รายการ ตัดสต็อก ประวัติสต็อก คูปอง แต้มลูกค้า) ทำในฟังก์ชัน
     * pos_create_sale ของ PostgreSQL ใน transaction เดียว ล้มตรงไหนก็ยกเลิกทั้งบิล
     * ยอดเงินคิดใหม่จากราคาในฐานข้อมูล ถ้าไม่ตรงกับยอดที่หน้าจอเก็บเงินจะปฏิเสธ (409)
     */
    async create(dto: CreateSaleDto, shopName?: string, shopId?: string): Promise<Sale> {
        const client = this.supabaseService.getClient();

        const { data, error } = await client.rpc('pos_create_sale', {
            p_sale: {
                items: (dto.items || []).map((item) => ({
                    product_id: item.productId,
                    quantity: item.quantity,
                    product_name: item.productName,
                })),
                customer_id: dto.customerId ?? null,
                staff_id: dto.staffId ?? null,
                shop_id: shopId ?? null,
                bill_prefix: billPrefix(shopName, new Date()),
                points_redeemed: dto.pointsRedeemed ?? 0,
                coupon_code: dto.couponCode || null,
                client_total: dto.total,
                payment_method: dto.paymentMethod || 'cash',
                amount_received: dto.amountReceived ?? null,
                status: dto.status || 'completed',
            },
        });

        if (error) {
            throw toSaleHttpException(error);
        }

        const created = data as { id: number; bill_number: string; total: number };
        const result = await this.findOne(created.id);
        if (!result) {
            throw new HttpException(
                `บันทึกบิล ${created.bill_number} แล้ว แต่อ่านกลับไม่ได้`,
                HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }

        // staff log ไม่ต้องรอ และถ้าพลาดก็ไม่กระทบบิลที่บันทึกแล้ว
        if (dto.staffId) {
            void this.staffLogsService
                .createLog(dto.staffId, 'CREATE_SALE', { saleId: result.id, billNumber: result.billNumber, total: result.total })
                .catch((err) => console.error(`staff log ของบิล ${result.billNumber} ไม่สำเร็จ:`, err));
        }

        return result;
    }

    async update(id: number, dto: UpdateSaleDto): Promise<Sale | null> {
        const client = this.supabaseService.getClient();

        // 1. Update sale header
        const updateData: any = {};
        if (dto.status) updateData.status = dto.status;
        if (dto.customerId !== undefined) updateData.customer_id = dto.customerId;
        if (dto.subtotal !== undefined) updateData.subtotal = dto.subtotal;
        if (dto.discount !== undefined) updateData.discount = dto.discount;
        if (dto.total !== undefined) updateData.total = dto.total;
        if (dto.paymentMethod) updateData.payment_method = dto.paymentMethod;
        if (dto.amountReceived !== undefined) updateData.amount_received = dto.amountReceived;
        if (dto.changeAmount !== undefined) updateData.change_amount = dto.changeAmount;
        updateData.updated_at = new Date();

        const { error: headerError } = await client
            .from('sales')
            .update(updateData)
            .eq('id', id);

        if (headerError) {
            console.error('Update Sale Header Error:', headerError);
            return null;
        }

        // 2. Update items if provided
        if (dto.items) {
            // Delete existing items
            const { error: deleteError } = await client
                .from('sale_items')
                .delete()
                .eq('sale_id', id);

            if (deleteError) {
                console.error('Delete Sale Items Error:', deleteError);
            } else {
                // Insert new items
                const saleItems = dto.items.map((item) => ({
                    sale_id: id,
                    product_id: item.productId,
                    product_name: item.productName,
                    price: Number(item.price) || 0,
                    quantity: Number(item.quantity) || 0,
                    subtotal: (Number(item.price) || 0) * (Number(item.quantity) || 0),
                }));

                const { error: insertError } = await client
                    .from('sale_items')
                    .insert(saleItems);

                if (insertError) {
                    console.error('Insert Sale Items Error:', insertError);
                }
            }
        }

        return this.findOne(id);
    }

    async delete(id: number): Promise<boolean> {
        const client = this.supabaseService.getClient();

        // Items are usually deleted by cascade if defined in DB, 
        // but we'll manually ensure they are gone if not.
        await client.from('sale_items').delete().eq('sale_id', id);
        const { error } = await client.from('sales').delete().eq('id', id);

        return !error;
    }

    async findHeldBills(): Promise<Sale[]> {
        return this.findByStatus('held');
    }

    async getSummary(shopId?: string): Promise<{ totalSales: number; totalAmount: number; todaySales: number; todayAmount: number }> {
        const client = this.supabaseService.getClient();
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        // 1. Total Lifetime Summary with Aggregation
        let totalQuery = client
            .from('sales')
            .select('total, staff:admins!inner(shop_id)', { count: 'exact' })
            .eq('status', 'completed');

        if (shopId) {
            totalQuery = totalQuery.eq('staff.shop_id', shopId);
        }

        const { count: totalCount, data: totalData } = await totalQuery;
        const totalAmount = totalData?.reduce((sum, s) => sum + (Number(s.total) || 0), 0) || 0;

        // 2. Today Summary with Aggregation
        let todayQuery = client
            .from('sales')
            .select('total, staff:admins!inner(shop_id)', { count: 'exact' })
            .eq('status', 'completed')
            .gte('created_at', today.toISOString());

        if (shopId) {
            todayQuery = todayQuery.eq('staff.shop_id', shopId);
        }

        const { count: todayCount, data: todayData } = await todayQuery;
        const todayAmount = todayData?.reduce((sum, s) => sum + (Number(s.total) || 0), 0) || 0;

        return {
            totalSales: totalCount || 0,
            totalAmount: totalAmount,
            todaySales: todayCount || 0,
            todayAmount: todayAmount,
        };
    }

    async getDashboardStats(viewType: string = 'daily', year?: number, month?: number, shopId?: string): Promise<any> {
        const client = this.supabaseService.getClient();
        const now = new Date();
        const currentYear = year || now.getFullYear();
        const currentMonth = month || now.getMonth() + 1; // 1-12

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);

        // Date Range Logic
        let startDate: Date, endDate: Date;

        if (viewType === 'daily') {
            startDate = new Date(currentYear, currentMonth - 1, 1);
            endDate = new Date(currentYear, currentMonth, 0, 23, 59, 59);
        } else if (viewType === 'yearly') {
            startDate = new Date(currentYear, 0, 1);
            endDate = new Date(currentYear, 11, 31, 23, 59, 59);
        } else {
            startDate = new Date(currentYear, currentMonth - 1, 1);
            endDate = new Date(currentYear, currentMonth, 0, 23, 59, 59);
        }

        // Add buffer
        const last30Days = new Date(now);
        last30Days.setDate(last30Days.getDate() - 30);

        const effectiveStart = startDate < last30Days ? startDate : last30Days;
        const effectiveEnd = endDate > now ? endDate : now;

        // Fetch sales
        let query = client
            .from('sales')
            .select(`
                id,
                total, 
                created_at, 
                payment_method,
                staff:admins!inner(shop_id),
                sale_items(
                    product_name, 
                    quantity, 
                    subtotal,
                    products(
                        cost,
                        categories(name)
                    )
                )
            `)
            .eq('status', 'completed')
            .gte('created_at', effectiveStart.toISOString())
            .lte('created_at', effectiveEnd.toISOString());

        if (shopId) {
            query = query.eq('staff.shop_id', shopId);
        }

        const { data: allPeriodSales, error } = await query;

        if (error) throw error;

        // Total Lifetime Sales
        let totalSalesQuery = client
            .from('sales')
            .select('total, staff:admins!inner(shop_id)', { count: 'exact' })
            .eq('status', 'completed');

        if (shopId) {
            totalSalesQuery = totalSalesQuery.eq('staff.shop_id', shopId);
        }

        const { count: totalBillCount, data: totalSalesAgg } = await totalSalesQuery;
        const totalSalesAmount = totalSalesAgg?.reduce((sum, s) => sum + (Number(s.total) || 0), 0) || 0;

        // 4. In-Memory Processing
        let todayAmount = 0;
        let todayBillCount = 0;
        let todayCost = 0;
        let yesterdayAmount = 0;
        let yesterdayBillCount = 0;
        let yesterdayCost = 0;
        let totalCostAmount = 0;

        const paymentMap = new Map<string, { total: number, count: number }>();
        const productMap = new Map<string, { productName: string, totalQty: number, totalAmount: number }>();
        const categoryMap = new Map<string, { category: string, totalQty: number, totalAmount: number }>();

        // chartData buckets
        const chartBuckets = new Map<string, { total: number, cost: number, profit: number }>();
        if (viewType === 'daily') {
            const daysInMonth = new Date(currentYear, currentMonth, 0).getDate();
            for (let i = 1; i <= daysInMonth; i++) chartBuckets.set(`${i}/${currentMonth}`, { total: 0, cost: 0, profit: 0 });
        } else {
            for (let i = 1; i <= 12; i++) chartBuckets.set(`${i}/${currentYear}`, { total: 0, cost: 0, profit: 0 });
        }

        allPeriodSales?.forEach(sale => {
            const saleDate = new Date(sale.created_at);
            const saleTotal = Number(sale.total) || 0;
            const isToday = saleDate >= today;
            const isYesterday = saleDate >= yesterday && saleDate < today;
            const isLast30Days = saleDate >= last30Days;

            // Header Stats & Today/Yesterday
            if (isToday) {
                todayAmount += saleTotal;
                todayBillCount++;
            } else if (isYesterday) {
                yesterdayAmount += saleTotal;
                yesterdayBillCount++;
            }

            // Payment Stats (Last 30 Days)
            if (isLast30Days) {
                const method = sale.payment_method || 'other';
                const p = paymentMap.get(method) || { total: 0, count: 0 };
                p.total += saleTotal;
                p.count++;
                paymentMap.set(method, p);
            }

            // Chart Data Mapping
            let bucketKey: string;
            if (viewType === 'daily') {
                if (saleDate.getFullYear() === currentYear && (saleDate.getMonth() + 1) === currentMonth) {
                    bucketKey = `${saleDate.getDate()}/${currentMonth}`;
                }
            } else {
                if (saleDate.getFullYear() === currentYear) {
                    bucketKey = `${saleDate.getMonth() + 1}/${currentYear}`;
                }
            }

            const items = sale.sale_items as any[];
            items?.forEach(item => {
                const qty = Number(item.quantity) || 0;
                const subtotal = Number(item.subtotal) || 0;
                const costPerUnit = Number(item.products?.cost) || 0;
                const itemsCost = qty * costPerUnit;

                if (isToday) todayCost += itemsCost;
                if (isYesterday) yesterdayCost += itemsCost;
                totalCostAmount += itemsCost; // This should technically be for the last 30 days if following original logic, but here we cover the fetched period

                // Chart aggregation
                if (bucketKey) {
                    const b = chartBuckets.get(bucketKey);
                    if (b) {
                        b.total += subtotal;
                        b.cost += itemsCost;
                        b.profit = b.total - b.cost;
                    }
                }

                // Top Selling (Last 30 Days)
                if (isLast30Days) {
                    const name = item.product_name;
                    const p = productMap.get(name) || { productName: name, totalQty: 0, totalAmount: 0 };
                    p.totalQty += qty;
                    p.totalAmount += subtotal;
                    productMap.set(name, p);

                    const catName = item.products?.categories?.name || 'อื่นๆ';
                    const c = categoryMap.get(catName) || { category: catName, totalQty: 0, totalAmount: 0 };
                    c.totalQty += qty;
                    c.totalAmount += subtotal;
                    categoryMap.set(catName, c);
                }
            });
        });

        // 5. Finalize Results
        let growthRate = 0;
        if (yesterdayAmount > 0) growthRate = ((todayAmount - yesterdayAmount) / yesterdayAmount) * 100;
        else if (todayAmount > 0) growthRate = 100;

        const chartData = Array.from(chartBuckets.entries()).map(([date, data]) => ({ date, ...data }));
        const paymentStats = Array.from(paymentMap.entries()).map(([paymentMethod, stats]) => ({ paymentMethod, ...stats })).sort((a, b) => b.total - a.total);
        const topSellingProducts = Array.from(productMap.values()).sort((a, b) => b.totalQty - a.totalQty).slice(0, 5);
        const topSellingCategories = Array.from(categoryMap.values()).sort((a, b) => b.totalQty - a.totalQty).slice(0, 5);

        return {
            dashboardData: {
                totalSales: totalSalesAmount,
                totalProfit: totalSalesAmount - totalCostAmount,
                totalCost: totalCostAmount,
                billCount: totalBillCount || 0
            },
            todaySales: {
                date: today,
                totalAmount: todayAmount,
                totalCost: todayCost,
                totalProfit: todayAmount - todayCost,
                billCount: todayBillCount,
                averagePerBill: todayBillCount > 0 ? todayAmount / todayBillCount : 0,
                growthRate,
                yesterdayTotal: yesterdayAmount,
                yesterdayBillCount: yesterdayBillCount,
                yesterdayAveragePerBill: yesterdayBillCount > 0 ? yesterdayAmount / yesterdayBillCount : 0,
                topProducts: topSellingProducts,
                hourlyData: []
            },
            chartData,
            paymentStats,
            topSellingProducts,
            topSellingCategories
        };
    }

    async getProductSalesStats(
        dateRange: string = 'today',
        shopId?: string,
        limit: number = 50,
        offset: number = 0
    ): Promise<{
        data: Array<{
            id: number;
            barcode: string;
            name: string;
            soldQty: number;
            totalAmount: number;
            netProfit: number;
        }>;
        total: number;
        limit: number;
        offset: number;
        nextPage: number | null;
    }> {
        const client = this.supabaseService.getClient();
        const now = new Date();
        const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        // Calculate date range
        let startDate: Date;
        let endDate: Date = now;

        switch (dateRange) {
            case 'today':
                startDate = startOfDay;
                break;
            case 'yesterday': {
                const yesterdayStart = new Date(startOfDay);
                yesterdayStart.setDate(yesterdayStart.getDate() - 1);
                startDate = yesterdayStart;
                endDate = startOfDay;
                break;
            }
            case 'last7days': {
                const last7Days = new Date(startOfDay);
                last7Days.setDate(last7Days.getDate() - 7);
                startDate = last7Days;
                break;
            }
            case 'last30days': {
                const last30Days = new Date(startOfDay);
                last30Days.setDate(last30Days.getDate() - 30);
                startDate = last30Days;
                break;
            }
            default:
                startDate = startOfDay;
        }

        // Fetch completed sales with items and product info
        let query = client
            .from('sales')
            .select(`
                id,
                created_at,
                staff:admins!inner(shop_id),
                sale_items(
                    product_id,
                    product_name,
                    quantity,
                    subtotal,
                    products(
                        id,
                        barcode,
                        name,
                        cost
                    )
                )
            `)
            .eq('status', 'completed')
            .gte('created_at', startDate.toISOString())
            .lte('created_at', endDate.toISOString());

        if (shopId) {
            query = query.eq('staff.shop_id', shopId);
        }

        const { data: sales, error } = await query;

        if (error) {
            console.error('Error fetching product sales stats:', error);
            return { data: [], total: 0, limit, offset, nextPage: null };
        }

        // Aggregate product stats
        const statsMap = new Map<number, {
            id: number;
            barcode: string;
            name: string;
            soldQty: number;
            totalAmount: number;
            netProfit: number;
        }>();

        (sales || []).forEach((sale: any) => {
            const items = sale.sale_items || [];
            items.forEach((item: any) => {
                const productId = item.product_id;
                const product = item.products;

                if (!statsMap.has(productId)) {
                    statsMap.set(productId, {
                        id: productId,
                        barcode: product?.barcode || '-',
                        name: item.product_name || product?.name || 'Unknown',
                        soldQty: 0,
                        totalAmount: 0,
                        netProfit: 0
                    });
                }

                const stat = statsMap.get(productId)!;
                const qty = Number(item.quantity) || 0;
                const amount = Number(item.subtotal) || 0;
                const cost = Number(product?.cost) || 0;

                stat.soldQty += qty;
                stat.totalAmount += amount;
                stat.netProfit += amount - (cost * qty);
            });
        });

        // Convert to sorted array (by totalAmount desc)
        const allProducts = Array.from(statsMap.values()).sort((a, b) => b.totalAmount - a.totalAmount);
        const total = allProducts.length;

        // Apply pagination
        const paginatedData = allProducts.slice(offset, offset + limit);
        const hasNext = offset + limit < total;

        return {
            data: paginatedData,
            total,
            limit,
            offset,
            nextPage: hasNext ? offset + limit : null
        };
    }

    private mapToSale(data: Record<string, unknown>): Sale {
        const items = (data.sale_items as Array<Record<string, unknown>> || []).map((item) => ({
            id: item.id as number,
            productId: item.product_id as number,
            productName: item.product_name as string,
            price: item.price as number,
            quantity: item.quantity as number,
            subtotal: item.subtotal as number,
        }));

        return {
            id: data.id as number,
            billNumber: data.bill_number as string,
            customerId: data.customer_id as number,
            items,
            subtotal: data.subtotal as number,
            discount: data.discount as number,
            total: data.total as number,
            paymentMethod: data.payment_method as 'cash' | 'card' | 'qr' | 'transfer' | 'scan' | 'promptpay',
            amountReceived: data.amount_received as number,
            changeAmount: data.change_amount as number,
            status: data.status as 'completed' | 'held' | 'cancelled',
            couponCode: data.coupon_code as string | null,
            createdAt: new Date(data.created_at as string),
            updatedAt: new Date(data.updated_at as string),
            customer: data.customers,
            staff: data.staff,
        };
    }
}
