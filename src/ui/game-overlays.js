import { SEL } from '../core/constants.js';
import { ratePokemonStats, compareWithBoxBest } from '../modules/pokemon-rater.js';
import { evaluateHuntForPokemon } from '../modules/hunt-advisor.js';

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

function ensureObserverOn(key, node, onChange) {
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
  observer.observe(node, { childList: true, subtree: true });
  overlayObservers.set(key, { node, observer });
}

export function clearGameOverlays(doc) {
  disconnectOverlayObservers();
  if (!doc) return;
  isMutating = true;
  try {
    doc.querySelectorAll(`.${BADGE_CLASS}`).forEach((el) => el.remove());
    doc.getElementById(INLINE_STYLE_ID)?.remove();
  } finally {
    isMutating = false;
  }
}

function buildTooltip(rated, boxTip) {
  const lines = [];
  if (rated) {
    const parts = [`Rank ${rated.rank}`];
    if (rated.ivTotal != null) parts.push(`IV ${rated.ivTotal}/186 (${rated.ivPct}%)`);
    if (rated.potencia != null) parts.push(`P${rated.potencia}`);
    if (rated.qualidade != null) parts.push(`Q ${rated.qualidade.toFixed(2).replace('.', ',')}`);
    if (rated.nota != null) parts.push(`Nota ${rated.nota.toFixed(2).replace('.', ',')}`);
    lines.push(parts.join(' · '));
    if (rated.breakdown) {
      const b = rated.breakdown;
      lines.push(`HP ${b.hp} · Atk ${b.atk} · Def ${b.def} · SpA ${b.spAtk} · SpD ${b.spDef} · Spe ${b.speed}`);
    }
    if (rated.verdict) lines.push(rated.verdict);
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

/**
 * Injeta e mantém estáveis (via MutationObserver síncrono antes do repaint) os selos de Rank (S+..D)
 * na barra da equipe (#time), no Pokémon ativo (#ativo-card) e o multiplicador ao lado de #hud-hunt.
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

    const bridgeTeam = state.bridge?.teamDetails || [];
    const boxBestMap = state.bridge?.boxBestBySpecies || {};

    // 1) Selos de Rank na lista lateral da equipe do jogo (#time .poke-linha)
    const teamRows = dom.$$(`${SEL.teamList} ${SEL.teamRow}`);
    teamRows.forEach((row, idx) => {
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
      const activeHost = dom.$(SEL.ativoNome, activeCard) || activeCard;
      const activeRowId = dom.$(SEL.teamRowActive)?.getAttribute('data-id') || '';
      const activeDetail =
        bridgeTeam.find((b) => activeRowId && String(b.id) === String(activeRowId)) ||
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
          title: buildTooltip(rated, boxTip),
        });
      } else {
        removeBadge(activeHost, 'active-rank');
      }
    }

    // 3) Multiplicador elemental da Hunt atual como irmão logo após #hud-hunt (sem alterar textContent de #hud-hunt!)
    if (hudHuntEl && hudHuntEl.parentElement) {
      const parent = hudHuntEl.parentElement;
      const currentSlug = state.bridge?.huntSlug;
      const huntObj = currentSlug ? (state.bridge?.hunts || []).find((h) => h.slug === currentSlug) : null;
      const activePoke = dom.getActivePokemon();

      if (huntObj && activePoke && !state.bridge?.noCentro) {
        const ev = evaluateHuntForPokemon(huntObj, activePoke, {
          focusMode: config.grind.focusMode,
          preferTypeAdvantage: true,
        });
        const cls = ev.offMult >= 2 ? 'mult-good' : ev.offMult < 1 ? 'mult-bad' : 'mult-ok';
        const title = `Dano do seu ${activePoke.name} nesta hunt: ${ev.offMult}× (dano recebido: ${ev.defMult}×)`;
        const text = `${ev.offMult}×`;
        const sig = `${text}|${cls}|${title}`;
        let badge = parent.querySelector(`.${BADGE_CLASS}[data-pih-slot="hunt-mult"]`);
        if (!badge || badge.dataset.pihSig !== sig) {
          if (!badge) {
            badge = doc.createElement('span');
            badge.dataset.pihSlot = 'hunt-mult';
            hudHuntEl.insertAdjacentElement('afterend', badge);
          }
          badge.className = `${BADGE_CLASS} ${cls}`;
          badge.textContent = text;
          badge.title = title;
          badge.dataset.pihSig = sig;
        }
      } else {
        removeBadge(parent, 'hunt-mult');
      }
    }
  } finally {
    isMutating = false;
  }
}
