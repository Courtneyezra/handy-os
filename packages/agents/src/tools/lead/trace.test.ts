import { expect, it } from 'vitest';
import { TraceCollector, span, withTrace } from '@handy-os/telemetry';
import { runLeadTool } from './index';
import { leadCase, toolContext } from './test-case';

it('records accepted, refused and failed executions with their inputs, receipt, ids and elapsed time', async () => {
  const trace = new TraceCollector();
  const ctx = toolContext();
  await withTrace(trace, () =>
    span('turn', 'customer turn', async () => {
      const accepted = await runLeadTool(
        'send_message',
        { text: 'Is it a mixer tap?', template: null },
        ctx.config.tools,
        ctx,
        { toolUseId: 'use-1', round: 2, origin: 'model' },
      );
      expect(accepted.refused).toBeUndefined();
      expect(ctx.state.reply).not.toBeNull();
      const refused = await runLeadTool('unmounted', {}, ctx.config.tools, ctx);
      expect(refused.refused).toBeTruthy();
      const failed = toolContext(
        leadCase({ state: 'quoted', quote: { ref: 'synthetic-quote', status: 'sent' } }),
        {
          ports: {
            knowledge: () => [],
            readQuote: async () => {
              throw new Error('synthetic reader unavailable');
            },
          },
        },
      );
      const result = await runLeadTool('read_quote', { quote_ref: null }, failed.config.tools, failed);
      expect(result.refused).toContain('synthetic reader unavailable');
    }),
  );
  const tools = trace.since().filter((s) => s.kind === 'tool');
  expect(tools).toHaveLength(3);
  expect(tools[0]).toMatchObject({
    input: { text: 'Is it a mixer tap?', template: null },
    output: { name: 'send_message' },
    metadata: { toolUseId: 'use-1', round: 2, origin: 'model', 'gen_ai.tool.name': 'send_message' },
  });
  expect(tools[1]!.error).toBeTruthy();
  expect(tools[2]!.error).toContain('synthetic reader unavailable');
  for (const tool of tools) {
    expect(tool.traceId).toMatch(/^[a-f0-9]{32}$/);
    expect(tool.parentId).toBe(trace.since()[0]!.id);
    expect(tool.metadata!.durationMs).toBeGreaterThanOrEqual(0);
  }
});
