import { Module } from '@nestjs/common';
import { PartnerModule } from './partner/partner.module';
import { OutreachModule } from './outreach/outreach.module';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AuthGuard } from './auth/auth.guard';
import { AuthModule } from './auth/auth.module';
import { IdempotencyInterceptor } from './common/idempotency';
import { ProblemFilter } from './common/problem.filter';
import { CoreModule } from './core.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [CoreModule, AuthModule, PartnerModule, OutreachModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule {}
