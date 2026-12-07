import { Check } from 'lucide-react';
import { getTranslations } from 'next-intl/server';

import { BrandLogo } from '@/components/brand-logo';
import { brand } from '@/config/brand';

/**
 * Left half of the sign-in, sign-up and password pages on large screens:
 * the dark brand panel from the marketing site (logo, tagline, three
 * product points), so leaving the website for the app feels like one
 * product. Hidden below lg, where the form card shows the logo instead.
 */
export async function AuthBrandPanel() {
  const t = await getTranslations('Marketing.hero');
  return (
    <aside
      className="relative hidden flex-col justify-between overflow-hidden p-12 text-white lg:flex"
      style={{
        background:
          'radial-gradient(70% 55% at 90% 5%, rgb(99 102 241 / 0.28), transparent 70%), radial-gradient(50% 45% at 0% 100%, rgb(37 211 102 / 0.1), transparent 70%), #09090b',
      }}
    >
      <BrandLogo tone="dark" className="h-10 self-start" priority />
      <div className="max-w-md">
        <p className="text-4xl leading-[1.1] font-bold tracking-[-0.035em] text-balance">{brand.tagline}</p>
        <ul className="mt-8 space-y-3 text-[15px] text-zinc-300">
          {(['official', 'byok', 'roles'] as const).map((k) => (
            <li key={k} className="flex items-center gap-2.5">
              <Check aria-hidden className="size-4 text-emerald-400" />
              {t(`ticks.${k}`)}
            </li>
          ))}
        </ul>
      </div>
      <p className="text-sm text-zinc-500">© {new Date().getFullYear()} {brand.shortName}</p>
    </aside>
  );
}
