-- 0820_dgg295_f2a_caja_snapshot_evolutivo.sql
-- DGG-295 · Fase 2A — Caja del partner + foto del saldo al cierre + evolución del saldo.
--
-- 100% ADITIVO. No toca el devengado (partner_sabana / totales de rendición /
-- partner_atribuciones). Todas las columnas son nullable; la RPC nueva es de sólo
-- lectura; partner_cerrar_rendicion se EXTIENDE (misma firma → sin overload, R16 OK)
-- para congelar la foto del saldo, sin cambiar la lógica de cierre existente.

-- ───────────────────────────────────────────────────────────────────────────
-- 1) Caja bancaria del partner (campo editable en el form del partner).
--    FK a cajas; SET NULL si la caja se borra. RLS de partners (is_staff) ya cubre
--    la escritura; no requiere RPC.
-- ───────────────────────────────────────────────────────────────────────────
ALTER TABLE public.partners
  ADD COLUMN IF NOT EXISTS caja_id uuid REFERENCES public.cajas(id) ON DELETE SET NULL;

-- R11: toda FK con su índice.
CREATE INDEX IF NOT EXISTS idx_partners_caja_id
  ON public.partners(caja_id) WHERE caja_id IS NOT NULL;

COMMENT ON COLUMN public.partners.caja_id IS
  'DGG-295 F2 · caja bancaria del partner (de donde se drena la liquidación). Editable en gerencia.';

-- ───────────────────────────────────────────────────────────────────────────
-- 2) Foto del saldo bancario, congelada al cierre de la rendición.
--    Se setea en partner_cerrar_rendicion; se descongela (NULL) al reabrir (Fase B).
-- ───────────────────────────────────────────────────────────────────────────
ALTER TABLE public.partner_rendiciones
  ADD COLUMN IF NOT EXISTS saldo_caja_snapshot        numeric,
  ADD COLUMN IF NOT EXISTS saldo_caja_snapshot_at     timestamptz,
  ADD COLUMN IF NOT EXISTS saldo_caja_snapshot_caja_id uuid
    REFERENCES public.cajas(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.partner_rendiciones.saldo_caja_snapshot IS
  'DGG-295 F2 · foto del saldo de la caja del partner al momento de cerrar la rendición.';

-- ───────────────────────────────────────────────────────────────────────────
-- 3) Link del pago de liquidación → rendición. NO lo lee el devengado:
--    partner_crear_rendicion filtra costos por partner_id_atribucion (que en los
--    pagos de liquidación va NULL), nunca por rendicion_id. Sólo sirve para
--    trazabilidad y para la vista de evolución/corte.
-- ───────────────────────────────────────────────────────────────────────────
ALTER TABLE public.movimientos
  ADD COLUMN IF NOT EXISTS rendicion_id uuid
    REFERENCES public.partner_rendiciones(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_movimientos_rendicion_id
  ON public.movimientos(rendicion_id) WHERE rendicion_id IS NOT NULL;

COMMENT ON COLUMN public.movimientos.rendicion_id IS
  'DGG-295 F2 · si el movimiento es un pago de liquidación de una rendición de partner. No afecta el devengado.';

-- ───────────────────────────────────────────────────────────────────────────
-- 4) Nuevo valor de origen para los egresos/transferencias de liquidación.
--    (Aditivo: se re-crea el CHECK con el valor extra.)
-- ───────────────────────────────────────────────────────────────────────────
ALTER TABLE public.movimientos DROP CONSTRAINT IF EXISTS movimientos_origen_check;
ALTER TABLE public.movimientos ADD CONSTRAINT movimientos_origen_check
  CHECK (origen = ANY (ARRAY[
    'manual','conciliacion_auto','facturacion','ajuste','historico_banco',
    'transferencia','reversion','historico_masivo','derivacion_gestoria',
    'pago_egreso','liquidacion_partner'
  ]));

