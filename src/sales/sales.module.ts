import { Module } from '@nestjs/common';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';
import { SaleCreatedListener } from './sale-created.listener';

@Module({
    controllers: [SalesController],
    providers: [SalesService, SaleCreatedListener],
    exports: [SalesService],
})
export class SalesModule { }
