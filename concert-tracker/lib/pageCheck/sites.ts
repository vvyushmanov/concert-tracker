/**
 * Sites the search and the page check treat in a way of their own (#347), by their addresses. Every such
 * list is here and nowhere else.
 */

/** Their terms turn programs away. They are kept out of every search, never opened, and never linked to. */
export const CLOSED_SITES = ['songkick.com', 'bandsintown.com', 'bnds.us', 'seated.com', 'hardforce.com', 'concerts-metal.com'];

/** Known shops for tickets: a whole address, or the name alone where the shop has one site for each country. */
const SHOPS = new Set(['ticketmaster', 'eventim', 'eventim-light', 'ticketweb', 'livenation', 'myticket', 'eventbrite',
  'axs.com', 'seetickets.com', 'see.tickets', 'gigantic.com', 'dice.fm', 'fnacspectacles.com', 'biletix.com', 'passo.com.tr', 'bubilet.com.tr', 'biletinial.com',
  'ticketone.it', 'reservix.de', 'adticket.de', 'tixforgigs.com', 'skiddle.com', 'alttickets.com', 'tkt.ge', 'ticketon.kz', 'tickets.rs', 'gigstix.com', 'bilet.bg',
  'shotgun.live', 'weezevent.com', 'wegottickets.com', 'metaltix.com', 'ticketline.co.uk', 'ticketcorner.ch', 'oeticket.com', 'evenko.ca']);

/** Never a ticket link: tickets at second hand, newsletters, and where a page only shares itself. */
const NOT_FOR_TICKETS = new Set(['viagogo', 'stubhub', 'gigsberg', 'ticombo', 'ticketswap', 'seatwave', 'vividseats', 'seatgeek', 'wegow',
  'mailchi.mp', 'list-manage.com', 'facebook.com', 'fb.me', 'instagram.com', 'twitter.com', 'x.com', 'youtube.com', 'youtu.be', 'tiktok.com', 't.me', 'whatsapp.com', 'wa.me', 'pinterest.com', 'spotify.com', 'google.com', 'apple.com']);

const isSite = (host: string, site: string) => host === site || host.endsWith(`.${site}`);

/** "tickets.shop.co.uk": shop.co.uk and shop. */
export function siteOf(host: string): { site: string; name: string } {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.');
  const long = parts.length > 2 && parts[parts.length - 1].length === 2 && /^(co|com|org|net|gov|edu|ac)$/.test(parts[parts.length - 2]);
  const own = parts.slice(long ? -3 : -2);
  return { site: own.join('.'), name: own[0] };
}

const listed = (list: Set<string>, host: string) => {
  const { site, name } = siteOf(host);
  return list.has(site) || list.has(name);
};

export const isClosedSite = (host: string): boolean => CLOSED_SITES.some((site) => isSite(host.toLowerCase().replace(/\.$/, ''), site));
export const isShop = (host: string): boolean => listed(SHOPS, host);
export const isNotForTickets = (host: string): boolean => isClosedSite(host) || listed(NOT_FOR_TICKETS, host);
