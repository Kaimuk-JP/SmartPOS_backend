import { IsString, IsNotEmpty, IsOptional, MinLength } from 'class-validator';

export class CreateStaffDto {
    @IsString()
    @IsNotEmpty()
    name: string;

    @IsString()
    @IsNotEmpty()
    username: string;

    @IsString()
    @MinLength(8, { message: 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว' })
    password: string;

    @IsOptional()
    @IsString()
    shop_name?: string;
}

export class UpdateStaffDto {
    @IsOptional()
    @IsString()
    name?: string;

    @IsOptional()
    @IsString()
    @MinLength(8, { message: 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว' })
    password?: string;

    @IsOptional()
    @IsString()
    shop_name?: string;
}
