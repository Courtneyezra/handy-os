# Scoped jobs the handyman will meet: a design test for the offer and quote flow

Founder's ask, 8 Oct 2026: think through scoped conversations of every type, with different
combinations of jobs and different ease of quoting, to find what the handyman flow has missed. Every
person here is invented; no line comes from a real thread. Outward postcodes only.

Each scenario: what the customer said (in short), the lines the desk scoped, how hard it is to quote,
what the handyman runs into, and whether the flow as prototyped (`/__variants?v=c`, then
`/__variants?s=quote&v=b&lean=1`) handles it. **Covered** = works today; **Partly** = a piece is
missing; **Gap** = the flow has nothing for it.

The axes the set covers: kind of work (repair, install, assembly, volume, diagnosis, mixed trades),
number of lines (1, 2 to 3, a long list), evidence (good photos, a video, none, misleading), who
supplies the item, how certain the fix is, size (under an hour to several days), who the customer is
(homeowner, landlord and tenant, agent, older person, small business), access, hazards, urgency,
and lines that depend on each other.

## The scenarios

### 1. One clear repair, good photos (easy)

"Kitchen tap drips from the spout, single lever, photos attached." One line: replace the cartridge,
about an hour, cartridge in materials. He checks the photo against "standard 35mm cartridge" and
taps Looks right. **Covered.** This is the happy path the prototype is built around.

### 2. Repair where the fix is a guess (medium)

"Tap drips from the base." Could be O-rings, the cartridge or a corroded body. One line, AI's likely
fix the cartridge. He knows from the photo that it is an old compression tap. **Partly:** Wrong fix
is buried under Not sure; the fix choice as chips on the page is designed but not built; a fallback
("if the body is corroded, replace the tap, about 1½ hours more") does not exist.

### 3. Install, customer has the item (easy to medium)

"Can you fit our new 55-inch TV on the wall above the fireplace, bracket is here." One line. His
questions: what bracket, what wall (chimney breast brick or plasterboard), hide the cables or not,
any socket needed. **Partly:** no install slot (item, who supplies, wall); "hide the cables in the
wall" may be a second line or electrical work out of scope; no "is the item on site?" check, so a
wasted trip is possible.

### 4. Install, he supplies the item (medium)

"Fit an outside tap, we don't have one." One line, plus the kit. **Partly:** the materials sheet lets
him change the kit, but he cannot say "I have one in the van"; it needs a hole through the wall
(cavity, brick, any cables), and a non-return valve by regulation. The assumption list must carry
"Isolation point reachable under the sink" and "No cables where the hole goes".

### 5. Flat-pack assembly (easy, if the product is known)

"Two IKEA wardrobes and a chest of drawers, still boxed, here's the link." Three lines or one. Time
comes from the product. **Partly:** no product slot (model read from the link); "fix to the wall"
(anti-tip) is a separate step he would add; disposal of the cardboard is not anywhere.

### 6. Volume work (medium)

"Regrout the bathroom, it's going black." One line, size unknown. **Gap:** no measurement slot
(square metres, or "walls up to shoulder height in a small bathroom"); time depends on it; mould
behind tiles is a fallback; a photo of the whole room matters more than close-ups.

### 7. The odd-jobs list (medium, long)

"While you're here: two pictures, a curtain pole, the bathroom door sticks, the bath sealant, a
wobbly banister, a dripping overflow, the loft hatch won't shut." Seven lines, each 15 to 45 minutes.
**Gap:** swiping seven pages one by one is slow; he wants the list, ticks the obvious ones in one go,
and opens only the two he is unsure of. The offer card's summary shows two rows and "+5 more". The
pay is the sum, which is right, but a small line under a minimum ("hang one picture") never stands
alone.

### 8. Mixed job with a line that needs a certificate (medium)

"Fit a new light in the hall, patch the ceiling where the old one was, and paint the ceiling." The
light needs a qualified electrician (notifiable work depends; treat as out of scope for him). **Gap:**
the desk must split the offer: the patch and paint go to him, the light goes elsewhere or is
declined. The handyman should never see the light line, and the quote must say "Not included: the
new light (needs an electrician)". Today Not included is free text from the AI.

### 9. Lines that depend on each other, with drying time (hard)

"Patch the hole in the hallway wall and repaint the whole hallway." Patch, fill, dry overnight, sand,
two coats. **Gap:** this is two visits, not one, and not "1½ days" in a row. The day framing and the
booking assume one continuous stretch. Lines need an order and a gap ("dries overnight").

### 10. Unknown until opened (hard)

