-- ============================================================================
-- 0769_dgg279_cert_externo_no_verificador_gg.sql
-- DGG-279 · fix (ojo de Pablo): el verificador público /verificar/:codigo es el
-- sistema de GG (el codigo sale del QR del diploma que EMITE GG desde el campus).
-- Para un certificado EXTERNO (GESTAR) GG no emite → no hay QR ni codigo "real";
-- NO corresponde que GG "verifique" un diploma de un tercero ni que el mail
-- exponga un codigo/verificador GG. Corrección:
--   (1) verificar_certificado: los certs externos NO aparecen en el verificador GG
--       (se devuelven como 'no_encontrado' — no son certificados emitidos por GG).
--   (2) nueva plantilla de mail 'certificado-externo-entregado' SIN codigo ni link
--       de verificación GG (menciona la entidad emisora + CTA al campus).
--   (3) cert_externo_entregar manda esa plantilla en vez de 'certificado-emitido'.
-- (El front deja de mostrar codigo/"Verificar" para externos — ver commit.)
-- ============================================================================

-- 1) Plantilla de mail para la entrega de un certificado EXTERNO ---------------
INSERT INTO public.email_templates (
  slug, nombre, asunto, from_casilla, activo, variables,
  kicker, titulo_visual, color_acento, mostrar_logo, incluir_tabla_envio,
  layout_version, cta_text, cta_url, firma, body_text, cuerpo_html_visual, body_html
) VALUES (
  'certificado-externo-entregado',
  'Certificado externo entregado',
  'Tu certificado de {{nombre_curso}} ya esta en tu campus',
  'cursos', true, '["nombre","nombre_curso","emisor"]'::jsonb,
  'CERTIFICADO DISPONIBLE',
  'Tu certificado de {{nombre_curso}} ya esta en tu campus',
  '#0891b2', true, false,
  'manaxer-v1',
  'Ir a mi campus', 'https://gestionglobal.ar/portal/mis-cursos',
  'Equipo de Campus · Gestión Global',
  'Felicitaciones {{nombre}}! Terminaste {{nombre_curso}}. Tu certificado, emitido por {{emisor}}, ya esta disponible en tu campus: entra a Mis certificados y descargalo. - Gestion Global - gestionglobal.ar',
  '<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;color:#0f172a"><div style="border-bottom:3px solid #009eca;padding:12px 0;font-weight:700;font-size:18px">Gestion Global</div><div style="padding:18px 0;line-height:1.6;font-size:15px"><h2 style="margin:0 0 10px;font-size:20px">Felicitaciones, {{nombre}}!</h2><p>Terminaste el curso <strong>{{nombre_curso}}</strong>. Tu certificado, emitido por <strong>{{emisor}}</strong>, ya esta disponible en tu campus.</p><p>Entra a <strong>Mis certificados</strong> y descargalo cuando quieras.</p><p style="margin:16px 0"><a href="https://gestionglobal.ar/portal/mis-cursos" style="display:inline-block;background:#009eca;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;font-size:14px">Ir a mi campus</a></p></div><div style="border-top:1px solid #e2e8f0;padding-top:12px;color:#64748b;font-size:12px">Gestion Global - gestionglobal.ar - Campus virtual.</div></div>',
  '<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;color:#0f172a"><div style="border-bottom:3px solid #009eca;padding:12px 0;font-weight:700;font-size:18px">Gestion Global</div><div style="padding:18px 0;line-height:1.6;font-size:15px"><h2 style="margin:0 0 10px;font-size:20px">Felicitaciones, {{nombre}}!</h2><p>Terminaste el curso <strong>{{nombre_curso}}</strong>. Tu certificado, emitido por <strong>{{emisor}}</strong>, ya esta disponible en tu campus.</p><p>Entra a <strong>Mis certificados</strong> y descargalo cuando quieras.</p></div><div style="border-top:1px solid #e2e8f0;padding-top:12px;color:#64748b;font-size:12px">Gestion Global - gestionglobal.ar - Campus virtual.</div></div>'
)
ON CONFLICT (slug) DO UPDATE SET
  asunto = EXCLUDED.asunto, from_casilla = EXCLUDED.from_casilla, activo = true,
  variables = EXCLUDED.variables, kicker = EXCLUDED.kicker, titulo_visual = EXCLUDED.titulo_visual,
  color_acento = EXCLUDED.color_acento, mostrar_logo = EXCLUDED.mostrar_logo,
  incluir_tabla_envio = EXCLUDED.incluir_tabla_envio, layout_version = EXCLUDED.layout_version,
  cta_text = EXCLUDED.cta_text, cta_url = EXCLUDED.cta_url, firma = EXCLUDED.firma,
  body_text = EXCLUDED.body_text, cuerpo_html_visual = EXCLUDED.cuerpo_html_visual,
  body_html = EXCLUDED.body_html, updated_at = now();

