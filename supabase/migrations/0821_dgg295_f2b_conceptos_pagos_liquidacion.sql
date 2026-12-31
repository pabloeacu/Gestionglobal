-- 0821_dgg295_f2b_conceptos_pagos_liquidacion.sql
-- DGG-295 · Fase 2B — Liquidación operativa de la rendición del partner:
-- conceptos editables + pagos reales + máquina de estados (pagada_parcial).
--
-- 100% ADITIVO sobre el devengado. Los pagos de liquidación son egresos/transferencias
-- REALES que salen de la caja del partner con partner_id_atribucion = NULL, por lo que
-- partner_crear_rendicion (que filtra costos por partner_id_atribucion) NUNCA los cuenta.
-- Se linkean a la rendición por movimientos.rendicion_id (que el devengado no lee).

-- ───────────────────────────────────────────────────────────────────────────
-- 1) Estado: agregar 'pagada_parcial' (aditivo).
-- ───────────────────────────────────────────────────────────────────────────
ALTER TABLE public.partner_rendiciones DROP CONSTRAINT IF EXISTS partner_rendiciones_estado_check;
ALTER TABLE public.partner_rendiciones ADD CONSTRAINT partner_rendiciones_estado_check
  CHECK (estado = ANY (ARRAY['borrador','cerrada','pagada_parcial','pagada','cancelada']));

-- ───────────────────────────────────────────────────────────────────────────
-- 2) Guard de cierre: AMPLIAR transiciones (aditivo) manteniendo montos/periodo
--    inmutables en todo estado "congelado". Trigger function → sin overload (R16 n/a).
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_bloquear_cierre()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.estado IN ('cerrada','pagada','pagada_parcial') THEN
    -- Montos y período son inmutables una vez cerrada (incluye estados de pago).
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

-- ───────────────────────────────────────────────────────────────────────────
-- 3) Tabla de conceptos (qué se liquida). Auto-sugeridos y editables.
-- ───────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.partner_rendicion_conceptos (
  id             uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  rendicion_id   uuid NOT NULL REFERENCES public.partner_rendiciones(id) ON DELETE CASCADE,
  tipo           text NOT NULL DEFAULT 'otro'
                   CHECK (tipo = ANY (ARRAY['utilidad_partner','utilidad_gg','reintegro_gg','otro'])),
  descripcion    text NOT NULL,
  monto          numeric NOT NULL DEFAULT 0 CHECK (monto >= 0),
  flujo          text NOT NULL DEFAULT 'egreso_tercero'
                   CHECK (flujo = ANY (ARRAY['egreso_tercero','transferencia_entre_cuentas'])),
  caja_destino_id uuid REFERENCES public.cajas(id) ON DELETE SET NULL,
  orden          int NOT NULL DEFAULT 0,
  es_auto        boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid DEFAULT auth.uid()
);
ALTER TABLE public.partner_rendicion_conceptos ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.partner_rendicion_conceptos TO authenticated;
CREATE POLICY prend_conceptos_staff_all ON public.partner_rendicion_conceptos
  FOR ALL TO authenticated USING (private.is_staff()) WITH CHECK (private.is_staff());
CREATE INDEX IF NOT EXISTS idx_prend_conceptos_rendicion ON public.partner_rendicion_conceptos(rendicion_id);
CREATE INDEX IF NOT EXISTS idx_prend_conceptos_caja_destino ON public.partner_rendicion_conceptos(caja_destino_id) WHERE caja_destino_id IS NOT NULL;
CREATE TRIGGER trg_prend_conceptos_touch BEFORE UPDATE ON public.partner_rendicion_conceptos
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
CREATE TRIGGER trg_audit_prend_conceptos AFTER INSERT OR UPDATE OR DELETE ON public.partner_rendicion_conceptos
  FOR EACH ROW EXECUTE FUNCTION public._audit_log_trg();

-- ───────────────────────────────────────────────────────────────────────────
-- 4) Tabla de pagos (eventos reales de desembolso). Cada pago = 1 movimiento real.
-- ───────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.partner_rendicion_pagos (
  id             uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  rendicion_id   uuid NOT NULL REFERENCES public.partner_rendiciones(id) ON DELETE CASCADE,
  concepto_id    uuid REFERENCES public.partner_rendicion_conceptos(id) ON DELETE SET NULL,
  monto          numeric NOT NULL CHECK (monto > 0),
  fecha          date NOT NULL DEFAULT public.hoy_ar(),
  caja_id        uuid NOT NULL REFERENCES public.cajas(id),   -- caja ORIGEN (la del partner)
  flujo          text NOT NULL DEFAULT 'egreso_tercero'
                   CHECK (flujo = ANY (ARRAY['egreso_tercero','transferencia_entre_cuentas'])),
  caja_destino_id uuid REFERENCES public.cajas(id) ON DELETE SET NULL,
  movimiento_id  uuid REFERENCES public.movimientos(id) ON DELETE SET NULL,
  transferencia_pair_id uuid,
  descripcion    text,
  estado         text NOT NULL DEFAULT 'activo' CHECK (estado = ANY (ARRAY['activo','revertido'])),
  motivo_reversion text,
  revertido_at   timestamptz,
  revertido_por  uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid DEFAULT auth.uid()
);
ALTER TABLE public.partner_rendicion_pagos ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.partner_rendicion_pagos TO authenticated;
CREATE POLICY prend_pagos_staff_all ON public.partner_rendicion_pagos
  FOR ALL TO authenticated USING (private.is_staff()) WITH CHECK (private.is_staff());
