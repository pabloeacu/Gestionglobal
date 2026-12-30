-- 0818_dgg294_cierre_auto_aportes_gestoria_internos.sql
-- =============================================================================
-- DGG-294 · E-GG-375 · El agente de cierre deja como INTERNOS los aportes de
-- gestoría que quedaron pendientes de moderación al cerrar el trámite.
--
-- Caso (reporte Pablo, 2026-12-30): la gestoría externa (tramites@gestor360.com.ar)
-- manda por mail "trámite finalizado". Eso entra como un aporte PENDIENTE de
-- moderación (tracking_lineas categoria='gestor_avance', moderacion_estado='pendiente').
-- Días después, el AGENTE DE CIERRE (agente_cierre_correr → tracking_cerrar_auto)
-- verifica el expediente en TRAMIX de forma independiente y cierra el trámite
-- publicando su propia línea de cierre al cliente. Pero el aporte de la gestoría
-- queda HUÉRFANO como "pendiente" → sigue encendiendo el banner "Novedades para
-- revisar" y la cola de Moderación, aunque el trámite ya está cerrado.
--   Dos casos reales hoy: TRM-2026-00268 (aporte 10/12 · cerrado 22/12) y
--   TRM-2026-00254 (aporte 07/12 · cerrado 21/12). En ambos el aporte PRECEDE al
--   cierre por ~2 semanas → el agente cerró por TRAMIX, el aporte quedó redundante.
--
-- Regla (pedido de Pablo): cuando el agente de cierre cierra un trámite, cualquier
-- aporte de gestoría PENDIENTE de ese trámite se cataloga automáticamente como
-- INTERNO (gerencia-only, no visible al cliente). Así la ÚNICA traza pública es la
-- línea de cierre que publica el agente, y la novedad desaparece de la cola.
--
-- ALCANCE deliberado (no es olvido):
--   · Sólo el cierre AUTOMÁTICO (tracking_cerrar_auto). El cierre MANUAL
--     (tracking_cerrar) NO barre: el gerente que cierra desde el detalle VE el
--     aporte inline (ModeracionCard) y decide con criterio — no se lo pisamos.
--   · Sólo barre los aportes PRE-cierre (los pendientes AL momento de cerrar). Un
--     aporte que la gestoría mande DESPUÉS del cierre NO se toca: puede traer info
--     nueva/contradictoria ("en realidad se rechazó") y DEBE seguir surgiendo
--     pendiente para que gerencia lo revise (coherencia §6 en sentido inverso).
--     Por eso NO se modifica gestor_cargar_avance.
--
-- Reglas CLAUDE.md:
--   · R16 (overloads): CREATE OR REPLACE con FIRMA IDÉNTICA (no se agrega/saca
--     parámetro) → NO crea overload paralelo. Smoke de 0 overloads al pie.
--   · R17 (triggers que escriben en tabla RLS sin policy de write → SECDEF): la
--     función ya es SECURITY DEFINER; el UPDATE a tracking_lineas corre con sus
--     privilegios. tracking_lineas sólo tiene trigger AFTER INSERT
--     (trg_tracking_linea_on_insert) → un UPDATE NO re-notifica a nadie.
--   · R18 (smoke e2e en migs que cambian INSERT/UPDATE de RPC): se ejercita por
--     separado (BEGIN/synthetic/PERFORM tracking_cerrar_auto/verificar/ROLLBACK).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1 · tracking_cerrar_auto (cierre del BOT) + barrido de aportes pendientes.
--     Cuerpo IDÉNTICO al vigente (mig 0627) salvo el bloque marcado "DGG-294".
--     Misma firma → CREATE OR REPLACE (R16 OK, sin overload).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tracking_cerrar_auto(p_tramite_id uuid, p_motivo_cierre text, p_satisfactorio boolean, p_observaciones text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
DECLARE v_descripcion text; v_estado_linea text; v_servicio_codigo text; v_categoria_linea text; v_upd int; v_barridos int;
BEGIN
  IF NOT (private.is_staff() OR (auth.uid() IS NULL AND COALESCE(auth.role(),'') <> 'anon')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;

  PERFORM set_config('app.skip_admin_assert', 'on', true);

  IF p_motivo_cierre IS NULL OR length(trim(p_motivo_cierre)) = 0 THEN
    RAISE EXCEPTION 'El motivo de cierre es obligatorio' USING ERRCODE = '23502'; END IF;
  IF p_satisfactorio IS NULL THEN
    RAISE EXCEPTION 'Debés indicar si el cierre fue satisfactorio' USING ERRCODE = '23502'; END IF;

  SELECT sv.codigo INTO v_servicio_codigo
    FROM public.tramites t LEFT JOIN public.servicios sv ON sv.id = t.servicio_id
   WHERE t.id = p_tramite_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trámite no encontrado' USING ERRCODE = 'P0002'; END IF;

  UPDATE public.tramites
    SET estado='cerrado', fecha_fin=CURRENT_DATE, motivo_cierre=p_motivo_cierre,
        cierre_satisfactorio=p_satisfactorio, resuelto_at=COALESCE(resuelto_at, now()), ultima_actividad_at=now()
   WHERE id = p_tramite_id
     AND estado NOT IN ('cerrado','anulado');   -- idempotencia: ya cerrado/anulado → no-op
  GET DIAGNOSTICS v_upd = ROW_COUNT;
  IF v_upd = 0 THEN
    RETURN;   -- ya estaba cerrado/anulado: no duplicar línea ni aviso al cliente
  END IF;

  v_descripcion := 'Trámite cerrado: ' || p_motivo_cierre || '.';
  IF p_observaciones IS NOT NULL AND length(trim(p_observaciones)) > 0 THEN
    v_descripcion := v_descripcion || ' ' || trim(p_observaciones); END IF;
  v_estado_linea := CASE WHEN p_satisfactorio THEN 'finalizado' ELSE 'frustrado' END;

  v_categoria_linea := CASE WHEN NOT p_satisfactorio THEN 'cierre_frustrado'
                            WHEN v_servicio_codigo = 'rpac_certificado' THEN 'certificado_emitido'
                            ELSE 'cierre' END;

  INSERT INTO public.tracking_lineas (tramite_id, categoria, descripcion, estado_asociado, archivos_urls, autor_id, visible_cliente)
  VALUES (p_tramite_id, v_categoria_linea, v_descripcion, v_estado_linea, '{}'::text[], NULL, true);

  -- DGG-294 · barrido de aportes de gestoría PENDIENTES → INTERNO. El trámite
  -- acaba de cerrarse y ya publicó su línea de cierre al cliente; cualquier aporte
  -- de la gestoría que seguía esperando moderación queda como registro interno
  -- (no visible al cliente) para vaciar la cola de Moderación / el banner. Mismo
  -- efecto que la rama 'interno' de tracking_moderar_gestor_avance (mig 0215).
  -- moderada_por = auth.uid() → NULL en el bot/cron (igual que autor_id de la
  -- línea de cierre); auditable como "lo cerró el agente".
  UPDATE public.tracking_lineas
     SET moderacion_estado = 'interno',
         visible_cliente   = false,
         moderada_at       = now(),
         moderada_por      = auth.uid()
   WHERE tramite_id = p_tramite_id
     AND categoria = 'gestor_avance'
     AND moderacion_estado = 'pendiente';
  GET DIAGNOSTICS v_barridos = ROW_COUNT;
  IF v_barridos > 0 THEN
    RAISE NOTICE 'DGG-294 · trámite % cerrado por el agente: % aporte(s) de gestoría pasaron a interno.', p_tramite_id, v_barridos;
  END IF;
END; $function$;

REVOKE EXECUTE ON FUNCTION public.tracking_cerrar_auto(uuid, text, boolean, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.tracking_cerrar_auto(uuid, text, boolean, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2 · Backfill de los huérfanos actuales: aportes de gestoría PENDIENTES cuyo
--     trámite YA está 'cerrado'. Hoy son 2 (TRM-2026-00268, TRM-2026-00254),
--     ambos notas redundantes de "trámite finalizado" (inspeccionadas), por eso
--     es seguro catalogarlos internos. Scope = 'cerrado' (mismo estado que fija
--     el fix forward); cancelado/anulado NO se barren a ciegas: si aparecieran,
--     se dejan surgir para revisión humana. Silencioso (tracking_lineas sólo
--     notifica en AFTER INSERT; esto es un UPDATE).
-- ---------------------------------------------------------------------------
UPDATE public.tracking_lineas tl
   SET moderacion_estado = 'interno',
       visible_cliente   = false,
       moderada_at       = now()
  FROM public.tramites t
 WHERE tl.tramite_id = t.id
   AND tl.categoria = 'gestor_avance'
   AND tl.moderacion_estado = 'pendiente'
   AND t.estado = 'cerrado';

-- ---------------------------------------------------------------------------
-- 3 · Smokes de cierre de chunk.
-- ---------------------------------------------------------------------------
DO $smoke$
DECLARE v_overloads int; v_restan int;
BEGIN
  -- R16: ninguna RPC pública con 2+ firmas.
  SELECT count(*) INTO v_overloads FROM (
    SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' GROUP BY p.proname HAVING count(*) > 1
  ) q;
  IF v_overloads > 0 THEN
    RAISE EXCEPTION 'DGG-294 · hay % RPC(s) public con overloads — revisar antes de cerrar', v_overloads;
  END IF;
  -- Resultado del backfill: 0 pendientes de gestoría sobre trámites cerrados.
  SELECT count(*) INTO v_restan
    FROM public.tracking_lineas tl JOIN public.tramites t ON t.id = tl.tramite_id
   WHERE tl.categoria='gestor_avance' AND tl.moderacion_estado='pendiente' AND t.estado='cerrado';
  RAISE NOTICE 'DGG-294 · smoke OK · overloads public=% · aportes pendientes sobre trámites cerrados tras backfill=%', v_overloads, v_restan;
END;
$smoke$;
