"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronsLeft, ChevronsRight } from "lucide-react";

import { BrandMark } from "@/components/brand-logo";
import { brand } from "@/config/brand";
import { useRailCollapsed } from "@/hooks/use-rail-collapsed";
import { cn } from "@/lib/utils";
import { NAV_GROUPS, PRIMARY_NAV, SETTINGS_NAV, isActive, type NavEntry } from "./nav-config";
import { ProfileMenu } from "./profile-menu";

/** Hidden visually (kept for screen readers) when the rail is collapsed. */
const LABEL = "in-data-[rail=collapsed]:sr-only";

function SidebarLink({ entry, pathname, badge }: { entry: NavEntry; pathname: string; badge?: number }) {
  const t = useTranslations("Shell");
  const active = isActive(entry.href, pathname);
  const Icon = entry.icon;
  const title = t(`title.${entry.title}`);
  return (
    <Link
      href={entry.href}
      aria-current={active ? "page" : undefined}
      title={title}
      className={cn(
        "group relative flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors in-data-[rail=collapsed]:justify-center in-data-[rail=collapsed]:px-0",
        active
          ? "bg-primary-soft font-semibold text-primary-soft-foreground before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-r-full before:bg-primary"
          : "text-foreground/80 hover:bg-muted hover:text-foreground"
      )}
    >
      <Icon
        className={cn("size-[18px] shrink-0", active ? "text-primary" : "text-muted-foreground group-hover:text-foreground")}
        aria-hidden
      />
      <span className={cn("min-w-0 flex-1 truncate", LABEL)}>{title}</span>
      {badge ? (
        <>
          <span
            aria-hidden
            className="min-w-5 rounded-full bg-primary px-1.5 text-center text-[11px] leading-5 font-semibold text-primary-foreground tabular-nums in-data-[rail=collapsed]:absolute in-data-[rail=collapsed]:top-1 in-data-[rail=collapsed]:right-1 in-data-[rail=collapsed]:min-w-4 in-data-[rail=collapsed]:px-1 in-data-[rail=collapsed]:text-[10px] in-data-[rail=collapsed]:leading-4"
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
 * Desktop navigation (lg+): a white sidebar beside the grey page. Product
 * name, the sections under small uppercase group labels (CRM, Marketing,
 * Automation), then Settings, the account menu and the collapse button.
 * The active section is an indigo tint with an accent bar on the left.
 * Collapsed, it narrows to icons (names become tooltips and stay for
 * screen readers). Hidden below lg, where the bottom tab bar takes over.
 * `unread` (chats) comes from the shell, which subscribes once.
 */
export function Rail({ unread }: { unread: number }) {
  const t = useTranslations("Shell");
  const pathname = usePathname();
  const [collapsed, toggleCollapsed] = useRailCollapsed();
  const top = PRIMARY_NAV.filter((e) => !e.group);

  const renderEntry = (entry: NavEntry) => (
    <li key={entry.href}>
      <SidebarLink entry={entry} pathname={pathname} badge={entry.href === "/inbox" ? unread : undefined} />
    </li>
  );

  return (
    <aside className="fixed inset-y-0 left-0 z-40 hidden w-(--rail-w) flex-col border-r border-sidebar-border bg-sidebar transition-[width] duration-200 lg:flex">
      <div className="flex h-(--topbar-h) shrink-0 items-center px-4 in-data-[rail=collapsed]:justify-center in-data-[rail=collapsed]:px-0">
        <Link
          href="/dashboard"
          aria-label={t("homeLink")}
          className="flex items-center gap-2.5 rounded-md p-1 text-foreground"
        >
          <BrandMark className="size-7" />
          <span className={cn("text-base font-semibold tracking-tight", LABEL)}>{brand.shortName}</span>
        </Link>
      </div>
      <nav aria-label={t("primaryNav")} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-3">
          <ul className="space-y-1">{top.map(renderEntry)}</ul>
          {NAV_GROUPS.map((group) => {
            const entries = PRIMARY_NAV.filter((e) => e.group === group);
            const labelId = `nav-group-${group}`;
            return (
              <div key={group} className="mt-6 in-data-[rail=collapsed]:mt-3 in-data-[rail=collapsed]:border-t in-data-[rail=collapsed]:border-sidebar-border in-data-[rail=collapsed]:pt-3">
                <p
                  id={labelId}
                  className={cn("mb-1.5 px-3 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase", LABEL)}
                >
                  {t(`navGroup.${group}`)}
                </p>
                <ul aria-labelledby={labelId} className="space-y-1">
                  {entries.map(renderEntry)}
                </ul>
              </div>
            );
          })}
        </div>
        <div className="space-y-1 border-t border-sidebar-border p-3">
          <ul>{renderEntry(SETTINGS_NAV)}</ul>
          <ProfileMenu />
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? t("expandSidebar") : t("collapseSidebar")}
            title={collapsed ? t("expandSidebar") : t("collapseSidebar")}
            className="flex h-8 w-full items-center gap-2 rounded-md px-3 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground in-data-[rail=collapsed]:justify-center in-data-[rail=collapsed]:px-0"
          >
            {collapsed ? <ChevronsRight className="size-4" aria-hidden /> : <ChevronsLeft className="size-4" aria-hidden />}
            <span className={LABEL}>{t("collapse")}</span>
          </button>
        </div>
      </nav>
    </aside>
  );
}
