'use client';

import { useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { Moon, Sun } from 'lucide-react';
import { cn } from '@/lib/utils';
import { MK_THEME_KEY, type MkTheme } from '@/lib/marketing-theme';

/** The theme is the data-mk-theme attribute on <html>; watch it. */
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mk-theme'] });
  return () => observer.disconnect();
}
const readTheme = (): MkTheme =>
  document.documentElement.dataset.mkTheme === 'light' ? 'light' : 'dark';

/**
 * Light / dark switch for the marketing site. The boot script has
 * already put the saved choice on <html> before first paint; this reads
 * it from there and flips it on click.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const t = useTranslations('Marketing.theme');
  const theme = useSyncExternalStore(subscribe, readTheme, () => 'dark' as MkTheme);

  function toggle() {
    const next: MkTheme = theme === 'light' ? 'dark' : 'light';
    const root = document.documentElement;
    if (next === 'light') root.dataset.mkTheme = 'light';
    else delete root.dataset.mkTheme;
    try {
      localStorage.setItem(MK_THEME_KEY, next);
    } catch {
      // Private mode: the switch still applies to this page.
    }
  }

  const label = theme === 'light' ? t('toDark') : t('toLight');
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className={cn(
        'text-mk-body hover:text-mk-heading border-mk-border hover:bg-mk-surface-2 inline-flex h-9 w-9 items-center justify-center rounded-full border transition-colors',
        className
      )}
    >
      {theme === 'light' ? <Moon aria-hidden className="h-4 w-4" /> : <Sun aria-hidden className="h-4 w-4" />}
    </button>
  );
}
