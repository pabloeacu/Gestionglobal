-- 0808 · DGG-291 · Coherencia de los lectores con la DDJJ CABA (E-GG-360)
--
-- La mig 0807 materializó la DDJJ CABA como filas en `vencimientos`
-- (tipo='ddjj_anual', jurisdiccion='caba', origen='gestion_global') para darle
-- agenda/aviso al cliente. El edge dispatch ya trata esa DDJJ como "agenda del
-- cliente, no trabajo de GG" (suprime el push al gerente). Pero esa intención NO
-- se propagó a los lectores de `vencimientos`, y al existir ahora las filas CABA
-- aparecen incoherencias (latentes, recién en Sep–Nov 2027, pero reales):
--
--   G1 (cliente): la card de oportunidad `ddjj_proxima` del dashboard dispara a
--       ≤60d con copy/CTA PBA ("Iniciar DDJJ" → /formulario/ddjj-anual) también
--       para CABA, contradiciendo el mail CABA ("esta la presentás vos").
--   G2 (gerencia): `proximos_vencimientos` (agenda + widget) muestra la DDJJ CABA
--       como si fuera trabajo de GG.
--   G3 (gerencia): `kpis_dashboard_global` cuenta la DDJJ CABA en "vencimientos
--       próximos (30d)", inflando una métrica de carga de trabajo de GG.
--
-- Fix coordinado (misma raíz): el cliente SIGUE viendo su DDJJ CABA (banner
-- /portal/ddjj + home 90d + mail + campanita), pero con copy/CTA CORRECTOS (G1);
-- y las superficies de CARGA DE TRABAJO de GERENCIA la EXCLUYEN (G2/G3), coherente
-- con la supresión de push del edge. Nota de producto: si se prefiere que gerencia
-- SÍ vea la DDJJ CABA en su agenda, revertir G2/G3 (el cliente no depende de ellas).

-- ─────────────────────────────── G1 ───────────────────────────────
-- cliente_portal_dashboard: la card `ddjj_proxima` se bifurca por la jurisdicción
-- de la PROPIA fila DDJJ (no por v_jur, para resolver bien admins con doble
-- matrícula). PBA conserva la card actual; CABA aclara que la presenta el cliente
-- y apunta al portal DDJJ (link + credenciales + instructivo), no al formulario GG.
CREATE OR REPLACE FUNCTION public.cliente_portal_dashboard()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
DECLARE
  v_admin_id uuid; v_admin record; v_deuda record; v_clase_hoy jsonb; v_webinar_proximo jsonb;
  v_ultimo_tramite jsonb; v_tramites_abiertos int; v_cursos_activos jsonb; v_vencimientos_proximos jsonb;
  v_oportunidades jsonb := '[]'::jsonb; v_cands jsonb := '[]'::jsonb;
  v_has_matricula boolean; v_matriculado boolean; v_ddjj_presentada boolean; v_tiene_deuda boolean;
  v_recien_llegado boolean; v_puede_crosssell boolean; v_dias_a_renovacion int; v_tiene_actualizacion_movil boolean;
  v_proxima_ddjj record; v_webinar_destacado record; v_hizo_caba boolean; v_ofrece boolean;
  v_toques_hoy text[] := '{}';
  v_mes int := EXTRACT(MONTH FROM (now() AT TIME ZONE 'America/Argentina/Buenos_Aires'))::int;
  v_renovacion_en_curso boolean;
  me record; v_jur text;
  v_mat_nro text; v_mat_venc date;
  v_decl_cta text; v_decl_label text; v_decl_nom text;
