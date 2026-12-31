-- 0826_dgg295_f2_guardrail_sobrepago.sql
-- DGG-295 · Fase 2 (rediseño conceptual) — guardrail de sobre-pago del concepto.
--
-- Gap detectado al scopear Fase 2: ni registrar_pago ni linkear_pago_existente topaban el
-- pago/egreso contra lo que falta pagar del concepto. Se podía registrar o vincular un pago
-- por MÁS que el pendiente del concepto → `pagado > monto`, caja del partner en negativo, y el
-- recompute marcaba 'pagada' con un sobre-pago espurio (rompe consistencia contable — mandato de
-- Pablo). `concepto_upsert` ya impedía BAJAR un concepto bajo lo pagado; faltaba el tope simétrico
-- del lado del pago. Ambas RPC conservan su firma (CREATE OR REPLACE → sin overload, GRANT intacto).
-- Epsilon 0.005 (medio centavo) para tolerar redondeo de los atribuidos por línea.

-- ───────────────────────────────────────────────────────────────────────────
-- 1) registrar_pago: el monto a pagar no puede superar el pendiente del concepto.
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_registrar_pago(
  p_rendicion_id uuid, p_concepto_id uuid, p_monto numeric, p_fecha date DEFAULT NULL::date,
  p_flujo text DEFAULT 'egreso_tercero'::text, p_caja_destino_id uuid DEFAULT NULL::uuid,
  p_descripcion_sufijo text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r public.partner_rendiciones%ROWTYPE; v_caja_src uuid; v_fecha date; v_desc text;
  v_mov_id uuid; v_pair uuid; v_pago_id uuid;
  v_concepto_monto numeric; v_pagado_prev numeric; v_pendiente numeric;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO r FROM public.partner_rendiciones WHERE id = p_rendicion_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE='P0002'; END IF;
  IF r.estado NOT IN ('cerrada','pagada_parcial') THEN
    RAISE EXCEPTION 'Solo se registran pagos sobre una rendicion cerrada (actual: %)', r.estado USING ERRCODE='42501';
  END IF;
  IF COALESCE(p_monto,0) <= 0 THEN RAISE EXCEPTION 'monto_invalido' USING ERRCODE='22023'; END IF;
  IF p_concepto_id IS NULL THEN RAISE EXCEPTION 'Un pago debe imputarse a un concepto' USING ERRCODE='22023'; END IF;
  -- Concepto válido + tope de sobre-pago (F2 guardrail).
  SELECT monto INTO v_concepto_monto FROM public.partner_rendicion_conceptos
    WHERE id = p_concepto_id AND rendicion_id = p_rendicion_id;
  IF v_concepto_monto IS NULL THEN
    RAISE EXCEPTION 'El concepto no pertenece a esta rendicion' USING ERRCODE='22023';
  END IF;
  SELECT COALESCE(sum(monto),0) INTO v_pagado_prev FROM public.partner_rendicion_pagos
    WHERE concepto_id = p_concepto_id AND estado = 'activo';
  v_pendiente := v_concepto_monto - v_pagado_prev;
  IF p_monto > v_pendiente + 0.005 THEN
    RAISE EXCEPTION 'El pago (%) supera lo que falta pagar de este concepto (pendiente %). Subí el monto del concepto o registrá un pago menor.',
      round(p_monto,2), round(v_pendiente,2) USING ERRCODE='22023';
  END IF;
  SELECT caja_id INTO v_caja_src FROM public.partners WHERE id = r.partner_id;
  IF v_caja_src IS NULL THEN RAISE EXCEPTION 'El partner no tiene una caja bancaria vinculada' USING ERRCODE='42501'; END IF;
  v_fecha := COALESCE(p_fecha, public.hoy_ar());
  v_desc := 'Liquidación rendición ' || to_char(r.periodo_desde,'DD/MM/YYYY') || '–' || to_char(r.periodo_hasta,'DD/MM/YYYY');
  IF p_descripcion_sufijo IS NOT NULL AND length(trim(p_descripcion_sufijo)) > 0 THEN
    v_desc := v_desc || ' · ' || trim(p_descripcion_sufijo);
  END IF;
  IF COALESCE(p_flujo,'egreso_tercero') = 'transferencia_entre_cuentas' THEN
    IF p_caja_destino_id IS NULL THEN RAISE EXCEPTION 'Transferencia requiere caja de destino' USING ERRCODE='22023'; END IF;
    v_pair := public.fz_crear_transferencia(v_caja_src, p_caja_destino_id, p_monto, v_fecha, v_desc, NULL);
    UPDATE public.movimientos SET rendicion_id = p_rendicion_id WHERE transferencia_pair_id = v_pair;
    SELECT id INTO v_mov_id FROM public.movimientos WHERE transferencia_pair_id = v_pair AND tipo = 'transferencia_out' LIMIT 1;
  ELSE
    v_mov_id := public.fz_crear_movimiento_manual(
      p_caja_id := v_caja_src, p_tipo := 'egreso', p_monto := p_monto, p_fecha := v_fecha,
      p_descripcion := v_desc, p_partner_id_atribucion := NULL);
    UPDATE public.movimientos SET origen = 'liquidacion_partner', rendicion_id = p_rendicion_id WHERE id = v_mov_id;
  END IF;
  INSERT INTO public.partner_rendicion_pagos
    (rendicion_id, concepto_id, monto, fecha, caja_id, flujo, caja_destino_id,
     movimiento_id, transferencia_pair_id, descripcion, es_vinculado)
  VALUES (p_rendicion_id, p_concepto_id, p_monto, v_fecha, v_caja_src,
     COALESCE(p_flujo,'egreso_tercero'), p_caja_destino_id, v_mov_id, v_pair, v_desc, false)
  RETURNING id INTO v_pago_id;
  PERFORM public.partner_rendicion_recompute_estado(p_rendicion_id);
  RETURN v_pago_id;
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 2) linkear_pago_existente: el egreso real a vincular no puede superar el
--    pendiente del concepto (mismo invariante, lado del linkeo).
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_rendicion_linkear_pago_existente(
  p_rendicion_id uuid, p_concepto_id uuid, p_movimiento_id uuid)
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
  v_concepto_monto numeric; v_pagado_prev numeric; v_pendiente numeric;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;

  SELECT * INTO r FROM public.partner_rendiciones WHERE id = p_rendicion_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE='P0002'; END IF;
  IF r.estado NOT IN ('cerrada','pagada_parcial') THEN
    RAISE EXCEPTION 'Solo se vinculan pagos sobre una rendicion cerrada (actual: %)', r.estado USING ERRCODE='42501';
  END IF;

  SELECT monto INTO v_concepto_monto FROM public.partner_rendicion_conceptos
    WHERE id = p_concepto_id AND rendicion_id = p_rendicion_id;
  IF v_concepto_monto IS NULL THEN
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

  -- F2 guardrail: el egreso no puede superar el pendiente del concepto (sobre-imputación).
  SELECT COALESCE(sum(monto),0) INTO v_pagado_prev FROM public.partner_rendicion_pagos
    WHERE concepto_id = p_concepto_id AND estado = 'activo';
  v_pendiente := v_concepto_monto - v_pagado_prev;
  IF m.monto > v_pendiente + 0.005 THEN
    RAISE EXCEPTION 'El egreso (%) supera lo que falta pagar de este concepto (pendiente %). Elegí un concepto con pendiente suficiente o ajustá el monto del concepto.',
      round(m.monto,2), round(v_pendiente,2) USING ERRCODE='22023';
  END IF;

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
