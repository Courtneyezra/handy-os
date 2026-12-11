# Product

<!-- impeccable:product-schema 1 -->

The brief a design round starts from: who each screen serves, what it is for and what it must never
show. `STRATEGY.md` (Vision) and `docs/rulings.md` are the authority; `docs/personas.md` describes the
people. Change them first, then this file. The looks are in `DESIGN.md`.

## Platform

web

## Users

| Surface                   | Routes                                                                            | Person                              | Look     | What the screen is for                                                 | Never shows                                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------- | ----------------------------------- | -------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Desk                      | `/desk`, `/desk/*`                                                                | Ben, who runs operations            | staff    | Decide what only a manager can, ranked, with the context on one screen | A job that is going fine and needs no decision                                                                    |
| Handyman app              | `/feed`, `/work`, `/messages`, `/day`, `/days`, `/me`, `/statements`, `/jobs/:id` | The handyman                        | staff    | Take work, know what to bring, do the job, see his own pay             | What the customer pays; a price for him to type; an address before the job is his; the customer's personal number |
| Quote page                | `/quote/:token`                                                                   | The homeowner, or a landlord paying | customer | One fixed price, what it covers, a day, and paying                     | That AI priced or wrote anything; a handyman's pay or personal number; work the price does not cover as if it did |
| Landlord and tenant pages | `/my-homes`, `/pick-a-day/:token`, visit reports                                  | The landlord, and their tenant      | customer | Approve and pay, follow repairs, keep each home's record               | To a tenant, any price or payment                                                                                 |
| Founder pages             | `/founder`, `/founder/*`                                                          | The founder                         | staff    | Policy: previewed settings, and numbers that open the jobs behind them | A day-to-day queue to work                                                                                        |

The public website is not part of the screen rebuild.

## Product Purpose

A home gets fixed at a fixed price, by a named handyman, on a day that suits, without anyone chasing
anyone. Handy OS owns the job, from first message to final payment. It is judged by the share of paid
jobs that reached paid with nobody touching them.

## Positioning

Handy sells the job: its name is on the quote, the booking and the invoice, the handyman is named as
the person coming, and Handy guarantees the work.

## Operating Context

Customers, landlords and handymen are mostly on a phone. Ben and the founder use a computer and a phone.
Enquiries arrive on WhatsApp, by phone, by email and from the web form.

## Capabilities and Constraints

- A price comes only from the price card. A handyman never types one.
- A phone shows one column at a time (ruling 98).
- Handy does no gas work. It serves Nottingham first.
- Screen words never say a price, date or fact the record cannot back.

## Brand Commitments

- Names: Handy Services to customers, Handy OS for the system.
- Voice: a friendly local handyman, writing as "we".
- Staff screens move to the desk's look (ruling 288); customer screens share one customer look. This
  replaces ruling 95's slate and amber as each surface is rebuilt, not before.

## Evidence on Hand

Only invented people and jobs: the test fixtures (`tools/e2e`), with Ofcom drama phone numbers and
`.invalid` email addresses. Never a real customer's name, photo or message. A sample number in a design
direction is labelled as sample, and no rating, review or job count is made up.

## Product Principles

- People see only what needs them.
- A feature that works only if someone watches it is not finished.
- One thing to decide at a time, with its consequence beside it.
- Contact stays on the job.

## Accessibility & Inclusion

WCAG 2.2 AA: text at 4.5:1 or more, control edges at 3:1 or more, targets of 44px or more, and a state
named in words as well as colour.
