/** The desk's colours, dark unless he asks for light: held by the desk's frame, changed from its Settings. */
import { createContext, useContext, useState } from 'react';

export type DeskTheme = 'dark' | 'light';
const THEME_KEY = 'hs-desk-theme';

export function useDeskThemeState(): [DeskTheme, () => void] {
  const [theme, setTheme] = useState<DeskTheme>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const swap = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage is refused in some private modes: the choice then lasts for this visit.
    }
  };
  return [theme, swap];
}

export const DeskThemeContext = createContext<{ theme: DeskTheme; swap: () => void }>({
  theme: 'dark',
  swap: () => {},
});

export const useDeskTheme = () => useContext(DeskThemeContext);
