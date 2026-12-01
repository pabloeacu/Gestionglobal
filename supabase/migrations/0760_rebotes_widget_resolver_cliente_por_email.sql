-- 0760 · Widget "Emails rebotados": resolver el cliente por EMAIL cuando el envío no trae el FK
-- =============================================================================
-- Coherencia aviso↔acción (CLAUDE.md §6-e, espíritu R14/R19). El banner de rebotes
-- del Inicio de gerencia (DGG-117, caso Nogueira) aparece cuando rebota la casilla
-- de un CLIENTE activo — su propia función de filtro `email_bloqueado_total()` tiene
-- una excepción deliberada: un rebote automático (webhook/ses) de un email que
-- pertenece a una administración activa NO se considera "bloqueo total", para que el
-- gerente lo VEA y accione (verificar la casilla / corregir el mail desde la ficha).
--
-- PROBLEMA detectado (2026-11-30, al explicar 2 rebotes a Pablo): la RPC del widget
-- `emails_rebotados_recientes()` traía el nombre y el `administracion_id` SÓLO por el
-- FK `sent_emails.administracion_id`. Pero los envíos de newsletter (LexPH) y de campus
-- NO llevan ese FK, aunque el destinatario SÍ sea un cliente. Resultado: la fila mostraba
-- el mail crudo (p.ej. "juangonzalez1912@gmail.com") en vez de "Gonzalez Juan Alberto", y
-- el link iba a Comunicaciones en vez de a la ficha del cliente — justo lo que el copy
-- pide hacer ("corregí su mail de acceso desde la ficha"). El aviso mandaba a una acción
-- sin darte el camino.
--
-- FIX: resolver nombre + administracion_id por EMAIL (lower+btrim, el mismo criterio que
-- `email_bloqueado_total`) cuando el FK viene NULL, prefiriendo la administración activa
-- (estado <> 'baja') y, a igualdad, la más reciente. Firma y columnas de retorno idénticas
-- (no se agregan columnas) → CREATE OR REPLACE no crea overload (R16 N/A) y no cambian los
-- types. La causa del rebote (texto chico) se clasifica en el front a partir de `error_msg`,
-- que esta RPC ya devolvía (helper src/lib/rebotes.ts) — acá no se toca.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.emails_rebotados_recientes()
 RETURNS TABLE(id uuid, to_email text, asunto text, template_slug text, estado text, bounced_at timestamp with time zone, error_msg text, administracion_id uuid, administracion_nombre text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT se.id, se.to_email, se.asunto, se.template_slug, se.estado,
         se.bounced_at, se.error_msg,
         COALESCE(se.administracion_id, ae.id)   AS administracion_id,
         COALESCE(a.nombre, ae.nombre)           AS administracion_nombre
  FROM public.sent_emails se
  LEFT JOIN public.administraciones a ON a.id = se.administracion_id
  -- Resolución por email SÓLO cuando el envío no trae FK (newsletter/campus).
  LEFT JOIN LATERAL (
    SELECT a2.id, a2.nombre
    FROM public.administraciones a2
    WHERE se.administracion_id IS NULL
      AND lower(btrim(a2.email)) = lower(btrim(se.to_email))
    ORDER BY (a2.estado <> 'baja') DESC, a2.created_at DESC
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
