'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { RAIL_KEY } from '@/lib/rail-state';

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-rail'] });
  return () => observer.disconnect();
}
const read = () => document.documentElement.dataset.rail === 'collapsed';

/** Whether the desktop sidebar is collapsed to icons, and a toggle. */
export function useRailCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(subscribe, read, () => false);
  const toggle = useCallback(() => {
    const root = document.documentElement;
    const next = root.dataset.rail !== 'collapsed';
    if (next) root.dataset.rail = 'collapsed';
    else delete root.dataset.rail;
    try {
      localStorage.setItem(RAIL_KEY, next ? '1' : '0');
    } catch {
      // Private mode: still applies to this page.
    }
  }, []);
  return [collapsed, toggle];
}
