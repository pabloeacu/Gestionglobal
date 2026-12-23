#!/usr/bin/env node
// marketing/instructivo-ddjj-2026/render.mjs
//
// Renderiza instructivo.html -> Instructivo-DDJJ-RPAC-2026-GestionGlobal.pdf (A4)
// con Puppeteer (mismo motor que marketing/instructivo-ddjj/render.mjs y la guía).
//
// Uso:   node marketing/instructivo-ddjj-2026/render.mjs
// Salida: marketing/instructivo-ddjj-2026/Instructivo-DDJJ-RPAC-2026-GestionGlobal.pdf
//
// Para publicar (reemplazar sin deploy): subir el PDF al bucket PÚBLICO
// `formulario-descargas` con upsert en el MISMO path:
//   formulario-descargas/ddjj/instructivo-ddjj-rpac-2026.pdf
// La lengüeta "2026" del portal apunta a su URL pública (cero código, cero deploy).
//
// Los logos (logo.png / logo-white.png) se copian de public/brand/ (gitignored):
//   cp public/brand/logo-h.png       marketing/instructivo-ddjj-2026/logo.png
//   cp public/brand/logo-h-white.png marketing/instructivo-ddjj-2026/logo-white.png

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.resolve(__dirname, '../../package.json'));
const puppeteer = require('puppeteer');

const HTML = 'file://' + path.join(__dirname, 'instructivo.html');
const OUT = path.join(__dirname, 'Instructivo-DDJJ-RPAC-2026-GestionGlobal.pdf');

const browser = await puppeteer.launch({
  headless: 'new',
  args: ['--no-sandbox', '--allow-file-access-from-files'],
});
const page = await browser.newPage();
await page.goto(HTML, { waitUntil: 'networkidle0' });
await page.evaluateHandle('document.fonts.ready');
await new Promise((r) => setTimeout(r, 400));
await page.pdf({
  path: OUT,
  format: 'A4',
  printBackground: true,
  preferCSSPageSize: true,
});
await browser.close();
console.log('OK ->', OUT);
