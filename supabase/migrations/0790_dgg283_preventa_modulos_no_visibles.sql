-- DGG-283 (B2) · En las duplicaciones para preventa, las asignaturas (módulos)
-- se cargan completas pero NO visibles para el alumno. La visibilidad es una
-- opción que el gerente va activando una a una (control por módulo ya existente
-- en ContenidoTab · PublicacionEditor) a medida que el curso avanza.
--
-- Causa del ajuste: `curso_duplicar` copia `curso_modulos.publicado` tal cual del
-- curso base (todos `true`), así que la preventa 2027 nació con las 19 asignaturas
-- visibles. Acá (1) extendemos `curso_duplicar_preventa` para dejarlas en
-- `publicado=false`, y (2) hacemos el backfill del curso 2027 ya creado.
--
-- Reglas: R16 (la firma NO cambia → CREATE OR REPLACE es seguro, sin overload);
-- R18 (esta mig toca el cuerpo de una RPC → smoke e2e real en el cierre §6);
-- R17 n/a (la RPC ya es SECURITY DEFINER, no es un trigger sobre tabla RLS).

CREATE OR REPLACE FUNCTION public.curso_duplicar_preventa(
  p_curso_id       uuid,
  p_titulo         text,
  p_publicar_at    timestamptz,
  p_fecha_examen   timestamptz,
  p_despublicar_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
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
  IF p_publicar_at IS NULL OR p_fecha_examen IS NULL OR p_despublicar_at IS NULL THEN
    RAISE EXCEPTION 'Las fechas de inicio, examen y fin son obligatorias' USING ERRCODE = '22023';
  END IF;
  IF p_despublicar_at <= p_publicar_at THEN
    RAISE EXCEPTION 'La fecha de fin debe ser posterior a la de inicio' USING ERRCODE = '22023';
  END IF;
  IF p_fecha_examen < p_publicar_at THEN
    RAISE EXCEPTION 'La fecha del examen no puede ser anterior al inicio del curso' USING ERRCODE = '22023';
  END IF;

  v_new := public.curso_duplicar(p_curso_id);

  SELECT regexp_replace(regexp_replace(slug, '-copia(-[0-9]+)?$', ''), '-(19|20)[0-9]{2}$', ''),
         jurisdiccion
    INTO v_base, v_jur
    FROM public.cursos WHERE id = p_curso_id;
  v_slug := v_base || '-' || to_char(p_publicar_at, 'YYYY');
  WHILE EXISTS (SELECT 1 FROM public.cursos WHERE slug = v_slug AND id <> v_new) LOOP
    v_n := v_n + 1;
    v_slug := v_base || '-' || to_char(p_publicar_at, 'YYYY') || '-' || v_n;
  END LOOP;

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

  UPDATE public.curso_clases SET youtube_url = NULL
   WHERE modulo_id IN (SELECT id FROM public.curso_modulos WHERE curso_id = v_new);

  -- DGG-283 (B2) · Asignaturas cargadas pero NO visibles: el gerente las publica
  -- una a una desde el editor del curso a medida que avanza el cursado.
  UPDATE public.curso_modulos SET publicado = false WHERE curso_id = v_new;

  UPDATE public.curso_examenes
     SET fecha_habilitacion = p_fecha_examen,
         fecha_cierre       = NULL
   WHERE curso_id = v_new;

  RETURN v_new;
END $function$;

-- Backfill del curso 2027 ya creado (targeteado por slug, no por UUID generado).
UPDATE public.curso_modulos
   SET publicado = false
 WHERE curso_id IN (
   SELECT id FROM public.cursos WHERE slug = 'formacion-inicial-administradores-2027'
 );
