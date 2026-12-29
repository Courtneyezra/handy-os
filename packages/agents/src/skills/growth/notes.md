# The growth skill (HAO-1300, piece 8)

Wakes once a week, after the measuring agent, on the queue job `growth.weekly`, and only while the
founder's switch `growth.drafting` is on (it is off until they switch it on).

- `read_growth` (auto): figures and job ids only. Paid jobs by landing page, campaign, page-test version
  and offer; the live and upcoming offers; the founder's last 20 verdicts with their reasons; each trade's
  room by area over four weeks through `capacityOverDays`. Never a customer's name, contact detail or words.
- `draft_page`, `draft_offer` (approve, for good): code chooses the trade and place, or the dates, and
  refuses any with no room, outside the service area or the work covered, already drafted, or turned down
  by the founder. The model only words it (`growth-drafter.ts`). The draft goes into `growth_drafts` with
  its figures, each opening its jobs, and nothing reaches a customer until the founder approves it.
- The ladder never promotes the two drafting tools (`CLOSED_AT_APPROVE`).
- Customer pages never mention AI.
