# Frontera entre sesiones · Generalista ↔ LexPH

> Capitalizado 2026-12-07. Hay **dos sesiones de IA** trabajando el repo en
> paralelo: una **generalista** (dueña de todo el ecosistema) y una **experta en
> LexPH** (subsistema editorial). Este doc fija **sólo la frontera**: quién posee
> qué y cómo se coordina en los carriles compartidos. **NO duplica CLAUDE.md** —
> las 20 reglas, las premisas de cierre, la §6 (doble auditoría) y el método de
> QA (role-swap) siguen siendo los de `CLAUDE.md` + memorias para AMBAS sesiones.
> Es una propuesta de la sesión LexPH, depurada y ratificada por la generalista;
> la sesión LexPH debería espejar su mitad.

## Dueños
- **LexPH (sesión experta):** `src/modules/lexph/**`, `src/services/api/lexph.ts`,
  tablas `lexph_*`, RPCs `lexph_*`, plantillas de email `lexph-*`, portadas
  `public/lexph-covers/`, y el negocio editorial (ediciones quincenales,
  artículos, suscriptores/audiencia, opt-in y bajas del newsletter, brand kit,
  rol Director Editorial).
- **Generalista:** **todo lo demás**, incluida la **infraestructura de correo/SES**
  (el "caño" por el que viaja también el newsletter). La generalista es la DUEÑA
  del caño; LexPH es **stakeholder**.

## Carriles compartidos (el caño) — dueño: generalista · LexPH = stakeholder
`supabase/functions/dispatch-emails` (money-critical; drift R7), `email_queue`,
`sent_emails`, `email_suppression` (supresión GLOBAL = baja unificada, DGG-256),
`email_throttle`, carril SES bulk (DGG-268) + sistema federal (DGG-270) + goteo +
warm-up/rampa (`ses_warmup_cap_hoy`, `config_global.ses_*`) + medición UTM.

**Protocolo:**
- **Leer / diagnosticar: libre** para cualquier sesión, siempre.
- **Mutar algo que cambie el COMPORTAMIENTO del envío** (throughput, ruteo,
  supresión, plantillas, rampa/override, freno) y que pueda afectar al newsletter
  → **avisar a la otra sesión ANTES de mergear/deployar** (mensaje entre sesiones
  o vía Pablo) y **dejarlo escrito en PROJECT_STATUS**.
- `dispatch-emails` / `dispatch-arca` **NO se redeployan money-critical a ciegas
  por MCP** (R7).
- Precedente (2026-12-07): la generalista cambió `ses_warmup_cap_override` que
  LexPH había fijado a propósito, sin leer PROJECT_STATUS primero. Esto es lo que
  este doc existe para evitar. Ver [[reference_ses_warmup_rampa]].

## Protocolo de numeración de migraciones (lo que YA se rompió)
Las dos sesiones comparten **una sola secuencia** `supabase/migrations/NNNN_*`.
Al 2026-12-07 ya hay **colisiones en prod**: `0760` (×2: `0760_rebotes_widget…`
gen + `0760_dgg262_newsletter_ses_rafaga_prioridad_vip` LexPH) y `0762` (×2:
`0762_dgg251_emitir_egreso…` gen + `0762_lexph_ultimo_envio_newsletter` LexPH, en
la rama `claude/interesting-kilby-45bb27`). Son colisiones de **número** (no de
archivo), inocuas en runtime (Supabase aplica por `version`=timestamp único) pero
rompen el orden mental y son peligro latente.
- Antes de crear una migración: tomar el **próximo número libre** mirando disco
  (`ls supabase/migrations/`, **todas las ramas**) **y** prod
  (`SELECT name FROM supabase_migrations.schema_migrations ORDER BY version DESC`).
  Al 2026-12-07 el próximo libre es **0766**.
- LexPH nombra sus migraciones con marca propia (`NNNN_lexph_*` o
  `NNNN_dgg###_lexph_*`) para que el dueño sea legible de un vistazo.
- Las colisiones 0760/0762 ya aplicadas: la reconciliación (si se renombra en la
  rama kilby antes de mergear) la decide **LexPH**; la generalista no toca esos
  archivos.

## Handoffs puntuales (transitorios → van en PROJECT_STATUS, no acá)
Al 2026-12-07: E-GG-324 (columna "Último envío" del CSV de suscriptores LexPH) lo
cierra LexPH (rama kilby; mig `0762_lexph_ultimo_envio_newsletter` aplicada en
prod; falta deploy + prueba en vivo).
