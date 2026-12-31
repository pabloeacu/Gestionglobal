-- ════════════════════════════════════════════════════════════════════════════
-- DGG-295 F2C · hardening §6 (hallazgo Agente B #11): el linkeo de egresos sólo
-- debe ofrecer/aceptar egresos cargados MANUALMENTE en la caja del partner.
--
-- Antes, `egresos_vinculables` y el guard de `linkear_pago_existente` sólo
-- excluían `origen='reversion'`. Eso dejaba pasar egresos OPERATIVOS que podrían
-- vivir en la caja del partner con `partner_id_atribucion = NULL`:
--   · 'pago_egreso'        (pago de una obligación operativa)
--   · 'facturacion'        (egreso generado por el módulo de facturación)
--   · 'derivacion_gestoria'(egreso derivado de gestoría)
-- Un gerente podía, por error, imputar uno de esos como "pago de liquidación"
-- (footgun; no corrompe el devengado —ya probado— pero infla total_pagado/estado
-- de la rendición hasta que se desvincule).
--
-- Fix (fail-closed / allow-list): sólo `origen = 'manual'` es vinculable. Es el
-- único origen de un egreso de liquidación cargado a mano (los 3 retiros reales
-- de FunPlata son 'manual'). Los pagos creados por el propio flujo de liquidación
-- llevan `origen='liquidacion_partner'` + `rendicion_id` seteado → ya quedan fuera
-- por `rendicion_id IS NULL`. Un reintegro pagado como transferencia entre cuentas
-- es `tipo='transferencia_out'` → ya excluido por `tipo='egreso'`. Ningún caso
-- legítimo se pierde; se cierra el footgun. `E-GG-389`.
--
-- Sin cambio de firma → `CREATE OR REPLACE` reemplaza in-place (R16: 0 overloads).
-- 100% ADITIVO: el linkeo sigue seteando sólo `movimientos.rendicion_id`; el
-- invariante devengado (partner_id_atribucion) no se toca.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── egresos_vinculables: allow-list origen='manual' ────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_egresos_vinculables(p_rendicion_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r        public.partner_rendiciones%ROWTYPE;
  v_caja   uuid;
  v_json   jsonb;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO r FROM public.partner_rendiciones WHERE id = p_rendicion_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE='P0002'; END IF;
  SELECT caja_id INTO v_caja FROM public.partners WHERE id = r.partner_id;
  IF v_caja IS NULL THEN RETURN '[]'::jsonb; END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.fecha DESC, x.monto DESC), '[]'::jsonb)
  INTO v_json
  FROM (
    SELECT m.id, m.fecha, m.monto, m.descripcion
    FROM public.movimientos m
    WHERE m.caja_id = v_caja
      AND m.tipo = 'egreso'
      AND m.estado <> 'anulado'
      AND m.revertido_at IS NULL
      AND m.origen = 'manual'                   -- sólo egresos cargados a mano (E-GG-389): excluye
                                                -- reversión, pagos operativos (pago_egreso/facturacion/
                                                -- derivacion_gestoria) y los del propio flujo de liquidación
      AND m.rendicion_id IS NULL
      AND m.partner_id_atribucion IS NULL      -- excluye costos atribuidos (ya en el devengado)
      AND m.fecha >= r.periodo_desde            -- del período en adelante (los pagos pueden ser post-cierre)
  ) x;
  RETURN v_json;
END;
$function$;

-- ─── linkear_pago_existente: guard origen='manual' (reemplaza el guard de reversión) ──
CREATE OR REPLACE FUNCTION public.partner_rendicion_linkear_pago_existente(
  p_rendicion_id uuid,
  p_concepto_id  uuid,
  p_movimiento_id uuid
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r        public.partner_rendiciones%ROWTYPE;
  v_caja   uuid;
  m        public.movimientos%ROWTYPE;
  v_pago_id uuid;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;

  SELECT * INTO r FROM public.partner_rendiciones WHERE id = p_rendicion_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE='P0002'; END IF;
  IF r.estado NOT IN ('cerrada','pagada_parcial') THEN
    RAISE EXCEPTION 'Solo se vinculan pagos sobre una rendicion cerrada (actual: %)', r.estado USING ERRCODE='42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.partner_rendicion_conceptos
                 WHERE id = p_concepto_id AND rendicion_id = p_rendicion_id) THEN
    RAISE EXCEPTION 'El concepto no pertenece a esta rendicion' USING ERRCODE='22023';
  END IF;

  SELECT caja_id INTO v_caja FROM public.partners WHERE id = r.partner_id;
  IF v_caja IS NULL THEN RAISE EXCEPTION 'El partner no tiene una caja bancaria vinculada' USING ERRCODE='42501'; END IF;

  SELECT * INTO m FROM public.movimientos WHERE id = p_movimiento_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Movimiento no encontrado' USING ERRCODE='P0002'; END IF;
  IF m.caja_id <> v_caja THEN RAISE EXCEPTION 'El egreso no pertenece a la caja del partner' USING ERRCODE='22023'; END IF;
  IF m.tipo <> 'egreso' THEN RAISE EXCEPTION 'Solo se vinculan egresos' USING ERRCODE='22023'; END IF;
  IF m.estado = 'anulado' OR m.revertido_at IS NOT NULL THEN RAISE EXCEPTION 'El egreso esta anulado/revertido' USING ERRCODE='22023'; END IF;
  IF m.origen <> 'manual' THEN
    RAISE EXCEPTION 'Solo se vinculan egresos cargados manualmente en la caja del partner (origen actual: %); no pagos operativos ni contra-asientos', m.origen USING ERRCODE='22023';
  END IF;
  IF m.rendicion_id IS NOT NULL THEN RAISE EXCEPTION 'El egreso ya esta vinculado a una rendicion' USING ERRCODE='22023'; END IF;
  IF m.partner_id_atribucion IS NOT NULL THEN RAISE EXCEPTION 'El egreso esta atribuido al devengado; no es un pago de liquidacion' USING ERRCODE='22023'; END IF;

  -- Linkeo: sólo se setea rendicion_id (el egreso real conserva su origen y estado).
  UPDATE public.movimientos SET rendicion_id = p_rendicion_id, updated_at = now()
   WHERE id = p_movimiento_id;

  INSERT INTO public.partner_rendicion_pagos
    (rendicion_id, concepto_id, monto, fecha, caja_id, flujo, movimiento_id, descripcion, es_vinculado)
  VALUES
    (p_rendicion_id, p_concepto_id, m.monto, m.fecha, v_caja, 'egreso_tercero',
     p_movimiento_id, 'Vinculación de egreso ya asentado · ' || COALESCE(left(m.descripcion,80),''), true)
  RETURNING id INTO v_pago_id;

  PERFORM public.partner_rendicion_recompute_estado(p_rendicion_id);
  RETURN v_pago_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.partner_rendicion_egresos_vinculables(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_linkear_pago_existente(uuid,uuid,uuid) TO authenticated;

-- R16 smoke (0 overloads): firmas idénticas → CREATE OR REPLACE in-place. 0 filas.
