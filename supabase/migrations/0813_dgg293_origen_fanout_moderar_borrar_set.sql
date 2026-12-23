-- ============================================================================
-- 0813 · DGG-293 (cierre §6) — coherencia del campo `origen` en TODO el fan-out de
-- escritores de credenciales_regulatorias. Capitaliza la doble auditoría del chunk:
--   · B1 (Agente B): credencial_reg_moderar publicaba SIN setear origen → una credencial
--     publicada por gestoría quedaba origen=NULL (confundida con histórico) y, peor, si un
--     cliente la había auto-cargado (origen='cliente_portal') y gerencia publicaba una
--     propuesta encima, el badge "Cargada por el cliente" seguía mintiendo. → origen='gestoria'.
--   · A (Agente A): credencial_reg_set pisaba origen='gerencia' AUN en un guardado sin
--     cambios (COALESCE conserva usuario/pwd pero el origen se perdía → el badge desaparecía).
--     → sólo estampar 'gerencia' cuando efectivamente se aporta usuario o contraseña nueva.
--   · B2 (Agente B): credencial_reg_borrar dejaba origen STALE (fila borrada con
--     origen='cliente_portal' fantasma). → origen=NULL al borrar (coherente: sin credencial,
--     sin origen). Habilita además que, tras un borrado, la meta/portal lo trate como
--     "sin credencial" (ver fix frontend #10: credAsignada exige dato real).
--
-- Las 3 funciones se reemplazan con su MISMA firma (R16: in-place, sin overload paralelo).
-- 100% aditivo sobre el comportamiento: sólo se agrega el manejo de `origen`.
--
-- R18 — smoke e2e (ejecutado en esta sesión con BEGIN/…/ROLLBACK; ver ERRORES.md E-GG-366..369):
--   · set no-op (sin usuario/pwd) sobre fila existente → origen CONSERVADO.
--   · set con usuario/pwd nuevo → origen='gerencia'.
--   · moderar 'publicar' → origen='gestoria'.
--   · borrar → origen=NULL, usuario/password NULL.
-- ============================================================================

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) credencial_reg_set — origen='gerencia' SÓLO si se aporta usuario o contraseña nueva
--    (un guardado vacío CONSERVA el origen previo → no borra el badge del cliente).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.credencial_reg_set(
  p_administracion_id uuid, p_plataforma text, p_usuario text, p_password text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE v_key text;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'solo gerencia puede cargar credenciales' USING ERRCODE = '42501';
  END IF;
  IF p_plataforma NOT IN ('ddjj','arca') THEN
    RAISE EXCEPTION 'plataforma inválida: %', p_plataforma USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.administraciones WHERE id = p_administracion_id) THEN
    RAISE EXCEPTION 'administración inexistente' USING ERRCODE = '23503';
  END IF;
  IF NULLIF(btrim(p_usuario), '') IS NULL AND NULLIF(p_password, '') IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.credenciales_regulatorias
                     WHERE administracion_id = p_administracion_id AND plataforma = p_plataforma) THEN
    RAISE EXCEPTION 'nada para guardar: usuario y contraseña vacíos' USING ERRCODE = '22023';
  END IF;
  v_key := private.cred_reg_key();
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'clave de cifrado no configurada (Vault: cred_reg_key)' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.credenciales_regulatorias AS c
    (administracion_id, plataforma, usuario, password_cifrada, estado, origen, updated_by, updated_at)
  VALUES (
    p_administracion_id, p_plataforma, NULLIF(btrim(p_usuario), ''),
    CASE WHEN NULLIF(p_password, '') IS NULL THEN NULL ELSE extensions.pgp_sym_encrypt(p_password, v_key) END,
    'publicado', 'gerencia', auth.uid(), now()
  )
  ON CONFLICT (administracion_id, plataforma) DO UPDATE SET
    usuario          = COALESCE(NULLIF(btrim(EXCLUDED.usuario), ''), c.usuario),
    password_cifrada = COALESCE(EXCLUDED.password_cifrada, c.password_cifrada),
    estado           = 'publicado',
    -- A (auditoría): sólo marcar 'gerencia' si realmente se aportó dato nuevo; un guardado
    -- vacío (COALESCE conserva) mantiene el origen previo (p.ej. 'cliente_portal') y su badge.
    origen           = CASE
                         WHEN NULLIF(btrim(EXCLUDED.usuario), '') IS NOT NULL
                           OR EXCLUDED.password_cifrada IS NOT NULL
                         THEN 'gerencia' ELSE c.origen END,
    updated_by = auth.uid(), updated_at = now();
