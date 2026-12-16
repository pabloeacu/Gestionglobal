-- 0788 · DGG-283 — "Duplicar para preventa" (pedido de Pablo).
-- Objetivo: clonar un curso para abrir su PREVENTA del año siguiente: esqueleto
-- íntegro (módulos, clases, examen, condiciones, bibliografía, material, encuesta,
-- docentes) PERO sin los videos (las clases se graban nuevas), sin banner, con el
-- examen "candado" (habilitación futura) y auto-publicación por fecha. Los alumnos
-- se matriculan ya (estado no_visible es matriculable — DGG-115) pero no entran
-- hasta que el cron lo publica en `publicar_at` (DGG-116).
--
-- Parte A — RPC `curso_duplicar_preventa`: reusa la `curso_duplicar` probada (0233)
--   y aplica los ajustes de preventa. NO toca el botón "Duplicar" existente.
-- Parte B — Mails de preventa (los dos que pidió Pablo):
--   (B1) plantilla nueva `curso-preventa-confirmada`: al matricularse en un curso en
--        preventa, "inscripción confirmada, te avisamos cuando abra" (SIN "ya tenés
--        acceso", SIN tutorial — todavía no puede entrar).
--   (B2) `campus-curso-publicado` (día de apertura, cron gg_cursos_publicados_notificar):
--        se le AGREGA la Guía del Alumno (tutorial PDF) — así el alumno lo recibe
--        cuando realmente puede usarlo.
--   (B3) trigger `curso_matricula_bienvenida`: bifurca según el estado del curso —
--        preventa (no_visible) → B1; publicado/finalizado → `curso-inscripcion-confirmada`
--        de siempre (cursos normales NO cambian).
--
-- Reglas: R16 (RPC nueva, sin overloads), R17 (trigger SECURITY DEFINER, ya lo es),
-- R18 (smoke e2e de la RPC al cierre). Todo aditivo y reversible.

BEGIN;

-- ============================================================================
-- Parte A · RPC curso_duplicar_preventa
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

  -- 1) Clon profundo reutilizando la RPC probada (nace activo=false, sin alumnos,
  --    sin matrículas/progreso/certificados/pagos). Copia títulos, módulos, clases,
  --    examen completo, condiciones, bibliografía, material y encuesta.
  v_new := public.curso_duplicar(p_curso_id);

  -- 2) Slug único derivado del slug base (sin sufijo -copia) + año de publicación.
  SELECT regexp_replace(slug, '-copia(-[0-9]+)?$', ''), jurisdiccion
    INTO v_base, v_jur
    FROM public.cursos WHERE id = p_curso_id;
  v_slug := v_base || '-' || COALESCE(to_char(p_publicar_at, 'YYYY'), 'preventa');
  WHILE EXISTS (SELECT 1 FROM public.cursos WHERE slug = v_slug AND id <> v_new) LOOP
    v_n := v_n + 1;
    v_slug := v_base || '-' || COALESCE(to_char(p_publicar_at, 'YYYY'), 'preventa') || '-' || v_n;
  END LOOP;

  -- 3) Ajustes de preventa sobre el curso clonado.
  UPDATE public.cursos SET
    titulo                  = btrim(p_titulo),
    slug                    = v_slug,
    banner_url              = NULL,           -- sin banner (se sube después, opcional)
    programa_url            = NULL,           -- se resube el programa del año nuevo
    enlace_titulo           = NULL,           -- sala de clases: se crea de nuevo
    enlace_descripcion      = NULL,
    enlace_url              = NULL,
    publicar_at             = p_publicar_at,  -- el cron gg_cursos_visibilizar_por_fecha lo tilda ese día
    despublicar_at          = p_despublicar_at,
    visibilidad_auto_at     = NULL,           -- NULL = el cron aún puede auto-visibilizarlo
    publicado_notificado_at = NULL,           -- NULL = el aviso de apertura aún puede dispararse
    jurisdiccion            = v_jur,          -- curso_duplicar la pierde; la necesita el circuito RPAC
    activo                  = false           -- No visible = matriculable, sin acceso al contenido
  WHERE id = v_new;

  -- 4) Sin videos: las clases se graban nuevas este año. Se conserva la estructura
  --    (títulos, orden, descripción, material), sólo se vacía el enlace de YouTube.
  UPDATE public.curso_clases SET youtube_url = NULL
   WHERE modulo_id IN (SELECT id FROM public.curso_modulos WHERE curso_id = v_new);

  -- 5) Examen "candado": habilitación futura → NO queda disponible al publicarse el
  --    curso (OJO: fecha NULL significaría "disponible de inmediato"). Cierre abierto
  --    (chk_examen_ventana admite cierre NULL). Gerencia pone la fecha real después.
  UPDATE public.curso_examenes
     SET fecha_habilitacion = p_fecha_examen,
         fecha_cierre       = NULL
   WHERE curso_id = v_new;

  RETURN v_new;
