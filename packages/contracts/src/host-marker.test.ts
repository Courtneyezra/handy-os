import { describe, expect, it } from 'vitest';
import { productionHostRefusal, refuseProductionHost } from './host-marker';

describe('production host refusal', () => {
  it('names the tool and refuses when the host or NODE_ENV is production', () => {
    expect(productionHostRefusal('the stub auth provider', { NODE_ENV: 'production' })).toMatch(
      /never production/,
    );
    expect(productionHostRefusal('the stub auth provider', { HANDY_HOST: 'production' })).toMatch(
      /the stub auth provider is for tests and local development, never production/,
    );
    expect(() => refuseProductionHost('the stub auth provider', { HANDY_HOST: 'production' })).toThrow(
      /never production/,
    );
  });

  it('refuses when the database host carries the marker, and ignores a short marker', () => {
    const databaseUrl = 'postgres://handy:secret@ep-prod-marker.eu-central-1.aws.neon.tech/handy';
    expect(
      productionHostRefusal('the memory object store', {
        HANDY_PRODUCTION_HOST_MARKER: 'ep-prod-marker',
        DATABASE_URL: databaseUrl,
      }),
    ).toMatch(/never production: database host ep-prod-marker\.eu-central-1\.aws\.neon\.tech/);
    expect(
      productionHostRefusal('the memory object store', {
        HANDY_PRODUCTION_HOST_MARKER: 'ep',
        DATABASE_URL: databaseUrl,
      }),
    ).toBeNull();
  });

  it('allows a test host', () => {
    expect(productionHostRefusal('the test database', { NODE_ENV: 'test' })).toBeNull();
  });
});
