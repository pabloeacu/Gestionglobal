-- ============================================================================
-- 0805 · DGG-290 — Coherencia "presentada" aviso↔display (fixes §6 C-F1/C-F2)
--
-- La auditoría §6 detectó dos incoherencias críticas en el circuito DDJJ:
--
--   F2) `tramite_ddjj_comunicar_presentacion` enviaba el aviso "tu DDJJ fue
--       presentada, el acuse está disponible en tu portal" aunque el trámite
--       NO tuviera un acuse VISIBLE para el cliente (línea `ddjj_presentacion`/
--       `documentacion_recibida` visible con archivos). Resultado: el cliente
--       recibía un mail que prometía un acuse inexistente (caso real TRM-2026-00332:
--       comprobantes=1, comunicado, docs_visibles=0). → Fix: exigir acuse visible
--       antes de comunicar (invariante: COMUNICADO ⟹ ACUSE DESCARGABLE), simétrico
--       al guard `v_cantidad = 0`.
--
--   F1) El portal marcaba "presentada" por CIERRE del trámite, no por la verdad de
--       servidor (acuse visible / comunicado). Un trámite comunicado pero aún
--       ABIERTO (caso real TRM-2026-00343) mostraba "Estamos gestionando tu DDJJ",
--       contradiciendo el mail "ya la presentamos". → Fix: RPC cliente
--       `cliente_ddjj_presentada()` que detecta la presentación por acuse visible
--       (lo que el cliente REALMENTE puede ver/descargar), para que el portal
--       priorice el estado "presentada" sin depender del cierre administrativo.
--
-- Aditivo. `tramite_ddjj_comunicar_presentacion` conserva su firma (R16 OK:
-- CREATE OR REPLACE sin cambiar parámetros). La RPC cliente es nueva, SECURITY
-- DEFINER, deriva el tenant de `private.current_administracion_id()` (mismo patrón
-- que `cliente_tramites_listar` — el cliente sólo ve lo suyo) y sólo lee líneas
-- `visible_cliente = true` (datos que el cliente ya puede ver).
-- ============================================================================

-- ─────────────────────────────────────────────────────────────────────────
-- (1) Guard F2: no comunicar sin acuse visible.
-- ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.tramite_ddjj_comunicar_presentacion(p_tramite_id uuid, p_forzar boolean DEFAULT false)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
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

  -- DGG-290 (F2) · exigir acuse VISIBLE antes de comunicar: el mail le promete al
  -- cliente que el acuse está en su portal; no comunicamos si no hay nada que mostrar.
  IF NOT EXISTS (
    SELECT 1 FROM public.tracking_lineas tl
     WHERE tl.tramite_id = p_tramite_id AND tl.visible_cliente = true
       AND tl.categoria IN ('ddjj_presentacion', 'documentacion_recibida')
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

-- ─────────────────────────────────────────────────────────────────────────
-- (2) RPC cliente F1: "¿mi DDJJ está presentada?" por acuse visible (verdad de
-- servidor), independiente del cierre administrativo del trámite.
-- ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cliente_ddjj_presentada()
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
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
           AND tl.categoria IN ('ddjj_presentacion', 'documentacion_recibida')
           AND COALESCE(array_length(tl.archivos_urls, 1), 0) >= 1
         GROUP BY t.id
         ORDER BY max(tl.created_at) DESC
         LIMIT 1
      ) x
    ),
    jsonb_build_object('presentada', false)
  );
$function$;

GRANT EXECUTE ON FUNCTION public.cliente_ddjj_presentada() TO authenticated;
