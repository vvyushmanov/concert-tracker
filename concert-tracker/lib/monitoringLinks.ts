/**
 * Where this server is watched from outside the app: dashboards, alerts. The links are the environment's
 * (MONITORING_LINKS), one a line as "Name=https://…", or with a semicolon between them. A line that is
 * something else is left out.
 */
export function monitoringLinks(value = process.env.MONITORING_LINKS): { name: string; url: string }[] {
  return (value ?? '').split(/[\n;]/).flatMap((line) => {
    const at = line.indexOf('=');
    const [name, url] = [line.slice(0, Math.max(at, 0)).trim(), line.slice(at + 1).trim()];
    return name && /^https?:\/\//.test(url) && URL.canParse(url) ? [{ name, url }] : [];
  });
}
