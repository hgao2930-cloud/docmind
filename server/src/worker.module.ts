import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AiModule } from './ai/ai.module.js';
import { DatabaseModule } from './database/database.module.js';
import { DocumentProcessor } from './documents/document.processor.js';
import { DOCUMENT_INGESTION_QUEUE } from './documents/documents.constants.js';
import { createBullRootModule } from './queue/bull-config.util.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../.env', '.env'],
      validate: (config: Record<string, unknown>) => {
        const requiredKeys = ['DATABASE_URL', 'REDIS_URL'];
        for (const key of requiredKeys) {
          if (typeof config[key] !== 'string' || !config[key].trim()) {
            throw new Error(`Missing required environment variable: ${key}`);
          }
        }
        return config;
      },
    }),
    DatabaseModule,
    createBullRootModule(),
    AiModule,
    BullModule.registerQueue({ name: DOCUMENT_INGESTION_QUEUE }),
  ],
  providers: [DocumentProcessor],
})
export class WorkerModule {}
