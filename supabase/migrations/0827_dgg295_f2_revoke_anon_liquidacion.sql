-- 0827_dgg295_f2_revoke_anon_liquidacion.sql
-- DGG-295 · Fase 2 (cierre §6) — higiene de permisos del módulo de liquidación del partner.
--
-- La §6 de Fase 1/2 (agentes A·B) marcó que las RPCs de liquidación tienen EXECUTE para `anon`.
-- No es explotable (todas tienen el gate `private.is_staff()` → anon recibe 42501), pero contradice
-- R6 (sólo `authenticated`). HALLAZGO ADICIONAL al aplicar: el REVOKE de Fase 1 (mig 0825) fue
-- `FROM PUBLIC`, PERO Supabase otorga EXECUTE a `anon` de forma EXPLÍCITA (vía su bootstrap
-- `GRANT EXECUTE ON ALL FUNCTIONS … TO anon, authenticated`), no sólo vía PUBLIC → el REVOKE FROM
-- PUBLIC NO quitó el acceso de anon (cierre_check/conceptos_seed seguían con anon_exec=true).
-- El REVOKE correcto es `FROM anon` (y PUBLIC por las dudas). `authenticated` conserva su grant
-- explícito → gerencia (y el portal partner, que también es `authenticated`) siguen funcionando.
--
-- Barrido de todo el módulo partner_rendicion_* que aún tenía anon EXECUTE (defensa en profundidad
-- + consistencia; deja de ser un split de 2-de-N). recompute_estado/bloquear_cierre/movimientos/
-- resumen_pago ya estaban sin anon (hardening previo).

REVOKE EXECUTE ON FUNCTION public.partner_rendicion_cierre_check(uuid)                                  FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_conceptos_seed(uuid)                                FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_concepto_delete(uuid)                               FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_concepto_upsert(uuid, uuid, text, text, numeric, text, uuid, integer) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_egresos_vinculables(uuid)                           FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_linkear_pago_existente(uuid, uuid, uuid)            FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_liquidacion_get(uuid)                               FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_reabrir(uuid)                                       FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_registrar_pago(uuid, uuid, numeric, date, text, uuid, text) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.partner_rendicion_revertir_pago(uuid, text)                           FROM anon, PUBLIC;

-- Re-aseguro el grant que SÍ corresponde (idempotente).
GRANT EXECUTE ON FUNCTION public.partner_rendicion_cierre_check(uuid)                                   TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_conceptos_seed(uuid)                                 TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_concepto_delete(uuid)                                TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_concepto_upsert(uuid, uuid, text, text, numeric, text, uuid, integer)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_egresos_vinculables(uuid)                            TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_linkear_pago_existente(uuid, uuid, uuid)             TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_liquidacion_get(uuid)                                TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_reabrir(uuid)                                        TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_registrar_pago(uuid, uuid, numeric, date, text, uuid, text)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.partner_rendicion_revertir_pago(uuid, text)                            TO authenticated;
