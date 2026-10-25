// Tailwind builds only the customer quote page's stylesheet (src/quote/tailwind.css); see tailwind.config.js.
// The config is named by path so the build finds it from whatever directory it is run in.
import { fileURLToPath, URL } from 'node:url';

export default {
  plugins: {
    tailwindcss: { config: fileURLToPath(new URL('./tailwind.config.js', import.meta.url)) },
    autoprefixer: {},
  },
};
