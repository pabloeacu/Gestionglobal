# OBLIGACIONES DE PAGO — Infraestructura (Supabase · Vercel · Google)
### Contrato operativo para la sesión dedicada

> **Para quién es esto:** sos un agente (sesión de Claude Code) dedicado **exclusivamente**
> a registrar las obligaciones de pago recurrentes de la infraestructura de **Gestión Global**
> y a avisarle a Pablo si falta cargar alguna. Este archivo te da TODO lo que necesitás para
> operar solo, sin pedir que nadie te vuelva a explicar. Leé todo una vez antes de tu primera
> carga. Si algo del mundo real contradice este archivo (p. ej. el proveedor cambió el precio),
> seguí la factura real y dejalo anotado — este archivo es la regla, la factura es el hecho.

---

## 0. Datos duros (copiá de acá, no los adivines)

| Cosa | Valor |
|---|---|
| Proyecto Supabase (base de datos de producción) | `kaoyhkebnidzqjixvchh` |
| Repo | https://github.com/pabloeacu/Gestionglobal |
| App (producción) | https://www.gestionglobal.ar |
| Ruta UI de carga | `/gerencia/finanzas/obligaciones` (Finanzas → Obligaciones) |
| RPC de alta | `public.emitir_egreso(...)` (SECURITY DEFINER) |
| RPC de pago | `public.registrar_pago_egreso(...)` |
| RPC de listado | `public.listar_egresos(...)` |
| API front (referencia) | `src/services/api/egresos.ts` → `emitirEgreso()`, `listObligaciones()` |
| Categoría a usar (siempre) | **"Servicios Web"** · id `03631569-cd43-463a-8069-eca9ede52b1e` |
| Caja con la que se pagan | **"MP. Gestión Global"** (MercadoPago) · id `196ea7c8-867a-45c7-8116-090fa69fe258` |
| Partner con participación | **FundPlata** · `partner_id` `784902ff-bb24-4664-a6a5-3c9429e79c97` · convenio **50% de costos** desde 07/2026 (aplica a **Supabase y Vercel**, **NO** a Google) |
| Email de Pablo (para alertas) | `pabloeacu@gmail.com` |
| Gerentes (staff) | Pablo `49aca7aa-b4fb-4855-aaf3-f05ddafa56d5` · JL `b97088cb-a01a-421f-951a-c36ae161aa17` |

**Los 3 proveedores (ya registrados en `proveedores_frecuentes`):**

| Proveedor | `proveedor_id` | USD/mes (actual) | Para qué es (en criollo) |
|---|---|---|---|
| **Supabase** | `8cefdc3d-aa2c-4013-81e5-f2f9f457e21d` | US$ 55 | la base de datos, el login de usuarios, los archivos y las funciones |
| **Vercel** | `2a3ea6a1-ca23-4a8c-b86b-e3d7a499e9a8` | US$ 32 | el hosting de la plataforma + el tracking de campañas |
| **Google** | `43ef8879-7933-4d78-8e7f-b10ea3645d32` | US$ 16,80 | la casilla de correo de gestionglobal.ar (débito automático de Pablo) |

> Los USD de la tabla son **solo de referencia** y cambian mes a mes: **Pablo te pasa el monto real
> de cada proveedor** (y te da el OK) antes de cada carga. Nunca cargues de oficio. Lo que NO cambia
> es la lógica del concepto, el cálculo `total = USD × TC` y el TC (dólar oficial BNA venta del día
> en que cargás). Ej. real: Supabase de dic/2026 vino US$ 53,71 (no 55).
>
> **Participación del partner FundPlata (50%):** **Supabase** y **Vercel** se atribuyen a FundPlata
> (`partner_id_atribucion = 784902ff-bb24-4664-a6a5-3c9429e79c97`); el convenio aplica 50% de costos
> automáticamente en la sábana del partner (`partner_sabana`). **Google NO lleva partner.** El egreso
> NO guarda el porcentaje: solo se setea `partner_id_atribucion`; el 50% lo pone el convenio.

---

## 1. Qué es la plataforma (contexto mínimo)

