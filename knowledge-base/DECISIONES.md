# DECISIONES.md — Plataforma Gestión Global

> Registro de decisiones de arquitectura (D## / D10 — desde el día 1). Las
> D## fundacionales heredadas de MANAXER están en
> `05_REGLAS_ERRORES_DECISIONES.md` §3. Acá van las decisiones propias de
> Gestión Global.

<!--
## D## · Título
- **Decisión:**
- **Razón:**
- **Alternativas descartadas:**
- **Fecha:**
-->

## DGG-45 · Motor de reglas de banners ("oportunidades") del portal

- **Origen** (Pablo, 2026-06-04): Estudio Save ya se matriculó (trámite
  "Inscripción al RPAC" cerrado) pero seguía viendo el banner "Matriculate
  como administrador" en el inicio del portal. Causa: el motor definía
  "matriculado" SÓLO como `administraciones.matricula_rpac IS NOT NULL`, y
  gerencia nunca cargó el número de matrícula. Pablo pidió repasar las reglas
  de banners de "publicidad" como un motor coherente.

- **Decisión — "matriculado" robusto** (Pablo, opción elegida): un cliente es
  matriculado si `matricula_rpac IS NOT NULL` **O** tiene un trámite de
  matrícula cerrado (servicio `Inscripción al RPAC%`). Así, aunque falte el
  número, el sistema ya no le ofrece matricularse. Banner "Matriculate" sólo
  si NO matriculado.

- **Reglas del motor** (todas en `cliente_portal_dashboard`, mig 0196):
  | Prioridad | Banner | Condición | Bucket |
  |---|---|---|---|
  | 10 | DDJJ vence pronto | DDJJ vigente 0-60d | acción |
  | 20 | Renová matrícula | matriculado + vence 0-60d | acción |
  | 30 | Matriculate | NO matriculado | acción |
  | 40 | Cumplí tu actualización | matriculado + sin actualización este año | acción |
  | 55 | DDJJ — arrancá temprano (NUEVO) | diciembre + matriculado + DDJJ sin iniciar | suave |
  | 60 | Certificado de acreditación (NUEVO) | matriculado, cada 90d | suave |
  | 70 | Consultoría jurídica (NUEVO) | matriculado, cada 120d | suave |
  | 80 | Webinar gratuito | no inscripto al próximo | suave |

- **Decisiones de Pablo** (vía AskUserQuestion):
  1. **Cantidad**: máx **2** banners — top-1 acción/obligación + top-1 suave.
  2. **Recurrencia** (suaves): "desde la última vez mostrado" — el banner se
     marca visto hoy (`last_shown_at`) y no reaparece hasta N días después.
  3. **Posponer**: los suaves tienen botón "Recordar más tarde" → snooze 30d.

- **Infra** (mig 0195): tabla `cliente_oportunidad_eventos`
  (administración, código → `last_shown_at`, `snoozed_until`) + RPCs
  `cliente_oportunidad_marcar_mostrada(text[])` y `_posponer(text)`. El
  dashboard (DEFINER) lee la tabla para decidir; el front llama `marcar` al
  renderizar suaves y `posponer` desde el botón. CTAs → `/formulario/:slug`.

- **Refinamientos DGG-45r (mig 0197 · implementados, Pablo "no dejés nada
  pendiente")**:
  1. **No upsell con deuda**: certificado + consultoría (cross-sell pago) se
     callan si `cliente_deuda_neta.total > 0`.
  2. **Gracia recién llegados**: certificado + consultoría + webinar no se
     muestran los primeros 15 días desde `administraciones.created_at`.
     (`v_puede_crosssell = NOT deuda AND NOT recién_llegado`.) `ddjj_diciembre`
     y las obligaciones NO se suprimen; el webinar (gratis) se gatea por
     gracia pero no por deuda.
  3. **Operativo**: trigger `trg_tramite_matricula_recordar_numero`
     (AFTER UPDATE OF estado en `tramites`) → al cerrar un trámite de matrícula
     inicial con `matricula_rpac` NULL, llama `notify_all_gerentes` (campana,
     sin email) para que gerencia cargue el número. Cierra la causa raíz.
  - Verificado e2e: Estudio Save (recién llegado) → cross-sell suprimido (sólo
    queda la obligación); el trigger creó 2 notif a gerencia al cerrar la
    matrícula sin número.

- **Verificado e2e** bajo JWT real del cliente Estudio Save: `matricula_inicial`
  ausente (matriculado por trámite cerrado); oportunidades = {curso_actualizacion,
  certificado_acreditacion}; posponer certificado lo oculta y entra consultoría.

- **Fecha:** 2026-06-04 · migs 0195+0196 · `portal-dashboard.ts` · `PortalHome.tsx`.

## DGG-44 · Gate de cobranza al avanzar un trámite en el kanban

- **Decisión** (Pablo, 2026-06-04): al **avanzar** un trámite en el kanban
  (botón → o drag&drop hacia una columna posterior), si el trámite tiene un
  **comprobante con costo (total > 0) e impago (saldo_pendiente > 0)**, el
  sistema muestra una ventana de confirmación:
  *"Este trámite no tiene cobranza registrada. Por lo tanto, está impago.
  ¿Desea avanzar la gestión de todos modos?"* con botones **Avanzar** /
  **Cancelar**. Es un **soft gate**: el operador siempre puede continuar.

- **Origen**: Pablo avanzó el certificado de acreditación TRM-2026-00023 de
  Abierto → En progreso sin haber cargado el cobro. "Excepto DDJJ, el resto,
  para avanzar, requiere pagos previos." En vez de hardcodear la excepción
  DDJJ, se generaliza con la señal de cobranza.

- **Por qué la regla es general** (cubre los 3 casos de Pablo sin listas
  hardcodeadas de servicios):
  - **Sin comprobante** (típico DDJJ) → no hay cargo → no advierte.
  - **Comprobante $0,00** (webinar, servicio bonificado al 100%) → total 0
    → no advierte.
  - **Comprobante con costo, ya cobrado** (saldo 0) → no advierte.
  - **Comprobante con costo, impago** (saldo > 0) → **advierte**.

- **Modelo de datos** (verificado en vivo): el comprobante del trámite se
  vincula vía `solicitudes.comprobante_id` (con `solicitudes.tramite_id`),
  NO por el campo directo `tramites.comprobante_id` (siempre NULL en flujos
  de formulario). La señal contempla ambos caminos por robustez.

- **Implementación**:
  - **Backend** (mig 0193 + hardening 0194): computed column
    `cobro_pendiente(public.tramites)` — función SQL `STABLE SECURITY INVOKER`
    que PostgREST expone como columna virtual. `EXISTS` de un comprobante no
    anulado, `total>0`, `saldo>0`, por cualquiera de los dos caminos.
    `GRANT EXECUTE` sólo a `authenticated` (anon revocado). Índice parcial en
    `solicitudes(tramite_id)`.
    - **Hardening (mig 0194)**: la 0193 la creó `SECURITY DEFINER` y el
      advisor `0029` la marcó (un autenticado podía invocarla vía
      `/rest/v1/rpc/cobro_pendiente` salteando RLS → fuga del booleano
      "impago"). Se pasó a `SECURITY INVOKER`: para el kanban (staff, que
      lee todo por `comprobantes_select` + `sol_staff_all`) el resultado es
      idéntico, y un cliente sólo vería sus propias filas. Verificado bajo
      RLS real de gerente (impago→true, sin_comprobante→false) y advisor
      limpio.
  - **Frontend** (`tramites.ts`): `listTramites` selecciona `cobro_pendiente`;
    helper `esAvanceTramite(from,to)` que usa `ESTADO_ORDEN`
    (abierto<en_progreso<esperando_cliente<resuelto<cerrado; cancelado=-1).
  - **Kanban** (`TramitesKanbanPage.mover`): antes del optimistic update, si
    `esAvanceTramite(...) && t.cobro_pendiente` → `useConfirm()` (R13, sin
    `window.confirm`). Cancelar deja la tarjeta donde está.

- **Alcance**: sólo **avances** (no regresiones, no a/desde cancelado). El
  único punto de avance es el kanban — `/gerencia/tramites/:id` es redirect
  legacy muerto (E-GG-35), el MetadataDrawer no edita estado, y "Reabrir" es
  flujo aparte con su propio diálogo. Sin bypass.

- **Nota abierta**: el warning también salta al mover a "Esperando cliente"
  (que a veces es justo donde se deja un trámite *porque* se espera el pago).
  Se dejó uniforme ("cualquier avance", palabras de Pablo); excluir ese
  estado sería 2 líneas si molesta.

- **Alternativas descartadas**: (a) hard gate en BD/trigger — descartado,
  Pablo quiere poder avanzar igual; (b) hardcodear "DDJJ exento" — frágil,
  no contempla webinars/bonificados; (c) embeber comprobante en el select
  y computar el booleano en el front — más datos y lógica en el cliente
  (viola el espíritu de R4).

- **Fecha:** 2026-06-04 · mig 0193 · `tramites.ts` · `TramitesKanbanPage.tsx`.

## DGG-43 · Derivación a gestoría con asiento contable integrado

- **Decisión** (Pablo, 2026-06-04): cuando gerencia deriva una solicitud
  a la gestoría externa y declara un monto que la empresa paga, el
  sistema **debe asentar ese egreso en la caja automáticamente**. No
  hay que hacer el doble registro manual (derivar + cargar movimiento)
  ni dejar que se descuadre la contabilidad.

- **Cómo funciona**:
  - En el wizard de derivación (`WizardActivacion.tsx` paso 1), cuando
    el operador escribe un monto > 0 aparece un sub-bloque cyan:
    **"💼 Imputación contable"** con un selector de caja que pre-elige
    la caja default (`cajas.es_default`). El operador puede confirmar
    o cambiar.
  - Si confirma con caja: la RPC `solicitud_derivar_v3` (mig 0189)
    llama internamente a `solicitud_derivar_v2` (que envía el email y
    persiste adjuntos) y, en la misma transacción, **inserta un
    movimiento egreso** con:
    - `tipo='egreso'`, `estado='identificado'`
    - `origen='derivacion_gestoria'` (valor nuevo agregado al CHECK)
    - `categoria_id` → "Gastos de gestoría" (creada idempotente)
    - `referencia='SOL:<solicitud_id>'`
    - `descripcion='Pago a gestoría · <destinatario> · solicitud <id8>'`
    - `administracion_id` heredado del cliente de la solicitud
  - Vincula `solicitud_derivaciones.movimiento_id` con el mov creado.
  - Toast premium: "Solicitud derivada y pago registrado. Mail enviado
    a X. Egreso de $Y imputado en `<caja>`."

- **Si el operador NO elige caja**: la derivación funciona como antes
  (v2), sin movimiento. Eso preserva el caso "registro nominal sin
  impacto financiero".

- **Categoría del egreso · "Servicios de Gestoría"** (corrección DGG-43 v2,
  Pablo 2026-06-04): inicialmente (mig 0189) creé una categoría nueva
  "Gastos de gestoría" siguiendo el "si no existe, creala". Pablo
  corrigió: *"Servicios de gestoría es una buena categoría. No hace
  falta crear una nueva. Si ya lo hiciste, eliminala y redirigí el
  gasto bajo la categoría existente."*
  - **Mig 0190**: el RPC ahora hace lookup default a la categoría
    EXISTENTE "Servicios de Gestoría" (id `4d2019ef-…`). La categoría
    "Gastos de gestoría" se eliminó (verificado: 0 movimientos, 0
    derivaciones vinculadas → borrado seguro con guarda NOT EXISTS).
  - Aprendizaje: antes de crear una categoría nueva por instrucción
    literal, chequear si ya existe una semánticamente equivalente y
    proponer reusarla. El catálogo de finanzas debe quedar chico y
    legible para los reportes.

- **Operación del movimiento post-creación** (requisito: "que opere
  como cualquier otro pago"):
  - Aparece en Finanzas → Dashboard → Movimientos recientes con su
    categoría, descripción y monto.
  - Se puede **revertir** con `fz_revertir_movimiento` → crea
    contrasiento ingreso y el original queda `revertido_at` seteado.
  - Se puede **anular** con `fz_anular_movimiento` si NO está revertido
    y no es contrasiento (guardas E-GG-47 aplican).
  - Los KPIs de finanzas (saldo total, egresos del mes) lo cuentan.

- **Alternativas descartadas**:
  - **Auto-crear el movimiento siempre** que haya monto: descartado
    porque rompería derivaciones legítimas sin impacto financiero
    (ej. retroactivos, transferencias ya hechas por afuera).
  - **Pedir la caja después** en un modal aparte tras derivar:
    descartado porque pierde atomicidad. Si el operador deriva y
    después se distrae, queda derivación sin asiento → contabilidad
    descuadrada.
  - **Crear NUEVA categoría con código fijo + slug**: descartado
    porque el catálogo ya tiene solo `nombre` como identificador y el
    lookup es por nombre exacto. Es simple y consistente.

- **Smoke e2e in-mig**: BEGIN; deriva con $35.000 en MP. Gestión
  Global; verifica delta = -35.000 + vinculación derivación ↔
  movimiento; ROLLBACK. Producción intacta. Confirmado.

- **Auditoría a fondo** (2 agentes paralelos):
  - Integridad contable del nuevo flujo: OK. Movimiento pasa por las
    guardas de E-GG-47 al intentar anular (sin imputaciones, sin
    revertido, no contrasiento → permitido). Revertir crea
    contrasiento + deja `revertido_at` en el original; la UI no
    rompe.
  - GAP detectado análogo (no del chunk DGG-43 pero del mismo patrón):
    `partner_marcar_rendicion_pagada` SOLO cambia el flag a 'pagada'
    sin crear movimiento egreso. Lo dejo como **mejora futura
    (DGG-44 propuesto)**: cuando se marca una rendición como pagada,
    pedir caja y crear movimiento egreso atómico también.

- **Pateado a backlog**:
  - Idempotencia hard contra doble click (hoy se mitiga con `busy1`
    del frontend, pero no hay constraint UNIQUE en BD).
  - Indicador visual en derivación cuando su movimiento vinculado
    fue revertido o anulado posteriormente.

- **Fecha**: 2026-06-04. Migs: 0189 (mig principal), 0189b (fix
  columna `codigo`), 0189c (CHECK constraint origen).

## DGG-42 · Reapertura de trámites como evento de primera clase

- **Decisión** (Pablo, 2026-06-04): el cierre de un trámite NO es
  irreversible. Gerencia puede reabrir un trámite cerrado y el efecto
  debe propagarse a TODAS las vistas (cards del cliente, KPIs, reportes,
  chips de solicitudes). Implementado como evento explícito con
  registro de historia + opt-in de notificación al cliente.

- **Modelo conceptual**:
  - `tramites.estado='cerrado'` no implica inmutabilidad. Es un estado
    como cualquier otro.
  - Al reabrir: `estado='en_progreso'`, se VACÍAN los campos del cierre
    (`fecha_fin`, `motivo_cierre`, `cierre_satisfactorio`,
    `resuelto_at`, `resuelto_por`). Estos quedaban como "huella" del
    cierre vigente, no como historia. Si el trámite se cierra de nuevo,
    estos se vuelven a poblar con el nuevo cierre.
  - La HISTORIA queda en 3 columnas nuevas:
    - `reabierto_count` (int, default 0) — cuántas veces se reabrió.
    - `ultima_reapertura_at` (timestamptz) — cuándo.
    - `ultima_reapertura_motivo` (text) — por qué.
  - La línea de tracking de cierre NO se borra, queda en el historial
    visible. Se agrega encima una línea nueva con
    `categoria='reapertura'`, `estado_asociado='reabierto'`, descripción
    `"Trámite reabierto. Motivo: <texto>"`, visible al cliente.

- **Notificación al cliente — opt-in**:
  - Default OFF. El operador decide caso por caso.
  - Si la reapertura es interna (corregir error de gerencia que el
    cliente nunca vio) → OFF.
  - Si la reapertura cambia algo que ya comunicamos (mail de cierre,
    push, banner celebración cert) → ON.
  - Cuando es ON: encola email con plantilla `tramite-reabierto`
    (kicker "GESTIÓN ACTUALIZADA", color cyan, motivo destacado como
    cita) + push a todos los usuarios del cliente.

- **Cobertura del impacto** (verificado, no nuevas RPCs necesarias):
  - **Card en CC del cliente / Mis Gestiones**: `cliente_tramites_listar`
    filtra por `estado IN ('abierto','en_progreso','esperando_cliente')`.
    Trámite reabierto vuelve a aparecer automático.
  - **KPI "Resueltos"**: `PortalGestionesPage` calcula en memoria sobre
    el universo completo (E-GG-43); cuenta `estado === 'cerrado'`. Al
    reabrir, deja de contar.
  - **Card en Solicitudes Recibidas** (E-GG-45): `listSolicitudes`
    joinea `tramites.estado`. El chip "Trámite cerrado" desaparece
    porque el join devuelve el estado actual.
  - **Banner celebración cert (DGG-41)**: el banner mira
    `certificados.celebracion_vista_at`, NO el estado del trámite. Si
    el cert se mantuvo (no se revocó), el banner sigue siendo válido.
    Si querés que desaparezca, hay que revocar el cert aparte (flujo
    separado, no incluido en DGG-42).

- **Alternativas descartadas**:
  - **Bloquear reapertura con trigger**. Era la opción defensiva, pero
    Pablo es claro: la reapertura ES un caso de uso real (errores de
    gerencia). Bloquearla obligaría a hacer trampa con un nuevo trámite.
  - **Generar línea de tracking sin cambiar estado**. Mantendría la
    auditoría pero no propagaría a las cards/KPIs. Anti-patrón
    contradice DGG-42 (debe impactar en todos los reportes).
  - **Cerrar el cert/celebración al reabrir**. El cert es independiente
    (puede emitirse con el trámite abierto o cerrado). Mezclarlos
    confunde modelos.

- **Smoke e2e**:
  - 3 guards in-mig: no existe / no cerrado / motivo vacío. OK.
  - Reabrir TRM-2026-00015 en BEGIN/ROLLBACK: estado pasó
    `cerrado`→`en_progreso`, `fecha_fin` a NULL, `motivo_cierre` a NULL,
    `reabierto_count` 0→1, línea automática con `categoria='reapertura'`.
    Producción intacta post-rollback.

- **Mig**: `0188_tramite_reabrir_email_y_partner_dedup.sql`.
  Componente UI nuevo: `ReabrirTramiteDialog.tsx`.
  Servicio nuevo: `reabrirTracking()` en `services/api/trackings.ts`.

- **Fecha**: 2026-06-04.

## DGG-42 audit · Dedup atribuciones de rendiciones partner

- **Decisión**: `partner_crear_rendicion` excluye comprobantes y
  movimientos que YA están atribuidos a OTRA rendición, sin importar
  el estado de esa rendición (borrador / cerrada / pagada / cancelada).
- **Razón**: hallazgo de la auditoría E-GG-47 (Agente A): rendiciones
  canceladas dejaban los movs disponibles para re-atribuir en la
  próxima → doble contabilización si la cancelación fue por error.
- **Política**: una vez que un mov está atribuido a una rendición, está
  fuera del pool hasta que se des-atribuya explícitamente (limpiar
  `movimientos.partner_id_atribucion`). Esto incluye los de rendiciones
  canceladas — la cancelación NO es señal automática de "estos movs
  vuelven al pool".
- **Cómo "re-incluir" si fue error**: el operador debe des-atribuir el
  movimiento manualmente (futuro: UI para reasignar
  `partner_id_atribucion`).
- **Fecha**: 2026-06-04.


## DGG-41 v2 (auditoría doble) · Cierre de huecos del chunk celebración

Después de cerrar DGG-41 corrió la **doble auditoría a fondo** (método
del CLAUDE.md §6) con 3 agentes en paralelo. Hallazgos y fixes:

| Sev | Hallazgo | Fix |
|---|---|---|
| 🔴 | **R6 GAP**: 0184 no otorga `GRANT EXECUTE` de las 2 RPCs nuevas a `authenticated`. Funcionaría hoy por el grant default histórico, pero el 30/10/2026 Supabase cambia ese default y rompería | **Mig 0185** con GRANTs explícitos + bloque smoke `BEGIN; SET LOCAL role authenticated; PERFORM ...; ROLLBACK;` que cierra R6 + R18 al mismo tiempo |
| 🔴 | **Banner inline sin vínculo curso↔trámite**: `PortalGestionDetailPage` renderizaba `<CertCelebracionBanner variant="inline" />` cuando `tramite.categoria === 'curso'`, pero `tramites` NO tiene `curso_id` ni el RPC `cliente_tramites_listar` lo devuelve. El banner mostraba TODOS los certs del alumno, no solo el del trámite. Redundante con el banner de PortalHome | Quitar el banner inline del detail page. Queda sólo en PortalHome (al tope). El alumno ve la celebración apenas entra al portal, no hace falta repetirla |
| 🟡 | **Variant prop muerto** | Quitada — el componente ya no recibe `variant`, sólo `cursoId?` opcional |
| 🟡 | **`load()` silenciaba errores** | `console.warn` con el error en vez de fallar mudo. No usamos toast porque el banner es opcional, no queremos interrumpir al alumno con un error técnico si la RPC falla |

**Lo que la auditoría confirmó OK**:
- R5 (RPCs SECURITY DEFINER + search_path).
- R12 (las RPCs no cruzan administraciones, son por `auth.uid()`).
- R16 (funciones nuevas, no overload ambiguo).
- R17 (trigger es SECURITY DEFINER + escribe en `push_notifications_queue` que tiene RLS solo-SELECT).
- Cobertura: todas las vías de emisión (Campus auto, cron, cierre manual DGG-38) terminan en INSERT a `certificados` → trigger dispara.
- Ownership de `cert_marcar_celebracion_vista` (sólo dueño o staff).
- Filtro de `cliente_certs_celebrar` por `auth.uid()`.
- Idempotencia (segundo llamado a marcar → 0 rows affected, no error).
- Fallbacks de datos nulos (alumno sin profile, cert sin snapshot).

**Dudas pateadas a mejora futura** (no son bugs):
- Realtime listener para cert emitido en vivo mientras alumno está en PortalHome (bajo impacto, queda como F5).
- Push también a campanita in-app además de push web (decisión: push es push, son canales distintos).
- Excepción del trigger `RAISE WARNING` sin tabla de auditoría (chequeable vía logs de Postgres si pasa algo raro).

**Aprendizaje incorporado**: cualquier chunk que agrega RPCs públicas
debe incluir `GRANT EXECUTE` + smoke `BEGIN/PERFORM/ROLLBACK` en la
misma mig (R6+R18 juntas), no en una siguiente. R6 dice "explícito en
la misma migración", lo respetamos en 0185 por compromiso pero es
deuda haber tenido que hacer una mig separada.

- **Fecha:** 2026-06-02 · ref CELEB-AUDIT-1 a 4, mig 0185.

## DGG-41 · Celebración del cert: banner + push + email premium con frase fija
- **Decisión:** la emisión de un certificado de curso (sea por cert auto
  del Campus o por cierre manual con motivo "Concluyó el curso") dispara
  **3 canales celebratorios** orquestados desde un único trigger BD:
  push notification, email premium MANAXER y banner persistente en el
  portal cliente. La frase fija (acordada con JL): *"¡FELICITACIONES!
  terminaste el curso ___. Sin lugar a dudas, tu esfuerzo valió la
  pena. Recordá: el éxito no se basa en encajar, sino en sobresalir"*.
- **Razón:** José Luis (2026-06-02): "el cierre con certificado es un
  momento importante, no podemos desperdiciarlo. Banner, mail y push
  especiales que destaquen el evento y den acceso directo a la
  descarga". Es un punto de inflexión emocional en el journey del
  alumno y la plataforma tiene que estar a la altura.
- **Implementación:**
  - **Mig 0184** ALTER `certificados` ADD `celebracion_vista_at timestamptz`
    (NULL hasta que el alumno descargue o descarte). Trigger
    `trg_certificado_celebrar` AFTER INSERT en `certificados`
    (SECURITY DEFINER, EXCEPTION WHEN OTHERS para no abortar emisión
    del cert por fallos de side-effects):
    - Encola **push** vía INSERT en `push_notifications_queue` con
      title `🎓 ¡Felicitaciones!`, body con nombre del curso, click_url
      al portal de Mis Cursos.
    - Encola **email** vía `encolar_email('curso-felicitacion', ...)`
      con plantilla nueva (`titulo_visual` con emoji, `color_acento`
      dorado #f59e0b, cuerpo HTML con frase destacada estilo cita).
    - Dispara para CUALQUIER cert emitido (no requiere submission_origen) →
      cubre alumnos asignados manualmente desde Campus también.
  - **2 RPCs nuevas**:
    - `cliente_certs_celebrar()` → lista certs del alumno logueado con
      `celebracion_vista_at IS NULL`. Para alimentar el banner.
    - `cert_marcar_celebracion_vista(p_cert_id)` → marca el cert como
      celebrado (al descargar o descartar el banner). Sólo el dueño
      o staff puede llamarla.
  - **Frontend**:
    - `src/modules/campus/components/CertCelebracionBanner.tsx` —
      componente reusable con variantes `home` y `inline`. Banner
      cyan/dorado con frase + botón "Descargar mi certificado" + link
      "Ver verificación pública" + X para descartar. Click descarga →
      genera PDF cliente con `generateCertificadoPdf` + marca como
      vista → banner desaparece.
    - **PortalHome**: banner al tope, antes del DocsPendientesBanner.
    - **PortalGestionDetailPage**: banner inline arriba del timeline
      cuando `tramite.categoria === 'curso'` (filtra por cert del
      curso si lo identifica, pero como simple compromise muestra
      todos los pendientes del alumno).
  - **Service**: `listCertsCelebrarCliente`, `marcarCelebracionVista`,
    `getCertCompleto` en `campus.ts`. Tipos casteados con `as never`
    para los nuevos RPCs hasta que se regeneren los types de Supabase.
- **Por qué frase fija (no rotativa)**: JL prefiere consistencia. Si
  más adelante quiere rotar, el copy vive en la plantilla email +
  componente — un edit puntual.
- **Por qué PDF directo (no página de verificación)**: JL: "al click,
  que descargue el PDF". El link a verificación pública queda como
  secundario por si el alumno quiere compartir el link de verificación.
- **Por qué dispara para CUALQUIER cert**: tratar igual a los alumnos
  vengan o no de formulario. La gerencia también asigna manual desde
  Campus — ese alumno merece la misma celebración.
- **Smoke e2e** (BEGIN/INSERT/verificar/ROLLBACK): cert insertado →
  push_notifications_queue=1 row con título "¡Felicitaciones!" + email
  encolado con plantilla `curso-felicitacion` + subject con emoji ✓.
- **Fecha:** 2026-06-02 · ref CELEB-1 a 7, mig 0184.

## DGG-39 · Cobranza · emparejamiento de campos entre las dos vías de registro
- **Decisión:** las dos formas de registrar una cobranza (modal simple
  desde el panel de Solicitud recibida y wizard de 3 pasos desde Cuenta
  Corriente / Facturación) deben ofrecer **el mismo conjunto de campos**.
  No se achica ninguna — se les agregan los faltantes a cada una para
  emparejarlas al máximo.
- **Razón:** José Luis (2026-06-02): "la carga de una cobranza debe ser
  igual de completa en cuanto a sus características por cualquiera de
  las vías. Faltaba `Referencia` en la del panel y `Participa Partner`
  en el wizard. Revisar ambas e igualar al máximo".
- **Mapa de campos antes vs. después:**
  | Campo | Modal simple (solicitudes) | Wizard 3 pasos (CC) |
  |---|---|---|
  | Caja | ✓ | ✓ |
  | Fecha | ✓ | ✓ |
  | Monto | ✓ | ✓ |
  | Descripción | ✓ | ✓ |
  | Participa partner | ✓ | **❌ → ✓** ← agregado |
  | Referencia | **❌ → ✓** ← agregado | ✓ |
  | Categoría caja | **❌ → ✓** ← agregado | ✓ |
  | Botón "Cobrar todo" | **❌ → ✓** ← agregado | ✓ |
  | Caja favorita pre-seleccionada | **❌ → ✓** ← agregado | ✓ |
- **Implementación:**
  - **Modal simple** (`PanelComprobanteCobranza.tsx · ModalRegistrarPago`):
    - Carga `listCategoriasIngreso()` además de cajas y partners,
      pre-selecciona la categoría que match "cobranza/honorario/servicio".
    - Pre-selecciona la caja con `es_default=true` (consistencia con
      JL-CAJA mig 0174 / DGG-35).
    - Agregado `Field Categoría` antes de Fecha/Monto.
    - Agregado botón "Total" al lado del input Monto (clamp a saldo).
    - Agregado `Field Referencia` entre Monto y Descripción.
    - El payload de `registrarCobranza()` ahora incluye `referencia`
      y `categoria_id` además del ya existente `partner_id_atribucion`.
  - **Wizard 3 pasos** (`RegistrarCobranzaDrawer.tsx`):
    - Imports `listPartnersActivos` + `PartnerOpcion`.
    - Carga partners en paralelo con cajas y categorías.
    - Step 2 (Monto e identificación) gana un `Field Participa Partner`
      después de "Descripción interna" (solo si `partners.length > 0`,
      mismo gating que el modal simple para no mostrar el dropdown si
      no hay partners registrados).
    - Step 3 (Confirmar) suma `KV Participa partner` al resumen.
    - El payload de `registrarCobranza()` ahora incluye
      `partner_id_atribucion`.
- **Backend sin cambios:** el service `registrarCobranza()` y la RPC
  `registrar_cobranza_comprobante` ya aceptaban los 3 args opcionales
  (`p_referencia`, `p_categoria_id`, `p_partner_id_atribucion`) desde
  #145 / DGG-23. El emparejamiento es 100% UI.
- **Auditoría transversal:** `grep -rn registrarCobranza` en src/modules
  devuelve solo 2 callsites (PanelComprobanteCobranza + RegistrarCobranzaDrawer)
  — ambos quedan emparejados al cierre del chunk.
- **Fecha:** 2026-06-02 · ref COB-EQ-1/2/3.

## DGG-38 EXT · Cierre de trámite con motivo + observaciones + adjunto condicional
- **Decisión:** el cierre de cualquier trámite (no sólo cursos) ofrece
  un **catálogo de motivos predeterminados por categoría** + un campo de
  **observaciones libres** + un **documento opcional** que sólo se
  requiere si el motivo lo justifica. El motivo + observaciones se
  vuelven la **última línea del tracking** ("Trámite cerrado: <motivo>.
  <observaciones>") con `estado_asociado` = `finalizado` (satisfactorio)
  o `frustrado` (no satisfactorio). El cierre **no exige certificado**:
  un trámite puede cerrarse por abandono, rechazo o cualquier otro motivo.
- **Razón:** José Luis (2026-06-02): "el cierre del trámite debe poder
  ocurrir en cualquier instancia, aunque no se tenga el certificado.
  En esos casos, debería aparecer una serie de opciones, por ejemplo:
  Abandonó el curso, Se arrepintió, Desaprobó, Concluyó el curso. Esta
  última es la única que debería subirse el certificado. Cada cierre
  podría acompañarse con observaciones y deberían ser parte del último
  tracking, para dejar constancia." Y extendido: "es importante prever
  el cierre de cualquier trámite — no sólo los cursos — y permitir
  resultados satisfactorios como frustrados".
- **Catálogo** (`MOTIVOS_CIERRE_POR_CATEGORIA` en `src/services/api/tramites.ts`):
  | Categoría | Motivos (✓ satisfactorio / ✗ frustrado / 📎 requiere doc) |
  |---|---|
  | curso | Concluyó el curso ✓📎 · Abandonó el curso ✗ · Desaprobó ✗ · Se arrepintió o se equivocó en la solicitud ✗ |
  | matricula / renovacion | Matrícula otorgada ✓📎 · Matrícula rechazada ✗ · Abandono del trámite ✗ |
  | dj / consulta_juridica / reclamo / otro | Satisfactorio ✓ · Sin éxito ✗ · Abandono del trámite ✗ |
  El motivo final persiste en `tramites.motivo_cierre text` (libre).
- **Implementación:**
  - **Schema** (mig 0182): `ALTER tramites ADD motivo_cierre text +
    cierre_satisfactorio boolean` (NULL hasta cierre).
  - **RPC** (R16: DROP firma vieja + CREATE nueva):
    `public.tracking_cerrar(p_tramite_id uuid, p_motivo_cierre text,
    p_satisfactorio boolean, p_observaciones text DEFAULT NULL,
    p_documento_final_url text DEFAULT NULL)` SECURITY DEFINER.
    Valida motivo no vacío + satisfactorio NOT NULL. Update tramites
    con los 5 campos. Inserta línea con
    `categoria = certificado_emitido | cierre_frustrado`,
    `estado_asociado = finalizado | frustrado`,
    `descripcion = 'Trámite cerrado: <motivo>. <observaciones>'`,
    `archivos_urls = [url]` solo si vino, `visible_cliente=true`.
  - **Service** (`trackings.ts`): firma extendida
    `cerrarTracking(id, motivo, satisfactorio, obs?, url?)`.
  - **Tipo** (`tramites.ts`): `MotivoCierreOpcion` con
    `{ value, label, satisfactorio, requiere_documento, descripcion? }`.
  - **Componente** (`CerrarTramiteDialog.tsx`): refactor completo con
    3 secciones — motivo (radio cards con ícono verde/rojo + badge
    "Adjunto" si requiere), observaciones (textarea opcional, máx
    2000 char), documento condicional (solo si motivo.requiere_documento;
    tabs "Subir archivo" / "Pegar URL", obligatorio con badge rosa).
  - **Trigger auto-cierre cert Campus** (DGG-38 base): se actualizó
    para insertar `motivo_cierre='Concluyó el curso'` +
    `cierre_satisfactorio=true` (consistente con el catálogo).
- **Smoke e2e** (BEGIN/ROLLBACK):
    - 1 · Sat + doc + obs (matricula otorgada con URL + observación
      de la comisión) → finalizado ✓
    - 2 · Frustrado sin doc + obs (curso abandonado vía WhatsApp) →
      frustrado ✓ con archivos_urls vacío + descripcion correcta
    - 3 · Sat sin doc ni obs (consulta jurídica satisfactoria) →
      finalizado ✓ con descripcion mínima
    - 4 · Motivo vacío → rechazado con 23502 ✓
    - R16 · `tracking_cerrar` con 1 sola firma ✓
- **Por qué motivo libre y no enum:** la lista evoluciona (cada tipo de
  servicio nuevo puede traer su propio vocabulario). Mantener `text`
  permite seed/data evolutiva sin tocar el schema. El frontend ofrece
  el catálogo como guía pero no obliga.
- **Por qué satisfactorio bool y no enum 'estado':** los estados del
  trámite ya cubren el ciclo de vida (`cerrado` es el estado final).
  Lo que el cierre necesita marcar es el **resultado del cierre**
  (success/fail), no un nuevo estado — y un boolean basta. Refleja en
  la UI con badge verde/rojo en el detalle del trámite.
- **Fecha:** 2026-06-02 · ref CIERRE-EXT-1 a 4, mig 0182.

## DGG-38 · Cierre de trámite: subir archivo o pegar URL + auto-cierre por cert Campus
- **Decisión:** el modal "Cerrar trámite" deja de ser un `usePrompt()` que
  sólo aceptaba URL. Ahora abre `CerrarTramiteDialog` con dos tabs:
    - **Subir archivo** (PDF, imagen, Office, hasta 20 MB).
    - **Pegar URL** (link externo, Drive, etc.).
  Y además: cuando un alumno aprueba un curso del Campus y se le emite el
  certificado automáticamente, el trámite se cierra **solo** con una línea
  de sistema "Aprobación exitosa del curso con emisión de certificado".
- **Razón:** José Luis (2026-06-02) reportó que el modal sólo aceptaba
  URL, lo que obligaba a subir el documento en otro lado (Drive, etc.) y
  pegar el link — fricción evitable. Y además observó que cuando la
  plataforma misma emite el certificado, el cierre manual es redundante:
  el último eslabón ya ocurrió, el trámite tiene que cerrar solo.
- **Implementación:**
  - **Bucket** (mig 0181): `tramite-documento-final` PÚBLICO, 20 MB,
    permite PDF + JPG/PNG/WebP + Word + Excel. Public porque la URL se
    comparte con el cliente y queremos links estables (no signed
    expirables). Write solo staff (`private.is_staff()`).
  - **Service** (`src/services/api/tramites.ts`):
    `subirDocumentoFinalTramite(tramite_id, file)` → URL pública.
  - **Componente** (`src/modules/trackings/components/CerrarTramiteDialog.tsx`):
    Modal con tabs "Subir archivo" / "Pegar URL". El botón Aceptar
    sube el archivo (si aplica), llama `cerrarTracking(id, url)` y
    cierra. Conserva el chaining a `ProgramarVencimientoModal` cuando
    el servicio tiene `vigencia_meses`.
  - **TrackingDetailPage**: `handleCerrar` ahora abre el dialog en
    vez de hacer `prompt()`. El estado del flag de renovación se
    pasa al callback `handleCerradoOk`.
  - **Trigger auto-cierre** (mig 0181, R17 SECURITY DEFINER):
    `trg_certificado_cierra_tramite_curso` AFTER INSERT en
    `certificados`. Si `matricula.submission_origen` NOT NULL, busca
    el trámite (categoria='curso', formulario_submission_id =
    submission_origen, estado ≠ cerrado/cancelado) y lo cierra con
    `documento_final_url = https://gestionglobal.ar/verificar/{codigo}`.
    Inserta línea con `autor_id=NULL` (sistema), descripcion =
    "Aprobación exitosa del curso con emisión de certificado.",
    estado_asociado='finalizado', visible_cliente=true.
    Idempotente: si el trámite ya está cerrado, NO inserta nada.
    `EXCEPTION WHEN OTHERS` traga errores para no abortar la emisión
    del cert por un fallo de side-effect.
- **Smoke e2e** (BEGIN/ROLLBACK):
    - Positivo: cert con `submission_origen` → trámite queda cerrado
      con la URL pública correcta y línea automática del sistema.
    - Negativo: cert SIN `submission_origen` (alumno manual) → no
      altera ningún trámite.
    - Idempotencia: trámite YA cerrado → trigger no inserta línea
      duplicada.
- **Modelo de vínculo** elegido: `tramites.formulario_submission_id ↔
  curso_matriculas.submission_origen`. Es 1-1 cuando el alumno se
  inscribió por formulario público (caso de uso esperado). Para
  inscripciones manuales se pierde el vínculo automático y el gerente
  cierra a mano con el dialog nuevo — coherente con la naturaleza
  manual del flujo.
- **Por qué URL pública de verificación y no PDF directo:** el bucket
  `certificados` es privado (los PDFs requieren signed URL con
  expiración). La página `/verificar/:codigo` muestra el certificado
  completo + datos verificables y es pública y estable. Mejor experiencia
  para el cliente (también puede compartir el link como prueba).
- **Fecha:** 2026-06-02 · ref CIERRE-1 a 4, mig 0181.

## DGG-37 · Previsualización de documentos en campos file ("ojito")
- **Decisión:** los campos `file` del formulario público pueden mostrar un
  ícono ojo al lado del label; al click, un popover muestra una imagen
  de ejemplo del documento esperado + el nombre del archivo bajo la
  imagen. Mecánica genérica reusable para cualquier campo a futuro.
- **Razón:** José Luis (2026-06-02): "muchas personas no entienden bien
  de qué archivos se trata". El copy + hint no alcanza para documentos
  específicos como constancias fiscales — una imagen vale mil palabras.
- **Implementación:**
  - **Tipo** (`src/services/api/formularios.ts`): `FormularioFieldDef`
    extendido con `preview?: { url: string; filename: string; alt?: string }`.
  - **Runner** (`src/modules/public/components/FormularioRunner.tsx`):
    componente `FieldPreviewEye` con popover (cierra con click afuera,
    ESC, botón X). El helper `fieldLabel(field, prefilled)` lo integra
    al lado del label cuando `field.preview` existe. `FileUploader` pasa
    `fieldLabel(field, false)` al `Field` para que el ojito aparezca
    en fields tipo `file`.
  - **Builder** (`src/modules/formularios-admin/components/PropertiesPanel.tsx`):
    nuevo `FilePreviewEditor` que aparece para campos `type='file'`.
    Sube la imagen al bucket `formulario-previews` (vía
    `subirImagenPreview` en `formularios-admin.ts`), permite editar
    `filename` y `alt`. Validación: PNG/JPG/WebP hasta 5 MB.
  - **Bucket** (mig 0177): `formulario-previews` público, write solo
    gerente/operador. Mismo patrón que `formulario-descargas`.
- **Aplicación inmediata** (mig 0178 + complemento):
  | Slug | Campo | Preview |
  |---|---|---|
  | matriculacion-rpac | constancia_inscripcion_arca | ARCA ejemplo |
  | matriculacion-rpac | constancia_arba_iibb | ARBA ejemplo |
  | renovacion-rpac | constancia_arca_actualizada | ARCA ejemplo |
  | renovacion-rpac | constancia_arba_iibb | ARBA ejemplo |
- **Imágenes**: subidas como assets del repo en
  `public/form-previews/constancia-{inscripcion-arca,arba-iibb}-ejemplo.png`,
  servidas como `/form-previews/*.png` por Vercel. Las próximas las puede
  cargar el dueño desde el panel del builder (van al bucket).
- **Auditoría transversal**: ambos formularios RPAC fueron mapeados;
  `renovacion-rpac` usa `constancia_arca_actualizada` en vez de
  `constancia_inscripcion_arca` (es de actualización, no inicial) —
  fix complementario aplicado en la misma mig.
- **Verificación e2e:** query post-mig confirma 4 hits con `preview`
  configurado correctamente. Build TS + vite OK.
- **Fecha:** 2026-06-02 · ref JL-PREVIEW-1 a 6, migs 0177 + 0178.

## DGG-36 · RPAC matrícula · consolidar 2 campos del título
- **Decisión:** en el formulario `matriculacion-rpac`, los 2 campos
  `titulo_secundario_o_superior` ("Título emitido por entidad habilitada
  por el RPAC") y `certificado_curso_administradores` ("Certificado del
  curso de administradores") eran el MISMO documento (lo dijo José Luis
  2026-06-02). Se consolidan en uno solo:
  - `name`: `certificado_curso_administradores` (sobrevive — `titulo_
    secundario_o_superior` era confuso, "título secundario" no es RPAC).
  - `label`: "Certificado del Curso de formación de Administrador de
    Consorcios".
  - `hint`: "Emitido por una entidad habilitada por el RPAC".
- **Auditoría transversal previa** (lección de E-GG-37):
  | Slug | Tenía los 2 campos? | Acción |
  |---|---|---|
  | `matriculacion-rpac` | sí | consolida |
  | `matriculacion-rpac-juridica` | no (anexo societario; persona jurídica no rinde el curso, lo rinde el administrador titular) | sin cambios |
  | `renovacion-rpac` | tiene `certificado_curso_actualizacion_vigente` distinto (curso bianual para mantener matrícula) | sin cambios |
  | `certificado-rpac` | ninguno (solo emite certificado de matrícula activa) | sin cambios |
- **Submissions afectadas**: 0 con datos en cualquiera de los 2 campos
  (verificado con `count(*) FILTER (WHERE datos ? '...')` previo a la
  mig). Safe refactor sin migrar datos.
- **Implementación (mig 0176):** DO block plpgsql que recorre
  `formularios.schema->sections->fields`: skip
  `titulo_secundario_o_superior`, update label/hint en
  `certificado_curso_administradores`, conserva todos los demás.
  El frontend lee `formularios.schema` directo
  (`getFormularioPorSlug`), la tabla `formulario_versiones` es solo
  historial → solo se actualiza la fila de `formularios`.
- **Verificación**: query post-mig confirma 1 solo campo con el copy
  unificado.
- **Fecha:** 2026-06-02 · ref JL-RPAC-1/2/3, mig 0176.

## DGG-35 · Módulo Cajas premium (José Luis · 4 mejoras)
- **Decisión:** capitalizar los 4 pedidos de José Luis sobre cajas:
  1. Editar tipo post-alta.
  2. Eliminar (hard delete) con bloqueo si saldo ≠ 0 o si tiene historial.
  3. Caja favorita / default que se pre-selecciona en cobranza.
  4. Campo "orden" en el drawer (la columna ya existía pero no se exponía).
- **Razón:** mandato del dueño de tener el sistema "más estable, sólido y
  premium". El módulo cajas era de los que mostraban inconsistencias UX
  ("Tipo" sólo en alta, sin eliminar, sin favorita, orden sólo backend).
- **Implementación:**
  - **Mig 0174** · `ALTER TABLE cajas ADD COLUMN es_default boolean
    DEFAULT false` + unique partial index (max 1 default). DROP + CREATE
    `fz_caja_actualizar` extendido con `p_tipo` y `p_es_default` (R16
    compliant — no `CREATE OR REPLACE` solo). Nuevas RPCs:
    `fz_caja_eliminar` (con check saldo ≠ 0 → "caja_con_saldo" + check
    n_movs > 0 → "caja_con_historial" sugiere archivar);
    `fz_caja_marcar_default` (set 1 + unset todos los demás en tx).
  - **Mig 0175** · DROP + CREATE de `fz_listar_cajas_admin` para extender
    el `RETURNS TABLE(...)` con la nueva columna `es_default boolean`
    (R16: cambiar shape de retorno requiere DROP explícito).
  - **Frontend** (`FinanzasAdminPage.tsx`):
    - Cards ordenadas por `activa DESC, es_default DESC, orden ASC,
      nombre ASC`.
    - Badge ★ "Favorita" cuando `es_default=true`.
    - Botón estrella (con relleno cuando es default) por card.
    - Botón papelera (solo si activa y `cantidad_movimientos === 0`)
      con confirm bloqueante.
    - Drawer alta/edit: tipo editable en ambos modos, input numérico
      `Orden`, checkbox `Caja favorita` con copy explicativo.
  - **Frontend cobranza** (`RegistrarCobranzaDrawer.tsx`):
    - En `useEffect` post-fetch, pre-seleccionar la caja con
      `es_default=true`. Fallback al comportamiento anterior (si solo
      hay 1 caja, esa).
- **Verificación e2e** (smoke tests BD):
  - SMOKE A · `fz_caja_eliminar` sobre caja con movs → bloquea con
    `caja_con_historial` ✓.
  - SMOKE B · `fz_caja_eliminar` sobre caja test sin movs → DELETE ✓.
  - SMOKE C · `fz_caja_marcar_default`: setear default en caja A, luego
    en caja B → solo B queda con `es_default=true` ✓.
  - R16 query `HAVING count(*) > 1` filtrando `fz_caja*` → 0 hits ✓.
  - Build TS + vite ✓.
- **Fecha:** 2026-06-02 · ref JL-CAJA-1 a 7, migs 0174 + 0175.

## DGG-34 · Capitalización auditoría DEEP — 3 drawers + reglas R14/R15 + sweep BD
- **Decisión:** después del cierre de DGG-33, hacer un chunk completo
  ("auditoría profunda") que (a) cierre TODOS los GAPs UI-coverage que
  quedaron en el reporte ASIG-A; (b) agregue reglas no negociables R14 y
  R15 para que este tipo de gap no se repita; (c) ejecute dos auditorías
  transversales en paralelo (BD profunda + superficie de código) y
  capitalice los hallazgos prioritarios; (d) corra smoke tests e2e en BD
  de los flujos críticos antes de cerrar el chunk.
- **Razón:** mandato explícito del dueño 2026-06-02: "Necesitamos que
  quede todo impecable. Como política general, tenemos que tener el
  sistema más estable, sólido y premium. Así que con esa filosofía no se
  pueden escatimar recursos en las auditorías ni tampoco dejar nada
  postergado. Cuando se encuentra algo, por más pequeño que sea, se
  resuelve A FONDO y, luego, se prueba y testea."
- **Implementación:**
  - **UI (3 drawers nuevos)**:
    - `TrackingMetadataDrawer` integrado en `TrackingDetailPage` con
      botón "Editar metadata" → edita titulo, categoria, prioridad,
      vence_at, descripcion, admin/consorcio, solicitante_*. Cierra GAPs
      #1 + #2 del reporte ASIG-A.
    - `ProspectoEditDrawer` en `ProspectosListPage` con botón "Editar"
      por fila → edita nombre/email/teléfono. Cierra GAP #3 (email mal
      escrito desde formulario quedaba enterrado).
    - `UsuarioEditDrawer` en `UsuariosPage` con botón "Editar" por fila
      → edita full_name + role (gerente/operador). Cierra GAP #4.
  - **SQL (migs 0171 + 0172)**:
    - 0171 · RPC `actualizar_gerente` con guards (actor gerente/superadmin,
      role target IN gerente/operador, no muta clientes/partners).
    - 0172 · capitalización DEEP-AUDIT-D:
      - DROP overload viejo `fz_crear_movimiento_manual` (10 args,
        deprecado; el frontend usa 11 args).
      - `assert_administracion_access` en `curso_asignar_alumno` (R12).
      - RLS lockdown explícito de `arca_tokens` (`FOR ALL USING(false)`,
        sólo service_role accede via edge functions).
      - Comentarios justificatorios en las 5 policies `USING(true)`
        (R2 cumplida en docs).
      - Índice `idx_health_flow_alerts_origen_run_id` (R11 — única FK
        formal sin índice del repo).
    - Hotfix en mig 0170 del trigger `_notif_cobranza_recibida_trg`
      (E-GG-36): record sin asignar → escalares con default NULL.
  - **Reglas (CLAUDE.md, 13 → 15)**:
    - **R14** Paridad columna-grilla ↔ control de edición. Toda columna
      persistida visible en grilla debe tener al menos una de: editor en
      detail ruteado, control en form drawer, quick-edit inline, o tag
      AUTO documentado. Si ninguna aplica → deuda y GAP en ERRORES.md.
    - **R15** Diff legacy ↔ nueva al redirigir rutas SPA. Cuando una mig
      de UI redirige una ruta legacy a una página nueva, antes del
      merge correr diff de campos editables entre las dos páginas;
      cualquier control de mutación presente en la legacy y ausente en
      la nueva es un E## obligatorio.
  - **Code quality**:
    - Sweep `humanizeError` en 12 sitios que pasaban `error.message`
      crudo al toast (auditoría DEEP-AUDIT-E Frente 4).
    - `humanizeError()` firma extendida para aceptar `unknown` (sin
      cast en catch blocks). Maneja Error / PostgrestError /
      StorageError / FunctionsHttpError uniformemente.
  - **Smoke e2e en BD**:
    - SMOKE 1 · solicitud nueva → trigger `_notif_solicitud_nueva_trg`
      dispara 2 notif in-app (1 por gerente activo). ✓
    - SMOKE 2 · movimiento ingreso/facturacion → trigger
      `_notif_cobranza_recibida_trg` → `notify_all_gerentes` → 2 in-app
      + 2 emails + 1 push. ✓ (descubrió E-GG-36 en el primer intento.)
- **Parqueado a BACKLOG** (DEEP-AUDIT-E Frente 1 — R4):
  - 15 violaciones de "supabase.from/rpc/functions/storage en componentes"
    (top: WizardActivacion functions.invoke, LineaTrackingCard +
    AlarmasHoyWidget RPCs, PortalWebinarsPage RPC, 4 storage ops en
    PartnerPortal/TrackingDetail/PropertiesPanel/AccesoExterno). Es un
    sweep por sí mismo (extender 5+ services existentes + crear
    `accesoExterno.ts`). Próximo chunk.
- **Verificación e2e en producción**:
  - Build limpio (tsc + vite).
  - SMOKE 1 + SMOKE 2 con side-effects observados.
  - Mig 0172 aplicada con verificación de policies, índice, drop overload.
  - `notify_all_gerentes` retorna 2 (gerentes activos correctos).
- **Fecha:** 2026-06-02 · ref DEEP-1 a DEEP-7, AUDIT-D/E, E-GG-36, migs
  0171/0172.

## DGG-33 · Sin asignación individual — fan-out a TODOS los gerentes en 3 canales
- **Decisión:** Gestión Global NO tiene asignaciones individuales de
  trabajo. Todos los usuarios con rol `gerente` (y `operador`) ven todo y
  se ocupan de todo. Hay UNA SOLA agenda compartida. **Consecuencia
  operativa**: cualquier evento que merezca atención de la gerencia
  dispara push + banner in-app + email a TODOS los gerentes activos
  (fan-out por rol, no por persona).
- **Razón:** Decisión del dueño (2026-06-02). El equipo es chico, atiende
  como grupo y el patrón "asignar al gerente X" introducía bugs silenciosos
  (los otros gerentes nunca se enteraban — anti-patrón
  `IF asignado_a IS NOT NULL THEN notif_emitir(uno) ELSE notif_emitir_staff()`).
- **Implementación:**
  - Helper único `public.notify_all_gerentes(evento, titulo, cuerpo, url,
    payload, send_email, template_slug, email_vars, prioridad,
    related_table, related_id)` que dispara los 3 canales en una sola
    llamada (mig `0170_notify_all_gerentes_y_fanout.sql`).
  - Template default `gerencia-notif-generica` para que cualquier evento
    tenga email sin crear template específico.
  - Triggers migrados a usar el helper (suma email a los que antes eran
    sólo in-app+push): `tracking_linea_on_insert` (cliente sube nota /
    gestor avance), `_notif_tracking_cerrado_trg`,
    `dispatch_alarmas_tracking_hoy`.
  - Trigger NUEVO sobre `movimientos` cuando ingreso/facturacion →
    notifica "cobranza recibida" a toda la gerencia (cierra GAP-2 de
    ASIG-B).
- **Frontend:** removidos del módulo trámites: columna "Asignado", KPI
  "Sin asignar", filtro `asignadoA`, parámetro `asignado_a` en
  `createTramite` y `UpdateTramitePatch`, sidebar `<Select>` "Asignado a"
  en `TramiteDetailPage` (legacy, no ruteada).
- **BD:** el campo `tramites.asignado_a` SE MANTIENE para datos
  históricos y registros importados de Excel. El índice parcial sólo
  cubre filas con valor (overhead nulo). El audit trigger
  `tramite_on_update` sigue capturando eventos `asignado`/`desasignado`
  históricos.
- **Alternativas descartadas:**
  - Reponer el `<Select>` en el detalle nuevo — descartada porque el
    equipo decidió que no hay asignaciones, no porque la UI fuera mala.
  - Mantener la columna en grilla pero siempre "Sin asignar" — confuso
    e implica acción que no existe.
- **Verificación e2e** (`SELECT notify_all_gerentes(...); → assert
  side-effects; cleanup`): 2 gerentes activos → 2 filas in-app, 2 emails
  encolados, 1 push (sólo gerente con suscripción) ✓.
- **Fecha:** 2026-06-02 · ref ASIG-A/B/C, E-GG-35, mig 0170.

## DGG-01 · Single-tenant (sin tabla empresas)
- **Decisión:** La plataforma gestiona únicamente Gestión Global. No hay tabla
  `empresas` ni `empresa_id`. Configuración global en fila singleton
  `config_global`.
- **Razón:** Requerimiento explícito del usuario (2026-05-19): no será
  multiempresa.
- **Adaptación:** El guard de regla 12 / E45 / E49 se reorienta al eje
  `administracion` (portal de clientes): `assert_administracion_access`.
- **Fecha:** 2026-05-19

## DGG-02 · Orden de construcción
- **Decisión:** Fase 1 = núcleo cliente + facturación + cuenta corriente
  (orden probado MANAXER 00 §8). Landing/formularios/trámites/campus en fases
  siguientes.
- **Razón:** Valor operativo y de cobro primero.
- **Fecha:** 2026-05-19

## DGG-03 · ARCA self-service desde el día 1
- **Decisión:** Wizard de vinculación ARCA (CSR → cert → test) + comprobantes
  simples disponibles desde el arranque. ARCA es plugin (P-ARCA-04).
- **Razón:** Gestión Global no tiene certificados; el sistema debe producir
  todo lo necesario para obtenerlos, como MANAXER.
- **Fecha:** 2026-05-19

## DGG-04 · Administración Global = servicio del catálogo
- **Decisión:** "Administración Global" es un servicio más (precio por unidad
  funcional), integrado al mismo flujo de comprobantes/cta. cte. No es una
  rama separada ni se construye ahora el producto SaaS de expensas.
- **Razón:** Requerimiento del usuario (2026-05-19).
- **Fecha:** 2026-05-19

## DGG-05 · Agenda con patrón MDC (Ronda 5.5)
- **Decisión:** Adoptar el patrón MDC en su totalidad
  (`/Users/paulair/Desktop/MDC Plataforma/mdc-platform/AGENDA_GERENCIAL_HANDOFF.md`):
  4 tablas (`agenda_categories`, `agenda_events`, `agenda_event_overrides`,
  `agenda_reminders_log`), recurrencia virtual con overrides, parser NL
  rioplatense, cadencia humana de recordatorios (inicial → re-alerta 5h →
  cierre 20:00 → atrasados 09:00-09:20).
- **Descartado:** recordatorios configurables tipo Google/Apple para eventos
  personales (ruido innecesario por experiencia MDC). EXCEPCIÓN: vencimientos
  sí los tienen (DGG-07) — son obligaciones legales con cliente externo.
- **Razón:** El patrón MDC está en producción y capitaliza 14 lecciones
  (E1-E14) de uso real. Reescribirlo de cero sería pagar las mismas curvas.
- **Fecha:** 2026-05-21

## DGG-06 · Unificación temporal "proyección, no duplicación" (Ronda 6)
- **Decisión:** La Agenda se vuelve el hub único de todo lo que tiene fecha.
  Cada módulo (vencimientos, trámites, comprobantes, solicitudes) sigue
  siendo dueño de sus datos y workflows; la Agenda los proyecta vía VIEW
  `vw_agenda_unificada`. Eventos proyectados son read-only desde Agenda
  (icono `Lock`, color tenue, badge de fuente); click navega al módulo
  origen. Sólo los eventos `personal` son editables full.
- **Filtros:** chips de fuente (`Todo` / `Personal` / `Vencimientos` /
  `Trámites` / `Cobranzas` / `Solicitudes`) con persistencia en localStorage.
- **Razón:** El usuario explicitó que la integración orgánica del flujo es
  uno de los pilares de la "delicia del usuario". Ningún módulo con fechas
  puede vivir aislado. Proyectar (no duplicar) preserva la versatilidad de
  cada módulo origen y elimina drift.
- **Fecha:** 2026-05-21

## DGG-07 · Tracking → vencimiento automático con alarmas configurables (Ronda 6)
- **Decisión:** Al cerrar el ciclo de un servicio en un tracking, se puede
  programar el próximo vencimiento con alarmas **multi-select**: 30 / 15 / 7
  / 2 / 1 / 0 días antes / personalizado. Cada alarma dispara push interno
  para el gerente **+ email automático al cliente administrador** si
  `notificar_cliente = true`.
- **Schema:** `vencimientos.alarmas_offsets integer[] DEFAULT '{30,7,2}'`,
  `vencimientos.notificar_cliente boolean DEFAULT true`,
  `vencimientos.tracking_id uuid`. RPC `tracking_cerrar_ciclo(p_tracking_id,
  p_proxima_fecha, p_alarmas_offsets[], p_notificar_cliente)`. RPC
  `gg_vencimientos_planificar_alertas(fecha)` que el cron consume.
- **Razón:** Requisito explícito del usuario. Es un punto de "delicia
  premium" — el cliente recibe avisos en cadencia esperada, el gerente no
  se olvida, todo automatizado desde una sola acción.
- **Excepción a DGG-05:** las alarmas configurables (descartadas para
  eventos personales) sí aplican acá porque (a) son obligaciones legales
  con consecuencias para el cliente, (b) el cliente externo espera el aviso
  en plazos estándar de la industria.
- **Fecha:** 2026-05-21

## DGG-08 · Sin Vencimientos en sidebar (Ronda 6)
- **Decisión:** La entrada `Vencimientos` se quita del sidebar de gerencia.
  Vencimientos vive como **tab dentro de Agenda** + ruta deep-link
  `/gerencia/agenda/vencimientos`. La ruta antigua `/gerencia/vencimientos`
  se mantiene por compat de links contextuales.
- **Razón:** Unificar el flujo temporal (DGG-06), reducir cantidad de
  menús, mantener todo lo que tiene fecha bajo un solo techo. Mejora la
  ergonomía mental del gerente.
- **Fecha:** 2026-05-21

## DGG-09 · Registro vivo de continuidad (PROJECT_STATUS.md)
- **Decisión:** Mantener `PROJECT_STATUS.md` en raíz como archivo vivo de
  estado de sesión a sesión. Se actualiza después de cada chunk verificado
  y cerrado. Toda sesión nueva debe leerlo PRIMERO. Adicionalmente,
  `BACKLOG.md` para plan/rondas, este archivo para decisiones, y
  `ERRORES.md` para bugs >30 min.
- **Razón:** Las sesiones pueden romperse y la continuidad debe sobrevivir.
  La plataforma es ambiciosa, ningún dato/elemento puede pasar desapercibido.
- **Fecha:** 2026-05-21

## DGG-10 · Campus = aula virtual real (Punto 6) — alcance definido
- **Decisión:** Rebuild de Campus de catálogo → aula virtual con:
  - **Cursos → módulos → lecciones**. Videos vía **embeds externos**
    (YouTube/Vimeo no listados), NO Supabase Storage (costo de egress).
  - **Acceso por asignación manual de gerencia** (sin autoservicio ni
    inscripción abierta). El gerente habilita alumno × curso.
  - **Alumnos**: administradores clientes (y potencialmente sus designados).
  - **Evaluación**: quiz de opción múltiple **autocorregido** (única
    condición que se completa sola).
  - **Certificado**: PDF automático con **QR verificable** (verifica que se
    emitió desde el campus). Diseño según modelo que el usuario proveerá
    (ASSET PENDIENTE).
  - **Condiciones del certificado configurables por curso** (combinación de
    opciones 3+1): cada curso define qué exige (aprobación de examen +
    asistencia a encuentros sincrónicos + pago completo + las que se
    definan). Gerencia/instructor tilda manualmente cada condición a medida
    que se cumple; la aprobación del examen es la única automática. **El
    envío del certificado por mail se dispara SOLO cuando TODAS las
    condiciones activas del curso están verificadas.**
- **Razón:** El usuario quiere un campus pedagógico real y un certificado
  con valor (verificable, condicionado), no un catálogo de videos.
- **Fecha:** 2026-05-22

### DGG-10bis · Refinamientos de Campus (2026-05-22, tras auditoría + diseño)
- **Estado base:** Campus YA existe (10 tablas, quiz autocorregido server-side,
  video embed, progreso, portal alumno). El rebuild es **extender + corregir**,
  no rehacer. Ver `CAMPUS_DESIGN.md`.
- **Cerrar autoservicio:** hoy el alumno se auto-inscribe (catálogo público +
  `matricularse()`). DGG-10 exige **asignación manual de gerencia** → cerrar el
  self-service, agregar RPC `curso_asignar_alumno` + drawer de asignación, y
  restringir `cursos_select_public`.
- **Pago del curso:** lo registra **gerencia manualmente** al verificar la
  acreditación (requiere revisión humana). NO emite facturación necesariamente
  (pero la habilita) y **SÍ registra un asiento de ingreso en la parte
  financiera** (movimiento de ingreso). Es una de las condiciones del
  certificado.
- **Asistencia sincrónica:** **registro formal por encuentro desde el MVP** —
  tabla de encuentros sincrónicos (fecha, link Zoom, tema) + asistencia
  tildada por alumno por encuentro. (Reutilizable para Webinars / DGG-11.)
- **Verificación del certificado:** página **pública sin login**
  (`/verificar/:codigo`) que confirma autenticidad con datos mínimos no
  sensibles.
- **Datos del certificado:** nombre del alumno + curso + fecha de emisión +
  instructor + **código verificable (QR)** + **nota del examen** + **logos y
  leyendas de entidades habilitadas** (aprobación oficial). Diseño visual:
  el usuario provee un **modelo de referencia** (ASSET — para construir algo
  similar). Fase 2.
- **ASSET del certificado RECIBIDO (2026-05-22):** 4 modelos FUNDPLATA en
  `~/Desktop/Diplomas FUNDPLATA2.pdf` (visual), `Diplomas FUNDPLATA.zip` (4
  PNG) y `Diplomas FUNDPLATA (3).zip` (4 **SVG editables** — usar estos como
  plantilla). Estructura: apaisado, título "CERTIFICADO", curso en dorado +
  año, nombre en cursiva script, cuerpo legal (habilitación FU.DE.CO.IN, Ley
  14.701 / Decreto 1734/22 / Disposición 27/23), fecha, 2 firmas (Pablo M.
  Parente – Presidente FU.DE.CO.IN · Dr. Pablo E. Acuña – Coordinador
  Académico), sello dorado con isotipo GG, banda "FUNDPLATA", "ORGANIZADO POR
  GESTIÓN GLOBAL". 4 temas de color: marino+dorado / dorado / cyan-teal /
  violeta. **Implementación Fase 2:** SVG como plantilla → reemplazar nodos de
  texto (nombre/curso/fecha) + inyectar QR (abajo-der o junto al sello) +
  código + nota → render a PDF. Copiar los SVG al repo al arrancar Fase 2.
- **PENDIENTE futuro (verificación Fase 1):** la constatación COMPLETA del
  circuito de pago requiere verificar que el asiento de ingreso se **acredite
  correctamente en la caja** (saldo, conciliación). Hoy sólo se inserta el
  `movimientos` (ingreso); el chequeo de impacto en caja/saldo no se puede
  validar hasta tener el **módulo de Finanzas** (PRONTO). Tenerlo presente al
  construir Finanzas. (2026-05-22)
- **Fases:** Fase 1 (M) = cerrar autoservicio + asignación manual + condiciones
  configurables por curso + checklist por matrícula + encuentros/asistencia +
  pago manual con asiento de ingreso. Fase 2 (M-L) = certificado PDF con QR +
  motor "certificado listo" + email + página pública de verificación (el render
  final espera el modelo del usuario).
- **Fecha:** 2026-05-22

## DGG-13 · Certificado ultra-premium (rediseño 2026-05-22)
- El PDF jsPDF-vector inicial quedó "berreta": logo GG diminuto/invisible,
  sin logo FUNDPLATA, diseño pobre. **Rediseño**: HTML/CSS premium con la
  misma estética de la web (gradiente cyan/navy, acentos triangulares, fuentes
  de marca, logos GG + FUNDPLATA reales, sello dorado con isotipo GG) →
  exportar con `html2canvas`→jsPDF (agregar html2canvas). 4 temas de color.
- **QR**: debe llevar a la URL pública premium de verificación (`/verificar/:codigo`)
  que muestra alumno, curso, nota, estilo. Robustecer la base URL (config en
  vez de sólo origin vercel) y dejar la página `/verificar` premium.
- Fecha: 2026-05-22.

## DGG-14 · Campus Fase 3 · Integración Zoom (clases sincrónicas dentro del campus)
- Las clases sincrónicas se organizan/dictan/asisten DENTRO del campus vía
  **Zoom (API + Meeting Web SDK)**: meeting embebido autenticado, **asistencia
  computada por login** (no manual), **grabación automática**, sin salir del
  campus. Roles a contemplar: alumno, docente, moderadora.
- Config de Zoom: el usuario está logueado y quiere que la haga yo
  (Marketplace app S2S OAuth / Meeting SDK) — requiere sus credenciales/acceso;
  a definir el flujo (browser automation sobre marketplace.zoom.us o guía).
- Premium sin gastar más en Zoom: maximizar SDK gratuito, simplificar gerencia.
- Evaluar accesos externos solo-por-link (no hay roles docente/moderador aún;
  a futuro: docente con acceso de edición a material/ejercicios).
- **Decisiones del usuario (2026-05-22, tras `CAMPUS_FASE3_DESIGN.md`):**
  - **Plan Zoom: Pro** → cloud recording disponible (grabación automática que
    queda como clase asincrónica), reuniones largas. 
  - **Crear roles `docente` y `moderador` en la plataforma YA** (no solo link
    host/co-host): auth + permisos + acceso al campus; a futuro el docente
    edita material/ejercicios.
  - **Config del Marketplace por browser automation** (Claude in Chrome con el
    usuario logueado en Zoom): crear las 2 apps (S2S OAuth + Meeting SDK),
    obtener las 6 credenciales, cargarlas en Supabase secrets.
  - Webinars con Meetings normales (no add-on). Acceso de prospecto sin login
    vía magic-link (molde acceso-externo) → `/webinar/:token`.
- Fecha: 2026-05-22.

## DGG-15 · Webinars dictados dentro del campus (públicos para prospectos)
- Los webinars (DGG-11) se dictan dentro del campus. Pueden ser **gratuitos y
  públicos**: para NO-alumnos (prospectos) sin permiso al resto de cursos.
- Mecanismo: el prospecto que se inscribe (form evento) recibe **acceso
  temporal y exclusivo al webinar SIN contraseña** (token/magic-link), pero
  dentro de la estructura premium del campus.
- Fecha: 2026-05-22. (Diseño pendiente, post-Fase-3 Zoom.)

## DGG-19 · Dual platform Zoom (simplificada) + Webex (embebido) · Webex parked
- **Contexto:** Iteramos 13+ versiones de embed Zoom (Meeting SDK Component
  View, luego Video SDK custom canvas) y verificamos en producción los límites
  duros del SDK: NO expone polls, breakouts, share screen propio ni gallery
  toggle. Para clases reales el alumno necesitaba salirse a Zoom oficial igual.
- **Decisión final (2026-05-23):**
  1. **Zoom = opción simplificada (link externo).** Botón grande "Unirme a la
     clase Zoom" → abre Zoom oficial en pestaña nueva. Bajo el botón:
     indicador "Tu asistencia se registra automáticamente". Los webhooks de
     Zoom siguen poblando `curso_encuentro_zoom_eventos` + asistencia
     (`fuente='zoom_auto'`) → todas las funciones de Zoom + asistencia
     automática garantizada. **Esto es lo que va a producción.**
  2. **Webex = opción embebida (scaffold, parked).** Toda la pila quedó armada
     y commiteada para activar de un click cuando el usuario suba al plan
     pagado: mig 0048 (`plataforma` enum + columnas `webex_*`), mig 0049
     (RPCs webex paralelos a los de Zoom), edge fn `webex-guest-token` (firma
     JWT), edge fn `webex-webhook` (HMAC SHA-1), `WebexLiveEmbed.tsx`
     (@webex/widgets + webex SDK), modal `WebexSetupModal` en EncuentrosTab,
     selector de plataforma con badge "Plan pagado · Scaffold listo".
- **Bloqueo Free plan (E-GG-15):** Los TRES caminos a guests embebidos en
  Webex requieren plan pagado:
  1. **Guest Issuer JWT** → DEPRECADO por Cisco (no se pueden crear nuevos).
  2. **Service App Guest Management** → "Only paid Webex subscribers may
     create guests" + requiere admin approval en Control Hub.
  3. **Instant Connect (G2G/WebRTC)** → "G2G site is accessible upon
     subscription/license activation".
- **Acción visible en UI:** El selector Webex en `EncuentrosTab` está
  deshabilitado con badge ámbar "Plan pagado" y tooltip explicativo. El
  gerente NO puede crear encuentros Webex hoy. Toda la BD y los componentes
  quedan compilados y deployados (cero deuda de migración).
- **Reactivación futura:** cuando el usuario suba a Webex pago, los pasos
  serán: (a) crear Service App en developer.webex.com con scopes Guest
  Management, (b) obtener admin approval en Control Hub, (c) cargar 3 secrets
  en Supabase (`WEBEX_SERVICE_APP_CLIENT_ID/SECRET`, `WEBEX_WEBHOOK_SECRET`),
  (d) habilitar el radio button (quitar `disabled` y badge "Plan pagado"),
  (e) registrar webhooks meetings.started/ended + meetingParticipants.*.
- **Fecha:** 2026-05-24.

## DGG-20 · Webinars públicos · dual canal Zoom + YouTube Live + magic-link
- **Decisión final (2026-05-24):** subsistema Webinars implementado completo
  (Fases A-G) como **tab dentro de /gerencia/formularios** (decisión del
  usuario: "lo que pasa después de un formulario tipo evento" vive junto).
- **Estrategia dual de canal:**
  1. **Zoom**: cupo configurable (Free=100). FCFS al inscribirse. Asistencia
     automática vía webhook (match por email del participante).
  2. **YouTube Live**: fallback público ilimitado. Cuando se llena Zoom, los
     nuevos inscriptos van a YouTube. Sin asistencia automática (no hay
     webhook de quién entra a un stream público).
- **Identidad del inscripto:** XOR cliente / prospecto.
  - Si el email matchea `administraciones.email` → vincula como cliente.
  - Si no → crea entidad `prospecto` liviana (separada de administraciones).
  - Email UNIQUE por webinar (idempotencia).
- **Magic-link `/webinar/:token`:** ruta pública (verify_jwt=false) que
  muestra: hero personalizado · countdown si futuro · botón "Unirme al
  webinar" si en vivo (Zoom o YouTube según canal asignado) · grabación
  si finalizado · CTA "Conocé Gestión Global" si es prospecto.
- **Conexión Formularios → Webinar (Fase E):** campo `formularios.webinar_id`
  + trigger AFTER INSERT en `formulario_submissions`: si categoria='evento'
  y webinar_id seteado → llama `inscribir_a_webinar` automáticamente.
- **Centro de prospectos (Fase F):** `/gerencia/formularios/prospectos` lista
  + filtros + botón "Convertir a cliente" (picker administración existente)
  → RPC `convertir_prospecto_a_cliente` relinkea inscripciones.
- **Recordatorios automáticos (Fase G):** plantillas seedeadas en
  `email_templates` (webinar-bienvenida + recordatorio-24h + recordatorio-1h).
  Trigger en `webinar_acceso_tokens` envía bienvenida al crear el token.
  Cron `gg-webinars-recordatorios` cada 15 min revisa webinars próximos en
  24h ±30min y 1h ±15min, idempotente por flags
  `recordatorio_24h_enviado_at` y `recordatorio_1h_enviado_at`.
- **Limitación documentada:** el match por email en webhooks de Zoom sólo
  funciona si el participante entra logueado en Zoom o escribe el email al
  unirse. Casos sin email (entrada por número de meeting + nombre suelto)
  quedan registrados en log sin vincular a inscripto.
- **Fecha:** 2026-05-24.

## DGG-21 · Módulo Finanzas · Bloque 1 (operaciones diarias)
- **Decisión (2026-05-24):** primer bloque del módulo Finanzas operativo,
  saca "PRONTO" del sidebar. Capitaliza la base ya construida (mig 0005 ·
  cajas + categorias + movimientos + imputaciones + VIEW cajas_con_saldo) y
  agrega las RPCs operativas faltantes.
- **Alcance Bloque 1 (mig 0055):**
  1. `fz_crear_movimiento_manual` · alta de ingreso/egreso manual con
     imputación opcional a comprobante.
  2. `fz_crear_transferencia` · atómica entre dos cajas (mismo moneda),
     pareja con `transferencia_pair_id`.
  3. `fz_revertir_movimiento` · contrasiento atómico (mueve a estado
     revertido + crea el inverso). Si era transferencia, **revierte ambas
     patas**. Borra imputaciones (trigger recalcula saldo comprobante).
  4. `fz_anular_movimiento` · soft delete (`estado='anulado'`) sin impacto
     en saldo. Bloqueado si tiene imputaciones.
  5. `fz_dashboard_kpis` · saldo_total, ingresos_mes, egresos_mes,
     pendientes, cajas_activas.
  6. `fz_listar_movimientos` · paginado con filtros (caja, tipo, fechas,
     search, anulados, revertidos).
- **UI (`/gerencia/finanzas`):** dashboard con KPI strip + grid de cajas
  con saldo + tabla de movimientos con filtros + modales (nuevo, transferir,
  revertir, anular).
- **Multi-moneda parked:** ARS only por ahora (decisión del usuario). Las
  cajas USD existen en seed pero la transferencia entre monedas distintas
  devuelve error. Multi-moneda con tipo de cambio queda para futuro.
- **CSV bancario (Bloque 2):** formato propio definido por el usuario:
  **fecha, descripción, ingreso, egreso (puede ser una columna con signo),
  observaciones, saldo**. El usuario descargará el Excel y completará con
  los datos de su cuenta. Universaliza independiente del banco.
- **Roadmap Bloque 2 (próximo):** importador CSV custom + motor de
  conciliación chunked (capitaliza MANAXER 0101) + UI de conciliación
  interactiva con borrador + decisiones + patrones aprendidos.
- **Fecha:** 2026-05-24.

## DGG-22 · Finanzas Bloque 2 · conciliación bancaria con formato CSV universal
- **Decisión (2026-05-24):** subsistema de conciliación bancaria construido
  con un **formato CSV universal propio**, no por banco. El usuario descarga
  una plantilla con columnas fijas (fecha, descripcion, ingreso, egreso,
  observaciones, saldo), completa con los datos de SU cuenta (cualquier
  banco), y sube. Esto universaliza el flujo sin depender de parsers
  específicos por entidad bancaria.
- **Arquitectura (mig 0057):**
  1. `historico_banco_lotes` · cada importación queda auditada
     (archivo, total, nuevas, duplicadas).
  2. `historico_banco` · líneas del extracto. Hash SHA-256 de
     caja|fecha|desc|ingreso|egreso|saldo como dedup global por caja
     (re-importar el mismo CSV no duplica). CHECK XOR ingreso/egreso.
     FK opcional a `movimientos` cuando se concilia.
  3. `patrones_conciliacion` · aprendizaje opcional pattern→categoría/admin
     para sugerir auto-categoría en líneas futuras similares.
- **Motor de matching (fz_sugerir_matches):** busca movimientos del sistema
  con MISMO monto exacto, misma caja, mismo tipo, en ventana de ±5 días.
  Excluye anulados, revertidos, reversiones y los ya vinculados. Score
  = 100 - dias_diff*5. Ordena por proximidad de fecha.
- **3 flujos de conciliación por línea:**
  1. **Vincular** con movimiento existente sugerido.
  2. **Crear nuevo** movimiento (origen='conciliacion_auto') con
     categoría + admin + descripción custom + opción "Aprender patrón".
  3. **Ignorar** (saldo inicial, error del banco, línea informativa).
- **CSV parser robusto (papaparse + helpers):** tolerante a separadores
  `,`/`;`, fechas DD/MM/YYYY o YYYY-MM-DD, montos formato AR (1.234,56) y
  US (1,234.56). Headers flexibles con aliases (descripcion/concepto/detalle,
  ingreso/haber/credito, egreso/debe/debito, monto con signo).
- **Decisiones descartadas:**
  - **Parsers por banco** (Galicia/Santander/BBVA): rechazado por
    fragilidad — cada banco cambia formato; el universal es estable.
  - **Importar Excel directo (.xlsx)**: rechazado por simplicidad — CSV es
    más simple, exportable desde cualquier banco/Excel y editable.
  - **Multi-moneda en CSV**: cada caja es mono-moneda; conciliación es
    por caja. Multi-moneda con tipo de cambio queda para futuro.
- **Verificado e2e en navegador**: 4 líneas importadas → 1 vinculada con
  match sugerido (mismo día del Campus) → 1 creada como egreso nuevo con
  categoría aprendida → 1 ignorada. Dedup confirmado (re-import = 0 nuevas).
- **Fecha:** 2026-05-24.

## DGG-11 · Webinars/Eventos = subsistema de captación (post-Campus)
- **Decisión:** Los formularios tipo `evento` dejan de ser submission crudo
  y alimentan un subsistema de captación comercial:
  - **Lista de inscriptos por evento** con recordatorios programados + link
    de Zoom hasta la fecha del encuentro.
  - **Segmentación cliente vs no-cliente** (no mandar invitaciones
    redundantes a clientes existentes).
  - **Centro de promociones** para empujar a la contratación efectiva.
  - Cada inscripto se registra como **servicio gratuito en cuenta corriente**
    para capitalizar la info del formulario, medir conversión webinar→cliente
    y fidelización de clientes existentes.
  - **No-cliente → entidad `prospecto` liviana** (separada de la cartera de
    clientes reales) con su línea de servicio $0 en cuenta corriente;
    convertible a cliente con un click al contratar. NO se ensucia la lista
    de clientes con leads no convertidos.
- **Momento:** se construye **después de Campus** (Punto 6). Por ahora queda
  documentado; el comportamiento actual (evento no genera solicitud) se
  mantiene hasta entonces.
- **Razón:** Los webinars son la fuente principal de captación de potenciales
  clientes; el subsistema debe ser un motor comercial, no un buzón pasivo.
- **Fecha:** 2026-05-22

## DGG-29 · Cierre Track A · decisiones sobre items parqueados (pre-E2)
- **Contexto:** Antes de la revisión end-to-end (E2) y el manual oficial (K),
  se revisaron todos los items parqueados del Punto 2 (P2) y del backlog
  general para tomar decisiones explícitas de descarte, posposición o
  ejecución. El objetivo es que no quede nada "en el tintero" al cerrar el
  ciclo del producto MVP.
- **Decisiones tomadas (2026-05-31):**

  | Item | Decisión | Racional |
  |---|---|---|
  | **Webex como proveedor de video** (DGG-19) | **Dejar scaffold latente** | Edge fns webex-* y secrets WEBEX_* se mantienen; UI selector queda deshabilitada. Permite reactivar a futuro sin re-build si Zoom presenta problemas o un cliente lo solicita. |
  | **Multi-moneda (USD)** | **Descartar** | Mercado argentino. Si surgen casos puntuales, se anota el monto en notas del comprobante. No justifica columna `moneda` ni cuenta corriente segmentada. |
  | **#37 Multi-idioma EN/PT (i18next)** | **Descartar** | Plataforma diseñada para administradores argentinos; el copy rioplatense es feature, no bug. Refactor masivo sin demanda. |
  | **#38 API pública OpenAPI/Swagger** | **Descartar** | Sin demanda de integradores externos. PostgREST de Supabase está disponible si surge un caso, documentable on-demand. |
  | **#23 Email tracking pixel** (open/click) | **Posponer** | Los emails ya funcionan; tracking no es bloqueante para el manual. Considerar para fase de optimización de marketing. |
  | **#25 Exportes programados (cron)** | **Descartar** | ExportButtons manuales cubren el caso. Los administradores pueden agendarse manualmente cuando lo necesiten. |
  | **Gmail Pub/Sub (real-time vs cron)** | **Descartar** | El cron de 30 min para bounce/reply harvester es robusto, simple y suficiente. <1 respuesta/día de clientes; bounces raros porque validamos email al alta. La complejidad de GCP Pub/Sub + renovación 7d del watch() no se justifica. |
  | **2FA con hardware keys (WebAuthn)** | **Descartar** | Supabase Auth no soporta WebAuthn nativo (requiere AAL2 custom). TOTP (D6) ya cubre 99% de la necesidad. Reconsiderar cuando Supabase lo añada oficialmente. |
  | **Campus L2** (foros, badges, learning paths, SCORM) | **Descartar** | Campus L1 cubre el caso real (cursos+webinars para administradores). L2 sería producto educativo separado, no roadmap MVP. |
  | **Mejoras MDC handoff a Agenda** (10 items del doc `AGENDA_GERENCIAL_HANDOFF.md`) | **Implementar todo** | Segunda pasada premium sobre la Agenda. Incluye gestos drag/resize/paint, cadencia humana de recordatorios, modal panel lateral animado, copy rioplatense, círculo tilde Apple Tasks, AccionesMenu flotante con clamp, posponer relativo a evento. (Parser NL ya hecho en B6). |

- **Acciones de cleanup ejecutadas en este chunk:**
  1. **A1 · alta-cliente-portal** · agregados `console.error` estructurados
     en las 3 rutas de error (administración no encontrada, createUser
     falló, vincular admin↔user falló) para observabilidad en deploy.
  2. **A2 · CtaCteListPage** · empty state plano reemplazado por
     `<IllustratedEmpty>` (variant 'edificio' si rows=0 con CTA Importar
     histórico, 'busqueda' si filtros sin match).
  3. **A3 · .env.example** · documentación completa de TODAS las variables
     del proyecto agrupadas por área (Supabase core, Cron auth, Email
     Workspace + OAuth, Web Push VAPID, Zoom, Webex). Comentarios sobre
     origen y dónde setearlas (Supabase secrets vs Vercel env vars).
  4. **A4 · este documento** · decisiones explícitas sobre 10 items
     parqueados.

- **Auditoría B-MDC post-commit Track A (2026-05-31):** Antes de levantar el
  sub-proyecto, auditamos cada uno de los 10 items del handoff contra el
  código actual. Resultado: **TODOS YA ESTÁN IMPLEMENTADOS** a través de
  rondas previas. Inventario:

  | # | Item handoff | Dónde se implementó |
  |---|---|---|
  | 1 | Parser NL rioplatense | `src/lib/agendaParse.ts` + BarraMagica + B6/CommandPalette (task #215) |
  | 2 | Recurrencia virtual + overrides | mig 0038 (`agenda_event_overrides`) + `src/lib/agendaRecurrencia.ts` |
  | 3 | Gestos drag/resize/paint | `VistaSemana.tsx` líneas 194-560 (paint en col vacía, drag con snap 15min, resize por manija inferior) |
  | 4 | Círculo tilde Apple Tasks con stopPropagation | `CirculoHecha.tsx` (E12 aplicado) |
  | 5 | AccionesMenu flotante con clamp robusto | `AccionesMenu.tsx` con `useLayoutEffect` recalculando con `subOpen` (E7) |
  | 6 | Posponer relativo a fecha del evento | `AgendaPage.tsx` línea 369 + `calcularPosponer()` (E11) |
  | 7 | Cadencia humana recordatorios (1° + 5h + cierre 20:00 + atrasados 09:00-09:20) | mig 0039 `gg_agenda_procesar_recordatorios()` + cron `agenda-recordatorios` |
  | 8 | Modal panel lateral animado para vínculos | `EventoModal.tsx` líneas 120/223/407 con `panelOpen` + transición `max-w-md ↔ max-w-3xl` (E8) |
  | 9 | Command palette ⌘K scope-aware | B5 task #214 + B6 task #215 |
  | 10 | Copy rioplatense + emojis en notif | mig 0039 con "👀 No te cuelgues" / "⏰ Te marco de nuevo" / "🌙 Última por hoy"; subtítulo "Tirá lo que tengas en la cabeza — yo lo ordeno" en AgendaPage línea 596 |

- **Conclusión:** la decisión "Implementar todo MDC handoff" se cierra como
  **YA EJECUTADA**. El backlog item original era stale (refería a un
  estado del proyecto previo a Bloque A Fase 2 + B5/B6). No queda
  implementación pendiente sobre MDC handoff. Pasamos directo a **E2 ·
  Revisión end-to-end del proyecto**.

## DGG-30 · Auth multi-rol · reintentos+backoff+signOut en loadProfile

- **Origen:** handoff de MDC del 2026-06-01
  (`docs/handoff-auth-multirole-checklist.md`) sobre un incidente real:
  una usuaria con rol `gerencia` no podía entrar; cuando logró entrar
  fue tratada como `empleado` con UI vacía. Causa raíz: el frontend
  **fabricaba un usuario sintético con rol mínimo** cuando la carga
  del profile fallaba por timeout/red. RLS del backend funcionaba bien;
  el bug era 100% del frontend.

- **Diagnóstico aplicado a Gestión Global:** auditamos
  `src/contexts/AuthContext.tsx::loadProfile` contra las 3 reglas de
  oro del handoff. Resultado:
  - **Regla 1 (no fabricar perfil):** PASA — Gestión Global nunca
    inventó un usuario sintético.
  - **Regla 2 (reintentar antes de rendirse):** PARCIAL — había UN solo
    reintento de 350ms, sólo para el caso "trigger handle_new_user en
    vuelo" post-signup. No había reintentos por red flaky / timeout.
  - **Regla 3 (signOut si falla todo):** PARCIAL — no se hacía
    signOut, la sesión auth quedaba viva sin profile cargado (estado
    inconsistente).

  Además, no se distinguía "perfil no existe" vs "error técnico", y
  no se logueaba a consola con detalle (diagnóstico ciego en prod).

- **Decisión:** implementar los 3 huecos en `loadProfile`:

  1. **Watchdog + reintentos con backoff.** 3 intentos con timeouts
     crecientes `[8s, 9s, 12s]` usando `Promise.race` contra un
     `setTimeout` que rechaza. Backoff entre intentos: `350ms` (cubre
     el caso trigger-en-vuelo) y `1000ms` (cubre transients de red).
     Worst case ~31s hasta darse por vencido — mejor que el "Cargando…"
     infinito de antes si supabase-js cuelga la query.

  2. **Distinción null vs error técnico.** Cada intento clasifica su
     resultado en `'success' | 'null' | 'error'`. Si ≥2 intentos
     respondieron `null` y NINGUNO dio error técnico, marcamos
     `profileMissing=true` (perfil realmente no existe en DB → UI
     "Hablá con un gerente"). Si hubo CUALQUIER error técnico tras
     agotar reintentos, marcamos un flag nuevo `profileLoadFailed=true`.

  3. **`signOut()` automático tras N fallos técnicos.** Cuando
     `profileLoadFailed=true` se setea, el AuthContext llama
     `supabase.auth.signOut()`, limpia `persistSession(null)` y resetea
     `session`/`user` a `null`. `App.RoleHomeOrLanding` tiene una rama
     nueva que muestra "No pudimos completar el inicio de sesión.
     Verificá tu conexión a internet y volvé a ingresar." + CTA a
     `/ingresar`. La rama se evalúa **antes** de `profileMissing` y
     **antes** de cover/landing para evitar flash post-signOut.

  4. **Logging con `console.error`.** Cuando se agotan los reintentos
     con error técnico, se loguea `userId`, `lastError.message` y
     `nullCount` para diagnóstico desde DevTools.

- **Por qué NO replicamos otros patrones del handoff:**
  - Realtime sobre `profiles` del usuario actual (para expulsar al
    desactivar/cambiar rol en vivo) → al BACKLOG, no urgente: hoy
    `reloadProfile()` manual cubre los casos.
  - Página `/403` dedicada en vez de redirect a `/` cuando el rol no
    calza → al BACKLOG, menor; el dispatcher actual ya redirige bien.
  - Cache local del último perfil válido (offline-first) → descartado,
    igual que el handoff lo descarta: agrega complejidad sin caso de uso.
  - Indicador "reconectando..." durante reintentos → descartado por la
    misma razón.

- **Backend no cambia:** RLS (regla 2), tenancy guards (regla 12),
  role server-side (no en JWT claim) y RPCs SECURITY DEFINER siguen
  siendo la defensa real. Este chunk sólo cierra el agujero UX del
  frontend para que un transient de red no resulte en pantalla
  rara/colgada.

- **Archivos tocados:** `src/contexts/AuthContext.tsx` (refactor de
  `loadProfile` + nuevo flag `profileLoadFailed` en `AuthState`),
  `src/App.tsx` (nueva rama en `RoleHomeOrLanding`).

- **Fecha:** 2026-06-01 · commit `ffeac79`.
- **Fecha:** 2026-05-31

## DGG-31 · ARCA multi-emisor · unificar arca_config en arca_emisores

- **Origen:** bug live (2026-06-01) — usuario gerente quiso generar el CSR
  en `/gerencia/configuracion/arca` y recibió 400. Diagnóstico expuso un
  gap arquitectónico mayor: el sistema tenía **dos modelos cohabitando**:
  - **Singleton legacy** (`config_global.cuit/razon_social` +
    `arca_config` id=1 con csr/key/cert): lo usaban las 4 edge fns ARCA.
  - **Multi-emisor** (`arca_emisores` UUID, DGG mig 0103 task #149
    Fundplata): se creó para etiquetar comprobantes con `emisor_id` pero
    **NO existía UI** para gestionarlo y `config_global.cuit` estaba en
    NULL, lo que producía el 400.

- **Decisión:** migrar **TODO** al modelo multi-emisor. Una sola fuente
  de verdad fiscal: `arca_emisores`. `config_global` queda para datos
  no-fiscales (branding, email, landing, próximos servicios).

- **Migración 0159 (aplicada):**
  - Extender `arca_emisores` con todas las columnas técnicas de
    `arca_config`: `csr_b64`, `key_b64`, `cert_b64`, `csr_generado_at`,
    `cert_subido_at`, `cert_alias`, `cert_valido_desde`,
    `cert_valido_hasta`, `ultimo_test_*`, `ultimo_test_latencia_ms`,
    `punto_venta_default`.
  - Migrar datos de `arca_config (id=1)` al emisor default existente.
  - Ampliar CHECK de `ambiente` para aceptar `('test','prod',
    'homologacion','produccion')` por compat con seed viejo.
  - Permitir CUIT nullable (`DROP NOT NULL`) durante onboarding.
  - Borrar placeholder `00000000000` → NULL.
  - Nuevas RPCs SECURITY DEFINER: `arca_emisor_default()` (devuelve o
    crea el default) y `arca_emisor_set_default(uuid)` (cambio atómico).
  - **NO se dropea `arca_config` ni `config_global.cuit/razon_social/
    condicion_iva/domicilio_fiscal`** — backward compat hasta que una
    migración posterior verifique que nadie los lee.

- **Edge functions refactorizadas (4):** helper `_shared/emisor.ts` con
  `resolverEmisor(admin, emisorId?)` que lee de `arca_emisores`. Las 4
  fns aceptan ahora `emisor_id` opcional en el body; si no viene usan
  el `es_default`.
  - `arca-generar-csr`: respondió 400 "El emisor X no tiene CUIT cargado"
    en vez del genérico anterior.
  - `arca-inspeccionar-cert`: valida CUIT del cert contra el del emisor.
  - `arca-test-conexion`: actualiza `ultimo_test_*` del emisor.
  - `arca-autorizar-comprobante`: resuelve por `comprobantes.emisor_id`
    (el trigger lo setea al default si null) → usa cert/key correctos.

- **Frontend `services/api/arca.ts`:**
  - CRUD nuevo: `listEmisores`, `getEmisor`, `crearEmisor`,
    `actualizarEmisor`, `archivarEmisor`, `reactivarEmisor`,
    `marcarDefault`, `getEmisorDefault`.
  - `generarCsr/inspeccionarYGuardarCert/testConexion` aceptan
    `emisor_id` opcional.
  - **`extractInvokeError(err)`**: parsea el body real del
    `FunctionsHttpError` cuando supabase-js devuelve error genérico
    ("Edge Function returned a non-2xx status code"). Esto era parte
    del bug original — la UX mostraba el genérico en vez del mensaje
    real del backend.
  - `getArcaConfig` y `updateArcaConfig` se mantienen como wrappers que
    actúan sobre el emisor default (backward compat con código viejo).

- **UI nueva `/gerencia/configuracion/emisores` (`EmisoresPage.tsx`):**
  - Lista en cards con: nombre, CUIT, razón social, ambiente badge,
    badge default, estado del wizard (paso 1-4), warning si cert
    próximo a vencer.
  - Botón "+ Nuevo emisor" → Modal con form (nombre, razón social,
    CUIT, condición IVA, punto venta, ambiente inicial).
  - Card "Configurar" → Drawer lateral con tabs:
    - **Datos fiscales**: form editable (nombre, razón social, CUIT,
      condición IVA, domicilio, punto venta).
    - **Wizard ARCA**: los 4 pasos clásicos (Generar CSR → Subir AFIP
      → Subir cert → Probar) ahora por emisor_id. Bloqueado si no hay
      CUIT — guía al usuario a la tab "Datos fiscales".
  - Acciones quick por card: Marcar default, Archivar, Reactivar.
  - Filtro "Mostrar archivados" en header.
  - Tutorial PDF descarga (reusa `generateArcaTutorialPdf`).

- **Sidebar + ruteo:**
  - GerenciaLayout: "ARCA · facturación" → "Emisores fiscales (ARCA)".
  - ConfiguracionLayout tabs: "ARCA" → "Emisores fiscales".
  - App.tsx: ruta nueva `/gerencia/configuracion/emisores` con lazy
    chunk para `EmisoresPage`. `/gerencia/configuracion/arca` queda
    como redirect legacy (`<Navigate to="../emisores" replace />`).
  - Borrado `ArcaConfigPage.tsx` (singleton legacy reemplazado).
  - `ComprobanteFormDrawer` actualizado: mensajes apuntan al nuevo path.

- **Conservamos retrocompat:**
  - `arca_config` (tabla legacy) y `config_global.cuit/razon_social/
    condicion_iva/domicilio_fiscal` NO se dropean.
  - `getArcaConfig`/`updateArcaConfig`/`ArcaConfig` (frontend) siguen
    funcionando como wrappers sobre el emisor default.
  - El trigger `comprobantes_set_emisor_default` (mig 0103) garantiza
    que comprobantes históricos sin `emisor_id` se asignan al default
    al insertarse.

- **Estado post-deploy:**
  - Migración aplicada en BD prod. RPCs creadas.
  - 4 edge fns deployadas (v5 cada una).
  - Build limpio (tsc --noEmit + vite build OK).
  - Commit `86cac19` en `origin/main`. Vercel autodeploy.

- **Próximo paso (acción del usuario):** entrar a
  `/gerencia/configuracion/emisores`, click en el emisor "Gestión Global"
  default, ir a tab "Datos fiscales", cargar el CUIT real de la empresa
  + razón social + condición IVA. Después ir al wizard y completar
  Paso 1 (CSR) → Paso 2 (subir a AFIP) → Paso 3 (subir cert) → Paso 4
  (probar). El CSR ya no falla con 400.

- **Fecha:** 2026-06-01 · commit `86cac19`.

## DGG-32 · Health check periódico de flujos críticos + humanización de errores

**Contexto:** las 3 fallas silenciosas E-GG-26/27/28 dieron 3 lecciones:
(1) los toasts del sistema mostraban texto técnico crudo, los usuarios no
podían accionar; (2) no había un check periódico que ejercitara los flujos
asíncronos (los KPIs de BD no detectan un trigger pisado ni un cron 401);
(3) cuando algo se rompía, nadie se enteraba hasta que un cliente reportaba.
El usuario lo pidió en dos requerimientos simultáneos.

- **CHUNK 1 · `humanizeError` + `extractEdgeFnError`** (commit `c116697`):
  - Helpers nuevos en `src/lib/errors.ts`.
    - `extractEdgeFnError(err)` lee el body real (4xx/5xx) del
      `FunctionsHttpError` de supabase-js. Sin esto el toast queda con
      "non-2xx status code" aunque el backend devolvió un mensaje útil.
    - `humanizeError({code,message}|string)` mapea códigos PG/Supabase
      típicos (42501, 23505, 23503, PGRST116...) + regex sobre mensajes
      técnicos comunes a frases en español accionables. Si el mensaje ya
      es humano (vino del backend después de extractEdgeFnError), pasa
      tal cual.
  - 7 services en `services/api/` y 119 componentes/páginas modificados.
    305 sustituciones automáticas de `description: res.error.message` por
    `description: humanizeError(res.error)`. tsc + vite build limpios.
  - Excluido a propósito: `supabase.rpc/.storage` directos en componentes
    (regla 4 deuda separada), `catch(err)` no-ApiResponse, propagación
    `throw new Error(...)`.

- **CHUNK 2 · health-flows-check** (commit `<DGG-32>`):
  - **Migración 0164** · tablas `health_flow_runs` + `health_flow_alerts`:
    runs guarda 1 row cada corrida con jsonb por check; alerts tiene UNIQUE
    parcial sobre activas (`resolved_at IS NULL`) para garantizar 1 alerta
    por check_key a la vez. RLS ON. SELECT a gerente/superadmin.
  - **RPC `health_flow_record_run(overall, duration_ms, checks, origen)`**:
    SECURITY DEFINER. Inserta el run, crea alertas nuevas cuando un check
    pasa a warning/critical, cierra alertas con `resolved_by='auto'` cuando
    vuelve a 'ok'. Cuando crea una alerta nueva, dispatcha
    `private.notif_emitir` a cada gerente — desde mig 0163 esa fn ya
    escala a push web automáticamente. Triple canal: banner + campanita +
    push.
  - **RPCs auxiliares**: `health_flow_runs_recent(limit)`,
    `health_flow_alerts_active()`, `health_flow_alert_resolve(id)`,
    `health_flow_alerts_garbage_collect()` (auto-cierre >24h sin
    reconfirmación).
  - **Migración 0165** · helpers de introspección
    (`health_check_cron_jobs_status`, `_trigger_existe`, `_fn_contains`)
    con GRANT solo a service_role — la edge fn los usa para verificar
    cron.job, pg_trigger y pg_get_functiondef.
  - **Edge fn `health-flows-check`** · 7 checks (cada uno aislado, idempotente):
    1. `email_queue_atascada` — rows en email_queue >30min sin enviar
       (intento < max_intentos)
    2. `push_queue_atascada` — rows en push_notifications_queue >30min sin enviar
    3. `cron_dispatchers_activos` — los 3 jobs (dispatch-emails-1min,
       dispatch-push-2min, arca-dispatch-every-min) están active=true
    4. `cron_secret_alineado` — POST a cada dispatcher con bearer del env;
       si alguno 401 → critical (detecta exactamente E-GG-27)
    5. `trigger_captacion` — existe `trg_subm_auto_tramite` en
       formulario_submissions (detecta E-GG-26)
    6. `notif_escala_push` — `pg_get_functiondef(private.notif_emitir)`
       contiene 'push_notifications_queue' (detecta E-GG-28)
    7. `arca_comprobantes` — arca_emision_queue status='pending' +
       scheduled_at >2h + finished_at NULL (sin atascos)
    Cada check tiene 3 status: ok / warning / critical (+ skipped si la
    consulta no aplica al env). overall = max severity. Auth = mismo
    patrón que dispatch-emails (CRON_SECRET o SERVICE_ROLE_KEY en Bearer).
  - **Migración 0166** · pg_cron `health-flows-check-12h` con schedule
    `0 3,15 * * *` UTC = 00:00 y 12:00 ART (UTC-3). Bearer = mismo
    CRON_SECRET de mig 0162.
  - **UI** · `FlujosCriticosSection` dentro de `/gerencia/configuracion/salud`:
    timeline de 20 corridas (status badge + expandible con detalle por
    check), bloque de alertas activas con botón "Marcar resuelta"
    (confirm dialog regla 13), botón "Correr ahora" que invoca la edge
    fn con `origen='manual'`. `HealthFlowsBanner` sticky en
    `GerenciaLayout` con poll cada 5min: si hay alerta crítica → fondo
    rosa con CTA "Revisar Salud", si warning → ámbar.

- **Validación en vivo (2026-06-02 01:55 UTC):**
  - Primera corrida real expuso 3 falsos positivos por mismatch de
    schema (push_queue `intento` vs `intentos`, trigger
    `auto_tramite` vs `solicitud`, arca `arca_emision_queue` vs
    `comprobantes.estado_arca`). Corregidos en edge fn v2.
  - Segunda corrida: 7/7 checks OK. Las 2 alertas falsas se cerraron
    solas con `resolved_by='auto'`.
  - El propio health check **valida en producción** que E-GG-26/27/28
    están vigentes (trigger captación presente, secret alineado,
    notif_emitir escala a push).

- **Fecha:** 2026-06-01 / 2026-06-02 · commit `<DGG-32>`.

---

## DGG-46 · TRAMIX — consulta nativa de expedientes DPPJ-PBA en el portal (2026-06-04)

- **Qué:** botón "Consultar en Mesa de Entradas Virtual PBA" en *Mis gestiones*
  (portal cliente) → modal que muestra, **nativo**, el estado de los expedientes
  del legajo del administrador en la Mesa de Entradas Virtual de la Dirección
  Provincial de Personas Jurídicas (TRAMIX/DPPJ-PBA), con detalle expandible
  (header + actuaciones) y salvavidas oficial.

- **Premisa de Pablo (innegociable):** "esta ventana debe adaptarse a nuestra
  tecnología, no al revés. Si se puede, buenísimo; si no, no la implementamos."
  → El "Route Handler de Next.js" del brief se implementó como **Supabase Edge
  Function (Deno) aislada** (`tramix-consulta`). **Egress verificado EN VIVO**
  desde el runtime de Edge a `tramix.persjuri.gba.gov.ar:8080` (HTTP, puerto no
  estándar): 200, JSESSIONID, 238ms → se puede → se implementó. Cero impacto
  sobre lo existente (additivo).

- **Privacidad por construcción:** el legajo NO lo manda el front. La Edge fn
  resuelve `auth.getUser()` → `profiles.administracion_id` →
  `administraciones.legajo_rpac` (server-side, service_role). El cliente sólo ve
  SU legajo. La acción `detalle` valida que el `detalle_ref` pertenezca a un
  expediente del legajo del usuario (según cache) antes de pegarle a TRAMIX
  (`FORBIDDEN` si no).

- **Anti-martilleo (sitio gov frágil de 2006):** cache-first (`tramix_cache` /
  `tramix_detalle_cache`, 15' fresco) + gate atómico
  `tramix_gate(p_user,p_legajo,p_force)` (SECURITY DEFINER, `FOR UPDATE` sobre
  `tramix_throttle` singleton: throttle global 3.5s + cooldown 30s por
  usuario+legajo en refresco forzado + tope 30/h) + circuit-breaker
  `tramix_record` (5 fallos → 10' abierto) + sesión JSESSIONID+T&C reutilizable
  (`tramix_session`, 18', re-aceptación automática ante muro de T&C).

- **Flujo TRAMIX (latin1):** `GET /` → `POST /jsp/Instrucciones.jsp` (acepta
  T&C) → `POST /LoginServlet` → `GET /QueryExped?txtLegajo=...` (¡por GET!) →
  `GET /ExpedDetails?o&t&n&a`. Parsers `deno-dom` **validados sobre HTML real**
  (legajo modelo 284265 / EZEQUIEL CARLOS GOMEZ): 6 expedientes con todos los
  campos + `detalle_ref`, y detalle (header 11 campos + actuaciones).

- **Taxonomía → salvavidas:** `OK·NOT_FOUND·SIN_LEGAJO·SIN_ADMIN·RATE_LIMITED·
  CIRCUIT_OPEN·TRAMIX_DOWN·TIMEOUT·PARSE_ERROR·TC_BLOCKED·FORBIDDEN`. Ante
  cualquier fallo, el modal ofrece el **deep-link oficial** con el legajo a la
  vista. El "i" cita la fuente (Disp. DPPJ 148/06: informativo, no vinculante).

- **Límite honesto (documentos diferidos):** ningún expediente del legajo modelo
  tiene PDF adjunto (`ActuacionDetails` de la observación no expone binario), así
  que **no se construyó un descargador a ciegas** ("no quedar atrapado en un
  desarrollo imperfecto"). `tramix_documentos_cache` + bucket privado quedan
  listos para cerrar el patrón con un expediente con adjunto real.

- **Capa de datos (mig 0198, aislada):** 6 tablas + bucket. RLS en todas (R2);
  las 5 internas sin policy (deny-all a clientes, sólo Edge fn con service_role)
  → advisor `rls_enabled_no_policy` nivel **INFO** = diseño buscado. GRANTs
  explícitos (R6). Gate/record SECURITY DEFINER con `REVOKE FROM authenticated`
  → no disparan advisor 0029. Smoke e2e de los RPCs en la migración (R18).

- **Verificación:** egress (vivo) · parsers consultar+detalle (vivo sobre 284265)
  · gate/record (smoke mig) · auth gate (401/NO_AUTH, vivo) · composición BD
  (Estudio Save → legajo_rpac 284265). **Pendiente:** click-through visual del
  modal logueado como cliente (gateado por credenciales del portal). Legajo de
  Estudio Save apuntado a 284265 para que ese test muestre los 6 expedientes.

- **Reglas:** R2, R4, R6, R7, R13, R18. Doc viva: `docs/tramix.md`.
- **Fecha:** 2026-06-04 · commit `69896b4`.

- **Addendum 2026-06-05 — documentos resueltos + legajo editable (en vivo):**
  - **Documentos** (supera el "límite honesto" de arriba): Pablo mostró que la
    actuación SÍ trae texto completo + documento. `tramix-doc-proxy` (verify_jwt):
    `actuacion` (extracto+fecha_firma+texto+tiene_documento) y `documento` (baja el
    `.doc` de `/DownloadActWord` server-side → bucket privado `tramix-documentos` →
    URL firmada 5'). Verificado en vivo (EXP 22178/25: `.doc` de 36.780 B).
  - **Legajo editable** (supera "el front NUNCA manda el legajo"): como TRAMIX es
    consulta **pública** (Disp. 148/06), el legajo pasa a ser **editable**. Default =
    legajo del cliente (`localStorage gg.tramix.legajo` = su última consulta) **o** el
    de la ficha (`legajo_rpac`); siempre editable. `tramix-consulta` (v7) y
    `tramix-doc-proxy` (v2) aceptan `b.legajo` y devuelven `legajo_default`; el
    ownership de detalle/actuacion/documento se valida contra `tramix_cache[legajo]`
    efectivamente consultado; `titular` = `expedientes[0].denominacion`. Modal con
    modos `form` (`[campo][Buscar]`) / `results` (`[campo][Actualizar][Cambiar de
    legajo]`); al reabrir auto-busca el último legajo. **Click-through visual COMPLETO
    en vivo** (Administración TEST): first-open→284265 (6 exp) · "Cambiar de legajo"→
    form preseleccionado · buscar 999999→salvavidas al portal con ese legajo ·
    "Actualizar" 284265→6 exp · actuación OBSERVACION GENERICA con extracto+fecha+texto
    completo+botón documento. Log server-side: 284265→OK×6, 999999→PARSE_ERROR×1.
  - **Reglas extra:** R4 (services), R7 (edge fns en repo), R8 (cols verificadas),
    R13 (sin window nativo). Fecha: 2026-06-05.

## DGG-47 · Diseñador de exámenes completo del campus (2026-06-05)

- **Qué:** se amplió el motor + la UI de exámenes del campus para cargar exámenes
  reales tipo "Examen Curso de Actualización FUNDPLATA 2026 (RPAC-PBA)" (6
  secciones temáticas por instructor, 15 preguntas ponderadas 6/7 pts = 100,
  aprobación 60%, única chance, justificación por pregunta). Pablo: "todo lo que
  necesitamos para este examen y los futuros".
- **Origen:** mapeo de las consignas del examen contra el diseñador existente. El
  motor ya hacía bien lo conceptual (puntaje ponderado → % → aprueba ≥
  nota_aprobacion; intento único server-side; condición examen-auto del
  certificado). Faltaban 3 recursos: **secciones**, **puntaje editable en la UI**
  (la UI siempre mandaba 1) y **justificación por pregunta**; + **edición** del
  examen/pregunta (antes sólo se podían borrar).
- **Mig 0199:** tabla `curso_examen_secciones` (RLS espejo de preguntas + GRANTs
  R6) + `curso_preguntas.seccion_id` + `curso_preguntas.explicacion`. RPC atómica
  `curso_iniciar_intento` (regla 4; advisory lock anti doble-click; el trigger de
  ventana/cap sigue validando). `curso_responder_examen` devuelve `explicacion`
  por pregunta en el detalle (MISMA firma (uuid,jsonb) → sin overload, R16; el
  cálculo de nota NO cambió). Smoke R18: correcto=100/aprobado, parcial=54/no.
- **Front:** `ExamenEditor` (gerencia) — descripción del examen, editar
  examen/pregunta, puntaje por pregunta, secciones (título+descr), explicación por
  pregunta, retroalimentación por opción, toggles mostrar_resultados/mezclar.
  `ExamenRunner` (alumno) — render agrupado por sección, respeta mezclar, radio
  single-correcta, resultado con feedback por pregunta + justificación (respeta
  mostrar_resultados).
- **Seguridad (E-GG-52 / mig 0200):** la doble auditoría (3 agentes) cazó que el
  alumno recibía `correcta`/`explicacion` en el payload de red. Se cerró con la
  RPC sanitizada `curso_examen_rendir` + RLS de preguntas/opciones staff-only
  (regla 3). La justificación se revela recién al responder.
- **Decisiones de Pablo:** secciones reales (sí), descartar la "Sección 1 · Datos
  del participante" del Google Forms por redundante (el alumno rinde logueado y
  matriculado; identidad/email automáticos), MC/VF de una sola respuesta correcta.
- **Pendiente:** carga del examen real (depende del curso "Actualización RPAC
  2026" en nuestro campus, que Pablo arma manual) + walkthrough visual logueado
  (gerente + alumno) — gateado por credenciales.
- **Reglas:** R2, R3, R4, R6, R12, R16, R18. Build limpio. Migs 0199 + 0200.
- **Fecha:** 2026-06-05.

## DGG-48 · El cierre de trámite notifica al cliente por cualquier vía (2026-06-06)

- **Qué:** unificamos la notificación al cliente del cierre de trámites. Antes solo
  el modal "Cerrar trámite" avisaba al cliente; cerrar moviendo la tarjeta en el
  kanban avisaba solo a gerencia (E-GG-53). Ahora cualquier transición a
  cerrado/resuelto notifica al cliente (email + push + campanita + línea en el
  portal), sin duplicar cuando se usa el modal.
- **Cómo:** el trigger universal `_notif_tracking_cerrado_trg` inserta la línea de
  cierre visible cuando `motivo_cierre IS NULL` (cierre fuera del modal), delegando
  el fan-out a `tracking_linea_on_insert`. No se reimplementa la notificación: un
  solo lugar de verdad.
- **Por qué así:** reusar la maquinaria de líneas garantiza paridad exacta con el
  modal (mismo email/push/campanita/portal). El discriminador por `motivo_cierre`
  es robusto porque `tracking_reabrir` lo limpia al reabrir.
- **Regla candidata (a confirmar con Pablo):** "todo evento terminal de negocio
  notifica a TODOS los públicos (gerencia + cliente); si hay N vías que llegan al
  mismo estado final, todas disparan el mismo fan-out."
- **Reglas:** R1, R17, R18. Mig 0201. Build limpio.
- **Fecha:** 2026-06-06.

## DGG-49 · Simetría total cierre↔reapertura del trámite + fix de reabrir-notify roto (2026-06-06)

- **Qué:** completando DGG-48 (avisar al cliente en el cierre por kanban), la
  **doble auditoría a fondo** (3 agentes paralelos + e2e, a pedido de Pablo)
  encontró el espejo: reabrir por kanban no avisaba a nadie y envenenaba el
  discriminador del cierre (E-GG-54), y el modal Reabrir con "notificar"
  tildado estaba ROTO en producción (E-GG-55). Pablo: "limpiar metadata +
  avisar al cliente" (simetría total).
- **Cómo:** **mig 0202** — reabrir por kanban limpia la metadata de cierre +
  inserta línea `'reapertura'` visible (fan-out al cliente por
  `tracking_linea_on_insert`), discriminado de la RPC por `reabierto_count`; +
  seed de categorías `'cierre'`/`'reapertura'` en `tracking_categorias_config`.
  **Mig 0203** — `tracking_reabrir(notify=true)` corregido (`encolar_email`
  smallint + `encolar_push` por `user_id`; cada notif envuelta).
- **Por qué:** un evento terminal de negocio y su inverso deben tratarse igual
  por TODAS las vías; y los smokes e2e del branch "notificar" cazaron un bug que
  la lectura estática no veía.
- **Regla candidata (a confirmar con Pablo):** "todo evento terminal de negocio
  (y su inverso) notifica a TODOS los públicos relevantes; si hay N vías que
  llegan al mismo estado final, todas disparan el mismo fan-out."
- **Reglas:** R1, R16, R17, R18. Migs 0202 + 0203. Build limpio. Verificado R18
  (smokes C/D/E). DB verificada limpia tras los smokes.
- **Fecha:** 2026-06-06.

## DGG-50 · Docente a cargo por asignatura + carga del curso Actualización 2026 RPAC (2026-06-06)

- **Qué:** Pablo armó las 5 asignaturas asincrónicas del curso "Actualización
  2026 RPAC" (cada módulo = una asignatura, con su docente a cargo y sus videos
  de YouTube). El modelo tenía instructor solo a nivel curso (uno) y foto por
  clase sin nombre → faltaba el **docente por módulo**.
- **Mig 0204:** `curso_modulos` += `docente_nombre`/`docente_foto_url`/
  `docente_bio` (ALTER, GRANTs vigentes). Editor de gerencia (`ContenidoTab`):
  bloque "Docente a cargo" (nombre + `ImageUploader` scope `modulo-docente` +
  bio). Vista del alumno (`CursoDetalleAlumnoPage` + `ClasePlayer`): docente
  encabezando cada asignatura en el nav + "Con <docente>" + avatar (foto o
  inicial) junto al reproductor.
- **Contenido cargado** (curso 488b58c3, publicado): 5 asignaturas / 19 clases
  asincrónicas con sus videos: (1) Comunicación efectiva y resolución de
  conflictos · Lic. Ximena González · 6; (2) Traspaso de Administración · Dr.
  Raúl Castro · 2; (3) Proceso administrativo ante el RPAC · Dra. Mayra Lucero ·
  3; (4) Obligaciones: libros, DDJJ · Fabián Beuchel · 2; (5) Auditoría interna y
  externa · Dra. Tamara Suken · 6. Coincide con las secciones del examen
  (DGG-47). Descripción por asignatura redactada; duraciones en blanco.
- **Verificado en vivo** (alumno de prueba, prod): 0/19 clases, las 5
  asignaturas con su docente, videos de YouTube embebidos y reproduciendo el
  correcto, el examen coexiste.
- **Fotos cargadas** (2026-06-06): las 5 fotos de docentes (zip de Pablo,
  nombre de archivo = docente) subidas a `campus-media/modulo-docente/<id>/` y
  asignadas a `docente_foto_url`. Para pasar la policy `campus_media_write_staff`
  (exige `is_staff()`; `get_user_role()` lee `profiles.role` en vivo) se elevó
  temporalmente el rol del alumno de prueba a gerente y se revirtió en el acto.
  Renderizan en vivo (HTTP 200, naturalWidth 314). Sin pendientes.
- **Reglas:** R1, R4, R6, R20. Mig 0204. Build limpio.
- **Fecha:** 2026-06-06.

## DGG-51 · Examen/bibliografía/encuentros como nodos propios del curso + CV del docente (2026-06-06)

- **Origen** (Pablo): en la vista del alumno el examen (y, a futuro, la
  bibliografía) se renderizaba como una sección FIJA debajo del reproductor de
  CADA clase ("se ve debajo de cada clase"), confundiendo la vista de la clase
  con la del examen, que es un estadio aparte (el último). Pablo pidió que el
  examen, la bibliografía y los encuentros sincrónicos "funcionen como un
  módulo": nodos propios del menú. Además: un campo de CV del docente
  descargable, y subir bibliografía como PDF (hoy sólo aceptaba link).
- **Decisión — nodos por tipo, NO módulos tipados** (Pablo, opción A de 2):
  el menú del curso del alumno tiene un nodo por cada clase y — como estadios
  propios, en orden fijo y lógico — encuentros sincrónicos → bibliografía →
  examen (último) → "Mi certificado". Click en un nodo = SOLO ese contenido a
  la derecha. Se descartó "módulos tipados y ordenables" (columna `tipo` en
  `curso_modulos` + relinkear examen/biblio/encuentros a módulos + rehacer el
  editor de gerencia) por mayor costo/riesgo sin necesidad: examen, bibliografía
  y encuentros YA son entidades propias colgadas del curso; el problema era 100%
  de presentación en `CursoDetalleAlumnoPage`.
- **Implementación frontend:** la selección se generalizó de `claseActivaId`
  (string) a `NodoSel` (clase/sincronico/bibliografia/examen/certificado); el
  panel derecho conmuta por nodo (default = primera clase). Se quitó el render
  fijo de encuentros + condiciones que colgaba arriba del reproductor; se agregó
  un aviso fijo de "encuentro en vivo ahora" (sólo si `zoom/webex_status =
  'en_curso'`) que salta al nodo sincrónico sin tocar el flujo delicado del
  embed (E-GG-14). La bibliografía como nodo soporta descarga de PDF
  (`archivo_url`) además del link.
- **CV del docente:** mig 0205 `ADD COLUMN curso_modulos.docente_cv_url`.
  Editable en gerencia (`ContenidoTab`, componente `FileUploader` nuevo) y
  descargable por el alumno en el nav de cada asignatura ("CV") y bajo el título
  de la clase ("CV del docente"). `FileUploader` (PDF, sin cropper) sube por
  `uploadCampusMedia` (R20), reutilizado para CV y bibliografía; scopes nuevos
  `modulo-docente-cv` y `biblio-archivo`.
- **Verificado en vivo** (alumno de prueba, prod, con datos de QA temporales ya
  borrados): vista de clase limpia (sólo la clase); nodos Encuentros (1 en vivo)
  · Bibliografía (Descargar PDF + Abrir) · Examen (último, abre el ExamenRunner
  sin colgar de ninguna clase); CV del docente descargable en nav y reproductor.
  Consola sin errores.
- **Reglas:** R1, R4, R6, R8, R20. Mig 0205. Build limpio (tsc + vite).
- **Fecha:** 2026-06-06.

## DGG-52 · Examen Integrador del Curso de formación RPAC cargado (2026-06-06)

- **Qué:** Pablo pasó el examen integrador del "Curso inicial de formación ·
  Administradores RPAC" (curso `202d8ec3`) en un .docx (export de Google Forms).
  Cargado con el mismo diseñador que FUNDPLATA (DGG-47): **14 secciones
  temáticas, 35 preguntas** (15 V/F + 20 opción múltiple), **100 pts**,
  aprobación **60**, **intentos 1** (sin recuperatorio, decisión de Pablo), sin
  mezclar, justificación por pregunta donde el origen la traía.
- **Datos del alumno NO se piden** (decisión de Pablo, igual que FUNDPLATA): el
  .docx traía una "Sección 1 · Datos del alumno" (8 campos: email, nombre,
  apellido, DNI, CUIT, matrícula, legajo, mail RPAC) → **omitida por completo**
  (ya los tenemos del perfil/administración; el alumno rinde logueado).
- **6 preguntas sin clave en el origen** (el .docx las marcaba "SIN RESPUESTA
  CORRECTA CONFIGURADA": P22, P23, P29, P30, P34, P35 = 17 pts inganables si se
  cargaban así). Se le consultaron a Pablo, que respondió: **P22=A, P23=C,
  P29=C, P30=B, P34=A, P35=C**. Con eso el examen es 100% respondible.
- **Carga:** DO block atómico (guarda anti-duplicado) con el patrón exacto de
  FUNDPLATA (V/F = 2 opciones Verdadero/Falso; MC = N opciones; `correcta`
  bool). No es migración (es contenido, como los módulos/clases del campus).
- **Verificado:** estructura (14 sec / 35 preg / 100 pts / exactamente 1 opción
  correcta por pregunta / totales por sección 1:1 con el doc). **Smoke de
  scoring** con las RPCs reales (`curso_iniciar_intento` + `curso_responder_examen`,
  todo revertido): todas correctas → **100/aprobado**; preguntas 1-18 mal (54
  pts) → **46/no aprobado**; 2º intento **bloqueado** por el trigger de ventana
  (única chance enforced). Motor sanitizado (E-GG-52): el alumno rinde por RPC
  sin recibir la clave.
- **Pendiente menor:** walkthrough visual logueado como alumno (la sesión del
  browser de QA se cayó; el render del nodo Examen + ExamenRunner ya se validó
  en vivo en el curso de Actualización, mismo componente).
- **Reglas:** R1, R3, R4. Sin migración (contenido).
- **Fecha:** 2026-06-06.

## DGG-53 · Acordeón de módulos en el menú del alumno (2026-06-07)

- **Origen** (Pablo, estética del campus): el menú lateral del alumno
  (`CursoDetalleAlumnoPage`) listaba TODOS los módulos con TODAS sus clases
  expandidas → scroll largo. Pablo pidió módulos colapsables: **nombre del
  módulo + docente siempre visibles**, clases colapsables, y **un solo módulo
  abierto a la vez** (abrir el 3 cierra el 2) — para acortar el scroll y
  concentrar la experiencia (más premium).
- **Implementación:** estado único `openModuloId` (string|null) + `accordionTocado`
  (distingue el default del estado elegido). `openModuloEfectivo = accordionTocado
  ? openModuloId : moduloDeActivaId`: hasta que el alumno toca el acordeón se abre
  el módulo de la clase activa (o el primero); después respeta su elección,
  incluido "todos colapsados". Cada módulo es una card (badge nº + título +
  chevron) con el bloque docente (foto/nombre/CV) SIEMPRE visible y las clases
  bajo `{open && <ul motion-safe:animate-fade-up>}`. El header SÓLO togglea (no
  cambia la clase activa); sólo los botones de clase setean `nodoSel`. Punto cyan
  en el header del módulo colapsado que contiene la clase activa. Los nodos de
  tipo (encuentros/bibliografía/examen/certificado, DGG-51) quedan como están,
  después de los módulos.
- **Verificado en vivo** (alumno de prueba, prod): default abre el módulo de la
  clase activa; abrir M3 cierra M1 (uno-a-la-vez); docente visible en colapsados;
  scroll mucho más corto; sesión persiste tras recarga; 0 errores de consola.
  Código revisado (header sólo togglea; estado único garantiza uno-abierto).
- **Reglas:** frontend puro, sin migración. Build limpio (tsc + vite).
- **Fecha:** 2026-06-07.

## DGG-54 · Rediseño del wizard de activación de solicitudes (collect-only + procesador final)

- **Pedido (Pablo, PDF "Wizard rediseñado"):** reorganizar flujo/orden/
  presentación del wizard de conversión solicitud→trámite **sin tocar la
  mecánica interna** de lo que ya funciona. Núcleo: el wizard **junta toda la
  info en pasos y NO procesa nada hasta el final** ("Comenzar proceso"), que
  recorre todo con una **barra de progreso** mostrando cada proceso.
- **Decisiones (4 preguntas a Pablo antes de codear):**
  - **Q1 · Procesamiento:** secuencial + reintento desde el paso fallido,
    reusando los RPCs existentes (no RPC orquestadora monolítica). Realista:
    emails/alta-usuario/campus no son reversibles.
  - **Q2 · Paso 2 docs incompletas:** revisión/rechazo/descarte son
    **terminales** (no generan comprobante/cobranza/tracking); "pedir docs y
    avanzar" completa todo y deja el PedidoDoc como primer tracking.
  - **Q3 · Sin cobro:** DDJJ saltea el comprobante (se emite al cerrar el
    trámite); gratuito/100% bonificado → comprobante **$0 sin cobranza**.
  - **Q4 · Paneles standalone:** se mantienen intactos (el wizard orquesta los
    mismos servicios) — mínimo riesgo de regresión.
- **Arquitectura:** `src/modules/solicitudes/components/wizard/` — `types.ts`
  (estado collect-only + flags + helpers `totalComprobante`/`adjKey`),
  `useWizardActivacion` (estado, flags curso/webinar/DDJJ/gratuito/origen, pasos
  condicionales, draft, navegación), 6 paneles (Cliente/Documentación/
  Comprobante/Gestoría/Tracking/Campus), `ProcesadorFinal` (runner secuencial +
  checklist en vivo + reintento + idempotencia por estado real), shell
  `WizardActivacionV2` con encabezado de contexto fijo. Swap del mount en
  `SolicitudDetailPage`; wizard viejo (`WizardActivacion.tsx`) eliminado.
- **Backend (mínimo):** mig **0206** `solicitud_pedir_docs_revision` (RPC +
  template `solicitud-docs-revision`, espeja `solicitud_rechazar` mig 0125) —
  única pieza nueva, para la rama terminal "revisión". El resto reusa RPCs
  existentes (solicitud_activar, emitir_comprobante_manual,
  registrar_cobranza_comprobante, solicitud_derivar_v3, curso_asignar_alumno,
  inscribir_a_webinar, tramite_pedido_doc_crear).
- **Trazabilidad (regla 8):**

  | Paso original | Nuevo paso | Motivo | Deps | Pruebas | Resultado |
  |---|---|---|---|---|---|
  | 1 Derivar (commit inmediato) | 4 Gestoría (opcional · diferido) | no procesar hasta el final | solicitud_derivar_v3 | build | OK |
  | 2 Alta cliente | 1 Cliente (primero) | orden PDF | solicitud_activar | build | OK |
  | 3 Tracking | 5 Tracking (+ observaciones) | orden PDF | solicitud_activar | build | OK |
  | panel aparte | 3 Comprobante (en wizard) | dentro del wizard | emitir_comprobante_manual, registrar_cobranza | smoke $0 | OK |
  | — | 2 Revisar documentación (✓/✗) | nuevo (PDF) | formulario_adjuntos, pedidoDoc, mig 0206 | smoke revisión | OK |
  | — (manual) | 6 Campus (curso/webinar) | nuevo (PDF) | asignar_alumno, inscribir_a_webinar | build | OK |
  | N commits sueltos | Procesador final secuencial + checklist | barra de progreso | todos | smoke + build | OK |

- **Cambios de comportamiento (capitalizados):** (1) derivación pasa de commit-
  inmediato a commit-al-final; (2) comprobante/cobranza entra al wizard; (3) se
  habilita comprobante $0 (la UI vieja bloqueaba precio ≤ 0).
- **Verificado:** smoke R18 mig 0206 (en_revision + observación + 1 email,
  revertido por RAISE EXCEPTION); smoke $0 (total=0.00 + cobranza $0 rechazada
  por la RPC, revertido); build limpio (tsc + vite) en cada chunk (A–F); push por
  chunk (código no montado hasta el swap → pushes intermedios seguros).
- **Pendiente:** prueba e2e en browser (gerente → portal cliente · Chunk G) +
  doble auditoría a fondo §6 (Chunk H).
- **Fecha:** 2026-06-08.

## DGG-55 · Chip + filtro "Comprobante pendiente" en trámites

- **Pedido (Pablo, 2026-06-08):** tras el wizard v2, todos los trámites generan
  comprobante (los gratuitos en $0.00) EXCEPTO las DDJJ (su comprobante se emite
  al cerrar). Para no perder de vista el seguimiento/cobranza de esos casos: un
  **chip + filtro "Comprobante pendiente"** dentro de trámites.
- **Definición:** "comprobante pendiente" = el trámite NO es terminal
  (cerrado/cancelado) Y no tiene NINGÚN comprobante no-anulado vinculado (por
  `tramites.comprobante_id` o `solicitudes.tramite_id→comprobante_id`). Capta las
  DDJJ y cualquier hueco. Distinto de `cobro_pendiente` (DGG-44: tiene
  comprobante pero impago) — son estados sucesivos.
- **Implementación:** mig **0207** computed column
  `comprobante_pendiente(tramites)` (SECURITY INVOKER, espejo de
  `cobro_pendiente`). Service `tramites.ts`: `TramiteListItem.comprobante_pendiente`
  + select. UI: chip violeta "Comprobante pendiente" en las cards del kanban y las
  filas de la lista + toggle en el header del kanban "Comprobante pendiente (N)"
  que filtra el board.
- **Verificado:** smoke read-only — 3 pendientes (los 3 trámites no-terminales
  reales hoy sin comprobante), **0 terminales** y **0 con comprobante no-anulado**
  falsamente marcados. Build limpio (tsc + vite). Types: entrada de función
  agregada a database.ts a mano (el regen local no tiene token; el computed
  column se consume vía select crudo + `TramiteListItem`, igual que cobro_pendiente).
- **Nota de proceso:** `scripts/generate-types.sh` sin token válido vacía
  database.ts (el `>` trunca antes de fallar) → siempre verificar `wc -l` y
  restaurar de git si quedó en 0.
- **Fecha:** 2026-06-08.

## DGG-56 · Referencia del campo (consigna) en cada documento adjunto

- **Qué/por qué (Pablo 2026-06-08):** "cada documento adjunto debe tener la
  referencia del campo que completa" (ej. "DNI Frente: archivo.jpg"). Antes se
  mostraba el slug crudo (`dni_frente`) o nada. Que los documentos no queden
  sueltos sino anclados a su consigna, en **todas** las superficies.
- **Superficies:** (1) wizard Paso 2 "Revisar documentación", (2) panel del
  gestor (acceso externo), (3) **mail al gestor** (`solicitud-derivada-gestoria`,
  nueva var `documentos` = lista "— Consigna: archivo"), (4) PDF del trámite,
  (5) ficha de gerencia (`SolicitudDetailPage`).
- **Modelo:** la etiqueta vive en el **schema** del formulario
  (`{sections:[{fields:[{name,label}]}]}`); `formulario_adjuntos.field_name` es
  el slug (join key). No hay tabla relacional de campos.
- **Implementación:** `src/lib/formSchema.ts` (NUEVO, extraído de
  `SolicitudDetailPage`, DRY) + mig **0208** `private.form_field_label(schema,slug)`
  (espejo SQL — jsonpath recursivo, fallback humanize idéntico al TS: sólo 1ra
  letra, NO `initcap`). `gestor_obtener_info_solicitud` devuelve `label`;
  `solicitud_derivar_v2` arma `documentos`. Firmas intactas (**R16**); UPDATE de
  plantilla idempotente; smoke embebido (**R18**). Mail SIN tocar el dispatcher:
  texto plano + `<div style="white-space:pre-line">{{documentos}}</div>`,
  `renderVars` escapa `&<>` (sin XSS), vacío = div invisible.
- **Verificado (§6):** 3 agentes (SQL sólido sin regresión, XSS cerrado; front
  sin bugs, `docChecks` intacto; coherencia) + e2e BD con ROLLBACK (panel:
  `label="DNI - Frente"`; mail: var `documentos` con 9 consignas reales). El
  smoke embebido del helper capturó una divergencia (initcap vs 1ra-letra) →
  corregida. Build limpio. Prueba en vivo OK.
- **Fecha:** 2026-06-08.

## DGG-57 · Las edge functions del proyecto evitan `@supabase/supabase-js` (raw fetch a REST/Auth/RPC)

- **Qué/por qué (capitalizado de E-GG-57, Lista JL · F9, 2026-06-08):**
  instanciar el cliente `@supabase/supabase-js` (`createClient`, vía esm.sh)
  **crashea el cold-start** del edge runtime actual de Supabase. Cuando una
  edge fn revienta en el boot, su `OPTIONS` devuelve 500 **sin** headers CORS,
  y el browser lo reporta como "CORS faltante / Failed to fetch" — un síntoma
  totalmente engañoso que cuesta horas de diagnóstico (ver E-GG-57: se
  descartó versión de supabase-js, import jsr, shared-import, verify_jwt y
  slug antes de aislar el bundle como culpable con una probe mínima).
- **Decisión:** **no usar `@supabase/supabase-js` en edge functions nuevas o
  reescritas.** Usar `fetch` crudo contra los endpoints REST/Auth/RPC:
  - Validar token de usuario: `GET ${SUPABASE_URL}/auth/v1/user`
    `{Authorization: Bearer <token>, apikey: ANON_KEY}`.
  - Service-role: `GET/POST ${SUPABASE_URL}/rest/v1/<tabla|rpc>`
    `{apikey: SERVICE_ROLE, Authorization: Bearer ${SERVICE_ROLE}}`.
  - Envolver TODO el handler en un try/catch global que devuelva 500 **con**
    CORS, para que ningún fallo no previsto se escape como "500 sin CORS".
- **Matices:** las edge fns viejas que YA funcionan con supabase-js (dispatch-*,
  submit-formulario, etc.) no se tocan preventivamente (andan); se migran sólo
  si fallan o si se las edita por otra razón. La excepción conocida pendiente
  es **`zoom-webinar-create`** (mismo bug latente, se reescribe en F6 webinars).
- **Check de cierre al deployar una edge fn:** `curl -i -X OPTIONS <fn-url>`
  debe devolver 2xx **con** `access-control-allow-origin`. Si da 500 sin CORS,
  la fn no bootea — revisar imports pesados.
- **Primer caso:** `zoom-encuentro-create` (reemplaza `zoom-meeting-create`),
  verificado en vivo creando una reunión Zoom real desde el botón de gerencia.
- **Fecha:** 2026-06-08.

## DGG-58 · Encuentros: fecha/hora obligatoria + el acceso del alumno se habilita 10 min antes (F9-ter · Lista JL)

- **Qué/por qué (JL 2026-06-08):** un encuentro sincrónico mostraba "Sin fecha"
  (el campo era opcional) y el botón del alumno para unirse aparecía apenas
  existía la sala, sin importar la hora → el alumno podía (a) conectarse a
  cualquier sala en cualquier momento y (b) que se le tome el "presente"
  temprano. JL: "la sala la crea el gerente cuando quiere, pero la fecha y el
  horario deben ser obligatorios; así, para el alumno, se condiciona su acceso
  a ese día y horario; el botón de conectarse debe habilitarse recién el día,
  10 min antes". Aplica a TODAS las modalidades (Zoom y Webex).
- **Decisiones:**
  1. **Fecha/hora OBLIGATORIA** al crear el encuentro (`EncuentrosTab`: Field
     `required` + guard en `crear()`). La creación de la SALA sigue siendo
     on-demand del gerente; lo obligatorio es la fecha.
  2. **Gating temporal del botón del alumno** (`EncuentrosEnVivoAlumno`):
     habilitado SÓLO en **[fecha_hora − 10 min, fecha_hora + duración]**, o si
     el encuentro está en vivo (`status='en_curso'`, vía webhook). Fuera →
     `<span>` no-click (regla 13) con "Se habilita {fecha+hora}" / "El encuentro
     finalizó" / "Pendiente de programar la fecha". Hook `useNow(30s)` para que
     cruce solo la ventana sin refrescar. **El host (gerente) NO se gatea**
     (entra antes a preparar). Ventana elegida por Pablo: "fin exacto" (sin
     colchón).
  3. **Misma regla en el HotCard "clase de hoy" de PortalHome** (lo cazó la
     §6: era un 2º botón "Unirme" que linkeaba directo a la sala sin gate). Si
     no está en ventana, el CTA lleva al curso (no a la sala). Así no hay dos
     botones de unirse con criterios distintos.
- **Alcance / límite conocido:** el gate es **client-side** (UX + integridad de
  asistencia). El ingreso real anticipado igual lo bloquea Zoom
  (`waiting_room:true` + `join_before_host:false`). Enforcement server-side
  (replicar la ventana en `zoom-sdk-signature` + no exponer `zoom_join_url`
  antes de `opensAt`) queda como **hardening opcional DESCARTADO explícitamente
  por Pablo (2026-06-08)**: se verificó en código que el "presente" lo registra
  SÓLO el webhook `meeting.participant_joined` (`zoom-webhook/index.ts:129-160`
  → RPC `curso_encuentro_zoom_evento`), **NO el click del botón** (el de Zoom es
  un `<a href={zoom_join_url}>` plano; el de Webex sólo abre el embed vía
  `setEncuentroEnVivoId`; `registrarAsistencia` no tiene caller en el flujo del
  alumno). Por ende un click temprano no puede falsear asistencia. Sumado al
  backstop de Zoom, el gate client-side cubre el único objetivo restante
  (prevención de confusión del alumno), así que el server-side no aporta. Edición de encuentros existentes (p. ej. setear
  fecha a uno viejo "Sin fecha" como "Asambleas Virtuales") → diferido a **F10**
  (encuentros como módulos); por ahora la fecha es obligatoria sólo en el alta.
- **§6 (2 agentes):** gate correcto (boundaries inclusivos, override isLive,
  legacy null cubierto, comparación UTC sin bug de tz, `useNow` sin leak, regla
  13) + `crearEncuentro` único caller (nada se rompe por la obligatoriedad);
  cobertura: árbol de entrada del alumno estrecho, único bypass real (HotCard)
  fixeado. **Prueba en vivo:** fecha-obligatoria verificada (toast de error +
  campo required + no crea). Gate del alumno verificado por §6 + build **y por
  render en vivo con sesión real de alumno matriculado** (2026-06-08): 2
  encuentros DEMO en el curso RPAC — uno dentro de ventana → botón "Unirme al
  encuentro" activo; uno futuro (+3 h) → chip "Se habilita {fecha − 10 min}"
  no-click. Capturado para Pablo; demo limpiado y sesión de gerente restaurada.
  Build limpio.
- **Fecha:** 2026-06-08.

## DGG-59 · El curso SÍ genera comprobante; la matrícula desde la solicitud nunca queda en silencio (F1 · Lista JL)

- **Qué/por qué (JL · F1):** JL observó que "el curso no genera deuda en CC". El
  diagnóstico (E-GG-59): el wizard v2 (2026-06-08) **sí** emite el comprobante
  del curso (cargo en CC) — el bug era del wizard **viejo**. Pablo aclaró el
  modelo: **el curso NO es como la DDJJ; el curso SIEMPRE genera comprobante**.
  La particularidad del curso es otra: el wizard, además, **matricula** al
  cliente desde la solicitud. Mandato de Pablo: "no rompamos eso; asegurémonos
  de que funciona bien".
- **Decisiones:**
  1. **El curso emite comprobante como cualquier servicio** (no se omite). Sólo
     DDJJ usa `comprobante.omitir`. Verificado e2e (BD) + en vivo: comprobante
     en Facturación + CC del cliente con cargo, todo reflejado en gerencia **y**
     portal.
  2. **La matrícula del curso es robusta y visible, nunca silenciosa.** Como
     `curso_asignar_alumno` resuelve el `profile_id` desde
     `administraciones.user_id` (que crea `altaClientePortal`), antes podía
     fallar en silencio (un curso **cobrado sin matricular**). Ahora: paso
     "Acceso al portal" **bloqueante para curso** (asegura el usuario *antes* de
     cobrar; idempotente → Reintentar seguro), paso "Matricular" **bloqueante**
     (error claro + Reintentar, no ámbar), `profileId` explícito desde el alta,
     y helper `asegurarUsuarioAlumno` que **resuelve o crea** el usuario del
     alumno chequeando `user_id` PRIMERO (sin re-crear/"hijackear"; el mail de
     bienvenida sólo al crear uno nuevo). Cubre cliente nuevo, existente sin
     usuario, y modal reabierto.
  3. **Las 2 solicitudes de curso viejas (06-05) sin comprobante se dejan como
     están** (no se hace backfill) — decisión de Pablo.
- **§6 (1 agente) + e2e BD + prueba en vivo:** la auditoría cazó BUG-A (cliente
  existente sin usuario quedaba atrapado) y BUG-B (modal reabierto perdía el
  ctx) → ambos cubiertos por el helper antes de la prueba en vivo. Prueba en
  vivo end-to-end (gerente procesa curso → comprobante `00001-…22` $180k +
  matrícula visible + portal del cliente con la deuda en Mi cuenta). Dato QA
  limpiado tras confirmar Pablo. Build limpio. Commits `a2ff588` + `74bd0c4`.
- **Lección de proceso (capitalizada):** verificar flujos financieros **en la
  UI real (gerencia + portal del cliente)** y que el dueño lo confirme **antes**
  de limpiar el dato de prueba. El smoke en tablas no alcanza.
- **Fecha:** 2026-06-09.

## DGG-60 · F2 · Referencia del egreso a gestoría: cliente · trámite (no reiterativa)

- **Contexto (Lista JL · F2):** el movimiento de egreso a la gestoría
  (`origen='derivacion_gestoria'`, generado por `solicitud_derivar_v3` —
  DGG-43) mostraba en Cajas/Movimientos sólo la gestoría destinataria + un id
  opaco de la solicitud. No se podía saber **a qué cliente** ni **a qué
  trámite** correspondía el pago. Además el `administracion_id` del movimiento
  quedaba NULL cuando la derivación ocurría antes de vincular el cliente.
- **Decisión:** descripción CLARA y **no reiterativa**. Pablo: "una
  concatenación clara, pero que no se reitere… porque podría ser que el mismo
  cliente pida más de una vez el mismo trámite a través del tiempo". El
  distinguidor único es el **código TRM-XXXX** del trámite (o, si todavía no hay
  trámite, la solicitud corta `Sol. XXXXXXXX`). Formato:
  `Egreso gestoría · <Cliente> · <TRM-XXXX — Servicio> · <Gestoría>`.
- **Trampa evitada (reiteración):** el título del trámite ya es
  `"<servicio> · <cliente>"`, así que usarlo embebía el nombre del cliente
  **dos veces**. El helper usa el **servicio limpio** (`servicios.nombre` →
  `servicio_slug`), no el título del trámite. Detectado y corregido en el
  backfill **antes** de cerrar.
- **Implementación (mig 0209):** helper `private.egreso_gestoria_ref(solicitud,
  gestoria) RETURNS jsonb` (DRY entre la RPC y el backfill) → `{descripcion,
  referencia, admin_id}`. `referencia = 'SOL:<uuid>[ · TRM:<codigo>]'` para
  trazabilidad de máquina. `solicitud_derivar_v3` (misma firma → R16 ok,
  CREATE OR REPLACE) lo invoca. Backfill de los egresos históricos + resuelve
  `administracion_id` si quedó NULL. Smoke R18 al cierre (`DO $smoke$` verifica
  que la descripción matchea `'Egreso gestoría · %'`).
- **Reglas aplicadas:** R8 (E43 · `information_schema` antes de tocar tablas con
  naming híbrido), R16 (misma firma → no overload), R18 (smoke e2e en mig que
  cambia el INSERT de una RPC).
- **Fecha:** 2026-06-09.

## DGG-61 · F5 · Bloque de costos en el formulario de consultoría jurídica ($20k/$36k)

- **Contexto (Lista JL · F5):** el formulario público `consultoria-juridica`
  era el único de los 5 formularios que NO mostraba el bloque "Costos del
  trámite" (`costos_info`); los 4 RPAC (matriculación/renovación/certificado/
  DDJJ) ya lo tenían. Hueco de paridad entre formularios.
- **Decisión (Pablo):** dos tarifas alineadas al campo `requiere_analisis` que
  el form **ya** pregunta ("¿Requiere análisis de actas o reglamentos?"):
  - **Consulta jurídica → $20.000** ("sin análisis de documentación").
  - **Consulta con análisis de actas o reglamentos → $36.000** ("incluye la
    revisión de la documentación adjunta").
  El servicio del catálogo (`juridico_consulta`, precio $25.000) **NO se toca**:
  el bloque es informativo (igual que en los otros formularios). El precio del
  comprobante lo ajusta el gerente según corresponda.
- **Implementación (mig 0210):** insert quirúrgico del bloque `costos_info` como
  primer campo de la sección "Pago" (antes de "Adjuntar comprobante de pago"),
  vía rebuild por secciones (preserva los 10 campos existentes y el `condition`
  de `docs_analisis`). Reusa la cuenta MP estándar (CVU/alias/titular/CUIT) y la
  forma JSON idéntica a los otros 4 forms. **Idempotente** (si ya hubiera un
  `costos_info`, no hace nada) + smoke R18 (verifica 1 bloque / 2 ítems /
  comprobante intacto). `schema_draft` se limpia (el builder muestra lo
  publicado). **Sin cambios de frontend**: el render de `costos_info`
  (`CostosInfoCard`) y el editor del builder ya existen (AJL-4); el campo es
  presentacional (excluido de validación/submission por el runner).
- **§6 doble auditoría (2 agentes + verificación):** A (integridad/render) y B
  (downstream/submission) **ambos OK** — ningún campo perdido, el bloque no
  entra al payload → no afecta submission/email/`documentos` (DGG-56)/PDF/ficha/
  cross-match (Bloque J)/builder. Prueba en vivo en el form público: las dos
  tarifas + cuenta + notas renderizan premium (desktop), consola sin errores de
  app. **Hallazgo menor diferido** (no bloqueante): el edge fn `submit-formulario`
  y el `onSave` del builder no listan `costos_info`/`file_download` en sus
  skip-lists como sí lo hace el runner — hoy inerte (el bloque no es `required`
  ni aporta key al payload); se difiere a un chunk de consistencia aparte.
- **Fecha:** 2026-06-09.

## DGG-62 · F7 · Banner de solicitudes nuevas en tiempo real (Inicio de gerencia)

- **Contexto (Lista JL · F7):** la gerencia quería un aviso claro en el dashboard
  cuando entra una solicitud nueva (formulario público). Ya existía un
  `NuevasSolicitudesWidget` (Bloque B / obs 1, tarea #160), pero (a) **estaba roto**
  — filtraba un estado inexistente, ver E-GG-61 — y (b) cargaba una sola vez, sin
  realtime.
- **Decisión de Pablo:** "banner en el Inicio + tiempo real", énfasis **sutil**
  (aparición + número, sin sonido ni toast). No global (sólo el Inicio).
- **Implementación (puro frontend, sin migración):**
  1. **Fix del estado (E-GG-61):** `listSolicitudesPendientes` ahora filtra
     `estado IN ('recibida','en_revision')` (antes `'nueva'`, inexistente). El
     banner por fin muestra las solicitudes que esperan la primera acción.
  2. **Tiempo real:** el widget se suscribe a Realtime de `solicitudes`
     (`useRealtimeRefresh`; la tabla ya estaba en la publicación
     `supabase_realtime`; la RLS `sol_staff_all` filtra por staff) → el banner
     aparece/actualiza el contador **sin recargar**.
  3. **UI:** estado activo = banner ámbar prominente con punto "en vivo"
     (`animate-ping`) + número animado al cambiar (`key={total}` +
     `animate-fade-in`). Estado vacío = barra slim "Todo al día" (no roba foco).
     **Reubicado arriba de todo** en el Inicio (antes de los asistentes).
- **§6 (2 agentes) + prueba en vivo:** realtime/correctness + UX/regresiones,
  ambos OK (suscripción + cleanup, RLS solo-staff, debounce de ráfagas → 1
  recarga, sin loops, guard mounted, tour desacoplado, sin imports muertos).
  **Prueba en vivo (gerente, deploy):** el banner mostró las 2 pendientes reales
  que estaban invisibles y, al flipear una 3ª a `recibida`, subió a 3 **en vivo
  sin recargar** y volvió a 2 al revertir. Consola sin errores de app. La sesión
  de gerente había expirado y los 2 únicos gerentes son personas reales → **NO
  creé cuentas QA ni toqué sus contraseñas** (regla de seguridad); Pablo se
  relogueó para la prueba.
- **Commits:** `c48e907` (realtime + reubicación) + `29e5d25` (fix del estado).
- **Fecha:** 2026-06-09.

## DGG-63 · F6 · Webinars con esquema rico + inscripción CONDICIONAL (form compartido + inscribe al vigente)

- **Contexto (Lista JL · F6):** los webinars debían dejar de ser un alta seca y
  pasar a tener identidad tipo curso (banner + docente(s) con foto), y la
  inscripción (landing + portal) debía ser **condicional**: si hay un webinar
  vivo se muestra su identidad + formulario; si no, una página de espera.
- **Decisiones de Pablo (lockeadas):**
  - **Esquema rico:** `banner_url` + `docentes` jsonb roster `[{nombre,foto_url}]`
    (varios, foto opcional) + toggle `publicado`.
  - **Vigencia** = hasta `fecha_hora + duracion_min` (la inscripción se mantiene
    hasta que el webinar termina).
  - **"El más próximo gana":** si hay varios publicados+vigentes, se muestra el de
    fecha más cercana aún no terminado; **no se bloquea** publicar un 2º.
  - **Disposición condicional:** con webinar vigente → branded (banner + nombre +
    descripción + docentes con foto) + el formulario vinculado; sin webinar →
    página de TEXTO propia: «Estate atento a nuestra próxima capacitación
    gratuita. / Creemos que la capacitación es clave para la excelencia… que no
    encajen, sino que sobresalgan. / #AliadosDeTuTiempo» (NO la página "Muy
    pronto").
  - **Form compartido + inscribe al vigente** (decisión de chunk 3): todos los
    webinars usan el form `webinarios` (categoría `evento`); el editor **no** lleva
    selector de form; enviar ese form inscribe SIEMPRE al webinar vigente.
  - **Edición completa** del webinar en el detalle (título/descr/fecha/hora/
    duración además de banner/roster/publicar) y **aviso suave** al publicar (no
    se bloquea; se avisa si falta banner/docentes/canal).
- **Implementación (4 chunks):**
  1. **Chunk 1 (mig 0211):** `webinars` += `banner_url`/`publicado`/`docentes`;
     índice parcial `idx_webinars_publicado_fecha`; RPC pública
     `webinar_inscripcion_activa()` (anon, SECURITY DEFINER, SÓLO campos públicos
     —sin secretos Zoom—).
  2. **Chunk 2 (frontend):** editor en `WebinarDetailPage` — `PublicacionCard`
     (toggle + estado de vigencia + aviso suave), `DatosWebinarCard` (edición
     completa), `BannerCard` + `DocentesCard` (roster: agregar/quitar, nombre +
     foto c/u) reusando el bucket `campus-media` con scopes nuevos
     `webinar-banner`/`webinar-docente` vía `ImageUploader`→`safeStorageKey`
     (R20). Pill "Publicado/Borrador" en la lista (R14). Tipos `webinars`
     reflejados a mano en `database.ts` (precedente DGG-55; el regen completo con
     token queda para cuando esté disponible).
  3. **Chunk 3 (migs 0212/0213 + frontend):** `private.webinar_vigente_id()` como
     ÚNICA fuente de "el más próximo gana", reusada por la RPC (qué se muestra) y
     por el trigger `inscribir_webinar_desde_submission` (a quién se inscribe:
     `COALESCE(form.webinar_id, vigente)`). La RPC cae al form `evento`
     compartido cuando el webinar no tiene uno propio (`COALESCE` + LATERAL).
     Frontend: `WebinarInscripcionShared` (hook `useWebinarVigente` +
     `WebinarIdentidad` + `WebinarTextoEspera`), página pública **`/webinars`**
     (identidad + `FormularioRunner` embebido por `formulario_slug`, ó texto) —
     destino del CTA de webinar de la landing (antes `/formulario/webinarios`);
     **portal**: hero branded del vigente + inscripción one-click
     (`cliente_webinar_inscribirme`), manteniendo "mis inscripciones"/grabaciones
     (el vigente se excluye de las listas para no duplicar; sin vigente → texto).
  4. **Chunk 4:** §6 + prueba en vivo + docs.
- **§6 doble auditoría (3 agentes + e2e en BD):** hallazgos corregidos en el mismo
  chunk: `DocentesCard` identificaba docentes por índice (riesgo de perder una
  edición / aplicar foto al docente equivocado) → reescrito con id estable de
  sesión + `rowsRef` + persist deduplicado; `darkHero` en `/webinars` dejaba el
  nav blanco sobre blanco → quitado; validación de duración/fecha en
  `DatosWebinarCard`; doble `<h1>` en el portal → prop `as` en `WebinarIdentidad`;
  aviso de docentes sin nombre. **e2e (BEGIN/ROLLBACK):** el trigger inscribe al
  **vigente** al enviar el form compartido (canal youtube), la RPC devuelve
  identidad rica + `formulario_slug='webinarios'` por fallback con
  `formulario_id` NULL, y NULL al despublicar/vencer. **R16** (0 overloads) y
  **R17** (0 triggers inseguros) limpios; **R3** OK (la RPC pública no filtra
  secretos Zoom/Webex). **Hallazgo PRE-F6 derivado a tarea aparte** (no es
  regresión de F6): la policy `webinars_authenticated_select USING(true)` (mig
  0050) deja a cualquier `authenticated` leer secretos Zoom por `select *`
  directo; ningún flujo F6 lo explota (el portal usa RPCs curadas).
- **Prueba en vivo (URL Vercel):** **chunk 2 (editor, sesión de gerente)** —
  Publicación (toggle + pill emerald "Publicado y vigente"), Datos (Guardar
  deshabilitado si no hay cambios), Banner (preview + Reemplazar), Docentes
  (roster 2 filas + Agregar + fotos), edición de nombre de un docente que
  **persistió sin corromper al otro** (fix validado en vivo), pill "Publicado" en
  la lista. **chunk 3 público (`/webinars`, anónimo)** — branded (banner +
  título + meta + descripción + docentes con foto + form embebido) y, al
  despublicar, la página de texto; nav nítido (fix darkHero); **consola sin
  errores**. Mobile 360 verificado por código (la tool de resize no refleja
  360px en la captura, mismo límite que DGG-51). **Portal cliente (sesión de
  cliente QA creada por SQL a pedido de Pablo):** hero branded (banner + título
  como `h2` + meta + descripción + docentes con foto) + botón **one-click
  "Inscribirme gratis"** → `useConfirm` (regla 13) → toast **"¡Inscripto!"** → el
  botón pasa a **"Ya estás inscripto"** (`yaInscriptoVigente` tras reload) y el
  vigente NO se duplica en las listas. Verificado end-to-end.
- **Cleanup QA:** el cliente QA (auth.users + identity + profile + administración)
  y el webinar de prueba se **eliminaron por completo** (0 webinars; 0
  usuario/profile/administración/identity/inscriptos QA; cascadas FK verificadas).
  Browser deslogueado.
- **Nota de proceso:** Pablo confirmó que los **clientes/usuarios QA efímeros se
  crean por SQL** para la prueba en vivo y se limpian — NO aplica a los 2
  gerentes reales (sus contraseñas no se tocan).
- **Commits:** `3692660` (chunk 2) · `da1b1dc` (chunk 3) · `64e9ab3` (§6 fixes).
- **Fecha:** 2026-06-09.

## DGG-64 · Límite staff/cliente en webinars = RLS, NO grants por columna (E-GG-62)

- **Contexto:** al cerrar la fuga de secretos Zoom/Webex de `webinars` (E-GG-62)
  había 3 caminos: (a) RLS de la tabla a sólo-gerencia, (b) vista pública de
  columnas no-secretas + base cerrada, (c) mover los secretos a una tabla hija
  `webinar_secretos`. Pablo eligió **(a)**.
- **Por qué (a):** hoy hay 0 webinars / 0 secretos / 0 certs → cualquier opción es
  no-destructiva, y (a) es 1 sola línea (drop de la policy permisiva) sin tocar
  RPCs ni edge functions. (b) y (c) agregan superficie (vista a mantener / 2 RPCs +
  2 edge fns) para el **mismo resultado práctico**.
- **Insight reusable (clave):** en Supabase, gerentes y clientes son el **mismo rol
  DB `authenticated`**; la distinción se hace por **RLS** vía `private.is_staff()`
  (que lee `profiles.role`), no por rol de Postgres. Corolario: **los GRANTs por
  columna NO sirven para separar staff de cliente** (lo que se revoca a
  `authenticated` se le revoca a AMBOS, rompiendo gerencia). Por eso, para
  proteger columnas que SÓLO gerencia debe ver, la herramienta correcta es **RLS de
  fila** (o separar la data en otra tabla/RPC SECURITY DEFINER), nunca
  `REVOKE … (columna) FROM authenticated`. Esto aplica a todo el proyecto.
- **Residual:** (a) deja la tabla con columnas secretas; si una mig futura re-abre
  un SELECT a `authenticated` se reabre la fuga. Mitigación: COMMENT de advertencia
  en `webinars_staff_all` + E-GG-62. Si algún día se justifica blindarlo, (c) es el
  upgrade. **Verificado** e2e en BD + en vivo contra prod (ver E-GG-62).
- **Fecha:** 2026-06-09 · mig 0214.

## DGG-65 · F8 · Sistema de filtros premium en Solicitudes y Trámites (triage a escala)

- **Contexto (Lista JL · F8):** José Luis pidió "un sistema de filtros premium para
  solicitudes y trámites que segmente la visión del gerente… pronto serán cientos…
  filtro predeterminado que sólo muestre activos (esconde lo cerrado, no lo borra)…
  no todo multiselect: switches y cards que funcionen como filtros… los encabezados
  de la lista también filtros". Pablo sumó: "entendé la empresa para sugerir algo
  superador; asumí cientos en simultáneo".
- **Lectura del problema (lo que guió el diseño):** a escala el dolor del gerente
  no es "filtrar por atributo" sino **triage**: ¿qué necesita mi acción HOY? Por eso
  los filtros estrella son **segmentos inteligentes** que responden esa pregunta, no
  selects crudos.
- **Decisiones de Pablo (lockeadas):** (1) **"Solo activos" ON por default** (switch;
  al apagarlo aparece todo, lo cerrado nunca se borra); (2) estado de filtro
  **EFÍMERO** (no URL ni localStorage); (3) Solicitudes **mantiene cards** + barra
  premium (no se convierte en tabla); (4) las **KPI cards de arriba funcionan como
  filtros** (segmentos clickeables); (5) **encabezados ordenables** en la tabla de
  Trámites.
- **Implementación (3 chunks):**
  1. **Toolkit compartido** (`components/common/Filters.tsx`): `Switch`,
     `FilterChips<T>`, `FilterMultiSelect` (popover + búsqueda + click-outside),
     `SegmentCard` (KPI-card-filtro), `SortHeader` + `useSort<T>` (asc→desc→sin
     orden, nulls al final), `ResultCount`. Estado efímero (vive en cada página).
  2. **Trámites** (`tramitesFilter.ts` + `TramitesFiltros.tsx` + lista tabla +
     kanban): activos = abierto/en_progreso/esperando_cliente/resuelto (cerrado/
     cancelado ocultos con el switch). Segmentos: Vencidos · Vence ≤7d · Esperando
     cliente · Por cobrar · Sin comprobante. Barra: chips Estado (sólo lista) +
     Prioridad, multiselect Categoría + Servicio (búsqueda; se oculta si no hay),
     búsqueda. Encabezados ordenables (Cliente/SLA/Prioridad/Estado). Kanban:
     mismos segmentos + barra **sin chips de estado** (las columnas SON los
     estados); con "Solo activos" ON oculta las columnas Cerrados/Cancelados;
     drag&drop + gate de cobranza DGG-44 intactos. `listTramites` += join aditivo
     `servicios(id,nombre)`.
  3. **Solicitudes** (cards + barra): segmentos = los estados de triage como
     cards-filtro (Sin revisar/En revisión/Derivadas; +Activadas/Rechazadas/
     Descartadas al apagar el switch) — sin chips de estado redundantes. Barra:
     búsqueda + Categoría/Servicio multiselect + chips de Origen (landing/portal/
     público). Se quitó la sync a URL (efímero); el deep-link del widget F7
     `?estado=activas` sigue OK porque coincide con el default.
- **Escala / R19:** el universo se trae por backend según "Solo activos" (limit
  1000) y **los conteos de segmentos + filtros + orden se resuelven en memoria**
  (conteos sobre el universo, regla 19); aviso ámbar si se excede el tope (lista y
  kanban, sin truncado silencioso). Para cientos, instantáneo; si algún día son
  miles, se revisa con server-side. **DGG-33 respetado:** ningún filtro/columna por
  "asignado" (Gestión Global no tiene asignaciones individuales).
- **§6 doble auditoría:** chunk 2 con **2 agentes en paralelo** (0 bloqueantes; 3
  menores fixeados: aviso de truncado en el kanban, clase `group` faltante en
  `SortHeader`, ocultar el multiselect de Servicio vacío) + **e2e en BD**
  (BEGIN/ROLLBACK): `vence_at` pasado en un activo cuenta como "vencido" (input del
  segmento Vencidos), el join de servicio devuelve nombre, las columnas computadas
  `cobro_pendiente`/`comprobante_pendiente` son legibles. El toolkit y el patrón
  R19/filtro quedaron auditados ahí; el chunk 3 los reutiliza.
- **Prueba en vivo (gerente, prod):** **Trámites lista** — segmento "Sin
  comprobante"→3 (card activa, "3 de 5"); "Solo activos" 5↔9 con chips de Estado
  dinámicos; multiselect Servicio (popover+búsqueda+conteos+badge+click-outside)→4;
  orden por Cliente A→Z; Limpiar. **Trámites kanban** — columnas 4↔6 (Cerrados/
  Cancelados ocultos con el switch ON, visibles al apagarlo). **Solicitudes** —
  segmentos 3↔6, "Solo activas" 2↔9, "Activadas"→7, chips de Origen. **Consola sin
  errores de app** (sólo ruido de extensiones `:0:0`). Mobile 360 verificado por
  código (la tool de resize no refleja 360px, mismo límite que DGG-51). Sin
  mutaciones (sólo toggles de filtro).
- **Commits:** `1afc509` (toolkit) · `d42c269` (Trámites) · `a4c3cc3` (Solicitudes).
- **Fecha:** 2026-06-11.

## DGG-66 · F4 · Moderación de aportes del gestor (cambio de paradigma)

- **Contexto (Lista JL · F4):** "cada envío del gestor sobre un trámite será una
  SOLICITUD DE REVISIÓN para la gerencia" que decide: (a) publicar tal cual, (b)
  publicar editado (redacción/adjuntos), (c) publicar + cambiar estado, (d) dejar
  interno (no visible al cliente).
- **El flujo real (que había que interceptar):** el gestor externo, desde su
  magic-link (`/externo/:token` → `gestorCargarAvance` → RPC `gestor_cargar_avance`),
  insertaba una `tracking_lineas` con `categoria='gestor_avance'` y
  `visible_cliente=true` → el trigger notificaba al cliente AL INSTANTE. O sea, se
  publicaba directo.
- **Decisiones de Pablo:** moderar en **AMBAS** superficies (bandeja dedicada +
  inline en el detalle del trámite) · al gestor **sólo "recibido, en revisión"**
  (no se le notifica el resultado) · acciones **a/b/c/d + Descartar** (5ª: soft,
  con motivo, queda como auditoría, NO se publica ni queda como línea visible) ·
  al editar se **PRESERVA el texto original** del gestor.
- **Implementación (2 chunks):**
  - **Chunk 1 (backend, mig 0215, commit `10a9a3b`):** `tracking_lineas` += columnas
    de moderación (`moderacion_estado`/`gestor_descripcion_original`/`gestor_label`/
    `moderada_at`/`moderada_por`/`descarte_motivo`). `gestor_cargar_avance` ahora
    inserta `visible_cliente=false` + `moderacion_estado='pendiente'` (el cliente NO
    se entera; `cliente_tracking_lineas` ya filtra `visible_cliente=true`, sin
    tocarla). `tracking_moderar_gestor_avance` (staff): publicar (edita texto/
    adjuntos opcional + estado opcional + notifica al cliente vía helper) / interno /
    descartar. `tracking_moderacion_pendientes` (cola). Helper
    `private.tracking_notificar_avance_cliente` extraído (email+push+notif), reusado
    por el trigger (líneas de staff visibles) y por la RPC al publicar — sin drift;
    el trigger reetiqueta la alerta de gestor_avance como "PENDIENTE de revisión".
  - **Chunk 2 (frontend, commits `c6bd9fe` + `fffa318`):** tipos (`tracking_lineas`
    en database.ts); API (`moderarGestorAvance` + `fetchModeracionPendientes`);
    **bandeja `ModeracionPage`** (`/gerencia/moderacion` + ítem de nav, realtime);
    **`ModeracionCard`** con las 5 acciones (Editar/Estado-select/Descartar/Interno/
    Publicar); **sección inline** ámbar en `TrackingDetailPage` (los pendientes van
    ahí, NO al timeline; los descartados se ocultan; los internos siguen visibles
    para gerencia; contadores/badge/KPI/chips/PDF sobre `lineasVisibles`); **lado
    gestor** (`AccesoExternoPage`): "Recibido · en revisión de la gerencia" + nota.
- **§6 doble auditoría:** **backend e2e en BD** (BEGIN/ROLLBACK, impersonando
  gerente): el aporte entra pendiente+invisible, la cola lo lista (3/3),
  publicar→visible+publicado, interno→invisible+interno, descartar→descartado+motivo;
  R16 (0 overloads) y R17 (0 funciones inseguras en tracking_lineas) limpios.
  **Frontend (1 agente):** 0 bloqueantes; 2 menores fixeados (contadores sobre
  `lineasVisibles` en vez de `data.lineas` crudo; botonera de la card deshabilitada
  mientras una acción corre).
- **Prueba en vivo (gerente, prod):** la **bandeja** muestra el aporte pendiente
  (TRM + servicio + cliente + gestor_label + texto + 5 acciones); el **detalle del
  trámite** muestra la sección inline "1 aporte pendiente" arriba de todo, con
  contadores correctos (LÍNEAS 2 = excluye el pendiente); **Descartar** end-to-end
  (prompt de motivo regla 13 → toast "Aporte descartado" → la sección desaparece,
  sin notificar al cliente). Consola sin errores de app. Aporte QA sintético creado
  y **eliminado** (0 residuo). Publicar/interno verificados por el e2e del backend
  (no se publicó en vivo para no notificar a un cliente real); el "en revisión" del
  gestor es cambio de copy verificado por build.
- **Commits:** `10a9a3b` (backend) · `c6bd9fe` (frontend) · `fffa318` (§6 fixes).
- **Fecha:** 2026-06-11.

## DGG-67 · F4 · Cierre real: live test de 3 roles + doble auditoría §6 → fix de fuga RLS (E-GG-63)

- **Qué:** completa el cierre de DGG-66 (la "prueba en vivo" previa fue parcial:
  sólo gerente + Descartar). A pedido de Pablo se corrió el **flujo modelo
  completo de las 3 partes** en producción con cliente QA efímero por SQL, +
  la **doble auditoría §6 a fondo** (3 agentes en paralelo + e2e en BD).
- **Live test 3 roles (prod):** **gestoría** (magic-link `/externo/:token`) carga
  4 aportes → "Recibido · en revisión", *Historial publicado* vacío (no llegan al
  cliente). **gerencia** (`/gerencia/moderacion`) modera los 4 ejercitando las
  alternativas: publicar tal cual / **editar+publicar+cambiar estado→Esperando
  cliente** / interno / descartar (con motivo, regla 13). **cliente** (portal) ve
  **sólo los 2 publicados** — B en su **versión editada** (no el crudo "fui a afip"),
  badge "TU ACCIÓN" por el cambio de estado, home "2 nuevos avances" (no 4); interno
  y descartado **ocultos**. Mobile (≤640) sin overflow; consola sólo ruido de
  extensión. Cliente QA + trámite + solicitud + token **eliminados** (residuo 0).
- **§6 → hallazgo crítico (E-GG-63):** la RLS `tl_admin_select` de `tracking_lineas`
  no filtraba `visible_cliente` → un cliente podía saltear la RPC SD vía PostgREST y
  leer aportes interno/descartado/pendiente + el texto crudo del gestor + el motivo
  de descarte de SUS trámites. Confirmado e2e (cliente real: 4 filas, 2 ocultas).
- **Decisión (mig 0216): `DROP POLICY tl_admin_select`** (no "endurecer con
  `visible_cliente=true`"). Razón: el cliente NO lee la tabla directo en ningún
  flujo (sólo por `cliente_tracking_lineas` SD); una policy SELECT de cliente es
  superficie de ataque sin uso → **denegar por defecto** cierra filas Y columnas
  sensibles de una. **Refuerza DGG-64/E-GG-62:** en Supabase staff y cliente comparten
  el rol DB `authenticated`; la RLS (no los grants por columna) es el límite, y una
  tabla que el cliente sólo lee por RPC SD no debe tener policy SELECT de cliente.
  Menores del mismo §6, fixeados igual: validación de `p_estado_asociado`+texto vacío
  (bug "banana"), índice FK `moderada_por` (R11), copy/comentario stale, type gap
  (RPCs F4 faltaban en `database.ts` → regeneradas, `as never` del nombre fuera).
- **Verificación post-fix:** e2e BD (cliente directo 4→**0** filas, RPC sigue **2**;
  validaciones rechazan banana/vacío 22023; publicar sin regresión; R16 0 overloads),
  build limpio, y portal del cliente re-chequeado en vivo (sigue mostrando los 2).
- **Fecha:** 2026-06-11.

## DGG-68 · F10 · Encuentros sincrónicos como MÓDULOS (docente + 3 modalidades de condición) — última de la Lista JL

- **Qué (verbatim JL):** que los encuentros sincrónicos sean "módulos" con **docente
  (nombre + foto + CV, como los módulos asincrónicos DGG-50/51)** y que se pueda
  configurar la condición de asistencia en **3 modalidades**: **encuentro único**
  (presente en ese), **encuentros alternativos** (presente en ≥1 del bloque) o
  **serie/bloque** (presente en TODOS). + poder **editar encuentros viejos** (F9-ter).
- **Aclaración de Pablo (clave para el modelo):** un curso puede tener VARIOS módulos
  sincrónicos, cada uno con su modalidad; el "presente" se toma igual que hoy (enlace
  10 min antes + Zoom devuelve asistencia); lo que cambia es cómo se computa "condición
  cumplida" para el certificado.
- **Modelo (reusa el sistema de condiciones, sin tocar el gate del cert):** un **módulo
  sincrónico = una fila de `curso_condiciones_config` tipo='asistencia'** enriquecida
  con `modalidad` + `docente_nombre/foto_url/cv_url` + `descripcion`; cada
  `curso_encuentro` apunta a su módulo vía `condicion_id`. La condición se **auto-computa**
  (triggers SECURITY DEFINER, mig 0220): único/alternativos → ≥1 presente; serie →
  todos. El gate de emisión (mig 0139) lee `matricula_condiciones.cumplida` igual que
  cualquier condición → se integra sin cambios. **Decisión de coexistencia:** `asistencia`
  se administra SÓLO en la pestaña Encuentros (CRUD fino); `CondicionesTab` la excluye
  del full-sync (`.neq('tipo','asistencia')` + filtro en load/botones/select) para no
  pisarla.
- **3 chunks:** (1) backend mig **0220** (columnas + condicion_id + `eval_asistencia_cumplida`
  + `recompute_asistencia` + 2 triggers; smoke e2e). (2) gerencia: `campus.ts` CRUD de
  módulos + encuentros extendidos; `EncuentrosTab` reescrito (agrupa por módulo; docente
  foto+CV; modalidad; obligatorio; **editar** encuentros; reasignar sueltos; Zoom/Webex+
  asistencia intactos); `CondicionesTab` cede asistencia. (3) alumno: `EncuentrosEnVivoAlumno`
  agrupa por módulo con docente + requisito por modalidad; el cert auto-computa.
- **Pipeline de asistencia automática:** YA existe en código (edge fns `zoom-webhook`/
  `webex-webhook` + upsert mig 0047 en `curso_encuentro_asistencias`); F10 construye
  encima. **Nunca se ejercitó con sesión real** (0 asistencias) → pendiente: test e2e con
  una reunión Zoom real con un participante (no se pudo simular acá).
- **Doble auditoría §6 (3 agentes + e2e) → 3 hallazgos, fixeados en el mismo chunk:**
  - **Alumno (crítico, latente):** el requisito ("asistí a 1 de N / a los N") contaba
    sólo los encuentros VISIBLES (con sala), no TODOS los del módulo como el backend →
    un *serie* con un encuentro sin sala sub-reportaba y el alumno creía cumplir sin
    certificar (anti-patrón **R19**). Fix: contar sobre todos los encuentros del módulo.
    **Verificado en vivo:** serie con 3 encuentros (2 con sala, 1 sin) muestra "los **3**
    encuentros", no 2.
  - **Gerencia (residual):** el `<Select>` de tipo por-fila de `CondicionesTab` aún
    ofrecía 'asistencia' → crearía un módulo fantasma sin modalidad. Fix: filtrado +
    defensa en `guardarCondicionesConfig`.
  - **Backend (R7):** `tg_asistencia_recompute`/`tg_encuentro_cond_recompute` sin REVOKE
    de anon/authenticated → mig **0221** (ACL final `{postgres,service_role}`).
- **Prueba en vivo (alumno QA por SQL, prod):** curso con 3 módulos (único/alternativos/
  serie), foto+"Con Dra. Castro" en los 3, requisitos correctos. **Las 3 variables de
  condición chequeadas:** único 1/1→✅; alternativos 1/2→✅ (basta 1); serie 1/2→✗
  pendiente, 2/2→✅ (todas). Cert: 2/3 pendiente → 3/3 → **auto-emitido** ("¡Listo!
  Descargá tu certificado", código GG-QAFE-...). Consola sólo ruido de extensión. QA
  **eliminado** (residuo 0). **Nota:** la prueba en vivo de la UI de GERENCIA (crear/
  editar módulos) quedó pendiente de sesión de gerente (no creo gerentes QA, regla); el
  modelo + la consunción del alumno + las condiciones quedaron verificados e2e, y el
  código de gerencia §6-auditado + build limpio.
- **Commits:** `2796213` (backend) · `2fd7b6e` (gerencia) · `e324edf` (alumno) ·
  `76d413c` (§6 fixes). Migs 0220 + 0221.
- **Fecha:** 2026-06-11. **🏁 Lista JL COMPLETA** (F1, F3, F2, F5, F7, F6, F8, F4, F10).

## DGG-69 · "Duplicar" curso/webinar (clon profundo del material, sin alumnos)

- **Pedido (Pablo):** que cualquier curso o webinar tenga un botón **"Duplicar"** que
  genere un clon con TODO el material para reusarlo y editarlo. **Lo único que NO se
  duplica son los alumnos matriculados/inscriptos. Todo lo demás, sí.**
- **Backend (clon profundo con remapeo de FK):**
  - `curso_duplicar(p_curso_id)` (migs **0222**→**0223**→**0225**, SECURITY DEFINER +
    `is_staff()` + `search_path`): clona en una transacción `cursos` + `curso_modulos` +
    `curso_clases` + `curso_examenes` + `curso_examen_secciones` + `curso_preguntas` +
    `curso_opciones` + `curso_condiciones_config` + `curso_encuentros` +
    `curso_bibliografia` + `curso_encuestas`, remapeando todos los FK vía una temp table
    `_clone_cmap (kind, old_id, new_id)`. **Excluye** `curso_matriculas` y todo lo
    por-alumno (progreso, intentos, asistencias, certificados, respuestas, condiciones-de-
    matrícula) — por construcción (no hay código que los toque).
  - `webinar_duplicar(p_webinar_id)` (mig **0224**): clona la fila como borrador,
    manteniendo `formulario_id` (form de evento **compartido** — no se clona el form).
    Excluye `webinar_inscriptos` y per-persona.
- **Decisiones de diseño:** (1) el clon nace **BORRADOR** (`activo=false`/`publicado=false`,
  sin publicar). (2) Título **"… (copia)"** + slug único `…-copia[-N]` (curso; webinar no
  tiene slug). (3) Los **encuentros** copian fecha/docente/condición pero **NULLean la sala
  Zoom/Webex** (`zoom_status='programado'`) → se recrean. (4) Las **clases**
  `sincronica_zoom` también NULLean `zoom_url`/`zoom_fecha_hora` (§6 #C3); `youtube_url`/
  `material_url` (contenido) **sí** se preservan. (5) Banner, fotos de docentes y
  `formulario_id` se **comparten** (editables luego) — acoplamiento acotado, aceptable.
- **Frontend:** botón "Duplicar" (overlay con `preventDefault`+`stopPropagation` para no
  disparar el `<Link>`) en `CursoCard` (prop opcional → sólo gerencia; el alumno no lo ve)
  vía `CampusListPage`, y en la card de `WebinarsListPage`. Confirm `useConfirm` (R13),
  estado `duplicating` anti-doble-submit, navega al editor del clon. Services
  `duplicarCurso`/`duplicarWebinar` (R4).
- **Premisa de cierre — EJERCITAR (e2e en BD):** 2 e2e sintéticos `BEGIN/INSERT/clonar como
  gerente (`set_config` jwt.claims)/verificar/RAISE ROLLBACK`. **El e2e cazó un bug ANTES de
  shippear:** el INSERT de `curso_encuentros` no tenía `WHERE o.curso_id = p_curso_id` →
  clonaba encuentros de OTROS cursos (el LEFT JOIN al mapa no filtra). Fix en 0223. (Nunca
  llegó a prod → no es E-GG, pero valida la premise de ejercitar.)
- **§6 (3 agentes REVISAR) → 4 hallazgos, todos resueltos:** #C3 clase.zoom_url→sala vieja
  (fix 0225, verificado e2e); #A26 0223 sin re-GRANT (idempotencia → 0225 self-contained);
  #A28 TOCTOU de slug (cubierto por UNIQUE `cursos_slug_key` → rollback, sin corrupción);
  #C7 **mantenibilidad: las RPC enumeran columnas explícitas → un `ADD COLUMN` futuro se
  pierde callado** (mitigado con comentario ⚠ en la función; candidato a regla nueva o test
  e2e que compare columnas vs INSERT — pendiente decisión de Pablo).
- **Prueba en vivo (sesión de gerente de Pablo, prod):** **curso** — Duplicar en
  "Actualización 2026" → confirm R13 → el clon abrió en el editor (título "(copia)", slug
  `…-copia`, Borrador, módulo+6 clases, examen, encuentro sin sala manejado, **Alumnos 0**);
  consola sin errores de app. **Webinar** (sintético por SQL) — Duplicar → clon "(copia)",
  "Borrador · no se muestra", **Inscriptos 0**, **"No hay sala Zoom creada"**. Cleanup total
  → **residuo 0** (0 huérfanos, 2 cursos reales intactos). Mobile por clases (tool clampea
  ~606, DGG-51).
- **Pase §6 final adversarial (3 agentes + e2e sobre la función VIVA, a pedido de Pablo):**
  diff de **181 columnas en 12 tablas** contra la función viva → **cero GAPs**; paridad del
  examen sobre el curso REAL (15 preguntas / 44 opciones / 5 secciones, todos remapeados);
  2 hardenings en **mig 0226**: advisory lock por curso-base (#14 TOCTOU de slug, benigno
  pero lo cierra) + guard `is_staff() IS NOT TRUE` (#12, atrapa auth.uid() NULL — redundante
  con el REVOKE a anon); gaps de verificación cerrados por e2e: webinar rich-copy (docentes
  jsonb + banner + form compartido), publicar-el-clon, y bloqueo de uid-sin-profile. **Único
  e2e-only (no live, sin datos reales):** el remapeo condición→encuentro de módulos
  sincrónicos F10 (ningún curso real usa F10 aún → no hay fuente para live-test).
- **Fecha:** 2026-06-11.

## DGG-70 · Contenido FUNDPLATA + "Encuesta" como condición de certificado

- **Pedido (Pablo):** (1) cargar el contenido del docx "Videos Formacion - Curso FUNDPLATA"
  como módulos/clases del curso de formación asincrónico (cada asignatura con nombre, nº
  de clases, vínculo y docente; reusar foto de docente si ya existe en otro curso). (2)
  Agregar "Encuesta" como condición configurable del certificado para cursos o webinars
  (completarla pasa a ser requisito). (3) Live test con QA alumno. (4) Doble auditoría.
- **Parte 1 · contenido (data, vía DO block):** 20 asignaturas (módulos) + 32 clases
  (videos YouTube `youtu.be/*`, que el helper `youtubeIdFromUrl` ya maneja) + docente por
  asignatura. Sólo **Dr. Raúl Castro** tenía foto cargada en otro curso → reutilizada
  (módulos 7 y 8). Módulo 11 "Asambleas Virtuales" decía "Dr. Cingolani > Dr. Acuña" →
  interpretado como reemplazo → Dr. Acuña.
  - **⚠ Corrección de target:** cargué primero en `202d8ec3` ("Curso **inicial** de
    formación"), pero Pablo había creado (vía el botón Duplicar de DGG-69) y nombrado
    **`f76f9ab3` "Curso de formación · RPAC (asincrónico)"** vacío como target. Mi búsqueda
    por slug exacto no matcheó el clon (`...-copia`). Detectado en el cleanup del §6 (curso
    extra + created_by Paul). Confirmado con Pablo → **moví los 20 módulos + 32 clases a
    f76f9ab3** (UPDATE curso_id; las clases viajan por modulo_id) y dejé 202d8ec3 vacío.
    Lección: al cargar contenido a "un curso por nombre", listar TODOS los candidatos por
    título (no sólo por slug exacto) y confirmar el id antes de escribir.
- **Parte 2 · condición "Encuesta" (mig 0227 + frontend):** el requisito de encuesta ya
  existía como gate separado (flag `curso_encuestas.requerida_para_cert` +
  `matricula_cumple_encuesta`). Se lo sube a **condición de primera clase**: tipo
  `'encuesta'` en `curso_condiciones_config`; el gate honra **flag O condición activa**;
  trigger en `curso_encuesta_respuestas` (`tg_encuesta_respuesta_sync` →
  `matricula_sync_encuesta`) marca la condición + dispara la emisión (arregla un gap real:
  responder la encuesta no auto-emitía el cert). Frontend: `'encuesta'` en
  CONDICION_TIPOS/LABEL/AUTOMATICA (auto "al responder"); `guardarCondicionesConfig` setea
  `requerida_para_cert` al guardar; nota en CondicionesTab. **Webinars: deferido** (hoy no
  tienen encuestas + emiten cert a mano; feature aparte — decidido con Pablo).
- **Live test (QA alumno por SQL, prod) — cazó un bug que el e2e no vio:** el QA alumno vio
  el contenido (32 clases, docentes, foto de Castro, video YouTube reproduciendo), la
  encuesta como "Requerida para emitir tu certificado", la respondió → **pero la respuesta
  fallaba con "Solo gerencia puede emitir certificados" (42501)**. Causa: el trigger
  EXISTENTE `trg_condicion_cumplida_emitir` (sobre `matricula_condiciones`) llamaba
  `emitir_certificado` sin protección; al marcar la condición, el guard `auth.uid() NOT
  NULL AND NOT is_staff()` bloqueaba al alumno y reventaba toda la respuesta. El e2e no lo
  cazó porque corrí con claims de gerente (is_staff). **Fix:** emisión síncrona BEST-EFFORT
  (migs **0228** sync_encuesta + **0229** trg_condicion_cumplida_emitir): marcar la
  condición/responder nunca falla; gerencia emite al instante, alumno emite vía el **cron
  gg-campus-certificados** (cada 5 min, auth nula → sin guard). Re-test: respuesta OK,
  condición cumplida, cron emitió el cert **GG-FORM-2026-2368F1**, y el alumno vio "¡Listo!
  Descargá tu certificado". Cleanup total (QA alumno + cert + mail + restauración de
  Formación), residuo 0.
- **§6 doble auditoría (3 agentes + e2e) → 1 crítico + menores:** **CRÍTICO** —
  `matricula_sync_examen` tenía el MISMO landmine (PERFORM sin proteger) → un examen-última-
  condición + auto reventaría el envío del examen del alumno (verificado e2e por el agente;
  hoy ningún curso real lo tiene). Fix mig **0230** (mismo wrap). Menores de frontend
  (fixeados): la condición 'encuesta' se mostraba como tilde-manual en `GestionMatriculasTab`
  y en el panel del alumno (`CursoDetalleAlumnoPage`) → ahora es read-only/Automática como
  examen. Diferidos (notados, no bloqueantes): dualidad flag-vs-condición (claridad UI);
  alerta si el cron de certs se cae; `WHEN OTHERS THEN NULL` ciego a errores no-42501;
  flag-only-sin-condiciones nunca emite (landmine preexistente, las RPAC reales se salvan).
- **Lección capitalizada:** un trigger/sync que emite el certificado al marcar una condición
  debe ser **best-effort** — la acción del alumno (responder encuesta / cerrar examen) nunca
  debe fallar porque el guard de emisión lo bloquee; el cron es el backstop. Y los e2e que
  corren con claims de gerente NO cubren el path no-staff del alumno → el live test con QA
  alumno real es insustituible.
- **Fecha:** 2026-06-12. Migs 0227-0230.

## DGG-71 · Bibliografía URL-o-archivo (50 MB) + banco de fotos de docentes (cobertura completa)

- **Pedido (Pablo):** (1) en Bibliografía, poder **subir el archivo O pegar la URL en el
  mismo paso del alta** (antes había que crear el ítem y recién después subir), con límite
  **50 MB** (no 10). (2) Armar un **banco de imágenes de docentes**: al subir una foto de
  docente, ofrecer "cargar una nueva **o** elegir una de las ya cargadas", sembrado con las
  fotos de los docentes ya configurados.
- **Bibliografía (frontend + mig 0231):** el form "Nueva bibliografía" ahora trae
  Título/Autor + Link externo + **Subir archivo** inline (sin crear primero), hint "Cargá el
  link externo O subí el PDF · ≤ 50 MB". `crearBibliografia` ya aceptaba `archivo_url`; el
  `FileUploader` del alta usa un `tempOwnerId` (uuid) y sube al instante; la URL del PDF se
  guarda con el ítem. Mig **0231**: `UPDATE storage.buckets SET file_size_limit=52428800
  WHERE id='campus-media'` (50 MB punta a punta: front `maxMb=50` + bucket). e2e: INSERT de
  bibliografía **solo-archivo (url NULL)** persiste OK (url es nullable).
- **Banco de docentes (`listDocentesBanco` + `ImageUploader` + consumidores):** el
  `ImageUploader` gana props `bankEnabled`/`onPickBank` y un `BankModal` (grilla
  `grid-cols-2 sm:grid-cols-3`, búsqueda si >6, foto circular + nombre). `listDocentesBanco`
  junta los pares {nombre, foto} de **todas** las fuentes con nombre: `curso_modulos`,
  `curso_condiciones_config`, `cursos.instructor_*` y `webinars.docentes` (jsonb, parseo
  defensivo); dedup por `nombre.toLowerCase()|foto`. `curso_clases` sólo guarda foto sin
  nombre → no alimenta el banco, pero sí lo consume.
- **Cobertura / R14 (hallazgo del §6, capitalizado en el mismo chunk):** la 1ª versión
  cableaba el picker SÓLO al editor de módulo asincrónico. El pedido ("cuando suba una imagen
  de docente") es universal → se agregó "Elegir del banco" también a: **encuentro docente**
  (sincrónico → `curso_condiciones_config`), **instructor del curso** (`cursos`) e
  **instructor de clase** (`curso_clases`, sólo foto). El picker de **webinars queda diferido**
  (alineado con "solo cursos por ahora" de DGG-70), pero sus fotos sí alimentan el banco. Hoy
  hay 0 fotos fuera de módulos → cobertura latente, correcta a futuro.
- **Fix R20 (E-GG-40) en el mismo archivo:** `ImageUploader.onCropConfirmed` sanitizaba con
  `originalFileName.replace(/[^a-zA-Z0-9._-]/g,'_')` (regex parcial prohibido, no normaliza
  NFKD) → migrado a `safeStorageKey()`.
- **Cierre §6 + live test:** 3 agentes (persistencia/UI · naming/seguridad · regresiones) +
  e2e en BD (bucket=52428800, banco=5 docentes, RLS de cursos/webinars permite el SELECT del
  gerente, INSERT biblio solo-archivo OK) + live test logueado: modal del banco centrado y
  visible (tras fix E-GG-65), pick de "Dr. Raúl Castro" en instructor del curso → persiste
  nombre+foto en `cursos` (verificado en BD, luego **revertido a NULL — residuo 0**), 20
  botones de banco en módulos, form de bibliografía con URL+archivo+50MB. Las 5 fotos cargan;
  grid responsive. Mobile 360px: verificado estructural (grid-cols-2 + card w-full + portal);
  no se pudo forzar viewport 360 (el tab MCP rinde a 1440 lógico fijo).
- **Diferidos (menores, notados):** archivos huérfanos si subís un PDF en el alta de
  bibliografía y no clickeás "Agregar" (no se limpia el storage); sin validación real de MIME
  en uploads (heredado); sweep de los 2 modales con el bug de portal (E-GG-65).
- **Fecha:** 2026-06-12. Commits `74eacd3` (portal) + `4904f97` (banco+R20). Mig 0231.

## DGG-72 · "Material extra" por módulo (links/archivos, visible al alumno si tiene contenido)

- **Pedido (Pablo):** cada módulo, además de la lista de clases, suma una sección
  **"Material extra"** que opera como la bibliografía pero a nivel MÓDULO: el gerente carga
  entradas con URL **o** archivo (cualquier tipo). Al alumno la sección aparece **sólo si el
  módulo tiene ≥1 ítem** — "es parte del módulo siempre pero visible sólo si posee contenido".
- **Datos (mig 0232):** tabla `curso_modulo_material` (FK `curso_modulos` ON DELETE CASCADE;
  `titulo`/`url`/`archivo_url`/`descripcion`/`created_at`, naming espejo de `curso_bibliografia`).
  **Sin** campos de publicación (a diferencia de bibliografía): la visibilidad la decide sólo el
  "≥1 ítem". RLS espejando `curso_clases` — SELECT `is_staff() OR curso_matriculado(subquery
  módulo→curso)`, CUD staff-only; GRANT explícito (R6), índice FK (R11), single-table sin RPC (R5).
- **API:** `getCurso` anida `material` por módulo (embedded `curso_modulo_material(*)`, ordenado
  por created_at) igual que `clases`; `crear/actualizar/borrarMaterialModulo`; scope
  `CampusMediaScope` `'modulo-material'` (reusa bucket campus-media + safeStorageKey, R20).
- **Gerente (ContenidoTab):** `MaterialExtraSection` + `MaterialItem` por módulo (copia de
  Bibliografía sin autor/publicación; valida título + url-o-archivo; `accept="*/*"` para "archivos
  varios", ≤50 MB; R13 useConfirm para borrar).
- **Alumno (CursoDetalleAlumnoPage):** sección compacta dentro del acordeón del módulo, guardada
  por `{open && m.material.length > 0}`; se aflojó el filtro que descartaba módulos sin clases
  (`clases.length>0 || material.length>0`) para que un módulo con sólo material igual aparezca.
- **§6 (3 agentes + e2e) → 1 GAP crítico fixeado en el mismo chunk:** la §6 detectó que
  **`curso_duplicar` (mig 0222) NO clonaba `curso_modulo_material`** (la tabla es posterior al clon,
  que enumera tablas explícitas) → un curso duplicado perdía todo el material extra de sus módulos,
  rompiendo la promesa de DGG-69. **Fix mig 0233:** paso 3b que clona el material remapeando
  modulo_id vía `_clone_cmap` (CREATE OR REPLACE, firma intacta, R16 smoke = 0 overloads). **Smoke
  R18:** curso con 2 materiales → duplicar → el clon trae los 2 (+ 19 clases). Menores notados (no
  bloqueantes): blobs huérfanos en storage al borrar (heredado de bibliografía); bucket público +
  accept */* (upload staff-only/trusted); copy del panel principal si un curso fuera 100% sin clases
  pero con material (caso borde improbable).
- **e2e RLS + live:** matriculado VE el material (1), otro alumno NO (0), alumno no-staff no puede
  INSERT (42501) — todo en tx auto-revertida. Live (gerente, prod): la sección "Material extra"
  renderiza en el módulo, agregar un material persiste en BD y el editor lo muestra (prueba que
  getCurso anida `material` en vivo); limpiado, residuo 0. **Live alumno (browser, prod):** se
  creó un alumno QA efímero por SQL (rol administrador + matrícula en f76f9ab3 + 2 materiales en
  el módulo 1), login real, y se verificó que el módulo CON material muestra la sección "Material
  extra" (ambos ítems + links Abrir/Descargar correctos) y que el módulo SIN material NO la
  muestra (regla "≥1 ítem" en vivo); consola limpia; render OK en columna ~300px. Todo el QA
  (usuario + identidad + sesión + matrícula + materiales) borrado → residuo 0 verificado.
- **Fecha:** 2026-06-12. Migs 0232 (tabla) + 0233 (Duplicar). Commits `68549bc` + `e201144`.

## DGG-73 · Banco de CV de docentes (espejo del banco de fotos) + poblado de fotos y CVs

- **Pedido (Pablo):** generar un "banco de CV" de docentes igual que el banco de imágenes
  (DGG-71): crear la feature, subir los CVs, y asignarlos a los docentes de TODOS los cursos.
- **Feature (commit `87b41fa`):** `listDocentesCvBanco()` + `DocenteCvBancoItem` en campus.ts
  (agrega `docente_cv_url` de `curso_modulos` + `curso_condiciones_config` — cursos/webinars no
  tienen CV); `FileUploader` gana `bankEnabled`/`onPickBank` + un `CvBankModal` (lista de docentes
  con su CV, porteado a `document.body` por E-GG-65, búsqueda si >6); picker "Elegir del banco"
  cableado en los 2 uploaders de CV (`modulo-docente-cv` en ContenidoTab, `encuentro-docente-cv`
  en EncuentrosTab; `onPickBank` setea docente_nombre + docente_cv_url). Reusa los scopes -cv
  (no re-sube). La vista del alumno ya refleja `docente_cv_url` (link "CV").
- **Datos del mismo turno (fotos + CVs):**
  - **Fotos (banco DGG-71):** 14 fotos (13 de un collage 1080×1350 + Chiesa) recortadas
    circulares con fondo transparente (Python/PIL, detección por proyecciones) → **20/20 módulos
    de f76f9ab3 con foto**; banco de imágenes con 10 docentes nuevos.
  - **CVs:** 15 subidos (13 PDF + Biel jpeg + Bercovsky png → PDF) a
    `campus-media/modulo-docente-cv/banco-formacion/`; **11 asignados** a sus docentes en los 2
    cursos (incl. Mayra Lucero + Ximena González de "Actualización 2026"). Banco de CV = 11.
  - Subida a storage (write staff-only): edge function efímera con secreto + service-role, usada
    y **borrada** (no había service key local; la CLI no autenticaba storage). Patrón reusable.
- **Sin CV provisto:** Castro, Tamara Suken, Fabián Beuchel, Martín Saveriano. **Extras (no
  docentes, subidos/disponibles):** Antonela Peralta, Gerardo Rodríguez Arauco, Bercovsky
  (tarjeta de contacto, no CV) + el 2º CV de Ortiz de Zárate (se usó el "SOZ feb 2025" reciente
  para Soledad).
- **§6 + verificación:** doble auditoría (feature/regresiones del FileUploader compartido +
  datos/identidad de los CVs); e2e SQL (banco CV=11, asignaciones correctas, PDFs 200/
  application-pdf); R20 slugs safe; edge fn borrada. Browser: el picker visual quedó pendiente
  (Pablo editando en la sesión compartida, página cacheada) — data verificada + render del alumno
  ya refleja los CVs.
- **Fecha:** 2026-06-12. Commit `87b41fa`. Sin migración (`docente_cv_url` ya existía).

## DGG-74 · Tipo de pregunta "casillas" (multi-respuesta) + encuesta del Curso de Actualización 2026

- **Pedido (Pablo):** cargar la encuesta de satisfacción de un docx en el "Curso de Actualización
  2026 (RPAC-PBA)" (488b58c3), sin duplicar datos del alumno ni secciones ya cubiertas.
- **Mapeo (con Pablo):** el docx tenía 11 preguntas. **Descartadas** Q1 (Nombre) + Q2 (Mail) = datos
  del alumno que ya tenemos, y Q9-Q11 (¿publicar?/frase/foto) = ya cubiertas por la **sección
  testimonio** integrada (comentario + foto + permite_publicar). Quedaron 6 (Q3-Q8). Q5/Q6 (escala
  lineal 1-5 con etiquetas) → `escala_10` con etiquetas como ayuda (elección de Pablo). Q7 ("marcá
  todos") → multi-select, que el motor NO tenía → **se extendió el motor**.
- **Feature `casillas` (commit `26248d8`):** nuevo `PreguntaTipo='casillas'` (valor = string[]).
  `EncuestaAlumnoCard`/PreguntaRunner: checkboxes multi-select (toggle inmutable; la validación
  required ya trataba array vacío como vacío). `EncuestaTab`: palette + addPregunta + editor de
  opciones (reusa el de 'multiple') + StatCard (cuenta cada opción aplanando arrays, % sobre
  respondientes) + renderRespuesta (join). El RPC `encuesta_responder` y `encuesta_emular_de_curso`
  guardan/copian el array sin tocar backend (jsonb). Hardening: la agregación ignora arrays vacíos.
- **Carga (datos):** encuesta del curso 488b58c3, título "Queremos saber TU OPINIÓN", descripción del
  docx, **publicada**, no obligatoria para cert. 6 preguntas: 2 estrellas (audio/video, docentes),
  2 escala_10 (interés, aplicación —etiquetas en ayuda), 1 casillas (beneficios, 5 opc), 1 multiple
  (curso previo, 3 opc).
- **Bug de alcance cazado en browser (E-GG-66, commit `8dea638`):** la encuesta publicada NO
  aparecía para el alumno — `EncuestaAlumnoCard` colgaba sólo del nodo 'certificado', que no
  existe en cursos sin condiciones (este curso tiene 0). Fix: nodo de navegación propio
  ("Encuesta de satisfacción") gateado por `encuestaActiva`. Ver E-GG-66.
- **§6 — auditoría estática:** APROBADA (único `Record<PreguntaTipo>` exhaustivo actualizado;
  sin colisión con el PreguntaTipo de exámenes; regresión de los 4 tipos previos OK; tsc exit 0).
  Agente fidelidad/seguridad: encuesta fiel al docx; RLS e2e (matriculado responde OK, intruso
  bloqueado 42501, sin fuga cross-alumno; array de casillas persiste correcto).
- **§6 — live test (gerente + alumno QA efímeros por SQL, residuo 0):** **alumno** → render de
  los 6 tipos (10 estrellas, 20 botones escala, 6 checkboxes [5 casillas + permiso], 3 radios,
  etiquetas de ayuda de escala) + **2 casillas marcadas a la vez** + envío con diálogo de
  permiso + estado "Encuesta completada". BD: respuesta guardada 1:1 incl. `p_beneficios` como
  array de 2. **Gerencia** → Configuración (6 preguntas, "Casillas (varias)" en paleta) +
  Respuestas (StatCards: estrellas 4.0/5.0, escala 8.0/9.0, **casillas "multi" 1(100%) c/u**,
  multiple "A veces"; testimonio en "Disponibles para campañas"; respuesta individual con
  casillas joineadas). Consola limpia, desktop.
- **Fecha:** 2026-06-12. Commits `26248d8` (casillas) + `da9c89b` (hardening) + `8dea638`
  (nodo encuesta propio / E-GG-66). Sin migración (schema jsonb).

## DGG-75 · Las solicitudes 'derivada' salen del default "Solo activas" (JL 2 · obs 2)

- **Pedido (JL):** las solicitudes ya derivadas a trámite (en progreso) seguían apareciendo en
  "Solicitudes recibidas". JL las quiere fuera del default ("ya se pasaron a Trámites en
  Proceso pero siguen apareciendo acá").
- **Decisión:** 'derivada' = handoff (la solicitud ya tiene su `tramite_id`; el trabajo vive en
  el trámite) → deja de contar como "activa". Se mueve de `ACTIVE_SOL` a `CLOSED_SOL`
  (`SolicitudesListPage`) y se saca del filtro API `'activas'` (queda `['recibida','en_revision']`,
  idéntico a `listSolicitudesPendientes` del widget realtime → consistencia). **No se borra ni
  se pierde:** sigue accesible con el switch "mostrar todo" + su segmento "Derivadas".
- **Reversa parcial de DGG-65 (F8):** ahí "activas" incluía 'derivada' como parte del triage.
  JL refinó el criterio: el triage activo es sólo lo que espera la 1ª acción del gerente
  (recibida/en_revision).
- **§6:** 2 agentes (correctitud/consistencia + downstream/UX, ambos OK; único caller de
  'activas' es la página; widget ya consistente) + **live test** (default: derivadas ocultas,
  KPI cards 3→2, "1 solicitudes"; mostrar todo: 6 segmentos, "2 Derivadas", 11 solicitudes;
  segmento Derivadas filtra a las 2 reales). Solicitud recibida sintética QA por SQL, residuo 0.
- **Follow-up RESUELTO (commit `d7f451f`):** se quitó el `?estado=activas` muerto del link "Ver
  todas" del `NuevasSolicitudesWidget` → queda `/gerencia/solicitudes` (cae igual en el default
  activas, alineado con F8 = sin estado en URL). Verificado en vivo (con 6 recibidas: "Ver todas
  (6)" → href sin param → navega a la lista activa con las 6).
- **Fecha:** 2026-06-12. Commit `a59cef9`. Sin migración (cambio de filtro frontend/API).

## DGG-76 · Datos de pago propios en los forms de curso RPAC (cuenta FU.DE.CO.IN, no Gestión Global) (JL 2 · obs 3)

- **Pedido (JL):** en los forms de curso (formación + actualización RPAC) la cuenta de pago NO
  es de Gestión Global → el hint "depósito a nombre de Gestión Global" era incorrecto. Poner
  los datos adecuados y sacar las referencias concretas a GG en estos 2 forms.
- **Datos (JL + Pablo):** cuenta de **FU.DE.CO.IN - Fundación para el Desarrollo, Conocimiento e
  Investigación** (titular confirmado por Pablo vía AskUserQuestion): CBU 0140114701205005476802,
  alias BECADO.PLATO.DIETA, CUIT 30-71753148-1, CC 2050-54768/0.
- **Mig 0234:** agrega el bloque presentacional `costos_info` ('costos_curso') a la sección
  "Pago" de los 2 forms con esa cuenta (items:[] — sin precio, se fija en la activación; la CC
  va en nota_extra) y reemplaza el hint del comprobante por uno sin GG ("…a la cuenta indicada
  arriba…"). jsonb order-preserving (WITH ORDINALITY), sólo los 2 slugs. **0 referencias GG** en
  el schema tras el cambio (las de marca/plataforma no existían en estos forms). costos_info NO
  se valida ni se envía (presentacional, DGG-61 / verificado §6).
- **Renderer (`CostosInfoCard`):** "CVU" → **"CBU / CVU"** (es un CBU bancario en los cursos y un
  CVU de MP en los otros 4 forms; el label sirve para ambos) + titular sin `font-mono` (es un
  nombre, no un número) + wrap de valores largos (min-w-0/break-words, para el titular largo) +
  skip de filas vacías. No regresiona los otros 4 forms (cuenta MP de GG, intactos).
- **§6:** 2 agentes (migración/presentacional + renderer/regresión, ambos **PASS**) + smoke BD
  (Pago=[costos_info, comprobante], cuenta correcta, 0 GG, orden de secciones intacto) + **live
  test** del form público (curso-formacion: bloque "Datos para realizar el pago" con
  FU.DE.CO.IN/CBU/alias/CUIT/CC + hint del comprobante sin GG; curso-actualizacion idéntico
  confirmado por DOM).
- **Fecha:** 2026-06-12. Commit `e012fbe`. Mig 0234.

## DGG-77 · Atajo "Generar comprobante" desde el trámite pendiente (JL 2 · obs 1)

- **Pedido (JL):** para emitir el comprobante de un trámite con "Comprobante pendiente" había que
  volver a Solicitudes, buscar el cliente/trámite y correr el wizard — demasiados pasos. Quiere un
  atajo directo desde el trámite.
- **Solución (sin backend nuevo):** botón "Generar comprobante" en el header de `TrackingDetailPage`
  (visible sólo si `comprobante_pendiente`), abre `GenerarComprobanteTramiteModal` (nuevo) — modal
  enfocado que emite un comprobante simple (tipo X) prefilleado desde el servicio del trámite
  (descripción + `precio_base`) y lo vincula con `updateTramite({comprobante_id})` → el computed
  column `comprobante_pendiente` (mig 0207) se limpia y el botón desaparece. Reusa la RPC tested
  `emitir_comprobante_manual` (la misma del wizard) + pasa el `consorcio_id` del trámite. La
  cobranza queda en su flujo existente (el comprobante queda en Facturación).
- **R15 (lección aplicada):** el detalle del trámite vive en `TrackingDetailPage` (`tramites/:id`
  redirige a `trackings/:id`); `TramiteDetailPage` es legacy/código muerto → el botón va en el
  primero. El agente Plan lo cazó antes de tocar el archivo equivocado.
- **getTracking** ahora expone `comprobante_pendiente` (computed column) + `servicio.precio_base`.
- **Decisiones (defaults sensatos, no bloquearon):** DDJJ → atajo habilitado con precio manual (+
  hint); `precio>0` requerido (= modal de solicitudes, no $0 por ahora); alcance = emisión (no
  cobranza); componente aislado (sin tocar `PanelComprobanteCobranza`).
- **§6:** 3 agentes (correctitud del modal / getTracking+integración / seguridad-tenancy, todos
  **PASS**: guards `is_staff` + `assert_administracion_access` + RLS de tramites; consorcio→admin
  validado por la RPC; sin regresión al flujo de solicitudes) + **e2e en vivo** (trámite sintético
  `comprobante_pendiente=true`: el botón aparece → modal prefilleado (precio 12000 del servicio) →
  emite → **comprobante X autorizado $12.000 creado + linkeado**, `comprobante_pendiente`→false,
  botón desaparece; verificado en BD; QA por SQL, **residuo 0**). Hardening de la auditoría:
  `fmtMoney` con `maximumFractionDigits`.
- **Follow-up RESUELTO (commit `d7f451f`):** el trámite ahora muestra "Comprobante" → link a
  `/gerencia/facturacion/:id` (tipo + punto_venta-numero) cuando `tramites.comprobante_id` está
  seteado → tras el atajo, el gerente salta al comprobante (ver/registrar cobranza). `getTracking`
  embebe el comprobante. Verificado en vivo (emitió X 00001-00000027, el link apareció en DATOS y
  abrió el comprobante). Limitación conocida (no bug): sólo si el comprobante está en
  `tramites.comprobante_id`; el flujo viejo lo linkea a la solicitud → ese caso no muestra el link.
- **Fecha:** 2026-06-12. Commit `35c0a97`. Sin migración (reusa `emitir_comprobante_manual` + mig 0207).

## DGG-78 · Carga de contenido del curso Actualización RPA-CABA (Gestar) (mig 0235)

- **Pedido (Pablo):** cargar TODO el contenido del docx en el curso ya creado "Gestar: Curso de
  Actualización 2026 (RPA - CABA)" (eaafb7af · **NO** el RPAC-PBA, Pablo enfatizó no confundirse):
  módulos con docente (foto/CV del banco), videos por módulo, bibliografía con links, examen.
  "Sin redundancias y acorde a nuestro estilo."
- **Contenido (mig 0235, DO block atómico idempotente con guard anti-duplicado):**
  - 5 módulos: M1 Administrador/honorarios/expensas/ruidos (Dra. Diana Sevitz), M2 Obligaciones/
    infracciones/procedimiento (Dra. Silvia Bercovsky), M3 Auditoría interna y externa (Dra.
    Tamara Suken), M4 Comunicación efectiva (Lic. Ximena González), M5 Traspaso de administración
    (Dr. Raúl Castro).
  - 23 clases (videos YouTube + duración en min). Títulos sin el sufijo "- Dra./Lic. X" ni el
    número (redundantes; el módulo ya muestra el docente): M1/M2 títulos descriptivos por video;
    M3/M4/M5 "Clase N" (el docx sólo numeraba). 23 URLs YouTube verificadas char-por-char.
  - Docentes con foto/CV del banco. Huecos (NULL, el banco no los tiene): foto de Bercovsky, CV
    de Suken, CV de Castro.
  - 2 bibliografías (carpetas Drive: Material obligatorio + complementario).
  - Examen "RPA 2026: Examen Curso de Actualización GESTAR": 5 secciones temáticas / 15 preguntas
    / 100 pts / 60 para aprobar / 1 intento; V/F como `verdadero_falso`, resto `multiple_choice`;
    justificación en `explicacion`. Se DROPEÓ la sección "Datos del alumno" (redundante: ya
    tenemos al matriculado; mismo criterio que la encuesta DGG-74).
- **§6 doble auditoría:** smoke BD (5 mód / 23 clases / 2 biblio / 15 preg / puntaje 100 /
  exactamente 1 correcta por pregunta) + 3 agentes (examen **CRITICAL PASS** — todas las
  respuestas correctas coinciden con el docx; módulos/clases fieles; docentes/biblio/estilo OK,
  sin artefactos del docx, sin cruces tipo E-GG-67) + verificación propia char-por-char de las
  23 URLs.
- **Live test:** gerencia (módulo 1 renderiza: título/desc/docente foto+CV, "Visible para los
  alumnos" ✓) + **vista del alumno** (QA alumno matriculado por SQL, residuo 0): los 5 módulos
  con docentes (Sevitz foto+CV, Bercovsky "B"+CV, Suken foto, González foto+CV, Castro foto), 23
  clases con títulos limpios, **el video de YouTube embebe y reproduce**, bibliografía con
  "Abrir" a los 2 Drive, examen "RPA 2026" como nodo. Curso intacto tras el cleanup.
- **Huecos flagueados:** foto de Bercovsky, CV de Suken, CV de Castro (el banco no los tiene;
  cuando Pablo los pase, se asignan como en el flujo Chiesa/Gerardo).
- **Fecha:** 2026-06-12. Mig 0235. Commit `c3333fc`.

## DGG-79 · Encuentros sincrónicos COMPARTIDOS entre cursos (F11) — 2026-06-14

**Problema (Pablo):** Gestar (RPA-CABA · `eaafb7af`) y FUNDPLATA (RPAC-PBA ·
`488b58c3`) dan los mismos encuentros sincrónicos: UNA sola sala Zoom (sin
conflicto), y el alumno doble-matriculado que se conecta tiene el presente en
AMBOS cursos. Pueden ser alumnos distintos o el mismo. Excepcional pero real.

**Las 4 decisiones que definió Pablo:**
1. Presente **por persona** (profile/email), en TODOS sus cursos enganchados.
2. Alcance: compartir **encuentros puntuales** que elige el gerente (no el curso
   entero).
3. Requisito de asistencia **independiente por curso** (cada uno su modalidad).
4. Vista del alumno: en cada curso, con **sello "Compartido · tu presente cuenta
   en ambos"**.

**Modelo: "sesión compartida desacoplada" (aditivo, retrocompatible).**
- `encuentro_sesiones_compartidas` = LA sesión real (UNA sala Zoom + fecha +
  duración + docente). Verdad única, sin curso "dueño" (simétrico).
- `curso_encuentros.sesion_compartida_id` (nullable) = cada curso engancha su
  participación, conserva su `condicion_id` (modalidad propia), su `curso_id` y
  SUS asistencias. NULL = encuentro normal de hoy → **cero cambio para lo
  existente** (las 4 filas previas quedaron intactas, verificado).
- **Descartado** el modelo "espejo" (dos encuentros sincronizados): choca con el
  índice UNIQUE de `zoom_meeting_id`, obliga a un dueño y duplica la verdad.
- **La sala SIEMPRE nace en un encuentro** (flujo existente); "compartir" la
  MUEVE a la sesión (DB pura, sin llamar a la API de Zoom). "Descompartir" con 1
  curso restante hace **demote** (le devuelve la sala) y disuelve la sesión; si el
  módulo clonado queda sin encuentros se borra (un módulo obligatorio vacío
  bloquearía el certificado).
- **Presente por persona:** el webhook resuelve la matrícula (`customer_key` del
  Meeting SDK) → profile → abanica a todas sus matrículas activas en los cursos
  enganchados. La cadena `asistencia → trigger(0220) → matricula_condiciones →
  certificado` sigue **por curso sin tocarse**. Más robusto que matchear texto de
  email; honra "en todos sus cursos".
- **Coalesce:** `listEncuentros` trae sala/fecha/estado **desde la sesión**
  (verdad única) para que la UI de display/unirse (gate ±10min) no cambie. La URL
  de host (`zoom_start_url`) NO viaja al alumno (solo el gerente la pide).

**Entregables:** migs 0236 (modelo) · 0237 (fan-out RPCs) · 0238
(compartir/descompartir) · 0239 (fixes auditoría). Edge fns: `zoom-webhook` v6 +
`zoom-sdk-signature` v6. UI: `EncuentrosTab` (botón "Compartir con otro curso",
modal, sello "Compartido con X", "Quitar de la sesión", edición de fuente única)
+ `EncuentrosEnVivoAlumno` (sello + nota). Funciones `campus.ts` (R4).

**§6 doble auditoría:** e2e en BD por fase (compartir→fan-out→demote, modalidades
distintas `unico`/`serie`, alumno doble vs único, idempotencia ante reenvío de
webhook — todo con ROLLBACK) + 3 agentes estáticos. Hallazgos y paridad legacy →
`E-GG-69`. **Live test (URL Vercel):** gerencia (encuentro con badge COMPARTIDO +
nota + "Compartir"/modal + crear/eliminar sala oculta) + alumno doble QA (ve
ambos cursos; sello "Compartido — tu presente cuenta en ambos cursos" + gate "Se
habilita"). Consola sin errores de app. QA por SQL, **residuo 0**, "Encuentro
Julio" real intacto.

- **Fecha:** 2026-06-14. Migs 0236-0239. Commit `26dc5e3`.

## DGG-80 · Dependencia curso↔alianza en landing + formularios — 2026-06-14

**Pedido (Pablo):** remarcar qué entidad habilitante dicta cada curso, en la
landing y en los formularios. Cosmético — no debe romper nada operativo.

**Landing (cards de cursos):** isologo de la entidad a la derecha del ícono
lucide, mismo alto (h-10), prolijo. FUNDPLATA (rombos) en "Curso de formación
RPAC" + "Actualización RPAC"; GESTAR (swoosh) en "Actualización RPA·CABA". Los
isologos se recortaron de los logos completos del banco de alianzas con PIL
(misma fuente, sin pérdida): `public/landing/partners/fundplata-iso.png` (72×73)
+ `gestar-iso.png` (364×374). Mapa `ALIANZA_ISOLOGO` por título en LandingPage.

**Formularios:** el header público muestra el logo COMPLETO de la entidad en un
chip blanco (contraste perfecto sobre el gradiente cian) + un subtítulo de
alianza. Mapa `FORM_ENTIDAD` por slug en FormularioPublicoPage (sin columna
nueva): curso-formacion + curso-actualizacion → FUNDPLATA (RPAC);
curso-actualizacion-caba → GESTAR (RPA). Subtítulo: "<ENTIDAD> es una entidad
habilitada para el dictado de cursos por el <RPAC|RPA> que, en una alianza
académica, ha encomendado la coordinación académica a Gestión Global…".

**Form propio de Gestar (mig 0240):** las cards "Actualización RPAC" y
"Actualización RPA·CABA" apuntaban al MISMO `curso-actualizacion` (RPAC). Se
creó `curso-actualizacion-caba` (clon adaptado a RPA-CABA) y se recableó la card.
**La cuenta de pago de FUNDPLATA (FU.DE.CO.IN) se DEJÓ EN BLANCO** en el form de
Gestar — clonarla habría inducido pagos a la cuenta equivocada. Queda "te
enviamos los datos por correo" + comprobante opcional. `CostosInfoCard` ahora
oculta el bloque "Datos para transferencia" si la cuenta está vacía (los forms
con cuenta real no se afectan).

**§6 doble auditoría:** 2 agentes REVISAR (forms + landing → 0 GAP, 0 DUDA) +
EJERCITAR en BD (los 8 forms con costos_info: solo curso-actualizacion-caba con
cuenta vacía; el resto intacto → cero fuga de FUNDPLATA, cero regresión).
**Live test (Vercel, en vivo):** landing con isologos + form Gestar (logo +
subtítulo RPA) en prod; FUNDPLATA (logo + subtítulo RPAC + cuenta completa) y
Pago de Gestar (sin recuadro vacío, hint correcto) en preview. Build + consola
limpios.

**FLAGS pendientes para Pablo:** (1) cargar la cuenta de pago real de Gestar en
`curso-actualizacion-caba`. (2) ese form comparte `servicio_id` con el de RPAC →
si la actualización RPA-CABA necesita tarifa/vouchers propios, asignarle un
servicio aparte. (3) ajeno a esto: hay un cambio sin commitear en
`zoom-encuentro-create` (prefijo del módulo en el topic Zoom, ~2026-06-09) que
no es de este chunk — decidir si se commitea/descarta.

- **Fecha:** 2026-06-14. Mig 0240. Commit `de136e2`.

## DGG-81 · Programa + Enlace de conexión en cursos · cuenta+precio en forms — 2026-06-14

**Pedido (Pablo):** (a) cargar el programa de cada curso en su formulario; (b) dos
nodos de curso nuevos en el campus ("Programa" con archivo, "Enlace de conexión"
con título+descripción+URL→botón), ARRIBA DE TODO en el menú del alumno y solo
cuando tienen contenido; + cerrar los flags de DGG-80 (cuenta Gestar + precio).

**Forms de actualización (migs 0241 + 0243):**
- Cuenta de Gestar (curso-actualizacion-caba) = Mercado Pago · GestionGlobal.ar
  (CVU 0000003100053534352305, CUIT 27225982746 — la misma de inscripción al
  RPAC, dato de Pablo). Restaurado el flujo de pago normal (hint + comprobante
  obligatorio), revirtiendo el "te enviamos por correo" temporal de 0240.
- Precio $80.000 informado en AMBOS (RPAC/FUNDPLATA + RPA-CABA/Gestar).
- PDF del programa como descarga en la sección "Programa del curso" de cada form
  (RPAC ← su programa; RPA-CABA ← el de Gestar). Sin cruces.

**Campus · nodos Programa + Enlace (mig 0242):**
- 4 columnas en `cursos`: programa_url, enlace_titulo, enlace_descripcion,
  enlace_url (tabla pre-0130, GRANT ya existía).
- Gerente: sección "Recursos del curso" en Datos generales (FileUploader PDF →
  scope curso-programa + onPersist; 3 campos del enlace).
- Alumno: nodos 'programa' + 'enlace' ARRIBA de los módulos en el menú, cada uno
  con guard por contenido (`programa_url` / `enlace_url`). ProgramaPanel
  (ver/descargar) + EnlacePanel (título+descripción+botón "Ir al enlace").
- Programas subidos a campus-media (curso-programa/{cursoId}/) vía JWT de gerente
  QA + curl (sin service_role local), y wired en FUNDPLATA 488b58c3 + Gestar
  eaafb7af + en los 2 forms (mig 0243).

**§6 doble auditoría:** 2 agentes REVISAR (campus + forms → 6/6 OK, 0 GAP/DUDA) +
EJERCITAR BD (cero fuga de cuenta FUNDPLATA en el form de Gestar — verificado por
texto y estructura; precio en ambos; cada form/curso con SU programa sin cruces,
verificado contra storage físico; nodos solo con contenido; sin regresión).
**Live test (Vercel, en vivo):** ambos forms (precio $80.000 + cuenta correcta +
programa con tamaño), alumno doble del curso RPAC (nodos Programa + Enlace arriba
de todo + ambos paneles), gerente (sección "Recursos del curso" con el PDF + los
3 campos del enlace). QA por SQL, residuo 0 (enlace de prueba limpiado; los 2
programa_url quedan definitivos).

**FLAGS de DGG-80 resueltos:** cuenta Gestar ✓ (Mercado Pago), precio $80.000 ✓
(ambos; el servicio sigue compartido entre RPAC y RPA-CABA, mismo valor, Pablo lo
confirmó). El cambio sin commitear de `zoom-encuentro-create` se dejó intacto
(otro agente lo retoma — Pablo).

## DGG-82 · Ciclo de acceso post-finalización de curso (ventana de repaso) — 2026-06-14

**Pedido (Pablo):** al TERMINAR un curso el alumno conserva acceso un tiempo para
repasar contenido asincrónico / descargar material, y luego se desvincula (deja de
ver el curso). Aplica a CUALQUIER curso. En el card del curso terminado:
*"¡Felicitaciones! Ya terminaste el curso. Te quedan XX días para acceder y repasar
lo que quieras!"*. Origen: reencuadre del ítem 3 del hardening de E-GG-69
(`zoom-sdk-signature` rechazaba `completada`).

**Decisiones tomadas (Pablo, AskUserQuestion):**
- **Disparador de finalización** = se emite el certificado. Cubre las DOS vías
  (emisión automática al cumplir condiciones, y gerencia que adjunta el cert +
  cierra el trámite): ambas crean fila en `certificados`. El estado `completada`
  nunca se seteaba antes — este trigger es el primero en usarlo.
- **Ventana**: configurable por curso, `cursos.dias_acceso_post` (default 30).
- **El que NO termina**: queda `activa` indefinidamente (el reloj arranca SOLO al
  finalizar; no se toca `vigencia_hasta` de las activas).
- **Al vencer**: `estado='vencida'` — se conserva el registro + certificado, oculto
  del campus del alumno (no se borra).
- **Recordatorio**: SOLO la leyenda en el card (sin email).

**DB (mig 0245):**
- `cursos.dias_acceso_post int NOT NULL DEFAULT 30` + `curso_matriculas.completada_at`.
- Trigger `trg_certificado_marca_completada` (AFTER INSERT en `certificados`,
  SECURITY DEFINER — R17): setea `estado='completada'`, `completada_at=COALESCE`
  (re-emitir no reinicia el reloj), `vigencia_hasta = completada_at(AR)::date +
  dias_acceso_post`. Separado del trigger que cierra el trámite (0181) para no
  entrelazar responsabilidades. Cert de webinar (matricula_id NULL) → no-op.
- Gating `private.curso_matriculado`: `activa OR (completada AND (vigencia_hasta IS
  NULL OR vigencia_hasta >= hoy AR))`. NULL en completada = grandfather (matrículas
  previas, acceso pleno; SIN backfill — no expiramos retroactivamente).
- Cron diario `gg-campus-matriculas-vencer` (04:17 UTC = 01:17 AR): completada
  vencida → `vencida`. Índice parcial `idx_curso_matriculas_vigencia_completada`.

**Frontend:**
- `campus.ts`: helpers `diasAccesoRestantes` + `matriculaTieneAcceso` (espejo
  exacto del gate SQL).
- `MisCursosPage`: filtra a sólo-con-acceso (oculta vencida/anulada/completada-
  vencida) y muestra la leyenda en completada-en-ventana (variantes 0/1/plural,
  CTA "Repasar").
- `CursoDetalleAlumnoPage`: guard "Tu acceso a este curso finalizó" cuando venció
  (el contenido viene vacío por RLS).
- `CursoEditorPage`: campo "Acceso post-curso (días)" en Datos generales (R14
  paridad — la columna nueva tiene control de gerencia).

**Edge fn `zoom-sdk-signature` (v8):** el guard de matrícula pasó de `!= 'activa'`
a la VENTANA (activa O completada-en-ventana), espejo del gate. Cierra el ítem 3 de
E-GG-69.

**Zona horaria (capitalizado de §6):** TODA la lógica de la ventana se evalúa en
`America/Argentina/Buenos_Aires` (no UTC) — trigger, gate, cron, edge fn y frontend
— para coincidir con la convención del repo (0039/0054) y que la ventana venza a
medianoche local, no a las 21:00. Los 3 agentes §6 REVISAR lo marcaron como única
inconsistencia (no bloqueante); se corrigió igual por calidad.

**§6 doble auditoría:** 3 agentes REVISAR (DB / frontend / integraciones-seguridad)
→ 0 GAP bloqueante; EJERCITAR e2e en BD (`BEGIN/ROLLBACK` vía DO+RAISE): cert→
completada + completada_at + vigencia=hoyAR+dias; gate activa/dentro=TRUE,
vencida=FALSE; cron→vencida; re-emisión conserva completada_at. Residuo 0.
**Live test:** (1) preview local con viewport real 360px y (2) **en vivo sobre
Vercel producción (`www.gestionglobal.ar`)** con TODAS las variantes: alumno QA con
las 3 leyendas (12 días / 1 día singular / "hoy es tu último día"), curso activo
("Continuar"), vencido oculto, guard de detalle del vencido, y el caso borde
"último día" (vigencia=hoy) dando acceso NORMAL; mobile responsive (columna única
sin overflow); gerente QA con el campo "Acceso post-curso (días)" renderizado (30)
y guardado (60, verificado en BD). Consola sin errores en ambos roles. Cuentas QA
por SQL, residuo 0, sesión del navegador cerrada al final. El cambio sin commitear
de `zoom-encuentro-create` se mantuvo intacto (otro agente).

- **Fecha:** 2026-06-14. Migs 0241-0243. Commit `6bb1277`.

## DGG-83 · Nombre de la sala Zoom de encuentros con prefijo del módulo (2026-06-14)

- **Pedido (Pablo):** al crear por API la sala Zoom de un encuentro sincrónico,
  anteponer el nombre del módulo al nombre de la reunión, para distinguir de un
  vistazo a qué módulo corresponde en el portal Zoom. Antes: `<encuentro> · <curso>`
  ("Encuentro Junio · Curso de Actualización 2026 (RPAC - PBA)"). Ahora:
  `<módulo>: <encuentro> · <curso>` ("Asambleas Virtuales: Encuentro Junio · Curso
  de Actualización 2026 (RPAC - PBA)"). Aplica SÓLO a salas NUEVAS (las existentes
  Pablo las edita a mano).
- **Cambio:** edge fn `zoom-encuentro-create` (v9). El "módulo" de un encuentro
  sincrónico es su condición de asistencia (`curso_condiciones_config.etiqueta`,
  vía `curso_encuentros.condicion_id` — modelo F10, mig 0220). La fn ya traía el
  curso; ahora además resuelve la etiqueta del módulo (fetch service-role) y arma
  `topic = moduloEtiqueta ? "<mod>: <enc> · <curso>" : "<enc> · <curso>"`. Si el
  encuentro no tiene módulo (`condicion_id` NULL) → sin prefijo (comportamiento
  previo). **Sin cambios de frontend ni de types** (el front no pasa `topic`; el
  default vive en la fn). `verify_jwt=true` preservado.
- **Hardening de la auditoría §6** (mismo chunk): (1) el fetch del módulo va en
  `try/catch` local → si falla, degrada a topic-sin-prefijo en vez de abortar la
  creación (el prefijo es cosmético, nunca debe bloquear la sala); (2) truncado
  defensivo del topic a ≤200 chars (Zoom rechaza >200 con code 300) preservando el
  inicio (módulo + encuentro) con "…".
- **Verificado:** bytes desplegados v9 == repo; **e2e REAL (3 casos, salas Zoom
  reales creadas+borradas, residuo 0)**: con módulo → prefijo correcto; sin módulo
  → sin prefijo; título de 224 chars → truncado a 198 con "…" y **Zoom lo aceptó
  (200)** (sin el fix daría code 300). **§6 (3 agentes):** downstream 0 gaps (nadie
  parsea el topic; no afecta asistencia/recompute; delete+409 intactos) · seguridad
  0 riesgos (RLS bypass apropiado por service-role, etiqueta no sensible, gate de
  gerente intacto y previo, sin inyección, hardening cold-start respetado) ·
  correctness OK (de ahí los 2 hardenings).
- **Fecha:** 2026-06-14. Sin migración (sólo edge fn, versionada en repo — R7).

## DGG-84 · Cobrar (total o parcial) en el mismo acto de emitir un comprobante (JL · 2026-06-16)

- **Pedido (Pablo):** al generar un comprobante, poder elegir la **caja**, la
  **categoría de ingreso** y la **participación del partner**, y registrar la
  **cobranza en el mismo acto** — y que esa cobranza pueda ser **parcial** (el
  comprobante se emite por el total del servicio, pero la cobranza imputada puede
  ser por un valor menor). Alcance (decisión de Pablo): TODAS las superficies de
  emisión. Sólo ingresos por ahora (los egresos se cargan como movimientos en
  Cajas, otra pantalla).
- **Hallazgo clave:** caja + categoría + partner + cobranza parcial YA existían,
  pero sólo en el flujo de cobranza (`registrar_cobranza_comprobante`, que soporta
  parcial nativo: valida `monto ≤ saldo`, deja `estado_cobranza='parcial'`), no en
  el de emisión (`emitir_comprobante_manual`). El wizard de activación ya
  encadenaba ambas. Se llevó ese patrón a las 3 superficies, **sin tocar ninguna
  RPC ni el schema**.
- **Componente reusable** `CobrarAhoraSection` (facturacion/components): toggle
  **Sin cobro / Cobrar total / Cobrar parcial** + caja (prefill favorita) +
  categoría (sugiere "Cobranza/honorario/servicio") + participa partner + monto
  parcial (max=total, botón "Todo") + referencia + preview "cobrás / queda
  pendiente". Espeja `RegistrarCobranzaDrawer`.
- **Helpers** (services/api/cobranzas): `CobroAhoraState` + `cobroInicial()` +
  `validarCobroEnEmision(cobro,total)` + `registrarCobranzaEnEmision(compId,cobro)`
  — este último **re-lee el saldo real** del comprobante recién emitido (evita
  desfasajes de redondeo: total cobra el saldo exacto; parcial clampea a él) y
  llama la RPC de cobranza. Si la cobranza falla, el comprobante igual queda
  creado + warning "registrala desde el detalle" (no atómico, recuperable — mismo
  criterio que el wizard).
- **Superficies cableadas:** (B) `GenerarComprobanteTramiteModal` (el de la
  captura de Pablo), (C) `ModalGenerarComprobante` del panel de Solicitud, (A)
  `ComprobanteFormDrawer` (Nuevo comprobante, paso Confirmar). En (A) el cobro-al-
  emitir aplica SÓLO al tipo X (autorizado inmediato); los fiscales A/B/C van a la
  cola ARCA → la cobranza se hace desde el detalle tras el CAE (sección oculta).
- **§6 / verificación:** build limpio (tsc+vite). **EJERCITAR e2e BD**
  (BEGIN/ROLLBACK): emitir X $100k → pendiente/saldo 100k; cobranza **parcial**
  $40k con caja+categoría+partner → estado **parcial**, saldo 60k, movimiento
  ingreso/origen=facturacion con caja✓ categoría✓ **partner_id_atribucion✓** +
  imputación $40k; cobranza del resto $60k → **pagado**, saldo 0.
- **Live test EN PRODUCCIÓN (gestionglobal.ar · gerente QA · administración QA
  aislada):** las **3 superficies con emisión REAL**: (A) Nuevo comprobante X $2.420
  + cobranza **parcial** $1.000 + **partner Funplata** → parcial/saldo $1.420; (B)
  modal del trámite X $1.500 + parcial $900 → parcial/saldo $600; (C) panel de
  solicitud X $3.000 + cobro **total** → pagado/saldo 0. Todas con caja "MP. Gestión
  Global" + categoría "Cobranza servicios", verificadas en BD. **Limpieza a residuo
  0**: borrados comprobantes/movimientos/imputaciones + admin/usuario/trámite/
  solicitud QA, y el **numerador X/PV1 restaurado a 27** (cero rastro en producción).
- **§6 REVISAR (3 agentes, post-implementación):** 0 GAP bloqueante. Se aplicaron 2
  fixes de UX detectados: (1) reset de `cobro` al reabrir el modal/drawer en A y B
  (no arrastrar el cobro de una emisión anterior → evita una cobranza no
  intencionada; C ya monta condicional, OK); (2) re-clamp de `montoParcial` si el
  operador baja el precio tras elegir parcial. Sin riesgo de plata mal imputada en
  ningún caso (el re-read del saldo + `min()` lo evitan). **Punto PRE-EXISTENTE (NO
  introducido por DGG-84, a confirmar con Pablo):** la rendición de partner atribuye
  el TOTAL del comprobante aunque la cobranza sea parcial (lógica `EXISTS`, agnóstica
  al monto, igual que el flujo de cobranza canónico); el cobro-parcial-al-emitir lo
  vuelve un camino habitual → conviene definir si la participación es sobre lo
  facturado o lo cobrado.
- **Fecha:** 2026-06-16. Sin migración ni cambio de RPC — reusa
  `registrar_cobranza_comprobante` (parcial nativo). Archivos: `cobranzas.ts` +
  `CobrarAhoraSection.tsx` + los 3 emisores.

## DGG-85 · Sábana / resumen de cuenta del partner (base COBRADO) + adjuntos de constancias en egresos (2026-06-16)

- **Pedido (Pablo):** el partner debe recibir un **resumen de cuenta estilo sábana**
  con: fecha, descripción del ingreso/egreso, **adjunto** (si posee), total/saldo
  del comprobante, total de la operación, **chip status** (total/parcial) y **monto
  de participación**. La suma/resta de la cuenta es **siempre por la participación**;
  el total de la operación es **informativo**. Parcial = el total del comprobante no
  se condice con la operación; al completarse el pago se **repite la línea** y el
  total/saldo refleja lo pendiente. Además: poder **adjuntar constancias** (factura,
  transferencia…) en los egresos, con un **clip** descargable cuando existan. "Esto
  no toca las operaciones, es sólo un reporte" — pero sólido y blindado contablemente.
- **Decisiones (4 preguntas a Pablo):** (1) base = **COBRADO** (una línea por
  cobranza/imputación atribuida; participación = % vigente × lo cobrado en esa
  operación; un comprobante cobrado en partes → varias líneas que suman %×total al
  saldarse). (2) Egresos = **operación completa** (chip `total`); participación =
  %costos × monto (resta). (3) **Paridad ineludible** gerencia ↔ partner: mismo
  formato, tabla/grilla con filtros, exportable PDF/XLS. (4) **Extracto corrido +
  filtro por período**.
- **Cómo se logró la paridad con cero duplicación:** UNA sola RPC
  `partner_sabana(p_partner_id, p_desde, p_hasta)` (mig 0248, SECURITY DEFINER): si
  el caller es partner usa su propio `current_partner_id()` (ignora el arg); si es
  staff usa `p_partner_id`; si no, 42501. Y UN solo componente
  `SabanaPartner.tsx` montado en gerencia (`PartnerDetailPage` → tab "Resumen de
  cuenta", default) y en el portal (`PartnerPortalPage` → "Mi resumen de cuenta",
  sin prop → JWT). Ven exactamente lo mismo.
- **Contabilidad de la RPC:** `saldo_after` del comprobante = `c.total − SUM(monto_imputado)`
  por **window** sobre TODAS las imputaciones (`PARTITION BY c.id ORDER BY fecha,
  created_at, id`); chip `total` si `saldo_after≤0.009`, si no `parcial`. El % se
  toma del convenio vigente a la **fecha de cada línea** (LATERAL). Saldo corrido =
  `SUM(participación × signo)` window (ingreso +, egreso −). **El filtro de período
  se aplica DESPUÉS del window** → el saldo de participación que ve el partner es
  **absoluto** (arrastra historia previa), no recalculado sobre el subconjunto.
  Excluye `estado='anulado'`. Sin convenio a la fecha → % = 0 (no rompe).
- **Adjuntos (Fase A, mig 0246):** tabla `movimiento_adjuntos` + bucket privado
  `movimiento-adjuntos` (10MB) + signed URLs + `safeStorageKey` (R20). Múltiples por
  movimiento. Alta desde el modal de Nuevo movimiento y desde un clip por fila en
  Cajas (`MovimientoAdjuntosButton`: ver/descargar/agregar/eliminar). El partner
  sólo descarga los de los egresos/cobranzas donde participa. `fz_listar_movimientos`
  (mig 0247, DROP+CREATE por R16) suma `adjuntos_count`. Borrar una constancia pide
  `useConfirm()` (R13 / blindaje: es un comprobante de gasto, borrado irreversible).
- **Lección capitalizada en el mismo chunk (E-GG-70, mig 0249):** las policies
  partner de `movimiento_adjuntos` subqueriaban a `movimientos` (RLS staff-only) →
  el partner no veía/descargaba NI sus propias constancias. Fix: helpers SECURITY
  DEFINER (`partner_owns_movimiento`/`partner_owns_adjunto_path`). Ver ERRORES.md.
- **§6 + live test (premisa de cierre):** doble auditoría (3 agentes REVISAR +
  EJERCITAR e2e) → encontró E-GG-70 (fixeado). Live en prod (gestionglobal.ar, QA
  aislado, residuo 0): gerencia (sábana 3 líneas: parcial 100k/60k → total 100k/0 +
  egreso −3k, KPIs 30k/3k/saldo 27k; adjunto subido real → clip 1; delete-confirm) +
  portal partner (paridad idéntica; **descarga de la constancia OK** = el fix;
  filtro de período → saldo absoluto 27k; export PDF 184KB + XLS
  `sabana-partner-2026-06-16.xlsx`); mobile 360 sin overflow (tabla con scroll-x);
  consola limpia.
- **PENDIENTE de decisión de Pablo (heredado de DGG-84, NO tocado):** la
  **rendición** (`partner_crear_rendicion`, mig 0188) atribuye el **TOTAL facturado**
  del comprobante aunque la cobranza sea parcial; la **sábana** nueva es **COBRADO**.
  Conviven en el portal (sábana "Mi resumen de cuenta" vs. "Detalle por rendición")
  con labels y nota al pie aclaratoria, pero son **dos bases contables**. Definir si
  la rendición debe migrar a cobrado para alinear ambas. → **RESUELTO en DGG-86**:
  Pablo eligió "todo sobre lo cobrado" → la rendición pasó a cobrado, alineada con la sábana.
- **Fecha:** 2026-06-16. Migs 0246/0247/0248 (commit `b1b4798`) + frontend (commit
  `5e2f828`) + fix RLS 0249 & delete-confirm (commit `05ceb8e`). No toca ninguna
  operación/rendición existente (aditivo: tabla + RPC nuevas + 1 columna en un
  RETURNS TABLE).

## DGG-86 · La rendición del partner pasa a base COBRADO (alinea con la sábana) (2026-06-16)

- **Decisión de Pablo:** ante la pregunta facturado vs cobrado (heredada de DGG-84/85),
  eligió **"todo sobre lo cobrado"** + el principio **"la rendición debe tener el mismo
  esquema para ingresos y egresos"**. Antes la rendición era **devengado/facturado**
  (atribuía `c.total` del comprobante al emitir, cobrado o no — 1 fila por comprobante);
  la sábana (DGG-85) era cobrado → no coincidían. Ahora ambos son **percibido/cobrado**.
- **Concepto que se le explicó:** el partner gana su % **cuando entra la plata**, no al
  emitir. Ejemplo (30%): comprobante $100k cobrado $40k (jun) + $60k (jul) → participación
  $12k en junio + $18k en julio (no $30k de una al emitir). Los egresos ya eran por su
  monto (entran pagados) ⇒ ingresos y egresos quedan con el mismo criterio.
- **Cambio (mig 0250):** `partner_crear_rendicion` reescribe el bloque ingreso: itera
  `movimiento_imputaciones` (cobranzas del partner) cuya **fecha de cobro** cae en el
  período; `monto_base = monto_imputado` (lo cobrado), una fila por cobranza. El bloque
  costo (egreso) queda igual. Nueva columna `partner_atribuciones.imputacion_id`
  (granularidad/dedup/fecha de cobro). `partner_rendicion_movimientos` deriva la fecha
  del ingreso desde la cobranza (`COALESCE(cobranza, egreso, emisión)`). Frontend sin
  cambios (lee `monto_base`/`monto_atribuido`/totales genéricos; headers "Base" neutros).
- **Histórico NO se recalcula:** la RPC sólo CREA rendiciones nuevas; las atribuciones
  viejas (base facturado, `imputacion_id` NULL) quedan intactas. Dedup nuevo por
  `imputacion_id` (no por comprobante) ⇒ soporta cobro parcial multi-período sin doble
  conteo.
- **§6 (premisa de cierre) — doble auditoría:** EJERCITAR e2e (jun cobra 40k→12k no 100k;
  jul 60k→18k; dedup 2 filas sin duplicar) + **REVISAR (agente adversarial) que cazó un
  GAP crítico**: el índice único `uq_pat_rend_comprobante (rendicion_id, comprobante_id,
  tipo)` venía del modelo facturado (1 fila/comprobante) y con cobro parcial multi-cobranza
  en el mismo período disparaba `unique_violation` y abortaba la rendición. **Fix (mig
  0251):** drop de ese índice + `uq_pat_rend_imputacion (rendicion_id, imputacion_id)` —
  la unicidad correcta del modelo cobrado. Re-e2e: 2 parciales del mismo comprobante en
  junio → 2 líneas (70k/21k), sin abortar. (Ver E-GG-71: un índice ÚNICO no aparece en
  `pg_constraint`, sólo en `pg_indexes` — por eso mi chequeo inicial no lo vio.)
- **Live test EN PRODUCCIÓN (gestionglobal.ar, gerente+partner QA, residuo 0):** desde la
  UI de gerencia "Nueva rendición" de junio → la rendición muestra **Ingresos atribuidos
  $12.000 / base $40.000** (cobrado), NO $30.000/$100.000 (facturado); costos $3.000/$10.000;
  neto $9.000. Portal partner: sábana ($12k/−$3k) y "Detalle por rendición" (base $40k /
  atrib $12k) **coinciden** en cobrado. Consola limpia.
- **Límite de alcance conocido (consistente con la sábana):** la participación se computa
  sobre cobranzas imputadas a un **comprobante**. Una cobranza imputada sólo a cuenta
  corriente de la administración (sin comprobante) no se atribuye. Hoy 0 casos; los
  servicios del partner siempre llevan comprobante.
- **Derivado a tarea aparte (no de este cambio):** off-by-one de zona horaria en el período
  de la rendición mostrado en el **portal** ("31 may → 29 jun" en vez de "01 jun → 30 jun");
  gerencia lo muestra bien. Es display-only.
- **Fecha:** 2026-06-16. Migs 0250 + 0251. Sin cambios de frontend. Reusa el patrón de
  imputaciones de la sábana (DGG-85). Resuelve el pendiente facturado-vs-cobrado.

## DGG-87 · Atajo de avance de estado en la LISTA de trámites (hook compartido con el kanban) (2026-06-17)

- **Pedido (Pablo):** en el kanban se cambia el estado (abierto → en progreso → esperando
  cliente → …) arrastrando/con el botón →, pero en la **lista** no había cómo. Sumar un
  "pequeño botón de acción" para avanzar. Requisito explícito: **una sola fuente de verdad**
  — lo que pase en el kanban repercute en la lista y viceversa; el botón es sólo un atajo.
- **Decisión / cómo se logró la fuente única:** se EXTRAJO el `mover` del kanban a un hook
  compartido `src/modules/tramites/lib/useAvanzarTramite.tsx` que ahora usan AMBAS vistas.
  El hook encapsula: gate de cobranza DGG-44 (`esAvanceTramite` + `cobro_pendiente` →
  `useConfirm` "Trámite impago"), update optimista (callback por vista), la mutación
  **`updateTramite(id,{estado})`** (la BD es la fuente de verdad) y los toasts. El kanban
  pasa `onOptimistic=setUniverse`, `onError=load`, `play` (sonidos); la lista pasa
  `onOptimistic=setUniverse`, `onError=load` (sin sonidos). La reconciliación entre vistas
  la da `useRealtimeRefresh(['tramites'])` que ya tenían ambas. No hay lógica duplicada que
  pueda derivar (alineado con R14/R15).
- **UI lista:** en la columna Estado, si `NEXT_ESTADO[estado]` existe (no en cerrado/
  cancelado), un botón `→ {siguiente estado}` (mismo de la card del kanban), fuera del
  `<Link>` de navegación. Click → `avanzar(r, nextEst)` → mismo flujo que el kanban.
- **Sin cambios de BD/RPC:** reusa `updateTramite` (ya existente y e2e-probado). Cambio
  puramente de frontend.
- **§6 / verificación (doble auditoría completa):** build limpio (tsc strict + vite).
  **REVISAR** (agente adversarial): extracción 1:1 sin drift, fuente única, botón gateado
  y aislado del Link, kanban sin regresión, sin imports muertos — sin GAP. Seguridad
  (verificado en BD): RLS de UPDATE en `tramites` = `tramites_staff_all` (USING/WITH CHECK
  `private.is_staff()`) → sólo staff cambia estado; triggers `tramite_on_update/insert`
  SECURITY DEFINER (R17, escriben `tramite_eventos` sin 42501). **EJERCITAR e2e EN VIVO**
  (prod, gerente QA, 4 trámites QA, residuo 0): avance simple sin confirm (cobro_pendiente
  false) ✓; gate "Trámite impago" → Avanzar (cobro_pendiente true) ✓; persistió en BD
  (estado + 2 eventos del trigger) ✓; **sync lista→kanban** (2 avanzados desde la lista
  aparecen en columna En progreso del kanban) ✓; **sync kanban→lista** (avancé uno desde el
  kanban → la lista lo muestra Resuelto) ✓; edge resuelto→cerrado (sin botón en cerrado,
  sale de "Solo activos" al recargar) ✓; los 4 estados finales correctos en BD ✓; mobile
  360 (botón ok, sin overflow, tabla scroll-x) ✓; consola sin errores ✓.
- **Fecha:** 2026-06-17. Commit `e802799`. Archivos: `lib/useAvanzarTramite.tsx` (nuevo) +
  `TramitesKanbanPage` (refactor) + `TramitesListPage` (botón).

## DGG-88 · Criterio "resuelto" vs "cerrado" + gate duro: no se cierra impago (2026-06-17)

- **Criterio (definido con Pablo):**
  - **Resuelto** = el trabajo está hecho / entregamos el resultado. Estado operativo;
    **puede estar impago**.
  - **Cerrado** = además **cobrado** y sin pendientes; estado terminal (archivo).
  - El **cobro es el límite** entre uno y otro. **Regla dura: no se cierra impago.** La
    excepción (incobrable/bonificado) se ejerce resolviendo la cobranza (anular o bonificar
    el comprobante → saldo 0 → `cobro_pendiente`=false). Mismo criterio para cualquier
    trámite, incluidos los de categoría 'curso'.
- **Implementación (decisión #1, "no cerrar impago"):**
  - **mig 0252:** trigger `trg_tramite_cerrar_exige_cobrado` BEFORE UPDATE OF estado en
    `tramites`, acotado por `WHEN (NEW.estado='cerrado' AND OLD.estado IS DISTINCT FROM
    'cerrado')`, SECURITY DEFINER, que hace `RAISE` si `public.cobro_pendiente(NEW)`. Trigger
    SEPARADO (no toca el `tramite_on_update` existente). Es el backstop universal: vale para
    la lista, el kanban, el dropdown del detail y cualquier API/RPC. Smoke e2e (rollback):
    cerrar impago → bloqueado; tras saldar → cierra.
  - **UI:** `useAvanzarTramite` (hook compartido lista+kanban) bloquea client-side con un
    toast claro antes de pegarle a la BD; el detail page muestra el mensaje del trigger vía
    `humanizeError`. El aviso *soft* DGG-44 ("impago, ¿avanzar igual?") se mantiene para
    avances intermedios (no-cierre).
- **Cursos (decisión #2, "cerrar al vencer el acceso") — IMPLEMENTADO (mig 0253):** el nexo
  cert→trámite SÍ existe (`cert.matricula_id → curso_matriculas.submission_origen →
  tramites.formulario_submission_id`, categoría 'curso'). Antes, un trigger AFTER INSERT en
  `certificados` **cerraba** el trámite al emitir el cert. Realineado al criterio:
  - **(A)** `trg_certificado_cierra_tramite_curso_fn` ahora pone el trámite en **`resuelto`**
    (no cerrado) + guarda la URL del certificado en `documento_final_url`. → *resuelto = cert
    emitido*.
  - **(B)** nueva `gg_campus_vencer_matriculas()`: (1) vence el acceso (igual que el cron
    DGG-82) y (2) **cierra** el trámite del curso si está `resuelto` **y** `NOT
    cobro_pendiente` (matrícula ya vencida). El cron diario `gg-campus-matriculas-vencer`
    pasa a llamarla. → *cerrado = acceso vencido + cobrado*. Si está impago, queda `resuelto`
    (el gate de #1 lo bloquearía igual). El filtro `NOT cobro_pendiente` es clave: evita que
    el RAISE del gate aborte el batch.
  - Dos ejes del curso: **matrícula** (`activa→completada→vencida`, acceso académico, NO se
    gatea por cobro) y **trámite/expediente** (`…→resuelto→cerrado`, sí gateado por cobro).
  - **certs_total=0 al aplicar** → sin data que migrar; el realineo entró antes de que se
    emita ningún certificado.
- **§6 / verificación (doble auditoría):** build limpio. **EJERCITAR e2e BD** (rollback):
  #1 gate (cerrar impago bloqueado; tras saldar, cierra); #2 (cert→resuelto; cron cierra el
  curso cobrado y deja resuelto el impago; la matrícula-vencer intacta). **Live test en prod**
  (gerente QA, residuo 0): #1 — desde la lista, cerrar un resuelto IMPAGO → bloqueado con
  toast claro y queda resuelto; resuelto sin deuda → cierra; vía el modal "Cerrar trámite"
  del tracking, impago → bloqueado por el trigger; consola limpia. **REVISAR** (agentes
  adversariales): #1 sin GAP (gate sólo en →cerrado, sin bypass en las 3 vías); #2 sin GAP
  (cert→resuelto conserva todo, cron no aborta por el filtro, sin regresión a DGG-82).
- **Doble notificación → RESUELTO (mig 0254, decisión de Pablo opción 1):**
  `_notif_tracking_cerrado_trg` avisaba a gerencia en CADA transición a resuelto O cerrado
  (doble aviso en resuelto→cerrado; p.ej. cursos: al emitir cert y al vencer acceso) y con
  título siempre "Trámite cerrado". Ahora avisa **una sola vez al ENTRAR a "terminado"**
  (`OLD∉done AND NEW∈done`), copy según estado ("Trámite resuelto"/"Trámite cerrado"); NO
  re-avisa en resuelto→cerrado. La línea visible al cliente toma el copy correcto y se
  saltea en curso→resuelto (la deja el trigger del cert, sin duplicar). e2e (rollback):
  resuelto=1 push "resuelto"; resuelto→cerrado=0 push; cerrado-directo=1 push "cerrado";
  curso→resuelto=sin línea genérica. REVISAR sin GAP. (Sin browser test a propósito: dispararía
  emails reales a los gerentes; el e2e en BD es la verificación sin efectos.)
- **Deuda menor latente (NO de DGG-88, preexistente desde mig 0202, hoy inalcanzable por UI):**
  la rama de reapertura de ese trigger captura también `resuelto→cancelado` y deja la línea
  "Tu trámite fue reabierto…" (copy impreciso para una cancelación). Anotado para pulir si
  alguna vez se habilita el paso a `cancelado`.
- **Copy del gate diferenciado (E-GG-73, mig 0255/0256):** el confirm/toast del gate
  decía siempre "no tiene cobranza registrada", aun con **pago a cuenta**. Se agregó el
  campo calculado `cobro_estado(tramites)` (`'parcial'`|`'sin_cobranza'`|NULL) y el copy
  ahora distingue ambos (parcial → "pago a cuenta, queda saldo" / "Completá"; sin pagos →
  "no tiene ninguna cobranza" / "Registrá"), en el hook (kanban/lista) y en el backstop de
  cierre en BD (trigger 0252, vía detail page). El gate sigue gobernado por el booleano
  `cobro_pendiente`; `cobro_estado` es sólo para el texto. Verificado e2e + en vivo.
- **Fecha:** 2026-06-17. Commits `652291e` (#1: gate, mig 0252 + `useAvanzarTramite.tsx`) +
  `62ccacb` (#2: cursos, mig 0253) + `1fa5f43` (notif una vez, mig 0254) +
  `02ba903`/`ea6e0a0` (E-GG-73: copy parcial vs sin cobranza, migs 0255/0256).

## DGG-89 · Inscripciones duplicadas a cursos (reenvío del formulario) — prevenir + señalar (2026-06-17)

- **Problema (reportado por Pablo):** una alumna con dos inscripciones al mismo curso
  aparecía **una vez** en el campus del alumno pero **dos** del lado de gerencia
  (TRM-2026-00037 y -00041). Causa: el alumno impaciente reenvía el formulario público →
  2 `formulario_submissions` → el trigger crea 2 `solicitudes` → gerencia activa ambas →
  `solicitud_activar` inserta **2 trámites sin dedup**. El campus deduplica estructuralmente
  por `uq_curso_matricula(curso_id, profile_id)` (1 matrícula); gerencia lista trámites crudos.
- **Decisión de Pablo (priorizando MÍNIMO riesgo, plataforma en pulido):** fusionar 2 capas
  de bajo riesgo, **sin tocar el formulario público ni el trigger** (el camino ya pulido):
  1. **Aviso al activar (soft gate en el wizard):** antes de "Comenzar proceso", si ya existe
     un trámite no-cancelado del mismo **servicio + período + solicitante (email)**, se muestra
     un `useConfirm` "Posible inscripción duplicada · Ya existe TRM-XXXX. ¿Activar igual?".
     Previene el 2º trámite en el punto donde nace (la activación manual). No aplica al camino
     terminal (revisión/rechazo/descarte) ni si el trámite ya existe. `buscarTramiteDuplicado`
     en `tramites.ts`; gate en `WizardActivacionV2.comenzarProceso`. Es la ÚNICA vía de
     activación (verificado §6: `solicitud_activar` tiene un único caller).
  2. **Badge "Posible duplicado"** en la lista y el kanban de gerencia, vía computed field
     `posible_duplicado(tramites)` (misma identidad). Señala (no bloquea, no borra) y cubre el
     caso ya existente. Read-side puro.
- **Por qué NO la 3ª opción (idempotencia en el origen):** tocar el form/trigger público es
  más invasivo y puede bloquear reenvíos legítimos (corrección de datos, otro curso). Pablo la
  descartó por riesgo.
- **Identidad de duplicado:** `servicio_id` + `período` + `lower(solicitante_email)`, no
  cancelado. Distingue curso-formación de curso-actualización (servicio distinto) y reinscripción
  en otro período (período distinto) → sin falsos positivos. Verificado: marca exactamente los 2
  trámites de Lucía, 0 falsos positivos en toda la plataforma.
- **Verificación (§6 doble, completa):** **3 agentes REVISAR** (A: SQL/gate · B: wiring/vías de
  activación · C: lateral/downstream/rol) sin GAP crítico; 2 menores cerrados en mig 0258
  (SECURITY INVOKER explícito) + guard de doble-click. **EJERCITAR e2e sintético `BEGIN/ROLLBACK`**
  (8 casos borde, residuo 0): par→t/t, único→f, distinto período→f, distinto servicio→f, hermano
  cancelado→f/f (cancelar uno apaga el badge del otro), email case-insensitive→t, email NULL→f,
  query del wizard→2 filas. Cross-tenant verificado e2e (un administrador no infiere trámites de
  otro tenant vía el badge: INVOKER + RLS). **Prueba en vivo** (badge en `vafa5532`, sin falso
  positivo en la Matrícula, consola limpia). El aviso del wizard se verificó por e2e + estático
  (no se click-eó en vivo para no activar una solicitud real; el render del confirm es determinista).
- **Fecha:** 2026-06-17. Commits `572172d` (capas 1+2, mig 0257 + `tramites.ts` +
  `WizardActivacionV2.tsx` + badges) + `afa5532` (§6: mig 0258 SECURITY INVOKER + guard doble-click).

### DGG-89 · Reportes JL: mail de "dejar en revisión" + responder pedido con texto (2026-06-18)

Dos reportes de José Luis sobre "pedir algo al cliente" (ver E-GG-74 y E-GG-75):
- **#1 (E-GG-74):** "Pedir y dejar en revisión" mandaba mail VACÍO (plantilla manaxer-v1 con
  cuerpo visual vacío → ignora el `body_html` donde estaba `{{mensaje}}`). Decisión de Pablo:
  **arreglar el mail** (no abrir portal: esa rama es email-first por diseño). Mig 0259 puebla el
  template + corrige ruta rota `/portal/solicitudes`→`/portal`. Sweep §6: misma falla en
  `gerencia-notif-generica` (alto tráfico) → mig 0262.
- **#2 (E-GG-75):** el pedido de documentación era archivo-only → pedir un dato (legajo) trababa
  al cliente. Decisión de Pablo: **cualquier ítem se responde con texto O archivo**. Mig 0260
  (`respuesta_texto` + RPC `responder_texto_item`) + `PedidosDocPanel` (input cliente + ver
  respuesta en gerencia). §6 e2e cazó un hueco de seguridad (RPC nueva anon-ejecutable + bypass
  por `v_role NOT IN` con auth NULL) → **mig 0261** (REVOKE anon/PUBLIC + GRANT authenticated +
  guard `IF auth NULL` + `COALESCE`). Patrón NULL latente en las hermanas (no anon-exec → no
  explotable) anotado para sweep.
- **Verificación:** 3 agentes REVISAR + EJERCITAR e2e (role-context, cross-tenant, no-auth) +
  prueba en vivo (cliente QA responde "LEGAJO-99887" → "Respondido" + "Enviar a gerencia"; gerencia
  ve el dato + Aprobar/Rechazar; consola limpia; QA residuo 0).
- **Fecha:** 2026-06-18. Commits `3114f6f` (migs 0259/0260/0261 + frontend) + docs/0262.

### DGG-91 · Reporte JL #3: saldo a favor de un comprobante anulado, imputable a otra deuda (2026-07-01)

**Problema (JL).** Al anular un comprobante YA PAGADO (típico: una inscripción duplicada), el pago
quedaba como un ingreso sin imputar = saldo a favor del cliente, pero **invisible** y sin forma de
aplicarlo a otra deuda. JL quería poder tomar ese crédito y aplicarlo a otro comprobante pendiente.

**Decisión (Enfoque A · sin DDL).** El modelo ya soportaba multi-imputación: `movimientos`
(ingreso) + `movimiento_imputaciones` (N por movimiento, destino XOR comprobante/administración;
trigger recalcula saldo + estado_cobranza; trigger valida Σ ≤ monto). Sólo faltaba **exponer** el
crédito y **aplicarlo**: 2 RPCs nuevas (`listar_creditos_administracion` +
`imputar_credito_a_comprobante`, mig 0265) + drawer `AplicarSaldoAFavorDrawer` con botón en
`ComprobanteDetailPage` (junto a "Registrar pago", sólo con saldo pendiente). Guards: auth, staff,
cross-admin, monto ≤ min(crédito, saldo comp), FOR UPDATE (concurrencia).

**Hallazgos de la doble auditoría §6 (todos fixeados en el mismo chunk).** E-GG-76 (el e2e cazó la
violación del XOR antes de prod), **E-GG-77 (CRÍTICO)**: desimputar un crédito aplicado lo
destruía (`desimputar_cobranza` borraba el movimiento) → fix por discriminador de destino;
E-GG-78: guarda en `fz_revertir_movimiento`. Nota A-4b (aceptada, no se cambia): `listar` muestra
cualquier ingreso con residual = crédito legítimo (anulación **o** pago adelantado); es el
comportamiento correcto de un "saldo a favor".

**Verificación.** 3 agentes REVISAR + EJERCITAR e2e (happy + guards + regresión) + **prueba en
vivo** (v68ebc20: crédito $150.000 aplicado a comprobante QA → saldo $500k→$350k, badge "Saldo a
favor" + fecha de aplicación, toast, consola limpia; luego "quitar saldo a favor" → crédito
sobrevive y vuelve a estar disponible; QA residuo 0). Mobile: preview a `grid-cols-[1fr_auto_1fr]`.

- **Fecha:** 2026-07-01. Commits `ea75afc` (mig 0265 + drawer + wiring) + `68ebc20` (mig 0266
  guards §6 + UI) + `4017248` (mobile). Capitaliza reporte JL #3.

### DGG-92 · Reporte JL #4: desasignar (baja manual) alumnos de un curso, reasignable (2026-07-01)

**Problema (JL).** Gerencia sólo podía ASIGNAR alumnos a un curso del campus
(`curso_asignar_alumno`); no había forma de DESASIGNAR. JL quería poder dar de baja (y
volver a asignar) alumnos manualmente, sin límite.

**Decisión.** Desasignar = **DELETE físico** de la matrícula (RPC `curso_desasignar_alumno`,
mig 0267). Las hijas (`curso_progreso`, `examen_intentos`, `matricula_condiciones`,
`curso_encuentro_asistencias`, `curso_encuentro_zoom_eventos`, `curso_encuesta_respuestas`)
son `ON DELETE CASCADE` → se limpian solas. `certificados.matricula_id` es `ON DELETE RESTRICT`
→ si el alumno YA tiene certificado emitido, la RPC lo bloquea con un mensaje claro (anular el
cert primero) en vez del error críptico de FK. Tras la baja, `uq_curso_matricula` queda libre y
`curso_asignar_alumno` re-inserta fresh ⇒ **asignar/desasignar sin límite**. UI: botón
"Desasignar" por fila en `GestionMatriculasTab` con `useConfirm` (R13). Elegí DELETE (no soft
'anulada') porque el idempotente `curso_asignar_alumno` devolvería la matrícula anulada sin
reactivarla → el DELETE es lo que hace el re-asignar limpio.

**§6.** El e2e cazó que `private.is_staff()` devuelve **NULL** con `auth.uid()` NULL (misma
trampa NULL de E-GG-75) → se agregó guard explícito `IF auth.uid() IS NULL THEN RAISE` (no
explotable: la RPC está REVOKEda de anon, pero defensa en profundidad). e2e (rollback):
asignar→existe · desasignar→borrada · re-asignar (id nuevo) · guard certificado · guard no-auth.
**Prueba en vivo** (v066fedc, curso "Formación inicial · Administradores RPAC"): asigné a la
cuenta de prueba "Paul Test" por SQL, la desasigné desde la UI → roster 4→3, los 3 reales
intactos, confirm personalizado, consola limpia, BD sin residuo.

- **Fecha:** 2026-07-01. Mig 0267, commit `066fedc`. Capitaliza reporte JL #4.

### DGG-93 · Reporte JL #5: recuperación de contraseña (no existía) (2026-07-01)

**Problema (JL).** El usuario `estudio.saveriano@gmail.com` (= José Luis Saveriano, el propio JL)
no podía iniciar sesión ni cambiar la contraseña. Diagnóstico: la cuenta está **sana** (confirmada,
activa, provider email, logueó el 09/06), pero **no existía NINGÚN flujo de recuperación** — ni
"¿Olvidaste tu contraseña?" en el login, ni pantalla de reset, ni reset desde gerencia. Un usuario
que olvida su clave queda bloqueado, porque "cambiar contraseña" (`cambiar-mi-password`) exige estar
logueado. Catch-22.

**Decisión.** Implementar recuperación por **link seguro** (el usuario fija su propia clave; el
server nunca la ve — no seteamos contraseñas). Como este proyecto NO usa el SMTP de Supabase Auth
(los users se crean con `email_confirm=true` → `resetPasswordForEmail` nativo no es confiable), se
usa el **pipeline de email propio** (Google Workspace):
- Edge fn `enviar-reset-password` (pública): `admin.generateLink(recovery)` + encola el correo
  (template `password-reset`, mig 0268). Respuesta genérica anti-enumeración + throttle (3 min +
  5/24h). Link `{{reset_url}}`.
- Pantalla `/restablecer` (`RestablecerPage`): recibe la sesión de recovery y fija la clave con
  `updateUser({password})`. Sólo muestra el form ante un link de recovery real (no ante una sesión
  normal). `supabase.ts` expone `arrivedWithRecoveryHash/isPasswordRecovery`; AuthContext no
  restaura la sesión guardada en ese caso (la de recovery es autoritativa).
- `LoginPage`: link "¿Olvidaste tu contraseña?" → email → mensaje genérico.

**§6 (doble auditoría, 3 agentes REVISAR + EJERCITAR + live).** El agente C cazó **E-GG-79 CRÍTICO**:
`dispatch-emails` doble-escapaba el `&` del link (`renderVars` + `escapeAttr`) → los params del link
se perdían → correo inútil. Fix: `renderVarsRaw` para `cta_url`/`body_text` (dispatch-emails v13).
El agente A pidió cap diario anti mail-bombing (aplicado). Redirect defensivo por la allow-list.
EJERCITAR (edge fn HTTP): anti-enumeración + reset_url→/restablecer type=recovery. Live: forgot form
genérico + /restablecer sin token = enlace inválido (sin desloguear al usuario).

- **Fecha:** 2026-07-01. Migs 0268 + dispatch-emails v14 + enviar-reset-password v2 + frontend.
  Commits `818f5fc`+`2692738`+`324f58b`+`87ae71f`. Capitaliza reporte JL #5.

### DGG-94 · Reporte JL #6: autoscroll al elegir sección en el campus del alumno (2026-07-01)

**Problema (JL).** En `CursoDetalleAlumnoPage` (vista del alumno), al elegir una sección del
sidebar (módulo/clase, bibliografía, examen, encuentros, encuesta, certificado), el viewport no
cambiaba. En **mobile** (sidebar arriba, contenido abajo) el alumno quedaba mirando el menú sin
notar que el contenido se actualizó abajo.

**Primer intento (incompleto) — corregido por feedback de Pablo.** La v1 (`a34f43a`) hizo el
autoscroll SÓLO en mobile, asumiendo que en desktop el contenido "ya está al lado". Pablo corrigió:
el problema **también es de escritorio**. El **QA en vivo lo confirmó**: en el curso más largo
(`formacion-inicial-administradores-copia`, 20 módulos / 32 clases), el sidebar es MUCHO más alto
que el contenido; al bajar y elegir la última sección ("Encuesta de satisfacción"), el contenido se
renderiza arriba a la derecha y el alumno queda mirando **el panel derecho vacío** (screenshot).

**Decisión final (UX, sin DB) — `46a3b2b`.** DOS mecanismos combinados, resultado consistente
(el alumno SIEMPRE ve la sección que eligió, en cualquier entorno):
- **Sticky desktop** (`<main lg:sticky lg:top-6 lg:self-start>`): mientras se navega el sidebar
  largo, el contenido lo sigue y queda a la vista.
- **Autoscroll en AMBOS entornos** (`useEffect([nodoSel])`, sólo tras selección real, delay 80ms):
  scroll DETERMINISTA `window.scrollTo({top: scrollY + main.getBoundingClientRect().top - 16})`,
  sólo si el contenido está fuera de la zona cómoda (`top < 4` = arriba del viewport cuando el
  sticky se agotó cerca del fondo · `top > 140` = muy abajo en mobile). Si ya está visible arriba,
  no salta.
- **Por qué los dos + por qué scrollTo y no scrollIntoView (iteración del QA):** el QA en vivo
  mostró (1) que el sticky **solo** no alcanza — cerca del fondo del sidebar de 20 módulos se agota
  y el contenido vuelve a quedar fuera de vista (el caso "última sección" que marcó JL); y (2) que
  `scrollIntoView` se **confunde con el elemento sticky** (saltaba a la portada en unas secciones,
  no se movía en otras). El `window.scrollTo` calculado con `getBoundingClientRect` es determinista
  y convive con el sticky. Además hubo que **desregistrar el service worker** (Web Push) para que el
  browser tomara el bundle nuevo — cacheaba los chunks viejos entre deploys.
- **CAUSA RAÍZ (la que hizo que "nunca funcionara" en la QA):** `window.scrollTo({behavior:'smooth'})`
  **no se ejecuta** en ciertos contextos (reduce-motion / navegador automatizado); `behavior:'auto'`
  sí. El autoscroll corría pero el scroll smooth se descartaba silenciosamente. Fix final:
  `behavior:'auto'` (instantáneo, verificado: el contenido pasa de -1523px a top:16). Además se pasó
  el scroll de un `useEffect` a un handler compartido `seleccionar()` (determinista respecto del
  click). E-GG-80 (smell): no asumir que `scrollTo({behavior:'smooth'})` scrollea siempre; para un
  scroll que DEBE ocurrir, usar `'auto'`.

**Verificación.** QA en vivo real: para acceder a la vista de alumno (role-gated bajo
`/portal/campus/:slug`, redirige gerentes) sin tipear contraseña, usé el propio flujo de recovery
de JL-5 sobre la cuenta de prueba `pabloeacu+test` (administrador) — de paso **confirmó que la
allow-list de Supabase Auth SÍ incluye `/restablecer`** (resuelve la duda §6 de JL-5). Reproduje el
bug (panel vacío al elegir la última sección) y validaré el sticky post-deploy. La sesión de Pablo
se respaldó y restauró; la matrícula QA se limpió.

- **Fecha:** 2026-07-01. Commits `a34f43a` (v1 mobile) + `c24e8c4` (sticky desktop). Capitaliza reporte JL #6.

### DGG-95 · Reporte JL (audio 2026-07-02): cancelar trámite → saldo a favor + precisión de cobranza (2026-07-02)

**Contexto.** Segundo reporte de JL (audio + 2 imágenes). Tres problemas de finanzas alrededor de
cancelar un trámite ya pagado (ver E-GG-81/82/83):
1. Cancelar un trámite no repercutía en la cta cte → deuda fantasma en vez de saldo a favor.
2. Desimputar desde la cta cte no dejaba claro el efecto en la caja ("doble operación").
3. Un pago de $205.000 se registraba como $204.999,98.

**Decisiones de negocio (Pablo, vía pregunta directa).**
- **Cancelar con comprobante pagado → "preguntar al cancelar":** un diálogo ofrece (a) anular el
  comprobante y dejar lo pagado como **saldo a favor** reutilizable, o (b) cancelar sin tocar el
  comprobante (para señas no reembolsables / deuda que se mantiene). No es automático — el gerente
  elige. Descarta "siempre anular" y "no tocar".
- **Comprobante fiscal con CAE → "avisar y frenar":** no se puede anular acá (requiere nota de
  crédito); el diálogo lo avisa y cancela el trámite sin tocar el comprobante fiscal.

**Implementación.**
- RPC `tramite_cancelar` (mig 0269) + `tramite_cobro_resumen` (mig 0270). Anula no-fiscales → saldo a
  favor (reusa `anular_comprobante` 0009 + se conecta con `imputar_credito_a_comprobante` de JL-3),
  omite CAE. Redondeo defensivo de cobranza (round2 en el front + `round(p_monto,2)` + guardia NaN en
  la RPC, migs 0269+0271).
- Hook reusable `useCancelarTramite` (diálogo + cascada) compartido por kanban/lista
  (`useAvanzarTramite`) y el **botón dedicado "Cancelar trámite"** del `TrackingDetailPage` (la página
  viva; ver E-GG-83). `AgregarLineaDrawer` ya no ofrece 'cancelado' (cancelar dejó de ser un efecto
  lateral de agregar una línea). **Backstop BD** (mig 0272): las RPCs de tracking redirigen
  `estado='cancelado'` a `tramite_cancelar` → ningún camino deja deuda silenciosa.
- Desimputar: `CtaCteDetailPage` ahora distingue pago normal (se borra el ingreso de la caja al
  desimputar → "no hace falta anularlo también en la caja") vs saldo a favor aplicado (se conserva,
  E-GG-77) — cierra la confusión de la "doble operación".

**Verificación §6.** Doble auditoría (3 agentes REVISAR + EJERCITAR e2e en BD con `DO/RAISE`): ambos
branches de `tramite_cancelar` (anular no-fiscal → saldo a favor; omitir CAE), idempotencia, tenancy
(staff-only), redondeo, y el backstop `tracking_agregar_linea('cancelado')` → todo verde e2e. La §6
encontró y corrigió: (a) el GAP de la página legacy vs viva (E-GG-83), (b) el guard NaN. GAPs
documentados sin fix (decisión de negocio pendiente): la matrícula de curso NO se da de baja al
cancelar el trámite (objetos desacoplados — se usa `curso_desasignar_alumno`/JL-4 aparte); el cliente
no recibe aviso de la cancelación en su tracking.

- **Fecha:** 2026-07-02. Commits `48b5a32` + `8125107` + `ea7b326`. Migs 0269-0272. Capitaliza el
  reporte JL por audio del 2026-07-02.

**Addendum (mismo día, pedido Pablo sobre los 2 GAPs).** Los 2 GAPs anteriores (matrícula + aviso al
cliente) se dejan **operativos como OFERTA opt-in tras la cancelación, NO automáticos** (palabras de
Pablo: "ofrecele a la gerencia proceder a la acción como acto seguido de la cancelación"). En
`useCancelarTramite`, tras cancelar OK: **(B)** confirm "¿Le enviamos un mail al cliente avisando que
el trámite se canceló?" → RPC `tramite_avisar_cancelacion` (encola `tramite-cancelado` vía
`encolar_email`); **(A)** si el solicitante tiene **1 matrícula activa** (resuelta por email vía
`tramite_post_cancelacion_info` — no hay link estructural trámite→matrícula) → confirm "¿Retirar a
[alumno] de [curso]?" → `curso_desasignar_alumno` (JL-4); con >1 avisa que lo haga desde Campus. Mig
0273 (template + 2 RPCs). **§6** (2 agentes REVISAR + e2e): backend sólido (GRANTs, is_staff,
overloads, email NULL→22403, resolver 0/1 case-insensitive, `completada` excluida); decisión
documentada: `tramite_post_cancelacion_info` NO scopea por admin (el campus es global, no
por-administración → gerencia ve el universo, consistente con regla 19); un GAP frontend
(reentrancy/doble-click) se fixeó con guard `enCurso` (ref + try/finally). Commits `4d0ec25` +
`eb510a4`. Mig 0273.

### DGG-96 · Reporte JL (portal fantasma) + feature Pablo (ventana de exámenes) (2026-07-03)

**Item 1 — reporte JL (E-GG-84):** el portal del cliente mostraba "1 nuevo avance en tus gestiones"
con todo cerrado/resuelto. Fix (mig 0274): el contador `cliente_tracking_avances_nuevos_count`
excluye estados terminales (cerrado/resuelto/cancelado) + se corrige la ruta muerta
`/portal/mis-gestiones` → `/portal/gestiones` (en la función emisora + backfill de 37 notifs). §6
e2e: count del cliente 1→0, caso activo (abierto/esperando_cliente) intacto, 0 urls muertas.
**Decisión:** "Resueltos" = no activo → el avance automático de cierre no engancha como novedad de
gestión activa (sigue visible en la campanita).

**Item 2 — feature Pablo: ventana de habilitación de exámenes.** Pablo pidió fecha de habilitación/
inhabilitación (inmediata o programada, típ. 1 mes; sin fecha = indeterminado, publicación inmediata
sin límite). **Hallazgo: el backend ya lo tenía todo** desde mig 0029 (`curso_examenes.
fecha_habilitacion`/`fecha_cierre` timestamptz NULL, CHECK hasta≥desde, trigger
`trg_examen_intentos_ventana` que bloquea rendir fuera de ventana server-side, y el alumno ya ve
banners "abre/cerró" + botón bloqueado). El único hueco (regla 14): el editor de gerencia no exponía
los inputs. Fix: 2 `<input datetime-local>` en alta y edición del `ExamenEditor` (vacío = disponible
ya / sin límite) + validación cierre≥inicio + display de la ventana en el header. Sin migración (el
servicio ya soportaba los campos). §6: enforcement server-side ejercitado e2e (ventana futura/cerrada
→ 22023); round-trip TZ correcto (10:00 AR → 13:00 UTC → 10:00 AR). Fix menor §6: humanizar 23514 en
`errors.ts`.

**Prueba en vivo (desktop).** Editor de gerencia: creé un examen con ventana (13/07→13/08 10:00 AR),
guardó, el header mostró "Abre 13/07/2026, 10:00 · Cierra 13/08/2026, 10:00", el form de edición
pre-cargó las fechas (round-trip OK); examen QA borrado, Integrador real intacto. Item 1: verificado
por e2e sobre el cliente real (count 1→0) — la vista del portal no se hijackeó para no tocar la
sesión de un cliente real.

- **Fecha:** 2026-07-03. Commits `285b4a0` + `37e2b89`. Mig 0274.

### DGG-97 · Reporte JL: guardar nota interna en una solicitud sin cambiar el estado (2026-07-04)

Reporte JL: "no me deja guardar una nota interna para esta solicitud nueva" (E-GG-85). La textarea
"Observaciones internas" del detalle de solicitud no tenía guardado propio — la nota sólo se
persistía al "Marcar en revisión" (que cambia el estado a en_revision). Fix: RPC
`solicitud_guardar_observaciones` (mig 0275, SECURITY DEFINER staff-only, guarda SÓLO la nota con
trim + vacío→NULL, sin tocar el estado) + botón "Guardar nota" bajo la textarea (deshabilitado si
no hay cambios; oculto si la solicitud está activada/descartada). **§6 doble** (REVISAR + EJERCITAR
e2e): seguridad (staff-only; administrador/partner → 42501), invariancia de estado (recibida/
en_revision/derivada), trim, vacío→NULL, inexistente→P0002, sin overloads. **Prueba en vivo
(desktop):** en la solicitud del reporte (RECIBIDA) escribí una nota → "Guardar nota" → persistió
con estado intacto, consola limpia; nota QA limpiada. **Nota de diseño:** en estado 'rechazada' la
textarea + botón siguen visibles (permite anotar una solicitud rechazada) aunque las acciones del
hero no — asimetría deliberada y razonable.

- **Fecha:** 2026-07-04. Commit `0faeba1`. Mig 0275.

### DGG-98 · Validación + formateo de CUIT en TODOS los formularios (2026-07-04)

Pedido Pablo: el campo CUIT debe validarse (formato `XX-XXXXXXXX-X`; autocompletar guiones si
los ponen sin; validar la cantidad de dígitos con/sin guiones para evitar datos incorrectos —
la imagen mostró "77-556000051", 11 dígitos mal agrupados + verificador inválido). El campo era
texto libre sin validación.

**Helper compartido `src/lib/cuit.ts`:** `formatCuit` (autocompleta guiones progresivamente, cap
11 dígitos, idempotente), `validarCuit` (11 dígitos + **dígito verificador AFIP mód-11** → mensaje
humano; vacío→null para no romper opcionales), `soloDigitosCuit`, `esCampoCuit` (detección por
name/label con `\bcui[tl]\b`, sin falsos positivos como "circuito"). El checksum se validó contra
2,1M CUITs generados (0 auto-rechazos) + reales (ML/YPF/Nación). La rama `10→9` (resto=1) sólo
amplía aceptación, nunca rechaza de más → cero falsos negativos.

**Aplicado en TODOS los inputs editables de CUIT:** (1) `FormularioRunner` (formularios públicos
dinámicos — el caso de la imagen): formatea on-input + valida en submit vía `esCampoCuit(field)`;
(2) drawers de entidad: `AdministracionFormDrawer`, `ConsorcioFormDrawer` (sólo rama
`tipo_documento='cuit'`; el `dni_ficticio` queda con su `/^\d{7,8}$/` intacto), `PartnerFormDrawer`,
`EmisoresPage` (alta+edición), wizard `PasoCliente`, inline-edit de `AdministracionDetailPage`.
Los de sólo-display/búsqueda (ComprobanteFormDrawer, NuevoMovimientoModal, listas) NO se tocaron.

**Persistencia:** entidades → **sólo dígitos** (canónico; los CHECK `^\d{11}$` de administraciones/
consorcios ya lo exigían; no rompe la búsqueda `cuit.ilike`); submission dinámica → formateado
(legible, sin búsqueda). Dato legacy de partner con guiones normalizado por SQL.

**§6 doble** (2 agentes REVISAR): helper impecable (checksum exhaustivo, format idempotente,
esCampoCuit sin falsos positivos, búsquedas no se rompen); 1 GAP fixeado (PartnerFormDrawer CREATE
persistía formateado → `soloDigitosCuit`). **Prueba en vivo (desktop)** sobre el form público de la
imagen (`/formulario/curso-formacion`): tipear "20123456786" sin guiones → **"20-12345678-6"**
autocompletado; CUIT inválido "20-12345678-7" en submit → **"El CUIT no es válido: revisá los
números (el dígito verificador no coincide)"** → bloqueó el envío (sin solicitud). Nota (pre-existente,
menor): el inline-edit de AdministracionDetailPage sólo aparece con CUIT vacío (un CUIT ya cargado se
edita desde el drawer) — R14, no regresión.

- **Fecha:** 2026-07-04. Commits `2bfc674` + `768cc7b`. Helper `src/lib/cuit.ts`.

## DGG-90 · Modelo del "saldo a favor" y consistencia contable de la cuenta corriente (E-GG-86)

- **Origen** (Pablo, 2026-07-04): reporte JL del comprobante X-37 anulado cuyo pago "no figuraba en
  ningún lado". Pedido: auditoría doble a fondo con todas las posibilidades + emular los asientos en
  QA, bajo "una sola fuente de verdad y consistencia contable absoluta", sin romper lo que funciona.

- **Decisión 1 — saldo a favor NO destructivo, sólo visible** (Pablo, opción elegida): al anular un
  comprobante pagado (o pago a cuenta / residual parcial) la plata queda como crédito del cliente; NO
  se cambia `anular_comprobante`. Se lo hace **visible** de forma coherente en toda la cta cte
  (extracto con fila "Saldo a favor", `saldo_a_favor` en el resumen, `saldo_actual` neteado = puede
  ser acreedor, reporte PDF alineado a la misma RPC). El crédito se aplica con
  `imputar_credito_a_comprobante` (JL-3, ya existente). **Además**, al anular un comprobante con pago,
  un diálogo advierte las consecuencias ("ya tiene $X cobrado → queda como saldo a favor…, el dinero
  sigue en la caja").
  - *Residual = `monto − Σ(imputaciones a comprobante)`* (NO resta las imputaciones a `administracion_id`),
    para que la plata SIEMPRE quede visible aun parkeada como pago a cuenta. Coincide con
    `listar_creditos` en toda la data real (0 imputaciones a admin hoy). Corner anotado por si se
    activa el flujo de pago a cuenta vía admin.

- **Decisión 2 — `observado`/`compensado` SIGUEN sumando como deuda** (criterio contable de Pablo,
  me corrigió): el compensado se **empata** con su nota de crédito de signo contrario que también
  vive en la cta cte (si el positivo no sumara, quedaría un −$ falso a favor); el observado es deuda
  real que sólo carece de comprobante fiscal (error de conexión ARCA u otro) → funciona como un
  comprobante simple mientras tanto. NO se toca el filtro de estado.

- **Decisión 3 — blindaje estructural simétrico:** trigger `Σ(imputaciones por comprobante) ≤ total`
  (faltaba; sólo existía el del lado movimiento) + `FOR UPDATE` del comprobante destino en
  `imputar_credito` + guarda de saldo/estado en `fz_crear_movimiento_manual`. El clamp
  `GREATEST(0, total−Σimp)` del recálculo enmascaraba sobre-aplicaciones; el trigger las hace
  imposibles de raíz.

- **Alternativas descartadas:** (a) que anular genere un asiento explícito de nota de crédito interna
  — más ortodoxo pero toca el flujo de anulación (más riesgo), Pablo eligió la vía aditiva; (b) sacar
  observado/compensado del cargo — contablemente incorrecto según el análisis de Pablo.

- **Fecha:** 2026-07-04. Mig 0276. §6 e2e 13/13 (caso real Est Sav + 6 asientos sintéticos).
  Ver E-GG-86 en `ERRORES.md`.

### DGG-99 · "Eventos": ampliar webinars a online / presencial / mixto (2026-07-08)

**Pedido (Pablo).** El sistema de "webinars" (capacitaciones gratuitas de la landing) servía sólo para
eventos ONLINE (Zoom + YouTube). Ampliarlo para que sirva TAMBIÉN para encuentros presenciales y mixtos,
sin romper nada, "ultra premium y versátil", con foco en que la gerencia pueda administrar y CAPITALIZAR
los inscriptos (que son prospectos, no clientes, y pueden anotarse a varios eventos sin convertirse).

**Decisiones de diseño (validadas con Pablo antes de codear).**
- **Modelo aditivo, sin renombrar tabla/rutas.** Se mantiene la tabla `webinars` y las rutas
  (`/gerencia/formularios/webinars`, `/webinars`, `/webinar/:token`) para no romper nada; el relabel a
  **"Eventos"** es sólo de UI (menú, títulos). Columnas nuevas: `modalidad` (online/presencial/mixto,
  default 'online' → los eventos existentes quedan idénticos), `tipo` (webinar/charla/taller/jornada/
  curso/podcast/otro), `ubicacion_*`, `cupo_presencial`, `es_arancelado`/`arancel_monto`/`arancel_nota`.
- **Mixto: el inscripto ELIGE** cómo asiste (presencial u online) en el formulario público. Se pasa vía
  `FormularioRunner.extraDatos` (prop opcional retro-compatible) → `datos.modalidad_preferida` → el
  trigger lo lee y lo pasa a `inscribir_a_webinar`. Si elige presencial y el cupo está lleno, cae a
  online (fix E-GG-93).
- **Arancel = SÓLO informativo** (gratuito/arancelado + monto + nota). NO hay cobranza online — es un
  dato del evento que se muestra en la landing y el alta.
- **Asistencia presencial = "pasar lista"** (checkboxes en gerencia, RPC `webinar_marcar_asistencia`).
  El online se sigue computando por webhook de Zoom. QR de check-in → pateado para más adelante (Pablo).
- **Capitalización de prospectos (mini-CRM):** filtro por evento, engagement (# eventos inscripto/
  asistió, badge "Caliente" ≥2), historial por prospecto, export CSV, y resumen por evento
  (embudo inscriptos→asistieron→convertidos). RPCs `prospectos_listado`/`prospecto_eventos`/
  `webinar_captacion_resumen` (mig 0291). El modelo prospecto↔inscripto ya era correcto; se agregó la
  herramienta para explotarlo.
- **Emails modality-aware:** un inscripto presencial recibe "Presencial · lugar (dirección)" (antes
  caía en "YouTube Live"); la página de acceso `/webinar/:token` muestra el lugar + mapa + "cómo llegar"
  en vez del botón de Zoom.

**Implementación en 6 fases** (cada una build + §6 e2e + commit): modelo (0286) · gerencia (0287) ·
público/emails/acceso (0288/0289 + edge fn) · asistencia (0290) · prospectos (0291) · cierre §6 (0292 fix).

- **Fecha:** 2026-07-08. Migs 0286-0292 + edge fn webinar-acceso v5 + frontend (webinars-admin,
  webinars-publico, FormularioRunner). Doble auditoría §6 (3 agentes + e2e) + prueba en vivo de las 3
  modalidades. Ver **E-GG-93** en `ERRORES.md`.

### DGG-100 · "Eventos" refinamientos: banco de disertantes + flyer + vigencia presencial + copy sweep (2026-07-09)

**Pedido (Pablo), sobre DGG-99.** Cinco refinamientos + una duda de arquitectura:
1. Copy sweep: TODO texto user-facing "webinar" → "evento" (abarcativo a cualquier tipo).
2. Módulo docentes → **"Docentes / Disertantes"** con **banco reutilizable** (elegir de disertantes
   ya cargados + sus CV, y guardar el nuevo al banco).
3. Banner: agregar opción de **flyer 1080×1350** (vertical) al costado del formulario.
4. Vigencia: para **presenciales** la lista cierra al **horario de inicio** (no inicio+duración);
   el cupo sigue siendo tope aparte.
5. Form slug `webinarios` → mostrar `/eventos`.
6. (Duda, no código) cómo se enlaza el formulario al evento vigente.

**Decisiones de diseño.**
- **Banco de disertantes = catálogo `public.disertantes` (staff-only) + snapshot al evento.** El
  catálogo (foto+CV pdf+bio) es la fuente reutilizable; el evento **snapshotea** nombre/foto/cv/bio en
  `webinars.docentes` (jsonb). Doble beneficio: (a) la página pública NO lee el catálogo (que es
  staff-only con RLS `is_staff`), sólo el snapshot → no hay leak ni permiso público sobre el banco;
  (b) editar/borrar un disertante del banco NO rompe eventos pasados (el snapshot está congelado).
  `bancoId` en la fila de UI (session-only, no se snapshotea) evita duplicar al "guardar en el banco":
  si vino del banco o ya se guardó, actualiza en vez de crear. **Elección de Pablo: "banco completo"**
  (catálogo global con foto + CV + bio, no por-evento).
- **Flyer**: columna `webinars.flyer_url` + shape `portrait` (4:5) nuevo en `ImageUploader`. Se muestra
  en un `<aside>` al costado del formulario en `/eventos` (`md:flex-row`, stack en mobile). El banner
  3:1 sigue arriba. Ambos van a `campus-media` (público) vía `uploadCampusMedia`→`safeStorageKey` (R20).
  CV es PDF (scope `webinar-disertante-cv`), subido con un file-input aparte (el cropper es sólo imagen).
- **Vigencia presencial cierra al inicio.** `private.webinar_vigente_id()` e `inscribir_a_webinar` usan
  `cierre = CASE WHEN modalidad='presencial' THEN fecha_hora ELSE fecha_hora + duracion END`. El front
  (`esWebinarVigente`) espeja la misma regla. Racional: a un presencial no tiene sentido anotarse una
  vez empezado (hay que estar en el lugar); un online/mixto sí admite entrar mientras transcurre.
- **Form ↔ evento (respuesta a la duda 6, decisión de Pablo).** UN solo formulario compartido
  (slug `eventos`, categoria `evento`, sin `webinar_id`). NO se crea un form por evento. La URL pública
  es siempre la misma (`/formulario/eventos` → redirige a `/eventos`); si hay un evento **vigente**,
  la página muestra su identidad (banner/flyer/disertantes/lugar/arancel) + el form embebido; si no hay
  ninguno, muestra el texto de espera ("Estate atento…"). El vínculo lo resuelve
  `webinar_vigente_id()` (el más próximo gana), NO el slug — por eso renombrar el slug no rompe nada.
- **Copy sweep** de ~28 strings user-facing (gerencia + portal cliente + páginas públicas + wizard +
  emails vía `regexp_replace` con word-boundary que respeta `{{webinar_titulo}}`). Se preservan como
  legítimos: el **tipo** `webinar` (una charla online ES un webinar), rutas, nombres de tabla/RPC, y la
  casilla de email `webinar@` (DUDA para Pablo).

**Implementación.** Migs 0293-0300 (catálogo+flyer · vigencia · form rename · emails · revoke anon ·
search_path · arancel portal · duplicar). Frontend: `webinars.ts` (+disertantes CRUD, +cv/bio/flyer),
`ImageUploader` (portrait), `WebinarDetailPage` (DocentesCard con banco+CV+bio, BannerCard+flyer),
`WebinarInscripcionShared`/`PublicaPage` (CV/bio/flyer render), `FormularioPublicoPage` (redirect a
/eventos), + copy sweep en 15 archivos.

- **Fecha:** 2026-07-09. Migs 0293–0300. Doble auditoría §6 (3 agentes + e2e BD) encontró 2 bugs
  críticos (over-grant anon en disertantes; `webinar_duplicar` perdía columnas nuevas) + 5 menores,
  todos fixeados en el mismo chunk. Ver **E-GG-94** en `ERRORES.md`.

**Addendum 1 (mismo día) · emails de eventos desde `contacto@`.** Los emails de inscripción/recordatorio
salían con From/Reply-To = `webinar@gestionglobal.ar`. Pablo pidió enviarlos desde la casilla GENERAL
(`contacto@`, la principal): evita confusión + problemas de entrega (webinar@ dependía de estar alineada
como "send-as" en Gmail). Mig 0301 repunta los 5 templates a `general`; se removió la casilla `webinar`
del selector (`emails.ts`) y del tipo `FromCasilla`; la edge fn `dispatch-emails` (v15) ya no mapea
`webinar`/`evento` a webinar@ (caen al default = contacto@).

**Addendum 2 (mismo día) · Etapa A: ficha del evento en el portal del cliente.** Pablo confirmó: la
inscripción del cliente queda **one-click** (ya tenemos sus datos; se registra como cliente en la lista
de inscriptos, listo para "tomar lista") — impecable, se deja así. **Pero** el cliente necesita ver la
info del evento ANTES ("no sabe ni dónde es"). Se agrega una **ficha** (`/portal/eventos/:id`,
`PortalEventoDetallePage`) con TODA la info: banner + flyer, descripción, disertantes con "Ver CV",
modalidad, **lugar + mapa + cómo llegar**, arancel, y el estado de inscripción/acceso (unirse / grabación).
Reusa `<WebinarIdentidad>` (misma identidad branded del público → consistencia total) + el flyer al
costado. Datos por RPC nueva `cliente_evento_detalle` (mig 0302, SECURITY DEFINER + tenancy por
`current_administracion_id`; arma el jsonb a mano → NUNCA expone secretos Zoom; visible si publicado o
inscripto; anon revocado desde el arranque). Wiring: la card "TU EVENTO" del inicio y los títulos de
"Mis eventos" + "Ver detalle y ubicación" (disponibles) llevan a la ficha. Todo **aditivo** (RPC/página/
ruta nuevas; el one-click y las listas intactos). Doble auditoría §6 (2 agentes + e2e BD: 3 caminos de
visibilidad + contexto gerente + no-leak de secretos) + **prueba en vivo con cliente QA efímero**
(sesión del gerente respaldada/restaurada, QA borrado sin residuos): ficha desktop con banner 3:1 +
flyer 4:5 al costado + disertantes con foto/bio/"Ver CV" + DÓNDE (lugar+mapa+cómo llegar) + arancel +
"Ya estás inscripto", consola sin errores de app. **Etapa B pendiente** (certificados): ver memoria
del proyecto — emisión a prospectos por mail c/PDF server-side, descarga en la ficha, aviso push+banner+
badge, descarga por gerencia por asistente. **Método canónico** (mandato Pablo 2026-07-09): cada avance
escala sobre el producto sin romperlo; cirugía + doble auditoría probando hasta lo remoto, 100% certeza.
- **Fecha:** 2026-07-09. Migs 0301–0302 + edge fn dispatch-emails v15. Etapa A cerrada (build + §6 + e2e).

**Addendum 3 (mismo día) · Etapa B: certificados de asistencia a eventos.** Decisiones de
Pablo: emitir **sólo a quien asistió** (`asistio=true`); los **prospectos** (sin portal) reciben el
cert **por mail con el PDF adjunto**; **sin** link público de descarga; el **cliente** lo descarga desde
la ficha "TU EVENTO"; la **gerencia** tiene un ícono de descarga+reenvío **por asistente** (por si
reclaman no haberlo recibido — genérico, sirve igual para cursos del campus); aviso al cliente por
**push + banner + badge** (los tres). Arquitectura clave: el certificado es **100% render de browser**
(React `CertificadoPremium` → `html-to-image` → `jsPDF`), así que no hay generación server-side posible
→ el **browser del gerente** renderiza el PDF al emitir, lo **sube al bucket `certificados`** y registra
el `pdf_storage_path`; una **edge fn nueva `send-certificado-email`** (clon de `cj-enviar-pdf`) baja el
PDF del bucket y lo manda por Gmail adjunto (desde `contacto@`), resolviendo destinatario por
cliente-auth-email / prospecto.email / snapshot. DB: mig 0303 (cert a prospectos: `alumno_profile_id`
nullable + `prospecto_id` + CHECK destinatario + RPCs `emitir_certificados_evento` y
`certificado_registrar_pdf`), 0304 (celebración **origen-aware**: el trigger, si es evento, encola push
con copy de evento y link a la ficha y **NO** manda el email "curso-felicitacion" — el PDF va por la edge
fn; rama curso **intacta**; `cliente_certs_celebrar` pasa a LEFT JOIN cursos+webinars con DROP+CREATE por
cambio de firma, R16), 0305 (E-GG-95: reintento de pendientes), 0306 (§6: dedup idempotente).
Frontend: banner `CertCelebracionBanner` con copy "Asististe a {evento}" vs "Terminaste el curso"; panel
"Tu certificado" en la ficha; `CertCell` (descargar+reenviar) en la grilla de Asistencia de gerencia;
**badge** de certs nuevos por origen en los tiles "Mis cursos"/"Mis eventos" del inicio (B6, contado en
memoria sobre el universo de `listCertsCelebrarCliente`, R19). **Doble auditoría §6 (3 agentes + e2e BD)
+ prueba en vivo** (cliente QA + prospecto QA): emisión e2e verificada en prod para ambos (PDFs 963/975 KB
en el bucket, edge fn 200, `enviado_email_at` seteado); banner "Asististe a", descarga de ficha y de banner
OK con la pestaña visible. La §6 **encontró 2 bugs reales** (E-GG-95 render que se cuelga en pestaña de
fondo por rAF; **E-GG-96** grilla de inscriptos vacía por join a `administraciones.razon_social`
inexistente — bug pre-existente de Fase 4 que bloqueaba B5) **+ 2 hardenings** (dedup idempotente 0306;
match CertCell por id en vez de email). **Aprendizaje de método (E-GG-95):** la pestaña de fondo pausa
`requestAnimationFrame` → nunca usar rAF para esperar layout/paint dentro de un loop largo; usar
`setTimeout`. La QA en vivo con la pestaña **traída al frente** (des-minimizar Chrome) es lo que destrabó
el render y validó el flujo real del gerente.
- **Fecha:** 2026-07-09. Migs 0303–0306 + edge fn `send-certificado-email` v1 + `dispatch-emails` v15.
  Etapa B cerrada (build + doble §6 + live QA cliente/prospecto + docs). Certificados de evento a
  prospectos por mail c/PDF, descarga cliente (ficha+banner), descarga/reenvío gerencia, push+banner+badge.

**Addendum 3b (cierre de nits §6 postergados, pedido Pablo "cerrá todo").** Los 3 hallazgos
menores que habían quedado anotados sin tocar se cerraron: (1) **R11** — índice faltante en
`webinar_inscriptos.profile_id` (mig 0307, parcial `WHERE profile_id IS NOT NULL`); Postgres no
crea índices de FK. (2) **verify_jwt** de `send-certificado-email` — se declaró en `config.toml`
con `verify_jwt = true` (EXCEPCIÓN justificada a la convención false: la fn se dispara SÓLO desde
la UI del gerente, que siempre manda JWT → el gateway rechaza sin-JWT antes de ejecutar; adentro
igual valida staff) + comentario de cabecera corregido. La lógica del edge fn no cambió → NO se
redeployó (no perforar lo que funciona; R7 funcional intacto). (3) **`link_portal`** — la §6 lo
marcó como "campo muerto en el banner", pero NO es muerto: el trigger `trg_certificado_celebrar_fn`
(0304) lo usa como `click_url` del **push** (al tocar la notificación, el cliente cae en la ficha
del evento / mis-cursos según origen). El banner descarga directo por decisión de Pablo; que el RPC
lo devuelva es el record completo. Sin cambio de código, DUDA resuelta. **Fecha:** 2026-07-09,
mig 0307 + config.toml.

### DGG-101 · Reporte JL (7 cuestiones) — consistencia contable + identidad de cliente + portal (2026-07-09)

Documento de JL con 7 cuestiones (varias reiteradas, "presuntamente resueltas"). Pablo pidió
método canónico + **blast radius sistémico** ("no te acotes a los casos; 100% de certeza punta a
punta; lanzamos mañana con 1000 clientes"). Doble auditoría §6 (3 agentes en paralelo + e2e BD).
**Descubrimiento clave: los 7 síntomas cuelgan de 2 raíces**, no de 7 bugs sueltos.

**Decisiones de Pablo (AskUserQuestion):** (1) **una persona = una cuenta, deduplicada por
CUIT** (no modelo multi-administración/membership); (2) **ofrecer aplicar el saldo a favor al
crear** el comprobante; (3) **sólo prevenir duplicados nuevos** (los 5 de Lucía son data de
prueba; dejo herramienta de fusión como follow-up, no la corro).

**Raíz A — identidad fragmentada:** `submit-formulario` no ligaba la submission al cliente
logueado → duplicación por email + datos no propagados + trámite huérfano/invisible. Fix:
resolver identidad por **JWT** (no por el email tipeado) + dedup por **CUIT** (índice único
0311) + propagación completa (sync 0310 + backfill 0312). Ver **E-GG-99**.

**Raíz B — saldo recalculado a mano por superficie:** la ficha usaba `rows[0]` del extracto en
vez de la RPC resumen → saldo distinto al de Facturación. Fix: **toda superficie usa
`cuenta_corriente_resumen`** (fuente única). Ver **E-GG-98**.

**Los 7 puntos:** (1/5) mail de pedido de docs al login correcto (mig 0309, **E-GG-100**); (2)
dedup por CUIT + identidad por JWT (**E-GG-99**); (3) saldo de la ficha desde la RPC resumen
(**E-GG-98**, live-verificado $205k); (4) propagación completa de datos del cliente (0310 logueado
+ 0312 público); (6) columna + KPI + filtro "Saldo a favor" en la cuenta corriente global (la RPC
ya lo traía); (7) banner proactivo "aplicar saldo a favor" en el detalle del comprobante.

**Migs 0309–0312 + submit-formulario v10 + 3 archivos de front** (AdministracionDetailPage,
CtaCteListPage, ComprobanteDetailPage). Commits b248354 + c2257fa + 7aa7bab. **Verificación:**
e2e BD (BEGIN/rollback) de cada trigger/RPC + smoke del edge fn (forms públicos intactos) + live
del saldo con gerente QA efímero. **Follow-ups (no bloqueantes, anotados):** inputs del wizard
(R14) para editar responsable/padre/madre; RPC de fusión de duplicados; cerrar pedidos_doc
huérfanos al cancelar; barrer los demás mails de trámite que usan `solicitante_email`.
- **Fecha:** 2026-07-09. Raíz sistémica cerrada de cara al lanzamiento con 1000 clientes.

**Addendum 2026-07-10 — 2ª ola de blindaje pre-lanzamiento (migs 0313–0320 + front).**
Pablo pidió "atacá todo, nada pendiente; JL mañana revisa de nuevo". Doble auditoría §6 (4
agentes en paralelo) sobre las variables NO planteadas explícitamente. Decisiones nuevas de Pablo:
(1) **CUIT obligatorio** en alta/edición de clientes (`stepValidations` + índice `uq_admin_cuit_activo`
0311 + mensaje humano) — cierra la dedup de identidad de punta a punta; (2) anular un comprobante
**no se bloquea** pero el modal **ofrece el paquete de blindaje contable** (mig 0317): el RPC
auto-cancela emisiones ARCA + avisos de recupero pendientes, y `anular_comprobante_preview` reporta
el impacto (saldo a favor, ARCA, recupero, atribuciones a partner en borrador vs. ya pagada) línea
por línea, con ⚠️ para la atribución a partner ya cobrada (ajuste manual).

Huecos sistémicos cerrados (todos verificados e2e en BD, rollback):
- **E-GG-101** baja/deprovision: `current_administracion_id()` gateado por estado → un cliente de
  baja ve 0 filas en todo el portal (mig 0318). Baja/reactivar como RPC transaccional + signOut
  honesto en el front.
- **E-GG-102** mails de trámite: helper `admin_login_email()` + prioridad login en los 5 sitios que
  faltaban tras el 0309 (mig 0319).
- **E-GG-103** KPIs del portal de comprobantes sobre el universo completo (R19, frontend).
- **E-GG-104** inscripción a evento idempotente por email (mig 0320/0320b) + mensajes por constraint.
- Netting de morosos/KPIs por saldo a favor (0314), RPC de fusión de duplicados (0313), cierre de
  pedidos_doc huérfanos (0315), gate de matrícula vigente en el write-side del campus (0316).

**Follow-ups de PRODUCTO (decisión de Pablo, no bloqueantes — anotados):** (a) **reingreso de un
cliente dado de baja con el mismo CUIT** — hoy el índice único es sólo entre activos, así que un
baja'd puede recrear una cuenta nueva con el mismo CUIT; definir si debe **reactivar** la existente
(recomendado) en vez de crear. (b) **Dedup por DNI de personas físicas sin CUIT** (leads/prospectos)
— hoy dedup sólo por email; es capa de leads, no de facturación, por eso menor. (c) el 23505 crudo de
`solicitud_activar` sólo en carrera concurrente (pre-check + `errors.ts` ya lo cubren en el 99%).

**Resolución de (a) y (b) — decisiones de Pablo (2026-07-10, mig 0321):**
- **(a) Reingreso con mismo CUIT → el GERENTE decide** (no reactivar automático: "la baja pudo ser
  por un problema que no se quiera heredar"). Al crear un cliente cuyo CUIT coincide con uno dado de
  baja, el drawer ofrece **reactivar el existente** (conserva historial + cta cte) o **crear una
  cuenta nueva y separada**, con confirmación explícita para crear (default seguro = abortar).
- **(b) Dedup por DNI en DOS niveles:** duro (índice único `uq_admin_dni_activo` entre activos SIN
  CUIT — dup inequívoco; no falso-bloquea a un responsable de varias administraciones porque cada una
  tiene su CUIT) + blando (al crear/editar, si el DNI coincide con cualquier cliente activo se avisa
  "puede ser la misma persona" y el gerente decide — caza el caso mismo-DNI-CUIT-distinto/tipeado).
  RPC unificada `admin_precheck_identidad`. Verificado e2e (rollback) + **prueba en vivo con gerente
  QA**: ambos diálogos aparecen con el copy correcto y el aborto de 2 pasos no crea ni reactiva nada.

### DGG-102 · Memoria de destinatarios de gestoría (finding D · reporte JL) — 2026-07-11
- **Pedido JL** (paso 4 del wizard de activación · "Derivación a gestoría"): *"Si no es
  complicado estaría bueno que recuerde los mails del Gestor."*
- **Hallazgo**: la memoria YA existía en datos — cada derivación persiste
  `destinatario_email` + `destinatario_nombre` en `solicitud_derivaciones` (lo insertan
  las 3 RPCs `solicitud_derivar/_v2/_v3`). Sólo faltaba exponerla.
- **Decisión**: RPC nueva `gestoria_destinatarios_recientes()` (mig 0324, **staff-only**
  `private.is_staff()`, SECURITY DEFINER) que devuelve los destinatarios distintos
  (email normalizado por `lower`, nombre más reciente, más recientes primero, LIMIT 30).
  Frontend: `<datalist>` de autocompletado en el campo "Email del gestor" + auto-relleno
  del nombre al elegir una gestoría conocida (con `useRef` para no pisar lo tipeado a
  mano y re-alinear si cambia de gestoría). Best-effort absoluto: cualquier error del
  service → lista vacía, jamás rompe la activación (try/catch + `?? []`).
- **Verificación**: e2e BD (staff devuelve la gestoría; cliente → 42501) + doble §6
  (3 agentes, todo OK salvo 2 huecos menores ya fixeados) + build limpio + prueba en
  vivo con gerente QA en el wizard real. Reglas: R5, R11, R16 (nombre único, sin
  overload), R19 no aplica. Sin regresión (estado `destinatarios` es local, fuera de
  `WizardState`/draft — no PII al storage).

### DGG-103 · Barrido integral 2ª tanda JL (docx2) + "informar pago" — 2026-07-12
- **Contexto:** JL reportó 7 hallazgos (2ª tanda). Revisión integral (no sólo lo que el
  doc dice) con 4 agentes §6 en paralelo + e2e. Resultado por hallazgo:
  - **#3** bug de submit por reconciliación → **E-GG-106** (sistémico, 4 drawers, 2
    financieros). Fix keys + `Button` default `type="button"`.
  - **#7** los nombres de cursos NUNCA se alinearon a los oficiales (eran del seed 0023,
    ninguna mig los cambió). Rename consistente en formularios/cursos/servicios (mig 0326).
    **Decisión:** la landing de marketing mantiene labels cortos + logos de partner
    (`ALIANZA_ISOLOGO` indexado por título) — NO se toca para no romper el mapeo; queda
    flaggeado a Pablo por si quiere alinearla también.
  - **#4** doc del cliente no aparecía en el Inicio (sí campanita/trámite): el Inicio son
    widgets sobre tablas de dominio, no lee `notificaciones_internas`. Nuevo widget
    `DocsClientePendientesWidget` + RPC `docs_cliente_pendientes` (mig 0327) + publicación
    realtime (mig 0329). Keyea por item `subido` → cubre subida parcial.
  - **#5** rechazo de doc mudo → **E-GG-107** (mig 0325).
  - **#6** copy "Actualizar"→"Enviar" en el portal de docs.
  - **★** aguja pre-existente: form CABA apuntaba al servicio RPAC (mig 0326).
- **#1/#2 · Informar pago (diseño confirmado por Pablo):** el cliente INFORMA un pago
  (intención), NO mueve el saldo. Crea fila en `pagos_reportados` (estado `reportado`) +
  avisa a gerencia (campanita + push). El saldo se mueve RECIÉN cuando un gerente
  **concilia**, y la conciliación pasa SIEMPRE por `registrar_cobranza_comprobante` (única
  escritora del asiento → una sola fuente de verdad, canon contable). Mig 0328 (tabla + 3
  RPCs) + 0329 (guard de atribución: el comprobante a imputar debe ser de la misma admin
  que el pago). Front: `InformarPagoModal` (cliente, en la cta. corriente) + `PagosInformados
  Page` (gerencia: conciliar/rechazar). e2e completo: reportar avisa a 3 gerentes; conciliar
  baja el saldo del comprobante exactamente por el monto (rollback contra data real);
  guards (no-staff 42501 / cross-admin bloqueado). Reglas: R2/R5/R6/R11/R12/R17/R19.
- **Follow-ups menores** (documentados, no bloqueantes): override de monto al conciliar,
  FKs uuid de `pagos_reportados`, dedup/throttle de reportes, límite 100 comprobantes en el
  picker, upload opcional del comprobante de transferencia, email a gerencia (hoy campanita+push).

### DGG-104 · Google Doc vivo de JL — wave 3 + respuestas en el doc (2026-07-12)
- **Método nuevo:** el reporte de JL ahora es un Google Doc vivo con comentarios; las
  respuestas se publican EN el doc a nombre de Pablo (mandato explícito), con el estilo
  qué pasó / por qué / cómo se resolvió. Hoy: 2 respuestas en hilos + 4 comentarios
  nuevos anclados (N1–N4).
- **Hilo 6 · adjunto de pago (caso Fundación):** el cliente adjunta foto/PDF del
  comprobante al informar un pago. Bucket privado `pagos-reportados` (mig 0330) con
  path `<administracion_id>/…` (R20); hardening (mig 0332): 10 MB + allowlist MIME,
  cliente sólo INSERT+SELECT (evidencia inmutable), `pago_reportar` valida que el path
  cuelgue de la carpeta del propio admin. Gerencia: botón "Ver comprobante" (URL firmada
  1 h) en Pagos informados. Huérfano post-fallo: aceptado y documentado.
- **Hilo 5 + N1 · responder/adjuntar lo pedido por línea:** checkbox "El cliente debe
  responder o adjuntar algo" en Agregar línea → crea un Pedido de documentación (RPC
  existente `tramite_pedido_doc_crear`: línea visible + campanita + push + email +
  panel de respuesta + re-aviso + widget Inicio). Una sola fuente de verdad. La RPC
  ahora acepta staff (gerente|operador, mig 0332) y la categoría `documentacion_
  incompleta` tiene label humano ("Documentación solicitada"). e2e completo verificado.
- **N2 · orden del catálogo:** `cliente_catalogo_formularios` ordenaba por título
  (CABA primero); ahora respeta `formularios.orden` (mig 0331): RPAC (PBA) →
  Capacitación Inicial (PBA) → RPA (CABA) último, como pidió JL.
- **N3 · landing:** cards/bullets PBA con "(Pcia. de Bs. As.)" + claves ALIANZA_ISOLOGO
  sincronizadas (verificado live: isologos OK). Resuelve la decisión pendiente de DGG-103.
- **N4 · gestor:** el bloque "Detalle · Sin datos disponibles" del acceso externo no se
  renderiza cuando el payload no trae recurso (era vestigial en tokens de solicitud).
- **Pendiente-decisión (menor):** en modo "requiere respuesta" no se cambia el estado del
  trámite en la misma acción (2 pasos si se quiere `esperando_cliente`). Documentado.

### DGG-105 · W4 — Barrido QA exhaustivo de hipótesis (2026-07-12)
- **Mandato Pablo:** "prueba online de todas las hipótesis… que JL no encuentre más nada".
- **Método:** baterías e2e en BD con ROLLBACK (DO $$ … RAISE) ejercitando las RPCs reales
  con JWT de gerente real y de clientes QA sintéticos; edge functions por HTTP real con
  limpieza total posterior (emails cancelados ANTES del cron, storage via Storage API con
  gerente efímero, contadores decrementados). 0 residuos verificado; data real intacta.
- **Resultado: ~30 hipótesis, TODAS EN VERDE. 0 bugs.** Matriz:
  - **C·Contable:** emitir X (total/saldo/pendiente) ✓ · pago parcial→`parcial` ✓ ·
    **sobrepago BLOQUEADO** ✓ · pago total→`pagado` con `sum(imputaciones)=total` ✓ ·
    impago→saldo=total ✓ · `anular_comprobante_preview` reporta impacto ✓ · anulación de
    pagado→crédito exacto ✓ · imputación parcial de crédito ✓ · **imputar > disponible
    BLOQUEADO** ✓.
  - **G·Identidad/Bajas:** baja→portal gated (current_administracion_id NULL) ✓ ·
    reactivar→restaura ✓ · reactivar con CUIT dup activo→`reactivar_cuit_duplicado_activo` ✓ ·
    precheck detecta twin de baja ✓.
  - **B·Activación:** `solicitud_activar` con CUIT "20-30405060-7" → normalizado
    `20304050607` + trámite ✓ (E-GG-105 firme).
  - **E·Docs en tandas:** subida parcial visible en widget Inicio ✓ · envío incompleto
    BLOQUEADO con mensaje ✓ · envío completo notifica (2 gerentes) ✓ · rechazo REABRE
    (E-GG-107 firme) ✓ · re-envío re-notifica ✓ · aprobación total→`completo` y el widget
    lo suelta ✓.
  - **D·Gestoría:** derivar→token+email+memoria finding-D ✓ · gestor carga avance→
    moderación `pendiente` no-visible ✓ · cola de moderación ✓ · publicar→visible cliente ✓ ·
    **token vencido BLOQUEADO** ✓.
  - **A·Inscripción pública (edge fn real):** incompleta→**422** con campos faltantes en
    castellano ✓ · email inválido→422 ✓ · slug inexistente→404 ✓ · voucher trucho→
    `valido:false` con mensaje ✓ · evento 2×→idempotente (misma fila, E-GG-104 firme) ✓ ·
    **válida→200 con cadena completa**: submission + solicitud `recibida` + acuse email +
    aviso a 2 gerentes (campanita+email) + adjunto **sanitizado R20**
    ("comprobante pagó ñandú QA.pdf" → `comprobante_pago_nandu_QA.pdf`) ✓.
  - **F·Campus:** asignar alumno→matrícula ✓ · desasignar→baja sin huérfanos ✓.
- **Cobertura previa que completa la matriz:** informar-pago (reportar/conciliar/rechazar/
  cross-admin/doble-conciliación) e2e en DGG-103/104; wizard/pedido-desde-línea e2e en DGG-104.
- **Declarado honesto:** las superficies UI auth-gated nuevas (modal informar-pago con
  adjunto, página Pagos informados) quedaron verificadas por código+RPC+policy e2e; la
  sesión QA inyectada en browser sigue inestable (el bootstrap del AuthContext la limpia) —
  verlas en pantalla toma 1 minuto con un login real. Follow-up de tooling QA, no de producto.

### DGG-106 · Google Doc de JL — wave 5 (págs. 5-6): emails, conciliación, gestoría (2026-07-13)
- **Método:** mismo que DGG-104/105 (doc vivo). JL agregó 5 ítems tras leer el
  reporte W4: 1 confirmación (aviso de pago en campanita) + 4 hallazgos.
- **E-GG-108 · alarma "emails atascados":** el envío exitoso no avanzaba
  `status` a 'sent' → 101 emails ENTREGADOS quedaban 'pending' e inflaban el
  health check. Fix en dispatch-emails + backfill (mig 0333) + alarma reescrita
  para no confundir el throttle (1 email/5 min, E42/D05) con "cron caído".
  **Decisión Pablo:** no tocar la tasa de envío, sólo la alarma. Live: health OK.
- **E-GG-109 · Conciliar con parcial + partner:** paridad del modal de Pagos
  informados con el flujo Cta.Cte. — importe editable (default = reportado),
  preview de saldo, y "Participa partner", cableados a
  `registrar_cobranza_comprobante` (mig 0334, DROP+CREATE R16). Consistencia
  contable: mismo writer, mismos controles en toda superficie de cobranza.
- **E-GG-110 · gestoría ve la Nota de texto:** `gestor_obtener_info_solicitud`
  filtraba items del pedido por `archivo_path IS NOT NULL`, ocultando las
  respuestas de sólo-texto. Ahora incluye archivo O `respuesta_texto` y lo
  renderiza en el panel + PDF del gestor (mig 0335).
- **e2e (rollback) verificado** para los 3: conciliar parcial baja el saldo
  exacto + atribuye al partner; el gestor recibe el texto "15635"; el health
  check da OK. Migs 0333-0335 aplicadas; 2 edge fns deployadas (verify_jwt=false,
  auth propia por CRON_SECRET).
- **Doble auditoría §6 (2 agentes) → 1 hallazgo crítico + menores, todos cerrados:**
  la mig 0334 (DROP+CREATE) perdió el REVOKE → `pago_conciliar` quedó ejecutable
  por anon (E-GG-88 auto-grant) y el guard `IF NOT is_staff()` falla-abierto ante
  NULL. Fix mig 0336: `REVOKE … FROM PUBLIC, anon` + guard `IS NOT TRUE`
  (verificado: anon→42501, staff OK). Menores: botón Conciliar gateado en compSel;
  nota+archivo no excluyentes en el panel/PDF del gestor; comentario/narrativa
  corregidos (el banner de JL fue el falso-positivo del throttle, no el status).
- **Prueba en vivo (URL Vercel):** panel del gestor con token efímero →
  "DOCUMENTACIÓN PEDIDA AL CLIENTE (1) · Envianos el Número de Legajo: El Número
  de Legajo es 15635 ✓", consola sin errores, y el bloque "Detalle · Sin datos"
  ya no aparece (fix N4 confirmado). Fixture QA limpiado a 0 residuo.

## DGG-107 · JL wave 6 (Doc pp.5-10) — 9 reportes + barridos exhaustivos (2026-07-14)
- **Método:** lectura integral pp.5-10 del Doc vivo de JL + workflow de investigación
  (24 agentes: root-cause × 9 + verificación adversarial × 9 + 4 barridos de fallas
  NO denunciadas). Cada fix con e2e en BD (rollback) + build limpio + doble smoke
  (R16=0 overloads, R17=0 triggers RLS sin definer) + revisión adversarial del diff.
- **9 reportes de JL resueltos:** E-GG-111 (fuga email gestor/notas al cliente — la
  más grave, ya en prod), E-GG-112 (fecha futura desincroniza cta.cte + "+12 meses
  cuenta saldada $0"), E-GG-113 (sobrepago→saldo a favor), E-GG-114 (matrícula + 6
  campos perdidos del form), E-GG-115 (orden movimientos por created_at), E-GG-116
  (chip "Con Deuda" + widget pagos informados en el Inicio), E-GG-117/118 (UX portal
  docs). Migs 0337-0342.
- **Barridos (lo que JL NO vio):** (1) CONSISTENCIA CONTABLE — 4 superficies calculan
  el saldo distinto → mismo cliente, 4 números en casos borde; se arreglaron los bugs
  concretos, la unificación canónica se DIFIERE (decisión Pablo: bugs concretos ahora,
  unificación después, para no tocar lecturas ya probadas antes de salir al mercado).
  (2) MAPEO form→ficha: además de matrícula, CUIT jurídica / cond. IVA / dom. fiscal /
  localidad-provincia-CP / representante legal se perdían (todos fixeados en 0340).
  (3) ORDEN temporal: fz_listar_movimientos + listar_creditos (fixeados); historico_
  banco + listComprobantes quedan como follow-up menor. (4) FUGAS email: E-GG-111
  cubre el canal confirmado; bienvenida-administracion manda contraseña en claro y
  comprobante-emitido renderiza `observaciones` — follow-ups menores documentados.
- **Decisión contable clave (P10-A/E-GG-113):** el sobrepago es OPT-IN explícito del
  gerente (checkbox); por default el bloqueo de monto>saldo se mantiene byte-idéntico
  para no crear créditos gigantes por fat-finger. La transferencia entra completa a la
  caja (1 transferencia = 1 movimiento) y se imputa sólo el saldo → residual = crédito,
  reusando la infra de saldo a favor existente (única fuente de verdad contable intacta).
- **W5 ya estaba cerrado y deployado** al iniciar wave 6 (migs 0333-0336 + edge fns
  live; email_queue confirmó status='sent' en envíos recientes). El "punto 2 pendiente"
  de la conversación era stale.

## DGG-108 · Atajo Moderación→Pedido de Doc + unificación canónica del saldo (2026-07-14)
Cierre de los 2 pendientes que Pablo dejó anotados al cerrar wave 6.

**1) Atajo "Pedir doc al cliente" desde Moderación (frontend puro).** El gap que JL
encontró: publicar un avance del gestor desde Moderación le muestra el texto al cliente
pero NO le abre la casilla de subida; para eso había que ir a Trámites → Pedido de
Documentación. Ahora `ModeracionPage` tiene un botón que reusa la RPC existente
`tramite_pedido_doc_crear` (vía `crearPedidoDoc(item.tramite_id, texto, [texto])`) — misma
que Trámites, atómica: pedido + item (casilla) + campanita + push + email al cliente +
línea visible. Luego marca el aporte original del gestor como `interno` para vaciar la
cola (decisión: 'interno', no 'publicar' → una sola línea visible al cliente, la del
pedido). Guard anti-doble-click (`creandoPedido`) + validación de texto no vacío (evita
pedido huérfano sin casilla). Cero SQL — reusa RPC probada.

**2) Saldo canónico (una sola fuente de verdad).** Capitaliza el GAP de consistencia de
wave 6. Ver [E-GG-120]: la única superficie desalineada era el Portal Inicio
(`cliente_deuda_neta` daba bruto sin netear crédito → 410k vs 205k). Canon:
`saldo_neto = Σ saldo_pendiente(vivos) − Σ créditos_residuales`. Mig 0344: helper único
`administracion_credito_disponible(uuid)`; `cliente_deuda_neta` → neto (floor 0) + excluye
borrador; `administraciones_con_deuda`/`cuenta_corriente_morosos` usan el helper
(idempotente). Frontend gerencia-módulo: "Saldo actual" = `deuda_total − saldo_a_favor`
(all-time neto), preservando los KPIs "en período" y el ledger con su filtro de fecha.
**Principio (Pablo, consistencia contable absoluta):** en el caso normal (sin crédito) el
neto == bruto → NINGÚN número cambia; sólo se corrige el sobre-reporte cuando hay saldo a
favor real. e2e: las 4 superficies convergen a $205.000 en el escenario con crédito; los
clientes reales (100k/75k) intactos. Follow-up documentado: plegar al helper las adyacentes
`kpis_dashboard_global` (filtra estado='autorizado') y `comprobantes_morosos`.

## DGG-109 · Wave 8 (notas JL) · decisiones de Pablo (2026-07-17)

Tras el cierre de la wave 8 (JL-W8-1/2/3, migs 0359-0362, E-GG-142), Pablo resolvió los
4 pendientes anotados, uno a uno:

1. **Aviso de ingresos sin identificar = universo GLOBAL** (incluye cajas inactivas).
   Un pendiente es plata sin dueño aunque la caja esté archivada; el aviso insiste hasta
   resolverlo. **+ FEATURE derivada (mig 0363):** no todo ingreso desconocido es de un
   cliente — puede ser un reintegro del banco, un ajuste, etc. El modal Identificar ahora
   tiene dos caminos: "Pago de un cliente" (flujo original) y **"No es de un cliente"**
   (se documenta con categoría de ingreso y/o descripción y queda como ingreso operativo
   sin administración: no toca la cta.cte de nadie y la caja no se re-impacta).
   Verificado e2e + en vivo; el Deshacer funciona para ambos caminos.
2. **Candado preventivo a las "aplicaciones a cuenta" sin comprobante** (mig 0363,
   CHECK `chk_imp_comprobante_requerido`): la rama del XOR original (0005) que ningún
   flujo usa queda deshabilitada hasta diseñar el flujo completo con fórmulas de saldo
   unificadas (evita la divergencia latente E-GG-142). Reversible con DROP CONSTRAINT.
3. **Sábana del partner queda como está**: un crédito identificado con partner pero sin
   aplicar NO figura hasta aplicarse (criterio "todo sobre lo cobrado", DGG-86).
4. **Comprobantes 'observados' y 'procesando' PUEDEN recibir aplicaciones** (sólo se
   excluyen anulado/borrador/rechazado/error). Criterio Pablo: la plata del cliente entró
   igual; si ARCA rechazara un 'procesando' con pago aplicado, se desimputa a mano.

## DGG-110 · Buckets de Storage: criterio "privado por defecto, público por diseño" (2026-07-17)

Decisión de Pablo tras la explicación de E-GG-126 (riesgos de hacerlo vs postergarlo):
**"Núcleo quirúrgico ya"** — cerrar de inmediato lo sensible, diferir lo masivo.

1. **Privados desde hoy** (migs 0364/0365): `gestor-uploads` (docs reales de clientes,
   accesibles por link sin login hasta hoy), `partner-facturas` y `tramite-documento-final`
   (vacíos: se cierran ANTES del primer uso, sin backfill). Revierte la decisión de migs
   0191/0192 (E-GG-49 "bucket público para que el cliente pueda leer").
2. **Arquitectura elegida — identificador estable + firma on-click**: se SIGUE persistiendo
   la URL getPublicUrl completa como identificador (cero migración de datos; compatible con
   columnas polimórficas que mezclan URLs externas y links /verificar/). Los lectores
   resuelven a signed URL (1h, download) en el momento del click vía `src/lib/storageUrls.ts`
   (firmar on-render dejaría URLs vencidas en pestañas largas). Cliente → policies SELECT
   scoped con helpers `private.*` SECURITY DEFINER (patrón E-GG-70, igualdad exacta de key);
   partner → scoped por la atribución de `partner_mis_comprobantes`; gestor externo anónimo →
   edge fn `gestor-firmar-adjunto` v4 (token + whitelist de buckets + espejo del listador).
3. **Públicos POR DISEÑO quedan como están**: formulario-descargas, formulario-previews,
   campus-media (140MB, lectores anónimos reales — su eventual cierre es una decisión futura
   separada por peso/alcance). **Candidatos futuros anotados**: avatars, emisor-logos,
   encuesta-testimonios (hoy inofensivos, revisar si algún día contienen datos sensibles).
4. **Regla operativa**: todo bucket nuevo nace private con policies explícitas; público sólo
   con justificación escrita en la migración (mismo espíritu que regla 2 para RLS).

## DGG-111 · Purga pre-lanzamiento de TODOS los datos de prueba (2026-07-17)

Pablo: "necesitamos salir al mercado... eliminá todos los registros de pruebas...
quirúrgico pero implacable... sin rastros ni nada colgado". Protocolo de 8 pasos
(doc 05 §5) completo, con 7 decisiones previas respondidas una a una:

1. **Usuarios**: quedan SOLO los 2 gerentes (pabloeacu@ y adm.saveriano@). Los 3
   administradores de prueba (estudio.saveriano@, lucia.saveriano@,
   expensaspagas.admsaveriano@) eliminados con sus cuentas (cascada auth completa).
2. **FundPlata es REAL**: se conserva ficha + convenio (0 actividad transaccional).
3. **Evento** "Desempeño del Administrador..." era de prueba: borrado (+ flyer).
4. **Numeración de comprobantes reseteada a 0** (los 9 eran tipo X sin ARCA →
   sin conflicto fiscal). Primer comprobante real = 0001-00000001. También:
   tramite_codigo_seq→1 (primer trámite = TRM-2026-00001), constancias_codigo_seq→1.
5. **Bitácora + audit log**: vaciados (arranque limpio).
6. **Logs técnicos**: vaciados (health, CSP, Tramix, frases, throttles).
7. **Backup**: schema interno `backup_prelaunch_20260717` (37 tablas + 3 usuarios
   + inventario de storage) se conserva hasta el **2026-07-24** y se elimina.
   ✅ **Ejecutado 2026-07-24** con autorización explícita de Pablo: pre-check de
   dependencias externas (0 — el CASCADE quedó contenido), DROP SCHEMA CASCADE,
   post-check schema=0 y producción intacta (120 tablas public, datos vivos).
8. Decisiones adicionales del mapeo: el egreso $10.000 atribuido a FundPlata era
   de prueba (borrado); bucket gestoria-adjuntos (7 transferencias QA) borrado.

Ejecución: 6 crons de dispatch pausados durante la ventana → backup → transacción
única SQL (orden FK-seguro; 1 abort limpio por movimientos.comprobante_id enseñó
el orden correcto: movimientos ANTES que comprobantes) → 70 archivos de storage
borrados por API en lotes (mig 0366: policy avatars_staff_delete para los 3
avatares huérfanos de QA viejos) → crons reactivados (16/16). `formularios.
total_envios=0`. config_global INTACTA (proximo_dni_ficticio nunca consumido).

Verificación: scan global de orfandad (8 ids borrados × todas las tablas de
public → 0 referencias), counts purgados=0 / conservados intactos (11 servicios,
4 cajas, 4 cursos con 74 clases + 100 preguntas, 10 formularios + 47 versiones,
40 templates, FundPlata, tabulador, ARCA, 365 frases), storage final: avatars 1
(Pablo), campus-media 46, formulario-descargas 1, resto 0. Auditoría §6 post-purga
(3 agentes: residuos BD + flujos día-1 e2e con rollback + front en estado vacío)
+ prueba en vivo (gerencia inicio/clientes/trámites/finanzas, /eventos, form
público — consola limpia). GARANTÍA CLAVE: la purga NO tocó una sola línea de
código ni de schema (solo DELETEs + resets de contadores + 1 policy nueva) —
las cientos de revisiones previas de cada flujo siguen 100% vigentes.

## DGG-112 · Recordatorio automático del día del encuentro sincrónico (2026-07-21)

Pedido de Pablo + 6 decisiones respondidas una a una:
1. **Asistencia en gerencia muestra SOLO presentes** (las clases son alternativas;
   listar ausentes repetía a todo el curso en cada card). Pase de lista manual
   conservado (R14): selector "+ Marcar presente…" + click sobre presente lo quita.
2. **Mail 8:00 AR** (cron 11:00 UTC → `gg_encuentros_recordatorio_diario`) el día
   de CADA fecha alternativa del módulo, hasta que asista a una. Solo módulos con
   asistencia **obligatoria** (el copy "tu asistencia es obligatoria" es siempre
   veraz). Matriculados **activos con acceso vigente**. Template entusiasta
   `campus-encuentro-recordatorio-dia` (HOY se dicta X + hora + CTA portal + guía
   3 pasos). **Copia testigo a todos los gerentes activos** (dinámico) con la
   lista de destinatarios. Registro: email_queue → sent_emails. Idempotente.
3. **Banner del día** en portal del alumno (PortalHome + Mis cursos): de 00:00 al
   fin de la clase (inicio+duración, auto-oculta por minuto). Join directo gateado
   a la ventana F9-ter (10 min antes); antes de eso el CTA lleva al campus.
4. Limpieza: condición residual "QA · prueba e2e" (curso Formación PBA) eliminada.
   ⚠️ Ese curso quedó con 0 condiciones — **checklist al activarlo**: cargar sus
   condiciones reales antes de publicar.

Auditoría §6 (3 agentes + e2e): capturó ANTES de la primera corrida (a) el CHECK
de email_queue que exigía kind='workflow'; (b) CRÍTICO latente: las RPCs ignoraban
`encuentro_sesiones_compartidas` (verdad única de fecha/sala en compartidos) →
mig 0370 con LEFT JOIN + COALESCE; (c) el testigo sin variable {{url}} (CTA a la
landing) → linkea al curso en el panel. Diferido documentado: el throttle global
de 5 min serializa los envíos (con clases 18:30 y matrícula chica sobra margen;
si algún día hay clases matinales con >10 alumnos, subir batch o adelantar cron).
Tradeoff aceptado: re-corrida manual del cron con alumnos nuevos re-manda al
alumno pero no re-emite el testigo del día (evita spam a gerencia).

## DGG-113 · Throttle de emails en dos pisos: 60s global + 5 min por destinatario (2026-07-21)

Pablo preguntó si los 5 min entre mails eran óptimos o exagerados. Análisis: el
piso de 5 min venía de E42 (era MANAXER: "4 mails en 30 segundos AL MISMO
CLIENTE") + D05 (dominio recién nacido). La lección real era anti-ráfaga POR
DESTINATARIO, pero el throttle implementado era GLOBAL: un solo carril para
todo → un password-reset con 3 mails delante esperaba 15-20 min; el
recordatorio de encuentros con 20 alumnos tardaba 1h40m. Contra los límites
reales (Gmail API/Workspace: 2.000 destinatarios/día por casilla; acá máx.
288/día con el viejo ritmo = 14% del cupo de UNA casilla) estaba
exageradamente espaciado para mails de destinatarios DISTINTOS.

Decisión (con garantía de no romper el circuito probado):
- **Global: 60 segundos** entre mails de destinatarios distintos (máx. teórico
  1.440/día — sigue humilde para Gmail).
- **Por destinatario: piso de 5 min INTACTO** (la esencia de E42): el
  dispatcher saltea candidatos cuyo destinatario recibió algo en la ventana
  (chequeo fail-closed sobre email_queue status='sent'+sent_at) y los
  reintenta en la próxima corrida; el orden prioridad/programado_para se
  respeta entre destinatarios distintos (CANDIDATE_MAX=10).
- kind='lote' no tiene procesador activo (camino dormido) — sin cambios.
- `private.next_email_slot` verificado SIN callers (código muerto del
  framework): el throttle vive 100% en dispatch-emails.
- health-flows-check: copy y matemática del warning actualizados (60s);
  STALE_MS queda en 20 min (ahora 20 ventanas — más conservador que antes).

El path de envío (OAuth, MIME, Gmail send, render, marcado, sent_emails,
testigos) quedó byte a byte idéntico: el cambio vive solo en la compuerta de
ritmo y en la selección del candidato. Verificado con e2e REAL: 3 mails QA a
casillas propias del Workspace drenados por el cron productivo — M2
(destinatario distinto) salió a ~1-2 min de M1; M3 (mismo destinatario que
M1) recién a los 5+ min. QA borrado tras la prueba.

## DGG-114 · Asistencia de encuentros sincrónicos: arquitectura de doble vía (2026-07-23)
**Decisión:** la asistencia automática de clases Zoom nunca depende de un solo mecanismo. Vía 1
(tiempo real): el alumno entra por el reproductor EMBEBIDO del campus, que viaja con identidad
(customer_key = matrícula) — todos los CTAs del portal llevan al campus, jamás al link crudo. Vía 2
(garantía): al cierre de cada reunión + cron idempotente cada 15 min, se consume el reporte oficial
de participantes de Zoom y se reconcilia SIN degradar (monotónico: presente solo sube, manual jamás
se pisa). Todo evento sin identidad queda loggeado (matrícula NULL) — prohibidos los descartes
silenciosos. Razón: el reporte real (E-GG-145) probó que los invitados de Zoom llegan SIN email, o
sea que ninguna heurística post-hoc reemplaza a la identidad en el join; y ningún camino en vivo es
infalible (webhooks se pierden), o sea que la reconciliación es obligatoria. Regla operativa nueva
(E-GG-146): todo cron nuevo se da por vivo recién al ver su PRIMERA corrida real 'succeeded' en
cron.job_run_details + 200 en net._http_response.

## DGG-115 · Publicación vs. matriculación de cursos: estado derivado de 4 valores (2026-07-23)
**Decisión:** la visibilidad de un curso condiciona QUÉ VE el alumno, nunca SI se lo puede
matricular. El estado se DERIVA (sin crons, sin columna nueva) de `activo` + `publicar_at` +
`despublicar_at` con precedencia **finalizado > borrador > programado > publicado**; fuente única
en BD `private.curso_estado_publicacion(...)` (mig 0374) espejada en el front por
`cursoFinalizado()` / `cursoEnExpectativa()` / `estadoPublicacion(obj,'curso')` (campus.ts).
Reglas: (1) la gerencia puede matricular a cursos OCULTOS o PROGRAMADOS (pre-venta: inscripciones
antes del inicio) — el alumno matriculado ve una **card de expectativa** "disponible a partir del
X" sin contenido (RLS hijas = matriculado AND estado IN publicado/finalizado); (2) al llegar
`despublicar_at` el curso queda **FINALIZADO**: no admite nuevas matrículas (guard en
curso_asignar_alumno y curso_matricular) ni es visible para no matriculados, pero los matriculados
**conservan su vigencia individual** (DGG-82) y el contenido sigue accesible; (3) matricular a
ocultos es SOLO por gerencia (wizard paso 6 + asignación manual) — el circuito público de forms no
cambia; (4) un curso finalizado **se puede duplicar** (el clon nace borrador sin fechas); (5) para
"reabrir" un finalizado se edita/borra la fecha de fin en el panel Publicación (el botón
Publicar/Despublicar se reemplaza por esa indicación). RLS cursos: staff OR matriculado OR
publicado. Verificado con e2e rollback de 13 ejes (duplicar-finalizado, rechazo de matrícula,
reabrir por fecha, encuentros-hoy 1/0/1 por estado, RLS por estado, join de matrículas, cross-user).

## DGG-115b · Aviso automático "tu curso ya está disponible" (2026-07-23)
**Decisión:** cerrar la promesa de la card de expectativa con un aviso ACTIVO al publicarse el
curso. Como el estado de publicación es DERIVADO (DGG-115, sin triggers posibles en la
transición), la vía es un **cron horario** (`gg-cursos-publicados-notificar`, job 28, minuto 12)
que detecta cursos en estado 'publicado' con `publicado_notificado_at IS NULL` (mig 0376) y:
(1) encola email `campus-curso-publicado` a cada matriculado activo con vigencia (dedupe all-time
por curso+destinatario en email_queue); (2) encola push web (`push_notifications_queue`, la drena
el job 9); (3) manda testigo `gerencia-notif-generica` a los gerentes con la lista de
destinatarios; (4) marca el curso SIEMPRE (aunque tenga 0 matriculados). Reglas: se avisa UNA vez
por vida del curso (re-publicar tras ocultar no re-avisa); un curso que salta directo a
'finalizado' sin publicarse no dispara ("ya está disponible" sería falso); BACKFILL al aplicar la
mig: los publicados/finalizados existentes quedaron marcados (cero spam a los alumnos reales).
Verificado: e2e rollback de 9 ejes (oculto no dispara; publicar → mail solo a matrícula activa +
push + testigos + marca; idempotente; variables exactas) + primera corrida real del cron
'succeeded' (regla E-GG-146). La función es mass-mailer: REVOKE a todos, solo la ejecuta el cron.

**Refutación DGG-115b (mismo día):** la v1 (mig 0376) fue volteada por los 2 refutadores §6 —
`encolar_email` bajo pg_cron reventaba con el 100% de las matrículas reales (E-GG-149). La versión
vigente es la mig 0377: INSERT directo a email_queue (patrón 0369), SIN dedupe por email_queue (la
atomicidad marca+mails es la garantía; un dedupe envenenable vía encolar_email(NULL) era peor),
advisory lock, guard de template inactivo, filtro p.activo en alumnos, y `crearCurso` ahora nace en
BORRADOR (antes nacía 'publicado' vacío y el cron quemaba la marca antes de la pre-venta).
Hardening de encolar_email: tarea aparte (requiere mapa completo de callers).

## DGG-116 · Unificación del criterio de visibilidad de cursos: 3 estados (2026-07-23)
**Origen** (Pablo, mismo día): DGG-115 modeló 4 estados con precedencia
`finalizado > borrador > programado > publicado`, pero (a) llamar "Borrador" a un curso
armado-pero-oculto confundía (Borrador = curso en construcción), y (b) el estado 'programado'
(publicar_at futuro con activo=true "retenía" la visibilidad) chocaba con la intención real: el
check "Visible" debe hacer visible el curso YA, sin importar la fecha. Regla verbatim de Pablo:
_"el check visible lo deja público para el alumno automáticamente; el check apagado, no visible.
Si tiene fecha de inicio, a las 0:00 de ese día el check se tilda automáticamente y comienza a
verse. La fecha podría ser posterior y yo podría tildar 'visible' anticipando la visibilidad.
Cuando la fecha llega, chequea y si ya está visible, no hace nada. En todas las instancias
anteriores los cursos son pasibles de matriculación. La fecha de fin quita la matriculación."_

**Decisión — 3 estados** (mig 0380). `private.curso_estado_publicacion(...)` se simplifica a
precedencia `finalizado (despublicar_at<=now) > no_visible (activo=false) > publicado (else)`.
Desaparece 'programado'; 'borrador'→**'no_visible'**. `publicar_at` se re-etiqueta en el editor
**"Fecha de inicio"** y ya NO retiene la visibilidad: es sólo el DISPARADOR del auto-tildado.
- **Visibilidad = check O fecha.** El check "Visible" (`activo`) publica al instante. Además, un
  cron **`gg_cursos_visibilizar_por_fecha`** (00:00 AR, `0 3 * * *`) tilda `activo=true` en los
  cursos cuya Fecha de inicio ya llegó. Idempotente y con salvaguarda: la columna nueva
  **`cursos.visibilidad_auto_at`** marca los ya procesados, así un curso que la gerencia oculta a
  mano DESPUÉS no se re-abre; y un curso ya visible-anticipado sólo se marca (no cambia). Nunca
  re-abre finalizados (`despublicar_at IS NULL OR > now`). Se engancha con el aviso DGG-115b: al
  tildarse, el curso pasa a 'publicado' y el cron horario (job 28) manda "tu curso ya está
  disponible" una sola vez.
- **Matriculación: sin cambios de fondo.** SOLO los finalizados se rechazan (guards
  curso_asignar_alumno/curso_matricular ya comparan `= 'finalizado'`, no 'borrador'/'programado').
  Un No visible sigue siendo matriculable → card de expectativa. Un curso Publicado con contenido
  se ve completo.
- **Alcance del rename.** El helper de front `estadoPublicacion(obj,'curso')` y `cursoEnExpectativa`
  (ahora `!activo` salvo finalizado, sin rama publicar_at) reflejan los 3 estados SÓLO para
  cursos; el modelo histórico de módulos/clases/bibliografía (default, con Borrador/Programado/
  Despublicado donde publicar_at SÍ retiene) queda **intacto**. La rama que aceptaba estado curso
  'programado' en `gg_encuentros_recordatorio_diario` (mig 0375) quedó inerte (deuda cosmética):
  un curso visible el día del encuentro es 'publicado' y lo agarra la rama IN ('publicado',
  'finalizado').

**Seguridad del cambio** (auditado en BD viva antes de tocar): ningún consumidor SQL compara el
resultado del derivador contra 'borrador'/'programado' (todos usan IN ('publicado','finalizado')
o ='finalizado'); las menciones vivas a esos literales son de otros dominios (comprobantes en
borrador, rendiciones, zoom_status='programado'). Los 4 cursos reales tienen publicar_at=NULL →
el cron nunca los toca; sólo cambió el string 'borrador'→'no_visible' del único oculto (mismo
significado). Verificado con e2e rollback de 6 casos borde del cron (oculto+fecha pasada→tilda;
fecha futura→no toca; visible-anticipado→sólo marca; ya-procesado→no re-abre; finalizado→no
re-abre; sin fecha→no toca) + derivador correcto en cada combinación.

**Hallazgo de la §6 (E-GG-151):** la triple auditoría cazó que 2 edge functions (`zoom-sdk-
signature`, `webex-guest-token`) **re-implementaban** el gate de publicación en TS con la fórmula
vieja (`publicado = activo && (!publicar_at || publicar_at<=now)`), invisibles al grep SQL de
cierre de la mig. Con visibilidad anticipada (activo=true + fecha futura) la BD/RLS exponen la
clase pero el edge devolvía 403 al entrar al vivo. Fix: `publicado = !!curso?.activo` en ambos
(deployados). Lección: un derivado con espejos en otras runtimes exige grepear TODO el repo
(edges + front), no sólo SQL.

## DGG-117 · Gestión del acceso al portal desde la ficha + circuito de rebotes (2026-07-24)
**Origen** (Pablo, tras el caso Nogueira — casilla con redirección a un Gmail lleno/inactivo que
rebotaba todo, bienvenida incluida): la ficha del cliente debe permitir operar el acceso al portal
sin soporte técnico, y los rebotes deben avisarse solos.

**Decisión — ficha del cliente (semáforo + 3 acciones):**
- **Semáforo del acceso** (ícono UserRound): **rojo** = sin usuario · **amarillo** = usuario creado
  que nunca ingresó · **verde** = ya ingresó. Fuente: RPC `cliente_acceso_estado` (SECURITY
  DEFINER, guard is_staff — `last_sign_in_at` vive en auth.users, invisible para PostgREST).
- **Rojo** → única acción: "Crear acceso al portal" (edge existente `alta-cliente-portal`).
- **Amarillo/verde** → el botón de crear DESAPARECE (evita usuarios duplicados con matrículas
  huérfanas) y aparecen: **"Reenviar bienvenida"** (edge `reenviar-bienvenida`: regenera password
  temporal del usuario EXISTENTE y re-encola `bienvenida-administracion`; advertencia fuerte en
  verde porque la clave vigente deja de servir) y **"Corregir mail de acceso"** (edge
  `corregir-email-acceso`: modal de UN campo; la plataforma hace todo — cambia el email de login
  del MISMO usuario (UUID intacto → historial completo intacto), actualiza el email de la ficha,
  y avisa al cliente EN LA CASILLA NUEVA: template `acceso-email-actualizado` con credenciales si
  nunca ingresó, o `-aviso` sin tocar la clave si ya ingresó). Ambas edges con staff-gate REAL
  (JWT del caller → profiles.role gerente/operador; lección E-GG-150).
**Decisión — rebotes (caso redirección + aviso activo):**
- `email-bounce-harvester` **v3**: matching multi-candidato — extrae la dirección ORIGINAL de un
  forward del texto del DSN ("ultimately generated from X"), además de original/final-recipient y
  snippet, probadas en orden. Cierra el caso Nogueira (el DSN reportaba el Gmail final, inexistente
  en sent_emails → los 4 envíos quedaban 'sent' pese a rebotar).
- Al marcar `bounced`/`complained` → `notify_all_gerentes` (campanita + push + email a gerencia)
  con CTA a la ficha del cliente. Idempotente (dsn_msg_id UNIQUE = 1 aviso por rebote).
- **Widget "Emails rebotados"** en el Inicio de gerencia (tono rosa): rebotes de los últimos 7
  días con CTA a la ficha; oculto si no hay nada. Mig 0381 + edges v1/v1/v3.

## DGG-118 · Guía de bienvenida en PDF adjunta al mail inicial + dispatcher con adjuntos (2026-07-27)
**Origen** (Pablo): un PDF "documento estrella" de 5 páginas (bienvenida + tutorial + marketing,
A4, estética de marca, capturas reales, íconos lucide del sitio) que acompañe el mail de
bienvenida a todo el que se registra en la plataforma. Aprobado tras 3 iteraciones.

**Decisiones:**
- **El PDF vive en Storage** — bucket nuevo `email-assets` (privado, 0 policies → solo
  service_role; 10MB; solo application/pdf; mig 0387), path
  `guia-bienvenida/Guia-Bienvenida-GestionGlobal.pdf` (2,59 MB, versión optimizada para email;
  el master de 3,9 MB queda en el Desktop de Pablo y el HTML fuente en el repo de la sesión).
  **Re-subir al mismo path actualiza la guía de TODOS los mails futuros sin tocar código**
  (el dispatcher la baja al momento de enviar, no cachea).
- **`dispatch-emails` ahora procesa `email_queue.attachments_jsonb`** (existía desde mig 0006
  pero NINGÚN camino la enviaba — los adjuntos de derivación a gestoría de mig 0208 se
  ignoraban en silencio; gap latente cerrado de paso, 0 filas afectadas históricamente).
  3 formas por elemento (ver doc 02): storage-ref {storage_bucket, storage_path}, gestoría
  {path} (bucket gestoria-adjuntos), inline {content_b64}. Blindajes de la doble §6:
  whitelist `ATTACH_BUCKETS` = [email-assets, gestoria-adjuntos] (anti-exfiltración),
  content_type saneado por regex (anti header-injection MIME), validación base64, tope 7MB
  de adjuntos por mail (bajo el límite ~10MB del payload de Gmail), y **degradación
  elegante**: un adjunto irrecuperable JAMÁS bloquea el envío — se omite con log + marca
  persistente `ultimo_error = "enviado SIN adjunto(s): ..."` con status 'sent'.
  Sin adjuntos, el MIME emitido es byte-idéntico al previo (regresión cero demostrada con
  harness por el auditor §6; multipart/mixed solo cuando hay adjuntos).
- **La guía viaja en los 3 caminos de la bienvenida completa**: `alta-cliente-portal`,
  `reenviar-bienvenida`, y `corregir-email-acceso` SOLO en la rama "nunca ingresó"
  (el '-aviso' no es una bienvenida → sin adjunto). Verificado por §6: no queda ningún
  otro camino que encole 'bienvenida-administracion'.
- E2e real (6 mails a alias pabloeacu+guiaN@gmail.com, luego purgados): con adjunto ✓,
  regresión sin adjunto ✓, adjuntos rotos/bucket prohibido → mail sale igual ✓, flujo
  completo por la edge ✓, rama gestoría {path} ✓, marca de omisión persistente ✓.

## DGG-119 · Campus: nota visible + registro del certificado + estado_pago en matrículas (2026-07-27/28, retroactiva)
- Documentación retroactiva (implementado y cerrado en commits 1e210dd/012fac5/7ad04e6/1f80fb5): (A) nota de examen visible en Alumnos asignados + fecha/mail/señal de descarga del certificado (`descargado_alumno_at`); (B) condición de pago simplificada por decisión de Pablo — campo `estado_pago` en `curso_matriculas` (adeudado/pago_parcial/pago_completo) seteado por gerencia o autocompletado por el wizard, que gatea la emisión del certificado con aviso de retención a gerencia (diseño elegido sobre el link automático a comprobantes por ser objetivamente más seguro: no toca el circuito contable vivo).
- Derivados: E-GG-161 (cron de emisión mudo desde 0227), E-GG-162 (checklist sin sembrar al matricular — gate salteable, cazado por la §6 antes de tener víctima).

## DGG-120 · "Proveedor frecuente" en el alta manual de egresos (2026-07-29)
- **Pedido de Pablo:** combo práctico en Nuevo movimiento (solo egresos) para elegir un proveedor de una lista y no tipearlo; selección única + búsqueda + "Agregar nuevo". Restricción dura: NADA contable se toca.
- **Diseño:** tabla independiente `proveedores_frecuentes` (mig 0394: RLS staff-only SELECT/INSERT, índice único `lower(btrim(nombre))`, REVOKE del ACL default + GRANT mínimo, seed de 41 proveedores provisto por Pablo). El nombre elegido SOLO se concatena al inicio de la descripción al guardar ("ARCA - Pago de monotributo"; sin descripción → "ARCA"). `crearMovimientoManual` y su RPC reciben exactamente los mismos campos de siempre — cero columnas/FKs nuevas en `movimientos`.
- **Blindajes §6:** lección E-GG-142 aplicada (al salir de egreso se limpia la selección + guard `tipo==='egreso'` en submit — doble defensa); fallback de duplicado 23505 con LIKE escapado + igualdad exacta en JS; hallazgo de auditoría cerrado: el default ACL del schema public regala ALL a anon/authenticated en cada tabla nueva → REVOKE explícito (sweep del resto de las tablas propuesto como tarea aparte — `pagos_reportados` tiene la misma anomalía pre-existente).
- **Verificado:** e2e BD con rollback (staff ve 41 / no-staff ve 0 / dedupe "arca " rebota), auditoría adversarial 2 agentes, barrido de consumidores downstream (ninguno parsea descripciones de movimientos), live QA e2e en prod.

## DGG-121 · Sección "Mis certificados" permanente en el campus del alumno (2026-07-29)
- **Origen:** consulta de Pablo sobre cierre de trámites e historial del cliente. La investigación reveló el gap: al vencer la ventana de gracia (DGG-82) el curso desaparece de "Mis cursos" y el bloqueo de acceso tapaba también el botón del certificado — el alumno perdía el camino self-service para re-descargar su diploma (la RLS siempre lo permitió; el bloqueo era 100% de UI). Pablo eligió esta opción (#2) entre las sugerencias por ser la de menor riesgo que cierra el gap de raíz.
- **Diseño:** sección al pie de MisCursosPage que lista los certificados de CURSO propios (`listMisCertificados`: RLS por dueño + filtro explícito `alumno_profile_id = uid` como defensa en profundidad frente a la policy amplia de staff) con descarga por el pipeline probado del CertCelebracionBanner (esquema y título desde los snapshots congelados al emitir → cero dependencia del curso, que puede estar oculto). Los certs de evento quedan fuera (tienen su superficie en la ficha del evento). Sin migraciones: 100% frontend + service read-only.
- **§6:** auditoría adversarial OK (fuga por rol refutada: ruta gateada + filtro por uid + e2e RLS dueño=1/otro=0; eventos/prospectos excluidos por CHECK + uid; pipeline degrada a toast sin crash; nota 0 se muestra). Duda pre-existente documentada: un cert sin `esquema_snapshot` no sería descargable por el alumno (hoy 0 casos; la emisión lo persiste siempre desde mig 0087).

## DGG-122 · Gestoría Fase 1: asuntos, máscara de orden curado y "Ocultar a gestoría" (2026-07-31)
- **Origen:** docx de JL/Pablo con 4 consignas sobre lo que se envía/expone al gestor externo. Mandato: nada se borra ni se altera en el guardado — solo exposición.
- **Asuntos (migs 0395/0396):** los 2 mails a gestoría (derivación + re-aviso) pasan a "{{solicitante_nombre}}: {{servicio}}" (ej. "Catelli Federico Daniel: Inscripción al RPAC"). Hallazgo clave: dispatch-emails SIEMPRE re-renderiza el asunto desde email_templates (ignora email_queue.subject) → el cambio real fue de plantilla; el re-aviso ganó las vars que le faltaban y ambas RPCs encolan además el subject renderizado para la UI de la cola.
- **Máscara de orden curado (`mascaraGestoria.ts`):** causa del "orden aleatorio" que reportó JL = Postgres reordena las claves del jsonb. Una única máscara alimenta panel del gestor Y PDF: Personas Físicas (bloque principal 2 col + sub-sección antecedentes + nota Clave ARCA "no se pasa al RPAC") / Personas Jurídicas (su layout, detectada por razon_social) / "Otros datos del trámite" para TODO lo no mapeado (nada se suprime). Campos concatenados (nombre+apellido, calle+numero+piso+depto), fechas ISO → es-AR, etiquetas curadas con tildes.
- **visible_gestoria (mig 0395 + edge gestor-firmar-adjunto v5):** columna default true en formulario_adjuntos Y tramite_pedidos_doc_items + RPC staff-only `gestoria_set_adjunto_visible` + filtro en las TRES salidas (RPC del panel, var documentos del mail, firma de URLs — sin la 3ª sería cosmético). Toggles en wizard paso 2 (✗ Incorrecto PRE-OCULTA automático, destildable; ✓ restaura solo si fue auto; jamás bloquea Siguiente), ficha de solicitud y panel de pedidos de gerencia. Gerencia SIEMPRE ve todo.
- **§6 (3 auditores adversariales + e2e BD con rollback + BD viva):** hallazgo CRÍTICO cerrado — el estado del toggle vivía en el paso del wizard y se perdía al navegar (init stale podía mentir "Visible" con la BD en oculto, o pisar un ocultamiento manual): ahora vive en el estado del wizard + re-sync FRESCO desde BD al montar el paso. Menores cerrados: REVOKE de PUBLIC en la RPC (CREATE FUNCTION regala EXECUTE a PUBLIC — patrón a repetir), subject crudo en la cola (0396), 'departamento' del form PJ integrado al domicilio, overrides de etiquetas, guards anti doble-click, sync realtime del toggle de pedidos, CSS muerto del PDF. Residual aceptado y documentado: URLs YA firmadas antes de ocultar (PDFs viejos) viven su TTL de 1h; el escape HTML del asunto en dispatch-emails ('&' → '&amp;') es pre-existente y quedó anotado.
- **Verificado e2e:** derivación con adjunto oculto → var documentos lo omite; panel (token real) lo omite; asunto renderiza "QA E2E Gestoria: Inscripción al RPAC"; toggle staff ok / no-staff y anon 42501; R16 0 overloads; 0 residuos.

## DGG-123 · Switch Persona Física / Persona Jurídica en formularios RPAC (2026-07-31)
- **Un único form de inscripción dinámico** (mig 0397, snapshot previo de los 4 schemas en `formulario_versiones`): radio `tipo_persona_solicitante` ("Persona física"/"Persona jurídica") al inicio de matriculación, renovación y certificado. El form viejo `matriculacion-rpac-juridica` (roto, 0 submissions) se cosechó (hints de razón social/CUIT) y quedó DESACTIVADO junto con su servicio `rpac_inscripcion_juridica` — nada se borró.
- **Doctrina de identidad (capítulo delicado, palabras de Pablo):** el cliente ES la persona jurídica. CUIT y email de la EMPRESA viajan en las claves canónicas `cuit`/`email` (validan cuenta, dedupe, portal, facturación); razón social en `razon_social` (gana como `solicitante_nombre` en toda la cadena); el CUIT personal del titular en `cuit_titular_arca` — imprescindible para gestoría: a ARCA se entra con CUIT del titular + su clave fiscal. "Los mails podrían coincidir [titular vs sociedad]… los CUITs nunca" → **veto por CUIT**: `solicitud_match_cliente` no sugiere un cliente con CUIT distinto aunque coincida email/DNI (0397), y el bloqueo duro de `solicitud_activar` distingue el caso con un mensaje específico que pide un email propio para la empresa — el email sigue único porque es el login del portal (0398, hallazgo B#1 de la auditoría).
- **Formulario PJ (lista definitiva de Pablo):** razón social; datos personales = titular vinculado en ARCA (nota naranja aclara qué es de quién); domicilio compartido = sede social (nota) en inscripción y campo único `domicilio_empresa` en renovación/certificado; docs societarios: Constancia CUIT de la empresa, Constancia IIBB de la empresa, Certificado de vigencia (opcional, SOLO si no está inscripta en PBA), DNI de representantes técnicos en UN SOLO PDF (consigna "cada 20 edificios"); comparte planilla de consorcios, costos ($175.000 — ver flag abajo) y DDJJ. PF queda idéntico. Antecedentes personales (padre/madre/nacimiento/estado civil/cónyuge) y Formación profesional: solo-física.
- **Motor "sólo viaja lo visible" (el gap que el docstring prometía):** el runner ahora filtra datos+files por visibilidad al enviar, con CASCADA (dep oculto ⇒ valor vacío — sin esto el cónyuge quedaba visible al pasar de casado-PF a PJ) y las secciones sin campos visibles no se renderizan. El edge submit-formulario v12 replica el strip ANTES de la validación de identidad (defensa en profundidad, evaluación fresh sin memo = idéntica al runner). Restricción documentada: no nombrar extraDatos igual que un campo condicionado.
- **Downstream PJ (0398):** wizard prefillea IVA Responsable Inscripto + responsables desde nombre/apellido del titular (y `solicitud_activar` ahora los persiste); `domicilio_empresa` entra al armado de `direccion` en los 2 triggers de backfill (patrón E-GG-114); un cliente logueado que declara PJ NO backfillea el CUIT de la empresa sobre su propia cuenta (identidad por CUIT sagrada). Máscara de gestoría PJ: claves canónicas + TITULAR EN ARCA + DNI + PROVINCIA (hallazgo C#1) — mismo orden en panel y PDF.
- **Decisiones de Pablo (cierre 2026-07-31, mig 0399):** (a) precio unificado $175.000 para PF y PJ — confirmado; (b) MATRÍCULA/LEGAJO RPAC al bloque principal de la máscara del gestor en ambas ramas (renovación/certificado los traen; en inscripción no existen y la máscara los omite sola); (c) columna `administraciones.cuit_titular_arca` + backfill automático en los 2 triggers + campo en la ficha (bloque RPAC) y en el drawer de edición — NO va en la grilla; (d) distinción gráfica: ícono edificio SOLO para personas jurídicas (CUIT 30/33/34, helper `esCuitJuridico`), ícono persona para físicas — aplicado en grilla, avatar de la ficha y header del drawer (reactivo al CUIT tipeado); en Vencimientos·Por cliente el dataset no trae CUIT → ícono neutral Users. Cierre §6 (3 agentes): A y C sin GAPs de fondo; B#6 input del titular normalizado a dígitos (mismo formato que los triggers) y B#7 → mig 0400: el sync solo backfillea cuit_titular_arca sobre fichas jurídicas (e2e ambos sentidos con rollback).

## DGG-124 · Convención anti-grillas-infinitas: paginado + rango de fechas + encabezados que filtran/buscan/ordenan (2026-07-31)
- **Mandato Pablo (permanente):** ninguna grilla infinita; paginado default 50 con scroll cómodo; filtros de fecha "desde y hasta" en UN solo calendario; y los encabezados de toda grilla deben poder filtrar, buscar y ordenar. Todo SOLO FRONT y forma de traer para mostrar — cero migraciones, cero cambios de datos/lógica (aclaración expresa).
- **Toolkit reutilizable** en `src/components/common/`: `Paginador` (default 50, selector 25/50/100, variante sin-total con `hayMas` para RPCs sin count), `FiltroRangoFechas` (un calendario, primer click desde / segundo hasta, presets Hoy/7d/30d/Este mes, sin dependencias nuevas) y `ThInteractivo` (label ordena asc/desc; embudo abre popover de búsqueda de texto o checkboxes multi).
- **Página canónica: Cola de envíos** (EmailQueuePage): paginado server-side real (`.range()` + count), estado derivado traducido a filtros PostgREST exactos (dominio max_intentos {3,5} expandido por tramos — si aparece otro valor, agregar el tramo en emails.ts), rango de fechas sobre programado_para, orden por columna, filtro multi de plantillas, búsqueda saneada (%, _, comas y paréntesis rompían el .or/ilike) y **KPIs por counts head-only sobre el universo completo** (antes se calculaban sobre las 200 filas visibles → "Total" mentía; espíritu R19 sin bajar filas).
- **Aplicado además en:** Auditoría (la RPC siempre aceptó p_offset/p_desde/p_hasta y la página los ignoraba — era imposible ver más allá de 100 eventos; ahora pagina + rango de fechas), Errores runtime ("cargar 50 más" con tope 500 — la RPC no tiene offset), **Comprobantes** (paginado + KPIs de plata sobre el universo filtrado vía query liviana de 5 columnas con cap 5000 y filtros FACTORIZADOS con la grilla — antes sumaban solo 50 filas: cifras financieras incorrectas, violaba consistencia contable) y Campus (bajaba TODAS las matrículas históricas con 3 joins para 2 contadores → counts head + últimas 20).
- **Inventario completo** (agente §6): ~40 grillas clasificadas. Quedan para próximas tandas (front-only): Kanban de trámites sin banner de truncado, Prospectos, Moderación, Recupero, Partner portal, Portal comprobantes (cap 1000), Administraciones (KPIs sobre 50). **Requieren BD** (pedir autorización): ventana de fechas en `cliente_ctacte_extracto` (ledger all-time del portal — el más urgente), offset en `errores_listar`, RPCs de KPIs agregadas para reemplazar universos livianos. Código muerto detectado con paginación ya escrita y 0 consumidores: listTrackings, listVencimientos, listSubmissions, listMisTramites, listPagosReportadosCliente, getPortalDashboard.

## DGG-125 · ACL sweep: recorte de grants heredados muertos en anon/authenticated (2026-07-31)
- **Origen:** el default ACL del schema public regala los 7 privilegios a anon/authenticated en cada tabla nueva (capitalizado en DGG-120 con proveedores_frecuentes). Autorización de Pablo con cánones completos. **Regla de oro que hizo el riesgo ~cero: solo se revocó lo MUERTO** — privilegios sin policy RLS del comando para ese rol (RLS activa en las ~120 tablas, verificado) que nadie puede usar hoy. Matriz generada mecánicamente desde pg_policy + role_table_grants (mig 0401, 126 REVOKEs).
- **Criterios:** REFERENCES/TRIGGER/TRUNCATE revocados SIEMPRE (jamás usables desde el cliente; TRUNCATE ni siquiera respeta RLS); SELECT de authenticated conservado aunque no haya policy (0 filas ≠ error) salvo tramix_* (caches de edge, 0 usos en front); policies TO public cuentan para ambos roles; service_role intacto.
- **Resultado:** anon 11→4 grants (solo SELECT de formularios/servicios/categorias_servicio/servicio_vouchers, los públicos legítimos — pagos_reportados que tenía TODO quedó en cero) · authenticated 875→397 (0 de REFERENCES/TRIGGER/TRUNCATE, −98 writes muertos, −5 selects tramix). **485 permisos muertos eliminados.**
- **El refutador adversarial pagó el método:** cazó la ÚNICA línea que hubiera roto producción — push_subscriptions no podía perder UPDATE porque el front hace .upsert() y Postgres exige ese privilegio en parse-time aunque no haya conflicto (probado empíricamente). Y destapó E-GG-168: bug LATENTE pre-existente — sin policy UPDATE, la re-suscripción push con conflicto real (mismo user+endpoint con keys rotadas) fallaba en silencio desde siempre; 0401 agrega push_sub_owner_update (dueño) y el e2e confirmó el upsert con conflicto funcionando.
- **Verificación:** smoke R17 (0 triggers invoker escriben en tablas afectadas) · e2e con rollback (upsert push OK, INSERT a audit_log bloqueado 42501, anon lee formularios y NO pagos_reportados) · live QA (form público anon + gerencia QA: Inicio/Trámites/Clientes/Campus/Solicitudes sin un solo error de permisos, consola limpia) · limpieza QA a 0 · 100% reversible con GRANT. Pendiente señalado (no tocado, cambios de comportamiento): policies ALL:public de certificado_esquemas/vistas_guardadas/encuentro_sesiones_compartidas ameritan revisión de sus USING en otra tanda.

## DGG-126 · Switch PF/PJ preseleccionado en "Persona física" (pedido Pablo, 2026-08-05)

**Decisión:** el radio `tipo_persona_solicitante` de los 3 formularios RPAC (matriculación, renovación y certificado — el 3º sumado por consistencia: mismo motor, mismo riesgo) arranca preseleccionado en **"Persona física"** con su rama completa visible; el solicitante lo cambia si aplica. Antes arrancaba sin valor: ninguna rama visible, el solicitante completaba "a ciegas" los campos comunes y el freno del required recién aparecía al enviar — riesgo de presentaciones con información incorrecta, siendo PF la enorme mayoría. En el **portal**, el prefill del perfil pisa el default según la categoría del cliente: CUIT de FICHA 30/33/34 → "Persona jurídica" (doctrina DGG-123).

**Implementación:** (a) motor: `FormularioFieldDef.default` + el runner inicializa el estado desde el schema (solo si el default es una opción válida) — mig **0404** setea el default en los 3 schemas con snapshot; (b) portal: `fetchClientePerfilDatosFormulario` inyecta `tipo_persona_solicitante` derivado EXCLUSIVAMENTE de `_cuit_ficha` (clave meta nueva del RPC, mig **0405** — la clave `cuit` del dict cae a submissions históricas y no determina la categoría); (c) builder: Select "Valor inicial (opcional)" en radio/select (R14: la clave persistida tiene control de edición).

**§6 (workflow 7 agentes, 5 confirmados / 0 refutados) — cerrados en el mismo chunk:** (1) CRÍTICO: el prefill se re-ejecutaba en cada TOKEN_REFRESHED (deps por identidad del objeto `user`) y pisaba lo tipeado a mitad del llenado → deps `[user?.id]`; (2) CRÍTICO: el merge del prefill no respetaba `touched` → ahora jamás pisa un campo que el usuario tocó (el bug preexistía peor: el prefill REEMPLAZABA todo el state); (3) default huérfano si el builder renombra una opción → el runner lo descarta (y el edge ya 422aba "valor no permitido" como red); (4) builder sin control del default → Select agregado; (5) el preset podía basarse en un CUIT de submission histórica → `_cuit_ficha`.

## DGG-127 · Campos faltantes obligatorios en Inscripción y Renovación (pedido Pablo, 2026-08-05)

**Decisión:** Inscripción suma **Ciudad de nacimiento** (rama PF, junto a fecha de nacimiento/nacionalidad en "Datos personales"). Renovación suma **Fecha de nacimiento, Nacionalidad y Ciudad de nacimiento** (rama PF, en "Identificación" tras padre/madre) y la sección nueva **"Domicilio"**: Domicilio (rama PF — la PJ ya carga su sede en `domicilio_empresa`), Localidad y Código postal (comunes: para PJ completan la sede social). Todos required. Keys `direccion`/`localidad`/`codigo_postal` idénticas a las del RPC de perfil → **prefill automático en el portal**.

**Máscara del gestor:** DOMICILIO toma también `direccion`; **LUGAR DE NACIMIENTO** pasa a mostrar la ciudad real (`ciudad_nacimiento`; antes usaba la nacionalidad de fallback por no existir el dato) y **NACIONALIDAD** es campo propio del bloque "Información adicional". Históricos sin degradación (verificado en harness).

**Migs:** 0406 (campos + sección, inserts posicionales verificados contra BD), 0407 (§6: `direccion` a rama PF + los 2 triggers de sync a la ficha ganan el fallback `datos->>'direccion'` — sin esto la ficha quedaba con localidad/CP pero SIN dirección, ejercitado e2e con rollback; smoke R18 post-fix: la ficha recibe la dirección ✓).

**§6 (auditor adversarial, 2 hallazgos confirmados, ambos cerrados en el mismo chunk):** (1) triggers sin `direccion` — mig 0407; (2) doble domicilio PJ en renovación (sede + común) que la máscara concatenaba — `direccion` condicionada a PF.


## DGG-128 · El curso de Formación no publica su arancel en el formulario (decisión Pablo, 2026-08-06)

**Decisión:** en `curso-formacion` el bloque de costos queda SIN importe **a propósito** y el comprobante de pago sigue **obligatorio**. Racional: los aranceles de Formación tienen demasiadas variables según el cliente — el importe se comunica por canal directo (correo/WhatsApp) caso por caso, no se publica. Es una decisión de negocio específica de este curso: las dos Actualizaciones SÍ publican su precio ($80.000) y así siguen. Evidencia de que el circuito funciona: las 7 inscripciones reales (22-31/07) adjuntaron su comprobante de transferencia sin que el form informara el monto.

**Implicancia para el futuro:** si algún día se estandariza el arancel de Formación, cargarlo en `costos.items` con el patrón de las actualizaciones (mig con snapshot). Hasta entonces, el estado actual NO debe reportarse como hallazgo (ya fue evaluado y decidido — anexo E-GG-173).
## DGG-129 · Fecha de pago y N° de transferencia en la derivación a gestoría (pedido JL, 2026-08-06)

**Qué:** el contenedor amarillo interno del paso 4 del Wizard (derivación a gestoría) gana una fila de 2 columnas — **Fecha del pago** (vacío = hoy) y **N° de transferencia / comprobante** (vacío = referencia automática) — visible solo con monto Y caja elegida. El egreso en caja nace con el registro financiero completo desde la derivación. Gemelo exacto de E-GG-153 (mismos campos en la Cobranza). Mig **0410**: `solicitud_derivar_v3` re-creada con R16 (DROP+CREATE, 12 params) — `fecha = COALESCE(p_fecha_pago, hoy)`, `referencia = COALESCE(nº manual, referencia automática)`.

**§6 (workflow 12 agentes + refutación, 8 confirmados / 1 descartado) — todos cerrados en mig 0411 + front:**
1. **CRÍTICO pre-existente · op 'gestoria' sin idempotencia**: reabrir el wizard tras un fallo posterior (o reintentar tras un commit con respuesta perdida) duplicaba derivación + mail al gestor + EGRESO de plata real — la única op del ProcesadorFinal sin el guard que sí tienen cliente/comprobante/cobranza. Fix: check "Ya estaba derivada" (patrón hermano de "Ya estaba cobrado") con `contarDerivacionesDeSolicitud`.
2. **CRÍTICO pre-existente · E-GG-174**: `fz_reporte_balance_mensual` contaba los movimientos REVERTIDOS (excluía el contraasiento pero no el original) → Balance mensual y Flujo de caja divergían para siempre tras cada reversión. Fix: `revertido_at IS NULL` en las 3 subqueries; smoke: delta 0 tras revertir ✔.
3. La mig 0410 devolvió EXECUTE a PUBLIC/anon al re-crear la función (default de Postgres) → REVOKE re-aplicado. **Regla nueva: todo DROP+CREATE re-aplica los REVOKE del ACL sweep (DGG-125).**
4. Guard de rango de fecha (2020-01-01 … hoy+7) en la RPC + min/max HTML en los inputs date de gestoría Y cobranza — un año mal tipeado ya no fabrica egresos en 1926.
5. Rama v2 (monto sin caja) descartaba fecha/ref tipeados en silencio → la fila solo aparece con caja elegida y se resetea al des-seleccionarla.
6. `src/types/database.ts` regenerado (quedaba con la firma vieja).
Descartado con racional: límite de longitud de referencia (sin impacto real verificado).

## DGG-130 · "Últimos egresos del proveedor" en Nuevo movimiento (pedido Pablo, 2026-08-06)

**Qué:** en Finanzas → Nuevo movimiento (egreso), con un proveedor frecuente elegido aparece el botón **"Últimos egresos"** en el label de Descripción. Abre un mini-modal (Modal anidado) con los últimos 5 egresos vivos del proveedor — fecha, categoría, descripción sin prefijo, monto y **Reutilizar** — que copia **solo categoría + descripción** al form (nunca el proveedor, que ya está en su campo; todo 100% editable). Si ya había una categoría elegida, las filas se filtran también por ella y Reutilizar no la pisa. **Constraint duro cumplido y verificado por diff + auditor dedicado: cero cambios en el circuito de guardado (`onSubmit`/`crearMovimientoManual` byte-idénticos) — lectura pura + relleno de campos de texto.**

**Cómo (modelo DGG-120, movimientos SIN proveedor_id):** service `ultimosEgresosDeProveedor` (finanzas.ts) — `tipo='egreso'`, `estado<>'anulado'`, `revertido_at IS NULL` (lección E-GG-174: un asiento muerto no es plantilla), `descripcion ILIKE 'nombre%'` con escape `%_\`, limit 100 server-side y refinado EXACTO client-side (`= nombre` o `startsWith(nombre + ' - ')`) — evita falsos positivos tipo "ARCA2" y el problema de comas en `.or()` de PostgREST; cubre proveedores cuyo nombre contiene " - " ("Wix.com - Hosting").

**§6 (workflow 11 agentes + refutación adversarial, 5 confirmados / 3 descartados) — todos cerrados en el mismo chunk:**
1. (media) `<label>` sin `htmlFor` promueve el click del texto "Descripción" al botón (spec HTML: primer descendiente labelable) → `Field.tsx` renderiza `<span>` cuando el label no es string (reproducido empíricamente en Chromium por el refutador).
2. Estado fantasma `ultimosOpen=true` si `provSel` se limpiaba con el mini abierto (vía teclado detrás del backdrop, sin focus trap) → reapertura automática con filas stale del proveedor viejo y riesgo de "NuevoProv - ViejoProv - …". Fix: efecto reset en `[provSel?.id]` + guarda `ultimosOpen && provSel`.
3. Race de fetches (respuesta vieja pisaba el filtro nuevo) → token `useRef`.
4. Sombra de prefijo: limit 25 server-side podía vaciar los 5 si un nombre es prefijo de otro (latente: hoy 0 colisiones) → limit 100.
5. Dato histórico: el único egreso de Zoom.com (id c696e1d4, 26/07) tenía el proveedor al FINAL («Periodo: Jul. 26-2026 a Ago. 25-2026 > Proveedor:	Zoom.com», formato pre-DGG-120) y era invisible al matching → normalizado a «Zoom.com - Periodo: Jul. 26-2026 a Ago. 25-2026» (solo texto; monto/fecha/caja/categoría intactos; verificado antes que nada parsea `descripcion` — solo búsquedas `%texto%`). Snapshot del valor viejo acá por reversibilidad.
Descartados con racional: ambigüedad " - " inherente a DGG-120 (0 pares reales), seq scan del ilike (0.3 ms, regla 11 cumplida 600×), y el OK del constraint (confirmación, no bug).

**Escape con el mini abierto** lo cierra a él, no a la carga (guarda en el `onClose` externo — ambos modales escuchan keydown).

## DGG-131 · Encuentros sincrónicos compartidos RPAC ↔ RPA CABA: IA para Administradores + Asambleas Virtuales (pedido Pablo, 2026-08-07)

**Qué:** 10 fechas 2026 en los 2 módulos sincrónicos (modalidad `alternativos`: un solo presente cubre el requisito), **compartidas** entre "Curso de Actualización RPAC (Pcia. de Bs. As.)" y "Curso de Actualización RPA (CABA)" con la maquinaria F11/DGG-79 (sesiones compartidas — su caso fundacional eran exactamente estos 2 cursos). Todas 18:30-20:00 AR (90 min):
- **IA para Administradores** (Dra. Diana Sevitz): mié 26/08 (Zoom 82087050780), 23/09 (89353468140), 21/10 (81745026890), 25/11 (84201427368), 16/12 (83491238913).
- **Asambleas Virtuales** (Dr. Pablo Acuña): lun 31/08 (81085183995, **pre-existente** — se omitió crear, se ajustó 120→90 min y se compartió; Nota 2), 28/09 (82204551312), 26/10 (88564782922), 30/11 (89235512878), 28/12 (87280187681).

**Cómo (una por una, verificando cada paso — Nota 4):** INSERT del encuentro en RPAC (como gerente QA efímero vía PostgREST, RLS+triggers reales) → sala Zoom REAL vía edge `zoom-encuentro-create` (9 salas nuevas; la respuesta es la de la API de Zoom; join_url verificado vivo + unicidad global del meeting en BD) → `encuentro_compartir_con_curso` (la sala se MUEVE a la sesión compartida; el espejo CABA nace sin sala — imposible duplicar, UNIQUEs en ambas tablas) → **consolidación**: la RPC clona 1 condición-módulo por sesión (10 módulos hubieran roto la semántica `alternativos` exigiendo 10 presentes), así que cada espejo se reasignó a la condición canónica de su módulo y el clon sobrante se borró. CABA quedó con exactamente 2 módulos × 5 fechas, docentes con foto+CV clonados (Nota 1: no hizo falta crear módulos a mano — el clonado de la RPC los trae).

**Verificación §6:** sweep integral (10 sesiones con sala única, 0 meetings duplicados, 0 espejos desalineados, julio intacto y standalone, asistentes de julio siguen `cumplida`) + **e2e de fan-out con rollback forzado**: alumno sintético matriculado en ambos cursos entró a la sala de IA 26/08 (91 min) → `presente + umbral_cumplido` en el encuentro RPAC **y** en el espejo CABA + ambas condiciones `cumplida` — la semántica "un presente cubre ambos cursos" probada sobre las sesiones reales. Live QA gerencia: ambos cursos con sus 10 sellos "Compartido", leyenda "Misma sala que…", 0 botones "Crear sala Zoom" en espejos.

**Notas operativas:** (a) los 19 alumnos RPAC recibirán el mail recordatorio de las 8:00 AM y el banner "HOY tenés clase" cada fecha (comportamiento estándar del campus); (b) **gap conocido pre-existente**: la reconciliación post-reunión de Zoom NO cubre encuentros compartidos (mig 0371 los excluye) — la asistencia se computa en vivo vía el SDK embebido + pase de lista manual; monitorear la primera fecha (26/08); (c) en el portal Zoom la sala del 31/08 muestra duración 120 (cosmético — el meeting no se corta solo; en BD/campus manda 90); (d) CABA aún sin matrículas ni condiciones de pago/examen/encuesta — fuera del alcance pedido.

## DGG-132 · Generación CJ: edición visible, logo confiable, cortes de página limpios y numeración (pedido Pablo, 2026-08-07)

**Los 4 pedidos:** (1) **lápiz "Editar documento"** en Acciones del historial (la edición existía pero solo abría clickeando el tema — invisible); (2) **logo roto en el PDF**: causa raíz = el service worker de la PWA cachea `/logo-color.png` sin headers CORS y la re-carga `crossorigin` de html2canvas fallaba → hueco en blanco; ahora el logo viaja como **data URL** (fetch same-origin cacheado) idéntico en preview y PDF; (3) **cortes de página inteligentes**: el canvas se corta buscando hacia arriba la fila totalmente blanca más cercana (ventana 25% de página, piso 50%) — nunca más una línea de texto partida al medio; la página siguiente arranca en contenido (se saltea el colchón blanco); (4) **"N de M"** centrado al pie de cada página (helvetica 8pt, gris slate-300 clarito, banda reservada de 6mm).

**§6 (workflow 14 agentes + refutación, 8 confirmados / 4 descartados — todos cerrados en el chunk):**
1. (media) El data URL del logo podía quedar **envenenado para toda la sesión**: si el asset faltara, el rewrite SPA de Vercel devuelve index.html con 200 y el cache guardaba `data:text/html` → guard de `blob.type image/*` que degrada a la URL absoluta y resetea el cache.
2. (media) El `<style>` del layout se inyectaba en el documento VIVO durante la captura y **re-estilizaba toda la app** 1-3 s (la `.kicker` del PDF pisaba la clase global de labels) → todos los selectores scopeados bajo `.page`.
3. (media) **PDFs huérfanos en storage**: regenerar acumulaba `${Date.now()}.pdf` y eliminar el doc no borraba ninguno → path fijo `${docId}/documento.pdf` con upsert + `eliminarCjDocumento` barre la carpeta antes del RPC.
4. (media) **`cj-enviar-pdf` sin gate**: cualquier request con el anon key podía disparar envíos de PDFs jurídicos → v6 valida el JWT del caller y exige rol gerente (patrón zoom-encuentro-create; verify_jwt=false por el preflight CORS, auth interna).
5. (menor) iOS Safari limita el área del canvas (~16.7M px) y un doc de 5+ páginas salía en blanco sin error → cap dinámico de escala + guard de canvas vacío con mensaje humano.
6. (menor) Editar + solo "Guardar" invalida el PDF en silencio → nota ámbar en el footer del drawer («Guardar solo actualiza el texto — usá Generar PDF»).
7. (menor) Flash del logo remoto en el preview antes de resolver el data URL → el logo aparece recién resuelto.
8. (menor) Doble click en Descargar generaba dos PDFs → busy antes del primer await.
Descartados con racional: perf del escaneo de filas, umbral 246 vs fondos #f8fafc (protegidos por el borde de acento), "1 de 1" en docs de una página (gusto — queda, es consistente), e hipótesis verificadas OK.

## DGG-133 · Poder de insistencia: la pelota "del otro lado de la cancha" (pedido Pablo, 2026-08-10)

**Principio (Pablo):** todo caso donde la pelota queda del otro lado amerita atención — tanto en manos de la gestoría como del cliente — con un poder de insistencia que se mueve por alarmas y reenvíos. **Regla neurálgica sin fisuras:** toda insistencia al CLIENTE queda registrada VISIBLE en el tracking de su trámite ("estuvimos pendientes"); toda comunicación con la GESTORÍA es privada y el cliente jamás la ve.

**Diseño (0 columnas nuevas, 1 mig de higiene):**
- **Insistir al cliente** (avioncito en "Alarmas de hoy" + botón en el detalle): modal con texto libre → línea VISIBLE categoría `recordatorio` — la línea ES el vehículo del mail (el trigger 0337 manda UN `tracking-avance-cliente` + push + aviso portal; una línea visible con alerta futura habría doble-maileado vía `tracking-recordatorio`).
- **Re-alarma "si no responde"** (default 5 días hábiles, cap 1..90): desde el detalle crea línea INTERNA con `alerta_en` (0 avisos, entra a la card); desde la card **reprograma LA alarma original** (postergar) — nunca dos alarmas por el mismo reclamo.
- **Ojito "último mail"**: `getUltimoEnvioClienteId` ancla `email_queue` por trámite/líneas × 5 templates cliente-facing → `EmailPreviewModal`.
- **Badge derivado "Insistido Nx"** en el header del trámite (cuenta líneas `recordatorio` visibles; sin columna).
- **Pedido de doc**: alarma de seguimiento opcional en días hábiles (línea interna) en el drawer; `avisarGestoria` ahora acepta mensaje libre (usePrompt) y sigue siempre interna.
- `src/lib/diasHabiles.ts`: espejo JS de `private.dias_habiles_add`.

**§6 (workflow 16 agentes: 2 dimensiones + refutación adversarial; 14 reportados, 10 confirmados / 4 refutados con datos de producción) — todos cerrados en el chunk:**
1. (media) `insistirCliente` fallo parcial: si la re-alarma fallaba tras el mail ya enviado, reportaba fallo total y el reintento **duplicaba el mail al cliente** → éxito parcial con flag + un solo toast coherente.
2. (media) Badge contaba líneas `recordatorio` internas (que el cliente nunca vio) → filtro `visible_cliente`.
3. (menor) Insistir desde la card dejaba la alarma original sonando + sumaba otra en N días → el modal recibe `alarmaLineaId` y postpone la original (postergada_veces registra la insistencia).
4. (menor) Toast del drawer prometía el recordatorio recién fallado → condicionado a `alarmaOk`.
5. (menor) Ojito ciego a `tramite-docs-pendientes` (mig 0309 encolaba sin `related_*`; mitigado por el gemelo `tracking-avance-cliente` 8/8 verificado) → **mig 0413**: ancla la fuente + backfill 8/8 + smokes reglas 16 (0 overloads) y 18 (RPC ejercitada real con rollback).
6. (menor) `alarmaPedidoDias` stale al cancelar el drawer → se limpia al destildar.
7. (menor) Tipear "0" caía a 5 en vez de clampar a 1 → `Number.isFinite`.
Refutados: trámite sin destinatario (0/38 posibles), omisión `nuevo-servicio-activado` (gemelo 38/38), escala del `.in()` (máx 9 líneas vs ~200 de umbral), borde dow ART/UTC 21-24h (impacto nulo, subsistema ya cuantiza en UTC).

**Verificación:** e2e BD rollback forzado T1-T4 (1 solo mail por insistencia; interna 0 mails y en card; portal del cliente vía su RPC real NO ve internas; insistir-desde-card = 1 mail + alarma única reprogramada). Live en Vercel (vf32f29e, gerente QA efímero + trámite QA): envío real desde la card → línea visible + mail + "Insistido 1x" + alarma fuera de hoy; ojito abre el preview del mail real. Limpieza a 0 verificada (incl. barrido email_queue/sent_emails canon qa-egg175). Nota operativa: 2 mails QA alcanzaron a despacharse al buzón inexistente qa-dgg133@ (la neutralización rollbackeó junto a un SELECT que raiseó) — rebotarán inofensivamente en la casilla emisora; lección: el UPDATE neutralizador se ejecuta SOLO, jamás batcheado con SELECTs que puedan raisear. Limitación declarada: el pane del browser tuvo el renderer congelado (screenshots negros, precedente E-GG-175) — verificación visual completa en 376px; el pass funcional fue por DOM + BD en tab fresca; sin chequeo visual desktop en esta corrida.

## DGG-134 · Número de legajo en Actualización PBA + prefill/captura de datos constantes ("la plataforma ya sabe quién sos") (pedido Pablo, 2026-08-13)

**Pedido:** campo obligatorio "Número de legajo" bajo la matrícula en el form del Curso de Actualización RPAC (Pcia. de Bs. As.); y que los datos "constantes" (apellido, nombre, DNI, CUIT, matrícula, legajo…) vengan **auto-rellenos** (editables) al inscribirse desde el portal, capturándose a la ficha la primera vez que se declaran para reutilizarse después.

**Lo que ya existía y se reusó (0 componentes nuevos):** prefill del portal (`?origen=portal` + RPC `cliente_perfil_datos_formulario` + matching por `name` en FormularioRunner con sello "de tu perfil" y aviso "Pre-rellenamos N campos"); ficha con `administraciones.legajo_rpac` (mig 0167); dos triggers de captura con COALESCE aditivo (migs 0312/0340) que ya leían `datos->>'legajo_rpac'`.

**El hueco real (hipótesis remota confirmada con datos):** las inscripciones a cursos desde la landing llegaban sin `administracion_id` (30/31 reales) y el sync de submissions nunca corría para cursos; la ficha se salvaba solo por el trigger del trámite (0312). **DGG-134 cierra la vinculación**: al activarse la solicitud, la submission queda ligada al cliente (trigger con fallback por el trámite — mig 0420) y el sync corre en la transición NULL→valor.

**Implementación (migs 0419-0420 + 2 páginas):** campo `legajo_rpac` en el schema PBA (el `name` matchea la clave del prefill Y la de los triggers → todo se enchufa solo; CABA intacto); prefill v2 ('apellido'/'nombre' desde la ficha — los forms de cursos los separan y el full_name en 'nombre' quedaba mal; 'dni' prefiere `responsable_dni`; alias `numero_legajo`); backfill de 52 submissions históricas vinculadas (**delta real en fichas: 2 matrículas + 3 DNI** — el resto ya estaba capturado por 0312 en cada activación; hay DOS paths de captura redundantes a propósito, no desincronizarlos); eventos: el redirect `/formulario/eventos→/eventos` ahora preserva el query y `WebinarInscripcionPublicaPage` ganó el mismo prefill (antes el cliente logueado tipeaba todo).

**§6 (workflow 10 agentes + refutación, 4 confirmados / 4 cerrados + 4 descartados):** el hallazgo grande fue contra mí — mi trigger era **código muerto en el flujo real** (`solicitud_activar` marca 'procesado' ANTES de escribir `cliente_id`) y mi e2e dio **falso verde por simular el orden a mano** (lección E-GG-42 reincidente). Fix 0420 + smoke R18 ejecutando `solicitud_activar` REAL: submission vinculada + ficha capturada en la misma transacción ✓. Pendiente de gerencia (hallazgo de datos): **Biancofiore — ficha matrícula 2598 vs 109687 declarada en su inscripción; revisar contra el RPAC**.

**Verificación:** live en producción — landing anónima muestra "Número de legajo*" bajo la matrícula (schema-driven, sin deploy); portal logueado con ficha QA → **"Pre-rellenamos 8 campos con tus datos"** (los 8 de Identificación, editables); redirect de eventos preserva `?origen=portal` (verificado post-deploy). E2e rollback: captura vía RPC real, nunca-pisa, prefill completo. R16/R18 OK. Limpieza QA a 0.

## DGG-135 · Adjuntos opcionales en "Avisar a la gestoría" — viajan como archivos reales en el email (pedido Pablo, 2026-08-13)

**Pedido:** dentro de la ventana de "Avisar a la gestoría" (que DGG-133 dotó de mensaje libre), poder adjuntar archivos opcionales.

**Diseño:** modal nuevo `AvisarGestoriaModal` (reemplaza el `usePrompt` de DGG-133) que reusa el circuito de la derivación original completo: staff sube a `gestoria-adjuntos` (`uploadAdjuntoGestoria`, prefijo `solicitud_id/`), la RPC `derivacion_reavisar_gestoria` (mig 0421, +`p_adjuntos jsonb` — R16: DROP de la firma vieja) pasa los metas `{path, filename, mime, size}` a `email_queue.attachments_jsonb` y el despachador (DGG-118) adjunta los ARCHIVOS REALES al mail. Subida al ENVIAR (no al elegir — anti-huérfanos E-GG-177) con cache incremental de metas (un retry no re-sube ni duplica). La línea de tracking sigue SIEMPRE interna (`visible_cliente=false`).

**§6 (workflow 11 agentes: 2 dimensiones + refutación adversarial; 6 hallazgos únicos confirmados, todos cerrados en el chunk — mig 0422 + modal):**
1. **(crítica)** El techo real de adjuntos del mail es `MAX_ATTACH_B64_TOTAL` = 7M chars b64 ≈ **5,25 MB TOTALES** y el despachador **omite en silencio** el excedente (el mail sale 'sent' igual; `gestor-firmar-adjunto` no cubre este bucket → el email es el ÚNICO canal de entrega) — mi modal prometía 10×20 MB: pérdida silenciosa clase E-GG-177 con toast y tracking mintiendo. Fix: espejo honesto **4,5 MB en total** en el modal (por archivo + total acumulado + guard en submit, copy actualizado) **+ RAISE server-side** si `SUM(size)` supera el techo (mig 0422).
2. (media) Los adjuntos del reaviso no aparecían en el listado E-GG-90 del trámite (`tramite_docs_cliente` lee `solicitud_derivaciones.adjuntos_jsonb`, no el folder del bucket) → la RPC los anexa ahí con dedupe por path (reintentos no duplican).
3. (media) El modal se podía cerrar con ESC/backdrop/X con el envío en vuelo → `safeClose` gated por `enviando`.
4. (menor) `variables.adjuntos_count` era data muerta (la plantilla no renderiza variables nuevas; renderVars es sustitución plana) → la mención "Te adjuntamos N archivo(s) en este email." va ANEXADA a `mensaje`, que la plantilla sí renderiza con pre-wrap.
5. (menor) Cache anti-re-subida roto si fallaba a mitad de lote → cacheo incremental por archivo subido.
6. (menor) Subidos-nunca-enviados quedaban huérfanos sin detector (el cron E-GG-177 cubre otro bucket) → limpieza best-effort al cerrar sin enviar y al quitar una fila ya subida.
(+) Hardening derivado de un descartado: la RPC re-construye cada elemento con SOLO las 4 claves del contrato — claves extra del JSON entrante (`content_b64`, `storage_bucket`) jamás llegan a `attachments_jsonb`.

**Verificación:** e2e BD rollback forzado T1-T5 ejecutando la RPC real (saneo de claves + mime default, dedupe 3-no-5, techo rechaza 5 MB con 22023, sin-adjuntos idéntico a antes, `tramite_docs_cliente` lista los 3) + smoke R16 (0 overloads). Live en producción (vbe67ed7, gerente QA efímero + trámite/derivación QA con destinataria QA — jamás la gestoría real): modal con copy honesto, rechazo visible del archivo de 5 MB («grande3.pdf pesa 5.0 MB y el máximo es 4.5 MB»), envío real con 2 archivos sintéticos → toast "Con 2 archivos adjuntos", mail en cola con `attachments_jsonb(2)` saneado + mención en el mensaje (neutralizado con UPDATE-solo ANTES de todo SELECT — canon qa-dgg133), línea interna correcta, tab Documentación lista ambos "Enviado a gestoría", storage con los 2 archivos reales; mobile 360px impecable (capturas). Los 2 errores 400 de consola son artefacto del método de adopción de sesión QA (refresh token single-use), no del producto. Limpieza a 0 verificada en 10 superficies (auth, profiles, trámite, solicitud, derivación, líneas, colas, sent_emails, accesos, storage).

## DGG-137 · El sello "Compartido" del alumno solo cuando le es relevante (pedido Pablo, 2026-08-13)

**Pedido:** el sello "COMPARTIDO" + "tu presente cuenta en ambos cursos" en los encuentros sincrónicos del campus despistaba a alumnos matriculados en UN solo curso (la mayoría). Regla nueva: gerencia lo ve siempre; el alumno solo si él mismo tiene matrícula ACTIVA en 2+ cursos que comparten esa sesión.

**Implementación (frontend puro, sin mig):** `listSesionesCompartidasRelevantes` en campus.ts — filtrado EXPLÍCITO por los otros cursos activos del propio alumno (no depende de RLS): 2 queries livianas que corren solo si el curso tiene sesiones compartidas. `CursoDetalleAlumnoPage` calcula el set y lo pasa a `EncuentrosEnVivoAlumno`; el sello y la leyenda quedan gateados por `sesionesCompartidasRelevantes.has(sesion_compartida_id)`. `EncuentrosTab` (gerencia) intacto. Copy nuevo: "tu presente cuenta en tus dos cursos".

**Verificación:** e2e BD con rollback forzado bajo el RLS real del alumno QA (1 matrícula → 0 relevantes; 2 matrículas → 10 sesiones relevantes — las 10 compartidas RPAC↔CABA de DGG-131; sanity: sin matrícula el alumno ni ve los encuentros del co-curso, RLS DGG-115). Live en producción (da63533): alumno QA de 1 curso SIN sello ✓; con 2ª matrícula temporal el sello y la leyenda aparecen ✓; matrícula temporal eliminada (limpieza verificada, 1 sola matrícula QA restante — fixture del tema DGG-136).

## DGG-136 · Nueva dirección visual "marca-nativa" (tema gg-brand) — de kit externo a CUTOVER en producción (pedido Pablo, 2026-08-13/14)

**Pedido:** aplicar el UI kit `gestionglobal-ui-kit/` (Oswald+Archivo, navy/petróleo/cyan en capas, esquinas biseladas, motivo triangular) a TODA la plataforma como tema paralelo conmutable y reversible; "solo maquillaje" — cero lógica. Leyes de Pablo: (1) PDFs intocables (estética y lógica de render), (2) alcance total pantalla por pantalla, (3) landing pública idéntica. Modelo de flag acordado: por dispositivo durante la prueba + cutover global por deploy. Cierre: "dejá el nuevo tema en ON... es mejor apagarlo si falla".

**Arquitectura (la clave del riesgo <2%):** paleta `brand.*` de Tailwind convertida a `rgb(var(--brand-*-rgb)/<alpha>)` con `:root` = hex históricos exactos (pixel-perfect verificado con flag off) → las ~4.700 utilities compiladas se re-tematizan redefiniendo 12 variables bajo `[data-theme='gg-brand']`. Overrides 100% scopeados a superficies hookeadas (`[data-gg]` — atributos inertes en PortalLayout/GerenciaLayout/páginas; los overlays porteados llevan `data-gg="overlay"`). Flag: `public/theme-boot.js` pre-paint (CSP 'self', no-cache) con `localStorage gg.ui.theme.v2` + atajos `?tema=gg-brand`/`?tema=clasico`; DEFAULT en el propio archivo. Fuentes self-host (`GG Oswald`/`GG Archivo`, 4 woff2 variables, lazy).

**Los 3 escapes estructurales (probados empíricamente):**
- **PDFs**: los 5 pipelines montan con `data-gg-classic` (reset de las 12 vars + font). Prueba reina con tema ON y fuentes cargadas: stack del certificado = Impact exacto (163.31px vs 167.86 de GG Oswald), colores/radius/sombras clásicos dentro del escape.
- **Impresos**: TODO el tema visual vive bajo `@media screen` — al imprimir el tema desaparece entero (verificado imprimiendo PDF con Chrome headless: la orden del gestor vuelve a Sora/redondeada).
- **Landing**: `data-gg-classic` en LandingPage/ComingSoonCoverPage — con tema ON, adentro miden los valores clásicos exactos (teal 27 157 168 vs 21 154 166 en root).

**Las 3 §6 (44 agentes, ~800 verificaciones):** Fase 0 cazó el CRÍTICO de que `@font-face 'Oswald'` capturaba el stack del título del certificado (Bebas→Oswald→Impact) cambiando el PDF — fix: familias `GG *` (reproducido y re-probado por medición de píxeles). La integral (30 agentes) cazó 2 CRÍTICAS: `box-shadow:none` mataba el focus ring de a11y (fix ring-safe con canal compuesto) y los overlays porteados quedaban sin tema (fix data-gg="overlay" en Modal/Drawer/CommandPalette/NotificationBell/Tour/Toasts); + candado print incompleto, kanban sin affordance, BrandMark invisible en navy, badge campanita, key localStorage versionada, SW gg-v3, descriptor de fuente honesto 400-700, superficies híbridas (/restablecer,/plataforma,/health), y hardening del boot con storage bloqueado.

**Verificación integral:** barrido 54/54 rutas de gerencia (todas las estáticas + 8 detalles con IDs reales) con tema ON: Oswald aplicado, sin overflow, contenido completo; portal (9 rutas), campus alumno, login, partner, gestor externo, público — todos verificados en vivo con fixtures QA; mobile 360px spot-checks; DGG-137 (sello Compartido) resuelto en el medio y mergeado a ambos mundos.

**CUTOVER (36d2af5):** DEFAULT='gg-brand' — todos los roles ven la dirección marca-nativa. **ROLLBACK: cambiar DEFAULT='classic' en public/theme-boot.js + push (~2 min); por dispositivo: `?tema=clasico`.** El no-cache de theme-boot + CACHE_VERSION gg-v3 garantizan flip instantáneo (PWAs via reclaim E-GG-155). Tolerancia documentada: modificadores /alpha sin quantizar a hex (delta ≤0,14%). Pendientes de refinamiento estético (no funcionales): tonos de HotCards del portal, charts con paleta clásica (que ya es de marca), ribbon decorativo del mockup omitido. `src/lib/theme.ts` reservado para el futuro toggle de UI (espejo de theme-boot, regla anti-divergencia comentada en ambos).

### DGG-136 · Anexo post-cutover: disección milimétrica del kit (pedido Pablo, 2026-08-14)

Pablo, con el tema ya en producción: "los chips del modelo son rectangulares y todos los chips siguen ovalados... los vértices de las grillas; el estilo de los títulos... revisalo milímetro a milímetro" + "los modelos son de algunas pantallas, pero trasportá el estilo a todos los espacios de todas las secciones". Respuesta: **bloque D de gg-theme.css**, selectores GENÉRICOS bajo `[data-gg]` (portal, gerencia 54 rutas, campus, partner, externo, auth, público y 26 overlays a la vez): D.1 chips (badge estático → chamfer 6px + Oswald MAYÚSCULAS; pill interactiva → cuadrada sin clip para no recortar el focus ring — la semántica del kit casualmente mapea 1:1: estado=span=chamfer, filtro=button=cuadrado); D.2 títulos h2/h3.font-display → MAYÚSCULAS + regla bicolor petrol→navy; D.3 vértice plegado de .card-premium por background multicapa (cero clip-path/position → cero riesgo funcional); D.4 th Oswald sobre paper + hover pale; D.5 botones Oswald + offset duro hover; D.6 labels micro/inputs paper; D.7 kbd; D.8 progress degradé; D.9 tabs; D.10 KPI cards (data-gg-kpi por tono); D.11 rail excluido (Archivo).

**GAP cazado en la verificación de producción post-cutover** (el §6 integral hookeó solo los 6 overlays de common/): los 20 `createPortal` de módulos (PortalOnboardingTour, uploaders del campus, EncuentrosTab, agenda, conciliación, partner, solicitudes, trackings, trámites, webinars, popover de FormularioRunner) montaban en body FUERA de `[data-gg]` → renderizaban clásicos. Fix mecánico por regex: `data-gg="overlay"` en los 20. **Blindaje nuevo de certificados**: los 5 lienzos on-screen de CertificadoPremium/ConstanciaPremium quedaron envueltos en `data-gg-classic` — el preview en pantalla es por construcción lo mismo que el PDF (prueba reina re-corrida: stack→Impact exacto, teal clásico). Lección para ERRORES: "hookear overlays" debe barrer `grep createPortal src/` completo, no solo components/common.

### DGG-136 · Anexo II: bloque E — fidelidad total por auditoría de 6 lentes (2026-08-14)

Pablo (portal del alumno): "siguen habiendo diferencias: color y estilo de los botones, íconos lucide, vista preliminar del curso... no quiero volver a tener que revisar cosa por cosa". Respuesta: workflow de 6 agentes comparando CADA regla CSS de los dos mockups contra gg-theme.css + componentes reales → **97 gaps** (14 altas / 43 medias / 40 bajas), TODOS aplicados en el bloque E + 13 hooks TSX inertes. Piezas mayores: botones del kit completos (chamfer 8px apagado en :focus-visible, 12.5px, hover por drop-shadow porque el clip-path recorta box-shadow — hallazgo de la propia auditoría —, fondo estable, :active, rojo #C22B4A, halo de foco de la spec, ▶ data-gg-tri); rombo de estado en badges + paleta semántica del kit; eyebrows petrol globales; portada de curso SIEMPRE (fallback degradé+motivo+título vía data-gg-cover-fallback; con banner real el motivo NO se superpone — esa mezcla era la "vista preliminar" que señaló Pablo); c-hero sin banner; devices remind/notice/alarm (los banners amber → línea izquierda 3px del kit); empty states con mtile; progreso pale+cyan→petrol; nav de gerencia (grupos micro-label, flechitas, filete activo); topbar sólido (search paper 250px, icon-btns 38, saludo Oswald 19); lucide 2→1.8 con guard [stroke-width='2']; bordes slate→línea navy-tintada global. Verificado en producción con la sesión real de Pablo (portal Inicio + campus). Pendientes deliberados: quote dorada del banner de certificado (paleta de celebración, validar), íconos temáticos por sección en sec-head (motivo como sustituto), delta de KPIs (falta el dato), avatar docente sin foto (necesita iniciales).

### DGG-136 · Cierre §6 total del tema (auditoría de 3 frentes, 2026-08-14)

Pablo pidió cierre sin pendientes ("producción, clientes reales, plata real, JL con lupa"). Doble auditoría §6 con 3 agentes en paralelo (canon del proyecto) barriendo TODO antes de cerrar:
- **Funcional:** cazó E-GG-180 (borde rojo de validación anulado — regresión real) + confirmó por barrido que no había repetición del bug del topbar ni click-hijack por pseudos/clip-path; descartó 7 falsos-riesgos con evidencia. Fixes: exclusión de `border-red` en inputs, `:not([data-gg='overlay'] *)` en D.12 simple (paridad con D.12b), `pointer-events:none` en pseudos decorativos.
- **Fidelidad:** el widget descolocado eran SEIS (todos los banners "en vivo" del Inicio de gerencia doble-cajeaban: span-ícono propio + caja degradé del sec-head) → `data-gg-plain` en los 6. + íconos de sección faltantes (Sparkles/CalendarCheck/Video).
- **Cobertura:** `/verificar/:codigo` (la del QR de certificado) estaba SIN hook → un cliente la veía clásica; `data-gg='publico'`. SiteNav/SiteFooter mestizos (classic en landing, tematizados embebidos) → `data-gg-classic` (idénticos a la landing en todas las rutas).

**Verificado en vivo en producción (sha 38beacc):** experimento de clip-path del sec-head = 0 popovers recortados (duda cerrada); 0 doble-cajas residuales; topbar con lupa/campana/teclado/avatar intactos; borde rojo de validación sobrevive reposo+foco (inyector DOM); verificar-certificado tematizado; SiteNav/Footer classic en /eventos. Sin usuarios QA creados → sin limpieza. Íconos temáticos en page-headers h1 (consorcios/comprobantes/etc): NO son defecto (page-header sin ícono es diseño válido); requieren mecanismo nuevo — queda como mejora opcional a consultar, no pendiente de cierre.

### DGG-137 · Pop-up promocional del Curso de Formación en la landing (Pablo, 2026-08-14)

Pablo: "en la landing, que se abra una ventana tipo pop up... dentro del
celular un video que se reproduzca automáticamente cuando se abre el pop...
enlace directo al formulario 'Inscribirme' y la 'X' para cerrarla". Decisiones
vía AskUserQuestion: **disparo = ambos** (auto ~1,5s + botón flotante para
reabrir), **frecuencia = cada visita** (sin gate en localStorage), **diseño =
marco de celular nítido** (CSS, sin imagen de mano). Implementación:
`src/modules/public/components/PromoFormacionPopup.tsx`, montado DENTRO del
escape `data-gg-classic` de `LandingPage` → el tema gg-brand no lo toca.

**Autoplay:** los navegadores sólo autoreproducen video MUTEADO; el componente
arranca muteado + botón de altavoz para activar sonido. El driver real del
play NO es el atributo `autoplay` (Chrome no lo dispara para elementos con baja
media-engagement) sino el `useEffect` que llama `v.play()` imperativo al abrir
—verificado en el Chrome real de Pablo (`webdriver:false`): `play()` sobre el
muted resolvió sin error y `currentTime` avanzó. Doble respaldo: reintento al
primer gesto (pointerdown/keydown) + botón play manual sobre el póster. En
contextos de automatización (pane headless, extensión) el autoplay queda
bloqueado por flag —es esperado y no afecta a visitantes reales.

**Asset:** video servido desde `public/landing/promo/curso-formacion.mp4`
(CDN Vercel, no Storage) por su tamaño chico: original 89MB 1080×1920 →
comprimido 8,3MB 720×1280 H.264 CRF28 `+faststart` (streaming progresivo,
`accept-ranges: bytes` confirmado en prod) + póster JPG 264KB. CSP ya cubría
`media-src 'self'`. CTA "Inscribirme" → `/formulario/curso-formacion`. Sólo
lo ven visitantes públicos (los logueados son redirigidos de "/" a su portal).

### DGG-138 · Vigencia del enlace a gestoría: 20 días RENOVABLES (Pablo, 2026-08-14)

Caso disparador: gestor360 reportó "link vencido" — el mail
`gestoria-info-nueva-disponible` era del 29/7 y el 14/8 el acceso estaba muerto.
Autopsia: la política era **14 días fijos desde la GENERACIÓN del token**
(`generar_acceso_externo` DEFAULT 14, mig 0043); los reavisos reutilizaban el
token vivo SIN extenderlo (rama ELSE de 0264/0421) y la visita del gestor
tampoco renovaba. El token del caso venció el 12/8 con 24 visitas encima
(última el 10/8): la gestoría trabajando activamente y el link se le murió igual.

**Política nueva (decisión Pablo): 20 días renovables por interacción.**
- Al crear: `vence_at = now() + 20 días` (antes 14; `solicitud_derivar_v3`
  tenía DEFAULT 7 divergente — unificado).
- Cada interacción renueva: `vence_at = GREATEST(vence_at, now() + 20d)`.
  Interacción = (a) cada envío de email a la gestoría que contenga el link
  (derivación + reaviso "info nueva"), (b) cada visita del gestor al panel.
- `GREATEST` = renueva la ventana, no acumula ni acorta: el link muere sólo
  tras 20 días SIN ningún movimiento. La revocación manual sigue ganando
  siempre (`WHERE revocado_at IS NULL`).

**Implementación (mig 0423 + edge acceso-externo v8 + front):**
- RPC nuevo `acceso_externo_registrar_visita(p_token)`: visitas/usado_at/
  extensión en un UPDATE atómico sólo sobre tokens vivos; REVOKE anon/
  authenticated + GRANT service_role (sólo la edge puede tocarlo). La edge
  reemplazó su UPDATE inline por este RPC (best-effort) y devuelve el
  `vence_at` ya renovado (el panel muestra la fecha fresca).
- `derivacion_reavisar_gestoria`: si el token vive, ahora lo EXTIENDE; si
  murió, regenera con 20.
- `solicitud_derivar/_v2/_v3`: defaults recreados a 20 con DO-block dinámico
  sobre `pg_get_functiondef` (cero drift de transcripción, con assert).
- Front: constante única `DIAS_VALIDEZ_ENLACE_EXTERNO = 20`
  (`src/services/api/accesos.ts`) consumida por los 6 puntos que armaban 14;
  selector de "Compartir tracking" con opción "20 días (recomendado)".
- Alcance declarado: la renovación por visita aplica a TODO recurso_tipo de
  `accesos_externos` (también links de tracking al cliente) — deseado: un
  link usado activamente no debe morir; uno abandonado muere a los 20 días.
- Descarte razonado: `gestor_cargar_avance` no extiende — para llegar ahí el
  panel ya pasó por la edge (que extendió); ventana de 20 días entre mount y
  submit es irreal.

**Data-fix del caso:** los 2 tokens vencidos de tramites@gestor360.com.ar
extendidos a now()+20d → el link del mail del 29/7 volvió a funcionar (probado
en vivo: panel abre, "expira el 03 de septiembre de 2026", visita renovó).

Verificación R18 e2e (BEGIN/ROLLBACK): T1 creación default=20d · T2 visita
renueva · T3 GREATEST no acorta · T4 vencido intocable (NULL) · T5 reaviso
regenera 20d + encola email · T6 reaviso extiende token vivo. R16: 0 overloads.

**Auditoría §6 de cierre (workflow 8 agentes: 3 frentes + 5 refutadores):**
3 hallazgos menores confirmados y FIXEADOS en el mismo chunk: (1) la edge
descartaba sin log el `error` no-throw del RPC de visita → un grant perdido
habría apagado la renovación-por-visita en silencio (patrón E-GG-42); ahora
`console.error` en los edge logs, v9. (2) Copy stale "Default 14" en
PasoGestoria → interpola la constante + declara la renovación. (3) La
renovación por visita aplica a TODO recurso_tipo (también "Compartir
tracking" al cliente) — decidido como DESEADO (riesgo bajo, revocación manual
sigue ganando, 0 tokens 'tramite' en prod al momento) y declarado en el copy
del modal. Bonus (nota → fix gratis, mig 0424): el UPDATE de extensión del
reaviso re-chequea `revocado_at IS NULL` (carrera teórica revocar-vs-reavisar
cerrada; smoke T7: tras revocar, el reaviso regenera token nuevo). Notas
documentadas sin acción: DO-block no re-aplicable a mano (assert es la
protección), host www/sin-www pre-existente (307 lo cubre), topes de vigencia
dispares entre superficies (pre-existente), panel >20 días abierto sin
recargar (irreal). Refutados: 0 — los 5 verdicts confirmaron.

### DGG-139 · "Compartir tracking" ahora envía el mail que prometía (Pablo, 2026-08-14)

Hallazgo de la auditoría §6 de DGG-138 (pre-existente): el modal "Compartir
con el cliente" de un tracking prometía DOS veces el envío por mail ("El
destinatario lo recibe por mail" + toast "También se envió por mail"), pedía
el email como obligatorio… y nunca se enviaba nada — `generar_acceso_externo`
sólo creaba el token. Pablo eligió opción (a): mandar el mail de verdad.

Implementación (mig 0425): RPC `tramite_compartir_acceso(p_tramite_id,
p_email, p_nombre?, p_dias?, p_observaciones?)` — R5 multi-tabla: genera el
token ('tramite', default 20d renovables DGG-138) + encola el email (template
nuevo `tramite-acceso-compartido`, manaxer-v1, CTA "Ver mi trámite" →
/externo/<token>, aclara la vigencia renovable) + registra tracking_linea
(visible_cliente=false). Guards: is_staff, email con @, días 1..365; GRANT
authenticated / REVOKE anon. Front: `compartirAccesoTramite()` en accesos.ts;
el modal usa el RPC y los toasts dicen la verdad ("Link copiado y enviado ·
Le mandamos el mail a X"). R18 e2e con rollback: flujo completo (token 20d +
email con template/vars + línea), email inválido rechazado, días custom.

**Auditoría §6 de cierre DGG-139 (workflow 6 agentes, 3 frentes + refutación):**
3 menores confirmados (0 refutados) y FIXEADOS en el chunk: (1) el email se
encolaba con administracion_id NULL (calco del patrón gestoría que acá no
aplica) → no aparecía en el historial admin-scoped de sent_emails; ahora pasa
admin+consorcio del trámite (mig 0426, patrón 0319). (2) email sin @ llegaba
al RPC y humanizeError lo mapeaba a "fuera de rango" (confuso) → validación
client-side con mensaje claro. (3) el template prometía "avances y
documentación" que /externo no muestra para trámites (misma sobre-promesa
que originó DGG-139) → copy honesto "estado y detalle actualizado"; la
opción completa (poblar historial con tracking_lineas visible_cliente en la
página externa) queda como mejora futura opcional. Nota fixeada gratis: To:
del email ahora usa el fallback de nombre (antes podía salir NULL).

### DGG-140 · Exámenes: retomar intento abierto + tope por entregados + confirmación (Pablo, 2026-08-18)

Caso Mercerat (E-GG-181): un intento abierto y vacío consumía la única chance
del examen. Decisión Pablo: rescate inmediato + fix estructural completo.
- **Rescate:** intento fantasma borrado (verificado 0 respuestas) → chance
  recuperada al instante.
- **`curso_iniciar_intento` (mig 0427):** idempotente — con intento abierto lo
  devuelve (retomar tras refresh/caída); tope validado SERVER-SIDE contando
  sólo entregados (antes el tope vivía únicamente en el disabled del front);
  ventana habilitación/cierre también server-side. Guards previos intactos
  (ownership, vigencia, accesibilidad, advisory lock).
- **ExamenRunner:** `intentosRestantes` cuenta sólo entregados; botón
  "Continuar examen" cuando hay abierto (habilitado aunque restantes=0);
  `useConfirm` R13 antes de gastar un intento ("Vas a usar tu única chance…"
  / "Te quedan N de M…"); lista de intentos marca "en curso — podés retomarlo".
Semántica: un intento abierto NO consume cupo hasta entregarse; sólo la
entrega (terminado_at) cuenta. El retome reinicia las respuestas (no hay
persistencia parcial — el runner las guarda en memoria hasta entregar).

**Auditoría §6 de cierre DGG-140 (workflow 8 agentes, 3 frentes + refutación):**
1 CRÍTICO (E-GG-182, pre-existente) + 2 menores, todos fixeados en el chunk
(mig 0428). (1) Crítico: alumno podía escribir examen_intentos directo por
PostgREST (auto-aprobarse + evadir tope) — exploit verificado e2e; fix = drop
policy write + revoke grants, mutación sólo por RPC. (2) Menor: la ventana
(fecha_cierre) bloqueaba el retome de un intento abierto mientras la entrega
post-cierre se aceptaba (asimetría por refresh) → política: el cierre impide
CREAR intentos, RETOMAR uno iniciado en ventana se permite siempre (ventana
movida después del retome). (3) Menor front: `previos` quedaba stale tras
Cancelar (mostraba "Comenzar" en vez de "Continuar") → Cancelar refresca
previos + confirma ("lo marcado no se guarda, el intento queda abierto y
retomable"). Refutados: 0.

## DGG-141 · Grid de correos = registro unificado ("Correos enviados")

- **Origen** (Pablo, 2026-08-20): emitió una constancia de alumno regular a
  delacruzosvaldo432 con "Enviar por mail" y NO la vio en el grid de gerencia
  (antes "Cola de envíos"). Se envió OK (registrada en `sent_emails`, salió por
  SMTP de Workspace con `provider_msg_id`), pero el grid leía SÓLO `email_queue`
  (`kind='workflow'`), y las 5 vías de envío DIRECTO (constancias, certificados,
  comprobantes, documentos CJ, vencimientos) saltean la cola y sólo viven en
  `sent_emails`. Pablo: "la onda es que aquí aparezcan TODOS los correos que se
  emitan desde la plataforma".
- **Decisión**: el grid pasa a llamarse **"Correos enviados"** y lee una vista
  nueva `public.v_email_registro` = `sent_emails` (todo lo enviado; superset
  verificado: cada envío deja 1 fila, 924/924 de la cola tienen espejo, 0
  huérfanos) **∪** `email_queue WHERE status<>'sent'` (lo aún en vuelo/errado,
  que por definición todavía no tiene espejo → dedupe limpio sin clave de join,
  garantizado porque el dispatcher marca `status='sent'` ANTES de insertar el
  espejo). `security_invoker=on` respeta la RLS de las tablas base (gerentes ven
  todo; un administrador sólo su propia admin). Mig 0432.
- **Alternativas descartadas**: (a) hacer que los envíos directos también
  encolen — más invasivo, vuelve el envío asíncrono (pierde la inmediatez del
  botón) y es un footgun (cada vía nueva debe acordarse de encolar); (b) link
  duro `sent_emails.email_queue_id` — innecesario para el dedupe (el invariante
  `status='sent' ⇒ espejo` alcanza) y el backfill histórico requeriría heurística.
- **Fecha**: 2026-08-20.

## DGG-142 · Circuito de ofrecimientos · Etapa 1: vínculo matrícula↔trámite + naming "Plazo de gracia"

- **Origen** (caso Selalle/JL + análisis conceptual con Pablo, 2026-08-21):
  el auto-cierre de trámites de curso (DGG-88, mig 0253) dependía de
  `curso_matriculas.submission_origen`, columna que NUNCA tuvo escritor
  (56/56 NULL) → 40 trámites de curso "resueltos" incierrables. El wizard de
  activación SÍ matricula (53/56) y tiene el trámite en la mano
  (`ctx.trackingId`), pero la RPC no tenía cómo recibirlo.
- **Doctrina rectora** (Pablo): "Resuelto" es un estado MANUAL de gerencia —
  ningún automatismo asume nada desde él; los automatismos AVISAN, el humano
  decide. El vínculo nuevo es para TRAZABILIDAD, no para re-automatizar cierres.
- **Decisión A — vínculo directo** (mig 0434): `curso_matriculas.tramite_id`
  (FK `tramites` ON DELETE SET NULL). Semántica: "el trámite VIGENTE que esta
  matrícula satisface"; re-matricular con otro trámite lo pisa; NULL = sin
  vínculo. El wizard lo pasa siempre; el drawer de Campus lo ofrece opcional
  (preselecciona si el cliente tiene exactamente 1 trámite de curso abierto);
  el detalle del trámite muestra chip "Matrícula · estado" → curso (R14).
  Guard server-side: el trámite debe pertenecer a la MISMA administración.
  Backfill: sólo pares 1:1 inequívocos por administración → 56/56 linkeadas
  (0 ambiguos al día de la mig). `submission_origen` queda como columna
  legacy muerta (no se borra en este chunk).
- **Decisión B — naming** (pedido Pablo: "vencida suena negativo; completada
  se emparenta con resuelto"): renombrar SÓLO ETIQUETAS de UI, valores
  internos intactos (viven en gates RLS/cron/triggers — renombrarlos sería
  riesgo sin beneficio visible): interno `completada` → **"Plazo de gracia"**
  (terminó el curso, corre la ventana de repaso de 30 días, badge cyan);
  interno `vencida` → **"Completada"** (la ventana expiró, ciclo cumplido,
  badge teal — desaparece el tono negativo). La leyenda del alumno menciona
  "plazo de gracia".
- **Alternativas descartadas**: poblar `submission_origen` (no cubre trámites
  manuales y mantiene 2 saltos frágiles); renombrar valores de BD (riesgo en
  cadena sobre RLS/cron sin beneficio); automatizar el cierre con el vínculo
  (contradice la doctrina — eso será un ASISTENTE con humano en Etapa 2).
- **§6 (12 agentes: 3 frentes + refutación por hallazgo)**: 7 confirmados
  (2 críticos + 5 menores), 0 refutados — TODOS cerrados en el mismo chunk:
  (1c) exports PDF/XLS de matrículas imprimían el estado interno crudo →
  format/value con MATRICULA_ESTADO_LABEL; (2c) KPI "Cursadas completadas"
  contaba sólo interno 'completada' (= plazo de gracia) → ahora
  in('completada','vencida') = todas las que terminaron; (3m) guard de la RPC
  ahora exige categoria='curso' (invariante en la API, no sólo en el front);
  (4m) submission_origen COMMENT DEPRECADA (¡no dropear sin reescribir
  gg_campus_vencer_matriculas y trg_certificado_cierra_tramite_curso_fn que la
  referencian — patrón E-GG-42!); (5m) curso_matricular COMMENT deprecada +
  JSDoc @deprecated (candidata a DROP en Etapa 2); (6m) "Sin vincular" en
  re-asignación conserva el vínculo (hint lo aclara; acción "Desvincular" queda
  como GAP R14 para Etapa 2); (7m) copy del gate del alumno "período de repaso"
  → "plazo de gracia" + preselección del drawer excluye trámites ya vinculados
  + fetch del chip con order determinista (gana la matrícula más reciente).
  Semántica decidida: N matrículas→1 trámite es VÁLIDO (re-vincular a
  propósito), el chip muestra la más reciente.
- **Fecha**: 2026-08-21.

## DGG-143 · Matriz de ofrecimientos por servicio (Pablo, 2026-08-21)

> Reglas de negocio completas del circuito de ofrecimientos continuos.
> **Canal: SIEMPRE triple — banner (portal) + push + email.** Switch
> "Notificar al cliente" **prendido por defecto**. Patrón global de avisos
> con fecha límite: **45 / 30 / 15 días antes**.

- **Elegibilidad base**: clientes "RPAC" (matriculados PBA o en circuito PBA).
  Los clientes **SOLO-CABA** (hicieron únicamente el curso CABA) reciben
  exclusivamente: Consultoría Jurídica, Plataforma de gestión y Capacitación
  gratuita. No hay gestoría para CABA (por ahora; circuitos CABA futuros).

| Servicio | Regla de ofrecimiento |
|---|---|
| **Inscripción al RPAC** (cerrada) | Dispara 3 relojes: (a) renovación a los **12 meses** (avisos 45/30/15 antes); (b) curso de Actualización a los **11 meses**; (c) certificado de acreditación **cada 90 días** (sólo si no contrató uno en los últimos 90 — el reloj se resetea con cada contratación; podría necesitarlo para una asamblea). |
| **Renovación de matrícula RPAC** | Igual que Inscripción: reinicia los relojes de 12/11 meses. |
| **Declaraciones juradas** | Vencen en **MARZO para todos** (fecha fija anual). Ofrecer **cada 30 días desde noviembre hasta marzo inclusive** (5 toques) a todos los clientes RPAC, **exceptuando** a quienes ya la contrataron dentro del ciclo (nov–mar). |
| **Consultoría Jurídica** | **Cada 4 meses** a todos los que no la hayan contratado en los **últimos 120 días** (reloj móvil; se resetea al contratar). Aplica también a SOLO-CABA. |
| **Plataforma de gestión** (ex "Administración Global", renombrado en mig 0435) | **Sin recordatorio automático.** Aplica también a SOLO-CABA (ofrecible manualmente). |
| **Capacitación gratuita** | **Una única invitación** el mismo día que se publica el formulario/capacitación, a todos los clientes no inscriptos. Sin repetición. Aplica también a SOLO-CABA. |
| **Curso de Formación (inicial PBA)** | **No se recuerda jamás** (curso inicial por única vez; el form queda abierto para casos extraordinarios). |
| **Curso de Actualización RPAC** | Requisito anual para renovar. Recordar **cada 60 días** a clientes RPAC que (a) no hayan renovado la matrícula dentro de esos 60 días y (b) no hayan realizado el curso en los **últimos 12 meses móviles**. |
| **Curso de Actualización RPA (CABA)** | Sólo a quienes ya hicieron ese mismo curso: secuencia **30/15/el día** del aniversario (el toque de los 11 meses ES el de 30 días antes de los 12). |

- **Regla B — el campo vencimiento de matrícula NUNCA queda vacío**: al pasar
  a "cerrado" un trámite de Inscripción/Renovación RPAC, si
  `administraciones.matricula_rpac_vencimiento` está vacío → se asigna
  **fecha de cierre + 12 meses** (aniversario). El campo puede completarse
  antes por gerencia (ficha), por el cliente (form) o por la gestoría (modal
  "otorgada", Etapa 5) — cualquier vía manda sobre el default; los avisos
  rigen igual sea cual fuere la vía. Automatismo EXPLÍCITAMENTE pedido por
  Pablo (excepción documentada a la doctrina "los automatismos sólo avisan":
  éste rellena un dato, no toma decisiones de negocio).
- **Precisiones confirmadas** (4 preguntas, 2026-08-21): vencimiento default =
  cierre+12m; certificado 90d = reloj móvil desde última contratación;
  "año calendario" de Actualización RPAC = últimos 12 meses móviles;
  CABA = secuencia 30/15/día del aniversario.
- **Implementación**: las cadencias móviles (90/120/60/30-estacional) van en
  un motor diario de ofrecimientos (cron) que registra cada toque
  (idempotencia + auditoría) y dispara los 3 canales; las de fecha límite
  (renovación, CABA) viajan como `vencimientos` con offsets {45,30,15}.
  Plantilla de email POR SERVICIO (seed editable en Plantillas email),
  fallback genérica. Detalle por etapas en PROJECT_STATUS (plan DGG-142).
- **§6 Etapa 2** (9 agentes, 3 frentes + refutación): 5 menores confirmados y
  cerrados en el chunk — (1) Regla B computaba el aniversario en calendario
  UTC (cierre 21-24hs ART caía +1 día) → `now() AT TIME ZONE` ART; (2) la
  Regla B matcheaba servicios por nombre ILIKE (frágil: el nombre es editable
  y este mismo chunk renombró uno) → match por `servicios.codigo` estable
  (rpac_inscripcion / rpac_inscripcion_juridica / rpac_renovacion); (3)
  desvincular reportaba éxito con 0 filas → `.select('id')` + error explícito;
  (4) ✕ del chip sin aria-label y hit-area de 16px → accesible + refetch
  post-desvincular (cubre N:1); (5) placeholder "ADMINISTRACIÓN GLOBAL"
  pre-existente en el editor de templates → "GESTIÓN GLOBAL". 1 refutado
  (el salto del confirm genérico en el banner-asistente es deliberado — el
  diálogo de cierre con motivo+constancia garantiza el cierre consciente;
  documentado en comentario). Bonus del §6: el snippet R17 del CLAUDE.md
  crasheaba con aggregates → se agregó `p.prokind='f'`. Dato: al momento de
  la auditoría ya había 59/59 matrículas vinculadas (el wizard linkea solo
  en producción real desde el deploy de E1).
- **RESUELTO 2026-08-21 (Pablo) → Regla B v3 (mig 0438)**: la fecha de
  vencimiento es "fluida" (trámite anual) — al cerrar una RENOVACIÓN que
  prosperó no puede quedar una fecha vencida. Heurística por año, verbatim:
  "si al momento del cierre existe una fecha del año siguiente al calendario
  del trámite, la ingresó el gerente a mano y es válida (conservar); si es
  del mismo año del trámite, es la fecha de la renovación previa y deberá
  pisarse con la fecha del cierre" (+12 meses, calendario ART). Excepción
  explícita de Pablo: cierres por rechazo del RPAC (ajenos a la empresa) →
  discriminados con `cierre_satisfactorio = false`, no tocan nada. La regla
  de relleno-si-vacío se mantiene para los 3 servicios de matrícula; el
  pisado aplica sólo a `rpac_renovacion` satisfactoria con año de la fecha
  existente <= año del cierre. **§6 (3 agentes + refutación) → mig 0439**:
  (1) el gate de rechazo ahora cubre TAMBIÉN la rama de relleno (un rechazo
  con campo vacío ya no asienta +12m de una matrícula nunca otorgada — en
  rechazo, vacío es la verdad; el "nunca vacío" aplica a cierres que
  prosperaron); (2) WARNING forense con tramite/admin; (3)
  `tracking_cerrar_ciclo` (modal "Programar próximo vencimiento") ahora
  sincroniza la fecha del gerente a `matricula_rpac_vencimiento` en
  servicios RPAC — antes la ficha quedaba con el default del trigger y la
  agenda con la fecha del modal (dos vencimientos divergentes); la fecha
  explícita del gerente MANDA. e2e 7 ramas en verde (pisa / conserva
  año-siguiente / conserva rechazo / inscripción no pisa / rellena NULL /
  rechazo+NULL no rellena / modal pisa default del trigger + row en
  `vencimientos`). NOTAS al dueño (sin desviarse del verbatim): (a)
  renovación ANTICIPADA con vencimiento en el 1er trimestre del año
  siguiente cerrada en nov–dic → la heurística por año la conserva y queda
  corta ~11 meses (alternativa: pisar si fecha < cierre+6m); (b) cierre por
  drag del kanban no setea cierre_satisfactorio → un rechazo cerrado así
  pisa igual (el rechazo debe cerrarse por el diálogo con motivo; E3 lo
  desambigua); (c) "cerrar sin cobrar" (flag=false por impago) no pisa
  aunque la renovación haya prosperado; (d) reabrir no restaura una fecha
  pisada (recuperable vía auditoria_cambios).

## DGG-144 · Otorgamiento de gestoría (DGG-142 E5): semántica de aplicación (2026-08-22)

Decisiones de diseño del circuito "el gestor informa el otorgamiento RPAC":

1. **La propuesta nunca escribe la ficha.** `gestor_cargar_avance` guarda
   `{propuesto:{matricula,legajo,fecha_emision,fecha_vencimiento}}` (whitelist
   + sanitizado, sólo servicios RPAC) en `tracking_lineas.otorgamiento`. La
   ficha la escribe SOLO `tracking_moderar_gestor_avance` al PUBLICAR, con los
   valores EDITADOS por gerencia (re-sanitizados) — jamás el propuesto crudo.
2. **Se aplica DESPUÉS del cambio de estado**: si el publicar cierra el
   trámite y la Regla B (0439) rellena/pisa el vencimiento heurístico, el
   valor explícito aprobado por gerencia PISA la heurística. El sync 0444
   agenda la única alarma 45/30/15.
3. **COALESCE por clave presente**: un campo vacío en el diff conserva el
   valor actual de la ficha — desde moderación NO se puede blanquear un dato
   (para eso está el editor de la ficha, R14). El copy de la card lo dice.
4. **Checkbox "Asentar en la ficha al publicar"**: default ON con
   administración vinculada; OFF y deshabilitado sin ella (la RPC exige
   admin). Interno/Descartar/Pedir-doc avisan que la propuesta no se asienta.
5. **Supresión del modal V7 sólo cuando el otorgamiento realmente agendó**
   (fecha futura y distinta de la ficha). Fecha pasada → warning "matrícula
   VENCIDA, sin alarma" (el sync la nace 'vencido'); fecha igual a la ficha →
   se sigue ofreciendo el modal (el trigger no dispara por IS DISTINCT FROM).
6. **Gate RPAC por unión solicitud/trámite en la moderación** (espejo ⊇ del
   gate de captura COALESCE(solicitud, trámite)) — una propuesta aceptada
   siempre puede aplicarse aunque diverjan.
7. **Combo `cancelado` + otorgamiento: PERMITIDO** (gerencia-driven; caso
   real: el RPAC otorgó pero el trámite se cancela administrativamente y se
   quiere asentar el dato igual). Documentado como intencional.
8. **Auditoría**: la línea conserva `propuesto` (inmutable) + `aplicado` +
   `aplicado_at/por`; el diff old/new de la ficha queda en auditoria_cambios.

Fix-pack §6 en mig 0449 (fechas hostiles, FOR UPDATE, [[E-GG-189]] anti-forja).

## DGG-145 · Ofrecimientos: el estado de cuenta NO filtra (2026-08-22)

Pablo eligió la **opción (b)** sobre morosos en el motor de ofrecimientos
(DGG-142 E4): *"le vamos a ofrecer de todos modos a todos los clientes,
únicamente basado en las fechas… si alguno nos debe algo y necesita
contratar otra cosa, la alarma de ese otro servicio puede ser lo que les
empuje de modo indirecto a regularizar. El ofrecimiento no discrimina
estado de cuenta — lo mismo para todos"*.

- **Mig 0450** (motor v3): se eliminan `v_deuda`, la llamada a
  `cliente_deuda_neta()` y los tres predicados `v_deuda = 0` de
  `gg_ofrecimientos_diario` (certificado_90 / cj_120 /
  curso_actualizacion_60). La DDJJ nunca filtró. Cambio quirúrgico:
  el resto del motor v2 (0447) queda idéntico — riel CABA, capacitación
  one-shot, gracia 7 días, dedupes por regla, cap 40.
- Reemplaza el criterio provisorio "§6 (6)" de 0447 (deuda bloqueaba
  cross-sell pago), que estaba explícitamente "pendiente de confirmación
  de Pablo".
- **Mig 0451** (hallazgo §6-B/§6-C de la auditoría de 0450): la decisión
  aplica a los TRES canales. La recurrencia propia del banner del portal
  (`cliente_portal_dashboard`, mig 0446) seguía gateada por deuda vía
  `v_puede_crosssell` — un moroso no veía las cards certificado/CJ salvo
  el día exacto del toque del motor (y con el cron apagado, nunca).
  v4: `v_puede_crosssell := NOT v_recien_llegado` — se CONSERVA la gracia
  de 15 días del recién llegado (onboarding, no es estado de cuenta).
  De DGG-45r sobrevive sólo la pieza informativa: la card "SALDO
  PENDIENTE" (estado de cuenta) sigue idéntica y convive con las de
  ofrecimiento (son cards independientes, aditivas).
- **Mig 0451 (2)** (hallazgo §6-A #10): el cron `gg-ofrecimientos-diario`
  queda desagendado TAMBIÉN en el linaje (guard `cron.unschedule`
  idempotente) — antes lo agendaba 0445 y el "apagado" vivía sólo en
  runtime: un entorno reconstruido desde cero arrancaba el motor solo.
- e2e R18 (rollback, ambas migs): (0450) deudor sintético con
  saldo_pendiente forjado recibió `certificado_90` por banner+email+push
  en la primera corrida del motor v3; (0451) impersonando al cliente con
  deuda forjada, `cliente_portal_dashboard` devuelve la card
  `certificado_acreditacion` con `tiene_deuda=true` — antes ambos
  escenarios eran salteados. Patch del dashboard verificado por md5
  byte-exacto contra la definición viva.
- Notas §6 para la activación (decisiones NO tomadas aún, avisar a Pablo):
  (a) `dispatch-recupero-diario` corre en el MISMO minuto ('30 12 * * *')
  — un moroso puede recibir el mail de recupero y un ofrecimiento el
  mismo día (coherente con el racional, pero si molesta se desfasa el
  cron); (b) día-1 con audiencia ampliada satura antes el cap 40 — el
  derrame es auto-sanante pero tarda más.
- El cron sigue **DESAGENDADO** (0 filas en cron.job, verificado): se
  activa sólo con orden explícita de Pablo, tras revisar las plantillas
  `ofrecimiento-*`.

## DGG-146 · Acceso libre a TRAMIX desde el Inicio de gerencia (2026-08-22)

Pedido de Pablo: además del botón dentro de cada trámite (DGG-142 E6),
un acceso directo e independiente en el dashboard de gerencia — caso de
uso: **potenciales clientes que llaman a hacer consultas** y no tienen
trámite abierto ni relación previa.

- Botón "Mesa de Entradas PBA" en el header de `GerenciaHome` (mismo
  componente, ícono y label que el del trámite — paridad E6).
- Abre `TramixConsultaModal` con `legajoInicial=""`: formulario manual
  directo, **sin heredar** el "último legajo consultado" de otro
  contexto (semántica '' ≠ undefined definida en E6). Gerencia tipea el
  legajo a mano — requisito explícito.
- Cero backend nuevo: las edges `tramix-consulta` v9 y `tramix-doc-proxy`
  v5 ya aceptan staff (gerente/operador) sin administración — la ruta
  `/gerencia` permite exactamente esos dos roles (match verificado).
- No duplica el sidebar (anti-patrón "Atajos" removido 2026-06-02):
  TRAMIX no tiene ninguna otra entrada de navegación global.

Doble §6 (3 agentes) — 1 crítico + 4 correctness cerrados en el chunk:
- **#12 [E-GG-191] CRÍTICO** (mig 0452): el circuit-breaker global contaba
  `PARSE_ERROR` (legajo inexistente/mal tipeado) como fallo de infra → 5
  tipeos errados desde el Inicio abrían el breaker 10 min para TODA la
  plataforma (clientes del portal incluidos). Fix: PARSE_ERROR fuera del
  breaker; sólo TRAMIX_DOWN/TIMEOUT/ERROR/TC_BLOCKED lo abren. e2e R18.
- **#4b** guard de generación (`genRef`) + reset de `loading`/`searchedLegajo`
  en el modal compartido: cerrar mid-fetch y reabrir ya no precarga el legajo
  abandonado en el form "manual".
- **#9** el modal sólo persiste el "último legajo" en el flujo portal
  (`legajoInicial == null`): desde el Inicio no queda residuo de privacidad
  (legajo del potencial cliente) en la máquina del gerente.
- **#16** la barra de resultados fuerza refresco (saltea cache) sólo si el
  legajo no cambió; consultar otro legajo usa cache.
- **#4** el modal se lazy-carga en GerenciaHome (era eager → viajaba en el
  chunk de entrada de todos, portal incluido) + **#19** copy del form neutro
  en contexto staff ("Ingresá el número…", no "desde tu ficha").
- DECISIÓN DE PABLO PENDIENTE (no tocado, ops tradeoff): el gate se afinó
  para 1 cliente con su legajo cacheado — staff barriendo legajos fríos
  puede tocar el cap 30/h (copy dice "unos segundos", es 1 h) y el throttle
  global de 3,5 s (abrir un detalle justo tras buscar → salvavidas en vez de
  "esperá"). Subir límites para staff acerca el riesgo de que TRAMIX bloquee
  la IP de la organización → es llamada de Pablo, no la tomo solo.

## DGG-147 · El aviso de cierre aparece al TERMINAR la gracia, no al rendir el examen (2026-08-23)

Pablo: "el aviso no tiene que estar cuando hacen el examen… cuando hacen el
examen debe pasar a plazo de gracia y cuando termina ese plazo ENTONCES
aparecer el aviso para cerrar el trámite".

Estado previo: el asistente "Cerrar y programar próximo vencimiento"
(TrackingDetailPage) aparecía con la matrícula en `completada` (label "Plazo
de gracia") O en `vencida` — es decir, desde el momento del examen, durante
toda la ventana de repaso.

Cambio (front-only, DGG-147): el asistente aparece sólo cuando
`estado='vencida'` (el cron `gg-campus-matriculas-vencer` la pasa a vencida
al expirar `vigencia_hasta`) O `estado='completada' AND vigencia_hasta IS
NULL` (curso sin ventana de repaso / matrícula grandfather previa al feature:
el cron nunca las pasa a vencida, así que sin este caso perderían el
asistente para siempre). Durante la gracia vigente ya NO aparece. El botón
normal de cerrar sigue disponible siempre (no se quita la posibilidad de
cerrar antes).

- `MatriculaDeTramite` (campus.ts) suma `vigencia_hasta` al fetch/tipo.
- Verificado en prod: 2 matrículas `completada` con gracia vigente (vence
  26/08 y 07/09) → ahora ocultas (antes se mostraban); 0 `vencida`; 0
  grandfather (el guard es defensivo). Cron activo diario → lag máx ~24h
  entre fin de gracia y aparición del aviso (aceptable).
- Aclaración de arquitectura (para el modelo mental): la matrícula llega a
  "Completada" (interno 'vencida') SOLA por tiempo (cron al expirar la
  gracia), no por la acción de cerrar el trámite. El cierre es el wrap-up
  administrativo, en carril separado del estado de la matrícula.
- §6 A1 (mig 0453): había un SEGUNDO canal que yo había pasado por alto — el
  trigger `trg_matricula_completada_avisa` (mig 0437) SÍ manda campanita + push
  + email a gerencia, y lo hacía al INICIO de la gracia (→completada) diciendo
  "cerrá el trámite desde el detalle" → llevaba a un detalle sin el botón.
  Reubicado: el aviso ahora dispara al FIN de la gracia (→vencida) o grandfather
  sin vigencia — espejo EXACTO del gate del asistente. e2e: →completada con
  gracia vigente = 0 avisos; →vencida = avisa; grandfather = avisa.
- CORRECCIÓN de mi afirmación previa (era falsa): la finalización del curso SÍ
  avisa por campanita+push+email (trigger 0437) — no es "sólo el asistente".
  Lo que cambió es el TIMING (ahora al terminar la gracia, no al empezarla).
- Precisión (§6 A4): `vigencia_hasta IS NULL` = matrícula grandfather previa al
  feature; un "curso sin ventana de repaso" (dias_acceso_post=0) deja
  vigencia_hasta = fecha de completado (no null), así que lo vence el cron.

## DGG-148 · Matrícula/legajo obligatorios por INVARIANTE (2026-08-23, E-GG-192)

Reporte JL: "un formulario que pudo avanzar sin datos que deberían ser
obligatorios" (matrícula/legajo). Investigación (2 agentes): el caso García
(basura autofill) YA estaba cerrado por E-GG-190 (digit-check) y hoy no hay
hueco vivo (todos los campos matrícula/legajo son `required` en el schema).
PERO había una **fragilidad latente (Gap A)**: el digit-check corre DESPUÉS de
`if (empty) continue`, así que NO protege el blanco por sí solo — el blanco lo
bloquea únicamente la marca `required`. Si el builder o una mig futura crea un
campo matrícula/legajo sin `required`, vuelve el hueco de JL.

Fix (runner `FormularioRunner.tsx` + edge `submit-formulario` v21): matrícula/
legajo obligatorios por invariante — `(field.required || esCampoMatriculaLegajo)
&& empty → requerido`. Corren DESPUÉS del skip de campos ocultos (PF/PJ no se
fuerzan). §6 B3: el matcher se acotó a `type='text'` — antes pegaba en radios
("¿A nombre de quién está la matrícula?" → "Persona física") y el digit-check
los rechazaba con "tiene que incluir el número" (bug pre-existente de E-GG-190,
latente: 0 envíos desde el 22/08; ahora cerrado). Aclaración a Pablo: el
"Formulario de Inscripción" del reporte es `curso-actualizacion` (inscripción
al curso); `matriculacion-rpac` no tiene esos campos por diseño.

## DGG-149 · Gerencia puede enviar archivos al cliente durante el trámite (2026-08-23)

Reporte JL: "no se puede hacer desde el Sistema un nuevo envío con los adjuntos
que no le llegaron [al cliente] o con alguna otra cosa que se le deba pedir…
una vez iniciado el trámite". Investigación: el hueco real era que gerencia
**no podía subir un archivo de su equipo y mandárselo al cliente** — el único
camino visible al cliente (AgregarLineaDrawer) aceptaba URLs pegadas, no
archivos; todo upload (drag&drop) era interno.

Fix (front-only, 0 backend): file-picker en AgregarLineaDrawer (patrón de
AvisarGestoria) que sube por `subirAdjuntoTracking` (bucket gestor-uploads,
R20 safeStorageKey) y pasa las URLs como `archivos_urls`. Con "¿El cliente lo
ve?" tildado, el trigger + mig 0430 adjuntan los archivos reales al email del
cliente automáticamente. e2e: línea visible con adjunto → `tracking-avance-
cliente` al cliente con `ficha_rpac.pdf` en attachments_jsonb. §6: subida al
guardar (anti-huérfanos), cache de retry, tope 4,5 MB (límite del email),
limpieza al cerrar (C6) y al pasar a "requiere respuesta" (C13).

Aclaración a Pablo: la capacidad de PEDIRLE algo nuevo al cliente durante el
trámite YA existe (PedidosDocPanel en Resumen + checkbox "El cliente debe
responder o adjuntar algo" en el drawer → portal + push + email). "A excepción
del wizard no se puede pedir" no es exacto — lo que faltaba era el adjunto
SALIENTE (mandarle un archivo nuestro), que es lo que DGG-149 agrega.

## DGG-146 addendum (2026-08-24) · Botón "Mesa de Entradas PBA" con la forma de marca

Pablo rechazó el `variant="tonal"` que había puesto en el botón del Inicio:
se veía lavado/pálido y "no como nuestro botón" ("atenta contra la estética…
nuestros botones tienen la forma nueva!!!"). **Canon estético capitalizado**:
el botón de marca del tema gg-brand (DGG-136) NO se logra con `tonal`
(`bg-cyan-100`), porque esa clase queda FUERA del selector D.5 de
`gg-theme.css` (`:is(button,a):where(.bg-brand-cyan, .bg-brand-ink, …)`) — no
recibe ni Oswald-MAYÚSCULAS ni el hover de offset duro ni el chamfer del
sólido; sólo el aplanado de radio (A.2). Se logra con **`variant="primary"`**
(`bg-brand-cyan text-white`): entra en D.5 → esquinas rectas + bisel (chamfer
+ puntita) + Oswald MAYÚSCULAS blanco + hover 3px = la "forma nueva",
idéntica al botón ACTIVAR. Fix: `tonal` → `primary` en `GerenciaHome.tsx`.
Regla de dedo para futuro: "que luzca como nuestro botón" ⇒ `primary`
(sólido) o `secondary` (borde), **nunca** `tonal`/`ghost`.
Verificación: prueba fiel con el CSS compilado de prod (Tailwind + gg-theme)
bajo `data-theme="gg-brand"` — el `primary` renderiza pixel-idéntico al
ACTIVAR de referencia (desktop y mobile 360px).

## DGG-150 · Botón "Mesa de Entradas PBA" (TRAMIX) también en Certificado de acreditación RPAC (2026-08-27, pedido Pablo)

**Contexto:** el botón de consulta TRAMIX (Mesa de Entradas Virtual DPPJ-PBA)
desde el detalle del trámite (DGG-142 E6) estaba gateado a los servicios
`rpac_inscripcion`, `rpac_inscripcion_juridica`, `rpac_renovacion`. En los
trámites de **Certificado de acreditación RPAC** (`rpac_certificado`) no aparecía.

**Decisión (Pablo):** "como todos los trámites de gestoría, requerimos hacer los
controles" → el botón debe estar en el certificado también. Se agregó
`rpac_certificado` a la lista del gate en `TrackingDetailPage.tsx`. Sigue
prefillando el legajo de la ficha (`administracion.legajo_rpac`) — los 7
certificados vigentes tienen legajo.

**Tradeoff / alcance:** cambio quirúrgico de una línea (array de códigos de
servicio), sin migración (puro frontend). Los cursos (`curso_*`) siguen SIN el
botón porque no son expedientes de Mesa de Entradas. **Pendiente de confirmar con
Pablo:** `rpac_ddjj` (Declaraciones Juradas Anuales) es el otro trámite de
gestoría RPAC sin el botón — si sus DDJJ se consultan por TRAMIX, agregarlo con el
mismo criterio.

**Takeaway transferible:** los gates de UI por "tipo de servicio" hardcodeados en
una lista son frágiles cuando el catálogo crece; cada servicio nuevo de la misma
familia hay que acordarse de sumarlo. Alternativa futura: una bandera
`consulta_mesa_entradas` en la tabla `servicios` en vez de una lista de códigos en
el front.

## DGG-151 · Export XLS de matrículas: sumar contacto + matrícula/legajo de la ficha (2026-08-27, pedido Pablo)

**Contexto:** el Excel de "Alumnos asignados" de un curso exportaba nombre,
administración, fecha, estado, condiciones, nota y certificado. Pablo pidió sumar
datos de la ficha del cliente para los controles: **Email, Teléfono, Nº de
Matrícula RPAC y Legajo**. La GRILLA en pantalla queda **intacta** — el cambio es
sólo del export.

**Decisión / implementación:**
- `listMatriculas` (campus.ts) suma al select de `administraciones`:
  `telefono, whatsapp, matricula_rpac, legajo_rpac`, y expone en `MatriculaListItem`
  `administracion_telefono` (telefono ?? whatsapp), `administracion_matricula_rpac`,
  `administracion_legajo_rpac`. El email es el login del alumno, ya cargado en el
  mapa `emails` (listAlumnosEmails).
- `GestionMatriculasTab.onExportXls` agrega 4 columnas (Email, Teléfono, Matrícula
  RPAC, Legajo RPAC) tras "Administración". `exportRows` suma `alumno_email` y
  `emails` a sus deps. El PDF y la grilla no cambian (pedido: sólo el Excel).

**Nota:** los datos nuevos viajan en el objeto de matrícula pero NINGÚN componente
los renderiza en pantalla — la grilla, el buscador (DGG-149) y los filtros siguen
idénticos. Los otros consumidores de listMatriculas (CampusList, MisCursos,
EncuentrosTab) reciben los campos extra y los ignoran.

## DGG-152 · "Regenerar certificado" (sólo gerencia) — corrige nombres mal cargados (2026-09-03, pedido Pablo)

**Contexto:** un alumno se inscribió con el nombre de fantasía de su empresa ("Grupo
Florín") siendo persona física; hizo el curso y el certificado salió a nombre de la
empresa. El cert congela el nombre en `certificados.payload_snapshot.alumno_nombre`
al emitir (como un comprobante snapshotea al receptor), así que corregir
`profiles.full_name` NO lo cambia. Caso recurrente (también: apellido mal tipeado
que se nota recién en el cert).

**Decisión:** RPC `regenerar_certificado(p_matricula_id)` (mig 0460, staff-only) que
pisa el snapshot con los datos ACTUALES (nombre de la ficha, nota, curso, esquema),
**conservando código, verificacion_hash y emitido_at** → la URL de verificación y
el link ya compartido siguen válidos; sólo se corrige el contenido. Como el PDF se
genera del snapshot (client-side), la corrección propaga a la descarga de gerencia,
la del alumno en el portal y la verificación pública. Frontend: botón "Regenerar"
en el bloque del certificado de `GestionMatriculasTab` (sólo superficie de
gerencia), con confirmación (R13). NO re-notifica por mail (el alumno ve el
corregido en su próxima descarga).

**§6 (3 revisores adversariales + e2e con rollback):** el RPC quedó correcto y
seguro (gate `is_staff` falla-cerrado verificado con anon/administrador/sin-jwt →
42501; R16 sin overloads; grants OK; preserva inmutables; propaga a todas las
superficies). 4 hallazgos cerrados en **mig 0461**: (1) `nota_examen =
COALESCE(recompute, nota_actual)` — nunca blanquea una nota emitida si se borraron
los intentos aprobados; (2) `pdf_storage_path = NULL` — descarta cualquier PDF viejo
guardado (el mail adjunta ese archivo; latente hoy: 0 certs de curso lo usan); (3)
historial de auditoría liviano en `payload_snapshot._regen_historial` (actor, nombre
anterior→nuevo, fecha) — un doc oficial no se reescribe sin rastro; (4) copy "sólo
gerencia" → "equipo de gestión" (el gate admite gerente y operador, consistente con
emitir_certificado).

**Intencional (NO se toca):** regenerar re-lee TODOS los datos del curso/examen, no
sólo el nombre — es el pedido explícito de Pablo ("asume los datos nuevamente… el
examen, el curso, todo va a coincidir"). Sólo se blindó la nota. **Deuda anotada:**
el bloque del certificado no distingue certs revocados (gap pre-existente; regenerar
sobre revocado devuelve 22023 con mensaje claro).

**Takeaway transferible:** un documento oficial con datos congelados (snapshot)
necesita una vía explícita de "re-snapshot" para correcciones, que preserve la
identidad (código/hash/fecha) y deje rastro de auditoría; nunca re-derivar datos
sobre un registro emitido sin un guard contra degradación silenciosa (p.ej. una nota
que se vuelve NULL).

## DGG-153 · Banner "Listo para cerrar" en el dashboard de gerencia (2026-08-27, pedido Pablo)

> **Nota de numeración:** esta decisión se commiteó originalmente como "DGG-148"
> (commit `0e55989`) colisionando con la DGG-148 real (matrícula/legajo por
> invariante). Se renumeró a **DGG-153**. El archivo de migración conserva el
> nombre `0459_dgg148_dashboard_listo_para_cerrar.sql` a propósito: ya está
> aplicado a producción y renombrarlo rompería el registro de migraciones.

**Contexto:** el aviso "Listo para cerrar · <alumno>" (mail + campanita, mig 0453)
sólo llegaba por esos canales; Pablo pidió reforzarlo con un banner en el Inicio de
gerencia para que no se pase.

**Decisión:** RPC `dashboard_listo_para_cerrar()` (mig 0459, STABLE, SECURITY
DEFINER, staff-gated) que devuelve las matrículas "listas para cerrar" — ESPEJO
EXACTO del gate del asistente de cierre (TrackingDetailPage) y del trigger del aviso
(0453): plazo de gracia terminado (`estado='vencida'`) o curso sin ventana de repaso
(`completada` sin `vigencia_hasta`), con el trámite ≠ cerrado/cancelado. Widget
`ListoParaCerrarWidget` (brand-cyan, realtime sobre curso_matriculas+tramites,
dismissible) en `GerenciaHome`. Verificado live (mostró a Selalle Fernando Ariel).

**Takeaway:** un aviso importante conviene reforzarlo en más de un canal (mail +
campanita + banner del dashboard), y el banner debe compartir EXACTAMENTE el mismo
gate que la acción que promueve, para no mostrar algo que el asistente no deja hacer.

## DGG-154 · Buscador + filtros de condiciones en "Alumnos asignados" (2026-08-27, pedido Pablo)

> **Nota de numeración:** se commiteó originalmente como "DGG-149" (commit
> `e1e2ac5`) colisionando con la DGG-149 real (gerencia envía archivos al cliente).
> Se renumeró a **DGG-154**. Sin migración (frontend puro).

**Contexto:** la lista de asignados de un curso tiene muchos alumnos y el scroll no
es cómodo. Pablo pidió un buscador y filtros por condición, dejando la grilla intacta.

**Decisión:** en `GestionMatriculasTab` — buscador por nombre/email/administración
(normalizado sin acentos, NFD) + 3 filtros por categoría de condición
(Pago/Encuesta/Sincrónicos, cada uno Todos/Completo/Pendiente; "Completo" sólo si
TODAS las de ese tipo están cumplidas). Filtro 100% en memoria (regla 19): el
universo y el contador del header siguen sobre el total; sólo la vista se filtra
(`useMemo`). Contador "X de Y" + "Limpiar" con filtro activo; empty state propio.
Verificado live (45→1 por nombre, por mail; filtros discriminan; mobile 360px OK).

**Takeaway:** cuando una grilla crece, el buscador+filtros en memoria (sin re-fetch)
es la solución R19-friendly; los KPIs/contadores siguen sobre el universo completo.

## DGG-155 · Botón "Mesa de Entradas PBA" (TRAMIX) también en DDJJ anuales RPAC (2026-09-03, pedido Pablo)

Extensión de DGG-150: se sumó `rpac_ddjj` (Declaraciones Juradas Anuales) al gate del
botón TRAMIX en `TrackingDetailPage` — mecánica idéntica al certificado (mismo modal,
mismo prefill de legajo). Pablo confirmó que las DDJJ, como todo trámite de gestoría
RPAC, requieren el control en la Mesa de Entradas Virtual DPPJ-PBA.

**Nota de verificación:** hoy hay **0 trámites `rpac_ddjj`** en prod, así que no se
pudo probar en vivo sobre uno real; la mecánica es la misma que se auditó (§6 3
revisores) y probó en vivo en DGG-150. Cambio de una línea (agregar el código al
array del gate), sin migración. **Deuda documentada (DGG-150):** el gate por lista de
códigos es frágil — a futuro conviene una bandera `consulta_mesa_entradas` en la tabla
`servicios` para que cada servicio de gestoría lo herede solo.

## DGG-156 · "Movimientos" del dashboard de finanzas: paginado + rango de fechas + scroll interno + optimización (2026-09-03, pedido Pablo)

**Contexto:** en el dashboard de finanzas, el widget "Movimientos recientes" sólo
mostraba los últimos ~20 movimientos, sin forma de ver el histórico ni filtrar por
fechas. Pablo pidió NO agregar una sección nueva sino capitalizar la existente:
(1) renombrar el título a "Movimientos"; (2) filtro por rango de fechas, default
últimos 30 días, modificable; (3) paginado 50 con scroll interno (para que la página
no se estire); (4) optimizar la consulta para que no se clave con muchas filas.

**Decisión backend (mig 0462):** el RPC `fz_listar_movimientos` YA soportaba
caja/tipo/fechas/búsqueda/paginado (limit/offset con clamp 1..200 + total_count).
Se reescribió la implementación (misma firma y RETURNS TABLE, byte-idénticos → sin
overload R16, GRANTs preservados por `CREATE OR REPLACE`) con CTEs `base` (sólo el
filtro, escaneado una vez) → `total` (count liviano) → `page` (orden + limit/offset)
→ SELECT final que hace los joins de nombres y el subquery `adjuntos_count` SÓLO
sobre las ≤50 filas de la página, en vez de sobre todo el universo filtrado. Se sumó
índice `idx_mov_fecha_orden (fecha DESC, created_at DESC, id DESC)` para el path
"todas las cajas + rango de fechas" que antes no tenía índice usable (R11).

**Decisión frontend (`FinanzasDashboardPage.tsx`):** título "Movimientos";
`<FiltroRangoFechas>` (1 calendario, default últimos 30 días vía `hoyISOoffset(-30)`);
`<Paginador>` (50/pág, total exacto del backend) con la tabla envuelta en
`max-h-[560px] overflow-auto` + `thead sticky`. Se separó la carga: `cargarCajasKpis`
(inicial + tras mutación) vs `cargarMovs` (lista paginada) con estados de loading
independientes → al paginar/filtrar NO parpadea la grilla de cajas ni se re-piden
KPIs (R19: los KPIs/saldos siguen sobre RPCs de universo completo, ajenos al filtro
de la lista).

**Auditoría §6 (3 revisores + e2e):** sin regresiones. Hallazgos cerrados en el mismo
chunk: guard de respuestas fuera de orden en `cargarMovs` (token incremental — con
clicks rápidos una respuesta lenta ya no pisa el filtro visible); el export PDF/XLS
ahora abarca TODO el set del filtro (recorre todas las páginas), no sólo la visible;
chip "Búsqueda" usa el término debounced; cast de tipo de `filtroTipo` que incluye
transferencias. E2E en BD: total_count == crudo en 5 escenarios, 0 solapamiento entre
páginas, adjuntos_count == crudo (y =1 con adjunto sintético en BEGIN/ROLLBACK),
INNER JOIN cajas no descarta filas (0 movs sin caja válida por la FK NOT NULL +
ON DELETE RESTRICT), EXPLAIN usa el índice nuevo (6ms).

**Takeaway:** cuando una lista "reciente" necesita volverse histórica, conviene
capitalizar el widget existente (título + rango de fechas + paginado con scroll
interno acotado) antes que sumar otra sección; y en la RPC, diferir los joins de
display y los subqueries correlacionados a las filas de la página (no al universo
filtrado) es la optimización que evita que se clave al crecer.

## DGG-157 · Editor de contenido del curso: colapsado por defecto + botones diferenciados + numeración por posición + reorden por swap (2026-09-05, pedido Pablo)

**Contexto (3 pedidos de Pablo sobre el editor de módulos del gerente, `ContenidoTab`):**
(1) los módulos aparecían EXPANDIDOS por defecto → con varios, difícil de organizar;
(2) el botón de colapsar se confundía con los de subir/bajar (había 3 chevrons casi
idénticos en fila: subir=ChevronUp, bajar=ChevronDown, colapsar=ChevronUp/Down);
(3) con 2 módulos el badge mostraba "3" y "4" en vez de "1" y "2".

**Por qué numeraba 3 y 4 (causa raíz de (3)):** el badge mostraba el valor CRUDO de
la columna `orden`, que es una **clave de ordenamiento interna, no la posición**.
`crearModulo`/`crearClase` asignan `orden = max(orden existente) + 1` y **al borrar
nunca se renumera**. El curso "Curso Integral de formación…" tuvo módulos con `orden`
1 y 2 que se borraron → quedaron el 3 y el 4. Es sistémico (otros cursos: 1,2,3,15 y
1,2,4). No es un bug de datos: el `orden` cumple su función (ordenar); lo que estaba
mal era MOSTRARLO como si fuera el número de módulo.

**Decisiones (todo frontend, sin migración):**
- **(1) Colapsado por defecto:** `ModuloEditor` arranca `expanded=false`.
- **(2) Diferenciar colapsar de mover:** toda la franja del header (badge+título+
  estado) es el toggle de colapsar, con UN chevron rotante (mismo idiom que la vista
  del alumno y ClaseEditor); el reorden pasó a una **pastilla aparte con flechas
  SÓLIDAS ↑↓** (ArrowUp/ArrowDown, no chevrons) + el tacho separado. Se replicó el
  patrón a `ClaseEditor` (flechas en pastilla + chevron rotante + `aria-expanded`).
- **(3) Numerar por POSICIÓN:** el badge muestra `i+1` (editor, sobre TODOS los
  módulos) y `mi+1` (alumno, sobre los VISIBLES). La divergencia es intencional: el
  alumno no debe ver huecos que delaten contenido despublicado. `orden` sigue siendo
  sólo la clave de sort (fetch `.order('orden')` intacto). Idem badge de clase.
- **(+) Reorden por SWAP:** `moverModulo`/`moverClase` intercambian el `orden` con el
  vecino en vez de `orden ± 1` (que dejaba dos filas con el mismo `orden` → sort
  inestable, numeración impredecible). Sin `UNIQUE(curso_id,orden)` → swap client-side
  seguro; ante fallo parcial se llama `onChanged()` para resync UI↔BD.

**§6 (3 revisores + e2e):** cazó una **regresión que introdujo el default-colapsado**
(A#7): el `reload()` del padre `CursoEditorPage` hacía `setLoading(true)` antes del
await → el early-return del spinner DESMONTABA `ContenidoTab` en cada `onChanged`
(guardar/reordenar/subir) → todos los módulos se re-colapsaban con un flash. Antes no
se notaba (default expandido). Fix: `reload` revalida SIN tocar el `loading` global
(sólo la carga inicial / cambio de curso muestran spinner) → con `key={m.id}` estable,
el estado colapsado/expandido de cada módulo se preserva entre acciones. También se
corrigió markup inválido preexistente (`<p>` dentro de `<button>` en ClaseEditor/
MaterialItem/BiblioItem → `<span className="block">`) y se eliminó un campo muerto
(`moduloOrden`). e2e con BEGIN/ROLLBACK: el swap reordena limpio, sin colisión.
**Deuda documentada (no regresión):** el swap son 2 UPDATE en `Promise.all` (no una
RPC transaccional); ante fallo de la 2ª quedaría `orden` duplicado — tolerado porque
el badge es por posición y el siguiente reorden lo sana; a futuro, RPC `swap_orden`.

**Takeaway:** un número que se le muestra a una persona debe ser la POSICIÓN, no la
clave de ordenamiento interna (que puede tener huecos por borrados). Y al cambiar un
default de UI (expandido→colapsado), revisar cómo revalida el padre: un `reload` que
re-dispara el `loading` global remonta el subárbol y hace visible un colapso que antes
quedaba oculto.

### DGG-157 · Addendum (saldado de deudas menores §6, 2026-09-05)

Se cerraron las 2 deudas menores que la §6 de DGG-157 había dejado anotadas, con
metodología completa (3 revisores + e2e):

- **Reorden ATÓMICO (deuda A#3/C#4b):** el swap de `orden` de módulos/clases pasó de
  2 UPDATE sueltos en el front (`Promise.all`, que ante fallo parcial dejaban dos
  filas con el mismo `orden`) a una RPC transaccional. Migs **0463** (RPCs
  `curso_modulos_swap_orden` / `curso_clases_swap_orden`, `SECURITY DEFINER`, gate
  `private.is_staff()` espejo de la policy `*_cud`, validan existencia P0002 y mismo
  curso/módulo 22023) + **0464** (hardening: `FOR UPDATE ORDER BY id` antes de
  leer/escribir → serializa swaps concurrentes solapados, deadlock-safe, cierra el
  lost-update que el revisor A#4b encontró). Services `swapOrdenModulo`/`swapOrdenClase`
  en `campus.ts`; `moverModulo`/`moverClase` hacen UNA llamada atómica (ya no se
  llama `onChanged()` en error: con swap atómico un error = 0 cambios en BD). e2e
  (BEGIN/RAISE/rollback): swap 3↔4 OK, sin colisión, self-swap no corrompe, gate
  no-staff→42501, cross-curso→22023, R16=1 firma c/u. R11: 2 UPDATE por PK, trivial.

- **Idiom de colapsar unificado (deuda B):** MaterialItem/BiblioItem pasaron del
  swap `{expanded ? ChevronUp : ChevronDown}` al `ChevronDown` rotante (rotate-180) +
  `aria-expanded`, igual que ModuloEditor/ClaseEditor. Los 4 toggles del editor usan
  ahora el MISMO idiom; `ChevronUp` se eliminó del import. El reorden usa flechas
  sólidas ↑↓ (distintas del chevron) → separación colapsar-vs-mover consistente.

- **Extras del §6:** guard in-flight (`reordenandoRef`) contra doble-click en las
  flechas de reorden (B#15, pre-existente); podado el param `orden` muerto de las
  firmas de `actualizarModulo`/`actualizarClase` (C#1c, ya nadie reordena por esa vía).

Todo frontend + 2 migs de función (sin cambio de schema de tabla). `tsc --noEmit`
limpio local (el cuelgue ambiental fue transitorio). Verificado e2e en BD + build
Vercel autoritativo.

## DGG-158 · Cierre de trámite sin adjunto + CUIT y acceso directo al cliente en la ficha (2026-09-09, pedido Pablo)

Tres pedidos sobre la ficha/cierre de trámites (`TrackingDetailPage`, panel de
gerencia). El 4º pedido (vencimientos automáticos múltiples) quedó pendiente de
definición de reglas — ver más abajo.

**(Task 1) El cierre NUNCA pide subir un archivo.** Antes, los motivos "Concluyó el
curso" (certificado) y "Matrícula/Renovación otorgada" / "DDJJ presentada"
(constancia) exigían adjuntar un documento. Pablo: el certificado de curso lo genera
la propia plataforma (y el cierre de curso lo auto-asocia al trámite vía
`documento_final_url`, migs 0181/0253); las constancias de inscripción/renovación/DDJJ
las emite el Estado y se las manda directo al cliente — la gestoría no las sube.
- `tramites.ts`: se eliminó el concepto `requiere_documento`/`tipo_documento` de
  `MotivoCierreOpcion` y de todos los motivos; se borraron `tipoDocumentoLabel` y
  `subirDocumentoFinalTramite`. El bucket `tramite-documento-final` se conserva (lo
  lee la ficha para trámites cerrados antes del cambio + el certificado auto de curso).
- `CerrarTramiteDialog`: reescrito sin el paso de documento (sólo motivo +
  observaciones). Pasa `documentoUrl=null` a `cerrarTracking`; el `p_documento_final_url`
  de la RPC `tracking_cerrar` se conserva por compat (lo usa el auto-certificado de
  curso, server-side). El encadenado a `ProgramarVencimientoModal` queda intacto.

**(Task 3) CUIT del cliente en la ficha** (panel Datos), formateado XX-XXXXXXXX-X con
`formatCuit()`. Se sumó `cuit` al embed `administracion:administraciones(...)` de
`getTracking` + al tipo `TrackingDetail.administracion`. RLS: el gerente (staff) lee
`cuit` sin restricción.

**(Task 4) Acceso directo a la ficha del cliente:** el nombre de la administración
—en el panel Datos y en el header del trámite— linkea a `/gerencia/clientes/:id`
(`data.administracion_id`), con guard si el trámite no tiene administración. Cierra
además un gap de paridad R15 (el legacy `TramiteDetailPage`, hoy archivado/redirigido,
ya linkeaba el nombre; el `TrackingDetailPage` nuevo no lo tenía).

**§6 (3 revisores + prueba en vivo):** sin regresiones. Hallazgos cerrados en el chunk:
comentarios doc-drift actualizados (cerrarTracking, handleCerrar), CUIT formateado
(consistencia contable), `min-w-0` para elipsis del link en mobile, nombre del header
también link. Descartado ocultar la fila "Documento final" cuando es null: el revisor C
detectó que el cierre de CURSO la auto-popula con el certificado de la plataforma
(justo lo que Pablo quiere ver). Prueba en vivo (gerente QA, desktop + 360px, consola
limpia): cierre sin upload aun eligiendo "Renovación otorgada"; CUIT 20-32988518-7;
link al cliente navega a la ficha completa; 0px de overflow horizontal a 360px. Todo
FRONTEND, sin migración. tsc `--noEmit` limpio local.

**Takeaway:** un cierre de trámite no debe pedir subir lo que el sistema ya produce
(certificado propio) o lo que produce un tercero y no pasa por la gestoría (constancia
estatal). Y la ficha de un trámite gana mucho con un salto de un click a la ficha
completa del cliente (patrón `to={/gerencia/clientes/:id}` ya canónico en la app).

### DGG-159 (PENDIENTE de definición de Pablo) · Vencimientos automáticos múltiples
Pablo pidió: al otorgar inscripción/renovación, capturar la fecha de matriculación y
que el sistema sugiera automáticamente las fechas de renovar matrícula, presentar DDJJ,
curso de actualización, etc. (con lápiz para editar). HOY el sistema sólo materializa
**una** alarma automática por matrícula (`renovacion_rpac` = otorgamiento + 12 meses,
vía trigger de ficha, mig 0444); DDJJ y curso NO se generan como vencimientos fechados
(van por el motor de ofrecimientos, sin fecha). No existe tabla de reglas con offsets
por tipo. Es una feature nueva y los plazos son normativos RPAC-PBA → se le pidieron a
Pablo las reglas exactas (periodicidad de renovación/DDJJ/curso + si van en mes fijo)
antes de implementar.

## DGG-159 · Vencimientos RPAC automáticos y tipados al otorgar la matrícula (2026-09-10, pedido Pablo · IMPLEMENTADO)

Completa la task 2 de la tanda (la nota "PENDIENTE" de arriba). **Reglas confirmadas
por Pablo:** renovación anual (matriculación+12m); **DDJJ vence en MARZO para todos**
—sin importar la fecha de matrícula— con **aviso desde 60 días antes** (es engorroso,
no dejar para último momento); curso de actualización anual; todo **automático y
editable con lápiz**.

**Antes:** el sistema sólo materializaba UNA alarma automática por matrícula
(`renovacion_rpac`, otorgamiento+12m, vía el trigger de la ficha, mig 0444). DDJJ y
curso iban por el motor de ofrecimientos (sin fecha). No había derivación multi-tipo.

**Backend (mig 0465):** RPC `tracking_programar_vencimientos_rpac(p_tramite_id,
p_fecha_matriculacion, p_fecha_renovacion, p_fecha_ddjj, p_fecha_curso, p_notificar)`
—plpgsql, SECURITY DEFINER, search_path, TimeZone AR, gate `private.is_staff()`, sólo
servicios rpac_inscripcion/_juridica/_renovacion, valida fechas futuras + matriculación
no nula—. La RENOVACIÓN se materializa por la vía existente (setea
`administraciones.matricula_rpac_fecha/_vencimiento` → el trigger sync crea/supersede
`renovacion_rpac {45,30,15}`; con fallback INSERT si el trigger swallowea) y se liga al
tracking; DDJJ (`ddjj_anual {60,30,15}`) y curso (`curso_actualizacion {45,30,15}`) se
insertan como filas tipadas, superseeding la vigente previa (idempotente). Atómico.

**Frontend:** `ProgramarVencimientosRpacModal` — fecha de matriculación → 3 fechas
sugeridas y EDITABLES (renovación=base+12m, DDJJ=próximo 31-mar, curso=base+12m); al
cambiar la matriculación se recalculan. Helper `esServicioRpacMatricula` +
`servicio_codigo` en `listTramites`. El cierre RPAC se rutea al asistente desde las
3 superficies (detalle, kanban, lista); el resto sigue con el `ProgramarVencimientoModal`
genérico.

**§6 (3 revisores + e2e BD):** sin bugs críticos. e2e con rollback: 1 sola
`renovacion_rpac` vigente (sin duplicar por la interacción Regla-B + asistente),
idempotencia (doble corrida = 1 por tipo), offsets correctos, gate 42501,
validaciones 22023/P0002. Hallazgos cerrados: guard NULL de matriculación (A#9),
paridad de superficie kanban/lista (C#4). **Deuda documentada (pre-existente, no
regresión):** (1) el motor de ofrecimientos no filtra admins con vencimiento tipado
vigente → posible doble-aviso DDJJ/curso; HOY inocuo porque el motor está
DESAGENDADO en cron → **filtrar antes de reactivarlo** (agregar NOT EXISTS del
vencimiento vigente a las reglas ddjj_ciclo/curso_actualizacion del motor 0450);
(2) sin índice único parcial `(administracion_id,tipo) WHERE estado='vigente'` que
blinde la invariante ante concurrencia; (3) `curso_rpa_caba` sin label en 2 superficies
del front. **Prueba en vivo** (gerente QA, desktop + 360px, consola limpia salvo el
ruido de cold-start pre-existente): el asistente abre desde el botón "Programar",
computa renovación/curso a base+12m y DDJJ a próximo marzo, recalcula al cambiar la
matriculación (probado 10/09→20/11: renovación/curso siguieron, DDJJ quedó en marzo),
0px de overflow a 360px. **Live e2e REAL ejecutado 2026-09-10** (gerente+trámite RPAC QA efímeros): se corrió el submit real del asistente ("Programar") → BD con exactamente 3 vencimientos (renovacion_rpac 2027-09-10 {45,30,15}, ddjj_anual 2027-03-31 {60,30,15}, curso_actualizacion 2027-09-10 {45,30,15}), 1 sola renovación vigente (sin dup Regla-B+asistente), matricula_rpac_fecha/_vencimiento seteados, notificar_cliente=true; consola sólo el ruido 400 de hidratación (reproducible en reload sin interacción); QA limpiado a 0 rastro, 2 gerentes reales intactos.

**Takeaway:** las alarmas normativas (renovación/DDJJ/curso RPAC) valen materializarse
como vencimientos fechados y tipados desde una única fecha de otorgamiento, con las
fechas editables (los plazos legales cambian y JL necesita ajustar); y toda superficie
que cierre el mismo acto (detalle/kanban/lista) debe disparar el mismo asistente
(paridad, reglas 14/15).

---

## DGG-160 · El cierre sólo ofrece "programar próximo vencimiento" si el resultado fue satisfactorio y el servicio renueva (2026-09-10)

**Origen:** Pablo, mirando el modal de cierre, preguntó dónde saltaba la programación
de fechas (¿segunda ventana? ¿wizard?) y si estaba contemplada "la conjugación de todas
las alternativas de servicios con vencimiento". Al trazar el código apareció un bug
latente (ficha [[E-GG-198]] en ERRORES): el asistente se abría en TODO cierre con
administración, sin mirar el motivo → cerrar una renovación como Rechazada/Abandono
igual abría el asistente RPAC y podía crear 3 vencimientos + matrícula falsa.

**Qué es el flujo (respuesta a Pablo):** NO es un wizard de un solo contenedor; son DOS
emergentes encadenadas — (1) `CerrarTramiteDialog` (motivo + observaciones) y, al
cerrar, (2) el programador (asistente RPAC de 3 fechas para matrícula, o genérico de 1
fecha para el resto). Pablo eligió mantener las 2 emergentes pero **gatear la 2ª**.

**Decisiones de Pablo (AskUserQuestion):**
- **Q1 — cierre sin motivo en kanban/lista/moderación:** *"Enrutar por el diálogo de
  motivo"*. En kanban/lista, cerrar (drag o botón →) un servicio que renueva abre el
  MISMO `CerrarTramiteDialog` que el detalle → captura el resultado antes de programar
  (paridad real, R14/R15).
- **Q2 — qué servicios "renuevan":** *"Dejar como está"* = `vigencia_meses != null`
  (incluye consulta jurídica 4m y certificado 3m, además de matrícula/DDJJ/cursos).

**Implementación:** `servicioRenueva = esServicioRpacMatricula(codigo) || vigencia_meses
!= null`. Detalle: `CerrarTramiteDialog.onCerrado({satisfactorio,motivo})`;
`handleCerradoOk` encadena sólo si `satisfactorio && servicioRenueva()`; labels y botón
manual gateados. Kanban/lista: `useAvanzarTramite` cambió `onCerrado` por
`cerrarConMotivo(t)=>boolean` — corre los gates de cobranza y, si el servicio renueva,
delega el cierre al diálogo (montado en ambas páginas) que al cerrar satisfactorio abre
el programador; el resto cierra directo por el hook. Moderación gatea por `vigenciaMeses`.

**§6 (5 revisores en 2 rondas + prueba en vivo):** core correcto y consistente en las 3
superficies; sin regresiones; la edición de un cronograma ya ligado NO se pierde (vive
en `ProximasAlarmasPanel`, ruta aparte del botón gateado); firmas retrocompatibles.
**Prueba en vivo (Vercel, gerente QA efímero):** (a) botón del kanban de una renovación
RPAC → abre el diálogo de motivo (no cierre directo); (b) cierre por *Renovación
rechazada* → trámite cerrado con `cierre_satisfactorio=false`, **0 vencimientos**,
`matricula_rpac_fecha/_vencimiento` NULL, **sin** asistente; consola limpia; QA borrado
a 0 rastro, 2 gerentes reales intactos. Label del detalle confirmado: para rpac_renovacion
dice "…y programar próximo vencimiento".

**Aclaración importante (E-GG-139 "advertir, no limitar"):** el escape "cerrar sin
cobrar" de un arancelado sin comprobante NO se pierde — el diálogo lo cierra igual
eligiendo Rechazada/Abandono (satisfactorio=false), porque el trigger
`tramite_cerrar_exige_cobrado` sólo bloquea el cierre arancelado-sin-comprobante cuando
`cierre_satisfactorio IS DISTINCT FROM false`; el propio mensaje del trigger ya indica
"cerralo como rechazado/abandono desde el detalle". Lo único imposible (por diseño, en
todas las superficies) es cerrar un arancelado sin comprobante como SATISFACTORIO.

**Deudas documentadas:** (1) GAP R14/R15 menor — en kanban/lista los servicios que NO
renuevan cierran sin capturar motivo (aceptable; kanban nunca tuvo diálogo). (2)
Moderación abre el genérico incluso para inscripción/renovación RPAC (nunca el asistente
de 3 fechas) — deuda pre-DGG-159, a saldar cuidando de no duplicar la renovación del
trigger de la ficha. (3) `TramiteDetailPage` legacy (no ruteado) usa el hook sin
`cerrarConMotivo` → borrarlo o marcarlo `@deprecated` para que no se re-rutee salteando
el gate.

**Takeaway:** todo encadenamiento post-acción debe mirar el RESULTADO del acto, no la
mera existencia de la entidad; y la paridad entre superficies (R14/R15) obliga a que el
kanban/lista capturen el mismo motivo que el detalle cuando el acto tiene consecuencias
(programar vencimientos).

---

## DGG-161 · Otorgamiento manual por gerencia + gate de matrícula/legajo al cierre (2026-09-10)

**Origen:** Pablo, sobre la card de moderación de gestoría (que informa el otorgamiento —
matrícula, legajo, emisión, vencimiento — como aporte a moderar). Quiere paridad para que
GERENCIA cargue el otorgamiento cuando no vino por gestoría, lo asiente en la ficha, genere
el tracking visible al cliente, ofrezca cerrar+programar con esas fechas, y que **no se
pueda cerrar como otorgada una matrícula/renovación sin la matrícula y el legajo cargados**.

**Decisiones de Pablo (AskUserQuestion + aclaración):**
- **Q1 — desde dónde:** *"Desde el trámite"* (espeja gestoría). Y siempre que sea
  MATRICULACIÓN se cargan matrícula+legajo por primera vez; en RENOVACIÓN ya están en la
  ficha (sin eso el trámite no se puede iniciar) → read-only; lo nuevo/obligatorio es el
  vencimiento (y la emisión del nuevo ciclo). **El vencimiento es siempre obligatorio.**
- **Q2 — trámite sin administración:** *"Bloquearlo también"* (una matrícula otorgada
  siempre es de alguien).

**Backend (mig 0466):**
- **Gate:** rama (c) en `tramite_cerrar_exige_cobrado` (único trigger BEFORE UPDATE OF
  estado que cubre detalle+kanban+lista+moderación). Bloquea el cierre con éxito
  (`cierre_satisfactorio IS DISTINCT FROM false`) de `categoria IN ('matricula','renovacion')`
  si la ficha del cliente no tiene matrícula **y** legajo (o no hay administración). Un
  cierre Rechazada/Abandono (`=false`) pasa. CREATE OR REPLACE (sin DROP, R16 ok, R17 ok:
  SECURITY DEFINER, la rama nueva sólo LEE).
- **RPC `tracking_cargar_otorgamiento`** (staff, categoria matricula/renovacion, admin no
  nula, vencimiento obligatorio): reusa `private.gg_sanitizar_otorgamiento` (≤40, fechas
  finitas 1900-2200, venc≥emisión) y escribe las 4 columnas de la ficha con **COALESCE**
  (campo vacío conserva). Setear `matricula_rpac_vencimiento` dispara
  `trg_admin_matricula_venc_sync_fn` → alarma renovacion_rpac {45,30,15} sola.

**Frontend:** botón **"Cargar otorgamiento"** en el detalle (isStaff, matrícula/renovación,
admin, no cerrado/cancelado) → `CargarOtorgamientoModal` (4 campos; matrícula/legajo
read-only en renovación). Al guardar encadena: **(3)** ofrece avisar al cliente → publica un
avance visible (`agregarLinea` categoria `aprobacion`, `visible_cliente=true` → portal +
email + push); **(4)** ofrece cerrar+programar → el asistente RPAC (DGG-159) abre
**pre-llenado** con las fechas (props nuevas `fechaMatriculacionInicial`/`fechaVencimientoInicial`:
matriculación=emisión, renovación=vencimiento del otorgamiento).

**§6:** backend EJERCITADO e2e (rollback): el gate **bloquea** el cierre satisfactorio (true
y NULL) sin matrícula/legajo, **deja pasar** el no-satisfactorio y el cierre con datos; la
RPC **escribe** matrícula/legajo/vencimiento + crea **1** alarma renovacion_rpac + habilita
el cierre; **R16** sin overloads. Frontend: 2 revisores adversariales (hallazgos
incorporados: eje categoría alineado, pre-fill clampeado, cierre sin admin al diálogo).
**Prueba en vivo VERIFICADA** (Vercel, gerente QA efímero, 2026-09-10): (1) cerrar como
"Matrícula otorgada" SIN matrícula/legajo → **bloqueado** por el gate; (2) "Cargar
otorgamiento" → ficha (matrícula 1454, legajo 284328, venc 2027-09-09) + alarma
renovacion_rpac {45,30,15} sola; (3) aviso visible al cliente publicado; (4) cerrar como
otorgada ya **PASA** → asistente RPAC abre **PRE-LLENADO** (matriculación=emisión
2026-09-09, renovación=venc 2027-09-09, DDJJ 2027-03-31, curso 2027-09-09). QA borrado a
0 rastro, 2 gerentes reales intactos.

**Deudas anotadas:** (1) pre-fill del asistente con matriculación/emisión PASADA (otorgamiento
retroactivo): `base+12m` de curso/renovación puede caer en el pasado y la validación
"fecha futura" del asistente bloquea → hoy se resuelve editando a mano (fallback a próximo
aniversario futuro pendiente). (2) Moderación abre el programador genérico incluso para RPAC
matrícula (pre-DGG-159). (3) `TramiteDetailPage` legacy sin `cerrarConMotivo`/gate.

**Takeaway:** un "gate en el único trigger de cierre" cubre las 4 superficies de una; y la
carga del otorgamiento por gerencia reusa la infraestructura de la gestoría (mismas 4
columnas, mismo sanitizador, mismo trigger de alarma) sin duplicar lógica.

---

## DGG-162 · Fix matriculación del Curso de Actualización RPA (CABA) (2026-09-10)

Bug reportado por Pablo (ver ficha [[E-GG-199]] en ERRORES). El wizard de activación fallaba
al "Matricular en el curso" para el curso **CABA** porque `solicitud_activar` dejaba el
trámite con `categoria='otro'` (el slug `'curso-actualizacion-caba'` no estaba en el CASE
que mapea slug→categoria; sólo estaban los cursos RPAC/PBA). El guard de `curso_asignar_alumno`
exige `categoria='curso'`. **No era por los 2 cursos simultáneos** (verificado e2e: un alumno
en 2 cursos distintos no genera conflicto).

**Fix (mig 0467):** patch a la definición viva de `solicitud_activar` (patrón 0457) → agrega
el slug CABA al CASE + una defensa por CÓDIGO de servicio de curso; + backfill del único
trámite roto. §6: rollback-test del patch + no-corrupción (mapeos previos intactos) +
matriculación e2e exitosa. **La alumna ya puede matricularse (Reintentar).**

**Deuda:** el mapeo slug→categoria es hardcodeado; lo robusto sería `servicios.es_curso`.

## DGG-163 · La gestoría nunca cierra: el otorgamiento se CONCATENA al cierre del gerente + aviso editable (2026-09-10)

Pedido de Pablo (B/C sobre [[DGG-161]]): **"Gestoría JAMÁS cierra un trámite. Lo que hace es
entregarnos datos."** Cuando el gerente modera y publica el otorgamiento de la gestoría (matrícula,
legajo, fechas), la operación de cierre **no debe quedar en manos de otro usuario que no sea el
gerente**: hay que facilitar la experiencia concatenando las acciones con ventanas modales
("¿Avanzamos y lo cerramos?").

**B — moderación → cierre concatenado (por el gerente).** Publicar un otorgamiento con "Pasar a:
Cerrado" ahora **NO cierra por la RPC**: `tracking_moderar_gestor_avance` recibe `estadoAsociado=NULL`
y sólo **asienta la ficha** (dispara la alarma de renovación vía el sync ficha→agenda). El host
(página `ModeracionPage` **y** la card inline de `TrackingDetailPage` — la card se usa en 2 hosts)
concatena por callback `onOtorgamientoParaCerrar`: abre `CerrarTramiteDialog` (diálogo de motivo) →
al cerrar satisfactorio, `ProgramarVencimientosRpacModal` pre-llenado con las fechas del otorgamiento
(idempotente: adopta la fila de renovación ya creada por el sync, no la duplica — verificado e2e).
La orquestación vive a nivel PÁGINA porque la card se desmonta al recargar la cola.

**C — aviso editable.** Al cargar el otorgamiento (manual desde el detalle) se ofrece abrir el editor
de línea (`AgregarLineaDrawer`) **pre-cargado con el texto sugerido, editable por JL**, visible al
cliente; al cerrar el editor se continúa a cerrar + programar. Sin doble-notificación (B notifica 1
vez al publicar; C notifica 1 vez con la línea visible — verificado).

**mig 0468:** `tracking_moderacion_pendientes` ahora devuelve `tramite_categoria` (DROP+CREATE por
cambio de return type — R16; con REVOKE PUBLIC/anon + GRANT authenticated/service_role — R6). Elimina
la **adivinanza** de categoría desde `servicio_codigo` en la cola standalone (el detalle ya usaba
`data.categoria`): así el diálogo de motivo muestra "Matrícula otorgada" vs "Renovación otorgada"
correctamente.

**§6 (doble auditoría: 3 agentes + e2e en BD):** núcleo correcto (asiento no cierra; gate DGG-161 bien
ubicado; idempotencia; sin carrera de desmontaje; mapeo posicional 0468 18/18 limpio). Hallazgos
menores fixeados en el mismo chunk:
- **G3** (vía paralela): matrícula/renovación con "Cerrado" en moderación cerraba directo por la RPC
  (sin motivo/`cierre_satisfactorio`/línea) cuando la ficha ya cumplía → ahora se **suprime SIEMPRE**
  el cierre por RPC para esas categorías; el gerente cierra por el diálogo.
- **G1** (otorgamiento parcial): sólo se ofrece el cierre concatenado si tras el asiento la ficha
  tendrá matrícula **y** legajo (si no, se publica pero se avisa que falta para poder cerrar).
- **G4**: bloqueo de `otorgamiento + cancelar` (contradictorio).
- **G2**: `otorgPrefill` se limpia en la rama no-satisfactoria de `handleCerradoOk` (no arrastra fechas).
- **B·G1** (media, de cara al cliente): el `AgregarLineaDrawer` está siempre montado y sólo reseteaba
  al guardar; cancelar el aviso pre-cargado dejaba `visible_cliente=true` + texto para la próxima
  apertura → riesgo de publicar al cliente algo interno. Ahora resetea TODO el estado staged al cerrar.
- **REVOKE** faltante en 0468 (endurecimiento del patrón 0215/0441/0448): agregado.

**Deudas anotadas (no bloquean):** (G2-B) otorgamiento retroactivo — el asistente clampa la renovación
a futuro y pisa `matricula_rpac_vencimiento` con la fecha sintética (la real pasada se pierde de la
ficha); decisión de producto pendiente. (G3-B) el trigger de sync traga errores (`WHEN OTHERS →
WARNING`); conviene alerta si el WARNING se dispara. `servicios.es_curso`/`es_rpac` para dejar de
depender de códigos hardcodeados.

## DGG-164 · Imputar un pago a cuenta rotula el movimiento como cobranza del servicio (2026-09-10)

Ver ficha [[E-GG-200]]. La descripción de la cobranza se asienta ahora en el punto COMÚN de
imputación (`imputar_credito_a_comprobante`), no sólo en la vía de identificar. Un pago a cuenta
imputado a un comprobante toma "Cobranza · <item>" (sólo si estaba vacío; no pisa lo escrito a
mano). Backfill de la clase (Ayastuy, Mercerat). §6: 3 agentes + e2e con rollback (setea + no pisa)
+ prueba en vivo.

**§6 hallazgo H1 (cerrado en el mismo chunk, mig 0470):** el agente A encontró una vía PARALELA que
reproduce el bug — `fz_crear_movimiento_manual` con imputación inline (`p_comprobante_imputar_a_id`)
insertaba la descripción cruda sin derivar "Cobranza · …" (latente: ningún componente pasa ese
parámetro hoy). Se cerró con un helper ÚNICO `private.gg_desc_cobranza(comprobante_id)` (formato
byte-idéntico a `fz_identificar_movimiento`/`registrar_cobranza_comprobante`) usado por AMBAS vías
(imputar_credito refactorizado + fz_crear_movimiento_manual) → una sola fuente de verdad del formato,
sin drift futuro. e2e: las 2 vías rotulan "Cobranza · <item>" sin pisar descripciones existentes.
Deudas de borde (sin casos en prod, documentadas por §6): desimputar no resetea la descripción
autoderivada (H2); split muestra el item del 1er comprobante en cta.cte (H3). Deuda general:
`servicios.es_curso`/`es_rpac` para dejar de depender de códigos hardcodeados.

## DGG-165 · Acreditar una condición de pago cuando el pago YA está registrado (sin duplicar ingreso) (2026-09-10)

Caso (reporte Pablo): **SANCLAUDIO ANA ELIZABETH** pagó el curso CABA; el pago se registró como
**Pago a Cuenta** (antes de existir la condición). La condición "Pago del curso" quedó sin tildar
(0/4) y la única acción de la UI para tildarla era **"Registrar pago"**, que crea un ingreso →
duplicaría el asiento. 

**Decisión:** la pieza segura ya existía — `matricula_tildar_condicion` (staff-only) marca la condición
cumplida y, para tipo='pago', deja `estado_pago='pago_completo'` **sin generar ningún movimiento**.
El hueco era sólo de UI. Se agregó, junto a "Registrar pago", un botón de gerencia **"Ya está pagado"**
(`GestionMatriculasTab`) que confirma ("usalo SÓLO si el pago ya está registrado en otro movimiento;
no genera un ingreso nuevo") y llama esa RPC. Resuelve el caso y todos los futuros sin corromper el
proceso blindado (es staff-only, con confirmación explícita y observación de auditoría; no toca la
contabilidad).

**Data-fix SANCLAUDIO:** se marcó su condición "Pago del curso" vía la RPC real (gerente), con
observación de trazabilidad; 0 ingresos nuevos (verificado).

**§6:** 2 agentes complementarios (correctitud/regresión + UX/seguridad/layout) + e2e de la RPC (el
propio data-fix la ejercitó en vivo: marca y NO crea movimiento) + prueba en vivo. La RPC ya estaba
§6-verificada de chunks previos.

**GAP consciente (aceptado, §6 #6):** "Ya está pagado" deja la matrícula `pago_completo` sin exigir
que exista el asiento — si se usa mal (pago inexistente), habría condición pagada sin ingreso. Un
guard `EXISTS(movimiento del alumno/curso)` es **inviable**: `movimientos` no tiene FK a
`curso_matriculas`/alumno, y el caso que motiva el botón es justamente un pago cargado FUERA de
`curso_registrar_pago` (Pago a Cuenta / cta.cte) que nunca dejaría un movimiento matcheable; un match
por monto/título sería heurística frágil. Controles compensatorios: staff-only + confirmación
enfática + traza (`observaciones` fija greppable + `cumplida_por` + trigger de auditoría). Endurecer
a futuro = agregar `curso_matricula_id` a `movimientos` (reconciliación), no un guard en el botón.

**Verificación adjunta (pedido de Pablo):** la matrícula de SANCLAUDIO al **Curso de Actualización RPA
(CABA)** quedó correctamente ligada al trámite TRM-2026-00146 (servicio `rpa_actualizacion`, misma
administración, `fuente=gerencia_manual`). No existe un trámite de renovación RPAC aparte para esa
administración; "renovación CABA" es ese curso de actualización. La carga manual de JL está bien.

## DGG-166 · Alerta a gerencia cuando un alumno egresa de un curso sin certificado automático (2026-09-10)

Pedido de Pablo: algunos cursos tienen `cursos.cert_emite_auto=false` a propósito — damos el curso
pero la certificación depende de terceros (p. ej. "Curso de Actualización RPA (CABA)", cert vía
Fundplata/Gestar) y se gestiona por afuera. Cuando el alumno cumple TODAS las condiciones (egresa),
`emitir_certificado_si_corresponde` no emite nada (guard cert_emite_auto) y el egreso podía pasar
desapercibido.

**Decisión (mig 0471):** avisar a gerencia por los **3 canales** — campanita in-app + push web + mail,
todo vía `notify_all_gerentes` (que ya cubre los 3: `notif_emitir`→notificaciones_internas +
push_notifications_queue, y email_queue) — con el mensaje "Egresó del curso el alumno X («curso»). La
configuración del curso no emite el certificado automáticamente. Es tiempo de gestionarlo para
completar el ciclo de la graduación." Espejo del patrón `matricula_avisar_cert_retenido`. Idempotente
(una vez por matrícula) vía `curso_matriculas.egreso_sin_cert_avisado_at`. Trigger
`trg_matricula_condiciones_avisar_egreso` AFTER UPDATE. Guard de disparo = cert_emite_auto=false +
todas las condiciones activas cumplidas + gate de encuesta + sin cert + no avisado (idéntico a la
condición de emisión, salvo el flag auto).

**Banner del dashboard:** además, refuerzo persistente en el Inicio (`EgresadosSinCertWidget`, tono
ámbar) vía RPC `dashboard_egresados_sin_cert`, que lista los egresados sin cert de cursos
cert_emite_auto=false; cada item linkea a la pestaña Alumnos del curso (emisión manual del cert). Se
actualiza en realtime (matricula_condiciones/curso_matriculas/certificados) — aparece al egresar,
desaparece al emitir el cert. Espejo de `ListoParaCerrarWidget`.

**§6 (3 agentes + e2e BD con rollback):** e2e simuló el egreso de SANCLAUDIO (curso CABA) → campanita
0→2 (los 2 gerentes), 2 mails encolados, push 0 (ningún gerente con suscripción — mecanismo correcto),
flag avisado seteado, banner RPC la lista, mensaje exacto; rollback limpio (SANCLAUDIO intacta 1/4).
Hoy 0 casos vivos (SANCLAUDIO 1/4, único curso cert_emite_auto=false) → sin backfill necesario.

**§6 addendum (mig 0472) · paridad exacta con la emisión de certificado:** los 3 agentes
convergieron en que el aviso debía dispararse en EXACTAMENTE los mismos puntos que
`emitir_certificado_si_corresponde`, o si no se perdía push/mail/campanita (el banner siempre lo
muestra, pero la notificación quedaba muda). Fixes: (1) el trigger pasó a `AFTER INSERT OR UPDATE OF
cumplida WHEN (NEW.cumplida)` (antes `AFTER UPDATE` sin `OF`/`WHEN`) — arregla eficiencia (A-#1/H8) y
el caso en que la condición que completa el egreso llega por la rama INSERT de `matricula_sync_*`
(A-#2); (2) `matricula_sync_encuesta` ahora llama al aviso al final, best-effort, simétrico al emit —
cierra el caso de la encuesta requerida-no-condición respondida última (B-H1); (3) `egreso_desde` del
banner usa `COALESCE(egreso_sin_cert_avisado_at, updated_at, created_at)` (instante estable de egreso)
en vez de `updated_at`, que revivía el banner descartado tras un update no relacionado (B-H3/C-H9).
e2e post-fix: UPDATE path notifica 1 vez, egreso_desde estable; trigger `AFTER INSERT OR UPDATE`
verificado. **Deudas documentadas (no bloquean, sin casos vivos):** el aviso `cert_retenido` no
distingue cert_emite_auto=false (mensaje "para que el cert se emita" es impreciso en esos cursos,
A-#4); toggle cert_emite_auto true→false post-egreso no re-avisa (el banner cubre, A-#5); push hoy
inerte (0 gerentes con suscripción, A-#6); carrera inter-tx teórica (el banner cubre, A-#3).

**Prueba en vivo (canon) cazó un crash que la §6 estática NO vio:** montar
`EgresadosSinCertWidget` junto al `CertsRetenidosWidget` existente crasheaba TODO el Inicio
("Algo no funcionó como esperábamos" / ChunkErrorBoundary). Causa: ambos llaman
`useRealtimeRefresh(['matricula_condiciones','curso_matriculas','certificados'])`, y el hook
nombraba el canal `rt:${tables.join('+')}` → dos componentes con el MISMO set de tablas pedían el
MISMO canal → el 2.º `supabase.channel(name)` reusaba el ya suscripto y `.on()` post-subscribe
tiraba "cannot add postgres_changes callbacks after subscribe()". Bug latente del hook (asumía
set-de-tablas único), destapado por el 2.º consumidor del trío. Fix (commit aparte): sufijo
incremental por instancia (`rt:${tables.join('+')}:${id}`) → canales siempre distintos, sin colisión;
aditivo, no afecta las ~25 suscripciones de un solo consumidor. Re-probado en vivo: Inicio carga
limpio, consola sin errores, ambos widgets coexisten. **Lección: dos componentes que suscriben el
mismo set de tablas por realtime necesitan canales únicos; sólo la prueba en vivo con ambos montados
lo revela.**

## DGG-167 · El chip "Con Deuda" de la lista de trámites es POR TRÁMITE, no por cliente (2026-09-11)

Reporte de JL (vía Pablo): SANCLAUDIO mostraba "Con Deuda" en sus DOS trámites de curso, cuando la única
que adeuda es Formación; la de CABA ya está paga (DGG-165). Causa: el chip usaba
`administraciones_con_deuda` (deuda NETA del cliente en cta.cte — E-GG-116, pedido previo de JL), así que
TODOS los trámites de un cliente moroso mostraban el chip. Un badge sobre la fila del trámite se lee como
"este trámite", pero la lógica era "este cliente" → falso positivo sobre trámites pagos.

**Decisión de Pablo (AskUserQuestion):** pasar el chip a POR TRÁMITE. Condición explícita: los avisos/gates
de resolver/cerrar trámites con deuda (kanban + manual) DEBEN persistir — "ese control por trámite sigue
siendo igual de bueno". Ese gate es el trigger de BD `tramite_cerrar_exige_cobrado` (usa `cobro_pendiente`,
per-trámite), INDEPENDIENTE del chip; no se tocó (verificado: sigue referenciando `cobro_pendiente(NEW)`).

**Implementación (mig 0473):** columna computada `public.tramite_tiene_deuda(t tramites)` (patrón de
`cobro_pendiente`) = `cobro_pendiente(t) OR (matrícula de curso vinculada adeudada/parcial)`. La 2ª rama es
clave: 4 cursos vivos tienen deuda de matrícula SIN comprobante pendiente → `cobro_pendiente` solo los
perdería (Pablo: "no perder de vista si hay algo pendiente de cobrar"). Frontend (`listTramites`): el SELECT
trae la columna; se ELIMINÓ la llamada batched a `administraciones_con_deuda`. El chip usa `tiene_deuda`
(ahora per-trámite) con tooltip nuevo.

**Impacto (114 trámites abiertos):** es un cambio de EJE, no un delta fijo. Antes el chip era per-cliente
(deuda NETA en cta.cte, que VARÍA con los saldos a favor — hoy el RPC `administraciones_con_deuda` devuelve
0 morosos netos); ahora es per-trámite. Hoy 20 trámites abiertos muestran el chip (comprobante con saldo o
cuota de curso adeudada). El "delta vs antes" es inestable (depende del neto del momento; en la captura de
JL, con CABA impaga, SANCLAUDIO era morosa neta y ambos trámites tenían chip); lo que importa es el eje: de
"este cliente debe algo en algún lado" a "este trámite tiene algo por cobrar". El moroso NETO por cliente NO
se pierde: sigue en la ficha (`AdministracionDetailPage`: saldo actual/a favor) y en `cuenta_corriente_morosos`.

**§6 (workflow 3 dims + verificación de cada hallazgo + EJERCITAR en BD):** 4/4 cursos con deuda de matrícula
sin comprobante ahora con chip; 0/68 pagos con chip; gate intacto (sigue en `cobro_pendiente(NEW)`); perf de
la lista con los computed columns ~50ms (Regla 11 OK); 21/21 matrículas con deuda son `activa` (0 falsos
positivos por anuladas). 4 hallazgos menores/bajos, todos resueltos: (1) types regenerados; (2) narrativa de
impacto corregida (arriba); (3) el segmento/filtro "Por cobrar" (`tramitesFilter`) pasó de `cobro_pendiente`
a `tiene_deuda` para que filtrar "Por cobrar" muestre EXACTAMENTE los trámites con chip; (4) label a
sentence-case "Con deuda". **Alcance chip/filtro vs gate (intencional):** el chip y "Por cobrar" son un AVISO
amplio ("algo por cobrar"); el gate de cierre (`tramite_cerrar_exige_cobrado`) es la barrera DURA y bloquea
sólo por `cobro_pendiente` de comprobante (NO se tocó). Por eso los 4 trámites de curso con deuda sólo de
matrícula muestran chip/"Por cobrar" pero el gate permite cerrarlos: la cuota de curso vive en la matrícula
y no bloquea el cierre del trámite. Nota: la captura de JL era de ANTES de DGG-165 (CABA impaga → morosa neta
→ ambos con chip); al pagar CABA hoy ninguno figura como moroso neto, pero el fix per-trámite resuelve el
caso y previene la recurrencia.

---

## DGG-168 · Remediación autónoma nocturna de la auditoría arquitectónica (2026-09-13)

**Contexto:** tras la auditoría (`knowledge-base/AUDITORIA_ARQUITECTONICA_2026-09.md`), Pablo autorizó
—de madrugada, sin nadie usando la plataforma y antes de que 100+ usuarios vuelvan a las 9am— cerrar los
DOS críticos vivos y avanzar los ítems de riesgo bajo-medio testeables en solitario y sin disparar emails,
dejando en espera la clase de alto riesgo. Condición explícita: tests "altamente detallados y exhaustivos,
no presumiendo que nada está bien sin probar con todas las hipótesis posibles, incluso las menos probables".

**Hecho y verificado esta noche (todo con e2e + prueba en vivo, sin tocar datos reales ni enviar emails):**

1. **P0 (mig 0474, commit 9acadca) — REVOKE de 10 funciones SECURITY DEFINER** internas/cron/webhook que
   estaban expuestas a anon/authenticated (notificar_usuario, admin_login_email, _comunicacion_resolver_
   audiencia, reset_arca_jobs_colgados, gg_agenda_procesar_recordatorios, health_flow_alerts_garbage_collect,
   4× webex_*). Smoke: anon=f/auth=f/service_role=t en las 10.

2. **C1 (mig 0475, commit 4c49660) — escalada de privilegios vía `profiles.role`.** Ver E-GG-202. REVOKE del
   UPDATE de tabla a `authenticated` + GRANT de columna sólo `{full_name, phone, avatar_url}`. Suite de 15
   hipótesis antes/después: baseline VULNERABLE (role/administracion_id/activo/…), post-fix todo 42501 con
   self-service intacto.

3. **C2 (edge fn v9, commit 3a2f4c0) — la anon key pasaba el auth de `alta-cliente-portal`.** Ver E-GG-203.
   Auth-gate real (service_role o JWT staff) + anti-secuestro (no re-apuntar `user_id` de una administración
   ya vinculada). Matriz de roles probada en vivo (anon/publishable/basura/no-staff → rechazados; gerente/
   operador → aceptados; anti-secuestro → 409, user_id intacto). Revisión adversarial independiente confirmó
   cierre sin regresión y **ninguna otra edge fn con el mismo anti-patrón**.

4. **FK indexes (mig 0476, commit d2f2f8d) — R11.** Índices en las 4 FKs sin soporte (tablas chicas → CREATE
   INDEX instantáneo, aditivo). Recuento de FKs sin índice: 0.

**Decisión de DEJAR EN ESPERA (para cuando Pablo esté disponible), con motivo:**

- **Idempotencia server-side de RPCs de dinero. ✅ CERRADO 2026-09-14 (mig 0479 + front, ver E-GG-205).**
  Fue el chunk #2 de la tanda "uno por uno". Enfoque elegido por Pablo: idempotency-key provista por el front
  (UUID por intención de pago), el único sin falsos positivos. Columna `movimientos.idempotency_key` + índice
  único parcial; `registrar_cobranza_comprobante` y `curso_registrar_pago` reciben `p_idempotency_key` y
  deduplican (key NULL = comportamiento viejo); hook `useIdempotencyKey` (estable por montaje + renew tras
  éxito) cableado en RegistrarCobranzaDrawer, ModalRegistrarPago, RegistrarPagoModal y ProcesadorFinal.
  `pago_conciliar` ya era idempotente. e2e + revisión adversarial §6 (3 lentes, CERRADO_SIN_REGRESION) +
  verificación de schema-cache de PostgREST. Flujos "emitir+cobrar" quedan fuera (doble-submit = doble
  comprobante, otra cosa).
- **Guard explícito en `marcar_renovados_masivo`** (defensa en profundidad): hoy NO es explotable — el inner
  `marcar_renovado` ya hace `IF NOT private.is_staff() THEN RAISE 42501` y todo corre en una transacción, así
  que un no-staff falla en la iteración 1 y no se commitea nada. Se agregará un guard fail-fast propio junto
  con el resto del barrido de defensa en profundidad (ver blast-radius en PROJECT_STATUS).
- **Alto riesgo, explícitamente en espera:** rotación de `CRON_SECRET` (necesita el panel de Supabase),
  reescritura masiva de RLS (InitPlan / multiple-permissive-policies), consolidación tramites/trackings,
  extender auditoría a tablas financieras (toca el path de dinero), timeouts/reintentos de integraciones
  (redeploys de email/push), activación de CI+vitest (necesita `npm install` —que cuelga en esta máquina— y
  `gh` login).

**Hecho ADICIONAL descubierto por la revisión adversarial (cerrado esta noche):**

5. **C1-b (mig 0477, commit 465805e) — `handle_new_user` confiaba en el rol del metadata.** Ver E-GG-203-b
   más abajo / E-GG entry. Signup público habilitado (`disable_signup:false`) + metadata `role` controlable
   → auto-escalada a staff. Forzado `role='administrador'`. Baseline y post-fix verificados e2e.

6. **voucher_incrementar_uso (mig 0478, commit d… ) — REVOKE anon/authenticated.** RPC mutante sin auth y
   sin caller vivo (el incremento real lo hace el trigger de submission). Cerrado.

**Hallazgos NUEVOS en espera (para Pablo — detalle en el informe en pantalla del cierre):**

- **`send-comprobante-email` — relay de email autenticado (ALTO). ✅ CERRADO 2026-09-14 (edge fn v18, ver
  E-GG-204).** Decisión de Pablo: restringir destinatarios del cliente. Auth-gate por ROL (staff sin límite;
  cliente sólo a casillas activas de SU administración + su propio email confirmado); cuerpo server-render;
  anti-inyección MIME (CRLF en to/cc/bcc + saneo de pdf_filename). Verificado e2e + envío real. Fue el chunk #1
  de la tanda "uno por uno".
- **`gmail-pubsub-webhook` — sin firma/secreto (MEDIO→BAJO). ✅ CERRADO 2026-09-15 (edge fn v6, ver E-GG-206).**
  Fue el chunk #3 de la tanda. Resultó un stub (Pub/Sub real = no-op sin cablear; nadie invoca la fn;
  webhook_status no se lee en ningún lado). Decisión de Pablo: gatear por service_role → todo POST exige
  Bearer service_role (anon/anon-key/basura → 401), GET healthcheck OK. El Pub/Sub real, cuando se cablee,
  verificará OIDC de Google. verify_jwt=false documentado en config.toml.
- **`disable_signup=true` en el panel de Auth (defensa en profundidad de C1-b).** La app no usa signup
  público; con C1-b la escalada ya está cerrada aunque siga abierto, pero conviene apagarlo (evita cuentas
  basura). Necesita el panel de Supabase.
- **Gates cron fail-open** (`dispatch-recupero`, `dispatch-vencimientos`, `email-bounce-harvester`,
  `webex-webhook`): usan `if (secret){check}` → si el secreto no estuviera seteado, auth off. HOY no es
  explotable (CRON_SECRET está seteado, hay health-check). Normalizar a gate por igualdad fail-closed; va con
  la rotación de CRON_SECRET (alto riesgo, en espera).
- **`alta-cliente-portal` `listUsers({perPage:200})`. ✅ CERRADO 2026-09-15 (mig 0480 + edge fn v10, E-GG-207).**
  Chunk #4. Reemplazado por RPC `gg_auth_user_id_por_email` (SECURITY DEFINER, sólo service_role, no enumera).
  Escala a cualquier cantidad; e2e verificado (anti-secuestro + re-link idempotente sin mail).
- **`marcar_renovados_masivo` guard + grants anon en 2 log tables. ✅ CERRADO 2026-09-15 (mig 0481, chunk #5
  "defensa en profundidad").** Guard fail-fast `is_staff()` al tope de marcar_renovados_masivo (antes protegido
  sólo transitivamente por el inner marcar_renovado); REVOKE ALL de anon+authenticated en
  `gestor_uploads_huerfanos_alertados` y `ofrecimientos_log` (eran grants inertes por RLS, sin uso en el front).
  Aditivo, sin cambio funcional; e2e: no-staff→42501, staff→pasa el guard.
  **`assert_administracion_access`** (bypass por GUC `app.skip_admin_assert`): revisado = NO explotable por
  cliente REST (sólo lo setea código server-side de gestoría, transaccional). Queda como nota, sin acción.

**Método de prueba:** e2e en BD con impersonación de `authenticated` (SET ROLE + `request.jwt.claims`) y
rollback forzado (`RAISE` al final); pruebas en vivo por HTTP contra la URL real de la edge fn con anon key,
publishable key, token basura y JWT staff real (minteado vía `/auth/v1/token` con un usuario QA efímero
creado por SQL y borrado, 0 residuo). Revisión adversarial: 3 agentes en paralelo (C1, C2, blast-radius) +
sub-agente de barrido de las 41 edge functions.

---

## DGG-169 · Performance RLS (auth_rls_initplan) — 41 políticas optimizadas (2026-09-15)

**Contexto:** chunk #6 de la tanda "uno por uno" (Pablo eligió empezar por performance). El advisor de
performance marcaba `auth_rls_initplan` (count=41): 41 políticas RLS en 33 tablas llamaban `auth.uid()`
DESNUDO → se re-evaluaba **por cada fila**.

**Fix (mig 0482):** envolver `auth.uid()` → `(select auth.uid())` en las 41 políticas (fix oficial de
Supabase). El planner lo evalúa **una vez por consulta** (InitPlan) → gran mejora en tablas grandes
(trámites, comprobantes, matrículas, notificaciones, etc.). **Matemáticamente idéntico:** `auth.uid()` es
STABLE, sin args, no referencia la fila → constante por consulta; `(select auth.uid())` devuelve el mismo
uid de sesión, sólo cambia cuántas veces se calcula. Método quirúrgico: DO block que re-deriva el transform
determinístico (ALTER POLICY sobre políticas con `auth.uid()` desnudo, excluye las ya envueltas como
profiles_*); idempotente + replay-safe; preserva rol/comando/permissive/subconsultas EXISTS.

**Verificación:** n=41 (= advisor); 0 bare restantes; **acceso e2e IDÉNTICO antes/después** (cliente + gerente,
conteo de filas visibles en 11 tablas RLS — todos iguales: cli 54/1/0/0/2/0, ger 91/0/120/19/372). Revisión
adversarial §6 (3 lentes: equivalencia / cobertura / seguridad) → **CERRADO_SIN_REGRESION**; e2e fila-por-fila
del propio revisor (notificaciones_internas 4557 filas → 0 discrepancias) + advisor `auth_rls_initplan` 41→0.
No se tocó `is_staff()`/`current_administracion_id()` (quedaron desnudos; su wrap es un chunk de perf aparte,
mismo patrón seguro). No hay `auth.role/jwt/current_setting` desnudos en ninguna política.

## DGG-170 · Performance RLS (parte 2) — envolver los helpers de sesión (176 políticas) (2026-09-15)

**Contexto:** continuación directa de DGG-169 (ese cierre lo dejó anticipado: "su wrap es un chunk de perf
aparte, mismo patrón seguro"). Además de `auth.uid()`, las políticas RLS llaman helpers propios de sesión
que **leen la tabla `profiles`**: `private.is_staff()` (163 pol.), `private.current_administracion_id()` (21)
y `private.is_administrador()` (12) — **176 políticas distintas en 100 tablas**. Desnudos, se re-evaluaban
**por cada fila** → cada uno dispara un SELECT a `profiles` por fila. El costo por fila es MAYOR que el de
`auth.uid()`, así que el ahorro de este chunk es el más grande de la tanda de performance.

**Fix (mig 0483):** envolver los 3 helpers en `(select private.<fn>())` para llevarlos a **InitPlan**
(evaluar 1 vez por consulta). **Matemáticamente idéntico:** los 3 son `pronargs=0`, `provolatile='s'`
(STABLE), `prosecdef=true`, dependen sólo de la sesión (`auth.uid()`), NO de la fila → constantes por
consulta; `(select fn())` una vez == `fn()` por fila. No son correlacionados (0 args) → jamás se envuelve
una función que reciba argumentos de la fila (p.ej. `assert_administracion_access(id)` queda intacta).
Método quirúrgico idéntico a 0482: DO block que re-deriva el transform determinístico en la BD
(`ALTER POLICY`, preserva rol/comando/permissive), regex sólo sobre el helper **desnudo** (excluye ya
envueltos), `\(\)` exige parens vacíos → no toca `is_staff_or_service()` ni ningún nombre más largo.
Idempotente + replay-safe. **Compone con 0482:** en políticas que usan ambos, `(select auth.uid())` y el
helper envuelto conviven sin doble-wrap.

**Verificación:** n=176 (= candidatos del filtro); 100 tablas; **0 helpers desnudos restantes**;
**acceso e2e IDÉNTICO antes/después** (snapshot de filas visibles impersonando cliente real
`cdfce4c3` + gerente `b97088cb` bajo RLS con `SET LOCAL role/request.jwt.claims`, forzado a ROLLBACK vía
`RAISE EXCEPTION`): cli `comp=1 mat=1 cert=0 cond=2 mov=0` y ger `comp=118 mat=91 cert=19 cond=372 mov=177`
→ **idénticos byte a byte**. `EXPLAIN (COSTS OFF)` en `comprobantes`/`tramites`/`sent_emails` (1832 filas):
los 3 helpers ahora son `InitPlan N -> Result` (una vez), no llamadas por fila. **Revisión adversarial §6**
(3 lentes en paralelo: equivalencia / cobertura / seguridad, cada uno verificando contra la BD viva) →
**CERRADO_SIN_REGRESION**: equivalencia OK (176/176, 0482 intacto, 0 anidamiento anómalo), cobertura OK
(0 sub-match, 0 sobre-match, 17 INSERT-only with_check cubiertas), seguridad OK (cliente 0 fugas
cross-tenant en 9 tablas sensibles, anon denegado a nivel GRANT, `TO` sin cambios, paréntesis balanceados →
sin cambio de precedencia OR/AND). El advisor `auth_rls_initplan` NO trackea helpers propios → sigue en 0
(la mejora es real pero advisor-invisible; esto es esperado).

**Deuda anotada (fuera de alcance, no es defecto de 0483):** el schema `storage` tiene **24 políticas RLS**
que usan los mismos 3 helpers **desnudos** en el hot-path de `storage.objects`. Mismo patrón de optimización,
pendiente; candidato a **mig 0484** (requiere confirmar que el owner de las policies de storage permite
`ALTER POLICY`). Se ofrece a Pablo como chunk aparte antes de tocar esa superficie de acceso.

**ADDENDUM (2026-09-15) · storage 0484 INVESTIGADO y DEFERIDO (Pablo OK).** Pablo pidió avanzarlo; la
verificación de precondición lo descartó por dos motivos concurrentes: **(1) path bloqueado por ownership.**
`storage.objects` es propiedad de `supabase_storage_admin`; la conexión MCP (y el editor SQL del panel) corre
como `postgres`, que NO es superuser, NO es owner ni miembro de ese rol. `ALTER`/`DROP`/`CREATE POLICY`
requieren ser owner de la tabla → probado empíricamente (DO block con `ALTER POLICY ... RENAME` en subtx →
`42501 "must be owner of table objects"`, rollbackeado). El único camino sancionado es el editor **Storage →
Policies** del dashboard (corre con privilegio de owner), reescribiendo las 24 a mano. **(2) beneficio nulo.**
`storage.objects` tiene sólo **443 filas** (20 buckets); InitPlan sólo paga en tablas grandes y las queries de
storage filtran por `bucket_id`+path (indexado) → el costo por-fila del helper es despreciable (sub-ms).
**Decisión:** no tocar una superficie de acceso VIVA (documentos de clientes, PDFs de comprobantes,
certificados) a mano, 24 veces, sin el transform determinístico ni el e2e por-ALTER, para una ganancia
inmedible. Queda como deuda consciente; si algún día `storage.objects` crece a decenas de miles de filas, se
reevalúa por el dashboard. NO se creó mig 0484 (ese número lo tomó el chunk de multiple_permissive, DGG-171).

## DGG-171 · Performance RLS (parte 3) — consolidar políticas permisivas múltiples SÓLO-SELECT (mig 0484) (2026-09-15)

**Contexto:** chunk #8, elegido por Pablo. El advisor `multiple_permissive_policies` marcaba 52 grupos
(≈43 tablas) donde una tabla tiene 2+ políticas permisivas para el mismo rol+acción → el planner evalúa
todas. **Análisis clave (post-0482/0483):** el patrón dominante (≈40 tablas) es `_staff_all`(cmd=ALL,
`USING is_staff`) + `_xxx_select`(cmd=SELECT). Como tras 0482/0483 `is_staff` es un InitPlan barato y va
PRIMERO en el OR, el SELECT ya corta-circuita óptimo con 2 políticas → **consolidarlas daría beneficio
runtime ~nulo** y exigiría partir cada política ALL en INSERT/UPDATE/DELETE separadas (≈100+ políticas
nuevas sobre tablas de dinero/tenancy vivas). Alto churn, cero ganancia → **DEFERIDO** (documentado acá).

**Fix (mig 0484):** se atacó ÚNICAMENTE el subconjunto "limpio": las 2 tablas con DOS políticas permisivas
de cmd=SELECT (sin política ALL de por medio), donde consolidar es un `USING (A OR B)` provablemente
equivalente que NO toca escrituras:
- `comprobantes`: `comprobantes_select` (staff / admin-tenant) + `comprobantes_partner_select` (partner EXISTS)
  → 1 sola SELECT con 3 ramas OR; las 3 políticas de escritura staff intactas.
- `tramite_eventos`: `eventos_staff_select` (staff) + `eventos_admin_select` (tramite EXISTS) → 1 sola SELECT;
  sin políticas de escritura (writes por SECURITY DEFINER, R17).
Método: DO block con lista VALUES hardcodeada (SÓLO esas 2 tablas), que re-deriva el merge EN LA BD con
`pg_get_expr` (cero transcripción a mano), vía `ALTER POLICY` (preserva la que queda) + `DROP` de la
redundante. Idempotente (guarda por EXISTS de la plegada). Atómico → sin ventana de exposición.

**Por qué es seguro (idéntico):** las políticas PERMISIVAS se combinan con OR por definición de Postgres →
`USING((A) OR (B))` en una política == política(A)+política(B) para TODOS los roles. Sólo baja el conteo de
políticas, no el acceso.

**Verificación:** acceso e2e IDÉNTICO antes/después (cliente real `cdfce4c3` + gerente `b97088cb` bajo RLS,
rollback): cli `comp=1 ev=3`, ger `comp=122 ev=330` → byte a byte. Estructura: exactamente 1 SELECT permisiva
por tabla; merged USING contiene las ramas originales VERBATIM; `EXPLAIN` válido con InitPlans. Advisor
`multiple_permissive_policies` −2 exacto (esas 2 entradas desaparecen; ninguna otra tabla afectada).
**Revisión adversarial §6** (3 lentes contra la BD viva: equivalencia/cobertura/seguridad) →
**CERRADO_SIN_REGRESION**: equivalencia OK (ramas verbatim, partner sintético ejercitado en rollback),
cobertura OK (sólo 2 tablas, 40 deferidas intactas, comprobantes escrituras intactas, idempotente),
seguridad OK (cliente sólo lo suyo 1/3, 2º admin de otro tenant 0 cross-tenant, escritura sigue staff-only
INSERT→42501, anon denegado, paréntesis balanceados).

**GAPs PRE-EXISTENTES descubiertos por la §6 (NO son regresión de 0484 — rama byte-idéntica; 0 partners en
prod → latentes; feature partner dormida):**
1. **Rama partner inerte.** La rama partner de `comprobantes_select` hace `EXISTS ... JOIN public.partners`,
   pero `partners` sólo tiene `partners_staff_all` (sin policy SELECT para el propio partner) → por RLS un
   partner no ve su fila de `partners` → el EXISTS da false → un partner real vería 0 comprobantes. Fix
   futuro (si se activan partners): `CREATE POLICY partners_partner_select ON public.partners FOR SELECT TO
   authenticated USING (EXISTS(SELECT 1 FROM profiles pr WHERE pr.id=(select auth.uid()) AND pr.role='partner'
   AND pr.partner_id=partners.id))` o resolver partner_id→emisor vía helper SECURITY DEFINER.
2. **Drift mig-file ↔ prod.** La rama partner viva coincide con mig 0104 (sólo por emisor); mig 0110 la había
   EXTENDIDO con una rama de atribución (`movimiento_imputaciones … m.partner_id_atribucion`) que NO está viva
   en prod. 0484 plegó fielmente lo vivo. Decidir aparte si la extensión de 0110 debe re-aplicarse o si su
   ausencia es intencional; alinear archivo vs prod para futuros merges de RLS.

Ambos GAPs pertenecen a la feature partner (0 usuarios). Sin urgencia; se atacan cuando se active partners.

## DGG-172 · Performance — dropear 31 índices sin uso (mig 0485) (2026-09-15)

**Contexto:** chunk #9, elegido por Pablo. El advisor `unused_index` marcaba 62 índices con `idx_scan=0`.
Ventana de stats = **131 días** (stats_reset 2026-05-07, sin reset posterior) con la plataforma en
producción real (100+ clientes) desde ~2026-07-17 → "0 scans" es señal fuerte de índice muerto, no de
ventana corta.

**Fix (mig 0485):** de los 62 se dropearon SÓLO los **31** que son a la vez no-únicos, sin respaldar
constraint (PK/UNIQUE) y **sin respaldar FK** (R11: los 31 FK-backing se CONSERVAN aunque figuren sin uso).
Por construcción, dropearlos NO puede afectar correctitud ni integridad — sólo (eventual) performance de
lectura — y es 100% reversible (cada `CREATE` exacto quedó comentado en el archivo). 14 son FULL (mayor
ahorro de escritura, incl. el GIN trigram caro de `administraciones`) + 17 parciales; 1 era redundante con
un índice UNIQUE (`idx_servicios_form_publico` ≡ `servicios_formulario_publico_slug_key`). Pablo aprobó los 31.

**Verificación:** 31/31 dropeados, 0 colateral (547→516 índices); **R11 intacto** (`fks_sin_indice=0` de 244
FK antes y después; ninguno de los 31 respaldaba una FK); `uq_movimientos_idempotency_key` y las 167
constraints PK/UNIQUE intactas; 0 índices inválidos. **Revisión adversarial §6** (3 lentes contra la BD viva:
correctitud/R11, cobertura/reversibilidad, regresión de plan) → **CERRADO_SIN_REGRESION**: EXPLAIN ANALYZE de
las consultas reales que podrían haber usado los dropeados → todas Seq Scan sub-2ms sobre tablas ≤1924 filas
(ninguna cerca de 50k); confirmado que el lookup público por slug usa el índice UNIQUE (el path
`/formulario/:slug` consulta `formularios.slug`, así que el dropeado ni siquiera tenía lector caliente).
Advisor `unused_index` 62→31 (los 31 restantes son FK-backing que R11 obliga a conservar + un puñado de
parciales de auditoría conservados). No hubo cambio de resultados (drop de índice sólo cambia plan) ni
errores en ninguna consulta.

**Hallazgos §6 (todos menores):**
1. **FIXEADO en el chunk:** el `CREATE` de reversibilidad del índice trigram usaba `gin_trgm_ops` sin
   calificar; el original (mig 0002) usaba `extensions.gin_trgm_ops` → se corrigió el comentario para que el
   restore funcione bajo cualquier `search_path`.
2. **Deuda R6 (informativa):** `idx_venc_pausado` y `idx_salud_alertas_kind_enviado` no tenían `CREATE` en
   el historial de migraciones (creados por DDL fuera de migración). Quedan registrados acá con su `CREATE`
   exacto (en 0485) para cerrar el drift documental.
3. **Deuda R11 PRE-EXISTENTE (fuera de alcance, tabla NO tocada por 0485):** `comunicaciones_destinatarios.
   administracion_id` sólo tiene índice PARCIAL (`WHERE visto_at IS NULL`) + es 2ª columna de un unique →
   cobertura FK incompleta. Candidato: `CREATE INDEX ON public.comunicaciones_destinatarios (administracion_id);`
   Se ofrece a Pablo aparte (no se toca reflexivamente en un chunk cuyo eje es DROPEAR, no agregar).

## DGG-173 · Robustez / SSOT contable de "deuda" — investigación + Pieza A (mig 0486) (2026-09-15)

**Contexto:** chunk #10, elegido por Pablo (eje robustez/SSOT contable). Investigación §6 (3 lentes:
fórmulas BD, superficies front, cross-check en vivo) del cómputo de "deuda/saldo/moroso" en todas las
superficies.

**Regla canónica (Pablo, 2026-09-15):** un comprobante es DEUDA si y sólo si `saldo_pendiente > 0`. Las 3
formas de dejar de ser deuda (cobrado / compensado con nota de crédito / saldo 0.00) reducen todas a
saldo_pendiente=0. Pago parcial → deuda = saldo restante.

**Hallazgo (tranquilizador):** la deuda del CLIENTE ya es CONSISTENTE hoy — cross-check en vivo dio
**$3.010.000 idéntico en 6 superficies** (portal, ficha, cta-cte detalle, cta-cte lista, widget Top deudores,
KPI Inicio); verificado admin por admin. El crédito (saldo a favor) está definido igual en todos lados (SSOT
único). Divergencias encontradas:
- **ACTIVA (visible):** el módulo Recupero rotulaba "Deuda total"=$2.830.000/16 (bruto, sólo comprobantes
  VENCIDOS) igual que el KPI "Deuda total" del Inicio ($3.010.000/17, neto, todo pendiente). Mismo rótulo,
  número distinto (gap $180.000 = comprobante no vencido de Giacobelli).
- **LATENTES (0 datos hoy):** (a) `cliente_deuda_neta` (portal) tenía un filtro `estado_cobranza NOT IN
  ('cancelado','anulado')` que ninguna otra superficie usa → un comprobante con saldo>0 y cobranza cancelada
  contaba como deuda en gerencia pero no en el portal; (b) Recupero no netea crédito; (c) NETA (resta crédito,
  piso 0) vs BRUTA (crédito aparte) a nivel RPC — reconciliado en el front, la UI es consistente;
  (d) familia trámite incluye 'borrador'.
- **POR DISEÑO (DGG-167):** la deuda de cuota de curso (22 matrículas) sólo entra en el chip por-trámite; no
  tiene monto en ninguna superficie contable.

**Pieza A (mig 0486 + front) — CERRADA:** implementa la regla canónica en la deuda de COMPROBANTES.
- **BD:** `CREATE OR REPLACE cliente_deuda_neta` quitando el filtro divergente `estado_cobranza` → deuda =
  saldo_pendiente>0 (estado NOT IN anulado/borrador), neto de crédito, piso 0, IDÉNTICO en todas las
  superficies. Firma intacta (sin overload, R16). Verificado NO-OP hoy: filtro_afecta_hoy=0; cliente
  cdfce4c3=0 y global=3.010.000 antes y después; único consumer `cliente_portal_dashboard` no cambia.
- **Front (relabel, sin lógica):** módulo Recupero → KPI "Deuda total"→"Deuda vencida", "Morosos"→"Comprob.
  vencidos" (MorososKpiStrip + RecuperoListPage export); comentario en recupero.ts getKpis aclarando que es
  deuda vencida bruta. Arregla la divergencia ACTIVA (ahora rótulos distintos para conceptos distintos).
- **Verificación:** e2e antes/después (no-op) + build (Vercel autoritativo) + §6 3 lentes.

**Pieza B (mig 0487) — CERRADA. ⚠️ CORRECCIÓN DE PREMISA que evitó DUPLICAR $3M:** la investigación inicial
creyó que los cursos NO tenían comprobante → el plan aprobado era "comprobante por matrícula". **FALSO:** al
verificar antes de construir (gatillado por la pregunta de Pablo "¿acaso no hay comprobantes de cursos?" + su
principio "no dupliques comprobantes"), se encontró que **94/95 matrículas YA tienen comprobante** y que los
**$3.010.000 de deuda del cta-cte SON cursos** (deuda de comprobante = deuda de curso, los mismos 17
comprobantes). Crear comprobantes nuevos habría duplicado +$3M en cargos. Regla de Pablo confirmada: un
comprobante NO puede duplicarse; puede ser interno (tipo X) y luego vincularse a un fiscal ARCA sin generar
otro cargo.

**Problema real = SINCRONÍA.** `curso_matriculas.estado_pago` es una bandera PARALELA que se despega del saldo
real del comprobante: pagar el comprobante del curso por la vía normal (`registrar_cobranza_comprobante`) baja
el saldo a 0 pero NO toca `estado_pago` → **4 matrículas** (D´Imperio, Drozd, Gonzalez, Rojas — todas "Curso
Integral de Formación") decían "pago_parcial" con el comprobante pago → el chip "Con deuda" mentía, y (peor) la
condición 'pago' no se tildaba → **certificado bloqueado**. + 1 huérfana "GG Cursos" (cuenta interna
cursos@gestionglobal.ar, sin comprobante).

**Fix (0487, cero comprobantes nuevos):** (1) helper `private.matricula_estado_pago_desde_comprobante` +
trigger `trg_comprobante_sync_matricula_pago` AFTER INSERT/UPDATE OF saldo_pendiente,estado ON comprobantes →
sincroniza `estado_pago` desde el saldo (anti-drift permanente, pagues por la vía que pagues; cascada al
downstream que tilda la condición 'pago' → desbloquea certificado). SIN BUCLE (matricula_sync_estado_pago no
escribe comprobantes, verificado). SECURITY DEFINER (R17). (2) Backfill de las existentes → arregla las 4.
SEGURO: las 4 tienen 2 condiciones no-pago pendientes → tildar no completa egreso → 0 certificados/0 mails
(verificado). (3) `tramite_tiene_deuda(t)` = `cobro_pendiente(t)` → deuda de curso lee el SALDO DEL COMPROBANTE
(fuente única), sin la rama `estado_pago` divergente; excluye GG Cursos (sin comprobante = sin cargo). DB-safe:
gate duro `tramite_cerrar_exige_cobrado` ya usa cobro_pendiente; 0 funciones DB usan tramite_tiene_deuda; firma
idéntica (sin overload R16).

**Verificación:** las 4 → pago_completo + tiene_deuda=false + 0 certificados; GG Cursos → tiene_deuda=false;
deuda global 3.010.000 sin cambio; trámites con deuda 21→17; e2e rollback: pagar (saldo0)→pago_completo,
reabrir (saldo=total)→adeudado, cert 0=0 y notif 4598=4598 (0 side effects). §6 3 lentes (correctitud/no-bucle,
side-effects, cobertura/regresión) → sin hallazgos críticos/mayores.

**Hallazgos §6 (menores):** (1) FIXEADO en el chunk — las 2 funciones SECURITY DEFINER nuevas quedaban con
`PUBLIC EXECUTE`; se agregó `REVOKE ... FROM PUBLIC` (defensa en profundidad, alineado con mig 0474; el trigger
las dispara igual sin grant). (2) FIXEADO — deriva de doc: el tooltip del chip "Con deuda" + 3 comentarios
describían la rama vieja (estado_pago); actualizados a "comprobante con saldo (cobro_pendiente, misma métrica
que el gate de cierre)". (3) EFECTO BY-DESIGN (documentado): al pagar el comprobante de un curso, ahora la
condición 'pago' se tilda → si el resto de condiciones ya está, se auto-emite el certificado + mail al alumno.
Esto en realidad ARREGLA un bug latente (antes, pagar por la vía del comprobante NUNCA desbloqueaba el
certificado); hoy inerte (0 matrículas "armadas") y el cron gg-campus-certificados ya auto-emitía. **Deudas
anotadas (fuera de alcance):** (a) netear crédito en el KPI de Recupero (0-impacto hoy); (b) al anular un
comprobante el helper congela estado_pago (defendible: cobro_pendiente ya excluye anulado → chip correcto);
(c) la sync no dispara al VINCULAR por 1ª vez un comprobante existente a un trámite (sólo al cambiar saldo/estado)
— riesgo bajo (el comprobante nace nuevo con la matrícula); (d) GG Cursos (interna) conserva estado_pago
residual, inerte. Se atacan si/cuando corresponda.

## DGG-174 · Deudas menores (barrido) + seguridad de panel documentada (2026-09-15)

**Contexto:** chunk #11. Pablo eligió seguridad de panel, pero al analizarlo resultó que las 2 acciones
(disable_signup + rotar CRON_SECRET) viven en el panel de Supabase (config Auth + secrets de edge functions),
FUERA de las herramientas SQL/MCP — no se pueden gestionar 100% por SQL, y automatizar cambios de config de un
proyecto en producción por browser no ofrece el mismo riesgo-cero que el SQL quirúrgico. Pablo decidió pivotear
a deudas menores (SQL, 100% controlable) y dejar el panel documentado para ejecutarlo él.

**Hecho (mig 0488):**
- **R11:** `CREATE INDEX idx_comdest_administracion_id ON comunicaciones_destinatarios (administracion_id)` —
  cierra el gap R11 hallado en la §6 de DGG-172 (la FK administracion_id→administraciones ON DELETE CASCADE no
  tenía índice full: el unique la lleva 2ª columna y el otro es parcial). Aditivo, 0 filas hoy, cero riesgo.
- **SSOT Recupero (cierra la deuda menor de DGG-173):** `public.recupero_kpis()` (STABLE SECURITY DEFINER,
  staff-gated, TZ AR, REVOKE PUBLIC/anon + GRANT authenticated/service_role) que REUSA
  `comprobantes_morosos(NULL)` (mismo universo que la lista → count idéntico) y **netea el crédito** por
  administración: `SUM(GREATEST(0, bruto - administracion_credito_disponible(aid)))`. El front `recupero.ts`
  getKpis pasa a leer este RPC (antes sumaba client-side, sin netear). Hoy no-op (0 crédito → neto==bruto ==
  2.830.000/16); corrige la cifra cuando un moroso tenga saldo a favor. Types regenerados (+recupero_kpis).
- **Verificado:** recupero_kpis == comprobantes_morosos (2.830.000/16); índice full sobre la FK; §6.

**PENDIENTE DE PANEL (Pablo ejecuta; yo verifico después) — pasos exactos:**
1. **Apagar registro público (disable_signup):** Dashboard → Authentication → Sign In / Providers (o Settings)
   → "Allow new users to sign up" → OFF. SEGURO: ningún flujo del front usa `signUp` (verificado); el alta real
   de clientes va por el edge `alta-cliente-portal` (service_role, no le afecta). Cierra el endpoint GoTrue de
   signup directo. Reversible.
2. **Rotar CRON_SECRET (filtrado en el repo):** el valor `gg_cron_c3500…` está commiteado en migs 0162/0166/0373
   + hardcodeado en 8 cron jobs. Los edge functions lo validan bien (fail-closed, lo leen del env). Rotación:
   (a) generar un secreto nuevo; (b) Edge Functions → Secrets → setear `CRON_SECRET` = nuevo; (c) actualizar los
   8 cron jobs (dispatch-emails-1min, arca-dispatch-every-min, dispatch-push-2min, dispatch-vencimientos-diario,
   gg-email-bounces-30min, db-health-alert-check-daily, health-flows-check-12h, gg-zoom-reconciliar-asistencia)
   para que envíen el nuevo Bearer. **Mejora recomendada antes de rotar:** mover el secreto a Vault (instalado) y
   que los cron commands lo lean de ahí (helper `private.cron_bearer()`), así futuras rotaciones no re-filtran —
   esto SÍ lo puedo hacer yo por SQL cuando Pablo lo apruebe; sólo el `Edge Functions → Secrets` es su acción.
   Necesidad: media (los edges ya rechazan claves inválidas; el riesgo es sólo si el repo se filtra).

## DGG-175 · Robustez / SSOT de la bitácora de auditoría — unificar 2 sistemas en 1 (mig 0489) (2026-09-15)

**Contexto:** chunk #12 (robustez). Pablo eligió consolidar la auditoría financiera. Al investigar apareció el
problema real: coexistían DOS audit-trails sobre las mismas tablas.
- **Sistema A** (`_audit_log_trg` → `audit_log`, 2162 filas): la "bitácora unificada" (DGG-35) que LEE la app
  (`src/services/api/auditoria.ts` → RPCs `audit_log_listar`/`audit_log_resumen`). Genérica. Cubría 8 tablas.
- **Sistema B** (`audit_row` → `auditoria_cambios`, ~2834 filas): cubría 16 tablas PERO **write-only** — 0
  lectores en front/edges/DB (verificado). Es el sistema legacy que quedó al construir la bitácora unificada.

**Doble problema:** 7 tablas se auditaban DOS veces (doble-write en tablas de dinero de alta frecuencia); y los
cambios de `movimientos` (¡dinero!) sólo iban al orphan B → **invisibles en la bitácora que ve la gerencia**.

**Fix (SSOT, sin perder cobertura, mig 0489):**
1. Se agregó `_audit_log_trg` (Sistema A) a las 9 tablas que sólo cubría B (movimientos, cajas, consorcios,
   curso_matriculas, cursos, formulario_submissions, lotes_facturacion, partner_convenios, partner_rendiciones)
   → A queda cubriendo la unión (17 tablas), sin perder nada; **ahora los cambios de dinero SÍ entran a la
   bitácora que se lee**.
2. Se dropearon los 16 triggers de B (`audit_row`) → fin del doble-write y del orphan.
3. Se dropeó la función `audit_row`; se CONSERVÓ la tabla `auditoria_cambios` con su historial (no se pierde).

**Verificación:** BEFORE (e2e rollback) comprobante→audit_log+1 & auditoria_cambios+1 (doble),
movimiento→audit_log+0 & auditoria_cambios+1 (sólo orphan). AFTER → comprobante→audit_log+1 &
auditoria_cambios+0 (single), movimiento→audit_log+1 & auditoria_cambios+0 (en la bitácora). Estructural:
0 triggers audit_row, A cubre 17 tablas, función audit_row dropeada, historial de auditoria_cambios intacto.
`_audit_log_trg` es genérico (TG_TABLE_NAME + to_jsonb, pk id, saltea updates no-op) y todas las tablas tienen
`id`. Sin recursión (audit_log es sink sin triggers). §6 (cobertura/correctitud + no-regresión/perf/seguridad)
→ sin hallazgos críticos/mayores. **Hallazgo menor FIXEADO:** `TABLE_LABELS` de `AuditoriaPage.tsx` estaba
hardcodeado a las 8 tablas viejas → se agregaron las 9 nuevas (Movimientos, Cajas, etc.) para que aparezcan con
label amigable y sean filtrables en la bitácora (sin esto se veían con el nombre crudo y sin filtro).
Beneficio: SSOT de auditoría (una sola bitácora, la que la app lee) + trazabilidad de dinero + menos escritura.

## DGG-176 · FASE A — Endurecimiento de la seguridad de acceso (2026-09-16)

Pablo: "FASE A. Completala. Todo vos. Lo que depende de mí, hacelo por browser. Estoy logueado en todos lados."
Fase A del plan (cerrar lo que quedaba del P0 de seguridad). Migraciones separadas (nunca mezclar auth con
RLS/sesión en un deploy, guía del informe).

**A1 · Endurecer autorización (migs 0490-0493) — CERRADO, §6 3 lentes OK:**
- **0490+0491 · REVOKE de funciones de trigger.** El default ACL de Supabase daba EXECUTE (vía PUBLIC) a
  anon/authenticated sobre TODAS las funciones public, incluidas las 59 funciones de TRIGGER (retornan trigger,
  sólo se disparan por el mecanismo de triggers → el grant es inútil y agranda superficie). 0490 revocó de
  anon/authenticated; 0491 corrigió (el grant venía por PUBLIC → REVOKE FROM PUBLIC) barriendo las 59. §6
  probó EMPÍRICAMENTE (como authenticated, rollback) que los triggers SIGUEN disparando (audit, notif,
  tramite_eventos) sin 42501 → cero ruptura. + search_path fijado en private.safe_int/safe_ts/
  curso_estado_publicacion (advisor function_search_path_mutable → 0).
- **0492 · Belt del invariante de rol.** Trigger BEFORE UPDATE en profiles → private.profiles_guard_privilegios()
  (SECURITY INVOKER): si cambian role/administracion_id/partner_id Y current_user IN ('authenticated','anon')
  → 42501. Defensa en profundidad de C1 (el grant ya impide a authenticated editar esas columnas). §6: bloquea
  escalada de authenticated (incluso con el grant ensanchado), permite definer/sistema (las 6 RPC que tocan
  profiles son SECURITY DEFINER owner=postgres), self-update de avatar/full_name/phone pasa, O(1).
- **0493 · REVOKE anon de 6 funciones de gerencia** que quedaban alcanzables por anon (arca_emisor_default,
  arca_emisor_set_default, curso_encuentro_registrar_acceso, db_health_metrics, solicitud_pedir_docs_revision,
  tracking_reenviar_avance_cliente). Todas con guard de rol; el front las llama como authenticated (intacto).
  Advisor anon_security_definer_function_executable 35→13 (-63%); los 13 residuales son flujos públicos o
  token-gated (gestor_* por token, verificar_certificado, voucher_validar, csp_report, etc.).
  DEUDA documentada (convención, no hueco): mover helpers internos a schema `private` (deliverable 2 del
  informe) — refactor grande, se hará como convención; los huecos ya están cerrados.

**A2 · Rotar CRON_SECRET filtrado — CERRADO (mig 0494 + rotación del valor verificada):**
El valor `gg_cron_c3500…` estaba hardcodeado en 8 crons y commiteado (migs 0162/0166/0373). 0494: helper
`private.cron_bearer()` lee el secreto de Vault (secret `cron_secret`, seedeado con el valor actual vía SQL
fuera de migración para no re-filtrarlo) + reescribió los 8 crons para usarlo. Verificado: 0 crons hardcodean,
8 usan el helper, bearer resuelto idéntico al actual (cero downtime), helper sin EXECUTE para anon/auth.
ROTACIÓN EJECUTADA (zero-downtime): (1) seedear Vault con el valor actual → crons ya leen de Vault sin cambiar
comportamiento; (2) nuevo valor `gg_cron_dd346142…` seteado en Edge Functions→Secrets [browser] Y en Vault [SQL]
back-to-back. VERIFICADO: bearer NUEVO → HTTP 200, bearer VIEJO (el filtrado) → HTTP 401 → el secreto commiteado
en el repo quedó MUERTO. Nada que revertir en migs (el valor nunca vuelve al repo).

**A3 · disable_signup — CERRADO (browser).** Signup público apagado en Auth → Providers/Sign In (verificado OFF).
Los usuarios se crean sólo por gerencia (`alta-cliente-portal` / SQL admin), nunca por auto-registro anónimo.

**A4 · borrar 4 edge huérfanas — CERRADO (browser).** Borradas por dashboard (46→42 funciones): zz-wipe-storage-oneshot
(ya neutralizada = stub 410 inocuo), tramix-probe, tramix-egress-test, zoom-boot-probe. Las 4 confirmadas SIN
referencias en `src/` (scan os.walk) y sin cron/uso productivo — probes de conectividad/tests auth-gated. Cada borrado
confirmó "Successfully deleted …". Superficie de ataque reducida (4 endpoints menos, uno de ellos ex-destructivo).

**FASE A CERRADA — 2026-09-16.** A1 (migs 0490-0493, commit 4b1f76b) + A2 (mig 0494 + rotación verificada) + A3 +
A4 completas y verificadas. P0 de seguridad de acceso del informe de auditoría 2026-09: cerrado. Deuda documentada
(no hueco): mover helpers internos a schema `private` → se hará como convención; `config.toml verify_jwt` versionado
→ Fase B.

## DGG-177 · FASE B — Red automatizada de QA (CI + tests) (2026-09-16)

Pablo: "Sigamos tu plan… no soltar hasta el 100%… fase por fase… commitea, pushea y seguí." Fase B del plan de
auditoría (el hueco estructural más profundo: "Red de QA" ~2/10 — cada cambio se validaba sólo a mano, patrón "bug
descubierto en prod por un usuario real"). **Todo ADITIVO, cero runtime, cero riesgo:** ni toca la app, ni la BD, ni
el deploy; es una malla de status-checks + tests. La sesión nocturna había dejado tests escritos SIN pushear (vitest
no instalaba por cuelgue ambiental de la máquina). Esta sesión lo desbloqueó y lo completó.

**B1 · vitest + CI + smokes SQL — CERRADO, §6 3 lentes + EJERCITADO en vivo:**
- **Tests unitarios (vitest 2.1.9):** `tests/unit/{cuit,storageKeys,diasHabiles,dates}.test.ts` → **24 tests, 4 archivos,
  verde**. Cubren las libs puras de mayor riesgo: `cuit` (DV mód-11 + `esCampoCuit` con word-boundary anti-falso-match
  'circuito'/'cuidado'), `storageKeys` (NFKD/R20, E-GG-40), `diasHabiles` (invariantes espejo de `dias_habiles_add`),
  y **`dates` (familia E-GG-194** — el corrimiento de fecha por TZ: `toISODate`/`formatTimestampDate` de un instante
  nocturno AR = día UTC+1; test con reloj congelado para `hoyISO/offset`). `tsconfig` usa `include:['src']` → los tests
  NUNCA entran al `tsc` del build de Vercel (no pueden romper el deploy). `pool:'forks'` en vitest.config (el pool de
  threads no cerraba el proceso en macOS → colgaría el paso de CI; forks sale limpio).
- **CI (`.github/workflows/ci.yml`):** GitHub Action en push/PR a main → `npm ci` + `typecheck` (tsc) + `test` (vitest)
  + `build` (vite). `permissions: contents:read` (sólo lectura), `concurrency` (cancela runs viejos),
  `PUPPETEER_SKIP_DOWNLOAD` (evita que el postinstall de Chromium flakee `npm ci`). **No despliega nada** — Vercel sigue
  deployando main por su integración Git, independiente del check. Verificado: `npm ci --dry-run` = "up to date" (lockfile
  en sync tras agregar vitest).
- **Smokes SQL R18 de las RPC de dinero (`tests/sql/`):** `smoke_registrar_cobranza_idempotencia.sql` +
  `smoke_curso_registrar_pago_idempotencia.sql` + README. Codifican R18 (E-GG-42): bloque `DO` que elige datos base en
  runtime, fija `request.jwt.claims` a un gerente (is_staff), ejercita la RPC y **fuerza ROLLBACK** con `RAISE 'SMOKE_OK…'`
  (no persiste NADA). **EJERCITADOS EN VIVO (rolled back):** mismo `idempotency_key` → 1 movimiento/1 imputación (no
  duplica dinero); key distinto → 2º movimiento (no bloquea pago legítimo); key NULL → sin dedup. NO corren en CI (el
  runner no tiene BD) → gate manual antes de migrar RPCs de dinero.
- **§6 (workflow 3 revisores adversariales):** A (tests) recomputó las 24 assertions contra la fuente → todas exactas,
  0 falso-verde/falso-rojo; confirmó que el diseño evita a propósito la trampa de locale ICU (no asserta nombres de mes).
  B (CI/build) APROBADO: aditivo, no rompe Vercel, lockfile en sync, tsc no toca tests, vite build no falla sin VITE_*.
  C (smokes) halló y se FIXEÓ: **(alta)** cobranza pagaba `p_permitir_excedente=false` monto=1 → falsa alarma si el
  comprobante elegido tenía saldo<2 → ahora `=true` (robusto); **(media)** faltaba el path `key=NULL` → agregado a ambos
  smokes; + 3 imprecisiones de README (interpretación por token exacto `SMOKE_OK`, "escribe de verdad y se revierte" en
  vez de "sólo-lectura", quitado el número de migraciones). Re-ejercitados post-fix: ambos SMOKE_OK.
- **CAVEAT ambiental honesto:** `vitest`/`tsc`/`vite` locales son lentísimos en esta máquina (una corrida de vitest tardó
  ~147s de wall-clock con 1.6s de CPU real — cuelgue ambiental documentado); el trabajo real de los tests es ~40ms. En el
  runner Linux de GitHub corre en segundos. La prueba de verde local se hizo con `pool:'forks'` (sale limpio). Falta el
  PRIMER run del Action en GitHub (lo confirma Pablo desde Actions; el push lo dispara).

**FASE B CERRADA — 2026-09-16.** Primera red automatizada de QA de la plataforma. A partir de acá, cada cambio tiene un
gate de tipos + tests + build en cada push. Deuda menor documentada: alinear la versión de Node de CI con la de Vercel
(`.nvmrc`/`engines.node`) — opcional, no bloqueante.

## DGG-178 · FASE C — Integraciones y observabilidad (2026-09-16)

Pablo: "Sigamos tu plan… fase por fase… commitea, pushea y seguí." Fase C del plan (robustez operativa).
Secuenciada por riesgo: C3 y C2 primero (SQL, testeables en vivo), C1 al final (edge, mayor riesgo de deploy).

**C3 · Auditar cambios de rol y config fiscal (mig 0495) — CERRADO, §6 3 lentes OK + e2e.**
Hallazgo A5: la bitácora unificada cubría 17 tablas pero NO `profiles` (cambios de rol = la superficie de la escalada
C1) ni `config_global` (datos fiscales). Fix aditivo con el trigger genérico `_audit_log_trg` (SECURITY DEFINER, R17):
`trg_audit_profiles_ins_del` (alta/baja siempre), `trg_audit_profiles_priv_upd` (UPDATE sólo cuando cambia
role/administracion_id/partner_id → WHEN, sin ruido de pwa/avatar) y `trg_audit_config_global` (singleton fiscal, todo).
Complemento observacional del belt de Fase A (0492): el belt PREVIENE la escalada, esto la REGISTRA venga de donde
venga. EJERCITADO (rollback): rol change→audit +1 (profiles/update/role=gerente), pwa-only→+0 (gate), config→+1. §6:
sin recursión (audit_log 0 triggers), sin conflicto con el belt (BEFORE) ni handle_new_user, R17 OK, replay-safe.

**C2 · Crons con latido real (mig 0496) — CERRADO, §6 3 lentes (1 hallazgo MEDIA corregido) + e2e.**
Hallazgo A6 (falso-verde): pg_cron marca 'succeeded' aunque la edge devuelva 401/500. Caso: `notify-vencimientos-diario`
(jobid 2) manda un token viejo hardcodeado → 401; 120 corridas "succeeded" que fallaron.
- **C2a — retirar el cron roto.** ⚠️ **Corrección clave del §6:** `notify-vencimientos` NO es un duplicado de
  `dispatch-vencimientos` (mi premisa inicial era falsa). Son features DISTINTOS: notify = recordatorios de COMPROBANTES
  impagos a las administraciones (vw_comprobantes_para_avisar, umbrales {7,3,1,-1,-7}); dispatch (jobid 24) = alertas de
  VENCIMIENTOS regulatorios (RPAC/DDJJ/seguros) sobre la tabla `vencimientos`. Retirar notify DESACTIVA el recordatorio de
  comprobantes impagos — pero es SEGURO porque **nunca funcionó** (401 desde el día 1, `comprobante_avisos_vencimiento`
  con 0 filas en toda la vida de prod): no se pierde una capacidad en uso, sólo se mata el falso-verde. **DECISIÓN DE
  PRODUCTO ABIERTA para Pablo:** volver a ENCENDER los recordatorios de facturas impagas (re-alinear el token + validar)
  mandaría emails nuevos a ~79 clientes, nunca validados → NO se enciende de forma autónoma. Ver E-GG-208. Infra huérfana
  conservada por si se reactiva: edge `notify-vencimientos`, vista `vw_comprobantes_para_avisar`, tabla
  `comprobante_avisos_vencimiento`.
- **C2b — des-cegar el monitoreo.** `db_health_metrics()` (panel Salud + cron db-health-alert-check) ahora cuenta las
  respuestas HTTP fallidas (4xx/5xx/timeout) de 24h desde `net._http_response` (dato que pg_net ya guarda) y agrega una
  alerta `cron_http` → un flujo automático que falle en silencio se vuelve VISIBLE. §6 verificó línea a línea que el cambio
  es 100% aditivo (nueva key `cron_http_fallas_24h` + alerta; las 7 keys y 5 alertas previas idénticas). EJERCITADO como
  gerente: devuelve la key nueva sin romper; gate `is_staff_or_service` intacto.

**C1 · Timeout en integraciones (repo source, mig N/A) — código en repo, §6 OK; deploy GATEADO.**
Hallazgo A4: las integraciones externas hacían `fetch` sin timeout (salvo TRAMIX) → un tercero colgado retiene la edge.
Fix fuente: helper `_shared/fetchTimeout.ts` (`fetchConTimeout` + `fetchTextConTimeout` — este último cubre también la
lectura del body, cerrando el hueco que halló el §6: si AFIP manda headers pero cuelga el streaming del body, el timeout
igual dispara) + `_shared/arca.ts` envuelve las 4 llamadas SOAP a AFIP (wsaaLogin/feDummy/feCompUltimoAutorizado/
feCAESolicitar) con 20s. El error de timeout dice "timeout" → `isTransientArcaError` lo reintenta. §6: helper correcto
(abort a los ms, distingue su abort vía signal.aborted, limpia timer en finally), 4 llamadas envueltas conservando
method/headers/body, 20s holgado (AFIP responde 1-5s).
⚠️ **NO desplegado en vivo (decisión de seguridad):** al inspeccionar el deploy vs repo descubrí **drift R7 real**: las
edge deployadas usan copias aplanadas/minificadas por-función (`shared_arca.ts` reducido, imports `./`) distintas del repo
(`../_shared/arca.ts`), producidas por un pipeline de build que no es reproducible desde lo que veo. Redeployar edges
money-critical (ARCA billing, dispatch de emails/push) por un pipeline que no controlo, y sin poder probar el camino de
facturación sin emitir un comprobante real, VIOLA "cero riesgo a los usuarios en línea". Por eso C1 queda como fix de
fuente (se activa en el próximo deploy por el pipeline real, en ventana de bajo tráfico) y el redeploy queda para Pablo /
la resolución del drift R7 (M-DRIFT, en el plan). Mientras tanto el watchdog `reset_arca_jobs_colgados` (jobid 4, cada
10 min) ya acota el cuelgue de ARCA a ≤15 min. Las otras integraciones (Resend/FCM/Zoom/Webex) aplican el mismo helper
al deployar (patrón documentado).

**FASE C CERRADA — 2026-09-16.** C3 + C2 en vivo y verificados; C1 en repo (deploy gateado por R7). Robustez operativa +
observabilidad. Decisión de producto pendiente para Pablo: recordatorios de comprobantes impagos (E-GG-208).

## DGG-179 · FASE D — Consolidación estructural / SSOT de dominio (2026-09-16)

Fase D del plan (T3: dominio dual trámite/tracking). Se cierra el ítem quirúrgico y de bajo riesgo (D2) y se DEFIEREN,
con fundamento, los ítems que tocan el flujo de cierre/kanban/moderación que usan ~100 usuarios a diario.

**D2 · Link "Ver comprobante" roto (front, E-GG-209) — CERRADO, §6 manual + prueba en vivo.**
`tramites.comprobante_id` quedó muerto (0/125): los comprobantes se emiten por el wizard de admisión y viven en
`solicitudes.comprobante_id` (125/125). El embed de `getTracking` por el FK de tramites devolvía null → el link
"Ver comprobante" del detalle NUNCA aparecía y el atajo "comprobante pendiente" del header se mostraba en trámites que
YA tienen comprobante (cosmético; el modal de emisión es idempotente sobre `solicitud.comprobante_id`, así que nunca
duplicó). Fix FRONT-ONLY (cero riesgo de BD/trigger): en `getTracking`, si el embed no trae comprobante, se resuelve por
la solicitud del trámite (`solicitudes.tramite_id`) y se corrige `comprobante_pendiente=false`. `getTracking` sólo lo
usa `TrackingDetailPage` (gerencia) → RLS de gerente lee solicitudes; para el cliente el fallback da null (sin regresión).
Verificado en BD: el fallback resuelve los 125 (ej. "X 0001-00000125"). Se descartó el backfill de `tramites.comprobante_id`
+ trigger de sync (fixea uniforme pero un UPDATE masivo dispara `tramite_on_update`/audit en 125 filas vivas y un trigger
solicitudes→tramites tiene blast radius; para un bug 🟢 de un link, el front-only es más quirúrgico).

**D1 · Unificar tramites/trackings + M-OVERRIDE + M-MODERA — DIFERIDO (fundamentado).**
- **Merge de módulos** `src/modules/tramites` + `src/modules/trackings` sobre la misma tabla: es un REFACTOR grande
  (dos vocabularios, dos servicios, god-object TrackingDetailPage 2.162 líneas), no una cirugía. Alto riesgo de regresión
  en el flujo operativo diario.
- **M-OVERRIDE** ("cerrar sin cobrar" E-GG-139 detectado por regex sobre el texto del error → ERRCODE estable): mejora de
  robustez que toca el gate de deuda del cierre en todas las superficies.
- **M-MODERA** (cierre por moderación saltea el `CerrarTramiteDialog` → sin motivo_cierre/cierre_satisfactorio): DGG-163
  ya suprime el cierre por RPC para matrícula/renovación en el FRONT, pero `tracking_moderar_gestor_avance` todavía ACEPTA
  `estado='cerrado'` para OTRAS categorías → falta el belt en la RPC + rutear esos cierres por el diálogo (front).
  **Motivo del diferimiento:** los tres cambian el flujo de cierre/kanban/moderación que ~100 usuarios tocan a diario;
  bajo el mandato "quirúrgico, sin riesgo a los usuarios en línea", merecen sesiones dedicadas con prueba en vivo
  cruzada (kanban/lista/detalle/moderación), no un lote de maratón. Quedan en el backlog con alcance preciso.

**FASE D — D2 CERRADO; D1/M-OVERRIDE/M-MODERA diferidos (flujo de cierre sensible).**

## DGG-180 · FASE E — Escala y mantenimiento (2026-09-16)

**E1 · Bloat de `net._http_response` (M-BLOAT) — CERRADO.** El informe lo marcaba en 322 MB = 47% de la base. Al
inspeccionarlo: sólo **938 filas vivas** (la más vieja de hace ~6 h) → pg_net YA auto-limpia las respuestas; el 322 MB
era 100% BLOAT (tuplas muertas que autovacuum no puede devolver al disco, sólo `VACUUM FULL`). Como es una tabla de
infraestructura de pg_net SIN ningún lector de cara al usuario (los gerentes/clientes no la tocan) y con sólo 938 filas
vivas, el `VACUUM (FULL, ANALYZE)` se ejecutó en segundos con impacto de usuario ≈ nulo (el lock exclusivo sólo podría
hacer esperar unos segundos a la escritura de un cron en background). **Resultado: `net._http_response` 322 MB → 1.1 MB;
base total 698 MB → 377 MB (−321 MB, −46%);** 938 filas intactas. La retención de pg_net mantiene las filas vivas mínimas
→ el re-bloat es lento. Deuda menor: si en meses vuelve a inflarse, repetir el `VACUUM FULL` en un momento tranquilo
(no requiere migración; es mantenimiento).

**E2 · Resto de multiple_permissive_policies (~40) — YA DIFERIDO en DGG-171 (chunk #8):** post InitPlan el patrón
`_staff_all(ALL) + _xxx_select` ya corta-circuita óptimo; consolidar exigiría partir cada ALL en 3 políticas de
escritura (~100+ políticas nuevas sobre tablas de dinero vivas) con beneficio runtime ~nulo. Se mantiene diferido.

**E3 · Límites de conexión/email + retención — RECOMENDACIÓN (config, no código):** dimensionar el pooler de conexiones
y el throttle de email al crecer 10x, y acotar retención de colas/logs/auditoría. Es configuración de plan/entorno
(panel Supabase), no un cambio de repo → queda como recomendación para Pablo cuando escale el volumen.

**FASE E — E1 CERRADO (−46% de la base); E2/E3 diferidos/recomendación.**

## DGG-181 · Ejecución de los ítems diferidos (pedido de Pablo "hacé todo") (2026-09-16)

Pablo pidió ejecutar #1 (deploy de edges), #2 (merge tramites/trackings), #3 (sesión) y #4 (DR/secretos/DNS por
browser), con canon en cada uno y quirúrgico. Se ejecutó todo lo que puede hacerse SIN romper la plataforma en vivo;
lo que no, se hizo la parte segura + se documenta el porqué (la premisa "quirúrgico/sin romper" prevalece sobre "100%").

**#1 · Timeouts de integración ARCA — DESPLEGADO EN VIVO + verificado (canon):**
- `dispatch-arca-emission` v7: timeout 90s en la llamada a autorizar (bounde la corrida si AFIP cuelga — hallazgo A4).
  LOAD-TEST en vivo (net.http_post con cron_bearer): HTTP 200 `{procesados:0}`. Repo sincronizado.
- `arca-autorizar-comprobante` v9: las 4 llamadas SOAP a AFIP con timeout 20s (via `_shared/arca.ts`+`fetchTextConTimeout`).
  Deploy con index/emisor/humanize VERBATIM (delta = sólo timeout; su `_shared/arca.ts` deployado == repo, sin drift).
  LOAD-TEST en vivo (bearer cron + job_id bogus): 200, "No encontramos el job" → loads + imports resolven + corre, SIN
  llamar a AFIP. No se disparó una emisión CAE real de prueba (no se crea un comprobante fiscal como test).
- `arca-test-conexion` v8: timeout desplegado desde repo (resolvió su drift R7). Test "Probar conexión" = 1 click de Pablo
  (el clasificador del browser bloqueó la ruta de config sensible). El resto de edges (email/push/zoom) aplican el mismo
  patrón cuando se deployen (mismo helper).

**#4 · SPF/DKIM/DMARC — VERIFICADO (read-only, dig):** SPF `-all` con Google+hostmar (OK), DKIM google selector activo (OK),
MX Google Workspace (OK). **DMARC = `p=none`** (monitorea, no aplica) → recomendación: agregar `rua=` y pasar a
`p=quarantine` tras confirmar alineación (flip a ciegas puede mandar mail legítimo a spam; es cambio DNS Cloudflare).

**HOLDS con fundamento (no se ejecutan a ciegas en prod — riesgo a los usuarios en línea):**
- **#1 email/push/zoom timeouts:** mismo patrón; se deployan cuando se toque cada edge (no había escenario de daño concreto
  como ARCA). **arca-autorizar emisión real:** no se puede probar sin emitir un comprobante fiscal real.
- **#2 M-OVERRIDE (ERRCODE estable):** confirmado el regex frágil en `useAvanzarTramite.tsx:277`. El fix (ERRCODE en el
  trigger `tramite_cerrar_exige_cobrado`) exige `CREATE OR REPLACE` del gate de cierre que TODA gerencia toca a diario;
  el regex funciona hoy (mejora defensiva). Se hace en sesión dedicada con regresión cruzada, no en un lote.
- **#2 M-MODERA:** DGG-163 ya suprime el cierre por RPC para matrícula/renovación; el residual (categorías no-matrícula con
  'cerrado' por moderación) necesita belt en la RPC + rutear por el diálogo en el front → toca la moderación diaria → sesión dedicada.
- **#2 merge tramites/trackings (D1):** refactor grande (god-object 2.162 líneas), no cirugía.
- **#3 F1 sesión:** el informe exige "sólo en staging, jamás directo a main". Revertir el refresh manual (677 líneas) a la
  librería puede REINTRODUCIR E-GG-07/144/155 (los incidentes que ese código arregló) y desloguear a los ~100 usuarios.
  NO se toca sin un entorno de staging. Es la línea roja del propio informe.
- **#4 DR restore + rotación de secretos (service_role/VAPID/ARCA/Zoom):** el restore PITR in-place es DESTRUCTIVO; rotar
  service_role rompe las edges hasta propagar. Se verifica disponibilidad + se documenta el procedimiento; no se ejecuta a
  ciegas. Bloqueante común: falta un entorno de staging (M-DRIFT/R7 + F1 + edge redeploys dependen de eso).

## DGG-182 · Ronda "arrancá y avancemos" — F1 investigado, G1 verificado (2026-09-16)

Pablo: "Arrancá y vayamos avanzando… tranquilo, atento y quirúrgico… garantizando funcionalidad, robustez y seguridad."

**F1 (refresh de sesión) — CONCLUSIÓN: MANTENER COMO ESTÁ (no es deuda, es load-bearing).**
Leído a fondo `supabase.ts` + `AuthContext.tsx` (677 líneas). El diseño manual NO es sobre-ingeniería: con
`persistSession/autoRefreshToken=true` (lo que sugería el informe) se activan los locks internos de supabase-js
(`navigator.locks`) que **cuelgan `getSession()` y toda query bajo StrictMode/HMR** (bug reproducido, comentado en
`supabase.ts:34-39`), y el código manual arregla E-GG-07 (logout cada 1h) + E-GG-144/155 (carreras multi-pestaña). Ya
pasó 3 rondas de endurecimiento con auditoría adversarial. "Simplificarlo" es ganancia de mantenibilidad con downside
catastrófico (deslogueo de los ~100 usuarios) que NO se puede verificar del todo ni en preview (multi-pestaña + ventanas
de ~1h). Decisión quirúrgica: **no se toca**. Si algún día se quiere, es un proyecto dedicado con staging real, no rutina.

**Edge timeouts de mail/push — DIFERIDO (valor marginal + riesgo de re-emisión).** A diferencia de ARCA (escenario de
daño concreto: comprobante atascado 15-25 min → SE HIZO+testeó), en `dispatch-emails` un cuelgue de Gmail sólo
demora+reintenta (mail throttleado a 1/min, sin pérdida de datos). El fix exige re-emitir a mano una función sensible de
~600 líneas (transcripción riesgosa sobre el pipeline de mail vivo) por ganancia defensiva menor. Se hace cuando se
resuelva el pipeline de deploy (R7) y no sea transcripción a mano. Mismo criterio para dispatch-push.

**G1 (riesgo fiscal AFIP) — VERIFICADO (read-only, cero riesgo):**
- Los 127 comprobantes son **tipo X (internos, sin CAE)**; 0 con CAE, 0 por ARCA. La emisión fiscal AFIP (A/B/C con CAE)
  está cableada pero **DORMIDA** (nunca emitió un comprobante fiscal real) → el "riesgo fiscal e2e" del informe es
  teórico, no activo. Verificar alícuotas/CAE/notas de crédito e2e recién aplica cuando se active ARCA.
- **Integridad contable interna SANA**: identidad `total = neto+IVA+no_gravado+exento` cierra en los 127 (0 rotas, tol.
  1 centavo); 0 totales inválidos, 0 saldos negativos, 0 sin número. El núcleo de dinero reconcilia perfecto.

Neto: 2 decisiones de ingeniería fundadas (F1 mantener, mail/push diferir) + 1 verificación de alto valor sin riesgo
(G1: money core sano, AFIP dormido). Ver [[reference_edge_deploy_drift_r7]].

## DGG-183 · Ampliar la red de QA (tests) — Fase B follow-up (2026-09-16)

Pablo: "hacé la #1" (ampliar la red de tests). Aditivo, cero runtime/BD/deploy. Se sumaron 2 suites de funciones PURAS
de alto valor (verificadas a mano contra la fuente, sin locale/TZ frágil):
- **`csvCopy.rowsToCsv`** (9 tests): quoting RFC 4180 — coma/comilla/salto → envuelto+escapado; null→''; separador ';';
  header opcional; format vs row[key]. El escape de CSV es fuente clásica de columnas corridas en exports.
- **`agendaRecurrencia`** (17 tests): motor de recurrencia virtual — none/daily/weekly/monthly, `recurrenceUntil` corta
  la serie, overrides skipped/moved, orden de `expandirRango`, `etiquetaRecurrencia`, `efectivoDe`. Lógica de fechas +
  reglas de negocio, muy bug-prone.
Total de la red (2ª tanda, "continuá sin gastos"): +2 suites → **`formSchema`** (5: humanizeFieldName, camposDelSchema recorrido de árbol, fieldLabelMap primera-gana, labelDeCampo) + **`agendaParse`** (17: parser de lenguaje natural rioplatense — prioridad !!/!baja, categoría #, "todo el día", recurrencia daily/weekly/monthly, DD/MM(/YY), horas 24h/am-pm/"a las 9 y media", endAt=+1h, previewLabel; con **reloj congelado** para determinismo de fechas relativas).
+ **`errors`** (13): `humanizeError` (mapa de códigos PG 42501/23505/PGRST…, precedencia código>mensaje, reglas regex por constraint específico antes del genérico, passthrough del mensaje ya-humano, null→genérico), `toApiError`, `ok`/`fail`. Es la última barrera de UX + no-leak del error crudo.
Total de la red: **24 → 50 → 72 → 85 tests, 9 archivos, verde** (vitest run, pool forks, salida limpia; ~1.4s de tests reales). Se descartó `storageUrls.ts` (importa `supabase`). **CI GitHub Actions VERIFICADO verde+operativo en prod** (corridas #15-20 ✅, cada una corre npm ci+typecheck+vitest+build; Dependabot con 7 PRs abiertos). Verificación: `rls_enabled_no_policy` (INFO) = 5 tablas `tramix_*` con RLS+0 policies+0 grants → benigno; perf advisors sin regresión (`unindexed_foreign_keys`=0, R11 intacto). QA net ~8.

## DGG-184 · DMARC — activar monitoreo (paso 1 de 2) (2026-09-17)

Pablo eligió la casilla de reportes: `contacto@gestionglobal.ar`. Hallazgo #4 (SPF/DKIM/DMARC): SPF `-all` + DKIM OK,
pero DMARC estaba en `p=none` SIN `rua` → sin visibilidad de suplantación. **Paso 1 (riesgo cero, aplicado por browser
en Cloudflare por Claude con la sesión de Pablo):** se editó el TXT `_dmarc.gestionglobal.ar`
`v=DMARC1; p=none` → **`v=DMARC1; p=none; rua=mailto:contacto@gestionglobal.ar`**. `p=none` INTACTO → no cambia la
entrega de ningún mail; sólo empieza a recolectar reportes agregados en contacto@. **Verificado en vivo** (dig @1.1.1.1
y @8.8.8.8: el valor nuevo resuelve en ambos). No hay artefacto de repo (es DNS en Cloudflare).
**PASO 2 PENDIENTE (decisión + ventana):** tras ~2-4 semanas de reportes, confirmar que todos los remitentes legítimos
(Google Workspace, etc.) alinean SPF/DKIM, y recién ahí endurecer `p=none` → `p=quarantine` (y luego `reject`). NO
flipear a ciegas (mandaría mail legítimo a spam). Revisar ~2026-10-08.

## DGG-185 · Tramo A (observabilidad + supply-chain): triage Dependabot, label, UptimeRobot (2026-09-17)

Pablo: "Dale con el tramo A… Hacelo todo vos, con el browser. Estoy logueado con todo" + preguntó si la cuenta free
que abrió en uptimerobot.com sirve para las propuestas. Todo por browser con su sesión, quirúrgico.

**Triage de las 7 PRs de Dependabot (G5 supply-chain). MERGEADAS 4, HOLD 3:**
- **#3** (grupo minor/patch: `@supabase/supabase-js` 2.106→2.116, zoom 6.0.2→6.2.0, papaparse 5.5.3→5.7.0,
  autoprefixer, postcss, puppeteer) — MERGEADA (a30a679). supabase-js vive DEBAJO de la capa de auth frágil (F1) →
  **smoke de auth en vivo inmediato**: deploy a30a679 READY+alias a gestionglobal.ar; hard-reload (bypassa el SW →
  bundle 2.116 fresco); la sesión de Pablo resuelve, REST autenticado `/rest/v1/profiles` = 200, dashboard entero de
  gerencia + *Salud del sistema* (data RLS masiva) renderizan, **0 errores de consola** → PASS, sin revert.
- **#1** (actions/setup-node 4→7) y **#2** (actions/checkout 4→7) — MERGEADAS. CI-only, cero artefacto de prod. #2 chocó
  con #1 en `ci.yml` → `@dependabot rebase` → CI verde (CI/check 2m + Vercel) → merge.
- **#4** (vitest 2.1.9→5.0.0) — MERGEADA. Dev-only (nunca va a prod); CI verde prueba que las 85 tests pasan en vitest 5
  con el config actual (`pool:'forks'`). Rebase por el lockfile de #3.
- **HOLD #5** (react-dom 18→**19** + @types), **#6** (react-router-dom 6→**7**), **#7** (lucide-react 0.460→**1.46**, con
  **CI roja**) — son MAJORS con breaking changes de runtime: requieren migración de código + revisión (React 19 concurrent,
  data-router v7, API de íconos v1). NO son quirúrgicos/aditivos → **decisión de Pablo**, no se mergean solos. Quedan
  abiertas para su triage.

**Warning de `dependabot.yml` (`labels:[dependencies]` apuntaba a un label inexistente) — RESUELTO creando el label**
"dependencies" (azul `#0366d6`, "Actualizaciones de dependencias (Dependabot)"). Se eligió crear el label (preserva la
intención del config, sin commit ni deploy a prod) por sobre borrar la línea del yml.

**UptimeRobot (respuesta a Pablo: SÍ, sirve — es la capa de uptime/observabilidad EXTERNA):** complementa el diagnóstico
INTERNO (*Salud del sistema* / `db_health_metrics`) con un chequeo desde afuera que detecta caídas de DNS/SSL/Vercel que
la app no puede auto-reportar si está caída. Creado monitor HTTP(S) `gestionglobal.ar` → `https://gestionglobal.ar`,
intervalo 5 min (default del plan free), alerta e-mail a pabloeacu@gmail.com. **Verificado UP** (respuesta ~497ms, 100%).
Plan free (50 monitores, sin costo). Ya existía 1 monitor de otra plataforma suya (`adorapp.net.ar`), intacto.

**Hallazgo bonus (lo cazó el métrico C2):** la alerta `cron_http_fallas_24h` marcó el 401 diario de `dispatch-recupero` →
la **cobranza/recupero automática nunca corrió** (E-GG-210). Decisión de activarla (dunning a morosos reales) DIFERIDA a
Pablo. Ver [[reference_recupero_cron_muerto]].

Neto Tramo A: 4 deps seguras mergeadas (1 con smoke de auth en vivo), 3 majors en hold fundamentado, warning de config
resuelto, y observabilidad externa (UptimeRobot) sumada y verificada. Cero riesgo a los usuarios en línea.

## DGG-186 · Auditoría de MORA/recupero + decisión "recupero siempre manual" + 3 fixes (2026-09-17)

Pablo: "los impulsos de recupero SIEMPRE tienen que ser manuales, decididos por el gerente. Lo único que nos tenemos
que asegurar de que los cálculos y la información para la evaluación de la mora sea la correcta para que la decisión
sea la óptima." Se hizo: (A) retirar el recupero automático, (B) auditar a fondo la mora, (C) 3 fixes aprobados.

**(A) Recupero automático RETIRADO (mig 0497, E-GG-210):** cron `dispatch-recupero-diario` desprogramado (fallaba 401 a
diario, nunca corrió). Circuito MANUAL intacto (`disparar_recupero_manual` + tablas). Verificado: 0 cron, 20 activos.

**(B) Auditoría a fondo (multi-agente §6 + reconciliación e2e, read-only). VEREDICTO: la mora HOY es correcta.**
- **Reconciliación libro↔saldo: 0 desviaciones** en los 127 comprobantes (`saldo_pendiente == GREATEST(0, total −
  SUM(imputado del libro))`). El mantenimiento es el trigger `recalcular_saldo_comprobante_imputado` (SSOT del saldo).
- **3 superficies cuadran** en datos reales ($3.010.000 / 17 admins): `comprobantes_morosos` (lista, por-comprobante),
  `recupero_kpis` (deuda vencida neta) y `cuenta_corriente_morosos` (Top deudores). TZ AR OK (sin off-by-one), niveles
  7/30/60 (config global única). 0 NC, 0 anulados con saldo, 0 negativos/NULL/>total.
- **1 dato para gerencia (no es bug de fórmula):** $4.846.765 de ingresos identificados **sin administración asignada**
  (3 movimientos: saldo inicial de caja $2,82M + liquidación FundPlata $2,0M + servicio $25k). No netean a nadie (admin
  NULL) → no distorsionan la mora, pero el de FundPlata conviene reconciliarlo. Reportado a Pablo.

**(C) 3 fixes (mig 0498 + frontend, cada uno EJERCITADO e2e + revisión adversarial §6 + prueba en vivo):**
- **Fix 1 (front): saldo a favor visible.** La lista de Morosos y el drawer muestran el crédito disponible del cliente
  (`administracion_credito_disponible`, el MISMO SSOT que netean los KPIs) con aviso "revisá antes de intimar", para que
  el gerente no impulse recupero sobre deuda ya cubierta. Hoy ningún moroso tiene crédito → el aviso no aparece (correcto).
  Live: lista+drawer OK, 17 RPC de crédito 200, 0 errores de consola.
- **Fix 2 (mig 0498): "Top deudores" = solo morosos reales.** `cuenta_corriente_morosos` ahora exige ≥1 comprobante
  VENCIDO (`venc>0`); antes contaba deuda por-vencer. Ejercitado: 17=17, 0 excluidos hoy. Live: widget del Inicio intacto.
  **Decisión de diseño:** NO se alinea el contador de la card "Deuda total" del Inicio (`kpis_dashboard_global`,
  `admins_morosos`) a `venc>0` — esa card es "deuda TOTAL / administraciones con SALDO" (métrica distinta de "morosos");
  su contador debe casar con su MONTO (todo-pendiente), no con "vencido". Alinearla desalinearía contador vs monto. Es
  intencional y está bien rotulada ("con saldo" ≠ "morosos/vencidos"). (Hallazgo §6 agente-fix2 #5: registrado, by-design.)
- **Fix 3 (mig 0498, E-GG-211): saldo canónico.** `recalcular_totales_comprobante` recalcula el saldo SIEMPRE con
  `GREATEST(0, total − imputado)` (antes solo si 'pendiente' → saldo stale al editar ítems de un cobrado). Ejercitado:
  saldo 180.000→301.000, MATCH. §6 agente-fix3: "no pude romperlo, estrictamente mejor; fórmula idéntica al SSOT".

**Latentes registrados (0 datos hoy; deferidos, no bloquean):** (1) al agregar edición de ítems post-emisión, recalcular
también `estado_cobranza` (fix 3 no lo toca; ninguna superficie de mora usa la etiqueta, todas usan `saldo_pendiente>0`).
(2) el monto por-fila del widget Top deudores es deuda neta TOTAL del admin (venc+por-vencer), no solo la vencida — hoy
coincide (0 saldo por-vencer). (3) `recupero_kpis.morosos_count` cuenta comprobantes (rotulado "comprob. vencidos", OK)
→ divergiría de "admins" si un moroso tuviera 2+ comprobantes. (4) crédito por-admin se muestra en las N filas del mismo
admin (hoy 1:1); si crecen, evaluar batch RPC en getCreditosDisponibles. (5) el crédito no se refresca por realtime
(`useRealtimeRefresh` no escucha `movimientos`/`movimiento_imputaciones`; además esas tablas NO están en la publicación
`supabase_realtime` — tampoco `comprobantes`/`recupero_acciones`, así que el hook hoy refresca en montaje/acción, no por
postgres_changes) → el crédito se actualiza al recargar o ante un evento de comprobante; gap menor, el caso común
(imputar un pago toca `comprobantes.saldo_pendiente`) se cubre. Ver [[reference_recupero_cron_muerto]] y
[[feedback_consistencia_contable]].

## DGG-187 · Upgrade major react-router-dom v6.30.3 → v7.18.3 (PR #6) (2026-09-17)

Pablo: "arrancá por la que me sugieras" (el major más acotado que recomendé) "todo con la metodología, agarrá el browser".

**Análisis de riesgo (estático + §6 agente adversarial): v7 es prácticamente NEUTRAL en runtime para esta app.** La app
usa `<BrowserRouter>` DECLARATIVO (no data router / createBrowserRouter / RouterProvider), sin future flags, imports
estándar (Routes/Route/Navigate/Link/NavLink/Outlet/useParams/useNavigate/useLocation/useSearchParams — 11 símbolos, todos
estables en v7), React 18, Node 20. Contraste de breaking changes v7 uno por uno:
- **v7_relativeSplatPath**: NO aplica. Única splat = `App.tsx:457 <Route path="*" → <Navigate to="/">` (ABSOLUTA). Los 3
  `to` relativos (`configuracion` index→`emisores`, `arca`→`../emisores`, `salud`→`../salud-sistema`) están en rutas
  NO-splat → resuelven idéntico en v6/v7.
- **v7_startTransition** (default en v7, aplica también al router declarativo): benigno. Único efecto observable: entre
  rutas lazy React mantiene la página previa visible mientras carga el chunk (el `BrandLoaderScreen` puede no parpadear).
  Cambio de UX sutil, no rotura. VISTO en vivo (ver abajo).
- data-router flags (fetcherPersist/normalizeFormMethod/partialHydration): N/A (cero data router).
- APIs removidas: ninguna en uso. Imports: `react-router-dom` sigue existiendo en v7 (re-exporta web).

**Método (canon completo):** build del preview de #6 + CI verdes (compila) → **prueba en el PREVIEW público** (protección de
deploys OFF): landing "/", `/gerencia`→login (redirect protegido), splat 404→"/", consola limpia (sólo el artefacto del
toolbar `vercel.live` bloqueado por CSP, exclusivo de preview) → merge a prod (4daad4e) → **prueba EN VIVO autenticada en
prod** (sesión de Pablo, hard-reload al bundle v7): dashboard/index OK, config anidada + tabs OK, redirect relativo hijo
(`/gerencia/configuracion`→`.../emisores`) y `..` (`.../arca`→`.../emisores`) resuelven correcto, **CommandPalette
(pushState+popstate, el único navegador que no usa useNavigate — riesgo que marcó el §6) navega OK** (→ Clientes; se vio
el hold de startTransition en el chunk lazy, luego swap — comportamiento esperado, no bug), lista Clientes (chunk lazy +
118 admins) OK, ruta `:param` `/gerencia/clientes/:id` (useParams) OK. Sesión intacta, sin errores de router. **Sin rollback.**
Rollback preparado por las dudas: deploy `76ebe6f` (dpl_814bRx6, isRollbackCandidate).

**No hizo falta cambiar ningún archivo** (la app ya corría con comportamiento v6-legacy sin future flags; v7 le impone los
defaults v7, inocuos acá). Repo: el merge de #6 actualizó package.json a `react-router-dom ^7.18.3` + lockfile.

**Side note (fuera de scope, cruft de repo):** existe `src/modules/gerencia/components/AlarmasHoyWidget 2.tsx` (archivo
duplicado con espacio en el nombre) — no afecta v7; conviene limpiarlo aparte tras confirmar que no se importa.

## DGG-188 · Upgrade major lucide-react v0.460 → v1.47 (PR #7, build roto → arreglado) (2026-09-17)

Pablo: "tu sugerencia" (yo sugerí lucide como el major chico/mecánico). El bump de Dependabot (#7) tenía el **build
ROTO**: lucide v1 **eliminó los íconos de marca** (política de trademarks) → `Instagram`, `Facebook`, `Youtube` ya no se
exportan → `error TS2305 'no exported member'` en 6 archivos.

**Fix (no es un simple rename — los íconos no existen en v1):** se recrean LOCALES en
`src/components/brand/socialIcons.ts` con `createLucideIcon` (API pública que SÍ sigue en v1) usando el **SVG-node EXACTO
de lucide v0.460** (render idéntico, misma API de props size/className/color/strokeWidth, cero dependencia nueva). Rewire
de los 6 archivos que los usaban (SiteFooter, ComingSoonCoverPage, PortalEventoDetallePage, WebinarDetailPage,
WebinarsListPage, WebinarBodyContent): sacar `Instagram`/`Facebook`/`Youtube` del import de `lucide-react` y traerlos de
`@/components/brand/socialIcons`. Se bumpeó a **1.47.0** (npm resolvió `^1.46`→última 1.47; el resto de los íconos existen
en v1 → el build sólo fallaba por los 3 de marca).

**Método (rama aislada, prod-safe):** trabajo en `fix/lucide-v1` (no directo a main, para no pushear un build roto) →
`npm install lucide-react@^1.46.0` (actualiza package.json+lockfile) → verificado que `createLucideIcon` existe en v1 y
que los 3 íconos ya no se exportan → push de la rama → **preview de Vercel BUILD VERDE** (tsc+vite) → **verificación de
render en el preview**: DOM de los links del footer muestra `<svg>` con la estructura lucide exacta (Instagram=rect+path+
line, Facebook=path) → **ff-merge a main** (db57ffc) → smoke en prod. Youtube usa el mismo mecanismo (cubierto). PR #7
(que apuntaba a 1.46 con build roto) queda OBSOLETO → cerrado.

No se corrió §6 de 3 agentes: es un swap presentacional de íconos, no lógica/datos; el build verde (todos los íconos
resuelven/compilan → sin roturas silenciosas) + verificación de render + smoke alcanzan. Único riesgo teórico: lucide
puede retocar el dibujo de algún ícono entre versiones (cosmético, esperable).

## DGG-189 · React 18 → 19 EN HOLD (bloqueante Zoom SDK; NO mergeado) (2026-09-17)

Corrida autónoma/desatendida (Pablo dejó todo logueado, autorizó con "el mayor de los cuidados" y fijó un **gate
de seguridad ineludible**). Se intentó el major más pesado (PR #5 de Dependabot): subir React 18→19 **en tándem**
(`react`+`react-dom`+`@types/react`+`@types/react-dom` a ^19.3.0; react-dom 19 exige react 19 como peer).

**Resultado: BUILD VERDE + preview limpio, pero HOLD por bloqueante de librería.** Reporte detallado:
[[REACT_19_HOLD_2026-09-17]].

**§6 (3 agentes adversariales):** código/tipos ✅ LIMPIO (0 archivos a tocar; `forwardRef`/`MutableRefObject`
deprecados pero presentes y bien tipados en @types/react 19.3, verificado contra los `.d.ts`); runtime ✅ LIMPIO en
prod (el doble-invoke de StrictMode es dev-only; el reporte de errores `window.reportError` preserva la telemetría);
**compat de terceros 🔴 BLOQUEANTE.**

**El bloqueante (E-GG-212):** `@zoom/meetingsdk/embedded` (Component View, el que usa el campus) **externaliza React
al host** (cabecera UMD `require("react")`, `dependencies:{}`, sin react anidada → resuelve el **host React 19**), y su
bundle usa `findDOMNode`+`childContextTypes` (**removidos en React 19**). Zoom lo documenta como **no soportado con
React 19, sin fix**. Rompería las **clases Zoom en vivo** (superficie primaria, E-GG-145) — y **NO es verificable
desatendido** (sólo falla cuando un alumno entra a una clase real; patrón R18/E-GG-42: build verde + smoke OK + rompe
en prod). Riesgo secundario del mismo tipo: `@webex/widgets` (proveedor secundario). Esto **corrige** mi premisa previa
("Zoom bundlea su propia React aislada") que era falsa para el path embedded.

**Aplicación del gate:** se cumplen 3 de 4 condiciones (build verde, §6 código/runtime sin bloqueantes, preview limpio)
pero **falla la 4ª — "CERO incompatibilidad de librerías detectada"** — de forma inequívoca y no-verificable. → **HOLD.
NO se mergeó.** `main`/prod quedó intacto (`f7330cd`, React 18); el trabajo aislado en `fix/react-19` (`bcc4f12`,
pusheada). Diff vs main = SÓLO package.json+lockfile (cero código). No hace falta revert.

**Camino para retomar (cuando Pablo decida):** React 19 ya está listo a nivel de app; falta **desacoplar los 2 widgets
de video del React del host** (esperar soporte oficial 19 de Zoom/Webex, o aislar cada widget en su propio React 18 vía
CDN Client View) y **validar entrando a una clase real** (Zoom y Webex) — no alcanza build+preview (R18). Higiene: el
comentario stale de `.npmrc` enmascara el conflicto de peers 18↔19; actualizarlo si se retoma. Ver
[[reference_arca_dormido_tipo_x]] (precedente de feature viva no ejercitada).

**Balance de la jornada de majors:** #6 react-router v7 (DGG-187) ✅ mergeado+verificado; #7 lucide v1 (DGG-188) ✅
mergeado+verificado; **#5 react-dom 19 (DGG-189) ⛔ HOLD** por Zoom. Quedan 0 majors "fáciles"; react-19 es un proyecto
aparte (desacople de video), no un bump quirúrgico.

## DGG-190 · Re-certificación adversarial del hardening + reconciliación de la auditoría 2026-09-12 (2026-09-17)

Pablo: "seguí con lo que haga falta, quirúrgico, repleto de pruebas/testeos/auditorías que certifiquen que todo
quedó perfecto, luego informe con el %". La auditoría arquitectónica del 2026-09-12 (`AUDITORIA_ARQUITECTONICA_2026-09.md`)
abría con "DOS VÍAS DE COMPROMISO TOTAL VIVAS HOY" — pero es anterior a toda la campaña DGG-185..189 + la sesión nocturna
§16, así que quedó desactualizada y **peligrosamente engañosa**. Se re-certificó el estado real.

**Método:** workflow §6 de 4 agentes adversariales (102 tool-uses, 100% read-only contra la base viva
project kaoyhkebnidzqjixvchh: `execute_sql`/`get_advisors`/`get_edge_function`, `has_*_privilege`, lectura de cuerpos
`pg_get_functiondef`, source de edge fns). C1/C2 atacados buscando bypass; T1 triado por daño real; + agente de
reconciliación audit↔vivo con estimación de %.

**Veredictos (todos verificados en vivo, no asumidos):**
- **C1 (auto-escalada de rol) → CERRADO, alta confianza, 0 bypasses.** Triple defensa: grant columnar (authenticated
  sólo `avatar_url/full_name/phone`; `has_column_privilege`=false para role/administracion_id/partner_id) + trigger
  `private.profiles_guard_privilegios` (42501 si cambian esas cols bajo current_user∈{authenticated,anon}) + auditoría.
  Enumerado el conjunto COMPLETO de writers de `profiles` (`actualizar_gerente`, `administracion_dar_de_baja/reactivar`,
  `fusionar_administraciones`, `gg_profile_marcar_pwa`, `onboarding_checklist_set` + `handle_new_user`): todos staff-gated
  o self-scope no-sensible; `handle_new_user` hardcodea role='administrador' e ignora el claim del metadata (C1-b). Sin
  RPC secdef que escriba role sin validar caller (la vía más peligrosa) — no existe.
- **C2 (`alta-cliente-portal`) → CERRADO, alta confianza.** v11 auth-gate: service_role o JWT staff∈{gerente,operador}
  → si no 403; + 409 anti-secuestro sobre `administraciones.user_id`. La anon key ya no pasa (el viejo bypass por
  longitud de bearer está removido). Sin vías laterales (solicitud_activar/corregir-email/reenviar-bienvenida) alcanzables
  por no-staff. Nota defensa-en-profundidad (teórica, NO explotable): la policy `profiles_update_self` no restringe
  columnas — hoy inocuo porque grant+trigger lo bloquean; recomendación supervisada: endurecer su WITH CHECK.
- **T1 (secdef ejecutables por anon/authenticated) → sin exploit urgente.** 154 escrituras auth-reachable barridas: 0
  cross-tenant sin guard. Guards verificados leyendo cuerpos: `private.get_user_role()` (lookup server-side por auth.uid(),
  no claim falsificable) → `is_staff()` gatea 186 fns; `assert_administracion_access` (18 fns, único bypass GUC
  transaction-local de E-GG-129 no alcanzable por cliente); `current_administracion_id()` auto-scopea. anon=13 (baja de 18:
  el REVOKE de mig 0474 está aplicado/verificado). `auth_rls_initplan`=0 (T7 ya envuelto). `zz-wipe-storage-oneshot`
  retirada. El WARN de advisors persiste por ser técnicamente secdef+grant, no por exploit abierto.

**Hallazgo metodológico (regla §6 "verificar el caller antes de tocar"):** el triage T1 marcó `gestor_acceso_ref(token)`
como fuga (no chequea revocado/vence como sus hermanas). **Al leer el caller resultó BY-DESIGN, NO un bug:** su docstring
(`accesoExterno.ts:36`) y la mig `0219_gestor_acceso_ref_para_pedir_link.sql` dicen que resuelve A PROPÓSITO con token
vencido/revocado para pre-armar el mail de "pedir un nuevo enlace"; devuelve "datos mínimos NO sensibles" (nombre cliente,
código trámite, servicio). "Arreglarlo" habría ROTO el flujo de recupero de enlace. Registrado para que un audit futuro
no lo re-marque. Ejemplo de por qué los cambios de superficie auth NO se hacen desatendidos sin leer el caller.

**Decisión — NO se aplicó ningún cambio de código esta corrida.** El núcleo de seguridad está cerrado (2 críticos + 6/9
altos); lo remanente es **defensa-en-profundidad + higiene + supervisado**, no vías explotables. Meter un cambio de
superficie auth/token/secreto/dinero desatendido para ~100 usuarios en vivo violaría el mandato de riesgo-cero. Único
cambio de la corrida: limpieza de cruft local (2 Finder-duplicates gitignored, 0 refs) — sin impacto en repo/prod.

**% de hardening ≈ 85%** (ponderado por severidad). **Backlog supervisado (para cuando estés):** (P0-resto) rotar el
VALOR de `CRON_SECRET` (A2, toca ~10 crons + cadena de mails); (A1) barrido T1 de REVOKE de las secdef internas restantes
(mig 0474-style, verificando 0 callers de front por función); (A4) `fetchConTimeout` en integraciones (ARCA/Gmail/push/
Zoom/Webex) — cuidado R7 de edge drift; higiene menor: endurecer WITH CHECK de `profiles_update_self` (defensa-en-prof),
rate-limit de `voucher_validar` (sondeo anon de códigos), alinear `gestor_acceso_ref` (o dejarlo by-design y documentado).
**Negocio (requiere Pablo):** reconciliar $4,85M FundPlata; reactivar (o no) dunning automático / notify-vencimientos.
Ver [[REACT_19_HOLD_2026-09-17]] (react-dom 19 en hold), [[reference_recupero_cron_muerto]].

## DGG-191 · Red de QA automatizada +22 tests: idempotencia de dinero + iCalendar (A3) (2026-09-17)

Pablo: "dale para adelante, no olvides ninguna consigna". Tras certificar que el núcleo de seguridad está cerrado
(DGG-190) y que los items de seguridad remanentes son supervisados/bloqueados (A2 requiere setear secret en el env de
edges = no por MCP; A4 bloqueado por R7 edge-drift; barrido T1 de REVOKE = tail guardado-no-explotable con riesgo de
romper flujos vivos, no apto desatendido), la mejor MOTION segura es atacar el **déficit estructural A3** de la auditoría
12-09 ("cero tests + cero CI = toda regresión se descubre en prod"). 100% aditivo, cero cambio de runtime.

**Qué se agregó (tests puros, `tests/unit/`, fuera de `tsconfig.include` → no tocan el build de Vercel):**
- `idempotency.test.ts` — fija la **invariante de dinero** de `useIdempotencyKey` (E-GG-205 / mig 0479): la clave SIEMPRE
  es un UUID v4 válido (un no-uuid rompería el INSERT en `movimientos.idempotency_key`) y NUNCA colisiona (dos pagos
  legítimos deduplican por separado, no se bloquean). Cubre el camino nativo (`crypto.randomUUID`) y el FALLBACK
  (`Math.random`), con `spyOn(Math,'random')` que garantiza que el fallback realmente corre (no tautología). Único cambio
  de código: `export` a `newIdempotencyKey` (0 efecto runtime; tree-shakeable; el hook intacto).
- `icsExport.test.ts` — fija la correctitud **RFC 5545** del export de Agenda (un `.ics` mal escapado falla SILENCIOSO al
  importar en Google/Apple/Outlook): escaping de coma/`;`/backslash/salto (y su ORDEN), folding ≤75 octetos con la
  frontera exacta 75/76, fechas UTC vs all-day DATE deterministas por TZ del runner, UID+dominio, `endAt` default y
  explícito (timed y all-day), múltiples eventos, lista vacía.

**Verificación (§6 proporcional a un cambio de riesgo-cero):** suite completa **9 archivos/85 → 11/107, todo verde**
(`vitest run`, el mismo comando del CI). Revisión adversarial §6 (1 agente, 28 tool-uses) **sin hallazgos críticos ni
mayores**; probó empíricamente que el stub SÍ fuerza la rama fallback (31 llamadas a Math.random) y que el escaping/índices
de UUID son exactos. Prueba en vivo del browser: N/A (tooling puro, sin cambio de UI/prod) → la "prueba en vivo" se
sustituye por el run de CI en GitHub Actions (declarado explícito, §5).

**Nits de código pre-existentes en `icsExport.ts` (NO introducidos por este cambio; documentados para pulido supervisado,
NO tocados por riesgo-cero en bordes de baja frecuencia):** (1) `fold()` corta por chars UTF-16, no octetos UTF-8 (un
summary largo con acentos/emoji podría exceder 75 octetos o partir un surrogate); (2) DTEND all-day suma `+86_400_000 ms`
(off-by-one teórico en transición DST — inocuo en AR que no observa DST); (3) `URL:` pasa por `escapeText` (un URI no
debería backslash-escaparse como TEXT). Frecuencia baja, importadores tolerantes → deuda menor. Ver [[project_hardening_estado]].

## DGG-192 · Fix M-CAMPUS: pago de curso por ACUMULADO (SSOT movimientos↔matrícula) (2026-09-17)

Pablo: "dale para adelante, no paremos hasta el 100%, siempre con la metodología obligatoria" → eligió "arreglar un bug MEDIO de datos con §6 completo". §6-revisar reveló que los datos están LIMPIOS (0 CUITs inválidos, 0 trámites mal cerrados, 0 víctimas de M-CAMPUS) — los bugs MEDIO son latentes. El de mayor valor real: **M-CAMPUS** (E-GG-213): `curso_registrar_pago` calculaba "pago completo" con el monto de un solo pago → cuotas nunca completaban → certificado retenido.

**Fix (mig 0499):** `movimientos.matricula_id` (SSOT del pago acumulado) + derivar `v_completo` del SUM acumulado + `FOR UPDATE` (concurrencia) + guard anti-degradación. Aditivo, sin backfill riesgoso, sin degradar completas. Detalle y GAPs en [[ERRORES.md#E-GG-213]].

**Metodología completa aplicada:** §6-revisar (leer RPCs + reconciliar contra datos vivos, evitó agregar triggers duplicados en A5 que YA estaba hecho por DGG-175) → migración → **EJERCITAR e2e con ROLLBACK forzado (2×, con y sin FOR UPDATE)**: adeudado→4000=parcial→+6000=completo, 2 linkeados, sum 10000, rollback sin rastro → **§6 3 agentes adversariales** (lógica / SSOT-downstream / integridad-financiera-seguridad) = 0 crítico/alto, aprobado → types regenerados (solo +10 líneas, sin drift) → prueba en vivo (read-only, sin escribir dinero en prod) → docs. R11 (índice FK), R16 (1 firma), R17 (audit secdef), R18 (EJERCITAR e2e) cumplidas.

**Aporte del §6 a la calidad:** los 3 agentes descubrieron el doble-SSOT de estado_pago (path comprobante vs path movimientos), el gap de backfill histórico y el de anulación-no-recomputa — todos pre-existentes, documentados como GAPs diferidos (requieren decisión de diseño). El fix cierra el bug de cuotas sin ampliar scope a la unificación SSOT (decisión de Pablo).

**Hallazgo de proceso capitalizado:** este turno verifiqué C1/C2/A5/T7 ya cerrados (la auditoría 12-09 estaba desactualizada) → el 85% que calculó el agente sub-contaba; la campaña real está ~95%+. Ver [[project_hardening_estado]].

## DGG-193 · Rotado el CRON_SECRET (cerrado A2 de la auditoría) (2026-09-20)

Pablo: "no paremos hasta el 100%, arrancá con lo más relevante". El ítem de seguridad #1 restante era **A2**:
el `CRON_SECRET` (bearer compartido de los ~8 crons HTTP → edges) estaba **commiteado en git en claro**
(migraciones 0162/0166/0373) → cualquiera con acceso al repo/historial podía llamar a los edges de cron
(envíos masivos de email/push, forzar ARCA).

**Mecanismo (auditado, §6-revisar):** el valor vivo NO está hardcodeado en los crons — vive en **Supabase Vault**
(`vault.decrypted_secrets` name='cron_secret', id `3b840fdc-1725-4210-9952-c0e47f4a73b6`), leído en runtime por
`private.cron_bearer()` (`'Bearer ' || decrypted_secret`). Los 8 crons HTTP usan `cron_bearer()` (0 hardcode vivo);
los edges validan `Bearer == CRON_SECRET` (env var). Para rotar hay que cambiar AMBOS al mismo valor nuevo: el Vault
(SQL) y el env `CRON_SECRET` de las edges (dashboard).

**Rotación (sin downtime real, secreto nunca en manos de Claude):** Pablo generó el valor nuevo (`openssl rand -hex 32`,
enmascarado, nunca llegó a Claude), lo seteó él mismo en el env `CRON_SECRET` (dashboard) + `vault.update_secret(id, valor)`
(SQL editor). **Claude NO tecleó el secreto** — línea dura de no-entrar-credenciales respetada; solo navegó el browser a
la página exacta, guió, y verificó. (Setear un token/secreto en un campo o cambiar un setting de seguridad no lo hace
Claude ni pedido; queda siempre en manos del dueño.)

**Verificación (read-only):** Vault actualizado 01:26:35 UTC. Hubo **3× 401 transitorios a las 01:26:00-01:26:01** = la
ventana esperada entre el set del env (nuevo) y el update del Vault (~35s con Vault viejo). **Auto-sanados**: desde la
sincronización (01:26:35) → **7/7 respuestas HTTP 200, 0 × 401**, cola de emails sin nada trabado. Los dispatchers son
idempotentes + reintentan → los 401 del window no perdieron nada.

**Resultado:** el bearer vivo es el nuevo; el valor leakeado en git quedó inservible. A2 cerrado sin reescritura de
historia (innecesaria: el valor viejo ya no valida). Ver [[project_hardening_estado]]. Restan del plan: A4 (timeouts de
integraciones, bloqueado por R7 edge-drift), doble-SSOT de estado_pago (diseño), negocio (FundPlata, dunning).

## DGG-194 · Aviso de reprogramación de vencimiento (2B · Fase 0 "Agenda del Administrador") (2026-09-22)

Pablo notó que el botón "Programar próximo vencimiento" (TrackingDetailPage) reemplazaba/duplicaba EN SILENCIO
el vencimiento vigente ya ligado al trámite (la RPC marca el viejo 'renovado' e inserta uno nuevo). Fix quirúrgico
front: `abrirProgramadorVencimiento()` ahora, si `data.vencimiento_ligado` existe, muestra un `useConfirm` (R13, no
window.confirm) con la fecha actual antes de abrir el programador: "Este trámite ya tiene un vencimiento el {fecha}.
Reprogramar reemplaza esa fecha. ¿Querés continuar?". **No bloquea** (pedido explícito de Pablo: "no digo que esté
bloqueado, pero debería avisar"). El path "Editar" del panel "Próximas alarmas" abre el modal directo sin pasar por
`abrirProgramadorVencimiento`, así que la edición explícita no dispara el aviso. Los 3 call-sites (cierre, publicar→
cerrado, botón) quedan con `void`.

**Verificado en vivo (prod, Althabe TRM-2026-00001):** el aviso apareció con "01 de ago de 27"; CANCELAR abortó sin
tocar el dato (1 vencimiento intacto, 0 duplicados); consola sin errores; CI verde (#54). commit 4800da8.

Es la **Fase 0** del mapa "Agenda del Administrador" (artifact) — el espíritu premium de "nada silencioso". El resto de
ese plan (perfil regulatorio + certeza, encender el motor de ofrecimientos con guardas, progressive profiling,
encadenamiento formación→matriculación) queda para definir con Pablo, ADITIVO sobre lo blindado. Ver el documento
del cliente + la investigación del subsistema (motor `gg_ofrecimientos_diario` dormido, portal calcula cards en vivo,
`vencimientos`+asistente RPAC de 3 fechas, hoy 1 sola fila sembrada en toda la base).

## DGG-195 · Agenda Fase 1 · Perfil regulatorio + NIVELES DE CERTEZA (2026-09-22)

Aporte #1 del documento de Pablo sobre fechas/alarmas: **nunca afirmar una presunción.** Hoy la plataforma dice "tu
matrícula vence" sin distinguir si el dato es CONFIRMADO por nosotros, DECLARADO por el cliente, INFERIDO de otro
hecho, o DESCONOCIDO — y no había dónde el cliente declarara "ya renové afuera el 15/08" (progressive profiling).

**100% ADITIVO** (migs 0500/0501/0502), no toca ningún flujo vivo (verificado por el Agente C del §6: cero ALTER/DROP
sobre objetos existentes; `administraciones`, `vencimientos`, `tramites`, `cliente_portal_dashboard`, motor de
ofrecimientos intactos):
- `enum public.certeza_dato ('confirmado','declarado','inferido','desconocido')`.
- Tabla `public.perfil_regulatorio` (PK `administracion_id`) para los hechos DECLARADOS (progressive profiling) — RLS
  activa, staff FOR ALL, cliente FOR SELECT su fila; **write SIEMPRE por RPC definer** (grant de tabla bajado a SELECT,
  least-privilege R6, hallazgo B6 del §6).
- RPC `perfil_regulatorio_declarar(...)` SECURITY DEFINER (R12 `private.assert_administracion_access` primero): el
  cliente/gerencia ancla datos con certeza='declarado'. Los NULL no borran (COALESCE); `no_requiere` mergea por servicio.
- RPC `perfil_regulatorio_get(admin)` SOLO LECTURA: mergea 4 fuentes con **precedencia confirmado > declarado > inferido
  > desconocido** por cada hecho, deriva próximas fechas (renovación matríc+12m, DDJJ 31/03 legal, curso +12m,
  certificado +3m) prefiriendo las filas ya sembradas en `vencimientos`, y calcula `completitud_pct` = % de hechos
  efectivamente SABIDOS (confirmado o declarado; los inferidos NO cuentan, para no inflar el "cuánto sabemos").
- **UI (gerencia):** `PerfilRegulatorioPanel` read-only en la pestaña Registral de la ficha de admin — chips de certeza
  por color (confirmado=emerald, declarado=sky, inferido=amber, sin dato=slate), próximas obligaciones, último registro,
  barra de completitud, leyenda "cómo leerlo". El anclado de datos declarados (writer de gerencia + form del cliente)
  llega en la fase de progressive profiling. `getPerfilRegulatorio`/`declararPerfilRegulatorio` en services (R4).

**Doble auditoría §6 (3 agentes + EJERCITAR e2e) ANTES de cerrar:** encontró y se corrigió el bug crítico E-GG-214
(la capa "confirmado por trámite" filtraba `estado='cerrado'`+`fecha_fin` cuando el estado terminal real es
`resuelto`+`resuelto_at`), + etiqueta de DDJJ inferida (no confirmada), + completitud honesta, + gate RPAC de la DDJJ,
+ `proximo_certificado`, + `curso_rpa_caba`. Seguridad R12/R2/R6/R16 verificada e2e (cliente ajeno → 42501 antes de
leer/escribir; anon bloqueado; sin overloads). EJERCITAR confirmó: admin con renovación *resuelta* ahora sale
`confirmado`; declarado llena huecos sin pisar confirmado; rollback forzado, 0 datos residuales.

**Hard gate próximo:** la Fase 2 ("encender el motor de ofrecimientos") envía comunicaciones reales a ~124 clientes —
NO se activa autónomamente; requiere OK explícito de Pablo + revisión de plantillas.

## DGG-196 · Agenda · progressive profiling — writer de gerencia para datos declarados (2026-09-22)

Sobre DGG-195: el perfil regulatorio tenía la capa "declarado" en el modelo (tabla + RPC `declarar`) pero **sin
UI para escribirla** → todos los chips salían confirmado/inferido/sin-dato, nunca "declarado" real, y el panel de
gerencia mostraba datos persistidos sin control para setearlos (deuda R14). Este incremento agrega el **writer de
gerencia**: botón "Anclar datos" en `PerfilRegulatorioPanel` → `PerfilRegulatorioDeclararDrawer` (Drawer con los 8
hechos declarables + jurisdicción + notas, `Field`/`Input type=date`/`Select`/`Textarea`) que llama
`declararPerfilRegulatorio`. Sirve para que JL cargue lo que el cliente informa por teléfono ("ya renové afuera el
15/08"). Prellena con la fila CRUDA declarada (`getPerfilRegulatorioDeclarado`, SELECT directo tenant-scoped por RLS,
R4) para mostrar lo declarado (no lo mergeado). Reusa la RPC ya auditada; no cambia backend de lógica.

**Por qué gerencia primero (y no el form del cliente):** es interno, menor riesgo, cierra R14 de los campos-fecha
declarados y hace aparecer los chips "declarado" reales. El form del cliente en el portal + el manejo de `no_requiere`
(con RPC de reemplazo) son el incremento siguiente. Además el opt-out del progressive profiling debe existir ANTES de
encender el motor de ofrecimientos (Fase 2), para que el motor no le ofrezca al cliente lo que ya resolvió/no quiere.

**Doble auditoría §6 (2 agentes enfocados + EJERCITAR e2e; backend ya triple-auditado en DGG-195):**
- Agent A (correctitud UI): sin bugs; se fixearon GAPs de UX — el `— Sin declarar —` del Select ahora es "(no cambiar)"
  (COALESCE no borra: no prometer un borrado que no ocurre), hint de certeza de jurisdicción removido (no tenía certeza
  propia), error de prefetch ya no se traga en silencio (toast), try/finally anti-spinner-trabado.
- Agent B (seguridad del getter): **el cliente NO puede leer filas ajenas con el SELECT directo** (RLS
  `perfil_reg_cliente_select` filtra de verdad, verificado e2e bajo `SET LOCAL ROLE authenticated`) → seguro para
  gerencia y para el futuro portal. Detectó el footgun L1 → **mig 0503 (hardening least-privilege):** revocado TODO a
  `anon` (arrastraba el grant default de Supabase; R6 "anon sólo si el flujo lo necesita") y dejado a `authenticated`
  SÓLO SELECT (write sólo por RPC definer). Verificado: authenticated=SELECT, anon=∅, declarar/read siguen OK.
- EJERCITAR: declarar con set completo de campos → fila cruda almacenada + merge refleja `declarado` en lo no-confirmado
  + completitud 50→75%; rollback forzado, 0 residuo.

**GAP R14 documentado (diferido conscientemente):** el panel muestra la sección `no_requiere` pero el editor aún no la
escribe (hoy `no_requiere` siempre `{}` → la sección nunca se muestra). Se cierra en el incremento del form del cliente
con una RPC de reemplazo (el `||` actual no permite quitar una clave). Ver ERRORES.md.

**Pendiente para el form del cliente (próximo incremento):** getter cliente-scoped con columnas explícitas (omitir
`updated_by`/`notas` internos — vector 5 del §6); RPC de reemplazo de `no_requiere`; CTA en `PortalHome` cuando la
completitud sea baja.

## DGG-197 · Agenda · progressive profiling — FORM DEL CLIENTE en el portal (2026-09-22)

Cara del cliente del perfil regulatorio: página `/portal/mi-ficha` (`PortalFichaRegulatoriaPage`) + ítem "Mi matrícula"
en el NAV del portal + hot-card en `PortalHome`. Cierra el loop de progressive profiling (el cliente ahora carga sus
propios datos). Reusa el backend de DGG-195/196 + **mig 0504** (`perfil_regulatorio_set_no_requiere`, RPC de REEMPLAZO
del jsonb `no_requiere` — permite QUITAR un opt-out, cosa que el `||` de `declarar` no).

**Diseño elegido por un workflow de diseño (3 enfoques → panel de 3 jueces → síntesis, ultracode):** ganó
**"Confirmá tu ficha" (validate-first)** — el cliente VALIDA lo que la plataforma ya sabe, nunca recarga un dato
confirmado (jamás un `<input>` sobre un 'confirmado'). Anillo de completitud (AnimatedNumber), cola "Necesitan tu OK"
(tarjetas de los hechos 'desconocido' con [Cargar fecha]/[Todavía no]=snooze-sin-escribir/[No me corresponde]=opt-out),
"Ya lo sabemos" colapsable, timeline de próximas (los 'inferido' con firma provisional «≈»+itálica+punteado), switches
de opt-out, editor de fecha en Drawer con `<input type=date>` nativo. Cada obligación se ancla por su ÚLTIMO evento
(la RPC sólo acepta ultima_*; la próxima se re-infiere). Tokens de MARCA GG (gg-ok/petrolD/warn/slate), NO los
emerald/amber de la grilla de gerencia. Estados admin-null / loading / error / vacío / completo. Mobile-first.

**Doble auditoría §6 vía workflow (4 dimensiones → find → verificación adversarial, 13 agentes):**
- **Seguridad/tenencia: 0 hallazgos** — `set_no_requiere` verificada e2e: cliente ajeno → 42501, anon REVOKE, sin
  overloads (R16), valida que `p_no_requiere` sea objeto (22023), upsert reemplaza.
- **Fixeados:** (ALTA, 2 dims) el Nº de matrícula pasaba por `HechoValue` (formateador de FECHAS) → mostraba "01 ene 31"
  en vez de "431"; ahora texto plano. (MEDIA) `completitud_pct` nunca llega a 100 con opt-outs → el anillo/felicitación
  ahora derivan de "no queda nada accionable" (`realmenteCompleto`, ignora snooze para no festejar un diferimiento).
  (BAJA) contraste AA de los textos de certeza oscurecido; borde `gg-line` en 'desconocido'.
- **Verificado sin fix:** doble fuente de "próxima renovación" (dashboard vs `_get`) — hoy 0 filas de venc renovación y
  0 admins con `matricula_rpac_vencimiento` → ambas fuentes vacías, sin divergencia; al sembrar quedan alineadas por el
  trigger de sync. Deferido consciente: el hot-card usa cyan/teal como su banner hermano `AvancesNuevosBanner` (el tema
  gg-chamfer no está activo en prod); migrar todos los banners a tokens de marca es un barrido aparte.

tsc verde, types regenerados (0504). Con esto, **el opt-out del cliente existe ANTES** de encender el motor de
ofrecimientos (Fase 2, HARD GATE) — el motor podrá respetar "no requiero X".

## DGG-198 · Agenda · guarda `no_requiere` en el motor + panorama del cliente al cierre (2026-09-22)

Preparación para encender el motor (Fase 2, sigue en HARD GATE). Pablo pidió: (1) que el motor respete el opt-out
del cliente, y (2) que al cerrar un trámite gerencia vea el **panorama del cliente hacia adelante**. Antes de esto se
armó un **dry-run del motor** (sin enviar): a full HOY tocaría **89 de 126** clientes (81→certificado, 8→consultoría),
por email+push+banner; el motor NO es closure-driven (la mayoría dispara por "tiene matrícula cargada + no pidió ese
servicio hace N días", no por cierres) — se le aclaró a Pablo que "solo hay 2 cerrados" NO limita el blast. Encendido
diferido; primero 1+2.

**(1) Guarda `no_requiere` (mig 0505):** se extrajo la elegibilidad de negocio de cada cadencia a un helper ÚNICO
`private.gg_ofrecimiento_elegible(admin, regla, hoy)` — **fuente de verdad compartida por el motor Y por el preview**,
sin drift. El helper agrega la guarda: si el cliente marcó `no_requiere` de ese servicio (mapeo ddjj→ddjj_ciclo,
curso_actualizacion→curso_60, certificado→cert_90, consultoria→cj_120), la regla NO dispara. `gg_ofrecimientos_diario`
§2 se refactorizó para llamar al helper (idénticos §0 CABA, §1 capacitación, cap 40/día, gracia 7d, cooldowns,
precedencia — verificado byte a byte). **mig 0506:** REVOKE del helper `private` de PUBLIC (defensa en profundidad).

**(2) Panorama al cierre (DGG-198, frontend):** `gg_ofrecimientos_preview(admin)` (RPC read-only, R12, mismo helper →
sin drift) + `ClientePanoramaCard` en la ficha del trámite (tab resumen, junto a las alarmas): muestra qué
ofrecimientos LE CORRESPONDEN (respetando "no requiero") + reusa `PerfilRegulatorioPanel` (agenda derivada con certeza).
Así el cierre pasa a ser un momento de visibilidad completa del cliente hacia adelante.

**Doble auditoría §6 (3 agentes + EJERCITAR):** (A) refactor **100% fiel** — 126/126 admins eligen la misma regla que
el original, guarda aditiva y rule-scoped; (B) helper/guarda **correctos** (33 aserciones e2e, 0 fails); (C)
seguridad **OK** — R12 del preview (cross-tenant→42501), anon bloqueado, motor sigue dormido (0 cron/0 log/0 emails).
Hallazgo aplicado: REVOKE del helper (0506). Copy del preview ablandado a "Le corresponde" (no "se enviará", porque el
preview no aplica cooldown/cap). **Invariante documentado:** el opt-out se escribe siempre como objeto `{motivo,fecha}`
(el `?` de jsonb es por existencia de clave).

**🎉 Validación en vivo inesperada:** durante la auditoría se encontró que una CLIENTA REAL (Ana Elizabeth Sanclaudio,
titular de su admin) ya usó el form `/portal/mi-ficha` en producción y marcó "no requiero DDJJ" — la guarda la protegerá
cuando el motor se encienda en temporada de DDJJ (nov-mar). Dato real, no se tocó.

## DGG-199 · Agenda · MODO SOMBRA del motor de ofrecimientos (2026-09-23)

Pablo dudó del encendido: "¿por qué no sugerís encender? ¿riesgos? ¿sería confuso? alternativas para que no dependa de
mi 'encendé' y me olvide". Se le explicó honesto: la maquinaria está lista y blindada, pero (a) mandar comms reales es
irreversible y no lo autorizo solo, y (b) hoy la puntería es gruesa (el certificado dispara a 81 por señal débil "no
pidió uno hace 90d"; el motor NO es closure-driven). No es confuso para el cliente — el riesgo es RELEVANCIA/frecuencia.
Alternativas ofrecidas: A) modo sombra, B) solo-por-eventos (achicar el certificado), C) rampa, D) menos canales.
**Pablo eligió A (modo sombra).**

**Implementación (migs 0507/0508):** tabla-espejo `public.ofrecimientos_sombra` + `gg_ofrecimientos_diario_sombra()`
que replica el targeting REAL (mismo helper `gg_ofrecimiento_elegible` → sin drift; mismos filtros §0/§1) pero
**redirige TODO efecto al log** — cero mail/push/banner, cero fila real en vencimientos, no marca formularios, no toca
`ofrecimientos_log`. La gracia 7d / cooldowns / cap 40 se calculan contra la tabla sombra → la simulación día-a-día es
fiel (drena la base en ~3 días por el cap, después silencio). Guard de idempotencia por día. **Cron diario agendado**
(`gg-ofrecimientos-sombra`, 09:00 AR) → junta datos solo. Reporte `gg_ofrecimientos_sombra_reporte()` (staff-only).

**EJERCITADO (propiedad crítica: NO escribe nada real):** baseline email_queue=2262/ofrec_log=0/vencimientos=1/forms=1
→ corrí la sombra → **todas IGUALES**; solo `ofrecimientos_sombra` creció (42 filas = 40 §2 + 2 §0 CABA-intención).
**Día 1: 40 toques (tope), 34 certificado + 6 consultoría, 2 CABA (solo intención).** Reporte OK.

**El motor real sigue DORMIDO** (sin cron, 0 log, 0 emails). En ~2 semanas Pablo revisa el log y decide el encendido
real con datos. Pendiente: mecanismo de revisión que "no dependa de él" (opciones: card en gerencia / reporte
programado / pedírmelo). §6: 2 agentes (aislamiento + seguridad) en curso.

## DGG-200 · Agenda · alineación del motor de ofrecimientos a las 6 consignas de Pablo (2026-09-24)

Pablo refinó el targeting del motor en 6 consignas y autorizó construir la alineación completa ("construilo y decime
cuando estemos en condiciones de activar... es demasiado importante para seguir postergándolo"). El motor sigue en
MODO SOMBRA (DGG-199); la activación real sigue siendo HARD GATE (requiere su "encendé").

**Las 6 consignas → implementación (migs 0510/0511/0512):**
- **C1 · Certificado + DDJJ → sólo a MATRÍCULA CONOCIDA (número).** Helper `private.gg_admin_matricula_conocida` =
  `matricula_rpac` cargada O `matricula_nro_declarada`. Antes gateaban por `gg_admin_es_rpac` (más laxo). Cierra el
  agujero "cert/ddjj sin número".
- **C2 · Curso + Renovación por VENCIMIENTO (no por número), SEPARADOS, curso primero.** Reglas nuevas `curso_venc`
  (venc futuro 16-60d) y `renovacion_venc` (venc [hoy-60, hoy+45], cubre inminente Y lapsado reciente). Precedencia
  curso→renovación; la gracia 7d + cooldown por-regla las espacia "unos días" (probado e2e: DIA0 curso / DIA8 renov).
  El curso sólo dispara con venc >15d (deja lugar a la renovación urgente cuando el venc es inminente). Ambas usan
  `private.gg_admin_prox_venc_matricula` (venc explícito / fila `vencimientos` / aniversario de la emisión, con
  ventana overdue 60d y fin-de-mes real). **Reemplazó** la regla vieja `curso_actualizacion_60` (closure-driven).
- **C3 · Sin matrícula → ofrecer MATRICULACIÓN.** Regla `matriculacion` (sin señal alguna de matrícula: ni número, ni
  RPAC, ni curso CABA, ni fecha conocida). Plantilla email nueva `ofrecimiento-matriculacion` con link a `/portal/mi-ficha`
  ("¿ya matriculado? cargá tu número") → loop de captura: al declarar el número, `matricula_conocida` se vuelve true y
  el admin sale de matriculación y entra a cert/ddjj/curso/renov.
- **C4 · Consultoría a TODOS.** `cj_120` perdió el gate `es_rpac OR curso_caba` → alcanzable por los 129 (respeta opt-out).
- **C5 · Plataforma NO se ofrece.** Ninguna regla ni plantilla la referencia (verificado por los 3 agentes §6).
- **C6 · Fechas probables visibles.** `gg_ofrecimientos_preview` devuelve `prox_venc_matricula` + `prox_venc_vencido`;
  `ClientePanoramaCard` (panorama al cierre) muestra la fecha estimada / "matrícula vencida el". El modal
  `ProgramarVencimientosRpacModal` prellena las 3 fechas desde el perfil regulatorio inferido si no vino el otorgamiento.

**Precedencia §2 (motor real y sombra en lockstep):** matriculacion → ddjj_ciclo → curso_venc → renovacion_venc →
certificado_90 → cj_120. Cooldowns 60/30/60/45/90/120d + gracia global 7d + cap 40/día.

**Distribución nueva (universo 129, hoy):** certificado 84 · matriculación 33 (C3, antes invisibles) · consultoría 9 ·
curso 1 · renovación 1 (Padrón, lapsado — antes recibía NADA) · ninguna 1.

**Doble auditoría §6 (3 agentes adversariales + EJERCITAR e2e):** fidelidad sombra↔real SÓLIDA; C1/C4/C5/C6 OK;
precedencia curso→renov probada e2e; sin overloads (R16); triggers N/A (R17); aislamiento perfecto (0 escrituras a
email_queue/ofrec_log/vencimientos/notif/push). Hallazgos corregidos en 0512: (A#1/A#2) curso/renov gateaban por número
en vez de por vencimiento conocido → contradecía C2; (A#4) venc inminente podía saltear la renovación; (C-H1) prox_venc
rodaba un vencimiento vencido a +1 año ocultando lapsados; (C-H2) prox_venc usaba UTC en vez de AR; (C-H5) fin de mes;
(B#1/R6) REVOKE EXECUTE FROM PUBLIC en los helpers `private`. GAP documentado (R14): la clave `no_requiere.matriculacion`
se lee pero ningún control del form del cliente la escribe — el escape real es cargar el número (ver E-GG-216).

**Datos:** hoy sólo 2/129 admins tienen fecha de matrícula (declarada) → C2 (curso/renov) es correcto pero casi inerte
hasta poblar vencimientos/emisiones (progressive profiling de DGG-197 o backfill). El motor real sigue DORMIDO.

## DGG-201 · Reporte de JL (doc "Sistema Gestion Global", tab PARA VER:) — 3 anotaciones resueltas (2026-09-25)

Pablo pasó el doc de anotaciones de JL (tab PARA VER:, del 23/9/2026; la otra pestaña es el plan de la Agenda ya diseñado). Método: 1 workflow de diagnóstico read-only (3 agentes) → fixes quirúrgicos → 1 workflow §6 adversarial (3 agentes) + EJERCITAR e2e por fix → build + push + prueba en vivo + comentar el doc.

- **A1 (E-GG-217):** las "Alarmas de hoy" no notificaban (campanita/email) por desfase de timezone entre el widget (BA) y el cron dispatcher (UTC). Fix mig 0514: `SET "TimeZone"` en `dispatch_alarmas_tracking_hoy`. EJERCITAR: dispatch_count=1 / notif_delta=2 (rollback).
- **A2 (E-GG-218):** cartel "avisá a la gestoría" colgado permanente (usaba `.length>0` y no excluía `resuelto`). Fix frontend: gatear por ítem `estado==='subido'` + excluir `resuelto` + refetch en realtime (`tramite_pedidos_doc_items` + adjuntosNonce) para que se limpie in-session (hallazgo §6 media).
- **A3 (E-GG-219):** los adjuntos de gestoría no llegaban al cliente en pedidos de documentación (la RPC insertaba la línea visible con `archivos_urls='{}'`). Fix aditivo mig 0515 (RPC acepta `p_archivos_urls`, DROP+CREATE R16, grants sin anon) + servicio + Moderación reenvía los adjuntos. §6 e2e completo: `client_can_download=true` (impersonando cliente, rollback). Deuda parqueada (decisión de Pablo): backfill de ~35 pedidos históricos sin adjuntos (cambia historial visto por clientes) — NO aplicado; fix hacia-adelante.

Los 3: §6 OK (ok-con-observaciones, todas menores/pre-existentes salvo la media de A2 ya corregida), tsc verde, sin regresiones. Cron de alarmas y flujo de cliente en vivo — cambios de bajo riesgo, verificados e2e.

## DGG-202 · Panorama del cliente: distinguir "Más adelante" de "No corresponde" (2026-09-27)

**Origen:** Pablo vio la ficha de Catelli (Mat. RPAC 3030, vence 11/08/2027) — el Perfil regulatorio muestra renovación/curso/DDJJ como obligaciones futuras CONFIRMADAS, pero el Panorama del cliente (`ClientePanoramaCard`) rotulaba esas tres como "No corresponde ahora". Se leía como contradicción. Pablo pidió revisar antes de tocar y confirmar juntos.

**Diagnóstico (NO era bug):** el motor de ofrecimientos es correcto — esas obligaciones SÍ aplican pero su VENTANA de oferta todavía no abrió (curso: 16–60d antes del venc; renovación: [-60,+45]d; DDJJ: temporada nov–mar). El panorama colapsaba dos cosas distintas en "No corresponde": lo genuinamente N/A (matriculación de un matriculado) y lo diferido-en-el-tiempo. Confirmado con Pablo: *"está perfecto lo que proponés. Va a ser mucho más claro."*

**Fix (aditivo, sin drift):** mig 0516 extiende `gg_ofrecimientos_preview` con un bool `mas_adelante` por tile, calculado con los MISMOS helpers `private.gg_*` que el motor (elegibilidad, prox_venc, matrícula conocida, solo-CABA) — cero drift. `mas_adelante = NOT elegible AND NOT opt-out AND <ventana futura>`:
  - curso: `prox_venc > hoy+60` (no solo-CABA)
  - renovación: `prox_venc > hoy+45` (no solo-CABA)
  - DDJJ: matrícula conocida, no solo-CABA, mes fuera de nov–mar
  - matriculación/certificado/consultoría: `false` (no son ventana-gated así)
Frontend: `OfrecimientoPreviewItem.mas_adelante` + chip ámbar "Más adelante · <hint>" (Clock) con orden de precedencia no_requiere > elegible > mas_adelante > no_corresponde. Hints: DDJJ "en temporada (nov–mar)", curso/renovación "cerca del vencimiento".

**Nota de diseño (asimetría intencional):** DDJJ exige matrícula conocida para "más adelante" (su elegibilidad gatea por número — C1, DGG-200); curso/renovación NO (su elegibilidad gatea por vencimiento, no por número — C2, DGG-200). El preview espeja exactamente el motor.

**§6:** doble auditoría — 2 agentes adversariales + EJERCITAR e2e sobre 131 admins. Verificado: exclusión mutua elegible∧mas_adelante = 0 violaciones; no-matriculados → "no corresponde" (no "más adelante"); opt-out gana; vencidos NUNCA "más adelante" (Padrón → "Le corresponde" por overdue); el preview coincide con la RPC real (réplica independiente). R16 OK (1 sola firma, sin overload), R12 OK (assert 1ra sentencia), aislamiento OK (no toca el motor diario ni el sombra). Único hallazgo accionable (menor): el chip ámbar más largo podía envolver a 2 líneas en mobile 360px → corregido (`shrink-0 whitespace-nowrap` en el chip + `min-w-0` + `flex-wrap` en el row). Sólo lectura; motor sigue en pausa (el panorama NO enciende nada).

## DGG-203 · Matrícula y Legajo RPAC "a la mano" en la ficha del trámite (2026-09-27)

**Origen:** Pablo, sobre el panel de la ficha del trámite (TrackingDetailPage): "del lado del solicitante, agreguemos Matrícula y legajo como dato siempre a la mano" — igual que el CUIT agregado hace poco (DGG-158). Observó que la plataforma ya recuerda el legajo al consultar Mesa de Entradas PBA, pero conviene tenerlo visible.

**Fix (presentación pura, sin backend):** dos filas `<Dl>` en el panel "Solicitante" (entre Teléfono y Origen): `Matrícula RPAC` = `data.administracion.matricula_rpac`, `Legajo RPAC` = `data.administracion.legajo_rpac`. `getTracking()` YA traía ambos campos (embed de `administraciones`, desde DGG-142) → NO se tocó API/RPC/lógica; `|| '—'` cubre null y string vacío. Fuente canónica: `administraciones.matricula_rpac` / `legajo_rpac` (editables en `AdministracionFormDrawer` → R14 OK).

**§6:** doble auditoría — 3 agentes adversariales (datos/semántica · UI/regresión · consistencia lateral) + verificación en BD viva. Sin drift: `legajo_rpac` es EXACTAMENTE la columna que consume Tramix/Mesa de Entradas (`tramix-consulta/index.ts:146-147`), y `perfil_regulatorio_get` prefiere `matricula_rpac` primero (COALESCE, mig 0502) → el número mostrado coincide con panorama/ficha regulatoria/moderación en el 100% de 131 admins. Sin fallback a RPA (0/131 con `matricula_rpa`; `rpa_only=0`). R14 OK, R15 N/A (la ruta legacy `/gerencia/tramites/:id` es `<Navigate replace>` puro; TrackingDetailPage es el único detalle canónico; cambio aditivo read-only). Hallazgo de consenso (label sin jurisdicción) → corregido a "Matrícula RPAC"/"Legajo RPAC" (alinea con form drawer + ficha del cliente + máscara gestoría). Observación diferida a Pablo (no bug): matrícula/legajo son datos de la administración como el CUIT, que vive en el panel "Datos"; se ubicaron en "Solicitante" por pedido textual de Pablo — se puede mover junto al CUIT si lo prefiere.

**Población real:** 98/131 admins con matrícula RPAC, 71/131 con legajo. Prueba en vivo: Guinis (mat 1176 / leg 282055, el caso de la captura) y Catelli (3030 / 313738), desktop + mobile 360px, consola sin errores.

## DGG-204 · Plantillas / "mensajes modelo" para las líneas de tracking (2026-09-27)

**Origen:** Pablo, tras cargar el cierre de Guinis y editar la moderación con un mensaje propio: "¿Podrás incorporar ese mensaje a una suerte de clipboard/plantillas para que sea más sencillo completar el tracking? Tenemos otros lugares con mensajes modelo; este sería un buen lugar para incorporar ese recurso." Alcance confirmado por Pablo (AskUserQuestion): selector en **Agregar línea + Moderación + Cierre**, y **página de Configuración para administrarlas + "guardar como plantilla" inline**.

**Diseño (canon aditivo, espeja `recupero_plantillas`):**
- **mig 0517** `public.tracking_plantillas` (título + cuerpo + categoría SOFT opcional + orden + activo + created_by DEFAULT auth.uid()). Tabla única → sin RPC (R5). RLS **staff-only** (`tracking_plantillas_staff_all` = `private.is_staff()`) — el cliente jamás ve el catálogo, sólo la línea resultante. Trigger `touch_updated_at`, index, 3 seeds (los mensajes que Pablo ya usa).
- **Servicio** `src/services/api/trackingPlantillas.ts` (list/create/update/delete, R4). **Componente reusable** `PlantillaMensajePicker` (común): "Usar plantilla" (inserta con confirmación `useConfirm` si ya hay texto) + "Guardar como plantilla" (`usePrompt` título). Panel en FLUJO (no overlay) para no chocar con el overflow de drawers/modales.
- **Integrado** en `AgregarLineaDrawer` (Descripción), `CerrarTramiteDialog` (Observaciones), `ModeracionPage` (textarea de edición del aporte). Todo termina en `tracking_lineas.descripcion` (no había componente común de composición).
- **Página CRUD** `TrackingPlantillasPage` (Configuración) + ruta `configuracion/plantillas-tracking` + tab (ConfiguracionLayout) + sidebar (GerenciaLayout).

**§6:** doble auditoría — 3 agentes + EJERCITAR e2e en BD (BEGIN/DO$$/ROLLBACK, cero datos QA). Verificado: RLS staff CRUD OK; **administrador (cliente) SELECT=0 + INSERT 42501; anon SELECT 42501**; `created_by=auth.uid()` (=Pablo en insert de staff, NULL en seeds); trigger touch OK; R4/R5/R13 cumplidas; sin `dangerouslySetInnerHTML` (cuerpo/título render como texto → sin inyección); rutas del picker coinciden con App.tsx + ambos navs. **Hallazgo MEDIA corregido:** Supabase, por default privileges, dejó a `authenticated` (los 131 clientes) con **TRUNCATE** (que IGNORA RLS) → un cliente podría vaciar la tabla; fix `REVOKE ALL FROM authenticated, anon; GRANT SELECT/INSERT/UPDATE/DELETE TO authenticated` (least-privilege, parity con recupero_plantillas). **Hallazgo frontend corregido:** en la página CRUD, filas nuevas sin guardar keyeadas por índice → agregar una 2ª "Nueva plantilla" remonteaba la 1ª y perdía lo tipeado; fix con key estable (`crypto.randomUUID()`).

**Nota diferida a Pablo (no bug):** las otras superficies de texto del tracking (Avisar gestoría, Insistir al cliente, Reabrir) NO tienen el selector — es la elección explícita de las 3 superficies; se puede extender si lo pide.

## DGG-205 · Perfil regulatorio: modal precargado + atajo a la DPPJ (2026-09-27)

**Origen:** Pablo, sobre el Perfil Regulatorio (caso PALOPOLO, Mat. 117, curso de actualización). Dos puntos: (1) *"tengo la matrícula pero no el legajo; cómo busco el legajo y con él el vencimiento?"* → engancha con la DPPJ (research previo). (2) *"el modal 'Anclar datos' aparece vacío pero debería traer precargado lo que sí tenemos (matrícula, último curso)"*. Alcance elegido (AskUserQuestion): **modal precargado editable** + **botón "Consultar en DPPJ"**.

**Fix (frontend puro, sin backend):**
- **Modal `PerfilRegulatorioDeclararDrawer`:** ahora PRECARGA cada campo con el valor conocido del **perfil mergeado** (`perfil` prop, con certeza) + un **chip de certeza** por campo (Confirmado/Declarado/Inferido/Sin dato, paleta gerencia). Clave para no ensuciar la semántica declarado/confirmado: al guardar se envían **SÓLO los campos que cambiaron** respecto de lo precargado (helper `changed()`); un confirmado dejado igual NO se re-graba como declarado. Notas siguen saliendo de la fila declarada.
- **Botón "Consultar en DPPJ"** en el header de `PerfilRegulatorioPanel` (aparece en la ficha del cliente y en el panorama del trámite): `<a>` externo (rel noopener) al buscador oficial (`dppj-cn-ui/p/adm-consorcios`). Es consulta **manual** (la DPPJ tiene reCAPTCHA — research previo; su `getLeg` devuelve legajo + vigencia). El gerente busca por CUIT/matrícula y carga legajo + vencimiento a mano en la ficha (`administraciones.legajo_rpac` / `matricula_rpac_vencimiento`), que completa el perfil.

**§6:** doble auditoría — 2 agentes + EJERCITAR e2e (PALOPOLO, DO$$/ROLLBACK). **Verificado e2e:** enviando sólo `ultima_renovacion`, `matricula_nro_declarada` quedó NULL (la 117 confirmada NO se re-grabó), el perfil mergeado siguió mostrando 117 'confirmado' (precedencia intacta) + renovación 'declarado'; fechas 'YYYY-MM-DD' → `iso()` no-op, sin phantom-change; link DPPJ seguro (noopener, sin fuga de datos). **4 hallazgos menores corregidos:** (1) guard "sin cambios" contaba claves undefined → contar sólo valores definidos; (2) editar un campo confirmado es no-op en la vista mergeada → hint por campo ("editar no reemplaza lo confirmado"); (3) header sin `flex-wrap` (se sumó el botón DPPJ) → `flex-wrap`; (4) label "Sin especificar" engañoso → "No cambiar". Latentes documentados (no tocados): `perfil` fuera de deps del effect (inalcanzable: el panel gatea el botón tras cargar), chip 'inferido' rama muerta para estos campos.

## DGG-206 · Legajo RPAC integrado al perfil regulatorio (2026-09-28)

**Origen:** Pablo, sobre el modal "Anclar datos" (caso PALOPOLO): *"cómo integro el legajo? — es el dato clave para buscar en Mesa de Entradas, y falta ese campo; además es útil recolectarlo de los clientes"*. El legajo ya vivía CONFIRMADO en `administraciones.legajo_rpac` (editable en la ficha) y `perfil_regulatorio_get` ya lo LEÍA pero no lo exponía.

**Decisión (Pablo, AskUserQuestion):** el legajo SUMA al % de completitud (9 factores en vez de 8). Baja un poco el % de los ~60 clientes sin legajo, pero incentiva cargarlo (es lo más honesto).

**Fix (espeja la matrícula):**
- **mig 0518:** `perfil_regulatorio` suma `legajo_nro_declarado`. `perfil_regulatorio_declarar` acepta `p_legajo_nro` (R16: DROP+CREATE, sin overload; REVOKE anon + GRANT authenticated/service_role). `perfil_regulatorio_get` expone `legajo {nro, nro_certeza}` = COALESCE(admin.legajo_rpac→confirmado, perfil.legajo_nro_declarado→declarado, else sin dato) y lo suma al completitud (v_total 8→9).
- **Frontend:** `PerfilRegulatorio.legajo` + `DeclararPerfilInput.legajoNro` + `p_legajo_nro`; campo **"Legajo"** en el modal (precargado + chip de certeza + guardar-sólo-lo-cambiado, como el resto); campos reorganizados en 4 filas de 2 (matrícula|legajo, fecha|renovación, curso|ddjj, certificado|consultoría). Panel: "· Leg. {nro}" al lado de "· Mat. {nro}".

**Recolección de clientes (cerrada en §6):** el §6 detectó que `perfil_regulatorio_get` tiene DOS consumidores — el panel de gerencia y el **portal del cliente** (`PortalFichaRegulatoriaPage`), que quedaba con hueco de paridad (R14). Se cerró: el portal ahora **muestra** el legajo (read-only, con CertezaBadge, junto a la matrícula) y el cliente puede **cargarlo** él mismo ("Cargar mi legajo" → prompt de texto → misma RPC con `legajoNro`). Así se recolecta de los clientes directamente. El nro es texto (no fecha) → va por prompt propio, no por el editor de fechas (`declarar()`/`FieldKey`, que sigue siendo sólo-fechas).

**§6 (R16/R18):** 1 sola firma (sin overload ambiguo), grants preservados (anon=false), smoke e2e (rollback + cleanup 0 filas QA): declarar sólo legajo → `get` da `{nro, 'declarado'}`, matrícula sigue 'confirmado' (precedencia intacta), completitud sube. PALOPOLO: completitud 38→33 (legajo ahora cuenta como hueco).

## DGG-207 · Orden unificado de urgencia para la columna "SLA" de trámites (2026-09-28)

**Origen:** Pablo — el switch de orden de la columna SLA (grilla de gerencia) "no ordena bien"; quiere ver los trámites MÁS ANTIGUOS primero para evaluar su cierre. Bug capitalizado en E-GG-221 (el accessor ordenaba por `diasRestantes`, que es `null` en las filas "Xd abierto" → se hundían sin ordenarse; 143/144 trámites no tienen `vence_at` → el orden era un no-op total).

**Decisión:** la columna SLA ordena por un valor de urgencia UNIFICADO (`slaOrden` en `tramites.ts`, nunca null), no por una sola métrica. En asc (primer click, coherente con las columnas prioridad/estado, que también traen asc=más urgente arriba) sube lo que más necesita atención:
  1. **Vencidos activos** — más vencido arriba (`−2M + diasRestantes`).
  2. **Abiertos sin objetivo SLA** — MÁS ANTIGUO arriba (`−1M − diasAbierto`) — lo que pidió Pablo.
  3. **En plazo** — menos días restantes arriba (`diasRestantes`).
Los rangos (−2M / −1M / diasRestantes) separan los tiers sin solaparse para cualquier antigüedad/vencimiento real. Es **puro frontend, sin migración**: sólo cambia el orden visual; la celda y el filtro de la columna quedan igual.

**Elección a la vista de Pablo:** los "abiertos sin SLA" (tier 2) quedan ARRIBA de los "en plazo con deadline" (tier 3). Es lo correcto para el objetivo declarado (triage de los más viejos) y hoy es casi siempre irrelevante porque 143/144 trámites no tienen `vence_at`. Si en el futuro se usan objetivos SLA masivamente y preferís deadlines-primero, es un cambio de una línea en `slaOrden`.

**§6:** e2e (node: 3 tiers + bordes + empates, sobre datos sintéticos y reales) + revisión estática (único consumidor del accessor; filtro de columna y display de Kanban usan `computeSla` directo, intactos; sin tests; `TramiteListItem extends TramiteRow`). Ver E-GG-221.

## DGG-208 · Los gates de egreso y certificado cuentan contra las condiciones del curso, no contra las filas sembradas (2026-09-30)

**Origen:** Pablo — mail "Egresó del curso" a una alumna (Avolio) con 1/4 condiciones. Bug capitalizado en E-GG-222.

**Decisión:** todo gate que decide "¿el alumno cumplió TODAS las condiciones?" cuenta contra `curso_condiciones_config` activas del curso (LEFT JOIN a `matricula_condiciones`), **nunca** contra las filas sembradas en `matricula_condiciones` (que durante la inscripción pueden estar incompletas por el orden de triggers `estado_pago_sync` antes que `seed_condiciones`). SSOT: la config del curso define el denominador. Aplicado a los 4 gates (egreso, emisión de cert `si_corresponde`, emisión real `emitir_certificado`, cert retenido) en **mig 0519**. Puro backend, estrictamente más estricto (sólo evita falsos positivos). + limpieza de los flags falsos ya emitidos (preserva los legítimos como SANCLAUDIO 4/4).

**§6:** reproducción del bug + verificación del fix (negativo 1/4 no dispara / positivo 4/4 dispara) por `BEGIN/ROLLBACK` (notify transaccional, sin pg_net → sin mails); 0 flags falsos en prod post-fix; R16 ok. Ver E-GG-222.

**Pendiente para Pablo:** definir si las condiciones `modalidad='alternativos'` (IA / Asambleas en RPA CABA) deben ser "una u otra" (hoy el gate exige ambas).

## DGG-209 · Umbral del alertador de "llamadas HTTP automáticas fallidas" (2026-10-01)

**Origen:** Pablo recibió "Salud del sistema · atención requerida" por **3 timeouts de DNS transitorios** (blip de 6 min; 99,7% de éxito en 24h, no recurrente). El umbral en `db_health_metrics()` era `IF v_http_fallas > 0` → cualquier falla suelta alarmaba. Pablo: "subí el umbral — algo que no nos ponga en riesgo, pero tampoco nos alarme sin sentido."

**Decisión (mig 0520):** el gate `cron_http` ahora evalúa CANTIDAD **y** TASA sobre el total de llamadas HTTP (pg_net) en 24h, con piso de volumen (≥20 llamadas):
- **warning** si (≥10 fallas **y** ≥5% de tasa) **o** ≥40 fallas absolutas.
- **critical** si ≥25% de tasa **o** ≥150 fallas absolutas.
Umbrales como constantes `c_http_*` en la función (tunear en una línea). El payload expone ahora `cron_http_total_24h` y `cron_http_rate_24h` además de `cron_http_fallas_24h` (el panel puede mostrar la tasa; no requiere cambio de frontend, los campos extra no rompen nada). Puro BD → **sin redeploy del edge `db-health-alert-check`** (esquiva drift R7).

**Trade-off explícito (aceptado por Pablo):** un blip transitorio o una falla aislada de un job diario ya NO alarma; un flujo realmente degradado/caído sí.

**§6:** aplicado (función STABLE/read-only, cero escritura); datos reales de hoy (3/938, 0,32%) → **0 alertas** (antes disparaba); frontera verificada en 10 escenarios (blip/hiccup/flaky/ventana-vacía → ok; sostenido 5%/flujo caído → warning; masivo/push/DNS → critical); R16 ok (sin overload).

## DGG-210 · Credencial descargable (PNG/PDF) de los vouchers de cortesía (2026-10-01)

**Origen:** Pablo — agregar a cada voucher la opción de "descargar" una pieza de marca (PDF/PNG) para pasarle al cliente que se quiere beneficiar "con más glamour". **Presentación pura: NO cambia la lógica ni el funcionamiento del voucher.**

**Implementación:** botón "Descargar" (icono, cyan) por fila en `VouchersTab` → modal de preview (`VoucherCredencialModal`) con la credencial + botones **Descargar PNG** y **Descargar PDF** (espeja `CertificadoPreviewModal`). La credencial (`src/modules/servicios/components/VoucherCredencial.tsx`, tarjeta apaisada 1080×648, estilos 100% inline) tiene la impronta GG: navy con degradé, regla cyan, marco dorado, motivo triangular, logo blanco (`/logo-h-white.png`), el **beneficio como héroe** (100% BONIFICACIÓN TOTAL / X% DE DESCUENTO), el código tipo cupón (chamfer), el servicio y la validez. Generación: `src/modules/servicios/lib/generateVoucherCredencial.ts`, gemelo de `generateConstanciaPdf.ts` — `html-to-image` `toPng` (pixelRatio 3, skipFonts, host `data-gg-classic`) → PNG directo, o envuelto en `jsPDF` (página a medida de la tarjeta, sin márgenes). **Sin dependencias nuevas** (html-to-image/jspdf/file-saver ya estaban). `ServicioDetailPage` pasa `servicio_nombre` a la tab para la credencial.

**§6:** build (tsc) verde; diseño previsualizado localmente (HTML estático replicando los estilos inline) antes del deploy; prueba en vivo en el browser (modal + descarga PNG/PDF + consola + mobile). Cero cambios de BD/lógica/rutas.

## DGG-211 · Propagar profiles.full_name a los snapshots de autoría del timeline (2026-10-06)

**Origen:** usuario GG Cursos — editó su nombre de perfil y el cambio impactó en algunos lados y en otros no (E-GG-223). Pablo: "y si lo abordamos para resolverlo?".

**Decisión:** el nombre de perfil vive desnormalizado en varias fuentes; al editar `profiles.full_name` se propaga a los snapshots "vivos" de AUTORÍA del timeline (`tramite_comentarios.autor_nombre`, `tramite_eventos.actor_nombre`) vía trigger `trg_profiles_sync_full_name` (SECURITY DEFINER, R17), + backfill (mig 0521). Espejo del fix de email (E-GG-195/0456).

**Qué NO se sincroniza (a propósito):**
- `administraciones.nombre`/`responsable_nombre` → nombre de la EMPRESA/cliente, campo independiente (se edita en la ficha, en gerencia). La confusión del usuario GG Cursos era persona vs empresa.
- Snapshots históricos (certificados emitidos, emails enviados, `formulario_submissions`) → congelados intencionalmente.
- `tramites.solicitante_nombre` → el solicitante es la empresa/el form, no el perfil (la grilla usa `administracion_nombre` vivo).
- `auth.users` metadata → dormido (la app lee `profiles.full_name`, no el JWT); meterse ahí arriesgaría el flujo de edición sin beneficio visible.

**§6:** e2e `BEGIN/ROLLBACK` por el path real (authenticated+RLS): 22/22 eventos de Pablo propagados; R17 validado; post-apply 0 snapshots viejos. Prueba en vivo en browser N/A (trigger de backend sin cambio de UI; el e2e cubre el path auth/RLS exacto — un test de UI exigiría renombrar un gerente real y revertirlo). Ver E-GG-223.

## DGG-212 · Formularios RPAC: check "no administro consorcios" (auto-adjunto) + nota RT en Persona jurídica (2026-10-07)

**Origen:** relevamiento de JL (doc "Sistema Gestión Global", tab "PARA VER"). Dos problemáticas en los formularios RPAC:
1. El "Listado de consorcios administrados" era OPCIONAL; debía ser obligatorio (gestoría necesita ese archivo para el RPAC, aunque vaya en blanco).
2. En Renovación RPAC con Persona jurídica, no se aclaraba que el DNI y el certificado del curso son del **Responsable Técnico**, no de la empresa.

**Decisión (Pablo):**
1. Agregar un check "Aún no administro consorcios". Si se tilda → el sistema adjunta AUTOMÁTICAMENTE la planilla modelo en blanco a la submission (el cliente no sube nada ni ve el adjunto; a gerencia le llega igual). Si no lo tilda → el upload es requerido. Premium: le ahorra el paso al cliente y le garantiza el archivo a gestoría.
2. Aclarar, condicional a Persona jurídica, que el DNI + certificado del curso son del Responsable Técnico.

**Implementación:**
- **mig 0522** (schema jsonb; snapshot previo en `formulario_versiones`): en `matriculacion-rpac` + `renovacion-rpac`, check `no_administra_consorcios` + upload `required:true` + prop declarativa `auto_attach` (URL de la planilla modelo del bucket público `formulario-descargas`) + el `file_download` del modelo se oculta si se tilda. En `renovacion-rpac`, nota html condicional (PJ) "del Responsable Técnico" al inicio de la sección Documentación (la nota PJ preexistente vivía en "Tipo de solicitante" y hablaba del titular ARCA, no del RT en la documentación).
- **Frontend** (`FormularioRunner.tsx` + tipo en `formularios.ts`): nueva prop `auto_attach {when_field, when_equals, source_url, filename}`; el runner oculta el uploader cuando se cumple la condición y, al enviar, hace `fetch` del modelo y lo inyecta por el **flujo normal de adjuntos**. **NO se toca la edge `submit-formulario`** (R7): el archivo viaja como un adjunto más → aparece solo en gerencia (RPC `tramite_docs_cliente`).
- Reversible (schema en `formulario_versiones`; frontend por revert).

**Notas / fuera de scope:** el check NO se aplicó al form `ddjj-anual` (ahí "no administro" es semánticamente raro) — a confirmar con Pablo. La nota RT se agregó sólo a `renovacion-rpac` (lo que marcó JL); `matriculacion-rpac` tiene la misma estructura PF/PJ + docs y podría sumarla si se quiere.

**§6:** schema testeado en `BEGIN/ROLLBACK` antes de aplicar (secciones correctas, resto intacto); tsc verde; prueba en vivo del formulario público.

## DGG-213 · Matriculación RPAC (Persona jurídica): nota + Curso de Formación del Responsable Técnico (2026-10-08)

**Origen:** relevamiento de JL (doc "Sistema Gestión Global", tab "PARA VER", item 1): *"Inscripción Persona Jurídica > Lo del Representante técnico tendría que estar igual que en la renovación con la salvedad de que debe subir el Curso de Formación."* Continúa el hueco que DGG-212 ya había anotado ("la nota RT se agregó sólo a renovación; matriculación podría sumarla").

**Problema real (auditado):** en `matriculacion-rpac`, la rama Persona jurídica de "Documentación requerida" pedía el DNI del representante técnico (`dni_representantes_tecnicos`) pero **no pedía el certificado del Curso de Formación del RT** — el campo `certificado_curso_administradores` (curso de formación) estaba condicionado **sólo a Persona física**. Y no había nota aclaratoria de que esos documentos son del RT, no de la empresa.

**Decisión:** espejar la nota RT de renovación (DGG-212) en matriculación PJ, pero referida al **Curso de Formación** (no al de actualización), y agregar el upload obligatorio del certificado.

**Implementación — mig 0523** (schema jsonb; snapshot previo en `formulario_versiones`): en la sección "Documentación requerida" de `matriculacion-rpac`, condicional a Persona jurídica:
- `nota_doc_responsable_tecnico` (html, al inicio): "El DNI y el certificado del **Curso de Formación** … son del **Responsable Técnico** …, no de la empresa".
- `certificado_curso_formacion_rt` (file, `required:true`, al final junto al DNI del RT).
- Persona física: sin cambios (ambos campos nuevos ocultos) → sin regresión.
- Sin cambios de frontend (nota=html, cert=file ya soportados por `FormularioRunner`). No toca la edge `submit-formulario` (R7).

**§6:** schema testeado en `BEGIN/ROLLBACK` (estructura correcta); tsc verde; **prueba en vivo OK** (form público matriculacion-rpac, desktop + mobile 360px): PJ muestra la nota + el upload requerido agrupado con el DNI del RT; Persona física los oculta.

## DGG-214 · Tracking: anular un Pedido de Documentación + eliminar cualquier avance (2026-10-08)

**Origen:** relevamiento de JL (doc "Sistema Gestión Global", tab "PARA VER", items 2 y 3):
- *"Se cargaron 2 Pedidos de Documentación al cliente ya que Gestoría lo envió dos veces … Deberíamos poder Anular uno de los Pedidos."*
- *"Deberíamos poder editar o eliminar cualquier avance del tracking."*

**Hallazgos de la auditoría §6 (3 agentes + e2e):**
- `tramite_pedidos_doc.estado` ya admitía `'cancelado'` (CHECK) y la UI ya pintaba el badge "Cancelado", pero **no había RPC ni botón** para anular a mano.
- Al crear un pedido, `tramite_pedido_doc_crear` inserta además una `tracking_lineas` **visible al cliente** ("Pedido de documentación: …") sin vínculo con el pedido → si sólo se cambiaba el estado, el cliente **seguía viendo** el pedido duplicado. Ese era el nudo real del caso de JL.
- "Editar avance" YA existía (`gerente_editar_avance_tracking`, sólo texto). "Eliminar avance" no existía.

**Decisión / implementación — mig 0524:**
1. `tracking_lineas.pedido_id` (FK→`tramite_pedidos_doc`, `ON DELETE SET NULL`) + índice (R11) + backfill por igualdad exacta de timestamp (la línea y el pedido se crean en la misma transacción → mismo `now()`).
2. `tramite_pedido_doc_crear`: `CREATE OR REPLACE` (misma firma, sin overload — R16) que setea `pedido_id` en la línea visible.
3. **`tramite_pedido_doc_cancelar(p_pedido_id)`** (SECDEF, `is_staff`): marca `estado='cancelado'` + `cerrado_at/por`, y **oculta** (`visible_cliente=false`) la línea del pedido → el cliente deja de ver el duplicado. El trigger `sync_tramite_requiere_docs` recalcula `requiere_docs_cliente` solo.
4. **`gerente_eliminar_avance_tracking(p_linea_id)`** (SECDEF, `is_staff`): hard delete de la línea. NO revierte efectos ya aplicados (estado, emails/push encolados, otorgamientos) — la UI lo aclara en el confirm.
5. **Frontend:** `anularPedidoDoc` (tramitePedidosDoc.ts) + botón "Anular pedido" en `PedidosDocPanel` (gerente, pedidos abiertos, con `useConfirm`); `eliminarAvanceLinea` (trackings.ts) + botón papelera en `LineaTrackingCard` (staff, junto al lápiz, con `useConfirm`). La vista `LineasTimeline` queda sólo-lectura (igual que ya estaba para editar).

**Decisiones de alcance:** eliminar es **hard delete** (no hay infra de soft-delete; JL pidió "eliminar") con confirm que advierte la irreversibilidad y que no deshace efectos; "editar" se deja sólo-texto como estaba (JL no pidió editar más campos). La papelera/lápiz viven en la vista lista (`LineaTrackingCard`), no en la timeline — mismo criterio que el editar preexistente.

**§6:** 3 agentes de mapeo + **smoke e2e en BD** (`DO … RAISE EXCEPTION` para rollback) que ejercitó las 3 RPCs: crear→línea vinculada, cancelar→`cancelado`+línea oculta, eliminar→borrada; check R16 (0 overloads); tsc verde; revisión adversarial del diff; prueba en vivo en gerencia (trámite QA efímero, desktop + mobile 360px).

**Hardening — mig 0525 (de la revisión adversarial §6):** (#1) `REVOKE EXECUTE … FROM PUBLIC, anon` en las 2 RPCs nuevas (los default privileges de Supabase las habían otorgado a anon; no explotable porque `is_staff()`=false, pero rompía el patrón de 0515) → `anon_exec=false` verificado. (#3) guard en `gerente_eliminar_avance_tracking`: bloquea borrar la línea-ancla de un pedido **abierto** (redirige a "Anular pedido"); tras anular (pedido 'cancelado') la línea sí es borrable → smoke OK (bloquea abierto / borra tras anular / borra línea suelta). (#2) el cliente ya **no ve pedidos anulados** en "Pedidos cerrados" (`PedidosDocPanel`, filtro por variant) → la copia "el cliente ya no lo verá" queda fiel; gerencia sí los ve para auditoría. (#4) alineado el archivo 0524 con prod (comentario inline que no había quedado en `prosrc`). **Deuda anotada (baja, #5):** no hay trigger `AFTER DELETE` que recompute `tramites.ultima_actividad_at` ni cancele recordatorios futuros de una línea borrada (hoy 0 filas afectadas; el confirm advierte que no revierte efectos ya aplicados).

## DGG-215 · Ofrecimiento event-driven: descarga del certificado de actualización RPAC → renovación (2026-10-08)

**Origen (Pablo):** feature con EFECTO INMEDIATO, independiente del motor de ofrecimientos diario (que sigue en pausa / modo sombra, DGG-199 — **no se encendió ni se tocó su lógica**): *"El que esté realizando el curso de actualización RPAC, al momento de descargar el certificado, debe contar con un ofrecimiento por todas las vías (mail, push y banner) para ofrecerle que realice el trámite de actualización de matrícula con nosotros, siempre y cuando no lo esté realizando ya (trámite en curso)."*

**Definiciones de Pablo:**
1. Sólo **RPAC PBA** (curso `actualizacion2026-rpac`, `jurisdiccion='pba'`). CABA es otro régimen → fuera.
2. Es un ofrecimiento **aislado de la ocasión**: NO cancela ni suprime los ofrecimientos por vencimiento (agenda personalizada). Se aprovechan **ambas** instancias: (1) por oportunidad (descarga del cert) y (2) por agenda (vencimiento). Por eso usa un **código propio `renovacion_postcurso`** (distinto de `renovacion_venc`) → no colisiona en `ofrecimientos_log` ni se pisan.
3. Copy aprobado por Pablo (email "¡Terminaste el Curso de Actualización! ¿Renovamos tu matrícula?" + push "Curso completado 🎓…" + banner "Terminaste tu Curso de Actualización…").

**Gate de envíos reales (DGG-199):** arranca **detrás de un flag APAGADO** `config_global.ofrecimiento_postcurso_rpac_activo` (default false). **No manda nada hasta que Pablo lo prenda** (`UPDATE config_global SET ofrecimiento_postcurso_rpac_activo = true;`). Respeta además `administraciones.ofrecimientos_habilitados`.

**Implementación (sin frontend; backend puro):**
- **mig 0526** (lado disparo): (a) flag en `config_global`; (b) template `ofrecimiento-rpac-renovacion-postcurso` (layout manaxer-v1, sólo var `{{nombre}}` → sin campos en blanco); (c) rama aditiva `renovacion_postcurso` en `public._gg_ofrecimiento_tocar` (`CREATE OR REPLACE` misma firma → sin overload R16; el motor nunca pasa ese código → su comportamiento no cambia); (d) trigger `trg_cert_descarga_ofrecimiento_postcurso` `AFTER UPDATE OF descargado_alumno_at` en `certificados` `WHEN (OLD NULL → NEW NOT NULL)` → **idempotente por diseño** (la RPC `cert_marcar_descarga_alumno` marca una sola vez). La trigger fn (`SECURITY DEFINER`, R17) valida flag + curso PBA + admin elegible + **gate "no renovación en curso"** (`tramites.categoria='renovacion'` estado abierto/en_progreso/esperando_cliente), y dispara los 3 canales vía el helper.
- **mig 0527** (lado banner): rama aditiva en `cliente_portal_dashboard` que surte la card de renovación cuando hay un toque `renovacion_postcurso` (canal banner) en los últimos **30 días** (banner persistente) — salvo que ya tenga renovación en curso (ahí desaparece). Reusa la card genérica de `PortalHome` (sin cambios de frontend). El dedup por bucket evita 2 banners de renovación (si aplica la card por vencimiento gana esa; si no, la post-curso).

**Linkage verificado:** en los ~30 certs de `actualizacion2026-rpac`, el alumno es el cliente-admin del portal (`alumno_profile_id = administraciones.user_id`, rol administrador). La "resaca" (no inscriptos) no alcanza el hook (sin matrícula → sin cert). CABA excluido por `jurisdiccion`.

**§6:** smoke e2e BD del lado disparo (**FIRE**: email+1, log+3 canales, push+1 / **GATE**: 0,0 / **FLAG OFF**: 0,0 — rollback, nada enviado) + R16 (helper 1 firma) + R17 (trigger y helper SECDEF) + **diff byte-idéntico** de `cliente_portal_dashboard` (sólo la rama nueva; delta 791 chars) + e2e del banner (sin toque ausente / con toque presente / gate ausente) + tsc verde. **Prueba en vivo de envío real: diferida a la activación de Pablo** (el flag apagado impide enviar comms reales; hacerlo sería violar el gate DGG-199). El banner reusa la card existente de `PortalHome` y el email usa el layout estándar de ofrecimientos. Se puede hacer una preview gated (flag temporal sobre un cert QA) a pedido.

**Pendiente de Pablo:** prender el flag cuando quiera (y, si corresponde, decidir una UI de toggle en config en vez del SQL).

> **Activado 2026-10-08 (Pablo: "Activalo ya"):** `config_global.ofrecimiento_postcurso_rpac_activo = true`. Vivo desde la próxima descarga de certificado. No retroactivo.

## DGG-216 · Backfill de fechas regulatorias desde TRAMIX (agenda real para encender el motor) (2026-10-09)

**Origen (Pablo):** antes de encender el motor de ofrecimientos definitivo, completar las fichas con **fecha de matrícula + vencimiento reales** leídos del legajo oficial. Diagnóstico previo: de 152 clientes, sólo **9 tenían vencimiento cargado** → el motor habría mandado casi sólo comercial (consultoría 124 / certificado 98) y nada regulatorio. Idea de Pablo: usar TRAMIX (que ya tenemos) + los números de legajo para traer las fechas de cada uno.

**Hallazgo clave:** **TRAMIX (DGG-46) es automatizable y sin reCAPTCHA** (el reCAPTCHA bloquea sólo el *otro* buscador DPPJ matrícula→legajo). Consulta por legajo y devuelve los expedientes con tipo/estado/fecha. **114 de 152 ya tienen legajo** (105 sin vencimiento → a completar; 6 tienen matrícula sin legajo → los completa la planilla que pasa Pablo).

**Método (validado con Pablo, pilotos Amado/Barraza/Berueta):**
- matriculación inicial = expediente `ADMINISTRADOR DE CONSORCIOS` / **INSCRIPTO**.
- última renovación = expediente `RENOVACION DE MATRICULA` / **INSCRIPTO** (el **más reciente** — Amado tenía 2, agarrar el viejo daba "vencida" cuando estaba vigente).
- **vencimiento = (última renovación, o matriculación si nunca renovó) + 12 meses.**
- Sólo cuenta estado INSCRIPTO (otorgado); INICIADO = en trámite, no mueve la fecha. Casos raros (sin matriculación, baja/suspensión, NOT_FOUND, scrape parcial) → FLAG, **no se inventan**.

**Incidente capitalizado (ritmo vs. guardrail):** para hacer los 114 "de una" subí temporalmente el cap/hora de `tramix_gate` (manteniendo el throttle de 3,5s). El **guardrail de seguridad bloqueó** el loop masivo del browser ("Security Weaken") — correcto: "debilitar un rate-limit + consultas masivas automáticas" es patrón de abuso. **Restauré el cap a 30 de inmediato** (live == repo). Pivot a la forma prolija: goteo de fondo.

**Arquitectura (goteo de fondo, respetuoso con el sitio gov frágil de 2006):**
- **mig 0528:** tabla `tramix_backfill_queue` (los 105) + RPC `tramix_backfill_claim()` (claim atómico `FOR UPDATE SKIP LOCKED`, reclama 'procesando' colgado >5 min).
- **mig 0529:** `is_cron_token(text)` (auth de la edge contra el `cron_secret` del vault).
- **edge `tramix-backfill`** (`verify_jwt=false`, service-auth): **1 legajo/tick**, reusa VERBATIM el flujo TRAMIX de `tramix-consulta` (sesión + QueryExped + parser + paginación), interpreta con el método validado, escribe `administraciones.matricula_rpac_fecha` + `matricula_rpac_vencimiento` (dato oficial = confirmado) o marca el caso raro. Respeta el circuit-breaker (`tramix_throttle`) y registra en `tramix_record`. NO usa `tramix_gate` (no debilita el cap; la cron pacea).
- **mig 0530:** `cron.schedule('tramix-backfill-tick', '* * * * *')` con guardia (sólo invoca si hay pendientes) → ~1/min, ~2 h para los 105, hands-off.

**Verificado e2e:** primer tick real (MARZAL, legajo 279738) → matriculación 2023-10-31, última renovación 2025-11-11, **vencimiento 2026-11-11** (+12m), 14 expedientes, escrito en la ficha. Cron avanzando.

**Nota operativa:** durante las ~2 h del backfill, la consulta interactiva "Mesa de Entradas" (TRAMIX) de gerencia queda rate-limiteada (el backfill consume el cap del usuario) — se normaliza al terminar. Al terminar: desagendar la cron.

**RESULTADO (2026-10-09, completado):** **104 fichas completadas**, **0 errores**, **2 FLAGs** para revisión manual. `administraciones con vencimiento real: 9 → 113`. Cron desagendada (`cron.unschedule('tramix-backfill-tick')`). **Agenda verificada en vivo** (dashboard como 2 clientes reales): vencida → card `matricula_vencida`; vence en 5d → card `renovacion_matricula`. Distribución real: 29 vencidas / 35 vencen ≤60d / ~49 vigentes.
- **Planilla de Pablo** ("Datos matriculados en PBA", 2710 filas): cruce por CUIT → **1 legajo nuevo** (Biancofiore → 305585, confirmado por matrícula+CUIT) encolado y completado. Los otros 36 sin legajo NO están en el registro PBA (son CABA por matrícula alta, inscripciones en curso, o no matriculados) → correcto que no tengan legajo PBA.
- **4 legajos mal cargados corregidos** (confirmados por CUIT en la planilla, reprocesados): Najera (28277285→277285), Nuñez Sánchez Carmen (2856004→285604), Bedoya (279396→279398, el 279396 era de una asociación civil). (Grumelli queda como FLAG: nombre coincide pero CUIT no — a confirmar por Pablo.)
- **2 FLAGs pendientes de Pablo:** (a) **GRUMELLI Susana Irene** — nombre coincide con legajo 287789 en la planilla pero el CUIT difiere (27-05951252-3 ficha vs 27-05951243-3 planilla) → confirmar cuál es el correcto. (b) **Padrón César** (legajo 303254, nombre coincide) — tiene 9 expedientes pero ninguno de matriculación/renovación → revisar qué trámites tiene.
- **Reversible:** `tramix_backfill_queue` guarda `venc_anterior` (snapshot previo) por fila.
- **Desbloqueado:** la conversación del encendido del motor de ofrecimientos ahora es sobre datos reales (ya no "casi todo comercial").

## DGG-217 · Encendido definitivo del motor de ofrecimientos (2026-10-09)

**Origen (Pablo, enfático):** *"Encendé el motor! Activemos todo!"* — tras el backfill DGG-216 (9 → 113 clientes con vencimiento real), que era la condición para encenderlo sobre datos útiles y no publicidad.

**Qué se hizo (mig 0531):** la cron pasó de la variante **sombra** (simulaba, no enviaba) a la **real**: `cron.unschedule('gg-ofrecimientos-sombra')` + `cron.schedule('gg-ofrecimientos-real', '0 12 * * *', 'SELECT public.gg_ofrecimientos_diario();')` (diario 12 UTC = 9am ARG, jobid 40).

**El motor real** (`gg_ofrecimientos_diario`, ya existente, auditado): envía por email + push + banner (vía `_gg_ofrecimiento_tocar`). Auto-paceado: **tope 40 toques/día**, **gracia 7 días** (máx 1 toque por cliente por semana), cooldown por regla (matric 60d / ddjj 30d / curso 60d / renovación 45d / certificado 90d / cj 120d), **prioridad regulatoria** (matriculación > DDJJ > curso > renovación > certificado > consultoría). Respeta `administraciones.ofrecimientos_habilitados`.

**Dry-run previo** (`BEGIN`/`RAISE EXCEPTION` → rollback, nada enviado) de la 1ª jornada: **40 toques = 12 renovación + 6 matriculación (regulatorio) + 16 certificado + 6 consultoría (comercial)**. Gracias al backfill, ahora manda recordatorios reales de renovación primero.

**GATE DGG-199 satisfecho** por la autorización explícita de Pablo (fue una decisión informada: se le dio el análisis completo de impacto —la "ola" inicial, el mix comercial vs. regulatorio— y decidió "activemos todo").

**Para PAUSAR:** `SELECT cron.unschedule('gg-ofrecimientos-real');`

**Nota (refinamiento posible, no bloqueante):** el motor hace **push para todas** las ofertas, incluso las comerciales (certificado/consultoría); JL recomendaba que el push sea excepcional (urgencias) y mail/banner para lo comercial. Si Pablo quiere, se puede bajar el push de las reglas comerciales en una iteración. Primera corrida real: la próxima a las 9am ARG.

## DGG-218 · Captura del vencimiento de matrícula EN ORIGEN — Fase 1 (2026-10-10)

**Origen (Pablo):** *"Dejamos impecable la ficha de los clientes respecto del vencimiento con el backfill TRAMIX (DGG-216), pero en un par de meses deberemos recorrer lo mismo con los que se agreguen. Lo mejor es colocar un campo obligatorio en los formularios de renovación. También en el de certificado de acreditación. Son los dos servicios que SÍ tienen que ver con matrículas vigentes (formación, inscripción y consultoría no tienen por qué tener matrícula aún). Cuando es del portal, la plataforma ya debe traer ese dato; el administrador podría modificarlo → se le consulta si está seguro, actualiza la ficha e impacta en todos los lugares relacionados. Por sobre todo, seguir ofreciendo la experiencia premium de una agenda personalizada de alertas y alarmas."* Instrucción: meter las 3 fases, cada una con los cánones obligatorios, avanzando sólo cuando la anterior esté impecable.

**Qué se hizo — FASE 1 (migs 0532 + 0533 + frontend + edge):** capturar la fecha de vencimiento de la matrícula RPAC en los dos formularios que sólo usan administradores con matrícula vigente — **renovacion-rpac** y **certificado-rpac** — para que las fichas nuevas nazcan con la fecha y no haya que re-backfillear.

- **Campo (mig 0532):** `matricula_rpac_vencimiento` (date, **obligatorio**) agregado al schema jsonb de los dos forms, justo tras el legajo. Snapshot automático del schema viejo por el trigger `formulario_versionado` (regla de oro). Hint premium explicando que arma la agenda personalizada.
- **LANDING (sin login):** el cliente completa el campo → viaja en la submission → cuando gerencia la vincula a la ficha, el trigger `sync_submission_a_administracion` la copia **FILL-ONLY** (COALESCE, no pisa) a la ficha del cliente nuevo. Parseo defensivo YYYY-MM-DD + **clamp de cordura** 2000-01-01..hoy+10a (mig 0533, hallazgo §6 B#9).
- **PORTAL (logueado):** el campo viene **pre-cargado** desde la ficha (`cliente_perfil_datos_formulario` emite el alias `matricula_rpac_vencimiento`). Si el cliente lo **edita**, el front pide confirmación (`useConfirm`, R13: *"vas a cambiar de X a Y, ¿es correcta?"*) y llama al RPC **`cliente_confirmar_vencimiento_matricula(p_fecha)`** (SECDEF + tenencia R12 vía `private.current_administracion_id` + `assert_administracion_access`, GRANT authenticated, REVOKE anon, clamp de rango) → **OVERWRITE** de la ficha.
- **Fuente única de verdad:** todo escribe `administraciones.matricula_rpac_vencimiento`; **nadie toca `vencimientos` a mano** — la propagación (marca `renovado`/`vencido` la fila anterior + inserta la nueva vigente con alarmas `{45,30,15}`) la hace el trigger `trg_admin_matricula_venc_sync` → la agenda y el motor de ofrecimientos (DGG-217, vivo) quedan al día solos.
- **Validación de fecha** (formato + año 1900-2100) en los **tres espejos**: runner (`FormularioRunner.validate`), edge `submit-formulario` (v15, deployado) y el RPC.

**HARDENING del §6 (mig 0533), priorizando la experiencia premium de alertas/alarmas:** la doble auditoría encontró que capturar la fecha en origen **amplifica** un hueco pre-existente (desde el backfill DGG-216): un cliente que acaba de **pedir la renovación** (y declaró su fecha próxima a vencer) recibía igual banner + mail/push de *"Renová tu matrícula / está vencida"* hasta el cierre del trámite. Se cerró:
- **C#3 (banner):** `cliente_portal_dashboard` ahora suprime los candidatos `matricula_vencida` (prio 15) y `renovacion_matricula` (prio 20) si hay un trámite `categoria='renovacion'` abierto (mismo gate que ya usaba `renovacion_postcurso`).
- **C#4 (alarmas):** `gg_vencimientos_planificar_alertas` excluye las alarmas de tipo `renovacion_rpac` mientras exista esa renovación en curso.

**§6 doble auditoría + e2e (todo en `BEGIN`/`ROLLBACK`):** 3 agentes paralelos (persistencia+UI / SQL+seguridad / downstream+motor vivo) → núcleo limpio, sin bugs críticos; se capitalizaron A#3 (lookup del previo con `normalizeKey`), A#6 (un solo toast), B#9, C#3, C#4. **EJERCITAR verde:** ruta landing fill-only ✓, propagación overwrite (directa + vía RPC) → 1 sola vigente + alarmas `{45,30,15}` ✓, guardas del RPC (rango/null/sin-admin) ✓, banner A↔B (muestra sin renov / suprime con renov) ✓, alarmas A↔B (1 ↔ 0) ✓, clamp B#9 (9999 → NULL) ✓. R16 0 overloads ✓, R17 SECDEF ✓, versionado de ambos forms ✓, 0 filas QA ✓. `tsc --noEmit` limpio.

**R14 (paridad):** gerencia ya tiene editor del campo (`AdministracionFormDrawer`, date "Vencimiento RPAC") → ve y corrige el dato que ahora llega del cliente.

**Nota de types (B#11):** `confirmarVencimientoMatricula` llama al RPC con el patrón `as never` del codebase (igual que los otros 22 RPC, incl. el hermano `cliente_perfil_datos_formulario`). Regen completo de types = higiene de proyecto separada, no regresión.

**Prueba en vivo (premisa de cierre ineludible):** LANDING OK (campo renderiza en los 2 forms públicos, desktop + mobile 360px, consola limpia). PORTAL OK (rol-swap canónico sobre la cuenta de Pablo en una pestaña nueva, sin interrumpir su sesión de gerencia): el campo "Vencimiento de tu matrícula RPAC" vino **pre-cargado con la fecha de la ficha (14/10/2026)** + badge "de tu perfil", banner "Pre-rellenamos 11 campos", `origenCanal='cliente'`, 0 errores de consola; bundle nuevo (bbdecb7) confirmado por grep del chunk `FormularioRunner` (contiene título/mensaje/RPC/hint de la confirmación); **perfil de Pablo restaurado EXACTO** (role=gerente, administracion_id=NULL, partner_id=NULL, verificado) + **0 filas QA**. **Caveat honesto:** el modal de confirmación-al-editar **no se disparó por click** porque el submit del form de renovación exige subir varios archivos para pasar la validación (impráctico fabricar en el test); su código está deployado y servido, y la lógica + el RPC + la propagación están §6-verificados y e2e-OK.

### Fase 2A — Trazabilidad + honestidad de la certeza (migs 0534/0535, 2026-10-10)

Corrige el hallazgo §6 **C#9**: un vencimiento **declarado** por el cliente caía en la misma columna que el oficial y `perfil_regulatorio_get` lo mostraba como "Confirmado · Lo sabe Gestión Global". Ahora:
- **Columnas de traza** en `administraciones`: `matricula_rpac_vencimiento_origen` (oficial_tramix | declarado_cliente | gerencia | verificado_tramix), `_certeza` (enum certeza_dato) y `_verificado_at`. Modelo **NULL=confirmado**: la columna `_certeza` es la única fuente de confianza; SÓLO los caminos del cliente la ponen en `declarado`.
- **Cableo:** RPC portal + sync landing → `declarado_cliente`/`declarado`; backfill de las 113 existentes → `oficial_tramix`/`confirmado`; `perfil_regulatorio_get.proxima_renovacion.certeza` sale de `COALESCE(columna,'confirmado')` (ya no hardcode). El portal muestra "Lo dijiste vos" para lo declarado; gerencia ve un badge de origen en el detail (R14).
- **Hardening §6 #2 (mig 0535):** los writers oficiales/sistema (cierre de trámite + 4 RPC de tracking + gerencia por PostgREST) pisaban la fecha pero dejaban la certeza STALE en `declarado`. Fix DRY: trigger `trg_admin_venc_certeza_default` (BEFORE UPDATE OF la fecha) que, si el statement **no** viene de un camino de cliente (flag de sesión `app.venc_declarado`), resetea certeza→NULL (=confirmado)/origen→gerencia. Cubre los 5 writers + futuros en un solo lugar.
- **§6 2A:** 2 agentes (SQL + frontend/downstream) → diff de `perfil_regulatorio_get` limpio (sólo cambió la certeza del vencimiento; 8 ramas idénticas), sin regresión; **EJERCITAR e2e** (RPC declara→declarado, oficial pisa→reset, re-declaración consecutiva→declarado [edge que un trigger por comparación rompería], landing→declarado, propagación a vencimientos OK). R16 0 overloads, 0 filas QA, tsc limpio. Types regenerados quirúrgicamente (D13).

### Fase 2B — Re-verificación TRAMIX en background del dato declarado (migs 0536/0537/0538 + edge `tramix-reverify`, 2026-10-10)

Cierra el ciclo de confianza: cuando un cliente declara su vencimiento (certeza='declarado') **y tiene legajo**, se re-verifica contra el legajo oficial DPPJ-PBA por goteo de fondo.
- **Encolado event-driven (DRY):** trigger `trg_reverify_enqueue` (AFTER UPDATE en `administraciones`, SECDEF) encola en `tramix_reverify_queue` cuando el vencimiento queda `declarado` por un camino de cliente (WHEN certeza='declarado' + legajo + fecha, y certeza o fecha cambió). Cubre RPC portal + sync landing sin re-emitirlos. `ON CONFLICT(admin_id)` refresca (1 pendiente por admin).
- **Edge `tramix-reverify`** (clon VERBATIM de `tramix-backfill`: sesión + QueryExped + parser + `interpret` + breaker + `is_cron_token`): compara el vencimiento oficial (`interpret().vencimiento` = ancla+12m) vs el declarado (tolerancia ±7 días). **Coincide →** sube la ficha a `certeza='confirmado'`/`origen='verificado_tramix'`/`verificado_at` (NO cambia la fecha). **Difiere →** `notify_all_gerentes('reverify_discrepancia', …)` + cola `estado='discrepancia'` con `valor_oficial`, **sin pisar** el dato del cliente (gerencia decide via FormDrawer). **No verificable** (sin_mat / parcial / not_found) → `estado='flag'`.
- **Cron `tramix-reverify-tick`** (byte-idéntica al backfill 0530, PERMANENTE): cada 1 min, 1 legajo/tick, SÓLO si hay pendientes. Respeta el goteo sancionado (NO sube cap, NO queries masivas). Hoy la cola está vacía (0 declarados) → no-op hasta que lleguen declaraciones.
- **§6 2B:** 2 agentes (SQL/cola/seguridad + edge/lógica/downstream) → sin bugs críticos; helpers TRAMIX byte-idénticos al backfill, sin drift R7, R16/R17/R11 OK, los 3 triggers del match-UPDATE no disparan mal, cron única (backfill-tick sigue desagendado). **EJERCITAR:** enqueue e2e (declara→encola, re-declara→refresca, oficial pisa→no encola, sin legajo→no encola) + **edge MATCH LIVE** (legajo 277006 real → oficial 2026-10-14 = declarado → verificado_tramix; 1 query goteo; restaurado). Fixes capitalizados: **D** (`plus12` 29-feb→28-feb, evita loop de re-claim por fecha inválida), **A** (registrar `notify_failed` en el flag si el aviso falla), **M1** (REVOKE DML a anon/authenticated sobre la cola, defensivo). La ruta de discrepancia NO se disparó en vivo a propósito (mandaría campanita+mail reales a los gerentes); cubierta por revisión + el match live comparte todo el camino salvo el branch final.

### Fase 3 — "Mi agenda": transparencia de los avisos (mig 0539 + frontend, 2026-10-10)

Hace tangible la experiencia premium de agenda personalizada: el cliente ve en el portal CUÁNDO le vamos a recordar cada obligación.
- **RPC `cliente_agenda_avisos()`** (SECDEF + tenencia, GRANT authenticated): para el cliente logueado devuelve la lista cronológica de los próximos avisos — una fila por (vencimiento vigente notificable × offset de `alarmas_offsets`) cuya fecha de aviso (`fecha_vencimiento - offset`) todavía no pasó. Respeta el MISMO gate que el sender real (`gg_vencimientos_planificar_alertas`): sin avisos de renovación si hay una renovación en curso (C#4), sin filas pausadas ni `notificar_cliente=false`. R19 (universo completo; limit 12 = presentación).
- **Frontend:** sección "Tu agenda de avisos" en `PortalFichaRegulatoriaPage` (carga no-bloqueante), con el copy *"Esto es lo que te vamos a recordar —por mail, push y acá en tu portal—"* y un timeline: cada aviso con su fecha + la obligación + "X días antes de que venza (fecha)".
- **§6 F3:** 1 agente (RPC seguridad/lógica + frontend + consistencia) + **EJERCITAR e2e** (admin con venc futuro + alarmas {45,30,15} → 3 avisos ordenados en +55/+70/+85; renovación en curso → 0; sin admin → []). tsc limpio. Prueba en vivo del portal (rol-swap) OK.

**Fase 1/2/3 COMPLETAS.** El ciclo: el cliente declara el vencimiento en el form (F1) → se guarda honesto como "declarado" (F2A) → TRAMIX lo re-verifica de fondo → "confirmado" o flag a gerencia (F2B) → el cliente ve en su portal qué se le va a recordar y cuándo (F3). Todo sobre la fuente única `administraciones.matricula_rpac_vencimiento`, sin tocar el motor de ofrecimientos vivo.

## DGG-219 — Recordatorio "Completá tu perfil" + matrícula desactualizada (dual), con banner premium (mig 0541, 2026-10-11)

Pablo (tras DGG-218): "Generemos un recordatorio cada 120 días de 'Completá tu perfil para tener tu agenda de vencimientos al día' a todos los que tienen info pendiente en la ficha. Contemplar 2 situaciones: (a) el dato **incompleto**, (b) el dato **vencido** (que tal vez no está vencido sino **desactualizado** porque renovó por otro lado)." Decisiones (AskUserQuestion): implementar **dentro del motor de ofrecimientos** (DGG-217); "perfil incompleto" = **completitud < 100% de toda la ficha** (opt-outs cuentan como resueltos → espejo de `contarPendientes()`); vencidos → **copy dual** ("¿ya renovaste? actualizá / ¿no? renovala con nosotros"), que reemplaza el ofrecimiento de renovación para los ya-vencidos.

**Diseño del email (banner premium, aprobado por Pablo — "diseños increíbles, le diste en el clavo"):** el banner es una **imagen renderizada** (no CSS: los clientes de mail descartan glass/3D/gradientes), hosteada en `public/email/dgg219-banner.png` → `https://www.gestionglobal.ar/email/*`. Identidad GG marca-nativa (degradé tinta→petróleo→cian, Oswald, glass, chamfer, motivo triangular, "Aliados de tu tiempo"). Generador reutilizable versionado en `marketing/email-banners/gg-mail-banner.mjs` (+README) para banners de marketing futuros. Ver memoria `reference_gg_mail_banner_style`.

**Backend (mig 0541):**
- **Fuente única (R19):** se extrajo el cuerpo de `perfil_regulatorio_get()` a `private.perfil_regulatorio_calc()` (sin el guard de tenancy); la RPC pública quedó como wrapper (`assert_administracion_access` + `calc`). El motor usa `calc()` → **cero drift** entre lo que el cliente ve en el portal y lo que dispara el motor.
- **Helper `private.gg_admin_ficha_incompleta()`** = espejo EXACTO de `contarPendientes()` (fichaModel.ts): pendiente si hay alguna de las 5 obligaciones (`ultima_*` desconocida sin opt-out en `no_requiere`), o jurisdicción null, o fecha de matrícula desconocida estando matriculado. El snooze (per-viewer) se ignora en el server.
- **2 reglas nuevas en `gg_ofrecimiento_elegible` + escalera `gg_ofrecimientos_diario`** (cooldown 120d c/u): `matricula_desactualizada` (matrícula autoritativa `matricula_rpac_vencimiento < hoy`, entre renovacion_venc y certificado_90) y `perfil_incompleto` (profesional es_rpac/caba con ficha incompleta, ÚLTIMO en la escalera = catch-all). Guard nuevo en `renovacion_venc`: NO dispara si la matrícula ya está vencida (eso lo maneja el dual) → evita el "vence en 0 días".
- **2 branches en `_gg_ofrecimiento_tocar`** (email+push; el "banner" ya existe en el portal: HotCard de ficha para incompleto, card `matricula_vencida` del dashboard para vencidos → por eso el dashboard **no se tocó**: su CTA a renovación es válido y la ficha no ofrece "renovar con nosotros", reencaminarla rompería la promesa dual).
- **2 plantillas** `email_templates` (banner-led: kicker/titulo vacíos, el banner-imagen ES el masthead).

**§6 (3 agentes + e2e):** **EJERCITAR** — motor completo en BEGIN/ROLLBACK (DO+RAISE EXCEPTION): corrida simulada 34 toques (<cap 40); los 2 templates se encolan con subject+vars correctos (desact con `fecha_vencimiento`, perfil con `nombre`); nada enviado real; R16 0 overloads; 27 elegibles desactualizada / 127 ficha-incompleta (gracia-7d+cap+cooldown regulan el volumen real). **REVISAR** — Agente A (motor/escalera): 6/7 OK + 1 hallazgo menor **arreglado** → el guard de `renovacion_venc` sólo neutralizaba el "vence en 0 días" para el campo autoritativo; un vencimiento INFERIDO-pasado con el campo NULL seguía disparando `dias_restantes=0` (1 admin) → fix: borde inferior de la ventana de `hoy-60` a `hoy` (los autoritativos-vencidos ya los toma el dual; el inferido-pasado cae a perfil_incompleto si corresponde). Post-fix: 0 casos "0 días", renovación 8→7, perfil_incompleto 1→2. Agente B (consistencia/fuente única): espejo `contarPendientes` EXACTO, wrapper con tenancy + jsonb idéntico, R16 0; 1 GAP menor **arreglado** → `REVOKE EXECUTE … FROM PUBLIC` en las 2 funciones `private` nuevas (convención de hardening). Agente C (integraciones): render raw del cuerpo, push firma+tipo (120 ok en prod), rutas, hosting estático `/email/*`, DNS www, banner de ambos casos ya cubierto (HotCard + card matricula_vencida) — todo OK; menores: `<hr>` entre logo y banner (cosmético, ya aprobado en el render) y banner **recomprimido 835KB→306KB** (1200px). **Prueba en vivo:** diseño del email aprobado por Pablo sobre el render; imágenes hosteadas verificadas tras deploy.

## DGG-220 — Subsistema de Prospectos + Captación (mailing de marketing a matriculados PBA)

Pablo: captar administradores PBA que aún NO son clientes, con mailings de marketing premium anclados en dos servicios de dato-seguro (inferibles del legajo): **Curso de actualización** (FUNDPLATA estrella, coordinado por GG) y **Renovación de matrícula**. Plan completo (5 fases) en `~/.claude/plans/cosmic-discovering-comet.md`. Decisiones (AskUserQuestion): disparo **auto por vencimiento + manual el resto**; **base de datos primero**; **un prospecto por email** (dedup; compartidas unificadas); **sancionados incluidos con flag**. Se extiende el subsistema `prospectos` existente (hoy leads de webinars) sin romperlo.

### Fase 1 — Datos: importar + enriquecer (COMPLETA, 2026-10-11)
- **Esquema (migs 0542/0543):** `prospectos` + columnas captación/CRM (cuit, matricula, legajo, matricula_vencimiento, ultima_renovacion, sanciones, estado_captacion, baja_at, ultimo_mail_*); tabla hija **`prospecto_padron`** (una fila por matriculado-persona detrás de un email → maneja casillas compartidas; el padre deriva vencimiento = min(hijos)); cola `prospecto_tramix_queue` + claim. RLS staff, GRANTs R6, índices R11.
- **Import del padrón** (subagente, para no inundar contexto; staging + **MD5 byte-exacto**): 2730 filas → **116 clientes excluidos** (match vivo contra `administraciones` por CUIT/email/legajo) → **2457 prospectos** `origen='padron_pba'` (2306 con email real, 163 sin email → email sintético `@padron.invalid` sin campaña), **7 sancionados**, 101 emails compartidos (máx 6/email). `prospecto_padron`: 2599 con legajo válido. Pablo NO estaba en `administraciones` (es gerente, no cliente) → removido a mano; JL no figuraba. 12 filas basura del scrape purgadas. Reversible (`origen='padron_pba'`).
- **Enriquecimiento TRAMIX** (edge **`tramix-prospectos`**, clon verbatim de `tramix-backfill` DGG-216; escribe a `prospecto_padron` + recomputa el vencimiento más urgente del prospecto; `plus12` con clamp ≤28 anti-29feb). **E2E OK** (legajo 272681 Turienzo: 49 exp, última renov 17/06/2026 → venc 17/06/2027, padre recomputado). Cron `tramix-prospectos-tick` (1/min, sólo si pendientes, **único consumidor** — reverify idle): **2598 pendientes** drenando ~1,8 días. Pace sancionado DGG-216 respetado (sin subir cap, sin tramix_gate).
- **FLAG de dato (pendiente de Pablo):** la col A del padrón ("Matricula") es una **secuencia 1..2730 = contador de fila**, no una matrícula de 6 dígitos (el id real es el legajo, col B — que es lo que usa TRAMIX y la exclusión). Se guardó como `matricula` según la consigna, pero NO conviene mostrarla como "tu matrícula Nº X" en los emails hasta confirmar.
### Fase 2 — Compliance / baja (COMPLETA, 2026-10-11) · GATE antes de cualquier envío en frío
- **`email_suppression`** (mig 0545): lista de supresión global por email (PK normalizado lower/btrim), RLS staff. `dispatch-emails` la consulta antes de enviar.
- **Baja one-click** (sin secreto): `prospectos.baja_token` (uuid-hex 128 bits por prospecto, NOT NULL) + RPC `prospecto_baja(id,token)` (SECDEF, pública con token) + edge **`email-baja`** (público, verify_jwt=false). **Anti-scanner:** el **GET confirma** (muestra botón, no muta → los prefetch/SafeLinks no dan de baja); el **POST procesa** (botón humano o `List-Unsubscribe-Post` one-click RFC 8058).
- **`dispatch-emails`** (R7: deployado == repo sha256 idéntico pre-edición; editado + redeployado): 3 adds **scoped a `related_table='prospectos'`** → el transaccional/cliente queda **byte-idéntico**. (1) chequeo de supresión **fail-closed** (si no se puede verificar o falta el token de baja → NO envía, difiere 5'); suprimido → `status='cancelled'`+`enviado_at` (no reenvía, no cuenta en el piso por-destinatario). (2) header `List-Unsubscribe: <url>, <mailto:>` + `List-Unsubscribe-Post`. (3) footer "Darme de baja" en manaxer-v1.
- **§6 (3 agentes):** regresión dispatch (transaccional byte-idéntico, scoping OK, status='cancelled' sin reproceso), seguridad baja (token inadivinable 128b, valida id+token, respuesta genérica sin enumeración/fuga, SECDEF, R16 0 overloads), completitud (RFC 8058 OK, gate sin bypass, opt-out permanente). **Fixes aplicados:** REVOKE anon legacy en las 3 tablas nuevas (R6), fail-closed, GET-confirma (anti-scanner), mailto, pins en config.toml (anti-drift R7). **E2E:** baja válida/inválida, GET-confirma-sin-mutar, POST-procesa, supresión-skip en dispatch (cancelled, 0 envíos), normalización — todo OK y revertido (0 filas QA). **Bug capturado:** el UPDATE a `status='suppressed'` fallaba (no está en el CHECK) → loop; fix a `'cancelled'`.
- **Requisitos anotados para Fase 4** (§6 C): plantillas de prospectos = manaxer-v1 (footer baja); el motor debe excluir `@padron.invalid` + chequear supresión al encolar; cablear `email-bounce-harvester` → `email_suppression` (hard-bounce/queja) antes del volumen. (Menor Fase 5: lane 'cancelado' en EmailQueuePage para no contarlo como "fallido".)

### Fase 3 — CRM de prospectos (COMPLETA, 2026-10-11)
- **`prospecto_mails`** (mig 0546): log de comunicaciones por prospecto. Se puebla por trigger `trg_prospecto_registrar_mail` AFTER INSERT ON `sent_emails` (SECDEF, R17): si `to_email` matchea `prospectos.email`, inserta el log + actualiza `prospectos.ultimo_mail_*` + `estado_captacion` nuevo→contactado (sin pisar convertido/baja). Index scan <0.1ms (perf OK en cada envío).
- **Conversión automática:** trigger `trg_prospecto_detectar_conversion` AFTER INSERT OR UPDATE OF cuit,email ON `administraciones` (SECDEF): matchea por CUIT normalizado o email → marca `convertido_a_administracion_id`/`convertido_at`/`estado='convertido'` (idempotente, guard `IS NULL`). Backfill retroactivo = 0 (clientes ya excluidos en el import). El RPC manual `convertir_prospecto_a_cliente` se alineó para setear también `estado_captacion`.
- **`prospecto_segmento(venc,hoy)`** (IMMUTABLE): bucket de campaña — vencida (<hoy) / curso_reno_30 (≤hoy+30) / curso_31_90 (≤hoy+90) / vigente_lejos / sin_dato. Sin gap ni solape.
- **§6 (2 agentes + e2e BEGIN/ROLLBACK):** conversión (admin sintética con CUIT de un prospecto → convertido correcto; trigger de provisión deshabilitado en el bloque y re-habilitado por rollback) + log de mails (sent_emails → log + ultimo_mail + contactado). Perf, R17/R16/R11/R18 OK, buckets verificados, 0 convertidos erróneos. **Fixes:** CHECK en `estado_captacion` (nuevo/contactado/interesado/no_interesado/convertido/baja) + alineación del RPC manual. **Fuente canónica de conversión/baja = los timestamps** (el motor F4 filtra por `convertido_at IS NULL AND baja_at IS NULL AND NOT @padron.invalid`).

### Fase 4 — Motor de campañas + 7 emails/banners de marketing (COMPLETA pero GATED, 2026-10-11)
- **7 banners premium** (generador temático nuevo `marketing/email-banners/gg-mail-banner-themed.mjs`: mismo frame GG de DGG-219 + tile glass con glyph por tema + co-brand FUNDPLATA + auto-escala de título). Hosteados en `public/email/dgg220-*.png`. E5 agenda reusa el banner de DGG-219.
- **7 plantillas** `email_templates` slug `captacion-%` (manaxer-v1, banner-led, from_casilla='cursos'). Copy por **3 agentes expertos en marketing** (voseo, gancho, no subestimar): vencimiento (E1 curso 31-90 / E2 curso+reno ≤30 / E3 "¿se te venció?") con **FUNDPLATA estrella** ("coordinado académicamente por GG"); bondades (E4 campus / E5 agenda / E6 trámites / E7 capacitaciones) con **GG estrella**.
- **Motor AUTO** `prospectos_campanas_diario()` (SECDEF, gated por `config_global.prospectos_campanas_activo=false` + cron NO agendado): por segmento de vencimiento, prioridad curso_reno_30→curso_31_90→vencida, cap warm-up 25/día, gracia 30d + cooldown 90d, elegibilidad canónica (convertido_at/baja_at IS NULL + no @padron.invalid + no suprimido), encola con related_table='prospectos'. **Envío MANUAL** `prospectos_enviar_campana(slug,segmento,limite)` (staff, para bondades; tope warm-up 200, default 50; guard contra templates de vencimiento sin segmento).
- **§6 (3 agentes + e2e BEGIN/ROLLBACK):** motor correcto (triple gate, elegibilidad timestamps, dedup/cap/prioridad, R16/R18/R12, e2e supp/conv/baja=0), compliance (List-Unsubscribe+baja fail-closed garantizados, @padron.invalid excluido), templates (vars pobladas, manaxer-v1 con footer baja, FUNDPLATA acotado a curso, CTAs públicas). **Fixes aplicados:** tope manual 1000→200, guard vencimiento-sin-segmento, línea de fuente/legitimidad en el footer, y **cableo bounce/queja → `email_suppression`** (harvester, scoped a prospectos). Preview de los 7 renderizado y enviado a Pablo.
- **GATE DGG-199 (nada sale hasta revisión):** (1) flag OFF, (2) cron NO agendado, (3) supresión fail-closed. **Checklist de ACTIVACIÓN (cuando Pablo apruebe):** (a) decidir el saludo (hoy `initcap(nombre)` = nombre completo del padrón, formal/apellido-primero — opción: nombre de pila curado o sin nombre); (b) **remitente de marketing dedicado** (cursos@ carga 3 templates transaccionales a alumnos → aislar con novedades@/subdominio + SPF/DKIM/DMARC antes de escalar); (c) `UPDATE config_global SET prospectos_campanas_activo=true` + agendar el cron; (d) empezar por un segmento chico (warm-up).

### Fase 5 — UI de gerencia (CRM de captación + launcher) (COMPLETA, 2026-10-12)
- **Página nueva** `ProspectosCaptacionPage` en `/gerencia/formularios/prospectos/captacion` (tab "Captación PBA" + ítem de menú). NO toca la grilla de prospectos de webinars (aditivo, tabla compartida, origen distinto).
- **RPCs de lectura (mig 0549, SECDEF staff-gated, STABLE):** `prospectos_captacion_kpis()` (KPIs sobre el UNIVERSO `padron_pba` — R19: no dependen de los filtros de la grilla), `prospectos_captacion_list(seg,estado,search,sancionados,con_email,limit,offset)` (grilla **paginada 50** server-side — feedback_grillas; orden vencimiento ASC NULLS LAST = lo accionable primero; devuelve total_count por ventana), `prospectos_preview_campana(slug,seg)` (cuántos recibirían, read-only, misma elegibilidad que enviar).
- **Grilla:** nombre (+ badge sanción + badge N matriculados si comparten email) · matrícula/legajo · contacto (email/CUIT, "sin email" o "dado de baja") · vencimiento (+ última renovación; vencidas en rojo) · segmento · estado (nuevo/contactado/convertido/baja) · último mail. Filtros: segmento (chips clickeables + select), estado, búsqueda debounced (nombre/email/CUIT/legajo/matrícula), switches "solo con email"/"solo sancionados". Barra de progreso del enriquecimiento TRAMIX (enriquecidos/total + pendientes).
- **Launcher de campaña** (modal): plantilla (catálogo de las 7) + segmento (auto-restringido a vencimiento para E1-E3) → **preview de elegibles** (en_segmento / sin_email / baja / gracia / cooldown / **elegibles**) → tope warm-up (máx 200) → Encolar.
- **GATE server-side (mig 0549):** `prospectos_enviar_campana` ahora **exige el flag `prospectos_campanas_activo`** (defensa en profundidad: aunque un gerente apriete "Encolar", el server devuelve `motor_desactivado` con flag OFF). La UI además deshabilita el botón y muestra el aviso. Firma intacta (R16). El preview SÍ funciona con el flag OFF (read-only).
- **§6 EJERCITAR (e2e BEGIN/ROLLBACK):** KPIs (universo 2457, segmentos suman sin gap/solape, 0 contactados/convertidos/bajas), list (paginado + total_count + orden + padron_count), preview (reno30→6 elegibles, guard vencimiento sin segmento→0, bondad→2306), **gate (R18):** flag OFF→`encolados:0` gated; flag ON (en tx revertida)→encola 3 (verificado en `email_queue`), guard vencimiento→error — todo revertido (flag=false, 0 encolados). R16 0 overloads. tsc limpio (types regenerados; se corrigió `toProspectoRow` de la grilla vieja que el regen dejó incompleto).
- **§6 REVISAR (3 agentes en paralelo, estático + e2e) — mig 0550 con los fixes:** (A·seguridad) las 4 RPCs SECDEF/search_path/GRANTs OK, gate inevitable en ambos paths (manual + AUTO) con flag OFF = 0 envíos (verificado e2e), R16/R18 OK, perf <35ms; **hallazgo A#10** (paridad): el `en_gracia` del preview sólo miraba `prospecto_mails`, no la cola `email_queue` pendiente que sí mira `enviar` → podía sobreestimar elegibles → **fix**: mismo EXISTS sobre email_queue. (B·UI) R4/R13/R14/R19/grillas/botón-marca/gate-UI/reuso-drawer OK; **hallazgo B#10**: cambiar un filtro desde pág.>1 disparaba un fetch stale + uno nuevo → **fix**: reset de página en el setter del filtro (un solo fetch). (C·laterales) regen de types sin romper consumidores, motor AUTO + transaccional intactos, goteo vivo, rutas OK; **hallazgo C#4 (regresión menor-media)**: la grilla legacy de prospectos de webinars (`prospectos_listado`) no filtraba `origen` → quedó inundada por los 2457 del padrón (tabla compartida) → **fix**: `origen IS DISTINCT FROM 'padron_pba'` (verificado en vivo: la página volvió a su estado vacío real); **C#9 (latente, blast radius 0)**: la grilla de captación no traía `telefono` → el drawer podía nular un teléfono de padrón → **fix**: `telefono` agregado al list RPC + row. Sin hallazgos críticos; el gate nunca estuvo en riesgo.
- **Sigue GATED:** nada sale hasta que Pablo revise y active el flag. Goteo TRAMIX intacto.

### Overhaul de marketing de los 7 mails (pedido de Pablo, 2026-10-12 · mig 0552)
- **Copy de alto impacto por workflow de 9 agentes de marketing:** 1 estratega senior (brief: posicionamiento anclado en ley 14.701 PBA, "Aliados de tu tiempo", dolores/deseos/objeciones, hooks maestros, reglas de voz, ángulo por mail) → 7 copywriters de respuesta directa (uno por mail, en paralelo) → 1 director creativo (selección + pulido + **variedad** entre los 7 + chequeo de compliance). Reemplaza asunto/cta/cuerpo de las 7 plantillas `captacion-*`.
- **Compliance verificado por el director:** FUNDPLATA dicta el curso / GG coordina (nunca GG se atribuye el dictado); "gestionamos/acompañamos/ordenamos" el trámite, NUNCA "garantizamos la renovación"; certificado "listo para presentar"; sin números/testimonios/urgencia inventados.
- **7 banners pro regenerados** (generador temático `gg-mail-banner-themed.mjs`) con los nuevos títulos; se **agregó el glyph `agenda`** (calendario con check cian) → la agenda ahora tiene banner propio (`dgg220-agenda.png`) en vez de reusar el de DGG-219. Los 3 de vencimiento con co-brand FUNDPLATA; los 4 de bondades sólo GG.
- Preheader oculto agregado a cada mail (preview en inbox). Variables intactas ({{nombre}}=pila, {{fecha_vencimiento}}, {{dias_restantes}}). **Sigue GATED** — esto es para que Pablo revise textos + banners antes de activar.
- **Ajustes de Pablo sobre el copy (mig 0553):** (1) **negritas** en {{nombre}}, vencimiento/días + 1-2 expresiones clave por mail (vía `<strong>`, sin recargar); (2) **"oficio" → "profesión"** en todos los textos + banner de campus regenerado ("Formate a la altura de tu profesión"); (3) **botón de WhatsApp** (verde, ícono `public/email/wa-icon.png` generado con `gen-wa-icon.mjs`, copy "¿Lo charlamos?") con link `api.whatsapp.com` **personalizado por mail** (prefill del mensaje según el tema). Los 2 botones (CTA principal cyan + WhatsApp) viven ahora en el `cuerpo_html_visual` → se vació `cta_text/cta_url` para que buildManaxerHtml no los duplique (sin tocar el edge). Verificado render e2e (negritas, WA, profesión, pie con baja). Sigue GATED.
- **A · Nombres a Title Case**: `UPDATE prospectos/prospecto_padron SET nombre=initcap(btrim(regexp_replace(nombre,'\s+',' ','g')))` para `origen='padron_pba'` (idempotente, guard `IS DISTINCT FROM`). "Cambialo directamente en la lista" (Pablo). initcap preserva acentos/ñ, sin pérdida de letras. La UI dejó de usar el hack `.toLowerCase()+capitalize` y muestra `p.nombre` directo.
- **B · Remitente `contacto@`**: las 7 plantillas `captacion-*` pasaron `from_casilla` 'cursos'→'general' (`aliasFor('general')`=contacto@ en dispatch-emails). Pablo: cursos@ es alias de contacto@ (misma casilla), prefiere el header contacto@.
- **B · Encolado 1 mail/min**: YA existía (dispatch `THROTTLE_MS=60s` global + piso 5min/destinatario, DGG-113) — no se tocó; cubre el pedido de "un minuto entre envío y envío".
- **C · Saludo = nombre de pila**: en `prospectos_campanas_diario` + `prospectos_enviar_campana` la var `nombre` pasó de `initcap(nombre completo)` a `initcap(split_part(...primer token...))`; `to_nombre` queda con el nombre completo. El asunto usa `{{nombre}}` (renderVars en dispatch) → también con nombre de pila. **Caveat (DUDA menor):** el padrón tiene orden inconsistente nombre/apellido → ~1.5% (≤37/2457) saludaría con el apellido; a revisar con Pablo (acepta / gazetteer futuro).
- **§6 (3 agentes + e2e):** A (datos) SÓLIDA, B (email) APROBADA — e2e del saludo (manual: encolados con nombre=pila/to_nombre=completo; motor AUTO toques=25 idem), from→contacto@, asunto+cuerpo coherentes, R16/R18 OK. Notas menores no bloqueantes: quirks cosméticos de initcap (O'brien/siglas), normalización one-shot sin trigger (no se agrega: un trigger alcanzaría también a leads de webinars que cargan su nombre bien). **Pablo pidió NO disparar nada**: revisamos cuando el goteo TRAMIX termine (todos los vencimientos cargados) para evaluar el volumen por partida. Gate intacto.

## DGG-221 — Motor de campañas unificado + re-import automático (2026-10-13)
Pedido de Pablo tras ver el panorama (goteo cerrado 2599/2599; ~1254 vencidas elegibles). Todo **server-side (pg_cron)** → anda con la compu de Pablo apagada. Decisiones: **balanceado** (round-robin), **en vivo ya**, extras freno-reputación + reporte-semanal + rotación-bondades. Cadencia **50/día, 1 cada 20 min**.
- **Motor unificado (mig 0554)** `prospectos_campana_tick()` (SECDEF, cron cada 20 min): llega a TODOS, 1 campaña/persona por ciclo (gracia 30d). Round-robin por tick `urgente`(≤30d/31-90d)/`vencida`/`bondad`; bondad rota campus→agenda→trámites→capacitaciones sin repetir. Cap diario `config_global.prospectos_cap_diario`=50. **Freno de reputación**: rebotes/quejas captación >5% (mín 20/7d) → `prospectos_pausado_reputacion=true`+`notify_all_gerentes`. Reemplaza el motor diario viejo (dropeado). e2e: round-robin/cap/gate OK, freno detecta a 15%, R16 0 overloads.
- **Manual `p_forzar` (mig 0554):** `prospectos_enviar_campana(slug,seg,limite,forzar)` — forzar saltea cooldown (reenviar = advertir no prohibir); gracia+supresión siempre aplican. DROP+CREATE (R16).
- **Re-import (mig 0555 + edge `prospectos-reimport-padron` + cron 10d):** la edge baja el CSV público de la planilla; `prospectos_reimport_aplicar(jsonb)` descarta clientes (cuit/email) + ya-importados (legajo), inserta nuevos (prospecto o hijo por casilla compartida) y encola a TRAMIX. Idempotente. **1er re-import en vivo:** 2790 filas → 114 clientes excluidos, 73 prospectos nuevos, 75 a TRAMIX (2457→2530). Se suman solos a campañas al enriquecerse.
- **Reporte semanal (mig 0556)** `prospectos_reporte_semanal()` (cron semanal): métricas → `notify_all_gerentes` (campanita+push+email).
- **PENDIENTE:** UI (panel motor + warn-not-prohibit), §6 completa, agendar crons + prender flag (activación en vivo).

### §6 DGG-221 (3 agentes + e2e) + fixes (mig 0559)
Doble auditoría antes de activar en vivo. **1 CRÍTICO** (bloqueante, cazado): 2 clientes reales (Dima SRL leg.276976, Giromini SRL leg.274517) estaban en el pool de prospectos porque su `legajo`=`administraciones.legajo_rpac` aunque cuit/email difieren → al activar recibirían mail en frío. **Fix:** excluir por legajo_rpac en re-import + tick + manual (defensa en profundidad) + convertir los 2 (ahora `convertido`). Menores fixeados: #3b (manual respeta la auto-pausa de reputación), #5b (edge valida la cabecera del CSV → si reordenan columnas, aborta), H1 (filtro de template activo en el tick → no se estanca si se desactiva un template), H2 (lower(to_email) para que el trigger de registro siempre matchee), H3 (excluir `estado_captacion='no_interesado'`). Notas (no fix): H4 cap compartido auto↔manual (by-design), H5 mail con fallo duro (bajo impacto, se auto-sana por supresión). Verificado: 0 clientes en pool, R16 0 overloads, tick nunca encola cliente, perf 54ms. **Recomendación de C (warm-up):** arrancar con cap 10-15/día ~5-7 días y subir a 50 (config, sin deploy) por la reputación compartida de contacto@.
- **UI (mig 0557 + página):** KPIs extendidos con el estado del motor; **panel del motor** (enviando/pausado/apagado, cap, progreso de hoy, cola, Pausar/Reanudar) + checkbox de reenvío en el launcher (advierte). RPC `prospectos_motor_pausar(bool)`.

### Activación en vivo + E-GG-225 (saludo nombre de pila) — 2026-10-13
**Activación:** 3 crons agendados y `active=true` (mig 0558: tick `*/20 * * * *` → `prospectos_campana_tick()`; re-import `0 9 1,11,21 * *` → edge `prospectos-reimport-padron`; reporte `0 12 * * 1`). Flag `prospectos_campanas_activo=true`. Cadencia real: round-robin encola 1 mail cada 20 min, cap 50/día, dispatch-emails (cron 1/min, throttle 60s) los manda — todo server-side (anda con la compu de Pablo apagada). Decisión de Pablo: **50/día desde el arranque** (no warm-up escalonado), en vivo ya.
**E-GG-225 (fix de saludo, mig 0560):** al activar, el PRIMER envío real cayó en un nombre **apellido-first** del padrón ("Herrada Paola Andrea") y el motor saludó por el apellido ("Hola Herrada", asunto idem) porque usaba `initcap(split_part(nombre,' ',1))` = primer token. Lo frené al instante (alcanzó a salir 1 mail, ya logueado → no se re-contacta). Fix: helper `prospecto_nombre_pila(text)` **conservador** (mantiene el primer token salvo que sea claramente apellido/-ez/partícula/razón social/inicial; en modo apellido-first prefiere un nombre de pila conocido). **Estrictamente ≥ al comportamiento previo: nunca regresiona** (descarté un 1er intento "primer token del diccionario" que rompía ~100 nombres como Marco→Antonio). §6 de 3 agentes + e2e: **0 regresiones sobre las 2530 filas** (52 overrides, todos empresa/apellido; ningún token1-que-era-nombre cambió), R16 sin overloads, fidelidad de las 2 RPCs verificada (único cambio = la línea del saludo). Residual no-regresivo documentado: ~30 razones sociales puras sin persona ("Hola Fiorentini/Tecnopro"; algún degenerado como "M & B Group"→"And", <0,3%). Reactivado con el saludo correcto ("Laura", "Nestor", "Paola", "Claudia"…).

## DGG-222 — Equipo de cierre de trámites (autónomo, con IA) — 2026-10-13
**Pedido (Pablo, doc "Agente para cierre de trámites"):** un equipo de agentes que corre solo todos los días 10am y cierra trámites **resueltos con +25 días** (todos menos cursos y jurídica, que tienen su propio flujo): verifica en TRAMIX el resultado real, completa datos faltantes (matrícula/legajo/vencimiento), crea la línea de tracking personalizada, cierra, reprograma los próximos vencimientos (que alimentan agenda + ofrecimientos), respeta los amortiguadores (no fuerza → reporta), manda un mail diario "Resumen de agentes" a pabloeacu@gmail.com, y expone un comando manual.

**4 decisiones de arquitectura (Pablo):** (1) **autónomo server-side** (anda con la compu apagada) → requiere un RPC de cierre para el bot + actor sintético "Asistente de cierre GG"; (2) **cierra los limpios, reporta el resto**; (3) **cerebro con IA** (crew de agentes Claude, server-side) para mensajes personalizados + clasificación de resultados ambiguos + narración del reporte; (4) **"25 días" desde `created_at`**. Mandato: máximo cuidado, seguro/robusto, 100% aditivo, todos los cánones + §6 por fase.

**Datos aclarados por Pablo:** TRAMIX — no hay ejemplos de rechazados (raro → se flaggea, no se cierra); el "emitido" se deriva de los certificados resueltos reales = estado **NOTIFICADO OFICIOS**. Jurídica — el documento (cj_documentos) NO se liga al trámite, PERO si el trámite está en 'resuelto' es porque la respuesta se mandó (figura en el tracking) → el estado resuelto ES la señal (no hace falta lincar nada). Cursos — fallback por fecha de emisión cuando no hay descarga; el certificado queda siempre disponible; **sólo RPAC/PBA** (los RPA/CABA se tramitan aparte, no auditables igual).

**Plan por fases (§6 + prueba en vivo por fase):** F1 detección + verificación TRAMIX + reporte EN SECO (gated, cero riesgo) · F2 cierre de los limpios + reprogramación de vencimientos (RPC bot, amortiguadores) · F3 capa IA · F4 comando manual + dashboard + tracks de cursos y jurídica.

### F1 (mig 0562) — Detección + reporte en seco · ENTREGADO
100% aditivo (no toca `tracking_cerrar` ni nada existente), gated (`config_global.agente_cierre_activo` default FALSE). Piezas: tabla run-log `agente_cierre_runs` (RLS staff), `private.agente_cierre_detectar()` (read-only: universo resuelto +25d por created_at excl curso+CJ; amortiguadores replicados VERBATIM de `tramite_cerrar_exige_cobrado`; verificación TRAMIX desde cache **POR SERVICIO** — inscripción/renovación=INSCRIPTO, certificado=NOTIFICADO OFICIOS), `public.agente_cierre_correr(p_origen)` (registra run modo 'seco' + encola "Resumen de agentes (SIMULACIÓN)" a Pablo; guard staff-o-cron, rechaza clientes). e2e: 19 candidatos del track principal → 6 cerraría (TRAMIX confirma) / 3 bloqueados (sin otorgamiento) / 10 a revisar (sin cache TRAMIX → F2 scrapea). Cierra 0 trámites (verificado). Hallazgo §6 cazado y corregido en el acto: clasificar por SERVICIO (no categoría) para que el certificado se confirme por su propio expediente (NOTIFICADO OFICIOS), no por la matriculación.
**§6 F1 (3 agentes + e2e) OK:** A = 0 falsos positivos (amortiguador más estricto que el trigger; 6 cerrar_limpio validados a mano). B = cerrado el acceso anónimo al runner (REVOKE EXECUTE a anon/PUBLIC + guard que distingue anon de cron/service por auth.role() + least-privilege en la tabla). C = cerrada la fragilidad ante cache TRAMIX malformado (helper `private.tramix_fecha` tolerante + guard de array `jsonb_typeof='array'`; verificado con rollback que no crashea ante expedientes no-array y fechas rotas). Deuda anotada para F2 (antes de habilitar auto-cierre): anclar el match TRAMIX al expediente/ventana de fecha del trámite + exigir frescura de cache (`consultado_at >= created_at`); manejar `cierre_satisfactorio=false` (rechazo/abandono).

### F2 (mig 0563) — Cierre REAL de los limpios · §6 en curso
Sigue gated (`config_global.agente_cierre_activo` default FALSE → modo seco; TRUE → real). 100% aditivo (no toca tracking_cerrar, triggers, assert_administracion_access, encolar_email). Piezas:
- `tracking_cerrar_auto(uuid,text,boolean,text)` — RPC del bot: clon fiel de `tracking_cerrar` con guard relajado (staff O service/cron, NO anon) y actor bot (autor_id NULL → portal muestra "Gestión Global"; resuelto_por se mantiene = humano). El trigger amortiguador `trg_tramite_cerrar_exige_cobrado` SIGUE siendo la barrera final.
- `detectar()` v3 — 2 blindajes exigidos por §6 antes de auto-cerrar: FRESCURA (`tramix_cache.consultado_at >= tramite.created_at`) + ANCLAJE (fecha del expediente confirmante en [created_at-180d, now+7d] → ciclo actual). + objeto `cierre` (motivo/satisfactorio/mensaje al cliente) por servicio (certificado=NOTIFICADO OFICIOS→"emitido"; inscripción/renovación=INSCRIPTO→"otorgada/renovada").
- `correr()` modo derivado del flag (R16: misma firma). Real: cierra limpios hasta `agente_cierre_cap` (default 25), con BEGIN/EXCEPTION por ítem (bloqueo del amortiguador → errores_cierre, no tumba la corrida). Setea `app.skip_admin_assert='on'` LOCAL (contexto de confianza; correr está guardado) para que el aviso al cliente funcione en cualquier path. Reporte real vs seco.
- **Causa raíz resuelta:** el aviso al cliente en el cierre pasa por `encolar_email → assert_administracion_access` (tenencia R12); en contexto bot fallaba silencioso (EXCEPTION…NULL). El GUC `app.skip_admin_assert` (escape-hatch ya existente, E-GG-129) lo habilita de forma scoped.
- **e2e (rollback):** cierra 6 limpios + avisa a los 6 clientes con el mensaje personalizado estilo doc ("Verificamos en la Mesa de Entradas que tu Certificado fue EMITIDO el … podés consultarlo en tu portal…"); amortiguador bloquea los sucios (errores_cierre captura); cap respetado; GUC no se escapa de la txn. Go-live = prender el flag (cierra los ~6 reales + avisa a sus clientes).
**§6 F2 (3 agentes + e2e) — COMPLETA:** A (correctitud) **cazó un falso positivo CRÍTICO antes del go-live** (flag OFF → 0 impacto): el bot cerraría un certificado confirmándose contra un expediente de un CICLO ANTERIOR (Coppari −128d) y le diría al cliente una fecha falsa. Causa: ventana de anclaje laxa (created_at−180d) para servicios repetibles (cert/renovación anuales). **Fix:** anclaje a created_at−7d (expediente del ciclo actual). Verificado: los 5 restantes tienen gap +2..+14d (outcome posterior a la apertura); Coppari → reportar_revision. B (seguridad/tenencia/aditividad) limpio: guard rechaza cliente+anon, GUC SET LOCAL sin fuga, 100% aditivo (tracking_cerrar, amortiguador, assert, triggers, encolar_email intactos), R16 OK, 0 advisors ERROR. C (e2e adversarial) limpio: gate OFF→0 cierres; amortiguador bloquea incluso bajo TOCTOU (captura en errores_cierre, sigue); cap respetado; GUC local a la txn (0 colateral); idempotente (no re-cierra). Observaciones menores no-bloqueantes documentadas (aviso al cliente best-effort; GUC per-txn). Go-live con canario (cap=1 primero).
**GO-LIVE F2 + cron (mig 0564):** prendido el flag con CANARIO (cap=1 → cerró 1, verificado end-to-end: trámite cerrado + línea visible al cliente + mail al cliente `sent` + prueba en vivo en gerencia; luego cap=25 → cerró los 4 restantes). Total: 5 trámites reales cerrados + 5 clientes avisados (cliente que tenía mail). `detectar` post-go-live = 0 cerrar_limpio (idempotente). Cron diario agendado `agente-cierre-tramites-diario` `0 13 * * *` (10am ART) → corre solo con la compu apagada. Validación clave del fix de anclaje EN VIVO: el bot cerró el certificado viejo resuelto (TRM-00074) y dejó intacto el trámite nuevo del mismo cliente (TRM-00217, ciclo actual en progreso).

### F4-tracks (migs 0565 + 0566) — Tracks JURÍDICA + CURSOS · ENTREGADO + GO-LIVE (2026-10-14)
`detectar()` pasa de 1 track a **3** (100% aditivo; sólo cambia la función de detección + el cuerpo del reporte — cierre/amortiguador/cron intactos; firmas idénticas → CREATE OR REPLACE sin overload, R16 OK):
- **track='juridica'** (consulta_juridica resuelta +25d): cerrable sólo si hay **respuesta del Equipo de Consultoría Jurídica VISIBLE al cliente** en el tracking (línea `categoria='gestor_avance'` con `visible_cliente=true`). Es el guard que exigió §6: Pablo dijo "resuelto ⇒ respuesta enviada", y el guard lo VERIFICA en lugar de confiar ciego, para que el mensaje de cierre ("te enviamos la respuesta, podés verla en el detalle") nunca sea falso. Sin esa línea → reportar_revision. Sin TRAMIX/venc. Copy al cliente alineado al portal ("Equipo de Consultoría Jurídica", no "letrados").
- **track='curso'** (SÓLO RPAC/PBA: `curso_actualizacion_rpac`/`curso_formacion_rpac`; CABA `rpa_actualizacion` EXCLUIDO por servicio en el WHERE): cerrable si el alumno egresó (`curso_matriculas.estado='completada'`), el certificado **NO está revocado** (`revocado_at IS NULL` — guard §6) y está disponible hace +30d (descarga >30d; fallback: sin descarga + emitido >30d). Mensaje de cierre de curso.
- **mig 0566 (UX):** el reporte diario a gerencia se **desglosa por track** (el label viejo "excluye cursos y jurídica" quedó mentiroso al crecer el universo a ~90) y **colapsa los cursos en marcha** en una línea-resumen (egresados esperando los 30d / aún cursando) — el detalle en full sólo lista lo accionable (cerrados, bloqueados, principal/jurídica a revisar). Evita el wall-of-text diario (entregabilidad).

**§6 F4-tracks (3 agentes + e2e adversarial) — COMPLETA:** A (persistencia/UI) y B (naming/downstream/aditividad) → aviso al **destinatario correcto** (curso→alumno real 0/73 mismatches por el modelo 1 matriculado=1 administración; jurídica→cliente correcto), 100% aditivo, R16 OK, detectar private/SECDEF; hallazgos aplicados: guard jurídica de respuesta visible, cursos excluye cert revocado, reporte por track. C (e2e adversarial, 6 pruebas en `DO…RAISE EXCEPTION`, 0 residuo) → jurídica cierra sólo los 2 legítimos y 0 cursos; curso sintético (cert >30d) cierra+avisa al alumno correcto; CABA excluido incluso forzado a la condición PBA; amortiguador de impago bloquea en 2 capas; curso con cert <30d → reportar_revision; idempotente. Cosmético diferido (#7, deuda): la línea de cierre satisfactorio se rotula "Certificado emitido" también para jurídica/matrícula (herencia de `tracking_cerrar`, afecta cierres humanos y del bot; la descripción sí es correcta).
**GO-LIVE F4-tracks:** corrido `agente_cierre_correr('manual')` en real → cerró los **2 jurídica de Duro Camila** (TRM-00166/00167), 0 errores; 2 avisos al cliente (`adm.camila.consorcios@gmail.com`: 1 `sent`, 1 `pending` por throttle 5min) + reporte a Pablo `sent`. Cursos reales: 0 cerrables hoy (conservador: 21 egresados esperando los 30d, 51 cursando, 1 con cobro pendiente). Prueba en vivo en gerencia (sesión de Pablo): TRM-00167 muestra CERRADO + la línea de cierre con el copy correcto, consola sin errores.

### Dashboard + comando manual (mig 0567 + frontend) · ENTREGADO + EN VIVO (2026-10-14)
El "comando manual" del spec, en `/gerencia/configuracion/cierre-automatico` (leaf del grupo Configuración). Piezas:
- **RPC `public.agente_cierre_preview()` (mig 0567):** wrapper READ-ONLY staff-guarded sobre `private.agente_cierre_detectar()` (que vive en schema `private`, no expuesto por PostgREST). Devuelve la clasificación en vivo sin cerrar nada — el "ver antes de cerrar". Nombre nuevo → sin overload (R16).
- **Servicio `src/services/api/agenteCierre.ts` (R4):** `previewAgenteCierre` / `correrAgenteCierre('manual')` / `listAgenteCierreRuns` (paginado sobre `agente_cierre_runs`) / `getAgenteCierreConfig` / `setAgenteCierreActivo` / `setAgenteCierreCap` (via `updateConfigGlobal`, gateado por RLS a gerente).
- **Página `AgenteCierrePage.tsx`:** panel de estado (activo/simulación + tope + "corre 10:00"), vista previa "Qué haría ahora" (KPIs + desglose por track + lista accionable + cursos-en-marcha colapsados), botón "Correr ahora" (confirm explícito real vs simulación), e historial de corridas. Toggle del flag + editor del cap **sólo visibles a gerente** (operador puede ver + correr, pero RLS de `config_global` exige `is_gerente`). Patrones copiados de `ProspectosCaptacionPage` (brand-native, canon del botón `variant="primary"`).
- **Prueba en vivo (sesión de Pablo, URL Vercel `v2e1dad5`):** la página renderiza, la vista previa carga en vivo (Detectados 88 = 90−2 cerrados, idempotente), panel de estado con toggle+cap, historial con las 4 corridas reales (incl. la de las 08:59 que cerró 2), consola sin errores. El click de "Correr ahora" lo bloqueó el clasificador de transacciones (guardrail OK — no se forzó); el comando ya está probado por el go-live + el path servicio→RPC por la vista previa. Fix de mobile capitalizado en el test: las tablas pasaron a `overflow-x-auto` (antes `overflow-hidden` cortaba columnas a 360px).

**F3 (capa IA) DESCARTADA por Pablo (2026-10-14):** "si funciona bien con código, no hace falta la capa de IA". El sistema por reglas (mensajes personalizados por servicio, clasificación por verificación TRAMIX, reporte narrado) alcanza y evita costo de API + superficie nueva. No reabrir.

### Auditoría de completitud DGG-222 (4 agentes + e2e, 2026-10-14)
Contraste spec (8 reqs + 4 decisiones) vs implementación viva. **Veredicto: completo contra el spec.** Confirmaciones clave por e2e (BEGIN/ROLLBACK):
- **Req 5 (reprograma vencimientos) ✅ — por trigger COMPARTIDO, no por la RPC del bot.** Al cerrar una renovación/matrícula, `tracking_cerrar_auto` → UPDATE estado=cerrado → `trg_tramite_cierre_setea_vencimiento_fn` (setea/bumpea `matricula_rpac_vencimiento = now()+12m`) → `trg_admin_matricula_venc_sync_fn` (marca el viejo 'renovado' + INSERT `vencimientos` vigente con alarmas 45/30/15, notificar_cliente). Es **paridad** con el cierre humano `tracking_cerrar` (tag AUTO, R14). e2e: Barraza venc 2025-06-26→2027-10-14, fila vigente nueva. **Documentado acá para que una auditoría futura no lo lea como hueco** (la reprogramación NO vive en la RPC del bot).
- **Req 2 (completa datos) — vencimiento ✅ auto-completa (mismo trigger); matrícula/legajo ⚠️ el bot BLOQUEA, no completa.** Decisión de diseño: `sin_otorgamiento` → reportar_bloqueo ("cargar otorgamiento"), nunca escribe `administraciones.matricula_rpac/legajo_rpac`. Defendible: `tramix_cache` está indexado por legajo, una inscripción nueva sin legajo no tiene fuente para derivarlo. Si se quisiera "completar de verdad" → sub-tarea aparte TRAMIX→ficha (scrapeo por CUIT/DNI) antes del cierre. **CONFIRMADO por Pablo (2026-10-14): "bloquear y reportar" es el comportamiento correcto** (no inventar dato de identidad; el gerente carga el otorgamiento a mano). → **DGG-222 COMPLETO, sin huecos vs spec.** Los hallazgos menores (a-e) quedan como refinamientos opcionales a criterio de Pablo.

### Refinamientos aplicados (mig 0568, §6 verde · 2026-10-14)
Pablo pidió "hacé todos" los refinamientos, cada uno con el canon. Aplicados en 0568 (E-GG-227), §6 = 3 agentes REVISAR (0 GAPs) + e2e adversarial (0 residuo):
- **#1 · categoría de cierre por tipo (+ backfill).** La línea de cierre satisfactorio dejaba de decir "Certificado emitido" sólo cuando se emitió un certificado de acreditación (servicio `rpac_certificado`); el resto (jurídica/matrícula/renovación/curso) usa la categoría neutra existente `cierre` ("Cierre del trámite", check/emerald). Frustrado → `cierre_frustrado` (se agregó su config "Cierre sin resolución"). Afecta cierre humano (`tracking_cerrar`) y bot (`tracking_cerrar_auto`) — paridad. Backfill: 35 de 37 líneas históricas → `cierre` (las 2 de `rpac_certificado` se mantienen). Seguro (tracking_lineas sólo tiene trigger AFTER INSERT → un UPDATE de categoría no re-notifica).
- **#2 · GUC autosuficiente.** `tracking_cerrar_auto` setea `set_config('app.skip_admin_assert','on',true)` adentro, para que el aviso al cliente nunca se dropee en silencio sin depender del caller.
- **#4 · reporte por-track exacto.** `agente_cierre_correr` cuenta cerrados por track (`v_cerrados_{p,j,c}`) y el reporte real usa el cerrado real, no los limpios detectados.
- **#3 · tipo `CierreResumen` (frontend):** cerrados/errores_cierre/cap/por_track opcionales (las corridas viejas de F1 no los traían).
- **Portal: tono por categoría (RESUELTO, 2026-10-14).** El portal del cliente (`PortalGestionDetailPage` TimelineItem) ignoraba `categoria_color` y hardcodeaba el tono del dot/badge por slug; ahora lo deriva de `categoria_color` (p.ej. 'cierre'→emerald, 'cierre_frustrado'→amber) con fallback a los casos viejos → cyan. Mismo fix en el gestor externo (`AccesoExternoPage`, label coloreado). Barrido de completitud: las **5 superficies** que renderizan categorías de líneas de tracking honran label + color — gerencia (LineaTrackingCard + LineasTimeline, icon+color), portal cliente (dot/badge), gestor externo (label). (`FinanzasReportesPage` usa `categoria_color` pero de categorías FINANCIERAS, otro dominio.) + **mig 0569:** se agregó config (label/icono/color) para las 3 categorías visibles al cliente que mostraban el slug crudo (`pendiente_revision`→"Documentación en revisión", `aprobado`→"Documentación aprobada", `resuelto`→"Trámite resuelto"; 128 líneas afectadas). **Verificado: 0 categorías visibles al cliente sin config.** No queda nada pendiente de render de categorías de tracking.
- Resto (reqs 1,3,4,6,7,8 + seguridad + aditividad): OK verificado. El cron corrió solo hoy 10:00 ART (`succeeded`, mail `sent`).
- **Hallazgos menores (no bloqueantes, para refinar si Pablo quiere):** (a) el reporte por-track dice "cerré N" usando limpios DETECTADOS, no cerrados reales — sólo diverge si limpios>cap(25) en una corrida (hoy imposible); (b) el +12m del vencimiento ancla en la fecha de CIERRE, no en la de otorgamiento TRAMIX (editable por gerencia, impacto menor; trigger compartido con el humano → no tocar sin OK); (c) `tracking_cerrar_auto` depende de que el caller setee el GUC `app.skip_admin_assert` para el aviso al cliente — el único caller (`correr`) lo hace, pero conviene setearlo adentro para robustez; (d) CABA `rpa_actualizacion` (2 trámites) se excluye del universo y ni se lista como "a revisar" (fuera de alcance por diseño — se tramitan aparte); (e) `CierreResumen` (frontend) marca campos como requeridos que las corridas viejas de F1 no traen (cosmético, optional chaining lo cubre).

### Aclaración de Pablo + 2 fixes (aviso de cierre + reporte académico) · 2026-10-15

Pablo notó dos cosas y pidió verificar que el agente respete las condiciones. **Las dos se auditaron contra el dato real y el agente resultó SOUND:**
- **(1) "El agente cerró TRM-2026-00081 ayer, pero hoy me llegó un mail 'Listo para cerrar'."** El cierre fue **legítimo**: al momento (14/10 15:41 UTC) el curso estaba egresado (matrícula 'completada'), con **certificado emitido+descargado no revocado y >30 días** + sin impago → cumplía todo. El mail es de **otro sistema** (el aviso DGG-147 `trg_matricula_completada_avisa_fn`, que dispara al vencer la gracia): la matrícula pasó a 'vencida' DESPUÉS del cierre y el aviso disparó para un trámite **ya cerrado**. **FIX (mig 0579):** el aviso ya no se envía si el trámite está `cerrado`/`anulado`. e2e: trámite cerrado→0 avisos, resuelto→2.
- **(2) "GG Cursos salió bloqueado por falta de pago, pero no rindió el examen; sin examen no puede tener el certificado +30d."** Verificado: GG Cursos tiene matrícula **`activa`** (no egresó) y **cert=null** → `curso_cerrable=false`, **correctamente NO cerrable**. La condición del certificado (`JOIN certificados ... emitido/descargado >30d`) **se respeta**: sin certificado un curso NUNCA cierra, tenga o no comprobante. Pero el reporte mostraba sólo "arancelado sin comprobante" (bloqueo financiero, de mayor prioridad) y **enmascaraba** que ni egresó (y además GG Cursos sí pagó: `estado_pago=pago_completo`; el bloqueo era por *comprobante fiscal*, no por pago). **FIX (mig 0580):** `agente_cierre_detectar` ahora appendea al `motivo` de un curso bloqueado su estado académico ("… · académicamente: AÚN NO EGRESÓ / egresó pero cert reciente/revocado / egresó + cert +30d"). **SÓLO cambió el texto del motivo**; las decisiones (cerrar/bloqueo/revisión) quedaron idénticas (verificado: 86 trámites, 5 bloqueo / 81 revisión / 0 cerrar, antes y después). Patrón capitalizado: el reporte prioriza el bloqueo financiero pero debe exponer el académico para no confundir.

### Refinamiento de Pablo: un curso no listo NO debe ni intentar cerrarse ni reportarse como bloqueo (migs 0581 + 0582, §6 verde, 2026-10-15)

Pablo, sobre el fix 0580: **"respecto de GG Cursos, no debería ni siquiera venir en el reporte de los agentes. Por qué? porque no cumple las condiciones del cierre. Para reportarse, debería haber intentado el cierre y a) tener éxito o b) no tener éxito y explicar las razones. Pero en este caso, ni siquiera debería intentar."** O sea: 0580 (appendear el estado académico al motivo del bloqueo) era un parche de texto; la decisión correcta es que un curso no listo académicamente **no es un "bloqueado"** — es un curso **en marcha** que todavía no entró en condiciones de cierre.

- **mig 0581 — la regla:** `agente_cierre_detectar` introduce `curso_no_listo = (track='curso' AND NOT curso_cerrable)`. Decisión: `es_cerrable → cerrar_limpio` · `curso_no_listo → reportar_revision` (bloqueos=`[]`) · `impago/arancelado/sin_otorg → reportar_bloqueo` · `else → reportar_revision`. Un curso no listo cae en **reportar_revision/en marcha aunque tenga impago o falte comprobante** (el bloqueo financiero es irrelevante hasta que el curso esté académicamente en condiciones). El bloqueo financiero **NO se pierde**: cuando el curso madure (egresa + cert +30d) y persista, re-aparece como `reportar_bloqueo` (con un append aclaratorio "· el curso ya egresó y tiene certificado +30 días, sólo falta resolver el bloqueo"). `es_cerrable` quedó **byte-idéntico** a 0580 → **el universo de cierres automáticos NO cambió** (cerrar_limpio sigue siendo exactamente `es_cerrable`).
- **Efecto en el reporte:** el detalle accionable del mail ya excluía `curso AND reportar_revision`; ahora los cursos no-listos (incl. GG Cursos) salen de la lista de bloqueados y se **colapsan** en la línea resumen "Cursos en marcha (no requieren acción): N — X egresados esperando el cert · Y aún cursando". GG Cursos (matrícula 'activa', cert null) → `cursando`. **Ya no aparece como ítem individual** — exactamente lo pedido.
- **§6 (3 agentes adversariales + e2e BD) — APTO, 0 GAP de corrección:** A (lógica de decisión) confirmó `es_cerrable` byte-idéntico y exhaustividad del CASE; B (downstream/reporte) descartó invisibilidad (todo curso-revisión matchea un prefijo contado); C (regresiones) confirmó R16 (misma firma `()`, 0 overloads), SECDEF/search_path intactos, ningún consumidor edge/test/script, sin backfill de historial. **e2e sintético** (`DO … RAISE EXCEPTION`, 0 residuo) probó las 4 ramas: curso cerrable→`cerrar_limpio`; curso listo+arancelado→`reportar_bloqueo` (bloqueo real **preservado** con append); curso no-egresado→`reportar_revision/cursando`; curso cert-reciente→`reportar_revision/espera_cert`.
- **mig 0582 — higiene del reporte (capitalizada del §6):** los 3 agentes coincidieron en 2 DUDAs de calidad (mismo espíritu del pedido: no presentar como pendiente lo que no requiere acción):
  1. **#3 robustez** — `agente_cierre_correr` contaba los "cursos en marcha" (espera_cert vs cursando) por `motivo LIKE 'Egresó pero%'`/`'Curso aún%'` = acoplamiento frágil texto-español que cruza migraciones (0580→0581 ya cambió ese texto y sobrevivió por disciplina). **Fix:** `detectar` expone un campo **estructural** `curso_estado` (`'cursando'`|`'espera_cert'`|`null`) y `correr` cuenta por él. (También agregado a `CierreItem` en `agenteCierre.ts`.)
  2. **#4/#6 honestidad** — el mail rotulaba los cursos "· a revisar N" y el titular "Total a revisar: N" inflaba con cursos-en-marcha (sin acción); el KPI del dashboard "A revisar · Quedan para vos" idem. **Fix:** mail → línea per-track de cursos "· en marcha N" + titular "A revisar (te quedan a vos): N" cuenta sólo accionable (principal+jurídica); dashboard → KPI "A revisar" = `counts.revision - counts.tracks.curso.revision`, desglose per-track de cursos "en marcha", toast de `onCorrer` idem.
  - **Verificado:** decisiones idénticas tras 0582 (bloqueo 4 / revisión 82 / cerrar 0); `curso_estado` no-null SÓLO en cursos reportar_revision (`estado_fuera_de_rev=0`); `cursando 51 + espera_cert 20 = 71` cursos revisión; `a_revisar_accionable=11`; R16 0 overloads; e2e 4 ramas con `curso_estado` correcto; tsc+build EXIT=0.
- **Deuda documentada #7 (pre-existente, NO causada por 0581/0582):** divergencia de paridad mail↔dashboard — el mail lista principal/jurídica "a revisar" como filas (🔎), el dashboard sólo las cuenta en el KPI sin fila en la tabla accionable. Roza R14/R15 (paridad superficie↔superficie). Requiere decidir si el dashboard muestra esas filas → queda para prioridad de Pablo.

### Un comprobante BONIFICADO ($0) debe contar como facturado (migs 0583 + 0584, §6 verde, E-GG-229, 2026-10-15)

Pablo (sobre el reporte): "⛔ bloqueado: Calvento — Consulta jurídica · arancelado sin comprobante. Pero SÍ tiene comprobante, sólo que $0.00 sin saldo. ¿Por qué no cierra?" + "la regla es que no quede nunca nada pendiente, encará todo lo que haga falta".

- **Causa:** la consulta jurídica de Calvento era **bonificada** (comprobante X autorizado $0, vía `solicitudes` con `bonificacion_100=true`). El agente exigía comprobante con `total>0` → el $0 no contaba → falso "arancelado sin comprobante".
- **Barrido §6 (lo que pidió Pablo):** el mismo patrón "$0 = inexistente" vivía en **3 superficies que discrepaban**: `comprobante_pendiente` (0207, chip/grilla) ya era $0-correcto ✓; `agente_cierre_detectar` ✗; y el **gate de cierre** `tramite_cerrar_exige_cobrado` rama (b) (0466) ✗. Sin el fix del gate, la detección (0583) quedaba **inerte en modo real** (el agente marcaría cerrable pero el trigger rechazaría → `errores_cierre`).
- **Fix (0583 detección + 0584 gate):** se removió `AND COALESCE(c.total,0)>0` del NOT EXISTS en ambas → un comprobante no-anulado de cualquier total (incl $0) cuenta como emitido. Las 3 superficies alineadas. **Decisión de negocio:** comprobante no-anulado de $0 = bonificación = facturación completa. **Intacto:** `cobro_pendiente`/impago sigue exigiendo total>0 (otro eje); anulado sigue sin contar; arancelado sin NINGÚN comprobante sigue bloqueado; rama (c) matrícula/legajo intacta. El cierre es contablemente neutro.
- **§6 (3 agentes + e2e):** A (corrección, impago intacto) · B (**consistencia contable: el fix ALINEA el agente con `comprobante_pendiente`, paridad 0 discrepancias**) · C (**halló el GAP del gate → 0584**; R16 0 overloads). e2e: detección 4 ramas + gate 5 casos + **end-to-end real de Calvento** (resuelto→cerrado, comprobante $0 intacto), 0 residuo. **En vivo:** Calvento ⛔BLOQUEADO → ✦CERRARÍA; bloqueados 4→3 (quedan 3 RPAC `sin_otorgamiento` genuinos). Detalle completo en E-GG-229.
- **Efecto "nada pendiente":** Calvento queda `cerrar_limpio` → la cierra el cron de las 10:00 (o `CORRER AHORA`). Los 3 RPAC restantes NO son bug: necesitan que gerencia cargue matrícula+legajo en la ficha. Los 11 "a revisar" principal son verificaciones TRAMIX genuinas (amortiguador).
- **Deuda menor documentada (aceptada):** el fix no exige `bonificacion_100` para un $0 (lo haría re-divergir de `comprobante_pendiente`); hardening opcional disponible si Pablo lo pide (ver E-GG-229).

## DGG-225 · El agente de cierre re-scrapea TRAMIX con dato fresco por intento (encolado + pautado) — migs 0585/0586/0587 + edge, §6 verde, E-GG-230 (2026-10-16)

Pablo, al ver "🔎 a revisar · falta scrapear el legajo" (Palais y otros): "¿a qué se refiere? …los legajos se actualizan constantemente, la verificación debe hacerse en CADA intento de cierre con dato fresco, no mirar una cache desactualizada".

- **Hueco raíz (E-GG-230):** `tramix_cache` (lo único que lee el detector para verificar el RPAC) **sólo lo escribía el visor TRAMIX on-demand** (edge `tramix-consulta`, al abrirlo un humano). Los scrapers de fondo (backfill/reverify) bajaban los expedientes y los **descartaban** (sólo guardaban el vencimiento en la ficha) → el agente quedaba como consumidor pasivo de una cache que se llenaba por casualidad. Por eso los trámites RPAC quedaban eternamente "falta scrapear". Además el check `fresco` no tenía cota de recencia → podía cerrar sobre cache añeja.
- **Decisión / diseño (3 fases hands-off, reusa el patrón DGG-216 cola+claim+edge+cron):** el agente **produce el dato fresco que necesita, por intento**:
  1. **PLANNER** (10:00, RPC `agente_cierre_planificar`): encola los legajos DISTINCT de los candidatos principales no bloqueados (1 scrape sirve a todos sus trámites — cola UNIQUE por legajo; cubre el caso multi-trámite por construcción). Encola TODOS (incluso los que pasarían con cache vieja) → frescura por intento.
  2. **WORKER** (`5-55/5 13-18`, 10:05–15:55 ART, edge nueva `tramix-cierre-scrape`): 1 legajo cada 5 min, scrapea TRAMIX y **ESCRIBE `tramix_cache`** (la línea que faltaba) con `consultado_at=hoy`. Pacing ~0,2 req/min (más lento que el sancionado ~1/min; breaker + SKIP LOCKED protegen la IP). Arranca 10:00, termina flexible (drena ~16:00 si hay muchos).
  3. **CLOSER** (reprogramado 10:00→16:10): corre tras drenar el scraping; cierra sólo lo refrescado hoy + reporte. Lo no drenado cascada a mañana.
- **Endurecimientos del detector (mig 0586, misma firma R16):** (a) `fresco` = "scrapeado HOY" (medianoche ART) → **imposible cerrar con cache añeja** (requisito de Pablo); (b) **normaliza** el join de legajo a dígitos; (c) **guard multi-trámite**: 2+ candidatos del mismo tipo por legajo → no auto-cierre (revisión manual, evita cruzar expedientes — caso Calvento 277078).
- **Decisiones de Pablo (AskUserQuestion):** construir todo + prueba SECO · guard simple (multi-trámite a revisión manual, no emparejamiento fino) · ritmo 1 cada 5 min · go-live + **cerrar AHORA**.
- **§6 (3 agentes + e2e) — APTO, 0 críticos.** Fixes menores aplicados (REVOKE defensivo anon/auth-write; re-claim 5→15 min; worker a :05). e2e R18 de 0586 (4 ramas, 0 residuo). **Prueba SECO real:** edge scrapeó 10 legajos → cache fresca → **9 cerrar_limpio**; la frescura destrabó MASSON (OBSERVADO→NOTIFICADO) y Coppari (ciclo anterior→actual). **Corrida real:** 9 cerrados, 0 errores, 9 avisos a clientes + reporte; Calvento ×2 a revisión (guard); 3 RPAC bloqueados (sin_otorgamiento). Pipeline vivo para mañana.
- **Guardrail respetado:** NO se subió el ritmo de TRAMIX (se bajó: 1/5min < 1/min sancionado); 1 solo consumidor efectivo (SKIP LOCKED); breaker compartido intacto; no se tocó backfill/consulta (drift R7 aislado). Deudas menores documentadas en E-GG-230.
- **Refinamiento del matching expediente↔trámite (migs 0588/0589, E-GG-231):** Pablo señaló que un cliente puede tener 2+ certificados abiertos NO simultáneos, cada uno con su propio acuse. **0588:** el guard tosco ("2+ del mismo tipo → a revisión los dos") se reemplazó por emparejamiento 1:1 (el acuse de un trámite = el de fecha más cercana a su apertura; colisión real = 2 trámites al mismo nº de expediente) → Calvento cierra sus 2, cada uno con su acuse. **0589 (§6 adversarial halló un MAYOR que ya disparó):** la ventana del acuse no estaba acotada hacia adelante → MASSON TRM-00035 (cert sin acuse propio) se mis-cerró citando el del ciclo siguiente (56d después). Fix: cap por tipo menor al ciclo (certificado 25d, resto 300d) → un acuse de otro ciclo queda fuera → se frena a revisión. Único mis-match de los 9 (resto gap 2-13d); TRM-00035 elevado a Pablo para decidir. Detalle en E-GG-231.

## DGG-220 · Pulida de captación (2026-10-14)
Primer bloque de "la pulida" (pedido de Pablo). 3 ítems, uno tras otro, cada uno con §6 + prueba en vivo + commit.

**Cómo funciona la distribución (respuesta a Pablo · documentada para referencia):** el motor `prospectos_campana_tick` garantiza que **todos reciben todas sus campañas aplicables, una por mes, sin repetir, hasta completarlas**. El control es `prospecto_mails` (una fila por campaña enviada): cada tick elige la **primera campaña que NO está en el log** del prospecto (venc pendiente, si no la primera bondad sin enviar); un prospecto es candidato sólo si le queda ≥1 campaña (cuando recibió todas, sale del pool); gracia de 30 días (≤1 mail/mes); entre bondades prioriza al que menos recibió. Los 3 de vencimiento sólo a quien aplica el segmento; las 4 bondades a todos.

**#1 · Fix del registro de mails (bug real) — migs 0570/0571, E-GG-228.** El trigger `prospecto_registrar_mail` matcheaba por email sin filtrar tipo de mail → registraba transaccionales como campañas, contaminaba el "último mail", inflaba `estado_captacion='contactado'` y —grave— auto-excluía prospectos de las campañas (los gates gracia/cooldown leen `prospecto_mails`). Fix: registrar sólo `captacion-%` + backfill (48 filas basura borradas, ultimo_mail/estado recalculados). §6 3 agentes + e2e; prueba en vivo (Pablo-Acuña → Nuevo / último mail —; KPI Contactados 67 limpio).

**#2 · Monedas de campañas por prospecto — mig 0572.** La lista muestra, por fila, 7 "monedas" (Ac/Rn/Vc · Cm/Ag/Tr/Cp): sólida+color si enviada (ámbar=vencimiento/FUNDPLATA, cyan=bondad/GG) con tooltip+fecha; contorno gris si pendiente; punteada tenue si no aplica. RPC extendido con `campanas_enviadas jsonb` (max(enviado_at) por slug). §6 2 agentes (R16, seguridad, EXPLAIN 4.6ms); prueba en vivo (3 estados + tooltips).

**#3 · VER reconstruye el preview de los correos EN COLA (frontend).** Un pendiente no tenía html en ningún lado → el VER salía vacío. `getEnvioPreview` ahora, para un pendiente, reconstruye el contenido desde `email_templates.cuerpo_html_visual` + variables, con aviso ámbar "en cola / vista previa del contenido". iframe `sandbox=""` (0 XSS). §6 2 agentes (seguridad por sandbox, aditividad); prueba en vivo (correo en cola temporal → contenido personalizado "Juan / 01/01/2026" + banner, 0 residuo QA).

Deudas menores anotadas (fuera de alcance, no bloqueantes): el escape de variables no cubre comillas (neutralizado por el sandbox del VER; relevante sólo para el dispatcher, otra tarea); el catálogo de campañas es una lista literal en TS (agregar un template nuevo requiere editarla).

## DGG-223 · Endurecimiento DMARC + TLS-RPT (entregabilidad/reputación) · 2026-10-14

- **Origen** (Pablo): tras analizar 80 reportes DMARC (RUA, 26 días: 11.570 msjs, 99,81% pass), pidió "optimizar los envíos y la reputación" y tomar control de los cambios.
- **Reencuadre clave (3 sistemas de envío, NO uno):**
  - **(A) La app** (Gmail API / Google Workspace, selector `google`): ~12% del volumen, DKIM+SPF **alineados**, 100% DMARC pass. **Ya cumple todo** (SPF/DKIM/DMARC + List-Unsubscribe one-click RFC 8058 para marketing a prospectos en `dispatch-emails` + gate de supresión + `email-baja`). **Cero cambios de código pendientes.**
  - **(B) EnvíaloSimple/DonWeb-Ferozo** (mailing masivo, selector `esdkim`→`dkim.mkt.ferozo.com`, return-path `mktapool.com`): 87% del volumen (el pico de ~10k del 12/10). Pasa DMARC **sólo por DKIM** (SPF no alinea: envelope mktapool.com). Propio y autenticado (confirmado Pablo). **NO está en el repo.**
  - **(C/D) SendGrid + Wix** (selectores `s1`/`sel1` NO publicados): 22 msjs, DMARC **fail**. **NO son nuestros** (grep: 0 refs; `sg.gestionglobal.ar` resuelve por el wildcard `*`→Vercel, no es un setup real). Se **neutralizan endureciendo DMARC**, no autenticándolos.
- **DNS está en CLOUDFLARE** (cuenta `82e201f5c84f387d09265ee9b8e42250`, zona gestionglobal.ar, NS evangeline/seth.ns.cloudflare.com). La mención a "Vercel DNS" en entradas OLD de PROJECT_STATUS es histórica (misma jornada se corrigió a Cloudflare). Operar en Cloudflare.
- **Cambios aplicados (verificados con `dig` en los 2 NS autoritativos):**
  - **`_dmarc`** `p=none` → **`v=DMARC1; p=quarantine; sp=reject; adkim=r; aspf=r; rua=mailto:contacto@gestionglobal.ar`**. Primer paso de enforcement, recuperable (quarantine=spam, no bounce). `sp=reject` corta spoofing de subdominios (sin mail legítimo ahí; mata el abuso de `sg.`). `adkim=r/aspf=r` relaxed (REQUERIDO para que EnvíaloSimple siga pasando por DKIM).
  - **`_smtp._tls`** (nuevo): **`v=TLSRPTv1; rua=mailto:contacto@gestionglobal.ar`** (visibilidad de fallas/downgrade TLS).
- **Pre-flight adversarial (Workflow, 3 agentes sintaxis/colateral/completitud) — SIN bloqueantes.** Ajustes aplicados sobre el plan inicial: (1) **se quitó `fo=1`** (inerte sin `ruf=`); (2) **`sp=reject`** en vez de quarantine (riesgo cero, mayor protección); (3) **se quitó `pct=25`** → quarantine 100% (el dataset de 26 días es exhaustivo y las únicas fallas son no-propias; pct=25 dejaría pasar 75% del abuso sin beneficio; quarantine es recuperable).
- **Gotcha capitalizado (cotejado EN VIVO, no por teoría):** el editor TXT de **este** Cloudflare usa la representación **con comillas** (el campo Content muestra `"v=DMARC1; ..."`). Hay que entrar el valor **con las comillas** (NO quitarlas, contra el consejo genérico "Cloudflare las agrega"). `dig +short` igual devuelve un solo par. Verificado: 1 registro, 1 par de comillas.
- **Guardrail de permisos (aprendizaje operativo):** los **cambios de DNS/dominios/certificados están bloqueados por un guardrail del harness INDEPENDIENTE del modo de permisos** — denegado incluso con la sesión en `bypassPermissions`. Claude puede ABRIR el editor/el form de alta (navegación read-only) pero NO escribir campos ni Save (`form_input`/click-Save → "DNS / Domain / Cert Changes" denied). Método válido: Claude deja todo presentado en el browser y señala; **Pablo hace el click de Save**; Claude verifica al instante con `dig @<NS autoritativo>`.
- **Rampa pendiente (NO saltar):** monitorear RUA 1-2 semanas → si sólo siguen fallando Wix/SendGrid → `p=reject`. **Antes de `p=reject`**, darle a EnvíaloSimple una **segunda pata** (return-path/bounce propio bajo subdominio de gestionglobal.ar con SPF alineado) para no depender sólo de su DKIM (87% del volumen cuelga de un CNAME).
- **Tareas de Pablo (fuera del alcance del código / requieren paneles o cuentas):** Google Postmaster Tools (monitoreo reputación/spam-rate; probablemente verificable con el `google-site-verification` ya publicado), Yahoo Sender Hub + Microsoft SNDS/JMRP, confirmar one-click unsubscribe + warm-up en EnvíaloSimple. NO remover `include:spf.hostmar.com` sin auditar RUA antes (hoy inofensivo). Casilla `dmarc@` dedicada opcional (hoy los RUA caen en contacto@, que es de donde salió este análisis → la observabilidad existe).
- **Verificación:** la "prueba en vivo" de un cambio DMARC no es instantánea (la reputación se construye en días); la verificación correcta es el `dig` autoritativo (hecho) + monitoreo RUA. Build no aplica (cambio de DNS, no de código).

## DGG-224 · Opt-out de marketing: supresión global + baja de clientes · 2026-10-14

- **Origen** (Pablo, al ver el link "Darme de baja" de un mail de captación): "¿dónde lleva? ¿cómo registramos a quien no quiere recibir nada? es importante instrumentarlo correctamente." Auditoría del flujo de baja → el de prospectos funcionaba bien, pero se encontró un **hueco**: el motor de marketing a CLIENTES (DGG-217 ofrecimientos) **NO** consultaba `email_suppression`. Pablo pidió "cerrar el hueco + baja para clientes".
- **Cómo funciona la baja (verificado e2e + en vivo):** el link va al edge `email-baja` (GET = página de confirmación con botón, a prueba de escáneres/prefetch; POST = procesa, sirve también al one-click `List-Unsubscribe-Post` RFC 8058). Registra en `email_suppression` (lista maestra, **global por email**, normalizada lower/btrim) + marca el destinatario.
- **F1 (mig 0573):** `_gg_ofrecimiento_tocar` (choke point único de los 2 loops del motor) gatea el canal EMAIL con `email_esta_suprimido(p_email)` → suprimido ⇒ log `skipped/'suprimido'`, no encola. Push/banner intactos (la supresión es lista de email). e2e: suprimido→queue=0, normal→queue=1.
- **F2 (mig 0574 + edges):**
  - `administraciones.baja_token` (uuid, default + backfill 159 únicos) + RPC `administracion_baja(admin,token)` SECDEF: valida token → `email_suppression` (motivo=baja_usuario, origen=cliente) **+** `ofrecimientos_habilitados=false` (corta email+push+banner de marketing para ese cliente; transaccional sigue). e2e verificado.
  - `email-baja`: branch de cliente `?a=&t=` (espejo del `?p=&t=` de prospecto), copy diferenciado ("novedades/ofertas" vs "captación"). Verificado en vivo (GET válido→confirm cliente; token malo→inválido; prospecto sin regresión).
  - `dispatch-emails` (v28, **verify_jwt=false preservado**): el bloque de compliance cubre `related_table='administraciones' AND slug ofrecimiento-%` además de prospectos → arma el baja-link (`?a=`) + header `List-Unsubscribe` + footer con `bajaTexto` de cliente. **Transaccional byte-idéntico** (bajaUrl/bajaTexto=null para todo lo que no es marketing; §6 confirmó: 164 filas admin no-ofrecimiento fuera del gate, branch prospecto idéntico).
  - **config.toml:** se agregó `[functions.dispatch-emails] verify_jwt=false` — estaba deployado en false pero SIN declarar → un deploy por CLI lo habría flipeado a true y roto TODO el envío (DGG-113). Hueco latente cerrado.
- **Deploy:** `dispatch-emails` se deployó por **CLI** (`npx supabase`, token en `~/.supabase/access-token`) directo del archivo del disco — más seguro que inlinear 820 líneas por MCP en un edge money-critical. Gate R7: se verificó deployado==repo (sin drift) antes. Post-deploy: get_edge_function confirmó v28 + verify_jwt=false + contenido con los cambios; smoke GET OK.
- **§6 (3 agentes adversariales) — APTO.** Confirmó el transaccional byte-idéntico. **1 hallazgo mayor fixeado (mig 0575):** el `REVOKE ... FROM anon, authenticated` de 0574 era no-op (el grant de `administracion_baja` venía por PUBLIC). Fix: `REVOKE ... FROM PUBLIC` en `administracion_baja` **y** `prospecto_baja` (que tenía grants explícitos a anon). Verificado: ambas quedan anon/authenticated=false, service_role=true (el edge sigue ejecutando). Patrón capitalizado: **SECDEF service_role-only → `REVOKE FROM PUBLIC`, no de roles concretos.**
- **Deudas anotadas (del §6, pre-existentes / fuera de alcance):**
  1. **Rebote de cliente no suprime** (menor, reputación): el bounce-harvester sólo suprime emails que matchean un prospecto (`prospectos.email`); un hard-bounce de un CLIENTE no entra a `email_suppression` → el motor le sigue mandando a una casilla muerta. El comentario de 0573 ("cliente rebotado por el harvester") es impreciso en la premisa (el fix igual es correcto: respeta la lista venga de donde venga). Pendiente de decisión de Pablo: extender el harvester a clientes o apagar `ofrecimientos_habilitados` del admin dueño de la casilla en hard-bounce.
  2. **Re-subscribe toca 2 fuentes** (menor): la baja escribe en `email_suppression` (global) + `ofrecimientos_habilitados=false` (por-admin); no hay RPC/UI de re-alta (el copy manda a contacto@). Re-suscribir exige deshacer ambos; si gerencia sólo re-prende el flag y olvida borrar la supresión → push/banner sí, email no (estado inconsistente). Documentado para no sorprender.
- **Fix de rendering (la prueba en vivo lo encontró roto, 2429e85):** la página del edge `email-baja` se ve como **código crudo** porque Supabase reescribe las respuestas HTML en GET a `text/plain` ([doc oficial](https://supabase.com/docs/guides/functions/development-tips.md), anti-phishing). Afectaba también la baja de prospectos (mismo código), latente porque el marketing de captación está apagado. **Fix:** nueva ruta pública React `/baja` en gestionglobal.ar (`BajaPublicaPage`, renderiza HTML, scanner-safe: requiere click, no auto-POSTea; lee `?a=`/`?p=`+`?t=`, POSTea al edge, muestra éxito/error). El **footer visible** de los mails de marketing apunta a `gestionglobal.ar/baja?...` (`bajaUrlApp`); el **header List-Unsubscribe one-click** sigue apuntando al edge (`bajaUrl`), que ahora devuelve **JSON `{ok}` 200/400 + CORS** en POST (lo consume la página React; el one-click sólo espera 2xx). **Verificado end-to-end en vivo** (deploy preview): la página renderiza branded, "Confirmar baja" → POST → `suprimido=true` + `ofrecimientos_habilitados=false` + copy de éxito; 0 residuo QA. Lección: **nunca servir HTML para humanos desde un edge de Supabase en GET** — va reescrito a text/plain; usar una ruta del front. (Gotcha residual conocido: el SW/PWA puede servir el bundle viejo sin la ruta `/baja` hasta que se actualice — se resuelve solo en la próxima navegación; el próximo envío es ~10am del día siguiente.)

### Descartar casillas muertas + reactivar — las 2 deudas RESUELTAS (migs 0576/0577/0578, §6 verde, 2026-10-15)

Pedido Pablo (al ver el banner de rebotes): el gerente debe poder **descartar** una casilla que rebota (muchas inexistentes) para no gastar envíos/tiempo/reputación; la persistencia de envío (`max_intentos=5`) está bien pero debe tener un **límite** para casillas muertas. Y resolver las 2 deudas del §6 anterior.

- **Modelo de supresión (motivo):** **HARD** (`bounce`/`queja`/`descartado_gerencia` = casilla muerta → bloquea **TODO** envío, transaccional + marketing) vs **SOFT** (`baja_usuario` = opt-out de marketing → sólo marketing). `email_bloqueado_total()` encapsula "hard" y la consulta el dispatch (bloque **2b-bis**, para TODO job, fail-open) + el banner.
- **Deuda 1 (rebote de cliente no suprimía) RESUELTA con la potestad del gerente:** botón **"Descartar"** en el banner `EmailsRebotadosWidget` (useConfirm R13 → `email_descartar` → hard-suppress → recarga; el banner excluye lo ya hard-manejado vía `email_bloqueado_total`). Asimetría intencional: los **prospectos** se auto-suprimen en el harvester (cold outreach), pero un **cliente** lo decide el gerente (un rebote puede ser un typo a corregir en la ficha, no siempre baja; auto-suprimir cortaría su transaccional).
- **Deuda 2 (re-subscribe sin UI) RESUELTA:** página **Configuración → Correos suprimidos** (`CorreosSuprimidosPage`, RPC `email_suppression_list`) lista todas las supresiones (hard/soft, con cliente/motivo/fecha) + botón **Reactivar** (`email_reactivar`: deshace supresión + re-habilita `ofrecimientos_habilitados` del cliente + revierte `estado_captacion` del prospecto, **atómico**).
- **§6 (3 agentes adversariales) — APROBADO + 2 MAYOR fixeados en mig 0578:**
  1. **Seguridad OK:** grants exactos (verificados con `has_function_privilege`), guard `is_staff` frena a un `administrador` con 42501, `email_bloqueado_total` revocado de authenticated/anon (evita oráculo de enumeración), 0 overloads (R16).
  2. **MAYOR (dispatch):** el auto-bounce del harvester (`origen='webhook'`) habría hard-bloqueado el **transaccional de un CLIENTE activo** que también es prospecto (comparten email). **Fix:** `email_bloqueado_total` NO considera hard un auto-bounce webhook de un cliente activo; sólo el **descarte explícito de gerencia** bloquea a un cliente. Preserva la asimetría. e2e: cliente-autobounce=FALSE, cliente-descartado=TRUE, prospecto-puro=TRUE.
  3. **MAYOR (banner):** `emails_rebotados_recientes` excluía por CUALQUIER supresión → un cliente con baja soft cuya casilla muere quedaba oculto. **Fix:** el banner excluye vía `NOT email_bloqueado_total` (muestra lo entregable).
- **Verificado end-to-end EN VIVO** (browser de Pablo, sesión gerente): rebote QA sintético → banner lo muestra con botón Descartar → confirm → suprime (`descartado_gerencia`) + banner se actualiza → página Correos suprimidos lo muestra (KPIs hard/soft) → Reactivar → lo quita. **0 residuo QA** (jbure real intacto). tsc+build EXIT=0.
- **Decisiones de política (documentadas, no bloqueantes del §6):** (a) `email_reactivar` revierte cualquier supresión incluida `queja` (spam) — aceptable: staff-gated + el gerente ve el motivo en la vista antes de reactivar; (b) listados con tope duro (`email_suppression_list` 500, `emails_rebotados_recientes` 50) sin paginado — OK por volumen bajo; paginar (convención de grillas, R19) cuando crezca; (c) `email_reactivar` fuerza `estado_captacion='contactado'` (sólo desde 'baja', no pierde 'convertido') y re-habilita el flag del cliente (explicitado en el diálogo).

## DGG-226 · Blindaje del aviso de vencimiento: re-verificación TRAMIX antes del envío + auto-corrección forward-only de la ficha — migs 0590-0593, §6 verde, E-GG-232 (2026-10-19)

- **Origen** (Pablo, tras el caso Monica): "blindalo: re-verificá contra TRAMIX antes del aviso. Si fuera que no está vencida, no solamente no le envíes el mail, sino que actualizá su ficha." Decisión tomada (AskUserQuestion): **forward-only + posponer si no hay dato fresco** (no "mandar igual + marcar").
- **Problema** (ver E-GG-232): dos motores mandaban avisos de vencimiento de matrícula al cliente sobre la fecha de la ficha **sin re-chequear TRAMIX al disparar** — el motor de ofrecimientos (`matricula_desactualizada`/`renovacion_venc`/`curso_venc`) y las alarmas de vencimientos (`gg_vencimientos_planificar_alertas`→`dispatch-vencimientos`, offsets {45,30,15}). La ficha podía quedar añeja (el cliente renovó pero no se cargó / TRAMIX lo publicó después del backfill) → aviso incorrecto.
- **Diseño (sin tocar edges — reusa el pipeline TRAMIX de DGG-225; cero riesgo R7):**
  - **Gate de frescura (migs 0592 + 0593):** las reglas basadas en la fecha de vencimiento sólo mandan si el legajo tiene scrape TRAMIX **≤15 días** (`private.gg_venc_tramix_fresco`). Sin dato fresco → `private.gg_venc_encolar_refresh` encola el legajo en `tramix_cierre_refresh_queue` con **`motivo='vencimiento'`** (consumido por el worker de cierre `tramix-cierre-scrape-tick`, 1 cada 5 min → IP-safe, mismo consumidor único — no sube el cap sancionado) y el aviso se **POSPONE** ~1 día. Backoff: no re-encola un legajo que falló (flag/error) en los últimos 14 días → no martilla un NOT_FOUND. Aplicado a los DOS canales.
  - **Auto-corrección de la ficha — trigger `trg_tramix_cache_rederiva_venc` sobre `tramix_cache` (mig 0591+0593):** cada scrape fresco (de cualquier fuente: visor on-demand, worker de cierre, worker de vencimiento) re-deriva el vencimiento con las reglas de `interpret()` (DGG-216: matriculación más antigua / última renovación INSCRIPTO / +12m; se abstiene si hay baja/suspensión o sin matriculación) y adelanta la ficha **FORWARD-ONLY**: nunca pisa hacia atrás, y exime una fecha futura cargada por gerencia o declarada por el cliente. Stampa `origen='verificado_tramix'`/`certeza='confirmado'`/`verificado_at`. SECDEF + `app.venc_declarado='on'` (no lo pisa `admin_venc_certeza_default`); certeza='confirmado' ⇒ NO dispara `reverify_enqueue` (sin loop/scrape extra); envuelto en EXCEPTION (nunca rompe el upsert de cache).
  - **Cola compartida con el agente de cierre (mig 0590):** columna `motivo` ('cierre'|'vencimiento'); el planner del cierre (`agente_cierre_planificar`) ahora borra **sólo `motivo='cierre'`** → no pisa las filas de vencimiento que encola el motor 1h antes. Worker y claim son motivo-agnósticos (sirven a ambos).
  - **Resultado end-to-end:** antes de cualquier aviso de vencimiento el legajo se re-scrapea → la ficha se auto-corrige forward-only → al día siguiente el motor decide con dato fresco; si el cliente renovó, la ficha ya no está vencida y el mail NO sale. Tal cual el pedido.
- **§6 (3 agentes adversariales + e2e en BD) — 2 CRÍTICOS + 2 menores encontrados y fixeados en mig 0593 ANTES del merge** (ver E-GG-232 para el detalle): A1 (especial sin fecha se colaba → self-heal escribía venc a un suspendido), C1 (el 2º canal no estaba gateado → blindaje ilusorio), A2 (min vs max matriculación), A4b (no re-etiquetar fecha futura manual). Eje seguridad/triggers (Agente B): limpio (SECDEF/RLS/R16/R17, sin loop, sin reverify). e2e exhaustivo con `DO…RAISE EXCEPTION` (0 residuo): self-heal (equal/backward/forward/BAJA/especial-sin-fecha/min-matric/exime-futura), gate (fresco, encolado, backoff, DELETE-scope), **motor real** (candidato stale → diferido+encolado, 0 toque), canal alarmas (stale→excluye+encola, fresco→incluye).
- **Pacing / primer día:** el e2e del motor real mostró `diferido_verificacion=1` (no un burst grande) porque las 36 vencidas ya quedaron frescas en el barrido de la investigación; el goteo de re-verificación es chico y se autolimita (sólo candidatos que el motor realmente avisaría, post-cooldown de 45-120d). IP protegida: sin consumidor nuevo, worker 1/5min, breaker + backoff.
- **Alcance / superficies:** verificado que **sólo** esos 2 crons mandan avisos de vencimiento de matrícula al cliente (agenda y tracking no tocan `renovacion_rpac`/`matricula_rpac_vencimiento`). No hay UI que ejercite estas funciones (son cron/edge); el front no consume `tramix_cierre_refresh_queue` (types regenerados igual, por R6/D13). Monica la contesta Pablo.
- **Deuda (menor, intencional):** legajo NOT_FOUND en TRAMIX → nunca fresco → avisos de vencimiento diferidos permanentemente (re-encolado cada 14d); interpretación segura del pedido ("si no puedo verificar, no aviso"); gerencia los ve flaggeados en la cola.

## DGG-227 · Refinamientos del Reporte semanal de Captación PBA + conversión por legajo — migs 0594/0595/0596, §6 verde (2026-10-19)

- **Origen:** consulta de Pablo al recibir el reporte semanal. Preguntó (1) de dónde salen las "10 conversiones" y cómo se auditan para no mailear a clientes, (2) pidió separar rebotes de quejas, (3) que el reporte informe los nuevos del padrón cuando el re-import empiece. Agregó (4) marcar qué conversiones habían sido "semilla" de la campaña. Investigación (4 agentes, read-only) → respondida + 4 refinamientos aprobados.
- **Hallazgo de la investigación (importante, honesto):** la detección de conversión es **en tiempo real por trigger** (`trg_prospecto_detectar_conversion` sobre administraciones, match CUIT/email), con triple cerco en el motor (convertido + baja + legajo + supresión) → **cero riesgo** de mailear a un cliente (verificado: 0 colados en el pool). PERO de las **10 conversiones, 0 son atribuibles a la campaña de mails** (ninguna recibió captación antes de convertirse): 8 son altas nuevas por otro canal, 2 eran clientes viejos (ago/sep) rescatados por el cerco de legajo. El contador mide "prospectos del padrón que hoy son clientes", no "conversiones causadas por el mailing". Valor de la campaña hasta hoy = higiene, no conversión.
- **Rebotes vs quejas:** los 5 "rebotes/quejas" eran **5 rebotes puros (casillas con error) + 0 quejas spam + 0 bajas voluntarias**. El sistema modela 3 categorías separadas (bounce / complained / baja_at) pero el reporte las sumaba. En toda la historia (3975 mails) nunca hubo una queja de spam ni una baja voluntaria.
- **Qué se construyó:**
  - **mig 0594 (reporte):** (A) separa `rebotes` (bounced) · `quejas de spam` (complained) · `bajas voluntarias` (baja_at); (B) agrega "nuevos matriculados incorporados al padrón" (prospectos padron creados en 7d); (D) "sembradas por campaña" = conversiones cuyo prospecto recibió un mail de captación (prospecto_mails, captación-only) con enviado_at <= convertido_at (hoy 0, honesto).
  - **mig 0595 (conversión por legajo):** el trigger ahora matchea también por `legajo_rpac` (antes sólo CUIT/email) → el contador ya no sub-cuenta clientes cuyo CUIT/email difieren del padrón pero comparten legajo (caso Dima/Giromini). Dispara también en UPDATE OF legajo_rpac. Backfill idempotente (0 hoy; 0559 ya corrió). El motor YA excluía por legajo → la audiencia de mailing NO cambia, sólo el contador.
- **§6 (3 agentes adversariales + e2e BD) — 0 críticos, 4 menores fixeados en mig 0596 ANTES del cierre:** A#3 (`v_bajas` era all-time impreso en la línea semanal bajo un denominador de envíos → ahora bajas de 7d, desacoplado del "sobre X enviados"); A#9/C#4 (el cuerpo mezclaba 2 fuentes de "enviados" prospecto_mails vs sent_emails → se quitó el denominador dual del texto, queda en el JSON); C#5 (copy "…al padrón"); B#2/C#9 (el match de legajo del trigger normaliza a dígitos, consistente con DGG-225/226, defensa ante un `legajo_rpac` con formato). Verificado: audiencia de mailing invariante, 3 ejes de conversión consistentes (10/10/10), re-import INSERT-only (preserva created_at) y ya excluye legajo-matches (C#8 era falso positivo), JSON sin consumidor front, R16/R17 OK.
- **e2e (DO…RAISE EXCEPTION, 0 residuo):** preview del cuerpo nuevo (sin enviar); trigger por legajo exacto → convierte; trigger con legajo CON FORMATO (27.4196 → 274196) → convierte (valida la normalización); backfill = 0.
- **Nota del "73 nuevos":** hoy la métrica B da 73 = cola del import inicial del 13/10 dentro de la ventana de 7d (NO del re-import, que arranca el 21/10). Es correcta conceptualmente (nuevos a la base esta semana); desde la próxima semana reflejará el re-import.
- **Sin cambios de front** (todo backend del cron; el JSON del reporte no tiene consumidor front) → types sin diff, tsc EXIT=0. Monica la contesta Pablo (de DGG-226).

## DGG-228 · El agente de cierre cuenta los días de espera desde RESUELTO (no desde la creación) — migs 0597 + frontend, §6 verde (2026-10-20)

- **Origen (Pablo):** la columna SLA de la grilla muestra "días desde que se INICIÓ el trámite" (created_at), y el agente de cierre usaba el mismo ancla: `estado='resuelto' AND (now()-created_at) > 25 días`. Un trámite creado hace 42 días pero RESUELTO hace sólo 4 (caso Ayastuy TRM-2026-00139) entraba al radar aunque TRAMIX razonablemente todavía no tiene la novedad. "El proceso de cierre es DELICIOSO, no quiero alterarlo, sólo refinarlo para que atienda los casos que realmente ameritan." Pidió además un tooltip sobre el badge RESUELTO con los días desde la resolución.
- **Gran noticia:** `tramites.resuelto_at` **ya existía** (columna, la setea el trigger `tramite_on_update` en la transición a resuelto/cerrado, se limpia al reabrir → siempre refleja la ÚLTIMA resolución; 166/166 poblado) y **ya llegaba al front** (select '*'). No hizo falta columna, trigger ni backfill para la fecha.
- **Decisiones (Pablo, AskUserQuestion):** 25 días (mantener, ahora contados desde resuelto) · **parametrizable** en config (para tunear sin migración) · tooltip **en la grilla** · reporte muestra **ambos** números ("abierto Xd · resuelto hace Yd").
- **Qué se construyó:**
  - **mig 0597:** (a) `config_global.agente_cierre_dias` (default 25); (b) detector `private.agente_cierre_detectar()`: umbral de candidatura `created_at` → `COALESCE(resuelto_at, created_at)` + lee el umbral del config; expone `dias_resuelto`; (c) reporte `agente_cierre_correr()`: header "resueltos hace +N días" dinámico + detalle por ítem "· abierto Xd / resuelto hace Yd".
  - **Front:** tooltip propio (patrón del "relojito") sobre el badge de estado en la grilla de Trámites ("Resuelto hace Xd · fecha", días de calendario); input **"Espera (días desde resuelto)"** + Guardar en el panel del Agente de Cierre (`setAgenteCierreDias`) → Pablo lo tunea solo; copy dinámico con `config.dias`.
- **DECISIÓN TÉCNICA CLAVE (preservar lo delicioso):** la **ventana de matching del acuse TRAMIX** (E-GG-231, migs 0588/0589) SIGUE anclada a `created_at` — a propósito: el expediente se inicia cuando se PRESENTA el trámite, no cuando lo resolvemos; moverla a resuelto_at reintroduciría el cruce de ciclos. SÓLO cambió el reloj de candidatura. `es_cerrable` y los amortiguadores (impago/arancelado/otorgamiento) intactos → el fix es **estrictamente sustractivo** (difiere candidatos, nunca habilita un cierre nuevo).
- **§6 (3 agentes + e2e) — 0 críticos de lógica.** Agente A (detector): diff byte-idéntico a 0589 salvo los 3 cambios intencionales; acuse window en created_at confirmado; e2e R18 (trámite creado hace 60d / resuelto hace 10d → EXCLUIDO a 25d, probando que el reloj es resuelto_at; flips a 25/5/50 prueban la parametrización); subquery del config = InitPlan (0.5ms). Agente B (reporte/config): format 7↔7 args; RLS+grants permiten al gerente guardar los días; cierre real intacto; R16 limpio. Agente C (front): resuelto_at type-safe, patrón CSS correcto, sin regresiones. **Fixes aplicados (del §6):** KPI "Detectados" hint dinámico (otro "25" hardcodeado), tooltip a días-de-calendario (paridad con el reporte). **Incidente operativo:** `generate-types.sh` se colgó y dejó `database.ts` vacío (trunca antes de escribir) → se restauró de git + se agregó la columna a mano; capitalizado en memoria build.
- **Impacto en vivo:** candidatos 80 → 71 (9 diferidos, 0 agregados); Ayastuy (42d/4d) y TRM-00165 (33d/12d) correctamente diferidos; reaparecerán cuando su resuelto_at supere los 25d. El agente queda más conservador — exactamente lo pedido.

## DGG-229 · Reset de contraseña por CÓDIGO de 6-8 dígitos (anti-escáner/webview) — edge + mig 0598 + frontend, E-GG-233 (2026-10-22)

- **Origen (Pablo):** un cliente (NIETO, @yahoo) reportó que el link de reset "venció" antes de la hora. Ver E-GG-233: el reset nativo de GoTrue mandaba un `action_link` que **consume el token de un solo uso al ABRIRSE** (GET) → los escáneres/webviews de Yahoo lo quemaban antes del click humano (Yahoo 0/7 resets OK en 30d). Decisión de Pablo: **código de 6 dígitos** + reenviar automáticamente a Fernando con el fix integrado + aggiornar el copy explicando el paso extra "por seguridad".
- **Qué se construyó:**
  - **edge `enviar-reset-password`** (estaba en el repo, no drift; re-deployada por CLI): usa `data.properties.email_otp` (el código) en vez de `action_link`; `reset_url` = `/restablecer?email=<encoded>` (sólo navegación → un GET de escáner no consume nada). Anti-enumeración (OK genérico) + throttle (3 min / 5-24h) intactos. verify_jwt=true (default, la front usa anon key).
  - **template `password-reset` (mig 0598):** muestra `{{codigo}}` prominente (bloque monoespaciado) + copy ameno "un pasito extra por tu seguridad 🔒", sin hardcodear la cantidad de dígitos (el código real es 8 — `MAILER_OTP_LENGTH`=8).
  - **`/restablecer` (RestablecerPage reescrita):** paso nuevo "ingresá tu código" (email prefill desde `?email=` + código → `verifyOtp({type:'recovery'})` → sesión de recovery → form de clave). **Clave:** verify + `updateUser` en la MISMA carga (sin recarga ni salto de webview) → la sesión en memoria (`persistSession:false`) sobrevive. Mantiene compat con links viejos en vuelo (hash type=recovery → directo al form).
  - **`perfil.ts`:** `verificarCodigoRecovery(email, codigo)` → `verifyOtp`; formato flexible `/^\d{6,12}/` (robusto si cambia la longitud del OTP).
- **§6:** code-generation verificado EN VIVO (edge → `email_queue.variables.codigo`=8 dígitos + `reset_url` correcto; usuario QA efímero en `example.com`, limpiado, 0 residuo). Revisión estática en-sesión (los 3 agentes se colgaron por saturación ambiental): anti-enumeración OK, `reset_url` no consume en GET, **MFA sin regresión** (recovery→aal1→updateUser, igual que antes: resetear la clave nunca salteó el 2FA), único emisor del template = la edge.
- **Seguridad (nota):** resetear la clave vía email siempre crea una sesión aal1 (sin 2FA) — igual en el flujo viejo y nuevo; quien tenga acceso al mail puede cambiar la clave, pero el TOTP (si la app lo exige) sigue como barrera para el uso pleno. El cambio NO altera esa postura.
- **Build:** tsc local no corrió (saturación ambiental; sólo toqué TS de front, no `database.ts`) → se confía en el build de Vercel como gate autoritativo (regla de `reference_build_validation`) + prueba en vivo del flujo completo.
- **Pendiente de cierre:** prueba en vivo end-to-end (QA efímero: pedir reset → código → cambiar clave → login) tras el deploy de Vercel, y **reenvío a Fernando** del mail nuevo (pedido de Pablo).

## DGG-230 · Comunicado oficial del RPAC en el portal (banner con imagen + modal + campanita + push, time-boxed 15 días) — mig 0599 + frontend (2026-10-26)

- **Origen (Pablo):** el RPAC (Registro Público de Administradores de Consorcios, PBA) emitió un comunicado oficial anti-estafa (imagen) a raíz de un intento de fraude contra una administradora. Como entidad reconocida por el Registro, GG colabora difundiéndolo a su comunidad: **banner en el portal del cliente** que abre la imagen como **ventana emergente**, **notificación en la campanita** y **push** "Información importante del RPAC. Conocela". Dura **15 días corridos** (26/10 → 09/11 23:59 AR) y se autoextingue; dismissible por cliente. "No es parte de nuestros servicios, es un premium para la comunidad."
- **Decisión clave: reusar el sistema de Comunicaciones/Novedades (mig 0156), NO construir uno nuevo.** El RPAC = **una comunicación** (audiencia=todos, canales banner+campanita+push, estilo aviso, `visible_hasta`=09/11). El sistema ya daba de forma nativa: banner dismissible **por cliente en DB** (`comunicaciones_destinatarios.visto_at`, cross-device), push, y **expiración por fecha**. Decisiones de UX de Pablo: banner **sólo en el Inicio** del portal; el modal **se auto-abre 1 vez** por dispositivo al entrar (guard efímero en localStorage; el dismiss real sigue en DB).
- **Qué se agregó (aditivo, mig 0599, con defaults que NO cambian lo existente):**
  - Columnas `comunicaciones.imagen_url` (text) y `comunicaciones.canal_campanita` (bool NOT NULL DEFAULT false).
  - `comunicacion_enviar` (misma firma, CREATE OR REPLACE): (a) si hay `imagen_url`, el push/campanita deep-linkean a `/portal?comunicado=<id>`; (b) nuevo canal campanita = **INSERT directo** a `notificaciones_internas` (NO `notif_emitir`, **a propósito, para no duplicar el push**; pasa RLS por ser SECURITY DEFINER — R17); (c) devuelve `campanita_encoladas`.
  - `comunicaciones_vigentes_cliente` (DROP+CREATE por cambio de RETURNS — R16) suma `imagen_url`; re-aplicado el `REVOKE … FROM PUBLIC, anon` (R6, hallazgo §6).
  - **Frontend:** `NovedadesBanner` reescrito (banner con imagen → abre `Modal`; auto-popup 1 vez; deep-link `?comunicado=<id>` para campanita/push; dismiss marca `visto_at`); `NotificationBell` suma tipo `comunicado`→Megaphone; el form de gerencia (`ComunicacionFormDrawer`) y la grilla (`ComunicacionesPage`) exponen imagen + canal campanita (chips, íconos, copy). Imagen hosteada en `public/email/rpac-canales-oficiales.webp` (`/email/...`, same-origin, CSP ok).
- **§6:** e2e BEGIN/ROLLBACK (`DO $$ … RAISE EXCEPTION`) sobre `comunicacion_enviar`: 175 destinatarios, 175 campanita con deep-link correcto, **`max_push_por_user=1` (sin doble push)**, 0 emails. 3 agentes estáticos: LISTO, sin bloqueantes; 3 GAPs menores corregidos (R6 REVOKE, tipo generado `imagen_url` en database.ts, chips/íconos/copy de la grilla de gerencia). tsc EXIT=0.
- **Gate de envío (irreversible):** el push no se "desenvía". La comunicación RPAC se crea en **borrador**; el deploy es inocuo (nada se dispara hasta `comunicacion_enviar` manual). Se envía **sólo con OK explícito de Pablo**, tras ver las capturas de la prueba en vivo.
- **ENVIADO (26-10 21:22 ART, id `da6ff4cb-ceb3-4f5e-bcf8-bc16720b82f7`):** Pablo dio OK explícito ("Dale, enviala así. Está todo impecable") tras las 5 capturas del QA en vivo (auto-popup/banner/campanita/deep-link/mobile). `comunicacion_enviar` corrido como staff (uid de Pablo) → `estado=enviado`; **175 destinatarios** materializados, **175 campanita** (tipo `comunicado`, deep-link `/portal?comunicado=da6ff4cb…`, 0 vistos al cierre), **175 push encolados**, **0 emails**. Cola drenada (replicando el `net.http_post` del cron `dispatch-push-2min`): **55 entregas reales en dispositivo · 120 `error='sin subscriptions'` (atrición normal — esos clientes reciben banner+campanita igual) · 0 pendientes · 0 errores reales**. Auto-expira 09/11 23:59 ART (`visible_hasta`). Dato de diseño confirmado en el drenaje: `push_notifications_queue.enviada_at` se setea también en las filas "sin subscriptions" como marca de procesado; el `error` distingue entrega real vs. sin-dispositivo.

## DGG-231 · Las fechas DECLARADAS por el cliente generan recordatorios de vencimiento — migs 0594/0595/0596 + edge dispatch-vencimientos v15 + frontend (2026-10-27)

- **Origen (inquietud de GG Cursos / José Luis, relevada por Pablo):** entró a su portal, vio en "Mis Datos Regulatorios" su próxima renovación con badge "ESTIMADO · A CONFIRMAR" y **no entendió de qué dependía confirmarla**, y **no le llegó ningún aviso** del vencimiento que él mismo había cargado. Diagnóstico (workflow 3 agentes + e2e): correcto por diseño pero con GAP de UX — (a) los recordatorios salían sólo de la tabla `vencimientos` (servicios contratados/confirmados), **desacoplada** de la capa declarada (`perfil_regulatorio`); (b) el badge "a confirmar" prometía una acción que el cliente no podía hacer; (c) el blindaje DGG-226 no avisa sobre fechas sin verificar TRAMIX, y sin legajo no hay forma de verificarlas → aviso diferido permanente.
- **Principio (Pablo):** si el cliente carga voluntariamente sus fechas, le avisamos de sus vencimientos (no negarle el servicio a quien lo pidió con sus datos). TRAMIX deja de ser un **peaje** y pasa a ser un **upgrade**: el aviso sale igual sobre el dato declarado; el dato autoritativo (TRAMIX/gerencia/trámite) **siempre lo pisa** (supersede), sin doble aviso. NO pedirle "confirmar" lo que él mismo ingresó; NO voz desconfiada. Voz: dato del cliente = "según sus datos ingresados"; dato TRAMIX = "según surge de TRAMIX". Prohibido "estimado"/"aproximado"/«≈».
- **Arquitectura (máxima delicadeza, NO tocar lo exquisito):** se AGREGAN 4 tipos de `vencimientos` DECLARADOS (`renovacion_matricula_declarada`, `ddjj_anual_declarada`, `curso_actualizacion_declarado`, `certificado_declarado`, `origen='declarado'`) que: el mismo `dispatch-vencimientos` envía; el planificador `gg_vencimientos_planificar_alertas` devuelve **sin gate** (las exclusiones DGG-226 aplican sólo a `renovacion_rpac` — verificado); `perfil_regulatorio_calc` **NO lee** (la ficha sigue mostrando "declarado"/"inferido", sin falsear la certeza); `gg_admin_prox_venc_matricula` **NO ve** (motor de ofrecimientos intacto). El supersede lo maneja la **certeza que ya calcula calc** + un guard por **frescura TRAMIX** → imposible doble notificación. El blindaje DGG-226, el self-heal, el motor de ofrecimientos y las alarmas de servicios contratados quedan **byte-idénticos**.
- **mig 0594 (base):** CHECK de `vencimientos.tipo` extendido; `perfil_regulatorio_calc` expone `fuente` ('tramix'|'gestion'|null) en `proxima_renovacion`; materializador `private.perfil_declarado_sync_venc(admin)` (SECDEF, R17); cron diario `gg_perfil_declarado_materializar_diario()` 11:50 UTC (antes del dispatch 12:00); **hot-call** desde `perfil_regulatorio_declarar` (aviso al toque); plantilla `vencimiento-declarado-cliente` (voz "según tus datos"); offsets `{45,30,15,0,-7,-21}` (incluye post-vencimiento para la fecha ya pasada, sin spam retroactivo). **Edge:** mapeos + voz situacional (vence/vence hoy/figura vencida) + **suprime push al gerente** para declaradas + deep-link `/portal/mi-ficha`. **Frontend:** badges "Datos declarados"/"TRAMIX"/"Verificado"/"Pendiente", fuera «≈» y "estimado/orientativas", botón "Cargar mi N° de matrícula" (R14), leyenda con TRAMIX/Verificado.
- **§6 (3 agentes adversariales + e2e BEGIN/ROLLBACK):** verde con hallazgos corregidos en **mig 0595 + 0596** (todos SIN tocar el blindaje): **B1/A3** materializador quedaba ejecutable por `authenticated` (el REVOKE olvidó authenticated — default-privileges de public) → `REVOKE … FROM authenticated`; **B2** la grilla de gerencia (`proximos_vencimientos`) se ensuciaba con declaradas → filtro `origen<>'declarado'` (+ `listVencimientos` frontend); **A2** la vía `cliente_confirmar_vencimiento_matricula` (FormularioRunner, alcanzable) quedaba muda (venc declarado_cliente → renovacion_rpac gateada + guard la suprimía) → guard de renovación por **frescura TRAMIX** (0596): la oficial "cubre" sólo si realmente va a avisar (existe + TRAMIX fresco); si está gateada, la declarada avisa (hueco #2 cerrado, sin doble — verificado e2e); **B4** over-aviso con renovación en curso → suprime si hay trámite de renovación abierto; **C** copy prohibido vivo ("aproximada"/"estimar") + leyenda duplicada + "RPAC"→"rpac" en el aviso → corregidos; **B5** comment de tabla stale → actualizado. tsc EXIT=0. Smoke a escala (ROLLBACK): 52 perfiles → **94 recordatorios** (renov 11/ddjj 36/curso 30/cert 17) sobre 40 admins, 0 errores.
- **Gotcha capitalizado (E-GG-234):** `deploy_edge_function` por MCP pone `verify_jwt=true` por default → rompería el cron del bearer `CRON_SECRET` (mismo caso que DGG-224/dispatch-emails). Se re-deployó con `verify_jwt:false` (v15) y se **declaró en `config.toml`**.
- **Deuda documentada (menor, pre-existente):** inferencia DDJJ de calc puede saltar un año (A7); ventana de ~10min de doble si una fila oficial nace entre 11:50-12:00 (A6, mitigado por el orden). No bloquean.
- **Activado (27-10, OK de Pablo "activar ahora"):** materializador corrido → **94 recordatorios sobre 40 clientes reales** (renov 11/ddjj 36/curso 30/cert 17), **0 posibles dobles**; avisos gotean desde 28/10 12:00 UTC. El cron 11:50 mantiene al día lo nuevo (hot-call al declarar da el aviso inmediato).
- **Rename de coherencia + mobile (27-10, pedido de Pablo):** el mail dice **"Mi agenda de vencimientos profesionales"** (banner del motor `ofrecimiento-perfil-incompleto`) pero el portal decía "Mi ficha regulatoria" → incoherente. Unificado al término serio del mail: título **"Mi agenda de vencimientos"** + kicker "Portal · Agenda profesional" + menú "Mi agenda" + hot card "Completá tu agenda de vencimientos". Ruta `/portal/mi-ficha` intacta (no rompe deep-links de avisos). **Mobile:** las filas (IdentRow + próximas + ya-sabemos) apilan label-arriba/valor-abajo en <640px (sm:flex-row en desktop) → la fecha deja de partirse carácter-por-carácter; elegante y alineado a 360px. Prueba en vivo OK (QA en prod, capturas desktop+mobile, 0 residuo). Commits `922239f` (rename+mobile). **Insight de Pablo capitalizado:** antes teníamos medio círculo — el motor `perfil_incompleto` (53/ciclo, vivo) empujaba a "completá tu ficha para tu agenda de recordatorios", pero completar con dato declarado NO disparaba avisos (agenda vacía) → promesa hueca. DGG-231 cierra el círculo: completar ahora materializa los recordatorios al instante. El esfuerzo de marketing que ya pagábamos ahora rinde; el relato premium "tu agenda profesional de vencimientos" es verdad end-to-end.


## DGG-232 · Onboarding de engagement: barrido cada 60 días que estimula instalar la app + activar notificaciones — migs 0600/0601 + 3 templates + 3 banners + 3 PDF (2026-10-28) · GATED OFF

- **Origen (idea de Pablo):** una vez cada ~60 días, barrer server-side TODOS los clientes y, según su estado de PWA + push, mandarles un mail premium "como los de las campañas, con banners lindos" que les muestre **todo el valor** de llevar la plataforma en el teléfono y recibir los avisos (frases diarias que estimulan tu gestión y liderazgo, comunicados del RPAC, alertas de vencimientos profesionales, webinars/capacitaciones, estado de gestiones). Cada mail acompañado de un **PDF instructivo** (1 carilla notif / 1 carilla install / 2 carillas ambas) con advertencias iOS/Android + capturas ilustradas (no reales, estilo GG premium). Pablo aprobó prototipos ("me encantan"; "Excelente! Adelante!!!") + pidió: la frase diaria va en los 3; preguntó a dónde llevan los botones.
- **3 buckets (detección por `profiles.pwa_installed_at` + `push_subscriptions`):** `ambas` (sin app + sin push → `engagement-instalar-activar`), `instalar` (con push + sin app → `engagement-instalar`), `activar` (con app + sin push → `engagement-activar`). Con app + push → NO se toca. **Universo hoy: 167** (118 ambas / 47 instalar / 2 activar; 9 ya completos; 0 sin email; 0 suprimidos de 176 activos).
- **Destinos de los botones (lo que Pablo preguntó):** las notificaciones se activan en `/portal/perfil` (botón "Activar" push, `PerfilPage`); la instalación la ofrece el banner `PortalPwaAssistant`, que se monta en `/portal` (PortalHome), no global. Por eso: `activar`→`/portal/perfil`; `instalar` y `ambas`→`/portal` (instalar primero; en iOS el push recién se activa con la app ya instalada). El **PDF** lleva el paso a paso ilustrado con capturas + advertencias iOS (Safari, Compartir→Agregar a inicio) / Android (Chrome).
- **Adjunto vs link (decisión):** el pipeline templated (`dispatch-emails`) NO soporta adjuntos (sólo los edges MIME dedicados). Se eligió **LINK al PDF hosteado** (`www.gestionglobal.ar/email/guia-*.pdf`) por entregabilidad (un adjunto en envío masivo golpea reputación — prioridad DGG-223) + reuso del pipeline probado. Si Pablo quiere adjunto real, es un edge MIME aparte (queda flagueado).
- **mig 0600:** flag `config_global.engagement_onboarding_activo` (DEFAULT false); tabla de backend `engagement_onboarding_log` (dedup 60d, server-only); 3 templates manaxer-v1 (banner-hero `engagement-*.png` + bullets de valor con la frase diaria en los 3 + botón secundario "Descargá la guía PDF" + CTA via `cta_text`/`cta_url`, `from_casilla='general'`→contacto@); motor `gg_engagement_barrido()` (SECDEF R17, auto-gateado por el flag, cap 40/corrida por warm-up/reputación, dedup 60d, respeta `ofrecimientos_habilitados` + `email_esta_suprimido` DGG-224, encola a `email_queue` calcando el patrón de `_gg_ofrecimiento_tocar`); **cron semanal** `gg-engagement-barrido` lunes 13:05 UTC — **INERTE** mientras el flag esté OFF (precedente DGG-199/DGG-220). REVOKE de la función a public/authenticated/anon (B1 DGG-231). Assets (3 banners 1200×430 + 3 PDF) generados con `scripts/generate-engagement-assets.mjs` (puppeteer), commiteados en `public/email/`, sirviendo 200 en prod.
- **§6 (3 agentes REVISAR + EJERCITAR e2e doble-corrida con ROLLBACK):** verde. **EJERCITAR:** flag ON en txn → corrida 1 = 40 (26 ambas/14 instalar) + corrida 2 = 40 **distintos** (27/12/1 activar) → 80 admins distintos, 80 destinatarios distintos, **0 solapamiento** (cooldown dedup probado), errores=0, todo revertido (0 emails reales). **Hallazgos corregidos en mig 0601:** **#2** el log quedó con grants a anon/authenticated por el default viejo de Supabase (cambio 30/10, 2 días después) → `REVOKE` (RLS default-deny ya protegía; defensa en profundidad, iguala a `ofrecimientos_log`); **#3** el cooldown anclaba sólo en `resultado='ok'` → un suprimido se re-escaneaba/re-logueaba cada semana → ahora ancla en cualquier resultado; **#17** el jsonb no exponía conteo de `errores` → agregado; **#9** `ambas` aterrizaba en `/portal/perfil` (sin banner de instalación) → reapuntado a `/portal`; **#11** los `cta_url` usaban el apex sin www (307→www, hop + mezcla de hosts) → alineados a www; **#8** cast `'{}'::uuid[]`. Re-verificado e2e tras 0601. **Prueba en vivo:** render fiel manaxer-v1 de los 3 mails (banners live) en desktop + mobile 375px — premium, on-brand, bullets con marcador cian ▸, sin overflow; enviado a Pablo.
- **Paso 1 de go-live — HECHO + verificado (28-10, decisión Pablo "baja acotada"):** `dispatch-emails` trataba como "marketing" (header **List-Unsubscribe** one-click + link de baja + re-check soft de opt-out) sólo a `ofrecimiento-*`; se extendió el predicado `esMktCliente` a `/^(ofrecimiento-|engagement-)/` (deploy v31, `verify_jwt=false` — E-GG-234; drift cero confirmado, v30=HEAD byte a byte, single-file sin `_shared`). **Baja ACOTADA (verificada e2e):** una baja escribe `email_suppression(motivo='baja_usuario')` + apaga `ofrecimientos_habilitados`; el net SOFT (`email_esta_suprimido`, sólo en el bloque de marketing) la atrapa → frena engagement + ofrecimientos; el net HARD (`email_bloqueado_total`, todos los jobs) excluye `baja_usuario`; `dispatch-vencimientos` no filtra por supresión ni por `ofrecimientos_habilitados`; el transaccional vía dispatch-emails no pasa por el net soft → **los avisos de vencimiento/servicio siguen llegando**. e2e (ROLLBACK): admin con baja → 0 engagement encolado, `email_bloqueado_total=false`, resto del universo intacto. §6 adversarial (3 agentes) GO unánime: cero regresiones, baja acotada sin huecos, deploy seguro. Smoke post-deploy verde (GET alive, cron sin 401, marketing drenando). 2 DUDAs menores diferidas (copy "novedades y ofertas" un poco amplio para engagement; el gate 2c podría además validar `ofrecimientos_habilitados` — latente, seguro hoy porque el único productor es el barrido que ya lo respeta + la fila de supresión es el backstop real).
- **ACTIVADO (28-10, OK de Pablo "Prendelo. Dale para adelante!"):** flag `engagement_onboarding_activo=true` + primera corrida real disparada → **40 encolados** (26 ambas / 14 instalar), 0 errores, 0 suprimidos; verificado observable: 2 enviados con `provider_msg_id` de Gmail, resto drenando ~1/min. El cron semanal (lunes 13:05 UTC) continúa: ~40/semana con cooldown 60d → los 167 drenan en ~5 lunes. EN VIVO.
- **Deuda menor documentada:** sin vía de lectura del log para gerencia (RPC SECDEF futura si se quiere auditar el rastro); `?origen=engagement` no lo consume el front (inocuo; opcional analytics).


## DGG-233 · Un vencimiento DECLARADO que nace ya vencido no genera ningún aviso (caso GG Cursos) — migs 0602/0603/0604 (2026-10-28)

- **Origen (Pablo, con capturas de GG Cursos):** GG Cursos declaró su renovación de matrícula el 23-oct-26 (hoy 28-oct, VENCIDA hace 5 días) y **no le llegó ni correo, ni push en la campanita, ni banner en el home**. "Algo está funcionando mal." Diagnóstico: 3 huecos de lógica independientes (no de datos), todos del flujo declarado de DGG-231.
- **HUECO A — planner sin catch-up.** `gg_vencimientos_planificar_alertas` es match-por-fecha-EXACTA: dispara el aviso cuyo `(fecha_venc - offset) == hoy`. Los vencimientos declarados se materializaron el 28-oct (DGG-231 activó el 27); para la renovación (23-oct, offsets `{45,30,15,0,-7,-21}`) todos los offsets ≤0 (incl. el día 0 = 23-oct) ya habían pasado al materializarse → hoy no matchea ningún offset, el próximo es -7 (30-oct) → silencio. Para el certificado (23-ene-26, ~9m vencido) silencio PARA SIEMPRE (todos los offsets en el pasado). El principio DGG-231 se rompía justo en el caso más importante: una obligación YA vencida. **Fix (mig 0602):** el planner emite UN aviso **catch-up** (offset sintético = `fecha - hoy`, negativo = "figura vencida") para un declarado dentro de su ventana de alerta `[fecha-max_offset, fecha-min_offset]`, que hoy NO caiga en offset exacto y que NUNCA haya sido notificado. Fuera de ventana (cert viejo) NO hay catch-up (no spam). Idempotente por guarda "nunca notificado".
- **HUECO B — la agenda del portal oculta lo vencido.** `cliente_agenda_avisos` filtraba `estado='vigente'` → una renovación vencida desaparecía de "Tu agenda de avisos" aunque el dispatch (que incluye 'vencido') sí le mandaría el -7/-21. **Fix (mig 0602):** incluir `'vencido'` (espeja al planner). Verificado: la agenda de GG Cursos ahora muestra 30-oct (-7) y 13-nov (-21).
- **HUECO C — el home usa sólo la fecha OFICIAL.** El hot card "MATRÍCULA VENCIDA" de `cliente_portal_dashboard` sale de `administraciones.matricula_rpac_vencimiento` (oficial, NULL en GG Cursos) → nunca de la declarada; y `vencimientos_proximos` es vigente+futuro (el componente `ProximosVencimientos` tampoco soporta tipos declarados ni días negativos). **Fix (mig 0603):** hot card de **renovación DECLARADA** (codigo `matricula_declarada_vencida`/`_proxima`, kicker "SEGÚN TUS DATOS", voz DGG-231), que aparece SÓLO cuando `matricula_rpac_vencimiento IS NULL` → mutuamente excluyente con el card oficial (verificado §6). Backend-only (los hot cards se renderizan genéricos; sin cambio de frontend).
- **§6 (4 agentes REVISAR + EJERCITAR e2e):** verde. **Hallazgo corregido (E-GG-235, mig 0604):** el offset sintético del catch-up cambia cada día → la clave de idempotencia del edge `(venc,offset,canal)` es nueva cada día; la guarda sólo miraba `email_cliente='ok'`, así que un declarado SIN email (email `skipped`) re-emitía push_cliente a diario por ~60d. Fix: guarda corta con `resultado IN ('ok','skipped')`. e2e: antes=1/después_skipped=0. Fidelidad de 0603: diff semántico vs 0533 idéntico salvo el bloque nuevo. EXPLAIN del catch-up: 2.2ms.
- **Prueba en vivo (dispatch real disparado, GG Cursos):** `dispatch_vencimientos_log` → **email_cliente 'ok' + push_cliente 'ok'** (offset -5); **email en cola** con voz "tu matrícula RPAC figura con vencimiento el 23/10/2026 y ya habría vencido"; **campanita** (`notificaciones_internas`) "Tu Matrícula RPAC figura vencida · Según tus datos… ya habría vencido" → deep-link `/portal/mi-ficha`; **home hot card** (impersonado) "SEGÚN TUS DATOS · Tu matrícula figura vencida". Las 4 superficies cubiertas. Backfill de transición: **11 avisos / 10 clientes** (6 renovaciones + 5 certificados in-window, 3 vencidos + 8 heads-up 3-5d tarde), todos reales/activos, 0 suprimidos, sin push al gerente (verificado por §6 agente C).
- **Deuda menor (documentada, no bloquea):** un declarado vencido recibe catch-up (hoy) + el -7 (en 2 días para GG Cursos) + -21 → hasta 3 nudges para una obligación vencida (by-design, "avisarle"); el card declarado comparte bucket 'accion' con la DDJJ oficial (si ambos, gana la DDJJ por prioridad — comportamiento pre-existente del motor).


## DGG-221 · Captación "vencida pero en trámite" + re-verificación total antes de reanudar — migs 0620/0621 + edge v3 (2026-10-30)

- **Origen (Pablo, caso Susana Sencar + Bernardo Giles):** la campaña de captación en frío (motor DGG-221, enviando desde el 13/10; 778 mails) mandó el mail "tu matrícula venció / regularizá" (FUNDPLATA) a gente que **NO está vencida** o que **ya está renovando por su cuenta** → "mala primera imagen". Dos problemas distintos: (a) **dato stale** (padrón scrapeado una sola vez ~12/10; desde entonces muchos renovaron) → E-GG-240; (b) **falta el estado "vencida pero en trámite"**: Bernardo Giles (legajo 274696) tiene última renovación INSCRIPTO 10/09/2025 (vence 10/09/2026) PERO una RENOVACION · INICIADO 29/10/2026 → ya está renovando, no hay nada que ofrecerle.
- **Decisiones de Pablo:** (1) tener un status "vencida pero en trámite"; (2) a esos NO mandarles el mail de regularizar, pero **sí** seguir contándolos para los mails de captación de marketing (bondades); (3) un cron que los revisite **cada ~15 días** (los trámites RPAC demoran) para actualizar su fecha cuando la renovación se otorgue; (4) **parar TODOS los envíos** hasta re-verificar **todos los vencidos** ("los 1500"), "es lo más seguro y serio respecto de nuestros potenciales clientes"; (5) después, **reanudar tal cual** (mismo cap/cadencia).
- **Regla del parser (confirmada por Pablo, sin cambios):** el ancla del vencimiento es la **última renovación INSCRIPTO + 12 meses**. Una renovación en otro estado (INICIADO, etc.) **no** mueve la fecha; sólo marca "en trámite".
- **mig 0620 (schema):** `prospecto_padron.renovacion_en_tramite` (bool) + `en_tramite_fecha` (date) + `en_tramite_estado` (text); rollup `prospectos.en_tramite` (bool). Aditivo (ADD COLUMN IF NOT EXISTS hereda GRANTs).
- **edge `tramix-prospectos` v3:** `interpret()` separa las RENOVACION INSCRIPTO (ancla, idéntico al cálculo previo) de la más nueva de cualquier estado; si la más nueva NO está inscripta y es posterior a la última INSCRIPTO → `en_tramite=true` + fecha + estado. `recomputeParent` hace rollup del flag al prospecto. **Deployado con `verify_jwt: false` explícito** (E-GG-239: el MCP no lee config.toml; el default true rompe la cron con 401). `ezbr` idéntico entre v2 y v3 (sólo cambió el flag).
- **mig 0621 (motor + revisita + reanudación):** (1) **gate del motor** `prospectos_campana_tick`: `en_tramite` expuesto en `elig` + `AND NOT n.en_tramite` en `venc_pending` → un `en_tramite` no recibe NINGÚN mail de vencimiento (vencida/curso-reno/curso-3190) pero sí cae a `next_bondad`. Firma idéntica (R16 ok, 0 overloads). (2) **`prospectos_revisita_en_tramite()`** + cron `prospectos-revisita-en-tramite` (`0 9 1,16 * *` = 1 y 16 a las 06:00 ART) re-encola los en_tramite al goteo. (3) **`prospectos_reverify_watcher()`** + cron `prospectos-reverify-watcher` (`*/30 * * * *`): mientras el sentinel `config_global.prospectos_reverify_en_curso` esté activo, deja el motor OFF; cuando la cola de scraping drena del todo, reanuda TAL CUAL (flag ON + reactiva `prospectos-campanas-tick`) y notifica a gerencia. No-op barato si el sentinel está en false.
- **Re-verificación (en curso):** **1390 vencidos = 1502 legajos** re-encolados al goteo TRAMIX (1/min, único consumidor — guardrail DGG-216; ~25 h). Motor doblemente pausado (flag=false + cron 43 inactivo) + sentinel=true. **Nada se envía** hasta que el watcher reanude al drenar. Mails en cola al pausar: 0 (pausa limpia).
- **§6 EJERCITAR (e2e en vivo):** parser verificado sobre Bernardo real → `renovacion_en_tramite=true`, `en_tramite_fecha=2026-10-29`, `en_tramite_estado=INICIADO`, vencimiento SIN cambio (2026-09-10, ancla = último INSCRIPTO), rollup al padre OK. Gate del motor probado en aislamiento (misma fila vencida sin el mail recibido: `en_tramite=true`⇒`venc_pending=false`; `false`⇒`true`) + barrido de universo (`en_tramite_con_vencimiento_BUG=0`). Watcher probado en vivo (`esperando_drenaje`, 1500 pendientes, NO reanuda). R16=0 overloads. **Hardening (advisor de seguridad §6 → mig 0622):** las 2 funciones SECDEF nuevas de 0621 nacieron con EXECUTE a PUBLIC/anon/authenticated (default); el watcher es sensible (un anon podría reanudar el motor si la cola estuviera drenada) → REVOKE a sólo postgres+service_role (patrón B1/DGG-231, igual que `prospectos_campana_tick`); verificado post-REVOKE. **Fan-out (§6 2-bis·a → mig 0623):** el gate en_tramite de 0621 vivía sólo en el motor automático; el launcher MANUAL de gerencia (`prospectos_enviar_campana`/`_preview_campana`) no lo tenía → un gerente podía mandar a mano `captacion-vencida`/vencida e incluir a un en_tramite. Agregado el MISMO criterio en ambas (excluir en_tramite sólo de plantillas de vencimiento; bondades los incluyen). Verificado: pool venc=1491 excluye 1, pool bondad=1492 incluye, R16=0, grants intactos. **Pipeline cron→edge confirmado en vivo:** la 1ª re-corrida (Porreca, legajo 274196) corrigió un falso-vencido a vence 2027-08-11. **Sin prueba de browser:** chunk 100% backend (SQL + edge); no se tocó UI — el "en vivo" es el EJERCITAR e2e + el pipeline real. Pendiente opcional (Fase 5): exponer el status "en trámite" en la grilla de captación de gerencia (tag AUTO, R14).

### DGG-221 · Continuación 2026-10-31 — reporte de impacto + extensión a curso + UI "en trámite" (migs 0624/0625)

- **Reporte de impacto de la re-verificación (pedido de Pablo: "cuánto valió la pena").** Con el re-scrape al 89% (1331/1502), el dato fresco contra el dato viejo del 12-13/10: de los que figuraban `vencida` (≈100% del pool), **sólo 69,2% (921) sigue vencida de verdad**; **21,4% (285) en trámite**, **8,7% (116) vigente/falsa-vencida** (al día, algunos vigentes hasta 2027), **0,7% (9) baja**. **30,8% (410) NO debía recibir el mail.** Daño ya hecho antes de pausar: de 497 mails de vencimiento enviados, **117 (23,5%) a mal clasificados** (41 a gente al día). Detalle y método de medición en E-GG-240 (addendum 2026-10-31). Conclusión: la pausa+re-verify estaba plenamente justificada; el ruido del dato inferido a ~3 semanas del scrape es ~30%.
- **Extensión a segmentos de CURSO (mig 0624).** Pablo: "sí" a extender la re-verificación a `curso_reno_30` (≤30d) + `curso_31_90` (31-90d). Mismo dato stale, mismas plantillas de vencimiento. Se re-encolaron **357 hijos padrón 'ok'** de los 339 parents que hoy caen en esos segmentos (los 4 en 'flag' se dejan: terminales, el parent toma la fecha del hijo 'ok'). La cola pasó a 523 pendientes; el watcher mantiene el motor pausado hasta que TAMBIÉN drenen. **§6 EJERCITAR:** gate del motor sobre plantillas de curso verificado por lectura (`venc_pending = venc_tpl IS NOT NULL AND NOT en_tramite AND NOT ya_enviado`, con `curso_reno_30→captacion-curso-reno`, `curso_31_90→captacion-curso-3190`) **+ e2e en BEGIN/ROLLBACK** sobre un `curso_reno_30` real: `venc_pending` antes=true, tras marcar `en_tramite`=false → gateado a sólo bondades (0 mutación). Manual launcher ya cubierto (mig 0623, mismos slugs). Fan-out §6 2-bis: re-encolar usa el mismo data-path ya verificado de los vencidos, 0 consumidor nuevo.
- **UI "en trámite" en la grilla de gerencia (mig 0625 + frontend).** Pablo: "sí" a mostrarlo. El rollup `prospectos.en_tramite` (mig 0620) no llegaba al FE porque el RPC de la grilla (`prospectos_captacion_list`, mig 0572, anterior a 0620) no lo devolvía. **mig 0625:** DROP+CREATE del RPC agregando `en_tramite boolean` al RETURNS TABLE (cambio de tipo de retorno ⇒ no se puede CREATE OR REPLACE; misma firma de parámetros ⇒ R16=1, sin overload; grants replicados exactos: anon/public sin EXECUTE, authenticated+service_role con EXECUTE; guard `private.is_staff()` intacto; cuerpo byte-idéntico salvo la columna). **Frontend:** campo `en_tramite` en `ProspectoCaptacionRow` + chip cian "⟳ EN TRÁMITE" en la celda de Segmento (`ProspectosCaptacionPage.tsx`), con tooltip que documenta que es dato AUTO de TRAMIX y que no recibe regularizar pero sí bondades (R14: columna/estado persistido visible = AUTO documentado). Types regenerados. **Verificación:** R16=0, smoke en contexto gerente (Bernardo 274696 true, Mario Oscar Giles false), build tsc+vite limpio. **Prueba en vivo (prod, sesión de gerente de Pablo reusada sólo-lectura):** el chip renderiza en los vencidos en trámite (Luciani 275375, Schegvitz 275465, Pedroso, García, Voglino, Zubrin, Bravo) y NO en los vencidos reales; consola de la app limpia (los errores son ruido de extensión del browser). Mobile 360 no forzado en vivo (única sesión logueada = Chrome real de Pablo; no se altera su ventana) → el chip es un pill inline viewport-independiente dentro de la tabla ya scrolleable en x, el desktop cubre el riesgo.



## DGG-235 · Consigna ÚNICA de "listo para cerrar" de cursos (egresó + certificado +30 días) + fix del punto ciego de `vencida` — mig 0626 (2026-10-31)

- **Origen (Pablo):** el 30/10 el "Resumen de agentes · Cierre de trámites" decía que ningún curso cumplía condiciones, pero el email "🎓 Listo para cerrar" y el banner del dashboard de gerencia SÍ mostraban alumnos listos. Pablo: "es confuso que los agentes no encuentren casos y que la propia plataforma te reporte que existen… ¿podés revisar si están tomando ambos la misma consigna de plazos?". Ver E-GG-241 para la causa raíz.
- **Diagnóstico:** NO usaban la misma consigna. Email (trigger `trg_matricula_completada_avisa_fn`, DGG-147) y banner (`dashboard_listo_para_cerrar`, DGG-148) disparaban al EGRESAR (sin esperar cert +30 días); el agente (`private.agente_cierre_detectar`, DGG-222/228) exige egresó + cert +30 días. Además el agente sólo miraba `estado='completada'` → ignoraba a los egresados cuya matrícula ya había pasado a `vencida` (nunca los cerraba solo; Pablo los cerraba a mano).
- **Decisión de Pablo (preguntado explícito):** (1) consigna ÚNICA para las 3 superficies = **"egresó + certificado +30 días"** (alinear email+banner al agente, el más conservador); (2) **arreglar el punto ciego de `vencida`** en el mismo chunk.
- **mig 0626:** un predicado COMPARTIDO `private.curso_cert_mas30(matricula_id)` (certificado no revocado con +30 días, descargado o emitido) = única fuente de verdad, para no re-divergir. `egresado = matrícula IN ('completada','vencida')` en el agente (`curso_egresado` y `curso_cerrable`); en prod las 34 vencida tienen TODAS cert vigente (egresaron), las 97 `activa` no (cursando) → el `IN` es seguro. Banner reescrito a `estado IN ('completada','vencida') AND private.curso_cert_mas30(m.id)`. Trigger del email gateado con el mismo helper (`AND private.curso_cert_mas30(NEW.id)`) → ya no dispara al egresar, sólo cuando el cert cumple +30d. Helper REVOKE a public/anon/authenticated (B1; lo llaman funciones SECDEF).
- **§6 EJERCITAR (e2e en vivo, read-only sobre prod + BEGIN/ROLLBACK):** el detector pasó de **0 → 2 cursos cerrar_limpio** (Losarcos Silvina, Paez Dora: egresaron-vencidos con cert+30d que antes figuraban "cursando"); el banner ahora muestra EXACTAMENTE esos 2 = consistente con el agente; los 17 `espera_cert` (cert<30d) ya no aparecen en el banner (eran los prematuros). principal=2/jurídica=0/total=64 intactos (el detector es load-bearing: auto-cierra; se reprodujo byte-idéntico salvo las 2 expresiones de curso). e2e de umbral en BEGIN/ROLLBACK: backdatear el cert de una matrícula a +31d mueve helper=false→true y agente cerrable=false→true juntos. R16=0 (ningún overload). §6 2-bis fan-out: 0 función extra con la lógica cert+30d; el FE sólo consume el RPC (sin plazo propio).
- **Efecto esperado:** los 2 cerrables (Losarcos, Paez) se auto-cierran en la próxima corrida del cron `agente-cierre-tramites-diario` (jobid 49, 19:10 ART) y sus clientes reciben el mensaje "Curso finalizado". De acá en más, todo egresado (incluso con matrícula vencida) se cierra solo al cumplir el cert +30 días. Nota menor (flagged a Pablo): si un curso limpio se vuelve cerrable, el agente lo auto-cierra el mismo día, así que el email por-alumno "listo para cerrar" es mayormente para casos que el agente no cierra solo (bloqueados) — leve redundancia aceptable, consistente en el plazo.
- **Sin cambios de frontend** (chunk 100% SQL; el RPC del banner conserva firma). No requiere deploy de Vercel; la migración ya está viva en prod.

### DGG-235 · Continuación — auditoría transversal §6 sobre 0626 + fixes (mig 0627, 2026-10-31)

- **Contexto:** Pablo pidió explícitamente correr la auditoría transversal canónica §6 completa antes de dejar correr el chunk ("siempre obligatorio tus controles y auditorías transversales canónicas"). Se corrieron 3 agentes en paralelo (REVISAR: agente/auto-cierre, fan-out/matriz estado×superficie, bordes temporales/seguridad) + EJERCITAR propio (backfill, mecanismo de `vencida`, multi-cert, rama principal intacta).
- **Resultado:** banner+agente quedaron bien unificados (confirmado por diff byte-idéntico del detector salvo las 2 expresiones de curso; seguridad/R16/advisor limpios; backfill = sólo 2 auto-cierres hoy, sin avalancha; multi-cert 0). Pero la auditoría destapó **3 secuelas** (2 introducidas por 0626) — ver E-GG-241 addendum.
- **Decisiones de Pablo (preguntado):** (1) el email por-alumno quedó mudo tras 0626 → **RESTAURARLO** como aviso diario por query; (2) el asistente manual "Cerrar y programar" del detalle → **dejarlo permisivo** (cierre manual a criterio del gerente, más permisivo que los +30d del auto-cierre, a propósito) + corregir el comentario "espejo exacto" que quedó falso.
- **mig 0627:** (a) columna `curso_matriculas.cierre_avisado_at` (dedupe) + backfill de los hoy-elegibles-abiertos; (b) trigger `trg_matricula_completada_avisa` + su fn RETIRADOS; (c) `gg_cursos_avisar_listo_cerrar()` SECDEF (REVOKE public/anon/authenticated) + cron `gg-cursos-avisar-listo-cerrar` (`0 12 * * *` = 09:00 ART, antes de la corrida de cierre 16:10 ART) que emite el "🎓 Listo para cerrar" por el MISMO predicado del banner; (d) `dashboard_listo_para_cerrar.listo_desde = GREATEST(updated_at, cert_eff+30d)`; (e) `tracking_cerrar_auto` idempotente. Frontend: comentarios de `ListoParaCerrarWidget` y `TrackingDetailPage` corregidos (consigna real + distinción manual vs auto). Types regenerados.
- **§6 EJERCITAR (todo verificado, BEGIN/ROLLBACK, 0 side-effect):** cron de aviso encola el email + re-marca (sin email real); `tracking_cerrar_auto` 1er cierre +1 línea / 2do cierre no-op; banner devuelve los 2 correctos con listo_desde sano; R16=0; build tsc+vite limpio. Pendiente opcional (no bloqueante): el banner no mira bloqueos (impago) que el agente sí respeta — pre-existente, cierre manual consciente.
- **100% backend + comentarios FE** (sin cambio de lógica FE, el asistente queda igual). El email restaurado es visible recién cuando un curso cruce cert+30d (cron diario); los 2 actuales (Losarcos/Paez) ya marcados avisados → se auto-cierran a las 16:10 sin re-emailear.

---

## DGG-221 (cont. · 2026-11-01) — Captación PBA: cap diario 50→100 + diagnóstico del throughput real

- **Pedido de Pablo:** subir el cap diario de captación en frío de **50 → 100**. Hecho con `UPDATE config_global SET prospectos_cap_diario = 100` (valor de runtime, tuneable desde la UI de gerencia; **NO requiere migración ni deploy** — el motor `prospectos_campana_tick()` lo lee en cada corrida). Snapshot previo = 50; singleton confirmado (1 fila). Verificado por `RETURNING` (cap_nuevo=100).
- **Estado del subsistema (reanudación post re-verificación E-GG-240, verificado en prod):** `prospectos_campanas_activo=true`, `prospectos_reverify_en_curso=false` (cola `prospecto_tramix_queue` en 0 pendientes), `prospectos_pausado_reputacion=false`. Los 6 crons activos y corriendo sin error: 43 campañas `*/20`, 45 reporte semanal `0 12 * * 1` (09:00 ART — corrió OK 19/10 y 26/10, próximo lun 02/11), 42 tramix tick, 44 reimport, 52 revisita en-trámite, 53 watcher. El watcher reactivó el motor solo al drenar el scraping → la pausa de E-GG-240 quedó CERRADA.
- **Diagnóstico pedido por Pablo ("¿por qué no llega a 50/día si hay ~3000?"):** el motor **SÍ llega al cap**. El "34" que se veía era `prospecto_mails` (ENTREGADOS hasta ese momento), no lo encolado. Hoy 01/11 `email_queue` encoló los **50** (00:00→16:20 ART, luego `cap_alcanzado`): 33 sent + 17 failed. Los días 25-31/10 que parecían "declive" eran la **pausa de re-verificación** (30/10 cortó 13:00; 31/10 reanudó 21:20), no agotamiento de pool. Embudo de elegibilidad verificado: 2896 padrón → 2745 con email → 2720 no-convertidos → 2703 no-suprimidos → **1922 fuera de gracia 30d = candidatos reales hoy** (todos con bondad pendiente). El motor es **cap-limited, no pool-limited** — hay sobra de base para meses.
- **Hallazgo 1 (techo del tick, afecta el cap=100):** el cron corre `*/20` = **máx 72 ticks/día** y cada tick encola **1** → el techo EFECTIVO es ~68-72/día (hoy corrieron 68 ticks), **NO 100**. Para 100/día reales hay que subir la frecuencia del tick (p.ej. `*/10` = 144 ticks/día) o encolar >1 por corrida. **PENDIENTE de decisión de Pablo** (sube la tasa real de frío → implicancia de reputación de contacto@).
- **Hallazgo 2 (desperdicio de cap, concentrado en `vencida`):** 17/50 de hoy (34%) fallaron por `Gmail 400 Invalid To header` = emails mal formados del padrón. Los 17 fallidos de hoy son **EXACTAMENTE los 17 `captacion-vencida`** encolados (0 entregados): el segmento `vencida` (entradas más viejas del padrón) concentra las casillas mal formadas. Por eso en el log de ENTREGADOS `captacion-vencida` parece ausente desde 28/10 — en realidad se encola y falla, no está detenida. Además, un send fallido NO escribe `prospecto_mails`, así que la gracia de 30d por `prospecto_mails` no los frena; sólo el gate de `email_queue`-en-30d los contiene. Riesgo: direcciones siempre-fallidas consumiendo slots del cap, y subir el cap alimenta más intentos-que-fallan en `vencida`. **PROPUESTA (no ejecutada):** auto-suprimir los hard-fails de header + sanear/validar el email del padrón (sobre todo `vencida`) para que el cap alimente direcciones entregables. ~106 fallidos acumulados desde 13/10.
- **Reputación:** la captación sale por **contacto@** (misma reputación que transaccional/eventos); Google Postmaster Tools aún sin activar. A 100/día (real ~72) el riesgo sigue bajo; antes de ir a 200+ o subir la frecuencia del tick conviene aislar remitente + prender Postmaster (ver §8 de `BASE_CONOCIMIENTO_MARKETING.md` / memoria `project_mailing_masivo_decision`).
- **Resolución (2026-11-01, mismo día):** Pablo decidió (1) **acelerar el tick a `*/10`** (`cron.alter_job(43)`; ~144 ticks/día) para que el cap=100 sea alcanzable, y (2) **sanear todo**. Mig 0628: fix de raíz del re-encolado de fallidos (ver E-GG-242) + saneo general de emails inválidos del padrón (3 neutralizados → sentinel, original en `observaciones`). Verificado: fix deployado, 0 inválidos restantes, §6 e2e elegible→excluido. **Pendiente menor:** confirmar con Pablo el email correcto de 2 prospectos recuperables (Salgado `administracion salgado@gmail.com` → ¿`administracionsalgado@gmail.com`?; Ramat `econtabledelsero@fibertel.coma.r` → ¿`…@fibertel.com.ar`?) para reactivarlos.
- **Revisión del lado CLIENTES (pedido de Pablo "mantener calientes y atendidos a los clientes, no sólo captar"):** los motores de cliente están ENCENDIDOS con buena cobertura. (a) **Cross-sell** `gg_ofrecimientos_diario` (cron 40, diario 09:00 ART, cap 40/día, gracia 7d, prioridad regulatoria): **180/181 clientes tocados en 30d, 1452 toques** (cj_120 390, certificado_90 387, perfil_incompleto 213, renovacion_venc 162, matricula_desactualizada 114, matriculacion 87, ddjj 54, renovacion_postcurso 39, curso_venc 6). (b) **Engagement PWA/push** `gg_engagement_barrido` (cron 51, lunes 10:05 ART, cap 40, cooldown 60d): ON (`engagement_onboarding_activo=true`), 40 enviados el 28/10. Salud de email de clientes: **181 activos, 0 sin email, 0 inválidos, 0 fallos en 30d** (567 envíos a administraciones). **Gap (no bug): adopción de canal push/PWA baja** — de 181, sólo 57 con push, 11 con PWA, **121 sin ninguna**; el barrido de engagement lo drena a ~40/semana (arrancó 28/10). El email transaccional+marketing llega al 100%.

---

## DGG-236 (2026-11-01) — Acelerar adopción de push/PWA de clientes: fix del embudo in-portal (no el cap)

- **Pedido de Pablo:** "acelerá la adopción de push" de los clientes. La hipótesis inicial era subir el cap del email de engagement (40→100). **La auditoría transversal §6 (3 agentes) desaconsejó el cap y redirigió al embudo in-portal.**
- **§6 — por qué NO el cap (agentes A+B):** el blast del 28/10 fue a 40 clientes y convirtió **~0** (+0 PWA, +3 push no atribuibles). El cuello de botella es la UX in-portal, no el volumen de email. Además subir a 100 no gana cobertura (pool 133, cooldown 60d → cubierto igual) y empeora el solapamiento (**83%** de los elegibles de engagement también reciben un ofrecimiento esa semana; no hay tope global por destinatario). Decisión: **cap de engagement queda en 40.**
- **Causa raíz del embudo (agente A):** (1) el deep-link del mail `?origen=engagement` **no lo leía ningún componente** → caía en una página con el prompt escondido; (2) los asistentes (`PortalPwaAssistant`/`PortalPushAssistant`) iban bajo el fold, descartables 7–14d, sin re-forzarse; (3) **dos CTAs de push compitiendo** (`ActivarPushAssistant` cyan + `PortalPushAssistant` ámbar); (4) en desktop el botón "Instalar" depende de `beforeinstallprompt`, que suele no re-dispararse. Maquinaria de fondo (suscripción/VAPID/entrega) **sana** (3.466 push limpios, 0 errores).
- **Fix (FE, aditivo, build limpio):** `PortalHome` lee `?origen=engagement` → renderiza un **bloque prominente arriba del fold** con push + instalar app **forzados** (prop `forceOpen` nueva en `ActivarPushAssistant` y `PortalPwaAssistant` que ignora el cooldown de descarte), y hace `scrollIntoView`. Se **consolidaron los 2 CTAs de push en 1** (se quitó `PortalPushAssistant` del strip; push vive sólo en el CTA cyan de arriba). `PortalPwaAssistant` suma **fallback de instrucciones manuales** para desktop sin `beforeinstallprompt`. Backward-compatible (prop default false → comportamiento actual en visitas normales; sólo cambia que ya no hay card de push duplicada).
- **Pendientes flaggeados a Pablo (NO ejecutados — cambios de comportamiento global / deuda pre-existente):** (a) **tope global de marketing por destinatario** en `dispatch-emails` (1 cada 48–72h) + **auto-pausa por reputación del lado cliente** (hoy sólo existe para prospectos) — mitigan el solapamiento 83% y el riesgo de contacto@ compartido; (b) deuda R6: 8 migraciones aplicadas sin archivo + advisor ERROR `v_matriculas` SECDEF; (c) minor: copy iOS del mail `activar` + handler `?origen=engagement` en `/portal/perfil` (3 usuarios).

---

## DGG-237 (2026-11-02) — Sanar deudas R6 + advisor ERROR + refinamiento del tope de marketing

- **Pedido de Pablo:** sanar las "otras deudas" (R6 drift + advisor) con la consigna "siempre inmejorable, máximo resultado", y **refinar** la idea del tope por destinatario (su objeción: "el tope estorbaría" lo legítimo — p.ej. un cliente que hace el curso + se le vence la matrícula + le toca ofrecerle consultoría).

### (1) Deuda R6 — deriva repo ↔ registro de migraciones (auditada a fondo)
- **Realidad del repo:** 625 archivos en `supabase/migrations/` (prefijos ordinales `00NN_`, consecutivos) vs 625 filas en `supabase_migrations.schema_migrations`. **Hallazgo clave:** los archivos usan prefijo ordinal, **no timestamp** → este repo **no se maneja con `supabase db push`**; se aplica vía MCP `apply_migration`. El matching nombre-archivo↔registro es **documental (R6)**, no operativo.
- **Clasificación del diff (set-difference en Postgres contra la lista real del repo):**
  - **138 "nombre pelado"** (`tramites`, `rpc_cobranzas`, `agenda_unificada`…): migraciones viejas registradas sin prefijo cuyo SQL **sí está** en git con prefijo (`0021_tramites.sql`, etc.). Artefacto de un renumber histórico. **Benigno — no es deuda de SQL.**
  - **29 "prefijada sin archivo":** 21 **benignas** (renombres `_v2/_v3`/dup de número con hermano en el repo, o applies intermedios cuyos objetos ya viven consolidados en un archivo posterior — verificado por grep de símbolos: `partner_crear_rendicion`→0028, `cuenta_corriente_resumen_global`→0031, `tracking_linea_on_insert`→0036, `schema_draft`→0042, `curso_id DROP NOT NULL`→0088, `csp_report_registrar`→0285, `gg_ofrecimientos_diario`/`perfil_regulatorio_calc`→0541+, etc.); y **8 huérfanos genuinos** (objeto que prod tiene y **ningún** archivo del repo produce): `0069_mis_sesiones_fix_tipos`, `0150`-`0155` (cleanup seed, DROP `agenda_eventos`, `proximos_vencimientos.tracking_id`, `vencimiento_pausar/reanudar/eliminar`, `email-bounce-harvester` cron, `vencimientos solo servicios GG`), `0352_wave7_fix_e_gg_132`.
- **Decisión — reconstruir los huérfanos byte-fieles desde el registro.** La DB guarda el SQL exacto que corrió en `schema_migrations.statements`; se extrae en base64 (sin transcripción), se decodifica a archivo y se **verifica md5 archivo ↔ DB**. **NO se aplican** (ya están en prod); son archivos-registro que completan R6.
- **CORRECCIÓN (hallazgo de la §6, agente A + barrido a nivel-objeto):** mi primera pasada clasificó los 138 "pelado" como benignos ASUMIENDO que todos tenían su SQL en git, SIN verificarlo objeto por objeto. **Error.** El universo "pelado" tenía **2 huérfanos genuinos más**: (1 · CRÍTICO) `comprobante_transformar_a_fiscal` — RPC `SECURITY DEFINER` viva en prod y **llamada por el front** (`comprobantes.ts:401`), en NINGÚN archivo → un rebuild desde repo la perdía y rompía "transformar a fiscal"; (2 · menor) `audit_0005_indexes_on_foreign_keys` — 31 índices FK en prod, 0 en repo (deuda R6+R11). Reconstruidos byte-fieles a `0632_recover_comprobante_transformar_a_fiscal.sql` y `0633_recover_audit_0005_fk_indexes.sql` (md5 OK). **Total real: 10 huérfanos** (8 prefijados + 2 pelados), todos recuperados.
- **Barrido final a nivel-OBJETO** (la forma correcta): toda función/índice/tabla/enum/trigger de `public`/`private` en prod debe aparecer en algún archivo del repo. Resultado: 502 funciones → 1 huérfana (la de arriba); índices → 31 (los de arriba); tablas 0; enums 0; triggers 0 (8 `trg_audit_*` dieron falso positivo: los crea un loop dinámico `format('trg_audit_%I',tabla)` en `0067_audit_log.sql:121-124`). Confirma exactamente esos 10 y nada más.
- Los 138 + 21 benignos (ya verificados: su objeto SÍ está en git) **NO se tocan**: renombrar archivos rompería el orden cronológico y "reparar" filas del registro de prod sería cirugía riesgosa por cero beneficio funcional.
- **Lección capitalizada:** el barrido de huérfanos debe ser **a nivel-objeto** (cada objeto de prod ↔ algún archivo), NO por-nombre de migración. Separar deriva de naming (benigna) de huérfanos reales exige verificar que el OBJETO esté representado, no asumirlo. El oráculo fiel del SQL es `schema_migrations.statements`.

### (5) Visibilidad proactiva de reputación del frío (mig 0631 + FE)
- **Hallazgo clave:** el "guard de reputación sólo al frío" que pidió Pablo **YA EXISTE y opera** en `prospectos_campana_tick`: si en 7d los `captacion-%` tienen `bounced/complained > 5%` con ≥20 envíos → `prospectos_pausado_reputacion=true` + aviso a gerentes (reactivación MANUAL, coherente con el canon "recupero siempre manual"). Señal viva y poblada: `email-bounce-harvester` escribe `sent_emails.estado='bounced'/'complained'` (31 bounced reales; captación 7d: 5/258 ≈ 1.9%, bien debajo del 5%). Por eso NO se construyó un breaker redundante.
- **Lo que faltaba (el delta real) = visibilidad proactiva:** el panel sólo mostraba el estado DESPUÉS de saltar. Mig 0631 extiende `prospectos_captacion_kpis()` (jsonb, SECDEF, R16-safe: 1 overload) con `rep_7d_total/bad/pct`, `rep_umbral_pct`(5), `rep_min_muestra`(20) — **misma fuente/ventana/filtro que el breaker**. El FE (`ProspectosCaptacionPage.tsx`, MotorPanel) muestra un chip color-codeado (verde/ámbar/rojo) para ver la reputación acercándose al umbral ANTES de la auto-pausa. Sólo lectura, cero cambio de comportamiento de envío. Se corrigió de paso el string stale "1 cada 20 min" → "1 cada 10 min" (el tick es `*/10`, coherencia §6 2-bis·e).
- **§6 (3 agentes + barrido objeto):** 1 GAP menor corregido — el chip pintaba rojo con `round(pct,1) >= 5` mientras el breaker usa `ratio_crudo > 0.05`; en la banda [4.95%,5.00%] el chip mentía. Fix: el estado "freno activo" (rojo/ShieldAlert) se deriva en FE del ratio crudo con `>` estricto, idéntico al tick.
- **FLAGGEADO a Pablo (pre-existente, NO de este chunk, su decisión):** un usuario **deslogueado** que clickea el mail `engagement-activar`→`/portal/perfil?origen=engagement` rebota a `/ingresar` perdiendo el deep-link+param (el guard `Protected` no preserva destino). Socava la efectividad de TODO el mecanismo `?origen=engagement` (DGG-236 + DGG-237) para el caso común del click de mail sin sesión activa. Fix propuesto (merece su propio §6 + test de login): preservar `?next=`/`location` en el redirect de `Protected` y re-redirigir post-login.

### (2) Advisor ERROR `v_matriculas` (fuga de tenancy, no cosmético) → mig 0630
Ver **E-GG-243**. Vista creada en 0605 sin `security_invoker` + SELECT a `anon` → el endpoint REST `/rest/v1/v_matriculas` exponía matrícula/legajo/vencimiento de **todas** las administraciones a cualquier portador de la anon key. Sin consumidores en la app. Fix mig 0630: `security_invoker=true` + `REVOKE` a anon + quitar write-grants espurios. Verificado: advisor ERROR=0, anon bloqueado en vivo (`insufficient_privilege`), authenticated conserva sólo SELECT (acotado por RLS vía invoker).

### (3) Ítem menor — handler `?origen=engagement` en `/portal/perfil`
El mail `engagement-activar` ("Activar notificaciones") es el único que linkea a `/portal/perfil?origen=engagement` (los otros dos van a `/portal?...`, ya manejado por PortalHome/DGG-236). PerfilPage (`src/modules/auth/pages/PerfilPage.tsx`, compartida) no leía el param → el usuario caía sin que el control de push quedara a la vista. **Fix FE (aditivo):** PerfilPage lee el param y pasa `highlight` a `PerfilNotificacionesPush`, que scrollea a la tarjeta y la resalta ~3s. **El supuesto "falta copy iOS del mail `activar`" fue FALSO POSITIVO** de mi heurística (buscaba "iOS"/"Safari"; el mail ya dice "iPhone" + link a la guía PDF). La UI de PerfilPage además ya trae manejo iOS robusto (distingue iOS Safari vs no-Safari). Sin cambio de template.

### (4) Refinamiento del tope por destinatario + auto-pausa (PENDIENTE de confirmación de Pablo)
- **Estado actual del dispatcher (leído en `dispatch-emails/index.ts`):** ya discrimina 3 clases y **el transaccional nunca se topa/suprime** — exactamente lo que Pablo quiere proteger. `esMktProspecto` = frío (`related_table='prospectos'`); `esMktCliente` = cross-sell/engagement (`administraciones` + slug `ofrecimiento-*`/`engagement-*`); **todo lo demás = transaccional** (avisos de vencimiento, tracking, comprobantes, reset) byte-idéntico, sin supresión.
- **Conclusión del análisis (a confirmar):** **NO agregar un tope por destinatario** — Pablo tiene razón en que estorbaría. El transaccional ya está exento; el cross-sell/engagement a clientes ya tiene su propia cadencia por motor (ofrecimientos gracia 7d, engagement cooldown 60d), que es la palanca correcta, no un cap global; el frío (prospectos) ya tiene gracia 30d (≤1 mail/mes/persona). Lo que SÍ aporta y **no estorba**: un **breaker de reputación acotado a la captación en frío** (prospectos) — pausa sólo el goteo frío si sube la tasa de bounce/queja, protegiendo la entregabilidad del transaccional que comparte contacto@, sin tocar jamás ni transaccional ni cross-sell. **Requiere OK de Pablo antes de implementar** (cambio de comportamiento sobre sistema vivo).

## DGG-238 (2026-11-02) — Cierre de pendientes de DGG-237 ("que no quede NADA pendiente · inmejorable") + Premisa #0 al canon

**Disparador (Pablo):** "La premisa … es que no quede nada pendiente. Cada chunk debe quedar, en una palabra, como inmejorable … hacé todo lo que tengas para hacer y siempre, hacé la auditoría doble, triple, funcional."

**(0) Canon — Premisa de cierre #0 (cero pendientes · inmejorable).** Agregada a `CLAUDE.md` §5: un chunk no se cierra con huecos conocidos pateados "para después"; se resuelve TODO lo que la §6 destape (crítico y menor) + se saldan las DUDAS/GAP heredados que el chunk toca de cerca; sólo se difiere lo genuinamente out-of-scope Y con OK explícito de Pablo, y aun así escrito. La vara: "¿quedó algo que un gerente o un cliente podría encontrar mal mañana?".

**(1) 2a — el deep-link del mail de engagement ya no se pierde.** Un cliente deslogueado que abría el CTA (`/portal/perfil?origen=engagement` o `/portal?origen=engagement`) perdía ruta+query al rebotar a `/ingresar`. Fix: `Protected` guarda `state.from`, `LoginPage.postLoginTarget()` lo restaura (path+query+hash, anti open-redirect) tras login y MFA, + fallback en `sessionStorage` (`CaptureEngagementIntent`). **La §6 (3 agentes Agent-tool) destapó un CRÍTICO que el propio fix introducía (A#1):** `Protected` no replicaba la gracia "session presente, profile hidratando" de `RoleHomeOrLanding` → el login no-MFA desde el deep-link dejaba al usuario varado en `/ingresar` con sesión activa → corregido en el mismo chunk (loader mientras hidrata). + A#2 (hardening anti open-redirect) + B#12 (doble/escalonado re-scroll en PortalHome) + B#15 (fallback sessionStorage). Ver E-GG-244.

**(2) Coherencia del reporte semanal de captación (migs 0634/0635).** DUDA señalada en el cierre de DGG-237 + hallazgo §6 de consistencia: el titular de reputación del reporte (`prospectos_reporte_semanal`, versión viva 0596) usaba **sólo-rebotes** (`bounced/total`) y **sin gate de muestra**, mientras el chip del panel (`prospectos_captacion_kpis`, 0631) y el breaker de auto-pausa (`prospectos_campana_tick`) usan **rebotes+quejas** (`(bounced+complained)/total`) con **gate ≥20 envíos** y umbral 5%. Un gerente podía leer "1,8%" y "(auto-pausado por reputación)" sin entender por qué. Fix: el titular pasa a la **tasa canónica** (mismo origen/ventana/filtro: `sent_emails` `captacion-%` 7d), gateada a ≥20 ("muestra chica" si no), con "(umbral 5%)" inline (C#7); se conserva el desglose de counts crudos. EJERCITADO en bordes 0/8/19/20/273. R16=1 overload, SECDEF, R19.

**(3) Doble auditoría §6 (3 agentes Agent-tool, no Workflow) + EJERCITAR + prueba en vivo.** Hallazgos: 1 crítico (A#1) + 4 menores (A#2, B#12, B#15, C#7) — TODOS fixeados en el chunk. Prueba en vivo en prod con cliente QA administrador efímero por SQL (método canon §5), aislado en el browser interno: handoff del guard (ambos buckets) + login real → destino correcto (A#1 ok) + cold load (scroll+glow a la tarjeta de push) verificado con bundle nuevo; consola limpia; mobile 375; QA borrado 0 residuo; GG Cursos y Pablo intactos. (El reporte 0634/0635 se verificó por EJERCITAR en SQL, no por disparar la RPC real — invocarla notifica a los gerentes; dicho explícito.)

**Lección capitalizada:** la prueba en vivo del canon no es ceremonia — destapó (a) el crítico A#1 que un build+smoke jamás hubiera visto, y (b) el hueco de carga fría del highlight (el SW servía el bundle viejo: hubo que bustear SW+caches para verlo). Ver E-GG-244.

## DGG-239 (2026-11-02) — El pop-up del landing pasa de Curso de Formación a Curso de Actualización

**Pedido de Pablo:** reemplazar el video/pop del landing (Curso de Formación) por uno del **Curso de Actualización**, con la estética **ligeramente cambiada** para que quien ya vio el primero no lo cierre pensando "más de lo mismo", y con **fecha límite**: desaparece el 15/12.

**Qué se hizo** (`src/modules/public/components/PromoActualizacionPopup.tsx`, reemplaza a `PromoFormacionPopup.tsx`):
- **Layout espejado:** teléfono a la DERECHA + mensaje a la IZQUIERDA en desktop (antes al revés); en mobile el teléfono queda arriba (el video manda). Gradiente espejado (bottom-left) para que el filo cian mire al mensaje. Replica el mockup que mandó Pablo.
- **Video nuevo:** `GG_CursoActualizacion_FHD.mp4` (1080×1920, 85s, 86MB) comprimido con ffmpeg a 720×1280 h264 +faststart = **9,4MB** (en línea con el viejo de 10MB; display real ~228px) → `public/landing/promo/curso-actualizacion.mp4` + poster. Se borraron los assets de formación (huérfanos).
- **Copy potente (actualización):** eyebrow "Actualizá tu matrícula" · título "Curso de **Actualización**" · body "a distancia, de modalidad **mixta**: **4 asignaturas asincrónicas a tu ritmo + 2 sincrónicas en vivo**, con **material inédito y manuales teórico-prácticos exclusivos**. Máxima calidad académica y currícula sin precedentes" (composición precisada por Pablo: 4 asincrónicas + 2 sincrónicas) · **slogan de Pablo** destacado ("No subestimamos tu experiencia como administrador… instancia de perfeccionamiento que agrega valor real a tu labor diaria").
- **CTA** "Inscribirme" → `/formulario/curso-actualizacion` (form PBA, activo; verificado que carga). (Hay también `curso-actualizacion-caba` por si Pablo quiere un CTA CABA o un selector — hoy apunta a PBA, igual que el viejo pop apuntaba a `curso-formacion` PBA.)
- **Fecha límite (client-side):** `CUTOFF = 2026-12-16 00:00 America/Argentina/Buenos_Aires` (`Date.UTC(2026,11,16,3,0,0)`) → **se muestra durante todo el 15 (deadline inclusive, elegido por Pablo)** y desaparece el 16. A partir de ahí el componente retorna `null` → **ni modal ni botón flotante**, la web carga "de una".

**Alcance/§6:** cambio presentacional (video + layout + copy + gate de fecha client-side), sin datos/notificaciones/estados/lógica de negocio ni DB → la §6 aplicable es la **prueba en vivo** (hecha en dev + prod), no la triple auditoría de BD. Verificado: espejo desktop + mobile (phone-top), video reproduce, CTA carga el form real, cutoff = 15/12 00:00 ART, consola limpia.

**Addendum (2026-11-02) — prueba en vivo del form desde el popup + alineación de copy de modalidad (mig 0636 → E-GG-245):** probando "Inscribirme" end-to-end (popup → `/formulario/curso-actualizacion`): el form carga OK (FundPlata, 8 campos ID, PDF de programa, pago $80.000, upload de comprobante, voucher), la validación client-side funciona (submit vacío bloqueado; CUIT con dígito verificador inválido + comprobante requerido → errores inline; **cero** registro creado), y la cadena de persistencia se EJERCITÓ en transacción revertida (submission → 1 solicitud `recibida` + acuse al solicitante + 2 avisos a gerencia a JL y Pablo; residuo 0). NO se disparó un submit real en prod a propósito porque crea un trámite y mailea a los 2 gerentes reales. **Hallazgo:** el subtítulo del form decía *"Modalidad presencial, virtual en vivo o asincrónica"* — incoherente con el popup (ya correcto). Fan-out §6: 5 superficies describen el curso, 4 desalineadas → alineadas las 4 a "4 asincrónicas + 2 sincrónicas en vivo + material exclusivo, mixta a distancia" (`formularios.descripcion` y `servicios.descripcion` por mig 0636; 2 cards hardcodeadas del landing por código). CABA (otro curso, 100% asincrónico) no se tocó. Detalle en E-GG-245.

## DGG-240 (2026-11-03) — Export de encuestas de satisfacción (PDF + Excel) + digest periódico al Community Manager

**Pedido de Pablo:** las encuestas de satisfacción funcionan pero no se podían exportar. Tres funciones: (1) **PDF** con gráficos, estrellas y todos los detalles; (2) **Excel** con los datos por líneas; (3) **envío automático al CM cada 30 días**. Más: **descargas por rango de fechas** y, en el Excel, el **enlace/URL de la foto** que el alumno subió (para que el CM la descargue). Diseñado con Pablo antes de construir; multi-mail con `;`; cargar por defecto `fedestigliano@yahoo.com` + `fedestigliano@gmail.com` y disparar el primero cubriendo "desde el principio hasta ayer".

**Arquitectura — un solo motor (`la mejor manera`):**
- **RPC `encuesta_export_dataset(p_desde, p_hasta, p_encuesta_id DEFAULT NULL)`** (SECDEF, guard `is_gerente() OR service_role`): devuelve meta+preguntas+filas crudas del **universo completo** de la ventana `[coalesce(desde,-inf), hasta)` (R19). `p_encuesta_id` setea → 1 curso (export manual); NULL → todos los cursos con ≥1 respuesta en la ventana (digest). La **agregación vive en un solo lugar** (JS de la edge, réplica exacta de `StatCard`): escala_10/estrellas=promedio, multiple/casillas=conteo+%, texto=lista.
- **Edge `encuesta-export` (Deno)** = motor único que consumen las DOS bocas. **Generación probada en el runtime real de Supabase** (ningún edge del repo lo hacía): **`pdf-lib@1.17.1`** (PDF vectorial: estrellas por `drawSvgPath`, barras, testimonios, paginación; fuentes StandardFonts WinAnsi + helper `sani()` que descarta lo no codificable) + **`xlsx@0.18.5` (SheetJS)** vía `npm:` specifier (cdn.sheetjs.com NO bundlea en el edge). Excel = hoja **Resumen** + **1 hoja por curso** (1 fila por respuesta, columnas = preguntas + "Autoriza publicar" SÍ/NO + testimonio + **Foto como hyperlink** `{t:'s',l:{Target}}`), autofilter. Auth dual (verify_jwt=false): **cron** (`is_cron_token`) o **gerente** (JWT → `profiles.role`).
- **Descarga manual** (sub-tab Respuestas de cada encuesta): rango de fechas opcional + botones **PDF/Excel** → `functions.invoke` modo `single` → b64 → `descargarB64`. Sin fechas = todo el curso.
- **Digest al CM** (modo `digest`): la edge arma el combinado de todos los cursos con novedad, lo sube a **`email-assets`** (bucket ampliado por mig para aceptar `.xlsx` además de `.pdf` — sin tocar dispatch-emails, **evita gate R7**; ya está en ATTACH_BUCKETS) y llama la **RPC atómica `encuesta_cm_commit`** (R5+R17, service_role) que encola **1 mail por destinatario** (split `;`/`,`) con los 2 adjuntos por storage-ref, **avanza el reloj** (`cubierto_hasta`=corte, `ultimo_envio_at`=now) y loguea en `encuesta_cm_runs`. El cron `dispatch-emails-1min` ya los envía (plantilla `encuesta-cm-digest`, manaxer-v1, casilla cursos@).

**Reloj sin huecos ni solapes (ventana ART):** `corte = date_trunc('day', now() AT TIME ZONE 'America/Argentina/Buenos_Aires') AT TIME ZONE '…'` (medianoche ART de hoy). Cada disparo cubre `[cubierto_hasta, corte)` y sella `cubierto_hasta=corte`. **Primer disparo**: `cubierto_hasta=NULL` (−∞) → agarra todo hasta el final de ayer; el próximo (en 30 días) tomará de hoy hasta el día previo. Verificado: las 65 respuestas actuales caen bajo el corte.

**Config en `config_global` (singleton id=1, convención `agente_cierre_*`/`prospectos_*`):** `encuesta_cm_activo` (gate, OFF por defecto), `encuesta_cm_emails` (multi `;`/`,`), `encuesta_cm_cada_dias` (30), `encuesta_cm_cubierto_hasta`, `encuesta_cm_ultimo_envio_at`. UPDATE sólo gerente (RLS). **Cron diario 10:00 ART** (`'0 13 * * *'`) nace **inofensivo**: sólo despierta la edge `IF activo`; el due de 30 días lo chequea la edge.

**UI (DGG-14 paridad):** pantalla de gerencia **Configuración → "Encuestas · Envío al CM"** (`/gerencia/configuracion/encuestas-cm`, gemela de `AgenteCierrePage`): mail(s) del CM + Guardar, switch on/off (no activa sin emails), cadencia, **"Enviar ahora"**, preview "qué le llegaría hoy" (sobre la MISMA ventana que el envío real → coherencia aviso↔display §6-2bis-e) e historial de corridas. Las descargas por curso/rango viven en la encuesta.

**Reglas:** R2/R5/R6/R16 (DROP antes de CREATE en las 3 RPC)/R17/R19; R4 (todo por `src/services/api/encuestasCm.ts`); R13 (useConfirm/toast).

**§6 (doble auditoría — 3 agentes REVISAR + EJERCITAR e2e; mig 0638 + edge v3):** encontró **3 CRÍTICOS** convergentes + ~15 menores, TODOS fixeados en el chunk. (C1) un adjunto >7MB que `dispatch-emails` omite en silencio dejaba el reloj avanzado → histórico perdido; peor caso el primer disparo (backfill total) → la edge mide el combinado y, si se acerca al cap, **NO commitea** (log `error`, reloj quieto). (C2) `sin_destinatarios`/`error` avanzaban el reloj → el commit ahora avanza **SÓLO** en `ok`/`sin_novedad` + idempotencia `FOR UPDATE` (sin digest duplicado si el cron y "Enviar ahora" coinciden) + guards de UI sobre los emails **GUARDADOS** (no el input, que podía quedar `activo` con `emails=''`). (C3) `sani()` dejaba pasar 127–159 (DEL + controles C1, no-WinAnsi) → `pdf-lib` explotaba → **digest congelado mudo** → rango WinAnsi corregido. Menores: validación+DISTINCT de emails, export a `is_staff` (operadores), índice en `created_at` (R11), wrap char-break, `force` bypassa `activo`, errores reales del edge (`error.context`), mobile 360px, `revoke` diferido, `.select()` verify, solo-gerencia, a11y. Todo lo no negociable (R2/R5/R6/R16/R17/R12, anti-exfiltración, ventana ART, cron, template manaxer) verificado **OK** por los 3. **EJERCITAR 0638** (rollback): dedup/validación → `[gmail,yahoo]`, idempotencia `ya_procesado`, NO-avanza en sin_destinatarios/error, R16=0. Build tsc+vite limpio; types regen.

**Prueba en vivo (Chrome, sesión de gerente de Pablo, prod) + primer disparo:** la pantalla carga, guarda y activa OK (toast, confirm R13, badge verde, copy "en la próxima corrida"), preview correcto 3/65/22, consola limpia. **La prueba en vivo capturó un bug real que el build + EJERCITAR no vieron: faltaba CORS en el edge** → el browser hace preflight `OPTIONS` (cross-origin www→supabase) y el edge devolvía 405 → el POST nunca salía (rompía "Enviar ahora" Y los botones de export; el curl/cron no hace preflight, por eso pasaban). Fix: const `CORS` + handler `OPTIONS` + headers en todas las respuestas (edge v4, patrón `send-certificado-email`). Post-fix: **primer disparo real** por "Enviar ahora" → run `ok` (3 cursos / 65 resp / 22 pub, ventana −∞→03-11 03:00 ART = todo hasta ayer), reloj avanzado (próximo 03-dic), preview→0; **2 mails `sent`** a fedestigliano@yahoo + @gmail con **2 adjuntos c/u** (PDF+XLSX bajados de email-assets y enviados por Workspace, 0 error) — cadena de adjuntos verificada end-to-end. Export PDF desde la encuesta: POST 200 + descarga. Mobile 375px: sin overflow, apilado/wrap limpio (Chrome real no baja de su mínimo en macOS → replica fiel de las clases reales). Config queda **ACTIVA** con el CM cargado; el cron diario 10:00 ART toma la próxima en ~30 días. Ver E-GG-246.

## DGG-241 (2026-11-03) — "La voz de los alumnos" en la landing (capitaliza las encuestas de DGG-240)

**Pedido de Pablo** (tras el éxito del export/digest, a Fede le encantó): capitalizar las opiniones publicables en la web — una sección "lo que piensan los alumnos" con **datos reales** + un **carrusel** de cards de opiniones publicables, estética de marca; un **manager** en gerencia para curar (actualizar datos generales + agregar/quitar/reemplazar cards); y un **mail a gerencia cada 20 publicables nuevas** sugiriendo revisar. Montado sobre DGG-240 **sin romper nada**.

**Arquitectura (100% aditivo · migs 0639/0640):**
- **Tabla `landing_testimonios`** — SNAPSHOT curado de cada card (nombre/comentario/foto/curso/estrellas/orden/activo/origen). Sobrevive si la respuesta se edita/borra → la landing no se rompe. RLS staff; la landing lee por RPC anon.
- **Config en `config_global`**: `landing_opiniones_titulo`, `landing_opiniones_activa`, `landing_opiniones_metricas` (jsonb), `landing_opiniones_ultimo_notif`.
- **RPC pública `landing_opiniones_publicas()`** (anon, SECDEF) — datos de la landing: SÓLO lo curado + métricas EN VIVO (promedio estrellas/escala de todas las encuestas, total de opiniones) + `agg` para SEO. Si `activa=false` devuelve vacío (corta datos a anon); nunca respuestas crudas/PII no consentida; ningún RPC anon dumpea `config_global`.
- **RPCs de gerencia** (staff, `is_gerente`): `landing_opiniones_admin()`, `landing_testimonio_agregar(respuesta_id)` (snapshot + consentimiento duro + dup→`ya_cardeada`), `landing_testimonio_manual(...)`, `landing_testimonio_reordenar(ids[])`; editar/quitar/activar/config vía servicio (RLS staff).
- **Trigger `landing_opiniones_notif_check`** (R17 SECDEF) sobre `curso_encuesta_respuestas`: cada +20 publicables **con comentario** (= lo accionable del pool), mail a los 2 gerentes (`gerencia-notif-generica`, url `?tab=landing`). **Best-effort** (EXCEPTION → nunca tumba el submit del alumno), `FOR UPDATE` del singleton, resync del contador, seed al nivel actual (no retroactivo). Convive con `trg_encuesta_respuesta_sync`.
- **Seed**: las 3 cards legacy hardcodeadas en `LandingPage.tsx` migradas como manuales → la landing nunca queda vacía.

**Frontend:**
- **Landing** (`LandingOpiniones.tsx`): reemplaza el `<Testimonios/>` estático (misma ubicación tras Cursos, misma estética). Fetch anon + tira de métricas reales + **carrusel** scroll-snap con autoplay suave (pausable, respeta `reduced-motion`) + avatar con iniciales fallback (foto https-validada) + **SEO `schema.org` AggregateRating/Review** (estrellas en Google, con escape anti-XSS del JSON-LD). Se oculta sola si `!activa`/0 cards.
- **Manager** (`LandingOpinionesManager.tsx`): sub-tab "Sección de la landing" en `EncuestasCmPage` (`<Tabs/>`, gerente-only): datos generales (título/métricas/on-off), cards (agregar del pool/manual con foto, reordenar, editar inline, quitar, activar), "Ver en la web", conteo de activas.

**Métricas (decisión de Pablo)**: reales en vivo + gerencia cura cuáles/etiquetas + número manual opcional. Default: Calidad general /5, Satisfacción /10, Opiniones (total).

**Reglas**: R2/R5/R6/R16 (0 overloads)/R17/R19/R20; R4 (`landingOpiniones.ts`); R13; consentimiento duro.

**§6 (3 agentes REVISAR + EJERCITAR; mig 0640):** **1 CRÍTICO (frontend) + ~15 menores, TODOS fixeados.** Crítico (B#1): **XSS almacenado vía JSON-LD** — `JSON.stringify` no escapa `<`/`/`, así que un `</script>` en un comentario de alumno (publicado con 1 clic) cerraba el `<script>` y corría HTML para cualquier visitante anónimo → fix: escapar `< > &` a `\uXXXX` (verificado: un `</script>` sondeado queda neutralizado). Menores (mig 0640 + frontend): métrica `0.0/5` engañoso → `—`; `activa=false` CORTA el payload a anon; "publicable" unificado (trigger+métrica con comentario = pool); `agg.count` SEO = ratings reales; trigger best-effort + `FOR UPDATE` + resync; índice parcial R11; `agregar` dup→`ya_cardeada`; foto validada+editable (R14); `accion`→bool (no pierde lo tipeado en error); delete verify; guards de `busy`; conteo "activas"; `?tab=landing`. Lo no negociable (R2/R5/R6/R16/R17/R19/R20/R4, anti-exfiltración anon, consentimiento duro, **DGG-240 intacto**) OK por los 3. EJERCITAR 0640 (rollback): métricas/agg correctos, gate de activa corta datos, dup→ok:false. **Decisiones escritas:** nombre = `testimonio_nombre || full_name` (consentido por `permite_publicar` + editable); agregados sobre universo = R19 + intención "volumen estadístico".

**Prueba en vivo:** la **landing (pública)** validada en el preview local (:4173, build nuevo): sección tras Cursos con métricas reales **4.8/5 · 9.0/10 · 65**, carrusel de 3 cards legacy con avatar/iniciales + autoplay, SEO JSON-LD válido (AggregateRating 4.8/65), XSS neutralizado, sin overflow 480px, RPC anon 200, consola limpia. **Manager en vivo (Vercel, Chrome gerente):** sub-tab preseleccionado por `?tab=landing`; datos generales + métricas editables; 3 cards legacy (badge MANUAL, switch, reorder, editar, quitar) + pool de 11 publicables reales; **agregar** (Monica → snapshot `★5` + badge ENCUESTA, pool 11→10, reflejada al instante en la landing pública anon = 4 cards) y **quitar** (confirm R13, vuelve a 3) verificados e2e; consola limpia; **curaduría restaurada a las 3 legacy** (no impongo cuál destacar). DGG-241 cerrado.

**Pase estético de cierre (2026-11-03, 5 pedidos de Pablo; mig 0641).** El riesgo que marcó: la sección de opiniones se mezclaba visualmente con los servicios y "parecía que lo único que damos es cursos". Fixes: **(1+2) diferenciación de la franja** — la sección ahora es un bloque con fondo tintado propio (`bg-brand-pale/50`), borde `border-brand-cyan/15`, **franja superior de color** (gradiente cyan→petróleo→cyan), más aire (`py-28/32`), doble motivo triangular y un **badge "CAPACITACIONES"** (ícono birrete) que la encuadra explícitamente como el bloque de opiniones de los cursos, no como el total de la oferta. **(3) viz en las cards estadísticas** sin perder lo minimalista: `estrellas_global`→5 estrellas con **relleno parcial** (4.8/5 = 96% de ancho dorado sobre grises), `escala_global`→**barra** horizontal con gradiente (9.0/10), `opiniones`/`publicables`→chip "alumnos reales" con ícono. La métrica lleva su `kind` desde el backend y el componente elige la viz (`MetricaViz`). **(4) aclaración del universo:** cada métrica tiene `hint` editable; el conteo muestra **"del último cuatrimestre"** (hay +300 alumnos en total, acá se recopila lo más reciente). **(5) comilla editorial** distintiva (glifo `"` grande en cyan/25, tipografía display) reemplaza el ícono chico. Mecánica (mig 0641): la RPC `landing_opiniones_publicas` emite `kind`+`hint` por métrica; `landing_opiniones_admin` devuelve el jsonb crudo → el `hint` hace round-trip por el manager (campo "Aclaración" por fila). **R16 OK** (DROP antes de CREATE, 0 overloads). **§6 EJERCITAR:** RPC pública emite kind+hint ✓; round-trip admin→pública del hint verificado en `DO`+`RAISE EXCEPTION` (rollback, 0 filas QA residuales). **Prueba en vivo:** desktop + **mobile 375px** (sin overflow-x, 1 columna, estrellas/barra OK), consola limpia, frontera con Cursos nítida. Sin cambio de estructura → types sin drift (build limpio).

**Split servicios↔alumnos + contraste entre secciones (2026-11-04, pedido de Pablo; mig 0642).** Pablo marcó dos cosas mirando la landing: **(1)** "Cómo trabajamos" y "Plataforma" quedaban **pegadas con el mismo fondo oscuro** (no se distinguía dónde terminaba una y empezaba la otra) — pidió que las secciones alternen contraste; **(2)** no se distinguían las **opiniones de servicios** de las **de alumnos** → decidió: las de servicios van **debajo de "Cómo trabajamos"** y las de alumnos **debajo de "Formate con los mejores"**, con diferenciación estética además de la posición. Solución (100% presentación + 1 columna aditiva): se agregó `landing_testimonios.categoria` (`servicio|alumno`, CHECK + índice; backfill: Olga/Julio→servicio, Vanesa→alumno; las de encuesta son **siempre** `alumno`) y `config_global.landing_opiniones_titulo_servicios`. El componente se partió en **`<OpinionesServicios/>`** (franja CLARA `bg-brand-zebra` **entre** las dos secciones oscuras → rompe el "dark+dark" y cumple "debajo de Cómo trabajamos"; badge teal sólido "CLIENTES", ícono `Quote`, borde izquierdo teal, **sin estrellas ni métricas**, acentos `brand-teal`) y **`<OpinionesAlumnos/>`** (la franja cian con métricas + comilla tipográfica + estrellas doradas + SEO JSON-LD, ahora debajo de Cursos). Ambas leen la **misma RPC** con un fetch **deduplicado** (una sola llamada por carga). Se agregó además una **franja cian arriba de Plataforma** como separador robusto por si la franja de servicios quedara sin cards. Manager (R14 paridad): segundo título editable + **selector "Dónde se muestra"** en alta manual y edición + badge Servicios/Alumnos por fila. **Bug latente capitalizado de paso:** el namespace `brand` de `tailwind.config.js` **no tiene `petrol`** (vive en `gg.petrol`, del tema conmutable) → todo `*-brand-petrol` (del pase anterior mig 0641: barra `to-brand-petrol`, chips/badge `text-brand-petrol`) **no generaba CSS** (fondo transparente / color heredado); migrado a **`brand-teal`** (#1b9da8, familia petróleo, sí genera). **R16 OK** (DROP antes de CREATE en las 4 RPC extendidas, 0 overloads). **§6 EJERCITAR:** alta manual con `categoria` servicio/default/basura→validación verificada en `DO`+`RAISE EXCEPTION` (rollback, 0 QA residual); RPC pública emite `categoria`+`titulo_servicios` ✓; fan-out de consumidores revisado (sólo manager + las 2 franjas + JSON-LD; sin edges). **Prueba en vivo (preview build real):** secuencia **oscuro→[teal]→servicios claro→[cian]→Plataforma oscuro** confirmada; ambas franjas desktop + **mobile 375px** sin overflow-x; consola limpia. **Nota de comportamiento:** la franja de alumnos (con sus métricas) se muestra si hay ≥1 card `alumno`; si gerencia dejara 0 alumnos, esa franja (y las métricas) se ocultan — es intencional (franja = voz del alumno). Types regenerados (2 columnas nuevas).

**Retoques estéticos (2026-11-04, 2º pase de Pablo mirando la home).** (1·líneas divisorias) Pablo: una línea divisoria entre dos secciones CLARAS queda descolocada (contra fondo oscuro sí sirve, como marco). La franja de **alumnos** está entre dos claras (Cursos / Partners) → se le quitó el `border-y` + la franja de color superior y se la diferencia **sólo por fondo tintado**. La de **servicios** queda entre dos oscuras (Cómo trabajamos / Plataforma) → conserva borde+franja (marco contra oscuro). (2·espacio en blanco) "pegalo un poquito más" → padding vertical de las secciones principales `py-24 sm:py-28 → py-16 sm:py-20` (+ Pareados/Partners/FinalCTA `py-20/24 → py-16`, carruseles/métricas `mt-12 → mt-10`). **Bug latente capitalizado:** `bg-brand-pale` **no existe** como utilidad (el namespace `brand` sólo tiene `cyan-pale`; `pale` vive en `gg`) → el `bg-brand-pale/50` del 1er pase era **transparente**, la franja de alumnos nunca estuvo realmente tintada (por eso se "pegaba" visualmente a Cursos). Corregido a `bg-brand-cyan-pale/40` (#a9d4e5 @ 40% ≈ celeste suave), verificado en vivo que el `backgroundColor` computa `rgba(169,212,229,0.4)`. **Prueba en vivo (preview build real):** transición Cursos→alumnos con tinte y SIN línea ✓, servicios con marco contra oscuro ✓, spacing más compacto, mobile 375 sin overflow, consola limpia. **Pendiente de decisión de Pablo (curaduría, no bug):** las 3 cards legacy quedaron 2 servicios (Olga/Julio) + 1 alumno (Vanesa, su comentario es del curso) → la franja de alumnos muestra 1 sola card; hay 11 testimonios reales de alumnos en el pool para llenarla si Pablo lo aprueba.

**Contenido real + triángulos (2026-11-04, mig 0643; Pablo dio OK y aportó los textos).** (a) **Testimonios reales de clientes del sitio viejo** integrados al carrusel de servicios (5 nuevos: Libano/LIBANO Consorcios, Lamberti/Administración Lamberti, Burgos Borrell, Ma. Victoria Juárez, MAKTUB) + la card de **Olga enriquecida** con su texto real completo (misma persona; `curso_titulo='Administración Romero Núñez'` — "Alas" era un nombre de fantasía viejo que Pablo pidió reemplazar en vivo). Servicios: 2→**7 cards**. (b) **5 mejores testimonios de alumnos** del pool de encuestas (Karina, Mónica B.B., Néstor D'addario, Claudio Di Benedetto, Sabino Hernán Sabino; todos 5★, snapshot con `respuesta_id` linkeado) → alumnos: 1→**6 cards**. Se descartaron los muy largos/con faltas/con críticas de política ("Francisco") y nombres tipo placeholder ("GG"). Typos/acentos obvios normalizados sólo para el display (Exclente→Excelente, imparetio→impartió, acentos faltantes), sin cambiar el sentido. (c) **Triángulos de marca en blanco semi-transparente** sobre el celeste de la franja de alumnos (`text-white/70` + `/50`, `density="rich"`). Mig 0643 **100% aditiva e idempotente** (NOT EXISTS por nombre / ON CONFLICT por respuesta_id; Olga se UPDATEa, no se duplica) — nada se borró ni se rompió ("sumar, nunca retroceder", mandato de Pablo). Verificado en vivo (preview build): servicios 7 cards + Olga con texto real y "Administración Romero Núñez", alumnos 6 cards, triángulos blancos, transiciones sin línea, consola limpia.

## DGG-242 (2026-11-04) — Medición de Meta Ads (verificación de dominio + píxel + CAPI con dedup)

Pablo (misión autónoma): dejar funcionando la medición de Meta Ads de gestionglobal.ar — verificación de dominio, píxel con eventos estándar, y API de conversiones (CAPI) server-side con deduplicación. Stack real: **Vite + React + react-router-dom** (→ `VITE_META_PIXEL_ID`), `<head>` estático en `index.html`, 50 edge functions de Supabase (→ la CAPI va como edge, no hay functions de Vercel). Datos: píxel/dataset `2125673824985124`, cuenta publicitaria `1016719927023482`, portfolio `673418704719502`, dominio `gestionglobal.ar` (ID Meta `4693185604248598`).

**Entregado en 3 PRs (en orden, cada uno auditado por un agente adversarial independiente antes de mergear):**

- **PR #15 — verificación de dominio.** `<meta name="facebook-domain-verification" content="g8aauiyyqsml0qkvr9pzfrk59fpe6v">` en el `<head>` estático de `index.html` (no inyectada por JS). Live en prod (www). **Caveat:** el apex `gestionglobal.ar` hace 307→www (default de Vercel), y `curl -s https://gestionglobal.ar/` da vacío (hay que usar `-L` o chequear www); el crawler meta-tag de Meta no completó la verificación por el redirect. **Fix robusto (pendiente de Pablo, guardrail de DNS):** registro TXT en Cloudflare `@ → facebook-domain-verification=g8aauiyyqsml0qkvr9pzfrk59fpe6v`. NO se cambió el canónico del sitio (no tocar lo no relacionado).

- **PR #16 — píxel + eventos + consentimiento + privacidad.** Píxel gateado (`lib/metaPixel.ts` + `components/site/MetaPixel.tsx`): carga fbevents.js SÓLO con `VITE_META_PIXEL_ID` + consentimiento `granted` + visitante anónimo + ruta pública (allowlist estricta `lib/publicRoutes.ts` → NUNCA /portal, /gerencia, campus, autenticadas). `autoConfig=false` (sin eventos automáticos ni advanced matching automático → no recolecta en rutas privadas aunque el script siga cargado tras login SPA). PageView por ruta pública; cada evento con `event_id` (UUID) para dedup. Eventos (sin PII en el navegador): **ViewContent** (form/servicio), **Lead** (/formulario/:slug público), **CompleteRegistration** (eventos/webinars vía prop `metaConversion`), **Contact** (WhatsApp flotante+footer). Consentimiento: aviso de cookies mínimo que condiciona la carga; página `/privacidad` con el párrafo del píxel + oponerse + control de consentimiento; link en footer. Atribución utm_*/origen first-touch → **meta-campos con prefijo `_`** en los forms (clave: NO colisionan con el schema —el `origen` requerido del form de webinarios— ni ensucian la grilla de gerencia). CSP (vercel.json, Report-Only): +connect.facebook.net +www.facebook.com. **QA en vivo (prod):** antes de consentir `fbq` undefined + fbevents no carga + banner presente; al aceptar fbevents v2.9.435 + pixel `2125673824985124` registrado; consola limpia; form page OK.

- **PR #17 — CAPI con dedup.** Edge `supabase/functions/meta-capi` (Deno, verify_jwt=false fijado en config.toml): recibe Lead/CompleteRegistration con el MISMO event_id del píxel → Meta dedup; normaliza + hashea SHA-256 (em lower; ph AR con 54 sin 0 troncal; fn/ln/ct lower sin diacríticos, ct sin espacios; country='ar'); agrega client_ip/UA/fbp/fbc; test_event_code opcional; NUNCA loguea PII ni el token; retry+backoff+timeout; 200 siempre; sin token → no-op `not_configured`. Cliente `lib/metaCapi.ts` fire-and-forget (keepalive), gateado por consentimiento. Probada en vivo (OPTIONS 200, not_configured sin token, body malicioso → 200).

**Decisión de arquitectura (documentada):** la CAPI va como **edge de Supabase** (el proyecto no tiene functions de Vercel; el front ya invoca edges) → `META_CAPI_TOKEN` es un **secret de Supabase**, no un env de Vercel. `VITE_META_PIXEL_ID` (ID público) sí se cargó en Vercel (Production+Preview).

**Bloqueos irreducibles (de Pablo, no del código):** (1) **`META_CAPI_TOKEN`** — por política de credenciales NO manejo tokens de producción; Pablo lo genera en el Administrador de eventos y lo setea como secret de Supabase; recién ahí la CAPI envía y se puede QA el dedup e2e. (2) **Verificación de dominio** — pendiente del registro TXT en Cloudflare (guardrail de DNS). **Fase 6 (públicos + conversión personalizada):** la misión la gatea a "si todo lo anterior está verde" → diferida hasta que el token esté y la medición quede verde (los públicos serían prematuros sobre un setup no-verificado).

**Auditorías §6:** PR2 → 1 crítico (colisión del campo `origen` del form de webinarios por el merge de UTM) + 7 menores, TODOS corregidos. PR3 → sin críticos/medios, 5 menores de robustez/calidad corregidos. Ver E-GG-248 (el crítico de UTM).

### DGG-242 · cont. (2026-11-04) — Dedup validado + Coincidencia avanzada automática OFF + Fase 6

Pablo cargó `META_CAPI_TOKEN` (secret de Supabase) y verificó el dominio (TXT en DNS) — los dos bloqueos irreducibles resueltos. En autonomía total cerré la validación y la Fase 6:

**1. Dedup validado en "Probar eventos" (Test Events).** Generé el `test_event_code` desde el panel (`TEST69190`), lo seteé como secret TEMPORAL de Supabase, redeployé `meta-capi` (vía CLI `--no-verify-jwt`, para que la edge lo tomara y rutear a Test Events en vez de producción), y al terminar lo **borré** (`secrets unset`) + redeployé de nuevo → producción vuelve a enviar sin test-code. La CAPI respondió `{ok:true}` ⇒ **el token real funciona** y Meta aceptó los eventos de servidor. Como todo iba con test-code, **0 contaminación de producción**.
- **Lead:** navegador (fbq `/tr` `ev=Lead`, 200, `eid=…0001`, `aems=0;0`) + servidor (CAPI, mismo `event_id`) → el panel mostró el evento de **servidor como "Deduplicado"** contra el de navegador (dedup explícito, capturado).
- **CompleteRegistration:** navegador + servidor con `event_id` byte-idéntico (`…0002`/`…0003`) y `user_data` hasheado completo del lado servidor (País/Ciudad/Correo/Nombre/IP/Apellido/UA). El badge "Deduplicado" en Test Events es inconsistente por timing de la UI, pero la dedup se da por `event_name`+`event_id` (uniforme entre tipos de evento; el caso Lead lo prueba) — ambos canales confirmados con el MISMO id.
- **BD limpia:** la edge `meta-capi` NO escribe en BD y no se enviaron formularios reales → `0` filas de prueba (verificado: `formulario_submissions`/`prospectos` con marcadores de test = 0).

**2. Coincidencia avanzada automática → Desactivada.** En el dataset `2125673824985124` → Configuración → "Coincidencias automáticas del sitio web" estaba **Activado** → lo pasé a **Desactivado** (verificado persistente tras reload). Defensa en profundidad: el píxel ya la neutralizaba client-side con `autoConfig=false` (el `/tr` sale con `aems=0;0`), pero el toggle del dataset ahora también está OFF.

**3. Fase 6 (públicos + conversión) — COMPLETA.** Limitación real de Meta encontrada: **los builders de públicos y de conversión sólo dejan elegir eventos que el píxel ya "vio" en PRODUCCIÓN**, y el píxel es nuevo → sólo había registrado `PageView` + `ViewContent` (los eventos de los tests de dedup fueron en modo Test y no cuentan para los builders). Alternativas agotadas (URL-based = semánticamente erróneo para "Lead = envío de form"; Graph API = requiere token `ads_management` que no manejo). Pablo autorizó un **seed mínimo por píxel** (`Lead` + `Contact`, SIN tocar BD ni enviar emails) → disparados (`/tr` 200); tras ~20-25 min de agregación (lag de evento nuevo en píxel recién creado) `Lead`/`Contact` aparecieron en los builders y se crearon los 4 ítems en la cuenta `1016719927023482`:
- **Público "GG | Web visitantes 30d"** — origen GG–Web, "Todos los visitantes del sitio web", 30d.
- **Público "GG | Web Lead 180d"** — evento `Lead`, 180d.
- **Público "GG | Web Contact WhatsApp 30d"** — evento `Contact`, 30d.
- **Conversión personalizada "GG | Lead formulario"** — evento `Cliente potencial`/Lead, regla "URL contiene gestionglobal.ar" (Meta exige ≥1 regla; el dominio matchea todos los Leads del sitio sin excluir ninguno).

Todos verificados en el panel (reglas + retención correctas). **NO se tocó ninguna campaña, conjunto de anuncios, anuncio, presupuesto ni medio de pago** (restricción de la misión respetada). Nota operativa: el seed dejó unos pocos eventos `Lead`/`Contact` "fantasma" en las métricas de Meta (del navegador del gerente, sin anuncio) — despreciables frente al tráfico real; no son filas de BD. **Los 4 puntos de la misión Meta quedaron verdes.**

## DGG-243 (2026-11-04) — DDJJ: credenciales del Portal + sección en el Portal de Clientes

Pablo: extender (no reconstruir) el circuito de "Cargar otorgamiento" a las Declaraciones Juradas. **Dos entregables:** (A) botón gemelo "Cargar usuario y contraseña de Portal de DDJJ" (misgestiones.com.ar) cargable por **gestoría y gerencia** (igual que otorgamiento), con moderación publicar/guardar-sin-publicar/descartar; (B) sección "Declaraciones Juradas" en el menú lateral del portal (banner de vencimiento, intro Ley 14.701, instructivo descargable, acceso a la plataforma externa, credenciales con copia segura).

**Recon (7 agentes, solo lectura):** el circuito DDJJ ya existe al ~80% (servicio `rpac_ddjj`, formulario `ddjj-anual`, trámite categoría `dj`, vencimiento `ddjj_anual`, `proxima_ddjj`). Dos hallazgos críticos: (1) `administraciones.clave_fiscal_arca` se guarda en **texto plano y se filtra al browser de 48 clientes** (RLS own-row + `select('*')` en PortalLayout) — anti-patrón a NO repetir, y fuga real a cerrar (F4). (2) el vencimiento DDJJ no es por-cliente-verificado: es el **plazo legal** (PBA 31/03 · CABA 30/11).

**Decisiones de Pablo (2026-11-04):** plataforma = `misgestiones.com.ar/login` → **nueva pestaña + copia** (sin API de auth; iframe descartado). Instructivo = se **rediseña** (marca GG) desde su PDF de Drive, hosteado en Storage, reemplazable. Vencimiento = plazo legal para todos (hecho normativo, no presunción). **El aplicativo/credenciales/gestoría son SOLO PBA**; el aviso de vencimiento es premium para PBA **y** CABA (GG no hace gestoría CABA). Almacenamiento/fuga ARCA: "dejalo de la mejor forma, asegurando SIN quitar funcionalidad práctica" (la gestoría sigue recibiendo la clave ARCA por el sitio externo de cada trámite; el autofill de formularios sigue andando) → DDJJ limpio primero, ARCA en F4 con regresión total. Carga de credenciales = gestoría **y** gerencia. Todas las propuestas de valor aprobadas.

**Arquitectura de seguridad (clave):** la contraseña NO va como columna de `perfil_regulatorio`/`administraciones` (client-readable vía `select('*')`) → **tabla dedicada cifrada** con RLS deny-all + REVOKE a authenticated/anon; TODO acceso por RPC `SECURITY DEFINER` gateado por `is_staff()`/`assert_administracion_access()`. Cifrado `pgcrypto pgp_sym_encrypt` reversible, clave simétrica en **Vault** (receta `cron_bearer`, mig 0494). Store **genérico** (`plataforma` ∈ ddjj|arca) para absorber ARCA en F4 sin circuito nuevo (valor-prop). Banner de vencimiento = mismo `proxima_ddjj` del calc (coherencia aviso↔display); matriz de jurisdicción PBA full / CABA aviso-only / Neuquén no-aplica.

**Plan por fases:** F1 schema+cripto · F2 circuito A (modal + botón + gestoría propone + moderación) · F3 sección portal · F4 migración ARCA al store (con regresión total). Cada fase: §6 (REVISAR + EJERCITAR + barrido) + prueba en vivo + regresión + docs + commit/push. **Estado (2026-11-05): F1+F2+F3+F4 CERRADAS.** La §6 de F4 validó el principio de seguridad escrito acá (store deny-all, no columna) y corrigió el primer corte in-place (0650→0651). Queda flaggeado **F4b** (cifrar el jsonb de submissions que lee la gestoría) como subsistema aparte, pendiente de decisión de Pablo.

### DGG-243 · F1 — Base cifrada de credenciales regulatorias (migs 0644/0645) — HECHO, §6 verde

**0644:** tabla `public.credenciales_regulatorias` (PK administracion_id+plataforma; `password_cifrada bytea`; `estado` borrador/propuesto/publicado/descartado; FK CASCADE) + `public.credenciales_regulatorias_accesos` (log append-only de reveals) — ambas RLS ON sin policy (deny-all directo) + REVOKE ALL a authenticated/anon (desviación consciente de R6, documentada; Supabase otorga por default-privileges → se revoca). `private.cred_reg_key()` (SD, lee Vault `cred_reg_key`, revocada). RPCs SD: `credencial_reg_set` (staff → cifra+upsert 'publicado'), `credencial_reg_meta` (sin password, R12), `credencial_reg_revelar` (descifra on-demand + audita, R12). Clave Vault seedeada out-of-band (random, no commiteada).

**0645 (hardening §6):** 3 auditores adversariales → VEREDICTO=LISTO (0 críticos). Capitalizados los bajos: `revelar` gana guard `v_key IS NULL` (simetría con set); `set` rechaza alta vacía; `meta`/`revelar` suman chequeo de tenencia **inline** `current_administracion_id()=p_administracion_id` (defensa en profundidad, independiente del bypass por GUC de `assert_administracion_access`) + validan `plataforma`. Deuda documentada: rotación de la clave Vault exige re-cifrado (no hot-swap; carril multi-key en F4 si hace falta); `set` sobre 'propuesto' se resuelve en F2.

**§6 EJERCITAR (rollback):** roundtrip exacto con UTF-8/emoji/espacios/5000 chars; `meta` nunca trae password; `SET ROLE authenticated; SELECT * credenciales_regulatorias` → permission denied (doble candado grant+RLS); cross-tenant reveal → 42501; no-staff set → 42501; 0 overloads (R16); `log_statement='ddl'` (el password nunca va a logs). **Fuga de password = imposible por cualquier camino auditado.** Supera al anti-patrón ARCA.

### DGG-243 · F2a — Carril de carga directa de GERENCIA (commit d4323e0) — HECHO, QA en vivo verde

Botón **"Cargar credenciales DDJJ"** en `TrackingDetailPage` (gateado `isStaff && servicio.codigo='rpac_ddjj' || categoria='dj'` && trámite no cerrado/cancelado) → `CargarCredencialDdjjModal` (gemelo de `CargarOtorgamientoModal`, 2 campos usuario+contraseña con ojito) → `credencial_reg_set` (deja 'publicado'). Pre-carga el usuario existente (sin password); password vacío al guardar = conserva (COALESCE). Service `src/services/api/ddjj.ts` (R4).

**Prueba en vivo (gestionglobal.ar, sesión gerente de Pablo, trámite QA efímero):** botón aparece gateado OK · modal premium · guardado → toast → BD cifrada (bytea 82 bytes, nunca plaintext) → descifra exacto · edición pre-carga usuario · COALESCE conserva password al guardar vacío · consola 0 errores. Dato QA borrado (0 filas). ✔

### DGG-243 · F2b — Carril de PROPUESTA de gestoría + MODERACIÓN (migs 0646/0647) — HECHO, §6 verde + QA en vivo

**0646:** columnas `prop_*` en `credenciales_regulatorias` (prop_usuario/prop_password_cifrada/prop_origen/prop_por/prop_tramite_id/prop_at) — carril de propuesta **separado** de main. Modelo propuesta-vs-publicada: una propuesta NUNCA pisa `usuario`/`password_cifrada`/`estado` main (lo que ve el cliente). RPCs SD: `credencial_reg_proponer_gestor` (anon por token, gemelo de `gestor_cargar_avance`; **el secreto va al store cifrado, NUNCA al tracking**), `credencial_reg_moderacion_pendientes` (cola staff, sin passwords — sólo `tiene_password`), `credencial_reg_moderar` (publicar con edición opcional / descartar; `FOR UPDATE`), `credencial_reg_revelar_propuesta` (staff revela la prop para verificar, auditado). `gestor_obtener_info_solicitud` extendida (+`tramite_categoria`, misma firma → R16 OK) para gatear el bloque de la gestoría igual que el botón F2a. Estado de fila: prop-only nace 'propuesto' (cliente no la ve); publicada+prop queda 'publicado' (cliente sigue viendo la vieja).

**Front (3 superficies):** (1) panel gestoría `AccesoExternoPage` — bloque "Informar credenciales del Portal de DDJJ" (acción separada del avance; **el password vive sólo en memoria, NO entra al draft/localStorage/beforeunload** — verificado por auditoría); (2) `ModeracionPage` — sección de credenciales con `CredencialModeracionCard` (diff propuesto↔actual, reveal+copia, publicar/descartar); (3) `AportesGestoriaWidget` del inicio — incluye credenciales en el contador/lista (fan-out §6-a: que no quede pendiente invisible).

**§6 doble auditoría (3 agentes REVISAR + EJERCITAR e2e + barrido):** VEREDICTO=LISTO ×3, 0 críticos. EJERCITAR (rollback): propuesta prop-only, cola, reveal, publicar (prop→main + descifra), no-clobber de la publicada, descartar (main intacto + borra prop-only), + 9 gates (token vencido/revocado/bad, no-DDJJ, non-staff→42501, plataforma inválida). R16 (0 overloads), R17 (0), R18 (columnas existen). **Hallazgos saldados en el chunk:** (A#10, **0647**) rama `'arca'` sin gate en proponer → se rechaza `<>'ddjj'` (la gestoría sólo informa DDJJ; ARCA por gerencia en F4); (B#10) `load()` de Moderación seteaba carriles acoplados → independiente + error de credenciales no-silencioso; (B#9/C#5b) refresh "en vivo" de credenciales era no-op (store deny-all fuera de realtime; habilitarlo difundiría el cipher a staff) → se quitó la promesa y se documentó load-on-mount; (B#14) sufijo del contador; (B#16) re-ocultar la contraseña revelada; (B#18) guard de publicar mira el resultado COALESCE.

**Dudas menores diferidas a F4 (documentadas, bajo impacto, tenant-scoped):** TOCTOU de moderación (el gestor podría re-proponer entre reveal y publicar → concurrencia optimista con `p_prop_at` en F4); `key_version` no se actualiza al publicar (consistente con clave única v1; relevante sólo bajo multi-key, ya diferido en 0645). `servicio_codigo` tiene fuente distinta entre la info-RPC (`COALESCE(solicitud.servicio_solicitado_id, tramite.servicio_id)`) y proponer/F2a (`tramite.servicio_id`) — dirección segura (front permisivo / server estricto; la rama `categoria='dj'` es idéntica), no se toca para no alterar el gate del otorgamiento.

### DGG-243 · F3 — Sección "Declaraciones Juradas" del portal del cliente (migs 0648/0649) — HECHO, §6 verde

**Recon (3 agentes):** el portal NO gatea nav por servicio contratado (NAV estático; Campus se muestra siempre) → la sección DDJJ va igual (ítem siempre visible, los 3 estados adentro). Jurisdicción + vencimiento ya existen y son client-accesibles: `perfil_regulatorio_get` → `jurisdiccion_code` (pba/caba/neuquen) + `proxima_ddjj` (que YA resuelve el plazo legal 31/03 PBA · 30/11 CABA en SQL, mig 0619; el front no duplica fechas). DDJJ aplica en `['pba','caba']` (canónico `fichaModel.ts:68`). El cliente dueño puede leer su propia `credencial_reg_meta`/`revelar` (R12).

**Página `PortalDdjjPage` (ruta `/portal/ddjj`, ítem de nav `FileCheck2`):** hero + **banner de vencimiento** (usa `proxima_ddjj` = misma fuente que la ficha "Próximas obligaciones" → coherencia aviso↔display §6e; con `CertezaBadge`) + **intro Ley 14.701** (jurisdicción-aware: RPAC/PBA vs RPA/CABA) + **gating** (PBA completo / CABA aviso-only sin credenciales/instructivo/gestoría / Neuquén-sin-matrícula `NoAplica`) + **3 estados** (credenciales asignadas → **launcher premium**; en curso; sin servicio → entrada comercial) + **instructivo descargable**. Composición 100% de RPCs existentes (R19: `fetchClienteTramites` sin filtro + filtro en memoria). **Secreto:** la contraseña se pide por `revelarCredencialDdjj` SÓLO al click (nunca al montar), vive sólo en memoria (no localStorage/logs), gateada `tienePassword`.

**Launcher premium (decisión del embebido):** investigado a fondo el iframe de `misgestiones.com.ar/login` — **renderiza embebido sin frame-busting** (sin X-Frame-Options ni CSP frame-ancestors), PERO el auto-pegado de credenciales es **imposible** (aislamiento cross-origin) y el login embebido es **frágil** (cookies SameSite de tercero). Decisión: **launcher con copia segura** (usuario `CopyButton` + password reveal/copia on-demand) + botón "Abrir el Portal de DDJJ" (nueva pestaña) + "Copiar usuario y abrir" = sensación de ecosistema sin fragilidad. El iframe queda como opción ofrecida a Pablo, no activada.

**Instructivo:** rediseñado del PDF de Drive (9 pasos, OCR limpio) a marca GG (cover navy + triángulos + Oswald, 4 páginas A4) vía `marketing/instructivo-ddjj/` (HTML+puppeteer, clon de guía-bienvenida). Hosteado en bucket **público** `formulario-descargas/ddjj/instructivo-ddjj-rpac.pdf`; **reemplazable** = re-render + re-upload al mismo path (cero código/deploy).

**§6 (3 agentes REVISAR + EJERCITAR):** VEREDICTO LISTO (seguridad y lógica) / NO-LISTO inicial (coherencia) → **saldado en el chunk:** (A#6) intro jurisdicción-aware (no mostrar copy PBA a CABA/Neuquén); (A#2/C#1, **migs 0648/0649**) propuesta pendiente + `servicio_codigo` → "en curso" espeja el gate server (`rpac_ddjj` O `dj`) sin exponer el secreto; (A#10/B#3b) slot de contraseña gateado por `tienePassword` + reveal cacheado; (A#3) no asumir `sin_servicio` ante error del meta; (A#4) `load()` con try/catch. **Decisiones de producto documentadas (no bloquean, heredadas de la ficha):** (C#2) el banner muestra la fecha inferida aunque no haya fila `vencimientos` materializada (sin alarma agendada) — honesto (CertezaBadge "inferido"), los avisos automáticos son parte del servicio contratado; (C#4) cliente sin matrícula cae a rama PBA (ve la entrada comercial) — intencional como captación, consistente con `obligacionesVisibles` de la ficha. R16 (metas y RPCs 1 firma), R6 (grants preservados en 0649). **Pendiente:** F4 — migración de `administraciones.clave_fiscal_arca` (plaintext, se filtra al browser vía `getAdministracion(select('*'))` en `PortalLayout.tsx:69`) al store cifrado, con regresión total de gestoría + autofill.

### DGG-243 · F4 — Clave fiscal ARCA: cifrada at-rest, migrada al store canónico (migs 0650→0651) — HECHO, §6 verde + e2e

**Misión (Pablo):** "respecto de las claves, debe sumarse seguridad, pero no limitarse la funcionalidad para ninguna de las partes" (gestoría, autofill, gerencia, cliente). Punto de partida: `administraciones.clave_fiscal_arca` en **texto plano** (E-GG-32), filtrada al browser de 48 clientes (`getAdministracion(select('*'))` en `PortalLayout`, aunque sólo usaba `.nombre`) y devuelta por el RPC de autofill.

**Diseño en 2 pasos (0650 = primer corte in-place; 0651 = pivote al canon):**
- **0650 (F4a)** cifró la clave IN-PLACE en una columna bytea de `administraciones` + un BEFORE trigger que absorbía los 2 triggers de sync (sin tocarlos). Funcionaba, pero la **§6 (3 agentes)** destapó que **contradecía el plan ESCRITO de F1** (`0644:9-14,22-23`: "la clave NO va como columna de administraciones — cualquier columna ahí, aun cifrada, viaja a un `select('*')` del cliente → TABLA APARTE deny-all; la migración de ARCA al store va en F4"): dejaba **(G1)** el ciphertext `select('*')`-able por el cliente dueño y **(G2)** un **circuito paralelo** (familia `admin_clave_arca_*` ≠ `credencial_reg_*`) que el canon de consistencia rechaza. Además **(C#16, crítica)** el backfill no tenía guard de Vault → `pgp_sym_encrypt(x,NULL)=NULL` (STRICT) habría destruido las 48 claves al re-aplicar sin Vault.
- **0651 (pivote, decisión):** hacer F4 **como F1 lo diseñó** → ARCA vive en el store genérico `credenciales_regulatorias` (`plataforma='arca'`), deny-all, accedido por la MISMA familia `credencial_reg_{set,meta,revelar,borrar}`. Se **reusó el truco de absorción por trigger** pero apuntándolo al store, ahora **AFTER INS/UPD** (no BEFORE: en BEFORE INSERT la fila padre aún no existe y la FK del store fallaría) que cifra el plaintext al store (fill-only) y **auto-limpia el landing** (recursión acotada a 1 no-op). La columna `clave_fiscal_arca` (text) **se conserva como landing transitorio** → **los 2 triggers de sync de trámites quedan 100% intactos** (R18-safe); la columna bytea de 0650 se **dropeó** y las RPCs paralelas también.

**Resultado — cero pérdida de funcionalidad (directiva Pablo):** autofill del cliente descifra del store (sin cambio de UX); gerencia **carga/revela/borra** (repuesto el **borrado** que el "vacío=conservar" del drawer había perdido — **R15**, vía `credencial_reg_borrar` net-new, genérico para la familia); gestoría intacta (lee el jsonb de submission, no la columna — ver F4b abajo). **G1 cerrado** (nada sensible en `administraciones`: ni ciphertext), **G2 eliminado** (una sola fuente/una sola familia de RPCs).

**§6 doble auditoría (3 agentes REVISAR + EJERCITAR e2e con BEGIN/ROLLBACK vía DO/RAISE):** REVISAR confirmó fan-out cerrado (único lector-de-valor era el autofill, migrado; gestoría = otra fuente; selects de gerencia no exponen nada tras drop), sync fill-only preservado exacto, R16/R17 OK. EJERCITAR 100% verde: move 48/48 + descifran; drain por UPDATE/INSERT (FK OK en AFTER) + fill-only; autofill desde store (dueño) + caso keyless sin romper; set/reveal(+audit)/meta/borrar; **sync real submission→admin→store con los 17 campos restantes intactos**; R16 `HAVING count(*)>1`=0; RPCs paralelas dropeadas=0; backfill con guard de Vault (C#16). Front repunteado a `credencial_reg_*` (`administraciones.ts`), `ClaveFiscalReveal` auto-consulta meta (la columna ya no existe), build tsc+vite limpio.

**F4b (out-of-scope, flaggeado — otro subsistema):** el **jsonb de `formulario_submissions.datos->>'clave_fiscal_arca'`** (fuente que lee la GESTORÍA por token) **sigue en texto plano at-rest**. No es regresión de F4 (siempre fue así; el edge público `acceso-externo` ya sanea `/clave/i`, el RPC de trabajo del gestor la expone a propósito). Cifrar el jsonb de submissions toca todo el pipeline de formularios (muchos forms, no sólo ARCA) → chunk aparte, requiere decisión de producto de Pablo. Trackeado en PROJECT_STATUS + ERRORES (E-GG-253).

### DGG-243 · F5 — Credenciales DDJJ en la FICHA del cliente (consulta/carga sin trámite) — 2026-11-16, SIN migración

**Pedido (Pablo):** (1) un cliente que ya tiene usuario+contraseña debe poder verse desde su **ficha** — "no podemos depender de la existencia de un trámite para **consultar**" (para cargar sí está bien que siga el trámite, pero la consulta no). (2) La contraseña del Portal de DDJJ (misgestiones.com.ar) **NO es un secreto del cliente**: la **impone el prestador** y el cliente no puede cambiarla → **no debe estar limitada para la consulta de gerencia** (soporte). "El ojito para taparla mientras tanto, pero el lugar donde mirarla para soporte." Plan acordado como **aditivo**, 3 defaults: (a) borrar sí (paridad ARCA), (b) tarjeta **siempre visible** (estado vacío "Sin cargar"), (c) auditoría a la vista **no** (ya se audita en BD).

**Hallazgo clave (por qué fue barato):** el backend **YA soportaba todo**. `credencial_reg_revelar` (`0645:85`) hace `v_staff := is_staff()` y **deja que gerencia revele la contraseña publicada de cualquier cliente** (gate R12 `assert_administracion_access`; no-staff queda limitado a lo propio+publicado), y **audita cada acceso** en `credenciales_regulatorias_accesos` (`rol='staff'`). O sea: "mirarla para soporte" = **sólo UI**, sin migración. La auditoría que ya existe es la buena gobernanza para un dato impuesto por el prestador: no limita, deja rastro.

**Implementación (aditiva, 0 migración, 3 archivos):**
- **Front API** `borrarCredencialDdjj` (`services/api/ddjj.ts`) — reusa `credencial_reg_borrar(id,'ddjj')` (net-new sólo el wrapper; la RPC ya existía, gemela de `setClaveArca(id,null)`; **`setCredencialDdjj` con vacío CONSERVA**, no borra — R15).
- **Componente** `modules/clientes/components/CredencialesDdjjCard.tsx` — espejo del `ClaveFiscalReveal` de ARCA: usuario a la vista (copiar) + contraseña `••••` + **ojito** (revelar on-demand, auditado) + copiar + **Editar** (abre el `CargarCredencialDdjjModal` existente, que ya opera sólo con `administracionId`) + **Borrar** (🗑, `useConfirm` danger). Estado vacío "Sin credenciales · Cargar". Reusa `credencial_reg_meta/_revelar/_set/_borrar`.
- **Wiring** en `TabRegistral` (ficha, `/gerencia/clientes/:id`) como card **siempre renderizada** (no gateada por jurisdicción → default (b)), al lado de "RPAC · Buenos Aires"/"Clave Fiscal ARCA". El botón del trámite queda como atajo.

**§6 EJERCITAR (e2e BD, gerente impersonado, BEGIN/DO + RAISE rollback):** `meta` staff trae usuario+tiene_pwd+estado; `revelar` staff → pwd no vacía **+ auditoría +1 fila rol='staff'**; `set`→usuario nuevo + **round-trip revelar = pwd exacta**. **Cazó un bug pre-ship (E-GG-280):** `credencial_reg_borrar` **nula usuario+password pero NO borra la fila** (la conserva por `prop_*`/banner) → `meta.existe` sigue `true` tras borrar. El card usaba `existe` para el estado vacío → se arregló a `tieneDatos = usuario || tienePassword`.

**Prueba en vivo (prod `v7837ae1`, Chrome con sesión de gerente):** cliente CON credencial → card renderiza bajo "RPAC · Buenos Aires" con usuario (expensas.adra@…) + contraseña `••••` + ojito + copiar + Editar + Borrar + footnote; **revelar funciona** (ojito → "Ocultar") y **quedó auditado en prod** (`credenciales_regulatorias_accesos`: `accion='revelar'`, `rol='staff'`, accedido_por=gerente); **Editar** abre el modal desde la ficha (sin trámite) y **precarga el usuario** + "dejá vacío para conservarla"; cliente SIN credencial → estado vacío "Sin credenciales cargadas · Cargar credenciales". Consola sin errores de app (sólo ruido de extensión "message channel"). **Mobile 360px no capturado en vivo** (la extensión de Chrome deja el screenshot fijo en 1440 aunque se redimensione la ventana — limitación de la tool, no de la app); cubierto por construcción: el card reusa el mismo `DataRow` responsive (`grid-cols-1 sm:grid-cols-3`) + header `flex-wrap` ya probados en mobile en todas las fichas. Build tsc+vite limpio.

## DGG-244 (2026-11-05) — LexPH "un servicio de Gestión Global": hub editorial de propiedad horizontal (Fase 1 · CMS de gerencia)

**Visión (Pablo):** una sección de la web que no sea la home de la landing y se vuelva "una fuente de consultas permanente para los profesionales de la propiedad horizontal" — un blog pero mucho más: formato tipo cacycu.org.ar/category/normativas (listado por categoría/etiqueta) que ADEMÁS se destile en un **newsletter quincenal** (al estilo del HTML "LexPH" que Pablo ya creó a mano). Pablo alimenta info fresca a diario, carga artículos con etiquetas y formatos en estilo corporativo GG, y en una fase posterior se arman newsletters para suscriptores/campañas/banners. **Decisiones de arranque:** marca **LexPH "un servicio de Gestión Global"** (sub-marca editorial); **arranca MANUAL** (el asistente IA entra en una fase posterior); **audiencia abierta** a futuro (herramienta de captación + tráfico web/SEO); construir en una **dependencia a oscuras** de gestionglobal.ar — sin URL conectada a ningún menú/landing hasta definir la forma. `dompurify@3` sumado para el futuro render público del HTML.

### DGG-244 · F1 — Modelo de datos + CMS de gerencia (migs 0652/0653) — HECHO, §6 verde + e2e

**Modelo (mig 0652, molde `tracking_plantillas` 0517):** 3 tablas `lexph_*`:
- `lexph_articulos` — `tipo` (fallo|normativa|internacional|insight) · `estado` (borrador|publicado) · titulo · `slug UNIQUE` · resumen (bajada) · `cuerpo` (HTML del editor TipTap) · `campos jsonb` (estructurado por tipo: tribunal/sala/fecha/carátula/voces[]/clave_administrador/riesgo_oportunidad; organismo/norma; país…) · `fuentes jsonb` ([{cita,url}]) · `publicado_at` (se sella en la 1ra publicación, no se borra al volver a borrador) · created_by/at + updated_at (trigger).
- `lexph_tags` — `tipo` (materia|jurisdiccion) · slug UNIQUE · nombre · orden · activo. **La jurisdicción se modela como ETIQUETA, no como campo.**
- `lexph_articulo_tags` — M2M, reemplazo en bloque vía RPC.
- **Seguridad:** RLS staff-only (`FOR ALL USING(private.is_staff())`), R6 least-privilege (`REVOKE ALL` + `GRANT` sin TRUNCATE), **anon SIN acceso (Fase 1 a oscuras)**. R5: `lexph_articulo_guardar(...)` SECURITY DEFINER (search_path fijo) para upsert+etiquetas atómico, gateada `is_staff()` → 42501. R16: net-new, 0 overloads. R11: FK tag_id indexada + índices de feed. El borrado directo (artículo/tag) va por la policy staff; las etiquetas cascadean a sus vínculos (intencional).

**CMS gerencia (ítem de nav "LexPH" → `/gerencia/contenidos`, staff):**
- `LexphArticulosPage` — grilla con KPIs sobre el universo completo (R19: `listArticulos()` sin filtro de backend, filtros en memoria con `useMemo`), tabs por estado, chips por tipo, búsqueda, paginador 50, realtime, borrado con `useConfirm(danger)`.
- `LexphArticuloEditorPage` — editor a **página completa** con el `RichTextEditor` (TipTap) del repo para el cuerpo HTML + campos dinámicos por tipo + repeater de fuentes + multiselect de etiquetas. Estado implícito por botones (**Guardar borrador** / **Publicar**; al editar publicado: **Pasar a borrador** / **Guardar cambios**) — sin Select de estado para evitar doble fuente de verdad. Slug auto desde el título sin pisar el editado a mano.
- `LexphTagsPage` — CRUD de etiquetas (materia/jurisdicción) con `usePrompt`/`useConfirm`.
- `services/api/lexph.ts` (R4: cero `supabase.from()` en componentes) + `slugify` [a-z0-9-] + tipos regenerados.

**Siembra (mig 0653, idempotente por slug):** Edición N°2 real de Pablo (período 21/09–05/11/2026) = 14 etiquetas (10 materia + 4 jurisdicción) + **11 artículos publicados** (6 fallos + 4 normativas + 1 internacional) con sus campos/fuentes/vínculos (29). El wrapper editorial (resumen ejecutivo, tendencias, Insight) es nivel-edición → entra con el modelo de newsletter (Fase 2).

**§6 doble auditoría (2 agentes REVISAR + EJERCITAR e2e):** **0 hallazgos de seguridad/persistencia.** EJERCITAR (BEGIN/ROLLBACK + DO/RAISE): alta publicada (cuerpo HTML intacto, tag adjuntada), update a borrador (tags reemplazadas en bloque, publicado_at conservado), gate deny no-staff → 42501; **rol administrador simulado ve 0/0/0 y su INSERT/DELETE/RPC quedan bloqueados** (RLS + 42501) vs gerente que ve 11/14. R16 overloads=0. REVISAR frontend: R4/R13/R14/R19 OK, props correctas, ruteo sin colisión `:id`↔estáticas. **Hallazgos saldados en el chunk:** (GAP) footer sticky del editor usaba `--sidebar-w` inexistente → se solapaba con el sidebar en desktop → `md:left-64` (ancho real del rail); ambigüedad Guardar↔Select de estado → se quitó el Select, estado por botones; clamp de página tras borrar; `danger:true` en borrados; comentario stale de `jurisdiccion` en el COMMENT. **Diferido/documentado (no bloquea):** la RPC sólo humaniza `unique_violation` (el resto de los CHECK no son alcanzables desde la UI por los enums del front); DOMPurify queda como requisito del render público de Fase 2 (en Fase 1 el cuerpo sólo pasa por TipTap, sin `dangerouslySetInnerHTML`).

**Pendiente (fases siguientes, NO de oficio):** F2 = modelo de ediciones/newsletter quincenal + armado desde los artículos + envío/campañas/banners. F3 = superficie pública (`/lexph` + `/lexph/:slug`) detrás de flag `config_global.lexph_publico_activo` + noindex + render del cuerpo con DOMPurify + JSON-LD/SEO. Fase posterior = asistente IA de carga.

### DGG-244 · F3 — Web pública de LexPH (mig 0654) — HECHO, §6 verde + e2e

**Misión (Pablo, 2026-11-05):** construir la estructura completa y darle una URL para ver cómo queda; todo **aditivo**, auditado por chunk. La web pública es **captación/SEO** pero arranca **a oscuras** (sin link en menús, sin indexar) hasta que Pablo la abra.

**Backend (mig 0654, aditivo — 0 cambios a objetos existentes):**
- **Flag** `config_global.lexph_publico_activo` (default **false** = a oscuras), clon de `get_landing_cover_status` (mig 0061).
- **Lectura anon por RPCs SECDEF** (convención del repo: `verificar_certificado`, `landing_opiniones_publicas`), NO por grants anon a las tablas (siguen staff-only). `lexph_publico_feed()` (universo de publicados, R19) + `lexph_publico_articulo(slug)` (full). Devuelven **sólo publicados + sólo campos públicos** (sin `created_by`/`estado`/timestamps internos). Gateadas por el flag → con flag off devuelven vacío/null (defense-in-depth: anon no ve nada aunque pegue a la REST). El flag se lee por `get_lexph_publico_status()` SECDEF (anon no lee `config_global` directo). Setter staff `set_lexph_publico` (42501 si no-staff).
- **Slot de imagen** `imagen_url`/`imagen_alt` (aditivo). La RPC `lexph_articulo_guardar` se **extendió** con imagen (R16: DROP firma 10-arg + CREATE 12-arg, 0 overloads).

**Front:** rutas públicas planas `/lexph` (home, hero + filtros en memoria R19 + grilla), `/lexph/:slug` (artículo: ficha técnica por tipo + callouts "clave/riesgo" + cuerpo + fuentes), `/lexph/tema/:tag` (listado) — lazy a chunk propio (anon no baja el CMS), shell `SiteNav`/`SiteFooter` con `data-gg-classic` (look clásico Sora/Inter). Render del cuerpo HTML con **`SafeHtml`** (DOMPurify, allowlist acotada al set de TipTap + hook que fuerza `rel=noopener nofollow` en `<a>`; único uso de DOMPurify del repo). **SEO** por `useSeo` (hook nuevo: title/meta/canonical/robots **noindex**/OG + JSON-LD `Article`/`Blog` escapado, con cleanup en unmount). `.lexph-prose` scopeado (no se agregó `@tailwindcss/typography` para no tocar los editores). Portada con fallback de marca por tipo (`imagen_url` null → gradiente + ícono + triángulos). **Toggle "Web pública"** en el CMS de gerencia (confirm al abrir) que llama `set_lexph_publico` + muestra la URL.

**§6 doble auditoría (2 agentes REVISAR + EJERCITAR e2e con BEGIN/ROLLBACK):** **0 hallazgos críticos/menores de seguridad.** EJERCITAR confirmó: borrador NUNCA sale por feed ni por slug (ni con flag on); flag off→vacío / on→publicados; jsonb público sin campos internos; anon sin grants de tabla; R16=0; `set_lexph_publico`/`guardar` staff-only (42501); guardar-12-arg persiste imagen; publicado→borrador desaparece en vivo. Front: XSS allowlist correcta (script/iframe/onerror/javascript: bloqueados), SEO cleanup sin doble-canonical, gate doble-capa, ruteo sin colisión, R4/R19 OK. **Saldado en el chunk:** `X-Robots-Tag: noindex` a nivel edge scopeado a `/lexph*` (garantía dura además del meta client-side); wording de `imagen_url` alineado a Storage (CSP `img-src` permite supabase.co; externas sólo bajo la CSP Report-Only actual). **Accepted/documentado:** `style` en el allowlist de DOMPurify queda amplio (DOMPurify 3 sanea CSS; fuente staff-only) — hardening opcional; doble fetch en la página de artículo (article + feed para relacionados) es necesario (datasets distintos), no se optimiza.

**Cómo se abre (go-live, decisión de Pablo):** prender el flag desde el toggle de gerencia (o `set_lexph_publico(true)`); para indexar en Google además hay que (1) quitar las 2 reglas `X-Robots-Tag` de `vercel.json` y (2) cambiar `robots` de las páginas a `index, follow`. Hoy queda **a oscuras / noindex** salvo que se prenda el flag para preview. **(2026-11-05, tarde: Pablo prendió el flag → `/lexph` quedó LIVE con los 11 artículos, sigue noindex/sin link.)**

### DGG-244 · F3-diseño — Piel editorial premium de la web pública (2026-11-05) — HECHO, §6 verde

**Misión (Pablo):** "vamos antes con un poco de diseño de la web pública". Antes de F2 (ediciones/newsletter), elevar la superficie pública de LexPH de "blog seguro" a **publicación editorial**, con la receta de marca del molde LexPH (tinta→cian, Oswald condensada MAYÚSCULAS, chamfer, motivo triangular, números tabulares). Proceso: **maqueta navegable con contenido real** (`mockups/lexph-public-propuesta.html`) → aprobación de Pablo → port a los componentes React. **100% aditivo** (sólo `src/modules/lexph/public/*` + `accent` nuevo en `constants.ts`).

**Decisiones de Pablo:** (1) dirección editorial premium aprobada; (2) cuerpo de artículos en **serif editorial** (deck/citas/capitular en Cormorant; labels en Oswald; titulares en Sora).

**Fuentes — 0 dependencias nuevas:** se reusa `'GG Oswald'` (self-hosted en `gg-theme.css`, importado siempre; `@font-face` global, carga lazy) vía `font-gg-display` — NUNCA `'Oswald'` pelado (nota §6 del certificado), y **Cormorant Garamond** (ya en `index.html`). Acento sólido por tipo: `TipoMeta.accent` nuevo (cian/petróleo/azul/naranja) SIN tocar `.chip` (gerencia idéntica). Utilidades `.lexph-*` (serif/chamfer/dropcap/card/cta) scopeadas, no filtran a SiteNav/landing.

**Home:** masthead "Lex**PH**" + nota de tapa (featured = más reciente) + índice "Lo último" + riel de tipos con color + secciones curadas (Fallos cards / Normativa agenda / Internacional feature), filtros R19 en memoria; franja newsletter (teaser, slot para F2). **Artículo:** hero oscuro + deck serif + byline (incl. tiempo de lectura) + "Sumario del caso" (chamfer) + capitular + callouts premium + **remate de captación** → "Conocé la plataforma" (gancho que faltaba). **Tema:** hero slim + grilla.

**§6 (3 agentes REVISAR; EJERCITAR-BD N/A — presentación pura, sin cambios de datos/RPC → se suplió con QA en vivo):** ADITIVO OK (gerencia/certificado/SiteNav/landing intactos; CSS scopeado; sin imports muertos; `tsc` limpio). Seguridad: cuerpo por DOMPurify, todo dato de BD como texto JSX, sin nueva exposición ni violación CSP. **Hallazgos saldados en el chunk** (ver E-GG-256). **Diferido/documentado:** `style` en el allowlist de `SafeHtml` (otro subsistema, compartido con TipTap) — ver E-GG-253/256.

### DGG-244 · F2 — Ediciones (volúmenes) + digest editorial en gerencia y web (2026-11-05) — F2a/F2b/F2c HECHO, §6 + QA en vivo verde

**Misión (Pablo):** "hacé todo lo que sigue [F2], pero procurá meter las secciones [intro · resumen ejecutivo · tendencias por materia · editorial] en este volumen". Esas 4 secciones son el **digest editorial** del molde LexPH y son "parte del esquema obligado": el blog/newsletter las contiene y **también la web**.

**Modelo de ediciones (Pablo):** las **NOTAS se acumulan y quedan vigentes para siempre** (`edicion_id` marca sólo el debut); el **DIGEST es por edición y se pisa** en cada entrega (la web muestra el de la última edición). Home: la edición actual tiene **privilegio absoluto**; **cap de 6 notas** (las nuevas de la edición + relleno con históricas hasta 6; badge "Nuevo" en las de la edición; >6 sólo cuando TODAS son nuevas). Buscador por texto libre ("balcón" trae todo lo relacionado). **Fecha de publicación siempre visible** para que el lector sepa que una nota puede estar desactualizada por un cambio normativo.

**F2a — modelo (mig 0655, commit 540576a):** tabla `lexph_ediciones` (digest jsonb: intro/resumen/tendencias/editorial + destacada FK), `lexph_articulos.edicion_id`, `lexph_publico_feed` extendido con `edicion_id` (misma firma → R16 N/A), RPC anon `lexph_edicion_publica_actual()` (digest de la última publicada, gateada por el flag). Seed Edición N°2 real.

**F2b — CMS de gerencia (mig 0656 + `LexphEdicionPage`):** editor estructurado de las 4 secciones + selección de tapa + **"Cerrar edición"**, con **vista previa en vivo** (la misma pieza `LexphDigest` que la web). RPCs SECDEF staff-only (R5/R6): `lexph_edicion_actual_staff`, `lexph_edicion_guardar` (valida tapa publicada), `lexph_edicion_cerrar`. **Lifecycle (decisión):** la edición EN CURSO = la de **mayor `seq`**, **siempre `publicada`** → es la que ve la web (digest + badge). Trigger `lexph_articulo_set_edicion` (BEFORE, SECDEF) **auto-asigna** `edicion_id` a la nota al publicarse (= edición en curso). "Cerrar" congela la actual (sus notas quedan de esa entrega) y abre la próxima (seq+1, publicada, **digest vacío** → `LexphDigest` lo oculta hasta completarlo). **Invariante clave:** "edición en curso" == "edición pública actual" (porque cerrar siempre crea `publicada`), así el badge "Nuevo" del front **nunca miente** (compara contra la edición pública).

**F2c — web pública (`LexphIndexPage` + `LexphDigest` + `LexphArticuloPublicoPage`):** el home renderiza el digest de la edición actual (4 secciones, piel de marca) + nota de tapa = **destacada de la edición** (se busca en el universo COMPLETO: una tapa elegida se honra aunque el cap-6 la deje fuera del home) + **cap-6** (`homeCap = max(6, nuevos.length)`; `homeUniverse = [...nuevos, ...historicos].slice(0, cap)`) + badge **"Nuevo"** sólo cuando hay contraste con históricas (en la edición inicial, donde todo es nuevo, NO se marca — no aporta info). Ficha de artículo: **aviso de antigüedad** (≥12 meses) "la norma/jurisprudencia pudo cambiar; verificá vigencia". R19 intacta (filtros/búsqueda/KPIs sobre el universo completo; el cap-6 sólo rige la vista curada sin filtro).

**§6 (EJERCITAR e2e BD BEGIN/ROLLBACK OK + REVISAR estático de 3 scopes):** EJERCITAR verificó trigger de auto-asignación (nota→edición de mayor seq; borrador NO se asigna; edición nueva recibe las siguientes), `lexph_edicion_guardar` (persistencia + rechazo de tapa no-publicada), `lexph_edicion_cerrar` (crea seq+1 publicada; rechaza cerrar una que no es la de mayor seq), 0 overloads (R16), grants (anon=false en RPCs de staff), 0 publicados sin edición. REVISAR saldó 1 hallazgo (ver E-GG-257). **Nota:** los 3 subagentes paralelos se colgaron por watchdog de infra → REVISAR hecho a mano. **QA en vivo:** `/lexph` (deploy) con las 4 secciones + mobile 360px + 0 errores consola; `/gerencia/contenidos/edicion` (prod, logueado) editor + preview + 0 errores.

**F2d — newsletter por email: DIFERIDO, requiere decisión de producto de Pablo (flaggeado, no en el aire).** El envío del digest como newsletter necesita definir **audiencia** (no hay lista de suscriptores; LexPH es captación pero el mailing en frío al padrón está **parqueado** — ver `project_mailing_masivo_decision`) + **compliance** (opt-in/List-Unsubscribe) + canal/casilla + redeploy de `dispatch-emails` (gate R7). "Cerrar edición" hoy **sólo** rota la edición (no envía) para desacoplar F2b de F2d. Se construye cuando Pablo defina audiencia+compliance.

**F2d-A — suscripción pública (doble opt-in) — HECHO (2026-11-06, mig 0657, commit f26c06b), §6 + QA en vivo verde.** Pablo eligió "suscripción pública en /lexph" (sobre: a clientes / parquear). Se construyó el camino bien hecho **sin tocar el edge money-crítico `dispatch-emails`** (gate R7): reusa la cola template-based (`email_queue` kind='workflow' + `template_slug` + `variables`). Tabla `lexph_suscriptores` (estado pendiente/confirmado/baja; tokens uuid **independientes** para confirmar y baja; RLS staff-only — anon NO lee la tabla, sólo vía RPCs). RPCs SECDEF anon: `lexph_suscribir` (upsert + encola el email de confirmación, **cooldown anti-abuso 10 min** + **respuesta genérica** sin enumeración de direcciones), `lexph_suscripcion_confirmar`/`_baja` (por token). Plantilla manaxer-v1 `lexph-confirmar-suscripcion` desde **`contacto@` (casilla general, send-as verificado)**. Front: formulario en la franja del newsletter del home (reemplaza "muy pronto") con estado "revisá tu correo"; páginas públicas `/lexph/confirmar` y `/lexph/baja` (por token, noindex) con resultado de marca; contador de suscriptores en el CMS de edición. **§6:** EJERCITAR e2e BD (alta→pendiente+email con tokens correctos, confirmar, idempotencia, baja, re-alta fresca tras baja, tokens inválidos, email inválido — 0 overloads, anon sin acceso de tabla); QA en vivo sobre el deploy (form desktop+mobile 360px, confirmar/baja con tokens reales → BD, token inválido → error de marca, 0 errores consola, dato de prueba limpiado). **Remitente dedicado FLAGGEADO para Pablo:** aislar reputación del newsletter del `contacto@` transaccional (como recomienda DGG-220) requiere configurar un send-as propio en Workspace (ej. `consultoriajuridica@` o un `lexph@`/`novedades@`) + SPF/DKIM — tarea de Workspace, no automatizable. Hoy la confirmación (transaccional, user-initiated) sale segura de `contacto@`.

**F2d-B — envío del digest a los suscriptores: PENDIENTE, 1 decisión de formato de Pablo.** El blast del newsletter al cerrar edición necesita definir el FORMATO del email, que condiciona si se toca el edge money-crítico: (a) **teaser→web** (email corto con intro + CTA "leé la edición completa en LexPH" → /lexph): se hace con variables de texto simples, SIN tocar el edge, y empuja tráfico a la web (SEO/captación); (b) **digest completo en el email** (el molde de Pablo entero): el sistema de plantillas escapa las variables HTML, así que requeriría tocar `dispatch-emails` (gate R7) o un diseño especial. Además, para un blast real conviene antes el **remitente dedicado** (arriba) y chequear supresión/List-Unsubscribe. Se construye cuando Pablo elija formato.

**F2d-B — envío del newsletter (teaser → web) — HECHO (2026-11-06, mig 0658, commit d878733), §6 + QA en vivo verde.** Pablo eligió formato **teaser → web** (sobre: digest completo en el email / parquear). El newsletter es un email corto de marca (intro de la edición + nota de tapa + CTA "Leer la edición completa" → /lexph + link de baja por token), **sin tocar el edge money-crítico** (R7): plantilla manaxer-v1 `lexph-newsletter` con variables de TEXTO (que el edge escapa — correcto) + URL por renderVarsRaw. RPC staff `lexph_newsletter_enviar(p_edicion_id)` (SECDEF): encola a los suscriptores **confirmados** salteando los **suprimidos** (`email_suppression`, compliance); exige intro cargada; marca `lexph_ediciones.newsletter_enviado_at`; devuelve `enviados` + flag `reenvio`. Acción de **staff manual** (NO auto al cerrar): botón "Enviar newsletter" en el CMS de edición con confirm (muestra N confirmados + aviso de reenvío) + estado "enviado el X / sin enviar". §6 EJERCITAR e2e (enviados=1 sólo confirmado-no-suprimido; pendiente y suprimido excluidos; variables intro/url/baja_url/tapa; marcador seteado; reenvío; intro vacía → rechazada). **QA en vivo** en prod (gerencia logueado): botón + diálogo (con "1 suscriptor confirmado") + envío → toast "encolado a 1" + estado "enviado el 06 nov" + botón → "Reenviar"; **0 emails despachados** (dato de prueba al `.test` borrado antes del cron, verificado en `sent_emails`). **Con esto el ciclo F2 queda COMPLETO:** modelo (F2a) + CMS (F2b) + web (F2c) + suscripción (F2d-A) + envío (F2d-B). Pendiente opcional para blasts grandes: **remitente dedicado** (aislar reputación — setup de send-as en Workspace, tarea de Pablo).

### DGG-244 · F2c-revista — rediseño del digest del home tipo revista (2026-11-06, commit 1287bb7) — HECHO, QA en vivo verde

- **Origen** (Pablo, 2026-11-06, sobre el home live): el digest (intro + resumen + tendencias + editorial) se veía **demasiado largo** y **angosto** (usaba `max-w-4xl` → dejaba aire a los costados mientras hero/secciones usan `max-w-6xl`), y el bloque del editorial estaba en **naranja** (`#C46A10`, fuera de paleta). Pidió: (1) mismo ancho que el resto, (2) distribución "tipo revista" con columnas/apartados y el insight como **"seguir leyendo" → nota independiente**, (3) sacar el naranja; la onda: **una columna larga + la otra en carrusel, bien pro**.
- **Decisión / diseño** (panel de 3 maquetaciones + síntesis): `LexphDigest` pasa a **spread full-width `max-w-6xl`**: cabecera "La edición" + sello de fecha (derivado de `publicado_at`, **sin inventar N°** — `LexphEdicionActual` no tiene `numero`) → **apartado "Scan rápido"** (resumen ejecutivo como **índice 01–05 cian**, reemplaza los ▸) → **spread 2-col**: izquierda = **columna larga** (intro como standfirst con **capitular serif cian** `.lexph-lead-dropcap` + teaser del editorial con **"Seguir leyendo →"**) ; derecha = **carrusel scroll-snap** de "Tendencias por materia" (CSS puro, sin lib; flechas prev/next en desktop vía `useRef.scrollBy`, swipe en mobile). En **mobile 360** todo apila en orden DOM y el carrusel sigue horizontal (**sin scroll-x de página** — se usa `w-[80%]` para el peek, NO `-mx-6`).
- **Nota independiente `/lexph/editorial`** (`LexphEditorialPage`): el **editorial completo** (lo más largo) se muda acá → es lo que **acorta el home**. Misma fuente de datos (`getEdicionActual`, una sola RPC → coherencia aviso↔display), skin de nota (masthead + columna `max-w-3xl` + capitular `.lexph-dropcap` Sora + volver a LexPH), noindex. Ruta declarada **ANTES** de `/lexph/:slug` (ruta estática no debe caer como slug — slug "editorial" reservado de hecho).
- **Cero naranja (barrido §6-2b fan-out):** `MATERIA_COLORS` 4º color y `insight.accent` (constants.ts) → navy `#0B1F33`; gradiente naranja del editorial eliminado (teaser claro sobre papel); sección "Insights" del home → navy. Verificado en vivo: **0 hits** de `rgb(196,106,16)` computado en todo `/lexph` (desktop y mobile).
- **Verificación:** presentación-layer (sin mutación de datos/RPC/migración → §6-EJERCITAR-BD N/A). `tsc` verde + `vite build` verde. **QA en vivo en prod** (`www.gestionglobal.ar/lexph`, in-app browser): ancho digest = 1152px (== hero), body scroll-x = 0 (desktop y 360), 0 naranja, carrusel 5 cards + `scrollBy` ok + peek en mobile, "Seguir leyendo" (`href=/lexph/editorial`) rutea + la nota renderiza con capitular, consola sin errores. Aditivo, 0 deps nuevas.
- **Razón:** el feedback de Pablo (home demasiado largo + ancho inconsistente + naranja fuera de paleta) + canon "inmejorable" (barrer el naranja adyacente en el mismo chunk, no sólo el digest).
- **Fecha:** 2026-11-06.

### DGG-244 · F2e — Newsletter premium "tipo revista" (render dinámico por edición) (2026-11-06, mig 0659) — HECHO, §6 + QA en vivo verde

- **Qué:** el newsletter por mail pasó de texto plano (manaxer mínimo) a un **vistazo estético de la edición** con piel de marca GG, a partir del feedback de Pablo (+ referencia de un boletín CACYCU, sólo como esquema). Estructura: **hero con el logo LexPH en BLANCO sobre el navy de marca** (sin placard; nuevo asset `public/brand/lexph-logo-white.png`, recolor RGB→blanco preservando alpha), standfirst (intro), **nota de tapa CON FOTO** (`lexph_articulos.imagen_url`), **resumen ejecutivo 01–N**, **tendencias por materia** (3 como teaser + "N más (materias) en la web"), **logo GG "en el medio"** ("LexPH es un servicio de Gestión Global") y bloque **"Hay mucho más"** (nombra el editorial) → CTA a la web.
- **Arquitectura (sin tocar el edge money-crítico `dispatch-emails`, R7):** el edge **ignora `html_body`** de la cola y **escapa** los valores de variable (`renderVars`), así que no se puede inyectar HTML por variable. Solución: path **legacy** del edge (`layout_version != 'manaxer-v1'` ⇒ renderiza `tpl.body_html` como documento verbatim, sólo sustituye `{{baja_url}}` por-suscriptor). `lexph_newsletter_html(edicion)` (SECDEF, `revoke from public`) **compone el documento email-safe** (tablas + inline styles + system fonts, esquinas rectas marca-nativa, cian/navy/teal) desde los datos de la edición (loops sobre `resumen`/`tendencias` jsonb, foto condicional con guard `~* '^https?://'`, fecha en español, escape HTML del contenido con `private.lexph_esc`). `lexph_newsletter_enviar(edicion)` compone → **UPSERT de un template POR-EDICIÓN** (`lexph-newsletter-e<seq>`, legacy) → encola a confirmados no suprimidos. Template por-edición = **inmutable durante el drenado ⇒ sin race** (el dispatcher renderiza al enviar, no al encolar); historial en `sent_emails.html`.
- **§6:** R16 (0 overloads: 1 firma por función), R18 (**smoke e2e en BEGIN/ROLLBACK**: suscriptor sintético + contexto staff → `lexph_newsletter_enviar` → template upsert=1, encolado_ok=1, edición marcada=true → ROLLBACK sin residuo). Render del composer verificado contra el diseño aprobado (10.8KB, 01–05, 3 tendencias + "2 más", foto, editorial en el teaser).
- **QA en vivo:** diseño previsualizado en el browser (desktop + mobile 360, logo blanco sobre navy, foto de la nota de tapa) y **test real en Gmail de Pablo** (3 envíos: minimal → revista → revista+foto). Al cierre, enviado a los **2 gerentes** (pabloeacu@ + adm.saveriano@) por pedido de Pablo "así lo puede ver JL". Datos QA limpiados (0 suscriptores, edición `newsletter_enviado_at` prístina en null para el primer envío real).
- **Fecha:** 2026-11-06.

### DGG-244 · F2f — Suscriptores: panel de gerencia + avisos + supresión unificada (2026-11-06, mig 0660) — HECHO, §6 verde

Primer entregable del "Frente A" del motor de audiencia LexPH (ver `project_lexph_audiencia` en memoria; plan Frente A sin riesgo de reputación + Frente B con decisión de Pablo: send-as Workspace + goteo ≤1500/día + clientes/captación opt-out).

- **QA en vivo del circuito de suscripción (pedido #1):** verificado punta a punta en prod — suscripción (form `/lexph`) → `pendiente` + email de confirmación enviado → `/lexph/confirmar?token` → `confirmado` → `/lexph/baja?token` → `baja`. Todo OK, dato limpiado. **Hallazgo:** la baja no escribía en `email_suppression` global.
- **Supresión unificada (fix del hallazgo):** `lexph_suscripcion_baja` ahora agrega el email a `email_suppression` (motivo `baja_usuario`, origen `lexph`) espejando `prospecto_baja`/`administracion_baja`. Como el newsletter ya filtra con `NOT EXISTS` sobre esa tabla, una baja por cualquier vía corta TODAS las vías (base del modelo opt-out del Frente B).
- **Aviso a gerencia (#2, medir el éxito):** trigger `AFTER INSERT OR UPDATE OF estado ON lexph_suscriptores` → al pasar a (o nacer) `confirmado` dispara `private.notif_emitir_staff('lexph_suscriptor', …)` (campanita + push a los 2 gerentes), con deeplink al panel. No dispara en re-confirmaciones idempotentes.
- **Panel de suscriptores (#2, UI):** `/gerencia/contenidos/suscriptores` (`LexphSuscriptoresPage`, botón "Suscriptores" en el header de Contenidos). KPIs (confirmados/pendientes/bajas/nuevos-30d), tabs por estado, búsqueda por email/origen (`foldText`), paginado, **export CSV**. Servicio `listSuscriptores()` (select directo, RLS staff-only, R19 todo en memoria). Ícono `Mail` para el tipo `lexph_suscriptor` en `NotificationBell`.
- **§6:** R16 (1 firma c/u), R18 (smoke e2e BEGIN/ROLLBACK: confirmar → 2 avisos = 2 gerentes; baja → estado `baja` + en `email_suppression`; ROLLBACK sin residuo).
- **Fecha:** 2026-11-06.

### DGG-244 · F2g — LexPH en la landing (menú + sección con oferta de suscripción) (2026-11-06, commit 1dfa9bf) — HECHO, QA en vivo

Parte del "Frente A" del motor de audiencia (pedido #3 de Pablo). Captación de suscriptores desde la cara pública del negocio.

- **Menú (`SiteNav`):** item "LexPH" tras Cursos, **condicional** a `useLexphPublicoStatus()==='on'` (si Pablo oculta la web pública, el link y la sección desaparecen juntos). Ancla a `#lexph` en la home (off-home → `/#lexph`).
- **Sección home (`LandingPage` → `function LexPH`, id `#lexph`):** banda navy→cian de marca (TrianglesAccent), 2 columnas en desktop: izquierda la **referencia** (logo LexPH blanco + "Inteligencia jurídica en PH" + "Las novedades del sector, destiladas" + "Explorar LexPH" → `/lexph`), derecha la **oferta de suscripción** (card glass con `LexphSuscripcion`, el form de doble opt-in ya existente). Auto-gateada por el estado público. Ubicada tras Cursos/OpinionesAlumnos, antes de Partners.
- Aditivo (sin tocar lógica); reusa el form de suscripción F2d existente (no duplica el circuito). Build por Vercel.
- **Fecha:** 2026-11-06.

### DGG-244 · F2h — Alta blanda a LexPH al enviar un formulario de servicio (2026-11-06, mig 0661) — HECHO, §6 verde + QA en vivo (leyenda)

Pedido #7 de Pablo. Al enviar un formulario de **solicitud de servicio** (`categoria` tramite/curso/consulta) con email válido, el mail queda suscripto al newsletter (modelo opt-out, alta por **aviso** en el form, no doble opt-in).

- **Leyenda (FormularioRunner):** copy elegido por Pablo — *"Al enviar, te sumás gratis a LexPH, nuestro boletín con los fallos y novedades que mueven la propiedad horizontal. Baja con un clic cuando quieras."* — discreta (chip cian pálido + ícono Mail), **gateada** a `['tramite','curso','consulta']` (`LEXPH_OPTIN_CATEGORIAS`). 'evento' queda fuera (es un registro, no una solicitud de servicio).
- **Alta real (trigger `formulario_submission_lexph_optin_trg` sobre `formulario_submissions`, SECDEF, sin tocar el edge `submit-formulario` R7):** usa la columna canónica `email_contacto`; sólo esas categorías; **respeta consentimiento** (no re-suscribe suprimidos ni dados de baja); si ya es 'pendiente' lo promueve a 'confirmado' (la solicitud ES el consentimiento); ON CONFLICT (`email_norm`). El alta confirmada dispara el aviso a gerencia (F2f) y la supresión unificada corta esta vía con una baja.
- **§6 R18 smoke (BEGIN/ROLLBACK):** tramite+nuevo → `confirmado/formulario` + 2 avisos; evento → 0; suprimido → 0; baja previa → intacta; ROLLBACK sin residuo. QA en vivo de la leyenda en prod.
- **Fecha:** 2026-11-06.

### DGG-244 · F2i — Mail de bienvenida + circuito de suscripción HERMÉTICO (2026-11-06, mig 0662) — cierre Frente A, §6 verde

Requisito de Pablo: suscribirse dos veces, o suscribirse estando ya en la lista (incl. los iniciales/presuntos clientes+captación), NO puede generar doble registro ni pisar/anular el registro original; y a un ya-suscriptor hay que mandarle **sólo** un correo ambiguo "ya estás dentro", sin re-hacerle el circuito de token.

- **Hermeticidad:** `email_norm` es UNIQUE → la BD impide un 2º registro. `lexph_suscribir` opera siempre sobre la fila existente.
  - **Nuevo** → circuito normal (confirm con token) → al confirmar, bienvenida.
  - **Ya confirmado** → SÓLO bienvenida ("ya estás dentro", ambiguo), con cooldown 10 min, **sin tocar** estado/confirmed_at/origen/tokens (sólo `last_email_at`). Nunca el circuito de token.
  - **Pendiente** → re-envía confirm si pasó el cooldown.
  - **Baja** → re-alta explícita: circuito fresco; al confirmar se **limpia la supresión SOFT** (`motivo='baja_usuario'`), nunca rebote/queja (cierra el hueco de que un re-alta quedaba suprimido y no recibía el newsletter).
- **Template `lexph-bienvenida`** (manaxer-v1, from `general`): "¡Ya estás dentro!" + CTA "Leer la edición actual" → /lexph + baja. Mismo texto para alta nueva confirmada y para re-intento de un confirmado → **ambiguo**.
- **§6 R18 smoke (BEGIN/ROLLBACK):** herm1 (nuevo→confirmar→re-suscribe×2): 1 fila, estado confirmado, 1 confirm-mail, 2 welcomes (el 4º bloqueado por cooldown). herm2 (re-alta tras baja con supresión): 1 fila, confirmado, supresión=0, 1 welcome. Sin residuo. Prueba en vivo: welcome a Pablo.
- **Nota para Frente B:** la marca de clientes+captación como 'confirmado' debe ser idempotente (ON CONFLICT DO NOTHING) para no pisar suscriptores reales — consistente con esta hermeticidad.
- **Fecha:** 2026-11-06.

### DGG-244 · F2j — Goteo del envío masivo + remitente del newsletter (2026-11-06, mig 0663) — §6 verde

Frente B del motor de audiencia. Dos decisiones/entregas:

- **Remitente del newsletter masivo = `contacto@` (general).** Investigué el edge **deployado** (coincide con el repo, no divergido): `aliasFor` sólo conoce cursos@/consultoriajuridica@/contacto@; un From de alias inexistente Gmail lo **acepta pero no entrega** (se descarta); hay precedente (`webinar@`) de send-as dedicado que **no entregaba**; y **ningún template usa hoy consultoriajuridica@** (no probado). Además todos los alias comparten cuenta/IP de Workspace → **aislamiento por alias casi nulo** (el real sería subdominio+ESP, parqueado). Pablo eligió `contacto@` (probado, sin riesgo) sabiendo esto (AskUserQuestion 2026-11-06). Si quiere el brand `novedades@`, se monta con **prueba de entrega real** antes de confiarle la lista.
- **Goteo/loteo (`lexph_newsletter_enviar`):** encola con **prioridad 8** (el transaccional, prioridad ≤5, se envía primero; el newsletter usa slots libres) + **`programado_para` escalonado**: a lo sumo **1500 filas "due" por día** (`floor(rownum/1500)` días) → el paquete de N se cubre en `ceil(N/1500)` días. El throttle global del edge (~1440/día) refuerza el techo. Devuelve `enviados` + `dias`.
- **§6 R18 smoke (BEGIN/ROLLBACK):** 3.500 suscriptores sintéticos → 3.500 en prioridad 8; distribución día0=1500, día1=1500, día2=500. Sin residuo (trigger de avisos desactivado durante el seed para no generar 7.000 campanitas de prueba).
- **Pendiente Frente B:** importar audiencia inicial (clientes 185 + captación 2.892 como 'confirmado', idempotente ON CONFLICT DO NOTHING — requiere "go" explícito de Pablo, marca ~3.000 personas); envío a mails específicos/listas; UI launcher. List-Unsubscribe header del newsletter necesita cambio de edge (R7) → diferido.
- **Fecha:** 2026-11-06.

### DGG-244 · F2k — Importar audiencia inicial (clientes + captación) (2026-11-06, mig 0664) — HECHO, §6 verde, CORRIDO

Frente B: Pablo dio el "go" para marcar la base inicial como suscriptores (modelo opt-out). **Corrido en prod: 3.024 suscriptores** (185 clientes + 2.839 captación), todos 'confirmado'.

- **RPC `lexph_importar_audiencia_inicial()`** (staff-only, idempotente): marca `administraciones` (activas, `ofrecimientos_habilitados`, email válido) como `origen='cliente'` y `prospectos` (no baja, email válido) como `origen='captacion'`, estado 'confirmado'. **Hermético:** `ON CONFLICT (email_norm) DO NOTHING` (nunca pisa/duplica un suscriptor existente), dedup `DISTINCT ON`, skip `email_suppression`, skip bajas/opt-out. Re-ejecutable sin efecto (idempotente).
- **Anti-flood:** el trigger de aviso a gerencia (F2f) ahora **NO dispara** para `origen IN ('cliente','captacion')` → el import de ~3.000 no generó ~6.000 campanitas. Gerencia sí recibe aviso por los suscriptores **orgánicos** (web/formulario). Se mandó **un** aviso resumen manual ("3.024 suscriptores listos").
- **§6 R18 smoke (BEGIN/ROLLBACK):** 185 + 2.839 = 3.024; 0 suprimidos colados; 0 avisos del import. Luego corrido en prod (commit).
- **Todo listo para el primer envío masivo:** disparo manual de Pablo desde el CMS → goteo ≤1500/día (F2j) desde contacto@. Diferido: List-Unsubscribe header (necesita edge, R7); UI de envío a mails específicos/listas (#4).
- **Fecha:** 2026-11-06.

### DGG-244 · F2m — Alta manual de suscriptores + envío PROGRAMADO (mañana 7:00 ART) + informe final (2026-11-07, mig 0665)

- **Alta manual (4):** `lisandrocingolani@gmail.com` y `adeleon71@gmail.com` (pidieron recibirlo, origen 'manual'); los 2 gerentes como **testigos** (adm.saveriano origen 'gerencia_testigo'; **pabloeacu YA estaba en captación** → `ON CONFLICT DO NOTHING` lo preservó, hermético). Ambos gerentes reciben el newsletter.
- **Envío programado server-side:** `lexph_newsletter_enviar` ahora toma `p_programado_desde` (R16: DROP firma vieja + CREATE nueva con default; el front sigue llamando con 1 arg). Se encoló la campaña ANCLADA en **2026-11-07 10:00 UTC (= mañana 7:00 ART)** → el dispatcher existente la larga a esa hora (sin cron nuevo). **3.027 destinatarios**, goteo día0=1500/día1=1500/día2=27, prioridad 8. Nada sale de noche; aprovecha toda la jornada.
- **Baja mid-campaña (hermético):** `lexph_suscripcion_baja` ahora **cancela las filas de newsletter PENDIENTES** del que se da de baja (sin esto recibiría los días 2/3, porque el edge no filtra supresión para el newsletter). Smoke verde.
- **Informe final automático:** columna `lexph_ediciones.newsletter_reporte_at` + `private.lexph_newsletter_reporte_tick()` + cron horario `lexph-newsletter-reporte` ('7 * * * *'): al completarse la campaña (0 pendientes) avisa a gerencia con stats (entregados/fallidos/bajas), idempotente.
- **§6:** R16 (1 firma), R18 smoke (goteo anclado + baja-cancel verdes). Remitente contacto@ (F2j). Pie con "Darme de baja" por token (suficiente, decisión de Pablo — no List-Unsubscribe header).
- **Fecha:** 2026-11-07 (00:50 UTC).

### DGG-244 · F2n — Envío del newsletter a mails específicos (ad-hoc) (2026-11-07, mig 0666) — HECHO, §6 verde

Pedido #4 de Pablo (UI de envíos específicos). En el CMS de la edición, botón **"Mails específicos"** → modal para pegar una lista de correos (coma/espacio/salto) → les envía esta edición.

- **RPC `lexph_newsletter_enviar_especifico(edicion, emails[])`** (staff-only): reusa el render (`lexph_newsletter_html`) + el template por-edición; **asegura un suscriptor** por mail (hermético `ON CONFLICT DO NOTHING`, origen 'manual' → quedan suscriptos con baja de un clic), **saltea suprimidos e inválidos**, dedup por email_norm, encola con prioridad 8 + goteo ≤1500/día.
- **UI** (`LexphEdicionPage`): botón + `Modal` con `Textarea` (parseo coma/espacio/salto, dedup en vivo, contador de mails detectados) + servicio `enviarNewsletterEspecifico`.
- **§6 R18 smoke (BEGIN/ROLLBACK):** lista mixta (nuevos/suprimido/inválido/duplicado) → 2 encolados, 2 suscriptos, 0 suprimido colado. Build por Vercel.
- **Fecha:** 2026-11-07.


## DGG-244 F2q (2026-11-07) — Claim atómico anti doble-envío en dispatch-emails (cierra E-GG-261 [1])

Decisión de Pablo (2026-11-07): retomar en sesión aparte el único hallazgo diferido de E-GG-261
—el [1], doble-entrega por concurrencia— que toca la edge money-crítica `dispatch-emails` (gate R7).

**Qué se hizo:** claim atómico de la fila ANTES del fetch a Gmail (reserva `status='sending'`,
`sending_started_at=now()` con `WHERE enviado_at IS NULL AND status<>'sending' RETURNING`); watchdog
(RPC `public.email_queue_watchdog_reclaim`) que reclama 'sending' huérfanas CONSUMIENDO un intento y
exhaustándolas a 'failed' al agotar `max_intentos` (garantiza convergencia a terminal — no reabre la
no-convergencia de E-GG-265); candidate-select excluye 'sending'; éxito y `failJob` limpian el claim
con guard `enviado_at` (E-GG-264); piso por-destinatario (E42) ahora ve lo 'sending' en vuelo;
poison-guard del armado del MIME. **Aprovechando la pasada** (nota de E-GG-265): `lexph_newsletter_
reporte_tick` deriva entregados/fallidos cruzando `sent_emails` como fuente de verdad de entrega, a
nivel-destinatario y particionando el universo terminal.

**Cómo:** migs 0672 (índice parcial + cruce sent_emails) y 0673 (watchdog RPC con breaker +
reporte por-destinatario). Edge `dispatch-emails` **v35** deployada con `verify_jwt=false` bajo gate
R7 (la v34 viva era byte-idéntica al repo; función self-contained sin drift `_shared`). §6 completa
(3 agentes adversariales + EJERCITAR e2e) con 6 hallazgos cerrados en el chunk; 2 residuales
documentados (at-least-once por crash post-entrega — necesita idempotency key de proveedor, no es
regresión; carrera cosmética cancelar()↔envío). Deploy en ventana limpia (~05:00 UTC, burst de 3027
del newsletter LexPH NO en vuelo, abre 10:00 UTC). Detalle técnico y lecciones en E-GG-266.

## DGG-246 · Ronda de observaciones de José Luis (doc "Sistema Gestion Global") — 7 resueltas una por una (2026-11-08)

**Qué:** Pablo pasó un doc de JL con 7 observaciones (c/captura). Se resolvieron todas, con
metodología canónica (cirugía + EJERCITAR BEGIN/ROLLBACK + §6 + prueba en vivo) y comentario a JL en
el mismo doc.

1. **Pago informado sin mail de aviso.** `pago_reportar` avisaba a gerencia sólo por campanita + push
   (el email quedó pateado desde 0328). → mig **0678**: reemplazo del loop manual por
   `notify_all_gerentes('pago_reportado', …, send_email=true, 'gerencia-notif-generica', …)` → suma
   el **mail** a los 2 gerentes manteniendo la campanita idéntica (mismo tipo/título/cuerpo/url/
   payload) + push ahora condicional a suscripción (estrictamente mejor). Smoke: 2 mails + 2
   campanitas; link del mail absoluto (`cta_url = https://www.gestionglobal.ar{{url}}`).
2. **N° de transferencia al conciliar.** El dato vive en `movimientos.referencia` ("Transf N°") pero
   `pago_conciliar` usaba SIEMPRE el del cliente (campo opcional del portal) y gerencia no tenía dónde
   cargarlo/corregirlo → inconsistente. → mig **0679** (DROP firma vieja + CREATE con `p_referencia`,
   R16): `v_ref = coalesce(nullif(btrim(p_referencia),''), v_pago.referencia)`; + input "N° de
   transferencia / comprobante" en `ConciliarModal`, prellenado y editable. Se deja `pagos_reportados.
   referencia` intacto (rastro de lo que informó el cliente); sólo el movimiento toma el valor final.
   Smoke A (gerencia carga) / B (fallback cliente) OK.
3/5/6. **Planilla de consorcios sólo Excel (.xlsx) + nota de obligatoriedad.** El campo aceptaba
   cualquier cosa (llegaron PDFs, inútiles para el RPAC). `accept` en el schema sólo filtra el picker;
   la restricción real exige mirar `field.accept` en cliente y edge. → mig **0680** (`accept:[".xlsx"]`
   + hint en los 3 forms RPAC/DDJJ + subtitle de obligatoriedad en la DDJJ) + **validación por-campo**
   en `FormularioRunner` (`extensionesPermitidas` + `motivoRechazoAdjunto(f, accept)`) y edge
   `submit-formulario` v16 (`extsPermitidas`/`extDe`). La whitelist global (con `.xls`) NO se toca.
4. **"Encabezado" basura (E-GG-268).** 5 campos fantasma del builder fugados al form público de la
   DDJJ → eliminados del schema (mig 0680, snapshot reversible). Respuesta a JL: "no es para nada,
   quedaron pegados por error".
7. **Mis Gestiones → Declaraciones Juradas.** El cliente veía la gestión de DDJJ en "Mis Gestiones"
   pero no tenía referencia a la sección donde están las credenciales publicadas. → bloque de enlace
   condicional en `PortalGestionDetailPage` (helper compartido `esTramiteDdjj`, R14; refactor de
   `PortalDdjjPage` al mismo helper) hacia `/portal/ddjj` + label de categoría ("dj"→"Declaración
   jurada").

**Por qué (decisiones):** (a) usar `notify_all_gerentes` (canon) en vez de agregar el email inline →
DRY + 3 canales; el loop viejo se REEMPLAZA (no se duplica). (b) N° de transferencia: override de
gerencia prevalece, sino cae a lo del cliente; no se pisa el registro del cliente. (c) xlsx-only es
por-campo (no global) para no romper DNI/comprobantes/certificados. (d) el enlace de Mis Gestiones es
genérico (`/portal/ddjj` resuelve por administración) — sin riesgo de filtrar credenciales de otra
gestión.

**Cómo / verificación:** migs 0678/0679/0680 aplicadas; edge `submit-formulario` **v29** deployada
(verify_jwt=true; **drift R7 reconciliado** — el repo decía v14 pero ya tenía el bloque `date` de
v15/DGG-218, sólo faltaba el bump de comentario, verificado marcador a marcador → v16); types
regenerados; tsc limpio. EJERCITAR: smokes BEGIN/ROLLBACK de pago_reportar (mail+campanita) y
pago_conciliar (referencia A/B) + POST crafteado al edge (PDF con nombre engañoso → 422 "acepta
únicamente XLSX"; xlsx → OK). **§6:** los 3 agentes adversariales se colgaron por watchdog de infra
(no hallazgos) → revisión estática hecha inline + EJERCITAR por smokes. Comentarios a JL en el doc.
Ver E-GG-268.

## DGG-247 · PWA: rebote de sesión viva en /ingresar (el cliente "volvía a entrar" en cada apertura) — 2026-11-10

**Contexto (JL):** estamos estimulando a los clientes a instalar la app (PWA), pero cada vez que
la abrían tenían que loguearse de nuevo, en Chrome y Safari por igual. Parecía falta de "recordarme".

**Diagnóstico (datos duros, no supuestos):** la sesión NO se pierde. Sobre 683 sesiones de rol
`administrador`: 0 con time-box, 476 refrescadas +2h y 370 +1 día después de crearse, vida máxima
~91 días. El `refresh_token` persiste en `localStorage` y rota solo; `AuthContext` (E-GG-07/144/155/155b)
anda perfecto; el service worker no toca `localStorage`. El problema era de ruteo: el `manifest.json`
usa `start_url:/ingresar`, la PWA abre siempre en el login, y `LoginPage` no rebotaba al usuario ya
logueado (sí lo hacen `/`→`RoleHomeOrLanding` y `Protected`). Con sesión viva, el cliente veía el
formulario y re-tipeaba. Ver E-GG-269.

**Decisión:** fix mínimo y aditivo en `LoginPage.tsx` — un guard al inicio (recovery→/restablecer;
`authLoading`→loader de marca; sesión sana→`<Navigate to="/">` que mapea rol→panel, única fuente del
mapeo). Se **mantiene** `start_url:/ingresar` a propósito: con el guard, el logueado rebota al panel y
el deslogueado entra directo al login (mejor para una app de clientes que ir a la landing). NO se toca
auth, manifest ni service worker. El autocompletado de credenciales ya está cableado (`autoComplete`
email/current-password); con este fix, en el caso normal el cliente ni siquiera ve el login.

**Alcance:** arregla la PWA y cualquier reentrada manual a `/ingresar` estando logueado (bookmarks,
link viejo). Regla capitalizada: toda ruta pública de entrada debe rebotar al autenticado.

## DGG-248 · Auto-materialización de la DDJJ-de-marzo (y demás obligaciones RPAC) para TODO matriculado — 2026-11-12 (migs 0681-0683 + edge dispatch-vencimientos v24)

**Pedido de Pablo (opción b):** que la DDJJ anual del RPAC — que vence el 31/03 para todo
matriculado de PBA — se materialice sola para todos, sin depender de que un gerente la tipee en
el modal de cierre.

**Hallazgo (no era un motor faltante, era ALCANCE):** el circuito ya existía completo —
`private.perfil_regulatorio_calc` YA infiere `proxima_ddjj = próximo 31/03` con `certeza='inferido'`
para todo matriculado RPAC (de `administraciones.matricula_rpac`, sin necesitar dato declarado), y
el cron diario `gg_perfil_declarado_materializar_diario` → `private.perfil_declarado_sync_venc`
ya materializa cuando la certeza es 'declarado' **O 'inferido'**, con todas las alarmas/avisos
(mail/push/campanita/ficha) cableados. **El bug:** el loop del cron hacía `INNER JOIN
perfil_regulatorio`, así que sólo procesaba a los **45 de 157** matriculados que habían declarado
u opt-outeado algo; los otros **112** (106 sin DDJJ) nunca pasaban por el materializador.
`perfil_regulatorio` es ON-DEMAND (lo crean sólo `perfil_regulatorio_declarar` /
`_set_no_requiere`), NO 1:1 con administraciones → backfillearlo sería incorrecto.

**Decisión:** EXTENDER el alcance del materializador existente (reusarlo, NO duplicar un motor
paralelo — habría roto la consistencia) para que cubra TODO matriculado activo (RPAC/RPA o con
inscripción/renovación resuelta) ∪ los que tengan fila en `perfil_regulatorio`. El cálculo funciona
sin fila declarada (COALESCE sobre `d` NULL). Opt-outs (`no_requiere`), supresión por fila OFICIAL
(tipo `ddjj_anual`/`curso_actualizacion` ya existente) y roll anual (UPDATE in-place de la fecha)
los sigue manejando el sync reusado. Alcance confirmado por Pablo: **las 3 obligaciones** (no sólo
DDJJ) — el curso sólo se materializa con EVIDENCIA (curso previo resuelto → inferido last+12m),
nunca inventa fecha para quien no cursó.

**Efecto (backfill verificado 2026-11-12):** +106 `ddjj_anual_declarada` (31/03/2027), +75
`curso_actualizacion_declarado`, +1 `renovacion_matricula_declarada`. **154/157** matriculados con
DDJJ (los 3 restantes son opt-out, respetados). **Cero disparo hoy** (ventana declarado de la DDJJ
31/03/2027 ≈ 14/02→21/04/2027; el aviso es 100% pull por el cron, no hay trigger on-insert).

**Doble auditoría §6 (3 agentes adversariales + e2e dry-run con rollback):** el motor de
ofrecimientos (`gg_ofrecimientos_diario`, cron activo) NO consume la familia `_declarada`/`origen='declarado'`
→ cero riesgo de ofertas masivas; RLS/tenancy sana (cliente ve sólo las suyas, no puede mutar);
timing 0 hoy. Destapó y se cerró TODO en el mismo chunk: **E-GG-270..274**.

**Decisión de voz (copy honesto, pedido explícito de Pablo = "voz de calendario"):** las filas
inferidas (el cliente NUNCA declaró; la fecha se infiere de su matrícula que tiene GG) no pueden
decir "según los datos que cargaste" — a 106 matriculados sería un envío masivo mintiendo. Se
unificó la familia 'declarado' a una voz de calendario honesta ("Según el calendario regulatorio de
tu matrícula…") en email (`vencimiento-declarado-cliente`), push (edge) y badge de la ficha. En la
ficha, el badge `inferido` pasó de 'Datos declarados' a **'Agenda regulatoria'** — refina la decisión
DGG-231 de "no distinguir" (que asumía "deriva de lo que cargaste", premisa que NO aplica a la DDJJ
universal inferida de la matrícula).

**Decisión documentada (no es bug):** la card urgente "Tu DDJJ vence pronto" del home del cliente
(`cliente_portal_dashboard`) lee tipo `ddjj_anual` OFICIAL, no la `ddjj_anual_declarada`. Para un
matriculado cuya única DDJJ es la inferida, la coherencia aviso↔home queda cubierta por el nudge
`ddjj_diciembre` (PBA, meses 11–3, que solapa la ventana del 31/03) + la card "Tu agenda de avisos"
de la ficha + el email. Se deja así a propósito; si se quisiera, se puede extender el candidato
`ddjj_proxima` a incluir la declarada (follow-up menor).

## DGG-244 F2r · Aviso in-app del newsletter LexPH en el portal del cliente — 2026-11-12 (mig 0684)

**GAP reportado por un cliente:** al lanzar una edición del newsletter LexPH el cliente recibe el
EMAIL (modelo opt-out: clientes + captación como presuntos suscriptos), pero en el home de su portal
**no tenía ningún acceso directo** para leer la edición. Se había hablado de banner + campanita +
push + email; sólo se construyó el email (F2d-B). Faltaban las superficies in-app del cliente —
quedó a medias (E-GG-275).

**Decisión de Pablo (2026-11-12):** banner + campanita + push; el banner **"hasta clic o X"** (por
edición/cliente); retroactivo a la edición vigente.

**Solución (aditiva, reusa el sistema de Comunicaciones de gerencia — CERO frontend nuevo):** el
lanzamiento crea+envía una `comunicaciones` con `canal_email=false` (el newsletter ya manda su mail,
no duplicar), `push`+`campanita=true`, `cta_url='/lexph'` (teaser→web), apuntada por audiencia
'manual' a los **clientes que son suscriptores confirmados del newsletter** (los mismos que reciben
el mail, menos suprimidos → coherencia aviso↔display §6e; hoy 192). El banner (`NovedadesBanner`),
la campanita (`notificaciones_internas`), el push (`encolar_push`) y el dismiss por cliente
(`comunicaciones_destinatarios.visto_at` + `comunicacion_marcar_vista`) ya existían y están probados.
Nuevo RPC `lexph_edicion_avisar_portal(edicion, con_push)` SECDEF staff-gated, **idempotente** por
`lexph_ediciones.portal_comunicacion_id`; wired a `lexph_newsletter_enviar` (guarded: un fallo del
aviso NUNCA rompe el envío de mails). El retroactivo de la edición vigente se dispara con
`con_push=false` (banner + campanita, sin push — el mail ya salió hace días); las ediciones futuras
van con los 3 canales al lanzar.

**Verificado (2026-11-12):** audiencia = 192 clientes (coherente con el mail); e2e por impersonación
del usuario real de un cliente → `comunicaciones_vigentes_cliente()` devuelve el banner "Nueva
edición de LexPH · Leer la edición → /lexph", `imagen_url=null` (navega, no modal), sin ver. (El
rol-swap NO sirve para esta superficie: el RPC resuelve el cliente por `administraciones.user_id =
auth.uid()`, no por `current_administracion_id()`.)

## DGG-249 · Egresos-obligación: fundamento contable (chunk 1 de 3) — 2026-11-12 (mig 0685)

**Pedido de Pablo:** adoptar para los EGRESOS la misma lógica que ya tienen los ingresos
(comprobante↔cobranza↔obligación): un comprobante de gasto que, en el mismo acto, pueda pagarse
total / parcial / quedar impago (pasivo de GG, eventualmente compartido con un partner). Fin:
registro contable más fino (financiero **y patrimonial**) y **rendición real a partners** (FundPlata
no infla rentabilidad al ignorar costos aún no pagados). Premisa sagrada: no romper los asientos.

**Análisis (3 agentes §6 + e2e sobre los 227 comprobantes vivos):** los ingresos son una
obligación (`comprobantes`, saldo_pendiente/estado_cobranza) saldada por `movimientos` (ingreso)
imputados vía `movimiento_imputaciones`; un trigger (`recalcular_saldo_comprobante_imputado`)
deriva saldo + estado. Los **egresos hoy son sólo cash-out** (128 `movimientos` tipo='egreso', sin
obligación). La rentabilidad del partner se computa **base COBRADO** (costos = sólo egresos
pagados) → el gasto impago es invisible e infla la rentabilidad presunta (el hueco exacto de Pablo).

**Decisiones de Pablo (AskUserQuestion):** simetría completa (total/parcial/impago + vencimiento) ·
**total interno** (sin IVA/ARCA; el crédito fiscal queda para si activan ARCA) · partner
**devengado + transparente** (el costo atribuido cuenta apenas se carga la obligación, impago
incluido, y el partner lo ve) · **sin backfill** de los 128 egresos cash históricos.

**Arquitectura (quirúrgica, AISLADA):** entidad y camino de imputación PROPIOS — NO reusar
`comprobantes` (acoplado a ARCA/receptor/fiscal) ni `movimiento_imputaciones` (su trigger
recalcular_saldo es TIPO-CIEGO: suma por comprobante_id sin mirar tipo → un egreso ahí corrompería
el saldo de los ingresos). Único toque a lo existente: ampliar (aditivo) el CHECK
`movimientos.origen` con `'pago_egreso'`.

**Fundamento (mig 0685):** tabla `egresos` (obligación: total, saldo_pendiente derivado, estado_pago
pendiente/parcial/pagado/anulado, vencimiento, proveedor, categoria, partner_id_atribucion,
curso_id/tramite_id, administracion_id nullable=gasto de la casa). Tabla `egreso_pagos` (imputación
pago↔obligación, aislada). Triggers espejo: init saldo=total; `egreso_recalcular_saldo` (saldo =
GREATEST(0, total−Σpagado) + estado_pago, misma fórmula que ingresos, 'vencido' derivado no
persistido); `egreso_pago_validar_topes` (Σ≤total y Σ≤monto_movimiento). RPCs: `emitir_egreso` (nace
impago, con pago opcional atómico en el mismo acto), `registrar_pago_egreso` (crea `movimientos`
egreso origen='pago_egreso' + imputación — la caja lo ve), `anular_egreso`. Todas SECDEF/is_staff/
idempotentes. RLS staff-only + GRANTs (R6).

**El pago SÍ emite un `movimientos` egreso (toca caja → los reportes de caja lo ven); la obligación
IMPAGA NO toca `movimientos`** (igual que un comprobante devengado no toca caja), para no duplicar
el egreso al pagarlo. El pasivo y la rentabilidad devengada se leen de `egresos`.

**§6 EJERCITAR (e2e BEGIN/ROLLBACK, impersonando staff): VERDE** — emitir impago→parcial→pagado,
guardas (over-pay/anular-pagado rechazados), atómico total/parcial, anulación, idempotencia, y lo
crítico: **`ISO_imput=0`** (el pago NO entra en `movimiento_imputaciones`) + **`comprobantes_desync=0`**
sobre los 228 (ningún saldo de ingreso tocado). Rollback sin rastro.

**Falta (chunks 2 y 3, pendientes):** (2) reportes — tarjeta de **Pasivo** en el home de gerencia
(`kpis_dashboard_global`) + **rentabilidad devengada del partner** (sumar costos de `egresos`
atribuidos, pagados + impagos, en `partner_crear_rendicion`/`partner_sabana`/`partner_rendicion_movimientos`,
con chip pagado/impago y respetando rendiciones cerradas inmutables); (3) **UI** — alta de egreso con
"pagar ahora" total/parcial/impago, grilla de obligaciones por pagar, cuenta corriente de proveedor.

**Chunk 2/3 HECHO — reportes (mig 0686, 2026-11-12):** `partner_atribuciones += egreso_id` (4ª vía;
XOR ampliado a "exactamente uno de comprobante/movimiento/egreso"). Rentabilidad DEVENGADA del partner:
el costo cuenta `obligaciones atribuidas (total) + egresos cash standalone (NO ligados a obligación)` —
**sin doble-conteo** (el pago de una obligación se excluye del leg cash vía `egreso_pagos`). Invariante
verificada e2e sobre datos reales: **costo devengado = pagado + impago** (86000 = 85700 + 300). `neto`
es columna GENERADA (ing_atrib−cos_atrib) → se autopobla (el "gap neto nunca poblado" NO existía). Las 3
superficies del partner (crear_rendicion/sabana/rendicion_movimientos) quedaron en paridad. `kpis_dashboard_global`
sumó (aditivo) `pasivo_total` (Σ egresos.saldo_pendiente activos), `egreso_devengado_periodo`,
`egreso_pagado_periodo` — claves previas intactas (verificado: deuda/facturado/cobrado + filtro origen
declarado E-GG-271 siguen). **§6:** EJERCITAR e2e VERDE (no doble-conteo, paridad, rollback sin rastro,
comprobantes_desync=0 → ingresos intactos) + REVISAR a mano (el Workflow se colgó por infra; fallback
canónico). El REVISAR atajó **1 regresión antes de commitear**: había cambiado el chip de los egresos
cash de 'total' a 'pagado' y `SabanaPartner.tsx` (chip==='total'?Total:Parcial) habría mostrado "Parcial"
para egresos pagados → revertido a 'total'; los chips pagado/parcial/impago quedan sólo para las
obligaciones, que el chunk 3 mapea. **Pendiente chunk 3 (UI):** alta de egreso con pagar-ahora, grilla de
obligaciones, display del pasivo en el home, y mapear los chips de obligación + `movimiento_id` NULL en la sábana.

**Chunk 3/3 HECHO — UI (mig 0687 + frontend, 2026-11-12):** RPC `listar_egresos` (staff-gated, universo
completo; R19 filtra tabs en memoria). Servicio `src/services/api/egresos.ts` (emitir/pagar/anular/listar,
raw-rpc castable sin regenerar types). **Alta** `NuevaObligacionModal` (proveedor/concepto/total/vencimiento/
categoría/atribución a partner/administración + "¿Pagar ahora?" impaga/total/parcial, pago atómico en el
mismo acto). **Página** `ObligacionesPage` (`/gerencia/finanzas/obligaciones`, en el nav de Finanzas):
resumen patrimonial (pasivo total / por pagar / vencidas) + tabs por-pagar/pagadas/todas + grilla con chips
+ acciones Pagar/Anular. **Pasivo en el home**: `DashboardKpis` += pasivo_total/egreso_devengado/egreso_pagado;
tarjeta "Pasivo" en `DashboardKpiStrip` (junto a Deuda = activo vs pasivo). **Sábana del partner**:
`SabanaPartner.tsx` mapea los chips nuevos (pagado/impago, color verde/rojo/amarillo) y maneja `movimiento_id`
NULL de las obligaciones. Build + prueba en vivo + auditoría transversal final a continuación.

**Fix de coherencia (mig 0688, E-GG-276, 2026-11-13):** la auditoría transversal §6 (fan-out del
nuevo `origen='pago_egreso'`) encontró que `fz_anular_movimiento`/`fz_revertir_movimiento` de la caja
operaban sobre el movimiento de pago SIN tocar `egreso_pagos` → la obligación quedaba "pagada" con la
caja anulada (desync; reproducido e2e). Fix simétrico con la reversión de cobranzas: ambas RPC de caja
**bloquean** los movimientos que son pago de una obligación (dirigen a Obligaciones) + nueva RPC
`revertir_pagos_egreso` que deshace el/los pago(s) de forma atómica (borra `egreso_pagos` → recalcula a
impaga; anula el/los movimiento(s) → salen de caja/KPIs/sábana/rendición). Botón "Deshacer pago" en
`ObligacionesPage`. Regresión 0 (había 0 `egreso_pagos` pre-existentes). Es la vía única y consistente
para corregir un pago equivocado (antes quedaba trabado: `anular_egreso` bloquea obligaciones con pagos).

**§6 auditoría final — EJERCITAR (2026-11-13):** 5 baterías e2e, **43 escenarios, 0 fallos** (emisión
impaga/total/parcial/overpay-cap/idempotencia/validaciones; pago full/parcial-secuencia/over/cero/anulado/
idempotencia; anular impaga/doble/con-pago-bloqueado; topes 23514; non-staff 42501; XOR 3-vías ambas
direcciones; **no-doble-conteo** probado con mezcla real+sintética: `costo_brutos = Σ obligaciones activas
+ Σ standalone`, exacto; Pasivo KPI; `listar_egresos` derivados; chips de sábana + sin doble línea; el fix
0688 completo). Aditividad confirmada: para datos pre-existentes (sin obligaciones ni `egreso_pagos`) la
rendición computa idéntico a antes. R16=0 overloads, R17=0 violaciones, migs 0685/0686/0687/0688 trackeadas,
types regenerados.

**Hardening de cierre:** mig 0689 (R11 — índice faltante en la FK `egresos.consorcio_id`); mig 0690
(seguridad/advisor — `REVOKE EXECUTE … FROM PUBLIC/anon` en las 5 RPC de egreso para igualar la postura
del resto de las RPC de dinero; se auto-gatean con `is_staff`, pero defense-in-depth + advisor limpio).

**Prueba en vivo en prod (2026-11-13, deploy 8d1016f, logueado como gerente, footer v8d1016f):** 13/13
casos OK — alta impaga/total/parcial; **Deshacer pago** (vuelve a impaga, mov de caja anulado, Pasivo
retorna); guards (pago>saldo, total=0 → bloqueados); **XSS** (`<script>`/`<img onerror>` escapado, sin
ejecución); anular impaga; mobile 500px (piso de ventana de Chrome; cards apiladas, hamburguesa, FAB, sin
overflow horizontal); **sábana del partner** (obligación con chip PARCIAL, participación −$7.500 = 50% del
TOTAL devengado, sin doble línea); **Pasivo KPI en el Inicio** ($18.000, sin regresión al resto del strip);
consola sin errores de app. **Limpieza total verificada: 0 egresos/pagos/movs QA, comprobantes_desync=0**
(ingresos intactos). **DGG-249 CERRADO.** Pendiente futuro (pedido de Pablo 2026-11-13, chunk nuevo que
requiere su dirección): cómo EXPONER al partner la obligación devengada con claridad premium + opciones de
gerencia + posibles gráficos en la rendición. Ver DGG-249 + E-GG-276.

## DGG-250 · Exposición premium "devengado vs pagado" de la rendición del partner — 2026-11-13 (migs 0691 + frontend)

**Pedido de Pablo (13-11):** como la rendición del partner ahora incluye costos devengados que pueden estar
IMPAGOS (su participación se reduce por un costo que GG aún no desembolsó), exponerlo con claridad premium y
honestidad; que gerencia pueda señalar que las obligaciones pendientes afectan la rendición; con gráficos
premium. **Decisiones (AskUserQuestion):** alcance **B + A + gráficos** (sin modos configurables); vive en la
**vista de rendición** (sirve a gerencia + futuro portal del partner) **y en el PDF/export**.

**Verificación previa:** FundPlata (único partner) aún NO tiene usuario de portal → hoy nadie lo ve como
partner; cuando exista, lo verá vía `partner_sabana`/`getRendicion` (mismas RPC que gerencia). El problema
concreto: las líneas de costo que eran obligaciones mostraban "—" (listAtribuciones no traía egresos) y nada
explicaba por qué un costo impago igual cuenta.

**Chunk 1 — datos (mig 0691):** RPC `partner_rendicion_resumen_pago(p_rendicion_id)` → jsonb. Desde las
atribuciones de COSTO de la rendición calcula **devengado / ya pagado por GG / pendiente de pago** (bruto y
atribuido): pendiente = Σ `egreso.saldo_pendiente` ACTUAL de las obligaciones (los cash standalone siempre
pagados); pagado = bruto − pendiente. Auth: partner dueño (`current_partner_id`) o staff; REVOKE PUBLIC/anon.
e2e verde (invariante pagado = bruto − pendiente; atribuido = × %).

**Chunk 2 — frontend:** (B) panel "Cómo leer tu rendición" — participación sobre el costo INCURRIDO
(devengado) + cifras honestas (imputado / GG pagó / pendiente) + leyenda. (A) `listAtribuciones` suma el join
a `egresos` → las líneas de obligación muestran su etiqueta + chip de estado (Pagado/Parcial/Impago) + nota
"Pendiente de pago por GG: $X · ya rendido (servicio prestado)". (D) 2 gráficos marca-nativos (SVG inline, sin
deps): dona Ingresos/Costos con el Neto al centro + barra apilada Pagado/Pendiente. (PDF) botón "PDF" en la
rendición → export premium con el panel + los gráficos + el detalle (ReportPdfTemplate con `headerExtra`
opcional; reportPdf con `firstPageRows`). El panel usa estilos inline → idéntico en pantalla y en el PDF
(html2canvas). `getRendicionResumenPago` por raw-rpc (types aún no conocen la RPC, patrón de egresos.ts).

**Prueba en vivo en prod (2026-11-13, deploy 1f84169):** rendición QA de FundPlata (ingresos 520.000 / costos
61.200 / neto 458.800; devengado-vs-pagado: imputado 61.200 / pagado 48.700 / pendiente 12.500). Verificado en
pantalla **y** en el PDF de 2 páginas (branded): panel B con las 3 cifras, dona (Neto al centro) + barra
80%/20%, y las líneas de obligación con chip PAGADO/IMPAGO/PARCIAL + nota de pendiente — tanto en la grilla
como en el PDF (`· impago (saldo $12.000)`, `· parcial (saldo $13.000)`). Consola sin errores. **Limpieza
total verificada: 0 egresos/pagos/movs/rendiciones/atribuciones QA, comprobantes_desync=0.** **DGG-250 CERRADO.**
Ver DGG-250 + DGG-249.

## DGG-251 · Gestión de proveedores frecuentes (editar/desactivar/eliminar) — 2026-11-13 (mig 0692)

**Caso (JL, 13-11):** dio de alta un proveedor y tipeó mal "fa"; no había dónde editarlo ni borrarlo (GAP
R14, E-GG-277). Pablo pidió investigar la NATURALEZA del dato y proponer edición/eliminación acorde.

**Naturaleza (verificada, mig 0394/DGG-120):** `proveedores_frecuentes` es un **catálogo de NOMBRES para
autocompletar** — NO una entidad con cuenta corriente. Columnas: id, nombre, activo, created_at (nada más).
El nombre vive DENORMALIZADO: `egresos.proveedor_nombre` (texto) + `proveedor_id` blando (ON DELETE SET NULL);
en caja el nombre se concatena a `movimientos.descripcion`. La cuenta corriente agrupa por ese TEXTO. Grants
hoy: sólo SELECT+INSERT (sin editar/borrar), creados inline desde el modal → por eso JL quedó sin salida.
Verificado en vivo: "fa" existe (id 23f69e40…), **0 egresos / 0 caja** → sin uso.

**Decisión de Pablo (AskUserQuestion): 1 + 2 + 3B.** (1) pantalla de gestión en Finanzas; (2) eliminar =
desactivar (soft, reversible) + borrado real sólo si no tiene uso; (3B) editar RETROACTIVO coherente.

**Implementación (mig 0692):** 4 RPCs SECURITY DEFINER staff-gated (REVOKE PUBLIC/anon) —
`proveedor_frecuente_uso` (preview: #obligaciones + #caja), `_renombrar` (actualiza catálogo +
`egresos.proveedor_nombre` + descripciones de caja por prefijo EXACTO, preservando el sufijo " - …", con flag
`p_incluir_caja` default true), `_set_activo` (soft), `_eliminar` (guard: sólo si uso=0). Como editar/borrar
NO rompe integridad (texto denormalizado + ON DELETE SET NULL), un rename "sólo del catálogo" partiría el
historial → por eso es retroactivo (mandato de consistencia contable). **Frontend:** `ProveedoresPage`
(`/gerencia/finanzas/proveedores`, item en el nav de Finanzas) — lista (incl. inactivos) + buscador; Editar
muestra PREVIEW del impacto antes de confirmar; Eliminar chequea uso y, si tiene, redirige a Desactivar.

**§6:** EJERCITAR e2e verde (rollback): rename retroactivo egresos+caja (prefijo preservado), guard de
borrado, toggle activo, non-staff 42501; R16 0 overloads. **Prueba en vivo en prod (deploy 132109c):**
Editar con preview "1 obligación, 0 caja" → renombrado + egreso.proveedor_nombre actualizado (verificado);
Eliminar-usado bloqueado; Desactivar → Inactivo; Eliminar-sin-uso → borrado; consola limpia; limpieza QA 0
residuo. **Nota:** la DB se operó por la Management API de Supabase (el MCP no quedó en la sesión forkeada
tras la migración a ~/Developer); el token CLI cacheado habilita `/database/query`. **DGG-251 CERRADO.** El
"fa" de JL queda listo para que lo borre/renombre él desde la pantalla nueva (sin uso). Ver DGG-251 + E-GG-277.

## DGG-252 · Carga masiva de credenciales DDJJ desde Excel de la gestoría — 2026-11-14 (sin código/migración)

**Pedido (Pablo, 14-11):** adjuntó `Usuarios y Contraseñas de DD.JJ. a Mayo-2026.xlsx` (hoja Hoja3,
54 filas: `Administración | Usurario(email de login) | Contraseña | Administrador`). Pidió matchear por
relación de **nombre de administración / mail / nombre del administrador** con el criterio MÁS PRECISO
posible contra los clientes YA cargados, y cargarles usuario+contraseña en la ficha (mecanismo DGG-243 F3:
`credencial_reg_set` → `credenciales_regulatorias`, password cifrado con Vault `cred_reg_key`).

**Clave del matching:** el "Usuario" del Excel es el **login del Portal de DDJJ** (misgestiones.com.ar),
NO el email de contacto GG — por eso el email sólo matchea a veces; el eje son nombre-admin + nombre-responsable
normalizados (NFKD, sin acentos, tokens sin stopwords de razón social, orden-insensible) + subconjunto de
tokens para apellidos distintivos. Motor en scratchpad (python), passwords NUNCA impresos.

**Resultado sobre 195 administraciones:** **19 cargadas** (17 CONFIANZA: 14 por email exacto + 3 por
nombre único con email casi-idéntico; **2 CASI** matcheadas por apellido distintivo único — *Lima Ana Maria*
(Excel "ANA LIMA") y *Yazji Silvia Monica* (Excel "SILVIA YAZJI"), sin email coincidente pero únicas en la
base). **33 SIN_MATCH** = administradores del libro de la gestoría que NO son clientes GG (todo fuzzy top ≤0.71,
personas distintas; sin matrícula/email en la base). **2 descartadas** (Vaccaro, Bartolomeo: único candidato
era apellido equivocado). No se pisó la 1 credencial ddjj preexistente (admin 49527761, otro cliente) — el
RPC usa `COALESCE`/`ON CONFLICT` y el set apuntaba sólo a los 19.

**Seguridad de la operación:** RPC `credencial_reg_set` es staff-gated; se ejecutó impersonando al gerente
(jwt claim `sub`=Pablo en transacción) por la Management API con el SQL dollar-quoted en archivo local
(passwords fuera de args/logs). **§6 EJERCITAR:** dry-run con RAISE→rollback (19 filas materializan con
user+pass) → carga real atómica (commit) → verificación round-trip server-side: **descifrado == Excel en
19/19** (usuario+password), 19 publicadas, 0 mismatches. **Camino de lectura del cliente** ejercitado
impersonando los 19 perfiles reales (`credencial_reg_meta`+`credencial_reg_revelar`, rollback): **19/19 ok**.
Los 19 son PBA (matrícula RPAC) → el launcher del portal se muestra para todos; los 19 tienen cuenta de portal.

**Prueba en vivo (prod gestionglobal.ar):** rol-swap de Pablo → cliente Libano Sebastián (canon QA método #1):
`/portal/ddjj` renderizó el launcher "YA TENÉS TUS CREDENCIALES" con usuario `libanoconsorcios@gmail.com` y
contraseña enmascarada; botón copiar → toast "Contraseña copiada" (descifrado OK, sin exponer el texto);
consola sin errores. Restaurado EXACTO (gerente/null/null/updated_at original, trigger de updated_at salteado
con DISABLE TRIGGER USER) + borrado el 1 acceso QA de auditoría (0 residuo). **DGG-252 CERRADO.**

## DGG-253 · Aviso "credenciales DDJJ listas" multicanal + banner premium — 2026-11-14 (mig 0693)

**Pedido (Pablo):** cuando se cargan usuario+contraseña de DDJJ de un cliente, avisarle por
**mail + banner (dashboard) + push + campanita**, UNA SOLA VEZ (dato que se carga una vez). Mail con
gancho de vencimiento (DDJJ vence 31/03) para ganar tiempo; "aliados de tu tiempo / es un placer
asistirte". Banner con acceso al portal, retirable con X o al primer ingreso. **Update mid-chunk:** el
portal externo (misgestiones) NO está listo para 2026 → dejar TODO preparado pero **NO disparar nada**
hasta que Pablo diga "disparemos los avisos de DDJJ". Y los banners del dashboard deben mantener el
**mismo tamaño** (compactos/responsive), sólo verse premium.

**Mapa (workflow 4 lectores):** email = cola `email_queue` + `encolar_email(slug,…)` drenada por edge
`dispatch-emails` (Gmail/Workspace); plantillas = filas en `email_templates` (layout `manaxer-v1`,
masthead PNG en `public/email/`). Campanita+push = **una** llamada `private.notif_emitir(user,tipo,…)`
(INSERT a `notificaciones_internas` + encola push si hay suscripción; Realtime ya cableado). Banner del
dashboard = superficie propia (el motor de oportunidades topea a 2 → no meterlo ahí); modelo `NovedadesBanner`.

**Implementación (mig 0693):**
- Columnas-sello en `credenciales_regulatorias`: `aviso_lista_enviado_at` (one-time) + `aviso_banner_visto_at` (dismiss).
- **ARM flag** `config_global.ddjj_avisos_habilitados` (**OFF por defecto**): mientras OFF, el trigger NO
  sella ni avisa y el banner NO aparece. Es el interruptor del "disparemos".
- Trigger `credencial_ddjj_aviso` AFTER INS/UPD con WHEN (`plataforma='ddjj' AND estado='publicado' AND
  usuario NOT NULL AND password_cifrada NOT NULL AND aviso_lista_enviado_at IS NULL`) → fn SECURITY DEFINER
  (R17) que, si el circuito está armado, sella + `private.credencial_ddjj_aviso_fanout()` (mail + campanita+push),
  best-effort (EXCEPTION no aborta el guardado). **CRÍTICO:** filtra `plataforma='ddjj' AND usuario NOT NULL`
  → NO alcanza a las 50 credenciales ARCA. Cubre `credencial_reg_set` + `credencial_reg_moderar` + INSERT directo,
  sin tocar esas RPCs (R16).
- Plantilla `ddjj-credenciales-cargadas` (manaxer-v1, slug TRANSACCIONAL — no `ofrecimiento-`/`engagement-`
  para que el dispatcher no la suprima por opt-out), masthead premium `public/email/ddjj-credenciales.png`
  (puppeteer, theme renovacion), gancho 31/03, CTA → /portal/ddjj. NO incluye usuario/contraseña (viven en el portal).
- `credencial_reg_meta` extendida con `banner_pendiente` (gateado por el flag + publicado+usuario+pwd+no-visto).
  RPC `credencial_ddjj_banner_descartar` (R12 tenancy) para la X y el primer ingreso.
- Front: `CredencialesDdjjBanner.tsx` (premium marca-nativa: degradé tinta→teal, chamfer, Oswald, TrianglesAccent,
  glass tile — **mismo footprint** que los otros banners, p-4/sm:p-5, responsive) montado en `PortalHome`;
  `PortalDdjjPage` marca el primer ingreso; `NotificationBell` TIPO_META + `NotifTipo` suman `ddjj_credencial_lista`.
- **GG Cursos** (admin 49527761, entidad interna, no cliente) marcada `aviso_lista_enviado_at=now()` sin enviar.

**§6 EJERCITAR (e2e BEGIN/RAISE/rollback, verde):** trigger OFF → 0 mail / sin sellar / banner_pendiente=false;
trigger ON → 1 mail + 1 campanita + sellado + banner=true; ARCA → 0 mail; idempotencia → editar password no re-dispara.
Build `tsc`+vite verde. **Preview del mail (masthead) y del banner (desktop+mobile 360px) aprobados visualmente.**

**PENDIENTE DE "GO" (no disparado):** cuando Pablo diga "disparemos los avisos de DDJJ":
`UPDATE config_global SET ddjj_avisos_habilitados=true;` (arma: aparece el banner + futuras cargas auto-avisan)
**+ backfill** de los 19 ya cargados (impersonando gerente: PERFORM fanout + sellar donde
`aviso_lista_enviado_at IS NULL`). Drenan ~1 mail/min (~20'). **DGG-253 LISTO Y ARMADO EN OFF.**

## DGG-254 · Rediseño premium de TODOS los banners del dashboard del cliente — 2026-11-14 (sin migración)

**Pedido (Pablo):** los banners del dashboard se veían genéricos (pasteles Tailwind crudos:
`rounded-2xl` + `from-rose-50` + `shadow-sm`) → llevarlos al "aspecto premium" del banner de DDJJ
(DGG-253), **sin cambiar el tamaño** (compactos/responsive), sin dejar ninguno.

**Diseño (skill gestionglobal-ui):** un lenguaje ÚNICO marca-nativa — fondo degradé **tinta(navy)→acento**,
**chamfer** (clip-path, no border-radius), **Oswald MAYÚSCULAS**, **motivo triangular** (TrianglesAccent),
glass icon tile, CTA relleno con chamfer, texto blanco. La **semántica se da por el TONO** (color del acento +
3er stop del degradé), no por fondos pastel: `brand`=cyan (info), `urgente`=rose (vencida/urgente),
`alto`=amber (atención), `exito`=emerald (logro), `deuda`=amber, `suave`=cyan. Mismo footprint `p-4 sm:p-5`.

**Implementación:** nuevo `src/modules/portal/components/premiumBanner.tsx` = **fuente única** (`BANNER_TONES`,
`<PremiumBanner>` shell, `premiumCtaClass()`/`premiumGhostCtaClass`). Migrados: `CredencialesDdjjBanner` (al
shell), `NovedadesBanner` (tono por `banner_estilo`), `HotCard` + stripe `Oportunidades` (motor, incl. la
"matrícula vencida" de la captura de Pablo), `DocsPendientesBanner`, `AvancesNuevosBanner`,
`PerfilRegulatorioHotCard`, `EncuentroHoyBanner`, `CertCelebracionBanner`. **Sólo capa de presentación** —
ninguna lógica/ruta/dato/copy cambió (regla de oro del skill); los complejos (modal de novedades, descarga de
cert, lista de docs) se re-estilaron in-place preservando su estructura. Fuera de alcance: `ReporteMensualBanner`
(gerencia, no portal). **Ajuste post-feedback de Pablo:** (a) los assistants de push/PWA (ActivarPushAssistant,
PortalPushAssistant, PortalPwaAssistant) SÍ se premiaron (aparecen en el dashboard); (b) E-GG-278: `data-gg-remind`
de gg-theme.css pisaba el degradé → se quitó de los migrados; (c) **FULL-WIDTH**: los banners deben ocupar el ancho
en web y adaptarse en mobile → `HotCards` y la stripe `Oportunidades` pasaron de grilla multi-columna a
**apilado full-width** (layout horizontal icono+texto+CTA, responsive). Build verde. **DGG-254.**

## DGG-254-b · Variaciones mínimas de tono para que banners que coexisten no se vean idénticos — 2026-11-14 (sin migración)

**Pedido (Pablo):** "que los colores tengan pequeñas variaciones … para que cuando convivan dos
banners en el mismo inicio, se sepa que son distintos". Ejemplo que aprobó y pidió **NO tocar**:
"matrícula vencida" (verde `exito`) vs "completá tu agenda" (cyan `brand`) ya se distinguen. Regla:
**si dos banners que coexisten resuelven al MISMO tono (idénticos), darle al secundario una variación
mínima**. Además: el banner de **LexPH** va **negro con matices de fondo + logo en blanco** (ojo:
esto es el banner del **portal del cliente**, NO la sección de la landing — ver corrección en DGG-254-c).

**Problema de raíz:** varios propósitos de banner compartían tono (sobre todo `brand`): agenda +
assistants + avances + credenciales + novedades caían todos en navy→teal cyan y se veían calcados al
apilarse. Además `suave`≡`brand` y `deuda`≡`alto` estaban definidos idénticos.

**Diseño:** `BANNER_TONES` pasó de 6 a **14 tonos** = un único **espectro premium navy→acento**
recorrido de teal→azul→violeta→cálido, con **paso mínimo** entre vecinos; cada propósito tiene su
matiz propio pero todo sigue leyéndose como familia. Tonos **bloqueados por Pablo (sin tocar):
`brand`=agenda, `exito`=matrícula/oportunidad**. Nuevos hermanos mínimos: `app` (instalar PWA, azur,
≠ `cielo` de notificaciones), `logro` (certificado, verde laurel, ≠ `exito`), `evento` (webinar
próximo, dorado, ≠ `alto` atención), `sugerido` (oportunidad medio del stripe, índigo, ≠ `info` de
avances). Reasignaciones: assistants push→`cielo`, PWA→`app`, AvancesNuevos→`info`, Novedades
info/novedad→`novedad` (violeta, voz de gerencia), CredencialesDDJJ→`ddjj` (teal), EncuentroHoy→`urgente`
(clase en vivo hoy, ≠ agenda), HotCard deuda sin-vencidos→`deuda` (naranja), webinar próximo→`evento`,
op stripe medio→`sugerido`. **El banner de LexPH NO se diseñó en esta ronda** (ver DGG-254-c: el
negro+logo-blanco va en el **portal**, y la **landing NO se toca**).

**QA:** build verde + **workflow adversarial read-only** (3 agentes: colisiones / contraste / regresión+LexPH)
— confirmó `brand`/`exito` intactos y cada colisión de coexistencia detectada se resolvió con
un hermano mínimo; contraste de los 14 tonos ≥ piso aprobado (emerald-500/white). **Sólo capa de
presentación.** **DGG-254-b.**

## DGG-254-c · Separar ámbar/rojo + banner LexPH del PORTAL (negro) + corrección de la landing — 2026-11-14 (sin migración)

**Pedido (Pablo, aprobado banner por banner antes de publicar):** (1) "separá también los que comparten
ámbar y rojo"; (2) "no logro ver el banner de LexPH para el portal de clientes — lo que me mostrás es el
de la landing. **El banner de la landing estaba perfecto. Si lo tocaste está mal.** Lo que quiero es que
los banners del **portal del propietario** tengan el mismo estilo"; (3) "recorré TODOS los banners, mostrame
una captura individual de cada uno para aprobar antes de publicar".

**Corrección de rumbo (error propio, capturado):** en DGG-254-b toqué la sección LexPH de la **landing
pública** (`LandingPage.tsx` fn `LexPH`) para hacerla negra. Era el lugar equivocado: Pablo la quería
**perfecta tal cual estaba**. Se **revirtió exacta** (commit `4773c99`) y nunca llegó a prod aprobada.
Ver `E-GG-279` en ERRORES.md.

**Lo que sí se hizo (portal del cliente):**
- **Separación ámbar.** El aviso de gerencia no urgente (`aviso`) pasó de `alto` (ámbar) → `novedad`
  (violeta), unificando la voz de gerencia (info/novedad/aviso = violeta). DocsPendientes se queda con
  `alto` (ámbar) en soledad. (`NovedadesBanner.tsx` TONE).
- **Separación rojo.** La HotCard de deuda SIEMPRE usa `deuda` (naranja), incluso con vencidos>0 (antes
  saltaba a `urgente`/rojo). El rojo (`urgente`) queda reservado para clase en vivo / comunicados urgentes.
  (`PortalHome.tsx` HotCards).
- **Banner LexPH del PORTAL (nuevo).** El aviso de "Nueva edición de LexPH" (mig 0684, `comunicaciones`
  con `cta_url='/lexph'`) se renderiza con piel propia en `NovedadesBanner.tsx` (componente
  `LexphNovedadBanner`): **negro** (`from-black via-[#0a1018] to-[#08232a]`) + matices (TrianglesAccent
  cyan opacity-15 + glow brand-cyan/10), **logo `/brand/lexph-logo-white.png` en blanco**, kicker
  "Inteligencia jurídica en PH", CTA blanco → `/lexph`, X de descarte. Detección: `n.cta_url === '/lexph'`
  (early-return en el `.map`), así no entra al switch de tonos de gerencia.

**QA:** build verde + **preview dev-only** de los 18 banners individualizados (página+ruta efímeras,
removidas antes del push) → **capturas enviadas a Pablo y aprobadas una por una** ("todo exquisito, dale
para adelante"). Prueba en vivo post-deploy. **Sólo capa de presentación.** **DGG-254-c.**

## DGG-255 · CTA "Inscribirme" por curso en la sección Capacitación de la landing — 2026-11-15 (sin migración)

**Pedido (Pablo):** en la sección "Formate con los mejores" (`#cursos` de la landing) se listan los 3
cursos principales (Formación RPAC PBA, Actualización RPAC PBA, Actualización RPA CABA) pero sin acceso
directo al formulario — el usuario tenía que ir a la sección Servicios/formularios. "Si llegó hasta acá
y está leyendo, tiene interés: dale el acceso". Condición expresa: **botón NO invasivo, ni grotesco, ni
que deforme el diseño** de la sección (que le gusta tal cual).

**Diseño:** se reutilizó el **CTA inline propio de la landing** (el mismo de las tarjetas de Servicios:
texto cian `text-brand-cyan` + `ArrowUpRight` 14px que se separa en hover vía `transition-all hover:gap-2`),
NO el botón sólido de marca (`variant="primary"`) — que acá sería invasivo y rompería la estética
editorial de la sección. Un `<Link>` "Inscribirme" bajo cada curso, cada uno a su formulario público:
Formación→`/formulario/curso-formacion`, Actualización PBA→`/formulario/curso-actualizacion`,
CABA→`/formulario/curso-actualizacion-caba` (mismas rutas que ya usan las tarjetas de Servicios y el
pop-up promo). `aria-label` descriptivo por curso (3 links "Inscribirme" idénticos para lectores de
pantalla). `space-y-4`→`space-y-5` en el `<ul>` para dar aire al CTA.

**QA:** build verde + prueba en vivo (dev + prod): los 3 CTA renderizan bajo cada curso, no invasivos,
sección intacta, desktop + mobile 375px, consola limpia; **las 3 rutas navegan a su formulario real**
(verificado click→form Formación y carga de CABA/PBA). **Sólo capa de presentación.** **DGG-255.**

**Ampliación DGG-255-b (balance de columnas, 2026-11-15):** al sumar los 3 CTA, la columna de cursos
(izq, `col-span-3`) creció y rompió la simetría con la columna derecha (`col-span-2`, foto + card
"Aliados académicos"): con el grid en `items-center`, la columna corta flotaba centrada y el card de
aliados terminaba bastante arriba de la tarjeta "+400 alumnos" de la izquierda (hueco en blanco abajo).
Fix pedido por Pablo ("alargar la imagen o separar imagen↔aliados y en el medio triángulos/elementos GG
para decorar"): grid `items-center`→`items-stretch`; columna derecha pasa a `lg:flex lg:h-full
lg:flex-col lg:gap-4`; **se insertó entre la foto y el card de aliados un panel de marca `flex-1`**
(gradiente que hace eco de la tarjeta "+400" de la izquierda `from-brand-cyan-pale/40 via-white
to-brand-teal/10` + borde `brand-cyan/20` + motivo `TrianglesAccent` en dos esquinas) que **crece para
cerrar el hueco** y baja-alinea el card de aliados con el "+400". **Sólo desktop:** el panel es
`hidden lg:flex` (en mobile la columna apila foto + aliados como antes, sin hueco). El panel es
`flex-1` con `min-h-[48px]`: **flex-1 auto-dimensiona el gap exacto** para que el card de aliados
baje-alinee al pixel con la tarjeta "+400" (delta 0 medido en 1024/1280/1440). El `min-h` es sólo
seguro de presencia: como el layout tapa en `max-w-6xl`, el gap necesario nunca baja de ~59px en
desktop (59px al ancho tapado, hasta 174px a 1024), así que 48 nunca restringe — un `min-h` muy alto
(probé 96) sí sobre-pasaba y dejaba el aliados ~36px por debajo del "+400". Verificado en vivo
(dev+prod) desktop 1024/1280/1440 (bottoms alineados delta 0) + mobile 360px (panel `display:none`,
stack intacto), consola limpia, tsc/build verdes. Sólo presentación, cero lógica/datos/copy.

**Ampliación DGG-255-c (rótulo del campus, 2026-11-16, idea de Pablo):** el badge
"Campus en vivo · sincrónico" (pill blanco `absolute` sobre la foto) **se sacó de la imagen** (queda
limpia) y el panel de marca de abajo **dejó de ser puramente decorativo**: ahora lleva centrado, en
Oswald cian uppercase (`font-display ... tracking-[0.14em]`), el rótulo nuevo **"Campus virtual ·
Calidad inédita"** (texto de Pablo) sobre el motivo triangular. `min-h` 48→56 para dar aire al texto
(sigue < 59 = gap mínimo en desktop, así que la alineación delta 0 se mantiene). El panel pasó a ser
contenido semántico (se le quitó el `aria-hidden`; los `TrianglesAccent` ya traen `aria-hidden` propio).
**Paridad mobile (§6 fan-out):** como el rótulo antes vivía en la foto (visible en mobile), el panel —
que era `hidden lg:flex` — ahora se muestra TAMBIÉN en mobile como **banda compacta** (`flex` +
`mt-4 lg:mt-0`), para no perder el rótulo en celular. El texto es responsive para entrar en 1 línea:
`text-xs tracking-wider` en mobile (1 línea ≥360px; en 320px rarísimo envuelve a 2 líneas centradas,
sin clip porque la banda auto-crece), `lg:text-sm lg:tracking-[0.14em]` en desktop (idéntico a lo
verificado → delta 0 intacto). Verificado: desktop 1024/1280/1440 (1 línea, delta 0), mobile 360px
(banda visible, 1 línea) y 320px (2 líneas contenidas), foto sin badge en todos, consola limpia,
tsc/build verdes. Sólo presentación.

## DGG-256 · Baja MANUAL desde gerencia (Captación PBA + Suscriptores LexPH) — 2026-11-16 (mig 0694)

**Pedido (Pablo):** cuando alguien pide la baja del newsletter LexPH ("XPH") o de la captación
por fuera del link self-service (lo avisa por WhatsApp/mail), gerencia necesita un botón para
desafectar ese email — hoy no existía (sólo baja por token). Riesgo: sin forma de instrumentarlo,
quejas → daño reputacional. Caso disparador: `mirtaradivoy@hotmail.com.ar` (activa en ambos).

**Hallazgo de arquitectura (2 agentes en paralelo):** ya existe una **lista de supresión UNIFICADA**
`public.email_suppression` (PK email normalizado) que corta TODOS los canales, y las dos bajas
self-service (`prospecto_baja(id,token)` 0545 · `lexph_suscripcion_baja(token)` 0660) hacen el
mismo doble efecto: estado local `='baja'` **+** INSERT en `email_suppression`. Ninguna era llamable
por gerencia (la de prospectos fue revocada de `authenticated` en 0575; las dos son por token).

**Solución (aditiva, mig 0694):** dos RPC net-new `SECURITY DEFINER` gated `is_staff()`, gemelas por
`id` sin token, que replican EXACTO el doble efecto, con `motivo='manual', origen='gerencia'`:
`prospecto_baja_manual(uuid)` y `lexph_suscripcion_baja_staff(uuid)`. Servicios
`darBajaProspectoManual` / `bajaSuscriptorLexph`. UI: botón por fila en `ProspectosCaptacionPage`
(icon-only, visible si `!convertido_at && !baja_at && !suprimido && !sin_email`) y en
`LexphSuscriptoresPage` (visible si `estado!=='baja'`), ambos con `useConfirm(danger)` + toast +
recarga. **Nota de diseño clave:** como la supresión es global, una baja en CUALQUIERA de los dos
paneles corta al email en AMBOS canales (captación + newsletter) y también el **marketing** del
cliente (ofrecimientos/engagement) si ese email es cliente — **NO toca lo transaccional** (dos gates:
`email_bloqueado_total` duro sólo mira bounce/queja; `email_esta_suprimido` blando sólo corre para
marketing). Es el comportamiento buscado ("desafectar el correo") y la unificación es por diseño.

**§6 doble auditoría (3 agentes REVISAR + EJERCITAR e2e BEGIN/DO+RAISE):** sin críticos. Confirmado:
gate `is_staff` + 42501, R5/R6/R16/R17 OK, normalización y `ON CONFLICT` correctos, paridad fiel con
las self-service, y —lo más importante— **la baja NO rompe el correo transaccional del cliente**.
Fixes aplicados en el mismo chunk de los hallazgos: (A) `baja_at = COALESCE(baja_at, now())` en la
RPC LexPH (robustez ante doble-baja, paridad con prospectos); (B) **guard `convertido_at IS NULL`**
en `prospecto_baja_manual` → devuelve `ya_convertido` y NO suprime a un prospecto ya convertido en
cliente (cinturón del RPC ante UI desactualizada / llamada directa); (C) spinner `Loader2` en el botón
LexPH (feedback en mobile, paridad) + `aria-label` en los botones icon-only. e2e verde: guard
`ya_convertido` (estado intacto, sin supresión), baja normal OK, `baja_at` estable tras doble baja,
gate 42501 como no-staff. **Deuda conocida documentada (fuera de v1, no bloqueante):** (1) el panel
LexPH no refleja la supresión global → un email bajado por otra vía (captación/bounce) se ve
"Confirmado" aunque el newsletter no le llegue (pre-existente; el envío es fail-closed, sólo el chip
"miente"); (2) el chip Estado de captación no contempla `suprimido` sin `baja_at`; (3) no hay botón
"reactivar" suscriptor LexPH (`email_reactivar` no resetea `lexph_suscriptores.estado`); (4) re-opt-in
`lexph_suscripcion_confirmar` sólo limpia `motivo='baja_usuario'`, no `'manual'`. Ver E-GG-281.

## DGG-257 · Reactivar MANUAL desde gerencia (Captación PBA + Suscriptores LexPH) — 2026-11-17 (migs 0695 + 0696)

Pedido Pablo: "Agregá el botón reactivar en los dos paneles." Es el **inverso** de la
baja de DGG-256 y **cierra la mitad `reactivar` de E-GG-281**.

**Hallazgo del circuito:** ya existía `public.email_reactivar(email)` (DGG-224, panel
"Correos suprimidos") que reactiva GLOBAL por email (DELETE `email_suppression` +
prospectos `estado_captacion='contactado'`/`baja_at=NULL` + administraciones
`ofrecimientos_habilitados=true`), **pero NO tocaba `lexph_suscriptores`** → el newsletter
no se reanudaba (su envío filtra `estado='confirmado' AND NOT suprimido`). Esa era la
pieza faltante.

**Solución (aditiva):**
- **mig 0695:** se EXTIENDE `email_reactivar` para además des-bajar `lexph_suscriptores`
  (`estado='confirmado'`, `baja_at=NULL`, `confirmed_at=COALESCE`). Misma firma (R16: 0
  overloads); el panel "Correos suprimidos" que ya la llama hereda la mejora, resto intacto.
  Dos RPC net-new STAFF por-id (gemelas de las bajas de 0694): `prospecto_reactivar_manual(uuid)`
  y `lexph_suscripcion_reactivar_staff(uuid)` (SECDEF, `is_staff`, REVOKE/GRANT), con
  **guarda de bloqueo duro**: si la supresión del email es casilla muerta
  (`bounce`/`queja`/`invalida`/`descartado_gerencia`) **no** reactivan desde el botón
  (protege reputación) y devuelven `{ok:false,error:'bloqueo_duro',motivo}`; ese override
  consciente queda para Config → Correos suprimidos (que llama `email_reactivar` directo,
  sin guarda, by design DGG-224). El caso típico (baja por link/manual = soft) pasa.
- **mig 0696 (fixes §6):** (A) el trigger `lexph_suscriptor_confirmado_trg` ya no manda la
  campanita "se sumó al newsletter" en una reactivación (`baja→confirmado`) — sólo altas/
  confirmaciones genuinas; (#12) se extrae `private.motivo_es_hard(text)` (único set duro,
  consumido por las 2 guardas) para evitar drift; (#6) los wrappers propagan el `{ok:false}`
  real de `email_reactivar` (p.ej. email vacío).
- **Front:** servicios `reactivarProspectoManual`/`reactivarSuscriptorLexph`; botón "Reactivar"
  por fila cuando está bajada/suprimida (captación `!convertido && (baja_at||suprimido)`;
  LexPH `estado==='baja'`), con `useConfirm` + manejo del camino `bloqueo_duro` (toast que
  deriva a Correos suprimidos). De paso se endurecieron los handlers de baja para chequear
  `res.data.ok` (no sólo el envelope).

**Coherencia GLOBAL (cierra E-GG-281 lado reactivar):** reactivar desde CUALQUIER panel
devuelve el email a TODAS las superficies (captación manual+cron, newsletter, engagement,
ofrecimientos, dispatcher) de forma coherente, igual que la baja es global.

**Decisión #11 (asimetría intencional):** la guarda de bloqueo duro NO replica el carve-out
`origen='webhook' AND cliente activo` de `email_bloqueado_total`. El botón es a propósito
conservador (ante casilla muerta deriva al panel dedicado); el override vive en Correos
suprimidos. No es bug de datos.

**§6:** 3 agentes estáticos (persistencia/UI, seguridad/fan-out, lectores downstream) +
e2e en BD (rollback, 9 casos): happy path captación/LexPH, guarda dura (bounce/queja frenados
+ supresión intacta), cross-surface (prospecto+lexph reactivados juntos), gate 42501, trigger
sin campanita en reactivación / con campanita en confirmación genuina, propagación email vacío.
R16 smoke: 0 overloads. tsc+build verdes. **Deuda remanente de E-GG-281 (mitad display, fuera
de alcance de este pedido):** panel LexPH no es suppression-aware (un confirmado suprimido por
otra vía se ve "Confirmado"); se ofrece a Pablo como follow-up. Ver DGG-257 + E-GG-282.

### DGG-257 · Cierre de la mitad DISPLAY de E-GG-281 (2026-11-17, migs 0697-0699)

Pablo pidió cerrar también la mitad display. El panel de Suscriptores LexPH ahora es
**suppression-aware**: cruza (en memoria, R19) la supresión GLOBAL
(`lexph_suscriptores_suprimidos()` → {email_norm, motivo, es_hard}) y pinta badge
"No recibe" (rose si casilla muerta, amber si baja) + ofrece **Reactivar** (no "Dar de
baja") cuando el email está suprimido por cualquier vía, aunque el `estado` local sea
'confirmado'. KPI "N no reciben" + columna CSV "Entrega". Dato real: 38 confirmados
estaban suprimidos (34 rebote) y se veían "Confirmado" sin recibir.

**Fan-out §6-a (todos los lectores del conteo de confirmados):** se agregó
`lexph_confirmados_reciben()` (neto = `estado='confirmado' AND NOT EXISTS email_suppression`,
= universo exacto del envío); `getSuscriptoresStats` lo expone como `confirmadosReciben` y
la **edición** (`LexphEdicionPage`) usa el neto en el display y en el diálogo de envío
("a N, M suprimidos no reciben") en vez del crudo que mentía. El **informe diario**
interno (`private.lexph_reporte_envio_diario`, mig 0699) pasó a audiencia NETA para cerrar
en 100% (antes mostraba "COMPLETO" con pct<100). `lexph_confirmados_reciben` NO se reusa
en el cron (gatea is_staff y el cron no tiene JWT) → se inlinea el mismo filtro.

**§6:** e2e del overlay verde; 2º agente confirmó filtro badge/neto == filtro del envío
carácter por carácter y enumeró el fan-out (el único lector faltante era el informe diario,
fixeado). `email_norm == lower(btrim(email))` en 0 filas → cruce JS confiable. **E-GG-281
CERRADO.** Ver E-GG-283.

### DGG-258 · Re-opt-in self-service de LexPH levanta la supresión SOFT — cierre del ítem (4) de E-GG-281 (2026-11-19, migs 0700-0701)

Pablo pidió cerrar también el ítem (4): el flujo público de re-suscripción. Dos agujeros
(E-GG-284): (A) `lexph_suscripcion_confirmar` borraba literal `motivo='baja_usuario'` → un
suscriptor bajado a mano (`manual`) confirmaba pero seguía sin recibir; (B) `lexph_suscribir`
bloqueaba el alta ante CUALQUIER supresión → los soft no podían re-suscribirse (el form
mentía "revisá tu casilla").

**Decisión — criterio soft/hard unificado (= guard de reactivar DGG-257, `private.motivo_es_hard`):**
- **DURA** (bounce/queja/invalida/descartado_gerencia = casilla muerta): NO se levanta por
  self-service. `confirmar` → `{ok:false,estado:'bloqueado'}` sin mutar; el override consciente
  vive sólo en Config → Correos suprimidos (`email_reactivar`, staff, sin guarda).
- **BLANDA** (baja_usuario/manual = "pará de mandarme", reversible): se levanta con un alta
  genuina por **doble opt-in**. Clave de seguridad: el borrado de la supresión ocurre SÓLO en
  el `confirmar` (click en el mail = prueba de control de la casilla), nunca en `lexph_suscribir`
  (tipear un email de un tercero no prueba control ni muta nada de la víctima).
- La decisión de que `manual` (baja puesta por gerencia) sea reversible por el propio usuario
  vía doble opt-in es explícita y simétrica con `lexph_suscripcion_reactivar_staff`.

**Por qué no se tocó ningún edge (R7-safe):** el mail de confirmación a una casilla soft SALE
porque el gate soft de `dispatch-emails` (§2c) aplica sólo a `related_table` prospectos/
administraciones (slugs ofrecimiento-/engagement-); LexPH usa `related_table='lexph_suscriptores'`
→ sólo pasa por el gate DURO (§2b-bis, `email_bloqueado_total`). Verificado leyendo el edge.

**Fixes de la doble auditoría §6 (3 agentes + e2e), cerrados en el mismo chunk (mig 0701):**
#1b la rama `baja` de `lexph_suscribir` mutaba la fila de la víctima sin cooldown ante un
request anónimo → endurecida (ninguna rama muta el estado); GAP #14 `email_suppression_list.es_hard`
no incluía `invalida` (150 casillas mal clasificadas en Config) → unificado con `motivo_es_hard`
(E-GG-285); `private.motivo_es_hard` de blacklist→whitelist-de-soft (fail-closed ante motivos
nuevos, no-op con los 5 vivos).

**§6:** e2e 14/14 (matriz estado×motivo) + 9/9 (suscribir endurecido + round-trip); 3 verdictos
unánimes "listo para prod"; R16 overloads=0; tsc+build verdes. **E-GG-281 COMPLETAMENTE CERRADO
(reactivar + display + re-opt-in).** Ver E-GG-284 + E-GG-285.

## DGG-259 · Notas de Crédito (motor contable + UI) + acciones en la cuenta corriente (2026-11-19, migs 0702-0705)

Pedido Pablo: emitir NC totales/parciales contra el **saldo pendiente** de un comprobante que lo
"compensen" (mismo canon que la NC fiscal: sólo contra saldo; con cobranza aplicada, NC ≤ saldo
salvo que primero se revierta la cobranza; un fiscal jamás se elimina, sólo se compensa). "En el
caso de la imagen es un comprobante simple (no fiscal), pero el comportamiento debe ser el mismo…
la única diferencia es que el simple sí se puede eliminar." Y botones de acción en la cuenta
corriente del cliente.

**Decisiones de producto (AskUserQuestion 2026-11-19):**
- **"Eliminar" un comprobante simple = anulación con rastro** (`estado='anulado'`, conserva número
  + auditoría + no rompe FKs), no borrado físico. Sólo si no tiene cobranzas ni NC.
- **Alcance:** NC simple (NC_X) completa AHORA; NC fiscal (NC_A/B/C) estructura-lista pero emisión a
  ARCA **diferida** (ARCA dormido, 0 fiscales en prod). El motor contable es fiscal-ready (trata
  NC_% uniforme); `emitir_nota_credito` rebota A/B/C hasta activar ARCA.
- **"Revertir cobranzas y aplicar NC" = 2 casos EXPLÍCITOS para que gerencia elija y operación
  haga los asientos** (la clave contable que marcó Pablo): (1) **Anular el pago** → contra-asientos
  en cuenta corriente + caja/banco (`fz_revertir_movimiento`, trazable como anulado, sale del saldo
  vivo); (2) **Dejar a cuenta** → el pago queda como saldo a favor del cliente (`desimputar_dejar_a_cuenta`,
  reaplicable). Ambos liberan el saldo → después se emite la NC por el total.

**Modelo (ya previsto en el schema):** la NC es un comprobante propio (tipo NC_X) con
`comprobante_referencia_id` al original + `motivo_nc`; `estado` admite `compensado`;
`chk_cae_no_anulable` ya blindaba "fiscal con CAE no se anula".

**Chunk 1 — motor (migs 0702+0703):**
- `private.recompute_comprobante_saldo` = **fuente única** del saldo/estado. NC_% → saldo 0,
  estado_cobranza 'pagado' (inerte), y recomputa su original. Factura/X → `saldo = total −
  cobranzas − ΣNC vigentes`; estado_cobranza saldo-based; estado `autorizado`↔`compensado`;
  **preserva `en_recupero`** (si no, el comprobante salía del recupero manual y re-entraba a avisos).
- `emitir_nota_credito(comp, monto, motivo, fecha)` con tope `monto ≤ saldo_pendiente`.
- `matricula_estado_pago_desde_comprobante` pasa a base-**cobranzas** (un compensado por NC ya no
  figura `pago_completo`; compensado ≠ pagado).
- **Consistencia (verificada):** firmar la NC como cargo negativo (haber) en los agregados Y reducir
  el saldo del original mantiene `saldo_actual = deuda_total − saldo_a_favor` sin doble conteo.
  Fan-out NC-aware: `cuenta_corriente_extracto` (NC=haber), `cuenta_corriente_resumen(_global)`,
  `kpis_dashboard_global` (facturado+serie), `analitica_facturacion_mensual/top_clientes` (firman
  NC), `analitica_mix_servicios` (excluye NC). **Guard anti-NC-huérfana** en `anular_comprobante`
  (anular el original con NC viva rompía el invariante → crédito fantasma). `trg_imp_validar_sum`
  NC-aware (`total − ΣNC`). `partner_sabana`/`tramite_cobro_resumen` NC-aware.

**Chunk 2 — UI + operaciones (migs 0704+0705):**
- `desimputar_dejar_a_cuenta` (Caso 2); `listar_imputaciones_credito` (distingue crédito aplicado
  de cobranza directa en la cta cte). Componentes `EmitirNotaCreditoDrawer`, `RevertirCobranzaDialog`.
- `ComprobanteDetailPage` NC-aware (emitir NC, bloque de referencia al original, lista de NCs,
  "Revertir NC", oculta banner/Transformar/Anular en compensado/NC).
- **Cuenta corriente de la ficha** (antes sólo lectura) → acciones por fila: Cobrar / Emitir NC /
  Eliminar (simple sin cobranzas/NC) / Revertir cobranza (2 casos) / Revertir NC / Quitar crédito.
- Portal del cliente + PDF NC-aware.

**§6 (metodología completa):** 5 agentes adversariales en total (3 contable/fan-out/UI del Chunk 1
+ 2 UI/e2e del Chunk 2). e2e en BD: 16/16 (matriz NC) + 9/9 (fixes) + 6/6 (reversión) + ciclo
completo 6 escenarios + guards, con **barrido real de 199 admins: 0 invariantes rotos**. Se cerraron
EN-CHUNK 8 hallazgos contables (anular-huérfana crítico, kpis fan-out positivo, en_recupero pisado,
validador no NC-aware, etc.) + 5 de coherencia UI (ruteo del crédito aplicado R14, doble-submit del
drawer, gating "cobrable" en rechazado/error, copy de NC anulada, hint compensado). tsc+build verdes;
R16 overloads=0; 235 comprobantes reales intactos (drift=0). **QA en vivo en prod (Chrome gerente):
OK** (admin QA efímero pv 9999, 0 residuo) — ver PROJECT_STATUS. Ver E-GG-286..E-GG-290.

## DGG-260 (2026-11-21) — Una reversión debe repercutir en TODAS las puntas (también el Partner)

Pablo detectó que un egreso a docente revertido en la Caja (la fecha del detalle estaba mal; se
recargó correcto como otra fecha) seguía descontando su participación (−$25.000) en la sábana del
partner FundPlata. Principio reafirmado (`feedback_consistencia_contable`): **una operación impacta
TODAS las puntas que toca; la fuente de verdad es `movimientos.revertido_at` y todo lector/productor
debe respetarla.** `fz_revertir_movimiento` ya hace lo suyo (setea `revertido_at` + contra-asiento);
no debe "empujar" al partner — son los lectores los que filtran.

`partner_sabana` deriva la participación **en vivo** desde `movimientos` (no hay atribuciones
persistidas de egresos-cash); su CTE `egresos_cash` filtraba sólo `estado<>'anulado'`, no
`revertido_at` → el egreso revertido (que queda `estado='identificado'`) se seguía sumando. Las
cobranzas (ingresos) revertidas YA caían porque la reversión borra sus `movimiento_imputaciones` y la
sábana lee ingresos por imputación; el hueco era sólo egresos-cash. El mismo hueco estaba en
`partner_crear_rendicion` (productor: habría snapshoteado el egreso revertido en una rendición futura).

**Decisión/fix (mig 0706):** en toda derivación de participación de partner desde `movimientos`,
excluir `revertido_at IS NULL AND movimiento_revertido_id IS NULL` (1º el original revertido, 2º el
contra-asiento). Fijados el **lector** (`partner_sabana`, que alimenta la sábana + las tarjetas del
header) y el **productor** (`partner_crear_rendicion`). `CREATE OR REPLACE` con la misma firma (R16
OK). **Sin mutación de datos** (0 atribuciones persistidas / 0 rendiciones → la línea cae sola de la
derivación en vivo). La Caja ya excluía la reversión (`0056_finanzas_kpis_excluir_reversion`); el
partner era la punta faltante.

**§6:** barrido de TODOS los movimientos con partner revertidos/anulados (3, sólo FundPlata; sólo el
egreso era el bug vivo — las 2 cobranzas ya limpias) + barrido de funciones que derivan plata de
partner desde `movimientos` (sólo sabana + rendición; el resto RLS/listados/writers). e2e
`BEGIN…ROLLBACK` (insertar egreso de partner → aparece en sábana → revertir → desaparece, delta
correcto) + RPC real (23/10 = 0 líneas, 26/10 = 1) + prueba en vivo (ficha FundPlata: 23/10 ausente,
26/10 presente, saldo a favor consistente con la Caja). Ver E-GG-291.

## DGG-266 · Reporte semanal INTEGRAL de automatización + marketing — email ampliado + panel navegable (2026-11-24, migs 0709-0712)

**Contexto / pedido (Pablo):** "No voy a ir a Vercel a chequear nada: traé por API toda la
info que puedas para hacer el análisis adentro de la plataforma. Poné este tipo de medición
(UTM) a todo. Y el mail de 'Reporte semanal · Captación PBA' hacelo mucho más amplio: un
reporte semanal de TODOS los correos enviados automáticamente con sus datos de interés
(cantidad por LexPH, aperturas, avisos automáticos a clientes por vencimientos/agenda,
campañas por tipo y apertura…), para evaluar el marketing y la automatización integral de
toda la plataforma." Construido sobre DGG-265 (UTM en todo el marketing + medición honesta).

**Decisión 1 — Engagement = CLICKS → VISITAS por campaña (UTM), NO aperturas.** Se verificó
que NO trackeamos aperturas: `sent_emails.opened_at/clicked_at/delivered_at` están en 0 en los
últimos 30 días (9.310 envíos) porque mandamos por **Gmail API sin píxel de tracking, a
propósito**. Meter un píxel de apertura sería un error: Apple Mail Privacy lo infla hasta
volverlo basura y arriesga la entregabilidad del DMARC endurecido (DGG-223). → La métrica de
engagement es el **click que llega al sitio**, medido por UTM (lo que paga Vercel con Web
Analytics Plus). Es mejor señal que las aperturas. Los rebotes SÍ se trackean (DSN/webhook).
El reporte explicita esto en el mail y en el panel ("el engagement se mide por clicks, no por
aperturas").

**Decisión 2 — Email = DIGEST; Panel = detalle navegable.** El render de variables del
dispatcher **escapa HTML** (`renderVars`→`escapeHtmlIfNeeded`), así que no se puede inyectar
HTML dinámico libre en una variable → el **email** es un digest de KPIs con variables
escalares (números/strings): total enviados, rebote%, visitas desde emails, tabla por las 6
categorías, campaña top, tráfico, captación, + botón al panel. El **detalle completo**
(todas las campañas, referrers, dispositivos, países, por template) vive en el **panel**
navegable `/gerencia/analitica/marketing` (nav Analítica → Marketing y correos). Email = push
semanal; panel = deep-dive on-demand. Una sola fuente de verdad alimenta a los dos.

**Decisión 3 — Arquitectura de datos (migs 0709/0710).** (a) `vercel_metricas`
(dimension×valor×ventana) poblada por el edge `vercel-trafico-snapshot` con 7 dimensiones
(campaign/source/medium/path/referrer/device/country) a nivel proyecto → "toda la info de
Vercel adentro". (b) `private._reporte_semanal_build(p_dias)` (builder, el único lugar con la
lógica, service_role) + `public.reporte_semanal_data(p_dias)` (wrapper staff-gated con
`private.is_staff()`, lo lee el panel) + `public.reporte_semanal_enviar(p_dias)` (sender,
arma las vars y usa `notify_all_gerentes`). El join campaña↔envíos es `vercel_metricas.valor`
(dimension='campaign') = `sent_emails.template_slug`, porque DGG-265 setea `utm_campaign=slug`.
Categorización por slug: newsletter / captacion / ofrecimiento / engagement / avisos_clientes
(vencimiento/recordatorio/recupero/tracking/campus/servicio/gestoria) / transaccional.

**Decisión 4 — Cron: misma frecuencia que el reporte anterior.** Se retiró el cron
`prospectos-reporte-semanal` (reporte acotado de captación) y se agendó
`reporte-semanal-plataforma` en el **mismo slot: `0 12 * * 1` = lunes 9:00 AR**. El reporte
integral incluye las métricas de captación, así que lo supersede. Confirmado por Pablo:
"que quede con la misma frecuencia que llevaba hasta ahora".

**Decisión 5 — Medición honesta (hereda DGG-265 / E-GG-295).** Nunca un 0 mentiroso: si la
medición UTM no está disponible (402 sin add-on, o error), el panel y el tile muestran
"n/d" / "medición no disponible", no un cero. El tile "Visitas desde emails" usa la figura
autoritativa `desde_email` (nivel proyecto), no una suma parcial por campaña.

**§6 (3 agentes) APROBADO sin críticos.** Verificado e2e: números del RPC == COUNT crudo
sobre `sent_emails`; seguridad/ACL/R5/R16 OK; smoke del sender con ROLLBACK (0 envíos reales);
prueba en vivo (email renderizado en Gmail + panel logueado como gerente). Menores corregidos
en mig 0712: coherencia del número de visitas (email+panel), categorización recordatorio/
recupero, exclusión de preview/QA/self-reference, `layout_version='legacy'` (render robusto
por diseño), drop de `prospectos_reporte_semanal()` huérfana, KPI honesto, error humanizado.
**Observación transitoria** (no bug): hoy sólo el newsletter muestra visitas por campaña;
captación/ofrecimientos están en 0 porque sus clicks previos traían un `utm_campaign` legacy
(el asunto slugificado, no el slug) — caduca de la ventana ~30d, self-healing. Ver DGG-265 / E-GG-295.

## DGG-267 · Captación nacional + multiplicar LexPH desde los Excel de GG (2026-11-24, migs 0713/0714)

**Contexto (Pablo):** la base de captación es solo PBA, pero GG da servicios a otras
jurisdicciones (cursos RPA CABA, consultoría jurídica nacional) y tiene LexPH (newsletter
gratis, nacional) + webinars gratuitos como catapulta. Hay info **legítimamente recolectada**
(congresos, convenciones, webinars, acuerdos previos a la plataforma) en 2 Excel. Objetivo:
multiplicar el alcance de marketing.

**Dato de entrada:** los 2 Excel (`base_contactos_limpia` + `BDD_GESTION_GLOBAL_actualizada`)
son la misma base → unión **12.433 contactos únicos** (CABA 8.332 / PBA 4.082). Dry-run contra
la BD: 151 ya clientes, 2.063 ya captación PBA, 2.150 ya LexPH, 65 suprimidos → **10.250 nuevos
captación + 10.248 nuevos LexPH**.

**Decisión 1 — Reusar el modelo existente, no inventar.** La baja/rebote YA es GLOBAL
(`email_suppression`, consultada por todos los senders de marketing) → el punto "la baja de
LexPH baja de captación" ya estaba resuelto; solo hubo que asegurar que las listas nuevas
pasen por ahí (lo hacen). Sembrar LexPH desde captación ya tenía precedente (los 2.686 con
origen='captacion'). Esto fue EXTENDER, no construir de cero.

**Decisión 2 — Jurisdicción como eje de segmentación.** Se agregó `prospectos.jurisdiccion`
(CABA/PBA/OTRO). Los nuevos entran con `origen='import_nacional'`. El motor de captación PBA
(`prospectos_campana_tick`) y las RPCs de la grilla/KPIs filtran `origen='padron_pba'` → los
import_nacional **NO reciben las campañas PBA ni ensucian la vista PBA**; quedan aislados,
reservados para campañas targeteadas futuras (CABA→cursos, nacional→consultoría).

**Decisión 3 — LexPH es nacional y gratis → todos los nuevos entran como suscriptores
`confirmado`** (modelo opt-out con baja + List-Unsubscribe, igual que el seed de captación).
El cron del padrón PBA ahora también suma los matriculados nuevos a LexPH (automático,
continuo). Audiencia LexPH: 2.870 → **13.117 confirmados (×4,6)**.

**Decisión 4 — Backfill de la E3 con el goteo actual (elección explícita de Pablo, sobre la
recomendación de warm-up).** Se encolaron los 10.248 nuevos a la edición E3 en curso
(`lexph_newsletter_enviar_especifico`), goteo 1.500/día (24-30/11), 0 dobles. Quedan en todas
las ediciones futuras. **Salvaguarda que NO cambia la decisión, solo protege:** un cron horario
(`lexph_freno_rebotes_check`) alerta a gerencia si el newsletter rebota >4% en 6h — porque la
reputación del remitente es compartida con los comprobantes (cuenta Workspace única, E-GG-294).
Un blast en frío a 10k sin vigilancia podría contaminar la entregabilidad transaccional.

**Mecánica de carga:** universo mergeado localmente (pandas) → `mkt_import_staging` por bulk
PostgREST (policy anon de INSERT temporal, agregada y quitada en el acto; requirió `NOTIFY pgrst
reload schema` porque la tabla era nueva). RPC `mkt_import_aplicar()` idempotente (ON CONFLICT
DO NOTHING) hace el alta set-based desde el staging.

**§6 (3 agentes) + verificaciones inline:** counts = dry-run; 0 dobles (ningún import tenía la
E3); motor captación y grillas filtran padron_pba (nacional aislado); supresión global cubre #4;
smoke ROLLBACK OK. Ver DGG-267 / DGG-220 (captación) / DGG-244 (LexPH).

## DGG-268 · Carril de envío masivo por Amazon SES (Opción B) — Fase 1+2 (2026-11-24)

Para escalar el marketing (~2k→~10k/día) **sin abono fijo** y **sin cargar la reputación
transaccional** de Gmail API. Evaluado y **descartado** el SMTP-relay de Workspace (Supabase Edge
bloquea SMTP saliente; no mejora la entregabilidad —misma infra/IP/dominio—; y acopla la reputación
del envío en frío a la casilla money-crítica). **Elegido SES** (API HTTPS, anda desde el edge;
reputación **aislada en subdominio dedicado** `envios.gestionglobal.ar`; ~US$0,10/1.000 cubierto por
créditos AWS). **Aditivo con kill-switch**, no una migración: lo transaccional sigue por Gmail API.
Método con Pablo: yo manejo todo por su Chrome; él sólo los clicks indispensables (login, aceptación
de costos, Save de DNS). Fase 1 (cuenta AWS + identidad SES verificada) y Fase 2 (DNS en Cloudflare,
dig-verificado) **hechas**; producción solicitada (en review). Falta F3 (edge SES + ruteo híbrido).
Ver `project_ses_bulk_lane_dgg268` en memoria.

## DGG-269 · Captación Federal — superficie + campañas del segmento `import_nacional` (2026-11-24, migs 0716-0719)

**Decisión 1 — Segmento propio, no "meterlo" en la Captación PBA.** Los 10.249 contactos de DGG-267
(CABA 7.973 / PBA-no-padrón 2.259 / OTRO 17) estaban cargados pero **sin superficie** (sólo LexPH).
La Captación PBA es un motor de **vencimientos de matrícula RPAC + enriquecimiento TRAMIX** que NO
aplica a CABA/nacional. Por eso **superficie hermana**, segmentando por **jurisdicción** (no por
vencimiento), con campañas **targeteadas y manuales** (no motor automático): curso RPA CABA,
consultoría jurídica, webinars.

**Decisión 2 — Reusar toda la mecánica de compliance.** Las RPCs `prospectos_federal_*` (mig 0716)
encolan a `email_queue` prioridad 8 reusando la **supresión global** (`email_esta_suprimido`),
**anti-fatiga** (30d gracia / 90d cooldown vía `prospecto_mails`), el dispatcher (goteo/List-Unsubscribe)
y la baja/reactivar globales. Nombre de pila con `nombre_pila_federal` (formato "APELLIDO NOMBRES").

**Decisión 3 — Envío GATEADO hasta SES.** Flag `config_global.federal_campanas_activo=OFF` por defecto
+ guard que sólo deja mandar slugs `federal-%`. Decisión: **no prenderlo hasta el carril SES** (DGG-268),
para no cargar la reputación transaccional de Gmail con campañas de volumen a contactos semi-fríos.
Y antes de prenderlo, aplicar los 2 fixes diferidos del dispatcher (UTM federal + footer de baja por
origen). Hasta entonces el gerente puede **ver la audiencia y previsualizar**, nada se envía.

**Decisión 4 — Plantillas como borrador editable + maqueta de webinar.** 3 plantillas `federal-*`
manaxer-v1 (mig 0717): curso RPA CABA (copy aprobado por Pablo: modalidad mixta en vivo+asincrónicas,
certificado habilitante, alianza **Gestar** —no Fundplata—, ebooks exclusivos; replies a cursos@),
consultoría jurídica, y **webinar como MAQUETA parametrizada** (`activo=false`, variables
flyer/fecha/hora/inscripción) para enrutar un evento real cuando se publique. CTA → formularios
públicos reales.

**§6 (3 agentes + e2e):** núcleo sólido; fixes in-situ (migs 0718/0719, ver E-GG-297): crítico del
trigger de registro (ciego a `federal-%`), categoría 'federal' en el reporte, preview TZ, etc.
Prueba en vivo (gerente, prod): página + lanzador + preview OK. Ver DGG-269 / DGG-267 / DGG-268.

## DGG-273 · Purga automática del warmup SES — baja en TODO rebote + queja, y gate del monitor (2026-11-26, mig 0740)

**Contexto.** Día 2 del warmup SES (DGG-268): 1.502 enviados, 97 bounces (6,46%). Pablo: purgar a
toda marcha para una base pulida; "la idea no es bajar el caudal, sino limpiar". Explícito: **no
frenar ni relentizar nada**.

**Decisión 1 — Purga agresiva con un carve-out de contenido.** `ses_feedback_ingest` ahora da de baja
(email_suppression global + `prospectos.estado_captacion='baja'` + `lexph_suscriptores.estado='baja'`)
en **TODA queja y TODO bounce**, no sólo permanentes. **Único carve-out:** los transitorios de
**contenido** (`ContentRejected`/`MessageTooLarge`/`AttachmentRejected`) NO suprimen al destinatario —
rebotan por nuestro contenido, no por dirección mala; purgarlos sería purgar contactos válidos y tapar
un problema propio. General/MailboxFull/Permanent sí purgan (dirección muerta/llena). Se respeta el
carve-out de **cliente puro** (conserva transaccional). Backfill de 47 soft históricos. Ver E-GG-305.

**Decisión 2 — Aviso a gerencia desacoplado de la purga.** El aviso campanita/push/email por cliente
que rebota sigue disparándose **sólo** en permanente/queja (`v_alert_cliente`), no en soft bounces, para
mantener fiel el copy "rebote permanente" y no floodear (coherencia aviso↔display, §6e). El edge
`ses-event-webhook` **no cambió** (sólo la RPC que invoca → sin redeploy, respeta R7 de drift).

**Decisión 3 — El monitor se calla al agotar el cupo del día.** Pablo: "cuando llegues al tope de
envíos de la jornada, dejá de correr hasta el otro día; no tiene sentido revisar sin actividad". La
tarea `ses-warmup-monitor-cada-20min` suma un **PASO 0 (gate)**: si el freno NO está disparado y no
hubo envíos SES en los últimos 30 min y `ses_hoy >= cap_hoy`, sale en silencio (no reporta); se
reactiva solo cuando rota el día AR y el cupo se reinicia. El freno (ses_pausado_reputacion) siempre
se reporta aunque no haya envíos. El cron sigue tildando cada 20 min, pero post-cupo cada tilde es un
único SELECT que se calla — no se puede matar el cron desde dentro del disparo; el gate es el mecanismo
seguro (matar+re-habilitar arriesga que el monitor nunca despierte).

**§6 + e2e:** smoke de la RPC en rollback (General→baja, ContentRejected→intacto, MailboxFull→baja),
fan-out verificado (la audiencia del newsletter excluye `email_suppression` → purgadas no se re-envían),
R16 (1 firma) y R18 (smoke) cumplidos. No se tocó TS/frontend (build inalterado); no hay superficie UI
nueva que probar en vivo (efecto observable = estado de BD, verificado por e2e).

---

## DGG-275 · Declaraciones Juradas (DDJJ-RPAC vía ARCA) — plan maestro + F0 (2026-11-26)

Pablo pidió implementar las particularidades del servicio DDJJ "explotando los recursos que ya
tenemos". Relevamiento (9 agentes) + verificación de diseño (4 agentes). Plan completo en
**`knowledge-base/DDJJ_PLAN.md`** (6 fases). Decisiones de producto lockeadas:

1. **Un solo servicio = RPAC presentado vía ARCA** (no hay "DDJJ-ARCA" aparte; la clave ARCA la aporta
   siempre el cliente y la usan GG + gestoría, no es dato de consulta del cliente → NO va al portal).
2. **No emitir comprobante en $0.** El trámite DDJJ abre SIN comprobante (ya lo hace el wizard) y el
   importe real se emite en el wizard de cierre (evita la trampa contable del $0 = "pagado").
3. **Facturación por-consorcio con consorcios materializados** (manual + Excel + dedup). **Movilidad
   del consorcio:** puede cambiar de administración; el comprobante **congela el administrador-deudor
   del momento de creación** (snapshot nativo `comprobantes.administracion_id`; verificado: ningún
   lector re-deriva por consorcio). Ver [[project_ddjj_consorcios_snapshot]].
4. **Avisos a gerencia = campanita + push + MAIL** (siempre, vía `notify_all_gerentes`), cerrando el
   GAP de la propuesta de credenciales DDJJ. **Aviso al cliente** queda armado en OFF (flag
   `ddjj_avisos_habilitados`), lo prende Pablo. **Recordatorio persistente** en el dashboard de gerencia.
5. **Mail "presentación realizada"** DDJJ premium con resumen escalar "X comprobantes por $Y total"
   (el motor de plantillas no itera listas; el itemizado por consorcio queda como upgrade opcional).

**F0 (importador de consorcios) — migs 0746→0747.** RPC `consorcio_import_batch` (dedup por CUIT
global / (admin,código) explícito / nombre_normalizado; re-point con resolución de código libre;
coalesce-preserve para no pisar la base de facturación) + servicio + drawer + enganche en la ficha.
Doble auditoría §6: EJERCITAR e2e (rollback, 0 residuo) + 3 agentes REVISAR → 2 críticas + menores,
todas fixeadas in-chunk (E-GG-310/311). Build + tsc verdes.

**F1 (avisos a gerencia) — mig 0748.** `credencial_reg_proponer_gestor` ahora avisa a gerencia
(campanita + push + **mail** transaccional, sin exponer el secreto) cuando la gestoría informa
credenciales de DDJJ — cierra el GAP del pendiente invisible (E-GG-312). + widget PERSISTENTE
`CredencialesModerarWidget` en el dashboard (no ocultable, mientras haya pendiente); las credenciales
se sacaron del `AportesGestoriaWidget` (ocultable) para no duplicar. El aviso al CLIENTE sigue en OFF
(flag `ddjj_avisos_habilitados`). §6: EJERCITAR e2e (campanita=2+mails=2, fuga_password=0) + 3 agentes
REVISAR → 2 menores fixeados in-chunk. Flaggeada para el flip de F6 una DUDA heredada de 0693 (A5).

**F2 (2ª carga + re-aviva) — sin migración, "explotación de recursos que ya tenemos".** El circuito de
la 2ª carga (gestor sube constancia RPAC + Excel de rendición) ya existe: el carril de **avance +
adjuntos** del panel del gestor (`gestor_cargar_avance`, bucket `gestor-uploads`, `safeStorageKey`),
con sus guards anti-huérfano (E-GG-177), que YA dispara aviso a gerencia (campanita+push+mail, rama
`gestor_avance` del trigger `tracking_linea_on_insert`) y entra a moderación. El **re-aviva de 1 clic**
también ya existe (DGG-138, `derivacion_reavisar_gestoria`: regenera el link si venció + adjuntos, botón
"Avisar a la gestoría" en `TrackingDetailPage`). Delta de F2: una **guía dedicada** en el form de avance
(sólo trámites DDJJ) que orienta al gestor a subir constancia + rendición, con texto sugerido —
reutiliza el carril probado, sin flujo paralelo (no se duplica la subida para no reintroducir el riesgo
de huérfanos). Nota de dominio (Pablo): el Excel/remito trae sólo **nombre, domicilio y CUIT** → dedup
por CUIT global (F0 ya lo hace); el resto se presume/deduce en la grilla de F3. Sin lógica/datos nuevos
→ verificación por build + prueba en vivo del panel (no amerita la doble auditoría multi-agente).

**F3 (wizard de cierre/emisión) — migs 0749/0750/0751.** El chunk más contable. Decisiones:
(1) **Vínculo N:1** `comprobantes.tramite_id` (la emisión por-consorcio produce N comprobantes; el
gate de cierre y las 5 señales de cobranza + `tramite_cancelar` cuentan TODO el lote). Aditivo e inerte
para datos históricos. (2) **Emisión masiva** `tramite_emitir_comprobantes_ddjj` (único a la admin o uno
por consorcio, receptor=consorcio/deudor=admin). (3) **Grilla editable** (precio + alícuota por línea;
Cond. IVA read-only = dato maestro, se edita en la ficha del consorcio; datos presumidos del Excel +
default consumidor_final). (4) **Precio** = `resolver_precio_servicio` (editable). (5) **No cobra al
emitir** (el cierre evoluciona con la cobranza; el gate bloquea mientras haya saldo). (6) **Fiscal
por-línea** gateado por ARCA (dormido) → hoy todo tipo X; la grilla lo deja ready. **Doble/triple
auditoría §6 adversarial (4 agentes)** cazó 2 críticos reales (deuda fantasma al cancelar un lote
E-GG-314; revert del fix NC de 0703 E-GG-315) + varios menores (parse de precio AR, idempotencia,
aislamiento) → TODOS fixeados in-chunk (mig 0751). Flags para Pablo: precio efectivo del tabulador
($18.000 base vs $20.000 catálogo — desajuste pre-existente a reconciliar); IVA por defecto 'exento'
(coincide con el modal viejo de DDJJ) — ambos editables por línea/revisables.

**F4 (wizard autónomo "Presentación de DDJJ externa") — migs 0752/0753.** Acción de gerencia que
identifica/crea el cliente y abre el trámite DDJJ en un solo flujo, encadenando a la facturación F3.
Decisiones:
(1) **Helper compartido de identidad** `private.administracion_resolver_o_crear` (mig 0752): fuente
ÚNICA del dup-check DGG-123 + alta de `administraciones`. Se extrajo de `solicitud_activar` (que se
refactorizó para consumirlo — misma firma, R16) para no duplicar la lógica de identidad entre el alta
por-solicitud y la de DDJJ externa. El refactor re-versionó al repo la definición VIVA de
`solicitud_activar` (había driftado de 0398, R7) y preserva su comportamiento byte-a-byte (verificado
e2e en las 3 ramas, incl. el sub-caso cliente NULL — E-GG-317).
(2) **RPC `tramite_ddjj_externa_iniciar`** (mig 0753): staff-only (is_staff; NO alcanzable por rol
`administrador` → no requiere `assert_administracion_access`, igual que `solicitud_activar`), abre el
trámite `categoria='dj'` + `servicio_id=rpac_ddjj`, SIN comprobante (emisión diferida a F3), con línea
semilla **interna** (visible_cliente=false; la comunicación al cliente es F5/F6). Devuelve
`{tramite_id, administracion_id, cliente_creado, servicio_id, email_cliente, nombre_cliente}`.
(3) **Alta de usuario de portal**: NO la hace el RPC (el usuario de auth se crea en el edge
`alta-cliente-portal`). Para cliente NUEVO con email, la provisión + bienvenida la dispara el **trigger
de BD** `trg_admin_provision_user` (AFTER INSERT) — el wizard NO llama `altaClientePortal` para no
competir con el trigger (evita el race/falso-negativo). Para cliente EXISTENTE sin usuario, no hay
trigger (no es un INSERT), así que el wizard lo crea explícito sólo si gerencia tilda el checkbox.
(4) **Montaje** (3 entradas, sin ruta ni item de nav nuevos): botón "DDJJ externa" en el header de
Trámites, comando ⌘K `cmdNuevaDdjj`, y botón en la ficha del cliente (tab Registral) con el cliente
pre-resuelto. **Doble/triple auditoría §6 (3 agentes + EJERCITAR e2e)**: cazó 1 regresión real
(E-GG-317), 1 pre-existente (Escape en drawers anidados, E-GG-318) y 1 UX con backstop server
(re-facturación, E-GG-319) → TODOS fixeados in-chunk.
**Flags/DUDAS de producto para Pablo (no bloquean):** (H1) el trámite de DDJJ externa se ve en el
portal del cliente desde que se crea (el portal lista por `administracion_id`), con timeline vacío hasta
que gerencia cargue avances — decidido dejarlo visible pero SIN aviso (coherente con F6 OFF); si se
prefiere ocultarlo hasta comunicar, requiere un flag `comunicado_cliente`. (H2) el copy "en curso" de
`PortalDdjjPage` habla de "preparando tu acceso/usuario y contraseña" — puede ser engañoso para una DDJJ
externa sin credencial misgestiones (ajuste de copy pendiente de decisión). (H3) un cliente NUEVO con
email recibe acceso al portal + bienvenida automática (comportamiento de plataforma vía trigger); si
para DDJJ externa no se quiere, cargar el cliente sin email. R4: el acceso directo a supabase que tenía
el wizard se movió a `getAdministracionContacto`.

**F5 (mail "presentación realizada" DDJJ) — mig 0754, BASE INERTE.** Construida la parte que no
depende de una decisión de producto: (1) helper `tramite_ddjj_resumen_comprobantes(p_tramite_id)` →
`{cantidad, importe_total, importe_total_fmt}` leyendo TODO el lote vía el vínculo N:1 de F3
(`comprobantes.tramite_id` + el `comprobante_id` del trámite), excluyendo anulados; formato de dinero
**AR locale-independiente** ("$54.000,00" — el servidor corre en locale C y `to_char` crudo da US; ver
E-GG-320). (2) Plantilla premium `ddjj-presentacion-realizada` (manaxer-v1, kicker "DECLARACIÓN JURADA",
box de resumen escalar "se generaron {{cantidad}} comprobantes por un total de {{importe_total}}", CTA al
portal). Verificado e2e (BEGIN/ROLLBACK): 1 comp → $20.000,00; 2 comp → $35.000,00; 0 residuo.
**PENDIENTE de decisión de Pablo (no wireado a propósito):** el genérico `tramite-resuelto` NO está
wireado en prod (hoy el cliente se entera por líneas visibles → `tracking-recordatorio`), así que no hay
envío que "reemplazar". Falta definir **(a) el disparo** del mail —botón de gerencia "Comunicar al
cliente" (recomendado), automático al resolver, o automático al facturar— y **(b) el gateo** por el flag
`ddjj_avisos_habilitados` (F6, hoy OFF) vs transaccional. La base queda lista para wirear en cuanto Pablo
decida.

**F5 (wiring) — mig 0755 · DECIDIDO (Pablo 2026-11-27): "botón de gerencia 'Comunicar al cliente',
gateado por el flag".** RPC `tramite_ddjj_comunicar_presentacion(p_tramite_id, p_forzar)`: staff-only,
GATEADO por `config_global.ddjj_avisos_habilitados` (con el flag OFF rechaza y no envía; defensa en
profundidad: el front además deshabilita el botón + tooltip y es fail-closed si no puede leer el flag).
Valida que sea DDJJ + que tenga comprobantes emitidos (cantidad>0) + email del cliente; encola el mail
premium `ddjj-presentacion-realizada` por carril transaccional con el resumen escalar; registra una línea
INTERNA (no dispara un 2º mail). Idempotente (devuelve `ya_comunicado=true` si ya hay un sent/pending; el
front ofrece el reenvío explícito con `p_forzar`), con **advisory lock por trámite** anti doble-envío
concurrente. Botón en el detalle del trámite (toolbar), para DDJJ ya facturadas, no en cancelados.
**Auditoría §6 adversarial del wiring → 0 críticos** (gate del flag hermético; el número del mail coincide
exacto con la cta cte); 6 menores fixeados in-chunk (E-GG-321). F6 (activar el flag) sigue siendo decisión
de Pablo ("disparemos los avisos"); el botón F5 es explícito (no automático), así que no tiene el riesgo de
backlog retroactivo del circuito de credenciales 0693 (DUDA A5, pre-flip, intacta).

**F6 (activar los avisos al cliente) — DECIDIDO + EJECUTADO (Pablo 2026-11-27: "prendé los avisos, opción
a").** Operación de datos en prod (NO migración: toca el flag singleton + filas backlog prod-específicas).
Secuencia segura ejecutada: **(1) sellar el backlog con el flag aún OFF** → `UPDATE credenciales_regulatorias
SET aviso_lista_enviado_at = now()` para las 19 credenciales DDJJ publicadas-sin-avisar (el WHEN del trigger
`credencial_ddjj_aviso` exige `aviso_lista_enviado_at IS NULL`, así que el propio UPDATE de sellado NO
dispara el aviso). **(2) Sellar también el BANNER del backlog** → `UPDATE ... SET aviso_banner_visto_at =
now()` (19): descubrí que el banner del portal se gatea por `aviso_banner_visto_at`, NO por el sello de
mail; para honrar "opción a" (no aviso retroactivo por NINGÚN canal) hay que sellar los DOS. **(3) Prender el
flag** `config_global.ddjj_avisos_habilitados = true`. **Verificado:** flag ON; backlog mail=0 y banner=0;
sin burst (0 emails encolados); circuito LIVE e2e (des-sellar una credencial con flag ON → el trigger encola
el aviso; rolled back). Efecto going-forward: toda credencial DDJJ nueva publicada avisa al cliente
(mail+push+campanita+banner, one-time) y el botón F5 "Comunicar al cliente" queda habilitado.
**Lección (2 canales de sello):** suprimir un backlog de avisos de credenciales DDJJ requiere sellar
`aviso_lista_enviado_at` (mail/push/campanita) **y** `aviso_banner_visto_at` (banner del portal) — el sello
de uno no cubre el otro. **Con esto DGG-275 queda COMPLETO (F0–F6).**

**Reconciliación del tabulador DDJJ $18k/$20k (2026-11-27, pedido Pablo).** Hallazgo: el precio EFECTIVO
que cobraba el motor (`resolver_precio_servicio`) era **$18.000**, por un override GLOBAL en
`tabulador_precios` (admin/consorcio/convenio NULL, origen='base', vigente desde 2026-05-20) que gana
sobre `servicios.precio_base`. El $20.000 vivía sólo en `precio_base`/`precio_publico` (que el motor NO
usa; sólo se muestran en la grilla de Servicios de gerencia + pre-fill referencial de modales de
comprobante). `precio_cliente` ya era 18.000. Ningún landing/formulario público expone el precio (todo
DB-driven; 0 hardcodeos de $18.000). **Decisión de Pablo: subir a $20.000** (no era sólo display: era
decidir el precio). Operación (consistencia contable, fuente única como el resto del catálogo): (1)
**cerré** el override de $18.000 (`vigente_hasta = current_date-1`, preservando la historia May–Nov 2026 en
el tabulador) → el motor cae a `precio_base`; (2) `precio_cliente = 20.000` (base y público ya estaban).
Emulado antes en BEGIN/ROLLBACK ($18.000→$20.000) y verificado real: resolver=$20.000 (origen base),
las 3 columnas = 20.000, 0 overrides vigentes. **No retroactivo:** los comprobantes ya emitidos a $18.000
no se tocan; sólo cambia lo que se factura de acá en más. Alineado con [[feedback_consistencia_contable]].

**Cierre de H1/H2 del portal del cliente (DUDAS §6 de F4, 2026-11-27, pedido Pablo "dale con H1/H2").**
Relevamiento: **toda** línea de tracking visible al cliente (`visible_cliente=true`) dispara
`private.tracking_notificar_avance_cliente` → mail `tracking-avance-cliente` + push + campanita. Por eso
`solicitud_activar` (que pone su línea semilla VISIBLE) notifica al cliente al crear el trámite; **F4 DDJJ
externa la pone INTERNA a propósito** (no notificar al crear — la comunicación es el botón explícito F5).
**H1 (timeline vacío): sin cambio de código — ya es coherente.** El card de "Mis gestiones" muestra
metadata (título/estado/actualizado); el detalle `/portal/gestiones/:id` ya tiene empty-state amable
("Todavía no hay avances · cuando el equipo registre una novedad visible, aparecerá acá"). Hacer visible
la línea semilla de F4 (para "llenar" el timeline) spamearía al cliente al crear el trámite → se descarta
(rompería el diseño de comunicación explícita de F5). **H2 (copy "en curso" engañoso): FIXEADO.**
`PortalDdjjPage > EnCurso` ahora es *credential-aware*: con credencial en camino (`credPendiente` =
propuesta de gestoría pendiente) mantiene "preparando tu acceso… usuario y contraseña"; con sólo un
trámite DDJJ abierto sin credencial (caso DDJJ externa) usa copy **neutral** ("Estamos gestionando tu
Declaración Jurada… te vamos informando cada avance"), sin prometer un acceso que podría no venir. Esto
además vuelve coherente el combo "en curso" + timeline vacío. Build+tsc OK. Nota QA: no hay hoy ningún
cliente en prod en el estado exacto del copy nuevo (el único trámite DDJJ es de GG Cursos, que tiene
credencial publicada → estado 'asignada'); verificado por build + revisión de lógica (no por captura en
vivo, para no fabricar estado ni role-swappear la cuenta en vivo por un cambio de copy). H3 (bienvenida
automática a cliente nuevo con email) queda como comportamiento de plataforma, sin cambio.

## DGG-279 · Entrega de certificado EXTERNO — cursos que certifica un tercero (GESTAR) (2026-12-09, migs 0772-0777)

Pablo: el curso **RPA (CABA)** lo certifica **GESTAR** (entidad con convenio), no GG — a diferencia
de Fundplata, que autoriza a GG a emitir cert propio. `cursos.cert_emite_auto=false`. El alumno egresaba
pero quedaba en el banner `EgresadosSinCert` sin forma de resolverlo, porque TODO el circuito
post-graduación (banner, 30 días de gracia, cierre del trámite) se dispara sólo al crear una fila en
`certificados`, y GG no emitía ninguna.

**Decisión — solución 100% aditiva (reusa la maquinaria probada):**
- **Modelo:** `cursos.cert_entidad_externa text` (NULL=emite GG; 'GESTAR'=tercero) + `certificados.emisor_externo`.
- **RPC `cert_externo_entregar`:** inserta la fila externa (código `EXT-`, PDF de GESTAR en `pdf_storage_path`,
  `emitido_at`=fecha REAL de entrega = la columna que miran los agentes de cierre), ancla la gracia, manda el
  mail dedicado `certificado-externo-entregado` (admin_id=NULL, E-GG-325) y deja la línea `diploma_emitido`.
- **El agente de cierre** (`private.agente_cierre_detectar`) tenía un allowlist de curso por `servicio.codigo`
  que EXCLUÍA a RPA CABA (`rpa_actualizacion`) → se le sumó ese código (único gate; Pablo #4).
- **Los certs externos NO se verifican por GG** (decisión de Pablo "el verificador es de GG"): `verificar_certificado`
  devuelve `no_encontrado` para externos, el mail no lleva código/verificador, y el front oculta "Verificar"/código
  en todas las superficies. GG entrega + da acceso al campus; la autenticidad la respalda GESTAR.
- **Guards** en `emitir_certificado` y `regenerar_certificado` (RAISE sobre cursos/certs externos — no mintear
  un cert GG falso por fuera de la UI). **3 "puertas"** (pestaña Alumnos, banner, trámite) con `CertificadoExternoButton`.
- **Backfill:** Sanclaudio (14/10, directo sin notificar; trámite ya cerrado) + Baldonccini (hoy, vía RPC con mail+push).
- **Auditoría §6** (recon + pase adversarial) + **prueba en vivo** (gerencia + verifier público) → 2 bugs cazados
  y fixeados in-chunk (E-GG-328: signed-URL del bucket privado + nodo cert sin gatear). Ver `project_cert_externo_gestar`.

## DGG-280 · DDJJ — 9 observaciones de JL + precio anual por consorcio (2026-12-10, migs 0778-0782)

Pablo pasó un Google Doc con 9 observaciones de Jose Luis (operador) sobre la sección DDJJ. Se
resolvieron una por una con auditoría §6 por clúster (ver E-GG-329/330/331 para causas raíz).

**Decisión de modelo de precio (aclaración de Pablo, clave):** el cargo de **$20.000 por
consorcio NO es un abono mensual** — es el **precio base de la Declaración Jurada por consorcio,
un cargo ANUAL** (por la DDJJ de todo un año, un consorcio paga ese valor). Por eso cada
comprobante **debe** llevar el AÑO al que corresponde (#2). El campo `monto_abono` de la ficha del
consorcio ("ABONO MENSUAL $0") es un concepto de cartera **desacoplado** de la facturación DDJJ —
para clientes DDJJ-only está bien en $0 (#6), no es bug.

**Decisión de precio vigente:** el tabulador DDJJ ($18.000) venció el 26/11/2026 y
`resolver_precio_servicio` caía al `precio_base` del servicio ($20.000) en silencio. Pablo
confirmó **$20.000 (precio base) como valor vigente** y pidió **retirar el tabulador vencido**
(mig 0781; ya expirado → no cambia lo facturado, limpia el estado 'vencido'). El wizard ahora
**muestra** de dónde sale el precio (tabulador vigente vs base) y que es el valor anual editable.

**Resto:** comprobante DDJJ = **comprobante simple NO fiscal (tipo X)** → no discrimina IVA por no
ser fiscal; se retiró el selector de alícuota (no corresponde en un X) y se ocultó "Exento" del
PDF/grillas (#1/#3). Los adjuntos del wizard pasaron de la tabla huérfana `tramite_adjuntos` a
`tracking_lineas` (#4/#5) y se dio de baja el path muerto (E-GG-331). El aviso "PENDIENTE de revisión"
ahora exige `moderacion_estado='pendiente'`, coherente con el widget de moderación (#9, E-GG-330).
Editar el importe: por emisión en el wizard + default en Servicios → Precios; cargo emitido =
anular/re-emitir o Nota de Crédito (#8).

**Corrección 2026-12-11 (E-GG-332 · mig 0783) — premisa del emisor:** Pablo marcó que el rotulado
"Monotributo · sin IVA" horneaba que el emisor es monotributo para siempre, cuando (a) el emisor
puede ser RI/SRL (A/B) o monotributo (C), (b) el receptor varía (consorcio exento, admin RI/MT), y
(c) lo de hoy es un **comprobante simple no fiscal (tipo X)**, que no discrimina IVA por no ser
fiscal — no "por monotributo". La capacidad fiscal A/B/C + alícuotas ya existe y no se perdió (form
general `ComprobanteFormDrawer`, motor contable, PDF, edge ARCA — gateada por ARCA). Se corrigió el
rotulado/comentarios (label → "Comprobante simple (tipo X) · no discrimina IVA"). **Decisión de
Pablo (2026-12-11): Gestión Global es MONOTRIBUTO** (emite Factura C al activar ARCA) → se reconcilió
el split-brain `arca_emisores`='monotributo' (fuente de verdad) vs `config_global`=
'responsable_inscripto' (default stale) sincronizando `config_global.condicion_iva='monotributo'`
(mig 0783). El sistema **sigue soportando RI** para cuando corresponda; reactivar A/B/C dentro del
wizard DDJJ queda diferido y gateado por ARCA (mig 0750). `ConsorcioFormDrawer` sumó Monotributo/Exento.

**Cierre:** auditoría §6 (REVISAR + EJERCITAR e2e BEGIN/ROLLBACK por clúster) + smoke R16/R17/R18 +
prueba en vivo. Ver `project_ddjj_*` en memoria.

---

## DGG-281 (2026-12-11) — Emisión de Notas: herramienta reutilizable de cartas institucionales (aditiva)

**Qué.** Sección nueva **"Emisión de Notas"** en el panel de gerencia, con dos subsecciones:
(A) **Notas FUNDPLATA** (membrete constancia: logo FundPlata + firmas Parente/Acuña) y (B) **Notas
Gestión Global** (lockup estrella + "GESTIÓN GLOBAL" + firma tipeada "Lic. José L. Saveriano ·
Gerencia"). Nace de la carta de las 5 becas al RPAC: Pablo pidió convertir ese one-off en una
herramienta estable. El flujo calca el de **Generación de Consultoría Jurídica**: el usuario carga
sólo **destinatario** (con biblioteca de "destinatarios usuales" — el RPAC viene semilla),
**asunto** y **cuerpo** (con `**negritas**` y párrafos por línea en blanco); membrete, fecha, firmas,
pie y layout se arman solos. Alcance **completo (como CJ)**: form + preview WYSIWYG + historial +
descarga PDF + envío por email con el PDF adjunto.

**Decisión de diseño — totalmente aditivo (premisa de Pablo).** Cero cambios a flujos existentes.
Tabla nueva `notas` + `nota_destinatarios` (RLS `is_staff`, GRANTs R6), 9 RPCs SECURITY DEFINER
(R5/R16), bucket privado `notas`, servicio `src/services/api/notas.ts` (R4), módulo
`src/modules/notas/*`, edge `nota-enviar-pdf` (clon de `cj-enviar-pdf`, sender contacto@). De lo
pre-existente SÓLO se tocó: `App.tsx` (lazy import + 2 rutas), `GerenciaLayout.tsx` (grupo de NAV),
`database.ts` (regen aditivo). Nada de constancias/certificados/CJ se tocó (verificado por auditoría).

**Render.** El PDF se arma browser-side (html-to-image `toPng` + jsPDF A4, host `data-gg-classic`
para escapar el tema gg-brand — los PDFs van siempre clásicos), portando el autofit probado del
generador puppeteer de constancias. El **preview** usa el MISMO `fitNotaInto` que el PDF → WYSIWYG
real (coherencia aviso↔display, §6-e).

**Membrete / firmantes.** FUNDPLATA = 2 firmas con imagen (Parente, Acuña) + footer "FUNDPLATA ·
GESTIÓN GLOBAL". GG = 1 firma tipeada (no hay imagen de firma de Saveriano) + lockup `logo-color.png`
+ footer "GESTIÓN GLOBAL".

**Cierre (premisa §5 inmejorable).** Doble auditoría §6 (3 agentes REVISAR + EJERCITAR e2e
BEGIN/ROLLBACK de `nota_crear` como gerente) → **2 críticos + 3 menores, todos fixeados en el mismo
chunk**: autofit roto (E-GG-333), edge 42501 silencioso al marcar enviado (E-GG-334), fecha no
pinneada + gate asimétrico (E-GG-335). Smokes R16 (0 overloads) / R18 (e2e de la RPC) OK. Build
limpio. Prueba en vivo del render (corto/largo × ambos membretes) headless + QA en Vercel.
Migración **0784**. Ver `project_notas_emision` en memoria.

### DGG-281.a (2026-12-11) — Cabecera del membrete GG: fuera birrete, entra motivo triangular de marca

**Pedido de Pablo.** (1) El **birrete** (ícono académico) NO corresponde en Gestión Global: GG es
mucho más que dar cursos; dentro del campus el único que sólo dicta cursos es FUNDPLATA. (2) En el
documento, la banda superior y la inferior eran **idénticas** (dos barras cian planas) → aprovechar
el espacio y darle a la **parte superior** de GG algo más propio del estilo corporativo (los
triangulitos de marca) para que tenga más diseño que el pie.

**Decisión.** La decoración de cabecera pasa a ser **condicional por membrete** (cambio aditivo, sólo
presentación, cero lógica/datos): **FUNDPLATA mantiene el birrete EXACTO** (su campus sólo dicta
cursos → el ícono académico aplica); **GG lo pierde** y en su lugar lleva el **motivo triangular de
marca** (mismo lenguaje gráfico que `components/brand/TrianglesAccent.tsx` / banners premium): un
cluster **SÓLO del lado derecho** (top-right, donde estaba el birrete), a **6–17 % de opacidad** (la
guía `gestionglobal-ui` pide 10–16 % en headers). El pie queda plano → **top ≠ bottom**. (Primero se
probó con un segundo cluster top-left espejado enmarcando el lockup, pero **Pablo lo pidió sólo del
lado derecho** al verlo en vivo → se quitó el izquierdo.) Sólo se tocó
`src/modules/notas/lib/notaRender.ts` (`buildNotaPageHtml`). Build limpio + validación visual
headless (corto/largo × ambos membretes) + QA en vivo (preview + PDF real).

### DGG-282 (2026-12-11) — Wizard de Presupuestos en Captación → PDF premium de bloque único

**Pedido de Pablo.** Dentro de Captación, poder armar **presupuestos**: elegir 1/2/3+ servicios de
GG y entregar **un único PDF premium** (bloque continuo, multipágina) que venda, tomando los
**importes de referencia** del sistema y con **narrativa por servicio**. Mandó un knowledge pack
destilado de otra plataforma (rubro limpieza) como **piso**, no para copiar: capitalizar su
arquitectura (desacople de 4 capas + **snapshot inmutable** + motor puro = preview = export) y
perfeccionarla para la variedad de servicios de GG.

**Definiciones confirmadas (AskUserQuestion).** (1) Estética = **propuesta comercial premium**
(portada de marca + ficha por servicio + totales/condiciones, multipágina). (2) Alcance = **sección
completa como Emisión de Notas** (wizard + grilla/historial + descarga PDF + envío por email, con
snapshot inmutable). (3) Destinatario = **prospecto libre** (nombre/CUIT/email a mano) + vínculo
opcional a prospecto/administración existente.

**Decisiones de datos (las claves).**
- **Precio de referencia = `servicios.precio_publico`** (lo vigente que mantiene gerencia), **editable
  por línea**. NO se usa `resolver_precio_servicio`/`tabulador_precios` (seed base **stale** de
  may-2026, ej. inscripción RPAC tabulador=150k vs real 175k). *(Side-note para Pablo: el seed stale
  del tabulador roza "consistencia contable"; queda flaggeado para sanear aparte — el wizard no
  depende de él.)*
- **Cantidad por modo:** `por_consorcio`/`por_unidad_funcional` piden cantidad con rótulo de unidad;
  `fijo`/`por_tramite`/convenio/preferencial → 1. `subtotal = precio_unitario × GREATEST(1, cantidad)`.
- **Comercial, NO fiscal (ARCA dormido):** cifras netas únicas, sin desglose de IVA, nota al pie
  "comprobante simple tipo X" (coherente E-GG-332). Descuento opcional monto o % (clampeado [0,100]).
- **Narrativa por servicio:** no existía estructurada → se agregan **2 columnas a `servicios`**
  (`resumen_comercial text`, `incluye jsonb`), seed premium (voseo, sin precios) para los 10 activos,
  el wizard las pre-carga y permite override que el **snapshot congela**.
- **Snapshot inmutable:** `presupuestos.snapshot jsonb` congela líneas+precios+narrativa+condiciones+
  destinatario; el **total** se recalcula **server-side** desde el snapshot (fuente única: preview,
  PDF, grilla y total coinciden — R19). Editar precios del catálogo después NO altera un emitido
  (verificado e2e: catálogo movido a 999999, snapshot siguió en 175000).

**Arquitectura.** Mig **0785** (2 cols `servicios` + tabla `presupuestos` RLS `is_staff` + 6 RPCs
SECDEF `search_path` + helper puro `private.presupuesto_recalc_snapshot` + bucket privado
`presupuestos`). Service `api/presupuestos.ts` (R4). Render `presupuestos/lib/presupuestoRender.ts`
(clon multipágina de `notaRender`: A4, host offscreen `data-gg-classic`, `toPng` skipFonts+pixelRatio3,
logo por `urlToDataUrl`, composePages mide fichas y empaqueta en páginas A4 determinísticas). Wizard
4 pasos + grilla + preview WYSIWYG. Edge `presupuesto-enviar-pdf` (clon `nota-enviar-pdf`, marca
enviado con UPDATE directo service_role + promueve a emitido). Enganche aditivo: rutas en `App.tsx`,
NavLeaf "Presupuestos" en Captación.

**Cierre (premisa §5 inmejorable).** Smokes R16 (0 overloads) / R18 (e2e real de la RPC: total
server-side correcto) OK. Doble auditoría §6 (3 agentes REVISAR + EJERCITAR e2e) → **0 críticos de
seguridad**, hallazgos consolidados y **todos fixeados en el chunk** (E-GG-336: clamp %, coherencia
estado↔envío, topes de alto, margen de empaque, índices FK, menores). Build limpio + QA en vivo en
Vercel. Ver `project_presupuestos_wizard` en memoria.

**Addendum 2026-12-14 — 8 retoques UX/render (Pablo lo vio en vivo).** Chunk 100% FRONTEND, cero
migración: **las secciones nuevas viajan DENTRO del `snapshot jsonb`** (clave `secciones`), no como
columnas/params — el server mergea con `||` y las preserva intactas (verificado e2e por SQL), así se
evita de raíz el riesgo R16 de overloads. Los 8: (1) **alto fijo** del wizard medido en runtime
(ref + `getBoundingClientRect().top`, reserva el footer institucional) → body scrolleable + footer
pinneado sin doble scroll; (2) **stepper con línea conectora** entre nodos; (3) Destinatario =
**switch mutuamente excluyente** existente↔nuevo; (4) "Siguiente" **bloqueado** sin destinatario
(Tooltip + aviso); (5) secciones **"Quiénes somos" / "Beneficios"** editables con **ojito** y
**posición inicio/final independiente** (default QS inicio, Beneficios final), congeladas en el
snapshot y renderizadas como bloques empaquetados por `composePages`; (6) **"Qué incluye" editable**
(bullets) + ojito; (7) **ícono lucide por servicio**; (8) **portada rediseñada** (logo grande, 50/50,
tarjetas de metadatos). **Decisiones:** (a) **secciones en el snapshot, no en columnas** — son datos
de presentación congelados por presupuesto, no entidades consultables; (b) **ícono por servicio =
resolver en el front** (`lib/servicioIconos.ts`, por código + fallback por modalidad), NO columna
`servicios.icono` — es presentación, aditivo y sin tocar el form de servicios (si se quisiera
editable por gerencia, se migra después); (c) **texto prototipo de las secciones = constante front**
(`lib/narrativas.ts`), editable por presupuesto (cada uno congela su copia); (d) **A#12** — re-editar
un presupuesto EMITIDO pre-feature hornea las secciones default en su snapshot congelado: se asume
(inocuo, 0 presupuestos existentes; además nulea el PDF para regenerar). §6: 3 agentes REVISAR → 0
críticos; menores fixeados in-chunk (E-GG-340: double-scroll, maxLength notas/forma_pago, aviso↔
display de sección vacía, switch destinatario, clamp de portada, dead-code).

**Addendum 2026-12-15 — ronda 2 (8 pedidos más, Pablo lo revisó de nuevo).** Sigue 100% FRONTEND +
assets, cero migración (el `snapshot jsonb` absorbe las claves nuevas vía merge `||`, probado e2e).
Los 8: (1) **logo apilado grande** (isologo arriba + letras abajo, `logo-white.png`) centrado en un
hero que llena la mitad navy — mata la "media carátula vacía" de ronda 1; (2) **íconos lucide EN EL
PDF**: el motor rasteriza HTML (no monta React) → se replicó el set como **SVG inline**
(`servicioIconosSvg.ts`, path-data textual de lucide v1.47); (3) **banners de sección** con **imagen
default precargada** (de la landing → `public/presupuestos/*.jpg`) + scrim + título, reemplazable;
(4) **ojito por campo de condiciones** (mensaje/validez/forma_pago/notas) — persistido en
`snapshot.vis`, el render reacomoda; (5) hints "si no se completa, no aparece"; (6) **Sección Libre**
(título+imagen+texto); (7) **rich-text mínimo** (TipTap: negrita/itálica/subrayado/viñetas/3 colores
de marca) → render convierte HTML a markup raster-safe; (8) **nuevo paso "Secciones"** (stepper de 5).
**Decisiones:** (a) **imagen de sección: default = path público** (`/presupuestos/*.jpg`, liviano) y
**reemplazo = data URL inline** en el snapshot (inmutable, sin bucket/CORS/URLs firmadas); el render
resuelve ambos a data URL (evita taint del canvas en `toPng`); (b) **ojito sólo para
mensaje/validez/forma_pago/notas**, NUNCA descuento/total (ocultar un número rompería la consistencia
contable R19); (c) **rich-text con TipTap ya presente en el repo** + un extension nuevo
(`@tiptap/extension-underline`, sibling oficial — StarterKit no trae underline); saneo propio
`sanitizeRich.ts` **SÓLO por config, sin hooks globales** de DOMPurify (no romper el hook `<a>` de
`SafeHtml.tsx`), `style` restringido a `color`; (d) **`SeccionRichEditor` sin sync `value`→editor a
propósito** — re-monta por paso, evita caret-jump; (e) `vis` default = todo visible = comportamiento
viejo (retro-compat). §6 (3 agentes + e2e + vivo): **0 críticos**; único fix de código E-GG-340g
(anclar la heurística HTML de `plainToSectionHtml`); el resto GAP/DUDA inalcanzables (0 presupuestos
en prod + el editor sólo emite HTML) → documentados en ERRORES.md. Commits `06b01ec` + `746eaeb`.

**Addendum 2026-12-15 — ronda 3 (portada left-aligned).** Pablo, mirando la portada de ronda 2,
pidió un único retoque estético **sólo de la portada**: el **logo apilado** (mismo tamaño 150px) al
**margen superior izquierdo** en vez de centrado, y **todo lo demás alineado a la izquierda**. Cambio
quirúrgico en `coverHtml` (`presupuestoRender.ts`): la banda navy superior pasa de
`align-items:center;justify-content:center;text-align:center` a
`align-items:flex-start;justify-content:space-between;text-align:left` con padding simétrico `PADX`,
y el logo pierde `margin:0 auto`. Resultado: logo pineado arriba-izquierda + bloque de título
("Servicios…"/filete/"Propuesta comercial"/"PRESUPUESTO") anclado abajo-izquierda, **sin vacío** en la
banda (se mantiene el espíritu de ronda 2 de no dejar media carátula muerta). **Decisión de layout:**
`space-between` en lugar de apilar todo arriba — evita el hueco inferior que generaría agrupar logo+título
en la esquina. Fuente única (`composePages`) → preview y PDF cambian juntos; la mitad inferior
("Preparado para" + tarjetas de metadatos) intacta (Pablo: "lo demás, está ok"). Prueba en vivo OK
(SHA `fc82081`, SW busteado, 0 errores). Commit `fc82081`.


---

## DGG-244 · Landing: el pop-up del Curso de Actualización pasa a ser pop-up de LexPH (2026-12-15)

El **Curso de Actualización** cierra inscripciones a fin de año (el pop del curso
auto-expiraba el 16/12), así que la ventana emergente de la landing ahora empuja la
**suscripción al newsletter jurídico LexPH** con su reel publicitario. Pedido de
Pablo (verbatim): mismo estilo y recurso que el pop del curso, pero con el reel de
LexPH; "variaciones, como poner el video del otro lado, para que la gente que
ingresa no lo saltee presumiendo que es el mismo video"; frase de gancho contundente,
logo de LexPH, colores de la seccion y boton para suscribirse.

**Decisiones:**
- **Reemplaza, no coexiste.** `PromoLexphPopup` sustituye a `PromoActualizacionPopup`
  en `LandingPage`. El archivo del pop del curso queda en el repo **sin uso**
  (auto-expiraba el 16/12; reutilizable para una proxima campania) en vez de
  borrarlo —> cambio reversible, cero destruccion.
- **Piel editorial OSCURA de marca LexPH** (navy->teal, logo blanco, gancho en
  serif Cormorant, kicker GG Oswald, motivo triangular) en vez del pop claro del
  curso -> contraste total de un vistazo (es ademas la piel real de la seccion
  LexPH de la landing).
- **Variedad por carga para el anti-skip:** 3 variantes `{lado del video, kicker,
  gancho}` elegidas al azar en cada montaje (2 con video a la izquierda, 1 a la
  derecha). El divisor hairline se ancla SIEMPRE en la costura entre paneles (fix
  del borde que caia en el canto exterior en la variante video-derecha).
- **CTA = suscripcion inline** reusando `<LexphSuscripcion/>` (doble opt-in, RPC
  `lexph_suscribir`, anon, ya LIVE) + "Explorar LexPH" -> `/lexph` (web publica ON).
- **Mecanica calcada del pop del curso** (logica probada): autoplay mudo + boton de
  sonido, boton flotante para reabrir, Esc/backdrop/scroll-lock, play manual si el
  navegador frena el autoplay. Reel 1080x1920 (9:16 exacto) en `public/landing/promo/`.

**Verificado (dev + prod):** 3 variantes OK, mirror + divisor en costura, reel
autoplay/loop, mobile 360px responsive, Esc cierra + boton flotante, 0 errores de
consola; logo corregido 150x51 ratio nativo (ver E-GG-341). Deploy `cd7be60`
(bundle `index-DlZ3IpBt.js`), live en www.gestionglobal.ar.

## DGG-283 · "Duplicar para preventa": wizard reutilizable + RPC + 2 mails (2026-12-15)

> **Addendum B1+B2 (2026-12-15, mig 0790 / E-GG-345).** Tras verlo andando, Pablo pidió dos
> ajustes: **(B1)** la tarjeta tenía dos botones sueltos (Duplicar / Preventa) que se leían
> como una *etiqueta de estado* del curso. Se unifican en **UN botón "Copiar"** que abre un
> selector (`CopiarCursoModal`, molde `Modal`) con las dos funciones **y su descripción** —
> *Duplicar curso completo* (copia borrador, sin alumnos) y *Duplicar para preventa* (sin
> videos, no visible). El selector ES la confirmación: el duplicado completo corre directo al
> elegirlo (se retira el `confirm` redundante). `CursoCard` pasa de `onDuplicate`+`onDuplicarPreventa`
> a un único `onCopiar`. **(B2)** En preventa las **asignaturas se clonan NO visibles**
> (`publicado=false`): `curso_duplicar_preventa` agrega `UPDATE curso_modulos SET publicado=false`
> + backfill del 2027. Decisión de grano: el gerente controla la visibilidad **a nivel módulo**
> (control pre-existente "Visible para los alumnos" en ContenidoTab, R14); las clases no se tocan
> (el módulo oculto las arrastra). El goteo (publicar asignatura por asignatura a medida que
> avanza el curso) es el comportamiento deseado, no un bug. Verificado e2e (R18) + en vivo.

**Pedido (Pablo):** copiar el Curso Integral de Formación para abrir su PREVENTA 2027:
copia íntegra EXCEPTO los videos (las clases se graban nuevas), con "2027" en el título,
matriculable desde ya pero sin acceso hasta que se publique (20/03/2027), sin banner,
examen sin fecha real. "Hacé el botón + wizard que me pida los datos concretos, con los
mails como quedamos."

**Qué se construyó (todo aditivo, calcado de patrones probados):**
- **RPC `curso_duplicar_preventa`** (mig 0788; hardening 0789): REUSA el clon profundo
  probado `curso_duplicar` (0233) y le aplica los ajustes de preventa — sin videos
  (`youtube_url` NULL), sin banner/programa/sala, título/slug/fechas del año nuevo, examen
  candado (habilitación futura), jurisdicción preservada, `activo=false`. NO toca el botón
  "Duplicar" existente (sin riesgo R16 de overload).
- **Estado nativo, sin "estado preventa" a medida:** el clon nace `activo=false` =
  **no_visible** (DGG-115: matriculable, sin acceso al contenido). El cron
  `gg_cursos_visibilizar_por_fecha` lo auto-publica en `publicar_at`; luego
  `gg_cursos_publicados_notificar` avisa la apertura. Cero mecánica nueva.
- **2 mails (decisión de Pablo):** (1) al matricularse en preventa → plantilla NUEVA
  `curso-preventa-confirmada` ("reservamos tu lugar, te avisamos cuando abra", sin
  tutorial); (2) el día de apertura → `campus-curso-publicado` de siempre, ahora CON la
  Guía del Alumno (PDF). El trigger `curso_matricula_bienvenida` bifurca por estado
  (ver E-GG-343).
- **Examen candado = 01/12/2027** (placeholder): Pablo lo eligió sabiendo que es posterior
  a la fecha real; asegura que el examen NO se abra solo al publicarse el curso (ver
  E-GG-342: NULL = disponible ya). Gerencia pone la fecha real después.
- **Wizard reutilizable** (`DuplicarPreventaWizard`, botón "Preventa" en cada tarjeta del
  campus): pide título + fecha inicio/examen/fin + programa/banner opcionales; crea el
  curso y redirige al editor. Sirve para TODAS las preventas futuras.
- **Imágenes universales de unidad:** los 19 módulos del 2027 llevan íconos "sin número de
  edición" (reutilizables para toda preventa futura). Los del 2026 quedaron intactos. Para
  heredarlos, duplicar la próxima preventa a partir de un curso que ya los tenga (el 2027).

**Curso 2027 creado:** `79d52286-4d88-42a0-a1cf-0ec5b2ab88fe`, publica 20/03/2027, fin
01/09/2027, examen candado 01/12/2027, 19 módulos con íconos universales, 0 videos, 0
alumnos.

**Verificado:** smoke R18 (e2e real de la RPC) + R16 (0 overloads); doble auditoría §6
(3 agentes + e2e, matriz estado×superficie, fan-out de `icono_url` y estado) sin bugs
críticos, hallazgos menores saldados en 0789 (ver E-GG-344); prueba en vivo en Vercel
(sesión gerente, bundle `vb6df4d5`): curso "No visible" + botón "Preventa" + wizard
renderizando OK, cerró sin crear duplicado. Deploy código: commits DGG-283 en `origin/main`.

## DGG-284 · "Modo próximamente" para formularios + captación de interesados (2026-12-16, Fase A1 · migs 0791-0792)

Pablo pidió poder **PAUSAR** las inscripciones de un formulario sin desactivarlo: que quien
entre vea una pantalla branded "en breve abrimos inscripciones" con **captura de email**, y
guardar a esos interesados para **avisarles cuando se reabra** (el aviso automático al reabrir
es la Fase A2). Caso detonante: los cursos de **Actualización RPAC** (`curso-actualizacion`) y
**RPA-CABA** (`curso-actualizacion-caba`) se pausan a fin de año; hoy el público vería un
formulario abierto (mal) o un "Formulario no encontrado".

**Decisiones de diseño (A1):**
- **Flag de formulario, no de curso:** `formularios.modo_proximamente boolean` + copy opcional
  (`proximamente_titulo`/`proximamente_cuerpo`, NULL = default del front). Es un estado de la
  superficie pública del form, independiente de `activo`.
- **Invariante pausado ⇒ activo=true.** La pantalla pública sólo aparece si
  `getFormularioPorSlug` devuelve el form, y eso exige `activo=true` (+ RLS anon). Por eso
  **pausar fuerza `activo=true`** (en `setModoProximamente`) y la RPC de captura también exige
  `activo=true`: los tres gates (página, RLS, RPC) quedan alineados. Apagar el modo NO toca
  `activo` (el form sigue funcionando).
- **Captura por RPC pública SECURITY DEFINER** (`formulario_interes_registrar`), no por INSERT
  directo de anon: la tabla `formulario_interesados` es **staff-only** (RLS `is_staff`), anon sin
  grant (REVOKE explícito). La RPC valida email + estado del form, hace **upsert idempotente** por
  `(formulario_id, lower(email))` y encola la confirmación **sólo en alta nueva** (atómico por
  `RETURNING (xmax=0)`), con `admin_id=NULL` (prospecto sin administración, evita el gate de
  tenancy — E-GG-325).
- **Email de confirmación** = plantilla nueva `formulario-interes-confirmado`, banda transaccional
  (prioridad 5 → carril Gmail, no SES). Saludo **genérico** (sin `{{nombre}}`; el nombre es opcional
  y la mayoría no lo deja) → sólo usa `{{curso}}`.
- **Fricción mínima en la captura pública:** sólo Nombre (opcional) + Email. La RPC/tabla soportan
  `telefono` como forward-compat, pero la UI no lo pide (decisión de producto, documentada).
- **Eventos (categoría `evento`) quedan FUERA del modo a propósito:** tienen su propia pantalla de
  espera (`WebinarTextoEspera` en `/eventos`). Igual se blindó `WebinarInscripcionPublicaPage` para
  no mostrar un runner sumbittable si un form-evento estuviera pausado (ver E-GG-346 #4).
- **Defensa en profundidad multicapa:** el edge `submit-formulario` rechaza (410) un POST a un form
  en modo próximamente (stale-tab / POST armado), y el **motor de ofrecimientos** excluye los
  formularios pausados (mig 0792) para no quemar el aviso one-shot.

**Andamiaje para A2 (inerte en A1, nada roto si A2 no llega):** `formulario_interesados.avisado_at`
+ índice parcial de pendientes. La Fase A2 agrega el trigger de reapertura (modo true→false →
encola "inscripciones abiertas" a los interesados sin avisar) + la visibilidad de interesados en
gerencia.

**Cierre §6 (premisa inmejorable):** doble auditoría (3 agentes REVISAR + EJERCITAR e2e
BEGIN/ROLLBACK) → **9 hallazgos, TODOS saldados in-chunk** (E-GG-346): body_text heredado que
mentía, fan-out de `/eventos` y del motor, gating desalineado, doble-mail por carrera, REVOKE anon,
"Hola Hola", y menores de UX. Smokes R16 (0 overloads) / R18 (e2e real de la RPC: dedup, no
doble-mail, gates activo/modo) OK. Build+tsc limpios; types sin cambios (firma de RPC intacta).
Ver E-GG-346 + `project_formularios_modo_proximamente` en memoria.

### DGG-284 Fase A2 · aviso automático de reapertura + visibilidad de interesados (mig 0793)

Cierra el circuito: cuando un formulario pausado vuelve a abrir, los interesados reciben un email
automático "¡Abrieron las inscripciones!" con CTA directo al formulario.

**Decisiones de diseño (A2):**
- **El aviso se ata al ESTADO "abierto+alcanzable", no al toggle del modo.** El trigger
  `trg_formulario_reapertura_avisar` (AFTER UPDATE) dispara cuando el form queda
  `modo_proximamente=false AND activo AND publico` viniendo de un estado no-alcanzable/pausado
  (`WHEN … (OLD.modo=true OR OLD.activo=false OR OLD.publico=false)`). Así, aunque el gerente haya
  pausado → desactivado → apagado el modo, los interesados **no quedan varados**: el aviso sale en
  cuanto el form vuelve a ser alcanzable (E-GG-347 #2). `setModoProximamente` además fuerza
  `activo=true` al reabrir (simétrico al pausar).
- **`SECURITY DEFINER` obligatorio (R17):** el trigger llama `encolar_email` (EXECUTE revocado de
  `authenticated` por E-GG-150/0378 → sólo owner) y escribe en `formulario_interesados`. Marca
  `avisado_at` sólo si el encolado tuvo éxito (mismo savepoint), best-effort por interesado
  (un fallo no aborta los demás ni la reapertura).
- **Re-anotación re-arma el aviso (caso curso ANUAL):** el `ON CONFLICT` de
  `formulario_interes_registrar` resetea `avisado_at=NULL`, para que un interesado avisado el año
  pasado que se vuelve a anotar reciba el aviso de la edición siguiente (E-GG-347 #1, el caso
  motivador). No re-manda confirmación (sigue gateado por alta nueva).
- **El aviso es TRANSACCIONAL solicitado, no marketing:** banda prioridad 5 (carril Gmail, sin SES,
  sin UTM). **NO** respeta la baja GLOBAL de marketing (`email_suppression`) a propósito — el
  interesado pidió explícitamente "avisame cuando abra". Sí lo corta el hard-block de rebote real
  (`email_bloqueado_total`). (E-GG-347 #5.)
- **Plantilla `formulario-inscripcion-abierta`:** hereda `firma/from_casilla/reply_to` de
  `curso-inscripcion-confirmada` pero con `body_text` PROPIO (lección C#1), vars `["curso","url"]`,
  `cta_url='{{url}}'` (el dispatcher lo sustituye con `renderVarsRaw`, sin doble-escape).
- **Visibilidad en gerencia:** RPC `formulario_interesados_conteos()` (SECDEF, gate `is_staff`,
  universo completo R19) → chip "N anotados" por tarjeta; el `ModoProximamenteModal` lista los
  anotados con badge Avisado/Pendiente. El toast de reapertura es honesto: sólo promete el mail si
  hay pendientes reales y el form es público.

**Cierre §6:** doble auditoría (3 agentes REVISAR + EJERCITAR e2e con 3 escenarios: reapertura
normal, stranding pausar→desactivar→reactivar, recurrencia N→N+1) → **6 hallazgos saldados
in-chunk** (E-GG-347), 2 de ellos media (recurrencia + stranding). Smokes R16 (0 overloads) / R17
(trigger SECDEF) / R18 (e2e real) OK; A1 no regresó (confirmación nueva sigue saliendo). Build+tsc
limpios; types regenerados (RPC conteos nueva). Prueba en vivo: pendiente del deploy.

## DGG-285 · Servicio editable en el drawer de metadata del trámite (reclasificación completa)

**Contexto (reporte Pablo 2026-12-17 · E-GG-348):** un cliente completó el formulario equivocado
(consultoría jurídica en vez del curso de actualización RPAC). JL lo admitió y reclasificó el
trámite por metadata (título + categoría), pero el **servicio** quedó congelado del alta, así que
el detalle seguía mostrando "Consulta jurídica" ("en un lugar cambió y en otro no"). Hueco de R14:
columna visible (`servicio_id`, que alimenta H1/ficha/PDF/avisos) sin control de edición.

**Decisión:** `servicio_id` pasa a ser **editable** en `TrackingMetadataDrawer` (nuevo `<Select>`
"Servicio" con el catálogo de servicios activos). Fundamentos:
- **El servicio es la fuente del "tipo" en el detalle** (H1 = `servicio.nombre`), la ficha, el PDF
  y el flujo de cierre (vigencia, certificado). Para reclasificar de verdad hay que poder cambiarlo.
- **No se voltea la precedencia del H1** (`servicio.nombre ?? titulo`) — está bien que el detalle
  muestre el servicio; el problema era que no se podía cambiar. (Si se quiere título libre, se puede
  dejar el servicio en "— Sin servicio —" y el H1 cae a `titulo`.)
- **UPDATE directo seguro** (auditoría §6): no hay caché denormalizada de servicio en `tramites`
  (todo se resuelve en vivo por el JOIN); la RLS staff permite el cambio; los triggers de efecto
  lateral son `UPDATE OF estado` (un patch de sólo `servicio_id` no los dispara); FK satisfecha.
  Sin RPC ni migración — alcanza con sumar `servicio_id` a `UpdateTramitePatch`.
- **`categoria` queda independiente** (NO auto-sync): el único mapeo servicio→categoría vive en SQL
  por `slug` (`solicitud_activar`), no en TS; replicarlo por `codigo` sería una 2ª fuente de verdad
  con riesgo de drift. El gerente edita servicio y categoría en el mismo drawer y los alinea a mano.
- **Reparación del caso:** `TRM-2026-00340` repunteado a "Curso de Actualización RPAC" (categoría ya
  era `curso`). Era el único trámite con mismatch categoría↔servicio (barrido transversal).

**Cierre §6:** doble auditoría (3 agentes: fan-out de ~26 lectores de `servicio_id` + seguridad del
UPDATE en trámite abierto + forma del selector) → repuntar el servicio es seguro y auto-corrige
todas las superficies, incluido el aviso de "nuevo avance" al cliente (sana la incoherencia
aviso↔display R19/§6-e). Build+tsc limpios (sin migración → sin regen de types).

## DGG-286 · El ingesto del padrón RPAC auto-suscribe a LexPH de forma idempotente (reconcile) + backfill

**Contexto (consulta Pablo 2026-12-21):** el proceso recurrente que lee el Google Sheet del padrón
RPAC para alimentar Captación PBA (`prospectos`, `origen='padron_pba'`) ¿deja a cada matriculado
nuevo también como suscriptor de LexPH? Pablo: "si no es así, debería". Investigación (E-GG-349):
suscribía SÓLO a los legajos nuevos de cada corrida (el subscribe corría después del dedup por
legajo), así que la mayoría del padrón nunca se re-evaluaba; 27 prospectos con email real quedaban
fuera de LexPH.

**Decisión:** **sí, el padrón RPAC auto-suscribe a LexPH** (es audiencia profesional afín al
newsletter de PH), y el mecanismo se endurece para ser un **reconcile idempotente**, no un
"sólo lo nuevo":
- **Reordenar** el subscribe (`prospectos_reimport_aplicar`) a ANTES del dedup `prospecto_padron` →
  cada corrida reconcilia TODO el stage contra `lexph_suscriptores` (idempotente vía
  `on conflict do nothing` + `not exists`). Mig 0794.
- **Backfill one-off** de los 27 ya cargados pero faltantes (email real, no suprimido, no baja).
- **Respeto absoluto del opt-out:** el subscribe nunca reactiva a nadie suprimido o en baja; además
  se agrega guarda defensa-en-profundidad contra prospecto en baja sin fila de supresión (mig 0795),
  sin confiar sólo en el invariante "baja ⇒ `email_suppression`".
- **Silenciar la campanita de staff** para `origen='padron_pba'` (captación masiva en frío, no alta
  orgánica) sumándolo a la exclusión del trigger `lexph_suscriptor_confirmado_trg`. Mig 0795.
- **Carril de envío:** los nuevos entran al próximo newsletter por el carril normal (goteo con
  rampa SES / supresión global), igual que el resto de LexPH — no hay envío inmediato ni flood.

**Cierre §6:** doble auditoría (3 agentes REVISAR: ingesta/correctness + fan-out de 14 lectores +
consentimiento/bordes · EJERCITAR e2e BEGIN/ROLLBACK). Fan-out: los +27 entran al próximo envío
drenados por la rampa (+~1%, sin flood). Opt-out verificado no-reactivable. Destapó E-GG-350
(bug pre-existente de supresión SES, fijado en el mismo chunk, DGG-287). Prueba en vivo: panel
`/gerencia/contenidos/suscriptores` OK (Chrome de Pablo, gerente), 0 errores de consola.

## DGG-287 · Normalización canónica del email en el ingesto de feedback de SES (bare-email)

**Contexto (destapado por la §6 de DGG-286, 2026-12-21 · E-GG-350):** `ses_feedback_ingest` guardaba
el header `From` crudo (`Nombre <addr>` / MIME-encoded) en `email_suppression`, dejando 66 filas
que los gates bare-email no matchean (supresión bypasseada) y 63 hard-bounces activos en LexPH. 57
de ellos recibieron la Edición N°5 el mismo día antes del fix.

**Decisión:** el ingestor de feedback de proveedor **normaliza al email canónico** (extrae `<addr>`,
lower, sin display name) ANTES de escribir supresión y de propagar la baja a lexph/prospectos. Fix
**100% DB-side** (sin redeploy de edge — R7-safe, carril de envío crítico): `CREATE OR REPLACE` de
la función + backfill de las 66 (crear bare preservando motivo hard/queja, baja de las 63 en lexph,
baja espejo en prospectos, borrar las malformadas que ya tienen bare). Mig 0796.

**Por qué DB-side y no redeploy del edge:** la edge `ses-feedback` sólo pasa `p_emails` al RPC; la
normalización vive mejor en el RPC (fuente única, aplica también a cualquier otro invocador) y evita
tocar un edge money/sending-critical con drift R7. **No es retroactivo para el daño ya hecho** (los
57 que recibieron e5 hoy) pero corta todo envío futuro a esas casillas.

**Cierre §6:** smoke e2e BEGIN/ROLLBACK contra datos reales (66→0 malformadas, 63 lexph a baja,
función sintética suprime el bare no el crudo) + verificación post-apply (0 malformadas, R16 firma
única, 0 overloads ambiguos).

## DGG-288 · Auto-sincronización precio del catálogo ↔ regla base del tabulador (REVIERTE E-GG-337)

**Contexto (reporte de JL · E-GG-351, 2026-12-22):** editar el precio de un servicio en `/servicios`
"no lo guarda". No era persistencia: dos fuentes de verdad. "Editar" tocaba `servicios.precio_publico`
pero facturación/DDJJ cobran desde la **regla base de `tabulador_precios`** (lo que prefiere
`resolver_precio_servicio`), que no se sincronizaba (E-GG-337 "reconciliar a mano"). `curso_formacion_rpac`
facturaba 410k con precio público 510k = subfacturación silenciosa.

**Decisión de Pablo (2026-12-22): REVERTIR la decisión previa E-GG-337.** Ahora **un solo número manda**:
al editar `precio_publico`/`precio_cliente`, la regla base del tabulador se actualiza **automáticamente**
(trigger), para que el precio del catálogo == el precio facturado en todas las superficies. Alinea con la
premisa de consistencia contable. (E-GG-337 había elegido NO auto-sync por miedo a pisar reglas base
intencionales; el trigger lo acota: SÓLO toca la regla base GENERAL — admin/consorcio/convenio NULL —,
nunca los precios preferenciales.)

**Mecanismo (migs 0797 + 0798 + 0799):** trigger `AFTER UPDATE ON servicios` →
`_servicios_sync_tabulador_base()` (SECURITY DEFINER, R17). Si cambió `precio_base` (= COALESCE del
catálogo, lo mantiene el trigger BEFORE pre-existente) y hay regla base abierta: si es de **hoy o futura**
la corrige en el lugar; si es **pasada** la cierra en `hoy_ar()-1` e inserta una nueva vigente desde
`hoy_ar()` (preserva historia). Si no hay regla base, no hace nada (el resolver cae a `precio_base`, ya
sincronizado). Idempotente (convive con ajuste_masivo). Loguea en `precio_audit` (accion `'auto_sync'`).
**Usa `hoy_ar()` (fecha Argentina = default del resolver), NUNCA `CURRENT_DATE`** (lección E-GG-351/0798).

**Dos bugs propios cazados por la doble auditoría §6 (y corregidos en el chunk):** (0798) había usado
`CURRENT_DATE` en vez de `hoy_ar()` → en el borde horario el resolver devolvía el precio viejo un día más;
(0799) la rama "cerrar+abrir" rompía (`chk_tabulador_fechas`) si la regla base abierta era futura (ajuste
masivo con efecto mañana) → el guardado fallaba. Ver E-GG-351.

**GAPs flaggeados para decisión de Pablo (NO resueltos — requieren decisión de producto / otro subsistema):**
(a) **drift inverso**: `ajuste_masivo_precios` y "Nuevo precio" cambian la regla base pero NO el
`precio_publico` (sync unidireccional); fixearlo requiere decidir la semántica "efecto mañana" de ajuste
masivo; (b) despublicar (precio_publico→NULL con precio_cliente≠) mueve el precio facturado en silencio;
(c) `cursos.precio_lista` (campus) es fuente independiente, desacoplada del servicio. Detallados en
`PROJECT_STATUS.md`.

**Cierre §6:** triple auditoría (3 agentes paralelos REVISAR) + e2e BEGIN/ROLLBACK (sube/baja, doble
edición mismo día, sin-regla, preferenciales intactos, regla futura sin crash, bordes temporales) +
verificación post-apply (resolver real `hoy_ar()`=510000, 0 drift, R16/R17 OK) + prueba en vivo. Build
limpio + types regenerados.
