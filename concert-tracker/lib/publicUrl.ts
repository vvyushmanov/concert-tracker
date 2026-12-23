/** The app's address as its users type it, for a link in a message. Null: nobody has set PUBLIC_URL. */
export function publicUrl(): string | null {
  const url = process.env.PUBLIC_URL?.trim().replace(/\/+$/, '');
  return url && /^https?:\/\//.test(url) ? url : null;
}

/** The same for a page that must work without PUBLIC_URL: then it is the address this request came to. */
export function publicOrigin(headers: Headers): string {
  const first = (name: string) => headers.get(name)?.split(',')[0].trim();
  const host = first('x-forwarded-host') || first('host') || 'localhost:3000';
  return publicUrl() ?? `${first('x-forwarded-proto') || 'http'}://${host}`;
}
