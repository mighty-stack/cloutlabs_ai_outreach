import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { Actor, Auth, CurrentActor } from '../auth/actor';
import { Uuid, ZodPipe } from '../common/zod';
import { EVENT_TYPES, WebhooksService } from './webhooks.service';

const WebhookInput = z.object({
  url: z.url().max(500),
  events: z.array(z.enum(EVENT_TYPES)).min(1).max(EVENT_TYPES.length),
}).strict();

@Controller('partner/webhooks')
export class PartnerController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Auth('site')
  @Get()
  list(@CurrentActor() actor: Actor) {
    return this.webhooks.list(actor.siteId!);
  }

  @Auth('site')
  @Post()
  @HttpCode(201)
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(WebhookInput)) body: z.infer<typeof WebhookInput>) {
    return this.webhooks.create(actor.siteId!, body);
  }

  @Auth('site')
  @Delete(':endpointId')
  @HttpCode(204)
  async remove(@CurrentActor() actor: Actor, @Param('endpointId', new ZodPipe(Uuid)) id: string) {
    await this.webhooks.remove(actor.siteId!, id);
  }
}
