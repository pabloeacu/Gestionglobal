-- ============================================================================
-- 0770_dgg279_s6_guard_emitir_gg_externo.sql
-- DGG-279 · fixes de la auditoría §6 (Agente A):
--   (menor) emitir_certificado (emisión GG) NO bloqueaba cursos de entidad externa
--     → por fuera de la UI, un staff podía mintear un certificado de marca GG falso
--       para RPA CABA (código GG-, esquema GG, PDF con sello GG) y bloquear (uq) el
--       externo real. Guard simétrico a regenerar_certificado/cert_externo_entregar.
--       Parche PROGRAMÁTICO sobre la def viva (cero transcripción) + idempotente.
--   (nit) cert_externo_entregar seteaba enviado_email_at=now() en el INSERT aunque
--       el mail no se encolara (alumno sin email / fallo) → "mail enviado" mentiroso
--       en gerencia. Se mueve el sello a después del encolar exitoso.
-- ============================================================================

-- 1) Guard anti-emisión-GG en cursos externos (parche programático) ------------
DO $patch$
DECLARE
  d      text;
  needle text := 'IF v_mat.id IS NULL THEN RAISE EXCEPTION ''Matricula inexistente'' USING ERRCODE = ''22023''; END IF;';
  guard  text := E'IF (SELECT cert_entidad_externa FROM public.cursos WHERE id = v_mat.curso_id) IS NOT NULL THEN\n    RAISE EXCEPTION ''Este curso lo certifica una entidad externa; registrá la entrega con cert_externo_entregar, no emitas un certificado de Gestión Global'' USING ERRCODE = ''22023'';\n  END IF;';
BEGIN
  SELECT pg_get_functiondef('public.emitir_certificado(uuid)'::regprocedure) INTO d;
  IF position('cert_entidad_externa' IN d) > 0 THEN
    RAISE NOTICE 'DGG-279: emitir_certificado ya tiene el guard; no-op';
    RETURN;
  END IF;
  IF position(needle IN d) = 0 THEN
    RAISE EXCEPTION 'DGG-279: no se encontró el anchor esperado en emitir_certificado; abortar y revisar';
  END IF;
  d := replace(d, needle, needle || E'\n  ' || guard);
  EXECUTE d;
  RAISE NOTICE 'DGG-279: guard de entidad externa agregado a emitir_certificado';
END
$patch$;

-- 2) cert_externo_entregar: enviado_email_at sólo tras encolar OK --------------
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
    nota_examen, instructor_nombre, tema, emitido_at,
    payload_snapshot, esquema_snapshot
  ) VALUES (
    p_matricula_id, v_mat.curso_id, v_mat.administracion_id, v_mat.profile_id,
    v_codigo, 'externo:' || v_emisor, v_emisor, p_pdf_url,
    NULL, NULL, v_tema, v_fecha,
    jsonb_build_object(
      'alumno_nombre', v_nombre, 'curso_titulo', v_curso.titulo,
      'emitido_at', v_fecha, 'origen', 'externo', 'emisor', v_emisor
    ),
    NULL
  ) RETURNING id INTO v_cert_id;
  IF v_email IS NOT NULL THEN
    BEGIN
      PERFORM public.encolar_email(
        'certificado-externo-entregado', v_email, v_nombre,
        jsonb_build_object('nombre', v_nombre, 'nombre_curso', v_curso.titulo, 'emisor', v_emisor),
        NULL, NULL, 'certificados', v_cert_id, 4::smallint
      );
      UPDATE public.certificados SET enviado_email_at = now() WHERE id = v_cert_id;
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
