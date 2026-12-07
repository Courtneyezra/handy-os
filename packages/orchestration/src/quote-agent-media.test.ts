/**
 * What the quote agent reads of the job's photos and videos: the vision step's description of each,
 * once, across the job's conversations, the latest kept. No database, no model.
 */
import { describe, expect, it } from 'vitest';
import type { CaseFile } from '@handy-os/desk';
import { mediaDescriptionsOf } from './quote-agent-inputs';

const described = (id: string, kind: 'image' | 'video', description: string | null) => ({
  id,
  kind,
  mime: kind === 'video' ? 'video/mp4' : 'image/jpeg',
  path: null,
  url: null,
  description: description
    ? { kind, description, confidence: 'high', model: 'vision-test', at: '2026-10-22T09:00:00Z' }
    : null,
});
const file = (...turns: Array<Array<ReturnType<typeof described>>>) =>
  ({ turns: turns.map((media) => ({ media })) }) as unknown as Pick<CaseFile, 'turns'>;

describe('the photos and videos the quote agent reads', () => {
  it('reads each described photo or video once, across the job’s conversations, in order', () => {
    const first = file(
      [described('m1', 'image', ' A dripping chrome mixer tap. '), described('m2', 'image', null)],
      [described('m3', 'video', 'Water pooling under the sink.')],
    );
    const second = file([described('m1', 'image', 'A dripping chrome mixer tap.')]);
    expect(mediaDescriptionsOf([first, second])).toEqual([
      'Photo: A dripping chrome mixer tap.',
      'Video: Water pooling under the sink.',
    ]);
  });

  it('keeps the latest twelve, each at most 600 characters', () => {
    const many = file(
      Array.from({ length: 15 }, (_, i) =>
        described(`m${i}`, 'image', `Photo number ${i}. ${'x'.repeat(700)}`),
      ),
    );
    const read = mediaDescriptionsOf([many]);
    expect(read).toHaveLength(12);
    expect(read[0]).toMatch(/^Photo: Photo number 3\./);
    expect(read.every((words) => words.length <= 'Photo: '.length + 600)).toBe(true);
    expect(mediaDescriptionsOf([file([])])).toEqual([]);
  });
});
