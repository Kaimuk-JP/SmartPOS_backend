import { IsBoolean, IsInt, IsOptional, IsString, Min } from 'class-validator';

// ทุกช่องต้องมี decorator เพราะ ValidationPipe ตั้ง whitelist: true ช่องที่ไม่มีจะถูกตัดทิ้ง
export class CreateRewardDto {
    @IsString()
    title: string;

    @IsOptional()
    @IsString()
    description?: string;

    @IsInt()
    @Min(1)
    pointsRequired: number;

    @IsInt()
    @Min(0)
    stock: number;

    @IsOptional()
    @IsString()
    imageUrl?: string;
}

export class UpdateRewardDto {
    @IsOptional()
    @IsString()
    title?: string;

    @IsOptional()
    @IsString()
    description?: string;

    @IsOptional()
    @IsInt()
    @Min(1)
    pointsRequired?: number;

    @IsOptional()
    @IsInt()
    @Min(0)
    stock?: number;

    @IsOptional()
    @IsString()
    imageUrl?: string;

    @IsOptional()
    @IsBoolean()
    isActive?: boolean;
}

export class RedeemRewardDto {
    @IsInt()
    customerId: number;

    @IsInt()
    rewardId: number;
}
