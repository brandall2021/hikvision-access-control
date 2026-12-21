# Mejoras generales — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cerrar las brechas de auditoría, secretos/sesiones, confiabilidad de eventos, notificaciones, paginación y calidad del repositorio sin habilitar escrituras físicas no verificadas.

**Architecture:** Seis submódulos con dueños de archivos disjuntos. La base compartida (esquema, migraciones, `env.ts`, `app.ts`, `web/src/api.ts`) se modifica primero y de forma centralizada; los servicios y rutas nuevas se construyen detrás de interfaces explícitas y se registran en `app.ts` en el mismo task que las crea. Los cambios de esquema viajan con su migración y sus tests.

**Tech Stack:** Node 20.19+, Fastify 5, Prisma 6, PostgreSQL 16, Vitest 4, React 18, Vite 6, React Query 5, TypeScript 5.7.

**Spec:** `docs/superpowers/specs/2026-12-21-mejoras-generales-design.md`

## Global Constraints

- Los tests existentes (132 servidor + 47 web) deben seguir pasando.
- Ningún cambio habilita la escritura a terminales: `hikvisionApi.ts` mantiene `unverified()`.
- Sin secretos en logs ni respuestas: sanitizar `password`, `passwordHash`, `passwordEncrypted`, `token`, `secret`.
- Toda ruta nueva usa RBAC en servidor; la UI solo refleja permisos.
- Formato de commits convencional (`feat:`, `fix:`, `test:`, `docs:`, `chore:`).
- Sin `git push` sin autorización explícita y confirmación de rama.
- Comandos: `cd server && npm test && npm run build`; `cd web && npm test && npm run build`.

---

### Task 1: Base compartida — esquema, migración, env y cliente HTTP

**Files:**
- Modify: `server/prisma/schema.prisma`
- Create: `server/prisma/migrations/20261221000000_general_improvements/migration.sql`
- Modify: `server/src/env.ts`
- Modify: `web/src/api.ts`
- Test: `server/src/__tests__/env.test.ts`, `web/src/ApiRobustness.test.tsx`

**Interfaces:**
- Consumes: esquema actual (User, Device, EventQuarantine, AuditLog).
- Produces: `User.tokenVersion: number`, modelo `Notification`, envs `DEVICE_KEY_VERSION`, `EVENT_RETENTION_DAYS`, `EVENT_CLASSIFICATION_MAP`, `DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES`, `TRUST_PROXY`; `request()` lanza siempre `ApiError`.

- [ ] **Step 1: Agregar campos y modelo al schema**

En `server/prisma/schema.prisma`: `User.tokenVersion Int @default(0)`; modelo `Notification { id String @id @default(uuid()) userId String user User @relation(fields:[userId], references:[id], onDelete: Cascade) type String title String body String entityType String? entityId String? read Boolean @default(false) createdAt DateTime @default(now()) @@index([userId, read, createdAt]) }`; relación `notifications Notification[]` en `User`.

- [ ] **Step 2: Escribir la migración**

```sql
ALTER TABLE "User" ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "Notification" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "type" TEXT NOT NULL,
  "title" TEXT NOT NULL, "body" TEXT NOT NULL, "entityType" TEXT,
  "entityId" TEXT, "read" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Notification_userId_read_createdAt_idx" ON "Notification"("userId","read","createdAt");
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
```

- [ ] **Step 3: Extender EnvSchema**

```ts
DEVICE_KEY_VERSION: z.coerce.number().int().positive().default(1),
EVENT_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
EVENT_CLASSIFICATION_MAP: z.string().optional(),
DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES: z.coerce.number().int().min(-1440).max(1440).default(0),
TRUST_PROXY: z.enum(["true","false"]).default("false").transform(v => v === "true"),
```

- [ ] **Step 4: Test de env (failing → passing)**

```ts
it("acepta los valores por defecto nuevos", () => {
  expect(env.DEVICE_KEY_VERSION).toBe(1);
  expect(env.EVENT_RETENTION_DAYS).toBe(90);
  expect(env.DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES).toBe(0);
  expect(env.TRUST_PROXY).toBe(false);
});
```

- [ ] **Step 5: Cliente HTTP defensivo**

```ts
let data: any = {};
try { data = await response.json(); } catch { /* cuerpo vacío o no JSON */ }
if (!response.ok) throw new ApiError(data.error || "Error de solicitud", response.status);
```

