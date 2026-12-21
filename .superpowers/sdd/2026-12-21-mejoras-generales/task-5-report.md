# Task 5 — clasificación y timezone configurables

## Resumen
- Añadí `loadClassificationMap()` y `classifyEvent(major, minor)` en `server/src/integrations/hikvision/mapper.ts`.
- El mapa se lee desde `env.EVENT_CLASSIFICATION_MAP`, se valida con Zod y cae a mapa vacío con warning si el JSON es inválido.
- `server/src/app.ts` ahora carga la clasificación al arrancar.
- `server/src/services/eventService.ts` clasifica `eventType` por `major.minor` y aplica `DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES` al construir `eventTime`.
- Agregué tests para:
  - fallback `UNKNOWN`
  - carga desde env
  - warning por JSON inválido
  - clasificación en ingestión
  - offset de timezone en ingestión

## Tests ejecutados
- `npm test -- src/__tests__/mapper.test.ts src/__tests__/eventService.test.ts`
- `npm test`
- `npm run build`

## Resultados
- 151/151 tests OK
- build OK

## Commit
- `feat: clasificación y timezone configurables para eventos`

## Preocupaciones residuales
- El ajuste de timezone asume timestamps de dispositivo sin zona explícita y los trata como UTC antes de aplicar el offset.
- No se verificó con hardware Hikvision real.
