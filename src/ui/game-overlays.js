import { SEL } from '../core/constants.js';
import { ratePokemonStats, compareWithBoxBest, diagnosePokemon } from '../modules/pokemon-rater.js';
import { evaluateHuntForPokemon, getHuntCatchChances } from '../modules/hunt-advisor.js';

const INLINE_STYLE_ID = 'pih-inline-badges-style';
const BADGE_CLASS = 'pih-inline-badge';

let isMutating = false;
const overlayObservers = new Map(); // key -> { node, observer }

const INLINE_CSS = `
  .${BADGE_CLASS} {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin-left: 5px;
    padding: 1px 5px;
    border-radius: 4px;
    font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
    font-size: 10px;
    font-weight: 800;
    line-height: 1.25;
    letter-spacing: 0.2px;
    vertical-align: middle;
    white-space: nowrap;
    cursor: help;
  }
  .${BADGE_CLASS}.rank-splus { background: rgba(250, 204, 21, 0.25); color: #fde047; border: 1px solid rgba(250, 204, 21, 0.7); }
  .${BADGE_CLASS}.rank-s { background: rgba(168, 85, 247, 0.26); color: #e9d5ff; border: 1px solid rgba(168, 85, 247, 0.65); }
  .${BADGE_CLASS}.rank-a { background: rgba(34, 197, 94, 0.24); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.6); }
  .${BADGE_CLASS}.rank-b { background: rgba(56, 189, 248, 0.22); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.55); }
  .${BADGE_CLASS}.rank-c { background: rgba(251, 146, 60, 0.22); color: #fdba74; border: 1px solid rgba(251, 146, 60, 0.55); }
  .${BADGE_CLASS}.rank-d { background: rgba(239, 68, 68, 0.25); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.6); }
  .${BADGE_CLASS}.rank-mid { background: rgba(148, 163, 184, 0.2); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.4); }
  .${BADGE_CLASS}.box-tip { background: rgba(234, 179, 8, 0.24); color: #fef08a; border: 1px solid rgba(250, 204, 21, 0.65); font-size: 9.5px; }
  .${BADGE_CLASS}.mult-good { background: rgba(34, 197, 94, 0.24); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.6); }
  .${BADGE_CLASS}.mult-ok { background: rgba(148, 163, 184, 0.2); color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.45); }
  .${BADGE_CLASS}.mult-bad { background: rgba(239, 68, 68, 0.26); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.65); }
  .${BADGE_CLASS}.catch-strip {
    position: absolute;
    display: inline-flex;
    align-items: center;
    background: rgba(20, 14, 24, 0.88);
    color: #f1f5f9;
    border: 1px solid rgba(168, 130, 150, 0.45);
    border-radius: 8px;
    box-shadow: 0 3px 10px rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(4px);
    gap: 6px;
    margin-left: 0;
    padding: 4px 9px;
    font-size: 11px;
    font-weight: 700;
    line-height: 1.25;
    flex-wrap: wrap;
    max-width: calc(100% - 220px);
    pointer-events: auto;
  }
  .${BADGE_CLASS}.catch-strip .cb-mult {
    padding: 1px 5px;
    border-radius: 4px;
    font-size: 10.5px;
    font-weight: 800;
  }
  .${BADGE_CLASS}.catch-strip .cb-mult.mult-good { background: rgba(34, 197, 94, 0.24); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.6); }
  .${BADGE_CLASS}.catch-strip .cb-mult.mult-ok { background: rgba(148, 163, 184, 0.2); color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.45); }
  .${BADGE_CLASS}.catch-strip .cb-mult.mult-bad { background: rgba(239, 68, 68, 0.26); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.65); }
  .${BADGE_CLASS}.catch-strip .cb-sp { color: #fde68a; font-weight: 800; }
  .${BADGE_CLASS}.catch-strip .cb-poke { color: #fca5a5; }
  .${BADGE_CLASS}.catch-strip .cb-great { color: #7dd3fc; }
  .${BADGE_CLASS}.catch-strip .cb-super { color: #86efac; }
  .${BADGE_CLASS}.catch-strip .cb-ultra { color: #fde047; }
  .${BADGE_CLASS}.catch-strip .cb-beast { color: #e9d5ff; }
  .${BADGE_CLASS}.pih-box-corner {
    position: absolute;
    top: 6px;
    left: 6px;
    margin-left: 0;
    z-index: 4;
    pointer-events: auto;
    backdrop-filter: blur(3px);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.6);
    font-size: 10.5px;
    padding: 2px 6px;
  }
  .${BADGE_CLASS}.pih-box-corner-right {
    position: absolute;
    top: 6px;
    right: 6px;
    margin-left: 0;
    z-index: 4;
    pointer-events: auto;
    backdrop-filter: blur(3px);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.6);
    font-size: 10.5px;
    padding: 2px 6px;
  }
`;

