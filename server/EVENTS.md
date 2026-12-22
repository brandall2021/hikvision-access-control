# Event polling and API

The ISAPI `/ISAPI/AccessControl/AcsEvent?format=json` search, paging, time
format, and event fields are **provisional and unverified on the target
terminal/firmware**. All events are classified UNKNOWN until a device/firmware
mapping is verified; vendor major/minor codes and raw payload are preserved.
The migration also resets prior unverified classifications to UNKNOWN.
In-app notifications are generated for sync errors and for quarantined events
(grouped by device and UTC hour), with no external notifications. No
access-control settings are changed.

`EVENT_CLASSIFICATION_MAP` optionally maps device-specific vendor major/minor
codes to `GRANTED`, `DENIED` or `ALARM`; when unset, all events remain `UNKNOWN`.
`DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES` (default 0) is applied when converting
device timestamps to `Date`. Both settings remain unverified without target
hardware evidence.

Polling starts at the current time for each new device. Before the first fetch,
the initial anchor, fixed end time, search ID and offset are stored in PostgreSQL
for retry after failure or restart. Each cycle fetches at most two pages of 100
records per enabled device concurrently. Scheduler scans do not overlap; each
device has its own in-flight lock, so a slow device is skipped on later ticks
without blocking other devices. Shutdown stops scans and waits for active jobs.
Successful batches are ingested before their offset is checkpointed. The cursor advances to the fixed end only after
the complete search; later searches re-read one second and deduplicate.
Invalid timestamps and non-object records are stored in `EventQuarantine` with
their original JSON, a sanitized reason and a deduplication key. Invalid cards
remain in the event's raw payload without a card or person match. A database
failure while storing either events or quarantine leaves the checkpoint unchanged.
Records at 100 or more nested containers, or containing strings incompatible
with PostgreSQL JSONB, are quarantined with `rawPayload.encoding` set to
`canonical-json-text` and their complete canonical JSON in `rawPayload.json`.
Parse that string as JSON to recover the record; raw payloads for other
quarantined records retain their original JSON structure.

Events containing JSON numbers that overflow JavaScript's finite range are
quarantined with `rawPayload.encoding: "tagged-json-v1"`. The `json` string
contains a typed tree: objects are `["object", [[key, value], ...]]`, arrays
are `["array", [value, ...]]`, null is `["null"]`, and ordinary scalars are
`["string"|"number"|"boolean", value]`. Overflowing numeric literals are
`["nonfinite-json-number", originalLiteral]`, preserving e.g. `1e400` versus
`2e400` and distinguishing both from null. All object keys are sorted for
deduplication; a retry preserves the same numeric token and key. If a
non-finite number is introduced internally without a source literal, it uses
`["nonfinite", "positive-infinity"|"negative-infinity"|"nan"]` instead.
If duplicate JSON keys hide an overflowing literal, the search response is
rejected without advancing the cursor; it cannot be safely reconstructed.

Continuation assumes the terminal provides stable pagination for a fixed search
ID and time window; that behavior is unverified. Records inserted, removed or
reordered ahead of an offset can cause misses or duplicates. Late-arriving events
older than the overlap and device/server clock skew can also cause gaps. A
single poller process now holds a PostgreSQL advisory lock while it is active;
additional processes skip polling when the lock is unavailable. Device requests
use a five-second timeout per search page. `EVENT_DB_TIMEOUT_MS` (default 5000) bounds the device scan, cursor updates and each ingestion transaction:
PostgreSQL `statement_timeout` stops long-running queries and Prisma rolls
back the batch on transaction timeout. The initial search anchor is saved
before the HTTP request; a failed ingestion never advances the cursor.
Absent a device serial/id, identical events in the same second with identical
card, codes, door and verification mode cannot reliably be distinguished.

`GET /api/events` accepts `from`, `to` (ISO timestamps with offset), `deviceId`,
`personId`, `result`, `q`, `page` (default 1), and `pageSize` (default 50,
maximum 100). `GET /api/events/summary` counts stored events over the last 24
hours. Both require an active viewer, operator, or admin session. The API omits
the stored raw payload and device credentials. Event and quarantine raw payloads
remain in the database and may contain personal data; protect database access
and backups.

`GET /api/events/quarantine` is admin-only and returns quarantined payloads with
their `rawPayload`, `error`, `createdAt`, and device metadata for inspection.
`DELETE /api/events/quarantine/:id` removes a quarantine row. Retention cleanup
runs on startup and daily, deleting `AccessEvent` and `EventQuarantine` rows
older than `EVENT_RETENTION_DAYS`.
