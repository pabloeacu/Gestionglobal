-- 0766 · DGG-262 (LexPH) — Difusión del newsletter LexPH por RÁFAGA SES + prioridad + VIP-first.
-- Renumerada de 0760 → 0766 por colisión de número (ya existía 0760_rebotes_widget…);
-- el próximo libre al 07-12 es 0766. Ver knowledge-base/FRONTERA_SESIONES.md.
-- Patrón definido por Pablo (2026-12-07): el newsletter tiene fecha y no puede "ponerse viejo",
-- así que (a) sale por SES en ráfaga (no goteo), gobernado por el cap de warm-up del dispatcher
-- (public.ses_warmup_cap_hoy); (b) toma prioridad por delante del resto del marketing; (c) ciertos
-- destinatarios VIP entran SIEMPRE en la primera partida, nunca al final de la cola.
--
-- Cambios:
--  (1) lexph_suscriptores.prioritario (bool): VIP de la primera partida (lo setea gerencia).
--  (2) lexph_newsletter_enviar: saca el goteo de 1500/día (programado_para = now ⇒ todo elegible
--      ya; la cadencia la pone el cap SES del dispatcher), y fija prioridad 6 para los VIP y 7
--      para el resto del newsletter — por delante del marketing (8/9), NUNCA sobre la transaccional
--      (1–5). Firma idéntica ⇒ R16 OK (CREATE OR REPLACE, sin overload nuevo).
-- R18: smoke e2e con BEGIN/ROLLBACK se corre aparte antes del disparo real.

-- (1) Flag VIP ------------------------------------------------------------------------
alter table public.lexph_suscriptores
  add column if not exists prioritario boolean not null default false;
comment on column public.lexph_suscriptores.prioritario is
  'VIP de LexPH: entra SIEMPRE en la primera partida de cada newsletter (prioridad 6 vs 7 del resto). Lo setea gerencia.';

-- Los VIP (prioritario=true) se marcan OPERATIVAMENTE desde gerencia; NO se hardcodean los
-- emails de clientes en el repo (PII). El set inicial de 3 VIP (confirmados por Pablo 2026-12-07)
-- se aplicó por fuera de esta migración, directo en la BD.

-- (2) Envío del newsletter: ráfaga + prioridad + VIP-first ----------------------------
create or replace function public.lexph_newsletter_enviar(p_edicion_id uuid, p_programado_desde timestamp with time zone default now())
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_intro   text;
  v_seq     int;
  v_already timestamptz;
  v_html    text;
  v_slug    text;
  v_count   int := 0;
  v_desde   timestamptz := greatest(p_programado_desde, now());
  v_cap     int;
begin
  if not (select private.is_staff()) then
    raise exception 'Sólo el staff de gerencia puede enviar el newsletter.' using errcode = '42501';
  end if;

  select e.intro, e.seq, e.newsletter_enviado_at
    into v_intro, v_seq, v_already
    from public.lexph_ediciones e where e.id = p_edicion_id;
  if not found then
    raise exception 'Edición no encontrada (id=%).', p_edicion_id using errcode = 'P0002';
  end if;
  if coalesce(btrim(v_intro), '') = '' then
    raise exception 'Completá al menos la intro del digest antes de enviar el newsletter.' using errcode = '22023';
  end if;

  v_slug := 'lexph-newsletter-e' || coalesce(v_seq::text, replace(p_edicion_id::text, '-', ''));

  if exists (
    select 1 from public.email_queue
     where template_slug = v_slug and enviado_at is null and status = 'pending'
  ) then
    raise exception 'La edición N°% ya tiene un envío en curso (quedan correos pendientes en la cola). Esperá a que termine antes de reenviar.', coalesce(v_seq::text, '?')
      using errcode = '55000';
  end if;

  v_html := public.lexph_newsletter_html(p_edicion_id);
  if v_html is null then
    raise exception 'No se pudo generar el HTML del newsletter.' using errcode = 'P0002';
  end if;

  insert into public.email_templates (slug, nombre, asunto, body_html, from_casilla, layout_version, activo)
  values (v_slug,
          'LexPH Newsletter · Edición ' || coalesce(v_seq::text, '') || ' (auto-generado)',
          'Novedades de propiedad horizontal · LexPH',
          v_html, 'general', 'legacy', true)
  on conflict (slug) do update
    set body_html = excluded.body_html, asunto = excluded.asunto,
        layout_version = 'legacy', from_casilla = 'general', activo = true, updated_at = now();

  -- RÁFAGA: todo elegible ya (programado_para = v_desde). La cadencia la gobierna el cap de
  -- warm-up SES del dispatcher (ses_warmup_cap_hoy), no un goteo fijo. Prioridad: VIP 6, resto 7.
  insert into public.email_queue
    (kind, template_slug, to_email, variables, prioridad, related_table, related_id, programado_para, max_intentos)
  select 'workflow', v_slug, s.email,
         jsonb_build_object('baja_url', 'https://www.gestionglobal.ar/lexph/baja?token=' || s.baja_token),
         case when s.prioritario then 6 else 7 end,
         'lexph_suscriptores', s.id,
         v_desde,
         10
    from public.lexph_suscriptores s
   where s.estado = 'confirmado'
     and not exists (select 1 from public.email_suppression sup where lower(btrim(sup.email)) = s.email_norm)
     and (s.origen <> 'import_nacional'
          or coalesce((select cg.bulk_via_ses from public.config_global cg where cg.id = 1), false));
  get diagnostics v_count = row_count;

  update public.lexph_ediciones
     set newsletter_enviado_at = now(), newsletter_reporte_at = null
   where id = p_edicion_id;

  begin
    perform public.lexph_edicion_avisar_portal(p_edicion_id, true);
  exception when others then
    raise warning 'lexph_edicion_avisar_portal falló para edición %: %', p_edicion_id, sqlerrm;
  end;

  begin v_cap := public.ses_warmup_cap_hoy(); exception when others then v_cap := null; end;

  return jsonb_build_object(
    'ok', true,
    'enviados', v_count,
    'cap_ses_hoy', v_cap,
    'dias_aprox', case when v_cap is null or v_cap <= 0 then null else ceil(v_count::numeric / v_cap) end,
    'desde', v_desde,
    'reenvio', v_already is not null
  );
end
$function$;
