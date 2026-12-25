/**
 * How a backup goes to the server (#326): packed in the browser, because the server takes 10 MB at a time
 * (Next's own limit for what passes proxy.ts, which cuts off whatever is longer). For the browser, too.
 */

/** What the server takes of a packed file, and of what is in it: some fifteen years of plays. */
export const MAX_PACKED = 9_500_000;
export const MAX_BYTES = 40_000_000;
export const TOO_LARGE = 'This file is too large for a backup from this app.';

export async function pack(file: Blob): Promise<Blob> {
  return new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob();
}
