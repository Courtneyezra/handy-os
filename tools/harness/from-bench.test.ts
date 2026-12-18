import type * as NodeFs from 'node:fs';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BENCH_PERSONAS_FILE } from '../conversations/sweep/bench-personas';
import { loadScenarios } from '../conversations/scenario';
import { loadBenchPersonas, PERSONAS, personasWith } from '../conversations/sweep/personas';
import {
  convert,
  fromBenchMain,
  isDramaNumber,
  londonIso,
  newRewriteState,
  parseExport,
  rewriteDetails,
  scanForLeftovers,
  toPersona,
  toScenario,
  type ConvertOptions,
} from './from-bench';

// An invented bench export in the real exports' format. Every detail is made up, but looks real:
// the mobile number and email address are built from parts so no file carries them whole.
const MOBILE = ['07123', '456789'].join(' ');
const MOBILE_INTL = ['+44', '7123', '456789'].join(' ');
const LANDLINE = ['0115', '987', '6543'].join(' ');
const EMAIL = ['sarah.pemberton', 'mailhost.co.uk'].join('@');
const POSTCODE = 'NG7 2RD';
const STREET = '14 Elmtree Avenue';
const NAME = 'Sarah Pemberton';
const ORIGINALS = [
  MOBILE,
  '07123456789',
  '7123 456789',
  LANDLINE,
  EMAIL,
  POSTCODE,
  'ng7 2rd',
  'Elmtree',
  'Sarah',
  'Pemberton',
  'Bob',
  'b2df7d16',
  '16fc4d2a-6232-4dd8-ac18-e5d9f7c64750',
  'UA_nKFPQRlqopnSV5mfBbA37',
];

const EXPORT = `# Captain bench export, 2026-10-26 (bench run \`bench-2026-10-26T09-02-11.000Z-0a1b2c3d\`)

Exported from the live bench database before the stop. Times are UTC.

## Conversation 1: +447700900201 (dev seed)

| Time | From | Message | Channel / status |
|---|---|---|---|
| 09:02:15.000 | Customer | Hi, my kitchen tap is dripping. | whatsapp · received |
| 09:02:15.000 | Ben (Handy) | Thanks for getting in touch. | whatsapp · sent |

## Conversation 3: +447700900701

Conversation \`16fc4d2a-6232-4dd8-ac18-e5d9f7c64750\`.

| Time | From | Message | Channel / status |
|---|---|---|---|
| 09:10:01.250 | Customer | hi my name is ${NAME} | whatsapp · received |
| 09:10:12.900 | Customer | I need a fence panel replacing at ${STREET}, ${POSTCODE} | whatsapp · received |
| 09:10:40.000 | Ben (Handy) | Thanks Sarah, sorry about the fence 👋 ⏎ Is it just the one panel? | whatsapp · delivered |
| 09:11:30.000 | Customer | yes just one. my number is ${MOBILE} or ${LANDLINE}, email ${EMAIL} | whatsapp · received |
| 09:12:05.000 | Ben (Handy) | Lovely. Is it ng7 2rd on Elmtree Avenue I'm coming to? | whatsapp · delivered |
| 09:12:50.000 | Customer | yes. ring ${MOBILE_INTL} if easier. Thanks, Sarah | whatsapp · received |
| 09:13:30.000 | Ben (Handy) | Here's your quote: https://bench.example.ts.net:4396/q/UA_nKFPQRlqopnSV5mfBbA37 ⏎ Any questions, happy to answer. | whatsapp · delivered |
| 09:20:00.000 | Customer | Thanks, Bob here too (her husband) on 07123456789 | whatsapp · received |

**Case** \`87f24a63\`:
- stage \`scoping\`, open;
- job \`b2df7d16\`, type "replace fence panel", location "${POSTCODE}", quote "acc3002e-6d2a-4ea4-aad1-b0cac18b03d9".
- **Quote v1** \`approved\`: total £144.50, deposit £50.00.

**Desk cards:**
- 09:10:05.000 \`held\` / \`call_task\`, urgency 50, by system:desk_intake, due 10:15 — **open**
- 09:12:51.000 \`escalation\` / \`low_confidence\`, urgency 40, by system:desk_intake — **open**
`;

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'from-bench-fixture'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const carriesNoOriginal = (text: string) => {
  for (const original of ORIGINALS)
    expect(text.toLowerCase(), original).not.toContain(original.toLowerCase());
};

