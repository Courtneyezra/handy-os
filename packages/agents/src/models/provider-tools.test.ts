import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SCOPING_TOOLS } from '../tools/scoping-server';
import { QUOTING_TOOLS } from '../tools/quoting-server';
import { SHARED_READ_TOOLS } from '../tools/shared-reads';
import { providerToolDefinition, providerTools } from './provider-tools';

describe('a tool as the provider takes it', () => {
  it('is strict: a closed object with every property required, and an optional one nullable', () => {
    const tool = providerToolDefinition({
      name: 'readiness',
      description: 'Whether the file is ready to quote.',
      inputSchema: {
        type: 'object',
        properties: {
          caseFileId: { type: 'string' },
          turnId: { type: 'string' },
          nested: { type: 'object', properties: { a: { type: 'number' } } },
        },
        required: ['caseFileId'],
      },
    });
    expect(tool).toEqual({
      name: 'readiness',
      description: 'Whether the file is ready to quote.',
      strict: true,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['caseFileId', 'turnId', 'nested'],
        properties: {
          caseFileId: { type: 'string' },
          turnId: { type: ['string', 'null'] },
          nested: {
            type: ['object', 'null'],
            additionalProperties: false,
            properties: { a: { type: ['number', 'null'] } },
            required: ['a'],
          },
        },
      },
    });
    // What the grammar guarantees: an argument object the schema accepts, with every key present.
    const parser = z.fromJSONSchema(tool.input_schema as never);
    expect(parser.safeParse({ caseFileId: 'cf', turnId: null, nested: null }).success).toBe(true);
    expect(parser.safeParse({ caseFileId: 'cf', turnId: null, nested: null, extra: 1 }).success).toBe(false);
  });

  it('renders every current tool spec without throwing, each strict and closed', () => {
    const all = providerTools([...SCOPING_TOOLS, ...QUOTING_TOOLS, ...SHARED_READ_TOOLS]);
    expect(all.length).toBeGreaterThan(0);
    for (const tool of all) {
      expect(tool.strict).toBe(true);
      expect(tool.input_schema.additionalProperties).toBe(false);
      expect(tool.input_schema.required.sort()).toEqual(Object.keys(tool.input_schema.properties).sort());
    }
  });
});
