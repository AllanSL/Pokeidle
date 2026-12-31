import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

const MODULE_FILES = [
  'src/core/constants.js',
  'src/core/utils.js',
  'src/core/storage.js',
  'src/dom/readers.js',
  'src/dom/map-navigator.js',
  'src/modules/hunt-advisor.js',
  'src/modules/pokemon-rater.js',
  'src/modules/center-recovery.js',
  'src/modules/xp-grind.js',
  'src/modules/target-capture.js',
  'src/modules/team-trainer.js',
  'src/modules/duplicate-keeper.js',
  'src/modules/box-cleaner.js',
  'src/modules/pokemon-exporter.js',
  'src/modules/extras-qol.js',
  'src/ui/hud-styles.js',
  'src/ui/game-overlays.js',
  'src/ui/hud.js',
  'src/content-main.js',
];

function stripImportsAndExports(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+(async\s+function|function|const|let|class)\s+/gm, '$1 ')
    .replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, '');
}

fs.mkdirSync(distDir, { recursive: true });

const pageBridgeCode = fs.readFileSync(path.join(rootDir, 'src/bridge/page-bridge.js'), 'utf8');
const contentEarlyCode = fs.readFileSync(path.join(rootDir, 'src/bridge/content-early.js'), 'utf8');

fs.writeFileSync(path.join(distDir, 'page-bridge.js'), pageBridgeCode, 'utf8');
fs.writeFileSync(path.join(distDir, 'content-early.js'), contentEarlyCode, 'utf8');

const chunks = MODULE_FILES.map((rel) => {
  const fullPath = path.join(rootDir, rel);
  const raw = fs.readFileSync(fullPath, 'utf8');
  return `// --- ${rel} ---\n${stripImportsAndExports(raw).trim()}`;
});

const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
const extVersion = manifest.version || '1.0.0';

const banner = `/**
 * PokeIdle Companion — Grind & QoL v${extVersion}
 * Gerado automaticamente por src/build.mjs
 */`;

const iifeBody = `${banner}\n(() => {\n  'use strict';\n\n${chunks.join('\n\n')}\n})();\n`;
fs.writeFileSync(path.join(distDir, 'content.js'), iifeBody, 'utf8');

const userscriptHeader = `// ==UserScript==
// @name         PokeIdle Companion — Grind & QoL
// @namespace    https://pokeidle.io/
// @version      ${extVersion}
// @description  Cura automática no Centro Pokémon, retorno à hunt, otimizador de XP, captura por alvo e treino de equipe para pokeidle.io
// @match        https://pokeidle.io/app*
// @match        https://www.pokeidle.io/app*
// @run-at       document-start
// @grant        none
// ==/UserScript==
`;

const userscriptFull = `${userscriptHeader}\n${pageBridgeCode}\n\nwindow.addEventListener('DOMContentLoaded', () => {\n${iifeBody}\n}, { once: true });\n`;
fs.writeFileSync(path.join(distDir, 'pokeidle-companion.user.js'), userscriptFull, 'utf8');

console.log('Built dist/page-bridge.js, dist/content-early.js, dist/content.js, and dist/pokeidle-companion.user.js!');
