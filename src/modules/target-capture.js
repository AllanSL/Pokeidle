import { SEL, BALL_MATCHERS } from '../core/constants.js';
import {
  normalizeText,
  parseLevel,
  extractSpeciesFromCaidoText,
  matchesTargetSpecies,
  parseTargetSpeciesList,
  parseCombatLogEntry,
} from '../core/utils.js';
import { ratePokemonStats, meetsMinRank } from './pokemon-rater.js';

const BALL_KEY_TO_IDX = { poke: 0, great: 1, super: 2, ultra: 3, beast: 4 };

export function isShinyCaidoButton(btn) {
  if (!btn) return false;
  const cls = (btn.className || '').toLowerCase();
  const txt = btn.textContent || '';
  return (
    cls.includes('shiny') ||
    btn.dataset?.shiny === '1' ||
    btn.dataset?.shiny === 'true' ||
    txt.includes('✨') ||
    normalizeText(txt).includes('shiny')
  );
}

export function getCaidoSpeciesName(btn) {
  if (!btn) return '';
  const whoEl = btn.querySelector?.(SEL.caidoWho);
  const raw = whoEl ? whoEl.textContent : btn.textContent;
  return extractSpeciesFromCaidoText(raw);
}

export function resolveBallOrder(captureCfg, { isShiny = false, targetLv = 1 } = {}) {
  if (isShiny) {
    const base = [4, 3, 2, 1, 0];
    const pref = BALL_KEY_TO_IDX[captureCfg.shinyBall];
    return pref !== undefined ? [pref, ...base.filter((i) => i !== pref)] : base;
  }
  const pref = BALL_KEY_TO_IDX[captureCfg.ballPref];
  if (pref !== undefined) {
    const base = [0, 1, 2, 3, 4];
    return [pref, ...base.filter((i) => i !== pref)];
  }
  return targetLv >= 25 ? [3, 2, 1, 0] : [0, 1, 2, 3];
}

export function shouldThrowAtCaido(captureCfg, { isShiny, speciesName }) {
  if (isShiny && captureCfg.shinyGuard) return true;
  if (!captureCfg.autoCatchEnabled && !captureCfg.targetModeEnabled) return false;

  const targets = parseTargetSpeciesList(captureCfg.targetSpecies);
  if (captureCfg.targetModeEnabled && targets.length > 0) {
    const isTarget = matchesTargetSpecies(speciesName, targets);
    if (isTarget) return true;
    if (captureCfg.targetOnlyCatch) return false;
  }

  return Boolean(captureCfg.autoCatchEnabled);
}

function selectBestBallInDom(ctx, targetBtn) {
  const { config, dom } = ctx;
  const isShiny = isShinyCaidoButton(targetBtn);
  const targetLv = parseLevel(targetBtn?.textContent) ?? dom.getCurrentHunt()?.targetLevel ?? 1;
  const order = resolveBallOrder(config.capture, { isShiny, targetLv });

  const inv = dom.getBallInventory();
  let chosenIdx = -1;

  if (inv.chips && inv.chips.length > 0 && inv.counts) {
    const currentIdx = inv.chips.findIndex((c) => c.classList.contains('on'));
    for (const idx of order) {
      if (inv.chips[idx] && inv.counts[idx] > 0) {
        chosenIdx = idx;
        break;
      }
    }
    if (chosenIdx !== -1 && chosenIdx !== currentIdx && dom.isInteractable(inv.chips[chosenIdx])) {
      inv.chips[chosenIdx].click();
    }
  }

  const host = dom.$(SEL.caidosBallsHost);
  if (host) {
    const btns = dom.$$(SEL.caidosBallBtn, host);
    const byIdx = new Map();
    btns.forEach((btn, pos) => {
      const title = normalizeText(btn.getAttribute('title') || '');
      const img = normalizeText(dom.$('img', btn)?.getAttribute('src') || '');
      const m = BALL_MATCHERS.find((x) => title.includes(x.token) || img.includes(x.img));
      byIdx.set(m ? m.idx : pos, btn);
    });
    let btnToPick = chosenIdx !== -1 ? byIdx.get(chosenIdx) : null;
    if (!btnToPick) {
      for (const idx of order) {
        if (byIdx.has(idx)) {
          btnToPick = byIdx.get(idx);
          break;
        }
      }
    }
    if (btnToPick && !btnToPick.classList.contains('on') && dom.isInteractable(btnToPick)) {
      btnToPick.click();
    }
  }
}

