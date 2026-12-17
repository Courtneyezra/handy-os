// @vitest-environment jsdom
/** The desk's Quote page: Google reviews and the gallery of example work. Everyone here is invented. */
import type { BusinessReviews, QuoteShowcaseView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs, quoteShowcase } from '../test/fixtures';
import { answer, refusal, renderApp, type Call } from '../test/harness';

const A = '00000000-0000-4000-8000-000000000a01';
const B = '00000000-0000-4000-8000-000000000a02';
const C = '00000000-0000-4000-8000-000000000a03';

const reviews: BusinessReviews = {
  source: 'google',
  rating: 4.8,
  count: 112,
  url: 'https://reviews.example.invalid/handy',
  checkedOn: '2026-10-01',
  reviews: [{ author: 'Sam Example', stars: 5, text: 'Tidy and on time.', on: '2026-09-20' }],
};
const gallery: QuoteShowcaseView['gallery'] = [
  { documentId: A, media: 'photo', caption: 'A retiled wall', url: 'https://files.example.invalid/a' },
  { documentId: B, media: 'video', caption: 'A hung shelf', url: 'https://files.example.invalid/b' },
  { documentId: C, media: 'photo', caption: 'A fitted tap', url: null },
];
const full = quoteShowcase({ reviews, gallery });

const at = (view: QuoteShowcaseView, extra = {}) =>
  renderApp({
    at: '/desk/quote-page',
    answers: { ...answer('me', meAs('owner')), ...answer('deskQuoteShowcase', view), ...extra },
  });
const posts = (calls: Call[]) => calls.filter((call) => call.method !== 'GET');

