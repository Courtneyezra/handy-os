/** Staging never delivers a message or places a call, even with live channel credentials. */
export const stagingChannelFetch: typeof fetch = async () => {
  throw new Error('staging outbound channels disabled');
};
