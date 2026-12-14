# Screen photos

`pnpm photos` starts the fixture host and web app of `tools/e2e` (two invented businesses, no
credentials), signs in as each fixture person, and photographs every surface's screens at 1280x800 and
390x844. Pictures land in `photos/<surface>/`, which git ignores, beside a list of the text under
4.5:1. One surface: `pnpm photos -g desk` (the names are in `surfaces.ts`). A desk or founder screen
marked `light` there is photographed in the staff look's light colours, switched on from the desk's
Settings.

It needs Playwright's Chromium (`pnpm exec playwright install chromium`, or the browser at
`PLAYWRIGHT_CHROMIUM_PATH`). On a shared computer start it through the queue for heavy runs. The
"Screen photos" workflow runs it on a pushed `inf/` branch that changes the web app, `packages/ui`,
`tools/e2e` or this command, and on request, and keeps the pictures
as its `screen-photos` artifact.

A screen that cannot be photographed (an error page, a login that may not open it, a page that never
finishes loading) fails the run. A low contrast does not: it is listed for the surface's round. The
contrast check reads computed colours; it cannot see text over a picture or gradient, which it lists
apart, or one element laid over another that is not its parent.

No fixture makes a tenant's pick-a-day link or a visit report's link, so the command answers each of
those pages' one read itself, with an invented view checked against the API's contract (`surfaces.ts`). `who-books-tested` does the same for Who books, whose fixture holds no placed customers.
No fixture leaves anything waiting for a landlord either: the `needs-you` shots give the fixture
landlord with a plan an invented week (prices to approve, a visit to pick a day for, a paper running
out) on top of their own read, checked against the same contract. A shot may name buttons
to press or folds to open before its picture, and may ask for a screen as tall as its page, so that a bar held at the
screen's foot is drawn at the page's foot and not across the words. A shot marked `firstScreen` is
only the screen the page opens on, before any scrolling. Not photographed: every other
screen reached only by tapping.

The quote page is photographed as the fixture business shows it, the price-first page, and twice more
as the original page (`quote-original`, `quote-three-lines-original`): those shots change the page's
own read in the browser to name the Express page, as the API answers once the founder makes it the
standard page, so the fixture business's setting is never touched.