const declarations = {
  names: [NAME, 'Sarah', 'Pemberton', 'Bob'],
  addresses: [STREET, 'Elmtree Avenue'],
};
const options = (as: 'scenario' | 'persona', overrides: Partial<ConvertOptions> = {}): ConvertOptions => ({
  markdown: EXPORT,
  fileName: 'bench-2026-10-26.md',
  conversation: 3,
  as,
  scenariosDir: tempDir(),
  personasFile: join(tempDir(), 'personas.json'),
  ...declarations,
  ...overrides,
});
const outputOf = (o: ConvertOptions) => {
  const result = convert(o);
  expect(result.leftovers).toEqual([]);
  return result.files.map((file) => file.text).join('\n');
};

describe('reliable patterns', () => {
  it('rewrites phone aliases consistently, email, postcode, links and references', () => {
    const state = newRewriteState();
    const out = rewriteDetails(
      `${MOBILE}, ${MOBILE_INTL}, ${LANDLINE}, ${EMAIL} ${POSTCODE} 87f24a63 16fc4d2a-6232-4dd8-ac18-e5d9f7c64750 https://bench.example.ts.net/q/UA_nKFPQRlqopnSV5mf https://shop.example.co.uk/item/1`,
      state,
    );
    carriesNoOriginal(out);
    expect(out.match(/\+447700900800/g)).toHaveLength(2);
    expect(out).toContain('+447700900801');
    expect(out).toContain('name@example.invalid NG7 1AA [ref-1] [ref-2] [link] https://page-1.invalid/');
    expect(scanForLeftovers(out)).toEqual([]);
    expect(isDramaNumber('07700 900123')).toBe(true);
    expect(isDramaNumber(MOBILE)).toBe(false);
  });

  it('keeps supported districts and keeps other locations out of area', () => {
    expect(
      rewriteDetails('NG7 2RD and NG7 3AB, DE7 4QX, DE72 1AB, LE1 1AB, S10 2TN', newRewriteState()),
    ).toBe('NG7 1AA and NG7 1AA, DE7 1AA, DE72 1AA, LN1 1AA, LN1 1AA');
  });

  it('detects unresolved reliable patterns without echoing them', () => {
    const found = scanForLeftovers(
      `${MOBILE}\n${EMAIL}\n${POSTCODE}\n87f24a63\nhttps://shop.example.co.uk/item`,
    );
    expect(found.map((item) => item.kind)).toEqual(['phone', 'email', 'postcode', 'ref', 'link']);
    found.forEach((item) => carriesNoOriginal(item.masked));
  });
});

