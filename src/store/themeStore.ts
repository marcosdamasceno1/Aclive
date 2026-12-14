import { create } from 'zustand';

/** Modo claro / escuro do sistema (escolha salva neste navegador). */
export type Theme = 'light' | 'dark';
const KEY = 'ge-theme';

const read = (): Theme => {
  try { return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
};

export const applyTheme = (t: Theme) => {
  document.documentElement.classList.toggle('dark', t === 'dark');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0b1120' : '#ffffff');
};

interface ThemeState { theme: Theme; setTheme: (t: Theme) => void; toggle: () => void }

export const useThemeStore = create<ThemeState>()((set, get) => ({
  theme: read(),
  setTheme: (t) => {
    try { localStorage.setItem(KEY, t); } catch { /* navegador sem armazenamento: vale só nesta aba */ }
    applyTheme(t);
    set({ theme: t });
  },
  toggle: () => get().setTheme(get().theme === 'dark' ? 'light' : 'dark'),
}));
