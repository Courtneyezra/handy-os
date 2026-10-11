/** The thin completion check is deterministic: no model or money approval is needed. */
export function validateCompletion(input: {
  handymanSigned: boolean;
  customerSigned: boolean;
  customerHappy: boolean;
  openExceptions: number;
  evidenceFailures: readonly string[];
}): { passed: boolean; failures: string[] } {
  const failures = [...input.evidenceFailures];
  if (!input.handymanSigned) failures.push('handyman_sign_off');
  if (!input.customerSigned) failures.push('customer_sign_off');
  if (!input.customerHappy) failures.push('customer_not_happy');
  if (input.openExceptions > 0) failures.push('open_exceptions');
  return { passed: failures.length === 0, failures };
}
