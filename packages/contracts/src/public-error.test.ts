import { describe, expect, it, vi } from 'vitest';
import { publicMessage, reportFailure } from './public-error';

describe('publicMessage', () => {
  it('redacts a database url from a printed error', () => {
    const printed = publicMessage(
      new Error('connect postgres://handy:secret@ep-prod-marker.example/handy failed'),
    );
    expect(printed).toBe('Error: connect postgres://redacted failed');
  });
});

describe('reportFailure', () => {
  // The desk's failed reads (2 Dec 2026): the host's log showed each as a blank line with no cause.
  it('gives the log line a message, and the database error code from the cause', () => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    // As the query layer wraps what the database refused.
    const refused = new Error('Failed query: select "id" from "jobs" for no key update\nparams: Ada', {
      cause: Object.assign(new Error('deadlock detected'), { code: '40P01' }),
    });
    reportFailure({ route: '/v1/desk/exceptions' }, refused);
    const line = JSON.parse(printed.mock.calls[0]![0] as string) as Record<string, unknown>;
    printed.mockRestore();
    expect(line).toMatchObject({
      route: '/v1/desk/exceptions',
      message: 'Error: Failed query: select "id" from "jobs" for no key update',
      code: '40P01',
    });
  });
});