-- 2) Verificador público: los certificados externos NO son emisiones de GG, así
--    que NO se exponen en /verificar (se tratan como no encontrados). --------
CREATE OR REPLACE FUNCTION public.verificar_certificado(p_codigo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v public.certificados%ROWTYPE;
BEGIN
  IF p_codigo IS NULL OR length(trim(p_codigo)) = 0 THEN
    RETURN jsonb_build_object('valido', false, 'estado', 'no_encontrado');
  END IF;
  SELECT * INTO v FROM public.certificados WHERE codigo = upper(trim(p_codigo));
  IF v.id IS NULL THEN
    RETURN jsonb_build_object('valido', false, 'estado', 'no_encontrado');
  END IF;
  -- DGG-279: un certificado emitido por una entidad externa (GESTAR) NO lo
  -- certifica Gestión Global; su autenticidad la respalda la entidad emisora.
  -- No debe aparecer en el verificador de GG.
  IF v.emisor_externo IS NOT NULL THEN
    RETURN jsonb_build_object('valido', false, 'estado', 'no_encontrado');
  END IF;
  IF v.revocado_at IS NOT NULL THEN
    RETURN jsonb_build_object('valido', false, 'estado', 'revocado',
      'codigo', v.codigo,
      'alumno_nombre', v.payload_snapshot->>'alumno_nombre',
      'curso_titulo', v.payload_snapshot->>'curso_titulo',
      'revocado_motivo', v.revocado_motivo);
  END IF;
  RETURN jsonb_build_object('valido', true, 'estado', 'valido',
    'codigo', v.codigo,
    'alumno_nombre', v.payload_snapshot->>'alumno_nombre',
    'curso_titulo', v.payload_snapshot->>'curso_titulo',
    'instructor_nombre', v.instructor_nombre,
    'nota_examen', v.nota_examen,
    'emitido_at', v.emitido_at);
END;
$function$;

-- 3) cert_externo_entregar: mail SIN codigo/verificador (plantilla externa) ----
CREATE OR REPLACE FUNCTION public.cert_externo_entregar(
  p_matricula_id uuid,
  p_pdf_url text,
  p_fecha_entrega timestamptz DEFAULT now(),
  p_emisor text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_mat        public.curso_matriculas%ROWTYPE;
  v_curso      public.cursos%ROWTYPE;
  v_nombre     text;
  v_email      text;
  v_existe     uuid;
  v_cert_id    uuid;
  v_codigo     text;
  v_tema       smallint;
  v_emisor     text;
  v_anio       text := to_char(public.hoy_ar(), 'YYYY');
  v_sufijo     text;
  v_fecha      timestamptz := COALESCE(p_fecha_entrega, now());
  v_tramite_id uuid;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo gerencia puede registrar la entrega de certificados' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_mat FROM public.curso_matriculas WHERE id = p_matricula_id;
  IF v_mat.id IS NULL THEN
    RAISE EXCEPTION 'Matrícula inexistente' USING ERRCODE = '22023';
  END IF;
  IF v_mat.estado = 'anulada' THEN
    RAISE EXCEPTION 'La matrícula está anulada; no se puede registrar certificado' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_curso FROM public.cursos WHERE id = v_mat.curso_id;

  v_emisor := COALESCE(NULLIF(btrim(p_emisor), ''), NULLIF(btrim(v_curso.cert_entidad_externa), ''));
  IF v_emisor IS NULL THEN
    RAISE EXCEPTION 'Este curso no está configurado con certificación de entidad externa (cursos.cert_entidad_externa). Para cursos que emite Gestión Global usá Emitir certificado.'
      USING ERRCODE = '22023';
  END IF;
  IF COALESCE(btrim(p_pdf_url), '') = '' THEN
    RAISE EXCEPTION 'Falta el PDF del certificado entregado' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_existe FROM public.certificados WHERE matricula_id = p_matricula_id;
  IF v_existe IS NOT NULL THEN
    RETURN v_existe;
  END IF;

  SELECT COALESCE(full_name, 'Alumno') INTO v_nombre FROM public.profiles WHERE id = v_mat.profile_id;
  v_email := (SELECT email FROM auth.users WHERE id = v_mat.profile_id);
  v_tema  := public.gg_campus_tema_certificado(v_mat.curso_id);

  v_sufijo := upper(substr(regexp_replace(COALESCE(v_curso.slug, ''), '[^a-zA-Z]', '', 'g'), 1, 4));
  IF v_sufijo IS NULL OR length(v_sufijo) = 0 THEN v_sufijo := 'CERT'; END IF;
  v_codigo := 'EXT-' || v_sufijo || '-' || v_anio || '-' || upper(encode(extensions.gen_random_bytes(4), 'hex'));

  UPDATE public.curso_matriculas
     SET completada_at = COALESCE(completada_at, v_fecha), updated_at = now()
   WHERE id = p_matricula_id AND estado <> 'anulada';

  INSERT INTO public.certificados (
    matricula_id, curso_id, administracion_id, alumno_profile_id,
    codigo, verificacion_hash, emisor_externo, pdf_storage_path,
    nota_examen, instructor_nombre, tema, emitido_at, enviado_email_at,
    payload_snapshot, esquema_snapshot
  ) VALUES (
    p_matricula_id, v_mat.curso_id, v_mat.administracion_id, v_mat.profile_id,
    v_codigo, 'externo:' || v_emisor, v_emisor, p_pdf_url,
    NULL, NULL, v_tema, v_fecha, now(),
    jsonb_build_object(
      'alumno_nombre', v_nombre, 'curso_titulo', v_curso.titulo,
      'emitido_at', v_fecha, 'origen', 'externo', 'emisor', v_emisor
    ),
    NULL
  ) RETURNING id INTO v_cert_id;

  -- Mail SIN codigo/verificador GG (plantilla dedicada), admin_id=NULL (E-GG-325).
  IF v_email IS NOT NULL THEN
    BEGIN
      PERFORM public.encolar_email(
        'certificado-externo-entregado', v_email, v_nombre,
        jsonb_build_object('nombre', v_nombre, 'nombre_curso', v_curso.titulo, 'emisor', v_emisor),
        NULL, NULL, 'certificados', v_cert_id, 4::smallint
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'cert_externo_entregar: encolar_email falló para %: %', v_email, SQLERRM;
    END;
  END IF;

  v_tramite_id := v_mat.tramite_id;
  IF v_tramite_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.tracking_lineas tl
     WHERE tl.tramite_id = v_tramite_id AND tl.categoria = 'diploma_emitido'
  ) THEN
    BEGIN
      INSERT INTO public.tracking_lineas (tramite_id, categoria, descripcion, archivos_urls, autor_id, visible_cliente)
      VALUES (
        v_tramite_id, 'diploma_emitido',
        'Acompañamos el certificado emitido por ' || v_emisor || ', institución habilitada para la acreditación de este curso.',
        ARRAY[p_pdf_url]::text[], auth.uid(), true
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'cert_externo_entregar: tracking_lineas falló para trámite %: %', v_tramite_id, SQLERRM;
    END;
  END IF;

  RETURN v_cert_id;
END;
$function$;
