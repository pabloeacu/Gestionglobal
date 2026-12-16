-- 0791 · DGG-284 — "Modo próximamente" para formularios + captación de interesados (Fase A1).
-- Objetivo: poder PAUSAR las inscripciones de un formulario (sin desactivarlo) mostrando una
-- página pública "próximamente" branded con captura de email, y guardar a los interesados para
-- avisarles cuando se reabra (el aviso automático al reabrir va en la Fase A2).
--
-- Caso: los cursos de ACTUALIZACIÓN RPAC (curso-actualizacion) y RPA-CABA
-- (curso-actualizacion-caba) se pausan a fin de año; queremos que quien entre vea "en breve
-- abrimos inscripciones" y pueda dejar su mail, en vez de un formulario abierto o un
-- "Formulario no encontrado".
--
-- Parte A — 3 columnas en formularios (aditivas, con default): modo_proximamente + copy opcional.
-- Parte B — tabla formulario_interesados (prospecto de aviso) con RLS + GRANT (R2/R6).
-- Parte C — RPC pública formulario_interes_registrar (SECURITY DEFINER): valida que el form esté
--   en modo_proximamente, hace upsert idempotente del interesado y encola el mail de confirmación.
-- Parte D — plantilla de email formulario-interes-confirmado (hereda base de una campus conocida).
--
-- Reglas: R2 (RLS), R6 (GRANT explícito), R16 (RPC nueva → DROP+CREATE, sin overloads),
-- R17 (la RPC escribe vía encolar_email en email_queue → SECURITY DEFINER), R18 (smoke e2e).
-- Todo aditivo y reversible.

BEGIN;

-- ============================================================================
-- Parte A · columnas de modo próximamente en formularios
-- ============================================================================
ALTER TABLE public.formularios
  ADD COLUMN IF NOT EXISTS modo_proximamente   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS proximamente_titulo text,
  ADD COLUMN IF NOT EXISTS proximamente_cuerpo text;

COMMENT ON COLUMN public.formularios.modo_proximamente IS
  'DGG-284 · Si true, el formulario sigue activo pero su página pública muestra "próximamente" con captura de interesados en vez del form. Independiente de activo.';
COMMENT ON COLUMN public.formularios.proximamente_titulo IS
  'DGG-284 · Título opcional de la pantalla próximamente (NULL = copy por defecto del front).';
COMMENT ON COLUMN public.formularios.proximamente_cuerpo IS
  'DGG-284 · Cuerpo opcional de la pantalla próximamente (NULL = copy por defecto del front).';

