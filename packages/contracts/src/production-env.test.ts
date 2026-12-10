import { MODEL_SETTINGS } from './model-route';
import { describe, expect, it } from 'vitest';
import {
  PRODUCTION_ENV_KEYS,
  ProductionConfigError,
  isInventedPhone,
  loadProductionConfig,
} from './production-env';

const SECRET = 'sk_live_secretvalue';

function validEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {
    DATABASE_URL: 'postgres://handy:secret@ep-prod-marker.eu-central-1.aws.neon.tech/handy?sslmode=require',
    HANDY_HOST: 'production',
    HANDY_PRODUCTION_HOST_MARKER: 'ep-prod-marker',
    HANDY_BUSINESS_ID: '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e4f',
    HANDY_BUSINESS_SLUG: 'handy-services',
    HANDY_BUSINESS_TRADING_NAME: 'Handy Services',
    SITE_ADDRESS: 'handy.example.invalid',
    CLERK_JWT_KEY: '-----BEGIN PUBLIC KEY-----\\nline\\n-----END PUBLIC KEY-----',
    CLERK_AUTHORIZED_PARTIES: 'https://handy.example.invalid',
    CLERK_WEBHOOK_SIGNING_SECRET: 'whsec_test',
    CLERK_PUBLISHABLE_KEY: 'pk_live_publishable',
    STRIPE_SECRET_KEY: SECRET,
    STRIPE_WEBHOOK_SECRET: 'whsec_stripe',
    TWILIO_ACCOUNT_SID: 'ACexample',
    TWILIO_AUTH_TOKEN: 'twilio-token',
    TWILIO_FROM_NUMBER: '+441632960000',
    RESEND_API_KEY: 're_example',
    RESEND_WEBHOOK_SECRET: 'whsec_resend',
    RESEND_FROM_EMAIL: 'desk@handy.example.invalid',
    DEEPGRAM_API_KEY: 'dg_example',
    OPENROUTER_API_KEY: 'sk-or-example',
    OBJECT_STORAGE_ENDPOINT: 'https://storage.example.invalid/',
    OBJECT_STORAGE_BUCKET: 'handy',
    OBJECT_STORAGE_REGION: 'eu-central-1',
    OBJECT_STORAGE_ACCESS_KEY_ID: 'AKIAexample',
    OBJECT_STORAGE_SECRET_ACCESS_KEY: 'storage-secret',
  };
  return { ...env, ...overrides };
}

