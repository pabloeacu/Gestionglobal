-- ════════════════════════════════════════════════════════════════════════════
-- DGG-295 · Fase 2C — Vincular egresos YA pagados + guardrail anti doble-pago +
--                      hardening capitalizado de la §6 doble auditoría de F2B.
-- ════════════════════════════════════════════════════════════════════════════
-- 100% ADITIVO sobre el devengado (partner_sabana / totales de rendición /
-- partner_atribuciones NO se tocan). Los "pagos" siguen siendo egresos reales con
-- partner_id_atribucion = NULL; esta fase agrega la posibilidad de VINCULAR un
-- egreso que ya se hizo por fuera (el caso real FunPlata: 3 retiros del 30-dic
-- cargados a mano antes de que existiera esta liquidación) en vez de registrar un
-- pago nuevo que DUPLICARÍA la salida de caja.
--
-- Capitaliza la auditoría §6 (3 agentes + e2e):
--   E-GG-381  C#5  seed espeja egresos ya pagados → riesgo de DOBLE-PAGO ~$18,3M.
--                  Fix estructural: RPC de linkeo + guardrail "egresos sin vincular".
--   E-GG-382  A#1  faltan índices FK en partner_rendicion_pagos (R11).
--   E-GG-383  A#2  recompute_estado quedó con EXECUTE a PUBLIC pese a ser interno.
--   E-GG-384  A#17a/C#3  registrar_pago no exige concepto válido de la rendición.
--   E-GG-385  A#17b concepto_upsert deja bajar el monto por debajo de lo ya pagado.
--   E-GG-386  C#2b  revert de transferencia deja los legs sin contexto de rendición.
--   E-GG-387  A#9  el guard no protege el estado 'cancelada' (terminal).
-- (Frontend: E-GG-388 gate de Pagar, carga que traga errores, copy "sin foto".)
-- ════════════════════════════════════════════════════════════════════════════

-- ─── A) R11 — índices FK faltantes en partner_rendicion_pagos (E-GG-382) ────────
CREATE INDEX IF NOT EXISTS idx_prend_pagos_caja
  ON public.partner_rendicion_pagos(caja_id);
CREATE INDEX IF NOT EXISTS idx_prend_pagos_caja_destino
  ON public.partner_rendicion_pagos(caja_destino_id) WHERE caja_destino_id IS NOT NULL;

-- ─── B) Seguridad — recompute_estado es interno: revocar EXECUTE a PUBLIC (E-GG-383) ─
REVOKE ALL ON FUNCTION public.partner_rendicion_recompute_estado(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.partner_rendicion_recompute_estado(uuid) FROM anon;
REVOKE ALL ON FUNCTION public.partner_rendicion_recompute_estado(uuid) FROM authenticated;

-- ─── C) Marca de pago VINCULADO (linkea un egreso ya existente, no crea uno) ────
ALTER TABLE public.partner_rendicion_pagos
  ADD COLUMN IF NOT EXISTS es_vinculado boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.partner_rendicion_pagos.es_vinculado IS
  'true = el pago linkea un egreso real YA existente (no se creó un movimiento nuevo). Revertirlo DESVINCULA, no anula el egreso.';

