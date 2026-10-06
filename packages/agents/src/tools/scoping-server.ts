/**
 * The Scoping lane's server (answer 178). It serves the Scoping specialist's tools from
 * desk/scoping-tools.ts over a frozen copy of the case file, so each call returns what it found,
 * with its source, and the specialist records it on the file. describe_media returns the
 * descriptions it read; the desk persists them on the turn (scoping-tools.ts `persistDescriptions`).
 */
import { type CaseFile, type Turn } from '@handy-os/desk';
import {
  confirmLocation,
  nextQuestion,
  readTurnMedia,
  readiness,
  regulated,
  type DescribeDeps,
} from '../scoping-tools';
import type { ToolSpec } from './servers';

export interface ScopingContext {
  /** The case file by id, as a frozen copy; null when this server may not see it. */
  file: (caseFileId: string) => Promise<CaseFile | null> | CaseFile | null;
  /** The turn the pass is answering, as a frozen copy: a burst's folded turn, which is not on the file as it stands. */
  turn?: Turn;
  describe?: DescribeDeps['describe'];
  now?: () => Date;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

async function fileTurn(
  ctx: ScopingContext,
  input: Record<string, unknown>,
): Promise<{ file: CaseFile; turn: Turn } | { error: string }> {
  const file = await ctx.file(str(input.caseFileId));
  if (!file) return { error: 'no such case file' };
  const id = str(input.turnId);
  const turn = ctx.turn?.id === id ? ctx.turn : file.turns.find((t) => t.id === id);
  if (!turn) return { error: 'no such turn on the case file' };
  return { file, turn };
}

const FILE = { caseFileId: { type: 'string' } };
const FILE_TURN = { caseFileId: { type: 'string' }, turnId: { type: 'string' } };

export const SCOPING_TOOLS: readonly ToolSpec<ScopingContext>[] = [
  {
    name: 'describe_media',
    description:
      'Describe every photo or video on one turn, once. Returns the descriptions with the media they came from; media already described is returned as it stands, and media not yet fetched is refused.',
    inputSchema: { type: 'object', properties: FILE_TURN, required: ['caseFileId', 'turnId'] },
    readOnly: true,
    run: async (input, ctx) => {
      const ft = await fileTurn(ctx, input);
      if ('error' in ft) return ft;
      const read = await readTurnMedia(ft.turn, { describe: ctx.describe, now: ctx.now });
      return { ...read, source: { caseFileId: ft.file.id, turnId: ft.turn.id } };
    },
  },
  {
    name: 'confirm_location',
    description:
      'Read a postcode, an outward code or a named area from free text, with a confidence. Ambiguous text returns nothing.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    readOnly: true,
    run: (input) => ({ ...confirmLocation(str(input.text)), source: { text: str(input.text) } }),
  },
  {
    name: 'readiness',
    description: 'Whether the case file has the job type and the location, and which is missing.',
    inputSchema: { type: 'object', properties: FILE, required: ['caseFileId'] },
    readOnly: true,
    run: async (input, ctx) => {
      const file = await ctx.file(str(input.caseFileId));
      if (!file) return { error: 'no such case file' };
      return { ...readiness(file), source: { caseFileId: file.id } };
    },
  },
  {
    name: 'next_question',
    description:
      'The one subject to ask next on the case file, in the fixed order job, postcode, access, photos, given what is still unknown about the job; null when nothing is left to ask.',
    inputSchema: {
      type: 'object',
      properties: { ...FILE, jobUnknowns: { type: 'array', items: { type: 'string' } } },
      required: ['caseFileId'],
    },
    readOnly: true,
    run: async (input, ctx) => {
      const file = await ctx.file(str(input.caseFileId));
      if (!file) return { error: 'no such case file' };
      const unknowns = Array.isArray(input.jobUnknowns)
        ? input.jobUnknowns.filter((u): u is string => typeof u === 'string')
        : [];
      return { next: nextQuestion(file, [...unknowns]), source: { caseFileId: file.id } };
    },
  },
  {
    name: 'regulated',
    description: 'Whether one turn names regulated work (gas or asbestos), and the words that matched.',
    inputSchema: { type: 'object', properties: FILE_TURN, required: ['caseFileId', 'turnId'] },
    readOnly: true,
    run: async (input, ctx) => {
      const ft = await fileTurn(ctx, input);
      if ('error' in ft) return ft;
      return { ...regulated(ft.turn), source: { caseFileId: ft.file.id, turnId: ft.turn.id } };
    },
  },
];
