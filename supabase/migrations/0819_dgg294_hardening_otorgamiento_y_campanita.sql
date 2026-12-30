-- 0819_dgg294_hardening_otorgamiento_y_campanita.sql
-- =============================================================================
-- DGG-294 (parte 2 · §6 hardening) · E-GG-376 · E-GG-377
-- Dos hallazgos de la doble auditoría §6 del barrido de aportes (mig 0818):
--
-- ── E-GG-376 (CRÍTICO · regresión latente que introduce el barrido) ──────────
-- El agente de cierre puede auto-cerrar una RENOVACIÓN que trae un aporte de
-- gestoría PENDIENTE con una PROPUESTA DE OTORGAMIENTO sin asentar
-- (otorgamiento->'propuesto' = {matricula,legajo,fecha_emision,fecha_vencimiento}).
-- El gate `sin_otorg` (agente_cierre_detectar, mig 0597) sólo verifica que la
-- ficha TENGA matrícula+legajo; en una renovación ya los tiene del ciclo previo
-- → sin_otorg=FALSE → el agente cierra. Antes de 0818 el aporte quedaba PENDIENTE
-- y gerencia lo publicaba (y así asentaba el NUEVO vencimiento en la ficha; sólo
-- 'publicar' asienta — 'interno'/'descartar' jamás tocan la ficha, mig 0448).
-- CON 0818 el barrido lo pasa a 'interno' → el nuevo vencimiento se pierde en
-- silencio → la alarma de renovación 45/30/15 (sync 0444) queda en la fecha
-- vieja. Los 2 casos reales (TRM-00268/00254) tenían otorgamiento=NULL (nota de
-- texto), así que no se disparó; pero el hueco es alcanzable en cuanto una
-- renovación traiga propuesta de otorgamiento pendiente al momento del cierre.
--   FIX (fail-safe, doble):
--   (a) agente_cierre_detectar: NUEVO bloqueo `otorg_pendiente` → el agente NO
--       auto-cierra un trámite con un gestor_avance pendiente cuya propuesta de
--       otorgamiento no está asentada; lo reporta "a revisar" ("publicá el aporte
--       antes de cerrar"). Así el barrido nunca corre sobre ese trámite.
--   (b) tracking_cerrar_auto: el barrido EXCLUYE los aportes con propuesta de
--       otorgamiento sin asentar (red de seguridad por si se llama el cierre bot
--       salteando la detección) → nunca entierra un otorgamiento sin asentar.
--   (La primera matrícula/inscripción ya estaba protegida: sin matrícula+legajo
--    en la ficha → sin_otorg=TRUE → el agente ya la bloqueaba.)
--
-- ── E-GG-377 (coherencia §6(a) fan-out · pre-existente, se salda acá) ─────────
-- La campanita (notificaciones_internas tipo='tracking_gestor_avance') se CREA al
-- entrar el aporte (trigger AFTER INSERT, mig 0215) y NO la retracta NINGÚN
-- camino de moderación — ni el 'interno'/'descartar'/'publicar' manual
-- (tracking_moderar_gestor_avance) ni el barrido 0818. Quedan badges "aporte
-- PENDIENTE de revisión" apuntando a trámites ya cerrados/moderados (42 sin leer
-- hoy). La cola de Moderación y el banner SÍ se vacían (filtran 'pendiente'),
-- pero la campanita no → "la novedad desaparece en todas las superficies menos
-- una". No es regresión de 0818 (el manual tiene el mismo hueco), pero el chunk
-- lo toca de cerca → se salda (premisa #0 "cero pendientes").
--   FIX: UN trigger AFTER UPDATE OF moderacion_estado en tracking_lineas que, al
--   salir el aporte de 'pendiente' (por CUALQUIER vía: barrido del agente,
--   moderación manual, o futura), marca leída+archivada la campanita de esa
--   línea. + backfill de las colgadas.
--
-- Reglas CLAUDE.md:
--   · R16: agente_cierre_detectar y tracking_cerrar_auto se recrean con FIRMA
--     IDÉNTICA (CREATE OR REPLACE, 0 overloads). Smoke al pie.
--   · R17: el nuevo trigger escribe en notificaciones_internas (RLS) → la función
--     es SECURITY DEFINER + SET search_path. Smoke verifica prosecdef.
--   · R18: e2e real por separado (BEGIN/synthetic/PERFORM/verificar/ROLLBACK)
--     para el bloqueo de detección, la red de seguridad del barrido y el trigger
--     de campanita.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1 · agente_cierre_detectar + bloqueo `otorg_pendiente` (E-GG-376a).
--     Cuerpo IDÉNTICO al vigente (mig 0597) salvo: (i) nueva columna
--     `otorg_pendiente` en `cand`, (ii) `AND NOT otorg_pendiente` en es_cerrable,
--     (iii) nueva rama de `motivo`. LANGUAGE sql → el body se valida al CREATE
--     (una columna mal escrita hace fallar la migración acá, no en runtime).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.agente_cierre_detectar()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
WITH cand AS (
  SELECT t.id AS tramite_id, t.categoria, t.servicio_id, sv.codigo AS servicio_codigo,
         t.administracion_id, t.comprobante_id, t.created_at, t.resuelto_at,
         (now()::date - t.created_at::date) AS dias_abierto,
         (now()::date - COALESCE(t.resuelto_at, t.created_at)::date) AS dias_resuelto,
         sv.nombre AS servicio, a.nombre AS cliente, a.legajo_rpac AS legajo, a.matricula_rpac AS matricula,
         a.matricula_rpac_vencimiento AS venc_ficha,
         CASE WHEN t.categoria='consulta_juridica' THEN 'juridica'
              WHEN t.categoria='curso' THEN 'curso'
              ELSE 'principal' END AS track,
         public.cobro_pendiente(t) AS impago,
         (EXISTS (SELECT 1 FROM public.servicios s2 WHERE s2.id=t.servicio_id
                    AND GREATEST(COALESCE(s2.precio_publico,0),COALESCE(s2.precio_cliente,0),COALESCE(s2.precio_base,0))>0)
          AND NOT EXISTS (SELECT 1 FROM public.comprobantes c WHERE c.estado<>'anulado'
                    AND (c.id=t.comprobante_id OR c.id IN (SELECT so.comprobante_id FROM public.solicitudes so
                                      WHERE so.tramite_id=t.id AND so.comprobante_id IS NOT NULL)))) AS arancelado_sin_comp,
         (t.categoria IN ('matricula','renovacion') AND NOT (NULLIF(btrim(a.matricula_rpac),'') IS NOT NULL
                   AND NULLIF(btrim(a.legajo_rpac),'') IS NOT NULL)) AS sin_otorg,
         -- E-GG-376a · aporte de gestoría PENDIENTE con una propuesta de
         -- otorgamiento SIN ASENTAR (solo 'publicar' la asienta; 'interno'/
         -- 'descartar'/barrido no). Si existe, NO auto-cerrar: el cierre
         -- automático dejaría el aporte interno y se perdería el dato (p.ej. el
         -- nuevo vencimiento de una renovación). Vale para matrícula y renovación
         -- (otorgamiento sólo aplica a RPAC).
         (t.categoria IN ('matricula','renovacion') AND EXISTS (
            SELECT 1 FROM public.tracking_lineas tl
            WHERE tl.tramite_id = t.id
              AND tl.categoria = 'gestor_avance'
              AND tl.moderacion_estado = 'pendiente'
              AND jsonb_typeof(tl.otorgamiento->'propuesto') = 'object'
              AND EXISTS (SELECT 1 FROM jsonb_each_text(tl.otorgamiento->'propuesto') e
                          WHERE NULLIF(btrim(e.value),'') IS NOT NULL)
         )) AS otorg_pendiente,
         CASE sv.codigo WHEN 'rpac_inscripcion' THEN 'ADMINISTRADOR DE CONSORCIOS'
           WHEN 'rpac_inscripcion_juridica' THEN 'ADMINISTRADOR DE CONSORCIOS'
           WHEN 'rpac_renovacion' THEN 'RENOVACION DE MATRICULA'
           WHEN 'rpac_certificado' THEN 'CERTIFICADO DE ACREDITACION' ELSE NULL END AS exp_esperado,
         CASE sv.codigo WHEN 'rpac_certificado' THEN 'NOTIFICADO OFICIOS' WHEN 'rpac_inscripcion' THEN 'INSCRIPTO'
           WHEN 'rpac_inscripcion_juridica' THEN 'INSCRIPTO' WHEN 'rpac_renovacion' THEN 'INSCRIPTO' ELSE NULL END AS estado_ok,
         CASE WHEN sv.codigo='rpac_certificado' THEN 25 ELSE 300 END AS acuse_cap_dias,
         (t.categoria='curso' AND EXISTS (
            SELECT 1 FROM public.curso_matriculas cm JOIN public.certificados cert ON cert.matricula_id=cm.id
            WHERE cm.tramite_id=t.id AND cm.estado='completada' AND cert.revocado_at IS NULL
              AND ((cert.descargado_alumno_at IS NOT NULL AND now()-cert.descargado_alumno_at > interval '30 days')
                   OR (cert.descargado_alumno_at IS NULL AND cert.emitido_at IS NOT NULL AND now()-cert.emitido_at > interval '30 days'))
         )) AS curso_cerrable,
         (t.categoria='curso' AND EXISTS (SELECT 1 FROM public.curso_matriculas cm WHERE cm.tramite_id=t.id AND cm.estado='completada')) AS curso_egresado,
         (t.categoria='consulta_juridica' AND EXISTS (
            SELECT 1 FROM public.tracking_lineas tl
            WHERE tl.tramite_id=t.id AND tl.visible_cliente=true AND tl.categoria='gestor_avance'
         )) AS juridica_respondida
  FROM public.tramites t JOIN public.administraciones a ON a.id = t.administracion_id
  LEFT JOIN public.servicios sv ON sv.id = t.servicio_id
  WHERE t.estado = 'resuelto'
    AND (now() - COALESCE(t.resuelto_at, t.created_at))
        > (COALESCE((SELECT agente_cierre_dias FROM public.config_global LIMIT 1), 25) * interval '1 day')
    AND (t.categoria <> 'curso' OR sv.codigo IN ('curso_actualizacion_rpac','curso_formacion_rpac'))
),
tx AS (
  SELECT c.tramite_id, (tc.legajo IS NOT NULL) AS tiene_cache, tc.consultado_at,
    (SELECT jsonb_build_object('estado', e->>'estado', 'tramite', e->>'tramite', 'fecha', e->>'fecha', 'numero', e->>'numero')
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(tc.payload->'expedientes')='array' THEN tc.payload->'expedientes' ELSE '[]'::jsonb END) e
      WHERE c.exp_esperado IS NOT NULL AND e->>'tramite' = c.exp_esperado
        AND private.tramix_fecha(e->>'fecha') IS NOT NULL
        AND private.tramix_fecha(e->>'fecha') BETWEEN (c.created_at::date - 7)
            AND LEAST(now()::date + 7, c.created_at::date + c.acuse_cap_dias)
      ORDER BY abs(private.tramix_fecha(e->>'fecha') - c.created_at::date) ASC,
               private.tramix_fecha(e->>'fecha') DESC NULLS LAST, (e->>'numero') DESC NULLS LAST
      LIMIT 1) AS ult
  FROM cand c
  LEFT JOIN public.tramix_cache tc
    ON tc.legajo = regexp_replace(COALESCE(c.legajo,''), '[^0-9]', '', 'g') AND c.track='principal'
),
ev AS (
  SELECT c.*, x.tiene_cache, x.consultado_at, x.ult, (x.ult->>'estado' = c.estado_ok) AS estado_confirma,
    (x.consultado_at IS NOT NULL
       AND x.consultado_at >= (date_trunc('day', now() AT TIME ZONE 'America/Argentina/Buenos_Aires') AT TIME ZONE 'America/Argentina/Buenos_Aires')) AS fresco,
    (x.ult IS NOT NULL) AS anclado
  FROM cand c JOIN tx x ON x.tramite_id=c.tramite_id
),
evw AS (
  SELECT ev.*,
    (exp_esperado IS NOT NULL AND (ult->>'numero') IS NOT NULL
     AND count(*) FILTER (WHERE track='principal' AND (ult->>'numero') IS NOT NULL)
         OVER (PARTITION BY regexp_replace(COALESCE(legajo,''), '[^0-9]', '', 'g'), exp_esperado, (ult->>'numero')) > 1) AS ambiguo_multi
  FROM ev
),
dec AS (
  SELECT evw.*,
    (NOT(impago OR arancelado_sin_comp OR sin_otorg OR otorg_pendiente) AND (
       (track='principal' AND exp_esperado IS NOT NULL AND NOT ambiguo_multi AND tiene_cache AND estado_confirma AND fresco)
       OR (track='juridica' AND juridica_respondida)
       OR (track='curso' AND curso_cerrable)
    )) AS es_cerrable,
    (track='curso' AND NOT curso_cerrable) AS curso_no_listo
  FROM evw
)
SELECT COALESCE(jsonb_agg(jsonb_build_object(
  'tramite_id', tramite_id, 'track', track, 'categoria', categoria, 'servicio', servicio,
  'servicio_codigo', servicio_codigo, 'cliente', cliente, 'administracion_id', administracion_id,
  'legajo', legajo, 'matricula', matricula, 'venc_ficha', venc_ficha,
  'dias_abierto', dias_abierto, 'dias_resuelto', dias_resuelto,
  'curso_estado', CASE WHEN track='curso' AND NOT curso_egresado THEN 'cursando'
                       WHEN track='curso' AND NOT curso_cerrable THEN 'espera_cert'
                       ELSE NULL END,
  'bloqueos', CASE WHEN curso_no_listo THEN '[]'::jsonb ELSE
    ((CASE WHEN impago THEN jsonb_build_array('impago') ELSE '[]'::jsonb END)
     || (CASE WHEN arancelado_sin_comp THEN jsonb_build_array('arancelado_sin_comprobante') ELSE '[]'::jsonb END)
     || (CASE WHEN sin_otorg THEN jsonb_build_array('sin_otorgamiento') ELSE '[]'::jsonb END)
     || (CASE WHEN otorg_pendiente THEN jsonb_build_array('otorgamiento_pendiente') ELSE '[]'::jsonb END)) END,
  'tramix', CASE WHEN track<>'principal' THEN jsonb_build_object('estado','n/a')
                 WHEN exp_esperado IS NULL THEN jsonb_build_object('estado','servicio_no_mapeado')
                 WHEN NOT tiene_cache THEN jsonb_build_object('estado','sin_cache')
                 WHEN ult IS NULL THEN jsonb_build_object('estado','sin_expediente')
                 ELSE ult || jsonb_build_object('fresco',fresco) END,
  'decision', CASE WHEN es_cerrable THEN 'cerrar_limpio'
     WHEN curso_no_listo THEN 'reportar_revision'
     WHEN impago OR arancelado_sin_comp OR sin_otorg THEN 'reportar_bloqueo'
     ELSE 'reportar_revision' END,
  'cierre', CASE WHEN es_cerrable THEN CASE track
      WHEN 'juridica' THEN jsonb_build_object('satisfactorio', true, 'motivo', 'Consulta jurídica resuelta',
        'observaciones', 'Tu consulta jurídica fue resuelta: nuestro Equipo de Consultoría Jurídica te envió la respuesta (podés verla en el detalle de este trámite, dentro de tu portal). Quedamos a disposición para lo que necesites. ¡Gracias por confiar en Gestión Global!')
      WHEN 'curso' THEN jsonb_build_object('satisfactorio', true, 'motivo', 'Curso finalizado',
        'observaciones', 'Creemos que la jerarquización de la profesión va de la mano de la capacitación y la excelencia académica. Estamos muy contentos de que hayas cursado con nosotros. Esperamos que hayas disfrutado el contenido y quedamos a tu disposición para seguir trabajando codo a codo. ¡Gracias por confiar en Gestión Global!')
      ELSE jsonb_build_object('satisfactorio', true,
        'motivo', CASE servicio_codigo WHEN 'rpac_certificado' THEN 'Certificado de acreditación emitido'
                                       WHEN 'rpac_renovacion' THEN 'Matrícula renovada' ELSE 'Matrícula otorgada' END,
        'observaciones', 'Verificamos en la Mesa de Entradas (RPAC · Pcia. de Bs. As.) que tu '||
          CASE servicio_codigo WHEN 'rpac_certificado' THEN 'Certificado de Acreditación fue EMITIDO'
                               WHEN 'rpac_renovacion' THEN 'renovación de matrícula fue OTORGADA'
                               ELSE 'matrícula fue OTORGADA' END ||
          ' el '||COALESCE(ult->>'fecha','')||'. El RPAC te lo notifica por correo a tu casilla declarada; '||
          'además podés consultarlo desde nuestro acceso a la Mesa de Entradas, en tu portal. '||
          '¡Gracias por confiar en Gestión Global! Quedamos a disposición para seguir trabajando juntos.')
      END ELSE NULL END,
  'motivo', (CASE
     WHEN es_cerrable AND track='juridica' THEN 'Resuelto + respuesta del Equipo de Consultoría Jurídica visible en el portal → cerrable'
     WHEN es_cerrable AND track='curso' THEN 'Egresó + certificado disponible hace +30 días → cerrable'
     WHEN es_cerrable THEN 'TRAMIX confirma '||exp_esperado||' = '||estado_ok||' (exp. '||COALESCE(ult->>'numero','?')||') → cerrable'
     WHEN track='curso' AND NOT curso_egresado THEN 'Curso aún no egresado (matrícula no completada) — en marcha'
     WHEN track='curso' AND NOT curso_cerrable THEN 'Egresó pero el certificado es reciente (<30 días) o fue revocado — esperar/revisar'
     WHEN impago THEN 'Cobro pendiente (impago/parcial)'
     WHEN arancelado_sin_comp THEN 'Servicio arancelado sin comprobante emitido'
     WHEN sin_otorg THEN 'Falta matrícula+legajo RPAC en la ficha (cargar otorgamiento)'
     WHEN otorg_pendiente THEN 'Aporte de gestoría con otorgamiento (matrícula/vencimiento) sin asentar en la ficha — publicá el aporte antes de cerrar (el cierre automático lo dejaría interno y se perdería el dato)'
     WHEN track='juridica' AND NOT juridica_respondida THEN 'Resuelto pero sin respuesta visible al cliente en el tracking — revisar antes de cerrar'
     WHEN track='principal' AND ambiguo_multi THEN '2+ trámites del mismo tipo mapean al MISMO expediente de TRAMIX ('||COALESCE(ult->>'numero','?')||') — cerrar a mano para no cruzar expedientes'
     WHEN track='principal' AND exp_esperado IS NULL THEN 'Servicio sin regla TRAMIX definida — revisar manual'
     WHEN track='principal' AND NOT tiene_cache THEN 'Sin verificación TRAMIX (falta scrapear el legajo)'
     WHEN track='principal' AND ult IS NULL THEN 'TRAMIX sin expediente de '||exp_esperado||' en la ventana del trámite — revisar (puede ser de otro ciclo o aún no emitido)'
     WHEN track='principal' AND NOT estado_confirma AND ult->>'estado'='OBSERVADO' THEN 'TRAMIX: '||exp_esperado||' OBSERVADO — revisar'
     WHEN track='principal' AND NOT estado_confirma THEN 'TRAMIX: '||exp_esperado||' en estado "'||(ult->>'estado')||'" (no terminal) — revisar'
     WHEN track='principal' AND NOT fresco THEN 'Verificación TRAMIX vencida (hay que re-scrapear el legajo hoy)'
     ELSE 'Revisar' END)
   || CASE WHEN track='curso' AND curso_cerrable AND (impago OR arancelado_sin_comp)
           THEN ' · el curso ya egresó y tiene certificado +30 días (sólo falta resolver el bloqueo para cerrar)'
           ELSE '' END
) ORDER BY (CASE WHEN es_cerrable THEN 0 WHEN curso_no_listo THEN 1 WHEN impago OR arancelado_sin_comp OR sin_otorg THEN 2 ELSE 1 END), track, cliente), '[]'::jsonb)
FROM dec;
$function$;

