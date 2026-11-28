import { Inject, Injectable, Logger } from '@nestjs/common';
import { buildMime } from '../applying/mime';
import { AppConfig, CONFIG } from '../config/config';
import { MailService } from '../messaging/mail.service';

export interface OutgoingPitch {
  from: { name: string; address: string };
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
}

export interface PitchProvider {
  readonly name: string;
  /** Returns the provider's message id, used to match bounces and complaints. */
  send(m: OutgoingPitch): Promise<string | undefined>;
}

export interface ConfiguredProvider { name: string; dailyLimit: number; impl: PitchProvider }

async function postJson(name: string, url: string, headers: Record<string, string>, body: unknown): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
    redirect: 'manual',
  });
  const text = await res.text();
  // Never include the response body in the error: it can echo addresses or keys.
  if (res.status < 200 || res.status >= 300) throw new Error(`${name} answered HTTP ${res.status}`);
  try { return JSON.parse(text); } catch { return {}; }
}

/**
 * The email providers in use, from OUTREACH_PROVIDERS ("ses:300,resend:100,brevo:300": name and that
 * provider's own daily limit). A provider without its key is skipped with a warning, not an error.
 */
@Injectable()
export class OutreachProviders {
  private readonly logger = new Logger('OutreachProviders');
  readonly list: ConfiguredProvider[] = [];

  constructor(
    private readonly mail: MailService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {
    for (const part of config.OUTREACH_PROVIDERS.split(',').map((p) => p.trim()).filter(Boolean)) {
      const [name, limit] = part.split(':');
      const dailyLimit = Number(limit);
      if (!name || !Number.isInteger(dailyLimit) || dailyLimit < 0) {
        this.logger.warn(`Ignoring OUTREACH_PROVIDERS entry "${part}" (use name:dailyLimit)`);
        continue;
      }
      const impl = this.build(name.toLowerCase());
      if (impl) this.list.push({ name: impl.name, dailyLimit, impl });
    }
  }

  get(name: string): PitchProvider | undefined {
    return this.list.find((p) => p.name === name)?.impl;
  }

  private build(name: string): PitchProvider | null {
    switch (name) {
      case 'ses':
        return {
          name: 'ses',
          send: (m) => {
            const raw = buildMime({ from: m.from, to: m.to, replyTo: m.replyTo, subject: m.subject, text: m.text, headers: m.headers });
            return this.mail.sendRaw({ from: m.from.address, to: m.to, raw, configurationSet: this.config.OUTREACH_SES_CONFIGURATION_SET });
          },
        };
      case 'resend': {
        const key = this.config.RESEND_API_KEY;
        if (!key) { this.logger.warn('resend is listed in OUTREACH_PROVIDERS but RESEND_API_KEY is not set; skipping'); return null; }
        return {
          name: 'resend',
          send: async (m) => {
            const out = await postJson('resend', 'https://api.resend.com/emails', { authorization: `Bearer ${key}` }, {
              from: `${m.from.name} <${m.from.address}>`, to: [m.to], subject: m.subject, text: m.text, reply_to: m.replyTo, headers: m.headers,
            });
            return typeof out.id === 'string' ? out.id : undefined;
          },
        };
      }
      case 'brevo': {
        const key = this.config.BREVO_API_KEY;
        if (!key) { this.logger.warn('brevo is listed in OUTREACH_PROVIDERS but BREVO_API_KEY is not set; skipping'); return null; }
        return {
          name: 'brevo',
          send: async (m) => {
            const out = await postJson('brevo', 'https://api.brevo.com/v3/smtp/email', { 'api-key': key }, {
              sender: { name: m.from.name, email: m.from.address }, to: [{ email: m.to }], replyTo: { email: m.replyTo },
              subject: m.subject, textContent: m.text, headers: m.headers,
            });
            return typeof out.messageId === 'string' ? out.messageId.replace(/^<|>$/g, '') : undefined;
          },
        };
      }
      default:
        this.logger.warn(`Unknown email provider "${name}" in OUTREACH_PROVIDERS; skipping`);
        return null;
    }
  }
}
