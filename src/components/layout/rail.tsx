"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { BrandMark } from "@/components/brand-logo";
import { brand } from "@/config/brand";
import { cn } from "@/lib/utils";
import { NAV_GROUPS, PRIMARY_NAV, SETTINGS_NAV, isActive, type NavEntry } from "./nav-config";
import { ProfileMenu } from "./profile-menu";

function SidebarLink({ entry, pathname, badge }: { entry: NavEntry; pathname: string; badge?: number }) {
  const t = useTranslations("Shell");
  const active = isActive(entry.href, pathname);
  const Icon = entry.icon;
  return (
    <Link
      href={entry.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors",
        active
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
          : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground"
      )}
    >
      <Icon
        className={cn("size-4 shrink-0", active ? "text-foreground" : "text-muted-foreground group-hover:text-foreground")}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate">{t(`title.${entry.title}`)}</span>
      {badge ? (
        <>
          <span
            aria-hidden
            className="min-w-5 rounded-full bg-primary px-1.5 text-center text-[11px] leading-5 font-semibold text-primary-foreground tabular-nums"
          >
            {badge > 99 ? "99+" : badge}
          </span>
          <span className="sr-only">{t("unreadChats", { count: badge })}</span>
        </>
      ) : null}
    </Link>
  );
}

/**
 * Desktop navigation (lg+): a 240px sidebar. Product name, the sections
 * grouped (CRM, Marketing, Automation) under small labels, then Settings
 * and the account menu at the bottom. The active section is a neutral
 * fill, not a colour. Hidden below lg, where the bottom tab bar takes
 * over. The list scrolls on very short screens.
 * `unread` (chats) comes from the shell, which subscribes once.
 */
export function Rail({ unread }: { unread: number }) {
  const t = useTranslations("Shell");
  const pathname = usePathname();
  const top = PRIMARY_NAV.filter((e) => !e.group);

  const renderEntry = (entry: NavEntry) => (
    <li key={entry.href}>
      <SidebarLink entry={entry} pathname={pathname} badge={entry.href === "/inbox" ? unread : undefined} />
    </li>
  );

  return (
    <aside className="fixed inset-y-0 left-0 z-40 hidden w-(--rail-w) flex-col border-r border-sidebar-border bg-sidebar lg:flex">
      <div className="flex h-(--topbar-h) shrink-0 items-center px-4">
        <Link
          href="/dashboard"
          aria-label={t("homeLink")}
          className="-mx-1 flex items-center gap-2 rounded-md px-1 py-1 text-foreground"
        >
          <BrandMark className="size-6" />
          <span className="text-[15px] font-semibold tracking-tight">{brand.shortName}</span>
        </Link>
      </div>
      <nav aria-label={t("primaryNav")} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          <ul className="space-y-0.5">{top.map(renderEntry)}</ul>
          {NAV_GROUPS.map((group) => {
            const entries = PRIMARY_NAV.filter((e) => e.group === group);
            const labelId = `nav-group-${group}`;
            return (
              <div key={group} className="mt-5">
                <p id={labelId} className="mb-1 px-2 text-xs font-medium text-muted-foreground">
                  {t(`navGroup.${group}`)}
                </p>
                <ul aria-labelledby={labelId} className="space-y-0.5">
                  {entries.map(renderEntry)}
                </ul>
              </div>
            );
          })}
        </div>
        <div className="space-y-1 border-t border-sidebar-border p-3">
          <ul>{renderEntry(SETTINGS_NAV)}</ul>
          <ProfileMenu />
        </div>
      </nav>
    </aside>
  );
}
