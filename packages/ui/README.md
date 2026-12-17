# @handy-os/ui

The front end's tokens and React components. This package implements the design team's reference at
`docs/design-system/` for the customer, desk and founder surfaces. The handyman surface does not
follow that reference: it wears the staff look of the root `DESIGN.md`, and its round log is
[`docs/design-system/rounds/handyman-app.md`](../../docs/design-system/rounds/handyman-app.md).
Where its screens' structure came from is in [the re-skin handoff](../../docs/handoff/handyman-reskin.md).

The customer's quote page keeps the old app's green and yellow, which the reference does not have:
`tokens.json` and `tokens.css` here add them as `quote-green` (with its light, pale and deep steps),
`quote-yellow` and `quote-yellow-deep`, each with its use and contrast, and the Express page
(`apps/web/src/quote/express`) takes every colour from the tokens.

`docs/design-system/` is that package copied unchanged (its README, tokens, `index.html`, and each
component's README and preview, plus the compiled bundle kept only as reference). The components here
are written out as source. Its `rounds/` folder is not part of that package: it holds the screen
rebuild's round logs. The compiled `bundle.js` is not a dependency of the app.

Two surfaces, one voice. `Screen surface="customer"` is the Handy Services brand: navy, amber, Poppins.
`Screen surface="internal"` is Ben's desk and the founder view: slate and amber. Ben's Today screen
and the founder's own four pages sit inside `.hs-bens-desk`, whose `--desk-*` tokens (`tokens.json`,
`desk`) are the staff look: its dark and light colours, Space Grotesk and JetBrains Mono
([ruling 288](../../docs/rulings.md)). The handyman uses `Screen surface="dark"` with `hs-handyman`,
and wears the same look, always dark: the desk's grounds and ink, ice cyan for the one main button, a
booked time and the focus ring, ember for what needs him, and the mono for times and amounts
(`handyman.css`). The dark values of the tokens are the page's own, so a staff piece drawn on a screen
that has not been rebuilt still has its colours.
Its shared primitives are `HandymanTabs`, `WorkCard`, `WorkGroup`, `RoundButton`,
`HandymanChip`, `Sheet`, `ProgressBar`, `OutlineIcon` and `OfferAccepted`, exported from this package.

## The rebuild's two looks

`src/looks.ts` names which tokens the staff look and the customer look use. `pnpm design:md` writes the
root `DESIGN.md` from it, in Stitch's open format, and `/gallery` shows both. A screen keeps the styles
above until its surface is rebuilt.

A rebuilt customer surface sets `hs-look-customer` on its frame, which turns the shared components to
the customer look: a dark navy bar, a yellow main button, green for what is chosen, control edges at
3:1 and no amber. `CustomerPage` is that frame: one dark bar with the wordmark and whatever `bar`
holds, over one centred column that starts with `lead` (a way back, the page's title). The landlord's
and tenant's pages are built on it, and their parts are in `src/landlord.css`.

## What a screen is

A reference screen is `Screen`, then `TopBar`, then `Body`, then cards. The handyman shell uses
its account header in place of `TopBar`; the full-screen offer hides that header and
the tabs, with a Back to my work control over the media. `layout="column"` centres one column.
`layout="wide"` flows cards into columns from 900px. Desk and founder navigation stays a row of
links in the app shell. The handyman shell uses
`HandymanTabs` containing router links; `TabBar` remains the reference's button bar.
`Sheet` uses a modal dialog with focus restoration and an inert background.

## Accessibility

Focus is a 3px ring: navy on a light surface, amber-400 on a dark one, including the top bar. Anything
tappable is at least `--touch-target` (44px). State is named in words as well as colour: chips, the
check item's Done / Not done, the offer clock's "24 minutes 18 seconds left" or "Paused until 8am".
The offer clock does not animate. The screen that owns it re-renders each second.

## The trust line

The reference's customer line "ID checked · insured · rated 4.9" is not part of these components and
is not hard-coded on a screen. A screen shows it only from business settings, when those settings
carry it.
