# Trips

"Make it a trip" on a concert, in its panel and on its page, says which of the user's other concerts fit
into a trip there. "Plan a trip" opens the plan (`/trips/plan`): a short, a one-week and a two-week version,
day by day, on a map, with what it costs. Concerts are added, swapped, taken out or marked as a must by hand,
and the first and the last day can be moved. It needs a home city (Settings).

This is the first step of the trip planner (#215). To come: saved trips (#217), good weeks the app finds
itself (#218), visas (#219), reminders and flight prices (#220), friends (#221), timetables (#222), housing (#223).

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
- **By train or bus** to a city that is less than 150 km away, or whose airport is the one the user leaves from.
- **Between two cities** by train or bus, at most as long as the user's limit (6 hours). On a work day that is
  in the evening or, up to 2 hours, in the early morning; at a weekend, or with a free day in between, at any time.
- **A week and two weeks** go from weekend to weekend (Saturday to Sunday). Where that can't hold the
  concert, a festival that ends on a Sunday say, other days about as long. **A short trip** (three or four
  days) is only for a way that is "closer to home", as the user set it.
- **The best concerts** for the days are looked for among the chains that can be travelled. A concert is worth more
  with a favorite, more plays or a mark of the user, and with several artists they follow; a band they
  have seen on this trip already counts nothing, or a tour would fill the week. Against that count fares, hours and nights.

## What it costs (`lib/trips/costs.ts`)

Everything but the tickets is an estimate, and the page says so.

- **Flights:** the return fare the app knows for the city ([FLIGHTS.md](FLIGHTS.md)), of the nearest days. A trip that begins
  in one city and ends in another counts half of each. Without a fare: a guess from the distance. Prices of single and
  open-jaw tickets come with #220: Ignav, the paid source, has them (`/api/fares/one-way`, `/api/fares/search`);
  the documentation of Aviasales' price data doesn't say how to get them.
- **Trains and buses** (`rides.ts`): from the distance over land, slower in the Balkans and the Caucasus. Bridges and
  tunnels are known (Channel Tunnel, Øresund, Sicily), ferries are not: across a sea there is
  "no train or bus". Outside Europe rides stay within a country, or a group of neighbours the file lists.
- **Housing:** the user's usual price of a night. **Tickets:** the lowest known price in euros. One in another currency, or
  none, is named and not counted.

## The address

`/trips/plan?must=12&len=week&out=2027-02-06&back=2027-02-14&with=12,15` (`lib/trips/address.ts`). With only
`must` it is the best version of today. With days it is what the user made, and stays that: a reload, Back
and a link show the same plan, also when a flight takes longer now or the trip has begun. A concert that was put off is named.

The limits (`TRIP_LIMITS`) are in the settings under Trips.

`tests/trip-rules.test.ts` checks the calculation, `tests/trip-load.test.ts` what it is made from,
`ui-tests/trips.spec.ts` the pages.