describe('loadProductionConfig', () => {
  it('refuses production boot without SITE_ADDRESS', () => {
    const env = validEnv();
    delete env.SITE_ADDRESS;
    expect(() => loadProductionConfig(env)).toThrow(/SITE_ADDRESS/);
  });

  it('boots with OpenRouter as the one model key, the direct keys optional', () => {
    const config = loadProductionConfig(validEnv());
    expect(config.openRouterApiKey).toBe('sk-or-example');
    expect(config.geminiApiKey).toBeUndefined();
    expect(config.deepgramBillingApiKey).toBeUndefined();
    expect(
      loadProductionConfig(validEnv({ DEEPGRAM_BILLING_API_KEY: ' dg_billing ' })).deepgramBillingApiKey,
    ).toBe('dg_billing');
    expect(() => loadProductionConfig(validEnv({ OPENROUTER_API_KEY: '' }))).toThrow(/OPENROUTER_API_KEY/);
  });

  it('refuses a process that opts out of the gateway without the direct Anthropic key', () => {
    expect(() => loadProductionConfig(validEnv({ HANDY_MODELS_DIRECT: '1' }))).toThrow(/ANTHROPIC_API_KEY/);
    expect(() =>
      loadProductionConfig(validEnv({ HANDY_MODELS_DIRECT: '1', ANTHROPIC_API_KEY: 'sk-ant-example' })),
    ).not.toThrow();
  });

  it.each(Object.entries(MODEL_SETTINGS))('refuses an incompatible direct model for %s', (role, variable) => {
    const model = role === 'media' ? 'claude-sonnet-5-5' : 'gemini-3.1-pro-preview';
    expect(() =>
      loadProductionConfig(
        validEnv({
          HANDY_MODELS_DIRECT: '1',
          ANTHROPIC_API_KEY: 'sk-ant-example',
          [variable]: model,
        }),
      ),
    ).toThrow(`${variable} (${role}: ${model})`);
  });

  it.each(Object.entries(MODEL_SETTINGS).filter(([role]) => role !== 'media'))(
    'refuses an incompatible Anthropic standby model for %s',
    (role, variable) => {
      expect(() =>
        loadProductionConfig(
          validEnv({
            ANTHROPIC_API_KEY: 'sk-ant-example',
            [variable]: 'gemini-3.1-pro-preview',
          }),
        ),
      ).toThrow(`${variable} (${role}: gemini-3.1-pro-preview)`);
      expect(() =>
        loadProductionConfig(
          validEnv({
            [variable]: 'gemini-3.1-pro-preview',
          }),
        ),
      ).not.toThrow();
    },
  );

  it.each(['0', '1'])('boots compatible role settings with direct switch %s', (direct) => {
    expect(() =>
      loadProductionConfig(
        validEnv({
          HANDY_MODELS_DIRECT: direct,
          ANTHROPIC_API_KEY: 'sk-ant-example',
          ...Object.fromEntries(
            Object.entries(MODEL_SETTINGS).map(([role, variable]) => [
              variable,
              role === 'media' ? 'gemini-3.1-pro-preview' : 'claude-opus-5-5',
            ]),
          ),
        }),
      ),
    ).not.toThrow();
  });

  it.each([
    'postgres://handy:secret@ep-prod-marker-pooler.eu-central-1.aws.neon.tech/handy?sslmode=require',
    'postgres://handy:secret@ep-prod-marker.eu-central-1.aws.neon.tech/handy',
  ])('refuses a pooled or unencrypted database URL', (DATABASE_URL) => {
    expect(() => loadProductionConfig(validEnv({ DATABASE_URL }))).toThrow(/DATABASE_URL/);
  });

  it('names every required variable when the environment is empty, and not a secret', () => {
    expect.assertions(3);
    try {
      loadProductionConfig({ STRIPE_SECRET_KEY: SECRET, PORT: 'nope' });
    } catch (error) {
      expect(error).toBeInstanceOf(ProductionConfigError);
      const refused = error as ProductionConfigError;
      expect(refused.missing).toEqual([
        ...PRODUCTION_ENV_KEYS.filter((key) => key !== 'STRIPE_SECRET_KEY'),
        'PORT',
      ]);
      expect(refused.message).not.toContain(SECRET);
    }
  });

  it('names the database url and the marker when the host does not carry it', () => {
    expect.assertions(2);
    const env = validEnv({
      DATABASE_URL: 'postgres://handy:secret@other-host.example.invalid/handy',
    });
    try {
      loadProductionConfig(env);
    } catch (error) {
      const refused = error as ProductionConfigError;
      expect(refused.missing).toEqual(['DATABASE_URL', 'HANDY_PRODUCTION_HOST_MARKER']);
      expect(refused.message).not.toContain(SECRET);
    }
  });

  it('returns the config with defaults, and never echoes a secret back through a field that is not one', () => {
    const config = loadProductionConfig(validEnv());
    expect(config.port).toBe(3000);
    expect(config.workerPort).toBe(3001);
    expect(config.publicBaseUrl).toBe('https://handy.example.invalid');
    expect(config.clerkJwtKey).toBe('-----BEGIN PUBLIC KEY-----\nline\n-----END PUBLIC KEY-----');
    expect(config.clerkAuthorizedParties).toEqual(['https://handy.example.invalid']);
    expect(config.objectStorage.endpoint).toBe('https://storage.example.invalid');
    expect(config.stripeSecretKey).toBe(SECRET);
  });

  it("listens for the worker's readiness on the port its own service is given", () => {
    // Railway gives each service its own PORT and probes it; nothing else names the worker's port.
    expect(loadProductionConfig(validEnv({ PORT: '3001' })).workerPort).toBe(3001);
    expect(loadProductionConfig(validEnv({ PORT: '8123' })).workerPort).toBe(8123);
    // One environment shared with an API: PORT is the API's, and WORKER_PORT is the worker's.
    const shared = loadProductionConfig(validEnv({ PORT: '3000', WORKER_PORT: '3005' }));
    expect([shared.port, shared.workerPort]).toEqual([3000, 3005]);
    expect(() => loadProductionConfig(validEnv({ PORT: 'eighty' }))).toThrow(/missing or invalid: PORT$/);
  });

  it('names an invalid port even beside other invalid fields', () => {
    expect(() =>
      loadProductionConfig(validEnv({ PORT: '0', WORKER_PORT: '70000', HANDY_HOST: 'unknown' })),
    ).toThrow(/HANDY_HOST, PORT, WORKER_PORT/);
  });
});

