-- 0806_dgg291_ddjj_presentada_acuse_y_banner_pba.sql
-- DGG-291 · Bloque B (fixes del repaso DDJJ). Dos correcciones de coherencia:
--
--   #1 (E-GG-354) — "presentada" sólo con ACUSE REAL. `cliente_ddjj_presentada()`
--      y el guard de `tramite_ddjj_comunicar_presentacion` contaban como acuse
--      tanto `ddjj_presentacion` como `documentacion_recibida`. El acuse real de
--      una DDJJ es SIEMPRE `ddjj_presentacion` (lo sella la gestión / la carga
--      externa DGG-289). `documentacion_recibida` es "recibimos tu doc", NO
--      "la presentamos" → podía adelantar el estado "presentada" (y habilitar el
--      aviso "descargá tu acuse") sin que exista el acuse. Barrido §6-c/backfill:
--      0 trámites DDJJ hoy quedan como presentada sólo por documentacion_recibida
--      (7 tienen acuse real, 0 por doc-recibida) → tightening con 0 regresión.
--
--   #7 (E-GG-355) — el banner de credencial DDJJ del dashboard no tenía gate de
--      jurisdicción: `banner_pendiente` se calculaba sin mirar si el cliente es
--      PBA. La gestoría DDJJ (y por ende estas credenciales de portal) es PBA;
--      CABA/Neuquén no usan este circuito. Gate defensivo: el banner DDJJ sólo
--      para PBA (hoy no hay credenciales no-PBA, pero el gate lo sella).
--
-- Sin cambio de firmas → CREATE OR REPLACE seguro (R16, mismas sigs; smoke 0
-- overloads al cierre). R18: smoke e2e de `tramite_ddjj_comunicar_presentacion`
-- en BEGIN/ROLLBACK tras aplicar.

-- ---------------------------------------------------------------------------
-- #1a · cliente_ddjj_presentada(): acuse real = ddjj_presentacion únicamente.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cliente_ddjj_presentada()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'presentada', true,
        'tramite_id', x.id,
        'presentada_at', x.presentada_at
      )
      FROM (
        SELECT t.id, max(tl.created_at) AS presentada_at
          FROM public.tramites t
          LEFT JOIN public.servicios s ON s.id = t.servicio_id
          JOIN public.tracking_lineas tl ON tl.tramite_id = t.id
         WHERE t.administracion_id = private.current_administracion_id()
           AND (t.categoria = 'dj' OR COALESCE(s.codigo, '') = 'rpac_ddjj')
           AND t.estado <> 'cancelado'
           AND tl.visible_cliente = true
           AND tl.categoria = 'ddjj_presentacion'   -- E-GG-354: sólo el acuse real
           AND COALESCE(array_length(tl.archivos_urls, 1), 0) >= 1
         GROUP BY t.id
         ORDER BY max(tl.created_at) DESC
         LIMIT 1
      ) x
    ),
    jsonb_build_object('presentada', false)
  );
$function$;

