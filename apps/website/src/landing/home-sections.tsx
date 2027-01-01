import {
  AlertCircle,
  ArrowRight,
  CheckCircle,
  Clock,
  Droplets,
  Hammer,
  MapPin,
  Package,
  Paintbrush,
  Phone,
  Shield,
  Star,
  Wrench,
} from 'lucide-react';
import type { City } from './config';
import { useLanding, whatsappUrl } from './context';
import { GUARANTEE_SHORT } from './guarantee';
import afterPhoto from './images/after.webp';
import beforePhoto from './images/before.webp';
import bathroom from './images/craig-bathroom.webp';
import flatpack from './images/craig-flatpack.webp';
import light from './images/craig-light.webp';
import tiling from './images/craig-tiling.webp';
import joeLatestJob from './images/joe-latest-job.webp';
import crack from './images/pain-crack.webp';
import deck from './images/pain-deck.webp';
import gutter from './images/pain-gutter-broken.webp';
import hole from './images/pain-hole.webp';
import mould from './images/pain-mould.webp';
import roof from './images/pain-roof.webp';
import sander from './images/work-sander.webp';
import { LatestJobVideo } from './latest-job-video';
import { GoogleIcon, QuoteLink, Stars, WhatsAppIcon, reviewSummary } from './parts';
import { TeamCarousel } from './team-carousel';

const AMBER_BUTTON = 'bg-amber-400 hover:bg-amber-500 text-slate-900';

/** What the two cities' pages word differently. */
const WORDS: Record<City, { interested: string; emergency: string; promises: string }> = {
  nottingham: {
    interested: '',
    emergency: 'I need emergency handyman service',
    promises: 'The reasons 300+ Nottingham homeowners called us back.',
  },
  derby: {
    interested: ' - Derby',
    emergency: 'I need emergency handyman service in Derby',
    promises: 'The reasons 300+ homeowners keep calling us back.',
  },
};

const RECENT_WORK = [
  { image: bathroom, label: 'Bathroom reseal' },
  { image: tiling, label: 'Tiling' },
  { image: light, label: 'Light fitting' },
  { image: flatpack, label: 'Flat-pack build' },
];

export function TeamSection() {
  return (
    <section id="team" className="bg-slate-800 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-10 lg:mb-14">
          <p className="text-amber-400 font-bold uppercase tracking-[0.14em] text-xs md:text-sm mb-3">
            Meet your handymen
          </p>
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-4">
            The people who <span className="text-amber-400">do your job</span>
          </h2>
          <p className="text-white/60 text-lg max-w-2xl mx-auto font-medium">
            Not a faceless call centre. Real, vetted local pros who turn up when we say and stand behind the
            work.
          </p>
        </div>

        <TeamCarousel />

        <div className="max-w-4xl mx-auto">
          <div className="flex flex-wrap justify-center gap-2.5 mb-8">
            {['DBS-checked', '£2M insured', GUARANTEE_SHORT].map((badge) => (
              <span
                key={badge}
                className="inline-flex items-center gap-1.5 rounded-full bg-slate-700/70 border border-slate-600 px-3.5 py-1.5 text-sm font-medium text-white/90"
              >
                <CheckCircle className="w-4 h-4 text-amber-400" /> {badge}
              </span>
            ))}
          </div>
          <p className="text-white/50 text-xs font-bold uppercase tracking-wider mb-3 text-center">
            Recent work
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {RECENT_WORK.map((work) => (
              <div key={work.label} className="relative rounded-xl overflow-hidden aspect-square">
                <img
                  src={work.image}
                  alt={work.label}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-900/80 to-transparent p-2">
                  <span className="text-white text-[11px] font-medium leading-tight">{work.label}</span>
                </div>
              </div>
            ))}
          </div>
          <p className="text-white/40 text-sm mt-6 text-center">
            Craig and Joe lead a growing team of vetted local pros. Bigger jobs get the right hands, always
            DBS-checked and insured.
          </p>
        </div>
      </div>
    </section>
  );
}

