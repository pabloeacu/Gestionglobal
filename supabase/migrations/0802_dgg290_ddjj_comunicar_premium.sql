-- 0802_dgg290_ddjj_comunicar_premium.sql
-- DGG-290 / E-GG-353 — "Comunicar al cliente" (DDJJ) pasa a ser un aviso PREMIUM y COMPLETO.
--
-- Antes: el botón "Comunicar al cliente" sólo encolaba un email, cuyo CTA ("Ver mi cuenta")
-- apuntaba al home /portal (no al trámite), y NO encendía ni push ni campanita ni el badge
-- "X nuevos" del portal. Resultado: el cliente, en el mejor caso, recibía un mail que lo dejaba
-- en la puerta del portal, sin señal in-app y sin link directo al acuse recién visible (DGG-289).
--
-- Ahora, de forma aditiva y sin cambiar la firma (R16: CREATE OR REPLACE, 0 overloads):
--   (1) El CTA/`link_portal` apunta al DEEP-LINK del trámite (/portal/gestiones/<id>), donde el
--       cliente ve y descarga el acuse — cierra el loop email -> portal -> acuse.
--   (2) Además del email, enciende CAMPANITA + PUSH web vía private.notif_emitir (notificaciones_internas
--       tipo 'tracking_avance' con payload.tramite_id, y push si el cliente tiene suscripción) apuntadas
--       al deep-link relativo. Así el portal muestra el badge "X nuevos" y la campanita, igual que un
--       avance común. Un solo notif_emitir (que ya encola el push internamente) para NO duplicar el push.
--       Best-effort (BEGIN/EXCEPTION: si la campanita/push falla, el mail igual sale).
--   (3) La plantilla menciona el acuse descargable y el CTA pasa a "Ver mi presentación".
--
-- Destinatario de push/campanita = administraciones.user_id (mismo patrón que
-- private.tracking_notificar_avance_cliente). Si el cliente no tiene user de portal -> se omite.

