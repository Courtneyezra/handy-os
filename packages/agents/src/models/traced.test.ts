/**
 * A model call as a span of the desk's trace (./traced.ts): untraced it is the call itself, traced
 * it carries the prompt, the output, the GenAI counts and the cost.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TraceCollector, withTrace } from '@handy-os/telemetry';
import { FakeModelClient } from './clients';
import {
  tracedAgentClient,
  tracedDescribe,
  tracedModelClient,
  tracedTranscribe,
  tracedRecording,
} from './traced';

const schema = z.object({ reply: z.string() });
const call = {
  role: 'composer' as const,
  model: 'claude-sonnet-5',
  effort: 'medium' as const,
  system: 'SYSTEM',
  user: 'USER',
  schema,
};

describe('traced model calls', () => {
  it('untraced, the agent runner is handed back the very client it gave and a structured call is the call', async () => {
    const client = { messages: { create: async () => ({ content: [] }) } };
    expect(tracedAgentClient(client)).toBe(client);
    const inner = new FakeModelClient({ composer: () => ({ reply: 'Hi' }) });
    const res = await tracedModelClient(inner).structured(call);
    expect(res.output).toEqual({ reply: 'Hi' });
    expect(inner.calls).toHaveLength(1);
  });

  it('traced, a structured call is a model span with the prompt, the output, the tokens and the cost', async () => {
    const trace = new TraceCollector();
    const inner = new FakeModelClient({ composer: () => ({ reply: 'Hi' }) });
    const res = await withTrace(trace, () => tracedModelClient(inner).structured(call));
    expect(res.output).toEqual({ reply: 'Hi' });
    const [span] = trace.since();
    expect(span).toMatchObject({
      kind: 'model',
      name: 'chat claude-sonnet-5',
      input: { system: 'SYSTEM', user: 'USER' },
      output: { reply: 'Hi' },
      error: null,
    });
    expect(span!.metadata).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': 'claude-sonnet-5',
      'gen_ai.usage.input_tokens': 100,
      'gen_ai.usage.output_tokens': 50,
      'handy.role': 'composer',
      'handy.refused': false,
    });
  });

  it('a call that failed or was declined says so on its span, and the result is returned unchanged', async () => {
    const trace = new TraceCollector();
    const failing = new FakeModelClient({ composer: () => ({ error: '529 overloaded' }) });
    const declining = new FakeModelClient({ composer: () => ({ refused: true }) });
    const unusable = new FakeModelClient({ composer: () => ({ words: 'not the schema' }) });
    await withTrace(trace, async () => {
      expect((await tracedModelClient(failing).structured(call)).failure).toBe('provider');
      expect((await tracedModelClient(declining).structured(call)).refused).toBe(true);
      expect((await tracedModelClient(unusable).structured(call)).output).toBeNull();
    });
    const [failed, declined, bad] = trace.since();
    expect(failed!.error).toBe('529 overloaded');
    expect(declined!.error).toBe('the model declined the request');
    expect(bad!.error).toMatch(/does not fit the schema/);
    // What the model wrote is kept where the reading failed, so the span shows it.
    expect(bad!.output).toEqual({ raw: JSON.stringify({ words: 'not the schema' }) });
  });

  it("traced, the agent runner's calls and a photo description are model spans too", async () => {
    const trace = new TraceCollector();
    const client = {
      messages: {
        create: async (body: unknown) => ({
          content: [{ type: 'text', text: `priced ${String((body as { model?: unknown }).model)}` }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 4 },
        }),
      },
    };
    await withTrace(trace, async () => {
      const traced = tracedAgentClient(client);
      expect(traced).not.toBe(client);
      expect(
        await traced.messages.create({
          model: 'claude-sonnet-5',
          system: 'S',
          messages: [{ role: 'user', content: 'estimate' }],
        }),
      ).toMatchObject({ content: [{ type: 'text', text: 'priced claude-sonnet-5' }] });
      await tracedDescribe(
        {
          path: '/tmp/x.jpg',
          kind: 'image',
          mimeType: 'image/jpeg',
          mediaId: 'm1',
          customerContext: 'the tap',
        },
        async () => ({ ok: false, reason: 'the describer is off' }),
      );
    });
    const [agent, describe] = trace.since();
    expect(agent).toMatchObject({
      kind: 'model',
      name: 'agent claude-sonnet-5',
      metadata: {
        'gen_ai.usage.input_tokens': 10,
        'gen_ai.usage.output_tokens': 4,
        'handy.stop_reason': 'end_turn',
      },
    });
    expect(describe).toMatchObject({
      kind: 'model',
      name: 'describe image',
      error: 'the describer is off',
      input: { mediaId: 'm1' },
    });
  });
});

it('keeps transcription attributes on failed results and thrown recording errors', async () => {
  const trace = new TraceCollector();
  await withTrace(trace, async () => {
    expect(
      await tracedTranscribe(
        { bytes: Buffer.from('invented'), mime: 'audio/ogg', filename: 'note.ogg' },
        async () => ({ ok: false, reason: 'unavailable' }),
      ),
    ).toEqual({ ok: false, reason: 'unavailable' });
    expect(
      await tracedRecording(async () => ({ ok: false as const, reason: 'unavailable' }), 'nova-2'),
    ).toEqual({ ok: false, reason: 'unavailable' });
    await expect(
      tracedRecording(async () => {
        throw new Error('unavailable');
      }, 'nova-2'),
    ).rejects.toThrow('unavailable');
  });
  expect(trace.since()).toHaveLength(3);
  for (const span of trace.since()) {
    expect(span).toMatchObject({
      error: expect.stringContaining('unavailable'),
      metadata: { 'gen_ai.operation.name': 'transcribe', 'gen_ai.provider.name': 'deepgram' },
    });
  }
  for (const span of trace.since().slice(1)) {
    expect(span.metadata).toMatchObject({ 'gen_ai.request.model': 'nova-2' });
  }
});

it('retains the requested model and provider attribution when a structured call or lead round throws', async () => {
  const trace = new TraceCollector();
  const inner = {
    structured: async () => {
      throw new Error('synthetic transport failed');
    },
    step: async () => {
      throw new Error('synthetic step failed');
    },
  };
  await withTrace(trace, async () => {
    const client = tracedModelClient(inner);
    await expect(client.structured(call)).rejects.toThrow('synthetic transport failed');
    await expect(
      client.step!({
        role: 'lead',
        model: call.model,
        effort: 'medium',
        system: 'S',
        messages: [],
        tools: [],
        final: schema,
      }),
    ).rejects.toThrow('synthetic step failed');
  });
  expect(trace.since()).toHaveLength(2);
  for (const s of trace.since()) {
    expect(s.error).toContain('failed');
    expect(s.metadata).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'unknown',
      'gen_ai.request.model': call.model,
    });
  }
});
