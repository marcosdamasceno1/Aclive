import { useThemeStore } from '../../store/themeStore';

/** Logo que acompanha o modo: texto escuro no claro, texto branco no escuro. */
export const ThemeLogo = ({ className }: { className?: string }) => {
  const theme = useThemeStore(s => s.theme);
  return <img src={theme === 'dark' ? '/logo.svg' : '/logo-dark.svg'} alt="Growth Expert" className={className} />;
};
