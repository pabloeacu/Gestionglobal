-- ============================================================================
-- 0771_dgg279_celebrar_sin_verif_externo.sql
-- DGG-279 · el banner de celebración del portal no debe ofrecer "verificación
-- pública" (sistema GG) para un diploma EXTERNO (GESTAR): link_verificacion = NULL
-- en ese caso (el front oculta el botón cuando viene NULL). Aditivo.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.cliente_certs_celebrar()
 RETURNS TABLE(cert_id uuid, codigo text, curso_id uuid, webinar_id uuid, origen text, curso_titulo text, emitido_at timestamp with time zone, link_verificacion text, link_portal text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
    SELECT c.id, c.codigo, c.curso_id, c.webinar_id,
           CASE WHEN c.webinar_id IS NOT NULL THEN 'evento' ELSE 'curso' END,
           COALESCE(cu.titulo, w.titulo, 'tu formación'),
           c.emitido_at,
           CASE WHEN c.emisor_externo IS NOT NULL THEN NULL
                ELSE 'https://gestionglobal.ar/verificar/' || c.codigo END,
           CASE WHEN c.webinar_id IS NOT NULL
                THEN 'https://gestionglobal.ar/portal/eventos/' || c.webinar_id::text
                ELSE 'https://gestionglobal.ar/portal/mis-cursos' END
    FROM public.certificados c
    LEFT JOIN public.cursos cu    ON cu.id = c.curso_id
    LEFT JOIN public.webinars w   ON w.id  = c.webinar_id
    WHERE c.alumno_profile_id = auth.uid()
      AND c.celebracion_vista_at IS NULL
      AND c.revocado_at IS NULL
    ORDER BY c.emitido_at DESC;
END;
$function$;
