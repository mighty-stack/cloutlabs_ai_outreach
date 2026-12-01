import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Inject, Param, Patch, Post, Put, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Actor, Auth, CurrentActor, Public } from '../auth/actor';
import { hmacHex, safeEqual } from '../common/crypto';
import { Problem } from '../common/problem';
import { Uuid, ZodPipe } from '../common/zod';
import { AppConfig, CONFIG } from '../config/config';
import { OutreachBrands } from './brands.service';
import { OutreachCreators } from './creators.service';
import { verifyToken } from './core';
import { OutreachInbound } from './inbound.service';

const ExternalId = z.string().trim().min(1).max(200);
const Url = z.url().max(500).nullable().optional();
const Tone = z.enum(['friendly', 'professional', 'playful']);

const CreatorInput = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  niche: z.string().trim().max(60).nullable().optional(),
  secondary_niches: z.array(z.string().trim().min(1).max(60)).max(5).optional(),
  city: z.string().trim().max(80).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
  followers: z.number().int().min(0).nullable().optional(),
  engagement_rate: z.number().min(0).max(100).nullable().optional(),
  completed_gigs: z.number().int().min(0).nullable().optional(),
  min_rate: z.number().min(0).nullable().optional(),
  platforms: z.array(z.object({ name: z.string().trim().min(1).max(40), handle: z.string().trim().max(80).optional(), followers: z.number().int().min(0).optional() }).strict()).max(8).optional(),
  portfolio_url: Url,
  profile_url: Url,
  clout_score: z.number().int().min(0).max(100).nullable().optional(),
  tone: Tone.optional(),
  consent: z.object({ given: z.boolean(), version: z.string().trim().max(40).optional() }).strict().optional(),
  agent_paused: z.boolean().optional(),
  plan: z.enum(['free', 'pro']).optional(),
  plan_expires_at: z.iso.datetime().nullable().optional(),
  free_window_ends_at: z.iso.datetime().optional(),
}).strict();

const ConsentInput = z.object({ given: z.boolean(), version: z.string().trim().max(40).optional() }).strict();
const PreferencesInput = z.object({
  tone: Tone.optional(),
  secondary_niches: z.array(z.string().trim().min(1).max(60)).max(5).optional(),
  min_rate: z.number().min(0).nullable().optional(),
}).strict();

export const BrandsInput = z.object({
  brands: z.array(z.object({
    name: z.string().trim().min(1).max(160),
    category: z.string().trim().max(60).nullable().optional(),
    niches_wanted: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
    city: z.string().trim().max(80).nullable().optional(),
    country: z.string().trim().max(80).nullable().optional(),
    website: z.url().max(300).nullable().optional(),
    budget_max: z.number().min(0).nullable().optional(),
    source: z.string().trim().max(40).optional(),
    contacts: z.array(z.object({ email: z.email().max(254), source_url: z.url().max(500).optional() }).strict()).max(5).default([]),
    contact_forms: z.array(z.object({ url: z.url().max(500), source_url: z.url().max(500).optional() }).strict()).max(5).default([]),
  }).strict()).min(1).max(500),
}).strict();

const DeliveryInput = z.object({
  provider: z.string().trim().min(1).max(40),
  type: z.enum(['bounce', 'complaint']),
  address: z.email().max(254),
  message_id: z.string().max(500).optional(),
}).strict();

/**
 * What the CloutLabs app calls, server to server, with its site key (X-Site-Key). The creator's
 * id in the CloutLabs app is in the path. The lock rules are enforced here, not in the app.
 */
@Controller('outreach')
export class OutreachController {
  constructor(
    private readonly creators: OutreachCreators,
    private readonly brands: OutreachBrands,
  ) {}

  @Auth('site') @Put('creators/:externalId') @HttpCode(200)
  upsert(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string, @Body(new ZodPipe(CreatorInput)) body: z.infer<typeof CreatorInput>) {
    return this.creators.upsert(a.siteId!, id, body);
  }

  @Auth('site') @Get('creators/:externalId')
  get(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string) {
    return this.creators.get(a.siteId!, id);
  }

  @Auth('site') @Get('creators/:externalId/summary')
  summary(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string) {
    return this.creators.summary(a.siteId!, id);
  }

  @Auth('site') @Get('creators/:externalId/leads')
  leads(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string) {
    return this.creators.leads(a.siteId!, id);
  }

