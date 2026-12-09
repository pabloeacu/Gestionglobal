-- ============================================================================
-- 0767_dgg279_egresados_sin_cert_entidad.sql
-- DGG-279 · El banner "EgresadosSinCert" necesita saber si el curso lo certifica
-- un tercero (cursos.cert_entidad_externa) para ofrecer en la línea del alumno la
-- acción correcta: "Certificado entregado" (externo, p.ej. GESTAR) vs el camino de
-- emisión GG. Se agrega esa columna al retorno de la RPC. Cambia la firma de
-- RETURNS TABLE → DROP + CREATE (R16). Aditivo: el resto idéntico.
-- ============================================================================
DROP FUNCTION IF EXISTS public.dashboard_egresados_sin_cert();

CREATE FUNCTION public.dashboard_egresados_sin_cert()
 RETURNS TABLE(
   matricula_id uuid,
   curso_id uuid,
   curso_titulo text,
   alumno_nombre text,
   egreso_desde timestamp with time zone,
   cert_entidad_externa text
 )
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT private.is_staff() THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT m.id, m.curso_id, c.titulo,
         COALESCE(p.full_name, a.nombre, 'Alumno'),
         COALESCE(m.egreso_sin_cert_avisado_at, m.updated_at, m.created_at),
         c.cert_entidad_externa
    FROM public.curso_matriculas m
    JOIN public.cursos c ON c.id = m.curso_id AND c.cert_emite_auto = false
    LEFT JOIN public.profiles p ON p.id = m.profile_id
    LEFT JOIN public.administraciones a ON a.id = m.administracion_id
    JOIN LATERAL (
      SELECT count(*) FILTER (WHERE cc.activa) AS total,
             count(*) FILTER (WHERE cc.activa AND NOT mc.cumplida) AS pend
        FROM public.matricula_condiciones mc
        JOIN public.curso_condiciones_config cc ON cc.id = mc.condicion_id
       WHERE mc.matricula_id = m.id
    ) k ON k.total > 0 AND k.pend = 0
   WHERE NOT EXISTS (SELECT 1 FROM public.certificados ct WHERE ct.matricula_id = m.id)
     AND public.matricula_cumple_encuesta(m.id)
   ORDER BY COALESCE(m.egreso_sin_cert_avisado_at, m.updated_at, m.created_at) DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.dashboard_egresados_sin_cert() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dashboard_egresados_sin_cert() TO authenticated;
