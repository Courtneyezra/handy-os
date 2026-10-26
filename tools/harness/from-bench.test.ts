import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadScenarios } from '../conversations/scenario';
import { loadBenchPersonas, PERSONAS, personasWith } from '../conversations/sweep/personas';
import {
  convert,
  fromBenchMain,
  isDramaNumber,
  learnFieldName,
  londonIso,
  newRewriteState,
  parseExport,
  rewriteDetails,
  scanForLeftovers,
  toPersona,
  toScenario,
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

describe('rewriting real details', () => {
  it('replaces every detail, the same original with the same invented value each time', () => {
    const state = newRewriteState();
    const a = rewriteDetails(
      `my name is ${NAME}, I live at ${STREET}, ${POSTCODE}. Call ${MOBILE} or ${MOBILE_INTL}, or ${EMAIL}`,
      state,
    );
    const b = rewriteDetails(
      `Thanks Sarah, is it 07123456789 and ng7 2rd on Elmtree Avenue? ${EMAIL}`,
      state,
    );
    carriesNoOriginal(`${a}\n${b}`);
    const drama = [...a.matchAll(/\+447700900\d{3}/g)].map((m) => m[0]);
    expect(drama).toHaveLength(2);
    expect(drama[0]).toBe(drama[1]); // the spaced national and the international form are one number
    expect(b).toContain(drama[0]!);
    expect(a).toContain('name@example.invalid');
    expect(b).toContain('name@example.invalid');
    expect(a).toMatch(/NG7 1AA/);
    expect(b).toContain('ng7 1aa'); // the customer's lower case kept
    const invented = /my name is (\w+ \w+)/.exec(a)![1]!;
    expect(b.startsWith(`Thanks ${invented.split(' ')[0]},`)).toBe(true);
    const street = /live at (\d+ \w+ \w+)/.exec(a)![1]!;
    expect(b).toContain(street.replace(/^\d+ /, ''));
    expect(scanForLeftovers(`${a}\n${b}`)).toEqual([]);
  });

  it('keeps Ben, the business, everyday words, prices and times', () => {
    const state = newRewriteState();
    const text = "Hi Ben, I'm not sure. It's £85.00 for 45 min, 2 doors on the drive, Thursday at 10:30";
    expect(rewriteDetails(text, state)).toBe(text);
  });

  it('replaces references, quote links and other links', () => {
    const state = newRewriteState();
    const out = rewriteDetails(
      'case 87f24a63, conversation 16fc4d2a-6232-4dd8-ac18-e5d9f7c64750, https://bench.example.ts.net/q/UA_nKFPQRlqopnSV5mf and https://shop.example.co.uk/item/1',
      state,
    );
    expect(out).toBe('case [ref-1], conversation [ref-2], [link] and https://page-1.invalid/');
  });

  it('keeps a postcode outside NG, DE and LE out of area at LN1 1AA, and a DE one in DE', () => {
    const state = newRewriteState();
    expect(rewriteDetails('S10 2TN and DE7 4QX', state)).toBe('LN1 1AA and DE7 1AA');
  });
});

describe('the final scan', () => {
  it('finds a real-looking number, email and postcode, and passes drama numbers and invented ones', () => {
    const found = scanForLeftovers(
      `ring ${MOBILE}\nor ${EMAIL}\nat ${POSTCODE}\n+447700900801 name@example.invalid NG1 1AA`,
    );
    expect(found.map((f) => [f.kind, f.line])).toEqual([
      ['phone', 1],
      ['email', 2],
      ['name', 2],
      ['name', 2],
      ['postcode', 3],
    ]);
    for (const f of found) carriesNoOriginal(f.masked);
    expect(isDramaNumber('07700 900123')).toBe(true);
    expect(isDramaNumber(MOBILE)).toBe(false);
  });

  it('refuses to write what still carries a detail, and prints none of it', async () => {
    const dir = tempDir();
    const exportFile = join(dir, 'captain-bench-2026-10-26-0920.md');
    writeFileSync(exportFile, EXPORT);
    const converted = convert({
      markdown: EXPORT,
      fileName: exportFile,
      conversation: 3,
      as: 'scenario',
      title: `Fence panel for ${MOBILE}`,
      scenariosDir: dir,
    });
    expect(converted.leftovers.map((l) => l.kind)).toEqual(['phone', 'phone']); // the .yaml and the .md
    const lines: string[] = [];
    const code = await fromBenchMain(
      [
        exportFile,
        '--conversation',
        '3',
        '--as',
        'scenario',
        '--title',
        `Fence for ${MOBILE}`,
        '--dir',
        dir,
        '--write',
      ],
      (l) => lines.push(l),
    );
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/refused/);
    carriesNoOriginal(lines.join('\n'));
    expect(readdirSync(dir)).toEqual(['captain-bench-2026-10-26-0920.md']);
  });
});

