// @vitest-environment jsdom
/**
 * The handymen on the desk's Team view (ruling 290): who can be offered work, and what the weekly
 * run needs to pay each of them. Under a handyman's Details Ben records HMRC's answer to verifying
 * him and the bank's payee reference for him; a sort code or an account number is never sent.
 */
import type { DeskHandyman } from '@handy-os/contracts';
import { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { deskHandyman, meAs } from '../test/fixtures';
import { answer, refusal, renderApp, teamAround, type Answers } from '../test/harness';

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
  ...teamAround(people),
};
/** A handyman's Details, at the address the handymen list gave him. */
const detailsOf = async (partyId: string, answers: Answers = base) => {
  const view = renderApp({ at: `/desk/handymen/${partyId}`, answers });
  const name = people.find((person) => person.partyId === partyId)!.name;
  const record = await screen.findByRole('region', { name });
  await within(record).findByRole('region', { name: 'Can pick up jobs' });
  return { ...view, record };
};
/** One fact's row under Details. */
const fact = (record: HTMLElement, title: string) =>
  [...record.querySelectorAll<HTMLElement>('.dtm-line')].find(
    (line) => line.querySelector('.dtm-title')!.textContent === title,
  )!;
/** Opens a fact, and gives the row it and its form stand in. */
const openFact = async (record: HTMLElement, title: string) => {
  await userEvent.click(fact(record, title));
  return fact(record, title).closest('li')!;
};
const posts = (calls: { method: string }[]) => calls.filter((call) => call.method === 'POST');

