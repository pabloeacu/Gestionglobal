-- ============================================================================
-- 0766_dgg279_cert_externo_gestar.sql
-- DGG-279 · Entrega de CERTIFICADO EXTERNO (emite un tercero, p.ej. GESTAR).
--
-- Problema (Pablo): el curso "RPA (CABA)" lo certifica GESTAR, no GG
-- (cert_emite_auto=false). Hoy TODO el circuito post-graduación (sacar del banner
-- EgresadosSinCert, arrancar los 30 días de gracia, resolver/cerrar el trámite,
-- vencer el acceso al campus) se dispara SOLO al crear una fila en certificados;
-- para GESTAR nunca se crea => matrícula 'activa' eterna, reloj de gracia sin
-- arrancar, banner sin limpiar. La entrega del diploma externo hoy es sólo una
-- línea de tracking (categoria='diploma_emitido') que no toca nada.
--
-- Solución 100% ADITIVA: una fila certificados marcada EXTERNA reusa TODO el
-- circuito (verificado por recon §6). Nada de reconstruir mecanismos que andan.
--   · certificados.emisor_externo (NULL=GG / 'GESTAR'=tercero) + cursos.cert_entidad_externa.
--   · RPC cert_externo_entregar(): inserta la fila externa con emitido_at = fecha
--     REAL de entrega (la columna que miran los agentes de cierre, curso_cert_mas30),
--     deja que el trigger existente trg_certificado_marca_completada setee
--     estado='completada' + vigencia_hasta (gracia) anclados a esa fecha, y
--     unifica la línea de tracking 'diploma_emitido' (pedido #1 de Pablo).
--   · verificar_certificado: honesto para externos (emisor=GESTAR, no "lo emitió GG").
--   · regenerar_certificado: RAISE para externos (no pisar el PDF de GESTAR con un GG falso).
--   · trg_certificado_celebrar_fn: se retira el mail muerto 'curso-felicitacion'
--     (E-GG-325: pasaba administracion_id y moría por tenencia, ~6/93) → el push
--     queda; el mail 'certificado-emitido' (admin_id=NULL) lo mandan las RPC
--     (emitir_certificado para GG, cert_externo_entregar para externos) =
--     experiencia homogénea.
--   · agente_cierre_detectar: allowlist de curso incluye 'rpa_actualizacion'
--     (único gate que excluía RPA CABA; parche programático, cero transcripción).
--   · Backfill de los ya-entregados con su fecha REAL (en mig aparte / script).
-- ============================================================================

-- 1) Config del curso: quién emite el certificado -----------------------------
ALTER TABLE public.cursos
  ADD COLUMN IF NOT EXISTS cert_entidad_externa text;
COMMENT ON COLUMN public.cursos.cert_entidad_externa IS
  'DGG-279: si NO es NULL, el certificado lo emite esta ENTIDAD externa (p.ej. GESTAR), no Gestión Global. Gerencia registra la entrega con cert_externo_entregar(); el banner/acción lo distinguen de los cursos que emite GG (cert_entidad_externa NULL). cert_emite_auto sigue siendo false para estos.';

UPDATE public.cursos
   SET cert_entidad_externa = 'GESTAR', updated_at = now()
 WHERE id = 'eaafb7af-5129-4d9c-a2a7-eeabd620b0e9'  -- Curso de Actualización 2026 RPA (CABA)
   AND cert_entidad_externa IS DISTINCT FROM 'GESTAR';

-- 2) Marca per-certificado: emitido por un tercero ----------------------------
ALTER TABLE public.certificados
  ADD COLUMN IF NOT EXISTS emisor_externo text;
COMMENT ON COLUMN public.certificados.emisor_externo IS
  'DGG-279: NULL = certificado emitido por Gestión Global (flujo normal). NO-NULL = nombre de la entidad externa que lo emitió (p.ej. GESTAR); en ese caso codigo/verificacion_hash NO son credenciales GG, el PDF real vive en pdf_storage_path, y la descarga/verificación lo tratan como diploma de tercero (no re-renderizan un PDF de marca GG).';

