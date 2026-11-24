# The Feed job card: screenshots

Taken on 24 Nov 2026 at iPhone 15 width from the iPhone journey's fixture server (`tools/e2e`), signed
in as the picks handyman. Everything shown is invented: the jobs are `picks-fixtures.ts`'s, the photos
are the free-licence journey media and the drawn tiles.

The API on this branch does not yet send the optional fields the card reads (`summary`, a part's
`detail`, `description`, `supply`, `notIncluded` and `checkOnArrival`, a picture's `caption` and
`part`, and `picks.suggest`). For these pictures only, the browser added invented values for them to
the Feed's answer, so the card is shown as it will look with them. Nothing in the repository's code or
fixtures was changed to do that.

| File                      | What it shows                                                       |
| ------------------------- | ------------------------------------------------------------------- |
| `01-page-one.jpg`         | Page one: the job, its district, summary and parts. No tape.        |
| `02-part-resting.jpg`     | A part, the sheet resting: name, sizes, supply note, the tape.      |
| `02b-part-time-set.jpg`   | The same part in the pause after he lets go: his time and the tick. |
| `03-part-raised.jpg`      | The sheet raised: description, not included, check on arrival.      |
| `04-media-cleared.jpg`    | A tap on the picture has cleared the sheet away.                    |
| `05-confirm.jpg`          | The last slide of a job open for offers.                            |
| `06-sent.jpg`             | Sent.                                                               |
| `07-confirm-paid-job.jpg` | The last slide of a paid job: his pay, never the customer's price.  |