BEGIN
  v_admin_id := private.current_administracion_id();
  IF v_admin_id IS NULL THEN RETURN jsonb_build_object('error', 'no_administracion_context'); END IF;
  SELECT id, codigo, nombre, responsable_nombre, responsable_apellido,
         matricula_rpac, matricula_rpac_fecha, matricula_rpac_vencimiento,
         matricula_rpa, matricula_rpa_vencimiento, foto_url, created_at, ofrecimientos_habilitados
    INTO v_admin FROM public.administraciones WHERE id = v_admin_id;
  SELECT * INTO me FROM public.matricula_extra
    WHERE administracion_id = v_admin_id ORDER BY jurisdiccion LIMIT 1;
  v_has_matricula := v_admin.matricula_rpac IS NOT NULL OR me.id IS NOT NULL;
  v_ofrece := COALESCE(v_admin.ofrecimientos_habilitados, true);
  v_hizo_caba := private.gg_admin_hizo_curso_caba(v_admin_id);
  SELECT COALESCE(array_agg(DISTINCT ol.codigo), '{}') INTO v_toques_hoy
  FROM public.ofrecimientos_log ol
  WHERE ol.administracion_id = v_admin_id AND ol.canal = 'banner'
    AND ol.ciclo_ancla = (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
  v_matriculado := v_has_matricula OR EXISTS (
    SELECT 1 FROM public.tramites t JOIN public.servicios s ON s.id = t.servicio_id
    WHERE t.administracion_id = v_admin_id AND t.estado = 'cerrado'
      AND s.codigo IN ('rpac_inscripcion','rpac_inscripcion_juridica','rpac_renovacion'));
  v_jur := CASE WHEN me.id IS NOT NULL AND v_admin.matricula_rpac IS NULL THEN me.jurisdiccion::text
                WHEN v_matriculado THEN 'pba' ELSE NULL END;
  v_mat_nro  := COALESCE(v_admin.matricula_rpac, me.matricula_nro);
  v_mat_venc := COALESCE(v_admin.matricula_rpac_vencimiento, me.matricula_vencimiento);
  SELECT EXISTS (
    SELECT 1 FROM public.tramites t
    WHERE t.administracion_id = v_admin_id AND t.categoria = 'renovacion'
      AND t.estado IN ('abierto','en_progreso','esperando_cliente')
  ) INTO v_renovacion_en_curso;
  v_dias_a_renovacion := CASE WHEN v_admin.matricula_rpac_vencimiento IS NULL THEN NULL
    ELSE (v_admin.matricula_rpac_vencimiento - CURRENT_DATE)::int END;
  SELECT * INTO v_deuda FROM public.cliente_deuda_neta(v_admin_id);
  v_tiene_deuda := COALESCE(v_deuda.total, 0) > 0;
  v_recien_llegado := (now() - v_admin.created_at) < interval '15 days';
  v_puede_crosssell := NOT v_recien_llegado;
  SELECT jsonb_build_object('encuentro_id', e.id, 'curso_id', c.id, 'curso_slug', c.slug,
    'curso_titulo', c.titulo, 'encuentro_titulo', e.titulo, 'fecha_hora', e.fecha_hora,
    'minutos_para_inicio', EXTRACT(EPOCH FROM (e.fecha_hora - now()))::int / 60, 'duracion_min', e.duracion_min,
    'link_zoom', COALESCE(e.zoom_join_url, e.link_zoom), 'link_webex', e.webex_join_url,
    'plataforma', COALESCE(e.plataforma, 'zoom'), 'iniciado_at', e.iniciado_at) INTO v_clase_hoy
  FROM public.curso_encuentros e JOIN public.cursos c ON c.id = e.curso_id
  WHERE EXISTS (SELECT 1 FROM public.curso_matriculas cm JOIN public.profiles p ON p.id = cm.profile_id
    WHERE cm.curso_id = c.id AND cm.estado = 'activa' AND p.administracion_id = v_admin_id)
    AND private.curso_estado_publicacion(c.activo, c.publicar_at, c.despublicar_at) IN ('publicado','finalizado')
    AND e.fecha_hora BETWEEN (now() - interval '30 minutes') AND (now() + interval '12 hours')
  ORDER BY e.fecha_hora ASC LIMIT 1;
  SELECT jsonb_build_object('webinar_id', w.id, 'titulo', w.titulo, 'fecha_hora', w.fecha_hora,
    'horas_para_inicio', EXTRACT(EPOCH FROM (w.fecha_hora - now())) / 3600, 'plataforma', w.plataforma,
    'link', COALESCE(w.zoom_join_url, w.webex_join_url, w.youtube_live_url), 'status', w.status, 'inscripto', true)
    INTO v_webinar_proximo
  FROM public.webinars w JOIN public.webinar_inscriptos wi ON wi.webinar_id = w.id
  WHERE wi.administracion_id = v_admin_id AND w.fecha_hora >= now() - interval '15 minutes'
    AND w.status IN ('programado','en_curso') ORDER BY w.fecha_hora ASC LIMIT 1;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('matricula_id', cm.id, 'curso_id', c.id, 'curso_slug', c.slug,
    'curso_titulo', c.titulo, 'modalidad', c.modalidad, 'vigencia_hasta', cm.vigencia_hasta,
    'inscripto_at', cm.inscripto_at, 'banner_url', c.banner_url) ORDER BY cm.inscripto_at DESC), '[]'::jsonb)
  INTO v_cursos_activos
  FROM public.curso_matriculas cm JOIN public.cursos c ON c.id = cm.curso_id
  JOIN public.profiles p ON p.id = cm.profile_id
  WHERE p.administracion_id = v_admin_id AND cm.estado = 'activa';
  SELECT COUNT(*) INTO v_tramites_abiertos FROM public.tramites
  WHERE administracion_id = v_admin_id AND estado IN ('abierto','en_progreso','esperando_cliente');
  SELECT jsonb_build_object('id', t.id, 'codigo', t.codigo, 'titulo', t.titulo, 'categoria', t.categoria,
    'estado', t.estado, 'ultima_actividad_at', t.ultima_actividad_at,
    'horas_desde_actividad', EXTRACT(EPOCH FROM (now() - t.ultima_actividad_at)) / 3600) INTO v_ultimo_tramite
  FROM public.tramites t WHERE t.administracion_id = v_admin_id
    AND t.estado IN ('abierto','en_progreso','esperando_cliente')
  ORDER BY t.ultima_actividad_at DESC LIMIT 1;
  -- DGG-234 F9 · excluir origen='declarado': los recordatorios declarados (DGG-231)
  -- tienen su superficie propia (ficha "Tu agenda de avisos" + banners "según tus datos").
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', v.id, 'tipo', v.tipo, 'descripcion', v.descripcion,
    'fecha_vencimiento', v.fecha_vencimiento, 'dias_restantes', (v.fecha_vencimiento - CURRENT_DATE)::int,
    'estado', v.estado, 'consorcio_id', v.consorcio_id, 'sujeto', v.sujeto) ORDER BY v.fecha_vencimiento ASC), '[]'::jsonb)
  INTO v_vencimientos_proximos
  FROM (SELECT * FROM public.vencimientos WHERE administracion_id = v_admin_id AND estado = 'vigente'
      AND origen IS DISTINCT FROM 'declarado'
      AND fecha_vencimiento BETWEEN CURRENT_DATE AND (CURRENT_DATE + INTERVAL '90 days')
      ORDER BY fecha_vencimiento ASC LIMIT 5) v;
  SELECT EXISTS (SELECT 1 FROM public.curso_matriculas cm JOIN public.cursos c ON c.id = cm.curso_id
    LEFT JOIN public.profiles p ON p.id = cm.profile_id
    WHERE COALESCE(cm.administracion_id, p.administracion_id) = v_admin_id AND cm.estado <> 'anulada'
      AND c.jurisdiccion = 'pba' AND c.slug ILIKE '%actualizacion%'
      AND cm.inscripto_at >= now() - interval '12 months') INTO v_tiene_actualizacion_movil;
  -- DGG-291: traemos también la jurisdicción de la DDJJ para bifurcar la card.
  SELECT id, fecha_vencimiento, (fecha_vencimiento - CURRENT_DATE)::int AS dias_restantes, jurisdiccion::text AS jur INTO v_proxima_ddjj
  FROM public.vencimientos WHERE administracion_id = v_admin_id AND tipo = 'ddjj_anual' AND estado = 'vigente'
    AND fecha_vencimiento >= CURRENT_DATE ORDER BY fecha_vencimiento ASC LIMIT 1;
  SELECT w.id, w.titulo, w.fecha_hora, w.descripcion INTO v_webinar_destacado
  FROM public.webinars w WHERE w.status = 'programado' AND w.fecha_hora >= now()
    AND NOT EXISTS (SELECT 1 FROM public.webinar_inscriptos wi WHERE wi.webinar_id = w.id AND wi.administracion_id = v_admin_id)
  ORDER BY w.fecha_hora ASC LIMIT 1;
  v_ddjj_presentada := EXISTS (SELECT 1 FROM public.tramites t JOIN public.servicios s ON s.id = t.servicio_id
    WHERE t.administracion_id = v_admin_id AND s.nombre ILIKE 'Declaraciones juradas%'
      AND t.created_at >= date_trunc('year', now()));
  -- DGG-291: card DDJJ bifurcada por jurisdicción de la fila. CABA = la presenta el
  -- cliente (CTA al portal DDJJ con link+credenciales+instructivo); PBA = GG la gestiona.
  IF v_proxima_ddjj.dias_restantes IS NOT NULL AND v_proxima_ddjj.dias_restantes BETWEEN 0 AND 60 THEN
    IF v_proxima_ddjj.jur = 'caba' THEN
      v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','ddjj_proxima','prioridad',10,'bucket','accion','posponible',false,
        'kicker','TU AGENDA PROFESIONAL','titulo','Tu DDJJ (CABA) vence pronto',
        'descripcion','Tenés '||v_proxima_ddjj.dias_restantes||' día'||CASE WHEN v_proxima_ddjj.dias_restantes=1 THEN '' ELSE 's' END||' para presentar tu Declaración Jurada anual ante el RPA de CABA. La presentás vos: te mostramos el paso a paso.',
        'cta_label','Ver cómo presentarla','cta_path','/portal/ddjj?origen=portal',
        'tone',CASE WHEN v_proxima_ddjj.dias_restantes<=15 THEN 'urgente' WHEN v_proxima_ddjj.dias_restantes<=30 THEN 'alto' ELSE 'medio' END,'icono','file-text'));
    ELSE
      v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','ddjj_proxima','prioridad',10,'bucket','accion','posponible',false,
        'kicker','OBLIGACIÓN ANUAL','titulo','Tu DDJJ vence pronto',
        'descripcion','Tenés '||v_proxima_ddjj.dias_restantes||' día'||CASE WHEN v_proxima_ddjj.dias_restantes=1 THEN '' ELSE 's' END||' para presentar tu Declaración Jurada anual.',
        'cta_label','Iniciar DDJJ','cta_path','/formulario/ddjj-anual?origen=portal',
        'tone',CASE WHEN v_proxima_ddjj.dias_restantes<=15 THEN 'urgente' WHEN v_proxima_ddjj.dias_restantes<=30 THEN 'alto' ELSE 'medio' END,'icono','file-text'));
    END IF;
  END IF;
  IF v_matriculado AND NOT v_renovacion_en_curso AND v_dias_a_renovacion IS NOT NULL AND v_dias_a_renovacion < 0 THEN
    v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','matricula_vencida','prioridad',15,'bucket','accion','posponible',false,
      'kicker','MATRÍCULA VENCIDA','titulo','Tu matrícula RPAC está vencida',
      'descripcion','Tu matrícula venció hace '||abs(v_dias_a_renovacion)||' día'||CASE WHEN v_dias_a_renovacion=-1 THEN '' ELSE 's' END||'. Iniciá la renovación para regularizar tu habilitación.',
      'cta_label','Renovar ahora','cta_path','/formulario/renovacion-rpac?origen=portal','tone','urgente','icono','badge-check'));
  END IF;
  IF v_matriculado AND NOT v_renovacion_en_curso AND v_dias_a_renovacion IS NOT NULL AND v_dias_a_renovacion BETWEEN 0 AND 60 THEN
    v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','renovacion_matricula','prioridad',20,'bucket','accion','posponible',false,
      'kicker','OPORTUNIDAD','titulo','Renová tu matrícula RPAC',
      'descripcion','Tu matrícula vence en '||v_dias_a_renovacion||' día'||CASE WHEN v_dias_a_renovacion=1 THEN '' ELSE 's' END||'. Renová ahora y mantené tu habilitación al día.',
      'cta_label','Iniciar renovación','cta_path','/formulario/renovacion-rpac?origen=portal',
      'tone',CASE WHEN v_dias_a_renovacion<=15 THEN 'urgente' WHEN v_dias_a_renovacion<=30 THEN 'alto' ELSE 'medio' END,'icono','badge-check'));
  END IF;
  IF v_matriculado AND NOT v_renovacion_en_curso AND v_admin.matricula_rpac_vencimiento IS NULL THEN
    DECLARE v_rd_fecha date; v_rd_dias int;
    BEGIN
      SELECT fecha_vencimiento, (fecha_vencimiento - CURRENT_DATE)::int
        INTO v_rd_fecha, v_rd_dias
        FROM public.vencimientos
        WHERE administracion_id = v_admin_id AND tipo = 'renovacion_matricula_declarada'
          AND estado IN ('vigente','vencido') AND pausado_at IS NULL
        ORDER BY fecha_vencimiento ASC LIMIT 1;
      IF v_jur IN ('caba','neuquen') THEN
        v_decl_nom   := CASE WHEN v_jur='caba' THEN 'RPA (CABA)' ELSE 'RPA (Neuquén)' END;
        v_decl_cta   := CASE WHEN v_jur='caba' THEN '/formulario/curso-actualizacion-caba?origen=portal' ELSE '/portal/mi-ficha?origen=portal' END;
        v_decl_label := CASE WHEN v_jur='caba' THEN 'Ver el curso de actualización' ELSE 'Ver mi ficha' END;
        IF v_rd_fecha IS NOT NULL AND v_rd_dias < 0 THEN
          v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','matricula_declarada_vencida','prioridad',16,'bucket','accion','posponible',false,
            'kicker','SEGÚN TUS DATOS','titulo','Tu matrícula figura vencida',
            'descripcion','Según la fecha que cargaste, tu matrícula '||v_decl_nom||' venció el '||to_char(v_rd_fecha,'DD/MM/YYYY')||'.'||
              CASE WHEN v_jur='caba' THEN ' Mantené tu inscripción al día con el curso de actualización anual.' ELSE ' Renovala ante el RPA de Neuquén y actualizá tu ficha.' END,
            'cta_label',v_decl_label,'cta_path',v_decl_cta,'tone','urgente','icono','badge-check'));
        ELSIF v_rd_fecha IS NOT NULL AND v_rd_dias BETWEEN 0 AND 60 THEN
          v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','matricula_declarada_proxima','prioridad',21,'bucket','accion','posponible',false,
            'kicker','SEGÚN TUS DATOS','titulo','Tu matrícula vence pronto',
            'descripcion','Según la fecha que cargaste, tu matrícula '||v_decl_nom||' vence el '||to_char(v_rd_fecha,'DD/MM/YYYY')||' (en '||v_rd_dias||' día'||CASE WHEN v_rd_dias=1 THEN '' ELSE 's' END||').'||
              CASE WHEN v_jur='caba' THEN ' Hacé el curso de actualización CABA para mantenerla al día.' ELSE ' Renovala ante el RPA de Neuquén.' END,
            'cta_label',v_decl_label,'cta_path',v_decl_cta,'tone',CASE WHEN v_rd_dias<=15 THEN 'urgente' ELSE 'alto' END,'icono','badge-check'));
        END IF;
      ELSE
        IF v_rd_fecha IS NOT NULL AND v_rd_dias < 0 THEN
          v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','matricula_declarada_vencida','prioridad',16,'bucket','accion','posponible',false,
            'kicker','SEGÚN TUS DATOS','titulo','Tu matrícula figura vencida',
            'descripcion','Según la fecha que cargaste, tu matrícula venció el '||to_char(v_rd_fecha,'DD/MM/YYYY')||'. Si ya la renovaste, actualizá tu agenda; si no, la renovamos por vos.',
            'cta_label','Renovar matrícula','cta_path','/formulario/renovacion-rpac?origen=portal','tone','urgente','icono','badge-check'));
        ELSIF v_rd_fecha IS NOT NULL AND v_rd_dias BETWEEN 0 AND 60 THEN
          v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','matricula_declarada_proxima','prioridad',21,'bucket','accion','posponible',false,
            'kicker','SEGÚN TUS DATOS','titulo','Tu matrícula vence pronto',
            'descripcion','Según la fecha que cargaste, tu matrícula vence el '||to_char(v_rd_fecha,'DD/MM/YYYY')||' (en '||v_rd_dias||' día'||CASE WHEN v_rd_dias=1 THEN '' ELSE 's' END||'). Renovala a tiempo; la gestionamos por vos.',
            'cta_label','Renovar matrícula','cta_path','/formulario/renovacion-rpac?origen=portal','tone',CASE WHEN v_rd_dias<=15 THEN 'urgente' ELSE 'alto' END,'icono','badge-check'));
        END IF;
      END IF;
    END;
  END IF;
  IF v_ofrece AND NOT EXISTS (SELECT 1 FROM public.tramites t WHERE t.administracion_id = v_admin_id AND t.categoria = 'renovacion'
         AND t.estado IN ('abierto','en_progreso','esperando_cliente'))
     AND EXISTS (SELECT 1 FROM public.ofrecimientos_log ol WHERE ol.administracion_id = v_admin_id AND ol.codigo = 'renovacion_postcurso'
         AND ol.canal = 'banner' AND ol.ciclo_ancla > CURRENT_DATE - 30) THEN
    v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','renovacion_postcurso','prioridad',22,'bucket','accion','posponible',false,
      'kicker','RENOVACIÓN DE MATRÍCULA','titulo','Terminaste tu Curso de Actualización',
      'descripcion','Ya tenés el requisito listo para renovar tu matrícula RPAC. Hacemos todo el trámite por vos.',
      'cta_label','Solicitar renovación','cta_path','/formulario/renovacion-rpac?origen=portal','tone','medio','icono','badge-check'));
  END IF;
  IF NOT v_matriculado AND NOT v_hizo_caba AND v_jur IS NULL AND v_ofrece THEN
    v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','matricula_inicial','prioridad',30,'bucket','accion','posponible',false,
      'kicker','EMPEZÁ TU CARRERA','titulo','Matriculate como administrador',
      'descripcion','Combinamos curso de formación + trámite de matrícula RPAC. Te acompañamos en todo el proceso.',
      'cta_label','Ver requisitos','cta_path','/formulario/matriculacion-rpac?origen=portal','tone','medio','icono','sparkles'));
  END IF;
  IF v_ofrece AND v_matriculado AND (NOT v_tiene_actualizacion_movil OR 'curso_actualizacion_60' = ANY(v_toques_hoy)) THEN
    v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','curso_actualizacion','prioridad',40,'bucket','accion','posponible',false,
      'kicker','CAPACITACIÓN ANUAL','titulo','Cumplí con tu actualización del año',
      'descripcion','Mantené tu matrícula vigente: el curso de actualización anual es obligatorio (CABA o PBA).',
      'cta_label','Ver cursos','cta_path','/portal/campus','tone','medio','icono','graduation-cap'));
  END IF;
  IF v_ofrece AND v_matriculado AND v_jur = 'pba' AND NOT v_ddjj_presentada AND v_mes IN (11,12,1,2,3)
     AND NOT EXISTS (SELECT 1 FROM public.cliente_oportunidad_eventos e WHERE e.administracion_id=v_admin_id AND e.codigo='ddjj_diciembre'
         AND ((e.snoozed_until IS NOT NULL AND e.snoozed_until>now())
           OR (e.last_shown_at IS NOT NULL AND e.last_shown_at>=date_trunc('year',now()) AND e.last_shown_at::date<>CURRENT_DATE))) THEN
    v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','ddjj_diciembre','prioridad',55,'bucket','suave','posponible',true,
      'kicker','OBLIGACIÓN ANUAL','titulo','No dejes tu DDJJ para último momento',
      'descripcion','Arrancá cuanto antes tu Declaración Jurada anual y evitá el apuro de fin de período.',
      'cta_label','Iniciar DDJJ','cta_path','/formulario/ddjj-anual?origen=portal','tone','medio','icono','file-text'));
  END IF;
  IF v_ofrece AND v_matriculado AND v_jur = 'pba'
     AND NOT EXISTS (SELECT 1 FROM public.cliente_oportunidad_eventos e WHERE e.administracion_id=v_admin_id AND e.codigo='certificado_acreditacion'
         AND e.snoozed_until IS NOT NULL AND e.snoozed_until>now())
     AND ( 'certificado_90' = ANY(v_toques_hoy) OR (v_puede_crosssell AND NOT EXISTS (
             SELECT 1 FROM public.cliente_oportunidad_eventos e WHERE e.administracion_id=v_admin_id AND e.codigo='certificado_acreditacion'
               AND e.last_shown_at IS NOT NULL AND e.last_shown_at::date<>CURRENT_DATE AND e.last_shown_at::date>CURRENT_DATE-90)) ) THEN
    v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','certificado_acreditacion','prioridad',60,'bucket','suave','posponible',true,
      'kicker','ACREDITACIÓN','titulo','Certificá tu matrícula activa',
      'descripcion','Obtené tu certificado de acreditación RPAC para presentar ante consorcios (asambleas) y las entidades que lo requieran.',
      'cta_label','Solicitar certificado','cta_path','/formulario/certificado-rpac?origen=portal','tone','suave','icono','badge-check'));
  END IF;
  IF v_ofrece AND (v_matriculado OR v_hizo_caba)
     AND NOT EXISTS (SELECT 1 FROM public.cliente_oportunidad_eventos e WHERE e.administracion_id=v_admin_id AND e.codigo='consultoria_juridica'
         AND e.snoozed_until IS NOT NULL AND e.snoozed_until>now())
     AND ( 'cj_120' = ANY(v_toques_hoy) OR (v_puede_crosssell AND NOT EXISTS (
             SELECT 1 FROM public.cliente_oportunidad_eventos e WHERE e.administracion_id=v_admin_id AND e.codigo='consultoria_juridica'
               AND e.last_shown_at IS NOT NULL AND e.last_shown_at::date<>CURRENT_DATE AND e.last_shown_at::date>CURRENT_DATE-120)) ) THEN
    v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','consultoria_juridica','prioridad',70,'bucket','suave','posponible',true,
      'kicker','CONSULTORÍA JURÍDICA','titulo','¿Dudas de práctica profesional?',
      'descripcion','Contás con nuestro servicio de consultoría jurídica para las consultas de tu día a día.',
      'cta_label','Consultar','cta_path','/formulario/consultoria-juridica?origen=portal','tone','suave','icono','sparkles'));
  END IF;
  IF v_ofrece AND v_webinar_proximo IS NULL AND v_webinar_destacado.id IS NOT NULL AND NOT v_recien_llegado
     AND NOT EXISTS (SELECT 1 FROM public.cliente_oportunidad_eventos e WHERE e.administracion_id=v_admin_id AND e.codigo='webinar_destacado'
         AND e.snoozed_until IS NOT NULL AND e.snoozed_until>now()) THEN
    v_cands := v_cands || jsonb_build_array(jsonb_build_object('codigo','webinar_destacado','prioridad',80,'bucket','suave','posponible',true,
      'kicker','WEBINAR GRATUITO','titulo',v_webinar_destacado.titulo,
      'descripcion','Sumate a nuestro próximo webinar formativo sin costo.',
      'cta_label','Inscribirme','cta_path','/portal/webinars','tone','suave','icono','video',
      'webinar_id',v_webinar_destacado.id,'fecha_hora',v_webinar_destacado.fecha_hora));
  END IF;
  SELECT COALESCE(jsonb_agg(elem ORDER BY (elem->>'prioridad')::int), '[]'::jsonb) INTO v_oportunidades
  FROM (SELECT elem, row_number() OVER (PARTITION BY elem->>'bucket' ORDER BY (elem->>'prioridad')::int) AS rn
    FROM jsonb_array_elements(v_cands) elem) ranked WHERE rn = 1;
  RETURN jsonb_build_object(
    'administracion', jsonb_build_object('id', v_admin.id, 'codigo', v_admin.codigo, 'nombre', v_admin.nombre,
      'responsable_nombre', v_admin.responsable_nombre, 'responsable_apellido', v_admin.responsable_apellido,
      'foto_url', v_admin.foto_url, 'matricula_rpac', v_admin.matricula_rpac, 'matricula_rpac_fecha', v_admin.matricula_rpac_fecha,
      'matricula_rpac_vencimiento', v_admin.matricula_rpac_vencimiento, 'matricula_rpac_dias_a_vencimiento', v_dias_a_renovacion,
      'matricula_rpa', v_admin.matricula_rpa, 'tiene_matricula', v_has_matricula,
      'matricula_nro', v_mat_nro, 'matricula_vencimiento', v_mat_venc, 'jurisdiccion', v_jur),
    'deuda', jsonb_build_object('total', COALESCE(v_deuda.total, 0), 'tiene_deuda', v_tiene_deuda,
      'pendientes_count', COALESCE(v_deuda.pendientes_count, 0), 'vencidos_count', COALESCE(v_deuda.vencidos_count, 0),
      'proximo_vencimiento', v_deuda.proximo_vencimiento),
    'clase_hoy', v_clase_hoy, 'webinar_proximo', v_webinar_proximo, 'cursos_activos', v_cursos_activos,
    'tramites_abiertos_count', v_tramites_abiertos, 'ultimo_tramite', v_ultimo_tramite,
    'vencimientos_proximos', v_vencimientos_proximos, 'oportunidades', v_oportunidades, 'generated_at', now());
