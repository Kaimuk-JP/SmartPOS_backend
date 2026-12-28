import { Controller, Get, Post, Body, Delete, Req, UseGuards } from '@nestjs/common';
import { CartService } from './cart.service';
import { UpdateCartDto } from './dto/cart.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@Controller('cart')
@UseGuards(JwtAuthGuard)
export class CartController {
    constructor(private readonly cartService: CartService) { }

    @Get()
    // ตะกร้าผูกกับพนักงานที่ล็อกอิน ห้ามรับ staffId จากผู้เรียก ไม่งั้นร้านอื่นเห็นตะกร้ากัน
    getCart(@Req() req) {
        return this.cartService.getCart(String(req.user.userId));
    }

    @Post()
    updateCart(@Body() dto: UpdateCartDto, @Req() req) {
        return this.cartService.updateCart(dto, String(req.user.userId));
    }

    @Delete()
    clearCart(@Req() req) {
        return this.cartService.clearCart(String(req.user.userId));
    }
}
