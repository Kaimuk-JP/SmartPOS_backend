import { ExecutionContext, NotFoundException } from '@nestjs/common';
import { ShopOwns } from './shop-owns.guard';
import { SupabaseService } from '../../supabase/supabase.service';

// ฐานข้อมูลปลอม: แถว id 7 เป็นของร้าน A
function fakeSupabase() {
  const calls: Array<[string, ...unknown[]]> = [];
  const filters: Record<string, unknown> = {};
  const query: any = {
    select: (s: string) => (calls.push(['select', s]), query),
    eq: (col: string, val: unknown) => ((filters[col] = val), query),
    maybeSingle: async () => {
      const shop = filters['shop_id'] ?? filters['owner.shop_id'];
      return { data: String(filters['id']) === '7' && shop === 'A' ? { id: 7 } : null };
    },
  };
  const client = { from: (t: string) => (calls.push(['from', t]), query) };
  return { service: { getClient: () => client } as unknown as SupabaseService, calls };
}

const ctx = (req: any): ExecutionContext =>
  ({ switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext;

describe('ShopOwns', () => {
  it('lets staff of the owning shop through', async () => {
    const { service } = fakeSupabase();
    const guard = new (ShopOwns('customers'))(service);
    await expect(guard.canActivate(ctx({ user: { shopId: 'A' }, params: { id: '7' } }))).resolves.toBe(true);
  });

  it("returns 404 for another shop's row", async () => {
    const { service } = fakeSupabase();
    const guard = new (ShopOwns('customers'))(service);
    await expect(guard.canActivate(ctx({ user: { shopId: 'B' }, params: { id: '7' } }))).rejects.toThrow(NotFoundException);
  });

  it('returns 404 when the token has no shop', async () => {
    const { service } = fakeSupabase();
    const guard = new (ShopOwns('customers'))(service);
    await expect(guard.canActivate(ctx({ user: {}, params: { id: '7' } }))).rejects.toThrow(NotFoundException);
  });

  it('checks the shop through another table and reads the named param', async () => {
    const { service, calls } = fakeSupabase();
    const guard = new (ShopOwns('sales', 'saleId', 'admins'))(service);
    await expect(guard.canActivate(ctx({ user: { shopId: 'A' }, params: { saleId: '7' } }))).resolves.toBe(true);
    expect(calls).toContainEqual(['select', 'id, owner:admins!inner(shop_id)']);
  });

  it('lets a member through (StaffOrMemberGuard already limited them to their own record)', async () => {
    const { service } = fakeSupabase();
    const guard = new (ShopOwns('customers'))(service);
    await expect(guard.canActivate(ctx({ member: { customerId: 7 }, params: { id: '7' } }))).resolves.toBe(true);
  });
});
