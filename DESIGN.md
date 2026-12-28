---
version: alpha
name: Handy OS
description: Two looks for one product, a staff look and a customer look.
colors:
  staff:
    dark:
      bg-0: "#05070d"
      bg-1: "#0a0e18"
      bg-2: "#0f1424"
      bg-3: "#161c30"
      line-1: "rgba(150, 180, 255, 0.2)"
      line-2: "rgba(150, 180, 255, 0.24)"
      edge: "#66738f"
      fg-1: "#e9eef8"
      fg-2: "#98a4bd"
      fg-3: "#7a86a0"
      accent: "#fbbf24"
      accent-text: "#fbbf24"
      tab: "#7fdcff"
      accent-strong: "#f59e0b"
      accent-dim: "rgba(251, 191, 36, 0.14)"
      accent-glow: "rgba(251, 191, 36, 0.35)"
      on-accent: "#05070d"
      live: "#4ade80"
      warn: "#ffa257"
      warn-dim: "rgba(255, 162, 87, 0.14)"
      danger: "#ff6b52"
      danger-dim: "rgba(255, 107, 82, 0.12)"
      idle: "#5d6884"
    light:
      bg-0: "#eef1f7"
      bg-1: "#f7f9fc"
      bg-2: "#ffffff"
      bg-3: "#e7ecf5"
      line-1: "rgba(30, 50, 90, 0.18)"
      line-2: "rgba(30, 50, 90, 0.26)"
      edge: "#76829c"
      fg-1: "#151b2b"
      fg-2: "#4d5a75"
      fg-3: "#5a6680"
      accent: "#b45309"
      accent-text: "#92400e"
      tab: "#0e8fd0"
      accent-strong: "#92400e"
      accent-dim: "rgba(180, 83, 9, 0.1)"
      accent-glow: "rgba(180, 83, 9, 0.25)"
      on-accent: "#ffffff"
      live: "#15803d"
      warn: "#9a5210"
      warn-dim: "rgba(217, 122, 31, 0.12)"
      danger: "#b03a20"
      danger-dim: "rgba(207, 74, 46, 0.1)"
      idle: "#76829c"
  customer:
    slate-900: "#0f172a"
    navy: "#1B2A4A"
    white: "#FFFFFF"
    page-customer: "#F7F8FC"
    slate-600: "#475569"
    slate-500: "#64748b"
    slate-300: "#cbd5e1"
    slate-200: "#e2e8f0"
    slate-100: "#f1f5f9"
    quote-green: "#7DB00E"
    quote-green-light: "#A3D04A"
    quote-green-pale: "#C4E57F"
    quote-green-deep: "#4D7C0F"
    quote-yellow: "#FFE500"
    quote-yellow-deep: "#F5B800"
    slot-line: "#D0D5E3"
    good: "#15803d"
    bad: "#b91c1c"
typography:
  staff:
    display:
      fontFamily: "'Space Grotesk', system-ui, sans-serif"
      fontSize: "28px"
      fontWeight: 500
      lineHeight: 1.2
    heading:
      fontFamily: "'Space Grotesk', system-ui, sans-serif"
      fontSize: "20px"
      fontWeight: 500
      lineHeight: 1.3
    title:
      fontFamily: "'Space Grotesk', system-ui, sans-serif"
      fontSize: "15px"
      fontWeight: 500
      lineHeight: 1.4
    body:
      fontFamily: "'Space Grotesk', system-ui, sans-serif"
      fontSize: "13.5px"
      fontWeight: 400
      lineHeight: 1.55
    control:
      fontFamily: "'Space Grotesk', system-ui, sans-serif"
      fontSize: "12.5px"
      fontWeight: 500
      lineHeight: 1.55
    label:
      fontFamily: "'Space Grotesk', system-ui, sans-serif"
      fontSize: "11px"
      fontWeight: 500
      lineHeight: 1.55
  customer:
    amount:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "44px"
      fontWeight: 800
      lineHeight: 1
    head-price:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "30px"
      fontWeight: 800
      lineHeight: 1
    kpi:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "26px"
      fontWeight: 800
      lineHeight: 1.1
    stepper:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "20px"
      fontWeight: 800
      lineHeight: 1.42
    big:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "18px"
      fontWeight: 700
      lineHeight: 1.2
    logo:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "15px"
      fontWeight: 800
      lineHeight: 1.42
      letterSpacing: "-0.01em"
    button:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "14px"
      fontWeight: 700
      lineHeight: 1.42
    body:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "13px"
      fontWeight: 400
      lineHeight: 1.42
    tiny:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "11px"
      fontWeight: 400
      lineHeight: 1.42
    chip:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "10.5px"
      fontWeight: 700
      lineHeight: 1.42
    eyebrow:
      fontFamily: "Poppins, system-ui, -apple-system, \"Segoe UI\", sans-serif"
      fontSize: "10px"
      fontWeight: 700
      lineHeight: 1.42
      letterSpacing: "0.13em"
rounded:
  staff:
    sm: "6px"
    md: "10px"
    lg: "16px"
  customer:
    card: "22px"
    price: "24px"
    kpi: "20px"
    inset: "14px"
    check: "6px"
    bar: "5px"
    pill: "999px"
