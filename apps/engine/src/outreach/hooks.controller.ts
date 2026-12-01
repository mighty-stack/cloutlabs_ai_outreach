import { Body, Controller, Headers, HttpCode, Inject, Logger, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Public } from '../auth/actor';
import { hmacHex, safeEqual } from '../common/crypto';
import { Problem } from '../common/problem';
import { ZodPipe } from '../common/zod';
import { AppConfig, CONFIG } from '../config/config';
import { OutreachInbound } from './inbound.service';
import { isSubscribeUrl, SnsMessage, SnsVerifier } from './sns';

const InboundBody = z.object({
  to: z.string().min(3).max(320),
  from: z.string().min(3).max(320),
  subject: z.string().max(2000).optional(),
  message_id: z.string().max(500).optional(),
  in_reply_to: z.string().max(500).optional(),
  raw_key: z.string().min(1).max(500),
  text: z.string().max(50_000).optional(),
});

/** Incoming brand replies and SES bounce/complaint notifications. */
@Controller('hooks')
export class OutreachHooksController {
  private readonly logger = new Logger('OutreachHooks');
  readonly sns = new SnsVerifier();

  constructor(
    private readonly inbound: OutreachInbound,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Post('inbound-email')
  @HttpCode(202)
  async inboundEmail(@Req() req: RawBodyRequest<Request>, @Headers('x-ijobs-signature') signature: string | undefined, @Body() raw: unknown) {
    const secret = this.config.INBOUND_EMAIL_SECRET;
    const expected = secret && req.rawBody ? `sha256=${hmacHex(secret, req.rawBody)}` : null;
    if (!expected || !signature || !safeEqual(signature, expected)) throw Problem.unauthorized('bad_signature', 'The signature does not match');
    const body = new ZodPipe(InboundBody).transform(raw);
    if (!this.inbound.owns(body.to)) return { status: 'ignored' };
    await this.inbound.receive(body);
    return { status: 'queued' };
  }

  @Public()
  @Post('ses')
  @HttpCode(200)
  async ses(@Body() body: unknown) {
    let message: SnsMessage;
    try {
      message = (typeof body === 'string' ? JSON.parse(body) : body) as SnsMessage;
    } catch {
      throw Problem.badRequest('invalid_json', 'The request body is not valid JSON');
    }
    if (!this.config.SES_SNS_SKIP_VERIFY && !(await this.sns.verify(message))) {
      throw Problem.unauthorized('bad_signature', 'The SNS signature does not match');
    }
    const topics = this.config.SES_SNS_TOPIC_ARNS.split(',').map((topic) => topic.trim()).filter(Boolean);
    if (topics.length && !topics.includes(message.TopicArn)) throw Problem.forbidden('unknown_topic', 'This SNS topic is not allowed');

    if (message.Type === 'SubscriptionConfirmation') {
      if (!isSubscribeUrl(message.SubscribeURL)) throw Problem.badRequest('bad_subscribe_url', 'Not an SNS address');
      await fetch(message.SubscribeURL);
      this.logger.log(`Confirmed SNS subscription to ${message.TopicArn}`);
      return { status: 'subscribed' };
    }
    if (message.Type !== 'Notification') return { status: 'ignored' };
    let event: unknown;
    try {
      event = JSON.parse(message.Message);
    } catch {
      return { status: 'ignored' };
    }
    return { status: await this.inbound.sesEvent(event) };
  }
}
