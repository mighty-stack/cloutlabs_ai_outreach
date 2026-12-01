import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { OutreachAdminController } from './admin.controller';
import { ConsoleController } from './console.controller';
import { OutreachBrands } from './brands.service';
import { OutreachDiscovery } from './discovery.service';
import { OutreachForms } from './forms.service';
import { OutreachCreators } from './creators.service';
import { OutreachDrafter } from './drafter.service';
import { OutreachEvents } from './events.service';
import { OutreachHooksController } from './hooks.controller';
import { OutreachInbound } from './inbound.service';
import { OutreachLimits } from './limits.service';
import { OutreachController, OutreachPublicController } from './outreach.controller';
import { OutreachPlanner } from './planner.service';
import { OutreachProviders } from './providers.service';
import { OutreachSender } from './sender.service';

/** CloutLabs AI Outreach Agent: plans, writes, sends and sorts replies for brand outreach on creators' behalf. Off until OUTREACH_ENABLED=true. */
@Module({
  imports: [AiModule],
  controllers: [OutreachController, OutreachPublicController, OutreachAdminController, ConsoleController, OutreachHooksController],
  providers: [OutreachEvents, OutreachProviders, OutreachLimits, OutreachCreators, OutreachBrands, OutreachDiscovery, OutreachForms, OutreachPlanner, OutreachDrafter, OutreachSender, OutreachInbound],
  exports: [OutreachInbound, OutreachPlanner, OutreachDrafter, OutreachSender, OutreachCreators, OutreachBrands, OutreachDiscovery, OutreachForms, OutreachLimits],
})
export class OutreachModule {}