-- ---------------------------------------------------------------------------
-- #1b · tramite_ddjj_comunicar_presentacion(): el guard del acuse exige el
--        acuse REAL (ddjj_presentacion). Resto del cuerpo intacto (DGG-290).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tramite_ddjj_comunicar_presentacion(p_tramite_id uuid, p_forzar boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_habilitado boolean; v_admin uuid; v_categoria text; v_periodo text; v_serv_codigo text;
  v_email text; v_nombre text; v_resumen jsonb; v_cantidad int;
  v_user_id uuid; v_deep_url text; v_periodo_fmt text;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'Solo gerencia' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tramite_id::text, 0));
  SELECT ddjj_avisos_habilitados INTO v_habilitado FROM public.config_global WHERE id = 1;
  IF NOT COALESCE(v_habilitado, false) THEN
    RAISE EXCEPTION 'Los avisos de DDJJ al cliente están desactivados. Activalos en configuración para poder comunicar la presentación.' USING ERRCODE = '22023';
  END IF;
  SELECT t.administracion_id, t.categoria, t.periodo, s.codigo INTO v_admin, v_categoria, v_periodo, v_serv_codigo
    FROM public.tramites t LEFT JOIN public.servicios s ON s.id = t.servicio_id WHERE t.id = p_tramite_id;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'Trámite inexistente o sin cliente.' USING ERRCODE = '22023'; END IF;
  IF NOT (v_categoria = 'dj' OR COALESCE(v_serv_codigo, '') = 'rpac_ddjj') THEN
    RAISE EXCEPTION 'Este trámite no es una presentación de DDJJ.' USING ERRCODE = '22023';
  END IF;
  SELECT nullif(btrim(email), ''), nombre INTO v_email, v_nombre FROM public.administraciones WHERE id = v_admin;
  IF v_email IS NULL THEN RAISE EXCEPTION 'El cliente no tiene email cargado; no se puede comunicar la presentación.' USING ERRCODE = '22023'; END IF;
  v_resumen := public.tramite_ddjj_resumen_comprobantes(p_tramite_id);
  v_cantidad := COALESCE((v_resumen->>'cantidad')::int, 0);
  IF v_cantidad = 0 THEN RAISE EXCEPTION 'Todavía no hay comprobantes emitidos para este trámite; facturá la presentación antes de comunicarla.' USING ERRCODE = '22023'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.tracking_lineas tl
     WHERE tl.tramite_id = p_tramite_id AND tl.visible_cliente = true
       AND tl.categoria = 'ddjj_presentacion'   -- E-GG-354: sólo el acuse real
       AND COALESCE(array_length(tl.archivos_urls, 1), 0) >= 1
  ) THEN
    RAISE EXCEPTION 'Adjuntá el acuse de presentación (visible al cliente) antes de comunicar: el aviso le dice al cliente que puede descargarlo desde su portal.' USING ERRCODE = '22023';
  END IF;

  IF NOT p_forzar AND EXISTS (
    SELECT 1 FROM public.email_queue WHERE template_slug = 'ddjj-presentacion-realizada'
       AND related_table = 'tramites' AND related_id = p_tramite_id AND status IN ('sent','pending')
  ) THEN
    RETURN jsonb_build_object('enviado', false, 'ya_comunicado', true, 'email', v_email, 'cantidad', v_cantidad, 'importe_total_fmt', (v_resumen->>'importe_total_fmt'));
  END IF;
  v_periodo_fmt := COALESCE(NULLIF(btrim(v_periodo), ''), to_char(current_date, 'YYYY'));
  v_deep_url := 'https://www.gestionglobal.ar/portal/gestiones/' || p_tramite_id::text;
  PERFORM public.encolar_email('ddjj-presentacion-realizada', v_email, v_nombre,
    jsonb_build_object('nombre', v_nombre, 'periodo', v_periodo_fmt, 'cantidad', v_cantidad::text,
      'importe_total', (v_resumen->>'importe_total_fmt'), 'link_portal', v_deep_url),
    v_admin, NULL, 'tramites', p_tramite_id, 3::smallint);
  SELECT user_id INTO v_user_id FROM public.administraciones WHERE id = v_admin;
  IF v_user_id IS NOT NULL THEN
    BEGIN
      PERFORM private.notif_emitir(v_user_id, 'tracking_avance',
        'Tu DDJJ ' || v_periodo_fmt || ' fue presentada',
        'Presentamos tu declaración jurada ante el RPAC. El acuse está disponible en tu portal.',
        '/portal/gestiones/' || p_tramite_id::text,
        jsonb_build_object('tramite_id', p_tramite_id, 'servicio', 'Declaración jurada (RPAC)'));
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'campanita comunicar DDJJ falló: %', SQLERRM; END;
  END IF;
  BEGIN
    PERFORM public.tracking_agregar_linea(p_tramite_id, 'seguimiento_interno',
      'Comunicamos al cliente la presentación de la DDJJ por mail, push y campanita (' || v_cantidad || ' comprobante(s), ' || (v_resumen->>'importe_total_fmt') || ').',
      NULL, '{}'::text[], NULL, false);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'linea comunicar DDJJ falló: %', SQLERRM; END;
  RETURN jsonb_build_object('enviado', true, 'ya_comunicado', false, 'email', v_email, 'cantidad', v_cantidad, 'importe_total_fmt', (v_resumen->>'importe_total_fmt'));
