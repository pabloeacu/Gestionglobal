-- 0804_dgg290_ddjj_estado_helper.sql
-- DGG-290 — helper de estado del flujo DDJJ, FUENTE ÚNICA para el banner-guía y los badges del
-- detalle de trámite en gerencia (y evita incoherencias §6-e: una sola verdad de "comunicado").
--
-- Devuelve, para un trámite DDJJ, el estado de la secuencia (adjuntar acuse -> facturar ->
-- comunicar) para que el frontend muestre el próximo paso pendiente y "Comunicado el DD/MM":
--   es_ddjj, docs_visibles (acuses visibles al cliente), comprobantes + importe_total_fmt (facturado),
--   comunicado_at (último email ddjj-presentacion-realizada sent/pending), tiene_email.
--
-- R12: staff-only (gate is_staff; los gerentes bypassan tenancy). No recibe administracion_id.

CREATE OR REPLACE FUNCTION public.tramite_ddjj_estado(p_tramite_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cat text; v_serv text; v_admin uuid;
  v_resumen jsonb; v_comunicado timestamptz; v_docs int; v_tiene_email boolean;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'Solo gerencia' USING ERRCODE = '42501'; END IF;
  SELECT t.categoria, s.codigo, t.administracion_id INTO v_cat, v_serv, v_admin
    FROM public.tramites t LEFT JOIN public.servicios s ON s.id = t.servicio_id WHERE t.id = p_tramite_id;
  IF v_cat IS NULL THEN RETURN jsonb_build_object('es_ddjj', false); END IF;
  IF NOT (v_cat = 'dj' OR COALESCE(v_serv, '') = 'rpac_ddjj') THEN
    RETURN jsonb_build_object('es_ddjj', false);
  END IF;

  v_resumen := public.tramite_ddjj_resumen_comprobantes(p_tramite_id);

  SELECT max(created_at) INTO v_comunicado FROM public.email_queue
   WHERE template_slug = 'ddjj-presentacion-realizada' AND related_table = 'tramites'
     AND related_id = p_tramite_id AND status IN ('sent', 'pending');

  SELECT count(*) INTO v_docs FROM public.tracking_lineas
   WHERE tramite_id = p_tramite_id AND visible_cliente = true
     AND categoria IN ('ddjj_presentacion', 'documentacion_recibida')
     AND array_length(archivos_urls, 1) >= 1;

  SELECT nullif(btrim(email), '') IS NOT NULL INTO v_tiene_email
    FROM public.administraciones WHERE id = v_admin;

  RETURN jsonb_build_object(
    'es_ddjj', true,
    'docs_visibles', COALESCE(v_docs, 0),
    'comprobantes', COALESCE((v_resumen->>'cantidad')::int, 0),
    'importe_total_fmt', (v_resumen->>'importe_total_fmt'),
    'comunicado_at', v_comunicado,
    'tiene_email', COALESCE(v_tiene_email, false)
  );
END; $function$;

GRANT EXECUTE ON FUNCTION public.tramite_ddjj_estado(uuid) TO authenticated;
