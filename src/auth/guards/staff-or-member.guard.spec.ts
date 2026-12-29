import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { StaffOrMemberGuard } from './staff-or-member.guard';
import { signMemberToken, verifyStaffToken } from '../member-token';

const SECRET = 'test-secret-test-secret-test-secret-1234';
const jwt = new JwtService();

const ctx = (req: any): ExecutionContext => ({ switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext;
const reqOf = (headers: Record<string, string>, params: Record<string, string>, cookies: Record<string, string> = {}) => ({ headers, params, cookies, user: undefined as any });

// ตาราง admins ปลอม: id -> role ปัจจุบันในฐานข้อมูล
const roles: Record<string, string> = { '1': 'staff', '2': 'admin', '3': 'disabled' };
const supabase: any = {
  getClient: () => ({
    from: () => ({
      select: () => ({
        eq: (_c: string, id: unknown) => ({
          maybeSingle: async () => ({ data: roles[String(id)] ? { role: roles[String(id)] } : null, error: null }),
        }),
      }),
    }),
  }),
};

describe('StaffOrMemberGuard', () => {
  const guard = new StaffOrMemberGuard(supabase);
  beforeAll(() => { process.env.JWT_SECRET = SECRET; });

  it('rejects a request with no token', async () => {
    await expect(guard.canActivate(ctx(reqOf({}, { id: '5' })))).rejects.toThrow(UnauthorizedException);
  });

  it('lets a member read their own record', async () => {
    const t = signMemberToken(5, 'SHOP');
    await expect(guard.canActivate(ctx(reqOf({ 'x-member-token': t }, { id: '5' })))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(reqOf({ 'x-member-token': t }, { customerId: '5' })))).resolves.toBe(true);
  });

  it("blocks a member from another customer's record", async () => {
    const t = signMemberToken(5, 'SHOP');
    await expect(guard.canActivate(ctx(reqOf({ 'x-member-token': t }, { id: '6' })))).rejects.toThrow(ForbiddenException);
  });

  it('lets staff and admin through (header or cookie)', async () => {
    const staff = jwt.sign({ sub: 1, username: 'a', role: 'staff', shopId: 'S' }, { secret: SECRET });
    const admin = jwt.sign({ sub: 2, username: 'b', role: 'admin', shopId: 'S' }, { secret: SECRET });
    await expect(guard.canActivate(ctx(reqOf({ authorization: 'Bearer ' + staff }, { id: '9' })))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(reqOf({}, { id: '9' }, { access_token: admin })))).resolves.toBe(true);
  });

  it('rejects a still-valid token of staff who were disabled or deleted', async () => {
    const disabled = jwt.sign({ sub: 3, role: 'staff', shopId: 'S' }, { secret: SECRET });
    const deleted = jwt.sign({ sub: 99, role: 'staff', shopId: 'S' }, { secret: SECRET });
    await expect(guard.canActivate(ctx(reqOf({ authorization: 'Bearer ' + disabled }, { id: '1' })))).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(ctx(reqOf({ authorization: 'Bearer ' + deleted }, { id: '1' })))).rejects.toThrow(UnauthorizedException);
  });

  it('uses the role in the database, not the one in the token', async () => {
    const promoted = jwt.sign({ sub: 1, role: 'admin', shopId: 'S' }, { secret: SECRET });
    const req = reqOf({ authorization: 'Bearer ' + promoted }, { id: '1' });
    await guard.canActivate(ctx(req));
    expect(req.user.role).toBe('staff');
  });

  it('rejects tokens signed with a different secret or with an unknown role', async () => {
    const forged = jwt.sign({ sub: 1, role: 'admin' }, { secret: 'some-other-secret-some-other-secret' });
    const norole = jwt.sign({ sub: 1, role: 'guest' }, { secret: SECRET });
    await expect(guard.canActivate(ctx(reqOf({ authorization: 'Bearer ' + forged }, { id: '1' })))).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(ctx(reqOf({ authorization: 'Bearer ' + norole }, { id: '1' })))).rejects.toThrow(UnauthorizedException);
  });

  it('a member token is NOT accepted as a staff token (cannot reach staff-only routes)', () => {
    const t = signMemberToken(5, 'SHOP');
    expect(verifyStaffToken(t)).toBeNull();
  });

  it('a staff token is NOT accepted as a member token', async () => {
    const staff = jwt.sign({ sub: 1, role: 'staff' }, { secret: SECRET });
    await expect(guard.canActivate(ctx(reqOf({ 'x-member-token': staff }, { id: '1' })))).rejects.toThrow(UnauthorizedException);
  });
});
