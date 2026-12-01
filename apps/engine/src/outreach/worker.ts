import { Injectable } from '@nestjs/common';
import { Job } from 'bullmq';
import { MaintenanceService } from '../maintenance/maintenance.service';
import { QUEUES } from '../queues/queue.service';
import { WebhooksService } from '../partner/webhooks.service';
import { OutreachDrafter } from './drafter.service';
import { OutreachDiscovery } from './discovery.service';
import { OutreachInbound } from './inbound.service';
import { OutreachPlanner } from './planner.service';
import { OutreachSender } from './sender.service';

export const SCHEDULES = [
  { queue: QUEUES.maintenance, id: 'hourly', name: 'hourly', pattern: '7 * * * *' },
  { queue: QUEUES.webhooks, id: 'webhooks', name: 'tick', pattern: '* * * * *' },
  { queue: QUEUES.send, id: 'outreach-plan', name: 'outreach-plan', pattern: '*/10 * * * *' },
  { queue: QUEUES.ai, id: 'outreach-draft', name: 'outreach-draft', pattern: '*/3 * * * *' },
  { queue: QUEUES.send, id: 'outreach-send', name: 'outreach-send', pattern: '* * * * *' },
] as const;

@Injectable()
export class OutreachJobHandlers {
  constructor(
    private readonly maintenance: MaintenanceService,
    private readonly webhooks: WebhooksService,
    private readonly outreachPlanner: OutreachPlanner,
    private readonly outreachDrafter: OutreachDrafter,
    private readonly outreachSender: OutreachSender,
    private readonly outreachInbound: OutreachInbound,
    private readonly outreachDiscovery: OutreachDiscovery,
  ) {}

  handlers(): Record<string, (job: Job) => Promise<unknown>> {
    return {
      [`${QUEUES.maintenance}:hourly`]: () => this.maintenance.hourly(),
      [`${QUEUES.webhooks}:tick`]: () => this.webhooks.deliver(),
      [`${QUEUES.send}:outreach-plan`]: () => this.outreachPlanner.planAll(),
      [`${QUEUES.ai}:outreach-draft`]: () => this.outreachDrafter.draftDue(),
      [`${QUEUES.send}:outreach-send`]: () => this.outreachSender.sendDue(),
      [`${QUEUES.ai}:outreach_reply_sort`]: (job) => this.outreachInbound.sort((job.data as { replyId: string }).replyId),
      [`${QUEUES.discovery}:run`]: (job) => this.outreachDiscovery.run((job.data as { runId: string }).runId),
    };
  }
}
