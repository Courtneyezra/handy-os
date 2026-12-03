import { Star } from 'lucide-react';
import { useLanding } from './context';
import { GoogleIcon } from './parts';

/** The business's own Google figures, and its reviews when it has chosen some; nothing while it has neither. */
export function GoogleReviewsSection() {
  const { reviews } = useLanding().showcase;
  if (!reviews) return null;
  return (
    <section className="py-16 px-4 font-medium bg-white">
      <div className="max-w-5xl mx-auto">
        <div className="text-center mb-10">
          <div className="flex items-center justify-center gap-2 mb-4">
            <GoogleIcon className="w-6 h-6 text-[#4285F4]" />
            <span className="text-lg font-semibold text-gray-700">Google Reviews</span>
          </div>
          <h2 className="text-3xl font-bold mb-3 text-gray-900">What Our Customers Say</h2>
          <div className="flex items-center justify-center gap-2">
            <div className="flex items-center gap-0.5">
              {[1, 2, 3, 4, 5].map((star) => (
                <Star
                  key={star}
                  className={`w-5 h-5 ${star <= Math.round(reviews.rating) ? 'text-yellow-400 fill-current' : 'text-gray-300'}`}
                />
              ))}
            </div>
            <span className="text-lg font-bold text-gray-900">{reviews.rating.toFixed(1)}</span>
            <span className="text-gray-500">({reviews.count} reviews)</span>
          </div>
        </div>

        {reviews.reviews.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mb-8">
            {reviews.reviews.map((review) => (
              <div
                key={`${review.author} ${review.text}`}
                className="rounded-lg border border-gray-200 bg-white text-slate-950 shadow-sm hover:shadow-lg transition-shadow p-5"
              >
                <div className="flex items-center gap-3 mb-3">
                  <div className="w-10 h-10 rounded-full flex items-center justify-center bg-gray-200">
                    <span className="font-semibold text-sm text-gray-600">
                      {review.author.charAt(0).toUpperCase()}
                    </span>
                  </div>
                  <p className="font-semibold truncate text-gray-900 flex-1 min-w-0">{review.author}</p>
                </div>
                <div className="flex items-center gap-0.5 mb-3">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <Star
                      key={star}
                      className={`w-4 h-4 ${star <= review.stars ? 'text-yellow-400 fill-current' : 'text-gray-300'}`}
                    />
                  ))}
                </div>
                <p className="text-sm leading-relaxed line-clamp-4 text-gray-600">"{review.text}"</p>
              </div>
            ))}
          </div>
        )}

        <div className="text-center">
          <a
            href={reviews.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 text-blue-500 hover:text-blue-400 font-medium"
          >
            <GoogleIcon className="w-4 h-4" />
            View all reviews on Google
          </a>
        </div>
      </div>
    </section>
  );
}