- [ ] **Step 6: Test web**

```tsx
it("lanza ApiError ante 500 con cuerpo vacío", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 500, ok: false, json: async () => { throw new SyntaxError("x"); } }));
  await expect(request("/api/persons")).rejects.toMatchObject({ status: 500, message: "Error de solicitud" });
});
```

- [ ] **Step 7: Validar y commitear**

`cd server && npx prisma validate && npm test && npm run build`; `cd web && npm test`; `git add ... && git commit -m "feat: base compartida para mejoras generales"`.

---

### Task 2: Criptografía v2 e invalidación de sesiones

**Files:**
- Modify: `server/src/lib/crypto.ts`, `server/src/services/userService.ts`, `server/src/auth/authPlugin.ts`, `server/src/routes/auth.ts`, `server/src/routes/users.ts`
- Test: `server/src/__tests__/crypto.test.ts`, `server/src/__tests__/auth.test.ts`

**Interfaces:**
- Produces: `encryptSecret(plain:string):string` → `v2:<salt>:<iv>:<tag>:<cipher>`; `decryptSecret(value:string):string` acepta v1 y v2; `bumpTokenVersion(userId:string):Promise<void>`; JWT payload incluye `ver`.

- [ ] **Step 1: Test crypto v2 (falla)**
```ts
it("cifra con v2 y lee ambos formatos", () => {
  const enc = encryptSecret("secreto");
  expect(enc.startsWith("v2:")).toBe(true);
  expect(decryptSecret(enc)).toBe("secreto");
  expect(decryptSecret(legacyEncrypt("viejo"))).toBe("viejo");
});
```
- [ ] **Step 2: Implementar scrypt**: `salt=randomBytes(16)`, `key=scryptSync(APP_SECRET,salt,32)`, AES-256-GCM, todo en hex, prefijo `v2:`; `decryptSecret` detecta prefijo y usa el legacy para el resto.
- [ ] **Step 3: Test tokenVersion (falla)**
```ts
it("rechaza un JWT emitido antes de subir tokenVersion", async () => {
  const token = await loginAsAdmin();
  await bumpTokenVersion(adminId);
  const res = await app.inject({ method:"GET", url:"/api/auth/me", cookies:{ session: token } });
  expect(res.statusCode).toBe(401);
});
```
- [ ] **Step 4: Implementar**: `auth.ts` firma con `ver: user.tokenVersion`; `authPlugin.ts` compara `request.user.ver !== current.tokenVersion` → 401; `bumpTokenVersion` en `updateUser`, `deleteUser` del propio usuario, `setPassword` y cambio de `role`/`active`.
- [ ] **Step 5: Correr tests y commitear** `git commit -m "feat: derivar claves con scrypt e invalidar tokens versionados"`.

---

### Task 3: Auditoría en servidor

**Files:**
- Create: `server/src/services/auditService.ts`, `server/src/routes/audit.ts`
- Modify: `server/src/app.ts`, servicios de auth/users/devices/persons/access/sync
- Test: `server/src/__tests__/audit.test.ts`

**Interfaces:**
- Produces: `recordAudit(input:{actorId:string|null,action:string,entity:string,entityId?:string|null,detail?:Record<string,unknown>}):Promise<void>`; `GET /api/audit`.

- [ ] **Step 1: Test del sanitizador (falla)**
```ts
it("no registra passwords ni tokens", async () => {
  await recordAudit({ actorId:"a", action:"user.update", entity:"User", entityId:"u", detail:{ password:"x", passwordHash:"y", name:"Ana" } });
  const [row] = await prisma.auditLog.findMany();
  expect(JSON.stringify(row.detail)).not.toContain("x");
  expect(row.detail).toMatchObject({ name:"Ana" });
});
```
- [ ] **Step 2: Implementar `sanitizeDetail`** recursivo: reemplaza valores de claves sensibles por `"[redacted]"`, trunca strings a 1000 caracteres, descarta funciones/ciclos.
- [ ] **Step 3: Test de endpoint (falla)**: ADMIN ve entradas filtradas por `entity` y paginadas; VIEWER recibe 403; `detail` sin secretos.
- [ ] **Step 4: Registrar eventos** en los puntos listados en la spec; login fallido incluye solo el `username` (nunca password).
- [ ] **Step 5: Registrar router en `app.ts`** junto a los demás (`await app.register(auditRoutes)`).
- [ ] **Step 6: Tests y commit** `git commit -m "feat: registrar auditoría de operaciones sensibles"`.

