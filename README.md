# Hikvision access control

Web application for maintaining people, card numbers, desired access rules,
devices, and event history. **Terminal access synchronization is blocked**:
the production adapter fails closed for all provision, access-change and revoke
operations. Do not rely on this application to grant or remove physical access.
No target hardware has been verified.

## Current behavior

| Change in the web app | Stored as desired state | Applied to a terminal |
| --- | --- | --- |
| Add/edit a person, card or access rule | Yes | **No** |
| Remove a card or access rule | Yes | **No**; existing device access may remain |
| Person/device sync button | Disabled | **No**; writes and revokes are blocked |

The sync API can report an attempted sync, but its device operations fail
closed. Sync buttons do not make provisioning or revocation safe or active. Manage
physical access independently until a separately implemented, verified adapter
is approved. Card numbers are entered manually; check their format against the
actual reader before using them. The intended scope is card-only.

Enabled devices are polled for events, but the ISAPI event query, response
semantics, timezone and mapping are provisional and unverified. Event results
remain `UNKNOWN` until device-specific evidence supports classification.
Alert/event history is available in the app. **In-app notifications** are generated
for sync errors and quarantined events (grouped by device and UTC hour to avoid
flooding); no external notifications (email/SMS/push) are sent.

## Prerequisites

- Node.js **20.19.0 or newer for the server**; the web package requires Node
  20 or newer. Use Node 20.19+ for both.
- PostgreSQL 16, or Docker and Docker Compose for the development database.
- HTTPS in production: session cookies have the `Secure` attribute. Use a
  reverse proxy with a trusted certificate, even on a LAN.
- Access to an isolated LAN for any eventual device testing. Digest ISAPI
  support and endpoint behavior must be verified with the actual firmware.

The current server dependency audit reports critical `fast-jwt` and high `zod`
advisories. Assess and remediate them before deployment; the network
restrictions below do not eliminate application vulnerabilities.

## Development setup

Run from the project root. Commands use a POSIX shell; on Windows, copy
`.env.example` to `server/.env` using PowerShell's `Copy-Item` instead of `cp`.

```sh
docker compose up -d
cp .env.example server/.env
```

Edit `server/.env`: set `DATABASE_URL` for your database and set independent,
strong, random `APP_SECRET` and `JWT_SECRET`, plus a strong, unique
`ADMIN_INITIAL_PASSWORD`. For example, run the following command separately
for each secret and store the results securely:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

The example Compose credentials are **development-only**. Never commit `.env`
or use its placeholder values in production. When no administrator exists,
the server creates user `admin` with `ADMIN_INITIAL_PASSWORD` before listening.
In development/test only, omitting it uses the insecure `admin123` fallback and
prints a warning. In production (and other environments), an absent password
with no existing admin aborts startup; an existing admin needs no initial
password. Change or remove any previously seeded weak password.

Install dependencies and apply development migrations:

```sh
cd server
npm ci
npx prisma migrate dev
npm run dev
```

In another terminal:

```sh
cd web
npm ci
npm run dev
```

Open the URL printed by Vite; `/api` is proxied to the server on port 3001.
Run the two processes from their respective directories so the server loads
`server/.env`.

## Production deployment

Build the web app, install server dependencies including the Prisma CLI, apply
migrations, build and start the server:

```sh
cd web
npm ci --include=dev
npm run build
cd ../server
npm ci --include=dev
npx prisma migrate deploy
npm run build
npm prune --omit=dev
npm start
```

The build stage explicitly includes dev dependencies even when
`NODE_ENV=production`, because Vite, TypeScript and the Prisma CLI are needed
to build and migrate. Prune dev dependencies after migration and build, or
deploy the built artifacts and production dependencies in a separate runtime
stage. Repeat migrations with the build/migration tooling on each release.

Before migrating or starting, provide production environment variables,
including `NODE_ENV=production`, a production `DATABASE_URL`, strong unique
`APP_SECRET` and `JWT_SECRET`, and `ADMIN_INITIAL_PASSWORD` when bootstrapping
the first admin. Supply these through the environment or a protected
`server/.env`. Store and restrict secrets separately; losing `APP_SECRET` can
make stored device credentials unreadable. Rotate any exposed credentials.

Keep the built `web/dist` beside `server`: in production Fastify serves only
that directory and the SPA entry point, and `/api/*` remains the API. Place a
properly configured HTTPS reverse proxy in front, restrict proxy and server
access to authorized LAN hosts, and firewall the database and backend; the
server itself listens on `0.0.0.0`. Do not expose it to the public internet.
Secure device communications and isolate the terminal network as appropriate.
Synchronize server and terminal clocks and verify timezone settings.

Back up PostgreSQL regularly, test restores, and separately protect and back
up required secrets. Plan for terminal configuration backup and recovery too;
a database backup is not a backup of the terminal's physical access state.

## Environment variables

