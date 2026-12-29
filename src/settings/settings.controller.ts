import { Controller, Get, Put, Body, UseGuards, HttpException, HttpStatus, Req } from '@nestjs/common';
import { SettingsService } from './settings.service';
import { UpdateSettingsDto } from './dto/update-settings.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';

@Controller('settings')
export class SettingsController {
    constructor(private readonly settingsService: SettingsService) { }

    @Get()
    @UseGuards(JwtAuthGuard)
    async getSettings(@Req() req) {
        return await this.settingsService.getSettings(req.user.shopId);
    }

    // เฉพาะแอดมิน: เลขพร้อมเพย์อยู่ในนี้ ถ้าพนักงานแก้ได้ เงินจาก QR จะเข้าบัญชีพนักงาน
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('admin')
    @Put()
    async updateSettings(@Body() dto: UpdateSettingsDto, @Req() req) {
        try {
            return await this.settingsService.updateSettings(dto, req.user.shopId);
        } catch (error) {
            throw new HttpException('Failed to update settings', HttpStatus.INTERNAL_SERVER_ERROR);
        }
    }
}
