-- 0801 · DGG-289 (E-GG-352 · hallazgo §6 agente B) · Guard "no es DDJJ" NULL-safe.
-- ----------------------------------------------------------------------------
-- El guard `IF NOT (v_cat = 'dj' OR v_serv = 'rpac_ddjj')` usa lógica trivaluada:
-- si el trámite NO es categoria 'dj' Y su servicio_id es NULL (sin servicio),
-- entonces `(false OR NULL) = NULL`, `NOT NULL = NULL`, y el IF NO se toma → la
-- validación defensiva deja pasar un trámite que debía rechazar. No es alcanzable
-- por el wizard (siempre crea categoria='dj') ni por el cliente (staff-only), pero
-- la validación falla silenciosamente su propósito. Fix: COALESCE(v_serv,'').
-- Se corrige la RPC nueva (0800) y la hermana comunicar (0755), que compartían
-- el patrón (barrido transversal §6 / premisa "inmejorable": saldar el GAP heredado
-- que el chunk toca de cerca). Mismas firmas → sin overload (R16).

-- ── (1) RPC de adjuntar (0800) — guard NULL-safe ──
CREATE OR REPLACE FUNCTION public.tramite_ddjj_externa_adjuntar_doc(
  p_tramite_id uuid,
  p_descripcion text,
  p_archivos_urls text[],
  p_visible_cliente boolean DEFAULT true
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_cat text; v_serv text; v_linea uuid;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo gerencia' USING ERRCODE = '42501';
  END IF;

  SELECT t.categoria, s.codigo INTO v_cat, v_serv
    FROM public.tramites t
    LEFT JOIN public.servicios s ON s.id = t.servicio_id
   WHERE t.id = p_tramite_id;
  IF v_cat IS NULL THEN
    RAISE EXCEPTION 'Trámite inexistente.' USING ERRCODE = '22023';
  END IF;
  IF NOT (v_cat = 'dj' OR COALESCE(v_serv, '') = 'rpac_ddjj') THEN
    RAISE EXCEPTION 'Este trámite no es una presentación de DDJJ.' USING ERRCODE = '22023';
  END IF;
  IF p_archivos_urls IS NULL OR array_length(p_archivos_urls, 1) IS NULL THEN
    RAISE EXCEPTION 'No hay archivos para adjuntar.' USING ERRCODE = '22023';
  END IF;

  v_linea := public.tracking_agregar_linea(
    p_tramite_id, 'documentacion_recibida', p_descripcion,
    NULL, COALESCE(p_archivos_urls, '{}'::text[]), NULL, false);

  IF COALESCE(p_visible_cliente, true) THEN
    UPDATE public.tracking_lineas SET visible_cliente = true WHERE id = v_linea;
  END IF;

  RETURN v_linea;
END;
$$;

GRANT EXECUTE ON FUNCTION public.tramite_ddjj_externa_adjuntar_doc(uuid, text, text[], boolean) TO authenticated;

-- ── (2) RPC comunicar (0755) — mismo guard NULL-safe; resto idéntico ──
CREATE OR REPLACE FUNCTION public.tramite_ddjj_comunicar_presentacion(p_tramite_id uuid, p_forzar boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_habilitado boolean;
  v_admin uuid; v_categoria text; v_periodo text; v_serv_codigo text;
  v_email text; v_nombre text;
  v_resumen jsonb; v_cantidad int;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'Solo gerencia' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tramite_id::text, 0));

  SELECT ddjj_avisos_habilitados INTO v_habilitado FROM public.config_global WHERE id = 1;
  IF NOT COALESCE(v_habilitado, false) THEN
    RAISE EXCEPTION 'Los avisos de DDJJ al cliente están desactivados. Activalos en configuración para poder comunicar la presentación.'
      USING ERRCODE = '22023';
  END IF;

  SELECT t.administracion_id, t.categoria, t.periodo, s.codigo
    INTO v_admin, v_categoria, v_periodo, v_serv_codigo
    FROM public.tramites t
    LEFT JOIN public.servicios s ON s.id = t.servicio_id
   WHERE t.id = p_tramite_id;

  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'Trámite inexistente o sin cliente.' USING ERRCODE = '22023';
  END IF;
  IF NOT (v_categoria = 'dj' OR COALESCE(v_serv_codigo, '') = 'rpac_ddjj') THEN
    RAISE EXCEPTION 'Este trámite no es una presentación de DDJJ.' USING ERRCODE = '22023';
  END IF;

  SELECT nullif(btrim(email), ''), nombre INTO v_email, v_nombre
    FROM public.administraciones WHERE id = v_admin;
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'El cliente no tiene email cargado; no se puede comunicar la presentación.' USING ERRCODE = '22023';
  END IF;

  v_resumen := public.tramite_ddjj_resumen_comprobantes(p_tramite_id);
  v_cantidad := COALESCE((v_resumen->>'cantidad')::int, 0);
  IF v_cantidad = 0 THEN
    RAISE EXCEPTION 'Todavía no hay comprobantes emitidos para este trámite; facturá la presentación antes de comunicarla.' USING ERRCODE = '22023';
  END IF;

  IF NOT p_forzar AND EXISTS (
    SELECT 1 FROM public.email_queue
     WHERE template_slug = 'ddjj-presentacion-realizada'
       AND related_table = 'tramites' AND related_id = p_tramite_id
       AND status IN ('sent','pending')
  ) THEN
    RETURN jsonb_build_object(
      'enviado', false, 'ya_comunicado', true,
      'email', v_email, 'cantidad', v_cantidad,
      'importe_total_fmt', (v_resumen->>'importe_total_fmt'));
  END IF;

  PERFORM public.encolar_email(
    'ddjj-presentacion-realizada', v_email, v_nombre,
    jsonb_build_object(
      'nombre', v_nombre,
      'periodo', COALESCE(NULLIF(btrim(v_periodo), ''), to_char(current_date, 'YYYY')),
      'cantidad', v_cantidad::text,
      'importe_total', (v_resumen->>'importe_total_fmt'),
      'link_portal', 'https://www.gestionglobal.ar/portal'
    ),
    v_admin, NULL, 'tramites', p_tramite_id, 3::smallint);

  BEGIN
    PERFORM public.tracking_agregar_linea(
      p_tramite_id, 'seguimiento_interno',
      'Comunicamos al cliente la presentación de la DDJJ por mail ('
        || v_cantidad || ' comprobante(s), ' || (v_resumen->>'importe_total_fmt') || ').',
      NULL, '{}'::text[], NULL, false);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'linea comunicar DDJJ falló: %', SQLERRM; END;

  RETURN jsonb_build_object(
    'enviado', true, 'ya_comunicado', false,
    'email', v_email,
    'cantidad', v_cantidad,
    'importe_total_fmt', (v_resumen->>'importe_total_fmt')
  );
END;
$function$;
