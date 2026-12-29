import {
    Controller,
    Get,
    Post,
    Put,
    Delete,
    Body,
    Param,
    Query,
    HttpException,
    HttpStatus,
    UseGuards,
    Req
} from '@nestjs/common';
import { CustomersService } from './customers.service';
import { CreateCustomerDto, UpdateCustomerDto, MemberLoginDto } from './dto/customer.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { StaffOrMemberGuard } from '../auth/guards/staff-or-member.guard';
import { ShopOwns } from '../auth/guards/shop-owns.guard';
import { signMemberToken } from '../auth/member-token';
import { Throttle } from '@nestjs/throttler';
import { PaginationDto } from '../common/dto/pagination.dto';
import { StaffLogsService } from '../staff-logs/staff-logs.service';

@Controller('customers')
export class CustomersController {
    constructor(
        private readonly customersService: CustomersService,
        private readonly staffLogsService: StaffLogsService,
    ) { }

    @Get()
    @UseGuards(JwtAuthGuard) // Strict checking for list
    async findAll(
        @Query() paginationDto: PaginationDto,
        @Query('search') search?: string,
        @Query('shopId') queryShopId?: string,
        @Req() req?: any
    ) {
        const userShopId = req?.user?.shopId;
        const shopId = userShopId || queryShopId;

        if (search) {
            return await this.customersService.search(search || '', shopId);
        }
        return await this.customersService.findAll(paginationDto, shopId);
    }

    @Get(':id')
    @UseGuards(StaffOrMemberGuard, ShopOwns('customers'))   // พนักงาน หรือสมาชิกที่ดูข้อมูลตัวเอง
    async findOne(@Param('id') id: string) {
        // ... (unchanged)
        const customer = await this.customersService.findOne(+id);
        if (!customer) throw new HttpException('Customer not found', HttpStatus.NOT_FOUND);
        return customer;
    }

    @Get('phone/:phone')
    @UseGuards(JwtAuthGuard)   // เฉพาะพนักงาน (ค้นลูกค้าจากเบอร์)
    async findByPhone(@Param('phone') phone: string, @Req() req) {
        const customer = await this.customersService.findByPhone(phone, req.user.shopId);
        if (!customer) throw new HttpException('Customer not found', HttpStatus.NOT_FOUND);
        return customer;
    }

    @Post('login')
    @Throttle({ default: { limit: 8, ttl: 60000 } })   // กันเดาเบอร์+วันเกิด
    async login(@Body() body: MemberLoginDto) {
        // ... (unchanged)
        const customer = await this.customersService.login(body.phone, body.birthday);
        if (!customer) throw new HttpException('ข้อมูลไม่ถูกต้อง', HttpStatus.UNAUTHORIZED);
        return { ...customer, memberToken: signMemberToken(Number((customer as any).id), (customer as any).shopId) };
    }

    @Post()
    @UseGuards(OptionalJwtAuthGuard) // Allow Token (Admin) or Body (Member)
    async create(@Body() createCustomerDto: CreateCustomerDto, @Req() req: any) {
        try {
            const shopId = req?.user?.shopId || (createCustomerDto as any).shopId;
            // Validate? Service handles it?
            // If shopId missing? Customer becomes global?
            // Service line 99: if (shopId) insertData.shop_id = shopId;
            // Should we force shopId?
            // POS System -> Customer MUST belong to a shop?
            // Ideally yes.
            // But let's allow service to decide or just pass it.
            // Main fix is getting it from Token.
            return await this.customersService.create(createCustomerDto, shopId);
        } catch (error) {
            throw new HttpException(error.message, HttpStatus.BAD_REQUEST);
        }
    }

    @Put(':id')
    @UseGuards(JwtAuthGuard, ShopOwns('customers'))
    async update(@Param('id') id: string, @Body() updateCustomerDto: UpdateCustomerDto, @Req() req) {
        // แต้มแลกเป็นของได้ จึงให้เฉพาะแอดมินเปลี่ยน และเก็บประวัติไว้
        // ฟอร์มแก้ลูกค้าส่งแต้มเดิมมาด้วยเสมอ จึงนับเฉพาะเมื่อค่าเปลี่ยนจริง
        let settingPoints = false;
        if (updateCustomerDto.points !== undefined) {
            const current = await this.customersService.findOne(+id);
            settingPoints = current?.points !== updateCustomerDto.points;
            if (!settingPoints) delete updateCustomerDto.points;
        }
        if (settingPoints && req.user.role !== 'admin') {
            throw new HttpException('แก้แต้มลูกค้าได้เฉพาะแอดมิน', HttpStatus.FORBIDDEN);
        }
        const customer = await this.customersService.update(+id, updateCustomerDto);
        if (!customer) {
            throw new HttpException('Customer not found', HttpStatus.NOT_FOUND);
        }
        if (settingPoints) {
            await this.staffLogsService.createLog(req.user.userId, 'SET_CUSTOMER_POINTS', {
                customerId: +id,
                points: updateCustomerDto.points,
            });
        }
        return customer;
    }

    @Delete(':id')
    @UseGuards(JwtAuthGuard, RolesGuard, ShopOwns('customers'))
    @Roles('admin')
    async delete(@Param('id') id: string) {
        const success = await this.customersService.delete(+id);
        if (!success) {
            throw new HttpException('Customer not found', HttpStatus.NOT_FOUND);
        }
        return { message: 'Customer deleted successfully' };
    }
}
