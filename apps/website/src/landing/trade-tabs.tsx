import type { ReactNode } from 'react';
import {
  CheckCircle,
  Clock,
  Droplets,
  Hammer,
  type LucideIcon,
  Paintbrush,
  Shield,
  Star,
  Wrench,
} from 'lucide-react';
import { ComparisonSection } from './comparison';
import { useLanding } from './context';
import videoQuote from './images/video-quote.webp';
import { JobsSection, RENTALS_JOBS } from './jobs';
import { QuoteLink, rated } from './parts';
import { TeamCarousel } from './team-carousel';

const SLATE_BUTTON = 'w-full sm:w-auto px-10 py-6 bg-slate-800 hover:bg-slate-900 text-white';

function Team({ title, text }: { title: ReactNode; text: string }) {
  return (
    <section id="team" className="bg-slate-800 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-12 lg:mb-16">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-4">{title}</h2>
          <p className="text-white/60 text-lg max-w-2xl mx-auto font-medium">{text}</p>
        </div>
        <TeamCarousel />
      </div>
    </section>
  );
}

const STEP_COLOURS = {
  blue: { card: 'bg-blue-600', number: 'text-blue-600' },
  emerald: { card: 'bg-emerald-600', number: 'text-emerald-600' },
};

function Steps({
  title,
  text,
  colour,
  steps,
}: {
  title: ReactNode;
  text: string;
  colour: keyof typeof STEP_COLOURS;
  steps: [name: string, what: string][];
}) {
  const first = STEP_COLOURS[colour];
  return (
    <section className="bg-slate-800 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-12 lg:mb-16">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold mb-4 text-white">{title}</h2>
          <p className="text-white/60 text-lg font-medium">{text}</p>
        </div>
        <div className="grid md:grid-cols-3 gap-6 lg:gap-8">
          {steps.map(([name, what], i) => (
            <div
              key={name}
              className={`relative p-8 lg:p-10 rounded-3xl text-center text-white ${i === 0 ? first.card : 'bg-slate-700'}`}
            >
              <div
                className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-6 text-3xl font-bold ${i === 0 ? `bg-white ${first.number}` : 'bg-slate-600 text-white'}`}
              >
                {i + 1}
              </div>
              <h3 className="text-xl lg:text-2xl font-bold mb-3">{name}</h3>
              <p className="text-white/80">{what}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function VideoQuote({ text }: { text?: string }) {
  return (
    <section className="bg-amber-400 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="grid lg:grid-cols-2 gap-12 items-center">
          <div className="order-2 lg:order-1">
            <div className="relative rounded-3xl overflow-hidden max-w-xl shadow-2xl">
              <img
                src={videoQuote}
                alt="A handyman pricing a job from a video call"
                className="w-full h-auto object-contain"
              />
            </div>
          </div>
          <div className="order-1 lg:order-2 text-center lg:text-left">
            <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-slate-900 mb-6 leading-tight">
              Don't wait in for a quote
            </h2>
            {text && (
              <p className="text-slate-700 text-lg mb-8 max-w-lg mx-auto lg:mx-0 font-medium">{text}</p>
            )}
            <QuoteLink className={SLATE_BUTTON}>Get Instant Quote</QuoteLink>
          </div>
        </div>
      </div>
    </section>
  );
}

interface Offer {
  name: string;
  from: string;
  text: string;
  Icon: LucideIcon;
  colour: string;
}

function Offers({ title, text, offers }: { title: ReactNode; text: string; offers: Offer[] }) {
  return (
    <section id="services" className="bg-white px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-12 lg:mb-16">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold mb-4 text-slate-900">{title}</h2>
          <p className="text-slate-600 text-lg font-medium">{text}</p>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-6 lg:gap-8">
          {offers.map(({ name, from, text: what, Icon, colour }) => (
            <div
              key={name}
              className="bg-slate-50 rounded-3xl p-8 relative hover:shadow-xl transition-all duration-300 border border-slate-100"
            >
              <div
                className={`w-20 h-20 ${colour} rounded-2xl flex items-center justify-center mx-auto mb-6 text-white shadow-lg`}
              >
                <Icon className="w-10 h-10" />
              </div>
              <h3 className="text-slate-900 font-bold text-xl text-center mb-2">{name}</h3>
              <p className="text-slate-600 text-center text-sm mb-4">{what}</p>
              <div className="absolute -bottom-4 left-1/2 -translate-x-1/2 bg-slate-800 text-white text-sm font-bold px-5 py-2 rounded-full shadow-lg">
                From {from}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const RENTALS_OFFERS: Offer[] = [
  {
    name: 'Gas Safety (CP12)',
    from: '£69',
    text: 'Annual checks & servicing',
    Icon: Droplets,
    colour: 'bg-blue-500',
  },
  {
    name: 'EICR Checks',
    from: '£120',
    text: 'Electrical safety certs',
    Icon: Wrench,
    colour: 'bg-yellow-500',
  },
  {
    name: 'End of Tenancy',
    from: '£99',
    text: 'Painting, cleaning, repairs',
    Icon: Paintbrush,
    colour: 'bg-green-500',
  },
  {
    name: 'Lock Changes',
    from: '£79',
    text: 'Security & access control',
    Icon: Shield,
    colour: 'bg-purple-500',
  },
];

const RENTALS_QUOTES = [
  ['Sarah M.', 'Brilliant service.'],
  ['James T.', 'Reliable and fair prices.'],
  ['Michelle K.', 'Finished ahead of schedule.'],
] as const;

const RENTALS_PROMISES = [
  { title: 'We turn up', Icon: Clock },
  { title: 'Top-rated', Icon: Star },
  { title: 'No hidden charges', Icon: CheckCircle },
  { title: 'Fully insured', Icon: Shield },
];

export function RentalsTab() {
  const { brandName, cityName, year, showcase } = useLanding();
  const reviews = showcase.reviews;
  return (
    <>
      <Team
        title={
          <>
            The Maintenance Team <span className="text-amber-400">Your Tenants Trust</span>
          </>
        }
        text="Reliable professionals who understand property management protocols."
      />
      <Steps
        title={
          <>
            <span className="text-blue-400">Hassle-Free</span> Workflow
          </>
        }
        text="We know how busy you are. Let us handle the tenants."
        colour="blue"
        steps={[
          ['Send Job', 'Email us the work order or use our portal.'],
          ['We Coordinate', 'We contact the tenant & book the slot.'],
          ['Job Done', 'Photos & invoice sent immediately after.'],
        ]}
      />
      <ComparisonSection segment="rentals" />
      <VideoQuote text="Send us a quick video and we'll price it up in minutes." />
      <Offers
        title={
          <>
            Compliance & <span className="text-blue-600">Maintenance</span>
          </>
        }
        text="Everything you need to keep your portfolio compliant and tenants happy."
        offers={RENTALS_OFFERS}
      />

      <JobsSection place="Nottingham" jobs={RENTALS_JOBS} photo="object-contain bg-slate-700" />

      <section id="reviews" className="bg-white px-4 lg:px-8 py-16 lg:py-24">
        <div className="max-w-7xl mx-auto">
          <div className="text-center mb-12 lg:mb-16">
            <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-slate-800 mb-4">
              What Nottingham <span className="text-amber-500">Says</span>
            </h2>
            <span className="text-slate-800 font-bold text-lg">
              {rated(reviews?.rating, reviews ? `${reviews.count} Google reviews` : '300+ homeowners served')}
            </span>
          </div>
          <div className="grid md:grid-cols-3 gap-6 lg:gap-8">
            {RENTALS_QUOTES.map(([name, words]) => (
              <div key={name} className="bg-slate-50 rounded-3xl p-8 relative">
                <p className="text-slate-700 mb-6 text-lg italic">"{words}"</p>
                <p className="font-bold text-slate-800">{name}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="bg-slate-100 px-4 lg:px-8 py-16 lg:py-24">
        <div className="max-w-7xl mx-auto">
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {RENTALS_PROMISES.map(({ title, Icon }) => (
              <div key={title} className="bg-white rounded-2xl p-6 text-center shadow-sm">
                <div className="w-14 h-14 bg-amber-400 rounded-2xl flex items-center justify-center mx-auto mb-4 text-slate-900">
                  <Icon className="w-6 h-6" />
                </div>
                <h3 className="font-bold text-slate-800 mb-2">{title}</h3>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="bg-slate-800 px-4 lg:px-8 py-16 lg:py-24">
        <div className="max-w-4xl mx-auto text-center">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-6">
            Ready to get started?
          </h2>
          <div className="flex flex-col sm:flex-row gap-4 justify-center mb-12">
            <QuoteLink className="w-full sm:w-auto px-10 py-6 bg-amber-400 hover:bg-amber-500 text-slate-900">
              Get Instant Quote
            </QuoteLink>
          </div>
          <div className="border-t border-white/10 pt-8">
            <p className="text-white/40 text-sm">
              © {year} {brandName} {cityName}.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}

const BUSINESS_OFFERS: Offer[] = [
  {
    name: 'Office Repairs',
    from: '£79',
    text: 'Desks, chairs, shelving',
    Icon: Wrench,
    colour: 'bg-blue-500',
  },
  {
    name: 'Lighting',
    from: '£69',
    text: 'Bulb replacement & fixes',
    Icon: Droplets,
    colour: 'bg-yellow-500',
  },
  {
    name: 'Retail Fittings',
    from: '£99',
    text: 'Shelving & display repair',
    Icon: Hammer,
    colour: 'bg-green-500',
  },
  {
    name: 'Staff Facilities',
    from: '£89',
    text: 'Kitchen & toilet repairs',
    Icon: Paintbrush,
    colour: 'bg-purple-500',
  },
];

const BUSINESS_HEADINGS = [
  ['Trust Us With Your Business', 'bg-slate-800 text-white'],
  ['Reviewers say 5 Stars', 'bg-white text-slate-800'],
  ['Our Business Guarantees', 'bg-slate-100 text-slate-800'],
  ['Get Started', 'bg-slate-800 text-white'],
] as const;

export function BusinessTab() {
  return (
    <>
      <Team
        title={
          <>
            Commercial Specialists for <span className="text-amber-400">Your Business</span>
          </>
        }
        text="Minimize downtime with our efficient, professional trade team."
      />
      <Steps
        title={
          <>
            <span className="text-emerald-500">Business-First</span> Service
          </>
        }
        text="Reliable maintenance that understands your bottom line."
        colour="emerald"
        steps={[
          ['Video Quote', 'Send us a video of the issue for a fast price.'],
          ['We Fix It', 'We can work evenings/weekends to avoid disruption.'],
          ['30-Day Terms', 'We invoice you after the job is done.'],
        ]}
      />
      <ComparisonSection segment="business" />
      <VideoQuote />
      <Offers
        title={
          <>
            Commercial <span className="text-emerald-600">Maintenance</span>
          </>
        }
        text="Professional repairs for shops, offices, and commercial spaces."
        offers={BUSINESS_OFFERS}
      />
      {BUSINESS_HEADINGS.map(([heading, colours]) => (
        <section key={heading} className={`px-4 lg:px-8 py-16 lg:py-24 ${colours}`}>
          <div className="max-w-7xl mx-auto text-center">
            <h2 className="text-3xl font-bold">{heading}</h2>
          </div>
        </section>
      ))}
    </>
  );
}
