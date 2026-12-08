/** @type {import('tailwindcss').Config} */
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Semantic surfaces. Values flip with [data-theme]; the default is light.
        ink: {
          950: token('ink-950'),
          900: token('ink-900'),
          800: token('ink-800'),
          700: token('ink-700'),
          600: token('ink-600'),
        },
        // Text and secondary strokes. Mapped so existing slate-* utilities stay theme-aware.
        slate: {
          50: token('slate-50'),
          100: token('slate-100'),
          200: token('slate-200'),
          300: token('slate-300'),
          400: token('slate-400'),
          500: token('slate-500'),
          600: token('slate-600'),
          700: token('slate-700'),
        },
        accent: {
          50: token('accent-50'),
          100: token('accent-100'),
          200: token('accent-200'),
          300: token('accent-300'),
          400: token('accent-400'),
          500: token('accent-500'),
          600: token('accent-600'),
        },
        emerald: {
          50: token('emerald-50'),
          100: token('emerald-100'),
          200: token('emerald-200'),
          300: token('emerald-300'),
          400: token('emerald-400'),
          500: token('emerald-500'),
        },
        sky: {
          50: token('sky-50'),
          100: token('sky-100'),
          200: token('sky-200'),
          300: token('sky-300'),
          400: token('sky-400'),
          500: token('sky-500'),
        },
        rose: {
          50: token('rose-50'),
          100: token('rose-100'),
          200: token('rose-200'),
          300: token('rose-300'),
          400: token('rose-400'),
          500: token('rose-500'),
        },
        red: {
          50: token('red-50'),
          100: token('red-100'),
          200: token('red-200'),
          300: token('red-300'),
          400: token('red-400'),
          500: token('red-500'),
        },
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'Cascadia Code', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
