-- 0759 · Gate horario del carril SES — la ráfaga diaria arranca a una hora fija (default 09:00 AR)
-- =============================================================================
-- Pablo (2026-11-30): el carril SES (newsletter + captación fría) salía en ráfaga
-- a las 00:00 AR (apenas se reseteaba el cap diario a medianoche, con el backlog
-- vencido esperando). Decisión: arrancar a las 09:00 AR — mejores aperturas para
-- administradores y mejor señal de engagement para el warmup de SES.
--
-- Mecanismo: `ses_lane_estado()` usa `ses_warmup_cap_hoy()` como presupuesto; si el
-- cap es 0, el dispatcher difiere TODO el marketing SES (`ses_cap_diario`). Entonces
-- devolvemos 0 ANTES de la hora de inicio (AR) → el marketing espera; a esa hora el
-- cap pasa a la rampa (1500/2500/...) y dispara la ráfaga. NO cambia el volumen
-- diario, sólo la hora de arranque. NO toca el edge ni el carril transaccional (Gmail),
-- que no usa este cap y sale al instante a cualquier hora.
-- =============================================================================

ALTER TABLE public.config_global
  ADD COLUMN IF NOT EXISTS ses_envio_hora_inicio smallint NOT NULL DEFAULT 9;

COMMENT ON COLUMN public.config_global.ses_envio_hora_inicio IS
  'Hora AR (0-23) a partir de la cual arranca la ráfaga diaria del carril SES (marketing/captación). ses_warmup_cap_hoy() devuelve 0 antes de esta hora. No afecta lo transaccional (Gmail). Default 9.';

CREATE OR REPLACE FUNCTION public.ses_warmup_cap_hoy()
RETURNS integer
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
declare v_cfg record; v_dia int; v_hora_inicio int;
begin
  select ses_pausado_reputacion, ses_warmup_inicio, ses_warmup_cap_override, ses_envio_hora_inicio
    into v_cfg from public.config_global where id = 1;

  -- Gate horario: el carril SES no arranca antes de la hora de inicio (AR).
  v_hora_inicio := coalesce(v_cfg.ses_envio_hora_inicio, 0);
  if extract(hour from now())::int < v_hora_inicio then
    return 0;
  end if;

  if coalesce(v_cfg.ses_pausado_reputacion, false) then return 0; end if;
  if v_cfg.ses_warmup_cap_override is not null then
    return greatest(0, least(v_cfg.ses_warmup_cap_override, 50000));
  end if;
  if v_cfg.ses_warmup_inicio is null then return 0; end if;
  v_dia := (current_date - v_cfg.ses_warmup_inicio) + 1;
  return case
    when v_dia <  1  then 0
    when v_dia <= 2  then 500
    when v_dia <= 4  then 1000
    when v_dia <= 6  then 1500
    when v_dia <= 8  then 2500
    when v_dia <= 10 then 3000
    when v_dia <= 12 then 3500
    when v_dia <= 14 then 4000
    when v_dia <= 16 then 4500
    else 5000 end;
end $function$;
