import {
  CalendarDays,
  Globe,
  History,
  Map,
  MicVocal,
  PackageCheck,
  SlidersHorizontal,
  Music,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

/** Everyday pages. On a phone the first four are in the bottom bar, the rest under "More". */
export const NAV: NavItem[] = [
  { href: '/', label: 'Concerts', icon: Music },
  { href: '/artists', label: 'Artists', icon: MicVocal },
  { href: '/calendar', label: 'Calendar', icon: CalendarDays },
  { href: '/map', label: 'Map', icon: Map },
  { href: '/countries', label: 'Countries', icon: Globe },
  { href: '/friends', label: 'Friends', icon: Users },
];
export const BOTTOM_BAR_ITEMS = 4;

/** Admin tools: kept apart from the everyday pages, in their own menu. */
export const ADMIN_NAV: NavItem[] = [
  { href: '/admin/users', label: 'Users', icon: UserCog },
  { href: '/admin/settings', label: 'Global settings', icon: SlidersHorizontal },
  { href: '/admin/audit', label: 'Audit log', icon: History },
  { href: '/admin/ingest', label: 'Deliveries', icon: PackageCheck },
];

/** The nav item a page belongs to: a concert is under Concerts, and so is a trip around one; an artist under Artists. */
export function isActive(href: string, pathname: string): boolean {
  if (href === '/') return pathname === '/' || pathname.startsWith('/concerts/') || pathname.startsWith('/trips/');
  return pathname === href || pathname.startsWith(`${href}/`);
}
