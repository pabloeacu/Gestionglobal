-- 0783_dgg280_reconciliar_condicion_iva_emisor.sql
-- DGG-280 · E-GG-332 — Reconciliar el split-brain de la condición fiscal del EMISOR.
--
-- Contexto (destapado por la observación de Pablo sobre obs JL #1):
--   La condición fiscal del emisor vivía en DOS lugares que se contradecían:
--     • arca_emisores (fuente de verdad desde DGG-31 / mig 0159): fila es_default
--       'Gestión Global', CUIT 27225982746 (persona física) → condicion_iva='monotributo'.
--       Es la que gobierna los 264 comprobantes (emisor_id seteado) y el PDF.
--     • config_global.condicion_iva = 'responsable_inscripto' → NO era un valor elegido,
--       sino el DEFAULT del schema que nunca se sincronizó (cuit también NULL). Según la
--       mig 0159, config_global.* fiscal es un fallback redundante que "se sincroniza
--       manualmente desde la UI"; la fuente de verdad es arca_emisores.
--
--   Hoy el drift no cambia ningún número (todos los comprobantes son tipo X y resuelven
--   su emisor por emisor_id → arca_emisores=monotributo). Pero generateComprobantePdf.ts
--   loadEmisor() cae a config_global cuando un comprobante no tiene emisor_id, y
--   drawEmisorBlock usa condicion_iva para decidir si discrimina IVA: con el valor stale
--   'responsable_inscripto' un comprobante A/B sin emisor_id discriminaría IVA de forma
--   incorrecta para un emisor que en realidad es monotributo (emite Factura C).
--
-- Decisión (Pablo, 2026-12-11): Gestión Global es MONOTRIBUTO (emite Factura C al activar
--   ARCA). Por lo tanto el valor correcto es 'monotributo' y el stale 'responsable_inscripto'
--   es el bug. Sincronizamos el fallback con la fuente de verdad.
--
-- NO se toca cuit (NULL por diseño: sync manual) ni la capacidad RI del sistema: el form
-- general de Facturación, el motor contable, el PDF y el edge de ARCA siguen soportando
-- emisor RI + Factura A/B con IVA discriminado para cuando corresponda.

UPDATE public.config_global
SET condicion_iva = 'monotributo',
    updated_at = now()
WHERE id = 1
  AND condicion_iva <> 'monotributo';

-- Verificación inline: tras el UPDATE, config_global y el emisor default deben coincidir.
DO $$
DECLARE
  v_cfg   text;
  v_emis  text;
BEGIN
  SELECT condicion_iva INTO v_cfg FROM public.config_global WHERE id = 1;
  SELECT condicion_iva INTO v_emis
    FROM public.arca_emisores
    WHERE es_default = true AND activo = true
    ORDER BY created_at NULLS LAST
    LIMIT 1;

  IF v_cfg IS DISTINCT FROM 'monotributo' THEN
    RAISE EXCEPTION 'config_global.condicion_iva quedó en % (esperado monotributo)', v_cfg;
  END IF;
  IF v_emis IS NOT NULL AND v_emis IS DISTINCT FROM v_cfg THEN
    RAISE EXCEPTION 'Drift persistente: config_global=% vs arca_emisor default=%', v_cfg, v_emis;
  END IF;
END $$;