describe('declaration-only conversion', () => {
  it.each(['scenario', 'persona'] as const)('refuses undeclared conversion as %s', async (as) => {
    const o = options(as, { names: [], addresses: [], conversation: 1 });
    expect(() => convert(o)).toThrow(/--none-declared/);
    const dir = tempDir();
    const file = join(dir, 'bench-2026-10-26.md');
    writeFileSync(file, EXPORT);
    for (const flags of [[], ['--names', ' '], ['--addresses', ' ']]) {
      const lines: string[] = [];
      expect(
        await fromBenchMain(
          [
            file,
            '--conversation',
            '1',
            '--as',
            as,
            '--dir',
            dir,
            '--personas',
            join(dir, 'personas.json'),
            '--write',
            ...flags,
          ],
          (line) => lines.push(line),
        ),
      ).toBe(1);
      expect(lines.join('\n')).toContain('--none-declared');
      expect(readdirSync(dir)).toEqual(['bench-2026-10-26.md']);
    }
  });

  it.each([
    "It's sparking badly",
    "My door won't close",
    'my name is qorvin zindle',
    'I live on rosewood avenue',
  ])('never guesses replacements for %s', (message) => {
    expect(rewriteDetails(message, newRewriteState())).toBe(message);
    for (const as of ['scenario', 'persona'] as const) {
      const out = outputOf(
        options(as, {
          conversation: 1,
          names: [],
          addresses: [],
          noneDeclared: true,
          markdown: EXPORT.replace('Hi, my kitchen tap is dripping.', message),
        }),
      );
      expect(out).toContain(message);
    }
  });

  it.each(['scenario', 'persona'] as const)(
    'rewrites declared names in every case and script as %s',
    (as) => {
      for (const name of ['qorvin zindle', 'Łorvin Żindle', 'Qorvin Eldric Zindle', '李明']) {
        const message = [
          name,
          name.toUpperCase(),
          name.toLowerCase(),
          `Hi ${name}, It's sparking badly. My door won't close.`,
        ].join(' / ');
        const out = outputOf(
          options(as, {
            conversation: 1,
            names: [name],
            addresses: [],
            markdown: EXPORT.replace('Hi, my kitchen tap is dripping.', message),
          }),
        );
        for (const word of name.split(' ')) expect(out.toLowerCase()).not.toContain(word.toLowerCase());
        expect(out).toContain("It's sparking badly. My door won't close.");
      }
    },
  );

  it.each(['scenario', 'persona'] as const)(
    'replaces longer overlapping declarations and all occurrences as %s',
    (as) => {
      const out = outputOf(
        options(as, {
          conversation: 1,
          names: ['Qorvin', 'Qorvin Eldric Zindle'],
          addresses: [],
          markdown: EXPORT.replace(
            'Hi, my kitchen tap is dripping.',
            'Qorvin Eldric Zindle and Qorvin. QORVIN ELDRIC ZINDLE.',
          ),
        }),
      );
      expect(out.toLowerCase()).not.toMatch(/qorvin|eldric|zindle/);
    },
  );

  it('uses Unicode whole-word boundaries and leaves other words alone', () => {
    const out = outputOf(
      options('scenario', {
        conversation: 1,
        names: ['Łorvin'],
        addresses: ['rosewood avenue'],
        markdown: EXPORT.replace(
          'Hi, my kitchen tap is dripping.',
          'Łorvin, łorvin! Łorvina xŁorvin. rosewood avenue and ROSEWOOD AVENUE. rosewood avenues',
        ),
      }),
    );
    expect(out).toContain('Łorvina xŁorvin');
    expect(out).toContain('rosewood avenues');
    expect(out).toContain('12 testing road and 12 TESTING ROAD');
  });

  it.each(['scenario', 'persona'] as const)('treats contact fields as declarations as %s', (as) => {
    const name = 'Łorvin Eldric Żindle';
    const out = outputOf(
      options(as, {
        names: [],
        addresses: [],
        conversation: 1,
        markdown: EXPORT.replace('Hi, my kitchen tap is dripping.', name).replace(
          '## Conversation 3:',
          `**Contact name:** "${name}"\n\n## Conversation 3:`,
        ),
      }),
    );
    expect(out.toLowerCase()).not.toMatch(/łorvin|eldric|żindle/);
  });

  it.each(['scenario', 'persona'] as const)('blocks declared details left in metadata as %s', async (as) => {
    const o = options(as, { fileName: 'ŁORVIN-ŻINDLE-2026-10-26.md', names: ['Łorvin Żindle'] });
    expect(convert(o).leftovers.some((item) => item.kind === 'name')).toBe(true);
    const dir = tempDir();
    const file = join(dir, 'bench-2026-10-26.md');
    writeFileSync(file, EXPORT);
    const lines: string[] = [];
    expect(
      await fromBenchMain(
        [
          file,
          '--conversation',
          '3',
          '--as',
          as,
          '--names',
          declarations.names.join(','),
          '--addresses',
          declarations.addresses.join(','),
          '--id',
          'sarah',
          '--dir',
          dir,
          '--personas',
          join(dir, 'personas.json'),
          '--write',
        ],
        (line) => lines.push(line),
      ),
    ).toBe(1);
    expect(lines.join('\n')).toContain('refused');
    expect(lines.join('\n')).not.toContain(NAME);
    expect(readdirSync(dir)).toEqual(['bench-2026-10-26.md']);
  });

  it('scans declared details with Unicode boundaries and metadata separators', () => {
    expect(scanForLeftovers('ŁORVIN-ŻINDLE.md', ['Łorvin Żindle']).map((item) => item.kind)).toEqual([
      'name',
    ]);
    expect(scanForLeftovers('ROSEWOOD AVENUE', [], ['rosewood avenue']).map((item) => item.kind)).toEqual([
      'address',
    ]);
    expect(scanForLeftovers('Łorvina', ['Łorvin'])).toEqual([]);
  });
});

