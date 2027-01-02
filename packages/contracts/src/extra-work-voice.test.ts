/**
 * HAO-2059 part voice-only: a find is one video or one voice note with its length, never both and
 * never neither; a correction may give either.
 */
import { describe, expect, it } from 'vitest';
import { ExtraWorkNotRightRequest, ExtraWorkRequest } from './api';

const DOC = '00000000-0000-4000-8000-000000000891';
const OTHER = '00000000-0000-4000-8000-000000000892';
const FIND = '00000000-0000-4000-8000-000000000880';

describe('the request to report extra work found on site', () => {
  it.each([
    ['a video', { videoId: DOC }],
    ['a video with words and photos', { videoId: DOC, description: 'Loose rail', photoIds: [OTHER] }],
    ['a voice note with its length', { voiceId: DOC, voiceSeconds: 180 }],
  ])('takes %s', (_, request) => {
    expect(ExtraWorkRequest.safeParse(request).success).toBe(true);
  });

  it.each([
    ['nothing spoken', { description: 'Loose rail' }],
    ['both a video and a voice note', { videoId: DOC, voiceId: OTHER, voiceSeconds: 20 }],
    ['a voice note with no length', { voiceId: DOC }],
    ['a length with no voice note', { videoId: DOC, voiceSeconds: 20 }],
    ['a voice note over three minutes', { voiceId: DOC, voiceSeconds: 181 }],
    ['a voice note of no length', { voiceId: DOC, voiceSeconds: 0 }],
  ])('refuses %s', (_, request) => {
    expect(ExtraWorkRequest.safeParse(request).success).toBe(false);
  });
});

describe('the request to say Handy’s reading is not right', () => {
  it('takes words alone, a new video, or a new voice note with its length', () => {
    for (const given of [{}, { videoId: DOC }, { voiceId: DOC, voiceSeconds: 30 }])
      expect(ExtraWorkNotRightRequest.safeParse({ extraWorkId: FIND, ...given }).success).toBe(true);
  });

  it('refuses a video and a voice note together, or a voice note with no length', () => {
    for (const given of [{ videoId: DOC, voiceId: OTHER, voiceSeconds: 30 }, { voiceId: DOC }])
      expect(ExtraWorkNotRightRequest.safeParse({ extraWorkId: FIND, ...given }).success).toBe(false);
  });
});
