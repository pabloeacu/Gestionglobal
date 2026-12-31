-- 0824_dgg295_reembolso_caja_cero_cierre_check.sql
-- DGG-295 · Fase 1 del rediseño conceptual de la liquidación (pensado con Pablo + 3
-- agentes especialistas: contable / alianzas-JV / data-model).
--
-- QUÉ ARREGLA (100% ADITIVO — no toca el devengado ni partner_sabana ni los totales):
--   1) La SEMILLA de conceptos calculaba el reembolso a GG como (cost_brutos − cost_atrib),
--      que asume que el partner financió su 50% de los costos. FALSO en esta alianza:
--      FundPlata sólo aporta la habilitación del certificado y GG costea TODO. Toda la
--      facturación entra a la caja del partner y, al cerrar, esa caja debe quedar en $0
--      distribuyendo: utilidad 50/50 + DEVOLUCIÓN a GG de los costos que GG financió.
--      Reembolso correcto = saldo_caja_snapshot − util_partner − util_gg  (deja la caja en $0).
--   2) Agrega partner_rendicion_cierre_check(): invariante verificable "¿la caja proyecta $0?"
--      (decisión de Pablo: CHECK informativo, NO candado que bloquee el cierre).
--   3) Rótulos claros: distingue DEVOLUCIÓN DE CAPITAL (reembolso, no es ganancia) de
--      UTILIDAD (ganancia 50/50) — resuelve "las utilidades de FunPlata no están claras".
--   4) Corrige la rendición real 861fd55c (FundPlata jul–dic 2026): backfillea el snapshot
--      (la caja se vinculó después del cierre → quedó NULL) y lleva el reembolso de
--      $5.000.000 (era un "pago a cuenta") a su valor real $9.513.688,46 → la rendición
--      pasa sola de 'pagada' (mal etiquetada) a 'pagada_parcial', pendiente $4.513.688,46
--      (= exactamente el saldo congelado en la caja).
--
-- PÉRDIDAS (decisión de Pablo "debería compartir todo"): hoy no existe ningún período
-- negativo; la alianza siempre fue positiva. La semilla queda defensiva (utilidades
-- floored a 0, el reembolso se lleva todo el remanente de caja hacia GG). El flujo de
-- "aporte del partner por su 50% de la pérdida" queda documentado como extensión aditiva
-- futura (DECISIONES/ERRORES) a construir recién si un período cierra en negativo.
--
-- R16: partner_rendicion_conceptos_seed se reemplaza con MISMA firma (uuid) → sin overload.
--      cierre_check es función NUEVA → sin overload. Smoke de cierre: 0 filas con count(*)>1.
-- R18: la semilla cambia su INSERT (en conceptos, no en movimientos) → smoke e2e al cierre.

