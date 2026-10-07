/** The web form's client: one post, held to the contract, with the refusal's fields kept. */
import { formEnquiryPath, type FormEnquiryRequest } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { createEnquiryClient, EnquiryFailure } from './api';

const BUSINESS = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const FORM: FormEnquiryRequest = {
  submissionId: '11111111-1111-4111-8111-111111111111',
  name: 'Pat Example',
  phone: '07700 900123',
  message: 'Box in the pipes',
  postcode: 'NG11 8DR',
};

describe("the enquiry form's client", () => {
  it('posts the form to the business in the address, and takes a recorded or repeated send', async () => {
    const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
    const fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: String(init?.body),
        headers: init?.headers as Record<string, string>,
      });
      return Response.json({ ok: true }, { status: calls.length === 1 ? 201 : 200 });
    }) as typeof globalThis.fetch;
    const client = createEnquiryClient({
      businessId: BUSINESS,
      baseUrl: 'https://api.example.invalid',
      fetch,
    });
    expect(await client.submit(FORM)).toEqual({ ok: true });
    expect(await client.submit(FORM)).toEqual({ ok: true });
    expect(calls[0]).toEqual({
      url: `https://api.example.invalid${formEnquiryPath(BUSINESS)}`,
      body: JSON.stringify(FORM),
      headers: { accept: 'application/json', 'content-type': 'application/json' },
    });
  });

  it('keeps the refusal and its fields, and refuses an answer the contract does not promise', async () => {
    const refused = (async () =>
      Response.json({ error: 'unparseable_phone', fields: ['phone'] }, { status: 422 })) as typeof fetch;
    const client = createEnquiryClient({ businessId: BUSINESS, fetch: refused });
    await expect(client.submit(FORM)).rejects.toMatchObject({
      status: 422,
      code: 'unparseable_phone',
      fields: ['phone'],
    });

    const wrong = (async () => Response.json({ ok: false })) as typeof fetch;
    await expect(
      createEnquiryClient({ businessId: BUSINESS, fetch: wrong }).submit(FORM),
    ).rejects.toBeInstanceOf(EnquiryFailure);
  });
});
