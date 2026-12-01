import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Input } from '@/components/common';
import { toast } from '@/lib/toast';
import { foldText } from '@/lib/searchText';
import { humanizeError } from '@/lib/errors';
import { crearProveedorFrecuente, type ProveedorFrecuenteRow } from '@/services/api/finanzas';

interface Props {
  value: ProveedorFrecuenteRow | null;
  onChange: (p: ProveedorFrecuenteRow | null) => void;
  proveedores: ProveedorFrecuenteRow[];
  /** Se invoca al crear uno nuevo, para que el padre lo agregue a su lista en memoria. */
  onCreated?: (p: ProveedorFrecuenteRow) => void;
  placeholder?: string;
}

// DGG-251 (unificación 01-12) · Combobox ÚNICO de "proveedor frecuente":
// buscar + elegir del catálogo + "Agregar «X»" para dar de alta en el acto.
// Compartido por la caja (NuevoMovimientoModal) y la obligación
// (NuevaObligacionModal) para que las dos superficies NO vuelvan a divergir
// (Pablo marcó que la obligación no mostraba el "Agregar «X»" que sí tiene la caja).
// El alta usa crearProveedorFrecuente (idempotente: ante nombre existente devuelve
// el existente sin duplicar, gracias al índice único case/trim-insensitive).
export function ProveedorFrecuenteCombobox({
  value,
  onChange,
  proveedores,
  onCreated,
  placeholder = 'Buscar o elegir proveedor…',
}: Props) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  const filtrados = search.trim()
    ? proveedores.filter((p) => foldText(p.nombre).includes(foldText(search)))
    : proveedores;
  const matchExacto = proveedores.some((p) => foldText(p.nombre) === foldText(search));

  async function onAgregar() {
    const nombre = search.trim();
    if (!nombre || creating) return;
    setCreating(true);
    const r = await crearProveedorFrecuente(nombre);
    setCreating(false);
    if (!r.ok) {
      toast.error('No pudimos agregar el proveedor', { description: humanizeError(r.error) });
      return;
    }
    onCreated?.(r.data);
    onChange(r.data);
    setSearch('');
    setOpen(false);
  }

  if (value) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-brand-cyan/30 bg-brand-cyan/5 p-2 text-sm">
        <span className="flex-1 text-brand-ink">{value.nombre}</span>
        <button
          type="button"
          onClick={() => { onChange(null); setSearch(''); }}
          className="text-xs text-brand-muted hover:text-brand-ink"
        >
          Quitar
        </button>
      </div>
    );
  }

  return (
    <div className="relative">
      <Input
        value={search}
        onChange={(e) => { setSearch(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder={placeholder}
      />
      {open && (
        <ul className="absolute z-20 mt-1 max-h-44 w-full overflow-auto rounded-lg border border-slate-200 bg-white shadow-lg">
          {filtrados.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { onChange(p); setSearch(''); setOpen(false); }}
                className="block w-full px-3 py-1.5 text-left text-sm hover:bg-slate-50"
              >
                {p.nombre}
              </button>
            </li>
          ))}
          {filtrados.length === 0 && !search.trim() && (
            <li className="px-3 py-1.5 text-sm text-brand-muted">Sin proveedores cargados</li>
          )}
          {search.trim() !== '' && !matchExacto && (
            <li className="border-t border-slate-100">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void onAgregar()}
                disabled={creating}
                className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-sm font-medium text-brand-cyan hover:bg-brand-cyan/5 disabled:opacity-50"
              >
                <Plus size={13} /> Agregar «{search.trim()}»
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
