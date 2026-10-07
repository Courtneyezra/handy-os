import { expect, it, vi } from 'vitest';
import { stagingChannelFetch } from './staging';

it('refuses delivery without invoking the network', async () => {
  const network = vi.spyOn(globalThis, 'fetch');
  try {
    await expect(stagingChannelFetch('https://api.twilio.com')).rejects.toThrow(
      'staging outbound channels disabled',
    );
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});
