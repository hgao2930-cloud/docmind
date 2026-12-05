import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { extractClientIp } from '../common/utils/client-ip.util.js';
import { ChatQuotaService, type QuotaStatus } from './chat-quota.service.js';

@Controller('quota')
export class QuotaController {
  constructor(private readonly chatQuotaService: ChatQuotaService) {}

  @Get()
  async getQuota(@Req() req: Request): Promise<QuotaStatus> {
    const ip = extractClientIp(req);
    return this.chatQuotaService.getQuotaStatus(ip);
  }
}
