-- ============================================================================
-- 0812 · DGG-293 — Portal DDJJ · AUTO-CARGA de credenciales por el CLIENTE (dueño).
--
-- Contexto (pedido Pablo): un cliente PBA sin credenciales del Portal de DDJJ ve hoy
-- una zona sin acción (vacío/pitch) al pasar de solapa — altamente confuso. La decisión
-- correcta (no mostrar botones de acceso a un login externo con credenciales que NO son
-- las de Gestión Global) se mantiene; lo que faltaba era un camino claro:
--   A) "Todavía no tenés tus credenciales" → formulario de DDJJ del portal (precargado).
--   B) "Ya las tenés → cargalas acá" → el PROPIO cliente las guarda, y el launcher aparece.
--
-- Hoy sólo GERENCIA carga (credencial_reg_set, staff-only). Esta migración abre el carril
-- de AUTO-CARGA por el dueño, escribiendo en la MISMA tabla única cifrada
-- (credenciales_regulatorias) que ya se refleja en el launcher del portal, la ficha de
-- gerencia y el banner del dashboard. "Una sola tabla, impacta en todos lados" — ya existe.
--
-- CLAVE §6-b (matriz estado×superficie): cuando el aviso lo dispara GERENCIA, el cliente
-- recibe mail+push+campanita+banner "credenciales cargadas" (DGG-253, trigger 0693). Si lo
-- carga EL PROPIO CLIENTE, auto-avisarse es absurdo → la RPC SELLA aviso_lista_enviado_at
-- (el WHEN del trigger la exige NULL → no dispara el fan-out) y aviso_banner_visto_at (el
-- banner del dashboard no aparece). Sólo se habilitan los botones de acceso.
--
-- Trazabilidad (valor agregado): columna aditiva `origen` para que la ficha de gerencia
-- sepa quién cargó la credencial vigente (soporte).
--
-- Reglas: R2 (RLS ya activa, deny-all directo — sólo RPC SECURITY DEFINER), R3 (secreto
-- cifrado server-side, nunca al front en claro), R6 (store sensible: no grant directo a
-- authenticated), R12 (tenancy: DUEÑO o staff; un cliente sólo su propia administración),
-- R16 (RPC net-new `credencial_reg_autocargar`, sin overload; `credencial_reg_set` se
-- reemplaza con su MISMA firma de 4 args → in-place, cero overload), R17 (SECURITY DEFINER
-- sobre tabla RLS sin policy de write). 100% ADITIVO: no cambia el contrato de ninguna RPC.
-- ============================================================================

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Columna de trazabilidad de origen (aditiva, nullable)
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.credenciales_regulatorias
  ADD COLUMN IF NOT EXISTS origen text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'credenciales_regulatorias_origen_chk'
      AND conrelid = 'public.credenciales_regulatorias'::regclass
  ) THEN
    ALTER TABLE public.credenciales_regulatorias
      ADD CONSTRAINT credenciales_regulatorias_origen_chk
      CHECK (origen IS NULL OR origen IN ('gerencia','gestoria','cliente_portal','carga_masiva'));
  END IF;
END $$;

COMMENT ON COLUMN public.credenciales_regulatorias.origen IS
  'DGG-293: quién cargó la credencial VIGENTE — gerencia | gestoria | cliente_portal | '
  'carga_masiva | NULL (histórico pre-DGG-293). Informativo (badge en la ficha de gerencia).';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) credencial_reg_set (GERENCIA) — misma firma de 4 args (R16: in-place, sin overload).
--    Único cambio funcional: marca origen='gerencia' en la fila que publica/edita.
--    Base: definición vigente (mig 0645 hardening) + origen.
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
  -- nada para guardar en un alta nueva (no pisa una fila existente vía COALESCE)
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
    estado           = 'publicado', origen = 'gerencia', updated_by = auth.uid(), updated_at = now();
