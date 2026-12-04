export interface CallLine {
  /** The label the transcript was stored with, such as `Ben` or `Customer`. */
  speaker: string;
  said: string;
}

/**
 * A stored call transcript (`[Speaker]: words`, one turn to a line) as its lines, or null when it
 * does not open with a speaker's label: a voicemail or typed note is then shown as it is.
 */
export function callLines(transcript: string): CallLine[] | null {
  const lines: CallLine[] = [];
  for (const raw of transcript.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const labelled = /^\[([^\]]+)\]:\s*(.*)$/.exec(line);
    const last = lines.at(-1);
    if (labelled) lines.push({ speaker: labelled[1]!, said: labelled[2]! });
    else if (last) last.said = `${last.said} ${line}`.trim();
    else return null;
  }
  return lines.length ? lines : null;
}