spacing:
  screen: "14px"
  gap: "12px"
  row: "10px"
  tight: "8px"
components:
  button-primary-staff:
    backgroundColor: "{colors.staff.dark.accent}"
    textColor: "{colors.staff.dark.on-accent}"
    rounded: "{rounded.staff.md}"
    height: "44px"
  button-primary-customer:
    backgroundColor: "{colors.customer.quote-yellow}"
    textColor: "{colors.customer.navy}"
    rounded: "{rounded.customer.pill}"
    height: "44px"
---

# Handy OS design

Written by `pnpm design:md` from `packages/ui/src/tokens.json`. Do not edit by hand. Who each screen
serves and what it must never show is in `PRODUCT.md`; each surface's design rounds are logged in
`docs/design-system/rounds/`.

The two looks are what the surface-by-surface rebuild draws from. A screen keeps today's styles until
its own round moves it.

## Overview

### Staff look

For Ben, the handymen and the founder. It is the desk's Today screen: calm until something needs a
person, dense but unhurried, one card in front. Dark by default, with light on request.

### Customer look

For homeowners, landlords and tenants. Green and yellow on dark navy, as the quote page has them: a green mark for what is chosen, one yellow button that books, and white cards on a pale page. It reads as a local
business, on a phone first.

## Colors

### Staff look

Amber (`accent`) is the main pill button, booked time and the focus ring; the current tab keeps a cyan mark (`tab`). Ember (`warn`) is what needs
Ben. Red (`danger`) is a complaint or stuck work. Everything else is ground, line and ink.

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| bg-0 | #05070d | #eef1f7 | The ground. |
| bg-1 | #0a0e18 | #f7f9fc | Fields. |
| bg-2 | #0f1424 | #ffffff | Cards and menus. |
| bg-3 | #161c30 | #e7ecf5 | Hover, insets, the customer's messages. |
| line-1 | rgba(150, 180, 255, 0.2) | rgba(30, 50, 90, 0.18) | Card edges and rules: decoration, never the only edge of a control. |
| line-2 | rgba(150, 180, 255, 0.24) | rgba(30, 50, 90, 0.26) | Stronger rules: decoration. |
| edge | #66738f | #76829c | The edge of a field, a ghost button or a day cell: 3:1 on every ground. |
| fg-1 | #e9eef8 | #151b2b | Text. |
| fg-2 | #98a4bd | #4d5a75 | Second text. |
| fg-3 | #7a86a0 | #5a6680 | Dim text on the four grounds, never on a tinted one. Light is darker than Infinitary's, for 4.5:1. |
| accent | #fbbf24 | #b45309 | Amber: the main pill button, booked time, the ring. A fill or a drawing; text on it is desk-on-accent. |
| accent-text | #fbbf24 | #92400e | Amber as text: links and the Decision chip. |
| tab | #7fdcff | #0e8fd0 | The mark under the current tab, kept cyan (HAO-1241). A drawing, never text on a light ground. |
| accent-strong | #f59e0b | #92400e | The main button under the pointer. |
| accent-dim | rgba(251, 191, 36, 0.14) | rgba(180, 83, 9, 0.1) | The open row, a chip's ground, the desk's own messages. |
| accent-glow | rgba(251, 191, 36, 0.35) | rgba(180, 83, 9, 0.25) | The ring's glow. |
| on-accent | #05070d | #ffffff | Text on the accent. |
| live | #4ade80 | #15803d | The pulsing dot of a customer active lately. |
| warn | #ffa257 | #9a5210 | Ember: what needs Ben. |
| warn-dim | rgba(255, 162, 87, 0.14) | rgba(217, 122, 31, 0.12) | Ember's ground. |
| danger | #ff6b52 | #b03a20 | A complaint, or work that is stuck. |
| danger-dim | rgba(255, 107, 82, 0.12) | rgba(207, 74, 46, 0.1) | Danger's ground. |
| idle | #5d6884 | #76829c | A status dot with nothing happening. |

### Customer look

