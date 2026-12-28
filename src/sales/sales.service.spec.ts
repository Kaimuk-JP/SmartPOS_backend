import { HttpException, HttpStatus } from '@nestjs/common';
import { SalesService, toSaleHttpException } from './sales.service';
import { SupabaseService } from '../supabase/supabase.service';
import { StaffLogsService } from '../staff-logs/staff-logs.service';
import { CreateSaleDto } from './dto/sale.dto';

function makeService(rpcResult: { data: unknown; error: unknown }) {
  const rpc = jest.fn().mockResolvedValue(rpcResult);
  const supabase = { getClient: () => ({ rpc }) } as unknown as SupabaseService;
  const createLog = jest.fn().mockResolvedValue(undefined);
  const staffLogs = { createLog } as unknown as StaffLogsService;
  const service = new SalesService(supabase, staffLogs);
  return { service, rpc, createLog };
}

const dto: CreateSaleDto = {
  customerId: 3,
  items: [{ productId: 10, productName: 'x', price: 1, quantity: 2 }],
  subtotal: 999,
  discount: 0,
  total: 168.3,
  paymentMethod: 'cash',
  amountReceived: 200,
  pointsRedeemed: 1000,
  couponCode: 'welcome001',
  staffId: 1,
};

describe('SalesService.create', () => {
  it('ส่งข้อมูลที่จำเป็นให้ pos_create_sale ราคาจากหน้าจอไม่ถูกส่ง', async () => {
    const { service, rpc } = makeService({
      data: { id: 5, bill_number: 'sm2612690001', total: 168.3 },
      error: null,
    });
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({
        id: 5,
        billNumber: 'sm2612690001',
        total: 168.3,
      } as never);

    await service.create(dto, 'SmartPOS', 'SHOP-1');

    expect(rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe('pos_create_sale');
    expect(args.p_sale).toMatchObject({
      items: [{ product_id: 10, quantity: 2, product_name: 'x' }],
      customer_id: 3,
      staff_id: 1,
      shop_id: 'SHOP-1',
      points_redeemed: 1000,
      coupon_code: 'welcome001',
      client_total: 168.3,
      payment_method: 'cash',
      amount_received: 200,
      status: 'completed',
    });
    expect(args.p_sale.bill_prefix).toMatch(/^sm\d{6}$/);
    expect(args.p_sale.items[0]).not.toHaveProperty('price');
    expect(args.p_sale).not.toHaveProperty('subtotal');
  });

  it('บันทึกสำเร็จแล้วเขียน staff log', async () => {
    const { service, createLog } = makeService({
      data: { id: 5, bill_number: 'sm2612690001', total: 168.3 },
      error: null,
    });
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({
        id: 5,
        billNumber: 'sm2612690001',
        total: 168.3,
      } as never);

    await service.create(dto, 'SmartPOS', 'SHOP-1');

    expect(createLog).toHaveBeenCalledWith(1, 'CREATE_SALE', {
      saleId: 5,
      billNumber: 'sm2612690001',
      total: 168.3,
    });
  });

  it('ฐานข้อมูลปฏิเสธ ไม่เขียน staff log และโยน HttpException', async () => {
    const { service, createLog } = makeService({
      data: null,
      error: {
        code: 'SPPTS',
        message: 'แต้มของลูกค้าไม่พอ',
        details: null,
        hint: null,
      },
    });

    await expect(
      service.create(dto, 'SmartPOS', 'SHOP-1'),
    ).rejects.toMatchObject({ status: HttpStatus.CONFLICT });
    expect(createLog).not.toHaveBeenCalled();
  });
});

describe('toSaleHttpException', () => {
  const body = (e: HttpException) => e.getResponse() as Record<string, unknown>;

  it('ยอดไม่ตรง -> 409 พร้อมยอดที่ถูก', () => {
    const e = toSaleHttpException({
      code: 'SPMIS',
      message: 'ยอดเงินไม่ตรงกับราคาในระบบ',
      details: '{"total": 490, "client_total": 480}',
    });
    expect(e.getStatus()).toBe(409);
    expect(body(e)).toMatchObject({
      code: 'TOTAL_MISMATCH',
      expected: { total: 490, client_total: 480 },
    });
    expect(body(e).message).toBe('ยอดเงินไม่ตรงกับราคาในระบบ');
  });

  it.each([
    ['SPPTS', 409, 'INSUFFICIENT_POINTS'],
    ['SPCPN', 409, 'COUPON_INVALID'],
    ['SPINV', 400, 'INVALID_SALE'],
    ['SPPRD', 400, 'INVALID_SALE'],
    ['SPCUS', 400, 'INVALID_SALE'],
  ])('%s -> %p %s', (code, status, appCode) => {
    const e = toSaleHttpException({ code, message: 'ข้อความ' });
    expect(e.getStatus()).toBe(status);
    expect(body(e)).toMatchObject({ code: appCode, message: 'ข้อความ' });
  });

  it('ยังไม่ได้ลง migration -> 500 พร้อมบอกสาเหตุ', () => {
    const spy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const e = toSaleHttpException({
      code: 'PGRST202',
      message: 'Could not find the function',
    });
    expect(e.getStatus()).toBe(500);
    expect(String(e.getResponse())).toContain('migration 04');
    spy.mockRestore();
  });
});