export async function handleTargetCaptured(ctx, speciesName, capturedPokemon = null) {
  const { config, state, dom } = ctx;
  if (!config.capture.targetModeEnabled) return false;
  const targets = parseTargetSpeciesList(config.capture.targetSpecies);
  if (targets.length === 0) return false;
  if (!matchesTargetSpecies(speciesName, targets)) return false;

  const minRank = config.capture.targetMinRank || 'any';

  // Se há filtro de Rank mínimo, só avalia eventos vindos com os dados completos do Pokémon (ponte),
  // evitando que o log simples (#hud-log, sem IVs) dispare parada num Rank fraco.
  if (minRank !== 'any' && !capturedPokemon) {
    return false;
  }

  // Deduplicação de 1.5s caso o evento chegue tanto pela ponte quanto pelo #hud-log
  const now = Date.now();
  const dedupKey = capturedPokemon?.id != null ? String(capturedPokemon.id) : normalizeText(speciesName);
  if (
    state.lastTargetCaptureTs &&
    now - state.lastTargetCaptureTs < 1500 &&
    state.lastTargetCaptureName === dedupKey
  ) {
    return false;
  }
  state.lastTargetCaptureTs = now;
  state.lastTargetCaptureName = dedupKey;

  const rated = capturedPokemon ? ratePokemonStats(capturedPokemon) : null;
  const rankTag = rated && rated.rank !== '?' ? `Rank ${rated.rank}${rated.ivPct != null ? ` · IV ${rated.ivPct}%` : ''}` : '';

  if (minRank !== 'any') {
    if (!rated || !meetsMinRank(rated.rank, minRank)) {
      const gotTxt = rankTag || 'Rank desconhecido';
      ctx.pushEvent('info', `🎯 ${speciesName} capturado (${gotTxt}) — abaixo de ≥ ${minRank}, continuando...`);
      ctx.setNote(`${speciesName} (${gotTxt}) < ${minRank} — seguindo caça!`);
      return false;
    }
  }

  config.capture.targetCapturedCount = (Number(config.capture.targetCapturedCount) || 0) + 1;
  const goal = Math.max(1, Number(config.capture.targetGoalCount) || 1);
  ctx.saveConfig();

  const detailSuffix = rankTag ? ` [${rankTag}]` : '';
  ctx.pushEvent('ok', `🎯 Alvo capturado: ${speciesName}${detailSuffix} (${config.capture.targetCapturedCount}/${goal})!`);

  if (config.capture.targetCapturedCount < goal) {
    ctx.setNote(`Alvo ${speciesName}${detailSuffix}: ${config.capture.targetCapturedCount}/${goal}`);
    dom.playTone(988, 0.14);
    return false;
  }

  void dom.playChime([784, 988, 1175, 1568]);
  const action = config.capture.targetOnComplete || 'stop_capture';
  config.capture.targetModeEnabled = false;

  if (action === 'pause_all') {
    config.paused = true;
    ctx.saveConfig();
    ctx.pushEvent('ok', `🏁 Meta concluída (${speciesName})! Extensão pausada.`);
    ctx.setNote(`🎯 ${speciesName} capturado! Automação pausada.`);
  } else if (action === 'go_center') {
    config.capture.autoCatchEnabled = false;
    state.manualCenterHold = true;
    ctx.saveConfig();
    ctx.pushEvent('ok', `🏁 Meta concluída (${speciesName})! Na fila para ir ao Centro assim que sair de combate...`);
    ctx.setNote(`🎯 ${speciesName} capturado! Aguardando sair de combate p/ Centro...`);
    if (state.bridge?.socketReady) {
      ctx.sendBridgeCmd({ cmd: 'goCenter.queue' });
    } else {
      setTimeout(() => {
        const centerBtn =
          dom.findClickableByText('Centro Médico') ||
          dom.findClickableByText('Ir ao Centro') ||
          dom.findClickableByText('Centro');
        if (centerBtn && dom.isInteractable(centerBtn)) centerBtn.click();
      }, 3300);
    }
  } else {
    config.capture.autoCatchEnabled = false;
    ctx.saveConfig();
    ctx.pushEvent('ok', `🏁 Meta concluída (${speciesName})! Captura desligada, seguindo no XP.`);
    ctx.setNote(`🎯 ${speciesName} capturado! Seguindo apenas no XP.`);
  }

  ctx.renderHud();
  return true;
}

