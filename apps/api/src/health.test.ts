import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUSINESS_HEADER, loadProductionConfig } from '@handy-os/contracts';
import { createTestDatabase, type TestDatabase } from '@handy-os/db/testing';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createApp } from './app';
import { createProductionApp } from './production';

const BUSINESS = '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e4f';

function validEnv(): Record<string, string> {
  return {
    DATABASE_URL: 'postgres://handy:secret@ep-prod-marker.eu-central-1.aws.neon.tech/handy?sslmode=require',
    HANDY_HOST: 'production',
    HANDY_PRODUCTION_HOST_MARKER: 'ep-prod-marker',
    HANDY_BUSINESS_ID: BUSINESS,
    HANDY_BUSINESS_SLUG: 'handy-services',
    HANDY_BUSINESS_TRADING_NAME: 'Handy Services',
    SITE_ADDRESS: 'handy.example.invalid',
    CLERK_JWT_KEY: '-----BEGIN PUBLIC KEY-----\\nline\\n-----END PUBLIC KEY-----',
    CLERK_AUTHORIZED_PARTIES: 'https://handy.example.invalid',
    CLERK_WEBHOOK_SIGNING_SECRET: 'whsec_test',
    CLERK_PUBLISHABLE_KEY: 'pk_live_publishable',
    STRIPE_SECRET_KEY: 'sk_live_secretvalue',
    STRIPE_WEBHOOK_SECRET: 'whsec_stripe',
    TWILIO_ACCOUNT_SID: 'ACexample',
    TWILIO_AUTH_TOKEN: 'twilio-token',
    TWILIO_FROM_NUMBER: '+441632960000',
    RESEND_API_KEY: 're_example',
    RESEND_WEBHOOK_SECRET: 'whsec_resend',
    RESEND_FROM_EMAIL: 'desk@handy.example.invalid',
    DEEPGRAM_API_KEY: 'dg_example',
    OPENROUTER_API_KEY: 'sk-or-example',
    OBJECT_STORAGE_ENDPOINT: 'https://storage.example.invalid',
    OBJECT_STORAGE_BUCKET: 'handy',
    OBJECT_STORAGE_REGION: 'eu-central-1',
    OBJECT_STORAGE_ACCESS_KEY_ID: 'AKIAexample',
    OBJECT_STORAGE_SECRET_ACCESS_KEY: 'storage-secret',
  };
}

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
});
afterAll(() => t?.close());

describe('health and channel mounting', () => {
  it('answers health without a login and ready from the database', async () => {
    const app = createApp({ auth: { db: t.db, provider: null, clerkWebhookSigningSecret: null } });
    expect(await (await app.request('http://localhost/health')).json()).toEqual({ status: 'ok' });
    expect((await app.request('http://localhost/ready')).status).toBe(200);
    expect(await (await app.request('http://localhost/ready')).json()).toEqual({ status: 'ready' });
    expect((await app.request('http://localhost/v1/me')).status).toBe(401);
  });

  it('serves provider routes ahead of the login middleware', async () => {
    const providers = createFakeProviders();
    const app = createApp({
      auth: { db: t.db, provider: null, clerkWebhookSigningSecret: null },
      channels: {
        publicBaseUrl: 'https://handy.example.invalid',
        webBaseUrl: 'https://handy.example.invalid',
        secretsFor: () => null,
        providersFor: () => providers,
      },
    });
    expect(await (await app.request('http://localhost/webhooks/twilio/nope')).json()).toEqual({
      error: 'not found',
    });
    const form = await app.request(`http://localhost/v1/forms/${BUSINESS}/enquiry`, { method: 'POST' });
    expect(form.status).not.toBe(401);
    const closed = createApp({ auth: { db: t.db, provider: null, clerkWebhookSigningSecret: null } });
    expect(await (await closed.request('http://localhost/webhooks/twilio/nope')).json()).toEqual({
      error: 'not_found',
    });
  });

  it('logs a failure behind a route by its route and safe message, never the database detail', async () => {
    const failure = Object.assign(new Error('duplicate key value violates unique constraint "phone"'), {
      detail: 'Key (phone)=(+447700900123) already exists',
    });
    const app = createApp({
      auth: {
        db: t.db,
        provider: { authenticate: () => Promise.reject(failure) },
        clerkWebhookSigningSecret: null,
      },
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await app.request('http://localhost/v1/me', {
        headers: { authorization: 'Bearer token', [BUSINESS_HEADER]: BUSINESS },
      });
      expect([response.status, await response.json()]).toEqual([500, { error: 'internal' }]);
      expect(logged.mock.calls.map((args) => args.map(String))).toEqual([
        [
          JSON.stringify({
            route: '/v1/*',
            message: 'Error: duplicate key value violates unique constraint "phone"',
            error: 'Error: duplicate key value violates unique constraint "phone"',
          }),
        ],
      ]);
    } finally {
      logged.mockRestore();
    }
  });

  it('the production app is healthy and does not call a provider to say so', async () => {
    let called = false;
    const app = createProductionApp(loadProductionConfig(validEnv()), t.db, {
      fetch: () => {
        called = true;
        return Promise.reject(new Error('a provider was called'));
      },
    });
    expect((await app.request('http://localhost/health')).status).toBe(200);
    expect((await app.request('http://localhost/ready')).status).toBe(200);
    const form = await app.request(`http://localhost/v1/forms/${BUSINESS}/enquiry`, { method: 'POST' });
    expect(form.status).not.toBe(401);
    const paid = await app.request(`http://localhost/webhooks/payments/${BUSINESS}`, {
      method: 'POST',
      body: '{}',
    });
    expect([paid.status, await paid.json()]).toEqual([403, { error: 'invalid_signature' }]);
    expect(called).toBe(false);
  });
});
