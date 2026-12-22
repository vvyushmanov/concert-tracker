import { ChildProcess } from 'child_process';

// Metadata refresh state - per user
export const metadataRefreshState = new Map<number, {
  isRefreshing: boolean;
  process: ChildProcess | null;
  startTime: number;
}>();

// Global (all-artists) metadata refresh state - admin only, single-flight
export const globalMetadataRefreshState: {
  isRefreshing: boolean;
  process: ChildProcess | null;
  startTime: number;
} = { isRefreshing: false, process: null, startTime: 0 };
