-- DGG-280 · OBS JL #7 — retirar el tabulador DDJJ vencido ($18.000).
-- Pablo (2026-12-10) confirmó $20.000 (precio base del servicio) como precio vigente de la
-- DDJJ por consorcio y pidió retirar el tabulador vencido para que no quede en estado
-- 'vencido' ni genere confusión en la pantalla de precios. La fila ($18.000, vigencia
-- 2026-05-20..2026-11-26) ya estaba expirada → el resolver_precio_servicio ya caía a
-- precio_base=20000; esto NO cambia lo que se factura, sólo limpia el historial.
-- Verificado: 0 referencias en precio_audit (FK NO ACTION, sin violación).
-- Guard: sólo la fila GLOBAL vencida del servicio DDJJ (no toca filas vigentes ni de otros).
DELETE FROM public.tabulador_precios
WHERE servicio_id = '1dfc658c-3f3f-4edd-ad49-2d3d458e6f6a'  -- Declaraciones juradas anuales
  AND administracion_id IS NULL
  AND consorcio_id IS NULL
  AND coalesce(vigente_hasta, '9999-12-31') < current_date;
