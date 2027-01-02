/**
 * The phone's camera and recorder, which jsdom has none of: a stream whose tracks say when they were
 * released, and a recorder that hands over three bytes when it is stopped.
 */
import { vi } from 'vitest';

export function standInCamera({ refused = false }: { refused?: boolean } = {}) {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  const getUserMedia = vi.fn(async () => {
    if (refused) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    return { getTracks: () => tracks };
  });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  vi.stubGlobal(
    'MediaRecorder',
    class {
      static isTypeSupported = (type: string) => type.startsWith('video/mp4') || type.startsWith('audio/mp4');
      state = 'inactive';
      mimeType: string;
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(_stream: unknown, options: { mimeType: string }) {
        this.mimeType = options.mimeType;
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob([Uint8Array.from([1, 2, 3])]) });
        this.onstop?.();
      }
    },
  );
  URL.createObjectURL = () => 'blob:recording';
  URL.revokeObjectURL = () => undefined;
  return { tracks, getUserMedia };
}
