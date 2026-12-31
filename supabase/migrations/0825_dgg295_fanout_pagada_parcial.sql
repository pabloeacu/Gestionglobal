-- 0825_dgg295_fanout_pagada_parcial.sql
-- DGG-295 · Fase 1 — cierre §6: fan-out del estado 'pagada_parcial' + higiene de permisos.
--
-- Capitalizado del barrido transversal §6 (2-bis a) tras pasar la rendición 861fd55c a
-- 'pagada_parcial': lectores pre-existentes enumeraban los estados de rendición como
-- ('pagada','cerrada') y OMITÍAN 'pagada_parcial' (introducido en 0821). Con 861 siendo la
-- primera rendición en ese estado, el gap se hace LIVE.
--
-- ESTE archivo corrige el único lector DB afectado (el resto eran frontend, ya arreglados):
--   anular_comprobante_preview → el aviso 'partner_pagada' no disparaba para comprobantes de
--   una rendición en liquidación parcial (al anular, el staff no veía que pertenece a un
--   paquete ya liquidado). Se agrega 'pagada_parcial' al conjunto.
-- Además: REVOKE EXECUTE … FROM PUBLIC sobre las 2 funciones de 0824 (defensa en profundidad;
-- ya estaban gated por is_staff, pero quitamos el EXECUTE default a PUBLIC/anon).

-- ───────────────────────────────────────────────────────────────────────────
-- 1) anular_comprobante_preview: el aviso de "pertenece a rendición liquidada"
--    debe incluir 'pagada_parcial'. Misma firma (uuid) → sin overload (R16 OK).
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.anular_comprobante_preview(p_comprobante_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_comp public.comprobantes%ROWTYPE;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'Solo staff'; END IF;
  SELECT * INTO v_comp FROM public.comprobantes WHERE id = p_comprobante_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comprobante no encontrado'; END IF;

  RETURN jsonb_build_object(
    'tiene_cae', (v_comp.cae IS NOT NULL),
    'cobrado_a_credito', GREATEST(COALESCE(v_comp.total,0) - COALESCE(v_comp.saldo_pendiente,0), 0),
    'arca_pendientes', (SELECT count(*) FROM public.arca_emision_queue
       WHERE comprobante_id=p_comprobante_id AND status IN ('pending','sending')),
    'recupero_pendientes', (SELECT count(*) FROM public.email_queue eq
       JOIN public.recupero_acciones ra ON ra.email_queue_id=eq.id
       WHERE ra.comprobante_id=p_comprobante_id AND eq.status IN ('pending','scheduled')),
    'partner_borrador', (SELECT jsonb_build_object('count',count(*),'monto',COALESCE(SUM(pa.monto_atribuido),0))
       FROM public.partner_atribuciones pa JOIN public.partner_rendiciones pr ON pr.id=pa.rendicion_id
       WHERE pa.comprobante_id=p_comprobante_id AND pr.estado='borrador'),
    -- 'cerrada' + TODO el ciclo de liquidación (incluye 'pagada_parcial', que antes faltaba).
    'partner_pagada', (SELECT jsonb_build_object('count',count(*),'monto',COALESCE(SUM(pa.monto_atribuido),0))
       FROM public.partner_atribuciones pa JOIN public.partner_rendiciones pr ON pr.id=pa.rendicion_id
       WHERE pa.comprobante_id=p_comprobante_id AND pr.estado IN ('pagada','pagada_parcial','cerrada'))
  );
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 2) Higiene de permisos (defensa en profundidad, §6 C #14): quitar el EXECUTE
--    default a PUBLIC de las 2 funciones de 0824. authenticated conserva su GRANT.
-- ───────────────────────────────────────────────────────────────────────────
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_conceptos_seed(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_cierre_check(uuid)  FROM PUBLIC;
-- (re-aseguro el grant explícito, por si el REVOKE PUBLIC lo tocara en algún runtime)
GRANT EXECUTE ON FUNCTION public.partner_rendicion_conceptos_seed(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_cierre_check(uuid)  TO authenticated;
