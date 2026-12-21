-- 0796_dgg287_ses_suppression_bare_email.sql
-- E-GG-350 (crítico, pre-existente — destapado por la auditoría §6 de DGG-286).
-- El ingestor de bounces/quejas de SES pasó el header `From` completo
-- ('Nombre <addr>' o MIME-encoded '=?utf-8?q?...?= <addr>') como p_emails a
-- ses_feedback_ingest, que lo guardó TAL CUAL (sólo lower+btrim) en
-- email_suppression.email. Consecuencias:
--   · 66 filas malformadas que los gates bare-email (email_esta_suprimido /
--     email_bloqueado_total) NO matchean => la supresión quedó bypasseada.
--   · el UPDATE a lexph_suscriptores/prospectos del propio ingestor usaba el
--     email malformado => nunca puso en baja a esas casillas => 63 hard-bounce
--     siguieron ACTIVOS como suscriptores de LexPH (recibirían el próximo envío).
--
-- Fix 100% DB-side (R7-safe, sin redeploy de edge):
--   (A) Endurecer ses_feedback_ingest: extraer `<addr>` antes de normalizar, en
--       el log de eventos y en el loop de supresión.
--   (B) Backfill: crear la fila bare (mergeando motivo hard), dar de baja en
--       lexph_suscriptores y prospectos a las casillas afectadas, y borrar las
--       filas malformadas (sólo cuando ya existe su equivalente bare).

