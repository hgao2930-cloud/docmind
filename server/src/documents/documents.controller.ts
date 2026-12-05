import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { DocumentsService } from './documents.service.js';
import type {
  DocumentChunkRecord,
  DocumentRecord,
} from './documents.constants.js';

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 12 * 1024 * 1024 } }),
  )
  async upload(@UploadedFile() file: Express.Multer.File | undefined) {
    return await this.documentsService.uploadDocument(file);
  }

  @Get()
  async findAll(): Promise<DocumentRecord[]> {
    return this.documentsService.listDocuments();
  }

  @Get(':id/chunks')
  async getChunks(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('limit') limit?: string,
  ): Promise<DocumentChunkRecord[]> {
    return this.documentsService.findChunks(
      id,
      limit !== undefined ? Number(limit) : undefined,
    );
  }

  @Post(':id/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  async retry(@Param('id', ParseUUIDPipe) id: string): Promise<DocumentRecord> {
    return this.documentsService.retryDocument(id);
  }

  @Delete(':id')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deleted: true; id: string }> {
    return this.documentsService.deleteDocument(id);
  }
}