END $fn$;

REVOKE ALL ON FUNCTION public.curso_duplicar_preventa(uuid, text, timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.curso_duplicar_preventa(uuid, text, timestamptz, timestamptz, timestamptz) TO authenticated;

COMMENT ON FUNCTION public.curso_duplicar_preventa(uuid, text, timestamptz, timestamptz, timestamptz)
  IS 'DGG-283 · Clona un curso para preventa: deep clone (curso_duplicar) + sin videos + sin banner + título/slug/fechas + examen candado + jurisdicción. Nace activo=false (matriculable, sin acceso) y auto-publica en publicar_at.';

-- ============================================================================
-- Parte B1 · Plantilla nueva: inscripción a preventa confirmada
-- Copia las columnas base (from_casilla/reply_to/firma/body_text) de una plantilla
-- campus conocida para no omitir ningún NOT NULL, y overridea el contenido.
-- ============================================================================
INSERT INTO public.email_templates (
  slug, nombre, asunto, kicker, titulo_visual, color_acento, mostrar_logo, firma,
  cuerpo_html_visual, body_html, body_text, cta_text, cta_url, variables,
  incluir_tabla_envio, layout_version, from_casilla, reply_to, descripcion, activo
)
SELECT
  'curso-preventa-confirmada',
  'Campus · Inscripción a preventa confirmada',
  'Inscripción confirmada · {{nombre_curso}}',
  'INSCRIPCIÓN CONFIRMADA',
  '¡Reservamos tu lugar, {{nombre}}!',
  '#009ECA',
  true,
  firma,
  $gg$<p style="margin:0 0 14px;color:#1e293b;">Hola <strong>{{nombre}}</strong>, ¡confirmamos tu inscripción a <strong>{{nombre_curso}}</strong>! Ya tenés tu lugar reservado. 🎉</p><p style="margin:0 0 14px;background:#E7F1F9;border-left:4px solid #009ECA;border-radius:8px;padding:12px 14px;color:#0B1F33;">El campus todavía <strong>no está abierto</strong>: estamos preparando todo para el inicio. <strong>Apenas se habilite te vamos a avisar por este mismo medio</strong>, con el acceso y la Guía del Alumno para arrancar.</p><p style="margin:0;color:#1e293b;">Apertura prevista del campus: <strong>{{fecha_inicio}}</strong>. ¡Nos vemos ahí! 💪</p>$gg$,
  $gg$<h2>Inscripción confirmada</h2><p>Hola {{nombre}}, confirmamos tu inscripción a {{nombre_curso}}. El campus todavía no está abierto: apenas se habilite te avisamos por este mismo medio con el acceso y la Guía del Alumno. Apertura prevista: {{fecha_inicio}}.</p>$gg$,
  body_text,
  'Conocé Gestión Global',
  'https://www.gestionglobal.ar',
  '["nombre","nombre_curso","fecha_inicio"]'::jsonb,
  false,
  'manaxer-v1',
  from_casilla,
  reply_to,
  'DGG-283 · Preventa: confirma la inscripción cuando el curso aún está no_visible (sin acceso). El aviso de apertura lo manda gg_cursos_publicados_notificar.',
  true
FROM public.email_templates WHERE slug = 'curso-inscripcion-confirmada'
ON CONFLICT (slug) DO UPDATE SET
  nombre             = EXCLUDED.nombre,
  asunto             = EXCLUDED.asunto,
  kicker             = EXCLUDED.kicker,
  titulo_visual      = EXCLUDED.titulo_visual,
  color_acento       = EXCLUDED.color_acento,
  cuerpo_html_visual = EXCLUDED.cuerpo_html_visual,
  body_html          = EXCLUDED.body_html,
  cta_text           = EXCLUDED.cta_text,
  cta_url            = EXCLUDED.cta_url,
  variables          = EXCLUDED.variables,
  descripcion        = EXCLUDED.descripcion,
  activo             = true,
  updated_at         = now();

-- ============================================================================
-- Parte B2 · campus-curso-publicado (día de apertura) + Guía del Alumno (tutorial)
-- ============================================================================
UPDATE public.email_templates SET
  cuerpo_html_visual = $gg$<p style="margin:0 0 12px;color:#1e293b;">El contenido de <strong>«{{curso_titulo}}»</strong> ya está habilitado en tu campus. Tu matrícula estaba lista — ahora también lo está el curso. 🎉</p><p style="margin:0 0 12px;background:#ecfeff;border-left:4px solid #0891b2;border-radius:8px;padding:12px 14px;color:#0e7490;">Entrá al portal, abrí la sección <strong>Campus</strong> y vas a encontrar tus clases, materiales y todo lo necesario para arrancar.</p><p style="margin:0 0 10px;color:#1e293b;">Y para arrancar con el pie derecho, descargá la <strong>Guía del Alumno</strong> (1 minuto): cómo cursar, asistir a las clases en vivo, descargar el material y obtener tu certificado.</p><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:2px 0 6px;"><tr><td><a href="https://kaoyhkebnidzqjixvchh.supabase.co/storage/v1/object/public/campus-media/tutorial-alumno/guia-del-alumno.pdf" target="_blank" rel="noopener" style="display:inline-block;background:#E7F1F9;border:1px solid #009ECA;border-radius:8px;padding:11px 20px;font-size:14px;font-weight:700;color:#0B1F33;text-decoration:none;">📘 Descargar la Guía del Alumno (PDF)</a></td></tr></table><p style="margin:10px 0 0;color:#1e293b;">Te esperamos — ¡buen comienzo! 💪</p>$gg$,
  updated_at = now()
WHERE slug = 'campus-curso-publicado';

-- ============================================================================
-- Parte B3 · Trigger de bienvenida: bifurca preventa vs curso publicado
-- ============================================================================
CREATE OR REPLACE FUNCTION public.curso_matricula_bienvenida()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_email  text; v_nombre text; v_curso text;
  v_activo boolean; v_pub timestamptz; v_despub timestamptz;
  v_estado text; v_template text; v_vars jsonb; v_fecha_inicio text;
BEGIN
  SELECT u.email, COALESCE(NULLIF(btrim(p.full_name), ''), split_part(u.email, '@', 1))
    INTO v_email, v_nombre
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE p.id = NEW.profile_id;

  SELECT c.titulo, c.activo, c.publicar_at, c.despublicar_at
    INTO v_curso, v_activo, v_pub, v_despub
    FROM public.cursos c WHERE c.id = NEW.curso_id;

  -- Sin email real → no se puede avisar (no bloquea la matrícula).
  IF v_email IS NULL OR btrim(v_email) = '' OR v_email ILIKE '%@padron.invalid' THEN
    RETURN NEW;
  END IF;

  -- DGG-283: ¿el curso está en PREVENTA (no_visible)? Entonces el alumno NO puede
  -- entrar todavía → mail de "inscripción confirmada, te avisamos cuando abra".
  v_estado := private.curso_estado_publicacion(v_activo, v_pub, v_despub);

  IF v_estado = 'no_visible' THEN
    v_fecha_inicio := COALESCE(
      to_char((v_pub AT TIME ZONE 'America/Argentina/Buenos_Aires'), 'DD/MM/YYYY'),
      'a confirmar');
    v_template := 'curso-preventa-confirmada';
    v_vars := jsonb_build_object(
      'nombre', v_nombre,
      'nombre_curso', COALESCE(v_curso, 'tu curso'),
      'fecha_inicio', v_fecha_inicio);
  ELSE
    -- Curso publicado/finalizado: acceso inmediato (comportamiento de siempre).
    v_template := 'curso-inscripcion-confirmada';
    v_vars := jsonb_build_object(
      'nombre', v_nombre,
      'nombre_curso', COALESCE(v_curso, 'tu curso'));
  END IF;

  -- El encolado NUNCA debe tumbar la matriculación: cualquier error se traga con WARNING.
  BEGIN
    PERFORM public.encolar_email(
      v_template,
      lower(btrim(v_email)),
      initcap(v_nombre),
      v_vars,
      NEW.administracion_id, NULL, 'curso_matriculas', NEW.id, 5::smallint
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'curso_matricula_bienvenida: encolar_email falló para matrícula % (%): %', NEW.id, v_email, SQLERRM;
  END;

  RETURN NEW;
END $fn$;

COMMIT;
