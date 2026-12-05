'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type EightForgeTheme = 'dark' | 'light';
export type EightForgeDensity = 'comfortable' | 'compact';

type UiPreferencesContextValue = {
  theme: EightForgeTheme;
  density: EightForgeDensity;
  railCollapsed: boolean;
  mobileNavOpen: boolean;
  commandPaletteOpen: boolean;
  isMac: boolean;
  isPlatformOwner: boolean;
  setTheme: (theme: EightForgeTheme) => void;
  toggleTheme: () => void;
  setDensity: (density: EightForgeDensity) => void;
  toggleDensity: () => void;
  setRailCollapsed: (collapsed: boolean) => void;
  toggleRail: () => void;
  setMobileNavOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
};

const UiPreferencesContext = createContext<UiPreferencesContextValue | null>(null);

const THEME_KEY = 'ef-theme';
const DENSITY_KEY = 'ef-density';
const RAIL_KEY = 'ef-rail-collapsed';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function UiPreferencesProvider({
  children,
  isPlatformOwner = false,
}: {
  children: ReactNode;
  isPlatformOwner?: boolean;
}) {
  const [theme, setThemeState] = useState<EightForgeTheme>('dark');
  const [density, setDensityState] = useState<EightForgeDensity>('comfortable');
  const [railCollapsed, setRailCollapsedState] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [isMac, setIsMac] = useState(false);

  useEffect(() => {
    try {
      const savedTheme = localStorage.getItem(THEME_KEY);
      if (savedTheme === 'light' || savedTheme === 'dark') {
        setThemeState(savedTheme);
        document.documentElement.dataset.theme = savedTheme;
      }
      const savedDensity = localStorage.getItem(DENSITY_KEY);
      if (savedDensity === 'compact' || savedDensity === 'comfortable') {
        setDensityState(savedDensity);
        document.documentElement.dataset.density = savedDensity;
      }
      const savedRail = localStorage.getItem(RAIL_KEY);
      if (savedRail === '1') {
        setRailCollapsedState(true);
      }
      setIsMac(/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent));
    } catch {
      // Ignore storage access errors in restricted browsing contexts.
    }
  }, []);

  const setTheme = useCallback((next: EightForgeTheme) => {
    setThemeState(next);
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = next;
    }
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Ignore storage write errors.
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(theme === 'dark' ? 'light' : 'dark');
  }, [setTheme, theme]);

  const setDensity = useCallback((next: EightForgeDensity) => {
    setDensityState(next);
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.density = next;
    }
    try {
      localStorage.setItem(DENSITY_KEY, next);
    } catch {
      // Ignore storage write errors.
    }
  }, []);

  const toggleDensity = useCallback(() => {
    setDensity(density === 'comfortable' ? 'compact' : 'comfortable');
  }, [density, setDensity]);

  const setRailCollapsed = useCallback((collapsed: boolean) => {
    setRailCollapsedState(collapsed);
    try {
      localStorage.setItem(RAIL_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage write errors.
    }
  }, []);

  const toggleRail = useCallback(() => {
    setRailCollapsed(!railCollapsed);
  }, [railCollapsed, setRailCollapsed]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      // Support both macOS (Cmd+K) and Windows/Linux (Ctrl+K)
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandPaletteOpen((open) => !open);
        return;
      }
      if (event.key === 'Escape') {
        setCommandPaletteOpen(false);
        setMobileNavOpen(false);
        return;
      }
      if (event.key === '[' && !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target)) {
        event.preventDefault();
        setRailCollapsedState((prev) => {
          const next = !prev;
          try {
            localStorage.setItem(RAIL_KEY, next ? '1' : '0');
          } catch {
            // Ignore.
          }
          return next;
        });
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const value = useMemo<UiPreferencesContextValue>(
    () => ({
      theme,
      density,
      railCollapsed,
      mobileNavOpen,
      commandPaletteOpen,
      isMac,
      isPlatformOwner,
      setTheme,
      toggleTheme,
      setDensity,
      toggleDensity,
      setRailCollapsed,
      toggleRail,
      setMobileNavOpen,
      setCommandPaletteOpen,
    }),
    [
      theme,
      density,
      railCollapsed,
      mobileNavOpen,
      commandPaletteOpen,
      isMac,
      isPlatformOwner,
      setTheme,
      toggleTheme,
      setDensity,
      toggleDensity,
      setRailCollapsed,
      toggleRail,
    ],
  );

  return (
    <UiPreferencesContext.Provider value={value}>
      {children}
    </UiPreferencesContext.Provider>
  );
}

const FALLBACK_PREFERENCES: UiPreferencesContextValue = {
  theme: 'dark',
  density: 'comfortable',
  railCollapsed: false,
  mobileNavOpen: false,
  commandPaletteOpen: false,
  isMac: false,
  isPlatformOwner: false,
  setTheme: () => {},
  toggleTheme: () => {},
  setDensity: () => {},
  toggleDensity: () => {},
  setRailCollapsed: () => {},
  toggleRail: () => {},
  setMobileNavOpen: () => {},
  setCommandPaletteOpen: () => {},
};

export function useUiPreferences(): UiPreferencesContextValue {
  return useContext(UiPreferencesContext) ?? FALLBACK_PREFERENCES;
}
