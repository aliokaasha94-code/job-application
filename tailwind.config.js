/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html'],
  darkMode: 'class',
  safelist: [
    // National ID validation feedback (index.html:L1109-L1134)
    'hidden',
    'mt-1.5',
    'p-2',
    'rounded-lg',
    'bg-red-500/10',
    'border',
    'border-red-500/30',
    'text-xs',
    'text-red-400',
    'bg-emerald-500/10',
    'border-emerald-500/30',
    'text-emerald-400',
    'flex',
    'items-center',
    'gap-1.5',
    // Carrier badges (index.html:L1147-L1166)
    'bg-white/10',
    'text-white',
    'border-white/20',
    'bg-red-500/20',
    'bg-emerald-500/20',
    'bg-orange-500/20',
    'text-orange-400',
    'border-orange-500/30',
    'bg-purple-500/20',
    'text-purple-400',
    'border-purple-500/30',
    'absolute',
    'left-2',
    'top-1/2',
    '-translate-y-1/2',
    'text-[10px]',
    'font-bold',
    'px-2',
    'py-0.5',
    'rounded-md',
    // View switcher tabs (index.html:L1352-L1359)
    'px-3',
    'py-1.5',
    'transition-all',
    'bg-gradient-to-r',
    'from-gold-light',
    'to-gold',
    'text-black',
    'shadow',
    'text-muted',
    'hover:text-white',
    // WhatsApp same-phone readonly toggle (index.html:L1432)
    'bg-white/5'
  ],
  theme: {
    extend: {
      colors: {
        gold: '#d4af37',
        'gold-light': '#f1dd9a',
        'gold-dim': 'rgba(212, 175, 55, 0.16)',
        cream: '#F5EFE6',
        muted: '#9CA3AF',
        surface: '#0c0e12',
        card: '#12151c',
        'card-border': 'rgba(212, 175, 55, 0.28)'
      },
      fontFamily: {
        cairo: ['Cairo', 'sans-serif'],
        outfit: ['Outfit', 'sans-serif']
      }
    }
  },
  plugins: []
};
