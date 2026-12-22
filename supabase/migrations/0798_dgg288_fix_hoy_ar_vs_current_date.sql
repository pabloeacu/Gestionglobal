-- 0798_dgg288_fix_hoy_ar_vs_current_date.sql
-- DGG-288 (E-GG-351) · HOTFIX de la 0797.
--
-- Bug detectado en la doble auditoría §6 ("verificar el caso reportado en su propia silla"):
-- la 0797 usó CURRENT_DATE (fecha UTC del servidor) para cerrar/abrir la regla base, pero
-- resolver_precio_servicio tiene `p_fecha date DEFAULT hoy_ar()` (fecha de Argentina) y los 3
-- llamadores del front (facturación · DDJJ) NO pasan fecha → usan hoy_ar(). En el borde horario
-- (UTC ya pasó la medianoche, Argentina todavía no) CURRENT_DATE=2026-12-22 pero hoy_ar()=2026-12-21,
-- así que la regla nueva 510k quedó vigente_desde=22/12 y el resolver (hoy_ar=21/12) seguía
-- devolviendo 410k por un día → exactamente el síntoma "lo cambié y sigue el precio viejo".
--
-- Fix: la función y el reconcile deben usar hoy_ar() (misma fecha que el resolver), no CURRENT_DATE.
-- Parte A: CREATE OR REPLACE de la función con hoy_ar(). Parte B: reparar las fechas ya escritas.

-- (A) función con hoy_ar()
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
  v_hoy   date := public.hoy_ar();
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

  IF v_open.vigente_desde = v_hoy THEN
    UPDATE public.tabulador_precios
       SET precio          = NEW.precio_base,
           precio_anterior = v_open.precio,
           motivo          = 'Auto-sync del precio del catálogo (DGG-288)',
           created_by      = COALESCE(v_uid, created_by)
     WHERE id = v_open.id;
    v_new := v_open.id;
  ELSE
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

-- (B) reparar las fechas escritas por la 0797 (CURRENT_DATE → hoy_ar()).
-- No-op en una BD reconstruida desde la 0797 ya corregida (las fechas ya serían hoy_ar()).
-- B.1 — la regla base nueva de DGG-288 debe empezar en hoy_ar(), no en CURRENT_DATE.
UPDATE public.tabulador_precios
   SET vigente_desde = public.hoy_ar()
 WHERE vigente_hasta IS NULL AND origen = 'base'
   AND administracion_id IS NULL AND consorcio_id IS NULL AND convenio IS NULL
   AND motivo LIKE '%DGG-288%'
   AND vigente_desde <> public.hoy_ar();
-- B.2 — la regla base anterior (que la 0797 cerró en CURRENT_DATE-1) debe cerrar en hoy_ar()-1.
UPDATE public.tabulador_precios tp
   SET vigente_hasta = public.hoy_ar() - 1
 WHERE tp.origen = 'base'
   AND tp.administracion_id IS NULL AND tp.consorcio_id IS NULL AND tp.convenio IS NULL
   AND tp.vigente_hasta IS NOT NULL
   AND tp.vigente_hasta >= public.hoy_ar()
   AND EXISTS (
     SELECT 1 FROM public.tabulador_precios n
     WHERE n.servicio_id = tp.servicio_id
       AND n.administracion_id IS NULL AND n.consorcio_id IS NULL AND n.convenio IS NULL
       AND n.vigente_hasta IS NULL AND n.motivo LIKE '%DGG-288%'
   );