END;
$function$;

-- ─────────────────────────────── G2 ───────────────────────────────
-- proximos_vencimientos (agenda + widget de GERENCIA): excluye la DDJJ CABA, que
-- es agenda del cliente y NO trabajo de GG (mismo criterio que el push del edge).
CREATE OR REPLACE FUNCTION public.proximos_vencimientos(p_administracion_id uuid DEFAULT NULL::uuid, p_dias smallint DEFAULT 90)
 RETURNS TABLE(id uuid, tipo text, sujeto text, sujeto_id uuid, administracion_id uuid, administracion_nombre text, consorcio_id uuid, consorcio_nombre text, fecha_vencimiento date, fecha_emision date, dias_restantes integer, descripcion text, observaciones text, estado text, sugerencia_servicio_slug text, alerta_30d_enviada timestamp with time zone, alerta_20d_enviada timestamp with time zone, alerta_10d_enviada timestamp with time zone, tracking_id uuid, pausado_at timestamp with time zone, motivo_pausa text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
DECLARE
  v_admin_filter uuid := p_administracion_id;
BEGIN
  IF NOT private.is_staff() THEN
    v_admin_filter := private.current_administracion_id();
    IF v_admin_filter IS NULL THEN
      RAISE EXCEPTION 'Sin administración asociada' USING ERRCODE = '42501';
    END IF;
  ELSIF p_administracion_id IS NOT NULL THEN
    PERFORM private.assert_administracion_access(p_administracion_id);
  END IF;

  RETURN QUERY
  SELECT
    v.id, v.tipo, v.sujeto, v.sujeto_id,
    v.administracion_id, a.nombre AS administracion_nombre,
    v.consorcio_id, c.nombre AS consorcio_nombre,
    v.fecha_vencimiento, v.fecha_emision,
    (v.fecha_vencimiento - CURRENT_DATE)::int AS dias_restantes,
    v.descripcion, v.observaciones, v.estado,
    COALESCE(cfg_override.sugerencia_servicio_slug, cfg_global.sugerencia_servicio_slug),
    v.alerta_30d_enviada, v.alerta_20d_enviada, v.alerta_10d_enviada,
    v.tracking_id,
    v.pausado_at, v.motivo_pausa
  FROM public.vencimientos v
  JOIN public.administraciones a ON a.id = v.administracion_id
  LEFT JOIN public.consorcios c ON c.id = v.consorcio_id
  LEFT JOIN public.vencimientos_config cfg_override
    ON cfg_override.administracion_id = v.administracion_id
   AND cfg_override.tipo = v.tipo
  LEFT JOIN public.vencimientos_config cfg_global
    ON cfg_global.administracion_id IS NULL
   AND cfg_global.tipo = v.tipo
  WHERE v.estado IN ('vigente','vencido')
    AND COALESCE(v.origen,'') <> 'declarado'
    -- DGG-291: la DDJJ CABA es agenda del cliente, no trabajo de GG.
    AND NOT (v.tipo = 'ddjj_anual' AND v.jurisdiccion = 'caba')
    AND v.fecha_vencimiento <= CURRENT_DATE + p_dias
    AND (v_admin_filter IS NULL OR v.administracion_id = v_admin_filter)
  ORDER BY v.fecha_vencimiento ASC, v.id;
END;
$function$;

-- ─────────────────────────────── G3 ───────────────────────────────
-- kpis_dashboard_global (KPI de carga de trabajo de GERENCIA): el contador de
-- "vencimientos próximos (30d)" excluye la DDJJ CABA, coherente con G2.
CREATE OR REPLACE FUNCTION public.kpis_dashboard_global(p_desde date DEFAULT ((now() - '30 days'::interval))::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
DECLARE
  v_result jsonb; v_facturado_periodo numeric; v_cobrado_periodo numeric;
  v_deuda_total numeric; v_admins_morosos int; v_tramites_abiertos int;
  v_vencimientos_proximos int; v_serie jsonb;
  v_pasivo_total numeric; v_egreso_devengado_periodo numeric; v_egreso_pagado_periodo numeric;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT COALESCE(SUM(CASE WHEN tipo LIKE 'NC\_%' THEN -total ELSE total END),0) INTO v_facturado_periodo
    FROM comprobantes WHERE estado IN ('autorizado','compensado') AND fecha >= p_desde;
  SELECT COALESCE(SUM(mi.monto_imputado),0) INTO v_cobrado_periodo
    FROM movimiento_imputaciones mi JOIN movimientos m ON m.id=mi.movimiento_id
   WHERE m.fecha >= p_desde AND m.tipo='ingreso' AND m.estado <> 'anulado';
  WITH deudas AS (
    SELECT administracion_id AS aid, SUM(saldo_pendiente) AS deuda
    FROM comprobantes WHERE saldo_pendiente>0 AND estado NOT IN ('anulado','borrador')
    GROUP BY administracion_id
  ),
  creditos AS (
    SELECT m.administracion_id AS aid, SUM(m.monto - COALESCE(imp.aplicado,0)) AS credito
    FROM movimientos m
    LEFT JOIN LATERAL (
      SELECT SUM(mi.monto_imputado) AS aplicado FROM movimiento_imputaciones mi
       WHERE mi.movimiento_id=m.id AND mi.comprobante_id IS NOT NULL) imp ON true
    WHERE m.administracion_id IS NOT NULL AND m.tipo='ingreso'
      AND m.estado='identificado' AND m.revertido_at IS NULL
      AND (m.monto - COALESCE(imp.aplicado,0)) > 0.001
    GROUP BY m.administracion_id
  ),
  neto AS (
    SELECT d.aid, (d.deuda - COALESCE(cr.credito,0)) AS deuda_neta
    FROM deudas d LEFT JOIN creditos cr ON cr.aid=d.aid
  )
  SELECT COALESCE(SUM(deuda_neta) FILTER (WHERE deuda_neta>0),0),
         COUNT(*) FILTER (WHERE deuda_neta>0)
    INTO v_deuda_total, v_admins_morosos FROM neto;
  SELECT COUNT(*) INTO v_tramites_abiertos
    FROM tramites WHERE estado IN ('abierto','en_progreso','esperando_cliente');
  SELECT COUNT(*) INTO v_vencimientos_proximos
    FROM vencimientos WHERE estado='vigente'
     AND COALESCE(origen,'') <> 'declarado'
     -- DGG-291: la DDJJ CABA es agenda del cliente, no carga de trabajo de GG.
     AND NOT (tipo = 'ddjj_anual' AND jurisdiccion = 'caba')
     AND fecha_vencimiento >= current_date AND fecha_vencimiento <= current_date + interval '30 days';

  SELECT COALESCE(SUM(saldo_pendiente),0) INTO v_pasivo_total
    FROM egresos WHERE estado='activo' AND saldo_pendiente > 0;
  SELECT COALESCE(SUM(total),0) INTO v_egreso_devengado_periodo
    FROM egresos WHERE estado='activo' AND fecha >= p_desde;
  SELECT COALESCE(SUM(monto),0) INTO v_egreso_pagado_periodo
    FROM movimientos WHERE tipo='egreso' AND estado <> 'anulado' AND revertido_at IS NULL AND fecha >= p_desde;

  SELECT jsonb_agg(jsonb_build_object('fecha',d,'facturado',COALESCE(daily,0)) ORDER BY d)
    INTO v_serie
    FROM (SELECT gs::date AS d,
            (SELECT COALESCE(SUM(CASE WHEN tipo LIKE 'NC\_%' THEN -total ELSE total END),0)
               FROM comprobantes WHERE estado IN ('autorizado','compensado') AND fecha=gs::date) AS daily
          FROM generate_series(p_desde, current_date, interval '1 day') gs) src;
  v_result := jsonb_build_object(
    'facturado_periodo', v_facturado_periodo, 'cobrado_periodo', v_cobrado_periodo,
    'deuda_total', v_deuda_total, 'admins_morosos', v_admins_morosos,
    'tramites_abiertos', v_tramites_abiertos, 'vencimientos_proximos', v_vencimientos_proximos,
    'pasivo_total', v_pasivo_total,
    'egreso_devengado_periodo', v_egreso_devengado_periodo,
    'egreso_pagado_periodo', v_egreso_pagado_periodo,
    'serie_facturado', COALESCE(v_serie,'[]'::jsonb));
  RETURN v_result;
END;
$function$;

-- ───────────────────────── C-G1 (fan-out de fix #1) ─────────────────────────
-- tramite_ddjj_estado (gerencia): fix #1 (mig 0806) endureció "acuse real =
-- ddjj_presentacion" en cliente_ddjj_presentada y en el guard de
-- tramite_ddjj_comunicar_presentacion, pero este lector seguía contando el acuse
-- con 'documentacion_recibida' incluido. Eso habilitaba el botón "Comunicar al
-- cliente" y marcaba el paso "Acuse adjunto ✓" en gerencia aunque el backend luego
-- RECHAZARA el envío por falta de acuse real. Exponemos `tiene_acuse` (EXISTS con
-- categoria='ddjj_presentacion', = criterio del guard) para que el gate del botón
-- y el stepper usen la MISMA definición que el backend. `docs_visibles` se conserva
-- (conteo informativo de documentos visibles al cliente).
CREATE OR REPLACE FUNCTION public.tramite_ddjj_estado(p_tramite_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cat text; v_serv text; v_admin uuid;
  v_resumen jsonb; v_comunicado timestamptz; v_docs int; v_tiene_email boolean;
  v_tiene_acuse boolean;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'Solo gerencia' USING ERRCODE = '42501'; END IF;
  SELECT t.categoria, s.codigo, t.administracion_id INTO v_cat, v_serv, v_admin
    FROM public.tramites t LEFT JOIN public.servicios s ON s.id = t.servicio_id WHERE t.id = p_tramite_id;
  IF v_cat IS NULL THEN RETURN jsonb_build_object('es_ddjj', false); END IF;
  IF NOT (v_cat = 'dj' OR COALESCE(v_serv, '') = 'rpac_ddjj') THEN
    RETURN jsonb_build_object('es_ddjj', false);
  END IF;

  v_resumen := public.tramite_ddjj_resumen_comprobantes(p_tramite_id);

  SELECT max(created_at) INTO v_comunicado FROM public.email_queue
   WHERE template_slug = 'ddjj-presentacion-realizada' AND related_table = 'tramites'
     AND related_id = p_tramite_id AND status IN ('sent', 'pending');

  -- Conteo informativo (todos los docs visibles al cliente, cualquier categoría).
  SELECT count(*) INTO v_docs FROM public.tracking_lineas
   WHERE tramite_id = p_tramite_id AND visible_cliente = true
     AND categoria IN ('ddjj_presentacion', 'documentacion_recibida')
     AND array_length(archivos_urls, 1) >= 1;

  -- DGG-291 (E-GG-361): acuse REAL = misma definición que el guard de
  -- tramite_ddjj_comunicar_presentacion (sólo 'ddjj_presentacion').
  SELECT EXISTS (
    SELECT 1 FROM public.tracking_lineas
     WHERE tramite_id = p_tramite_id AND visible_cliente = true
       AND categoria = 'ddjj_presentacion'
       AND array_length(archivos_urls, 1) >= 1
  ) INTO v_tiene_acuse;

  SELECT nullif(btrim(email), '') IS NOT NULL INTO v_tiene_email
    FROM public.administraciones WHERE id = v_admin;

  RETURN jsonb_build_object(
    'es_ddjj', true,
    'docs_visibles', COALESCE(v_docs, 0),
    'tiene_acuse', COALESCE(v_tiene_acuse, false),
    'comprobantes', COALESCE((v_resumen->>'cantidad')::int, 0),
    'importe_total_fmt', (v_resumen->>'importe_total_fmt'),
    'comunicado_at', v_comunicado,
    'tiene_email', COALESCE(v_tiene_email, false)
  );
END; $function$;
