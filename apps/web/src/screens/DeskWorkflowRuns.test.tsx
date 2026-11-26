// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { BUSINESS_ID, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

it('lists each flow with its case, status, step, what it waits on, its times and its errors', async () => {
  renderApp({
    at: '/desk/flows',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskWorkflowRuns', {
        windowHours: 72,
        flows: [
          {
            workflowId: `lead.nudges:${BUSINESS_ID}:${uuid(1)}:${uuid(2)}`,
            name: 'lead.nudges',
            caseKind: 'case_file',
            caseId: uuid(1),
            status: 'PENDING',
            step: 'DBOS.recv',
            stepsRecorded: 3,
            waiting: { on: 'message', until: minutesAgo(-50) },
            startedAt: minutesAgo(70),
            updatedAt: minutesAgo(10),
            finishedAt: null,
            attempts: 2,
            stepErrors: 0,
            lastError: null,
          },
          {
            workflowId: `case.lifecycle:${BUSINESS_ID}:${uuid(3)}`,
            name: 'case.lifecycle',
            caseKind: 'job',
            caseId: uuid(3),
            status: 'ERROR',
            step: 'transition:quoting',
            stepsRecorded: 2,
            waiting: null,
            startedAt: minutesAgo(30),
            updatedAt: minutesAgo(20),
            finishedAt: minutesAgo(20),
            attempts: 1,
            stepErrors: 1,
            lastError: 'TypeError: no such job',
          },
        ],
      }),
    },
  });
  const list = await screen.findByRole('list', { name: 'Running flows' });
  const [nudges, lifecycle] = within(list).getAllByRole('listitem');
  expect(nudges).toHaveTextContent('lead.nudges');
  expect(nudges).toHaveTextContent('Running');
  expect(nudges).toHaveTextContent(`Case: ${uuid(1)}`);
  expect(nudges).toHaveTextContent('Step: DBOS.recv (3 steps recorded)');
  expect(nudges).toHaveTextContent('Waiting for a message until 11:50');
  expect(nudges).toHaveTextContent('Started 09:50, last changed 10:50');
  expect(nudges).toHaveTextContent('Recovered 1 time');
  expect(lifecycle).toHaveTextContent('case.lifecycle');
  expect(lifecycle).toHaveTextContent('Failed');
  expect(lifecycle).toHaveTextContent(`Job: ${uuid(3)}`);
  expect(lifecycle).toHaveTextContent('Step: transition:quoting');
  expect(lifecycle).toHaveTextContent('1 step error');
  expect(lifecycle).toHaveTextContent('TypeError: no such job');
  expect(lifecycle).not.toHaveTextContent('Waiting');
  expect(screen.getByText(/failed in the last 72 hours/)).toBeInTheDocument();
  expect(
    within(screen.getByRole('group', { name: 'Builder tools' })).getByRole('link', { name: 'Running flows' }),
  ).toHaveAttribute('aria-current', 'page');
});

it('says so when no flow is running', async () => {
  renderApp({
    at: '/desk/flows',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskWorkflowRuns', { windowHours: 72, flows: [] }),
    },
  });
  expect(await screen.findByText('No flows are running')).toBeInTheDocument();
});