In addition to `DATABASE_URL`, `APP_SECRET`, `JWT_SECRET`, `PORT`,
`POLL_INTERVAL_MS`, `NODE_ENV` and `ADMIN_INITIAL_PASSWORD` (see
`.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `DEVICE_KEY_VERSION` | `1` | Key derivation version for stored device credentials; `2` uses scrypt + AES-GCM, older ciphertexts remain decryptable. |
| `EVENT_RETENTION_DAYS` | `90` | Daily retention cleanup for old `AccessEvent` rows. |
| `EVENT_DB_TIMEOUT_MS` | `5000` | PostgreSQL statement deadline and Prisma transaction timeout for polling reads, ingestion and cursor updates. |
| `EVENT_CLASSIFICATION_MAP` | unset | Optional JSON mapping of device-specific event codes to `GRANTED`/`DENIED`/`ALARM`; without it events stay `UNKNOWN`. Unverified without hardware. |
| `DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES` | `0` | Offset applied when converting device timestamps to `Date`. Unverified without hardware. |
| `TRUST_PROXY` | `false` | Set `true` behind a trusted HTTPS reverse proxy so `Secure` cookies and client IP handling work correctly. |

Changing a user's password, role or active flag increments `User.tokenVersion`,
which invalidates previously issued session tokens. Session cookies carry a `ver`
claim checked on every request; tokens without `ver` are treated as version 0
for rolling deployments.

Without Web Locks, the web UI can load the current session with a warning but
cannot submit login, logout, or other mutations. Server-side authorization
still applies independently; the read-only fallback is a browser safeguard,
not an alternative to role checks.

## Audit, quarantine and notifications

- **Audit log** (`GET /api/audit`, ADMIN only): sanitized JSON details (secrets
  redacted) for user, device, person, schedule, access-rule, sync, quarantine,
  login and auth-failure actions.
- **Event quarantine**: malformed or unparseable device payloads are stored for
  ADMIN inspection (`GET /api/events/quarantine`) and can be discarded
  (`DELETE /api/events/quarantine/:id`). `rawPayload` is sensitive and only
  returned to ADMIN.
- **Notifications** (`GET /api/notifications`, `POST /api/notifications/:id/read`,
  `POST /api/notifications/read-all`): personal, paginated, deduplicated in-app
  messages for sync `ERROR` and quarantine buckets.
- Event polling uses a PostgreSQL advisory lock so multiple server instances do
  not poll the same devices concurrently; old events are cleaned up daily.
- The HTTP contract is documented manually in `api/openapi.yaml`.

## Quality checks and E2E

```sh
cd server && npm run lint && npm test && npm run build
cd ../web && npm run lint && npm test && npm run build
```

Playwright E2E smoke covers login, person creation and event listing:

```sh
cd web
npx playwright install chromium   # first time only
npm run test:e2e
```

It expects a running server and frontend (`http://127.0.0.1:5173`, proxying
`/api` to port 3001) with seeded admin credentials. Override with
`E2E_BASE_URL`, `E2E_USERNAME` and `E2E_PASSWORD` as needed. CI (`.github/workflows/ci.yml`)
runs lint, Prisma validation, unit tests, builds, `npm audit --omit=dev` and the
Playwright smoke against an ephemeral PostgreSQL instance.

## Roles

- **ADMIN**: manages users and devices, plus operational data.
- **OPERATOR**: manages people, cards, schedules and desired access, tests
  connections and may initiate sync attempts through the API (the UI buttons
  are disabled and device writes remain blocked).
- **VIEWER**: read-only access to operational data and event history.

## Real-device integration checklist — NOT COMPLETED

No DS-K1T321MFWX, credentials, device address or hardware was available for
this checklist. The following is a controlled future verification plan, not a
claim of compatibility. Do not bypass the current write block to run it.

1. Obtain authorization and use a **non-production test device**, a sacrificial
   test person and card, and an isolated LAN. Record the exact model, firmware,
   configuration, test date and operator.
2. Confirm connection and the device-info read endpoint and HTTP Digest
   challenge/response behavior. Capture sanitized request/response evidence;
   never include credentials, tokens or unredacted personal data.
3. Establish the actual card number representation from the reader and event
   records. Confirm leading zeros and normalization; do not guess formats.
4. Verify the read-only event query, pagination, returned fields, event codes,
   timestamps, timezone and clock synchronization. Compare a known test event
   with event history; leave classification `UNKNOWN` until proven.
5. **Before any write**, establish and review an ownership and foreign-record
   collision procedure (never overwrite or delete records not owned by the
   application), a device backup and tested rollback, one isolated door,
   an authorized operator, and an emergency recovery plan. Ensure no one is
   dependent on that door for access or egress.
6. Only after those safeguards are approved and a separate, evidence-based
   adapter implementation is available: test a sacrificial grant, schedule
   and revoke, including failure/retry and rollback. Independently confirm
   access granted and then denied on the isolated terminal.
7. Verify resulting events, card matching and reported sync states against
   observed device state. Record evidence, limitations and firmware-specific
   results before claiming any support.