CREATE INDEX IF NOT EXISTS idx_prend_pagos_rendicion ON public.partner_rendicion_pagos(rendicion_id);
CREATE INDEX IF NOT EXISTS idx_prend_pagos_concepto ON public.partner_rendicion_pagos(concepto_id) WHERE concepto_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_prend_pagos_movimiento ON public.partner_rendicion_pagos(movimiento_id) WHERE movimiento_id IS NOT NULL;
CREATE TRIGGER trg_audit_prend_pagos AFTER INSERT OR UPDATE OR DELETE ON public.partner_rendicion_pagos
  FOR EACH ROW EXECUTE FUNCTION public._audit_log_trg();

-- ───────────────────────────────────────────────────────────────────────────
-- 5) Helper interno: recalcula el estado según pagos activos vs total de conceptos.
--    No se otorga a authenticated; sólo lo llaman las RPCs (dueño del schema).
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_recompute_estado(p_rendicion_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_estado text;
  v_total_conceptos numeric;
  v_total_pagado numeric;
  v_nuevo text;
BEGIN
  SELECT estado INTO v_estado FROM public.partner_rendiciones WHERE id = p_rendicion_id FOR UPDATE;
  -- Sólo recalcula dentro del ciclo cerrada↔pago. En borrador/cancelada no toca nada.
  IF v_estado NOT IN ('cerrada','pagada_parcial','pagada') THEN
    RETURN v_estado;
  END IF;

  SELECT COALESCE(sum(monto),0) INTO v_total_conceptos
    FROM public.partner_rendicion_conceptos WHERE rendicion_id = p_rendicion_id;
  SELECT COALESCE(sum(monto),0) INTO v_total_pagado
    FROM public.partner_rendicion_pagos WHERE rendicion_id = p_rendicion_id AND estado = 'activo';

  IF v_total_conceptos > 0 AND v_total_pagado >= (v_total_conceptos - 0.005) THEN
    v_nuevo := 'pagada';
  ELSIF v_total_pagado > 0 THEN
    v_nuevo := 'pagada_parcial';
  ELSE
    v_nuevo := 'cerrada';
  END IF;

  IF v_nuevo IS DISTINCT FROM v_estado THEN
    UPDATE public.partner_rendiciones
       SET estado = v_nuevo, updated_at = now()
     WHERE id = p_rendicion_id;
  END IF;
  RETURN v_nuevo;
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 6) Seed de conceptos sugeridos (editables). Idempotente: no pisa si ya hay.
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
  v_util_gg   numeric;
  v_reintegro numeric;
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

  -- Utilidad GG = (ing_brutos − ing_atrib) − (cost_brutos − cost_atrib)
  v_util_gg   := (r.total_ingresos_brutos - r.total_ingresos_atribuidos)
               - (r.total_costos_brutos  - r.total_costos_atribuidos);
  -- Reintegro de gastos a GG (sugerido) = cost_brutos − cost_atrib
  v_reintegro := r.total_costos_brutos - r.total_costos_atribuidos;

  INSERT INTO public.partner_rendicion_conceptos
    (rendicion_id, tipo, descripcion, monto, flujo, caja_destino_id, orden, es_auto)
  VALUES
    (p_rendicion_id, 'utilidad_partner',
     'Retiro de utilidad · ' || COALESCE(v_partner.nombre_legal,'Partner'),
     GREATEST(r.neto, 0), 'egreso_tercero', NULL, 1, true),
    (p_rendicion_id, 'utilidad_gg',
     'Retiro de utilidad · Gestión Global',
     GREATEST(v_util_gg, 0), 'egreso_tercero', NULL, 2, true),
    (p_rendicion_id, 'reintegro_gg',
     'Reintegro de gastos a Gestión Global',
     GREATEST(v_reintegro, 0), 'transferencia_entre_cuentas', v_gg_caja, 3, true);

  RETURN 3;
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 7) Upsert de un concepto (insert si p_concepto_id NULL).
-- ───────────────────────────────────────────────────────────────────────────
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

