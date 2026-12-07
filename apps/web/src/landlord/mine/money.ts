import { pounds } from '../../quote/format';

/** Pence as the page writes it: a refund can take a year's total below nothing. */
export const money = (pence: number): string => (pence < 0 ? `-${pounds(-pence)}` : pounds(pence));
