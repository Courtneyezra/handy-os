import type { AgreementClause } from '@handy-os/contracts';

/**
 * The contractor agreement, as the system needs to know it: its versions, and for each the clauses a
 * handyman accepts with it. What is here is what each clause must secure, not its wording; the
 * wording is the employment lawyer's and the tax adviser's to settle.
 */
export interface AgreementVersion {
  readonly version: number;
  /** The UK date this version came into use. */
  readonly effectiveFrom: string;
  readonly clauses: Readonly<Record<AgreementClause, string>>;
}

/** Who pays a substitute or a helper, and what a substitute must pass before he is sent. */
export const SUBSTITUTE_TERMS = {
  /** The same checks the handyman himself passed. */
  substituteChecks: ['insurance', 'identity'],
  paidBy: 'contractor',
} as const;

export const CONTRACTOR_AGREEMENT_VERSIONS: readonly AgreementVersion[] = [
  {
    version: 1,
    effectiveFrom: '2026-10-06',
    clauses: {
      statements:
        'The business produces a statement for each job at sign-off, a payment and deduction statement for each tax month and a summary for each tax year. The handyman accepts them as his record of income, raises no invoice of his own for that work, and may dispute a statement.',
      self_billing:
        'If the handyman is VAT registered, the business raises his VAT invoices for him under a separate self-billing agreement with a start date and a yearly review. He raises none of his own for those jobs, accepts the ones raised, and tells the business at once if his VAT registration changes.',
      substitute_or_helper:
        'The handyman may send a substitute in his place or bring a helper. A substitute must first pass the same insurance and identity checks the handyman passed. The handyman pays his substitute or helper himself and remains answerable for the work.',
    },
  },
];

export const CURRENT_AGREEMENT_VERSION = CONTRACTOR_AGREEMENT_VERSIONS.at(-1)!;

export const agreementVersion = (version: number): AgreementVersion | undefined =>
  CONTRACTOR_AGREEMENT_VERSIONS.find((v) => v.version === version);
