// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { KnowledgeEntryView, KnowledgeVersionView } from '@handy-os/contracts';
import { meAs } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const version = (over: Partial<KnowledgeVersionView>): KnowledgeVersionView => ({
  question: 'Are you insured?',
  versionId: '00000000-0000-4000-8000-000000000a01',
  version: 1,
  status: 'draft',
  words: 'We are fully insured.',
  writtenBy: 'Repository seed',
  writtenAt: '2026-10-25T09:00:00.000Z',
  approvedBy: null,
  approvedAt: null,
  ...over,
});

const insurance: KnowledgeEntryView = {
  id: '00000000-0000-4000-8000-0000000000e1',
  key: 'insurance',
  topic: 'insurance',
  question: 'Are you insured?',
  status: 'draft',
  signs: 'ben',
  source: 'Rulings 140 and 168',
  factCheck: 'needed',
  factCheckNote: 'The website says AXA; check the policy schedule.',
  approved: null,
  draft: version({ words: 'Yes, we are fully insured: {insurance_cover}.' }),
  history: [version({ words: 'Yes, we are fully insured: {insurance_cover}.' })],
  tokens: { insurance_cover: null },
};

const approvedWords = version({
  versionId: '00000000-0000-4000-8000-000000000a02',
  status: 'approved',
  words: 'Yes, we cover Beeston.',
  approvedBy: 'Ben Test',
  approvedAt: '2026-10-25T09:30:00.000Z',
});
const area: KnowledgeEntryView = {
  ...insurance,
  id: '00000000-0000-4000-8000-0000000000e2',
  key: 'area_covered',
  topic: 'coverage',
  question: 'Do you cover Beeston?',
  status: 'approved',
  signs: 'any_admin',
  factCheck: 'not_needed',
  factCheckNote: null,
  approved: approvedWords,
  draft: version({
    versionId: '00000000-0000-4000-8000-000000000a03',
    version: 2,
    words: 'Yes, Beeston is fine.',
  }),
  history: [approvedWords],
  tokens: {},
};

const at = (role: Parameters<typeof meAs>[0], extra = {}) =>
  renderApp({
    at: '/desk/knowledge',
    answers: {
      ...answer('me', meAs(role)),
      ...answer('deskKnowledge', { entries: [insurance, area] }),
      ...extra,
    },
  });

