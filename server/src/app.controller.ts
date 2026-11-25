import { Controller, Get,Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { Redis} from 'ioredis'
import { AppService } from './app.service.js';
import { PG_POOL,REDIS_CLIENT } from './database/database.constants.js';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    @Inject(PG_POOL) private readonly pool:Pool,
    @Inject(REDIS_CLIENT) private readonly redis:Redis
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
  @Get('ping-db')
  async pingDb(){
    const pg = await this.pool.query('SELECT 1 AS OK')
    const redis = await this.redis.ping()
    return {pg:pg.rows[0],redis}
  }
}
