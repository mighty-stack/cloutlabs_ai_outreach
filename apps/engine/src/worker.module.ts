import { Module } from '@nestjs/common';
import { CoreModule } from './core.module';
import { MaintenanceService } from './maintenance/maintenance.service';
import { PartnerModule } from './partner/partner.module';
import { OutreachModule } from './outreach/outreach.module';
import { OutreachJobHandlers } from './outreach/worker';

/** Providers used by the outreach and shared-infrastructure background jobs. */
@Module({
  imports: [CoreModule, PartnerModule, OutreachModule],
  providers: [MaintenanceService, OutreachJobHandlers],
  exports: [OutreachJobHandlers],
})
export class WorkerModule {}