describe('production boot', () => {
  it.each([
    ['STRIPE_SECRET_KEY', 'sk_test_invented'],
    ['STRIPE_SECRET_KEY', 'rk_test_invented'],
    ['CLERK_PUBLISHABLE_KEY', 'pk_test_invented'],
  ])('refuses a test-mode %s (%s), naming it and not its value', (key, value) => {
    const boot = () => loadProductionConfig(validEnv({ [key]: value }));
    expect(boot).toThrow(ProductionConfigError);
    expect(boot).toThrow(new RegExp(`missing or invalid: ${key}$`));
    expect(boot).not.toThrow(/invented/);
  });

  it("refuses staging's bucket, so a customer's photo is never put where staging can read it", () => {
    const boot = () => loadProductionConfig(validEnv({ OBJECT_STORAGE_BUCKET: 'staging-handy' }));
    expect(boot).toThrow(/missing or invalid: OBJECT_STORAGE_BUCKET$/);
  });

  it.each(['sk_live_invented', 'rk_live_invented'])('accepts the live Stripe key %s', (key) => {
    expect(loadProductionConfig(validEnv({ STRIPE_SECRET_KEY: key })).stripeSecretKey).toBe(key);
  });
});

const stagingEnv = () =>
  validEnv({
    HANDY_HOST: 'staging',
    DATABASE_URL: 'postgres://handy:secret@ep-stage-marker.eu-central-1.aws.neon.tech/handy?sslmode=require',
    HANDY_STAGING_DATABASE_HOST: 'ep-stage-marker.eu-central-1.aws.neon.tech',
    STRIPE_SECRET_KEY: 'sk_test_invented',
    CLERK_PUBLISHABLE_KEY: 'pk_test_invented',
    OBJECT_STORAGE_BUCKET: 'staging-handy',
    STAGING_ALLOWED_PHONES: '+447700900101, +447700900102',
    STAGING_ALLOWED_EMAILS: 'Founder@example.invalid',
  });