function ensureInlineStyles(doc) {
  if (!doc || doc.getElementById(INLINE_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = INLINE_STYLE_ID;
  style.textContent = INLINE_CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

function disconnectOverlayObservers() {
  for (const entry of overlayObservers.values()) {
    try {
      entry.observer.disconnect();
    } catch {
      // ignore
    }
  }
  overlayObservers.clear();
}

function ensureObserverOn(key, node, onChange, opts = { childList: true, subtree: true }) {
  if (typeof MutationObserver !== 'function') return;
  const existing = overlayObservers.get(key);
  if (existing?.node === node) return;
  if (existing) {
    try {
      existing.observer.disconnect();
    } catch {
      // ignore
    }
    overlayObservers.delete(key);
  }
  if (!node) return;
  const observer = new MutationObserver(() => {
    if (isMutating) return;
    onChange();
  });
  observer.observe(node, opts);
  overlayObservers.set(key, { node, observer });
}

export function clearGameOverlays(doc) {
  disconnectOverlayObservers();
  if (!doc) return;
  isMutating = true;
  try {
    doc.querySelectorAll(`.${BADGE_CLASS}`).forEach((el) => el.remove());
    doc.getElementById(INLINE_STYLE_ID)?.remove();
    // 4) Selos de Rank dentro de modais abertos (Box / Depósito / Coleção / Mochila)
    syncBoxModalBadges(ctx, doc, reSync);
  } finally {
    isMutating = false;
  }
}

function buildTooltip(rated, boxTip, pk = null) {
  const lines = [];
  if (rated) {
    lines.push(`Rank ${rated.rank}${rated.nota != null ? ` · Nota oficial: ${rated.nota.toFixed(2).replace('.', ',')} (resumo geral)` : ''}`);
    const details = [];
    if (rated.potencia != null) details.push(`Potência: P${rated.potencia} (mais raro)`);
    if (rated.qualidade != null) details.push(`Qualidade: ${rated.qualidade.toFixed(2).replace('.', ',')} (mult. base)`);
    if (rated.ivTotal != null) details.push(`IVs: ${rated.ivTotal}/186 (${rated.ivPct}%)`);
    if (details.length) lines.push(details.join(' · '));
    if (rated.breakdown) {
      const b = rated.breakdown;
      lines.push(`Genes: HP ${b.hp} · Atk ${b.atk} · Def ${b.def} · SpA ${b.spAtk} · SpD ${b.spDef} · Spe ${b.speed}`);
    }
    const diag = pk ? diagnosePokemon(pk) : null;
    if (diag?.headline) lines.push(`Resumo: ${diag.headline}`);
    else if (rated.verdict) lines.push(rated.verdict);
  }
  if (boxTip?.text) lines.push(boxTip.text);
  return lines.join('\n');
}

function upsertBadge(doc, hostEl, slotKey, { text, cls, title }) {
  if (!hostEl) return;
  const sig = `${text}|${cls}|${title}`;
  let el = hostEl.querySelector(`.${BADGE_CLASS}[data-pih-slot="${slotKey}"]`);
  if (el && el.dataset.pihSig === sig) return;
  if (!el) {
    el = doc.createElement('span');
    el.dataset.pihSlot = slotKey;
    hostEl.appendChild(el);
  }
  el.className = `${BADGE_CLASS} ${cls}`;
  el.textContent = text;
  el.title = title;
  el.dataset.pihSig = sig;
}

function removeBadge(hostEl, slotKey) {
  if (!hostEl) return;
  hostEl.querySelector(`.${BADGE_CLASS}[data-pih-slot="${slotKey}"]`)?.remove();
}

function extractElementPokemonId(el) {
  if (!el || typeof el.getAttribute !== 'function') return '';
  return (
    el.getAttribute('data-id') ||
    el.getAttribute('data-pokemon-id') ||
    el.getAttribute('data-poke-id') ||
    el.getAttribute('data-pk-id') ||
    el.getAttribute('data-pid') ||
    ''
  );
}

function getPokeFromMeta(pokemonMeta, id) {
  const entry = pokemonMeta?.[String(id)];
  if (!Array.isArray(entry)) return null;
  return {
    id,
    iv: entry[0],
    potencia: entry[1],
    qualidade: entry[2],
    nota: entry[3],
    shiny: Boolean(entry[4]),
  };
}

function getSpacedText(el) {
  if (!el) return '';
  if (typeof el.innerText === 'string' && el.innerText.trim()) {
    return el.innerText.replace(/\s+/g, ' ').trim();
  }
  if (el.childNodes && el.childNodes.length > 0) {
    const parts = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        const t = String(node.nodeValue || '').trim();
        if (t) parts.push(t);
        return;
      }
      if (node.childNodes && node.childNodes.length > 0) {
        for (const ch of node.childNodes) walk(ch);
      } else {
        const t = String(node.textContent || '').trim();
        if (t) parts.push(t);
      }
    };
    walk(el);
    if (parts.length > 0) return parts.join(' ').replace(/\s+/g, ' ').trim();
  }
  return String(el.textContent || '').replace(/\s+/g, ' ').trim();
}

export function parseCardStatsFromText(rawText) {
  const txt = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!txt || txt.length > 420) return null;

  // Tolerante mesmo se spans adjacentes ficarem colados sem espaço (ex: "DepotP1IV 106Q 1,474N 2,449117")
  const nMatch = txt.match(/(?:^|[^A-Za-z])N\s*(\d+[.,]\d{1,3})/i);
  const ivMatch = txt.match(/(?:^|[^A-Za-z])IV\s*(\d{1,3})(?!\d)/i);
  const pMatch = txt.match(/(?:^|[^A-Z])P([1-5])(?!\d)/);
  const qMatch = txt.match(/(?:^|[^A-Za-z])Q\s*(\d+[.,]\d{1,3})/i);

  // Precisa ter pelo menos Nota + (IV ou Potência/Qualidade) para garantir que é um card de Pokémon
  if (!nMatch || (!ivMatch && !pMatch && !qMatch)) return null;

  const toNum = (m) => (m ? parseFloat(m[1].replace(',', '.')) : null);
  const nota = toNum(nMatch);
  const iv = ivMatch ? parseInt(ivMatch[1], 10) : null;
  const potencia = pMatch ? parseInt(pMatch[1], 10) : null;
  const qualidade = toNum(qMatch);

  if (!Number.isFinite(nota)) return null;
  return { iv, potencia, qualidade, nota };
}