-- ───────────────────────────────────────────────────────────────────────────
-- 1) SEMILLA CORREGIDA: reembolso que deja la caja en $0 + rótulos claros.
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_conceptos_seed(p_rendicion_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r           public.partner_rendiciones%ROWTYPE;
  v_partner   public.partners%ROWTYPE;
  v_gg_caja   uuid;
  v_util_part numeric;
  v_util_gg   numeric;
  v_reembolso numeric;
  v_count     int;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO r FROM public.partner_rendiciones WHERE id = p_rendicion_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE='P0002'; END IF;
  IF r.estado = 'cancelada' THEN RAISE EXCEPTION 'Rendicion cancelada' USING ERRCODE='42501'; END IF;

  SELECT count(*) INTO v_count FROM public.partner_rendicion_conceptos WHERE rendicion_id = p_rendicion_id;
  IF v_count > 0 THEN RETURN 0; END IF;  -- ya sembrada; no duplicar

  SELECT * INTO v_partner FROM public.partners WHERE id = r.partner_id;
  SELECT id INTO v_gg_caja FROM public.cajas WHERE es_default = true AND activo LIMIT 1;

  -- Utilidad 50/50 (ganancia): partner = neto; GG = complemento (brutos − atribuidos).
  v_util_part := GREATEST(r.neto, 0);
  v_util_gg   := GREATEST((r.total_ingresos_brutos - r.total_ingresos_atribuidos)
                        - (r.total_costos_brutos  - r.total_costos_atribuidos), 0);

  -- Reembolso de costos financiados por GG (NO es ganancia):
  --   Preferido = el monto que DEJA LA CAJA EN $0 al cierre = snapshot − utilidades.
  --   Es lo correcto en esta JV (toda la plata está en la caja del partner; lo que
  --   no es utilidad de nadie es plata de GG que hay que devolverle).
  --   Fallback (partner sin caja vinculada al cierre → sin snapshot): estimador previo
  --   (cost_brutos − cost_atrib), para no regresionar a partners sin caja.
  IF r.saldo_caja_snapshot IS NOT NULL THEN
    v_reembolso := GREATEST(r.saldo_caja_snapshot - v_util_part - v_util_gg, 0);
  ELSE
    v_reembolso := GREATEST(r.total_costos_brutos - r.total_costos_atribuidos, 0);
  END IF;

  INSERT INTO public.partner_rendicion_conceptos
    (rendicion_id, tipo, descripcion, monto, flujo, caja_destino_id, orden, es_auto)
  VALUES
    (p_rendicion_id, 'utilidad_partner',
     'Utilidad 50% · ' || COALESCE(v_partner.nombre_legal,'Partner') || ' (ganancia)',
     v_util_part, 'egreso_tercero', NULL, 1, true),
    (p_rendicion_id, 'utilidad_gg',
     'Utilidad 50% · Gestión Global (ganancia)',
     v_util_gg, 'egreso_tercero', NULL, 2, true),
    (p_rendicion_id, 'reintegro_gg',
     'Devolución de costos financiados por GG (reembolso — no es ganancia)',
     v_reembolso, 'transferencia_entre_cuentas', v_gg_caja, 3, true);

  RETURN 3;
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 2) CIERRE_CHECK: invariante "la caja debería proyectar $0" (CHECK, no candado).
--    Read-only, staff-only. Convierte en código el invariante del dueño sin bloquear.
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_cierre_check(p_rendicion_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r             public.partner_rendiciones%ROWTYPE;
  v_caja        uuid;
  v_caja_viva   numeric;
  v_conceptos   numeric;
  v_pagado      numeric;
  v_pendiente   numeric;
  v_pendiente_gg numeric;
  v_proyectada  numeric;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO r FROM public.partner_rendiciones WHERE id = p_rendicion_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE='P0002'; END IF;

  SELECT caja_id INTO v_caja FROM public.partners WHERE id = r.partner_id;
  IF v_caja IS NOT NULL THEN
    SELECT saldo INTO v_caja_viva FROM public.cajas_con_saldo WHERE caja_id = v_caja;
  END IF;

  SELECT COALESCE(sum(monto),0) INTO v_conceptos
    FROM public.partner_rendicion_conceptos WHERE rendicion_id = p_rendicion_id;
  SELECT COALESCE(sum(monto),0) INTO v_pagado
    FROM public.partner_rendicion_pagos WHERE rendicion_id = p_rendicion_id AND estado = 'activo';
  v_pendiente := GREATEST(v_conceptos - v_pagado, 0);

  -- Pendiente destinado a GG (reembolso + utilidad GG), neto de lo ya pagado a esos conceptos.
  SELECT COALESCE(sum(GREATEST(c.monto - COALESCE(pg.pagado,0),0)),0) INTO v_pendiente_gg
  FROM public.partner_rendicion_conceptos c
  LEFT JOIN (
    SELECT concepto_id, sum(monto) AS pagado
    FROM public.partner_rendicion_pagos
    WHERE rendicion_id = p_rendicion_id AND estado = 'activo' AND concepto_id IS NOT NULL
    GROUP BY concepto_id
  ) pg ON pg.concepto_id = c.id
  WHERE c.rendicion_id = p_rendicion_id AND c.tipo IN ('utilidad_gg','reintegro_gg');

  -- Caja proyectada tras pagar lo pendiente (cada pago/transferencia drena la caja del partner).
  v_proyectada := CASE WHEN v_caja_viva IS NULL THEN NULL ELSE v_caja_viva - v_pendiente END;

  RETURN jsonb_build_object(
    'sin_caja',             v_caja IS NULL,
    'caja_snapshot',        r.saldo_caja_snapshot,
    'caja_viva',            v_caja_viva,
    'conceptos_total',      v_conceptos,
    'pagado_total',         v_pagado,
    'pendiente',            v_pendiente,
    'pendiente_gg',         v_pendiente_gg,
    'caja_proyectada_post', v_proyectada,
    'ok_cierre',            CASE WHEN v_proyectada IS NULL THEN NULL ELSE (abs(v_proyectada) <= 1.0) END
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.partner_rendicion_cierre_check(uuid) TO authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 3) CORRECCIÓN de la rendición real 861fd55c (FundPlata, jul–dic 2026).
--    Guardada por id → en cualquier entorno donde no exista, no hace nada (idempotente).
-- ───────────────────────────────────────────────────────────────────────────
DO $fix$
DECLARE
  k_rend uuid := '861fd55c-176e-4a88-b214-480461a91944';
  k_caja uuid := '7367abe8-d0dc-446e-ae53-155d3bcc6c99';  -- caja bancaria FundPlata
  v_nombre text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.partner_rendiciones WHERE id = k_rend) THEN
    RETURN;  -- entorno sin esta rendición (ej. fresh/CI): nada que corregir.
  END IF;

  -- (a) Backfill del snapshot: saldo al cierre = $22.568.000 (ingresos $23.568.000 −
  --     $1.000.000 de costos de publicidad pagados directo desde la caja, antes del cierre).
  UPDATE public.partner_rendiciones
     SET saldo_caja_snapshot        = 22568000.00,
         saldo_caja_snapshot_at     = COALESCE(cerrada_at, now()),
         saldo_caja_snapshot_caja_id = k_caja
   WHERE id = k_rend
     AND saldo_caja_snapshot IS NULL;

  -- (b) Reembolso real $9.513.688,46 (era $5.000.000 "a cuenta"). Deja la caja en $0 cuando
  --     se pague el pendiente de $4.513.688,46. Los 15 centavos de redondeo de la utilidad de
  --     GG ($6.527.155,92 real vs ,77 cargado) quedan absorbidos acá, de modo que las dos
  --     líneas de utilidad quedan limpias (pagadas 100%) y el reembolso = exactamente lo que
  --     falta en la caja. GG recibe el mismo total ($16.040.844,23) en cualquiera de los marcos.
  UPDATE public.partner_rendicion_conceptos
     SET monto = 9513688.46,
         descripcion = 'Devolución de costos financiados por GG (reembolso — no es ganancia)'
   WHERE rendicion_id = k_rend AND tipo = 'reintegro_gg';

  -- (c) Rótulos claros en las utilidades.
  SELECT nombre_legal INTO v_nombre FROM public.partners
    WHERE id = (SELECT partner_id FROM public.partner_rendiciones WHERE id = k_rend);
  UPDATE public.partner_rendicion_conceptos
     SET descripcion = 'Utilidad 50% · ' || COALESCE(v_nombre,'Partner') || ' (ganancia)'
   WHERE rendicion_id = k_rend AND tipo = 'utilidad_partner';
  UPDATE public.partner_rendicion_conceptos
     SET descripcion = 'Utilidad 50% · Gestión Global (ganancia)'
   WHERE rendicion_id = k_rend AND tipo = 'utilidad_gg';

  -- (d) Recalcular estado: con conceptos = $22.568.000 y pagado = $18.054.311,54 → pagada_parcial.
  PERFORM public.partner_rendicion_recompute_estado(k_rend);
END
$fix$;