-- (A) ───────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ses_feedback_ingest(p_sns_message_id text, p_tipo text, p_subtipo text, p_es_permanente boolean, p_emails text[], p_provider_msg_id text, p_feedback_id text, p_event_at timestamp with time zone, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_email         text;
  v_norm          text;
  v_prospecto     uuid;
  v_motivo        text;
  v_event_type    text;
  v_suppress      boolean;
  v_alert_cliente boolean;
  v_suprimidos    integer := 0;
  v_stamped       integer := 0;
  v_clientes      jsonb := '[]'::jsonb;
  r_admin         record;
begin
  insert into public.ses_feedback_events(
    sns_message_id, tipo, subtipo, es_permanente, email, emails,
    provider_msg_id, feedback_id, payload)
  values (
    p_sns_message_id, p_tipo, p_subtipo, coalesce(p_es_permanente, false),
    lower(btrim(coalesce(substring(p_emails[1] from '<([^>]+)>'), p_emails[1]))), coalesce(p_emails, '{}'::text[]),
    p_provider_msg_id, p_feedback_id, coalesce(p_payload, '{}'::jsonb))
  on conflict (sns_message_id) do nothing;
  if not found then
    return jsonb_build_object('duplicate', true);
  end if;

  v_suppress := (p_tipo = 'complaint')
             or (p_tipo = 'bounce' and coalesce(p_es_permanente, false))
             or (p_tipo = 'bounce' and not coalesce(p_es_permanente, false)
                 and coalesce(lower(p_subtipo), '') !~ 'contentrejected|messagetoolarge|attachmentrejected');

  v_alert_cliente := (p_tipo = 'complaint')
                  or (p_tipo = 'bounce' and coalesce(p_es_permanente, false));

  v_motivo     := case when p_tipo = 'complaint' then 'queja' else 'bounce' end;
  v_event_type := case
    when p_tipo = 'complaint' then 'complained'
    when p_tipo = 'bounce' and coalesce(p_es_permanente, false) then 'bounced'
    when p_tipo = 'bounce' then 'bounce_transitorio'
    when p_tipo = 'delivery' then 'delivered'
    when p_tipo = 'open' then 'opened'
    when p_tipo = 'click' then 'clicked'
  end;

  if p_provider_msg_id is not null and v_event_type is not null then
    update public.sent_emails se set
      events = case
        when exists (select 1 from jsonb_array_elements(se.events) e
                      where e->>'type' = v_event_type
                        and (e->>'at')::timestamptz = p_event_at)
        then se.events
        else se.events || jsonb_build_array(jsonb_build_object(
               'type', v_event_type, 'at', p_event_at, 'data', coalesce(p_payload, '{}'::jsonb))) end,
      last_event_at = greatest(coalesce(se.last_event_at, '-infinity'::timestamptz), p_event_at),
      delivered_at  = case when v_event_type = 'delivered' then coalesce(se.delivered_at, p_event_at) else se.delivered_at end,
      opened_at     = case when v_event_type = 'opened'    then coalesce(se.opened_at,    p_event_at) else se.opened_at end,
      clicked_at    = case when v_event_type = 'clicked'   then coalesce(se.clicked_at,   p_event_at) else se.clicked_at end,
      bounced_at    = case when v_event_type = 'bounced'    then coalesce(se.bounced_at,    p_event_at) else se.bounced_at end,
      complained_at = case when v_event_type = 'complained' then coalesce(se.complained_at, p_event_at) else se.complained_at end,
      estado = case
        when se.estado = 'complained' or v_event_type = 'complained' then 'complained'
        when se.estado = 'bounced'    or v_event_type = 'bounced'    then 'bounced'
        when se.estado = 'clicked'    or v_event_type = 'clicked'    then 'clicked'
        when se.estado = 'opened'     or v_event_type = 'opened'     then 'opened'
        when se.estado = 'delivered'  or v_event_type = 'delivered'  then 'delivered'
        else se.estado end,
      webhook_status = case
        when se.webhook_status = 'rebotado' or v_event_type = 'bounced' then 'rebotado'
        when v_event_type = 'clicked' then 'clickeado'
        when se.webhook_status = 'clickeado' then 'clickeado'
        when v_event_type = 'opened' then 'abierto'
        when se.webhook_status = 'abierto' then 'abierto'
        when v_event_type = 'delivered' then 'entregado'
        else se.webhook_status end
    where se.provider_msg_id = p_provider_msg_id;
    get diagnostics v_stamped = row_count;
  end if;

  if not v_suppress then
    return jsonb_build_object('duplicate', false, 'suprimidos', 0, 'stamped', v_stamped,
                              'clientes', v_clientes, 'tipo', p_tipo);
  end if;

  foreach v_email in array coalesce(p_emails, '{}'::text[]) loop
    -- E-GG-350: extraer <addr> si el From vino como 'Nombre <addr>' / MIME-encoded.
    v_norm := lower(btrim(coalesce(substring(v_email from '<([^>]+)>'), v_email, '')));
    continue when v_norm = '' or position('@' in v_norm) = 0;

    select id into v_prospecto from public.prospectos where email = v_norm;

    insert into public.email_suppression (email, motivo, origen, prospecto_id)
    values (v_norm, v_motivo, 'ses', v_prospecto)
    on conflict (email) do update set
      motivo = case
        when excluded.motivo = 'queja' then 'queja'
        when private.motivo_es_hard(email_suppression.motivo) then email_suppression.motivo
        else excluded.motivo end,
      origen = case
        when excluded.motivo = 'queja' then 'ses'
        when private.motivo_es_hard(email_suppression.motivo) then email_suppression.origen
        else 'ses' end,
      prospecto_id = coalesce(email_suppression.prospecto_id, excluded.prospecto_id);
    v_suprimidos := v_suprimidos + 1;

    if v_prospecto is not null then
      update public.prospectos
         set estado_captacion = 'baja', baja_at = coalesce(baja_at, now()), updated_at = now()
       where id = v_prospecto;
    end if;
    update public.lexph_suscriptores
       set estado = 'baja', baja_at = coalesce(baja_at, now())
     where email_norm = v_norm and estado <> 'baja';

    if v_alert_cliente then
      for r_admin in
        select id, email, nombre from public.administraciones
         where lower(btrim(email)) = v_norm and estado <> 'baja'
      loop
        v_clientes := v_clientes || jsonb_build_array(jsonb_build_object(
          'administracion_id', r_admin.id, 'email', r_admin.email, 'nombre', r_admin.nombre));
      end loop;
    end if;
  end loop;

  update public.ses_feedback_events set suprimidos = v_suprimidos where sns_message_id = p_sns_message_id;

  return jsonb_build_object('duplicate', false, 'suprimidos', v_suprimidos, 'stamped', v_stamped,
                            'clientes', v_clientes, 'tipo', p_tipo, 'motivo', v_motivo);
end
$function$;

-- (B) Backfill de las filas malformadas ───────────────────────────────────────
-- 1. crear/mergear la fila bare (preservando motivo hard y queja)
INSERT INTO public.email_suppression (email, motivo, origen, prospecto_id)
SELECT DISTINCT ON (bare) bare, motivo, origen, prospecto_id
FROM (
  SELECT lower(btrim(coalesce(substring(email from '<([^>]+)>'), email))) AS bare, motivo, origen, prospecto_id
  FROM public.email_suppression
  WHERE (email ~ '[<> ]' OR email <> lower(btrim(email)))
    AND position('@' in coalesce(substring(email from '<([^>]+)>'), email)) > 0
) m
ON CONFLICT (email) DO UPDATE SET
  motivo = CASE WHEN excluded.motivo = 'queja' THEN 'queja'
                WHEN private.motivo_es_hard(email_suppression.motivo) THEN email_suppression.motivo
                ELSE excluded.motivo END,
  origen = 'ses',
  prospecto_id = COALESCE(email_suppression.prospecto_id, excluded.prospecto_id);

-- 2. dar de baja en LexPH a las casillas afectadas (que seguían activas)
UPDATE public.lexph_suscriptores l
   SET estado = 'baja', baja_at = COALESCE(l.baja_at, now())
 WHERE l.estado <> 'baja'
   AND l.email_norm IN (
     SELECT lower(btrim(coalesce(substring(email from '<([^>]+)>'), email)))
     FROM public.email_suppression
     WHERE (email ~ '[<> ]' OR email <> lower(btrim(email)))
       AND position('@' in coalesce(substring(email from '<([^>]+)>'), email)) > 0
   );

-- 3. dar de baja el prospecto espejo (si existe y no estaba en baja)
UPDATE public.prospectos p
   SET estado_captacion = 'baja', baja_at = COALESCE(p.baja_at, now()), updated_at = now()
 WHERE p.estado_captacion IS DISTINCT FROM 'baja'
   AND lower(btrim(p.email)) IN (
     SELECT lower(btrim(coalesce(substring(email from '<([^>]+)>'), email)))
     FROM public.email_suppression
     WHERE (email ~ '[<> ]' OR email <> lower(btrim(email)))
       AND position('@' in coalesce(substring(email from '<([^>]+)>'), email)) > 0
   );

-- 4. borrar las filas malformadas, sólo las que ya tienen su equivalente bare
DELETE FROM public.email_suppression e
 WHERE (e.email ~ '[<> ]' OR e.email <> lower(btrim(e.email)))
   AND position('@' in coalesce(substring(e.email from '<([^>]+)>'), e.email)) > 0
   AND EXISTS (
     SELECT 1 FROM public.email_suppression b
     WHERE b.email = lower(btrim(coalesce(substring(e.email from '<([^>]+)>'), e.email)))
       AND b.email <> e.email
   );
