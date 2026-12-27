import {
  CalendarDays,
  Globe,
  History,
  Luggage,
  Map,
  MicVocal,
  PackageCheck,
  SearchCheck,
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
  /** In a phone's bottom bar, which has room for four; the rest is under "More" there. */
  phone?: true;
}

/** Everyday pages. */
export const NAV: NavItem[] = [
  { href: '/', label: 'Concerts', icon: Music, phone: true },
  { href: '/artists', label: 'Artists', icon: MicVocal },
  { href: '/calendar', label: 'Calendar', icon: CalendarDays, phone: true },
  { href: '/map', label: 'Map', icon: Map, phone: true },
  { href: '/trips', label: 'Trips', icon: Luggage, phone: true },
  { href: '/countries', label: 'Countries', icon: Globe },
  { href: '/friends', label: 'Friends', icon: Users },
];

/** Admin tools: kept apart from the everyday pages, in their own menu. */
export const ADMIN_NAV: NavItem[] = [
  { href: '/admin/users', label: 'Users', icon: UserCog },
  { href: '/admin/settings', label: 'Global settings', icon: SlidersHorizontal },
  { href: '/admin/audit', label: 'Audit log', icon: History },
  { href: '/admin/ingest', label: 'Deliveries', icon: PackageCheck },
  { href: '/admin/search', label: 'Concert search', icon: SearchCheck },
];

/** The nav item a page belongs to: a concert is under Concerts, an artist under Artists, a plan under Trips. */
export function isActive(href: string, pathname: string): boolean {
  if (href === '/') return pathname === '/' || pathname.startsWith('/concerts/');
  return pathname === href || pathname.startsWith(`${href}/`);
}
