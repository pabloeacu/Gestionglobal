-- DGG-280 · OBS JL #9 — el aviso "Aporte de gestoría PENDIENTE de revisión" se disparaba
-- al comunicar avances al cliente, sin que hubiera NADA pendiente de revisión.
--
-- Raíz (incoherencia aviso↔display, §6-e): el trigger tracking_linea_on_insert notificaba a
-- gerencia por CUALQUIER línea categoria='gestor_avance', sin mirar moderacion_estado. Pero el
-- único caso legítimo de "pendiente de revisión" es el aporte de un gestor externo, que nace con
-- moderacion_estado='pendiente' (mig 0215). Cuando gerencia crea una línea 'gestor_avance' para
-- comunicarle algo al cliente (vía el drawer; moderacion_estado=NULL, visible_cliente=true), NO
-- hay nada que moderar — el widget de moderación ya la excluye (filtra =='pendiente',
-- TrackingDetailPage.tsx:479) pero el aviso se mandaba igual. Caso real: Yazji / DDJJ, línea
-- "Disponible: Acuse de Presentación..." (gestor_avance, moderacion_estado NULL, autor gerente).
--
-- Fix: el bloque de aviso 'gestor_avance' exige ahora moderacion_estado='pendiente', quedando
-- 1:1 con lo que muestra el widget de moderación. CREATE OR REPLACE de función-trigger sin
-- cambio de firma (R16 ok); se mantiene SECURITY DEFINER + search_path (R17 ok). Resto idéntico.
CREATE OR REPLACE FUNCTION public.tracking_linea_on_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tramite record; v_servicio_nombre text; v_to_email text; v_to_nombre text;
  v_autor_role text; v_autor_admin_id uuid; v_archivos_count int;
BEGIN
  BEGIN UPDATE public.tramites SET ultima_actividad_at = now() WHERE id = NEW.tramite_id; EXCEPTION WHEN OTHERS THEN NULL; END;
  IF NEW.autor_id IS NOT NULL THEN
    SELECT role, administracion_id INTO v_autor_role, v_autor_admin_id FROM public.profiles WHERE id = NEW.autor_id;
  END IF;
  v_archivos_count := COALESCE(array_length(NEW.archivos_urls, 1), 0);
  IF (NEW.alerta_en IS NULL OR NEW.alerta_en <= now()) AND NEW.visible_cliente = false
     AND NOT (v_autor_role = 'administrador') AND NEW.categoria <> 'gestor_avance' THEN
    RETURN NEW;
  END IF;
  SELECT t.*, s.nombre AS svc_nombre INTO v_tramite
    FROM public.tramites t LEFT JOIN public.servicios s ON s.id = t.servicio_id WHERE t.id = NEW.tramite_id;
  v_servicio_nombre := COALESCE(v_tramite.svc_nombre, v_tramite.titulo, 'Trámite');
  v_to_nombre := COALESCE(v_tramite.solicitante_nombre, '');
  IF v_tramite.administracion_id IS NOT NULL THEN
    v_to_email := public.admin_login_email(v_tramite.administracion_id);
  END IF;
  v_to_email := COALESCE(NULLIF(v_to_email,''), NULLIF(v_tramite.solicitante_email,''));
  IF v_to_email IS NULL AND v_tramite.administracion_id IS NOT NULL THEN
    SELECT email, nombre INTO v_to_email, v_to_nombre FROM public.administraciones WHERE id = v_tramite.administracion_id;
  END IF;
  IF NEW.alerta_en IS NOT NULL AND NEW.alerta_en > now() AND v_to_email IS NOT NULL
     AND NEW.visible_cliente = true THEN
    BEGIN
      PERFORM public.encolar_email('tracking-recordatorio', v_to_email, v_to_nombre,
        jsonb_build_object('tipo', v_servicio_nombre, 'descripcion', NEW.descripcion,
          'fecha', to_char(NEW.alerta_en AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI')),
        v_tramite.administracion_id, v_tramite.consorcio_id, 'tracking_lineas', NEW.id, 5::smallint);
    EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  IF NEW.visible_cliente = true THEN
    PERFORM private.tracking_notificar_avance_cliente(NEW.id);
  END IF;
  IF v_autor_role = 'administrador' THEN
    DECLARE
      v_titulo text := CASE WHEN v_archivos_count > 0 THEN 'Cliente subió archivos: ' || v_servicio_nombre ELSE 'Cliente agregó nota: ' || v_servicio_nombre END;
      v_cuerpo text := COALESCE(NULLIF(v_to_nombre, ''), 'El administrador') || ' · ' || substring(NEW.descripcion, 1, 160)
        || CASE WHEN v_archivos_count > 0 THEN ' (' || v_archivos_count || ' archivo/s)' ELSE '' END;
    BEGIN
      PERFORM public.notify_all_gerentes('tracking_cliente_movimiento', v_titulo, v_cuerpo,
        '/gestion/tracking/' || NEW.tramite_id::text,
        jsonb_build_object('tramite_id', NEW.tramite_id, 'linea_id', NEW.id, 'administracion_id', v_autor_admin_id, 'archivos_count', v_archivos_count),
        true, 'gerencia-notif-generica', NULL, 3::smallint, 'tracking_lineas', NEW.id);
    EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  -- OBS JL #9: SOLO avisar "pendiente de revisión" cuando realmente hay un aporte de gestoría
  -- pendiente de moderar (moderacion_estado='pendiente'), igual que el widget de moderación.
  IF NEW.categoria = 'gestor_avance' AND NEW.moderacion_estado = 'pendiente' THEN
    BEGIN
      PERFORM public.notify_all_gerentes('tracking_gestor_avance',
        'Aporte de gestoría PENDIENTE de revisión: ' || v_servicio_nombre,
        substring(NEW.descripcion, 1, 200) || CASE WHEN v_archivos_count > 0 THEN ' (' || v_archivos_count || ' archivo/s)' ELSE '' END,
        '/gestion/tracking/' || NEW.tramite_id::text,
        jsonb_build_object('tramite_id', NEW.tramite_id, 'linea_id', NEW.id, 'servicio', v_servicio_nombre, 'archivos_count', v_archivos_count, 'moderacion', 'pendiente'),
        true, 'gerencia-notif-generica', NULL, 3::smallint, 'tracking_lineas', NEW.id);
    EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  RETURN NEW;
END;
$function$;
