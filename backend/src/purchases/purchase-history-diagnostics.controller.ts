import { Controller, Get, Inject, Param, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { PurchaseHttpError, PurchaseLocalGuard, purchaseValue } from './purchase-http.js';
import { PurchaseHistoryDiagnosticsService } from './purchase-history-diagnostics.service.js';

@Controller('p4/purchases/:id/history-diagnostics')
@UseGuards(PurchaseLocalGuard)
export class PurchaseHistoryDiagnosticsController {
  constructor(@Inject(PurchaseHistoryDiagnosticsService) private readonly service: PurchaseHistoryDiagnosticsService) {}

  @Get()
  async diagnose(@Param('id') id: string, @Req() request: Request) {
    if (Object.keys(request.query).length || id.length !== 36 || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
      throw new PurchaseHttpError('P4_INVALID_REQUEST');
    }
    return purchaseValue(await this.service.diagnose(id));
  }
}
