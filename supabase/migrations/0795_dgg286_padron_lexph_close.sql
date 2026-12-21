-- 0795_dgg286_padron_lexph_close.sql
-- Cierre §6 de DGG-286 (dos hallazgos de la doble auditoría):
--
-- (A) Defensa-en-profundidad en el reconcile padrón->LexPH. El subscribe recurrente
--     se apoyaba sólo en el invariante "baja => fila en email_suppression". E-GG-350
--     demostró que ese invariante puede romperse (filas de supresión malformadas),
--     así que se agrega una guarda explícita: no suscribir un email cuyo prospecto
--     esté en baja (estado_captacion='baja' o baja_at), en paridad con el backfill de
--     0794. Hoy: 0 violaciones; es blindaje ante futuros.
--
-- (B) Excluir origen 'padron_pba' del aviso a staff "Nuevo suscriptor de LexPH".
--     El padrón es captación en frío masiva (no un alta orgánica); pingaba la
--     campanita de gerencia por cada confirmado. Se suma a 'cliente'/'captacion',
--     ya excluidos. (No borra avisos ya emitidos; corta el ruido futuro.)

CREATE OR REPLACE FUNCTION public.prospectos_reimport_aplicar(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $fn$
declare
  v_total int; v_clientes int; v_nuevos_prosp int; v_nuevos_padron int; v_encolados int; v_nuevos_lexph int;
begin
  create temp table _stage on commit drop as
  select
    nullif(btrim(r->>'matricula'),'') as matricula,
    nullif(regexp_replace(coalesce(r->>'legajo',''),'\D','','g'),'') as legajo,
    initcap(btrim(regexp_replace(coalesce(r->>'nombre',''),'\s+',' ','g'))) as nombre,
    nullif(regexp_replace(coalesce(r->>'cuit',''),'\D','','g'),'') as cuit,
    case when lower(btrim(coalesce(r->>'mail',''))) in ('','no figura','nofigura','s/d','-')
         then null else lower(btrim(r->>'mail')) end as email,
    (upper(btrim(coalesce(r->>'sanciones',''))) in ('SI','SÍ','S')) as sanciones
  from jsonb_array_elements(p_rows) r;

  delete from _stage where legajo is null or nombre = '';
  select count(*) into v_total from _stage;

  delete from _stage s where
    (s.cuit is not null and exists (select 1 from public.administraciones a where regexp_replace(coalesce(a.cuit,''),'\D','','g') = s.cuit))
    or (s.email is not null and exists (select 1 from public.administraciones a where lower(btrim(coalesce(a.email,''))) = s.email))
    or exists (select 1 from public.administraciones a where a.legajo_rpac = s.legajo);
  get diagnostics v_clientes = row_count;

  -- DGG-286 / E-GG-349: suscribir a LexPH ANTES del dedup => reconcile idempotente.
  -- DGG-286 cierre (A): guarda defensa-en-profundidad contra baja sin supresión.
  with nl as (
    insert into public.lexph_suscriptores (email, email_norm, estado, origen, confirmed_at)
    select distinct s.email, s.email, 'confirmado', 'padron_pba', now()
    from _stage s
    where s.email is not null
      and not exists (select 1 from public.lexph_suscriptores l where l.email_norm = s.email)
      and not exists (select 1 from public.email_suppression x where x.email = s.email)
      and not exists (select 1 from public.prospectos p
                      where lower(btrim(p.email)) = s.email
                        and (p.estado_captacion = 'baja' or p.baja_at is not null))
    on conflict (email_norm) do nothing
    returning 1
  ) select count(*) into v_nuevos_lexph from nl;

  delete from _stage s where exists (select 1 from public.prospecto_padron pp where pp.legajo = s.legajo);

  update _stage set email = legajo || '@padron.invalid' where email is null;

  insert into public.prospectos (nombre, email, cuit, matricula, legajo, sanciones, origen, jurisdiccion)
  select distinct on (s.email) s.nombre, s.email, s.cuit, s.matricula, s.legajo, s.sanciones, 'padron_pba', 'PBA'
  from _stage s
  where not exists (select 1 from public.prospectos p where p.email = s.email)
  order by s.email, s.legajo
  on conflict (email) do nothing;
  get diagnostics v_nuevos_prosp = row_count;

  with ins as (
    insert into public.prospecto_padron (prospecto_id, matricula, legajo, cuit, nombre, sanciones)
    select p.id, s.matricula, s.legajo, s.cuit, s.nombre, s.sanciones
    from _stage s join public.prospectos p on p.email = s.email
    on conflict (prospecto_id, legajo) where legajo is not null do nothing
    returning 1
  ) select count(*) into v_nuevos_padron from ins;

  with enc as (
    insert into public.prospecto_tramix_queue (padron_id, legajo)
    select pp.id, pp.legajo from public.prospecto_padron pp join _stage s on s.legajo = pp.legajo
    where pp.tramix_at is null and not exists (select 1 from public.prospecto_tramix_queue q where q.padron_id = pp.id)
    returning 1
  ) select count(*) into v_encolados from enc;

  return jsonb_build_object(
    'filas_usables', v_total, 'clientes_excluidos', v_clientes,
    'nuevos_prospectos', v_nuevos_prosp, 'nuevos_padron', v_nuevos_padron,
    'encolados_tramix', v_encolados, 'nuevos_lexph', v_nuevos_lexph);
end
$fn$;

-- (B) excluir 'padron_pba' del aviso a staff de nuevo suscriptor
CREATE OR REPLACE FUNCTION public.lexph_suscriptor_confirmado_trg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $fn$
begin
  if NEW.estado = 'confirmado'
     and (TG_OP = 'INSERT' or OLD.estado is distinct from 'confirmado')
     and (TG_OP = 'INSERT' or OLD.estado is distinct from 'baja')  -- DGG-257: no avisar reactivaciones
     and coalesce(NEW.origen, '') not in ('cliente', 'captacion', 'padron_pba')  -- DGG-286: padrón = captación masiva
  then
    perform private.notif_emitir_staff(
      'lexph_suscriptor',
      'Nuevo suscriptor de LexPH',
      NEW.email || ' se sumó al newsletter.',
      '/gerencia/contenidos/suscriptores',
      jsonb_build_object('suscriptor_id', NEW.id, 'email', NEW.email, 'origen', NEW.origen)
    );
  end if;
  return NEW;
end;
$fn$;
