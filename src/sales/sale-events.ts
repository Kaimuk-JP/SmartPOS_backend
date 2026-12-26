// event ภายในโปรเซส (@nestjs/event-emitter) สำหรับงานรองหลังบิลบันทึกเสร็จแล้ว
// งานที่ต้องสำเร็จพร้อมบิล (สต็อก แต้ม คูปอง) อยู่ใน pos_create_sale ใน transaction เดียว ไม่ใช้ event
export const SALE_CREATED = 'sale.created';

export class SaleCreatedEvent {
  constructor(
    public readonly saleId: number,
    public readonly billNumber: string,
    public readonly total: number,
    public readonly staffId?: number,
  ) {}
}
