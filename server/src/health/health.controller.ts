import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { HealthService } from './health.service.js';

@Controller('health')
export class HealthController {
    constructor(private readonly healthService: HealthService) { }
    @Get()
    async healthCheck(): Promise<{
        status: 'ok' | 'error',
        services: {
            postgres: 'up' | 'down',
            redis: 'up' | 'down',
        },
        timestamp: string
    }> {
        const result = await this.healthService.check()
        if (result.status === 'ok') {
            return result
        }
        throw new ServiceUnavailableException(result)
    }
}