import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { extractClientSessionId } from '../common/utils/client-session.util.js';
import type {
  ConversationRecord,
  MessageRecord,
} from './conversations.constants.js';
import {
  ConversationsService,
  type CreateConversationInput,
} from './conversations.service.js';

@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversationsService: ConversationsService) {}

  @Get()
  async findAll(@Req() req: Request): Promise<ConversationRecord[]> {
    const clientId = extractClientSessionId(req);
    return this.conversationsService.listConversations(clientId);
  }

  @Post()
  async create(
    @Req() req: Request,
    @Body() body: CreateConversationInput | undefined,
  ): Promise<ConversationRecord> {
    if (body !== undefined && (typeof body !== 'object' || body === null)) {
      throw new BadRequestException('请求体格式错误');
    }
    const clientId = extractClientSessionId(req);
    return this.conversationsService.createConversation(body, clientId);
  }

  @Get(':id/messages')
  async getMessages(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<MessageRecord[]> {
    const clientId = extractClientSessionId(req);
    return this.conversationsService.listMessages(id, clientId);
  }

  @Delete(':id')
  async remove(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deleted: true; id: string }> {
    const clientId = extractClientSessionId(req);
    return this.conversationsService.deleteConversation(id, clientId);
  }
}
