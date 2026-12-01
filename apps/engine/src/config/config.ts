import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    TRUST_PROXY: bool.default(true),
    CORS_ORIGINS: z.string().default('https://www.cloutlabs.name.ng'),

    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    DATABASE_ADMIN_URL: z.string().optional(),
    DB_POOL_MAX: z.coerce.number().int().positive().default(10),
    MIGRATIONS_DIR: z.string().optional(),
    SEEDS_DIR: z.string().optional(),
    REDIS_URL: z.string().min(1, 'REDIS_URL is required'),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    AUTH_PEPPER: z.string().min(32, 'AUTH_PEPPER must be at least 32 characters'),
    ACCESS_TOKEN_MINUTES: z.coerce.number().int().positive().default(15),
    REFRESH_TOKEN_DAYS: z.coerce.number().int().positive().default(30),
    OUTREACH_SITE_SLUG: z.string().default('cloutlabs'),

    MAIL_DRIVER: z.enum(['ses', 'console']).default('console'),
    MAIL_FROM_ACCOUNT: z.string().default('CloutLabs <no-reply@mail.cloutlabs.example>'),
    SES_CONFIGURATION_SET_ACCOUNT: z.string().optional(),
    AWS_REGION: z.string().default('eu-west-1'),

    GROQ_API_KEY: z.string().optional(),
    GROQ_BASE_URL: z.string().default('https://api.groq.com/openai/v1'),
    AI_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),

    INBOUND_EMAIL_SECRET: z.string().min(32).optional(),
    SES_SNS_TOPIC_ARNS: z.string().default(''),
    SES_SNS_SKIP_VERIFY: bool.default(false),

    SECRETS_KEY: z.string().min(32).default('dev-only-secrets-key-change-me-0123456789'),

    OUTREACH_ENABLED: bool.default(false),
    OUTREACH_FROM_NAME: z.string().default('CloutLabs'),
    OUTREACH_FROM_ADDRESS: z.string().default('hello@mail.cloutlabs.example'),
    OUTREACH_REPLY_DOMAIN: z.string().default('reply.cloutlabs.example'),
    OUTREACH_MAILING_ADDRESS: z.string().default(''),
    OUTREACH_PUBLIC_URL: z.string().default('http://localhost:3000/v1'),
    UNSUBSCRIBE_SECRET: z.string().min(32).optional(),
    OUTREACH_DELIVERY_SECRET: z.string().min(32).optional(),
    OUTREACH_PROVIDERS: z.string().default('ses:100'),
    OUTREACH_SES_CONFIGURATION_SET: z.string().default('cloutlabs-outreach'),
    RESEND_API_KEY: z.string().optional(),
    BREVO_API_KEY: z.string().optional(),
    OUTREACH_DISCOVERY_ENABLED: bool.default(false),
    HUNTER_API_KEY: z.string().optional(),
    APIFY_API_TOKEN: z.string().optional(),
    APIFY_MONTHLY_EVENT_BUDGET_USD: z.coerce.number().min(0).max(5).default(0),
    OUTREACH_CONTACT_FORMS_ENABLED: bool.default(false),
    OUTREACH_CONTACT_FORM_DAILY_LIMIT: z.coerce.number().int().min(1).max(25).default(5),
    OUTREACH_FREE_WINDOW_DAYS: z.coerce.number().int().min(0).max(60).default(7),
    OUTREACH_BRAND_COOLDOWN_DAYS: z.coerce.number().int().min(1).max(365).default(14),
    OUTREACH_MAX_CREATORS_PER_EMAIL: z.coerce.number().int().min(1).max(5).default(3),
    OUTREACH_MIN_MATCH: z.coerce.number().int().min(0).max(100).default(40),
    OUTREACH_HOLDING_REPLIES: bool.default(true),
  })
  .superRefine((config, ctx) => {
    if (config.NODE_ENV !== 'production') return;
    if (config.MAIL_DRIVER === 'console') {
      ctx.addIssue({ code: 'custom', path: ['MAIL_DRIVER'], message: 'must be "ses" in production' });
    }
    if (!config.INBOUND_EMAIL_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['INBOUND_EMAIL_SECRET'], message: 'is required in production (at least 32 characters)' });
    }
    if (config.SES_SNS_SKIP_VERIFY) {
      ctx.addIssue({ code: 'custom', path: ['SES_SNS_SKIP_VERIFY'], message: 'must be false in production' });
    }
    if (config.SECRETS_KEY.startsWith('dev-only')) {
      ctx.addIssue({ code: 'custom', path: ['SECRETS_KEY'], message: 'set a real secret in production' });
    }
    if (config.OUTREACH_ENABLED) {
      if (!config.UNSUBSCRIBE_SECRET) {
        ctx.addIssue({ code: 'custom', path: ['UNSUBSCRIBE_SECRET'], message: 'is required when OUTREACH_ENABLED=true (at least 32 characters)' });
      }
      if (!config.OUTREACH_DELIVERY_SECRET) {
        ctx.addIssue({ code: 'custom', path: ['OUTREACH_DELIVERY_SECRET'], message: 'is required when OUTREACH_ENABLED=true (at least 32 characters)' });
      }
      if (!config.OUTREACH_MAILING_ADDRESS.trim()) {
        ctx.addIssue({ code: 'custom', path: ['OUTREACH_MAILING_ADDRESS'], message: 'is required when OUTREACH_ENABLED=true (shown in every email footer)' });
      }
    }
    if (config.OUTREACH_DISCOVERY_ENABLED && !config.HUNTER_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['HUNTER_API_KEY'], message: 'is required when OUTREACH_DISCOVERY_ENABLED=true' });
    }
  });

export type AppConfig = z.infer<typeof schema>;

export const CONFIG = Symbol('CONFIG');

/** Reads and checks environment variables once at start-up. Fails fast with a readable list. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `  - ${issue.path.join('.') || '(env)'}: ${issue.message}`);
    throw new Error(`Configuration is invalid:\n${lines.join('\n')}`);
  }
  return result.data;
}
