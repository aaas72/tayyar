"use client";

import type { SessionInfo } from "@tayyar/shared";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  ChevronDownIcon,
  HomeIcon,
  KeyIcon,
  LogoIcon,
  MenuIcon,
  PersonIcon,
  PlusIcon,
  ProjectIcon,
  QuestionIcon,
  RepoIcon,
  ShieldIcon,
  SignOutIcon,
  XIcon,
} from "@/components/icons";
import { NotificationBell } from "@/components/notification-bell";
import { SearchBox } from "@/components/search-box";
import { ThemeSwitch } from "@/components/theme-switch";
import { Avatar, Menu, MenuDivider, MenuHeading, menuItemClass } from "@/components/ui";
import { ACCOUNT_SECTIONS } from "@/lib/account";
import { adminHome, adminSectionsFor } from "@/lib/admin";
import { menuKey, useCurrentRepo, usePageSections, repoSections } from "@/lib/repo-nav";
import { repoHref } from "@/lib/repo";
import { canCreateProjects } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { useMessages, type Messages } from "@/i18n";
import { LanguageSwitch } from "@/i18n/language-switch";

type User = SessionInfo["user"];

/**
 * Application frame (ADR-045 §1): a fixed left menu with the sections and,
 * inside a repository, the administration or the account settings, their own
 * pages as a second group (§2, ADR-055 §2); a slim bar above the
 * content with notifications, the create menu and the account menu. Below
 * 1024 px the menu is a drawer (§3). Without an active session there is no
 * menu, only the brand and sign in / sign out.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { state, logout } = useSession();
  const m = useMessages();
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const [drawer, setDrawer] = useState(false);
  const closeDrawer = useCallback(() => setDrawer(false), []);
  const user = state.status === "authenticated" && state.info.session.state === "ACTIVE" ? state.info.user : null;

  const signOut = async () => {
    await logout();
    router.replace("/login");
  };

  // One tree for every session state: the page stays at the same place, so
  // finishing MFA (MFA_ENROLLMENT → ACTIVE) adds the menus without remounting
  // the page and losing its state (the recovery codes on /mfa-setup).
  return (
    <div className="flex min-h-screen w-full flex-1">
      {user && (
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col overflow-y-auto border-r border-line bg-subtle lg:flex">
          <div className="flex h-14 shrink-0 items-center px-5">
            <Brand />
          </div>
          <Sidebar user={user} pathname={pathname} />
        </aside>
      )}
      {drawer && user && <Drawer onClose={closeDrawer} user={user} pathname={pathname} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-canvas px-4 lg:px-6">
          {user && (
            <button
              type="button"
              aria-label={m.frame.openMenu}
              aria-expanded={drawer}
              aria-controls="app-drawer"
              className="flex h-8 w-8 items-center justify-center rounded-md border border-line bg-canvas text-muted hover:text-fg lg:hidden"
              onClick={() => setDrawer(true)}
            >
              <MenuIcon />
            </button>
          )}
          <span className={user ? "lg:hidden" : ""}>
            <Brand />
          </span>
          <RepoCrumb pathname={pathname} />
          {user && <SectionCrumb user={user} pathname={pathname} />}
          <span className="flex-1" />
          {user && state.status === "authenticated" && state.info.features?.codeSearch !== false && <SearchBox />}
          {user && <UserMenus user={user} onSignOut={signOut} />}
          {state.status === "authenticated" && !user && (
            <button type="button" className="rounded-md px-2.5 py-1.5 text-sm text-muted hover:bg-inset hover:text-fg" onClick={signOut}>
              {m.common.signOut}
            </button>
          )}
          {/* Not on the sign-in pages themselves, where it only repeats the form. */}
          {state.status === "anonymous" && !pathname.startsWith("/login") && (
            <Link href="/login" className="rounded-md px-2.5 py-1.5 text-sm font-medium text-fg hover:bg-inset">
              {m.common.signIn}
            </Link>
          )}
        </header>
        {children}
      </div>
    </div>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2 rounded-md font-semibold text-fg">
      <LogoIcon size={24} className="text-brand" />
      <span className="text-[15px] tracking-tight">Tayyar</span>
    </Link>
  );
}