describe('the desk quote page', () => {
  it('shows the reviews and the gallery as kept, and is on the founder’s menu', async () => {
    at(full);
    const form = await screen.findByRole('form', { name: 'Google reviews' });
    expect(within(form).getByLabelText('Rating')).toHaveValue('4.8');
    expect(within(form).getByLabelText('Number of reviews')).toHaveValue('112');
    expect(within(form).getByLabelText('Author 1')).toHaveValue('Sam Example');
    const rows = within(screen.getByRole('list', { name: 'Examples' })).getAllByRole('listitem');
    expect(rows.map((row) => within(row).getByLabelText(/^Caption/))).toHaveLength(3);
    expect(within(rows[0]!).getByLabelText('Caption 1')).toHaveValue('A retiled wall');
    const others = screen.getByRole('navigation', { name: 'Other pages' });
    await userEvent.click(within(others).getByText('More'));
    const link = within(others).getByRole('link', { name: 'Quote page' });
    expect(link).toHaveAttribute('href', '/desk/quote-page');
    expect(link).toHaveAttribute('aria-current', 'page');
  });

  it('says which items show as reels: a video marked as our own work, and it changes as it is ticked', async () => {
    at(full);
    const rows = within(await screen.findByRole('list', { name: 'Examples' })).getAllByRole('listitem');
    expect(within(rows[0]!).getByText('Gallery tile, example')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Gallery tile, example')).toBeInTheDocument();
    await userEvent.click(within(rows[1]!).getByLabelText('Our own work 2'));
    expect(within(rows[1]!).getByText('Shows as a reel')).toBeInTheDocument();
    // A photo of our own work stays a tile.
    await userEvent.click(within(rows[0]!).getByLabelText('Our own work 1'));
    expect(within(rows[0]!).getByText('Gallery tile, our work')).toBeInTheDocument();

    // Picking a video to upload as our own work says it will be a reel.
    const form = screen.getByRole('form', { name: 'Add an example' });
    await userEvent.upload(
      within(form).getByLabelText('Photo or video'),
      new File(['x'], 'floor.mp4', { type: 'video/mp4' }),
    );
    expect(within(form).queryByRole('note')).toBeNull();
    await userEvent.click(within(form).getByLabelText('Our own work, not an illustration'));
    expect(within(form).getByRole('note')).toHaveTextContent('This video will show as a reel');
  });

  it('says plainly when nothing is kept, pre-filling nothing', async () => {
    at(quoteShowcase());
    const form = await screen.findByRole('form', { name: 'Google reviews' });
    expect(within(form).getByLabelText('Rating')).toHaveValue('');
    expect(screen.getByText('No examples yet')).toBeInTheDocument();
  });

  it('says so when it cannot be read', async () => {
    renderApp({
      at: '/desk/quote-page',
      answers: { ...answer('me', meAs('owner')), 'GET /v1/desk/quote-showcase': refusal(500, 'error') },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the quote page.');
  });

  it('saves the reviews as typed', async () => {
    const saved = quoteShowcase({ reviews: { ...reviews, rating: 4.9 } });
    const { calls } = at(full, answer('deskQuoteReviews', saved));
    const form = await screen.findByRole('form', { name: 'Google reviews' });
    const rating = within(form).getByLabelText('Rating');
    await userEvent.clear(rating);
    await userEvent.type(rating, '4.9');
    await userEvent.click(within(form).getByRole('button', { name: 'Save reviews' }));
    expect(await screen.findByText('The reviews are saved.')).toBeInTheDocument();
    expect(posts(calls)[0]).toMatchObject({
      path: '/v1/desk/quote-showcase/reviews',
      body: { reviews: { ...reviews, rating: 4.9 } },
    });
  });

  it('refuses a rating with two decimals before asking the API', async () => {
    const { calls } = at(full);
    const form = await screen.findByRole('form', { name: 'Google reviews' });
    const rating = within(form).getByLabelText('Rating');
    await userEvent.clear(rating);
    await userEvent.type(rating, '4.85');
    await userEvent.click(within(form).getByRole('button', { name: 'Save reviews' }));
    expect(await within(form).findByRole('status')).toHaveTextContent('Check the figures');
    expect(posts(calls)).toEqual([]);
  });

  it('clears the reviews', async () => {
    const { calls } = at(full, answer('deskQuoteReviews', quoteShowcase({ gallery })));
    const form = await screen.findByRole('form', { name: 'Google reviews' });
    await userEvent.click(within(form).getByRole('button', { name: 'Clear reviews' }));
    expect(await screen.findByText(/The reviews are cleared/)).toBeInTheDocument();
    expect(posts(calls)[0]!.body).toEqual({ reviews: null });
    expect(screen.getByLabelText('Rating')).toHaveValue('');
  });

  it('uploads one example in three steps and shows the gallery it comes back with', async () => {
    const added = quoteShowcase({
      gallery: [
        { documentId: A, media: 'photo', caption: 'A retiled wall', url: 'https://files.example.invalid/a' },
      ],
    });
    const { calls } = at(quoteShowcase(), {
      ...answer('deskWorkExample', {
        documentId: A,
        uploadUrl: 'https://files.example.invalid/put',
        headers: { 'content-type': 'image/png' },
      }),
      ...answer('deskWorkExampleStored', added, { documentId: A }),
    });
    const form = await screen.findByRole('form', { name: 'Add an example' });
    await userEvent.upload(
      within(form).getByLabelText('Photo or video'),
      new File([new Uint8Array([1, 2, 3])], 'wall.png', { type: 'image/png' }),
    );
    await userEvent.type(within(form).getByLabelText('Caption'), 'A retiled wall');
    await userEvent.click(within(form).getByRole('button', { name: 'Upload example' }));
    expect(await screen.findByText('The example is added.')).toBeInTheDocument();
    expect(posts(calls).map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /v1/desk/quote-showcase/work',
      'PUT https://files.example.invalid/put',
      `POST /v1/desk/quote-showcase/work/${A}/stored`,
    ]);
    expect(posts(calls)[0]!.body).toMatchObject({ contentType: 'image/png', byteLength: 3 });
    expect(posts(calls)[2]!.body).toEqual({ caption: 'A retiled wall' });
    expect(await screen.findByLabelText('Caption 1')).toHaveValue('A retiled wall');
  });

  it('refuses a file that is not a photo or video, and a missing caption, before asking', async () => {
    const { calls } = at(quoteShowcase());
    const form = await screen.findByRole('form', { name: 'Add an example' });
    await userEvent.upload(
      within(form).getByLabelText('Photo or video'),
      new File(['x'], 'a.pdf', { type: 'application/pdf' }),
      { applyAccept: false },
    );
    await userEvent.click(within(form).getByRole('button', { name: 'Upload example' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Choose a JPEG, PNG or WebP photo');
    expect(posts(calls)).toEqual([]);
  });

  it('reorders, recaptions and removes, then saves the order once', async () => {
    const after = quoteShowcase({ gallery: [gallery[2]!, { ...gallery[0]!, caption: 'A tiled wall' }] });
    const { calls } = at(full, answer('deskWorkGallery', after));
    await screen.findByRole('list', { name: 'Examples' });
    await userEvent.click(screen.getByRole('button', { name: 'Remove 2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Move 2 up' }));
    const caption = screen.getByLabelText('Caption 2');
    await userEvent.clear(caption);
    await userEvent.type(caption, 'A tiled wall');
    await userEvent.click(screen.getByRole('button', { name: 'Save gallery' }));
    expect(await screen.findByText('The gallery is saved.')).toBeInTheDocument();
    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0]).toMatchObject({
      path: '/v1/desk/quote-showcase/gallery',
      body: {
        items: [
          { documentId: C, caption: 'A fitted tap' },
          { documentId: A, caption: 'A tiled wall' },
        ],
      },
    });
  });

  it('says why a full gallery was refused', async () => {
    const { calls } = at(quoteShowcase(), {
      'POST /v1/desk/quote-showcase/work': refusal(409, 'gallery_full'),
    });
    const form = await screen.findByRole('form', { name: 'Add an example' });
    await userEvent.upload(
      within(form).getByLabelText('Photo or video'),
      new File(['x'], 'a.png', { type: 'image/png' }),
    );
    await userEvent.type(within(form).getByLabelText('Caption'), 'A fitted tap');
    await userEvent.click(within(form).getByRole('button', { name: 'Upload example' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Remove one first.');
    expect(posts(calls)).toHaveLength(1);
  });

  it('sets the hero image through the work upload, confirmed as the hero', async () => {
    const hero = { documentId: A, url: 'https://files.example.invalid/hero' };
    const { calls } = at(quoteShowcase(), {
      ...answer('deskWorkExample', {
        documentId: A,
        uploadUrl: 'https://files.example.invalid/put',
        headers: { 'content-type': 'image/jpeg' },
      }),
      ...answer('deskHeroImage', quoteShowcase({ hero })),
    });
    expect(await screen.findByText(/No hero image: the page shows the plain dark hero/)).toBeInTheDocument();
    await userEvent.upload(
      screen.getByLabelText('Choose hero photo'),
      new File([new Uint8Array([1, 2])], 'hero.jpg', { type: 'image/jpeg' }),
    );
    expect(await screen.findByText('The hero image is saved.')).toBeInTheDocument();
    expect(posts(calls).map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /v1/desk/quote-showcase/work',
      'PUT https://files.example.invalid/put',
      'POST /v1/desk/quote-showcase/hero',
    ]);
    expect(posts(calls)[2]!.body).toEqual({ documentId: A });
    expect(screen.getByAltText('Hero image preview')).toHaveAttribute('src', hero.url);
  });

  it('refuses a video as the hero before asking, and removes the hero', async () => {
    const hero = { documentId: A, url: 'https://files.example.invalid/hero' };
    const { calls } = at(quoteShowcase({ hero }), answer('deskHeroImage', quoteShowcase()));
    await userEvent.upload(
      await screen.findByLabelText('Replace hero photo'),
      new File(['x'], 'a.mp4', { type: 'video/mp4' }),
      { applyAccept: false },
    );
    expect(await screen.findByText('Choose a JPEG, PNG or WebP photo.')).toBeInTheDocument();
    expect(posts(calls)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Remove hero image' }));
    expect(await screen.findByText('The hero image is removed.')).toBeInTheDocument();
    expect(posts(calls)[0]).toMatchObject({
      path: '/v1/desk/quote-showcase/hero',
      body: { documentId: null },
    });
    expect(screen.getByText(/No hero image/)).toBeInTheDocument();
  });

  it('uploads a team member in three steps: ask, send the photo, then name them', async () => {
    const D = '00000000-0000-4000-8000-000000000a04';
    const added = quoteShowcase({
      team: [{ documentId: D, firstName: 'Ada', role: 'Carpentry', url: 'https://files.example.invalid/d' }],
    });
    const { calls } = at(quoteShowcase(), {
      ...answer('deskTeamPhoto', {
        documentId: D,
        uploadUrl: 'https://files.example.invalid/put',
        headers: { 'content-type': 'image/jpeg' },
      }),
      ...answer('deskTeamMemberStored', added, { documentId: D }),
    });
    expect(await screen.findByText('No one on the team yet')).toBeInTheDocument();
    const form = screen.getByRole('form', { name: 'Add a team member' });
    await userEvent.upload(
      within(form).getByLabelText('Photo'),
      new File([new Uint8Array([1, 2, 3])], 'ada.jpg', { type: 'image/jpeg' }),
    );
    await userEvent.type(within(form).getByLabelText('First name'), 'Ada');
    await userEvent.type(within(form).getByLabelText('Role'), 'Carpentry');
    await userEvent.click(within(form).getByRole('button', { name: 'Add to the team' }));
    expect(await screen.findByText('Ada is added to the team.')).toBeInTheDocument();
    expect(posts(calls).map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /v1/desk/quote-showcase/team',
      'PUT https://files.example.invalid/put',
      `POST /v1/desk/quote-showcase/team/${D}/stored`,
    ]);
    expect(posts(calls)[2]!.body).toEqual({ firstName: 'Ada', role: 'Carpentry' });
  });

  it('reorders, renames and removes the team, then saves the order once', async () => {
    const team: QuoteShowcaseView['team'] = [
      { documentId: A, firstName: 'Ada', role: 'Carpentry', url: 'https://files.example.invalid/a' },
      { documentId: B, firstName: 'Bo', role: 'Plastering', url: null },
      { documentId: C, firstName: 'Cy', role: 'Runs the desk', url: 'https://files.example.invalid/c' },
    ];
    const { calls } = at(quoteShowcase({ team }), answer('deskTeam', quoteShowcase({ team: [] })));
    await screen.findByRole('list', { name: 'Team' });
    await userEvent.click(screen.getByRole('button', { name: 'Remove person 2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Move person 2 up' }));
    const role = screen.getByLabelText('Role 1');
    await userEvent.clear(role);
    await userEvent.type(role, 'Office');
    await userEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(await screen.findByText('The team is saved.')).toBeInTheDocument();
    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0]).toMatchObject({
      path: '/v1/desk/quote-showcase/team-order',
      body: {
        members: [
          { documentId: C, firstName: 'Cy', role: 'Office' },
          { documentId: A, firstName: 'Ada', role: 'Carpentry' },
        ],
      },
    });
  });

  it('refuses a full name before asking, since the card shows first names only', async () => {
    const { calls } = at(quoteShowcase());
    const form = await screen.findByRole('form', { name: 'Add a team member' });
    await userEvent.upload(
      within(form).getByLabelText('Photo'),
      new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' }),
    );
    await userEvent.type(within(form).getByLabelText('First name'), 'Ada Example');
    await userEvent.type(within(form).getByLabelText('Role'), 'Carpentry');
    await userEvent.click(within(form).getByRole('button', { name: 'Add to the team' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Give a first name only');
    expect(posts(calls)).toEqual([]);
  });

  it('saves the videos as entered, and refuses one that is not on Wistia before asking', async () => {
    const { calls } = at(quoteShowcase(), answer('deskQuoteVideos', quoteShowcase()));
    const form = await screen.findByRole('form', { name: 'Videos' });
    await userEvent.click(within(form).getByRole('button', { name: 'Add a video' }));
    await userEvent.type(within(form).getByLabelText('Wistia media id 1'), 'flr0video2');
    const aspect = within(form).getByLabelText('Width over height 1');
    await userEvent.clear(aspect);
    await userEvent.type(aspect, '1');
    await userEvent.type(within(form).getByLabelText('Video caption 1'), 'A floor brought back');
    await userEvent.type(
      within(form).getByLabelText('Poster address 1 (optional)'),
      'https://images.example.invalid/a.jpg',
    );
    await userEvent.click(within(form).getByRole('button', { name: 'Save videos' }));
    expect(await screen.findByRole('status')).toHaveTextContent('an https address on Wistia');
    expect(posts(calls)).toEqual([]);
    await userEvent.clear(within(form).getByLabelText('Poster address 1 (optional)'));
    await userEvent.click(within(form).getByRole('button', { name: 'Save videos' }));
    expect(await screen.findByText('The quote page no longer shows videos.')).toBeInTheDocument();
    expect(posts(calls)[0]).toMatchObject({
      path: '/v1/desk/quote-showcase/videos',
      body: { items: [{ wistiaId: 'flr0video2', aspect: 1, caption: 'A floor brought back' }] },
    });
  });
});
