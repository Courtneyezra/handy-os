/**
 * Tailwind for the customer quote page only: the old contextual quote is ported with its own
 * utility classes, so its spacing, colours and type match exactly.
 *
 * Every utility is scoped under `.cq-tw` (the quote page's root) and the browser reset is the
 * scoped one in `src/quote/tailwind.css`, so nothing reaches the handyman app or the desk. Only
 * files under `src/quote` are scanned. The theme extensions are the old app's own, where the
 * ported components use them.
 */
/** @type {import('tailwindcss').Config} */
export default {
  content: { relative: true, files: ['./src/quote/**/*.{ts,tsx}'] },
  important: '.cq-tw',
  corePlugins: { preflight: false },
  theme: {
    extend: {
      colors: {
        handy: { navy: '#1B2A4A', yellow: '#F5A623' },
      },
      fontFamily: {
        sans: ['Poppins', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
