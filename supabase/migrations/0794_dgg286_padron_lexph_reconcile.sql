-- 0794_dgg286_padron_lexph_reconcile.sql
-- DGG-286 / E-GG-349 — La ingesta recurrente del padrón RPAC
-- (prospectos_reimport_aplicar, que recibe las filas del Google Sheet) SÍ suscribe
-- a cada matriculado nuevo al newsletter LexPH, PERO el paso de suscripción corría
-- DESPUÉS del dedup contra prospecto_padron, por lo que sólo alcanzaba a los legajos
-- NUEVOS. Cualquier prospecto cuya suscripción hubiera fallado (o que fue cargado
-- antes de que existiera el paso) quedaba afuera de LexPH y las corridas futuras
-- NUNCA lo reintentaban (su legajo ya estaba en prospecto_padron => se borraba del
-- stage antes del subscribe). Diagnóstico al 2026-12-21: de 2.967 prospectos
-- padron_pba con email, faltaban 27 con email válido / no suprimidos / no baja.
--
-- Fix (aditivo, cero cambio a lo que funciona):
--   (1) Mover el bloque de suscripción a LexPH a ANTES del dedup contra
--       prospecto_padron. Como el sheet trae el padrón COMPLETO en cada corrida,
--       esto convierte el subscribe en un RECONCILE idempotente: todo matriculado
--       con email real, no suprimido y aún no suscripto entra a LexPH en cada
--       corrida (no sólo "al primer avistaje"). Los guardas (sin email,
--       email_suppression, ya suscripto, ya cliente) quedan intactos.
--   (2) Backfill puntual de los 27 huecos actuales.
-- Smoke e2e (R18) corrido en BEGIN/ROLLBACK antes de aplicar: new=1,
-- existing_reconciled=1, suprimido=0, prospecto nuevo=1, sin duplicar=1.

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

  -- excluir clientes ya existentes (tienen su propio canal de newsletter/ofrecimientos)
  delete from _stage s where
    (s.cuit is not null and exists (select 1 from public.administraciones a where regexp_replace(coalesce(a.cuit,''),'\D','','g') = s.cuit))
    or (s.email is not null and exists (select 1 from public.administraciones a where lower(btrim(coalesce(a.email,''))) = s.email))
    or exists (select 1 from public.administraciones a where a.legajo_rpac = s.legajo);
  get diagnostics v_clientes = row_count;

  -- DGG-286 / E-GG-349: suscripción a LexPH ANTES del dedup contra prospecto_padron.
  -- Reconcile idempotente por corrida: todo matriculado con email real, no suprimido
  -- y aún no suscripto entra a LexPH, aunque su legajo ya estuviera en el padrón.
  with nl as (
    insert into public.lexph_suscriptores (email, email_norm, estado, origen, confirmed_at)
    select distinct s.email, s.email, 'confirmado', 'padron_pba', now()
    from _stage s
    where s.email is not null
      and not exists (select 1 from public.lexph_suscriptores l where l.email_norm = s.email)
      and not exists (select 1 from public.email_suppression x where x.email = s.email)
    on conflict (email_norm) do nothing
    returning 1
  ) select count(*) into v_nuevos_lexph from nl;

  -- dedup de prospectos/padrón: a partir de acá sólo legajos no vistos antes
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

-- (2) Backfill puntual: suscribir a LexPH los prospectos padron_pba que hoy tienen
-- email real, no están suprimidos ni de baja, y aún no figuran en lexph_suscriptores.
-- Mismo criterio exacto que la ingesta. Idempotente (NOT EXISTS + ON CONFLICT).
INSERT INTO public.lexph_suscriptores (email, email_norm, estado, origen, confirmed_at)
SELECT DISTINCT lower(btrim(p.email)), lower(btrim(p.email)), 'confirmado', 'padron_pba', now()
FROM public.prospectos p
WHERE p.origen = 'padron_pba'
  AND p.email IS NOT NULL AND btrim(p.email) <> ''
  AND lower(btrim(p.email)) NOT LIKE '%@padron.invalid'
  AND coalesce(p.estado_captacion,'') <> 'baja'
  AND p.baja_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.lexph_suscriptores l WHERE l.email_norm = lower(btrim(p.email)))
  AND NOT EXISTS (SELECT 1 FROM public.email_suppression x WHERE x.email = lower(btrim(p.email)))
ON CONFLICT (email_norm) DO NOTHING;
