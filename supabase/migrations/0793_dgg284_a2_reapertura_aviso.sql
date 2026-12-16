-- 0793 · DGG-284 Fase A2 — aviso automático de reapertura + visibilidad de interesados en gerencia.
--
-- Cuando un formulario pausado vuelve a quedar ABIERTO y ALCANZABLE (modo_proximamente=false
-- + activo + público), hay que avisar por email a TODOS los interesados que dejaron su mail en
-- la pantalla "próximamente" y todavía no fueron avisados (avisado_at IS NULL), y marcarlos.
--
-- Parte A   — función trigger formulario_reapertura_avisar() + trigger. SECURITY DEFINER
--   OBLIGATORIO porque: (1) `encolar_email` tiene EXECUTE revocado de authenticated/PUBLIC
--   (E-GG-150 / mig 0378) → sólo corre como owner; y (2) escribe en formulario_interesados.
--   El trigger dispara en la TRANSICIÓN hacia "abierto+alcanzable" (no sólo al apagar el modo):
--   así, si el gerente pausó → desactivó → apagó el modo, los interesados NO quedan varados;
--   reciben el aviso en cuanto el form vuelve a activo+público (E-GG-347 GAP #4).
-- Parte A-bis — re-arma `formulario_interes_registrar` (A1): al RE-anotarse un interesado que ya
--   había sido avisado (caso curso anual: se pausa de nuevo la edición siguiente), el ON CONFLICT
--   ahora resetea avisado_at=NULL para que vuelva a recibir el aviso en la próxima reapertura
--   (E-GG-347 GAP #3). Seguro: re-anotarse sólo es posible con modo_proximamente=true.
-- Parte B   — plantilla de email formulario-inscripcion-abierta (hereda base, body_text PROPIO — C#1).
-- Parte C   — RPC formulario_interesados_conteos() (SECDEF, gate is_staff) para los contadores por
--   formulario en la grilla de gerencia (universo completo, R19).
--
-- Reglas: R16 (DROP+CREATE / sin overloads), R17 (trigger→SECDEF), R18 (smoke e2e real), R6 (GRANTs).
-- Aditivo y reversible.

BEGIN;

-- ============================================================================
-- Parte A · trigger de aviso de reapertura
-- ============================================================================
CREATE OR REPLACE FUNCTION public.formulario_reapertura_avisar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  r record;
BEGIN
  -- Avisar sólo cuando el form queda realmente ABIERTO y ALCANZABLE. El WHEN del trigger acota
  -- a la transición hacia ese estado; este IF es la red defensiva (y cubre el caso de recrear
  -- el trigger sin WHEN: el filtro avisado_at IS NULL lo hace idempotente igual).
  IF NEW.modo_proximamente = false AND NEW.activo = true AND NEW.publico = true THEN
    FOR r IN
      SELECT id, email, nombre
        FROM public.formulario_interesados
        WHERE formulario_id = NEW.id AND avisado_at IS NULL
        ORDER BY created_at
    LOOP
      BEGIN
        PERFORM public.encolar_email(
          'formulario-inscripcion-abierta',
          r.email,
          COALESCE(initcap(r.nombre), split_part(r.email, '@', 1)),
          jsonb_build_object(
            'curso', NEW.titulo,
            'url',   'https://www.gestionglobal.ar/formulario/' || NEW.slug),
          NULL, NULL, 'formulario_interesados', r.id, 5::smallint
        );
        UPDATE public.formulario_interesados SET avisado_at = now() WHERE id = r.id;
      EXCEPTION WHEN OTHERS THEN
        -- best-effort: un fallo de un interesado no aborta la reapertura ni los demás avisos.
        -- avisado_at NO se marca si encolar_email falló (va antes, mismo savepoint) → reintento
        -- natural en la próxima transición a abierto+alcanzable.
        RAISE WARNING 'formulario_reapertura_avisar: fallo para % (%): %', r.id, r.email, SQLERRM;
      END;
    END LOOP;
  END IF;
  RETURN NEW;
END $fn$;

COMMENT ON FUNCTION public.formulario_reapertura_avisar() IS
  'DGG-284 A2 · Al quedar un formulario abierto+alcanzable (modo=false, activo, público), encola el aviso "inscripciones abiertas" a los interesados pendientes y los marca avisado_at. SECURITY DEFINER: encolar_email tiene EXECUTE revocado de authenticated (E-GG-150), corre como owner; además escribe en formulario_interesados.';

DROP TRIGGER IF EXISTS trg_formulario_reapertura_avisar ON public.formularios;
CREATE TRIGGER trg_formulario_reapertura_avisar
  AFTER UPDATE ON public.formularios
  FOR EACH ROW
  WHEN (
    NEW.modo_proximamente = false AND NEW.activo = true AND NEW.publico = true
    AND (OLD.modo_proximamente = true OR OLD.activo = false OR OLD.publico = false)
  )
  EXECUTE FUNCTION public.formulario_reapertura_avisar();

-- ============================================================================
-- Parte A-bis · re-arma el interesado recurrente (E-GG-347 GAP #3)
-- ============================================================================
-- Caso: curso anual que se pausa cada fin de año. Un interesado avisado en la edición N se
-- re-anota para la edición N+1 (misma fila por UNIQUE (formulario_id, lower(email))). Sin este
-- reset, el trigger lo filtra por avisado_at IS NOT NULL y nunca se le avisa la nueva apertura.
CREATE OR REPLACE FUNCTION public.formulario_interes_registrar(
  p_slug text, p_email text, p_nombre text DEFAULT NULL, p_telefono text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_form   public.formularios%ROWTYPE;
  v_email  text := lower(btrim(coalesce(p_email, ''), E' \t\n\r'));
  v_nombre text := nullif(btrim(coalesce(p_nombre, '')), '');
  v_tel    text := nullif(btrim(coalesce(p_telefono, '')), '');
  v_id     uuid;
  v_nuevo  boolean;
BEGIN
  IF v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
    RAISE EXCEPTION 'Email inválido' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_form
    FROM public.formularios
    WHERE slug = p_slug AND activo = true AND publico = true AND modo_proximamente = true
    LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El formulario no está aceptando interesados' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.formulario_interesados (formulario_id, email, nombre, telefono, origen)
  VALUES (v_form.id, v_email, v_nombre, v_tel, 'proximamente')
  ON CONFLICT (formulario_id, lower(email)) DO UPDATE
     SET nombre     = COALESCE(EXCLUDED.nombre,   public.formulario_interesados.nombre),
         telefono   = COALESCE(EXCLUDED.telefono, public.formulario_interesados.telefono),
         -- E-GG-347 GAP #3: re-anotarse re-arma el aviso de la próxima reapertura.
         avisado_at = NULL
  RETURNING id, (xmax = 0) INTO v_id, v_nuevo;

  IF v_nuevo THEN
    BEGIN
      PERFORM public.encolar_email(
        'formulario-interes-confirmado',
        v_email,
        COALESCE(initcap(v_nombre), split_part(v_email, '@', 1)),
        jsonb_build_object('curso', v_form.titulo),
        NULL, NULL, 'formulario_interesados', v_id, 5::smallint
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'formulario_interes_registrar: encolar_email falló para % (%): %', v_id, v_email, SQLERRM;
    END;
  END IF;
END $fn$;

-- ============================================================================
-- Parte B · plantilla de email: inscripciones abiertas
-- ============================================================================
INSERT INTO public.email_templates (
  slug, nombre, asunto, kicker, titulo_visual, color_acento, mostrar_logo, firma,
  cuerpo_html_visual, body_html, body_text, cta_text, cta_url, variables,
  incluir_tabla_envio, layout_version, from_casilla, reply_to, descripcion, activo
)
SELECT
  'formulario-inscripcion-abierta',
  'Formularios · Inscripciones abiertas (reapertura)',
  '¡Abrieron las inscripciones! · {{curso}}',
  'YA PODÉS INSCRIBIRTE',
  '¡Abrieron las inscripciones!',
  '#009ECA',
  true,
  firma,
  $gg$<p style="margin:0 0 14px;color:#1e293b;">¡Buenas noticias! Ya están <strong>abiertas las inscripciones</strong> para <strong>{{curso}}</strong>.</p><p style="margin:0 0 14px;background:#E7F1F9;border-left:4px solid #009ECA;border-radius:8px;padding:12px 14px;color:#0B1F33;">Nos dejaste tu correo para avisarte — así que te escribimos primero. Hacé clic en el botón de abajo para completar tu inscripción.</p><p style="margin:0;color:#1e293b;">¡Te esperamos! 💪</p>$gg$,
  $gg$<h2>Abrieron las inscripciones</h2><p>Ya podés inscribirte a {{curso}}: {{url}}</p>$gg$,
  $gg$¡Abrieron las inscripciones de {{curso}}! Nos dejaste tu correo para avisarte, así que te escribimos primero. Completá tu inscripción desde este enlace: {{url}} — Gestión Global$gg$,
  'Inscribirme ahora',
  '{{url}}',
  '["curso","url"]'::jsonb,
  false,
  'manaxer-v1',
  from_casilla,
  reply_to,
  'DGG-284 A2 · Aviso automático al reabrir las inscripciones de un formulario que estuvo en modo próximamente.',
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
  body_text          = EXCLUDED.body_text,
  cta_text           = EXCLUDED.cta_text,
  cta_url            = EXCLUDED.cta_url,
  variables          = EXCLUDED.variables,
  descripcion        = EXCLUDED.descripcion,
  activo             = true,
  updated_at         = now();

-- ============================================================================
-- Parte C · RPC de contadores de interesados por formulario (grilla de gerencia)
-- ============================================================================
DROP FUNCTION IF EXISTS public.formulario_interesados_conteos();
CREATE FUNCTION public.formulario_interesados_conteos()
RETURNS TABLE (formulario_id uuid, total bigint, pendientes bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT fi.formulario_id,
           count(*)                                        AS total,
           count(*) FILTER (WHERE fi.avisado_at IS NULL)   AS pendientes
    FROM public.formulario_interesados fi
    GROUP BY fi.formulario_id;
END $fn$;

REVOKE ALL ON FUNCTION public.formulario_interesados_conteos() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.formulario_interesados_conteos() TO authenticated;

COMMENT ON FUNCTION public.formulario_interesados_conteos() IS
  'DGG-284 A2 · Contadores (total + pendientes de avisar) de interesados por formulario, para la grilla de gerencia. SECDEF + gate is_staff.';

COMMIT;
