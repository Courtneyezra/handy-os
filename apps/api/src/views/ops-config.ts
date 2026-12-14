/**
 * The ops console's config viewers (WP9): what the agents and the gate are configured with, read
 * only. Prompts, taxonomies, the facts file, discount tiers and state config are data in the
 * repository, reviewed like code (docs/handover/README.md, rule 7), so the console shows them and
 * does not edit them. The founder changes the founder settings (the discount tiers among them) on the
 * settings page, through a preview, as rule 7's exception allows; the console shows the effective value.
 *
 * The approved templates are on main: the registry in @handy-os/contracts, with the ContentSid each
 * resolves to for this business (`comms.approved_templates` overrides, as the gate reads them). The
 * discount tiers use the effective configuration from @handy-os/quoting; the taxonomy comes from
 * @handy-os/contracts with its draft status preserved. Other sections remain unavailable in this
 * viewer and name their owning work package.
 * The remaining sources depend on other work packages and open questions in PRD.md section 11.
 */
import {
  APPROVED_TEMPLATE_SETTING,
  APPROVED_TEMPLATES,
  CONTENT_SID,
  PROPOSED_TEMPLATES,
  GATE_TAXONOMY,
  type OpsConfigSection,
  type OpsConfigView,
  type OpsTemplate,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { loadStateConfig } from '@handy-os/desk';
import { loadFlexConfig } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';

/** Unwired viewer sections, their owners, and their displayed availability explanations. */
export const PENDING_CONFIG: ReadonlyArray<
  Omit<OpsConfigSection, 'available' | 'source' | 'templates' | 'discountTiers'>
> = [
  {
    key: 'facts',
    title: 'Business facts',
    owner: 'WP3 (packages/agents)',
    reason:
      'Not on main yet: WP3 adds the facts file; its approved answers are an open question (PRD.md section 11). The eval harness’s invented sheet is not an approved answer and is not shown.',
  },
];

/** The slot names of a template, in slot order: `{{1}}` first. */
const slotsOf = (variables: Readonly<Record<string, string>>) =>
  Object.entries(variables)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, name]) => name);

/** A business's ContentSid for a purpose: its own override when it names a valid one. */
function overrideOf(overrides: Record<string, unknown>, purpose: string): string | null {
  const value = overrides[purpose];
  const id =
    typeof value === 'string'
      ? value
      : value && typeof value === 'object' && 'id' in value && typeof value.id === 'string'
        ? value.id
        : null;
  return id && CONTENT_SID.test(id) ? id : null;
}

export async function opsConfig(scope: BusinessScope): Promise<OpsConfigView> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        eq(schema.settings.key, APPROVED_TEMPLATE_SETTING),
      ),
    );
  const overrides =
    row?.value && typeof row.value === 'object' && !Array.isArray(row.value)
      ? (row.value as Record<string, unknown>)
      : {};
  const templates: OpsTemplate[] = Object.entries(APPROVED_TEMPLATES)
    .map(([purpose, template]) => {
      const own = overrideOf(overrides, purpose);
      return {
        purpose,
        category: template.category,
        body: template.body,
        slots: slotsOf(template.variables),
        contentSid: own ?? template.id,
        overridden: own !== null && own !== template.id,
      };
    })
    .sort((a, b) => a.purpose.localeCompare(b.purpose));
  // Proposed copy waits on Twilio's approval: shown with no ContentSid until the business's setting
  // marks it approved with one, so a template nothing can send yet is visible here, not on Ben's desk.
  const proposed: OpsTemplate[] = Object.entries(PROPOSED_TEMPLATES)
    .map(([purpose, template]) => {
      const own = overrides[purpose];
      const approved =
        own && typeof own === 'object' && 'approved' in own && own.approved === true
          ? overrideOf(overrides, purpose)
          : null;
      return {
        purpose,
        category: template.category,
        body: template.body,
        slots: slotsOf(template.variables),
        contentSid: approved,
        overridden: approved !== null,
      };
    })
    .sort((a, b) => a.purpose.localeCompare(b.purpose));
  return {
    sections: [
      {
        key: 'templates',
        title: 'Approved templates',
        owner: 'The outbound gate (packages/comms)',
        available: true,
        reason: null,
        source: `packages/contracts/src/approved-templates.ts, with the business's ${APPROVED_TEMPLATE_SETTING} setting`,
        templates: [...templates, ...proposed],
      },
      {
        key: 'discount_tiers',
        title: 'Flex discount tiers',
        owner: 'WP5',
        available: true,
        reason: null,
        source: 'packages/quoting/flex-tiers.json, with the business’s quoting.flex_tiers setting',
        discountTiers: await loadFlexConfig(scope),
      },
      {
        key: 'taxonomy',
        title: 'Category taxonomy',
        owner: 'The gate (packages/contracts)',
        available: true,
        reason: null,
        source: 'packages/contracts/src/gate-taxonomy.json',
        taxonomy: GATE_TAXONOMY,
      },
      {
        key: 'state_config',
        title: 'State config',
        owner: 'WP3 (packages/agents)',
        available: true,
        reason: null,
        source: 'state_config table, synced from packages/agents/src/skills (the skill folders)',
        stateConfig: [...(await loadStateConfig(scope)).values()],
      },
      ...PENDING_CONFIG.map((section) => ({ ...section, available: false, source: null })),
    ],
  };
}
