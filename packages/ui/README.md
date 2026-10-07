# @handy-os/ui

The front end's tokens and React components. This package implements the design team's reference at
`docs/design-system/` and must follow it: when the reference and this package disagree, change this
package.

`docs/design-system/` is that package copied unchanged (its README, tokens, `index.html`, and each
component's README and preview, plus the compiled bundle kept only as reference). The components here
are written out as source. The compiled `bundle.js` is not a dependency of the app.

Two surfaces, one voice. `Screen surface="customer"` is the Handy Services brand: navy, amber, Poppins.
`Screen surface="internal"` is the handyman app, Ben's desk and the founder view: slate and amber.

## What a screen is

A screen is `Screen`, then `TopBar`, then `Body`, then cards. `layout="column"` centres one column.
`layout="wide"` flows cards into columns from 900px. Internal navigation stays a row of links in the
app shell; `TabBar` is the component for a button bar, and the shell does not use it for routes.

## Accessibility

Focus is a 3px ring: navy on a light surface, amber-400 on a dark one, including the top bar. Anything
tappable is at least `--touch-target` (44px). State is named in words as well as colour: chips, the
check item's Done / Not done, the offer clock's "24 minutes 18 seconds left" or "Paused until 8am".
The offer clock does not animate. The screen that owns it re-renders each second.

## The trust line

The reference's customer line "ID checked · insured · rated 4.9" is not part of these components and
is not hard-coded on a screen. A screen shows it only from business settings, when those settings
carry it.
