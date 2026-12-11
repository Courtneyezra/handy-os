/** The work as the customer agreed it, line by line, for the job's handyman. No price is sent here. */
import type { HandymanAgreedLine, HandymanAgreedWork } from '@handy-os/contracts';
import { Card, Chip } from '@handy-os/ui';
import { dayWords, minutesLabel } from '../lib/format';
import { Section } from '../ui/chrome';

function Words({ title, words }: { title: string; words: string[] }) {
  if (!words.length) return null;
  return (
    <p>
      <b>{title}:</b> {words.join('; ')}
    </p>
  );
}

function Line({ line }: { line: HandymanAgreedLine }) {
  const { changed } = line;
  return (
    <li className={`hs-stack${changed ? ' hs-agreed-changed' : ''}`}>
      <div className="hs-row hs-sp">
        <b>{line.description}</b>
        {/* "of work": the times under Scope above add setup and cleanup to these. */}
        <span className="hs-tiny hs-mut">{minutesLabel(line.minutes)} of work</span>
      </div>
      {changed && (
        <div>
          <Chip tone="a">
            {changed.added ? 'Added' : 'Changed'} {dayWords(new Date(changed.on))}
          </Chip>
          {changed.was && <p className="hs-tiny hs-mut">Was: {changed.was}</p>}
        </div>
      )}
      <Words title="Included" words={line.included} />
      <Words title="Not included" words={line.notIncluded} />
      {line.supply && <p>{line.supply}</p>}
      <Words title="Check on arrival" words={line.checkOnArrival} />
    </li>
  );
}

export function AgreedWork({ work }: { work: HandymanAgreedWork }) {
  return (
    <Section title={work.waitingForCustomer ? 'The quoted work' : 'What was agreed'}>
      <div className="hs-row">
        {work.waitingForCustomer && <Chip>Waiting for the customer to book</Chip>}
        {work.agreedOn && <Chip tone="g">Agreed {dayWords(new Date(work.agreedOn))}</Chip>}
        <span className="hs-tiny hs-mut">Version {work.versionNo}</span>
      </div>
      <Card>
        <ul className="hs-stack hs-agreed">
          {work.lines.map((line) => (
            <Line key={line.lineKey} line={line} />
          ))}
        </ul>
        {work.removed.map((line) => (
          <p key={`${line.on}:${line.description}`} className="hs-tiny hs-mut">
            Taken off {dayWords(new Date(line.on))}: {line.description}
          </p>
        ))}
      </Card>
    </Section>
  );
}
