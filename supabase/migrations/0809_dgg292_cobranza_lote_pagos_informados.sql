-- ============================================================================
-- 0809_dgg292_cobranza_lote_pagos_informados.sql
-- DGG-292 · reporte JL (doc DDJJ, necesidad #1): un cliente pidió un comprobante
-- por consorcio pero transfirió el TOTAL de una sola vez (caso MIRIAM E. ALONSO:
-- $101.500 = 7 × $14.500). Al conciliar el pago informado, la gerencia sólo podía
-- imputar UN comprobante por operación. JL necesita imputar la MISMA cobranza a
-- VARIOS comprobantes (un pago/transferencia → grupo de comprobantes).
--
-- El modelo de datos YA lo soporta: `movimiento_imputaciones` es N:M (1 movimiento
-- → N comprobantes) y el saldo se deriva por trigger. Falta una RPC que inserte
-- 1 movimiento + N imputaciones atómicamente. Se crea `pago_conciliar_lote`
-- (NUEVA, no overload de `pago_conciliar` single → R16 OK). El flujo single queda
-- intacto (5+ callers). R5: multi-tabla, SECURITY DEFINER + search_path. Staff-only
-- (is_staff) → R12 n/a (no recibe p_administracion_id). R18: smoke e2e al cierre.
--
-- Invariante: movimiento.monto == Σ(imputaciones) (lote totalmente imputado, sin
-- crédito flotante). Cada imputación ≤ saldo de su comprobante. El movimiento lleva
-- comprobante_id = NULL (son varios); el extracto/analítica leen de
-- movimiento_imputaciones, así que se refleja correcto (fan-out §6a verificado).
--
-- Reversa (§6 coherencia): se ajusta `desimputar_cobranza` para que, al quitar la
-- ÚLTIMA imputación de un movimiento-lote (comprobante_id NULL), borre el
-- movimiento huérfano — antes la condición `IS NOT DISTINCT FROM` daba false con
-- NULL y dejaba un movimiento sin imputaciones (saldo fantasma en caja). La reversa
-- TOTAL del lote de una sola vez se hace con fz_revertir_movimiento (contra-asiento).
-- ============================================================================

-- ─────────────────────────── 1. RPC de conciliación en lote ───────────────────────────
CREATE OR REPLACE FUNCTION public.pago_conciliar_lote(
  p_pago_id uuid,
  p_caja_id uuid,
  p_categoria_id uuid,
  p_items jsonb,                              -- [{"comprobante_id":uuid,"monto":numeric}, ...]
  p_fecha date DEFAULT NULL,
  p_partner_id_atribucion uuid DEFAULT NULL,
  p_referencia text DEFAULT NULL
) RETURNS uuid                                 -- movimiento_id
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pago  public.pagos_reportados%ROWTYPE;
  v_comp  public.comprobantes%ROWTYPE;
  v_item  record;
  v_mov   uuid;
  v_total numeric := 0;
  v_n     int := 0;
  v_ref   text;
  v_fecha date;
  v_desc  text;
  v_cli_user uuid;
BEGIN
  IF private.is_staff() IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo gerencia puede conciliar' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pago FROM public.pagos_reportados WHERE id = p_pago_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pago informado % no existe', p_pago_id; END IF;
  IF v_pago.estado <> 'reportado' THEN RAISE EXCEPTION 'El pago ya fue %', v_pago.estado; END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Elegí al menos un comprobante a imputar';
  END IF;

  -- Dedup defensivo (RPC pública, aunque is_staff): un comprobante repetido en el lote
  -- sobre-imputaría. El trigger trg_imp_validar_sum_total igual lo frena, pero con error
  -- críptico; acá damos un mensaje claro. El front nunca lo produce (loteSel es por id).
  IF (SELECT count(*) FROM jsonb_array_elements(p_items) e)
     <> (SELECT count(DISTINCT (e->>'comprobante_id')) FROM jsonb_array_elements(p_items) e) THEN
    RAISE EXCEPTION 'No repitas un comprobante en el lote (hay comprobantes duplicados)';
  END IF;

  IF p_partner_id_atribucion IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.partners WHERE id = p_partner_id_atribucion AND activo = true
  ) THEN
    RAISE EXCEPTION 'Partner de atribución inválido o inactivo';
  END IF;

  -- Validar cada ítem: comprobante del MISMO cliente, no anulado, monto>0 y ≤ saldo.
  FOR v_item IN
    SELECT (e->>'comprobante_id')::uuid AS cid, round((e->>'monto')::numeric, 2) AS m
    FROM jsonb_array_elements(p_items) e
  LOOP
    IF v_item.cid IS NULL THEN RAISE EXCEPTION 'Comprobante inválido en el lote'; END IF;
    IF v_item.m IS NULL OR v_item.m <= 0 THEN
      RAISE EXCEPTION 'Monto inválido para el comprobante %', v_item.cid;
    END IF;
    SELECT * INTO v_comp FROM public.comprobantes WHERE id = v_item.cid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Comprobante % no encontrado', v_item.cid; END IF;
    IF v_comp.estado = 'anulado' THEN
      RAISE EXCEPTION 'No se puede cobrar un comprobante anulado (%)', v_item.cid;
    END IF;
    IF v_comp.administracion_id IS DISTINCT FROM v_pago.administracion_id THEN
      RAISE EXCEPTION 'Un comprobante del lote es de otra administración; no se puede imputar acá';
    END IF;
    IF v_item.m > v_comp.saldo_pendiente + 0.001 THEN
      RAISE EXCEPTION 'El monto (%) supera el saldo pendiente (%) del comprobante %',
        v_item.m, v_comp.saldo_pendiente, v_item.cid;
    END IF;
    v_total := v_total + v_item.m;
    v_n := v_n + 1;
  END LOOP;

  IF v_total <= 0 THEN RAISE EXCEPTION 'El lote no tiene montos a imputar'; END IF;

  v_ref   := coalesce(nullif(btrim(p_referencia), ''), v_pago.referencia);
  v_fecha := coalesce(p_fecha, v_pago.fecha_pago);
  v_desc  := 'Pago informado por el cliente · ' || v_n || ' comprobantes'
             || coalesce(' · ' || v_ref, '');

  -- 1 movimiento por el TOTAL del lote. comprobante_id/consorcio_id = NULL (son varios);
  -- el extracto y la analítica leen de movimiento_imputaciones.
  INSERT INTO public.movimientos (
    caja_id, fecha, tipo, monto, categoria_id, descripcion, referencia,
    administracion_id, consorcio_id, comprobante_id,
    estado, origen, created_by, partner_id_atribucion
  ) VALUES (
    p_caja_id, v_fecha, 'ingreso', v_total, p_categoria_id, v_desc,
    nullif(btrim(v_ref), ''),
    v_pago.administracion_id, NULL, NULL,
    'identificado', 'facturacion', auth.uid(), p_partner_id_atribucion
  ) RETURNING id INTO v_mov;

  -- N imputaciones (una por comprobante). Cada INSERT dispara el recompute del saldo
  -- del comprobante y las validaciones (Σimputado ≤ monto del movimiento; Σ por
  -- comprobante ≤ total − NC). Como monto == Σítems, nunca se viola.
  INSERT INTO public.movimiento_imputaciones (movimiento_id, comprobante_id, monto_imputado)
  SELECT v_mov, (e->>'comprobante_id')::uuid, round((e->>'monto')::numeric, 2)
  FROM jsonb_array_elements(p_items) e;

  UPDATE public.pagos_reportados
     SET estado='conciliado', comprobante_id=NULL, movimiento_id=v_mov,
         revisado_por=auth.uid(), revisado_at=now(), updated_at=now()
   WHERE id = p_pago_id;

  -- Aviso al cliente (igual que pago_conciliar single).
  SELECT id INTO v_cli_user FROM public.profiles
   WHERE administracion_id = v_pago.administracion_id AND role='administrador' AND activo=true
   LIMIT 1;
  IF v_cli_user IS NOT NULL THEN
    INSERT INTO public.notificaciones_internas (user_id, tipo, titulo, cuerpo, url, payload)
    VALUES (v_cli_user, 'pago_conciliado', 'Confirmamos tu pago',
            'Registramos tu pago de $' || trim(to_char(v_total,'FM999G999G990D00')) || '. ¡Gracias!',
            '/portal/cuenta-corriente',
            jsonb_build_object('pago_id', p_pago_id, 'movimiento_id', v_mov, 'comprobantes', v_n));
  END IF;

  RETURN v_mov;
