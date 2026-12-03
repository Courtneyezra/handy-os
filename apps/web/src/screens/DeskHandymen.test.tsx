// @vitest-environment jsdom
/**
 * The handymen: who can be offered work, and what the weekly run needs to pay each of them. Ben
 * records HMRC's answer to verifying one and the bank's payee reference for him; a sort code or an
 * account number is never sent.
 */
import type { DeskHandyman } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { deskHandyman, meAs } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const VERIFIED = '00000000-0000-4000-8000-000000000901';
const UNVERIFIED = '00000000-0000-4000-8000-000000000902';
const NO_PAPERWORK = '00000000-0000-4000-8000-000000000903';

const people: DeskHandyman[] = [
  deskHandyman({
    partyId: VERIFIED,
    name: 'Test Handyman',
    taxProfileOnFile: true,
    cis: { cisStatus: 'registered_net', rateBps: 2000, verifiedOn: '2026-10-01', source: 'hmrc_online' },
    payoutRecipients: [{ provider: 'revolut', since: '2026-10-02T09:00:00.000Z' }],
    maskedNumber: '+447700900801',
  }),
  deskHandyman({
    partyId: UNVERIFIED,
    name: 'Test Handyman Two',
    taxProfileOnFile: true,
    login: { state: 'invited', expiresAt: '2026-10-13T10:00:00.000Z' },
  }),
  deskHandyman({
    partyId: NO_PAPERWORK,
    name: 'Test Handyman Three',
    stage: 'applied',
    skills: [],
    basePostcode: null,
    radiusMiles: null,
    login: { state: 'none', expiresAt: null },
  }),
];

/** Drama-range numbers the business holds that no handyman has yet. */
const SPARE = ['+447700900802', '+447700900803'];
const base = {
  ...answer('me', meAs('operator')),
  ...answer('deskHandymen', { people, spareMaskedNumbers: SPARE }),
};
const card = async (name: string) =>
  within(await screen.findByRole('list', { name: 'Handymen' }))
    .getAllByRole('listitem')
    .find((row) => row.querySelector('b')?.textContent === name)!;

