/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        crisis: {
          bg: '#0a0d14',
          surface: '#111827',
          card: '#1a2235',
          border: '#1e2d45',
          accent: '#ef4444',
          warn: '#f59e0b',
          safe: '#10b981',
          info: '#3b82f6',
          text: '#e2e8f0',
          muted: '#64748b',
        }
      },
      fontFamily: {
        display: ['"Space Grotesk"', 'monospace'],
        mono: ['"JetBrains Mono"', 'monospace'],
        body: ['"Inter"', 'sans-serif'],
      },
      animation: {
        'pulse-red': 'pulseRed 1s ease-in-out infinite',
        'slide-in': 'slideIn 0.3s ease-out',
        'fade-up': 'fadeUp 0.4s ease-out',
      },
      keyframes: {
        pulseRed: {
          '0%, 100%': { boxShadow: '0 0 0 0 rgba(239, 68, 68, 0.7)' },
          '50%': { boxShadow: '0 0 0 10px rgba(239, 68, 68, 0)' },
        },
        slideIn: {
          from: { transform: 'translateX(100%)', opacity: 0 },
          to: { transform: 'translateX(0)', opacity: 1 },
        },
        fadeUp: {
          from: { transform: 'translateY(20px)', opacity: 0 },
          to: { transform: 'translateY(0)', opacity: 1 },
        }
      }
    },
  },
  plugins: [],
}
