-- 0814_dgg288_drift_inverso_sync_catalogo.sql
-- DGG-288 · Cerrar el DRIFT INVERSO del tabulador → catálogo (decisión Pablo 2026-12-23,
-- Opción A "efecto HOY + sync"). Complementa 0797/0798/0799 (que sincronizan
-- catálogo → tabulador) con el sentido FALTANTE: cuando una REGLA BASE del tabulador
-- cambia (ajuste masivo, "nuevo precio base", o un comprobante que persiste alcance
-- 'general'), el precio del catálogo `servicios.precio_publico` lo sigue, para que
-- "un solo número mande en todas las superficies" (R19 + consistencia contable).
--
-- CONTEXTO (lo que estaba abierto):
--   · `_servicios_sync_tabulador_base` (0797/0799) sincroniza catálogo → regla base, SOLO.
--   · `ajuste_masivo_precios` cerraba la base hoy y abría una nueva vigente MAÑANA
--     (CURRENT_DATE+1) y NUNCA tocaba precio_publico → el día que entraba a regir, el
--     catálogo mostraba el precio viejo pero facturación cobraba el nuevo (drift inverso).
--   · `crearPrecio(base)` (PrecioDrawer, alcance='base') y la persistencia 'general' del
--     ComprobanteFormDrawer insertan una regla base directa, también sin tocar precio_publico.
-- Hoy NO hay drift real (verificado: precio_publico == regla base en todos los activos), es
-- preventivo: cierra el agujero antes de que un gerente use cualquiera de esas 3 puertas.
--
-- DISEÑO (Opción A, elegida por Pablo):
--   (1) NUEVO trigger simétrico en tabulador_precios: cuando una regla BASE abierta y
--       vigente HOY cambia (INSERT/UPDATE), alinea servicios.precio_publico. Captura las
--       3 puertas con un solo mecanismo, sin tocar ningún call-site. Es idempotente
--       (WHERE precio_publico IS DISTINCT FROM NEW.precio) y, junto con la idempotencia de
--       `_servicios_sync_tabulador_base`, el rebote entre los dos triggers TERMINA en un
--       solo salto (nunca loop infinito) — ver análisis abajo.
--   (2) `ajuste_masivo_precios` pasa a regir HOY (hoy_ar()) en vez de mañana, con la misma
--       lógica de "mismo día en el lugar / fecha anterior cerrar-ayer-abrir-hoy" que el
--       trigger DGG-288 (sin filas de 0 días, sin solape para el resolver). Su propia
--       auditoría 'ajuste_masivo' (con %+motivo) se preserva; el trigger simétrico hace el
--       sync de precio_publico (y `_servicios_sync_tabulador_base` queda idempotente → sin
--       fila 'auto_sync' redundante). Firma intacta (CREATE OR REPLACE in-place, R16).
--
-- ANÁLISIS DE LOOP (por qué no hay recursión infinita):
--   · Cambio en regla base → trigger (1) setea precio_publico=NEW.precio (si difiere)
--     → dispara `_servicios_sync_tabulador_base`: la regla base abierta ya == precio_base
--     → guard idempotente → RETURN NEW (no cambia tabulador) → trigger (1) no re-dispara.
--   · Edición de precio_publico → `_servicios_sync_tabulador_base` toca la regla base
--     → trigger (1) intenta setear precio_publico=NEW.precio, pero precio_publico YA es ese
--     → WHERE matchea 0 filas → no hay UPDATE de servicios → no re-dispara. Termina.
--   Ambos guards son idempotentes ⇒ el rebote se corta tras exactamente un hop.
--
-- NOTA (edge documentado, no-cron por decisión A): una regla base FUTURA (vigente_desde >
-- hoy) NO sincroniza precio_publico al activarse por paso del tiempo (ningún row cambia ese
-- día). Es consistente con "efecto HOY": el catálogo refleja el precio vigente, no uno
-- programado. Las 3 puertas usan vigente_desde=hoy por default, así que el caso común queda
-- cubierto; una base futura explícita es un cambio programado deliberado.

-- ---------------------------------------------------------------------------------------
-- (1) Trigger simétrico tabulador → catálogo
-- ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._tabulador_sync_servicio_precio()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER                       -- R17: escribe en servicios (RLS); corre como owner
 SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_hoy date := public.hoy_ar();
BEGIN
  -- sólo REGLA BASE general (sin alcance por administración/consorcio/convenio)
  IF NEW.administracion_id IS NOT NULL
     OR NEW.consorcio_id IS NOT NULL
     OR NEW.convenio IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- sólo la regla ABIERTA y vigente HOY (una base cerrada o futura no manda el catálogo)
  IF NEW.vigente_hasta IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.vigente_desde > v_hoy THEN
    RETURN NEW;
  END IF;

  -- alinear el catálogo (idempotente: 0 filas si ya coincide → corta el rebote con DGG-288)
  UPDATE public.servicios
     SET precio_publico = NEW.precio
   WHERE id = NEW.servicio_id
     AND precio_publico IS DISTINCT FROM NEW.precio;

  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_tabulador_sync_servicio_precio ON public.tabulador_precios;
