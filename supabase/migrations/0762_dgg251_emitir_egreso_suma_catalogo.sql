-- 0762 · DGG-251 · Unificar el alta de proveedor: la obligación también suma al catálogo
-- ============================================================================
-- Pablo (01-12): "unificá la obligación para que sume al catálogo". Hasta hoy el
-- Movimiento de caja tenía "Agregar proveedor" (crearProveedorFrecuente), pero
-- `emitir_egreso` (Nueva obligación) sólo guardaba el nombre denormalizado en
-- egresos.proveedor_nombre SIN registrarlo en public.proveedores_frecuentes →
-- un proveedor tipeado en una obligación no quedaba como frecuente reutilizable
-- (asimetría de superficies, detectada de paso en el health-check de rebotes 01-12).
--
-- FIX: dentro de emitir_egreso (ya SECURITY DEFINER staff-gated), cuando NO vino
-- un p_proveedor_id explícito, resolver el id por nombre (índice único
-- case/trim-insensitive uq_proveedores_frecuentes_nombre) y, si no existe, crearlo
-- — y linkear egresos.proveedor_id a esa fila. Esto (a) puebla el catálogo igual
-- que la caja y (b) robustece el renombre retroactivo, porque
-- proveedor_frecuente_renombrar (mig 0692) matchea por `proveedor_id OR nombre`.
--
-- Decisiones de diseño:
--   · Alcance del auto-alta (NO es paridad exacta con la caja, y es a propósito):
--     en la caja el alta al catálogo es un acto EXPLÍCITO (botón "Agregar
--     proveedor", el proveedor es un item seleccionado); en la obligación el
--     campo es texto libre y acá se cataloga TODO nombre nuevo tipeado, en
--     silencio. Es lo que pidió Pablo ("que sume al catálogo") — más agresivo que
--     la caja. Los typos/acreedores de única vez se limpian desde la gestión
--     (mig 0692: editar/desactivar/eliminar).
--   · Semántica de reuso SÍ idéntica a la caja: si el nombre matchea un proveedor
--     DESACTIVADO se reusa su id SIN reactivarlo (igual que crearProveedorFrecuente,
--     que devuelve el existente tal cual). El egreso queda linkeado; el catálogo
--     conserva su estado activo/inactivo.
--   · Normalización de whitespace alineada al front: el `.trim()` de JS (que usa
--     la caja) recorta NBSP/tab/newline; `btrim(x)` de Postgres recorta sólo
--     espacios ASCII. Para que el MISMO nombre pegado en caja vs obligación caiga
--     en la MISMA fila (índice único `lower(btrim(nombre))`), acá normalizamos con
--     `btrim(x, E' \t\n\r ')` → sin filas de catálogo divergentes por un NBSP.
--   · ON CONFLICT DO NOTHING + re-SELECT: cubre la carrera (dos altas simultáneas
--     del mismo nombre) y —clave— evita disparar el unique_violation que el
--     EXCEPTION handler de idempotencia del final malinterpretaría como colisión
--     de idempotency_key.
--   · Firma IDÉNTICA (17 params, RETURNS uuid) → CREATE OR REPLACE NO crea un
--     overload (R16). Igual se corre el smoke de cierre más abajo.
--   · Único caller real: NuevaObligacionModal (verificado: 0 callers SQL/edge/cron)
--     → ningún flujo automático ensucia el catálogo con nombres de sistema.
--   · R17 N/A: el INSERT al catálogo (RLS SELECT+INSERT staff) corre dentro de una
--     función SECURITY DEFINER ya existente, no un trigger del invoker.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.emitir_egreso(
  p_proveedor_nombre text, p_concepto text, p_total numeric,
  p_fecha date DEFAULT CURRENT_DATE, p_vencimiento date DEFAULT NULL,
  p_categoria_id uuid DEFAULT NULL, p_proveedor_id uuid DEFAULT NULL,
  p_administracion_id uuid DEFAULT NULL, p_consorcio_id uuid DEFAULT NULL,
  p_partner_id_atribucion uuid DEFAULT NULL, p_curso_id uuid DEFAULT NULL, p_tramite_id uuid DEFAULT NULL,
  p_observaciones text DEFAULT NULL,
  p_pago_caja_id uuid DEFAULT NULL, p_pago_monto numeric DEFAULT NULL, p_pago_fecha date DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $function$
DECLARE v_id uuid; v_existing uuid; v_total numeric; v_pago numeric; v_prov_id uuid; v_prov_nombre text;
BEGIN
  IF private.is_staff() IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo gerencia/operación puede emitir egresos' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_existing FROM public.egresos WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;
  v_total := round(p_total, 2);
  IF v_total IS NULL OR NOT (v_total > 0) THEN
    RAISE EXCEPTION 'El total debe ser mayor a 0 (recibido: %)', p_total;
  END IF;
  IF NULLIF(trim(p_proveedor_nombre), '') IS NULL THEN
    RAISE EXCEPTION 'El proveedor/acreedor es obligatorio';
  END IF;
  IF NULLIF(trim(p_concepto), '') IS NULL THEN
    RAISE EXCEPTION 'El concepto es obligatorio';
  END IF;
  IF p_partner_id_atribucion IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.partners WHERE id = p_partner_id_atribucion AND activo) THEN
    RAISE EXCEPTION 'partner_inexistente_o_inactivo' USING ERRCODE = '22023';
  END IF;

  -- DGG-251 (unificación 01-12): resolver/crear el proveedor en el catálogo cuando
  -- el alta no trae un id explícito (paridad con la caja). El egreso queda linkeado.
  -- Normalización NBSP/tab/newline alineada al .trim() de JS del front (§6 C#3).
  v_prov_nombre := btrim(p_proveedor_nombre, E' \t\n\r ');
  IF p_proveedor_id IS NOT NULL THEN
    v_prov_id := p_proveedor_id;
  ELSE
    SELECT id INTO v_prov_id FROM public.proveedores_frecuentes
     WHERE lower(btrim(nombre)) = lower(v_prov_nombre) LIMIT 1;
    IF v_prov_id IS NULL THEN
      INSERT INTO public.proveedores_frecuentes (nombre)
      VALUES (v_prov_nombre)
      ON CONFLICT (lower(btrim(nombre))) DO NOTHING
      RETURNING id INTO v_prov_id;
      IF v_prov_id IS NULL THEN  -- carrera: otro acto lo creó en el ínterin
        SELECT id INTO v_prov_id FROM public.proveedores_frecuentes
         WHERE lower(btrim(nombre)) = lower(v_prov_nombre) LIMIT 1;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.egresos (
    fecha, vencimiento, proveedor_nombre, proveedor_id, concepto, categoria_id, total,
    administracion_id, consorcio_id, partner_id_atribucion, curso_id, tramite_id,
    observaciones, origen, idempotency_key, created_by
  ) VALUES (
    COALESCE(p_fecha, CURRENT_DATE), p_vencimiento, v_prov_nombre, v_prov_id,
    trim(p_concepto), p_categoria_id, v_total,
    p_administracion_id, p_consorcio_id, p_partner_id_atribucion, p_curso_id, p_tramite_id,
    NULLIF(trim(p_observaciones), ''), 'manual', p_idempotency_key, auth.uid()
  ) RETURNING id INTO v_id;

  -- Pago en el mismo acto (atómico): total / parcial. Clamp al total.
  IF p_pago_monto IS NOT NULL AND p_pago_caja_id IS NOT NULL THEN
    v_pago := LEAST(round(p_pago_monto, 2), v_total);
    IF v_pago > 0 THEN
      PERFORM public.registrar_pago_egreso(
        v_id, p_pago_caja_id, COALESCE(p_pago_fecha, p_fecha, CURRENT_DATE), v_pago,
        'Pago en emisión', NULL, NULL);
    END IF;
  END IF;

  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_existing FROM public.egresos WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;
  RAISE;
END $function$;

GRANT EXECUTE ON FUNCTION public.emitir_egreso(text,text,numeric,date,date,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,numeric,date,uuid) TO authenticated;

-- R16 smoke: emitir_egreso sin overloads duplicados (debe quedar 1 sola firma).
DO $s$
DECLARE c int;
BEGIN
  SELECT count(*) INTO c FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='public' AND p.proname='emitir_egreso';
  IF c <> 1 THEN RAISE EXCEPTION 'emitir_egreso tiene % firmas (esperado 1)', c; END IF;
END $s$;
