# Event polling and API

The ISAPI `/ISAPI/AccessControl/AcsEvent?format=json` search, paging, time
format, and event fields are **provisional and unverified on the target
terminal/firmware**. The small code mapping is derived from Hikvision's
[published SDK event table](https://open.hikvision.com/hardware/v2/%E7%BB%93%E6%9E%84%E4%BD%93/NET_DVR_ACS_ALARM_INFO.html),
not confirmed for this ISAPI response. Other codes are UNKNOWN. Do not rely on
these categories for security or safety decisions before device validation.
No notifications are sent and no access-control settings are changed.

Polling starts at the current time for each new device. Once a search and all
ingestion succeed, the device cursor is stored in PostgreSQL; subsequent polls
re-read one second of overlap and deduplicate. Initial failed attempts are retried
from their original start only while this process remains running; a restart
before the first successful poll starts at the new current time. Late-arriving
events older than the overlap, device/server clock skew, and multiple server
instances polling the same device can cause missed or duplicated observations.
Run one poller instance until device timing and distributed locking are verified.
Absent a device serial/id, identical events in the same second with identical
card, codes, door and verification mode cannot reliably be distinguished.

`GET /api/events` accepts `from`, `to` (ISO timestamps with offset), `deviceId`,
`personId`, `result`, `q`, `page` (default 1), and `pageSize` (default 50,
maximum 100). `GET /api/events/summary` counts stored events over the last 24
hours. Both require an active viewer, operator, or admin session. The API omits
the stored raw payload and device credentials. Raw payloads remain in the
database and may contain personal data; protect database access and backups.
