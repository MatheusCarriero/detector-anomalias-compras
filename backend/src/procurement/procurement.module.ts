import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PurchaseLocalGuard } from '../purchases/purchase-http.js';
import { ProcurementRepository } from './procurement.repository.js';
import { ProcurementPython } from './procurement-python.js';
import { ProcurementController } from './procurement.controller.js';
import { PurchaseModule } from '../purchases/purchase.module.js';
@Module({imports:[PrismaModule],controllers:[ProcurementController],providers:[PurchaseLocalGuard,ProcurementPython,
  {provide:ProcurementRepository,inject:[PrismaService],useFactory:(prisma:PrismaService)=>new ProcurementRepository(prisma)}]})
export class ProcurementModule {}

// One HTTP application and one shared PrismaModule/client; isolated domain modules.
@Module({imports:[PurchaseModule,ProcurementModule]})
export class PurchaseApiModule {}