/** "namespace / repo" in the bar while a repository page is open (wide screens). */
function RepoCrumb({ pathname }: { pathname: string }) {
  const current = useCurrentRepo(pathname);
  if (!current) return null;
  return (
    <span className="hidden min-w-0 truncate text-[15px] text-muted lg:block">
      {current.repo.namespace} / <span className="font-semibold text-fg">{current.repo.slug}</span>
    </span>
  );
}

/** Administration and account settings: where their pages live (ADR-055 §2). */
function sectionGroup(user: User, pathname: string, m: Messages): { label: string; items: { key: string; href: string; label: string; icon: ReactNode }[]; active: string } | null {
  const [, top, sub = ""] = pathname.split("/");
  if (top === "admin") {
    const items = adminSectionsFor(user.systemRole).map((s) => ({ ...s, label: m.adminSections[s.id] }));
    return items.length ? { label: m.frame.administration, items, active: sub } : null;
  }
  if (top === "settings") return { label: m.frame.accountSettings, items: ACCOUNT_SECTIONS.map((s) => ({ ...s, label: m.account[s.key] })), active: sub };
  return null;
}

/** "Yönetim / Kullanıcılar" in the bar on administration and settings pages (wide screens). */
function SectionCrumb({ user, pathname }: { user: User; pathname: string }) {
  const m = useMessages();
  const group = sectionGroup(user, pathname, m);
  const page = group?.items.find((i) => i.key === group.active);
  if (!group || !page) return null;
  return (
    <span className="hidden min-w-0 truncate text-[15px] text-muted lg:block">
      {group.label} / <span className="font-semibold text-fg">{page.label}</span>
    </span>
  );
}

