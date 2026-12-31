// ============================================================================
// reportPdf — DGG-26
//
// Genera PDFs con branding Gestión Global desde cualquier tabla/lista.
// Patrón: monta <ReportPdfTemplate> offscreen, espera fuentes+imágenes,
// captura con html2canvas y arma PDF multi-página con jsPDF.
// Capitaliza la estrategia probada en certificados Campus (DGG-13).
// ============================================================================

import { createRoot } from 'react-dom/client';
import { createElement } from 'react';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import type { ReactNode } from 'react';
import {
  ReportPdfTemplate,
  REPORT_W,
  type ReportColumn,
  type ReportKpi,
} from '@/components/reports/ReportPdfTemplate';

const ROWS_PER_PAGE = 28; // ajustado a la altura A4 vertical menos header/kpis/footer

export interface GenerateReportPdfInput<T> {
  filename: string;
  titulo: string;
  subtitulo?: string;
  filtros?: Array<{ label: string; value: string }>;
  kpis?: ReportKpi[];
  /** DGG-250 · bloque libre (paneles/gráficos) en la primera página, entre KPIs y tabla. */
  headerExtra?: ReactNode;
  /** Filas en la primera página (default = ROWS_PER_PAGE). Bajalo si hay headerExtra alto. */
  firstPageRows?: number;
  /**
   * DGG-295 · páginas-resumen DEDICADAS antes del detalle. Cada nodo = una página A4
   * propia (sin tabla), para resúmenes altos que no entran junto a la tabla ni en una
   * sola página (A4 es `overflow:hidden`). Los KPIs van sólo en la primera página-resumen.
   * El detalle (`rows`) arranca después, paginado normal (28/pág). Si se pasa (no vacío),
   * `firstPageRows` y `headerExtra` se ignoran. Aditivo: los demás reportes no lo usan.
   */
  summaryPages?: ReactNode[];
  /**
   * DGG-295 · en qué página-resumen va el KPI strip (default 0 = la primera).
   * Útil cuando los KPIs pertenecen conceptualmente a una página-resumen distinta
   * de la primera (ej. la primera muestra los totales 100% y los KPIs son al 50%).
   */
  summaryKpisPageIndex?: number;
  /**
   * DGG-295 · filas de detalle por página (default 28). Bajalo cuando el detalle
   * tiene celdas multilínea (altura variable) que recortarían contra el borde A4
   * `overflow:hidden` (E-GG-380). Sólo aplica cuando se usan `summaryPages`.
   */
  rowsPerPage?: number;
  columns: ReportColumn<T>[];
  rows: T[];
}

interface PlannedPage {
  kpis: ReportKpi[];
  headerExtra: ReactNode;
  isSummary: boolean;
  rows: unknown[];
}

async function esperarRecursos(node: HTMLElement): Promise<void> {
  try {
    if (document.fonts?.ready) await document.fonts.ready;
  } catch {/* noop */}
  const imgs = Array.from(node.querySelectorAll('img'));
  await Promise.all(
    imgs.map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            img.onload = () => resolve();
            img.onerror = () => resolve();
          }),
    ),
  );
  // micro-frame extra para que el layout asiente
  await new Promise((r) => requestAnimationFrame(() => r(null)));
}

export async function generateReportPdf<T>(
  input: GenerateReportPdfInput<T>,
): Promise<void> {
  const fechaGeneracion = new Date();
  const summaryPages = input.summaryPages ?? [];
  const plannedPages: PlannedPage[] = [];

  if (summaryPages.length > 0) {
    // DGG-295 · N páginas-resumen dedicadas (sin tabla) + detalle paginado.
    const kpisPage = input.summaryKpisPageIndex ?? 0;
    const rpp = input.rowsPerPage && input.rowsPerPage > 0 ? input.rowsPerPage : ROWS_PER_PAGE;
    summaryPages.forEach((node, i) => {
      plannedPages.push({
        kpis: i === kpisPage ? (input.kpis ?? []) : [],
        headerExtra: node,
        isSummary: true,
        rows: [],
      });
    });
    for (let start = 0; start < input.rows.length; start += rpp) {
      plannedPages.push({
        kpis: [],
        headerExtra: undefined,
        isSummary: false,
        rows: input.rows.slice(start, start + rpp),
      });
    }
  } else {
    // Comportamiento histórico: headerExtra + firstPageRows conviven con la tabla en la pág. 1.
    const firstPageRows = input.firstPageRows ?? ROWS_PER_PAGE;
    const restRows = Math.max(0, input.rows.length - firstPageRows);
    const detailPaginas = 1 + Math.ceil(restRows / ROWS_PER_PAGE);
    for (let p = 0; p < detailPaginas; p++) {
      const rows =
        p === 0
          ? input.rows.slice(0, firstPageRows)
          : input.rows.slice(
              firstPageRows + (p - 1) * ROWS_PER_PAGE,
              firstPageRows + (p - 1) * ROWS_PER_PAGE + ROWS_PER_PAGE,
            );
      plannedPages.push({
        kpis: p === 0 ? (input.kpis ?? []) : [],
        headerExtra: p === 0 ? input.headerExtra : undefined,
        isSummary: false,
        rows,
      });
    }
  }
  const totalPaginas = plannedPages.length;

  // Container offscreen
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.left = '-99999px';
  container.style.top = '0';
  container.style.width = `${REPORT_W}px`;
  container.style.zIndex = '-1';
  // DGG-136 · escape del tema gg-brand: los PDFs son INTOCABLES (identidad clásica siempre)
  container.setAttribute('data-gg-classic', '');
  document.body.appendChild(container);
  const root = createRoot(container);

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });
  const pageWidthMm = 210;
  const pageHeightMm = 297;

  try {
    for (let p = 0; p < totalPaginas; p++) {
      const page = plannedPages[p]!;

      root.render(
        createElement(ReportPdfTemplate, {
          titulo: input.titulo,
          subtitulo: input.subtitulo,
          filtros: input.filtros,
          kpis: page.kpis,
          headerExtra: page.headerExtra,
          isSummary: page.isSummary,
          columns: input.columns,
          rows: page.rows,
          pagina: p + 1,
          totalPaginas,
          fechaGeneracion,
        } as React.ComponentProps<typeof ReportPdfTemplate>),
      );

      // Esperar a que React monte
      await new Promise((r) => setTimeout(r, 60));
      const node = container.firstElementChild as HTMLElement;
      if (!node) throw new Error('No pude montar el template del reporte');
      await esperarRecursos(node);

      const canvas = await html2canvas(node, {
        scale: 2,
        backgroundColor: '#ffffff',
        useCORS: true,
        logging: false,
      });
      const img = canvas.toDataURL('image/png');

      if (p > 0) pdf.addPage();
      pdf.addImage(img, 'PNG', 0, 0, pageWidthMm, pageHeightMm, undefined, 'FAST');
    }

    pdf.save(input.filename.endsWith('.pdf') ? input.filename : `${input.filename}.pdf`);
  } finally {
    // Cleanup
    root.unmount();
    container.remove();
  }
}
