import type { PayoutBlocker } from './payout-rules';

/** A money rule refused the request. Each rule has its own error so a caller can tell them apart. */
export class MoneyRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class NotFoundError extends MoneyRuleError {
  constructor(what: string, id: string) {
    super(`no ${what} ${id} in this business`);
  }
}

export class InvalidLinesError extends MoneyRuleError {}

/**
 * The job's customer has started paying: the provider has been asked for that payment, so no other
 * date or way to pay is opened until it is paid, refused, cancelled, or its window ends.
 */
export class PaymentInProgressError extends MoneyRuleError {
  constructor(jobId: string) {
    super(`job ${jobId} has a payment in progress`);
  }
}

/** The job already has an invoice. Accepted extra work extends that invoice; a second one is refused. */
export class InvoiceExistsError extends MoneyRuleError {
  constructor(jobId: string) {
    super(`job ${jobId} already has an invoice`);
  }
}

/** Accepted work would bring the invoice below what the customer has already paid. */
export class TotalBelowPaidError extends MoneyRuleError {
  constructor(
    invoiceId: string,
    readonly proposedTotalPence: number,
    readonly paidPence: number,
  ) {
    super(`accepted work cannot take invoice ${invoiceId} below what the customer has already paid`);
  }
}

export class InvoiceNotOpenError extends MoneyRuleError {
  constructor(invoiceId: string, status: string) {
    super(`invoice ${invoiceId} is ${status}: it takes no payment`);
  }
}

export class OverpaymentError extends MoneyRuleError {
  constructor(amountPence: number, outstandingPence: number) {
    super(`a payment of ${amountPence} pence is more than the ${outstandingPence} pence outstanding`);
  }
}

/** The provider's reference was already recorded, for a different invoice or amount. */
export class PaymentMismatchError extends MoneyRuleError {
  constructor(provider: string, reference: string) {
    super(`payment ${provider}:${reference} is already recorded with a different invoice or amount`);
  }
}

/** The job is not signed off: the payout waits on completion photos and the customer's balance. */
export class PayoutNotDueError extends MoneyRuleError {
  constructor(readonly blockers: readonly PayoutBlocker[]) {
    super(`the payout is not due yet: ${blockers.join(', ')}`);
  }
}

export class NotAssignedError extends MoneyRuleError {
  constructor(jobId: string, partyId: string) {
    super(`party ${partyId} was never assigned to job ${jobId}, or has been released from it`);
  }
}

/** The handyman has no tax standing on record, so what to withhold from him is not known. */
export class TaxProfileRequiredError extends MoneyRuleError {
  constructor(partyId: string) {
    super(`party ${partyId} has no tax profile: verify him with HMRC before paying him`);
  }
}

/**
 * No verification record: HMRC has not been asked about him, or its answer was never recorded.
 * Nothing is paid to a handyman without one (PRD requirement 24).
 */
export class CisVerificationRequiredError extends MoneyRuleError {
  constructor(partyId: string) {
    super(
      `party ${partyId} has no verification record: verify him with HMRC and record the answer before paying him`,
    );
  }
}

/** The handyman has not accepted an agreement that lets the business produce his paperwork. */
export class AgreementRequiredError extends MoneyRuleError {
  constructor(partyId: string, clause: string) {
    super(`party ${partyId} has not accepted a contractor agreement with the ${clause} clause`);
  }
}

/** A self-billed invoice needs a self-billing agreement in force on the day. */
export class SelfBillingAgreementRequiredError extends MoneyRuleError {
  constructor(partyId: string, on: string) {
    super(`party ${partyId} has no self-billing agreement in force on ${on}`);
  }
}

/** The balance is invoiced when the work is finished, and this job is not at that point. */
export class JobNotCompletableError extends MoneyRuleError {
  constructor(jobId: string, stage: string) {
    super(`job ${jobId} is ${stage}: the balance is invoiced when the work is finished`);
  }
}

/** Sign-off closes a finished job. The balance invoice has to have been presented first. */
export class JobNotDoneError extends MoneyRuleError {
  constructor(jobId: string, stage: string) {
    super(`job ${jobId} is ${stage}: it is signed off once the work is done`);
  }
}

/** A payout needs completion photos, and so does presenting the balance. */
export class NoCompletionPhotoError extends MoneyRuleError {
  constructor(jobId: string) {
    super(`job ${jobId} has no completion photo`);
  }
}

/**
 * A booking needs the job's postcode from scoping, for the service area. Nothing is paid for a job
 * that has none: it never came through scoping, and the page asks the customer to message us.
 */
export class ServicePostcodeRequiredError extends MoneyRuleError {
  constructor(jobId: string) {
    super(`job ${jobId} needs its postcode before it is booked`);
  }
}

/** Closing records the job on its property, so a job with no property cannot be closed. */
export class ServiceAddressRequiredError extends MoneyRuleError {
  constructor(jobId: string) {
    super(`job ${jobId} needs a full service address before billing`);
  }
}

export class JobHasNoPropertyError extends MoneyRuleError {
  constructor(jobId: string) {
    super(`job ${jobId} has no property: a finished job is recorded on the property it was done at`);
  }
}

/** The provider has not been asked for this balance, so there is nothing to settle. */
export class BalanceNotRequestedError extends MoneyRuleError {
  constructor(invoiceId: string) {
    super(`invoice ${invoiceId} has no balance payment to settle`);
  }
}

/** A document cannot be produced because something it must show is not on record. */
export class MissingDocumentFactError extends MoneyRuleError {
  constructor(document: string, fact: string) {
    super(`the ${document} must show ${fact}, which is not on record`);
  }
}