-- ---------------------------------------------------------------------------
-- 2 · tracking_cerrar_auto — recrea el cuerpo vigente (mig 0818) con los
--     comentarios fieles (parity repo↔prod) + red de seguridad E-GG-376b: el
--     barrido EXCLUYE los aportes con propuesta de otorgamiento sin asentar.
--     Misma firma → CREATE OR REPLACE (R16 OK).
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
  -- E-GG-376b (red de seguridad): NO barrer un aporte que trae una propuesta de
  -- otorgamiento SIN ASENTAR — pasarlo a interno perdería el dato (p.ej. el nuevo
  -- vencimiento de una renovación). agente_cierre_detectar ya evita auto-cerrar
  -- estos casos; esto cubre una llamada directa al cierre bot que saltee la
  -- detección. El aporte queda pendiente para que gerencia lo publique/asiente.
  UPDATE public.tracking_lineas
     SET moderacion_estado = 'interno',
         visible_cliente   = false,
         moderada_at       = now(),
         moderada_por      = auth.uid()
   WHERE tramite_id = p_tramite_id
     AND categoria = 'gestor_avance'
     AND moderacion_estado = 'pendiente'
     AND COALESCE(
           jsonb_typeof(otorgamiento->'propuesto') = 'object'
           AND EXISTS (SELECT 1 FROM jsonb_each_text(otorgamiento->'propuesto') e
                       WHERE NULLIF(btrim(e.value),'') IS NOT NULL),
           false) = false;
  GET DIAGNOSTICS v_barridos = ROW_COUNT;
  IF v_barridos > 0 THEN
    RAISE NOTICE 'DGG-294 · trámite % cerrado por el agente: % aporte(s) de gestoría pasaron a interno.', p_tramite_id, v_barridos;
  END IF;
