# The outreach prep skill (HAO-1113, piece 7)

The agent does outreach itself, messaging included. A person gets the call only when the prospect's
stage is ready for one (the captain's direction). It wakes on a clock every 15 minutes, and only while
the business's switch `outreach.enabled` is on (off until it is switched on).

Three kinds of prospect, one record each (the party's `outreach.*` events; the stage is read, never stored):

- **win_back**: a past customer whose last job ended 180 to 730 days ago, with nothing opened since, who is
  not a landlord and has an email. Found by code, at most 5 new a day.
- **partner**: a letting agent or property manager a person names (`POST /v1/outreach/prospects`).
- **referral**: a friend a customer asked us to contact, named by a person with the customer who asked.

Tools, all at approve (acting, with Ben reviewing afterwards; at never they stand down):

- `add_prospect`: takes up the past customers the day has room for.
- `message_prospect`: one fixed email, and one follow-up after 5 quiet days. The one gate sends it as
  marketing, so a person who stopped us or never agreed is refused and the file closes. Each message's
  approval or withholding is recorded once as `outreach.decided`.
- `hand_over_call`: a partner or a referral whose latest reply asks to be rung (not one asking for email) becomes a `held` card, reason
  `outreach_call_ready`, on the outreach seat. A past customer's reply is an ordinary enquiry the desk
  answers itself and never reaches the seat.
- `close_prospect`: closed as won (a new job), no_reply (7 days after the follow-up), stopped or
  not_contactable.

Code decides each step (`nextOutreachStep`) and the words are fixed lines (`outreachWords`): it prices
nothing, discounts nothing and promises nothing. A website or a message never says it is an AI.
