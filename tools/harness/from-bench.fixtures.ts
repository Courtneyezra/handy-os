/** The invented real-looking details the from-bench and save-case tests rewrite, shared so one table owns them. */
// An invented bench export in the real exports' format. Every detail is made up, but looks real:
// the mobile number and email address are built from parts so no file carries them whole.
export const MOBILE = ['07123', '456789'].join(' ');
export const MOBILE_INTL = ['+44', '7123', '456789'].join(' ');
export const LANDLINE = ['0115', '987', '6543'].join(' ');
export const EMAIL = ['sarah.pemberton', 'mailhost.co.uk'].join('@');
export const POSTCODE = 'NG7 2RD';
export const STREET = '14 Elmtree Avenue';
export const NAME = 'Sarah Pemberton';
export const ORIGINALS = [
  MOBILE,
  '07123456789',
  '7123 456789',
  LANDLINE,
  EMAIL,
  POSTCODE,
  'ng7 2rd',
  'Elmtree',
  'Sarah',
  'Pemberton',
  'Bob',
  'b2df7d16',
  '16fc4d2a-6232-4dd8-ac18-e5d9f7c64750',
  'UA_nKFPQRlqopnSV5mfBbA37',
];
