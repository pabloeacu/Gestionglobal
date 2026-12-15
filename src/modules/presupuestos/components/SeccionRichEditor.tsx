// SeccionRichEditor · editor de texto enriquecido MÍNIMO para las secciones del
// Presupuesto (DGG-282 · ronda 2 · pedido de Pablo). Formato acotado: negrita,
// itálica, subrayado, viñetas y colores institucionales para resaltar palabras
// clave. Output: HTML (lo consume el render del PDF vía sanitizeSeccionHtml).
//
// Reusa la infra TipTap ya presente en el repo (no reinventa); toolbar propia,
// compacta, pensada para el cuadro de sección (≠ el editor de artículos LexPH).

import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import TextStyle from '@tiptap/extension-text-style';
import ColorExt from '@tiptap/extension-color';
import Placeholder from '@tiptap/extension-placeholder';
import { Bold, Italic, Underline as UnderlineIcon, List, Eraser } from 'lucide-react';
import type { ReactNode } from 'react';

// Colores institucionales GG para resaltar (cian acción · petróleo acento · tinta).
const COLORES = [
  { hex: '#009eca', name: 'Cian' },
  { hex: '#159aa6', name: 'Petróleo' },
  { hex: '#0b1f33', name: 'Tinta' },
];

interface Props {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: number;
}

export function SeccionRichEditor({ value, onChange, placeholder, minHeight = 150 }: Props) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        codeBlock: false,
        code: false,
        horizontalRule: false,
        strike: false,
        orderedList: false,
      }),
      Underline,
      TextStyle,
      ColorExt,
      Placeholder.configure({
        placeholder: placeholder ?? 'Texto de la sección…',
        emptyEditorClass:
          'before:content-[attr(data-placeholder)] before:text-slate-400 before:float-left before:pointer-events-none before:h-0',
      }),
    ],
    content: value || '<p></p>',
    editorProps: {
      attributes: {
        class: 'gg-seccion-prose max-w-none px-3 py-2.5 focus:outline-none text-sm text-brand-ink leading-relaxed',
        style: `min-height:${minHeight}px`,
      },
    },
    onUpdate({ editor }) {
      onChange(editor.getHTML());
    },
  });

  if (!editor) {
    return (
      <div className="rounded-sm border border-slate-200 bg-white p-3 text-sm text-brand-muted" style={{ minHeight }}>
        Cargando editor…
      </div>
    );
  }

  return (
    <div className="rounded-sm border border-slate-200 bg-white focus-within:border-brand-cyan/50 focus-within:ring-2 focus-within:ring-brand-cyan/15">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-slate-100 bg-slate-50/80 px-1.5 py-1">
        <Btn active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()} label="Negrita"><Bold size={13} /></Btn>
        <Btn active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()} label="Itálica"><Italic size={13} /></Btn>
        <Btn active={editor.isActive('underline')} onClick={() => editor.chain().focus().toggleUnderline().run()} label="Subrayado"><UnderlineIcon size={13} /></Btn>
        <Sep />
        <Btn active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()} label="Viñetas"><List size={13} /></Btn>
        <Sep />
        <span className="flex items-center gap-1 pl-0.5">
          {COLORES.map((c) => (
            <button
              key={c.hex}
              type="button"
              title={`Resaltar en ${c.name}`}
              aria-label={`Resaltar en ${c.name}`}
              onClick={() => editor.chain().focus().setColor(c.hex).run()}
              className="h-4 w-4 rounded-sm ring-1 ring-black/10 transition hover:scale-110"
              style={{ background: c.hex }}
            />
          ))}
          <button
            type="button"
            title="Quitar color"
            aria-label="Quitar color"
            onClick={() => editor.chain().focus().unsetColor().run()}
            className="grid h-4 w-4 place-items-center rounded-sm ring-1 ring-slate-200 transition hover:bg-slate-100"
          >
            <Eraser size={10} className="text-slate-500" />
          </button>
        </span>
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}

function Btn(props: { active?: boolean; onClick: () => void; label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      title={props.label}
      aria-label={props.label}
      aria-pressed={props.active}
      className={`grid h-6 w-6 place-items-center rounded-sm text-brand-ink transition ${
        props.active ? 'bg-brand-cyan text-white shadow-sm' : 'hover:bg-white hover:shadow-sm'
      }`}
    >
      {props.children}
    </button>
  );
}

function Sep() {
  return <div className="mx-0.5 h-4 w-px bg-slate-200" />;
}