-- 3) RPC: registrar la entrega de un certificado externo ----------------------
-- Firma nueva (no existe antes) → CREATE directo (R16 n/a). Staff-only.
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

  -- El emisor sale del parámetro o de la config del curso; si el curso no es de
  -- entidad externa, no corresponde esta acción (usar emitir_certificado para GG).
  v_emisor := COALESCE(NULLIF(btrim(p_emisor), ''), NULLIF(btrim(v_curso.cert_entidad_externa), ''));
  IF v_emisor IS NULL THEN
    RAISE EXCEPTION 'Este curso no está configurado con certificación de entidad externa (cursos.cert_entidad_externa). Para cursos que emite Gestión Global usá Emitir certificado.'
      USING ERRCODE = '22023';
  END IF;
  IF COALESCE(btrim(p_pdf_url), '') = '' THEN
    RAISE EXCEPTION 'Falta el PDF del certificado entregado' USING ERRCODE = '22023';
  END IF;

  -- Idempotente: 1 cert por matrícula (uq_certificado_matricula). Si ya existe, devolverlo.
  SELECT id INTO v_existe FROM public.certificados WHERE matricula_id = p_matricula_id;
  IF v_existe IS NOT NULL THEN
    RETURN v_existe;
  END IF;

  SELECT COALESCE(full_name, 'Alumno') INTO v_nombre FROM public.profiles WHERE id = v_mat.profile_id;
  v_email := (SELECT email FROM auth.users WHERE id = v_mat.profile_id);
  v_tema  := public.gg_campus_tema_certificado(v_mat.curso_id);

  v_sufijo := upper(substr(regexp_replace(COALESCE(v_curso.slug, ''), '[^a-zA-Z]', '', 'g'), 1, 4));
  IF v_sufijo IS NULL OR length(v_sufijo) = 0 THEN v_sufijo := 'CERT'; END IF;
  -- Prefijo EXT- (NO formato GG-) → distinguible y no colisiona con la familia GG.
  v_codigo := 'EXT-' || v_sufijo || '-' || v_anio || '-' || upper(encode(extensions.gen_random_bytes(4), 'hex'));

  -- Anclar la ventana de acceso (gracia) a la fecha REAL de entrega: el trigger
  -- trg_certificado_marca_completada usa COALESCE(completada_at, now()). Seteando
  -- completada_at acá, vigencia_hasta = fecha_entrega::date + dias_acceso_post.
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
  -- Al insertar: trg_certificado_marca_completada → matrícula completada + gracia;
  -- trg_certificado_celebrar → push '🎓 ¡Felicitaciones!'; el banner EgresadosSinCert
  -- se limpia solo (NOT EXISTS certificados pasa a falso).

  -- Mail homogéneo: el MISMO 'certificado-emitido' que un curso GG, admin_id=NULL
  -- (esquiva el gotcha de tenencia E-GG-325). El alumno baja el PDF de GESTAR
  -- desde "Mis certificados".
  IF v_email IS NOT NULL THEN
    BEGIN
      PERFORM public.encolar_email(
        'certificado-emitido', v_email, v_nombre,
        jsonb_build_object('nombre', v_nombre, 'nombre_curso', v_curso.titulo, 'codigo', v_codigo),
        NULL, NULL, 'certificados', v_cert_id, 4::smallint
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'cert_externo_entregar: encolar_email falló para %: %', v_email, SQLERRM;
    END;
  END IF;

  -- Unify (pedido #1 de Pablo): dejar la línea de tracking 'diploma_emitido' con
  -- el PDF si el trámite del curso no la tiene aún (going-forward: un clic hace
  -- lo que hoy hacés a mano + arranca el circuito; en backfill la línea ya existe).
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

REVOKE ALL ON FUNCTION public.cert_externo_entregar(uuid, text, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cert_externo_entregar(uuid, text, timestamptz, text) TO authenticated;

-- 4) Verificación pública: honesta para certificados externos -----------------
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
  IF v.revocado_at IS NOT NULL THEN
    RETURN jsonb_build_object('valido', false, 'estado', 'revocado',
      'codigo', v.codigo,
      'alumno_nombre', v.payload_snapshot->>'alumno_nombre',
      'curso_titulo', v.payload_snapshot->>'curso_titulo',
      'emisor_externo', v.emisor_externo,
      'revocado_motivo', v.revocado_motivo);
  END IF;
  RETURN jsonb_build_object('valido', true, 'estado', 'valido',
    'codigo', v.codigo,
    'alumno_nombre', v.payload_snapshot->>'alumno_nombre',
    'curso_titulo', v.payload_snapshot->>'curso_titulo',
    'instructor_nombre', v.instructor_nombre,
    'nota_examen', v.nota_examen,
    'emitido_at', v.emitido_at,
    -- DGG-279: si viene, el front muestra "emitido por <entidad>, verificado por GG"
    -- en vez de atribuirlo a Gestión Global.
    'emisor_externo', v.emisor_externo);
END;
$function$;

-- 5) Regenerar: bloquear para certificados externos ---------------------------
CREATE OR REPLACE FUNCTION public.regenerar_certificado(p_matricula_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cert    public.certificados%ROWTYPE;
  v_mat     public.curso_matriculas%ROWTYPE;
  v_curso   public.cursos%ROWTYPE;
  v_nombre  text;
  v_nota    numeric;
  v_tema    smallint;
  v_esquema jsonb;
  v_hist    jsonb;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo el equipo de gestión puede regenerar certificados' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_cert FROM public.certificados WHERE matricula_id = p_matricula_id;
  IF v_cert.id IS NULL THEN
    RAISE EXCEPTION 'No hay certificado emitido para esta matrícula; no hay nada que regenerar'
      USING ERRCODE = 'P0002';
  END IF;
  IF v_cert.revocado_at IS NOT NULL THEN
    RAISE EXCEPTION 'El certificado está revocado; no se puede regenerar' USING ERRCODE = '22023';
  END IF;
  -- DGG-279: un certificado externo (GESTAR) NO se regenera: regenerar borraría el
  -- PDF real del tercero (pdf_storage_path) y estamparía un diploma de marca GG falso.
  IF v_cert.emisor_externo IS NOT NULL THEN
    RAISE EXCEPTION 'Este certificado lo emitió una entidad externa (%); no se puede regenerar desde Gestión Global', v_cert.emisor_externo
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_mat   FROM public.curso_matriculas WHERE id = p_matricula_id;
  SELECT * INTO v_curso FROM public.cursos WHERE id = v_mat.curso_id;
  SELECT COALESCE(full_name, 'Alumno') INTO v_nombre
    FROM public.profiles WHERE id = v_mat.profile_id;
  SELECT max(ei.nota) INTO v_nota
    FROM public.examen_intentos ei
    JOIN public.curso_examenes ce ON ce.id = ei.examen_id
   WHERE ei.matricula_id = p_matricula_id
     AND ei.aprobado = true
     AND ce.curso_id = v_mat.curso_id;
  v_nota    := COALESCE(v_nota, v_cert.nota_examen);
  v_tema    := public.gg_campus_tema_certificado(v_mat.curso_id);
  v_esquema := public.resolver_esquema_curso(v_mat.curso_id);

  v_hist := COALESCE(v_cert.payload_snapshot->'_regen_historial', '[]'::jsonb)
    || jsonb_build_object(
         'at', now(),
         'por', auth.uid(),
         'nombre_anterior', v_cert.payload_snapshot->>'alumno_nombre',
         'nombre_nuevo', v_nombre
       );

  UPDATE public.certificados SET
    nota_examen       = v_nota,
    instructor_nombre = v_curso.instructor_nombre,
    tema              = v_tema,
    esquema_snapshot  = v_esquema,
    pdf_storage_path  = NULL,
    payload_snapshot  = jsonb_build_object(
      'alumno_nombre',     v_nombre,
      'curso_titulo',      v_curso.titulo,
      'instructor_nombre', v_curso.instructor_nombre,
      'duracion_horas',    v_curso.duracion_horas,
      'nota_examen',       v_nota,
      'emitido_at',        v_cert.emitido_at,
      '_regen_historial',  v_hist
    ),
    updated_at        = now()
  WHERE id = v_cert.id;

  RETURN v_cert.id;
END;
$function$;

-- 6) Trigger de celebración: push siempre; mail muerto 'curso-felicitacion' retirado
--    (E-GG-325). El mail 'certificado-emitido' (admin_id=NULL) lo mandan las RPC
--    de emisión (emitir_certificado / cert_externo_entregar) → sin doble envío,
--    sin romper por tenencia, experiencia homogénea GG ↔ externo.
CREATE OR REPLACE FUNCTION public.trg_certificado_celebrar_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_alumno_email   text;
  v_alumno_nombre  text;
  v_curso_titulo   text;
  v_link_portal    text := 'https://gestionglobal.ar/portal/mis-cursos';
  v_es_evento      boolean := (NEW.webinar_id IS NOT NULL);
BEGIN
  SELECT au.email, COALESCE(p.full_name, 'Alumno')
    INTO v_alumno_email, v_alumno_nombre
  FROM public.profiles p
  LEFT JOIN auth.users au ON au.id = p.id
  WHERE p.id = NEW.alumno_profile_id;

  IF v_alumno_email IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_es_evento THEN
    SELECT titulo INTO v_curso_titulo FROM public.webinars WHERE id = NEW.webinar_id;
    IF v_curso_titulo IS NULL THEN v_curso_titulo := 'el evento'; END IF;
    v_link_portal := 'https://gestionglobal.ar/portal/eventos/' || NEW.webinar_id::text;
    BEGIN
      INSERT INTO public.push_notifications_queue (user_id, titulo, cuerpo, click_url)
      VALUES (
        NEW.alumno_profile_id,
        '🎓 ¡Felicitaciones!',
        'Ya tenés tu certificado de ' || v_curso_titulo || '. Descargalo desde tu portal.',
        v_link_portal
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'trg_certificado_celebrar push(evento) fallo: %', SQLERRM;
    END;
  ELSE
    SELECT titulo INTO v_curso_titulo FROM public.cursos WHERE id = NEW.curso_id;
    IF v_curso_titulo IS NULL THEN v_curso_titulo := 'el curso'; END IF;
    BEGIN
      INSERT INTO public.push_notifications_queue (user_id, titulo, cuerpo, click_url)
      VALUES (
        NEW.alumno_profile_id,
        '🎓 ¡Felicitaciones!',
        'Terminaste ' || v_curso_titulo || '. Tu certificado está listo para descargar.',
        v_link_portal
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'trg_certificado_celebrar push fallo: %', SQLERRM;
    END;
    -- DGG-279: se retira el PERFORM encolar_email('curso-felicitacion', ... administracion_id ...)
    -- que moría por el gate de tenencia (E-GG-325, ~6/93). El mail de celebración
    -- 'certificado-emitido' lo encolan las RPC de emisión con admin_id=NULL.
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'trg_certificado_celebrar fallo top-level: %', SQLERRM;
  RETURN NEW;
END;
$function$;

-- 7) Agente de cierre automático: sumar 'rpa_actualizacion' al allowlist de curso
--    (único gate que excluía RPA CABA). Parche PROGRAMÁTICO sobre la def viva:
--    cero transcripción de la función de ~100 líneas, con guard anti-sorpresa.
DO $patch$
DECLARE
  d      text;
  needle text := $q$IN ('curso_actualizacion_rpac','curso_formacion_rpac')$q$;
  repl   text := $q$IN ('curso_actualizacion_rpac','curso_formacion_rpac','rpa_actualizacion')$q$;
BEGIN
  SELECT pg_get_functiondef('private.agente_cierre_detectar()'::regprocedure) INTO d;
  IF position(needle IN d) = 0 THEN
    IF position($q$'rpa_actualizacion'$q$ IN d) > 0 THEN
      RAISE NOTICE 'DGG-279: agente_cierre_detectar ya incluye rpa_actualizacion; no-op';
      RETURN;
    END IF;
    RAISE EXCEPTION 'DGG-279: no se encontró el allowlist esperado en agente_cierre_detectar; abortar y revisar';
  END IF;
  d := replace(d, needle, repl);
  EXECUTE d;
  RAISE NOTICE 'DGG-279: agente_cierre_detectar allowlist actualizado con rpa_actualizacion';
END
$patch$;
