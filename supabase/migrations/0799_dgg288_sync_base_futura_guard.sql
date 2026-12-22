-- 0799_dgg288_sync_base_futura_guard.sql
-- DGG-288 (E-GG-351) · Fix crítico del trigger de auto-sync (hallazgo B2 de la doble auditoría §6).
--
-- Bug: _servicios_sync_tabulador_base() sólo distinguía "la regla base abierta nació HOY"
-- (update in-place) vs "nació antes" (rama ELSE: cerrar ayer + abrir hoy). Pero la rama ELSE
-- también atrapaba el caso "nace en el FUTURO" (vigente_desde > hoy_ar()), que existe cuando
-- `ajuste_masivo_precios` programó una regla con vigente_desde = CURRENT_DATE+1 (efecto mañana),
-- o cuando `crearPrecio` fijó una regla base futura. En ese caso `SET vigente_hasta = hoy_ar()-1`
-- invierte el intervalo (vigente_desde futuro > vigente_hasta = ayer) → viola chk_tabulador_fechas
-- (CHECK vigente_hasta >= vigente_desde) → ABORTA el UPDATE de servicios → el gerente edita y
-- NO se guarda. Exactamente el síntoma que DGG-288 vino a erradicar, reintroducido en un borde.
--
-- Fix: corregir EN EL LUGAR para toda regla base abierta cuyo vigente_desde >= hoy_ar()
-- (hoy O futuro): sólo cambia el precio, sin cerrar ni crear filas → nunca invierte el intervalo.
-- La rama cerrar-ayer/abrir-hoy queda reservada a reglas PASADAS (vigente_desde < hoy_ar()),
-- que es donde preservar historia tiene sentido.

CREATE OR REPLACE FUNCTION public._servicios_sync_tabulador_base()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_open  record;
  v_uid   uuid := auth.uid();
  v_new   uuid;
  v_hoy   date := public.hoy_ar();   -- fecha Argentina: MISMA que el default del resolver
BEGIN
  IF NEW.precio_base IS NOT DISTINCT FROM OLD.precio_base THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_open
  FROM public.tabulador_precios
  WHERE servicio_id = NEW.id
    AND administracion_id IS NULL AND consorcio_id IS NULL AND convenio IS NULL
    AND vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF v_open.precio IS NOT DISTINCT FROM NEW.precio_base THEN
    RETURN NEW;
  END IF;

  IF v_open.vigente_desde >= v_hoy THEN
    -- regla base de HOY o FUTURA → corregir en el lugar (sin cerrar ni crear → sin intervalo invertido)
    UPDATE public.tabulador_precios
       SET precio          = NEW.precio_base,
           precio_anterior = v_open.precio,
           motivo          = 'Auto-sync del precio del catálogo (DGG-288)',
           created_by      = COALESCE(v_uid, created_by)
     WHERE id = v_open.id;
    v_new := v_open.id;
  ELSE
    -- regla base PASADA → cerrar ayer, abrir hoy (preserva historia sin solape)
    UPDATE public.tabulador_precios
       SET vigente_hasta = v_hoy - 1
     WHERE id = v_open.id;
    INSERT INTO public.tabulador_precios
      (servicio_id, precio, vigente_desde, vigente_hasta, origen, precio_anterior, motivo, created_by)
    VALUES
      (NEW.id, NEW.precio_base, v_hoy, NULL, 'base', v_open.precio,
       'Auto-sync del precio del catálogo (DGG-288)', v_uid)
    RETURNING id INTO v_new;
  END IF;

  INSERT INTO public.precio_audit
    (servicio_id, tabulador_precio_anterior_id, tabulador_precio_nuevo_id,
     monto_anterior, monto_nuevo, accion, motivo, autor)
  VALUES
    (NEW.id, v_open.id, v_new, v_open.precio, NEW.precio_base,
     'auto_sync', 'Auto-sync del precio del catálogo (DGG-288)', v_uid);

  RETURN NEW;
END;
$fn$;