export function processCaidosContainer(ctx, container) {
  const { config, state, dom } = ctx;
  if (!ctx.isAlive() || config.paused || !container) return;

  const allBtns = dom.$$(SEL.caidoBtn, container).filter(dom.isInteractable);
  const shinyBtns = allBtns.filter(isShinyCaidoButton);

  if (shinyBtns.length > 0) {
    state.shinyOnScreen = true;
    for (const b of shinyBtns) {
      const slotKey = b.dataset?.slot || b.textContent;
      if (!state.notifiedShinies.has(slotKey)) {
        state.notifiedShinies.add(slotKey);
        state.stats.shiniesSeen++;
        if (config.capture.shinySound) dom.playTone(1245, 0.25);
        const who = getCaidoSpeciesName(b) || 'Pokémon';
        ctx.pushEvent('shiny', `✨ SHINY EM CAMPO: ${who}!`);
        ctx.setNote(`✨ SHINY DETECTADO: ${who}!`);
      }
    }
  } else {
    state.shinyOnScreen = false;
  }

  const eligible = allBtns.filter((btn) =>
    shouldThrowAtCaido(config.capture, {
      isShiny: isShinyCaidoButton(btn),
      speciesName: getCaidoSpeciesName(btn),
    })
  );

  if (eligible.length === 0 || state.throwPending) return;
  if (dom.getVisibleModal() && !(config.capture.shinyGuard && shinyBtns.length > 0)) return;

  const inv = dom.getBallInventory();
  if (inv.total !== null && inv.total <= 0) {
    ctx.setNote('Sem Pokébolas no estoque!');
    return;
  }

  const now = Date.now();
  const shiniesFirst = eligible.filter(isShinyCaidoButton);
  const normals = eligible.filter((b) => !isShinyCaidoButton(b));
  const orderedNormals = config.capture.prioritizeExpiring
    ? [
        ...normals.filter((b) => b.classList?.contains('acabando')),
        ...normals.filter((b) => !b.classList?.contains('acabando')),
      ]
    : normals;
  const ordered = [...shiniesFirst, ...orderedNormals];

  const nextBtn = ordered.find((btn) => {
    const lastTry = parseInt(btn.dataset?.pihTriedAt || '0', 10) || 0;
    const retryMs = isShinyCaidoButton(btn) ? 1350 : 4200;
    return now - lastTry >= retryMs;
  });

  if (!nextBtn) return;

  const waitMs = Math.max(0, 1150 - (now - (state.lastThrowAt || 0))) + dom.randomDelay(70, 160);
  state.throwPending = true;

  state.throwTimer = setTimeout(() => {
    state.throwTimer = null;
    state.throwPending = false;
    if (!ctx.isAlive() || config.paused) return;
    if (!dom.isInteractable(nextBtn)) return;

    selectBestBallInDom(ctx, nextBtn);
    const species = getCaidoSpeciesName(nextBtn);
    if (nextBtn.dataset) nextBtn.dataset.pihTriedAt = String(Date.now());
    state.lastThrowAt = Date.now();
    state.lastThrownSpecies = species;
    state.lastThrownAt = Date.now();

    nextBtn.click();
    state.stats.ballsThrown++;

    if (state.observedCaidosNode) {
      processCaidosContainer(ctx, state.observedCaidosNode);
    }
  }, waitMs);
}

export function onCombatLogMutation(ctx, node) {
  const { state } = ctx;
  if (!ctx.isAlive() || !node || node.nodeType !== 1) return;
  const parsed = parseCombatLogEntry(node.textContent || '');
  if (!parsed) return;

  if (parsed.kind === 'kill') {
    if (state.session) {
      state.session.logKills++;
      state.session.logXp += parsed.xp;
      state.session.logGold += parsed.gold;
    }
  } else if (parsed.kind === 'capture') {
    state.stats.captures++;
    state.lastLogCaptureAt = Date.now();
    const capturedSpecies = parsed.species || state.lastThrownSpecies || '';
    if (parsed.isShiny) {
      ctx.pushEvent('shiny', `✨ SHINY CAPTURADO: ${capturedSpecies || 'Pokémon'}!`);
    }
    if (capturedSpecies) {
      void handleTargetCaptured(ctx, capturedSpecies);
    }
  }
}

export function ensureCaptureObservers(ctx) {
  const { config, state, dom } = ctx;
  if (!ctx.isAlive()) return;

  const caidosNode = dom.$(SEL.caidosList);
  if (caidosNode !== state.observedCaidosNode) {
    state.caidosObserver?.disconnect();
    state.caidosObserver = null;
    state.observedCaidosNode = null;
    if (caidosNode && typeof MutationObserver === 'function') {
      state.observedCaidosNode = caidosNode;
      state.caidosObserver = new MutationObserver(() => processCaidosContainer(ctx, caidosNode));
      state.caidosObserver.observe(caidosNode, { childList: true, subtree: false });
    }
  }
  if (state.observedCaidosNode && !config.paused) {
    processCaidosContainer(ctx, state.observedCaidosNode);
  }

  const logNode = dom.$(SEL.hudLog);
  if (logNode !== state.observedLogNode) {
    state.logObserver?.disconnect();
    state.logObserver = null;
    state.observedLogNode = null;
    if (logNode && typeof MutationObserver === 'function') {
      state.observedLogNode = logNode;
      state.logObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const added of m.addedNodes) onCombatLogMutation(ctx, added);
        }
      });
      state.logObserver.observe(logNode, { childList: true });
    }
  }

  const snap = dom.readSessionPanel();
  if (snap) {
    if (state.lastPanelCaptures !== null && snap.capturas > state.lastPanelCaptures) {
      const delta = snap.capturas - state.lastPanelCaptures;
      const recentHandled =
        Date.now() - (state.lastLogCaptureAt || 0) < 2500 ||
        Date.now() - (state.lastBridgeCaptureAt || 0) < 2500;
      if (!recentHandled) {
        state.stats.captures += delta;
        if (
          config.capture.targetModeEnabled &&
          state.lastThrownSpecies &&
          Date.now() - (state.lastThrownAt || 0) < 7000
        ) {
          void handleTargetCaptured(ctx, state.lastThrownSpecies);
        }
      }
    }
    state.lastPanelCaptures = snap.capturas;
  }
}