const PROBLEMS = [
  { image: hole, question: 'Hole in the wall?' },
  { image: deck, question: 'Decking gone rotten?' },
  { image: mould, question: 'Black mould spreading?' },
  { image: crack, question: 'Cracks in the plaster?' },
  { image: roof, question: 'Flat roof rotting?' },
  { image: gutter, question: 'Gutter hanging off?' },
];

export function ProblemsSection() {
  const { city, cityName } = useLanding();
  const derby = city === 'derby';
  const chips = [
    derby ? { Icon: Wrench, label: 'Period floor restoration' } : { Icon: MapPin, label: cityName },
    { Icon: Clock, label: '2 days, start to finish' },
    { Icon: Shield, label: 'Insured & DBS-checked' },
  ];
  return (
    <section className="bg-white px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-10 lg:mb-14 max-w-2xl mx-auto">
          <p className="text-amber-500 font-bold uppercase tracking-[0.14em] text-xs md:text-sm mb-3">
            Send us a photo
          </p>
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-slate-900 leading-[1.1] mb-4">
            Whatever's up, <span className="text-amber-500">we've sorted it before.</span>
          </h2>
          <p className="text-slate-600 text-lg font-medium">
            These are the real jobs {cityName} texts us every week. Snap a photo or a quick video and we'll
            send a fixed price back in minutes.
          </p>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 md:gap-5">
          {PROBLEMS.map((problem) => (
            <div key={problem.question} className="relative rounded-2xl overflow-hidden aspect-square group">
              <img
                src={problem.image}
                alt={problem.question}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
              />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 p-4 bg-gradient-to-t from-slate-900/85 via-slate-900/10 to-transparent z-10">
                <p className="text-white font-bold text-base md:text-lg leading-tight">{problem.question}</p>
                <span className="inline-flex items-center gap-1 mt-1.5 text-[#a3d65f] text-xs font-bold uppercase tracking-wide">
                  <CheckCircle className="w-3.5 h-3.5" /> We sort it
                </span>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-14 lg:mt-20 rounded-[28px] bg-[#1D2D3D] overflow-hidden shadow-2xl">
          <div className="grid lg:grid-cols-2 items-stretch">
            <div className="relative aspect-square min-h-[340px] lg:aspect-auto lg:min-h-[460px] bg-slate-900">
              <LatestJobVideo poster={derby ? sander : joeLatestJob} />
            </div>
            <div className="p-7 sm:p-10 lg:p-12 flex flex-col justify-center">
              <p className="text-amber-400 font-bold uppercase tracking-[0.14em] text-xs md:text-sm mb-3">
                Our latest job
              </p>
              <h3 className="text-2xl md:text-3xl lg:text-4xl font-bold text-white leading-[1.12] mb-4">
                A tired floor, <span className="text-amber-400">brought back to life.</span>
              </h3>
              <p className="text-white/70 text-base md:text-lg leading-relaxed mb-6">
                Craig, Joe and the team stripped this period floor back to bare timber and restored it in two
                days. Whatever your job, big or small, we sort it the same way.
              </p>
              <div className="flex flex-wrap gap-2.5 mb-8">
                {chips.map(({ Icon, label }) => (
                  <span
                    key={label}
                    className="inline-flex items-center gap-1.5 rounded-full bg-white/10 border border-white/15 px-3.5 py-1.5 text-sm font-medium text-white/90"
                  >
                    <Icon className="w-4 h-4 text-amber-400" />
                    {label}
                  </span>
                ))}
              </div>
              <QuoteLink className={`w-full sm:w-auto px-9 py-6 ${AMBER_BUTTON}`}>
                Get your fixed price
              </QuoteLink>
              <p className="text-white/40 text-sm mt-3">Photo or video. Fixed price back in minutes.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

const EMERGENCIES = [
  ['Water Leaks', 'Burst pipes, ceiling leaks'],
  ['Electrical Issues', 'Power outages, faults'],
  ['Security Repairs', 'Broken locks, doors'],
  ['Heating Failures', 'Boiler issues (winter)'],
];

export function EmergencySection() {
  const { city, phoneE164, whatsappDigits } = useLanding();
  return (
    <section className="bg-red-500 px-4 lg:px-8 py-12 lg:py-16">
      <div className="max-w-7xl mx-auto">
        <div className="grid lg:grid-cols-2 gap-8 items-center">
          <div className="text-center lg:text-left">
            <div className="inline-flex items-center gap-2 bg-white/20 px-4 py-2 rounded-full mb-4">
              <AlertCircle className="w-5 h-5 text-white" />
              <span className="text-white font-bold text-sm">URGENT REPAIRS</span>
            </div>
            <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-4">
              Emergency Service Available
            </h2>
            <p className="text-white/90 text-lg mb-6">
              Leaks, electrical faults, or security issues? We offer same-day emergency service for urgent
              repairs that can't wait.
            </p>
            <div className="flex flex-col sm:flex-row gap-4 justify-center lg:justify-start">
              <a
                href={`tel:${phoneE164}`}
                className="flex items-center justify-center gap-2 px-8 py-4 bg-white text-red-600 hover:bg-slate-100 font-bold rounded-full text-lg transition-colors"
              >
                <Phone className="w-5 h-5" />
                Call for Emergency
              </a>
              <a
                href={whatsappUrl(whatsappDigits, WORDS[city].emergency)}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-2 px-8 py-4 bg-green-500 hover:bg-green-600 text-white font-bold rounded-full text-lg transition-colors"
              >
                <WhatsAppIcon className="w-5 h-5" />
                Chat Emergency
              </a>
            </div>
          </div>

          <div className="bg-white/10 backdrop-blur-sm rounded-3xl p-8 border-2 border-white/20">
            <h3 className="text-white font-bold text-xl mb-6">Common Emergencies We Handle:</h3>
            <div className="grid sm:grid-cols-2 gap-4">
              {EMERGENCIES.map(([name, examples]) => (
                <div key={name} className="flex items-start gap-3">
                  <CheckCircle className="w-5 h-5 text-white flex-shrink-0 mt-1" />
                  <div>
                    <p className="text-white font-semibold">{name}</p>
                    <p className="text-white/70 text-sm">{examples}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

const STEPS = [
  { title: 'Instant Quote', text: 'Get a price in minutes via video or photo' },
  { title: 'Handyman Checks', text: 'We confirm availability and requirements' },
  { title: 'Online Booking', text: 'Secure your slot with easy online payment' },
];

export function ProcessSection() {
  return (
    <section className="bg-slate-700 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-12 lg:mb-16">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold mb-4">
            <span className="text-amber-400">Quicker & Faster</span>{' '}
            <span className="text-white">Handyman Services</span>
          </h2>
          <p className="text-white/60 text-lg font-medium">Skip the hassle. Here's how it works.</p>
        </div>

        <StepCards steps={STEPS} />
      </div>
    </section>
  );
}

/** Numbered cards in a row, the first in amber, with an arrow from each to the next. */
export function StepCards({ steps }: { steps: { title: string; text: string }[] }) {
  return (
    <div className="grid md:grid-cols-3 gap-6 lg:gap-8">
      {steps.map((step, i) => (
        <div
          key={step.title}
          className={`relative p-8 lg:p-10 rounded-3xl text-center ${i === 0 ? 'bg-amber-400 text-slate-900' : 'bg-white text-slate-800'}`}
        >
          <div
            className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-6 text-3xl font-bold ${i === 0 ? 'bg-slate-800 text-amber-400' : 'bg-slate-100 text-slate-800'}`}
          >
            {i + 1}
          </div>
          <h3 className="text-xl lg:text-2xl font-bold mb-3">{step.title}</h3>
          <p className={i === 0 ? 'text-slate-700' : 'text-slate-600'}>{step.text}</p>
          {i < steps.length - 1 && (
            <div className="hidden md:block absolute top-1/2 -right-4 lg:-right-6 -translate-y-1/2">
              <ArrowRight className="w-8 h-8 text-white/30" />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

const SERVICES = [
  {
    name: 'Plumbing',
    from: '£69',
    text: 'Taps, toilets, leaks & more',
    Icon: Droplets,
    colour: 'bg-blue-400',
  },
  { name: 'Joinery', from: '£79', text: 'Doors, shelving, repairs', Icon: Hammer, colour: 'bg-amber-500' },
  {
    name: 'Decorating',
    from: '£59',
    text: 'Painting & finishing touches',
    Icon: Paintbrush,
    colour: 'bg-green-400',
  },
  { name: 'Mounting', from: '£49', text: 'TVs, mirrors, shelves', Icon: Wrench, colour: 'bg-purple-400' },
];

export function ServicesSection() {
  return (
    <section id="services" className="bg-white px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-12 lg:mb-16">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold mb-4">
            <span className="text-amber-500">Instant Quotes</span>{' '}
            <span className="text-slate-800">For Big & Small Jobs</span>
          </h2>
          <p className="text-slate-600 text-lg font-medium max-w-2xl mx-auto">
            Send a quick photo or video and we'll price it up in minutes. No waiting in, no call-out fee, a
            fixed price up front.
          </p>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-6 lg:gap-8">
          {SERVICES.map(({ name, from, text, Icon, colour }) => (
            <div
              key={name}
              className="bg-slate-800 rounded-3xl p-8 relative hover:scale-105 transition-all duration-300"
            >
              <div
                className={`w-20 h-20 ${colour} rounded-2xl flex items-center justify-center mx-auto mb-6 text-white shadow-lg`}
              >
                <Icon className="w-10 h-10" />
              </div>
              <h3 className="text-white font-bold text-xl text-center mb-2">{name}</h3>
              <p className="text-white/60 text-center text-sm mb-4">{text}</p>
              <div className="absolute -bottom-4 left-1/2 -translate-x-1/2 bg-amber-400 text-slate-900 text-sm font-bold px-5 py-2 rounded-full shadow-lg">
                From {from}
              </div>
            </div>
          ))}
        </div>

        <div className="text-center mt-16">
          <QuoteLink className={`px-10 py-6 ${AMBER_BUTTON}`}>Get Your Quote Now</QuoteLink>
        </div>
      </div>
    </section>
  );
}

/** Whose kitchenette the Before and After pictures show. */
const KITCHENETTE: Record<City, string> = { nottingham: 'Elle in NG5', derby: 'Jane in DE1' };

const BEFORE_AFTER = [
  {
    label: 'Before',
    image: beforePhoto,
    alt: 'Before: an old tap needing replacement',
    tag: 'bg-slate-200 text-slate-700',
  },
  { label: 'After', image: afterPhoto, alt: 'After: a new tap fitted', tag: 'bg-amber-400 text-slate-900' },
];

export function BeforeAfterSection() {
  const { city } = useLanding();
  return (
    <section className="bg-amber-500 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-12 lg:mb-16">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-slate-900 mb-4">Before & After</h2>
          <p className="text-slate-700 text-lg">The transformations speak for themselves</p>
        </div>

        <div className="grid lg:grid-cols-2 gap-8">
          {BEFORE_AFTER.map(({ label, image, alt, tag }) => (
            <div key={label} className="bg-white rounded-3xl overflow-hidden shadow-xl">
              <div className="p-6">
                <span className={`inline-block font-bold px-4 py-1 rounded-full text-sm mb-4 ${tag}`}>
                  {label}
                </span>
                <div className="aspect-video bg-slate-100 rounded-2xl overflow-hidden">
                  <img src={image} alt={alt} loading="lazy" className="w-full h-full object-contain" />
                </div>
              </div>
            </div>
          ))}
        </div>

        <p className="text-slate-800 italic text-lg text-center mt-8">
          "{KITCHENETTE[city]} asked us to strip out an old kitchenette and build a new unit with a sink. Two
          days start to finish, one very happy customer."
        </p>
      </div>
    </section>
  );
}

const PROMISES = [
  { Icon: Clock, title: 'We turn up when we say', text: 'Or your deposit back, no quibble.' },
  { Icon: CheckCircle, title: 'The price we quote is the price', text: 'Agreed up front. No hidden extras.' },
  { Icon: Shield, title: '£2M insured, DBS-checked', text: 'A safe, vetted pro in your home.' },
  { Icon: Star, title: 'Not right? We come back free', text: `${GUARANTEE_SHORT} on every job.` },
];

export function PromisesSection() {
  const { city } = useLanding();
  return (
    <section className="bg-slate-900 px-4 lg:px-8 py-20 lg:py-28">
      <div className="max-w-5xl mx-auto">
        <div className="mb-12 lg:mb-16 max-w-2xl">
          <h2 className="text-4xl md:text-5xl lg:text-6xl font-bold text-white leading-[1.05] mb-4">
            Four promises we <span className="text-amber-400">put in writing.</span>
          </h2>
          <p className="text-white/50 text-lg">{WORDS[city].promises}</p>
        </div>

        <div className="grid sm:grid-cols-2 gap-x-10 gap-y-10">
          {PROMISES.map(({ Icon, title, text }) => (
            <div key={title} className="flex items-start gap-4">
              <div className="shrink-0 text-amber-400 mt-1">
                <Icon className="w-7 h-7" />
              </div>
              <div>
                <h3 className="text-white font-bold text-xl md:text-2xl leading-tight mb-1.5">{title}</h3>
                <p className="text-white/55 text-base leading-relaxed">{text}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const BUNDLES = [
  { tasks: ['Fix dripping tap', 'Seal bath edge', 'Replace tile'], total: '£145-190', saved: '£30' },
  { tasks: ['Mount TV', 'Install shelf', 'Hang mirror'], total: '£120-165', saved: '£25' },
  { tasks: ['Paint bedroom', 'Fix door', 'Touch up skirting'], total: '£180-240', saved: '£40' },
];

export function OneVisitSection() {
  return (
    <section className="bg-gradient-to-br from-amber-400 to-amber-500 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-12 lg:mb-16">
          <div className="inline-flex items-center gap-2 bg-slate-900/20 px-4 py-2 rounded-full mb-6">
            <Package className="w-5 h-5 text-slate-900" />
            <span className="text-slate-900 font-bold text-sm">SAVE TIME & MONEY</span>
          </div>
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-slate-900 mb-4">
            Multiple Jobs? <span className="text-white">One Visit.</span>
          </h2>
          <p className="text-slate-800 text-lg max-w-2xl mx-auto">
            Tell us everything you need - we'll price it all upfront and handle it in a single visit. Save on
            call-out fees!
          </p>
        </div>

        <div className="grid md:grid-cols-3 gap-6 mb-12">
          {BUNDLES.map((bundle) => (
            <div key={bundle.total} className="bg-white rounded-3xl p-6 shadow-xl">
              <div className="flex items-center gap-2 mb-4">
                <div className="w-8 h-8 bg-amber-400 rounded-full flex items-center justify-center text-slate-900 font-bold">
                  {bundle.tasks.length}
                </div>
                <span className="text-slate-600 font-semibold">Tasks</span>
              </div>

              <ul className="space-y-2 mb-6">
                {bundle.tasks.map((task) => (
                  <li key={task} className="flex items-start gap-2 text-slate-700">
                    <CheckCircle className="w-4 h-4 text-green-500 flex-shrink-0 mt-1" />
                    <span className="text-sm">{task}</span>
                  </li>
                ))}
              </ul>

              <div className="border-t border-slate-200 pt-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-slate-600 text-sm">Example only</span>
                  <span className="text-slate-900 font-bold text-lg">{bundle.total}</span>
                </div>
                <div className="flex items-center gap-2 text-green-600 text-sm">
                  <CheckCircle className="w-4 h-4" />
                  <span>Save {bundle.saved} vs. separate visits</span>
                </div>
              </div>
            </div>
          ))}
        </div>

        <figure className="max-w-sm mx-auto mb-8 text-center">
          <figcaption className="mb-3 text-sm text-slate-900 font-semibold">
            Example only · Inside your quote link
          </figcaption>
          <div className="rounded-xl bg-slate-900 text-white p-5">
            <p className="text-sm text-slate-300">Alex, your quote</p>
            <p className="text-4xl font-extrabold tabular-nums">£150</p>
            <p className="mt-2 text-sm">Mount TV, install shelf and hang mirror</p>
            <div className="mt-4 pt-3 border-t border-white/20 flex flex-wrap justify-between gap-2 text-sm">
              <span>
                <strong>£45</strong> deposit today
              </span>
              <span>
                <strong>£105</strong> after the job
              </span>
            </div>
          </div>
        </figure>
        <div className="text-center">
          <QuoteLink className="px-5 sm:px-10 py-6 bg-slate-900 hover:bg-slate-800 text-white">
            Get Multi-Job Quote
          </QuoteLink>
        </div>
      </div>
    </section>
  );
}

export function FooterSection() {
  const { city, cityName, brandName, phoneE164, phoneDisplay, whatsappDigits, year, showcase } = useLanding();
  return (
    <section className="bg-slate-800 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-4xl mx-auto text-center">
        <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-6">Ready to get started?</h2>
        <p className="text-white/60 text-lg mb-10 max-w-2xl mx-auto">
          Get your instant quote in minutes, not days. Join hundreds of satisfied {cityName} homeowners.
        </p>

        <div className="flex flex-col sm:flex-row gap-4 justify-center mb-12">
          <QuoteLink className={`w-full sm:w-auto px-10 py-6 ${AMBER_BUTTON}`}>Get Instant Quote</QuoteLink>
          <a
            href={whatsappUrl(whatsappDigits, `I'm interested in ${brandName}${WORDS[city].interested}`)}
            target="_blank"
            rel="noopener noreferrer"
            className="flex lg:hidden items-center justify-center gap-2 w-full sm:w-auto px-10 py-4 bg-green-500 hover:bg-green-600 text-white font-bold rounded-full text-lg transition-colors"
          >
            <WhatsAppIcon className="w-6 h-6" />
            Chat on WhatsApp
          </a>
          <a
            href={`tel:${phoneE164}`}
            className="flex items-center justify-center gap-2 w-full sm:w-auto px-10 py-4 bg-transparent border-2 border-white text-white hover:bg-white hover:text-slate-900 font-bold rounded-full text-lg transition-colors"
          >
            <Phone className="w-5 h-5" />
            {phoneDisplay}
          </a>
        </div>

        {showcase.reviews && (
          <div className="flex flex-wrap items-center justify-center gap-2 mb-8">
            <GoogleIcon className="w-5 h-5 text-white" />
            <div className="flex items-center gap-0.5">
              <Stars
                filled={Math.round(showcase.reviews.rating)}
                empty="w-4 h-4 text-slate-400"
                className="w-4 h-4 fill-amber-400 text-amber-400"
              />
            </div>
            <span className="text-white font-medium">{reviewSummary(showcase.reviews)}</span>
          </div>
        )}

        <div className="border-t border-white/10 pt-8 flex flex-col sm:flex-row items-center justify-center gap-x-6 gap-y-2">
          <p className="text-white/40 text-sm">
            © {year} {brandName} {cityName}. All rights reserved.
          </p>
          <a
            href="/cancellation-policy"
            className="text-white/40 text-sm underline hover:text-white/70 transition-colors"
          >
            Cancellation &amp; Deposit Policy
          </a>
        </div>
      </div>
    </section>
  );
}
