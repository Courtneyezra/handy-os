// @vitest-environment jsdom
/**
 * Ben adds a handyman, sends him his sign-in invitation, changes his details, and stops or restarts
 * his work, all on the desk's Team view (ruling 290): the old handymen addresses open Team at that
 * handyman, and each fact under Details opens the form that changes it. Everyone here is invented.
 */
import type { DeskHandyman } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { deskHandyman, meAs } from '../test/fixtures';
import { answer, refusal, renderApp, teamAround, type Answers, type Call } from '../test/harness';

const CASEY = '00000000-0000-4000-8000-000000000951';
const STOPPED = '00000000-0000-4000-8000-000000000952';

const casey = deskHandyman({
  partyId: CASEY,
  name: 'Casey Example',
  mobile: '+447700900951',
  email: null,
  skills: ['plumbing', 'tv_mounting'],
  basePostcode: 'NG5 1AA',
  radiusMiles: 12,
  login: { state: 'invited', expiresAt: '2026-10-13T10:00:00.000Z' },
});
const stopped = deskHandyman({
  partyId: STOPPED,
  name: 'Robin Example',
  active: false,
  login: { state: 'none', expiresAt: null },
});
const listOf = (people: DeskHandyman[], spare: string[] = ['+447700900802']): Answers =>
  answer('deskHandymen', { people, spareMaskedNumbers: spare });
const base = (people: DeskHandyman[] = [stopped, casey]) => ({
  ...answer('me', meAs('operator')),
  ...listOf(people),
  ...teamAround(people),
});
const posts = (calls: Call[]) => calls.filter((call) => call.method === 'POST');
/** One of Details' facts, opened: its row, and the form or words under it. */
const openFact = async (title: RegExp) => {
  const row = await screen.findByRole('button', { name: title });
  await userEvent.click(row);
  return row.closest('li')!;
};
const formUnder = async (title: RegExp, name: string) => {
  await openFact(title);
  return screen.findByRole('form', { name });
};
const detailsForm = () => formUnder(/^Trades and area/, 'Details for Casey Example');

describe('the team at the handymen address', () => {
  it('offers to add one, lists whoever is not working apart, and says where each stands', async () => {
    renderApp({ answers: base(), at: '/desk/handymen' });
    const working = await screen.findByRole('region', { name: 'Handymen' });
    expect(
      within(working)
        .getAllByRole('button')
        .map((row) => row.querySelector('.dtm-title')!.textContent),
    ).toEqual(['Casey Example']);
    expect(within(working).getByRole('link', { name: 'Add a handyman' })).toHaveAttribute(
      'href',
      '/desk/team/new',
    );
    const resting = await screen.findByRole('region', { name: 'Not working' });
    expect(within(resting).getByRole('button', { name: /Robin Example/ })).toHaveTextContent('Work stopped');
    // The first working handyman's record stands beside the list; where he stands is under Details.
    const record = await screen.findByRole('region', { name: 'Casey Example' });
    await userEvent.click(within(record).getByRole('tab', { name: 'Details' }));
    expect(await within(record).findByRole('button', { name: /^Sign-in/ })).toHaveTextContent(
      'Invited, until Tuesday 13 October',
    );
    expect(within(record).getByRole('button', { name: /^Trades and area/ })).toHaveTextContent(
      'Plumbing, TV mounting · NG5 1AA · travels 12 miles',
    );
  });
});