"Damp patch on the ceiling under the bathroom." Could be the bath seal, a waste pipe, a radiator
valve, or a leak inside the floor. **Gap:** no honest price before lifting a panel. The right line is
a paid **inspect and fix if small** visit (fixed time, with fallbacks for the likely causes), not a
guess. The visit route (link to book a look) is roadmap and unpaid.

### 11. No photos at all (should never reach him)

"Need a handyman for a few bits, can you call me?" **Covered by principle, untested in the flow:**
the desk settles vague requests before the offer. If one slips through, the offer has no media and
the quote has nothing to judge. The offer should not be sent; a test should prove it is not.

### 12. Misleading photos (medium)

"Shelf fell off, can you put it back up?" The photo shows the shelf, not the wall. The wall is lath
and plaster. **Partly:** the assumption "Plasterboard or brick wall" would be amber "No photo of
this" in the assumptions-with-photos design (not built); he taps it to ask for a photo of the wall.

### 13. Landlord pays, tenant lives there (medium)

"I'm the landlord, my tenant says the boiler cupboard door has come off. Tenant is called Priya, she
is in most days." **Gap:** the top bar says "Alex · NG5"; who does message go to? Questions about
the job go to the tenant (she can see it), price and approval go to the landlord. Two contacts,
two roles; access arranged with the tenant; the landlord may want the quote before any visit.
`landlord-several-properties` journey exists for the desk side.

### 14. Letting agent, several properties (medium)

"Three flats need small works before new tenants, list attached for each." **Gap:** one enquiry,
three addresses, three jobs. Is it one offer or three? Can one handyman take all three in a day?
The offer and quote are one address today.

### 15. Older customer who wants a call, not WhatsApp (easy work, hard contact)

"Phoned in: the back gate latch is broken and a door handle is loose." Scoped from a call, no
photos. **Partly:** the call bridge exists; the not-sure message route assumes WhatsApp; a visit is
the honest route. The quote link may need sending by SMS or explained on the phone.

### 16. Emergency (no time for the quote check)

"Water coming through the ceiling NOW." **Gap in this flow, covered by the emergency journey:** the
offer is an urgent attend at a fixed call-out; the quote check happens after he has stopped the
water, on site. The flow needs an emergency offer card (no "about £63", a fixed attend rate) and a
quote check that can be done standing in the kitchen afterwards.

### 17. Two people needed (medium)

"Move a wardrobe upstairs and assemble it", or "fit a 3m worktop". **Gap:** one handyman cannot lift
it alone. Matching offers one person; the line needs "needs two people" and either a second
handyman or the customer's help as an assumption.

### 18. Specialist kit needed (medium)

"Tile the splashback behind the hob, tiles bought." Needs a wet tile cutter. **Partly:** his picks at
sign-up say what he likes doing, not what kit he has; matching may offer it to someone without the
cutter. The line should carry "Kit: wet tile cutter".

### 19. Height and access (medium)

"Clear the gutters at the front, it's a three-storey house." **Gap:** ladder height, scaffold tower
or a no. A stop assumption: "Reachable from a ladder from the ground". Insurance limits on height may
apply.

### 20. Possible hazard (hard stop)

"Scrape off the Artex ceiling in the lounge and skim it, house built in the 70s." **Gap:** Artex from
before 2000 may contain asbestos; this must be tested before anyone touches it. The desk should catch
it before the offer; if it reaches him, he needs a one-tap "Hazard: stop" that pulls the offer and
tells Ben, never Not sure.

### 21. Returning customer, callback on our own work (easy work, money question)

"The tap you fitted in June is dripping again." **Gap:** is this a free callback under our
guarantee, paid to him or not? The offer should say "Callback: our work from June" with the
original job's photos and lines.

### 22. Customer has a budget (easy work, pressure)

"I've only got about £100 for this." **Covered by rule:** he never sees the customer's price; the
desk handles the budget. But if the budget forces a smaller scope, the offer should already show the
smaller scope, with what was dropped in Not included.

### 23. Job grows while he checks (medium)

He sees in the video that the wall hole has a wet edge: water behind it. **Partly:** Not sure,
Wrong fix; a fallback ("if the board is wet, find and fix the leak first") is the better answer and
does not exist yet.

### 24. Disposal (easy, often forgotten)

"Take the old shed down and get rid of it." **Gap:** waste removal is its own cost (tip fees, a
licence to carry waste) and time (a tip run). Neither a material nor a line today.

### 25. Multi-day, mixed (hard)

"Strip and refit a small bathroom: tiles, bath panel, sealant, new basin, towel rail." Several days,
several lines, plumbing and tiling, drying times, materials ordered ahead with lead times.
**Partly:** multi-day framing exists ("2 days"); ordering, lead times, stages and pay by stage are
in the money decision note, still open.

