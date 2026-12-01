-- 0761 · Widget "Emails rebotados": desempate determinístico + evento_at no-nulo
-- =============================================================================
-- Dos hallazgos de la doble auditoría §6 del fix 0760 (ambos menores/latentes,
-- cerrados acá por premisa "inmejorable / cero pendientes"):
--
-- (1) DESEMPATE no-determinístico (finding §6-A). El LATERAL que resuelve el
--     cliente por email ordena `(estado<>'baja') DESC, created_at DESC LIMIT 1`.
--     El índice idx_admin_email_lower NO es único → dos administraciones pueden
--     compartir legítimamente una casilla (co-admins, cónyuge). Con dos activas
--     del mismo email y created_at idéntico, el `LIMIT 1` es implementation-
--     dependent → podría linkear a la ficha equivocada. Hoy 0 emails duplicados
--     en prod (riesgo latente), pero el índice habilita la colisión a futuro.
--     FIX: agregar `, a2.id` como desempate único final → pick 100% estable.
--
-- (2) evento_at NO-NULO (finding §6-C, celda muda §6-2bis-c). El banner filtra
--     "nuevos" en el front con `bounced_at > dismissedAt`. Las QUEJAS de spam
--     ('complained') llegan con bounced_at NULL (verificado: 3/3 complained
--     históricos con bounced_at NULL) → `0 > dismissedAt` = false SIEMPRE →
--     una queja de spam de un CLIENTE activo (que la excepción de
--     email_bloqueado_total deja pasar a propósito) quedaba silenciada del
--     banner, justo la categoría que el widget promete mostrar. FIX: devolver
--     `evento_at = COALESCE(bounced_at, enviado_at)` (siempre no-nulo) y que el
--     front corte por ahí.
--
-- Cambia el RETURNS TABLE (agrega evento_at) → CREATE OR REPLACE no puede cambiar
-- el tipo de retorno: DROP FUNCTION + CREATE (R16; el DROP borra los GRANTs, se
-- re-otorgan exactos abajo). Sólo lectura, sin backfill. Regenerar types después.
-- =============================================================================

DROP FUNCTION IF EXISTS public.emails_rebotados_recientes();

CREATE FUNCTION public.emails_rebotados_recientes()
 RETURNS TABLE(id uuid, to_email text, asunto text, template_slug text, estado text, bounced_at timestamp with time zone, evento_at timestamp with time zone, error_msg text, administracion_id uuid, administracion_nombre text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT se.id, se.to_email, se.asunto, se.template_slug, se.estado,
         se.bounced_at,
         COALESCE(se.bounced_at, se.enviado_at)  AS evento_at,
         se.error_msg,
         COALESCE(se.administracion_id, ae.id)   AS administracion_id,
         COALESCE(a.nombre, ae.nombre)           AS administracion_nombre
  FROM public.sent_emails se
  LEFT JOIN public.administraciones a ON a.id = se.administracion_id
  -- Resolución por email SÓLO cuando el envío no trae FK (newsletter/campus),
  -- con desempate único final (a2.id) para que el pick sea determinístico aun
  -- si dos administraciones activas comparten la casilla.
  LEFT JOIN LATERAL (
    SELECT a2.id, a2.nombre
    FROM public.administraciones a2
    WHERE se.administracion_id IS NULL
      AND lower(btrim(a2.email)) = lower(btrim(se.to_email))
    ORDER BY (a2.estado <> 'baja') DESC, a2.created_at DESC, a2.id
    LIMIT 1
  ) ae ON true
  WHERE private.is_staff()
    AND se.estado IN ('bounced', 'complained')
    AND COALESCE(se.bounced_at, se.enviado_at) > now() - interval '7 days'
    AND se.to_email NOT ILIKE '%.test'
    AND NOT public.email_bloqueado_total(se.to_email)
  ORDER BY se.bounced_at DESC NULLS LAST
  LIMIT 50;
$function$;

-- Re-otorgar los grants exactos de antes del DROP (authenticated + service_role,
-- NO anon). is_staff() igual hace fail-closed (0 filas para no-gerentes), pero un
-- RPC staff-only no tiene por qué ser ejecutable por anon: Supabase re-otorga
-- EXECUTE a anon por default-privileges al CREATE, así que lo revocamos explícito
-- (REVOKE FROM PUBLIC no alcanza a anon, que es un rol aparte).
REVOKE ALL ON FUNCTION public.emails_rebotados_recientes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.emails_rebotados_recientes() TO authenticated, service_role;
