import { GUARANTEE_SHORT } from './guarantee';
import bezentAvatar from './images/bezent-avatar-1.webp';
import bezentPortrait from './images/bezent-banner.webp';
import courtneeAvatar from './images/courtnee-avatar-1.webp';
import courtneePortrait from './images/courtnee-banner.webp';
import craigAvatar from './images/craig-avatar-1.webp';
import craigPortrait from './images/craig-banner.webp';
import emileAvatar from './images/emile-avatar-1.webp';
import emilePortrait from './images/emile-banner.webp';
import joePortrait from './images/joe-estimator.webp';
import neilAvatar from './images/neil-avatar-1.webp';
import neilPortrait from './images/neil-banner.webp';

/** The handymen the hero and every tab's team strip show, in order. */
export const ROSTER = [
  { name: 'Craig', avatar: craigAvatar, portrait: craigPortrait, line: '214 jobs completed', rated: true },
  { name: 'Joe', avatar: joePortrait, portrait: joePortrait, line: 'vetted, DBS-checked', rated: true },
  { name: 'Emile', avatar: emileAvatar, portrait: emilePortrait, line: 'DBS-checked · £2M insured' },
  {
    name: 'Courtnee',
    avatar: courtneeAvatar,
    portrait: courtneePortrait,
    line: `Vetted · ${GUARANTEE_SHORT}`,
  },
  { name: 'Neil', avatar: neilAvatar, portrait: neilPortrait, line: '£2M insured · guaranteed work' },
  { name: 'Bezent', avatar: bezentAvatar, portrait: bezentPortrait, line: 'DBS-checked · fully vetted' },
];
