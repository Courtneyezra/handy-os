/**
 * The landlord's small changes. No tool here changes anything: each asks, in a line code writes, and
 * the change is made at intake when their next message is a plain yes
 * (@handy-os/orchestration `makeLandlordYes`).
 */
import {
  HOME_PAPER_KINDS,
  HOME_PLACE_KINDS,
  type HomePaperKind,
  type HomePlaceKind,
} from '@handy-os/contracts';
import type { LandlordChange } from '@handy-os/desk';
import { z } from 'zod';
import type { LeadToolContext, LeadToolDef, ToolRun } from './types';

const ok = (result: unknown): ToolRun => ({ ok: true, result });
const refuse = (refused: string): ToolRun => ({ ok: false, refused });

const NOT_HERE = 'only a landlord writing from their own number or address can change their record';

const notAHome = (ctx: LeadToolContext, propertyId: string): string | null => {
  const homes = ctx.leadCase.landlord?.homes;
  if (!homes || !ctx.ports.landlordChanges) return NOT_HERE;
  return homes.some((h) => h.propertyId === propertyId)
    ? null
    : 'property_id is the id of one of their homes';
};

async function ask(ctx: LeadToolContext, change: LandlordChange): Promise<ToolRun> {
  const wrong = notAHome(ctx, change.propertyId);
  if (wrong) return refuse(wrong);
  if (ctx.effects.some((e) => e.kind === 'landlord_ask'))
    return refuse('one change is asked about at a time: ask the next once they have answered this one');
  const drafted = await ctx.ports.landlordChanges!.draft(change);
  if ('refused' in drafted)
    return refuse(`this cannot be done here: ${drafted.refused}. Say so plainly, and what they can do`);
  ctx.effects.push({ kind: 'landlord_ask', change, line: drafted.line });
  return ok({
    changed: 'nothing yet',
    say: drafted.line,
    note: 'make that line your whole reply, word for word: it already says the day and what their yes does, so add no sentence about either. The change is made only if their next message says yes',
  });
}

const visitDays: LeadToolDef<{ property_id: string }> = {
  name: 'visit_days',
  description:
    "The free half days for a landlord's home visit, from the diary their page reads. The only source of a day you may offer them for it.",
  input: z.strictObject({ property_id: z.string() }),
  async run(args, ctx) {
    const wrong = notAHome(ctx, args.property_id);
    if (wrong) return refuse(wrong);
    const found = await ctx.ports.landlordChanges!.visitDays(args.property_id);
    if ('refused' in found) return refuse(`no day can be offered: ${found.refused}`);
    ctx.state.slots.push(...found.days.map((d) => ({ date: d.day, reason: null })));
    return ok({ days: found.days.map((d) => ({ day: d.day, half: d.slot, say_as: d.say })) });
  },
};

const askVisitDay: LeadToolDef<{ property_id: string; day: string; half: 'am' | 'pm' }> = {
  name: 'ask_visit_day',
  description:
    "Ask a landlord to confirm the half day they picked for a home's visit, one visit_days gave; day is YYYY-MM-DD.",
  input: z.strictObject({ property_id: z.string(), day: z.string(), half: z.enum(['am', 'pm']) }),
  precondition: 'contact_identity',
  run: (args, ctx) =>
    ask(ctx, { kind: 'visit_day', propertyId: args.property_id, day: args.day, slot: args.half }),
};

const askNextVisit: LeadToolDef<{ property_id: string; what: string }> = {
  name: 'ask_next_visit',
  description:
    "Ask a landlord to confirm one thing to be checked on a home's next visit; what is a few words of their own. It is not for a repair that needs doing.",
  input: z.strictObject({ property_id: z.string(), what: z.string() }),
  precondition: 'contact_identity',
  run: (args, ctx) =>
    ask(ctx, {
      kind: 'next_visit',
      propertyId: args.property_id,
      title: args.what.replace(/\s+/g, ' ').trim(),
    }),
};

