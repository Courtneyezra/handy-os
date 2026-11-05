# Screen

The surface every phone screen sits on: `customer` (page-customer, Handy Services brand), `internal` (slate-50) or `dark` (slate-900, the offer and the on-the-day job).

- Wrap a screen in `Screen`, put `TopBar` first, then `Body` (padding `space-screen`, gap `space-gap`) holding cards, then `TabBar` if the screen has tabs.
- Keep the split from the prototype: the offer and the job in progress are `dark`; the job sheet, messages, Ben's queue and the founder view are `internal`. Quote check has its own immersive treatment; see [the web app guide](../../../../apps/web/README.md).
- `layout`: `column` (default; customer and handyman) centres the content at `column-max` from 600px; `wide` (Ben's desk, founder) flows cards into columns from 900px, capped at `frame-laptop`, with the tabs under the top bar.
- It is a size container (`container: hs`), so it responds to its own width. Give it the full width of the window or panel; do not wrap it in a fixed-width box.
- `Body` is exported beside it (`HandyOS.Body`).
