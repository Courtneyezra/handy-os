/**
 * The Quoting lane's server. One read: the jobs the conversation's own job list names. The
 * specialist calls it so the run records the check. Drafting a quote is not a tool: these servers
 * are read-only, and the price is written only by the quoting package's price writer, through the
 * drafter the desk is handed.
 */
import type { CaseFile } from '@handy-os/desk';
import { jobsNamed } from '../job-coverage';
import type { ToolSpec } from './servers';

export interface QuotingContext {
  /** The case file by id, as a frozen copy; null when this server may not see it. */
  file: (caseFileId: string) => Promise<CaseFile | null> | CaseFile | null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export const QUOTING_TOOLS: readonly ToolSpec<QuotingContext>[] = [
  {
    name: 'named_jobs',
    description:
      'The jobs the conversation has named, from its job_type facts, oldest first, each once, less any the customer said was not their job. A phrase that names no particular work is not a job.',
    inputSchema: { type: 'object', properties: { caseFileId: { type: 'string' } }, required: ['caseFileId'] },
    readOnly: true,
    run: async (input, ctx) => {
      const file = await ctx.file(str(input.caseFileId));
      if (!file) return { error: 'no such case file' };
      return { jobs: jobsNamed(file), source: { caseFileId: file.id } };
    },
  },
];