-- ─── D) Guard: 'cancelada' es terminal e inmutable (E-GG-387) ───────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_bloquear_cierre()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.estado IN ('cerrada','pagada','pagada_parcial','cancelada') THEN
    -- Montos y período son inmutables una vez cerrada (incluye pago y cancelada).
    IF NEW.total_ingresos_brutos      IS DISTINCT FROM OLD.total_ingresos_brutos
       OR NEW.total_ingresos_atribuidos IS DISTINCT FROM OLD.total_ingresos_atribuidos
       OR NEW.total_costos_brutos     IS DISTINCT FROM OLD.total_costos_brutos
       OR NEW.total_costos_atribuidos IS DISTINCT FROM OLD.total_costos_atribuidos
       OR NEW.periodo_desde           IS DISTINCT FROM OLD.periodo_desde
       OR NEW.periodo_hasta           IS DISTINCT FROM OLD.periodo_hasta
       OR NEW.partner_id              IS DISTINCT FROM OLD.partner_id THEN
      RAISE EXCEPTION 'Rendicion % esta %, no se pueden modificar sus montos ni periodo',
        OLD.id, OLD.estado USING ERRCODE = '42501';
    END IF;

    -- Transiciones válidas del ciclo de liquidación (ampliadas, aditivas):
    --   cerrada        → borrador(reabrir) | pagada_parcial | pagada | cancelada
    --   pagada_parcial → borrador(reabrir) | cerrada(revertido) | pagada | cancelada
    --   pagada         → borrador(reabrir) | cerrada(revertido) | pagada_parcial | cancelada
    --   cancelada      → (terminal: ninguna)
    IF NEW.estado IS DISTINCT FROM OLD.estado THEN
      IF NOT (
           (OLD.estado = 'cerrada'        AND NEW.estado IN ('borrador','pagada_parcial','pagada','cancelada'))
        OR (OLD.estado = 'pagada_parcial' AND NEW.estado IN ('borrador','cerrada','pagada','cancelada'))
        OR (OLD.estado = 'pagada'         AND NEW.estado IN ('borrador','cerrada','pagada_parcial','cancelada'))
      ) THEN
        RAISE EXCEPTION 'Transicion invalida % -> %',
          OLD.estado, NEW.estado USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- ─── E) concepto_upsert — no permitir bajar el monto por debajo de lo pagado (E-GG-385) ─