describe('reading an export', () => {
  it('takes the conversation, its cards and whether a quote went out', () => {
    const c = parseExport(EXPORT).find((x) => x.n === 3)!;
    expect(c.rows.map((r) => r.from)).toEqual([
      'customer',
      'customer',
      'ben',
      'customer',
      'ben',
      'customer',
      'ben',
      'customer',
    ]);
    expect(c.quoteSent).toBe(true);
    expect(c.cards.map((x) => x.reason)).toEqual(['call_task', 'low_confidence']);
    expect(londonIso(c.rows[0]!.at)).toBe('2026-10-26T09:10:01+00:00');
    expect(londonIso(new Date('2026-10-20T09:10:01Z'))).toBe('2026-10-20T10:10:01+01:00');
  });
});

describe('as a scenario', () => {
  it('writes a valid pair from 200 up, rewritten, that loadScenarios reads', async () => {
    const dir = tempDir();
    const exportFile = join(dir, 'captain-bench-2026-10-26-0920.md');
    writeFileSync(exportFile, EXPORT);
    const lines: string[] = [];
    const args = [
      exportFile,
      '--conversation',
      '3',
      '--as',
      'scenario',
      '--dir',
      dir,
      '--id',
      'fence-panel',
      '--write',
    ];
    expect(await fromBenchMain(args, (l) => lines.push(l))).toBe(0);
    carriesNoOriginal(lines.join('\n'));
    expect(existsSync(join(dir, '200-fence-panel.yaml'))).toBe(true);
    const yaml = readFileSync(join(dir, '200-fence-panel.yaml'), 'utf8');
    const md = readFileSync(join(dir, '200-fence-panel.md'), 'utf8');
    carriesNoOriginal(yaml + md);
    expect(yaml).toMatch(/# TODO: add the check that pins the bug/);

    const [scenario] = loadScenarios(dir);
    if (!scenario || 'invalid' in scenario) throw new Error(`invalid: ${JSON.stringify(scenario)}`);
    expect(scenario.id).toBe('200-fence-panel');
    expect(scenario.setup.clock).toBe('2026-10-26T09:10:01+00:00');
    expect(scenario.setup.customer.phone).toMatch(/^\+447700900\d{3}$/);
    // The opening burst, the answer, the postcode check (answered by the link), the link event, then Bob.
    expect(scenario.turns).toHaveLength(5);
    const [first, , , link] = scenario.turns;
    expect(first && 'customer' in first && first.customer).toHaveLength(2);
    expect(first!.expect.sample).toHaveLength(2);
    expect(first!.expect.checks.map((c) => c.text)).toEqual([
      'one_reply',
      'max_bubbles:3',
      'we_voice',
      'max_questions:1',
    ]);
    expect(scenario.global_checks.map((c) => c.text)).toContain('we_voice');
    expect(link && 'action' in link && link.action).toBe('handyman_approves_quote');
    expect(link!.expect.sample[0]).toBe("Here's your quote: [link]");

    // The next conversion takes the next free number.
    expect(
      toScenario({
        markdown: EXPORT,
        fileName: exportFile,
        conversation: 3,
        as: 'scenario',
        scenariosDir: dir,
      }).files[0]!.path,
    ).toMatch(/\/201-hi-my-name-is-\w+\.yaml$/);
  });
});

describe('as a persona', () => {
  it('appends a valid persona that personas.ts picks up after the built-in ones', async () => {
    const dir = tempDir();
    const exportFile = join(dir, 'captain-bench-2026-10-26-0920.md');
    const file = join(dir, 'bench-personas.json');
    writeFileSync(exportFile, EXPORT);
    expect(personasWith(file)).toEqual(PERSONAS); // no file: the built-in list as before
    const args = [
      exportFile,
      '--conversation',
      '3',
      '--as',
      'persona',
      '--personas',
      file,
      '--id',
      'fence-panel',
      '--write',
    ];
    expect(await fromBenchMain(args, () => {})).toBe(0);
    expect(
      await fromBenchMain(
        args.map((a) => (a === 'fence-panel' ? 'fence-again' : a)),
        () => {},
      ),
    ).toBe(0);
    carriesNoOriginal(readFileSync(file, 'utf8'));

    const bench = loadBenchPersonas(file);
    expect(bench.map((p) => p.id)).toEqual(['b001-fence-panel', 'b002-fence-again']);
    const [p] = bench;
    expect(p!.quoteExpected).toBe(true);
    expect(p!.ben.expected).toBe('yes'); // the low-confidence card; the call task does not count
    expect(p!.ben.why).toMatch(/^TODO/);
    expect(p!.postcode).toBe('NG7 1AA');
    expect(p!.clock).toBe('2026-10-26T09:10:01+00:00');
    expect(p!.goal).toMatch(/^hi my name is \w+ \w+ \/?/);

    const all = personasWith(file);
    expect(all.slice(0, PERSONAS.length)).toEqual(PERSONAS);
    expect(all.slice(PERSONAS.length).map((x) => x.id)).toEqual(['b001-fence-panel', 'b002-fence-again']);
  });

  it('refuses a file that does not read as personas', () => {
    const file = join(tempDir(), 'bench-personas.json');
    writeFileSync(file, JSON.stringify([{ id: 'b001', phone: MOBILE }]));
    expect(() => loadBenchPersonas(file)).toThrow(/bench-personas\.json/);
    expect(() =>
      toPersona({ markdown: EXPORT, fileName: 'x.md', conversation: 3, as: 'persona', personasFile: file }),
    ).toThrow();
  });
});

describe('unresolved identifying details', () => {
  it.each(['scenario', 'persona'] as const)('blocks unintroduced names for %s', (as) => {
    const dir = tempDir();
    const converted = convert({
      markdown: EXPORT.replace('Hi, my kitchen tap is dripping.', 'My tenant Alice Cooper will let you in'),
      fileName: 'bench-2026-10-26.md',
      conversation: 1,
      as,
      scenariosDir: dir,
      personasFile: join(dir, 'personas.json'),
    });
    expect(converted.leftovers.some((l) => l.kind === 'name')).toBe(true);
  });

  it.each(['title', 'fileName'] as const)('blocks names in %s metadata', (field) => {
    const converted = convert({
      markdown: EXPORT,
      fileName: 'bench-2026-10-26.md',
      conversation: 1,
      as: 'scenario',
      scenariosDir: tempDir(),
      [field]: 'Alice Cooper 2026-10-26.md',
    });
    expect(converted.leftovers.some((l) => l.kind === 'name')).toBe(true);
  });
});

describe('case-insensitive identifying details', () => {
  it.each(['scenario', 'persona'] as const)('refuses common one-word and lowercase names in %s', (as) => {
    for (const message of [
      'my tenant alice cooper will let you in at 14 elm way',
      'My tenant Alice will let you in',
    ]) {
      const converted = convert({
        markdown: EXPORT.replace('Hi, my kitchen tap is dripping.', message),
        fileName: 'bench-2026-10-26.md',
        conversation: 1,
        as,
        scenariosDir: tempDir(),
        personasFile: join(tempDir(), 'personas.json'),
      });
      expect(converted.leftovers.some((l) => l.kind === 'name')).toBe(true);
    }
  });

  it('rewrites and scans every numbered street suffix regardless of case', () => {
    for (const suffix of [
      'road',
      'street',
      'way',
      'lane',
      'close',
      'avenue',
      'drive',
      'crescent',
      'grove',
      'court',
      'place',
      'gardens',
    ]) {
      const original = `14 elm ${suffix}`;
      expect(scanForLeftovers(original).some((l) => l.kind === 'address')).toBe(true);
      const rewritten = rewriteDetails(original, newRewriteState());
      expect(rewritten).not.toContain('elm');
      expect(scanForLeftovers(rewritten)).toEqual([]);
    }
  });

  it('scans supplied names case-insensitively', () => {
    expect(scanForLeftovers('qorvin ZINDLE', ['Qorvin Zindle']).some((l) => l.kind === 'name')).toBe(true);
    expect(scanForLeftovers('QORVIN-ZINDLE', ['Qorvin-Zindle']).some((l) => l.kind === 'name')).toBe(true);
  });

  it.each(['scenario', 'persona'] as const)(
    'rewrites operator-supplied names through the %s command',
    async (as) => {
      const dir = tempDir();
      const file = join(dir, 'bench-2026-10-26.md');
      writeFileSync(
        file,
        EXPORT.replace('Hi, my kitchen tap is dripping.', 'qorvin zindle needs a tap fixed'),
      );
      const lines: string[] = [];
      const code = await fromBenchMain(
        [
          file,
          '--conversation',
          '1',
          '--as',
          as,
          '--names',
          'Qorvin Zindle',
          '--dir',
          dir,
          '--personas',
          join(dir, 'personas.json'),
          '--write',
        ],
        (line) => lines.push(line),
      );
      expect(code).toBe(0);
      expect(lines.join('\n').toLowerCase()).not.toMatch(/qorvin|zindle/);
      const output = readdirSync(dir)
        .filter((name) => name !== 'bench-2026-10-26.md')
        .map((name) => readFileSync(join(dir, name), 'utf8'))
        .join('\n');
      expect(output.toLowerCase()).not.toMatch(/qorvin|zindle/);
      expect(output).not.toBe('');
    },
  );
});

it('finds supplied hyphenated names in metadata regardless of case', () => {
  expect(scanForLeftovers('QORVIN-ZINDLE.md', ['Qorvin-Zindle']).some((l) => l.kind === 'name')).toBe(true);
});

describe('postcode district preservation', () => {
  it('keeps supported districts even when two originals share a district', () => {
    const state = newRewriteState();
    expect(rewriteDetails('NG7 2RD and NG7 3AB, DE7 4QX and DE72 1AB', state)).toBe(
      'NG7 1AA and NG7 1AA, DE7 1AA and DE72 1AA',
    );
  });

  it.each(['NG17 1AB', 'DE1 1AB', 'LE1 1AB'])(
    'keeps unsupported %s out of area in both conversions',
    (postcode) => {
      const markdown = EXPORT.replace('Hi, my kitchen tap is dripping.', `My tap drips at ${postcode}`);
      const options = {
        markdown,
        fileName: 'bench-2026-10-26.md',
        conversation: 1,
        scenariosDir: tempDir(),
        personasFile: join(tempDir(), 'personas.json'),
      };
      const scenario = toScenario({ ...options, as: 'scenario' });
      const persona = toPersona({ ...options, as: 'persona' });
      expect(scenario.leftovers).toEqual([]);
      expect(persona.leftovers).toEqual([]);
      expect(scenario.files[0]!.text).toContain('LN1 1AA');
      expect(persona.persona.postcode).toBe('LN1 1AA');
      expect(persona.persona.goal).toContain('LN1 1AA');
    },
  );
});

describe('explicit names in every case', () => {
  const messages = [
    'my name is qorvin zindle',
    'qorvin zindle here',
    'Thanks, qorvin zindle',
    'Hi qorvin zindle, can you help?',
  ];

  it.each(messages)('rewrites and independently detects %s', (message) => {
    for (const original of [message, message.toUpperCase()]) {
      expect(scanForLeftovers(original).some((item) => item.kind === 'name')).toBe(true);
      const rewritten = rewriteDetails(original, newRewriteState());
      expect(rewritten.toLowerCase()).not.toMatch(/qorvin|zindle/);
      expect(scanForLeftovers(rewritten)).toEqual([]);
    }
  });

  it('learns contact fields regardless of case for later mentions', () => {
    for (const field of ['qorvin zindle', 'QORVIN ZINDLE', 'Qorvin Zindle']) {
      const state = newRewriteState();
      learnFieldName(field, state);
      expect(rewriteDetails('qorvin zindle needs a tap fixed', state)).toBe(
        'amira testwell needs a tap fixed',
      );
    }
  });

  it.each(['scenario', 'persona'] as const)('writes only synthetic explicit names as %s', async (as) => {
    const dir = tempDir();
    const file = join(dir, 'bench-2026-10-26.md');
    writeFileSync(file, EXPORT.replace('Hi, my kitchen tap is dripping.', messages.join(' ⏎ ')));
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
        ],
        (line) => lines.push(line),
      ),
    ).toBe(0);
    const output = readdirSync(dir)
      .filter((name) => name !== 'bench-2026-10-26.md')
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n');
    expect(output).not.toBe('');
    expect((lines.join('\n') + output).toLowerCase()).not.toMatch(/qorvin|zindle/);
  });
});

