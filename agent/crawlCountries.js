/*
 * crawlCountries.js — which countries a run crawls (#11): the ones users have active in
 * the web app, asked for at the start of the run (GET /api/ingest/countries).
 *
 * The agent's own list (Settings → Crawl) is used instead when
 *  • the web app gives no usable answer: it is down, or a version without that route
 *    (the agent is deployed first), or no user has a country active;
 *  • `followUserCountries` is off: the own list always wins then.
 *
 * No Electron here: main.js passes in the settings and the request.
 */

/**
 * @param {{countries:string[], followUserCountries:boolean}} cfg
 * @param {{fetchCountries:()=>Promise<string[]>, log:(m:string)=>void, fallback?:string[]}} deps
 *   fallback: instead of the own list when the web app can't be reached just now (the error
 *   is `temporary`). A crawl that is continued passes its plan, so that a restart of the
 *   whole server, where the web app comes up last, doesn't drop a country from it.
 * @returns {Promise<string[]>} country codes in crawl order: those on the own list first,
 *   in its order
 */
async function crawlCountries(cfg, { fetchCountries, log, fallback }) {
  const own = cfg.countries || [];
  const names = (list) => list.join(',') || 'an empty list';
  if (!cfg.followUserCountries) return own;
  let picked;
  try {
    picked = await fetchCountries();
  } catch (e) {
    const otherwise = (e.temporary && fallback) || own;
    log(`couldn't ask the web app which countries to crawl (${e.message}): going by ${names(otherwise)}`);
    return otherwise;
  }
  if (picked.length === 0) {
    log(`no user has a country active in the web app: going by ${names(own)}`);
    return own;
  }
  const dropped = own.filter((cc) => !picked.includes(cc));
  if (dropped.length) log(`on the agent's own list, but no user has them active, so not crawled: ${dropped.join(',')}`);
  return [...own.filter((cc) => picked.includes(cc)), ...picked.filter((cc) => !own.includes(cc))];
}

module.exports = { crawlCountries };
