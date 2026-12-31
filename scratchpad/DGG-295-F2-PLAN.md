# DGG-295 Fase 2 — Plan de ejecución (autónomo, phase-gated)

Invariante maestro: **100% ADITIVO**. El devengado (partner_sabana + totales de rendición
+ partner_atribuciones) NUNCA se toca. No romper nada en producción.

## Decisiones de Pablo (locked)
1. Registra el pago: **solo gerencia** (desde el modal). JL no informa.
2. Caja destino GG: **elegible por pago** (default = MP. Gestión Global `196ea7c8…`).
3. Reabrir con pagos asentados: **BLOQUEAR** + modal ofrece revertir los pagos que bloquean.
4. Conceptos: **auto-sugeridos editables** (reintegro GG / utilidad GG / utilidad partner).
5. Rendición actual: **linkeo asistido opcional** (atar los 3 egresos de Saveriano sin recargar).
+ Caja del partner = **campo editable** en el partner.
+ Foto del saldo = se congela al cerrar, se descongela al reabrir/eliminar.
+ Pagos = egresos reales que salen de la caja FunPlata (partner_id_atribucion=NULL!),
  marca egreso-a-tercero vs transferencia-entre-cuentas; descripción = prefijo fijo + sufijo libre.

## Mapa del sistema (verificado)
- FunPlata partner = `784902ff-bb24-4664-a6a5-3c9429e79c97`; caja = `Bco. Pcia. FundPlata` `7367abe8-d0dc-446e-ae53-155d3bcc6c99` (saldo $4.513.688,46).
- GG caja = `MP. Gestión Global` `196ea7c8-867a-45c7-8116-090fa69fe258` (saldo $7.607.469,62).
- Rendición cerrada = `861fd55c-176e-4a88-b214-480461a91944` (01-jul→31-dic-2026). neto GENERATED.
- 3 egresos de cierre (30-dic) en caja FunPlata, partner_id_atribucion=NULL (NO devengado):
  - `ec7d8772…` egreso $5.000.000 — Reintegro de Gastos a GG (contrasiento = ingreso $5M en GG `90f62fec…`)
  - `bcc72092…` egreso $6.527.155,77 — Retiro Utilidad GG
  - `e463757d…` egreso $6.527.155,77 — Retiro Utilidad FundPlata
- partner_cerrar_rendicion: borrador→cerrada (no recalcula totales). partner_crear snapshotea atribuciones.
- Guard trg_prend_bloquear_cierre: cerrada→{pagada,cancelada}, pagada→cancelada. Montos inmutables.
- fz_crear_movimiento_manual(p_partner_id_atribucion DEFAULT NULL) / fz_crear_transferencia(par) / fz_anular_movimiento (egreso simple) / fz_revertir_movimiento (maneja par transferencia).
- cajas_con_saldo: saldo = Σ(ingreso+transf_in) − Σ(egreso+transf_out), excluye anulado.
- movimientos.origen CHECK (sin 'liquidacion_partner' aún). estado {pendiente_id,identificado,anulado}.
- partners RLS = partners_staff_all (is_staff ALL) → se puede setear caja_id por update directo.
- is_staff = get_user_role() IN (gerente,operador). Pablo uid `49aca7aa-b4fb-4855-aaf3-f05ddafa56d5` (gerente).

## FASE A (mig 0820) — caja + foto + evolución  [✅ HECHA · commit 8d77a34 · en vivo]
# Verificado: R16 0 overloads · running balance = $4.513.688,46 exacto · freeze e2e OK (rollback) ·
# build limpio · QA vivo (panel premium, saldo match, corte "cierre", console limpia) · FunPlata→caja.
- partners.caja_id (FK cajas, SET NULL) + idx.
- partner_rendiciones.saldo_caja_snapshot / _at / _caja_id.
- movimientos.rendicion_id (FK, SET NULL) + idx + origen 'liquidacion_partner'.
- partner_cerrar_rendicion: congela foto del saldo de la caja del partner.
- fz_caja_saldo_evolutivo(caja, desde, hasta, limit) → saldo running por movimiento.
- Front: partner edit → selector de caja; RendicionDetail → foto congelada + panel evolución.
- Gate: regen types + build + §6 (lectura) + QA vivo.

## FASE B (mig 0821) — conceptos + pagos + estado machine  [✅ aplicada + commit 4ab6cf1]
# Verificado: R16 0 overloads · R17 audit SECDEF · e2e COMPLETO (seed→pago egreso+transfer→
# pagada→revertir→cerrada→reabrir→borrador; reabrir-bloqueado con pagos; DEVENGADO INTACTO,
# 0 pagos atribuidos) con ROLLBACK · build limpio. §6 3-agentes CORRIENDO + QA vivo pendiente.
- Tablas partner_rendicion_conceptos + partner_rendicion_pagos (RLS is_staff, GRANTs, audit).
- estado += 'pagada_parcial'. Guard ampliado (transiciones nuevas, montos inmutables).
- RPCs: conceptos_seed / concepto_upsert / concepto_delete / registrar_pago / revertir_pago / reabrir / liquidacion_estado.
- Front: RendicionLiquidacion (conceptos + pagos + modal Registrar pago con saldo caja/monto/restante/impactos + revertir + reabrir).
- Gate: regen types + build + §6 FULL + EJERCITAR e2e (BEGIN/INSERT/verificar/ROLLBACK) + QA vivo.

## FASE C (mig 0822) — linkeo rendición actual + guardrail + backfill  [✅ HECHA · commit 9460bd6 · en vivo]
# Verificado: R16 0 overloads · R18 e2e real (seed→linkear→desvincular; egreso queda 'identificado' no
# anulado; devengado INTACTO 331→331; rollback forzado) · build limpio · QA vivo end-to-end (gerente):
# guardrail con total exacto, VincularModal imputa los 3 (colisión de sugerencia resuelta), estado→pagada,
# badges "Egreso vinculado"+"Desvincular", caja con tag cyan, consola sin errores · SQL vivo (pagada, 3
# vinculados, los 3 egresos partner_id_atribucion=NULL + estado identificado) · 3 agentes §6 REVISAR F2C.
- partner_rendicion_linkear_pago_existente + partner_rendicion_egresos_vinculables + col es_vinculado.
  Hallazgo crítico E-GG-381 (seed espeja egresos ya pagados → doble-pago ~$18,3M) → linkeo + guardrail.
- Hardening E-GG-382..388 (índices FK, REVOKE recompute_estado, registrar_pago exige concepto,
  concepto_upsert no baja bajo lo pagado, 'cancelada' terminal, reversión etiquetada, gate Pagar, reload).
- Front: VincularModal + banner guardrail + badge/Desvincular en RendicionLiquidacion; RendicionCajaPanel
  (reversión etiquetada + copy "sin foto" por estado). "Ver en Movimientos" por pago linkea al movimiento.
- Backfill 861fd55c: conceptos ajustados a los 3 egresos reales ($18.054.311,54) + vinculados → PAGADA.
  Snapshot = NULL a propósito (saldo al cierre $22.568.000 visible en la fila del corte; no fabricar foto).

## FINAL
- Email a los 2 gerentes (JL + BCC Pablo gmail personal) — solo cuando TODO esté robusto/inmejorable.
  [PENDIENTE: esperar cierre de los 3 agentes §6 REVISAR de F2C antes de enviar.]