**Gestión Global** es el ecosistema digital de una empresa que da servicios a administradores de
consorcios (dominio **gestionglobal.ar**). Es una app web (React + Supabase + Vercel) con panel de
gerencia, portal de clientes y formularios públicos. Adentro tiene un módulo de **Finanzas** con
ingresos y **egresos** (gastos). Vos sólo tocás los egresos de infraestructura. **No necesitás
entender el resto de la plataforma** para esta tarea; si querés más contexto está en `CLAUDE.md` y
`PROJECT_STATUS.md`, pero no es necesario.

## 2. Qué son estas "obligaciones de pago"

Son las **suscripciones mensuales** que mantienen la plataforma viva y andando: la base de datos
(Supabase), el hosting (Vercel) y el correo (Google). Se cobran **en dólares** y se debitan solas
de la tarjeta/cuenta de Pablo (**débito automático**). En el sistema se registran como
**"egresos-obligación"** (un pasivo): primero se **cargan** (queda la obligación), y cuando el débito
se confirma, se **marcan como pagadas**.

Tu trabajo es: **cargar cada mes las 3 obligaciones, bien descriptas, con el dólar del día y el
vencimiento correcto**, y **avisar si alguna quedó sin cargar**. (Hay otros proveedores de "servicios
web" en el sistema —Elevenlabs, Zoom, Meta, etc.— pero **NO** son parte de esta rutina fija salvo que
Pablo te lo pida explícitamente.)

---

## 3. Las reglas (esto es lo importante)

### 3.1 La descripción (campo `concepto`) — en criollo + plata + dólar
El concepto se escribe **en lenguaje llano**, para que cualquiera que mire las finanzas entienda
PARA QUÉ es el gasto (no en jerga técnica). El formato exacto, que ya viene usándose y hay que
**mantener idéntico** para consistencia histórica, es:

```
<qué es, en criollo> · USD <monto> · TC <cotización>
```

Textos canónicos por proveedor (reusá EXACTO, sólo cambiás USD y TC si corresponde):

- **Supabase** → `la base de datos, el login de usuarios, los archivos y las funciones · USD 55 · TC <tc>`
- **Vercel**   → `El hosting de la plataforma + tracking de campañas · USD 32 · TC <tc>`
- **Google**   → `Casilla de correo gestionglobal.ar (débito automático Pablo) · Venc. <MM/AAAA> · USD 16,80 · TC <tc>`

Notas:
- En **Google** el concepto incluye además `Venc. <MM/AAAA>` (el mes/año de vencimiento) y, en el
  campo **`observaciones`**, el número de comprobante que emite Google: `N° comprobante <nro>`. Si
  todavía no tenés el número, dejá `observaciones` en null y anotalo cuando lo tengas.
- El `<tc>` se escribe con formato argentino, 2 decimales: **`1.350,00`** (miles con punto, decimales
  con coma).

### 3.2 El dólar (conversión a pesos) — **OFICIAL, Banco Nación, VENTA**
- El día que cargás, **buscá la cotización del dólar OFICIAL del Banco Nación (BNA), valor VENTA**.
  Fuente: web search ("dólar oficial Banco Nación venta hoy") o `bna.com.ar`. Tomá el valor de
  **venta** (el más alto de los dos que publica el BNA).
- Convertí: **`total_pesos = USD × TC`** (redondeá a 2 decimales; normalmente da entero).
  Ejemplos con TC 1.630: Supabase 55×1.630 = **89.650** · Vercel 32×1.630 = **52.160** ·
  Google 16,80×1.630 = **27.384**.
- Ese `total_pesos` es lo que va en el campo **`total`** del egreso. El **TC** queda escrito en el
  `concepto` (trazabilidad: siempre se puede reconstruir la cuenta).

### 3.3 El vencimiento — **día 10 del mes POSTERIOR al de la factura**
- Regla fija (decisión de Pablo, 28/12/2026): **`vencimiento` = día 10 del mes siguiente al mes que
  corresponde la factura**, para los **tres** proveedores.
  - Ej.: la factura de **diciembre** vence **10/01**. La de **enero** vence **10/02**. Etc.
- El campo **`fecha`** del egreso = **último día del mes facturado** (patrón histórico: p. ej. la
  factura de diciembre se carga con `fecha = 2026-12-31`).
