-- 0816_dgg288_servicios_publicado.sql
-- GAP (b) de DGG-288 (E-GG-373): separar "ofrecido públicamente" del PRECIO.
--
-- Problema: hasta acá "despublicar" un servicio = vaciar `precio_publico` (NULL).
-- Pero el trigger BEFORE `_servicios_sync_precio_base` recomputa
--   precio_base = COALESCE(precio_publico, precio_cliente, precio_base, 0)
-- y el AFTER `_servicios_sync_tabulador_base` (DGG-288) propaga ese precio_base a
-- la regla base del tabulador. Entonces, al despublicar un servicio que tiene un
-- `precio_cliente` MENOR, el PRECIO FACTURADO bajaba en SILENCIO. `precio_publico`
-- estaba sobrecargado: era el precio público Y el flag de "se ofrece públicamente".
--
-- Fix (decisión de Pablo 2026-12-24): un flag explícito `publicado` controla la
-- oferta pública; el PRECIO se mantiene siempre y la FACTURACIÓN no cambia al
-- despublicar. `publicado` es ortogonal a los triggers de precio (no los toca).
--
-- Aditiva. No toca RLS/policies (columna sobre tabla ya con RLS). No necesita
-- GRANT nuevo (la columna hereda los grants de la tabla). No hay trigger que
-- escriba `publicado` (R17 n/a).

ALTER TABLE public.servicios
  ADD COLUMN IF NOT EXISTS publicado boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.servicios.publicado IS
  'Si el servicio se ofrece en los presupuestos (el catálogo público/landing se gobierna con `activo`, no con este flag). Ortogonal al precio: despublicar NO cambia precio_publico ni lo facturado (E-GG-373, DGG-288).';

-- Backfill preservando la semántica vigente: "ofrecido públicamente" ⟺ tenía
-- precio_publico. Al 2026-12-24 hay 0 servicios con precio_publico NULL, así que
-- todos quedan publicado=true; el UPDATE es correcto igual si en el futuro se
-- re-aplicara con filas en NULL.
UPDATE public.servicios
   SET publicado = (precio_publico IS NOT NULL)
 WHERE publicado IS DISTINCT FROM (precio_publico IS NOT NULL);