---

### Task 4: Lock distribuido, retención y cuarentena

**Files:**
- Modify: `server/src/jobs/pollEvents.ts`, `server/src/services/eventService.ts`, `server/src/app.ts`
- Create: `server/src/routes/quarantine.ts`, `server/src/services/retentionService.ts`
- Test: `server/src/__tests__/eventLifecycle.test.ts`, `server/src/__tests__/quarantine.test.ts`
- Docs: `server/EVENTS.md`

**Interfaces:**
- Produces: `tryAcquirePollingLock():Promise<boolean>`, `releasePollingLock():Promise<void>`, `cleanupOldEvents():Promise<number>`, `GET /api/events/quarantine`, `DELETE /api/events/quarantine/:id`.

- [ ] **Step 1: Test de lock (falla)**
```ts
it("omite el barrido cuando otro proceso tiene el lock", async () => {
  expect(await tryAcquirePollingLock()).toBe(true);
  expect(await tryAcquirePollingLock()).toBe(false);
  await releasePollingLock();
  expect(await tryAcquirePollingLock()).toBe(true);
});
```
- [ ] **Step 2: Implementar** con `SELECT pg_try_advisory_lock(723194)` / `SELECT pg_advisory_unlock(723194)` vía `prisma.$queryRaw`; en `startEventPolling`, si no se adquiere, registrar y salir; liberar en `stopPolling` y en `finally`.
- [ ] **Step 3: Test de retención (falla)**: crea eventos con `createdAt` antiguo y reciente, `cleanupOldEvents()` solo borra los antiguos y devuelve el conteo.
- [ ] **Step 4: Implementar** `deleteMany` por lotes con `createdAt < new Date(Date.now() - EVENT_RETENTION_DAYS*86400000)`; ejecutar al arrancar y en `setInterval` diario; detener con el servidor.
- [ ] **Step 5: Test de cuarentena (falla)**: ADMIN lista y borra; VIEWER 403; `rawPayload` se devuelve solo a ADMIN.
- [ ] **Step 6: Implementar router, registrarlo en `app.ts` y actualizar `EVENTS.md`**.
- [ ] **Step 7: Tests y commit** `git commit -m "feat: lock distribuido, retención e inspección de cuarentena"`.

---

### Task 5: Clasificación y timezone configurables

**Files:**
- Modify: `server/src/integrations/hikvision/mapper.ts`, `server/src/services/eventService.ts`, `server/src/app.ts`
- Test: `server/src/__tests__/mapper.test.ts`, `server/src/__tests__/eventService.test.ts`

**Interfaces:**
- Produces: `loadClassificationMap():Map<string,AccessEventResult>` (vacía por defecto), `classifyEvent(major:number,minor:number):AccessEventResult`.

- [ ] **Step 1: Test (falla)**: sin mapa, `classifyEvent(1,2)==="UNKNOWN"`; con mapa cargado desde `EVENT_CLASSIFICATION_MAP`, `classifyEvent(1,2)==="GRANTED"`.
- [ ] **Step 2: Implementar** validación Zod del JSON, carga al arrancar, errores de archivo → mapa vacío + warning (nunca aborta).
- [ ] **Step 3: Test timezone (falla)**: con offset +180, un stamp `2026-01-01T00:00:00` se guarda como `2025-12-31T21:00:00Z`.
- [ ] **Step 4: Implementar** aplicando el offset en la conversión del timestamp del dispositivo en `ingestEvents`; documentar que no está verificado.
- [ ] **Step 5: Tests y commit** `git commit -m "feat: clasificación y timezone configurables para eventos"`.

---

### Task 6: Notificaciones in-app

**Files:**
- Create: `server/src/services/notificationService.ts`, `server/src/routes/notifications.ts`
- Modify: `server/src/services/syncService.ts`, `server/src/services/eventService.ts`, `server/src/app.ts`, `web/src/components/Layout.tsx`, `web/src/api.ts`, `web/src/App.tsx`
- Test: `server/src/__tests__/notifications.test.ts`, `web/src/Notifications.test.tsx`

