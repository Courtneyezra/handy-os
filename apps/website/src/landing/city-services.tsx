import { ArrowRight } from 'lucide-react';
import { useLanding } from './context';

export function CityServices() {
  const { city, cityName, services } = useLanding();
  return (
    <section className="bg-slate-50 px-4 lg:px-8 py-16 lg:py-24 border-t border-slate-200">
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-10 lg:mb-12 max-w-2xl mx-auto">
          <p className="text-amber-500 font-bold uppercase tracking-[0.14em] text-xs md:text-sm mb-3">
            Our services
          </p>
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-slate-900 leading-[1.1] mb-4">
            Handyman &amp; trade services across {cityName}
          </h2>
          <p className="text-slate-600 text-lg font-medium">
            {services.some((s) => s.href)
              ? `Handyman and trades work comes from our vetted local team. Tree enquiries have their own page. Tap a service to see how it works in ${cityName}.`
              : `One trusted local team for the lot. Tap a service to see how it works in ${cityName}.`}
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {services.map((service) => (
            <a
              key={service.slug}
              href={service.href ?? `/${city}/${service.slug}`}
              className="group flex items-center justify-between gap-2 rounded-xl bg-white border border-slate-200 px-4 py-3.5 font-semibold text-slate-800 shadow-sm transition-all hover:border-amber-400 hover:shadow-md hover:-translate-y-0.5"
            >
              <span>
                {service.label} in {cityName}
              </span>
              <ArrowRight className="w-4 h-4 text-slate-300 group-hover:text-amber-500 transition-colors shrink-0" />
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}
