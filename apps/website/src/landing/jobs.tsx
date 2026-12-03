import type { City } from './config';
import blinds from './images/job-blinds.webp';
import kitchen from './images/job-kitchen.webp';
import painting from './images/job-painting.webp';
import shelf from './images/job-shelf.webp';
import sink from './images/job-sink.webp';
import toilet from './images/job-toilet.webp';

interface Job {
  name: string;
  area: string;
  job: string;
  image: string;
}

const WORK = [
  { job: 'Bathroom plumbing repair', image: toilet },
  { job: 'Kitchen painting', image: painting },
  { job: 'Sink installation', image: sink },
  { job: 'Shelving installation', image: shelf },
  { job: 'Kitchen cabinet fitting', image: kitchen },
  { job: 'Blind fitting', image: blinds },
];

const jobsFor = (customers: string): Job[] =>
  customers.split(', ').map((customer, i) => {
    const [name = '', area = ''] = customer.split(' ');
    return { name, area, ...WORK[i]! };
  });

export const JOBS: Record<City, Job[]> = {
  nottingham: jobsFor('Sarah NG7, Mike NG2, Emily NG1, Linda NG4, Tom NG7, David NG3'),
  derby: jobsFor('Sarah DE1, Mike DE21, Emily DE23, Linda DE22, Tom DE24, David DE3'),
};

/** The Rental Properties tab's customers are Nottingham's on both pages. */
export const RENTALS_JOBS = jobsFor('Sarah NG7, Mike NG2, Emily NG1, Linda NG4, Craig NG7, David NG3');

export function JobsSection({ place, jobs, photo }: { place: string; jobs: Job[]; photo: string }) {
  return (
    <section className="bg-slate-800 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-12 lg:mb-16">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-4">
            Real Jobs. Real Customers.
          </h2>
          <p className="text-white/60 text-lg">See what we've done for {place} homeowners</p>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {jobs.map(({ name, area, job, image }) => (
            <div
              key={job}
              className="bg-slate-700 rounded-2xl overflow-hidden group hover:bg-slate-600 transition-colors"
            >
              <div className="aspect-video bg-slate-600 overflow-hidden">
                <img
                  src={image}
                  alt={`${job} for ${name}`}
                  loading="lazy"
                  decoding="async"
                  className={`w-full h-full ${photo}`}
                />
              </div>
              <div className="p-6">
                <p className="text-white font-bold text-lg">
                  {name}, <span className="text-amber-400">{area}</span>
                </p>
                <p className="text-white/60 text-sm">{job}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
