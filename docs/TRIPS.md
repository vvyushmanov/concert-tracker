# Trips

"Make it a trip" on a concert, in its panel and on its page, says which of the user's other concerts fit
into a trip there. "Plan a trip" opens the plan (`/trips/plan`): a short, a one-week and a two-week version,
day by day, on a map, with what it costs. Concerts are added, swapped, taken out or marked as a must by hand,
and the first and the last day can be moved. It needs a home city (Settings).

A plan that is good is saved, and then it is under Trips. Below the saved ones, that page suggests good weeks the app
has found itself. This is a part of the trip planner (#215). To come: housing (#223).

## Which concerts (`lib/trips/load.ts`)

- Those of the user's list, 16 days before and after the ones they must see. A friend's concert, or one in a
  country the user doesn't follow, can be what a trip is about: the address names it.
- Not those less than 50 km from home: that is an evening out. Nor those that vanished from the source,
  unless they are in the plan already.
- A concert the user is **going** to and that isn't in the trip is named, wherever it is, and other days are
  preferred.

## The rules (`lib/trips/rules.ts`)

- **There on the day before** the concert, back on the day after. A flight on a Saturday or Sunday morning is there for the
  same evening when it takes 5 hours at most, with the way from the airport. A way of about a day (Lisbon to Melbourne) takes
  more days, also for the hours the clock there is ahead.
- **By train or bus** to a city that is less than 150 km away, or whose airport is the one at home.
- **Between two cities** by train or bus, at most as long as the user's limit (6 hours). On a work day that is
  in the evening or, up to 2 hours, in the early morning; at a weekend, or with a free day in between, at any time.
- **A week and two weeks** go from weekend to weekend (Saturday to Sunday). Where that can't hold the
  concert, a festival that ends on a Sunday say, other days about as long. **A short trip** (three or four
  days) is only for a way there and a way back that are "closer to home", as the user set it.
- **The short one opens first**, unless the week has more concerts (#411). The others are next to it.
- **The best concerts** for the days are looked for among the chains that can be travelled. A concert is worth more
  with a favorite, more plays or a mark of the user, and with several artists they follow; a band they
  have seen on this trip already counts nothing, or a tour would fill the week. Against that count fares, hours and nights.

- **Just before and after** (`nearDays.ts`, #406): a week from weekend to weekend leaves one day before a concert on a Sunday, and six after it.
  So a plan names the user's concerts up to a week outside its days that go with all of its own, the best first, with the days the trip has then: as many as now if
  that is possible, else a few more, and what it costs more or less. Not offered is one for which a chosen ticket, a bed that is paid for or a concert the user is going to would have to go.

## What it costs (`lib/trips/costs.ts`)

Everything but the tickets is an estimate, and the page says so.

- **Flights:** the return fare the app knows for the concert ([FLIGHTS.md](FLIGHTS.md)), else for the nearest day of another
  one in the city, at most 30 days away: a concert has the same fare in every plan. A trip that begins in one city and
  ends in another counts half of each. Without a fare: a guess from the distance. A saved trip has a price of its own,
  for exactly its days (below).
- **Trains and buses** (`rides.ts`): from the distance over land, slower in the Balkans and the Caucasus. Bridges and
  tunnels are known (Channel Tunnel, Øresund, Sicily), ferries are not: across a sea there is
  "no train or bus". Outside Europe rides stay within a country, or a group of neighbours the file lists.
- **Housing:** what the user paid (below), and their usual price of a night for the rest. **Tickets:** the lowest known price in euros, also when most
  shops sell in another currency; one nobody sells in euros is converted. A ticket without a price is named and not counted.

## Where to stay, and prices in other currencies (#391, `lib/trips/stays.ts`, `lib/currencies.ts`)

- **The nights in each city** follow from the plan: from the day of the ride there to that of the ride on. A night on the way, of a chosen flight or train, needs no bed. Google Maps, Booking.com and Airbnb open for them, near
  the venue when all concerts of the stay are at one.
- **A price** can be entered for those nights, and for a flight, train or bus: one person's part, in the currency it was paid in. It is stored like that (`Trip.stays`, `Trip.tickets`)
  and converted each time it is read. The price of housing belongs to its city and nights: when the plan has them no more, the page says so and doesn't count it. Friends never see one.
- **Offered are** euros, dollars, pounds, the money of the trip's countries and of the user's own. Any other can be picked in the same list and then is one of their own (`UserSetting` `CURRENCIES`; also in the settings, "Trips").
- **The rates** are those of central banks, by [Frankfurter](https://frankfurter.dev) (open source, no key). The job `exchange-rates` asks for all of them once a day, with nothing of a user in the request (table `ExchangeRate`).
  A currency without a rate is shown as it is, and the sum keeps the estimate and says so.

## Real trains and buses (#222, `lib/trips/rideTimes.ts`)

The rides of a plan or a saved trip that is open, and the ways there and back when they are by land, show a real connection:
when it leaves and arrives, changes, stations, and the others of that part of the day. The rest of the app (which concerts fit, good
weeks, costs) goes on with the estimate: it compares hundreds of rides. There are no ticket prices in the timetables.

- **From [Transitous](https://transitous.org/api/)**, which has the public timetables of most of Europe and beyond, about three months ahead. It is
  free for open-source projects that earn nothing, wants a contact in every request (`TRANSITOUS_CONTACT`, in the global settings), a link
  to its sources, and to be asked before more than 720 requests a day. The app sends 300 at most. It learns two places, to about a kilometre, and a
  day: nothing of the user.
- **When:** early (from 5, at work by 10), during the day (from 7, there by 18 when there is a concert), after work (from 17, before midnight if possible; there by 20 when there is a concert).
- **All stations of a city** are looked for as far as half an hour by bicycle goes: about what the city's own trains and buses do. Those are missing in the timetables of
  days some weeks ahead, and on foot Paris had no Gare de l'Est (#386).
- **From station to station.** The underground before and the bus after it are left out (what takes 40 minutes or more isn't), but they count for which connection is the best: a
  bus from the airport is no quicker one. A change is worth 20 minutes.
- **Longer than the user's limit**, or too late for the concert or for work: said in red, with "Go without" either of the two concerts. One the estimate held for
  too long, and that isn't, is fine then.
- **No answer, or nothing found:** the estimate stays and says that it is one. Nothing found may mean that the line isn't in the timetables.
- **Not out yet:** for a day beyond the timetables Transitous answers 400. It is asked again after a day. Until then
  the ride has the trains and buses of the same day of the week in five or six weeks (`similarDay()`, not around Christmas), said to be of that day, and one of them
  can be chosen (#386). Such a choice keeps the day its times are of, and says to look again before buying until the timetables of its own day have the same
  connection, or the user changes it by hand (its price, say). Only when there are none either, the estimate stays.
- **Kept for everybody** in `RideTimes`, by the two places, the day and the part of the day: for a week, in the last two weeks for a day. An older answer stays when there is no new one.
  Rows go when their day is over. One question at a time for the whole server; after three failures in a row a pause, as for the other sources.

## Choosing a flight, a train or a bus (#357, #358, `lib/trips/tickets.ts`)

Each way in the days, there, back and between two cities, opens what there is for it. What the user chooses is kept in the trip.

- **Flights** (`lib/flights/onSale.ts`): what is on sale for exactly these days, there and back on one ticket or one way, with numbers, times
  and price, from one of the user's airports to one near the city. Asked for when somebody opens the list ([FLIGHTS.md](FLIGHTS.md)). Those
  that are too late for the first concert go last, those during working hours after the others.
- **Trains and buses:** the connections of the timetables above. Their price isn't known, so the user can add it.
- **By hand:** what no source has, with its times, and a number, price and link if they like.
- **Links** to a search elsewhere on the right day: Aviasales, and Google Maps for trains and buses. Google documents no day in such an
  address; it is in the part after `/data=`, and if Google changes that, the link opens for today.
- **Which way it is for** is kept with it: the two ends and the day (`chosenFor()`). A plan that changes may have no such way any more. The page
  names the ticket then, and it isn't in the sum until it fits again or is removed. A ticket there and back fits only as a whole. The change
  says which tickets and beds it leaves out, next to Undo (`leftOut()`), and the costs name what was paid for them.
- **In time for the concert:** there by 18:00, with the way from an airport more than 30 km from the city counted (`lateFor()`).
- **A train of a similar day** stays marked as one until the timetables of its own day are out, also when its price is entered. Other times given by hand take the mark away.
- **Stored** in `Trip.tickets`, sent with the plan and its version, so that two devices can't overwrite each other. A plan that isn't saved yet
  keeps them in the browser's tab.
- **The costs** count its price instead of the estimate. Once a flight is chosen, nobody looks its price up any more or tells about a cheaper one.
- **Where to buy** a chosen flight: the airline and the cheapest sellers, found by its numbers in the search of these days.
- Friends don't see any of it. It is in the user's backup.

## Cheaper on other days (#392, `lib/trips/cheaperDays.ts`)

When flying up to three days earlier or later saves enough, the trip says so, with one press to take these days.

- **Compared** are the lowest prices of single tickets for each day, so the ways there and back can be moved each by itself. The page
  says when they were seen. Only ways by air on which nothing is chosen yet.
- **Enough** is €25, and 15% of what these flights cost now, after what more nights of housing cost. Fewer nights are named, but
  don't count as a saving. Moving both ways is suggested when that saves €20 more than moving one.
- **Never suggested:** days that lose a concert of the trip, or make the user miss another one they are going to; the day of the first concert
  as the day of the flight there; a trip longer than the user's limit; days for which a chosen ticket or a price of housing doesn't fit any more.
- The prices are asked for when a plan is opened, a second after its days have settled ([FLIGHTS.md](FLIGHTS.md)). Without any the page says nothing; when they could not be loaded it says so.
- **A day without a flight** (#404): the month has no price for it. The page says so, and offers the nearest three days up to three days earlier or
  later that have one and suit the trip. Below "Choose a flight" it does the same when nothing is on sale, for the airports chosen there.
- **Several airports** (#417, `lib/trips/airportPairs.ts`): below "Choose a flight" one picks any or all of the user's own and of those near the city.
  "Look at all airports" does it in one press, also from the trip's page when a day has no flight. Their flights are one list, by price and time with the rides
  at both ends. What is picked holds for the way back, too, and when the days change, until the page is left. A ticket there and back is looked for from and to
  the same two airports; for others each way is chosen by itself. In a trip home from another city that one keeps the plan's airport.
- **Two single tickets**, also of different airlines, are named with their sum when there is no ticket for both ways, or when they cost €10 less
  than the cheapest one. Once one way has a ticket of its own, the other is looked for by itself, too.

## The address

`/trips/plan?must=12&len=week&out=2027-02-06&back=2027-02-14&with=12,15` (`lib/trips/address.ts`). With only
`must` it is the best version of today. With days it is what the user made, and stays that: a reload, Back
and a link show the same plan, also when a flight takes longer now or the trip has begun. A concert that was put off is named.

The limits (`TRIP_LIMITS`) are in the settings under Trips.

## Saved trips (#217, `lib/trips/saved.ts`)

"Save trip" keeps the plan: its days, its concerts, which of them are a must, a name and notes (tables `Trip` and
`TripConcert`). `/trips` lists them, `/trips/<id>` is one of them, with the same editor as the plan
(`app/trips/PlanEditor.tsx`).

- **Private.** Every query names the user. Somebody else's trip is "not found", like one that doesn't exist. What friends
  see of one that is shown to them is read elsewhere (below).
- **Marks.** Concerts without a mark become Interested when the trip is saved, and later when they are added to it. One
  whose mark the user took off again stays without. Nothing takes a mark off: not taking a concert out, not deleting the trip.
- **Every change is saved at once**, one request after another, the latest plan each time. It says which `version`
  it was made from: when another device was faster, it is refused (409), and the page shows what is there now. The name and
  the notes aren't part of that, the last one written stays. A change without an answer is sent again before the next one, since it
  may have arrived. The page is loaded again when the user comes back to the tab.
- **Costs aren't stored**, but for the price of the flights (below). The list and the page work them out in the same way, so they always agree.
- **A concert that changes.** Put off to a day outside the trip, or moved to a city nobody has looked up yet: it stays in
  the trip and stays a must, the page and the list say so, and it is back in the plan when it fits again, unless it is taken out. No
  longer listed: said too. Two stored concerts that are merged (`lib/duplicates.ts`): the trip keeps the one that is left.
- **Deleting can be undone.** The row stays for a day (`deletedAt`); the next deletion by anybody removes older ones.

## Friends (#221, `lib/trips/friends.ts`)

"Show this trip to my friends" on the trip's page is off until it is switched on, for each trip. Then it is among "Friends'
trips" on their Trips page, beside the friend's name on the Friends page, and on a page of its own, `/trips/shared/<id>`.

- **What they see:** the days, the cities and the concerts, and who of *their* friends is in. That module is the only one that reads
  a trip for somebody else, and it reads nothing more, so neither the page nor `/api/friends` can hold more: not the notes, the costs,
  the home city, visas, marks or musts. Nor the trip's name, which may say what isn't shown: they see one made of the cities.
- **Privacy settings hold.** A concert marked as private is left out, with its city. Who hides all concerts from friends shows no
  trip. A trip with nothing left isn't shown. The owner's page says all of this.
- **Join** makes a trip of the friend's own, with what they saw; its concerts become Interested. The two are apart from then on: a change
  of one doesn't change the other. The owner gets one message, under the bell and in Telegram, also if the friend leaves and joins again.
- **Without a home city** there is no plan, but a trip can still be joined, looked at, shown or not, and deleted (`WithoutHome.tsx`).
- **Who is in:** the original and its copies have the same `Trip.groupId`. Each sees those who are their own friends, and the owner only while
  the trip is shown. A deleted copy is out. Who hides from friends is not seen here either, and the owner isn't told that they joined.
- **Switched off, deleted, over, or no longer friends:** the trip is gone for them, at the next look. A copy stays its owner's.

## Reminders and the price of the flights (#220)

Under the bell, and in Telegram for those who connected it. "Tell me when" on the trip's page switches each kind off for this trip.

- **The visa** (`lib/trips/reminders.ts`): two weeks and one week before the last day to apply.
- **A concert of the trip is moved** to another day or city. A band's page may name one day of a festival and later all of them: that is
  no move while such a page still has it on the planned day. One that is no longer listed, or is again, is told by
  `lib/delisted.ts` as ever: one message, which names the trip.
- **Another concert of the user's artists fits** into the trip. The page has them under "New since you saved it": Add, Swap, or "Not
  for this trip". It is told only when nothing has to leave the trip for it, and the message about new concerts leaves it out then.
- **The flights are 15% cheaper** (`lib/trips/fares.ts`) than when the trip was saved. Told once; again only after the price was up in between,
  or fell as much once more. Prices are compared for the same days, airports and source, and not with a flight three hours longer.

**Never twice.** What was told is a row in `TripTold`, written with the message in one transaction that holds the trip's row
(`lib/trips/tell.ts`). A trip that has begun or is deleted sends nothing. All but the price goes out from the job `news`: 15 minutes after a crawl, and once a day.

**The price** (`lib/flights/savedTrips.ts`, a part of the flight job) is looked up for exactly the trip's days, one row a day in `TripFare`:

- what others found, free, every three days: for a trip there and back to one city;
- what is on sale, paid, every seven days, every three in the last three weeks: also into one city and home from another, one ticket for both,
  or one way when the other is by train. One request a time; the airports take turns until one has a price. At most 15 a day for all trips, within the
  limits of [FLIGHTS.md](FLIGHTS.md).

An hour after the last change of the trip at the earliest. Other days, another first or last city, or other airports at home
are another price: the old one stays stored, and counts again when the trip is as it was. The costs use the latest price, if it isn't older than three weeks.

## Good weeks for a trip (#218, `lib/trips/weeks.ts`)

The app looks for them among all the concerts of the user's list, with the rules and the costs above.

- **From two months ahead**, as far as concerts are known. Flights are dear sooner, and a visa takes its time.
- **Weeks** from weekend to weekend: Saturday to the Sunday after the next, or Friday evening to Saturday. **Long
  weekends** of three or four days, only for a way that is "closer to home". A festival no such week can hold gets
  the days around it.
- **Worth a trip:** concerts of two of the user's artists, or one with a favorite or a mark.
- **None overlaps** another one or a saved trip, nor takes the user away from a concert they are going to. Of those that
  would, the better one stays: what the concerts are worth, less the costs that count against that. That is
  also the order of the list; the cheapest or the soonest can come first instead (`?first=cheap`, `?first=soon`).
- **One opens as a plan** and is changed and saved like any other. After that its days are taken.
- **"Not interested"** (`TurnedDownWeek`) remembers the concerts known for these days, not the days: a week made only of
  them isn't suggested again, whatever its first and last day. A new concert that fits in, or one of an artist followed
  since, brings it back. Others on those days have their turn. It can be undone at once, and is forgotten when the week is over.
- **Nothing else is stored.** The list is made when the page opens. With 1,000 concerts the server
  needs about 200 ms for the page, a bit less than for the concerts page.

## Visas (#219, `lib/trips/visas.ts`)

With a passport set in the settings, a plan, a saved trip, a good week and the card on a concert say what the trip takes at the
borders: nothing, an online permit, a visa on arrival, a visa the user has, or "apply by 23 January".

- **By the days of the trip.** A visa that ends before the last day counts as none. The last day to apply is so many weeks before the first
  day: 6 for a visa, 3 for one online, or the user's own number. No source has processing times, so these are careful guesses.
- **The Schengen countries are one**, with those one reaches only through them (Andorra, Monaco, San Marino, the Vatican). One with
  other rules for this passport than the rest stands apart, and so does one the user says something of. Who lives in one of them, or has a passport
  of one, needs nothing in any. The home city says where the user lives.
- **An airport counts**, too: the one next to a city near a border may be in another country.
- **What the user says comes first:** they have a visa until a day, have applied, need none, need one, or won't go there.
- **What the app does with it.** It adds no concert to a plan in a country where it is too late for a visa, that is closed to the passport, whose rules aren't
  clear, or where the user won't go. Around a concert in such a country it plans all the same, and says so. Good weeks for which it is
  too late, or whose rules aren't clear, come last and say so; they may overlap others, and "Not interested" on one leaves the other. `/trips?visa=none` has only those that take no new visa.
- **Private.** The passport and the visas are one encrypted `UserSetting` (`TRIP_VISAS`, `lib/secretBox.ts`). No page or route shows them to
  anybody else, they are in no address and no log, and they go with the account or by a button. After a change of `AUTH_SECRET` they can't be read any more, and the
  settings say so.

**Where the rules come from.** Wikipedia's articles "Visa requirements for … citizens", as
[Riedel-David/Visa-requirements](https://github.com/Riedel-David/Visa-requirements) reads them once a week, under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). So the page names the article, its date, the licence and that it was shortened,
and `entryRules.json` keeps that licence. (passport-index-data, the first choice, has had no licence for its data since December 2026.)
`lib/trips/wikiRules.ts` makes a word for each country out of a file. Where the source says two things the one that asks for more counts, and a
few countries are put right by hand: an online visa for Britain is a visa like any other, and the United States, Canada and South Korea want a permit before a visa-free visit.

**How they stay fresh.** The app comes with a copy (`lib/trips/entryRules.json`; `tools/entry-rules.ts` makes a new one). Once a day the job
`entry-rules` looks which articles were read anew and stores those (table `EntryRules`); the later of the two counts. When a run fails, or that project hasn't
read Wikipedia for two months, the admin's Deliveries page says so, and trips go on with the rules there are. ETIAS, the online permit for the Schengen countries, comes by itself once the articles have it.

`tests/trip-rules.test.ts` checks the calculation and the good weeks, `tests/trip-random.test.ts` that hundreds of made-up
lists keep to the rules, `tests/trip-load.test.ts` what they are made from,
`tests/saved-trips.test.ts` what is saved, `tests/trip-reminders.test.ts` and `tests/trip-fares.test.ts` the reminders and the price, `tests/trip-tickets.test.ts` and `tests/on-sale.test.ts` what is chosen for a trip, `tests/good-weeks.test.ts` what a user is suggested, `tests/trip-visas.test.ts` what a trip takes at the
borders, `tests/visa-settings.test.ts` whose passport that is and how the rules are renewed, `tests/ride-times.test.ts` the trains and buses, and `ui-tests/trips.spec.ts`,
`ui-tests/saved-trips.spec.ts`, `ui-tests/trip-reminders.spec.ts`, `ui-tests/good-weeks.spec.ts`, `ui-tests/visas.spec.ts`, `ui-tests/ride-times.spec.ts` and `ui-tests/trip-tickets.spec.ts` the pages.