END $fn$;
REVOKE ALL ON FUNCTION public.credencial_reg_set(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credencial_reg_set(uuid, text, text, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) credencial_reg_moderar — la rama 'publicar' marca origen='gestoria' (B1).
--    Base: definición vigente (mig 0646) + origen en el UPDATE de publicar.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.credencial_reg_moderar(
  p_administracion_id uuid,
  p_plataforma        text,
  p_accion            text,
  p_usuario           text DEFAULT NULL,
  p_password          text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_key text;
  c public.credenciales_regulatorias%ROWTYPE;
  v_final_usuario text;
  v_final_cipher bytea;
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'solo gerencia puede moderar credenciales' USING ERRCODE = '42501';
  END IF;
  IF p_plataforma NOT IN ('ddjj','arca') THEN
    RAISE EXCEPTION 'plataforma inválida: %', p_plataforma USING ERRCODE = '22023';
  END IF;
  IF p_accion NOT IN ('publicar','descartar') THEN
    RAISE EXCEPTION 'acción inválida: %', p_accion USING ERRCODE = '22023';
  END IF;

  SELECT * INTO c FROM public.credenciales_regulatorias
   WHERE administracion_id = p_administracion_id AND plataforma = p_plataforma
   FOR UPDATE;
  IF NOT FOUND OR c.prop_at IS NULL THEN
    RAISE EXCEPTION 'no hay una propuesta pendiente para moderar' USING ERRCODE = '22023';
  END IF;

  IF p_accion = 'descartar' THEN
    IF c.usuario IS NULL AND c.password_cifrada IS NULL THEN
      DELETE FROM public.credenciales_regulatorias
        WHERE administracion_id = p_administracion_id AND plataforma = p_plataforma;
    ELSE
      UPDATE public.credenciales_regulatorias SET
        prop_usuario = NULL, prop_password_cifrada = NULL, prop_origen = NULL,
        prop_por = NULL, prop_tramite_id = NULL, prop_at = NULL,
        moderada_por = auth.uid(), moderada_at = now()
      WHERE administracion_id = p_administracion_id AND plataforma = p_plataforma;
    END IF;
    RETURN;
  END IF;

  v_final_usuario := COALESCE(NULLIF(btrim(p_usuario), ''), c.prop_usuario, c.usuario);

  IF NULLIF(p_password, '') IS NOT NULL THEN
    v_key := private.cred_reg_key();
    IF v_key IS NULL THEN
      RAISE EXCEPTION 'clave de cifrado no configurada (Vault: cred_reg_key)' USING ERRCODE = '55000';
    END IF;
    v_final_cipher := extensions.pgp_sym_encrypt(p_password, v_key);
  ELSE
    v_final_cipher := COALESCE(c.prop_password_cifrada, c.password_cifrada);
  END IF;

  UPDATE public.credenciales_regulatorias SET
    usuario          = v_final_usuario,
    password_cifrada = v_final_cipher,
    estado           = 'publicado',
    origen           = 'gestoria',   -- B1: la credencial vigente pasó a venir del carril gestoría
    prop_usuario = NULL, prop_password_cifrada = NULL, prop_origen = NULL,
    prop_por = NULL, prop_tramite_id = NULL, prop_at = NULL,
    moderada_por = auth.uid(), moderada_at = now(),
    updated_by = auth.uid(), updated_at = now()
  WHERE administracion_id = p_administracion_id AND plataforma = p_plataforma;
END $fn$;
REVOKE ALL ON FUNCTION public.credencial_reg_moderar(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credencial_reg_moderar(uuid, text, text, text, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) credencial_reg_borrar — limpia también origen (B2). Base: mig 0651 + origen=NULL.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.credencial_reg_borrar(
  p_administracion_id uuid,
  p_plataforma        text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
BEGIN
  IF NOT private.is_staff() THEN
    RAISE EXCEPTION 'solo gerencia puede borrar credenciales' USING ERRCODE = '42501';
  END IF;
  IF p_plataforma NOT IN ('ddjj','arca') THEN
    RAISE EXCEPTION 'plataforma inválida: %', p_plataforma USING ERRCODE = '22023';
  END IF;
  -- Nula el secreto publicado + usuario + origen; conserva la fila y una eventual propuesta (prop_*).
  UPDATE public.credenciales_regulatorias
     SET password_cifrada = NULL, usuario = NULL, origen = NULL,
         updated_by = auth.uid(), updated_at = now()
   WHERE administracion_id = p_administracion_id AND plataforma = p_plataforma;
END $fn$;
REVOKE ALL ON FUNCTION public.credencial_reg_borrar(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credencial_reg_borrar(uuid, text) TO authenticated;
