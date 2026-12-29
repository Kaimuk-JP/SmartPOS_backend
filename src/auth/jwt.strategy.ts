
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from '../supabase/supabase.service';
import { currentStaffRole } from './current-staff-role';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
    constructor(private configService: ConfigService, private readonly supabase: SupabaseService) {
        super({
            jwtFromRequest: ExtractJwt.fromExtractors([
                (request: any) => request?.cookies?.access_token,
                ExtractJwt.fromAuthHeaderAsBearerToken(), // Fallback
            ]),
            ignoreExpiration: false,
            secretOrKey: (() => { const s = configService.get<string>('JWT_SECRET'); if (!s) throw new Error('JWT_SECRET is required'); return s; })(),
        });
    }

    async validate(payload: any) {
        const role = await currentStaffRole(this.supabase, payload.sub);
        if (!role) throw new UnauthorizedException();
        return {
            userId: payload.sub,
            username: payload.username,
            role,
            shopName: payload.shopName,
            shopId: payload.shopId
        };
    }
}
