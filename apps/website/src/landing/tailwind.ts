import type { Config } from 'tailwindcss';

/** The old landing pages' own additions to Tailwind's defaults. */
export const theme: Config['theme'] = {
  extend: {
    colors: { background: '#fff', ring: '#7DB00E' },
    fontFamily: { sans: ['Poppins', 'sans-serif'] },
    keyframes: {
      'avatar-pop': { from: { opacity: '0', transform: 'translateY(6px) scale(0.8)' } },
      'avatar-live': {
        '0%, 100%': { boxShadow: '0 0 0 0 rgba(34, 197, 94, 0.55)' },
        '70%': { boxShadow: '0 0 0 8px rgba(34, 197, 94, 0)' },
      },
      'enter-right': { from: { opacity: '0', transform: 'translateX(2.5rem)' } },
      'enter-up': { from: { opacity: '0', transform: 'translateY(1rem)' } },
    },
    animation: {
      'avatar-pop': 'avatar-pop 550ms cubic-bezier(0.34, 1.56, 0.64, 1) both',
      'avatar-live': 'avatar-live 2s ease-in-out 0.6s infinite',
      'enter-right': 'enter-right 700ms ease-out',
      'enter-up': 'enter-up 700ms ease-out',
    },
  },
};