function placeCornerBadge(doc, dom, el, rated, pk, { inlineHost = null, alignRight = false } = {}) {
  const tooltip = buildTooltip(rated, null, pk);
  // Em linhas horizontais baixas (ex: painel CAPTURAS), insere inline logo após o pill "N X,XXX" para nunca sobrepor P/IV!
  if (inlineHost) {
    upsertBadge(doc, inlineHost, 'box-rank', {
      text: `Rank ${rated.rank}`,
      cls: rated.tierClass,
      title: tooltip,
    });
    return;
  }
  try {
    const pos = dom.win?.getComputedStyle?.(el)?.position;
    if (!pos || pos === 'static') el.style.position = 'relative';
  } catch {
    // ignore
  }
  const posCls = alignRight ? 'pih-box-corner-right' : 'pih-box-corner';
  upsertBadge(doc, el, 'box-rank', {
    text: `Rank ${rated.rank}`,
    cls: `${rated.tierClass} ${posCls}`,
    title: tooltip,
  });
}

const NOTA_PILL_RE = /^N\s*\d+[.,]\d{1,3}$/i;

/**
 * Injeta selos de Rank (S+..D) em todos os cards/linhas de Pokémon visíveis em qualquer tela do jogo
 * (Market Comprar/Vender, Box, Depósito, Coleção, Mochila, Sacrifício, etc.).
 */
