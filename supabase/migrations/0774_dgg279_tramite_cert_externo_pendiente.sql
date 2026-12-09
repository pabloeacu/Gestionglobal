-- ============================================================================
-- 0768_dgg279_tramite_cert_externo_pendiente.sql
-- DGG-279 · Pre-chequeo para la 3ª "puerta" (el trámite): dado un trámite de
-- curso, decir si corresponde el botón "Certificado entregado" (curso de entidad
-- externa, matrícula no anulada, sin certificado todavía). Devuelve el matricula_id
-- + emisor + nombre del alumno para armar la acción, o NULL si no aplica. Staff-only.
-- Read-only / aditivo.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.tramite_cert_externo_pendiente(p_tramite_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v jsonb;
BEGIN
  IF NOT private.is_staff() THEN
    RETURN NULL;
  END IF;
  SELECT jsonb_build_object(
      'matricula_id', m.id,
      'emisor', c.cert_entidad_externa,
      'alumno_nombre', COALESCE(p.full_name, a.nombre, 'Alumno')
    ) INTO v
  FROM public.curso_matriculas m
  JOIN public.cursos c ON c.id = m.curso_id
  LEFT JOIN public.profiles p ON p.id = m.profile_id
  LEFT JOIN public.administraciones a ON a.id = m.administracion_id
  WHERE m.tramite_id = p_tramite_id
    AND c.cert_entidad_externa IS NOT NULL
    AND m.estado <> 'anulada'
    AND NOT EXISTS (SELECT 1 FROM public.certificados ct WHERE ct.matricula_id = m.id)
  ORDER BY m.created_at DESC
  LIMIT 1;
  RETURN v;  -- NULL si no aplica (no es curso externo / ya tiene cert / anulada)
END;
$function$;

REVOKE ALL ON FUNCTION public.tramite_cert_externo_pendiente(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tramite_cert_externo_pendiente(uuid) TO authenticated;