CREATE OR REPLACE FUNCTION public.tramite_ddjj_comunicar_presentacion(p_tramite_id uuid, p_forzar boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_habilitado boolean;
  v_admin uuid; v_categoria text; v_periodo text; v_serv_codigo text;
  v_email text; v_nombre text;
  v_resumen jsonb; v_cantidad int;
  v_user_id uuid; v_deep_url text; v_periodo_fmt text;
BEGIN
  IF NOT private.is_staff() THEN RAISE EXCEPTION 'Solo gerencia' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tramite_id::text, 0));
  SELECT ddjj_avisos_habilitados INTO v_habilitado FROM public.config_global WHERE id = 1;
  IF NOT COALESCE(v_habilitado, false) THEN
    RAISE EXCEPTION 'Los avisos de DDJJ al cliente están desactivados. Activalos en configuración para poder comunicar la presentación.'
      USING ERRCODE = '22023';
  END IF;
  SELECT t.administracion_id, t.categoria, t.periodo, s.codigo
    INTO v_admin, v_categoria, v_periodo, v_serv_codigo
    FROM public.tramites t LEFT JOIN public.servicios s ON s.id = t.servicio_id WHERE t.id = p_tramite_id;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'Trámite inexistente o sin cliente.' USING ERRCODE = '22023'; END IF;
  IF NOT (v_categoria = 'dj' OR COALESCE(v_serv_codigo, '') = 'rpac_ddjj') THEN
    RAISE EXCEPTION 'Este trámite no es una presentación de DDJJ.' USING ERRCODE = '22023';
  END IF;
  SELECT nullif(btrim(email), ''), nombre INTO v_email, v_nombre FROM public.administraciones WHERE id = v_admin;
  IF v_email IS NULL THEN RAISE EXCEPTION 'El cliente no tiene email cargado; no se puede comunicar la presentación.' USING ERRCODE = '22023'; END IF;
  v_resumen := public.tramite_ddjj_resumen_comprobantes(p_tramite_id);
  v_cantidad := COALESCE((v_resumen->>'cantidad')::int, 0);
  IF v_cantidad = 0 THEN RAISE EXCEPTION 'Todavía no hay comprobantes emitidos para este trámite; facturá la presentación antes de comunicarla.' USING ERRCODE = '22023'; END IF;
  IF NOT p_forzar AND EXISTS (
    SELECT 1 FROM public.email_queue WHERE template_slug = 'ddjj-presentacion-realizada'
       AND related_table = 'tramites' AND related_id = p_tramite_id AND status IN ('sent','pending')
  ) THEN
    RETURN jsonb_build_object('enviado', false, 'ya_comunicado', true, 'email', v_email, 'cantidad', v_cantidad, 'importe_total_fmt', (v_resumen->>'importe_total_fmt'));
  END IF;

  v_periodo_fmt := COALESCE(NULLIF(btrim(v_periodo), ''), to_char(current_date, 'YYYY'));
  v_deep_url := 'https://www.gestionglobal.ar/portal/gestiones/' || p_tramite_id::text;

  -- (1) + (3): email con CTA al deep-link del trámite (plantilla menciona el acuse).
  PERFORM public.encolar_email('ddjj-presentacion-realizada', v_email, v_nombre,
    jsonb_build_object('nombre', v_nombre, 'periodo', v_periodo_fmt,
      'cantidad', v_cantidad::text, 'importe_total', (v_resumen->>'importe_total_fmt'),
      'link_portal', v_deep_url),
    v_admin, NULL, 'tramites', p_tramite_id, 3::smallint);

  -- (2): además del mail, CAMPANITA + PUSH al portal del cliente (un solo notif_emitir, que ya
  -- encola el push si hay suscripción -> no duplicamos). URL relativa (el SW la resuelve).
  SELECT user_id INTO v_user_id FROM public.administraciones WHERE id = v_admin;
  IF v_user_id IS NOT NULL THEN
    BEGIN
      PERFORM private.notif_emitir(v_user_id, 'tracking_avance',
        'Tu DDJJ ' || v_periodo_fmt || ' fue presentada',
        'Presentamos tu declaración jurada ante el RPAC. El acuse está disponible en tu portal.',
        '/portal/gestiones/' || p_tramite_id::text,
        jsonb_build_object('tramite_id', p_tramite_id, 'servicio', 'Declaración jurada (RPAC)'));
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'campanita comunicar DDJJ falló: %', SQLERRM; END;
  END IF;

  -- Rastro interno (no visible al cliente).
  BEGIN
    PERFORM public.tracking_agregar_linea(p_tramite_id, 'seguimiento_interno',
      'Comunicamos al cliente la presentación de la DDJJ por mail, push y campanita (' || v_cantidad || ' comprobante(s), ' || (v_resumen->>'importe_total_fmt') || ').',
      NULL, '{}'::text[], NULL, false);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'linea comunicar DDJJ falló: %', SQLERRM; END;

  RETURN jsonb_build_object('enviado', true, 'ya_comunicado', false, 'email', v_email, 'cantidad', v_cantidad, 'importe_total_fmt', (v_resumen->>'importe_total_fmt'));
END; $function$;

-- Plantilla del email: mencionar el acuse descargable + CTA al trámite.
UPDATE public.email_templates SET
  cta_text = 'Ver mi presentación',
  cuerpo_html_visual = '<h2>Presentamos tu declaración jurada</h2><p>Hola {{nombre}}, ya presentamos ante el RPAC tu declaración jurada correspondiente al período <strong>{{periodo}}</strong>. Queda registrada y podés seguir su estado desde tu portal.</p><table role="presentation" width="100%" style="border-collapse:collapse;margin:20px 0;"><tr><td style="padding:16px;background:#f3f7fb;border:1px solid rgba(11,31,51,.12);border-radius:10px;"><div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#5d7284;font-weight:600;">Resumen de la presentación</div><div style="margin-top:8px;font-size:15px;color:#122230;">Se generaron <strong>{{cantidad}}</strong> comprobante(s) por un total de <strong>{{importe_total}}</strong>.</div></td></tr></table><p>Dejamos el <strong>acuse de presentación</strong> disponible en tu portal: desde el botón de abajo podés verlo y descargarlo, junto con el detalle de los comprobantes y el estado de tu cuenta. Ante cualquier consulta, respondé este correo y te ayudamos.</p>',
  updated_at = now()
WHERE slug = 'ddjj-presentacion-realizada';