function syncBoxModalBadges(ctx, doc, reSync) {
  const { state, dom } = ctx;
  const pokemonMeta = state.bridge?.pokemonMeta || {};
  const badgedCards = new Set();

  const modalRoots = dom
    .$$('.modal-caixa, .modal, #bolsa-corpo, #modal-corpo, [role="dialog"]')
    .filter((el) => dom.isVisible(el));

  if (modalRoots[0]) {
    ensureObserverOn('box-modal', modalRoots[0], reSync, { childList: true, subtree: true });
  }

  // Pass 1: Cards identificados por data-id dentro de modais (acesso completo aos 6 IVs via ponte)
  const idSelector = '[data-id], [data-pokemon-id], [data-poke-id], [data-pk-id], [data-pid]';
  for (const root of modalRoots) {
    const candidates = dom.$$(idSelector, root);
    for (const el of candidates) {
      if (badgedCards.has(el)) continue;
      if (el.closest?.(`#${SEL.teamList.replace('#', '')}`)) continue;

      const rawId = extractElementPokemonId(el);
      if (!rawId) continue;
      const pk = getPokeFromMeta(pokemonMeta, rawId);
      if (!pk) continue;

      let parent = el.parentElement;
      let hasSameIdAncestor = false;
      while (parent && parent !== root) {
        if (extractElementPokemonId(parent) === rawId) {
          hasSameIdAncestor = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (hasSameIdAncestor) continue;

      const rated = ratePokemonStats(pk);
      if (!rated || rated.score == null) continue;

      badgedCards.add(el);
      const nameHost =
        dom.$('.pl-nome, .pk-nome, .poke-nome, .dp-nome, .col-nome, .card-nome, .nome', el) || null;
      const tooltip = buildTooltip(rated, null, pk);

      if (nameHost) {
        upsertBadge(doc, nameHost, 'box-rank', {
          text: rated.rank,
          cls: rated.tierClass,
          title: tooltip,
        });
      } else {
        placeCornerBadge(doc, dom, el, rated, pk);
      }
    }
  }

  // Pass 2: Localiza diretamente os pills "N X,XXX" visíveis em qualquer tela (Market Comprar/Vender, Box, Depósito, Coleção)
  // e sobe até o card individual MAIS INTERNO do Pokémon (nunca sobe para o grid/modal!).
  const uniqueScanRoots = [];
  const rawRoots = modalRoots.length > 0 ? modalRoots : doc.body ? [doc.body] : [];
  for (const r of rawRoots) {
    if (!rawRoots.some((other) => other !== r && typeof other.contains === 'function' && other.contains(r))) {
      uniqueScanRoots.push(r);
    }
  }
  let observedGrid = null;

  for (const root of uniqueScanRoots) {
    const allEls = dom.$$('span, div, b, small, p, li', root);
    const notaPills = [];
    for (const el of allEls) {
      if (el.children && el.children.length > 0) continue;
      const t = String(el.textContent || '').trim();
      if (t.length >= 4 && t.length <= 12 && NOTA_PILL_RE.test(t)) {
        if (el.closest?.('#pih-companion-root')) continue;
        if (el.closest?.(`#${SEL.teamList.replace('#', '')}`)) continue;
        if (dom.isVisible(el)) notaPills.push(el);
      }
    }

    if (notaPills.length === 0) continue;

    const countNotaInside = (ancestor) => {
      if (!ancestor || typeof ancestor.contains !== 'function') return 1;
      let c = 0;
      for (const pill of notaPills) {
        if (ancestor.contains(pill)) c++;
        if (c > 1) return c;
      }
      return c;
    };

    const isCardSized = (el) => {
      if (typeof el.getBoundingClientRect !== 'function') return true;
      const rect = el.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return true;
      return rect.width <= 460 && rect.height <= 460;
    };

    for (const pill of notaPills) {
      let cur = pill.parentElement;
      let fallbackCard = null;
      let chosenCard = null;
      let depth = 0;

      while (cur && cur !== root && cur !== doc.body && depth < 5) {
        if (countNotaInside(cur) > 1) {
          if (!observedGrid) observedGrid = cur;
          break;
        }
        if (!isCardSized(cur)) break;

        const parsed = parseCardStatsFromText(getSpacedText(cur));
        if (parsed) {
          if (!fallbackCard) fallbackCard = { el: cur, parsed };
          // Assim que encontrar o card mais interno que contém o sprite (<img>) ou botão de ação, PARA imediatamente!
          const hasMediaOrAction = Boolean(cur.querySelector?.('img, button'));
          if (hasMediaOrAction) {
            chosenCard = { el: cur, parsed };
            if (!observedGrid && cur.parentElement && cur.parentElement !== doc.body) {
              observedGrid = cur.parentElement;
            }
            break;
          }
        }
        cur = cur.parentElement;
        depth++;
      }

      const bestCard = chosenCard || fallbackCard;
      if (!bestCard || badgedCards.has(bestCard.el)) continue;
      if (bestCard.el.querySelector?.(`.${BADGE_CLASS}[data-pih-slot="box-rank"]`)) continue;

      const rated = ratePokemonStats(bestCard.parsed);
      if (!rated || rated.score == null) continue;
      badgedCards.add(bestCard.el);

      let isHorizontalRow = false;
      if (typeof bestCard.el.getBoundingClientRect === 'function') {
        const r = bestCard.el.getBoundingClientRect();
        if (r && r.height > 0 && r.height <= 115 && r.width > r.height * 1.8) {
          isHorizontalRow = true;
        }
      }
      const hasSpriteImg = Boolean(bestCard.el.querySelector?.('img'));
      let inlineHost = isHorizontalRow ? pill.parentElement : null;
      // No Mercado da Comunidade (bloco sem <img>), coloca inline logo ao lado de "Nv 100"
      // para NUNCA tampar nomes longos (ex: "Furious Magmar") nem tipos!
      if (!inlineHost && !hasSpriteImg) {
        const subEls = dom.$$('div, span, p, small', bestCard.el);
        const lvEl = subEls.find((el) => {
          if (el.children && el.children.length > 0) return false;
          return /^Nv\.?\s*[\d.,]+$/i.test(String(el.textContent || '').trim());
        });
        if (lvEl) {
          inlineHost = lvEl;
        } else if (pill.parentElement) {
          inlineHost = pill.parentElement;
        }
      }
      placeCornerBadge(doc, dom, bestCard.el, rated, bestCard.parsed, {
        inlineHost,
        alignRight: false,
      });
    }
  }

  if (observedGrid) {
    ensureObserverOn('stat-cards-grid', observedGrid, reSync, { childList: true, subtree: true });
  }
}

/**
 * Injeta e mantém estáveis (via MutationObserver síncrono antes do repaint) os selos de Rank (S+..D)
 * na barra da equipe (#time), no Pokémon ativo (#ativo-card), na Box/Coleção/Depósito e o multiplicador em #hud-hunt.
 */
export function syncGameOverlays(ctx) {
  const { config, state, dom } = ctx;
  const doc = dom.doc;
  if (!doc) return;

  if (config.extras?.showInlineBadges === false) {
    clearGameOverlays(doc);
    return;
  }

  if (isMutating) return;
  isMutating = true;

  try {
    ensureInlineStyles(doc);

    const timeContainer = dom.$(SEL.teamList);
    const activeCard = dom.$(SEL.ativoCard);
    const hudHuntEl = dom.$(SEL.hudHunt);

    // Liga MutationObservers para reinserir instantaneamente se o jogo redesenhar o HTML durante o combate (0 flicker!)
    const reSync = () => syncGameOverlays(ctx);
    ensureObserverOn('time', timeContainer, reSync);
    ensureObserverOn('ativo', activeCard, reSync);
    if (hudHuntEl) ensureObserverOn('hunt', hudHuntEl, reSync);
    if (doc.body) ensureObserverOn('body-modals', doc.body, reSync, { childList: true, subtree: false });

    const bridgeTeam = state.bridge?.teamDetails || [];
    const boxBestMap = state.bridge?.boxBestBySpecies || {};

    // 1) Selos de Rank na lista lateral da equipe do jogo (#time .poke-linha)
    const teamRows = dom.$$(`${SEL.teamList} ${SEL.teamRow}`);
    teamRows.forEach((row, idx) => {
      if (activeCard && (row === activeCard || row.contains?.(activeCard))) return;
      const rowId = row.getAttribute('data-id') || '';
      const detail =
        bridgeTeam.find((b) => rowId && String(b.id) === String(rowId)) ||
        bridgeTeam[idx] ||
        null;
      const host = dom.$(SEL.teamRowName, row) || dom.$(SEL.teamRowInfo, row) || row;

      if (!detail) {
        removeBadge(host, 'rank');
        removeBadge(host, 'box');
        return;
      }

      const rated = ratePokemonStats(detail);
      const boxTip =
        detail.speciesId != null
          ? compareWithBoxBest(detail, boxBestMap[String(detail.speciesId)])
          : null;

      if (rated && rated.score != null) {
        upsertBadge(doc, host, 'rank', {
          text: rated.rank,
          cls: rated.tierClass,
          title: buildTooltip(rated, boxTip),
        });
      } else {
        removeBadge(host, 'rank');
      }

      if (boxTip) {
        upsertBadge(doc, host, 'box', {
          text: '★Box',
          cls: 'box-tip',
          title: boxTip.text,
        });
      } else {
        removeBadge(host, 'box');
      }
    });

    // 2) Selo de Rank + IV% no card do Pokémon Ativo (#ativo-card .ativo-nome)
    if (activeCard) {
      const activeNameEl = dom.$(SEL.ativoNome, activeCard);
      const activeHost = activeNameEl || activeCard;
      // Remove eventual selo duplicado solto diretamente no rodapé de #ativo-card
      if (activeNameEl && activeCard.children) {
        for (const ch of [...activeCard.children]) {
          if (ch.dataset?.pihSlot === 'active-rank') ch.remove();
        }
      }
      const bridgeActiveId = state.bridge?.activeId;
      const activeRowId = dom.$(SEL.teamRowActive)?.getAttribute('data-id') || '';
      const activeCardId = activeCard.getAttribute?.('data-id') || '';
      const activeNameTxt = activeNameEl
        ? String(activeNameEl.textContent || '').replace(/Nv\s*\d+.*/i, '').replace(/★.*/, '').trim().toLowerCase()
        : '';
      const activeDetail =
        (bridgeActiveId != null && bridgeTeam.find((b) => String(b.id) === String(bridgeActiveId))) ||
        (activeCardId && bridgeTeam.find((b) => String(b.id) === String(activeCardId))) ||
        (activeRowId && bridgeTeam.find((b) => String(b.id) === String(activeRowId))) ||
        (activeNameTxt && bridgeTeam.find((b) => String(b.nome || '').toLowerCase() === activeNameTxt)) ||
        bridgeTeam[0] ||
        null;
      const rated = activeDetail ? ratePokemonStats(activeDetail) : null;
      if (rated && rated.score != null) {
        const ivTxt = rated.ivPct != null ? ` ${rated.ivPct}%` : '';
        const boxTip =
          activeDetail.speciesId != null
            ? compareWithBoxBest(activeDetail, boxBestMap[String(activeDetail.speciesId)])
            : null;
        upsertBadge(doc, activeHost, 'active-rank', {
          text: `${rated.rank}${ivTxt}`,
          cls: rated.tierClass,
          title: buildTooltip(rated, boxTip, activeDetail),
        });
      } else {
        removeBadge(activeHost, 'active-rank');
      }
    }

    // 3) Faixa flutuante ao lado de #hud-hunt (sobre o <canvas>!) com Multiplicador Elemental + Chances de Captura por Pokébola
    if (hudHuntEl && hudHuntEl.parentElement) {
      const parent = hudHuntEl.parentElement;
      // Remove eventual selo antigo separado
      removeBadge(parent, 'hunt-mult');

      const huntVisible = dom.isVisible(hudHuntEl);
      const currentSlug = state.bridge?.huntSlug;
      const domHunt = dom.getCurrentHunt();
      const huntObj =
        (currentSlug ? (state.bridge?.hunts || []).find((h) => h.slug === currentSlug) : null) ||
        (domHunt?.targetName
          ? {
              slug: currentSlug || domHunt.targetName,
              nome: domHunt.targetName,
              nivel: domHunt.targetLevel || 1,
              especies: [{ pokeId: null, nome: domHunt.targetName, pontos: 1 }],
            }
          : null);
      const activePoke = dom.getActivePokemon();

      const catchList =
        huntVisible && huntObj && !state.bridge?.noCentro
          ? getHuntCatchChances(huntObj, { boost: state.bridge?.captureBoost || 1 })
          : [];

      if (huntVisible && huntObj && !state.bridge?.noCentro && (activePoke || catchList.length > 0)) {
        const partsHtml = [];
        const tooltipLines = [];

        if (activePoke) {
          const ev = evaluateHuntForPokemon(huntObj, activePoke, {
            focusMode: config.grind.focusMode,
            preferTypeAdvantage: true,
          });
          const cls = ev.offMult >= 2 ? 'mult-good' : ev.offMult < 1 ? 'mult-bad' : 'mult-ok';
          partsHtml.push(`<span class="cb-mult ${cls}">${ev.offMult}×</span>`);
          tooltipLines.push(
            `⚔️ Dano do seu ${activePoke.name} nesta hunt: ${ev.offMult}× (recebido: ${ev.defMult}×)`
          );
        }

        if (catchList.length > 0) {
          const uniqueStages = new Set(catchList.map((c) => c.stage));
          const showPerSpecies = catchList.length > 1 && uniqueStages.size > 1;
          const boostTag = (state.bridge?.captureBoost || 1) > 1 ? ` (${state.bridge.captureBoost}×)` : '';

          tooltipLines.push(`🎯 Chance de Captura na Rota${boostTag}:`);
          for (const sp of catchList) {
            const spHeader =
              catchList.length > 1
                ? `• ${sp.name} (${sp.stageLabel} · ${sp.spawnPct}% spawn):`
                : `• ${sp.name} (${sp.stageLabel}):`;
            tooltipLines.push(spHeader);
            tooltipLines.push(
              '  ' +
                sp.balls
                  .map((b) => `${b.dot} ${b.label}: ${b.pctText} (~${b.avgThrows} bolas)`)
                  .join('\n  ')
            );
          }

          const formatBallsHtml = (sp, includeName = false) => {
            const prefix = includeName ? `<span class="cb-sp">${sp.name}:</span> ` : '';
            return (
              prefix +
              sp.balls
                .map((b) => `<span class="cb-${b.key}">${b.dot}${b.pctText}</span>`)
                .join(' ')
            );
          };

          const catchHtml = showPerSpecies
            ? catchList.slice(0, 3).map((sp) => formatBallsHtml(sp, true)).join(' <span style="opacity:.45">|</span> ')
            : `🎯 ${formatBallsHtml(catchList[0], false)}${boostTag ? ` <span class="cb-sp">${boostTag}</span>` : ''}`;
          partsHtml.push(catchHtml);
        }

        const html = partsHtml.join(' ');
        const tooltip = tooltipLines.join('\n');

        // Posiciona exatamente ao lado direito de #hud-hunt (e acima do <canvas>, respeitando o mesmo z-index de #hud-hunt!)
        const topPx = Number.isFinite(hudHuntEl.offsetTop) ? hudHuntEl.offsetTop : 10;
        const leftPx =
          (Number.isFinite(hudHuntEl.offsetLeft) ? hudHuntEl.offsetLeft : 10) +
          (Number.isFinite(hudHuntEl.offsetWidth) && hudHuntEl.offsetWidth > 0 ? hudHuntEl.offsetWidth + 8 : 168);
        let zIdx = 12;
        try {
          const cs = dom.win?.getComputedStyle?.(hudHuntEl);
          const parsedZ = cs && cs.zIndex !== 'auto' ? parseInt(cs.zIndex, 10) : NaN;
          if (Number.isFinite(parsedZ) && parsedZ > 0) zIdx = parsedZ;
        } catch {
          // ignore
        }

        const sig = `${html}|${tooltip}|${topPx}|${leftPx}|${zIdx}`;
        let catchEl = parent.querySelector(`.${BADGE_CLASS}[data-pih-slot="hunt-catch"]`);
        if (!catchEl || catchEl.dataset.pihSig !== sig) {
          if (!catchEl) {
            catchEl = doc.createElement('div');
            catchEl.dataset.pihSlot = 'hunt-catch';
            hudHuntEl.insertAdjacentElement('afterend', catchEl);
          }
          catchEl.className = `${BADGE_CLASS} catch-strip`;
          catchEl.style.top = `${topPx}px`;
          catchEl.style.left = `${leftPx}px`;
          catchEl.style.zIndex = String(zIdx);
          catchEl.innerHTML = html;
          catchEl.title = tooltip;
          catchEl.dataset.pihSig = sig;
        }
      } else {
        removeBadge(parent, 'hunt-catch');
      }
    }
    // 4) Selos de Rank dentro de modais abertos (Box / Depósito / Coleção / Mochila)
    syncBoxModalBadges(ctx, doc, reSync);
  } finally {
    isMutating = false;
  }
}