END $function$;

-- R3/E-GG-119 · convención de RPC de dinero: revocar anon/PUBLIC (los DEFAULT PRIVILEGES
-- de Supabase dejan EXECUTE a anon). No es explotable (gate is_staff al inicio), pero
-- mantiene la paridad con pago_conciliar single.
REVOKE EXECUTE ON FUNCTION public.pago_conciliar_lote(uuid,uuid,uuid,jsonb,date,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pago_conciliar_lote(uuid,uuid,uuid,jsonb,date,uuid,text) TO authenticated;

COMMENT ON FUNCTION public.pago_conciliar_lote(uuid,uuid,uuid,jsonb,date,uuid,text) IS
  'DGG-292 · concilia un pago informado contra VARIOS comprobantes (1 movimiento + N imputaciones). Staff-only. Invariante monto==Σimputaciones.';

-- ─────────────────────────── 2. Reversa coherente del lote ───────────────────────────
-- Misma firma (uuid) → CREATE OR REPLACE, sin overload. Único cambio: la condición
-- de limpieza del movimiento padre admite el caso lote (comprobante_id NULL).
CREATE OR REPLACE FUNCTION public.desimputar_cobranza(p_imputacion_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_imp public.movimiento_imputaciones%ROWTYPE;
  v_mov public.movimientos%ROWTYPE;
  v_remaining int;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo gerencia/operacion puede desimputar';
  END IF;

  SELECT * INTO v_imp FROM public.movimiento_imputaciones WHERE id = p_imputacion_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Imputacion no encontrada';
  END IF;

  SELECT * INTO v_mov FROM public.movimientos WHERE id = v_imp.movimiento_id;

  DELETE FROM public.movimiento_imputaciones WHERE id = p_imputacion_id;

  SELECT count(*) INTO v_remaining
  FROM public.movimiento_imputaciones WHERE movimiento_id = v_imp.movimiento_id;

  -- E-GG-77: sólo limpiar el movimiento si era una cobranza "fresca" del MISMO
  -- comprobante. Si es un crédito (saldo a favor) aplicado a otro comprobante,
  -- mov.comprobante_id (origen) <> imp.comprobante_id (destino) → conservarlo.
  -- DGG-292: un movimiento-LOTE (comprobante_id NULL, varios comprobantes) también
  -- se limpia al quitar su última imputación — si no, quedaba un movimiento sin
  -- imputaciones = saldo fantasma en caja.
  IF v_remaining = 0 AND v_mov.origen = 'facturacion'
     AND (v_mov.comprobante_id IS NOT DISTINCT FROM v_imp.comprobante_id
          OR v_mov.comprobante_id IS NULL) THEN
    DELETE FROM public.movimientos WHERE id = v_imp.movimiento_id;
  END IF;

  RETURN v_imp.comprobante_id;
END;
$function$;
