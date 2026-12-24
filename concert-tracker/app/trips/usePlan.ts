'use client';

import { useMemo } from 'react';
import { openPlan, type Address, type OpenPlan } from '@/lib/trips/address';
import type { TripData } from '@/lib/trips/load';
import { versions, type TripConcert, type Version } from '@/lib/trips/rules';

/** The plan an address means. `saved`: a saved trip; its versions only when they are wanted (`withVersions`). */
export function usePlan({ concerts, rules }: TripData, address: Address, { saved = false, withVersions = true } = {}): OpenPlan {
  /** The versions around the same concerts are worked out once: a phone needs a moment for them. */
  // eslint-disable-next-line react-hooks/immutability -- a cache that lives as long as this memo; what it holds changes no result
  const around = useMemo(() => {
    const known = new Map<string, Version[]>();
    return (must: TripConcert[]) => {
      if (must.length === 0 || !withVersions) return [];
      const key = must.map((c) => c.id).join();
      const list = known.get(key) ?? versions(concerts, rules, must);
      known.set(key, list);
      return list;
    };
  }, [concerts, rules, withVersions]);
  return useMemo(() => openPlan(address, concerts, rules, around, saved), [address, concerts, rules, around, saved]);
}
