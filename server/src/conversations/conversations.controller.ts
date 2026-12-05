import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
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
  async findAll(): Promise<ConversationRecord[]> {
    return this.conversationsService.listConversations();
  }

  @Post()
  async create(
    @Body() body: CreateConversationInput | undefined,
  ): Promise<ConversationRecord> {
    if (body !== undefined && (typeof body !== 'object' || body === null)) {
      throw new BadRequestException('请求体格式错误');
    }
    return this.conversationsService.createConversation(body);
  }

  @Get(':id/messages')
  async getMessages(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<MessageRecord[]> {
    return this.conversationsService.listMessages(id);
  }

  @Delete(':id')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deleted: true; id: string }> {
    return this.conversationsService.deleteConversation(id);
  }
}