describe('staging boot', () => {
  it('refuses staging boot without SITE_ADDRESS', () => {
    const env = stagingEnv();
    delete env.SITE_ADDRESS;
    expect(() => loadProductionConfig(env)).toThrow(/SITE_ADDRESS/);
  });

  it('accepts isolated test configuration and uses Railway PORT for worker readiness', () => {
    const config = loadProductionConfig({ ...stagingEnv(), PORT: '4321' });
    expect(config.staging).toBe(true);
    expect(config.workerPort).toBe(4321);
    expect(config.stagingAllowlist).toEqual({
      phones: ['+447700900101', '+447700900102'],
      emails: ['founder@example.invalid'],
    });
  });
  it.each([
    ['STRIPE_SECRET_KEY', 'sk_live_invented'],
    ['CLERK_PUBLISHABLE_KEY', 'pk_live_invented'],
    ['OBJECT_STORAGE_BUCKET', 'production-handy'],
    ['HANDY_STAGING_DATABASE_HOST', 'other.example.invalid'],
    ['HANDY_PRODUCTION_HOST_MARKER', 'ep-stage-marker'],
    ['STAGING_ALLOWED_PHONES', ''],
    ['STAGING_ALLOWED_PHONES', '07700900101'],
    ['STAGING_ALLOWED_EMAILS', ''],
    ['STAGING_ALLOWED_EMAILS', 'not-an-email'],
  ])('refuses unsafe %s before opening connections', (key, value) => {
    expect(() => loadProductionConfig({ ...stagingEnv(), [key]: value })).toThrow(ProductionConfigError);
  });
  it('offers the wallet only with a test publishable key, and none without one', () => {
    expect(loadProductionConfig(stagingEnv()).stripePublishableKey).toBeNull();
    expect(
      loadProductionConfig({ ...stagingEnv(), STRIPE_PUBLISHABLE_KEY: ' pk_test_invented ' })
        .stripePublishableKey,
    ).toBe('pk_test_invented');
    for (const key of ['pk_live_invented', 'sk_test_invented', 'invented'])
      expect(() => loadProductionConfig({ ...stagingEnv(), STRIPE_PUBLISHABLE_KEY: key })).toThrow(
        /STRIPE_PUBLISHABLE_KEY/,
      );
  });
  it('refuses a publishable key of the other mode than the secret key', () => {
    const live = { STRIPE_SECRET_KEY: 'sk_live_invented' };
    expect(
      loadProductionConfig(validEnv({ ...live, STRIPE_PUBLISHABLE_KEY: 'pk_live_invented' }))
        .stripePublishableKey,
    ).toBe('pk_live_invented');
    expect(() =>
      loadProductionConfig(validEnv({ ...live, STRIPE_PUBLISHABLE_KEY: 'pk_test_invented' })),
    ).toThrow(/STRIPE_PUBLISHABLE_KEY/);
  });
  it('applies the staging checks when HANDY_HOST carries surrounding whitespace', () => {
    expect(() =>
      loadProductionConfig({
        ...stagingEnv(),
        HANDY_HOST: 'staging \n',
        STRIPE_SECRET_KEY: 'sk_live_invented',
        HANDY_STAGING_DATABASE_HOST: 'other.example.invalid',
      }),
    ).toThrow(/DATABASE_URL.*STRIPE_SECRET_KEY/);
  });
});

it('requires explicit production opt-in for pre-warm and excludes CI', () => {
  expect(loadProductionConfig(validEnv()).prewarmPrompts).toBe(false);
  const excludedEnvironments: Record<string, string>[] = [
    { HANDY_PREWARM_PROMPTS: '1', NODE_ENV: 'test' },
    { HANDY_PREWARM_PROMPTS: '1', NODE_ENV: 'production', CI: 'true' },
  ];
  for (const extra of excludedEnvironments)
    expect(loadProductionConfig(validEnv(extra)).prewarmPrompts).toBe(false);
  expect(
    loadProductionConfig(validEnv({ HANDY_PREWARM_PROMPTS: '1', NODE_ENV: 'production' })).prewarmPrompts,
  ).toBe(true);
});

describe('invented test contacts (HAO-840: staging keeps them and never messages them)', () => {
  it.each(['+447700900000', '+447700900999', '+441632960123'])('%s is an invented number', (phone) => {
    expect(isInventedPhone(phone)).toBe(true);
  });
  it.each(['+447700901000', '+447911123456', '+441632961000', '+4477009001234', '07700900123'])(
    '%s is not an invented number',
    (phone) => {
      expect(isInventedPhone(phone)).toBe(false);
    },
  );
});