describe('the handymen', () => {
  it('says in words who is shown no jobs and why, and who can take them', async () => {
    const approvedAt = '2026-10-01T09:00:00.000Z';
    const each = (n: number, name: string, over: Partial<DeskHandyman>) =>
      deskHandyman({ partyId: `00000000-0000-4000-8000-00000000091${n}`, name, ...over });
    const team = [
      each(1, 'Avery Example', {}),
      each(2, 'Blake Example', { approvedAt }),
      each(3, 'Devon Example', { approvedAt, insuredUntil: '2026-10-05' }),
      each(4, 'Ellis Example', { approvedAt, insuredUntil: '2026-10-20' }),
      each(5, 'Frankie Example', { approvedAt, insuredUntil: '2027-11-01' }),
      each(6, 'Gray Example', { active: false }),
    ];
    renderApp({
      at: '/desk/handymen',
      answers: {
        ...base,
        ...answer('deskHandymen', { people: team, spareMaskedNumbers: [] }),
        ...teamAround(team),
      },
    });
    const working = await screen.findByRole('region', { name: 'Handymen' });
    expect(
      within(working)
        .getAllByRole('button')
        .map((row) => [
          row.querySelector('.dtm-title')!.textContent,
          row.querySelector('.dtm-about')!.textContent,
        ]),
    ).toEqual([
      ['Avery Example', 'Not approved, shown no jobs'],
      ['Blake Example', 'No insurance date, shown no jobs'],
      ['Devon Example', 'Insurance has run out'],
      ['Ellis Example', 'Insurance ends in 14 days'],
      // Nothing stops him being shown jobs, so the row says what he is doing.
      ['Frankie Example', 'Free today'],
    ]);
    // A stopped handyman is listed apart: nothing more is said about jobs.
    const resting = await screen.findByRole('region', { name: 'Not working' });
    expect(within(resting).getByRole('button', { name: /Gray Example/ })).toHaveTextContent('Work stopped');
    const record = await screen.findByRole('region', { name: 'Avery Example' });
    await userEvent.click(within(record).getByRole('tab', { name: 'Details' }));
    await within(record).findByRole('region', { name: 'Can pick up jobs' });
    expect(fact(record, 'Insurance')).toHaveTextContent('No date on record');
  });

  it('shows who can be offered work and what stands between each and being paid', async () => {
    const verified = await detailsOf(VERIFIED);
    expect(fact(verified.record, 'HMRC verification')).toHaveTextContent(
      'Registered: 20% withheld from labour1 Oct',
    );
    expect(fact(verified.record, 'Bank payee')).toHaveTextContent('Revolut since 2 Oct');
    expect(fact(verified.record, 'Paperwork')).toHaveTextContent(
      'No identity on file · tax paperwork on file',
    );
    verified.unmount();
    const unverified = await detailsOf(UNVERIFIED);
    expect(fact(unverified.record, 'HMRC verification')).toHaveTextContent(
      'Not yet verified with HMRC: he cannot be paid until he is',
    );
    expect(fact(unverified.record, 'Bank payee')).toHaveTextContent(
      'None: not needed while payments are made by hand',
    );
    unverified.unmount();
    const applied = await detailsOf(NO_PAPERWORK);
    expect(fact(applied.record, 'Approved')).toHaveTextContent('No profile yet, so shown no jobs');
    expect(fact(applied.record, 'Paperwork')).toHaveTextContent('No identity on file · no tax paperwork');
    const hmrc = await openFact(applied.record, 'HMRC verification');
    expect(hmrc).toHaveTextContent('must be on file before a verification');
    expect(within(hmrc).queryByRole('button', { name: 'Record verification' })).not.toBeInTheDocument();
  });

  it('records HMRC’s answer for a handyman after checking it, then reads the handymen again', async () => {
    const { calls, record: his } = await detailsOf(UNVERIFIED, {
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
    });
    const row = await openFact(his, 'HMRC verification');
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
    expect(posts(calls)).toEqual([]);

    await userEvent.clear(day);
    await userEvent.type(day, '2026-10-05');
    await userEvent.click(record);
    expect(await within(form).findByText(/Verification recorded/)).toHaveTextContent(
      'Verification recorded. Registered: 20% withheld from labour.',
    );
    expect(posts(calls)).toEqual([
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
    const { record: his } = await detailsOf(UNVERIFIED, {
      ...base,
      [`POST /v1/desk/handymen/${UNVERIFIED}/cis-verification`]: refusal(422, 'money_not_ready'),
    });
    const row = await openFact(his, 'HMRC verification');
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
    const { calls, record: his } = await detailsOf(UNVERIFIED, {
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
    });
    const row = await openFact(his, 'Bank payee');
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
    expect(posts(calls)).toEqual([]);

    await userEvent.clear(within(form).getByLabelText('Payee reference'));
    await userEvent.type(within(form).getByLabelText('Payee reference'), 'cp_test_handyman_0002');
    await userEvent.selectOptions(within(form).getByLabelText('Bank'), 'wise');
    await userEvent.click(save);
    expect(await within(form).findByText(/payee recorded/)).toHaveTextContent(
      'Wise payee recorded. Payments are still made by hand until a bank is connected.',
    );
    expect(posts(calls)).toEqual([
      expect.objectContaining({
        path: `/v1/desk/handymen/${UNVERIFIED}/payout-recipient`,
        body: { provider: 'wise', recipientReference: 'cp_test_handyman_0002' },
      }),
    ]);
  });

  // The spare numbers change under an open form when another handyman's number is given or taken
  // back and the desk reads the handymen again.
  it.each([false, true])('submits the current spare after refresh; initially empty: %s', async (empty) => {
    const nextSpare = empty ? people[0]!.maskedNumber! : SPARE[1]!;
    const answers = {
      ...base,
      ...answer('deskHandymen', { people, spareMaskedNumbers: empty ? [] : SPARE }),
      ...answer(
        'deskHandymanMaskedNumber',
        { partyId: UNVERIFIED, maskedNumber: nextSpare },
        { partyId: UNVERIFIED },
      ),
    };
    const mounted = vi.spyOn(QueryClient.prototype, 'mount');
    const { calls, record: his } = await detailsOf(UNVERIFIED, answers);
    const queries = mounted.mock.contexts.at(-1) as QueryClient;
    mounted.mockRestore();
    const row = await openFact(his, 'Number customers see');
    const form = within(row).getByRole('form', { name: 'Masked number for Test Handyman Two' });
    if (empty) expect(within(form).queryByRole('combobox')).not.toBeInTheDocument();
    else expect(within(form).getByLabelText('Spare number')).toHaveValue(SPARE[0]);
    Object.assign(
      answers,
      answer('deskHandymen', {
        people: people.map((person) =>
          person.partyId === VERIFIED ? { ...person, maskedNumber: empty ? null : SPARE[0]! } : person,
        ),
        spareMaskedNumbers: [nextSpare],
      }),
    );
    await act(() => queries.invalidateQueries({ queryKey: ['deskHandymen'] }));
    await waitFor(() => expect(within(form).getByLabelText('Spare number')).toHaveValue(nextSpare));
    const submit = within(form).getByRole('button', { name: 'Give him this number' });
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    await waitFor(() =>
      expect(posts(calls)).toEqual([
        expect.objectContaining({
          path: `/v1/desk/handymen/${UNVERIFIED}/masked-number`,
          body: { maskedNumber: nextSpare },
        }),
      ]),
    );
  });

  it('shows each handyman’s masked number, and gives one a spare number or takes it back', async () => {
    const answers = {
      ...base,
      ...answer(
        'deskHandymanMaskedNumber',
        { partyId: UNVERIFIED, maskedNumber: '+447700900803' },
        { partyId: UNVERIFIED },
      ),
      ...answer('deskHandymanMaskedNumber', { partyId: VERIFIED, maskedNumber: null }, { partyId: VERIFIED }),
    };
    const applied = await detailsOf(NO_PAPERWORK, answers);
    // Someone with no profile yet has no number to give: the fact is read, with nothing to open.
    expect(fact(applied.record, 'Number customers see')).toHaveTextContent('None');
    expect(fact(applied.record, 'Number customers see').tagName).toBe('DIV');
    applied.unmount();

    const without = await detailsOf(UNVERIFIED, answers);
    expect(fact(without.record, 'Number customers see')).toHaveTextContent('He needs a masked number');
    const give = await openFact(without.record, 'Number customers see');
    const form = within(give).getByRole('form', { name: 'Masked number for Test Handyman Two' });
    await userEvent.selectOptions(within(form).getByLabelText('Spare number'), '+447700900803');
    await userEvent.click(within(form).getByRole('button', { name: 'Give him this number' }));
    expect(await within(form).findByRole('status')).toHaveTextContent(
      'His customers now see 07700 900803 for him.',
    );
    without.unmount();

    const numbered = await detailsOf(VERIFIED, answers);
    expect(fact(numbered.record, 'Number customers see')).toHaveTextContent('07700 900801');
    const take = await openFact(numbered.record, 'Number customers see');
    const change = within(take).getByRole('form', { name: 'Masked number for Test Handyman' });
    await userEvent.click(within(change).getByRole('button', { name: 'Take his number back' }));
    expect(await within(change).findByRole('status')).toHaveTextContent('now reach the desk');

    expect([...posts(without.calls), ...posts(numbered.calls)]).toEqual([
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
  it('says in words what a handyman’s profile still lacks, and nothing for a complete one', async () => {
    const list: DeskHandyman[] = [
      deskHandyman({ partyId: VERIFIED, name: 'Test Handyman', profileGaps: [] }),
      deskHandyman({
        partyId: UNVERIFIED,
        name: 'Test Handyman Two',
        profileGaps: ['photo', 'intro', 'working_week'],
      }),
    ];
    const answers = {
      ...answer('me', meAs('operator')),
      ...answer('deskHandymen', { people: list, spareMaskedNumbers: [] }),
      ...teamAround(list),
    };
    const lacking = await detailsOf(UNVERIFIED, answers);
    expect(fact(lacking.record, 'Trades and area')).toHaveTextContent(
      'profile still needs: photo, intro, confirmed working week',
    );
    lacking.unmount();
    const complete = await detailsOf(VERIFIED, answers);
    expect(fact(complete.record, 'Trades and area')).not.toHaveTextContent('profile still needs');
  });
});
