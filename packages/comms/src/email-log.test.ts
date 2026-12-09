/**
 * The email log keeps mail to a staff address (the HAO-849 plan, Part 2): once by the provider's id,
 * with its attachments in the store, marked unverified when it failed both SPF and DKIM, and
 * imported from what the provider already stores on the first production run.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { memoryObjectStore } from '@handy-os/money';
import {
  DEFAULT_EMAIL_LOG_ADDRESSES,
  EMAIL_LOG_ACTOR,
  failedSenderChecks,
  importStoredEmails,
  keepStaffEmail,
  loadEmailLogAddresses,
  setEmailLogAddresses,
} from './email-log';
import { createFakeEmailProvider } from './providers/fakes';
import type { ReceivedEmail } from './providers/types';
import { withBusiness } from '@handy-os/db';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const PASS =
  'mx.handyservices.app; dkim=pass header.d=example.invalid; spf=pass smtp.mailfrom=example.invalid; dmarc=pass';
const FAIL =
  'mx.handyservices.app; dkim=fail header.d=example.invalid; spf=softfail smtp.mailfrom=example.invalid';

let n = 0;
const mail = (over: Partial<ReceivedEmail> = {}): ReceivedEmail => {
  n += 1;
  return {
    id: `rcv-${n}`,
    from: 'Sam Supplier <sam@supplier.example.invalid>',
    to: ['maintenance@handyservices.app'],
    cc: [],
    receivedFor: [],
    subject: `Invoice ${n}`,
    text: 'Please find our invoice attached.',
    html: null,
    headers: { 'Authentication-Results': PASS },
    messageId: `<m${n}@supplier.example.invalid>`,
    receivedAt: '2026-12-08T09:30:00.000Z',
    attachments: [],
    ...over,
  };
};

const rows = (businessId: string) =>
  t.admin<{
    provider_email_id: string;
    from_address: string;
    from_name: string | null;
    subject: string;
    unverified: boolean;
    source: string;
    party_id: string | null;
    attachments: Array<{ documentId: string | null; filename: string; size: number }>;
  }>(
    'select provider_email_id, from_address, from_name, subject, unverified, source, party_id, attachments from email_log where business_id=$1 order by created_at',
    [businessId],
  );

const keep = (email: ReceivedEmail, over: Partial<Parameters<typeof keepStaffEmail>[4]> = {}) => {
  const provider = createFakeEmailProvider();
  return keepStaffEmail(t.db, seeded.first, email, 'webhook', {
    email: provider,
    store: memoryObjectStore({ durability: 'stored' }),
    ...over,
  });
};

describe('which mail is kept', () => {
  it('keeps mail to maintenance@ by default, in To, Cc or received_for, and nothing for another address', async () => {
    expect(await withBusiness(t.db, seeded.first, (scope) => loadEmailLogAddresses(scope))).toEqual([
      ...DEFAULT_EMAIL_LOG_ADDRESSES,
    ]);
    const direct = mail();
    const copied = mail({
      to: ['someone@elsewhere.example.invalid'],
      cc: ['Maintenance <MAINTENANCE@handyservices.app>'],
    });
    const blind = mail({
      to: ['someone@elsewhere.example.invalid'],
      receivedFor: ['maintenance@handyservices.app'],
    });
    const other = mail({ to: ['hello@handyservices.app'] });
    expect(await keep(direct)).toBe('kept');
    expect(await keep(copied)).toBe('kept');
    expect(await keep(blind)).toBe('kept');
    expect(await keep(other)).toBe('not_listed');
    const kept = (await rows(seeded.first.businessId)).map((row) => row.provider_email_id);
    expect(kept).toEqual(expect.arrayContaining([direct.id, copied.id, blind.id]));
    expect(kept).not.toContain(other.id);
  });

  it('keeps a second delivery of the same email once', async () => {
    const email = mail();
    expect(await keep(email)).toBe('kept');
    expect(await keep(email)).toBe('duplicate');
    const same = (await rows(seeded.first.businessId)).filter((row) => row.provider_email_id === email.id);
    expect(same).toHaveLength(1);
  });

  it('keeps nothing in the other business', async () => {
    const email = mail();
    await keep(email);
    const there = await rows(seeded.second.businessId);
    expect(there.filter((row) => row.provider_email_id === email.id)).toEqual([]);
  });

  it('follows the setting: a changed list keeps the new address and stops keeping the old', async () => {
    await withBusiness(t.db, seeded.second, (scope) =>
      setEmailLogAddresses(scope, ['Accounts@handyservices.app'], EMAIL_LOG_ACTOR),
    );
    const old = mail();
    const fresh = mail({ to: ['accounts@handyservices.app'] });
    const keepSecond = (email: ReceivedEmail) =>
      keepStaffEmail(t.db, seeded.second, email, 'webhook', {
        email: createFakeEmailProvider(),
        store: memoryObjectStore({ durability: 'stored' }),
      });
    expect(await keepSecond(old)).toBe('not_listed');
    expect(await keepSecond(fresh)).toBe('kept');
    await expect(
      withBusiness(t.db, seeded.second, (scope) =>
        setEmailLogAddresses(scope, ['not an address'], EMAIL_LOG_ACTOR),
      ),
    ).rejects.toThrow(/plain email addresses/);
  });
});

describe('what is kept of one email', () => {
  it('keeps the sender, subject, words and attachment, which is a stored document read back by hash', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const email = mail({
      attachments: [
        { id: 'att-1', filename: 'invoice.png', contentType: 'image/png', size: png.length, inline: false },
      ],
    });
    const provider = createFakeEmailProvider();
    provider.attachments.set(`${email.id}/att-1`, { bytes: png, contentType: 'image/png' });
    const store = memoryObjectStore({ durability: 'stored' });
    expect(await keepStaffEmail(t.db, seeded.first, email, 'webhook', { email: provider, store })).toBe(
      'kept',
    );

    const [row] = (await rows(seeded.first.businessId)).filter((r) => r.provider_email_id === email.id);
    expect(row).toMatchObject({
      from_address: 'sam@supplier.example.invalid',
      from_name: 'Sam Supplier',
      subject: email.subject,
      unverified: false,
      source: 'webhook',
    });
    const [attachment] = row!.attachments;
    expect(attachment).toMatchObject({ filename: 'invoice.png', size: png.length });
    const [doc] = await t.admin<{
      kind: string;
      storage_key: string;
      durability: string;
      content_hash: string;
    }>('select kind, storage_key, durability, content_hash from documents where id=$1', [
      attachment!.documentId,
    ]);
    expect(doc).toMatchObject({
      kind: 'email_attachment',
      storage_key: `${seeded.first.businessId}/email-log/${email.id}/att-1`,
      durability: 'stored',
    });
    expect((await store.get(doc!.storage_key))?.bytes).toEqual(png);
  });

  it('keeps the words of an email sent as HTML only', async () => {
    const email = mail({ text: null, html: '<p>Boiler <b>service</b> due</p><p>Thanks&nbsp;Sam</p>' });
    await keep(email);
    const [row] = await t.admin<{ body_text: string }>(
      'select body_text from email_log where provider_email_id = $1',
      [email.id],
    );
    expect(row!.body_text).toBe('Boiler service due\nThanks Sam');
  });

  it('names a file that is too large without copying it', async () => {
    const email = mail({
      attachments: [
        {
          id: 'big',
          filename: 'scan.pdf',
          contentType: 'application/pdf',
          size: 11 * 1024 * 1024,
          inline: false,
        },
      ],
    });
    const readAttachment = vi.fn();
    await keep(email, { email: { readAttachment } });
    expect(readAttachment).not.toHaveBeenCalled();
    const [row] = (await rows(seeded.first.businessId)).filter((r) => r.provider_email_id === email.id);
    expect(row!.attachments).toEqual([
      { documentId: null, filename: 'scan.pdf', contentType: 'application/pdf', size: 11 * 1024 * 1024 },
    ]);
  });

  it('records nothing when an attachment cannot be read, so the provider can send it again', async () => {
    const email = mail({
      attachments: [{ id: 'a', filename: 'a.png', contentType: 'image/png', size: 10, inline: false }],
    });
    await expect(keep(email, { email: createFakeEmailProvider() })).rejects.toThrow(/could not be read/);
    expect((await rows(seeded.first.businessId)).filter((r) => r.provider_email_id === email.id)).toEqual([]);
  });

  it('links a sender whose address a customer holds, and records events of ids only', async () => {
    const customerEmail = seeded.first.customerEmail;
    const email = mail({ from: `Pat <${customerEmail}>` });
    await keep(email);
    const [row] = (await rows(seeded.first.businessId)).filter((r) => r.provider_email_id === email.id);
    expect(row!.party_id).toBe(seeded.first.parties.customer);
    const events = await t.admin<{ payload: Record<string, unknown> }>(
      "select e.payload from events e join email_log l on l.business_id=e.business_id and l.id=e.subject_id where e.type='email_log.kept' and l.provider_email_id=$1",
      [email.id],
    );
    expect(events).toEqual([{ payload: { source: 'webhook', unverified: false } }]);
  });

  it('marks mail that failed both SPF and DKIM as unverified, and mail passing either as not', async () => {
    const forged = mail({ headers: { 'authentication-results': FAIL } });
    const viaDkim = mail({
      headers: { 'Authentication-Results': 'mx; dkim=pass header.d=x.invalid; spf=fail' },
    });
    expect(failedSenderChecks(forged)).toBe(true);
    expect(failedSenderChecks(viaDkim)).toBe(false);
    await keep(forged);
    await keep(viaDkim);
    const kept = await rows(seeded.first.businessId);
    expect(kept.find((r) => r.provider_email_id === forged.id)?.unverified).toBe(true);
    expect(kept.find((r) => r.provider_email_id === viaDkim.id)?.unverified).toBe(false);
  });
});

describe('the first-run import', () => {
  it('keeps the listed addresses’ stored mail once, skips the rest, and does not run a second time', async () => {
    const provider = createFakeEmailProvider();
    const stored = mail({ receivedAt: '2026-12-01T10:00:00.000Z' });
    const alsoStored = mail({ to: ['hello@handyservices.app'] });
    provider.inbox.set(stored.id, stored);
    provider.inbox.set(alsoStored.id, alsoStored);
    const deps = { email: provider, store: memoryObjectStore({ durability: 'stored' }) };
    expect(await importStoredEmails(t.db, seeded.first, deps)).toBe(1);
    const imported = (await rows(seeded.first.businessId)).filter((r) => r.provider_email_id === stored.id);
    expect(imported).toMatchObject([{ source: 'import' }]);
    expect((await rows(seeded.first.businessId)).some((r) => r.provider_email_id === alsoStored.id)).toBe(
      false,
    );
    const [receivedAt] = await t.admin<{ received_at: Date }>(
      'select received_at from email_log where provider_email_id=$1',
      [stored.id],
    );
    expect(receivedAt!.received_at.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(await importStoredEmails(t.db, seeded.first, deps)).toBeNull();
  });

  it('is not marked done when an email could not be read, and the next run completes it', async () => {
    const provider = createFakeEmailProvider();
    // The second business lists accounts@ (set above), not maintenance@.
    const stored = mail({ to: ['accounts@handyservices.app'] });
    provider.inbox.set(stored.id, stored);
    const failures: unknown[] = [];
    const real = provider.fetchReceived.bind(provider);
    let down = true;
    provider.fetchReceived = async (id) => {
      if (down) throw new Error('provider down');
      return real(id);
    };
    const deps = {
      email: provider,
      store: memoryObjectStore({ durability: 'stored' }),
      onFailure: (error: unknown) => failures.push(error),
    };
    expect(await importStoredEmails(t.db, seeded.second, deps)).toBe(0);
    expect(failures).toHaveLength(1);
    down = false;
    expect(await importStoredEmails(t.db, seeded.second, deps)).toBe(1);
    expect(await importStoredEmails(t.db, seeded.second, deps)).toBeNull();
  });
});
