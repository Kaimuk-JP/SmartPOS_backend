import {
    Controller,
    Get,
    Post,
    Body,
    Param,
    Query,
    HttpException,
    HttpStatus,
} from '@nestjs/common';
import { SalesService } from './sales.service';
import { CreateSaleDto } from './dto/sale.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { StaffOrMemberGuard } from '../auth/guards/staff-or-member.guard';
import { ShopOwns } from '../auth/guards/shop-owns.guard';
import { Req, UseGuards } from '@nestjs/common';
import { PaginationDto } from '../common/dto/pagination.dto';

@Controller('sales')
export class SalesController {
    constructor(private readonly salesService: SalesService) { }

    @Get()
    @UseGuards(JwtAuthGuard)
    async findAll(
        @Query() paginationDto: PaginationDto,
        @Query('status') status?: string,
        @Query('customerId') customerId?: string,
        @Query('search') search?: string,
        @Query('startDate') startDate?: string,
        @Query('endDate') endDate?: string,
        @Req() req?: any
    ) {
        const shopId = req?.user?.shopId;

        return this.salesService.findAll(
            paginationDto,
            shopId,
            {
                status,
                customerId: customerId ? parseInt(customerId) : undefined,
                search,
                startDate,
                endDate
            }
        );
    }

    // Public endpoint for members to view their purchase history
    @Get('customer/:customerId')
    @UseGuards(StaffOrMemberGuard, ShopOwns('customers', 'customerId'))   // พนักงาน หรือสมาชิกที่ดูประวัติของตัวเอง
    async findByCustomer(@Param('customerId') customerId: string) {
        // Member viewing their own history - maybe no shop restriction or filtered by Member's context if needed
        // But for now, let's keep it open or assume Member app handles it.
        // Or better: Filter by shopId if provided in query?
        // Actually this endpoint is specific for Member App which might query across shops?
        // Let's leave it as is for Member App for now.
        const data = await this.salesService.findByCustomer(+customerId);
        return { data, total: data.length };
    }

    @Get('dashboard')
    @UseGuards(JwtAuthGuard)
    getDashboardStats(
        @Query('viewType') viewType?: string,
        @Query('year') year?: string,
        @Query('month') month?: string,
        @Req() req?: any
    ) {
        return this.salesService.getDashboardStats(
            viewType,
            year ? parseInt(year) : undefined,
            month ? parseInt(month) : undefined,
            req?.user?.shopId
        );
    }

    @Get('product-stats')
    @UseGuards(JwtAuthGuard)
    getProductSalesStats(
        @Query('dateRange') dateRange?: string,
        @Query('limit') limit?: string,
        @Query('offset') offset?: string,
        @Req() req?: any
    ) {
        return this.salesService.getProductSalesStats(
            dateRange || 'today',
            req?.user?.shopId,
            limit ? parseInt(limit) : 50,
            offset ? parseInt(offset) : 0
        );
    }

    @Get(':id')
    @UseGuards(JwtAuthGuard, ShopOwns('sales', 'id', 'admins'))   // เฉพาะพนักงาน: บิลมีข้อมูลลูกค้า
    async findOne(@Param('id') id: string) {
        const sale = await this.salesService.findOne(+id);
        if (!sale) {
            throw new HttpException('Sale not found', HttpStatus.NOT_FOUND);
        }
        return sale;
    }

    @Post()
    @UseGuards(JwtAuthGuard)
    create(@Req() req, @Body() createSaleDto: CreateSaleDto) {
        return this.salesService.create({
            ...createSaleDto,
            staffId: req.user.userId
        }, req.user.shopName, req.user.shopId);
    }

}