CREATE OR REPLACE FUNCTION public.partner_rendicion_concepto_upsert(
  p_rendicion_id   uuid,
  p_concepto_id    uuid,
  p_tipo           text,
  p_descripcion    text,
  p_monto          numeric,
  p_flujo          text,
  p_caja_destino_id uuid DEFAULT NULL,
  p_orden          int DEFAULT 0
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_estado text;
  v_id uuid;
  v_pagado numeric;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  SELECT estado INTO v_estado FROM public.partner_rendiciones WHERE id = p_rendicion_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE='P0002'; END IF;
  IF v_estado = 'cancelada' THEN RAISE EXCEPTION 'Rendicion cancelada' USING ERRCODE='42501'; END IF;
  IF COALESCE(p_monto,-1) < 0 THEN RAISE EXCEPTION 'monto_invalido' USING ERRCODE='22023'; END IF;
  IF p_flujo = 'transferencia_entre_cuentas' AND p_caja_destino_id IS NULL THEN
    RAISE EXCEPTION 'Una transferencia requiere caja de destino' USING ERRCODE='22023';
  END IF;

  IF p_concepto_id IS NULL THEN
    INSERT INTO public.partner_rendicion_conceptos
      (rendicion_id, tipo, descripcion, monto, flujo, caja_destino_id, orden, es_auto)
    VALUES
      (p_rendicion_id, COALESCE(p_tipo,'otro'), p_descripcion, p_monto,
       COALESCE(p_flujo,'egreso_tercero'), p_caja_destino_id, COALESCE(p_orden,0), false)
    RETURNING id INTO v_id;
  ELSE
    -- No se puede bajar el monto por debajo de lo YA pagado (activo) del concepto.
    SELECT COALESCE(sum(monto),0) INTO v_pagado
      FROM public.partner_rendicion_pagos
      WHERE concepto_id = p_concepto_id AND estado = 'activo';
    IF p_monto < v_pagado - 0.005 THEN
      RAISE EXCEPTION 'El concepto ya tiene % pagado; el monto no puede ser menor', v_pagado
        USING ERRCODE='22023';
    END IF;
    UPDATE public.partner_rendicion_conceptos
       SET tipo = COALESCE(p_tipo, tipo),
           descripcion = p_descripcion,
           monto = p_monto,
           flujo = COALESCE(p_flujo, flujo),
           caja_destino_id = p_caja_destino_id,
           orden = COALESCE(p_orden, orden)
     WHERE id = p_concepto_id AND rendicion_id = p_rendicion_id
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Concepto no encontrado' USING ERRCODE='P0002'; END IF;
  END IF;

  PERFORM public.partner_rendicion_recompute_estado(p_rendicion_id);
  RETURN v_id;
END;
$function$;

-- ─── F) registrar_pago — exigir concepto válido de la rendición (E-GG-384) ──────
CREATE OR REPLACE FUNCTION public.partner_rendicion_registrar_pago(
  p_rendicion_id    uuid,
  p_concepto_id     uuid,
  p_monto           numeric,
  p_fecha           date DEFAULT NULL,
  p_flujo           text DEFAULT 'egreso_tercero',
  p_caja_destino_id uuid DEFAULT NULL,
  p_descripcion_sufijo text DEFAULT NULL
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r           public.partner_rendiciones%ROWTYPE;
  v_caja_src  uuid;
  v_fecha     date;
  v_desc      text;
  v_mov_id    uuid;
  v_pair      uuid;
  v_pago_id   uuid;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;

  SELECT * INTO r FROM public.partner_rendiciones WHERE id = p_rendicion_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE='P0002'; END IF;
  IF r.estado NOT IN ('cerrada','pagada_parcial') THEN
    RAISE EXCEPTION 'Solo se registran pagos sobre una rendicion cerrada (actual: %)', r.estado USING ERRCODE='42501';
  END IF;
  IF COALESCE(p_monto,0) <= 0 THEN RAISE EXCEPTION 'monto_invalido' USING ERRCODE='22023'; END IF;

  -- El pago SIEMPRE se imputa a un concepto que pertenece a esta rendición.
  IF p_concepto_id IS NULL THEN
    RAISE EXCEPTION 'Un pago debe imputarse a un concepto' USING ERRCODE='22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.partner_rendicion_conceptos
                 WHERE id = p_concepto_id AND rendicion_id = p_rendicion_id) THEN
    RAISE EXCEPTION 'El concepto no pertenece a esta rendicion' USING ERRCODE='22023';
  END IF;

  -- La caja ORIGEN siempre es la del partner (invariante, no es parámetro).
  SELECT caja_id INTO v_caja_src FROM public.partners WHERE id = r.partner_id;
  IF v_caja_src IS NULL THEN
    RAISE EXCEPTION 'El partner no tiene una caja bancaria vinculada' USING ERRCODE='42501';
  END IF;

  v_fecha := COALESCE(p_fecha, public.hoy_ar());
  v_desc := 'Liquidación rendición ' || to_char(r.periodo_desde,'DD/MM/YYYY') || '–' || to_char(r.periodo_hasta,'DD/MM/YYYY');
  IF p_descripcion_sufijo IS NOT NULL AND length(trim(p_descripcion_sufijo)) > 0 THEN
    v_desc := v_desc || ' · ' || trim(p_descripcion_sufijo);
  END IF;

  IF COALESCE(p_flujo,'egreso_tercero') = 'transferencia_entre_cuentas' THEN
    IF p_caja_destino_id IS NULL THEN RAISE EXCEPTION 'Transferencia requiere caja de destino' USING ERRCODE='22023'; END IF;
    v_pair := public.fz_crear_transferencia(v_caja_src, p_caja_destino_id, p_monto, v_fecha, v_desc, NULL);
    UPDATE public.movimientos SET rendicion_id = p_rendicion_id WHERE transferencia_pair_id = v_pair;
    SELECT id INTO v_mov_id FROM public.movimientos
      WHERE transferencia_pair_id = v_pair AND tipo = 'transferencia_out' LIMIT 1;
  ELSE
    -- Egreso real desde la caja del partner. partner_id_atribucion = NULL → fuera del devengado.
    v_mov_id := public.fz_crear_movimiento_manual(
      p_caja_id := v_caja_src, p_tipo := 'egreso', p_monto := p_monto, p_fecha := v_fecha,
      p_descripcion := v_desc, p_partner_id_atribucion := NULL);
    UPDATE public.movimientos
       SET origen = 'liquidacion_partner', rendicion_id = p_rendicion_id
     WHERE id = v_mov_id;
  END IF;

  INSERT INTO public.partner_rendicion_pagos
    (rendicion_id, concepto_id, monto, fecha, caja_id, flujo, caja_destino_id,
     movimiento_id, transferencia_pair_id, descripcion, es_vinculado)
  VALUES
    (p_rendicion_id, p_concepto_id, p_monto, v_fecha, v_caja_src,
     COALESCE(p_flujo,'egreso_tercero'), p_caja_destino_id, v_mov_id, v_pair, v_desc, false)
  RETURNING id INTO v_pago_id;

  PERFORM public.partner_rendicion_recompute_estado(p_rendicion_id);
  RETURN v_pago_id;
END;
$function$;

