-- ============================================================================
-- 0811_dgg292_ddjj_presentadas_periodo_aware.sql
-- DGG-292 · reporte JL (doc DDJJ, necesidad #4): el banner "Tu declaración
-- jurada fue presentada" del portal llevaba SIEMPRE a "la última presentada".
--
-- Causa raíz: `cliente_ddjj_presentada()` hacía ORDER BY max(created_at) DESC
-- LIMIT 1 sobre TODO el universo del cliente, sin acotar al período/lengüeta.
-- Con el backlog multi-año (2022–2025) cargado, un cliente con 4 DDJJ
-- presentadas siempre aterrizaba en la de 2025 y las otras quedaban
-- inalcanzables; además la lengüeta default es 2026 (donde no presentó) →
-- banner período-agnóstico vs. página período-aware = incoherencia (§6-e / R14).
--
-- Fix: RPC NUEVA `cliente_ddjj_presentadas()` (plural, SIN LIMIT 1) que
-- devuelve el universo de presentadas con su `periodo`. El front filtra en
-- memoria por la lengüeta activa (R19) y arma el link correcto. Se DROPea la
-- singular (único consumidor era PortalDdjjPage; se migra a la plural).
-- Mismo criterio de "acuse real" que la 0806 (E-GG-354): línea visible,
-- categoría 'ddjj_presentacion', con archivo adjunto.
-- ============================================================================

DROP FUNCTION IF EXISTS public.cliente_ddjj_presentada();

CREATE OR REPLACE FUNCTION public.cliente_ddjj_presentadas()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'tramite_id', x.id,
        'periodo', x.periodo,
        'presentada_at', x.presentada_at
      )
      ORDER BY x.presentada_at DESC
    ),
    '[]'::jsonb
  )
  FROM (
    SELECT t.id, t.periodo, max(tl.created_at) AS presentada_at
      FROM public.tramites t
      LEFT JOIN public.servicios s ON s.id = t.servicio_id
      JOIN public.tracking_lineas tl ON tl.tramite_id = t.id
     WHERE t.administracion_id = private.current_administracion_id()
       AND (t.categoria = 'dj' OR COALESCE(s.codigo, '') = 'rpac_ddjj')
       AND t.estado <> 'cancelado'
       AND tl.visible_cliente = true
       AND tl.categoria = 'ddjj_presentacion'
       AND COALESCE(array_length(tl.archivos_urls, 1), 0) >= 1
     GROUP BY t.id, t.periodo
  ) x;
$function$;

GRANT EXECUTE ON FUNCTION public.cliente_ddjj_presentadas() TO authenticated;

COMMENT ON FUNCTION public.cliente_ddjj_presentadas() IS
  'DGG-292 · todas las DDJJ presentadas del cliente (acuse visible), con periodo, SIN LIMIT. El front filtra por lengüeta (R19). Reemplaza cliente_ddjj_presentada (singular, "la última").';