| Token | Value | Use |
| --- | --- | --- |
| slate-900 | #0f172a | Internal: top bar, the dark offer and job screens, totals card, dark button, rank badge, stepper keys, funnel bars, my messages. |
| navy | #1B2A4A | Customer: the top bar, headings, the navy and line buttons, the selected slot, the label on the hy button. White on it 14.2:1. |
| white | #FFFFFF | Cards, light pages; text on navy, slate-900, slate-800, slate-700. |
| page-customer | #F7F8FC | Customer: the page behind cards. slate-500 on it is 4.48:1, a hair under AA: put muted text on white cards. |
| slate-600 | #475569 | Text on the slate chip (6.9:1 on slate-100) and photo placeholders. |
| slate-500 | #64748b | Muted text on white (4.8:1); the left edge of a quality card; ghost border on dark screens (3.75:1). On slate-100 it is 4.3:1: avoid. |
| slate-300 | #cbd5e1 | Ghost button border, empty checkbox, timeline leg. As a control border on white it is 1.5:1, under the 3:1 AA asks: kept as drawn. |
| slate-200 | #e2e8f0 | Card borders, track of meters and dots, AI messages, the disabled stepper key. |
| slate-100 | #f1f5f9 | Quiet cards, the slate chip. |
| quote-green | #7DB00E | Customer quote page (the old app's green, kept by the Express design): the chosen day, a nearby day, ticks, the selected payment row, the price-lock dot. slate-900 on it 6.9:1. |
| quote-green-light | #A3D04A | Customer quote page: green text on the dark card and bar (a saving, a nearby day's price, the Change link). 9.9:1 on slate-900. |
| quote-green-pale | #C4E57F | Customer quote page: the smallest green labels on dark (Nearby, Your day). 12.6:1 on slate-900. |
| quote-green-deep | #4D7C0F | Customer quote page: green text on a light ground (Free on a gift tile, Change on the light bar). 5.0:1 on white. |
| quote-yellow | #FFE500 | Customer quote page: the one Book button, the welcome gift card and its toast. Navy on it 11.1:1. Never text on white. |
| quote-yellow-deep | #F5B800 | Customer quote page: the far end of the welcome gift card's gradient. |
| slot-line | #D0D5E3 | Border of an unselected date slot (1.5:1 on white, under 3:1: kept as drawn). |
| good | #15803d | Ticked checkbox, text on the green chip (4.6:1 on good-bg). |
| bad | #b91c1c | Complaint edge, text on the red chip (5.3:1), a held message's border and reason, the red button label. |

## Typography

### Staff look

Space Grotesk for words and JetBrains Mono for times, ages and amounts.

| Style | Size | Weight | Use |
| --- | --- | --- | --- |
| display | 28px | 500 | The one large figure or greeting on the stage. |
| heading | 20px | 500 | A card's title. |
| title | 15px | 500 | A section or row title. |
| body | 13.5px | 400 | Running text. |
| control | 12.5px | 500 | Buttons, tabs and menu items. |
| label | 11px | 500 | Chips, ages and secondary lines. |

### Customer look

Poppins throughout.

| Style | Size | Weight | Use |
| --- | --- | --- | --- |
| amount | 44px | 800 | The price block's figure, amber on navy. |
| head-price | 30px | 800 | The price in the quote's top bar. |
| kpi | 26px | 800 | The figure of the Kpi component. The founder's pages draw theirs on the staff scale. |
| stepper | 20px | 800 | The stepper's value; totals. |
| big | 18px | 700 | Screen and job titles. Also the on-the-day button label. |
| logo | 15px | 800 | The wordmark. |
| button | 14px | 700 | Buttons (12px when small). |
| body | 13px | 400 | Running text on every phone screen; 12.5px in messages, check items, key-values. |
| tiny | 11px | 400 | Secondary lines, usually slate-500. |
| chip | 10.5px | 700 | Chips. |
| eyebrow | 10px | 700 | Uppercase labels above titles: amber on navy, amber-400 on slate-900, amber-700 on white cards. |

## Layout

Phone first at 390px, and every screen also works at 1280px. A phone shows one column at a time
(ruling 98). Anything tappable is at least 44px. Customer pages and the handyman app centre one column
of at most 560px from 600px; the desk and founder views flow cards into columns from 900px. Space comes
from the four spacing tokens.

## Elevation & Depth

### Staff look

One card stands on the stage with `desk-shadow`; rows and panels are told apart by ground and line,
not by more shadows.

### Customer look

Flat: cards are told apart by a 1px edge on a pale page. A sheet that rises from the bottom is the one
layer above the page.

## Shapes

### Staff look

Small and square-shouldered: 6px rows and chips; 10px buttons, fields, menus; 16px cards.

### Customer look

Round: cards at 22px, buttons and chips as full pills, inset items at 14px.

## Motion

Motion answers a person's action and shows where something went; it never plays to decorate. One pass,
short, with ease-out. With `prefers-reduced-motion` every move is a cut. The one repeating mark is the
desk's live dot. Use the project's `transitions-dev` skill for the patterns.

## Voice & Content Strategy

Plain words, short sentences, one idea on a control. Labels name the outcome ("Book Thu 8 Oct · pay £61
deposit", "Accept job"). Say the consequence next to the choice. No emoji. A customer is written to as
"we", and nothing gives them a reason to know a model priced or wrote anything. The project's
`no-ai-slop` skill is the check for screen copy.

## Components

Build from the components in `packages/ui`; `/gallery` shows them in both looks on invented data. A
part a round is missing is written in plain code into `packages/ui`, not installed as a library.

- **Primary button.** One on a screen. Staff: `accent` with `on-accent` ink. Customer:
  `quote-yellow` with `navy` ink.
- **Card.** The unit of every screen: one thing, its facts, its actions.
- **Chip.** A state named in words as well as colour.

## Do's and Don'ts

- Do keep text at 4.5:1 or more and the edge of a control at 3:1 or more.
- Do name a state in words; colour alone says nothing.
- Do use invented people in every picture, and label a sample number as sample.
- Don't show a handyman what the customer pays, or a tenant any price.
- Don't show a customer a card or a label that says AI priced or wrote anything.
- Don't add a second primary button, a decorative animation or an icon set.
