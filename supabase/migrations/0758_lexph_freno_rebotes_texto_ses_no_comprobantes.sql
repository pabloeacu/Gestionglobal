-- 0758 · Coherencia aviso↔realidad — la alerta de rebotes del newsletter decía algo FALSO
-- =============================================================================
-- `private.lexph_freno_rebotes_check` avisaba: "la reputación del remitente afecta
-- también a los comprobantes (cuenta Workspace compartida, E-GG-294)". Eso era cierto
-- ANTES de migrar el newsletter a SES (DGG-268): cuando LexPH salía por la misma cuenta
-- Google Workspace que los comprobantes, un pico de rebotes le pegaba a lo transaccional.
--
-- HOY el newsletter sale 100% por el carril SES (`contacto@envios.gestionglobal.ar`),
-- separado de lo transaccional (Gmail/Workspace). Verificado: `bulk_via_ses=true`, y los
-- 1459 envíos de newsletter de 24h salieron todos por `@envios.gestionglobal.ar`. Los
-- rebotes del newsletter le bajan la reputación al CARRIL SES (que `ses_freno_check`
-- auto-pausa solo si cruza el umbral — lo transaccional "sigue intacto"), NO a los
-- comprobantes. El texto viejo desinformaba a gerencia → se corrige.
-- (Sólo cambia el string del aviso; thresholds y lógica idénticos.)
-- =============================================================================

CREATE OR REPLACE FUNCTION private.lexph_freno_rebotes_check()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_sent int; v_bounce int; v_pct numeric; c_umbral constant numeric := 4.0; c_min constant int := 200;
begin
  select count(*), count(*) filter (where estado in ('bounced','complained') or bounced_at is not null or webhook_status='bounced')
    into v_sent, v_bounce
    from public.sent_emails
    where template_slug like 'lexph-newsletter%' and enviado_at >= now() - interval '6 hours';
  v_pct := case when v_sent > 0 then round(v_bounce::numeric / v_sent * 100, 2) else 0 end;
  if v_sent >= c_min and v_pct > c_umbral then
    perform public.notify_all_gerentes(
      'lexph_rebotes_alto', 'Alerta · rebotes del newsletter altos',
      format('El newsletter LexPH rebotó %s%% en las últimas 6h (%s de %s). Sale por el carril SES (envios.gestionglobal.ar), SEPARADO de lo transaccional: el rebote le baja la reputación a ESE carril — si cruza el umbral, el freno SES lo auto-pausa solo; lo transaccional por Google Workspace (comprobantes incluidos) NO se ve afectado. Revisá la calidad de la lista antes del próximo envío.', v_pct, v_bounce, v_sent),
      '/gerencia/analitica/marketing', '{}'::jsonb, true);
  end if;
  return jsonb_build_object('sent_6h', v_sent, 'bounce', v_bounce, 'pct', v_pct, 'alerta', (v_sent >= c_min and v_pct > c_umbral));
end $function$;