END; $function$;

-- ---------------------------------------------------------------------------
-- #7 · credencial_reg_meta(): gate de jurisdicción para el banner DDJJ (PBA).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.credencial_reg_meta(p_administracion_id uuid, p_plataforma text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_staff boolean := private.is_staff(); r record; v_es_pba boolean := true;
BEGIN
  IF p_plataforma NOT IN ('ddjj','arca') THEN
    RAISE EXCEPTION 'plataforma inválida: %', p_plataforma USING ERRCODE = '22023';
  END IF;
  PERFORM private.assert_administracion_access(p_administracion_id);
  IF NOT v_staff AND private.current_administracion_id() IS DISTINCT FROM p_administracion_id THEN
    RAISE EXCEPTION 'acceso denegado' USING ERRCODE = '42501';
  END IF;

  -- E-GG-355: el banner DDJJ es PBA-only (GG hace la gestoría DDJJ sólo en PBA;
  -- CABA/Neuquén no usan estas credenciales de portal). Gate defensivo: v_es_pba
  -- es FALSE sólo cuando el cliente es claramente CABA/Neuquén (matricula_rpa o
  -- matricula_extra caba/neuquen) y NO PBA (sin matricula_rpac). Desconocido →
  -- PBA (preserva el comportamiento actual de los clientes DDJJ reales).
  IF p_plataforma = 'ddjj' THEN
    v_es_pba := NOT EXISTS (
      SELECT 1 FROM public.administraciones a
      LEFT JOIN public.matricula_extra me ON me.administracion_id = a.id
      WHERE a.id = p_administracion_id
        AND a.matricula_rpac IS NULL
        AND (a.matricula_rpa IS NOT NULL OR me.jurisdiccion IN ('caba','neuquen'))
    );
  END IF;

  SELECT usuario,
         (password_cifrada IS NOT NULL) AS tiene_password,
         estado, updated_at,
         (prop_at IS NOT NULL) AS pendiente,
         (aviso_banner_visto_at IS NULL) AS banner_no_visto
    INTO r
    FROM public.credenciales_regulatorias
   WHERE administracion_id = p_administracion_id AND plataforma = p_plataforma;
  IF NOT FOUND THEN RETURN jsonb_build_object('existe', false, 'pendiente', false, 'banner_pendiente', false); END IF;
  IF NOT v_staff AND r.estado <> 'publicado' THEN
    RETURN jsonb_build_object('existe', false, 'pendiente', r.pendiente, 'banner_pendiente', false);
  END IF;
  RETURN jsonb_build_object(
    'existe', true, 'usuario', r.usuario, 'tiene_password', r.tiene_password,
    'estado', r.estado, 'updated_at', r.updated_at, 'pendiente', r.pendiente,
    -- el banner del dashboard se muestra sólo si el circuito está ARMADO, la credencial
    -- está lista, el cliente no la descartó (coherencia aviso↔display, §6-e) y, para DDJJ,
    -- el cliente es PBA (E-GG-355).
    'banner_pendiente', (
      COALESCE((SELECT ddjj_avisos_habilitados FROM public.config_global LIMIT 1), false)
      AND r.estado = 'publicado' AND r.usuario IS NOT NULL AND r.tiene_password AND r.banner_no_visto
      AND v_es_pba
    )
  );
END;
$function$;
