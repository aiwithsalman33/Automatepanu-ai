import type { Metadata } from "next";
import type { ReactNode } from "react";
import { IntlProvider } from "@/components/intl-provider";
import { SurfaceSync } from "@/components/layout/surface-sync";
import { AuthBrandPanel } from "@/components/auth/auth-brand-panel";

// Shared metadata for auth pages (login / signup / forgot-password).
// None of these should be indexed — they'd compete with the marketing
// landing in SERPs and offer nothing to a searcher who hasn't already
// signed up. Each page still gets its own <title> via its own
// metadata.title override below the route group layout.
export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <IntlProvider>
      <SurfaceSync value="app" />
      {/* Brand panel on the left (lg and up), the form on the right. */}
      <div className="grid min-h-dvh lg:grid-cols-2">
        <AuthBrandPanel />
        <div className="min-w-0">{children}</div>
      </div>
    </IntlProvider>
  );
}
