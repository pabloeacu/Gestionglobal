-- 0789 · DGG-283 — Hardening post-auditoría §6 del chunk "Duplicar para preventa".
-- Saldar los hallazgos accionables de la doble auditoría (todo aditivo/defensivo):
--   · B   — la RPC curso_duplicar_preventa no validaba NULL en las fechas: un caller
--           directo con publicar_at/fecha_examen/despublicar_at NULL dejaba el curso
--           sin auto-publicar o con examen "disponible de inmediato". Se agregan guards.
--   · B-H3— la derivación de slug sólo quitaba el sufijo -copia; si el slug base ya
--           terminaba en año (…-2026) daba …-2026-2027. Se quita también el año previo.
--   · B-H2— curso_matricula_bienvenida() (trigger-fn) conservaba el GRANT EXECUTE a
--           anon/authenticated heredado de 0739 (R6). Se revoca (la ejecuta el trigger).
--   · B-H1— curso_matricular(uuid,uuid,uuid): RPC @deprecated, 0 callers en el repo y
--           0 dependencias en BD; encolaba `curso-inscripcion-confirmada` directo → en
--           un curso de preventa habría disparado DOS mails contradictorios junto al
--           trigger bifurcador. Es código muerto: se dropea.
-- R16: curso_duplicar_preventa mantiene su única firma (CREATE OR REPLACE, mismos params).
-- R18: smoke e2e de la RPC se corre aparte tras aplicar (BEGIN/…/ROLLBACK).

BEGIN;

-- ============================================================================
-- B + B-H3 · curso_duplicar_preventa: validar fechas + slug robusto
-- ============================================================================
CREATE OR REPLACE FUNCTION public.curso_duplicar_preventa(
  p_curso_id       uuid,
  p_titulo         text,
  p_publicar_at    timestamptz,
  p_fecha_examen   timestamptz,
  p_despublicar_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_new  uuid;
  v_base text;
  v_jur  text;
  v_slug text;
  v_n    int := 1;
BEGIN
  IF private.is_staff() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sólo gerencia puede duplicar cursos' USING ERRCODE = '42501';
  END IF;
  IF p_titulo IS NULL OR btrim(p_titulo) = '' THEN
    RAISE EXCEPTION 'El título es obligatorio' USING ERRCODE = '22023';
  END IF;
  -- B · fechas obligatorias: sin ellas el curso no auto-publica (publicar_at NULL) o el
  --     examen quedaría "disponible de inmediato" (fecha_examen NULL). Guard defensivo.
  IF p_publicar_at IS NULL OR p_fecha_examen IS NULL OR p_despublicar_at IS NULL THEN
    RAISE EXCEPTION 'Las fechas de inicio, examen y fin son obligatorias' USING ERRCODE = '22023';
  END IF;
  IF p_despublicar_at <= p_publicar_at THEN
    RAISE EXCEPTION 'La fecha de fin debe ser posterior a la de inicio' USING ERRCODE = '22023';
  END IF;
  IF p_fecha_examen < p_publicar_at THEN
    RAISE EXCEPTION 'La fecha del examen no puede ser anterior al inicio del curso' USING ERRCODE = '22023';
  END IF;

  -- 1) Clon profundo reutilizando la RPC probada (nace activo=false, sin alumnos).
  v_new := public.curso_duplicar(p_curso_id);

  -- 2) Slug único derivado del slug base (sin sufijo -copia NI año previo) + año nuevo.
  SELECT regexp_replace(regexp_replace(slug, '-copia(-[0-9]+)?$', ''), '-(19|20)[0-9]{2}$', ''),
         jurisdiccion
    INTO v_base, v_jur
    FROM public.cursos WHERE id = p_curso_id;
  v_slug := v_base || '-' || to_char(p_publicar_at, 'YYYY');
  WHILE EXISTS (SELECT 1 FROM public.cursos WHERE slug = v_slug AND id <> v_new) LOOP
    v_n := v_n + 1;
    v_slug := v_base || '-' || to_char(p_publicar_at, 'YYYY') || '-' || v_n;
  END LOOP;

  -- 3) Ajustes de preventa sobre el curso clonado.
  UPDATE public.cursos SET
    titulo                  = btrim(p_titulo),
    slug                    = v_slug,
    banner_url              = NULL,
    programa_url            = NULL,
    enlace_titulo           = NULL,
    enlace_descripcion      = NULL,
    enlace_url              = NULL,
    publicar_at             = p_publicar_at,
    despublicar_at          = p_despublicar_at,
    visibilidad_auto_at     = NULL,
    publicado_notificado_at = NULL,
    jurisdiccion            = v_jur,
    activo                  = false
  WHERE id = v_new;

  -- 4) Sin videos: las clases se graban nuevas este año.
  UPDATE public.curso_clases SET youtube_url = NULL
   WHERE modulo_id IN (SELECT id FROM public.curso_modulos WHERE curso_id = v_new);

  -- 5) Examen "candado": habilitación futura (fecha NULL = "disponible ya", evitado).
  --    Nota (auditoría A-C): colapsa todo curso_examenes del clon a la misma fecha; hoy
  --    el curso tiene un único examen integrador. Si a futuro hubiera quizzes por módulo,
  --    acotar este UPDATE al examen integrador.
  UPDATE public.curso_examenes
     SET fecha_habilitacion = p_fecha_examen,
         fecha_cierre       = NULL
   WHERE curso_id = v_new;

  RETURN v_new;
END $fn$;

REVOKE ALL ON FUNCTION public.curso_duplicar_preventa(uuid, text, timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.curso_duplicar_preventa(uuid, text, timestamptz, timestamptz, timestamptz) TO authenticated;

-- ============================================================================
-- B-H2 · El trigger-fn no debe tener EXECUTE para anon/authenticated (R6).
--        Lo ejecuta el trigger, no un cliente; revocar no lo rompe.
-- ============================================================================
REVOKE ALL ON FUNCTION public.curso_matricula_bienvenida() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- B-H1 · Dropear la RPC muerta curso_matricular (deprecated, 0 callers, 0 deps).
--        Evita el riesgo latente de doble-mail sobre cursos de preventa.
-- ============================================================================
DROP FUNCTION IF EXISTS public.curso_matricular(uuid, uuid, uuid);

COMMIT;
