-- 0803_dgg290_ddjj_acuse_label_premium.sql
-- DGG-290 — el acuse/constancia de la presentación DDJJ deja de mostrarse al cliente como
-- "Documentación recibida" (label genérico y, para el cliente, AMBIGUO: suena a algo que él ENVIÓ,
-- cuando en realidad es algo que GG le ENTREGA) y pasa a tener su propia categoría premium
-- "Acuse de presentación", con color de marca (cyan) e ícono file-check.
--
-- Clave de aislamiento: se usa un SLUG NUEVO (`ddjj_presentacion`), fila GLOBAL (servicio_id NULL),
-- para no tocar `documentacion_recibida` (que usan cursos "Constancia de Transferencia", notas, etc.).
-- `cliente_tracking_lineas` (mig 0107) joinea por `slug AND servicio_id IS NULL` -> la fila nueva,
-- al ser global, da el label correcto en el portal; `LineaTrackingCard`/timeline de gerencia leen la
-- misma config -> coherencia total en las tres superficies.
--
-- `tracking_agregar_linea` valida la categoría contra `tracking_categorias_config`, así que la fila
-- nueva habilita el slug (si no existiera, la RPC abortaría con "Categoría inválida").

-- 1) Nueva categoría premium (global). Guard NOT EXISTS (el UNIQUE es (servicio_id, slug) y NULL es
--    distinto en Postgres, por eso no uso ON CONFLICT).
INSERT INTO public.tracking_categorias_config (servicio_id, slug, label, icono, color, orden)
SELECT NULL, 'ddjj_presentacion', 'Acuse de presentación', 'file-check', 'cyan', 11
WHERE NOT EXISTS (
  SELECT 1 FROM public.tracking_categorias_config
  WHERE slug = 'ddjj_presentacion' AND servicio_id IS NULL
);

-- 2) El helper de adjuntar (DGG-289) registra la línea con el slug nuevo. Resto intacto
--    (silent-visible, guard NULL-safe de 0801). Firma igual -> CREATE OR REPLACE (R16 smoke al cierre).
CREATE OR REPLACE FUNCTION public.tramite_ddjj_externa_adjuntar_doc(p_tramite_id uuid, p_descripcion text, p_archivos_urls text[], p_visible_cliente boolean DEFAULT true)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_cat text; v_serv text; v_linea uuid;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'Solo gerencia' USING ERRCODE = '42501'; END IF;
  SELECT t.categoria, s.codigo INTO v_cat, v_serv
    FROM public.tramites t LEFT JOIN public.servicios s ON s.id = t.servicio_id WHERE t.id = p_tramite_id;
  IF v_cat IS NULL THEN RAISE EXCEPTION 'Trámite inexistente.' USING ERRCODE = '22023'; END IF;
  IF NOT (v_cat = 'dj' OR COALESCE(v_serv, '') = 'rpac_ddjj') THEN
    RAISE EXCEPTION 'Este trámite no es una presentación de DDJJ.' USING ERRCODE = '22023';
  END IF;
  IF p_archivos_urls IS NULL OR array_length(p_archivos_urls, 1) IS NULL THEN
    RAISE EXCEPTION 'No hay archivos para adjuntar.' USING ERRCODE = '22023';
  END IF;
  -- insert silencioso (visible=false -> el trigger AFTER INSERT no avisa), luego UPDATE visible=true
  -- (no hay trigger de UPDATE). El aviso premium es el botón "Comunicar al cliente" (0802).
  v_linea := public.tracking_agregar_linea(p_tramite_id, 'ddjj_presentacion', p_descripcion, NULL, COALESCE(p_archivos_urls, '{}'::text[]), NULL, false);
  IF COALESCE(p_visible_cliente, true) THEN UPDATE public.tracking_lineas SET visible_cliente = true WHERE id = v_linea; END IF;
  RETURN v_linea;
END; $function$;

-- 3) Backfill: re-rotular las líneas de acuse ya cargadas por el wizard (hoy: TRM-2026-00343 de
--    Miriam Alonso) de 'documentacion_recibida' -> 'ddjj_presentacion'. Scopeado EXACTO a trámites
--    DDJJ + la descripción canónica del wizard, para no tocar cursos/notas.
UPDATE public.tracking_lineas tl
   SET categoria = 'ddjj_presentacion'
 WHERE tl.categoria = 'documentacion_recibida'
   AND tl.descripcion LIKE 'Documentación adjuntada al crear la presentación%'
   AND array_length(tl.archivos_urls, 1) >= 1
   AND EXISTS (
     SELECT 1 FROM public.tramites t LEFT JOIN public.servicios s ON s.id = t.servicio_id
     WHERE t.id = tl.tramite_id AND (t.categoria = 'dj' OR COALESCE(s.codigo, '') = 'rpac_ddjj')
   );
