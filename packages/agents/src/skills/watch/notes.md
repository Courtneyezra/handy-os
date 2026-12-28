# Watch skill

Wakes on the clock and on a job that stopped moving. Takes the `held` card kind off Ben's pile for the
reasons below, and nothing else. Its tools start at approve: each action is recorded as a decision
with its reason for Ben to review, and the founder promotes a tool once its reviewed decisions hold.

## close_quiet_chat (rule A11)

A conversation whose job's price has been with the customer for 30 days with no acceptance is closed as a stale quote.
It skips a job a person is on: an open card on the job, a checkout under way, or a quote the customer
has taken up. A later enquiry from the customer starts a new conversation, which carries the closed
one's quote as context.

## clear_moot_hold

Clears an open held card the rules raised on a job's own record when the work it asks about is over:
the conversation was closed by A11, or the job ended. Reasons: `no_bookable_dates`, `address_missing`,
`address_outside_quote`. Every other held card has a message to answer or an item to release, and stays
on Ben's pile.

## Never

Sends nothing to a customer, prices nothing, refunds nothing and moves no money.