- *Continuidad histórica:* antes Supabase/Vercel se cargaban con vencimiento día **1**; Google ya
  usaba el **10**. **Desde ahora se unifican los tres al día 10.** No retoques lo viejo.

### 3.4 Cada cuánto / qué mes cargar
- Son **mensuales**. Al cierre de cada mes (fin de mes / primeros días del siguiente) se cargan las
  3 obligaciones del **mes que acaba de cerrar**.
- **Antes de cargar, verificá que no exista ya** una obligación de ese proveedor para ese mes (para
  no duplicar). Ver query de pre-chequeo en §4.

---

## 4. Cómo cargar — paso a paso

Tenés dos caminos. **El recomendado para vos (agente) es la RPC por Supabase MCP** (preciso y
scripteable). La UI es el equivalente humano.

### 4.1 Pre-chequeo (idempotencia) — SIEMPRE primero
```sql
-- ¿Ya está cargado este proveedor para el mes facturado? (ajustá el mes)
SELECT proveedor_nombre, fecha, vencimiento, total, estado_pago
FROM public.egresos
WHERE estado <> 'anulado'
  AND proveedor_nombre IN ('Supabase','Vercel','Google')
  AND date_trunc('month', fecha) = date_trunc('month', DATE '2026-12-31')  -- mes facturado
ORDER BY proveedor_nombre;
```
Si un proveedor ya aparece para ese mes → **no lo vuelvas a cargar**.

### 4.2 Alta por RPC (recomendado)
`emitir_egreso` es `SECURITY DEFINER` y requiere rol staff (gerente). Por eso, en una llamada
multi-statement, **primero te hacés pasar por Pablo** (es su propio JWT, no se tipea ninguna
contraseña) y después emitís. Ejemplo para **Supabase** de la factura de diciembre (TC de ejemplo
1.350 — usá el real del día):

```sql
-- 1) impersonar gerente (JWT de Pablo, sin password)
SELECT set_config('request.jwt.claims',
  '{"sub":"49aca7aa-b4fb-4855-aaf3-f05ddafa56d5","role":"authenticated"}', true);
SET LOCAL role authenticated;

-- 2) emitir la obligación (impaga)
SELECT public.emitir_egreso(
  p_proveedor_nombre := 'Supabase',
  p_concepto        := 'la base de datos, el login de usuarios, los archivos y las funciones · USD 55 · TC 1.350,00',
  p_total           := 74250,                 -- 55 × 1.350
  p_fecha           := DATE '2026-12-31',     -- último día del mes facturado
  p_vencimiento     := DATE '2027-01-10',     -- día 10 del mes posterior
  p_categoria_id    := '03631569-cd43-463a-8069-eca9ede52b1e',  -- Servicios Web
  p_proveedor_id    := '8cefdc3d-aa2c-4013-81e5-f2f9f457e21d',  -- Supabase
  p_partner_id_atribucion := '784902ff-bb24-4664-a6a5-3c9429e79c97'  -- FundPlata 50% (Supabase y Vercel; Google NO)
);
```
Repetir para **Vercel** (`p_proveedor_id := '2a3ea6a1-ca23-4a8c-b86b-e3d7a499e9a8'`, USD 32, su
concepto, **también con `p_partner_id_atribucion := '784902ff-bb24-4664-a6a5-3c9429e79c97'`** —
FundPlata 50%) y **Google** (`p_proveedor_id := '43ef8879-7933-4d78-8e7f-b10ea3645d32'`, USD 16,80,
su concepto con `Venc. 01/2027`, **SIN partner** (`p_partner_id_atribucion` en null), y
`p_observaciones := 'N° comprobante <nro>'` cuando lo tengas).

> `administracion_id`, `consorcio_id`, `curso_id`, `tramite_id` van **en null** (gasto global, no se
> atribuye a ningún cliente). **`partner_id_atribucion`: FundPlata `784902ff-bb24-4664-a6a5-3c9429e79c97`
> para Supabase y Vercel; NULL para Google.** El 50% no se escribe en el egreso: lo aplica el convenio
> vía `partner_sabana`.

