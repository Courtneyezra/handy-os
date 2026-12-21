import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { CustodyProbeRequest } from './r15-incumbent-custody-process';

const workerFile = fileURLToPath(new URL('./r15-incumbent-custody-process.ts', import.meta.url));
type ProbeInput<T = CustodyProbeRequest> = T extends CustodyProbeRequest ? Omit<T, 'requestId'> : never;
type Reply = { requestId: number; result: unknown; error?: string };

export function startProbe() {
  const child = fork(workerFile, {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const exit = once(child, 'exit');
  let sequence = 0;
  async function response<T>(requestId: number, send?: () => void): Promise<T> {
    const controller = new AbortController();
    const receive = (resolve: (reply: Reply) => void) => {
      child.on('message', onMessage);
      controller.signal.addEventListener('abort', () => child.off('message', onMessage), { once: true });
      function onMessage(reply: Reply) {
        if (reply.requestId === requestId) resolve(reply);
      }
    };
    try {
      const answer = new Promise<Reply>(receive);
      send?.();
      const reply = await Promise.race([
        answer,
        exit.then(([code, signal]) => {
          throw new Error(`probe exited before replying (${code ?? signal})`);
        }),
      ]);
      if (reply.error) throw new Error(reply.error);
      return reply.result as T;
    } finally {
      controller.abort();
    }
  }
  return {
    pid: response<number>(0),
    request<T>(input: ProbeInput) {
      const requestId = ++sequence;
      return response<T>(requestId, () => child.send({ ...input, requestId }));
    },
    async stop() {
      child.kill('SIGTERM');
      return exit;
    },
    async close() {
      if (child.connected) child.disconnect();
      await exit;
    },
  };
}
