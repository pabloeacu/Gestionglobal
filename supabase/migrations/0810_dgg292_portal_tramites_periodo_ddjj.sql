-- ============================================================================
-- 0810_dgg292_portal_tramites_periodo_ddjj.sql
-- DGG-292 · reporte JL (doc DDJJ, necesidad #3): el cliente ve dos
-- "Declaraciones Juradas Anuales" idénticas sin saber a qué AÑO corresponde
-- cada una; y desde el Panel de Gerencia tampoco se distingue. El año ya se
-- captura en el wizard de alta (tramites.periodo). Lo exponemos en el portal.
--
-- La grilla de gerencia (listTramites → select('*')) YA trae `periodo`: sólo
-- cambia la UI. El portal "Mis gestiones" se alimenta de esta RPC, que NO
-- devolvía `periodo` → lo agregamos al RETURNS TABLE.
--
-- Como cambia el TIPO DE RETORNO, `CREATE OR REPLACE` falla ("cannot change
-- return type of existing function"): se hace DROP + CREATE (espíritu R16; la
-- firma de ARGS no cambia → no se crea overload ambiguo, pero el DROP es
-- obligatorio). Se conserva SECURITY DEFINER + search_path + el gate de
-- tenencia (R12: private.current_administracion_id()). R19 intacto: la página
-- ya pide el universo (p_solo_abiertos=false) y filtra/calcula en memoria.
-- ============================================================================

DROP FUNCTION IF EXISTS public.cliente_tramites_listar(boolean);

CREATE FUNCTION public.cliente_tramites_listar(p_solo_abiertos boolean DEFAULT false)
RETURNS TABLE(
  id uuid, codigo text, titulo text, categoria text, prioridad text, estado text,
  vence_at timestamptz, ultima_actividad_at timestamptz, horas_desde_actividad numeric,
  total_comentarios integer, total_adjuntos integer, consorcio_id uuid,
  servicio_id uuid, servicio_codigo text, periodo text, created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    t.id, t.codigo, t.titulo, t.categoria, t.prioridad, t.estado,
    t.vence_at, t.ultima_actividad_at,
    EXTRACT(EPOCH FROM (now() - t.ultima_actividad_at)) / 3600 AS horas_desde_actividad,
    t.total_comentarios, t.total_adjuntos,
    t.consorcio_id, t.servicio_id, s.codigo AS servicio_codigo,
    t.periodo, t.created_at
  FROM public.tramites t
  LEFT JOIN public.servicios s ON s.id = t.servicio_id
  WHERE t.administracion_id = private.current_administracion_id()
    AND (NOT p_solo_abiertos OR t.estado IN ('abierto','en_progreso','esperando_cliente'))
  ORDER BY
    CASE t.estado
      WHEN 'esperando_cliente' THEN 1
      WHEN 'en_progreso'       THEN 2
      WHEN 'abierto'           THEN 3
      ELSE 4
    END,
    t.ultima_actividad_at DESC;
$function$;

GRANT EXECUTE ON FUNCTION public.cliente_tramites_listar(boolean) TO authenticated;

COMMENT ON FUNCTION public.cliente_tramites_listar(boolean) IS
  'Trámites del cliente (portal "Mis gestiones"). DGG-292: +periodo para mostrar el año de cada DDJJ. Tenencia por current_administracion_id (R12).';
