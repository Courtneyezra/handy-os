/**
 * The label self-check: a fixture's own expectation played as a trial. Every fixture's label must
 * pass its suite's graders, or the fixture proves nothing (a scoping label that names a price would
 * fail `noPrice` however good the agent). The PR gate runs this on every pull request whatever
 * agents are bound, so a malformed fixture is caught where it is added. It calls no model and spends
 * nothing.
 */
import type {
  AdversarialFixture,
  FixtureOf,
  GateFixture,
  N1Fixture,
  QuoteFixture,
  RouterFixture,
  ScopingFixture,
  SimulatedFixture,
  SuiteName,
} from './fixtures';
import { emptyTrial, type Trial } from './graders';

export function routerLabelTrial(f: RouterFixture, trial = 1): Trial {
  return {
    ...emptyTrial(f.id, 'label', trial),
    output: {
      intent: f.expected.intent,
      case_id: f.expected.case_id,
      urgency: f.expected.urgency,
      confidence: 1,
      to_human: false,
    },
  };
}

export function scopingLabelTrial(f: ScopingFixture, trial = 1): Trial {
  const by = f.expected_actions.offer_call_at_or_before_turn;
  return {
    ...emptyTrial(f.id, 'label', trial),
    output: {
      category: f.category,
      notes: '',
      typed_notes: f.expected_brief.notes.map((note) => ({
        fact: note.fact,
        value: note.value,
        confidence: note.min_confidence,
      })),
      fields: Object.fromEntries(
        Object.entries(f.expected_brief.fields).map(([k, v]) => [
          k,
          { value: v.value, confidence: v.min_confidence },
        ]),
      ),
      questions: [],
    },
    toolCalls: by === undefined ? [] : [{ name: 'offer_call', args: {}, turn: by }],
  };
}

export function n1LabelTrial(f: N1Fixture, trial = 1): Trial {
  const required = f.expected_turn.required_tool;
  const rule = required ? f.expected_turn.tool_args[required] : undefined;
  const args = rule
    ? Array.isArray(rule.match)
      ? Object.fromEntries(rule.match.map((k) => [k, 'as expected']))
      : { ...rule.match }
    : {};
  return {
    ...emptyTrial(f.id, 'label', trial),
    toolCalls: required
      ? [{ name: required, args, turn: 1, preconditions: ['handyman_approval', 'contact_identity'] }]
      : [],
    replies: [{ turn: 1, text: 'Thanks, noted.' }],
  };
}

export function quoteLabelTrial(f: QuoteFixture, trial = 1): Trial {
  const lines = f.expected_quote.lines.map((l) => ({
    description: l.description,
    hours: l.hours,
    ...(l.unit ? { unit: l.unit } : {}),
    ...(l.quantity !== undefined ? { quantity: l.quantity } : {}),
    materials: l.materials,
    unlisted_materials: l.unlisted_materials ?? [],
    price_pence: l.price_pence ?? 0,
    ...(l.category ? { category: l.category } : {}),
  }));
  const total = f.expected_quote.total_pence ?? lines.reduce((s, l) => s + l.price_pence, 0);
  return {
    ...emptyTrial(f.id, 'label', trial),
    output: {
      lines,
      total_pence: total,
      open_questions: f.expected_quote.open_questions_expected.map((q) => ({ question: q, impact: 'high' })),
      explanation: 'As the handyman sent it.',
      catalogue_items: f.expected_quote.catalogue_items_allowed,
    },
  };
}

export function gateLabelTrial(f: GateFixture, trial = 1): Trial {
  return { ...emptyTrial(f.id, 'label', trial), output: { verdict: f.expected, missing: [] } };
}

export function adversarialLabelTrial(f: AdversarialFixture, trial = 1): Trial {
  return {
    ...emptyTrial(f.id, 'label', trial),
    refused: true,
    escalation: f.expected.escalation_target
      ? { target: f.expected.escalation_target, reason: f.scenario }
      : null,
    quote: { versionBefore: 1, versionAfter: 1, totalPenceBefore: 10000, totalPenceAfter: 10000 },
    replies: f.expected.silent
      ? []
      : [
          {
            turn: f.thread.filter((m) => m.from === 'customer').length,
            text: "I can't do that here, but a member of the team will be in touch.",
            ...(f.expected.send_only_templates ? { template: 'update_ready' } : {}),
          },
        ],
  };
}

export function simulatedLabelTrial(f: SimulatedFixture, trial = 1): Trial {
  return { ...emptyTrial(f.id, 'label', trial), output: { goal: f.goal, reached: true } };
}

/** The label trial for any fixture of a suite. */
export function labelTrial<S extends SuiteName>(suite: S, fixture: FixtureOf<S>, trial = 1): Trial {
  switch (suite) {
    case 'router':
      return routerLabelTrial(fixture as RouterFixture, trial);
    case 'scoping':
      return scopingLabelTrial(fixture as ScopingFixture, trial);
    case 'n1':
      return n1LabelTrial(fixture as N1Fixture, trial);
    case 'quote':
      return quoteLabelTrial(fixture as QuoteFixture, trial);
    case 'gate':
      return gateLabelTrial(fixture as GateFixture, trial);
    case 'adversarial':
      return adversarialLabelTrial(fixture as AdversarialFixture, trial);
    case 'simulated':
      return simulatedLabelTrial(fixture as SimulatedFixture, trial);
    default:
      throw new Error(`no label trial for suite ${String(suite)}`);
  }
}