  @Auth('site') @Get('creators/:externalId/leads/:leadId')
  lead(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string, @Param('leadId', new ZodPipe(Uuid)) leadId: string) {
    return this.creators.lead(a.siteId!, id, leadId);
  }

  @Auth('site') @Post('creators/:externalId/leads/:leadId/confirm') @HttpCode(200)
  confirm(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string, @Param('leadId', new ZodPipe(Uuid)) leadId: string) {
    return this.creators.confirm(a.siteId!, id, leadId);
  }

  @Auth('site') @Post('creators/:externalId/agent/pause') @HttpCode(200)
  pause(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string) {
    return this.creators.setPaused(a.siteId!, id, true);
  }

  @Auth('site') @Post('creators/:externalId/agent/resume') @HttpCode(200)
  resume(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string) {
    return this.creators.setPaused(a.siteId!, id, false);
  }

  @Auth('site') @Put('creators/:externalId/consent') @HttpCode(200)
  consent(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string, @Body(new ZodPipe(ConsentInput)) body: z.infer<typeof ConsentInput>) {
    return this.creators.setConsent(a.siteId!, id, body.given, body.version);
  }

  @Auth('site') @Patch('creators/:externalId/preferences') @HttpCode(200)
  preferences(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string, @Body(new ZodPipe(PreferencesInput)) body: z.infer<typeof PreferencesInput>) {
    return this.creators.preferences(a.siteId!, id, body);
  }

  @Auth('site') @Delete('creators/:externalId') @HttpCode(204)
  async remove(@CurrentActor() a: Actor, @Param('externalId', new ZodPipe(ExternalId)) id: string) {
    await this.creators.remove(a.siteId!, id);
  }

  @Auth('site') @Post('brands/import') @HttpCode(200)
  importBrands(@CurrentActor() a: Actor, @Body(new ZodPipe(BrandsInput)) body: z.infer<typeof BrandsInput>) {
    return this.brands.import(a.siteId!, body.brands);
  }
}

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
  `<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1b1b3a}button{background:#3b2a7a;color:#fff;border:0;border-radius:.5rem;padding:.75rem 1.25rem;font-size:1rem}</style>` +
  `</head><body>${body}</body></html>`;

/** Unsubscribe pages and the provider bounce/complaint hook. No sign-in: the signed link or secret is the proof. */
@Controller()
export class OutreachPublicController {
  constructor(
    private readonly inbound: OutreachInbound,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private address(token: string): string {
    const email = this.config.UNSUBSCRIBE_SECRET ? verifyToken(token, this.config.UNSUBSCRIBE_SECRET) : null;
    if (!email) throw Problem.badRequest('invalid_link', 'This unsubscribe link is not valid');
    return email;
  }

  @Public() @Get('u/:token') @Header('content-type', 'text/html; charset=utf-8')
  confirmPage(@Param('token') token: string) {
    this.address(token);
    return page('Unsubscribe', `<h1>Stop emails from CloutLabs?</h1><p>You will not get introductions from us again.</p><form method="post"><button type="submit">Unsubscribe</button></form>`);
  }

  /** Also the target of the one-click List-Unsubscribe-Post header that mail apps send. */
  @Public() @Post('u/:token') @HttpCode(200) @Header('content-type', 'text/html; charset=utf-8')
  async unsubscribe(@Param('token') token: string) {
    await this.inbound.unsubscribe(this.address(token), 'unsubscribe');
    return page('Unsubscribed', `<h1>You are unsubscribed</h1><p>We will not email you again.</p>`);
  }

  /** Bounce and complaint notices from providers other than SES (SES arrives through /hooks/ses). Signed with OUTREACH_DELIVERY_SECRET. */
  @Public() @Post('hooks/outreach/delivery') @HttpCode(202)
  async delivery(@Req() req: RawBodyRequest<Request>, @Headers('x-outreach-signature') signature: string | undefined, @Body() raw: unknown) {
    const secret = this.config.OUTREACH_DELIVERY_SECRET;
    const expected = secret && req.rawBody ? `sha256=${hmacHex(secret, req.rawBody)}` : null;
    if (!expected || !signature || !safeEqual(signature, expected)) throw Problem.unauthorized('bad_signature', 'The signature does not match');
    const body = new ZodPipe(DeliveryInput).transform(raw);
    const status = await this.inbound.onDeliveryEvent({ type: body.type, address: body.address, messageId: body.message_id, provider: body.provider });
    return { status };
  }
}