-- ─── G) revertir_pago — un pago VINCULADO sólo se DESVINCULA (no anula el egreso real);
--         propagar rendicion_id a los contra-asientos de transferencia (E-GG-386). ──
CREATE OR REPLACE FUNCTION public.partner_rendicion_revertir_pago(
  p_pago_id uuid,
  p_motivo  text DEFAULT NULL
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pago public.partner_rendicion_pagos%ROWTYPE;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_pago FROM public.partner_rendicion_pagos WHERE id = p_pago_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pago no encontrado' USING ERRCODE='P0002'; END IF;
  IF v_pago.estado <> 'activo' THEN RAISE EXCEPTION 'El pago ya esta revertido' USING ERRCODE='42501'; END IF;

  IF v_pago.es_vinculado THEN
    -- El egreso ya existía y la plata realmente salió: revertir el LINK = desvincular,
    -- jamás anular el movimiento real.
    IF v_pago.movimiento_id IS NOT NULL THEN
      UPDATE public.movimientos SET rendicion_id = NULL, updated_at = now()
       WHERE id = v_pago.movimiento_id;
    END IF;
  ELSIF v_pago.movimiento_id IS NOT NULL THEN
    IF v_pago.flujo = 'transferencia_entre_cuentas' THEN
      PERFORM public.fz_revertir_movimiento(v_pago.movimiento_id, COALESCE(p_motivo,'Reversión de liquidación'));
      -- Los contra-asientos de reversión quedan atribuidos a la rendición, para que el
      -- panel de caja muestre el viaje completo (salida y vuelta) y no un pago "activo".
      UPDATE public.movimientos
         SET rendicion_id = v_pago.rendicion_id
       WHERE origen = 'reversion'
         AND movimiento_revertido_id IN (
             SELECT id FROM public.movimientos
             WHERE id = v_pago.movimiento_id
                OR (v_pago.transferencia_pair_id IS NOT NULL
                    AND transferencia_pair_id = v_pago.transferencia_pair_id)
         );
    ELSE
      PERFORM public.fz_anular_movimiento(v_pago.movimiento_id, COALESCE(p_motivo,'Reversión de liquidación'));
    END IF;
  END IF;

  UPDATE public.partner_rendicion_pagos
     SET estado = 'revertido', motivo_reversion = p_motivo,
         revertido_at = now(), revertido_por = auth.uid()
   WHERE id = p_pago_id;

  PERFORM public.partner_rendicion_recompute_estado(v_pago.rendicion_id);
END;
$function$;

-- ─── H) NUEVA · egresos_vinculables — egresos reales de la caja del partner, del
--         período en adelante, sin vincular, para el guardrail anti doble-pago. ──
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
      AND m.origen <> 'reversion'               -- un contra-asiento no es un pago de liquidación
      AND m.rendicion_id IS NULL
      AND m.partner_id_atribucion IS NULL      -- excluye costos atribuidos (ya en el devengado)
      AND m.fecha >= r.periodo_desde            -- del período en adelante (los pagos pueden ser post-cierre)
  ) x;
  RETURN v_json;
END;
$function$;

-- ─── I) NUEVA · linkear_pago_existente — vincular un egreso YA hecho a un concepto,
--         SIN crear un movimiento nuevo (evita el doble-pago; E-GG-381). ──────────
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
  IF m.origen = 'reversion' THEN RAISE EXCEPTION 'Un contra-asiento de reversion no es un pago de liquidacion' USING ERRCODE='22023'; END IF;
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

-- ─── J) GRANTs de las RPCs nuevas (gate is_staff al inicio de cada una) ─────────
GRANT EXECUTE ON FUNCTION public.partner_rendicion_egresos_vinculables(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_linkear_pago_existente(uuid,uuid,uuid) TO authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- R16 (smoke de cierre) — 0 overloads ambiguos tras la migración:
--   SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
--   WHERE n.nspname='public' GROUP BY p.proname HAVING count(*) > 1;   -- → 0 filas
--
-- R18 (smoke e2e de registrar_pago / linkear_pago_existente) — se ejercitó en vivo
-- con bloques DO $$ … RAISE EXCEPTION (rollback forzado) impersonando al gerente por
-- JWT, verificando: egreso creado/vinculado, saldo de caja, estado recomputado,
-- devengado intacto (partner_id_atribucion = NULL, 0 atribuciones). Ver ERRORES.md
-- E-GG-381..388 y el reporte §6 de DGG-295 F2C.
-- ════════════════════════════════════════════════════════════════════════════
