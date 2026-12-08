-- 0767 · E-GG-327 · "Último envío" del panel de suscriptores LexPH mentía.
-- (Renumerada de 0762/E-GG-324 por colisión con la sesión generalista: main ya
--  tenía 0762_dgg251 y E-GG-324/326 tomados — ver FRONTERA_SESIONES.md.)
--
-- Causa raíz: la columna "Último envío" del CSV de gerencia
-- (LexphSuscriptoresPage) leía lexph_suscriptores.last_email_at, pero ese
-- campo SÓLO lo setean las RPC del flujo de opt-in/bienvenida/re-opt-in
-- (migs 0657/0662/0676/0700/0701/0667), donde está documentado como el
-- "cooldown anti-abuso del reenvío" de la confirmación. El broadcast del
-- newsletter (supabase/functions/dispatch-emails) NUNCA lo toca.
-- Consecuencia: 13.137/13.146 filas con last_email_at = NULL y el CSV mostraba
-- "—" (nunca contactado) para ~11.8k suscriptores que SÍ recibieron ediciones.
--
-- Fuente real de contacto = sent_emails (to_email, enviado_at): TODO envío que
-- sale (incluido cada edición del newsletter) se registra ahí. 52 filas tienen
-- el to_email sin normalizar → el cruce con email_norm (lower(btrim)) debe
-- normalizar el to_email.
--
-- Decisión de Pablo (2026-12-01): "Último envío" significa la última EDICIÓN
-- del newsletter (plantillas lexph-newsletter%), no cualquier mail — el panel
-- mide "¿le llegó el newsletter?" y así no cuenta comprobantes/confirmaciones
-- ajenos. Opción (b): LECTURA, cero escritura (vs opción (a), que estamparía
-- now() en ~13k filas por edición con churn de realtime sobre un panel que ya
-- throttlea por eso). Arregla además, de una, todo el histórico.
--
-- Slugs reales (sent_emails): las ediciones son lexph-newsletter-e2/e3/e4… y los
-- PREVIEWS son lexph-newsletter-eN-preview (van SÓLO a la casilla de Pablo). Un
-- preview NO es "le llegó la edición a la audiencia" → se EXCLUYE con
-- NOT LIKE '%-preview'. Lo demás (lexph-bienvenida, lexph-confirmar-suscripcion,
-- lexph-reporte-diario) ya queda afuera por no empezar con lexph-newsletter.
--
-- RPC de SÓLO lectura, staff-only (R12). sent_emails es staff-select por RLS;
-- acá agrega sobre TODO el log bajo SECURITY DEFINER, así que el gate is_staff
-- es explícito y devuelve 0 filas a no-staff (sin fuga). EXPLAIN ANALYZE: ~65ms /
-- 12.960 grupos, bajo el umbral de R11. No inserta en ninguna tabla → no R17.
--
-- IMPORTANTE (PostgREST db-max-rows=1000): devuelve ~12.960 filas, pero el API
-- las corta en 1000 por request → el front DEBE paginar por .range() hasta
-- agotar (getUltimoEnvioNewsletter). Por eso el ORDER BY determinista de abajo.

-- R16: firma nueva; DROP preventivo para no dejar overloads si se re-corre.
DROP FUNCTION IF EXISTS public.lexph_ultimo_envio_newsletter();

CREATE FUNCTION public.lexph_ultimo_envio_newsletter()
RETURNS TABLE(email_norm text, ultimo_envio_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = 'public', 'pg_temp'
AS $$
BEGIN
  -- Gate de tenancy (R12): sólo gerencia/staff. No-staff → 0 filas.
  IF NOT private.is_staff() THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT lower(btrim(se.to_email)) AS email_norm,
           max(se.enviado_at)        AS ultimo_envio_at
    FROM public.sent_emails se
    WHERE se.template_slug LIKE 'lexph-newsletter%'
      AND se.template_slug NOT LIKE '%-preview'   -- los previews van sólo a Pablo
    GROUP BY lower(btrim(se.to_email))
    -- Orden ESTABLE obligatorio: son ~13k grupos y PostgREST corta en
    -- db-max-rows (1000) por request → el front pagina por .range(). Sin un
    -- ORDER BY determinista, las páginas se solaparían/saltearían filas.
    ORDER BY lower(btrim(se.to_email));
END;
$$;

-- R6: GRANT explícito. anon nunca; sólo authenticated (y el gate interno lo
-- recorta a staff).
REVOKE ALL ON FUNCTION public.lexph_ultimo_envio_newsletter() FROM public;
REVOKE ALL ON FUNCTION public.lexph_ultimo_envio_newsletter() FROM anon;
GRANT EXECUTE ON FUNCTION public.lexph_ultimo_envio_newsletter() TO authenticated;

-- R11: índice parcial COVERING (grupo + enviado_at) para el filtro + GROUP BY +
-- ORDER BY. Sin esto la RPC hace seq scan de TODA sent_emails (que crece miles
-- por edición → el EXPLAIN ya rozaba 190ms y escalaría sobre 200ms). Con el índice
-- el plan es index-only ordenado por email_norm (sirve también el ORDER BY, sin
-- Sort aparte). Partial + expresiones inmutables (lower/btrim, LIKE con constante).
CREATE INDEX IF NOT EXISTS sent_emails_lexph_newsletter_email_idx
  ON public.sent_emails (lower(btrim(to_email)), enviado_at)
  WHERE template_slug LIKE 'lexph-newsletter%'
    AND template_slug NOT LIKE '%-preview';

COMMENT ON FUNCTION public.lexph_ultimo_envio_newsletter() IS
  'E-GG-327 · staff-only. email_norm -> última edición del newsletter enviada '
  '(max enviado_at de sent_emails con template_slug lexph-newsletter% excluyendo '
  'los previews %-preview), ordenado por email_norm para que el front pagine por '
  '.range() (PostgREST corta en 1000). Fuente real de "Último envío" del panel de '
  'suscriptores; last_email_at es sólo el cooldown del opt-in y queda NULL para '
  'quien no re-pidió la confirmación.';
