-- 0800 · DGG-289 (E-GG-352) · DDJJ externa: los documentos de la presentación
--        se ven (y se descargan) desde el Portal del Cliente.
-- ----------------------------------------------------------------------------
-- OBS JL (21/12/2026): "La documentación se adjuntó pero NO se muestra en el
-- Portal del Cliente". Caso: TRM-2026-00343 (Miriam E. Alonso), DDJJ 2025.
--
-- CAUSA RAÍZ (fan-out de lectores, §6-a). El wizard "Presentación de DDJJ
-- externa" (WizardDdjjExterna.tsx) sube los PDFs a `gestor-uploads` y registra
-- UNA línea `documentacion_recibida` con `visible_cliente=false` (interna). Pero:
--   · el portal lista con `WHERE visible_cliente=true` (RPC cliente_tracking_lineas,
--     mig 0107) → excluye la línea y sus archivos;
--   · la policy de storage `gestor_up_cliente_select` autoriza la descarga del
--     cliente SÓLO si `visible_cliente=true` (private.cliente_puede_ver_adjunto_gestor).
-- Un único flag `visible_cliente` gobierna AMBAS superficies (portal + storage),
-- así que alcanza con hacerla visible para resolver la cadena end-to-end.
--
-- POR QUÉ "SILENCIOSO". `visible_cliente=true` en el INSERT dispara el trigger
-- AFTER INSERT `tracking_linea_on_insert` → mail genérico 'tracking-avance-cliente'.
-- Pero el flujo DDJJ ya notifica con el mail premium del botón "Comunicar al
-- cliente" (tramite_ddjj_comunicar_presentacion, mig 0755) → sería DOBLE aviso
-- (y prematuro: la presentación aún no está "comunicada"). Como NO hay trigger
-- de UPDATE sobre tracking_lineas (verificado: sólo existe trg_tracking_linea_on_insert),
-- hacemos la línea visible por UPDATE → sin aviso. El único canal de aviso sigue
-- siendo "Comunicar al cliente".
--
-- R5/R6/R12/R16/R17/R18:
--   R12 staff-only (is_staff): no alcanzable por rol 'administrador' → sin
--       assert_administracion_access (igual que las RPCs hermanas de DDJJ externa).
--   R16 función nueva, firma única (4 args) → sin overload (smoke al cierre).
--   R17 n/a (no crea triggers).
--   R18 esta RPC inserta en tracking_lineas → acompañada de smoke e2e real.

-- ── (1) RPC: adjuntar documentos de presentación DDJJ, visibles al cliente sin aviso genérico ──
CREATE OR REPLACE FUNCTION public.tramite_ddjj_externa_adjuntar_doc(
  p_tramite_id uuid,
  p_descripcion text,
  p_archivos_urls text[],
  p_visible_cliente boolean DEFAULT true
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_cat text; v_serv text; v_linea uuid;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'Solo gerencia' USING ERRCODE = '42501';
  END IF;

  SELECT t.categoria, s.codigo INTO v_cat, v_serv
    FROM public.tramites t
    LEFT JOIN public.servicios s ON s.id = t.servicio_id
   WHERE t.id = p_tramite_id;
  IF v_cat IS NULL THEN
    RAISE EXCEPTION 'Trámite inexistente.' USING ERRCODE = '22023';
  END IF;
  IF NOT (v_cat = 'dj' OR v_serv = 'rpac_ddjj') THEN
    RAISE EXCEPTION 'Este trámite no es una presentación de DDJJ.' USING ERRCODE = '22023';
  END IF;
  IF p_archivos_urls IS NULL OR array_length(p_archivos_urls, 1) IS NULL THEN
    RAISE EXCEPTION 'No hay archivos para adjuntar.' USING ERRCODE = '22023';
  END IF;

  -- Paso 1: INSERT silencioso (visible=false → el AFTER INSERT trigger hace
  -- early-return y NO manda el mail genérico de avance). Reusa tracking_agregar_linea
  -- (valida categoría + setea autor_id = auth.uid()).
  v_linea := public.tracking_agregar_linea(
    p_tramite_id, 'documentacion_recibida', p_descripcion,
    NULL, COALESCE(p_archivos_urls, '{}'::text[]), NULL, false);

  -- Paso 2: hacerla visible por UPDATE (sin trigger de UPDATE → silencioso).
  -- El mismo flag habilita el portal (cliente_tracking_lineas) Y la descarga en
  -- storage (gestor_up_cliente_select). El aviso al cliente queda para el botón
  -- premium "Comunicar al cliente".
  IF COALESCE(p_visible_cliente, true) THEN
    UPDATE public.tracking_lineas SET visible_cliente = true WHERE id = v_linea;
  END IF;

  RETURN v_linea;
END;
$$;

COMMENT ON FUNCTION public.tramite_ddjj_externa_adjuntar_doc(uuid, text, text[], boolean)
  IS 'DGG-289 · Registra los documentos de una presentación de DDJJ externa como línea documentacion_recibida y (default) la marca visible_cliente=true SIN disparar el aviso genérico (insert silencioso + UPDATE; no hay trigger de UPDATE). Un solo flag habilita portal + descarga storage. Staff-only. Devuelve el id de la línea.';

GRANT EXECUTE ON FUNCTION public.tramite_ddjj_externa_adjuntar_doc(uuid, text, text[], boolean) TO authenticated;

-- ── (2) Backfill: líneas ya cargadas por el wizard que quedaron invisibles ──
-- Scopeado a la descripción canónica que escribe el wizard + trámite DDJJ, para
-- NO tocar otros `documentacion_recibida` (cursos: "Constancia de Transferencia",
-- notas de preventa, etc.). UPDATE → silencioso (sin aviso retroactivo).
UPDATE public.tracking_lineas tl
   SET visible_cliente = true
  FROM public.tramites t
 WHERE tl.tramite_id = t.id
   AND tl.categoria = 'documentacion_recibida'
   AND tl.visible_cliente = false
   AND tl.descripcion LIKE 'Documentación adjuntada al crear la presentación%'
   AND array_length(tl.archivos_urls, 1) >= 1
   AND (t.categoria = 'dj'
        OR t.servicio_id IN (SELECT id FROM public.servicios WHERE codigo = 'rpac_ddjj'));