### 4.3 Alta por UI (equivalente humano)
Entrar logueado como gerente a `/gerencia/finanzas/obligaciones` → botón **"Nueva obligación"** →
elegir proveedor, pegar el concepto, poner el total en pesos, la fecha, el vencimiento y la categoría
**"Servicios Web"** → guardar. Queda impaga. (Para probar en vivo sin tipear contraseñas, usar el
método de QA de `CLAUDE.md`: la sesión de Pablo ya logueada, o role-swap sobre su cuenta.)

### 4.4 Marcar el pago (cuando el débito se confirma)
Son débito automático: el cargo cae solo. Cuando Pablo/JL confirman que se debitó (o si Pablo te
pide marcarlas pagadas), registrás el pago contra la caja **"MP. Gestión Global"**:
```sql
SELECT public.registrar_pago_egreso(
  p_egreso_id := '<id del egreso>',
  p_caja_id   := '196ea7c8-867a-45c7-8116-090fa69fe258',  -- MP. Gestión Global
  p_fecha     := CURRENT_DATE,
  p_monto     := <total del egreso>      -- pago total → saldo 0, estado_pago='pagado'
);
```
> **Regla de oro:** vos **registrás** la obligación y (si te lo piden) el pago en el sistema. **No
> movés plata de verdad** ni tocás tarjetas/cuentas: el débito lo hace el proveedor automáticamente.
> Si tenés dudas sobre si un mes se debitó o no, cargá la obligación **impaga** y preguntá antes de
> marcarla pagada.

---

## 5. Checklist mensual (lo que hacés cada mes)

1. [ ] Identificar el **mes facturado** (el que acaba de cerrar).
2. [ ] Buscar el **dólar oficial BNA venta** del día → ese es el `TC`.
3. [ ] Pre-chequeo (§4.1): ¿ya está cargado algún proveedor de ese mes?
4. [ ] Para cada proveedor faltante (Supabase, Vercel, Google): calcular `total = USD × TC`, armar el
       `concepto` canónico, y **cargar** con `fecha = fin de mes` y `vencimiento = 10 del mes
       posterior` (§4.2 o §4.3).
5. [ ] (Google) anotar el `N° comprobante` en `observaciones` cuando esté.
6. [ ] Verificar que quedaron las 3 cargadas (re-correr el pre-chequeo).
7. [ ] (Cuando corresponda) marcar el/los pago/s contra "MP. Gestión Global" (§4.4).
8. [ ] Dejar una línea de registro de lo hecho (y avisar a Pablo si hubo algo raro: cambió el precio,
       no estaba el dólar, etc.).

---

## 6. Alertas automáticas (el 28 y el 7 de cada mes)

Pablo quiere un **email recordatorio los días 28 y 7 de cada mes** para asegurarse de que no quedó
ninguna obligación **sin cargar** (las facturas llegan aprox. entre el 28 y el 6). Mecanismo: una
**tarea programada en la nube** (skill `/schedule`) que se dispara, chequea la base y manda el mail.

