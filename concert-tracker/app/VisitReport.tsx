'use client';

import type { Visit } from '@/lib/visits';
import { useNews } from './useNews';

/** Reports the page load where there is no concert list yet: the first visit counts too. */
export default function VisitReport({ visit }: { visit: Visit }) {
  useNews(visit);
  return null;
}
