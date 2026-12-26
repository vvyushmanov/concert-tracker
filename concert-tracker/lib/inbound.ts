/**
 * Counts what this server answers (#390): the responses by status and time, and the errors nobody caught,
 * by the page they happened on. For the metrics, and with them the alert that something is broken.
 *
 * Node tells of every response, so also of a 500 that an API route gives after it has caught the error.
 * Next.js tells of the errors: one in the middle of a page comes after its status, which was 200.
 *
 * A 500 is a fault of ours. 502 and 503 are answers: a service doesn't work, or isn't set up.
 */
import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Instrumentation } from 'next';
import { countRequest, noRequests, type RequestStats } from '@/lib/requestStats';

export type Kind = 'page' | 'api' | 'asset';

export function kindOf(url: string): Kind {
  const path = url.split(/[?#]/, 1)[0];
  if (path.startsWith('/api/')) return 'api';
  return path.startsWith('/_next/') || /\.\w+$/.test(path) ? 'asset' : 'page';
}

/** The path without what is one user's or one concert's: no query, and * for an ID or a token. */
export const plainPath = (url: string): string =>
  url.split(/[?#]/, 1)[0].split('/').map((part) => (/\d/.test(part) || part.length > 24 ? '*' : part)).join('/');

interface State {
  responses: Map<Kind, RequestStats>;
  /** How many errors, by the route's pattern and what it did: render, route, action, proxy. */
  errors: Map<string, { route: string; type: string; count: number }>;
  watching: boolean;
}
/** On globalThis, as in lib/outbound.ts. */
const state = ((globalThis as { __inbound?: State }).__inbound ??= { responses: new Map(), errors: new Map(), watching: false });

export const inboundStats = (): { responses: ReadonlyMap<Kind, RequestStats>; errors: { route: string; type: string; count: number }[] } =>
  ({ responses: state.responses, errors: [...state.errors.values()] });

/** From now on every response is counted, once it is sent. One whose reader has left isn't. */
export function watchResponses(): void {
  if (state.watching) return;
  state.watching = true;
  // From 0 on, so that the first 500 is an increase.
  for (const kind of ['page', 'api'] as const) state.responses.set(kind, { ...noRequests(), codes: { 500: 0 } });
  const open = new WeakMap<object, number>();
  subscribe('http.server.request.start', (message) => { open.set((message as { request: IncomingMessage }).request, performance.now()); });
  subscribe('http.server.response.finish', (message) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    const url = request.url ?? '/';
    const since = open.get(request) ?? performance.now();
    countRequest(state.responses, kindOf(url), String(response.statusCode), (performance.now() - since) / 1000);
    if (response.statusCode === 500) console.error(`[http] ${request.method} ${plainPath(url)} answered 500`);
  });
}

/** Next.js calls it for each error that a page, an API route or an action didn't catch (instrumentation.ts). It logs the error itself, but not where. */
export const countError: Instrumentation.onRequestError = (error, request, { routePath, routeType }) => {
  const route = routePath.replace(/\/(route|page)$/, '') || '/';
  const key = `${routeType} ${route}`;
  const known = state.errors.get(key);
  if (known) known.count++;
  else state.errors.set(key, { route, type: routeType, count: 1 });
  console.error(`[http] ${request.method} ${route} (${routeType}) threw ${error instanceof Error ? error.name : typeof error}`);
};
