/**
 * Server-rendered marketing building blocks: FeatureCard, ToolCard,
 * FaqAccordion (native <details>: zero JS, keyboard accessible),
 * LogoMarquee, CtaBand.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ChevronDown, Code2, Link2, QrCode, Type } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { MarketingLogo } from '@/content/marketing/logos';
import { Badge, Container, MkButton } from './primitives';

export function FeatureCard({
  title,
  desc,
  visual,
  badge,
  className,
}: {
  title: string;
  desc: string;
  visual?: ReactNode;
  badge?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'mk-lift border-mk-border flex flex-col rounded-xl border bg-white p-6',
        className
      )}
    >
      {visual && (
        <div className="bg-mk-bg-alt border-mk-border mb-5 rounded-lg border p-4">{visual}</div>
      )}
      <div className="flex items-center gap-2">
        <h3 className="text-base font-semibold">{title}</h3>
        {badge && <Badge tone="outline">{badge}</Badge>}
      </div>
      <p className="text-mk-body mt-2 text-sm">{desc}</p>
    </div>
  );
}

const TOOL_ICONS = {
  link: Link2,
  qr: QrCode,
  format: Type,
  widget: Code2,
} as const;

export function ToolCard({
  href,
  name,
  desc,
  icon,
  cta,
}: {
  href: string;
  name: string;
  desc: string;
  icon: keyof typeof TOOL_ICONS;
  cta: string;
}) {
  const Icon = TOOL_ICONS[icon];
  return (
    <Link
      href={href}
      className="mk-lift group border-mk-border flex flex-col rounded-xl border bg-white p-6"
    >
      <span className="border-mk-border text-mk-heading inline-flex h-9 w-9 items-center justify-center rounded-lg border">
        <Icon aria-hidden className="h-4 w-4" />
      </span>
      <h3 className="mt-4 font-semibold">{name}</h3>
      <p className="text-mk-body mt-1 flex-1 text-sm">{desc}</p>
      <span className="text-mk-primary mt-4 text-sm font-medium group-hover:underline">
        {cta} →
      </span>
    </Link>
  );
}

export function FaqAccordion({ items }: { items: { q: string; a: string }[] }) {
  return (
    <div className="divide-mk-border border-mk-border mx-auto max-w-3xl divide-y rounded-xl border bg-white">
      {items.map((it) => (
        <details key={it.q} className="group px-5 py-1 sm:px-6">
          <summary className="text-mk-heading flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-left font-medium [&::-webkit-details-marker]:hidden">
            {it.q}
            <ChevronDown
              aria-hidden
              className="text-mk-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180"
            />
          </summary>
          <p className="text-mk-body pb-5">{it.a}</p>
        </details>
      ))}
    </div>
  );
}

export function LogoMarquee({
  title,
  logos,
  placeholderLabel,
}: {
  title: string;
  logos: MarketingLogo[];
  placeholderLabel: string;
}) {
  const row = [...logos, ...logos]; // duplicated for a seamless loop
  return (
    <div className="border-mk-border border-y bg-white py-10">
      <Container>
        <p className="text-mk-muted text-center text-sm font-medium">
          {title}
        </p>
      </Container>
      <div className="mk-marquee relative mt-6 overflow-hidden [mask-image:linear-gradient(90deg,transparent,#000_10%,#000_90%,transparent)]">
        <ul className="mk-marquee-track flex w-max gap-10">
          {row.map((logo, i) => (
            <li
              key={i}
              aria-hidden={i >= logos.length}
              className="flex h-16 w-44 shrink-0 items-center justify-center"
            >
              {logo.src ? (
                <span
                  className={`flex h-full w-full items-center justify-center ${
                    logo.background ? 'rounded-xl px-3 py-2' : ''
                  }`}
                  style={logo.background ? { backgroundColor: logo.background } : undefined}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={logo.src}
                    alt={i >= logos.length ? '' : logo.name}
                    title={logo.name}
                    loading="lazy"
                    decoding="async"
                    className="max-h-12 max-w-full object-contain"
                  />
                </span>
              ) : (
                <span
                  title={placeholderLabel}
                  className="border-mk-border text-mk-muted flex h-10 w-36 items-center justify-center rounded-lg border border-dashed text-xs font-medium"
                >
                  {logo.name}
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function CtaBand({
  title,
  subtitle,
  primary,
  secondary,
}: {
  title: string;
  subtitle: string;
  primary: { label: string; href: string };
  secondary: { label: string; href: string };
}) {
  return (
    <section className="bg-mk-bg py-16 sm:py-20" aria-labelledby="mk-cta-title">
      <Container>
        <div className="rounded-2xl bg-zinc-950 px-6 py-14 text-center sm:px-12">
          <h2
            id="mk-cta-title"
            className="text-3xl !text-white sm:text-4xl"
          >
            {title}
          </h2>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-zinc-300">
            {subtitle}
          </p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <MkButton href={primary.href} variant="white" size="lg">
              {primary.label}
            </MkButton>
            <MkButton href={secondary.href} variant="outlineWhite" size="lg">
              {secondary.label}
            </MkButton>
          </div>
        </div>
      </Container>
    </section>
  );
}
