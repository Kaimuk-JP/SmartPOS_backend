import {
    Controller,
    Get,
    Post,
    Put,
    Patch,
    Delete,
    Body,
    Param,
    Query,
    HttpException,
    HttpStatus,
} from '@nestjs/common';
import { ProductsService } from './products.service';
import { AddStockDto, CreateProductDto, UpdateProductDto } from './dto/product.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Req, UseGuards } from '@nestjs/common';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { PaginationDto } from '../common/dto/pagination.dto';

import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { ShopOwns } from '../auth/guards/shop-owns.guard';

// ราคาทุนเป็นความลับของร้าน: คนที่ไม่ได้ล็อกอินเป็นพนักงาน (หน้าสมาชิก, คนนอก) ไม่ได้เห็น
function hideCost<T extends { cost?: number }>(product: T | null, req: any): T | null {
    if (!product || req?.user) return product;
    const { cost, ...rest } = product;
    return rest as T;
}

@Controller('products')
export class ProductsController {
    constructor(private readonly productsService: ProductsService) { }

    @Get()
    @UseGuards(OptionalJwtAuthGuard)
    async findAll(
        @Query('search') search?: string,
        @Query('categoryId') categoryId?: string,
        @Query('shopId') queryShopId?: string,
        @Query('stockStatus') stockStatus?: string,
        @Query('limit') limit?: string,
        @Query('offset') offset?: string,
        @Query('page') page?: string,
        @Req() req?: any
    ) {
        const userShopId = req?.user?.shopId;
        const shopId = userShopId || queryShopId;

        if (!shopId) {
            throw new HttpException('Shop ID is required', HttpStatus.BAD_REQUEST);
        }

        const paginationDto: PaginationDto = {};
        // อ่าน limit เองไม่ผ่าน PaginationDto จึงต้องจำกัด 1000 ที่นี่ด้วย (route นี้เปิดให้คนไม่ล็อกอิน)
        const limitNum = limit ? Math.min(parseInt(limit, 10), 1000) : undefined;
        let offsetNum = offset !== undefined ? parseInt(offset, 10) : undefined;

        if (offsetNum === undefined && page && limitNum !== undefined) {
            const pageNum = parseInt(page, 10);
            if (!isNaN(pageNum) && pageNum > 0) {
                offsetNum = (pageNum - 1) * limitNum;
            }
        }

        if (limitNum !== undefined) paginationDto.limit = limitNum;
        if (offsetNum !== undefined) paginationDto.offset = offsetNum;

        // Always use paginated method to ensure consistent response structure { data, total }
        const result = await this.productsService.findPaginated(
            paginationDto,
            search,
            categoryId ? parseInt(categoryId) : undefined,
            shopId,
            stockStatus
        );
        return { ...result, data: result.data.map((p) => hideCost(p, req)) };
    }

    @Get('stock/transactions')
    @UseGuards(JwtAuthGuard)
    getAllStockTransactions(@Req() req) {
        return this.productsService.getAllStockTransactions(req.user.shopId);
    }

    @Get(':id')
    @UseGuards(OptionalJwtAuthGuard)
    async findOne(@Param('id') id: string, @Req() req?: any) {
        const product = hideCost(await this.productsService.findOne(+id), req);
        if (!product) {
            throw new HttpException('Product not found', HttpStatus.NOT_FOUND);
        }
        return product;
    }

    @Get('barcode/:barcode')
    @UseGuards(OptionalJwtAuthGuard)
    async findByBarcode(@Param('barcode') barcode: string, @Query('shopId') queryShopId?: string, @Req() req?: any) {
        const shopId = req?.user?.shopId || queryShopId;
        const product = hideCost(await this.productsService.findByBarcode(barcode, shopId), req);
        if (!product) {
            throw new HttpException('Product not found', HttpStatus.NOT_FOUND);
        }
        return product;
    }

    @Post()
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('admin', 'staff')
    create(@Req() req, @Body() createProductDto: CreateProductDto) {
        return this.productsService.create({
            ...createProductDto,
            createdBy: req.user.userId
        }, req.user.shopId);
    }

    @Put(':id')
    @UseGuards(JwtAuthGuard, RolesGuard, ShopOwns('products'))
    @Roles('admin', 'staff')
    async update(@Req() req, @Param('id') id: string, @Body() updateProductDto: UpdateProductDto) {
        const product = await this.productsService.update(+id, updateProductDto, req.user.userId);
        if (!product) {
            throw new HttpException('Product not found', HttpStatus.NOT_FOUND);
        }
        return product;
    }

    @Delete(':id')
    @UseGuards(JwtAuthGuard, RolesGuard, ShopOwns('products'))
    @Roles('admin')
    async delete(@Req() req, @Param('id') id: string) {
        const success = await this.productsService.delete(+id, req.user.userId);
        if (!success) {
            // ลบไม่ได้ส่วนใหญ่เพราะสินค้าถูกอ้างในบิลเก่าแล้ว
            throw new HttpException('ลบสินค้าไม่สำเร็จ สินค้านี้อาจถูกใช้ในบิลแล้ว ให้ปิดการขายแทน', HttpStatus.CONFLICT);
        }
        return { message: 'Product deleted successfully' };
    }

    // Image Management
    @Get(':id/images')
    getImages(@Param('id') id: string) {
        return this.productsService.getImages(+id);
    }

    @Post(':id/images')
    @UseGuards(JwtAuthGuard, RolesGuard, ShopOwns('products'))
    @Roles('admin', 'staff')
    addImage(@Param('id') id: string, @Body() body: { url: string; isMain?: boolean }) {
        return this.productsService.addImage(+id, body.url, body.isMain);
    }

    @Delete('images/:imageId')
    @UseGuards(JwtAuthGuard, RolesGuard, ShopOwns('product_images', 'imageId', 'products'))
    @Roles('admin', 'staff')
    removeImage(@Param('imageId') imageId: string) {
        return this.productsService.removeImage(+imageId);
    }

    @Patch(':id/images/:imageId/main')
    @UseGuards(JwtAuthGuard, RolesGuard, ShopOwns('products'), ShopOwns('product_images', 'imageId', 'products'))
    @Roles('admin', 'staff')
    setMainImage(@Param('id') id: string, @Param('imageId') imageId: string) {
        return this.productsService.setMainImage(+id, +imageId);
    }

    // Stock Management
    @Post(':id/stock')
    @UseGuards(JwtAuthGuard, RolesGuard, ShopOwns('products'))
    @Roles('admin', 'staff')
    addStock(@Req() req, @Param('id') id: string, @Body() body: AddStockDto) {
        return this.productsService.addStock(+id, body.qty, req.user.shopId, req.user.userId);
    }

    @Get(':id/stock/history')
    @UseGuards(JwtAuthGuard, ShopOwns('products'))
    getStockHistory(@Param('id') id: string) {
        return this.productsService.getStockHistory(+id);
    }
}
