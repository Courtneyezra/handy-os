import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeModelClient, FaultModelClient, RecordingGate, StubDoor } from '@handy-os/agents/testing';
import {
  createFakeEmailProvider,
  createFakeMessagingProvider,
  createFakeTranscriber,
  createFakeVoiceProvider,
} from '@handy-os/comms/testing';
import { MemoryCaseFileStore, MemoryQuoteContext } from '@handy-os/desk';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider } from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { memoryObjectStore } from '@handy-os/orchestration';
import { createFakeNotifier } from '@handy-os/orchestration/testing';
import { createFakeModel, createFakeRunner, createFixtureSkuLookup } from '@handy-os/quoting/testing';

afterEach(() => vi.unstubAllEnvs());

const tools: Array<[string, () => unknown]> = [
  ['stub auth', () => createStubAuthProvider({})],
  ['fake payment', () => createFakePaymentProvider()],
  ['fake document store', () => createFakeDocumentStore()],
  ['memory object store', () => memoryObjectStore()],
  ['fake messaging', () => createFakeMessagingProvider()],
  ['fake email', () => createFakeEmailProvider()],
  ['fake voice', () => createFakeVoiceProvider()],
  ['fake transcriber', () => createFakeTranscriber()],
  ['fake notifier', () => createFakeNotifier()],
  ['fake quoting model', () => createFakeModel()],
  ['fake runner', () => createFakeRunner(async () => undefined)],
  ['fixture sku lookup', () => createFixtureSkuLookup()],
  ['fake model client', () => new FakeModelClient({})],
  ['fault model client', () => new FaultModelClient({} as FakeModelClient, () => 'provider')],
  ['recording gate', () => new RecordingGate()],
  ['stub door', () => new StubDoor()],
  ['memory case file store', () => new MemoryCaseFileStore()],
  ['memory quote context', () => new MemoryQuoteContext()],
];

describe('non-production tools', () => {
  it('each one refuses a production host', () => {
    vi.stubEnv('HANDY_HOST', 'production');
    for (const [name, build] of tools) {
      expect(build, name).toThrow(/never production/);
    }
  });

  it('the test database and the seed refuse too', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(createTestDatabase()).rejects.toThrow(/never production/);
    await expect(seedTestBusinesses({} as never)).rejects.toThrow(/never production/);
  });

  it('a database host that carries the marker is production', () => {
    vi.stubEnv('HANDY_PRODUCTION_HOST_MARKER', 'ep-prod-marker');
    vi.stubEnv(
      'DATABASE_URL',
      'postgres://handy:secret@ep-prod-marker.eu-central-1.aws.neon.tech/handy?sslmode=require',
    );
    expect(() => memoryObjectStore()).toThrow(/never production/);
    expect(() => memoryObjectStore()).toThrow(/HANDY_PRODUCTION_HOST_MARKER/);
  });
});