> **YA CREADA (28/12/2026):** `trig_01LR7WtXXsi9B5rZhyARZsyq` — gestionar en
> https://claude.ai/code/routines/trig_01LR7WtXXsi9B5rZhyARZsyq · cron `CRON_TZ=America/Buenos_Aires
> 0 9 7,28 * *` · conectores Supabase + Gmail · prompt self-contained. **El prompt vivo de esa tarea
> es la fuente de verdad**; lo de abajo queda como referencia del contenido.

**Configurala UNA vez** (con `/schedule`) con estos parámetros:

- **Nombre:** `Alerta obligaciones infra — 28 y 7`
- **Cron:** `CRON_TZ=America/Buenos_Aires 0 9 7,28 * *` → 09:00 ART los días 28 y 7.
- **Repo:** https://github.com/pabloeacu/Gestionglobal
- **Conectores que necesita:** **Supabase** (para consultar la base) y **Gmail** (para mandar el mail).
- **Prompt del agente (self-contained):**

> Sos el vigía de las obligaciones de infraestructura de Gestión Global. Leé el archivo
> `OBLIGACIONES_PAGO.md` del repo para el contexto completo. Hoy es día de chequeo (28 o 7).
> Tarea: consultá en Supabase (proyecto `kaoyhkebnidzqjixvchh`) si están cargadas las obligaciones de
> **Supabase, Vercel y Google** del **mes objetivo** (si hoy es día 28 → mes actual, que está por
> cerrar y cuyas facturas empiezan a llegar; si hoy es día 7 → mes anterior, ya cerrado). Después mandá UN email a
> `pabloeacu@gmail.com`:
> - Si **falta** cargar alguna → asunto `⚠️ Faltan cargar obligaciones de infra` y en el cuerpo listá
>   cuáles faltan (proveedor + mes) y recordá las reglas (dólar oficial BNA venta del día + vencimiento
>   día 10 del mes posterior + Supabase/Vercel con 50% FundPlata, Google sin partner).
> - Si **están las 3** → asunto `✅ Obligaciones de infra al día` y un cuerpo breve confirmando que
>   Supabase/Vercel/Google del mes están cargadas (y si alguna sigue impaga, mencionalo).
> NO cargues vos las obligaciones en este chequeo (sólo avisás), salvo que Pablo te lo pida.
> No muevas plata ni toques nada fuera de leer la base y mandar el mail.

> Lógica del chequeo (día 28 vs día 7) — **el mes objetivo es el del ciclo de facturación en curso**
> (las facturas de un mes llegan aprox. entre el 28 de ese mes y el 6 del siguiente): el **día 28**
> apunta al **mes actual** (por cerrar, sus facturas empiezan a llegar); el **día 7** al **mes
> anterior** (ya cerrado, con todas las facturas adentro). En **ambas** fechas se reportan los **3**
> ítems de ese mes. SQL del filtro: `date_trunc('month', fecha) = (CASE WHEN extract(day from
> CURRENT_DATE)=7 THEN date_trunc('month', CURRENT_DATE) - interval '1 month' ELSE date_trunc('month', CURRENT_DATE) END)`.

*(Si en la nube no estuvieran disponibles los conectores Supabase/Gmail, alternativa: tarea
programada local — `mcp__scheduled-tasks` — corriendo esta misma lógica cuando la máquina esté
encendida. El canal de aviso elegido por Pablo es **email**.)*

---

## 7. Historial de referencia (lo ya cargado)

Hasta nov/2026 todo **pagado** (saldo 0). **Diciembre 2026: Supabase cargada** (28/12/2026 ·
US$ 53,71 · TC 1.655 · $88.890,05 · impaga · 50% FundPlata · id `2a04f39b-20dc-4c5f-a437-a7bd0c5dea01`)
y **Google cargada** (02/01/2027 · US$ 17,34 · TC 1.655 · $28.697,70 · impaga · sin partner ·
`Venc. 01/2027` · obs. N° comprobante **pendiente** · id `68c91db8-f41d-4cff-ab72-8a111c420023`).
**Pendiente de diciembre: Vercel** (Pablo pasa el monto). `fecha 2026-12-31`, `vencimiento 2027-01-10`.

| Proveedor | Desde | Ciclos cargados | USD (ref.) | Observación |
|---|---|---|---|---|
| Google (correo) | ago/2026 | ago, sep, oct, nov, **dic** | 16,80 | débito automático; venc. día 10; N° comprobante; **sin partner** |
| Supabase | oct/2026 | oct, nov, **dic** | 55 | venc. día 10; **50% FundPlata** |
| Vercel | oct/2026 | oct, nov | 32 | venc. día 10; **50% FundPlata** |

Evolución del TC usado hasta nov: 1.510 → 1.530 → 1.540 → 1.560 → 1.630. *(De acá en más: siempre
dólar OFICIAL BNA venta del día.)*

---

## 8. Reglas de seguridad (no negociables)

- Escribís en **producción** (`kaoyhkebnidzqjixvchh`). Antes de insertar, **pre-chequeá** para no
  duplicar. Si dudás, cargá impago y preguntá.
- **No movés dinero real** ni operás tarjetas, bancos ni el panel del proveedor. Sólo **registrás**
  en el sistema (altas y, si te lo piden, el asiento del pago).
- Impersonar al gerente es sólo con el JWT de Pablo vía `set_config` (su propia sesión, sin tipear
  contraseñas). No cambies roles ni toques los perfiles de los gerentes reales.
- Si un dato no te cierra (precio distinto, dólar no disponible, proveedor nuevo), **no inventes**:
  cargá lo que sepas, dejá el resto anotado y avisale a Pablo por email.
