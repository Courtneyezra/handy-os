/**
 * What Handy's record can answer of the rental database's questions about one home, in the words a
 * landlord copies into the service. The questions are Schedule 3 of the Private Rented Sector
 * Database Regulations 2026; Handy answers only those a paper or the landlord's own word backs, and
 * leaves the rest (rent, occupants, ownership, furnishing) to the landlord. A date is printed as it
 * was typed in, never read from a file.
 */

export type RentalPaperKind = 'gas_safety' | 'electrical' | 'energy' | 'licence';

/** The paper of each kind that runs out last. */
export interface RentalPaper {
  kind: RentalPaperKind;
  dueOn: string;
  issuedOn: string | null;
  reference: string | null;
  givenToTenant: boolean | null;
}

export interface RentalHome {
  address: string;
  /** What the property record says the dwelling is, as written. */
  dwellingType: string | null;
  bedrooms: number | null;
  noGas: boolean;
  /** Whether a tenant lives there now. */
  let: boolean;
  papers: readonly RentalPaper[];
}

export interface RentalAnswerRow {
  id:
    | 'address'
    | 'dwelling_type'
    | 'bedrooms'
    | 'let'
    | 'gas'
    | 'electrical'
    | 'epc_reference'
    | 'epc_given'
    | 'licence';
  question: string;
  answer: string | null;
  /** What to add to the record when there is no answer yet. */
  missing: string | null;
  /** Where the answer came from: a paper, with its date where that helps. Null for the home's own facts. */
  source: string | null;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** `2027-02-15` as `15 February 2027`. */
export const rentalDate = (day: string): string => {
  const [year, month, date] = day.split('-').map(Number);
  return `${date} ${MONTHS[month! - 1]} ${year}`;
};

export function rentalAnswers(home: RentalHome): RentalAnswerRow[] {
  const paper = (kind: RentalPaperKind) => home.papers.find((each) => each.kind === kind);
  const gas = paper('gas_safety');
  const electrical = paper('electrical');
  const energy = paper('energy');
  const licence = paper('licence');
  const row = (
    id: RentalAnswerRow['id'],
    question: string,
    answer: string | null,
    missing: string,
    source: string | null = null,
  ): RentalAnswerRow => ({
    id,
    question,
    answer,
    missing: answer === null ? missing : null,
    source: answer === null ? null : source,
  });

  return [
    row('address', 'Address of the dwelling', home.address, ''),
    row(
      'dwelling_type',
      'Dwelling type',
      home.dwellingType,
      'Handy does not hold the dwelling type yet. Tell us and we will add it.',
    ),
    row(
      'bedrooms',
      'Number of bedrooms',
      home.bedrooms === null ? null : String(home.bedrooms),
      'Add the number of bedrooms.',
    ),
    row('let', 'Whether the dwelling is currently let', home.let ? 'Yes' : 'No', ''),
    row(
      'gas',
      'Gas safety record issue date',
      home.noGas ? 'No gas supply' : gas?.issuedOn ? rentalDate(gas.issuedOn) : null,
      gas
        ? 'Add the issue date printed on the gas safety record.'
        : 'Add the gas safety record, or say the home has no gas supply.',
      home.noGas ? null : 'Gas safety record',
    ),
    row(
      'electrical',
      'Electrical report expiry date',
      electrical ? rentalDate(electrical.dueOn) : null,
      'Add the electrical safety report.',
      'Electrical safety report',
    ),
    row(
      'epc_reference',
      'Energy certificate reference',
      energy?.reference ?? null,
      energy ? 'Add the reference printed on the energy certificate.' : 'Add the energy certificate.',
      'Energy certificate',
    ),
    row(
      'epc_given',
      'Energy certificate given to the tenant',
      energy?.givenToTenant == null ? null : energy.givenToTenant ? 'Yes' : 'No',
      'Say whether the tenant was given the energy certificate.',
      'Energy certificate',
    ),
    row(
      'licence',
      'Council licence number',
      licence?.reference ?? null,
      'Add the licence if the council requires one for this home. If it needs none, leave it.',
      licence ? `Council licence, runs out ${rentalDate(licence.dueOn)}` : null,
    ),
  ];
}