-- ============================================================================
-- Parte B · tabla de interesados (prospecto de aviso)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.formulario_interesados (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  formulario_id uuid NOT NULL REFERENCES public.formularios(id) ON DELETE CASCADE,
  email         text NOT NULL,
  nombre        text,
  telefono      text,
  origen        text NOT NULL DEFAULT 'proximamente',
  avisado_at    timestamptz,       -- Fase A2: cuándo se le avisó que reabrieron las inscripciones
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Dedup case-insensitive por (formulario, email): un interesado = una fila por formulario.
CREATE UNIQUE INDEX IF NOT EXISTS formulario_interesados_form_email_uk
  ON public.formulario_interesados (formulario_id, lower(email));
-- Índice de FK (R11: Postgres NO crea índices de FK).
CREATE INDEX IF NOT EXISTS formulario_interesados_formulario_id_idx
  ON public.formulario_interesados (formulario_id);
-- Fan-out del aviso de reapertura (Fase A2): interesados sin avisar por formulario.
CREATE INDEX IF NOT EXISTS formulario_interesados_pendientes_idx
  ON public.formulario_interesados (formulario_id) WHERE avisado_at IS NULL;

ALTER TABLE public.formulario_interesados ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.formulario_interesados TO authenticated;
-- (anon NO: la captura pública entra por la RPC SECURITY DEFINER, no por INSERT directo.)
-- §6 B#5: revocar explícito los DEFAULT PRIVILEGES que Supabase otorga a anon/PUBLIC en
-- tablas nuevas (defensa en profundidad: hoy la RLS staff-only ya bloquea, pero si mañana
-- alguien agrega una policy permisiva o desactiva RLS, el grant a anon no debe quedar vivo).
REVOKE ALL ON public.formulario_interesados FROM anon, PUBLIC;

-- Sólo gerencia ve/gestiona los interesados.
DROP POLICY IF EXISTS formulario_interesados_staff ON public.formulario_interesados;
CREATE POLICY formulario_interesados_staff ON public.formulario_interesados
  FOR ALL TO authenticated
  USING (private.is_staff())
  WITH CHECK (private.is_staff());

COMMENT ON TABLE public.formulario_interesados IS
  'DGG-284 · Personas que dejaron su email en la pantalla "próximamente" de un formulario pausado, para avisarles cuando reabran las inscripciones.';

-- ============================================================================
-- Parte C · RPC pública: registrar interés (captura de email)
-- ============================================================================
DROP FUNCTION IF EXISTS public.formulario_interes_registrar(text, text, text, text);
CREATE FUNCTION public.formulario_interes_registrar(
  p_slug     text,
  p_email    text,
  p_nombre   text DEFAULT NULL,
  p_telefono text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_form   public.formularios%ROWTYPE;
  v_email  text := lower(btrim(coalesce(p_email, ''), E' \t\n\r'));  -- §6 A#2: trim space/tab/nl/cr
  v_nombre text := nullif(btrim(coalesce(p_nombre, '')), '');
  v_tel    text := nullif(btrim(coalesce(p_telefono, '')), '');
  v_id     uuid;
  v_nuevo  boolean;
BEGIN
  -- Validación de email básica (defensa en profundidad; el front ya valida).
  IF v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
    RAISE EXCEPTION 'Email inválido' USING ERRCODE = '22023';
  END IF;

  -- El form debe existir, estar activo, ser público y estar EN modo próximamente. §6 A#5/B#4:
  -- incluimos activo=true para alinear con lo que la pantalla pública realmente muestra
  -- (getFormularioPorSlug + RLS anon exigen activo=true) — no capturar interesados en estados
  -- en los que la pantalla no debería verse.
  SELECT * INTO v_form
    FROM public.formularios
    WHERE slug = p_slug AND activo = true AND publico = true AND modo_proximamente = true
    LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El formulario no está aceptando interesados' USING ERRCODE = '22023';
  END IF;

  -- Upsert idempotente; (xmax = 0) distingue el INSERT real del UPDATE por conflicto de forma
  -- ATÓMICA. §6 B#6: el pre-SELECT separado permitía que dos submits concurrentes del mismo
  -- email vieran ambos "no existe" y encolaran DOS confirmaciones; con RETURNING (xmax=0) sólo
  -- el que realmente insertó marca v_nuevo=true.
  INSERT INTO public.formulario_interesados (formulario_id, email, nombre, telefono, origen)
  VALUES (v_form.id, v_email, v_nombre, v_tel, 'proximamente')
  ON CONFLICT (formulario_id, lower(email)) DO UPDATE
     SET nombre   = COALESCE(EXCLUDED.nombre,   public.formulario_interesados.nombre),
         telefono = COALESCE(EXCLUDED.telefono, public.formulario_interesados.telefono)
  RETURNING id, (xmax = 0) INTO v_id, v_nuevo;

  -- Mail de confirmación SÓLO en el alta nueva (no spamear reintentos). admin_id = NULL:
  -- es un prospecto sin administración; evita el assert_administracion_access (E-GG-325).
  IF v_nuevo THEN
    BEGIN
      -- §6 A#9/C#3: la plantilla NO usa {{nombre}} (el nombre es opcional y la mayoría de altas
      -- no lo traen → "Hola Hola"); sólo pasamos {{curso}}. to_nombre cae al local-part del email
      -- si no hay nombre (display del sobre), nunca al literal "Hola".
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

REVOKE ALL ON FUNCTION public.formulario_interes_registrar(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.formulario_interes_registrar(text, text, text, text) TO anon, authenticated;

COMMENT ON FUNCTION public.formulario_interes_registrar(text, text, text, text) IS
  'DGG-284 · Público: registra un interesado en un formulario en modo próximamente + encola confirmación. Idempotente por (form,email).';

-- ============================================================================
-- Parte D · plantilla de email: interés registrado (confirmación)
-- Hereda las columnas base (firma/from_casilla/reply_to/body_text) de una plantilla
-- campus conocida para no omitir ningún NOT NULL, y overridea el contenido.
-- ============================================================================
INSERT INTO public.email_templates (
  slug, nombre, asunto, kicker, titulo_visual, color_acento, mostrar_logo, firma,
  cuerpo_html_visual, body_html, body_text, cta_text, cta_url, variables,
  incluir_tabla_envio, layout_version, from_casilla, reply_to, descripcion, activo
)
SELECT
  'formulario-interes-confirmado',
  'Formularios · Interés registrado (próximamente)',
  'Te avisamos cuando abran las inscripciones · {{curso}}',
  'TE ANOTAMOS',
  '¡Gracias por tu interés!',
  '#009ECA',
  true,
  firma,
  $gg$<p style="margin:0 0 14px;color:#1e293b;">¡Hola! Gracias por dejarnos tu contacto para <strong>{{curso}}</strong>.</p><p style="margin:0 0 14px;background:#E7F1F9;border-left:4px solid #009ECA;border-radius:8px;padding:12px 14px;color:#0B1F33;">Las inscripciones todavía <strong>no están abiertas</strong>. Apenas se habiliten, <strong>vas a ser de los primeros en enterarte</strong>: te vamos a escribir a este mismo correo con el enlace para inscribirte.</p><p style="margin:0;color:#1e293b;">No tenés que hacer nada más por ahora. ¡Gracias por tu interés! 💪</p>$gg$,
  $gg$<h2>Te anotamos</h2><p>¡Hola! Gracias por tu interés en {{curso}}. Las inscripciones todavía no están abiertas; apenas se habiliten te escribimos a este correo con el enlace para inscribirte.</p>$gg$,
  -- §6 C#1: body_text PROPIO (no heredar "Inscripción al curso {{nombre_curso}} confirmada" de la
  -- plantilla base: esa parte text/plain mentía "ya estás inscripto" y usaba una var inexistente).
  $gg$¡Hola! Gracias por tu interés en {{curso}}. Las inscripciones todavía no están abiertas; apenas se habiliten te escribimos a este mismo correo con el enlace para inscribirte. — Gestión Global$gg$,
  'Conocé Gestión Global',
  'https://www.gestionglobal.ar',
  '["curso"]'::jsonb,
  false,
  'manaxer-v1',
  from_casilla,
  reply_to,
  'DGG-284 · Confirmación al dejar el email en la pantalla "próximamente" de un formulario pausado.',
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
  body_text          = EXCLUDED.body_text,   -- §6 C#2: sin esto, un re-run deja el body_text viejo
  cta_text           = EXCLUDED.cta_text,
  cta_url            = EXCLUDED.cta_url,
  variables          = EXCLUDED.variables,
  descripcion        = EXCLUDED.descripcion,
  activo             = true,
  updated_at         = now();

COMMIT;