describe('draft output and loaders', () => {
  it.each(['scenario', 'persona'] as const)(
    'writes declared details through the %s command as a review draft',
    async (as) => {
      const dir = tempDir();
      const file = join(dir, 'bench-2026-10-26.md');
      const personas = join(dir, 'personas.json');
      writeFileSync(file, EXPORT);
      const lines: string[] = [];
      const args = [
        file,
        '--conversation',
        '3',
        '--as',
        as,
        '--id',
        'fence-panel',
        '--names',
        declarations.names.join(','),
        '--addresses',
        declarations.addresses.join(','),
        '--dir',
        dir,
        '--personas',
        personas,
        '--write',
      ];
      expect(await fromBenchMain(args, (line) => lines.push(line))).toBe(0);
      carriesNoOriginal(lines.join('\n'));
      expect(lines.join('\n')).toMatch(/DRAFT: review.*before committing/);
      if (as === 'scenario') {
        const yaml = readFileSync(join(dir, '200-fence-panel.yaml'), 'utf8');
        const md = readFileSync(join(dir, '200-fence-panel.md'), 'utf8');
        expect(yaml.startsWith('# DRAFT: review before committing')).toBe(true);
        carriesNoOriginal(yaml + md);
        const [scenario] = loadScenarios(dir);
        if (!scenario || 'invalid' in scenario) throw new Error('invalid converted scenario');
        expect(scenario.turns).toHaveLength(5);
        expect(scenario.setup.clock).toBe('2026-10-26T09:10:01+00:00');
        expect(scenario.turns[3] && 'action' in scenario.turns[3] && scenario.turns[3].action).toBe(
          'handyman_approves_quote',
        );
      } else {
        const records = JSON.parse(readFileSync(personas, 'utf8'));
        expect(records[0].reviewed).toBe(false);
        expect(() => loadBenchPersonas(personas)).toThrow(/reviewed/);
        expect(() => personasWith(personas)).toThrow(/reviewed/);
        expect(
          await fromBenchMain(
            args.map((arg) => (arg === 'fence-panel' ? 'fence-again' : arg)),
            () => {},
          ),
        ).toBe(0);
        const both = JSON.parse(readFileSync(personas, 'utf8'));
        both.forEach((record: { reviewed: boolean }) => {
          record.reviewed = true;
        });
        writeFileSync(personas, JSON.stringify(both));
        const loaded = loadBenchPersonas(personas);
        expect(loaded.map((record) => record.id)).toEqual(['b001-fence-panel', 'b002-fence-again']);
        expect(loaded[0]!.quoteExpected).toBe(true);
        expect(loaded[0]!.ben.expected).toBe('yes');
        expect(personasWith(personas)).toEqual([...PERSONAS, ...loaded]);
        carriesNoOriginal(readFileSync(personas, 'utf8'));
      }
    },
  );

  it.each(['scenario', 'persona'] as const)('accepts explicit --none-declared for %s', async (as) => {
    const dir = tempDir();
    const file = join(dir, 'bench-2026-10-26.md');
    writeFileSync(file, EXPORT);
    expect(
      await fromBenchMain(
        [
          file,
          '--conversation',
          '1',
          '--as',
          as,
          '--none-declared',
          '--dir',
          dir,
          '--personas',
          join(dir, 'personas.json'),
        ],
        () => {},
      ),
    ).toBe(0);
    expect(readdirSync(dir)).toEqual(['bench-2026-10-26.md']);
  });

  it('rejects missing or non-boolean review approval and invalid personas', () => {
    const file = join(tempDir(), 'personas.json');
    const { persona } = toPersona(options('persona'));
    for (const record of [
      { ...persona, reviewed: undefined },
      { ...persona, reviewed: 'true' },
      { id: 'b001' },
    ]) {
      writeFileSync(file, JSON.stringify([record]));
      expect(() => loadBenchPersonas(file)).toThrow();
    }
    expect(() => toPersona(options('persona', { personasFile: file }))).toThrow();
  });

  it('keeps export timing, bursts, cards and the quote event', () => {
    const c = parseExport(EXPORT).find((conversation) => conversation.n === 3)!;
    expect(c.rows).toHaveLength(8);
    expect(c.quoteSent).toBe(true);
    expect(c.cards.map((card) => card.reason)).toEqual(['call_task', 'low_confidence']);
    expect(londonIso(c.rows[0]!.at)).toBe('2026-10-26T09:10:01+00:00');
    expect(londonIso(new Date('2026-10-20T09:10:01Z'))).toBe('2026-10-20T10:10:01+01:00');
    expect(toScenario(options('scenario')).turns).toBe(5);
  });
});