describe('adding a handyman', () => {
  const added = answer('deskAddHandyman', {
    partyId: CASEY,
    invitation: {
      partyId: CASEY,
      channel: 'sms',
      expiresAt: '2026-10-13T10:00:00.000Z',
      sent: true,
      reason: null,
    },
  });

  const fill = async (form: HTMLElement) => {
    await userEvent.type(within(form).getByLabelText('Name'), 'Casey Example');
    await userEvent.type(within(form).getByLabelText('Mobile'), '07700 900951');
    await userEvent.click(within(form).getByLabelText('Plumbing'));
    await userEvent.click(within(form).getByLabelText('TV mounting'));
    await userEvent.type(within(form).getByLabelText('Base postcode'), 'ng5 1aa');
  };

  it('checks the details, adds him with his invitation, and opens his page saying it went', async () => {
    // The team before he is on it.
    const answers = { ...base([stopped]), ...added };
    const { calls, path } = renderApp({ at: '/desk/handymen/new', answers });
    const form = await screen.findByRole('form', { name: 'Add a handyman' });
    await userEvent.click(within(form).getByRole('button', { name: 'Add him' }));
    expect(within(form).getByRole('status')).toHaveTextContent('Give his name.');
    await userEvent.type(within(form).getByLabelText('Name'), 'Casey Example');
    await userEvent.type(within(form).getByLabelText('Mobile'), '07700 900951');
    await userEvent.click(within(form).getByRole('button', { name: 'Add him' }));
    expect(within(form).getByRole('status')).toHaveTextContent('Tick at least one trade.');
    expect(posts(calls)).toEqual([]);

    await userEvent.click(within(form).getByLabelText('Plumbing'));
    await userEvent.click(within(form).getByLabelText('TV mounting'));
    await userEvent.type(within(form).getByLabelText('Base postcode'), 'ng5 1aa');
    await userEvent.click(within(form).getByLabelText('His own rates'));
    await userEvent.type(within(form).getByLabelText('Hourly rate (£)'), '40');
    await userEvent.type(within(form).getByLabelText('Minimum charge (£)'), '55.50');
    await userEvent.type(within(form).getByLabelText('Materials markup (%)'), '15');
    // What the desk reads once he is added.
    Object.assign(answers, base([stopped, casey]));
    await userEvent.click(within(form).getByRole('button', { name: 'Add him' }));

    expect(await screen.findByRole('heading', { name: 'Casey Example' })).toBeInTheDocument();
    expect(path()).toBe(`/desk/team/${CASEY}/details`);
    // He is on the working list at once: his record opens with its history, at Details.
    expect(
      await within(screen.getByRole('region', { name: 'Casey Example' })).findByRole('tab', {
        name: 'Details',
      }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText(/is added/)).toHaveTextContent(
      'Casey Example is added. Invitation sent by text message. He can accept it until Tuesday 13 October.',
    );
    expect(posts(calls)).toEqual([
      expect.objectContaining({
        path: '/v1/desk/handymen',
        body: {
          name: 'Casey Example',
          mobile: '07700 900951',
          email: null,
          skills: ['tv_mounting', 'plumbing'],
          basePostcode: 'NG5 1AA',
          radiusMiles: 15,
          rates: { hourlyPence: 4000, minimumChargePence: 5550, materialsMarkupBps: 1500 },
          invite: 'sms',
        },
      }),
    ]);
  });

  it('can add him without an invitation yet', async () => {
    const { calls } = renderApp({
      at: '/desk/handymen/new',
      answers: { ...base([casey]), ...answer('deskAddHandyman', { partyId: CASEY, invitation: null }) },
    });
    const form = await screen.findByRole('form', { name: 'Add a handyman' });
    await fill(form);
    await userEvent.click(within(form).getByLabelText('Not yet'));
    await userEvent.click(within(form).getByRole('button', { name: 'Add him' }));
    expect(await screen.findByText(/is added/)).toHaveTextContent('No invitation has gone yet');
    expect(posts(calls)[0]!.body).toEqual(expect.objectContaining({ invite: null, rates: null }));
  });

  it.each([
    ['mobile_taken', "That number is already someone's in Handy."],
    ['email_invalid', "That isn't an email address."],
    ['not_allowed_in_staging', 'only the allowlisted test numbers and addresses can be added'],
  ])('says why when the API refuses him: %s', async (code, words) => {
    renderApp({
      at: '/desk/handymen/new',
      answers: { ...base(), 'POST /v1/desk/handymen': refusal(422, code) },
    });
    const form = await screen.findByRole('form', { name: 'Add a handyman' });
    await fill(form);
    await userEvent.click(within(form).getByRole('button', { name: 'Add him' }));
    expect(await within(form).findByRole('status')).toHaveTextContent(words);
  });

  it('asks for a map point when Handy cannot place his postcode’s district, and sends it', async () => {
    const answers: Answers = { ...base([casey]), 'POST /v1/desk/handymen': refusal(422, 'base_unplaced') };
    const { calls } = renderApp({ at: '/desk/handymen/new', answers });
    const form = await screen.findByRole('form', { name: 'Add a handyman' });
    await fill(form);
    await userEvent.click(within(form).getByRole('button', { name: 'Add him' }));
    expect(await within(form).findByRole('status')).toHaveTextContent("can't place that postcode's district");
    Object.assign(answers, added);
    await userEvent.click(within(form).getByRole('button', { name: 'Add him' }));
    expect(within(form).getByRole('status')).toHaveTextContent('Give his base as a latitude and a longitude');
    await userEvent.type(within(form).getByLabelText('Base latitude'), '52.95');
    await userEvent.type(within(form).getByLabelText('Base longitude'), '-1.15');
    await userEvent.click(within(form).getByRole('button', { name: 'Add him' }));
    await screen.findByRole('heading', { name: 'Casey Example' });
    expect(posts(calls).at(-1)!.body).toEqual(
      expect.objectContaining({ basePoint: { latitude: 52.95, longitude: -1.15 } }),
    );
  });
});

describe('his quote page', () => {
  const DOC = '00000000-0000-4000-8000-000000000953';
  const sha = async (bytes: Uint8Array<ArrayBuffer>) =>
    [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');

  it('uploads his photo in three steps, then reads him again', async () => {
    const answers = {
      ...base([casey]),
      ...answer(
        'deskHandymanPhoto',
        {
          documentId: DOC,
          uploadUrl: 'https://files.example.invalid/photo',
          headers: { 'content-type': 'image/png' },
        },
        { partyId: CASEY },
      ),
      ...answer(
        'deskHandymanPhotoStored',
        { partyId: CASEY, photoUrl: 'https://files.example.invalid/read' },
        { partyId: CASEY, documentId: DOC },
      ),
    };
    const { calls } = renderApp({ at: `/desk/handymen/${CASEY}`, answers });
    const form = await detailsForm();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const file = new File([bytes], 'casey.png', { type: 'image/png' });
    await userEvent.upload(within(form).getByLabelText('Choose photo'), file);
    expect(await within(form).findByText('His photo is saved.')).toBeInTheDocument();
    const steps = calls.filter((call) => call.method !== 'GET');
    expect(steps.map((call) => `${call.method} ${call.path}`)).toEqual([
      `POST /v1/desk/handymen/${CASEY}/photo`,
      'PUT https://files.example.invalid/photo',
      `POST /v1/desk/handymen/${CASEY}/photo/${DOC}/stored`,
    ]);
    expect(steps[0]!.body).toEqual({ contentType: 'image/png', byteLength: 4, sha256: await sha(bytes) });
    expect(calls.filter((call) => call.path === '/v1/desk/handymen').length).toBeGreaterThan(1);
  });

  it('refuses a file that is not a photo before asking the API', async () => {
    const { calls } = renderApp({ at: `/desk/handymen/${CASEY}`, answers: base([casey]) });
    const form = await detailsForm();
    await userEvent.upload(
      within(form).getByLabelText('Choose photo'),
      new File(['x'], 'a.pdf', { type: 'application/pdf' }),
      { applyAccept: false },
    );
    expect(await within(form).findByRole('status')).toHaveTextContent('Choose a JPEG, PNG or WebP photo.');
    expect(posts(calls)).toEqual([]);
  });

  it('saves his introduction with his details, and says how it reads to the customer', async () => {
    const { calls } = renderApp({
      at: `/desk/handymen/${CASEY}`,
      answers: {
        ...base([{ ...casey, photoUrl: 'https://files.example.invalid/read' }]),
        ...answer('deskEditHandyman', { partyId: CASEY, invitation: null }, { partyId: CASEY }),
      },
    });
    const form = await detailsForm();
    expect(within(form).getByLabelText('Replace photo')).toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText('Introduction'), 'Plumber for twelve years.');
    expect(within(form).getByLabelText('How the customer sees him')).toHaveTextContent(
      'CaseyPlumber for twelve years.',
    );
    await userEvent.click(within(form).getByRole('button', { name: 'Save his details' }));
    expect(await within(form).findByText('His details are saved.')).toBeInTheDocument();
    expect(posts(calls)[0]!.body).toEqual(expect.objectContaining({ intro: 'Plumber for twelve years.' }));
  });
});

describe('his page', () => {
  it('changes his details, keeping what is held', async () => {
    const withRates = {
      ...casey,
      email: 'casey@example.invalid',
      rates: { hourlyPence: 4000, minimumChargePence: 6000, materialsMarkupBps: 1500 },
    };
    const { calls } = renderApp({
      at: `/desk/handymen/${CASEY}`,
      answers: {
        ...base([withRates]),
        ...answer('deskEditHandyman', { partyId: CASEY, invitation: null }, { partyId: CASEY }),
      },
    });
    const form = await detailsForm();
    expect(within(form).getByLabelText('Name')).toHaveValue('Casey Example');
    expect(within(form).getByLabelText('Plumbing')).toBeChecked();
    expect(within(form).getByLabelText('Hourly rate (£)')).toHaveValue('40');
    expect(form).toHaveTextContent('An email can be changed, not removed.');
    expect(form).toHaveTextContent('can be changed, not removed');
    expect(within(form).queryByLabelText('His own rates')).not.toBeInTheDocument();
    const radius = within(form).getByLabelText('Travel radius (miles)');
    await userEvent.clear(radius);
    await userEvent.type(radius, '20');
    await userEvent.click(within(form).getByRole('button', { name: 'Save his details' }));
    expect(await within(form).findByRole('status')).toHaveTextContent('His details are saved.');
    expect(posts(calls)).toEqual([
      expect.objectContaining({
        path: `/v1/desk/handymen/${CASEY}`,
        body: {
          name: 'Casey Example',
          mobile: '+447700900951',
          email: 'casey@example.invalid',
          skills: ['tv_mounting', 'plumbing'],
          basePostcode: 'NG5 1AA',
          radiusMiles: 20,
          rates: { hourlyPence: 4000, minimumChargePence: 6000, materialsMarkupBps: 1500 },
        },
      }),
    ]);
  });

  it.each([false, true])(
    'prefills his map point and discards it for a changed postcode: %s',
    async (changePostcode) => {
      const basePoint = { latitude: 52.9, longitude: -1.2 };
      const { calls } = renderApp({
        at: `/desk/handymen/${CASEY}`,
        answers: {
          ...base([{ ...casey, basePoint }]),
          ...answer('deskEditHandyman', { partyId: CASEY, invitation: null }, { partyId: CASEY }),
        },
      });
      const form = await detailsForm();
      expect(within(form).getByLabelText('Base latitude')).toHaveValue('52.9');
      expect(within(form).getByLabelText('Base longitude')).toHaveValue('-1.2');
      if (changePostcode) {
        const postcode = within(form).getByLabelText('Base postcode');
        await userEvent.clear(postcode);
        await userEvent.type(postcode, 'NG7');
      }
      await userEvent.click(within(form).getByRole('button', { name: 'Save his details' }));
      expect(await within(form).findByRole('status')).toHaveTextContent('His details are saved.');
      const body = posts(calls).at(-1)!.body;
      if (changePostcode) expect(body).not.toHaveProperty('basePoint');
      else expect(body).toMatchObject({ basePoint });
    },
  );

  it('sends a new invitation, and says when WhatsApp would not carry it', async () => {
    const { calls } = renderApp({
      at: `/desk/handymen/${CASEY}`,
      answers: {
        ...base([casey]),
        ...answer(
          'deskInviteHandyman',
          {
            partyId: CASEY,
            channel: 'whatsapp',
            expiresAt: '2026-10-13T10:00:00.000Z',
            sent: false,
            reason: 'window_shut',
          },
          { partyId: CASEY },
        ),
      },
    });
    const form = await formUnder(/^Sign-in/, 'Sign-in invitation for Casey Example');
    await userEvent.selectOptions(within(form).getByLabelText('Send by'), 'whatsapp');
    await userEvent.click(within(form).getByRole('button', { name: 'Send a new invitation' }));
    expect(await within(form).findByRole('status')).toHaveTextContent(
      'The invitation was not sent: WhatsApp only carries an approved message',
    );
    expect(within(form).getByRole('status')).toHaveTextContent('Send it by text instead');
    expect(posts(calls)).toEqual([
      expect.objectContaining({
        path: `/v1/desk/handymen/${CASEY}/invitation`,
        body: { channel: 'whatsapp' },
      }),
    ]);
  });

  it('says a masked number is needed, and gives him a spare one', async () => {
    const { calls } = renderApp({
      at: `/desk/handymen/${CASEY}`,
      answers: {
        ...base([casey]),
        ...answer(
          'deskHandymanMaskedNumber',
          { partyId: CASEY, maskedNumber: '+447700900802' },
          { partyId: CASEY },
        ),
      },
    });
    expect(await screen.findByRole('button', { name: /^Number customers see/ })).toHaveTextContent(
      'He needs a masked number: his jobs are not masked until he has one',
    );
    const form = await formUnder(/^Number customers see/, 'Masked number for Casey Example');
    await userEvent.click(within(form).getByRole('button', { name: 'Give him this number' }));
    expect(await within(form).findByRole('status')).toHaveTextContent('07700 900802');
    expect(posts(calls)[0]).toEqual(expect.objectContaining({ body: { maskedNumber: '+447700900802' } }));
  });

  it('says when the business has no spare number for him', async () => {
    renderApp({
      at: `/desk/handymen/${CASEY}`,
      answers: { ...base([casey]), ...listOf([casey], []) },
    });
    await openFact(/^Number customers see/);
    expect(await screen.findByText(/No spare numbers/)).toHaveTextContent(
      'No spare numbers. The business needs another number before he can have one.',
    );
  });

  it('stops his work only once Ben confirms, and says which jobs still need a handyman', async () => {
    const { calls } = renderApp({
      at: `/desk/handymen/${CASEY}`,
      answers: {
        ...base([casey]),
        ...answer('deskHandymanActive', { partyId: CASEY, active: false, liveJobs: 2 }, { partyId: CASEY }),
      },
    });
    await openFact(/^Working/);
    await userEvent.click(await screen.findByRole('button', { name: 'Stop his work' }));
    const confirm = screen.getByRole('group', { name: 'Stop his work' });
    expect(confirm).toHaveTextContent("he can't be offered jobs or sign in");
    expect(confirm).toHaveTextContent('calls and texts to his number reach the desk');
    expect(posts(calls)).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Yes, stop his work' }));
    expect(await screen.findByText(/He still has 2 live jobs/)).toHaveTextContent(
      'Give each to another handyman from the jobs queue.',
    );
    expect(posts(calls)).toEqual([
      expect.objectContaining({ path: `/v1/desk/handymen/${CASEY}/active`, body: { active: false } }),
    ]);
  });

  it('restarts a stopped handyman’s work and asks for a new invitation', async () => {
    renderApp({
      at: `/desk/handymen/${STOPPED}`,
      answers: {
        ...base(),
        ...answer(
          'deskHandymanActive',
          { partyId: STOPPED, active: true, liveJobs: 0 },
          { partyId: STOPPED },
        ),
      },
    });
    // Someone whose work is stopped has no history to show: his record is his Details.
    const record = await screen.findByRole('region', { name: 'Robin Example' });
    expect(within(record).queryByRole('tab')).toBeNull();
    const signIn = await openFact(/^Sign-in/);
    expect(within(signIn).getByText('Restart his work before you invite him.')).toBeInTheDocument();
    await openFact(/^Stopped/);
    await userEvent.click(screen.getByRole('button', { name: 'Restart his work' }));
    await waitFor(() =>
      expect(screen.getByText(/His work is restarted/)).toHaveTextContent(
        'Send him a new invitation so he can sign in.',
      ),
    );
  });

  it('says when there is no such handyman', async () => {
    renderApp({ at: '/desk/handymen/00000000-0000-4000-8000-000000000999', answers: base() });
    expect(await screen.findByText('There is no such handyman.')).toBeInTheDocument();
  });
});

describe('whether a handyman can take jobs', () => {
  const APPROVED = '2026-10-01T09:00:00.000Z';
  const open = (over: Partial<DeskHandyman>, me = meAs('operator')) =>
    renderApp({
      at: `/desk/handymen/${CASEY}`,
      answers: {
        ...base([{ ...casey, ...over }]),
        ...answer('me', me),
        ...answer(
          'deskHandymanVetting',
          { partyId: CASEY, approved: true, insuredUntil: '2027-11-01' },
          { partyId: CASEY },
        ),
      },
    });
  const section = () => formUnder(/^Approved/, 'Can Casey Example take jobs');

  it('says what each state means for him, in words', async () => {
    const states: Array<[Partial<DeskHandyman>, string[], string]> = [
      [
        {},
        ['Not approved', 'No insurance date'],
        'He is not shown any jobs until he is approved and has an insurance date.',
      ],
      [{ insuredUntil: '2027-11-01' }, ['Not approved'], 'He is not shown any jobs until he is approved.'],
      [
        { approvedAt: APPROVED },
        ['No insurance date'],
        'He is approved, but he is not shown any jobs until he has an insurance date.',
      ],
      [
        { approvedAt: APPROVED, insuredUntil: '2026-10-05' },
        ['Insurance expired'],
        'He is not shown any jobs: his insurance ran out on 5 October 2026. Give the new date once he has renewed it.',
      ],
      [
        { approvedAt: APPROVED, insuredUntil: '2026-10-20' },
        ['Insurance runs out in 14 days'],
        'He is shown jobs for now. His insurance runs out on 20 October 2026, in 14 days. After that he is shown none until you give a new date.',
      ],
      [
        { approvedAt: APPROVED, insuredUntil: '2027-11-01' },
        ['Can take jobs'],
        'He is shown jobs that fit his trades and area. Insured until 1 November 2027.',
      ],
    ];
    for (const [over, labels, words] of states) {
      const view = open(over);
      const form = await section();
      for (const label of labels) expect(within(form).getByText(label)).toBeInTheDocument();
      expect(within(form).getByText(words)).toBeInTheDocument();
      view.unmount();
    }
  });

  it('counts the last day of his insurance as covered, and the day after as expired', async () => {
    const last = open({ approvedAt: APPROVED, insuredUntil: '2026-10-06' });
    expect(within(await section()).getByText('Insurance runs out today')).toBeInTheDocument();
    last.unmount();
    open({ approvedAt: APPROVED, insuredUntil: '2026-10-05' });
    expect(within(await section()).getByText('Insurance expired')).toBeInTheDocument();
  });

  it('shows what is held and saves the approval and the date through the vetting route', async () => {
    const { calls } = open({});
    const form = await section();
    const approved = within(form).getByRole('switch', { name: 'Approved' });
    expect(approved).not.toBeChecked();
    expect(within(form).getByLabelText('Insured until')).toHaveValue('');
    await userEvent.click(approved);
    await userEvent.type(within(form).getByLabelText('Insured until'), '2027-11-01');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByRole('status')).toHaveTextContent('Saved.');
    expect(posts(calls)).toEqual([
      expect.objectContaining({
        path: `/v1/desk/handymen/${CASEY}/vetting`,
        body: { approved: true, insuredUntil: '2027-11-01' },
      }),
    ]);
  });

  it('takes the approval back and clears the date with a null', async () => {
    const { calls } = open({ approvedAt: APPROVED, insuredUntil: '2027-11-01' });
    const form = await section();
    expect(within(form).getByRole('switch', { name: 'Approved' })).toBeChecked();
    expect(within(form).getByLabelText('Insured until')).toHaveValue('2027-11-01');
    await userEvent.click(within(form).getByRole('switch', { name: 'Approved' }));
    await userEvent.clear(within(form).getByLabelText('Insured until'));
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await within(form).findByRole('status');
    expect(posts(calls)).toEqual([
      expect.objectContaining({ body: { approved: false, insuredUntil: null } }),
    ]);
  });

  it('is read-only for someone who may see the handymen but not manage them', async () => {
    const operator = meAs('operator');
    open(
      { approvedAt: APPROVED, insuredUntil: '2026-10-05' },
      { ...operator, capabilities: operator.capabilities.filter((each) => each !== 'handymen.manage') },
    );
    const region = await openFact(/^Approved/);
    expect(region).toHaveTextContent('Insurance expired');
    expect(region).toHaveTextContent('Approved: Yes');
    expect(region).toHaveTextContent('Insured until: 5 October 2026');
    expect(region).toHaveTextContent('Only someone who manages the handymen can change this.');
    expect(within(region).queryByRole('switch')).not.toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('says a stopped handyman is shown no jobs whatever is set', async () => {
    renderApp({
      at: `/desk/handymen/${STOPPED}`,
      answers: base([{ ...stopped, approvedAt: APPROVED, insuredUntil: '2027-11-01' }]),
    });
    const approval = await openFact(/^Approved/);
    expect(
      within(approval).getByText('His work is stopped, so he is shown no jobs whatever is set here.'),
    ).toBeInTheDocument();
  });
});
