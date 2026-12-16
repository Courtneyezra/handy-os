/**
 * A job's parts by merchant. The handyman reads which branch to call at and what to ask for, by name,
 * quantity and item number: no cost is sent to him. Ben's job page adds the cost before VAT beside what
 * the quote allowed, and the gap. Nothing here orders or pays: it is a list.
 */
import type { DeskSupplierOrders, PartsByMerchant } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Card } from '@handy-os/ui';
import { Link } from 'wouter';
import { dayWords } from '../lib/format';
import { Section } from '../ui/chrome';

function Branch({ branch }: { branch: PartsByMerchant['branch'] }) {
  return branch ? (
    <span className="hs-tiny hs-mut">
      {branch.name}, {branch.postcode}, opens {branch.opensAt}
    </span>
  ) : (
    <span className="hs-tiny hs-mut">No branch is open by your start: ask the desk</span>
  );
}

export function SupplierParts({ parts }: { parts: PartsByMerchant[] }) {
  return (
    <Section title="Parts to collect" count={parts.length} about="By merchant, on your way to the first job">
      {parts.map((order) => (
        <Card key={order.merchant} className="hs-stack">
          <div className="hs-row hs-sp">
            <b>{order.merchantName}</b>
            <span className="hs-tiny hs-mut">{dayWords(new Date(`${order.day}T12:00:00Z`))}</span>
          </div>
          <Branch branch={order.branch} />
          <ul>
            {order.items.map((item) => (
              <li key={item.itemNumber} className="hs-row hs-sp">
                <span>
                  {item.quantity} × {item.name}
                </span>
                <span className="hs-tiny hs-mut">Item {item.itemNumber}</span>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </Section>
  );
}

/** Ben's page: each list with its cost before VAT, the quote's allowance and the gap. */
export function SupplierCosting({ orders }: { orders: DeskSupplierOrders }) {
  const gap = (pence: number) =>
    pence > 0
      ? `${formatPence(pence)} over`
      : pence < 0
        ? `${formatPence(-pence)} under`
        : 'on the allowance';
  return (
    <Section title="Parts by merchant" about="Cost before VAT, against the quote's allowance">
      {orders.orders.map((order) => (
        <Card key={order.id} className="hs-stack">
          <div className="hs-row hs-sp">
            <b>{order.merchantName}</b>
            <span className="hs-tiny hs-mut">
              {order.branch
                ? `${order.branch.name}, ${order.branch.postcode}`
                : 'No branch open by his start'}
            </span>
          </div>
          <ul>
            {order.lines.map((line) => (
              <li key={line.itemNumber} className="hs-row hs-sp">
                <span>
                  {line.quantity} × {line.name} <span className="hs-tiny hs-mut">item {line.itemNumber}</span>
                </span>
                <span>
                  {formatPence(line.costPence)}
                  <span className="hs-tiny hs-mut"> of {formatPence(line.allowancePence)} allowed</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="hs-tiny hs-mut">
            Cost {formatPence(order.costPence)}, allowance {formatPence(order.allowancePence)}:{' '}
            {gap(order.gapPence)}
          </p>
        </Card>
      ))}
      <p>
        <b>Cost</b> {formatPence(orders.costPence)} · <b>Allowance</b> {formatPence(orders.allowancePence)} ·{' '}
        <b>Gap</b> {gap(orders.gapPence)}. The customer's price does not change.{' '}
        <Link href="/desk/merchants">Merchant branches</Link>
      </p>
    </Section>
  );
}
