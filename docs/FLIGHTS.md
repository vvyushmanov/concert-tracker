# Flights to concerts

With a home city in the settings, concerts show how long a flight takes and what it
costs (#39). Without an API key the app only estimates the time from the distance.

| | Shows | For | Source |
|---|---|---|---|
| estimate | `✈ ~4.6 h` | every concert | the distance (`lib/distance.ts`) |
| month | `✈ 4.2 h · ~€141`, for other days than the concert's `from €87` | every upcoming concert | [Aviasales](https://travelpayouts.github.io/slate/), what other people found lately |
| live | `✈ 4.2 h · €146` | saved concerts, and [saved trips](TRIPS.md) as a whole | [Ignav](https://ignav.com), what is on sale for the concert's days |

The time is airport to airport with the waits, of the longer way. The price is a round trip
for one, without a checked bag. A tour shows the date with the best flight, or the closest
one when that is within a drive from home. "Closer to home" goes by the flight a concert
shows, or by the ride if that is shorter, and by the distance where no flight is known
(`lib/closer.ts`): a city with no direct flight can take longer than one twice as far away.

A price opens the same trip on Aviasales: in the wide list and tours, in the panel and on the
concert's page. In the narrow rows of a phone it is plain text, too small to hit apart from the row.

## Set up

Both keys go into the admin settings (or `.env`, copied into an empty database once):

- `TRAVELPAYOUTS_TOKEN`: register at [travelpayouts.com](https://www.travelpayouts.com), join
  the Aviasales program, take the API token from the profile. Free.
- `IGNAV_API_KEY`: 1,000 free requests once, then pay as you go. Without a card on the
  account nothing is charged: the searches just stop.

Each works without the other, also when the other's key is refused. Without the Aviasales token, though, a paid search goes out from
every departure airport, not only from those that have a route.

`FLIGHTS_JOB_ENABLED=false` turns the job's searches off whatever keys are stored. A copy of the
production database has production's keys: set it there, or both spend the same allowance.
What a user asks for by choosing a flight for a trip goes on, with its own limit;
`FLIGHT_SEARCH_ENABLED=false` turns that off, too (#367).

Each user departs from up to four airports, suggested from the home city and editable in
the settings. The airports (`lib/flights/airports.json`) come from
[OurAirports](https://ourairports.com/data/) (public domain); `tools/airports.py` rebuilds
the file.

## What is asked, and when

`lib/flights/job.ts` runs in the web process: a minute after start-up, every six hours, and
a few seconds after a concert is saved or an airport or key changes.

**Month.** For each concert and departure airport, the round trips of the concert's month to
the airports around its city (up to 220 km), every three days. Concerts in the same month
share the requests. An offer whose days suit the concert wins over one for other days unless
that one is €100 better. Two offers for the same days needn't suit the same concert (one lands at noon, a
cheaper one late in the evening), so a route keeps the best of each kind.

**Live.** For each saved concert, from the airports where the month's data has a route:

1. the day before to the day after the concert, to the airport the month's data chose;
2. if the route has non-stop flights, but none on those days: the days around it (up to three
   more), first the cheapest day, then the flights of that day.

That takes one to four requests, repeated every 3, 7 or 30 days for a concert within 21, 60
or more days, and in any case when the next, shorter interval begins. At most 40 a day and 300 in 30 days (`lib/flights/limits.ts`).

**Saved trips** (#220, `lib/flights/savedTrips.ts`): the flights of the trip as a whole, one request a week, at most 15 of the 40 a day ([TRIPS.md](TRIPS.md)). A concert
that is only Interested and in a saved trip to come has no paid search of its own; one the user is going to does.

**Chosen for a trip** (#357, `lib/flights/onSale.ts`): when a user opens the flights of a trip's day, Ignav is asked for that way, or for both on
one ticket, and once more for who sells a chosen one. The answer is kept six hours for everybody (`FlightSearch`). These requests have limits of
their own, 90 a day and 300 in 30 days, so that neither the job nor the user waits for the other. Of several airports (#417) each pair is a
request: two at home and five near the city are ten. The browser sends four at a time and shows what there is meanwhile.

**The days around a trip** (#392, `lib/flights/dayPrices.ts`): Ignav's `cheapest-dates` without a length of stay gives the lowest price of a
single ticket for each of 31 days, in one paid request. So a plan costs two, there and back, and other days of it none. Kept for a day in
`FlightDays`, for everybody. Since every plan that is opened asks, it has a limit of its own: 60 a day, 200 in 30 days. When nothing is on sale between several airports, each pair takes two more.

**How many are left.** Ignav doesn't say, so the app counts what it sends (`ProviderUsage`). The metrics have the sum
(`concert_api_quota_used{quota="free"}`, `lib/apiUsage.ts`); servers that share a key have to be added up.

**Which offer.** The cheapest one is often a 25-hour trip. Offers are compared by price plus
€15 for every hour on the way, the ride from the airport included (80 km/h). A live offer has
to land by 15:00 on the first day and leave after 05:00 on the morning after the last.

From one airport the live search has the last word on the days it covered (`searched`): the
concert's own, and around it those whose flights it got and those with nothing on sale. For
the other days around it knows the lowest price only, which rules out a cheaper offer found
before the search for the same airport. What is left of the others' offers counts next to it
if it suits the concert, and then price and time decide: saving a concert must not replace a
cheaper non-stop flight two days earlier.

## When a source fails

`FlightOffer` has one row per concert, departure airport and kind. `nextAt` moves ahead before
the request goes out, so a failure, a crash or a second process never repeats it at once: a
failed month search waits six hours, a paid one a day. The old offer stays until a week after
its refresh was due. Paid requests are counted before they are sent (`ProviderUsage`).

Pauses are in `ProviderCooldown` (`aviasales`, `ignav`), as for the metadata jobs: what
`Retry-After` says, 15 minutes after three failures in a row, an hour for a refused key, a
day when no requests are left (402). Saving another key ends the pause. The admin settings
show the pause and the requests used; the log has one line per run (`[job=flights]`).

## What leaves the server

Airports, dates and the currency. No user, city or concert.

## Trial (December 2026)

On 25 to 30 real concerts from two airports: Aviasales had a trip for nearly every one, but for
days that suited the concert only in 8 of 30. Ignav found trips for exact days in half of the
searches; with the days around the concert it often found a non-stop flight at a third of the
price. That is why the free source covers all concerts and the paid one only saved ones.
