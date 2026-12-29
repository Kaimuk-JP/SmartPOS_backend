
import { IsNotEmpty, IsString, IsOptional, MinLength } from 'class-validator';

export class RegisterDto {
    @IsString()
    @IsNotEmpty()
    username: string;

    @IsString()
    @MinLength(8, { message: 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว' })
    password: string;

    @IsString()
    @IsOptional()
    shopName?: string;
}
