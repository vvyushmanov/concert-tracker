/** The navigation's items and which one a page belongs to (app/components/nav.ts). No database. */
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN_NAV, NAV, isActive } from '../app/components/nav';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

const all = [...NAV, ...ADMIN_NAV];
const activeFor = (pathname: string) => all.filter((item) => isActive(item.href, pathname)).map((item) => item.label).join();

check(all.every((item) => item.label.trim() !== ''), 'every item has a label');
for (const { href } of all) {
  check(fs.existsSync(path.join(__dirname, '../app', href, 'page.tsx')), `${href} is a page`);
}
check(NAV.every(({ href }) => !href.startsWith('/admin')), 'no admin tool among the everyday pages');

check(activeFor('/') === 'Concerts', '/ is under Concerts');
check(activeFor('/concerts/33') === 'Concerts', 'a concert is under Concerts');
check(activeFor('/trips/plan') === 'Trips' && activeFor('/trips/12') === 'Trips', 'a trip in the making and a saved one are under Trips');
check(NAV.filter((item) => item.phone).map((item) => item.label).join() === 'Concerts,Calendar,Map,Trips', 'four of them fit into the bottom bar of a phone');
check(activeFor('/artists/7') === 'Artists', 'an artist is under Artists');
check(activeFor('/countries/Germany') === 'Countries', 'a country is under Countries');
check(activeFor('/admin/audit') === 'Audit log', 'an admin tool is under itself');
check(activeFor('/settings') === '' && activeFor('/notifications') === '', 'settings and notifications are under none');
check(activeFor('/mapping') === '', 'a longer name is not a sub-page');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