## What the flow is missing, grouped

From the scenarios above, in the order to settle them:

1. **One decision slot per kind of job** (2, 3, 4, 5, 6): repair = the fix; install = the item, who
   supplies, the wall; assembly = the product; volume = the measurement. Set per task type in the
   task-type registry (`packages/compliance`, empty today).
2. **Assumptions tied to photos**, amber when nothing shows it (2, 3, 12, 19, 23).
3. **Fallbacks agreed up front**, on the customer's quote (2, 6, 10, 19, 23), and **inspect and fix
   if small** as a paid line for unknowns (10).
4. **A long list mode** (7): the lines as one list, tick many at once, open only the unsure ones.
5. **Stop conditions, not Not sure** (8, 19, 20): out of scope, hazard, height. One tap pulls the line
   or the offer and tells Ben.
6. **Visits, order and gaps** (9, 25): a job can be two visits with a gap; lines have an order.
7. **Two contacts and two roles** (13, 14): the payer and the person at the property; the top bar's
   contact follows who the question is for.
8. **Kit and people** (17, 18): "needs two people", "kit: tile cutter", used in matching.
9. **Item on site** (3, 5): a customer-supplied item is confirmed there before the day.
10. **Waste** (24): disposal as a cost and a time.
11. **Special offers**: emergency attend (16), callback on our work (21), several addresses (14).
12. **The desk's screen before the offer** (8, 11, 20, 22): out of scope lines split off, no-media
    offers never sent, hazards caught, budget scope set. These are desk and eval work, not his.

Next step: turn the strongest ones into evals journeys (the format in `packages/evals/journeys/`)
once the founder picks which matter for V1, so each is proved, not just designed.

## Most of this is the scoping agent's job, not his (founder, 8 Oct 2026)

The quality of the offer is set by the scoping before it. Of the 25, most are things the desk should
establish before any handyman sees the job; a few only a tradesman can judge.

- **Scoping should settle** (3, 5, 6, 8, 11, 12, 13, 14, 17, 18, 19, 20, 22, 24): the item and the
  wall, the product link, the size, out-of-scope lines split off, no offer without media, the photo
  that actually shows the risk, who pays and who is there, two people or special kit, height,
  hazards, budget scope, disposal.
- **Only he can judge** (2, 9, 10, 23, 25): which fix the photos really show, the order and drying
  of the work, what cannot be known until it is opened, what he spots in the video, a multi-day
  plan.

One source drives both: the **task-type registry** (`packages/compliance`, empty today). For each
kind of job it names what scoping must establish before the offer (for a TV bracket: the TV size,
the bracket, a photo of the wall, where the socket is), the one question the handyman judges (the
item and the wall), its assumptions and its likely fallbacks. Scoping asks only for what the
registry says is missing, once, with the photo that matters (ruling: ask once, do not insist); the
offer is not sent until it is established or recorded as unknown; his page shows what was
established, so he checks evidence rather than reading a thread.

His corrections are the scoping score: per task type, how often he taps Looks right unchanged, and
why he did not (wrong fix, a missing photo, a time change). Low scores point at the task type whose
scoping questions need fixing. The 25 scenarios become scoping journeys first, handyman journeys
second.

## Scoping cannot know everything, so the quote carries the uncertainty (founder, 8 Oct 2026)

A customer knows what they see, not what is behind the wall, and every question costs them effort.
The aim is not certainty before the offer; it is **enough to price the likely case, with agreed rules
for the rest**. For each thing a task type needs, the registry says which of three it is:

1. **Ask**, only when it changes the price a lot and is easy for them: a photo of something they can
   see ("the wall where the TV goes", "under the sink"), a product link, a yes or no. At most one
   or two asks per enquiry, chosen by how much they move the price. Never a question a layperson
   cannot answer ("is it plasterboard?").
2. **Infer**, from what is already there: the photos, the house's age and type, what is usual for
   this kind of job, and later what our finished jobs showed. Shown to him as an assumption.
3. **Assume and cover**: price the likely case, write the assumption on the quote, and attach a
   fallback the customer agrees to up front ("if there is no stud, heavy-duty fixings, about ½ hour
   more"). Nobody is surprised and he has no reason to pad.

Then **confirm on arrival**: in his first minutes on site he ticks the assumptions or taps the
fallback that applies, and the customer approves it in one tap on their phone. Unknown-until-opened
jobs sell as **inspect and fix if small**. Each finished job feeds back what was true, so the infer
tier grows and the ask tier shrinks over time.
