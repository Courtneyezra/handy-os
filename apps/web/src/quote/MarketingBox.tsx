/**
 * The unticked box that asks for offers and news from the business. Never ticked for the customer;
 * the page draws none where a payer is named apart from the customer, since a payer cannot opt the
 * job's contact in.
 */
export function MarketingBox({
  business,
  checked,
  onChange,
  className,
  inputClassName,
}: {
  business: string;
  checked: boolean;
  onChange: (ticked: boolean) => void;
  className: string;
  inputClassName?: string;
}) {
  return (
    <label className={className}>
      <input
        type="checkbox"
        {...(inputClassName ? { className: inputClassName } : {})}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>Send me offers and news from {business}. You can stop any time by replying STOP.</span>
    </label>
  );
}
