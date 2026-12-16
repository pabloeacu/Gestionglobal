-- 0792 · DGG-284 §6 (fan-out B#3) — el motor de ofrecimientos NO debe ofrecer formularios
-- de evento que estén en "modo próximamente".
--
-- Problema: public.gg_ofrecimientos_diario() (mig 0592, cron 'gg-ofrecimientos-real' ACTIVO)
-- recorre los formularios categoría='evento' con activo+publico+publicado_notificado_at IS NULL
-- y los ofrece, marcando publicado_notificado_at=now() (aviso one-shot). Si un form-evento se
-- pausa con modo_proximamente=true, el cron igual lo ofrecería (link a un form pausado) y
-- QUEMARÍA el aviso one-shot: al reabrir ya no dispararía. Hay que excluir los pausados.
--
-- Implementación: en vez de reescribir a mano las ~140 líneas del motor (riesgo de transcripción),
-- tomamos su definición viva con pg_get_functiondef y le insertamos UNA condición en el WHERE del
-- loop de eventos, preservando el resto byte a byte. Determinístico: en una BD fresca corre después
-- de 0592 (que define el WHERE que acá matcheamos) y falla ruidosamente si el patrón no aparece.
-- Aditivo y reversible (volver a 0592 restaura el comportamiento previo).

BEGIN;

DO $mig$
DECLARE
  v_def text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.gg_ofrecimientos_diario()'::regprocedure);

  -- Insertar "AND f.modo_proximamente = false" junto al resto de los filtros del FOR v_form,
  -- reusando (\1) el mismo whitespace/indentación que separa las condiciones existentes.
  v_new := regexp_replace(
    v_def,
    'WHERE f\.categoria = ''evento'' AND f\.activo = true AND f\.publico = true(\s*)AND f\.publicado_notificado_at IS NULL',
    'WHERE f.categoria = ''evento'' AND f.activo = true AND f.publico = true\1AND f.modo_proximamente = false\1AND f.publicado_notificado_at IS NULL'
  );

  IF v_new = v_def THEN
    RAISE EXCEPTION '0792: el patrón del WHERE del loop de eventos no matcheó — el motor cambió; revisar a mano.';
  END IF;

  EXECUTE v_new;
END $mig$;

COMMIT;
