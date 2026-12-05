import {
  Body,
  Controller,
  Logger,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { extractClientIp } from '../common/utils/client-ip.util.js';
import { extractClientSessionId } from '../common/utils/client-session.util.js';
import type { ChatStreamRequest, SseEventName } from './chat.constants.js';
import { ChatRateLimitGuard } from './chat-rate-limit.guard.js';
import { ChatService } from './chat.service.js';

@Controller('chat')
export class ChatController {
  private readonly logger = new Logger(ChatController.name);

  constructor(private readonly chatService: ChatService) {}

  @Post('stream')
  @UseGuards(ChatRateLimitGuard)
  async stream(
    @Req() req: Request,
    @Body() body: ChatStreamRequest | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const clientIp = extractClientIp(req);
    const clientId = extractClientSessionId(req);

    // 1. 进入 SSE 之前先完成入参校验（非法请求直接走 NestJS 标准 400 / 404 JSON 响应，不扣日配额）
    const ctx = await this.chatService.prepareContext(body, clientId);

    // 2. 设置 SSE 响应头并立刻刷出，关闭 Nginx 代理缓冲
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    // 3. 监听前端断连 / 停止生成，联动取消上游大模型请求
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const emit = (event: SseEventName, data: unknown): void => {
      if (res.writableEnded || abortController.signal.aborted) {
        return;
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      await this.chatService.executeStream(
        ctx,
        clientIp,
        emit,
        abortController.signal,
      );
    } catch (err) {
      if (abortController.signal.aborted) {
        return;
      }
      const message =
        err instanceof Error && err.message.trim()
          ? err.message
          : '问答流式处理失败，请稍后重试';
      this.logger.error(`SSE 问答异常: ${message}`, err);
      emit('error', { message });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  }
}
