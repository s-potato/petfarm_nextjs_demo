# Pet Farm web

Pet Farm on a server: a Next.js app with Postgres that hosts the Pet Farm overlay for many players. Each player raises chickens through daily check-ins that come from an outside system. Players can also trade online, fight each other's gardens and compete in rankings. They can find each other by name or Check-in ID.

It uses the Pet Farm packages from npm (`@petfarm/core`, `@petfarm/overlay`, `@petfarm/react`, `@petfarm/assets`) and implements their [REST contract](https://petfarm.llmstudio.vn/docs/rest-contract/). The library docs are at [petfarm.llmstudio.vn](https://petfarm.llmstudio.vn/).

## Rules

The server runs `presets.dailyCheckin` from `@petfarm/core` with the settings in [src/server/rules.ts](src/server/rules.ts). The overlay gets the same rules from `GET /api/v1/session`.

- **Check-ins and EXP.** One check-in a day, by 08:00 in the player's timezone. Each on-time check-in gives 1 point, and level n needs n + 5 points, so each check-in is 1/(n+5) of a level. The highest level is 10.
  - A check-in after the deadline is recorded but counts as a missed day.
  - A day without a check-in is a missed day too. With `CHECKIN_NO_CHECKIN=skip` it costs nothing instead and keeps the streak; only a late check-in is a missed day.
  - With `CHECKIN_DEADLINE=none` there is no deadline: a check-in any time that day is on time.
  - **Days off** cost nothing in either mode, and an on-time check-in on one still counts. See [Days off](#days-off).
- **Eggs** hatch after 3 on-time check-ins.
- **Care.**
  - A missed day takes 25% care from the chicken in the care slot. There is a 25% chance it also takes 25% from a garden or storage chicken.
  - When the slot holds an egg or a dead chicken, the strike lands on a garden or storage chicken instead.
  - A chicken dies at 0 care.
  - A level-up refills care.
  - At level 10, every 10 EXP refills care, from check-ins and fights alike.
  - Three on-time days in a row heal a chicken by 25%.
- **Fights.**
  - Practice fights against the bot, Easy or Hard, change nothing and use none of the 10 daily fights. Practice against other players is off. To turn it on, set `battle: { practice: { opponents: ['bot', 'player'] } }` in the settings; `['player']` turns the bot off.
  - Fights against other players' gardens are real: each player gets 10 a day, and can fight each opponent once a day. `battle: { real: { oncePerOpponentPerDay: false } }` allows more.
  - Only the first win of the day gives EXP: +1 to each team chicken.
  - A win also takes 1 feather from the loser's basket and gives 1 fight point. This pays once per opponent per day.
  - A player can leave a fight and come back to it, also from another device. A real fight that isn't finished within 24 hours is lost, and the other player gets the win.
- **Trade** is on: players can make a direct offer or an open one.
- **Finding players.** Fight → Chọi người and Trade → Tạo mới have a search by name or Check-in ID. A visited garden offers a fight and a trade invite.

## Setup

You need Node 22 or later, pnpm 10 and Docker.

```sh
cp .env.example .env         # then set CHECKIN_API_KEY and ADMIN_API_KEY to long random strings
pnpm db:up                   # Postgres 17 in Docker on port 5433 (databases petfarm and petfarm_test)
pnpm install
pnpm db:migrate
pnpm dev                     # http://localhost:3000
```

- `pnpm dev` and `pnpm build` first copy the art from `@petfarm/assets` to `public/petfarm-assets/`, so the site serves the art itself.
- To try library changes that aren't published yet, build the library and link its packages, for example `pnpm link <library>/packages/overlay`. `pnpm install` goes back to the npm versions.
- The settings, in `.env` or the server's environment:

  | Variable | What |
  |---|---|
  | `DATABASE_URL` | Postgres |
  | `CHECKIN_API_KEY` | The key of the outside check-in system, for `POST /api/v1/checkins` |
  | `ADMIN_API_KEY` | The key for importing days off, `PUT /api/v1/days-off` |
  | `CHECKIN_NO_CHECKIN` | `miss` (default): a day without a check-in is a missed day. `skip`: it costs nothing. |
  | `CHECKIN_DEADLINE` | `08:00` (default), any `HH:MM`, or `none` |

- To update a database from before 0.3.0, run `node scripts/fill-passives.mjs` once. It writes a field that 0.3.0 adds to each chicken and that has no effect yet. The server also works without it. Add `--dry-run` to only count.
- To change the schema, edit [src/server/db/schema.ts](src/server/db/schema.ts), then run `pnpm db:generate` and `pnpm db:migrate`.

## Sample players

In development, [/dev/accounts](http://localhost:3000/dev/accounts) makes 27 sample players and lets you play as any of them. Each one is ready for something to try: a full barn with all 26 species, an egg about to hatch, a chicken one missed day from dying, a fight that was left half-way (come back to it, also from another browser), one that ran out of time, or trade offers in every state. The page says what each is for.

- **Reset.** The same button puts the sample players back as they were. Other players stay as they are; only their open trades and fights with a sample player end.
- **Check-ins.** Some sample players live in another timezone, chosen when the data is made, so they can still check in on time. Nobody checks in for them, so after a day or two their chickens lose care: make the data again.
- **Your own player.** The browser remembers it while you play as a sample, and the page has a button to go back. To play as two at once, open a private window.
- **Safety.** Anyone can sign in as a sample player, so the data is made only in development and only in a database on this machine.
- The players are described in [src/server/dev/accounts.ts](src/server/dev/accounts.ts), and what their farms hold is in [src/server/dev/seed.ts](src/server/dev/seed.ts). The last days are played through the server's own functions, with earlier times.

## Check-ins from another system

The overlay has no check-in button. Players copy their **Check-in ID** (`PF-XXXXX`) from the Pet tab and register it with the system that checks them in, such as an attendance or habit tracker. That system then calls:

```http
POST /api/v1/checkins
Authorization: Bearer <CHECKIN_API_KEY>
Content-Type: application/json

{ "checkinId": "PF-7K3QX" }
```

- The answer is `{ "day": "2026-12-20", "onTime": true, "repeated": false }`.
- The first check-in of a day counts. A repeat on the same day changes nothing and answers `repeated: true`.
- The server's clock decides whether the check-in is on time, in the player's timezone.
- Errors:
  - a wrong or missing key → `401`
  - an unknown ID → `404`
  - no `CHECKIN_API_KEY` set on the server → `503`
- The overlay updates at once over server-sent events.

In development, [/dev/checkin](http://localhost:3000/dev/checkin) stands in for that system. It lists the players with their Check-in IDs and today's status, and the days off ahead. In production the page doesn't exist.

## Days off

Days off are days a missed check-in costs nothing, such as public holidays. The whole server shares one calendar.

Import days with `ADMIN_API_KEY`, as JSON:

```http
PUT /api/v1/days-off
Authorization: Bearer <ADMIN_API_KEY>
Content-Type: application/json

{ "days": [{ "day": "2027-01-01", "name": "New Year" }, { "day": "2027-02-06", "name": "Lunar New Year" }] }
```

Or as an `.ics` calendar file, such as a holiday calendar exported from a calendar app:

```sh
curl -X PUT "http://localhost:3000/api/v1/days-off?replace=2027" \
  -H "Authorization: Bearer $ADMIN_API_KEY" -H "Content-Type: text/calendar" \
  --data-binary @holidays-2027.ics
```

- The answer is `{ "saved": 2, "removed": 0, "skipped": 0 }`.
- An import adds days and renames the ones already there. `?replace=2027` first removes all of 2027's days, so the import becomes that year's whole list. Every day in it must then be in 2027.
- From an `.ics` file, all-day events count, and an event over several days gives each of its days. Repeating events, cancelled events, events with a time and events over 60 days are skipped and counted in `skipped`.
- At most 1,000 days and 512 KB per import.
- `GET /api/v1/days-off` lists the days, with `?year=2027` for one year. It needs no key.
- Open overlays hear of an import at once and show the new days.
- Import days before they come: a missed day that has already been counted stays counted.
- Errors: a wrong or missing key → `401`; no `ADMIN_API_KEY` set on the server → `503`; a bad body → `400`.

Rules in code go in `CODE_DAYS_OFF` in [src/server/rules.ts](src/server/rules.ts): any [day rule](https://petfarm.llmstudio.vn/docs/rules/#check-ins-deadline-missed-days-and-days-off), such as `{ kind: 'weekdays', days: [6, 7] }` for weekends, or a function that gives the days of a year.

## How it works

| Where | What |
|---|---|
| [src/app/farm.tsx](src/app/farm.tsx) | The overlay on the page: `<PetFarmOverlay server="/api" />` |
| [src/app/api/v1/](src/app/api/v1/) | The REST routes |
| [src/server/](src/server/) | Sessions, farms, check-ins, trades, fights, rankings, live events |
| [src/server/db/schema.ts](src/server/db/schema.ts) | Tables: `users`, `farms`, `trade_offers`, `battles`, `days_off` |

- **Identity.** There are no accounts. The first visit creates a player and a random token, which the overlay keeps in `localStorage`. The server stores only the token's SHA-256.
- **Farms.**
  - A farm is one `FarmState` document (JSONB), changed only by `@petfarm/core`'s reducer: `apply`, which settles elapsed time first.
  - Columns copied from it (total level, fight points, record, team, last on-time day) serve the rankings and opponent lists.
  - Every change runs in a transaction with `SELECT … FOR UPDATE`. A request that touches two farms (a trade or a fight result) locks them in id order.
- **Time.**
  - There is no cron. A farm is brought up to date whenever it is read or changed.
  - The rankings and the opponent list also settle, in batches, farms nobody has opened for an hour. This way, players who are away still lose chickens and drop out of the rankings.
- **Live events.**
  - A change sends Postgres `NOTIFY` inside its transaction, so the event goes out only if the change is saved.
  - Each server process `LISTEN`s and passes events to its open `GET /api/v1/events` streams.
  - This works with any number of processes.
  - An import of days off sends a `rules` event to every stream, and each process reloads its days off.
- **Days off in the session.** The session sends the days off of the past 14 days and the next 366 as dates, so the overlay needs no calendar code. It also lists the optional routes this server has in `features` (`playerSearch`, `tradePartner`).
- **Fights.**
  - A fight runs inside the attacker's farm, with the seeded engine.
  - The defender's garden is copied when the fight starts, and the bot plays it.
  - The database keeps the fight whole. Every answer goes through `fightForPlayer` first, so a player can't read the seed or the foe's hidden chickens. The tests check this on every answer they get.
  - `endLateFights` ends the real fights that ran out of time, before each request that shows or changes a farm.
  - The rewards of a real fight go to both farms in one transaction. A unique index allows only one paid win per opponent per day.

## Serving the overlay to other sites

The overlay on this app's own pages calls `/api` on the same origin, so it needs no CORS. To let another site embed the overlay against this server (`server: 'https://farm.example.com/api'`), add CORS headers for `/api/v1/*` in a `src/proxy.ts`, and answer the `OPTIONS` preflight there. Allow the `Authorization` and `Content-Type` headers. Allow only the sites you trust.

## Tests

```sh
pnpm test        # needs the database: pnpm db:up
pnpm typecheck
```

- The tests call the route handlers directly, against the `petfarm_test` database.
  - They migrate it first and empty its tables before each test.
  - They cover sessions, check-ins and deaths, the check-in modes and days off, farm actions, trades, fights and their rewards, leaving a fight and coming back, the daily fight limit, rankings, opponents, player search, garden visits, live events and the sample players.
- The `x-debug-now` header sets the server's clock. It works only when `NODE_ENV=test`.

## License

MIT, see [LICENSE](LICENSE). The art the overlay shows comes from `@petfarm/assets`, under the [Pet Farm art license](https://petfarm.llmstudio.vn/docs/art/#license): it may be used only to run Pet Farm.
