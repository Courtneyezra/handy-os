/** The one way a landlord picks a visit's day: their page and the chat both book through it. */
import type { Actor } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import {
  bookHomeVisit,
  homeVisitById,
  HomeVisitNotFoundError,
  HomeVisitRefused,
  homeVisitPaidFor,
  type HomeVisitRow,
} from '@handy-os/scheduling';

/** The visit, once it is this landlord's own and its month of the plan is paid. */
export async function ownBookableVisit(
  scope: BusinessScope,
  landlordId: string,
  visitId: string,
): Promise<HomeVisitRow> {
  const visit = await homeVisitById(scope, visitId);
  if (visit?.landlordId !== landlordId) throw new HomeVisitNotFoundError();
  if (visit.status === 'planned' && !(await homeVisitPaidFor(scope, visit)))
    throw new HomeVisitRefused('not_open');
  return visit;
}

export async function bookOwnHomeVisit(
  scope: BusinessScope,
  input: { landlordId: string; visitId: string; day: string; slot: 'am' | 'pm'; by: Actor },
  now: Date,
): Promise<void> {
  const { landlordId, ...booking } = input;
  await ownBookableVisit(scope, landlordId, input.visitId);
  await bookHomeVisit(scope, booking, now);
}
