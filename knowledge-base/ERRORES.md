# ERRORES.md — Plataforma Gestión Global

> Bitácora viva (regla 9 / D10). Todo bug que cueste >30 min se documenta acá,
> el mismo día. Formato por entrada. Los E## históricos heredados de MANAXER
> están en `05_REGLAS_ERRORES_DECISIONES.md` §2 — no se recopian; acá van los
> NUEVOS de este proyecto.

<!--
## E## · Título corto
- **Síntoma:**
- **Causa raíz:**
- **Fix:**
- **Prevención:**
- **Fecha / módulo:**
-->

## E-GG-108 · "N emails atascados (cron caído?)" — dos bugs distintos detrás de un banner
- **Síntoma:** José (2026-07-13, doc wave 5) ve el banner de salud en el Inicio:
  *"Alerta crítica · Cola de emails: 5 emails atascados (cron caído?)"*.
- **Causa raíz (dos cosas independientes, no confundir):**
  1. **El banner en sí = falso positivo del throttle.** El dispatcher envía 1
     email cada 5 min (throttle global hard, E42/D05). Un burst de N emails
     legítimos tarda N×5 min en drenar, así que emails esperando +30min son
     NORMALES. El health check (`check_email_queue_atascada`) gritaba "crítico"
     ante cualquier backlog de +30min → falsa alarma recurrente. El check keyea
     `enviado_at IS NULL` (no `status`).
  2. **Bug latente separado de `status` (no era lo que veía JL).** El cron
     corría OK (2880 corridas 200) y los emails SÍ se entregaban (101 con
     registro real en `sent_emails`), pero el path de éxito de dispatch-emails
     seteaba `enviado_at` **sin avanzar `status` a 'sent'/`sent_at`** (ídem
     `failJob` agotado sin `status='failed'`). 101 emails entregados quedaban
     `'pending'` — invisible para JL (ni el health check ni EmailQueuePage leen
     `status`), pero deuda de reporting. Deriva de columnas duplicadas (R8).
- **Fix:** (a) **health-flows-check reescrito** — crítico SÓLO si hay cola
  due-sin-enviar Y el más viejo espera >20min Y el dispatcher no marcó envíos
  en ese lapso (`email_throttle.last_sent_at` stale). Distingue "throttle
  drenando" (ok) de "cron caído real". **Esto arregla el banner.** (b)
  dispatch-emails éxito → `status='sent', sent_at`; failJob agotado →
  `status='failed'` + backfill mig 0333 (las 101 → 'sent' con verdad). **Esto
  arregla la higiene de `status`, no el banner.**
- **Prevención:** una alarma cuyo umbral no contempla el throttle del sistema
  que vigila da falsos positivos crónicos. En tablas con columnas duplicadas
  legacy/nuevas (R8), toda transición de estado debe tocar AMBAS mitades.
- **Decisión de Pablo (2026-07-13):** NO tocar la tasa de envío (throttle
  heredado intacto), sólo la alarma. Verificado en vivo: health check → email
  OK "Cola de emails al día".
- **Fecha / módulo:** 2026-07-13 · emails · `health-flows-check` + `dispatch-emails` + mig 0333.

## E-GG-109 · Conciliar pago sin monto parcial ni atribución al partner
- **Síntoma:** José (2026-07-13, doc wave 5): al conciliar un pago informado
  desde "Pagos informados", el modal sólo mostraba el comprobante con su saldo
  total; *"si hace un pago parcial por acá no lo podemos imputar y tampoco
  aparece si Participa el partner"*. En cambio el flujo Cta.Cte.
  (RegistrarCobranzaDrawer) sí ofrece pago parcial + "Participa partner".
- **Causa raíz:** `pago_conciliar` imputaba `v_pago.monto` (correcto) pero el
  modal no lo mostraba ni permitía ajustarlo, y pasaba `NULL` al partner; sin
  paridad con el único otro writer de cobranzas.
- **Fix:** mig 0334 (DROP+CREATE por R16, +`p_monto` +`p_partner_id_atribucion`
  cableados a `registrar_cobranza_comprobante`, que valida monto≤saldo) +
  ConciliarModal con importe editable, preview saldo actual→este pago→saldo
  después, y selector "Participa partner". e2e: informar no mueve saldo →
  conciliar parcial $50k baja 205k→155k exacto, movimiento atribuido al partner.
- **Prevención:** consistencia contable — cada superficie que registra cobranza
  ofrece los mismos controles (parcial + partner) y pasa por el mismo writer.
- **Regresión de permisos (E-GG-109b, misma auditoría §6):** la mig 0334 usó
  `DROP FUNCTION` + `CREATE FUNCTION`. Como el proyecto tiene `ALTER DEFAULT
  PRIVILEGES` que auto-otorga EXECUTE a anon/PUBLIC en toda función nueva
  (E-GG-88), la nueva `pago_conciliar` quedó ejecutable por **anon** con la
  anon-key pública — el `DROP` borró el `REVOKE` que traía la versión original.
  Peor: el guard `IF NOT private.is_staff()` **falla-abierto para anon**
  (auth.uid()=NULL → is_staff()=NULL → `NOT NULL`=NULL → el IF no dispara).
  Fix mig 0336: `REVOKE ALL … FROM PUBLIC, anon` + guard endurecido a
  `IS NOT TRUE` (rebota NULL además de false). Verificado: anon → 42501.
  **Regla nueva de higiene:** toda mig que haga `DROP+CREATE` de una función
  staff-only debe re-emitir el `REVOKE ALL … FROM PUBLIC, anon` (no alcanza el
  GRANT); y los guards `is_staff()` deben usar `IS NOT TRUE`, no `NOT`.
- **Fecha / módulo:** 2026-07-13 · facturación · `pago_conciliar` + PagosInformadosPage + mig 0336.

## E-GG-110 · Gestoría no veía la Nota de texto que respondió el cliente
- **Síntoma:** José (2026-07-13, doc wave 5): el cliente responde un pedido de
  documentación con una **Nota de texto** (no archivo); al gestor le llega el
  mail "info nueva disponible" pero *"a gestoría no le aparece lo que completó
  el cliente (era una Nota, no era un archivo adjunto)"*.
- **Causa raíz:** `gestor_obtener_info_solicitud` agregaba los items del pedido
  con `AND it.archivo_path IS NOT NULL` → sólo los que tenían archivo; las
  respuestas de texto (`respuesta_texto`, sin archivo) quedaban excluidas del
  payload que ve el gestor.
- **Fix:** mig 0335 (CREATE OR REPLACE, misma firma): incluir items con archivo
  O `respuesta_texto`, y devolver el texto. AccesoExternoPage + generateTramitePdf
  renderizan la nota (📝) cuando no hay archivo. e2e: cliente responde
  "El Número de Legajo es 15635" → el RPC del gestor ahora devuelve el texto.
- **Prevención:** cuando un flujo acepta 2 formas de respuesta (archivo O texto),
  toda vista downstream debe contemplar ambas — no filtrar por una sola.
- **Fecha / módulo:** 2026-07-13 · gestoría · `gestor_obtener_info_solicitud` + AccesoExternoPage.

## E-GG-49 · Adjunto del gestor no abre ("Bucket not found")
- **Síntoma**: Pablo (2026-06-04 captura): la línea de tracking "Aporte de
  gestoría externa" con un adjunto (el certificado del trámite). Al abrir
  el adjunto, la URL
  `.../storage/v1/object/public/gestor-uploads/<path>` devuelve
  `{"statusCode":"404","error":"Bucket not found"}`.
- **Causa raíz**: el bucket `gestor-uploads` se creó **privado**
  (`public=false`) en la mig 0095, pero TODO el código que sube ahí
  (`subirAdjuntoGestor` en accesoExterno.ts:62, `subirAdjuntoTracking`
  en trackings.ts:624) usa `getPublicUrl()`. Una URL pública no resuelve
  sobre un bucket privado — Supabase devuelve el mensaje engañoso
  "Bucket not found" (en realidad es "el bucket no es público"). La URL
  pública se guardaba en `archivos_urls` de la línea y el componente la
  abría directo con `<a href>` → 404.
- **Por qué no se detectó antes**: el contenido es visible para gerencia
  por la policy `gestor_up_staff_select`, pero gerencia accede vía la app
  con su sesión; el bug se ve al abrir la URL pública cruda (como hizo
  JL). El cliente, que NO es staff, nunca podría haberlo abierto.
- **Fix** (decisión de Pablo vía AskUserQuestion): **mig 0191** marca el
  bucket `gestor-uploads` como **público**, igual que
  `tramite-documento-final` (que ya es público y contiene el mismo tipo
  de contenido: documentos finales del trámite). El path es
  no-adivinable (token/tracking-id + timestamp + random de 6 chars).
  Sin cambios de código — el código ya usaba `getPublicUrl()`
  correctamente; sólo faltaba que el bucket fuera público.
  - **Verificado en vivo**: la URL del adjunto que JL reportó roto
    ahora responde `HTTP 200` (curl real contra producción).
- **Auditoría transversal** (getPublicUrl × buckets privados): barrido de
  los 12 matches de `getPublicUrl` del código contra el estado
  público/privado de cada bucket. Reconciliación completa:
  - **9 calls reales** a buckets públicos correctos (avatars,
    encuesta-testimonios, tramite-documento-final, campus-media,
    emisor-logos, formulario-previews, formulario-descargas, y los 2 de
    gestor-uploads ahora público).
  - **2 son comentarios**, no llamadas (accesoExterno.ts:6 y
    solicitudes.ts:215 — el código real ahí usa `createSignedUrl()`
    porque `form-adjuntos` es privado: patrón correcto).
  - **1 hallazgo: `partners.ts:146` usa `getPublicUrl()` sobre
    `partner-facturas` que es PRIVADO** → mismo bug latente, **resuelto
    en la misma sesión (mig 0192)**. El partner sube su factura PDF, la
    URL pública rota se guarda en `comprobantes.partner_factura_pdf_url`,
    y **el CLIENTE la descarga desde su portal**
    (`PortalComprobanteDetailPage.onDescargarPdf` → `fetch(url).blob()` →
    "el cliente recibe LA FACTURA, no una réplica"). El cliente NO es
    staff ni partner → ni la RLS del bucket lo dejaría leer: es
    **exactamente el patrón de gestor-uploads** (lector no-staff). Hoy el
    bucket tiene 0 archivos → era latente, no manifiesto. **Fix (decisión
    de Pablo, mismo criterio que gestor-uploads): mig 0192 marca
    `partner-facturas` público.**
    - Nota de honestidad técnica: un análisis inicial supuso "sólo leen
      staff+partner → conviene URL firmada"; era **incorrecto** — el
      cliente la descarga y no satisface la RLS. La reconciliación
      completa del flujo write→store→read lo corrigió.
  - **Resultado tras 0191+0192**: TODOS los `getPublicUrl()` del código
    apuntan a buckets públicos, y el único bucket privado consumido
    (`form-adjuntos`) usa `createSignedUrl()` correctamente. Clase de bug
    cerrada, sin latentes restantes.
- **Prevención**: cualquier `upload()` a un bucket seguido de
  `getPublicUrl()` requiere que el bucket sea público. Si es privado,
  usar `createSignedUrl()`. Smell check: cruzar cada `getPublicUrl` con
  `storage.buckets.public`. Y al rastrear quién lee una URL, seguir el
  flujo completo write→store→read (la URL puede guardarse en una columna
  y consumirse desde un módulo distinto y por un rol distinto al que
  sube).
- **Fecha / módulo:** 2026-06-04 · `supabase/migrations/0191`
  (gestor-uploads) + `0192` (partner-facturas). Clase de bug cerrada.

## E-GG-48 · "Se salió del sistema" tras enviar formulario desde portal cliente
- **Síntoma**: José Luis (2026-06-04): "Después de enviar, desde el portal
  del cliente, la solicitud del Certificado de Acreditación, confirmó el
  envío y se salió del sistema." Reproducción manual confirmó el
  comportamiento.
- **Causa raíz** (NO es un logout técnico, es UX): el flujo "Nuevo
  servicio" del portal navega al cliente desde `/portal/nuevo-servicio`
  hacia `/formulario/:slug?origen=portal`. Esa ruta es la página
  PÚBLICA `FormularioPublicoPage` que renderiza `SiteNav` + `SiteFooter`
  públicos en lugar del `PortalLayout`. La sesión sigue válida en
  memoria, pero el cliente visualmente queda "fuera" del portal:
  - No ve el sidebar con Mis Gestiones / Mi cuenta / etc.
  - Ve el SiteNav con el botón "Ingresar" que sugiere "no estás
    logueado".
  - Tras enviar, ve la pantalla verde "¡Listo!" pero sin link de vuelta
    al portal. Para volver, debe tipear `/portal` en la URL o tocar el
    logo (que va a la landing pública).
- **Fix**:
  - **`FormularioRunner.tsx`**: tras submit OK, si `origenCanal === 'cliente'`
    y NO hay `redirect_url_after` configurado, redirige automáticamente
    a `/portal/gestiones` usando `useNavigate()` (NO `window.location`,
    así la SPA preserva la sesión sin recargar). Además, en la pantalla
    de confirmación verde se muestra:
    - Mensaje "Te llevamos de vuelta a tu portal en un instante…"
    - Botón "Volver a mi portal ahora" (link a `/portal/gestiones`).
  - **`SiteNav.tsx`**: usa `useAuth()`. Si `user` no es null, reemplaza
    el botón "Ingresar →" por "Mi portal" (icono LayoutDashboard,
    link a `/portal`). Resuelve también el caso del cliente que ya
    estaba en el portal y aterriza en cualquier página pública.
- **Aprovechado en el mismo chunk**: cambio del formulario
  `certificado-rpac` solicitado por Pablo. Se eliminó la sección
  "Destino del certificado" (campos: destino, CUIT consorcio,
  denominación consorcio) y se reemplazó por una sección informativa
  ("El certificado es válido 30 días para cualquier destinatario,
  incluyendo consorcios y entidades que lo requieran"). Aplicado vía
  UPDATE directo al `schema.sections` jsonb.
- **Auditoría transversal** (1 agente Explore con scope "portal→público
  sin retorno"). Otros lugares con el mismo patrón pero menor impacto,
  pateados a backlog:
  - `PortalWebinarsPage` → "Unirme al webinar" abre link externo en
    nueva tab. Es esperado (Zoom/Webex), bajo impacto.
  - `VerificarCertificadoPage` (pública) no detecta si el visitante es
    el dueño del cert para personalizar la UI ("Este es tu
    certificado", link a Mis certs). Mejora futura, no es bug.
- **Prevención (regla nueva propuesta)**: cualquier flujo que navegue
  desde una sección autenticada (portal/gerencia) a una página pública
  debe (a) preservar contexto visual del usuario logueado en la nav
  (SiteNav adaptativo) y (b) garantizar un camino claro de vuelta al
  contexto autenticado post-acción. Anti-patrón: usar
  `window.location.href` cuando se puede usar `navigate()` de react
  router (el primero recarga la SPA y pierde estado in-memory; el
  segundo lo preserva).
- **Fecha / módulo:** 2026-06-04 · `src/modules/public/components/FormularioRunner.tsx`,
  `src/components/site/SiteNav.tsx`, schema BD del formulario
  `certificado-rpac`.

## E-GG-47 · Cobranza · Anular movimiento del par revertido descalibra la caja
- **Síntoma**: Pablo (2026-06-04 análisis conceptual): "si cobré $1000 y lo
  revierto, el par suma 0. Si después anulo el ingreso original que tuvo
  la reversión, queda el contrasiento de −$1000 huérfano. Caja queda en
  −$1000". Confirmado en producción real:
  - Caja "MP. Gestión Global", par revertido $175.000: si anulamos el
    original revertido → delta −$175k, saldo de la caja queda en
    −$50.000. Si anulamos el contrasiento → delta +$175k, saldo
    queda en $300.000. Ambas posibilidades eran reales y la RPC las
    dejaba pasar.
- **Causa raíz**:
  1. **Modelo conceptual mezclado en el código**. "Anular" debería ser
     para movimientos que NUNCA participaron de un ciclo contable;
     "Revertir" cierra un ciclo y, una vez cerrado, **ningún miembro
     del par puede tocarse más**. La RPC `fz_anular_movimiento` no lo
     entendía así: sólo vetaba el caso de "tiene imputaciones".
  2. Cuando se revierte, el RPC `fz_revertir_movimiento` borra las
     imputaciones del original (eso es correcto — devuelve el
     comprobante a "pendiente"). Resultado: el original queda con
     `revertido_at` seteado pero **sin imputaciones**, y el guard
     existente lo dejaba pasar a anulado.
  3. El contrasiento (`origen='reversion'`) nunca tiene imputaciones
     por diseño. También pasaba el guard.
  4. La UI sólo bloqueaba el botón Anular para movimientos ya
     revertidos / anulados. No miraba si el movimiento era un
     contrasiento.
- **Fix**:
  - **Mig 0186**: `fz_anular_movimiento` ahora tiene 3 guards en este
    orden: (1) `revertido_at IS NOT NULL` → `movimiento_revertido_no_se_puede_anular`,
    (2) `origen='reversion'` → `movimiento_contrasiento_no_se_puede_anular`,
    (3) imputaciones > 0 → `movimiento_con_imputaciones_usar_revertir`
    (existente).
  - **`FinanzasDashboardPage.tsx`**: agregamos `&& m.origen !== 'reversion'`
    a la guarda del botón Anular. Ahora el botón sólo aparece en
    movimientos que pueden anularse sin riesgo.
  - **`errors.ts`**: 6 nuevos mappings humanizados para los códigos de
    error del ciclo anular/revertir (defensa en profundidad por si
    alguien llama la RPC directamente y la UI no filtró el botón).
  - **Smoke e2e in-mig**: aplica `fz_anular_movimiento` sobre el par
    revertido REAL en producción y verifica los 2 rejects.
  - **Browser test en Vercel**: confirmamos que los 2 contrasientos
    visibles en la tabla muestran 0 botones y los originales revertidos
    también. Movimientos normales muestran Revertir + Anular OK.
- **Auditoría a fondo posterior** (Pablo: "audita este chunk a fondo, no
  quiero que se repercuta en ningún otro lugar"). 3 agentes en paralelo
  (RPCs/triggers con patrón soft-delete + UI botones acción + invariantes
  contables BD). Capitalizado en mig 0187 dos invariantes adicionales
  que el frontend asumía pero la BD no enforce:
  - **CHECK `chk_cae_no_anulable`** en `comprobantes`: `cae IS NULL OR
    estado <> 'anulado'`. La UI ya bloqueaba pero un UPDATE manual
    podía romperlo. 0 violaciones en producción al momento de aplicar.
  - **Trigger `trg_imp_validar_sum`** en `movimiento_imputaciones`:
    bloquea inserts/updates que sobre-imputen un movimiento (suma >
    monto). Defensa en profundidad al recálculo del saldo del
    comprobante. 0 violaciones en producción al momento de aplicar.
- **Pateado a otro chunk** (no aplicado acá):
  - Bloqueo de reapertura de trámite cerrado (requiere decidir si
    "reabrir" es válido como operación normal o nunca).
  - Partner rendición cancelada con re-atribución de movimientos
    (más complejo, requiere análisis de flujo).
- **Prevención (regla nueva propuesta para CLAUDE.md)**: cualquier RPC
  que haga **soft-delete sobre una entidad que pueda pertenecer a un
  par/ciclo contable** (reversión, transferencia, NC/ND, rendición)
  DEBE vetar la eliminación si la entidad ya está dentro del ciclo.
  Smoke obligatorio sobre el par real al cerrar la mig. Y en UI, el
  botón de la acción no debería mostrarse si la BD la veta — no
  esperar al toast de error.
- **Fecha / módulo:** 2026-06-04 · `supabase/migrations/0186, 0187`,
  `src/services/api/finanzas.ts`, `src/lib/errors.ts`,
  `src/modules/finanzas/pages/FinanzasDashboardPage.tsx`.

## E-GG-46 · Patrón estado-derivado-vs-propagado en otros 2 lugares (auditoría preventiva pos E-GG-45)
- **Síntoma (preventivo)**: José Luis (2026-06-04): "auditá este chunk a fondo,
  quiero que esta falla no se repercuta en ningún otro lugar ni en la
  visión de ningún usuario". Lanzados 3 agentes en paralelo (vistas
  gerencia, vistas cliente/partner/gestor/alumno, RPCs+análogos
  directos). Encontrados 2 lugares con el MISMO patrón causa raíz que
  E-GG-45:
  1. **Banner "Necesitamos documentación" en PortalHome** (cliente):
     `listPedidosAbiertosCliente()` filtra pedidos por `estado='abierto'`
     pero no mira el estado del trámite vinculado. Si el trámite ya está
     `cerrado`/`cancelado` (CIERRE-EXT/DGG-38), el cliente sigue viendo
     el banner urgente "Necesitamos documentación para tu trámite" para
     una gestión que ya terminó.
  2. **Grilla de Prospectos** (`ProspectosListPage`):
     `listProspectos()` no joinea con `administraciones`. Cuando un
     prospecto se convierte (`convertido_at`+`convertido_a_administracion_id`)
     pero el cliente convertido después se da de baja
     (`administraciones.activo=false` / `estado='baja'`/'suspendido'`),
     el prospecto sigue mostrándose como "Convertido ✓" verde sin pista
     de que el cliente ya no está activo. El gerente puede confundirse
     contando "prospectos convertidos" como clientes activos.
- **Causa raíz común** (idéntica a E-GG-45): A genera B con ciclo
  propio; B llega a estado terminal pero A no se propaga (por diseño).
  La UI tiene que derivar el estado real combinando ambos via join.
- **Fix**:
  1. `listPedidosAbiertosCliente()` (`src/services/api/tramitePedidosDoc.ts`):
     ahora joinea `tramites.estado` y filtra en memoria los pedidos
     cuyo trámite está en `TRAMITE_TERMINAL_PARA_BANNER = {cerrado,
     cancelado}`. El banner desaparece automáticamente cuando la
     gestión está terminada.
  2. `listProspectos()` (`src/services/api/webinars.ts`): joinea
     `administraciones:convertido_a_administracion_id(activo,estado)` y
     expone `cliente_activo` + `cliente_estado` en un nuevo tipo
     `ProspectoListItem`. La UI muestra badge gris **"Cliente de baja"**
     cuando `cliente_activo===false` o badge amber **"Cliente
     suspendido"** cuando `cliente_estado='suspendido'`. El badge
     verde "Convertido" sigue mostrándose porque la conversión sí pasó
     históricamente — pero el gerente ahora ve el contexto.
- **Lo que NO se cambió** (decisiones explícitas):
  - **No** se agregó propagación por trigger (cierre de trámite → cierre
    de pedido_doc; baja de cliente → flag en prospecto). Misma razón que
    E-GG-45: las entidades A son registro histórico, B tiene ciclo
    propio; mantener la separación en BD y derivar en UI es más limpio.
  - **No** se quitaron los prospectos convertidos de la grilla "Convertidos".
    El gerente puede querer ver el historial completo de prospectos
    captados. La info del estado actual del cliente sí se agrega.
- **Análogos menores pateados a mejora futura** (auditoría detectó pero
  no son del patrón visual exacto que pidió JL):
  - `cliente_tramites_listar` / `cliente_webinars_listar` no validan
    `administracion.activo` del cliente logueado. Si se da de baja pero
    aún tiene sesión activa, sigue viendo todo. Es más tema de auth/RLS
    que del patrón #14 — fuera del scope de este chunk.
  - `partner_mis_comprobantes` no refleja baja de cliente. Reporte
    interno, bajo impacto.
- **Prevención (Patrón #14 refinado)**: cualquier RPC/service que
  liste entidades cuyo `*_id` apunta a una entidad con estados
  terminales DEBE joinear el estado de la entidad referida. La UI
  consumidora decide si filtrar, agregar badge contextual o cambiar
  el CTA. Tres patrones canónicos al respecto:
  - **Filtrar** (banner docs): si A es accionable y B terminal, A no
    debería aparecer.
  - **Badge contextual** (prospecto convertido): mantener la fila pero
    agregar info del estado de B.
  - **CTA condicional** (solicitud + trámite, E-GG-45): mantener la
    fila y la acción pero cambiar el verbo del CTA.
- **Fecha / módulo:** 2026-06-04 · `src/services/api/tramitePedidosDoc.ts`,
  `src/services/api/webinars.ts`, `src/modules/webinars-admin/pages/ProspectosListPage.tsx`.

## E-GG-45 · "Procesar" en card de solicitud cuyo trámite ya está cerrado
- **Síntoma:** José Luis (2026-06-04 capture): en la grilla de Solicitudes
  Recibidas (`/gerencia/solicitudes`) aparece una card del **Curso inicial
  de formación de administradores** con estado `ACTIVADA` y CTA "Procesar →"
  apuntando al detalle. JL: "el trámite ya está Cerrado". Click → entra al
  SolicitudDetailPage, ve badge verde "Activada" + link al trámite cerrado.
  La acción de "procesar" ya no aplica, pero el CTA insinúa que sí.
- **Causa raíz:** dos cosas:
  1. El cierre del trámite (`tracking_cerrar`, DGG-38) **no propaga** al
     `estado` de la solicitud que lo originó. La solicitud queda en
     `activada` perpetuamente, sea cual sea el destino del trámite. Esto
     es por diseño (la solicitud es registro histórico), no un bug — pero
     la UI no compensa.
  2. `SolicitudCard.tsx` hardcodea la label "Procesar" sin mirar ni el
     estado de la solicitud ni el del trámite vinculado.
- **Fix:**
  - `listSolicitudes` y `getSolicitud` ahora hacen join con
    `tramites:tramite_id(estado,codigo)` y exponen `tramite_estado` +
    `tramite_codigo` en `SolicitudListItem`.
  - `SolicitudCard.tsx` calcula el CTA con un switch sobre el ciclo de
    vida real combinando ambos estados:
    - `activada` + trámite cerrado/cancelado → "Trámite cerrado" en gris
      slate + mini-chip emerald "Trámite XX cerrado" arriba del bloque
      solicitante.
    - `activada` + trámite abierto → "Ver trámite".
    - `descartada` / `rechazada` → "Ver detalle".
    - Resto (recibida/en_revision/derivada) → "Procesar" (original).
- **Prevención:** **Patrón #14** del catálogo de auditoría — "estado
  de entidad derivado vs estado propagado". Cada vez que una entidad A
  genera una entidad B y B tiene un ciclo de vida (estados terminales),
  preguntarse si las grillas de A muestran info engañosa cuando B llega
  a terminal. Si no se propaga (decisión arquitectural), la UI tiene que
  derivarlo con un join. Hay 2 otras vías análogas que merece auditar
  más adelante: (a) `formulario_submissions` cuyo `solicitud_id`
  generado está activado, y (b) `prospectos` cuyo cliente convertido
  está dado de baja.
- **Fecha / módulo:** 2026-06-04 · `src/modules/solicitudes/`.

## E-GG-44 · Mensajes técnicos crudos de servicios externos llegan al cliente (sweep preventivo Pattern-5)
- **Síntoma:** mandato de auditoría preventiva pos-E-GG-39 (José Luis, "no
  dejés nada para mañana"). El bug E-GG-39 (Supabase Auth devolvió "Password
  is known to be weak..." en inglés al cliente del portal) capitalizó el
  patrón. El sweep transversal sobre todas las edge fns reveló **19 hits**
  donde `error.message` crudo de servicios externos (Supabase Auth, Gmail API,
  ARCA SOAP, Zoom) se propagaba al frontend sin humanizar.
- **Clasificación de los hits** (cliente-facing vs background-only):
  - **8 cliente-facing** (el usuario VE el mensaje en un toast): humanizadas
    en este sweep.
    1. `crear-gerente/index.ts:97,114` · gerencia crea otro usuario.
    2. `alta-cliente-portal/index.ts:122,160` · alta de cliente con acceso.
    3. `send-comprobante-email/index.ts:115` · Gmail API al enviar comprobante.
    4. `cj-enviar-pdf/index.ts:117` · Gmail al enviar PDF jurídico.
    5. `zoom-meeting-create/index.ts:153` · creación de reunión Zoom.
    6. `zoom-webinar-create/index.ts:145` · creación de webinar Zoom.
    7. `arca-autorizar-comprobante/index.ts:57` · job lookup ARCA.
  - **11 background-only** (cron/webhook, errores van a logs sin llegar al
    UI): se dejan con `error.message` crudo. Incluye: `dispatch-emails`,
    `dispatch-push`, `dispatch-vencimientos`, `dispatch-recupero`,
    `dispatch-arca-emission`, `notify-vencimientos`, `email-bounce-harvester`,
    `gmail-pubsub-webhook`, `webex-webhook`, `health-flows-check`,
    `db-health-alert-check`.
- **Fix:**
  - Helper centralizado nuevo: `supabase/functions/_shared/humanize.ts`
    con `humanizeUpstream(rawMessage, fallback?)` y `humanizeUpstreamMsg()`.
    Mapas regex para los 22 casos comunes de Supabase Auth + Gmail + ARCA
    + Zoom + red/infra. Fallback genérico en español que NO incluye el
    mensaje técnico crudo (no leakea info al cliente).
  - 8 edge fns cliente-facing parchadas para usar el helper. Pattern:
    ```ts
    if (errCreate || !newUser?.user) {
      console.error('crear-gerente: createUser falló', { err: errCreate?.message });
      const h = humanizeUpstream(errCreate?.message, 'No pudimos crear el usuario. Verificá el email y reintentá.');
      return json(h.status, { ok: false, error: h.message });
    }
    ```
    Se mantiene el `console.error` con el msg técnico (va a logs de
    Supabase para debugging), pero al cliente le llega solo el copy humano.
  - Las 7 funciones deployadas vía Supabase Management API (incluyen
    `_shared/humanize.ts` y deps existentes como `arca.ts`, `emisor.ts`).
- **Auditoría transversal** (R12): grep `(e as Error).message`, `err.message`,
  `error.message` en `supabase/functions/*/index.ts`. 19 hits totales. La
  clasificación cliente-facing vs background fue decidida según el flujo:
  ¿el JSON con el error llega a un `toast.error()` del frontend? Si sí,
  humanizar. Si va a un cron log o queue retry, dejar crudo.
- **Prevención:** patrón canónico ya consolidado en R17/R18 de CLAUDE.md
  + helper compartido. Smell check para futuras edge fns: si tu fn devuelve
  `error: err.message` sin pasarlo por `humanizeUpstream()`, y NO es un
  cron/webhook background, es un bug latente. Reglas R18 y R19 de CLAUDE.md
  ya capitalizan el patrón "humanizar antes de devolver".
- **Fecha / módulo:** 2026-06-02 · Edge functions · `_shared/humanize.ts` +
  7 funciones deployadas.

## E-GG-43 · KPI "Resueltos" muestra 0 en tab Activos hasta que se cambia a Historial
- **Síntoma:** José Luis (2026-06-02) abre el portal cliente → tab
  Activos → ve "Resueltos: 0" pero claramente el cliente tiene un
  trámite cerrado (TRM-2026-00014 "Curso de Formación RPAC", estado
  "RESUELTO" en BD). Al click "Todo el historial", el contador se
  refresca y muestra "1". Inconsistencia entre los KPIs y la realidad
  hasta que cambia el tab.
- **Causa raíz:** `PortalGestionesPage.tsx` línea 38 hacía:
  ```ts
  const res = await fetchClienteTramites(filter === 'abiertos');
  ```
  Cuando el tab era 'abiertos', el RPC backend filtraba y devolvía
  SOLO estados abiertos. El array `items` quedaba parcial. Los stats
  (`useMemo`) calculaban `resueltos = items.filter(estado === 'resuelto')`
  sobre ese array filtrado → siempre 0 en tab Activos. Al cambiar a
  'todos', fetch traía todo, items se completaba, stats reflejaba el
  conteo real → ilusión de "se refresca al ir al historial".
- **Bug secundario** (DGG-38 EXT): el filtro contaba SOLO `estado='resuelto'`.
  Pero el flujo de cierre con motivo (DGG-38 EXT) deja `estado='cerrado'`.
  Desde la óptica del cliente ambos son trámites terminados.
- **Fix:**
  - Un único fetch sin filtro backend (`fetchClienteTramites(false)`).
  - `useEffect` sin dependencia en `filter` → no refetch al cambiar tab.
  - `visibleItems` nuevo `useMemo` aplica el filtro UI en memoria.
  - `stats` sigue calculando sobre `items` completo → KPIs correctos
    desde el primer load.
  - `stats.resueltos` cuenta tanto `'resuelto'` como `'cerrado'`.
- **Auditoría transversal** (R12): grep de componentes con
  `useState<X[]> + fetch(filtro) + useMemo stats sobre X`. Resultado:
  0 hits adicionales en el codebase. PortalGestionesPage era el único
  caso del anti-patrón.
- **Capitalizada como R19** en CLAUDE.md: "KPIs/contadores se calculan
  sobre el universo completo; los filtros viven en memoria". Smell
  check: si tu `useEffect` re-fetchea cuando cambia un filtro UI,
  probablemente estás cometiendo este error.
- **Fecha / módulo:** 2026-06-02 · Portal cliente · `PortalGestionesPage.tsx`.

## E-GG-42 · `column "fuente" of relation "curso_matriculas" does not exist` al asignar alumno a curso
- **Síntoma:** José Luis (2026-06-02) abre el drawer "Asignar al curso"
  desde el detalle del Curso de Formación RPAC, elige Estudio Save y
  click "Asignar al curso" → toast: *"column \"fuente\" of relation
  \"curso_matriculas\" does not exist"*. Bloqueo total del flujo de
  asignación manual de alumnos.
- **Causa raíz:** la migración 0172 (`audit_d_fixes`, 2026-05-30)
  modificó la RPC `public.curso_asignar_alumno()` agregando el campo
  `fuente = 'gerencia_manual'` al INSERT:
  ```sql
  INSERT INTO public.curso_matriculas (curso_id, administracion_id, profile_id, fuente)
  VALUES (p_curso_id, p_administracion_id, v_profile_id, 'gerencia_manual')
  ```
  Pero **nunca agregó la columna `fuente`** a la tabla. La mig fue
  half-shipped: tocó la RPC pero olvidó el `ALTER TABLE`. Bug latente
  desde esa mig hasta que JL fue el primero en disparar el flujo en
  producción.
- **Por qué no se detectó antes:** la mig 0172 era parte de DEEP-AUDIT-D
  (auditoría técnica BD), que era una pasada amplia de fixes. El
  `apply_migration` no falla aunque la RPC tenga refs a columnas
  inexistentes (Postgres compila plpgsql en runtime con search_path),
  y los smokes de ese chunk no incluyeron una llamada real a
  `curso_asignar_alumno`. Tampoco había browser walkthrough específico
  del flujo "asignar alumno desde gerencia" en QA.
- **Fix (mig 0183):**
  ```sql
  ALTER TABLE public.curso_matriculas ADD COLUMN IF NOT EXISTS fuente text;
  -- Backfill semántico
  UPDATE public.curso_matriculas
     SET fuente = CASE WHEN submission_origen IS NOT NULL
                       THEN 'formulario_publico' ELSE 'gerencia_manual' END
   WHERE fuente IS NULL;
  ALTER TABLE public.curso_matriculas
    ALTER COLUMN fuente SET DEFAULT 'gerencia_manual';
  ```
  Sin check constraint a propósito — admite valores futuros (`webinar_auto`,
  `import_legacy`, etc) sin requerir cambios de schema.
- **Smoke e2e** (BEGIN/ROLLBACK con simulación de role gerente JL):
  curso + administracion + profile sintéticos → `curso_asignar_alumno()`
  → matrícula creada con `fuente='gerencia_manual'` ✓.
- **Auditoría transversal** (R12 / regla 9):
  - Otras RPCs que insertan en `curso_matriculas`: `curso_matricular`
    (no usa `fuente`, su INSERT está sano).
  - Otras tablas con misma deuda potencial — `grep` por columnas
    referenciadas en RPCs pero no presentes en pg_attribute:
    ```sql
    -- patrón sugerido para futuras auditorías
    SELECT p.proname, regexp_matches(pg_get_functiondef(p.oid),
      'INSERT\s+INTO\s+public\.(\w+)\s*\([^)]+\)', 'g') AS matched
    FROM pg_proc p ...
    ```
    Sin tiempo para correr exhaustivo en este chunk; sumada a backlog
    auditoría tipo "schema drift entre RPC y tabla".
- **Prevención:** patrón canónico — toda mig que modifique INSERT/UPDATE
  de una RPC debe ir acompañada de **smoke e2e** que ejecute la RPC
  realmente (con `BEGIN; PERFORM rpc(...); ROLLBACK;`). Si la mig
  toca columnas que no existen, el smoke lo detecta antes del push.
  Lección complementaria al método doble del usuario.
- **Cambio de método en curso:** este es el segundo bug que el browser
  testing visual habría detectado en segundos (E-GG-41 + E-GG-42 en el
  mismo día). Necesito creds de un usuario gerente de prueba o que el
  usuario haga walkthrough post-deploy para que el ciclo "revisar +
  ejercitar" sea completo.
- **Fecha / módulo:** 2026-06-02 · Campus · `curso_matriculas` · mig 0183.

## E-GG-41 · Tab "Documentación" muestra 0 adjuntos cuando el cliente subió archivos vía PedidoDoc
- **Síntoma:** José Luis (2026-06-02) reporta que en el detalle de un
  trámite con una línea "Cliente envió 1 archivo(s) de documentación para
  revisión", la tab **Documentación** muestra "Sin adjuntos · 0 ADJUNTOS"
  cuando claramente hay al menos 1 archivo.
- **Causa raíz:** el flujo "Pedido de Documentación" (N2/N3) guarda los
  archivos del cliente en su propio bucket privado `pedidos-doc-cliente`
  y referencia el path en la columna
  `public.tramite_pedidos_doc_items.archivo_path`. La línea
  "Cliente envió N archivos" (categoría `pendiente_revision`) se inserta
  con `archivos_urls=[]` VACÍO — la URL pública nunca se materializó en
  la línea porque el bucket es privado (signed URL expira).
  El componente `TrackingDetailPage` calculaba `adjuntosTodos` SOLO
  mirando `data.lineas[].archivos_urls`:
  ```ts
  for (const l of data.lineas) {
    for (const u of l.archivos_urls ?? []) out.push({url: u, ...});
  }
  ```
  → Resultado: archivos invisibles en la tab Documentación. El badge
  "Adjuntos (0)" en KPIs y en la tab del header igual.
- **Verificación en BD** (smoke directo sobre el trámite reportado):
  - `tramite_adjuntos`: 0 filas.
  - `tracking_lineas.archivos_urls`: TODAS las 3 líneas con `[]` vacío.
  - `tramite_pedidos_doc_items` con `archivo_path IS NOT NULL`: 1 fila
    ("Transferencia Renovación de Mariana V. Calanna.pdf").
  La inconsistencia 100% confirmada antes de tocar código.
- **Fix:**
  - **Service nuevo** `listAdjuntosPedidosDocDeTramite(tramiteId)` en
    `src/services/api/tramitePedidosDoc.ts`. Lista todos los items de
    pedidos del trámite que tienen `archivo_path NOT NULL`, genera
    signed URL (60min) para cada uno y devuelve `PedidoDocAdjunto[]`
    con `archivoNombre`, `descripcion`, `estado` (`aprobado` /
    `subido` / etc), `subidoAt`.
  - **TrackingDetailPage** carga `adjuntosPedidoDoc` en `useEffect`
    paralelamente al detalle. El `useMemo adjuntosTodos` ahora mergea
    **(a)** archivos de `lineas[].archivos_urls` + **(b)** items con
    archivo del flujo PedidoDoc, en una única lista ordenada por fecha
    desc. Tipo `AdjuntoUnif` con `origen: 'linea' | 'pedido_doc'`.
  - **UI de la tab**: cada card muestra el nombre real del archivo
    (no más `url.split('/').pop()` que daba paths feos), `download`
    attribute para descarga limpia, y un **badge "Cliente"** en los
    items de origen `pedido_doc` para que gerencia sepa el origen.
- **Auditoría transversal** (R12 / regla 9): la lección es que el
  inventario unificado de archivos del trámite debe contemplar las 3
  fuentes: (1) `tramite_adjuntos` (no usado hoy), (2) `tracking_lineas.
  archivos_urls`, (3) `tramite_pedidos_doc_items.archivo_path`. Si en
  el futuro aparece un 4to flujo (ej. acceso externo de gestoría que
  ya guarda en otro bucket), el mismo patrón aplica.
- **Por qué no se detectó antes:** los chunks anteriores (N2, M1-M4)
  capitalizaron la UX del PedidoDoc pero solo en el panel
  `PedidosDocPanel` del Resumen. Nunca se cruzó con la tab Documentación
  que vivía con su propia query parcial. Mea culpa metodológica: estuve
  haciendo auditoría estática + BEGIN/ROLLBACK pero no abrí browser
  para mirar la tab. José Luis llamó la atención sobre esto el mismo
  día y aceleró el método doble.
- **Mejora de método:** desde acá, todo fix de UX se valida también
  visualmente en `https://gestionglobal.ar` (Chrome MCP) o con captura
  del usuario antes de declarar "completo". El testing en BD detecta
  inconsistencias de datos; el testing visual detecta gaps de
  agregación como éste.
- **Fecha / módulo:** 2026-06-02 · Trámites · `tramitePedidosDoc.ts`
  + `TrackingDetailPage.tsx`.

## E-GG-40 · "Invalid key" al subir adjunto con tildes/ñ desde el Wizard de Activación
- **Síntoma:** José Luis (2026-06-02) intenta subir "Transferencia
  Inscripción de Jorge Adrián Alejandro Prieto.pdf" desde el Wizard de
  Activación (acceso externo a la gestoría) → toast:
  *"No pudimos subir Transferencia Inscripción de Jorge Adrian Alejandro
  Prieto.pdf · Invalid key: 47c76049-fcad-4125-9e6e-b52d70c17dbb/
  1780432483789-Transferencia_Inscripción_de_..."*. El nombre tiene una
  "ó" (Inscripción) y una "á" (Adrián) que Supabase Storage rechaza
  como caracteres no válidos en la key.
- **Causa raíz:** `src/services/api/solicitudes.ts:uploadAdjuntoGestoria`
  construía el path como:
  ```ts
  const path = `${solicitudId}/${Date.now()}-${file.name.replace(/\s+/g, '_')}`;
  ```
  El sanitizer SOLO reemplazaba espacios con `_`. Los acentos y la `ñ`
  pasaban tal cual al path. Supabase Storage es estricto con la key:
  caracteres fuera de `[a-zA-Z0-9._-]` pueden ser rechazados según el
  runtime con error `Invalid key`. El resto de los services del repo
  (`tramites`, `trackings`, `partners`, `formularios-admin`,
  `accesoExterno`, `campus`, `encuestas`) ya usaban regex equivalentes
  como `[^\w.\-]` que sí remueven los acentos — pero `solicitudes.ts`
  quedó atrás como deuda inconsistente.
- **Fix:** creado `src/lib/storageKeys.ts` con dos helpers centralizados:
  - `safeStorageKey(filename)` → normaliza NFKD + quita diacríticos
    (combining marks U+0300..U+036F) + reemplaza no-ASCII-safe con `_`
    + colapsa runs de `_` + recorta a 200 chars + fallback `archivo` si
    queda vacío.
  - `buildStorageKey(scope, filename)` → conveniente para el patrón
    típico `<scope>/<timestamp>-<safe>`.
  `uploadAdjuntoGestoria` ahora usa `buildStorageKey()`. Ejemplo:
  `'Transferencia Inscripción Niño.pdf'` → `'Transferencia_Inscripcion_Nino.pdf'`.
- **Auditoría transversal** (`grep file.name.replace`): 11 lugares con
  sanitizers. Solo `solicitudes.ts:276` estaba roto. Los otros 10
  usaban patrones equivalentes. Como acción de fondo se centraliza
  en `storageKeys.ts` para no volver a tener inconsistencias —
  los services existentes pueden migrar gradualmente al helper.
- **Prevención:** patrón canónico al subir archivos a Supabase Storage:
  **siempre pasar `file.name` por `safeStorageKey()` antes de construir
  el path**, nunca usar el nombre crudo ni un regex parcial (`/\s+/g`,
  etc.). El helper hace el `normalize('NFKD')` que descompone los
  caracteres acentuados y elimina los marks — eso es lo que `\w` no
  hacía solo.
- **Fecha / módulo:** 2026-06-02 · Solicitudes / Storage · `src/lib/storageKeys.ts`.

## E-GG-39 · Cliente no puede cambiar contraseña — mensaje técnico en inglés crudo ("Password is known to be weak and easy to guess")
- **Síntoma:** un cliente reporta desde su portal (2026-06-02) que no
  puede actualizar su contraseña. Toast: *"No pudimos actualizar la
  contraseña: Password is known to be weak and easy to guess, please
  choose a different one."* El mensaje técnico en inglés viola el
  estándar premium (todo copy al cliente debe ser en español y accionable),
  rompe la confianza, y NO le explica al cliente qué hacer para resolverlo.
- **Causa raíz:** en AUDIT acción 2 #270 activamos "Leaked password
  protection" en Supabase Auth (chequea HaveIBeenPwned). Cuando el
  cliente eligió una contraseña que aparece en filtraciones públicas,
  Supabase rechaza con ese mensaje. La edge fn `cambiar-mi-password`
  (línea 99-103 v1) hacía:
  ```ts
  if (updErr) {
    return json(500, {
      ok: false,
      error: `No pudimos actualizar la contraseña: ${updErr.message}`,
    });
  }
  ```
  → propagaba el `updErr.message` literal sin traducir. El frontend
  pasa el error por `humanizeError`, pero `humanizeError` solo conoce
  los códigos / regex registrados — y este patrón nuevo no estaba.
- **Fix (edge fn v2 + lib/errors.ts):**
  1. Edge fn `cambiar-mi-password` ahora humaniza ANTES de devolver
     (defensa en origen): detecta los patrones conocidos y devuelve
     mensajes en español con la acción que el usuario tiene que tomar.
     Status code apropiado (422 unprocessable, 429 rate limit).
     Patrones mapeados:
     - `known to be weak` / `compromised` →
       "La contraseña que elegiste aparece en filtraciones públicas
        conocidas. Por seguridad, elegí una más original (combiná
        mayúsculas, minúsculas, números y un símbolo)."
     - `should be at least` / `is too short` →
       "La contraseña es muy corta. Probá con una de al menos 8 caracteres."
     - `should be different` / `same as the old` →
       "La contraseña nueva tiene que ser distinta a la anterior."
     - `should contain` / `character types` →
       "La contraseña no cumple los requisitos mínimos…"
     - `rate limit` / `too many` →
       "Hiciste muchos intentos seguidos. Esperá unos minutos…"
     - fallback genérico humano.
  2. `lib/errors.ts` (HUMAN_BY_MESSAGE): agregué los mismos patrones
     como **defensa en profundidad** por si el mensaje crudo escapa
     desde otro flujo (signup, reset por email nativo de Supabase, etc.)
     y llega al frontend sin pasar por la edge fn.
- **Auditoría transversal** (R12 / regla 9): grep de
  `auth.updateUser | admin.updateUserById | resetPasswordForEmail`
  en `src/` y `supabase/functions/`. Resultado: el **único** punto donde
  cambiamos contraseña en código propio es la edge fn `cambiar-mi-password`
  (línea 96). El reset-por-email usa el flujo nativo de Supabase que
  controla el copy desde el dashboard. Los `setPassword` que aparecen
  en `LoginPage`/`EncuentrosTab` son state locales de inputs (no auth).
  → un único punto de fix cubre el universo. Frontend `PerfilPage:423`
  ya invoca con `humanizeError`, no requiere cambios.
- **Prevención:** patrón canónico — **toda edge fn que envuelve un
  servicio externo (Supabase Auth, ARCA, Resend, Zoom) debe traducir
  errores técnicos a copy humano en español ANTES de devolver al
  cliente**. El "fallback al `humanizeError` del frontend" funciona
  para casos genéricos (RLS, FK violation) pero NO para mensajes
  proprietarios del servicio. Smoke check al cierre de cualquier
  chunk que toque edge fns wrappers: ¿devuelve el error tal cual o
  lo traduce? Si lo devuelve tal cual → bug latente.
- **Fecha / módulo:** 2026-06-02 · Portal cliente · Auth · edge fn
  `cambiar-mi-password` v2.

## E-GG-38 · Mover trámite en kanban niega permisos al gerente (RLS bloquea trigger INVOKER que escribe en `tramite_eventos`)
- **Síntoma:** José Luis (gerente, máxima autoridad) intenta mover un trámite
  en `/gerencia/tramites/kanban` (TRM-2026-00014, Abiertos → En progreso)
  y aparece toast: **"No pudimos mover el trámite: No tenés permisos para
  realizar esta acción"**. El error 42501 sale en el UPDATE de `tramites`,
  pero el rol del usuario sí es `gerente` y la policy `tramites_staff_all`
  (ALL) sobre `tramites` está pasada (`private.is_staff()` = true).
- **Causa raíz:** el bug NO está en la policy de `tramites` — está dentro
  del trigger BEFORE UPDATE `tramite_on_update()` que, al cambiar
  `estado/prioridad/asignado_a`, inserta una fila en `public.tramite_eventos`
  para dejar bitácora. Esa tabla tiene RLS habilitada y SOLO tiene 2
  policies, ambas de **SELECT** (`eventos_staff_select` y `eventos_admin_select`).
  No hay policy de INSERT. El trigger NO era `SECURITY DEFINER`, así que
  el INSERT corría con los permisos del invoker (gerente), y RLS lo
  rechazaba con 42501. El error de PostgREST refleja el último statement
  fallido — el UPDATE — pero la causa está adentro del CONTEXT del trigger.
  Reproducción exacta en BD (`BEGIN; SET LOCAL role authenticated; UPDATE …; ROLLBACK;`):
  ```
  ERROR:  42501: new row violates row-level security policy for table "tramite_eventos"
  CONTEXT: PL/pgSQL function tramite_on_update() line 8 at SQL statement
  ```
  Confirmado: aplica a **TODO usuario authenticated** (no solo JL). 4
  triggers afectados, todos NO-DEFINER, todos escribiendo en
  `tramite_eventos`:
    - `tramite_on_insert` (al crear trámite manual)
    - `tramite_on_update` (estado/prioridad/asignado_a)
    - `tramite_on_adjunto_insert` (al subir adjunto)
    - `tramite_on_comentario_insert` (al comentar)
  El bug estuvo **latente** desde la creación de `tramite_eventos`. No se
  detectó antes porque (a) en QA siempre se reasignaba o se trabajaba
  desde el detail, no del kanban; (b) cuando el trámite venía con
  `formulario_submission_id`, el primer evento "creado" se insertaba
  desde otro trigger (`crear_tramite_desde_submission_auto` que SÍ es
  SECURITY DEFINER) y enmascaraba el problema en el INSERT inicial.
- **Fix (mig 0179):** convertir las 4 funciones a `SECURITY DEFINER` con
  `SET search_path = 'public', 'pg_temp'`. Es lo correcto:
    - Los logs de eventos son automáticos del sistema, no acción del
      usuario — naturalmente quieren ejecutar con privilegios elevados.
    - `auth.uid()` sigue retornando el usuario original (queremos el
      actor real para `actor_id` / `actor_nombre`).
    - No requiere abrir policy INSERT en `tramite_eventos` (mantiene
      cero superficie de escritura directa cliente).
- **Smoke e2e** (BEGIN; SET LOCAL role authenticated; ... ROLLBACK; con
  uid de JL): UPDATE estado ✓ + UPDATE prioridad+asignado_a ✓ + INSERT
  comentario ✓. En los 3 casos el evento aparece en `tramite_eventos`
  con `actor_id = JL` y `actor_nombre = 'José Luis Saveriano'`.
- **Auditoría transversal** (para no dejar bombas como ésta): query que
  cruza TODAS las tablas RLS con policies SOLO-SELECT contra TODAS las
  funciones públicas que las escriben. Resultado: las **14 tablas
  restantes** con patrón SOLO-SELECT (audit_log, push_notifications_queue,
  arca_emision_queue, health_flow_*, etc.) ya tienen TODAS sus funciones
  escritoras como `SECURITY DEFINER`. Solo `tramite_eventos` estaba
  expuesta. Tablas escritas por edge fns con service_role (email_throttle,
  frases_*, salud_alertas_log) no aparecen en la query porque no tienen
  función public — están cubiertas por service_role bypass.
- **Prevención:** patrón canónico. **Todo trigger que escriba en una
  tabla con RLS habilitada DEBE ser `SECURITY DEFINER` con `SET
  search_path = 'public', 'pg_temp'`**, salvo que la tabla destino tenga
  policy de INSERT explícita para los roles esperados del invoker. Este
  patrón ya estaba implícito en el resto del schema (todas las _audit /
  _notif son DEFINER), pero `tramite_*` lo violaba. Agregar el query
  transversal como smoke check al cierre de chunks que toquen triggers:
  ```sql
  -- "Triggers no-DEFINER que escriben en tablas RLS sin policy de write"
  WITH rls_tables AS (
    SELECT c.oid, c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity
      AND NOT EXISTS (
        SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid
          AND p.polcmd IN ('a','w','d','*')
      )
  )
  SELECT t.relname, p.proname
  FROM rls_tables t
  JOIN pg_proc p ON pg_get_functiondef(p.oid) ~* ('insert\s+into\s+(public\.)?'||t.relname)
  WHERE NOT p.prosecdef;
  -- Debe devolver 0 filas.
  ```
- **Fecha / módulo:** 2026-06-02 · Trámites · mig 0179.

## E-GG-37 · Overloads ambiguos de RPC rompen el frontend ("Could not choose the best candidate function")
- **Síntoma:** José Luis (2026-06-02) intenta confirmar el paso 3 de la
  cobranza de la matrícula del curso (X 00001-00000017, $125.000) y el
  toast tira:
  ```
  No pudimos registrar la cobranza
  Could not choose the best candidate function between:
    public.registrar_cobranza_comprobante(p_comprobante_id ⇒ uuid, ...,
      p_categoria_id ⇒ uuid),
    public.registrar_cobranza_comprobante(p_comprobante_id ⇒ uuid, ...,
      p_categoria_id ⇒ uuid, p_partner_id_atribucion ⇒ uuid)
  ```
  La cobranza queda **bloqueada para toda gerencia**. Es un bug de
  producción crítico que aparece tan pronto como se intenta cobrar el
  primer comprobante post-mig.
- **Causa raíz:** cuando una migración EXTIENDE una RPC agregando un
  parámetro nuevo con `DEFAULT NULL`, Postgres NO reemplaza la firma vieja
  — crea **OTRO** overload con la firma extendida. Quedan dos firmas
  coexistentes:
    1. `registrar_cobranza_comprobante(... p_categoria_id uuid)` (vieja).
    2. `registrar_cobranza_comprobante(... p_categoria_id uuid,
        p_partner_id_atribucion uuid DEFAULT NULL)` (extendida).
  PostgREST (el cliente HTTP que usa Supabase) no puede decidir cuál
  invocar cuando recibe exactamente los 7 args originales (matcha ambas),
  y devuelve este error genérico. El frontend nunca vio el bug en QA
  porque pruebas pasadas usaban la firma extendida con partner_id_atribucion,
  pero la cobranza estándar (sin partner) pasa los 7 args base y hace
  estallar la resolución.
- **Por qué la auditoría DEEP no lo cazó completo:** DEEP-AUDIT-D (mismo
  día, antes de este reporte) detectó UN caso exacto del patrón:
  `fz_crear_movimiento_manual` con 2 overloads (10 vs 11 args). Lo trató
  como "ambiguity hazard" en el reporte y lo dropeó en mig 0172. Pero
  **no hizo el query transversal** para detectar TODOS los casos del
  mismo patrón en el schema. Si lo hubiera hecho, habría encontrado los
  otros 3 antes de que José Luis tropezara. Lección capturada en R16
  (abajo).
- **Auditoría transversal post-incidente** con
  `SELECT p.proname, count(*) FROM pg_proc p JOIN pg_namespace n ON
   n.oid=p.pronamespace WHERE n.nspname='public' GROUP BY p.proname
   HAVING count(*) > 1`:
  | RPC | overload viejo | overload extendido (DEFAULT) | riesgo |
  |---|---|---|---|
  | `registrar_cobranza_comprobante` | 7 args | +`p_partner_id_atribucion uuid` | **rompió la cobranza de José Luis** |
  | `partner_marcar_facturado` | 3 args | +`p_pdf_url text` | rompía el adjuntar PDF si se llamaba sin él |
  | `solicitud_derivar` | 5 args | +`p_dias_validez integer` | rompía las derivaciones con TTL |
- **Fix (mig 0173):** DROP de los 3 overloads viejos. El extendido es
  retro-compatible porque todos los nuevos params tienen `DEFAULT`. El
  frontend no necesita cambios — el service ya construía args correctos.
- **Verificación e2e** (vía DO block en BD con args originales):
  ```sql
  PERFORM public.registrar_cobranza_comprobante(<7 args sin partner>);
  -- Antes: ERROR "Could not choose the best candidate function".
  -- Después: ERROR "Solo gerencia/operacion puede registrar cobranzas"
  --   (porque service_role no es staff — esperado; no es de ambigüedad).
  ```
  Confirma que el resolver eligió la única firma disponible y entró al
  cuerpo de la función. ✓
- **Prevención:**
  - **R16 (nueva, propuesta para CLAUDE.md)**: "Cuando una migración
    EXTIENDE una RPC pública agregando un nuevo parámetro (incluso con
    `DEFAULT`), hacer **`DROP FUNCTION ... ; CREATE FUNCTION ...`** en
    vez de `CREATE OR REPLACE FUNCTION` solo. `CREATE OR REPLACE` no
    sobrescribe la firma vieja cuando cambia la cantidad de parámetros
    — crea un overload paralelo que rompe el resolver de PostgREST. La
    única forma segura es DROP previo (con `IF EXISTS` para idempotencia)."
  - **Smoke check de cierre de chunk SQL**: después de cada mig que crea
    o modifica una RPC pública, correr la query de overloads ambiguos
    arriba — `HAVING count(*) > 1` debe dar 0. Si da > 0, DROP el viejo
    antes de cerrar el chunk.
- **Fecha / módulo:** 2026-06-02 · facturación/cobranza · migración 0173.

## E-GG-36 · Trigger `_notif_cobranza_recibida_trg` fallaba cuando comprobante_id IS NULL
- **Síntoma:** SMOKE 2 e2e (insertar movimiento ingreso/facturacion sin
  comprobante_id) falló con:
  ```
  ERROR: 55000: record "v_comp" is not assigned yet
  CONTEXT: PL/pgSQL function _notif_cobranza_recibida_trg() line 22
  ```
  Sin el smoke test, el bug habría llegado a producción y roto la PRIMERA
  cobranza registrada sin comprobante vinculado.
- **Causa raíz:** mig 0170 (DGG-33) introdujo el trigger declarando
  `v_comp record` y populando vía `SELECT INTO v_comp ... WHERE c.id =
  NEW.comprobante_id`. Si NEW.comprobante_id IS NULL, el SELECT no se
  ejecuta y v_comp queda sin asignar. Después referenciar `v_comp.numero`
  hace que plpgsql tire 55000 porque el tipo de tupla no está determinado
  para un `record` no asignado.
- **Fix (`apply_migration audit_d_fix_cobranza_trigger`):** reemplazar la
  variable `v_comp record` por tres escalares (`v_comp_tipo text`,
  `v_comp_numero bigint`, `v_comp_punto int`) que arrancan en NULL por
  default y se populan condicionalmente. Postgres trata NULL como valor
  válido, no tira 55000.
- **Verificación:** SMOKE 2 retry inmediato post-hotfix: insert sin
  comprobante_id → trigger dispara `notify_all_gerentes('cobranza_recibida',
  ...)` → 2 in-app + 2 emails + 1 push (los 2 gerentes, push sólo en quien
  tiene subs). ✓
- **Prevención:**
  - Para variables que se populan dentro de un `IF`, **siempre** usar
    escalares con default NULL en vez de `record` sin asignar. El `record`
    funciona sólo si SIEMPRE se asigna ANTES del primer uso.
  - **Regla operativa nueva**: todo trigger introducido en un chunk debe
    pasar smoke test e2e CON Y SIN parámetros opcionales (NULL en cada
    FK opcional) antes de cerrar el chunk. Habría detectado este bug en
    el chunk DGG-33 antes de pushear, no en el DEEP siguiente.
- **Fecha / módulo:** 2026-06-02 · trigger cobranza · mig 0170 (fix
  in-place vía apply_migration).

## E-GG-35 · Columna "Asignado" sin UI accesible + anti-patrón fan-out por `asignado_a`
- **Síntoma:** en `/gerencia/tramites` la columna "Asignado" mostraba
  "Sin asignar" casi siempre. El usuario preguntó "¿dónde se asigna?" y al
  investigar descubrimos dos cosas:
  1. El selector `<Select>` para setear `asignado_a` vivía en
     `src/modules/tramites/pages/TramiteDetailPage.tsx:333-345` (legacy).
     Esa ruta se redirige a `/gerencia/trackings/:id` desde E-GG-01, y el
     `TrackingDetailPage` nuevo **no tiene el selector** → la columna
     se renderea pero no hay UI alcanzable para mutarla.
  2. En paralelo, varios triggers (mig 0090, 0098, **0105 vigente**) tenían
     el anti-patrón:
     ```
     IF v_asignado_a IS NOT NULL THEN
       notif_emitir(v_asignado_a, ...);   -- sólo a la persona asignada
     ELSE
       notif_emitir_staff(...);            -- fan-out al staff
     END IF;
     ```
     Resultado: si el trámite tenía `asignado_a` poblado, **los otros
     gerentes nunca se enteraban** de movimientos del cliente. Si el
     asignado estaba de licencia → caso huérfano silencioso.
- **Causa raíz:**
  - (i) Regresión de E-GG-01: la unificación legacy `/gerencia/tramites/:id` →
    `/gerencia/trackings/:id` migró todo (cierre de ciclo, alarmas,
    recurrencia) pero **no migró el control de asignación**. Quedó
    huérfano hace ~7 meses.
  - (ii) El anti-patrón notif fue introducido en migs 0090/0098 antes
    de tomar la decisión de "todos ven todo" (DGG-33). Quedó replicado
    por copy-paste cuando 0105 reescribió la función.
  - (iii) La auditoría doble ("auditar a fondo" §6 CLAUDE.md) detecta gaps
    DENTRO del chunk auditado, no regresiones viejas en módulos no
    tocados. No tenía un check de paridad "columna grilla ↔ control
    edición" transversal.
- **Fix:**
  1. Decisión arquitectónica DGG-33: no hay asignaciones individuales.
  2. Mig `0170_notify_all_gerentes_y_fanout.sql`:
     - Helper `public.notify_all_gerentes(...)` (3 canales unificados).
     - Reescritura de `tracking_linea_on_insert` quitando el
       `IF v_asignado_a` y usando el helper (suma email).
     - Migración de `_notif_tracking_cerrado_trg` y
       `dispatch_alarmas_tracking_hoy` al helper.
     - Trigger nuevo sobre `movimientos` (cobranza recibida).
  3. Frontend: removidos columna "Asignado", KPI "Sin asignar",
     parámetros de filtro/insert/update, sidebar del legacy.
  4. Campo `tramites.asignado_a` se mantiene en BD por compatibilidad
     histórica (datos pre-decisión + import de Excel viejo).
- **Verificación e2e** (en producción, mig aplicada):
  | Test | Resultado esperado | Real |
  |---|---|---|
  | `SELECT notify_all_gerentes('_test', ...)` | int = count gerentes activos | 2 ✓ |
  | Inserciones en notificaciones_internas | 2 | 2 ✓ |
  | Inserciones en email_queue | 2 | 2 ✓ |
  | Inserciones en push_notifications_queue | 1 (sólo gerente con subs) | 1 ✓ |
  | `pg_get_functiondef(tracking_linea_on_insert)` contiene `v_asignado_a IS NOT NULL` | false | false ✓ |
  | Trigger `trg_notif_cobranza_recibida` enabled | 'O' (enabled) | 'O' ✓ |
- **Prevención:**
  - Auditoría UI-coverage transversal (ASIG-A) corrida para detectar
    todos los gaps "columna visible sin control editable" en gerencia.
    Resultado: la columna "Asignado" era el caso más visible; otros
    gaps menores quedan en BACKLOG.
  - **Regla candidata para CLAUDE.md** (a discutir con el usuario): "toda
    columna persistida visible en grilla debe tener al menos una de:
    editor en el detail ruteado, control en form drawer, quick-edit
    inline, o tag AUTO documentado (trigger/derivada). Si ninguna aplica,
    es deuda y se documenta como GAP en ERRORES.md."
  - **Regla candidata para CLAUDE.md**: "cuando se redirige una ruta
    legacy a una página nueva, hacer diff de campos editables entre
    las dos páginas; cualquier control presente en la legacy y ausente
    en la nueva = E## obligatorio (habría detectado E-GG-01 → este
    E-GG-35)."
- **Fecha / módulo:** 2026-06-02 · trámites / notif · mig 0170, DGG-33,
  ASIG-A/B/C.

## E-GG-34 · Páginas se abrían "desde abajo" (body como scroll container fantasma)
- **Síntoma:** José Luis (y luego el dueño) reporta: "entrá a la landing,
  bajá hasta el medio, clickeá cualquier card (Plataforma, Capacitaciones,
  DDJJ) — la página de destino se abre desde abajo, con el header fuera
  de vista". El usuario lo dijo dos veces, la segunda con malestar:
  "Arreglalo de una puta vez". Un primer intento de fix (commit f030304,
  removió `height: 100%` de `#root`) NO solucionó el problema y se
  vió igual al re-testearlo.
- **Causa raíz:** la CSS base de `src/index.css` tenía un grupo conjunto:
  ```
  html, body { height: 100%; overflow-x: hidden; max-width: 100vw; }
  ```
  Esa combinación en BODY tiene un efecto que no es obvio: como `overflow-x`
  está explícitamente seteado, el browser deriva `overflow-y: auto` en body
  por CSS Overflow spec. Pero body además está clipeado a `height: 100%`
  del html (= la altura del viewport, ~725px), mientras que su CONTENIDO
  (toda la landing, ~7800px) es mucho más alto. Resultado: body se vuelve
  SU PROPIO scroll-viewport, encima del html. El usuario ve y scrollea body,
  pero `window.scrollY` SIEMPRE devuelve 0 porque el html nunca se mueve.
  Cuando React Router cambia de ruta, nuestro `ScrollToTopOnRouteChange`
  llama `window.scrollTo({ top: 0 })` — que opera sobre el html (el
  scrolling element según el spec) — pero el scroll real vive en body, así
  que no resetea nada. La página nueva monta con body.scrollTop = el del
  body anterior (porque body persiste a través de SPA navigations),
  rindiendo "abierta desde abajo".
- **Por qué el primer intento (remover height de #root) NO alcanzó:**
  removí el height:100% de `#root` pensando que #root era el scroll
  container fantasma. Pero el problema en realidad estaba un nivel más
  arriba: era body, no #root. #root con `min-height: 100%` ya era inocuo,
  body seguía siendo el viewport fantasma.
- **Cómo lo encontré (método):** abrí la URL de Vercel en Chrome MCP y
  corrí en consola:
  ```js
  console.log({
    canScroll_html: html.scrollHeight > html.clientHeight,  // false
    canScroll_body: body.scrollHeight > body.clientHeight,  // true ← !
    windowScrollY: window.scrollY,                          // 0
    scrollingEl: document.scrollingElement.tagName          // 'HTML'
  })
  ```
  El hecho de que html NO pudiera scrollear y body SÍ fue el smoking gun.
  El sesgo a confiar en `document.scrollingElement` (que dice "HTML") sin
  comprobar **qué elemento realmente tiene contenido overflowable** me
  costó un push intermedio que no resolvía el bug.
- **Fix:** body ahora usa `min-height: 100%` en vez de `height: 100%`. Body
  crece con su contenido, no queda clipeado al viewport, no genera su
  propio scroll-viewport. Html sigue con `height: 100%` (+ `overflow-x:
  hidden`) — eso lo deja como el viewport scroll container, y
  `window.scrollY` / `window.scrollTo` operan sobre html, como esperamos.
  - `index.css`: regla separada para html (height fijo) y body
    (min-height), con bloque de comentarios explicando por qué la asimetría
    no es opcional.
  - `#root` ya estaba con `min-height` (f030304); se mantiene.
- **Verificación en producción** (Chrome MCP en `gestionglobal.ar`, post
  commit 966b4af):
  | Acción del usuario | Antes | Después |
  |---|---|---|
  | window.scrollTo(0, 2500) | scrollY=0 | scrollY=2500 ✓ |
  | Click "Plataforma" en card medio | aterriza scrollY=N | scrollY=0 ✓ |
  | Click "Capacitaciones" | aterriza scrollY=N | scrollY=0 ✓ |
  | Click "Declaraciones juradas" | aterriza scrollY=N | scrollY=0 ✓ |
- **Prevención:**
  - **Nunca confiar solo en `document.scrollingElement` para diagnosticar
    bugs de scroll**: medir explícitamente cuál elemento tiene
    `scrollHeight > clientHeight`. El elemento que tiene overflow es el
    scroll container real, independientemente de lo que el spec diga sobre
    cuál es el "scrollingElement".
  - **Setear `overflow-x: hidden` en body sin pensar en height** convierte
    al body en un scroll-viewport latente. Si vas a usar overflow-x:hidden
    en body por iOS PWA u otra razón, body NUNCA debe tener height fijo
    igual al viewport — siempre `min-height` para que crezca con su
    contenido.
  - Comment block en `index.css` con la explicación, para que la próxima
    persona que toque ese archivo entienda por qué la asimetría html/body
    importa.
- **Fecha / módulo:** 2026-06-02 · `src/index.css` (commit 966b4af —
  fix definitivo) + commit previo f030304 (parcial).

## E-GG-01 · Wizard de activación lleva al detalle viejo (`tramites/:id` vs `trackings/:id`)
- **Síntoma:** al activar una solicitud, `WizardActivacion.handleActivar`
  navegaba a `/gerencia/tramites/${trackingId}`. Esa ruta resuelve a
  `TramiteDetailPage` (módulo legacy pre-Ronda 5) en lugar de
  `TrackingDetailPage` (subsistema nuevo). El gerente termina en la
  pantalla vieja, sin acceso al cierre de ciclo, alarmas configurables ni
  recurrencia introducidos en la Ronda 6 (DGG-07).
- **Causa raíz:** dos rutas en `App.tsx` coexistían — `/gerencia/tramites/:id`
  (legacy) y `/gerencia/trackings/:id` (nueva). Los componentes nuevos
  apuntaban a la primera "por costumbre / copy-paste". Faltaba decisión de
  cuál es el camino canónico.
- **Fix:** (a) Unifiqué todos los `navigate(...)` y `<Link to=...>` nuevos
  para que apunten a `/gerencia/trackings/:id` (`WizardActivacion`,
  `SolicitudDetailPage`, `RecurrenciaList`). (b) Reemplacé el componente
  asociado a `/gerencia/tramites/:id` por un `TramiteLegacyRedirect` que
  hace `<Navigate to="/gerencia/trackings/:id" replace />`, así también los
  links del listado/kanban viejo y bookmarks históricos caen en la pantalla
  nueva. `TramiteDetailPage` queda en el repo como archivo pero ya no se
  renderiza desde el router.
- **Prevención:** en futuras refactorizaciones de módulos heredados, si una
  ruta vieja queda "para no romper links", redirigir a la nueva con
  `Navigate replace` en lugar de mantener un componente fantasma que
  alguien podría volver a usar por accidente. Citar la decisión acá y en
  `PROJECT_STATUS.md`.
- **Fecha / módulo:** 2026-05-21 · solicitudes / trackings (pase rápido
  Punto 5 — propuesta 7.A).

## E-GG-02 · Detalle de solicitud roto: `getSolicitud` con nombres de columna inventados
- **Síntoma:** abrir cualquier solicitud (`/gerencia/solicitudes/:id`)
  mostraba toast rojo `column formulario_submissions_1.payload does not exist`
  y pantalla "Solicitud no encontrada". El detalle de solicitudes quedó
  **100% inutilizable** en producción. `npm run build` y `tsc --noEmit`
  pasaban limpios — el error es de runtime SQL (PostgREST), invisible para
  el compilador. **Sólo se detectó con browser test en vivo** (validación
  del método obligatorio del usuario).
- **Causa raíz:** la propuesta 1.C (payload con labels legibles) reescribió
  `getSolicitud` en `src/services/api/solicitudes.ts` asumiendo nombres de
  columna que NO existen: (a) `formulario_submissions.payload` — la columna
  real es `datos`; (b) `formulario_adjuntos.campo` / `.nombre_original` —
  reales son `field_name` / `filename_original`; (c) usaba
  `storage.getPublicUrl()` sobre el bucket `form-adjuntos` que es **privado**
  (`public=false`), lo que devuelve URLs que dan 403. El agente no verificó
  el schema real antes de escribir el query (violación de regla 8 / E43).
- **Fix:** corregí los tres: `payload`→`datos` (select, tipo TS y mapeo),
  `campo`/`nombre_original`→`field_name`/`filename_original`, y
  `getPublicUrl`→`createSignedUrl(path, 3600)` con `Promise.all` (es async).
- **Prevención:** **regla 8 / E43 es obligatoria también para los agentes**:
  antes de escribir un query/RPC sobre una tabla existente, correr
  `SELECT column_name FROM information_schema.columns WHERE table_name='...'`.
  Y — central — **todo cambio de UI/datos debe browser-testearse en vivo**:
  el build verde NO garantiza que la pantalla funcione (método obligatorio
  2026-05-21).
- **Fecha / módulo:** 2026-05-21 · solicitudes (detalle) · descubierto en
  recorrido de verificación post-Punto 5.

## E-GG-03 · `ProgramarVencimientoModal.tsx` desaparecido del filesystem
- **Síntoma:** `tsc --noEmit` fallaba con `Cannot find module
  './components/ProgramarVencimientoModal'` aunque el archivo estaba
  commiteado (b5a824b). Causó builds transitorios rotos intermitentes.
- **Causa raíz:** el archivo fue borrado del working tree (probable sync de
  Finder / iCloud o limpieza de duplicados macOS "* 2.tsx"). git lo marcaba
  como `D`. El repo remoto sí lo tenía.
- **Fix:** `git checkout HEAD -- src/modules/trackings/components/ProgramarVencimientoModal.tsx`.
- **Prevención:** vigilar archivos `D` en `git status` antes de cada build;
  los duplicados "* 2.tsx" de Finder/iCloud son una fuente recurrente de
  ruido (ya removidos `App 2.tsx`, `database 2.ts`, `ToastViewport 2.tsx`).
  Evaluar `.gitignore` para `* 2.*` y desactivar sync de iCloud en la carpeta
  del proyecto.
- **Fecha / módulo:** 2026-05-21 · trackings · infraestructura local.

## E-GG-04 · Detalle de tracking roto: embed self-referencial de PostgREST + schema cache stale
- **Síntoma:** activar una solicitud (wizard) creaba el cliente y el tracking
  OK (toast verde "¡Solicitud activada!"), pero el redirect a
  `/gerencia/trackings/:id` tiraba toast rojo `Could not find a relationship
  between 'tramites' and 'tramites' in the schema cache` y rebotaba al
  listado `/gerencia/tramites`. El detalle de cualquier tracking quedaba
  inaccesible. Invisible para tsc/build (runtime PostgREST). Detectado en
  browser test en vivo.
- **Causa raíz:** `getTracking` embebía el tracking padre con un self-join
  PostgREST: `parent:tramites!tramites_parent_tracking_id_fkey(...)`. El FK
  existe en la BD, pero PostgREST resuelve relaciones vía un **schema cache**
  que quedó stale tras crearse el FK por migración → no "ve" la relación.
  `NOTIFY pgrst, 'reload schema'` no surtió efecto inmediato (pooler Supabase).
- **Fix:** eliminé el embed self-referencial; el parent se trae con una
  **query separada** (`select id,periodo,estado where id=parent_tracking_id`)
  sólo si `parent_tracking_id` no es null. Robusto e independiente del cache.
- **Prevención:** **evitar embeds self-referenciales de PostgREST** (mismo
  tabla → misma tabla); son frágiles ante cambios de schema. Para relaciones
  recursivas (parent/continuación), preferir query separada. Si se usa embed,
  recordar que el cache puede quedar stale tras DDL.
- **Bonus detectado:** `TrackingDetailPage.load()` ante error hace
  `navigate('/gerencia/tramites')` (listado legacy) en vez de mostrar el error
  in-place — enmascara fallos. Queda como mejora UX de baja prioridad.
- **Fecha / módulo:** 2026-05-22 · trackings (detalle) · descubierto en QA
  del Flujo Maestro (wizard de activación).

## E-GG-05 · generar_acceso_externo: "function gen_random_bytes(integer) does not exist"
- **Síntoma:** "Compartir externo" (tracking) y toda generación de acceso
  externo fallaban con toast rojo `function gen_random_bytes(integer) does
  not exist`. El token nunca se generaba.
- **Causa raíz:** pgcrypto está instalada en el schema `extensions` (default
  de Supabase), pero el RPC `generar_acceso_externo` tenía `SET search_path
  TO 'public','pg_temp'` y llamaba `gen_random_bytes(32)` sin calificar →
  no la encontraba.
- **Fix (mig 0043):** `encode(extensions.gen_random_bytes(32),'hex')` +
  `search_path TO 'public','extensions','pg_temp'`. Validado en vivo: el
  acceso se genera y copia OK.
- **Prevención:** cualquier RPC `SECURITY DEFINER` que use funciones de
  extensiones (pgcrypto, etc.) debe schema-calificarlas o incluir
  `extensions` en el search_path. Revisar otros RPCs que usen pgcrypto.
- **Fecha / módulo:** 2026-05-22 · acceso externo · descubierto en QA.

## E-GG-06 · Acceso externo público mostraba "Sin datos disponibles"
- **Síntoma:** `/externo/:token` cargaba el shell (hero, saludo, expiración,
  footer) pero el bloque DETALLE decía "Sin datos disponibles". No se veían
  las tarjetas 5.A (agregar al calendario) ni 5.E (última actualización).
  5.C (registro de apertura) SÍ funcionaba. (5.B contacto responsable no se
  mostraba porque el tracking de prueba tiene responsable_id NULL — eso es
  falta de dato, no bug.)
- **Causa raíz:** el edge function `acceso-externo` seleccionaba de `tramites`
  las columnas `fecha_solicitud` y `fecha_estimada` que **no existen** (las
  reales: `vence_at`, `fecha_inicio`, `fecha_fin`, `periodo`). PostgREST
  devolvía error → `data=null` → `recurso=null` → "Sin datos". El branch
  `solicitud` tenía el mismo problema con `formulario_slug` (real:
  `formulario_id`; el slug vive en `formularios`).
- **Fix (edge v3):** columnas reales en el select de tramites; en el branch
  solicitud, embed `formularios:formulario_id(slug,titulo)`. Validado vía
  curl: el edge devuelve `recurso` con datos completos.
- **Prevención:** mismo aprendizaje que E-GG-02 — verificar
  `information_schema.columns` antes de escribir queries; el browser/curl test
  detecta lo que tsc no ve. Las edge functions Deno NO pasan por tsc del
  proyecto → testear siempre su respuesta real.
- **Bug menor relacionado (anotado, no crítico):** el wizard de activación NO
  guarda el `periodo` ni `fecha_inicio` en el tracking creado (quedan NULL
  pese a cargarse 2026 / fecha en el paso 3). Revisar `solicitud_activar`.
- **Fecha / módulo:** 2026-05-22 · acceso externo (edge function) · QA.

## E-GG-07 · Sesión se cae cada ~1h (sin refresh de token)
- **Síntoma:** durante el QA la sesión se caía repetidamente al navegar (parecía
  asociado a volver de `/externo`, pero era coincidencia temporal). El usuario
  quedaba deslogueado y había que reingresar.
- **Causa raíz:** el cliente Supabase usa `autoRefreshToken: false` y
  `persistSession: false` (a propósito: los locks de supabase-js cuelgan las
  queries bajo StrictMode/HMR). Pero NO había refresh manual → el access token
  vencía (~1h) y `readStoredSession` borraba la sesión por `expires_at` pasado,
  descartando también el refresh_token (que dura ~30 días).
- **Fix:** (a) `readStoredSession` ya NO descarta la sesión por access token
  vencido si hay refresh_token (sólo si falta el refresh_token). (b)
  `AuthContext` ahora tiene un **scheduler de refresh manual**: refresca con
  `supabase.auth.refreshSession({refresh_token})` ~60s antes del vencimiento y
  reprograma; en el bootstrap, si el token ya venció, refresca antes de seguir.
- **Prevención:** cuando se desactiva `autoRefreshToken`, hay que implementar
  refresh manual sí o sí. No descartar el refresh_token al vencer el access.
- **Fecha / módulo:** 2026-05-22 · auth (AuthContext + lib/supabase) · QA.

## E-GG-08 · React #310 en CursoEditorPage (hook tras early return)
- **Síntoma:** abrir el editor de un curso (`/gerencia/campus/:id`) daba
  **pantalla blanca total**. Consola: `Minified React error #310` (rendered
  more hooks than during the previous render).
- **Causa raíz:** Campus Fase 1 agregó `const [activeKey] = useState('datos')`
  DESPUÉS del early return de loading (`if (loading || !data) return <Loader/>`).
  En el primer render (loading=true) ese hook nunca se llamaba; en el segundo
  (cargado) sí → cambia la cantidad de hooks entre renders.
- **Fix:** mover el `useState` de `activeKey` arriba, junto a los demás hooks,
  antes de cualquier early return.
- **Prevención:** **TODOS los hooks van antes de cualquier return condicional**
  (regla de hooks de React). Al agregar estado a un componente que ya tiene un
  guard de loading, ponerlo arriba. El build/tsc NO detecta esto → sólo se ve
  en runtime (browser test obligatorio).
- **Fecha / módulo:** 2026-05-22 · campus (CursoEditorPage) · Fase 1 · QA.

## E-GG-09 · CORS preflight OPTIONS daba 500 con verify_jwt=true (edge fns)
- **Síntoma:** primer click en "Crear sala Zoom" devolvía toast rojo
  "Failed to send a request to the Edge Function". Logs Supabase mostraban
  `OPTIONS | 500 | zoom-meeting-create`. El POST nunca llegaba.
- **Causa raíz:** con `verify_jwt=true` el runtime de Supabase intercepta la
  request antes de la función y rechaza si no hay Authorization. El navegador
  hace **preflight CORS** con OPTIONS SIN Authorization (es estándar) →
  rechazado con 500 → el POST real nunca se manda.
- **Fix:** `verify_jwt=false` a nivel runtime; la función valida adentro
  leyendo `Authorization: Bearer ...` + `getUser()`. Aplicar a TODA edge
  function llamada desde el navegador (que necesite CORS preflight).
- **Prevención:** edge functions llamadas desde el browser → `verify_jwt=false`
  + handler propio (lee Bearer + getUser). Solo dejar `verify_jwt=true` en
  funciones llamadas server-to-server (cron / webhooks).
- **Fecha / módulo:** 2026-05-22 · campus Fase 3 · Zoom edge fns.

## E-GG-10 · profiles.rol no existe (columna real `role`); profiles no tiene `email`
- **Síntoma:** la edge fn retornaba 403 `only_staff` aún con gerente logueado.
- **Causa raíz:** asumí `prof.rol` (en español, como otras tablas E43) pero la
  columna real es `role`. Además `email` no vive en profiles sino en
  `auth.users`. SELECT devolvía undefined → check fallaba.
- **Fix:** SELECT `role` y leer `email` desde `ures.user.email` (el getUser
  resultado).
- **Prevención:** **regla 8 / E43**: antes de SELECT en tabla pre-existente,
  consultar `information_schema.columns` para confirmar nombres reales. La
  convención inglés/español es híbrida.
- **Fecha / módulo:** 2026-05-22 · campus Fase 3 · zoom edge fns.

## E-GG-11 · POST /v2/users/{gerente_email}/meetings → 404 (no es usuario Zoom)
- **Síntoma:** la edge fn devolvía 502 `zoom_create_failed` aún con creds S2S
  válidas. Test directo con curl creaba la reunión sin problema.
- **Causa raíz:** la edge fn usaba el email del **gerente del CRM**
  (`pabloeacu@gmail.com`) como host de Zoom. Pero ese email NO es un usuario
  Zoom en la cuenta — el owner real es `contacto@gestionglobal.ar`. Zoom
  rechaza con 404 user_does_not_exist.
- **Fix:** default `hostEmail = "me"` = owner del S2S app. Solo aceptar email
  custom si viene en `body.host_email` y la cuenta tiene un usuario Zoom con
  ese email.
- **Prevención:** **gerentes del CRM ≠ usuarios Zoom**. Para crear meetings
  hostear siempre en `me` (la cuenta primaria) salvo plan multi-user con
  hosts adicionales y mapeo explícito de emails.
- **Fecha / módulo:** 2026-05-22 · campus Fase 3 · zoom-meeting-create.

## E-GG-12 · @zoom/meetingsdk v6 ya no acepta `sdkKey` en joinOptions
- **Síntoma:** al clickear "Conectar a la sala", el viewport del SDK se montaba
  pero aparecía un toast rojo "Error de conexión".
- **Causa raíz:** `client.join({sdkKey, ...})`. Desde v4.0.0 del SDK web, el
  sdkKey vive sólo dentro del JWT firmado (signature), NO en los joinOptions.
  Si lo pasás, el SDK warna ("removed since v4.0.0") y `join()` puede tirar
  error como falso positivo.
- **Fix:** quitar `sdkKey` del objeto pasado a `client.join()`. Mantenerlo
  dentro del payload del JWT que firma el edge fn.
- **Prevención:** verificar la API del SDK al actualizar mayor versión. Los
  warnings de la consola hablan en serio.
- **Fecha / módulo:** 2026-05-23 · campus Fase 3 · ZoomLiveEmbed.

## E-GG-13 · "Meeting not started" no es error, es sala de espera
- **Síntoma:** mismo toast rojo cuando el host (gerencia) todavía no inició la
  reunión. El viewport igual mostraba "La reunión no ha comenzado".
- **Causa raíz:** con `join_before_host: false` en la creación de la sala
  Zoom (correcto para evitar gente entrando antes), Zoom rechaza el `join()`
  con `errorCode 3008` (MEETING_NOT_STARTED). Mi catch genérico trató eso
  como "error fatal" → toast rojo, aunque la conexión funcionó OK y el
  alumno está en la sala de espera.
- **Fix:** detectar errorCode 3008 o regex `not.?started|waiting.?for.?host`
  en el catch y setear `state='ready'` sin mostrar error.
- **Prevención:** los SDKs de videoconf modelan "esperando al host" como
  estado normal, no error. Siempre interpretar errorCodes antes de mostrar
  UI de fallo.
- **Fecha / módulo:** 2026-05-23 · campus Fase 3 · ZoomLiveEmbed.

## E-GG-14 · Embed Zoom se desmontaba al admitir alumno (refresh fantasma del campus)
- **Síntoma reportado por el usuario:** "cuando se admite al alumno, la página
  del campus se refresca y sale de la sección. Al volver a entrar se produce
  una solicitud de admisión doble. El ingreso nunca configura cámara ni audio."
- **Causa raíz:** `CursoDetalleAlumnoPage.reload()` llamaba `setLoading(true)`
  en CADA refetch (carga inicial, realtime, cambios del objeto `user`). El
  `useEffect` dependía de `[reload]` que dependía de `[slug, user]`. Cualquier
  cambio en el objeto `user` (token refresh, onAuthStateChange) cambiaba la
  referencia → useEffect re-firaba → `setLoading(true)` → el componente caía
  a `<Skeleton>` → el `<ZoomLiveEmbed>` se DESMONTABA → su cleanup invocaba
  `leaveMeeting()` mientras el alumno estaba siendo admitido → al volver
  `loading` a `false`, el embed re-montaba y disparaba `client.join()` OTRA
  VEZ → Zoom interpretaba como **segunda solicitud de admisión**.
- **Fix:** separar `initialLoading` (única que muestra Skeleton) de los
  refreshes silenciosos. `reload({silent:true})` no toca loading. Deps de
  reload pasaron a `userId` (string) en lugar del objeto `user`. `userName`
  memoizado por `[fullName, email]` para referencia estable hacia el embed.
- **Verificación e2e (browser test real con dos sesiones simultáneas):**
  - Host (Pablo) en su propio Chrome con cámara y mic activos.
  - Alumno (Sol y Luna) en Chrome MCP con embed inline.
  - Admit por host → alumno NO se desmontó, NO hubo doble admisión, recibió
    video del host (chroma confirmado).
  - BD: 1 evento `join` con customer_key=matricula_id correcto, asistencia
    fuente=zoom_auto acumulando tiempo_conectado_seg.
- **Prevención:** **NUNCA mostrar Skeleton en refreshes silenciosos**. Toda
  página con componentes "live" (Zoom, iframes externos, WebRTC) debe
  separar el estado de carga inicial del de refreshes para que el árbol no
  se desmonte. Las dependencias de useCallback deben ser strings estables
  (`userId`, no `user`).
- **Fecha / módulo:** 2026-05-23 · campus Fase 3 · CursoDetalleAlumnoPage.

## E-GG-15 · Webex embebido imposible en Free plan (3 caminos, 3 bloqueos)
- **Síntoma:** tras armar scaffolding completo de Webex (mig 0048+0049 + 2
  edge fns + `WebexLiveEmbed` + selector + modal), al intentar configurar las
  credenciales me encontré con que ninguno de los tres caminos a guest tokens
  funciona con el plan Free recién creado:
  1. **Guest Issuer JWT** (camino "clásico" pre-2025): el form para crear
     nuevos Guest Issuer ya no existe en developer.webex.com. La doc de
     `/docs/guest-issuer` lo confirma: *"The Guest Issuer application type
     has been removed. New Guest Issuer applications can no longer be
     created."* Camino MUERTO en cualquier plan.
  2. **Service App Guest Management** (reemplazo oficial): el form de
     creación funciona, pero la doc `/docs/sa-guest-management` aclara:
     *"Only paid Webex subscribers may create guests."* y *"This Service App
     must be approved by an admin in Control Hub."* Requiere plan pagado +
     admin approval — dos bloqueos.
  3. **Instant Connect (G2G WebRTC)** (alternativa moderna sin email): la
     doc `/help.webex.com/.../Webex-Instant-Connect` dice: *"The G2G site is
     accessible upon subscription/license activation."* También paid.
- **Causa raíz:** Cisco monetiza el "embed con guests" como feature
  enterprise. El plan Free permite usar Webex como anfitrión/participante
  con cuenta propia, pero NO emitir tokens para que terceros sin cuenta
  joinen embebidos en una app propia. Esto contradice la promesa pública
  de "@webex/widgets gratis para integrar" — el widget en sí es OSS pero
  necesita un accessToken válido emitido por alguno de los 3 mecanismos
  (todos paid hoy).
- **Decisión:** ver **DGG-19**. Zoom queda como solución productiva (link
  externo + asistencia automática por webhooks); Webex queda 100%
  scaffoldeado (BD + edge fns + componentes + UI) con el radio del selector
  deshabilitado y badge "Plan pagado". El día que el usuario suba al plan
  pagado, la activación es: 3 secrets en Supabase + quitar `disabled` del
  radio → embedded Webex operativo.
- **Lección:** **investigar el modelo de monetización del SDK ANTES de
  escribir scaffolding pesado.** El widget gratis no implica que el flujo
  de auth sea gratis. Si una integración requiere "guest tokens", chequear
  el pricing page específico (no la doc del SDK) antes de la 2da hora.
  Habría ahorrado varios commits si lo hubiese verificado primero.
- **Fecha / módulo:** 2026-05-24 · campus Fase 3 · Webex investigation.

## E-GG-16 · gen_random_bytes() en RPCs SD de Webinars (regresión de E-GG-05)
- **Síntoma:** `inscribir_a_webinar()` fallaba con `ERROR: 42883: function gen_random_bytes(integer) does not exist`.
- **Causa raíz:** mismo patrón que E-GG-05 (mig 0043 lo fixeó para `generar_acceso_externo`): pgcrypto vive en schema `extensions`, y las RPCs `SECURITY DEFINER` con `SET search_path = public, pg_temp` NO lo encuentran. Al escribir mig 0050 olvidé el precedente.
- **Fix:** mig 0052 cambia las dos llamadas a `encode(extensions.gen_random_bytes(32), 'hex')` con el schema explícito.
- **Prevención:** **toda RPC SD que use gen_random_bytes/digest/pgp_sym_encrypt/etc. debe usar `extensions.<func>()` explícito** o `SET search_path = public, extensions, pg_temp`. Documentado a nivel del repo. Agregar a la checklist de QA antes de mergear cualquier migración con RPC nueva.
- **Fecha / módulo:** 2026-05-24 · subsistema Webinars · descubierto en test e2e.

## E-GG-17 · React error #310 en WebinarPublicoPage (regresión de E-GG-08)
- **Síntoma:** página pública `/webinar/:token` quedaba en "Cargando webinar…" para siempre. Console: `Minified React error #310` (hook called conditionally).
- **Causa raíz:** mismo patrón que E-GG-08 (CursoEditorPage). El hook custom `useCountdown()` (interno: useState + useEffect) se llamaba DESPUÉS de los early returns `if (state === 'loading') return ...` y `if (state === 'error') return ...`. Cuando state cambiaba `loading` → `ok`, el orden de hooks cambiaba → React lanzaba error #310 → componente quedaba colgado en el último render exitoso (= loading).
- **Fix:** mover `useCountdown(resp?.webinar?.fecha_hora ?? new Date().toISOString())` ANTES de los early returns. El hook se llama siempre con un valor seguro fallback; el resultado solo se usa cuando el webinar es futuro.
- **Prevención:** **TODOS los hooks se llaman ANTES de cualquier `return`**, incluso los condicionales de "loading" o "error". Esto incluye hooks custom como `useCountdown`. Patrón verificable: si tu componente tiene `useState` (o cualquier hook) DESPUÉS de un `return ...;`, está roto. Regla a internalizar (Rules of Hooks de React).
- **Fecha / módulo:** 2026-05-24 · subsistema Webinars · WebinarPublicoPage.

## E-GG-18 · Webinars · link sin protocolo + fecha en inglés
- **Síntoma:** al inspeccionar `email_queue.variables` post-inscripción, el `link_acceso` salía como `gestionglobal.ar/webinar/xxxx` (sin `https://`) y la `fecha_humana` como `"Tuesday 26 de May"` (mezcla EN/ES).
- **Causa raíz 1:** `config_global.sitio_web` está guardado como `gestionglobal.ar` sin protocolo. La RPC `private.webinar_email_vars` lo usaba como `v_base_url || '/webinar/' || p_token` → URL sin protocolo no clickeable en cliente de email.
- **Causa raíz 2:** `to_char(... 'TMDay DD "de" TMMonth')` usa el locale del servidor. En Supabase ese locale es `en_US`, no `es_AR` → "Tuesday" en lugar de "Martes".
- **Fix:** mig 0053 fuerza `https://` si el sitio_web no incluye protocolo. mig 0054 reemplaza el TMDay/TMMonth por arrays explícitos ES (`['domingo','lunes',...]`, `['enero','febrero',...]`).
- **Prevención:** **nunca depender del locale del servidor para output en español**. Usar arrays explícitos o helpers JS en frontend. Y **siempre validar URLs construidas en SQL** asegurando protocolo + slash sanitization.
- **Fecha / módulo:** 2026-05-24 · subsistema Webinars · webinar_email_vars.

## E-GG-19 · Finanzas · KPIs inflados por movimientos de reversión
- **Síntoma:** Al revertir un egreso de $15.000, el KPI "Ingresos del mes"
  saltó de $180.000 a $195.000. Conceptualmente incorrecto: la reversión
  de un egreso no es un ingreso nuevo, es una corrección.
- **Causa raíz:** La RPC `fz_dashboard_kpis` sumaba TODOS los movs tipo
  ingreso/egreso del mes con `revertido_at IS NULL`, pero NO filtraba por
  `origen <> 'reversion'`. Los contrasientos generados por
  `fz_revertir_movimiento` (que tienen origen='reversion') sumaban a sus
  totales correspondientes.
- **Fix (mig 0056):** agregar `AND origen <> 'reversion'` a los dos SUM.
  El `saldo_total` se mantiene tal cual (viene de cajas_con_saldo que sí
  debe considerar reversiones para el saldo real).
- **Prevención:** **toda función de KPI / agregación temporal en finanzas
  debe filtrar explícitamente movimientos de reversion** (y eventualmente
  de transferencias internas si se reporta por administración). El "saldo"
  y los "totales operativos del mes" son métricas conceptualmente distintas.
- **Fecha / módulo:** 2026-05-24 · Finanzas Bloque 1 · fz_dashboard_kpis.

## E-GG-20 · Finanzas · cajas linkeaban a ruta inexistente
- **Síntoma:** Click en cualquier card de caja del dashboard llevaba a
  `/gerencia` (Inicio) en vez de a un detalle. Fallback de React Router
  silencioso.
- **Causa raíz:** Las cards eran `<Link to={`/gerencia/finanzas/cajas/${id}`}>`
  pero esa ruta NO estaba definida en `App.tsx`. React Router no encontraba
  match exacto y caía al `<Route index>` de `/gerencia`.
- **Fix:** En lugar de crear una página detalle separada (mayor scope), las
  cards ahora son `<button onClick={() => setFiltroCaja(id)}>` que filtran
  los movimientos de la tabla inferior. UX más útil: ver los movimientos
  de la caja sin cambiar de página. Indicador visual "Filtrada" + ring
  cyan cuando una caja está seleccionada. Click sobre la caja activa la
  desfiltra (toggle).
- **Prevención:** **toda `<Link to>` que se introduzca debe acompañarse
  por la ruta en `App.tsx` en el mismo commit**. Si la página detalle no
  está lista, no exponer el link. Alternativa común: convertir en filtro
  in-page (menos clicks, mantiene contexto).
- **Fecha / módulo:** 2026-05-24 · Finanzas Bloque 1 · FinanzasDashboardPage.

## E-GG-21 · Finanzas Bloque 3 · `supabase.rpc` pierde `this` al extraerlo
- **Síntoma:** Las RPCs nuevas del Bloque 3 (`fz_listar_cajas_admin`,
  `fz_listar_categorias_admin`, reportes, importador) devolvían silenciosamente
  array vacío. RPC funcionaba perfecto vía curl directo (200 + datos
  correctos), pero desde el front siempre `data=[]`. Sin errores en consola.
  Sin requests al servidor (fetch interceptor mostraba 0 calls).
- **Causa raíz:** En `src/services/api/finanzas-admin.ts` extraje el
  método `rpc` del cliente Supabase para evitar el chequeo estricto de
  type-safety sobre los nombres (porque los types `Database` no fueron
  regenerados aún · token pendiente del usuario):
  ```ts
  const rpc = supabase.rpc as unknown as <T>(...) => ...;
  ```
  Eso desreferencia el método del objeto. Cuando se llama `rpc(name, params)`,
  el `this` es `undefined` y Supabase JS necesita el contexto del cliente
  para construir el builder. Internamente el builder queda incompleto
  (sin URL base ni headers de auth), y la "promise" devuelta resuelve a
  algo silencioso (sin rejection), interpretado por nuestro wrapper como
  data null → `ok([])`.
- **Fix:** Reemplazar la extracción por un wrapper function que llame
  `supabase.rpc(...)` directamente (preserva el this):
  ```ts
  function rpc<T>(name: string, params?: Record<string, unknown>): RpcResult<T> {
    return (supabase.rpc as any)(name, params) as RpcResult<T>;
  }
  ```
- **Prevención:** **Nunca extraer métodos de un cliente con state** —
  perderlos del objeto pierde el `this`. Si necesitás un alias tipado,
  envolvelo en una función. Regla general para clientes JS (Supabase,
  fetch wrappers, etc.).
- **Fecha / módulo:** 2026-05-25 · Finanzas Bloque 3 · finanzas-admin.ts.


## E-GG-22 · Sidebar 15→9 · 2 rutas inválidas en Configuración
- **Síntoma:** Tras el refactor del sidebar (DGG-25), 2 sub-items de
  Configuración llevaban a destinos incorrectos:
  1. "Plantillas email" → `/gerencia/configuracion/emails` → redirect a
     Inicio (la ruta no existía).
  2. "Datos fiscales" → `/gerencia/configuracion` → redirect a /arca
     (no había página específica de datos fiscales).
- **Causa raíz:** El refactor del NAV se hizo sin verificar contra
  `App.tsx` las rutas reales de cada destino. La ruta REAL del template
  email es `/gerencia/configuracion/emails/templates` (con `/templates`);
  y la página de "Datos fiscales" simplemente no existe (config_global
  sin UI dedicada).
- **Fix:** (a) Plantillas email apunta ahora a la ruta correcta.
  (b) Datos fiscales eliminado del menú (no hay página) · queda para
  futuro DGG cuando se construya la UI de config_global.
- **Prevención:** Al definir NAV_GROUPS, validar cada `to` contra el
  router con `npm run dev` o un script automatizado. Idealmente,
  generar el sidebar a partir del router (single source of truth) ·
  hoy es manual.
- **Fecha / módulo:** 2026-05-25 · GerenciaLayout.tsx (DGG-25).


## E-GG-23 · Cortina mostraba flash de landing al cargar
- **Síntoma:** Visitantes anónimos a gestionglobal.ar veían un microflash
  donde aparecía "el sitio debajo de la cortina" antes de que la
  ComingSoonCoverPage se renderizara correctamente.
- **Causa raíz:** En `RoleHomeOrLanding`, el estado inicial del flag
  `coverEnabled` era `null`. Eso forzaba renderizar `BrandLoaderScreen`
  (fondo blanco) entre el primer paint y la respuesta del API
  `getLandingCoverStatus()`. El cambio blanco → gradient oscuro de la
  cortina parecía un "flash de landing" para el ojo del usuario.
- **Fix:** Cambiar default a `true` (optimista: cubierto) + leer de
  `localStorage.gg.cover.enabled` para visitas recurrentes. Primer render
  ya muestra la cortina sin pasar por loader blanco. La API sigue
  consultándose en background y actualiza el cache.
- **Prevención:** Al diseñar gates basados en feature flags remotos,
  cachear el último valor conocido en localStorage y usarlo como default.
  Evita que el primer frame sea inconsistente con el estado real del
  feature. Aplica a cualquier toggle similar (A/B tests, beta gates).
- **Fecha / módulo:** 2026-05-25 · App.tsx RoleHomeOrLanding (DGG-27).


## E-GG-24 · Cortina seguía haciendo flash de landing (continuación E-GG-23)
- **Síntoma:** Tras el fix E-GG-23 el usuario reportó que el flash persistía:
  "Sigo con el flash entre la cortina y la landing".
- **Causa raíz (descubierta al revisar el useEffect):** El gate tenía una
  línea trampa: `if (loading || session) setCoverEnabled(false); return;`.
  Durante `loading=true` ese branch corría y *forzaba* `coverEnabled=false`,
  pisando el default optimista cacheado. Cuando `loading` pasaba a `false`,
  el render era `coverEnabled=false + !user` → `<LandingPage />` durante los
  ~200 ms que tardaba la RPC `get_landing_cover_status()` en responder. Ese
  intervalo era el flash. Además, aunque la cortina ganaba al terminar el
  fetch, antes del fix los visitantes pasaban por `BrandLoaderScreen` blanco
  → cortina oscura, lo que también se percibía como flash.
- **Fix multi-capa (commit ec12de8):**
  1. `useEffect`: si `loading`, retornar sin tocar `coverEnabled`. Solo
     setear a `false` cuando `session` está confirmada. Solo fetchar la
     RPC cuando `loading=false` y `session=null`.
  2. `RoleHomeOrLanding` JSX: para anónimos (`!session`) saltar el
     `BrandLoaderScreen` blanco — ir directo a cortina o landing según
     el `coverEnabled` cacheado. Elimina la transición blanco→oscuro.
  3. `index.html`: splash inline (`<div id="boot-splash">` con gradient
     ink→teal + logo + halo cyan) que cubre el viewport en el **primer
     paint del browser**, antes incluso de que React boot. React, una
     vez listo (`useEffect` con `!loading`), setea `data-app-ready="1"`
     en `<html>` y el splash hace fade-out 220 ms. Si el destino final
     es la cortina, el reemplazo es visualmente idéntico → 0 flash.
  4. Splash se elimina del DOM tras `transitionend` para no interceptar
     nada (aunque tiene `pointer-events: none` igual).
- **Prevención:**
  - **Nunca toques un estado optimista durante `loading`**. Si tenés un
    default sensato y un fetch async, dejá el default visible hasta que
    el fetch responda. Setear a un valor "transitorio" durante loading
    es lo que generó el flash acá.
  - **Para feature gates anti-flash, garantizar el primer paint**.
    `useState` con default + `localStorage.cache` no es suficiente si
    además mostrás un loader intermedio con bg distinto al destino. El
    splash inline en `index.html` es defense-in-depth: cubre el gap
    entre primer paint del browser y la mount de React.
  - QA: testear con localStorage limpio, SW desregistrado, en una pestaña
    de incógnito. Si pasa esos tres, está sólido.
- **Fecha / módulo:** 2026-05-25 · App.tsx + index.html (DGG-27 cierre).

## E-GG-25 · Wizard ARCA · cadena de bugs (Deno crypto + UX + AFIP CAs)

- **Síntoma inicial:** usuario gerente clickea "Generar CSR" en
  `/gerencia/configuracion/emisores` y el toast muestra "Edge Function
  returned a non-2xx status code" (mensaje genérico).
- **Cadena de 5 bugs en cascada** (cada uno apareció después de fixear
  el anterior):

  **E-GG-25.a · `Not implemented: crypto.generateKeyPairSync`**
  - Causa: `forge.pki.rsa.generateKeyPair(2048)` en modo sync invoca
    `crypto.generateKeyPairSync` de `node:crypto`. Esa API NO está
    implementada en Deno → 500.
  - Intento de fix: pasar a la variante callback (async) de forge.
    NO funcionó: la callback también usa `crypto.generateKeyPair`
    (sin Sync) que tampoco está implementada.
  - Fix definitivo: usar **WebCrypto nativo** (`crypto.subtle.generateKey`
    + `exportKey('pkcs8' | 'spki')`) para el par RSA. Dejar forge SÓLO
    para construir el CSR PKCS#10 (parsing ASN.1 puro JS). Helper
    `derToPem()` para convertir el ArrayBuffer a PEM.

  **E-GG-25.b · `Attribute type not specified`**
  - Causa: el código heredado usaba `{ shortName: 'serialName' }` en el
    subject DN del CSR. `serialName` no es un short name reconocido por
    `forge.pki.oids` → forge tira error.
  - Bug latente: nunca había salido a la luz porque siempre fallaba
    antes en la keygen (E-GG-25.a).
  - Fix: cambiar a `{ name: 'serialNumber' }` (OID 2.5.4.5, correcto
    para AFIP).

  **E-GG-25.c · CSR generado pero sin botón Descargar**
  - Causa: tras `handleGenerarCsr`, el wizard hacía `setActiveStep(1)`
    automáticamente. Eso saltaba al Paso 2 (instrucciones AFIP) sin
    dejar al usuario ver los botones Descargar/Copiar del Paso 1.
  - Fix: no auto-avanzar — dejar al usuario en Paso 1 con el CSR
    visible + botones, y que él clickee "Siguiente · subir a AFIP"
    cuando esté listo. Bonus: panel pinned en Paso 2 con Descargar/
    Copiar siempre a mano por si vuelve.

  **E-GG-25.d · Paso 3 sin manera de avanzar a Paso 4**
  - Causa: cuando el cert ya estaba instalado (`emisor.cert_subido_at`
    seteado), el botón "Validar e instalar" quedaba disabled (porque
    el textarea está vacío) y "Atrás" sólo retrocede. Usuario bloqueado
    sin poder ir a probar.
  - Fix: agregado botón "Siguiente · probar conexión" en Paso 3 que
    aparece sólo cuando hay cert instalado.

  **E-GG-25.e · `cms.cert.untrusted` en WSAA**
  - Causa: AFIP tiene **dos portales separados** para certificados,
    cada uno con su propia CA:
    - **Producción**: https://auth.afip.gob.ar → "Administración de
      Certificados Digitales" → CA Producción.
    - **Homologación**: https://wsass-homo.afip.gob.ar → "Autogestión
      Certificados Homologación" → CA Homologación.
    Un cert emitido por la CA de Producción NO funciona contra WSAA
    Homologación (devuelve `cms.cert.untrusted`) y viceversa.
  - El copy original del Paso 2 sólo apuntaba al portal de producción
    independientemente del ambiente seleccionado. Usuario que probaba
    homologación con cert de producción se chocaba con error confuso.
  - Fix: el Paso 2 ahora muestra banner crítico arriba que advierte
    sobre los dos portales según el ambiente actual del emisor.
    Instrucciones específicas por ambiente: si producción → link a
    AFIP regular; si homologación → link a WSASS. Subtítulo del paso
    también cambia.

- **Aprendizajes:**
  - **Forge en Deno**: usar SÓLO para parsing/construcción ASN.1.
    Nunca para keygen. WebCrypto nativo (`crypto.subtle`) para todo
    lo que toque node:crypto subyacente.
  - **AFIP dos portales**: nunca olvidar que homologación es un
    entorno completamente separado de producción, incluyendo CA. El
    copy en UI debe ser explícito sobre cuál usar.
  - **Wizards multi-paso**: nunca auto-advance crítico — el usuario
    pierde contexto y no puede volver fácilmente. Siempre dar opt-in
    explícito y mantener acciones críticas (Descargar) accesibles en
    múltiples pasos.
  - **Status disabled ≠ no hay próximo paso**: si un botón principal
    está disabled por estado válido (cert ya instalado), hay que
    proveer ruta alternativa para avanzar.

- **Fix en disco:** `supabase/functions/_shared/arca.ts` + edge fn
  `arca-generar-csr` deployada v8 + `src/modules/configuracion/pages/
  EmisoresPage.tsx`.
- **Commits:** `25bf2b7` (b), `b2b43c6` (c), `3833945` (d), `425d77f`
  (e); a se mergeó con c9fbaa2 (WebCrypto).
- **Fecha / módulo:** 2026-06-01 · ARCA wizard (DGG-31 fallout).

## E-GG-26 · Regresión silenciosa · captación por formulario (cursos) sin solicitud ni emails

- **Síntoma reportado por usuario (José Luis):** persona se inscribió al
  servicio "Curso inicial de formación de administradores" con mail
  estudio.saveriano@gmail.com. La persona NO recibió email de recepción
  y la solicitud NO apareció en el panel de gerencia. ADN del circuito
  de captación silenciosamente roto.
- **Diagnóstico (2 bugs en cascada):**

  **Bug A · filtro de categoría restrictivo:** el trigger
  `crear_tramite_desde_submission_auto` tenía:
  ```sql
  IF v_form.categoria NOT IN ('tramite','servicio','consulta') THEN
    RETURN NEW;
  END IF;
  ```
  Los 2 formularios de cursos (`curso-formacion`, `curso-actualizacion`,
  categoría `'curso'`) cumplían el predicado NOT IN → trigger salía sin
  crear solicitud. **2 productos públicos perdían clientes silenciosamente
  desde quién-sabe-cuándo.**

  **Bug B · regresión silenciosa de mig 0135:** la mig 0074 (2026-05-26)
  había agregado al trigger los `INSERT INTO email_queue` para el acuse
  al solicitante (template `formulario-submission-recibido`) y el aviso
  a cada gerente (template `solicitud-nueva-gerencia`). La mig 0135
  (voucher pipeline) redefinió la función entera con `CREATE OR REPLACE`
  para sumar campos `precio_*` y `voucher_*` — pero al hacerlo
  **eliminó los dos bloques de email_queue sin querer**. Nada falló,
  nada loggeó error, simplemente dejaron de enviarse emails. Tipo de
  bug imposible de detectar sin testing real de e2e del flujo.

  Esto significa que entre la fecha de mig 0135 y este fix
  (E-GG-26), TODAS las inscripciones por formulario público a categorías
  `tramite`/`servicio`/`consulta` (las que sí pasaban el filtro)
  generaban solicitud OK pero NO mandaban emails.

- **Fix (mig 0161):**
  1. **Denylist por categoría**: invertimos a `IF v_form.categoria = 'evento'
     THEN RETURN NEW;`. Sólo `evento` (webinars) queda fuera porque tiene
     su propio trigger `inscribir_webinar_desde_submission`. Cualquier
     categoría presente o futura genera solicitud por default. Defensa
     contra futuras categorías huérfanas.
  2. **Re-incorporar acuse al solicitante** (`formulario-submission-recibido`).
  3. **Re-incorporar aviso a gerencia** (`solicitud-nueva-gerencia` a cada
     gerente/operador activo).
  4. **Conservar la lógica de voucher/precio de mig 0135.**
- **Backfill:** ejecutado manualmente para la submission de Saveriano
  (`36007898-120b-494c-8360-42dae1a1bace`) creando su solicitud
  (`af95214f-bb69-4458-b101-89ff1ce1d8e8`) y encolando los 3 emails
  (acuse + 2 gerentes).
- **Aprendizajes:**
  - **CREATE OR REPLACE en triggers/funciones largas es peligroso.** Cuando
    una mig redefine una función completa, hay alto riesgo de perder
    código de migraciones anteriores si no se lee la versión vigente.
    Defensa: antes de `CREATE OR REPLACE` de una función con N+ líneas,
    correr `pg_get_functiondef()` y diff'ear contra la versión local.
  - **Allowlist por valor es frágil.** Usar denylist o filtro positivo
    explícito ("evento queda fuera porque X"). Allowlist olvida que existen
    valores nuevos y deja huérfanos.
  - **El circuito de captación necesita test e2e periódico.** Una vez por
    semana al menos: enviar un formulario público real y verificar que
    (a) aparece en panel, (b) llega email al solicitante, (c) llegan
    emails a gerentes. La mig 0135 rompió esto hace ~5 días y nadie lo
    detectó hasta que un gerente humano hizo un test real.
  - **Subsistemas críticos merecen pruebas snapshot.** Para el flujo
    captación, idealmente: una RPC de test que simule submission e
    inspecciona efectos colaterales (solicitudes, email_queue, notifs)
    devolviendo un veredicto. Conectarla al panel de Salud del sistema.

- **Estado:** mig 0161 aplicada, backfill ejecutado, solicitud y emails
  encolados. Cron `dispatch-emails` envía los 3 emails en su próximo
  tick.
- **Fecha / módulo:** 2026-06-01 · captación pública (mig 0161).

## E-GG-27 · Sistema asíncrono 100% caído desde AUDIT-011 (mismatch CRON_SECRET pg_cron ↔ edge fn)

- **Síntoma detectado al investigar E-GG-26:** la cola email_queue tenía
  `0 sent` en TODA su historia. Los emails que mig 0161 reactivó nunca
  iban a salir porque el cron `dispatch-emails-1min` estaba 401
  Unauthorized.
- **Alcance del bug:** 3 edge fns afectadas — dispatch-emails (ningún email
  workflow saliendo), dispatch-push (ninguna notif push saliendo),
  dispatch-arca-emission (ningún comprobante autorizado en ARCA si
  hubiéramos emitido facturas A/B/C reales). Desde la fecha de AUDIT-011
  (~3 días).
- **Causa raíz:** AUDIT-011 (2026-05-28, Fase 5 de auditoría pre-launch)
  endureció las 3 dispatch fns para exigir `Authorization Bearer` =
  `CRON_SECRET` o `SUPABASE_SERVICE_ROLE_KEY`. Los pg_cron jobs usaban
  `current_setting('app.service_role_key', true)` — setting que NUNCA
  fue seteado (devuelve NULL). El cron mandaba `Authorization: Bearer `
  (vacío) → 401 silencioso desde la edge fn.
- **Por qué nadie lo detectó (lección dura):** los logs del cron pg_cron
  mostraban "ejecución OK" porque `net.http_post` no falla aunque la
  edge fn devuelva 401. El 401 vivía adentro del log de la edge fn que
  nadie monitoreaba. El panel "Salud del sistema" (DGG-30) mide DB
  metrics pero no observa flujos de negocio (emails enviados,
  notificaciones push entregadas).
- **Fix aplicado (mig 0162):**
  1. Generado nuevo `CRON_SECRET`:
     `gg_cron_c3500aaaf64c4304bd4f775d3b141136`
  2. Hardcodeado el bearer en cada cron job vía `cron.alter_job()`
     (Supabase managed no permite `ALTER DATABASE … SET app.*`).
  3. Usuario lo seteó en Supabase Dashboard → Edge Functions → Secrets
     → `CRON_SECRET = <valor>`. Al guardarlo, Supabase re-deployó las
     3 edge fns automáticamente.
- **Verificación post-fix:** logs muestran las 3 edge fns pasaron de 401
  a 200 inmediatamente. dispatch-emails respondió
  `{"ok":true,"throttled":true,"wait_ms":289188}` al primer tick post-fix,
  confirmando que SÍ procesó algo (throttle de 5min activado por el
  primer drain real). Los 3 emails encolados de E-GG-26 (acuse Saveriano
  + 2 avisos a gerentes) saldrán en ~15 min con throttle entre cada uno.
- **Aprendizajes (críticos):**
  - **Cron pg_cron success ≠ trabajo completado.** Si la edge fn devuelve
    401/500, el cron mismo logguea "200 OK" porque la HTTP POST se
    ejecutó. Para detectar regresiones tenés que mirar los logs de la
    edge fn, no los del cron job.
  - **Auditorías estáticas (lint, code review, deploy OK) son insuficientes
    para flujos asincrónicos.** Necesitamos un health check que
    ejercite los caminos críticos cada N minutos y reporte si algo no
    funciona (cola que no avanza, secret rechazado, throttle infinito).
  - **CRON_SECRET hardcoded en pg_cron** es más confiable que
    `current_setting` que puede silenciosamente devolver NULL si nunca
    se setteó. Si el secret cambia, el rotate manual es explícito.
  - **El panel de Salud del sistema necesita una métrica más:** "emails
    enviados últimas 24h", "push enviados últimas 24h", "ARCA cola
    pending > 1h". Estas 3 alarmarían inmediatamente este tipo de bug.
- **TODO recomendado:** próxima ola → construir health check de flujos
  críticos (RPC + cron + panel Salud), para que la próxima regresión
  silenciosa la detecte el sistema en <1h.
- **Estado:** mig 0162 aplicada, CRON_SECRET seteado en Supabase
  Dashboard, las 3 edge fns dispatch funcionando (200 OK).
- **Fecha / módulo:** 2026-06-01 · cron + edge fns dispatch (E-GG-27).

## E-GG-28 · notif_emitir no escalaba a push web (gap arquitectónico)

- **Síntoma detectado en AUDIT-2:** la tabla `push_notifications_queue`
  solo tenía 1 fila histórica: la "Frase del día" del cron dedicado.
  TODOS los demás eventos críticos (solicitud nueva, tracking avance,
  derivar, factura partner, rechazo) generaban campanita 🔔 in-app
  vía `notif_emitir`/`notif_emitir_staff` pero **JAMÁS push web**
  aunque los gerentes tuvieran VAPID activado.
- **Causa raíz:** `private.notif_emitir(user_id, ...)` insertaba SÓLO
  a `public.notificaciones_internas`. La cadena
  `notif → push_notifications_queue` nunca se cableó. No es una
  regresión silenciosa: es una funcionalidad NUNCA TERMINADA. Las
  tasks #160 (push solicitudes), #188 (VAPID keys), #189 (push real)
  cerraron como completed porque la infraestructura push web
  funciona (lo demuestra "Frase del día") pero el escalado desde
  notif staff/cliente nunca se conectó.
- **Fix (mig 0163):** modificar `notif_emitir` para que, además del
  insert a notificaciones_internas, haga insert a
  `push_notifications_queue` SI el user tiene al menos una entrada
  en `push_subscriptions`. El insert va en BEGIN..EXCEPTION para no
  bloquear la notif principal si el push falla.
- **Impacto del fix:** UN cambio propaga push a TODOS los eventos
  que pasan por `notif_emitir` (que es la mayoría). Sin tocar 13
  llamadores distintos uno por uno.
- **Aprendizajes:**
  - **"Push activado" ≠ "push funcionando".** Las VAPID keys y
    suscripciones estaban OK desde mayo, pero nadie verificó que
    el escalado existía en el código. Test e2e real lo habría
    detectado en minutos.
  - **Funciones compartidas (`notif_emitir`) son punto de
    palanca.** Cambiarlas propaga a todos los callers, lo cual es
    bueno cuando agregás funcionalidad transversal pero peligroso
    cuando hacés `CREATE OR REPLACE` sin diff (cf. E-GG-26).
- **Fecha / módulo:** 2026-06-01 · notificaciones (mig 0163).

## E-GG-29 · Toasts genéricos "non-2xx status code" / "duplicate key" (mensaje técnico al usuario)
- **Síntoma:** durante el follow-up de E-GG-26 una persona intentó
  enviar un formulario y recibió el toast "No pudimos enviar el
  formulario · Edge Function returned a non-2xx status code".
  Imposible accionar — el usuario no sabía qué corregir. Una
  auditoría rápida mostró 280+ lugares en el frontend donde se
  hacía `description: res.error.message` mostrando texto técnico
  PG/Supabase crudo ("duplicate key violates unique constraint",
  "row-level security", "Failed to fetch", etc.).
- **Causa raíz:** dos huecos en el patrón de errores P-API-01:
  (1) Cuando una edge function devolvía 4xx con
  `{"error":"Datos inválidos: nombre: requerido"}` útil en el
  body, el front mostraba el mensaje genérico HTTP del
  `FunctionsHttpError` (`.message`) en vez del body.
  (2) Los services pasaban el `error.message` original al
  `ApiResponse`, pero los componentes lo renderizaban directo
  sin traducir códigos comunes a frases en español.
- **Fix (commit c116697):** dos helpers nuevos en
  `src/lib/errors.ts`:
  - `extractEdgeFnError(err)` lee el body real del
    FunctionsHttpError de supabase-js. Aplicado en todos los
    `supabase.functions.invoke` de services/api/.
  - `humanizeError({code, message} | string)` mapea códigos PG
    (42501, 23505, 23503, PGRST116...) + reglas regex sobre
    mensajes técnicos ("non-2xx", "Failed to fetch", "jwt
    expired", "duplicate key", "row-level security"...) a
    frases en español accionables. Si el mensaje ya es humano
    (vino del backend tras extractEdgeFnError), pasa intacto.
  - 119 componentes/páginas modificados: reemplazo masivo de
    `description: res.error.message` por
    `description: humanizeError(res.error)`. 305 sustituciones.
    tsc + vite build limpios.
- **Aprendizajes:**
  - **El message del backend vale oro.** Cuando la edge fn
    devuelve un mensaje accionable, perderlo en el front es
    desperdicio. El patrón `extractEdgeFnError` debe ser default
    en todos los `functions.invoke`.
  - **"Códigos" no son humanos.** El mismo PG code (23505) puede
    venir de email/CUIT/slug; el mapeo central a "Ya existe un
    registro con esos datos. Revisá los campos únicos" es
    suficientemente bueno y mucho mejor que el técnico.
  - **Excepción a la deuda:** rpc/storage directos en
    componentes (regla 4) quedaron sin tocar a propósito (sus
    StorageError/PostgrestError no son ApiResponse).
- **Fecha / módulo:** 2026-06-01 · lib/errors + frontend global
  (commit c116697).

## E-GG-30 · Falta de health check ejercitando flujos asíncronos
- **Síntoma:** las 3 fallas silenciosas de mayo-junio 2026
  (E-GG-26 captación huérfana, E-GG-27 cron 401, E-GG-28 push web
  sin escalar) vivieron en producción 3-30 días sin alertas. El
  panel "Salud del sistema" existente (SALUD-1/2/3) cubre KPIs de
  BD/storage pero nunca *ejercita* los flujos. Resultado: si un
  trigger se pisa con CREATE OR REPLACE, si el secret del cron se
  desalinea, si una fn compartida pierde una rama del INSERT —
  nada lo detecta hasta que un cliente reporta.
- **Causa raíz:** ausencia de cobertura "vivencial" de los flujos
  asíncronos. Las migraciones se firman "build limpio" pero la
  cadena real (formulario público → trigger → INSERT solicitud →
  INSERT email_queue → cron POST → Gmail OAuth → DKIM → inbox)
  nunca se prueba post-deploy.
- **Fix (DGG-32):** sistema de health check periódico:
  - **Migración 0164**: tablas `health_flow_runs` (bitácora) +
    `health_flow_alerts` (vigentes/históricas con auto-resolución
    >24h) + RPCs `health_flow_record_run/runs_recent/
    alerts_active/alert_resolve/alerts_garbage_collect`.
  - **Migración 0165**: helpers de introspección
    (`health_check_cron_jobs_status`, `_trigger_existe`,
    `_fn_contains`) llamadas SOLO desde service_role.
  - **Edge fn `health-flows-check`**: 7 checks que ejercitan
    email_queue, push_queue, los 3 cron jobs, secret alineado
    (POST a cada dispatcher), trigger captación, escala
    notif→push en el body de la fn, y atascos ARCA.
  - **Migración 0166**: pg_cron `health-flows-check-12h`
    schedule `0 3,15 * * *` UTC = 00:00 y 12:00 ART.
  - **UI**: nueva sección "Flujos críticos asíncronos" en
    /gerencia/configuracion/salud con timeline de 20 corridas,
    alertas activas con "Marcar resuelta", botón "Correr ahora".
  - **Banner global**: `HealthFlowsBanner` sticky en
    GerenciaLayout con poll cada 5min; si hay alerta crítica →
    fondo rosa con CTA "Revisar Salud", si warning → ámbar.
  - **Push web**: cuando se crea una alerta nueva, la RPC
    `health_flow_record_run` llama `private.notif_emitir` (que
    desde mig 0163 ya escala a push web) → todos los gerentes
    reciben campanita + push.
- **Aprendizajes:**
  - **Validar el primer run en vivo descubrió 3 falsos
    positivos** (push_notifications_queue usa `intento` no
    `intentos`, trigger captación se llama `trg_subm_auto_tramite`
    no `*solicitud*`, arca usa `arca_emision_queue` no
    `comprobantes.estado_arca`). Si no se hubiera testeado real,
    el sistema habría disparado alertas falsas todos los días.
  - **Auto-resolución funciona**: las 2 alertas falsas se
    cerraron solas en el segundo run con `resolved_by='auto'`.
    No queda manual cleanup pendiente.
  - **El propio health check confirma E-GG-26/27/28 fixes**: los
    7 checks devuelven OK en producción al 2026-06-01.
- **Fecha / módulo:** 2026-06-01 · health-flows-check (DGG-32).

## E-GG-31 · Tres reportes simultáneos de José Luis Saveriano (PRimerosMinutos vuelve, Atajos redundantes, Contraseña en inglés)
- **Síntomas (3):**
  1. **PrimerosMinutos vuelve al refresh** aunque el usuario cierra con la X.
  2. **Bloque "Atajos" del dashboard duplica el sidebar** y agranda la pantalla sin valor.
  3. **Cambio de contraseña falla** con mensaje en inglés "Current password
     required when setting new password.", aunque el usuario puso la correcta.
- **Causa raíz #1:** `getChecklist()` (services/api/onboardingChecklist.ts) hacía
  `.from('profiles').select(...).single()` sin filtrar por `auth.uid()`. La
  RLS de `profiles` permite a staff ver TODOS los profiles, así que `.single()`
  rompía con "more than one row" → componente caía a `setState({})` → el
  asistente reaparecía al refresh. Confirmado en BD: Pablo tenía
  `{"dismissed":true}` guardado y aun así veía el asistente.
- **Causa raíz #2:** UX legacy — la grilla "Atajos" se diseñó cuando el
  sidebar tenía menos hubs. Tras DGG-25 (15→9 grupos) el sidebar ya cubre
  toda esa navegación. Es ruido visual neto.
- **Causa raíz #3:** AUDIT bonus #272 activó "Secure password change" y
  "Require current password" en Supabase Auth. En ese modo,
  `supabase.auth.updateUser({password})` desde el cliente RECHAZA porque
  supabase-js v2 NO expone `password_current` en el body — la API REST
  espera ese campo y no hay forma estándar de mandarlo. El `signInWithPassword`
  previo NO satisface la verificación (Supabase requiere `password_current`
  en el mismo request, no un re-auth previo).
- **Fix #1:** `getChecklist()` ahora hace
  `getUser()` → `.eq('id', user.id).maybeSingle()`. Si no hay sesión,
  devuelve `NO_SESSION`. tolerante a 0 rows.
- **Fix #2:** removido el `<section>Atajos</section>` de
  `src/modules/gerencia/pages/GerenciaHome.tsx` + limpieza de imports.
  Comment para el próximo que abra el archivo: "si reintroducís Atajos,
  considerá mostrar SOLO los destinos personalizados al rol".
- **Fix #3:** edge fn `cambiar-mi-password` (verify_jwt=true):
  - identifica al user a partir del JWT del caller (anon + Authorization)
  - en un cliente aislado, `signInWithPassword(email, current)` para verificar
  - si OK, `admin.updateUserById(userId, {password: new})` con service_role
    → bypassea la restricción "Secure password change" que aplica solo al
    self-update desde el cliente.
  - `changeMyPassword()` (services/api/perfil.ts) ahora invoca esta edge fn
    en vez de hacer signInWithPassword + updateUser. Mantiene el código
    semántico `CONTRASEÑA_ACTUAL_INVALIDA` para que el toast muestre el
    mensaje específico.
- **Aprendizajes:**
  - **Las queries a tabla sin filtro explícito son frágiles ante cambios de
    RLS.** Aunque el patrón "RLS te devuelve solo lo tuyo" suena suficiente,
    `.single()` con N>1 rows rompe. Siempre `.eq('id', auth.uid())` cuando
    se busca SU registro.
  - **Settings de Supabase Auth no testeados en QA real.** AUDIT bonus #272
    cerró como "completed" sin verificar UX del cambio de contraseña post-
    activación. El primer usuario externo que lo intentó lo descubrió.
  - **El sidebar es la SSOT de navegación.** Cualquier sección "atajos" /
    "menú rápido" / "tarjetas grandes" duplica esa SSOT y queda desincronizada.
- **Fecha / módulo:** 2026-06-02 · dashboard + auth + onboarding.

## E-GG-32 · Detalles de Jose Luis sobre los 4 formularios RPAC + CTAs plataforma SaaS
- **Pedido del usuario (2026-06-02, PDF de Jose Luis Saveriano):**
  - Matriculación-RPAC, Renovación-RPAC, Certificado-RPAC, DDJJ-anual:
    agregar padre/madre, clave fiscal ARCA, legajo RPAC; renombrar
    AFIP→ARCA + Código de Actividad 682010; planilla Excel de consorcios;
    bloque "Costos del trámite" + cuenta MP; para Certificado simplificar
    urgencia a "5 días hábiles"; para DDJJ deshabilitar 2026 y quitar
    comprobante de pago DGR.
  - Ícono WhatsApp universal en TODOS los formularios.
  - Los 2 CTAs "Conocer/Probar la plataforma" del landing redirigen a
    `/ingresar` (panel propio); deben llevar a una página "Muy pronto"
    que NO revele el nombre interno (que va a cambiar).
- **Causa raíz #1 (formularios):** los schemas legacy traían terminología
  AFIP, no preveían padre/madre, legajo ni clave fiscal, y mostraban opciones
  de urgencia 24h/48h que ya no aplican. La info de costos vivía sólo en el
  catálogo de servicios pero no se rendereaba al cliente que llena el form.
- **Causa raíz #2 (CTAs):** ambos apuntaban a `/ingresar`, que es el login
  del panel interno. El cliente externo no debería ver eso aún.
- **Fix:**
  1. **Mig 0167**: agrega 4 columnas a `administraciones`
     (`padre_apellido_nombre`, `madre_apellido_nombre`, `legajo_rpac`,
     `clave_fiscal_arca`) + 4 a `config_global` (cuenta MP). RPC
     `cliente_perfil_datos_formulario` extendida para exponer todo eso al
     autofill cuando el cliente entra logueado.
  2. **Mig 0168**: actualiza el JSON schema de los 4 formularios con
     todos los cambios. Se introduce un nuevo tipo de campo `costos_info`
     que renderea tarifas + datos cuenta MP + nota_total / nota_extra.
  3. **`FormularioRunner`**: agrega el case `costos_info` → renderiza
     `CostosInfoCard` con copy-to-clipboard de cada dato de la cuenta.
     El campo NO se valida ni se envía en el payload (es informativo).
  4. **`FieldPalette`** del builder: agrega el tipo a la paleta así
     gerencia puede insertarlo en otros formularios.
  5. **`WhatsAppFloatingButton`**: componente sticky bottom-right
     reutilizable. Levanta el número de `config_global.whatsapp` (con
     fallback `+5492214317914`) y abre `wa.me` con mensaje pre-rellenado.
     Inyectado en `FormularioPublicoPage` + `PlataformaMuyProntoPage`.
  6. **`PlataformaMuyProntoPage`** (ruta `/plataforma`): página simple
     "Muy pronto" + CTA volver + WhatsApp. NO menciona "Administración
     Global" porque el nombre va a cambiar (decisión del usuario).
  7. Los 2 CTAs del landing apuntan a `/plataforma`.
- **AFIP→ARCA en otros lugares del sistema:** el usuario eligió
  "solo lo visible al cliente". Las menciones en pantallas de gerencia
  (`EmisoresPage`, `ComprobanteFormDrawer`, `AdministracionFormDrawer`,
  `generateArcaTutorialPdf`) son contextuales y se dejan en backlog.
- **Aprendizajes:**
  - **Los formularios son la cara externa más sensible** — un cliente
    que llena 7 campos y se pierde el contexto del costo se va sin pagar.
    El bloque `costos_info` con copy-to-clipboard del CVU es lujo barato.
  - **Tratamiento simétrico público-portal** se mantiene gracias al
    autofill: los campos nuevos (padre/madre/legajo/clave) se persisten
    en `administraciones`, así un cliente logueado completa una vez y
    nunca más los re-tipea.
  - **Una página "Muy pronto" buena vale por sí sola.** Hasta que la
    plataforma SaaS para externos esté lista, ese único placeholder
    construye expectativa sin comprometer naming. WhatsApp universal
    funciona como captura de prospectos sin pedir email.
- **Fecha / módulo:** 2026-06-02 · formularios + landing + WhatsApp +
  página plataforma + administraciones.

## E-GG-33 · Auditoría exhaustiva E-GG-32: 9 hallazgos (5 críticos + 4 menores)
- **Trigger del pedido:** el usuario citó la lección "auditorías con sesgo
  de revisar vs ejercitar" del health check (DGG-32) y la aplicó al chunk
  Jose Luis recién cerrado. La consigna: "que los campos queden todos bien
  guardados y consolidados en todos los aspectos".
- **Metodología:** 3 agentes en paralelo (gerencia+builder · naming+downstream
  · WhatsApp+plataforma) + test e2e en BD con ROLLBACK simulando una
  submission completa de matriculación-rpac y verificando persistencia,
  trigger, y disponibilidad para autofill.
- **Hallazgos críticos (5):**
  1. **Sync submission → administración roto.** El cliente declaraba
     `clave_fiscal_arca`/`legajo_rpac`/padre/madre en un formulario,
     pero nada de eso volvía a su ficha. La próxima vez retipeaba.
     Rompía la promesa "lo declarás una vez". Confirmado por test e2e
     en BD (UPDATE de administraciones se quedaba NULL post-submission).
  2. **Gerencia no podía editar los 4 campos nuevos** en el
     `AdministracionFormDrawer`: el `FormState`, `EMPTY`, `rowToForm` y
     payload del PATCH ni los conocían. La única forma de cargarlos era
     una submission pública del propio cliente (que tampoco persistía,
     por hallazgo #1).
  3. **Builder no editaba `costos_info`.** El `PropertiesPanel` no tenía
     editor del subobjeto `costos` (items/cuenta/nota_total/nota_extra).
     Si cambiaba el precio del trámite, la única forma era SQL directo
     contra `formularios.schema`.
  4. **Click-add insertaba `costos_info` sin defaults.** `makeFieldFromType`
     no contemplaba el tipo. El campo se insertaba con `costos = undefined`
     y `CostosInfoCard` devolvía `null` silencioso. El gerente clickeaba
     "Agregar costos" y no veía nada.
  5. **Clave fiscal en plano.** La directiva del usuario era "***" + ojito,
     pero todos los schemas usaban `type:"text"` sin flag. La clave se veía
     mientras se tipeaba, quedaba en el DOM y se exponía en screen-share.
- **Hallazgos menores (4):**
  6. `AdministracionDetailPage` no mostraba los 4 campos.
  7. WhatsApp button vivía en el wrapper `FormularioPublicoPage` en
     lugar del runner → si mañana se embebe el runner desde otro flujo
     (modal, webinar), el botón se omite.
  8. 2 CTAs grandes del landing decían "Ingresar a la plataforma" pero
     apuntaban a `/ingresar` (login interno), inconsistente con los otros
     CTAs que ya iban a `/plataforma`.
  9. RLS de `config_global` solo permite SELECT a `authenticated`. El
     `WhatsAppFloatingButton` para visitantes anónimos caía al fallback
     hardcoded; el número no era editable desde la UI sin redeploy.
- **Fixes (todos en mismo chunk):**
  - **Mig 0169**: (a) trigger `trg_subm_sync_admin` con COALESCE para
    cada uno de los 7 campos importantes que viajan en `datos`; (b)
    `UPDATE formularios SET schema = jsonb_set(...)` marcando
    `clave_fiscal_arca.sensitive = true` en los 3 schemas; (c) RPC
    `get_public_whatsapp()` con `GRANT EXECUTE TO anon, authenticated`.
  - `FormularioFieldDef.sensitive?: boolean` + `PasswordRevealInput`
    reusable (input password + botón ojito) + render del runner cuando
    `field.sensitive && type==='text'`.
  - `AdministracionFormDrawer`: 4 inputs nuevos (con `PasswordRevealInput`
    para la clave fiscal) en el step "Matrículas y notas". Update completo
    de `FormState`, `EMPTY`, `rowToForm` y payload.
  - `AdministracionDetailPage`: 2 DataRows nuevas en TabGeneral
    (padre/madre con `InlineEdit`) + 2 en TabRegistral (legajo + clave
    fiscal con componente `ClaveFiscalReveal` con dots+ojito+copy).
  - `CanvasFormulario.makeFieldFromType`: default razonable cuando se
    inserta `costos_info` desde la paleta (1 tarifa vacía + cuenta MP
    pre-completada con la de Gestión Global). `defaultLabel` actualizado.
  - `PropertiesPanel`: `CostosInfoEditor` con repeatable de items
    (label/precio/nota) + 4 inputs de cuenta + nota_total + nota_extra.
    También flag `sensitive` con checkbox visible para campos text/textarea.
  - `FormularioRunner`: WhatsApp ahora vive adentro del propio runner.
    `FormularioPublicoPage` deja de inyectarlo (evita doble botón).
  - `WhatsAppFloatingButton`: usa `supabase.rpc('get_public_whatsapp')`
    en vez de query directa a `config_global`.
  - `LandingPage`: los 2 CTAs cambian texto a "Conocer la plataforma" y
    apuntan a `/plataforma`. El "Ingresar" del SiteNav sigue vivo para
    quien tiene credenciales del panel interno.
- **Verificación post-fix:**
  - Segundo test e2e en BD: misma submission ahora SÍ poblaba
    `administraciones.padre_apellido_nombre = 'PADRE AJL'`,
    `madre = 'MADRE AJL'`, `clave_fiscal_arca = 'CLAVE_AJL_xyz'`,
    `telefono = '+5491100000000'`. Trigger working.
  - Schemas confirmados con `sensitive=true` en los 3 formularios.
  - `SELECT public.get_public_whatsapp()` devuelve `+5492214317914`.
  - `tsc --noEmit` + `vite build` limpios.
- **Aprendizaje:**
  - **Auditar = ejercitar.** El test e2e en BD (con ROLLBACK) descubrió
    el GAP crítico #1 antes que ningún ojo humano lo viera en prod.
    Esto debería ser parte del flujo estándar post-mig: insertar un
    row sintético, dispararlo, observar el side-effect esperado.
  - **El builder es tan importante como el runner.** Un tipo de campo
    sin editor en `PropertiesPanel` es código zombie: nadie lo modifica,
    pero todos lo ven en el runner. Mismo con `makeFieldFromType` sin
    default: lo inserta vacío, renderiza null, no hay error.
  - **Persistencia en la ficha = palanca de UX.** Tener triggers de
    sync submission→admin es la diferencia entre "lo declarás una vez"
    y "lo declarás cada vez". Vale más que cualquier optimización del
    formulario.
- **Fecha / módulo:** 2026-06-02 · auditoría E-GG-32 cierre.

---

## E-GG-50 · El creador de clientes nunca creaba el usuario de login (2026-06-04)

- **Síntoma (Pablo):** "quise crear un cliente nuevo y el creador se saltó el
  último paso, me sacó de la pantalla y no me creó el usuario".
- **Reproducción:** quedó la administración `Administración TEST`
  (`pabloeacu+test@gmail.com`) creada, **sin** `auth.users` ni `profiles`, sin
  rastro en los logs de la edge function de alta. → la falla fue **en el
  frontend, antes de llamar al backend**.
- **Causa raíz:** `AdministracionFormDrawer` (el creador de clientes) sólo hace
  `createAdministracion()` y cierra el drawer. **Nunca** crea el acceso al
  portal. La creación del usuario (`altaClientePortal` → edge fn
  `alta-cliente-portal`) sólo existía dentro de `WizardActivacion` (activar
  solicitud). No había NINGÚN punto de entrada para dar acceso al portal a una
  administración creada directo → cliente huérfano, no-transaccional, sin feedback.
- **Fix:** (1) ficha del cliente (`AdministracionDetailPage`): botón "Crear
  acceso al portal" cuando `user_id` es null (usePrompt para el email) + chip
  "Acceso al portal activo" cuando ya tiene; (2) creador
  (`AdministracionFormDrawer`): checkbox opcional "Crear acceso al portal para
  este cliente" en el último paso (sólo alta nueva, con guarda de email),
  que tras `createAdministracion` llama `altaClientePortal`. La edge fn ya era
  idempotente + manda credenciales por mail.
- **Lección:** todo flujo de "alta de entidad con acceso" que separa la
  creación del registro de la creación de la credencial DEBE ofrecer la
  credencial en el mismo lugar (o dejar un punto de entrada visible en la
  ficha), o queda el hueco "creé el cliente pero no puede entrar".
- **Fecha / módulo:** 2026-06-04 · clientes · commit `39aada4`.

## E-GG-51 · TRAMIX: el modal abría pero la consulta fallaba (CORS preflight) (2026-06-04)

- **Síntoma:** QA en vivo del modal TRAMIX (DGG-46): abría perfecto pero la
  consulta tiraba toast "No pudimos consultar… Failed to send a request to the
  Edge Function" (`FunctionsFetchError`).
- **Causa raíz:** `supabase.functions.invoke` agrega los headers
  `x-client-info` y `x-supabase-api-version` al request. El **preflight CORS**
  pedía permiso para esos headers y mi `Access-Control-Allow-Headers` sólo
  listaba `authorization, apikey, content-type` → el navegador **bloqueaba** el
  POST antes de mandarlo (de ahí "failed to send", no un 4xx/5xx). En Fase 0
  había validado la función con **curl**, que NO hace preflight → pasó.
- **Fix:** `Access-Control-Allow-Headers` ahora incluye `x-client-info,
  x-supabase-api-version` + `Access-Control-Allow-Methods: POST, OPTIONS`
  (mismo patrón que `alta-cliente-portal`). Deployado v6. Verificado en vivo:
  6 expedientes del legajo 284265 + detalle, render nativo.
- **Lección:** validar edge functions cliente-facing **desde el browser** (con
  supabase-js), no sólo con curl — el preflight CORS sólo aparece en el browser.
  Headers mínimos para functions.invoke: `authorization, x-client-info, apikey,
  content-type, x-supabase-api-version`.
- **Fecha / módulo:** 2026-06-04 · tramix-consulta · commit `6ac2d08`.

## E-GG-52 · El examen filtraba las respuestas correctas al browser del alumno (2026-06-05)

- **Síntoma:** al ampliar el diseñador de exámenes (DGG-47) para cargar el examen
  real de Actualización RPAC 2026, la doble auditoría (3 agentes) detectó que el
  alumno recibía `curso_opciones.correcta`, la retroalimentación y
  `curso_preguntas.explicacion` en el payload de red. Un alumno matriculado abría
  DevTools → Network y veía la respuesta correcta de cada pregunta **antes** de
  responder. Para un examen habilitante (matrícula RPAC) invalida la evaluación.
- **Causa raíz:** el loader del alumno `getCurso` hacía
  `curso_examenes(*, curso_preguntas(*, curso_opciones(*)))` — el `*` traía la
  columna sensible `correcta`. La policy `curso_opciones_select` (mig 0029)
  concedía SELECT de la fila COMPLETA a cualquier matriculado, confiando en que el
  front "no la mostrara" → seguridad por ocultamiento del lado del cliente. Es lo
  que la propia mig 0029 anticipó como "pragmático, endurecer si hace falta".
  Viola la regla 3 (sin secretos en el front).
- **Fix (a nivel datos, no front — mig 0200):** (a) RPC
  `curso_examen_rendir(p_examen_id)` SECURITY DEFINER que devuelve examen +
  secciones + preguntas + opciones **sanitizadas** (sin `correcta`, sin
  retroalimentación, sin `explicacion`); tenancy staff/matriculado (R12). (b) RLS
  endurecida: SELECT directo de `curso_preguntas`/`curso_opciones` queda SOLO para
  staff; el alumno accede al contenido únicamente por la RPC. (c) La justificación
  se revela recién al responder, vía el `detalle` de `curso_responder_examen` (la
  corrección siempre fue 100% server-side). Front: `getExamenParaRendir` +
  `ExamenRunner` consume la RPC; la explicación del resultado sale de
  `resultado.detalle`, no del payload.
- **Verificación:** smoke 0200 (BEGIN/ROLLBACK): la RPC no incluye
  correcta/explicacion; un alumno no-staff ya no lee `curso_opciones` directo.
- **Lección:** "el front no lo muestra" NO es seguridad — si el dato viaja, está
  filtrado. Datos que el cliente no debe ver se ocultan en la FUENTE (RPC
  sanitizada / RLS por rol), no en el render. (Regla 3.)
- **Fecha / módulo:** 2026-06-05 · campus exámenes · mig 0200.

## E-GG-53 · Cerrar un trámite por el kanban no avisaba al cliente (solo a gerentes) (2026-06-06)

- **Síntoma (caso JL):** el 05/06 JL cerró el trámite "Certificado de
  acreditación RPAC" de Estudio Save. La gerencia recibió el mail "Trámite
  cerrado · …" y el portal del cliente mostraba el trámite cerrado, pero el
  cliente (estudio.saveriano@gmail.com) NUNCA recibió el mail del cierre.
- **Descartado DNS/DMARC:** esa casilla venía recibiendo todo `sent` (bienvenida,
  avances, "nuevo servicio") sin bounce. El mail del cierre no figuraba en
  `email_queue` NI en `sent_emails` → nunca se generó. No era entrega, era
  encolado: el correo nunca se creó.
- **Causa raíz:** hay DOS vías de cerrar un trámite y solo una avisaba al cliente.
  (a) **modal "Cerrar trámite"** (`tracking_cerrar`) → inserta una línea
  `visible_cliente=true` → `tracking_linea_on_insert` → email + push + campanita al
  cliente. (b) **kanban / cambio de estado** (UPDATE directo estado='cerrado') →
  solo `_notif_tracking_cerrado_trg` → `notify_all_gerentes` (gerencia). JL usó
  (b): el trámite quedó `estado='cerrado'` pero con `motivo_cierre`/`fecha_fin`/
  `cierre_satisfactorio` = NULL y SIN línea de cierre — firma inequívoca del cierre
  por kanban (`tramite_on_update` setea resuelto_at/resuelto_por), no del modal.
  Alcance: 2 de 4 cierres desde el lanzamiento fueron por kanban → 2 clientes sin
  aviso.
- **Fix (mig 0201 · decisión Pablo "avisar siempre al cliente"):**
  `_notif_tracking_cerrado_trg` (el hook universal que ya corre en CUALQUIER
  transición a cerrado/resuelto) ahora inserta la línea de cierre visible cuando el
  cierre NO vino del modal — discriminador `motivo_cierre IS NULL` (el modal lo
  setea NOT NULL en el mismo UPDATE; `tracking_reabrir` lo limpia) y solo en la 1ª
  transición a terminal (evita doble en resuelto→cerrado). Reusa la maquinaria de
  líneas: el cliente recibe email + push + campanita + lo ve en el portal, idéntico
  al modal, sin duplicar.
- **Verificación (R18, BEGIN/ROLLBACK):** smoke A (kanban) → 1 línea 'cierre' + 1
  mail al cliente; smoke B (modal) → 0 líneas del trigger (no duplica) + 1 línea del
  modal + 1 solo mail. Retroactivo: encolado el aviso de cierre a los 2 clientes
  afectados (Estudio Save + Expensas Pagas).
- **Lección:** un evento terminal de negocio (cierre) debe notificar a TODOS los
  públicos relevantes, no a uno. Si hay 2 caminos que producen el mismo estado
  final, ambos deben disparar el mismo fan-out. Patrón hermano de E-GG-26/E-GG-28
  (gaps de fan-out) y E-GG-35 (paridad entre 2 vías de la misma acción).
- **Fecha / módulo:** 2026-06-06 · trackings/notificaciones · mig 0201.

## E-GG-54 · Reabrir por kanban no avisaba a nadie + envenenaba el fix del cierre (2026-06-06)

- **Hallazgo de la doble auditoría** (3 agentes paralelos + e2e) sobre el fix
  E-GG-53. Espejo exacto del mismo patrón:
  - **#1** Reabrir un trámite arrastrando la tarjeta en el kanban
    ('cerrado'→'abierto'/'en_progreso', UPDATE directo de estado) **NO
    notificaba a NADIE** (ni cliente ni gerencia). Solo el modal
    `tracking_reabrir` notifica.
  - **#2** Ese reabrir por kanban **no limpiaba `motivo_cierre`** (solo lo hace
    la RPC). Como el fix 0201 usa `motivo_cierre IS NULL` para decidir si
    notifica al cliente en el CIERRE, un re-cierre posterior por kanban quedaba
    **envenenado** por el motivo viejo → suprimía el aviso. Hueco en el propio
    fix 0201.
- **Fix (mig 0202, decisión Pablo "simetría total"):** `tramite_on_update`
  (BEFORE) limpia la metadata de cierre al reabrir por kanban (desactiva el
  envenenamiento de #2) y `_notif_tracking_cerrado_trg` (AFTER) inserta una
  línea `'reapertura'` visible → fan-out al cliente (email + push + campanita)
  por `tracking_linea_on_insert`. Discriminador anti-doble: **`reabierto_count`**
  (la RPC lo incrementa en el mismo UPDATE; el kanban no) → no duplica con
  `tracking_reabrir`. + seed de las categorías `'cierre'`/`'reapertura'` en
  `tracking_categorias_config` (no estaban → el chip mostraba el slug crudo).
- **Verificación R18 (BEGIN/ROLLBACK):** smoke C (kanban-reopen) → motivo NULL +
  1 línea reapertura + 1 email cliente; smoke E (re-cierre tras reabrir) → 1
  cierre + 1 email (envenenamiento curado).
- **Lección:** cada acción terminal con doble-vía (modal/RPC vs kanban/directo)
  debe producir el MISMO fan-out en AMBOS sentidos (cerrar Y reabrir). Y un
  discriminador heurístico (`motivo_cierre IS NULL`) tiene que mantenerse
  coherente en TODAS las transiciones que lo afectan, o se envenena.
- **Fecha / módulo:** 2026-06-06 · trackings/notificaciones · mig 0202.

## E-GG-55 · tracking_reabrir con "notificar cliente" tildado estaba roto (2026-06-06)

- **Descubierto por el smoke e2e de E-GG-54** (ejercitar, no leer).
  `tracking_reabrir(.., p_notificar_cliente => true)` lanzaba error y abortaba
  TODA la reapertura por 2 bugs en el bloque de notificación:
  1. `encolar_email(.., 1)` pasa `1` (integer) donde la firma única de
     `encolar_email` espera `smallint` → 42883 "function does not exist". Drift
     tipo E-GG-42: `encolar_email` se redefinió a smallint y este caller (mig
     0188) quedó desfasado; plpgsql no lo valida al aplicar la migración.
  2. el push hacía `INSERT ... FROM profiles WHERE p.rol='cliente'`, pero
     `profiles` no tiene columna `rol` (es `role`) y no existe el rol `'cliente'`
     (los clientes son `role='administrador'`) → 42703.
  Efecto en prod: el gerente que reabría desde el modal con el check "notificar
  al cliente" tildado recibía un error y la reapertura **NO se hacía**.
- **Fix (mig 0203):** `encolar_email(.., 1::smallint)` + push vía
  `encolar_push(v_admin.user_id, ...)` (el `user_id` de la administración es el
  perfil del cliente en el portal), cada notificación envuelta en
  `BEGIN/EXCEPTION` para que un fallo de notificación NO aborte la reapertura.
- **Verificación R18:** smoke D (modal reabrir notify=true) → la RPC completa
  sin error + email `tramite-reabierto` encolado + sin doble línea (mi trigger
  de 0202 se abstiene por `reabierto_count`).
- **Lección:** las RPCs que llaman a otras funciones por nombre+args son
  frágiles al drift de firmas (plpgsql resuelve en runtime, no al migrar). Toda
  RPC con un branch "raro" (notificar opcional) necesita un smoke e2e que
  ejercite ESE branch, no solo el happy path.
- **Fecha / módulo:** 2026-06-06 · trackings/reapertura · mig 0203.

## E-GG-56 · Doble auditoría a fondo del wizard de activación v2 (DGG-54)

- **Contexto:** método §6 (3 agentes paralelos + e2e en vivo) sobre el wizard
  rediseñado. La activación e2e en browser pasó perfecta; la lectura estática
  encontró hallazgos que el happy-path no exponía. Fixeados en el mismo chunk.
- **Hallazgos FIXEADOS:**
  1. **(Crítico) Duplicación de comprobante al cerrar el modal a mitad de
     proceso.** Si la emisión del comprobante sale OK pero la cobranza falla, y
     el gerente cierra con la X/Escape (en vez de *Reintentar*) y reabre el
     wizard, el prop `solicitud` quedaba stale (sin `comprobante_id`) → la op
     comprobante re-emitía OTRO comprobante. **Fix:** (a) `onRunningChange` →
     `procesando` bloquea el cierre del modal (`onClose` no-op) mientras corre;
     (b) refetch de la solicitud en `onClose` del wizard (no sólo en
     `onActivated`) → al reabrir ve `comprobante_id`/`tramite_id` reales y
     saltea. El guard `listCobranzasDeComprobante` ya prevenía doble cobranza.
  2. **Campus/webinar frenaban toda la activación si fallaban** (siendo
     "opcionales"). El trámite ya quedaba abierto pero un error de matrícula/
     inscripción abortaba la secuencia. **Fix:** ops `campus`+`webinar` →
     `bestEffort` (avisan, no detienen). También mitiga el email faltante al
     inscribir webinar de un cliente existente.
  3. **`observacionesTracking` fantasma** (regla 1 suave: se juntaba pero no se
     persistía). **Fix:** op best-effort que agrega una línea interna del
     tracking (`categoria='alta'`, `visible_cliente=false`) con la observación.
  4. **Comentario R17 de la mig 0206 inexacto** (decía que las colas de notif
     "tienen policies de write propias"; 2 de 3 NO las tienen y se salvan por
     ser SECURITY DEFINER). Reescrito.
- **Verificado sólido (sin acción):** firmas RPC (sin patrón E-GG-42),
  no-duplicación de cliente (`solicitud_activar` aborta si ya `activada`),
  idempotencia/resume por estado real, regla 4 (0 `supabase.from` en
  componentes), R5/R12/R16/R17 de la mig 0206, paridad de variables del
  template, downstream de `en_revision` (listSolicitudes/SolicitudCard ok),
  R20 en uploads, ramas terminales Q2.
- **DIFERIDO (decisión de Pablo):**
  - **Partner + servicio gratuito/$0:** el selector de partner se oculta en $0
    (no hay movimiento de cobranza que atribuir). Probablemente by-design (un
    servicio $0 no se rinde ni se factura), pero si se quiere atribuir partners
    en bonificados-100%, falta un mecanismo de atribución sin cobranza.
  - **Operador (no-gerente) en ramas terminales:** `pedir_docs_revision` y
    `rechazar` exigen `role='gerente'` estricto (`descartar` acepta operador).
    Un operador que elija revisión/rechazo recibe error humanizado (dead-end).
  - **`esGratuito` falso-positivo si `precio_final=0` por error de carga** y
    **`esWebinar` sin guard `!esDDJJ`:** riesgo bajo (el gerente edita el precio
    en Paso 3; un slug webinar+ddjj es improbable). A monitorear.
- **Lección:** un wizard que difiere mutaciones al final debe (a) impedir el
  cierre mientras procesa y (b) refrescar su fuente de verdad al cerrar, o la
  idempotencia basada en el prop inicial se rompe al reabrir sobre un estado
  parcial. Las ops "opcionales" (campus) deben ser best-effort para no frenar
  el núcleo (cliente+trámite+cobranza).
- **Fecha / módulo:** 2026-06-08 · solicitudes/wizard v2 · DGG-54.

## E-GG-57 · "Crear sala Zoom" no generaba la sala — el bundle de `@supabase/supabase-js` crasheaba el cold-start de la edge function (Lista JL · F9) (2026-06-08)

- **Síntoma:** JL (gerente): en el Campus, el botón **"Crear sala Zoom"** de un
  encuentro sincrónico fallaba con un toast de error; en consola
  `FunctionsFetchError / Failed to send request / CORS Missing Allow Origin`
  (`TypeError: Failed to fetch`). El encuentro nunca quedaba con sala. La
  edge function era `zoom-meeting-create`.
- **Causa raíz:** la función **crasheaba en el COLD-START** del edge runtime
  actual de Supabase. Cuando una edge function revienta en el arranque, su
  handler de `OPTIONS` (preflight) devuelve **500 SIN headers CORS** → el
  browser lo reporta como "CORS faltante / Failed to fetch", ocultando que el
  verdadero problema está en el boot, no en CORS. El disparador del crash era
  **instanciar el cliente `@supabase/supabase-js`** (`createClient`) — su
  bundle (vía esm.sh) no resuelve/inicializa en este runtime y tira el boot.
- **Diagnóstico (qué se descartó, cada uno con redeploy + prueba en vivo):**
  versión de supabase-js (2.45→2.46), el import type-only `jsr:@supabase/
  functions-js/edge-runtime.d.ts`, el shared-import `_shared/humanize.ts`,
  `verify_jwt`, y el slot/slug (un nombre nuevo tampoco booteaba). La pista
  decisiva: una **probe mínima** que SÓLO importaba supabase-js (sin
  instanciarlo) booteaba OK; la función completa que hacía `createClient` NO
  → el bundle instanciado era el culpable.
- **Fix:** **reescribir la función SIN `@supabase/supabase-js`**, usando
  `fetch` crudo contra la REST/Auth/RPC de Supabase:
  - validar token de usuario: `GET ${SUPABASE_URL}/auth/v1/user` con
    `{Authorization: Bearer <token>, apikey: ANON_KEY}`.
  - leer/escribir con service-role: `GET/POST ${SUPABASE_URL}/rest/v1/<tabla>`
    y `POST .../rest/v1/rpc/<fn>` con `{apikey: SERVICE_ROLE, Authorization:
    Bearer ${SERVICE_ROLE}}`.
  - Nuevo slug **`zoom-encuentro-create`** (la vieja `zoom-meeting-create`
    quedó como slot huérfano deployado — no hay tool MCP para borrar edge
    functions; se elimina del dashboard). Frontend (`campus.ts` `crearSalaZoom`)
    repunteado al slug nuevo. Carpeta vieja removida del repo.
  - **Paridad verificada (§6):** settings del meeting, los 6 params del RPC
    `curso_encuentro_set_zoom` (uuid,bigint,text,text,text,integer — overload
    único, R16 OK), shape de respuesta y validaciones son idénticos a la vieja.
  - **Hardening §6:** TODO el cuerpo va dentro de un **try/catch global** que
    devuelve 500 **CON** CORS — sin esto, un fallo de red interno o un
    `.json()` sobre respuesta no-JSON volvería a escaparse como "500 sin CORS"
    (la misma clase de bug). Además regex UUID canónica 8-4-4-4-12.
- **Verificado en vivo (prueba del botón, frontend v76cd1b7):** gerente →
  Campus → "Curso de Actualización 2026" → encuentro "Asambleas Virtuales" →
  click "Crear sala Zoom" → toast "Sala Zoom creada ✓" + la fila pasa a
  "Iniciar como host / Link público / ID 85225512738 · pwd 493485". BD:
  `curso_encuentros.zoom_meeting_id=85225512738`, join `us06web.zoom.us/j/
  85225512738`, pwd 493485 (coincide). Smoke OPTIONS sobre la v5 → **204 con
  CORS** (boot sano). Consola sin errores del app (sólo ruido de extensión).
- **Prevención (→ DGG-57):** las edge functions del proyecto **evitan
  `@supabase/supabase-js`**; usan `fetch` crudo a REST/Auth/RPC. Smell check
  al tocar/crear una edge fn: si importa `createClient` de supabase-js,
  reescribir con fetch crudo. Check de boot al deployar: `curl -i -X OPTIONS
  <fn-url>` debe dar 2xx **con** `access-control-allow-origin`.
- **Deuda relacionada (F6 webinars):** `zoom-webinar-create` arrastra el
  MISMO patrón roto (importa+instancia supabase-js 2.45.0) → se reescribirá
  igual al abordar el formulario de webinar. Su handler de error
  (`webinars.ts:crearReunionZoom`) tampoco usa `extractEdgeFnError`.
- **Fecha / módulo:** 2026-06-08 · campus/encuentros · edge fn
  `zoom-encuentro-create` (reemplaza `zoom-meeting-create`) · Lista JL F9.

## E-GG-58 · Reuniones Zoom huérfanas al borrar encuentros + app S2S sin scope de delete (F9-bis · Lista JL) (2026-06-08)

- **Síntoma:** Pablo (captura del portal Zoom): quedaron 2 reuniones
  programadas en la cuenta Zoom con el mismo nombre ("Curso de Actualización
  2026…"). Temor a (a) duplicación de salas y (b) confusión del host (que
  inicia desde el portal Zoom, no desde el campus).
- **Diagnóstico:** El sistema **NO duplica** — doble guarda: el botón "Crear
  sala" sólo aparece `{!tieneSala}` (EncuentrosTab.tsx) y la edge fn tiene
  guarda 409 `meeting_already_created`. Las 2 reuniones eran **artefactos de
  testing de F9** (una por invoke directo + de-linkeada por SQL, otra por el
  botón). PERO la revisión destapó 2 gaps reales:
  1. **Huérfanos al borrar:** `borrarEncuentro` (campus.ts) sólo hacía
     `delete()` de la fila de `curso_encuentros` — **nunca borraba la reunión
     en Zoom**. Borrar un encuentro con sala dejaba la reunión fantasma en la
     cuenta Zoom para siempre.
  2. **Nombre ambiguo:** el `topic` era `Curso · Encuentro`; en la lista del
     portal Zoom el texto se trunca al inicio → dos encuentros del mismo curso
     se ven idénticos → el host no sabe cuál iniciar.
- **Fix:**
  - Nueva edge fn **`zoom-encuentro-delete`** (raw fetch, DGG-57): S2S
    `DELETE /v2/meetings/{id}` + limpia la fila. Modos `{encuentro_id}` (app)
    y `{meeting_id}` (limpieza de huérfanos). Idempotente (Zoom 404 = OK).
  - `eliminar(encuentro)` borra la reunión Zoom **antes** de la fila;
    botón **"Eliminar sala"** por fila para regenerar; `topic` ahora
    `Encuentro · Curso` (el host distingue en el portal).
- **Sub-bug capitalizado (root del "no borra"):** al testear en vivo, el
  DELETE a Zoom devolvió **400 · code 4711 "Invalid access token, does not
  contain scopes:[meeting:delete:meeting:admin, meeting:delete:meeting]"**.
  La **app S2S de Zoom puede CREAR reuniones pero no BORRARLAS** — le falta el
  scope de delete (config del Marketplace de Zoom; sólo el dueño de la cuenta
  lo agrega). Mitigaciones:
  - La fn detecta el 4711 y devuelve un **mensaje claro** ("falta activar
    «meeting:delete:meeting:admin» en la app de Zoom") en vez de un código
    técnico — verificado en vivo (toast).
  - `borrarEncuentro` pasa a **best-effort**: si Zoom rechaza el borrado de la
    reunión, **no bloquea** el borrado del encuentro (avisa con `toast.warning`
    y sigue). Sin esto, sin el scope no se podrían borrar encuentros con sala.
  - **RESUELTO (mismo chunk, vía browser):** se agregó el scope
    `meeting:delete:meeting:admin` a la app S2S **"Gestion Global Campus"**
    (Zoom Marketplace → la app → Scopes → Add Scopes → Meetings → "Eliminar
    una reunión" `:admin` → Save). Como la app S2S pide token fresco por
    llamada, tomó efecto de inmediato. **Verificado e2e EN VIVO:** crear sala
    (naming "Encuentro · Curso" confirmado en el portal Zoom: "Asambleas
    Virtuales · Curso de Actualización…"), botón "Eliminar sala" (borra la
    reunión en Zoom + limpia BD; toast "Sala Zoom eliminada"; Zoom devuelve
    204, y un re-delete por meeting_id devuelve 404 = confirmado borrado), y
    **limpieza de las 2 reuniones huérfanas** (87640319662 + 85225512738 →
    204). La cuenta Zoom quedó limpia (0 reuniones de prueba).
- **Prevención:** al integrar una API externa con S2S/OAuth, verificar que la
  app tenga **todos** los scopes del ciclo de vida (create **y** delete/update),
  no sólo el de creación. Un flujo que crea recursos sin poder borrarlos
  acumula huérfanos. Smell check al diseñar: "¿puedo deshacer lo que esta fn
  crea?".
- **Fecha / módulo:** 2026-06-08 · campus/encuentros · `zoom-encuentro-delete`
  + EncuentrosTab + campus.ts · Lista JL F9-bis.

## E-GG-59 · "El curso no genera deuda en CC" — bug del wizard VIEJO + hardening de la matrícula (F1 · Lista JL)

- **Síntoma (JL):** al activar una solicitud de categoría `'curso'` el sistema
  **no generaba el comprobante** → el curso no quedaba como deuda en la Cuenta
  Corriente del cliente.
- **Causa raíz:** era el **wizard de activación VIEJO** (previo a la reescritura
  v2, commits `c532f1a`/`e1d87a7` del **2026-06-08**). El wizard v2 SÍ emite el
  comprobante para curso (`comprobante.omitir = flags.esDDJJ` → `false` para
  curso; sólo DDJJ se omite). **Evidencia en datos reales:** 2 solicitudes
  `curso-formacion` del **06-05** quedaron `activada` con `comprobante_id = NULL`
  y esos clientes con **0 comprobantes** — anteriores al swap del wizard v2
  (06-08). Confirma el diagnóstico de Pablo: "la falla fue antes de modificar el
  wizard". (Las 2 viejas se dejaron como están — decisión de Pablo.)
- **Verificación (§6: ejercitar en BD + prueba en vivo, no asumir):**
  1. **Circuito e2e en BD** (mismas RPCs que dispara el wizard, con rollback):
     `solicitud_activar` → `emitir_comprobante_manual` (**cargo $180k en CC**) →
     `registrar_cobranza_comprobante` (**abono $180k, saldo 0**) →
     `curso_asignar_alumno` (matrícula). OK.
  2. **Prueba en vivo end-to-end**: el gerente procesa una solicitud de curso
     real por el wizard → comprobante visible en **Facturación** (`00001-…22`,
     $180.000, Pagado/Autorizado), matrícula en **Campus → curso → Alumnos**, y
     **portal del cliente** (logueado como el alumno): "1 cursos activos" +
     **Mi cuenta → Cargos $180.000** (la deuda) + curso accesible. **Reflejado
     en gerencia Y en el portal**, no sólo en tablas.
- **Hardening capitalizado (la "particularidad del curso" — matricular desde la
  solicitud):** `curso_asignar_alumno` resuelve el `profile_id` desde
  `administraciones.user_id`, que crea el paso best-effort `altaClientePortal`.
  Si ese alta fallaba, la matrícula fallaba **en silencio** (ámbar) → un curso
  **cobrado podía quedar sin matricular**. Fix (commits `a2ff588` + `74bd0c4`):
  paso "Acceso al portal" **bloqueante para curso** (idempotente → Reintentar
  seguro; captura el `user_id`), matrícula **bloqueante** (no ámbar) + helper
  `asegurarUsuarioAlumno` (`usuarios.ts`) que **resuelve o crea** el usuario del
  alumno chequeando `user_id` PRIMERO (evita re-crear/"hijackear" un user con
  otro email; el mail de bienvenida sólo se encola al crear uno nuevo). Cubre
  cliente nuevo, cliente existente sin usuario, y modal reabierto. **Lo cazó la
  auditoría §6** (BUG-A/BUG-B) antes de la prueba en vivo.
- **Prevención (lección del chunk):** al verificar un flujo financiero, **dejar
  el dato VISIBLE en la UI real (gerencia + portal del cliente)** y que el dueño
  lo confirme **antes** de limpiar el dato de prueba. Acá limpié el comprobante
  + matrícula apenas verifiqué en tablas, y Pablo no podía verlos en la gerencia
  → reclamó con razón ("¿en vivo o sólo en tablas? necesito que esté reflejado
  en gerencia y en el portal"). El smoke en tablas NO alcanza: la prueba en vivo
  es ver el efecto en las pantallas que usa el usuario.
- **Fecha / módulo:** 2026-06-09 · solicitudes/wizard (`ProcesadorFinal.tsx`,
  `useWizardActivacion.ts`) + `usuarios.ts` · Lista JL F1.

## E-GG-60 · TRAMIX: el legajo de test "pegado" aparecía precargado a otros clientes (F3 · Lista JL)

- **Síntoma (JL):** en QA consultamos un legajo de test en TRAMIX (Mesa de
  Entradas Virtual PBA). Después JL entró como **otro cliente** de prueba **en el
  mismo navegador** y, al abrir TRAMIX, apareció **precargado ese mismo número de
  test**. La consulta y el botón funcionan perfecto; el bug era *de dónde tomaba
  el número precargado*.
- **Causa raíz:** la clave `localStorage['gg.tramix.legajo']` era **por-NAVEGADOR,
  no por-usuario**, nunca se limpiaba al cerrar sesión, y al reabrir el modal
  **ganaba sobre el legajo propio del cliente** (de su ficha). → un cliente
  heredaba el último legajo consultado por OTRO usuario en esa máquina. Fuga
  cross-usuario + privacidad (no sólo el legajo de test: cualquier legajo de un
  usuario previo). **NO era la BD:** sólo un cliente (Estudio Save) tiene
  `legajo_rpac` cargado en su ficha, sin duplicados → el número de test no se
  guardó en ninguna ficha.
- **Fix (NO toca la lógica de consulta de TRAMIX, que funciona):** la clave del
  "recordar último legajo" se scopea por usuario — `gg.tramix.legajo:<userId>`
  (vía `useAuth()`) — + **purga one-time de la clave global vieja** (limpia el
  legajo de test de los navegadores que ya lo tienen). Un usuario fresco arranca
  con su propio legajo de la ficha (`initFromFicha`) o vacío; se preserva la UX
  de "recordar" pero aislada por usuario. `TramixConsultaModal.tsx`.
- **Verificación EN VIVO:** simulé la fuga (`localStorage['gg.tramix.legajo']='999999'`)
  + login como Estudio Save (legajo propio 284265) → TRAMIX mostró **284265**
  (no 999999), trajo sus 6 expedientes reales, y el localStorage quedó:
  clave global **purgada** + nueva `gg.tramix.legajo:<uid>` = `284265`. ✓
- **Prevención:** cualquier estado "recordado" en `localStorage` debe scopearse
  por usuario (o limpiarse al logout). `localStorage` es por-origen/navegador y
  **persiste entre sesiones de usuarios distintos** en la misma máquina — nunca
  guardar ahí datos de un usuario que otro no debería ver. Smell check: claves
  globales (`gg.*`) que guarden datos específicos de un usuario.
- **Fecha / módulo:** 2026-06-09 · portal · `TramixConsultaModal.tsx` · Lista JL F3.

## E-GG-61 · El aviso de "nuevas solicitudes" filtraba un estado inexistente → nunca se mostró (F7 · Lista JL)

- **Síntoma (JL):** el gerente no veía en el dashboard el aviso de solicitudes
  nuevas que ingresan por los formularios públicos. Se enteraba sólo por la
  campanita / mail, no por un banner en el Inicio.
- **Causa raíz:** `listSolicitudesPendientes` (que alimenta
  `NuevasSolicitudesWidget`) filtraba `estado = 'nueva'`, pero **`'nueva'` NO
  está en el CHECK de `solicitudes`** (`recibida` / `en_revision` / `derivada` /
  `activada` / `rechazada` / `descartada`). Las solicitudes nuevas nacen
  `'recibida'` (trigger submission→solicitud, migs 0035/0074/0135/0161).
  Resultado: el `count` daba **siempre 0** → el widget mostraba permanentemente
  el estado vacío. El aviso **nunca se disparó** desde que se creó (Bloque B /
  obs 1, tarea #160). Lo descubrí en la prueba en vivo de F7: un `UPDATE
  estado='nueva'` voló con `23514 violates check constraint`.
- **Por qué pasó inadvertido:** `.eq('estado','nueva')` no es error de compilación
  ni de runtime (Postgres acepta el literal en el filtro; sólo no matchea
  ninguna fila). La grilla de Solicitudes sí usaba el filtro correcto
  (`in ('recibida','en_revision','derivada')`), así que el dato existía — sólo el
  widget del dashboard miraba un valor fantasma, y su estado vacío parecía
  normal. Patrón hermano de **E-GG-43** (KPIs/contadores con universo mal
  filtrado): un literal de estado inexistente pasa silencioso.
- **Fix:** `listSolicitudesPendientes` filtra `estado IN ('recibida',
  'en_revision')` (las que esperan la PRIMERA acción de la gerencia: derivar o
  activar). El link "Ver todas" del widget → `?estado=activas`. Capitalizado
  junto al realtime (DGG-62): el banner ahora aparece **y** se actualiza en vivo.
  **Verificado en vivo:** el banner pasó a mostrar las 2 pendientes reales (Paul
  Test `recibida` + Expensas Pagas `en_revision`) que estaban invisibles, y al
  flipear una 3ª a `recibida` el contador subió a 3 **sin recargar** (realtime) y
  volvió a 2 al revertir.
- **Prevención:** todo `.eq('estado', '<literal>')` debe validarse contra el CHECK
  real (`pg_constraint`/`information_schema`) — un valor fantasma no falla, sólo
  devuelve 0 en silencio. Smell check: contadores que dan siempre 0 / widgets que
  nunca salen del estado vacío.
- **Fecha / módulo:** 2026-06-09 · gerencia · `solicitudes.ts` +
  `NuevasSolicitudesWidget.tsx` · Lista JL F7.

## E-GG-62 · Fuga de secretos Zoom/Webex en `webinars` (policy RLS `USING(true)`)

- **Síntoma:** capitalizado en la auditoría §6 de F6 (2026-06-09). La policy
  `webinars_authenticated_select` (mig 0050) era `FOR SELECT TO authenticated
  USING (true)`: CUALQUIER usuario `authenticated` —incluido un `administrador`
  (cliente del portal)— podía, desde la consola del navegador,
  `supabase.from('webinars').select('*')` y leer columnas SECRETAS:
  `zoom_start_url` (URL de **host**: inicia/controla la reunión), `zoom_password`,
  `zoom_meeting_id`, `zoom_meeting_number`, `webex_join_url`, `webex_password`.
  Viola la regla 3 (sin secretos en el front). No es regresión de F6 — deuda
  heredada de 0050; ningún flujo de F6 lo explota.
- **Causa raíz:** la tabla tenía DOS policies — `webinars_staff_all` (FOR ALL,
  `is_staff()`) y la permisiva `webinars_authenticated_select` (SELECT, `true`).
  Postgres combina policies del mismo comando con OR, así que el SELECT quedaba
  `is_staff() OR true` = siempre verdadero. La permisiva se agregó en 0050 con el
  comentario "para el portal alumno/cliente vea sus inscripciones", pero el portal
  NUNCA lee la tabla directo: usa RPCs SECURITY DEFINER (`cliente_webinars_listar`,
  `webinar_inscripcion_activa`, `administracion_webinars`) y la edge fn
  `webinar-acceso` (service-role, llave = token). Quedó como puerta abierta sin uso
  legítimo. El único read directo del front alcanzable por no-staff
  (`resolverEsquemaParaCert`, `campus.ts`, lee sólo `cert_esquema_id`) está
  neutralizado: la emisión de cert de webinar (0088) persiste `esquema_snapshot`,
  así que el front retorna antes de tocar la tabla.
- **Fix (mig 0214, opción (a) decidida con Pablo):** `DROP POLICY
  webinars_authenticated_select`. La tabla se lee SÓLO por gerencia
  (`webinars_staff_all` FOR ALL ya cubre el SELECT de staff). Se ELIMINÓ —en vez
  de reescribirla a `is_staff()`— para no dejar dos policies SELECT redundantes.
- **Por qué (a) y no separar secretos / vista pública:** en Supabase gerentes y
  clientes comparten el MISMO rol DB `authenticated`; la distinción staff/cliente
  es por RLS vía `is_staff()` (lee `profiles.role`), NO por rol DB. Por eso los
  GRANTs por columna NO pueden distinguirlos (revocar el SELECT de `zoom_start_url`
  a `authenticated` rompería el `select('*')` de gerencia) → **la RLS es la única
  capa válida** para el límite staff/cliente, y con la permisiva fuera queda
  correcta. Las tres formas reales de conectarse son transparentes al cambio:
  prospecto → mail con magic-link → edge fn `webinar-acceso` (service-role);
  cliente logueado → portal vía RPC SD; gerencia → staff.
- **Verificación (doble vía):** (1) **smoke R18 e2e en BD** (`DO`+`RAISE
  EXCEPTION` para rollback, lección E-GG-54): webinar sintético con secreto →
  cliente (`administrador`) ve **0 filas / 0 password**, gerente ve **1 fila + el
  password**. (2) **Prueba en vivo contra PRODUCCIÓN:** cliente QA efímero (creado
  por SQL) + login real por Auth REST → `GET /rest/v1/webinars?select=…,zoom_password,
  zoom_start_url` con su JWT → **`200 []`** (bloqueado incluso para columnas
  no-secretas); flip a gerente con el MISMO token → **ve `zoom_password`**. Cleanup
  total, residuo 0. **§6 (3 agentes):** completitud OK; **sin regresión** (todas las
  superficies reales van por SD/service_role; tenancy de `administracion_webinars`
  OK regla 12); **barrido de bugs hermanos SIN otra fuga** (ARCA cert/csr/p12,
  `curso_encuentros` zoom/webex, tokens, `cajas.cbu`, `clave_fiscal_arca` — todos
  bien gateados; los `USING(true)` restantes son catálogos públicos sin secretos).
- **Prevención:** una policy `USING (true)` de SELECT sobre una tabla con columnas
  secretas es anti-patrón aunque exista otra policy staff (el OR las suma). Toda
  `USING(true)` de SELECT requiere comentario que justifique que NO hay columnas
  secretas legibles (regla 2). **Residual aceptado** de la opción (a): si una mig
  futura re-abre un SELECT a `authenticated`, los secretos vuelven a filtrarse —
  mitigado por el COMMENT de advertencia que dejé en `webinars_staff_all` + esta
  entrada (la separación física de secretos, opción (c), lo blindaría del todo si
  algún día se justifica el costo).
- **Fecha / módulo:** 2026-06-09 · seguridad/webinars · mig
  `0214_webinars_rls_secretos_staff_only.sql` · capitalizado en auditoría §6 de F6.

## E-GG-63 · Fuga de moderación en `tracking_lineas`: el cliente podía leer aportes `interno`/`descartado`/`pendiente` + texto crudo del gestor (RLS `tl_admin_select` sin `visible_cliente`) — F4 (2026-06-11)

- **Síntoma:** capitalizado en la **doble auditoría §6 de F4** (post live-test de 3
  roles gestoría→gerente→cliente). F4 introdujo aportes de gestoría que entran
  ocultos (`moderacion_estado` ∈ pendiente/interno/descartado, `visible_cliente=false`)
  y dos columnas sensibles de auditoría: `gestor_descripcion_original` (texto crudo
  del gestor, antes de la edición de gerencia) y `descarte_motivo`. La RPC del
  cliente (`cliente_tracking_lineas`, SECURITY DEFINER) filtra perfecto
  (`visible_cliente=true`, sin exponer esas columnas), PERO la **policy RLS del
  cliente `tl_admin_select`** sólo filtraba por tenancy (`tramite de su
  administración`) **sin `visible_cliente`**, y `authenticated` tiene `GRANT SELECT`
  directo. Un cliente logueado podía **saltear la RPC** con su anon key + JWT:
  `GET /rest/v1/tracking_lineas?select=gestor_descripcion_original,descarte_motivo&tramite_id=eq.<suyo>`
  y leer, de SUS propios trámites, las notas internas de gerencia, los aportes
  descartados (+ su motivo) y el texto crudo del gestor. **Hermano directo de
  E-GG-62** (misma clase: tabla con RLS por-fila para el cliente, que en realidad
  sólo debe leerse por RPC SD; F4 fue lo que creó las filas ocultas a proteger).
- **Causa raíz:** `tl_admin_select` (`USING EXISTS(tramite de current_administracion_id())`)
  predataba F4, cuando TODO aporte de gestoría era `visible_cliente=true` → no había
  nada oculto que filtrar. F4 agregó el concepto de fila oculta pero **no endureció
  la policy del cliente** (sesgo "revisar lo que está": el frontend y la RPC estaban
  bien, el agujero estaba en el camino que NINGÚN código usa pero PostgREST expone).
  El cliente nunca lee la tabla directo — el único read-path cliente es la RPC SD; no
  hay `from('tracking_lineas')` de cliente en el front (sólo gerencia, vía
  `tl_staff_all`).
- **Fix (mig 0216, `DROP POLICY tl_admin_select`):** el cliente NO necesita lectura
  directa → se elimina su policy de SELECT. Sin policy, PostgREST le deniega la tabla
  y lee SÓLO por `cliente_tracking_lineas` (SD, con su filtro `visible_cliente=true` +
  tenancy). Gerencia (`tl_staff_all`) y el INSERT del cliente (`tl_admin_insert`)
  intactos. (Mismo razonamiento que E-GG-62: gerentes y clientes comparten el rol DB
  `authenticated`; la RLS es la única capa válida del límite staff/cliente, los GRANT
  por columna no los distinguen.)
- **Hallazgos menores del mismo §6, fixeados en la misma mig/commit:**
  - **A1 (bug):** `tracking_moderar_gestor_avance` persistía `p_estado_asociado` en la
    línea **sin validar** contra el whitelist (sólo el cambio de `tramites.estado`
    filtraba) → publicar con `estado='banana'` lo guardaba. Fix: validar el estado
    temprano (`RAISE 22023`) + rechazar texto vacío al editar. Misma firma →
    `CREATE OR REPLACE` sin overload (R16 OK).
  - **A2 (R11):** FK `tracking_lineas.moderada_por` sin índice → índice parcial
    `idx_tracking_lineas_moderada_por`.
  - **Copy stale:** `AccesoExternoPage` decía bajo el textarea "El cliente recibirá un
    email y notificación push automáticamente" (contradecía el flujo de moderación);
    + comentario engañoso en `accesos.ts:gestorCargarAvance`. Reescritos al flujo F4.
  - **Type gap:** `tracking_moderar_gestor_avance` y `tracking_moderacion_pendientes`
    faltaban en `database.ts` (types sin regenerar) → enmascarado con `as never` en el
    NOMBRE de la RPC (un typo no se hubiera detectado). Regenerados (vía MCP, no el
    script CLI que pide `SUPABASE_ACCESS_TOKEN`) + quitado el `as never` del nombre.
- **Verificación (doble vía):** (1) **e2e en BD:** cliente real impersonado
  (`SET LOCAL ROLE authenticated` + JWT) — ANTES: lectura directa 4/4 filas (2 ocultas,
  1 motivo); DESPUÉS de la mig: **directo=0 filas, RPC=2 publicados** (portal intacto).
  Validaciones: `estado='banana'`→22023, texto vacío→22023, publicar normal sin
  regresión (`vis=true,mod=publicado,ea=resuelto,tramite=resuelto`). R16: 3 RPCs con
  `n=1`. (2) **Live test 3 roles en PRODUCCIÓN** (cliente QA efímero por SQL): gestoría
  carga 4 aportes vía magic-link → "Recibido · en revisión", *Historial publicado*
  vacío; gerencia modera los 4 (publicar tal cual / editar+estado→Esperando cliente /
  interno / descartar c/motivo) → toasts + cola se vacía; cliente ve **sólo los 2
  publicados** (B en su versión editada, NO el crudo "fui a afip"), badge "TU ACCIÓN",
  "2 nuevos avances" (no 4), interno/descartado ocultos; mobile sin overflow; consola
  sólo ruido de extensión. Cleanup total, residuo 0.
- **Prevención:** al agregar a una tabla columnas "ocultas/internas" o un flag de
  visibilidad por-fila, revisar que **la policy RLS del rol que la lee por-fila filtre
  esa visibilidad** — no alcanza con que la RPC SD filtre, porque el GRANT SELECT +
  policy permisiva dejan el bypass por PostgREST. Regla práctica: si una tabla se lee
  desde el cliente SÓLO por RPC SECURITY DEFINER, **no le pongas policy SELECT de
  cliente** (denegar por defecto). Smell de §6: "para cada columna nueva sensible,
  ¿quién la puede `select('*')` salteando la RPC?".
- **Fecha / módulo:** 2026-06-11 · seguridad/trackings · mig
  `0216_f4_fix_auditoria_moderacion.sql` · capitalizado en la doble auditoría §6 de F4.

## E-GG-64 · El gestor externo NO podía adjuntar documentos: el upload anon a `gestor-uploads` siempre falló (2 capas de RLS) (2026-06-11)

- **Síntoma:** Pablo, viendo la bandeja de moderación F4, preguntó "¿estamos seguros
  de que el gestor puede cargar documentación y se puede visualizar acá?, porque no
  hay ningún test con documento". Al testearlo de verdad (subir un PDF como gestor
  anónimo por la Storage API, replicando `subirAdjuntoGestor`): el upload fallaba.
  **Bug PRE-EXISTENTE** (la feature #154 de adjuntos del gestor **nunca funcionó**
  para anon); no es de F4, pero F4 lo expuso porque el flujo del gestor incluye subir
  documentación. El instinto de Pablo ("no hay test con documento") fue exacto.
- **Causa raíz (DOS capas de RLS, ambas en `storage.objects`):**
  1. **`permission denied for function is_staff`:** las 4 policies del bucket
     `certificado-assets` (`staff_insert/read/update/delete_cert_assets`) se crearon
     **`TO PUBLIC`** (en vez de `TO authenticated`) y su expresión llama
     `private.is_staff()`. Como `TO PUBLIC` aplica a TODOS los roles (incl. `anon`) y
     `anon` no tiene EXECUTE sobre `private.is_staff()`, **cualquier** operación anon
     sobre `storage.objects` (cualquier bucket) abortaba al evaluar esa policy. Esto
     rompía TODO upload anon — el del gestor y, potencialmente, uploads públicos de
     formularios.
  2. **`new row violates row-level security policy`:** una vez tapada (1), el INSERT
     seguía fallando. La policy `gestor_up_anon_insert` validaba el token con un
     `EXISTS (SELECT 1 FROM accesos_externos WHERE token = split_part(name,'/',1) …)`
     **inline**, pero `accesos_externos` tiene RLS staff-only (sin policy para anon) →
     el subquery, evaluado con los permisos de `anon`, **no ve ninguna fila** → el
     `WITH CHECK` da falso → deniega. (Un subquery dentro de una policy hereda la RLS
     de la tabla referenciada para el rol actual.)
- **Fix:**
  - **Mig 0217:** `ALTER POLICY staff_*_cert_assets … TO authenticated` (las 4). El
    bucket cert-assets es staff-only; staff es `authenticated`. Anon deja de evaluar
    `is_staff()`.
  - **Mig 0218:** helper `public.gestor_upload_path_ok(p_name) RETURNS boolean`
    **SECURITY DEFINER** (corre como owner → bypassa la RLS de `accesos_externos`;
    devuelve sólo boolean; `GRANT EXECUTE … TO anon, authenticated`) que valida que
    el 1er segmento del path sea un token de solicitud vigente. Se recreó
    `gestor_up_anon_insert` usando el helper en vez del `EXISTS` inline.
- **Verificación e2e (en vivo, anon real por Storage/REST API + portal):** ANTES:
  upload → `403 permission denied for function is_staff`; tras 0217 → `403 new row
  violates RLS`; tras 0218 → **`200`** (Key devuelta) + GET de la URL pública →
  **`200 · application/pdf · %PDF-`**. Luego `gestor_cargar_avance` con el adjunto →
  bandeja RPC `tracking_moderacion_pendientes` devuelve `archivos_urls` → publicar
  (gerente) → `cliente_tracking_lineas` devuelve el adjunto → **portal del cliente
  muestra "Descargar comprobante.pdf"** con `href` = la URL pública (200). Cadena
  completa gestoría→gerencia→cliente con documento, en vivo.
- **Prevención:** (a) una policy de `storage.objects` (o cualquier tabla) **`TO
  PUBLIC`** que llame una función de schema `private` (o cualquiera sin EXECUTE para
  anon) **rompe a TODOS los roles** que no puedan ejecutarla — toda policy con
  `is_staff()` debe ser `TO authenticated`. (b) Una policy que valide por **subquery
  a una tabla con RLS** debe usar un helper **SECURITY DEFINER** (el subquery hereda
  la RLS del rol que inserta). (c) Smell mayor: una feature "anon + token" sin un
  test e2e que ejercite el camino anon real — el sesgo "el código existe" la dio por
  funcionando durante meses.
- **Bonus (mismo turno, pedido de Pablo):** saqué el botón **WhatsApp** del estado de
  error del acceso externo (su `wa.me/5491100000000` era un placeholder roto y "no es
  el medio ideal"); queda **sólo el mail**, pre-armado con **cliente + trámite +
  servicio** vía RPC pública mínima `gestor_acceso_ref` (mig 0219, resuelve aunque el
  token venció) para que la gerencia identifique al toque qué link regenerar.
- **Fecha / módulo:** 2026-06-11 · seguridad/storage · migs
  `0217` + `0218` (+ `0219` el bonus del mail) · hallado por la pregunta de Pablo en
  el test de adjuntos de F4.

## E-GG-65 · Modal del "banco de fotos" abría fuera de pantalla (overlay `fixed` bajo ancestro con `transform`) (2026-06-12)

- **Síntoma:** al hacer clic en "Elegir del banco" (foto de docente), el modal NO
  aparecía. En el DOM existía (5 fotos), pero su `getBoundingClientRect` daba
  `top:-531, height:25036` → renderizado a ~12.500px de scroll, invisible. Cazado en
  el **live test** del chunk (no por el e2e/build, que no miran layout).
- **Causa raíz (CSS containing block):** el modal usa `className="fixed inset-0 ..."`.
  Por spec, un `position: fixed` se ancla al **viewport** SALVO que tenga un ancestro
  con `transform`/`filter`/`perspective` ≠ `none` → ese ancestro pasa a ser el
  *containing block*. El wrapper de ruta de la gerencia tiene `motion-safe:animate-route-in`
  (keyframe `route-in` con `translateY` + `animation-fill-mode: both`) → **deja un
  `transform` residual** aun terminada la animación. En una página larga (el curso
  FUNDPLATA mide ~25.000px con 20 módulos + 32 clases) el "viewport" del modal pasó a ser
  ese contenedor gigante → `inset-0` lo estiró a 25.036px y `place-items-center` lo centró
  a ~12.500px.
- **Fix:** `createPortal(<div className="fixed inset-0 ...">, document.body)` en
  `ImageUploader.tsx` para **ambos** modales (BankModal **y** CropperModal — el cropper
  arrastraba el mismo bug latente, sólo visible en páginas largas). Porteado a
  `document.body`, el overlay escapa del ancestro transformado y vuelve a anclar al
  viewport. Verificado en vivo: `parentElement === BODY`, `rect {top:0,left:0,w:1425,
  h:725}` = cubre exactamente el viewport, modal centrado y visible.
- **Prevención / deuda (agente §6):** cualquier `fixed inset-0` SIN portal bajo el
  wrapper `animate-route-in` tiene el mismo bug. El barrido halló 2 más: `EncuestaTab.tsx`
  (`fixed inset-0 z-50`) y `EncuentrosTab.tsx` (modal Webex `fixed inset-0 z-[9999]` — el
  z-index alto NO lo salva, el bug es de containing block, no de apilado). Quedan para un
  sweep aparte (sus páginas son cortas → no se disparó). Regla de dedo: **todo overlay
  `fixed` debe portearse a `document.body`** (como ya hacen `Modal`/`Drawer`/`DialogProvider`).
- **Sweep completo (commit `6355e56`):** se portearon a `document.body` los **11**
  overlays `fixed inset-0` restantes bajo el wrapper `animate-route-in` (gerencia +
  portal): campus **EncuestaTab** (emular) + **EncuentrosTab** (Webex); agenda
  **ProyectadaEmbebidaModal** + **AccionesMenu** (backdrop + menú posicionado);
  gerencia **TramiteDetailPage** (preview adjunto, inline `{preview&&}`) +
  **SolicitudDetailPage** (AdjuntoPreview) + **TrackingDetailPage** (flash drag-over,
  inline `{isDragOver&&}`) + **PartnerDetailPage** (crear usuario); finanzas
  **ConciliacionPage** (drawer); portal **PortalConsorciosPage** +
  **PortalOnboardingTour**. Los sidebars móviles de los layouts (GerenciaLayout:254 /
  PortalLayout:110) están FUERA del wrapper → no afectados, no tocados. Los modales
  comunes (Modal/Drawer/CommandPalette/CertificadoPreviewModal/EventoModal/
  FormularioRunner) ya porteaban. Build limpio; los 11 con `import:1 use:1`.
- **Fecha / módulo:** 2026-06-12 · campus/ImageUploader + sweep · commits `74eacd3`
  (banco) + `6355e56` (sweep) · cazado por el live test del banco de docentes (DGG-71).

## E-GG-66 · Encuesta de satisfacción inalcanzable para el alumno en cursos sin condiciones (2026-06-12)

- **Síntoma:** la encuesta del Curso de Actualización 2026 (DGG-74), aunque **publicada y
  con 6 preguntas**, NO aparecía por ningún lado en el campus del alumno: no tenía forma de
  responderla. Cazado en el **live test** del cierre de DGG-74 (no por el e2e de BD, que
  verifica el RPC pero no el árbol de navegación del front).
- **Causa raíz (gating de render):** en `CursoDetalleAlumnoPage.tsx` la `EncuestaAlumnoCard`
  se renderizaba SÓLO dentro del nodo `tipo === 'certificado'`. Ese nodo de navegación se
  materializa únicamente cuando el curso tiene **condiciones activas** o ya emitió
  certificado. El Curso de Actualización 2026 tiene **0 condiciones** → no existía el nodo
  'certificado' → la encuesta colgaba de un nodo que nunca se mostraba. Clase de bug R14:
  dato persistido y visible en gerencia (encuesta publicada) sin UI alcanzable que lo consuma
  del lado del alumno.
- **Fix (commit `8dea638`):** la encuesta pasó a tener **nodo de navegación propio**
  ("Encuesta de satisfacción", ícono `ClipboardList`), gateado por `encuestaActiva`
  (`!!encuesta?.activa && (schema.preguntas?.length ?? 0) > 0`), independiente del nodo
  certificado. Se carga `getEncuestaPorCurso` en el `Promise.all` de la página (con reset en
  la rama de error). `CondicionesAlumnoPanel` quedó solo en el nodo certificado.
- **Prevención (R14):** para features con superficie de alumno el live test debe ejercitar el
  curso **más simple** (sin condiciones, sin certificado), no solo el "completo" — los nodos
  condicionales esconden gaps. La doble auditoría estática miró el componente pero no el árbol
  de nodos que lo monta; el browser lo cazó en 1 reload.
- **Fecha / módulo:** 2026-06-12 · campus/CursoDetalleAlumnoPage · commit `8dea638` · cazado
  por el live test de DGG-74.

## E-GG-67 · Foto de docente cruzada en el banco: Gerardo Rodriguez Arauco mostraba a Raúl Castro (2026-06-12)

- **Síntoma:** en el módulo "Contratación de proveedores…" del curso de formación RPAC
  (f76f9ab3), el docente "Dr. Gerardo Rodriguez Arauco" mostraba la foto de OTRA persona
  (la cara del Dr. Raúl Castro). Reportado por Pablo con captura. **Error silencioso:** la
  foto es válida (existe, carga, recorte prolijo) — sólo es la persona equivocada → ni build
  ni e2e ni smoke lo detectan, únicamente el ojo humano.
- **Causa raíz (pick visual errado en bulk, DGG-71):** al poblar las 20 fotos de docentes del
  curso desde el banco, el módulo de Gerardo (`c54593cb`) quedó apuntando a
  `modulo-docente/14cb7ba8-…/castro.png` (la foto de Castro, scope de su módulo en OTRO
  curso) en vez de `modulo-docente/banco-formacion/gerardo-rodriguez-arauco.png` (su foto
  correcta, que SÍ se había subido bien al banco). Un pick equivocado en 1 de las 20; las
  otras 19 quedaron bien.
- **Diagnóstico anti-suposición:** la primera lectura de las 2 capturas de Pablo era ambigua
  (¿cuál cara es Gerardo?) e incluso me llevó a invertir la conclusión. Se resolvió con
  **ground truth**: las collages fuente (`Lic. Carlos C/2.png`) traen el NOMBRE arriba de
  cada foto → Gerardo = el señor de la biblioteca/saco gris (`gerardo-rodriguez-arauco.png`),
  Castro = el de barba candado (`castro.png`). Lección: ante fotos/identidades, verificar
  contra la fuente etiquetada, no contra la memoria ni la inferencia (regla §6: EJERCITAR).
- **Fix (data, sin migración):** `UPDATE curso_modulos SET docente_foto_url = <…/banco-formacion/gerardo-rodriguez-arauco.png>`
  en `c54593cb`, con guard por `docente_nombre` + `LIKE '%/castro.png'` + `RETURNING` (1
  fila). Sin pérdida de calidad: se reapunta al original que ya estaba en el banco, no se
  recorta de la captura. El módulo de Castro (otro curso, 488b58c3) quedó intacto (verificado
  en vivo: sigue su barba candado bajo "Dr. Raúl Castro").
- **Prevención / barrido:** auditadas las **20** fotos del curso (docente ↔ nombre de
  archivo): todas matchean tras el fix; Gerardo era la única cruzada. Regla de dedo: tras un
  poblado VISUAL en bulk (fotos/avatares desde un banco) correr un check nombre↔archivo + una
  pasada visual — los errores de "persona equivocada" son invisibles para build/e2e.
- **Hueco gemelo resuelto (a pedido de Pablo):** el CV de Gerardo estaba en el banco como
  `…/modulo-docente-cv/banco-formacion/gerardo-rodriguez-arauco.pdf` pero su módulo lo tenía
  en NULL (link que quedó sin hacer en DGG-73). Aplicando la misma cautela del cruce, se
  **verificó el contenido del PDF antes de enlazar** (es su CV real: "Estudio Rodriguez
  Arauco & Asociados", abogado UNMdP 1989, asesor CAPHPBA; idéntico byte-a-byte al del disco
  657518 B) y se enlazó con `UPDATE curso_modulos SET docente_cv_url` (guard `id` +
  `docente_cv_url IS NULL` + `RETURNING`, 1 fila). Verificado en vivo: el módulo muestra foto
  + "CV DEL DOCENTE · gerardo-rodriguez-arauco.pdf" descargable.
- **Fecha / módulo:** 2026-06-12 · campus/curso_modulos (data fix: foto + CV) · reportado por
  Pablo, ambos verificados en vivo (gerencia; foto vía gerente QA efímero residuo 0, CV vía
  reuso sólo-lectura de la sesión de Pablo).

## E-GG-68 · Wizard de activación: el paso 6 (Campus) se salía del modal (Stepper sin manejo de overflow) (2026-06-12)

- **Síntoma:** en el "Wizard de activación" de solicitudes de curso/webinar (que suman un 6º
  paso "Campus"), el 6º paso aparecía cortado / fuera del modal. Reportado por JL (JL 2 · obs
  4): "el paso 6 es como que está fuera del Wizard… es un tema de cómo se ve".
- **Causa raíz:** `Stepper.tsx` renderizaba `[círculo] ETIQUETA` por paso, cada `<li>` con
  `flex-1` y sin `min-w-0` → los flex items no encogen bajo su contenido (min-width auto). Con
  5 pasos la suma de anchos entraba en el modal de 820px; con 6 (Campus) la superaba y el
  último se clippeaba. En mobile (360px) ni 5 entraban.
- **Fix (commit `0283bf6` + hardening):** nuevo modo `compact` en el Stepper (prop opt-in,
  scopeado al wizard): círculos numerados + conector en una fila y el nombre del paso activo
  abajo ("Paso 3 de 6 · Comprobante"). Escala a cualquier cantidad de pasos y a 360px. Los
  otros 5 usos del Stepper (drawers de 3-5 pasos: cobranza, comprobante, emisores, cliente,
  consorcio) no pasan `compact` → quedan idénticos (regresión cero, verificado por agente).
  La auditoría §6 sumó `aria-current="step"` en el paso activo (ambos modos) + clamp defensivo
  del índice del caption.
- **Verificado en vivo:** wizard de curso (6 pasos, 6º visible, "PASO 1 DE 6" + progresión con
  check verde al avanzar) y wizard no-curso (5 pasos). Solicitudes sintéticas QA por SQL,
  residuo 0.
- **Prevención:** un Stepper horizontal con etiqueta por paso no escala; para N pasos o anchos
  chicos usar el modo compacto (círculos + nombre del activo). Todo flex con contenido que
  pueda desbordar necesita `min-w-0`/estrategia de shrink, o un layout que no dependa del
  ancho total.
- **Fecha / módulo:** 2026-06-12 · components/common/Stepper + solicitudes/wizard · commit
  `0283bf6`.

## E-GG-69 · Hallazgos de la auditoría §6 de encuentros compartidos (F11/DGG-79) — 2026-06-14

Auditoría §6 (3 agentes estáticos + e2e en BD) del feature DGG-79. Hallazgos y
tratamiento:

**Corregidos en el mismo chunk (mig 0239 + campus.ts):**
- **R11 — FK sin índice:** faltaba índice en
  `encuentro_sesiones_compartidas.created_by` → agregado.
- **Idempotencia del fan-out:** Zoom entrega webhooks *at-least-once*; un evento
  reenviado inflaba `tiempo_conectado_seg` (podía flipear `presente`→true). Fix:
  dedupe exacto `(evento, ocurrido_at)` en el CTE de `encuentro_sesion_zoom_evento`
  antes de aparear join/leave. Verificado e2e (doble entrega del mismo join+leave →
  tiempo estable en 2400s).
- **Coalesce con fecha stale:** `s.fecha_hora ?? row.fecha_hora` podía usar una
  fecha vieja de la fila de participación al gatear el ±10min. Fix: la sesión es
  la verdad única → se toma `s.*` directo.
- **URL host al alumno (widening):** el embed de la sesión traía `zoom_start_url`/
  `webex_start_url` (link de ANFITRIÓN) al payload del alumno. **Es paridad** con
  el flujo legacy (`curso_encuentros` ya lo exponía vía RLS + `select('*')`), pero
  F11 lo ensanchaba a todos los alumnos de los cursos enganchados. Fix:
  `listEncuentros(cursoId, { incluirHostUrl })` — sólo el gerente lo pide; para
  alumnos el embed de la sesión NO trae las URLs de host.

**Sin fugas de acceso entre cursos** (verificado e2e): la firma SDK valida contra
el `curso_id` del encuentro pedido (un alumno necesita su propia matrícula); el
fan-out sólo marca presente donde la persona tiene matrícula.

**Paridad pre-existente del pipeline legacy — hardering hecho 2026-06-14 (commit
`7c5c922`):**
1. **RESUELTO (mig 0244):** idempotencia en `curso_encuentro_zoom_evento` — dedupe
   exacto `(evento, ocurrido_at)` en el CTE, igual que el fan-out de sesiones
   (0239). Smoke e2e: doble entrega del mismo join+leave → tiempo estable (3600s).
2. **RESUELTO (campus.ts):** `listEncuentros` para alumnos ya NO trae
   `zoom_start_url`/`webex_start_url` en el select base (standalone), igual que el
   embed de la sesión. El gerente (`incluirHostUrl`) los sigue recibiendo.
3. **RESUELTO → DGG-82 (ciclo de acceso post-finalización, mig 0245):**
   `zoom-sdk-signature` rechazaba `completada`. Pablo lo reencuadró en un feature:
   al terminar un curso (se emite el cert — auto o por cierre de trámite de
   gerencia) la matrícula pasa a `completada` y conserva acceso N días
   (`cursos.dias_acceso_post`, default 30) para repasar; luego un cron la pasa a
   `vencida`. El guard de la firma SDK quedó alineado a la VENTANA (activa O
   completada-en-ventana), espejo de `private.curso_matriculado`. Ver DGG-82 en
   DECISIONES.md.

- **Fecha / módulo:** 2026-06-14 · F11 encuentros compartidos · mig 0239 +
  campus.ts/listEncuentros · commit `26dc5e3` (fixes ya incluidos en el commit del
  feature). Hardening legacy (ítems 1-2): mig 0244 + campus.ts · commit `7c5c922`.

## E-GG-70 · El partner no veía ni descargaba sus propias constancias (policy RLS con subquery a `movimientos` staff-only) — 2026-06-16

**Contexto (DGG-85 · Fase A).** Los adjuntos de egresos (`movimiento_adjuntos`,
mig 0246) deben poder descargarse por el partner desde su sábana. Las policies
partner — `mov_adj_partner_select` (tabla) y `mov_adj_obj_partner_select`
(storage.objects) — verificaban la pertenencia con un subquery
`EXISTS (SELECT 1 FROM public.movimientos m WHERE … m.partner_id_atribucion = private.current_partner_id())`.

**Causa raíz.** Una `USING`-expr de RLS evaluada por el rol del partner ejecuta ese
subquery **también bajo la RLS de `movimientos`**, que sólo tiene
`movimientos_select_staff USING is_staff()` — sin policy SELECT para partners. Para
un partner el subquery devuelve 0 filas ⇒ el predicado da **false siempre**.
Resultado: el partner NO veía (`fetchAdjuntosMovimiento` → 0 filas pese a
`adjuntos_count>0`) NI descargaba (`createSignedUrl` denegado) sus PROPIAS
constancias. Gerencia funcionaba sólo porque `is_staff()` corta por la staff-policy.
El aislamiento cross-partner SIEMPRE estuvo intacto (A nunca vio lo de B).

**Cómo se encontró.** §6 (agente A, EJERCITAR e2e bajo impersonación real de
partner): `A_ve_propio=0`, `A_sees_movimiento=0`. Los agentes B/C que sólo
revisaron lo estático o probaron el caso *deny* (A no ve a B) lo dieron por OK — la
lección refuerza la premisa §6: **el e2e bajo el rol real es lo que lo cazó**, no la
lectura estática.

**Fix (mig 0249).** Dos helpers SECURITY DEFINER que resuelven la pertenencia
esquivando la RLS de `movimientos`, **sin ampliar** el acceso directo del partner a
esa tabla: `private.partner_owns_movimiento(uuid)` y
`private.partner_owns_adjunto_path(text)`. Ambas policies partner recreadas para
llamarlos. Verificado e2e (rollback): A ve su propio adjunto (1), no ve el ajeno
(0), staff ve ambos (2); helpers own/other = t/f. Live en prod (partner QA): abre el
clip, lista la constancia y la descarga (signed URL 200, la imagen sirve).

**Regla / smell.** Toda policy RLS cuyo `USING` haga subquery a OTRA tabla con RLS
restrictiva queda **silenciosamente vacía** para el rol no privilegiado. Si una
policy depende de leer otra tabla con RLS, envolver el chequeo en un helper
`SECURITY DEFINER` (patrón `current_partner_id`/`is_staff`), nunca inline.

- **Fecha / módulo:** 2026-06-16 · DGG-85 Fase A · adjuntos del partner · mig 0249 ·
  commit `05ceb8e` (el mensaje de ese commit y el comentario original de la mig lo
  rotularon "E-GG-44" por error; el ID correcto es **E-GG-70**).

## E-GG-71 · Un índice ÚNICO de un modelo viejo aborta el modelo nuevo (y no aparece en `pg_constraint`) — 2026-06-16

**Contexto (DGG-86).** Al pasar la rendición del partner de FACTURADO (1 fila por
comprobante) a COBRADO (1 fila por cobranza/imputación), `partner_crear_rendicion`
empezó a insertar varias filas con el mismo `comprobante_id` cuando un comprobante se
cobra en partes dentro del mismo período.

**Causa raíz.** Sobrevivía un índice único del modelo viejo:
`uq_pat_rend_comprobante (rendicion_id, comprobante_id, tipo) WHERE comprobante_id IS NOT NULL`.
Con cobro parcial multi-cobranza en el período → dos filas `(rend, comprobante, 'ingreso')`
→ **`unique_violation`** → la RPC entera aborta y **NO crea la rendición**. Es justo el
caso de cobro parcial (DGG-84), el más común.

**Doble fallo de detección.** (1) Mi chequeo inicial de constraints consultó
`pg_constraint` — y **un `CREATE UNIQUE INDEX` NO aparece ahí**, sólo en `pg_indexes`
(las constraints UNIQUE creadas con `ALTER TABLE ADD CONSTRAINT` sí; los índices únicos
sueltos no). (2) Mi e2e inicial usó **una** cobranza por comprobante **por período**, así
que nunca chocó el índice. Lo cazó el **agente §6 (REVISAR)** ejercitando dos cobranzas
parciales del mismo comprobante en el mismo período — antes del merge.

**Fix (mig 0251).** `DROP INDEX uq_pat_rend_comprobante` + `CREATE UNIQUE INDEX
uq_pat_rend_imputacion (rendicion_id, imputacion_id) WHERE imputacion_id IS NOT NULL` —
la unicidad correcta del modelo cobrado (una atribución por cobranza por rendición). El
único de egresos (`uq_pat_rend_movimiento`) queda igual. Re-e2e OK (2 parciales → 2 líneas,
70k/21k, sin abortar).

**Reglas / smell.** (a) Al cambiar la **cardinalidad** de un modelo (de 1-por-X a
N-por-X), revisar **TODOS** los índices/constraints ÚNICOS de la tabla, no sólo los CHECK.
(b) Para listar la unicidad real consultar **`pg_indexes`** (o `\d tabla`), NO sólo
`pg_constraint`. (c) El e2e debe cubrir la **multiplicidad** (varias filas del mismo
padre en el mismo lote), no un caso 1:1 — si no, los únicos no se ejercitan.

- **Fecha / módulo:** 2026-06-16 · DGG-86 · rendición a cobrado · migs 0250 (cambio) +
  0251 (fix del índice). Hallado en §6 antes del merge (no llegó a producción).

## E-GG-72 · Fecha date-only corrida un día en el portal del partner (`new Date('YYYY-MM-DD')` parsea UTC) — 2026-06-16

**Síntoma.** En el portal del partner, la tabla "Rendiciones" mostraba el período corrido
un día: una rendición `periodo_desde=2026-06-01`/`periodo_hasta=2026-06-30` se veía como
"31 de may de 2026 → 29 de jun de 2026". Gerencia (`RendicionDetailPage`) lo mostraba bien.

**Causa raíz.** `PartnerPortalPage.tsx` tenía un helper LOCAL `fmtDate` que hacía
`new Date(iso).toLocaleDateString('es-AR', …)`. Para un `date` de Postgres ('YYYY-MM-DD'),
`new Date('2026-06-01')` se parsea como **UTC medianoche**; al formatear en AR (UTC-3)
retrocede al día anterior. El repo YA tiene `src/lib/dates.ts` (`parseLocalDate` +
`formatDateShort/Long`) creado para exactamente esto — gerencia lo usa, el portal no.
Afectaba 4 campos date-only del portal (período de rendición + 3 `fecha`).

**Fix.** El `fmtDate` local ahora parsea con `parseLocalDate` (mismo formato, sólo el día
correcto). `SabanaPartner` ya estaba bien (usa `formatDateShort`). `pasaFiltro` compara
strings ISO ('YYYY-MM-DD'), TZ-safe. Sólo display, no toca datos.

**Regla / smell.** NUNCA `new Date(str).toLocaleDateString()` sobre un `date` de Postgres:
usar `parseLocalDate`/`formatDateShort`/`formatDateLong` de `@/lib/dates`, o parsear
'YYYY-MM-DD' a mano. Los `timestamptz` (con hora/TZ) sí van con `new Date()` directo (o
`formatDateTime`); y para mostrar SÓLO la fecha de un `timestamptz` en hora local usar el
nuevo **`formatTimestampDate(ts, 'short'|'long')`** — NO `formatDateShort/Long` (ésos
cortan a 10 chars = fecha UTC y muestran el día siguiente para registros de la tarde-noche AR).

**Sweep completo (Pablo: "auditá a fondo, que no queden cuestiones pendientes") — 2026-06-16.**
Auditoría de TODO `src/` con 6 agentes en paralelo (por grupos de módulos disjuntos),
cruzando cada call-site contra el tipo real de la columna (36 columnas `date` vs 310
`timestamptz` en el schema). Resultado:
- **Bug primario (date-only + `new Date` crudo) — 11 fixes en 9 archivos** (todos a
  `parseLocalDate`, formato preservado): `facturacion/ComprobantesListPage` (export XLS
  comprobantes.fecha), `campus/GestionMatriculasTab` (curso_matriculas.vigencia_hasta),
  `vencimientos/MiniMapaVencimientos` (heatmap) + `vencimientos/VencimientosListPage`
  (export XLS) (fecha_vencimiento), `clientes/AdministracionDetailPage` ×2
  (matricula_rpac_vencimiento), `configuracion/EmisoresPage` (cert ARCA cert_valido_hasta),
  `reportes/generateComprobantesReporteXlsx` + `reportes/generateCtaCteReporteXlsx`
  (celdas XLSX con dateStyle), `portal/PortalHome` ×2 (vencimiento + vigencia_hasta del
  portal cliente). **Ojo XLS/PDF:** SheetJS/ExcelJS serializan el `Date` por componentes
  UTC ⇒ un `new Date(date-only)` exporta el día anterior, igual que en pantalla.
- **Bug secundario (`timestamptz` formateado con `formatDateShort/Long` → un día DESPUÉS
  para registros de tarde-noche) — 5 fixes** vía el nuevo `formatTimestampDate`:
  `servicios/VouchersTab` (expira_at, que se guarda 23:59:59 local ⇒ **siempre** salía un
  día tarde), `servicios/ServicioDetailPage` (precio_audit.created_at),
  `campus/EncuestaTab` ×2 (created_at), `recupero/AccionRecuperoCard` (enviado_at).
- **Ya correcto (confirmado, no se tocó):** Finanzas/Conciliación (`+'T00:00:00'`),
  gerencia rendición + `SabanaPartner` (`@/lib/dates`), PDF fiscal de comprobantes
  (`generateComprobantePdf` usa un `parseLocalDate` local), agenda (los 3 campos date-only
  no se formatean con `new Date` crudo; el único uso en cómputo de recurrencia ya es
  TZ-safe con `T23:59:59`), y todos los `*_at`/`fecha_hora` de webinars/encuentros/exámenes
  (timestamptz legítimos).
- **DUDAS resueltas:** `acceso-externo/AccesoExternoPage` mostraba `fecha_solicitud`/
  `fecha_estimada` que **no existen** en el payload de la edge fn (devuelve
  fecha_inicio/fecha_fin/vence_at) → `Item` retorna null en undefined ⇒ no se muestran, sin
  bug TZ (queda como nota: el seguimiento público no muestra las fechas del trámite porque
  lee campos inexistentes — gap funcional pre-existente, fuera de scope). El ICS cae a
  `vence_at` (timestamptz) → UTC en ICS es estándar, OK.

- **Fecha / módulo:** 2026-06-16 · portal partner · `PartnerPortalPage.tsx` (fmtDate →
  parseLocalDate). Display-only.

## E-GG-73 · El gate de cobranza decía "no tiene cobranza registrada" aun con pago a cuenta (copy hardcodeado, no miraba el saldo) — 2026-06-17

**Síntoma.** (Reportado por Pablo con captura.) Al avanzar un trámite con cobro pendiente,
el confirm decía *"Este trámite no tiene cobranza registrada. Por lo tanto, está impago."*
— pero el caso tenía un **pago a cuenta** (comprobante $410.000, saldo $205.000). La
reacción (advertir) era correcta; el mensaje era falso: no distinguía "sin ninguna
cobranza" de "saldo parcial".

**Causa raíz.** El gate (`useAvanzarTramite.tsx`) decide con el booleano `cobro_pendiente`
(= existe comprobante con `saldo_pendiente>0`), que es TRUE tanto sin pagos como con pago
parcial — **correcto**. El problema era 100% de **copy**: el string estaba hardcodeado y la
fila (`TramiteListItem`) sólo traía el booleano, sin el dato para diferenciar. No era un
error de lectura de datos.

**Fix.** Campo calculado `public.cobro_estado(tramites)` (mig 0255), hermano de
`cobro_pendiente`, mismo universo de comprobantes (propio o vía `solicitudes`; no anulado;
total>0; saldo>0): devuelve `'parcial'` (algún `saldo<total` → pago a cuenta),
`'sin_cobranza'` (todos `saldo=total` → impago sin pagos) o `NULL`. `listTramites` lo trae;
`TramiteListItem` lo tipa; el hook arma el copy según `cobro_estado` en el confirm de avance
(parcial → "tiene un pago a cuenta, queda saldo pendiente" / título "Trámite con saldo
pendiente"; sin pagos → "no tiene ninguna cobranza registrada") y en el toast de cierre
("Completá" vs "Registrá"). e2e datos reales: 410k/205k → `parcial`; 145k/145k → `sin_cobranza`.

**Hallazgos de la auditoría §6 (cerrados en mig 0256):**
- *(A)* `cobro_estado` no revocaba `EXECUTE` de `PUBLIC`/`anon` ni lo concedía a
  `authenticated`, a diferencia de sus hermanas `cobro_pendiente` (0194) y
  `comprobante_pendiente` (0207). RLS ya impedía el leak (anon sin policy en
  comprobantes/solicitudes → ve NULL), pero violaba R3 y dispararía el advisor. Alineado:
  ACL ahora idéntica a las hermanas. (Smell: toda función nueva expuesta a PostgREST debe
  REVOKE PUBLIC/anon + GRANT authenticated en la MISMA mig.)
- *(B)* El backstop de cierre en BD (`trg_tramite_cerrar_exige_cobrado`, mig 0252; vía del
  detail page `CerrarTramiteDialog` → RPC `tracking_cerrar`) mostraba siempre "Registrá la
  cobranza". Ahora el RAISE distingue parcial ("Completá") de sin cobranza ("Registrá"),
  espejando el hook. e2e (rollback): RAISE parcial sobre 00041 → "pago a cuenta … Completá";
  RAISE sin_cobranza sobre 00038 → "no tiene ninguna cobranza … Registrá".

**Regla / smell.** Si el copy de una advertencia afirma un hecho sobre los datos
("no tiene X", "está vacío", "venció"), ese hecho tiene que salir de los datos, no de un
string fijo. Si la fila no trae el dato para diferenciar, falta un campo calculado — no un
texto más prolijo. Prueba en vivo (sesión real de Pablo, sólo-lectura): confirm parcial y
toast sin_cobranza renderizan el copy correcto en `v02ba903`; consola limpia.

**Fecha / módulo:** 2026-06-17 · trámites · migs 0255/0256 + `tramites.ts` +
`useAvanzarTramite.tsx`. Capitaliza DGG-88.

## E-GG-74 · El mail de "Pedir y dejar en revisión" salía vacío (manaxer-v1 con cuerpo visual vacío ignora el `body_html`) — 2026-06-18

**Síntoma.** (Reporte JL.) Al usar "Pedir y dejar en revisión" en el wizard, al cliente le
llegaba el mail "Necesitamos algo más para tu solicitud" **vacío (sólo el logo)** — no decía
qué le faltaba. Y "no se cargaba nada en el portal".

**Causa raíz.** El dispatcher `dispatch-emails` bifurca el render por `layout_version`: para
`manaxer-v1` arma el cuerpo SÓLO desde los campos `titulo_visual`/`kicker`/`cuerpo_html_visual`
e **ignora `body_html`**. La plantilla `solicitud-docs-revision` estaba en `manaxer-v1` con esos
3 campos VACÍOS; el HTML rico con `{{mensaje}}` vivía en `body_html` (código muerto). El
`mensaje` se pasaba bien desde la RPC; se perdía en el render. (Lo de "nada en el portal" es
**por diseño**: esa rama NO abre trámite — el canal es el mail/respuesta; sólo el notif/push
apuntaban a `/portal/solicitudes`, ruta inexistente.)

**Fix.** Mig 0259: poblar los campos visuales del template con el detalle `{{mensaje}}` +
"respondé este correo"; corregir la ruta del notif/push a `/portal`. **Sweep §6:** se encontró
la MISMA falla en `gerencia-notif-generica` (alto tráfico: cierre/reapertura/fan-out/moderación/
trámite-resuelto) → mig 0262 puebla sus campos visuales. (Las otras 35 plantillas manaxer OK.)

**Regla / smell.** Plantilla `manaxer-v1` ⇒ el cuerpo va en `cuerpo_html_visual`, NO en
`body_html` (que el dispatcher ignora). Toda plantilla manaxer con `cuerpo_html_visual` vacío
manda mail vacío.

**Hardening implementado (2026-06-18, edge fn dispatch-emails v12).** (a) **Fallback en el
dispatcher:** si una plantilla `manaxer-v1` renderiza `cuerpo_html_visual` vacío Y existe
`body_html`, cae al render legacy completo (`renderVars(body_html)`) en vez de mandar "sólo
logo". Sólo se reemplaza todo el html (body_html es un documento entero; no se inyecta en el
layout). Verificado: unit test del decisor 5/5 + SQL (0 de 37 templates manaxer disparan el
fallback hoy → cero cambio de comportamiento en los vigentes; es defensa para el futuro). (b)
**Validación en el editor** (`EmailTemplatesPage.handleSave`): bloquea guardar una plantilla con
el cuerpo vacío (sin texto tras quitar tags y sin `<img>`).

**Fecha / módulo:** 2026-06-18 · email · migs 0259 + 0262 (datos de email_templates) +
`solicitud_pedir_docs_revision`.

## E-GG-75 · El pedido de documentación era archivo-only: pedir un DATO trababa al cliente — 2026-06-18

**Síntoma.** (Reporte JL.) Gerencia abrió el trámite y pidió el "número de legajo" en un Pedido
de documentación. El cliente, en el portal, **sólo podía SUBIR un archivo** — no había forma de
responder con texto el dato pedido → quedaba trabado (el botón "Enviar a gerencia" nunca se
habilitaba).

**Causa raíz.** El sistema `tramite_pedidos_doc_items` era archivo-only en las 4 capas (modelo,
RPC, portal, gerencia): un ítem se completaba sólo con `archivo_path`. No existía un campo de
respuesta de texto del cliente.

**Fix (decisión de Pablo: cualquier ítem se responde con texto O archivo).** Mig 0260: columna
`respuesta_texto` + RPC `tramite_pedido_doc_responder_texto_item` (deja el ítem en 'subido',
entra al flujo de aprobación). Frontend `PedidosDocPanel`: input de texto del cliente + render de
la respuesta (la ve gerencia para aprobar) + badge "Respondido" + gating por respuesta (no sólo
archivo). Servicio `responderTextoItem`.

**Hallazgo de seguridad (lo cazó el e2e §6) — mig 0261.** La RPC nueva quedó (a) con `EXECUTE`
para `anon`/PUBLIC (default de `CREATE FUNCTION`; las hermanas sólo lo tienen `authenticated`) y
(b) con el patrón heredado `v_role NOT IN ('gerente')` que con `auth.uid()` NULL evalúa NULL →
el `IF` no dispara → **bypass del guard**. Combinados, un anon con un item_id válido podía
escribir. Fix: REVOKE anon/PUBLIC + GRANT authenticated + guard robusto (`IF v_user_id IS NULL
THEN RAISE` + `COALESCE(v_role,'') <> 'gerente'`). e2e: bloqueo sin-auth ✓ y cross-tenant ✓.

**Deuda latente → CERRADA (mig 0263, sweep preventivo).** Barrido de TODAS las funciones
SECURITY DEFINER con el patrón `role ... NOT IN (...)` sin manejo de NULL → **7 funciones**, todas
NO anon-ejecutables (bypass latente, no explotable). Se endurecieron las 7 con `IF auth.uid() IS
NULL THEN RAISE` + `COALESCE(v_role,'')`: las 5 de pedidos de doc (subir/crear/aprobar/rechazar +
`enviar_revision`) + **`actualizar_gerente`** (gestión de roles — la más sensible) +
`restaurar_formulario_version`. e2e (rollback): no-auth → 7/7 RAISE "No autenticado"; wrong-role
crear → "Solo gerencia"; correct crear → pedido+2 items; actualizar_gerente op→gerente OK. ACL
sigue sólo {authenticated, service_role} (sin anon); 0 overloads (R16).

**Regla / smell.** En plpgsql `SECURITY DEFINER`, `x NOT IN (...)` con `x` NULL devuelve NULL
(el `IF` no entra) → NUNCA confiar sólo en eso para autorizar; abrir con `IF auth.uid() IS NULL
THEN RAISE` y usar `COALESCE`. Y toda función nueva expuesta a PostgREST: REVOKE anon/PUBLIC +
GRANT authenticated en la misma migración (las hermanas lo tenían; la nueva nació con el default).

**Verificación.** §6 (3 agentes REVISAR sin GAP crítico + EJERCITAR e2e con contexto de rol:
responder→subido+trim+subido_por admin; bloqueo sin-auth y cross-tenant) + prueba en vivo (cliente
QA responde "LEGAJO-99887" → "Respondido" + "Enviar a gerencia" habilitado; gerencia ve el dato +
Aprobar/Rechazar; consola limpia; QA limpiado residuo 0).

**Fecha / módulo:** 2026-06-18 · pedidos de documentación · migs 0260+0261 +
`tramitePedidosDoc.ts` + `PedidosDocPanel.tsx`. Capitaliza DGG-89.

---

## E-GG-76 · Saldo a favor: la 1ª versión violaba `chk_imp_destino_xor` (2026-07-01)

**Contexto (DGG-91 / reporte JL #3).** Al anular un comprobante ya pagado (inscripción duplicada)
el pago queda como ingreso sin imputar = crédito. La RPC nueva `imputar_credito_a_comprobante`
(mig 0265) lo aplica a otra deuda insertando en `movimiento_imputaciones`.

**Bug (lo cazó el e2e §6 ANTES de producción).** El INSERT seteaba `administracion_id =
v_comp.administracion_id` **junto con** `comprobante_id`. Pero el destino de una imputación es un
XOR: `chk_imp_destino_xor = (comprobante_id NOT NULL AND administracion_id NULL) OR (comprobante_id
NULL AND administracion_id NOT NULL)`. Setear ambos → violación de check → la RPC fallaba en el
primer uso real. **Fix:** `administracion_id = NULL` cuando el destino es un comprobante.

**Regla / smell.** Antes de insertar en una tabla con constraints XOR de destino, leer
`pg_get_constraintdef` y setear SÓLO la columna del destino elegido. El e2e sintético
(BEGIN/ROLLBACK que ejercita la RPC de verdad) lo encontró en el primer intento; el build limpio
y el smoke SELECT no lo habrían visto (R18).

**Fecha / módulo:** 2026-07-01 · cobranzas · mig 0265. Nunca llegó a producción.

---

## E-GG-77 · CRÍTICO: desimputar un saldo a favor destruía el crédito (2026-07-01)

**Contexto.** `desimputar_cobranza` (botón XCircle en `ComprobanteDetailPage`) limpiaba el
movimiento cuando quedaba en 0 imputaciones + `origen='facturacion'` (cleanup legítimo de una
cobranza registrada por error).

**Bug (lo cazó el agente C de la doble auditoría §6, e2e).** Un CRÉDITO (pago de un comprobante
anulado, `origen='facturacion'`) aplicado a otro comprobante y luego desimputado caía en esa misma
rama: `v_remaining=0 AND origen='facturacion'` → **DELETE del movimiento** → se destruía el crédito
remanente **y** el registro del pago original del comprobante anulado. Pérdida de dato irreversible,
alcanzable con un click. e2e: `credito sobrevive tras desimputar = false`.

**Fix (mig 0266).** Sólo borrar el movimiento si es una cobranza "fresca" del MISMO comprobante:
`AND v_mov.comprobante_id IS NOT DISTINCT FROM v_imp.comprobante_id`. Invariante:
`registrar_cobranza_comprobante` setea `mov.comprobante_id = imp.comprobante_id`; un crédito
aplicado a otro comprobante los tiene DISTINTOS → se conserva y vuelve a quedar disponible.
e2e (post-fix): crédito sobrevive ✓ · B restaurado ✓ · crédito disponible de nuevo ✓ · regresión
(cobranza normal SÍ borra su movimiento) ✓. **Verificado en vivo** (quitar saldo a favor en el
browser → `credito_movimiento_sobrevive=true`, disponible $150.000).

**Regla / smell.** Antes de un `DELETE` de cleanup condicionado por `origen`, verificar que la fila
no sea reutilizable/compartida por otro flujo. `origen='facturacion'` no distingue "pago de este
comprobante" de "crédito aplicado desde otro". El discriminador correcto fue comparar el destino
(`mov.comprobante_id` vs `imp.comprobante_id`).

**Fecha / módulo:** 2026-07-01 · cobranzas · mig 0266.

---

## E-GG-78 · Reversa de un ingreso con crédito ya aplicado (guarda faltante) (2026-07-01)

**Contexto/Bug (agente C §6).** `fz_revertir_movimiento` no tenía guarda para un ingreso cuyo
crédito ya fue aplicado a OTRO comprobante: generaba un contrasiento por el monto **total** del
ingreso (posible descuadre de caja si el crédito estaba parcialmente aplicado) y borraba
silenciosamente la aplicación al comprobante destino.

**Fix (mig 0266).** Bloquear la reversa si `EXISTS` una imputación a un comprobante distinto del
propio: exige desimputar esa aplicación primero (que ahora, por E-GG-77, restaura el crédito sin
destruirlo). e2e: reversa bloqueada ✓.

**Fecha / módulo:** 2026-07-01 · finanzas · mig 0266.

---

## E-GG-79 · CRÍTICO: el link de recuperación de contraseña llegaba roto (doble-escape) (2026-07-01)

**Contexto (DGG-93 / reporte JL #5).** Nuevo flujo de recuperación de contraseña: la edge fn
`enviar-reset-password` genera un link (`admin.generateLink` recovery) y lo encola en `email_queue`
(template `password-reset`, `cta_url='{{reset_url}}'`). El link es una URL de GOTrue con query
params: `…/verify?token=…&type=recovery&redirect_to=…`.

**Bug (lo cazó el agente C de la doble auditoría §6).** `dispatch-emails.buildManaxerHtml` renderiza
`cta_url` con `renderVars` (que llama `escapeHtmlIfNeeded` → `&`→`&amp;`) y **luego** lo mete en el
`href` con `escapeAttr` (que **vuelve** a hacer `&`→`&amp;`). Doble-escape: `&` → `&amp;amp;`.
Verificado en `sent_emails` real: `href="…verify?token=ac39…&amp;amp;type=recovery&amp;amp;redirect_to=…"`.
Al parsear el atributo, el navegador ve `&amp;` (literal) como separador → **se pierden
`type=recovery` y `redirect_to`** → el link NO dispara el recovery. Afecta a **cualquier** `cta_url`
con query params (los demás templates usaban URLs sin `&`, por eso estaba latente).

**Fix (dispatch-emails v13).** Helper `renderVarsRaw` (sustituye variables SIN escapar HTML). Se
usa para (a) `cta_url` — va a un `href`, `escapeAttr` hace el ÚNICO escape correcto de atributo; y
(b) `body_text` — es texto plano, no debe HTML-escaparse nunca. El `cuerpo_html_visual` y demás
campos HTML siguen con `renderVars` (escape correcto para contexto de texto HTML).

**Regla / smell.** Un valor no debe pasar por dos escapes de HTML. Si un `{{var}}` termina dentro
de un atributo (`href`, `src`) o en texto plano, NO usar el render que ya escapa + otro escape
encima. Para URLs en `href`: sustituir crudo + `escapeAttr` una sola vez. Smell: `escapeAttr(renderVars(...))`
sobre algo que puede contener `&`.

**Extras del chunk (defensa en profundidad).** (1) Redirect defensivo en `RoleHomeOrLanding`: si
Supabase Auth cae al Site URL (raíz) por la allow-list en vez de `/restablecer`, se enruta igual.
(2) `enviar-reset-password` v2: cap diario 5/24h por dirección (anti mail-bombing lento, hallazgo
agente A) + regex de email estricto. (3) `RestablecerPage` respeta el mensaje humanizado del
servicio. (4) La sesión de recovery es autoritativa (AuthContext no restaura la guardada si se llegó
por un link de recovery). Efecto conocido/aceptado: si un usuario logueado abre un link de recovery,
queda deslogueado del navegador tras fijar la clave (comportamiento seguro).

**Gotcha operativo (mismo chunk).** Al redeployar `dispatch-emails` con la MCP
`deploy_edge_function`, el parámetro **`verify_jwt` DEFAULTEA a `true`**. `dispatch-emails` es
llamada por `pg_cron` con `Authorization: Bearer <CRON_SECRET>` (NO un JWT) + validación interna →
requiere **`verify_jwt=false`**. El redeploy sin setear el flag lo puso en `true` → la plataforma
rechazó al cron con **401** antes de entrar a la función → el dispatch se frenó ~20 min (sólo estaba
encolado el mail de QA; ningún mail real afectado). Fix: redeploy v14 con `verify_jwt: false`.
**Regla:** al redeployar por MCP una edge fn cron-authed (CRON_SECRET/webhook), pasar SIEMPRE
`verify_jwt: false` explícito (las cron-authed: dispatch-*, *-harvester, arca-*). Las llamadas por
el front con anon key (p. ej. `enviar-reset-password`) sí pueden quedar `verify_jwt: true` (la anon
key es un JWT válido).

**Fecha / módulo:** 2026-07-01 · emails / auth · dispatch-emails v14 + enviar-reset-password v2 +
mig 0268 (template) + frontend. Capitaliza reporte JL #5.

## E-GG-81 · CRÍTICO: cancelar un trámite dejaba deuda fantasma en la cuenta corriente (2026-07-02)

**Síntoma (reporte JL, audio+imágenes).** JL cancela un trámite ya pagado parcialmente (Curso RPAC,
Saveriano). El trámite pasa a "Cancelado", pero en la cta cte el comprobante ($410.000) y su cobranza
($205.000) quedan intactos → al cliente le queda una **deuda** por el saldo, en vez de un **saldo a
favor** por lo ya pagado.

**Causa raíz.** Cambiar el estado de un trámite a `'cancelado'` era un `UPDATE tramites SET estado`
CRUDO, sin tocar el comprobante vinculado. Varios caminos lo hacían y NINGUNO anulaba el comprobante:
(1) kanban/lista (`useAvanzarTramite`), (2) **la página viva de detalle** (`TrackingDetailPage` →
`AgregarLineaDrawer` → RPC `tracking_agregar_linea` con "Cambiar estado = Cancelado"), (3) moderación
de aportes (`tracking_moderar_gestor_avance`). La maquinaria para dejar saldo a favor YA existía
(`anular_comprobante` borra imputaciones y deja el ingreso como crédito; `imputar_credito_a_comprobante`
de JL-3 lo reusa) — sólo faltaba invocarla al cancelar.

**Fix.** Nueva RPC `tramite_cancelar(p_tramite_id, p_anular_comprobante, p_motivo)` (mig 0269,
SECURITY DEFINER): anula el/los comprobante(s) no-fiscales → lo pagado queda como saldo a favor, y
**omite** los fiscales con CAE (requieren nota de crédito; decisión Pablo "avisar y frenar"). El
frontend pregunta al cancelar (decisión Pablo "preguntar al cancelar") vía el hook reusable
`useCancelarTramite` (lo comparten kanban/lista y el botón dedicado "Cancelar trámite" del tracking
detail). `AgregarLineaDrawer` ya no ofrece 'cancelado' en el dropdown. **Backstop BD** (mig 0272):
`tracking_agregar_linea` y `tracking_moderar_gestor_avance` redirigen `estado='cancelado'` a
`tramite_cancelar` — ningún caller (ni directo) deja deuda silenciosa. e2e verificado: comprobante
anulado + trámite cancelado + saldo a favor listado en `listar_creditos_administracion`.

**Fecha / módulo:** 2026-07-02 · finanzas / trámites · migs 0269+0270+0272 + frontend. Capitaliza
reporte JL (audio 2026-07-02). Relacionado con DGG-95, JL-3 (E-GG-77).

## E-GG-82 · Un pago de $205.000 se registraba como $204.999,98 (arrastre de float) (2026-07-02)

**Síntoma (reporte JL).** "El pago fue de $205.000 pero se registró por $204.999,98 (pasó en un par
de pruebas)". El comprobante quedaba con saldo $205.000,02.

**Causa raíz.** El servidor guarda exacto (verificado e2e: `registrar_cobranza_comprobante(205000)`
→ 205000.00). El valor **llegaba ya corrupto desde el navegador**: entró por "Cobrar ahora" (modo
parcial), donde el monto sale de `min(montoParcial, saldo)` y `montoParcial` viene directo del input
`<input type="number" step="0.01">` con `Number(e.target.value)` — un arrastre de float (o el spinner
de step 0.01) producía 204999.98 y se persistía sin sanear.

**Fix.** `round2()` en el borde (`cobranzas.ts`: `registrarCobranza` + `registrarCobranzaEnEmision`),
saneo on-change del input (`CobrarAhoraSection`), y `round(p_monto,2)` + guardia `NOT (p_monto>0)`
(atrapa NaN/NULL) del lado servidor en `registrar_cobranza_comprobante` (migs 0269+0271) — defensa en
profundidad. Dato de test corregido (X-1-36: $204.999,98 → $205.000). **Smell:** todo monto que viaja
del front a una RPC de dinero debe redondearse a centavos en el borde; `Number(input.value)` sin
`round2` es sospechoso.

**Fecha / módulo:** 2026-07-02 · finanzas · migs 0269+0271 + cobranzas.ts + CobrarAhoraSection.

## E-GG-83 · Meta-lección §6: arreglé la página LEGACY antes que la viva (2026-07-02)

**Síntoma.** En la 1ª pasada del fix de E-GG-81, cablée la cascada de cancelación en
`TramiteDetailPage.tsx` (por nombre, parecía el detalle del trámite). La §6 (agente de mapeo de
caminos) reveló que esa página **no se renderiza**: la ruta `/gerencia/tramites/:id` hace
`<Navigate to="/gerencia/trackings/:id">` → la página viva es `TrackingDetailPage` (módulo trackings),
con otro modelo de estados (slugs configurables) y otra vía de cambio de estado. El fix inicial era
inocuo pero estaba en código muerto; el bug real seguía abierto en la página viva.

**Aprendizaje.** Al arreglar una superficie de UI, **confirmar cuál componente se renderiza de verdad**
(seguir los `<Navigate>`/redirects en `App.tsx` y, si se puede, mirar la URL real en el browser) antes
de editar — no asumir por el nombre del archivo. La doble auditoría §6 con un agente dedicado a "mapear
TODOS los caminos" (no sólo revisar el archivo obvio) fue lo que lo detectó. Refuerza regla 15 (diff
legacy↔nueva al redirigir rutas): acá la "nueva" era TrackingDetail y la "legacy" TramiteDetail.

**Fecha / módulo:** 2026-07-02 · proceso / trámites. Capitaliza la 2ª pasada del fix DGG-95.

## E-GG-84 · Portal cliente: "1 nuevo avance" fantasma con todas las gestiones cerradas (2026-07-03)

**Síntoma (reporte JL).** En la home del portal de un cliente aparecía "1 nuevo avance en tus
gestiones" + badge "1 nuevo" en Mis gestiones, aunque TODAS sus gestiones estaban cerradas/resueltas
(ninguna activa). Engañoso: sugiere una gestión nueva/activa cuando no hay.

**Causa raíz.** `cliente_tracking_avances_nuevos_count()` contaba `notificaciones_internas` tipo
'tracking_avance' no-leídas SIN filtrar por estado del trámite. Al cerrar un trámite por kanban se
auto-genera un avance visible "Tu trámite fue resuelto." (mig 0201) → emite la notif → cuenta como
"novedad". Y NUNCA se marca leída: el único punto que la marca es abrir el detalle del trámite
(`PortalGestionDetailPage`), y el cliente no reabre trámites cerrados. El eco del cierre queda como
"novedad" para siempre.

**Fix (mig 0274).** El contador JOINea `tramites` y excluye estados terminales (cerrado/resuelto/
cancelado) → un cliente sin nada activo deja de ver el enganche; la notif sigue en la campanita.
e2e: count Expensas Pagas 1→0; caso activo (abierto/esperando_cliente) sigue contando.

**Bug lateral (R15) resuelto en el mismo fix.** La notif/email guardaba url
`/portal/mis-gestiones/<id>`, ruta que NO existe (la real es `/portal/gestiones/:id`) → el click caía
en ruta muerta. Corregido en `private.tracking_notificar_avance_cliente` + backfill de 37 notifs.

**Fecha / módulo:** 2026-07-03 · portal cliente / notificaciones · mig 0274. Capitaliza reporte JL.

## E-GG-85 · No se podía guardar una nota interna en una solicitud (2026-07-04)

**Síntoma (reporte JL).** En el detalle de una solicitud nueva (RECIBIDA), escribir en
"Observaciones internas" y no poder guardarlo: "no me deja guardar una nota interna".

**Causa raíz.** La textarea de observaciones (`SolicitudDetailPage.tsx`) no tenía acción de
guardado propia. El valor `observ` SÓLO se persistía como efecto lateral de `handleEnRevision`
→ `marcarEnRevision` (RPC `solicitud_marcar_en_revision`), que además cambia el estado a
'en_revision'. Un gerente que quería dejar una nota en una solicitud recibida sin cambiarle el
estado no tenía cómo → "no me deja guardar".

**Fix (mig 0275).** RPC dedicada `solicitud_guardar_observaciones(p_solicitud_id, p_observaciones)`
(SECURITY DEFINER, staff-only) que guarda SÓLO las observaciones (`NULLIF(btrim(...),'')` → trim
+ vacío=NULL) **sin tocar el estado** + botón "Guardar nota" bajo la textarea (deshabilitado si
no hay cambios; oculto si la solicitud está activada/descartada). §6 e2e: staff guarda + trim,
estado sin cambiar (recibida/en_revision/derivada), administrador/partner bloqueado (42501),
inexistente→P0002, sin overloads. Live: nota guardada en la solicitud del reporte (recibida) →
estado intacto, consola limpia.

**Fecha / módulo:** 2026-07-04 · solicitudes · mig 0275. Capitaliza reporte JL.

## E-GG-86 · Saldo a favor invisible en la cuenta corriente (la plata "no figura en ningún lado") (2026-07-04)

**Síntoma (reporte JL).** Comprobante X-00000037 ("Est Sav", $360.000) anulado tras haber sido
pagado: "Se anuló pero el dinero ingresado no figura en ningún lado. En nuestra caja está, pero en
la Cta. Cte. del cliente no lo veo." Pablo pidió auditoría doble a fondo con TODAS las posibilidades
+ emular los asientos en QA, bajo "una sola fuente de verdad y consistencia contable absoluta", sin
romper lo que funciona.

**Causa raíz.** La cuenta corriente (extracto + resumen + portal + reporte) arma el HABER desde
`movimiento_imputaciones` (usado como "libro de cobranzas"). Pero `anular_comprobante` **BORRA
físicamente** las imputaciones del comprobante. El ingreso sobrevive en la caja como crédito
huérfano, pero **ninguna superficie de cta cte lo representaba** → desaparecía. **3 vías** producen
el mismo saldo a favor invisible: (a) anular un comprobante ya pagado, (b) pago a cuenta (imputación
a `administracion_id`), (c) residual de una cobranza parcial. La auditoría §6 (4 agentes + e2e)
encontró además que **6 superficies mostraban 3 números distintos para la misma plata**: caja +$
(real) · cta cte/portal $0 (invisible) · reporte PDF −$ (saldo acreedor fantasma, query divergente
sin join a imputaciones · R15) · analítica lo contaba como cobranza · sábana partner evaporaba la
línea · `listar_creditos` +$ (correcto).

**Blindaje latente (Audit B, no explotado por bajo volumen):** `fz_crear_movimiento_manual` imputaba
a un comprobante **sin chequear saldo ni estado** (#8) e `imputar_credito_a_comprobante` leía el
comprobante destino **sin `FOR UPDATE`** → dos créditos concurrentes al mismo comprobante lo
sobre-aplicaban y el clamp `GREATEST(0, total−Σimp)` del recálculo lo enmascaraba (#9). No existía el
trigger simétrico `Σ(imputaciones por comprobante) ≤ total` (sí el del lado movimiento).

**Fix (mig 0276, opción NO destructiva elegida por Pablo).** No se cambia `anular_comprobante` (el
ingreso sigue quedando como crédito); se lo hace **visible y consistente**:
- `cuenta_corriente_extracto`: 3ª rama HABER "Saldo a favor" (residual `monto − Σimputado_a_comprobante`
  de ingreso vivo `identificado + revertido_at IS NULL`) + `saldo_inicial` que netea el crédito
  previo. Fila con ícono alcancía (violeta) en gerencia y portal.
- `cuenta_corriente_resumen` / `_resumen_global`: nuevo campo `saldo_a_favor` + `saldo_actual`
  neteado (puede ser acreedor; la UI ya interpretaba saldo negativo como "acreedor / a tu favor").
- **Blindaje estructural:** trigger `trg_imp_validar_sum_total` (Σ imputaciones ≤ total) — atrapa de
  raíz #8/#9 y cualquier vía futura + `FOR UPDATE` del comprobante en `imputar_credito` + guarda de
  saldo/estado en `fz_crear_movimiento_manual`.
- **Reporte PDF/XLSX (R15):** `fetchCtaCteData` consume la MISMA RPC del extracto → el PDF == la
  pantalla (antes: DEBE sólo 'autorizado', HABER ingresos brutos → saldo con signo equivocado).
- **UX (pedido Pablo):** anular un comprobante con pago abre un diálogo que advierte "ya tiene $X
  cobrado → queda como saldo a favor del cliente…, el dinero sigue en la caja". `AplicarSaldoAFavorDrawer`
  (JL-3) ya existía; sólo faltaba que el crédito fuera visible.

**`observado`/`compensado` NO se tocan** (criterio contable de Pablo): el compensado se empata con su
nota de crédito de signo contrario que también vive en la cta cte; el observado es deuda real sin
comprobante fiscal. Ambos siguen sumando como deuda.

**§6 e2e (13/13 OK, BEGIN/…/RAISE→rollback).** Caso real Est Sav → `saldo_a_favor=360.000`,
`saldo_actual=−360.000`, `listar_creditos=360.000`, caja intacta (los 3 números coinciden).
Sintético: anular pagado → saldo a favor + CONSISTENCIA (favor=listar=−actual=−extracto); aplicar
crédito a otro comprobante (JL-3); over-impute bloqueado; imputar-a-anulado bloqueado; trigger
Σ≤total bloqueó INSERT directo; pago-a-cuenta permitido; reversión baja el crédito. Sin overloads (R16).

**Addendum (mig 0277, decisiones de Pablo sobre los 2 puntos que quedaron abiertos).**
(1) **Partner — sin cambio de código, verificado e2e.** Pablo: "dejalo como está — si el
dinero aplica a un comprobante en el que no participa el partner, no debería ser parte de su
rendición; si se vuelve a aplicar a uno del que sí participa, vuelve a aparecer." El modelo
atribuye por `movimientos.partner_id_atribucion` (la plata que trajo el partner), y `partner_sabana`
JOINea imputaciones a comprobantes `<> 'anulado'`. e2e: cobranza tagueada al partner → aparece en su
sábana → anular el comprobante la saca → re-aplicar el crédito a otro comprobante la reaparece.
Coincide exactamente con el criterio → no se toca.
(2) **Analítica — corregida (mig 0277).** Pablo: "cobranza debe significar lo mismo en todos lados."
`analitica_cobranzas_mensual` sumaba ingresos brutos (contaba saldos a favor y pagos de comprobantes
anulados como cobranza). Ahora suma `movimiento_imputaciones.monto_imputado` de ingresos vivos
imputados a comprobantes vigentes = misma definición que `total_cobrado` de la cta cte. e2e: la
cobranza cuenta al imputar (+100k), deja de contar al anular el comprobante (vuelve a baseline),
y vuelve a contar al re-aplicar el crédito (+40k).

**Fecha / módulo:** 2026-07-04 · cuenta corriente / finanzas / partners / analítica · migs 0276 + 0277. Capitaliza reporte JL + auditoría doble a fondo (4 agentes) pedida por Pablo.

## E-GG-87 · Cliente duplicado desde formulario público + portal del cliente vacío (2026-07-04)

**Síntoma (reporte JL, 3 capturas = 1 bug).** (A) Se generó un cliente NUEVO "Est Sav." aunque ya
existía "Estudio Save" con el mismo email. (B) El trámite se autoflageó "Posible duplicado". (C) El
cliente entra al portal (estudio.saveriano@gmail.com) y **no ve nada** de su trámite/comprobante.

**Causa raíz (una sola).** Al activar la solicitud del Curso RPAC, la gerencia eligió "crear cliente
nuevo" en vez de "vincular" a "Estudio Save" (02036873, del 02/06, mismo email). `solicitud_activar`,
en la rama `p_crear_cliente_input`, hacía `INSERT INTO administraciones` **sin ninguna guarda de
email/CUIT duplicado** → creó "Est Sav." (2e05726b, 04/07). El match SÍ estaba disponible
(`solicitud_match_cliente` devolvía "Estudio Save" por email) pero el wizard lo mostraba como cartel
ámbar fácil de ignorar y el default para landing era "nuevo". El trámite + comprobante #38 + el saldo
a favor de $360k (E-GG-86) quedaron bajo el duplicado. Y como **`auth.users.email` es único**, el
portal-user del duplicado nunca se creó → el cliente sólo tiene el login del original y no ve lo nuevo.

**Fix.**
- **Reparación (merge de datos, decisión Pablo "fusionar en Estudio Save"):** se movió el footprint
  del duplicado (2 comprobantes, 2 movimientos, 1 trámite, 1 solicitud) al original 02036873, con
  asserts de no-orfandad; el duplicado quedó como tombstone (activo=false, email=NULL, renombrado).
  Ahora "Estudio Save" tiene 4 trámites (incl. RPAC abierto), 5 comprobantes y `saldo_a_favor=360.000`,
  y el cliente lo ve en su portal (su login resuelve a 02036873).
- **Prevención (mig 0278, decisión Pablo "bloqueo duro"):** `solicitud_activar` ahora **rechaza**
  crear un cliente si ya existe uno ACTIVO con el mismo email o CUIT → obliga a vincular. e2e 3/3:
  crear con email existente → bloqueado; crear con email fresco → permitido; vincular → permitido.
- **UI (`PasoCliente`):** ante una coincidencia, deja "vincular" por defecto y muestra el banner como
  confirmación con escape explícito a "cliente nuevo" (que limpia el vínculo). El backstop es la RPC.

**Nota (era el ÚNICO duplicado del sistema):** barrido de emails/CUITs → 0 otros duplicados.

**Fecha / módulo:** 2026-07-04 · solicitudes / clientes / portal · mig 0278 + merge de datos. Capitaliza reporte JL (3 capturas).

## E-GG-88 · Auditoría de seguridad (reels de influencers) — Etapa 1 de blindaje (2026-07-05)

**Origen.** Pablo mandó 2 reels de "seguridad para apps con IA" (captions: RLS, CORS, Security
Headers, Rate limiting, API keys en .env, anti SQL-injection) y pidió asegurar que estamos blindados.
Se auditó cada punto contra base + edge fns + hosting + front (no de memoria).

**Resultado del scorecard.** Sólido en 4/6: **RLS** (0 tablas sin RLS — advisor Supabase; R2),
**secretos** (.env gitignoreado, sólo anon key en el front, service_role sólo en edge fns; R3),
**SQL-injection** (RPCs parametrizadas, 1 solo `EXECUTE format()` seguro; R5), **CORS** (edge fns `*`
es el patrón Supabase; la defensa es JWT+RLS). **2 gaps reales + 1 hallazgo propio:**

1. **Security Headers (gap).** En vivo sólo había HSTS (Vercel). Faltaban X-Frame-Options
   (anti-clickjacking/embed), nosniff, Referrer-Policy. **Fix:** `vercel.json` → headers
   `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`,
   `Referrer-Policy: strict-origin-when-cross-origin`, `X-DNS-Prefetch-Control: off`.
   (CSP queda para Etapa 2 — report-only → medir → bloqueante, porque una CSP mal puesta rompe la app.)
2. **Rate limiting en formularios públicos (gap).** `submit-formulario` logueaba la IP pero no la
   limitaba. **Fix:** rate-limit por IP (máx 12 envíos / 10 min) en la edge fn (v12), fail-open.
3. **Higiene de permisos `anon` (hallazgo propio, mig 0279).** Por el grant por defecto a PUBLIC,
   ~30 funciones SECURITY DEFINER quedaban invocables por `anon`. La mayoría YA rebotaban (guard
   is_staff/tenancy/rol), pero 3 mutaciones de bajo impacto estaban sin guard (vencer matrículas ya
   vencidas, incrementar uso de voucher, webhooks Webex). Se hizo `REVOKE ... FROM PUBLIC` en las
   no-públicas re-otorgando sólo a `authenticated` (gerencia) / `service_role` (webhooks Webex),
   dejando intactas las genuinamente públicas (verificar_certificado, voucher_validar, landing,
   catálogo de forms, webinar, gestoría-por-token). Verificado: anon perdió las no-públicas,
   authenticated/service_role las mantienen, ninguna pública rota.

**Nota (menor, no fixeado aún):** 4 buckets públicos permiten listar sus archivos (enumerar nombres).

**Addendum — Etapa 2: CSP en modo report-only → medir (2026-07-08).** Se agregó la
`Content-Security-Policy` PERO en `Content-Security-Policy-Report-Only` (NO bloquea; sólo reporta), que
es el paso correcto antes de una CSP bloqueante (una mal puesta rompe la app). Infraestructura para MEDIR:
- **mig 0285**: tabla `csp_reports` (staff-read, sin anon) + RPC `csp_report_registrar` (SECURITY DEFINER,
  sólo service_role; UPDATE-first con `hits` + INSERT con cap de 5000 filas distintas anti-bloat).
- **edge fn `csp-report`** (verify_jwt=false): recibe los reportes en ambos formatos (`report-uri`
  `application/csp-report` y `report-to` `reports+json`), los registra vía la RPC. Alcanzable SIN apikey
  (como postea el browser). Strip de query (no guarda tokens de URLs firmadas).
- **vercel.json**: header `Content-Security-Policy-Report-Only` + `Reporting-Endpoints`. Política = mejor
  estimación de la CSP final: `default-src 'self'`; script `'self' blob:`; style `'self' 'unsafe-inline'
  fonts.googleapis`; img `'self' data: blob: [supabase] gestionglobal.ar`; font `'self' data: gstatic`;
  connect `'self' [supabase https + wss]`; frame `'self' youtube`; worker `'self' blob:`; object `'none'`;
  base-uri/form-action/frame-ancestors `'self'`. Deja FUERA adrede Zoom/Webex y el `<script>` inline del
  boot-splash → para que el report-only los mida en vivo.
- **§6 EJERCITAR**: e2e del endpoint (204 sin apikey · dedup hits=2 · strip de query · cap hits=3) + **live
  en producción**: header presente; gerencia y el formulario público cargan normal (report-only NO bloquea);
  el browser reportó la 1ra violación real → `script-src-elem / inline / línea 89` = el script del
  boot-splash (`index.html:88`), aterrizado en `csp_reports`. Fonts/Supabase/wss NO violaron (bien previstos).
  §6 REVISAR: auditoría liviana (self-review) por ser scaffold NO-bloqueante (imposible que rompa prod);
  el riesgo del endpoint público está acotado por RPC service_role + dedup + cap + truncado.
- **Pendiente = Etapa 3 (enforce)**, tras medir unos días con tráfico real (incluye clases en vivo
  Zoom/Webex, que sólo reportan cuando hay una activa): revisar `csp_reports`, resolver el inline del
  boot-splash (hashear con `'sha256-...'` o externalizar a `/boot-splash.js`), agregar los orígenes de
  Zoom/Webex que aparezcan, y recién ahí cambiar el header a `Content-Security-Policy` (bloqueante).

**Fecha / módulo:** 2026-07-05 (Etapa 1) + 2026-07-08 (Etapa 2) · seguridad / hosting / edge fns / permisos ·
migs 0279 + 0285 + vercel.json + submit-formulario v12 + edge fn csp-report. Etapa 2 de 3 (enforce pendiente).
Capitaliza auditoría pedida por Pablo.

## E-GG-89 · El gestor externo no puede abrir los adjuntos del cliente (RLS storage) (2026-07-08)

**Síntoma (reporte JL, PDF + audios).** "gestoría no puede abrir el adjunto" — un PDF (comprobante de
transferencia del certificado de acreditación). El gestor externo ve el nombre del archivo pero no lo
abre. Latente: es la primera vez que JL probó el circuito de gestoría ("lo primero que estaba anotado
que no había probado").

**Causa raíz.** El panel del gestor (`/acceso/:token`) corre como **`anon`** (sin login). Para mostrar
los adjuntos del cliente, `firmarAdjuntoCliente` hacía `supabase.storage.from('form-adjuntos').createSignedUrl(path)`
**del lado cliente**. Pero `createSignedUrl` respeta la RLS de `storage.objects`, y `form-adjuntos`
sólo tiene policy de SELECT para **staff logueado** (`form_adj_select_staff`: `is_staff()`). No hay
policy para `anon` → el `anon` es rechazado → nunca se genera la URL → "no abre". No es regresión de
E-GG-88 (verificado: las 5 RPCs del gestor siguen `anon`-ejecutables; no se tocó ningún bucket).

**Barrido de patrón (pedido de Pablo).** Se auditaron las 24 superficies de storage de la plataforma:
**0 casos de bucket privado servido con `getPublicUrl`**. Flancos menores detectados: 2 lugares firman
al cargar la vista (vencen a la hora — `getSolicitud`, `listAdjuntosPedidosDocDeTramite`) y
`gestoria-adjuntos` no tiene lector (los docs que gerencia reenvía no se re-abren). Mismo circuito.

**Fix (E-GG-89).** Edge function nueva **`gestor-firmar-adjunto`** (`verify_jwt=false`): valida el
token de acceso externo, verifica que el path pertenezca a los `formulario_adjuntos` de ESA solicitud
(candado anti-arbitrario), y firma con `service_role` (que sí bypassa la RLS de storage). El panel la
llama en vez de firmar del lado cliente. **NO se amplió ninguna policy de storage** → no se abre ningún
hueco. §6 e2e (curl contra el edge fn real): token+path válidos → firma y el archivo reportado baja
**HTTP 200**; path ajeno → **403**; token falso → **401**.

**Fecha / módulo:** 2026-07-08 · acceso externo / gestoría / storage · edge fn `gestor-firmar-adjunto` v1 + `accesoExterno.ts`. Capitaliza reporte JL (PDF + 3 audios). Parte 1 de la auditoría integral de gestoría.

## E-GG-90 · Gerencia "no encuentra" el adjunto en el trámite + gestoria-adjuntos sin lector (2026-07-08)

**Síntoma (reporte JL, audio 2).** "voy a nuestro panel y voy al trámite, no lo encuentro. Dice que
hay un adjunto pero no encuentro el documento." Gerencia trabaja desde el detalle del TRÁMITE, pero
el comprobante del cliente sólo se veía en el detalle de la SOLICITUD (otra pantalla).

**Causa raíz.** `TrackingDetailPage` (detalle de trámite) listaba en su sección de adjuntos sólo (a)
los `archivos_urls` de las líneas (`gestor-uploads`, público) y (b) los del flujo PedidoDoc, pero NO
(c) los documentos originales del cliente (`form-adjuntos`) ni (d) los que gerencia reenvió a la
gestoría al derivar (`gestoria-adjuntos`). Además, `gestoria-adjuntos` **no tenía ningún lector** en
toda la app (barrido de E-GG-89): los docs que gerencia reenvía no se podían reabrir en ningún lado.

**Fix (mig 0280 + frontend).** RPC `tramite_docs_cliente(p_tramite_id)` (staff-only) que junta los
`form-adjuntos` (via el submission del trámite) + los `gestoria-adjuntos` (via `solicitud_derivaciones.
adjuntos_jsonb`) y devuelve `{bucket, path, nombre, origen}`. El service `listDocsClienteDeTramite`
los firma con la sesión de staff (las policies `form_adj_select_staff` y `gestoria_adjuntos_gerente_rw`
ya lo permiten; NO se tocó ninguna policy) y el trámite los muestra con badge "Cliente" / "A gestoría".
§6: la RPC devuelve el comprobante reportado ("Transferencia... Carlos A. Líbano") + el de derivación.

**Fecha / módulo:** 2026-07-08 · trackings / gestoría / storage · mig 0280 + `trackings.ts` + `TrackingDetailPage`. Parte 2 (a+b) de la auditoría integral de gestoría.

## E-GG-91 · Circuito gestoría ↔ gerencia ↔ cliente incompleto + saldo a favor en el wizard (2026-07-08)

**Síntoma (reporte JL, PDF + audios).** Cuatro huecos del mismo circuito + finanzas:
(c) el aporte de la gestoría no se ve en el INICIO de gerencia (sólo campanita/trámite);
(d) gerencia no puede ADJUNTAR un archivo al responder el aporte;
(e) falta avisar a la gestoría cuando el cliente completa la documentación pedida;
(f) al cobrar un trámite nuevo desde el wizard, no avisa que el cliente tiene SALDO A FAVOR.

**Fix (parte 3 de la auditoría integral de gestoría).**
- **(c)** `AportesGestoriaWidget` en `GerenciaHome` (mismo patrón que NuevasSolicitudes, tono violeta,
  en vivo). Vacío → no renderiza. mig 0281: `tracking_lineas` a la publicación realtime. §6/live:
  con un aporte pendiente sintético el widget aparece en el inicio ("Gestoría externa · en vivo").
- **(d)** botón "Agregar archivo" en la card de Moderación (sube a `gestor-uploads`, se publica con el
  aporte vía `moderarGestorAvance.archivosUrls`).
- **(e)** el mecanismo ya existía (botón "Avisar a la gestoría" → `derivacion_reavisar_gestoria`,
  regenera el token vencido + emailea · JL-2). Se agregó un BANNER de discoverability en el trámite
  cuando el cliente subió docs de un pedido y el trámite está derivado. **Pieza 2 HECHA (2026-07-08,
  ver addendum abajo):** que el gestor VEA en su panel los docs del "Pedido de Documentación".
- **(f)** en `PasoComprobante` del wizard, si el cliente existente tiene saldo a favor
  (`listar_creditos`), banner "Este cliente tiene $X a favor" + cómo aplicarlo (drawer JL-3).
- **(g) descartado** por Pablo (tiene que ver con la rendición a partners, sin definir aún).

**Lección (validada por el QA en vivo).** El browser test cazó un bug de runtime en E-GG-90 que el
build no ve: `const rpcAny = supabase.rpc as ...` desacopla el `this` del método → rompe en runtime
("reading 'rest'"). Regla ya escrita en `ctaCte.ts`; se repitió. Confirma por qué el QA en browser es
obligatorio y no reemplazable por build+§6.

**Addendum — Pieza 2 de (e): el gestor externo VE los docs del "Pedido de Documentación" (2026-07-08).**
El panel del gestor (`AccesoExternoPage`, entra como `anon` por token) mostraba SÓLO
`formulario_adjuntos` (lo del formulario inicial). Cuando gerencia le pide MÁS documentación al cliente
(`tramite_pedidos_doc` / `_items`, bucket `pedidos-doc-cliente`), esos archivos —justo los que la
gestoría necesita— no aparecían.
- **mig 0282**: `gestor_obtener_info_solicitud` suma la clave `pedidos_doc` (items del trámite con
  `archivo_path` y estado `subido`/`aprobado`; excluye `pendiente`=sin archivo y `rechazado`=invalidado
  por gerencia, que NO debe ofrecerse a un tercero externo). Misma firma → `CREATE OR REPLACE` sin
  overload (R16). **Asimetría deliberada** (confirmada §6): gerencia (`listAdjuntosPedidosDocDeTramite`)
  ve TODOS los items con archivo (incl. rechazado, porque modera); el gestor externo sólo subido/aprobado.
  No es inconsistencia contable — es control de exposición a un externo.
- **edge fn `gestor-firmar-adjunto` v2/v3**: firma también `pedidos-doc-cliente` (candado: el path debe
  pertenecer al trámite del token Y estar subido/aprobado). `.limit(1).maybeSingle()` evita 403
  falso-negativo ante colisión teórica de path.
- **frontend**: sección "Documentación pedida al cliente" en el panel + en el PDF descargable
  (`generateTramitePdf`), para que pantalla y PDF sean consistentes.
- **mig 0283 (blindaje, hallazgo §6):** `REVOKE ALL … FROM anon` sobre `tramite_pedidos_doc(_items)`.
  `anon` conservaba el set COMPLETO de privilegios directos por el default PUBLIC pre-0130 (12 grants);
  no filtraba (RLS sin policy anon), pero era el patrón que E-GG-88/0279 barrió en funciones. El gestor
  las lee sólo vía la RPC SECURITY DEFINER → verificado e2e que sigue devolviendo `pedidos_doc=1`
  post-REVOKE. **Pendiente (flag a Pablo):** barrido sistémico del mismo patrón en OTRAS tablas.
- **mig 0281 (recuperada):** estaba aplicada en la BD pero SIN archivo en el repo (drift R6/R7); se
  recuperó el SQL exacto (`ALTER PUBLICATION … tracking_lineas`).
- **§6**: 3 agentes REVISAR (SEGURO / OK / SIN REGRESIONES) + EJERCITAR e2e (RPC: neg=0/pos=1 + post-REVOKE;
  edge fn HTTP: 200 pedido · 403 cross-trámite · 403 rechazado · 200 regresión form). **Live** (Vercel,
  desktop): el panel muestra la sección con el doc aprobado, URL firmada real de `pedidos-doc-cliente`,
  descarga 200 · 64.7 KB · application/pdf; PDF con los 4 `<h2>` (incl. la sección nueva); consola limpia;
  token QA efímero creado y borrado (residuo 0). **GAP menor documentado (R14):** los tokens
  `recurso_tipo='tramite'` no ven el panel (gate a `'solicitud'`, pre-existente); el flujo real del gestor
  usa siempre `'solicitud'` (`solicitud_derivar_v2`), así que no afecta hoy.

**Fecha / módulo:** 2026-07-08 · gerencia / trackings / solicitudes / finanzas / acceso-externo · migs 0280–0283 + edge fn `gestor-firmar-adjunto` v3. Auditoría integral pedida por Pablo (PDF + 3 audios de JL). Capitaliza E-GG-89/90/91.

## E-GG-92 · Blindaje sistémico: over-grant PUBLIC→anon en TODAS las tablas (2026-07-08)

**Síntoma (hallazgo de la §6 de E-GG-91 pieza 2, ampliado).** Al limpiar el grant de `anon` sobre
`tramite_pedidos_doc(_items)` (mig 0283) se midió que **`anon` tenía el set COMPLETO de privilegios
(SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER) concedido DIRECTAMENTE sobre las ~114 tablas
de `public`** — herencia del default `PUBLIC → anon` de Postgres pre-0130 (el mismo origen que motivó la
regla 6 y el barrido de funciones de E-GG-88 / mig 0279, que tocó funciones pero NO tablas).

**Riesgo.** HOY no filtra nada en las tablas internas: la RLS está activa y no tienen policy que le
aplique a `anon` (sin policy → PostgREST le niega las filas). Pero es un grant vivo latente: si mañana
alguien agrega por error una policy permisiva, o desactiva RLS en una tabla, o se cuela un `USING (true)`,
el dato queda expuesto al público. Defensa en profundidad = que `anon` no tenga el privilegio en primer
lugar, no depender sólo de la RLS.

**Fix (mig 0284).** `REVOKE ALL … FROM anon` en toda tabla `public` con RLS activa que NO tenga NINGUNA
policy aplicable a `anon` (ni directa ni vía rol PUBLIC) → **102 tablas internas**. Loop dinámico +
idempotente (en una BD nueva post-0130, sin el over-grant, es no-op). **NO toca:** (a) las 6 tablas de
flujos públicos donde una policy NOMBRA a `anon` (`formularios`/`servicios`/`categorias_servicio`/
`servicio_vouchers` SELECT + `formulario_submissions`/`formulario_adjuntos` INSERT); (b) las tablas con
policy de rol PUBLIC gateada por `is_staff()`/owner (audit_log, certificado_esquemas, errores_runtime,
notificaciones_internas, encuentro_sesiones_compartidas, vistas_guardadas) — anon no las puede usar igual,
se dejan por cero-riesgo; (c) `authenticated`/`service_role`.

**§6.** Dry-run `BEGIN`/rollback (102 revocadas; los 6 flujos públicos conservan su grant; tramites/
comprobantes sin anon) + e2e como **rol `anon`** (`SET LOCAL role anon`): `formularios`=10 y `servicios`=11
legibles; `tramites`/`comprobantes` → **`insufficient_privilege` (rechazo duro, ya no filtrado a 0 filas)**.
Live: `/formulario/certificado-rpac` carga como anon con 13 campos y sin errores de permiso.

**Lección / pendiente.** El default PUBLIC pre-0130 dejó over-grants en TODA tabla creada antes de 0130;
la regla 6 ya obliga GRANTs explícitos en tablas nuevas. Las policy-true "gateadas por USING" (grupo b)
conservan el grant muerto — un endurecimiento futuro podría estrecharlas a least-privilege, pero es marginal
(la RLS ya protege) y de mayor riesgo. E-GG-88 sigue con la Etapa 2 pendiente (CSP report-only → enforce).

**Fecha / módulo:** 2026-07-08 · seguridad / grants / RLS · mig 0284. Continúa E-GG-88 (0279 funciones) y
E-GG-91/0283 (pedidos_doc). Barrido pedido por Pablo ("sisi") sobre el hallazgo de la §6.

## E-GG-93 · Eventos (webinars→online/presencial/mixto): hallazgos de la §6 (2026-07-08)

Ver **DGG-99** en DECISIONES para el diseño del feature. Acá los 3 hallazgos que cazó la doble
auditoría §6 (3 agentes REVISAR + e2e en BD + prueba en vivo), todos fixeados en el mismo chunk:

1. **CRÍTICO (lógica) — mixto con cupo presencial lleno rechazaba en vez de derivar a online.** En
   `inscribir_a_webinar`, un evento `mixto` donde el inscripto elegía presencial y la sala física ya
   estaba llena tiraba `webinar_sin_cupo_presencial` aunque el evento tuviera Zoom/YouTube — rompía el
   principio "un mixto siempre tiene salida". **Fix (mig 0292):** si mixto+presencial sin cupo → cae a
   online (zoom FCFS → youtube) antes de rechazar. El presencial PURO sigue rechazando (no tiene canal
   online). e2e: mixto 2°→youtube · presencial puro 2°→rechaza.
2. **CRÍTICO (seguridad, línea E-GG-88/92) — funciones nuevas con `anon` EXECUTE heredado.**
   `crear_webinar`, `webinar_marcar_asistencia` (staff-only) e `inscribir_a_webinar` (interna: la usan
   el trigger SECURITY DEFINER / la edge fn submit-formulario service_role / el portal authenticated)
   tenían el grant `EXECUTE` a `anon` del default PUBLIC pre-0130 (`REVOKE FROM PUBLIC` no lo saca).
   Runtime-safe (rebotan por `is_staff()` / tenancy guard), pero se limpió: **`REVOKE EXECUTE … FROM
   anon`** en las 3 (mig 0292). Lección repetida: TODA función nueva staff/interna necesita `REVOKE
   FROM anon` explícito, no sólo `FROM PUBLIC`.
3. **R7 (drift) — 4 migraciones aplicadas sin archivo en el repo.** Las migs 0287/0288/0289/0290 se
   aplicaron vía `apply_migration` (MCP) pero olvidé escribir el `.sql` en `supabase/migrations/` →
   el repo no reproducía el schema en un entorno fresco. Se recuperó el SQL exacto de
   `supabase_migrations.schema_migrations` y se commitearon los 4 archivos. **Smell (repetido de 0281):
   cada `apply_migration` debe ir acompañado de su Write del archivo en el repo, en el mismo paso.**

**Prueba en vivo (Vercel, sesión gerente):** lista de Eventos con badge Presencial+tipo+lugar; detalle
con ModalidadCard/ArancelCard y Zoom oculto en presencial; página de acceso `/webinar/:token` de un
presencial mostrando lugar + "Cómo llegar" (mapa) + countdown, SIN botón de Zoom; sin errores de consola.
Los eventos ONLINE existentes: comportamiento idéntico (modalidad default 'online').

**Addendum (mismo día, pedido Pablo "no dejar nada pendiente").**
- **Landing:** la card de la home ("Capacitaciones gratuitas") seguía siendo webinar-only y no reflejaba
  los encuentros presenciales. Se cambió a "Capacitaciones y encuentros" (copy: online y presencial),
  CTA → `/eventos` (ruta nueva, alias de `/webinars` que se mantiene). La página de inscripción ya
  muestra por evento: banner/flyer + modalidad + lugar + arancel (fase 3).
- **Banner/flyer (consulta Pablo):** ya existía — `webinars.banner_url` (card "Banner" del detalle) se
  muestra arriba del formulario en `/eventos` y `/portal/webinars` (ambos usan `WebinarIdentidad`).
  Verificado por RPC (`webinar_inscripcion_activa` devuelve banner_url + modalidad + ubicación + arancel).
- **Limpieza:** borrado `listProspectos`/`ProspectoListItem` (código muerto tras la reescritura); **R20**
  cerrado en `submit-formulario` v13 (safeStorageKey inline NFKD; verificado: "Inscripción Ñoño.pdf" →
  "Inscripcion_Nono.pdf").
- **Re-auditoría consolidada:** 7 funciones del feature SECURITY DEFINER, `anon` sólo en la pública
  `webinar_inscripcion_activa`, staff/internas con anon revocado; 0 overloads (R16); RLS activa en las 5
  tablas; canal CHECK con 'presencial'. Todos los archivos de migración (0286-0292) en el repo (sin drift).

**Fecha / módulo:** 2026-07-08 · eventos / webinars / landing / seguridad · migs 0286–0292 + edge fns
webinar-acceso v5 + submit-formulario v13. Doble auditoría §6 del paquete Eventos pedido por Pablo.

## E-GG-94 · Refinamientos "Eventos" (banco disertantes + flyer + vigencia presencial + copy sweep): hallazgos de la doble auditoría §6

Chunk de refinamientos pedido por Pablo sobre DGG-99 (ver **DGG-100** en `DECISIONES.md`):
banco reutilizable de disertantes (foto+CV+bio), flyer 1080×1350 al costado del
formulario, vigencia presencial que cierra al inicio, copy sweep webinar→evento,
form slug 'webinarios'→'eventos'. La **doble auditoría §6 (3 agentes + e2e en BD)**
encontró y fixeó, en el mismo chunk, 5 bugs — 2 críticos:

1. **CRÍTICO (seguridad, línea E-GG-88/92 otra vez) — `public.disertantes` con `anon`
   full-grant heredado.** La tabla nueva (mig 0293) se creó con `GRANT … TO
   authenticated`, pero como el proyecto es **pre-0130** el `CREATE TABLE` ya había
   concedido TODO a `PUBLIC` (que incluye `anon`) → `anon` quedó con
   SELECT/INSERT/UPDATE/DELETE. RLS la tapaba (única policy `FOR ALL TO
   authenticated`), pero es la sobre-exposición exacta que el sweep 0284 (E-GG-92)
   vino a erradicar. **Fix:** `REVOKE ALL … FROM anon, PUBLIC` (mig 0297). Verificado
   e2e: `role_table_grants` de anon = ninguno. **Lección (3ª vez): toda `CREATE TABLE`
   pre-0130 necesita `REVOKE FROM anon` explícito además del `GRANT TO authenticated`
   — el grant no revierte el default. Agregar al checklist de cierre de migración.**

2. **CRÍTICO (pérdida de datos) — `webinar_duplicar` (mig 0224) no copiaba las columnas
   nuevas.** Al agregar `flyer_url` (0293) y, antes, toda la data de Eventos de DGG-99
   (`modalidad`, `tipo`, `ubicacion_*`, `cupo_presencial`, `es_arancelado`,
   `arancel_monto`, `arancel_nota`), nadie actualizó el `INSERT … SELECT` de la RPC de
   duplicado. Duplicar un evento **presencial arancelado con flyer daba un online
   gratuito sin lugar ni flyer, en silencio**. El botón "Duplicar evento" está wired y
   visible en la lista. **Fix:** mig 0300 agrega las 12 columnas al `INSERT/SELECT`
   (misma firma → `CREATE OR REPLACE`, R16). Verificado e2e (BEGIN/rollback, contexto
   gerente): la copia preserva flyer+banner+modalidad+tipo+arancel+ubicación+cupo+
   docentes y queda `publicado=false`. **Lección (R14 aplicada a RPCs de copia):
   cuando se agrega una columna persistida a una entidad, revisar TODA RPC que la
   INSERT/SELECT en bloque — duplicar/importar/snapshot — no sólo el alta.**

3. **Menor — `canal='presencial'` se renderizaba como "YouTube".** El tipo
   `InscriptoConCanal.canal` era `'zoom' | 'youtube'` (heredado de la fase online); un
   inscripto presencial (canal `'presencial'`, válido desde DGG-99 fase 3/4) caía al
   `else` del render y mostraba el ícono/label de YouTube en la grilla de inscriptos.
   **Fix:** ampliar el union a `… | 'presencial'` (4 sitios en `webinars.ts`) + rama
   `MapPin`/"Presencial" en el render (`WebinarDetailPage`).

4. **Menor (engaña al cliente) — card "Otros próximos eventos" del portal mostraba
   "GRATUITO" hardcodeado.** `WebinarAvailCard` tenía el kicker literal; la RPC
   `cliente_webinars_listar` no traía el arancel en `disponibles`. Un evento arancelado
   se anunciaba gratis. **Fix:** mig 0299 agrega `es_arancelado`+`arancel_monto` a
   `disponibles` (misma firma, `CREATE OR REPLACE`) + kicker condicional
   ("ARANCELADO · $X" / "GRATUITO").

5. **Menor (hardening) — `tg_disertantes_updated_at` sin `search_path`.** Advisor de
   Supabase "Function Search Path Mutable". Sólo hace `NEW.updated_at:=now()` (riesgo
   nulo), pero el estándar del repo es pinnearlo. **Fix:** `SET search_path = ''` (mig
   0298) + re-`REVOKE` de PUBLIC (el `CREATE OR REPLACE` re-concede).

**Copy sweep — 12 strings user-facing "webinar" sin migrar** (Agentes B+C): se
detectaron con 3 métodos independientes (grep dirigido + sweep por-línea + barrido
full-tree). Clúster: onboarding tour (gerencia + portal), landing card, WebinarsListPage
(subtítulo + loading), h1 de error público, toasts push del portal, certificados,
label de op del wizard, tab histórico del cliente. Todos corregidos. Se dejó SIN tocar
(legítimo): la opción de **tipo** `<option value="webinar">Webinar</option>`, rutas
(`/webinars`, `/webinar/:token`), nombres de tabla/columna/RPC, y el label de la casilla
de email `webinar@gestionglobal.ar` (**DUDA para Pablo**: la dirección real es `webinar@`,
renombrar sólo el label a "Eventos" podría confundir).

**Método que lo encontró:** la premisa §5 (doble auditoría **+ ejercitar en BD**). Los 2
críticos NO los agarra un build limpio ni un smoke SELECT: el over-grant sólo se ve
mirando `role_table_grants`, y la pérdida de datos de `webinar_duplicar` sólo se ve
ejecutando la RPC y comparando la copia contra el original (e2e con rollback). Sin la
premisa, ambos llegaban a producción.

**Fecha / módulo:** 2026-07-09 · eventos / disertantes / seguridad / portal · migs
0293–0300. Doble auditoría §6 (3 agentes + e2e BD) del chunk de refinamientos.

---

## E-GG-95 · Emisión por lote de certificados de evento: el render del PDF se cuelga en la pestaña de fondo (rAF pausado)

**Contexto (DGG-100 Etapa B):** al emitir certificados de un evento, el browser del
gerente renderiza cada PDF (React `CertificadoPremium` → `html-to-image` → `jsPDF`)
antes de subirlo al bucket y mailarlo. La emisión es un **loop secuencial** por
asistente.

**Síntoma (cazado por la QA en vivo):** al tocar "Emitir y enviar a asistentes", la
barra quedaba en "Emitiendo… 0/N" y algún cert fallaba con `El certificado no se
renderizó en el DOM`. Se reproducía de forma fiable cuando la pestaña **no estaba en
foco** durante el lote.

**Causa raíz:** el poll que esperaba a que React montara el nodo y a que las imágenes
del esquema cargaran usaba **`requestAnimationFrame`**. En una pestaña en segundo plano
Chrome **pausa por completo los callbacks de rAF** (no los throttlea: los congela).
Con la pestaña oculta, el render nunca avanzaba → deadline → error. El caso normal
(una descarga suelta con la pestaña visible) nunca lo mostró; sólo apareció con el
loop de lote, durante el cual el gerente puede cambiar de pestaña.

**Fix (commit `2f5aeb3`):**
1. `src/modules/campus/lib/generateCertificadoPdf.ts` — reemplazar TODO el polling y
   los delays de `requestAnimationFrame` por **`setTimeout`** (se throttlea a ~1s en
   background pero **no se pausa**), con deadline holgado (3s→10s) + reintento único
   de `toPng`.
2. `emitir_certificados_evento` (mig 0305) — el `RETURN` final ahora devuelve **todos**
   los certs del evento con `pdf_storage_path IS NULL` (nuevos + los que quedaron sin
   PDF por un fallo previo), para que volver a tocar "Emitir y enviar" **reintente los
   pendientes** en vez de saltarlos por el dedup `NOT EXISTS`.

**Verificación e2e (prod, cliente QA + prospecto QA):** con la pestaña visible, el lote
completó render→upload→mail para ambos (PDFs de 963 KB / 975 KB en el bucket
`certificados`, `application/pdf`; edge fn `send-certificado-email` 200; `enviado_email_at`
seteado). El re-click levantó el prospecto que había quedado pendiente.

**Lección:** cualquier trabajo que dependa de layout/paint dentro de un loop largo
(render offscreen, captura a canvas, medición de DOM) **no debe apoyarse en `rAF`**:
en background se congela. Usar `setTimeout`. Y toda operación por lote que pueda fallar
parcialmente debe poder **reintentar los pendientes** de forma idempotente.

**Fecha / módulo:** 2026-07-09 · campus / eventos / render PDF · commit 2f5aeb3 + mig 0305.

---

## E-GG-96 · Grilla de Inscriptos/Asistencia de gerencia vacía: join embebido a columna inexistente (`administraciones.razon_social`)

**Síntoma (cazado por la QA en vivo de Etapa B):** en la página de un evento con
inscriptos reales, las pestañas **Inscriptos (0)** y **Asistencia** mostraban
"Todavía no hay inscriptos para pasar lista" pese a que la BD tenía 2 inscriptos con
`asistio=true` (el RPC de emisión SÍ los veía y emitía sus certs). Como el ícono de
descarga/reenvío de cert (CertCell) vive en esa grilla, el bug **bloqueaba B5**.

**Causa raíz (R8/E43 — naming híbrido de tabla pre-existente):** `listInscriptos`
(`src/services/api/webinars.ts`) hacía el join embebido PostgREST
`administraciones:administracion_id(razon_social)`, pero la tabla `administraciones`
**no tiene `razon_social`** — su columna de nombre es **`nombre`** (`razon_social`
existe sólo en `arca_emisores`/`comprobantes`). PostgREST valida las columnas del
recurso embebido contra el schema cache → devolvía **400 `column
administraciones_1.razon_social does not exist` (42703)** → `listInscriptos` fallaba
y la UI caía al estado vacío (sin toast). Bug **pre-existente desde la Fase 4** de
DGG-99: nunca se había visto la grilla con un inscripto que tuviera `administracion_id`.

**Fix (E-GG-96):** `razon_social` → `nombre` en `listInscriptos` (3 sitios: select,
cast, mapeo). Verificado con fetch PostgREST crudo (token gerente): `razon_social` →
400; `nombre` → 200 con las 2 filas (`{nombre:"QA Cert Test"}` para el cliente, `null`
para el prospecto).

**Barrido de regresión (§6 Agente B):** cero otros usos vivos de
`administraciones.razon_social` en `src/`; todos los `razon_social` restantes son de
`arca_emisores`/`comprobantes`, tablas que sí la tienen.

**Hardenings §6 del mismo chunk (preventivos, no bugs manifestados):**
- **Dedup idempotente (mig 0306):** el dedup de `emitir_certificados_evento` era sólo
  `NOT EXISTS` + `disabled` del botón. Dos emisiones concurrentes podían duplicar el
  cert (y el email) del mismo asistente. Se agregaron **índices únicos parciales**
  `uq_cert_evento_cliente (webinar_id, alumno_profile_id)` y `uq_cert_evento_prospecto
  (webinar_id, prospecto_id)` (sólo `webinar_id NOT NULL`, para no tocar certs de
  curso) + `ON CONFLICT DO NOTHING` en el loop. Verificado e2e: el índice rechaza el
  duplicado y el ON CONFLICT lo vuelve no-op sin error.
- **Match CertCell por id (no email):** el ícono de cert por asistente se indexaba por
  `payload_snapshot.email`; dos inscriptos con el mismo email colapsaban al mismo cert.
  Se cambió a match por `alumno_profile_id`/`prospecto_id` (se expuso `profile_id` en
  `listInscriptos`), con email sólo como fallback.

**Lección (R8/E43 recapitulada):** antes de un join embebido PostgREST
`tabla:fk(col)` sobre una tabla pre-existente, verificar `col` con
`information_schema.columns` — el 400 sale como grilla vacía sin pista. Y una grilla
que sólo se probó sin cierto tipo de fila (acá, inscripto con `administracion_id`)
puede esconder el bug por meses (R14/R15: probar la grilla con datos reales de cada
tipo).

**Fecha / módulo:** 2026-07-09 · eventos / gerencia / naming · fix en `webinars.ts` +
mig 0306. Cazado por la QA en vivo mandada por §5 (no lo agarra build ni smoke SELECT).

---

## E-GG-97 · Barrido sistémico del over-grant a `anon` (cierre del linaje E-GG-88/89/90/91/92)

**Contexto:** PROJECT_STATUS tenía flageado "barrido sistémico del over-grant a anon en
OTRAS tablas" (deuda de los E-GG-88/92). Pre-0130, `CREATE TABLE public.*` concede el set
completo (SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER) a anon por default; la
RLS tapa el acceso real, pero el grant es la sobre-exposición.

**Auditoría (2026-07-09):** 18 tablas/vistas tenían privilegios de anon. Triaje:
- **5 vistas** (`cajas_con_saldo`, `vw_comprobantes_para_avisar`, `vw_agenda_unificada`,
  `vw_administracion_webinars`, `vw_accesos_externos_aperturas`) — TODAS `security_invoker`
  → anon ya no leía los datos subyacentes (test: `permission denied for table cajas`). El
  grant sobraba igual.
- **7 tablas internas** (`audit_log`, `certificado_esquemas`, `csp_reports`,
  `encuentro_sesiones_compartidas`, `errores_runtime`, `notificaciones_internas`,
  `vistas_guardadas`) — 0 uso directo en el front, o gerencia-only, o mediadas por RPC (la
  verificación PÚBLICA de cert usa la RPC `verificar_certificado` SECURITY DEFINER, NO lee
  `certificado_esquemas` directo).
- **6 tablas de flujo público** (`formularios`, `formulario_submissions`,
  `formulario_adjuntos`, `servicios`, `categorias_servicio`, `servicio_vouchers`) — anon SÍ
  las necesita, pero sólo con un privilegio (el que su policy RLS define: SELECT o INSERT).

**Fix (mig 0308):** `REVOKE ALL … FROM anon` en las 12 internas; en las 6 públicas
`REVOKE ALL` + `GRANT <mínimo>` (SELECT para render/catálogo, INSERT para submit/upload).
Como los grants eran explícitos por rol (anon/authenticated/service_role separados, NO vía
PUBLIC), revocar anon NO tocó a authenticated/service_role (gerencia/cliente intactos).

**Verificación e2e (rol anon puro, sólo apikey sin bearer):** público OK (`formularios`,
`servicios`, `categorias_servicio` → 200 con filas); interno BLOQUEADO (`audit_log`,
`cajas_con_saldo`, `certificado_esquemas` → 401). `authenticated`/`service_role` conservan
6/6 grants. Post-barrido la superficie anon queda: formularios(SELECT),
formulario_submissions(INSERT), formulario_adjuntos(INSERT), servicios(SELECT),
categorias_servicio(SELECT), servicio_vouchers(SELECT) — y nada más.

**Lección (reforzada):** toda `CREATE TABLE` pre-0130 necesita `REVOKE FROM anon` explícito
(el `GRANT TO authenticated` no revierte el default). Ahora la superficie anon es un
allow-list mínimo y auditable. Chequeo de regresión futuro:
`SELECT table_name FROM information_schema.role_table_grants WHERE grantee='anon' AND
table_schema='public'` no debe crecer sin justificación de flujo público.

**Fecha / módulo:** 2026-07-09 · seguridad / RLS-grants · mig 0308. Cierre del flag de
PROJECT_STATUS pedido por Pablo ("cerrá todo, incluso lo postergado").

---

## E-GG-98 · Ficha del cliente mostraba un saldo distinto al de la cuenta corriente (reporte JL, 2026-07-09)

**Síntoma (JL, con capturas):** para "Saveriano Lucia", la ficha (Clientes → Cta corriente)
mostraba SALDO ACTUAL **$410.000**, pero Facturación → Cuenta corriente del MISMO cliente
mostraba **$205.000** (el correcto). Inconsistencia contable entre superficies.

**Causa raíz:** `AdministracionDetailPage.tsx` (TabCtaCte) tomaba `rows[0].saldo` del array
del extracto. El extracto viene **ASC** (más viejo primero) y ya filtra `saldo_inicial`, así
que `rows[0]` es el **primer movimiento** (saldo tras el 1er cargo = $410k), NO el saldo
actual (última fila = $205k). El mismo bug **ya se había arreglado en el portal**
(`PortalCtaCtePage` usa `rows[último]`, con comentario que lo documenta) pero **no se propagó
a la ficha de gerencia** — regresión de paridad (R14/R15). Bonus: la cajita "Cobranzas" sumaba
las filas `saldo_favor` como si fueran cobranzas → inflaba (Estudio Save: $1.634.000 vs
$774.000 reales).

**Fix:** la ficha ahora consume `cuenta_corriente_resumen` (la MISMA RPC que Facturación) para
saldo_actual/total_facturado/total_cobrado/saldo_a_favor; el extracto queda SÓLO para la tabla
de movimientos, nunca para calcular subtotales. **Fuente única** → imposible que vuelvan a
diferir. **Live-verificado** con gerente QA efímero: la ficha ahora muestra $205.000 = igual
que Facturación. **Lección: ninguna superficie recalcula el saldo desde el array del extracto;
todas usan la RPC resumen.** Blast radius barrido: sólo la ficha estaba mal (portal ok,
Facturación ok).

**Fecha / módulo:** 2026-07-09 · facturación / cta cte · `AdministracionDetailPage`, commit b248354.

---

## E-GG-99 · Submission huérfana → duplicación de clientes + datos no propagados + trámite invisible (raíz sistémica, reporte JL)

**Síntomas (JL):** (a) "se crearon 3 cuentas de Lucía" (1 persona con 5 administraciones por
usar mails distintos); (b) "los datos que carga el cliente no aparecen en la ficha" (responsable,
padre, madre, dirección = "Sin asignar", en TODOS los clientes); (c) el cliente no ve su trámite
abierto en el portal.

**Causa raíz (UNA rompe las tres):** `submit-formulario` insertaba la submission SIEMPRE con
`administracion_id NULL` (0/24). De ahí: `sync_submission_a_administracion` short-circuita en
`IF administracion_id IS NULL RETURN` (nunca propaga datos), y `crear_tramite_desde_submission_auto`
deja `solicitudes.cliente_id NULL` (el trámite nace huérfano → cliente-fantasma nuevo + invisible
en el portal del cliente logueado). Además el sync sólo mapeaba 7 campos (faltaban responsable/
dni/dirección/whatsapp), y `solicitud_activar` (path público) tampoco copiaba esos campos.

**Fix (verificado e2e BEGIN/rollback):**
- `submit-formulario` v10: si es cliente logueado (origen_canal='cliente' + JWT), liga la
  submission a SU administración por **identidad (JWT)**, no por el email tipeado → dispara el
  sync + liga el trámite. e2e: propaga padre/madre/cuit/tel + `solicitudes.cliente_id` = admin.
- mig 0310: `sync_submission_a_administracion` extendido a los 12 campos (responsable_nombre/
  apellido/dni, dirección armada de calle+nro+piso+depto, whatsapp).
- mig 0312: trigger AFTER INSERT en `tramites` que backfillea la ficha desde la submission
  ligada (COALESCE) → cubre el **path público** (activación de submission sin admin_id).
- mig 0311: índice único parcial sobre CUIT normalizado en admins activos → **un CUIT = una
  cuenta activa** (decisión Pablo), backstop sistémico contra duplicar por "misma persona,
  otro email" en cualquier vía. (dups viejos de Lucía tienen cuit NULL → excluidos; "prevenir
  nuevos, no tocar viejos".)

**Lección: toda vía de ingest debe resolver la identidad del cliente logueado por JWT (no por
el email del form), y el CUIT es la clave de dedup, no el email.** Follow-ups anotados (no
bloqueantes): inputs del wizard para editar responsable/padre/madre a mano (R14); RPC de fusión
para consolidar dups existentes; cerrar pedidos_doc huérfanos al cancelar trámite.

**Fecha / módulo:** 2026-07-09 · formularios / clientes / identidad · submit-formulario v10 +
migs 0310/0311/0312. Verificado e2e.

---

## E-GG-100 · Mail de "pedido de documentación" al email equivocado → el cliente no ve/actúa su trámite (JL puntos 1/5)

**Síntoma (JL, reiterado):** el cliente recibe el mail "Subir documentación" con link al portal,
entra, y ve **"No encontramos este trámite"** — el trámite abierto no aparece.

**Causa raíz:** `tramite_pedido_doc_crear` mandaba el mail a `tramites.solicitante_email` (texto
libre capturado en el alta), que puede diferir del email de **login** de la administración dueña
del trámite. Con la duplicación de cuentas (E-GG-99), TRM-2026-00071 vive bajo el login
`luciafotos4` pero el solicitante_email era `luciafotos` → Lucía recibe el mail en `luciafotos`,
entra con esa sesión, y el portal (que filtra por `current_administracion_id`) correctamente no
ve un trámite de otra cuenta. La notif interna y el push YA iban bien (por administracion_id);
sólo el mail estaba desacoplado.

**Fix (mig 0309):** el mail se dirige al email de **login real** de la administración dueña
(`profiles`→`auth.users` por administracion_id); fallback a solicitante_email. e2e con el caso
real: TRM-2026-00071 pasa de `luciafotos` → `luciafotos4` (la cuenta que sí ve el trámite). Con
E-GG-99, los trámites nuevos quedan bajo la cuenta correcta → el mail y la sesión coinciden de raíz.

**Fecha / módulo:** 2026-07-09 · trámites / mails · mig 0309. Verificado e2e con datos reales.

---

## E-GG-101 · Un cliente dado de baja seguía pudiendo loguearse y ver TODO su portal (Gap 1)

**Síntoma:** al dar de baja un cliente (`estado='baja'`, `activo=false`), su usuario de
portal seguía entrando y viendo comprobantes, trámites, cuenta corriente, etc. Latente hoy
(0 víctimas) pero abierto de par en par para el lanzamiento con 1000 clientes.

**Causa raíz:** ninguna capa miraba el estado del cliente. Login (`signInWithPassword`) sólo
valida credenciales; el guard de ruta sólo chequea rol; y **las 16 tablas del cliente cuelgan
de `private.current_administracion_id()`**, que devolvía el `administracion_id` del profile sin
gatear por `activo`/`estado`. `archiveAdministracion` era un `UPDATE` directo que no tocaba los
`profiles`. Confirmado por 2 análisis independientes (estático + barrido RLS en vivo: las 16
policies filtran sólo por `administracion_id`, ninguna por estado) + e2e real.

**Fix (mig 0318):** gatear el helper en una línea → `current_administracion_id()` devuelve NULL
si `p.activo=false` **o** `a.activo=false` **o** `estado='baja'`. Como todo (policies + 
`assert_administracion_access`) cuelga de él, el baja'd client pasa a ver 0 filas en todo el
portal. `SECURITY DEFINER` ⇒ sin recursión al leer `administraciones`. Baja/reactivar pasan a
RPC transaccional que además (des)habilita los `profiles`; el front hace `signOut` de un
administrador con `profile.activo=false` y muestra "tu acceso fue dado de baja" (no el portal
fantasma vacío) + botón Reactivar. e2e (rollback): cliente activo intacto, baja→NULL + profile
deshabilitado, reactivar→vuelve; 0 admins activos bloqueados por error.

**Fecha / módulo:** 2026-07-10 · seguridad / RLS / auth · mig 0318. Verificado e2e.

---

## E-GG-102 · Mails de trámite al `solicitante_email` en 5 sitios más (blast radius de E-GG-100)

**Síntoma:** el mismo síntoma de E-GG-100 (el cliente recibe el aviso en otra casilla y no ve el
trámite en el portal), pero repetido en TODO el circuito de trámites, no sólo en el pedido de docs.

**Causa raíz:** el 0309 arregló SÓLO `tramite_pedido_doc_crear`. La auditoría §6 (agente A)
encontró 5 sitios más que resolvían el destinatario del cliente como `solicitante_email` (o
`administraciones.email` de la ficha) en vez del email de **login**: `tramite_pedido_doc_enviar_revision`
(CRÍTICO, acción del portal), `tracking_notificar_avance_cliente` (CRÍTICO, emisor central de
avances+cierre+resuelto), `tramite_avisar_cancelacion`, `tracking_reabrir` (usaba
`administraciones.email`), y la rama recordatorio de `tracking_linea_on_insert`.

**Fix (mig 0319):** helper único `public.admin_login_email(administracion_id)` (mata el drift de
inlinear el join en cada caller) con prioridad login → `solicitante_email` → `administraciones.email`,
aplicado a los 5 sitios. e2e (rollback): con `solicitante_email` forzado a otra casilla, el fan-out
central Y `avisar_cancelacion` encolan al LOGIN; helper correcto para los 5 admins; R16 sin overloads.
Trámites sin admin-portal / personas sin cuenta caen al `solicitante_email` (correcto por diseño).

**Fecha / módulo:** 2026-07-10 · trámites / mails · mig 0319. Verificado e2e.

---

## E-GG-103 · KPIs del portal de comprobantes en $0 al filtrar (hermano de E-GG-43, R19)

**Síntoma:** en "Mis comprobantes" del portal, si el cliente filtraba Cobranza="Pagado", los KPIs
"Pendiente" y "Vencido" pasaban a **$0** aunque tuviera deuda real (igual que "Resueltos: 0" del
E-GG-43, pero con plata).

**Causa raíz:** `PortalComprobantesPage` pasaba estado/cobranza/período/búsqueda al backend
(`.eq()` encadenado en el service) y calculaba los KPIs financieros sobre `rows`, que ya venía
parcial. El grep transversal de E-GG-43 no lo cubrió porque acá el filtro no era un booleano sino
parámetros que la capa de servicio traducía a `.eq()`.

**Fix (R19):** traer el universo completo de la administración (es de UN cliente → acotado), KPIs
sobre el crudo, filtros en memoria con `useMemo`. Frontend-only.

**Fecha / módulo:** 2026-07-10 · portal / facturación · `PortalComprobantesPage.tsx`.

---

## E-GG-104 · Inscribirse a un evento desde el portal chocaba 23505 si ya eras prospecto

**Síntoma:** un cliente que ya figuraba como prospecto de un evento (por el form público, mismo
email) y luego se inscribía desde el portal recibía un error confuso ("ya existe un registro").

**Causa raíz:** `cliente_webinar_inscribirme` chequeaba idempotencia por `administracion_id`, pero
la clave única es `(webinar_id, email_snapshot)`. La fila del prospecto (admin NULL) no matcheaba
el chequeo → el INSERT chocaba `webinar_inscriptos_unique_email` (23505).

**Fix (mig 0320+0320b):** `ON CONFLICT (webinar_id, email_snapshot) DO UPDATE` adopta la fila del
prospecto (fija administracion_id+profile_id, **limpia prospecto_id** para respetar el XOR de
identidad) → idempotencia real + cubre la carrera de doble submit. El e2e cazó un bug propio (no
limpiaba `prospecto_id`, violaba `webinar_inscriptos_identidad_xor`) antes de producción. Además,
mensajes humanos por constraint en `errors.ts`.

**Fecha / módulo:** 2026-07-10 · eventos / inscripción · mig 0320/0320b. Verificado e2e.

---

## E-GG-105 · REGRESIÓN: activar una inscripción con CUIT en el formulario rompía toda la activación

**Síntoma (reporte JL, nueva tanda):** al activar una inscripción (RPAC/curso) desde el wizard de
activación, el proceso cortaba con **"Se detuvo el proceso: Alta del cliente + apertura del trámite"**
y el error `new row for relation "administraciones" violates check constraint "administraciones_cuit_check"`.
"Antes funcionaba" → clásica regresión.

**Causa raíz (migs 0310 y 0312, propias):** los triggers `sync_submission_a_administracion` (0310) y
`backfill_admin_desde_tramite_submission` (0312) —agregados para propagar los datos del formulario a
la administración— tomaban el CUIT de la submission con sólo `trim()`, **sin normalizar**, y hacían
`cuit = COALESCE(cuit, v_cuit)`. Cuando el solicitante cargaba el CUIT CON GUIONES en el form público
(ej. `30-64788883-2`), lo escribían tal cual → viola el check `administraciones_cuit_check (^\d{11}$)`.
Y como el **backfill dispara AL CREAR EL TRÁMITE dentro de `solicitud_activar`**, la violación abortaba
toda la RPC de activación. Antes de 0310/0312 no se backfilleaba el CUIT → no ocurría.

**Fix (mig 0322) en dos capas:**
1. **Normalizar** el CUIT a 11 dígitos (`regexp_replace(...,'[^0-9]','')`, basura → NULL) y el DNI a
   7-8 dígitos, en AMBOS triggers, antes de escribir.
2. **Best-effort:** el `UPDATE` de backfill/sync va envuelto en `EXCEPTION WHEN OTHERS THEN NULL` — un
   dato del formulario NUNCA debe romper el flujo padre (la creación de la submission o el trámite).
   Esto además blinda contra cualquier futura violación de check/unique (ej. el índice `uq_admin_dni_activo`
   de 0321) desde estos triggers de propagación.

**Frontend (reporte JL, mismo circuito):** el wizard de activación ahora (B) **pre-llena el CUIT** que
cargó el solicitante en el form (normalizado a dígitos), en vez de dejarlo vacío; y (C) usa **Consumidor
Final** como condición IVA por defecto cuando el formulario no la provee (antes Monotributo).

**Verificación:** e2e (rollback) del trigger (submission con `30-64788883-2` ya no rompe, guarda
`30647888832`; DNI `12.345.678`→`12345678`; CUIT basura→NULL) + **e2e end-to-end de `solicitud_activar`**:
crea cliente + trámite sin error, CUIT backfilleado normalizado.

**Lección:** todo trigger de propagación que escriba en una tabla con CHECK/UNIQUE debe (a) normalizar
al formato que exige el constraint y (b) ser best-effort (no romper el statement padre). Emparienta con
R17 (triggers y RLS) — acá el riesgo no era permisos sino un check de formato.

**Fecha / módulo:** 2026-07-10 · solicitudes / activación · mig 0322 + wizard. Regresión de 0310/0312.

**Barrido integral de regresión (migs 0306–0322, §6 · 3 agentes + e2e):** a raíz de esta regresión
se auditó TODA la ventana buscando el mismo patrón y vecinos. Resultado — **verificado LIMPIO:** las 5
funciones de mail reescritas en 0319 (side-effects idénticos, fan-out intacto), el gate de tenant de
0318 (sólo excluye baja; todo alta crea `activo=true/estado='activo'`), el índice DNI de 0321 (sólo lo
escriben los 2 triggers, ya best-effort), sin overloads (R16, 0 filas). **Hallazgos:**
- **#1 (regresión real, mig 0323):** `administracion_reactivar` (0318) podía tirar un 23505 crudo del
  índice `uq_admin_cuit_activo` al reactivar un cliente si ya existía otro activo con el mismo CUIT
  (reingreso "crear cuenta nueva"). Fix: guard que detecta el gemelo activo y avisa con mensaje humano.
- **#2 (blindaje, mig 0323):** trigger BEFORE en `administraciones` que normaliza `cuit`→11 dígitos y
  `responsable_dni`→dígitos. Cierra de raíz la familia E-GG-105 para CUALQUIER path (incl. el INSERT
  crudo latente de `solicitud_activar`/0278).
- **#8 (follow-up inerte):** `fusionar_administraciones` (0313) no reasigna 4 tablas de config per-admin
  (`patrones_conciliacion`, `recupero_config`, `vencimientos_config`, `tabulador_precios`) — todas con
  0 filas hoy, así que no orfana nada; agregar los 4 `UPDATE` si empiezan a usarse per-admin.

## E-GG-106 · Botón "Siguiente" que GUARDA/EMITE sin querer (reconciliación React) — 2026-07-12
**Reporte JL (docx2 #3):** al editar un cliente para cargar la matrícula, el drawer llega al paso 3
(Contacto) y al hacer "Siguiente" para ir al paso 4 "se guarda y se cierra". **Causa raíz (reproducida
en vivo + instrumentada con un listener de `submit`):** en los drawers multi-paso, "Siguiente" y el
botón submit final (`Guardar`/`Emitir`/`Registrar`) ocupan la MISMA posición del condicional
`{!isLast ? <Siguiente> : <Submit form="x-form">}`, así que React **reusa el mismo nodo `<button>`**.
Al cliquear "Siguiente" en el PENÚLTIMO paso, `onClick={next}` hace `setStep` → `isLast` pasa a true →
React muta ese mismo botón en el submit (le agrega `form="x-form"`) ANTES de que el browser ejecute la
acción por defecto del click → **submitea el form**. El listener capturó `submitter="Guardar",
form="admin-form"`. Por eso SÓLO ocurría en el penúltimo paso. **Latente/pre-existente**, no lo
introdujo ningún cambio reciente; afloró al editar un cliente completo (validación pasa → guarda).
**Sistémico:** el mismo patrón estaba en 4 drawers, 2 financieros (`ComprobanteFormDrawer` "Emitir",
`RegistrarCobranzaDrawer` "Registrar" → riesgo de emitir/cobrar sin querer). **Fix:** (a) `Button.tsx`
default `type="button"` (red global; también arregló la fragilidad de `EmisoresPage:809`); (b) `key`
distinta (`wiz-next`/`wiz-submit`) en el par condicional de los 4 drawers → React ya no reusa el nodo,
no puede mutarlo a submit. Verificado en vivo: "Siguiente" avanza al paso 4, `Guardar` sigue guardando
(1 solo submit). **Lección/regla:** en un condicional que alterna entre un botón de navegación y uno de
submit en la misma posición, SIEMPRE `key` distinta + `type="button"` explícito en el de navegación.

## E-GG-107 · Aviso mudo tras rechazar documentación (docs en tandas) — 2026-07-12
**Reporte JL (docx2 #5):** cuando a un cliente se le piden 2 constancias y no las envía juntas, o cuando
se le rechaza un item y lo re-sube, gerencia no se re-entera. **Causa raíz:** `tramite_pedido_doc_
rechazar_item` marcaba el item 'rechazado' pero NO limpiaba `tramite_pedidos_doc.enviado_para_revision_at`
(drift de la mig 0130 (e)). El botón "Enviar a gerencia" del portal exige `enviado_para_revision_at IS
NULL`; con el flag seteado, tras corregir y re-subir, el cliente no podía re-enviar → aviso mudo. **Fix
(mig 0325):** al rechazar un item, reabrir el pedido (`enviado_para_revision_at = NULL`). Además (#4, mig
0327) el widget de docs pendientes del Inicio keyea por item `subido`, así que la subida parcial/en
tandas aparece aunque el cliente aún no apriete "Enviar". e2e verificado (item rechazado + flag limpio).

## E-GG-111 · FUGA: el mail de recordatorio al cliente filtraba el email del gestor + notas internas
**Reporte JL (Doc wave 6 · P8-A):** el mail "TRACKING RECORDATORIO" que recibe el CLIENTE mostraba
"Envío a sector de gestoría — destinatario: adm.global.laplata@gmail.com". **Causa raíz:**
`tracking_linea_on_insert()` disparaba `encolar_email('tracking-recordatorio', v_to_email=login del
cliente, ..., 'descripcion', NEW.descripcion)` para CUALQUIER línea con `alerta_en > now()`, IGNORANDO
`visible_cliente`. La derivación (solicitud_derivar_v2/v3) crea una línea INTERNA (visible_cliente=false)
con alarma futura de seguimiento y descripción que embebe el email del gestor + las Observaciones
internas → el cliente recibía ambos. **Materializado en producción** (email_queue 2026-07-11/13). Mismo
trigger filtraba una "nota interna del equipo" si el gerente le ponía "alerta futura". **Fix (mig 0337):**
`AND NEW.visible_cliente = true` en la rama de recordatorio. Se preserva el recordatorio legítimo (línea
client-visible con alarma futura sigue avisando). e2e: derivación interna → 0 mails al cliente; línea
visible con alarma → 1 mail. Forward-only (los mails ya enviados son históricos).

## E-GG-112 · Cta.Cte del portal ocultaba movimientos con fecha futura → desincronizada del inicio
**Reporte JL (P5-B):** un pago con fecha 14/07 (futura) se reflejaba en el saldo del inicio del portal
pero NO en la Cta.Cte que ve el cliente. **Causa raíz:** `cliente_ctacte_extracto` capaba el extracto con
`v_hasta := COALESCE(p_hasta, CURRENT_DATE)`; un movimiento con fecha futura quedaba excluido, pero
`cliente_deuda_neta` (saldo del inicio) baja sin filtro de fecha al imputarse. **Fix (mig 0338):**
`v_hasta := COALESCE(p_hasta, 'infinity')` — sólo aplica cuando el portal/ficha no pasan tope; para fechas
pasadas/actuales 'infinity' >= la fecha, así el resultado es idéntico. e2e: pago futuro → abono visible +
saldo final reconcilia con la deuda del inicio. **Adyacente:** el saldo del portal derivaba de la última
fila de un extracto recortado a 1 año, así que un comprobante impago de +12 meses mostraba "cuenta saldada
$0" — se corrigió en `cobranzas.ts` conservando el `saldo_inicial` como fila "Saldo de períodos anteriores"
(monto 0, saldo = balance de arranque) en vez de descartarlo.

## E-GG-113 · Sobrepago no tenía destino: no se podía dejar saldo a favor en la cobranza
**Reporte JL (P10-A):** el cliente transfirió $85.000 y debía $75.000; no había forma de registrar los
$10.000 a favor. **Causa raíz:** `registrar_cobranza_comprobante` bloqueaba incondicionalmente
`p_monto > saldo` e imputaba el monto completo → nunca dejaba residual (la infra de crédito ya existía,
pero esa vía era inalcanzable). **Fix (mig 0339, R16 DROP+CREATE):** 9º param `p_permitir_excedente
boolean DEFAULT false`; con excedente, la transferencia entra completa a la caja pero se imputa sólo el
saldo → residual = saldo a favor automático. Default false → todos los callers actuales byte-idénticos
(fat-finger sigue dando error). Frontend: checkbox "El cliente pagó de más → saldo a favor" en el drawer
de cobranza. e2e: sin flag bloquea; con flag comprobante pagado + $10.000 a favor; 0 overloads.

## E-GG-114 · Campos del formulario que no llegaban a la ficha del cliente
**Reporte JL (P6-B) + barrido:** el N° de matrícula (y más) no se cargaba en el detalle del cliente.
**Causa raíz:** mismatch de claves form↔trigger. `certificado-rpac` guarda la matrícula bajo `matricula`
pero los triggers leían sólo `matricula_rpac`. Además: `cuit_persona_juridica` (una jurídica quedaba SIN
CUIT), `representante_legal_nombre/dni`, `condicion_iva` (relevante para emitir), `domicilio_fiscal`,
`localidad/provincia/codigo_postal` — ninguno se persistía. **Fix (mig 0340):** fallbacks COALESCE en los
DOS triggers (backfill sobre tramites + sync sobre la submission), + condicion_iva/domicilio_fiscal en el
INSERT de `solicitud_activar`, + backfill de lo ya activado. Aditivo/idempotente (nunca pisa valor
cargado). e2e: 7/7 campos persisten desde una submission de prueba.

## E-GG-115 · Movimientos ordenaban por UUID aleatorio, no por hora de carga
**Reporte JL (P6-A) + barrido:** en Cajas/Cta.Cte el último movimiento del día no quedaba arriba. **Causa
raíz:** `fz_listar_movimientos` ordenaba `fecha DESC, id DESC` donde `id` es un UUID v4 aleatorio → orden
intra-día arbitrario, aunque existe `created_at`. Mismo patrón en `listar_creditos_administracion`
(`ORDER BY fecha DESC` sin desempate). **Fix (mig 0341):** agregar `created_at DESC` al ORDER BY (con
SELECT explícito de las 20 columnas del RETURNS TABLE, respetando el orden exacto). e2e: columnas
alineadas + orden por created_at.

## E-GG-116 · Feature: "Con Deuda" en la lista + widget de pagos informados en el Inicio
**Reporte JL (P7-A/P5-A):** no había forma de ver de un vistazo qué cliente adeuda, ni aviso de pagos
informados en el Inicio. **Fix (mig 0342 + frontend):** RPC batched `administraciones_con_deuda()` (deuda
NETA, misma fórmula que `cuenta_corriente_morosos` → consistente con la ficha) → chip "Con Deuda" en la
lista de trámites; `PagosInformadosWidget` (tono ámbar, realtime) en el Inicio + `ALTER PUBLICATION` para
que `pagos_reportados` refresque en vivo. e2e: `administraciones_con_deuda` = morosos.

## E-GG-117 / E-GG-118 · UX del portal de documentación (P6-C / P9-A)
**Reporte JL:** (P6-C) si el cliente sólo adjunta el archivo sin escribir texto, "no lo deja enviar";
(P9-A) los dos botones "Enviar" confunden. **Causa raíz:** NO era bug funcional (adjunto-sin-texto SÍ se
envía, verificado en prod). El input de texto residual seguía visible tras subir el archivo (confundía), y
el "Enviar" por-ítem compartía verbo con "Enviar a gerencia". **Fix (frontend):** ocultar el input de texto
cuando el ítem ya está satisfecho por adjunto (estado 'subido' + archivo_path); relabel "Enviar" →
"Enviar dato". Cero cambio de lógica/RPC.

## Barrido de consistencia contable (detectado, NO reportado por JL) · pendiente-decisión
El barrido §6 encontró que las 4 superficies de saldo (inicio portal / cta.cte portal / cta.cte gerencia /
ficha) usan horizontes de fecha y neteo distintos → el MISMO cliente puede mostrar hasta 4 números en
casos borde. Se corrigieron los bugs CONCRETOS que el cliente ve (fecha futura E-GG-112, +12 meses cuenta
saldada, sobrepago E-GG-113). La **unificación canónica** (una sola función de saldo para todas las
superficies) se difirió a una pasada dedicada por decisión de Pablo (toca lecturas ya probadas en más
lugares; merece su propio §6 + live sin apurar la salida al mercado). GAP documentado.

## E-GG-119 · REGRESIÓN: `anon` recuperó EXECUTE sobre `registrar_cobranza_comprobante` + guard falla-abierto (idéntico a E-GG-109b)
**Detección:** auditoría adversarial del diff de wave 6 (agente de revisión de regresiones), NO reportado por
JL. **Causa raíz (misma que [E-GG-109b], mig 0336):** la mig 0339 reescribió
`registrar_cobranza_comprobante` con `DROP FUNCTION` + `CREATE FUNCTION`, y la 0342 creó
`administraciones_con_deuda` nueva. El schema `public` tiene `ALTER DEFAULT PRIVILEGES` que auto-otorga
EXECUTE a `anon`/PUBLIC en toda función nueva → ambas quedaron ejecutables por `anon` con la anon-key
pública. Ambas migraciones sólo hicieron `REVOKE … FROM PUBLIC`, que **NO** saca el grant explícito de
`anon` (hay que nombrar `anon` explícito). **Agravante (por qué era crítico, no "postura"):** el backstop
de ambas era `IF NOT private.is_staff()`, que **falla-abierto** para anon —
`auth.uid()=NULL → is_staff()=NULL → NOT NULL = NULL → el IF no dispara el RAISE/RETURN`. Verificado en
vivo: `private.is_staff()` sin auth devuelve NULL, y un `PERFORM registrar_cobranza_comprobante(...)` sin
JWT **pasaba el guard** (antes del fix). Como ambas son SECURITY DEFINER (bypassa RLS), un caller anónimo
con un comprobante_id+caja_id conocidos podría escribir un asiento contable (único writer contable) y
enumerar el set de administraciones morosas. **Fix (mig 0343, doble, patrón 0336):** (1) guard
`private.is_staff() IS NOT TRUE` (rebota NULL/anon además de false) — defensa en profundidad safe-by-default
ante futuros DROP+CREATE; (2) `REVOKE ALL … FROM PUBLIC, anon` + `GRANT … TO authenticated, service_role`.
**Verificación e2e (BEGIN/RAISE-rollback):** anon → SQLSTATE 42501 "Solo gerencia…" (bloqueado); staff →
default 400/400/saldo 600 y excedente 700/imput 600/saldo 0/a-favor 100 (writer intacto). R16 smoke = 0
overloads. **Lección grabada:** en este proyecto `REVOKE … FROM PUBLIC` **nunca** alcanza para sacar a
`anon` (por el `ALTER DEFAULT PRIVILEGES`) → **siempre** `FROM PUBLIC, anon`; y `IF NOT is_staff()`
falla-abierto para anon → **siempre** `IS NOT TRUE`. Todo `DROP+CREATE` de una función staff-only debe
re-aplicar ambos en la misma migración. (Ver [E-GG-109b].)

## E-GG-120 · Portal Inicio mostraba DEUDA BRUTA (no neteaba el saldo a favor) → inconsistente con la Cta.Cte.
**Detección:** unificación canónica de saldo (DGG-108), capitalizando el GAP de consistencia documentado en
wave 6. **Síntoma (ya visto por JL, comentario en `AdministracionDetailPage.tsx`):** un cliente con un
comprobante impago de $410.000 y un crédito/saldo a favor de $205.000 (p.ej. de una anulación) mostraba
**"$410.000 a regularizar" en el Inicio del portal** pero **"$205.000" en la Cta.Cte./ficha/gerencia**.
**Causa raíz:** de las 4 superficies de saldo, la única desalineada era el Portal Inicio, que usaba
`cliente_deuda_neta` devolviendo `Σ saldo_pendiente` (DEUDA BRUTA) **sin restar el crédito**; las otras 3 ya
netean (`cuenta_corriente_extracto`/`_resumen`). Además la gerencia-módulo cortaba el saldo en 31/12 del año
en curso (excluía comprobantes futuros del año próximo, divergiendo de portal/ficha que son all-time), y
`cliente_deuda_neta` no excluía `borrador`. **Canon definido:** `saldo_neto = Σ saldo_pendiente(comprobantes
vivos) − Σ créditos_residuales(ingresos no imputados)`. En el caso NORMAL (toda cobranza imputada completa)
el crédito es 0 → **neto == bruto → ningún número cambia**; sólo se corrige cuando hay saldo a favor real.
**Fix (mig 0344 + frontend):** (1) NUEVO helper canónico único `administracion_credito_disponible(uuid)`
(guard staff-o-dueño → 0 si no autorizado, sin filtrar a terceros); (2) `cliente_deuda_neta.total` =
`GREATEST(0, bruto − helper)` + excluye borrador; (3) `administraciones_con_deuda` y `cuenta_corriente_morosos`
usan el helper (refactor idempotente, mismos números, una sola fuente de verdad); (4) frontend gerencia-módulo
(`CtaCteDetailPage`): KPI "Saldo actual" = `deuda_total − saldo_a_favor` (all-time neto, ya expuestos por
`cuenta_corriente_resumen`) en vez del `saldo_actual` acotado por fecha → los KPIs "en período" y el ledger
siguen respetando el filtro. **Verificación e2e (BEGIN/RAISE-rollback):** clientes reales sin crédito
(Saveriano 100.000 / Pagas 75.000) **idénticos a antes**; escenario sintético con crédito (410k impago + 205k
no imputado) → `cliente_deuda_neta` = `cuenta_corriente_resumen(deuda_total−saldo_favor)` = `morosos` =
`cuenta_corriente_extracto` = **$205.000 en las 4 superficies** (antes el Inicio decía $410.000). R16 = 0
overloads; helper anon=false. **Lección:** el crédito/saldo-a-favor tenía 3 definiciones inline idénticas;
ahora hay UNA (`administracion_credito_disponible`). Toda superficie nueva de saldo debe consumir el helper y
mostrar el NETO. (Ver [feedback consistencia contable].)

**Addendum (revisión adversarial de 0344 → mig 0345 + frontend).** La doble auditoría §6 (3 agentes,
todo en BD con rollback) confirmó las 4 superficies convergiendo y destapó adyacencias de severidad baja,
todas cerradas: **(U2)** el KPI "Saldo actual" de la gerencia-módulo (all-time) no cuadraba con el ledger
(rango hasta 31/dic) si había un comprobante del año próximo → `defaultHasta` ampliado a fin del año
siguiente. **(U3, mig 0345/E-GG-120b)** `kpis_dashboard_global` (KPI "Deuda total" del Inicio de gerencia)
usaba universo `estado='autorizado'`, más angosto que el canon → alineado a `NOT IN ('anulado','borrador')`
(latente: 0 cambio de dato hoy, e2e home=175.000 intacto). **(U4)** la LISTA de cta.cte de gerencia
(`cuenta_corriente_resumen_global`) exponía `deuda_total` BRUTA → el frontend (`getResumenGlobal`) ahora
netea `GREATEST(0, deuda_total − saldo_a_favor)` en un solo lugar (columna+filtros+orden+KPI). **Moderación**
(atajo pedir-doc): blindado contra pedido duplicado si el paso 'interno' falla y se reintenta
(`pedidoCreadoRef`). **Asimetrías ACEPTADAS (no bugs):** (a) el Portal Inicio y la lista pisan el saldo a 0
en caso acreedor (widget de "deuda a regularizar"; el crédito se muestra por separado) — el detalle sí
muestra el acreedor negativo; (b) `cliente_deuda_neta` netea el total pero los counts siguen a nivel
comprobante (la banner del portal ya usa `total>0`, no se muestran). **Follow-up documentado:** el `cobrado`
de `kpis_dashboard_global` usa `m.estado<>'anulado'` en vez de `='identificado'` (métrica de período, no
saldo). Verificación e2e final: KPI home = morosos = lista neta = **$175.000**; chip "Con Deuda" = 2 admins;
R16=0, R17=0.

## WAVE 7 · Blindaje integral (auditoría exhaustiva de 8 circuitos) — E-GG-121..126

Origen: Pablo — "cada vez que JL revisa encuentra 10 cosas; blindar TODOS los circuitos,
única fuente de verdad, 100% de certeza sobre cada rol". Se corrió un workflow de 8 agentes
(landing/forms, portal, gerencia, gestor, partner, storage, contable, emails), cada uno
generando hipótesis por rol/operación y verificando en BD (rollback). Doble §6 adversarial.

### E-GG-121 · (pág.5 JL) El campo de "dato" del pedido de docs desaparecía al subir el adjunto
Regresión de [E-GG-117]: se ocultaba el input de texto cuando el ítem tenía archivo, pero un
pedido puede necesitar archivo Y dato (ej: subí el DNI y escribí el legajo). El cliente que
subía primero el archivo ya no podía cargar el dato. Fix (PedidosDocPanel): el input queda
disponible mientras el ítem no esté 'aprobado' (responder_texto_item no pisa archivo_path,
coexisten).

### E-GG-122 · (pág.4 JL) El extracto de Cta.Cte ordenaba lo más viejo arriba
Las Cajas ya mostraban lo último arriba (E-GG-115) pero el extracto del cliente (portal + ficha
+ gerencia) seguía ASC. Fix: invertir la PRESENTACIÓN (PortalCtaCtePage/AdministracionDetailPage/
ExtractoTable) — lo más reciente arriba; el saldo por fila (acumulado) y el saldoActual no
cambian (siguen calculándose sobre el orden cronológico).

### E-GG-123 · CRÍTICA · `private.is_staff()` falla-abierto para anon (sistémico) + fuga de mail del gestor
CAUSA RAÍZ: is_staff() = get_user_role() IN (...) devolvía NULL para anon (auth.uid()=NULL). Decenas
de RPC usan `IF NOT is_staff() THEN RAISE` que con NULL NO dispara → un ANÓNIMO con la anon-key podía
(confirmado e2e): leer los datos financieros de TODOS los clientes (cuenta_corriente_resumen_global),
CERRAR y REABRIR cualquier trámite (tracking_cerrar/reabrir). Fix de mayor palanca (mig 0346):
`is_staff() = COALESCE(get_user_role() IN ('gerente','operador'), false)` → nunca NULL, cierra TODOS
los call-sites `IF NOT is_staff()` de una vez (estrictamente más seguro). + defensa en profundidad:
REVOKE anon en resumen_global/resumen/tracking_cerrar/reabrir + REVOKE INSERT anon en
formulario_submissions/adjuntos (el alta pública va por el edge service_role; el INSERT directo
bypasseaba validación+rate-limit y permitía envenenar la ficha ajena). FUGA de email (lo que JL vio
en "otros mails", pág.2): solicitud_derivar insertaba la línea "Envío a sector de gestoría —
destinatario: <mail del gestor>" con visible_cliente=TRUE → se filtraba al cliente. [E-GG-111] tapó
sólo el recordatorio; ésta es OTRA ruta. Fix: visible_cliente=false + backfill. e2e: is_staff()_anon=
false; tracking_cerrar anon→42501; staff intacto; anon_exec revocado.

### E-GG-124 · Partner (sábana $0 tras cerrar convenio), fusión (huérfanos), ARCA rota, flujo de caja (revertidos)
mig 0347: (a) partner_sabana resolvía el convenio con `pc.activo` → tras cerrar/renovar el convenio,
TODA la historia del partner quedaba 0%; fix: resolver por rango de fechas (el que regía a esa fecha).
(b) fusionar_administraciones no movía pagos_reportados (pago del cliente imposible de conciliar),
profiles (el usuario seguía logueando contra una admin en baja) ni patrones_conciliacion; fix: se
agregan al fan-out. (c) arca_emisor_default/set_default referenciaban `public.is_staff()` (inexistente)
→ RPC ROTAS; fix: private.is_staff(). (d) fz_reporte_flujo_caja: un ingreso REVERTIDO seguía contando
(filtraba origen<>'reversion' pero no revertido_at); fix: + revertido_at IS NULL.

### E-GG-125 · R20 en subirArchivoItem (pedidos de doc)
La storage key usaba file.name.split('.').pop() → sin extensión, todo el nombre (con espacios/acentos)
pasaba a la key. Fix: extraer sólo extensión alfanumérica corta o 'bin'.

### E-GG-126 · FOLLOW-UPS DIFERIDOS (documentados, NO resueltos en wave 7 por riesgo/alcance)
- **Buckets públicos con docs privados** — ✅ **NÚCLEO RESUELTO 2026-07-17** (decisión Pablo "núcleo
  quirúrgico ya" · DGG-110 · migs 0364/0365 + edge fn gestor-firmar-adjunto v4 + commits cf8c4be…):
  `gestor-uploads` (5 docs reales de clientes), `partner-facturas` y `tramite-documento-final`
  (vacíos, cerrados ANTES de usarse) pasaron a **private**. Diseño clave que evitó el refactor
  temido: el identificador persistido SIGUE siendo la URL getPublicUrl completa (cero migración de
  datos, compatible con históricos y columnas polimórficas que mezclan URLs externas y /verificar/);
  los LECTORES resuelven a signed URL **on-click** con `src/lib/storageUrls.ts` (7 superficies
  convertidas), el cliente lee vía policies SELECT scoped con helpers `private.*` (patrón E-GG-70)
  y el gestor externo anónimo vía la edge fn v4 (candado por token). La doble auditoría §6 del
  chunk (workflow 3 scopes + verificación adversarial, 672k tokens) capturó ANTES de producción
  una regresión crítica latente: la edge fn v3 sólo resolvía bucket `gestor-uploads` en su fuente
  3c y filtraba `moderacion_estado='publicado'`, pero `gestor_listar_avances` lista toda línea
  `visible_cliente` (las de gerencia y la línea automática de cierre quedan con moderación NULL)
  y la línea de cierre lleva el documento final en bucket `tramite-documento-final` → el primer
  cierre con PDF habría dado 403 en el panel del gestor (regla 15: regresión vs bucket público).
  Fix v4: 3c(ii) espeja `visible_cliente=true` y resuelve el bucket real de la URL persistida con
  whitelist. Hardening adicional (mig 0365): helper del cliente pasó de `LIKE '%'||p_name` (comodines
  `_`, TRUE con vacío, sin ancla) a igualdad exacta de key; y la policy pre-existente
  `partner_facturas_auth_read` que dejaba a CUALQUIER partner leer todo el bucket ahora scopea por
  la atribución real de `partner_mis_comprobantes` (helper `private.partner_puede_ver_factura`).
  Verificado: e2e BD (8 asserts helpers, rollback forzado) + e2e HTTP edge fn (doc final ok/
  descarga 200/regresión ok/cross-trámite 403/token inválido 401/URL pública vieja 400) + en vivo
  las 3 superficies (gerencia, portal cliente por rol-swap, panel gestor por token QA — desktop y
  360px) + 0 residuos QA. `campus-media` y los candidatos avatars/emisor-logos/encuesta-testimonios
  quedan como decisión futura separada (DGG-110).
- **voucher_incrementar_uso / voucher_validar** anon: incrementar_uso no tiene guarda (anon con un
  voucher_id podría agotar un voucher); validar es un oráculo de enumeración. El fix limpio es mover
  el incremento server-side (edge submit) — refactor del flujo público. Mitigación actual: los ids son
  UUID no enumerables y los códigos deben ser de alta entropía. Diferido.
- **tramite_pedido_doc_subir_item**: no valida que archivo_path arranque con <tramite_id>/ (un cliente
  podría apuntar el ítem a un path de otro trámite dentro del mismo bucket privado). Guard barato,
  diferido al chunk de storage.
- **tracking_moderar_gestor_avance 'publicar'**: manda la descripción cruda del gestor al cliente si el
  gerente no la edita (por diseño hoy; el gerente revisa). Se documenta como decisión de producto.
- **crédito gateado por administraciones.user_id** vs tenancy canónica profiles.administracion_id
  (latente): riesgo teórico de divergencia Inicio(bruto)/Cta.Cte(neto) si difieren; hoy coinciden.

### E-GG-127 · REGRESIONES del propio wave 7 (capitalizadas por la doble auditoría §6)
La doble auditoría §6 de cierre (mandato Pablo) del wave 7 encontró que el root-fix de
[E-GG-123] (is_staff() NULL→false, mig 0346) — correcto y necesario para cerrar el fail-open de
anon — CERRÓ sin querer el "fail-open de service_role" del que dependían tres callers de confianza
que corren con SERVICE_ROLE_KEY y SIN JWT de usuario (auth.uid()=NULL → is_staff()=false → los
guards `IF NOT is_staff()` ahora DISPARAN 42501). Lección: al endurecer un helper de autz. usado
por edges/crons, verificar TODOS los call-sites service_role, no sólo los del front. Fix mig 0348:
- **CRÍTICA (cron cobranza muerto)**: edge `dispatch-recupero` (cron diario 12:30) llama
  `comprobantes_morosos(NULL)` + `disparar_recupero_manual(...)` con service_role → 42501 → la
  cobranza automática (recupero R1/R2/R3) dejaba de enviarse en silencio.
- **ALTA (meeting Zoom huérfano)**: edge `zoom-webinar-create` llama `webinar_set_zoom(...)` con
  service_role → el meeting se creaba en Zoom pero el INSERT fallaba → sala huérfana no persistida.
- **MEDIA (monitoreo caído)**: edge `db-health-alert-check` (cron diario 12:00) llama
  `db_health_metrics()` con service_role (su comentario dice "bypassa is_staff") → 42501.
Fix de mayor palanca: helper `private.is_staff_or_service()` = `is_staff() OR COALESCE(auth.role()=
'service_role', false)` (COALESCE para no reintroducir NULL; el service_role sólo vive server-side
—R3— y ya tiene god-mode, así que NO abre superficie: discrimina de anon, que es auth.role()='anon').
Los 4 gates pasan a usarlo. Verificado e2e: service_role pasa los 4 (llega a la lógica: P0002/OK),
anon sigue BLOQUEADO en los 4 (42501), staff intacto (morosos all=2/scoped=1).
Además, dos hallazgos adyacentes del mismo audit:
- **cert_marcar_celebracion_vista** (fail-open PRE-EXISTENTE, no regresión): la comparación
  `auth.uid()=v_alumno` propaga NULL para anon → cualquier anónimo podía marcar la celebración de
  un certificado como vista. Bajo impacto (un timestamp) pero es fail-open. Fix: `COALESCE(auth.uid()
  =v_alumno,false)` + REVOKE anon (verificado: anon sin EXECUTE; authenticated OK).
- **fusionar_administraciones** (regresión de mig 0347): la UPDATE de patrones_conciliacion que se
  sumó al fan-out abortaba con 23505 (patrones_unique) si origen y destino comparten un patrón (muy
  probable: ambos tienen "TRANSFERENCIA", etc.) → la fusión ENTERA se caía. Fix: dedupe-delete de los
  patrones del origen que colisionan (categoria_id nullable → IS NOT DISTINCT FROM) antes del move
  (patrones no tiene FKs entrantes, verificado). e2e: fusión OK, moved=1/descartados=1, destino=2/
  origen=0. (Los demás UNIQUE que incluyen administracion_id en fusionar —administracion_emails,
  cliente_oportunidad_eventos, comunicaciones_destinatarios, consorcios— son PRE-EXISTENTES y abortan
  limpio en 1 sola transacción sin corromper datos; se dejan como GAP conocido: consorcios no se puede
  dedupe-delete sin orfanar FKs, requiere resolución manual del código. Diferido con [E-GG-126].)

### E-GG-128 · (pág.4 JL) Conciliar pago > saldo del comprobante: faltaba "dejar el excedente a favor"
JL (captura pág.4): informó $85.000 contra un comprobante de saldo $75.000; el modal Conciliar (de
"Pagos informados") mostraba SÓLO el warning "El importe supera el saldo… Ajustá el monto o elegí otro"
y deshabilitaba el botón — sin la opción de dejar los $10.000 a favor. En el cierre de wave 6 afirmé que
el sobrepago→saldo a favor "andaba", pero eso era el flujo **Cobrar** (RegistrarCobranzaDrawer, [E-GG-113]);
el flujo **Conciliar** (`pago_conciliar`) NO exponía el opt-in → hueco real (mi claim no cubría este
camino). Causa: `pago_conciliar` llamaba a `registrar_cobranza_comprobante` (único writer contable, que
ya soporta el excedente) SIN pasarle el flag; y el modal `ConciliarModal` gateaba el botón con
`!excedeSaldo`. Fix (mig 0349 + front): `pago_conciliar` gana `p_permitir_excedente boolean DEFAULT false`
(R16: DROP firma vieja 7-args + CREATE 8-args, no CREATE OR REPLACE) que pasa al writer; el modal suma el
checkbox "dejar el excedente como saldo a favor" (paridad visual con Cobrar), des-gatea `puede` cuando se
marca, y muestra "A favor $X" en el preview. e2e (rollback): SIN opt-in sigue rechazando ("$85.000 supera
$75.000"); CON opt-in → comprobante saldo→$0 + `administracion_credito_disponible` 0→$10.000. El crédito
queda disponible para imputar a futuro (misma fuente de verdad que [E-GG-120]).

### E-GG-129 · CRÍTICA · la cobranza AUTOMÁTICA seguía muerta una capa MÁS adentro que [E-GG-127]
El QA blast-radius de wave 7 (workflow de 18 agentes, verificación e2e por contraste rol-a-rol)
descubrió que el cron `dispatch-recupero` (diario 12:30, service_role) SEGUÍA sin encolar nada, pese
a que [E-GG-127] (mig 0348) había arreglado el guard superior de `disparar_recupero_manual`
(is_staff→is_staff_or_service). CAUSA: `disparar_recupero_manual` llama a `encolar_email(...,
administracion_id NO-nulo, ...)` y `encolar_email` ejecuta INCONDICIONALMENTE
`private.assert_administracion_access(p_admin)` antes de encolar. Ese assert (regla 12) tenía 3 vías
de escape: `app.skip_admin_assert='on'` | `is_staff()` | `current_administracion_id()=p_admin`. Bajo
service_role NINGUNA aplicaba (skip sin setear; is_staff()=false tras [E-GG-123] NULL→false;
current_administracion_id()=NULL sin auth.uid()) → RAISE 42501 adentro de encolar_email. El cron
devolvía ok:true pero encolados=0, TODOS los morosos en errores[], 0 recupero_acciones, 0 email_queue,
comprobantes en 'pendiente'. Contraste e2e: con JWT del gerente real la MISMA RPC corría completa
(recupero_acciones=1, email_queue=1, estado='en_recupero') → el circuito staff/manual estaba OK, sólo
el service_role/cron roto. LECCIÓN (capitaliza [E-GG-127]): al endurecer un helper de autz, no basta
con arreglar los guards de PRIMER nivel de las RPC llamadas por edges; hay que seguir la cadena hasta
las funciones INTERNAS que también gatean (acá encolar_email→assert_administracion_access). Fix de
mayor palanca (mig 0350): el assert de tenencia reconoce al service_role como servidor de confianza
(`is_staff()`→`is_staff_or_service()`), igual que ya lo hacen los guards de nivel superior — arregla
de una TODA la clase de RPC service_role que bajen a assert. e2e verificado: service_role dispara
end-to-end (acciones=1, email_queue=1, en_recupero); anon SIGUE 42501; cliente tenencia intacta (su
admin OK, otra admin RAISE). Nota operativa: al deployar, la próxima corrida del cron va a procesar
los morosos acumulados de los días que estuvo caído (burst de recordatorios paceado por el throttle
de 5 min).

## WAVE 7 · Barrido e2e exhaustivo del circuito de CONTRATACIÓN — E-GG-130..135

Origen: Pablo — "probá la contratación de cada servicio, por ambos canales (landing/portal), cliente
nuevo/existente/duplicado, los 5 casos de pago, los 3 de doc, gestoría, evolución de estados, kanban y
alarmas; auditá cada punto de impacto; no presumas nada". Workflow de 46 agentes ejercitó la matriz en
BD (BEGIN/ROLLBACK, 0 datos persistidos) auditando cada tabla de impacto. NINGÚN escenario cerró OK —
todos con defecto en `solicitud_activar` o en los gates de cierre/precio. 6 bugs (mig 0351 fixea 5).

### E-GG-130 · (100% de las activaciones) la línea semilla del tracking nacía MUERTA
`solicitud_activar` sembraba la 1ª línea del timeline con `EXECUTE 'SELECT tracking_agregar_linea($1..$5)'`
— firma OBSOLETA de 5 args (la vigente es de 7). El 42883 quedaba tragado por `EXCEPTION WHEN OTHERS
THEN NULL` → la línea NUNCA se creaba → el timeline del cliente arrancaba VACÍO en cada activación
(anti-patrón R16/R18). Fix: `PERFORM` con firma real, categoría 'seguimiento_interno', visible_cliente=
true, `RAISE WARNING`. e2e: seed=1.

### E-GG-131 · UNIQUE(nombre) rompe activar un cliente HOMÓNIMO
`uq_administraciones_nombre` hacía fallar la activación del 2º cliente con igual nombre (23505 crudo); el
dedup real es por email/CUIT. El nombre no es clave natural. Fix: DROP unique + índice no único. e2e OK.

### E-GG-132 · trámite ARANCELADO se cerraba con CERO facturación (hueco contable)
`tramite_cerrar_exige_cobrado` sólo bloqueaba si había comprobante IMPAGO; sin comprobante emitido pasaba
→ matrícula $175.000 cerrada sin registrar el ingreso. Fix: si el servicio es arancelado (precio>0) y no
hay comprobante no-anulado ligado, bloquear con mensaje accionable. Sin servicio/gratis sigue cerrando.
e2e: arancelado sin comp→BLOQUEADO; sin servicio→cierra OK. **Refinado en la QA en vivo (mig 0352):**
la 1ª versión bloqueaba TODO cierre arancelado sin comprobante, incluso 'Matrícula rechazada' y
'Abandono del trámite' (cierres legítimos SIN ingreso) → habría roto ese circuito. `tracking_cerrar`
setea `cierre_satisfactorio` boolean (otorgada=true, rechazo/abandono=false) en el mismo UPDATE, así
que el gate ahora sólo exige comprobante si `NEW.cierre_satisfactorio=true`. e2e: otorgada sin
comp→BLOQUEADO; abandono sin comp→cierra OK. (Lección: verificar en vivo antes de cerrar evita romper
un flujo hermano no denunciado.)

### E-GG-133 · el email de activación NO se enviaba al cliente NUEVO (caso más común: landing)
Gate `AND NOT v_es_nuevo` → el cliente creado en la misma activación (landing→nuevo) no recibía la
confirmación. Fix: quitar la exclusión (email en v_email_admin vía RETURNING). e2e: email=1.

### E-GG-134 · precio/canal desde flag NO autenticado del body (spoofeable)
`crear_tramite_desde_submission_auto` tomaba canal/precio de `NEW.datos->>'_origen_canal'`. Fix: canal
'cliente' sólo con identidad verificada (administracion_id NOT NULL); sin admin→'publico'/precio_publico.
Impacto real $0.01 pero explotable. e2e: spoof sin admin→publico.

### E-GG-135 (mitigado, sin cambio) · duplicado silencioso de cliente
El Wizard (PasoCliente.tsx) YA invoca `solicitud_match_cliente` (email/CUIT/DNI) y muestra el match en
banner que defaultea a "vincular"; sólo se duplica si el gerente override + tipea otro email. Suficiente.

R16=0/R17=0, mig 0351 aplicada, todos los fixes e2e sin romper cierres legítimos.

### E-GG-136 · (alarma muerta en TODA superficie) "vencido" nunca se derivaba de la fecha
**Descubierto en la QA en vivo de PAGOS (tanda contratación).** Con un comprobante realmente vencido
(venc 2026-07-01, hoy 2026-07-15, saldo $30.000), el portal del cliente mostraba **VENCIDO $0** y el
row salía "Pendiente" (ámbar) en vez de "Vencido" (rojo). La ficha del comprobante en gerencia SÍ lo
pintaba "vencido" en rojo (deriva por fecha), pero los KPIs/alarmas de morosos NO. Causa raíz: nadie
**envejece** `comprobantes.estado_cobranza` a `'vencido'` — la columna sólo toma
`'pendiente'/'parcial'/'pagado'` (el único writer `registrar_cobranza_comprobante`, ningún cron/trigger
la mueve a 'vencido'; el valor es válido por CHECK pero muerto). Sin embargo, múltiples contadores de
KPI filtraban `estado_cobranza = 'vencido'` → **SIEMPRE 0**, aun con morosos reales (había 3 comprobantes
de-facto vencidos impagos en prod sin marcar). Blast radius (todo SOLO lectura/KPI):
- `cuenta_corriente_morosos` (venc + mayor_dias_vencido) → CtaCte gerencia
- `cuenta_corriente_resumen` (comprobantes_vencidos) → ficha administración + portal
- `cuenta_corriente_resumen_global` (comprobantes_vencidos) → lista CtaCte gerencia
- front `PortalComprobantesPage` y `ComprobantesListPage` (KPI "Vencido" + badge rojo + filtro "Vencido").

**El motor de cobranza/recupero NO estaba afectado**: `comprobantes_morosos` (dunning) y
`cliente_deuda_neta` (portal home, tono "urgente") YA derivaban por fecha (`vencimiento < current_date
AND saldo_pendiente > 0`). Sólo los contadores/badges de KPI estaban muertos.

**Fix (mig 0353 + front):** derivar "vencido" por FECHA en todas las superficies, idéntico al criterio
canónico (`saldo_pendiente>0`, comprobante vivo, `vencimiento < hoy`).
- mig 0353: reemplazado `estado_cobranza='vencido'` por el predicado de fecha en los 3 RPCs
  (CREATE OR REPLACE, misma firma → R16 sin DROP, GRANTs preservados).
- front: helper único `esComprobanteVencido()` en `services/api/comprobantes.ts` (compara strings
  `YYYY-MM-DD`, sin corrimiento TZ), usado en los KPI/badge/filtro de ambas listas; y en
  `listComprobantes` el pseudo-filtro `estadoCobranza='vencido'` se traduce al predicado de fecha
  (`.gt(saldo_pendiente,0).lt(vencimiento,hoy)...`) en vez de `.eq('estado_cobranza','vencido')`.

e2e (JWT staff): `cuenta_corriente_resumen(QA)` → comprobantes_vencidos 0→**1**; `_morosos` → el cliente
aparece con vencidos=1, mayor_dias_vencido=**14**; deuda neta $20k, saldo a favor $10k. R16=0. Build limpio.
GAP registrado (no en scope 136): la lista de comprobantes de GERENCIA calcula sus KPIs sobre el subset
paginado/filtrado del backend (mismo anti-patrón R19/E-GG-43 que ya se corrigió en el portal) — latente
mientras haya ≤ límite comprobantes; a corregir aparte.

### E-GG-137 · (loop de corrección de docs) el cliente reenviaba observaciones sin corregir + rechazo sin guard
**Descubierto en el mapeo doble §6 del subsistema Pedido de Documentación (tanda DOCUMENTACIÓN).** Dos huecos
en el circuito de revisión de documentos (gerencia observa → cliente corrige → reenvía → gerencia aprueba):
1. **Reenvío con observación viva.** `tramite_pedido_doc_enviar_revision` bloqueaba SÓLO ítems `pendiente`.
   Tras un rechazo (E-GG-107 resetea `enviado_para_revision_at=NULL`), un ítem quedaba `rechazado` pero
   `pendientes=0` → el front (`PedidosDocPanel.todosRespondidos = pendientes===0`) contaba `rechazado` como
   "respondido", habilitaba **"Enviar a gerencia"**, y el RPC lo dejaba pasar. Gerencia recibía "cliente envió
   documentación" con la observación sin resolver → ping-pong / estado confuso. El loop de corrección no se forzaba.
2. **`tramite_pedido_doc_rechazar_item` sin guard de estado** (a diferencia de `aprobar_item`, que sí valida).
   Se podía "observar" un ítem `pendiente` (que el cliente nunca subió → notificación de observación fantasma)
   o un `aprobado` (des-aprobándolo en silencio y dejando el pedido `completo` con un ítem `rechazado` →
   estado inconsistente, porque `rechazar` no reabre un pedido ya cerrado).

**Fix (mig 0354 + front):**
- `enviar_revision`: además de `pendiente`, bloquea si hay ítems `rechazado` ("Tenés N ítem(s) observado(s) sin
  corregir. Volvé a subir lo observado antes de reenviar."). CREATE OR REPLACE, misma firma → R16 sin DROP.
- `rechazar_item`: guard `IF v_item.estado NOT IN ('subido','rechazado')` → bloquea `pendiente`/`aprobado`.
- `PedidosDocPanel.tsx`: `todosRespondidos` exige también `rechazados===0`; footer suma rama roja "Tenés N
  observado(s), corregí para reenviar".
- `PortalHome.tsx` (DocsPendientesBanner): usa `enviado_para_revision_at` (ya venía en el resumen,
  tramitePedidosDoc.ts:296) para distinguir 3 estados — antes decía "Ya enviaste — el equipo está revisando"
  apenas `pendientes+rechazados===0`, aunque el cliente NO hubiera apretado "Enviar" → trámite estancado.
  Ahora: "Tenés N para completar" / "Ya subiste todo — falta enviar" / "Ya enviaste — en revisión"
  (+ kicker "En revisión" y sin wiggle cuando no hay acción del cliente).

e2e (BEGIN/DO + RAISE rollback, sobre el pedido real sin persistir): A) enviar con rechazado → BLOQUEA; B)
rechazar un aprobado → BLOQUEA ("estado actual: aprobado"); C) rechazar un subido → funciona. Build limpio, R16=0.
Contradicción de agentes resuelta e2e: el estado de pedido `cancelado` NO está muerto (trigger
`trg_tramite_cerrar_pedidos`→`cerrar_pedidos_doc_al_cerrar_tramite`, mig 0315, lo setea al cerrar el trámite).
Notas/GAPs registrados aparte (no en scope 137, latentes/diseño): rol `operador` gateado a `gerente` en RLS
(0 operadores hoy); banner "avisá a gestoría" no dispara con respuestas sólo-texto (archivo_path NULL);
alarma gerencia no cubre "cliente no responde" (sólo "esperando revisión"); pedido `cancelado` sin acción de
cancelar manual desde UI.

### E-GG-139 · (CRÍTICA · contable) el gate de cierre-con-comprobante era bypasseable por el kanban
**Descubierto en el mapeo doble §6 de GESTORÍA/KANBAN + e2e.** El trigger `tramite_cerrar_exige_cobrado`
rama (b) (E-GG-132) exigía comprobante sólo si `COALESCE(NEW.cierre_satisfactorio,false)=true`. Pero el
**cierre rápido del kanban** (`updateTramite` en useAvanzarTramite) y `tracking_moderar_gestor_avance`
(publicar + estado_asociado='cerrado') hacen un `UPDATE tramites SET estado='cerrado'` **pelado** que
NUNCA setea `cierre_satisfactorio` → queda NULL → `COALESCE=false` → la rama NO dispara → un servicio
**ARANCELADO se cerraba SIN comprobante** (ingreso sin registrar). e2e (rollback, servicio matrícula
$>0, sin comprobante): bare-close NULL **PASA (BUG)**, abandono false PASA (ok), satisfactorio true
BLOQUEA (ok). Fix (mig 0355): rama (b) `NEW.cierre_satisfactorio IS DISTINCT FROM false` → sólo un
abandono/rechazo **explícito** (=false, vía `tracking_cerrar`) cierra un arancelado sin comprobante;
NULL (cierre pelado ambiguo) y true exigen comprobante; un arancelado CON comprobante cierra igual.
e2e post-fix: bare-close NULL BLOQUEA, abandono PASA, satisfactorio BLOQUEA. Cierra el hueco tanto del
kanban como de la moderación de aportes de gestoría (ambos pegan al mismo trigger).

### E-GG-138 · (CRÍTICA · seguridad/consistencia) el reaviso a la gestoría revivía un token sobre trámite terminal
`derivacion_reavisar_gestoria` no validaba `tramites.estado` y, además de encolar el mail, **REGENERA
un token de acceso externo vivo (14 días)** si el anterior venció/estaba revocado → una llamada sobre un
trámite CERRADO o CANCELADO revivía la capacidad de subida del gestor externo. Y la UI
(`TrackingDetailPage`) escondía el botón/banner "Avisar a la gestoría" sólo con `estado !== 'cerrado'`,
sin excluir 'cancelado' (los terminales son cerrado **y** cancelado). Fix (mig 0355 + front): la RPC
bloquea si `estado IN ('cerrado','cancelado')`; los 2 gates de UI del reaviso excluyen 'cancelado'.
También `computeSla().vencido` (front) excluye 'cancelado' (antes un cancelado con vence_at pasado
contaba como vencido, inconsistente con `gerencia_alarmas_hoy`).

### E-GG-140 · (menor · alarma pegada) docs del cliente de trámites cerrados seguían en el Inicio de gerencia
`docs_cliente_pendientes` (widget "Documentación del cliente · en vivo") no filtraba el estado del
trámite: como el cierre del trámite NO cierra los pedidos (E-GG-46, por diseño), un pedido 'abierto' con
ítems 'subido' sobre un trámite ya cerrado/cancelado seguía apareciendo en el Inicio del gerente = alarma
que no se limpia. Espejo del fix E-GG-46 que sólo se había aplicado del lado portal. Fix (mig 0355):
`AND t.estado NOT IN ('cerrado','cancelado')`.

**GAPs/dudas de diseño registrados (no fixeados en scope 138-140, para decidir con Pablo):** el kanban no
valida transiciones (drag arbitrario abierto→cerrado o regresiones) y la reapertura por drag-out saltea
`tracking_reabrir` (borra metadata de cierre y no audita `reabierto_count`); "devolución de gestoría SIN
info" no está modelada (el gestor sólo puede cargar un avance con descripción); KPI 'derivadas' cuenta un
estado 'pegajoso' (nunca se limpia); `gerencia_proximos_seguimientos` no excluye 'resuelto' (inconsistente
con `gerencia_alarmas_hoy`); `requiere_docs_cliente` es un flag que el trigger mantiene pero ningún UI lee
(R14); rama 'solicitud' de la edge fn acceso-externo devuelve recurso null (enmascarado por diseño N4);
crons jobid 7/16/17 dependen de GUCs (app.service_role_key/app.supabase_url/app.cron_secret) no seteados
a nivel rol → verificar si Supabase los inyecta por otra vía antes de accionar (health-alert no es JL-facing).

### E-GG-139 · refinamiento (decisión Pablo, 2026-07-15): "advertir, no limitar"
El gate de BD (mig 0355) sigue siendo el backstop, pero el kanban NO debe LIMITAR al gerente
(puede equivocarse, o un documento puede no alcanzar → necesita mover libre adelante/atrás). Regla
de Pablo: "continuamos advirtiendo cuando un trámite está pendiente de pago y quiere resolverlo/
finalizarlo — no para limitarlo, sino para que no se le escape la tortuga de quedar algo sin cobrar".
Fix (front, `useAvanzarTramite.mover`): al cerrar por kanban/lista, si el gate frena el cierre de un
arancelado sin comprobante, en vez de un error duro mostramos una **advertencia con confirmación**
("queda un ingreso sin registrar · ¿cerrar sin cobrar?"); si el gerente confirma, cerramos con
`cierre_satisfactorio=false` (el trigger lo permite). Así: se advierte (anti-tortuga) sin trabar la
operación. El cierre formal satisfactorio (tracking_cerrar) mantiene el bloqueo+guía a abandono.

### E-GG-141 · (chunk CONST · doble auditoría §6) grants residuales a anon + fidelidad preview↔PDF de la constancia
Al cerrar el feature nuevo **Constancias de inscripción** (botón por alumno en Campus → PDF A4 vertical
gemelo del diploma, a demanda) la doble auditoría §6 (3 agentes + e2e BD) encontró huecos que el build+smoke
no ven. Fixeados todos en el mismo chunk:

- **(seguridad · GAP) `REVOKE ALL … FROM anon` NO quita el grant default EXECUTE→PUBLIC de Postgres.** Las RPCs
  `emitir_constancia`/`constancia_registrar_pdf` quedaban con `has_function_privilege('anon',…,'EXECUTE')=true`
  (PUBLIC lo hereda), a diferencia de las gemelas del diploma. Además los *default privileges* del proyecto
  le habían dado a anon DML completo sobre la tabla `constancias` y USAGE sobre `constancias_codigo_seq`. **No
  explotable** (el guard `private.is_staff()` corta con 42501 y RLS es default-deny para anon — verificado e2e),
  pero rompía la paridad de defensa en profundidad con el diploma (R6: "anon sólo si el flujo público lo
  necesita"). Fix (mig **0358**): `REVOKE ALL ON FUNCTION … FROM PUBLIC` + `REVOKE ALL ON TABLE/SEQUENCE … FROM
  anon`, re-`GRANT EXECUTE … TO authenticated, service_role`. Verificado: anon=denegado, authenticated=ok.
  **Lección**: al crear RPCs privadas, `REVOKE FROM PUBLIC` (no sólo `FROM anon`) + chequear
  `has_function_privilege`/`role_table_grants` en el smoke de cierre.
- **(fidelidad · GAP) el preview ocultaba logo/firmas que el PDF sí embebía.** `ConstanciaPremium` hacía
  `{...ESQUEMA_CONST_DEFAULT, ...esquema}`: un asset `NULL` del esquema le "ganaba" al default por el spread,
  mientras el PDF los resolvía con `?? '/cert/…'`. Resultado: lo que se veía ≠ lo que se emitía. Fix: coalesce
  por-asset (`e.marca_logo_url ?? DEFAULT.marca_logo_url`, ídem firmas 1/2) igual que el diploma.
- **(robustez · GAP) emisión fantasma + upload silencioso.** El modal emitía la fila en BD ANTES de renderizar;
  si el `toPng` fallaba, quedaba una constancia huérfana sin PDF y un reintento emitía OTRA con código nuevo;
  y un upload fallido no avisaba nada. Fix: se separa la **emisión** (fila, capturada una sola vez en `emision`)
  del **blob** (render idempotente sobre la misma emisión); el fallo de upload emite un `toast.warning`
  explícito; retocar texto/destinatario/plantilla invalida ambos (`invalidarEmision`).
- **(UX · DUDA) mobile 360px:** el cluster de acciones de la card de alumno no tenía `flex-wrap` → posible
  overflow horizontal. Fix: `flex-wrap justify-end`.
- **(hardening · DUDA) `setEsquemaDefault(id, tipo)` no validaba coherencia id↔tipo** (función compartida con el
  diploma). Un caller futuro con `tipo` equivocado destronaría el default del grupo errado y luego fallaría el
  índice único parcial. Fix: el `tipoReal` se **deriva del row**, no del caller — imposibilita el mismatch sin
  cambiar el comportamiento de los callers actuales (verificado e2e: default del diploma intacto al setear una
  constancia). NO se tocó ni una línea de la emisión de certificados (mandato Pablo).

**Aceptado por diseño (no fix):** una plantilla de constancia con emisiones puede borrarse — `constancias`
persiste `esquema_snapshot` + `pdf_storage_path` y el historial re-descarga por signed URL, nunca re-renderiza
desde la plantilla (a diferencia del diploma, que sí referencia por FK).

### E-GG-142 · (wave 8 · doble auditoría §6) CREATE OR REPLACE VIEW borra security_invoker + contador fantasma de pendientes
Al cerrar la wave 8 (notas de JL: advertencia pre-wizard, origen del saldo a favor, movimientos bancarios
no identificados — migs 0359-0361), la doble auditoría §6 (3 agentes adversariales + e2e BD) cazó **2
CRÍTICAS** que build+e2e propio no vieron. Fixeadas en mig **0362** + frontend, todo re-verificado e2e:

- **(CRÍTICA · seguridad · regresión de 0005a) `CREATE OR REPLACE VIEW` REEMPLAZA TODAS las reloptions.**
  La mig 0360 re-creó `cajas_con_saldo` (para alinear el saldo a `estado <> 'anulado'`) sin re-emitir
  `WITH (security_invoker = true)` → la vista volvió a modo DEFINER (owner postgres, bypassa RLS) y
  **cualquier authenticated NO-staff (cliente/partner/alumno) leía nombre+saldo de todas las cajas de la
  gerencia** (probado e2e por el auditor; anon seguía revocado por 0308). Fix: re-CREATE con la reloption
  explícita; verificado post-fix que un cliente real ve 0 filas. **Lección/regla de bolsillo:** todo
  `CREATE OR REPLACE VIEW` debe re-emitir `WITH (security_invoker = true)`; smoke de cierre cuando un
  chunk toca vistas:
  ```sql
  -- (versión normalizada 2026-07-17, auditoría post-purga DGG-111: Postgres
  -- acepta 'on'/'true'/'1' como truthy — el match textual contra
  -- 'security_invoker=true' daba falsa alarma con vistas '=on')
  SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind='v'
    AND NOT EXISTS (
      SELECT 1 FROM pg_options_to_table(c.reloptions) o
      WHERE o.option_name='security_invoker' AND o.option_value IN ('true','on','1')
    );
  ```
  Toda vista que devuelva debe tener su modo DEFINER justificado por comentario.
- **(CRÍTICA · contable) contador fantasma al revertir un pendiente.** `fz_revertir_movimiento` aceptaba
  un `pendiente_id` y lo dejaba `pendiente_id + revertido_at` — ni `cajas_con_saldo.movs_pendientes` ni
  `fz_dashboard_kpis` filtraban `revertido_at`, y el fantasma no tenía salida (identificar/anular rechazan
  revertidos; el botón Identificar exige no-revertido): banner amarillo encendido para siempre por un solo
  click de gerente. Fix triple: contadores filtran `revertido_at IS NULL`; la RPC bloquea revertir un
  pendiente ("usá Anular — no tiene imputaciones"); el botón Revertir se oculta en pendientes.
- **Menores (mismo chunk):** guard `revertido_at` en `fz_desidentificar_movimiento` (evitaba par de
  reversión asimétrico vía RPC directa); la guarda `sin_identificar` bloquea también `p_consorcio_id`;
  `fz_conciliar_manual`/`fz_sugerir_matches` aceptan `pendiente_id` (la línea del extracto bancario ES el
  mismo dinero — antes el caso núcleo de JL no podía conciliarse y se duplicaba); `listComprobantesConSaldo`
  excluye rechazado/error (patrón E-GG-136); modal Identificar normaliza coma decimal y **rechaza**
  NaN/0/negativo (antes caían en silencio a "aplicar el máximo") + resetea el monto al cambiar
  cliente/comprobante; el toggle "sin identificar" se resetea al cambiar a egreso; exports PDF/XLS con
  estado humanizado; espejo del atajo con `.is('comprobante_id', null)` (no pisa el vínculo del wizard en
  carrera).

**Anotados sin fix (decisión/consciencia):** el KPI global de pendientes cuenta cajas inactivas (la fila
aparece en la lista global → hay salida; se decide si restringir cuando haya cajas inactivas reales);
`listar_creditos` resta TODAS las imputaciones vs extracto/resumen que restan sólo las aplicadas a
comprobante — hoy cuadran (0 imputaciones a-cuenta en prod), divergiría si un flujo insertara imputaciones
sin comprobante: pendiente de unificación si aparece ese flujo; un movimiento identificado con partner
pero sin aplicar no figura en la sábana hasta aplicarse (semántica pre-existente de la sábana).

### E-GG-143 · "La reunión Zoom se creó pero no pudimos guardarla en el curso" (5° caller service_role que E-GG-127 no atrapó)
JL clickeó "Crear sala Zoom" en el encuentro sincrónico "Encuentro Agosto" (Curso de Actualización
RPAC PBA, 31/08/2026): la sala se creó en Zoom pero el campus mostró "no pudimos guardarla en el
curso. Avisá a un gerente" (500 en `zoom-encuentro-create`, visible en logs). Causa raíz: el MISMO
patrón de [E-GG-127] — la edge fn crea la reunión y persiste vía `curso_encuentro_set_zoom` con
SERVICE_ROLE_KEY (sin JWT de usuario); desde el hardening de is_staff() (mig 0346, NULL→false) el
guard `IF NOT private.is_staff()` de esa RPC abortaba con contexto service_role → sala huérfana en
Zoom + encuentro sin metadata. El sweep de E-GG-127 migró 4 gates (`comprobantes_morosos`,
`disparar_recupero_manual`, `webinar_set_zoom`, `db_health_metrics`) pero NO detectó este 5° caller
(su llamada es un fetch REST crudo `rpc/curso_encuentro_set_zoom` — el grep de aquel sweep buscaba
`.rpc(` de supabase-js y no el patrón REST).
Fix (mig 0368): guard → `private.is_staff_or_service()` (la edge fn ya valida rol gerente ANTES de
llamar a Zoom; R3: el service_role solo vive server-side). **Barrido DEFINITIVO ejecutado**: se
cruzaron TODAS las RPCs con `private.is_staff()` puro (~170) contra TODAS las llamadas rpc de TODAS
las edge fns (tanto `.rpc('…')` de supabase-js como `fetch …/rest/v1/rpc/…` crudo) → 0 casos
restantes. e2e (rollback): service_role persiste ✓, staff pasa ✓, anon y authenticated-no-staff
bloqueados ✓. En vivo: se re-ejecutó el flujo real y la sala quedó creada y persistida
(meeting 81085183995, estado "programado", botones Iniciar host / Link público visibles).
**Lección**: al endurecer un helper de autorización, el sweep de call-sites debe cubrir TODOS los
mecanismos de invocación (supabase-js `.rpc(`, REST crudo `rpc/`, pg_cron, triggers) — un solo
patrón de grep deja colas. Residuo cosmético: la sala huérfana del primer intento quedó en el
portal Zoom (topic "…Encuentro Agosto · Curso de Actualización…", sin uso — borrar a mano si molesta).

### E-GG-144 · "El sistema se puso lento y se me cerró la sesión" (carrera de refresh multi-pestaña → GoTrue revoca la familia de tokens)
JL reportó (21/07 ~17:20 AR, segunda vez) lentitud creciente y deslogueo forzado. Server limpio
(0 `errores_runtime`, health checks 7/7 OK). El diagnóstico salió de `auth.audit_log_entries`: su
sesión registró pares `token_refreshed`+`token_revoked` EN EL MISMO SEGUNDO a las 11:58, 13:24 y
14:23 AR (dobles refresh = 2 pestañas, sobrevividos porque el 2° cayó dentro de la ventana de reuso
de 10s de GoTrue), y a las **17:26:19 AR el par fatal SIN re-refresh posterior** → familia de
refresh tokens revocada → deslogueo (re-login a las 17:55). A las 19:59 otro par sobrevivió (+9s).
Causa raíz: nuestro refresh manual (E-GG-07: `persistSession:false` + scheduler propio) cerraba
sobre el refresh_token EN MEMORIA de cada pestaña (de hasta 1h antes). Tras una suspensión de la
laptop, los timers de todas las pestañas despertaban JUNTOS y refrescaban con tokens de distinta
generación → GoTrue detecta reuso fuera de la ventana de 10s → **revoca la FAMILIA entera**. La
"lentitud" previa eran las queries reintentando con el JWT ya muerto antes de la expulsión.
Fix (commit 8b5e80f, 3 capas en `AuthContext`): (1) **re-leer SIEMPRE `gg.auth.session` antes de
refrescar** y si otra pestaña ya rotó (access vigente >2 min) adoptarlo sin consumir el
refresh_token; (2) **lock cross-tab puntual** `navigator.locks('gg-auth-refresh')` SOLO alrededor
del refresh (no es el lock global de supabase-js que colgaba queries — E-GG-07 intacto, verificado:
ese lock solo se instala con `persistSession:true`); (3) **listener de `storage`** que adopta al
instante el token rotado por otra pestaña y refleja logouts. Resultado: 1 solo POST /token por
rotación, N pestañas convergen al mismo token.
Auditoría §6 (commit 880691e, 2 críticas + 3 menores encontradas y fixeadas): un
`AuthRetryableFetchError` (sin red post-suspensión — la MISMA ventana temporal del incidente) ya NO
borra la sesión: el refresh_token sigue vivo, se reintenta en 30s (ídem bootstrap offline de la
PWA); la pestaña de `/restablecer` (DGG-93) no adopta sesiones ajenas ni escribe `gg.auth.session`
(evita `updateUser({password})` sobre el usuario equivocado); onStorage con token por vencer delega
en el camino lockeado; `signOut()` limpia storage+timer incondicionalmente (auth-js no emite
SIGNED_OUT si el POST /logout falla por red → la sesión "resucitaba" con el timer); fallo técnico
de loadProfile → `signOut({scope:'local'})` (no revocar server-side la familia de las pestañas
sanas). Prueba en vivo: 2 pestañas reales del panel llegando juntas al vencimiento natural del
token → ambas sobreviven logueadas con el MISMO token renovado; el audit log muestra la
convergencia en 75 ms (muy adentro de la ventana de reuso de 10s — vs. los tokens de 1h de
distancia del incidente), sin revocación de familia ni login posterior. **Lección**: con refresh-token rotation, cualquier scheduler manual multi-pestaña DEBE
(a) releer el storage compartido justo antes de refrescar, (b) serializar el refresh cross-tab, y
(c) distinguir error de red de token inválido — borrar la sesión ante un transitorio recrea el
síntoma que se quiso arreglar.

**E-GG-144 · rondas 2 y 3 (garantías, 2026-07-21 noche).** A pedido de Pablo ("certezas y garantías
de que nada se rompe para ningún rol"), el delta de la auditoría §6 (880691e) pasó por su PROPIA
ronda adversarial (3 auditores + 4 refutadores por hallazgo crítico, 37 invariantes verificados
contra auth-js 2.106.0 instalado). Confirmado 1 crítico nuevo (4/4 refutadores no pudieron
refutarlo): `/restablecer` tenía **tres** salidas y sólo 2 se habían convertido a reload — el
back-link "Ir al login" del header seguía siendo `<Link>` SPA, dejando la pestaña con el snapshot
de recovery activo: un login posterior en esa pestaña no se persistía (deslogueo fantasma a los
~55 min — la MISMA clase del incidente) y podía llegar a adoptar la sesión de otro usuario del
storage. Fix 35a3574: `<a href>` + guard DGG-93 también en `refreshSeguroRef` y en el
`persistSession(null)` del fallo de loadProfile + logout concurrente con refresh en vuelo ya no
resucita la sesión (guard TOKEN_REFRESHED-con-storage-vacío) + 5xx de gateway clasifica transitorio
+ TOKEN_REFRESHED vuelve a recargar el profile (restaura la detección horaria del profile
desactivado; el skip queda sólo para adopciones SIGNED_IN) + boot offline con access vigente
también reintenta. E2e en vivo sobre prod (browser aislado + gerente QA efímero, borrado con 0
residuos): bootstrap/persistencia/perfil OK; storage con vencimiento ≤120s → delegación al camino
lockeado que refresca y re-persiste en <5s (audit log: 1 rotación limpia); logout en una pestaña
→ storage null + la otra pestaña reflejó el logout al instante; pestaña recovery aislada (no
adopta, no pisa storage) y normal tras salida con reload. Preexistentes documentados sin tocar:
boot no-expirado corre `setSession` fuera del lock (auto-curado por la ventana de reuso de 10s),
transición de deploy con SW viejo (pestañas con bundle pre-fix conviven hasta recargar), signOut
global de RestablecerPage post-reset (higiene estándar, desde DGG-93). Un verificador final sobre el
diff de ronda 3 (contra auth-js instalado) encontró 2 fallas medias del propio hardening, cerradas en
la ronda 4 (commit final): (A) para AuthApiError 5xx / AuthUnknownError, auth-js emite SIGNED_OUT y
nuestro handler wipeaba el storage ANTES del check transitorio → el reintento nacía muerto; ahora la
rama transitoria RESTAURA el snapshot si el handler lo wipeó (auto-correctivo: si el wipe era un
logout real, el token restaurado está revocado y el reintento da 400 → logout limpio); (B) el
anti-resurrección post-logout-concurrente faltaba en el path gemelo del boot-expirado → espejo del
re-chequeo antes de persistir.

### E-GG-145 · Asistencia Zoom: el alumno en la sala era invisible para la plataforma (sin identidad no hay presente)
Encuentro Julio (22/07, Actualización RPAC PBA) EN VIVO: el único matriculado (Althabe) entró "desde
el campus", la moderadora lo veía en la sala, y la plataforma mostraba "Todavía no hay asistentes".
Causa raíz: la asistencia automática exige `customer_key` (= matricula_id) en los webhooks de Zoom,
y ese dato SOLO lo inyecta el reproductor embebido (SDK) — pero para encuentros Zoom standalone el
campus NUNCA ofrecía el embed: tanto la página del curso ("Unirme a la clase Zoom") como el banner
del día (DGG-112) y la HotCard del dashboard abrían el link crudo → participante sin identidad → el
webhook DESCARTABA los join/leave EN SILENCIO (0 filas, 0 logs). Diseño roto de nacimiento para
standalone; primera clase real = primera manifestación. Evidencia adicional del reporte oficial de
Zoom (138 sesiones de esa reunión, ~30 personas): los invitados llegan SIN email → el match por
email solo sirve para logueados en Zoom; la identidad robusta ES el embed.
Fix DOBLE VÍA (migs 0371-0373 + zoom-webhook v8 + zoom-reconciliar-asistencia v2 + zoom-sdk-signature
v9 + front, commits 940bb3d+ronda2):
- **Vía 1 · tiempo real:** el alumno entra por el EMBED del campus (botón primario, como Webex);
  el link a Zoom oficial queda secundario. Banner del día y HotCard llevan SIEMPRE al campus. La
  password viaja por la firma (gateada por matrícula) y sale del payload del alumno.
- **Vía 2 · la garantía:** al terminar cada reunión (webhook meeting.ended, sin bloquear la
  respuesta a Zoom) y cada 15 min por cron idempotente, se consume el reporte oficial de
  participantes de Zoom (con paginación y fallback de endpoint) y la RPC
  `curso_encuentro_reconciliar_asistencia` computa asistencia por customer_key/email SIN degradar
  nada. Nunca más descartes silenciosos: todo evento sin identidad queda loggeado (matricula NULL).
- **Rescate del 22/07:** Althabe marcado presente (fuente manual) en el momento.
Auditoría §6 (3 auditores + refutadores, 37 OKs) atrapó 4 críticos ANTES de que muerdan, todos
fixeados en ronda 2 (mig 0373): (1) un webhook tardío/reenviado DEGRADABA la asistencia consolidada
(pisaba fuente y recomputaba presente desde 0) → la RPC ahora es MONÓTONA (fuente mixto/zoom_report
se preservan, tiempo GREATEST, flags OR, presente nunca baja); (2) ídem con la marca manual del
gerente (pre-existente desde 0047, agravado por el embed) → mismo fix; (3) el CRON nuevo fallaba el
100% de sus corridas (ver E-GG-146); (4) la HotCard del dashboard seguía deep-linkeando al link
crudo → al campus. Menores: participante malformado o customer_key tampereado ya no aborta el batch
(uuid regex estricta + private.safe_ts/safe_int), reporte vacío no cierra el gate del cron, el
webhook ignora reuniones ajenas al campus (sin ruido), RPCs del circuito webhook cerradas a
service_role (mig 0372 — pre-existente: cualquier autenticado podía inyectarse asistencia).
E2e con rollback de los 2 escenarios de degradación: presente/tiempo se conservan ✔. En vivo:
reconciliador corrido contra el meeting real (reporte oficial OK), cadena de identidad probada con
alumno QA efímero (firma + customerKey=matrícula + password, luego 0 residuos), UI mobile verificada
en prod. **Lección:** una integración cuyo camino feliz depende de POR DÓNDE entra el usuario
necesita una vía de reconciliación post-hoc contra la fuente de verdad externa — y los flujos de
"todo salió bien en la prueba" hay que ejercitarlos con el caso real (invitados sin email).
Diferidos documentados: podar join_url del RPC alumno_encuentros_hoy; alerta de health para
encuentros >2h sin reconciliar; timing-safe compare del bearer; ZoomCustomVideoStage sigue muerto.

### E-GG-146 · 4 crons rotos en silencio por GUCs inexistentes (el nuevo + 3 pre-existentes)
Al auditar E-GG-145 se descubrió que el cron nuevo `gg-zoom-reconciliar-asistencia` fallaba el 100%
de sus corridas: usaba `current_setting('app.supabase_url')` / `('app.cron_secret')`, GUCs que NO
existen en la BD → `net.http_post(url := NULL)` → job 'failed' en cada corrida. El patrón se copió
de crons existentes… que también estaban rotos: **7 dispatch-vencimientos-diario** (bearer NULL →
401 diario), **16 gg-email-bounces-30min** (bearer NULL → 401 cada 30 min — los 401 eran visibles
en los logs de edge y nadie los había conectado), **17 db-health-alert-check-daily** (url NULL →
jamás envió NADA desde su creación). Fix (mig 0373): los 4 recreados con URL y bearer LITERALES
(patrón de los crons sanos 3/5/9/18). Verificación: corrida real del job 23 con status 'succeeded'.
**Lección doble:** (a) todo cron nuevo se verifica mirando `cron.job_run_details` de su PRIMERA
corrida real (el schedule no es la prueba); (b) al copiar un patrón existente, verificar que el
original FUNCIONE (E-GG-145 heredó un patrón roto que nadie había detectado porque sus víctimas
fallaban en silencio). Candidato a smoke periódico: jobs con status 'failed' en las últimas 24h.

### E-GG-147 · Skeleton eterno en el detalle de curso del alumno cuando getCurso falla
Pre-existente, descubierto al mapear DGG-115: en `CursoDetalleAlumnoPage`, si `getCurso(slug)`
fallaba (RLS ocultando el curso a un no-matriculado → PGRST116 con `.single()`, slug inexistente,
o error de red), el `data` quedaba `null` para siempre y el render `initialLoading || !data`
mostraba el **Skeleton eterno** — sin mensaje, sin salida. Con el modelo DGG-115 el caso se volvía
frecuente (curso oculto/finalizado + visitante no matriculado). Fix: estado `loadError`
('no_disponible' si PGRST116 | 'error' técnico con botón Reintentar) con empty-state y link a Mis
cursos. **Lección:** todo fetch inicial cuyo fallo deja `data=null` necesita una rama de render
explícita para ese fallo — un skeleton solo es válido mientras hay una carga EN CURSO.

### E-GG-148 · Fugas laterales de contenido de cursos no publicados (7 vías, mig 0375 + edge fns)
La doble auditoría §6 de DGG-115 (3 agentes adversariales) encontró que el gate central de
publicación (mig 0374: RLS cursos + 8 hijas) tenía **side-channels** que lo esquivaban — todos
SECURITY DEFINER o service_role, o sea inmunes a la RLS: (1) **CRÍTICO** `busqueda_global` (0066)
enumeraba id+título+modalidad de TODOS los cursos a cualquier authenticated no-staff (bloque sin
gate; además el GRANT del repo decía anon pero prod tenía un REVOKE a mano sin versionar — se
versionó); (2) **CRÍTICO** `cliente_portal_dashboard.clase_hoy` (0197) anunciaba la HotCard de un
curso oculto y filtraba `link_zoom` + `encuentro_id` crudos; (3) **CRÍTICO** la policy SELECT de
`encuentro_sesiones_compartidas` (0236) usaba `curso_matriculado` → un matriculado en pre-venta
leía los join-URLs de Zoom/Webex; (4) `curso_examen_rendir` (0200) entregaba el examen completo
con matrícula sola; (5) `curso_iniciar_intento`/`curso_marcar_clase_completada` (0316) escribían
progreso sobre cursos ocultos; (6) `curso_encuestas.enc_lectura_matriculados` (0136) leía sin
estado de matrícula ni de curso; (7) las edge fns `zoom-sdk-signature`/`webex-guest-token`
firmaban el acceso al meeting sin mirar publicación. Fix: TODO centralizado en
`private.curso_contenido_accesible` (mig 0375 + v10/v5 de las edge fns) — e2e rollback de 15 ejes:
oculto bloquea las 7 vías, publicado las habilita, cross-user rechazado. **Lección:** cuando una
mig instala un gate nuevo en RLS, la auditoría debe barrer TODAS las vías que bypassean RLS
(RPCs SECURITY DEFINER, policies laterales con criterio viejo, edge fns con service_role): el
criterio de acceso se centraliza en UN helper y los demás lo llaman — nunca se re-implementa
inline. Diferidos documentados (pre-existentes, fuera de alcance): bucket `campus-media` público
(URLs directas sin auth), skew de reloj cliente en la transición programado→publicado, contenido
stale en pantalla si el curso se oculta con el detalle abierto (hasta F5).

### E-GG-149 · El aviso "curso publicado" (v1, mig 0376) moría en su caso principal — atrapado por la refutación §6
La v1 del cron `gg_cursos_publicados_notificar` llamaba a `public.encolar_email(...administracion_id...)`,
que desde el hardening 0350 ejecuta `private.assert_administracion_access`. Bajo pg_cron (postgres,
sin JWT) el assert revienta con 42501 apenas la matrícula tenga `administracion_id` — y el 100% de
las matrículas activas reales lo tienen. La primera publicación real habría fallado CADA HORA en
silencio (transacción atómica: sin mails, push, marca ni alerta), con el job reportando 'succeeded'
solo en corridas vacías. **Mi e2e v1 no lo vio porque las matrículas QA iban SIN administración**
(clase E-GG-42: el bug latente hasta el primer uso real); los DOS refutadores adversariales lo
probaron e2e por separado en el contexto exacto del cron. Adyacencias del mismo veredicto:
(2, lateral pre-existente de 0024) `encolar_email` es ejecutable por cualquier authenticated y con
admin NULL saltea el assert — sirve para disparar templates arbitrarios y para ENVENENAR dedupes
sobre email_queue; no se puede revocar a ciegas (callers legítimos de gerencia/RPCs/flujos
públicos) → hardening en tarea aparte, y el cron dejó de depender de esa superficie; (3) `crearCurso`
insertaba `activo=true` → el curso nacía 'publicado' vacío y el cron le quemaba la marca con 0
matriculados, dejando la pre-venta posterior SIN aviso → los cursos ahora nacen en borrador;
(4) faltaba `p.activo=true` en el loop (avisaba a perfiles dados de baja) y un template inactivo
abortaba la corrida. Fix (mig 0377 + campus.ts): INSERT directo a email_queue (patrón 0369, con
administracion_id y lower()), SIN dedupe envenenable (la atomicidad marca+mails garantiza envío
único), advisory lock, guard de template, filtro de perfiles activos. E2e ronda 2 con la forma
EXACTA de prod (matrícula con administración): 8/8 ✔. **Lección triple:** (a) los datos sintéticos
de un e2e deben copiar la FORMA REAL de los datos de prod (una matrícula sin administración no
existe en la práctica); (b) toda función que corra bajo pg_cron debe auditarse contra los asserts
de tenancy de las RPCs que llama (no hay JWT: is_staff/assert fallan por diseño); (c) un dedupe
apoyado en una tabla alcanzable por otros actores es un vector de supresión — preferir atomicidad.

### E-GG-150 · encolar_email era invocable por cualquier authenticated (vector de templates arbitrarios)
Adyacencia #2 de la refutación §6 de DGG-115b (E-GG-149), fixeada como chunk propio. `public.encolar_email`
(mig 0024) tenía GRANT EXECUTE a `authenticated` y su único gate (`assert_administracion_access`) sólo
corría con `p_administracion_id NOT NULL`. Con admin NULL, CUALQUIER usuario logueado —cliente
(administrador), partner o alumno, no sólo gerencia— podía, manipulando las peticiones (no desde la UI),
encolar CUALQUIER template activo hacia CUALQUIER email con variables/CTA arbitrarios: (a) phishing con el
branding real de Gestión Global (el correo sale del servidor oficial); (b) envenenar el dedupe de crons que
usan email_queue como memoria de "ya avisé", para SUPRIMIR un aviso legítimo. Pre-existente desde 0024;
DGG-115b ya había dejado de depender de la función (mig 0377).
**Mapa de callers (auditado en BD viva ANTES de tocar):** superficie de front viva = SÓLO EmailTemplatesPage
(gerencia·Config) vía sendTestEmail; 17 RPCs/triggers SECURITY DEFINER internos que ejecutan encolar_email
con privilegio del OWNER (postgres), NO del invocador → no dependen del GRANT a authenticated; crons como
postgres (owner); edge functions con service_role. **Fix quirúrgico (mig 0378, cero lógica de negocio
tocada):** (1) wrapper `public.gerencia_encolar_email(...)` con guard `is_staff_or_service`, delega en la
canónica, GRANT a authenticated+service_role; (2) `REVOKE EXECUTE ON encolar_email FROM authenticated,
PUBLIC` (queda postgres+service_role); (3) front pasa por el wrapper; (4) NOTIFY pgrst. El INSERT directo a
email_queue por un cliente ya estaba cerrado por RLS (email_queue_insert_staff · with_check is_staff).
E2e (rollback) 6 ejes: cliente directo DENEGADO, cliente al wrapper DENEGADO, gerente al wrapper OK, caller
interno SECDEF bajo role authenticated no-staff SIGUE encolando, service_role directo OK, 0 overloads (R16).
**Lección:** una función de utilidad SECURITY DEFINER con GRANT amplio a `authenticated` y gate condicional
(sólo-si-hay-tenant) es un vector de templates/side-effects arbitrarios; el candado correcto no es meter un
guard is_staff DENTRO (rompería los callers internos que un cliente dispara legítimamente vía triggers/RPCs
SECDEF — el guard evaluaría el rol del cliente), sino un WRAPPER staff-gated para la superficie directa +
REVOKE del acceso directo, apoyándose en que los internos ejecutan como owner.

### E-GG-150b · Los 2 callers residuales del mismo vector (refutación de 0378)
La refutación adversarial de 0378 + un barrido propio ("¿qué RPC ejecutable por authenticated encola/
inserta email SIN gate is_staff?") encontraron que cerrar `encolar_email` no bastaba: había 2 RPCs MÁS con
template controlable por el caller y sólo gate de tenencia (o ninguno): `lote_consolidado_administracion`
(template arbitrario, destino auto-dirigido a la casilla de la propia admin del cliente — no phishing a
terceros porque `administraciones.email` es is_staff-only, pero superficie residual; 0 callers de app) y
`notify_all_gerentes` (template_slug controlable → spam interno a los gerentes; 0 callers directos, sus 5
callers son triggers/crons SECDEF que corren como owner). Fix (mig 0379): REVOKE EXECUTE de ambas a
authenticated+PUBLIC (queda service_role + owner). Descartados en el barrido (NO vector): next_email_slot
(schema private, no expuesto por PostgREST), solicitud_pedir_docs_revision/solicitud_rechazar (gatean
role='gerente' + template fijo), tramite_pedido_doc_enviar_revision (flujo legítimo de cliente, template
fijo), trg_certificado_celebrar_fn (trigger). E2e rollback: cliente directo a ambas DENEGADO, caller interno
(espejo de trigger) sigue notificando a los gerentes, service OK. **Lección:** cerrar la función-núcleo de un
vector no cierra el vector — hay que barrer TODA la clase (toda RPC alcanzable por el rol no privilegiado que
deje el template/destinatario en manos del caller), no sólo la función que disparó el hallazgo.

> **Nota de despliegue (E-GG-150):** el front cambió de `rpc('encolar_email')` a `rpc('gerencia_encolar_email')`. Por el SW de la PWA, un GERENTE con bundle viejo cacheado podría ver 42501 en el botón "enviar email de prueba" del editor de plantillas hasta recargar (auto-sana al bustear el SW). Sólo gerencia, sólo el test-send, inherente a cualquier rename de RPC; ningún flujo de cliente/partner/alumno afectado. No se mitigó reintroduciendo el GRANT (rompería el cierre) ni tocando las 17 funciones internas (no-quirúrgico).

### E-GG-151 · (DGG-116 · hallazgo de la §6) 2 edge functions re-implementaban el gate de publicación con la lógica vieja de 4 estados
- **Síntoma (latente):** al simplificar el modelo de publicación de cursos a 3 estados (DGG-116, mig 0380), un curso con **visibilidad anticipada** — `activo=true` (check "Visible" puesto) + `publicar_at` (Fecha de inicio) **futura** — deriva a `'publicado'` en BD: RLS expone el contenido, la clase aparece en dashboard/banner/campus y el alumno matriculado la ve. Pero al intentar **entrar al encuentro en vivo** (Zoom/Webex) recibiría **403 `curso_no_publicado`**. El alumno ve la clase en todas las superficies y no puede entrar → ruptura de la consistencia entre superficies.
- **Causa raíz:** `zoom-sdk-signature/index.ts` y `webex-guest-token/index.ts` **re-implementan** el gate de publicación en TypeScript (por performance, para no llamar al derivador) con la fórmula vieja `publicado = activo && (!publicar_at || publicar_at<=now)`. Eso espejaba el modelo de 4 estados (donde `publicar_at` futuro RETENÍA la visibilidad = 'programado'). DGG-116 eliminó esa retención pero los dos edges quedaron en la fórmula vieja. **El grep de cierre de la mig 0380 fue scopeado a consumidores SQL** ("ningún consumidor compara con 'borrador'/'programado'") y por eso NO los vio: los edges no referencian el nombre del derivador ni los literales de estado, así que escaparon a todo el barrido SQL. Reachability real al momento del fix = 0 (ningún curso vivo usa `publicar_at`), pero es exactamente el caso de uso estrella de la feature → bug latente clásico (lección E-GG-42: el bug que se manifiesta con el primer uso real).
- **Fix:** en ambos edges, `const publicado = !!curso?.activo;` (quitar la condición `publicar_at`), espejando el derivador de 3 estados. `finalizado` (despublicar_at<=now) se sigue calculando aparte → un matriculado conserva acceso post-fin (DGG-82) y un `no_visible` (activo=false) sigue recibiendo 403 (coherente con la RLS de las tablas hijas, que no expone contenido a cursos no visibles). Deployados: zoom-sdk-signature v11 (verify_jwt=true), webex-guest-token v6 (verify_jwt=false); config preservada.
- **Lección:** cuando un valor derivado en BD tiene ESPEJOS en otras runtimes (edge functions en TS, front), el smoke de cierre de una migración que cambia la derivación NO puede scopearse sólo a SQL — hay que grepear TODO el repo (edges + front) por la lógica re-implementada, no sólo por el nombre de la función o los literales. La doble §6 (Agente A) lo cazó justamente porque su foco incluía "objetos que re-implementan el estado", no sólo "objetos que llaman al derivador".

### E-GG-152 · (reporte de JL) La observación interna del wizard de activación se perdía silenciosamente ("Categoría inválida")
- **Síntoma:** al completar el wizard de activación de una solicitud, JL vio "observaciones" en 3 casos (D´Imperio 14:14, Trotta 14:20, PALOPOLO 14:31 del 23/07): dos rotuladas como el paso "Registra observación en el tracking" y una como "Categoría inválida". Los 3 son el MISMO problema, transcripto con distinto detalle.
- **Causa raíz:** el paso 1b del `ProcesadorFinal.tsx` (registrar la observación interna que la gerencia carga en el paso "Tracking") llamaba `agregarLinea(..., { categoria: 'alta', ... })` → `rpc('tracking_agregar_linea')`. La RPC valida `p_categoria` contra `tracking_categorias_config`, y **`'alta'` NO está en el catálogo** (17 slugs válidos: seguimiento_interno, gestor_avance, aprobacion, cierre, custom, etc. — ninguno 'alta'). La RPC rechaza con `RAISE EXCEPTION 'Categoría inválida: alta'` (ERRCODE 22023). Como el paso es `bestEffort: true`, NO frena el trámite — pero la observación que la gerencia escribió **se perdía sin aviso claro** (sólo el warning). Bug PRE-EXISTENTE, sin relación con DGG-116: `SELECT count(*) FROM tracking_lineas WHERE categoria='alta'` = **0 en toda la historia** → nunca funcionó desde que se escribió el paso. El resto del wizard (alta de cliente + apertura del trámite + matrícula del curso + línea de apertura automática `seguimiento_interno` visible) se completó correctamente en los 3 casos.
- **Fix:** `categoria: 'alta'` → `categoria: 'seguimiento_interno'` (misma categoría que usa la línea de apertura automática, acá con `visible_cliente=false` para que sea nota interna). Es la única aparición de `categoria: 'alta'` en todo el repo. Categoría verificada válida (las 3 líneas de apertura de hoy la usan con éxito).
- **Dato para operación:** las 3 observaciones que JL escribió NO quedaron guardadas (nunca llegaron a la BD). Hay que re-cargarlas a mano en cada trámite (D´Imperio `11fe0d59`, Trotta `b464fdec`, PALOPOLO `48eaa4e0`). El texto no es recuperable porque el INSERT fue rechazado antes de persistir.
- **Lección:** las categorías de tracking pasaron a ser un catálogo en BD (`tracking_categorias_config`), pero un caller en el front todavía usaba un slug legacy hardcodeado que nunca migró. Todo slug de categoría escrito a mano en el código debe existir en el catálogo — o mejor, exponer las categorías válidas como constante/type compartido para que el compilador lo cace.

### E-GG-153 · (reporte de JL) El paso Cobranza del wizard no permitía cargar fecha ni N° de transferencia/comprobante
- **Síntoma:** al cobrar en el wizard de activación (paso "Comprobante y cobranza"), JL no encontraba dónde registrar (a) la fecha real de la transferencia y (b) el N° de transferencia/comprobante. Terminaba anotándolos en el campo "Observaciones" del paso Tracking (ver E-GG-152), que además se perdía.
- **Causa raíz:** el paso Comprobante sólo capturaba modo de cobro, monto, caja, categoría y partner. En `ProcesadorFinal` la cobranza se registraba con `fecha: hoy()` (hardcodeada) y `referencia: ''` (vacía). Sin embargo, la RPC `registrar_cobranza_comprobante` YA aceptaba `p_fecha` y `p_referencia` y los persistía en `movimientos.fecha` / `movimientos.referencia` (con `NULLIF(trim(),'')`) — sólo que el wizard nunca los pasaba. NO era falta de modelo: era falta de captura en la UI.
- **Fix (100% front, sin migración):** se agregaron 2 campos al bloque Cobranza del wizard — **"Fecha del pago"** (date, required, default hoy, editable — puede diferir de la fecha del comprobante) y **"N° de comprobante / transferencia"** (text, opcional). `ComprobanteState` sumó `fechaPago` + `referencia`; `ProcesadorFinal` ahora pasa `fecha: c.fechaPago || hoy()` y `referencia: c.referencia?.trim() || ''`. La cobranza queda en `movimientos` con la fecha real y el número, visibles en el extracto/ficha del cliente y en el módulo de Finanzas.
- **Verificado:** e2e con datos reales (rollback) — `registrar_cobranza_comprobante(..., '2026-07-20', ..., '945418')` deja el movimiento con `fecha=2026-07-20` y `referencia=945418` (no `hoy()` ni vacío). Build limpio + prueba en vivo del wizard.
- **Lección:** cuando la RPC ya expone parámetros que el front descarta con valores hardcodeados, el gap es de UI, no de modelo — grepear qué parámetros de la RPC se pasan constantes revela features "a medio cablear".

### E-GG-154 · (reporte de Pablo) Los cards de cajas y KPIs de Finanzas redondeaban los centavos → cifra inexacta para conciliar
- **Síntoma:** el card "MP. Gestión Global" del dashboard de Finanzas mostraba `$ 3.074.548` cuando el saldo real en BD era `$ 3.074.548,26`. Para conciliación bancaria una cifra redondeada es una cifra incorrecta.
- **Causa raíz:** 5 formatters locales `formatMoney` con `maximumFractionDigits: 0` (copy-paste del mismo patrón) en `FinanzasDashboardPage`, `FinanzasAdminPage`, `FinanzasReportesPage`, `TransferenciaModal` e `ImportadorExtractoModal`. La tabla de movimientos usaba `formatMonto` (2 decimales) — la MISMA cifra se veía distinta según la superficie, violando el canon de consistencia contable.
- **Fix (100% front):** (a) los 5 formatters pasaron a `minimumFractionDigits: 2, maximumFractionDigits: 2` (exports PDF/XLS, selects, tablas y confirms ahora exactos); (b) en el dashboard se agregó `MoneySup` — renderiza los centavos en superíndice (`<sup>` a 0.62em, idea de Pablo) para no comerse el ancho del card — aplicado a los 4 KPIs y a los cards de "Cajas activas"; (c) `KpiCard.value` pasó de `string` a `ReactNode`. El branch `compact` de ReportesPage (ejes de gráficos, `$ 3,1 M`) se mantuvo: los ejes aproximan por diseño.
- **Adyacencias cazadas por la triple auditoría §6:** (1) `PasoGestoria.tsx` mostraba el MISMO saldo de caja con `toLocaleString('es-AR')` sin decimales fijos (0-3 decimales variables) → formato canónico `formatMoneyExact`; (2) los KpiCard del dashboard desbordaban 9px a 360px (medido en vivo con scrollWidth) → `text-base sm:text-xl`; (3) tablas Flujo/Comparativo de Reportes y preview del importador sin `overflow-x-auto`; (4) columna Monto del PDF export con width fijo 12% → 14%.
- **Verificado:** build limpio + live QA sobre el bundle final deployado (footer vb251435, gerente QA efímero, 0 residuos) comparando contra `SELECT saldo FROM cajas_con_saldo` (3.074.548,26 / 880.000,00 / 0) — cards y KPIs exactos al centavo con `<sup>`, desktop y mobile 360 sin desbordes (0 overflows medidos), consola limpia, tabla de movimientos intacta.
- **Lección:** un formatter de moneda con `maximumFractionDigits: 0` sólo es válido para cifras decorativas (KPIs de volumen, ejes). En cualquier superficie de conciliación (saldos de caja, extractos, reportes contables) es un bug de exactitud. Smell check: `grep "maximumFractionDigits: 0"` sobre módulos financieros.

### E-GG-155 · (reporte de Pablo y JL) Deslogueos recurrentes al retomar el trabajo — DOS causas, la dominante invisible para el server
- **Síntoma:** JL y Pablo quedaban deslogueados 1-2 veces/día, siempre al retomar la actividad (mañana, post-almuerzo). El audit_log mostraba re-logins forzados; las sesiones rotaban perfecto 14-24h cuando nadie las tocaba.
- **Causa raíz A (la dominante, cazada por el e2e en vivo · E-GG-155b):** al abrir la app con el access token vencido (pausa >1h), el boot refrescaba OK (200 del server) pero `INITIAL_SESSION` —que auth-js SIEMPRE emite con sesión null al suscribirse, porque usamos `persistSession:false`— pasaba por el bloque de persistencia del handler y **wipeaba `gg.auth.session`**; el guard anti-resurrección de E-GG-144 veía el storage vacío y **descartaba la sesión válida recién refrescada** → "se me cerró la sesión". Pre-existente desde E-GG-144, CERO rastro de error en el server (los re-logins "sin 400"). Fix: el handler solo toca el storage en `SIGNED_IN`/`SIGNED_OUT`/`TOKEN_REFRESHED`.
- **Causa raíz B (la del diagnóstico inicial):** pestañas/PWA "zombies" abiertas por días corren un bundle pre-E-GG-144 en RAM (sin lock cross-tab) → rotan el refresh token por afuera → GoTrue detecta reuso fuera de la ventana de 10s → revoca la FAMILIA → las pestañas sanas reciben 400 y deslogueaban al instante. El fallback offline del SW agravaba: PWA abriendo antes de que vuelva el WiFi recibía un index añejo con bundle pre-fix.
- **Fix (3 frentes + hallazgos §6):**
  1. **AuthContext**: `refreshInFlightRef` difiere el SIGNED_OUT que auth-js emite durante un refresh en vuelo (el storage llega intacto al path del 400); ante 400: adopción del token de otra pestaña → retry único por token (1.5s; boot 1.2s) → logout limpio solo al segundo 400. Sin loops (verificado contra auth-js 2.106).
  2. **Anti-zombie (SW gg-v2 + main.tsx)**: `reg.update()` al ganar visibilidad; `controllerchange` → auto-reload (inmediato si oculta, diferido al ocultarse si visible; nunca con Drawer/Modal abierto ni en /restablecer); el SW navega los clients ocultos de bundle viejo (ping/pong paralelo: los nuevos responden y se autogestionan). `updateViaCache:'none'` + Cache-Control explícito del SW en vercel.json. Nadie vuelve a quedar clavado en un bundle viejo.
  3. **loadProfile** (hipótesis alternativa del refutador §6): una RE-carga de perfil fallida (3 timeouts con red lenta post-suspensión, ~30s) ya no tumba una sesión operando — conserva el perfil en memoria y reintenta al próximo ciclo. Ese signOut también deslogueaba sin 400. Bonus: `accesoRevocado` se auto-limpia sin depender del handler (el catch prometía limpiar storage y no lo hacía).
- **Verificado (e2e en vivo sobre el bundle deployado, QA efímero, 0 residuos):** Test A access vencido + reload → **sesión rotada, sigue logueado** (el flujo matutino, antes moría); Test B dos pestañas en carrera de refresh → ambas vivas; Test C token corrupto → exactamente 2 intentos (retry 1.2s medido: 1129ms/2484ms) → logout limpio sin loop; Test 0 SW gg-v2 se instala y purga gg-v1 sin intervención manual.
- **Lección doble:** (1) el "ejercitar" del §6 vale oro: la causa A era invisible a TODA lectura estática (el server devolvía 200; el cliente tiraba la sesión buena) y solo apareció al probar en vivo "access vencido + reload" — un flujo que ningún QA había ejercitado porque los logins de prueba siempre nacen frescos. (2) Un handler de eventos de auth que persiste "cualquier evento" es una bomba: cada evento nuevo de la librería (INITIAL_SESSION) se convierte en un side-effect no diseñado. Gatear SIEMPRE por lista blanca de eventos.

### E-GG-156 · (reporte de Pablo) "Corregir mail de acceso": mail al correo muerto + avisito en vez de bienvenida + semáforo stale
- **Síntoma (captura de Pablo, caso Nogueira 24/07):** tras corregir el email de acceso, el sistema envió un aviso al correo VIEJO (el que justamente estaba muerto) y al correo nuevo le llegó un avisito sin credenciales, cuando la gerencia — viendo el semáforo amarillo — esperaba la bienvenida con contraseña.
- **Causas raíz (tres, una por capa):**
  1. **Diseño (edge):** el "aviso de seguridad al mail anterior" (§6 A#8 de DGG-117) copiaba un patrón estándar de cambio de credenciales sin pesar el negocio: acá el correo viejo está MUERTO por definición del caso de uso — escribirle solo genera otro rebote, ruido en el banner de rebotes y confusión.
  2. **Contenido (template):** el mail del caso "nunca ingresó" llevaba la contraseña pero como avisito, no como la bienvenida canónica completa (pedido explícito de Pablo: breve mención del cambio + todo el texto de bienvenida de siempre).
  3. **UI (forense):** el semáforo de la ficha estaba STALE — Nogueira había ingresado al portal a las 15:52, cuatro horas ANTES de que JL corriera el asistente (19:45) con la ficha abierta de antes. La edge actuó bien según el estado real (ya ingresó → no pisar la contraseña que el cliente ya usó → solo aviso), pero nadie se lo dijo a la gerencia.
- **Fix (edge v3 + mig 0383 + ficha):** (1) eliminado el envío al correo anterior — el asistente escribe SOLO a la casilla nueva; (2) template `acceso-email-actualizado` reescrito como la bienvenida completa (estructura canónica de `bienvenida-administracion`: credenciales + beneficios + link + recomendación de cambio de contraseña) con una línea del cambio de usuario; el `-aviso` queda únicamente para "ya ingresó" (contraseña intacta — es imposible reenviarla porque no se almacena en claro; solo podemos regenerarla, y pisársela a alguien que la conoce es peor); (3) el asistente re-consulta `cliente_acceso_estado` AL MOMENTO de operar, sincroniza el semáforo y anuncia exactamente qué va a recibir el cliente antes de confirmar.
- **Verificado (e2e real de ambos branches con QA efímero, 0 residuos):** nunca-ingresó → exactamente 1 mail, al nuevo, template bienvenida CON `password_temporal`; ya-ingresó → exactamente 1 mail, al nuevo, `-aviso` SIN password; **0 mails al correo viejo en ambos**; login+ficha actualizados en ambos. Live QA del asistente en el bundle deployado.
- **Pendiente derivado (Pablo, para otra etapa):** blanqueo de contraseña iniciado por gerencia para el caso "ya ingresó y la olvidó" (hoy el camino es "¿Olvidaste tu contraseña?" del login, que depende del email de acceso ya corregido).
- **Lección:** los patrones "estándar" de seguridad (avisar al mail viejo) no se importan sin pesar el caso de uso del negocio; y toda acción de gerencia cuyo efecto depende de un ESTADO debe re-consultarlo al momento de ejecutar y anunciar el efecto — el semáforo pintado N horas atrás no es el estado.

### E-GG-157 · Blanqueo de contraseña por gerencia (pedido de Pablo) + cierre del vector de escalación en las 3 edges de acceso
- **Qué es:** botón "Blanquear contraseña" en la ficha del cliente — genera una contraseña nueva (la actual deja de servir) y el cliente la recibe en su email de LOGIN vigente con formato bienvenida ("blanqueamos tu contraseña y generamos esta nueva"). Camino PARALELO y exclusivo de gerencia respecto del "¿Olvidaste tu contraseña?" del login (intacto para autoservicio). Caso de uso: el cliente ya ingresó, olvidó su clave, y llama a la gerencia.
- **Piezas:** edge `blanquear-password` (staff-gate real, calco del patrón probado de reenviar-bienvenida) + template `acceso-password-blanqueada` (mig 0384, estructura bienvenida canónica) + botón en la ficha con estado FRESCO (lección E-GG-156: anuncia si "ya ingresó" o no antes de confirmar) y disabled cruzado con Reenviar/Corregir.
- **Hallazgo §6 cerrado en el mismo chunk (sistémico, pre-existente de DGG-117):** las edges de acceso resolvían el target SOLO por `administraciones.user_id` sin validar el ROL del usuario destino → una ficha con `user_id` apuntado a un gerente permitía pisarle la contraseña (lockout) o —peor, vía corregir-email-acceso— cambiarle el email de login. Fix en LAS TRES edges (blanquear v2, reenviar-bienvenida v2, corregir-email-acceso v4): guard anti-escalación `profiles.role='administrador'` sobre el user_id resuelto + rechazo explícito de clientes en estado 'baja' (defensa en profundidad del gating que el front ya hacía).
- **Verificado (e2e real, QA efímero, 0 residuos):** password vieja 200 → blanqueo → password vieja **400** / password nueva del mail **200** (login real con ambas); 1 solo mail al login vigente con template y password correctos; ficha manipulada (user_id=gerente QA) → **409 rechazada** con la contraseña del gerente intacta; ficha legítima → 200. Live QA del botón en el bundle deployado.
- **Lección:** toda edge que muta credenciales debe validar no solo QUIÉN llama (staff-gate) sino QUIÉN es el target (rol del usuario destino) — el puntero `user_id` de una fila editable no es una autorización.

### E-GG-158 · (reporte de Pablo) Los cards de aviso del Inicio de gerencia no se podían descartar
- **Síntoma:** el banner "Emails rebotados" no tenía X y quedaba 7 días fijo (mostrando incluso rebotes históricos ya resueltos, como el del correo viejo de Nogueira del flujo eliminado en E-GG-156); los demás banners de aviso (solicitudes, pagos informados, docs del cliente, aportes de gestoría) tampoco tenían X — solo desaparecían cuando la acción de negocio vaciaba la lista.
- **Causa raíz:** los 5 widgets-banner del Inicio se diseñaron "persistentes mientras haya items", sin mecanismo de descarte. Para clientes la reiteración es deseable; el gerente debe poder decidir cuándo dejar de ver un aviso (pedido explícito de Pablo).
- **Fix:** hook compartido `useCardDismiss(key)` (localStorage por navegador — preferencia visual, no estado de negocio) + X en los 5 banners con semántica "ocultar HASTA QUE HAYA NOVEDADES": la X guarda el instante del descarte y el card solo reaparece con items posteriores — nunca se pierde un aviso nuevo. En NuevasSolicitudes, si hay pendientes pero todas descartadas NO se muestra la barra "Todo al día" (sería mentira). `AlarmasHoyWidget` queda deliberadamente sin X: su mecanismo correcto es "Postergar +N días" por alarma (ocultar recordatorios de vencimientos en bloque sería peligroso).
- **Verificado:** build limpio + live QA en prod: la X del banner de rebotados descarta el rebote real de Nogueira y NO vuelve tras recargar; un item nuevo posterior revive el card (verificado por diseño del filtro + e2e visual).
- **Lección:** todo banner de aviso permanente necesita responder dos preguntas desde el diseño: cuándo aparece Y cuándo el usuario puede decidir dejar de verlo — con la garantía de que las novedades siempre reviven el aviso.

### E-GG-159 · (reporte de JL vía Pablo) La cuenta corriente decía "servicios" en vez de QUÉ servicio se contrató
- **Síntoma:** la línea de cargo del extracto (ficha del cliente Y portal) mostraba "X 00001-00000006 · servicios" — el CONCEPTO FISCAL del comprobante (el rótulo ARCA servicios/productos) — mientras Facturación mostraba bien el detalle ("Curso de Capacitación Inicial o Formación (Pcia. de Bs. As.)"). Canon de Pablo: única fuente de verdad — todas las superficies deben dejar constancia del servicio contratado; "después de todo, todos son servicios".
- **Causa raíz:** la RPC `cuenta_corriente_extracto` (que ES la fuente única — la consumen gerencia, portal, PDF de cta cte y extracto de orden) concatenaba `c.concepto` en el branch del cargo. Irónicamente, la MISMA RPC ya tenía la cascada correcta escrita para "Saldo a favor" (W8-2): servicio → items → trámite → concepto.
- **Fix (mig 0385):** el branch del cargo usa la misma cascada canónica: `servicios.nombre` (por servicio_id) → `string_agg(items_comprobantes.descripcion)` (el detalle facturado, idéntico a Facturación) → `tramites.titulo` → concepto fiscal como último recurso. Como la descripción se deriva EN LECTURA, todos los históricos quedaron corregidos sin backfill, y las 4 superficies heredan el fix sin tocar el front.
- **Verificado:** smoke e2e (R18) con los 2 casos exactos de JL — comprobantes nº 6 y 8 muestran el nombre del curso con debe/haber/saldos idénticos; barrido integral de los 10 cargos del sistema → 0 quedaron con rótulo fiscal; smoke de overloads (R16) → 0; live QA en prod sobre la ficha real (extracto con el nombre del curso, mismos importes).
- **Lección:** cuando una RPC compone descripciones para humanos, el campo fiscal/técnico nunca es la primera opción — y si la cascada correcta ya existe en otro branch de la misma función, la inconsistencia entre branches es el smell a auditar.
- **Cierre §6 completo (mig 0386, 25/07)** — la doble auditoría a fondo (2 agentes + ejercicio e2e con clones de comprobantes reales) sobre 0385 encontró y cerró:
  - **GAP borde C:** un item con descripción vacía (`''`) hacía que `string_agg` devolviera `''` (no NULL) → la COALESCE no caía al siguiente escalón y quedaba `"X 00001-… · "` colgante. Fix: subquery con `NULLIF(trim(...),'')` + `GROUP BY` (dedupe de descripciones repetidas, orden estable por `MIN(orden)`) + filtro de NULL.
  - **Refinamientos en AMBOS laterales** (cargo + origen de saldo a favor): trim/NULLIF en los 4 escalones y en el resultado; trámites con `ORDER BY created_at, id` determinístico + coherencia de tenencia (`t.administracion_id` NULL o = la del comprobante); lateral "ori" con guard explícito `c.administracion_id = p_administracion_id`; truncado con elipsis visible (`…`) en vez de corte seco a 160.
  - **E2e de 4 casos borde** (clones rollback del comprobante real nº 6): multi-item con duplicado y blanco → `"Consultoría jurídica + Inscripción matrícula RPAC"` (dedupeado, sin blanco); sin nada → concepto; item vacío → cae limpio a concepto (GAP resuelto); item de 200 chars → 160 con `…`. Barrido 10/10 cargos reales intactos, saldos idénticos, 18 ms (R11), 0 overloads (R16), 0 residuos QA.
  - **Live QA del PORTAL del cliente** (faltaba — solo se había probado la ficha de gerencia): usuario QA efímero administrador → `/portal/cuenta-corriente` de Nogueira muestra `"X 00001-00000006 · Curso de Capacitación Inicial o Formación (Pcia. de Bs. As.)"` con saldos coherentes, consola limpia, desktop + mobile 360px. Usuario QA borrado (0 filas verificado).
  - De paso, la auditoría destapó **E-GG-160** (abajo) — una RPC rota en prod desde su origen.

### E-GG-160 · RPC `partner_rendicion_movimientos` rota desde su origen: joineaba una tabla que jamás existió
- **Síntoma:** ninguno visible — y ESO es el bug. La RPC de la rendición del portal del partner (`PartnerPortalPage` → `fetchPartnerMovimientos`) referenciaba `public.comprobante_items`, tabla que NUNCA existió (la real es `items_comprobantes`, mig 0004). Nació rota en la mig 0118 y se re-deployó rota en la 0250.
- **Por qué nunca explotó (tormenta perfecta de 3 factores):** (1) plpgsql compila cada statement recién al ejecutarlo (lección E-GG-42/R18) → las migs aplicaron sin error; (2) el guard "solo partner o staff" hace `RETURN` vacío para staff ANTES del statement roto → todo QA hecho con gerentes pasó sin tocarlo; (3) hoy no existe ningún usuario con rol partner (0 profiles con partner_id) → nadie pudo ejecutar jamás el path roto. Evidencia ejercitada pre-fix (rol-swap partner dentro de una transacción con rollback): `42P01 relation "public.comprobante_items" does not exist`.
- **Segunda bomba latente en la misma función:** las referencias sin calificar (`atribucion_id`, `fecha`…) dentro de los CTEs colisionan con las columnas de `RETURNS TABLE` (variables plpgsql) → 42702 "ambiguous" en runtime. Tampoco se observó nunca por el mismo motivo.
- **Fix (mig 0386):** reemplazo del join fantasma (que además multiplicaba filas por item y "elegía" servicio por orden alfabético vía DISTINCT ON) por la **cascada canónica de E-GG-159** (servicio → items dedupeados → trámite → concepto) en un lateral de 1 fila por atribución, y TODAS las referencias calificadas (b./d./o.). El DISTINCT ON queda como red de seguridad.
- **Verificado:** ejercicio e2e con atribución sintética sobre el comprobante real nº 6 (rollback): la sábana devuelve `serv: Curso de Capacitación Inicial o Formación (Pcia. de Bs. As.)`, label, montos y saldo running correctos; path staff sigue devolviendo vacío; 0 overloads; 0 residuos.
- **Lección:** una RPC que "nunca falló" no es una RPC probada — si su guard de rol corta antes del cuerpo, todo smoke hecho con otro rol es teatro. Toda RPC con branch por rol exige un e2e POR CADA ROL que la alcanza (acá: partner), no solo con el rol de quien la testea. Refuerza R18: el smoke debe EJECUTAR el statement, no solo aplicar la mig.

### E-GG-161 · matricula_cumple_encuesta rebotaba al SISTEMA — cron de emisión de certificados roto en silencio desde 0227
- **Síntoma:** ninguno visible (otra vez, ESO es el bug). Descubierto por el e2e de DGG-119: el checklist de Selalle quedó 3/3 y el certificado no se emitía.
- **Causa raíz:** el guard de `matricula_cumple_encuesta` (0227) exige staff O dueño, pero los llamadores internos corren sin JWT (`auth.uid()` NULL): el cron backstop `gg_campus_emitir_certificados_pendientes` (pg_cron cada 5 min) rebotaba en 42501 para TODA matrícula, y el best-effort de 0229 lo tragaba sin log útil. Compensación mutua perversa: el trigger de emisión por tilde del gerente tampoco emite (la RPC interna no tiene grant para authenticated — by design), y "lo cubría el cron"... que estaba roto.
- **Fix (mig 0391):** `auth.uid() IS NULL` = contexto interno permitido (inalcanzable desde PostgREST). Staff/dueño igual; terceros autenticados siguen en 42501. Re-disparo del backstop → primer certificado de curso real emitido (Selalle, GG-FORM-2026-859AD8).
- **Lección:** (1) un best-effort sin telemetría es un tragadero de bugs — loggear SIEMPRE el SQLERRM aunque no se propague (0229 hace `NULL` pelado); (2) toda función con guard de identidad que pueda ser llamada por cron/trigger necesita la rama de contexto sistema, y su e2e debe ejecutarse TAMBIÉN sin JWT (refuerza E-GG-160: e2e por CADA contexto que alcanza el código).

### E-GG-162 · El checklist de condiciones no se sembraba al matricular — gate de certificado salteable para matrículas nuevas
- **Síntoma:** ninguno aún (cazado por la §6 adversarial de DGG-119 ANTES de que existiera una víctima real). El auditor probó e2e: alta nueva → 0 filas de checklist → responder SOLO la encuesta → certificado emitido (sin examen, sin pago).
- **Causa raíz:** el seed de matricula_condiciones de la mig 0390 fue one-shot histórico; ningún trigger sembraba las filas al matricular (las syncs canónicas insertan la fila recién AL CUMPLIRSE) y el gate de emisión cuenta sobre las filas existentes → gate más laxo que lo configurado para todo alta futuro. El aviso de retención (AFTER UPDATE) tampoco disparaba jamás para nuevas.
- **Fix (mig 0392):** trigger AFTER INSERT en curso_matriculas (siembra todas las condiciones activas + put-al-día con syncs canónicas), trigger en curso_condiciones_config (activar una condición siembra en todas las matrículas del curso), upsert también en la rama no-completo del sync de pago. Además §6 B#3: `matricula_set_estado_pago` al salir de pago_completo destilda la condición aunque el tilde fuera manual (la decisión explícita del gerente manda, auditada), y `curso_registrar_pago` compara monto vs precio_lista (un pago parcial ya no declara pago completo).
- **Verificado:** re-ejercicio del escenario exacto del bypass con rollback: filas sembradas 3/3, solo-encuesta NO emite, aviso dispara (2 mails + marca), certificado retenido.
- **Lección:** un seed one-shot en una mig NUNCA reemplaza el invariante estructural (trigger). Si el gate cuenta "filas cumplidas vs filas existentes", la existencia de las filas ES parte del contrato de seguridad.

### E-GG-163 · Reconciliación de asistencia Zoom: el "matching por nombre" nunca existió y sellaba en vacío
- **Síntoma (reporte de Pablo, 2ª vez):** encuentro del 27/07 finalizado, 34 personas en la sala, 82 eventos webhook registrados — y 0 presentes tras el cierre. La reconciliación figuraba "hecha" (asistencia_reconciliada_at seteado a los 26 segundos del fin).
- **Causa raíz (doble):** (1) el diseño de E-GG-145 prometía matching por NOMBRE contra el reporte de Zoom, pero la RPC solo matcheaba customer_key + email — y los invitados de Zoom llegan SIN email (lección ya documentada en E-GG-145) → 0 matches garantizado para todo el que entra por link crudo. (2) La RPC sellaba `asistencia_reconciliada_at` SIEMPRE, aun con payload vacío o 0 matches → `zoom_encuentros_pendientes_reconciliar` (filtra por NULL) nunca reintentaba.
- **Fix definitivo (mig 0393):** (a) 3er escalón de matching por NOMBRE normalizado (sin tildes/signos, tokens en cualquier orden, contención de conjuntos, y SOLO con candidato único — ambiguos como "Olga" van a pase manual, jamás se adivina); (b) la RPC fusiona SIEMPRE los eventos webhook propios (`curso_encuentro_zoom_eventos`: user_name + join/leave que ya viven en nuestra BD) con el reporte de la API → independencia total del reporte de Zoom; (c) sellado honesto: no se sella sin participantes ni antes de 10 min del cierre — el cron de 15 min reintenta hasta reconciliar de verdad.
- **Verificado:** ensayo en rollback con los datos reales del 27/07 (payload de API vacío = peor caso): 6/6 alumnos matcheados por nombre desde los eventos propios — Althabe ("renan agustin althabe. mat 333") 92min ✓, Palópolo (tilde) ✓, Marsiglia (orden invertido) ✓, Webb ✓, Marzal ✓ presentes; Amado 11min → presente=false (umbral 50% funcionando). Corrida EN FIRME: 6 asistencias registradas, 34 externos FundPlata a pase manual, sellado. Retroactiva del 22/07: sin eventos webhook de esa fecha (el log nació después) → re-sellado con su presente manual original.
- **Lección:** si un diseño promete un mecanismo (matching por nombre), el e2e de cierre debe ejercitar ESE mecanismo con el dato real adverso (invitados sin email), no el camino feliz. Y una marca de "hecho" que se estampa sin verificar resultado convierte cualquier fallo en permanente e invisible.

### E-GG-164 · (reporte de JL) Wizard de activación: "Siguiente / Comenzar proceso no se habilita" — el candado del chequeo anti-duplicado quedaba clavado
- **Síntoma:** en el paso 2 (Documentación), con un doc marcado Incorrecto + opción elegida + observación completa, el botón Siguiente (Pedir documentación y avanzar) o Comenzar proceso (Rechazar) seguía deshabilitado. Flujo bloqueado.
- **Causa raíz (NO era la validación):** la validación del paso 2 se probó correcta montando el componente real (reproducción imposible por esa vía). El bug real: `comenzarProceso()` (gate anti-duplicado DGG-89) hacía `await buscarTramiteDuplicado()` sin timeout ni catch; si la request quedaba colgada (red stalled / auth-lock de supabase-js, familia E-GG-155 que ya sufrió JL), el `finally` nunca corría y `verificandoDup` quedaba `true` PARA SIEMPRE — y ese flag deshabilita el ÚNICO botón de avance de TODOS los pasos. Un solo click colgado en el paso final contaminaba el wizard entero, incluido el paso 2. Reproducido 1:1 stalleando la request.
- **Fix:** `Promise.race` con timeout de 8s + catch → fail-open del soft-gate (su peor degradación = no mostrar el aviso de duplicado, que es lo que ya pasaba con `dup.ok=false`); `verificandoDup` siempre vuelve a false.
- **Hallazgo crítico de la §6 SOBRE el propio fix (cerrado en el mismo commit):** con el timeout garantizado, si el usuario clickeaba Atrás durante los 8s, el `goNext()` diferido (closure con `esPasoFinal=true` congelado) lanzaba el ProcesadorFinal desde otro paso con el estado a medio editar. Fix: Atrás/Cancelar/dots del Stepper deshabilitados mientras corre el chequeo.
- **Verificado:** e2e BD del circuito completo con rollback forzado (solicitud sintética → `solicitud_activar` crea cliente+trámite ✓ → `tramite_pedido_doc_crear` crea pedido+item ✓ + 4 emails encolados ✓; banner/push requieren el usuario del portal, que en el flujo real el ProcesadorFinal crea ANTES del pedido — orden verificado); live QA en prod con la solicitud real de Catelli: ambos casos habilitan (Siguiente ✓, Comenzar proceso ✓), cancelado sin procesar, solicitud intacta.
- **Lección:** todo `await` de red detrás de un flag de loading que deshabilita UI necesita timeout + catch (el patrón puede existir en otros modales — sweep pendiente si Pablo lo pide); y un fix que convierte un colgado en un disparo diferido debe congelar la navegación mientras espera.

### E-GG-165 · (reporte de JL) Resumen de cuenta del partner ordenaba con lo más nuevo abajo
- **Síntoma:** la sábana del partner (gerencia + portal FundPlata) listaba cronológico ascendente → lo más nuevo quedaba al fondo. Las cajas ya habían sido corregidas (0341) y el extracto de cta.cte también (E-GG-122); este componente quedó fuera de aquel barrido.
- **Causa raíz:** la RPC `partner_sabana` devuelve ASC porque el saldo corrido por fila se computa con window function en ese orden (correcto y necesario), y `SabanaPartner.tsx` pintaba el array tal cual llegaba.
- **Fix (patrón E-GG-122, presentación-only):** `displayLineas = useMemo(() => [...lineas].reverse(), [lineas])` en tabla + exports PDF/XLS. La RPC y los KPIs NO se tocan (`kpis.saldo` sigue leyendo `lineas[length-1]` sobre el array ASC). Un solo componente compartido → gerencia y portal heredan a la vez.
- **Verificado:** §6 adversarial OK sin hallazgos (censo de consumidores completo, exports coherentes, bordes [] y [x]); live QA: primera fila 28/07 con saldo $711.167,75 == KPI, 13 filas, mobile 360 sin overflow.
- **Lección:** los barridos de presentación (newest-first) deben inventariar TODAS las superficies con saldo corrido, no solo las reportadas — la sábana del partner esperó 3 semanas a que JL la viera.

### E-GG-166 · (reporte de JL) Certificado del curso con el nombre del alumno cortado a la mitad
- **Síntoma:** el PDF del certificado de Selalle (GG-FORM-2026-859AD8) mostraba solo la mitad superior de las letras del nombre.
- **Causa raíz:** en `CertificadoPremium` el div del nombre es el ÚNICO hijo flex con `overflow:hidden` (guard horizontal deliberado) → su "automatic minimum size" es 0 → cuando el título del curso envuelve a 2+ líneas (el asincrónico: 56 chars), flexbox le descarga TODO el espacio negativo de la columna de altura fija y recorta los glifos. En el raster del PDF es peor: `skipFonts` (E-GG-95) usa fuentes fallback más anchas que pueden sumar una línea extra al título. Por eso "en pantalla se veía bien".
- **Fix:** (1) `flexShrink: 0` en el div del nombre — el excedente se derrama al padding inferior (300px de aire), verificado sin pisar firmas; (2) fontSize por ancho ESTIMADO determinístico (mayúscula ~0.75em, minúscula ~0.52em, espacio ~0.35em, margen 10%, piso 30px — calibrado con harness de 11 escenarios) que reemplaza el truncado silencioso con "…" de nombres largos; la fórmula por CANTIDAD de caracteres se descartó porque los nombres en MAYÚSCULAS truncaban igual (~40% más anchos).
- **Regenerar/re-descargar:** el PDF del curso se genera on-the-fly en cada descarga (pdf_storage_path NULL, el email manda link, no adjunto) → con el fix deployado toda descarga sale bien. Las superficies YA existían: el alumno conserva SIEMPRE el botón en Campus → nodo Certificado, y gerencia tiene Vista previa + Descargar por alumno en la tab Alumnos del curso. Sólo hay un certificado emitido en todo el sistema (el de Selalle) — no hay PDFs almacenados que remediar.
- **Verificado:** harness empírico (baseline reproduce el corte de 13.3px; con fix 0px clipeado en los 11 escenarios, 0 truncados hasta 41 chars mayúsculas, firma intacta hasta título de 3 líneas); live QA en prod: vista previa de Selalle con el nombre completo.
- **Lección:** en una columna flex de altura fija, `overflow:hidden` convierte a ese hijo en la válvula de escape del layout — todo hijo que no deba achicarse necesita `flexShrink: 0` explícito; y cualquier auto-ajuste de fuente para un raster con fallback de fuentes debe ser determinístico por contenido, nunca por medición DOM.

## E-GG-167 · Los campos ocultos por condición SÍ viajaban en el submit (motor de formularios) (2026-07-31)
- **Síntoma:** ninguno visible — bug LATENTE del motor detectado al diseñar DGG-123. El docstring de `condition` en `src/services/api/formularios.ts` prometía "cuando el campo no es visible, queda excluido del payload", pero ni el runner ni el edge lo implementaban: `onSubmit` mandaba TODO `data` + TODOS los files, y el edge persistía `datos` crudo. Con el switch PF/PJ hubiera significado envíos de personas físicas arrastrando datos societarios remanentes (y al revés), y valores stale de campos ocultos (cónyuge con estado_civil oculto).
- **Causa raíz:** contrato documentado pero jamás implementado (documentación aspiracional). Sub-hallazgo de la doble auditoría: la visibilidad tampoco cascadeaba — un campo condicionado a otro campo OCULTO seguía visible si el valor remanente matcheaba (caso real: PF elige "casado", carga cónyuge, cambia a PJ → estado_civil se oculta pero cónyuge seguía en pantalla y viajaba).
- **Fix:** runner filtra `data`+`files` por `isFieldVisible` al enviar + visibilidad recursiva con cascada (dep oculto ⇒ vacío) + secciones sin campos visibles no se renderizan. Edge submit-formulario v12: mismo strip con cascada ANTES de `validarIdentidadObligatoria` (auditor A: si corría después, un payload crafteado podía "pasar" identidad con valores en campos ocultos que luego se borraban) y sin memo en la recursión (el memo era order-dependent bajo ciclos de condición; evaluación fresh = paridad exacta con el runner).
- **Hallazgos hermanos de la doble/triple auditoría (cerrados en 0398):** B#1 contradicción veto-CUIT (0397) vs bloqueo duro de `solicitud_activar` (E-GG-130) — email compartido titular/sociedad con CUIT distinto moría con el 23505 genérico; ahora el mensaje explica que son clientes separados (DGG-123) y pide un email propio (el email es el login). B#2 responsable_nombre/apellido viajaban en el input pero el INSERT los ignoraba. B#3 `domicilio_empresa` no entraba a `direccion` en los triggers de backfill (patrón E-GG-114). B#4 cliente logueado declarando PJ ya no backfillea el CUIT de la empresa sobre su cuenta. C#1 `provincia` caía a "Otros datos" en la máscara PJ del gestor.
- **Lecciones:** (1) todo contrato en un docstring se verifica contra el código antes de apoyar un feature encima — "documentado" ≠ "implementado"; (2) al agregar un veto/regla de identidad en UNA función (match), buscar TODAS las funciones hermanas que dupliquen esa lógica (guard de activar) — la doble auditoría lo cazó en 30 min; (3) visibilidad condicional sin cascada es un bug esperando un switch de dos ramas.

## E-GG-168 · Re-suscripción push con conflicto fallaba en silencio (sin policy UPDATE) (2026-07-31)
- **Síntoma:** ninguno reportado — bug LATENTE cazado por el auditor adversarial del ACL sweep (DGG-125). `push.ts` hace `.upsert(..., { onConflict: 'user_id,endpoint' })` sobre push_subscriptions; la tabla tenía policies INSERT/SELECT/DELETE pero NO UPDATE → cuando el upsert caía en conflicto real (mismo usuario re-activando notificaciones en el mismo browser con keys rotadas), RLS bloqueaba el UPDATE con 42501 y la suscripción quedaba con keys viejas (pushes rotos para ese dispositivo).
- **Doble descubrimiento del refutador:** (1) Postgres exige el privilegio UPDATE en PARSE-TIME de un INSERT..ON CONFLICT aunque no haya conflicto — probado empíricamente en el Postgres vivo; por eso el plan original de revocar el UPDATE "muerto" hubiera roto "Activar notificaciones" para todos (la única línea refutada de 126). (2) El grant estaba vivo pero la POLICY faltaba: el conflicto real ya fallaba hoy.
- **Fix (mig 0401):** conservar el grant UPDATE + policy `push_sub_owner_update` (USING/WITH CHECK user_id = auth.uid()). e2e con rollback: upsert con conflicto real actualiza las keys ✓.
- **Lecciones:** (1) `.upsert()` exige privilegio UPDATE aunque el conflicto nunca ocurra — al auditar grants, buscar TODOS los upserts del front antes de tocar UPDATE; (2) "grant sin policy" tiene dos remedios según el caso: revocar el grant (permiso muerto) o AGREGAR la policy (feature rota en silencio) — el upsert es la pista de cuál corresponde; (3) la refutación adversarial pre-aplicación pagó exactamente donde el análisis mecánico era ciego.

## E-GG-169 · Avisos de demora de Gmail clasificados como rebote → alertas falsas a gerencia (2026-08-02)
- **Síntoma:** Pablo recibió "Rebotó un email a qa-pfpj-dgg123@qa.gestionglobal.ar" (01/08 18:31 ART, y su gemelo qa-pf a las 20:01) sin ningún testeo en curso. Eran ecos diferidos del live QA de DGG-123 (31/07): los mails "Recibimos tu formulario" a direcciones QA de un subdominio sin MX no rebotan en el acto — Gmail los reintenta ~47 hs y manda avisos de DEMORA ("Hubo un problema temporal… seguirá intentando 44 horas más") que el harvester marcó `bounced` y notificó a ambos gerentes.
- **Causa raíz:** el `email-bounce-harvester` clasificaba por dato máquina (`Action:`/`Status:` del part `message/delivery-status`); esos DSN en español vinieron SIN part parseable → `action`/`statusCode` null → default `bounced` (que dispara `notify_all_gerentes`), cuando el diseño DGG-117 dice que las demoras van a `delivery_delayed` (sin alerta). Con un cliente real, un servidor caído 2 hs habría sonado como "corregí su casilla" siendo que el mail llegaba después.
- **Fix (edge v5, sin migración):** heurística `DELAY_PHRASES` (ES/EN) sobre el texto humano SOLO cuando no hay dato máquina. Blindajes de la §6 adversarial (agente B): `FAIL_PHRASES` con precedencia (evidencia declarativa de falla gana; ojo que los avisos de demora contienen futuros condicionales tipo "si la entrega falla definitivamente" — jamás matchear "permanent"/"definitiv" a secas), narrativa cortada en el delimitador de cita (el DSN adjunta NUESTRO mensaje original y su copy no debe clasificar su propio rebote), subject sin el eco "Undeliverable: <asunto>", guard anti-degradación (una demora no pisa `bounced`/`complained`), y gate `esDsn` con variantes exim/qmail ("returning message to sender", "failure notice"). B#6 (`!dsPart`) evaluado y NO aplicado: mataría la heurística si Gmail entrega el delivery-status como attachmentId, que es plausiblemente el caso real. Test harness local 18/18 (réplica exacta del bloque de decisión con los DSN reales del 01/08 + adversariales).
- **Limpieza:** borradas las 2 filas `sent_emails` QA para que los DSN de falla definitiva (~48 hs post-envío) no matcheen ni re-alerten. Verificado 0 filas `%@qa.gestionglobal.ar` en sent_emails/email_queue/formulario_submissions.
- **Lecciones:** (1) emails QA siempre a dominios que rebotan DURO (`@gestionglobal.test` falla en minutos con 1 DSN) o a un alias propio — un subdominio inexistente de dominio real (`@qa.gestionglobal.ar`) genera 2-3 DSN escalonados durante 48 hs post-limpieza; (2) un mail ya enviado no se "borra" con la limpieza QA: la fila `sent_emails` queda matcheable 7 días por el harvester — si el destino QA va a rebotar, borrar también esas filas al limpiar; (3) en clasificadores con default agresivo (bounced→alerta), la rama "sin datos" merece heurística propia: el caso degenerado no era raro, era el caso real; (4) GAP menor pre-existente anotado por el agente C: `delivery_delayed` es terminal hoy (Gmail no emite DSN de éxito y nada asciende a `delivered`) → badge "Demorado" eterno si el mail al final llega; mejora futura (expiración en UI o sweep).

## E-GG-170 · Solicitud "válida" sin su comprobante obligatorio — el fallo de Storage se tragaba en silencio (caso Rodríguez) (2026-08-02)
- **Síntoma:** hubo que rechazar la inscripción de Rodríguez Mónica Victoria (curso-actualizacion, 31/07 09:44, desde PC Windows) porque llegó sin el comprobante de pago, pese a que el campo `file` es `required: true`. Única de 16 inscripciones históricas sin fila en `formulario_adjuntos` y sin objeto en Storage. Ella reintentó el 01/08 desde el celular y esa segunda submission SÍ trajo el comprobante (jpg 7 MB, quedó `pendiente`).
- **Causa raíz (cadena de 3 huecos):** (1) el edge `submit-formulario` insertaba la submission ANTES de subir los archivos, y un fallo del upload hacía `console.error + continue` devolviendo `ok:true` — la validación de required pasó porque el archivo SÍ venía en el payload; (2) Storage rechazó su archivo (bucket `form-adjuntos`: 10 MB + whitelist jpeg/png/webp/pdf/xls — el intento violó tamaño o formato; los logs de edge sólo retienen 24 hs); (3) el front no validaba tamaño/tipo y el campo no definía `accept` → cualquier archivo viajaba. Resultado: solicitud "válida" sin adjunto, usuario viendo "Formulario enviado ✓".
- **Fix (edge v13 + runner + mig 0402, §6 doble con 3 agentes + adversarial):**
  - **Orden invertido**: validar (tamaño/MIME espejo del bucket, con fallback por extensión B#7a y rechazo de 0 bytes B#1d) → subir a Storage con `submissionId` pre-generado → recién ahí INSERT (los triggers del insert tienen side effects irreversibles: solicitud + acuse por mail + avisos). Falla de upload ⇒ remove() de lo subido + 502 claro; la submission ni nace. Colisión de nombre desambiguada con índice (A#11); cap `max_files ?? 1` server-side (B#3c); sólo se aceptan files de campos `file` del schema.
  - **Backstop**: adjunto subido cuya fila no se puede registrar (ventana de crash B#1b parcial) → `notify_all_gerentes('formulario_adjunto_huerfano')` con path y submission.
  - **Front**: `accept` por defecto (en iOS además fuerza la transcodificación HEIC→JPEG), rechazo en el picker con toast accionable + cinturón en `validate()`.
  - **mig 0402**: (a) B#1c — race del voucher: `crear_tramite_desde_submission_auto()` seguía EN SILENCIO sin descuento si el voucher se agotaba entre el pre-check del edge y el INSERT (solicitud a precio completo y, con voucher 100%, sin comprobante) → ahora RAISE EXCEPTION; smoke e2e con rollback: voucher agotado aborta sin dejar submission, flujo normal intacto (solicitud + acuse + $80.000). (b) B#2c — policy `form_adj_insert` dejaba INSERT anon en el bucket → eliminada (único escritor legítimo: el edge con service_role). (c) bucket `pedidos-doc-cliente` sin límites → 20 MB + whitelist.
- **Barrido de hermanos (agente C, 21 call sites de upload):** aplicados en el mismo chunk — helper compartido `src/lib/adjuntos.ts` + espejos cliente en InformarPagoModal (el gemelo del caso: comprobantes de pago de clientes, `accept` que dejaba pasar formatos que el bucket rechazaba), PedidosDocPanel, AccesoExternoPage (además: adjuntos con error ya NO se excluyen en silencio al enviar el avance + fix del índice stale-closure que marcaba el ítem equivocado), TramiteDetailPage, NuevoMovimientoModal/MovimientoAdjuntosButton (motivo del fallo visible), plantillas de certificado (5 MB), PartnerPortal (accept .pdf + tope). `tramix-doc-proxy`: upload sin chequear + cache upserteado igual → ahora `STORAGE_ERROR` explícito sin envenenar el cache. Transversal: `humanizeError` traduce los 4 errores crudos de Storage.
- **Hallazgos aceptados/documentados sin fix:** B#6 (`!dsPart`→ n/a acá), B#4 sniff de magic bytes (opcional), off-by-2 bytes en archivo de exactamente 10 MB (cosmético), huérfanos de Storage si `remove()` falla (sólo costo, se loguea), reconciliador para la ventana de crash post-insert (backlog).
- **Lecciones:** (1) en flujos con triggers de side effects irreversibles, TODO lo falible (uploads, llamadas externas) va ANTES del insert que los dispara — "insertar y después completar" fabrica registros a medias invisibles; (2) un `catch { console.error; continue }` en un paso OBLIGATORIO del flujo es un bug de diseño, no manejo de errores: o aborta con mensaje claro o escala a gerencia; (3) todo límite de bucket necesita su espejo cliente Y su pre-validación server (el rechazo de Storage es el ÚLTIMO recurso y es mudo); (4) la validación autoritaria en el trigger debe FALLAR ruidoso cuando el dato no cierra (voucher NOT FOUND silencioso = variante racy del mismo bug); (5) el barrido de hermanos paga: el gemelo exacto (comprobantes de pago del portal) estaba a un archivo >10 MB de repetir el incidente con plata real.

## E-GG-171 · Secuelas §6 ultra del merge E-GG-170: accept `image/*` bloqueaba iPhones, el MIME normalizado no viajaba al bucket (regresión activa de la 0402) y faltaban espejos (2026-08-02)
- **Contexto:** auditoría multi-agente (3 dimensiones + refutación adversarial por hallazgo, 11 agentes) sobre el diff completo del merge E-GG-169/170 ANTES de deployar el front. 8 hallazgos confirmados, 0 refutados; los críticos se fixearon en el mismo chunk.
- **Hallazgo 1 (crítico) · accept custom `image/*`:** `FileUploader` pasaba `field.accept` crudo al `<input accept>`. El form vivo `consultoria-juridica` definía `["application/pdf","image/*"]` en sus 2 campos file (uno required): `image/*` admite HEIC → Safari iOS NO transcodifica la foto de cámara (solo lo hace cuando el accept no la admite — el racional documentado del propio default E-GG-170) → el runner y el edge la rechazan siempre → campo required imposible desde un iPhone con cámara en formato default (ídem HEIF Samsung y GIF/BMP/TIFF desktop). **Fix:** `sanearAccept()` en el runner (interseca con la whitelist, expande `image/*` a `.jpg,.jpeg,.png,.webp`, descarta lo no soportado, fallback al default) + mig 0403 (cinturón de datos: UPDATE del schema con snapshot; 0 `image/*` restante en todos los forms).
- **Hallazgo 2 (crítico) · el MIME normalizado no viajaba — regresión ACTIVA de la mig 0402:** `mimeDeArchivo()` acepta por extensión archivos con `File.type` vacío/octet-stream (caso B#7a real: providers Android/Windows con .xlsx), pero el upload subía el `File` CRUDO — y **storage-js con cuerpo Blob/File arma multipart e IGNORA la opción `contentType`** (verificado en el SDK 2.106.0 instalado): el content-type que valida la whitelist del bucket sale de `File.type`. Con la whitelist nueva de `pedidos-doc-cliente` (mig 0402, ya aplicada) un .xlsx que el picker aceptaba moría en 415 con mensaje contradictorio y sin workaround — un flujo cliente que la semana anterior funcionaba. `uploadComprobantePago` era peor: forzaba `application/octet-stream` explícito contra la whitelist de `pagos-reportados`. **Fix:** helper `normalizarAdjunto(f)` en src/lib/adjuntos.ts (re-envuelve `new File([f], f.name, {type: mimeDeArchivo(f)})` — pasar contentType NO alcanza) aplicado en los 7 uploads a buckets con whitelist: tramitePedidosDoc, tramites (adjunto + doc final), finanzas, pagosReportados, certificado-esquemas, formularios-admin (previews).
- **Hallazgo 3 (menor) · validation.min/max sin espejo en el runner:** el edge 422aba `ano_egreso` fuera de 1950-2050 (matriculacion-rpac) recién después de codificar y subir ~9 adjuntos. Fix: min/max en `validate()` + atributos HTML en el Input number.
- **Hallazgo 4 (menor) · off-by-two en el pre-check de tamaño del edge:** `floor(len*3/4)` sin descontar padding rechazaba un archivo de EXACTAMENTE 10.485.760 bytes con «pesa 10.0 MB y el máximo es 10 MB». Fix: `bytesDeBase64()` exacto (edge v14).
- **Hallazgo 5 (menor) · sin tope total del payload:** 9-11 archivos rozando el cap → body ~120 MB → 546 WORKER_RESOURCE_LIMIT tras minutos, error opaco (probado empíricamente contra el edge real: 80 MB OK, 120 MB muere). Fix: tope combinado 60 MB raw en runner + edge con mensaje accionable.
- **Lecciones:** (1) un accept custom más laxo que la whitelist del bucket REINTRODUCE el bug que el default vino a tapar — sanear en el componente, no confiar en los datos; (2) `contentType` en `.upload()` con File/Blob es un no-op de storage-js: toda whitelist de bucket exige re-tipar el CUERPO con el MIME efectivo del espejo (patrón `normalizarAdjunto`); (3) agregar whitelist a un bucket productivo (hardening 0402) es un cambio de CONTRATO para todos sus uploaders — barrer los call sites en la misma mig; (4) los límites per-ítem necesitan su tope agregado (la clase de fallo "muchos válidos = inválido silencioso").

## E-GG-172 · Harvester: el DSN de falla definitiva por expiración de reintentos quedaba como "demora" eterna — gerencia nunca se enteraba del mail muerto (2026-08-02)
- **Síntoma (latente, cazado por la §6 ultra):** cuando Gmail agota los ~47 hs de reintentos emite el DSN final con `Action: failed` + `Status: 4.4.7` — la secuela directa esperada del propio E-GG-169. La cláusula v5 «status 4xx → delivery_delayed» no verificaba el action: ese DSN quedaba como demora, NO disparaba `notify_all_gerentes`, y al marcar `dsn_msg_id` el mensaje no se reprocesaba jamás. Como es el ÚLTIMO DSN de la cadena, ningún otro marcaba bounced: mail muerto + badge "Demorado" eterno + gerencia ciega. El falso negativo simétrico (y peor) del falso positivo que E-GG-169 arregló. El comentario del código («el rebote definitivo posterior llega como DSN nuevo y sí marca bounced») era falso para esta clase — misma clase que casilla llena prolongada (4.2.2).
- **Fix (harvester v6):** guarda `bounce.action !== 'failed'` en toda la cláusula de demora — `Action: failed` es TERMINAL y clasifica bounced sin importar que el status sea 4xx. FAIL_PHRASES/DELAY_PHRASES intactas (solo corren sin dato máquina). Deploy v6 ACTIVE.
- **Lección:** en clasificadores de DSN el `Action` (intención declarada del MTA) tiene precedencia sobre la clase numérica del `Status`: un 4xx con action=failed no es transitorio, es la lápida.

## E-GG-173 · Campo "Adjuntar archivo" fantasma en curso-formacion — arrastre accidental del builder guardado sin renombrar (2026-08-06)
- **Síntoma (reporte Pablo):** en `/formulario/curso-formacion`, tras Provincia (sección "Tus datos"), aparecía un campo file "Adjuntar archivo" opcional que no correspondía — el único upload legítimo es el comprobante de pago de la sección "Pago".
- **Forense:** el campo tenía la key `file_10` — el name AUTOGENERADO que el builder asigna a un campo recién arrastrado de la paleta. Entró en una sesión de edición del builder del 27/07 (guardado posterior al snapshot v4) y pasó inadvertido tres razones: opcional (no bloqueaba a nadie), al final de una sección larga, y el validador del builder no objetaba nada (name válido y único). 0 usos en producción: ningún adjunto con `field_name='file_10'`, ninguna submission con la key. El barrido por regex de names autogenerados confirmó que era el ÚNICO caso en toda la plataforma.
- **Fix:** mig **0408** (snapshot + remoción del campo; verificado: "Tus datos" termina en Provincia, el único file del form es `comprobante_pago_inscripcion`, 0 `file_10` en todos los forms). **Cinturón de causa raíz** en `validarSchema` del builder: warning `name_autogenerado` ("¿es un campo agregado por accidente? Renombralo o eliminalo") para keys tipo `file_N`/`text_N`/etc., + de paso el warning `default_huerfano` que quedó sugerido en DGG-126 (valor inicial que ya no coincide con ninguna opción).
- **Lección:** los names autogenerados del builder son un smell de "campo que nadie pidió" — el validador debe marcarlos ANTES de publicar; un campo opcional fantasma no rompe nada, y justamente por eso puede vivir semanas frente a los solicitantes.

**Anexo E-GG-173 (2026-08-06) · Auditoría §6 multi-hipótesis posterior (11 agentes, reproche de Pablo mediante):** el cierre original recortó el canon (una sola hipótesis de barrido, sin agentes). La auditoría completa —drift schema-vivo-vs-snapshots, anomalías de contenido en todos los forms, uso real vs schema— confirmó 5 hallazgos (todos menores tras refutación), aplicados en la mig **0409**: (1) **schema_draft fantasma en curso-formacion dejado por MI propia sesión QA de E-GG-173** (el autosave del builder persistió el checkbox de prueba; un "Guardar versión" lo publicaba — la "limpieza a 0" no cubría los drafts → agregado al checklist QA); (2) costos de curso-formacion sin importe con comprobante required (génesis REFUTADA: no es del 27/07 — configuración deliberada de junio, el arancel de Formación no existe en la plataforma; **RESUELTO por decisión de Pablo 2026-08-06**: queda COMO ESTÁ — el comprobante sigue required y el importe NO se publica a propósito (los aranceles de Formación varían según el cliente y se comunican por canal directo); no es un gap sino una decisión de negocio del caso específico); (3) certificado-rpac mostraba el value interno crudo "5_dias_habiles" → "5 días hábiles"; (4) estado_civil de matriculación con options snake_case crudas → etiquetas humanas con las conditions del cónyuge actualizadas en el mismo paso; (5) total_envios inflado por limpiezas QA (el contador solo tenía trigger de INSERT) → recompute global + trigger de decremento simétrico (SECDEF, R17). E2e de humo post-0408 con rollback ✔ y 3 hipótesis descartadas con racional forense (titular de cuenta, submission pendiente del 31/07 = el caso Rodríguez ya conocido, verificaciones en cero). Lección del anexo: la limpieza QA debe barrer también `schema_draft` (el builder auto-guarda borradores con la sesión activa), y el canon §6 no se recorta por tamaño del fix.

## E-GG-174 · Balance mensual descuadrado para siempre tras revertir un movimiento (pre-existente, cazado por la §6 de DGG-129) (2026-08-06)
- **Síntoma (latente):** `fz_reporte_balance_mensual` excluía el contraasiento de una reversión (`origen <> 'reversion'`) pero SEGUÍA CONTANDO el movimiento original revertido (sin filtrar `revertido_at`). Tras revertir cualquier ingreso/egreso, el Balance mensual quedaba permanentemente distinto del Flujo de caja (que filtra ambos) — dos números para la misma caja, violando la consistencia contable absoluta.
- **Fix (mig 0411):** `AND mov.revertido_at IS NULL` en las 3 subqueries (saldo_inicial/ingresos/egresos), mismo criterio que `fz_reporte_flujo_caja`. Smoke e2e con rollback: egreso sintético + `fz_revertir_movimiento` → delta 0 en el balance ✔.
- **Lección:** todo derivador contable nuevo debe copiar el JUEGO COMPLETO de filtros de exclusión del canon (anulado + reversion + revertido_at) — excluir solo una pata de la reversión deja la otra sumando sola.

## E-GG-175 · Header aplastado en anchos intermedios: `flex-1` (basis 0) + `min-w-0` junto a toolbars nowrap (2026-08-06)

**Síntoma (reporte Pablo):** en el detalle de trámite el título/metadata quedaba aplastado a ~165px (palabra por palabra en vertical) con un vacío enorme al lado, mientras JL lo veía perfecto. No era "la compu de Pablo": era una franja de anchos efectivos (~900-1100 CSS px, típica con zoom 125-150% o ventana angosta).

**Causa raíz (medida con fixture DOM):** en un contenedor `flex flex-wrap`, un bloque con `flex-1` tiene **flex-basis 0** — el algoritmo de wrap lo contabiliza como "necesita 0px". Resultado: la toolbar de botones `whitespace-nowrap` (~819px, hasta 7 botones) **nunca baja de línea** — siempre "cabe" porque el título cede primero, con `min-w-0` habilitándolo a colapsar hasta casi 0. En mobile 360 además la toolbar desbordaba el card (sin `flex-wrap` interno).

**Fix canónico (2 tokens, cero lógica):** darle al bloque de texto un **min-width real** — `min-w-[min(NNNpx,100%)]` — para que el wrap check lo contabilice y empuje la toolbar a la línea siguiente antes de aplastar (el `min()` evita que el propio min-width desborde el card en viewports ≤325px, cazado por el refutador); y a la toolbar `flex-wrap justify-end ml-auto` para que envuelva internamente en mobile.

**Superficies corregidas (sweep §6 de patrones gemelos, 14 páginas de detalle revisadas):**
1. `TrackingDetailPage.tsx` (el reportado) — `min(260px,100%)`.
2. `FormularioBuilderPage.tsx` — gemelo con la toolbar más ancha del codebase (1017px medidos); franja rota en viewports 1660-1920px (¡MacBook 16" default!) — `min(220px,100%)`.
3. `PortalEventoDetallePage.tsx` (banner "Tu certificado", superficie CLIENTE) — gemelo con trampa de QA: a 360px (ancho estándar de nuestro QA mobile) el CTA justo envolvía y se veía bien; el aplastamiento (título a ~10px) aparecía en los teléfonos reales más comunes (390-430px) — `min(200px,100%)`.

**Lecciones:** (a) `flex-1` + `min-w-0` en un bloque de texto que convive con botones nowrap = receta de aplastamiento; usar siempre `min-w-[min(NNNpx,100%)]`. (b) El QA mobile a UN solo ancho (360px) puede caer justo fuera de la franja rota — ante layouts flex-wrap, probar también 390-430px. (c) "A mí se me ve bien" y "a él se le ve roto" con el mismo bundle = sospechar franja de ancho efectivo (zoom del browser), no caché ni máquina.

## E-GG-176 · La reconciliación de asistencia Zoom excluía TODAS las sesiones compartidas + descartes silenciosos sin customer_key (2026-08-07)

**Contexto:** al cargar DGG-131 (10 encuentros compartidos RPAC↔CABA — el 100% del calendario futuro de ambos cursos), la auditoría §6 con refutación confirmó que la red post-reunión de E-GG-145 **nunca cubrió el modelo F11 de sesiones compartidas**. Pre-existente desde F11 (jul 2026); pasó a crítico porque ahora TODAS las fechas son compartidas.

**Causa raíz (triple exclusión + agravante):** (a) el disparo de `zoom-reconciliar-asistencia` en `meeting.ended` vivía SOLO en la rama standalone del webhook; (b) `zoom_encuentros_pendientes_reconciliar` (cron 15 min) filtraba `sesion_compartida_id IS NULL`; (c) el edge resolvía el meeting SOLO contra `curso_encuentros.zoom_meeting_id` — los meetings compartidos viven en `encuentro_sesiones_compartidas` y los espejos tienen NULL, así que ni la invocación manual servía. **Agravante:** la rama compartida de `participant_joined/left` era `if (uuid) {rpc}` sin else — sin fallback por email ni log: un alumno entrando por link crudo/app nativa era invisible en vivo Y ningún proceso posterior lo rescataba (el mismo patrón que E-GG-145 erradicó del standalone; precedente real: caso Althabe 22/07).

**Fix (mig 0412 + zoom-webhook v9 + zoom-reconciliar-asistencia v3):** RPC `encuentro_sesion_reconciliar_asistencia` (reconcilia el reporte oficial en TODOS los cursos enganchados reutilizando el matching standalone por espejo) + `zoom_sesiones_pendientes_reconciliar` (barrido del cron) + `encuentro_sesion_zoom_evento_por_email` (fallback + log en espejos) + el webhook dispara reconciliación también en la rama compartida + el edge resuelve meetings de sesión. **De paso** (mismos hallazgos §6): `encuentro_sesion_zoom_evento` ganó las protecciones monotónicas de mig 0373 que solo tenía el standalone (fuente no degrada mixto/zoom_report, tiempo GREATEST, presente nunca baja); `marcarAsistencia` fija `fuente` (un tilde manual sobre fila zoom_auto ya no puede ser revertido por el próximo webhook); `recompute_asistencia` con guard de no-op (fin de los 38 updated_at fantasma por tanda de encuentros) y respeta el tilde manual de staff (`cumplida_por NOT NULL` no se baja); `gg_encuentros_recordatorio_diario` dedupea por persona+sesión (matriculado en ambos cursos = 1 solo mail 8AM); checklist de condiciones con desempate estable por `created_at` (los órdenes reales traen empates 0,0,1,1,2 y el orden visual cambiaba al tildar).

**Verificación:** e2e con rollback forzado (5 tests): barrido detecta sesión terminada ✔ · join anónimo loggea en ambos espejos ✔ · reconciliación por sesión marca `presente/zoom_report` y sella en AMBOS cursos ✔ · recordatorio con matrícula doble = 1 mail ✔ · no-op no toca updated_at + tilde manual sobrevive al recompute ✔. R16: 0 overloads.

**Lecciones:** (a) toda red de seguridad nueva (E-GG-145) debe barrer TODAS las variantes del modelo (standalone Y compartido) — el gap nació porque la reconciliación se construyó después de F11 sin mirar la rama de sesiones; (b) los fixes de robustez (0373 monotónico) también deben aplicarse a las variantes espejo de la RPC, no solo a la base.

## E-GG-177 · Subida de gestoría perdida en silencio: upload inmediato + envío en dos pasos sin persistencia (caso Spotti) (2026-08-11)

**Síntoma:** la gestoría insistía en que subió el acuse del trámite TRM-2026-00030 (Lucas Spotti) y "no es la única vez que nos reclaman"; en la plataforma no había registro ni llegó el aviso de moderación. **Evidencia forense:** dos copias byte-idénticas del mismo PDF en `gestor-uploads` bajo el token de Spotti — la del 06/08 17:24 UTC **huérfana** (sin línea de tracking) y la del 10/08 14:27 (3 min después del reaviso de JL) completa. La gestoría decía la verdad: subió el 06/08 y re-subió cuando le reclamaron.

**Causa raíz:** en el panel `/externo/:token`, `onFilesPicked` sube el archivo al bucket **apenas se elige** (tilde verde al completar), pero el avance recién existe cuando `enviar()` llama a `gestor_cargar_avance` con descripción ≥3. El borrador vivía solo en `useState`: una recarga entre medio lo mataba en silencio, dejaba el archivo huérfano y el gestor creía haber enviado (la señal visual decía "listo"). El aviso a gerencia nace en el trigger de la línea → sin línea, cero avisos. Log de aperturas: el 06/08 la página se **recargó 26 segundos** después del upload.

**Fix (3 capas, migs 0414+0415 + AccesoExternoPage):**
1. **UX:** banner ámbar `role=status` "cargados pero TODAVÍA NO SE ENVIARON" (copy por estado: subiendo / falta descripción / listo) + guard `beforeunload` con borrador pendiente (sin `!enviando`: cubre la ventana in-flight).
2. **Borrador persistente** en localStorage por token (iOS Safari no dispara beforeunload — WebKit #219102): rehidrata descripción + archivos ya subidos con toast "Recuperamos tu borrador sin enviar"; el Enviar posterior vincula los archivos sin re-subirlos. La clase de bug pasa de "pérdida silenciosa" a "recuperable".
3. **Red de seguridad server-side:** cron horario (:22) `gestor_uploads_alertar_huerfanos()` — objetos del bucket >2h sin referencia en `tracking_lineas` → `notify_all_gerentes` (campanita + email) con trámite resuelto por token, dedupe persistente en `gestor_uploads_huerfanos_alertados`. **v2 (§6):** supresión por actividad posterior del mismo trámite (adjunto quitado por el gestor o por moderación = descarte a conciencia, dedupe sin aviso) y atribución correcta del segundo writer (`tracking-<id>/` de gerencia → copy neutro, jamás "la gestoría cargó").

**Aprendizajes:** (a) todo flujo "subir ahora, confirmar después" necesita las 3 capas: señal honesta de estado, borrador persistente y detector de huérfanos — el tilde verde de un upload NO es un envío; (b) un detector de huérfanos sin supresión por descarte deliberado genera falsos positivos que acusan en falso a terceros (la §6 encontró 3 vías: quitar adjunto, moderación que edita archivos, segundo writer del bucket); (c) el comentario del service decía `/acceso/:token` pero la ruta real es `/externo/:token` — los comentarios de rutas se verifican contra App.tsx.

**Verificación:** §6 12 agentes + refutación (8 confirmados, 8 cerrados; 2 descartados con racional). E2e rollback: v1 (detecta+notifica 2 gerentes+dedupe+idempotente) y v2 (alerta gestoría / suprimido / alerta staff con copy neutro). Live en Vercel con token QA: tipeo→draft persistido, adjunto real→banner, **recarga→recuperación completa** (el gesto del incidente), envío→línea en moderación + campanita×2, 0 mails reales despachados (neutralización UPDATE-solo). Limpieza a 0 por patrón genérico + corrida final del detector = 0. Huérfano real de Spotti borrado vía storage API.

## E-GG-178 · Cobranza "Sin descripción" al re-imputar desde el drawer + extracto con prefijo duplicado (caso Drozd) (2026-08-12)

**Síntoma (reporte JL):** revirtió una cobranza por caja equivocada y la re-imputó desde el comprobante en la Cta. Cte. — el asiento nuevo quedó "Sin descripción" en la caja. **La contabilidad estaba perfecta** (mismo comprobante, imputación e importes correctos, MP neteada, FundPlata acreditada): el defecto era solo el texto.

**Causa raíz:** asimetría entre superficies. El wizard de emisión compone `Cobranza · <renglón>` client-side; el drawer "Registrar cobranza" (re-imputaciones) tenía el campo libre y vacío → el service mandaba `''` → la RPC lo convertía en NULL. Nadie escribe la descripción a mano cuando está apurado.

**Fix (migs 0416-0418 + 3 componentes):**
1. **Mig 0416 — default server-side (fuente única de verdad):** `registrar_cobranza_comprobante` compone `Cobranza · <primer renglón>` cuando la descripción viene vacía (fallback `Cobranza · X 0001-…` sin renglones; lo escrito a mano se respeta). Data-fix del asiento de Drozd — único NULL de toda la BD, verificado.
2. **Mig 0417 — hallazgo derivado, pre-existente:** el extracto de Cta. Cte. (gerencia Y portal del cliente — `cliente_ctacte_extracto` delega) componía `'Cobranza' · descripcion` → TODAS las cobranzas del wizard se veían **"Cobranza · Cobranza · Curso…"**. Strip anclado del prefijo al componer (la descripción guardada no cambia).
3. **Mig 0418 (§6):** `fz_identificar_movimiento` rama cliente ya no puede dejar NULL (el modal de identificación en modo cliente ni tiene el campo): mismo default por comprobante + `Pago identificado` como último recurso; guard de la rama casa intacto. Regexp del extracto endurecida (`^[Cc]obranza(\s*·\s*|\s+|$)`: cubre "Cobranza" sin interpunto sin tocar "Cobranzas varias").
4. **Frontend:** `PanelComprobanteCobranza` deja de pisar el default con el genérico `'Cobranza desde solicitud'` (que además habría duplicado el prefijo); placeholders "Si lo dejás vacío, se completa solo…" en drawer y panel; **hint del drawer corregido** — decía "Solo visible en la caja" pero la descripción se ve en el extracto del cliente y en la rendición del partner (riesgo de notas internas expuestas).

**Aprendizajes:** (a) los defaults de texto de asientos se componen en la RPC, nunca en cada superficie — toda superficie nueva hereda el formato sin recordarlo; (b) un hint de privacidad incorrecto es un bug de privacidad: verificar contra las RPCs de lectura reales quién ve cada campo antes de prometer "interno"; (c) los fallbacks client-side genéricos ("Cobranza desde solicitud") esquivan los defaults canónicos del servidor — eliminarlos al centralizar.

**Verificación:** §6 9 agentes + refutación (5 confirmados, 5 cerrados; 2 refutados). E2e rollback: 0416 H1-H3, 0418 H1-H4 (matriz regexp 5 casos, guard casa, saldos e imputaciones intactos). Live en Vercel (`vece68f5`, gerente+comprobante QA): wizard de 3 pasos real con descripción vacía → asiento **"Cobranza · Servicio QA Live 178"** + placeholder + hint veraz visibles; extracto real de Drozd muestra prefijo único. Limpieza a 0 (0 ingresos NULL en toda la BD). Smokes R16/R18 OK.

## E-GG-179 · El dominio de Vercel sirvió un deployment viejo pese a "READY + Current" (2026-08-14)

**Síntoma:** Pablo veía la UI vieja en producción después de 3 deploys "exitosos" (checks de GitHub en success, deployment READY target production con el dominio tildado en el dashboard). Parecía cache del browser/SW del usuario, pero `curl` directo al dominio con query de bypass devolvía el `index.html` con el bundle de 2 deploys atrás, `x-vercel-cache: HIT` y el MISMO etag durante >30 min con `cache-control: max-age=0, must-revalidate`.

**Causa raíz:** el mapping dominio→deployment del edge de Vercel quedó clavado en un deployment anterior (falla de propagación de su lado; el dashboard mostraba el deployment nuevo como Current e incluso "Assigning Custom Domains ✓"). No fue el service worker (E-GG-155 descartado midiendo), ni el browser, ni el build (el dist local contenía los cambios).

**Diagnóstico canónico (3 comandos):** (1) `grep 'assets/index-' dist/index.html` → hash local; (2) `curl -s https://www.gestionglobal.ar/?x=$RANDOM | grep -o 'assets/index-[^"]*'` → hash servido; (3) si difieren con el deploy READY, es el edge, no el cliente. `curl -sI` con `x-vercel-cache: HIT` + etag congelado lo confirma.

**Fix:** `git commit --allow-empty && push` → el deployment nuevo re-escribe el mapping y el dominio quedó sirviendo el bundle correcto al instante (age: 0). Alternativa si reincide: `vercel promote <dpl>` con el token de la CLI (~/Library/Application Support/com.vercel.cli/auth.json) o Redeploy desde el dashboard.

**Regla capitalizada:** el cierre de cada deploy NO se verifica por el estado del check de GitHub sino por el HASH DEL BUNDLE SERVIDO en el dominio (curl del index + comparación contra dist). "Success" del CI ≠ "el usuario lo está viendo". Adyacencia: también costó una vuelta el hook aplicado al gemelo equivocado (ActivarPushAssistant común vs PortalPushAssistant del home del portal) — al hookear banners, grep por el COPY visible, no por el nombre del componente.

## E-GG-180 · El tema anulaba el borde rojo de validación de formularios (2026-08-14, cierre §6)

**Síntoma (latente, no reportado por usuario):** con el tema gg-brand ON, los campos inválidos de Field.tsx dejaban de mostrar su borde rojo. En `Input` sobrevivía el ring, pero en `Select`/`Textarea` el borde rojo (`border-red-400`) era la ÚNICA señal visual de inválido → un cliente llenando un formulario no veía qué campo estaba mal.

**Causa raíz:** las reglas del tema que fijan el borde de inputs a la línea navy (reposo) y al cyan (foco) tienen especificidad `(0,3,0)`, superior a `.border-red-400` `(0,1,0)` de Tailwind → ganaban siempre, incluso en estado inválido.

**Fix:** `:not([class*='border-red'])` en las reglas E de borde-reposo y D.6 de foco. Verificado EN PRODUCCIÓN (inyector DOM sobre sha 38beacc): input `border-red-400` computa `rgb(248,113,113)` en reposo Y al foco; input normal computa la línea navy `rgba(11,31,51,.14)`.

**Cómo se cazó:** doble auditoría §6 con 3 agentes en paralelo (funcional / fidelidad / cobertura) barriendo las ~1100 líneas del CSS del tema antes de dar el tema por cerrado. El frente funcional también confirmó que NO había repetición del bug del topbar (E-GG-179 adyacente: selector ancho ocultando controles) ni otras regresiones. Regla capitalizada: **todo override de tema sobre inputs/estados debe excluir explícitamente los estados de validación (`border-red`, `ring-red`)** — la señal de error nunca puede perder contra la estética.

### E-GG-181 · Intento fantasma de examen consumía la única chance (caso Mercerat) — 2026-08-18

**Síntoma.** La alumna Mercerat (Curso de Actualización FUNDPLATA) veía
"Intentos restantes: 0" y el botón "Comenzar examen" bloqueado sin haber
rendido: en BD tenía un intento #1 iniciado ese mismo día, `terminado_at
NULL`, `respuestas = 0`.

**Causa raíz (doble).** (1) `ExamenRunner` calculaba `intentosRestantes =
intentos_max − previos.length` contando TODOS los intentos, incluidos los
abiertos sin entregar; y el intento "en curso" vivía sólo en la memoria del
componente: un refresh/cierre de pestaña/caída de conexión tras tocar
"Comenzar examen" dejaba la fila huérfana, restaba el cupo y no había forma
de retomar. (2) `curso_iniciar_intento` NO validaba el tope server-side (el
comentario del service lo prometía, la función no lo hacía) y siempre creaba
una fila nueva — el enforcement real era únicamente el `disabled` del front.

**Fix (DGG-140, mig 0427 + ExamenRunner).** RPC idempotente: si hay intento
abierto lo DEVUELVE (retomar); tope server-side contando SOLO entregados
(`terminado_at NOT NULL`); ventana habilitación/cierre también server-side.
Front: cupo por entregados, botón "Continuar examen" (habilitado aunque el
cupo esté agotado si hay abierto), `useConfirm` (R13) antes de gastar un
intento con copy de única chance, y la lista de intentos marca "en curso —
podés retomarlo". Data-fix: intento fantasma de Mercerat borrado (verificado
vacío) → recuperó su chance.

**Lección.** Todo tope/cupo que el front muestre como `disabled` debe estar
TAMBIÉN validado en la RPC (el disabled es UX, no seguridad), y toda
operación "iniciar X" cuyo estado en curso viva en memoria del cliente debe
ser idempotente/retomable server-side: el refresh es un evento normal, no
excepcional.

### E-GG-182 · RLS: el alumno podía escribir examen_intentos directo y auto-aprobarse (CRÍTICO, pre-existente) — 2026-08-18

**Hallazgo** (auditoría §6 de DGG-140, verificado con exploit e2e bajo JWT de
alumno + ROLLBACK). La tabla `examen_intentos` tenía la policy
`examen_intentos_cud` (FOR ALL por ownership de la matrícula) y `authenticated`
conservaba grants INSERT/UPDATE/DELETE. Un alumno, con su propia anon key,
sin pasar por ninguna RPC, podía por PostgREST directo:
- `UPDATE … SET nota=100, aprobado=true, terminado_at=now()` → **auto-aprobarse**;
  el trigger `trg_examen_intentos_sync_condicion` (SECURITY DEFINER) propaga el
  aprobado a la condición de la matrícula → **habilita el certificado**.
- `UPDATE … SET terminado_at=NULL` sobre un entregado → lo resucita como
  "abierto" y anula el tope por entregados de DGG-140/0427.
- `DELETE` de un reprobado → libera cupo.
- `INSERT` con nota/aprobado pre-seteados (el trigger de ventana no sanea esas
  columnas).

**Causa raíz.** Deuda pre-existente desde 0029/0045: la policy de write por
ownership trataba al alumno como dueño de sus intentos, pero el intento de
examen NO es un dato que el alumno deba poder mutar — es el registro de una
evaluación. El enforcement (tope, nota, aprobación) vivía en las RPCs, pero la
tabla quedaba escribible por al lado. (Regla 4/5: toda mutación de negocio por
RPC — acá la tabla contradecía la regla.)

**Fix (mig 0428).** `DROP POLICY examen_intentos_cud` + `REVOKE INSERT/UPDATE/
DELETE … FROM authenticated, anon`. Toda mutación queda SOLO en las RPCs
SECURITY DEFINER (`curso_iniciar_intento`, `curso_responder_examen`). Se
conserva `examen_intentos_select` (ownership/staff) para las lecturas legítimas
(listIntentos / listMejoresNotas — verificado que ninguna superficie front
escribe la tabla directo). Verificado post-fix con el mismo exploit: las 3
escrituras del alumno ahora dan `insufficient_privilege`; las RPCs siguen
operando.

**Lección.** Ownership no implica derecho de escritura: una tabla-registro de
evaluación/auditoría debe ser read-only para el sujeto y mutar sólo por RPC
SECURITY DEFINER. Al capitalizar cualquier bug de una tabla, auditar sus
policies de WRITE con el JWT del rol menos privilegiado, no sólo la RPC.

### E-GG-183 · Rechazo de pago informado: nunca salía mail al cliente + URL de campanita rota (caso SANCLAUDIO) — 2026-08-20

**Reporte JL.** "La clienta SANCLAUDIO informa un pago que ya estaba cargado, se
rechazó con motivo, pero no veo mail disparado a la clienta; tal vez se notifica
en su portal, cosa que no puedo ver."

**Causa raíz.** `pago_rechazar(p_pago_id, p_motivo)` sólo insertaba una campanita
in-app (`notificaciones_internas`) — NUNCA encolaba email. Peor: esa campanita
enlazaba a `/portal/cuenta`, ruta que NO existe (la real es
`/portal/cuenta-corriente`) → caía al catch-all `<Navigate to="/">`. Mismo url
roto en `pago_conciliar`. El toast del front ("Avisamos al cliente") prometía
algo que no ocurría.

**Fix (mig 0429).** Template `pago-rechazado-cliente` (manaxer-v1, from `general`)
con `{{nombre}}/{{monto_frase}}/{{motivo}}/{{portal_url}}`. `pago_rechazar` ahora
encola ese email con el motivo, dentro de un sub-bloque `BEGIN…EXCEPTION WHEN
OTHERS THEN NULL` (best-effort: un fallo de mail jamás aborta el rechazo, que ya
persistió). URL de ambas campanitas corregida a `/portal/cuenta-corriente`.
Smoke e2e (BEGIN/ROLLBACK, JWT gerente): encoló mail al destinatario correcto +
campanita con url válido.

**Lección.** Un toast que afirma "avisamos al cliente" es un contrato: si el
backend no manda el mail, es mentira user-visible. Y toda URL hardcodeada en una
campanita/mail debe validarse contra `App.tsx` (R15 aplicada a rutas de notif).

### E-GG-184 · Adjuntos de la línea de avance no viajaban en el mail al cliente + sin reenvío (caso Sardón) — 2026-08-20

**Reporte JL.** "Los adjuntos (Ficha con la Boleta de Pago y Circular) no se
enviaron; los mandó la gestoría, yo edité el texto y lo envié al cliente. En las
Líneas de Avance del Portal de Gerencia SÍ están los adjuntos, pero no pude hacer
desde el Sistema un nuevo envío con los adjuntos que no le llegaron."

**Causa raíz.** `private.tracking_notificar_avance_cliente` encolaba
`tracking-avance-cliente` con descripción + link al portal, pero NUNCA seteaba
`email_queue.attachments_jsonb`. Los archivos viven en el bucket privado
`gestor-uploads` (accesibles en el portal vía signed URL cuando la línea es
`visible_cliente`, pero no en el mail). Y no existía forma de re-disparar el
aviso.

**Fix (mig 0430 + edge + front).** (1) Helper `private.gestor_uploads_attachments
(text[])` mapea las URLs de la línea a `{filename, storage_bucket, storage_path,
content_type}` (nombre limpio, sólo bucket gestor-uploads). (2) `notificar` hace
`UPDATE email_queue SET attachments_jsonb` tras encolar. (3) RPC pública
`tracking_reenviar_avance_cliente(linea)` staff-only + sólo líneas
`visible_cliente` → el "nuevo envío" que pedía JL. (4) Edge `dispatch-emails`:
`ATTACH_BUCKETS += 'gestor-uploads'` (seguro: `email_queue` RLS insert/update =
`is_staff()`; los únicos productores de esos adjuntos son las 2 RPCs SECURITY
DEFINER controladas o staff, que ya tiene acceso total al bucket). (5) Botón
"Reenviar al cliente" en `LineaTrackingCard` (gerencia, líneas publicadas con
adjuntos, `useConfirm` R13). Smoke e2e: reenvío encoló mail con
`attachments_jsonb` = los PDFs de la línea, bucket correcto.

**Lección.** Un archivo visible en gerencia no implica que le llegó al cliente:
cada canal (portal vs mail) es un side-effect distinto que hay que verificar por
separado. Y todo aviso al cliente con adjuntos necesita un camino de reenvío.

### E-GG-185 · Convertir avance en Pedido de Documentación duplicaba el texto (título == ítem) + regresión del aviso — 2026-08-20

**Reporte JL.** "Cuando editás lo que se recibe de Gestoría, lo que ponés en
texto también queda como título."

**Causa raíz.** `ModeracionPage.onConvertirEnPedido` (y su gemelo
`AgregarLineaDrawer` en modo "requiere respuesta") llamaban
`crearPedidoDoc(tramite_id, desc, [desc])` — el mismo texto como descripción
(header del pedido) Y como único ítem. En el portal (`PedidosDocPanel`) el header
y el ítem se renderizan por separado → el cliente veía la frase dos veces.

**Fix + regresión capitalizada en el §6.** Front: `crearPedidoDoc(tramite_id, '',
[desc])` → header cae al default 'Documentación requerida', el texto va como
único ítem. La doble auditoría §6 detectó la regresión colateral: con
`p_descripcion=''`, la RPC `tramite_pedido_doc_crear` dejaba el MAIL
(`tramite-docs-pendientes`), la CAMPANITA y la LÍNEA DE TRACKING visible SIN el
texto de qué se pide (sólo "N documento(s) pendiente(s)"). Fix (mig 0431):
`v_desc_notif := COALESCE(NULLIF(btrim(p_descripcion),''),
array_to_string(items_no_vacíos,' · '),'Documentación requerida')` para esas 3
superficies de aviso, dejando el header en su default → informa sin re-duplicar.
El parity gap en `AgregarLineaDrawer` se espejó en el mismo chunk. Smoke e2e con
`desc=''`: header genérico, mail/campanita/línea con el texto del ítem.

**Lección.** Un pedido tiene un header (general) y una lista de ítems
(específicos): pasar el mismo string a ambos es duplicación. Y al vaciar un
campo que alimentaba varias superficies, revisar TODAS (portal + mail +
campanita + línea) — el §6 (revisar + ejercitar) lo cazó donde la lectura del
diff no.

## E-GG-186 · Envíos directos invisibles en el grid de correos + delivery-badge muerto
- **Síntoma:** Pablo (2026-08-20) emite una constancia de alumno regular a
  delacruzosvaldo432 con "Enviar por mail"; el mail SÍ sale (queda en
  `sent_emails`, `provider_msg_id` real, sin rebote) pero NO aparece en el grid
  de gerencia ("Cola de envíos") ni siquiera como pendiente.
- **Causa raíz (dos cosas):**
  1. El grid leía SÓLO `email_queue` con `.eq('kind','workflow')`. Las 5 vías de
     envío DIRECTO (send-constancia-email, send-certificado-email,
     send-comprobante-email, cj-enviar-pdf, notify-vencimientos) NO pasan por la
     cola: mandan sincrónico por Gmail/SMTP y registran únicamente en
     `sent_emails`. Nunca tocaban `email_queue` → invisibles en el grid.
  2. **Bug latente colateral:** el enriquecimiento del badge de entrega hacía
     `sent_emails.select('email_queue_id, …')`, pero esa columna NO existe en la
     BD (el código la asumía por la mig 0154). El query fallaba en silencio
     (destructuring sin manejar el error) → el badge bounced/complained nunca se
     pintaba.
- **Fix:** vista `v_email_registro` (mig 0432, ver DGG-141) que unifica
  `sent_emails` (todo lo enviado) + `email_queue WHERE status<>'sent'`
  (pendiente/errado); el grid pasa a llamarse "Correos enviados" y la lee. El
  `delivery_estado` ahora es nativo de la vista (viene de `sent_emails.estado`)
  → se elimina el segundo query roto y el badge vuelve a funcionar.
  INTENTO/Reintentar/Cancelar se gatean a `lane='cola'`; el preview resuelve por
  id tanto en cola como en envío directo (con hidratación de to_nombre/variables
  desde la cola cuando el mail vino del workflow).
- **Prevención:** cuando existan DOS registros de la misma entidad (cola vs
  ledger), la superficie de "todo" debe leer el superset (o una vista que los
  una), no una de las dos mitades — corolario de R19. Doble §6 (3 agentes +
  refutación + e2e `BEGIN`/`ROLLBACK` con 7 aserciones de dedupe/estado/RLS).
  Refutados 0; 3 higiene menores aplicadas (REVOKE anon sobre la vista, rama
  muerta `'error'` del CASE, `opened`/`clicked` al `DeliveryEstado`).
- **Fecha / módulo:** 2026-08-20 · configuración/emails, services/api/emails.ts,
  supabase/migrations/0432.
- **Follow-ups del mismo día (prueba en vivo):**
  1. **KPIs 503 (mig 0433).** Las 4 tarjetas disparaban 4 `count=exact` HEAD
     concurrentes sobre la vista RLS; un count aislado responde 200/933 rápido,
     pero 4 en paralelo bajo pico devolvían 503 esporádico → números erráticos
     (105/115 en vez de 933). Fix: RPC `gerencia_email_registro_kpis`
     (SECURITY INVOKER, `count() FILTER` en 1 pasada) reemplaza los 4 counts.
  2. **REG-6 · adjunto PDF invisible en el preview (reporte Pablo).** El "Ver"
     de la constancia mostraba el HTML pero no el chip del PDF: las 3 edge fns de
     envío directo (send-constancia-email, send-certificado-email, cj-enviar-pdf)
     construían el adjunto pero NO guardaban `attachments_filenames` en
     `sent_emails`. Fix: las 3 lo registran (`[pdfFilename]`) + `getEnvioPreview`
     cae a `attachments_meta` (comprobantes) + data-fix de las constancias
     existentes (CONST-2026-00001/00002). El modal ya renderiza el chip.

## E-GG-187 · Build local "verde" enmascaró un error de tsc → deploy de Vercel en ERROR (2026-08-21)

**Síntoma:** el commit 5704a0b (fixes §6 de DGG-142 E3) falló el build en
Vercel (`TS2345: ... missing administracion_id, servicio_vigencia_meses`)
aunque el build local había reportado exit 0 y producción quedó corriendo el
commit anterior sin los fixes.

**Causa raíz (dos capas):**
1. Al extender `ModeracionPendiente` (+2 campos) se actualizó el tipo y sus
   consumidores directos, pero `TrackingDetailPage` arma su PROPIA lista de
   pendientes con un mapper local sobre `data.lineas` (línea ~373) que quedó
   sin los campos nuevos. Grep por el tipo no lo atrapa: el objeto es un
   literal anónimo tipado por el `useMemo<ModeracionPendiente[]>`.
2. El build "verde" era mentira: `npm run build 2>&1 | tail -N` devuelve el
   exit code de `tail`, no del build. tsc falló y el pipe lo tragó.

**Fix:** mapper con los 2 campos desde el contexto del detail (hotfix
c9510c7) + hábito corregido: `set -o pipefail` SIEMPRE que el build se
pipee, o verificar `PIPESTATUS`. Verificado: deploy READY y live QA completo.

**Lección (suma al canon §5):** el "build limpio" del ciclo de cierre debe
probarse con exit code real (pipefail), no con la ausencia visual de errores
en el tail. Y al extender un tipo compartido, grep también por los USOS que
construyen literales (`useMemo<Tipo[]>`, mappers locales), no sólo por el
nombre del tipo.

## E-GG-188 · La idempotencia de dispatch-vencimientos nunca funcionó (índice único PARCIAL vs upsert de PostgREST) (2026-08-21, §6 E4)

**Síntoma (latente desde mig 0041):** `dispatch_vencimientos_log` tenía **0
filas de item en todo su historial** — sólo filas-resumen. El upsert de la
edge (`.upsert(..., { onConflict: 'vencimiento_id,offset_dias,canal' })`)
fallaba SIEMPRE con 42P10 silencioso (sólo console.error).

**Causa raíz:** `uq_dispatch_log_item` era un índice único **parcial**
(`WHERE vencimiento_id IS NOT NULL`). PostgREST genera `ON CONFLICT (cols)`
sin el predicado, y Postgres NO infiere índices parciales sin él. Ninguna
tríada se registró jamás; la idempotencia entre corridas dependía de que el
cron corriera exactamente 1 vez/día (cada tríada matchea un único día — por
eso no hubo duplicados visibles).

**Fix (mig 0447):** DROP del índice parcial + `ADD CONSTRAINT ... UNIQUE`
real (NULLS DISTINCT default → las filas-resumen con NULLs no chocan).
Verificado con upsert e2e: 1 fila, resultado actualizado.

**Lección:** un upsert de PostgREST contra índice único PARCIAL es un bug
silencioso garantizado — para tablas con upsert por columnas, usar SIEMPRE
constraint UNIQUE (o índice total). Sweep sugerido: buscar otros `.upsert(`
del repo cuyo target sea índice parcial.

## E-GG-189 · Un cliente autenticado podía forjar "aportes de la gestoría" (policy tl_admin_insert demasiado laxa) (2026-08-22, §6 E5)

**Síntoma (latente desde mig 0036, agravado por E5):** la policy
`tl_admin_insert` de `tracking_lineas` sólo exigía `autor_id = auth.uid()`,
`estado_asociado IS NULL` y tenancy. Un administrador cliente autenticado
podía INSERTar directo (PostgREST) una línea con `categoria='gestor_avance'`,
`moderacion_estado='pendiente'`, `gestor_label` ARBITRARIO (impersonando al
estudio real, ej. "gestor360") y — desde mig 0448 — `otorgamiento` con
cualquier jsonb SIN pasar por el sanitizador. Esa fila aparecía en la cola de
Moderación disfrazada de aporte de la gestoría, con el bloque de otorgamiento
pre-cargado y "Asentar en la ficha" tildado por defecto. La ficha seguía
gateada por gerencia (la RPC de moderación re-sanitiza y aplica sólo lo que
gerencia edita/aprueba — no había camino directo), pero era spoofing de
procedencia hacia el moderador humano.

**Cómo se encontró:** refutación adversarial del §6 de DGG-142 E5 (hipótesis
"el gestor no puede escribir la ficha" — resistió para el gestor anónimo,
pero el refutador encontró el vector lateral del CLIENTE autenticado
verificándolo contra las policies vivas). Tell forense: las líneas genuinas
de gestoría tienen `autor_id NULL` (las inserta la RPC SECURITY DEFINER);
las forjadas lo tienen NOT NULL.

**Fix (mig 0449):** policy endurecida — el INSERT del cliente ahora exige
además `categoria <> 'gestor_avance' AND moderacion_estado IS NULL AND
gestor_label IS NULL AND otorgamiento IS NULL`. El front nunca insertaba
directo (todo va por RPC), así que no rompe ningún flujo vivo. Smoke S2 en
prod: forja de gestor_avance → 42501; nota con otorgamiento → bloqueada;
nota normal del cliente → sigue pasando (todo en rollback).

**Lección:** cuando una tabla gana columnas "de rol" (gestor_label,
moderacion_estado, otorgamiento — columnas que sólo un flujo privilegiado
debería setear), las policies de INSERT abiertas a otros roles deben
RE-AUDITARSE en la misma mig: la policy vieja era correcta para el schema
viejo y quedó laxa con cada columna nueva. Checklist §6: por cada columna
nueva, "¿quién puede escribirla vía PostgREST directo?".

## E-GG-190 · Autofill de Chrome llenaba matrícula/legajo con provincia/ciudad → required satisfecho con basura (2026-08-22, JL-R5)

**Síntoma (reporte JL, caso García Alejandra 21/08):** en el form público
`curso-actualizacion` llegó una inscripción con `matricula_rpac: "Buenos
Aires"` y `legajo_rpac: "Ciudad Autónoma de Buenos Aires"`. La usuaria no
completó esos campos ("Perdón antes no complete matricula y legajo" en su
2º envío) — el autofill de DIRECCIÓN de Chrome los clasificó como
provincia/ciudad y los rellenó con su perfil. Ambos campos eran
`required: true`, pero el required se dio por satisfecho con la basura.

**Causa raíz:** inputs de texto sin `autocomplete="off"` con labels que el
heurístico de Chrome asocia a dirección + validación que sólo exigía
no-vacío. Hallazgo lateral: 2 fichas reales ya tenían la misma huella
asentada (matrícula "La Plata", legajo "Buenos Aires") — el fenómeno venía
ocurriendo silencioso.

**Fix (commit 8e4ea1e, 3 capas):** (1) helper `esCampoMatriculaLegajo`
(espejo del patrón `esCampoCuit`) → esos inputs renderizan con
`autocomplete="off"`; (2) `validate()` del runner exige AL MENOS UN dígito
— "Buenos Aires" no sale, con mensaje "tiene que incluir el número (ej.:
1503)"; (3) espejo server-side en la edge `submit-formulario` (v15,
deployada por CLI desde el repo — `~/.supabase/access-token` existe, no
hace falta transcribir edges al MCP). NO se exige sólo-números: hay
matrículas reales con siglas ("832 AVN y 797 ACP"), verificado contra las
72 fichas antes de elegir el criterio — un filtro de letras habría
bloqueado casos legítimos.

**Verificado en vivo:** POST crafteado con letras → 422 con el mensaje
exacto; POST con "832 AVN y 797 ACP" + "2/298878" → pasa (sólo frena el
comprobante requerido); form real en prod con "Buenos Aires" → toast
"Revisá el formulario" con ambos errores y el envío bloqueado; 0
submissions QA residuales.

**Lección:** todo campo de texto cuyo label pueda confundirse con dirección
(provincia, ciudad, calle, código) es candidato a basura de autofill; el
`required` NO protege contra valores auto-rellenados. Checklist de forms:
campos de identificadores numéricos → `autocomplete="off"` + validación de
forma (no sólo presencia). Y el criterio de validación se elige mirando los
DATOS REALES primero (la regla estricta obvia rompía casos legítimos).

## E-GG-191 · Circuit-breaker global de TRAMIX contaba legajos inexistentes como caída de infra (2026-08-22, DGG-146 §6 #12)

**Síntoma latente (encontrado por auditoría §6 antes de romper en prod):** el
circuit-breaker de TRAMIX vive en `tramix_throttle` como fila **singleton
GLOBAL**; 5 fallos consecutivos abren `circuito_abierto_hasta = now + 10 min`
para TODA la plataforma. En `tramix_record` (mig 0198) la lista de fallos
incluía `PARSE_ERROR`. Pero la edge `tramix-consulta` devuelve `PARSE_ERROR`
cuando un legajo NO matchea o está mal tipeado (`index.ts:198`), no sólo
cuando el markup cambió.

**Causa raíz:** conflación de dos cosas distintas bajo `PARSE_ERROR` — "no
hay resultado para este legajo" (evento normal) vs "no pudimos parsear la
respuesta de TRAMIX" (evento de infra). Mientras el único punto de consulta
era 1 legajo por trámite (cacheado 15 min), el tope de fallos no se tocaba.
DGG-146 (acceso libre desde el Inicio para consultar potenciales clientes)
invita a tipear legajos que probablemente no existan → 5 tipeos errados
seguidos habrían abierto el breaker 10 min, dejando a los CLIENTES del portal
sin poder consultar su propio expediente (CIRCUIT_OPEN).

**Fix (mig 0452):** `PARSE_ERROR` sale de `v_is_fail`. Una caída real de
TRAMIX se manifiesta como `TRAMIX_DOWN`/`TIMEOUT` (error de red/timeout),
`ERROR` (500) o `TC_BLOCKED` (pared de T&C) — esos SIGUEN abriendo el
breaker. Un cambio de markup produciría PARSE_ERROR en todos los legajos,
pero el breaker no es la herramienta para eso (abriría y reabriría cada 10
min con la misma UX rota; requiere fix de código). e2e R18 en rollback: 6
PARSE_ERROR seguidos → breaker cerrado; 5 TRAMIX_DOWN → breaker abierto.

**Lección:** un back-off/circuit-breaker debe disparar SÓLO por fallos de
infraestructura, nunca por resultados de negocio esperables ("no encontrado").
Antes de exponer una superficie nueva que cambia el patrón de tráfico (acá:
de "1 legajo caliente por cliente" a "N legajos fríos por staff"), revisar
que los gates/topes/breakers pensados para el patrón viejo no se vuelvan
hostiles con el nuevo.

## E-GG-192 · matrícula/legajo: blanco sólo bloqueado por `required` (fragilidad) + matcher que pegaba en radios (2026-08-23, DGG-148)

**Contexto:** reporte JL de "formulario que avanzó sin datos obligatorios".
El caso concreto (García, autofill "Buenos Aires") ya estaba cerrado por
E-GG-190. Pero la auditoría encontró dos problemas de diseño en el mismo
mecanismo:

1. **Fragilidad (Gap A):** el digit-check de E-GG-190 (`!/\d/` → error) corre
   DESPUÉS de `if (empty) continue` en runner y edge, así que NO valida el
   valor vacío. El blanco lo bloqueaba SÓLO la marca `required` del campo. Un
   campo matrícula/legajo creado sin `required` (builder/mig futura) volvería
   a dejar pasar el envío en blanco — el temor exacto de JL. Fix: obligatorio
   por invariante `(field.required || esCampoMatriculaLegajo) && empty`.

2. **Matcher demasiado amplio (§6 B3):** `/matr[íi]cula|legajo/i` sobre
   name+label pegaba en RADIOS cuyo label contiene la palabra —
   `tipo_persona_solicitante` "¿A nombre de quién está la matrícula?"
   (certificado-rpac, renovacion-rpac) con opciones "Persona física/jurídica",
   y `eventos.rol` "¿Sos administrador matriculado?" con "no". El digit-check
   los rechazaba con "tiene que incluir el número" → bloqueaba esas formas.
   Latente (0 envíos desde que E-GG-190 shipeó, 2026-08-22) pero real. Fix: el
   matcher exige `type='text'` (el identificador), excluyendo radio/select.

**Lección:** (a) una validación de "formato" ubicada tras el short-circuit del
vacío NO es defensa del "requerido" — si el invariante es "siempre presente y
con formato", el check de presencia debe ser independiente de la config. (b)
Un matcher por substring de label es frágil: "matrícula/matriculado" aparece en
preguntas que NO son el número. Acotar por tipo de campo (o marca explícita en
el schema), no sólo por texto.

## E-GG-193 · TRAMIX: la consulta de expedientes mostraba sólo la 1ª página (10 de N) (2026-08-25, reporte JL, legajo 282055)

**Síntoma (reporte JL, ejemplo concreto):** el modal "Mesa de Entradas Virtual
PBA" de un cliente con muchos expedientes mostraba sólo los primeros 10. El
sitio real de PBA lista el legajo 282055 (Alberto Alejandro Arturo Guinis) en
**2 páginas** (10 + 3 = 13 expedientes); nuestra ventana cortaba en los 10 de
la página 1 y perdía EXP 53921/25, 77029/26 y 102926/26.

**Causa raíz:** `tramix-consulta` hacía UN solo `GET /QueryExped?...&orderBy=LEGAJO`
+ un solo `parseResults()` (`index.ts:207-209`). `QueryExped` **pagina de a 10**
con enlaces "Anterior/Siguiente"; nunca se seguía el "Siguiente". El bug era
**silencioso**: la página 1 se autorreporta "Se han encontrado 10 expedientes
que coinciden" y parseábamos 10 → `count === expedientes.length` → sin PARSE_ERROR,
parecía completo. Latente hasta que un cliente con >10 expedientes lo notó.

**Fix (edge, sin migración):** helper `parseNextHref()` extrae el `<a>` cuyo
href contiene `direccion=SIGUIENTE`, y un loop en CONSULTAR sigue "Siguiente"
acumulando expedientes de todas las páginas (dedupe por `o:n:a`), con guard de
25 páginas y degradación graciosa (si una página falla, devuelve lo acumulado —
mejor que perder todo). **Dos gotchas del scraping que costaron el fix:**
1. El href de "Siguiente" arrastra el estado de la página previa **sin
   URL-encodear** (`denominacionInicial=ALBERTO ALEJANDRO ARTURO GUINIS`,
   `numeroInicial=EXP/225943/23`) → espacios literales que hacen fallar
   `fetch()`/curl con "URL malformed". Hay que `.replace(/ /g,'%20')` antes de
   seguirlo.
2. El href es `/TRAMIX/QueryExped?...` (path absoluto). Resolverlo con `BASE +
   path` duplicaría el `/TRAMIX` → hay que usar `ORIGIN` (host:port sin
   `/TRAMIX`), como ya hacía el manejo de redirects en `hit()`.

**Verificación:** algoritmo simulado sobre el HTML real de ambas páginas (10 +
3 → 13 únicos; `parseNextHref` sólo dispara en pág. 1). Deploy (v10) + e2e en
vivo contra la edge desplegada con un gerente QA efímero: `legajo 282055,
force:true` → `resultado OK, 13 expedientes, 1365ms`. Guinis es cliente real
→ su `tramix_cache` quedó pre-cargado correcto y completo. QA a 0 (0 users
`@gestionglobal.qa`, 2 gerentes reales intactos).

**Lección:** al scrapear un sistema legado paginado, la señal "página se
autorreporta N y parseé N" NO significa "traje todo" — N puede ser el conteo
de ESA página. La completitud se garantiza siguiendo la paginación hasta
agotarla, no comparando contra un contador local. Y todo href generado por el
servidor puede venir sin encodear: normalizar (espacios→%20, resolver contra
el origen) antes de seguirlo.

**Hardening §6 (2026-08-25, misma sesión, edge v11):** la auditoría §6 (3
agentes adversariales) encontró 5 hallazgos mayores en el fix inicial, todos
corregidos antes de cerrar:
1. **SSRF (seguridad):** seguíamos `nextHref.startsWith("http") ? nextHref`
   verbatim. TRAMIX viaja por **HTTP plano** (MITM factible): un "Siguiente"
   inyectado con host arbitrario se habría fetcheado. Fix: resolver SIEMPRE con
   `new URL(nextHref, BASE)` y **descartar cross-origin** (`u.origin !== ORIGIN`).
   Bonus: `new URL` URL-encodea TODOS los chars (no sólo espacios), más robusto
   que el `.replace(/ /g,"%20")` manual.
2. **Parcial cacheado como completo (correctitud, reintroduce el propio bug):**
   si una página fallaba (`catch break`) o se tocaba el tope, igual cacheábamos
   la lista parcial como fresca + `OK` → durante 15 min TODOS veían la lista
   incompleta servida como universo completo (choca con R19). Fix: flag
   `parcial` (en catch/tope/T&C-no-resuelto/cross-origin) → **no** upsert a
   `tramix_cache` cuando `parcial`, y `parcial` viaja en la respuesta.
3. **Tope de 25 páginas = truncación silenciosa (regla "no silent caps"):** un
   legajo con >250 exp. se cortaba sin avisar. Fix: `pages>=25 → parcial=true`.
4. **T&C / caída de sesión a mitad de paginación:** la 1ª consulta re-loguea
   ante `looksTC`, pero el loop no → una pared de T&C intermedia truncaba y se
   cacheaba como completo. Fix: `looksTC` dentro del loop, `getCookie(svc,true)`
   + reintento una vez, si sigue → `parcial`.
5. **Corte débil:** sólo cortaba por página vacía; un "Siguiente" persistente
   re-fetcheaba hasta 25×. Fix: `break` si la página no aportó expedientes
   nuevos (contador `added===0`). También refKey ahora incluye `t` y usa
   `#${i}` para filas degeneradas (no colapsan a "").
Residual aceptado (menores): sin presupuesto de tiempo global (acotado por
timeout×25) y `tramix_record` no distingue OK_PARCIAL (requeriría tocar el enum
de la RPC). Verificado en vivo v11: legajo 282055 → OK, 13 exp, `parcial:false`,
975ms. Prueba en browser (gerente QA, desktop + 360px): 13 expedientes, consola
limpia. **Lección meta:** un fix de scraping "que anda" (13 en el caso feliz)
puede ser inseguro (SSRF) y frágil (parcial→cache-poisoning) en los caminos de
error; la §6 adversarial sobre el propio fix reciente los sacó a la luz.

## E-GG-194 · Fecha contable corrida un día después de las 21 hs (BD + front en UTC) — barrido exhaustivo (2026-08-25, reporte JL)

**Síntoma (reporte JL, capturas):** una cobranza registrada el **24/08/2026 21:36
ART** quedó fechada **25-ago** — en la caja y en la Cta. Cte. del cliente (Cler
Oscar, $80.000). Fecha contable adelantada un día.

**Causa raíz:** la BD (PostgreSQL 17.6) corre en **UTC** y el front computaba
"hoy" con `new Date().toISOString().slice(0,10)` (= fecha **UTC**). Después de las
**21:00 ART** (= 00:00 UTC del día siguiente), tanto el front como los defaults
de columna (`now()::date`/`CURRENT_DATE`) y las RPC que resuelven "hoy"
server-side devolvían el **día siguiente**. 21:36 ART = 00:36 UTC del 25 → fecha
25.

**Fix (barrido exhaustivo, aprobado por Pablo). NO se hizo `ALTER DATABASE SET
timezone`** (habría cambiado la serialización de TODOS los `timestamptz` de +00 a
-03, con riesgo en los string-slices crudos que aún existen — ver deuda abajo).
En su lugar:
- **Backend mig 0454:** helper `public.hoy_ar()` = `(now() at time zone
  'America/Argentina/Buenos_Aires')::date`; 4 defaults de columna de fecha de
  negocio (`comprobantes.fecha/periodo`, `movimientos.fecha`,
  `tabulador_precios.vigente_desde`) → `hoy_ar()`; **29** funciones que resuelven
  `current_date`/`now()::date` con `ALTER FUNCTION … SET TimeZone='America/
  Argentina/Buenos_Aires'` (hace que `current_date` DENTRO de la función resuelva
  en AR **sin** reescribir el cuerpo ni cambiar la serialización de ningún
  `timestamptz`).
- **Backend mig 0455 (anexo, §6 Agente B):** 12 funciones más con `now()`/
  `current_date` crudos → `hoy_ar()` / `date_trunc('month', now(), 'AR')` de 3
  args (preserva tipo). Cubre: defaults de parámetro `DEFAULT CURRENT_DATE` (el
  `SET TimeZone` NO llega al default del parámetro — se evalúa en la tz de sesión
  antes del cuerpo), analitica mensual/ventana, y el año de los códigos de
  certificado/trámite (`to_char(now(),'YYYY')`).
- **Frontend:** 3 helpers en `src/lib/dates.ts` — `hoyISO()`, `hoyISOoffset(n)`,
  `toISODate(Date)` (Intl `en-CA` timeZone AR) — aplicados a **~45** sitios que
  persistían/mostraban "hoy" en UTC (defaults de `<input date>`, cobranzas,
  comprobantes, movimientos, vencimientos, rangos, stamps de filename…).
- **Edge:** `dispatch-vencimientos` computaba `hoyIso` en UTC → AR (espejo del
  gate de BD; hoy inocuo por el cron 09:00 AR, defensivo).
- **Data-fix:** 3 comprobantes + 1 movimiento corridos → `fecha =
  (created_at at time zone 'AR')::date` (todos a 24-ago). Barrido de la firma
  `fecha=UTC-day AND fecha<>AR-day` → **0 filas** remanentes.

**§6 doble auditoría (3 agentes + e2e).** Agente A (front): 4 gaps del patrón
`.toISOString()` **partido en varias líneas** que el reemplazo single-line no vio
(2 críticos = defaults de vencimiento hoy+15 persistidos → `hoyISOoffset(15)`; 2
menores de filename) — fixeados. Agente B (backend): 5 gaps MENOR, 0 críticos —
todos fixeados en mig 0455. Agente C (colaterales): confirmó el data-fix (0
huecos) y descubrió una **familia distinta** de bug pre-existente (date-only
guardado como `timestamptz` y leído con dos convenciones). **e2e:** demostrado el
escenario JL (`'2026-08-25 00:36+00'` → UTC-date 25 vs AR-date 24) + INSERT real
rollbackeado confirmando el default `hoy_ar()`.

**Gotcha capitalizada:** el GUC de timezone se guarda en `pg_proc.proconfig` como
`TimeZone` (capitalizado), NO `timezone` — un smoke check case-sensitive da
falso-0. Y `date_trunc` de 3 args (`date_trunc('month', now(), 'AR')`, PG16+)
trunca en otra tz **preservando `timestamptz`** — mejor que `at time zone` cuando
no querés cambiar el tipo del resultado.

**Deuda documentada (familia date-only↔timestamptz, §6 Agente C — chunk propio
pendiente):** se fixearon los 2 confirmados visibles (C#1 lista de trámites
`vence_at` mostraba 10/9 vs editor 11/9 → `formatDateShort` slice-local; C#2
voucher `expira_at` lista 24 vs drawer 25 + arrastre al re-guardar →
`toISODate(new Date())`). Quedan como deuda para un barrido dedicado de
convención de almacenamiento: **C#4** agenda `start_at.slice(0,10)` agrupa por día
UTC; **C#5** comunicaciones `visible_hasta` a medianoche-UTC (banner expira ~3h
antes); **C#7/#11** los helpers de *display* (`formatTimestampDate`,
`formatDateTime`, `TramitesListPage.formatFecha`) usan la TZ del **browser** (no
fuerzan AR) — coherentes para gerente en AR (single-tenant), frágiles fuera.

**Lección:** en un sistema con BD en UTC y usuarios en una sola zona, "hoy" es
ambiguo en la ventana nocturna. `hoy_ar()` (tz-independiente) es la fuente de
verdad server-side y `hoyISO()` la del front. Y date-only guardado como
`timestamptz` es una trampa doble: la convención de guardado (medianoche-UTC vs
EOD-AR) determina si el read correcto es `.slice()` o TZ-aware — nunca mezclar.

**Anexo — chunk de normalización date-only↔timestamptz (2026-08-25, misma
sesión, OK de Pablo).** Se cerró la familia que la §6/C descubrió, code-only
**sin migración de datos** (verificado: `agenda_events` y `comunicaciones` tienen
**0 filas** hoy → los fixes son forward-only). Cambios:
- **C#11 (raíz del display):** `formatTimestampDate` + `formatDateTime`
  (`src/lib/dates.ts`) fuerzan `timeZone: 'America/Argentina/Buenos_Aires'`.
  Para single-tenant AR es idéntico para un browser AR y **corrige** el caso de
  browser en otra TZ (mostraba el día del browser, no el AR). Igual en
  `TramitesListPage.formatFecha` (created_at).
- **B#1 (§6, real visible):** `ComprobanteDetailPage.tsx` mostraba la fecha de
  una **nota de crédito** con `formatDateShort(created_at)` — `created_at` es
  timestamptz, y `formatDateShort` lo trata date-only → una NC creada de noche
  AR mostraba el día siguiente. Fix: `formatTimestampDate(created_at)` (el bug
  **inverso** de la familia: instante leído como date-only).
- **C#5:** `comunicaciones.visible_hasta` se guarda ahora a **fin-de-día AR**
  (`${v}T23:59:59-03:00`) en vez de medianoche-UTC (antes "visible hasta el 24"
  expiraba 21hs del 23 AR). El único lector server (`comunicaciones_vigentes_
  cliente`, mig 0156) compara `visible_hasta > now()` → coherente. Prefill →
  `toISODate(new Date())` (round-trip cerrado).
- **C#7:** `comprobantes.ts esComprobanteVencido` computaba "hoy" con getters
  del browser → `hoyISO()` (AR). `vencimiento` es `date` → slice correcto.

**§6 (3 agentes) del chunk:** A verificó los **21 call-sites** de
`formatTimestampDate`/`formatDateTime` contra las `CREATE TABLE` reales → todos
reciben `timestamptz` (ningún date-only llega a esos helpers = 0 regresión de
corrimiento). B/C: 0 regresiones en los 5 archivos; storage↔filtro backend
coherente.

**Deuda asumida (documentada, NO barrida — estabilidad primero):** ~28 formatters
`toLocaleString('es-AR')` **inline** (sin `timeZone`), incl. el display de
**agenda** (`agenda/` no usa los helpers AR — verificado) y el comparador de sort
por `slice(0,10)` de agenda. Todos dependen de la TZ del browser → **AR-correctos
para todos los usuarios reales** (single-tenant AR); sólo divergirían en un
browser no-AR. Barrer 28 formatters inline en vivo agrega superficie de regresión
por beneficio real cero → se deja como hardening opcional futuro.

## E-GG-195 · El avance del trámite rebotó al email VIEJO pese a la corrección del wizard (persistencia de dato viejo — caso TABOADA, reporte JL) — 2026-08-26

**Síntoma (reporte JL):** un alumno/cliente (TABOADA) se registró con su propio
email mal escrito. La plataforma lo detectó por el **rebote del 1er mail** (aviso
de formulario recibido) — funcionó perfecto y él informó el correcto. En el
**wizard de admisión** se corrigió el email. A partir de ahí, los mails de las
distintas instancias (bienvenida, servicio activado) **empezaron a llegar** bien.
**PERO** el último mail (reporte de un avance del trámite) **rebotó al email
errado** — el que se suponía "pisado de modo definitivo" por la corrección.

**Causa raíz — snapshot viejo del email en el trámite.** El email del cliente
vive en varios lugares: `administraciones.email` (canónico), `auth.users.email`
(login del portal), y **snapshots** copiados en el momento: `tramites.
solicitante_email` y `solicitudes.solicitante_email`. La corrección del wizard
actualizó **sólo** `administraciones.email`. En `solicitud_activar` (al admitir),
el trámite **snapshotea** `solicitante_email` **desde la SOLICITUD**
(`v_sol.solicitante_email` = el email ORIGINAL errado del formulario), no desde
la administración corregida. Resultado: `administraciones.email`=correcto,
`tramites.solicitante_email`=viejo. La resolución del destinatario del avance
(mig 0319) es `admin_login_email(admin) → tramites.solicitante_email →
administraciones.email`: mientras el cliente **no tiene usuario de portal**,
`admin_login_email` devuelve vacío y **cae al snapshot viejo**, que tapa el
canónico corregido → rebote. Los mails de bienvenida/servicio llegaban porque
esos leen `administraciones.email` directo (canónico).

**Fix de fondo (mig 0456 + 0457) — "que ningún otro caso similar suceda esto de
la persistencia de un dato viejo" (pedido literal de Pablo):**
- **0456 P1 · el trámite snapshotea el email CANÓNICO del admin**, no el de la
  solicitud: `v_email_admin` con fallback al de la solicitud sólo si el admin no
  tiene (técnica `pg_get_functiondef + replace + EXECUTE`, token único verificado).
- **0456 P2 · trigger `sync_tramite_email_on_admin_email_change`** (`AFTER UPDATE
  OF email ON administraciones`, **SECURITY DEFINER** por R17 — `tramites` tiene
  RLS con write): si el email del admin se corrige **después**, propaga a
  `tramites.solicitante_email`. Cubre las correcciones post-admisión.
- **0456 P3 · backfill** de los trámites ya rotos (snapshot ≠ canónico) → canónico.
- **0457 (hallazgos §6) · rama ELSE de `solicitud_activar`** (A#1: cuando la
  solicitud ya tenía `cliente_id` vinculado, `v_email_admin` nunca se poblaba →
  mismo bug por otra rama) ahora hace `SELECT email,nombre INTO v_email_admin,…`;
  y la RPC + el trigger extendido pisan también **`solicitudes.solicitante_email`**
  (A#2/B#1: el modal "Responder" de gerencia escribía a la dirección vieja) +
  backfill de solicitudes activadas.
- **Frontend (C#1) · `AdministracionFormDrawer`:** el campo **Email queda de sólo
  lectura** cuando el cliente ya tiene usuario de portal (`user_id` seteado), con
  hint a **"Corregir mail de acceso"**. Editar sólo la ficha pisaría el canónico y
  sus snapshots (vía trigger) pero **NO** `auth.users.email` (login) → split
  silencioso. El asistente `corregir-email-acceso` (edge, DGG-117 FC) actualiza
  login + ficha juntos. En alta nueva (sin `user_id`) sigue editable.

**§6 doble auditoría (3 agentes) + e2e (R18).** El núcleo (0456) quedó correcto,
no-recursivo (el UPDATE a `tramites` dispara backfill admin→tramites que NO toca
`email` → el trigger `AFTER UPDATE OF email` no re-dispara) y R17-compliant.
Hallazgos residuales A#1/A#2/B#1/C#1 → cerrados en 0457 + frontend. **e2e
demostrado con `BEGIN`-equiv/`RAISE EXCEPTION`-rollback:** (1) activación por rama
ELSE → `tramite_email` y `solicitud_email` quedan **canónicos** (antes: viejos);
(2) corrección post-activación del email del admin → trigger sincroniza `tramites`
**y** `solicitudes`. R16 verificado (0 overloads ambiguos).

**Prevención / lección:** cuando un dato del cliente (email, nombre, teléfono) se
**snapshotea** en tablas hijas al crear un registro, la fuente del snapshot debe
ser el **canónico** (`administraciones.*`), nunca un snapshot intermedio (la
solicitud, que congela lo que tipeó el usuario). Y toda corrección del canónico
necesita **propagación a los snapshots** (trigger) + **backfill** de lo ya roto.
El email es doble-trampa porque además es el **login** (`auth.users.email`):
editarlo requiere el asistente que toca ambos, no un UPDATE suelto a la ficha.

## E-GG-197 · Build de Vercel falló por `noUncheckedIndexedAccess` — esbuild no chequea tipos (2026-09-05, DGG-157)

**Síntoma:** al pushear DGG-157 (commit `cc764d5`), el build de producción de Vercel
**falló** (`npm run build` → `tsc --noEmit && vite build`, exit 2). Mail de Vercel
"Production deployment failed". Producción NO se actualizó (Vercel bloquea el deploy
que no compila; siguió sirviendo el deploy bueno anterior).

**Errores TS (8, todos del mismo patrón):**
```
ContenidoTab.tsx(98,24): error TS18048: 'a' is possibly 'undefined'.
ContenidoTab.tsx(99,24): error TS18048: 'b' is possibly 'undefined'.
... (moverModulo líneas 98-99 y moverClase 263-264)
```

**Causa raíz:** el `tsconfig` tiene **`noUncheckedIndexedAccess: true`**, así que un
acceso indexado (`data.modulos[i]`, `modulo.clases[idx]`) es de tipo `T | undefined`,
NO `T`. El guard de rango (`if (j < 0 || j >= arr.length) return;`) NO le alcanza a TS
para narrowear el elemento a definido. Al hacer `a.id` / `b.orden` sobre el swap →
TS18048.

**Por qué no lo caché localmente:** el `tsc`/`vite build` local se cuelga por un
problema ambiental de la máquina (0% CPU), así que estaba validando con **esbuild**
(`--loader:.tsx=tsx`). **esbuild transpila (strippea tipos) pero NO los chequea** →
pasa código con errores de tipo. Es un sustituto de sintaxis, no de typecheck.

**Fix (commit `8af1830`):** guard explícito que narrowea, antes de usar el elemento:
```ts
const a = data.modulos[i]; const b = data.modulos[j];
if (!a || !b) return; // narrowing para noUncheckedIndexedAccess
```
Verificado: `tsc --noEmit` local corrió limpio esa vez (el cuelgue resultó transitorio)
+ Vercel READY.

**Aprendizaje:** (1) esbuild NO reemplaza a `tsc --noEmit` — sólo caza sintaxis, no
tipos; cuando toco tipos y no puedo correr tsc, el build de Vercel es el único
validador real y hay que asumir que puede fallar. (2) El cuelgue de `tsc` local es
**frecuentemente transitorio**: reintentarlo 1-2 veces suele completar (~35-40s, igual
que Vercel) antes de caer al fallback. (3) Con `noUncheckedIndexedAccess`, todo
`arr[i]` necesita `if (!x) return` / `?.` — un guard de longitud no basta. Ver memoria
[[reference_build_validation]].

## E-GG-198 · El cierre de trámite ofrecía "programar próximo vencimiento" sin mirar el resultado (2026-09-10, DGG-160)

**Síntoma (lo detectó Pablo mirando el modal de cierre):** al apretar "Cerrar
trámite y programar próximo vencimiento", el asistente de vencimientos se abría
SIEMPRE (con administración), sin importar el motivo elegido. Cerrar una renovación
RPAC como **RECHAZADA** o **ABANDONO** igual abría el asistente RPAC con matriculación
= hoy → si JL lo completaba, seteaba `matricula_rpac_fecha/_vencimiento` y creaba 3
vencimientos vigentes (renovación + DDJJ + curso) por una matrícula que **nunca se
otorgó** → alarmas y avisos falsos al cliente.

**Causa raíz:** `CerrarTramiteDialog.onCerrado()` se llamaba SIN pasar el resultado, y
`handleCerradoOk` encadenaba `abrirProgramadorVencimiento()` sólo condicionado a que
hubiera `administracion_id` — nunca a `motivo.satisfactorio`. El "próximo vencimiento"
sólo tiene sentido en un cierre satisfactorio (otorgada/presentada/concluyó). Además,
en kanban/lista el cierre por *drag* ni siquiera capturaba un motivo (`useAvanzarTramite`
mandaba el equivalente a `satisfactorio=true`), y `ModeracionPage` abría el programador
sin gatear por servicio.

**Fix (DGG-160):** la 2ª emergente se abre sólo si `satisfactorio && servicioRenueva()`
(`esServicioRpacMatricula(codigo) || vigencia_meses != null`). El diálogo informa
`{satisfactorio, motivo}` al padre. En kanban/lista, cerrar un servicio que renueva se
**enruta al mismo `CerrarTramiteDialog`** (vía `useAvanzarTramite.cerrarConMotivo`, que
corre los gates de cobranza y delega el cierre al diálogo) → paridad con el detalle
(decisión de Pablo). Moderación gatea por `vigenciaMeses`. Verificado en vivo (Vercel):
cerrar Rechazada → 0 vencimientos, matrícula NULL, sin asistente; y el botón del kanban
abre el diálogo de motivo (no cierre directo).

**Aprendizaje / notas:** (1) todo encadenamiento post-acción tiene que mirar el
RESULTADO, no sólo la existencia de la entidad. (2) El escape E-GG-139 "cerrar sin
cobrar" de un arancelado sin comprobante NO se pierde: el diálogo cierra igual
eligiendo Rechazada/Abandono, porque `tracking_cerrar` setea `cierre_satisfactorio=false`
y el trigger `tramite_cerrar_exige_cobrado` sólo bloquea si `cierre_satisfactorio IS
DISTINCT FROM false` — de hecho el propio mensaje del trigger dice "cerralo como
rechazado/abandono desde el detalle". Lo único imposible (por diseño, en todas las
superficies) es cerrar un arancelado sin comprobante como SATISFACTORIO. (3) GAP R14/R15
documentado: en kanban/lista los servicios que NO renuevan cierran por `updateTramite`
sin capturar motivo → `motivo_cierre`/`cierre_satisfactorio` quedan según la superficie;
aceptable (kanban nunca tuvo diálogo de motivo), a revisar si se quiere paridad plena.
(4) Deuda latente: `TramiteDetailPage` legacy (no ruteado, redirige a TrackingDetail)
usa `useAvanzarTramite` sin `cerrarConMotivo` — si alguna vez se re-rutea, saltearía el
gate; borrarlo o marcarlo `@deprecated`.

## E-GG-199 · El Curso de Actualización RPA (CABA) no se podía matricular: categoria='otro' (2026-09-10, DGG-162)

**Síntoma (reporte Pablo):** el "Wizard de activación / Flujo Maestro" de una solicitud de
**Curso de Actualización RPA (CABA)** (alumna SANCLAUDIO) completaba vínculo+trámite,
comprobante y cobranza, pero fallaba en **"Matricular en el curso"** con *"El trámite no
existe, no es de curso o no pertenece a este cliente"*. La alumna ya cursaba otro curso;
la sospecha era el "2 cursos en simultáneo".

**Causa raíz (NO era lo de los 2 cursos):** el trámite quedó con **`categoria='otro'`**.
`solicitud_activar` mapea `servicio_slug → categoria` con un CASE que sólo tenía
`'curso-formacion'` y `'curso-actualizacion'` (RPAC/PBA) como `'curso'`. El curso CABA usa
el slug **`'curso-actualizacion-caba'`** (servicio `rpa_actualizacion`) → caía en `ELSE
'otro'`. El guard de `curso_asignar_alumno` (mig 0434) exige `categoria='curso'` → rechazo.
Un alumno en 2 cursos DISTINTOS no genera conflicto (verificado e2e).

**Fix (mig 0467):** (1) agregar `WHEN 'curso-actualizacion-caba' THEN 'curso'` al CASE;
(2) DEFENSA por código de servicio de curso (`rpa_actualizacion` / `curso_actualizacion_rpac`
/ `curso_formacion_rpac` → 'curso') para no depender sólo del slug; (3) backfill del único
trámite roto (ffae2ad9 → 'curso'). Se parcheó la definición viva con `pg_get_functiondef` +
`regexp_replace/replace` (patrón de 0457) con guardas fail-safe. §6: rollback-test del patch
(compila + toma) + no-corrupción (todos los mapeos previos intactos) + matriculación e2e
EXITOSA con el trámite corregido (alumna en 2 cursos, sin conflicto).

**Aprendizaje:** un mapeo hardcodeado `slug → categoria` es frágil: cada servicio/curso nuevo
que no matchee cae en `'otro'` y rompe el flujo aguas abajo (acá, la matriculación). La red
por **código de servicio** lo mitiga; lo ideal sería una bandera `es_curso` en `servicios`
(deuda anotada). Regla derivada: al sumar un servicio con slug nuevo, revisar el CASE de
`solicitud_activar`.


## E-GG-200 · Un Pago a Cuenta imputado a un trámite quedaba "Sin descripción" (2026-09-10)

**Síntoma (reporte Pablo):** la cobranza de **Ayastuy Martin** se cargó como **Pago a Cuenta**
(el trámite todavía no había ingresado). Cuando el trámite ingresó y se le imputó ese pago a
cuenta, la descripción del movimiento NO cambió → quedó **"Sin descripción"**. El caso correcto
(**DEBERNARDI**) muestra **"Cobranza · Inscripción al RPAC"**.

**Causa raíz:** hay DOS vías para "convertir un ingreso en cobranza de un comprobante":
- `fz_identificar_movimiento` (para un ingreso **pendiente_id**, "Ingreso No Identificado") — deriva
  la descripción `'Cobranza · <primer item del comprobante>'` **antes** de imputar, y **luego**
  llama a `imputar_credito_a_comprobante`. Por eso DEBERNARDI salió bien.
- `imputar_credito_a_comprobante` **directo** (para un pago a cuenta **ya identificado**, que suma
  saldo a favor). Esta vía inserta en `movimiento_imputaciones` pero **nunca tocaba
  `movimientos.descripcion`** → el pago a cuenta conservaba su descripción vacía (NULL).

**Fix (mig 0469):** `imputar_credito_a_comprobante`, tras imputar, hace un `UPDATE
movimientos.descripcion = 'Cobranza · <item>'` (fallback al número de comprobante) **sólo si la
descripción está vacía** (no pisa lo que el gerente escribió a mano — verificado e2e). + **backfill**
de la clase completa (2 filas vivas: Ayastuy Martin, Mercerat Virginia → "Cobranza · Renovación de
matrícula RPAC"). Sólo cambia el TEXTO de display; montos/saldos/imputaciones intactos.

**§6 (3 agentes + e2e BD con rollback):** e2e probó que imputar un pago a cuenta sin descripción
la setea a "Cobranza · <item>", y que NO pisa una descripción existente. Prueba en vivo (Vercel,
gerente): la lista "Movimientos" muestra el ingreso de Ayastuy como "Cobranza · Renovación de
matrícula RPAC", consola limpia.

**Aprendizaje:** cuando dos flujos convergen en el mismo estado final (identificar vs imputar
directo), la lógica de "rotular" el movimiento debe vivir en el punto COMÚN (la imputación), no
sólo en uno de los dos caminos de entrada. Regla derivada: `imputar_credito_a_comprobante` es el
único punto que asienta la cobranza en el movimiento — cualquier vía nueva de imputación debe
pasar por ahí (o replicar el rótulo).


## E-GG-201 · Dos widgets con el mismo set de tablas realtime crasheaban el Inicio (2026-09-10)

**Síntoma:** tras deployar DGG-166, el dashboard de gerencia (Inicio) mostraba "Algo no funcionó
como esperábamos" (ChunkErrorBoundary). Consola: `cannot add postgres_changes callbacks for
realtime:rt:matricula_condiciones+curso_matriculas+certificados after subscribe()`.

**Causa raíz:** `useRealtimeRefresh` nombraba el canal Supabase `rt:${tables.join('+')}`. El nuevo
`EgresadosSinCertWidget` (DGG-166) y el `CertsRetenidosWidget` existente están AMBOS en el Inicio y
usan el MISMO trío `['matricula_condiciones','curso_matriculas','certificados']` → mismo nombre de
canal. El 2.º `supabase.channel(name)` devolvía el canal ya suscripto por el 1.º; el `.on()`
posterior del hook (que corre antes de un `.subscribe()` propio, pero sobre un canal YA suscripto)
tiraba el error, que el error boundary escalaba a caída de toda la página. Bug LATENTE del hook
(asumía que el set de tablas era único por canal); el `CertsRetenidosWidget` era el único consumidor
de ese trío hasta que DGG-166 sumó el segundo.

**Fix:** sufijo incremental por instancia del hook — `rt:${tables.join('+')}:${id}` (id de un
contador de módulo, asignado una vez por hook). Canales siempre distintos → sin colisión. Aditivo:
no cambia el comportamiento de las ~25 suscripciones de un solo consumidor.

**Por qué la §6 estática no lo vio:** 3 agentes adversariales + e2e en BD dieron el feature como
correcto — el bug NO estaba en la lógica de BD ni en un archivo aislado, sino en la INTERACCIÓN de
dos componentes montados juntos. **Sólo la prueba en vivo obligatoria (Inicio real, ambos widgets)
lo reveló.** Regla derivada: al agregar un componente que suscribe realtime a un set de tablas,
grepear si otro componente ya usa ese mismo set; y —cerrado de raíz— el hook ahora garantiza canales
únicos. Es el caso testigo de por qué el canon exige prueba en vivo además de la doble auditoría.

## E-GG-202 · CRÍTICO: cualquier usuario logueado podía autoconvertirse en gerente (escalada de privilegios vía profiles.role) (2026-09-13, auditoría C1)
- **Síntoma:** hallazgo de la auditoría arquitectónica (no reportado por usuario;
  vulnerabilidad viva en prod). El rol de un usuario se decide por
  `public.profiles.role` (fuente de verdad de `get_user_role()`/`is_staff()`).
- **Causa raíz:** el rol de BD `authenticated` tenía **UPDATE a nivel TABLA** sobre
  `public.profiles` (todas las columnas), y la única policy de write
  (`profiles_update_self`, USING/WITH CHECK `id = auth.uid()`) **no restringe
  columnas**. Combinado: cualquier usuario logueado (un administrador del portal,
  p.ej.) podía `UPDATE profiles SET role='gerente' WHERE id = auth.uid()` y volverse
  STAFF; ídem `administracion_id` (secuestro de tenancy) o `activo` (reactivarse tras
  una baja). Es el default permisivo de Supabase (tema T1 de la auditoría): el
  aislamiento dependía de guards internos, pero la escritura self-service de perfil
  quedó como UPDATE de tabla completa. RLS **sí** aislaba filas ajenas (verificado:
  update de fila ajena afecta 0 filas); el hueco era exclusivamente la columna.
- **Fix (mig 0475):** `REVOKE UPDATE ON public.profiles FROM authenticated` (+ REVOKE
  explícito de las columnas sensibles) y `GRANT UPDATE (full_name, phone, avatar_url)
  ON public.profiles TO authenticated`. Ese es el whitelist exacto que el front
  escribe en autoservicio (profiles.ts:62, perfil.ts:33). El resto de columnas se
  escribe por vías que NO dependen de ese grant: `pwa_*` y `onboarding_checklist` por
  RPC SECURITY DEFINER (owner postgres), `updated_at` por trigger BEFORE UPDATE
  (`trg_profiles_touch`, no requiere privilegio de columna del invoker), y
  `role/administracion_id/partner_id/activo` sólo por RPC SECURITY DEFINER de gerencia
  o edge fns con service_role (`crear-gerente`, `alta-cliente-portal`). service_role
  no se tocó.
- **Prueba:** suite e2e de 15 hipótesis con impersonación de `authenticated` (SET ROLE
  + jwt claims) y rollback forzado, corrida ANTES (baseline: H1 role/H2 admin_id/H4
  activo/H5 updated_at/H6 onboarding/H7 mezcla = VULNERABLE) y DESPUÉS (H1-H7 bloqueadas
  con 42501; self-service H8-H11 OK 1 fila; RLS H12 0 filas ajenas; INSERT H13 bloqueado;
  RPCs SECURITY DEFINER H14-H15 OK). Snapshot de grants post-fix: authenticated UPDATE
  sólo en `avatar_url, full_name, phone`. Cero mutación en datos reales.
- **Prevención:** toda tabla con columnas de rol/tenancy/estado que `authenticated`
  pueda escribir debe usar **GRANT de columna** (whitelist), no UPDATE de tabla; las
  policies RLS de write NO restringen columnas por sí solas. Barrido de blast-radius
  a otras tablas: ver DGG-168.
- **Fecha / módulo:** 2026-09-13 · auth / profiles / seguridad.

## E-GG-203 · CRÍTICO: la anon key (pública) pasaba el auth de alta-cliente-portal → alta de "administrador" y secuestro de administraciones por cualquiera (2026-09-13, auditoría C2)
- **Síntoma:** hallazgo de la auditoría (vulnerabilidad viva en prod). La edge fn
  `alta-cliente-portal` crea un usuario `auth.users` con `role='administrador'`,
  vincula `administraciones.user_id` y encola un email con credenciales reales.
- **Causa raíz:** el chequeo de auth era `if (bearerToken.length < 20) return 401`. La
  **anon key** —pública, embebida en el front, un JWT de ~220 chars— pasaba ese
  chequeo. Cualquier visitante NO autenticado podía POSTear `{administracion_id, email,
  nombre}` y: (1) crear una cuenta `administrador`, (2) upsertear `profiles` con ese rol
  + el `administracion_id` de un cliente ajeno, (3) **sobreescribir
  `administraciones.user_id`** apuntándolo a su propia cuenta → SECUESTRO del portal de
  cualquier administración, y (4) hacerse enviar credenciales por email. Verificado en
  vivo pre-fix: anon key + admin inexistente devolvía 404 (auth bypaseada, llegaba al
  lookup).
- **Fix (edge fn v9, espeja `blanquear-password`/`crear-gerente`):** auth-gate real —
  aceptar SÓLO (a) service_role (`bearer === SUPABASE_SERVICE_ROLE_KEY`, el caller del
  trigger pg_net) o (b) JWT de usuario staff (`admin.auth.getUser(bearer)` + `profiles.role
  ∈ {gerente, operador}`); rechazar todo lo demás. **Anti-secuestro:** si la
  administración ya está vinculada a OTRO usuario, no se re-apunta `user_id` (409);
  idempotencia sólo si resuelve al mismo user. `verify_jwt=false` se mantiene y se
  documentó en `config.toml` (el gate real es interno; el gateway igual dejaría pasar la
  anon key por ser JWT válido).
- **Prueba (v9, en vivo, sin emails, sin datos reales tocados):** anon→401, sin-auth→401,
  basura→401, publishable→401, GET→405, administrador (no staff)→403, gerente→OK
  (409 anti-secuestro / 404 lookup), operador→OK. Anti-secuestro verificado: el
  `user_id` del admin linkeado quedó intacto. Usuario QA efímero creado por SQL y
  borrado (0 residuo). Se minteó un JWT real vía `/auth/v1/token` para las pruebas de
  rol (el rol se lee vivo de `profiles.role`, no del JWT, así que con un token se probó
  toda la matriz de roles).
- **Nota:** el trigger `trg_admin_provision_user` (auto-provisión al INSERT de
  administración) está enabled pero **inerte hoy** (`app.service_role_key` no está
  configurado en la BD) → el provisioning real corre por el wizard de gerencia (JWT
  staff). El fix cubre ambas vías.
- **Prevención:** ninguna edge fn que mute datos o envíe emails debe autenticar por
  longitud de token; usar el patrón service_role-o-staff-JWT. Barrido a otras edge fns:
  ver DGG-168.
- **Fecha / módulo:** 2026-09-13 · edge functions / auth / seguridad.

## E-GG-204 · ALTO: cualquier cliente logueado podía mandar email arbitrario desde la casilla de la empresa (send-comprobante-email) (2026-09-14, auditoría C2b)
- **Síntoma:** hallazgo de la revisión adversarial de la auditoría (no reportado por usuario). La edge fn `send-comprobante-email` envía desde `contacto@gestionglobal.ar` vía Gmail API.
- **Causa raíz:** el único control era que el caller pudiera LEER el comprobante (RLS bajo su JWT); NO se miraba el rol. Los destinatarios (`to`/`cc`/`bcc`), asunto y PDF venían del caller. Un cliente del portal (role `administrador`) podía invocarla con `to` arbitrario → **usar la casilla de la empresa para phishing/spam a terceros**, salteando el throttle de la cola. El modal `EnviarComprobanteModal` se usa en gerencia (facturación) Y en el portal del cliente, así que un staff-gate simple habría roto el flujo legítimo del cliente.
- **Fix (edge fn v18; decisión de Pablo: restringir destinatarios del cliente):**
  1. Auth-gate por ROL (`getUser` + `profiles.role`): staff (gerente/operador) sin límite; cliente (no-staff) SÓLO puede enviar a casillas ACTIVAS de SU administración (`administracion_emails`, que es **staff-managed** — INSERT/UPDATE/DELETE gateados por `is_staff()`, así que el cliente no puede inyectar direcciones) + su propio email de acceso **confirmado** (`email_confirmed_at`). Fuera de eso → 403.
  2. Cuerpo SIEMPRE server-render (se ignora `payload.html`).
  3. **Anti-inyección MIME** (hallazgos de la §6 sobre el propio fix): se valida CADA `to`/`cc`/`bcc` contra CR/LF + caracteres de control + formato de email, para TODOS (incluido staff), ANTES de armar el MIME (cierra CRLF header-injection que un staff podía usar para colar un `Bcc:` externo); se unifica el dato validado con el enviado; y `pdf_filename` se sanea (strip CR/LF/comillas/backslash/control) antes de interpolarlo en `name=`/`filename=` (cerraba una inyección de parte MIME/HTML de phishing por parte del cliente).
- **Prueba (v18, live):** cliente→externo 403; cliente→casilla permitida/su propio login pasa; cc/bcc externo 403; mayúsc+espacios normalizados (sin bypass); gerente→externo pasa; comprobante ajeno 404; anon/sin-auth 401; PDF inválido 400; **CRLF en to/cc (staff y cliente) 400**; email malformado 400; **filename malicioso → saneado** (verificado en `sent_emails`: sin CR/LF/comillas, y el email real llegó limpio, sin parte inyectada). Envío real cliente→casilla permitida con PDF válido = 200 + render de marca OK (confirmado por Pablo). QA efímero (admin+cliente+gerente+comprobante) borrado a 0.
- **Prevención:** ninguna fn que envíe email debe confiar en destinatarios/nombre-de-archivo del caller sin validar CR/LF + formato; para superficies compartidas gerente↔cliente, gatear por ROL (no bloquear el flujo del cliente, restringir su alcance).
- **Pendiente (defensa en profundidad, documental):** la inclusión de `caller.email` en el allow-list depende de que Supabase Auth exija confirmación al cambiar de email ("secure email change" ON).
- **Fecha / módulo:** 2026-09-14 · edge functions / facturación / email / seguridad.

## E-GG-205 · MEDIO: doble-click/reintento podía imputar un pago DOS veces (RPC de dinero sin idempotencia) (2026-09-14, auditoría A-INTEG)
- **Síntoma:** hallazgo de la auditoría (A-INTEG). Un doble-click o un reintento de red al registrar una cobranza o un pago de curso podía crear DOS asientos de ingreso por el mismo pago.
- **Causa raíz:** `pago_conciliar` ya era idempotente (máquina de estados). Pero `registrar_cobranza_comprobante` sólo tenía protección parcial (FOR UPDATE + chequeo de saldo → un pago PARCIAL con saldo suficiente se duplicaba) y `curso_registrar_pago` no tenía ninguna guarda.
- **Fix (decisión de Pablo = clave de idempotencia desde el front; único enfoque sin falsos positivos):**
  - **Backend (mig 0479):** columna `movimientos.idempotency_key uuid` + índice ÚNICO PARCIAL (`WHERE idempotency_key IS NOT NULL`). Las 2 RPC (DROP+CREATE, R16) reciben `p_idempotency_key uuid DEFAULT NULL` (último param → no rompe el caller posicional de `pago_conciliar`). Lógica: si el key ya existe → devolver el movimiento existente (no duplica); si no, insertar con el key; `EXCEPTION WHEN unique_violation` → devolver el existente (carrera, misma intención) o RAISE. `key NULL` = comportamiento idéntico al anterior (sin dedup). Grants: authenticated+service_role; PUBLIC+anon revocados (default de Supabase re-agrega anon → revocado explícito, T1).
  - **Front:** hook `useIdempotencyKey` (clave ESTABLE por montaje + `renew()` **sólo tras éxito** → un doble-click/reintento de la misma intención reusa el key (deduplica); dos pagos legítimos distintos usan claves distintas (NUNCA falso positivo)). Cableado en los 3 flujos standalone de cobrar-un-comprobante/pago-de-curso (RegistrarCobranzaDrawer, PanelComprobanteCobranza/ModalRegistrarPago, RegistrarPagoModal) + en el wizard `ProcesadorFinal` (que además ya tenía guarda propia check-then-act). Los flujos "emitir+cobrar" quedan fuera a propósito (su doble-submit crea otro COMPROBANTE, no una cobranza duplicada; guardado por botón deshabilitado).
- **Prueba:** e2e backend con rollback (mismo key → 1 movimiento + 1 imputación; keys distintos → 2; NULL → sin dedup; replay devuelve el original; ambos RPC). Revisión adversarial §6 (3 lentes: backend-race / front-falso-positivo / cobertura-regresión) → CERRADO_SIN_REGRESION en las 3, sin hallazgos crítico/alto/medio. Hallazgos BAJA/INFO atendidos: fallback UUID del hook hecho v4 válido; key agregado a `ProcesadorFinal` para cerrar su carrera check-then-act. Verificado que PostgREST resolvió la firma nueva (schema cache) con el shape viejo (front actual) y el nuevo → sin romper cobranzas en vivo. `tsc` verde.
- **Prevención:** todo RPC que cree dinero y sea alcanzable por doble-click debe aceptar una idempotency-key del front (una por intención). Otros RPC creadores de dinero fuera de scope quedan anotados como deuda (mismo patrón aplicable).
- **Fecha / módulo:** 2026-09-14 · finanzas / RPC / front · A-INTEG.

## E-GG-206 · MEDIO→BAJO: gmail-pubsub-webhook permitía a anon falsear el estado de emails (2026-09-15, auditoría)
- **Síntoma:** hallazgo del barrido de edge functions. La fn `gmail-pubsub-webhook` es un stub (el camino real de Google Pub/Sub es un no-op ACK, nunca cableado).
- **Causa raíz:** un camino de "testing manual" aceptaba, SIN auth (verify_jwt=false, anon-callable), un payload `{provider_msg_id, event}` y actualizaba `sent_emails.webhook_status`/`last_event_at`. Cualquiera podía marcar cualquier email como entregado/rebotado. **Impacto real bajo:** `webhook_status` no se lee en ninguna pantalla ni lógica, y nada del sistema invoca esta fn (verificado por grep).
- **Fix (edge fn v6, decisión de Pablo: gatear por service_role):** todo POST requiere `Authorization: Bearer <service_role>`; anon/anon-key/basura → 401. El GET healthcheck sigue en 200. El ACK de Pub/Sub queda también gateado (inofensivo, era no-op). Cuando se cablee el Pub/Sub real deberá verificar el OIDC del push subscription de Google. `verify_jwt=false` documentado en config.toml.
- **Prueba (v6, live):** POST sin auth/anon-key/basura/envelope → 401 'no autorizado'; GET → 200 alive. Idiom canónico (mismo que db-health-alert-check).
- **Fecha / módulo:** 2026-09-15 · edge functions / email / seguridad.

## E-GG-207 · MEDIO: alta-cliente-portal no escalaba (listUsers cap 200) → el alta idempotente rompería pasando ~200 usuarios (2026-09-15, auditoría)
- **Síntoma:** hallazgo de la revisión adversarial de C2. `alta-cliente-portal` buscaba un usuario existente con `admin.auth.admin.listUsers({page:1, perPage:200})` + `.find()` por email.
- **Causa raíz:** con >200 usuarios (hoy 109), un usuario en página 2+ NO se encontraría → el re-alta de un cliente YA existente iría a `createUser` ("already registered") o al 409 anti-secuestro. Falla CERRADA (sin hueco de seguridad) pero rompe el provisioning legítimo a escala.
- **Fix (mig 0480 + edge fn v10):** lookup EXACTO por email vía RPC `public.gg_auth_user_id_por_email(text)` (SECURITY DEFINER, `lower(email)`, sólo `service_role` — no enumera usuarios; anon/authenticated revocados). La edge fn reemplaza el `listUsers` por `admin.rpc('gg_auth_user_id_por_email', {p_email})` → `existingUserId: string|null`. Escala a cualquier cantidad.
- **Prueba:** RPC verificado (id correcto para email existente, case-insensitive + trim; NULL para inexistente; anon/auth sin EXECUTE). Edge fn v10 e2e live: anon→401; admin(→X)+email de otro user→409 anti-secuestro; admin(→X)+email de X→200 re-link idempotente **sin mail** (el caso que rompía a >200 usuarios); admin(→X)+email nuevo→409. QA efímero borrado (0 residuo). verify_jwt=false preservado.
- **Fecha / módulo:** 2026-09-15 · edge functions / auth / escala.

## E-GG-208 · El recordatorio de comprobantes impagos nunca envió un solo email (cron 401 en silencio)

- **Síntoma:** el cron `notify-vencimientos-diario` (jobid 2) figuraba "succeeded" en `cron.job_run_details` (120 corridas), pero la feature de recordatorios de facturas impagas a las administraciones NUNCA envió nada: `comprobante_avisos_vencimiento` tiene 0 filas en toda la vida de producción.
- **Causa raíz:** el comando del cron mandaba un `Authorization: Bearer myRhvg…` HARDCODEADO y VIEJO (drift R7: el repo 0011 lo definía con `current_setting(app.settings.cron_secret)`, pero el job vivo fue re-agendado a mano con un token que nunca coincidió con `CRON_SECRET`) → la edge `notify-vencimientos` respondía 401 en cada corrida. Como `net.http_post` es fire-and-forget, pg_cron marca 'succeeded' al ENCOLAR, no según el status HTTP → falso-verde total (hallazgo A6 de la auditoría). Nadie lo notó porque la feature nunca había funcionado (no había línea base con la cual comparar).
- **Fix (mig 0496 · Fase C/C2):** se RETIRÓ el cron roto (`cron.unschedule`) para matar el falso-verde, y se des-cegó el monitoreo: `db_health_metrics()` ahora cuenta las respuestas HTTP 4xx/5xx/timeout de 24h y las alerta. **NO es un duplicado** de `dispatch-vencimientos` (ese cubre vencimientos regulatorios sobre la tabla `vencimientos`, no comprobantes). **DECISIÓN DE PRODUCTO ABIERTA:** reactivar los recordatorios de facturas impagas (re-alinear el token a `private.cron_bearer()` + validar el contenido/umbrales) mandaría emails nuevos a ~79 clientes que nunca los recibieron → requiere el OK de Pablo; no se enciende de forma autónoma. Infra conservada por si se reactiva: edge `notify-vencimientos`, vista `vw_comprobantes_para_avisar`, tabla `comprobante_avisos_vencimiento`.
- **Prueba:** cron retirado (0 en cron.job; dispatch-vencimientos real sigue activo); `db_health_metrics()` como gerente devuelve `cron_http_fallas_24h` y la alerta `cron_http`. Falso-verde eliminado.
- **Fecha / módulo:** 2026-09-16 · crons / observabilidad / R7 drift.

## E-GG-209 · El link "Ver comprobante" del detalle de trámite nunca aparecía (columna muerta)

- **Síntoma:** en el detalle de un trámite (gerencia, `TrackingDetailPage`) el link "Ver comprobante" no aparecía aunque el trámite tuviera comprobante emitido; y el atajo "comprobante pendiente" del header se mostraba en trámites que YA tenían comprobante.
- **Causa raíz:** `tramites.comprobante_id` está muerta (0/125 filas): los comprobantes se emiten por el wizard de admisión y quedan en `solicitudes.comprobante_id` (125/125). `getTracking` embebía el comprobante por el FK de `tramites` (`comprobante:comprobantes(...)`), que daba null. El computed field `comprobante_pendiente` (función PostgREST sobre `tramites.comprobante_id`) también daba TRUE por lo mismo. (El modal de emisión desde el trámite sí setea `tramites.comprobante_id`, pero ningún comprobante en prod se emitió por esa vía.)
- **Fix (front-only, Fase D/D2):** en `getTracking`, si el embed no trae comprobante, resolverlo por la solicitud del trámite (`solicitudes.tramite_id → comprobante_id → comprobantes`) y setear `comprobante_pendiente=false`. `getTracking` sólo lo usa la gerencia → RLS OK; para el cliente el fallback da null (sin regresión). No se tocó la BD (se descartó backfill+trigger por blast radius sobre 125 filas vivas para un bug 🟢). El duplicado nunca ocurrió: el modal es idempotente sobre `solicitud.comprobante_id`.
- **Prueba:** el fallback resuelve los 125 trámites en BD (ej. "X 0001-00000125"); prueba en vivo del link en el detalle tras deploy.
- **Fecha / módulo:** 2026-09-16 · trackings / comprobantes / SSOT de dominio.

## E-GG-210 · La cobranza/recupero AUTOMÁTICO nunca corrió (cron 401 diario por falta de bearer)

- **Síntoma:** el métrico C2 (`cron_http_fallas_24h`, banner en *Salud del sistema*) marcó **3 fallas HTTP en 24 h**. Al abrirlas: **1 × 401** `{"ok":false,"error":"unauthorized"}` a las 12:30 UTC (diario) + **2 × timeout 5000 ms** (11:00 y 11:02 UTC).
- **Causa raíz (el 401):** el cron `dispatch-recupero-diario` (jobid 8, `30 12 * * *` = 09:30 AR) hace `net.http_post` a la edge `dispatch-recupero` **SIN header `Authorization`** — es el ÚNICO `http_post` cron que no manda `private.cron_bearer()` (todos los demás dispatchers sí). La edge tiene `verify_jwt=false` pero chequea `Bearer CRON_SECRET` internamente (CRON_SECRET está seteado) → devuelve 401 **antes** de correr. `dispatch_recupero_log` = **0 filas en toda la historia de prod** (el 401 corta antes del insert al log) → el recupero automático **nunca encoló un solo email de dunning**. Lección §6 (revisar-sin-ejercitar-el-camino-real): E-GG-129 (mig 0350) arregló una capa INTERNA (el assert de tenencia para `service_role`) y lo verificó e2e vía RPC-con-JWT del gerente, **pero nunca ejercitó el camino HTTP real del cron** → quedó un 2º breakage EXTERNO (el bearer) sin detectar. El circuito MANUAL sí anda: gerencia dispara recupero a mano vía `disparar_recupero_manual` (DispararRecuperoDrawer); el subsistema `src/modules/recupero/` es real y completo.
- **Causa raíz (los 2 timeouts):** dispatchers por-minuto con el timeout default de pg_net (5000 ms); uno es un timeout puro de DNS (5001 ms de resolución). Blips transitorios de red/infra, benignos (los dispatchers son idempotentes + la cola persiste → la corrida del minuto siguiente reintenta). No requieren acción.
- **DECISIÓN DE PRODUCTO ABIERTA (no se enciende autónomamente):** arreglar el cron (agregar `private.cron_bearer()` al jobid 8, como todos los demás) activaría, **por primera vez**, dunning automático a los ~17 morosos reales en vivo (algunos 20-34 días vencidos). No es un cambio quirúrgico/aditivo — dispara emails a usuarios reales → requiere el OK de Pablo (revisar config de niveles R1/R2/R3, plantillas, timing). Gemelo de E-GG-208 (notify-vencimientos) y [[reference_arca_dormido_tipo_x]]. Infra conservada. Lo cazó el métrico de C2 → validación de que la observabilidad agregada sirve.
- **Prueba:** read-only. `dispatch_recupero_log` 0 filas; `net._http_response` 24 h muestra el 401 de las 12:30 + 2 timeouts; `cron.job` confirma que jobid 8 es el único `http_post` sin `Authorization`; `get_edge_function('dispatch-recupero')` confirma el chequeo `Bearer CRON_SECRET` interno. Sin cambios en prod.
- **Fecha / módulo:** 2026-09-17 · crons / cobranza / observabilidad · lección §6 (ejercitar el camino real).

## E-GG-211 · saldo_pendiente quedaba stale al editar ítems de un comprobante ya cobrado (mora subvaluada)

- **Síntoma:** hallazgo de la auditoría de mora (DGG-186). `recalcular_totales_comprobante()` (trigger AFTER I/U/D en `items_comprobantes`) recalculaba `saldo_pendiente` SOLO cuando `estado_cobranza='pendiente'` (`CASE WHEN 'pendiente' THEN sub.total ELSE saldo_pendiente END`). Si se editaban los ítems (cambia `total`) de un comprobante ya `parcial`/`pagado`/`vencido`, el saldo quedaba VIEJO → mora mal informada al gerente hasta el próximo evento de imputación (que sí lo auto-cura vía `recalcular_saldo_comprobante_imputado`).
- **Causa raíz:** dos triggers mantienen el saldo con distinta fórmula: el de imputaciones (`recalcular_saldo_comprobante_imputado`) ya usaba la canónica `GREATEST(0, total − imputado)`, pero el de ítems tenía un short-circuit que solo lo tocaba en estado 'pendiente'. Latente: hoy 0 comprobantes en drift (la reconciliación libro↔saldo dio 0 desviaciones en 127), pero un edit de ítems sobre un cobrado parcial lo dispararía.
- **Fix (mig 0498):** `recalcular_totales_comprobante` recalcula `saldo_pendiente = GREATEST(0, sub.total − SUM(monto_imputado))` SIEMPRE (misma fórmula/SSOT que el trigger de imputaciones). NO toca `estado_cobranza` (igual que antes; las RPC de mora derivan 'vencido' de la fecha, no de la etiqueta — E-GG-136).
- **Prueba (EJERCITADO e2e con rollback):** insertar un ítem sintético en un comprobante 'parcial' (total 360.000→481.000, imputado 180.000) → saldo 180.000 → **301.000** = GREATEST(0, 481.000−180.000), MATCH. Antes habría quedado stale en 180.000 (mora subvaluada en $121.000). Rollback forzado (RAISE) → sin rastro. Revisión adversarial §6 (agente dedicado) confirmó fórmula idéntica a la canónica, sin regresión.
- **Fecha / módulo:** 2026-09-17 · facturación / mora / SSOT del saldo.

## E-GG-212 · @zoom/meetingsdk (embedded) toma el React del HOST → incompatible con React 19 (bloquea el upgrade)

- **Síntoma:** hallazgo del §6 de compat de librerías durante el intento de subir React 18→19 (DGG-189, PR #5). El upgrade
  compila y renderiza perfecto, pero `@zoom/meetingsdk` (Component View / embedded, el que montan las clases en vivo del
  campus) **no soporta React 19** y correría bajo el React 19 del host → rompería `client.init()`/`client.join()` cuando un
  alumno entra a una clase Zoom en vivo (error típico `Cannot read properties of undefined (reading 'ReactCurrentOwner')`).
- **Causa raíz (corrige una premisa falsa):** se creía que "Zoom bundlea su propia React 18 aislada del host". FALSO para el
  build embedded: su UMD **externaliza** React → `module.exports=t(require("react"),require("react-dom/client"),require("react-dom"))`.
  Como `@zoom/meetingsdk` tiene `dependencies:{}` (React sólo como peer exacto 18.2.0) y **no hay react anidada**, `require("react")`
  resuelve al **host React 19.3.0**. El `dist/lib/vendor/react.min.js` (18.2.0) del paquete es para el **Client View / build
  global** (`window.React`), NO para el embedded. El bundle usa `findDOMNode` (14×) + `childContextTypes` (1×), **ambos removidos
  en React 19**. Zoom lo documenta como incompatible **sin versión con fix** (a mar-2026). Mismo mecanismo (riesgo secundario):
  `@webex/widgets` 1.28.2 (peer 18.3.1 exacto, `findDOMNode` 15× + `defaultProps` 116×, proveedor secundario).
- **Por qué NO se detecta con build/smoke (lección R18/E-GG-42):** el fallo sólo dispara **dentro de una reunión Zoom/Webex
  real** (`join()`), no en boot ni en build ni en un smoke de BD. Build verde + preview limpio + tsc OK **no** lo cazan. Es
  exactamente el patrón "revisar/compilar sin ejercitar el camino real". Lo cazó la lectura estática del bundle + la doc del
  proveedor, no una prueba en vivo (que aquí es imposible desatendido).
- **Fix / decisión:** **NINGÚN cambio a prod. HOLD del upgrade** (DGG-189). React 18 queda en `main` (`f7330cd`); React 19
  listo y aislado en `fix/react-19` (`bcc4f12`). Para retomar hay que **desacoplar los widgets de video del React del host**
  (esperar soporte oficial 19 de Zoom/Webex, o aislar cada widget en su propio React 18 vía CDN Client View con `window.React`
  propio) y **validar entrando a una clase real**. Reporte: [[REACT_19_HOLD_2026-09-17]].
- **Prevención:** antes de un major de React (o de cualquier lib de UI), auditar los peers EXACTOS y **cómo resuelve React**
  cada widget de terceros embebido (¿externaliza al host o trae copia propia?) — un `dependencies:{}` + peer exacto = toma el
  host. Y recordar que `.npmrc legacy-peer-deps=true` **enmascara** el conflicto de peers en `npm install` (no falla, no avisa).
- **Fecha / módulo:** 2026-09-17 · campus / dependencias / React 19 · §6 compat de librerías.

## E-GG-213 · El pago de curso en CUOTAS nunca completaba → certificado retenido (M-CAMPUS, mig 0499)

- **Síntoma (latente, 0 víctimas hoy):** hallazgo de la auditoría (M-CAMPUS) confirmado por §6-revisar. `curso_registrar_pago` marcaba la matrícula 'pago_completo' (y cumplía la condición 'pago' → habilita certificado) sólo si el monto de UN pago alcanzaba el precio. Un curso con precio real pagado en cuotas (p.ej. 4000+6000 de 10000) quedaba en 'pago_parcial' PARA SIEMPRE → certificado retenido injustamente.
- **Causa raíz:** `v_completo := p_monto >= v_curso.precio_lista` usaba el monto del pago individual, no el ACUMULADO de la matrícula. Además `movimientos` no tenía vínculo a la matrícula (SSOT del pago desacoplado del dinero). No mordía hoy porque el único curso con matrículas parciales tiene `precio_lista` NULL (auto-completa) y los cursos con precio ($80.000) ya estaban todos 'pago_completo'.
- **Fix (mig 0499, aditivo, sin backfill riesgoso):** (1) `movimientos.matricula_id uuid REFERENCES curso_matriculas ON DELETE SET NULL` (SSOT; el `SET NULL` preserva el dinero si se borra la matrícula) + índice parcial R11. (2) `curso_registrar_pago` (CREATE OR REPLACE, misma firma → R16 OK) setea `matricula_id` y deriva `v_completo` del `SUM(monto) de movimientos de la matrícula (tipo='ingreso', estado NOT IN anulado/revertido) >= precio - 0.009`. (3) `FOR UPDATE` sobre la matrícula → serializa pagos concurrentes (SUM siempre exacto). (4) branch parcial con guard `NOT IN ('pago_parcial','pago_completo')` → NUNCA degrada una completa.
- **Prueba (EJERCITADO e2e con ROLLBACK forzado, 2×):** con precio temporal 10.000 sobre una matrícula real: adeudado → pago 4000 = 'pago_parcial' (NO completa) → pago +6000 = 'pago_completo' (acumulado 10.000), 2 movimientos linkeados, sum 10.000. Rollback verificado sin rastro (matrícula sigue parcial, precio sigue NULL, 0 linkeados). **§6: 3 agentes adversariales (lógica / SSOT-downstream / integridad-financiera-seguridad) → 0 hallazgos crítico/alto**; certificado se habilita bien y no de más (gatea por `matricula_condiciones.cumplida`, no por estado_pago); idempotencia E-GG-205 intacta; RLS/grants sin exposición nueva; audit trigger SECURITY DEFINER (R17) captura la columna nueva.
- **GAPs pre-existentes documentados (NO introducidos por 0499; diferidos, requieren decisión de diseño/negocio):**
  1. **Doble-SSOT de `estado_pago`:** además de este path (movimientos), `private.matricula_estado_pago_desde_comprobante` (trigger `trg_comprobante_sync_matricula_pago`) escribe estado_pago derivándolo de `comprobantes.saldo_pendiente`. Para una matrícula con comprobante+trámite Y pagos de campus pueden discrepar (el path de comprobante no tiene guard anti-degradación). Unificar el SSOT de pago de campus es una decisión de diseño (fuera de scope de 0499).
  2. **Sin backfill de `matricula_id` histórico** (107 movimientos de campus quedaron NULL): una matrícula "a caballo" (pago viejo sin linkear + pago nuevo) sub-contaría. 0 instancias hoy (los priced ya completos). Un re-link/import histórico debe re-vincular movimientos o setear estado a mano.
  3. **Anular/revertir un pago completo NO recomputa estado_pago hacia abajo** (el guard nunca degrada + la reversa no pasa por esta RPC) → matrícula queda completa con plata revertida. Pre-existente. Cerrarlo = trigger en movimientos (anulado/revertido) que recalcule el acumulado.
- **RESUELTO (investigación §6 + confirmación de Pablo):** el "Curso Integral de formación..." NO es gratis y NO le falta precio: se cobra **100% por COMPROBANTE** (no por `curso_registrar_pago`), con precio **por-alumno que varía 300k–360k** → por eso `cursos.precio_lista` es NULL y es correcto (el precio vive en cada comprobante, no en una lista fija). Las 15 matrículas `pago_parcial` son **cuotas legítimas** (el alumno abona en 2 veces) manejadas correctamente por el path comprobante (saldo>0 → parcial; completan al saldar la 2ª cuota). **0 impacto en certificado:** las 26 matrículas del curso NO tienen condición 'pago' (el cert no se gatea por pago acá). Barrido global: 74 matrículas con condición 'pago' (3 cursos, modo campus-movimiento) → **todas cumplida, 0 certificados trabados, 0 víctimas**. Mi fix 0499 aplica al modo campus-movimiento (donde el bug mordía a futuro); este curso no lo usa → no se ve afectado. **NO requería acción; no se tocó ningún dato.**
- **GAP simétrico registrado (latente, decisión de diseño, NO tocado):** el path comprobante (`matricula_estado_pago_desde_comprobante`) setea `estado_pago` pero NO marca la condición 'pago' de `matricula_condiciones`. Si algún día un curso cert-gated (con condición 'pago') se cobrara por comprobante, el cert quedaría trabado. Hoy 0 instancias (los 3 cert-gated se cobran por campus-movimiento; el comprobante-based no tiene condición 'pago'). Cerrarlo = que el path comprobante marque la condición al saldar (agrega emisión de cert al flujo de comprobante) → decisión de Pablo.
- **Fecha / módulo:** 2026-09-17 · campus / pagos / SSOT del dinero · M-CAMPUS.

## E-GG-214 · La capa "confirmado por trámite" leía `estado='cerrado'`+`fecha_fin` cuando el terminal real es `resuelto`+`resuelto_at` (Agenda Fase 1)

- **Síntoma (latente, corregido antes de exponer al cliente):** la RPC `perfil_regulatorio_get` (mig 0500/0501) derivaba la certeza "confirmado" de cada hecho (última renovación/curso/DDJJ/certificado/consultoría + matriculado) filtrando trámites por `t.estado='cerrado'` y datando con `max(t.fecha_fin)`. Pero el estado TERMINAL operativo del sistema es **`resuelto`** (108 filas en prod, `fecha_fin` SIEMPRE NULL; `resuelto_at` poblado 108/108); sólo `tracking_cerrar` produce `cerrado`+`fecha_fin` (2 filas en toda la BD). ⇒ la capa "confirmado por trámite" estaba **prácticamente muerta**: el perfil caía a `inferido`/`desconocido` justo cuando el hecho estaba confirmado por la plataforma — exactamente lo contrario del propósito de la feature ("nunca afirmar una presunción / la plataforma es la fuente CONFIRMADA").
- **Causa raíz:** al escribir la RPC asumí `cerrado` como estado terminal (el intuitivo), sin verificar el ciclo de vida real de `tramites`. El estado terminal es `resuelto` (lo estampa el trigger vivo `tramite_on_update`, que trata `estado IN ('resuelto','cerrado')` como resuelto y setea `resuelto_at`, no `fecha_fin`). Es un dato que YA conocía de un chunk anterior (M-MODERA: "0 trámites cerrados, terminal es resuelto") y aun así lo repetí — el sesgo "revisar lo que escribí" no lo ve; lo cazó el EJERCITAR e2e del §6.
- **Detección:** doble auditoría §6 obligatoria de cierre — **DOS agentes independientes** (persistencia + integración) lo encontraron y lo verificaron e2e (un admin con renovación resuelta el 2026-08-12 → la query devolvía NULL).
- **Fix (mig 0502, `CREATE OR REPLACE` misma firma → R16 OK):** las 6 subqueries usan `t.estado IN ('resuelto','cerrado')` + `max(COALESCE(t.fecha_fin, t.resuelto_at::date))` + gate `t.cierre_satisfactorio IS NOT FALSE` (no contar un trámite frustrado como logro). En el mismo pase se corrigieron los otros hallazgos del §6: DDJJ derivada del 31/03 etiquetada `inferido` (no `confirmado`) y gateada a jurisdicción RPAC; `completitud_pct` cuenta sólo confirmado+declarado (no infla con inferidos); se agregó `proximo_certificado` (+3m); `curso_rpa_caba` incluido en la búsqueda de vencimientos sembrados; grant de tabla bajado a SELECT (write sólo por RPC definer, least-privilege).
- **Prueba (EJERCITADO e2e):** admin `b85a2237` (renovación resuelta 2026-09-17) → `ultima_renovacion` ahora `confirmado` (antes `desconocido`), `ultimo_curso` `confirmado` 2026-08-13, `proxima_ddjj` `inferido` 2027-03-31, `completitud` 50% honesto (4/8). Precedencia confirmado>declarado verificada en admin con matrícula (el nº confirmado no se pisa por el declarado; la fecha declarada llena el hueco). Rollback forzado en todos los tests, 0 datos residuales.
- **Lección / regla:** al leer "hechos completados" de `tramites`, el estado terminal es **`resuelto`** (fecha en `resuelto_at`), NO `cerrado`. `cerrado`+`fecha_fin` es un sub-caso raro. Toda RPC/vista que agregue "último X hecho" debe filtrar `estado IN ('resuelto','cerrado')` y datar con `COALESCE(fecha_fin, resuelto_at::date)`. Es también otra instancia de R18 (plpgsql compila lazy: el apply no falla; el bug se ve con datos reales) → EJERCITAR e2e obligatorio.
- **Fecha / módulo:** 2026-09-22 · trámites / perfil regulatorio · Agenda Fase 1.

## GAP-R14-01 · `no_requiere` de `perfil_regulatorio` visible sin editor (deuda documentada, no bug)

- **Regla 14:** toda columna persistida visible en un panel de gerencia debe tener control para setearla, o documentarse como GAP en ERRORES.md. `PerfilRegulatorioPanel` renderiza la sección "No requiere / no desea" (deriva de `perfil_regulatorio.no_requiere` jsonb), pero el writer de gerencia (DGG-196) NO edita `no_requiere` todavía.
- **Por qué no muerde hoy:** ningún writer escribe `no_requiere` aún → siempre es `{}` → la sección nunca se muestra (render condicional `noRequiereEntries.length > 0`). No hay dato huérfano visible.
- **Cierre planificado:** el form del cliente en el portal (próximo incremento) agrega los toggles "no requiero X" + una RPC de REEMPLAZO de `no_requiere` (el merge shallow `||` actual no permite QUITAR una clave, sólo agregar/pisar). Ahí se cierra R14 para esa columna en ambas superficies.
- **CERRADO (DGG-197, mig 0504):** el form del cliente (`/portal/mi-ficha`) tiene switches de opt-out que llaman `perfil_regulatorio_set_no_requiere` (RPC de REEMPLAZO wholesale → permite quitar claves). `no_requiere` ahora tiene writer; R14 cubierto en la superficie del cliente. (El editor de gerencia sigue sin tocar `no_requiere` a propósito: el opt-out lo decide el cliente, no gerencia.)
- **Fecha / módulo:** 2026-09-22 · perfil regulatorio · Agenda progressive profiling (DGG-196 → cerrado DGG-197).

## E-GG-215 · Modo sombra: el seed CABA contaminaba el espacio de gracia/dedup (sub-proyectaba ofertas)

- **Síntoma (fidelidad de la simulación, no envío real):** el motor **sombra** (`gg_ofrecimientos_diario_sombra`, DGG-199) escribía la intención `caba_venc` de §0 en `ofrecimientos_sombra` — la MISMA tabla que gobierna la supresión de ofertas (la gracia 7d de §2: `CONTINUE WHEN EXISTS ... ciclo_ancla >= hoy-7`, sin filtrar `codigo`; y el dedup diario de §1). En el motor REAL, §0 escribe en `vencimientos` (tabla APARTE de `ofrecimientos_log`), así que esos admins NO se suprimen. En la sombra sí → los 2 admins de la cohorte CABA (Sanclaudio, Baldonccini) quedaban **suprimidos permanentemente** de las cadencias en la simulación. Además, como la sombra nunca crea el `vencimiento` real, el guard `NOT EXISTS (... FROM vencimientos)` de §0 quedaba siempre-true → se re-insertaba un `caba_venc` cada día (gracia eterna + `caba_seed_intencion` del reporte sobrecontado: 2 aniversarios se veían como ~28 en 14 días).
- **Causa raíz:** mezclar el seed de datos (CABA) con las señales de supresión de comms en la misma tabla, cuando en el motor real viven en tablas distintas. El día-1 no cambiaba (igual se llega al cap 40) pero la CURVA multi-día que Pablo iba a leer para decidir el encendido quedaba sesgada, y justo en la cohorte CABA.
- **Detección:** doble auditoría §6 del modo sombra (agente de aislamiento) — el aislamiento crítico (NO envía nada real) dio limpio; esto es un bug de fidelidad de la simulación.
- **Fix (mig 0509):** (a) excluir `AND s.codigo <> 'caba_venc'` de la gracia §2 y el dedup diario §1 → el seed CABA nunca suprime cadencias; (b) sembrar `caba_venc` con `ciclo_ancla=aniversario` (estable) + dedup del §0 contra la propia sombra → se registra una sola vez por aniversario; (c) portar el filtro `webinar_inscriptos` a §1 (paridad). Verificado: los 2 admins CABA ahora quedan elegibles a cadencia (elig_cert=true) y no se re-insertan. Se borró el día-1 buggy y se re-corrió limpio.
- **Fecha / módulo:** 2026-09-23 · motor de ofrecimientos / modo sombra · Agenda (DGG-199).

## E-GG-216 · Alineación del motor a las 6 consignas: contrato-vs-código en C2 + GAP R14 matriculación (caza §6)

Todos LATENTES (0 admins afectados hoy, motor real DORMIDO) — cazados por la doble auditoría §6 (3 agentes) de las migs 0510/0511 ANTES de cualquier envío, y corregidos en 0512.

- **C2 gateado por número en vez de por vencimiento (A#1/A#2):** las reglas `curso_venc`/`renovacion_venc` exigían `matricula_conocida` (número), pero la consigna C2 dice "ofrecer cuando se conoce el VENCIMIENTO". Un admin con vencimiento/emisión conocida pero sin número quedaba excluido de curso Y renovación (y como `es_rpac` sin número también bloquea cert/ddjj, caía sólo a consultoría). **Fix:** curso/renov gatean por `prox_venc IS NOT NULL` (vencimiento conocido); cert/ddjj SIGUEN por número (eso es C1); `matriculacion` suma `prox_venc IS NULL` para no ofrecerse a quien declaró una fecha.
- **Renovación urgente saltada (A#4):** con precedencia curso-primero + gracia 7d, un venc ≤7d podía pasar antes de que la renovación saliera (el aniversario rodaba a +12m y salía de ventana). **Fix:** curso sólo dispara con venc >15d; el inminente va directo a renovación.
- **prox_venc ocultaba matrículas VENCIDAS (C-H1):** el helper rodaba un vencimiento ya pasado al año siguiente → un matriculado lapsado (ej. Padrón César, vencido hace 23d) se veía como "renueva el año que viene" y NO recibía renovación (¡el caso más urgente!). **Fix:** ventana overdue 60d en el helper + `renovacion_venc` cubre `[hoy-60, hoy+45]`. Padrón ahora entra a renovación.
- **prox_venc en UTC (C-H2):** usaba `CURRENT_DATE` (=UTC) mientras el motor usa fecha AR → off-by-one en ventana nocturna. **Fix:** el helper usa `now() AT TIME ZONE 'America/Argentina/Buenos_Aires'`.
- **Aniversario fin-de-mes (C-H5):** `LEAST(dia,28)` adelantaba todo fin de mes. **Fix:** usa el último día real del mes.
- **R6 least-privilege (B#1):** los helpers `private.gg_admin_matricula_conocida` / `gg_admin_prox_venc_matricula` (y los pre-existentes `gg_admin_es_*`) tenían PUBLIC EXECUTE. **Fix:** `REVOKE EXECUTE ... FROM PUBLIC` (igualados a `gg_ofrecimiento_elegible`).
- **GAP R14 · `no_requiere.matriculacion` sin writer:** `elegible`/`preview`/`ClientePanoramaCard` leen la clave `no_requiere.matriculacion` (tile "No lo requiere"), pero NINGÚN control del form del cliente la escribe. **Decisión (no se cierra ahora):** el escape "ya estoy matriculado" es cargar el número (flipea `matricula_conocida` → sale de matriculación). El guard backend queda como future-proof. Si aparece el caso "no ejerzo / nunca me voy a matricular", agregar un opt-out `matriculacion` en `fichaModel.ts` (OBLIGACIONES) + el form. Motor dormido → baja prioridad.
- **CAZADO EN VIVO (mig 0513) · E-GG-214 recurrente en `gg_admin_es_rpac`:** durante el live-test del panorama (gerente QA efímero), Catelli Federico (inscripción RPAC RESUELTA, matrícula otorgada) mostraba "Matriculación · Le corresponde" — se le ofrecía matricularse pese a estar matriculado (viola C3). Causa: `gg_admin_es_rpac` contaba trámites sólo con `estado='cerrado'`, pero el terminal es `resuelto` (E-GG-214) → la rama de trámites estaba muerta (0 filas 'cerrado'), es_rpac dependía sólo del número en ficha. 4 admins con inscripción resuelta sin número quedaban mal targeteados. **Fix (0513):** contar trámites RPAC `<> 'cancelado' AND cierre_satisfactorio IS NOT FALSE` (mismo criterio robusto que el hermano `gg_admin_es_solo_caba`, inmune a resuelto/cerrado). Único caller: el motor (real dormido + sombra). Post-fix: matriculación 33→26 (los matriculados-sin-número salen a consultoría); Catelli deja de recibir matriculación. Esto es EXACTAMENTE por qué el live-test es ineludible: la doble auditoría §6 estática no lo vio (todos los agentes trataron `gg_admin_es_rpac` como caja negra correcta); lo cazó ver el panorama real de un cliente real.
- **Lección / regla:** cuando una consigna define el disparador ("cuando se conoce el vencimiento"), la elegibilidad debe gatear por ESE dato (prox_venc), no por un proxy más estricto (número). Y toda función de fecha derivada debe (a) fijar timezone AR explícito, (b) contemplar el caso "vencido/pasado", (c) usar el último día real del mes. La doble auditoría §6 (revisar + EJERCITAR) cazó 6 hallazgos antes de prod; el 7º (es_rpac) lo cazó el live-test. Los helpers pre-existentes reusados también deben auditarse contra E-GG-214 (¿usan 'cerrado' donde el terminal es 'resuelto'?).
- **Fecha / módulo:** 2026-09-24 · motor de ofrecimientos · Agenda (DGG-200, migs 0510-0513).

## E-GG-217 · "Alarmas de hoy" no notificaban (ni campanita ni email): desfase de timezone widget↔cron

- **Reporte:** JL (doc "Sistema Gestion Global", tab PARA VER:, 23/9/2026): el widget "Alarmas de hoy · 2 para hoy" (Inscripción RPAC · Rosa Matías Hernán TRM-2026-00165 + Consulta jurídica · Duro Camila TRM-2026-00166) no disparó email ni campanita.
- **Causa raíz:** el widget `public.gerencia_alarmas_hoy()` corre con `SET "TimeZone"='America/Argentina/Buenos_Aires'`, pero el cron que NOTIFICA (`private.dispatch_alarmas_tracking_hoy()`, pg_cron jobid 14, 09:00 BA) NO fijaba timezone → corría en UTC. Una alarma con `alerta_en` en horario nocturno BA (≈00:xx UTC) se ve en el widget el día X (BA) pero el cron la considera del día X+1 (UTC) y no la despacha. En ese hueco JL resolvió una y postergó la otra → `alarma_dispatched_at` quedó NULL y nunca se emitió `tracking_alarma`. Bug intermitente desde el día 1 (dependía de la hora del `alerta_en`); las alarmas con `alerta_en` diurno BA sí notificaban (17 líneas despachadas OK en la historia).
- **Fix (mig 0514):** agregar `SET "TimeZone"='America/Argentina/Buenos_Aires'` al dispatcher (cuerpo idéntico) → `CURRENT_DATE`, `alerta_en::date`, el guard `alarma_dispatched_at::date` y el flag `vencida` se evalúan en BA, byte-idénticos al widget. Sin cambio de firma (R16 OK). Backlog al aplicar = 0 (verificado, sin lote atrasado).
- **Verificación:** EJERCITAR e2e (rollback): con una alarma "hoy en BA / mañana en UTC" el dispatcher fixeado la toma (dispatched_count=1, notif_delta=2 a los 2 gerentes, línea marcada). §6 (3 agentes): paridad byte-idéntica con el widget, no toca al cliente, sin regresión. Hallazgos pre-existentes NO tocados: re-nag diario de vencidas (intencional) y falta de FOR UPDATE (cron único diario).
- **Lección:** toda función de fecha que deba coincidir con otra superficie debe fijar el MISMO timezone explícito. Un widget con tz y su cron sin tz divergen 1 día calendario en la ventana nocturna. Ver también E-GG-216 (prox_venc UTC vs AR).
- **Fecha / módulo:** 2026-09-25 · alarmas de tracking · reporte JL A1.

## E-GG-218 · Cartel "Avisá a la gestoría" colgado permanente en la ficha del trámite

- **Reporte:** JL (doc, tab PARA VER:): "pone ese cartel como si hubiese algo para avisar A La Gestoría pero no hay nada, queda colgado con la última interacción con Gestoría".
- **Causa raíz:** en `TrackingDetailPage.tsx` la condición del cartel usaba `adjuntosPedidoDoc.length > 0` — verdadero PARA SIEMPRE apenas el cliente subió UN archivo en la historia del trámite (el array trae todo ítem con archivo, sin filtrar estado) — y sólo excluía `cerrado`/`cancelado`, NO el estado terminal real `resuelto` (E-GG-214). Datos: 12 trámites abiertos/derivados mostraban el cartel con ítems 100% 'aprobado' (0 'subido'); 9 de ellos ya 'resuelto'.
- **Fix (frontend):** condición → `isStaff && derivacion && !['cerrado','cancelado','resuelto'].includes(estado) && adjuntosPedidoDoc.some(a => a.estado === 'subido')`. El cartel aparece sólo cuando hay al menos un ítem recién subido por el cliente y sin procesar; al aprobar/rechazar se limpia. **§6 (media, corregido en el mismo chunk):** `adjuntosPedidoDoc` se cargaba una sola vez por `data.id` y no se refrescaba in-session → el cartel quedaba stale tras aprobar/rechazar. Se sumó `tramite_pedidos_doc_items` al `useRealtimeRefresh` + un `adjuntosNonce` que re-fetchea los adjuntos → el cartel aparece/limpia en la misma sesión.
- **Verificación:** e2e (rollback) del predicado (fires_before_flip=f, fires_after_flip=t) + §6 (predicado nuevo = endurecimiento estricto, 12→0 falsos positivos; el botón manual de la toolbar queda como fallback). tsc verde. Hallazgos menores pre-existentes no tocados: nudge en el 1er upload (discoverability), respuestas sólo-texto fuera del array.
- **Fecha / módulo:** 2026-09-25 · trackings / pedidos de doc · reporte JL A2.

## E-GG-219 · Los adjuntos de gestoría no llegaban al cliente en pedidos de documentación

- **Reporte:** JL (doc, tab PARA VER:): en el portal del cliente, un aporte "Documentación solicitada" (pedido de docu / huellas) llegaba SIN los archivos adjuntos descargables, a varios clientes; los adjuntos "informativos" (ej. constancia de presentación) sí llegan.
- **Causa raíz (confirmada con datos: 35 líneas 'documentacion_incompleta' visibles, 0 con adjuntos; 35 'gestor_avance' visibles, 32 con adjuntos):** cuando gerencia convierte un aporte de gestoría en Pedido de documentación (Moderación → onConvertirEnPedido), la RPC `tramite_pedido_doc_crear` insertaba la línea visible al cliente con `archivos_urls='{}'` HARDCODEADO y su firma ni aceptaba adjuntos; además Moderación marca la línea original del gestor (la que tiene los adjuntos) como 'interno' (visible_cliente=false) → los archivos quedan huérfanos. El camino informativo (`tracking_moderar_gestor_avance('publicar')`) conserva `archivos_urls` en la línea visible y por eso ahí sí bajan.
- **Fix aditivo (mig 0515 + servicio + Moderación):** (A) RPC acepta `p_archivos_urls text[] DEFAULT '{}'` y lo usa en la línea visible (DROP+CREATE por R16; REVOKE PUBLIC+anon, GRANT authenticated+service_role — los DEFAULT PRIVILEGES de Supabase re-otorgan anon en toda fn nueva, hay que revocarlo explícito); (B) `crearPedidoDoc` pasa `archivosUrls`; (C) `onConvertirEnPedido` reenvía `archivos` (los adjuntos del gestor). El cliente los baja con el mismo mecanismo que los informativos (bucket privado `gestor-uploads`, firmado on-click; RLS `cliente_puede_ver_adjunto_gestor` es category-agnóstica: gatea por línea `visible_cliente` de su administración + path presente).
- **Verificación:** EJERCITAR e2e (rollback): la RPC deja los adjuntos en la línea visible (match=t). §6 (3 agentes) hizo el e2e COMPLETO: `rpc_ran_ok=true, visible_line_ok=true`, y **impersonando al cliente `client_can_download=true`** (rollback); sin overload (R16, 1 firma), grants sin anon, sin fuga cross-tenant, otros 3 callers de `crearPedidoDoc` sin regresión (default '{}'). tsc verde. **Deuda documentada (decisión de Pablo):** ~35 pedidos históricos ya enviados sin adjuntos — backfill (repoblar la línea visible desde la interna) NO aplicado (cambia historial visto por clientes); el fix es hacia-adelante.
- **Lección:** al agregar un parámetro a una RPC pública, DROP+CREATE (no CREATE OR REPLACE) + revocar anon explícito (default privileges de Supabase). Un canal de "una sola vía" (cliente sube) puede necesitar también la vía inversa (gerencia/gestoría adjunta) — mirar ambas direcciones del dato.
- **Fecha / módulo:** 2026-09-25 · moderación / pedidos de doc / portal cliente · reporte JL A3.

## E-GG-220 · "Cambiar estado del tracking" al agregar un avance no impactaba (taxonomías cruzadas)

- **Reporte (JL, 2026-09-25):** al agregar un avance al tracking (drawer "Agregar línea"), el menú "Cambiar estado del tracking" ofrecía cambiar el estado del trámite, pero no impactaba — pasó trámites a "resuelto"/"finalizado" desde ahí y el estado no cambiaba.
- **Causa raíz:** el dropdown de `AgregarLineaDrawer` se poblaba desde `tracking_estados_config` (taxonomía de estados de LÍNEA: recibido/pendiente_revision/documentacion_incompleta/enviado_gestoria/en_proceso/observado/pendiente_cliente/aprobado/finalizado/cancelado) y mandaba ese slug como `p_estado_asociado`. Pero la RPC `public.tracking_agregar_linea` sólo mapea el enum canónico de `tramites.estado` (`abierto/en_progreso/esperando_cliente/resuelto/cerrado`) en un `CASE ... ELSE estado`. De los 10 slugs del config, SÓLO `cancelado` intersecta el enum → los otros 9 caían en el `ELSE estado` (sin cambio, silencioso). Es decir: TODO cambio de estado desde ese menú era un no-op. La moderación (`ModeracionPage`) no tenía el bug porque usa la constante `TRAMITE_ESTADOS`.
- **Fix (frontend, capa de presentación):** `AgregarLineaDrawer` ahora puebla el dropdown con `TRAMITE_ESTADOS`/`TRAMITE_ESTADO_LABEL` (mismo que Moderación), filtrando `cancelado` (DGG-95) y `cerrado` (§6): ambos son cierres terminales que deben pasar por sus botones dedicados (motivo + `cierre_satisfactorio` + programación de vencimiento). El drawer ofrece sólo estados de avance (incl. `resuelto`, el caso de JL). Se quitó el prop `estados` (tracking_estados_config) del drawer + su call en `TrackingDetailPage`. La RPC NO se tocó: el flujo de cierre (`CerrarTramiteDialog`) usa `estado_asociado='finalizado'/'frustrado'` como ETIQUETA de línea y depende del `ELSE estado` (hardenear la RPC lo rompería; `frustrado` ni existe en el config).
- **Verificación:** EJERCITAR (rollback) — desde `abierto`: `p_estado_asociado='finalizado'` (config) → sigue `abierto` (reproduce el bug); `'resuelto'` (enum) → pasa a `resuelto` + trigger setea `resuelto_at`. §6 adversarial (1 agente + e2e): resuelve el reporte, sin regresiones (único caller del drawer), sin otra superficie con la taxonomía equivocada; hallazgo MEDIA (dropdown ofrecía `cerrado` salteando el diálogo de cierre) corregido en el mismo chunk. tsc verde.
- **Lección:** un mismo campo (`estado_asociado`) sirve doble propósito — etiqueta de línea Y disparador de cambio de estado del trámite — y hay DOS vocabularios (taxonomía de línea `tracking_estados_config` vs enum `tramites.estado`). Un selector de "estado del trámite" DEBE poblarse del enum, nunca del config. Deuda cosmética anotada (misma confusión): el badge de estado del trámite y `estado_asociado` en el timeline se muestran como slug crudo en algunos lugares (TrackingDetailPage:386/548/982/1317, LineaTrackingCard, LineasTimeline) — usar `TRAMITE_ESTADO_LABEL`; no es el bug reportado.
- **Fecha / módulo:** 2026-09-25 · trackings / agregar línea · reporte JL.

## E-GG-221 · El switch de orden de la columna "SLA" no ordenaba (accessor null-sink)

- **Reporte (Pablo, 2026-09-28):** la columna SLA de la grilla de trámites de gerencia tiene switch de orden, pero "no ordena bien" — quería ver los trámites más antiguos primero para evaluar su cierre, y el switch no hacía nada visible.
- **Causa raíz:** la celda SLA MUESTRA `computeSla(t).diasAbierto` ("Xd abierto") en las filas sin `vence_at`, pero el accessor de orden (`SORT_ACCESSORS.sla`, `TramitesListPage.tsx`) ordenaba por `computeSla(t).diasRestantes`, que es `null` justo en esas filas. El comparador de `useSort` (`Filters.tsx:378-380`) manda TODO `null` al fondo en cualquier dirección (`va == null → return 1`, sin multiplicar por `dir`), sin ordenarlos entre sí. Como de 144 trámites 143 NO tienen `vence_at` (los estados terminales típicamente no fijan objetivo), el accessor devolvía `null` para casi todo → el orden de SLA era un no-op TOTAL. Además, inversión conceptual: no existía accessor que expusiera `diasAbierto`, así que ordenar por antigüedad ni estaba implementado.
- **Fix (frontend puro):** nuevo helper `slaOrden(t)` en `tramites.ts` (junto a `computeSla`) que devuelve SIEMPRE un número: orden unificado de urgencia en 3 tiers — vencidos activos (`−2M+diasRestantes`, más vencido arriba), abiertos sin objetivo SLA (`−1M−diasAbierto`, MÁS ANTIGUO arriba), en plazo (`diasRestantes`, menos restantes arriba). El accessor `sla` ahora usa `slaOrden(t)`. asc = lo más urgente/antiguo arriba (coherente con las columnas prioridad/estado). Ver DGG-207.
- **Verificación:** EJERCITAR — réplica exacta de `computeSla`+`slaOrden`+comparador de `useSort` en node sobre datos sintéticos (3 tiers + terminal-vencido + empates) y reales: los "Xd abierto" quedan 68→58→13 (antigüedad desc) en asc; vencidos primero; cero null/NaN; tiers sin solaparse. §6 estático: único consumidor del accessor es el `SortHeader`; el filtro de columna SLA y el display de Kanban usan `computeSla` directo (intactos); sin tests que rompan; `TramiteListItem extends TramiteRow`.
- **Lección:** paridad "lo que la celda MUESTRA ↔ lo que la columna ORDENA". Si la celda muestra la métrica A y el sort ordena por B (que puede ser null), el usuario ve un switch que no hace nada. Un accessor de orden no debería devolver `null` para filas que SÍ tienen un valor mostrado; el null-sink del comparador compartido (correcto para vacíos) enmascara el bug.
- **Follow-up (mismo día, pedido de Pablo):** la prueba en vivo destapó un quirk cosmético preexistente — un trámite TERMINAL (resuelto/cerrado/cancelado) con `vence_at` pasado mostraba "**-17d restantes**" (días negativos): caía en la rama "restantes" porque `vencido=false` para terminales (E-GG-138) pero `diasRestantes<0`. Fix consistente (display↔orden, misma lección): `SlaInfo` suma `terminal`; para terminales la celda muestra antigüedad ("Xd abierto", como el resto de los terminales sin `vence_at`) y `slaOrden` los trata como tier-2 (antigüedad), no tier-3. Aplicado en grilla **y** Kanban (misma lógica). e2e: H (terminal venc. pasado) → "20d abierto", cero negativos, ordena tier-2. Sin tocar `computeSla.diasRestantes` (el filtro `vencidos`/`vence_7d` de tramitesFilter sigue igual).
- **Fecha / módulo:** 2026-09-28 · trámites / grilla gerencia + Kanban / orden + display SLA · reporte Pablo.

## E-GG-222 · "Egresó del curso" (y el gate de certificado) disparaban con condiciones incompletas

- **Reporte (Pablo, 2026-09-30):** llegó el mail interno "🎓 Egresó del curso · Avolio Marcela Fabiana" pero en el campus la alumna tiene **1/4** condiciones. Inconsistencia.
- **Causa raíz:** el gate de egreso (`private.matricula_avisar_egreso_sin_cert_auto`, DGG-166/mig 0471) y los de certificado (`public.emitir_certificado` / `emitir_certificado_si_corresponde`) contaban "todas las condiciones cumplidas" sobre las **filas existentes** en `matricula_condiciones` (`mc JOIN cc WHERE mc.matricula_id=...`), no sobre las condiciones activas del curso (`curso_condiciones_config`). Al inscribir a mano con `pago_completo`, los triggers AFTER INSERT de `curso_matriculas` corren alfabéticos: **`trg_matricula_estado_pago_sync`** (marca "Pago" cumplida) corre **ANTES** que **`trg_matricula_seed_condiciones`** (siembra el resto). El gate de egreso (trigger `trg_matricula_condiciones_avisar_egreso`, AFTER INSERT WHEN cumplida) se dispara con UNA sola fila (Pago) → `total=1, pend=0` → "egresó" con 1/4. El seed después agrega las otras 3 en false → badge 1/4, pero el aviso ya salió (idempotente por `egreso_sin_cert_avisado_at`).
- **Alcance:** 2 avisos internos falsos (Avolio 30/09, Baldonccini 16/09), ambos `gerencia_manual` + `pago_completo`. SANCLAUDIO (4/4) era legítima. **0 certificados emitidos** (este curso tiene `cert_emite_auto=false`) — pero en un curso con emisión automática el mismo bug habría **emitido un certificado real a un 1/N** (riesgo latente, cerrado en el mismo fix).
- **Fix (mig 0519 / DGG-208):** los 4 gates (`matricula_avisar_egreso_sin_cert_auto`, `emitir_certificado`, `emitir_certificado_si_corresponde`, `matricula_avisar_cert_retenido`) cuentan contra `curso_condiciones_config cc LEFT JOIN matricula_condiciones mc` scopeado por `cc.curso_id` (fila ausente o no cumplida = pendiente). Estrictamente más estricto: sólo puede evitar falsos positivos; resuelve el orden de triggers de raíz. + limpieza: reset de `egreso_sin_cert_avisado_at`/`cert_retenido_avisado_at` en los falsos positivos (preserva los legítimos).
- **Verificación §6 (ejercitar, `BEGIN/ROLLBACK`; `notify_all_gerentes`/`notif_emitir`/`encolar_email` son 100% transaccionales, sin pg_net → cero mails/push reales):** reproducido el bug con las funciones viejas (insert pago_completo → egreso disparó con 1/4); con el fix → 1/4 NO dispara, 4/4 SÍ dispara (sin regresión). Prod: **0 flags de egreso falsos restantes**; Avolio/Baldonccini en NULL, SANCLAUDIO preservada. R16 ok (sin overloads).
- **Deuda anotada (no bug):** las 2 condiciones de asistencia del curso RPA CABA ("IA para Administradores", "Asambleas Virtuales") tienen `modalidad='alternativos'` — si la intención es "una u otra", el gate que exige TODAS sería incorrecto por diseño (preexistente, ortogonal). Las 2 funciones de dashboard (`curso_certs_retenidos`, `dashboard_egresados_sin_cert`) comparten el patrón de conteo pero son read-only y en estado estable dan igual (sin bug); alinear después si se quiere.
- **Fecha / módulo:** 2026-09-30 · campus / egreso + certificados · reporte Pablo.

## E-GG-223 · Editar el nombre de perfil no propagaba a los snapshots de autoría del timeline

- **Reporte (vía Pablo, usuario GG Cursos, 2026-10-06):** un cliente editó su nombre de perfil y el cambio "impactó en algunos lados y en otros no".
- **Causa raíz:** "Editar mi perfil" (`PerfilPage` → `updateMyProfile`) escribe SÓLO `profiles.full_name`; no hay propagación. El nombre está desnormalizado en varias fuentes y las que guardan un SNAPSHOT quedan viejas. Las de autoría del timeline — `tramite_comentarios.autor_nombre` y `tramite_eventos.actor_nombre` — se copian del perfil al comentar/ocurrir el evento y representan "quién actuó" (= la persona actual) → deberían reflejar el nombre vigente. No existía ningún `AFTER UPDATE OF full_name ON profiles` que las refrescara (a diferencia del EMAIL, corregido en E-GG-195/0456 pero disparado desde `administraciones.email`, no desde el perfil).
- **Alcance:** latente — al momento del reporte **0 filas desalineadas** (los 3 perfiles renombrados no tenían historial de autoría; los 474 eventos existentes eran de staff sin renombrar). El caso GG Cursos en sí era mayormente **confusión persona** (`profiles.full_name`="Carlos Perez") **vs empresa** (`administraciones.nombre`="GG Cursos", campo separado por diseño).
- **Fix (mig 0521 / DGG-211):** trigger `trg_profiles_sync_full_name` `AFTER UPDATE OF full_name ON profiles` WHEN (distinct) → `private.profiles_sync_full_name()` **SECURITY DEFINER** (R17: `tramite_eventos` tiene RLS sin policy de write) actualiza `autor_nombre`/`actor_nombre` de esa persona + backfill de lo existente. NO se tocan: nombre de empresa (administraciones, campo aparte), snapshots históricos intencionales (certificados/emails/forms), ni el metadata dormido de `auth.users`.
- **Verificación §6 (ejercitar):** `BEGIN/ROLLBACK` simulando al usuario editando su PROPIO perfil como `authenticated` (RLS aplica) → los 22 eventos de Pablo pasaron a 22/22 actualizados, 0 sin actualizar (valida R17: sin SECURITY DEFINER daría 42501). Post-apply: función `prosecdef=true`, trigger presente, 0 snapshots viejos en toda la base.
- **Fecha / módulo:** 2026-10-06 · perfil / trámites / timeline · reporte usuario GG Cursos.

## E-GG-224 · `renovacion_venc` disparaba "tu matrícula vence en 0 días" para vencimientos inferidos-pasados

- **Reporte (§6 Agente A, DGG-219, 2026-10-11):** hallazgo en auditoría, antes de shipping — no llegó a un usuario por este chunk (pero la condición existía en producción desde DGG-143).
- **Causa raíz:** la regla `renovacion_venc` del motor de ofrecimientos usaba la ventana `prox_venc BETWEEN (hoy-60) AND (hoy+45)`. Cuando `administraciones.matricula_rpac_vencimiento` está NULL pero `gg_admin_prox_venc_matricula()` **infiere** una fecha (vía fila de `vencimientos` o aniversario de emisión) que cae en `[hoy-60, hoy)`, la regla disparaba igual y el template calculaba `dias_restantes = GREATEST(0, prox - ancla) = 0` → el cliente recibía *"Tu matrícula RPAC vence en 0 días"*. El guard autoritativo que agregó DGG-219 (`NOT matricula_rpac_vencimiento < hoy`) NO lo cubría porque ahí el campo es NULL.
- **Alcance:** menor — al detectarse, 2 admins en el hueco, 1 habría disparado hoy. Latente desde DGG-143.
- **Fix (mig 0541 / DGG-219):** subir el borde inferior de la ventana de `hoy-60` a `hoy` (`prox_venc BETWEEN p_hoy AND hoy+45`). Así `renovacion_venc` es estrictamente "vence pronto"; el vencido **autoritativo** lo toma `matricula_desactualizada` (copy dual) y el **inferido-pasado** con campo NULL cae a `perfil_incompleto` si corresponde (lo empuja a completar la ficha, que luego puebla el campo → próximo ciclo correcto). Doble cobertura mantenida: ventana (prox>=hoy) + guard autoritativo.
- **Verificación (ejercitar):** post-fix, query de control = **0** admins con `renovacion_venc` elegible y `prox_venc < hoy`; re-simulación del motor completo (BEGIN/ROLLBACK) = renovación 8→7, perfil_incompleto 1→2, 34 toques totales sin error.
- **Lección:** cuando una regla mezcla dato **autoritativo** y dato **inferido**, un guard que mira sólo el autoritativo deja un hueco por el inferido. Preferir el filtro por la **ventana de fecha resuelta** (que cubre ambos) además del guard puntual.
- **Fecha / módulo:** 2026-10-11 · motor de ofrecimientos · §6 DGG-219.

## E-GG-225 · El motor de captación saludaba por apellido (padrón apellido-first)

- **Reporte / detección:** DGG-221, 2026-10-13. Detectado en vivo por mí **en el primer envío real** del motor recién activado: el mail cayó en `herradapao@gmail.com` (padrón: "Herrada Paola Andrea") y salió con asunto **"Herrada, estás a tiempo de renovar sin vueltas"** — saludó por el **apellido**. Freno inmediato del motor (flag `prospectos_campanas_activo=false`) apenas lo vi.
- **Causa raíz:** ambas RPCs del motor (`prospectos_campana_tick`, `prospectos_enviar_campana`) calculaban el saludo `{{nombre}}` como `initcap(split_part(nombre,' ',1))` = **primer token**. El padrón PBA guarda el nombre mayormente como "Nombre [2do] Apellido(s)" (primer token = nombre de pila, correcto ~93%), pero una minoría viene **apellido-first** ("Herrada Paola Andrea", "Gencheff Silvia Meri Fabiana") o como **razón social** ("Administracion Nestor M. Gonzalez S.R.L."). En esos casos el primer token NO es el nombre de pila. La fuente del saludo es también el **asunto** (el template interpola `{{nombre}}` en subject y cuerpo), así que el apellido salía también en el asunto.
- **Alcance:** 1 solo envío real afectado (Herrada), ya despachado antes del freno — no se puede deshacer; quedó logueado en `prospecto_mails` → no se la re-contacta (dedup/cooldown). Sin el fix, ~**169/2377** prospectos (7,1%) habrían recibido un saludo subóptimo (apellido o palabra "Administracion").
- **Fix (mig 0560 / DGG-221):** helper `public.prospecto_nombre_pila(text)` IMMUTABLE, **conservador y estrictamente ≥ al primer-token** (clave para no regresionar): mantiene el primer token por defecto y **sólo lo saltea** si es claramente apellido (termina en `-ez`, len≥4), partícula (`de/di/la/los…`), razón social (`administracion/srl/sa/sociedad/grupo…`) o inicial suelta (len≤1); en ese caso toma el primer token que sea nombre de pila conocido (diccionario AR/ES/IT embebido) o un token desconocido que NO parezca apellido. Normaliza a minúsculas sin acentos (`translate`). Las 2 RPCs cambian **una línea** (`v_pila := public.prospecto_nombre_pila(v_p.nombre)`) vía `CREATE OR REPLACE` con la **misma firma** (sin overloads — R16).
- **Por qué conservador (lección):** un primer intento "tomar el primer token que esté en el diccionario de nombres" REGRESIONABA ~100 casos — nombres de pila legítimos ausentes del diccionario (Marco, Astrid, Christian, Deborah, Isabel, Hernán…) hacían saltar al 2º token ("Marco Antonio Gomez"→"Antonio"). La incompletitud de un diccionario de nombres causa regresiones; la de un detector de apellidos sólo reduce arreglos (degrada al original, nunca peor). Por eso el disparador del salto es "parece apellido", no "no está en nombres".
- **Verificación §6 (ejercitar):** diff sobre el universo campaignable (2377): de 169 cambios del intento ingenuo bajó a **39**, todos mejoras o neutros, **0 regresiones** sobre nombre-first correctos (revisado el total + 23 casos puntuales). E2e `DO $$ … RAISE EXCEPTION` (rollback forzado): prende flag → `prospectos_campana_tick()` → encola a "Laura Graciela Friol" con **saludo "Laura"** ✓. R16: las 3 funciones sin overloads. Residuales no-regresivos documentados: razones sociales puras sin persona ("Ag", "Cardales") y apellidos compuestos ("Rizzo Corallo…"→"Corallo"), iguales o mejores que el original.
- **Lección capitalizable (candidata a regla):** toda personalización de nombre sobre datos crudos/importados debe ser **estrictamente ≥ al fallback trivial** (nunca empeorar un caso que ya estaba bien) y verificarse con un **diff contra el comportamiento previo sobre el universo completo** antes de shipping. El primer envío en vivo es el peor lugar para descubrir el 7%.
- **Fecha / módulo:** 2026-10-13 · captación / motor de campañas · DGG-221.

## E-GG-226 · §6 del cierre-tracks: 3 hallazgos cazados antes del go-live

- **Reporte / detección:** DGG-222 F4-tracks, 2026-10-14. §6 (3 agentes + e2e adversarial) sobre el chunk que agregó los tracks jurídica + cursos al equipo de cierre. Ninguno llegó a un usuario (flag real pero verificado en `DO…RAISE EXCEPTION` antes de correr en serio).
- **Hallazgo 1 (jurídica, correctitud):** `detectar()` cerraba una consulta jurídica resuelta +25d confiando en que "resuelto ⇒ la respuesta ya se envió" (decisión de Pablo). El mensaje de cierre le dice al cliente *"te enviamos la respuesta, podés verla en el detalle"* — si por el motivo que sea un trámite estuviera en 'resuelto' SIN la línea de respuesta visible, el mensaje sería falso. **Fix:** guard que EXIGE una línea `tracking_lineas` con `categoria='gestor_avance'` y `visible_cliente=true` antes de marcar cerrable; sin ella → `reportar_revision`. Verificado: los 2 jurídica legítimos (Duro Camila) la tienen; Calvento ya estaba bloqueada por amortiguador (arancelada sin comprobante).
- **Hallazgo 2 (cursos, correctitud):** `curso_cerrable` miraba egreso + certificado disponible +30d, pero NO excluía certificados **revocados** → un curso con cert revocado podía cerrarse como "finalizado con éxito". **Fix:** `AND cert.revocado_at IS NULL`.
- **Hallazgo 3 (reporte, entregabilidad):** al pasar de 1 track a 3, el universo saltó a ~90 trámites. (a) El cuerpo del mail diario mantenía el label *"Track principal … excluye cursos y jurídica: <total>"* — que quedó MENTIROSO (el total ya incluía los 3 tracks). (b) El detalle listaba los 90 ítems uno por uno — 72 cursos "aún cursando" que se repetirían idénticos cada día = wall-of-text que entierra lo accionable. **Fix (mig 0566):** reporte desglosado por track + cursos-en-marcha colapsados en 1 línea-resumen; el detalle en full sólo lista lo accionable (cerrados, bloqueados, principal/jurídica a revisar). El mail pasó de ~8000 a ~3100 chars.
- **Deuda cosmética (no bloqueante, #7):** la línea de cierre satisfactorio se rotula **"Certificado emitido"** (categoría `certificado_emitido`, ícono de medalla) también para jurídica y matrícula — herencia de `tracking_cerrar` (afecta cierres humanos y del bot). La **descripción** del renglón sí es correcta ("Trámite cerrado: Consulta jurídica resuelta…"). Diferido para no tocar el path de cierre compartido; fix futuro = categoría neutra ("Trámite cerrado") configurada en `tracking_categorias_config` + parámetro en `tracking_cerrar`/`tracking_cerrar_auto`.
- **Lección:** cuando una regla "confía en un estado como señal" (resuelto ⇒ respuesta enviada), el guard barato es **verificar el artefacto observable** que esa señal promete (la línea visible), no confiar en la señal — el costo es cero si el invariante ya se cumple y evita decirle una falsedad al cliente. Y al multiplicar el universo de un reporte recurrente, revisar que los labels no queden mintiendo y que el detalle no se vuelva ruido diario.
- **Fecha / módulo:** 2026-10-14 · equipo de cierre de trámites / tracks jurídica+cursos · DGG-222.

## E-GG-227 · Refinamientos del cierre: línea mal rotulada + aviso frágil + reporte impreciso (mig 0568)

- **Reporte / detección:** DGG-222, 2026-10-14. Hallazgos de la auditoría de completitud (4 agentes) + decisión de Pablo "hace todos" los refinamientos. Fixeados en 0568 con §6 (3 agentes REVISAR + e2e adversarial).
- **Bug 1 (visible al cliente):** `tracking_cerrar` (humano) y `tracking_cerrar_auto` (bot) rotulaban **toda** línea de cierre satisfactorio con `categoria='certificado_emitido'` (label "Certificado emitido", ícono medalla), incluso para consultas jurídicas, matrículas y renovaciones donde NO se emite ningún certificado. El cliente veía "Certificado emitido" en una consulta jurídica (p.ej. Duro Camila). **Causa:** herencia de `tracking_cerrar` (0182) que nunca distinguió el tipo de cierre. **Fix:** derivar la categoría — `cierre_frustrado` si no-satisfactorio; `certificado_emitido` SÓLO si `servicio='rpac_certificado'`; el resto → `cierre` (categoría neutra ya existente, label "Cierre del trámite", check/emerald). + backfill: de las 37 líneas históricas, 35 (no-certificado) → `cierre`, 2 (rpac_certificado reales) se mantienen. Seguro porque `tracking_lineas` sólo tiene trigger AFTER INSERT (un UPDATE de categoría no re-notifica). + se agregó config para `cierre_frustrado` ("Cierre sin resolución", x-circle/amber) que antes mostraba el slug crudo. Verificado e2e (3 branches) + en vivo.
- **Bug 2 (robustez, no se había manifestado):** el aviso al cliente en `tracking_cerrar_auto` pasa por `encolar_email → assert_administracion_access` (tenencia); si el caller no seteaba el GUC `app.skip_admin_assert`, el assert tiraba `forbidden` que el trigger de notificación tragaba (EXCEPTION…NULL) → el trámite se cerraba pero **el aviso al cliente se dropeaba en silencio**. En prod el único caller (`agente_cierre_correr`) lo seteaba, así que nunca pasó; pero era un footgun. **Fix:** `tracking_cerrar_auto` setea el GUC adentro (SET LOCAL). Verificado e2e: cierre directo sin GUC externo → aviso encolado (delta=1).
- **Bug 3 (reporte impreciso):** el desglose por-track del mail decía "cerré N" usando los limpios DETECTADOS del track, no los cerrados reales (divergía sólo si limpios>cap en una corrida). **Fix:** contador `v_cerrados_{p,j,c}` dentro del loop; el reporte real usa el cerrado real. Verificado e2e (forzando 2 cursos cerrables → "cerré 2").
- **§6:** REVISAR (3 agentes) 0 GAPs; EJERCITAR e2e adversarial (3 branches de derivación + GUC + per-track + backfill end-state) todo verde, 0 residuo. Aditividad confirmada: `tracking_cerrar` humano intacto salvo la categoría; amortiguador, assert, encolar, cron sin cambio. R16: 0 overloads.
- **Follow-up (RESUELTO, mismo día):** el portal del cliente ignoraba `categoria_color` y el gestor externo coloreaba uniforme; ambos ahora derivan el tono de `categoria_color`. Barrido: las 5 superficies de render de categorías de tracking (gerencia card+timeline, portal, gestor externo) honran label + color. Sin pendientes.
- **Lección:** una línea de cierre "genérica satisfactoria" no debe asumir un artefacto específico (certificado) en su rótulo; derivar por tipo de servicio. Y una RPC que dispara avisos debe ser autosuficiente en su contexto de tenencia, no depender de que el caller lo prepare.
- **Fecha / módulo:** 2026-10-14 · cierre de trámites (humano + bot) · DGG-222 refinamientos.

## E-GG-228 · El "último mail" de captación registraba transaccionales → auto-exclusión de prospectos (migs 0570/0571)

- **Reporte / detección:** DGG-220, 2026-10-14. Pablo notó que su propia fila del padrón (pabloeacu@gmail.com, legajo 275502) mostraba como "último mail" un **"Resumen de agentes · Cierre de trámites"** — un transaccional de gerencia, no una campaña de captación.
- **Causa raíz:** el trigger `private.prospecto_registrar_mail()` (AFTER INSERT ON `sent_emails`, mig 0546) matcheaba el prospecto **sólo por dirección de email, sin filtrar el tipo de mail**. Cuando un prospecto comparte casilla con un cliente (o le escribe a gerencia), se le registraban los **transaccionales** (`gerencia-notif-generica`, `tracking-avance-cliente`, `ofrecimiento-*`, `solicitud-*`, `constancia-*`, etc.) en `prospecto_mails` + `prospectos.ultimo_mail_*`, y se flipeaba `estado_captacion='contactado'`.
- **Alcance (no cosmético):** `prospecto_mails` es la tabla que leen los **gates de elegibilidad** (gracia 30d / cooldown 90d) de `prospectos_campana_tick` y `prospectos_enviar_campana`. Un transaccional dentro de 30d activaba la gracia → el prospecto quedaba **auto-excluido de las campañas sin haber sido contactado**. En vivo: **48 filas basura**, **5 "último mail" transaccionales**, **2 prospectos auto-excluidos**, KPI "Contactados" inflado (~67 vs real).
- **Fix (mig 0570):** el trigger registra **sólo outreach** + backfill: DELETE del ruido, recálculo de `ultimo_mail_*`, revert de `estado_captacion='contactado'→'nuevo'` para los huérfanos (preservando convertido/no_interesado/baja). **Fix (mig 0571, §6):** el filtro inicial `captacion-%` OR `webinar-%` era demasiado amplio (los webinars van a clientes/inscriptos y podrían caer en una casilla compartida → re-introducía el bug en miniatura); acotado a **`captacion-%` puro** (verificado: ningún consumidor usa prospecto_mails/ultimo_mail para webinars).
- **§6:** 3 agentes REVISAR (0 GAPs; 2 DUDAs = el webinar-% amplio, resuelto en 0571) + e2e adversarial (transaccional → delta 0, captación → delta 1; backfill 0 ruido, estados consistentes, convertidos preservados). Prueba en vivo: la fila de Pablo-Acuña pasó a estado "Nuevo" + último mail "—"; KPI Contactados = 67 limpio.
- **Lección:** un trigger que vincula un envío a una entidad **sólo por email** cosecha cualquier mail a esa casilla. Cuando ese registro alimenta decisiones (elegibilidad), hay que filtrar por el **tipo/propósito** del mail (outreach vs transaccional), no sólo por el destinatario.
- **Fecha / módulo:** 2026-10-14 · captación / registro de mails de prospecto · DGG-220.

## E-GG-229 · Un comprobante BONIFICADO ($0) contaba como "sin comprobante" → falso bloqueo arancelado + gate que impedía el cierre (migs 0583/0584)

- **Reporte / detección:** DGG-222, 2026-10-15. Pablo, sobre el reporte del agente: "⛔ bloqueado: Calvento María Cecilia — Consulta jurídica · Servicio arancelado sin comprobante emitido. Sin embargo, SÍ tiene comprobante... sólo que está en $0.00, sin saldo pendiente. ¿Qué reporta? ¿Por qué no se puede cerrar?" + "la regla es que no quede nunca nada pendiente, encará todo lo que haga falta".
- **Causa raíz:** TRM-2026-00171 (Calvento, consulta jurídica **bonificada**) tenía su comprobante X 00001-00000132 (tipo X, estado `autorizado`, **total $0, saldo $0**) linkeado vía `solicitudes` (con `bonificacion_100=true` + voucher 100%). El flag `arancelado_sin_comp` de `agente_cierre_detectar` exigía un comprobante con `COALESCE(c.total,0) > 0` → el $0 bonificado quedaba excluido, y como el servicio `juridico_consulta` tiene precio de catálogo (>0), el trámite caía en **falso bloqueo** "arancelado sin comprobante". Nunca cerraba.
- **Alcance (barrido §6, lo que pidió Pablo):** el MISMO patrón "$0 = comprobante inexistente" vivía en **DOS** superficies de la lógica de cierre, que además **discrepaban** entre sí y con la fuente canónica — violando "consistencia contable absoluta / un solo criterio en todas las superficies":
  - `comprobante_pendiente` (0207) — chip/filtro de la grilla → ya era **$0-correcto** (no exigía total>0). ✓ (fuente canónica)
  - `agente_cierre_detectar` (detección del agente) → exigía total>0 → **falso bloqueo**. ✗
  - `tramite_cerrar_exige_cobrado` rama (b) (gate BEFORE UPDATE, DGG-161/0466) → exigía total>0 → **rechazaba el cierre real**. ✗ (y su propio mensaje ya sugería "o emití uno bonificado" como solución — auto-contradicción con su lógica)
  Sin el fix del gate, 0583 (detección) habría quedado **inerte en modo real**: el agente marcaría a Calvento `cerrar_limpio`, intentaría cerrarla y el trigger la rechazaría → caería en `errores_cierre`. También degradaba el cierre MANUAL del kanban (`useAvanzarTramite`) a "Cerrar sin cobrar" (cierre frustrado) para un bonificado legítimo.
- **Fix (mig 0583):** `agente_cierre_detectar.arancelado_sin_comp` → se removió `AND COALESCE(c.total,0) > 0` del `NOT EXISTS` → un comprobante no-anulado de **cualquier total (incl $0)** cuenta como emitido. **Fix (mig 0584):** idéntico en la rama (b) del gate `tramite_cerrar_exige_cobrado`. Las 3 superficies quedan alineadas en el criterio "comprobante no-anulado de $0 = facturación completa (bonificación)".
- **Lo que NO se tocó (intacto, verificado):** `cobro_pendiente`/impago sigue exigiendo `total>0 AND saldo>0` (un $0 no puede estar impago — es otro eje, correcto); un comprobante **ANULADO** sigue sin contar (`estado<>'anulado'`) → un trámite con único comprobante anulado sigue bloqueado; un servicio arancelado **sin ningún comprobante** sigue bloqueado; rama (c) matrícula+legajo intacta. El cierre es **contablemente neutro** (`tracking_cerrar_auto` sólo setea estado + inserta tracking line; no toca comprobantes/ctacte/asientos).
- **§6 (3 agentes adversariales + e2e BD):** A (corrección): diff byte-idéntico salvo la línea; impago intacto; existe la señal estructural `solicitudes.bonificacion_100` (ver deuda abajo). B (consistencia contable): el cierre no mueve plata; el fix **ALINEA** el agente con `comprobante_pendiente` (antes divergían) → gana consistencia; paridad verificada = **0 discrepancias** en todo el universo. C (regresiones + barrido): encontró el GAP crítico del gate (fixeado en 0584); R16 0 overloads; `cobro_pendiente`/deuda-agregada usan `total>0` legítimamente (no tocar). **e2e:** detección 4 ramas ($0→cerrable, sin-comp→bloqueo, anulado→bloqueo, $25k→cerrable); gate 5 casos (G1 $0→cierra, G2 sin→bloquea, G3 anulado→bloquea, G4 pago→cierra, G5 impago→bloquea); **end-to-end real de Calvento** (`tracking_cerrar_auto` → estado resuelto→cerrado, comprobante $0→$0 intacto). Todo con `DO…RAISE EXCEPTION` (0 residuo). **Prueba en vivo** (gerente, gestionglobal.ar): Calvento pasó de ⛔ BLOQUEADO a ✦ CERRARÍA ("Consulta jurídica resuelta"); bloqueados 4→3 (quedan los 3 RPAC `sin_otorgamiento` genuinos, matrícula/legajo NULL); consola limpia.
- **Deuda documentada (menor, aceptada — no bloqueante):** el fix trata CUALQUIER comprobante $0 no-anulado como facturado, sin exigir `solicitudes.bonificacion_100=true`. Hoy los 2 únicos $0 del sistema son bonificaciones genuinas (flag + voucher 100%), y exigir el flag **re-divergiría** el agente/gate de `comprobante_pendiente` (que no lo exige) → re-introduciría el riesgo de falso bloqueo en bonificaciones manuales. Riesgo residual: un $0 emitido **por error** (sin bonificación) cerraría sin cobrar — mitigado por: agente GATED, el $0 es emisión deliberada `autorizado` por staff, 0 casos corruptos (`total=0 AND saldo>0` = 0 filas). Hardening opcional disponible si Pablo lo pide (exigir bonificacion_100 para $0, idealmente unificando también `comprobante_pendiente`; o un CHECK `total>0 OR saldo_pendiente=0`).
- **Lección:** "existe comprobante" (facturación emitida) y "hay algo que cobrar" (impago) son **ejes distintos**: el primero NO debe exigir `total>0` (un $0 bonificado es facturación completa); el segundo SÍ. Y un mismo criterio de negocio debe vivir en UNA definición compartida por todas las superficies (detección, gate, chip) — acá vivía triplicado y divergía.
- **Fecha / módulo:** 2026-10-15 · agente de cierre + gate de cierre de trámites · DGG-222.

## E-GG-230 · `tramix_cache` sólo lo escribía el visor on-demand → el agente de cierre nunca verificaba (trámites RPAC eternamente "falta scrapear") + cerraba sobre cache añeja (migs 0585/0586/0587 + edge tramix-cierre-scrape)

- **Reporte / detección:** DGG-225, 2026-10-16. Pablo, sobre el reporte: "me vienen varios '🔎 a revisar · falta scrapear el legajo' (ej. Palais Johanna) y no entiendo a qué se refiere". Y al explicarlo: "los legajos se actualizan constantemente... la verificación debe hacerse en CADA intento de cierre con dato fresco, no mirar una cache que probablemente esté desactualizada".
- **Causa raíz (confirmada leyendo el código):** el detector `private.agente_cierre_detectar` verifica el estado RPAC (track principal: matrícula/renovación/certificado) leyendo `public.tramix_cache` (`LEFT JOIN ... ON tc.legajo = c.legajo`). Pero esa tabla tiene **un solo productor: la edge interactiva `tramix-consulta`**, que escribe cache SÓLO cuando un HUMANO abre el visor TRAMIX del portal/gerencia. Los scrapers de fondo `tramix-backfill` (DGG-216) y `tramix-reverify` (DGG-218) SÍ bajan la lista completa de expedientes, pero tras `interpret()` escriben SÓLO `administraciones.matricula_rpac_vencimiento` + su cola y **DESCARTAN el array de expedientes** → nunca tocan `tramix_cache`. Por eso 80/104 legajos con backfill `estado='ok'` no tenían cache, y el agente los dejaba en "falta scrapear" para siempre. El agente era un **consumidor pasivo de una cache que se llenaba por casualidad de navegación humana**.
- **Segundo defecto (frescura):** aun con cache, el check `fresco` era `consultado_at >= tramite.created_at` (scrapeado DESPUÉS de abrir el trámite, SIN cota de recencia) → un cache de hace semanas pasaba como "fresco" y el agente podía **cerrar sobre dato añejo** (si el RPAC agregó una baja/observación después del scrape, no la veía). Exactamente el riesgo que señaló Pablo.
- **Fix — rediseño en 3 fases (hands-off, reusa el patrón DGG-216):** el agente deja de ser consumidor pasivo y, en cada corrida diaria, re-scrapea con dato fresco antes de cerrar:
  - **mig 0585** — cola `tramix_cierre_refresh_queue` (UNIQUE por legajo = 1 scrape sirve a N trámites del legajo) + `tramix_cierre_refresh_claim()` (SKIP LOCKED) + **PLANNER** `agente_cierre_planificar()` (encola los legajos DISTINCT de los candidatos principales no bloqueados).
  - **edge `tramix-cierre-scrape`** — clon del flujo TRAMIX de backfill/consulta que, a diferencia de ellos, **UPSERTea `tramix_cache`** (legajo normalizado, payload {titular, expedientes}, estado_hash, `consultado_at=now()`) — la escritura que faltaba. verify_jwt=false (cron_bearer). No toca las otras edges (aísla drift R7).
  - **mig 0586** — endurece el detector (misma firma, R16): (a) **`fresco` = "scrapeado HOY"** (medianoche ART) → imposible cerrar con cache añeja; (b) **normaliza** el join de legajo a dígitos (la cache siempre está normalizada; antes un legajo con guión no matcheaba); (c) **guard multi-trámite**: 2+ candidatos del mismo `exp_esperado` por legajo → no auto-cierre (van a revisión manual; evita cruzar expedientes — caso real Calvento 277078 con 2 certificados).
  - **mig 0587** — crons: PLANNER 10:00 → WORKER `5-55/5 13-18` (10:05–15:55 ART, 1 legajo cada 5 min = ~0,2 req/min, más lento que el sancionado ~1/min; breaker + SKIP LOCKED protegen la IP) → CLOSER **reprogramado de 10:00 a 16:10** (corre tras drenar el scraping; cierra sólo lo refrescado hoy). Lo no drenado cascada a mañana.
- **§6 (3 agentes + e2e):** A (lógica/persistencia) · B (edge) · C (crons/pacing) — **0 críticos**. Fixes menores aplicados: REVOKE defensivo anon/authenticated-write de la cola; umbral de re-claim 5→15 min (margen > intervalo del cron); worker desfasado a :05 (no pisa el DELETE del planner). e2e R18 de 0586 (4 ramas: cerrable / cache-vencida / guard multi ×2, 0 residuo). **Prueba SECO real:** la edge scrapeó los 10 legajos (cache fresca del día) → 9 trámites pasaron a cerrar_limpio; frescura destrabó incluso MASSON (venía OBSERVADO con cache vieja → NOTIFICADO OFICIOS fresco) y Coppari (ciclo anterior → actual). **Corrida real (OK de Pablo):** 9 cerrados, 0 errores, 9 avisos a clientes + reporte; Calvento ×2 a revisión por el guard; 3 RPAC bloqueados genuinos (sin_otorgamiento).
- **Deudas documentadas (menores):** (1) el invariante "~1/min, único consumidor" no está *enforced* (no hay token-bucket global); hoy OK (prospectos/reverify drenadas), el breaker es el backstop; si se re-llena reverify en la ventana podría haber ~1,2/min — tolerable, documentado. (2) el PLANNER hace `DELETE`-all sin idempotencia por `run_date` (premisa: 1 planner/día; el worker a :05 evita la carrera del DELETE). (3) la cola tiene GRANT SELECT a gerencia pero sin UI de monitoreo (deuda, no regresión). (4) NOT_FOUND no cachea (benigno/más correcto que consulta). (5) `tramix-backfill`/`tramix-consulta` no están en config.toml (deuda pre-existente de verify_jwt, no de este chunk).
- **Lección:** una tabla de verificación que alimenta decisiones automáticas (cierre) no puede depender de que se llene por un **efecto secundario de navegación humana**; el consumidor debe **producir el dato fresco que necesita, por intento**. Y "fresco" debe tener cota de recencia real (scrapeado hoy), no sólo "posterior a la apertura".
- **Fecha / módulo:** 2026-10-16 · agente de cierre + pipeline TRAMIX · DGG-225.

## E-GG-231 · El agente podía cerrar un trámite citando el expediente de OTRO ciclo (ventana de acuse no acotada hacia adelante) — mis-cerró TRM-00035 (migs 0588/0589)

- **Reporte / detección:** DGG-225, 2026-10-16. Pablo, sobre el guard multi-trámite de 0586 (Calvento x2 a revisión): "tiene 2 trámites pero NO son simultáneos (60-90 días de diferencia) y existe el acuse de AMBOS certificados con fechas distintas... ¿por qué el conflicto? si se puede refinar, buenísimo; no me extrañaría que haya casos similares (los certificados tienen 30 días de vigencia y piden el siguiente antes de cerrar el anterior)".
- **Refinamiento (mig 0588):** el guard "2+ trámites del mismo tipo por legajo → a revisión los dos" era tosco. Se reemplazó por emparejamiento 1:1: `ult` (el expediente que verifica un trámite) pasó de "el más RECIENTE del tipo" a "el de fecha MÁS CERCANA a la apertura del trámite", y `ambiguo_multi` pasó a ser colisión real (2+ trámites mapean al MISMO número de expediente). Resultado: Calvento cierra sus 2 (TRM-00047 ↔ EXP 101089/13-08; TRM-00172 ↔ EXP 109968/22-09), cada uno con SU acuse.
- **Bug encontrado por el §6 adversarial de 0588 (MAYOR, ya había disparado):** la ventana del acuse `(created-7 .. now+7)` tenía el borde superior `now+7` **NO atado a la apertura** del trámite. Para un trámite viejo cuyo acuse propio FALTA en TRAMIX, la ventana incluía toda la historia posterior y podía enganchar el acuse del **ciclo siguiente**. **Caso real:** MASSON TRM-2026-00035 (certificado abierto 06/08, sin acuse propio en TRAMIX) se auto-cerró citando el acuse **01/10 (56 días después)** — que es el de su trámite siguiente TRM-00186 (abierto 29/09). Fue el ÚNICO mis-match de los 9 cerrados ese día (el resto: gap 2-13d). El aviso al cliente (irmasson@hotmail.com) ya se había enviado (14:01). El guard de colisión no lo salvó porque TRM-00186 tenía <25 días → no era candidato → no había colisión concurrente (límite del guard: sólo ve candidatos simultáneos).
- **Fix (mig 0589):** acotar el borde superior de la ventana relativo a la apertura, con un cap por TIPO menor al ciclo del servicio: certificado (ciclo ~30d) → `created+25`; renovación (anual) / inscripción → `created+300`. Así un acuse de otro ciclo queda fuera de rango → `ult=null` → "sin expediente en la ventana" → reportar_revision (se FRENA, no se mis-cierra). Respaldo en datos: demora real apertura→acuse de certificados legítimos = 2-5 días (el único outlier de 56 era justo este mis-match); renovaciones 9-13d. También se podó la rama de motivo `NOT anclado` (quedó inalcanzable). Verificado: 0 certificados con gap>25 quedan cerrables; Calvento x2 siguen cerrables; e2e (acuse 56d→revisión / acuse 20d→cierra).
- **Acción sobre el dato ya mal-cerrado:** TRM-00035 quedó `cerrado` citando el acuse equivocado, con aviso ya enviado al cliente → se eleva a Pablo para decidir (reabrir para revisión manual vs. dejarlo, dado que el cliente SÍ tiene un certificado válido). El fix evita la recurrencia a futuro.
- **Lección:** una ventana de matching temporal debe estar acotada por AMBOS lados relativo al evento (apertura del trámite), no sólo por abajo. Un borde "hasta hoy" deja entrar todo el futuro y, para servicios cíclicos (certificado mensual), cruza ciclos. El cap debe ser menor al período del ciclo.
- **Fecha / módulo:** 2026-10-16 · agente de cierre (matching expediente↔trámite) · DGG-225.

## E-GG-232 · El aviso automático de vencimiento de matrícula se mandaba sobre la fecha de la ficha SIN re-verificar TRAMIX al momento del envío → riesgo de "matrícula vencida" falso (caso Monica) (DGG-226, migs 0590-0593)

- **Reporte / detección:** 2026-10-19. Monica Rodriguez recibió el mail "tu matrícula venció el 27/08/2026" pero respondió "renové la matrícula y mi ficha está actualizada". Pablo: "¿qué pasó acá? es muy importante ser precisos... descubrí la falla y hagamos un plan de fondo, barriendo todos los casos con posibles fallas". Investigación: en el caso puntual de Monica **NO hubo falla de dato** (scrape TRAMIX fresco del legajo 291196 confirmó última renovación 27/08/2025 / INSCRIPTO, sin renovación 2026 → vence 27/08/2026 → genuinamente vencida por el registro oficial; Monica hizo con nosotros el **curso** de actualización TRM-00028, no un trámite de renovación — probable confusión o renovación recién hecha/pendiente de publicar). Pero el episodio expuso la **falla sistémica**: el aviso salía sobre la fecha de la ficha sin re-chequear TRAMIX en el momento del envío.
- **Causa raíz (el hueco, no el caso):** dos motores automáticos mandan avisos de vencimiento de matrícula al cliente leyendo `administraciones.matricula_rpac_vencimiento` (o la tabla `vencimientos` derivada) **sin ninguna garantía de que ese dato esté fresco contra TRAMIX al disparar**:
  1. **Motor de ofrecimientos** `gg_ofrecimientos_diario` (cron 9:00 ART) — reglas `matricula_desactualizada` (vencida), `renovacion_venc` (≤45d) y `curso_venc` (15-60d). (Es el canal del mail de Monica: regla `matricula_desactualizada`, template `ofrecimiento-matricula-desactualizada`.)
  2. **Alarmas de vencimientos** `gg_vencimientos_planificar_alertas` → edge `dispatch-vencimientos` (cron 9:00 ART) — recordatorios `renovacion_rpac` al cliente en offsets {45,30,15}. **Hueco encontrado por el §6** (Agente C, verificado en vivo: 2 mails disparaban hoy sin scrape fresco). Si la ficha estaba desactualizada (el cliente renovó pero no lo cargó / TRAMIX lo publicó después del último backfill), el aviso salía igual con la fecha vieja.
  La ficha de matrícula se llenó una vez (backfill DGG-216) y después sólo se corregía por navegación humana (visor on-demand) o declaración del cliente → podía quedar añeja indefinidamente mientras el motor seguía avisando sobre ella.
- **Fix — blindaje DGG-226 (ver decisión para el diseño completo):** (a) **gate de frescura** en AMBOS motores: las reglas basadas en la fecha de vencimiento sólo mandan si el legajo tiene scrape TRAMIX ≤15 días; si no, se encola (`tramix_cierre_refresh_queue` motivo='vencimiento', worker 1 cada 5 min, IP-safe) y el aviso se POSPONE ~1 día; (b) **auto-corrección de la ficha** forward-only por trigger sobre `tramix_cache`: cada scrape fresco re-deriva el vencimiento (reglas interpret() de DGG-216) y adelanta la ficha sin pisar nunca una fecha futura manual/declarada. Resultado: antes de cualquier aviso de vencimiento el dato se re-verifica contra TRAMIX; si el cliente renovó, la ficha se corrige sola y el mail no sale. Exactamente el pedido de Pablo ("si no está vencida, no mandes el mail y actualizá su ficha").
- **Barrido (lo que pidió Pablo, "todos los casos con posibles fallas"):** censo de las 36 vencidas (origen oficial_tramix) + 27 por-vencer ≤45d + 5 curso 15-60d. Las 36 vencidas se re-scrapearon en la investigación (cache fresco) → ninguna cambió de estado (todas vencidas por el registro oficial, consistentes con la ficha) → **0 falsos positivos de dato**. El blindaje garantiza que de acá en más ninguna salga sin re-verificación fresca.
- **§6 (3 agentes adversariales + e2e BD) — 2 CRÍTICOS + 2 menores fixeados en mig 0593 ANTES del merge:**
  - **A1 (crítico):** la detección de expediente "especial" (baja/suspensión) en el trigger self-heal estaba dentro del filtro de fecha → una suspensión EN TRÁMITE sin fecha se colaba y el self-heal escribía un vencimiento futuro para un matriculado suspendido (probado e2e). Fix: especial sobre el array completo (fiel a interpret()).
  - **C1 (crítico):** el segundo canal (`gg_vencimientos_planificar_alertas`) no estaba gateado — el blindaje habría sido "falsa sensación" (Agente C). Fix: mismo gate+encolado aplicado a ese canal.
  - **A2 (menor):** matriculación usaba la más reciente; interpret() usa la más antigua como ancla sin renovación. Fix: min(d).
  - **A4b (menor):** el forward-only podía re-etiquetar una fecha futura cargada por gerencia/declarada por el cliente. Fix: eximir fecha futura de origen manual/declarado.
  - **e2e (todo con DO…RAISE EXCEPTION, 0 residuo):** self-heal (equal/backward/forward/dirty-BAJA/especial-sin-fecha/min-matric/exime-futura); gate helpers (fresco true/false, encolado, backoff retiene-luego-libera, DELETE scope cierre↔vencimiento); motor real (candidato stale → diferido + encolado, 0 toque); canal alarmas (stale→excluye+encola, fresco→incluye). R16=0 overloads, R17=0 filas.
- **Interacciones verificadas (no rompen nada):** el self-heal setea `app.venc_declarado='on'` → no lo pisa `admin_venc_certeza_default`; setea certeza='confirmado' → NO dispara `reverify_enqueue` (requiere 'declarado') → sin loop ni scrape extra; va en EXCEPTION → nunca rompe el upsert de `tramix_cache` (no corta el pipeline de cierre ni el visor). La cola compartida con el agente de cierre se separó con columna `motivo` (el planner del cierre ahora borra sólo `motivo='cierre'`). IP TRAMIX: sin consumidor nuevo, mismo worker 1/5min, breaker y backoff (no martilla un NOT_FOUND).
- **Deuda documentada (menor, intencional):** un legajo NOT_FOUND en TRAMIX nunca se vuelve "fresco" → sus 3 avisos de vencimiento quedan diferidos permanentemente (re-encolado cada 14d por backoff). Es la interpretación segura del pedido ("si no puedo verificar, no aviso"); gerencia ve esos legajos flaggeados en la cola. Si se quisiera, se puede surfacear a gerencia.
- **Respuesta a Monica:** la contesta Pablo (decisión suya).
- **Lección:** un aviso automático que asevera un hecho temporal (matrícula vencida / por vencer) debe **re-verificar la fuente de verdad en el momento del envío**, no confiar en un dato cacheado que pudo quedar añejo; y si la verificación muestra otra cosa, corregir la ficha. Además: cuando hay más de un canal que manda el mismo tipo de aviso, el blindaje debe cubrirlos a TODOS o es ilusorio (el §6 encontró el segundo canal).
- **Fecha / módulo:** 2026-10-19 · motor de ofrecimientos + alarmas de vencimientos + pipeline TRAMIX · DGG-226.

## E-GG-233 · El link de reset de contraseña se "quemaba" al abrirse (escáner/webview de Yahoo) → "venció" antes de la hora; 0/7 resets OK en Yahoo (DGG-229, mig 0598 + edge + frontend)

- **Reporte / detección:** 2026-10-22. Cliente NIETO FERNANDO GABRIEL (efenieto@yahoo.com.ar): pidió reset, recibió el mail que dice "vence en 1 hora", pero al tocar "Crear nueva contraseña" —mucho antes de la hora— le saltó "el enlace no es válido o venció". Pablo: "revisá bien qué sucedió... y si fuera necesario, ajustá y resolvé".
- **Causa raíz (confirmada con logs de auth, 3 agentes):** el reset usa el recovery NATIVO de GoTrue — la edge `enviar-reset-password` hacía `generateLink({type:'recovery'})` y mandaba el `action_link` (`/auth/v1/verify?...&type=recovery`). Ese endpoint **CONSUME el token de un solo uso en el GET (al ABRIRSE el link), no al enviar la clave nueva.** Tres factores que se potencian:
  1. **Pre-visita de escáneres/webviews de correo (Yahoo es el peor):** el visor in-app de Yahoo abre el link a los ~30-90 s de entregado → quema el token antes de que el humano complete el cambio.
  2. **Sesión de recovery sólo en memoria** (`src/lib/supabase.ts` `persistSession:false`, flujo implícito por hash): si el usuario recarga, o salta del webview de Yahoo a su navegador real, se pierde la sesión → `/restablecer` cae a `sin_sesion`.
  3. **`UNIQUE(user_id, token_type)` en `auth.one_time_tokens`:** pedir el reset de nuevo **invalida el link del mail anterior** (sólo sirve el último).
  El mismo cartel **"no es válido o venció"** cubría los tres casos → el cliente lo lee como problema de tiempo cuando no lo era (el TTL de 1 h funciona bien).
- **NO era:** bug de timezone / `expires_at` (GoTrue trabaja en UTC puro, no hay cálculo de expiración en código del app) ni TTL acortado (default 3600 s, verificado). El "05:03" del reclamo era en verdad **17:03 ART** (display 12 h).
- **Sistémico (datos, últimos 30 días):** usuarios **@yahoo = 0/7 resets completados (0%)**; global **14/40 (35%) nunca derivó en un cambio real de contraseña** (`user_modified` ausente). Fernando pidió 4 veces y ninguna completó (cada pedido produjo un `login`=token consumido, nunca un `user_modified`).
- **Fix (DGG-229) — CÓDIGO de 6-8 dígitos en vez del link:** un código de texto en el cuerpo del mail NO se consume con un GET de prefetch y sobrevive recargas/saltos de webview. (Decisión de Pablo: código de 6 dígitos.)
  - **edge `enviar-reset-password`:** usa `data.properties.email_otp` (el código) en vez de `action_link`; `reset_url` ahora es `/restablecer?email=<encoded>` (sólo navegación, NO consume nada). Anti-enumeración + throttle intactos.
  - **template `password-reset` (mig 0598):** muestra `{{codigo}}` prominente + copy ameno ("un pasito extra por tu seguridad 🔒"), sin hardcodear la cantidad de dígitos (el código real es 8 acá).
  - **`/restablecer` (RestablecerPage):** nuevo paso "ingresá tu código" (email prefill + código → `verifyOtp({type:'recovery'})` → establece la sesión → form de clave). **Clave del arreglo:** verify + updateUser ocurren en la MISMA carga de página (sin recarga ni salto de webview) → la sesión en memoria sobrevive. Mantiene compat con links viejos aún en vuelo (hash type=recovery → directo al form).
  - **`perfil.ts`:** `verificarCodigoRecovery(email, codigo)` → `verifyOtp`; longitud flexible `/^\d{6,12}/` (el código es de 8 hoy, robusto si cambia `MAILER_OTP_LENGTH`).
- **§6:** code-generation verificado EN VIVO (edge → `email_queue.variables.codigo` = 8 dígitos + `reset_url` correcto, usuario QA efímero, 0 residuo). Revisión estática (edge/frontend/template/seguridad): anti-enumeración preservada; `reset_url` es sólo navegación (no consume en GET); **MFA sin regresión** (verifyOtp recovery → sesión aal1 → updateUser, idéntico al flujo viejo: resetear la clave nunca saltó el 2FA, y sigue igual); único emisor del template es la edge (0 otros consumidores). (Los 3 agentes del §6 se colgaron por saturación ambiental del disco/CPU — watchdog 600 s; la revisión se completó en-sesión + e2e en vivo.)
- **Deuda menor (documentada):** el saludo por defecto de la edge es `'Hola'` → para un user sin `administraciones.nombre` el mail dice "Hola Hola," (pre-existente, no de este chunk; los clientes reales tienen nombre). Y re-pedir el código invalida el anterior (semántica one-time de GoTrue) — mitigado por "pedí uno nuevo" en la pantalla.
- **Lección:** un link de acción de un solo uso que **se consume con el GET** es frágil ante los escáneres/prefetch de correo (Yahoo/Outlook) y ante webviews que recargan — el mismo patrón que E-GG (baja DGG-224) ya había mostrado. Para acciones sensibles por mail, **un código que el usuario tipea** (consumido sólo por una acción humana explícita) es más robusto que un link. Y un cartel de error que colapsa varias causas distintas ("venció") esconde el problema real.
- **Fecha / módulo:** 2026-10-22 · recuperación de contraseña (GoTrue recovery) · DGG-229.

## E-GG-234 · `deploy_edge_function` por MCP pisa `verify_jwt` a `true` y rompe el cron (2ª vez)

- **Síntoma potencial:** al deployar `dispatch-vencimientos` por la tool MCP de Supabase (sin pasar `verify_jwt`), la función quedó `verify_jwt=true` (v13). Con `verify_jwt=true` la **plataforma rechaza el bearer del cron** (`private.cron_bearer()` = `Bearer <CRON_SECRET>`, que NO es un JWT válido) con 401 **antes** de correr el código → el cron diario de avisos de vencimiento habría dejado de funcionar en silencio.
- **Causa raíz:** el parámetro `verify_jwt` de `deploy_edge_function` **tiene default `true`**. Omitirlo (o un deploy por CLI sin la entrada en `config.toml`) lo flipea a `true`. Es EXACTAMENTE el patrón ya visto en **DGG-224** (dispatch-emails): edges cuya auth es interna (CRON_SECRET / is_cron_token / webhook) necesitan `verify_jwt=false`, y si no está declarado se rompe al re-deployar.
- **Fix:** re-deploy con `verify_jwt:false` (v14/v15) + **declarar `[functions.dispatch-vencimientos] verify_jwt = false` en `supabase/config.toml`** (antes no estaba). Verificado en vivo: `get_edge_function` → `verify_jwt:false`; el cron (jobid 24) vuelve a matchear el check interno.
- **Lección / regla operativa:** al deployar CUALQUIER edge con auth interna por MCP, **pasar `verify_jwt:false` explícito** y confirmar que esté declarada en `config.toml`. Barrido pendiente (fuera de scope): ~20 edges con verify_jwt=false NO declaradas en config.toml (notify-vencimientos, dispatch-push, dispatch-recupero, dispatch-arca-emission, email-bounce-harvester, varios webhooks…) — mismo riesgo latente; declararlas en un chunk aparte.
- **Fecha / módulo:** 2026-10-27 · edge dispatch-vencimientos · DGG-231.

## E-GG-235 · Un vencimiento DECLARADO que nace ya vencido queda mudo en las 4 superficies (+ idempotencia frágil del catch-up)

- **Síntoma (reportado por Pablo con capturas de GG Cursos):** el cliente declaró su renovación de matrícula el 23-oct-26 (vencida hace 5 días) y **no recibió correo, ni push en la campanita, ni banner en el home**, ni la vio en "Tu agenda de avisos".
- **Causa raíz (3 huecos de lógica de DGG-231, independientes):**
  1. **Planner match-exacto sin catch-up.** `gg_vencimientos_planificar_alertas` sólo dispara el offset cuyo `(fecha_venc - offset) == hoy`. Los declarados se materializaron el 28-oct (DGG-231 activó el 27), cuando el día-0 (23-oct) y todos los offsets ≤0 ya habían pasado → ningún offset matchea hoy; el próximo es -7 (30-oct). Para fechas muy vencidas (certificado 23-ene-26) TODOS los offsets quedan en el pasado → aviso **nunca**. "No spam retroactivo" se volvió "no aviso".
  2. **`cliente_agenda_avisos` filtraba `estado='vigente'`** → ocultaba lo recién vencido (que el dispatch SÍ avisaría por -7/-21).
  3. **`cliente_portal_dashboard`** calcula el hot card de matrícula vencida sólo desde la fecha **oficial** (`matricula_rpac_vencimiento`, NULL en declarados) → el home nunca surfacea una renovación declarada vencida.
- **Fix:**
  - **mig 0602:** catch-up en el planner (offset sintético `fecha-hoy`, ventana `[fecha-max_off, fecha-min_off]`, nunca-notificado, hoy≠offset-exacto) + `cliente_agenda_avisos` incluye `'vencido'`.
  - **mig 0603:** hot card de renovación declarada en el home (voz "SEGÚN TUS DATOS", gateado por `matricula_rpac_vencimiento IS NULL` → mutuamente excluyente con el oficial).
- **Sub-hallazgo del §6 (idempotencia) — mig 0604:** el offset sintético del catch-up **cambia cada día** → la clave única del edge `dispatch_vencimientos_log(venc,offset,canal)` es nueva cada día, así que esa dedup NO protege entre días. La guarda del planner cortaba sólo con `email_cliente='ok'`; un declarado SIN email (el edge loguea `email_cliente='skipped'`) NO cortaba → el catch-up re-emitía diario y el edge re-despachaba `push_cliente` (campanita) cada día dentro de la ventana (~60d). **Fix:** la guarda corta con `resultado IN ('ok','skipped')` (email 'ok' = notificado; 'skipped' = no hay email, el push ya salió 1 vez; sólo 'error' transitorio reintenta). Verificado e2e (antes=1 / después_skipped=0).
- **§6:** 4 agentes REVISAR (A correctness del catch-up — cazó este sub-hallazgo; B sin regresión del planner/agenda — byte-equivalente a 0593; C blast del backfill — 11 avisos/10 clientes legítimos, sin push al gerente; fidelidad de 0603 — diff semántico vs 0533 idéntico salvo el bloque nuevo) + EJERCITAR e2e (catch-up aparece 1 vez, tras 'ok'/'skipped' no repite, -7 normal sigue firando, impersonación del home/agenda, dispatch real).
- **Prueba en vivo:** dispatch real → GG Cursos: email_cliente 'ok' + push_cliente 'ok' (campanita "figura vencida" con deep-link), home hot card "figura vencida", agenda muestra 30-oct/13-nov. Las 4 superficies cubiertas.
- **Lección:** una cadencia de avisos basada SÓLO en match-de-fecha-exacta deja mudo todo lo que entra al sistema fuera de sus fechas de offset (materialización tardía, dato declarado ya vencido). Hace falta un **catch-up** acotado a la ventana. Y un offset sintético variable rompe cualquier idempotencia keyed-por-offset del consumidor → la guarda debe ser por-sujeto ("¿ya se notificó?"), no por-offset. Además: toda superficie que muestre "próximos vencimientos" debe espejar el MISMO filtro de estado que el dispatch (vigente+vencido), o el cliente ve una agenda que miente sobre lo que le vamos a avisar.
- **Fecha / módulo:** 2026-10-28 · planner de vencimientos + agenda + home dashboard · DGG-233.

## E-GG-236 · La jurisdicción de la matrícula se derivaba de EN QUÉ COLUMNA estaba → todo cliente CABA computaba como PBA (2 quejas) — raíz de DGG-234

- **Reporte / detección:** 2026-10-28. (1) SANCLAUDIO (CABA, matrícula 20143): "me mandaron un mail q dice q se vence el certificado de inscripción pero recién ahora estoy matriculada… es la clienta de CABA y no tienen certificados". (2) Antes, otra clienta CABA recibió el aviso de vencimiento de matrícula rotulado "RPAC" sin tener matrícula RPAC. Pablo: diseñar el modelo multi-jurisdicción ADITIVO antes de escribir código.
- **Causa raíz (confirmada):** el concepto de jurisdicción estaba a medio hacer y era **derivado de la columna**: `administraciones.matricula_rpac` ⇒ PBA/RPAC; `matricula_rpa` ⇒ CABA/RPA. Pero `matricula_rpa` estaba **100% vacía** y las 3 matrículas CABA (SANCLAUDIO 20143, Baldonccini 18427, Avolio 20014) vivían en `matricula_rpac` con `legajo_rpac` NULL → **todos computaban PBA**. `private.gg_admin_es_rpac` keyea `matricula_rpac`/`_vencimiento` (no el legajo ni la jurisdicción), así que el gate de jurisdicción que YA existía (`NOT gg_admin_es_solo_caba`) se anulaba. La misma raíz se manifestaba en **3 consumidores**: (a) `perfil_regulatorio_calc` (v_jur por columna) → vencimientos declarados rotulados "RPAC" a CABA; (b) el **motor de ofrecimientos** (`gg_ofrecimientos_diario`/`es_solo_caba`) → ofertas PBA (certificado/renovación/curso RPAC) a CABA; (c) plantillas de email + `TIPO_LABEL` del edge `dispatch-vencimientos` + copy de push hardcodeaban "RPAC".
- **Contención provisoria (28-10, reversible, 0 código):** pausar (`pausado_at`) las 2 `renovacion_matricula_declarada` mal rotuladas de los CABA + `ofrecimientos_habilitados=false` en los 3 (verificado efectivo: el motor gatea por ese flag). Frenó la recurrencia sin tocar lógica.
- **Fix de fondo = DGG-234 (modelo multi-jurisdicción PBA/CABA/Neuquén, build por fases, "Opción B segura"):** NO se mueve la columna caliente (37 objetos DB leen `matricula_rpac` directo). PBA sigue en `administraciones.matricula_rpac*`; CABA/NEU van a la tabla hija `public.matricula_extra` (enum `jurisdiccion_matricula`, CHECK `<>'pba'`, 1 por jur); vista `v_matriculas` = columnas ∪ hija. Fases: F1 estructura · F2 primitivos · F3 gating del motor por jurisdicción POSITIVA (`es_rpac` en vez de `NOT es_solo_caba`) · F4 emails/labels/push por jurisdicción (3 plantillas: PBA RPAC / CABA RPA-curso GG / Neuquén aviso) · F5 lectores (`calc`) + write-paths (declarar/submission/confirmar rutean por jurisdicción del servicio, NO por el nombre del campo — cerró la "trampa" del form curso-actualizacion-caba que metía la matrícula en `matricula_rpac`) · F6 frontend (home/ficha CABA-aware, ocultar lo que no aplica) · F7 cutover de los 3 CABA + revertir contención. Cada fase: §6 (3-5 agentes + e2e) + 0 regresión PBA probada.
- **NO lo causó ningún arreglo reciente** (cronología: las ofertas RPAC a CABA del 10-19/oct son previas a la contención y a DGG-233; motores distintos). Era un hueco estructural de diseño desde el día 1.
- **Lección:** la jurisdicción de una matrícula es un ATRIBUTO del dato, no algo a inferir de EN QUÉ COLUMNA está guardada. Derivarla de la columna (o del nombre del campo del formulario) acopla el modelo a un detalle de almacenamiento y, cuando el dato entra "por la columna equivocada" (CABA en `matricula_rpac` porque no había otra), clasifica mal a todo un segmento en silencio, con fan-out a emails, ofertas y display. El eje debe ser explícito (`matricula_extra.jurisdiccion` / enum de 1ª clase) y el ruteo de entrada por slug/servicio.
- **Fecha / módulo:** 2026-10-28/29 · perfil regulatorio + motor de ofrecimientos + dispatch-vencimientos + portal · DGG-234.
- **Addendum (2026-10-29, prueba en vivo del cutover F7 → F6c/F6d):** la confirmación visual en el browser (rol-swap §5 sobre SANCLAUDIO) destapó 3 residuos que F6b no cubrió, capitalizados por §6-2bis(a) fan-out + (e) coherencia aviso↔display:
  - **F6c — ficha del cliente seguía con "RPAC" hardcodeado** (agenda de avisos "Renovación de tu matrícula RPAC", fila "Legajo RPAC", copy "verificamos con el registro oficial", prompt de legajo, hint de certeza) aunque el home pill/card (F6b) y los emails/push (F4b) ya rotulaban "RPA (CABA)". Era la superficie MISMA de la queja. Fix: helpers jur-aware en `fichaModel` (`matriculaLabel`/`jurisdiccionLabel`/`tieneRegistroOficial`); 0 regresión PBA por construcción.
  - **F6d #1 — editor de gerencia ciego a `matricula_extra` (R14/R15):** los 3 CABA del cutover mostraban matrícula VACÍA en `AdministracionFormDrawer` (lee columnas, no la hija) → un gerente podía re-cargarla en "Matrícula RPAC" y reclasificarlos a PBA. Fix: el campo "Matrícula RPA · CABA" lee/escribe `matricula_extra` (certeza 'declarado'); la columna legacy `matricula_rpa` queda deprecada (0 filas); guard R13 si cargan ambas jurisdicciones.
  - **F6d #2 — `tracking_cargar_otorgamiento` sin guard de jurisdicción:** escribía `matricula_rpac` para cualquier trámite categoría matricula/renovacion, sin mirar si el cliente ya era CABA → lo reclasificaría a PBA. Hueco DORMIDO (los CABA usan rpa_actualizacion) pero real. Fix mig 0616: rechaza el otorgamiento si el cliente es puramente no-PBA (tiene `matricula_extra`, sin `matricula_rpac`). Smoke R18: CABA bloqueado, PBA intacto, overloads=1.
  - **F6d #3 — botón TRAMIX (Mesa de Entradas Virtual PBA) visible a CABA** en Gestiones (TRAMIX no indexa CABA/Neuquén). Fix: gate por `fetchMiEsNoPba` (una fila de `matricula_extra`); default visible → 0 regresión PBA.
  - **Lección extra:** cuando un cutover mueve el STORE de un dato (columna→hija), hay que barrer no sólo los LECTORES (calc/dashboard/ficha) sino también los EDITORES y write-paths laterales (form de gerencia, otorgamiento) — si el editor sigue mirando el store viejo, el dato queda invisible y un operador lo "recarga" en el lugar equivocado, reabriendo el bug. R14 aplica también al editor de gerencia, no sólo al del cliente.
- **Addendum (2026-10-29, F8 — enum pleno + Neuquén):** cerrados los 2 pendientes de fondo (el contrato del calc era BINARIO 'rpac'/'rpa' → un Neuquén se rotularía "CABA"; y gerencia sólo sabía cargar CABA). Fix ADITIVO: mig 0617 agrega `jurisdiccion_code` (pba/caba/neuquen) al calc sin tocar el binario legacy (DDJJ gate + null-checks intactos); `jurNorm` lo prefiere; gerencia gana un selector CABA/Neuquén (`setMatriculaExtra(jur, nro, previa)`). mig 0618 hace `gg_admin_ficha_incompleta` jurisdicción-aware (espeja `obligacionesVisibles`) → cierra el dead-end del ofrecimiento 'perfil_incompleto' (aviso "Completá tu perfil" cuyo CTA abría una ficha sin nada por completar, porque contaba 'certificado' a un CABA que no lo ve). Verificado byte-idéntico: pba 174→0 cambios, caba 4→0 cambios.
  - **Hallazgo propio del §6 adversarial de F8 (pérdida de datos latente, CONFIRMADO):** `setMatriculaExtra` borraba en silencio la OTRA matrícula no-PBA de un cliente con CABA+Neuquén simultáneas — el drawer carga sólo la 1ª (ORDER BY jurisdiccion), y el guardado hacía `delete` de "todas las otras". Camino real a 2 filas: gerencia carga Neuquén (F8) + el mismo cliente manda el form público `curso-actualizacion-caba` (crea una fila 'caba' vía trigger, ON CONFLICT por jurisdicción, no colapsa la neuquen). **Fix:** los borrados se ACOTAN a la jurisdicción cargada/elegida (se pasa `jurisdiccionPrevia`), nunca una fila hermana invisible. 0 impacto hoy (0 Neuquén, 0 multi-fila) pero cerrado antes de habilitar Neuquén.
  - **Lección extra (2):** un servicio de escritura que "administra un dato" cuyo store (tabla hija) admite MÁS filas de las que el form muestra, no debe usar borrados de barrido (`delete all others`): tiene que acotar la mutación EXACTAMENTE al subconjunto que el form cargó/representa, o terminará destruyendo filas que el usuario nunca vio. El §6 adversarial (verificación que intenta REFUTAR y reproduce e2e) lo cazó con el caso concreto, no la lectura estática.

## E-GG-237 · El panel regulatorio de gerencia a 360px partía la fecha en vertical ("16/de/ene/de/27") — FactRow con layout horizontal fijo

- **Reporte / detección:** 2026-10-30. Pablo, mirando la captura del QA en vivo de F8 a 360px: *"esta captura muestra todo apretado los datos… con una fecha en una fila enorme. Hay que hacer la vista del celu cómoda"*.
- **Causa raíz:** `FactRow` (único consumidor: `PerfilRegulatorioPanel.tsx`) usaba `flex items-center justify-between gap-3` FIJO en todos los anchos. A 360px una etiqueta larga ("Renovación de matrícula") consume el ancho y exprime la columna derecha (fecha + chip de certeza) hasta que `formatDateShort` ("16 de ene de 27") se parte palabra-por-palabra en una columna angosta vertical → fila altísima e ilegible. NO era regresión de F8 (F8 sólo tocó el pill de jurisdicción), pero saltó en la prueba a 360 de F8.
- **Fix:** FactRow responsive — **mobile (<sm): apila** (etiqueta arriba, fecha+chip abajo) + **`whitespace-nowrap`** en la fecha (nunca se parte); **desktop (sm+): `sm:flex-row sm:items-center sm:justify-between sm:shrink-0`** = layout horizontal original idéntico. `py-2`→`py-2.5` para respirar. Capa de presentación pura, 0 lógica/datos/rutas. Verificado en el navegador interno a 360px (filas cómodas, fecha en 1 línea) y 1280px (horizontal sin regresión); tsc + build limpios.
- **Prevención:** una fila etiqueta↔valor con `justify-between` fijo y un valor no-wrappeable asume ancho de desktop; a ancho de teléfono colapsa. Patrón: apilar en mobile y `whitespace-nowrap` en los valores atómicos (fechas, montos, matrículas). Toda fila/ficha de gerencia debe probarse a 360px (método §5, browser test desktop + mobile 360).
- **Fecha / módulo:** 2026-10-30 · gerencia · `PerfilRegulatorioPanel.tsx` (FactRow).

## E-GG-238 · El certificado de acreditación se modelaba como "vencimiento" → "tu certificado vence el 05/11/2026" (falso) + 3 huecos del mecanismo de avisos declarados (DGG-234 F9)

- **Reporte / detección:** 2026-10-30. Pablo reenvía el mail que recibió **Avolio Mariana Edith** (PBA, inscripción RPAC resuelta 30/09/2026): *"Según los datos que cargaste en tu perfil, tu certificado de acreditación vence el 05/11/2026"*. Pablo: *"tu entendimiento es confuso y, por eso, el texto también lo es"*. **Regla real (dueño del negocio):** el certificado dura **30 días**; GG recuerda **cada 90 días** para tener uno vigente listo para la próxima **asamblea** → "último + 90d" es la cadencia de recordatorio, NO un vencimiento.
- **Causa raíz (y 3 huecos capitalizados por la auditoría §6, 20 hallazgos / 0 refutados):**
  1. **Certificado modelado como vencimiento.** `perfil_regulatorio_calc` computaba `proximo_certificado = ultimo + 3 meses` (certeza 'inferido') y `perfil_declarado_sync_venc` lo materializaba como `vencimiento` tipo `certificado_declarado` → el mail/push/home/agenda decían "vence el X" (falso: el cert declarado el 05/08 venció ~05/09). **Redundante** con el ofrecimiento `certificado_90`/`certificado_acreditacion` que YA da bien el recordatorio de 90 días (vivo, 127 envíos). Encima la voz "según los datos que cargaste" envolvía una fecha INFERIDA que el cliente nunca declaró (declaró el ÚLTIMO).
  2. **Re-notificación / churn (el "doble aviso").** El dedup del planner (rama declarados) y del edge keyeaba por `vencimiento_id`; `perfil_declarado_sync_venc`, ante un `v_debe` transitoriamente false, marcaba 'renovado' TODAS las filas del tipo y a la corrida siguiente re-INSERTABA con **id nuevo** (misma admin/tipo/fecha) → pizarra limpia → re-aviso. Avolio editó su ficha el 29/10 → sus 3 declarados quedaron 1 renovado + 1 vigente, y el certificado (en ventana) disparó un 2º email (28 y 30/10).
  3. **Gate de jurisdicción sólo en la UI del cliente.** El único filtro por jurisdicción para curso/DDJJ/certificado vivía en `obligacionesVisibles` (ficha del cliente). El backend (calc, materializador, RPC `perfil_regulatorio_declarar`) NO gateaba → camino alcanzable por el drawer "Anclar datos" de gerencia: un certificado anclado a un CABA (o curso/DDJJ a un Neuquén) se materializaba y avisaba con copy PBA. Latente (0 datos) pero real con la capa F8.
  4. **Fuga en el HOME + hueco inverso DDJJ CABA.** `cliente_portal_dashboard` listaba los declarados bajo "Próximos vencimientos" con el **enum crudo** (`certificado_declarado`) + la **descripción interna** de gerencia filtrada al cliente (afecta ~11 PBA). Y la DDJJ de CABA: la ficha la prometía pero el calc sólo la inferia para PBA (31/03) → nunca se avisaba.
- **Fix = DGG-234 F9 (mig 0619, decisiones de Pablo):** **(A)** el certificado deja de ser vencimiento — se saca del materializador, se retiran los 17 `certificado_declarado` vivos (→'renovado'), `proximo_certificado` queda informativo y sólo PBA; el recordatorio lo sigue dando `certificado_90`; front lo saca de "próximas obligaciones" (ficha + panel gerencia). **(B)** dedup del planner por **(administracion_id, tipo, fecha_vencimiento)** + el materializador es id-ESTABLE (UPDATE in-place al cambiar la fecha; retiro sólo por razón POSITIVA: no-aplica-por-jur / oficial / opt-out). **(C)** gate de jurisdicción en el backend (calc + sync `aplica_jur` + RPC declarar): certificado={pba}, curso/ddjj={pba,caba}, renovación/consultoría universales; drawer de gerencia jur-aware. **(D)** dashboard excluye `origen='declarado'` del card + front nunca renderiza `descripcion` cruda; **DDJJ de CABA** inferida 30/11 (DGDyPC Disp. 2615/DGDYPC/26 art.3, regla de Pablo).
- **Verificado:** §6 workflow (3 auditores + verificación adversarial); e2e sintético (BEGIN/DO RAISE EXCEPTION, 0 residuo): Neuquén materializa SÓLO renovación; CABA materializa renovación+DDJJ@30/11+curso, SIN certificado; churn 2ª corrida 1/1 (id estable). R16 overloads=0, tsc+build limpios. **Nota + cierre:** los 3 CABA reales habían marcado ellos mismos DDJJ "No me corresponde" (opt-out vía portal, 29/10, prob. porque la ficha vieja mostraba la DDJJ sin avisar nunca). **Pablo pidió limpiarlo** → op de datos (30/10): `no_requiere - 'ddjj'` en los 3 (preservando sus otros opt-outs) + re-materialización → los 3 tienen `ddjj_anual_declarada@30/11` y reciben el aviso en la próxima corrida del cron. Snapshot previo documentado (reversible).
- **Prevención:** no modelar como "vencimiento" (fecha + "vence el X") algo que es una **cadencia de recordatorio**; nunca envolver una fecha 'inferido' con "según los datos que cargaste"; el dedup de una obligación recurrente va por (sujeto, tipo, fecha), no por el id efímero de la fila; el gate de aplicabilidad por jurisdicción va en el **backend** (productor), no sólo en la UI.
- **Fecha / módulo:** 2026-10-30 · perfil regulatorio / avisos declarados + portal + gerencia · DGG-234 F9 · mig 0619.

## E-GG-239 · Redeploy del edge por MCP flipeó `verify_jwt=false → true` → la cron murió con 401 en el gateway
- **Síntoma:** al deployar `tramix-prospectos` (parser nuevo DGG-221) con `deploy_edge_function` del MCP de Supabase, el response trajo `verify_jwt: true`. La invocación de la cron (`net.http_post` + `private.cron_bearer()`) empezó a responder **401 `UNAUTHORIZED_INVALID_JWT_FORMAT`** — el gateway rechazaba ANTES de ejecutar la función.
- **Causa raíz:** `deploy_edge_function` por MCP **no lee `supabase/config.toml`** (sólo el CLI lo hace). `config.toml` declara `[functions.tramix-prospectos] verify_jwt = false` a propósito (auth interna por `is_cron_token`, el token NO es un JWT). El deploy por MCP, al no recibir el flag, lo dejó en el **default `true`** → el gateway exige un JWT válido y `cron_bearer()` (cron_secret) no lo es. Exactamente el modo de falla ya capitalizado en DGG-113/DGG-224 para `dispatch-emails`.
- **Fix:** redeploy inmediato con `verify_jwt: false` explícito en la llamada MCP (version 3; `ezbr_sha256` idéntico a la v2 → sólo cambió el flag, el bundle es el mismo). El código de la función nunca llegó a correr en la v2 (gateway rechazó), así que **0 corrupción de datos**; la fila en cola quedó `pendiente` intacta. Re-disparo → scrape OK.
- **Prevención:** al deployar un edge `verify_jwt=false` por el MCP (no por CLI), **pasar `verify_jwt: false` SIEMPRE en la llamada** — el MCP ignora `config.toml`. Chequeo de cierre: el response del deploy debe decir `verify_jwt: false` para toda función auth-interna (tramix-*, dispatch-emails, email-baja, alta-cliente-portal, gmail-pubsub-webhook). Si dice `true`, la cron/caller se rompe con 401.
- **Fecha / módulo:** 2026-10-30 · edge tramix-prospectos · DGG-221 · gateway/verify_jwt.

## E-GG-240 · Prospectos marcados "vencida" con dato stale → mail "tu matrícula venció" a quien ya está al día (mala primera imagen)
- **Síntoma:** Susana Sencar (captación en frío) recibió el mail FUNDPLATA "VOLVER A ESTAR EN REGLA" y respondió *"mi matrícula vence el 13 enero 2027"* (o sea, NO está vencida). Pablo: *"es algo que tiene margen de error… recibí como 3 o 4… es una mala primera imagen nuestra."*
- **Causa raíz (NO es bug de parser — el parser y la regla «última renovación INSCRIPTO + 12m» son correctos, confirmado por Pablo):** **staleness de dato.** El padrón se scrapeó de TRAMIX una sola vez (~12/10/2026). Entre ese scrape y el envío, muchos matriculados renovaron (su renovación pasó a INSCRIPTO → vencimiento +12m) o **empezaron a renovar** (RENOVACION · INICIADO, aún no otorgada). El motor seguía con el `matricula_vencimiento` viejo → los clasificaba `vencida` y les mandaba el mail de regularizar. Validado en vivo al re-scrapear: el PRIMER vencido re-verificado (Porreca M. J., legajo 274196) devolvió `ultima_renovacion 2026-08-11 → vence 2027-08-11` = **NO vencida**; el dato guardado estaba viejo.
- **Fix (DGG-221, migs 0620/0621 + edge v3):** (1) **"vencida pero en trámite"** — el parser detecta una RENOVACION más nueva que la última INSCRIPTO aún EN PROCESO (`renovacion_en_tramite`, rollup `prospectos.en_tramite`); el motor NO le manda el mail de regularizar (gate `AND NOT n.en_tramite` en `venc_pending`) pero lo deja en el universo de bondades (marketing). (2) **cron de revisita** `prospectos-revisita-en-tramite` (1 y 16 de cada mes) re-encola los en_tramite al goteo para actualizar su fecha cuando la renovación pase a INSCRIPTO. (3) **PAUSA + re-verificación total (Pablo):** motor doblemente pausado (flag `prospectos_campanas_activo=false` + cron `prospectos-campanas-tick` inactivo) + sentinel `prospectos_reverify_en_curso=true`; **los 1502 legajos vencidos re-encolados** al goteo (1/min, ~25 h). El **watcher** `prospectos-reverify-watcher` (cada 30 min) reanuda TAL CUAL (flag + cron ON) sólo cuando la cola drena por completo, y avisa a gerencia.
- **Prevención:** un dato inferido de un scrape tiene vida útil — para captación en frío donde un dato equivocado daña la imagen, **re-verificar el universo de riesgo (vencidos) antes de enviar** y mantener una revisita periódica; el estado "en trámite" distingue "vencido y ocioso" de "vencido pero ya renovando" (a este último no hay nada que ofrecerle). Verificar el caso REPORTADO en su propia silla (§6 2-bis·d): el primer re-scrape ya desmintió un "vencido".
- **Fecha / módulo:** 2026-10-30 · captación prospectos / motor + TRAMIX · DGG-221 · migs 0620/0621.
- **Impacto MEDIDO (addendum 2026-10-31, re-verify 89% drenado — 1331/1502):** de los legajos que el dato viejo daba por `vencida` (≈100% del pool, confirmado contra las 170 pendientes que conservan el dato del 12-13/10: 169/170 vencida), el dato fresco revela que **sólo el 69,2 % (921) sigue vencida de verdad**. El resto NO debía recibir el mail: **21,4 % (285) en trámite** (ya renovando), **8,7 % (116) vigente/falsa-vencida** (al día, algunos con vigencia hasta 2027), **0,7 % (9) baja/sin matrícula**. **Total erróneo: 30,8 % (410/1331) — casi 1 de cada 3.** Daño ya hecho antes de pausar: de 497 mails de vencimiento ya enviados, **117 (23,5 %) fueron a mal clasificados** (77 en trámite, **41 a personas al día**, 1 baja). O sea la pausa+re-verify no fue preventiva teórica: ya había 41 administradores impecables que recibieron "se te venció". **Conclusión operativa:** para captación en frío sobre dato inferido-de-scrape, el universo de riesgo tiene ~30 % de ruido a las ~3 semanas del scrape → re-verificar SIEMPRE antes de reanudar, no sólo la primera vez.
- **Extensión (mig 0624, 2026-10-31):** la re-verificación se amplió a los segmentos de CURSO (`curso_reno_30` ≤30d + `curso_31_90` 31-90d, 339 parents / 357 hijos re-encolados) — mismo dato stale, mismas plantillas de vencimiento (`captacion-curso-reno`/`captacion-curso-3190`), mismo gate en_tramite (verificado e2e). El watcher mantiene el motor pausado hasta que TAMBIÉN drenen estos.

## E-GG-241 · "Listo para cerrar" de cursos: email/banner y agente de cierre usaban consignas de plazo DISTINTAS (+ el agente ignoraba egresados ya vencidos)
- **Síntoma (Pablo, 30/10):** el "Resumen de agentes · Cierre de trámites" reportó que **ningún** curso cumplía condiciones (0 cerrables, "18 esperando cert +30d", "44 cursando"), pero el email "🎓 Listo para cerrar · <alumno>" (Espindola, Paz Patricia, Poggio) **y** el banner del dashboard de gerencia SÍ mostraban alumnos listos. Confuso: una superficie dice "listo", la otra "nada que hacer".
- **Causa raíz (dos divergencias):** tres superficies con criterios distintos. (1) **Email** (trigger `trg_matricula_completada_avisa_fn`, DGG-147) y **banner** (`dashboard_listo_para_cerrar`, DGG-148) disparaban al **EGRESAR** (matrícula `completada` sin vigencia, o `vencida`) — SIN esperar el certificado +30 días. El **agente** (`private.agente_cierre_detectar`, DGG-222/228) exige egresó + **certificado no revocado +30 días**. → el email/banner se adelantaban ~30 días. (2) **Punto ciego**: el agente sólo miraba matrículas `estado='completada'`; cuando una egresada envejece a `vencida` (se le pasó `vigencia_hasta`) el agente la reclasificaba como "cursando" → **nunca la cerraba solo** (quedaba para cierre manual). Caso: los 3 nombrados egresaron, cert emitido ~29-30/sep, `vigencia_hasta`=29/10 → justo cuando el cert cumplía +30d la matrícula flipeó a `vencida` y el agente los perdió; Pablo tuvo que cerrarlos a mano.
- **Fix (DGG-235, mig 0626):** un **predicado COMPARTIDO** `private.curso_cert_mas30(matricula_id)` (certificado no revocado +30 días, descargado o emitido) usado por las TRES superficies = una sola fuente de verdad, para no re-divergir. `egresado = matrícula IN ('completada','vencida')` en el agente (fix del punto ciego; en prod las 34 vencida tienen TODAS cert = egresaron). Banner y trigger del email gateados al mismo helper (el email ya no dispara al egresar, sólo cuando el cert tiene +30d).
- **Verificación:** e2e en vivo — el detector pasó de 0 → **2 cursos cerrables** (Losarcos Silvina, Paez Dora: egresaron-vencidos con cert+30d que antes quedaban "cursando"); el banner ahora muestra EXACTAMENTE esos 2 (consistente con el agente); los 17 `espera_cert` (cert<30d) ya no aparecen en el banner. principal=2/jurídica=0 intactos (sin daño colateral). e2e de umbral BEGIN/ROLLBACK: backdatear el cert a +31d mueve helper+agente juntos. R16=0.
- **Prevención:** cuando 2+ superficies muestran "lo mismo" (un aviso, un banner, un reporte), el criterio debe vivir en UN predicado compartido, no replicado. Si una regla de negocio se endurece (acá: egreso → egreso+cert+30d en DGG-222/228) hay que barrer TODOS los lectores de esa condición (§6 2-bis·a/e). Un estado terminal nuevo (`vencida`) debe sumarse a TODA condición que antes sólo miraba el estado previo (`completada`).
- **Fecha / módulo:** 2026-10-31 · cierre de trámites / campus cursos · DGG-235 · mig 0626.
- **Addendum (auditoría transversal §6 sobre 0626 → mig 0627):** la doble auditoría (3 agentes + EJERCITAR) confirmó banner+agente bien unificados pero destapó **3 secuelas**, 2 introducidas por 0626: **(1 · media) el email "🎓 Listo para cerrar" quedó MUDO** — el trigger `trg_matricula_completada_avisa` se evaluaba sólo en la transición de estado pero el umbral +30d se cruza DESPUÉS sin ningún evento (`vigencia = egreso + ~30d ≈ el gate`), así que nunca disparaba (0/54). **Lección capitalizada:** gatear un trigger de transición de estado con una condición TEMPORAL que se cumple después lo vuelve inalcanzable; un aviso cuya condición es "umbral de tiempo" debe ser NIVEL-disparado (cron por query), no evento-disparado. Fix (decisión de Pablo: restaurarlo): cron diario `gg-cursos-avisar-listo-cerrar` que selecciona por el MISMO predicado del banner con dedupe `curso_matriculas.cierre_avisado_at` (+ backfill de los ya avisados); trigger viejo retirado. **(3 · menor) `dashboard_listo_para_cerrar.listo_desde`** usaba `updated_at` → al pasar la elegibilidad de evento→tiempo quedaba desacoplado del momento real → el dismiss del banner podía ocultar permanentemente una fila recién lista. Fix: `listo_desde = GREATEST(updated_at, cert_eff+30d)`. **(4 · menor, pre-existente expuesto) `tracking_cerrar_auto`** cerraba sin guard de idempotencia → dos corridas solapadas del agente doble-cerraban (línea visible + push duplicados). Fix: `UPDATE … WHERE estado NOT IN ('cerrado','anulado')` + `IF NOT FOUND THEN RETURN`. Todo verificado e2e (BEGIN/ROLLBACK): cron encola+re-marca, idempotencia +1 línea/no-op, banner devuelve el set correcto. (El asistente manual de `TrackingDetailPage` queda a propósito más permisivo —cierre manual a criterio del gerente— sólo se corrigió el comentario "espejo exacto" que quedó falso, R15.) · mig 0627.

## E-GG-242 · Captación PBA: un email mal formado se re-encolaba en cada tick y consumía cupos del cap
- **Síntoma (investigando el "¿por qué no llega a 50/día?" de Pablo):** el motor de captación parecía no llegar al cap y `captacion-vencida` no ENTREGABA desde el 28/10. Al mirar fino: de los 50 encolados del 01/11, 17 fallaban (`Gmail 400 "Invalid To header"`) y los 17 eran el **MISMO** prospecto (Vaccaro, email literal "no tiene mail") re-encolado 17 veces en el día; 106 fallos acumulados = prácticamente 1 solo registro.
- **Causa raíz:** la compuerta de cola de `prospectos_campana_tick` excluía sólo filas con `enviado_at IS NULL` (pendientes). Una fila FALLIDA queda con `enviado_at` seteado + `status='failed'`, así que NO la frenaba; y un envío fallido NO escribe `prospecto_mails`, con lo cual tampoco aplicaba la gracia de 30d por esa vía. → el prospecto con email inválido quedaba re-elegible en CADA tick, quemando un cupo del cap por intento. Con el tick recién acelerado a `*/10` serían hasta 144 cupos/día desperdiciados por un registro.
- **Fix (DGG-221, mig 0628):** (a) la compuerta de cola excluye CUALQUIER fila de `email_queue` del prospecto en la ventana de gracia (sent/pending/failed) → un fallo frena el reintento 30 días (≈1 intento/mes, no 144/día). (b) Saneo general: emails estructuralmente inválidos del padrón → sentinel `@padron.invalid` (que el motor ya excluye), original preservado en `observaciones`. 3 neutralizados ("no tiene mail" = sin recupero; "administracion salgado@gmail.com" y "econtabledelsero@fibertel.coma.r" = typo recuperable → quedan para que Pablo confirme el email correcto).
- **Verificación:** re-fetch de la función (condición vieja `enviado_at IS NULL` ausente, nueva compuerta presente); 0 inválidos restantes; §6 e2e BEGIN/ROLLBACK: insertar un envío fallido sintético a un prospecto elegible lo pasa de elegible→excluido (`t`/`f`). 0 fallos en cualquier otra superficie (clientes/trámites/etc. en 30d).
- **Prevención:** una compuerta "no re-enviar" debe mirar el INTENTO (cualquier fila de cola), no sólo los no-enviados; los hard-fails de header deben sacar la dirección del pool de envío. Al ACELERAR un productor (tick `*/20`→`*/10`), revisar primero qué desperdicia cupos aguas abajo.
- **Fecha / módulo:** 2026-11-01 · captación PBA / motor de campañas · DGG-221 · mig 0628.
- **Addendum (§6 fan-out, H1 → mig 0629):** la auditoría transversal §6 detectó que el fix de 0628 se aplicó SÓLO al tick automático y NO a los dos consumidores manuales que comparten la misma compuerta: `prospectos_enviar_campana` (gerente dispara a mano) y `prospectos_preview_campana` (cuenta "elegibles"). Ambos seguían con `q.enviado_at IS NULL` → un gerente podía re-encolar a mano una dirección fallida y el preview sobrecontaba. Es la lección §6 2-bis·a: al cambiar una condición en UN consumidor hay que barrer TODOS. Fix mig 0629: misma eliminación de `enviado_at IS NULL` en ambos (CREATE OR REPLACE, R16 ok, grants preservados). Verificado: ambos gates viejos = 0, R16 = 0 overloads. Daño real acotado (manual, is_staff-gated).

## E-GG-243 · `v_matriculas` era SECURITY DEFINER + SELECT a anon → exponía matrículas de TODAS las administraciones
- **Síntoma (advisor de seguridad de Supabase, hallado sanando deudas R6):** 1 ERROR `security_definer_view` sobre `public.v_matriculas`.
- **Causa raíz:** la vista (creada en mig 0605, dgg234 multijurisdicción; resume matrícula PBA de `administraciones` + jurisdicciones de `matricula_extra`, ambas con RLS) se definió **sin `security_invoker`**, por lo que corría con privilegios del owner (postgres) y **bypasseaba la RLS** de las tablas base. Combinado con el SELECT por defecto a `anon`/`authenticated`, el endpoint REST `/rest/v1/v_matriculas` devolvía `matricula_nro`, `legajo` y `vencimiento` de **todas** las administraciones a cualquier portador de la anon key → **fuga de tenancy (regla 12 / R12)**. La vista **no tiene consumidores en la app** (sólo figura en los types generados), así que la exposición era por el endpoint REST, no por una pantalla.
- **Fix (DGG-237, mig 0630):** `ALTER VIEW public.v_matriculas SET (security_invoker = true)` (la RLS del invocador aplica: gerente=staff ve todo, cliente ve su administración, anon no ve nada) + `REVOKE ALL … FROM anon` + quitar los write-grants espurios de `authenticated` (queda sólo SELECT, ya acotado por RLS). Sin consumidores → riesgo funcional nulo.
- **Verificación (§6 catálogo + ejercitar):** `reloptions = security_invoker=true`; `has_table_privilege(anon,…,SELECT)=false`, `(authenticated,…,SELECT)=true`, `(authenticated,…,UPDATE)=false`; advisor ERROR count = **0** (`security_definer_view` desaparecido); ejercitar en vivo `SET LOCAL role anon; select … v_matriculas` → `insufficient_privilege` (bloqueado).
- **Prevención:** toda `CREATE VIEW` sobre tablas con RLS debe llevar `security_invoker = true` (ya es canon: migs 0005a, audit_0001, 0194, 0258) — fácil de olvidar en una vista "helper" que nadie consume todavía pero queda expuesta en REST a anon. Smoke de cierre cuando un chunk crea/toca vistas: listar vistas en `public` sin `security_invoker=true` que tengan grant SELECT a `anon`/`authenticated`.
- **Fecha / módulo:** 2026-11-02 · seguridad / tenancy · DGG-237 · mig 0630.

## E-GG-244 · El deep-link del mail de engagement se perdía para el cliente deslogueado + 2 huecos que la §6 y la prueba en vivo destaparon
- **Síntoma (2a):** un cliente **deslogueado** que abría el CTA del mail de engagement (`…/portal/perfil?origen=engagement` para el bucket "activar", `…/portal?origen=engagement` para "ambas"/"instalar") perdía la ruta Y la query: el guard lo rebotaba a `/ingresar` sin memoria y el login terminaba en `/portal` (home por rol), nunca en la tarjeta de push. El mecanismo DGG-236/232 quedaba sin aterrizar para el público deslogueado.
- **Causa raíz:** `Protected` (`src/App.tsx`) hacía `<Navigate to="/ingresar" replace />` sin preservar el destino, y `LoginPage` navegaba a `'/'` tras autenticar. El destino intentado se perdía.
- **Fix 2a:** `Protected` guarda `state={{ from: location }}`; `LoginPage.postLoginTarget()` restaura `pathname+search+hash` tras login **y** MFA, validado como ruta interna (anti open-redirect: rechaza `//`, `/\`, control-chars, `/ingresar`). Fallback adicional: `CaptureEngagementIntent` (montado bajo el router) persiste el `?origen=engagement` en `sessionStorage` apenas carga la URL, para flujos de login no-directos (reload de `/ingresar`, re-nav manual).
- **Hallazgo §6 A#1 (CRÍTICO — lo introducía el propio fix):** al mandar el deep-link DIRECTO a una ruta `Protected`, `Protected` NO replicaba la gracia "hay `session` válida pero el profile todavía hidrata" que sí tiene `RoleHomeOrLanding`. Tras `signInWithPassword`, `loadProfile` corre async (red) mientras `getAuthAal()` (decode local del JWT) resuelve instantáneo → `navigate(destino)` dispara con `user===null` y `loading===false` → `Protected` rebotaba de nuevo a `/ingresar` y **dejaba al usuario VARADO con sesión activa** (login no-MFA). El viejo `navigate('/')` lo ocultaba porque `/` (RoleHomeOrLanding) SÍ tolera ese hueco. **Fix:** `Protected` muestra `BrandLoaderScreen` mientras `session && !user && !profileMissing/Failed/Revocado`, igual que `RoleHomeOrLanding`.
- **Hallazgo prueba-en-vivo (cold load):** el highlight/scroll a la tarjeta de push de `PerfilNotificacionesPush` (DGG-237) NO disparaba en **carga fría** (cliente ya logueado que abre el deep-link y la página bootea de cero) — sí en navegación SPA warm tras login. Los timers fijos 300/1100ms desde el montaje corrían antes de que el contenido async de arriba (ficha, sesiones) asentara el layout. **Fix:** glow inmediato (fuera del timer) + re-scrolls escalonados (100/500/1100/2000/3000ms) + el efecto RE-CORRE cuando `soportado`/`activas` resuelven tras `refresh()` (ahí la tarjeta toma su altura final). Mismo refuerzo escalonado en el bloque de engagement de `PortalHome`.
- **Verificación en vivo (prod, cliente QA administrador efímero por SQL, aislado en el browser interno):** (1) deslogueado → `/ingresar` con `history.state.usr.from` = `{/portal/perfil, ?origen=engagement}` y `sessionStorage['gg.engagement.from']` poblado, para AMBOS buckets; (2) login real → aterriza en `/portal/perfil?origen=engagement` (A#1 ok: NO varado, NO `/portal` home); (3) cold load con bundle nuevo: glow ON a 251ms + scroll a la tarjeta (`scrollY=728`, tarjeta en vista) — antes ambos rotos (glow false + scrollY 0); (4) consola de `/portal/perfil` limpia; mobile 375 sin overflow. QA borrado sin rastro (0 filas), GG Cursos intacto, perfil de Pablo jamás tocado.
- **Prevención:** (a) todo redirect a login preserva el destino (`from`); (b) todo guard de rol replica la gracia "session presente, profile hidratando" o rebota a un destino que la tenga; (c) todo scroll/highlight disparado tras navegación se re-ejecuta cuando los datos async asientan el layout (dep de estado de datos), nunca con timers fijos desde el montaje. Gotcha operativo: el **service worker** sirve el bundle viejo tras deploy — bustear SW+caches antes de testear carga fría (reference_pwa_service_worker_cache).
- **Fecha / módulo:** 2026-11-02 · auth / routing / portal · DGG-238 · `src/App.tsx`, `src/modules/auth/pages/LoginPage.tsx`, `src/modules/auth/pages/PerfilPage.tsx`, `src/modules/portal/pages/PortalHome.tsx`.

## E-GG-245 · El copy de modalidad del Curso de Actualización RPAC se desincronizó entre superficies al reemplazar el popup
- **Síntoma (hallado probando en vivo el formulario desde el popup, DGG-239):** al clickear "Inscribirme" en el popup nuevo, la página del formulario mostraba de subtítulo *"Modalidad **presencial**, virtual en vivo o asincrónica."* — FALSO (no hay instancia presencial) e incoherente con el popup, que ya decía bien *"a distancia, de modalidad mixta: 4 asignaturas asincrónicas a tu ritmo + 2 sincrónicas en vivo, con material inédito y manuales teórico-prácticos exclusivos"*.
- **Causa raíz:** DGG-239 corrigió el copy del POPUP pero no barrió las OTRAS superficies que describen el MISMO curso (lección §6 2-bis·a fan-out de consumidores + 2-bis·e coherencia aviso↔display). 5 superficies describen el curso; 4 estaban desalineadas: (1) `formularios.descripcion` (subtítulo del form público + card del portal `PortalNuevoServicioPage` + lista admin), (2) `servicios.descripcion` (detalle de servicio en gerencia + búsqueda), (3) card de la sección "Cursos" del landing (hardcoded `LandingPage.tsx:89`), (4) ítem de la "trayectoria educativa" del landing (hardcoded `LandingPage.tsx:778`). El popup era la única correcta.
- **Fix (DGG-239, mig 0636 + `LandingPage.tsx`):** alineadas las 4 a la composición correcta confirmada por Pablo (4 asignaturas asincrónicas + 2 sincrónicas EN VIVO + material/manuales exclusivos, modalidad mixta a distancia, para renovar la matrícula RPAC). El Curso de Actualización RPA (CABA) es OTRO curso (100% asincrónico, entidad Gestar) → su copy es correcto, NO se tocó.
- **Verificación:** fan-out exhaustivo con grep (readers de `formularios.descripcion`/`servicios.descripcion` + mentions hardcodeadas) + barrido de `email_templates` y `cursos` de campus por copy obsoleto (0 matches); DB post-update releída (ambas filas correctas); build limpio; prueba en vivo en prod (popup→form, desktop + mobile 360px).
- **Prevención:** al cambiar el copy de un concepto que vive en N superficies (un curso, un servicio, un estado), barrer TODAS en el mismo chunk — productor correcto ≠ cobertura. Para "curso/servicio" la lista canónica es: popup, `formularios.descripcion`, `servicios.descripcion`, cards hardcodeadas del landing (cursos + trayectoria), `cursos.descripcion` del campus (si aplica), `email_templates`.
- **Fecha / módulo:** 2026-11-02 · landing / formularios públicos / copy · DGG-239 · mig 0636, `src/modules/public/pages/LandingPage.tsx`.

## E-GG-246 · Export/digest de encuestas (DGG-240): CORS faltante en el edge (lo capturó la prueba en vivo) + 3 críticos de pérdida silenciosa (los capturó la §6)
- **Síntoma (prueba en vivo):** en prod, "Enviar ahora" y los botones Exportar PDF/Excel no hacían nada visible; no commiteaba ni descargaba. Los logs del edge mostraban `OPTIONS | 405`.
- **Causa raíz (CORS):** `supabase.functions.invoke` desde el browser (cross-origin `www.gestionglobal.ar` → `*.supabase.co`, con headers Authorization/apikey/content-type) dispara un **preflight CORS `OPTIONS`**; el edge no lo manejaba (caía en `if method!=='POST' → 405`, sin headers CORS) → el browser bloqueaba el POST real. El `curl`/cron NO hace preflight → por eso el EJERCITAR e2e y las pruebas por curl pasaban: **un build limpio + EJERCITAR en BD jamás ven este bug; sólo la prueba en vivo en el browser lo destapa** (reafirma el método de cierre §5). Fix: const `CORS` (Allow-Origin/Methods/Headers) + `if (req.method==='OPTIONS') return new Response('ok',{headers:CORS})` + headers CORS en todas las respuestas `json()` (edge v4, patrón idéntico a `send-certificado-email`).
- **3 críticos de pérdida silenciosa (los capturó la doble auditoría §6, 3 agentes REVISAR + EJERCITAR, ANTES del merge):**
  1. **El reloj avanzaba sin entrega garantizada.** `encuesta_cm_commit` adelantaba `cubierto_hasta`/`ultimo_envio_at` también en `sin_destinatarios` y cuando el adjunto combinado superaba el cap de ~7MB de `dispatch-emails` (que omite el adjunto EN SILENCIO y manda el mail igual). Resultado: la ventana de respuestas quedaba "cubierta" y nunca volvía a un digest futuro → **histórico perdido, mudo** (peor caso: el primer disparo con `desde=NULL` = backfill total). Fix (mig 0638): el reloj avanza **sólo** con `overall IN ('ok','sin_novedad')`; el edge mide el combinado y, si se acerca al cap, llama commit con `p_error` → overall `error`, no encola, no avanza. + idempotencia optimista (`FOR UPDATE` + `cubierto_hasta IS NOT DISTINCT FROM p_desde` → `ya_procesado`) para que cron y "Enviar ahora" simultáneos no dupliquen el envío.
  2. **`sani()` dejaba pasar U+007F y U+0080–U+009F** (DEL + controles C1), que WinAnsi/CP1252 NO codifica → `pdf-lib` tira en `drawText`/`widthOfTextAtSize` ante un comentario con esos chars (paste de Word/PDF) → en digest, `buildPdf` throw → 500 → no llega al commit → **el cron reintenta a diario y el digest queda congelado para siempre sobre ese dato**, sin alerta. Fix: `sani()` acota a `(c>=32&&c<=126)||(c>=160&&c<=255)` (+ tab/newline), descarta 127–159 como ya descartaba >255 (emojis).
  3. **Guards de UI sobre el input sin guardar.** El toggle/"Enviar ahora" miraban `emailsInput` (texto en pantalla), no lo guardado en `config_global` → se podía activar con emails tipeados pero no guardados → `activo=true` con `emails=''` → `sin_destinatarios` + (pre-fix #1) reloj avanzado → backlog perdido. Fix: guards sobre `estado.emails`/`emailsDirty`; `load({keepEmails})` no pisa lo tipeado; `.select()` verifica que el UPDATE tocó la fila.
- **Verificación:** EJERCITAR 0638 en rollback (dedup/validación de emails, idempotencia `ya_procesado`, no-avanza en sin_destinatarios/error, R16=0); prueba en vivo post-CORS en prod (disparo real: run ok 3/65/22, 2 mails `sent` con 2 adjuntos c/u, export PDF 200, mobile 375 sin overflow).
- **Prevención:** (a) todo edge invocado desde el browser necesita manejo de `OPTIONS`/CORS — probarlo SIEMPRE en vivo en el browser, no sólo por curl. (b) **nunca avanzar un reloj/cursor de cobertura sin confirmar la entrega**; el productor que "deja listo" no garantiza que el lector (dispatch, con su cap silencioso) entregue. (c) `pdf-lib` + StandardFonts = WinAnsi: sanear a Latin-1 estricto. (d) los guards de un formulario deben mirar el estado PERSISTIDO, no el input en pantalla.
- **Fecha / módulo:** 2026-11-03 · encuestas / edge `encuesta-export` / digest al CM · DGG-240 · migs 0637/0638, `supabase/functions/encuesta-export/index.ts`.

## E-GG-247 · "La voz de los alumnos" en la landing (DGG-241): XSS almacenado vía JSON-LD + 4 lecciones §6 capitalizadas
- **Síntoma (hallado por la §6, ANTES del merge):** un comentario de alumno con `</script>` en su texto rompía el bloque `<script type="application/ld+json">` de SEO de la landing pública y ejecutaba HTML arbitrario para cualquier visitante anónimo.
- **Causa raíz (XSS almacenado):** el JSON-LD se inyectaba con `dangerouslySetInnerHTML={{__html: JSON.stringify(jsonLd)}}`. `JSON.stringify` escapa `"` y `\` pero **NO** `<`, `>` ni `/`, así que `</script>` dentro de `reviewBody` (= `testimonio_comentario`, texto del alumno) cerraba el tag y lo que seguía se parseaba como HTML. La card se publica con **un clic en "Agregar"** del pool, sin paso obligatorio de edición → el payload llega a prod. El `<blockquote>{comentario}</blockquote>` visible está OK (React escapa texto); el agujero era SÓLO el script JSON-LD. **Fix:** `JSON.stringify(jsonLd).replace(/</g,'<').replace(/>/g,'>').replace(/&/g,'&')` (verificado: un `</script>` sondeado queda neutralizado). Lección: **todo `dangerouslySetInnerHTML` con `JSON.stringify` dentro de un `<script>` necesita escapar `< > &`** — `JSON.stringify` no alcanza.
- **4 lecciones §6 (fixeadas en mig 0640):**
  1. **Un RPC público anon debe RETENER los datos cuando la sección está apagada**, no confiar en que el front no renderice. `landing_opiniones_publicas` devolvía `cards`+`metricas`+`agg` a anon aun con `activa=false` (sólo marcaba `activa:false`); "apagar" la sección seguía sirviendo los datos por el cable. Fix: `IF NOT activa THEN RETURN vacío`.
  2. **Un trigger de notificación en un camino crítico de usuario debe ser best-effort.** El aviso de +20 corría en el submit de la encuesta del alumno (AFTER INSERT) + escribía en `email_queue`/`config_global`; cualquier error futuro ahí rollbackeaba la respuesta del alumno. Fix: `BEGIN … EXCEPTION WHEN OTHERS THEN RETURN NEW; END` — el aviso nunca tumba el dato del alumno. + `FOR UPDATE` del singleton (sin doble aviso) + resync del contador.
  3. **Una sola definición de "publicable" en todo el chunk** (coherencia aviso↔display, §6 2-bis-e). El aviso "+20" y la métrica contaban `WHERE permite_publicar` SIN comentario, pero el pool accionable exige comentario → el gerente recibía "hay 42 publicables" y veía un pool mucho menor. Fix: trigger + métrica cuentan `AND btrim(testimonio_comentario)<>''` (= el pool).
  4. **Métrica en vivo sin datos = "—", no "0.0".** `avg()`→NULL→`to_char(COALESCE(…,0))`→"0.0/5" mostraba una calificación demoledora falsa en la web cuando en realidad no había respuestas de ese tipo. Fix: `CASE WHEN avg IS NULL THEN '—'`. (+ `ratingCount` SEO = respuestas que realmente puntuaron, no `count(*)` total → schema.org coherente.)
- **Verificación:** EJERCITAR 0640 en rollback (métricas/agg, gate de activa corta datos, dup→ok:false) + prueba en vivo de la landing en el preview local (sección + XSS neutralizado + JSON-LD válido + sin overflow). El manager de gerencia se prueba en vivo en Vercel post-push.
- **Decisiones de producto zanjadas (no en el aire, §5):** nombre publicado = `testimonio_nombre || full_name` (el `permite_publicar` consiente el nombre per def. DGG-240; gerencia puede acortarlo editando la card); agregados sobre el universo COMPLETO de respuestas (incl. no publicables) = R19 + intención de Pablo ("el resto lo usamos como volumen estadístico sin mencionarlos").
- **Fecha / módulo:** 2026-11-03 · landing / encuestas · DGG-241 · migs 0639/0640, `src/modules/public/components/LandingOpiniones.tsx` + `configuracion/components/LandingOpinionesManager.tsx`.

## E-GG-248 (2026-11-04) — Merge de UTM pisaba el campo `origen` requerido del form de webinarios (atrapado en auditoría, NO llegó a prod)

**Contexto:** DGG-242 PR #16. Para la atribución de marketing agregué los utm_*/origen first-touch al payload del formulario con `Object.assign(datosFinal, getUtmFirstTouch())`.

**Causa raíz:** `Object.assign` mergea LAST → las claves de atribución pisaban cualquier campo del schema con el mismo nombre. El form `webinarios` (activo, /eventos·/webinars) tiene un campo **`origen` radio REQUERIDO** ("¿Cómo te enteraste?"). Si el first-touch del tab traía `?origen=…` (y lo trae en casos reales: `/eventos?origen=portal`, deep-links `?origen=engagement`, cold-outreach `?origen=prospecto` de DGG-220), la respuesta real del usuario se reemplazaba por 'portal'/'prospecto'/… (valor fuera de las opciones) y el edge la persistía como válida → **datos corruptos en un form de captación en vivo**. Además `SolicitudDetailPage` renderizaba utm_source/origen como pseudo-respuestas en la grilla de gerencia.

**Fix:** las claves de atribución van como **meta-campos con prefijo `_`** (`_utm_source`, `_origen`, …) — convención ya existente (`_origen`, `_origen_canal`) que el edge pasa intacta y que `SolicitudDetailPage`/`FormularioRunner` excluyen del render (`!k.startsWith('_')`). Resuelve la colisión y la polución de la grilla de una.

**Lección:** el atributo de marketing nunca debe compartir namespace con los campos del schema; un merge "last wins" sobre datos de usuario es un foot-gun. Lo capturó la **doble auditoría §6** (agente adversarial) ANTES del merge — nunca tocó producción. Refuerza el valor del "cada entrega la audita otro agente".

## E-GG-249 (2026-11-04) — Rama `'arca'` sin gate en `credencial_reg_proponer_gestor` (DGG-243 F2b; atrapado en auditoría, NO llegó a prod)

**Contexto:** DGG-243 F2b, mig 0646. El carril de propuesta de gestoría (`credencial_reg_proponer_gestor`, anon por token) gatea que el trámite sea de DDJJ (servicio `rpac_ddjj` O categoría `dj`) antes de aceptar la propuesta.

**Causa raíz:** el gate estaba dentro de `IF p_plataforma = 'ddjj' THEN …`. El store es genérico (`plataforma` ∈ ddjj|arca, pensando en ARCA para F4). Para `p_plataforma='arca'` NO corría ningún gate → un token válido de **cualquier** trámite (no-DDJJ) podía inyectar una propuesta `'arca'` para la administración de ese token, que caía en la cola de moderación (que no filtra por plataforma). Blast radius acotado (tenant-scoped, no auto-publica, ARCA no se consume hasta F4), pero rompe el principio "el gate fuente-de-verdad vive en la RPC" (precedente otorgamiento 0448: un payload crafteado no puede adjuntar a un trámite ajeno a su tipo). Landmine latente para F4.

**Fix (mig 0647):** `credencial_reg_proponer_gestor` rechaza `p_plataforma <> 'ddjj'` al inicio — la **gestoría sólo informa DDJJ** por ahora (ARCA se carga por gerencia; cuando F4 habilite ARCA por gestoría se reemplaza el guard por el gate ARCA real por servicio/categoría). Misma firma (CREATE OR REPLACE, R16). El front siempre manda `'ddjj'` → impacto cero en prod. Verificado e2e (rollback): `proponer(token,'arca',…)` → 22023; DDJJ sigue OK; R16=1 firma.

**Lección:** en un store/firma genérica (multi-valor de un enum), **cada rama del enum necesita su gate** — un `IF plataforma='X'` que envuelve al gate deja las otras ramas abiertas. Lo capturó la **§6 (agente adversarial BD)** antes del commit. Dudas menores del mismo auditor diferidas a F4 (documentadas en DECISIONES DGG-243 F2b): TOCTOU moderación (concurrencia optimista con `p_prop_at`) y `key_version` en publish (multi-key).

## E-GG-250 (2026-11-04) — Estado client-side de la sección DDJJ no espejaba el gate server + copy PBA mostrada a todas las jurisdicciones (DGG-243 F3; atrapado en §6, NO llegó a prod)

**Contexto:** DGG-243 F3, `PortalDdjjPage`. La sección deriva 3 estados (credenciales asignadas / solicitud en curso / sin servicio) en el front, componiendo RPCs existentes (meta de credenciales + trámites + perfil).

**Causa raíz (2 hallazgos §6, menores):**
1. **Fan-out del gate (C#1).** "Solicitud en curso" se detectaba sólo por `tramite.categoria==='dj'`, pero el gate fuente-de-verdad de DDJJ es `servicio_codigo==='rpac_ddjj' OR categoria==='dj'` (botón F2a, RPC proponer). `ClienteTramite` no exponía `servicio_codigo` → un trámite rpac_ddjj con categoría ≠ 'dj' (y sin propuesta de credencial aún) hacía que el cliente viera el CTA comercial "Quiero el servicio" **teniendo gestión en curso**. Además, una propuesta de gestoría pendiente (que el cliente NO ve por seguridad) tampoco marcaba "en curso".
2. **Copy jurisdicción-agnóstica (A#6).** El intro afirmaba hardcodeado "RPAC de la Provincia de Buenos Aires, Ley 14.701" y se renderizaba para TODAS las jurisdicciones → impreciso para CABA y contradictorio para Neuquén (el intro decía que aplica y 2 bloques abajo `NoAplica` decía que no).

**Fix (migs 0648/0649 + front):** (1) `credencial_reg_meta` expone `pendiente` (prop_at no nulo) sin el secreto → propuesta en curso ⇒ "en curso"; `cliente_tramites_listar` expone `servicio_codigo` (DROP+CREATE, grants preservados) → el front OR-ea `rpac_ddjj || dj`, espejando el gate server. (2) Intro gateada por jurisdicción: sólo se muestra donde aplica (PBA/CABA) y con el marco legal real de cada una (RPAC/Ley 14.701 PBA vs RPA CABA).

**Lección:** cuando el front DERIVA un estado (habilitado/en-curso/vencido) que el backend ya decide con una regla, **el front tiene que espejar la MISMA regla** — si el gate server mira dos señales, el front también (traerlas por el RPC, no inventar un subconjunto). Y **todo copy que afirme un hecho jurisdiccional debe estar gateado por la jurisdicción** (como `matriculaLabel`/`jurisdiccionLabel`), nunca hardcodeado. Lo capturó la doble auditoría §6 (coherencia/fan-out) antes del commit.

## E-GG-251 (2026-11-05) — Clave ARCA cifrada in-place contradecía el plan escrito de F1 (circuito paralelo + ciphertext select('*')-able) (DGG-243 F4; atrapado en §6, corregido en el mismo chunk 0650→0651)

**Contexto:** DGG-243 F4, cifrado at-rest de `administraciones.clave_fiscal_arca` (texto plano, E-GG-32). El primer corte (mig **0650**, F4a) cifró la clave IN-PLACE en una columna bytea de `administraciones` + un BEFORE trigger que absorbía los 2 triggers de sync (para no tocarlos, bajo riesgo). Server-side verificó verde y se aplicó a prod.

**Causa raíz (§6, 3 agentes REVISAR):** el diseño in-place, aunque funcional y seguro en el path vivo, **contradecía la DECISIÓN DE SEGURIDAD ESCRITA de F1** (`0644:9-14,22-23`): "la clave NO va como columna de administraciones — ambas tienen policy SELECT para el cliente dueño y el front usa `select('*')` → cualquier columna ahí, aun cifrada, viajaría al browser del cliente. Por eso TABLA APARTE deny-all; la migración de ARCA al store va en F4". El in-place dejaba **(G1)** el ciphertext técnicamente `select('*')`-able por el cliente dueño (sin ruta viva, pero reabriendo la superficie que F1 cerró) y **(G2)** un **circuito paralelo** (`admin_clave_arca_*` ≠ la familia `credencial_reg_*` del store) — exactamente el "circuito nuevo" que el canon de consistencia prohíbe.

**Fix (mig 0651, pivote, mismo chunk):** ARCA migra al store genérico `credenciales_regulatorias` (`plataforma='arca'`), deny-all, misma familia `credencial_reg_{set,meta,revelar,borrar}`. Se reusó la absorción por trigger apuntándola al store (ahora **AFTER** INS/UPD — BEFORE INSERT fallaba la FK del store porque la fila padre aún no existe) con fill-only + auto-limpieza del landing. Columna bytea y RPCs paralelas **dropeadas**; los 2 triggers de sync quedan intactos (la columna text `clave_fiscal_arca` queda como landing transitorio, siempre NULL). G1+G2 cerrados; cero pérdida de funcionalidad (autofill/gerencia/gestoría/cliente).

**Lección:** cuando una migración anterior **documenta explícitamente** cómo y en qué fase se hace lo que sigue (acá F1 escribió "ARCA al store en F4, sin circuito paralelo"), el chunk siguiente **cumple ese plan, no inventa un atajo paralelo** por conveniencia de riesgo — aunque el atajo "funcione". El canon de consistencia (una sola fuente de verdad, una sola familia de RPCs) manda sobre el impulso de no tocar lo existente. La doble auditoría §6 (que releyó el racional de F1, no sólo el código de F4) lo detectó y se corrigió en el mismo chunk (Premisa #0).

## E-GG-252 (2026-11-05) — Backfill de cifrado sin guard de Vault podía destruir las 48 claves (DGG-243 F4; latente, atrapado en §6, endurecido)

**Contexto:** el backfill de 0650 cifraba las 48 claves existentes: `UPDATE ... SET clave_fiscal_arca_cifrada = pgp_sym_encrypt(btrim(clave), cred_reg_key()), clave_fiscal_arca = NULL`. En prod corrió con Vault presente (48/48 OK).

**Causa raíz (§6 C#16):** `pgp_sym_encrypt` es **STRICT** → si `cred_reg_key()` fuese NULL (Vault ausente: branch/preview/restore/rename del secret), `encrypt(clave, NULL)=NULL` y el UPDATE dejaría la cifrada NULL **y** el plaintext NULL en el mismo statement → **pérdida irreversible** de las 48 claves. Era el único path de la migración sin guard de Vault (el trigger, el set, el revelar y el autofill todos chequeaban).

**Fix:** guard `DO $$ IF private.cred_reg_key() IS NULL THEN RAISE EXCEPTION ... END $$;` ANTES del backfill en 0650, y el mismo guard al inicio del pivote 0651. Sin Vault, la migración aborta sin tocar una fila.

**Lección:** **toda operación de cifrado masivo (backfill) debe abortar explícito si falta la clave** — con cifras STRICT, "clave ausente" no es un no-op, es un destructor silencioso que además borra la fuente. El guard va en el MISMO statement/transacción, no "después". Capitaliza el patrón de guard que el resto de la migración ya tenía y el backfill no.

## E-GG-253 (2026-11-05) — DEUDA F4b: la clave ARCA en el jsonb de submissions sigue en texto plano at-rest (DGG-243; flaggeada, fuera de alcance de F4)

**Contexto:** F4 cifró la clave ARCA en `administraciones` → store. Pero la **fuente que lee la GESTORÍA** es otra: `formulario_submissions.datos->>'clave_fiscal_arca'` (el jsonb que el cliente completa en el formulario, que la gestoría consulta por token en el sitio por trámite). Ese jsonb **sigue en texto plano en reposo**.

**Estado:** NO es regresión de F4 (siempre fue así). Mitigación parcial ya presente: el edge público `acceso-externo` sanea `/clave/i` antes de exponer datos públicamente; el RPC de trabajo del gestor (`gestor_obtener_info_solicitud`) la expone a propósito (la gestoría la necesita), gateado por token con TTL/revocación. El riesgo residual es el plaintext at-rest en la tabla de submissions.

**Por qué queda fuera de F4:** cifrar selectivamente campos del jsonb de submissions toca **todo el pipeline de formularios** (muchos tipos de form, no sólo ARCA), el RPC del gestor, el PDF y el runner — es otro subsistema y requiere una decisión de producto de Pablo (qué campos, cómo descifra la gestoría, impacto en el PDF). Flaggeado como **F4b** en PROJECT_STATUS; se activa con OK de Pablo. Premisa #0: hueco genuinamente out-of-scope → dejado **escrito**, no en el aire.

**DECISIÓN DE PABLO (2026-11-05): F4b PARQUEADO "para analizar más adelante".** Razón: el cambio es **demasiado invasivo** (reescribe mucho). La premisa es "sumar seguridad SIN romper la operatoria": gerencia, cliente y gestoría tienen que seguir **asignando y leyendo las claves con normalidad** — cosa que hoy funciona. NO reimplementar de oficio; se retoma sólo si Pablo lo pide o aparece una necesidad real (ej. requisito de compliance sobre el jsonb at-rest).

## E-GG-254 (2026-11-05) — La ficha de gerencia no refrescaba el indicador de clave ARCA tras cargarla por el drawer (DGG-243 F4; capturado en la PRUEBA EN VIVO, no por build+e2e)

**Contexto:** DGG-243 F4, `ClaveFiscalReveal` (ficha de gerencia). El componente consulta la presencia de la clave (`credencial_reg_meta`) en un `useEffect` keyado por `administracionId`.

**Causa raíz:** tras cargar una clave por el drawer y guardar, `onSaved` dispara `load()` (refetch del admin), pero `administracionId` NO cambia (es la misma administración) → el `useEffect` de `ClaveFiscalReveal` no re-corre, el componente arrastra su estado previo (`hay=false` si venía de un borrado) y la fila seguía mostrando "—" hasta un F5. La PERSISTENCIA estaba OK (verificado en BD: la clave sí se guardaba en el store); era sólo display.

**Fix (commit e54bfa3):** `key={admin.updated_at}` en el call-site → el save del drawer bumpea `updated_at`, el componente REMONTA y re-consulta la meta → el indicador refleja la clave recién cargada sin F5. El borrado sigue siendo optimista (no bumpea `updated_at`, lo maneja su propio estado local). Carga fresca ya mostraba bien la clave.

**Lección:** un componente que hace su propio fetch en `useEffect([id])` NO se entera de un refetch del padre si el `id` no cambia (editás la MISMA entidad). Para refrescarlo tras un save in-session, keyar por un token que cambie en cada save (`updated_at`) o pasar un `refreshKey`. **Lo capturó la prueba en vivo** (build + §6 e2e no lo ven: la persistencia estaba bien, el hueco era el refresh de un componente) — refuerza la premisa de QA en vivo ineludible.

## E-GG-255 (2026-11-05) — Footer sticky del editor LexPH se solapaba con el sidebar en desktop (`--sidebar-w` inexistente) (DGG-244 F1; atrapado en §6, NO llegó a prod)

**Contexto:** DGG-244 F1, `LexphArticuloEditorPage`. La barra de acciones del editor es `fixed inset-x-0 bottom-0` y debía quedar offseteada por el ancho del sidebar de gerencia en desktop.

**Causa raíz:** el primer corte usó `lg:left-[var(--sidebar-w,0px)]`, pero **`--sidebar-w` no está definida en ningún lado del repo** → caía siempre al fallback `0px`, y la barra fija arrancaba en `left:0` tapando la franja inferior del sidebar (`GerenciaLayout` rail = `hidden w-64 … md:flex`, layout flex sin margin en el main). Doble error: variable inexistente + breakpoint equivocado (`lg:` 1024px cuando el sidebar aparece en `md:` 768px).

**Fix:** `md:left-64` (ancho real del rail `w-64` = 16rem, en el mismo breakpoint `md:` en que el sidebar se muestra). En mobile (<md) no hay sidebar → `inset-x-0` full-width correcto.

**Lección:** no inventar design tokens CSS (`var(--x)`) que el repo no define — caen al fallback en silencio. Para offsetear un elemento `fixed` respecto de un sidebar de layout flex, usar el ancho literal del rail (`md:left-64`) en su mismo breakpoint. **Lo capturó la §6 (agente de frontend)** cross-chequeando que la variable existiera.

## E-GG-256 (2026-11-05) — Sweep §6 del port de diseño de la web pública LexPH (DGG-244 F3-diseño; TODO atrapado en §6, NADA llegó a prod)

**Contexto:** port de la piel editorial premium a los componentes públicos de LexPH (`src/modules/lexph/public/*`). La doble auditoría §6 (3 agentes REVISAR) destapó 1 bug de correctness + varios GAP de a11y/SEO + hardening de seguridad. Por el canon CERO PENDIENTES, todo se saldó en el mismo chunk antes de deployar.

**Hallazgos y fix (todos en `LexphIndexPage.tsx` salvo nota):**
- **Bug (correctness):** la nota de tapa (`featured = items[0]`) sólo se excluía de la sección `fallos`; si el artículo más reciente era normativa/internacional/insight aparecía **duplicado** (hero + su sección). Con el seed se dispara apenas el más nuevo no sea un fallo. Fix: `excludeIds = {featured, ...lo-último}` y filtrar las 4 secciones por `!excludeIds.has(id)` (saca también la repetición de "Lo último" en las secciones).
- **A11y — h1 ausente:** el único `<h1>` vivía dentro del bloque `featured`; en vista filtrada o con 0 artículos la página quedaba sin `<h1>` (el masthead es `<div>`). Fix: `heroTitulo` context-aware en un `<h1>` en el branch sin featured → 1 h1 garantizado en todos los estados.
- **A11y — búsqueda:** `<input>` sólo con `placeholder` (sin nombre accesible) y `hidden sm:block` (inaccesible en mobile). Fix: `aria-label` + input full-width `sm:hidden` bajo el riel.
- **A11y — contraste:** textos `white/55`, `white/50`, byline `white/60` sobre hero oscuro bajo AA; número decorativo `white/25`. Fix: subidos a `white/70` / `white/65`; número `aria-hidden`.
- **A11y — jerarquía:** `AgendaRow` usaba `<h4>` bajo `<h2>` de sección; CTA del remate `<h3>` saltaba de `<h1>`. Fix: `h4→h3`; CTA → `<p>` (no es heading estructural).
- **Riel sticky:** `sticky top-0` quedaba tapado por la `SiteNav` fija (h-20, z-40). Fix: `top-20`.
- **Capitular (`lexph-prose.css`):** `p:first-of-type::first-letter` ponía el dropcap en el primer `<p>` aunque estuviera precedido por `<h2>/<ul>` → capitular a mitad del artículo. Fix: `> p:first-child::first-letter` (sólo si el 1er hijo es `<p>`).
- **SEO:** canonical/JSON-LD se inyectaban en estados no-canónicos (404 de artículo, home off/loading). Fix: gatear `jsonLd`/`canonical` a `estado==='ok'` / `status==='on'`.
- **Seguridad (hardening):** `fuentes.url` e `imagen_url` (dato de CMS staff) se pintaban como `href`/`src` sin validar esquema. Fix: helper `isSafeHttpUrl()` (sólo http/https) en `shared.tsx`; URL no-http cae a texto / fallback de marca.

**Diferido y documentado (fuera de scope — otro subsistema):** `SafeHtml.ALLOWED_ATTR` incluye `'style'` (más amplio que lo que documenta su comentario); es el componente compartido con TipTap y otras superficies, DOMPurify 3 sanea los valores peligrosos y el autor es staff → hardening opcional, no en este chunk de presentación. Ver E-GG-253.

**Lección:** al armar una home "editorial" con nota de tapa + secciones, excluir explícitamente lo ya destacado de las secciones (dedup) y garantizar **un** `<h1>` en cada estado de la UI (no sólo en el camino feliz). Un elemento `sticky` convive con una nav `fixed`: su `top` = alto de la nav, no `0`. Todo capturado por la §6 **antes** de tocar la página pública (que ya estaba live con el flag on).

## E-GG-257 (2026-11-05) — Nota de tapa destacada podía caerse del home si el cap-6 la dejaba fuera (DGG-244 F2c; atrapado en §6 REVISAR, NO llegó a prod)

**Contexto:** al integrar el digest de la edición en el home (`LexphIndexPage`), la nota de tapa (`featured`) se resolvía buscando la destacada **dentro de `homeUniverse`** (el set ya recortado por la regla cap-6 de Pablo: edición actual + relleno de históricas hasta 6). 

**Bug (correctness, latente):** si gerencia elegía como tapa una nota **histórica** (de una edición anterior) que quedaba **fuera del cap-6**, `homeUniverse.find(slug===destacado)` devolvía `undefined` y la tapa **se caía silenciosamente** al fallback `homeUniverse[0]` (la más reciente) — ignorando la elección explícita de gerencia. Con todas las notas en la Edición N°2 (todas "nuevas", cap=11) no se disparaba, pero sí en cuanto hubiera edición nueva + histórica elegida como tapa.

**Fix:** resolver `featured` sobre el **universo COMPLETO** `items` (no `homeUniverse`): `const dest = edicion?.destacado_slug ? items.find(...) : undefined; return dest ?? homeUniverse[0];`. Una tapa elegida se honra siempre; `excludeIds` evita que se duplique en las secciones aunque esté fuera del cap.

**Lección:** cuando una regla de recorte (cap-N) y una selección explícita (destacada) conviven, la selección se resuelve sobre el universo completo, no sobre el set recortado — si no, el recorte "pisa" en silencio la elección del usuario. Hermano del dedup de E-GG-256 (nota de tapa ↔ secciones). Atrapado en el REVISAR del §6 antes de deployar (la página ya estaba live con el flag on).

## E-GG-258 (2026-11-06) — Re-alta tras baja quedaba sin email de confirmación por el cooldown (DGG-244 F2d-A; atrapado en §6 REVISAR, NO llegó a prod)

**Contexto:** la RPC `lexph_suscribir` tiene un cooldown anti-abuso (no reenvía la confirmación si `last_email_at` < 10 min) para evitar que alguien spamee el form con el mismo email pendiente.

**Bug (lógica, latente):** en el primer diseño el cooldown se evaluaba DESPUÉS de reactivar una suscripción dada de baja. Si un usuario se daba de baja y se re-suscribía dentro de los 10 min, se lo reactivaba a `pendiente` con un `confirm_token` nuevo PERO el cooldown bloqueaba el reenvío → quedaba pendiente **sin ningún email para confirmar** (estado muerto: no puede confirmar nunca).

**Fix:** separar las ramas — la re-alta explícita tras `baja` **siempre** encola una confirmación fresca (es consentimiento nuevo del usuario); el cooldown rige SÓLO la re-submisión de un `pendiente`. Verificado en el e2e (caso 5: re-alta tras baja → 2º email encolado aunque el 1º fue hace segundos).

**Lección:** un cooldown anti-abuso no debe pisar una acción de consentimiento explícita del usuario. Separar "re-envío por impaciencia" (cooldown) de "re-alta tras baja" (siempre honrar). Atrapado en el REVISAR mental del §6 antes de correr el primer e2e.

## E-GG-259 (2026-11-06) — Buscadores client-side insensibles a mayúsculas pero NO a acentos ("balcon" no hallaba "balcón") (reportado por Pablo en LexPH; sweep a los 19 buscadores en memoria)

**Contexto:** Pablo reportó que el buscador de la home pública de LexPH (`LexphIndexPage`, filtro en memoria R19) no devolvía resultados con "balcon" pero sí con "balcón". El patrón era `x.toLowerCase().includes(needle)` con `needle = q.trim().toLowerCase()` — plegaba mayúsculas pero no diacríticos.

**Causa raíz:** `String.prototype.toLowerCase()` NO normaliza acentos; "balcón" y "balcon" quedan como cadenas distintas. Todo buscador que compara con `.toLowerCase()` hereda el bug. Barrido §6-2b (fan-out de consumidores del dato "¿matchea sin acento?"): el patrón estaba replicado en **19 buscadores client-side** (2 LexPH, portal comprobantes, correos suprimidos, partners, campus, vencimientos, webinars, prospectos, cta_cte, recupero×2, morosos, finanzas (filtro + match exacto de proveedor), agenda, 2 pickers de uploader campus, 3 filtros en `services/api` recupero×2/campus, y el `FilterMultiSelect` compartido de `components/common/Filters.tsx`).

**Fix:** helper canónico `foldText()` en `src/lib/searchText.ts` (NFD → strip U+0300–U+036F → lower → trim), hermano de `safeStorageKey`/R20 (aquél sanea claves de Storage; éste pliega para MATCHEAR). Aplicado a los 19 buscadores (needle Y haystack plegados). Cambio de superset estricto: nunca devuelve MENOS resultados que antes, sólo suma los que diferían por acento/caja. Además `matchesFold(needle, ...campos)` helper de conveniencia.

**Hallazgo adjacente DIFERIDO y escrito (su propio chunk):** ~12 buscadores **server-side** (`.or(... .ilike ...)` en `administraciones`/clientes, `tramites`, `trackings`, `solicitudes`, `comprobantes`, `finanzas` movimientos+proveedores, `emails`, `servicios`, `vencimientos`, `campus` cursos+códigos, `partners`) tienen el MISMO bug: Postgres `ilike` es case-insensitive pero NO accent-insensitive. El fix correcto es `unaccent` + wrapper IMMUTABLE (`f_unaccent`) + columna/índice trigram normalizado por tabla o RPC — toca rutas money-critical (comprobantes/finanzas/trámites) y necesita migración + índices (R11) + §6 e2e + prueba en vivo por superficie. Es un chunk propio; se eleva a Pablo como "qué falta" #1, no se bolt-onea a este fix de presentación. (El fix client-side ya resuelve 100% el caso reportado por Pablo, que era LexPH en memoria.)

**Lección:** `.toLowerCase()` ≠ búsqueda "inteligente" en español; el pliegue de acentos es parte del contrato de todo buscador. Smell check nuevo: cualquier `.toLowerCase().includes(` en código de búsqueda nuevo debe ser `foldText(...).includes(foldText(...))`. Hermano de R20 (ambos nacen de no normalizar texto; aquél NFKD para storage, éste NFD para match).

## E-GG-260 (2026-11-06) — Contadores de suscriptores LexPH capados en 1000 por el default de PostgREST (KPIs/tabs/buscador/CSV + diálogo de envío mentían con la base >1000) (DGG-244 F2k; atrapado en prueba en vivo del cierre)

**Contexto:** Tras importar la audiencia inicial (3027 suscriptores: 185 clientes + 2839 captación + testigos), la prueba en vivo del panel `/gerencia/contenidos/suscriptores` mostraba **"1000 Confirmados"** en los 4 KPIs y en todas las tabs (Todos·1000, Confirmados·1000…), y la ficha de edición mostraba **"1000 suscriptores confirmados"** — cuando en BD había 3027. El número 1000 era sospechosamente redondo.

**Causa raíz:** PostgREST corta cada `select` en `db-max-rows` (1000 en este proyecto). `getSuscriptoresStats()` hacía `.select('estado')` y contaba el array en memoria → `rows.length` = 1000 (capado), nunca 3027. `listSuscriptores()` hacía `.select(...)` sin paginar → el panel recibía sólo 1000 filas y derivaba KPIs/tabs/búsqueda/CSV/paginador de ese array truncado (diseño R19 correcto, **pero alimentado con un universo incompleto**). Los comentarios decían "R19: universo completo" pero el código lo violaba en silencio. Impacto adicional serio: el diálogo de confirmación de envío (`LexphEdicionPage`) leía `susc.confirmados` para decir "Se enviará a N suscriptores" → **sub-reportaba los destinatarios** (decía 1000, la RPC manda a 3027), y el buscador del panel no podía encontrar a nadie más allá de la fila 1000.

**Fix:** (1) `getSuscriptoresStats()` → conteo exacto con `select('*', { count: 'exact', head: true })` por estado (total/confirmado/pendiente), sin transferir filas, respetando RLS staff-only. (2) `listSuscriptores()` → paginación por rangos (`.range(from, from+999)` en loop, orden estable `created_at desc, id`) hasta traer el universo completo; tope de seguridad 100k (más allá, listado server-side). Verificado en vivo: panel y ficha muestran 3027.

**§6 fan-out (lección capitalizada):** el bug vivía en el LECTOR (el `.select()` sin paginar), no en el productor (el import creó bien las 3027 filas). Cualquier panel que haga `.select()` “pelado” y cuente/filtre/busque sobre el array en memoria HEREDA este cap de 1000 en silencio apenas la tabla supera 1000 filas. Smell check nuevo: `.select()` sin `count:'exact'` (para KPIs) ni `.range()`/paginación (para listas) sobre una tabla que puede crecer >1000 es un bug latente de sub-conteo. Hermano conceptual de R19 (KPIs sobre universo completo) — acá la trampa no era filtrar en backend, era que el backend capaba el fetch.

## E-GG-261 (2026-11-06) — Hardening de cierre del newsletter LexPH: 6 fixes de la doble auditoría §6 adversarial (DGG-244 F2o; mig 0667) + 3 hallazgos DIFERIDOS a la edge money-crítica (R7)

**Contexto:** Antes del envío masivo DESATENDIDO de mañana 7:00 ART (~3027 mails en goteo de 2-3 días), se corrió la doble auditoría §6 (3 revisores estáticos en paralelo + verificación adversarial de cada hallazgo, 17 agentes). De 14 hallazgos, 10 quedaron CONFIRMADOS (todos re-verificados severidad **menor**; el único rotulado "crítico" por el finder fue degradado a menor por el verificador) y 4 fueron falsos positivos. Los 3 revisores además confirmaron por e2e que el pipeline base está sano (from_casilla='general'→contacto@ válido y entrega, link de baja cableado por-destinatario, cancelación mid-campaña robusta a case/espacios, informe idempotente sin falso "completado", R16 sin overload ambiguo, transaccional ≤5 no bloqueado por el newsletter prioridad 8).

**6 fixes aplicados en mig 0667 (DB-only; NO tocan dispatch-emails → respetan gate R7), cada uno smoke-testeado BEGIN/ROLLBACK:**
- **[8] Doble-envío por "Reenviar" (el más relevante — la campaña está armada):** `lexph_newsletter_enviar` no tenía guard contra re-encolar una campaña EN CURSO; un click de staff en "Reenviar" (o un re-run del RPC) encolaba una 2da copia completa → cada persona 2 mails (`newsletter_enviado_at` es sólo informativo, no bloqueaba). Fix: guard `if exists(pending del slug) raise 55000`. Smoke: la edición 2 (3027 pendientes) ahora aborta el reenvío. 
- **[7] Carrera en el alta (hermeticidad que pidió Pablo):** `lexph_suscribir` hacía SELECT-luego-INSERT plano en el camino de email NUEVO; dos requests anon concurrentes para el mismo email → el 2do pegaba `unique_violation` (23505) sin capturar → el anon recibía un error de BD en vez del `{ok:true}` genérico (rompía el diseño "sin enumeración"). Fix: `INSERT ... ON CONFLICT (email_norm) DO NOTHING RETURNING`; si no devuelve fila (carrera), re-SELECT y rutea a la rama confirmado/pendiente/baja. No creaba doble registro (el UNIQUE siempre lo impidió), pero ahora tampoco 500-ea.
- **[4/6] Supresión cross-canal durante el goteo (unifica supresión):** el newsletter no está flaggeado como marketing, así que dispatch sólo le re-chequea el bloqueo HARD (bounce/queja/descartado), no la supresión SOFT (opt-out voluntario por otro canal). Un `email_suppression` agregado entre el encolado (hoy) y el envío (días 2/3) por OTRO canal no cancelaba las filas pendientes. Fix: cron nuevo `lexph-newsletter-supresion-sweep` (`*/15`) + `private.lexph_newsletter_supresion_sweep()` que cancela filas PENDIENTES del newsletter cuyo `to_email` esté en `email_suppression` (cualquier motivo/canal). Complementa la cancelación inline de `lexph_suscripcion_baja` (que sólo cubre la baja por el propio link). Smoke: fila suprimida → cancelled; no-suprimida → intacta.
- **[9] Envío específico saltaba el doble opt-in:** `lexph_newsletter_enviar_especifico` encolaba `estado<>'baja'` → un suscriptor 'pendiente' pre-existente (se anotó por la web y NUNCA confirmó) recibía por esta vía. Fix: encolar sólo `estado='confirmado'` (los manuales recién insertados ya entran confirmados, así que siguen recibiendo) + dedup contra filas ya pendientes de la misma edición (doble-click de staff). Smoke: pendiente pre-existente → 0 encolado, nuevo manual → 1.
- **[2] Informe final rotulaba mal "bajas":** contaba `status='cancelled'` como "bajas durante la campaña", pero 'cancelled' incluye casillas muertas (hard-block del dispatch) y opt-outs cross-canal (el sweep [6]). Fix: `lexph_newsletter_reporte_tick` separa `cancelados` totales de `bajas` reales (`ultimo_error ilike '%baja%'`): "entregados X · fallidos Y · cancelados Z (de ellos, bajas W) · total N".
- **[10] UI cosmético:** `origenLabel` (LexphSuscriptoresPage) no mapeaba `'manual'` (lo produce F2n) ni `'gerencia_testigo'` (lo creé para el testigo adm.saveriano) → la grilla mostraba el string técnico crudo. Fix: mapeo `'manual'→'Manual (gerencia)'`, `'gerencia_testigo'→'Testigo'`. Sin filtro silencioso (R19 OK, universo completo).

**3 hallazgos DIFERIDOS y ESCRITOS (requieren redeploy de la edge money-crítica `dispatch-emails` → gate R7 / reference_edge_deploy_drift_r7; son pre-existentes, afectan TODO el pipeline de email, no sólo LexPH; todos verificados "menor" con disparador raro). Se elevan a Pablo como decisión, NO se bolt-onean a ciegas:**
- **[1] Doble-envío por concurrencia (TOCTOU):** el dispatcher lee candidatos y envía SIN reclamar la fila (no setea `status='sending'` antes del send; el throttle se escribe post-envío). Si una llamada a Gmail tarda >60s, el próximo tick del cron (`*/1`) re-selecciona la MISMA fila (enviado_at aún NULL, throttle aún del envío anterior) → doble entrega. El schema YA provee `sending_started_at`+`status='sending'` (mig 0006) pero están sin usar. Fix correcto: claim atómico (`UPDATE ... SET status='sending' WHERE id=:id AND enviado_at IS NULL AND status<>'sending' RETURNING`) + watchdog que devuelva a 'pending' las 'sending' colgadas. Impacto en el envío de mañana: un duplicado ocasional si hay una llamada lenta, no catastrófico.
- **[3] Throughput real < ETA informada:** `THROTTLE_MS=60000` con cron cada 60s + desfase de fase ⇒ efectivo <1440/día (hasta ~720/día peor caso). El RPC informa `dias=ceil(count/1500)`=3, pero el drenado real puede tomar **3-5 días**. No queda nada 'pending para siempre', sólo más lento. Fix: bajar THROTTLE_MS (~55s) y/o informar ETA realista.
- **[5] Outage sostenido de Gmail agota reintentos:** backoff `min(2^intento,60)min` + `max_intentos=5` ⇒ ~1h de fallos continuos marca la fila `failed` permanente sin auto-resurrección. En un goteo desatendido de 3-5 días, un outage de proveedor >~1h perdería esos destinatarios en silencio (el informe final sí reporta `fallidos`). Fix: subir max_intentos para el newsletter o distinguir transitorios (429/5xx/timeout) de permanentes.

**Lección:** la doble auditoría adversarial encontró 10 huecos reales que el build-verde + smoke no habrían visto; el verificador degradó el único "crítico" a menor (evita falsos alarmismos). Smell check nuevo: toda cola drenada por un cron fire-and-forget sin claim atómico de la fila tiene ventana de doble-procesamiento si un item puede tardar más que el intervalo del cron.

## E-GG-262 (2026-11-06) — Resiliencia del envío LexPH: 2 de los 3 hallazgos DIFERIDOS de E-GG-261 resueltos DB-only sin tocar la edge (DGG-244 F2p; mig 0668)

**Contexto:** Pablo pidió, ante la pregunta "¿el hardening implica riesgo o es optimización?", hacer TODO lo risk-free que haga el proceso inmejorable/robusto. Al re-mirar el FUENTE real de `dispatch-emails` (no el resumen de la auditoría) se encontró que **2 de los 3 hallazgos diferidos de E-GG-261 NO necesitan redeploy de la edge** — son DB-only, riesgo cero. Sólo [1] (claim atómico) vive en la edge (gate R7) y queda como decisión de Pablo.

**[5] Resiliencia ante caída de Gmail/Workspace (RESUELTO DB-only).** Precisión sobre E-GG-261: con `max_intentos=5` y backoff `min(2^intento,60)min`, la ventana real de reintentos es ~**30 min** (2+4+8+16), no ~1h; una caída >30min marcaba las filas `failed` definitivas sin auto-resurrección. Fix en dos capas: **(a)** `max_intentos=10` en las 3027 filas ya encoladas + en el origen (ambas RPCs de envío, `lexph_newsletter_enviar` y `_especifico`, con `max_intentos=10` en el INSERT) → ventana ~5h. **(b)** se EXTENDIÓ el sweep existente (`private.lexph_newsletter_supresion_sweep`, cron `*/15`) para resucitar **una sola vez** las filas `failed` por error TRANSITORIO (regex `gmail|timeout|fetch|network|econn|socket|\m50[234]\M|token endpoint`), reseteando a `pending` + `intento-2` + marcador `[reintento tras caída]` (anti-loop single-shot), sin tocar suprimidos ni fallos permanentes (template/bounce). Cobertura total ~10h sin intervención. Si aún así se agota (outage >10h, remoto), el feature #4 (ahora funcional, ver E-GG-263) permite reenviar a esos mails a mano. **Smoke e2e verificado:** transitorio→pending+marcador, permanente(template)→failed intacto, suprimido→cancelled. **⚠ ACTUALIZACIÓN (0671, E-GG-265): la parte (b) resurrección fue RETIRADA por neta negativa (loop infinito). Sólo quedó (a) `max_intentos=10`. La tolerancia real es ~5h + reenvío manual por #4.**

**[3] ETA honesto (cosmético, RESUELTO).** El `dias=ceil(count/1500)` que devuelve el RPC asume el tope 1500/día; con el transaccional (prioridad ≤5) compitiendo, el throughput real es menor y el drenado puede tomar un día más. NO se mostraba en la UI (el toast decía genéricamente "de a poco"), así que el impacto era nulo; igual se reforzó la expectativa en el toast de `LexphEdicionPage`: "hasta 1500/día por reputación de envío: la base completa tarda unos días. Si Gmail falla, la cola reintenta sola." El split ≤1500/día NO se tocó (es correcto y es la pauta de deliverability de Frente A/B).

**[1] Doble-envío por concurrencia — SIGUE DIFERIDO (único que toca la edge).** Confirmado en el fuente (`dispatch-emails/index.ts:181-189` selecciona por `enviado_at IS NULL`; `enviado_at`/`status='sent'`/throttle se escriben recién post-Gmail en :456/:485). No hay fix DB-only: el claim atómico debe ocurrir en la edge ANTES del fetch a Gmail. Severidad menor (disparador: llamada a Gmail >60s que igual tenga éxito — raro; impacto: un duplicado de newsletter, no money ni datos). Elevado a Pablo porque deployar `dispatch-emails` está bajo gate R7 (drift live≠repo) y tocarla durante el goteo vivo es el verdadero riesgo (no la lógica del fix).

**Lección:** antes de "diferir por riesgo", separar el riesgo de la LÓGICA del fix del riesgo del DEPLOY. 2 de 3 "diferidos a la edge" eran en realidad DB-only (el fix no vivía donde se creía). Re-mirar el fuente real > confiar en la clasificación del resumen de auditoría.

## E-GG-263 (2026-11-06) — `lexph_newsletter_enviar_especifico` tenía un regex de email ROTO (`\\.` con standard_conforming_strings=on) → encolaba 0 SIEMPRE; bug pre-existente de PR #4 cazado por el smoke R18 de la mig 0668 (DGG-244; mig 0669)

**Síntoma:** al correr el smoke R18 e2e obligatorio de la mig 0668 (ejercitar el INSERT real de la RPC, no sólo build+SELECT), `lexph_newsletter_enviar_especifico` devolvió `enviados=0` para un email perfectamente válido (`...@example-smoke-gg.test`).

**Causa raíz:** el literal del regex de validación era `'^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'` con **DOS** backslashes. Con `standard_conforming_strings=on` (default de PG17 y de PostgREST), el literal SQL `'\\.'` son los 3 caracteres «\\ \\ .» → el motor POSIX lo interpreta como «backslash literal» + «cualquier char», NO como «punto literal». Ningún email contiene un backslash → el regex no matcheaba NUNCA → el feature #4 (envío a mails específicos, PR #4 / DGG-244 F2n) **encolaba 0 destinatarios siempre** y tampoco daba de alta los suscriptores pegados. Estaba muerto en silencio desde que se mergeó.

**Por qué no se detectó antes:** el QA de #4 (pre-compactación) sólo probó el PARSEO del frontend ("2 mails detectados" = `especList.length`), nunca se clickeó "enviar", así que el INSERT del backend jamás se ejercitó. R18 (smoke e2e real de la RPC con `BEGIN/ROLLBACK` vía `DO + RAISE`) lo cazó al primer intento. Reafirma la premisa §6: "build limpio + smoke SELECT NO alcanza; hay que EJERCITAR e2e".

**Fix (mig 0669):** literal correcto `'\.'` (UN backslash) → con std_conforming on son los 2 chars «\\ .» → POSIX lee «punto literal». **Smoke post-fix:** 2 mails válidos (incl. uno con mayúsculas y case preservado en `to_email`) → `enviados=2`, basura (`garbage-sin-arroba`) rechazada, `max_intentos=10`, prioridad 8. **Fan-out §6 (2-bis a):** `grep` de `strpos(prosrc, chr(92)||chr(92)||'.')>0` sobre TODAS las funciones de `public`+`private` → **0 funciones** con el mismo token roto; el bug estaba aislado en esta RPC. `lexph_newsletter_enviar` (campaña masiva de 3027) NO usa regex → nunca estuvo afectada.

## E-GG-264 (2026-11-07) — Guard anti re-envío en el sweep de resurrección: no resucitar filas ya ENTREGADAS (DGG-244 F2p; mig 0670; auditoría adversarial propia)

**Hallazgo (auto-auditoría adversarial del cambio de 0668, a pedido de Pablo "triple auditoría"):** la resurrección single-shot de fallos transitorios (E-GG-262) podía, en un caso remoto, RE-ENVIAR un mail YA ENTREGADO. Secuencia: el hallazgo [1] (doble-envío por concurrencia, AÚN diferido a la edge) hace que dos ticks de `dispatch-emails` procesen la misma fila; el tick A entrega (`status='sent'`, fila en `sent_emails`), el tick B falla transitorio DESPUÉS → `failJob()` hace `UPDATE ... status='failed'` **incondicional**, pisando el 'sent'. La resurrección vería esa fila 'failed' con error transitorio → la re-encola → 2da/3ra entrega al mismo destinatario.

**Probabilidad:** ínfima (requiere la carrera [1] —llamada a Gmail >60s— MÁS que B falle justo después de que A entregó, con Gmail recién funcionando). Pero el guard es barato y la elimina por completo. Es exactamente el tipo de interacción productor↔lector que el barrido transversal §6 (2-bis a, fan-out de consumidores) busca.

**Fix (mig 0670):** la resurrección ahora exige `not exists (select 1 from sent_emails se where se.to_email = q.to_email and se.template_slug = q.template_slug)`. `sent_emails` sólo recibe fila tras un send EXITOSO (`dispatch-emails:468`), así que es la fuente de verdad de "¿llegó?", independiente del `status` de `email_queue` que `failJob` puede haber pisado. **Smoke e2e:** fila failed-transitoria SIN entrega → resucita (pending); fila failed-transitoria CON entrega en sent_emails → NO se toca (sigue failed). Rollback forzado, 0 residuo.

**Lección:** al agregar un RESUCITADOR de trabajo fallido, el disparador no puede ser sólo "status=failed + error transitorio" — hay que cruzar contra una prueba POSITIVA e independiente de que el efecto (la entrega) no ocurrió ya, porque un status puede ser pisado por una ruta de fallo concurrente.

> **⚠ ACTUALIZACIÓN (mig 0671, E-GG-265):** el guard de E-GG-264 (y toda la resurrección de E-GG-262 [5](b)) fue **RETIRADO**. La auditoría adversarial posterior probó que la resurrección era neta negativa (loop infinito + informe que nunca finaliza). Ver E-GG-265. El guard de sent_emails quedó obsoleto al remover la resurrección entera.

## E-GG-265 (2026-11-07) — La resurrección de fallos transitorios del sweep era NETA NEGATIVA (loop infinito + informe que nunca finaliza); REMOVIDA (DGG-244 F2p; mig 0671; auditoría adversarial triple)

**Contexto:** Pablo pidió "doble y triple auditoría adversarial con ángulos funcionales". Se corrió un Workflow de 3 revisores read-only sobre toda la superficie de F2p (migs 0668/0669/0670). Encontró 2 CRÍTICOS reales en la resurrección que yo había agregado — que los smokes previos (que probaban el comportamiento feliz) NO vieron:

- **CRÍTICO 1 — el "single-shot" no es durable → loop infinito.** El marcador anti-loop `[reintento tras caída]` se guardaba en `email_queue.ultimo_error`, pero `failJob()` de `dispatch-emails` (index.ts:636-647) PISA `ultimo_error` en CADA reintento y en la exhaustión. Secuencia: sweep resucita (pending, intento 10→8, marcador en ultimo_error) → dispatch reintenta 9 y 10 → al agotar, failJob setea `ultimo_error='Gmail 503…'` (SIN marcador) + `enviado_at=now()` + `status='failed'` → próximo tick `*/15` ve 'failed', sin marcador (`position=0`), error que matchea → RE-RESUCITA. El tope `enviado_at>now()-36h` tampoco cierra porque failJob refresca `enviado_at=now()` en cada exhaustión. Loop indefinido (~2 intentos/75min).
- **CRÍTICO 2 — clasificación por substring `gmail` matchea TODO.** failJob escribe `Gmail {status}: {body}` para TODA falla de envío → un 400 (dirección inválida), 403, 429 (cupo diario agotado) — PERMANENTES — caían en "transitorio" y se resucitaban. El guard `\m50[234]\M` era código muerto (el token `gmail` ya hacía match). Una dirección inválida (400 sincrónico) loopearía para siempre, sin entregar nunca (el guard de sent_emails no la frena porque nunca entra a sent_emails).
- **MENOR (consecuencia) — el informe final nunca se emite.** `reporte_tick` dispara cuando `pendientes (enviado_at is null) = 0`. Una sola fila en loop (resurrección pone `enviado_at=null`) mantiene `pendientes≥1` para siempre → el 'Informe final · Envío completado' NUNCA llega, y la fila oscila pending↔failed en EmailQueuePage sin botón Cancelar (sólo visible con estado='pendiente'). El nuevo writer (sweep) rompía a un lector pre-existente (reporte_tick).

**Causa raíz del error de diseño:** agregué un resucitador que (a) dependía de un marcador en un campo que otro proceso reescribe, y (b) clasificaba errores por substring de un mensaje libre en vez de un código estructurado. Clasificar "transitorio vs permanente" bien exigiría cambiar `failJob` (la edge, gate R7) para persistir un status/retryable estructurado.

**DECISIÓN (mig 0671): remover la resurrección entera.** Se restauró `lexph_newsletter_supresion_sweep` a supresión-sólo (terminal, sin loop posible). La tolerancia a caídas de Gmail la da el `max_intentos=10` (E-GG-262 [5](a), ~5h de reintentos con backoff) SIN piezas móviles ni riesgo; para el caso remoto de outage sostenido >5h, el fallback es MANUAL: el informe reporta los 'fallidos' y gerencia los reenvía por el feature #4 (ahora funcional, E-GG-263). **Smoke post-revert:** failed-transitorio → queda failed INTACTO (no se resucita); suprimido → cancelled. Campaña de 3027 intacta.

**Lección (la grande):** un "hardening" puede ser NETO NEGATIVO. El resucitador cubría un residuo ínfimo (outage >5h) y a cambio introducía loop infinito + informe roto + fila no-cancelable. La doble auditoría adversarial §6 lo cazó porque ejercitó el camino de FALLO REPETIDO, no sólo el happy-path del smoke. Regla capitalizada: antes de agregar un reintentador/resucitador, enumerar el ciclo de vida COMPLETO del dato bajo fallo repetido (quién reescribe cada campo del que dependo, converge el universo a estado terminal, qué lector asume terminalidad). Y: preferir el mínimo robusto (max_intentos) a la maquinaria frágil.

## E-GG-266 (2026-11-07) — Claim atómico anti doble-envío en `dispatch-emails` (resuelve el hallazgo [1] de E-GG-261) + §6 completa (DGG-244 F2q; migs 0672/0673; edge dispatch-emails v35)

**Contexto:** el hallazgo [1] de E-GG-261 (doble-entrega por concurrencia TOCTOU) fue diferido por Pablo a una sesión aparte porque toca la edge money-crítica `dispatch-emails` (gate R7 · reference_edge_deploy_drift_r7). Se retomó en ventana LIMPIA: 2026-11-07 00:36 ART, con el burst de 3027 del newsletter LexPH **NO en vuelo** (abre 10:00 UTC; `pending_due_now=0`, `sending=0`). Deploy cerrado antes de las 10:00 UTC.

**El bug (confirmado en el fuente):** el dispatcher seleccionaba candidatos por `enviado_at IS NULL` y escribía `enviado_at`/`status='sent'`/`email_throttle.last_sent_at` recién DESPUÉS del fetch a Gmail. No reclamaba la fila antes del envío. Si una llamada a Gmail tardaba más que el intervalo del cron `dispatch-emails-1min` (`*/1`), el tick siguiente re-seleccionaba la MISMA fila (enviado_at aún NULL, throttle aún del envío previo) → doble entrega. Severidad menor (disparador raro), real.

**El fix (edge, dispatch-emails/index.ts):**
- **CLAIM ATÓMICO** antes del fetch a Gmail (justo después del OAuth, último gate que puede `failJob`): `UPDATE email_queue SET status='sending', sending_started_at=now() WHERE id=:id AND enviado_at IS NULL AND status<>'sending' RETURNING id`. Postgres serializa el lock de fila; el perdedor re-evalúa el WHERE contra la versión ya `'sending'` → 0 filas → `claim_lost`, no envía. El estado `'sending'` y la columna `sending_started_at` existían desde mig 0006, SIN uso — el fix los activa.
- Candidate SELECT agrega `.neq('status','sending')` (no re-selecciona lo ya reclamado en vuelo).
- **Watchdog** (RPC `public.email_queue_watchdog_reclaim`, mig 0673) corre en CADA tick: reclama filas `'sending'` huérfanas (invocador muerto entre claim y desenlace) **CONSUMIENDO un intento**; al agotar `max_intentos` → `'failed'` terminal. Depende sólo de `sending_started_at`, columna que únicamente escribe esta edge (verificado contra pg_proc/pg_trigger/grep).
- `failJob`: ambas ramas limpian `sending_started_at` + guard `.is('enviado_at', null)` (E-GG-264: nunca pisar un `'sent'`); la rama de reintento libera el claim (status→`'pending'`).
- Rama de éxito limpia `sending_started_at`.
- **Poison-guard:** armado del MIME (`buildMimeMessage`/`base64UrlEncode`) en try/catch → `failJob` (un valor que haga lanzar `encodeURIComponent` ya no deja la fila colgada en `'sending'`).
- Piso por-destinatario (E42) ahora cuenta también lo `'sending'` en vuelo, no sólo `'sent'` (cierra un hueco pre-existente del piso de 5 min que la concurrencia del claim hizo visible).

**El fix (DB, "misma pasada" · nota de E-GG-265):** `private.lexph_newsletter_reporte_tick` deriva entregados/fallidos cruzando `sent_emails` como **fuente de verdad de entrega** (una fila entregada que `failJob` pisó a `'failed'` se cuenta ENTREGADO), a nivel **DESTINATARIO** (distinct `to_email`, colapsa reenvíos #4 que reusan el slug) y **PARTICIONANDO** el universo terminal (ningún destinatario no-entregado queda fuera de cancelado/fallido; cubre el `cancelar()` de UI que deja `status='pending'`). migs **0672** (v1: cruce sent_emails + índice parcial `idx_email_queue_sending`) → **0673** (v2: recipient-level + partición + watchdog RPC).

**Gate R7:** la edge deployada v34 se bajó con `get_edge_function` y resultó **byte-idéntica** al repo (función self-contained, sólo importa `esm.sh/@supabase/supabase-js`, SIN deps `_shared` aplanadas → el pipeline de drift de reference_edge_deploy_drift_r7 NO aplica a esta función). No hubo drift que reconciliar. Deploy con `verify_jwt=false` (DGG-113: con `true` la plataforma 401-ea el bearer del cron antes del código → el dispatch se frena mudo).

**Doble auditoría §6 (3 agentes estáticos en paralelo + EJERCITAR e2e en BD):** el núcleo (claim, watchdog, fan-out, migración) verificado correcto por los 3. Hallazgos, TODOS saldados en el chunk:
- **A#8** — piso por-destinatario ciego a `'sending'` → incluido en el chequeo de recencia.
- **A#9 / C-B** — el watchdog inline NO consumía `intento` → un invocador que muere DETERMINÍSTICAMENTE en cada intento (envío que cuelga hasta el tope ~150s de la edge → kill antes de `failJob`) loopearía claim→crash→reclaim sin converger, y el "Informe final" (dispara con pendientes=0) NUNCA se emitiría (clase E-GG-265 por otra vía) → watchdog convertido a RPC con circuit-breaker (consume intento + exhausta a `'failed'`).
- **A#9** — excepción "veneno" post-claim escapaba `failJob` → try/catch del MIME.
- **A#11** — cancels pre-claim (`blocked_dead`/`suppressed`) sin guard `enviado_at` → agregado `.is('enviado_at', null)`.
- **B1** — `reporte_tick` doble-contaba el reenvío manual #4 (2 filas mismo to_email+slug) → conteo distinct-destinatario.
- **B2** — `cancelar()` de UI deja `status='pending'` → subconteo en el informe → partición vía `ultimo_error ~ 'cancel%'` (robusto sin depender del front).

**Residuales DOCUMENTADOS (no fixeables sin más):**
- **At-least-once:** si el proceso MUERE entre el 200 de Gmail y la marca de `enviado_at`, el watchdog revive la fila → re-envía → 1 duplicado. NO es regresión (la edge vieja tenía ventana MÁS ancha: cualquier Gmail >60s); el watchdog es necesario para converger. Eliminarlo exige una idempotency key de proveedor (Gmail no la expone trivial) — residuo honesto at-least-once.
- **Carrera cosmética `cancelar()`↔envío:** `'sending'` se muestra `'pendiente'` en EmailQueuePage (el botón Cancelar queda habilitado); cancelar en los segundos de envío y que Gmail responda OK → la rama de éxito pisa a `'sent'` y el cancel se pierde. El mail se entregó igual; ventana diminuta; pre-existente. (El display `'cancelado'`→`'fallido'` de la vista `v_email_registro` es un quirk pre-existente, fuera de scope.)

**EJERCITAR e2e (BEGIN / RAISE EXCEPTION / ROLLBACK, 0 residuo verificado):**
- claim: 1er UPDATE reclama 1 fila, 2º reclama 0 (ya `'sending'`); fila queda `'sending'` con `sending_started_at`.
- watchdog RPC: huérfana intento0→`pending`/int1 (reclaimed=1); huérfana int9/max10→`failed`/int10/`enviado_at` set (exhausted=1); `'sending'` fresca intacta.
- reporte_tick v2: 6 destinatarios → entregados 3 (incl. uno `'failed'` con registro en sent_emails, y un reenvío #4 colapsado), fallidos 1, cancelados 2 (incl. un `cancelar()` que dejó `status='pending'`), bajas 1.

**Lección:** (1) una cola drenada por cron fire-and-forget necesita claim atómico ANTES del efecto externo. (2) Un watchdog/reclamador debe CONSUMIR el presupuesto de reintentos (converger a terminal), si no reabre la no-convergencia de E-GG-265 ("informe que nunca finaliza") por otra puerta. (3) Sin idempotency key de proveedor, at-least-once es el techo honesto: el claim elimina el doble-envío por LENTITUD (el caso real), no por muerte-del-proceso-post-entrega.
## E-GG-267 (2026-11-07) — El newsletter LexPH enviaba a 153 direcciones SINTÉTICAS `no-figura-<matricula>@padron.invalid` (matriculados "NO FIGURA" del padrón PBA, sin email real) → rebote garantizado + flood de avisos "Rebotó un email" a gerencia (DGG-244 F2; migs 0675_egg267 / 0676_egg267)

> **Nota de colisión de sesiones paralelas (CONSOLIDADA):** este bug se trabajó en simultáneo con la F2q (claim atómico de `dispatch-emails`) de otra sesión local. Ambas tomaron ID `E-GG-266` y números `0672`/`0673` a la vez; la F2q se aplicó/mergeó primero (version-timestamps 20261107_0350/0410 vs mis _1500/1515). **Resolución (por precedencia):** la F2q conserva **E-GG-266** + `0672_dgg244_f2q`/`0673_dgg244_f2q`; ESTE bug se **renumeró a E-GG-267 + `0675_egg267`/`0676_egg267`** (archivos `git mv`, comentarios internos, `schema_migrations.name` y el `ultimo_error` de las 147 canceladas, todo alineado a 267/0675/0676). Prod ya tenía ambos sets aplicados sanos — esto fue higiene de repo/bookkeeping, sin re-aplicar ni tocar el edge. **Cruce en `lexph_newsletter_reporte_tick`:** la F2q lo reescribió a v2 (cruza `sent_emails` como fuente de verdad + nivel destinatario + partición); cuando este fix trajo el cuerpo VIVO ya estaba esa v2, así que la reprodujo + agregó sólo `and to_email not like '%.invalid'`. BD en estado mergeado correcto (v2 + filtro, verificado vivo). En un `db reset`, `0673_dgg244_f2q` (reporte v2) aplica antes que `0676_egg267` (v2+filtro) → mi versión queda final → consistente.

- **Síntoma:** Pablo recibió "un montón" de avisos internos *"Rebotó un email a no-figura-290706@padron.invalid"* (motivo: "no encontramos el dominio padron.invalid"). No eran de captación como parecía.
- **Causa raíz:** `.invalid` es el TLD reservado (RFC 2606, nunca resuelve) que el import del padrón PBA (DGG-220) usa como **placeholder** para los matriculados SIN email ("NO FIGURA" → `no-figura-<matricula>@padron.invalid`) — correcto para no mailear a una persona real por error. PERO el import de audiencia del newsletter `lexph_importar_audiencia_inicial()` (mig 0664, Frente B opt-out) validaba el email de `prospectos` **sólo por SINTAXIS** (`^[^@]+@[^@]+\.[^@]+$`) → esas 153 direcciones (sintácticamente válidas, nunca entregables) entraron como suscriptores `estado='confirmado'`. El goteo `lexph_newsletter_enviar(uuid,timestamptz)` (0663/0665) sólo filtra `estado='confirmado'` + `NOT EXISTS email_suppression` → las encoló. **153 en cola:** 6 enviadas→rebotadas (6 avisos), 147 pendientes. El harvester `email-bounce-harvester` (index.ts:564) avisa a gerencia **por email, uno por rebote**, con copy transaccional ("Verificá la casilla del cliente") inadecuado para un envío masivo. El 100% del ruido de rebotes del día = estas sintéticas; 0 rebotes reales.
- **Fix (mig 0675, todo DB-layer):** **(1) GUARD en el import** — `and lower(btrim(email)) not like '%.invalid'` en ambos `src` (cliente+captación) → raíz de la prevención, ninguna sintética vuelve a entrar. **(2) LIMPIEZA idempotente:** supresión universal de las .invalid (`email_suppression`, motivo=`'invalida'` — NO `'bounce'`, para no inflar la tasa de rebote de reputación); baja de los 153 suscriptores (`estado='baja'`); cancelación de las 147 pendientes en `email_queue`; archivado de las 6 campanitas ya emitidas. **NO se tocó el send-path vivo** `lexph_newsletter_enviar(uuid,timestamptz)`: ya filtra supresión → con las 153 suprimidas + en baja queda triplemente excluido; tocar esa función en plena campaña sólo agregaría riesgo.
- **Lección R16 re-capitalizada:** mi primer intento fue `CREATE OR REPLACE FUNCTION lexph_newsletter_enviar(p_edicion_id uuid)` — pero la firma VIVA es `(uuid, timestamptz)` (0665 extendió la firma). Eso iba a crear un **overload ambiguo paralelo** (justo E-GG-37). `apply_migration` abortó atómico en el `COMMENT ON FUNCTION ... (sin args)` → "function name is not unique". Sano. Confirmó: al tocar una RPC, traé la firma VIVA (`pg_get_functiondef`/`pg_proc`) antes de `CREATE OR REPLACE`, nunca asumas la de la migración original.
- **Verificación:** smoke e2e R18 (`DO`+`RAISE` rollback): import con 1 prospecto real + 1 sintético → `{clientes:0, captacion:1}`, real_importado=1, **invalid_importado=0**. Post-estado: 0 sintéticas mailables, 153 baja+suprimidas, 147 canceladas, 0 campanitas vivas, **0** otros patrones no-entregables (.test/.example/.localhost/`@example.*`/doble-punto) en la audiencia, audiencia real **2873** intacta goteando.
- **§6 adversarial (3 agentes read-only) → 4 fixes DB-only de cierre (mig 0676):** **(C#7)** `email_bloqueado_total` no reconocía `motivo='invalida'` → una sintética ya rebotada se filtraba al banner "Emails Rebotados" del Inicio de gerencia → se sumó `'invalida'` a los motivos de bloqueo (refuerza también al dispatcher). **(A#5)** `lexph_suscribir` (opt-in anon) no chequeaba supresión antes de encolar → un `.invalid` en baja se "resucitaba" y encolaba confirm (fila muerta, el dispatcher la cancelaba, no rebotaba) → guard temprano de supresión/`.invalid` (no-op silencioso). **(B#4c+B#4b)** el `lexph_newsletter_reporte_tick` vivo estaba adelantado al repo (drift R6; re-aplicar 0665 reportaría 147 "bajas" falsas) → se versionó el cuerpo vivo + se excluyó `%.invalid` del total/cancelados del informe. **(B#2)** las 153 filas sintéticas inflaban el contador "Bajas" del panel (no es churn; no hay FK) → eliminadas de `lexph_suscriptores` (preservadas en `prospectos` + `email_suppression`). Smokes R18 verdes: C#7 `email_bloqueado_total('…invalid')=true` + 0 leak al banner; A#5 invalid→0 encolado/0 resucitado, real→1 encolado, reporte_tick OK; panel bajas 154→1. El fan-out confirmó que el **dispatcher (`dispatch-emails`) es el sentinela final**: cancela cualquier destinatario suprimido antes de enviar, pase lo que pase aguas arriba.
- **Aperturas/clicks:** NO se registran para el newsletter (`sent_emails.opened_at/clicked_at/delivered_at` = NULL en 140/140; envío por Workspace sin pixel de tracking).
- **Pendiente flaggeado (R7):** el roll-up de rebotes de campaña masiva al informe de la edición (en vez de 1 email/dirección por el harvester, con copy de cliente) es mejora que toca el edge money-adjacent `email-bounce-harvester` → requiere procedimiento R7 (bajar/diff/deploy/observar). Hoy el ruido quedó en 0 (sintéticas cortadas en origen). Ver PROJECT_STATUS §5.
- **Fecha / módulo:** 2026-11-07 · DGG-244 F2 / LexPH newsletter · migs 0675_egg267 / 0676_egg267.

## E-GG-268 (2026-11-08) — El formulario público de la DDJJ mostraba un bloque "Encabezado" fantasma (campos basura del builder fugados a producción) + la planilla de consorcios aceptaba cualquier archivo (DGG-246, obs 4 y 3/5/6 de JL)
- **Síntoma:** José Luis (doc "Sistema Gestion Global") marcó dos cosas en el trámite DDJJ: (a) un bloque **"Encabezado"** con *"Archivo para descargar (sin archivo cargado)"* + *"Adjuntar archivo"* — "¿para qué es?"; (b) en la planilla de "Listado de consorcios administrados (planilla completa)" llegaron **PDFs** ("RENOVACION 2026.xlsx - Hoja1.pdf", "factura_0020-73529075.pdf") en vez del Excel — y un PDF no sirve para presentar al RPAC.
- **Causa raíz:** (a) El motor de formularios es dinámico (render de TODO `formularios.schema`). En `ddjj-anual`, sección "Identificación", habían quedado **5 campos autogenerados por el builder y nunca configurados ni borrados**: `textarea_9` (textarea "Descripción"), `separator_10`, `heading_12` (title **"Encabezado"**), `file_download_13` ("Archivo para descargar" sin URL → placeholder "(sin archivo cargado)"), `file_14` ("Adjuntar archivo"). Los saltos de numeración (9→10→12) delatan campos agregados y borrados durante la edición. El comentario de `FileDownloadCard` que decía "sólo se ve en preview" era FALSO: el runner público los renderizaba. (b) El campo `planilla_consorcios_completa` tenía `accept:null` → el picker dejaba elegir cualquier cosa y **ni el cliente ni el edge miraban `field.accept`** (sólo la whitelist global de MIMEs, que incluye PDF). Restringir de verdad exigía tocar código, no sólo el `accept` del schema.
- **Fix (DGG-246, mig 0680 + FormularioRunner + edge submit-formulario v16):** (a) **eliminados** los 5 campos basura del schema de `ddjj-anual` (snapshot previo a `formulario_versiones`, reversible). Barrido §6: eran los ÚNICOS campos basura / `file_download` sin URL de todo el catálogo. (b) **`accept:[".xlsx"]`** + hint reforzado en `planilla_consorcios_completa` de los 3 forms (ddjj-anual/renovacion-rpac/matriculacion-rpac) + **subtitle** de obligatoriedad de formato en la DDJJ; y **validación REAL por-campo** espejada cliente (`motivoRechazoAdjunto(f, field.accept)` + `extensionesPermitidas`) y edge (`extsPermitidas`/`extDe` en el loop de archivos) → un PDF en ese campo se rechaza con "acepta únicamente XLSX", aunque se intente por drag&drop o payload crafteado. La whitelist GLOBAL (con `.xls`) NO se tocó: la restricción `.xlsx`-only es por-campo. El `auto_attach` del modelo (que adjunta `…modelo.xlsx` si se tilda "no administro consorcios") pasa el filtro (.xlsx).
- **Verificación:** edge EJERCITADO con POST crafteado real — TEST 1: PDF llamado `"RENOVACION 2026.xlsx - Hoja1.pdf"` (el caso EXACTO de JL, nombre engañoso) → 422 "…no tiene el formato correcto. Este campo acepta únicamente XLSX" (extrajo la extensión real `pdf`); TEST 2: `.xlsx` → sin error de formato (aceptado). Ambos 422 antes del insert (0 submissions creadas). Schema vivo verificado (junk=0, accept=[".xlsx"], subtitle presente en los 3). tsc limpio. Edge v29 ACTIVE verify_jwt=true (reconciliado drift R7: el header del repo decía v14 pero YA tenía el bloque `date` de v15/DGG-218 — verificado marcador a marcador; bump a v16).
- **Prevención:** al cerrar un formulario en el builder, revisar que no queden campos con nombres autogenerados (`<tipo>_<n>`) sin configurar. Un `file_download` sin `download_url` en un form activo es sospechoso. Para restringir tipos de archivo de un campo, `accept` en el schema NO alcanza: hay que mirar `field.accept` en el runner Y en el edge (son la capa que bloquea de verdad).
- **Fecha / módulo:** 2026-11-08 · DGG-246 / formularios públicos RPAC-DDJJ · mig 0680 · FormularioRunner.tsx · submit-formulario v16.

## E-GG-269 (2026-11-10) — La PWA instalada abría SIEMPRE en el login y no rebotaba al usuario ya logueado → el cliente "volvía a entrar" en cada apertura (DGG-247)

- **Síntoma:** José Luis reportó que, estimulando a los clientes a instalar la app (PWA), cada vez que la abrían tenían que loguearse de nuevo — igual en Chrome y en Safari. Daba la sensación de que no había "recordarme" / que no se sostenía la sesión.
- **Causa raíz:** NO era la sesión, ni el storage, ni config de Supabase. Verificado contra el server (683 sesiones de rol administrador): **0 con time-box** (`not_after`), **476 refrescadas +2h** y **370 +1 día** después de crearse, vida máx. **2184h ≈ 91 días** → el `refresh_token` guardado en `localStorage` sobrevive el cierre de la app y rota solo; la auth (`AuthContext`, fixes E-GG-07/144/155/155b) funciona perfecto. El service worker tampoco toca `localStorage` (sólo Cache API, e ignora Supabase). El bug era de **RUTEO**: `public/manifest.json` tiene `start_url:/ingresar`, así que la PWA abre siempre en el login; y `LoginPage` (ruta `/ingresar`) **no** tenía guard que rebotara al usuario ya autenticado (a diferencia de `/`→`RoleHomeOrLanding` y de `Protected`). Resultado: el cliente con sesión viva veía el formulario igual y re-tipeaba → cada `signInWithPassword` creaba una sesión nueva (de ahí las 683) mientras las viejas seguían vivas meses. Mismo efecto en TODO navegador porque es lógica de la app, no del browser — por eso pasaba en Chrome y Safari por igual.
- **Fix (DGG-247, `src/modules/auth/pages/LoginPage.tsx`):** guard al inicio del componente, calcado del patrón de `RoleHomeOrLanding`: (1) hash de recovery → `<Navigate to="/restablecer">`; (2) `authLoading` → `<BrandLoaderScreen/>` (el refresh del token en el cold-start es async; evita el "flash" del formulario con sesión viva); (3) sesión sana (`session && !profileMissing && !profileLoadFailed && !accesoRevocado` + perfil cargado) → `<Navigate to="/" replace>`, que mapea rol→panel (única fuente del mapeo, no se duplica — R14/R15); si no hay sesión, el login como siempre. NO se tocó la maquinaria de auth, ni el `manifest.json`, ni el service worker. `start_url:/ingresar` se mantiene a propósito: con el guard, el logueado rebota al panel y el deslogueado ve el login directo (mejor para una app de clientes que mandarlo a la landing de marketing).
- **Verificación (OK · 2026-11-10):** build Vercel READY `dpl_F6vP…` (gate de `tsc`; lo local se colgó por iCloud). Prueba en vivo en prod con gerente QA efímero (creado por SQL, luego borrado — 0 filas QA, verificado): **deslogueado** `/ingresar` → formulario (sin regresión); **logueado** `/ingresar` → rebota a `/gerencia` (URL=/gerencia, panel renderizado, NO el form), en **desktop y mobile 375px**; consola sin errores. Fan-out §6: las 8 referencias a `/ingresar` en `src` revisadas una a una — ningún flujo depende de mostrar el login a un usuario con sesión sana (las de error screens corren con sesión ya nula por `signOut`) → cero regresión.
- **Prevención:** toda ruta pública de "entrada" (login, signup) debe rebotar al usuario ya autenticado — es la contracara del guard `Protected`. Al definir el `start_url` de una PWA, asumir que SIEMPRE se entra por ahí también con sesión viva y verificar el rebote.
- **Fecha / módulo:** 2026-11-10 · DGG-247 / auth · `src/modules/auth/pages/LoginPage.tsx`.

## E-GG-270 (2026-11-12) — La agenda-calendario del gerente mostraba los vencimientos DECLARADOS (client-only) como "Vencimiento: Otro" (DGG-248)
- **Causa raíz:** la rama `'vencimiento'` del view `vw_agenda_unificada` filtraba sólo `estado IN ('vigente','vencido')`, sin excluir `origen='declarado'`. Las filas declaradas son client-only (recordatorios regulatorios del cliente, no servicios contratados con GG — por eso el edge no le hace push al gerente, DGG-231), pero el calendario personal de cada gerente las listaba igual, para 106-181 clientes. Encima el CASE del título sólo mapeaba tipos legacy → TODAS las declaradas (y también `renovacion_rpac`/`curso_actualizacion` oficiales) caían en el ELSE "Otro". Al universalizar la materialización (DGG-248) el leak se multiplicaba ~4x.
- **Fix (mig 0682):** `CREATE OR REPLACE VIEW vw_agenda_unificada` con `AND COALESCE(v.origen,'') <> 'declarado'` en la rama vencimiento + CASE extendido (renovacion_rpac, curso_actualizacion, curso_rpa_caba dejan de verse como "Otro").
- **Prevención:** todo lector NUEVO o PRE-EXISTENTE de `vencimientos` que sea superficie de GERENCIA debe excluir `origen='declarado'` (son R14 AUTO/derivadas, client-only). Es el patrón fan-out §6(a): el bug vive en el lector viejo que no filtra.
- **Fecha / módulo:** 2026-11-12 · DGG-248 · `vw_agenda_unificada`.

## E-GG-271 (2026-11-12) — KPI "vencimientos en 30d" del Inicio de gerencia no cuadraba con la grilla/widget de abajo (patrón R19) (DGG-248)
- **Causa raíz:** `kpis_dashboard_global` contaba `vencimientos_proximos` (vigentes a 30 días) SIN excluir `origen='declarado'`, mientras la grilla `proximos_vencimientos` y el `ProximosVencimientosWidget` del MISMO home SÍ los excluyen. El strip decía "N en 30d" y el widget listaba N-8 → el gerente clickeaba y no encontraba las que el número prometía (invisibles en toda superficie de gerencia por diseño). Pre-existente; DGG-248 lo agranda.
- **Fix (mig 0682):** `AND COALESCE(origen,'') <> 'declarado'` en el COUNT de `v_vencimientos_proximos`.
- **Prevención:** R19 — un contador y la lista a la que lleva deben calcular sobre el MISMO universo/filtro.
- **Fecha / módulo:** 2026-11-12 · DGG-248 · `kpis_dashboard_global`.

## E-GG-272 (2026-11-12) — El buscador global de gerencia devolvía hits fantasma de vencimientos declarados (DGG-248)
- **Causa raíz:** el bloque `'vencimiento'` de `busqueda_global` no excluía `origen='declarado'`. Un staff que buscaba "ddjj"/"curso"/un cliente obtenía las filas declaradas con deep-link `/gerencia/vencimientos?vencimiento=<id>`, pero la grilla destino las excluye → el resultado abría una grilla que no contenía esa fila.
- **Fix (mig 0682):** `AND COALESCE(v.origen,'') <> 'declarado'` en el bloque de vencimientos.
- **Fecha / módulo:** 2026-11-12 · DGG-248 · `busqueda_global`.

## E-GG-273 (2026-11-12) — El invariante "1 sola fila declarada activa por (admin,tipo)" era sólo procedural; vector de duplicado por marcar_renovado (DGG-248)
- **Causa raíz:** el roll anual del motor declarado asume ≤1 fila `(admin,tipo)` vigente/vencida con `origen='declarado'`, pero no había constraint que lo garantizara. `marcar_renovado()` hacía INSERT(vigente)→UPDATE(viejo→renovado), dejando 2 'vigente' un instante; en la corrida siguiente el UPDATE del sync pondría AMBAS en la misma fecha → duplicado real. Probabilidad baja (la grilla oculta las declaradas, el staff casi no las renueva), pero DGG-248 multiplica ~4x las filas.
- **Fix (mig 0682):** (a) reordenar `marcar_renovado` (UPDATE→renovado PRIMERO, INSERT después → nunca 2 activos simultáneos); (b) índice único parcial `ux_venc_declarado_activo (administracion_id, tipo) WHERE origen='declarado' AND estado IN ('vigente','vencido')`. Pre-check de 0 duplicados en la misma migración (guard que aborta si hubiera).
- **Prevención:** un invariante que todo un motor asume debe tener garantía DB (índice/constraint), no sólo convención.
- **Fecha / módulo:** 2026-11-12 · DGG-248 · `vencimientos` / `marcar_renovado`.

## E-GG-274 (2026-11-12) — El aviso declarado afirmaba "según los datos que cargaste" a 106 matriculados que nunca cargaron nada (DGG-248)
- **Causa raíz:** la familia `_declarada` fusiona filas DECLARADAS por el cliente y filas INFERIDAS (certeza='inferido') de su matrícula. El copy ("SEGÚN TUS DATOS" / "Según los datos que cargaste en tu perfil" en el email, "Según tus datos…" en el push, badge 'Datos declarados · Lo calculamos a partir de los datos que cargaste' en la ficha) afirmaba una acción del cliente. De 157 matriculados, 121 nunca declararon nada → la DDJJ-de-marzo se infiere de la matrícula que tiene GG. Hoy afectaba a pocas filas; DGG-248 lo volvía un envío masivo deshonesto.
- **Fix (mig 0683 + edge v24 + frontend):** voz de calendario para TODA la familia declarado (honesta para los 121 inferidos y cierta para los 36 que declararon). Email: kicker→'TU AGENDA REGULATORIA', "Según el calendario regulatorio de tu matrícula, {{frase_estado}}", "Si ya la presentaste, cargá la fecha en tu ficha". Push (edge dispatch-vencimientos): "Según el calendario de tu matrícula, … Si ya la presentaste, cargá la fecha en tu ficha". Ficha (`CertezaBadge.inferido`): label 'Agenda regulatoria' + hint "Lo calculamos a partir de tu matrícula y el calendario regulatorio del RPAC" + entrada en la leyenda.
- **Prevención:** antes de escalar un envío, verificar que su voz sea cierta para el caso MÁS adverso (acá: el que nunca declaró), no para el típico.
- **Fecha / módulo:** 2026-11-12 · DGG-248 · `email_templates` / `dispatch-vencimientos` / `CertezaBadge.tsx` / `PortalFichaRegulatoriaPage.tsx`.

## E-GG-275 (2026-11-12) — El lanzamiento del newsletter LexPH avisaba por email pero NO en el portal del cliente (banner/campanita/push nunca construidos) (DGG-244 F2r)
- **Causa raíz:** el ciclo del newsletter (F2d-B) sólo construyó el canal EXTERNO (email a los suscriptores, incluidos clientes + captación como opt-out). Las superficies IN-APP del cliente —banner en el home, campanita, push— se hablaron pero **nunca se construyeron**: grep del portal = cero referencias a lexph/newsletter; `lexph_newsletter_enviar` sólo encola email (la única campanita/push del newsletter es el reporte interno al gerente). Un cliente reportó que en el home de su portal no tenía acceso para leer la edición (la N°2 se había enviado el 07/11 a 185 clientes). Clásico fan-out §6(a)/matriz-estado×superficie: el evento "lanzamiento" pegaba en una superficie (email) y faltaba en las otras (banner/campanita/push).
- **Fix (mig 0684, DGG-244 F2r):** reusar el sistema de Comunicaciones (banner+campanita+push+dismiss ya existentes). Nuevo RPC `lexph_edicion_avisar_portal` crea+envía una comunicación `canal_email=false`/`push`+`campanita`/`cta_url='/lexph'` a los clientes suscriptos (los que reciben el mail, menos suprimidos), idempotente por `lexph_ediciones.portal_comunicacion_id`, wired (guarded) a `lexph_newsletter_enviar`. Cero frontend nuevo. Banner "hasta clic o X" por edición/cliente (decisión de Pablo).
- **Prevención:** cuando un evento debe notificar por varios canales (mail + in-app), verificar la **matriz evento × superficie** completa — el bug vive en la celda que nadie cableó. Un envío de email "exitoso" no implica que el cliente lo vea donde lo busca (el portal).
- **Fecha / módulo:** 2026-11-12 · DGG-244 F2r · `lexph_edicion_avisar_portal` / `lexph_newsletter_enviar` / reusa `comunicaciones`.

## E-GG-276 (2026-11-13) — Deshacer desde caja el pago de una obligación de egreso dejaba la obligación "pagada" con el movimiento anulado/revertido (desync obligación↔caja) (DGG-249)
- **Síntoma (detectado por auditoría §6, no en prod):** al barrer el fan-out del nuevo movimiento `origen='pago_egreso'` (DGG-249 chunk 1), se encontró que un gerente podía ir a la caja/movimientos y `Anular` o `Revertir` ese movimiento. Reproducido e2e: tras `fz_anular_movimiento(mov_pago)` la obligación quedaba `estado_pago='pagado'` / saldo 0 mientras el movimiento de caja quedaba `anulado` → la obligación decía "pagada" y la caja decía que la plata nunca salió. Viola consistencia contable (una sola verdad).
- **Causa raíz:** el pago de una obligación se vincula por `egreso_pagos` (imputación N:N), NO por `movimiento_imputaciones`. El trigger `egreso_recalcular_saldo` corre sobre `egreso_pagos`, no sobre `movimientos.estado`; y el guard de `fz_anular_movimiento`/`fz_revertir_movimiento` ("si tiene imputaciones usar revertir") sólo mira `movimiento_imputaciones` → no atrapaba al pago de egreso. Anular/revertir el movimiento no tocaba `egreso_pagos`, así que la obligación no recalculaba. Además no existía NINGUNA vía para deshacer un pago (`anular_egreso` bloquea las obligaciones con pagos) → un pago equivocado quedaba trabado para siempre.
- **Fix (mig 0688, simétrico con la reversión de cobranzas del modelo de ingresos):** (1) `fz_anular_movimiento` y `fz_revertir_movimiento` ahora bloquean con `22023` cualquier movimiento que sea pago de una obligación (`EXISTS egreso_pagos`), con mensaje "Deshacé el pago desde Finanzas › Obligaciones de pago"; (2) nueva RPC `revertir_pagos_egreso(p_egreso_id, p_motivo)` (SECURITY DEFINER, staff) que deshace de forma atómica el/los pago(s): borra `egreso_pagos` → el trigger AFTER DELETE recalcula la obligación a impaga/parcial, y anula el/los `movimientos` de pago (salen de caja, KPIs, sábana y rendición por `estado='anulado'`). Frontend: botón "Deshacer pago" en `ObligacionesPage` para obligaciones con pagos (saldo < total) + `revertirPagosEgreso` en `egresos.ts`. Sin doble-conteo (el mov anulado queda excluido de la rendición del partner). A la fecha había 0 filas en `egreso_pagos`, así que los guards no afectan ningún movimiento pre-existente (incluidos los 128 egresos de caja históricos): regresión = 0.
- **Verificación (OK · 2026-11-13):** 5 baterías e2e (43 escenarios, `BEGIN`/`DO`+`RAISE` rollback). Específicas del fix: anular/revertir de caja sobre pago_egreso → bloqueado; `revertir_pagos_egreso` full y parcial → obligación vuelve a impaga, mov anulado, `egreso_pagos`=0; `anular_egreso` funciona recién después de deshacer; el KPI `egreso_pagado_periodo` baja exactamente el monto deshecho (mov anulado excluido); revert sobre impaga → error; non-staff → 42501. R16 (0 overloads) y R17 (0 violaciones) verdes.
- **Prevención:** al agregar un TIPO/ORIGEN nuevo de movimiento (o cualquier dato con ciclo de vida propio), barrer el fan-out de TODOS los consumidores pre-existentes que lo pueden mutar (anular/revertir/editar), no sólo los que lo leen. El bug vive en el consumidor viejo que ignora el vínculo nuevo (acá: `egreso_pagos`). Patrón §6(a).
- **Fecha / módulo:** 2026-11-13 · DGG-249 · `fz_anular_movimiento` / `fz_revertir_movimiento` / `revertir_pagos_egreso` / `ObligacionesPage.tsx` / `egresos.ts`.

## E-GG-277 (2026-11-13) — Los proveedores frecuentes se podían crear pero NO editar ni eliminar (GAP R14) (DGG-251)
- **Síntoma:** JL dio de alta un proveedor y tipeó mal "fa"; no había ninguna pantalla ni acción para corregirlo o borrarlo. El catálogo `proveedores_frecuentes` se alimenta inline desde el modal de egresos (INSERT) y se lista para autocompletar, pero no tenía edición/baja → un error de tipeo quedaba para siempre.
- **Causa raíz:** GAP de paridad control↔dato (R14): `proveedores_frecuentes` (mig 0394) nació con grants `SELECT, INSERT` y sin UI de gestión. Como es un catálogo "meramente informativo" (el nombre se denormaliza en `egresos.proveedor_nombre` y en la descripción de caja; `proveedor_id` es FK blanda `ON DELETE SET NULL`), editar/borrar es seguro pero nunca se construyó el control.
- **Fix (DGG-251, mig 0692 + `ProveedoresPage`):** pantalla de gestión en Finanzas + 4 RPCs SECURITY DEFINER staff-gated: `uso` (preview), `renombrar` (RETROACTIVO — actualiza catálogo + `egresos.proveedor_nombre` + descripciones de caja por prefijo exacto, para no partir la cuenta corriente), `set_activo` (soft-delete reversible) y `eliminar` (sólo si uso=0; si tiene movimientos, dirige a Desactivar). Editar muestra el impacto antes de confirmar.
- **Prevención:** todo catálogo/lookup que un usuario pueda ALIMENTAR (inline o no) necesita también su control de edición/baja desde el día 1 — no sólo alta + lectura (R14 aplica a catálogos, no sólo a columnas de grilla). Un dato que se puede crear y no corregir es deuda.
- **Fecha / módulo:** 2026-11-13 · DGG-251 · `proveedores_frecuentes` / `ProveedoresPage.tsx` / `finanzas.ts`.

## E-GG-278 (2026-11-14) — Tras el rediseño premium, algunos banners se veían pálidos/ilegibles: `[data-gg-remind]` de gg-theme.css pisaba el degradé oscuro (DGG-254)
- **Síntoma:** en la prueba EN VIVO del portal, el banner "Tu agenda profesional" (PerfilRegulatorioHotCard) y el de "Activá las notificaciones" se veían con fondo pálido y texto blanco casi invisible, mientras que otros banners (ej. la HotCard de matrícula) sí mostraban el degradé oscuro premium. Build verde y preview estático no lo detectaban.
- **Causa raíz:** `src/styles/gg-theme.css` (reglas `[data-theme='gg-brand'] [data-gg] [data-gg-remind]`, líneas 1153-1187) aplica a cualquier banner con el atributo `data-gg-remind` un **fondo claro** (`linear-gradient(90deg, var(--gg-rtb,#e1f3fa), #fff 70%)`) + ícono blanco + recolor del kicker. Los banners restyleados a premium conservaron ese atributo heredado del kit → el CSS del tema ganaba (más específico) y pisaba el `bg-gradient-to-br from-brand-night…` → quedaba texto blanco sobre fondo claro. Clásico override silencioso que sólo se ve renderizado (no en build ni en un mock aparte).
- **Fix (DGG-254):** quitar `data-gg-remind`/`data-gg-remind="warn"` de los banners migrados a premium (`PerfilRegulatorioHotCard`, `DocsPendientesBanner`, `AvancesNuevosBanner`, `ActivarPushAssistant`, `PortalPushAssistant`) — el estilo ahora lo da el sistema `premiumBanner`, no el hook del tema. Los `[data-gg-notice]`/`[data-gg-alarm]` de gerencia no se tocaron.
- **Prevención:** al reemplazar el estilo de un componente que traía atributos-hook de un tema (`data-gg-*`), quitar también esos atributos o el CSS del tema sigue pisando. Y — clave — la **prueba en vivo** (no sólo build + mock) es la que lo caза: un override de CSS por specificity es invisible en `tsc`/vite y en un render aislado sin el tema `gg-brand` activo.
- **Fecha / módulo:** 2026-11-14 · DGG-254 · `gg-theme.css` / banners del dashboard del portal.

## E-GG-279 (2026-11-14) — Toqué la sección LexPH de la LANDING pública cuando el pedido era el banner de LexPH del PORTAL (DGG-254-c)
- **Síntoma:** Pablo pidió "el banner de LexPH negro con logo blanco". Interpreté mal el *dónde* y rediseñé a negro la **sección LexPH de la landing pública** (`LandingPage.tsx` fn `LexPH`). Pablo: *"no logro ver el banner de LexPH para el portal de clientes. Lo que me mostrás es el de la landing. El banner de la landing estaba perfecto. Si lo tocaste está mal."*
- **Causa raíz:** "LexPH es un banner" es ambiguo — existe (a) la sección hero de LexPH en la landing y (b) el aviso de nueva edición en el **portal del cliente** (comunicación mig 0684, `cta_url='/lexph'`, renderizada por `NovedadesBanner`). Asumí (a) sin confirmar la superficie; además (a) ya estaba aprobada/"perfecta" y no era parte del alcance de rediseño de banners del dashboard.
- **Fix:** revertir `LandingPage.tsx` EXACTO a su estado previo (commit `4773c99`; el negro nunca se publicó aprobado) y construir el banner negro+logo-blanco donde correspondía: el **portal**, como componente `LexphNovedadBanner` dentro de `NovedadesBanner.tsx` (early-return por `cta_url==='/lexph'`).
- **Prevención:** cuando un pedido de UI nombra un elemento que existe en más de una superficie (landing vs portal vs gerencia), **confirmar la superficie exacta antes de tocar** — y nunca modificar algo ya aprobado/"perfecto" que no esté explícitamente en el alcance del chunk. Capturas individuales por superficie ANTES de publicar (como pidió Pablo) hacen visible este tipo de error de destino.
- **Fecha / módulo:** 2026-11-14 · DGG-254-c · `LandingPage.tsx` (revert) + `NovedadesBanner.tsx` (banner nuevo del portal).

## E-GG-280 (2026-11-16) — La tarjeta de credenciales DDJJ de la ficha mostraría una card a medias (— / —) tras "Borrar", en vez del estado vacío (DGG-243 F5)
- **Síntoma (pre-ship, cazado en el EJERCITAR e2e):** tras borrar las credenciales DDJJ de un cliente, el nuevo `CredencialesDdjjCard` seguía mostrando la card "con datos" (Usuario —, Contraseña —, botones Editar/Borrar) en vez del estado vacío "Sin credenciales · Cargar". Nunca llegó a producción.
- **Causa raíz:** `credencial_reg_borrar` (`0651:116`) **NO borra la fila**: hace `UPDATE ... SET password_cifrada=NULL, usuario=NULL` y la **conserva** (por una eventual propuesta `prop_*` / estado del banner). Por eso `credencial_reg_meta.existe` (= "la FILA existe") sigue devolviendo `true` tras borrar. El componente usaba `meta.existe` como "hay credencial" → rama equivocada. `meta.existe` ≠ "hay datos cargados".
- **Fix:** usar `tieneDatos = !!(meta.usuario || meta.tienePassword)` como indicador de "hay credencial" (no `existe`), en las 3 ramas (header de acciones, estado vacío, footnote). Verificado en e2e: tras `borrar`, `usuario=null` + `tiene_password=false` → `tieneDatos=false` → estado vacío correcto.
- **Prevención:** el "borrado lógico que conserva la fila" es un patrón del store `credenciales_regulatorias` (lo mismo vale para ARCA: `ClaveFiscalReveal` lo esquiva con estado optimista local). Para cualquier lectura de este store, **"hay credencial" se mide por el contenido (usuario/password), no por la existencia de la fila**. La doble auditoría §6 (EJERCITAR e2e BEGIN/DO+RAISE) lo destapó en segundos; la lectura estática no lo habría visto.
- **Fecha / módulo:** 2026-11-16 · DGG-243 F5 · `CredencialesDdjjCard.tsx`.

## E-GG-281 (2026-11-16) — Coherencia de supresión cross-panel: el panel LexPH no refleja la supresión global (deuda conocida, no bloqueante) (DGG-256)
- **Síntoma:** tras la baja manual (DGG-256), un email suprimido por UNA vía (p.ej. baja en Captación, o bounce/queja) sigue mostrándose "Confirmado" con botón "Dar de baja" en el panel de Suscriptores LexPH, aunque el newsletter NO le llega. El chip "miente" sobre la entregabilidad real (§6-e aviso↔display). Análogo: el chip Estado de captación no contempla `suprimido` cuando `baja_at` es NULL.
- **Causa raíz:** la supresión es GLOBAL (`email_suppression`) pero cada panel deriva su estado de su tabla LOCAL. `listSuscriptores` (LexPH) hace SELECT sólo sobre `lexph_suscriptores` sin cruzar `email_suppression`; Captación sí deriva `suprimido` del gate global (asimetría). El envío real es fail-closed (`NOT EXISTS email_suppression` / `email_esta_suprimido`), así que **no se envía mail indebido** — es sólo display. Pre-existente (los bounces ya lo causaban); DGG-256 lo toca de cerca al crear más bajas cross-sistema.
- **Fix:** NO aplicado en v1 (acordado como deuda, no bloqueante). Cuando se retome: traer el flag de supresión al panel LexPH (cruzar `email_suppression_list`/`email_esta_suprimido` en memoria, patrón R19) → badge "suprimido" + ocultar el botón de baja aunque `estado!=='baja'`; e idealmente un botón "reactivar" (RPC gemela que borre la supresión + `UPDATE lexph_suscriptores SET estado='confirmado', baja_at=NULL`, ya que `email_reactivar` hoy no toca `lexph_suscriptores`). Re-clickear la baja es idempotente (`ON CONFLICT DO NOTHING`) y reconcilia el chip mientras tanto. · **DGG-257 (2026-11-17): RESUELTO el lado _reactivar_** — `email_reactivar` ahora SÍ des-baja `lexph_suscriptores` (mig 0695) y hay botón "Reactivar" en ambos paneles con guarda de bloqueo duro. · **RESUELTO también la mitad _display_ (ítems (1)/(2), migs 0697-0699)** — el panel LexPH ahora es suppression-aware (badge "No recibe" + botón Reactivar cuando el email está suprimido por cualquier vía aunque el estado local sea 'confirmado'), la edición muestra/confirma el envío con el conteo NETO (`lexph_confirmados_reciben`), y el informe diario usa audiencia neta. **E-GG-281 CERRADO.** Ver E-GG-283. · **El ítem (4) (re-opt-in self-service: `lexph_suscripcion_confirmar` limpiaba 'baja_usuario' pero no 'manual', y `lexph_suscribir` bloqueaba la re-suscripción de casillas soft) también CERRADO — DGG-258, migs 0700/0701, ver E-GG-284. E-GG-281 COMPLETAMENTE CERRADO (reactivar + display + re-opt-in).**
- **Prevención:** para cualquier panel que muestre "quién recibe", el estado de entregabilidad debe leerse de la fuente de verdad del envío (`email_suppression`), no sólo del estado local de la tabla. Capitalizado de la auditoría §6 (3 agentes) de DGG-256.
- **Fecha / módulo:** 2026-11-16 · DGG-256 · `LexphSuscriptoresPage.tsx` / `lexph.ts` (listSuscriptores).

## E-GG-282 (2026-11-17) — Hallazgos de la doble auditoría §6 del botón "Reactivar" (DGG-257), fixeados en el mismo chunk
- **Contexto:** al agregar el reactivar manual (inverso de la baja de DGG-256), la §6 (3 agentes + e2e) levantó hallazgos. Todos resueltos in-chunk (mig 0696) salvo una deuda de display pre-existente.
- **(A · §6-e aviso sorpresa, FIXEADO):** el trigger `trg_lexph_suscriptor_confirmado` (DGG-244) mandaba la campanita a gerencia *"&lt;email&gt; se sumó al newsletter"* en TODA transición `estado→'confirmado'` con `origen NOT IN ('cliente','captacion')`. Una **reactivación** (`baja→confirmado` vía `email_reactivar`) la disparaba como si fuera un alta nueva → mentía. **Causa raíz:** la guarda del trigger no distinguía confirmación genuina de reactivación. **Fix:** guarda extra `AND (TG_OP='INSERT' OR OLD.estado IS DISTINCT FROM 'baja')`. Verificado e2e: reactivación → 0 campanitas; confirmación genuina (`pendiente→confirmado`) → sigue avisando.
- **(#6 · propagación, FIXEADO):** los wrappers `prospecto_reactivar_manual`/`lexph_suscripcion_reactivar_staff` devolvían `{ok:true,detalle}` sin mirar `v_res.ok` de `email_reactivar` → con email vacío (`''`) reportaban éxito falso. **Fix:** `IF NOT (v_res->>'ok')::bool THEN RETURN v_res`. (Y los handlers de baja del front ahora chequean `res.data.ok`, no sólo el envelope.)
- **(#12 · drift, FIXEADO):** el set de motivos "duros" (`bounce`/`queja`/`descartado_gerencia`/`invalida`) estaba hardcodeado en 3 lugares sobre un `motivo` sin CHECK. **Fix:** helper `private.motivo_es_hard(text)` consumido por las 2 guardas. `email_bloqueado_total` NO se refactorizó (tiene su carve-out propio — ver #11).
- **(#11 · asimetría intencional, DOCUMENTADO, no es bug):** la guarda de bloqueo duro del botón NO replica el carve-out `origen='webhook' AND cliente activo` de `email_bloqueado_total` → bloquea un superconjunto estricto. Decisión: el botón es conservador (ante casilla muerta deriva al panel "Correos suprimidos"); el override consciente vive ahí. Sin impacto de datos.
- **(B · doble semántica "Contactado", DOCUMENTADO, pre-existente):** el KPI "Contactados" de captación cuenta `ultimo_mail_at IS NOT NULL`, pero el badge/filtro de fila usan `estado_captacion='contactado'`. `email_reactivar` fija `estado_captacion='contactado'` siempre, así que un prospecto reactivado que nunca recibió mail muestra badge "Contactado" sin sumar al KPI. **Cosmético/transitorio** (se auto-cura al próximo envío que setea `ultimo_mail_at`); pre-existente de `email_reactivar` (DGG-224), no introducido por DGG-257. No se tocó para no cambiar semántica de display fuera de alcance.
- **Prevención:** en todo trigger de "aviso de alta/confirmación", distinguir el alta/confirmación genuina de la **reactivación** antes de notificar (el estado previo importa). Capitalizado de la §6 de DGG-257.
- **Fecha / módulo:** 2026-11-17 · DGG-257 · migs 0695/0696 · `lexph_suscriptor_confirmado_trg`, `prospecto_reactivar_manual`, `lexph_suscripcion_reactivar_staff`, `private.motivo_es_hard`.

## E-GG-283 (2026-11-17) — Panel/edición LexPH "mentían" la entregabilidad (supresión global no reflejada) — cierre display de E-GG-281 (DGG-257)
- **Síntoma:** (a) En Suscriptores LexPH, un suscriptor `estado='confirmado'` cuyo email estaba suprimido por OTRA vía (baja en captación, rebote, queja, descarte) se veía "Confirmado" con botón "Dar de baja", aunque el newsletter NO le llega (envío fail-closed). 38 filas reales así (34 rebote + 3 descarte + 1 baja). (b) La edición mostraba/confirmaba el envío con `confirmados` crudo (p. ej. "a 2870 confirmados") mientras el envío encola el NETO (2832). (c) El informe diario interno mostraba `audiencia` cruda → "✅ COMPLETO" con pct<100.
- **Causa raíz:** cada superficie derivaba la entregabilidad del `estado` local (o del conteo crudo de `confirmado`), no de la fuente de verdad del envío (`email_suppression`). Asimetría con el envío (`estado='confirmado' AND NOT EXISTS email_suppression WHERE lower(btrim(email))=email_norm`).
- **Fix (migs 0697-0699 + front):**
  - `public.lexph_suscriptores_suprimidos()` (jsonb, SECDEF staff) → overlay {email_norm, motivo, es_hard} de los suscriptores suprimidos; el panel lo cruza en memoria (R19) → badge "No recibe" (rose hard / amber soft) + botón Reactivar cuando `estado==='baja' || suprimido`, y KPI "N no reciben" + columna CSV "Entrega".
  - `public.lexph_confirmados_reciben()` (int, SECDEF staff) = conteo NETO; `getSuscriptoresStats` lo expone como `confirmadosReciben`; la edición usa el neto en el display y el diálogo de envío ("a N (M suprimidos no reciben)").
  - `private.lexph_reporte_envio_diario` (mig 0699): `v_audiencia` NETA (mismo filtro) → el informe cierra en 100% y no miente "COMPLETO".
- **Verificación:** e2e del overlay (soft/hard/ausente/gate 42501) verde; `email_norm == lower(btrim(email))` en 0 filas divergentes (cruce JS confiable); filtro del badge/neto == filtro del envío carácter por carácter (confirmado por 2º agente); `reciben=2832 / confirmados=2870 / diff=38`.
- **Decisiones/dudas menores (documentadas, no bug):** `lexph_confirmados_reciben` gatea con `WHERE is_staff()` (devuelve 0 a no-staff, sin leak; su hermana hace RAISE — inconsistencia de contrato aceptable, y NO se puede reusar desde el cron porque no tiene JWT → el informe inlinea el filtro). Un `pendiente` suprimido muestra badge "No recibe" (correcto: no recibe igual). Normalización JS (`trim().toLowerCase()`) vs PG (`lower(btrim())`) sólo difiere en Unicode exótico (0 casos reales).
- **Prevención:** cualquier superficie que muestre "quién recibe / cuántos reciben" debe leer de `email_suppression` (la verdad del envío), no del estado local ni del conteo crudo de `confirmado`. Fan-out §6-a/e: al tocar un dato de entregabilidad, enumerar TODOS sus lectores (panel, edición display, diálogo de envío, informe diario).
- **Fecha / módulo:** 2026-11-17 · DGG-257 · migs 0697/0698/0699 · `LexphSuscriptoresPage.tsx`, `LexphEdicionPage.tsx`, `lexph.ts`.

## E-GG-284 (2026-11-19) — Re-opt-in self-service de LexPH no levantaba la supresión `manual` y bloqueaba la re-suscripción de casillas soft (ítem (4) de E-GG-281) (DGG-258)
- **Síntoma:** (a) un suscriptor bajado a mano por gerencia (`email_suppression.motivo='manual'`) que confirmaba su suscripción por el link quedaba `estado='confirmado'` pero seguía SIN recibir el newsletter (la fila `manual` sobrevivía) — el mismo "Confirmado sin recibir" que cerró el display de E-GG-283, pero ahora provocado por el propio flujo de confirmación. (b) quien se dio de baja (`baja_usuario`) o fue bajado a mano no podía volver a suscribirse desde el form público: `lexph_suscribir` respondía `{ok:true}` ("revisá tu casilla") pero no encolaba ningún mail.
- **Causa raíz:** el self-service trataba "suprimido" como binario y sólo reconocía `baja_usuario`. `lexph_suscripcion_confirmar` borraba literal `motivo='baja_usuario'` (no `manual`); `lexph_suscribir` tenía un early-return `if exists(email_suppression) return ok` que cortaba ante CUALQUIER motivo (soft incluido).
- **Fix (migs 0700+0701 + front):** criterio soft/hard unificado con `private.motivo_es_hard` (= guard de reactivar DGG-257). DURA (bounce/queja/invalida/descartado_gerencia) nunca se levanta por self-service → `confirmar` devuelve `{ok:false,estado:'bloqueado'}` sin mutar; el override consciente vive sólo en Config → Correos suprimidos (`email_reactivar`, sin guarda, staff). BLANDA (baja_usuario/manual) se levanta con un alta genuina por **doble opt-in**; clave de seguridad: el borrado de la supresión ocurre SÓLO en el `confirmar` (click en el mail = prueba de control de la casilla), NUNCA en `lexph_suscribir` (tipear un email no prueba nada). El mail de confirmación a casilla soft SALE porque el gate soft de `dispatch-emails` (§2c) aplica sólo a prospectos/administraciones, no a LexPH (`related_table='lexph_suscriptores'`, sólo pasa por el gate DURO §2b-bis) → sin tocar edges (R7-safe). `confirmar` además reconcilia confirmado+soft y manda bienvenida sólo en activación genuina (no spamea re-clicks idempotentes; el trigger de campanita no dispara en confirmado→confirmado ni baja→confirmado).
- **Hallazgo de la auditoría §6 cerrado en el mismo chunk (#1b, mig 0701):** la rama `estado='baja'` de `lexph_suscribir` mutaba la fila de la víctima (`estado→pendiente`, `baja_at→NULL`, `confirm_token` regenerado) SIN cooldown ante un request anónimo. Endurecida: NINGUNA rama muta el estado; el click en el `confirmar` es lo único que transiciona; el form sólo (re)encola el doble opt-in gateado por cooldown de 10'.
- **Verificación:** e2e BD 14/14 (matriz estado×motivo de confirmar+suscribir, rollback) + 9/9 (suscribir endurecido: baja+manual/baja_usuario no muta estado/baja_at/token + round-trip click→confirma→levanta soft; invalida ahora hard→no-op; cooldown no duplica). 3 agentes §6 → verdicto unánime "listo para prod". R16 overloads=0. tsc+build verdes. Datos reales: 13 soft (11 baja_usuario/baja + 1 manual/baja + 1 baja_usuario/confirmado) pasan de "no podían re-suscribirse" a "pueden re-optar"; 37 duros pasan de confirmar-engañoso a `bloqueado` honesto; nadie pasa de recibir→no-recibir.
- **Prevención:** la clasificación soft/hard es UNA sola (`private.motivo_es_hard`, fuente única); self-service nunca resucita duros; mutaciones de estado sólo tras prueba de control de casilla (doble opt-in). Al tocar un flujo de opt-in/supresión, correr la matriz estado×superficie (§6 2-bis b).
- **Fecha / módulo:** 2026-11-19 · DGG-258 · migs 0700/0701 · `lexph_suscripcion_confirmar`, `lexph_suscribir`, `LexphSuscripcionPage.tsx`, `lexphPublic.ts`. **E-GG-281 queda COMPLETAMENTE CERRADO** (reactivar + display + re-opt-in).

## E-GG-285 (2026-11-19) — `email_suppression_list.es_hard` clasificaba mal `invalida` → 150 casillas muertas se mostraban "Baja de marketing" en Config (heredado, destapado por la auditoría §6 de DGG-258)
- **Síntoma:** en Config → Correos suprimidos, las 150 casillas `motivo='invalida'` (el motivo más numeroso, 150 de 241) se mostraban con badge/KPI **"Baja de marketing"** (soft, ámbar) en vez de **"Casilla muerta"** (hard, rose); los dos KPIs contaban mal (hard subcontaba, soft sobrecontaba). NO afectaba envíos (el gate real `email_bloqueado_total` sí bloquea `invalida`); puramente display/KPI.
- **Causa raíz:** `public.email_suppression_list` calculaba `es_hard` con una lista literal `motivo IN ('bounce','queja','descartado_gerencia')` **sin `'invalida'`**, desincronizada de la fuente de verdad `private.motivo_es_hard` (que sí la incluye). Además `MOTIVO_LABEL` de `CorreosSuprimidosPage` no tenía claves `invalida` ni `manual` → caían al texto crudo.
- **Fix (mig 0701 + front):** `email_suppression_list.es_hard` = `coalesce(private.motivo_es_hard(s.motivo), false)` (fuente única); `MOTIVO_LABEL` suma `invalida`/`manual`. En el mismo chunk, `private.motivo_es_hard` pasó de blacklist a **whitelist-de-soft** (hard = todo lo que NO es manual/baja_usuario) → fail-closed ante un motivo nuevo (no-op con los 5 vivos).
- **Verificación:** clasificación sobre datos reales: invalida(150)/bounce(69)/descartado_gerencia(5) → hard; manual(1)/baja_usuario(16) → soft; motivo nuevo hipotético → hard (fail-closed); NULL → no-hard.
- **Prevención:** no duplicar la clasificación hard/soft en literales dispersos; todo lector usa `private.motivo_es_hard`. Fan-out §6-a: al centralizar un criterio, enumerar y reconvertir sus copias.
- **Fecha / módulo:** 2026-11-19 · DGG-258 · mig 0701 · `email_suppression_list`, `private.motivo_es_hard`, `CorreosSuprimidosPage.tsx`.

## E-GG-286 (2026-11-19) — Anular un comprobante con NC viva dejaba un crédito fantasma (invariante roto) (DGG-259)
- **Síntoma:** emitir NC 400 sobre X=1000, luego `anular_comprobante(X)` → la NC (autorizado) quedaba acreditando un comprobante anulado; medido `saldo_actual=−400` con `deuda=0, saldo_a_favor=0` → **invariante `saldo_actual = deuda_total − saldo_a_favor` roto** y crédito de 400 sin cargo que lo respalde.
- **Causa raíz:** el trigger `trg_comprobante_nc_sync` sólo dispara `WHEN tipo LIKE 'NC_%'`; `anular_comprobante` (pre-existente) no tocaba las NC dependientes → NC huérfana.
- **Fix (mig 0703):** guard en `anular_comprobante` — un comprobante positivo (A/B/C/X) con NCs activas no se anula ("anulá/revertí las notas de crédito primero"). El estado `compensado` queda cubierto (tiene NCs). Hallazgo de la auditoría §6 adversarial, cerrado en el mismo chunk.
- **Verificación:** e2e — anular X con NC viva bloqueado; tras revertir la NC, X se anula OK. Barrido real 199 admins sin rupturas.
- **Fecha / módulo:** 2026-11-19 · DGG-259 · mig 0703 · `anular_comprobante`.

## E-GG-287 (2026-11-19) — Lectores de facturación sumaban la NC como ingreso POSITIVO (fan-out) (DGG-259)
- **Síntoma:** `kpis_dashboard_global` (facturado del período + serie diaria), `analitica_facturacion_mensual`, `analitica_top_clientes` y `ComprobantesListPage` "Total emitido" calculaban `SUM(total) WHERE estado='autorizado'` → una NC_X (estado autorizado) **sumaba** su total en vez de restarlo, y el original `compensado` CAÍA del cálculo. Contradecía la firma negativa que el propio chunk aplicó en `cuenta_corriente_*` (regla 19 / §6 2-bis-a: productor firmado, lector viejo no actualizado).
- **Causa raíz:** lectores pre-existentes de `comprobantes.total` como facturación, no NC-aware, no enumerados al introducir la NC.
- **Fix (mig 0703 + front):** firmar la NC negativa (`SUM(CASE WHEN tipo LIKE 'NC_%' THEN -total ELSE total END)`) e incluir `compensado` donde corresponde; `analitica_mix_servicios` excluye NC; `kpisComprobantesUniverso` trae `tipo` y `ComprobantesListPage` firma/excluye NC. 0 NC hoy → sin impacto vivo, pero el chunk lo introdujo.
- **Prevención:** al introducir un dato/estado/tipo nuevo, `grep` de todos los lectores (§6 2-bis-a) antes de cerrar.
- **Fecha / módulo:** 2026-11-19 · DGG-259 · mig 0703 · `kpis_dashboard_global`, `analitica_*`, `ComprobantesListPage.tsx`, `comprobantes.ts`.

## E-GG-288 (2026-11-19) — El recompute de saldo pisaba `en_recupero` → re-entraba a avisos automáticos (DGG-259)
- **Síntoma:** un comprobante en recupero manual (`estado_cobranza='en_recupero'`), al primer evento (NC/ítem/imputación), volvía a `vencido`/`pendiente`. La vista `vw_comprobantes_para_avisar` EXCLUYE `en_recupero` → al perderlo, el comprobante re-entraba a los avisos automáticos de vencimiento (doble gestión). 9 comprobantes reales en ese estado.
- **Causa raíz:** `recompute_comprobante_saldo` derivaba `estado_cobranza` sin preservar `en_recupero` (parcialmente heredado del recalc viejo; el nuevo trigger de NC agregó un disparador más).
- **Fix (mig 0703):** preservar `en_recupero` mientras el comprobante tenga saldo > 0.
- **Verificación:** e2e (en_recupero + NC parcial → sigue en_recupero); control: los 9 reales intactos.
- **Fecha / módulo:** 2026-11-19 · DGG-259 · mig 0703 · `private.recompute_comprobante_saldo`.

## E-GG-289 (2026-11-19) — Una NC naciendo "cobrable"/una matrícula "pagada" por compensación (DGG-259)
- **Síntoma potencial:** (a) `emitir_comprobante_manual` crea el NC_X con `estado_cobranza='pendiente'` y total > 0 → sin tratamiento sería una cuenta por cobrar (aparecería en avisos/morosos). (b) `matricula_estado_pago_desde_comprobante` marcaba `pago_completo` cuando `saldo<=0` → un comprobante compensado por NC (saldo 0 sin cobro) se vería "pagado".
- **Fix (mig 0702):** (a) el recompute fuerza NC_% → `saldo_pendiente=0, estado_cobranza='pagado'` (inerte, no cobrable) → auto-excluida de morosos/avisos. (b) la sync de matrícula pasa a base-COBRANZAS (no saldo): compensado ≠ pagado (un compensado sin cobro queda `adeudado`). Idéntico para datos sin NC.
- **Fecha / módulo:** 2026-11-19 · DGG-259 · mig 0702 · `recompute_comprobante_saldo`, `matricula_estado_pago_desde_comprobante`.

## E-GG-290 (2026-11-19) — Coherencia UI de NC: ruteo del crédito aplicado + 4 menores (DGG-259)
- **Síntoma (R14):** en la cuenta corriente, una fila de **saldo a favor aplicado** ofrecía la reversión de 2 casos, pero "Anular el pago" (`fz_revertir_movimiento`) rebota (el ingreso tiene crédito aplicado a otro comprobante) → acción visible que falla. Más 4 menores: doble-submit del `EmitirNotaCreditoDrawer` por Enter (dos NC parciales posibles); "Cobrar" visible en `rechazado`/`error`; banner de NC anulada seguía diciendo "acredita"; KPI "Saldo pendiente" decía "cobrado" en un compensado.
- **Fix (mig 0705 + front):** `listar_imputaciones_credito` distingue crédito-aplicado de cobranza directa → esas filas ofrecen "Quitar crédito" (desimputar) en vez del diálogo 2-casos; guard `if (saving) return` en el drawer; flag `cobrable` (excluye anulado/rechazado/error/borrador); copy de NC anulada ("fue revertida"); hint "compensado".
- **Verificación:** e2e (`listar_imputaciones_credito` marca el crédito aplicado y NO la cobranza directa); QA en vivo del flujo core. Hallazgos de la auditoría §6 de la UI (2 agentes), cerrados en el mismo chunk.
- **Fecha / módulo:** 2026-11-19 · DGG-259 · mig 0705 · `AdministracionDetailPage.tsx`, `EmitirNotaCreditoDrawer.tsx`, `ComprobanteDetailPage.tsx`, `cobranzas.ts`.

## E-GG-291 (2026-11-21) — Revertir un movimiento NO repercutía en el Partner (DGG-260)
- **Síntoma:** un egreso a docente (Cingolani, "clase 23/10") se revirtió en la Caja (contra-asiento +$50.000, `revertido_at` seteado) porque la fecha del detalle estaba mal, y se recargó correcto como 26/10. La Caja quedó bien, pero la **sábana del partner FundPlata** seguía mostrando la participación del costo revertido (−$25.000) → saldo a favor $25.000 más bajo que lo real. Lo detectó Pablo comparando Caja vs. Partner.
- **Causa raíz:** `partner_sabana` deriva la participación **en vivo** desde `movimientos` (no hay atribuciones persistidas de egresos-cash). Su CTE `egresos_cash` filtraba sólo `estado<>'anulado'`, **NO** `revertido_at`; el egreso revertido queda `estado='identificado'` + `revertido_at` seteado → se seguía sumando. `fz_revertir_movimiento` no toca el partner (correcto: la fuente de verdad es `movimientos.revertido_at`; los lectores deben respetarla). Las cobranzas (ingresos) revertidas YA caían porque la reversión borra sus `movimiento_imputaciones` y la sábana lee ingresos por imputación — el hueco era sólo egresos-cash. El **mismo hueco** estaba en `partner_crear_rendicion` (productor: habría snapshoteado el egreso revertido en una rendición futura).
- **Fix (mig 0706):** en toda derivación de participación desde `movimientos`, excluir `revertido_at IS NULL AND movimiento_revertido_id IS NULL` (1º saca el original revertido; 2º el contra-asiento). Fijados `partner_sabana` (lector; alimenta la sábana + las tarjetas del header) y `partner_crear_rendicion` (productor). **Sin mutación de datos:** 0 atribuciones persistidas / 0 rendiciones → la línea cae sola de la derivación en vivo.
- **Barrido (§6 2-bis-a):** TODOS los movimientos con `partner_id_atribucion` revertidos/anulados → 3 (sólo FundPlata): 2 cobranzas (ya limpias por imputaciones borradas, verificado 0) + 1 egreso (el bug). 0 atribuciones persistidas apuntando a revertidos. Funciones que derivan plata de partner desde `movimientos`: sólo `partner_sabana` + `partner_crear_rendicion` (el resto son RLS/listados/writers). La Caja ya excluía reversión (`0056_finanzas_kpis_excluir_reversion`).
- **Verificación:** e2e `BEGIN…ROLLBACK` (insertar egreso de partner → aparece en sábana → `fz_revertir_movimiento` → desaparece; delta +50% de la participación); RPC real (Cingolani 23/10 = 0 líneas, 26/10 = 1); prueba en vivo (ficha FundPlata: 23/10 ausente, 26/10 presente, saldo a favor $8.410.369,65 consistente con la Caja).
- **Prevención:** una reversión debe repercutir en TODAS las puntas; todo lector/productor que derive de `movimientos` filtra `revertido_at IS NULL AND movimiento_revertido_id IS NULL` además de `estado<>'anulado'`.
- **Fecha / módulo:** 2026-11-21 · DGG-260 · mig 0706 · `partner_sabana`, `partner_crear_rendicion`.

## E-GG-292 (2026-11-21) — El logo de LexPH se deformaba en el banner del portal (alto distinto al resto)
- **Síntoma:** en el Inicio del portal (mobile), el banner de "Nueva edición de LexPH" mostraba el logo **estirado a lo ancho** (chato/deformado) y el banner quedaba más alto que los demás (hero, matrícula, etc.). Reportado por Pablo con captura.
- **Causa raíz:** `LexphNovedadBanner` (`NovedadesBanner.tsx`) usaba `flex flex-col … sm:flex-row` para la fila interna. En mobile, `flex-col` deja el eje cruzado en horizontal y, con el `align-items:stretch` por defecto, el `<img class="h-9 w-auto">` (altura fija, ancho auto) **se estira al ancho del contenedor** → el logo 900×304 se renderizaba ~300×36 (ratio roto). Además el layout apilado (logo arriba, texto, botón full-width) daba un footprint más alto que la anatomía estándar de `PremiumBanner` (fila única icono+texto).
- **Fix (front, DGG-261):** reescritura del banner a la **misma anatomía que `PremiumBanner`** — fila única `flex items-start gap-3` (mismo alto/footprint que el resto). El logo va como marca de la izquierda con `width/height` intrínsecos (900/304) + `self-start` → el stretch del flex ya no puede deformarlo; su proporción natural queda garantizada. La info se redistribuye en la columna (kicker → título → cuerpo → CTA en la zona de acciones), igual que los demás.
- **Barrido (§6):** `grep lexph-logo` → 4 usos. El único en contexto flex con stretch era este (portal). Los otros 3 (`LexphSuscripcionPage`, `shared.tsx`, `LandingPage`) usan `mx-auto`/ancho fijo en contexto de bloque → sin deformación.
- **Prevención:** un `<img w-auto>` dentro de un flex **nunca** debe quedar bajo `align-items:stretch` en el eje cruzado (usar `self-start`/`self-center` o `items-*` explícito, y declarar `width`/`height` intrínsecos). Regla visual: banners del Inicio = anatomía única de `PremiumBanner` (R14, paridad de footprint).
- **Fecha / módulo:** 2026-11-21 · DGG-261 · `src/modules/portal/components/NovedadesBanner.tsx`.

## E-GG-293 (2026-11-21) — El home de LexPH sólo mostraba la edición nueva; las secciones históricas desaparecían (DGG-262)
- **Síntoma (R14/R15):** al publicar la Edición N°3 (11 notas nuevas), Pablo vio en el home que "Fallos comentados" mostraba **una sola card** y que **faltaban secciones enteras** (normativas/internacional/insights) que sí existían en ediciones anteriores. La web editorial (modelo blog) debe **recopilar** lo nuevo + lo previo por categoría; se estaba comportando como si sólo existiera la edición actual.
- **Causa raíz:** los memos de sección de `LexphIndexPage` filtraban sobre `homeUniverse = [...nuevos, ...historicos].slice(0, Math.max(SECCION_CAP, nuevos.length))`. El cap `max(6, nuevos.length)` nació para la Edición N°2 (todas las notas "nuevas", cap=11) — correcto entonces. Pero con 11 notas nuevas en N°3, `nuevos.length=11` → el cap volvía a **consumir las 11 nuevas y dejar 0 slots de relleno histórico**. Cada sección filtraba ese universo "sólo-nuevas": un tipo con 1 sola nota nueva (p.ej. 1 fallo) mostraba 1 card y **ningún** fallo de ediciones previas, y un tipo sin nota nueva desaparecía. El bug estaba latente desde F2c (cap-6) y se manifestó al tener por primera vez una edición nueva **conviviendo** con histórico real.
- **Fix (front, commit 544c414):** desacoplar el universo de las secciones del cap de la "tapa". Nuevo `curadoUniverso = useMemo(() => [...nuevos, ...historicos])` (universo COMPLETO, nuevas primero) y cada sección (`fallos`/`normativas`/`internacionales`/`insights`) filtra ese universo por tipo, excluye la destacada (`excludeIds`) y hace `.slice(0, SECCION_CAP=6)`. Así cada categoría recopila nuevo→histórico hasta 6, el badge "Nuevo" (★, E-GG-292-bis) marca sólo las de la edición actual, y una sección sin nota nueva **persiste** con histórico (etiquetado por fecha). Coherente con el modelo editorial de Pablo (blog que acumula por categoría).
- **Barrido (§6 2-bis-a, fan-out de lectores del universo):** todos los consumidores del feed en el home (tapa `featured`, riel "Lo último", 4 secciones curadas, agenda de Normativa) → verificados: la tapa ya resolvía sobre `items` (E-GG-257), el riel usa `nuevos`, las 4 secciones ahora usan `curadoUniverso`, la agenda acumula. 0 secciones que filtren silenciosamente por `estado`/edición.
- **Prevención:** un cap pensado para "todo nuevo" (`max(N, nuevos.length)`) NO sirve cuando el diseño es "nuevo + relleno histórico": el relleno necesita slots **además** de las nuevas. Regla editorial LexPH: las secciones de categoría recopilan el universo completo (cap fijo), la exclusividad de la edición actual se expresa con el badge, no recortando el histórico.
- **Verificación:** QA en vivo prod (Chrome, SW busteado) — "Fallos comentados" y el resto de las secciones muestran nuevas (★) + históricas de N°1/N°2; ninguna sección desaparece; consola limpia; desktop + mobile 360px.
- **Fecha / módulo:** 2026-11-21 · DGG-262 · `src/modules/lexph/public/LexphIndexPage.tsx`, `src/modules/lexph/public/components/shared.tsx` (`LexphNuevoBadge`).

## E-GG-294 (2026-11-23) — El throttle del dispatcher NO gobierna el cupo Workspace: 4 senders directos money-críticos lo bypassan (hallazgo §6 al acelerar el goteo, DGG-264)
- **Síntoma (§6, auditoría adversarial de DGG-264):** al acelerar el goteo del newsletter (`THROTTLE_MS` 60s→30s, ~720→~1.440/día), el comentario del cambio razonaba "1.440 holgado bajo 2.000/día" tratando el throttle como el **gobernador único** del cupo de Gmail/Workspace. Un revisor adversarial marcó que es **falso** y erosiona el margen de los envíos directos.
- **Causa raíz:** el cupo de Workspace (~2.000 destinatarios externos/día) es **por CUENTA**, no por casilla (`cursos@`/`consultoriajuridica@` son *send-as* sobre la misma cuenta `contacto@`, mismo refresh token). `dispatch-emails` throttlea **sólo la cola** (`email_queue`). Los 4 edge functions de envío **DIRECTO** — `send-comprobante-email`, `send-constancia-email`, `send-certificado-email`, `cj-enviar-pdf` — llaman a `gmail.googleapis.com` sin pasar por `email_throttle` (verificado: **0 refs** a `email_throttle` en los 4, todos con `gmail.googleapis.com`). Al subir el techo de la cola de ~720→~1.440/día, el margen garantizado para los directos cae de ~1.280→~560/día.
- **Riesgo: LATENTE, no actual.** Con el volumen de hoy (comprobantes raros — ~127 históricos; certificados/constancias pocos/día) el total cuenta = cola(≤1.440) + directos(≲50) ≈ 1.490 < 2.000. El breach sólo ocurre si newsletter/captación saturan los 1.440 **y** el transaccional directo supera ~560/día **el mismo día**; el primer damnificado de un 429 de Gmail serían los **comprobantes** (directos). La aceleración queda, es segura al volumen actual.
- **Decisión (mitigación diferida — producto):** enrutar los directos por un contador compartido / guard de volumen diario de cuenta es **decisión de Pablo** — los comprobantes deben salir **YA**, no detrás de un throttle de 1/min. NO se implementó en DGG-264. Opciones futuras si crece el volumen: alerta cuando el total diario de la cuenta se acerque a ~1.700/2.000, o subdominio/SES dedicado para el frío (ver memoria `project_mailing_masivo_decision`). Flaggeado a Pablo al cierre.
- **Prevención:** al razonar cupos de envío, contar SIEMPRE el total de la **cuenta Workspace** (cola throttleada + los 4 senders directos), nunca sólo la cola. `dispatch-emails`.THROTTLE_MS no es el gobernador global del cupo.
- **Verificación:** `grep -c email_throttle` = 0 en los 4 directos + todos usan `gmail.googleapis.com`; aceleración verificada en vivo (post-deploy ~1/min, total diario de cuenta estimado < cupo).
- **Fecha / módulo:** 2026-11-23 · DGG-264 · `supabase/functions/dispatch-emails/index.ts` + `send-comprobante-email`/`send-constancia-email`/`send-certificado-email`/`cj-enviar-pdf`.

## E-GG-295 (2026-11-24) — Medición de tráfico atribuido mentía dos veces: (a) 402 enmascarado como 0; (b) `visits/count` no corta por UTM (DGG-265)
- **Pedido de Pablo:** "no quiero que me mienta nunca" sobre `desde_newsletter` + "aplicá el UTM a TODOS los correos de captación" + un test real (mail a un alias → abrir por Chrome → ver moverse el contador).
- **Síntoma:** el panel de gerencia (`TraficoWebWidget`) mostraba `desde_newsletter = 0` aunque el newsletter claramente traía tráfico. Dos causas raíz distintas, ambas "0 mentiroso":
- **Causa (a) — 402 enmascarado:** el edge `vercel-trafico-snapshot` tenía `if (r.status===404 || r.status===402) return {__nodata:true}` → cualquier 402 (la dimensión UTM requiere el add-on "Web Analytics Plus") se guardaba como `desde_newsletter=0` **en silencio**. Si el add-on se cae, el panel diría "0 clicks" cuando la verdad es "no se puede medir". **Fix:** `desde_newsletter` pasa a NULLABLE; nueva columna `medicion_estado ('ok'|'sin_addon'|'error')`; el edge guarda **NULL + estado** en 402/error (nunca 0 falso); el widget muestra "Atribución por campaña no disponible" en vez de un cero. (mig 0708)
- **Causa (b) — endpoint equivocado:** aun con el add-on activo y el 402 resuelto, la query seguía devolviendo 0. El edge usaba `GET visits/count` con `filter: utmSource eq 'newsletter'` (y antes también `and startswith(requestPath,'/lexph')`). **`visits/count` NO soporta el corte por dimensión UTM** → devuelve 0 aunque el dashboard muestre el dato. El dashboard de Vercel usa `visits/aggregate?by=utmSource` y lee el bucket. **Fix:** el edge ahora replica al dashboard — `visits/aggregate` agrupando por `utmSource`/`utmMedium`, a NIVEL PROYECTO (sin filtro de `requestPath`: Vercel atribuye el UTM a la **visita**, no a cada pageview, así que combinar UTM + path daba 0), leyendo `visitors` del bucket. Shape verificado en vivo: `{visitors, pageviews, utmSource:'newsletter'}`.
- **Además (DGG-265, pedido explícito):** se generalizó la atribución a TODO el marketing. `dispatch-emails` ahora etiqueta con UTM vía allow-list `marketingUtmFor(slug)` → newsletter / captación / ofrecimiento / engagement (antes sólo newsletter). `addMarketingUtm` etiqueta sólo `href` a gestionglobal.ar (no `<img src>`), nunca `/baja` ni `/lexph/baja`, idempotente, `&amp;`. Transaccional (comprobantes/reset/tracking/gerencia) **nunca** se etiqueta (no está en la allow-list). 20/20 tests unitarios del regex. Nueva métrica `desde_email` (utm_medium=email, todo el marketing). El UTM alimenta también la atribución de conversiones de formularios (`utmTracking.ts`, DGG-242).
- **Verificación e2e en vivo:** mail de prueba a `pabloeacu+pruebamedicion@gmail.com` → enviado con 4 links UTM (grabado en `sent_emails.html`) → abierto en Chrome logueado → click en `/lexph/...?utm_source=newsletter&utm_medium=email&utm_campaign=lexph-newsletter-e3` → beacon `POST /_vercel/insights/view` = **200** → dashboard de Vercel muestra `newsletter`=17 visitantes → snapshot interno `desde_newsletter` pasó **0 → 17** (coincide con el dashboard), `medicion_estado='ok'`. Artefactos de QA limpiados (0 residuo en `email_queue`/`sent_emails`).
- **Prevención:** (1) una métrica de analytics que puede fallar por falta de add-on NUNCA debe caer a 0 en silencio — NULL + estado explícito, y el lector avisa "no disponible". (2) Para cortes por UTM en Vercel usar `visits/aggregate by <dim>` (como el dashboard), NO `visits/count` con filtro UTM. (3) El UTM en Vercel es atributo de **visita**, no de pageview: no combinar con `requestPath`.
- **Fecha / módulo:** 2026-11-24 · DGG-265 · `supabase/functions/dispatch-emails/index.ts`, `supabase/functions/vercel-trafico-snapshot/index.ts`, `supabase/migrations/0708_dgg265_trafico_medicion_honesta.sql`, `src/services/api/trafico.ts`, `src/modules/gerencia/components/TraficoWebWidget.tsx`.
- **Menores §6 (auditoría 3 agentes, no bloqueantes, anotados):** (1) la exclusión del link de baja en `addMarketingUtm` está acoplada al path literal `/baja`|`/lexph/baja` — cubre el 100% de los 3 formatos reales hoy (`/baja?a=`, `/baja?p=`, `/lexph/baja?token=`), pero un futuro link de baja con otra forma (query-only) se etiquetaría; si se agrega un formato nuevo de baja, actualizar el guard. (2) Criterio de "marketing" divergente: la allow-list UTM clasifica por slug y el gate de compliance 2c por `related_table` — hoy coinciden (captación=prospectos), invariante latente. (3) Falso-negativo de atribución (no rompe): `comunicacion-novedad` y `aviso-matricula-neuquen` NO se etiquetan — **decisión de producto pendiente** (¿son campañas que querríamos medir+dar baja, o comunicados de servicio?). (4) Robustez del snapshot (`surfaceTotals` no distingue 402; `attrDim` podría dar 0-'ok' por cambio de shape/limit) → se endurece en el rework de DGG-266 (enriquecimiento + reporte).

## E-GG-296 (2026-11-24) — Import nacional: lector pre-existente inundado + staff colado (hallazgos §6 de DGG-267)
- **Contexto:** DGG-267 cargó 10.250 prospectos `origen='import_nacional'` (captación resto país). La auditoría §6 (3 agentes) encontró 2 cosas que un gerente vería, ninguna crítica de datos.
- **(crítico de display) Grilla "Prospectos" inundada:** `prospectos_listado` filtraba `origen IS DISTINCT FROM 'padron_pba'` (la página muestra leads de eventos/formularios, excluyendo el padrón). Al aparecer el nuevo origen `import_nacional`, la grilla pasó a devolver 10.250 filas (KPI "Total"=10.250, conversión 0%, CSV los volcaba). **Patrón §6-2bis-a exacto:** un lector pre-existente que excluye UN origen puntual y no cubre el origen nuevo. **Fix (mig 0715):** `where origen NOT IN ('padron_pba','import_nacional')` → la grilla vuelve a mostrar sólo leads reales (hoy 0). Los prospectos PBA ya estaban aislados (sus RPCs filtran `=padron_pba`); el que faltaba era el lector "inverso".
- **(menor) Exclusión de staff:** `mkt_import_aplicar` excluía sólo clientes (administraciones), no TODA cuenta de plataforma → 1 gerente (estaba en el Excel) quedó cargado en prospectos import_nacional. Blast radius 0 hoy (el motor filtra `padron_pba`), pero latente para una futura campaña "resto país". **Fix (mig 0715):** `_cli` ahora = todos los `auth.users` (clientes + gerentes/operadores), aplicado a captación Y LexPH; se borró la fila colada; + validación de sintaxis de email y exclusión `%.invalid` (lección E-GG-267) en el import.
- **(menor) Dedup del backfill reusable:** `lexph_newsletter_enviar_especifico` dedupeaba sólo contra PENDIENTES, no contra ENVIADOS → re-invocarla sobre una edición ya enviada podía re-encolar. El backfill original fue seguro (los import_nacional eran nuevos), pero se endureció (mig 0715: `+ not exists sent_emails`).
- **(menores de front) Label + perf:** `origenLabel` sin caso para `import_nacional` (mostraba el valor crudo) → 'Importado (nacional)'. Y la página de suscriptores (ahora ~13k filas) re-fetcheaba el universo completo por cada evento realtime de `last_email_at` durante los envíos → throttle de 30s. Pendiente futuro: paginado server-side si la lista sigue creciendo.
- **Fecha / módulo:** 2026-11-24 · DGG-267 · migs 0715 + `LexphSuscriptoresPage.tsx`. Ver DGG-267.

## E-GG-297 (2026-11-24) — Captación Federal: trigger de registro de mails ciego a la familia nueva + 2 fixes de fan-out diferidos al dispatcher (hallazgos §6 de DGG-269)

Al construir Captación Federal (campañas a `prospectos.origen='import_nacional'` con plantillas
`federal-%`), la doble auditoría §6 (3 agentes + e2e) encontró —todo **latente tras el gate**
`federal_campanas_activo=OFF`, nada enviado aún:

- **(CRÍTICO · fan-out §6-2bis-a) El trigger no registra los mails federales.** `private.prospecto_registrar_mail()` (AFTER INSERT ON `sent_emails`) tenía `IF template_slug NOT LIKE 'captacion-%' THEN RETURN NULL`. Los `federal-%` nunca se insertaban en `prospecto_mails` ni seteaban `ultimo_mail_*`/`estado_captacion='contactado'` → al enviar, los KPIs "Contactados"/"enviados", la columna "Último mail", `campanas_enviadas` quedarían en 0, y el **cooldown 90d** (que sólo mira `prospecto_mails`) quedaría **inerte** (la gracia 30d sí andaba porque su brazo `email_queue` ve la fila). **Es la lección E-0570/0571 reapareciendo:** un lector pre-existente filtra por el prefijo viejo y no cubre la familia nueva. **Fix (mig 0718):** ampliar a `not like 'captacion-%' and not like 'federal-%'`. Smoke e2e (ROLLBACK): `prospecto_mails` 0→1, `ultimo_mail_slug=federal-rpa-caba`, `estado` nuevo→contactado. ✓
- **(menor) El reporte semanal (DGG-266) categorizaba federal como transaccional.** `clasif` caía al `else 'transaccional'` para `federal-%` (diluía su rebote_pct, lo escondía del bloque marketing) y el `en_cola` de captación PBA contaba `email_queue` sin filtrar origen (al encolar federal, inflaba el "en cola" PBA). **Fix (mig 0719):** categoría propia `'federal'` (+ etiqueta "Captación Federal" en `ReporteMarketingPage`) + `en_cola` scopeado a `origen='padron_pba'`.
- **(menores) Preview TZ:** `preview_campana` sin `SET TimeZone` casteaba el borde gracia/cooldown en UTC vs `enviar` en -03 (skew 3h, "preview miente" en el borde) → igualado (mig 0718). **KPI "otro"** usaba `is distinct from CABA/PBA` vs filtro `='OTRO'` → alineado. **Copy reactivar** no nombraba LexPH (asimétrico con la baja) → corregido. **from_casilla** del curso = `cursos` (replies a cursos@). **grant service_role** muerto en `enviar_campana` → quitado.
- **(DIFERIDO a la fase SES · money-crítico R7) 2 edits del dispatcher `dispatch-emails`:** (a) `marketingUtmFor` no etiqueta `federal-%` → los CTA federales saldrían sin UTM (sin medición de tráfico ni atribución de conversión); (b) el footer de baja usa un texto PBA-específico ("registro público… **DPPJ · Pcia. de Buenos Aires**") que es **falso** para los federales (vinieron de congresos/convenciones/Excel, no del padrón DPPJ) — hay que ramificarlo por `prospectos.origen`. **Son edge money-crítico (R7): se hacen junto al cambio de transporte en F3 de SES, con verificación deployado==repo + smoke transaccional. NO prender `federal_campanas_activo` hasta aplicarlos.**
- **Falso positivo descartado (verificado en vivo):** un agente reportó que `prospecto_reactivar_manual` no resetea `baja_at`/`estado` → **sí lo hace** vía `email_reactivar` (`UPDATE prospectos SET estado='contactado', baja_at=NULL WHERE estado='baja'`). Lección: verificar el código vivo antes de "arreglar" algo que anda (CLAUDE.md §6).
- **Fecha / módulo:** 2026-11-24 · DGG-269 · migs 0716/0717/0718/0719 + front (`CaptacionFederalPage`, `prospectosFederal`, `ReporteMarketingPage`). Ver DGG-269.

## E-GG-298 (2026-11-25) — Incidente de rebotes: el newsletter frío a `import_nacional` por Gmail castiga la reputación de los comprobantes (+ falsa alarma de "clientes rebotando") + remediación + hallazgos §6 (DGG-268 F4)

- **Síntoma (reportado por Pablo/JL):** alerta del freno de rebotes (`lexph_freno_rebotes_check`): el newsletter rebotó **7,87% en 6h**. JL afirma que rebotan correos de **administraciones reales conocidas**. Sospecha de que "algo que estamos haciendo perjudica los canales habituales".
- **Diagnóstico (datos, no supuestos):** los 19 rebotes del newsletter (24h) son **TODOS `import_nacional`**, **todos hard-bounce real** ("No se encontró la dirección"), **0 admins activos**. El **transaccional rebota 0%** (canal sano). **Causa raíz:** un blast del newsletter a los **10.248** de la lista FRÍA `import_nacional` (DGG-267, auto-"confirmados", nunca double-opt-in) **por la cuenta Gmail/Workspace compartida con los comprobantes** → los hard-bounces ponen en riesgo la reputación del dominio (E-GG-294). **9.984 envíos más quedaban en cola.** Es exactamente el problema que DGG-268 (aislar en SES) viene a resolver, pero SES no está vivo. **Lo de JL** = `import_nacional` tiene **nombres reales** de administradores con **mails viejos/mal tipeados** (caso samchez: la clienta real `SANCHEZ EUGENIA`/`adm.eugeniasanchez@gmail.com` está sana con historial completo; el rebote fue `adm.eugenia**samchez**@gmail.com`, un typo-duplicado del import que sólo recibió el newsletter y rebotó). **La falsa alarma** la amplificó el harvester: avisaba a gerencia por CADA rebote con copy de *"la casilla del CLIENTE… corregí su mail de acceso desde la FICHA"*, incluso para prospectos fríos → parecía que fallaban clientes.
- **Remediación (4 pasos, decididos con Pablo):**
  1. **Freno del backlog:** cancelados los **9.974** envíos pending del newsletter a `import_nacional` (`status='cancelled'`). El orgánico (2.868 opt-in) sigue.
  2. **Purga de rebotados = baja:** los rebotados estaban bloqueados (supresión) pero NO baja en la lista. Se completó: `lexph_suscriptores.estado='baja'` (56) + `prospectos.estado_captacion='baja'` (92) para todo email con `email_suppression.motivo IN ('bounce','queja')`.
  3. **Guard durable (mig 0722):** `lexph_newsletter_enviar(_especifico)` excluyen `origen='import_nacional'` de la audiencia **mientras `config_global.bulk_via_ses=false`** (se re-habilita solo con el carril SES = reputación aislada). Backend-enforced, no salteable.
  4. **Aviso de rebote corregido (mig 0723 + edge `email-bounce-harvester`):** nuevo RPC `bounce_feedback_apply` (suprime global `origen='webhook'` + baja prospecto/lexph; a cliente puro no lo toca; devuelve `es_cliente`). El harvester ahora avisa a gerencia **sólo por clientes** (o transaccional a no-clientes), copy honesto. + limpieza de **11** direcciones basura (`@gestionglobal.*`/`@test.*`, incl. `contacto@gestionglobal.ar` scrapeado al padrón) → baja.
- **Hallazgos §6 (doble auditoría, 3 agentes + e2e) corregidos antes de cerrar:**
  - **CRÍTICO-A (mig 0724/0725):** `ses_feedback_ingest` (F4) estampaba un rebote **TRANSITORIO** como `estado='bounced'`/`bounced_at` → inflaría el freno de rebotes (lo que el chunk busca evitar) y dejaría 'bounced' clavado (un delivery posterior no ascendía). Fix: sólo el bounce **permanente**/queja estampan terminal; el transitorio marca el evento sin tocar estado. **Bonus que destapó el e2e:** `webhook_status='queja'` (y el nuevo `rebote_transitorio`) **violaban el CHECK** `sent_emails_webhook_status_check` (sólo admite enviado/entregado/abierto/clickeado/rebotado) → una queja con `sent_emails` matcheado hubiera crasheado el webhook en loop. Fix: `webhook_status` sólo toma valores permitidos; la queja vive en `estado='complained'`. + `complained` ahora terminal.
  - **CRÍTICO-B (edge harvester) — regresión introducida en este chunk:** `bounce_feedback_apply` se llamaba para TODO rebote, incluido el de la **notif interna a gerencia** (`gerencia-notif-generica`); el gate `!esNotifInterna` sólo frenaba el aviso, no la supresión. Como **ambos gerentes están en LexPH**, el rebote de una notif a un gerente lo auto-suprimiría de TODO email (no es admin activa → sin carve-out) y, por el anti-loop, nadie se enteraría (auto-perpetuante y silencioso). Fix: el gate `esNotifInterna` envuelve **supresión Y aviso**; para la notif interna se emite campanita+push sin email (señal sin realimentar el loop E-GG-117).
  - **CRÍTICO-C (mig 0726) — segunda canilla:** `prospectos_federal_enviar_campana` encolaba `import_nacional` gateado **sólo** por `federal_campanas_activo`, **sin atar a `bulk_via_ses`** → un flip del flag con SES apagado = E-GG-298 de nuevo (el gemelo del newsletter, miss de fan-out §6-2bis-a). Fix fail-closed: Captación Federal **requiere `bulk_via_ses`** (sólo sale por SES).
  - **Menores (mig 0724):** `email_bloqueado_total` alinea `lower(btrim(a.email))`; revoke de escritura de `authenticated` sobre `ses_feedback_events`.
- **Decisiones de producto PENDIENTES (no bug, para Pablo):** (a) un cliente activo que hace **queja** (spam) por SES **sigue** recibiendo transaccional (la válvula lo exime del hard-block) — ¿se mantiene o la queja hard-bloquea aun a cliente activo? (b) cosmético: `CorreosSuprimidosPage` muestra `origen` crudo ('Rebote · ses') — agregar `ORIGEN_LABEL` en la fase F4. (c) la Edición E3 quedó **parcialmente enviada** (3.108 salieron por Gmail ANTES del freeze = el daño real; 9.974 cancelados).
- **Lección:** al abrir una canilla a un universo frío, **blindar TODOS los productores de ese universo, no uno** (newsletter Y federal comparten `import_nacional`). El marketing frío NO comparte reputación con los comprobantes: va por SES o no va. Y: una notificación interna que rebota no debe auto-castigar al destinatario interno.
- **Fecha / módulo:** 2026-11-25 · DGG-268 F4 · migs 0721–0726 + edges `email-bounce-harvester` (deployado) y `ses-event-webhook` (escrito, F4 sin deployar) + `config.toml`. Flags `bulk_via_ses`/`federal_campanas_activo` **OFF**.

## E-GG-299 (2026-11-25) — El cupo diario de warm-up SES contaba el "día" en UTC → se duplicaba cada noche (hallazgo del repaso previo a autorizar el federal)
- **Síntoma:** warm-up SES día 1, cap **500/día**, pero salieron **~1.002** `lexph-e3` en dos bursts: 502 entre 18–20h AR y otros 500 a partir de las 21h AR. El doble del cupo, en pleno warm-up y sobre lista fría (`sent_24h=1002`, 27 rebotes duros = 2,7%).
- **Causa raíz:** `public.ses_lane_estado()` medía `enviados_hoy` con `enviado_at >= date_trunc('day', now())` y `public.ses_warmup_cap_hoy()` el día de rampa con `current_date`, **ambas sin `SET TimeZone`** → usaban el huso del server (**UTC**). La medianoche UTC cae a las **21:00 AR**, así que cada noche, entre 21:00 y 23:59 AR, el contador `enviados_hoy` se reseteaba y el dispatcher dejaba salir un **segundo cupo completo** el mismo día calendario argentino. El freno reputacional (`private.ses_freno_check`) NO se vio afectado: usa ventanas **rodantes de 24h** (TZ-agnóstico).
- **Fix (mig 0733):** `SET "TimeZone" TO 'America/Argentina/Buenos_Aires'` en `ses_lane_estado()` y `ses_warmup_cap_hoy()` (mismo patrón que `prospectos_campana_tick`). Cero cambio de lógica/umbrales; sólo el huso del "día". Verificado post-fix: `warmup_dia=1`, `enviados_hoy=1002`, `restante_hoy=0` → el carril queda correctamente frenado por lo que resta del día AR (no sale otro cupo esa noche). El exceso de hoy no es revertible (ya enviado); el fix evita la recurrencia.
- **Prevención:** toda función que enforce un CUPO POR DÍA CALENDARIO sobre `timestamptz` debe fijar el huso AR (o truncar con `AT TIME ZONE`); nunca confiar en el default UTC del server. Los frenos/ventanas rodantes (`now() - interval`) son TZ-seguros y no necesitan el fix.
- **Fecha / módulo:** 2026-11-25 · DGG-268 (repaso pre-federal) · mig 0733. Sin cambio de schema (regen de types innecesaria).

## E-GG-300 a E-GG-303 (2026-11-25) — Auditoría §6 del sistema de envíos federal (DGG-270): 4 hallazgos confirmados, fixeados antes de disparar
Auditoría adversarial (workflow, 4 revisores + verificación) sobre el chunk DGG-270 (rampa gradual, prioridades, goteo de consultoría, chips, reportes, plan). 16 hallazgos → 13 confirmados / 3 refutados. Los 3 críticos + 1 menor se fixearon en **mig 0738** (e2e con rollback cada uno):
- **E-GG-300 (CRÍTICO) — RPA se encolaba en prioridad 8 (no 9) y nada armaba consultoría.** El plan DGG-270 asumía `federal-rpa-caba` en prioridad 9 (debajo del backlog LexPH=8) y que disparar RPA prendía `federal_consultoria_armada` — pero **la RPC `prospectos_federal_enviar_campana` hardcodeaba prioridad 8 y no tocaba ningún flag** (el "bajar a 9" y el arming nunca se implementaron en ningún lado). Efecto: la secuencia LexPH→RPA sólo se sostenía por el `programado_para` viejo de LexPH (frágil ante una edición e4 posterior), y el goteo de consultoría **nunca arrancaba** (tick siempre `no_armada`, silencioso). Fix: la RPC ahora encola RPA en prioridad 9 (`CASE` por slug; demás federal-% en 8) y, al disparar `federal-rpa-caba` con >0 encolados, hace `UPDATE config_global SET federal_consultoria_armada=true` en la misma transacción (cableado en la RPC → vale igual si se dispara desde la UI). e2e: 7.835 encolados, 7.835 en prioridad 9, armada=true.
- **E-GG-301 (CRÍTICO) — KPIs de Captación PBA se contaminaban con filas federales.** `prospectos_captacion_kpis` contaba `encolados_hoy`/`cola_pendiente`/`enviados_total` sobre TODAS las filas `related_table='prospectos'` sin filtrar `captacion-%` (lector hermano que quedó con el supuesto viejo que el tick 0734 ya había corregido). Al disparar la federal (también `related_table='prospectos'`), la página PBA mostraría la cola/envíos federales como si fueran PBA (cap aparentemente reventado). Viola R19. Fix: scopear los 3 contadores a `captacion-%` (espejo del tick y del hermano `prospectos_federal_kpis`). e2e: fila federal sintética → KPIs PBA no se mueven (`enviados_total` corregido 3228→3226, sin las 2 pruebas).
- **E-GG-302 (CRÍTICO) — `federal_consultoria_tick` ejecutable por anon/authenticated.** El `REVOKE ALL ... FROM public` de 0735 saca sólo el pseudo-rol PUBLIC, no los EXECUTE explícitos que Supabase adosa por default a anon/authenticated. Mutador SECURITY DEFINER (bypassa RLS, inserta en `email_queue`) → cualquier usuario del portal (o anon con la anon key) podría llamarlo en loop y quemar el cap 100/día. Fix: `REVOKE EXECUTE ... FROM anon, authenticated` explícito (el cron corre como owner/postgres → sigue; el front nunca lo invoca). e2e: proacl queda `{postgres,service_role}`, igual que el hermano PBA. **Lección (prevención):** `REVOKE FROM public` NO alcanza en Supabase — para una función SECURITY DEFINER que no debe ser pública, revocar explícito de `anon, authenticated`.
- **E-GG-303 (menor) — `ses_warmup_cap_hoy` con `warmup_inicio` futuro devolvía 500 (no 0).** Sin rama `v_dia < 1`, un inicio futuro caía en `WHEN v_dia<=2 THEN 500` → drenaría antes de la fecha prevista. Inerte hoy (inicio=hoy) y heredado de 0728, pero se blindó con `WHEN v_dia < 1 THEN 0` (fail-closed, habilita programar arranque futuro). e2e: inicio+5d → cap 0.
- **Refutados (3) / PARCIALES documentados, no bloquean (verificación experta):** (a) race de +1 por solape de ticks del cron */10 — inalcanzable (función sub-segundo, 1 solo schedule) y el "+cupo SES" era falso (el cupo se topa en el dispatcher contra `sent_emails`, no contra la cola); queda como nota de concurrencia de baja prioridad; (b) lookup `camp` del launcher usaba el catálogo completo en vez de LANZABLES — sin bug funcional (el slug siempre es lanzable), igual se corrigió por consistencia; (c) el "X días" del launcher es el horizonte de escalonado, no el ritmo real (lo gobierna la rampa SES) — se aclaró en el copy.
- **GAP conocido (para Pablo, no bug):** las conversiones federal se miden a nivel origen (`import_nacional`) y por clicks-UTM por campaña, pero NO hay atribución de conversión separada RPA-vs-consultoría (requeriría trackear qué campaña originó cada conversión = feature mayor). Flaggeado para decidir.
- **Fecha / módulo:** 2026-11-25 · DGG-270 · mig 0738 + 2 fixes de frontend (CaptacionFederalPage: lookup+copy).

## E-GG-304 (2026-11-26) — El aviso de matriculación al alumno NUNCA se enviaba + el tutorial del campus quedó sin integrar (DGG-272)
- **Síntoma (Pablo):** "no estoy seguro si [el aviso de bienvenida al campus] ya se envía... y si [el tutorial] ya está en todos los cursos como recurso para descargar; así lo habíamos diseñado oportunamente."
- **Causa raíz (dos cosas):** (1) **El aviso no se enviaba.** La plantilla `curso-inscripcion-confirmada` sólo la emitía `curso_matricular` (RPC **deprecada, 0 callers**); el flujo real que usa gerencia (`curso_asignar_alumno` → INSERT en `curso_matriculas`) **no encola ningún mail**. Verificado en prod: **105 matrículas en 90 días, 0 avisos en toda la historia**. Además la copy vieja ("en la fecha vas a recibir el link") era para cursos a futuro, no para el acceso inmediato de hoy. (2) **El tutorial existía pero suelto.** La "Guía del Alumno" (PDF 5 pág., marca GG) se había generado en una sesión anterior pero **quedó en el Escritorio de Pablo, nunca subida a Storage ni cableada** → el relevamiento del código no la encontró (no estaba en repo/Storage/DB). Error de cierre de aquella sesión (regla DGG-09: un entregable "generado" no integrado = no terminado).
- **Fix (mig 0739 + frontend + Storage):** (a) tutorial **subido a Storage** (`campus-media/tutorial-alumno/guia-del-alumno.pdf`, público) + link de descarga **fijo en todos los cursos** (vista alumno). (b) Plantilla reescrita: acceso inmediato + Guía enlazada + CTA "Entrar al campus" → `/portal/campus`. (c) **Trigger** `trg_curso_matricula_bienvenida` AFTER INSERT en `curso_matriculas` → encola el aviso una vez por matrícula (transaccional, prioridad 5). **Sin backfill** (decisión de Pablo: "los 105 ya están cursando, no necesitan el manual; mandalo a los que se matriculen de ahora en más"). **Guarda clave:** el `encolar_email` va en `BEGIN/EXCEPTION` → un fallo del mail NUNCA tumba la matriculación. e2e (rollback): matrícula creada + 1 aviso encolado al email real del alumno (de `auth.users`) + prioridad 5; prueba en vivo: mail enviado al inbox de Pablo por Gmail.
- **Prevención:** un entregable "hecho" que vive fuera del sistema (archivo local, no en Storage/DB) NO está terminado — integrarlo (subir + cablear + probar) es parte del cierre. Al reescribir un flujo (matriculación) revisar que el aviso quede atado al RPC VIGENTE, no al deprecado.
- **Nota (no bug):** la prueba expuso que, con el cupo SES agotado, un mail SES capeado al frente de la cola hace que el dispatcher difiera y no procese mails del MISMO nivel de prioridad detrás (por eso la prueba en prioridad 7 — igual que captación — se trabó). No afecta lo transaccional real (prioridad 1-5, siempre adelante del marketing 7+). El aviso real va en prioridad 5 → no se traba.
- **Fecha / módulo:** 2026-11-26 · DGG-272 · mig 0739 + `CursoDetalleAlumnoPage` + Storage `campus-media`.

## E-GG-305 (2026-11-26) — Los soft bounces de SES no se purgaban → la misma dirección muerta se re-enviaba y re-rebotaba, ensuciando el warmup (DGG-273)
- **Síntoma (Pablo):** "Cada rebote y queja debe producir, automáticamente, la baja de nuestra lista de suscriptores y captación... la idea no es bajar el caudal, sino limpiar y purgar a toda marcha para que nos quede una base realmente pulida y optimizada." (chat 2026-11-26, a raíz del warmup SES día 2: 1.502 enviados, 97 bounces = 6,46%.)
- **Causa raíz:** `ses_feedback_ingest` (la RPC del webhook `ses-event-webhook`) suprimía SÓLO `complaint` + `bounce` **Permanent**. El gate era `v_suppress := (tipo='complaint') or (tipo='bounce' and es_permanente)`. Los **soft bounces (Transient/General, Transient/MailboxFull)** — direcciones muertas/llenas/abandonadas — NO se daban de baja. Resultado: la misma dirección quedaba en `lexph_suscriptores`/`prospectos` activa, entraba en el próximo blast y volvía a rebotar — justo lo que eleva la tasa de rebote del warmup. Verificado: 48 soft bounces en 24h, 0 suprimidos.
- **Fix (mig 0740):** `v_suppress` extendido a **TODA queja y TODO bounce**, con UN carve-out: NO suprime los transitorios de **contenido** (`Transient/ContentRejected`, `MessageTooLarge`, `AttachmentRejected`), porque esos rebotan por culpa de NUESTRO contenido (tamaño/antispam), no por dirección mala — suprimir ahí purgaría contactos **válidos** y taparía un problema nuestro. La maquinaria de baja ya existía (email_suppression global + `prospectos.estado_captacion='baja'` + `lexph_suscriptores.estado='baja'` + carve-out de cliente puro vía `email_bloqueado_total`); sólo se amplió el disparador. Además: el **aviso a gerencia** por cliente que rebota se gatea aparte (`v_alert_cliente`) a permanente/queja, para que el copy "rebote permanente" siga siendo fiel (coherencia aviso↔display, §6e) y no floodee por soft bounces. **Backfill:** los 47 soft bounces históricos válidos purgados (32 baja de audiencia + 15 huérfanos a supresión global); el 1 ContentRejected intacto. El loop queda cerrado: la selección de audiencia del newsletter hace `NOT EXISTS (email_suppression)` → las purgadas no se re-envían.
- **e2e (rollback):** soft General (prospecto) → baja + supresión ✓; soft ContentRejected (prospecto) → intacto, sin supresión ✓; soft MailboxFull (lexph) → baja ✓. R16 OK (1 sola firma, sin overload). R18 (smoke de la RPC) cumplido.
- **Prevención:** al definir una política de supresión por rebote, distinguir **bounce de dirección** (General/MailboxFull/Permanent → purgar) de **bounce de contenido** (ContentRejected/MessageTooLarge/AttachmentRejected → NO purgar al destinatario; es señal sobre el mensaje). Un Transient de SNS llega tras agotar reintentos: es señal sólida de no-entregable, no un defer momentáneo.
- **Auditoría independiente (2026-11-26, pedido de Pablo — otra sesión revisa a la programada):** §6 completa (estático + e2e re-ejercitado). **APROBADO: robusto, seguro, certero, eficaz.** Verificado: (a) lógica de supresión por tipo (General/MailboxFull→baja, ContentRejected→intacto, queja→baja); (b) **carve-out de cliente** — un cliente activo que rebota por SES queda `email_esta_suprimido=true` PERO `email_bloqueado_total=false` → **conserva transaccional** (lo más crítico, está bien); (c) baja real en prospecto+lexph; (d) **seguridad** ACL `{postgres, service_role}` (sin anon/authenticated — no repitió el hueco de E-GG-302); (e) webhook pasa `"Type/SubType"` y el regex substring matchea → carve-out de contenido dispara en prod; (f) backfill completo (0 soft históricos sin suprimir / activos); (g) freno sano (pct 3,4% 24h, bajo los 3 umbrales) y la purga baja el rebote futuro. **Único hallazgo menor:** el comentario de la mig dice "R18: smoke e2e incluido abajo" pero el bloque e2e NO está en el archivo (se corrió aparte) — conducta correcta igual (re-ejercitada en la auditoría), sólo el claim del archivo es inexacto. Sin fixes necesarios.
- **Fecha / módulo:** 2026-11-26 · DGG-273 · mig 0740 · `ses_feedback_ingest` (el edge `ses-event-webhook` NO cambió). Auditada independientemente y aprobada.

## E-GG-306 (2026-11-26) — El health-check de la cola de emails daba falso "Alerta crítica" al leer el goteo de marketing SES como cola transaccional atascada (DGG-274)

- **Síntoma (lo que vio Pablo):** banner rojo en el panel de gerencia: *"Alerta crítica · Cola de emails: 200 emails en cola (throttle 60s; ~3h para drenar)"*. Intuición correcta de Pablo: con el carril SES nuevo, los topes de cada canal cambian — el número "no significaba" lo que el banner decía.
- **Realidad (cola due en ese momento):** carril **transaccional** (Gmail, prioridad ≤5): **1 mail** (sano). Carril **marketing** (SES, prioridad ≥6): ~16.249 — LexPH 8.310 + federal 7.834 + captación 104 — drenando **a propósito** por goteo (captación 100/día, federal rampa, LexPH ≤1500/día). El carril que debía preocupar estaba vacío; la "cola atascada" era el goteo de marketing por diseño.
- **Causa raíz (3 bugs):**
  1. **Chequeo carril-ciego.** `check_email_queue_atascada` contaba TODA `email_queue` (cualquier prioridad), topeada a `.limit(200)` → siempre reportaba "200" aunque el real fueran 16k, y pintaba el goteo de marketing como atasco.
  2. **"Cupo SES agotado" confundido con "cron caído".** El throttle global `last_sent_at` lo sella **sólo** el carril Gmail (dispatch-emails L681). Cuando el cupo diario SES se agota y lo único en cola es marketing, no sale ningún Gmail → `last_sent_at` se pone viejo → la rama crítica gritaba "cron caído?" sin que nada estuviera roto.
  3. **Severidad latcheada.** `health_flow_record_run` dejaba la alerta en `critical` para siempre (hasta resolver) pero seguía sobre-escribiendo `last_error` con el detail de runs posteriores (ya sólo warning) → severidad CRÍTICA con texto de warning ("~3h para drenar"): incoherente, y el rojo no bajaba aunque el estado real mejorara.
- **Fix:**
  - **Edge `health-flows-check` (chequeo carril-aware):** `check_email_queue_atascada` ahora vigila **sólo el carril transaccional** (prioridad ≤5 — es el único cuyo ritmo sella el throttle global). Falla real = transaccional viejo (+20 min) **Y** Gmail mudo (+20 min). El marketing va como **contexto informativo** en el detail (`marketing en goteo por SES: N en cola (no es alarma)`), nunca como alarma. Métrica honesta (backlog transaccional real, no el 200 topeado). `prioridad` es NOT NULL default 5 → el corte ≤5/>5 no deja ningún mail afuera.
  - **Mig 0741 (`health_flow_record_run`):** la severidad de una alerta abierta **refleja el último run** (des-escala critical→warning cuando mejora); el banner poolea en vivo y cierra en `ok`, así que no se pierde señal y severidad+texto quedan coherentes.
- **§6 (doble auditoría):** (A) mirror SQL de la lógica nueva contra la cola real → `ok · transaccional al día` (tx_backlog=0, marketing_due=16.249 como contexto). (B) e2e DO+rollback: alerta critical → run warning des-escala a warning con texto coherente → run ok la resuelve; 0 residuo QA. (C) **EJERCITAR el edge real deployado** (origen manual): `overall=ok`, `email_queue_atascada=ok` → *"Transaccional al día · marketing en goteo por SES: 16249 en cola (no es alarma)"*, 0 alertas activas tras el run.
- **Prevención:** cuando un canal migra a un carril con topes propios (SES goteo), TODO monitor de "cola/backlog" tiene que ser **carril-aware** — separar lo que debe drenar en minutos (transaccional) de lo que drena en días por diseño (marketing). Un "backlog grande" en un carril de goteo es el estado esperado, no una alarma. Y la severidad de una alerta debe reflejar el estado actual, no latchear (incoherencia severidad↔texto).
- **Fecha / módulo:** 2026-11-26 · DGG-274 · edge `health-flows-check` (v15) + mig 0741 · gatillado por la pregunta de Pablo sobre el banner.

### E-GG-306 · residuo cerrado (DGG-274, mig 0742) — carril por SLUG, no por prioridad

El fix original de E-GG-306 clasificó el carril transaccional por `prioridad <= 5`. Pero el **dispatcher rutea por SLUG** (`marketingUtmFor`: prefijos `lexph-newsletter`/`captacion-`/`federal-`/`ofrecimiento-`/`engagement-`), no por prioridad. Un mail de marketing encolado en prioridad ≤5 (ej. `dispatch-vencimientos` encola `ofrecimiento-rpac-renovacion` en prioridad 2/5) va a SES por su slug pero el health lo contaba como transaccional → podía gritar "1 transaccional en cola, Gmail mudo (cron caído?)" por una fila de marketing esperando el goteo. Detectado por la auditoría multi-agente §6 (verificado con datos: 13+ filas `ofrecimiento-%` en prioridad 5; una esperó ~190 min hoy y la corrida de health cayó dentro — zafó de CRITICAL por 2 min de un envío Gmail previo, sin guard). **Fix:** RPC `email_cola_carriles()` (mig 0742) clasifica la cola DUE por el MISMO criterio que el dispatcher (slug) y devuelve {tx_backlog, tx_oldest_due, mkt_backlog}; el edge la usa en vez de `prioridad<=5`. NULL-slug → transaccional (conservador). **§6:** edge real ejercitado → `ok` "1 transaccional(es) en cola, drenando · marketing en goteo por SES: 16250 en cola (no es alarma)". Nota relacionada (NO fixeada, es ordenamiento de envío no medición): `dispatch-vencimientos` encola un slug de marketing en la banda de prioridad transaccional (2/5) — flaggeado para decisión.

## E-GG-307 (2026-11-26) — La página "Correos enviados" contaba los CANCELADOS como "Fallidos" y el goteo SES como "Pendientes" de alarma (DGG-274)

- **Síntoma:** en gerencia → Configuración → Correos enviados, el gerente veía **"Fallidos: 10.240"** y **"Pendientes: 16.248"** en tono de alarma, con el carril transaccional sano.
- **Causa raíz:** la vista `v_email_registro` clasificaba como `'fallido'` toda fila de `email_queue` con `ultimo_error IS NOT NULL OR intento>=max_intentos` — lo que barría los **cancelados** (`status='cancelled'`: marketing dado de baja/purgado) junto con los fallos reales. Verificado: de los 10.240 "fallidos", **10.130 eran cancelados** y sólo **110 fallos reales**. Y "Pendientes" era el goteo de marketing SES por diseño (16.248), mostrado como alarma al lado de "Fallidos". Mismo patrón carril-ciego de E-GG-306, en otra superficie (lo destapó la auditoría §6 "¿otros chequeos miden mal con SES?").
- **Fix (mig 0743):** (1) vista: `status='cancelled'` → estado `'cancelado'` (distinto de `'fallido'`) + columna `carril` (transaccional/marketing por slug, la misma fuente que rutea el dispatcher: `marketingUtmFor`). (2) RPC `gerencia_email_registro_kpis`: desglose honesto → `pendientes` (transaccional), `en_goteo` (marketing SES, informativo), `enviados`, `fallidos` (reales), `cancelados`. (3) Front (`emails.ts` + `EmailQueuePage.tsx`): 5 tarjetas (Total / Pendientes / **En goteo·SES** en tono calmo / Enviados / Fallidos), filtro de estado con `en_goteo` y `cancelado`, badge `cancelado`. NULL slug → transaccional (conservador).
- **Verificado:** RPC post-fix → `pendientes=0, en_goteo=16.248, enviados=16.716, fallidos=110, cancelados=10.130` (antes "fallidos"=10.240). Fan-out §6a: únicos lectores = `listEnvios` + `contarEnviosKpis` (verificado).
- **Prevención:** un email **cancelado** (baja/purga/supresión) NO es un **fallo de entrega** — son estados distintos. Y todo KPI/contador sobre la cola debe separar el carril transaccional (lo que debe drenar ya) del goteo de marketing SES (estado esperado, informativo). Misma lección que E-GG-306.
- **Fecha / módulo:** 2026-11-26 · DGG-274 · mig 0743 · `v_email_registro` + `gerencia_email_registro_kpis` + EmailQueuePage.

## E-GG-308 (2026-11-26) — Dos monitores leían un 502 de ENVÍO (SES/Gmail) como "secret desalineado" / "cron caído" (DGG-274)

- **Contexto:** `dispatch-emails` devuelve `jsonError(502,'{ok:false,error:"ses ..."}')` ante un rechazo TRANSITORIO del carril SES/Gmail/OAuth — un error de ENVÍO ya manejado (failJob + reintentos + `ses_freno_check`). Dos monitores lo confundían con una falla de infra/secret.
- **#3 `check_cron_secret_alineado` (health-flows-check):** POSTea a los 3 dispatchers con el bearer y clasificaba `status>=500` como `critical: "Secret desalineado"` → push a toda la gerencia. Un 502 de SES → falso "el secret/cron está roto" (cuando el bearer PASÓ — si estuviera mal daría 401). Latente (ok en 50 corridas) pero sin umbral. **Fix:** SÓLO 401/403 = secret desalineado (critical); 5xx/red = `warning` aparte ("el bearer pasó, probable hipo de envío con gobernanza propia"). Deployado (health-flows-check v18).
- **#4 `db_health_metrics` bloque `cron_http` (mig 0744):** cuenta `net._http_response` con `status>=400 OR timed_out` como "flujo automático caído" (crit ≥150/24h). El cron `dispatch-emails-1min` (net.http_post) grava cada 502 de SES → un burst de throttling podría pagear "cron caído" sin infra caída. **Fix:** excluir del conteo los 502 de envío manejados — `status=502 AND NOT timeout AND content ~ '{ok:false,error:"ses|gmail|oauth ..."}'`. Timeouts, 401, otros 4xx y 5xx sin ese cuerpo (caída real) SIGUEN contando. `coalesce(content,'')` para que un 502 sin cuerpo (crash) cuente. Verificado: excluye ses/gmail/oauth, cuenta infra y sin-cuerpo.
- **NO fixeado a propósito (drift R7):** la raíz sería que `dispatch-emails` no devuelva 502 por error de envío (devolver 200 {ok:false}); pero es edge money-crítico con drift conocido (`reference_edge_deploy_drift_r7`) → no se redeploya a ciegas. Los fixes viven en el health-check (edge seguro) y en SQL. **Nota menor aceptada:** el POST de `cron_secret_alineado` dispara 1 envío del próximo job 2×/día — impacto ~nulo (es el mismo job que el cron */1min mandaría en ≤1 min, respeta el cupo SES); no se agrega probe-mode para no tocar los 3 dispatchers.
- **Prevención:** un error de ENVÍO manejado por el dispatcher (reintentable, con su propia gobernanza de reputación) NO es una caída de infra ni un secret roto. Todo monitor que lea el status HTTP de un dispatcher debe distinguir 401/403 (auth) de 5xx (downstream del proveedor).
- **Fecha / módulo:** 2026-11-26 · DGG-274 · health-flows-check (check_cron_secret_alineado) + mig 0744 (db_health_metrics).

## E-GG-309 (2026-11-26) — El freno de autopausa SES medía reputación con cohortes temporales distintas (re-pausa espuria) + next_email_slot arrastraba el goteo (DGG-274)

- **#5 `private.ses_freno_check` (+ panel `ses_lane_estado`):** medían la tasa de rebote/queja con denominador = envíos HECHOS en 24h (`sent_emails.enviado_at`) y numerador = eventos RECIBIDOS en 24h (`ses_feedback_events.recibido_at`) — **no son los mismos mails**. Hoy coincide (goteo reciente: 1503/49/3.26% idéntico por cohorte, verificado), pero estructuralmente: (a) diluye la tasa durante una ráfaga, y (b) la **infla tras reanudar** (rebotes viejos del lote pre-pausa, recibido_at reciente, contra un denominador chico de warmup) → **RE-PAUSA ESPURIA**. La tasa HARD (gatillo real de AWS) ya era casi tiempo real, así que el riesgo es sobre-pausa (molesto, SEGURO), no dejar pasar un lote tóxico. Veredicto del verificador: PLAUSIBLE.
- **Fix (mig 0745):** helper único `private.ses_reputacion_cohorte(desde)` mide por **cohorte del envío** — join `ses_feedback_events → sent_emails` por `provider_msg_id`, **numerador ⊆ denominador** (como `lexph_freno_rebotes_check`). No puede inflar (se auto-sana); los rebotes viejos quedan atribuidos a sus envíos viejos (fuera de ventana). El freno Y el panel usan el MISMO helper → display == gate (coherencia §6e). Un envío con transitorio+permanente se cuenta 1 vez como hard. **e2e (rollback):** inyectados 40 transitorios recientes de envíos fuera de ventana → cohorte=64 (== base, NO infla) vs viejo_por_recibido=104 (+40 → habría re-pausado). Campos críticos del dispatcher (`restante_hoy`/`pausado`) intactos; breach=false. Cupo diario sigue por conteo (volumen, no cohorte). **Nota:** el helper acota `ev` por `recibido_at >= desde` sólo para podar el scan — correcto porque un evento de un envío de la ventana siempre llega ≥ el envío ≥ desde.
- **#6 `private.next_email_slot` (legacy, 0 callers — mig 0379 lo marcó descartado):** tomaba `MAX(enviado_at)` sobre TODO `sent_emails`, así que el goteo SES le clavaría el slot en now+5min si se reactivara. **Fix:** scopeado al carril transaccional (`from_email NOT ILIKE '%@envios%' OR NULL`). Queda correcto si vuelve a usarse para pacear lotes/comprobantes.
- **Verificado sano (NO bug, de la misma auditoría):** cupo de warmup (`ses_warmup_cap_hoy`/`ses_lane_estado.enviados_hoy`) cuenta TODOS los envíos SES por dominio `@envios.gestionglobal.ar` (no un sub-lane) → warmup NO derrotado; denominador de reputación SES-only (no mezcla Gmail); `lexph_freno_rebotes_check` ya medía por cohorte (modelo a copiar).
- **Prevención:** una tasa (rebote/queja) debe medir numerador y denominador sobre la **misma población** (cohorte), nunca dos ventanas temporales independientes de "eventos recibidos" vs "acciones hechas" — o diluye/infla según el ritmo. Y un throttle global no debe mezclar carriles con ritmos distintos.
- **Fecha / módulo:** 2026-11-26 · DGG-274 · mig 0745 · `ses_reputacion_cohorte` (nuevo) + `ses_freno_check` + `ses_lane_estado` + `next_email_slot`.

## E-GG-310 (2026-11-26) — Importador de consorcios: el UPDATE/re-point pisaba la base de facturación con defaults (DGG-275 F0)

- **Contexto:** nuevo importador de consorcios desde Excel (`consorcio_import_batch`, mig 0746) para la facturación DDJJ por-consorcio. Caught por la auditoría §6 obligatoria ANTES de producción (3 agentes REVISAR) — nunca fue bug en vivo.
- **Causa raíz:** el `UPDATE` (tanto en la rama re-point como en la de misma-admin) escribía `condicion_iva`, `facturar_con_cuit_administracion`, `monto_abono` y `unidades_funcionales` de forma **incondicional**. El front (`consorciosImport.ts`) no manda `condicion_iva` ni `facturar_con_cuit_administracion`, y si el Excel no trae columna de abono/UF, mandaba `0`. Resultado: toda actualización/re-point de un consorcio pre-existente **reseteaba en silencio** la condición IVA→`consumidor_final`, `facturar`→`false` y pisaba `monto_abono`/`UF` a 0 — corrupción de la base de facturación DDJJ por-consorcio.
- **Fix (mig 0747):** **coalesce-preserve** — en el `UPDATE`, cada campo numérico/enum/bool es `coalesce(<valor del Excel o NULL>, <columna existente>)`; los defaults (`0`/`consumidor_final`/`false`) van **sólo en el INSERT**. El front (`consorciosImport.ts`) manda `monto_abono`/`unidades_funcionales` como `number|null` (NULL = columna no mapeada o vacía = "no tocar"), y no manda `condicion_iva`/`facturar` (se preservan).
- **Verificado (e2e rollback):** consorcio con `condicion_iva='responsable_inscripto'`, `facturar=true`, `monto_abono=50000` re-importado por CUIT a otra admin sin esas columnas → **preservó** los 4 campos (abono=50000, cond=responsable_inscripto, fact=t, uf=10), sólo cambió `administracion_id`.
- **Prevención:** en un UPSERT, "columna no provista" ≠ "poner default/0". Distinguir NULL (no tocar) de valor explícito; defaults sólo al crear. Consistencia contable (una base de facturación, no pisarla por un import parcial).
- **Fecha / módulo:** 2026-11-26 · DGG-275 F0 · mig 0746→0747 · `consorcio_import_batch` + `consorciosImport.ts`.

## E-GG-311 (2026-11-26) — Importador de consorcios: el re-point perdía el cambio de administrador por colisión de código (DGG-275 F0)

- **Contexto:** mismo chunk, misma auditoría §6. El re-point (reasignar un consorcio por CUIT a la administración que lo administra hoy — regla de dominio [[project_ddjj_consorcios_snapshot]]) es la razón de ser de la feature.
- **Causa raíz:** el `UPDATE` del re-point ponía `administracion_id = destino` pero **conservaba el `codigo` del administrador viejo**. Como `consorcios` tiene `UNIQUE(administracion_id, codigo)` (0002:176) y ambos administradores suelen usar códigos secuenciales ("01","02"…), si la admin destino ya tenía ese código el UPDATE violaba el UNIQUE → caía en `EXCEPTION WHEN OTHERS` por fila → el cambio de administrador **se perdía en silencio** (fila-error) y futuros comprobantes DDJJ saldrían con el deudor equivocado. Menores asociados: dedup de filas sin CUIT ni código por `left(normalizar_nombre,40)` podía **fusionar edificios distintos**; faltaba índice de la FK `autor` del log (R11/E48).
- **Fix (mig 0747):** al re-apuntar, **resolver un `codigo` libre** en la admin destino (candidato = código del Excel / código viejo; si colisiona, sufijo `-N` hasta liberar). Dedup de filas sin CUIT ni código por **`nombre_normalizado` completo** (no truncado) dentro de la admin — estable e idempotente, sin fusionar distintos. Índice `idx_consorcio_import_log_autor`. Promoción de documento guardada a `dni_ficticio→cuit` (nunca pisa un CUIT existente distinto).
- **Verificado (e2e rollback):** admin destino con un consorcio ya en código `ZZREP`; re-point de otro consorcio (por CUIT) que traía ese mismo código → resolvió a `ZZREP-2` y **sí** reasignó (repunteados=1), sin fila-error. Dedup por nombre: 2×"Unico"+1×"Distinto" → creados=2, actualizados=1 (no fusiona).
- **Prevención:** un UPDATE que mueve una fila a otro scope con UNIQUE compuesto debe resolver la clave en el scope destino, no confiar en que no colisione; capturar `unique_violation` no alcanza si el objetivo era que la operación ocurra.
- **Fecha / módulo:** 2026-11-26 · DGG-275 F0 · mig 0747 · `consorcio_import_batch`.

## E-GG-312 (2026-11-26) — Gerencia no se enteraba cuando la gestoría informaba credenciales de DDJJ (DGG-275 F1)

- **Contexto:** flujo DDJJ (relevamiento). La gestoría externa, por URL tokenizada, informa el usuario/contraseña del Portal de DDJJ vía `credencial_reg_proponer_gestor`. Es un paso que puede tardar semanas (depende de la velocidad del administrador).
- **Causa raíz:** la RPC sólo hacía el upsert de `prop_*` y marcaba el acceso usado — **no avisaba a nadie**. Gerencia sólo veía la propuesta si abría la cola de moderación (pull). Y en el dashboard, las credenciales pendientes vivían dentro de `AportesGestoriaWidget`, que es **ocultable** (X) y filtra por "nuevas" (`created_at > dismissedAt`) → si el gerente lo ocultaba, la credencial DDJJ desaparecía del Inicio hasta que llegara otra. Pendiente invisible.
- **Fix (mig 0748 + frontend):** (1) tras el upsert, `PERFORM notify_all_gerentes('credencial_ddjj_propuesta', ...)` → **campanita + push + mail** (carril transaccional, sin exponer usuario/contraseña), envuelto en `BEGIN/EXCEPTION` para que un fallo del aviso nunca bloquee la propuesta (R16 misma firma, R17 secdef). (2) **Widget persistente** `CredencialesModerarWidget` en el dashboard de gerencia: lista las credenciales pendientes (`credencial_reg_moderacion_pendientes` por `prop_at`), **NO ocultable**, se mantiene mientras haya pendiente; se removieron las credenciales de `AportesGestoriaWidget` para no duplicar. (3) ícono `KeyRound` para el evento nuevo en la campanita.
- **Verificado (e2e rollback):** propuesta por token → **campanita=2 + mails=2** a los gerentes, **fuga_password=0**, cuerpo limpio. Auditoría §6 (3 agentes): 2 ajustes menores fixeados in-chunk (`data-gg-plain` en el header del widget para no doble-decorar con el tema de marca; entry de ícono en la campanita).
- **DUDA heredada flaggeada (NO de F1, pre-existente, flag OFF):** el trigger `credencial_ddjj_aviso` (0693, aviso al CLIENTE al publicar) dispara su `WHEN` sobre cualquier update de una fila publicada-sin-sellar; un update prop-only del gestor podría, con el flag `ddjj_avisos_habilitados` en ON, avisarle al cliente de más. Hoy inocuo (flag OFF). Se cierra en el flip ("disparemos los avisos de DDJJ"): sellar antes, o endurecer el `WHEN`. Anotado en memoria `project_ddjj_avisos_y_banners_premium`.
- **Prevención:** un dato que requiere ACCIÓN de gerencia (moderar) no debe vivir sólo en una superficie ocultable/solo-novedades; necesita un recordatorio persistente + un aviso activo multicanal. Un pendiente que depende de que alguien "abra la cola" es un pendiente invisible.
- **Fecha / módulo:** 2026-11-26 · DGG-275 F1 · mig 0748 · `credencial_reg_proponer_gestor` + `CredencialesModerarWidget` + `AportesGestoriaWidget` + `NotificationBell`.

## E-GG-313 (2026-11-27) — DDJJ F3: emisión masiva por-consorcio + vínculo N:1 comprobante↔trámite (DGG-275)

- **Contexto/feature:** wizard de cierre DDJJ que emite el lote de comprobantes (único a la admin o uno por consorcio: receptor=consorcio, deudor=admin). Antes el gate de cierre y las señales de cobranza resolvían "comprobantes del trámite" por vínculo **single** (`tramites.comprobante_id` o `solicitudes`), sin `comprobantes.tramite_id`. Con N comprobantes por-consorcio, N-1 quedaban invisibles al gate → el trámite podía cerrarse con impagos.
- **Fix (migs 0749/0750):** columna `comprobantes.tramite_id` (N:1, FK ON DELETE SET NULL, índice parcial) + extensión de las 5 señales (`cobro_pendiente`, `cobro_estado`, `comprobante_pendiente`, `tramite_cobro_resumen`, gate `tramite_cerrar_exige_cobrado` rama b) con `OR c.tramite_id = <trámite>`. **Seguridad por construcción:** todo comprobante histórico tiene `tramite_id=NULL` → el OR es inerte para datos actuales (0 cambio de comportamiento; verificado `comps_con_tramite_id=0`). RPC `tramite_emitir_comprobantes_ddjj` reusa `emitir_comprobante_manual` (X) por línea y estampa `tramite_id`. Front: `WizardCierreDdjj` (grilla editable, reusa el importador F0) + ruteo DDJJ en `TrackingDetailPage`.
- **Hallazgos de la auditoría §6 adversarial (4 agentes) fixeados in-chunk (mig 0751 + front):** parse de precio AR (`35.000`→$35, bomba contable → `parseMoneyInput` locale-aware), piso precio>0 por línea (grilla + server), aislamiento del try/catch sin re-cast del raw a uuid (B1), guards (array, único=1 línea, idempotencia salvo `p_forzar`), toast condicional (emitidos=0→error), refetch al cerrar con "Cerrar"/X, merge al importar (no pisa ediciones), Cond. IVA read-only (no mutar maestro), ruteo por predicado canónico `rpac_ddjj||dj`. Flaggeado R15 (parity): el wizard no cobra-al-emitir (alineado con "cierre evoluciona con la cobranza"; el gate bloquea el cierre mientras haya saldo) ni espeja `solicitudes.comprobante_id` (blast bajo: DDJJ omite el comprobante en el alta).
- **Verificado e2e (rollback):** emisión por_consorcio 2 líneas → 2 comprobantes receptor=consorcio/deudor=admin, cta cte 36.000, gate bloquea (cobro_pendiente=t); guards (único>1 rechaza, precio0→error de fila, idempotencia bloquea). ARCA dormido → sólo tipo X; fiscal por-línea se habilita al activar ARCA (flaggeado).
- **Fecha / módulo:** 2026-11-27 · DGG-275 F3 · migs 0749/0750/0751 · `comprobantes.tramite_id` + `tramite_emitir_comprobantes_ddjj` + `WizardCierreDdjj` + señales de cobranza.

## E-GG-314 (2026-11-27) — DDJJ F3: cancelar un trámite con lote dejaba deuda fantasma (tramite_cancelar omitido del fan-out)

- **Contexto:** lo cazó la auditoría §6 adversarial de F3 (ángulo A/D). `tramite_cancelar` (0269, DGG-95) es un 6º consumidor del vínculo comprobante↔trámite que el sweep de 0749 **no enumeró** (sólo extendí los 5 lectores de cobranza, no el escritor).
- **Causa raíz:** el loop de anulación de `tramite_cancelar` matcheaba sólo `tramites.comprobante_id` (el PRIMERO del lote, backfilleado por 0750) + `solicitudes` (ninguna en DDJJ). Cancelar un trámite DDJJ con lote de N comprobantes y "Anular comprobante" → **anulaba 1 y dejaba N-1 VIVOS** con saldo: el administrador seguía debiendo N-1 comprobantes de un trámite cancelado, en cta cte/morosos/recupero, sin UI para limpiarlos. Reintroducía exactamente la "deuda fantasma" que DGG-95 cerró.
- **Fix (mig 0751):** `OR c.tramite_id = p_tramite_id` en el loop de `tramite_cancelar`; `v_saldo_favor` pasa a cobranzas reales (`SUM(monto_imputado)`) para coincidir con el diálogo. Copy del diálogo de cancelación pluralizado (N comprobantes) — `tramite_cobro_resumen` expone `cantidad`/`cantidad_anulable`.
- **Verificado (e2e rollback):** lote de 2 → `tramite_cancelar(anular=true)` → anulados=2, **VIVOS=0** (cero deuda fantasma).
- **Prevención:** al agregar un vínculo N:1, enumerar TODOS los consumidores — lectores Y **escritores** (anulación, recupero, cancelación). Un barrido §6a de fan-out que sólo mira lectores deja pasar el escritor. Smoke e2e del cancel con lote N≥2.
- **Fecha / módulo:** 2026-11-27 · DGG-275 F3 · mig 0751 · `tramite_cancelar`.

## E-GG-315 (2026-11-27) — DDJJ F3: al reconstruir tramite_cobro_resumen se revirtió el fix NC de 0703 (saldo-a-favor inflado)

- **Contexto:** lo cazó la auditoría §6 adversarial (ángulo A, R15/R16). Al extender `tramite_cobro_resumen` en 0749, lo reconstruí sobre el cuerpo **viejo (0270)** en vez del vigente (0703), **revirtiendo en silencio el fix (8) de DGG-259**.
- **Causa raíz:** 0703 había cambiado `pagado_anulable` de `sum(total − saldo_pendiente)` a `sum(monto_imputado)` (cobranzas REALES). Mi 0749 lo volvió a `total − saldo`. Con una **nota de crédito** (que baja `saldo_pendiente` sin cobranza), `total − saldo` cuenta la NC como "pagado" → el diálogo de cancelación mostraba un saldo-a-favor **inflado**. Afectaba a TODO trámite con NC (función global), no sólo DDJJ. Violaba "consistencia contable absoluta".
- **Fix (mig 0751):** reconstruido sobre el cuerpo de 0703 (`cobrado = SUM(mi.monto_imputado)`) + el 3er camino `tramite_id` + `cantidad`.
- **Prevención:** al hacer `CREATE OR REPLACE` de una función para extenderla, **partir SIEMPRE de la versión viva (la última migración que la define), no de la primera que aparece en el grep**. Verificar con `pg_get_functiondef` en vivo antes de reescribir.
- **Fecha / módulo:** 2026-11-27 · DGG-275 F3 · mig 0749→0751 · `tramite_cobro_resumen`.

## E-GG-316 (2026-11-27) — DDJJ F3: el FK nuevo `comprobantes.tramite_id` rompió embeds PostgREST (detalle del trámite no cargaba)

- **Contexto:** lo cazó la **prueba en vivo** (la auditoría estática §6 de 4 agentes NO lo vio — es una ambigüedad de schema-cache de PostgREST que sólo se manifiesta en runtime). El detalle de cualquier trámite y la lista de trámites fallaban con *"Could not embed because more than one relationship was found between 'tramites' and 'comprobantes'"*.
- **Causa raíz:** antes había UNA relación tramites↔comprobantes (`tramites.comprobante_id → comprobantes`). La mig 0749 agregó `comprobantes.tramite_id → tramites` (vínculo N:1 del lote) → **DOS** relaciones. Los embeds `comprobante:comprobantes(...)` desde `tramites` (sin FK explícito) quedaron ambiguos y PostgREST los rechaza. Afectaba `fetchTrackingDetail` (`trackings.ts:218`) y la lista `fetchTramites` (`tramites.ts:484`).
- **Fix:** pinnear el FK en el embed → `comprobante:comprobantes!tramites_comprobante_id_fkey(...)` en ambos. (Los otros embeds de comprobantes del repo son desde `arca_emision_queue`/`recupero_acciones`/`partner_atribuciones` = 1 sola relación → sanos; no hay embeds inversos tramites-desde-comprobantes.)
- **Prevención:** agregar un FK entre dos tablas que YA tenían una relación vuelve ambiguo TODO embed PostgREST entre ellas (en ambas direcciones). Al sumar un FK, hacer `grep` de los embeds `tabla:otra(...)` en `src/services/api` y pinnear el FK (`!constraint_fkey`). Es un fan-out de runtime que la lectura estática de SQL no destapa — por eso la prueba en vivo es ineludible.
- **Fecha / módulo:** 2026-11-27 · DGG-275 F3 · `trackings.ts` + `tramites.ts` (embeds).

## E-GG-317 (2026-11-27) — DDJJ F4: al extraer el helper de alta, `solicitud_activar` regresionó la rama "c" con cliente NULL

- **Contexto:** lo cazó la **auditoría §6 adversarial de backend** (agente dedicado) sobre el refactor de F4. Para tener una sola fuente del dup-check DGG-123 extraje `private.administracion_resolver_o_crear` (mig 0752) y reconecté `solicitud_activar` a él. La versión VIVA pre-refactor tenía 3 ramas de resolución de cliente; la rama (c) (`p_cliente_id` y `p_crear_cliente_input` ambos NULL) hacía `v_cliente := v_sol.cliente_id` y, si ese también era NULL, **abría el trámite con `administracion_id` NULL y activaba la solicitud sin error**.
- **Causa raíz:** el refactor delegaba la rama (c) al helper con `(v_sol.cliente_id, NULL)`; cuando `v_sol.cliente_id` es NULL, el helper recibe `(NULL, NULL)` y **lanza** `22023 'administracion_resolver_o_crear: sin cliente ni datos para crear'` → regresión de comportamiento (antes no fallaba) + además filtraba el nombre interno del helper al gerente. Alcanzable: 13 solicitudes no-activadas con `cliente_id` NULL; el wizard en modo "existente" sin cliente elegido manda los 3 args NULL.
- **Fix:** preservar EXACTO el comportamiento viejo — en la rama ELSE de `solicitud_activar`, manejar inline el caso `v_sol.cliente_id IS NULL` (setear `v_cliente := NULL` sin llamar al helper). Verificado e2e (BEGIN/ROLLBACK): solicitud con `cliente_id` NULL → trámite con admin NULL, solicitud activada, **sin error**; ramas (a)/(b) idénticas byte-a-byte.
- **Prevención:** al extraer un helper de un hot-path, EJERCITAR las 3 ramas del original (incluyendo los sub-casos NULL) en e2e antes de cerrar; un helper nuevo con guards más estrictos que el código que reemplaza es una regresión silenciosa. El refactor además re-versionó al repo la definición VIVA de `solicitud_activar` (que había driftado de 0398 — R7).
- **Fecha / módulo:** 2026-11-27 · DGG-275 F4 · `supabase/migrations/0752`.

## E-GG-318 (2026-11-27) — Drawers anidados: Escape cerraba todos a la vez (no sólo el más alto)

- **Contexto:** lo cazó la auditoría §6 de frontend. El wizard de DDJJ externa (F4) abre encima suyo el wizard de cierre/emisión (F3) — dos `Drawer` anidados. `Drawer` registraba un listener global de `window` para Escape por cada instancia abierta, sin conciencia de stack.
- **Causa raíz:** con los dos drawers abiertos, un Escape disparaba el `onClose` de AMBOS → se cerraba el wizard externo entero (perdiendo `result`), no sólo el paso de facturación.
- **Fix:** stack a nivel módulo en `Drawer.tsx` — cada drawer abierto empuja su handler; en Escape, sólo responde el último del stack (el más alto). Comportamiento de un solo drawer intacto. Beneficia a TODO drawer anidado de la app, no sólo DDJJ.
- **Prevención:** cualquier overlay con listener global de teclado debe ser consciente del anidamiento (stack), no asumir que es el único abierto.
- **Fecha / módulo:** 2026-11-27 · DGG-275 F4 · `src/components/common/Drawer.tsx`.

## E-GG-319 (2026-11-27) — DDJJ F4: el botón "Facturar" quedaba habilitado tras emitir (riesgo de re-emisión)

- **Contexto:** auditoría §6 de frontend. En el paso final del wizard de DDJJ externa, el CTA "Facturar la presentación" quedaba siempre activo; tras emitir y cerrar el wizard de cierre, un segundo click lo reabría y re-emitía otro lote.
- **Causa raíz:** el wizard externo no trackeaba si ya se había facturado; el `onGenerado` del wizard de cierre sólo hacía `setCierreOpen(false)`.
- **Mitigación server (ya existente):** el RPC `tramite_emitir_comprobantes_ddjj` (mig 0751) **ya bloquea** la re-emisión (`IF NOT p_forzar AND EXISTS comprobantes no-anulados → RAISE`), así que NO había corrupción de datos — el segundo intento devolvía un error, no comprobantes duplicados. Era un bug de UX (error confuso) + lista sin refrescar.
- **Fix:** estado `facturado` que deshabilita el botón ("Presentación facturada") tras emitir, y `onGenerado` ahora refresca la lista (`onCreado`). Defensa en profundidad: UI + guard de idempotencia server.
- **Fecha / módulo:** 2026-11-27 · DGG-275 F4 · `WizardDdjjExterna.tsx`.

## E-GG-320 (2026-11-27) — Mails SQL con dinero en formato US ("$54,000.00") en vez de AR ("$54.000,00") — DEUDA pre-existente

- **Contexto:** al construir el helper de resumen escalar de F5 (`tramite_ddjj_resumen_comprobantes`), descubrí que el servidor corre en **locale C**: `to_char(54000, 'FM999G999G990D00')` (el patrón canónico que usan los mails SQL de la plataforma, p.ej. `0328:110`, reporte mensual `0711`) devuelve **"$54,000.00"** (miles con coma, decimal con punto = formato US), no el AR "$54.000,00". El frontend en cambio usa `toLocaleString('es-AR')` → AR. → el MISMO monto se muestra distinto según la superficie (front AR vs mails SQL US).
- **Causa raíz:** `to_char` con `G`/`D` respeta `lc_numeric`, que en este servidor es C/US. Los mails que formatean dinero en SQL heredan el formato US.
- **Fix (F5, acotado):** el helper de F5 formatea AR **locale-independiente** (`regexp_replace(to_char(floor(x),'FM999,999,999,990'), ',', '.', 'g') || ',' || lpad(decimales,2)`) → "$54.000,00" verificado (incl. $1.234.567,89 y $0,00). NO toqué los otros mails (fuera de scope de F5).
- **Deuda flaggeada (DUDA para Pablo):** barrer los mails SQL legacy que usan `to_char(...,'...D00')` crudo y migrarlos al formato AR (o a un helper `formato_moneda_ar`) para consistencia total front↔mail. Alineado con [[feedback_consistencia_contable]] (el mismo número —y formato— en todas las superficies).
- **Fecha / módulo:** 2026-11-27 · DGG-275 F5 · `supabase/migrations/0754` (helper) + deuda transversal en mails SQL.

## E-GG-321 (2026-11-27) — DDJJ F5 wiring: posible doble mail por race TOCTOU en "Comunicar al cliente"

- **Contexto:** auditoría §6 adversarial del wiring del botón "Comunicar al cliente" (RPC `tramite_ddjj_comunicar_presentacion`). La idempotencia era un `SELECT EXISTS` sobre `email_queue` sin lock, y `email_queue` no tiene índice único (sólo `pkey(id)`). Dos gerentes abriendo el mismo trámite DDJJ y clickeando "Comunicar" en la misma ventana de ~1s pasaban ambos el chequeo → **dos mails al cliente**. El guard `comunicandoDdjj` del front es por-sesión (no cruza sesiones).
- **Causa raíz:** chequeo de idempotencia no serializado + sin unique constraint que lo respalde.
- **Fix:** `pg_advisory_xact_lock(hashtextextended(p_tramite_id::text,0))` al inicio del RPC → serializa los clicks concurrentes del mismo trámite; el 2º espera, ve el `pending` ya encolado y cae en la rama idempotente. Verificado e2e (no rompe llamadas secuenciales; re-entrante en la misma tx).
- **Bundle de hardening del mismo audit (todos fixeados in-chunk):** idempotencia ahora devuelve `{enviado:false, ya_comunicado:true}` en vez de `RAISE` (el front ofrece el reenvío por flag estructurado, no por matchear el string del error — acople frágil); fallback de período (NULL → año actual, evita "período  " vacío); helper `tramite_ddjj_resumen_comprobantes` NC-aware (`tipo NOT LIKE 'NC\_%'`, consistencia contable defensiva); guard de front con `useRef` antes del confirm; botón excluido en trámites `cancelado`.
- **Verificado OK por el audit (no eran bugs):** gate del flag hermético (is_staff + re-check server-side + front fail-closed → **no hay camino de envío con el flag OFF**); el número del mail coincide EXACTO con la cta cte del cliente al momento del envío; línea interna no dispara 2º mail; sin overloads (R16).
- **Fecha / módulo:** 2026-11-27 · DGG-275 F5 · `supabase/migrations/0755` + `TrackingDetailPage.tsx`.

## E-GG-322 (2026-11-27) — DDJJ F4: el wizard de cliente NUEVO prometía portal+bienvenida pero el trigger de provisión estaba MUERTO en prod

- **Contexto:** QA e2e en vivo del wizard "DDJJ externa" (camino cliente nuevo, 3 escenarios con alias `pabloeacu+qaddjj…@gmail.com`). La pantalla final prometía *"El acceso al portal y la bienvenida con credenciales se envían automáticamente a <email>"*, pero tras crear el cliente **no aparecía usuario de portal, ni perfil, ni mail de bienvenida** (verificado por SQL + logs). Log de Postgres al instante del INSERT: `WARNING: app.service_role_key no configurado · alta-cliente-portal no se invoca para admin <id>`.
- **Causa raíz:** el wizard confiaba SÓLO en el trigger `trg_admin_provision_user` (`private.trg_provision_admin_user_portal`, AFTER INSERT), que hace `net.http_post` al edge `alta-cliente-portal` **únicamente si** `current_setting('app.service_role_key')` existe. Esa GUC **NO está seteada en producción** → el trigger loguea el WARNING y hace `RETURN NEW` sin provisionar nada. La activación de solicitudes NO sufría esto porque llama al edge **desde el front** explícitamente.
- **Descubierto:** ejercitando el flujo (método §6 EJERCITAR, no la lectura estática — el código "parecía" correcto; el bug vivía en una GUC de infra ausente).
- **Fix (commit `80fe15c`, deployado + validado e2e):** el wizard ahora llama al edge idempotente `altaClientePortal` **desde el front** para el cliente nuevo con email (mismo patrón que `solicitud_activar`), y reporta el resultado real ("Acceso al portal creado — bienvenida enviada" / "ya tenía acceso" / error con fallback a la ficha). Validación: corrida post-fix creó usuario + mail `bienvenida-administracion` (status `sent`) sincrónicamente. El edge es idempotente → sin carrera aunque el trigger reviviera.
- **Deuda flaggeada (DECISIÓN de Pablo, otro subsistema):** *por qué* `app.service_role_key` no está en prod. Afecta a TODO alta de admin que dependa del trigger (no sólo DDJJ). Opciones: setearla vía Supabase Vault (endureciendo que no la lea `authenticated`/`anon`), o retirar el trigger y que todas las superficies de alta llamen al edge desde el front.
- **Resolución ROOT (2026-11-27, Pablo: "robustez/seguridad/certeza → para adelante"):**
  - **Audit:** los 4 caminos de alta de admin del front YA provisionan explícitamente vía `alta-cliente-portal` (solicitud_activar/ProcesadorFinal, WizardDdjjExterna, AdministracionFormDrawer y el botón "Crear acceso al portal" de la ficha). En prod: **0 admins activos con email y sin usuario de portal** → la provisión explícita funciona al 100%.
  - **mig 0756:** se **retiró el trigger muerto** `trg_admin_provision_user` + `private.trg_provision_admin_user_portal()`. NO se seteó la `service_role_key` en una GUC (saltea RLS; legible por `authenticated`/`anon` = compromiso total). + kill-switch `config_global.portal_provision_reconciliar_on`.
  - **mig 0757 (backstop):** `private.portal_provision_reconciliar()` + cron `portal-provision-reconciliar` (*/10). Ejercitándolo (§6) salió que `alta-cliente-portal` exige server-side `Bearer=SERVICE_ROLE_KEY` exacto (NO acepta el `cron_secret`; y es edge de hardening C2 → no se redeploya por MCP, R7). Por eso el backstop **NO auto-provisiona: DETECTA** admins con trámite+email+sin-user recientes y **AVISA a gerencia** (campanita/push, `notify_all_gerentes('portal_sin_acceso')`) UNA vez (idempotente por `administraciones.portal_provision_alertado_at`); gerencia resuelve con 1 clic. Validado e2e.
  - **Resultado:** provisión explícita por flujo (inmediata+UX) + badge "Sin acceso al portal" + aviso proactivo a gerencia = certeza, sin el secreto suelto ni redeploy de edge. Ver [[project_portal_provision_guc]].
- **Fecha / módulo:** 2026-11-27 · DGG-275 F4 · `WizardDdjjExterna.tsx` (fix) · migs 0756+0757 (root) · edge `alta-cliente-portal` SIN tocar.

## E-GG-323 (2026-11-30) — Banner "Emails rebotados" (gerencia): mostraba el mail crudo y linkeaba a Comunicaciones cuando el rebote era de un cliente (newsletter/campus); + endurecimiento de auditoría

- **Contexto:** Pablo preguntó por 2 rebotes del Inicio de gerencia (`estudiolozano@fibertel.com.ar` = cliente "Lozano Olga Noemi", aviso de clase IA; `juangonzalez1912@gmail.com` = cliente "Gonzalez Juan Alberto", newsletter LexPH). Ambos son **clientes activos** cuya casilla rebotó; el lado marketing ya se auto-sanó (supresión + `lexph=baja`). Aparecen en el banner a propósito (excepción de `email_bloqueado_total`: rebote webhook/ses de admin activa NO cuenta como bloqueo total, para que gerencia accione). Causa de los rebotes: Gmail "bandeja llena" (González) y rechazo temporal del servidor fibertel (Lozano) — **canal Workspace/Gmail, NO SES**: 0 impacto en la reputación del carril del newsletter (tasa Workspace 7d = 1,29%, 0 quejas).
- **Bug (coherencia aviso↔acción):** la RPC `emails_rebotados_recientes()` traía nombre + `administracion_id` SÓLO por el FK `sent_emails.administracion_id`. Los envíos de newsletter (LexPH) y de campus NO llevan ese FK → la fila mostraba el mail crudo ("juangonzalez1912@gmail.com") en vez de "Gonzalez Juan Alberto" y linkeaba a Comunicaciones en vez de a la **ficha** — justo lo que el copy pide ("corregí su mail de acceso desde la ficha"). El aviso mandaba a una acción sin dar el camino.
- **Fix base (mig 0760 + front):**
  - **mig 0760:** la RPC resuelve nombre + `administracion_id` por **email** (`lower(btrim())`, mismo criterio que `email_bloqueado_total`) cuando el FK viene NULL, prefiriendo admin activa. Firma/columnas idénticas → sin overload (R16 N/A), sin cambio de types.
  - **front:** nuevo helper presentación-pura `src/lib/rebotes.ts::clasificarCausaRebote(error_msg, estado)` → `{etiqueta, probable}` (pedido de Pablo: línea chica con la causa/causa-probable por rebote). El widget muestra el nombre, linkea a la ficha y agrega la 3ra línea con la causa.
- **Doble auditoría §6 (3 agentes REVISAR + EJERCITAR e2e en BD + verificación adversarial):** 10 hallazgos, 7 confirmados / 3 refutados (perf del índice parcial por `btrim`, fragilidad de regex por substrings, y R8 naming — todos despreciables o falsos: el harvester nunca eco el asunto; `src/lib` ya usa naming de dominio en español). **Todos los confirmados se cerraron en el mismo chunk** (premisa "inmejorable"):
  1. (menor, mig 0761) **Resolución por email no-determinística:** el índice `idx_admin_email_lower` NO es único → dos admins pueden compartir casilla; el `LIMIT 1` sin desempate final podía linkear a la ficha equivocada (latente: 0 duplicados hoy). FIX: `ORDER BY (estado<>'baja') DESC, created_at DESC, a2.id`.
  2. (menor, `rebotes.ts`) **Clasificador: falso "La casilla no existe":** el bloque 3 era demasiado goloso y corría antes que dominio/reputación/temporal → `450 mailbox unavailable, try again` (temporal), `dirección IP no autorizada antispam` (reputación por `direcci.*no` greedy) y `550 5.7.1/5.1.2 recipient` caían en "casilla no existe / corregí el mail" (= mandar a corregir un mail que está bien). FIX: acotar la rama de "dirección" a verbos, sacar `mailbox unavailable` suelto, y `550.*(user unknown|unknown user|no such|mailbox)` (en vez de `|recipient`). Verificado con test 14/14.
  3. (nit, `rebotes.ts`) **SPF/DKIM/DMARC mal etiquetado "del lado del cliente"** (es NUESTRA autenticación, no la casilla, §6-e). FIX: rama propia "Rechazado por autenticación del remitente" antes del bloque de reputación.
  4. (menor, `EmailQueuePage.tsx`) **Coherencia fan-out (§6-2bis e):** la grilla "Correos enviados" (a la que linkea el banner) mostraba el DSN crudo mientras el banner mostraba causa en español. FIX: el tooltip del `DeliveryBadge` ahora suma la causa en español para bounced/complained; la columna "Error" queda como log técnico crudo A PROPÓSITO (decisión documentada).
  5. (nit, widget) **`complained`: badge "QUEJA DE SPAM" + etiqueta "Marcado como spam" redundantes.** FIX: para complained se muestra sólo `probable`.
  6. (nit, widget) **Layout mobile 360px:** la 3ra línea (sin truncate) dejaba el botón Descartar centrado contra un bloque alto. FIX: `<li>` a `items-start`.
  7. (menor PRE-EXISTENTE, mig 0761 + widget) **Celda muda (§6-2bis c):** el filtro `nuevos` cortaba por `bounced_at`, pero las quejas de spam llegan con `bounced_at` NULL (3/3 históricas) → una queja de un cliente activo quedaba silenciada del banner para siempre. FIX: la RPC devuelve `evento_at = COALESCE(bounced_at, enviado_at)` (no-nulo) y el front corta por ahí.
  - **Endurecimiento extra:** al re-crear la RPC (DROP+CREATE por cambio de `RETURNS TABLE`), Supabase re-otorgó EXECUTE a `anon` por default-privileges → se revocó explícito (`REVOKE … FROM PUBLIC, anon`); queda `authenticated, service_role` como antes.
- **Verificado:** `tsc`/build limpios; RPC e2e como gerente (2 filas resuelven nombre+ficha, `evento_at` no-nulo); R16 (1 prototipo); EXPLAIN 107ms (<200ms); clasificador 14/14; prueba en vivo en el browser.
- **Fecha / módulo:** 2026-11-30 · DGG-117 · `EmailsRebotadosWidget.tsx` + `src/lib/rebotes.ts` + `EmailQueuePage.tsx` + `emails.ts` · migs 0760 + 0761.

## E-GG-324 (2026-12-01) — Renombre de proveedor no alcanzaba las líneas de caja de PAGO DE OBLIGACIÓN ('Pago · NOMBRE · …')
- **Origen:** Pablo pidió "unificá la obligación para que sume al catálogo" (la caja ya tenía
  "Agregar proveedor", la obligación no). Al implementarlo (mig 0762, `emitir_egreso` ahora
  crea/reusa la fila de `proveedores_frecuentes` y linkea `proveedor_id`), la doble auditoría
  §6 (3 agentes + e2e) destapó un bug PRE-EXISTENTE que el propio cambio volvía alcanzable.
- **Síntoma:** al renombrar un proveedor desde la gestión (DGG-251), las líneas de caja de los
  **pagos de obligación** quedaban con el NOMBRE VIEJO, y el preview "esto actualizará N
  movimientos de caja" subcontaba (daba 0 para esos pagos). Incoherencia contable: la cuenta
  corriente mostraba el proveedor renombrado en la obligación pero el nombre viejo en el pago.
- **Causa raíz:** `registrar_pago_egreso` (mig 0685) escribe la descripción del movimiento como
  `'Pago · ' || proveedor_nombre || ' · ' || concepto`, pero el matcher de caja de las RPC de
  gestión (mig 0692: `renombrar`/`uso`/`eliminar`) sólo conocía el formato de la caja manual
  DGG-120 (`descripcion = NOMBRE` ó `NOMBRE - …`). Nunca matcheaba `'Pago · NOMBRE · …'`.
  Pre-existente para los 43 proveedores del catálogo (renombrar ARCA tampoco tocaba sus pagos),
  pero 0762 lo vuelve alcanzable para CUALQUIER proveedor tipeado en una obligación (antes no
  estaban en el catálogo → no renombrables).
- **Fix (mig 0763):** `renombrar` agrega un segundo UPDATE para el formato `'Pago · OLD · …'`
  (disjunto del primero por el prefijo `'Pago · '`; el delimitador `' · '` evita colisión de
  prefijos tipo 'ARCA' vs 'ARCA SA'); `uso`/`eliminar` suman ese formato al conteo. El pago
  EN EL ACTO usa descripción fija `'Pago en emisión'` (sin nombre) → genérico, se deja intacto
  a propósito y no se cuenta. `uso.caja` queda alineado EXACTO con lo que `renombrar` reescribe
  (el preview no miente). Firmas idénticas → sin overload (R16).
- **Extra del mismo chunk (0762):** (a) normalización de whitespace alineada al `.trim()` de JS
  del front — `btrim(x, E' \t\n\r ')` — para que el mismo nombre pegado con NBSP en caja vs
  obligación caiga en la MISMA fila del índice único (§6 C#3, evita catálogos divergentes);
  (b) nota de diseño corregida: NO es "paridad exacta" con la caja — la obligación cataloga
  TODO texto tipeado (más agresivo, es lo pedido), la caja es alta explícita por botón.
- **Prevención:** cuando una RPC nueva escribe un dato denormalizado con un FORMATO distinto al
  existente (acá la descripción de caja), enumerar TODOS los lectores/reescritores de ese dato
  (§6-2bis-a fan-out) y verificar que cada formato esté cubierto. El bug vivía en el reescritor
  pre-existente que sólo conocía un formato.
- **Verificado:** e2e en BD (BEGIN/ROLLBACK) — alta nueva crea+linkea, dedup case/trim, reusa
  existente sin duplicar, catálogo +1 exacto, cero residuo; renombre reescribe `'Pago · …'` y
  cuenta en `uso.caja`; pago en-acto `'Pago en emisión'` queda intacto; R16 (1 firma c/u, 0
  overloads globales); build limpio; prueba en vivo en el browser.
- **Fecha / módulo:** 2026-12-01 · DGG-251 · `emitir_egreso` + `proveedor_frecuente_renombrar`/`_uso`/`_eliminar` · migs 0762 + 0763.

## E-GG-325 · El aviso "falta la encuesta" mandaba campanita+push pero NO el mail
- **Síntoma:** al disparar el empujón one-time (DGG-277) a los 4 alumnos trabados en la
  encuesta, se crearon 4 campanitas + 4 push pero **0 mails** encolados — y los 4 tenían
  email real válido (no `@padron.invalid`, no suprimidos).
- **Causa raíz:** `public.encolar_email` llama `private.assert_administracion_access(p_admin)`
  cuando `p_administracion_id` **no es NULL** (tenancy guard, R12), que hace `RAISE` si el
  contexto actual no tiene acceso a esa administración. La función de aviso
  (`matricula_avisar_encuesta_pendiente`) pasaba `v_mat.administracion_id` (espejo del mail de
  matriculación 0739). Pero ESTE aviso se dispara desde contextos SIN ese acceso: el backfill
  (rol privilegiado del MCP), un cron de recompute de asistencia (sin JWT), o incluso el propio
  alumno al cumplir una condición. El `RAISE` caía en el `EXCEPTION WHEN OTHERS` del wrapper →
  WARNING y el mail NO se encolaba (campanita+push, que no tocan tenancy, sí salían). El e2e
  inicial no lo cazó porque la matrícula sintética tenía `administracion_id=NULL` (saltea el
  assert) → mail=1 falso-OK. Lo destapó el backfill real (matrículas con admin real) → mail=0.
- **Fix (mig 0765):** el mail del alumno NO necesita metadata de tenancy → se pasa
  `administracion_id = NULL` a `encolar_email` (igual sale por la casilla `cursos`). Re-encolados
  los 4 mails faltantes (campanita+push ya estaban → sin duplicar). 2 CABA = copy "habilita la
  emisión", 2 PBA = copy "descargar".
- **Prevención:** al reusar `encolar_email`/RPCs con tenancy guard desde un trigger/cron/backfill
  (contexto sin JWT de gerente ni del dueño de la administración), pasar `administracion_id=NULL`
  salvo que el contexto garantice el acceso. Y en el e2e de un mail, ejercitar SIEMPRE con una
  entidad que tenga `administracion_id` real, no NULL — el NULL saltea el assert y da falso-OK.
- **Verificado:** e2e con admin NO-NULL (BEGIN/RAISE rollback) → `mail_encolado=1`; 4 mails
  reales en cola con el copy auto/gestión correcto (1 ya `sent`).
- **Fecha / módulo:** 2026-12-02 · DGG-277 · `matricula_avisar_encuesta_pendiente` · mig 0765.

## E-GG-326 · Regenerar los types de Supabase rompía el build (drift del generador sin pin)
- **Síntoma:** prod verde con el `src/types/database.ts` committeado, PERO al correr
  `scripts/generate-types.sh` (p.ej. tras una migración) + `npm run build`, `tsc --noEmit`
  rompía con 4 errores de tipos en 3 archivos (`comunicaciones.ts` 118/140, `emails.ts` 191,
  `tramites.ts` 311). Deuda latente: sólo saltaba al regenerar, no en el deploy vigente.
- **Causa raíz:** el script usaba `npx --yes supabase gen types` **sin pin de versión** → cada
  corrida bajaba el "latest" del CLI. El `database.ts` committeado se generó con un CLI VIEJO; el
  CLI actual (3.5.0) cambió el formato de salida en dos cosas: (1) las columnas `jsonb` **NOT
  NULL** se tipan `NonNullable<Json>` (antes `Json`), y (2) las *computed columns* de PostgREST
  (`cobro_estado`, `cobro_pendiente`, `comprobante_pendiente`, `posible_duplicado`,
  `tramite_tiene_deuda`) ahora se emiten **dentro de `tramites.Row`** como requeridas. (1) rompía
  los casts `as unknown as Json` a campos jsonb de Insert/Update; (2) chocaba con la interfaz
  hand-written `RawListRow extends TramiteRow`, que re-declaraba esas columnas como OPCIONALES
  (TS2430 opcional-vs-requerida). `cobro_estado` es un campo legítimo de TRÁMITES — no tiene nada
  que ver con el chunk de newsletter que destapó el drift.
- **Fix (hygiene de tipos, CERO cambio de runtime):** se eligió **adoptar el generador nuevo** (no
  pinear al viejo) porque es forward-compatible y los tipos quedan más precisos, y el cascade
  medido (whole-project `tsc`) era de sólo 4 sitios. (a) `scripts/generate-types.sh` **pinea**
  `supabase@3.5.0` (`SUPABASE_CLI_VERSION`, overridable) → regenerar es determinista. (b) se
  regeneró `database.ts` con ese CLI. (c) 4 fixes type-only: casts a `NonNullable<Json>` en
  `comunicaciones.ts` (audiencia) y el campo `TemplatePatch.variables` en `emails.ts`
  (`NonNullable<Json>` es asignable también a `Json`, así que aguanta si el generador vuelve a
  tiparlo laxo); y `RawListRow` ahora hace `Omit<TramiteRow, computed cols>` para que sus
  re-declaraciones opcionales no choquen. `mapRaw` y los payloads quedaron intactos.
- **Prevención:** NUNCA dejar `npx --yes <tool>` sin pin para generación de artefactos
  versionados — pinear la versión para que la salida sea determinista (regla 6). Si se bumpea el
  CLI a propósito: regenerar, reconciliar lo que rompa y dejar build verde en el mismo chunk.
- **Verificado:** `npm run build` (tsc+vite) verde; re-correr el script pineado produce un
  `database.ts` **byte-idéntico** (regeneración = no-op determinista, cero drift); `tsc --noEmit`
  exit 0. Cambio 100% type-only (`type`/`as`/`interface`, borrados en build) → JS emitido idéntico,
  sin prueba en vivo aplicable (rama no desplegada + runtime inalterado; ver reporte de cierre).
- **Fecha / módulo:** 2026-12-07 · `scripts/generate-types.sh` · `src/types/database.ts` ·
  `src/services/api/{comunicaciones,emails,tramites}.ts` · supabase CLI 3.5.0.

## E-GG-327 (2026-12-01, cerrado 2026-12-07) — "Último envío" del panel de suscriptores LexPH mentía: leía el cooldown del opt-in (NULL para casi todos), no el envío real

- **Contexto:** health-check de rebotes del 2026-12-01 destapó que el broadcast del newsletter (`supabase/functions/dispatch-emails/index.ts`) **no actualiza** `lexph_suscriptores.last_email_at`. Ese campo lo tocan SÓLO las RPC del flujo de opt-in/bienvenida/re-opt-in (migs 0657/0662/0676/0700/0701/0667), donde está documentado como el **"cooldown anti-abuso del reenvío"** de la confirmación.
- **Síntoma:** la columna **"Último envío"** del CSV de gerencia (`LexphSuscriptoresPage.tsx`, export) leía `last_email_at` → mostraba "—" (nunca contactado) para casi toda la base. Datos reales en prod: **13.137 de 13.146** filas con `last_email_at = NULL`; de los 9.641 `import_nacional` activos, los 9.641 en NULL, pese a que **11.865** suscriptores SÍ recibieron al menos una edición. (Los `import_nacional` entraron pre-confirmados, sin mail de bienvenida individual, así que su único contacto ES el newsletter.)
- **Causa raíz:** fuente equivocada. `last_email_at` es un semáforo de cooldown del opt-in, no un registro de contacto. El registro real de contacto es `sent_emails` (`to_email`, `enviado_at`): TODO envío que sale (cada edición incluida) se inserta ahí. (También: 52 filas de `sent_emails` con `to_email` sin normalizar → el cruce con `email_norm` exige `lower(btrim(to_email))`, no igualdad cruda.)
- **Severidad:** menor / cosmético / pre-existente. Sin riesgo de doble-envío (el dispatcher dedup la edición por otra vía, no por `last_email_at`) ni de supresión/reputación.
- **Decisión (Pablo, 2026-12-01):** "Último envío" = **última EDICIÓN del newsletter** (plantillas `lexph-newsletter%`), no "cualquier mail". El panel mide "¿le llegó el newsletter?"; así no cuenta comprobantes/confirmaciones ajenos. Se eligió la **opción (b) = lectura** sobre la (a) = estampar `now()` en cada broadcast: (a) implicaba ~13k escrituras por edición + churn de realtime sobre un panel que ya throttlea por eso, y NO arreglaba el histórico sin un backfill extra. (b) arregla ~11.8k de una y no escribe nada.
- **Fix (mig 0767 + frontend):**
  - **mig 0767:** RPC de sólo lectura `public.lexph_ultimo_envio_newsletter()` → `TABLE(email_norm text, ultimo_envio_at timestamptz)` = `max(enviado_at)` de `sent_emails` con `template_slug LIKE 'lexph-newsletter%'`, agrupado por `lower(btrim(to_email))`. `SECURITY DEFINER` + `SET search_path` + gate `private.is_staff()` (R12; no-staff → 0 filas, sin fuga). `REVOKE … FROM public, anon` + `GRANT EXECUTE … TO authenticated` (R6). No inserta en ninguna tabla → R17 N/A. Firma nueva con `DROP FUNCTION IF EXISTS` previo (R16).
  - **front:** `getUltimoEnvioNewsletter()` en `services/api/lexph.ts`; el CSV de `LexphSuscriptoresPage` trae el mapa **on-demand al exportar** (único consumidor — no se suma a cada carga del panel), cruza por `email_norm` y formatea la columna, ahora rotulada **"Último envío (newsletter)"**. Si la RPC falla, degrada la columna a "—" con aviso (no aborta el CSV). Se corrigieron además los 2 comentarios obsoletos de la página que atribuían la churn de realtime a `last_email_at` "cambiando ~1/min durante los envíos" (falso); el throttle de 30s se mantiene (protege de ráfagas de eventos reales: altas/bajas/confirmaciones).
- **Integración (frontera de sesiones — por qué 0767/E-GG-327):** el fix nació en la rama `kilby` como `0762`/`E-GG-324`, pero al rebasear sobre `main` ambos IDs estaban tomados por la sesión generalista (`0762_dgg251`, `E-GG-324`=egreso, `E-GG-326`=types-drift). Renumerado a **0767** (próximo libre tras `0766_lexph_newsletter_ses_rafaga`) y **E-GG-327**. El `database.ts` ya traía el tipo generado de la RPC (main lo regeneró el 07-12 contra prod, que la tenía desde el 01-12) → el hunk manual de tipos se descartó. Ledger de prod reconciliado (ver abajo). Lección: respetar el protocolo de `FRONTERA_SESIONES.md` (próximo libre mirando disco + `schema_migrations`; prefijo `NNNN_lexph_*`).
- **Verificado (§6 EJERCITAR e2e en BD):** staff (JWT gerente) → RPC = 12.960 filas = agregado crudo (universo con los envíos de la Edición N°4); no-staff (uid random) → 0 filas (gate R12 OK, sin fuga). R16 → 1 (sin overloads). EXPLAIN ANALYZE 57ms warm (<200ms, R11). `tsc`/build limpios.
- **Hallazgo de la prueba en vivo (por qué el e2e NO alcanza) — PostgREST db-max-rows:** el primer deploy (d0699ab) mostró en el CSV REAL sólo **999** filas con fecha de ~12.960. Causa: `getUltimoEnvioNewsletter` llamaba la RPC **sin paginar** y **PostgREST corta en `db-max-rows`=1000** por request. El e2e directo por SQL NO tiene ese tope (corre como rol postgres), por eso daba 12.960 — exactamente la clase de bug que el browser test caza y el e2e estático no. **Fix (commit 5aa23af):** el front pagina por `.range()` hasta agotar (patrón `listSuscriptores`); la RPC lleva `ORDER BY email_norm` estable (rangos sin solape) + un **índice parcial covering** `(lower(btrim(to_email)), enviado_at) WHERE lexph-newsletter% AND NOT %-preview` → index-only, sin seq scan de toda `sent_emails` (EXPLAIN 192ms→57ms warm). Lección: toda RPC que puede devolver >1000 filas al front se pagina, y se mide con el consumo REAL (CSV/browser), no sólo con `SELECT` directo.
- **Prueba en vivo del CSV: OK** (prod `www.gestionglobal.ar`, gerente, footer `v5aa23af`): "Exportar CSV" → toast "CSV exportado", consola sin errores de app. CSV descargado: columna "Último envío (newsletter)" poblada en **12.954 de 13.148** (los 194 en "—" = suscriptores sin ninguna edición recibida), y la fila de Pablo da **24-nov** (su última edición real, NO el preview del 07-dic) → exclusión de previews confirmada end-to-end. Mobile 360px: claude-in-chrome no fuerza el viewport <1440 en esta máquina (sin device-emulation); el cambio es CSV-only y no toca el layout (header/listas byte-idénticos).
- **Reconciliación de prod (dups de la colisión):** el RPC se aplicó el 01-12 bajo `version=20261201213803 name=0762_lexph_ultimo_envio_newsletter` y su `COMMENT` decía `E-GG-324`. Al renumerar se actualizó el ledger (`UPDATE schema_migrations SET name='0767_lexph_ultimo_envio_newsletter' WHERE version=20261201213803`) y el `COMMENT ON FUNCTION … E-GG-327`, para que prod == repo (saca el "0762 ×2" latente del ledger que flaggeó la frontera). Inocuo en runtime (Supabase aplica por `version`/timestamp, no por el número del archivo).
- **Prevención:** `last_email_at` NO es "último envío"; para "último contacto" leer `sent_emails` por `to_email` normalizado. Regla general (§6-2bis a, fan-out de lectores): un campo cambia de dueño/semántica → enumerar sus lectores. Acá el productor (broadcast) nunca fue dueño de `last_email_at`; el lector (CSV) asumió que sí.
- **Fecha / módulo:** 2026-12-01 (cerrado 2026-12-07) · DGG-244 (LexPH) · `LexphSuscriptoresPage.tsx` + `services/api/lexph.ts` · mig 0767 (el tipo lo aporta el `database.ts` regenerado de main).

## E-GG-328 (2026-12-09) — DGG-279: la descarga del cert externo daba 404 "Bucket not found" + el nodo "Mi certificado" exponía verificación GG

- **Síntoma 1 (cazado en PRUEBA EN VIVO):** "Vista previa/Descargar" de un certificado EXTERNO (GESTAR) abría `…/storage/v1/object/public/gestor-uploads/…pdf` → **404 NoSuchBucket**. `gestor-uploads` es un bucket PRIVADO; `getPublicUrl` arma una URL `/public/…` que NO resuelve (misma causa que E-GG-49). `pdf_storage_path` guarda esa URL completa (es el identificador canónico), pero hay que **firmarla on-click** con `abrirArchivoProtegido()` (`src/lib/storageUrls.ts`, `createSignedUrl` de los buckets firmables) — yo la abría con `window.open` crudo en las 4 superficies de descarga. **Fix:** las 4 (MisCertificados, CertCelebracionBanner, CursoDetalleAlumnoPage, GestionMatriculasTab) pasan a `abrirArchivoProtegido()`. Verificado en vivo: `POST /object/sign/gestor-uploads/…` → 200.
- **Síntoma 2 (cazado por el pase §6 ADVERSARIAL):** el nodo "Mi certificado" del detalle de curso del alumno (`CursoDetalleAlumnoPage`, estado emitido) mostraba "…es verificable" + botón "Verificar autenticidad" (→`/verificar/EXT-`, que da `no_encontrado` tras 0775) + "Código: EXT-" para certs externos — ÚNICA superficie de alumno que quedó sin gatear (el `onDescargar` sí se había parcheado; el bloque de render no). **Fix:** gatear por `certificado.emisor_externo` (copy "emitido por GESTAR", sin botón Verificar, "Emitido por GESTAR" en vez de "Código").
- **Causa raíz (§6 fan-out):** al enumerar los lectores del cert externo se cubrieron las descargas, pero se pasó por alto (a) que el bucket privado exige firma, y (b) que el detalle de curso tiene un bloque de RENDER del cert separado del handler de descarga. La doble auditoría (pase adversarial) + la prueba en vivo los destaparon — ninguno lo veía el build.
- **Fecha / módulo:** 2026-12-09 · DGG-279 · `src/lib/storageUrls.ts` (reuso) + los 5 componentes de campus · commits 4aad7b7 + 5f7a199.

## E-GG-329 (2026-12-10) — DGG-280 · 9 observaciones de JL sobre DDJJ (comprobante, adjuntos, precio, aviso)

Bloque de observaciones de Jose Luis (operador) sobre la sección DDJJ (Declaraciones Juradas
Anuales), tomadas de un Google Doc. Resueltas una por una con auditoría §6 por clúster. Los
IDs de hallazgo con causa raíz propia van abajo; #1 ya estaba cerrado pre-chunk (modal "Pagar
obligación", commit 78c054c).

- **#1 — faltaba "Monotributista" en el selector Alícuota IVA del comprobante.** YA resuelto
  pre-chunk (78c054c). El comprobante DDJJ es tipo X de un emisor monotributo → nunca discrimina
  IVA; el selector se retiró y se muestra read-only "Monotributo · sin IVA".
- **#2/#3 — el Concepto del comprobante no decía el AÑO y aparecía "Exento".** (correctness/UX)
  - **#2 causa raíz:** la descripción de la línea DDJJ era `'Declaración jurada anual (RPAC)'`
    sin el período. Como el precio por consorcio es el valor **anual** (ver DGG-280 en DECISIONES),
    cada comprobante DEBE decir a qué año corresponde. **Fix:** el wizard (`WizardCierreDdjj`) y el
    backstop RPC (`tramite_emitir_comprobantes_ddjj`, mig 0778) concatenan ` · {periodo}` leyendo
    `tramites.periodo`. Backfill idempotente de los existentes (mig 0779): 4 ítems corregidos
    (263→2025, 264/265/266→2026), 0 sin año. R18 smoke e2e OK.
  - **#3 causa raíz:** el PDF y las grillas de detalle mostraban "Exento"/"No gravado" como alícuota
    aun en comprobantes que NO discriminan IVA. **Fix:** `generateComprobantePdf.ts` no empuja esa
    sub-etiqueta salvo A/B con emisor RI; la columna IVA de `ComprobanteDetailPage`/
    `PortalComprobanteDetailPage` muestra `—` salvo tipo A/B.
- **#4/#5 — la documentación/adjuntos cargados al crear la presentación NO aparecían en el
  trámite** (tab vacío). (bug) **Causa raíz:** `WizardDdjjExterna.subirDocs` subía los archivos a
  la tabla **huérfana** `tramite_adjuntos` (vía `subirAdjunto` de `tramites.ts`), que ninguna
  superficie del tracking lee — el tab DOCUMENTACIÓN lee `tracking_lineas.archivos_urls`. **Fix**
  (9cb20d5): `subirDocs` ahora sube por `subirAdjuntoTracking` (bucket `gestor-uploads`) y crea UNA
  línea `documentacion_recibida` (`visible_cliente=false`, autor gerente → sin notificar al cliente,
  verificado contra el guard del trigger). Los 3 archivos huérfanos de prod eran duplicados (los
  mismos PDF ya re-subidos en una línea `gestor_avance` visible) → sin backfill. Baja del path
  huérfano: ver **E-GG-331**.
- **#6 — consorcios activos con "ABONO MENSUAL $0".** (no es bug) El KPI `monto_abono` de la ficha
  del consorcio es un concepto de cartera **desacoplado** de la facturación DDJJ; para clientes
  DDJJ-only está bien en $0. Se explicó a JL; sin cambio de código.
- **#7 — en Cta Cte y Portal aparecían $20.000/consorcio "que no se habían definido".** (UX/data)
  **Causa raíz:** `resolver_precio_servicio` cae a `precio_base` del servicio ($20.000) cuando no
  hay tabulador vigente, y el único tabulador DDJJ ($18.000) **venció el 26/11/2026** →
  silenciosamente pasó a facturar el base, sin que el wizard mostrara de dónde salía el número.
  **Fix:** el wizard (`WizardCierreDdjj`) ahora **muestra** el origen del precio (tabulador vigente
  vs precio base) y aclara que es el valor anual de la DDJJ por consorcio, editable. Pablo confirmó
  $20.000 (base) como precio vigente → mig 0781 retira el tabulador vencido (ya expirado, no cambia
  lo facturado; limpia el estado 'vencido'; 0 refs en `precio_audit`).
- **#8 — cómo editar el importe del consorcio para que cambie en la Cta Cte.** (explicación) El
  precio es editable por emisión en el wizard (columna Precio) y el default se administra en
  **Servicios → Precios** (`/gerencia/servicios/:id`). Un cargo YA emitido no se re-deriva: se
  cambia anulando+re-emitiendo o con una Nota de Crédito (DGG-259).
- **#9 — el aviso "Aporte de gestoría PENDIENTE de revisión" se disparaba al comunicar avances al
  cliente, sin nada pendiente.** → ver **E-GG-330**.
- **Fecha / módulo:** 2026-12-10 · DGG-280 · `WizardCierreDdjj`, `WizardDdjjExterna`,
  `TrackingDetailPage`, `generateComprobantePdf`, `Comprobante/PortalComprobanteDetailPage`,
  `services/api/{tramites,trackings}.ts` · migs 0778-0782 · commits 962c633, 9cb20d5, 383372f,
  a3e8ff0, 55c84a2.

## E-GG-330 (2026-12-10) — DGG-280 #9: aviso "PENDIENTE de revisión" sin nada pendiente (incoherencia aviso↔display)

- **Síntoma:** al enviarle avances/documentación chequeada a la clienta (Yazji, DDJJ), gerencia
  recibía mails "Aporte de gestoría PENDIENTE de revisión: Declaraciones juradas anuales" aunque no
  había nada que moderar.
- **Causa raíz (§6-e):** el trigger `tracking_linea_on_insert` notificaba a gerencia por CUALQUIER
  línea `categoria='gestor_avance'`, ignorando `moderacion_estado`. El único caso legítimo de
  "pendiente" es el aporte de un **gestor externo** (nace `moderacion_estado='pendiente'`, mig 0215).
  Cuando gerencia crea una línea `gestor_avance` para comunicarle al cliente (drawer;
  `moderacion_estado=NULL`), no hay nada que moderar — el widget de moderación ya la excluía (filtra
  `=='pendiente'`, `TrackingDetailPage.tsx:479`) pero el aviso salía igual.
- **Fix (mig 0782):** el bloque de aviso `gestor_avance` exige `moderacion_estado='pendiente'`,
  quedando 1:1 con el widget. `CREATE OR REPLACE` de función-trigger sin cambio de firma (R16);
  sigue `SECURITY DEFINER` + `search_path` (R17).
- **Verificado (§6 e2e, BEGIN/INSERT/ROLLBACK):** línea `gestor_avance` + `moderacion_estado=NULL`
  (caso gerencia) → **0** avisos; línea + `='pendiente'` (gestor real) → **2** avisos (N
  gerentes/operadores). Matriz estado×superficie coherente (campanita + email + widget usan el
  mismo criterio). No retroactivo (trigger en INSERT; el aviso ya enviado a Yazji no se re-dispara).
- **Prevención:** un aviso y la superficie que "muestra lo que te vamos a avisar" deben usar el
  MISMO criterio de estado (§6-e). El productor (trigger) había quedado más laxo que el lector (widget).
- **Fecha / módulo:** 2026-12-10 · DGG-280 · `tracking_linea_on_insert` · mig 0782 · commit 55c84a2.

## E-GG-331 (2026-12-10) — DGG-280: baja del path huérfano `tramite_adjuntos`

- **Contexto:** al resolver #4/#5 se confirmó que la tabla `tramite_adjuntos` y su API
  (`getTramite`/`subirAdjunto`/`urlFirmadaAdjunto`/`eliminarAdjunto` en `tramites.ts`) eran un path
  muerto: el único writer era `WizardDdjjExterna` (ya re-cableado) y `getTramite` no tenía ningún
  caller. Las superficies del tracking leen `tracking_lineas`, no `tramite_adjuntos`.
- **Baja (383372f + mig 0780):** snapshot de las 3 filas (duplicadas, ver E-GG-329 #4/#5) →
  remoción del código muerto (tipos/interfaces/funciones) → `DROP TABLE tramite_adjuntos CASCADE`
  (sólo 3 policies RLS colgaban, caídas por CASCADE; 0 FKs entrantes, 0 funciones dependientes) →
  types regenerados (`tramite_adjuntos` → 0 refs) → `tsc` limpio. `getTramiteAdministracionId` es
  OTRA función (la usa ProcesadorFinal) y se conservó.
- **Storage (RESUELTO 2026-12-11, commit ea43522):** el bucket `tramite-adjuntos` + sus 3 objetos
  (no borrables por SQL por `storage.protect_delete()`) se eliminaron desde el dashboard de Supabase.
  Antes se verificó: 0 referencias vivas en código (sólo comentarios + 1 hint stale en
  `portal-hints.md`, corregido) y 0 en BD; eran copias muertas del circuito viejo — los docs reales
  del trámite viven en `gestor-uploads` (verificado post-baja: bucket=0, objetos=0, 3 docs reales de
  Yazji + su línea intactos). Lección: cuando una baja de tabla con bucket asociado se tope con
  `storage.protect_delete()`, el borrado del bucket va por dashboard, no por SQL.
- **Fecha / módulo:** 2026-12-10/11 · DGG-280 · `tramites.ts` · mig 0780 · commits 383372f + ea43522.

## E-GG-332 (2026-12-11) — DGG-280: premisa falsa "emisor = monotributo" + split-brain de la condición del emisor

- **Reportado por Pablo** revisando mi fix de obs JL #1: al "sacar las alícuotas y dejar sólo
  Monotributo sin IVA", horneé la premisa de que el emisor es monotributo para siempre. Es
  incorrecto: el emisor podría ser RI/SRL (emite A/B) o monotributo (emite C), y el receptor varía
  (consorcio exento, administrador RI o MT). Además existe el caso de hoy: **comprobante simple NO
  fiscal (tipo X)**, que no discrimina IVA por no ser fiscal — no por "monotributo".
- **Doble auditoría §6 (workflow 3 agentes + EJERCITAR BD).** Hallazgos:
  1. **La capacidad fiscal NO se perdió.** El form general `ComprobanteFormDrawer` conserva íntegro
     el selector de tipo A/B/C + alícuotas (21/10,5/27/0/exento/no_gravado), gateado por `arcaReady`.
     El motor contable (migs 0004/0498/0702), el PDF (`debeDiscriminarIva`: A/B + emisor RI → sí) y
     el edge de ARCA ya soportan RI + IVA discriminado. El receptor se modela y congela
     (`comprobantes.receptor_condicion_iva`). Nada de eso se tocó.
  2. **El error estuvo acotado al rotulado** del wizard de DDJJ (`WizardCierreDdjj`) y a comentarios
     del PDF + 3 modales de emisión rápida (`GenerarComprobanteTramiteModal`,
     `PanelComprobanteCobranza`, `ProcesadorFinal`): todos emiten **tipo X** (correcto mientras ARCA
     esté dormido) pero rotulaban/comentaban "emisor monotributo → exento". El motivo real es que
     **X es simple/no fiscal y por definición no discrimina IVA**, con independencia de la condición
     del emisor. Fix: label "Monotributo · sin IVA" → "Comprobante simple (tipo X) · no discrimina
     IVA"; banner y comentarios reescritos; `debeDiscriminarIva` ya era correcto (no se tocó la
     lógica).
  3. **Split-brain de datos (la inconsistencia que la pregunta de Pablo destapó):**
     `arca_emisores.condicion_iva='monotributo'` (fuente de verdad desde DGG-31/mig 0159, gobierna
     los 264 comprobantes y el PDF vía `emisor_id`) vs `config_global.condicion_iva=
     'responsable_inscripto'` (DEFAULT stale del schema, nunca sincronizado, `cuit` NULL). Hoy no
     cambia ningún número (todo tipo X, todos con `emisor_id`), pero `loadEmisor()` cae a
     config_global cuando un comprobante no tiene `emisor_id` → un A/B futuro sin emisor_id
     discriminaría IVA mal. **Pablo confirmó (2026-12-11): GG es monotributo (Factura C).** Fix:
     **mig 0783** sincroniza `config_global.condicion_iva → 'monotributo'` (match a la fuente de
     verdad), con guard inline que verifica no-drift. `cuit` NULL se deja (sync manual por diseño,
     mig 0159).
  4. **Gap colateral saldado:** `ConsorcioFormDrawer` sólo ofrecía CF/RI como condición IVA; un
     consorcio real suele ser **exento** (ejemplo de Pablo). Se agregaron Monotributo y Exento para
     alinear con `administraciones`.
- **Lo que queda explícitamente diferido (gateado por ARCA, no es deuda silenciosa):** reactivar la
  elección de tipo/alícuota A/B/C **dentro del wizard de DDJJ** (hoy la RPC `tramite_emitir_
  comprobantes_ddjj` fuerza tipo X y rechaza líneas fiscales — mig 0750 lo documenta como chunk
  aparte flaggeado). Con ARCA dormido, X es correcto e inevitable.
- **Fecha / módulo:** 2026-12-11 · DGG-280 · `WizardCierreDdjj.tsx` · `generateComprobantePdf.ts` ·
  `ConsorcioFormDrawer.tsx` · 3 modales de emisión · mig 0783.

## E-GG-333 (2026-12-11) — DGG-281: autofit de notas roto (break inalcanzable + `scrollHeight` excluye el margin del pie)

- **Detectado en QA visual pre-push** (prueba en vivo headless del renderer, premisa §5): el módulo
  nuevo de "Emisión de Notas" (`src/modules/notas/lib/notaRender.ts`) portó el autofit del generador
  puppeteer de constancias con **dos bugs encadenados**:
  1. **Break inalcanzable.** La condición de corte era `if (over <= -10) break` con
     `over = scrollHeight − clientHeight`, que en un flex column de alto fijo es **siempre ≥ 0** → el
     break nunca disparaba y el loop corría sus 40 iteraciones clampeando TODO al piso de compresión
     (bodyFs 12.2 / lh 1.48), sobre-comprimiendo hasta una nota de 2 párrafos. (La carta de becas se
     veía bien de pura casualidad por ser larga.)
  2. **`scrollHeight` excluye el margin-bottom del último hijo.** Al cambiar el umbral a `over <= 0`,
     las notas CORTAS ya salían aireadas, pero las LARGAS **pisaban el pie**: el bloque de firmas tiene
     `margin-bottom: firmasMb(58px)` como franja de aire sobre el footer, y `scrollHeight` NO cuenta
     ese margin → la medición daba por "entrada" una nota cuyas firmas se solapaban con el footer
     ("Documento emitido por… · GESTIÓN GLOBAL"). Visible sólo en la nota de 6 párrafos.
- **Causa raíz:** medir con `scrollHeight − clientHeight` es ciego al margin del último hijo y al
  layout real del flex (con el `#spacer` que empuja las firmas al fondo). El "margen de seguridad"
  `firmasMb` quedaba fuera de la cuenta.
- **Fix:** medición por **posición real**. Se le puso `id="nota-firmas"` al bloque de firmas y el loop
  calcula `firmasBottom = firmas.getBoundingClientRect().bottom − page.getBoundingClientRect().top`
  (y dentro del `#page`, con el layout de verdad, `#spacer` activo) y corta en
  `over = firmasBottom − (FOOTER_TOP − CLEARANCE) <= 0` (FOOTER_TOP = CONST_H−46, CLEARANCE 8px). Así
  las notas cortas cortan en la MENOR compresión (aireadas, bodyFs 14) y las largas comprimen sólo lo
  necesario para despejar el pie (validado headless: corta→bodyFs 14, larga 6 párrafos→bodyFs 13,
  ambas `over=−4`, 0 colisión).
- **Lección capitalizada:** cualquier autofit que mida contra `scrollHeight`/`clientHeight` debe
  verificarse con un caso CORTO **y** uno LARGO antes de cerrar; el margin del último hijo no entra en
  `scrollHeight`. La prueba en vivo (render real de ambos extremos) lo cazó donde el build limpio no.
- **Fecha / módulo:** 2026-12-11 · DGG-281 · `src/modules/notas/lib/notaRender.ts` (`fitNotaInto`,
  `buildNotaPageHtml`).

## E-GG-334 (2026-12-11) — DGG-281: el edge marcaba "enviado" con una RPC `is_staff` bajo service_role → 42501 silencioso

- **Detectado en doble auditoría §6** (agente B, confirmado e2e): el edge `nota-enviar-pdf` enviaba el
  mail OK pero marcaba la nota como enviada llamando `admin.rpc('nota_marcar_enviado', …)` con el
  cliente **service_role**. Esa RPC tenía el gate `private.is_staff()`; bajo service_role
  `auth.uid()` es NULL → `is_staff()` = false → la RPC lanza **42501**. El error no se chequeaba
  (se tragaba) → el mail salía pero `last_emailed_at`/`last_emailed_to` **nunca** se seteaban → la
  grilla mostraba "nunca enviado" para siempre.
- **Misma clase que E-GG-325** (assert/gate de tenancy o staff falla en contextos sin JWT de usuario:
  cron, trigger, service_role). La fuente de verdad del "enviado" quedaba muda.
- **Fix:** el edge marca con **UPDATE directo** `admin.from('notas').update({last_emailed_at,
  last_emailed_to}).eq('id', …)` — service_role bypassa RLS, igual que `cj-enviar-pdf` — con
  `console.error` si falla. La RPC `nota_marcar_enviado` quedó muerta: se **eliminó de la migración
  0784 y se dropeó de la BD** (quedan 9 RPCs del módulo), y se regeneraron los types. Smoke R16
  (overloads) = 0 filas.
- **Fecha / módulo:** 2026-12-11 · DGG-281 · `supabase/functions/nota-enviar-pdf/index.ts` ·
  mig 0784 (drop de la RPC muerta).

## E-GG-335 (2026-12-11) — DGG-281: menores de notas (fecha no pinneada + gate del edge asimétrico al de la RPC)

- **(a) Fecha no congelada.** `toRenderContent`/preview derivaban la fecha larga de "hoy" en vez de
  `created_at` → re-descargar una nota vieja le reimprimía la fecha actual (incoherencia con el PDF ya
  enviado). Fix: `fecha: new Date(n.created_at)` en `toRenderContent` y en el memo de preview.
- **(b) Gate del edge más estricto que la RPC.** El edge aceptaba sólo `role === 'gerente'`, pero las
  policies y RPCs del módulo usan `private.is_staff()` = `gerente|operador`. Un operador podía crear y
  ver notas pero no enviarlas por mail. Fix: el edge acepta `gerente|operador` (alineado a `is_staff`).
- **Origen:** doble auditoría §6 (agentes A/C). Ninguno rompía datos; se saldaron en el mismo chunk
  por la premisa "inmejorable / cero pendientes".
- **Fecha / módulo:** 2026-12-11 · DGG-281 · `src/modules/notas/pages/NotasPage.tsx` ·
  `supabase/functions/nota-enviar-pdf/index.ts`.

## E-GG-336 (2026-12-11) — DGG-282: hallazgos de auditoría §6 del wizard de presupuestos (todos fixeados en el chunk)

- **Origen:** doble auditoría §6 del chunk nuevo (3 agentes REVISAR — persistencia+UI / seguridad+
  naming+fan-out / render+email — **+ EJERCITAR e2e** `BEGIN; … ROLLBACK`). 0 críticos de seguridad;
  los hallazgos se saldaron todos en el mismo chunk por la premisa "inmejorable".
- **(a · consistencia contable) Descuento `%` sin tope → total NEGATIVO.** La rama `monto` clampeaba a
  `≤ subtotal` (front `Math.min`, server `LEAST`), pero la rama `porcentaje` NO. Un `descuento_valor`
  de 150 daba `total = subtotal − subtotal·1.5 < 0`, persistido e impreso como "-$…" en preview, PDF,
  grilla y total del wizard. **Fix (front + server, misma fórmula):** `%` clampeado a `[0,100]`
  (`LEAST(100, GREATEST(0, v))`) → el descuento nunca supera el subtotal; `max={100}` en el input.
  Verificado e2e: 150% → descuento = 100% del subtotal, total = $0 (no negativo). Caso idéntico al
  del pack destilado; lo hubiera dejado pasar un build limpio.
- **(b · coherencia estado↔envío, §6-e) Presupuesto "borrador" + "enviado" a la vez.** (1) Editar un
  `emitido` y tocar "Guardar" lo degradaba a `borrador` (los botones llamaban `persistir('borrador')`
  fijo) dejando `last_emailed_at` seteado. (2) "Enviar" desde la grilla mandaba el mail pero el edge
  sólo seteaba `last_emailed_*`, nunca `estado` → quedaba `borrador` con badge "enviado". **Fix:**
  "Guardar" **preserva** el estado (`emitido` no se degrada; label "Guardar cambios"); y el edge
  **promueve a `emitido`** al enviar (enviar al cliente ⟹ emitido), unificando wizard y grilla.
- **(c · robustez de render) Ficha/mensaje sin tope de alto → clip sobre el pie.** El empaque A4 nunca
  comprime una ficha individual; una ficha (resumen largo + bullets) o el mensaje de portada podían
  exceder el alto útil y recortarse contra el footer. **Fix:** `maxLength` en resumen (500) y mensaje
  (600) acota el alto muy por debajo del disponible; + margen de seguridad del empaque
  (`PACK_AVAIL = BODY_AVAIL − 16`) que absorbe el drift de métricas webfont↔sistema (medición con
  Archivo/Inter cargada vs raster con `skipFonts:true`).
- **(d · R11) FK sin índice.** `presupuestos.administracion_id` y `created_by` sin índice → seq-scan al
  borrar una administración/auth.user. **Fix:** índices parciales `WHERE … IS NOT NULL`.
- **(e · menores) Defensa en profundidad:** guarda `lineas.length>0` en descargar/emitir;
  `hayFiltros` de la grilla ahora considera `rango.hasta`; portada numerada "Página 1 de M";
  insert a `sent_emails` del edge con `console.error` si falla (antes fire-and-forget).
- **(f · pulido cazado en la prueba en vivo del PDF real)** el anexo de precio de la ficha mostraba
  "$ 25.000 × 1 trámites" para cantidad 1 (redundante con el subtotal y con plural incorrecto). Fix:
  el anexo `unitario × cantidad` se muestra **sólo cuando cantidad > 1**; para cantidad 1 queda sólo
  el subtotal (el kicker ya indica la unidad singularizada, "1 TRÁMITE"). Lo cazó mirar el PDF
  rasterizado real (no el preview), coherente con la premisa de prueba en vivo.
- **Sin fix (DUDA documentada):** display a pesos enteros (`fmtMoney` 0 decimales) vs stored `round2` —
  el catálogo GG es todo entero, no hay discrepancia en la práctica (D de consistencia contable);
  `verify_jwt=true` del edge confirmado en el deploy.
- **Fecha / módulo:** 2026-12-11 · DGG-282 · mig `0785` + `dgg282_presupuestos_fixes` ·
  `src/modules/presupuestos/**` · `src/services/api/presupuestos.ts` ·
  `supabase/functions/presupuesto-enviar-pdf/index.ts`.

## E-GG-337 (2026-12-14) — DGG-282 side-fix: `tabulador_precios` base desalineado de `precio_publico` (prefill de facturación stale)

- **Origen:** detalle lateral flaggeado al cierre de DGG-282 (el wizard de presupuestos usa
  `servicios.precio_publico`, NO el tabulador, justamente porque el seed del tabulador estaba viejo).
  Pablo pidió saldarlo ("dejá todo inmejorable… hacé todo lo que tengas que hacer" → "dale a todo").
  Auditado con queries reales + EJERCITAR la RPC + prueba en vivo del formulario de comprobante.
- **Causa raíz.** La fila **base** de `public.tabulador_precios` (admin/consorcio/convenio todos NULL,
  `origen='base'`) se siembra **una sola vez** en el alta del servicio (`crearServicio → precio_inicial`,
  seed genesis 2026-05-20) y **nunca** vuelve a seguir las ediciones posteriores de `precio_publico`
  (que sí tienen trigger que sincroniza `precio_base = COALESCE(precio_publico, precio_cliente)`).
  `resolver_precio_servicio()` **prefiere** esa fila base por sobre el fallback `servicios.precio_base`,
  de modo que el **prefill de facturación** (`ComprobanteFormDrawer`) y el **cierre de DDJJ**
  (`WizardCierreDdjj`) sugerían precios de mayo para **7 servicios activos**:
  Certificado 25k→35k · Consulta jurídica 45k→25k · Curso RPAC PBA 120k→80k · Curso Inicial PBA
  220k→410k · Inscripción RPAC 150k→175k · Plataforma 650→12.000 · Renovación 90k→175k.
- **Impacto medido = bug LATENTE, sin mischarges confirmados.** Lo único facturado por
  `items_comprobantes` es "Declaraciones juradas anuales", que **no tiene fila base** (cae bien a
  `precio_base`=20.000). El comprobante 00001-00000268 ya estaba a $175.000 (JL pisó el prefill viejo a
  mano) → confirma que JL conocía el precio real. El riesgo era a futuro: aceptar el sugerido sin mirar.
- **Fan-out (§6-a) verificado.** Lectores de la fila base: `resolver_precio_servicio` (comprobante +
  DDJJ), `listServicios.precio_vigente`, `getServicio` (detalle), export de reportes. Todos leen la
  MISMA fila → al corregirla, todos muestran el número correcto. Hoy **no existe ningún override**
  por administración/consorcio/convenio (0 filas) → la reconciliación cubrió el 100% de los precios.
- **Fix (mig `0786`, aditivo/correctivo).** `UPDATE` set-based de las 7 filas base **abiertas**
  (`vigente_hasta IS NULL`) a `servicios.precio_base`, con breadcrumb en `precio_anterior` + `motivo`.
  No toca overrides; no cierra ni crea filas (el valor base siempre debió ser el de la ficha, no es un
  cambio histórico de precio real); idempotente (`precio IS DISTINCT FROM`). Decisión de Pablo:
  `precio_publico` manda para los 7, incluidos los 2 donde el tabulador estaba más alto.
- **Verificación.** EJERCITAR e2e: `resolver_precio_servicio(id)` por los 10 activos → todos = ficha
  ("OK"). Prueba en vivo (prod, gerente): el prefill del comprobante da **$175.000** para Renovación
  (antes 90.000) y **$25.000** para Consulta jurídica (antes 45.000); sin emitir. 7 filas corregidas,
  0 overrides tocados.
- **Recurrencia (decisión de producto, documentada).** Editar `precio_publico` en /servicios **no**
  actualiza la fila base del tabulador (tablas separadas; la fila base la ajusta el gerente desde la
  ficha del servicio → sección de reglas de precio). Pablo optó por **no** agregar un trigger de
  auto-sync (evita clobbear reglas base intencionales que la UI permite crear). Si un precio vuelve a
  driftear, se reconcilia a mano desde Servicios. Flaggeado aquí para que quede escrito, no en el aire.
- **Fecha / módulo:** 2026-12-14 · DGG-282 (side-fix) · mig
  `0786_dgg282_reconciliar_tabulador_base_precio_publico.sql` (sólo dato, sin código nuevo).

## E-GG-338 · La descripción de la obligación no se transcribe COMPLETA al movimiento de caja al pagar
- **Síntoma:** JL (reporte DGG-280, pág. 5/6 del doc de observaciones): *"Las Descripciones de
  las Obligaciones a Pagar cuando se imputan a la Caja No se transcribe Completa en los
  Movimientos de esa Caja"*; aclaración suya: *"Si lo completás en la Edición de la Descripción
  antes de presionar PAGAR, luego Sí aparece completo en los Movimientos"*. Caso: pago de la
  obligación de Supabase (concepto largo) → el movimiento de caja mostraba la descripción cortada.
- **Causa raíz:** truncado a 80 caracteres en **DOS** lugares que debían coincidir (R14):
  (1) el prefill del campo "Descripción" del modal de pago (`ObligacionesPage` ·
  `concepto.slice(0, 80)`), y (2) el default server-side de la RPC `registrar_pago_egreso`
  (`'Pago · ' || proveedor || ' · ' || left(v_eg.concepto, 80)`). Los conceptos de las
  obligaciones de infraestructura ("la base de datos, el login de usuarios, los archivos y las
  funciones · USD 66 · TC …") superan 80 chars → la descripción quedaba cortada salvo que el
  usuario la completara a mano. Incoherencia extra: la MISMA obligación mostraba el concepto
  **completo** en la sábana del partner (`proveedor || ' · ' || concepto`, sin cap) → aviso↔display
  inconsistente (§6-e).
- **Fix (mig `0787`, aditivo + backfill):** la RPC y el prefill ahora usan el concepto **completo**
  (`movimientos.descripcion` es `text`, sin límite). Backfill acotado y seguro: sólo movimientos
  `origen='pago_egreso'` cuya descripción sea un **prefijo case-insensitive** del auto-default,
  más corta que él, y que ya incluya el prefijo `"Pago · <proveedor> · "` entero (⇒ lo recortado
  fue el concepto, no un texto a mano). Cubre el drift de capitalización (`"La Base"` vs `"la base"`
  por edición posterior del concepto). Dejó completas la de Supabase ($85.800) y las casillas de
  Google; una casilla con doble-espacio quedó intacta (ya estaba completa, no truncada). Front:
  el campo pasó de `<Input>` a `<Textarea rows={2}>` para ver de un vistazo la descripción larga.
- **Prevención:** paridad prefill-front ↔ default-RPC ↔ descripción-en-sábana (los tres arman
  `Pago · proveedor · concepto` completo). Cualquier `slice(0, N)`/`left(col, N)` sobre texto que
  el usuario espera completo es sospechoso (cf. R20 para storage keys; acá es display).
- **Verificación:** doble auditoría §6 (3 agentes: migración/backfill · contabilidad partner ·
  frontend) → todo OK. EJERCITAR e2e R18: `emitir_egreso(concepto>80) + registrar_pago_egreso(NULL)`
  → movimiento con descripción completa (182 chars, `ok=true`), BEGIN/ROLLBACK. R16: 0 overloads.
- **Fecha / módulo:** 2026-12-14 · DGG-280 (Finanzas / Obligaciones) · mig
  `0787_dgg280_fix_descripcion_pago_egreso_completa.sql` + `ObligacionesPage.tsx`.

## E-GG-339 · "Ambos gastos no impactaron en el PARTNER" — NO era bug: es devengado + hueco de visibilidad
- **Síntoma:** JL (reporte DGG-280, pág. 5) atribuyó dos obligaciones de egreso (Supabase, Vercel)
  al partner FundPlata (convenio 50/50) y reportó: *"Ambos Gastos No Impactaron en el PARTNER"*.
- **Causa raíz (NO es bug de datos/cálculo):** el costo impacta al partner por criterio
  **DEVENGADO** — entra en su rentabilidad **apenas se carga la obligación**, no al pagarla.
  Pagar la obligación sólo cambia el chip Impago→Pagado; volver a sumarla sería doble conteo.
  El impacto estaba y es correcto: verificado e2e en prod — las 4 obligaciones (Supabase/Vercel,
  oct+nov) aparecen en `partner_sabana` de FundPlata al 50% (participación 42.900 / 44.825 /
  24.960 / 26.080), con el pago `origen='pago_egreso'` **excluido** del leg cash (`NOT EXISTS
  egreso_pagos`) para contar el costo UNA sola vez. La confusión de JL: miró una superficie de
  **rendición** (tabs *Rendiciones*/*Atribuciones*, badge 0 porque FundPlata no tiene rendiciones
  creadas) o esperaba el impacto recién al pagar, en vez de la pestaña **"Resumen de cuenta"**
  (sábana live, donde SÍ figuran). Nota metodológica (R15): la versión viva de `partner_sabana`
  es la **mig 0706** (DGG-260), no la 0686; el CTE `egresos_oblig` sobrevive intacto.
- **Fix (aditivo, visibilidad — NO se tocó la contabilidad):** aviso en el modal de pago de
  obligación: cuando la obligación está atribuida a un partner, aclara que *"el costo ya impacta
  su rentabilidad (devengado) desde que se cargó la obligación — pagarlo sólo cambia el estado a
  Pagado, no lo vuelve a contar"* y dónde verlo (Partners › <partner> › Resumen de cuenta).
- **Prevención:** antes de "arreglar" un reporte de contabilidad, EJERCITAR e2e para distinguir
  bug real de criterio mal entendido (consistencia contable: no parchear lo que ya es correcto).
  El devengado es decisión de producto explícita (mig 0686); un fix contable acá habría ROTO la
  invariante de no-doble-conteo.
- **Fecha / módulo:** 2026-12-14 · DGG-280 (Partners / Finanzas) · `ObligacionesPage.tsx`
  (sólo aviso UI; backend intacto).

---

## E-GG-340 · Wizard de Presupuestos: doble scroll + caminos de overflow del render (hardening de auditoría §6)

- **Síntoma:** al retocar el Wizard de Presupuestos (DGG-282, 8 pedidos de Pablo), la doble
  auditoría §6 (3 agentes REVISAR) destapó, sin críticos, varios huecos menores que —de no
  cerrarse— se verían mal en producción: (a) **doble scroll** — el contenedor de alto fijo del
  wizard usaba `h-[calc(100dvh-8rem)]` y restaba sólo topbar + `py-8` de `<main>`, ignorando el
  `<footer>` institucional (~2.5rem), el `<HealthFlowsBanner>` condicional y la safe-area iOS del
  `GerenciaLayout` → la columna `min-h-screen` superaba 100vh y aparecía un scroll externo de
  ~2.5rem conviviendo con el interno, con el footer Atrás/Siguiente no del todo a ras; (b) **notas
  / forma_pago sin `maxLength`** → único bloque sin cota que alimenta el "Resumen de la propuesta"
  del PDF; combinado con el packer greedy (que coloca un bloque aunque supere `PACK_AVAIL` si la
  página está vacía) podía **derramar** el bloque de totales sobre el pie; (c) sección de
  presentación con **ojito activo pero texto vacío**: el render la excluye (`texto.trim()`) pero
  el tooltip decía "se incluye en el PDF" (incoherencia aviso↔display, §6-e); (d) **switch de
  destinatario**: al pasar a "nuevo" quedaba el state `vinculada` colgado, y en "existente" sin
  vincular se podía avanzar con un `destNombre` previo **oculto**; (e) **mensaje de portada** largo
  (hasta 600 chars) podía colisionar con las tarjetas de metadatos ancladas abajo.
- **Causa raíz:** el alto fijo se calculó contra constantes del layout (8rem) sin contemplar todo
  el "cromo" variable de `GerenciaLayout` (footer + banner + safe-area). Los campos de condiciones
  se agregaron sin `maxLength` cuando TODO el resto del wizard sí los tiene (mensaje 600, resumen
  500, bullets 140, titulo 60, texto 1600). El filtro de secciones (`visible && texto.trim()`) es
  correcto pero no se reflejaba en el aviso del editor.
- **Fix (todo frontend, in-chunk):** (a) alto **medido en runtime** — ref + `useLayoutEffect` que
  toma `getBoundingClientRect().top` (captura topbar+banner+safe-area, todo lo de ARRIBA) y reserva
  el footer institucional abajo → `height = innerHeight − top − 56`, recalculado en `resize`; body
  `min-h-0 overflow-y-auto`, footer `flex-none` a ras, sin doble scroll; (b) `maxLength` 800 a
  `notas` y 120 a `forma_pago`; (c) aviso ámbar en el editor cuando `visible && !texto.trim()`;
  (d) `cambiarModo` limpia `vinculada` al ir a "nuevo" y limpia nombre/cuit/email/bloque al ir a
  "existente" (fuerza buscar la administración, sin nombre oculto que deje avanzar); (e)
  `-webkit-line-clamp:6` en el mensaje de portada (no colisiona con las tarjetas).
- **Prevención:** (1) todo alto "fijo a viewport" dentro de `GerenciaLayout` debe medirse en
  runtime o restar TODO el cromo (topbar+banner+main-py+footer+safe-area), nunca sólo una parte;
  (2) todo campo de texto libre que alimente el PDF necesita `maxLength` (invariante: ningún bloque
  del render supera `PACK_AVAIL`); (3) coherencia aviso↔display (§6-e): si una condición excluye un
  elemento del render, el control que lo activa debe avisarlo.
- **(f · hallazgo de la prueba en vivo) Singular mal del rótulo de unidad en la ficha:**
  `cantidadLabel` singularizaba con `unidad_label.replace(/s$/,'')` → el rótulo de DOS palabras
  "unidades funcionales" quedaba "1 unidades funcionale" en el kicker de la ficha (bug PRE-EXISTENTE
  del build original de DGG-282, visible en el PDF del cliente para `por_unidad_funcional` con
  cantidad 1; "consorcios"→"consorcio" y "trámites"→"trámite" sí salían bien por ser una palabra).
  **Fix:** mapa `UNIDAD_SINGULAR` de los 3 rótulos app-controlados (`consorcios`→`consorcio`,
  `unidades funcionales`→`unidad funcional`, `trámites`→`trámite`) con el strip ingenuo como fallback
  para rótulos futuros. (Singularización algorítmica del español es ambigua — "trámites"→"trámite"
  pero "unidades"→"unidad", ambos terminan en "es" — por eso un mapa, no una regex.)
- **Verificación:** build limpio (tsc+vite); EJERCITAR e2e en BD (`presupuesto_recalc_snapshot` +
  `presupuesto_crear` con rollback) confirmó que `secciones` + `incluye` editado persisten vía el
  merge `||` del server y los totales dan bien; prueba en vivo en Vercel (gerente): los 8 retoques
  OK e2e, borrador P-0007 guardado+verificado en BD (secciones+incluye editado persisten por el path
  real front→RPC) y luego borrado + secuencia restaurada (0 filas, sin rastro). Mobile 360px: no se
  pudo render real (Chrome de Pablo clavado a 1440 full-screen + in-app browser sin auth) → verificado
  por clases responsive (todo 2-col stackea con `sm:`/`lg:`).
- **Fecha / módulo:** 2026-12-14 · DGG-282 (Presupuestos) · `PresupuestoWizardPage.tsx`,
  `presupuestoRender.ts`, `servicioIconos.ts`, `narrativas.ts` (nuevos), `api/presupuestos.ts`.

## E-GG-340g · Wizard de Presupuestos — ronda 2 (8 retoques de Pablo) + auditoría §6

- **Contexto:** segunda pasada de Pablo sobre el Wizard tras la ronda 1. 8 pedidos, todos
  frontend + assets (sin migración): (1) **logo apilado grande** centrado en la portada
  (isologo arriba + "GESTIÓN GLOBAL" abajo, `logo-white.png` 150px) en un hero centrado que
  llena la mitad navy — se eliminó la "media carátula vacía"; (2) **íconos lucide en el PDF**:
  el motor rasteriza HTML (no monta React), así que el ícono por servicio ahora va como **SVG
  inline** (`servicioIconosSvg.ts`, path-data textual de lucide v1.47, verificado byte-a-byte)
  en un chip de marca dentro de cada ficha — antes sólo salía en el wizard; (3) **banners de
  sección** (Quiénes somos / Beneficios) con **imagen predeterminada precargada** (de la landing,
  optimizadas a `public/presupuestos/*.jpg`) + scrim navy + título blanco, **reemplazable** o
  quitable (upload → data URL inline en el snapshot, inmutable); (4) **ojito por campo de
  condiciones** (mensaje/validez/forma_pago/notas): se pueden ocultar aunque tengan valor; el
  render se reacomoda solo (persistido en `snapshot.vis`); (5) todos los campos aclaran "si no se
  completa, no aparece en el PDF"; (6) **Sección Libre** (título + imagen + texto propios); (7)
  **formato rich-text mínimo** en los editores de sección (TipTap: negrita, itálica, subrayado,
  viñetas y 3 colores institucionales) — el render convierte el HTML a markup raster-safe
  (viñetas con `<span>` diamante, no pseudo-elemento); (8) **nuevo paso "Secciones"** antes de
  Revisión (stepper de 5): Condiciones queda acotado a lo comercial.
- **Síntoma / hallazgos:** la doble auditoría §6 (3 agentes REVISAR en paralelo — motor de render /
  cableado del wizard / saneo+fan-out — + EJERCITAR e2e en BD + prueba en vivo) **no encontró
  ningún BUG duro**. Hallazgos GAP/DUDA, todos inalcanzables hoy (**0 presupuestos en prod**) y
  estructuralmente (el editor TipTap SIEMPRE emite HTML; no hay vía de ingesta de texto plano):
  - **(g · FIXED) Heurística "ya es HTML" de `plainToSectionHtml` con falso positivo.** La regex
    `/<(p|ul|ol|li|strong|em|u|span|br|b|i)\b/i` matcheaba un `<letra` suelto en texto plano
    (ej. "a<b"): el fragmento volvía crudo y DOMPurify lo mutilaba al tratarlo como tag
    (distorsión de contenido, **no XSS** — el render ya sanea). **Fix:** anclar al inicio
    `/^\s*<(p|ul|ol|h[1-6]|div|blockquote|figure|pre)[\s/>]/i` (el editor y los defaults siempre
    arrancan con un tag de bloque; un texto plano nunca empieza con `<p>`). Happy-path intacto →
    sin cambio observable; cierra el borde para cualquier futura ingesta de texto plano.
  - **(documentados — intencionales/inalcanzables, NO se tocó código):** (i) *packer sin guarda
    para un bloque > `PACK_AVAIL`* (945px): preexiste de ronda 1 (fichas); una sección ≤1600 chars
    + banner 120px da ~650px < 945 → inalcanzable con datos reales; (ii) *`<ol>` renderizado como
    `<ul>`* y *listas anidadas*: inalcanzables — el editor tiene `orderedList:false` y la toolbar
    no anida; (iii) *backfill-on-edit* de secciones default al re-guardar un presupuesto viejo sin
    `secciones`: 0 filas en prod + el gerente revisa antes de guardar (`vis` default = todo visible
    = comportamiento viejo, inocuo); (iv) *peso de data URLs* en el snapshot al reemplazar banners:
    acotado (los defaults son paths livianos), no es correctness; (v) *`SeccionRichEditor` sin
    `useEffect` de sync `value`→editor*: **decisión deliberada** — el componente **re-monta por
    paso** (`{step===3 && …}`), re-sembrando desde el estado, y `texto` nunca se muta out-of-band
    mientras está montado; agregar el sync arriesgaba caret-jump en el editor ya verificado en vivo,
    a cambio de robustez sólo para un refactor inexistente. Ambos auditores lo confirmaron seguro de
    omitir. Si algún día se agrega "restaurar texto por defecto" o un set programático de `texto`,
    recién ahí hace falta el effect guardado.
- **EJERCITAR e2e (BD):** `private.presupuesto_recalc_snapshot(snap, 'none', 0)` con un snapshot
  que incluye `vis` (mensaje=T/validez=F/forma_pago=T/notas=F) + `secciones` con `libre` e
  `imagen` (path y data URL) → el merge `||` del server **preserva** `vis`, `libre`, ambas
  imágenes y recalcula el total bien. Como `presupuesto_crear`/`_actualizar` insertan ese output
  verbatim, la persistencia de las claves nuevas queda probada (sin consumir la secuencia — recalc
  es IMMUTABLE). (`vis` era clave jsonb NUEVA; era el hallazgo de mayor riesgo del fan-out.)
- **Prueba en vivo (Vercel, gerente, Chrome de Pablo):** wizard e2e, los 8 retoques verificados en
  el preview WYSIWYG (= `composePages` del PDF): portada con logo apilado centrado + hero lleno;
  chips de ícono lucide en ambas fichas (scale en Consulta jurídica, etc.); banners con imagen
  default (Quiénes somos = equipo, Beneficios = plataforma); ojito de validez OFF → **sin** tarjeta
  de validez en portada **ni** línea en totales, con reflow; Sección Libre con "**Bonificación**"
  en **negrita + cian** renderizando en el PDF; stepper de 5. **0 errores de consola.** Sin
  consumir secuencia (sólo preview, no se guardó).
- **Mobile 360px:** NO se pudo capturar render real — el Chrome de Pablo está clavado a 1440px
  (`innerWidth==outerWidth==1440`, DPR 2; `resize_window` reporta OK pero no achica; in-app browser
  sin auth). Compensado por auditoría de estructura responsive: `lg:grid-cols-2` (stackea <1024),
  7 contenedores `flex-wrap`, **0 elementos `nowrap` > 360px** (sin overflow horizontal), y reuso
  de los patrones responsive ya verificados en mobile en ronda 1.
- **Verificación:** build limpio (tsc+vite) en ambos commits; auditoría §6 OK (sin críticos);
  e2e BD OK; prueba en vivo OK. Commits `06b01ec` (8 retoques) + `746eaeb` (fix g).
- **Fecha / módulo:** 2026-12-15 · DGG-282 (Presupuestos) · `PresupuestoWizardPage.tsx`,
  `presupuestoRender.ts`, `narrativas.ts`, `api/presupuestos.ts`, `index.css` (editados) ·
  `servicioIconosSvg.ts`, `sanitizeRich.ts`, `SeccionRichEditor.tsx`, `public/presupuestos/*.jpg`
  (nuevos) · dep nueva `@tiptap/extension-underline`.

## E-GG-341 · Pop de LexPH: logo deformado por `align-items:stretch` del flex-col

- **Síntoma:** Pablo, al ver el nuevo pop de LexPH en la landing (mientras lo
  verificaba en vivo): "el logo de LexPH está deforme! estiralo!". El logo
  `lexph-logo-white.png` (nativo 900×304, ratio 2.961) se renderizaba a **320×36**
  (ratio 8.889) → estirado a lo ancho, aplastado en alto.
- **Causa raíz:** el `<img>` del logo vivía en el panel de mensaje, un contenedor
  `flex flex-col`. En flex-**column** el **eje transversal es el ANCHO**, y
  `align-items:stretch` (default de flexbox) estira a los hijos cuyo tamaño
  transversal es `auto` hasta el ancho del contenedor. La clase era `h-9 w-auto`:
  al ser `w-auto`, el navegador estiró el ancho del `<img>` a los 320px del panel
  manteniendo la altura fija en 36px → deformación. (El MISMO logo NO se deforma
  en la sección LexPH de la landing ni en el masthead porque usan **ancho
  explícito** `w-[200px]`, o viven en un flex-**row** donde el eje transversal es
  la altura —fija— y el stretch no toca el ancho.)
- **Fix:** `className="h-auto w-[150px] max-w-[62%] self-start"` — ancho EXPLÍCITO
  (el tamaño transversal deja de ser `auto` → `stretch` no aplica) + `self-start`
  (`align-self:flex-start`, redundante pero a prueba de herencia) + `max-w-[62%]`
  como tope en paneles angostos. Verificado en vivo (dev y prod): render **150×51,
  ratio 2.961 = nativo**.
- **Prevención:** un `<img>` con `w-auto` dentro de un `flex flex-col` se estira al
  ancho del contenedor por `align-items:stretch`. Para logos/imágenes en columnas
  flex: dar **ancho explícito** o `self-start`/`self-center`; nunca confiar en
  `w-auto` solo. Olfato: si una imagen "se ve estirada" y está en un `flex-col`,
  es esto. (El build limpio NO lo caza — es ratio en runtime; lo cazó Pablo mirando
  el render, de ahí el valor de la prueba en vivo.)
- **Fecha / módulo:** 2026-12-15 · DGG-244 (LexPH · landing) · `PromoLexphPopup.tsx`.

## E-GG-342 · Preventa: `fecha_habilitacion = NULL` ABRE el examen de inmediato (supuesto invertido)

- **Síntoma (caza en planificación/§6, antes de shipear):** el pedido era "la fecha
  de habilitación del examen aún no será asignada, pero NO estará disponible". El
  supuesto natural ("dejar `fecha_habilitacion` sin asignar = examen cerrado") es
  EXACTAMENTE lo contrario de lo que hace el sistema.
- **Causa raíz:** el gate de disponibilidad (`ExamenRunner` + trigger
  `curso_examenes_ventana_check`) trata `fecha_habilitacion IS NULL` como "sin ventana
  de apertura = disponible YA". Un clon que copiara el examen y lo dejara en NULL habría
  abierto el examen apenas el curso se publicara.
- **Fix:** `curso_duplicar_preventa` setea `fecha_habilitacion` a una fecha FUTURA
  "candado" (Pablo eligió 01/12/2027) + `fecha_cierre = NULL`. Mig 0789 agrega guard:
  `p_fecha_examen` no puede ser NULL ni anterior al inicio.
- **Prevención:** una fecha "sin asignar" que signifique "disponible" es un default
  peligroso; al clonar, testear explícito el estado que nace en terminal. Verificado
  e2e: hab=2027-12-01 ⇒ publicar el curso el 20/03 NO abre el examen.
- **Fecha / módulo:** 2026-12-15 · DGG-283 · `0788/0789` · `curso_duplicar_preventa`.

## E-GG-343 · Preventa: mail de bienvenida "ya tenés acceso" engañoso → trigger bifurcador por estado

- **Síntoma (caza §6):** el trigger `curso_matricula_bienvenida` dispara en TODA alta de
  matrícula y mandaba "Ya tenés acceso al campus · entrá cuando quieras". En un curso de
  preventa (no_visible) el alumno NO puede entrar todavía → mensaje mentiroso.
- **Causa raíz:** el trigger no miraba el estado de publicación del curso; asumía siempre
  "curso abierto".
- **Fix:** el trigger calcula `private.curso_estado_publicacion(...)` y bifurca:
  `no_visible` → plantilla nueva `curso-preventa-confirmada` ("reservamos tu lugar, te
  avisamos cuando abra"); publicado/finalizado → `curso-inscripcion-confirmada` de siempre
  (cursos normales sin cambios). El aviso de apertura real lo manda el cron
  `gg_cursos_publicados_notificar`, ahora CON la Guía del Alumno.
- **Prevención:** coherencia aviso↔estado (barrido §6 2-bis e): si un mail afirma algo,
  verificar que sea cierto en TODOS los estados del dato. Matriz estado×superficie
  verificada e2e (no_visible/publicado/finalizado × matrícula/acceso/mail/card).
- **Fecha / módulo:** 2026-12-15 · DGG-283 · `0788` · `curso_matricula_bienvenida`.

## E-GG-344 · Hardening §6 del wizard de preventa (fechas NULL + RPC muerta con doble-mail latente)

- **Hallazgos (doble auditoría §6, 3 agentes + e2e):** (a) `curso_duplicar_preventa`
  validaba sólo el título: un caller directo con `publicar_at`/`fecha_examen`/
  `despublicar_at` NULL dejaba el curso sin auto-publicar (promesa "te avisamos" que nunca
  llega) o el examen abierto. (b) `curso_matricular` (RPC @deprecated, 0 callers, 0 deps)
  encolaba `curso-inscripcion-confirmada` directo → sobre un curso de preventa habría
  disparado DOS mails contradictorios junto al trigger bifurcador. (c) el trigger-fn
  conservaba el grant `EXECUTE` a anon/authenticated heredado de 0739 (R6).
- **Fix (mig 0789, aditivo):** guards de fechas NULL + `fin>inicio` + `examen>=inicio` en
  la RPC; el slug también quita un año previo del base (evita `…-2026-2027`); `DROP
  FUNCTION curso_matricular` + se elimina el wrapper muerto `matricularUsuario`; `REVOKE`
  del grant del trigger-fn. Front: el wizard valida `examen>=inicio` y avisa con
  `toast.warning` si falla la subida opcional de programa/banner (ya no en silencio).
- **Prevención:** una RPC pública valida sus entradas aunque el front ya valide (defensa
  en profundidad); el código muerto con side-effects (mail directo) es un landmine cuando
  cambia la lógica vecina. Smoke R18 + R16 (0 overloads) verificados tras aplicar.
- **Fecha / módulo:** 2026-12-15 · DGG-283 · `0789` · `curso_duplicar_preventa` /
  `curso_matricular` / `curso_matricula_bienvenida`.

## E-GG-345 · Preventa: la duplicación dejaba las asignaturas VISIBLES (contra el goteo esperado)

- **Síntoma:** Pablo nota que el curso de preventa 2027 recién creado muestra sus 19
  módulos como "PUBLICADO" (visibles). El cursado espera que las asignaturas se carguen
  completas pero el gerente las vaya habilitando **una a una** a medida que avanza.
- **Causa raíz:** `curso_duplicar` copia `curso_modulos.publicado` tal cual del curso base
  (todos `true`), y `curso_duplicar_preventa` no lo tocaba → la preventa nacía con todo
  visible. El wizard decía "no visible" refiriéndose al CURSO (`activo=false` → matriculable
  sin acceso), NO a las asignaturas.
- **Fix (mig 0790, aditivo):** `curso_duplicar_preventa` deja los módulos clonados en
  `publicado=false`; backfill del curso 2027 ya creado (19 módulos → `BORRADOR`). El gerente
  los publica uno a uno desde el editor (ContenidoTab · "Visible para los alumnos", control
  pre-existente → R14). Las clases no se tocan: un módulo oculto arrastra sus clases; al
  publicar el módulo, cada clase muestra según su propio `publicado`.
- **Prevención:** al "duplicar X para un nuevo arranque", revisar qué flags de visibilidad
  hereda el clon — "no visible" a nivel curso ≠ a nivel asignatura. Smoke R18 (e2e real
  BEGIN/ROLLBACK: 19 módulos → 19 no visibles) + R16 (0 overloads). Fan-out: RLS
  `curso_modulos_select` = `is_staff() OR curso_contenido_accesible` → el gerente ve todo
  (edita), el alumno filtra por `esVisibleAlumno` (publicado=false ⇒ oculto).
- **Fecha / módulo:** 2026-12-15 · DGG-283 (B2) · `0790` · `curso_duplicar_preventa` /
  `curso_modulos`.

## E-GG-346 · "Modo próximamente" (DGG-284 A1): hallazgos de la doble auditoría §6 — fan-out + email + gating

- **Síntoma:** ninguno en prod (feature nueva). Son hallazgos de la auditoría §6 (3 agentes
  REVISAR + e2e EJERCITAR) destapados ANTES del merge y saldados en el mismo chunk (premisa
  "inmejorable"). Se documentan por causa raíz porque varios son trampas reutilizables.
- **Causa raíz + fix (por hallazgo):**
  1. **(C#1, BUG real) `body_text` heredado mentía.** La plantilla `formulario-interes-confirmado`
     tomaba `body_text` de la plantilla base `curso-inscripcion-confirmada`
     (`"Inscripción al curso {{nombre_curso}} confirmada."`). El dispatcher SÍ manda la parte
     text/plain; la RPC nunca pasa `{{nombre_curso}}` → el prospecto habría recibido en texto plano
     *"Inscripción al curso  confirmada."* (dice que ya está inscripto, contradice el HTML).
     **Fix:** override explícito de `body_text` con copy propio usando `{{curso}}`. Lección: al
     clonar una plantilla con `SELECT ... FROM otra`, **auditar TODAS las columnas heredadas**
     (no sólo las que overrideás), sobre todo las que el dispatcher renderiza aparte.
  2. **(C#2, BUG latente) `body_text` faltaba en el `ON CONFLICT DO UPDATE`.** Como la fila ya
     existía de un apply previo, el override del #1 no habría tomado en un re-run. **Fix:** agregar
     `body_text = EXCLUDED.body_text` al DO UPDATE. Lección: en un upsert de plantilla idempotente,
     toda columna que cambiás va en el DO UPDATE o el re-run deja el valor viejo.
  3. **(A#9/C#3, copy) "Hola Hola".** `{{nombre}}` caía a `'Hola'` por COALESCE → con nombre vacío
     (la mayoría) el saludo quedaba *"¡Gracias por tu interés, Hola!"* / *"Hola Hola, …"*. **Fix:**
     la plantilla NO usa `{{nombre}}` (saludo genérico "¡Hola!"); la RPC pasa sólo `{{curso}}` y el
     `to_nombre` cae al local-part del email si no hay nombre (nunca al literal "Hola").
  4. **(B#1/B#2, fan-out GAP) `/eventos` ignoraba el modo.** `WebinarInscripcionPublicaPage`
     renderiza `FormularioRunner` de un form-evento sin mirar `modo_proximamente`; y
     `FormularioPublicoPage` redirige `categoria==='evento'` a `/eventos` ANTES del branch nuevo.
     Un form-evento pausado habría mostrado el form entero y 410 recién al enviar (UX rota).
     **Fix:** guard en `WebinarInscripcionPublicaPage` (si `form.modo_proximamente` → aviso en línea,
     no runner). Eventos tiene su propia espera (`WebinarTextoEspera`); se deja así A PROPÓSITO.
  5. **(B#3, fan-out GAP) el motor de ofrecimientos ofrecía formularios pausados.**
     `gg_ofrecimientos_diario` (mig 0592, cron `gg-ofrecimientos-real` **ACTIVO** — la memoria lo
     daba por dormido; se verificó en BD) recorría `categoria='evento' AND activo AND publico AND
     publicado_notificado_at IS NULL` sin excluir `modo_proximamente`. Un evento pausado se habría
     ofrecido y QUEMADO el aviso one-shot (al reabrir ya no dispara). **Fix (mig 0792):**
     `AND f.modo_proximamente = false` en el WHERE del loop, insertado vía
     `pg_get_functiondef`+`regexp_replace` para no retipear 140 líneas. Lección §6(a): un DATO/ESTADO
     nuevo obliga a enumerar TODOS los lectores pre-existentes; el bug vive en el que lo filtra en
     silencio.
  6. **(A#4/A#5/B#4, gating) tres criterios desalineados.** La pantalla pública exige `activo=true`
     (`getFormularioPorSlug` + RLS anon); la RPC exigía sólo `publico + modo`; el modal permitía
     prender el modo con `activo=false` → el público veía "Formulario no encontrado" (justo lo que
     la feature quería evitar). **Fix:** (a) `setModoProximamente` fuerza `activo=true` al pausar;
     (b) la RPC agrega `activo=true` a su WHERE. Invariante: pausado ⇒ activo.
  7. **(B#6, concurrencia) doble mail por carrera.** `v_nuevo` se calculaba con un SELECT previo
     separado del upsert → dos submits concurrentes del mismo email veían ambos "no existe" y
     encolaban dos confirmaciones. **Fix:** `INSERT … ON CONFLICT … RETURNING id, (xmax = 0)
     INTO v_id, v_nuevo` (atómico: sólo el que insertó marca alta nueva).
  8. **(B#5, R6) faltaba REVOKE anon explícito.** La tabla sólo hacía `GRANT … TO authenticated`;
     los DEFAULT PRIVILEGES de Supabase sobre-otorgan a anon. Hoy la RLS staff-only bloquea, pero es
     frágil. **Fix:** `REVOKE ALL ON public.formulario_interesados FROM anon, PUBLIC` (verificado:
     0 grants de anon).
  9. **(A#2/A#3/A#6/A#7, menores front)** email normaliza whitespace en la RPC (`btrim` tab/nl/cr);
     la pantalla pública ante rechazo muestra aviso + "Actualizar la página" (cubre la carrera de
     reapertura) en vez de un toast seco; `if (enviando) return` anti doble-submit; `break-words`
     en el email de la tarjeta de éxito (360px).
  - **Defensa en profundidad previa (ya estaba):** el edge `submit-formulario` rechaza con 410 un
    POST a un form en modo próximamente (stale-tab / POST armado), ya que mantenemos `activo=true`.
- **Prevención:** la doble auditoría §6 (REVISAR estático + EJERCITAR e2e BEGIN/ROLLBACK) encontró
  #1/#2/#4/#5 que la lectura feliz no veía. El barrido de fan-out (§6-bis a) fue clave: el productor
  (la RPC que captura) estaba bien; los bugs vivían en los LECTORES pre-existentes (plantilla base,
  motor, página /eventos).
- **Fecha / módulo:** 2026-12-16 · DGG-284 (A1) · `0791`+`0792` · `formulario_interes_registrar` /
  `gg_ofrecimientos_diario` / `FormularioProximamente` / `WebinarInscripcionPublicaPage`.

## E-GG-347 · Aviso de reapertura (DGG-284 A2): hallazgos de la doble auditoría §6 — recurrencia + stranding

- **Síntoma:** ninguno en prod (feature nueva; 0 interesados reales al activar). Hallazgos de la
  auditoría §6 (3 agentes REVISAR + e2e EJERCITAR BEGIN/ROLLBACK) saldados en el mismo chunk.
- **Causa raíz + fix (por hallazgo):**
  1. **(A#3, GAP media — el caso MOTIVADOR) interesado recurrente nunca re-avisado.** Los cursos de
     actualización (RPAC/RPA) se pausan cada fin de año. Un interesado avisado en la edición N
     conserva `avisado_at`. Al re-pausar la edición N+1 y re-anotarse (misma fila por `UNIQUE
     (formulario_id, lower(email))`), el `ON CONFLICT DO UPDATE` de `formulario_interes_registrar`
     sólo pisaba nombre/telefono → el trigger lo filtraba (`avisado_at IS NOT NULL`) y **nunca** le
     avisaba la nueva apertura, pese a haberse re-anotado. **Fix (mig 0793 A-bis):** el `ON CONFLICT`
     ahora resetea `avisado_at = NULL`. Seguro: re-anotarse exige `modo_proximamente=true`, así que
     no re-notifica dentro del mismo ciclo; re-arma para la próxima reapertura. (No re-manda
     confirmación: `v_nuevo=(xmax=0)` sigue false en conflicto.)
  2. **(A#4/C#1, GAP media) reapertura con form inactivo/privado dejaba interesados varados.** El
     trigger original disparaba sólo en la transición `modo true→false` con guard `activo AND
     publico`. Camino alcanzable: pausar → *Desactivar* (botón aparte) → apagar modo con
     `activo=false` → no envía nada, y como `modo` ya es false, reactivar después **no** re-disparaba
     (`OLD.modo=true` ya no se cumple) → varados sin aviso jamás. **Fix (mig 0793):** el trigger
     ahora dispara en la TRANSICIÓN HACIA "abierto+alcanzable" — `WHEN (NEW.modo=false AND NEW.activo
     AND NEW.publico AND (OLD.modo=true OR OLD.activo=false OR OLD.publico=false))` — así el aviso
     sale en cuanto el form vuelve a activo+público, venga de donde venga. Además `setModoProximamente`
     fuerza `activo=true` también al REABRIR (simétrico al pausar), para que el reabrir inmediato
     dispare. Verificado e2e (stranding: antes[mail=0] → reactivar → despues[mail=1]).
  3. **(A#5/C#1, GAP menor) el toast prometía un aviso que podía no salir.** "Se avisará por email a
     quienes se anotaron" se mostraba siempre al reabrir. **Fix:** el toast cuenta los pendientes
     reales (lista cargada) y sólo promete si `formulario.publico && pendientes>0`
     (`"Avisamos por email a N personas anotadas"`); si no, `"El formulario público vuelve a aceptar
     inscripciones"`. Coherencia aviso↔display (§6-bis e).
  4. **(A#10/C#4, DUDA menor → consumida) `pendientes` de la RPC era dato muerto.**
     `formulario_interesados_conteos()` calcula `total` + `pendientes` pero la UI sólo usaba `total`.
     **Fix:** el tooltip del chip "N anotados" ahora distingue (`todos avisados` / `pendientes del
     aviso` / `M sin avisar aún`). El modal ya distinguía con badges Avisado/Pendiente por fila.
  5. **(B#7/C#6, DUDA → DECISIÓN de producto) el aviso NO respeta la baja GLOBAL de marketing.**
     El aviso y la confirmación se encolan en banda transaccional (prio 5); el gate
     `email_esta_suprimido` (opt-out marketing) sólo corre para `related_table ∈ {prospectos,
     administraciones+ofrecimiento/engagement}`, no para `formulario_interesados`. **Decisión:** es
     INTENCIONAL — el interesado pidió explícitamente "avisame cuando abra" (opt-in solicitado =
     transaccional), no marketing en frío. Sí lo corta el hard-block `email_bloqueado_total` (rebote
     real). Documentado en DECISIONES (DGG-284 A2). No es bug.
  6. **(B#8, nota) `avisado_at` se sella al ENCOLAR, no al entregar.** Si el dispatcher luego cancela
     por casilla muerta (`email_bloqueado_total`), queda "avisado" sin recibir — aceptable (un buzón
     muerto no puede recibir) y no reintenta. Sesga levemente el conteo `pendientes`. Nota, no bug.
- **Verificado OK (no re-auditar):** idempotencia por savepoint (marcado+encolado atómicos), sin
  doble-envío dentro/entre ciclos, R16 (0 overloads), R17 (trigger SECDEF — `encolar_email` tiene
  EXECUTE revocado de authenticated por E-GG-150, corre como owner; e2e probó que encola), R19
  (conteos sobre universo), tipos regenerados, gate `is_staff` fail-closed en la RPC, fan-out chico
  (únicos lectores: trigger + RPC conteos + `listarInteresados`), `origen='proximamente'` aislado.
- **Prevención:** el barrido §6-bis (b) matriz estado×superficie + (c) bordes temporales/recurrencia
  destapó #1 (el caso MOTIVADOR, que la lectura feliz del mecanismo no veía) y #2. La lección: testear
  el dato que nace en estado terminal (ya-avisado) y el ciclo COMPLETO N→N+1, no sólo la primera vuelta.
- **Fecha / módulo:** 2026-12-16 · DGG-284 (A2) · `0793` · `formulario_reapertura_avisar` (trigger) /
  `formulario_interes_registrar` (re-arm) / `formulario_interesados_conteos` / `ModoProximamenteModal`
  / `FormulariosAdminListPage`.

## E-GG-348 · Reclasificar un trámite por metadata NO cambia el servicio → "en un lugar cambió y en otro no" (hueco R14)
- **Síntoma:** (reporte Pablo, 2026-12-17) El cliente Davila Yaina completó el formulario de
  **consultoría jurídica** cuando debía ser el **curso de actualización RPAC**. JL (adm.saveriano)
  lo admitió igual y reclasificó el trámite `TRM-2026-00340` por el drawer "Editar metadata":
  cambió el **título** → "Curso de Actualización RPAC (Pcia. de Bs. As.) · Davila Yaina" y la
  **categoría** → `curso`. La **grilla** quedó bien ("Curso" + título nuevo), pero el **detalle
  seguía mostrando "Consulta jurídica"** como encabezado. "En un lugar cambió y en otro no."
- **Causa raíz (hueco de Regla 14 — paridad columna-grilla ↔ control de edición):** el drawer
  `TrackingMetadataDrawer` editaba `titulo`, `categoria`, prioridad, admin, consorcio y solicitante,
  **pero NO `servicio_id`** (sólo se seteaba al activar la solicitud, en `solicitud_activar`, y
  quedaba congelado). Y las superficies leen campos distintos:
  - **Grilla / kanban / portal cliente** → `categoria` + `titulo` (editables) → reflejaron el cambio.
  - **Detalle (H1 `data.servicio?.nombre ?? data.titulo`), ficha "Servicio", PDF, cola de
    moderación, notifs a gerentes, y el aviso de "nuevo avance" al cliente (email/push/campanita,
    `COALESCE(servicio.nombre, titulo)`)** → resuelven el servicio **en vivo** por `servicio_id`,
    que quedó en "Consulta jurídica". Quedaban stale, y el `titulo` editado ni se mostraba en el
    detalle (sólo cae a `titulo` si `servicio_id` es NULL). Además, incoherencia **aviso↔display
    (R19/§6-e):** el cliente recibiría "Nuevo avance: «Consulta jurídica»" pero en el portal ve el
    título/categoría nuevos.
  - El servicio no es sólo un cartel: maneja **vigencia** (consulta 4m vs curso 12m), el **flujo de
    cierre** (un curso emite certificado), detección de duplicados y el prefill del comprobante.
- **Fix:**
  1. **Estructural (R14):** `servicio_id` ahora es editable en el drawer. `UpdateTramitePatch` suma
     `servicio_id: string | null` (`services/api/tramites.ts`); el drawer suma el `<Select>`
     "Servicio" (catálogo `listServiciosActivos`, activos ordenados por `orden`), precarga el actual
     y conserva el servicio inactivo en las opciones para no blanquearlo. Sin RPC ni migración:
     `updateTramite` ya hace `.update(patch)` genérico; RLS staff lo permite; los triggers de efecto
     lateral son `UPDATE OF estado`, así que un patch de sólo `servicio_id` no los dispara (auditoría
     §6 confirmó 0 invariantes que asuman `servicio_id` inmutable; sin caché denormalizada → todos
     los lectores se auto-corrigen al repuntar). `categoria` se deja independiente (no hay mapeo
     servicio→categoría en TS; el único mapeo es por `slug` en SQL; el gerente ya edita ambos en el
     mismo drawer).
  2. **Reparación de datos:** se repuntó `TRM-2026-00340.servicio_id` → "Curso de Actualización RPAC
     (Pcia. de Bs. As.)" (`3d5f7563…`, vigencia 12m). `categoria` ya era `curso` → coherente. Esto
     auto-corrige detalle/ficha/PDF/moderación/notifs y el aviso al cliente. (Barrido transversal:
     era el ÚNICO trámite con mismatch categoría↔servicio; no hubo backfill masivo.)
- **Prevención:** R14 al pie de la letra — toda columna persistida visible en una grilla/detalle de
  gerencia necesita su control de edición alcanzable. La doble auditoría §6 (fan-out de lectores de
  `servicio_id` + seguridad del UPDATE + forma del selector) mapeó las ~26 superficies y confirmó
  que repuntar el servicio es seguro y suficiente.
- **Fecha / módulo:** 2026-12-17 · DGG-285 · `TrackingMetadataDrawer` / `services/api/tramites.ts`
  (`UpdateTramitePatch`) · reparación de datos de `TRM-2026-00340`.

## E-GG-349 · El ingesto del padrón RPAC suscribía a LexPH sólo a los legajos NUEVOS → reconcile incompleto
- **Síntoma:** (consulta Pablo, 2026-12-21) "cada dato que se integra desde el Google Sheet del
  padrón RPAC, ¿queda automáticamente como suscriptor de LexPH?". Investigando: de los 2.967
  prospectos `origen='padron_pba'`, 218 NO estaban en `lexph_suscriptores`; de esos, **27 tenían
  email real, no suprimido, no baja** — genuinamente deberían estar suscriptos y no lo estaban.
- **Causa raíz:** `prospectos_reimport_aplicar(p_rows jsonb)` (el RPC que alimenta la edge
  `prospectos-reimport-padron`) SÍ suscribía a LexPH, pero el `insert into lexph_suscriptores`
  corría **DESPUÉS** del `delete from _stage ... where exists (prospecto_padron)` que deduplica por
  legajo. Es decir: sólo suscribía a los legajos **nuevos** de cada corrida. Todo legajo ya visto
  en una corrida previa (la enorme mayoría del padrón, estable corrida a corrida) nunca se
  re-evaluaba para LexPH. El 92,7% de cobertura observado era incidental (2.686 habían entrado por
  el backfill one-off `origen='captacion'` del 2026-11-07, no por el ingesto). Hueco estructural
  sólo cerrable con backfill + reordenar el subscribe.
- **Fix (mig 0794 + 0795, DGG-286):**
  1. Mover el CTE `nl` (insert a `lexph_suscriptores`, `origen='padron_pba'`) a **ANTES** del dedup
     `prospecto_padron` → cada corrida reconcilia TODO el stage contra LexPH, no sólo lo nuevo
     (idempotente: `on conflict (email_norm) do nothing` + `not exists` contra lexph y
     `email_suppression`). Smoke R18 (BEGIN/ROLLBACK): `existing_reconciled=1` (un legajo ya en
     padrón ahora sí se suscribe), opt-out respetado (`supp_sub=0`).
  2. **Backfill one-off** de los 27: `INSERT ... SELECT` de prospectos padron_pba con email real,
     no `@padron.invalid`, no suprimido, no baja, no ya en lexph. Post-apply: `gap_real=0`,
     lexph `origen='padron_pba'` 39→66.
  3. **Defensa-en-profundidad (0795):** el CTE `nl` ahora además excluye explícitamente emails cuyo
     prospecto esté en baja (`estado_captacion='baja' or baja_at`), en paridad con el backfill — no
     depender sólo del invariante "baja ⇒ fila en `email_suppression`" (que E-GG-350 probó frágil).
  4. **Silenciar el aviso a staff:** `lexph_suscriptor_confirmado_trg()` sumó `'padron_pba'` a la
     exclusión (`not in ('cliente','captacion','padron_pba')`) — el padrón es captación masiva en
     frío, no un alta orgánica; pingaba la campanita de gerencia por cada confirmado. Smoke: insert
     padron_pba ⇒ 0 `notificaciones_internas`; control web_lexph ⇒ 2 (staff). No borra avisos ya
     emitidos; corta ruido futuro.
- **Prevención:** R19 / §6-a (fan-out de productor↔lector): que el productor cree el dato no alcanza;
  el subscribe tiene que correr sobre el **universo completo** del stage, no sobre el delta. Un
  mecanismo de reconcile que sólo mira "lo nuevo" deja huecos que sólo un backfill cierra.
- **Fecha / módulo:** 2026-12-21 · DGG-286 · `prospectos_reimport_aplicar` /
  `lexph_suscriptor_confirmado_trg` · migs 0794 + 0795.

## E-GG-350 · Bounces/quejas de SES guardados con el `From` crudo (`Nombre <addr>`) → supresión bypasseada + hard-bounces activos en LexPH
- **Síntoma:** (destapado por la auditoría §6 de DGG-286, 2026-12-21, confirmado independientemente)
  66 filas en `email_suppression` con el **header From completo** en vez del email bare:
  `constanza tettamanti <constanza@adctettamanti.com.ar>`,
  `=?utf-8?q?administraci=c3=b3n_alcaraz?= <alcaraz.adm@gmail.com>`, etc. Los gates de supresión
  (`email_esta_suprimido` / `email_bloqueado_total`) matchean por email bare → esas 66 **no
  frenaban nada**. Peor: de los 63 hard-bounce así guardados, el UPDATE a lexph/prospectos del
  propio ingestor usaba el email malformado → **nunca los ponía en baja** → seguían ACTIVOS como
  suscriptores de LexPH. Impacto real medido: **57 de esas casillas recibieron la Edición N°5 del
  newsletter el mismo 21/12** (41 delivered + 16 opened) antes del fix — exactamente el daño que
  causaba el bypass (mailear a gente que rebotó/se quejó = riesgo de reputación del carril SES).
- **Causa raíz:** `ses_feedback_ingest(...)` normalizaba el remitente con sólo
  `v_norm := lower(btrim(coalesce(v_email, '')))` — nunca extraía el `<addr>` del header From que
  SNS/SES entrega como `Nombre <addr>` o MIME-encoded. El mismo crudo iba al `email` del log de
  eventos y al loop de supresión.
- **Fix (mig 0796, DGG-287, 100% DB-side — R7-safe, sin redeploy de edge):**
  1. **Endurecer** `ses_feedback_ingest`: `v_norm := lower(btrim(coalesce(substring(v_email from
     '<([^>]+)>'), v_email, '')))` (y lo mismo para el `email` del insert a `ses_feedback_events`).
     `substring(... from '<([^>]+)>')` devuelve NULL si no hay brackets → coalesce cae al valor
     original → preserva el comportamiento para remitentes ya bare.
  2. **Backfill** de las 66: (a) crear/mergear la fila bare (preservando `motivo` hard y `queja` vía
     el mismo `motivo_es_hard`), (b) `UPDATE lexph_suscriptores estado='baja'` para las 63 activas,
     (c) `UPDATE prospectos estado_captacion='baja'` espejo, (d) `DELETE` de las filas malformadas
     sólo cuando ya existe su equivalente bare.
  - Smoke e2e (BEGIN/ROLLBACK contra datos reales): 66 afectadas → 0 malformadas restantes, 66 bare
    presentes, 0 lexph afectados aún activos; función sintética con `Nombre <addr>` ⇒ suprime el
    bare (no el crudo) y pone lexph en baja. Post-apply: `malformadas_restantes=0`,
    `ses_feedback_ingest_firmas=1` (R16), 0 overloads ambiguos global.
- **Prevención:** §6-a/§6-e — un ingestor de feedback de proveedor debe **normalizar al email
  canónico** (bare, lower, sin display name) ANTES de escribir supresión Y de propagar la baja, o
  el dato queda invisible para los lectores que matchean por bare. Smell check: cualquier
  `email_suppression.email` que contenga `<`, `>` o espacio es un bug de ingesta.
- **Fecha / módulo:** 2026-12-21 · DGG-287 · `ses_feedback_ingest` · mig 0796.

## E-GG-351 · "Edito el precio del servicio y no se guarda" → NO era persistencia: dos fuentes de verdad desincronizadas (y 2 bugs propios cazados en la §6)
- **Síntoma (reporte de JL, 2026-12-21):** edita los valores de un servicio en `/servicios`
  (botón EDITAR) y "al modificarlo no lo guarda". Caso real: `curso_formacion_rpac` ("Curso de
  Capacitación Inicial o Formación, Pcia. Bs. As.").
- **Causa raíz — NO hay bug de persistencia.** El `audit_log` prueba que JL guardó bien
  `precio_publico/precio_cliente` 410000→510000. El problema es el **split de dos fuentes de
  verdad** (el mismo de E-GG-337): (1) `servicios.precio_publico/precio_cliente` (ficha, landing,
  presupuestos) vs (2) la **regla base de `tabulador_precios`**, que es lo que PREFIERE
  `resolver_precio_servicio` y usan **facturación (prefill) y cierre DDJJ**. "Editar" tocaba (1)
  pero NO (2), y no había auto-sync (decisión E-GG-337 "reconciliar a mano"). JL cambiaba el número
  y *el número que él miraba* (el de facturación, 410k) no se movía → percibía "no se guarda".
  Impacto contable real: `curso_formacion_rpac` facturaba 410k con precio público 510k =
  **subfacturación silenciosa** (único servicio activo driftado, verificado).
- **Decisión (Pablo, 2026-12-21): REVERTIR E-GG-337 → auto-sincronizar** ("un solo número manda en
  todas las superficies", alinea con consistencia contable). Ver DGG-288.
- **Fix — mig 0797 + 2 hotfixes de la doble auditoría §6:**
  1. **0797:** trigger `AFTER UPDATE ON servicios` → `_servicios_sync_tabulador_base()` (SECDEF,
     R17) que alinea la regla base ABIERTA del tabulador al `precio_base` del catálogo cuando cambia;
     + extiende el CHECK de `precio_audit.accion` con `'auto_sync'`; + reconcile one-time del drift
     (410k→510k). Smoke R18 OK.
  2. **0798 (hotfix tz) — hallazgo §6 "verificar el caso reportado en su propia silla":** la 0797
     usó `CURRENT_DATE` (fecha UTC del servidor) para cerrar/abrir reglas, pero `resolver_precio_servicio`
     tiene `p_fecha DEFAULT hoy_ar()` (fecha Argentina) y los 3 llamadores del front NO pasan fecha.
     En el borde horario (`CURRENT_DATE=2026-12-22` vs `hoy_ar()=2026-12-21`) la regla nueva quedaba
     `vigente_desde=22/12` y el resolver (21/12) **seguía devolviendo 410k por un día** → el síntoma
     persistía. Mi smoke inicial lo enmascaró porque medí con `CURRENT_DATE` en vez de `hoy_ar()`.
     Fix: función y reconcile usan `hoy_ar()`; reparadas las 2 fechas ya escritas. Lección:
     **medir con la MISMA fecha que usa el consumidor real** (`hoy_ar()`), no `CURRENT_DATE`.
  3. **0799 (hotfix crítico B2) — hallazgo §6 "bordes temporales":** si existe una regla base
     abierta de fecha **FUTURA** (la crea `ajuste_masivo_precios` con `vigente_desde=CURRENT_DATE+1`,
     o `crearPrecio` futuro) y se edita el precio el mismo día, la rama ELSE la cerraba en
     `hoy_ar()-1` → intervalo invertido (`desde futuro > hasta ayer`) → viola `chk_tabulador_fechas`
     → **aborta el UPDATE de servicios = "no se guarda" de verdad** (el síntoma reintroducido en un
     borde). Fix: regla abierta con `vigente_desde >= hoy_ar()` (hoy o futura) se corrige EN EL
     LUGAR (sin cerrar/crear); cerrar-ayer/abrir-hoy sólo para reglas PASADAS. Smoke e2e del
     escenario (ajuste futuro + editar mismo día) → 0 crash, 0 intervalos invertidos.
  4. **Fan-out (mío):** al agregar `accion='auto_sync'` al CHECK, el Historial del detalle
     (`ServicioDetailPage`) lo rotulaba "Baja" (rama `else`) → mostraba *"Baja · $410.000 →
     $510.000"*. Agregada la rama `'auto_sync' → 'Auto-sync de precio'`.
  5. **UI:** hint en `ServicioFormDrawer` ("al guardar, este precio pasa a ser el precio vigente de
     facturación — la regla base del tabulador se actualiza sola").
- **Verificación §6:** triple auditoría (3 agentes) + e2e en BD + prueba en vivo. resolver real
  (`hoy_ar()`) = 510000; 0 drift activo; R16 0 overloads; R17 SECDEF OK; sin recursión; preferenciales
  admin/consorcio/convenio intactos; bordes temporales (backdate devuelve histórico correcto).
- **GAPs flaggeados a Pablo (decisiones de producto / otro subsistema — NO resueltos en el chunk):**
  (i) **Drift INVERSO:** `ajuste_masivo_precios` y "Nuevo precio"/`crearPrecio` cambian la regla base
  del tabulador pero NO actualizan `servicios.precio_publico` → el sync es unidireccional. Fixearlo
  limpio requiere decidir la semántica "efecto mañana" de ajuste_masivo (+ `ajuste_masivo` usa
  `CURRENT_DATE`, no `hoy_ar()`). (ii) Despublicar (precio_publico=NULL con precio_cliente ≠) ahora
  mueve el precio facturado al precio_cliente en silencio. (iii) `cursos.precio_lista` (campus) es
  fuente independiente sin FK a `servicios` → editar el precio del servicio NO cambia el precio de
  inscripción del campus. Todos escritos en `PROJECT_STATUS.md` para la decisión de Pablo.
- **Fecha / módulo:** 2026-12-22 · DGG-288 · `_servicios_sync_tabulador_base` / `tabulador_precios` ·
  migs 0797 + 0798 + 0799.

## E-GG-352 · "La documentación se adjuntó pero NO se muestra en el Portal del Cliente" (DDJJ externa) → fan-out de lectores: la línea de docs nacía invisible

- **Síntoma (OBS JL, 21/12/2026):** en una presentación de DDJJ externa (TRM-2026-00343, cliente
  MIRIAM E. ALONSO), gerencia adjuntó los documentos (REMITO DD.JJ. 2025 + acuse RPAC) y los veía en
  la pestaña DOCUMENTACIÓN del trámite, pero el cliente NO los veía en su Portal.
- **Causa raíz (§6-a, fan-out de lectores):** el wizard "Presentación de DDJJ externa"
  (`WizardDdjjExterna.tsx`) registraba los adjuntos en una línea `tracking_lineas` con
  `categoria='documentacion_recibida'` y **`visible_cliente=false`** (hardcodeado). Pero el portal
  lista con `cliente_tracking_lineas` (`WHERE visible_cliente=true`, mig 0107) y la policy de storage
  `gestor_up_cliente_select` → `private.cliente_puede_ver_adjunto_gestor` también exige
  `visible_cliente=true`. Un **único flag** gobierna AMBAS superficies (portal + descarga de
  `gestor-uploads`): con visible=false el cliente no veía la línea NI podía descargar. Gerencia sí la
  veía porque su lectura (`trackings.ts` `select('*')`) no filtra el flag. Mismo patrón ya resuelto en
  el flujo "gestor_avance", pero el wizard autónomo DDJJ nació marcando los docs internos.
- **Fix de fondo (mig 0800):** RPC nueva `tramite_ddjj_externa_adjuntar_doc(p_tramite_id,p_descripcion,
  p_archivos_urls,p_visible_cliente default true)` SECDEF staff-only: inserta la línea `visible=false`
  (el trigger AFTER INSERT `tracking_linea_on_insert` hace early-return → silencioso) y luego
  `UPDATE visible_cliente=true` (NO hay trigger de UPDATE → silencioso). Los docs quedan visibles SIN
  disparar el aviso genérico `tracking-avance-cliente`: el canal de notificación sigue siendo el botón
  premium "Comunicar al cliente" (F5), sin doble mail. El wizard la llama (api `adjuntarDocDdjjExterna`)
  con un checkbox "el cliente lo ve" (default ON). + **Backfill** scopeado (`descripcion LIKE
  'Documentación adjuntada al crear la presentación%'` + trámite dj/rpac_ddjj) → reconecta
  TRM-2026-00343 sin tocar los `documentacion_recibida` de cursos.
- **GAP §6 propio cazado por la doble auditoría (agente B) y corregido en el chunk (mig 0801):** el
  guard `IF NOT (v_cat='dj' OR v_serv='rpac_ddjj')` usaba lógica trivaluada: con `v_serv` NULL (trámite
  sin servicio) daba `(false OR NULL)=NULL` → `NOT NULL=NULL` → el IF no se tomaba y adjuntaba igual.
  No alcanzable por el wizard (siempre crea 'dj') ni por el cliente (staff-only), pero la validación
  defensiva fallaba su propósito. Fix: `COALESCE(v_serv,'')='rpac_ddjj'`, replicado en la RPC hermana
  `tramite_ddjj_comunicar_presentacion` (0755), que compartía el patrón. Smoke e2e: caso curso+servicio
  NULL → ahora RAISED 22023. Lección R-aplicada: **guards de categoría/servicio con OR siempre
  `COALESCE` el lado nullable** (lógica trivaluada hace que `NOT (… OR NULL)` no rechace).
- **Verificación §6:** triple auditoría (3 agentes REVISAR: fan-out/matriz · seguridad/RPC ·
  coherencia aviso↔display) + e2e en BD (smoke silencioso = 0 mails genéricos; backfill = 1 fila
  correcta; R16 0 overloads; guard NULL-safe) + **e2e en la silla real del cliente** (JWT de Miriam →
  `cliente_tracking_lineas` devuelve la línea + 2 archivos; `cliente_puede_ver_adjunto_gestor`=true×2)
  + **prueba en vivo** (role-swap a la admin de Miriam, sin tipear clave: portal renderiza la línea +
  2 botones de descarga, firma storage 200, consola sin errores; perfil restaurado exacto + 0 rastro
  en audit_log). Build limpio + types regenerados sin drift.
- **DUDAS cosméticas/producto flaggeadas a Pablo (net-positivas vs. estado previo — NO defectos):**
  (i) si gerencia no aprieta "Comunicar", los docs quedan visibles pero el cliente no recibe ningún
  aviso; (ii) el mail F5 no menciona el acuse/REMITO ni linkea al trámite (va a `/portal` home);
  (iii) el botón "Reenviar al cliente" se enciende en la línea DDJJ y manda el mail genérico en vez
  del premium; (iv) el label "Documentación recibida" visto por el cliente. Escritas en
  `PROJECT_STATUS.md` para la decisión de Pablo.
- **Fecha / módulo:** 2026-12-22 · DGG-289 · `tramite_ddjj_externa_adjuntar_doc` /
  `WizardDdjjExterna.tsx` · migs 0800 + 0801.

## E-GG-353 · DDJJ "insuperable": paridad de herramientas + señales premium al cliente + guías anti-error para JL — y 2 incoherencias críticas aviso↔display cazadas por la §6

- **Contexto / pedido:** cerradas las 4 DUDAS de E-GG-352, Pablo pidió dejar el trámite DDJJ
  "inmejorable/insuperable": (a) **paridad de herramientas** con los demás tipos de trámite
  (adaptadas y premium), (b) **todas las señales premium** para el cliente, (c) **minimizar a la
  mínima expresión las confusiones de JL** con tooltips + ventanas de advertencia + guías.
- **Lo construido (DGG-290, aditivo):**
  - **Paridad gerencia:** badge Visible/Interno por línea (`LineaTrackingCard` + `LineasTimeline`),
    TRAMIX/Mesa de Entradas PBA habilitado también para DDJJ, botón "Facturar presentación"
    (relabel del genérico), botón "Comunicar al cliente" con estados (pendiente/reenviar), badge
    Visible/Interno en la pestaña Documentación, **stepper-guía DDJJ** (acuse→facturar→comunicar
    con "próximo paso"), helper RPC `tramite_ddjj_estado` (migs 0802-0804).
  - **Señales premium al cliente:** mail con **deep-link** al trámite, **campanita + push** (un solo
    push, sin doble), **banner "Presentada"** en portal + badge de acuse premium "Descargar acuse
    de presentación" (E-GG-352 ya dejó los docs visibles).
  - **Anti-error JL:** 3 tooltips sobre los botones de acción, hint "Cómo sigue" en el wizard,
    footer del stepper, **botón Comunicar deshabilitado + tooltip guía cuando falta el acuse**.
- **HALLAZGO CRÍTICO A2 (regresión que el chunk mismo introducía — tooltips mudos + consola sucia):**
  los 3 tooltips nuevos de `TrackingDetailPage` envolvían `<Button>` **directo**. `Tooltip`
  (`components/common/Tooltip.tsx`) hace `cloneElement(child, {ref})`; `Button` es un componente
  función **sin forwardRef** → el ref nunca llega: el tooltip **no se muestra** + warning de consola
  "Function components cannot be given refs" (viola el gate "consola sin errores"). Los tooltips de
  `LineaTrackingCard` SÍ funcionaban porque envuelven `<span>`/`<button>` nativos. **Fix:** envolver
  cada `<Button>` en `<span className="inline-flex">` dentro del `<Tooltip>` (patrón ya probado en
  `PresupuestoWizardPage.tsx:482`). Lección: **`Tooltip` sólo acepta hijos que forwardean ref
  (elemento nativo o forwardRef); `Button` NO → envolver siempre en `<span inline-flex>`.**
- **HALLAZGO CRÍTICO C-F2 (incoherencia aviso↔display, §6-e):** `tramite_ddjj_comunicar_presentacion`
  enviaba el aviso "tu DDJJ fue presentada, el acuse está en tu portal" aunque el trámite **no
  tuviera un acuse VISIBLE** para el cliente (caso real TRM-2026-00332: comprobantes=1, comunicado,
  `docs_visibles=0`) → el cliente recibía un mail que prometía un acuse inexistente. **Fix (mig
  0805):** guard que exige ≥1 línea de acuse visible (`categoria IN ('ddjj_presentacion',
  'documentacion_recibida')`, `visible_cliente=true`, con archivos) **antes** de comunicar, simétrico
  al guard `v_cantidad=0`. **Invariante nuevo: COMUNICADO ⟹ ACUSE DESCARGABLE.** Reforzado en el
  front: botón "Comunicar" deshabilitado + tooltip cuando `docs_visibles===0` (guía a JL a adjuntar
  primero, evitando el error del backend). Smoke e2e: con acuse → `enviado=true`; sin acuse → RAISED
  22023 con mensaje guía.
- **HALLAZGO CRÍTICO C-F1 (incoherencia aviso↔display, §6-a/e):** el portal marcaba "presentada" por
  **cierre** del trámite, no por verdad de servidor. Un trámite comunicado pero aún **ABIERTO** (caso
  real TRM-2026-00343, MIRIAM ALONSO) mostraba "Estamos gestionando tu DDJJ" **contradiciendo** el
  mail "ya la presentamos", y **no** mostraba el banner "Presentada". **Fix (mig 0805):** RPC cliente
  `cliente_ddjj_presentada()` (SECDEF, deriva tenant de `private.current_administracion_id()` como
  `cliente_tramites_listar`, sin param) que detecta la presentación por **acuse visible** (lo que el
  cliente realmente puede ver). Front (`PortalDdjjPage`): el estado "presentada" y el banner se
  gatean por esa RPC; el trámite ya-presentado se **excluye** del "en curso" para no decir
  "gestionando". Smoke e2e: Miriam (acuse visible, abierto) → `presentada=true` apuntando a
  TRM-00343; usuario de TRM-00332 (sin acuse visible) → `presentada=false` (sin banner falso).
- **HALLAZGO MENOR A4 (stepper no-monótono):** TRM-00332 (comunicado pero `docs_visibles=0`) mostraba
  "Próximo paso: adjuntá el acuse" en una DDJJ ya comunicada. **Fix:** footer propio para el caso
  comunicado-sin-acuse ("ya fue comunicada pero NO tiene un acuse visible — adjuntalo").
- **Verificación §6 (ineludible):** doble auditoría (3 agentes REVISAR: persistencia+UI gerencia ·
  naming+fan-out+seguridad · portal cliente+canales) → fan-out de `ddjj_presentacion` cubierto, R16
  0 overloads, R12 is_staff en las 3 SECDEF, backfill scopeado. EJERCITAR e2e en BD (guard con/sin
  acuse; RPC cliente ambos casos reales; sin doble-push; campanita creada vía RESET ROLE). Build
  limpio + types regenerados.
- **DUDAS/menores documentadas (no son regresiones de DGG-290; decisión de producto):** B12
  (anon/PUBLIC tiene EXECUTE por default de Postgres, mitigado por is_staff — no es regresión),
  B16/F3 (badge "X nuevos" excluye trámites terminales — transversal pre-existente), A6
  (no hay quick-edit post-alta para flipear interno→visible; R14 se satisface por el control de alta),
  F5 (sin campanita retroactiva para lo comunicado antes de 0802 — mitigado por el banner F1).
- **Fecha / módulo:** 2026-12-22 · DGG-290 · `TrackingDetailPage.tsx` · `PortalDdjjPage.tsx` ·
  `tramite_ddjj_comunicar_presentacion` / `cliente_ddjj_presentada` · migs 0802-0805.

---

## DGG-291 — DDJJ "insuperable": lengüetas 2022-25 / 2026 + 8 hallazgos del repaso (2026-12-22)

Chunk integrado: **Capa 2** (perfeccionar el procedimiento existente: los 8 hallazgos del repaso
profundo) + **Capa 1** (feature aditiva nueva: el proveedor migró a un aplicativo 2026
`https://ddjj.gstn.app/`; el sitio viejo `misgestiones.com.ar/login` queda para DDJJ 2022-2025).
Todo PBA; CABA no tiene gestoría GG (es agenda profesional). Migs 0806-0808 + edge v29.

- **E-GG-354 (#1 · regresión de verdad de servidor):** `cliente_ddjj_presentada()` y el guard de
  `tramite_ddjj_comunicar_presentacion` contaban el acuse como `categoria IN ('ddjj_presentacion',
  'documentacion_recibida')`. `documentacion_recibida` es "papelería recibida del cliente", **no**
  acuse de presentación → un trámite con sólo esa línea podía marcarse "presentada" sin acuse real.
  **Fix (mig 0806):** acuse real = **sólo** `ddjj_presentacion`. Backfill: 7 presentadas por acuse
  real, 0 por docs-only → 0 regresión. *(Fan-out incompleto → E-GG-361.)*
- **E-GG-355 (#7 · banner de credenciales en jurisdicción equivocada):** `credencial_reg_meta(...,'ddjj')`
  marcaba `banner_pendiente` para cualquier admin, pero el launcher de credenciales DDJJ es PBA-only.
  **Fix (mig 0806):** `v_es_pba` (rpac NOT NULL, o matrícula declarada pba) y `AND v_es_pba` sólo en
  `banner_pendiente` del flujo `ddjj`. No toca `arca` ni los otros campos. E2E: PBA→true, CABA→false.
- **E-GG-356 (#4 · CABA sin agenda ni aviso):** PBA tenía vencimiento DDJJ (31/03) materializado y
  avisado; CABA (30/11) no existía como fila → el cliente CABA no tenía recordatorio. **Decisión
  (Pablo):** aviso proactivo REAL aclarando que **GG NO hace la gestoría CABA** (a diferencia de
  PBA); es "agenda profesional para que nada se te pase". **Fix (mig 0807):**
  `private.vencimientos_ensure_ddjj_caba()` (SECDEF, idempotente) materializa `ddjj_anual`
  jur=caba al 30/11 para cada matriculado CABA con email+user_id; cron mensual `gg-ddjj-caba-ensure`.
- **E-GG-357 (#2 · DOCUMENTADO, no bug):** la ventana de 90d del home trae DDJJ PBA pero (hasta
  0807) no CABA. Es intencional/temporal — resuelto al materializar CABA (E-GG-356). Sin acción extra.
- **E-GG-358 (#5 · templates + ruteo del dispatch):** DDJJ `ddjj_anual` caía al template fallback
  `vencimiento_alerta_cliente`. **Fix (mig 0807 + edge v29):** 2 templates `vencimiento-ddjj-cliente`
  (PBA) y `vencimiento-ddjj-caba` (CABA, aclara "la presentás vos"); `resolveTemplate` rutea
  `ddjj_anual` por jurisdicción; `CLICK_URL` → `/portal/ddjj?origen=aviso`; **push al gerente
  suprimido** para CABA (`soloCliente`, agenda del cliente ≠ trabajo de GG). **#12:** `fecha_vencimiento`
  se formatea `dd/mm/yyyy` (`fechaAr`) en mail+campanita (antes salía ISO crudo). **#13:** comentario-
  invariante Neuquén (0 filas hoy; no cae en el ruteo CABA).
- **E-GG-359 (#6 · comprobante sin volver a su gestión):** el detalle de comprobante del portal no
  enlazaba a la gestión DDJJ que lo originó. **Fix:** `PortalComprobanteDetailPage` cross-chequea
  `comprobantes.tramite_id` contra `fetchClienteTramites(false)` (universo completo, R19) y muestra
  una card "Gestión asociada → /portal/gestiones/:id". Degradación segura (sin match → oculto).
- **#3 (NotificationBell):** `tracking_avance` no tenía ícono/chip en la campanita → fix cosmético
  (`Activity` + chip cyan). No toca el `tipo` emisor (gatea el badge "Mis gestiones · X nuevos").
- **#8 (señal de vigencia del instructivo):** el PDF reversionado 2026 no se distinguía del viejo.
  **Fix:** `DdjjPeriodo.instructivoActualizado` ('diciembre 2026' / 'noviembre 2025') + línea
  "Actualizado: …" en la `InstructivoCard` y en el `.foot` de ambos PDFs (regenerados + re-subidos).

### Hallazgos de la doble auditoría §6 (3 agentes REVISAR + EJERCITAR e2e) — saldados in-chunk

- **E-GG-360 (G1/G2/G3 · fan-out de la DDJJ CABA a los lectores; latente 2027):** materializar la
  DDJJ CABA como filas en `vencimientos` (E-GG-356) creó la fila, pero la intención "agenda del
  cliente, no trabajo de GG" (que el edge ya aplica suprimiendo el push) **no se propagó** a los
  lectores. **Fix (mig 0808, todos `CREATE OR REPLACE`, firmas intactas — R16):**
  - **G1 `cliente_portal_dashboard`** — la card de oportunidad `ddjj_proxima` (≤60d) salía con copy/CTA
    PBA ("Iniciar DDJJ" → `/formulario/ddjj-anual`) también para CABA, **contradiciendo** el mail CABA.
    Ahora se bifurca por la jurisdicción de la propia fila: CABA → "Tu DDJJ (CABA) vence pronto / La
    presentás vos / Ver cómo presentarla → `/portal/ddjj`". (§6-e coherencia aviso↔display.)
  - **G2 `proximos_vencimientos`** (agenda + widget gerencia) y **G3 `kpis_dashboard_global`**
    (contador "vencimientos próximos 30d") — mostraban/contaban la DDJJ CABA como carga de trabajo de
    GG. Ahora `AND NOT (tipo='ddjj_anual' AND jurisdiccion='caba')`, coherente con la supresión de push.
    E2E: G2 DDJJ-CABA en agenda=0 / PBA=12; G3 con CABA en ventana → contador 7 (no 8).
- **E-GG-361 (C-G1 · fan-out incompleto de E-GG-354; latente, alcanzable por JL):** E-GG-354
  endureció "acuse = `ddjj_presentacion`" en la RPC cliente y en el guard de comunicación, pero
  **`tramite_ddjj_estado`** (lector de gerencia, mig 0804) seguía contando `docs_visibles` con
  `documentacion_recibida` incluido. En `TrackingDetailPage` eso habilitaba el botón "Comunicar al
  cliente" y marcaba el paso "Acuse adjunto ✓" aunque el backend luego **RECHAZARA** el envío por
  falta de acuse real → gerente confundido. **Fix (mig 0808 + front):** `tramite_ddjj_estado` expone
  `tiene_acuse` (EXISTS `ddjj_presentacion` visible+archivo, = criterio exacto del guard);
  `docs_visibles` se conserva como conteo informativo. El gate del botón (`ddjjFaltaAcuse`) y el paso
  "Acuse adjunto" del stepper pasan a `tiene_acuse`; el sub distingue "hay N docs, pero falta el
  acuse". E2E: `tiene_acuse='true'` en presentada real. Lección (R-fan-out §6-a): al endurecer la
  definición de un dato, **alinear TODOS los lectores** (productor + guard + lectores de gerencia), no
  sólo el que disparó el bug.
- **#12/#13 (B, edge):** ver E-GG-358 (fecha formateada + invariante Neuquén).
- **Verificados SANOS (no re-tocar):** backfill no-retroactivo correcto (DDJJ CABA 2026 ya pasó);
  idempotencia del dispatch (0 filas en `dispatch_vencimientos_log` para las 16 DDJJ); `jurMap` lee
  `vencimientos.jurisdiccion` (0 filas DDJJ con jur NULL → fallback `?? 'pba'` nunca aplica a DDJJ);
  NotificationBell cosmético sin tocar badge/mark-read; comprobante linkback portal-only, degradación
  segura.
- **Fecha / módulo:** 2026-12-22 · DGG-291 · migs 0806-0808 · edge `dispatch-vencimientos` v29 ·
  `PortalDdjjPage.tsx` · `PortalComprobanteDetailPage.tsx` · `NotificationBell.tsx` ·
  `TrackingDetailPage.tsx` · `ddjj.ts` / `ddjjExterna.ts` · instructivo 2026.

---

## E-GG-362..365 · DGG-292 — 4 necesidades de JL (doc DDJJ, 1ª pestaña) — 2026-12-23

JL dejó 4 necesidades con imágenes/comentarios en el Google Doc. Resueltas en profundidad,
aditivamente, con doble auditoría §6 (3 agentes REVISAR + EJERCITAR e2e) y los hallazgos
propios saldados in-chunk. Migs **0809 / 0810 / 0811**.

### E-GG-365 (Need #1) · Conciliar UN pago informado contra VARIOS comprobantes en una sola operación
- **Caso real:** un cliente pidió comprobante por consorcio pero transfirió el TOTAL (MIRIAM E.
  ALONSO: $101.500 = 7 × $14.500). El modal "Conciliar pago" sólo imputaba a **un** comprobante
  por vez → JL debía inventar 7 operaciones o imputar mal.
- **Fix (mig 0809):** RPC nueva `pago_conciliar_lote(p_pago_id, p_caja_id, p_categoria_id, p_items
  jsonb, p_fecha, p_partner_id_atribucion, p_referencia)` SECDEF staff-only (`is_staff`) que inserta
  **1 movimiento** (`monto=Σitems`, `comprobante_id NULL`, `consorcio_id NULL`, `origen='facturacion'`)
  + **N imputaciones** (`movimiento_imputaciones`), marca el pago `conciliado` y notifica al cliente
  (espeja `pago_conciliar` single). Validaciones por ítem: comprobante no anulado, misma
  administración que el pago, monto>0 y ≤ `saldo_pendiente+0.001`. **Front:** `ConciliarModal` suma
  modo "Varios comprobantes" (visible con ≥2 comprobantes) = checklist editable monto-por-fila +
  "Seleccionar todos" + total corriente vs. lo informado; el modo single quedó intacto (excedente
  E-GG-128, preview, referencia). **Parche aditivo en `desimputar_cobranza`:** al quitar la última
  imputación de un lote huérfano (`comprobante_id IS NULL`) ahora borra el movimiento (antes quedaba
  un movimiento a cuenta con saldo 0).
- **§6 fan-out (Agente B, verificado SANO):** todo el modelo lee cobranzas por
  `movimiento_imputaciones`, **nunca** por `movimientos.comprobante_id` → el lote aparece bien en
  extracto cta cte (N renglones "abono"), resumen/morosos/KPIs, detalle de comprobante del portal,
  rendición/sábana de partner y lista de Finanzas. Reversa PARCIAL (desimputar 1 de N vía el botón
  del detalle): el remanente queda como crédito **`pago_a_cuenta`** real (visible en
  `listar_creditos_administracion` + extracto), no fantasma — verificado contra el body de la RPC.
- **Hallazgos §6 propios saldados in-chunk (0809 v2):** (B#1, R3/E-GG-119) faltaba
  `REVOKE EXECUTE … FROM PUBLIC, anon` en `pago_conciliar_lote` (no explotable por el gate
  `is_staff`, pero rompía la paridad con `pago_conciliar`) → agregado (anon_exec=false verificado);
  (A#5) un comprobante repetido en `p_items` sobre-imputaría (el front no lo produce, pero la RPC es
  pública; el trigger `trg_imp_validar_sum_total` igual lo frena con error críptico) → **dedup guard**
  con mensaje claro "No repitas un comprobante en el lote". E2E: `dedup_raised=t` + `normal_ok=t`,
  todo `BEGIN/ROLLBACK`.

### E-GG-362 (Need #2) · Concepto largo que se SUPERPONE con Precio/Importe (pantalla + PDF)
- **Caso:** Lopreiato DD.JJ. 2023 (6 consorcios) — la descripción larga pisaba las columnas
  numéricas en el comprobante.
- **Causa raíz:** `generateComprobantePdf.ts` dibujaba la descripción con `doc.text(desc, x, y)`
  **sin `maxWidth`** y con alto de fila fijo (`cardH=14/10`) → overflow horizontal sobre CANT/Precio/
  IVA/Importe. (La vista on-screen usa `<table>`/`<td>`, que envuelve sola: el overlap era 100% del
  render jsPDF, que es lo que se ve "en pantalla" como preview y al descargar — mismo render.)
- **Fix:** `splitTextToSize(desc, descMaxW)` (descMaxW = hueco real hasta CANT, con colchón 16mm,
  con/sin IVA), alto de fila que **crece** con el texto (`cardH = max(10, descBlockH + subH + 3)`),
  números **centrados** verticalmente al alto real de la fila, y **salto de página determinístico**
  antes de dibujar una fila que no entra (sin cortar fichas). Regresión 1-línea verificada idéntica
  al layout previo.
- **Hallazgo §6 propio (A#23) saldado in-chunk:** con una página LLENA de ítems + IVA discriminado
  (hasta 4 subfilas), el bloque TOTALES podía solaparse con el footer. Raro (sólo A/B; el 100% de
  prod son X sin IVA), pero se agregó **salto de página condicional** antes del bloque de totales.

### E-GG-363 (Need #3) · Período/año de cada DDJJ invisible (portal cliente + panel gerencia)
- **Caso:** dos DDJJ idénticas en la lista, sin forma de distinguir el año (Lopreiato tiene
  2022/2023/2024/2025).
- **Causa raíz (fan-out de lector):** el dato existe hace rato en `tramites.periodo` (texto '2022'…
  '2026'), pero la RPC del portal `cliente_tramites_listar` **no lo devolvía** y las grillas de
  gerencia no lo mostraban.
- **Fix:** (mig 0810, DROP+CREATE porque cambia el tipo de retorno — R16) `cliente_tramites_listar`
  suma `periodo` (+ `created_at`) al `RETURNS TABLE`; `ClienteTramite` + chip "Período AAAA" en
  `PortalGestionesPage` (sólo DDJJ); chips análogos en `TramitesListPage` y `TramitesKanbanPage` de
  gerencia (que ya traían `periodo` por `select('*')`). R14 OK: `periodo` se setea en el ALTA del
  trámite (control en el alta) — el chunk sólo agrega DISPLAY de un campo preexistente. E2E:
  Lopreiato devuelve 4 DDJJ con periodo 2022/2023/2024/2025 distinguibles.

### E-GG-364 (Need #4) · Banner "Tu DDJJ fue presentada" iba SIEMPRE a la última presentada
- **Caso:** JL creía corregido; confirmado AÚN bugueado — el banner del portal linkeaba siempre al
  acuse más reciente, ignorando el año que el cliente miraba.
- **Causa raíz:** `cliente_ddjj_presentada()` (singular) devolvía sólo el último acuse; el banner no
  era período-aware.
- **Fix:** (mig 0811, DROP singular + RPC nueva plural `cliente_ddjj_presentadas()`) devuelve
  `jsonb_agg({tramite_id, periodo, presentada_at})` sobre **TODOS** los períodos (acuse visible real).
  `PortalDdjjPage` filtra por la lengüeta activa (`periodoLenguetaId`) y el `PresentadaBanner` linkea
  al acuse del año correcto (single → `/portal/gestiones/{id}`; plural → lista "Mis gestiones" con el
  período por tarjeta). E2E: Lopreiato → 4 acuses, cada uno alcanzable por su año.
- **Hallazgos §6 propios saldados in-chunk (Agente C):** (C#1 robustez) una presentada con `periodo`
  NULL/no-parseable no mapea a ninguna lengüeta → quedaría invisible (regresión vs. el banner viejo
  "siempre visible"); 0 casos hoy, pero se agregó **fallback**: período no-mapeable ⇒ se muestra en
  la lengüeta activa (nunca desaparece el acuse). (C#7) el banner era alcanzable en CABA (GG no hace
  gestoría CABA) → gate `gestoriaDisponible` (PBA-only). (C#2) la solapa default 2026 quedaba "vacía"
  para quien sólo tiene DDJJ 2022–2025 (Lopreiato) → **pista** "tus declaraciones de otros años están
  en la otra solapa".

**Lección transversal (R-fan-out §6-a):** 3 de las 4 necesidades eran lectores incompletos de un
dato que YA existía (cobranza vía imputaciones, `tramites.periodo`, acuse por período). El productor
tenía el dato; el bug vivía en el lector que lo filtraba/omitía. Enumerar TODOS los lectores al tocar
un dato sigue siendo la red que caza estos huecos.

- **Fecha / módulo:** 2026-12-23 · DGG-292 · migs 0809·0810·0811 · `generateComprobantePdf.ts` ·
  `PagosInformadosPage.tsx` · `pagosReportados.ts` · `PortalDdjjPage.tsx` · `ddjj.ts` ·
  `portal-dashboard.ts` · `PortalGestionesPage.tsx` · `TramitesListPage.tsx` · `TramitesKanbanPage.tsx`.

---

## DGG-293 · Portal DDJJ — auto-carga de credenciales por el cliente + cierre §6 de `origen`

Feature (pedido Pablo, caso Lopreiato): un cliente PBA sin credenciales del Portal de DDJJ veía,
al cambiar de solapa, un área vacía/confusa. Solución: cuadro premium con 2 caminos — (A) completar
el formulario de DDJJ (precargado por ser cliente), (B) **auto-cargar** usuario+contraseña él mismo
en un modal → RPC owner-gated `credencial_reg_autocargar` → misma tabla única cifrada → el launcher
aparece al instante. Sin auto-aviso (la RPC sella `aviso_lista_enviado_at` + `aviso_banner_visto_at`
→ el trigger DGG-253 no dispara mail/push/campanita ni banner). Columna `origen` para trazabilidad
("Cargada por el cliente"). Migs **0812** (columna + autocargar + meta devuelve origen) y **0813**
(cierre §6). Doble auditoría §6 = 3 agentes REVISAR + EJERCITAR e2e (BEGIN/INSERT/verificar/ROLLBACK):
núcleo sólido (tenancy R12 fail-closed verificado — cliente no puede cargar otra administración, 42501;
supresión de aviso a prueba de adversario; R16/R17 limpios; Opción A precarga real). Los 4 hallazgos
fueron todos **menores** (0 filas afectadas hoy) y se saldaron in-chunk salvo E-GG-369 (benigno,
documentado). E2E 0813 verificado: seed cliente_portal → set no-op conserva · set c/dato→gerencia ·
moderar→gestoria · borrar→origen+usuario NULL.

### E-GG-366 · `credencial_reg_moderar` publicaba una credencial SIN setear `origen` (fan-out §6-a)
- **Caso (Agente B):** al introducir `origen` (DGG-293), la rama `publicar` de la moderación de
  gestoría no lo seteaba → (a) una credencial publicada por gestoría quedaba `origen=NULL`
  (se confundía con histórico pre-DGG-293); (b) peor: si el cliente había auto-cargado
  (`origen='cliente_portal'`) y gerencia publicaba una propuesta encima, el badge "Cargada por el
  cliente" seguía mintiendo.
- **Causa raíz:** productor nuevo de `origen` incompleto — se seteó en `set` y `autocargar` pero se
  olvidó el tercer escritor de credencial vigente (`moderar`). Exactamente el hueco que §6-a (enumerar
  TODOS los escritores/lectores de un dato nuevo) existe para cazar.
- **Fix:** (mig 0813) la rama `publicar` de `credencial_reg_moderar` setea `origen='gestoria'`. R16 OK
  (misma firma 5 args, in-place).

### E-GG-367 · `credencial_reg_set` pisaba `origen→'gerencia'` en un guardado SIN cambios
- **Caso (Agente A):** gerencia abre el modal de editar sobre una credencial que cargó el cliente y
  guarda sin tocar nada → el `ON CONFLICT` seteaba `origen='gerencia'` incondicional (aunque COALESCE
  conservaba usuario/password) → el badge "Cargada por el cliente" desaparecía sin que nadie hubiera
  recargado nada.
- **Fix:** (mig 0813) `origen='gerencia'` sólo si el `EXCLUDED` trae usuario o password nuevo
  (`NULLIF(btrim(EXCLUDED.usuario),'') IS NOT NULL OR EXCLUDED.password_cifrada IS NOT NULL`); si no,
  conserva `c.origen`. E2E: set '' '' sobre fila cliente_portal → origen=cliente_portal (preservado).

### E-GG-368 · `borrar` dejaba `origen` stale + fila borrada mostraba launcher vacío (no el box)
- **Caso (Agentes B#2 + C#10):** (B2) `credencial_reg_borrar` nulaba usuario+password pero dejaba
  `origen` fantasma. (C#10) tras un borrado la fila queda `estado='publicado'` con usuario+password
  NULL → `credencial_reg_meta.existe=true` → el portal mostraba el `LauncherCredenciales` VACÍO
  ("Te la asignamos en breve") en vez del nuevo cuadro de auto-carga → el cliente sin camino para
  recargar.
- **Fix:** (mig 0813) `borrar` también setea `origen=NULL`. Frontend `PortalDdjjPage`:
  `credAsignada = existe && (usuario || tienePassword)` (espeja el `tieneDatos` de la ficha de
  gerencia) → tras un borrado el cliente ve el cuadro de auto-carga, no un launcher hueco.

### E-GG-369 · `prop_*` puede quedar colgado si un cliente auto-carga con propuesta de gestoría pendiente
- **Caso (Agente C#9):** `credencial_reg_autocargar` no limpia `prop_*` al publicar. Si existiera una
  propuesta de gestoría pendiente (`prop_at` set) y el cliente auto-cargara igual, la propuesta
  quedaría en la cola de moderación y gerencia podría "publicar" pisando la auto-carga.
- **Estado: DOCUMENTADO / aceptado (benigno).** La UI oculta el cuadro de auto-carga siempre que hay
  propuesta pendiente (`meta.pendiente=true` → estado `en_curso`), así que es **inalcanzable por UI**
  (sólo por RPC directo). Patrón heredado: `credencial_reg_set` tampoco limpia `prop_*`. 0 filas hoy.
  No se cambió la semántica de moderación unilateralmente (mantener la propuesta de gestoría visible
  para que gerencia la revise es defendible); si en el futuro molesta, el fix es que `autocargar`/`set`
  limpien `prop_*` al publicar, o excluir de la cola cuando `updated_at > prop_at`.
- **Fecha / módulo:** 2026-12-23 · DGG-293 · migs 0812·0813 · `credencial_reg_autocargar` ·
  `credencial_reg_set/moderar/borrar/meta` · `AccesoDdjjSinCredenciales.tsx` · `PortalDdjjPage.tsx` ·
  `ddjj.ts` · `CredencialesDdjjCard.tsx`.

### E-GG-370 · Ajuste masivo movía solo el precio público; `precio_cliente` quedaba stale
- **Síntoma / causa raíz:** doble auditoría §6 del drift inverso (0814). `ajuste_masivo_precios`
  movía la regla base (→ `precio_publico` vía trigger simétrico 0814) pero **nunca tocaba
  `precio_cliente`**. Tras un "+X% IPC", las dos columnas del catálogo (Público/Cliente) divergían
  y la copy del modal sobre-prometía "el mismo número". Pre-existente al modelo de dos precios
  (mig 0134), pero 0814 lo hizo **visible** (antes `precio_publico` tampoco se movía en la grilla,
  así que la divergencia no se veía).
- **Fix:** (mig 0815 + **decisión de Pablo 2026-12-24**) el ajuste masivo mueve **AMBOS** precios por
  el mismo %, **sin impedir la edición manual** de ninguno (no hay constraint nuevo). Pata cliente =
  `UPDATE` directo de `servicios.precio_cliente` (ortogonal al tabulador; no toca `precio_base` porque
  `precio_publico` es non-null → trigger reverso DGG-288 no-op). Bitácora: una fila `precio_audit` por
  pata, `motivo` etiquetado "· Precio público/cliente" para distinguirlas. Copy del modal reescrita.
- **Prevención:** **R19 / §6 fan-out** — cuando un chunk cambia *quién* escribe una fuente-de-verdad
  (`precio_publico`), enumerar TODOS los valores correlacionados (`precio_cliente`) y **decidir con el
  dueño** si siguen o no. Surfaceado por los 3 agentes del §6; no se decidió unilateral (afecta
  facturación al cliente).
- **Fecha / módulo:** 2026-12-24 · DGG-288 · mig 0815 · `ajuste_masivo_precios` · `AjusteMasivoModal.tsx`.

### E-GG-371 · Ajuste masivo saltaba los servicios activos SIN regla base
- **Síntoma / causa raíz:** el `FOR` de `ajuste_masivo_precios` iteraba `tabulador_precios` (regla base
  abierta) con JOIN a `servicios`, así que un servicio activo **sin** regla base (p.ej. `rpac_ddjj`
  $20.000) quedaba fuera del "+X%", **pese a que la copy dice "todos los servicios activos"**.
- **Fix:** (mig 0815) el loop ahora itera **servicios activos** (no reglas base). Con regla base →
  ajusta la regla (el trigger sincroniza `precio_publico`). Sin regla base → `UPDATE` directo de
  `precio_publico` (trigger reverso DGG-288 no-op si no hay regla → no crea regla fantasma).
  `precio_cliente` directo siempre. E2E: `rpac_ddjj` 20000→22000 en público y cliente, sin crear
  regla base; el free ($0) no genera fila ni cuenta (count honesto).
- **Prevención:** paridad **copy ↔ comportamiento** (análoga a R14): si el texto dice "todos", que
  sea verdad.
- **Fecha / módulo:** 2026-12-24 · DGG-288 · mig 0815 · `ajuste_masivo_precios`.

### E-GG-372 · Bordes de fechado de la regla base del tabulador (futura sin cron · solape mismo día)
- **Caso (§6 audit, agentes A#10 / C#1-2 / #12):** (a) `PrecioDrawer` permitía crear una regla **base**
  con `vigente_desde` futura; bajo **Opción A (sin cron)** el trigger simétrico la saltea y, al
  activarse por paso del tiempo, nada sincroniza `precio_publico` → reabriría drift ese día (resolver
  cobra el precio nuevo, catálogo muestra el viejo). (b, pre-existente) `crearPrecio` cierra la base
  abierta con `vigente_hasta=hoy` (no `hoy-1`) → solape de 1 día; el resolver (`ORDER BY vigente_desde
  DESC LIMIT 1`) lo tolera y desempata siempre a la nueva.
- **Fix (a):** guard en `PrecioDrawer` — `alcance='base'` NO admite fecha futura (`min=hoy` +
  validación en submit + hint). Las demás alcances (preferencial/convenio/consorcio) mantienen fecha
  libre (no afectan `precio_publico`). **(b): DOCUMENTADO / aceptado (benigno)** — no lo introduce
  0814/0815; unificar `crearPrecio` al patrón in-place/`hoy-1` de `ajuste_masivo` queda como mejora
  futura (toca `crearPrecio` que escribe el tabulador directo, facturación-adyacente).
- **Fecha / módulo:** 2026-12-24 · DGG-288 · `PrecioDrawer.tsx` · `servicios.ts` (`crearPrecio`).

### E-GG-373 · Despublicar un servicio (precio_publico=NULL) bajaba el facturado en silencio
- **Caso (GAP b de DGG-288, cerrado 2026-12-24):** `precio_publico` estaba SOBRECARGADO — era el
  precio público Y el flag de "se ofrece públicamente" (el API decía textual `null = NO se ofrece por
  landing`; despublicar = vaciarlo). Pero el trigger BEFORE `_servicios_sync_precio_base` recomputa
  `precio_base = COALESCE(precio_publico, precio_cliente, precio_base, 0)` y el AFTER
  `_servicios_sync_tabulador_base` (DGG-288) propaga ese `precio_base` a la regla base del tabulador.
  Entonces, al "despublicar" un servicio con `precio_cliente` MENOR, el precio FACTURADO bajaba sin
  aviso. Alcanzable desde la UI: vaciar "Precio público" al editar en `ServicioFormDrawer`. Probado
  e2e (BEGIN/RAISE/ROLLBACK): servicio 80000/79999.99 → al vaciar público, `precio_base` y la regla
  base caían a 79999.99.
- **Fix (decisión de Pablo, 3 opciones → flag):** columna explícita `servicios.publicado` (mig 0816),
  ORTOGONAL al precio. Despublicar = `publicado=false`: mantiene `precio_publico` y NO toca lo
  facturado (e2e: con `publicado=false`, base y regla quedan en 80000; precio_publico intacto). API
  `despublicarServicio`/`publicarServicio`; toggle en el drawer + acción rápida (badge Publicado/
  Oculto) en lista y detalle; el wizard de presupuestos filtra `activo && publicado`; texto de ayuda
  corregido ("vaciar el precio NO es despublicar") + nota de transparencia si se vacía el público.
  `publicado` no lo escribe ningún trigger (R17 n/a); no hay GRANT nuevo (columna hereda).
- **Prevención:** no sobrecargar un campo de VALOR (precio) como flag de ESTADO (ofrecido); separar
  "ofrecido" de "precio". Al agregar un flag de visibilidad, verificar que no pase por un COALESCE que
  alimente la facturación.
- **Fecha / módulo:** 2026-12-24 · DGG-288 (GAP b) · mig 0816 · `servicios/{ServicioFormDrawer,
  ServiciosListPage,ServicioDetailPage}` · `api/servicios` · `PresupuestoWizardPage`.

### E-GG-374 · Catálogo `servicios` legible por `anon` vía PostgREST + gerencia no veía los inactivos
- **Caso (hardening, decisión de Pablo 2026-12-24, destapado en el fan-out §6 de E-GG-373):** la única
  policy de SELECT de `public.servicios` era `servicios_select_public USING (activo)` para roles
  `{authenticated, anon}`, y `anon` tenía GRANT SELECT. Con la anon key (pública en el bundle del
  front, por diseño) **cualquiera SIN cuenta podía bajar por PostgREST el catálogo activo entero +
  precios**. Ninguna superficie pública/cliente lo necesita: landing = const estática; catálogo
  público "Solicitar servicio" = tabla `formularios` (RPC propia); portal/cliente = RPCs SECURITY
  DEFINER que bypassean RLS; 0 vistas sobre `servicios`; la única función INVOKER que menciona la
  palabra ("prospecto_nombre_pila") NO lee la tabla. Las únicas lecturas directas del front son de
  gerencia (`api/servicios.ts`, `api/reportes.ts`). **Efecto colateral latente:** con `USING(activo)`,
  ni gerencia veía los servicios INACTIVOS por RLS → el toggle "Sólo activos" de la grilla quedaba a
  medias (gerencia no podía ver ni reactivar un servicio dado de baja; verificado: gerente veía 10 de
  11, inactivos_visibles=0).
- **Fix (mig 0817):** `DROP POLICY servicios_select_public` → `CREATE POLICY servicios_select_staff
  FOR SELECT TO authenticated USING (private.is_staff())` (staff = gerente/operador ve activos E
  inactivos) + `REVOKE SELECT ON public.servicios FROM anon`. e2e (3 sillas): anon → **42501 permission
  denied** (ni llega a la tabla); gerente → 11 (incl. 1 inactivo); cliente no-staff → 0 directo; RPCs
  DEFINER intactas. Prueba en vivo: /servicios carga como gerente, destildar "Sólo activos" ahora
  revela "Inscripción al RPAC · Persona Jurídica" (inactivo) con pill INACTIVO; consola limpia.
- **Prevención:** una policy `USING (true/activo)` que incluya `anon` sobre una tabla de negocio es una
  puerta abierta por default; restringir a `is_staff()`/`is_gerente()` salvo que un flujo público la
  necesite de verdad — y ahí exponer por RPC SECURITY DEFINER sólo las columnas necesarias, nunca la
  fila entera por RLS. Smell check en auditorías: `SELECT polname, polroles::regrole[] ... WHERE
  'anon' = ANY(...)` sobre tablas que no sean públicas a propósito.
- **Fecha / módulo:** 2026-12-24 · hardening post-E-GG-373 · mig 0817 · RLS `public.servicios`.

### E-GG-375 · Aporte de gestoría pendiente queda huérfano en la cola/banner tras el auto-cierre
- **Caso (reporte Pablo, 2026-12-30):** la gestoría externa (tramites@gestor360.com.ar) manda por
  mail "trámite finalizado". Eso entra como aporte PENDIENTE de moderación (`tracking_lineas`
  `categoria='gestor_avance'`, `moderacion_estado='pendiente'`, `visible_cliente=false`). Días
  después el AGENTE DE CIERRE (`agente_cierre_correr` → `tracking_cerrar_auto`) verifica el
  expediente en TRAMIX de forma independiente, cierra el trámite y publica SU PROPIA línea de cierre
  al cliente. Pero el aporte de la gestoría quedaba HUÉRFANO como "pendiente" → seguía encendiendo el
  banner "Novedades para revisar" (`AportesGestoriaWidget`) y la cola de Moderación (`ModeracionPage`)
  aunque el trámite ya estaba cerrado. Dos casos reales: TRM-2026-00268 (aporte 10/12 · cerrado 22/12)
  y TRM-2026-00254 (aporte 07/12 · cerrado 21/12); en ambos el aporte precedía al cierre ~2 semanas y
  era una nota redundante de "finalizado".
- **Fix (mig 0818, pedido de Pablo):** cuando el agente cierra (`tracking_cerrar_auto`, SÓLO el cierre
  AUTOMÁTICO), barre los aportes de gestoría PENDIENTES del trámite a `moderacion_estado='interno'`
  (`visible_cliente=false`, `moderada_at=now()`, `moderada_por=auth.uid()` → NULL bot). Así la ÚNICA
  traza pública es la línea de cierre del agente y la novedad desaparece de la cola/banner (ambos
  filtran `pendiente`). + backfill de los 2 huérfanos `cerrado` existentes. El cierre MANUAL
  (`tracking_cerrar`) NO barre a propósito: el gerente ve el aporte inline (`ModeracionCard`) y decide.
  Un aporte POST-cierre NO se toca (`gestor_cargar_avance` intacto): puede traer info contradictoria y
  debe seguir surgiendo. R16 OK (firma idéntica, 0 overloads); R17 (SECDEF, `tracking_lineas` sólo
  AFTER INSERT → el UPDATE no re-notifica); R18 e2e con control negativo (aporte post-cierre queda
  pendiente).
- **Prevención:** cuando un PRODUCTOR (acá el agente) cierra un estado que otros LECTORES muestran
  como pendiente, barrer explícitamente lo que queda huérfano (§6-a fan-out). "El agente cierra bien"
  no alcanza: el huérfano vive en el lector pre-existente.
- **Fecha / módulo:** 2026-12-30 · DGG-294 · mig 0818 · `tracking_cerrar_auto`.

### E-GG-376 · El auto-cierre de una renovación entierra un otorgamiento sin asentar (regresión que destapa el barrido E-GG-375)
- **Caso (doble auditoría §6 de E-GG-375, agente C — latente, no disparado aún):** el gate `sin_otorg`
  de `agente_cierre_detectar` (mig 0597) sólo verifica que la ficha TENGA matrícula+legajo. En una
  RENOVACIÓN la ficha ya los trae del ciclo previo → `sin_otorg=FALSE` → el agente auto-cierra aunque
  exista un aporte `gestor_avance` PENDIENTE con `otorgamiento->'propuesto'` (el NUEVO vencimiento) sin
  asentar. Sólo `publicar` asienta el otorgamiento en la ficha (mig 0448); `interno`/`descartar`/el
  barrido E-GG-375 NUNCA tocan la ficha. Antes de 0818 el aporte quedaba pendiente y gerencia lo
  publicaba (asentando el nuevo vencimiento); CON 0818 el barrido lo pasaba a `interno` → el nuevo
  vencimiento se perdía en silencio → la alarma de renovación 45/30/15 (sync 0444) quedaba en la fecha
  vieja. (La primera matrícula ya estaba protegida: sin matrícula+legajo en la ficha → `sin_otorg=TRUE`
  → el agente ya la bloqueaba.)
- **Fix (mig 0819, fail-safe doble):** (a) `agente_cierre_detectar` suma el bloqueo `otorg_pendiente`
  (`categoria IN (matricula,renovacion)` AND existe un `gestor_avance` pendiente con `otorgamiento->
  'propuesto'` no vacío) → el trámite pasa a `reportar_revision` con motivo "publicá el aporte antes de
  cerrar" en vez de `cerrar_limpio`; (b) `tracking_cerrar_auto` EXCLUYE del barrido los aportes con
  propuesta de otorgamiento sin asentar (red de seguridad por si se llama el cierre bot salteando la
  detección) → el aporte queda pendiente para que gerencia lo publique/asiente. e2e (3 sillas, control
  cerrable): con otorgamiento pendiente la detección NO da `cerrar_limpio` y lista `otorgamiento_pendiente`;
  al publicar el aporte → `cerrar_limpio`; el barrido deja pendiente el aporte con otorgamiento y barre
  el plano. La UI de gerencia (`AgenteCierrePage`) ya lo surfacea: cuenta por `decision` (→ "a revisar")
  + muestra el `motivo` humano (R14).
- **Prevención:** un gate que verifica PRESENCIA de un dato (matrícula+legajo) no equivale a verificar
  su VIGENCIA; cuando un barrido oculta un aporte, confirmar que el aporte no transporta un dato de
  negocio aún-no-asentado (otorgamiento, vencimiento). §6-a fan-out + consistencia.
- **Fecha / módulo:** 2026-12-30 · DGG-294 p2 · mig 0819 · `agente_cierre_detectar` + `tracking_cerrar_auto`.

### E-GG-377 · La campanita "aporte de gestoría PENDIENTE" no la retracta ningún camino de moderación
- **Caso (doble auditoría §6 de E-GG-375, agentes A #12 / C #4 — pre-existente):** al entrar un aporte
  de gestoría, el trigger AFTER INSERT `tracking_linea_on_insert` crea una notificación
  `notificaciones_internas tipo='tracking_gestor_avance'` ("Aporte de gestoría PENDIENTE de revisión")
  para todos los gerentes (vía `notify_all_gerentes`/`notif_emitir`). NINGÚN camino de moderación la
  retractaba — ni el `interno`/`descartar`/`publicar` manual (`tracking_moderar_gestor_avance`) ni el
  barrido E-GG-375. Quedaban 42 campanitas sin leer apuntando a trámites ya cerrados/moderados → "la
  novedad desaparece en la cola y el banner pero NO en la campanita". No es regresión de 0818 (el manual
  tenía el mismo hueco), pero el chunk lo toca de cerca → se salda (premisa #0).
- **Fix (mig 0819):** UN trigger `AFTER UPDATE OF moderacion_estado ON tracking_lineas` (función
  `private.tracking_gestor_avance_notif_resolver`, SECURITY DEFINER — R17, escribe en RLS) con `WHEN
  (OLD.moderacion_estado='pendiente' AND NEW.moderacion_estado IS DISTINCT FROM 'pendiente' AND
  NEW.categoria='gestor_avance')` que marca `leido_at`+`archivado_at` de la campanita de esa línea
  (match por `payload->>'linea_id' = NEW.id::text`). Cubre TODAS las vías (barrido del agente,
  moderación manual, futura) con una sola pieza. + backfill de las 42 colgadas. e2e: la campanita se
  resuelve al barrer (sweep) y al moderar manual; una línea que sigue pendiente NO se resuelve.
- **Prevención:** al crear una notificación-TODO ("X pendiente"), definir desde el día 1 quién/qué la
  RESUELVE en todas las transiciones de salida; un AFTER INSERT sin su contraparte de resolución deja
  badges colgados. §6-a/§6-e.
- **Fecha / módulo:** 2026-12-30 · DGG-294 p2 · mig 0819 · trigger `trg_tracking_gestor_avance_notif_resolver`.

### E-GG-378 · El PDF de rendición recorta la hoja-resumen cuando `headerExtra` apila varios cuadros (detectado en auditoría, pre-merge)
- **Caso (DGG-295, auditoría §6 agente B — atrapado antes de desplegar):** `generateReportPdf` sólo renderiza
  `headerExtra` en la página 1, y `ReportPdfTemplate` es una hoja A4 de alto FIJO (1123px) con `overflow:hidden`.
  Al sumar a la rendición 4 cuadros en `headerExtra` (KPIs + totales 100% + devengado + costos por rubro ≈ 1300px
  de contenido en ~1059px útiles), el footer ("Página 1 de N") y el fondo del último cuadro quedaban **recortados**
  por el `overflow:hidden`, sin aviso. El `flex:1` de la tabla vacía no encoge el contenido content-sized → no hay
  forma de que entre en una sola página.
- **Fix (aditivo, sin tocar los otros 14 reportes):** nueva opción `generateReportPdf({ summaryPages: ReactNode[] })`
  + flag `isSummary` en `ReportPdfTemplate` (oculta la tabla y su empty-state). Cada nodo = una página A4 dedicada
  ANTES del detalle; los KPIs sólo en la primera. La rendición pasa 2 páginas-resumen (pág.1 KPIs+totales, pág.2
  devengado+rubros) y el detalle arranca en la pág.3. Los consumidores que no pasan `summaryPages` conservan el
  comportamiento histórico EXACTO (verificado: la rama que oculta la tabla es inalcanzable con `firstPageRows=28`,
  y el empty-state "No hay datos" sigue apareciendo en un reporte realmente vacío). Verificado en vivo: PDF real de
  14 páginas, pág.1 y 2 sin recorte, footer "Página X de 14" correcto.
- **Sub-fix (mobile):** las grillas de cards del cuadro de totales usaban `repeat(3,1fr)` inline → desbordaban en
  mobile (la 3ª card se cortaba). Se hicieron responsive (`sm:grid-cols-3/2` de Tailwind) SÓLO en `variant='screen'`;
  el PDF conserva la grilla inline fija porque las media queries de Tailwind siguen al VIEWPORT (no al contenedor
  794px) y colapsarían el PDF generado desde un teléfono.
- **Prevención:** `headerExtra` es UNA sola página de alto fijo con `overflow:hidden`; cualquier resumen que supere
  ~800px de contenido va por `summaryPages` (N páginas), nunca apilado en `headerExtra`. Para layout responsive que
  también debe capturarse en PDF, la rama PDF usa estilos inline fijos (independientes del viewport), nunca media
  queries. §6-b (fan-out del cambio al motor compartido) + prueba en vivo con el PDF REAL, no sólo estimación de alturas.
- **Fecha / módulo:** 2026-12-30 · DGG-295 · `src/lib/reportPdf.ts` + `ReportPdfTemplate.tsx` + `RendicionTotales.tsx`.

### E-GG-379 · La cifra del NETO se recortaba contra el anillo de la dona (pantalla y PDF)
- **Caso (DGG-295, retoque pedido por Pablo):** la dona Ingresos/Costos de `RendicionDevengado` mostraba el NETO
  en el centro con fuente FIJA (14px) en un hueco chico (viewBox 132, stroke 18). Con importes largos (ej.
  `$ 6.527.155,77`, 14 glifos) el texto tocaba/cruzaba el anillo → el "$" y los últimos dígitos se veían cortados.
  El SVG no recorta el texto, pero visualmente colisiona con el stroke del anillo.
- **Fix:** hueco más amplio (viewBox 150, cx/cy 75, r 58, strokeWidth 14) + fuente del NETO ADAPTADA al largo de la
  cifra (`length>=13 → 12px`, `>=10 → 14px`, else 16px) + `tabular-nums`. El importe queda centrado con margen al
  anillo para montos de hasta 8 cifras. Verificado en vivo (pantalla) y en el PDF real.
- **Prevención:** cualquier texto dentro de un donut/gauge SVG escala según su largo máximo esperado, nunca fuente
  fija; el hueco se dimensiona para el peor caso (millones con centavos). §6-e (coherencia display).
- **Fecha / módulo:** 2026-12-30 · DGG-295 · `src/modules/partners/components/RendicionDevengado.tsx`.

### E-GG-380 · Filas del detalle del PDF se recortaban contra el borde A4 (multilínea a 28/pág)
- **Caso (DGG-295, reportado por Pablo — "hay filas que salen cortadas, en el final resulta por demás relevante"):**
  `generateReportPdf` paginaba el detalle a 28 filas/pág fijas. Las filas de la rendición son multilínea (costos:
  `Obligación · proveedor · concepto · USD/TC · estado`; ingresos ahora `alumno · curso` — ver retoque), ~2–3
  líneas (~44–60px) vs la estimación de ~30px/fila del tope de 28. Las páginas de costos (al final) desbordaban el
  alto A4 fijo (`overflow:hidden`) → la última fila de cada página quedaba cortada, justo las líneas más relevantes
  (Gestión Global $5M, Supabase, honorarios).
- **Fix (aditivo):** nueva opción `generateReportPdf({ rowsPerPage })`; la rendición pasa `18` (holgado para filas
  de 2–3 líneas). Los otros 14 reportes (filas de 1 línea) siguen en el default 28 → sin regresión. Verificado en el
  PDF real de 21 páginas: páginas de costos (18 filas de 2 líneas) y la última página renderizan TODAS las filas
  completas, con margen al pie.
- **Prevención:** `rowsPerPage` se baja cuando el detalle tiene celdas multilínea de altura variable; no asumir que
  el tope default (calibrado para 1 línea) sirve para filas que envuelven. §6-b (fan-out del cambio) + prueba con el
  PDF REAL mirando el borde inferior de las páginas densas, no sólo la primera.
- **Fecha / módulo:** 2026-12-30 · DGG-295 · `src/lib/reportPdf.ts` + `RendicionDetailPage.tsx`.

### E-GG-381 · Seed de conceptos ESPEJA egresos ya pagados → riesgo de doble-pago ~$18,3M (CRÍTICO, DGG-295 F2C)
- **Síntoma (auditoría §6, Agente C):** la rendición FunPlata `861fd55c` se cerró con los 3 retiros de
  liquidación ya cargados a mano (30-dic: util FundPlata 6.527.155,77 · util GG 6.527.155,77 · reintegro
  5.000.000). El seed de conceptos (F2B) genera 3 conceptos que ESPEJAN esos egresos. Si el gerente tocaba
  "Pagar", `registrar_pago` creaba egresos NUEVOS → duplicaba ~$18,3M de salida de caja, sin ningún aviso.
- **Causa raíz:** F2B asumía que "Pagar" siempre crea el egreso; no contemplaba el flujo real (rendición
  pre-F2B donde el pago ya se hizo por fuera). Productor (seed) sin conciliar con lo que ya está en la caja.
- **Fix (estructural, aditivo):** RPC `partner_rendicion_linkear_pago_existente` (vincula un egreso YA asentado
  a un concepto: sólo setea `rendicion_id`, no crea movimiento; revertir un pago vinculado DESVINCULA, no anula)
  + `partner_rendicion_egresos_vinculables` (egresos reales sin vincular) + guardrail: banner ámbar "hay N
  egresos sin vincular ($X) — vinculalos en vez de re-pagar" + modal de imputación con sugerencia por match de
  monto. Columna `partner_rendicion_pagos.es_vinculado`. Backfill de 861fd55c: conceptos a montos reales +
  linkeo de los 3 egresos → `pagada`.
- **Prevención:** cuando un seed/sugeridor genera "lo que habría que pagar", conciliar SIEMPRE contra lo que ya
  salió de la caja antes de habilitar la acción que mueve plata. §6-c (bordes: dato que nace en estado terminal)
  + §6-d (seguir el caso reportado en su silla).
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · mig 0822 + `RendicionLiquidacion.tsx`.

### E-GG-382 · Faltaban índices FK en `partner_rendicion_pagos` (R11)
- **Síntoma/Causa:** `partner_rendicion_pagos.caja_id` (NOT NULL) y `caja_destino_id` sin índice, pese a que la
  tabla gemela `_conceptos` sí indexó `caja_destino_id`. Postgres no crea índices de FK solos (R11).
- **Fix:** `idx_prend_pagos_caja` + `idx_prend_pagos_caja_destino` (parcial WHERE NOT NULL). Mig 0822.
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · mig 0822.

### E-GG-383 · `recompute_estado` quedó con EXECUTE a PUBLIC pese a ser interna
- **Síntoma:** el comentario de F2B decía "interna, sin grant a authenticated", pero Postgres otorga EXECUTE a
  PUBLIC por default a toda función nueva → `anon`/`authenticated` podían invocarla. Única SECDEF del módulo sin
  gate `is_staff`. Daño bajo (recomputo determinista, transiciones legales) pero viola menor-privilegio.
- **Fix:** `REVOKE ALL ... FROM PUBLIC, anon, authenticated`. Mig 0822.
- **Prevención:** "no otorgar grant" ≠ "sin EXECUTE"; para una función interna, REVOKE explícito de PUBLIC.
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · mig 0822.

### E-GG-384 · `registrar_pago` aceptaba `concepto_id` NULL → descuadre Σ pendiente-por-concepto vs global
- **Síntoma/Causa (Agente A/C):** un pago con `concepto_id` NULL sumaba a `total_pagado` global pero no a
  `pagadoPorConcepto` → Σ(pendiente por concepto) ≠ pendiente global. Sólo alcanzable por RPC directa (el modal
  siempre manda el concepto), pero sin validar que el concepto pertenezca a la rendición.
- **Fix:** `registrar_pago` exige `concepto_id` no NULL Y que pertenezca a `p_rendicion_id`. Mig 0822.
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · mig 0822.

### E-GG-385 · `concepto_upsert` dejaba bajar el monto por debajo de lo ya pagado
- **Síntoma/Causa:** editar un concepto a un monto menor que la suma de sus pagos activos dejaba el "pagado"
  por encima del "monto" → pendiente negativo / sobrepago. La UI lo cubría, pero la RPC no.
- **Fix:** `concepto_upsert` valida `p_monto >= Σ pagos activos del concepto` (ε 0,005). Mig 0822.
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · mig 0822.

### E-GG-386 · Revert de transferencia dejaba los legs resaltados como "pago activo" en el panel de caja
- **Síntoma (Agente C#2b):** `fz_anular_movimiento` (egreso) anula → desaparece del panel; pero
  `fz_revertir_movimiento` (transferencia) NO anula los legs: crea contra-asientos `origen='reversion'` y marca
  `revertido_at`. El panel seguía resaltando los legs originales como "Pago de esta rendición" + aparecía el
  reverso sin contexto. Asimetría visual (contablemente correcto).
- **Fix:** `revertir_pago` propaga `rendicion_id` a los contra-asientos de reversión; el panel distingue por
  `origen='reversion'` ("Reversión de pago") y `revertido_at` ("Pago revertido"), con estilo muteado — sólo el
  pago activo lleva el resalte cyan.
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · mig 0822 + `RendicionCajaPanel.tsx`.

### E-GG-387 · El guard de cierre no protegía el estado `cancelada` (terminal)
- **Síntoma/Causa:** `partner_rendicion_bloquear_cierre` no incluía `cancelada` en el set protegido → desde
  cancelada los montos/período eran mutables y cualquier transición abierta. No alcanzable hoy (ninguna RPC
  parte de cancelada), sólo backstop.
- **Fix:** `cancelada` incluida como estado terminal e inmutable en el guard. Mig 0822.
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · mig 0822.

### E-GG-388 · Frontend de liquidación: gate de "Pagar", carga que tragaba errores, copy "sin foto" engañosa
- **Síntoma (Agente A/C):** (a) el botón "Pagar" se mostraba con sólo `estado!=='cancelada'` → en `pagada` con
  asignación despareja aparecía pero `registrar_pago` lo rechazaba, y el error salía recién tras llenar el modal.
  (b) `reload()` ignoraba `!resLiq.ok` → ante fallo de `liquidacion_get` mostraba el empty-state "Todavía no hay
  conceptos" (engañoso). (c) el panel de caja mostraba "sin foto (se cerró antes de activar esta función)" también
  en una rendición en `borrador`/reabierta, que NUNCA se cerró.
- **Fix:** gate de "Pagar" `estado∈{cerrada,pagada_parcial}`; `reload()` toastea el error de carga; copy del
  snapshot condicionada por estado (`borrador` → "se congela al cerrar").
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · `RendicionLiquidacion.tsx` + `RendicionCajaPanel.tsx`.

### E-GG-389 · Linkeo de egresos ofrecía/aceptaba egresos operativos (footgun de mal-imputación) — hardening §6 de F2C
- **Síntoma (auditoría §6 F2C, Agente B #11):** `partner_rendicion_egresos_vinculables` y el guard de
  `partner_rendicion_linkear_pago_existente` sólo excluían `origen='reversion'`. Un egreso OPERATIVO que
  viviera en la caja del partner con `partner_id_atribucion=NULL` (`pago_egreso`, `facturacion`,
  `derivacion_gestoria`) aparecía como "vinculable" → un gerente podía imputarlo por error como pago de
  liquidación. NO corrompe el devengado (verificado: el devengado no lee `rendicion_id`), pero infla
  `total_pagado`/estado de la rendición hasta desvincular.
- **Causa raíz:** el filtro se diseñó como deny-list mínima (`<>'reversion'`), no como allow-list del
  origen legítimo.
- **Fix (mig 0823, fail-closed):** allow-list `origen='manual'` — el único origen de un egreso de
  liquidación cargado a mano. Los pagos creados por el propio flujo (`origen='liquidacion_partner'`) ya
  salían por `rendicion_id IS NULL`; un reintegro pagado como transferencia es `tipo='transferencia_out'`
  (ya excluido por `tipo='egreso'`) → cero caso legítimo perdido. Verificado en vivo: viejo filtro vs nuevo
  dan 0 vinculables para FunPlata (los 3 ya linkeados) y 0 operativos actuales bloqueados (hardening
  forward-looking, sin regresión). Sin cambio de firma → R16 0 overloads.
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · mig 0823.

### E-GG-390 · Panel de liquidación: carga fallida mostraba empty-state engañoso + spinner colgable
- **Síntoma (auditoría §6 F2C, Agente C #4a/#4b):** (a) si `partner_rendicion_liquidacion_get` fallaba, `liq`
  quedaba `null` → el panel mostraba el empty-state "Todavía no hay conceptos · Generar conceptos sugeridos"
  (invitando a sembrar sobre una rendición cuyos conceptos no se pudieron leer). (b) el `reload()` hacía
  `await Promise.all([...])` sin try/catch; un rechazo a nivel fetch (red/timeout) lanzaba y dejaba
  `loading` colgado (spinner infinito).
- **Fix (frontend):** estado `loadError`; `reload()` envuelto en try/catch/finally (finally siempre
  `setLoading(false)`); branch de error dedicado en el render (ícono + "No se pudo cargar… Reintentar") que
  reemplaza al empty-state cuando `loadError && !liq`. La capa API ya devolvía `fail` ante `{error}` (el
  gap era sólo el rechazo fetch-level + el render).
- **Fecha / módulo:** 2026-12-31 · DGG-295 F2C · `RendicionLiquidacion.tsx`.

### GAP (flaggeado, NO fixeado in-chunk) · DGG-295 F2C — dos hallazgos §6 fuera de scope
- **B#10 · KPI global `egreso_pagado_periodo` suma retiros de utilidad/reintegros como egreso del período.**
  `SUM(monto) FROM movimientos WHERE tipo='egreso' AND estado<>'anulado' AND revertido_at IS NULL AND
  fecha>=p_desde` (RPC del dashboard global, `0808_coherencia_lectores.sql:405`, pre-existente). **NO es el
  devengado del partner** (el invariante central se mantiene); los 3 egresos de FunPlata son `origen='manual'`
  y ya contaban antes de F2C. A futuro los pagos de liquidación creados por `registrar_pago` llevan
  `origen='liquidacion_partner'` → serían filtrables. **Decisión de PRODUCTO para Pablo** (¿las distribuciones
  de utilidad cuentan como egreso operativo del período, o son cash-out "neutro"?). No se fixea unilateral
  (cambiar la semántica de un KPI contable global sin su criterio sería arriesgado). Flaggeado como task.
- **A#10 · `egresos_vinculables` no ofrece egresos previos a `periodo_desde`** (cota `fecha>=periodo_desde`,
  sin cota superior). Decisión de scope deliberada (los pagos de liquidación suelen ser post-cierre; funciona
  para FunPlata = retiros del 30-dic). Si Pablo quiere cubrir adelantos previos al período, ampliar la ventana.
  No bloqueante, documentado en el comentario de la mig 0822.

## E-GG-391 · Semilla de reembolso con modelo equivocado → rendición mal etiquetada "pagada" + fan-out de `pagada_parcial`
- **Síntoma:** la rendición de FundPlata (`861fd55c`) figuraba **`pagada`** con pendiente $0, pero
  la caja bancaria del partner tenía **$4.513.688,46 sin distribuir**. Pablo lo detectó: "esa
  rendición no está pagada, está pagada parcialmente". El concepto "Reintegro" se había cargado a
  $5.000.000 (un *"pago a cuenta"*) cuando el reembolso real a GG era **$9.513.688,46**.
- **Causa raíz (dos capas):**
  1. **Modelo de semilla equivocado para esta alianza.** `partner_rendicion_conceptos_seed` (0821)
     sugería `reintegro_gg = cost_brutos − cost_atrib`, que asume que el partner financió su 50% de
     los costos. FALSO en la JV GG↔FundPlata: FundPlata sólo aporta la habilitación del certificado
     y **GG costea TODO**. Toda la facturación entra a la caja del partner; al cerrar, esa caja debe
     quedar en $0 = utilidad 50/50 + **devolución a GG de los costos que GG financió**. El reembolso
     correcto = `saldo_caja_snapshot − util_partner − util_gg`. Como el seed sugería mal, JL corrigió
     a mano a un parcial ($5M) y el estado quedó "pagada" (recompute compara pagado vs conceptos, no
     "¿la caja quedó en $0?").
  2. **Fan-out de `pagada_parcial` (barrido §6 2-bis a).** Al corregir 861 a `pagada_parcial`
     (estado introducido en 0821), varios lectores PRE-EXISTENTES enumeraban los estados como
     `('cerrada','pagada')` y **omitían `pagada_parcial`** → el bloque "Resumen en totales (100%)"
     (¡el que motivó DGG-295!) se **auto-ocultaba** en portal y gerencia, y el aviso de anulación
     de comprobante no disparaba para paquetes en liquidación parcial. Regresión silenciosa que
     cualquier rendición dispararía al registrar su 1er pago parcial.
- **Fix (migs 0824 + 0825):** (a) semilla corregida al modelo caja-cero (`snapshot − utilidades`,
  fallback `cost_br−cost_atr` si no hay caja) + rótulos que distinguen **devolución de capital**
  (reembolso, no es ganancia) de **utilidad** (ganancia 50/50); (b) corrección del 861 (reembolso
  $9.513.688,46 → `pagada_parcial`, pendiente = $4.513.688,46 = saldo de caja; snapshot backfill
  $22.568.000); (c) `partner_rendicion_cierre_check` = invariante "la caja debería proyectar $0"
  (CHECK informativo, no candado — decisión de Pablo); (d) fan-out: `PartnerDetailPage` +
  `PartnerPortalPage` + `anular_comprobante_preview` ahora incluyen `pagada_parcial`; el portal
  mapea el estado con `RENDICION_ESTADO_LABEL/_BADGE` (antes mostraba "Pagada_parcial"/"Cancelada"
  crudos); dead-code `marcarRendicionPagada` (0 callers, salteaba el recompute) retirado.
- **Prevención:** semilla de liquidación basada en CAJA, no en devengado; al agregar un estado a una
  máquina de estados, `grep` TODOS los lectores que enumeran estados (regla §6 2-bis a) antes de
  cerrar. El devengado NO se tocó (invariante duro verificado e2e: atribuciones/neto/sábana intactos).
- **Fecha / módulo:** 2026-12-31 · partners / liquidación de rendición (DGG-295 Fase 1).

## E-GG-392 · `REVOKE EXECUTE … FROM PUBLIC` NO quita el acceso de `anon` en Supabase + faltaba el tope de sobre-pago del concepto
- **Síntoma (2 cosas, mismo chunk DGG-295 Fase 2):**
  1. La §6 destapó que las RPCs de liquidación (`partner_rendicion_registrar_pago`, `linkear_pago_existente`
     y el resto del módulo) **no topaban el pago contra el pendiente del concepto** → se podía registrar o
     vincular un pago por MÁS que el pendiente → `pagado > monto`, caja del partner en negativo y estado
     'pagada' espurio (rompe consistencia contable). `concepto_upsert` ya impedía BAJAR un concepto bajo lo
     pagado, pero faltaba el tope simétrico del lado del pago.
  2. Al limpiar el grant `anon EXECUTE` (R6) se descubrió que el **REVOKE de Fase 1 (mig 0825) fue inefectivo**:
     se hizo `REVOKE … FROM PUBLIC`, pero `cierre_check`/`conceptos_seed` SEGUÍAN con `anon_exec=true`.
- **Causa raíz:**
  1. Guardrail faltante: ninguna de las dos RPC de pago comparaba `p_monto` (o el monto del egreso a vincular)
     contra `concepto.monto − pagado_activo`.
  2. **Supabase otorga `EXECUTE` a `anon` de forma EXPLÍCITA** (bootstrap `GRANT EXECUTE ON ALL FUNCTIONS IN
     SCHEMA public TO anon, authenticated` + `ALTER DEFAULT PRIVILEGES`), no sólo heredado de `PUBLIC`. Por eso
     `REVOKE … FROM PUBLIC` no toca el grant propio de `anon`. El REVOKE correcto es **`FROM anon`** (y PUBLIC
     por las dudas). (No era explotable: el gate `private.is_staff()` corta a anon con 42501 — pero contradecía R6.)
- **Fix (migs 0826 + 0827):** (0826) tope `p_monto > (concepto.monto − pagado_activo) + 0.005 → RAISE 22023`
  en `registrar_pago` y `linkear_pago_existente` (CREATE OR REPLACE, misma firma, gate is_staff intacto) +
  espejo UI en `RendicionLiquidacion.tsx` (PagoModal deshabilita "Registrar pago" + avisa; VincularModal
  bloquea "Vincular" + avisa). (0827) `REVOKE EXECUTE … FROM anon, PUBLIC` en las 10 RPC del módulo de
  liquidación que aún lo tenían (completa el barrido + corrige las 2 de Fase 1); `authenticated` conservado
  (gerencia y portal partner son `authenticated`).
- **Prevención:** para quitar acceso de `anon`/`authenticated` en Supabase, `REVOKE FROM <rol>` explícito —
  `FROM PUBLIC` NO alcanza. Al agregar un pago a un total (concepto/factura), topar siempre contra el
  pendiente del lado del pago, no sólo validar que el total no baje del lado del concepto. **Nota de epsilon
  (intencional, documentada en DECISIONES):** el tope usa epsilon por-concepto (0.005) mientras `recompute_estado`
  usa epsilon agregado por-rendición; la asimetría es ≤½ cent por pago, no produce 'pagada' espuria ni impide
  cerrar — se deja así.
- **Verificación:** build limpio · R16 (0 overloads) · R18 e2e real (sobre-pago bloqueado 22023 · pago exacto
  → 'pagada' · devengado intacto · rollback) · §6 3 agentes REVISAR (SQL correcto / 0-regresión / UI sin
  divergencia) · 0 `anon EXECUTE` residual en el módulo.
- **Fecha / módulo:** 2026-12-31 · partners / liquidación de rendición (DGG-295 Fase 2).

## E-GG-393 · Resumen de cuenta del partner "por ejercicio" (DGG-295 Fase 3) — near-miss de §6: agrupar sobre datos filtrados rompía "Neto = Saldo − Arrastre"
- **Qué es:** Fase 3 agrega, de forma 100% ADITIVA y frontend-only (SIN tocar la RPC sagrada
  `partner_sabana` ni el devengado), una vista opcional "Por ejercicio" en el componente
  COMPARTIDO gerencia↔portal `SabanaPartner.tsx`: agrupa el extracto por período de rendición
  (helper puro `lib/sabanaEjercicios.ts` → `buildEjercicios`), con subtotales ingresos/egresos/neto
  + arrastre colapsable y "período en curso" arriba. Pablo eligió explícito la opción A (aditiva:
  no cambia la vista cronológica default, se suma como toggle). Toggle default = Cronológica.
- **Near-miss detectado en §6 (C#14), fixeado ANTES de shippear:** la vista agrupada usaba las
  MISMAS líneas en memoria, incluido el filtro de fechas `desde/hasta`. Como `partner_sabana`
  corre la window del saldo corrido ANTES del `WHERE fecha BETWEEN` (verificado en la RPC), el
  `saldo_participacion` de cada fila es el saldo GLOBAL aun con filtro — pero si el filtro oculta
  filas a mitad de un período, el bucket queda PARCIAL: `Neto` (suma de las filas visibles) deja
  de coincidir con `saldoFinal − saldoInicial` (que salta sobre lo oculto) → el header mostraría
  "Neto X · Arrastre A → Saldo B" con B ≠ A+X (incoherencia contable visible).
- **Fix:** la vista "Por ejercicio" es de HISTORIA COMPLETA → se habilita sólo SIN filtro de
  fechas (`puedeAgrupar += !desde && !hasta`); con filtro activo el toggle desaparece y queda la
  cronológica. Conceptualmente correcto (agrupar por ejercicio ⊥ zoom ad-hoc por rango).
- **Otros hallazgos §6 saldados in-chunk:** (A#12/#13) a11y — el header colapsable pasó a ser un
  `<button>` real con `aria-expanded` + foco visible (teclado), y el toggle lleva `aria-pressed`
  (lo pide la skill UI: AA + navegación por teclado); (C#16) fallback defensivo de label/badge si
  llegara un estado fuera del enum (antes "undefined"); (B#7) comentario "exacto" → "coincide al
  centavo" (la igualdad es a 2 decimales vía `fmtMoneda`, no bit-a-bit IEEE754).
- **Decisión intencional documentada (DUDA #6, las 3 auditorías):** el bucketing asigna por cota
  SUPERIOR (`hasta ≥ fecha`), ignorando `desde` a propósito → una línea anterior al 1er período
  cae en él (apertura) y una en un hueco entre períodos cae en el siguiente, sin huérfanos. La
  **aritmética CIERRA EXACTO** en todos los casos (orden global ASC por fecha + índice de bucket
  monótono ⇒ tramos contiguos del saldo corrido; probado e2e con datos de borde). Lo único laxo es
  la ETIQUETA del período en esos bordes, que no se dispara con rendiciones consecutivas (FunPlata
  arranca 2026-07-01).
- **Verificación:** build limpio + `tsc` exit 0 · EJERCITAR e2e del helper (partición exacta, sin
  drop/dup; Σingresos/Σegresos/Σnetos == KPIs all-time; arrastre continuo; neto==fin−ini; bordes
  vacíos) · 3 agentes §6 REVISAR verdes (no-regresión byte-idéntica de la cronológica vía git diff /
  correctness sin GAP / portal-parity + fetch no-fatal). Sin migración (reversible).
- **Fecha / módulo:** 2026-12-31 · partners / resumen de cuenta del partner (DGG-295 Fase 3).
