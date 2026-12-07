/**
 * Marketing site theme. Dark is the default; a visitor can switch to
 * light. The choice lives in localStorage and as data-mk-theme="light"
 * on <html> (set before first paint by the boot script in
 * src/app/layout.tsx). It only affects the marketing site (.mk).
 */
export const MK_THEME_KEY = 'mk-theme';
export type MkTheme = 'dark' | 'light';
