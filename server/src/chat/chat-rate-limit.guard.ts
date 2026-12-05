import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { extractClientIp } from '../common/utils/client-ip.util.js';
import { ChatQuotaService } from './chat-quota.service.js';

@Injectable()
export class ChatRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(ChatRateLimitGuard.name);

  constructor(private readonly chatQuotaService: ChatQuotaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const ip = extractClientIp(req);

    let rateResult;
    try {
      rateResult = await this.chatQuotaService.checkSlidingWindowRateLimit(ip);
    } catch (err) {
      this.logger.error('Redis 滑动窗口限流检查失败', err);
      throw new ServiceUnavailableException('限流服务暂时不可用，请稍后重试');
    }

    if (!rateResult.allowed) {
      res.setHeader('Retry-After', String(rateResult.retryAfterSec));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: `请求过于频繁，请 ${rateResult.retryAfterSec} 秒后再试`,
          retryAfterSec: rateResult.retryAfterSec,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // 日配额在此仅做只读预检（不扣减），避免非法 400/404 请求或命中缓存时白扣用户每日次数；
    // 真实扣减放在 ChatService 未命中缓存、即将调用大模型前执行。
    let quotaResult;
    try {
      quotaResult = await this.chatQuotaService.checkDailyQuotaAvailable(ip);
    } catch (err) {
      this.logger.error('Redis 每日配额预检失败', err);
      throw new ServiceUnavailableException('配额服务暂时不可用，请稍后重试');
    }

    if (!quotaResult.allowed) {
      const message =
        quotaResult.blockedBy === 'global'
          ? `全站今日演示额度已用完（上限 ${quotaResult.globalLimit} 次），请明天再试`
          : `今日单 IP 体验次数已达上限（${quotaResult.ipLimit} 次），请明天再试`;

      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message,
          blockedBy: quotaResult.blockedBy,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}
