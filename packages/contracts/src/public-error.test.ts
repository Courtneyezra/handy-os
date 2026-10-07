import { describe, expect, it } from 'vitest';
import { publicMessage } from './public-error';

describe('publicMessage', () => {
  it('redacts a database url from a printed error', () => {
    const printed = publicMessage(
      new Error('connect postgres://handy:secret@ep-prod-marker.example/handy failed'),
    );
    expect(printed).toBe('Error: connect postgres://redacted failed');
  });
});