function Sidebar({ user, pathname }: { user: User; pathname: string }) {
  const m = useMessages();
  const current = useCurrentRepo(pathname);
  const group = sectionGroup(user, pathname, m);
  const pageSections = usePageSections();
  const sections = [
    { href: "/", label: m.nav.home, icon: <HomeIcon />, on: pathname === "/" },
    { href: "/repos", label: m.nav.repos, icon: <RepoIcon />, on: pathname.startsWith("/repos") },
    { href: "/projects", label: m.nav.projects, icon: <ProjectIcon />, on: pathname.startsWith("/projects") },
    ...(adminHome(user.systemRole) ? [{ href: adminHome(user.systemRole)!, label: m.nav.admin, icon: <ShieldIcon />, on: pathname.startsWith("/admin") }] : []),
    { href: "/help", label: m.nav.help, icon: <QuestionIcon />, on: pathname.startsWith("/help") },
  ];
  return (
    <div className="flex flex-col gap-5 px-3 pb-6 pt-2">
      <nav aria-label={m.frame.mainMenu} className="flex flex-col gap-0.5">
        {sections.map((s) => (
          <MenuLink key={s.href} href={s.href} on={s.on} icon={s.icon}>
            {s.label}
          </MenuLink>
        ))}
      </nav>
      {current && (
        <nav aria-label={m.frame.thisRepo} className="flex flex-col gap-0.5">
          <h2 className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{m.frame.thisRepo}</h2>
          <Link
            href={repoHref(current.repo.fullName)}
            className="flex min-w-0 items-center gap-2 rounded-md px-3 py-1.5 text-sm font-semibold text-fg hover:bg-inset"
            title={current.repo.fullName}
          >
            <span className="text-muted">{current.repo.namespaceKind === "PROJECT" ? <ProjectIcon /> : <RepoIcon />}</span>
            <span className="truncate">{current.repo.slug}</span>
          </Link>
          {repoSections(current.repo, m).map((item) => (
            <div key={item.key} className="flex flex-col gap-0.5">
              <MenuLink href={item.href} on={item.key === menuKey(current.active)} icon={item.icon} nested>
                <span className="flex-1">{item.label}</span>
                {item.counter}
              </MenuLink>
              {item.key === menuKey(current.active) && pageSections && pageSections.items.length > 0 && (
                <ul aria-label={m.frame.thisPage} className="flex flex-col gap-0.5">
                  {pageSections.items.map((s) => (
                    <li key={s.id}>
                      <a
                        href={`#${s.id}`}
                        aria-current={s.id === pageSections.active ? "location" : undefined}
                        className={`block rounded-md py-1 pl-[3.25rem] pr-3 text-[13px] hover:bg-inset ${s.danger ? "text-danger" : s.id === pageSections.active ? "font-semibold text-fg" : "text-muted"}`}
                      >
                        {s.label}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </nav>
      )}
      {group && (
        <nav aria-label={group.label} className="flex flex-col gap-0.5">
          <h2 className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{group.label}</h2>
          {group.items.map((item) => (
            <MenuLink key={item.key} href={item.href} on={item.key === group.active} icon={item.icon} nested>
              {item.label}
            </MenuLink>
          ))}
        </nav>
      )}
    </div>
  );
}

/** A menu entry: the current one has a grey tint (ADR-063) and the teal bar (ADR-045 §4). */
function MenuLink({ href, on, icon, nested, children }: { href: string; on: boolean; icon?: ReactNode; nested?: boolean; children: ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={on ? "page" : undefined}
      className={`relative flex items-center gap-2.5 rounded-md py-1.5 pr-3 text-sm ${nested ? "pl-6" : "pl-3"} ${
        on
          ? "bg-selected font-semibold text-fg before:absolute before:-left-3 before:top-1.5 before:bottom-1.5 before:w-1 before:rounded-r-full before:bg-brand"
          : "text-fg hover:bg-selected"
      }`}
    >
      {icon && <span className={on ? "text-fg" : "text-muted"}>{icon}</span>}
      {children}
    </Link>
  );
}

/** The left menu as a drawer on narrow screens: Escape, the backdrop or any link closes it. */
function Drawer({ user, pathname, onClose }: { user: User; pathname: string; onClose: () => void }) {
  const m = useMessages();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("a")) onClose();
  };
  return (
    <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label={m.frame.menu}>
      <div className="absolute inset-0 bg-black/40" aria-hidden="true" onClick={onClose} />
      <div id="app-drawer" className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-r border-line bg-canvas shadow-xl" onClick={onClick}>
        <div className="flex h-14 shrink-0 items-center justify-between px-5">
          <Brand />
          <button ref={closeRef} type="button" aria-label={m.frame.closeMenu} className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-inset hover:text-fg" onClick={onClose}>
            <XIcon />
          </button>
        </div>
        <Sidebar user={user} pathname={pathname} />
      </div>
    </div>
  );
}

function UserMenus({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const m = useMessages();
  const admin = adminSectionsFor(user.systemRole);
  return (
    <>
      <NotificationBell />
      <Menu
        label={m.frame.create}
        summary={
          <>
            <PlusIcon />
            <ChevronDownIcon size={12} />
          </>
        }
        summaryClassName="h-8 border border-line px-2 text-muted hover:text-fg"
        width="w-48"
      >
        <Link href="/repos/new" className={menuItemClass}>
          <RepoIcon /> {m.frame.newRepo}
        </Link>
        {canCreateProjects(user.systemRole) && (
          <Link href="/projects/new" className={menuItemClass}>
            <ProjectIcon /> {m.frame.newProject}
          </Link>
        )}
      </Menu>
      <Menu label={m.frame.accountMenu} summary={<Avatar name={user.username} size={32} />} summaryClassName="ml-1">
        <MenuHeading>
          {m.frame.signedInAs} <strong className="text-fg">{user.username}</strong>
        </MenuHeading>
        <MenuDivider />
        <Link href={`/${user.username}`} className={menuItemClass}>
          <PersonIcon /> {m.frame.myProfile}
        </Link>
        <Link href="/settings/security" className={menuItemClass}>
          <ShieldIcon /> {m.account.security}
        </Link>
        <Link href="/settings/ssh-keys" className={menuItemClass}>
          <KeyIcon /> {m.account["ssh-keys"]}
        </Link>
        {admin.length > 0 && (
          <>
            <MenuDivider />
            <MenuHeading>{m.frame.administration}</MenuHeading>
            {admin.map((section) => (
              <Link key={section.key} href={section.href} className={menuItemClass}>
                {section.icon} {m.adminSections[section.id]}
              </Link>
            ))}
          </>
        )}
        <MenuDivider />
        <ThemeSwitch />
        <LanguageSwitch />
        <MenuDivider />
        <button type="button" className={menuItemClass} onClick={onSignOut}>
          <SignOutIcon /> {m.common.signOut}
        </button>
      </Menu>
    </>
  );
}