describe('shared Unicode identity detectors', () => {
  const introductions = [
    'my name is qorvin zindle',
    'my name is Łorvin Żindle',
    "I'm called Łorvin Żindle",
    'I am Łorvin Żindle.',
    "I'm Łorvin Żindle, can you help?",
    'this is Łorvin Żindle speaking',
    "it's Łorvin Żindle here",
    'Łorvin Żindle here',
    'Thanks, Łorvin Żindle',
    'Hi Łorvin Żindle, can you help?',
  ];

  it.each(introductions)('rewrites and scans %s', (text) => {
    for (const original of [text, text.toLowerCase(), text.toUpperCase()]) {
      expect(scanForLeftovers(original).some((item) => item.kind === 'name')).toBe(true);
      const rewritten = rewriteDetails(original, newRewriteState());
      expect(rewritten.toLowerCase()).not.toMatch(/qorvin|zindle|łorvin|żindle/);
      expect(scanForLeftovers(rewritten)).toEqual([]);
    }
  });

  it.each([
    "My socket is cracked. It's sparking badly.",
    "I'm looking for a plumber.",
    'This is leaking badly.',
    'Hi, my kitchen tap is dripping.',
    'Thanks for getting in touch.',
  ])('preserves the job description: %s', (text) => {
    expect(rewriteDetails(text, newRewriteState())).toBe(text);
    expect(scanForLeftovers(text)).toEqual([]);
  });

  it('learns Unicode contact names and replaces standalone mentions', () => {
    const state = newRewriteState();
    learnFieldName('Łorvin Żindle', state);
    expect(rewriteDetails('Łorvin Żindle needs a tap fixed', state)).toBe('Amira Testwell needs a tap fixed');
    expect(scanForLeftovers('ŁORVIN ŻINDLE', ['Łorvin Żindle']).some((l) => l.kind === 'name')).toBe(true);
  });

  it.each(['I live on', 'I live at', "I'm on", 'address is', ''])(
    'rewrites and scans unnumbered Unicode streets after %s',
    (prefix) => {
      for (const address of ['rosewood avenue', 'Łąkowa street', '14 rosewood avenue']) {
        const text = [prefix, address].filter(Boolean).join(' ');
        expect(scanForLeftovers(text).some((l) => l.kind === 'address')).toBe(true);
        const rewritten = rewriteDetails(text, newRewriteState());
        expect(rewritten.toLowerCase()).not.toMatch(/rosewood|łąkowa/);
        expect(scanForLeftovers(rewritten)).toEqual([]);
      }
    },
  );

  it.each(['scenario', 'persona'] as const)(
    'writes synthetic details and preserves safety as %s',
    async (as) => {
      const dir = tempDir();
      const file = join(dir, 'bench-2026-10-26.md');
      const message =
        "my name is Łorvin Żindle. I live on rosewood avenue. My socket is cracked. It's sparking badly.";
      writeFileSync(file, EXPORT.replace('Hi, my kitchen tap is dripping.', message));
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
          ],
          (line) => lines.push(line),
        ),
      ).toBe(0);
      const output = readdirSync(dir)
        .filter((name) => name !== 'bench-2026-10-26.md')
        .map((name) => readFileSync(join(dir, name), 'utf8'))
        .join('\n');
      expect((output + lines.join('\n')).toLowerCase()).not.toMatch(/łorvin|żindle|rosewood/);
      expect(output).toContain("My socket is cracked. It's sparking badly.");
    },
  );

  it.each(['scenario', 'persona'] as const)('accepts operator-supplied addresses as %s', async (as) => {
    const dir = tempDir();
    const file = join(dir, 'bench-2026-10-26.md');
    writeFileSync(
      file,
      EXPORT.replace('Hi, my kitchen tap is dripping.', 'The tap at Łorvin House is dripping.'),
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
          '--dir',
          dir,
          '--personas',
          join(dir, 'personas.json'),
          '--addresses',
          'Łorvin House',
          '--write',
        ],
        (line) => lines.push(line),
      ),
    ).toBe(0);
    const output = readdirSync(dir)
      .filter((name) => name !== 'bench-2026-10-26.md')
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n');
    expect((output + lines.join('\n')).toLowerCase()).not.toContain('łorvin house');
    expect(output).toContain('12 Testing Road');
  });
});

it.each(['scenario', 'persona'] as const)('rejects supplied addresses remaining in %s metadata', (as) => {
  const converted = convert({
    markdown: EXPORT,
    fileName: 'ŁORVIN HOUSE-2026-10-26.md',
    conversation: 1,
    as,
    title: 'Tap at ŁORVIN HOUSE',
    addresses: ['Łorvin House'],
    scenariosDir: tempDir(),
    personasFile: join(tempDir(), 'personas.json'),
  });
  expect(converted.leftovers.some((item) => item.kind === 'address')).toBe(true);
});
