import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { DOCUMENT_INGESTION_QUEUE } from './documents.constants.js';

@Module({
  imports: [
    BullModule.registerQueue({ name: DOCUMENT_INGESTION_QUEUE }),
  ],
  controllers: [
    DocumentsController
  ],
  providers: [
    DocumentsService
  ],
})
export class DocumentsModule {}