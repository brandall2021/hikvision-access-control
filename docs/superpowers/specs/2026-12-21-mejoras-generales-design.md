# Mejoras generales — diseño (2026-12-21)

## Contexto y objetivo

El repositorio `hikvision-access-control` es una consola de **estado deseado**: personas, tarjetas, horarios, reglas y dispositivos se guardan en PostgreSQL, pero la escritura a terminales Hikvision está bloqueada (fail-closed) y los eventos se clasifican `UNKNOWN`. El código y sus tests están sanos (132 tests de servidor, 47 de web, build OK), pero hay brechas de auditoría, rotación de secretos, invalidación de sesiones, concurrencia de polling, retención de datos, notificaciones, paginación y calidad de herramientas.

El objetivo de este trabajo es cerrar esas brechas sin convertir la aplicación en una integración física no verificada. El usuario aprobó el alcance completo listado en la conversación; este documento lo formaliza.

## No objetivo (fuera de alcance por falta de hardware y autorización)

- Habilitar escrituras reales a un terminal, probar modelos/firmware, ni declarar compatibilidad con DS-K1T321MFWX.
- Clasificar eventos con códigos vendor no verificados: la clasificación seguirá desactivada por defecto y solo podrá activarse con un mapa configurado y evidencia documentada.
- Enviar correos/SMS: las notificaciones serán **in-app**, persistidas en PostgreSQL.

## Decisiones generales

- Backend sigue siendo autoridad: permisos, importes (no aplica) y estado se validan siempre en servidor; la UI solo refleja.
- Todo cambio de esquema lleva migración Prisma, tipos, tests y actualización de documentación en el mismo commit lógico.
- Los secretos nunca se registran en logs ni se devuelven por API; los payloads de auditoría se sanitizan (sin passwords, tokens ni credenciales de dispositivo).
- Se mantiene el fail-closed: ningún cambio habilita la sincronización física por defecto.
- Los tests nuevos son TDD: primero fallan, luego se implementa. Se conservan los 179 tests existentes.

## Subproyecto A — Base compartida y esquema

**Archivos**: `server/prisma/schema.prisma`, `server/prisma/migrations/*`, `server/src/app.ts`, `server/src/env.ts`, `web/src/api.ts`.

- `User` gana `tokenVersion Int @default(0)`. El JWT incluye `ver`; `requireAuth`/`requireRole` comparan `ver` con `tokenVersion` de la BD. Subir el contador al cambiar password, rol o estado activo invalida tokens inmediatamente.
- `Notification` nueva: `id`, `userId` FK cascade, `type`, `title`, `body`, `entityType?`, `entityId?`, `read Boolean @default(false)`, `createdAt`; índice `(userId, read, createdAt)`.
- `AuditLog` ya existe: se empieza a usar, sin cambiar su forma.
- `env.ts`: `DEVICE_KEY_VERSION` (default 1), `EVENT_RETENTION_DAYS` (default 90), `EVENT_CLASSIFICATION_MAP` (ruta opcional), `DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES` (default 0), `TRUST_PROXY` (default false). Mantener secretos con mínimo 16 caracteres.
- `app.ts`: registrar routers nuevos de auditoría y notificaciones; `trustProxy` configurable.
- `web/src/api.ts`: parseo JSON defensivo (`json().catch(() => ({}))`), para que un error no-JSON produzca `ApiError` en vez de `SyntaxError`; el aviso de 401 sigue ocurriendo antes del parseo.

## Subproyecto B — Auditoría

**Archivos**: `server/src/services/auditService.ts`, hooks en servicios existentes, `server/src/routes/audit.ts`, tests, vista web.

- Helper `recordAudit({ actorId, action, entity, entityId, detail })` que sanitiza recursivamente claves sensibles (`password`, `passwordHash`, `passwordEncrypted`, `token`, `secret`, `APP_SECRET`, `JWT_SECRET`) y trunca strings largos.
- Eventos registrados: login/logout/fallo de login, creación/actualización/borrado de usuarios y dispositivos, creación/edición/desactivación de personas, alta/baja de tarjetas, CRUD de horarios, alta/revocación de reglas, intents de sync (incluyendo el resultado fail-closed) y prueba de conexión.
- `GET /api/audit` (ADMIN) con filtros por `entity`, `entityId`, `actorUserId`, `from`, `to`, `q` y paginación; sin secretos en `detail`.
- UI: página "Auditoría" solo ADMIN, enlace en el sidebar, tabla con fecha, actor, acción, entidad y detalle.

## Subproyecto C — Secretos y sesiones