describe('the knowledge base page', () => {
  it('shows approved words beside the draft waiting, and filters to what needs a fact check', async () => {
    at('admin');
    const card = await screen.findByRole('listitem', { name: 'Do you cover Beeston?' });
    expect(card).toHaveTextContent('Yes, we cover Beeston.');
    expect(card).toHaveTextContent('approved by Ben Test');
    expect(card).toHaveTextContent('Draft waiting, never said until approved (version 2)');
    expect(card).toHaveTextContent('Yes, Beeston is fine.');
    await userEvent.click(screen.getByRole('button', { name: 'Needs fact check' }));
    expect(screen.queryByRole('listitem', { name: 'Do you cover Beeston?' })).toBeNull();
    const needs = screen.getByRole('listitem', { name: 'Are you insured?' });
    expect(needs).toHaveTextContent('To check: The website says AXA');
    expect(needs).toHaveTextContent(
      '{insurance_cover} has no value yet, so the agents do not say this entry',
    );
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search' }), 'beeston');
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
  });

  it('holds approval until the facts are checked, and hides approval of a reserved topic from an admin', async () => {
    at('admin');
    const card = await screen.findByRole('listitem', { name: 'Are you insured?' });
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Facts checked' })).toBeEnabled();
    const ordinary = screen.getByRole('listitem', { name: 'Do you cover Beeston?' });
    expect(within(ordinary).getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it.each(['admin', 'operator', 'owner'] as const)(
    'limits bot approval to the founder for %s',
    async (role) => {
      const bot: KnowledgeEntryView = {
        ...insurance,
        key: 'are_you_a_bot',
        topic: 'other',
        signs: 'founder',
        factCheck: 'checked',
      };
      at(role, {
        ...answer('deskKnowledge', { entries: [bot] }),
        [`POST /v1/desk/knowledge/${bot.id}/approve`]: refusal(403, 'not_signer'),
      });
      const card = await screen.findByRole('listitem', { name: bot.question });
      if (role === 'owner') {
        await userEvent.click(within(card).getByRole('button', { name: 'Approve' }));
        expect(await within(card).findByRole('alert')).toHaveTextContent(
          'Only the founder signs this entry.',
        );
      } else {
        expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull();
      }
    },
  );

  it('lets Ben approve a checked draft, naming the version he read', async () => {
    const { calls } = at('operator', {
      ...answer('deskKnowledgeApprove', { ...area, draft: null }, { entryId: area.id }),
    });
    const card = await screen.findByRole('listitem', { name: 'Do you cover Beeston?' });
    await userEvent.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: expect.stringContaining(`/v1/desk/knowledge/${area.id}/approve`),
      body: { versionId: area.draft!.versionId, question: area.draft!.question, words: area.draft!.words },
    });
    const insured = screen.getByRole('listitem', { name: 'Are you insured?' });
    expect(within(insured).getByRole('button', { name: 'Approve' })).toBeDisabled();
  });

  it('opens each edit with refreshed values and preserves an active edit', async () => {
    const entries = [structuredClone(insurance), structuredClone(area)];
    at('operator', {
      ...answer('deskKnowledge', { entries }),
      ...answer('deskKnowledgeFactCheck', insurance, { entryId: insurance.id }),
    });
    await screen.findByRole('listitem', { name: area.question });
    entries[1] = {
      ...area,
      question: 'Do you cover Derby?',
      draft: { ...area.draft!, question: 'Do you cover Derby?', words: 'Yes, Derby is covered.' },
    };
    const insured = screen.getByRole('listitem', { name: insurance.question });
    await userEvent.click(within(insured).getByRole('button', { name: 'Facts checked' }));
    const refreshed = await screen.findByRole('listitem', { name: 'Do you cover Derby?' });
    await userEvent.click(within(refreshed).getByRole('button', { name: 'Edit' }));
    const field = within(refreshed).getByRole('textbox', { name: 'The customer’s question' });
    expect(field).toHaveValue('Do you cover Derby?');
    expect(within(refreshed).getByRole('textbox', { name: 'Our answer' })).toHaveValue(
      'Yes, Derby is covered.',
    );
    await userEvent.clear(field);
    await userEvent.type(field, 'Do you cover Arnold?');
    await userEvent.click(within(insured).getByRole('button', { name: 'Facts checked' }));
    expect(field).toHaveValue('Do you cover Arnold?');
    await userEvent.click(within(refreshed).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(refreshed).getByRole('button', { name: 'Edit' }));
    expect(within(refreshed).getByRole('textbox', { name: 'The customer’s question' })).toHaveValue(
      'Do you cover Derby?',
    );
  });

  it('adds a draft and says why a refusal came back', async () => {
    const { calls } = at('admin', {
      'POST /v1/desk/knowledge': refusal(409, 'key_taken'),
    });
    const form = await screen.findByRole('form', { name: 'New entry' });
    await userEvent.selectOptions(within(form).getByRole('combobox', { name: 'Topic' }), 'hours');
    await userEvent.type(
      within(form).getByRole('textbox', { name: 'The customer’s question' }),
      'Do you work Sundays?',
    );
    await userEvent.type(within(form).getByRole('textbox', { name: /Our answer/ }), 'No, we do not.');
    await userEvent.click(within(form).getByRole('button', { name: 'Add as a draft' }));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      topic: 'hours',
      question: 'Do you work Sundays?',
      words: 'No, we do not.',
    });
    expect(await within(form).findByRole('alert')).toHaveTextContent('An entry with that id already exists.');
  });
});
