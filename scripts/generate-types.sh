#!/usr/bin/env bash
# Regenera src/types/database.ts desde el schema remoto de Supabase.
# Correr SIEMPRE después de aplicar una migración, antes de pushear
# (sino Vercel rompe el build) — doc 05 §5, regla 6.
#
# E-GG-326 (2026-12-07): la versión del CLI de supabase está PINEADA. Antes el
# script usaba `npx --yes supabase` (sin pin) → cada corrida bajaba el "latest" y
# el formato de salida driftaba respecto del database.ts committeado (un generador
# más nuevo tipa jsonb NOT NULL como `NonNullable<Json>` y emite las computed
# columns de PostgREST dentro del Row). Eso hacía que REGENERAR rompiera el build
# aunque prod estuviera verde. Con el pin, regenerar es determinista.
# Al subir de versión a propósito: bumpear SUPABASE_CLI_VERSION, regenerar,
# reconciliar lo que rompa y dejar build verde (regla 6 / doc 05 §5).
set -euo pipefail

SUPABASE_CLI_VERSION="${SUPABASE_CLI_VERSION:-3.5.0}"

PROJECT_REF="${SUPABASE_PROJECT_REF:-}"
if [ -z "$PROJECT_REF" ]; then
  echo "Falta SUPABASE_PROJECT_REF. Ejemplo:"
  echo "  SUPABASE_PROJECT_REF=xxxx bash scripts/generate-types.sh"
  exit 1
fi

npx --yes "supabase@${SUPABASE_CLI_VERSION}" gen types typescript \
  --project-id "$PROJECT_REF" \
  --schema public \
  > src/types/database.ts

echo "OK · src/types/database.ts regenerado (supabase CLI ${SUPABASE_CLI_VERSION})"
