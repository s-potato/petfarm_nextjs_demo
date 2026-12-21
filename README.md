# Pet Farm web

Pet Farm on a server: a Next.js app with Postgres that hosts the Pet Farm overlay for many players. Each player raises chickens through daily check-ins that come from an outside system. Players can also trade online, fight each other's gardens and compete in rankings.

It uses the Pet Farm packages from npm (`@petfarm/core`, `@petfarm/overlay`, `@petfarm/react`, `@petfarm/assets`) and implements their [REST contract](https://petfarm.llmstudio.vn/docs/rest-contract/). The library docs are at [petfarm.llmstudio.vn](https://petfarm.llmstudio.vn/).

## Rules

The server runs `presets.dailyCheckin` from `@petfarm/core` with the settings in [src/server/rules.ts](src/server/rules.ts). The overlay gets the same rules from `GET /api/v1/session`.

- **Check-ins and EXP.** One check-in a day, by 08:00 in the player's timezone. A check-in after 08:00 is recorded but counts as a missed day. Each on-time check-in gives 1 point, and level n needs n + 5 points, so each check-in is 1/(n+5) of a level. The highest level is 10.
- **Care.**
  - A missed day takes 25% care from the chicken in the care slot. There is a 25% chance it also takes 25% from a garden or storage chicken.
  - When the slot holds an egg or a dead chicken, the strike lands on a garden or storage chicken instead.
  - A chicken dies at 0 care.
  - A level-up refills care.
  - At level 10, every 10 check-ins refill care.
  - Three on-time days in a row heal a chicken by 25%.
- **Fights.**
  - Fights against the bot are practice and change nothing.
  - Fights against other players' gardens are real: each player gets 10 a day.
  - Only the first win of the day gives EXP: +1 to each team chicken.
  - A win also takes 1 feather from the loser's basket and gives 1 fight point. This pays once per opponent per day.
- **Trade** is on: players can make a direct offer or an open one.

## Setup

You need Node 22 or later, pnpm 10 and Docker.

```sh
cp .env.example .env         # then set CHECKIN_API_KEY to a long random string
pnpm db:up                   # Postgres 17 in Docker on port 5433 (databases petfarm and petfarm_test)
pnpm install
pnpm db:migrate
pnpm dev                     # http://localhost:3000
```

- `pnpm dev` and `pnpm build` first copy the art from `@petfarm/assets` to `public/petfarm-assets/`, so the site serves the art itself.
- To try library changes that aren't published yet, build the library and link its packages, for example `pnpm link <library>/packages/overlay`. `pnpm install` goes back to the npm versions.
- To change the schema, edit [src/server/db/schema.ts](src/server/db/schema.ts), then run `pnpm db:generate` and `pnpm db:migrate`.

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

In development, [/dev/checkin](http://localhost:3000/dev/checkin) stands in for that system. It lists the players with their Check-in IDs and today's status. In production the page doesn't exist.

## How it works

| Where | What |
|---|---|
| [src/app/farm.tsx](src/app/farm.tsx) | The overlay on the page: `<PetFarmOverlay server="/api" />` |
| [src/app/api/v1/](src/app/api/v1/) | The REST routes |
| [src/server/](src/server/) | Sessions, farms, check-ins, trades, fights, rankings, live events |
| [src/server/db/schema.ts](src/server/db/schema.ts) | Tables: `users`, `farms`, `trade_offers`, `battles` |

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
- **Fights.**
  - A fight runs inside the attacker's farm, with the seeded engine.
  - The defender's garden is copied when the fight starts, and the bot plays it.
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
  - They cover sessions, check-ins and deaths, farm actions, trades, fights and their rewards, the daily fight limit, rankings, opponents, garden visits and live events.
- The `x-debug-now` header sets the server's clock. It works only when `NODE_ENV=test`.

## License

MIT, see [LICENSE](LICENSE). The art the overlay shows comes from `@petfarm/assets`, under the [Pet Farm art license](https://petfarm.llmstudio.vn/docs/art/#license): it may be used only to run Pet Farm.
