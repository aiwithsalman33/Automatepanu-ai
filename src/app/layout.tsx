import type { Metadata, Viewport } from "next";
import { getLocale, getTranslations } from 'next-intl/server';
import { Inter, JetBrains_Mono } from "next/font/google";
import Script from "next/script";
import { MK_THEME_KEY } from "@/lib/marketing-theme";
import { RAIL_KEY } from "@/lib/rail-state";
import "./globals.css";
import { ThemeProvider } from "@/hooks/use-theme";
import { brand } from "@/config/brand";
import { ThemedToaster } from "@/components/themed-toaster";
import {
  DEFAULT_MODE,
  DEFAULT_THEME,
  MODE_STORAGE_KEY,
  MODES,
  STORAGE_KEY,
  THEME_IDS,
  APP_SURFACE_PREFIXES,
} from "@/lib/themes";

// Inter is the one font for the whole product: marketing site, auth,
// user panel and admin. A neutral, screen-first grotesque built for UI
// text at small sizes, with tabular figures for numbers in tables and
// charts. Self-hosted by next/font at build time, so nothing is
// requested from Google at runtime. Variable weight axis (100–900); the
// UI sticks to 400–700.
const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin", "latin-ext"],
  display: "swap",
  fallback: ["ui-sans-serif", "system-ui", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"],
});

// Monospace for code, IDs and tokens (`font-mono`). preload: false: few
// pages use it, and the browser only fetches it where the CSS applies it.
const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  display: "swap",
  preload: false,
  fallback: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Metadata");
  return {
    ...metadata,
    description: t("description"),
  };
}

const metadata: Metadata = {
  title: {
    default: brand.name,
    template: `%s — ${brand.name}`,
  },
  // The app is private: noindex by default. The (marketing) layout
  // overrides this for the public site.
  robots: {
    index: false,
    follow: false,
  },
  // Icons come from the file conventions: src/app/icon.png (the logo
  // mark) and src/app/apple-icon.png.
  formatDetection: {
    email: false,
    address: false,
    telephone: false,
  },
};

export const viewport: Viewport = {
  themeColor: "#020617",
  colorScheme: "dark light",
};

// Inline boot script — runs before React hydrates so the user's
// chosen accent (data-theme) AND mode (data-mode) are on the <html>
// element before first paint. Without this every page load flashes
// the server-rendered defaults for a frame before the React tree
// mounts and applies the picked values.
//
// Kept dependency-free (no imports, no JSX) — must be a string the
// browser can run as a single <script>. Knowledge of valid ids is
// sourced from the THEME_IDS / MODES constants so adding one doesn't
// silently break the boot path.
const THEME_BOOT_SCRIPT = `
(function(){
  var d = document.documentElement;
  try {
    var THEME_KEY = ${JSON.stringify(STORAGE_KEY)};
    var THEME_DEFAULT = ${JSON.stringify(DEFAULT_THEME)};
    var THEMES = ${JSON.stringify(THEME_IDS)};
    var savedTheme = localStorage.getItem(THEME_KEY);
    d.dataset.theme = THEMES.indexOf(savedTheme) !== -1 ? savedTheme : THEME_DEFAULT;

    var MODE_KEY = ${JSON.stringify(MODE_STORAGE_KEY)};
    var MODE_DEFAULT = ${JSON.stringify(DEFAULT_MODE)};
    var MODES = ${JSON.stringify(MODES)};
    var savedMode = localStorage.getItem(MODE_KEY);
    d.dataset.mode = MODES.indexOf(savedMode) !== -1 ? savedMode : MODE_DEFAULT;

    // Marketing site theme (dark unless the visitor picked light).
    if (localStorage.getItem(${JSON.stringify(MK_THEME_KEY)}) === "light") d.dataset.mkTheme = "light";
    // Desktop sidebar collapsed to icons.
    if (localStorage.getItem(${JSON.stringify(RAIL_KEY)}) === "1") d.dataset.rail = "collapsed";
  } catch (_e) {
    d.dataset.theme = ${JSON.stringify(DEFAULT_THEME)};
    d.dataset.mode = ${JSON.stringify(DEFAULT_MODE)};
  }
  // User panel routes render the "app" token set.
  var p = location.pathname;
  var APP = ${JSON.stringify(APP_SURFACE_PREFIXES)};
  for (var i = 0; i < APP.length; i++) {
    if (p === APP[i] || p.indexOf(APP[i] + "/") === 0) { d.dataset.surface = "app"; break; }
  }
})();
`;

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();

  return (
    <html
      lang={locale}
      data-theme={DEFAULT_THEME}
      data-mode={DEFAULT_MODE}
      className={`${inter.variable} ${jetbrainsMono.variable} h-full antialiased`}
      // The `theme-boot` script below rewrites `data-theme` and
      // `data-mode` on <html> from localStorage before React hydrates,
      // so for any non-default choice the client DOM intentionally
      // differs from the server-rendered defaults. suppressHydration-
      // Warning silences the expected mismatch — it only applies to
      // this element's own attributes, so genuine mismatches in
      // children still surface.
      suppressHydrationWarning
    >
      <head>
        <Script
          id="theme-boot"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }}
        />
      </head>
      <body className="min-h-full bg-background text-foreground font-sans">
        {/* next-intl messages are provided per route group
            (src/components/intl-provider.tsx), so the public site
            doesn't download every app string. */}
        <ThemeProvider>
          {children}
          <ThemedToaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