describe('the handymen', () => {
  it('says in words who is shown no jobs and why, and who can take them', async () => {
    const approvedAt = '2026-10-01T09:00:00.000Z';
    const each = (n: number, name: string, over: Partial<DeskHandyman>) =>
      deskHandyman({ partyId: `00000000-0000-4000-8000-00000000091${n}`, name, ...over });
    renderApp({
      at: '/desk/handymen',
      answers: {
        ...base,
        ...answer('deskHandymen', {
          people: [
            each(1, 'Avery Example', {}),
            each(2, 'Blake Example', { approvedAt }),
            each(3, 'Devon Example', { approvedAt, insuredUntil: '2026-10-05' }),
            each(4, 'Ellis Example', { approvedAt, insuredUntil: '2026-10-20' }),
            each(5, 'Frankie Example', { approvedAt, insuredUntil: '2027-11-01' }),
            each(6, 'Gray Example', { active: false }),
          ],
          spareMaskedNumbers: [],
        }),
      },
    });
    const jobs = async (name: string) => within(await card(name)).queryByLabelText('Jobs');
    expect(await jobs('Avery Example')).toHaveTextContent('Shown no jobs:Not approvedNo insurance date');
    expect(await jobs('Blake Example')).toHaveTextContent('Shown no jobs:No insurance date');
    expect(await jobs('Devon Example')).toHaveTextContent('Shown no jobs:Insurance expired');
    expect((await jobs('Ellis Example'))!.textContent).toBe('Insurance runs out in 14 days');
    expect((await jobs('Frankie Example'))!.textContent).toBe('Can take jobs');
    expect(await card('Frankie Example')).toHaveTextContent('Insurance: until 1 November 2027');
    expect(await card('Avery Example')).toHaveTextContent('Insurance: No date on record');
    // A stopped handyman already reads Stopped: nothing more is said about jobs.
    expect(await jobs('Gray Example')).toBeNull();
  });

  it('shows who can be offered work and what stands between each and being paid', async () => {
    renderApp({ answers: base, at: '/desk/handymen' });
    const verified = await card('Test Handyman');
    expect(verified).toHaveTextContent('Onboarded');
    expect(verified).toHaveTextContent('Identity: Not on file');
    expect(verified).toHaveTextContent('Tax paperwork: On file');
    expect(verified).toHaveTextContent(
      'HMRC: Registered: 20% withheld from labour. Verified 2026-10-01 (HMRC online).',
    );
    expect(verified).toHaveTextContent('Bank payee: Revolut since 2026-10-02');
    const unverified = await card('Test Handyman Two');
    expect(unverified).toHaveTextContent('Not yet verified with HMRC');
    expect(unverified).toHaveTextContent('No bank payee');
    const applied = await card('Test Handyman Three');
    expect(applied).toHaveTextContent('Applied');
    expect(applied).toHaveTextContent('Tax paperwork: Not on file');
    await userEvent.click(within(applied).getByText('Record HMRC verification'));
    expect(applied).toHaveTextContent('must be on file before a verification');
    expect(within(applied).queryByRole('button', { name: 'Record verification' })).not.toBeInTheDocument();
  });

  it('records HMRC’s answer for a handyman after checking it, then reads the handymen again', async () => {
    const { calls } = renderApp({
      at: '/desk/handymen',
      answers: {
        ...base,
        ...answer(
          'deskCisVerification',
          {
            verificationId: '00000000-0000-4000-8000-000000000990',
            partyId: UNVERIFIED,
            cisStatus: 'registered_net',
            rateBps: 2000,
            verifiedOn: '2026-10-05',
          },
          { partyId: UNVERIFIED },
        ),
      },
    });
    const row = await card('Test Handyman Two');
    await userEvent.click(within(row).getByText('Record HMRC verification'));
    const form = within(row).getByRole('form', { name: 'HMRC verification for Test Handyman Two' });
    const record = within(form).getByRole('button', { name: 'Record verification' });

    await userEvent.type(within(form).getByLabelText('Unique Taxpayer Reference (UTR)'), '12345');
    await userEvent.click(record);
    expect(within(form).getByRole('status')).toHaveTextContent('His UTR is ten digits.');
    await userEvent.clear(within(form).getByLabelText('Unique Taxpayer Reference (UTR)'));
    await userEvent.type(within(form).getByLabelText('Unique Taxpayer Reference (UTR)'), '00000 00002');
    await userEvent.click(record);
    expect(within(form).getByRole('status')).toHaveTextContent("Give HMRC's verification number.");
    await userEvent.type(within(form).getByLabelText('Verification number'), 'V0000000002');
    const day = within(form).getByLabelText('Verified on');
    await userEvent.clear(day);
    await userEvent.type(day, '2026-10-09');
    await userEvent.click(record);
    expect(within(form).getByRole('status')).toHaveTextContent('today or earlier');
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);

    await userEvent.clear(day);
    await userEvent.type(day, '2026-10-05');
    await userEvent.click(record);
    expect(await within(form).findByText(/Verification recorded/)).toHaveTextContent(
      'Verification recorded. Registered: 20% withheld from labour.',
    );
    const posted = calls.filter((call) => call.method === 'POST');
    expect(posted).toEqual([
      expect.objectContaining({
        path: `/v1/desk/handymen/${UNVERIFIED}/cis-verification`,
        body: {
          utr: '0000000002',
          cisStatus: 'registered_net',
          verificationReference: 'V0000000002',
          verifiedOn: '2026-10-05',
          source: 'hmrc_online',
        },
      }),
    ]);
    // The handymen are read again, so the new standing shows; payouts waiting on him are too.
    expect(calls.filter((call) => call.path === '/v1/desk/handymen').length).toBeGreaterThan(1);
  });

  it('says why when the verification is refused for missing tax paperwork', async () => {
    renderApp({
      at: '/desk/handymen',
      answers: {
        ...base,
        [`POST /v1/desk/handymen/${UNVERIFIED}/cis-verification`]: refusal(422, 'money_not_ready'),
      },
    });
    const row = await card('Test Handyman Two');
    await userEvent.click(within(row).getByText('Record HMRC verification'));
    const form = within(row).getByRole('form', { name: 'HMRC verification for Test Handyman Two' });
    await userEvent.type(within(form).getByLabelText('Unique Taxpayer Reference (UTR)'), '0000000002');
    await userEvent.type(within(form).getByLabelText('Verification number'), 'V0000000002/AB');
    await userEvent.selectOptions(within(form).getByLabelText("HMRC's answer"), 'unverified');
    await userEvent.click(within(form).getByRole('button', { name: 'Record verification' }));
    expect(await within(form).findByText(/tax paperwork/)).toHaveTextContent(
      'His tax paperwork (legal name and address) must be on file before a verification is recorded.',
    );
  });

  it('records the bank’s payee reference, and never takes a sort code or account number', async () => {
    const { calls } = renderApp({
      at: '/desk/handymen',
      answers: {
        ...base,
        ...answer(
          'deskPayoutRecipient',
          {
            recipientId: '00000000-0000-4000-8000-000000000991',
            partyId: UNVERIFIED,
            provider: 'wise',
          },
          { partyId: UNVERIFIED },
        ),
      },
    });
    const row = await card('Test Handyman Two');
    await userEvent.click(within(row).getByText('Record bank payee'));
    const form = within(row).getByRole('form', { name: 'Bank payee for Test Handyman Two' });
    const save = within(form).getByRole('button', { name: 'Record payee' });
    await userEvent.click(save);
    expect(within(form).getByRole('status')).toHaveTextContent("Give the bank's payee reference for him.");
    await userEvent.type(within(form).getByLabelText('Payee reference'), '00-00-00 12345678');
    await userEvent.click(save);
    expect(within(form).getByRole('status')).toHaveTextContent('looks like a sort code or account number');
    await userEvent.clear(within(form).getByLabelText('Payee reference'));
    await userEvent.type(within(form).getByLabelText('Payee reference'), '00000000');
    await userEvent.click(save);
    expect(within(form).getByRole('status')).toHaveTextContent('looks like a sort code or account number');
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);

    await userEvent.clear(within(form).getByLabelText('Payee reference'));
    await userEvent.type(within(form).getByLabelText('Payee reference'), 'cp_test_handyman_0002');
    await userEvent.selectOptions(within(form).getByLabelText('Bank'), 'wise');
    await userEvent.click(save);
    expect(await within(form).findByText(/payee recorded/)).toHaveTextContent(
      'Wise payee recorded. Payments are still made by hand until a bank is connected.',
    );
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({
        path: `/v1/desk/handymen/${UNVERIFIED}/payout-recipient`,
        body: { provider: 'wise', recipientReference: 'cp_test_handyman_0002' },
      }),
    ]);
  });

  it.each([false, true])('submits the current spare after refresh; initially empty: %s', async (empty) => {
    const nextSpare = empty ? people[0]!.maskedNumber! : SPARE[1]!;
    const answers = {
      ...base,
      ...answer('deskHandymen', { people, spareMaskedNumbers: empty ? [] : SPARE }),
      ...answer(
        'deskHandymanMaskedNumber',
        { partyId: VERIFIED, maskedNumber: empty ? null : SPARE[0]! },
        { partyId: VERIFIED },
      ),
      ...answer(
        'deskHandymanMaskedNumber',
        { partyId: UNVERIFIED, maskedNumber: nextSpare },
        { partyId: UNVERIFIED },
      ),
    };
    const { calls } = renderApp({ at: '/desk/handymen', answers });
    const first = await card('Test Handyman');
    const second = await card('Test Handyman Two');
    await userEvent.click(within(first).getByText('Change or take back his number'));
    await userEvent.click(within(second).getByText('Give him a masked number'));
    const firstForm = within(first).getByRole('form', { name: 'Masked number for Test Handyman' });
    const secondForm = within(second).getByRole('form', { name: 'Masked number for Test Handyman Two' });
    if (empty) expect(within(secondForm).queryByRole('combobox')).not.toBeInTheDocument();
    Object.assign(
      answers,
      answer('deskHandymen', {
        people: people.map((person) =>
          person.partyId === VERIFIED ? { ...person, maskedNumber: empty ? null : SPARE[0]! } : person,
        ),
        spareMaskedNumbers: [nextSpare],
      }),
    );
    await userEvent.click(
      within(firstForm).getByRole('button', {
        name: empty ? 'Take his number back' : 'Change his number',
      }),
    );
    await waitFor(() => expect(within(secondForm).getByLabelText('Spare number')).toHaveValue(nextSpare));
    const submit = within(secondForm).getByRole('button', { name: 'Give him this number' });
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        expect.objectContaining({
          path: `/v1/desk/handymen/${VERIFIED}/masked-number`,
          body: { maskedNumber: empty ? null : SPARE[0] },
        }),
        expect.objectContaining({
          path: `/v1/desk/handymen/${UNVERIFIED}/masked-number`,
          body: { maskedNumber: nextSpare },
        }),
      ]),
    );
  });

  it('shows each handyman’s masked number, and gives one a spare number or takes it back', async () => {
    const { calls } = renderApp({
      at: '/desk/handymen',
      answers: {
        ...base,
        ...answer(
          'deskHandymanMaskedNumber',
          { partyId: UNVERIFIED, maskedNumber: '+447700900803' },
          { partyId: UNVERIFIED },
        ),
        ...answer(
          'deskHandymanMaskedNumber',
          { partyId: VERIFIED, maskedNumber: null },
          { partyId: VERIFIED },
        ),
      },
    });
    const numbered = await card('Test Handyman');
    expect(numbered).toHaveTextContent('His number for customers: 07700 900801');
    const without = await card('Test Handyman Two');
    expect(without).toHaveTextContent('No masked number');
    expect(await card('Test Handyman Three')).not.toHaveTextContent('masked number');

    await userEvent.click(within(without).getByText('Give him a masked number'));
    const form = within(without).getByRole('form', { name: 'Masked number for Test Handyman Two' });
    await userEvent.selectOptions(within(form).getByLabelText('Spare number'), '+447700900803');
    await userEvent.click(within(form).getByRole('button', { name: 'Give him this number' }));
    expect(await within(form).findByRole('status')).toHaveTextContent(
      'His customers now see 07700 900803 for him.',
    );

    await userEvent.click(within(numbered).getByText('Change or take back his number'));
    const change = within(numbered).getByRole('form', { name: 'Masked number for Test Handyman' });
    await userEvent.click(within(change).getByRole('button', { name: 'Take his number back' }));
    expect(await within(change).findByRole('status')).toHaveTextContent('now reach the desk');

    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({
        path: `/v1/desk/handymen/${UNVERIFIED}/masked-number`,
        body: { maskedNumber: '+447700900803' },
      }),
      expect.objectContaining({
        path: `/v1/desk/handymen/${VERIFIED}/masked-number`,
        body: { maskedNumber: null },
      }),
    ]);
  });
});

describe('profile gaps', () => {
  it('says in words what each handyman still lacks and counts the complete ones', async () => {
    const list: DeskHandyman[] = [
      deskHandyman({ partyId: VERIFIED, name: 'Test Handyman', profileGaps: [] }),
      deskHandyman({
        partyId: UNVERIFIED,
        name: 'Test Handyman Two',
        profileGaps: ['photo', 'intro', 'working_week'],
      }),
      deskHandyman({
        partyId: NO_PAPERWORK,
        name: 'Test Handyman Three',
        active: false,
        profileGaps: ['photo'],
      }),
    ];
    renderApp({
      answers: {
        ...answer('me', meAs('operator')),
        ...answer('deskHandymen', { people: list, spareMaskedNumbers: [] }),
      },
      at: '/desk/handymen',
    });
    expect(await screen.findByText('1 of 2 profiles complete')).toBeInTheDocument();
    const rows = within(screen.getByRole('list', { name: 'Handymen' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Profile complete');
    expect(rows[1]).toHaveTextContent('Missing: photo, intro, confirmed working week');
    expect(within(rows[1]!).getByText(/^Missing:/).parentElement).toHaveStyle({ color: 'var(--bad)' });
  });
});
