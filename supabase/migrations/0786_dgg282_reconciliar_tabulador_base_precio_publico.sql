-- 0786_dgg282_reconciliar_tabulador_base_precio_publico.sql
-- Side-fix capitalizado al cierre de DGG-282 (flaggeado por Pablo; confirmado
-- "dale a todo" / precio_publico manda para los 7).
--
-- CAUSA RAÍZ (E-GG-337):
--   La fila BASE de public.tabulador_precios (administracion_id/consorcio_id/
--   convenio todos NULL, origen='base') se siembra UNA sola vez en el alta del
--   servicio (crearServicio → precio_inicial, seed genesis 2026-05-20) y NUNCA
--   vuelve a seguir las ediciones posteriores de servicios.precio_publico.
--   resolver_precio_servicio() prefiere esa fila base por sobre el fallback
--   servicios.precio_base, de modo que el prefill de facturación (Comprobante
--   FormDrawer) y el cierre de DDJJ (WizardCierreDdjj) sugerían precios viejos
--   para 7 servicios activos.
--
-- IMPACTO MEDIDO: bug LATENTE, sin mischarges confirmados. Lo único facturado
--   vía items_comprobantes es "Declaraciones juradas anuales", que NO tiene fila
--   base (n_base_rows=0) → cae correctamente a precio_base=20.000. El riesgo era
--   a futuro: aceptar el monto sugerido sin corregir habría subfacturado.
--
-- DECISIÓN (DGG-282, Pablo): servicios.precio_publico es la fuente de verdad
--   para los 7, INCLUIDOS los 2 donde el tabulador estaba más alto
--   (Consulta jurídica 45k→25k, Curso RPAC PBA 120k→80k). JL puede reajustar a
--   mano desde Servicios si cambia un precio.
--
-- FIX (aditivo/correctivo): alinear la fila base ABIERTA (vigente_hasta IS NULL)
--   de cada servicio a servicios.precio_base (= COALESCE(precio_publico,
--   precio_cliente), ya sincronizado por su propio trigger). Se deja breadcrumb
--   en precio_anterior + motivo. NO toca overrides por administración/consorcio/
--   convenio, NO cierra ni crea filas (edición in-place: el valor base siempre
--   debió ser el de la ficha; no es un cambio histórico de precio real).
--
-- Set-based y data-driven (sin IDs hardcodeados, R6). Idempotente: el guard
--   `precio IS DISTINCT FROM s.precio_base` hace que un segundo run sea no-op.

UPDATE public.tabulador_precios AS tp
SET precio          = s.precio_base,
    precio_anterior = tp.precio,
    motivo          = 'Reconciliación DGG-282: tabulador base alineado a precio_publico (seed genesis 2026-05-20 quedó stale)'
FROM public.servicios AS s
WHERE tp.servicio_id = s.id
  AND tp.administracion_id IS NULL
  AND tp.consorcio_id      IS NULL
  AND tp.convenio          IS NULL
  AND tp.vigente_hasta     IS NULL
  AND tp.precio IS DISTINCT FROM s.precio_base;