-- ───────────────────────────────────────────────────────────────────────────
-- 8) Borrar un concepto (bloquea si tiene pagos activos).
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_concepto_delete(p_concepto_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rend uuid;
  v_pagos int;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  SELECT rendicion_id INTO v_rend FROM public.partner_rendicion_conceptos WHERE id = p_concepto_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Concepto no encontrado' USING ERRCODE='P0002'; END IF;
  SELECT count(*) INTO v_pagos FROM public.partner_rendicion_pagos
    WHERE concepto_id = p_concepto_id AND estado = 'activo';
  IF v_pagos > 0 THEN
    RAISE EXCEPTION 'El concepto tiene pagos asentados; revertilos antes de borrarlo' USING ERRCODE='42501';
  END IF;
  DELETE FROM public.partner_rendicion_conceptos WHERE id = p_concepto_id;
  PERFORM public.partner_rendicion_recompute_estado(v_rend);
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 9) Registrar un pago = crear el movimiento real + asentar el pago + recomputar.
--    R18: cambia el INSERT de movimientos → smoke e2e obligatorio al cierre.
-- ───────────────────────────────────────────────────────────────────────────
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
     movimiento_id, transferencia_pair_id, descripcion)
  VALUES
    (p_rendicion_id, p_concepto_id, p_monto, v_fecha, v_caja_src,
     COALESCE(p_flujo,'egreso_tercero'), p_caja_destino_id, v_mov_id, v_pair, v_desc)
  RETURNING id INTO v_pago_id;

  PERFORM public.partner_rendicion_recompute_estado(p_rendicion_id);
  RETURN v_pago_id;
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 10) Revertir un pago = anular/revertir el movimiento + marcar el pago + recomputar.
-- ───────────────────────────────────────────────────────────────────────────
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

  IF v_pago.movimiento_id IS NOT NULL THEN
    IF v_pago.flujo = 'transferencia_entre_cuentas' THEN
      PERFORM public.fz_revertir_movimiento(v_pago.movimiento_id, COALESCE(p_motivo,'Reversión de liquidación'));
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

-- ───────────────────────────────────────────────────────────────────────────
-- 11) Reabrir la liquidación (volver a borrador). BLOQUEA si hay pagos activos.
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_reabrir(p_rendicion_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_estado text;
  v_pagos int;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  SELECT estado INTO v_estado FROM public.partner_rendiciones WHERE id = p_rendicion_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE='P0002'; END IF;
  IF v_estado NOT IN ('cerrada','pagada_parcial','pagada') THEN
    RAISE EXCEPTION 'Solo se reabre una rendicion cerrada o en liquidacion (actual: %)', v_estado USING ERRCODE='42501';
  END IF;

  SELECT count(*) INTO v_pagos FROM public.partner_rendicion_pagos
    WHERE rendicion_id = p_rendicion_id AND estado = 'activo';
  IF v_pagos > 0 THEN
    -- Código distinto para que el front ofrezca el modal de reversión.
    RAISE EXCEPTION 'Hay % pago(s) asentado(s); revertilos antes de reabrir', v_pagos USING ERRCODE='P0001';
  END IF;

  UPDATE public.partner_rendiciones
     SET estado = 'borrador',
         cerrada_at = NULL, cerrada_por = NULL,
         saldo_caja_snapshot = NULL, saldo_caja_snapshot_at = NULL, saldo_caja_snapshot_caja_id = NULL,
         updated_at = now()
   WHERE id = p_rendicion_id;
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 12) Lectura consolidada de la liquidación (conceptos + pagos + totales).
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_liquidacion_get(p_rendicion_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_json jsonb;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;

  SELECT jsonb_build_object(
    'conceptos', COALESCE((
      SELECT jsonb_agg(to_jsonb(c) ORDER BY c.orden, c.created_at)
      FROM public.partner_rendicion_conceptos c WHERE c.rendicion_id = p_rendicion_id
    ), '[]'::jsonb),
    'pagos', COALESCE((
      SELECT jsonb_agg(to_jsonb(pg) ORDER BY pg.fecha DESC, pg.created_at DESC)
      FROM public.partner_rendicion_pagos pg WHERE pg.rendicion_id = p_rendicion_id
    ), '[]'::jsonb),
    'total_conceptos', COALESCE((SELECT sum(monto) FROM public.partner_rendicion_conceptos WHERE rendicion_id = p_rendicion_id), 0),
    'total_pagado', COALESCE((SELECT sum(monto) FROM public.partner_rendicion_pagos WHERE rendicion_id = p_rendicion_id AND estado='activo'), 0)
  ) INTO v_json;
  RETURN v_json;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.partner_rendicion_conceptos_seed(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_concepto_upsert(uuid,uuid,text,text,numeric,text,uuid,int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_concepto_delete(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_registrar_pago(uuid,uuid,numeric,date,text,uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_revertir_pago(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_reabrir(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_liquidacion_get(uuid) TO authenticated;
-- recompute_estado: interno, SIN grant a authenticated.