const askHomePlace: LeadToolDef<{ property_id: string; thing: HomePlaceKind; where: string }> = {
  name: 'ask_home_place',
  description: 'Ask a landlord to confirm where something is in a home, as they said it, for the home file.',
  input: z.strictObject({ property_id: z.string(), thing: z.enum(HOME_PLACE_KINDS), where: z.string() }),
  precondition: 'contact_identity',
  run: (args, ctx) =>
    ask(ctx, { kind: 'home_place', propertyId: args.property_id, place: args.thing, where: args.where }),
};

const askHomeItem: LeadToolDef<{
  property_id: string;
  item: string;
  make: string;
  model: string;
  year: number;
}> = {
  name: 'ask_home_item',
  description:
    "Ask a landlord to confirm an item for a home's list, such as the boiler: its make, model and year as they gave them, an empty string or 0 for any they did not.",
  input: z.strictObject({
    property_id: z.string(),
    item: z.string(),
    make: z.string(),
    model: z.string(),
    year: z.number().int(),
  }),
  precondition: 'contact_identity',
  run: (args, ctx) =>
    ask(ctx, {
      kind: 'home_item',
      propertyId: args.property_id,
      item: args.item,
      make: args.make,
      model: args.model,
      year: args.year || null,
    }),
};

const NO_FILE = 'they have sent no photo or PDF in this conversation lately';

const readPaper: LeadToolDef<{ back: number }> = {
  name: 'read_paper',
  description:
    'Read what is printed on a paper a landlord sent as a photo or PDF. back is 0 for the newest file, 1 for the one before it.',
  input: z.strictObject({ back: z.number().int().nonnegative() }),
  precondition: 'contact_identity',
  async run(args, ctx) {
    const ports = ctx.leadCase.landlord ? ctx.ports.landlordChanges : undefined;
    if (!ports) return refuse(NOT_HERE);
    const source = await ports.paper(args.back);
    if (!source) return refuse(NO_FILE);
    const read = await ports.readPaper(source);
    if ('refused' in read)
      return refuse(
        `it could not be read: ${read.refused}. Ask for a clearer copy, or say they can add it on their page`,
      );
    return ok({
      printed: read.reading,
      note: 'ask_file_paper only with what is printed; where the kind or the run-out date is not shown, ask them',
    });
  },
};

const askFilePaper: LeadToolDef<{
  back: number;
  property_id: string;
  kind: HomePaperKind;
  runs_out: string;
  issued: string;
  reference: string;
}> = {
  name: 'ask_file_paper',
  description:
    "Ask a landlord to confirm filing a safety paper they sent, for a home on their plan. back as for read_paper; runs_out is YYYY-MM-DD; issued is a gas safety record's date, otherwise an empty string; reference is an energy certificate's or licence's number, otherwise an empty string.",
  input: z.strictObject({
    back: z.number().int().nonnegative(),
    property_id: z.string(),
    kind: z.enum(HOME_PAPER_KINDS),
    runs_out: z.string(),
    issued: z.string(),
    reference: z.string(),
  }),
  precondition: 'contact_identity',
  async run(args, ctx) {
    const wrong = notAHome(ctx, args.property_id);
    if (wrong) return refuse(wrong);
    const source = await ctx.ports.landlordChanges!.paper(args.back);
    if (!source) return refuse(NO_FILE);
    return ask(ctx, {
      kind: 'paper',
      propertyId: args.property_id,
      source,
      paper: {
        kind: args.kind,
        dueOn: args.runs_out,
        ...(args.issued && args.kind === 'gas_safety' ? { issuedOn: args.issued } : {}),
        ...(args.reference && (args.kind === 'energy' || args.kind === 'licence')
          ? { reference: args.reference }
          : {}),
      },
    });
  },
};

export const LANDLORD_CHANGE_TOOLS = {
  visit_days: visitDays,
  ask_visit_day: askVisitDay,
  ask_next_visit: askNextVisit,
  ask_home_place: askHomePlace,
  ask_home_item: askHomeItem,
  read_paper: readPaper,
  ask_file_paper: askFilePaper,
};
