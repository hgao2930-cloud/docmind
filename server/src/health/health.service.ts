import { Inject, Injectable, Logger } from "@nestjs/common";
import { PG_POOL, REDIS_CLIENT } from "../database/database.constants.js";
import { Pool } from "pg";
import { Redis } from "ioredis";

@Injectable()
export class HealthService {
    private logger = new Logger(HealthService.name)
    constructor(
        @Inject(PG_POOL) private readonly pool: Pool,
        @Inject(REDIS_CLIENT) private readonly redis: Redis
    ) { }
    private async checkPg(): Promise<'up' | 'down'> {
        try {
            await this.pool.query('SELECT 1')
            return 'up'
        }
        catch (err) {
            this.logger.error('postgreSql连接失败:', err)
            return 'down'
        }
    }
    private async checkRedis(): Promise<'up' | 'down'> {
        if(this.redis.status !== 'ready'){
            return 'down'
        }
        try {
            await this.redis.ping()
            return 'up'
        }
        catch (err) {
            this.logger.error('Redis连接失败:', err)
            return 'down'
        }
    }
    async check(): Promise<{
        status: 'ok' | 'error',
        services: {
            postgres: 'up' | 'down',
            redis: 'up' | 'down',
        },
        timestamp: string
    }> {
        const [pgUp, redisUp] = await Promise.all([this.checkPg(), this.checkRedis()])
        return {
            status: pgUp === 'up' && redisUp === 'up' ? 'ok' : 'error',
            services: {
                postgres: pgUp,
                redis: redisUp,
            },
            timestamp: new Date().toISOString(),
        }
    }
}