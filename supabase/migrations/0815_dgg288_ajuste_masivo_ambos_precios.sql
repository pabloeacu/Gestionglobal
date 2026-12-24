-- 0815_dgg288_ajuste_masivo_ambos_precios.sql
-- DGG-288 · cierre §6 del drift inverso (E-GG-370 / E-GG-371)
--
-- Capitaliza la doble auditoría §6 del chunk 0814:
--   * (E-GG-370) El ajuste masivo movía SOLO el precio público (vía regla base
--     del tabulador). El precio_cliente quedaba fijo → tras un "+X% IPC" las dos
--     columnas del catálogo divergían y la copy del modal sobre-prometía.
--     DECISIÓN de Pablo (2026-12-24): el ajuste masivo mueve AMBOS precios
--     (público y cliente) por el mismo %, sin impedir la edición manual de
--     cualquiera de los dos (la edición manual sigue intacta: no hay constraint).
--   * (E-GG-371) El ajuste saltaba los servicios activos SIN regla base
--     (p.ej. rpac_ddjj), pese a que la copy dice "todos los servicios activos".
--     Ahora los cubre: les mueve precio_publico/precio_cliente directo
--     (el trigger reverso DGG-288 es no-op si no hay regla base).
--
-- Mecánica:
--   - Itera los servicios activos en scope (categoría / servicio puntual / todos).
--   - Pata PÚBLICO: si tiene regla base abierta → ajusta la regla (efecto HOY,
--     in-place si nació hoy/futura, cerrar-ayer/abrir-hoy si es pasada); el
--     trigger simétrico (0814) sincroniza servicios.precio_publico. Si NO tiene
--     regla base → UPDATE directo de servicios.precio_publico.
--   - Pata CLIENTE: UPDATE directo de servicios.precio_cliente (ortogonal al
--     tabulador; no toca precio_base porque precio_publico es non-null).
--   - Bitácora: una fila precio_audit por pata que cambió, con motivo etiquetado
--     ("· Precio público" / "· Precio cliente") para que el historial las
--     distinga. Servicios sin cambio real (ej. gratuito $0) no generan fila ni
--     cuentan en el resultado (count honesto).
--   - Loop-safe: cada UPDATE de servicios dispara el trigger reverso DGG-288,
--     idempotente (precio_base ya == NEW) → corta en 1 hop, sin recursión.
--
-- R16: CREATE OR REPLACE con firma idéntica (4 params) → reemplazo in-place,
--      sin overload nuevo. R5/R17: SECURITY DEFINER + search_path fijo (gate
--      is_gerente). R18: migración que cambia el INSERT/UPDATE de una RPC →
--      acompañada de smoke e2e (BEGIN/ROLLBACK) fuera de esta migración.

