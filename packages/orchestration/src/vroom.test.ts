/**
 * The routing sidecar's client: it asks only a sidecar of ours, sends the problem as JSON to its
 * root, and reads the answer field by field. Fakes only. No network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import recorded from './fixtures/vroom-solution.json' with { type: 'json' };
import { OutsideRoutingError } from './travel';
import { configuredVroom, readVroomSolution, vroomRouting, VroomError, type VroomFetch } from './vroom';

const PROBLEM = {
  vehicles: [{ id: 0, start_index: 0, end_index: 0, skills: [0] }],
  jobs: [{ id: 1, location_index: 1, service: 3600, skills: [0] }],
  matrices: {
    car: {
      durations: [
        [0, 300],
        [300, 0],
      ],
    },
  },
};

const answering = (body: unknown, status = 200) => {
  const calls: Array<{ url: string; body: unknown; method: string }> = [];
  const fetch: VroomFetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), method: init.method });
    return { ok: status < 400, status, json: async () => body };
  };
  return { fetch, calls };
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the routing sidecar client', () => {
  it('posts the problem as JSON to the root of a sidecar of ours, and reads the routes', async () => {
    const { fetch, calls } = answering(recorded.response);
    const solution = await vroomRouting('http://vroom.railway.internal:3000', fetch).solve(PROBLEM);
    expect(calls).toEqual([{ url: 'http://vroom.railway.internal:3000/', body: PROBLEM, method: 'POST' }]);
    expect(solution.code).toBe(0);
    expect(solution.routes.map((route) => [route.vehicle, route.duration])).toEqual([
      [0, 600],
      [1, 840],
      [3, 1080],
      [4, 300],
      [5, 420],
    ]);
  });

  it('refuses a host that is not ours before anything is sent', async () => {
    const { fetch, calls } = answering(recorded.response);
    await expect(vroomRouting('https://vroom.example.com', fetch).solve(PROBLEM)).rejects.toBeInstanceOf(
      OutsideRoutingError,
    );
    expect(calls).toEqual([]);
  });

  it('asks a host the operator named in HANDY_VROOM_ALLOWED_HOSTS', async () => {
    vi.stubEnv('HANDY_VROOM_ALLOWED_HOSTS', 'routing.handy.invalid');
    const { fetch, calls } = answering(recorded.response);
    await vroomRouting('https://routing.handy.invalid', fetch).solve(PROBLEM);
    expect(calls).toHaveLength(1);
  });

  it('fails on an unsolved problem, an error status or an answer that is not a solution', async () => {
    await expect(
      vroomRouting('http://127.0.0.1:3000', answering({ code: 2, error: 'bad input' }).fetch).solve(PROBLEM),
    ).rejects.toBeInstanceOf(VroomError);
    await expect(
      vroomRouting('http://127.0.0.1:3000', answering({}, 500).fetch).solve(PROBLEM),
    ).rejects.toThrow(/answered 500/);
    await expect(
      vroomRouting('http://127.0.0.1:3000', answering({ code: 0, routes: [{ vehicle: 'one' }] }).fetch).solve(
        PROBLEM,
      ),
    ).rejects.toThrow(/not a solution/);
    expect(readVroomSolution('nonsense')).toBeNull();
  });

  it('is only there when HANDY_VROOM_URL is set', () => {
    vi.stubEnv('HANDY_VROOM_URL', '');
    expect(configuredVroom()).toBeNull();
    vi.stubEnv('HANDY_VROOM_URL', 'http://vroom.railway.internal:3000');
    expect(configuredVroom()).not.toBeNull();
  });
});