END $fn$;
REVOKE ALL ON FUNCTION public.credencial_reg_set(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credencial_reg_set(uuid, text, text, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) credencial_reg_autocargar — AUTO-CARGA por el DUEÑO (cliente). Net-new (R16).
--    · Tenancy R12: assert_administracion_access + defensa en profundidad (un cliente
--      sólo su propia administración; staff también puede, inocuo).
--    · Plataforma fija 'ddjj' (el cliente nunca auto-carga ARCA — otro flujo).
--    · Alta fresca del cliente → usuario Y contraseña OBLIGATORIOS.
--    · Publica directo (estado='publicado') → el launcher aparece al instante (pedido Pablo).
--    · SELLA aviso_lista_enviado_at + aviso_banner_visto_at = now() → el trigger DGG-253
--      (0693) NO dispara mail/push/campanita y el banner del dashboard NO aparece: el
--      cliente ya lo sabe (lo cargó él). (§6-b: self-load × aviso = OFF.)
--    · origen='cliente_portal' (trazabilidad).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.credencial_reg_autocargar(
  p_administracion_id uuid,
  p_usuario           text,
  p_password          text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE v_key text; v_staff boolean := private.is_staff();
BEGIN
  -- Tenancy (R12): gate primario + defensa en profundidad sin GUC.
  PERFORM private.assert_administracion_access(p_administracion_id);
  IF NOT v_staff AND private.current_administracion_id() IS DISTINCT FROM p_administracion_id THEN
    RAISE EXCEPTION 'acceso denegado' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.administraciones WHERE id = p_administracion_id) THEN
    RAISE EXCEPTION 'administración inexistente' USING ERRCODE = '23503';
  END IF;

  -- Alta fresca del cliente: ambos obligatorios (sin COALESCE — no es una edición parcial).
  IF NULLIF(btrim(p_usuario), '') IS NULL OR NULLIF(p_password, '') IS NULL THEN
    RAISE EXCEPTION 'cargá el usuario y la contraseña del Portal de DDJJ' USING ERRCODE = '22023';
  END IF;

  v_key := private.cred_reg_key();
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'clave de cifrado no configurada (Vault: cred_reg_key)' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.credenciales_regulatorias AS c
    (administracion_id, plataforma, usuario, password_cifrada, estado, origen,
     updated_by, updated_at, aviso_lista_enviado_at, aviso_banner_visto_at)
  VALUES (
    p_administracion_id, 'ddjj', btrim(p_usuario),
    extensions.pgp_sym_encrypt(p_password, v_key),
    'publicado', 'cliente_portal',
    auth.uid(), now(),
    now(),  -- sella el aviso one-time (mail+push+campanita) → el trigger 0693 no dispara
    now()   -- sella el banner del dashboard → no aparece "credenciales cargadas"
  )
  ON CONFLICT (administracion_id, plataforma) DO UPDATE SET
    usuario          = btrim(EXCLUDED.usuario),
    password_cifrada = EXCLUDED.password_cifrada,
    estado           = 'publicado',
    origen           = 'cliente_portal',
    updated_by       = auth.uid(),
    updated_at       = now(),
    -- Respeta un sello previo; si estaba NULL, lo sella ahora. En ambos casos NEW queda
    -- NOT NULL → el WHEN del trigger 0693 (aviso_lista_enviado_at IS NULL) es false.
    aviso_lista_enviado_at = COALESCE(c.aviso_lista_enviado_at, now()),
    aviso_banner_visto_at  = COALESCE(c.aviso_banner_visto_at, now());
END $fn$;
REVOKE ALL ON FUNCTION public.credencial_reg_autocargar(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credencial_reg_autocargar(uuid, text, text) TO authenticated;

COMMENT ON FUNCTION public.credencial_reg_autocargar(uuid, text, text) IS
  'DGG-293 · Auto-carga de credenciales del Portal de DDJJ por el DUEÑO (cliente) desde '
  '/portal/ddjj. Publica directo + sella avisos (no auto-aviso) + origen=cliente_portal. '
  'Tenancy R12 (sólo su propia administración). Gemela de credencial_reg_set pero owner-gated.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) credencial_reg_meta — misma firma (R16, in-place) + devuelve `origen` para que
--    la ficha de gerencia muestre un badge "cargada por el cliente". Base: definición
--    vigente (mig 0806, con gate de jurisdicción PBA para el banner E-GG-355) + origen.
--    `origen` NO es secreto (sólo "quién la cargó"); se devuelve en el caso existe=true.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.credencial_reg_meta(p_administracion_id uuid, p_plataforma text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_staff boolean := private.is_staff(); r record; v_es_pba boolean := true;
BEGIN
  IF p_plataforma NOT IN ('ddjj','arca') THEN
    RAISE EXCEPTION 'plataforma inválida: %', p_plataforma USING ERRCODE = '22023';
  END IF;
  PERFORM private.assert_administracion_access(p_administracion_id);
  IF NOT v_staff AND private.current_administracion_id() IS DISTINCT FROM p_administracion_id THEN
    RAISE EXCEPTION 'acceso denegado' USING ERRCODE = '42501';
  END IF;

  -- E-GG-355: el banner DDJJ es PBA-only. Gate defensivo: v_es_pba FALSE sólo si el
  -- cliente es claramente CABA/Neuquén y NO PBA. Desconocido → PBA (preserva actual).
  IF p_plataforma = 'ddjj' THEN
    v_es_pba := NOT EXISTS (
      SELECT 1 FROM public.administraciones a
      LEFT JOIN public.matricula_extra me ON me.administracion_id = a.id
      WHERE a.id = p_administracion_id
        AND a.matricula_rpac IS NULL
        AND (a.matricula_rpa IS NOT NULL OR me.jurisdiccion IN ('caba','neuquen'))
    );
  END IF;

  SELECT usuario,
         (password_cifrada IS NOT NULL) AS tiene_password,
         estado, updated_at, origen,
         (prop_at IS NOT NULL) AS pendiente,
         (aviso_banner_visto_at IS NULL) AS banner_no_visto
    INTO r
    FROM public.credenciales_regulatorias
   WHERE administracion_id = p_administracion_id AND plataforma = p_plataforma;
  IF NOT FOUND THEN RETURN jsonb_build_object('existe', false, 'pendiente', false, 'banner_pendiente', false); END IF;
  IF NOT v_staff AND r.estado <> 'publicado' THEN
    RETURN jsonb_build_object('existe', false, 'pendiente', r.pendiente, 'banner_pendiente', false);
  END IF;
  RETURN jsonb_build_object(
    'existe', true, 'usuario', r.usuario, 'tiene_password', r.tiene_password,
    'estado', r.estado, 'updated_at', r.updated_at, 'pendiente', r.pendiente,
    'origen', r.origen,
    'banner_pendiente', (
      COALESCE((SELECT ddjj_avisos_habilitados FROM public.config_global LIMIT 1), false)
      AND r.estado = 'publicado' AND r.usuario IS NOT NULL AND r.tiene_password AND r.banner_no_visto
      AND v_es_pba
    )
  );
END;
$function$;