CREATE OR REPLACE FUNCTION public.ajuste_masivo_precios(
  p_categoria_codigo text DEFAULT NULL::text,
  p_servicio_id uuid DEFAULT NULL::uuid,
  p_porcentaje numeric DEFAULT 0,
  p_motivo text DEFAULT NULL::text
)
RETURNS TABLE(
  servicio_id uuid,
  precio_anterior numeric,
  precio_nuevo numeric,
  tabulador_anterior_id uuid,
  tabulador_nuevo_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s              record;
  r              record;
  v_factor       numeric;
  v_nuevo        numeric(12,2);
  v_nuevo_id     uuid;
  v_tab_old_id   uuid;
  v_pub_old      numeric;
  v_pub_new      numeric(12,2);
  v_cli_old      numeric;
  v_cli_new      numeric(12,2);
  v_categoria_id uuid;
  v_uid          uuid := auth.uid();
  v_hoy          date := public.hoy_ar();
  v_motivo_pub   text;
  v_motivo_cli   text;
  v_changed      boolean;
BEGIN
  IF NOT private.is_gerente() THEN
    RAISE EXCEPTION 'Solo gerentes pueden aplicar ajustes masivos.' USING ERRCODE = '42501';
  END IF;
  IF p_porcentaje IS NULL THEN
    RAISE EXCEPTION 'Porcentaje requerido.' USING ERRCODE = '22023';
  END IF;
  v_factor := 1 + (p_porcentaje::numeric / 100.0);
  v_motivo_pub := CASE WHEN COALESCE(p_motivo, '') = '' THEN 'Precio público'
                       ELSE p_motivo || ' · Precio público' END;
  v_motivo_cli := CASE WHEN COALESCE(p_motivo, '') = '' THEN 'Precio cliente'
                       ELSE p_motivo || ' · Precio cliente' END;

  IF p_categoria_codigo IS NOT NULL THEN
    SELECT id INTO v_categoria_id
    FROM public.categorias_servicio WHERE codigo = p_categoria_codigo;
    IF v_categoria_id IS NULL THEN
      RAISE EXCEPTION 'Categoría no encontrada: %', p_categoria_codigo USING ERRCODE = 'P0002';
    END IF;
  END IF;

  FOR s IN
    SELECT sv.id, sv.precio_publico, sv.precio_cliente
    FROM public.servicios sv
    WHERE sv.activo
      AND (v_categoria_id IS NULL OR sv.categoria_id = v_categoria_id)
      AND (p_servicio_id IS NULL OR sv.id = p_servicio_id)
  LOOP
    v_changed    := false;
    v_tab_old_id := NULL;
    v_nuevo_id   := NULL;
    v_pub_old    := s.precio_publico;
    v_pub_new    := s.precio_publico;

    -- ¿Tiene regla base abierta?
    SELECT tp.id AS id, tp.precio AS precio, tp.vigente_desde AS vigente_desde
      INTO r
      FROM public.tabulador_precios tp
      WHERE tp.servicio_id = s.id
        AND tp.administracion_id IS NULL
        AND tp.consorcio_id IS NULL
        AND tp.convenio IS NULL
        AND tp.vigente_hasta IS NULL
      LIMIT 1;

    IF FOUND THEN
      -- ===== PATA PÚBLICO vía regla base (el trigger simétrico 0814 sincroniza precio_publico) =====
      v_tab_old_id := r.id;
      v_nuevo := ROUND(r.precio * v_factor, 2);
      IF v_nuevo IS DISTINCT FROM r.precio THEN
        IF r.vigente_desde >= v_hoy THEN
          UPDATE public.tabulador_precios
             SET precio              = v_nuevo,
                 precio_anterior     = r.precio,
                 origen              = 'ajuste_porcentual',
                 porcentaje_aplicado = p_porcentaje,
                 motivo              = p_motivo,
                 vigente_desde       = v_hoy,
                 created_by          = v_uid
           WHERE id = r.id;
          v_nuevo_id := r.id;
        ELSE
          UPDATE public.tabulador_precios SET vigente_hasta = v_hoy - 1 WHERE id = r.id;
          INSERT INTO public.tabulador_precios (
            servicio_id, precio, vigente_desde, vigente_hasta,
            origen, precio_anterior, porcentaje_aplicado, motivo, created_by
          ) VALUES (
            s.id, v_nuevo, v_hoy, NULL,
            'ajuste_porcentual', r.precio, p_porcentaje, p_motivo, v_uid
          )
          RETURNING id INTO v_nuevo_id;
        END IF;
        v_pub_new := v_nuevo;
        INSERT INTO public.precio_audit (
          servicio_id, tabulador_precio_anterior_id, tabulador_precio_nuevo_id,
          monto_anterior, monto_nuevo, accion, motivo, autor
        ) VALUES (
          s.id, r.id, v_nuevo_id, r.precio, v_nuevo, 'ajuste_masivo', v_motivo_pub, v_uid
        );
        v_changed := true;
      END IF;
    ELSE
      -- ===== PATA PÚBLICO directo (servicio activo SIN regla base, p.ej. rpac_ddjj) =====
      IF v_pub_old IS NOT NULL THEN
        v_pub_new := ROUND(v_pub_old * v_factor, 2);
        IF v_pub_new IS DISTINCT FROM v_pub_old THEN
          UPDATE public.servicios SET precio_publico = v_pub_new WHERE id = s.id;
          INSERT INTO public.precio_audit (
            servicio_id, monto_anterior, monto_nuevo, accion, motivo, autor
          ) VALUES (
            s.id, v_pub_old, v_pub_new, 'ajuste_masivo', v_motivo_pub, v_uid
          );
          v_changed := true;
        END IF;
      END IF;
    END IF;

    -- ===== PATA CLIENTE directo (ortogonal al tabulador) =====
    v_cli_old := s.precio_cliente;
    IF v_cli_old IS NOT NULL THEN
      v_cli_new := ROUND(v_cli_old * v_factor, 2);
      IF v_cli_new IS DISTINCT FROM v_cli_old THEN
        UPDATE public.servicios SET precio_cliente = v_cli_new WHERE id = s.id;
        INSERT INTO public.precio_audit (
          servicio_id, monto_anterior, monto_nuevo, accion, motivo, autor
        ) VALUES (
          s.id, v_cli_old, v_cli_new, 'ajuste_masivo', v_motivo_cli, v_uid
        );
        v_changed := true;
      END IF;
    END IF;

    -- Una fila de salida por servicio EFECTIVAMENTE ajustado (count honesto).
    IF v_changed THEN
      servicio_id           := s.id;
      precio_anterior       := v_pub_old;
      precio_nuevo          := v_pub_new;
      tabulador_anterior_id := v_tab_old_id;
      tabulador_nuevo_id    := v_nuevo_id;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$function$;
