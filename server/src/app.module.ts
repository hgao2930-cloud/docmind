import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { AiModule } from './ai/ai.module.js';

@Module({
  imports: [ConfigModule.forRoot({
    isGlobal: true,
    envFilePath: ['../.env', '.env'],
    validate: (config: Record<string, unknown>) => {
      const requiredKeys = ['DATABASE_URL', 'REDIS_URL'];
      for (const key of requiredKeys) {
        if (typeof config[key] !== 'string' || !config[key].trim()) {
          throw new Error(`Missing required environment variable: ${key}`);
        }
      }
      return config
    }
  }),DatabaseModule,HealthModule,AiModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule { }
