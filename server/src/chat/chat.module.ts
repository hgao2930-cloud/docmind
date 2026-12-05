import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { ChatCacheService } from './chat-cache.service.js';
import { ChatQuotaService } from './chat-quota.service.js';
import { ChatRateLimitGuard } from './chat-rate-limit.guard.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import { QuotaController } from './quota.controller.js';

@Module({
  imports: [AiModule, ConversationsModule],
  controllers: [ChatController, QuotaController],
  providers: [
    ChatService,
    ChatCacheService,
    ChatQuotaService,
    ChatRateLimitGuard,
  ],
  exports: [ChatQuotaService, ChatCacheService],
})
export class ChatModule {}
