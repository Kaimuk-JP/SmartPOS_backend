import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { StaffLogsService } from '../staff-logs/staff-logs.service';
import { SALE_CREATED, SaleCreatedEvent } from './sale-events';

// บันทึกการใช้งานพนักงาน (CREATE_SALE) ไม่จำเป็นต้องเสร็จก่อนตอบหน้าจอ และถ้าพลาดก็ไม่กระทบบิล
@Injectable()
export class SaleCreatedListener {
  private readonly logger = new Logger(SaleCreatedListener.name);

  constructor(private readonly staffLogsService: StaffLogsService) {}

  @OnEvent(SALE_CREATED, { async: true, suppressErrors: true })
  async logStaffAction(event: SaleCreatedEvent): Promise<void> {
    if (!event.staffId) return;
    try {
      await this.staffLogsService.createLog(event.staffId, 'CREATE_SALE', {
        saleId: event.saleId,
        billNumber: event.billNumber,
        total: event.total,
      });
    } catch (err) {
      this.logger.error(
        `บันทึก staff log ของบิล ${event.billNumber} ไม่สำเร็จ`,
        err as Error,
      );
    }
  }
}
