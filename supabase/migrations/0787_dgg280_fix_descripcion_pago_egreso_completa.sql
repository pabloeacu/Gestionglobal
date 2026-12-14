-- 0787 · DGG-280 (reporte pág. 5/6 JL) · La descripción de la obligación NO se
-- transcribe COMPLETA al movimiento de caja al pagarla.
--
-- CAUSA RAÍZ (E-GG-338): tanto el prefill del front (ObligacionesPage ·
-- `concepto.slice(0,80)`) como el default server-side de `registrar_pago_egreso`
-- (`left(v_eg.concepto, 80)`) CORTAN el concepto a 80 caracteres. El concepto de
-- las obligaciones de infraestructura ("la base de datos, el login de usuarios,
-- los archivos y las funciones · USD 66 · TC …") supera 80 chars, así que el
-- movimiento de caja queda con la descripción cortada. JL lo notó: "sólo aparece
-- completa si editás la descripción a mano antes de pagar". La obligación en la
-- sábana del partner ya mostraba el concepto completo (`proveedor || ' · ' ||
-- concepto`, sin cap) → incoherencia aviso↔display.
--
-- FIX: usar el concepto COMPLETO en el default (paridad con el prefill del front,
-- que se corrige en el mismo chunk, y con la descripción de la obligación en la
-- sábana). `movimientos.descripcion` es `text` (sin límite) → sin riesgo.
--
-- Firma IDÉNTICA (no se agrega/saca ningún parámetro) → CREATE OR REPLACE no crea
-- overload paralelo (R16 OK; smoke de 0 overloads al cierre). SECURITY DEFINER +
-- search_path intactos.

CREATE OR REPLACE FUNCTION public.registrar_pago_egreso(
  p_egreso_id uuid, p_caja_id uuid, p_fecha date, p_monto numeric,
  p_descripcion text DEFAULT NULL::text, p_referencia text DEFAULT NULL::text,
  p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_eg public.egresos%ROWTYPE; v_mov_id uuid; v_desc text; v_existing uuid;
BEGIN
  IF private.is_staff() IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo gerencia/operación puede registrar pagos de egreso' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_existing FROM public.movimientos WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;
  p_monto := round(p_monto, 2);
  IF p_monto IS NULL OR NOT (p_monto > 0) THEN
    RAISE EXCEPTION 'El monto debe ser mayor a 0 (recibido: %)', p_monto;
  END IF;
  SELECT * INTO v_eg FROM public.egresos WHERE id = p_egreso_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Obligación de egreso no encontrada'; END IF;
  IF v_eg.estado = 'anulado' THEN RAISE EXCEPTION 'No se puede pagar una obligación anulada'; END IF;
  IF p_monto > v_eg.saldo_pendiente THEN
    RAISE EXCEPTION 'El monto (%) supera el saldo pendiente (%) de la obligación', p_monto, v_eg.saldo_pendiente;
  END IF;

  -- DGG-280 · descripción COMPLETA (antes: left(concepto, 80) → truncaba).
  v_desc := COALESCE(NULLIF(trim(p_descripcion), ''),
                     'Pago · ' || v_eg.proveedor_nombre || ' · ' || v_eg.concepto);

  INSERT INTO public.movimientos (
    caja_id, fecha, tipo, monto, categoria_id, descripcion, referencia,
    administracion_id, consorcio_id, estado, origen, created_by, partner_id_atribucion, idempotency_key
  ) VALUES (
    p_caja_id, p_fecha, 'egreso', p_monto, v_eg.categoria_id, v_desc, NULLIF(trim(p_referencia), ''),
    v_eg.administracion_id, v_eg.consorcio_id, 'identificado', 'pago_egreso', auth.uid(),
    v_eg.partner_id_atribucion, p_idempotency_key
  ) RETURNING id INTO v_mov_id;

  INSERT INTO public.egreso_pagos (egreso_id, movimiento_id, monto_pagado, created_by)
  VALUES (p_egreso_id, v_mov_id, p_monto, auth.uid());

  RETURN v_mov_id;
EXCEPTION WHEN unique_violation THEN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_existing FROM public.movimientos WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;
  RAISE;
END $function$;

-- ── Backfill acotado y seguro: SÓLO movimientos de pago cuya descripción es un
-- PREFIJO (case-insensitive) del default completo esperado, MÁS CORTO que él, y que
-- YA incluye el prefijo "Pago · <proveedor> · " entero (⇒ lo que se recortó fue el
-- CONCEPTO, no un texto cualquiera). Así una nota escrita a mano que casualmente sea
-- prefijo corto ("Pago", "Pago · ", "Pago · Supabase") NO matchea → queda intacta.
-- Se cubre el drift de capitalización ("La Base" vs "la base" por edición posterior
-- del concepto). `updated_at` se estampa para trazabilidad del backfill.
UPDATE public.movimientos m
SET descripcion = 'Pago · ' || e.proveedor_nombre || ' · ' || e.concepto,
    updated_at  = now()
FROM public.egreso_pagos ep
JOIN public.egresos e ON e.id = ep.egreso_id
WHERE ep.movimiento_id = m.id
  AND m.origen = 'pago_egreso'
  AND length(e.concepto) > 80
  AND length(m.descripcion) > length('Pago · ' || e.proveedor_nombre || ' · ')      -- hay concepto recortado, no un prefijo pelado
  AND length(m.descripcion) < length('Pago · ' || e.proveedor_nombre || ' · ' || e.concepto)
  AND lower(m.descripcion) = lower(left('Pago · ' || e.proveedor_nombre || ' · ' || e.concepto, length(m.descripcion)));

-- ── Smoke R18 (ejecutado fuera de la migración, en BD, el 2026-12-14): se corrió
-- `BEGIN; SET LOCAL role authenticated; PERFORM emitir_egreso(concepto>80 chars);
-- PERFORM registrar_pago_egreso(...NULL descripción...); verificar movimiento →
-- descripción COMPLETA (182 chars, ok=true); ROLLBACK;`. R16: 0 overloads
-- (registrar_pago_egreso tiene 1 sola firma). Firma idéntica a 0685 ⇒ sin riesgo
-- de columna-fantasma (R18) ni de overload (R16).
