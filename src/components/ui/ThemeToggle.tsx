import { Moon, Sun } from 'lucide-react';
import { useThemeStore } from '../../store/themeStore';

/** Botão de alternar entre modo claro e escuro. */
export const ThemeToggle = ({ withLabel = false, className = '' }: { withLabel?: boolean; className?: string }) => {
  const { theme, toggle } = useThemeStore();
  const dark = theme === 'dark';
  const label = dark ? 'Modo claro' : 'Modo escuro';
  return (
    <button type="button" onClick={toggle} title={label} aria-label={label}
      className={`flex items-center gap-2 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors ${withLabel ? 'px-2 py-1.5 text-xs font-medium' : 'w-8 h-8 justify-center'} ${className}`}>
      {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
      {withLabel && <span>{label}</span>}
    </button>
  );
};
