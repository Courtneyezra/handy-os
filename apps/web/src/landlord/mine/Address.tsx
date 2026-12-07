const POSTCODE = /^(.*?)([A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2})$/;

/** An address that a narrow screen never breaks inside its postcode. */
export function Address({ address }: { address: string }) {
  const [, before, postcode] = POSTCODE.exec(address) ?? [];
  if (!postcode) return address;
  return (
    <>
      {before}
      <span className="hs-mine-postcode">{postcode}</span>
    </>
  );
}
