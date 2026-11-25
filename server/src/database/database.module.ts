import { Global, Inject, Logger, Module, OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Pool } from "pg";
import { Redis } from 'ioredis'
import { PG_POOL, REDIS_CLIENT } from "./database.constants.js";

const logger = new Logger('Database')
@Global()
@Module({
    providers: [
        {
            provide: PG_POOL,
            inject: [ConfigService],
            useFactory: (config: ConfigService) => {
                const DATABASE_URL = config.getOrThrow<string>('DATABASE_URL')
                const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 })
                pool.on('error', (err) => logger.error('PostgreSQl连接错误:', err))
                return pool
            }
        },
        {
            provide: REDIS_CLIENT,
            inject: [ConfigService],
            useFactory: (config: ConfigService) => {
                const REDIS_URL = config.getOrThrow<string>('REDIS_URL')
                const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2, connectTimeout: 3000 })
                redis.on('error', (err) => logger.error('Redis连接错误:', err))
                return redis
            }
        }
    ],
    exports: [PG_POOL, REDIS_CLIENT]
})
export class DatabaseModule implements OnApplicationShutdown {
    constructor(
        @Inject(PG_POOL) private readonly pool: Pool,
        @Inject(REDIS_CLIENT) private readonly redis: Redis,
    ) { }
    async onApplicationShutdown() {
        await Promise.allSettled([this.pool.end(), this.redis.quit()])
    }
}