-- ───────────────────────────────────────────────────────────────────────────
-- 5) partner_cerrar_rendicion: EXTENDIDO para congelar la foto del saldo de la
--    caja del partner. Misma firma (uuid) → sin overload. La lógica de cierre
--    (borrador→cerrada) es idéntica; sólo se agrega el freeze al final.
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.partner_cerrar_rendicion(p_rendicion_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_estado  text;
  v_caja_id uuid;
  v_saldo   numeric;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo staff puede cerrar rendiciones' USING ERRCODE = '42501';
  END IF;

  SELECT estado INTO v_estado
    FROM public.partner_rendiciones
   WHERE id = p_rendicion_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rendicion no encontrada' USING ERRCODE = 'P0002';
  END IF;

  IF v_estado <> 'borrador' THEN
    RAISE EXCEPTION 'Solo se pueden cerrar rendiciones en borrador (actual: %)', v_estado
      USING ERRCODE = '42501';
  END IF;

  -- Foto del saldo de la caja del partner (si tiene caja vinculada).
  SELECT p.caja_id INTO v_caja_id
    FROM public.partner_rendiciones r
    JOIN public.partners p ON p.id = r.partner_id
   WHERE r.id = p_rendicion_id;

  IF v_caja_id IS NOT NULL THEN
    SELECT saldo INTO v_saldo FROM public.cajas_con_saldo WHERE caja_id = v_caja_id;
  END IF;

  UPDATE public.partner_rendiciones
     SET estado = 'cerrada',
         cerrada_at = now(),
         cerrada_por = auth.uid(),
         saldo_caja_snapshot        = v_saldo,
         saldo_caja_snapshot_at     = CASE WHEN v_caja_id IS NOT NULL THEN now() END,
         saldo_caja_snapshot_caja_id = v_caja_id,
         updated_at = now()
   WHERE id = p_rendicion_id;

  RETURN p_rendicion_id;
END;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 6) fz_caja_saldo_evolutivo: movimientos de UNA caja con saldo acumulado
--    (running balance) calculado sobre TODA la historia de la caja (excluye
--    anulados, igual que cajas_con_saldo → el último saldo_running coincide con
--    cajas_con_saldo.saldo). El filtro de fecha se aplica DESPUÉS del acumulado,
--    así el saldo_running sigue siendo correcto aunque se filtre por período.
--    Sólo lectura, staff-only. Aditivo: NO toca fz_listar_movimientos.
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fz_caja_saldo_evolutivo(
  p_caja_id uuid,
  p_fecha_desde date DEFAULT NULL,
  p_fecha_hasta date DEFAULT NULL,
  p_limit integer DEFAULT 500
)
 RETURNS TABLE(
   id uuid, fecha date, tipo text, monto numeric, signo numeric,
   saldo_running numeric, descripcion text, referencia text,
   estado text, origen text, rendicion_id uuid, revertido_at timestamptz,
   transferencia_pair_id uuid, total_count bigint
 )
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH ordered AS (
    SELECT
      m.id, m.fecha, m.tipo, m.monto,
      CASE
        WHEN m.tipo = ANY (ARRAY['ingreso'::text,'transferencia_in'::text])  THEN m.monto
        WHEN m.tipo = ANY (ARRAY['egreso'::text,'transferencia_out'::text])  THEN -m.monto
        ELSE 0::numeric
      END AS signo,
      m.descripcion, m.referencia, m.estado, m.origen, m.rendicion_id,
      m.revertido_at, m.transferencia_pair_id, m.created_at
    FROM public.movimientos m
    WHERE private.is_staff()
      AND m.caja_id = p_caja_id
      AND m.estado <> 'anulado'
  ),
  running AS (
    SELECT o.*,
      SUM(o.signo) OVER (ORDER BY o.fecha, o.created_at, o.id
                         ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS saldo_running
    FROM ordered o
  ),
  filtrado AS (
    SELECT * FROM running
    WHERE (p_fecha_desde IS NULL OR fecha >= p_fecha_desde)
      AND (p_fecha_hasta IS NULL OR fecha <= p_fecha_hasta)
  ),
  total AS (SELECT count(*)::bigint AS n FROM filtrado)
  SELECT
    f.id, f.fecha, f.tipo, f.monto, f.signo, f.saldo_running,
    f.descripcion, f.referencia, f.estado, f.origen, f.rendicion_id,
    f.revertido_at, f.transferencia_pair_id, (SELECT n FROM total) AS total_count
  FROM filtrado f
  ORDER BY f.fecha DESC, f.created_at DESC, f.id DESC
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 500), 2000));
$function$;

GRANT EXECUTE ON FUNCTION public.fz_caja_saldo_evolutivo(uuid, date, date, integer) TO authenticated;