describe('multiline declarations', () => {
  it.each(['scenario', 'persona'] as const)(
    'rewrites whitespace variants before serializing %s',
    async (as) => {
      for (const separator of [' ', '\t', '\n', '<br>', '<br/>', '<BR />', '\u00a0']) {
        const message = `Łorvin${separator}Żindle lives at 14${separator}Rosewood${separator}Avenue. It's sparking badly.`;
        const out = outputOf(
          options(as, {
            conversation: 1,
            names: ['Łorvin Żindle'],
            addresses: ['14 Rosewood Avenue'],
            markdown: EXPORT.replace('Hi, my kitchen tap is dripping.', message.replace(/\n/g, '<br>')),
          }),
        );
        expect(out.toLowerCase()).not.toMatch(/łorvin|żindle|rosewood/);
        expect(out).toContain("It's sparking badly.");
        const leftovers = scanForLeftovers(message, ['Łorvin Żindle'], ['14 Rosewood Avenue']);
        expect(leftovers.map((item) => item.kind)).toEqual(['name', 'address']);
      }
      const dir = tempDir();
      const file = join(dir, 'bench-2026-10-26.md');
      writeFileSync(
        file,
        EXPORT.replace('Hi, my kitchen tap is dripping.', 'Łorvin<br>Żindle at 14<br>Rosewood Avenue'),
      );
      const lines: string[] = [];
      expect(
        await fromBenchMain(
          [
            file,
            '--conversation',
            '1',
            '--as',
            as,
            '--names',
            'Łorvin Żindle',
            '--addresses',
            '14 Rosewood Avenue',
            '--dir',
            dir,
            '--personas',
            join(dir, 'personas.json'),
            '--write',
          ],
          (line) => lines.push(line),
        ),
      ).toBe(0);
      expect(lines.join('\n').toLowerCase()).not.toMatch(/łorvin|żindle|rosewood/);
      const written = readdirSync(dir)
        .filter((name) => name !== 'bench-2026-10-26.md')
        .map((name) => readFileSync(join(dir, name), 'utf8'))
        .join('\n');
      expect(written.toLowerCase()).not.toMatch(/łorvin|żindle|rosewood/);
    },
  );

  it('reports multiline detail locations', () => {
    expect(scanForLeftovers('A fault\nat 14\nRosewood Avenue', [], ['14 Rosewood Avenue'])).toMatchObject([
      { kind: 'address', line: 2 },
    ]);
  });

  it('rejects unresolved declarations in decoded persisted persona messages', () => {
    for (const [kind, detail] of [
      ['names', 'Łorvin Żindle'],
      ['addresses', '14 Rosewood Avenue'],
    ] as const) {
      const file = join(tempDir(), 'personas.json');
      const previous = toPersona(
        options('persona', {
          conversation: 1,
          names: [],
          addresses: [],
          noneDeclared: true,
          markdown: EXPORT.replace('Hi, my kitchen tap is dripping.', detail.replace(' ', '<br>')),
        }),
      );
      writeFileSync(file, previous.files[0]!.text);
      const result = convert(options('persona', { personasFile: file, [kind]: [detail] }));
      expect(result.leftovers.some((item) => item.kind === (kind === 'names' ? 'name' : 'address'))).toBe(
        true,
      );
    }
  });
});

it('imports the converter afresh and appends drafts while the sweep refuses them', async () => {
  const dir = tempDir();
  const file = join(dir, 'bench-2026-10-26.md');
  const personas = join(dir, 'personas.json');
  writeFileSync(file, EXPORT);
  vi.doMock('node:fs', async (importOriginal) => {
    const original = await importOriginal<typeof NodeFs>();
    return {
      ...original,
      existsSync: (path: Parameters<typeof original.existsSync>[0]) =>
        original.existsSync(path === BENCH_PERSONAS_FILE ? personas : path),
      readFileSync: (
        path: Parameters<typeof original.readFileSync>[0],
        opts?: Parameters<typeof original.readFileSync>[1],
      ) => {
        const target = path === BENCH_PERSONAS_FILE ? personas : path;
        return opts === undefined ? original.readFileSync(target) : original.readFileSync(target, opts);
      },
    };
  });
  const args = [
    file,
    '--conversation',
    '1',
    '--as',
    'persona',
    '--none-declared',
    '--personas',
    personas,
    '--write',
  ];
  try {
    vi.resetModules();
    const first = await import('./from-bench');
    expect(await first.fromBenchMain(args, () => {})).toBe(0);
    vi.resetModules();
    const second = await import('./from-bench');
    expect(await second.fromBenchMain(args, () => {})).toBe(0);
    const records = JSON.parse(readFileSync(personas, 'utf8'));
    expect(records).toHaveLength(2);
    expect(records.every((record: { reviewed: boolean }) => record.reviewed === false)).toBe(true);
    await expect(import('../conversations/sweep/personas')).rejects.toThrow(/reviewed/);
    expect(
      await second.fromBenchMain(
        [file, '--conversation', '1', '--as', 'scenario', '--none-declared', '--dir', dir],
        () => {},
      ),
    ).toBe(0);
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});

describe('an export named without a folder', () => {
  it('does not take the working directory for the export folder, whatever the checkout is called', () => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/work/e4aae02a');
    try {
      const result = convert(options('scenario'));
      expect(result.leftovers).toEqual([]);
      expect(result.files.map((file) => file.text).join('\n')).toContain('data:bench-2026-10-26.md');
    } finally {
      cwd.mockRestore();
    }
  });
});