END; $function$;

REVOKE EXECUTE ON FUNCTION public.tracking_cerrar_auto(uuid, text, boolean, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.tracking_cerrar_auto(uuid, text, boolean, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3 · Campanita: resolver la notificación 'tracking_gestor_avance' cuando el
--     aporte sale de 'pendiente' por CUALQUIER vía (E-GG-377).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.tracking_gestor_avance_notif_resolver()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER            -- R17: escribe en notificaciones_internas (RLS)
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Marca leída + archivada la campanita de gerencia de ESTA línea (match por
  -- payload->>'linea_id'; se compara tl.id::text para no castear texto no
  -- confiable a uuid). COALESCE conserva un timestamp previo si ya lo tenía.
  UPDATE public.notificaciones_internas
     SET leido_at     = COALESCE(leido_at, now()),
         archivado_at = COALESCE(archivado_at, now())
   WHERE tipo = 'tracking_gestor_avance'
     AND payload->>'linea_id' = NEW.id::text
     AND (leido_at IS NULL OR archivado_at IS NULL);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_tracking_gestor_avance_notif_resolver ON public.tracking_lineas;
CREATE TRIGGER trg_tracking_gestor_avance_notif_resolver
  AFTER UPDATE OF moderacion_estado ON public.tracking_lineas
  FOR EACH ROW
  WHEN (OLD.moderacion_estado = 'pendiente'
        AND NEW.moderacion_estado IS DISTINCT FROM 'pendiente'
        AND NEW.categoria = 'gestor_avance')
  EXECUTE FUNCTION private.tracking_gestor_avance_notif_resolver();

-- ---------------------------------------------------------------------------
-- 4 · Backfill de las campanitas colgadas: notifs 'tracking_gestor_avance' sin
--     leer/archivar cuya línea YA no está pendiente (moderada o barrida).
-- ---------------------------------------------------------------------------
UPDATE public.notificaciones_internas ni
   SET leido_at     = COALESCE(ni.leido_at, now()),
       archivado_at = COALESCE(ni.archivado_at, now())
 WHERE ni.tipo = 'tracking_gestor_avance'
   AND (ni.leido_at IS NULL OR ni.archivado_at IS NULL)
   AND EXISTS (SELECT 1 FROM public.tracking_lineas tl
               WHERE tl.id::text = ni.payload->>'linea_id'
                 AND tl.categoria = 'gestor_avance'
                 AND tl.moderacion_estado IS DISTINCT FROM 'pendiente');

-- ---------------------------------------------------------------------------
-- 5 · Smokes de cierre de chunk.
-- ---------------------------------------------------------------------------
DO $smoke$
DECLARE v_overloads int; v_secdef boolean; v_restan int;
BEGIN
  -- R16: ninguna RPC pública con 2+ firmas.
  SELECT count(*) INTO v_overloads FROM (
    SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' GROUP BY p.proname HAVING count(*) > 1
  ) q;
  IF v_overloads > 0 THEN
    RAISE EXCEPTION 'DGG-294 · hay % RPC(s) public con overloads — revisar antes de cerrar', v_overloads;
  END IF;

  -- R17: la función del trigger de campanita es SECURITY DEFINER.
  SELECT p.prosecdef INTO v_secdef FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='private' AND p.proname='tracking_gestor_avance_notif_resolver';
  IF v_secdef IS NOT TRUE THEN
    RAISE EXCEPTION 'E-GG-377 · tracking_gestor_avance_notif_resolver debe ser SECURITY DEFINER (R17)';
  END IF;

  -- Backfill: 0 campanitas colgadas (sin leer) cuya línea ya no está pendiente.
  SELECT count(*) INTO v_restan
    FROM public.notificaciones_internas ni
   WHERE ni.tipo='tracking_gestor_avance' AND (ni.leido_at IS NULL OR ni.archivado_at IS NULL)
     AND EXISTS (SELECT 1 FROM public.tracking_lineas tl
                 WHERE tl.id::text = ni.payload->>'linea_id'
                   AND tl.categoria='gestor_avance' AND tl.moderacion_estado IS DISTINCT FROM 'pendiente');
  RAISE NOTICE 'DGG-294 p2 · smoke OK · overloads public=% · trigger SECDEF=% · campanitas colgadas tras backfill=%', v_overloads, v_secdef, v_restan;
END;
$smoke$;
