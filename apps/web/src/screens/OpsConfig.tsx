/**
 * The config the agents and the gate run on, read only: config is data in the repository, reviewed
 * like code (docs/handover/README.md, rule 7), so it is changed in a pull request, not here, save the
 * founder settings, which the founder changes on the settings page through a preview. A section whose
 * source is not on main yet names the work package that owns it.
 */
import type { OpsConfigSection } from '@handy-os/contracts';
import { Chip } from '@handy-os/ui';
import { useRoute } from '../api/hooks';
import { Muted, PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

function Templates({ section }: { section: OpsConfigSection }) {
  return (
    <ul aria-label="Approved templates" className="hs-stack">
      {(section.templates ?? []).map((template) => (
        <li key={template.purpose} aria-label={template.purpose}>
          <div className="hs-row hs-sp">
            <b>{template.purpose}</b>
            <Chip tone={template.category === 'marketing' ? 'a' : 's'}>{template.category}</Chip>
          </div>
          <p>{template.body}</p>
          <Muted>
            Slots: {template.slots.length ? template.slots.join(', ') : 'none'} ·{' '}
            {template.contentSid ?? 'not yet approved in Twilio: nothing sends it'}
            {template.overridden ? ' (this business’s own)' : ''}
          </Muted>
        </li>
      ))}
    </ul>
  );
}

export function OpsConfig() {
  const view = useRoute('opsConfig');
  if (view.isPending) return <Loading label="Loading the config" />;
  if (view.isError) return <Failed what="the config" onRetry={() => void view.refetch()} />;
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Config"
        about="Read only. A change is a reviewed pull request, and runs the eval suites."
      />
      {view.data.sections.map((section) => (
        <section key={section.key} aria-label={section.title} className="hs-card hs-stack">
          <div className="hs-row hs-sp">
            <h2 className="hs-big">{section.title}</h2>
            <Chip tone={section.available ? 's' : 'a'}>
              {section.available ? 'On main' : `Owned by ${section.owner}`}
            </Chip>
          </div>
          {section.source ? <Muted>{section.source}</Muted> : null}
          {section.reason ? <p>{section.reason}</p> : null}
          {section.key === 'discount_tiers' && section.available && section.discountTiers ? (
            <div className="hs-stack">
              <Muted>
                Round discounted prices to whole pounds:{' '}
                {section.discountTiers.roundToWholePounds ? 'Yes' : 'No'}
              </Muted>
              <ul aria-label="Discount tiers" className="hs-stack">
                {section.discountTiers.tiers.map((tier) => (
                  <li key={tier.tier} aria-label={tier.label}>
                    <b>{tier.label}</b>
                    {tier.popular ? ' · Most popular' : ''}
                    <p>{tier.summary}</p>
                    <Muted>
                      {tier.discountBps / 100}% discount · {tier.windowDays} day window · {tier.horizonDays}{' '}
                      day horizon · {tier.chooser.replaceAll('_', ' ')} · up to {tier.maxDates} dates ·{' '}
                      {tier.confirmNoticeHours} hours confirmation notice
                    </Muted>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {section.available && section.taxonomy ? (
            <div className="hs-stack">
              <Chip tone={section.taxonomy.status === 'draft' ? 'a' : 's'}>
                {section.taxonomy.status === 'draft' ? 'Draft' : 'Confirmed'}
              </Chip>
              <p>{section.taxonomy.note}</p>
              <Muted>
                Version {section.taxonomy.version} · Question budget: {section.taxonomy.questionBudget}
                {' · '}Reopen impacts: {section.taxonomy.reopenImpacts.join(', ')}
                {' · '}Reopen confidence threshold: {section.taxonomy.reopenMinConfidence}
                {' · '}Minor edit maximum total change: {section.taxonomy.minorEditMaxTotalChange * 100}%
              </Muted>
              <ul aria-label="Taxonomy categories" className="hs-stack">
                {section.taxonomy.categories.map((category) => (
                  <li key={category.id} aria-label={category.label}>
                    <b>{category.label}</b>
                    <Muted>
                      {category.id} · Pricing category: {category.jobCategory}
                    </Muted>
                    <ul aria-label="Required fields">
                      {category.fields.map((field) => (
                        <li key={field.key}>
                          {field.label} ({field.key}) · Evidence: {field.evidence}
                          {' · '}Minimum confidence: {field.minConfidence}
                          {field.assume ? ` · Not asked; the quote says: ${field.assume}` : null}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {section.key === 'templates' && section.available ? <Templates section={section} /> : null}
        </section>
      ))}
    </div>
  );
}
