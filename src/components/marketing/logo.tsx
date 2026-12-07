import { BrandLogo, BrandMark } from '@/components/brand-logo';
import { cn } from '@/lib/utils';

/** The square brand icon (public/brand/axxeler-mark-512.png). */
export function LogoMark({ className }: { className?: string }) {
  return <BrandMark className={className} />;
}

/**
 * The full logo for the marketing site. Both inks are rendered and the
 * site theme shows one (globals.css: .mk-ink-light / .mk-ink-dark), so
 * the right logo is there on first paint.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <>
      <BrandLogo tone="dark" priority className={cn('mk-ink-light h-10 sm:h-11', className)} />
      <BrandLogo tone="light" priority className={cn('mk-ink-dark h-10 sm:h-11', className)} />
    </>
  );
}
