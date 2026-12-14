/** @type {import('tailwindcss').Config} */
import colors from 'tailwindcss/colors';
import plugin from 'tailwindcss/plugin';

/*
 * Modo claro / escuro
 *
 * As cores do sistema viram variáveis CSS. No modo claro valem as cores
 * normais do Tailwind; com a classe "dark" no <html>, a paleta é trocada:
 * - cinzas (slate/gray) invertem: fundo escuro, texto claro;
 * - cores (azul, verde…) 50–300 viram tons escuros tingidos (fundos e bordas),
 *   400–600 ficam iguais (botões) e 700–950 clareiam (textos).
 * - bg-white vira a "superfície" dos cartões.
 * Assim nenhuma tela precisa de classes dark: próprias.
 * Use a classe "light" para manter um trecho sempre claro (ex.: prévia do formulário).
 */

const SHADES = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'];
const GRAYS = ['slate', 'gray'];
const HUES = ['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose'];

const rgb = (hex) => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
};
const triplet = (c) => c.join(' ');
const mix = (a, b, t) => a.map((v, i) => Math.round(v * t + b[i] * (1 - t)));

const SURFACE = rgb('#0f172a');       // cartões (bg-white)
const DARK_GRAY = {
  50: '#0b1120', 100: '#1e293b', 200: '#334155', 300: '#475569', 400: '#7c8ba1', 500: '#94a3b8',
  600: '#cbd5e1', 700: '#e2e8f0', 800: '#f1f5f9', 900: '#f8fafc', 950: '#ffffff',
};

const light = {};
const dark = {};
for (const fam of [...GRAYS, ...HUES]) {
  for (const s of SHADES) {
    const v = `--c-${fam}-${s}`;
    light[v] = triplet(rgb(colors[fam][s]));
    if (GRAYS.includes(fam)) {
      dark[v] = triplet(rgb(DARK_GRAY[s]));
    } else {
      const base = rgb(colors[fam]['500']);
      const map = {
        50: mix(base, SURFACE, 0.12), 100: mix(base, SURFACE, 0.2), 200: mix(base, SURFACE, 0.32), 300: mix(base, SURFACE, 0.5),
        400: rgb(colors[fam]['400']), 500: rgb(colors[fam]['500']), 600: rgb(colors[fam]['600']),
        700: rgb(colors[fam]['400']), 800: rgb(colors[fam]['300']), 900: rgb(colors[fam]['200']), 950: rgb(colors[fam]['100']),
      };
      dark[v] = triplet(map[s]);
    }
  }
}
light['--c-surface'] = '255 255 255';
dark['--c-surface'] = triplet(SURFACE);

const palette = (fam) => Object.fromEntries(SHADES.map(s => [s, `rgb(var(--c-${fam}-${s}) / <alpha-value>)`]));

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        sidebar: '#0f172a',
        ...Object.fromEntries([...GRAYS, ...HUES].map(f => [f, palette(f)])),
      },
      // Só o fundo branco vira superfície escura; texto/borda brancos continuam brancos
      backgroundColor: { white: 'rgb(var(--c-surface) / <alpha-value>)' },
    },
  },
  plugins: [
    plugin(({ addBase }) => {
      addBase({
        ':root, .light': { ...light, 'color-scheme': 'light' },
        '.dark': { ...dark, 'color-scheme': 'dark' },
        '.dark .light': { ...light, 'color-scheme': 'light' },
      });
    }),
  ],
};
