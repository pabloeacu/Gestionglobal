-- 0797_dgg288_sync_precio_publico_tabulador.sql
-- DGG-288 (E-GG-351) · Auto-sync precio del catálogo → regla base del tabulador.
--
-- Reporte de JL: "edito los valores del servicio y no se guarda". NO era un bug de
-- persistencia: el `.update()` de servicios persiste bien (audit_log probó la edición).
-- El problema es el SPLIT de dos fuentes de verdad (E-GG-337):
--   · servicios.precio_publico / precio_cliente (lo que edita "Editar", ve el público)
--   · tabulador_precios regla base (lo que usa resolver_precio_servicio → facturación/DDJJ)
-- "Editar" tocaba la primera pero NO la segunda, y no había auto-sync (decisión previa
-- E-GG-337: "reconciliar a mano"). Resultado: curso_formacion_rpac quedó con
-- precio_publico=510.000 pero regla base=410.000 → subfacturación silenciosa.
--
-- DECISIÓN (Pablo, 2026-12-21): REVERTIR E-GG-337 → auto-sincronizar. Una sola fuente de
-- verdad: al editar el precio del catálogo, la regla base del tabulador lo sigue
-- automáticamente, para que facturación/DDJJ cobren el precio vigente. (Alinea con la
-- premisa de consistencia contable: el mismo número en todas las superficies.)
--
-- Mecanismo: trigger AFTER UPDATE en servicios. Cuando cambia el precio efectivo
-- (precio_base, que el trigger BEFORE ya mantiene = COALESCE(precio_publico,precio_cliente,...)),
-- alinea la regla base ABIERTA del tabulador:
--   · si la regla base abierta nació hoy → corrige en el lugar (sin fila de período 0 días)
--   · si es de una fecha anterior → la cierra ayer e inserta una nueva vigente hoy (preserva
--     historia sin solape → resolver_precio_servicio sigue devolviendo bien precios backdateados)
--   · si NO hay regla base → no hace nada (el resolver cae a precio_base, ya sincronizado)
-- No fuerza una regla base donde no la había, no toca precios por administración/consorcio/
-- convenio (son otras filas), y es idempotente (no re-aplica si ya está alineada → convive con
-- ajuste_masivo_precios). Deja trail en precio_audit (accion 'auto_sync').

-- (0) precio_audit.accion admite el nuevo valor 'auto_sync'
ALTER TABLE public.precio_audit DROP CONSTRAINT precio_audit_accion_check;
ALTER TABLE public.precio_audit ADD CONSTRAINT precio_audit_accion_check
  CHECK (accion = ANY (ARRAY['alta'::text, 'cierre'::text, 'ajuste_masivo'::text, 'baja'::text, 'auto_sync'::text]));

-- (1) función del trigger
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
BEGIN
  -- sólo si cambió el precio efectivo del catálogo
  IF NEW.precio_base IS NOT DISTINCT FROM OLD.precio_base THEN
    RETURN NEW;
  END IF;

  -- regla base ABIERTA del servicio (general: sin admin/consorcio/convenio)
  SELECT * INTO v_open
  FROM public.tabulador_precios
  WHERE servicio_id = NEW.id
    AND administracion_id IS NULL AND consorcio_id IS NULL AND convenio IS NULL
    AND vigente_hasta IS NULL
  LIMIT 1;

  -- sin regla base → el resolver cae a precio_base (ya sincronizado). Nada que hacer.
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- ya alineada (ej. recién la seteó ajuste_masivo) → idempotente
  IF v_open.precio IS NOT DISTINCT FROM NEW.precio_base THEN
    RETURN NEW;
  END IF;

  IF v_open.vigente_desde = CURRENT_DATE THEN
    -- corrección del mismo día: en el lugar, sin fila de 0 días
    UPDATE public.tabulador_precios
       SET precio          = NEW.precio_base,
           precio_anterior = v_open.precio,
           motivo          = 'Auto-sync del precio del catálogo (DGG-288)',
           created_by      = COALESCE(v_uid, created_by)
     WHERE id = v_open.id;
    v_new := v_open.id;
  ELSE
    -- cerrar la anterior ayer, abrir la nueva hoy (preserva historia, sin solape)
    UPDATE public.tabulador_precios
       SET vigente_hasta = CURRENT_DATE - 1
     WHERE id = v_open.id;
    INSERT INTO public.tabulador_precios
      (servicio_id, precio, vigente_desde, vigente_hasta, origen, precio_anterior, motivo, created_by)
    VALUES
      (NEW.id, NEW.precio_base, CURRENT_DATE, NULL, 'base', v_open.precio,
       'Auto-sync del precio del catálogo (DGG-288)', v_uid)
    RETURNING id INTO v_new;
  END IF;

  -- trail contable
  INSERT INTO public.precio_audit
    (servicio_id, tabulador_precio_anterior_id, tabulador_precio_nuevo_id,
     monto_anterior, monto_nuevo, accion, motivo, autor)
  VALUES
    (NEW.id, v_open.id, v_new, v_open.precio, NEW.precio_base,
     'auto_sync', 'Auto-sync del precio del catálogo (DGG-288)', v_uid);

  RETURN NEW;
END;
$fn$;

-- (2) trigger (idempotente)
DROP TRIGGER IF EXISTS trg_servicios_sync_tabulador_base ON public.servicios;
CREATE TRIGGER trg_servicios_sync_tabulador_base
  AFTER UPDATE ON public.servicios
  FOR EACH ROW
  EXECUTE FUNCTION public._servicios_sync_tabulador_base();

-- (3) reconciliación one-time del drift existente (hoy sólo curso_formacion_rpac;
--     set-based por robustez). Corre como service_role (autor NULL).
DO $do$
DECLARE
  r     record;
  v_new uuid;
BEGIN
  FOR r IN
    SELECT s.id AS servicio_id, s.precio_base, tp.id AS tab_id, tp.precio AS tab_precio, tp.vigente_desde
    FROM public.servicios s
    JOIN public.tabulador_precios tp ON tp.servicio_id = s.id
      AND tp.administracion_id IS NULL AND tp.consorcio_id IS NULL AND tp.convenio IS NULL
      AND tp.vigente_hasta IS NULL
    WHERE s.activo AND tp.precio IS DISTINCT FROM s.precio_base
  LOOP
    IF r.vigente_desde = CURRENT_DATE THEN
      UPDATE public.tabulador_precios
         SET precio = r.precio_base, precio_anterior = r.tab_precio,
             motivo = 'Reconciliación DGG-288: alinear regla base al precio del catálogo'
       WHERE id = r.tab_id;
      v_new := r.tab_id;
    ELSE
      UPDATE public.tabulador_precios SET vigente_hasta = CURRENT_DATE - 1 WHERE id = r.tab_id;
      INSERT INTO public.tabulador_precios
        (servicio_id, precio, vigente_desde, vigente_hasta, origen, precio_anterior, motivo)
      VALUES
        (r.servicio_id, r.precio_base, CURRENT_DATE, NULL, 'base', r.tab_precio,
         'Reconciliación DGG-288: alinear regla base al precio del catálogo')
      RETURNING id INTO v_new;
    END IF;

    INSERT INTO public.precio_audit
      (servicio_id, tabulador_precio_anterior_id, tabulador_precio_nuevo_id,
       monto_anterior, monto_nuevo, accion, motivo, autor)
    VALUES
      (r.servicio_id, r.tab_id, v_new, r.tab_precio, r.precio_base, 'auto_sync',
       'Reconciliación DGG-288 al activar el auto-sync', NULL);
  END LOOP;
END
$do$;