CREATE TRIGGER trg_tabulador_sync_servicio_precio
  AFTER INSERT OR UPDATE ON public.tabulador_precios
  FOR EACH ROW
  EXECUTE FUNCTION public._tabulador_sync_servicio_precio();

-- ---------------------------------------------------------------------------------------
-- (2) ajuste_masivo_precios → efecto HOY (antes: mañana) + misma lógica de fecha que DGG-288.
--     El trigger (1) sincroniza precio_publico; esta RPC conserva su auditoría 'ajuste_masivo'.
--     Firma idéntica → CREATE OR REPLACE in-place (R16, sin overload).
-- ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ajuste_masivo_precios(
  p_categoria_codigo text DEFAULT NULL,
  p_servicio_id uuid DEFAULT NULL,
  p_porcentaje numeric DEFAULT 0,
  p_motivo text DEFAULT NULL
)
 RETURNS TABLE(servicio_id uuid, precio_anterior numeric, precio_nuevo numeric,
               tabulador_anterior_id uuid, tabulador_nuevo_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r             record;
  v_factor      numeric;
  v_nuevo       numeric(12,2);
  v_nuevo_id    uuid;
  v_categoria_id uuid;
  v_uid         uuid := auth.uid();
  v_hoy         date := public.hoy_ar();
BEGIN
  IF NOT private.is_gerente() THEN
    RAISE EXCEPTION 'Solo gerentes pueden aplicar ajustes masivos.' USING ERRCODE = '42501';
  END IF;

  IF p_porcentaje IS NULL THEN
    RAISE EXCEPTION 'Porcentaje requerido.' USING ERRCODE = '22023';
  END IF;

  v_factor := 1 + (p_porcentaje::numeric / 100.0);

  IF p_categoria_codigo IS NOT NULL THEN
    SELECT id INTO v_categoria_id
    FROM public.categorias_servicio WHERE codigo = p_categoria_codigo;
    IF v_categoria_id IS NULL THEN
      RAISE EXCEPTION 'Categoría no encontrada: %', p_categoria_codigo USING ERRCODE = 'P0002';
    END IF;
  END IF;

  FOR r IN
    SELECT tp.id AS tab_id, tp.servicio_id, tp.precio, tp.vigente_desde
    FROM public.tabulador_precios tp
    JOIN public.servicios s ON s.id = tp.servicio_id
    WHERE tp.administracion_id IS NULL
      AND tp.consorcio_id IS NULL
      AND tp.convenio IS NULL
      AND tp.vigente_hasta IS NULL
      AND s.activo
      AND (v_categoria_id IS NULL OR s.categoria_id = v_categoria_id)
      AND (p_servicio_id IS NULL OR s.id = p_servicio_id)
  LOOP
    v_nuevo := ROUND(r.precio * v_factor, 2);

    -- efecto HOY: si la regla base nació hoy/futura → corrige en el lugar (sin fila 0 días);
    -- si es de fecha anterior → cierra ayer y abre hoy (sin gap/solape para el resolver).
    IF r.vigente_desde >= v_hoy THEN
      UPDATE public.tabulador_precios
         SET precio              = v_nuevo,
             precio_anterior     = r.precio,
             origen              = 'ajuste_porcentual',
             porcentaje_aplicado = p_porcentaje,
             motivo              = p_motivo,
             vigente_desde       = v_hoy,
             created_by          = v_uid
       WHERE id = r.tab_id;
      v_nuevo_id := r.tab_id;
    ELSE
      UPDATE public.tabulador_precios SET vigente_hasta = v_hoy - 1 WHERE id = r.tab_id;

      INSERT INTO public.tabulador_precios (
        servicio_id, precio, vigente_desde, vigente_hasta,
        origen, precio_anterior, porcentaje_aplicado, motivo, created_by
      ) VALUES (
        r.servicio_id, v_nuevo, v_hoy, NULL,
        'ajuste_porcentual', r.precio, p_porcentaje, p_motivo, v_uid
      )
      RETURNING id INTO v_nuevo_id;
    END IF;
    -- (el trigger trg_tabulador_sync_servicio_precio alinea servicios.precio_publico = v_nuevo)

    INSERT INTO public.precio_audit (
      servicio_id, tabulador_precio_anterior_id, tabulador_precio_nuevo_id,
      monto_anterior, monto_nuevo, accion, motivo, autor
    ) VALUES (
      r.servicio_id, r.tab_id, v_nuevo_id,
      r.precio, v_nuevo, 'ajuste_masivo', p_motivo, v_uid
    );

    servicio_id := r.servicio_id;
    precio_anterior := r.precio;
    precio_nuevo := v_nuevo;
    tabulador_anterior_id := r.tab_id;
    tabulador_nuevo_id := v_nuevo_id;
    RETURN NEXT;
  END LOOP;
END;
$function$;
