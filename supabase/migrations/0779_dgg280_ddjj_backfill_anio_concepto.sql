-- DGG-280 · DDJJ (observaciones JL) · OBS #2 — backfill del año en comprobantes ya emitidos.
-- Inserta ' · {periodo}' justo después de '(RPAC)' en los items DDJJ que aún no lo tengan,
-- tomando el año del trámite (tramites.periodo). Sólo texto del concepto (no toca importes
-- ni totales). Idempotente: el guard '!~ · \d{4}' evita reaplicar. Son pocos registros
-- (datos de prueba recientes del flujo DDJJ). El fix forward-looking ya quedó en el wizard
-- (WizardCierreDdjj) + el backstop de la RPC (mig 0778).
UPDATE public.items_comprobantes ic
SET descripcion = regexp_replace(
      ic.descripcion,
      '^(Declaración jurada anual \(RPAC\))',
      '\1 · ' || t.periodo
    )
FROM public.comprobantes c
JOIN public.tramites t ON t.id = c.tramite_id
WHERE ic.comprobante_id = c.id
  AND c.estado <> 'anulado'
  AND ic.descripcion ~ '^Declaración jurada anual \(RPAC\)'
  AND ic.descripcion !~ '^Declaración jurada anual \(RPAC\) · \d{4}'
  AND nullif(btrim(t.periodo), '') IS NOT NULL;
