import type { CallLine } from '@handy-os/domain';

/** A call transcript's turns, one to a line, each opening with who spoke. */
export function CallLines({ lines }: { lines: readonly CallLine[] }) {
  return lines.map((line, index) => (
    <p key={index}>
      <b>{line.speaker}</b> <span>{line.said}</span>
    </p>
  ));
}
