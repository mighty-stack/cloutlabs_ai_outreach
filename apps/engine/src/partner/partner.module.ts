import { Module } from '@nestjs/common';
import { PartnerController } from './partner.controller';
import { WebhooksService } from './webhooks.service';

/** CloutLabs webhook registration and delivery. */
@Module({
  controllers: [PartnerController],
  providers: [WebhooksService],
  exports: [WebhooksService],
})
export class PartnerModule {}