**Archivos**: `server/src/lib/crypto.ts`, `server/src/services/userService.ts`, `server/src/auth/authPlugin.ts`, `server/src/routes/auth.ts`, `web/src/auth.tsx`, tests.

- `encryptSecret`/`decryptSecret` con scrypt (salt aleatorio por valor) y prefijo de versión `v2:<salt>:<iv>:<tag>:<cipher>`. `decryptSecret` sigue aceptando el formato legacy v1 para no perder credenciales ya guardadas; `reencryptOnRead` opcional en el servicio de dispositivos.
- `authenticate` y `me` rechazan tokens con `ver` distinto de `tokenVersion`; `bumpTokenVersion` en cambios de password/rol/activo.
- `web/src/auth.tsx`: si Web Locks o localStorage no están disponibles, pasar a modo degradado con banner (no bloqueo total); mantener la serialización cuando sí están disponibles. No se relaja la cookie `Secure` en producción.

## Subproyecto D — Eventos y confiabilidad

**Archivos**: `server/src/jobs/pollEvents.ts`, `server/src/services/eventService.ts`, `server/src/routes/events.ts`, `server/src/integrations/hikvision/mapper.ts`, tests, `server/EVENTS.md`.

- Lock distribuido: cada tick intenta `pg_try_advisory_lock` con una clave fija; si otro proceso tiene el lock, se salta el barrido. `pg_advisory_unlock` en `finally` (también al cerrar). El lock por dispositivo en memoria se conserva.
- Retención: `cleanupOldEvents()` elimina `AccessEvent` y `EventQuarantine` con `createdAt` anterior a `EVENT_RETENTION_DAYS`, en lotes, ejecutada al arrancar y una vez al día.
- `GET /api/events/quarantine` (ADMIN) paginado, con razón y fecha; `rawPayload` solo se devuelve a ADMIN y se marca como dato sensible. `DELETE /api/events/quarantine/:id` (ADMIN) para descartar registros revisados.
- Deadline de base de datos en el polling: envolver lecturas/escrituras con un timeout configurable y registrar error sanitizado sin mover el cursor.
- Clasificación configurable: `EVENT_CLASSIFICATION_MAP` apunta a JSON `{ "model": { "<major.minor>": "GRANTED|DENIED|ALARM" } }`. Sin mapa (default) todo sigue `UNKNOWN`. El mapa se valida con Zod al arrancar.
- Timezone: `DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES` se aplica al convertir stamps del dispositivo a `Date`; default 0. Documentado como no verificado.

## Subproyecto E — Producto y UX

**Archivos**: rutas/servicios de notificaciones, `server/src/routes/{persons,devices,users}.ts`, páginas web, `web/src/components/{Layout,Shared}.tsx`.

- Notificaciones in-app: `GET /api/notifications` (propias, paginado), `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`. Se generan cuando un sync termina en `ERROR` y cuando se cuarentena un evento (agrupado por dispositivo/hora para no inundar).
- UI: contador no leído en el sidebar y panel desplegable con listado y "marcar leído". Sin notificaciones externas.
- Paginación server-side para `GET /api/persons`, `/api/devices`, `/api/users` (`page`, `pageSize` máx. 100, `q`), con `meta` `{page,pageSize,total}`; las páginas web envían parámetros y muestran controles. Se conserva compatibilidad con los llamadores internos.
- `QueryState` con botón "Reintentar" que usa `refetch`.
- Resultado de "Probar conexión" por dispositivo (no global) en `DevicesPage`.
- `UsersPage`: feedback explícito al intentar guardar el usuario propio sin contraseña.

## Subproyecto F — Calidad y documentación

**Archivos**: configs raíz/web/server, `.github/workflows/ci.yml`, `api/openapi.yaml`, `README.md`, `server/EVENTS.md`.

- ESLint + Prettier con scripts `lint` y `format` en ambos paquetes; formateo del código existente.
- Contrato OpenAPI para los endpoints nuevos y los existentes (documento manual, sin generador automático por ahora).
- CI: `npm ci`, tests, build y `npm audit` en ambos paquetes.
- E2E Playwright con un smoke de login, creación de persona y visualización de eventos; configuración y tests incluidos (la instalación del navegador se documenta).
- README: documentar variables nuevas, auditoría, notificaciones, retención y que la verificación con hardware sigue pendiente. `EVENTS.md`: actualizar con clasificación/timezone/lock/retención.

## Verificación final

- `server`: `npm test` (todos los tests existentes + nuevos), `npm run build`.
- `web`: `npm test`, `npm run build`, `npm run lint`.
- Prisma: `npx prisma validate` y migraciones aplicables desde cero.
- `git status` limpio salvo los cambios esperados; commits convencionales; **sin push** sin autorización explícita y confirmación de rama.