**Interfaces:**
- Produces: `notifyUser(userId, type, title, body, entityType?, entityId?)`, `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`.

- [ ] **Step 1: Test backend (falla)**: al fallar un sync se crea notificación para ADMIN/OPERATOR; `GET` devuelve solo las del usuario; marcar leído funciona; VIEWER no recibe notificaciones de sync.
- [ ] **Step 2: Implementar servicio/rutas** y disparadores en `syncService` (ERROR) y cuarentena (agrupada por dispositivo/hora).
- [ ] **Step 3: Test UI (falla)**: badge con conteo, panel con lista, "marcar leído" actualiza cache.
- [ ] **Step 4: Implementar** `NotificationBell` en `Layout` y métodos en `api.ts`.
- [ ] **Step 5: Tests y commit** `git commit -m "feat: notificaciones in-app de sync y cuarentena"`.

---

### Task 7: Paginación server-side y UX

**Files:**
- Modify: `server/src/routes/persons.ts`, `server/src/routes/devices.ts`, `server/src/routes/users.ts`, servicios correspondientes, `web/src/pages/{PersonsPage,DevicesPage,UsersPage}.tsx`, `web/src/components/Shared.tsx`, `web/src/api.ts`
- Test: tests de rutas existentes + `web/src/Pagination.test.tsx`

**Interfaces:**
- Produce: respuestas `{persons|devices|users, meta:{page,pageSize,total}}`; `page` default 1, `pageSize` default 50, máx 100, `q` opcional.

- [ ] **Step 1: Tests backend (falla)**: `GET /api/persons?page=2&pageSize=2&q=Ana` devuelve 2 filas y `meta.total`; parámetros inválidos → 400.
- [ ] **Step 2: Implementar** `skip/take` y `where` con `OR` sobre campos de búsqueda; mismo patrón para devices/users.
- [ ] **Step 3: Tests UI (falla)**: controles página anterior/siguiente y mensaje vacío.
- [ ] **Step 4: Implementar** params en `api.persons/devices/users` y controles en las páginas; conservar filtros locales de personas.
- [ ] **Step 5: UX**: `QueryState` con botón "Reintentar" (`refetch`); `test-connection` por dispositivo; feedback al guardar usuario propio sin password.
- [ ] **Step 6: Tests y commit** `git commit -m "feat: paginación server-side y mejoras de UX"`.

---

### Task 8: Robustez de autenticación web y calidad

**Files:**
- Modify: `web/src/auth.tsx`, `web/src/App.tsx`, configs ESLint/Prettier, `.github/workflows/ci.yml`, `api/openapi.yaml`, `README.md`
- Create: `web/playwright.config.ts`, `web/e2e/smoke.spec.ts`
- Test: `web/src/SharedAuth.test.tsx`, E2E smoke

**Interfaces:**
- Consumes: `request()` defensivo de Task 1, `tokenVersion` de Task 2.
- Produces: modo degradado de auth, scripts `lint`/`format`, CI, contrato OpenAPI.

- [ ] **Step 1: Test auth degradado (falla)**: sin `navigator.locks`, la UI muestra aviso y permite carga de sesión de solo lectura sin enviar logout.
- [ ] **Step 2: Implementar** fallback en `auth.tsx` manteniendo la serialización cuando Web Locks existe.
- [ ] **Step 3: Configurar ESLint + Prettier** en `server/` y `web/`; scripts `lint`, `format`; ejecutar formateo y corregir errores de lint.
- [ ] **Step 4: E2E smoke** con Playwright: login, alta de persona, listado de eventos.
- [ ] **Step 5: Documentar** OpenAPI (endpoints nuevos), CI con tests/build/audit, README con variables nuevas y keep-out de hardware.
- [ ] **Step 6: Verificación final completa y commit** `git commit -m "chore: robustez de auth, lint, E2E y documentación"`.

## Self-review

- Spec coverage: A→Task 1, B→Task 3, C→Task 2 + Task 8, D→Task 4 + 5, E→Task 6 + 7, F→Task 8. Sin huecos.
- Placeholders: sin TBD/TODO; cada task tiene comandos y tests concretos.
- Type consistency: `bumpTokenVersion`, `recordAudit`, `tryAcquirePollingLock`, `cleanupOldEvents`, `classifyEvent`, `notifyUser` se definen una sola vez y se consumen con el mismo nombre.
