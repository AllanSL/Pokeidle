import { SEL, BALL_MATCHERS } from '../core/constants.js';
import {
  normalizeText,
  parseLevel,
  extractSpeciesFromCaidoText,
  matchesTargetSpecies,
  parseTargetSpeciesList,
  parseCombatLogEntry,
  formatCompactPt,
} from '../core/utils.js';
import { ratePokemonStats, meetsMinRank } from './pokemon-rater.js';

const BALL_KEY_TO_IDX = { poke: 0, great: 1, super: 2, ultra: 3, beast: 4 };
const CAPTURE_WINDOW_10M_MS = 10 * 60 * 1000;
const CAPTURE_WINDOW_60M_MS = 60 * 60 * 1000;

export function createCaptureTracker(now = Date.now()) {
  return {
    startedAt: now,
    totalCaptures: 0,
    ballsThrown: 0,
    shiniesCaptured: 0,
    timestamps: [],
  };
}

export function recordCaptureEvent(ctx, { source = 'bridge', count = 1, isShiny = false, now = Date.now() } = {}) {
  const { state } = ctx;
  if (!state) return false;

  if (source === 'bridge') {
    state.lastBridgeCaptureAt = now;
  } else if (source === 'log') {
    const recentlyBridged = now - (state.lastBridgeCaptureAt || 0) < 2500;
    state.lastLogCaptureAt = now;
    if (recentlyBridged) return false;
  } else if (source === 'panel') {
    const recentlyHandled =
      now - (state.lastBridgeCaptureAt || 0) < 2500 ||
      now - (state.lastLogCaptureAt || 0) < 2500;
    if (recentlyHandled) return false;
  }

  const safeCount = Math.max(1, Math.floor(Number(count) || 1));
  if (state.stats) {
    state.stats.captures = (state.stats.captures || 0) + safeCount;
  }
  if (state.session) {
    state.session.logCaptures = (state.session.logCaptures || 0) + safeCount;
  }
  if (!state.captureTracker) {
    state.captureTracker = createCaptureTracker(now);
  }

  const tracker = state.captureTracker;
  tracker.totalCaptures += safeCount;
  if (isShiny) tracker.shiniesCaptured += 1;

  for (let i = 0; i < safeCount; i++) {
    tracker.timestamps.push(now);
  }
  const cutoff = now - CAPTURE_WINDOW_60M_MS;
  if (tracker.timestamps.length > 0 && tracker.timestamps[0] < cutoff) {
    tracker.timestamps = tracker.timestamps.filter((ts) => ts >= cutoff);
  }
  return true;
}

export function computeCaptureRateMetrics(tracker, now = Date.now()) {
  if (!tracker) {
    return {
      elapsedSec: 0,
      totalCaptures: 0,
      shiniesCaptured: 0,
      capturesPerHour: 0,
      recentCapturesPerHour: 0,
      last10mCaptures: 0,
      last60mCaptures: 0,
      ballsThrown: 0,
      catchRatePct: null,
    };
  }

  const elapsedSec = Math.max(1, Math.floor((now - tracker.startedAt) / 1000));
  const totalCaptures = Math.max(0, Number(tracker.totalCaptures) || 0);
  const capturesPerHour = totalCaptures > 0 ? +(totalCaptures / (elapsedSec / 3600)).toFixed(1) : 0;

  const ts = Array.isArray(tracker.timestamps) ? tracker.timestamps : [];
  const cutoff10m = now - CAPTURE_WINDOW_10M_MS;
  const cutoff60m = now - CAPTURE_WINDOW_60M_MS;
  let last10mCaptures = 0;
  let last60mCaptures = 0;
  for (const t of ts) {
    if (t <= now) {
      if (t >= cutoff60m) last60mCaptures++;
      if (t >= cutoff10m) last10mCaptures++;
    }
  }

  const recentWindowSec = Math.max(1, Math.min(elapsedSec, 600));
  const recentCapturesPerHour =
    last10mCaptures > 0 ? +(last10mCaptures / (recentWindowSec / 3600)).toFixed(1) : 0;

  const ballsThrown = Math.max(0, Number(tracker.ballsThrown) || 0);
  const catchRatePct =
    ballsThrown > 0 ? Math.min(100, Math.round((totalCaptures / ballsThrown) * 100)) : null;

  return {
    elapsedSec,
    totalCaptures,
    shiniesCaptured: Math.max(0, Number(tracker.shiniesCaptured) || 0),
    capturesPerHour,
    recentCapturesPerHour,
    last10mCaptures,
    last60mCaptures,
    ballsThrown,
    catchRatePct,
  };
}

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

export function isPocketModeActive(ctx) {
  const { state, dom } = ctx || {};
  if (!dom) return false;
  const ativo = dom.$(SEL.ativoCard);
  if (ativo && dom.isVisible(ativo)) return false;
  if (state?.bridge?.hasState && !state.bridge.noCentro) return true;
  const docEl = dom.doc?.documentElement;
  const body = dom.doc?.body;
  const cls = `${docEl?.className || ''} ${body?.className || ''}`.toLowerCase();
  if (cls.includes('pocket') || cls.includes('economia') || cls.includes('compact')) return true;
  const caidos = dom.$(SEL.caidosList);
  return Boolean(caidos && !dom.isVisible(caidos));
}

export function isCaptureControlClickable(ctx, el) {
  const { dom } = ctx || {};
  if (!el || !dom) return false;
  if (dom.isInteractable(el)) return true;
  if (!isPocketModeActive(ctx)) return false;
  if (!el.isConnected || dom.isInsideHud(el)) return false;
  if (el.disabled || el.hidden || el.classList?.contains?.('hidden')) return false;
  if (el.getAttribute?.('aria-disabled') === 'true' || el.getAttribute?.('aria-hidden') === 'true') return false;
  return true;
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
    if (chosenIdx !== -1 && chosenIdx !== currentIdx && isCaptureControlClickable(ctx, inv.chips[chosenIdx])) {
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
    if (btnToPick && !btnToPick.classList.contains('on') && isCaptureControlClickable(ctx, btnToPick)) {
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

  const allBtns = dom.$$(SEL.caidoBtn, container).filter((btn) => isCaptureControlClickable(ctx, btn));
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
    if (config.capture.autoBuyEnabled) tickAutoBuyBalls(ctx, { force: false });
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
    if (!isCaptureControlClickable(ctx, nextBtn)) return;

    selectBestBallInDom(ctx, nextBtn);
    const species = getCaidoSpeciesName(nextBtn);
    if (nextBtn.dataset) nextBtn.dataset.pihTriedAt = String(Date.now());
    state.lastThrowAt = Date.now();
    state.lastThrownSpecies = species;
    state.lastThrownAt = Date.now();

    nextBtn.click();
    state.stats.ballsThrown++;
    if (state.captureTracker) {
      state.captureTracker.ballsThrown++;
    }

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
    recordCaptureEvent(ctx, { source: 'log', count: 1, isShiny: Boolean(parsed.isShiny) });
    const capturedSpecies = parsed.species || state.lastThrownSpecies || '';
    if (parsed.isShiny) {
      ctx.pushEvent('shiny', `✨ SHINY CAPTURADO: ${capturedSpecies || 'Pokémon'}!`);
    }
    if (capturedSpecies) {
      void handleTargetCaptured(ctx, capturedSpecies);
    }
  }
}

export function selectBestBallIdFromBridge(ctx, { isShiny = false, targetLv = 1 } = {}) {
  const { config, state, dom } = ctx;
  const order = resolveBallOrder(config.capture, { isShiny, targetLv });
  const balls = state?.bridge?.balls || {};
  const catalog = Array.isArray(state?.bridge?.ballCatalog) ? state.bridge.ballCatalog : [];

  const idxToBallId = new Map();
  for (const entry of catalog) {
    if (!entry || entry.id == null) continue;
    const normName = normalizeText(entry.nome || '');
    const matched = BALL_MATCHERS.find((m) => normName.includes(m.token) || normName.includes(m.key));
    if (matched) idxToBallId.set(matched.idx, Number(entry.id));
  }
  for (const m of BALL_MATCHERS) {
    if (!idxToBallId.has(m.idx)) idxToBallId.set(m.idx, m.idx + 1);
  }

  const hasBridgeCounts = Object.keys(balls).length > 0;
  if (hasBridgeCounts) {
    for (const idx of order) {
      const id = idxToBallId.get(idx);
      const qty = Number(balls[id] ?? balls[String(id)] ?? 0);
      if (id != null && qty > 0) return id;
    }
    return null;
  }

  const inv = dom?.getBallInventory?.();
  if (inv && Array.isArray(inv.counts)) {
    for (const idx of order) {
      if ((inv.counts[idx] || 0) > 0) return idxToBallId.get(idx) ?? idx + 1;
    }
    if (inv.total !== null && inv.total <= 0) return null;
  }

  return idxToBallId.get(order[0]) ?? 1;
}

export function processBridgeCaidos(ctx) {
  const { config, state, dom } = ctx;
  if (!ctx.isAlive() || config.paused) return false;
  if (!state.bridge?.socketReady) return false;

  // Se há botões de caído visíveis no DOM normal, deixa o fluxo DOM agir para evitar arremesso duplo
  const caidosNode = dom.$(SEL.caidosList);
  if (caidosNode) {
    const visibleDomBtns = dom.$$(SEL.caidoBtn, caidosNode).filter(dom.isInteractable);
    if (visibleDomBtns.length > 0) return false;
  }

  const now = Date.now();
  const rawCaidos = Array.isArray(state.bridge.caidos) ? state.bridge.caidos : [];
  const activeCaidos = rawCaidos.filter((c) => c && c.slot != null && (c.expiraEm || 0) > now);
  if (activeCaidos.length === 0) {
    if (!caidosNode || !dom.isVisible(caidosNode)) {
      state.shinyOnScreen = false;
    }
    return false;
  }

  const shinyCaidos = activeCaidos.filter((c) => Boolean(c.shiny));
  if (shinyCaidos.length > 0) {
    state.shinyOnScreen = true;
    for (const c of shinyCaidos) {
      const slotKey = `ws:${c.slot}`;
      if (!state.notifiedShinies.has(slotKey)) {
        state.notifiedShinies.add(slotKey);
        state.stats.shiniesSeen++;
        if (config.capture.shinySound) dom.playTone(1245, 0.25);
        const who = c.nome || 'Pokémon';
        ctx.pushEvent('shiny', `✨ SHINY EM CAMPO (Pocket): ${who}!`);
        ctx.setNote(`✨ SHINY DETECTADO: ${who}!`);
      }
    }
  } else {
    state.shinyOnScreen = false;
  }

  const eligible = activeCaidos.filter((c) =>
    shouldThrowAtCaido(config.capture, {
      isShiny: Boolean(c.shiny),
      speciesName: c.nome || '',
    })
  );

  if (eligible.length === 0 || state.throwPending) return false;
  if (dom.getVisibleModal() && !(config.capture.shinyGuard && shinyCaidos.length > 0)) return false;

  const shiniesFirst = eligible.filter((c) => Boolean(c.shiny));
  const normals = eligible.filter((c) => !c.shiny);
  const orderedNormals = config.capture.prioritizeExpiring
    ? [...normals].sort((a, b) => (a.expiraEm || 0) - (b.expiraEm || 0))
    : normals;
  const ordered = [...shiniesFirst, ...orderedNormals];

  if (!state.bridgeCaidoTriedAt) state.bridgeCaidoTriedAt = new Map();
  const nextCaido = ordered.find((c) => {
    const lastTry = state.bridgeCaidoTriedAt.get(String(c.slot)) || 0;
    const retryMs = c.shiny ? 1350 : 4200;
    return now - lastTry >= retryMs;
  });

  if (!nextCaido) return false;

  const ballId = selectBestBallIdFromBridge(ctx, {
    isShiny: Boolean(nextCaido.shiny),
    targetLv: nextCaido.level || dom.getCurrentHunt()?.targetLevel || 1,
  });
  if (ballId == null) {
    ctx.setNote('Sem Pokébolas no estoque!');
    if (config.capture.autoBuyEnabled) tickAutoBuyBalls(ctx, { force: false });
    return false;
  }

  const waitMs = Math.max(0, 1150 - (now - (state.lastThrowAt || 0))) + dom.randomDelay(70, 160);
  state.throwPending = true;

  state.throwTimer = setTimeout(() => {
    state.throwTimer = null;
    state.throwPending = false;
    if (!ctx.isAlive() || config.paused || !state.bridge?.socketReady) return;

    const currentStillAlive = (state.bridge.caidos || []).some(
      (c) => c && String(c.slot) === String(nextCaido.slot) && (c.expiraEm || 0) > Date.now()
    );
    if (!currentStillAlive) return;

    const chosenBallId = selectBestBallIdFromBridge(ctx, {
      isShiny: Boolean(nextCaido.shiny),
      targetLv: nextCaido.level || dom.getCurrentHunt()?.targetLevel || 1,
    });
    if (chosenBallId == null) {
      ctx.setNote('Sem Pokébolas no estoque!');
      return;
    }

    const thrownNow = Date.now();
    state.bridgeCaidoTriedAt.set(String(nextCaido.slot), thrownNow);
    state.lastThrowAt = thrownNow;
    state.lastThrownSpecies = nextCaido.nome || '';
    state.lastThrownAt = thrownNow;

    ctx.sendBridgeCmd({ cmd: 'ball.throw', ballId: chosenBallId, slot: nextCaido.slot });
    state.stats.ballsThrown++;
    if (state.captureTracker) {
      state.captureTracker.ballsThrown++;
    }

    if ((state.bridge.caidos || []).length > 1) {
      processBridgeCaidos(ctx);
    }
  }, waitMs);

  return true;
}

export function resolveAutoBuyBallChoice(ctx) {
  const { config, state, dom } = ctx || {};
  const cap = config?.capture || {};
  let key = cap.autoBuyBall || 'pref';
  if (key === 'pref') {
    const pref = cap.ballPref || 'auto';
    if (pref === 'auto') {
      const huntLv = dom?.getCurrentHunt?.()?.targetLevel ?? 1;
      key = huntLv >= 25 ? 'ultra' : 'poke';
    } else {
      key = pref;
    }
  }
  const matcher = BALL_MATCHERS.find((m) => m.key === key && m.key !== 'beast') || BALL_MATCHERS[0];
  const catalog = Array.isArray(state?.bridge?.ballCatalog) ? state.bridge.ballCatalog : [];
  const catEntry =
    catalog.find((b) => {
      const norm = normalizeText(b?.nome || '');
      return norm.includes(matcher.token) || norm.includes(matcher.key);
    }) ||
    catalog.find((b) => Number(b?.id) === matcher.idx + 1) ||
    null;

  const id = catEntry ? Number(catEntry.id) : matcher.idx + 1;
  const label = catEntry?.nome || matcher.label;
  const priceGold = catEntry ? Number(catEntry.priceGold) || 0 : 0;
  const compravel = catEntry ? Boolean(catEntry.compravel) : id >= 1 && id <= 4;

  const bridgeBalls = state?.bridge?.balls || {};
  let currentStock = null;
  if (Object.keys(bridgeBalls).length > 0) {
    currentStock = Number(bridgeBalls[id] ?? bridgeBalls[String(id)] ?? 0);
  } else {
    const inv = dom?.getBallInventory?.();
    if (inv && Array.isArray(inv.counts) && inv.counts[matcher.idx] != null) {
      currentStock = Number(inv.counts[matcher.idx]) || 0;
    }
  }

  return { id, key: matcher.key, label, priceGold, compravel, currentStock };
}

export function planAutoBuyBalls(ctx, { force = false } = {}) {
  const { config, state, dom } = ctx || {};
  const cap = config?.capture || {};
  const ball = resolveAutoBuyBallChoice(ctx);

  const minStock = Math.max(1, Math.floor(Number(cap.autoBuyMinStock) || 50));
  const targetStock = Math.max(minStock, Math.min(50000, Math.floor(Number(cap.autoBuyTargetStock) || 200)));
  const minReserve = Math.max(0, Math.floor(Number(cap.autoBuyMinGoldReserve) || 0));

  if (!ball.compravel) {
    return { shouldBuy: false, reason: 'not_buyable', ball };
  }

  if (!force && ball.currentStock !== null && ball.currentStock >= minStock) {
    return { shouldBuy: false, reason: 'stock_ok', ball, targetStock };
  }

  const needed = ball.currentStock !== null ? Math.max(0, targetStock - ball.currentStock) : targetStock;
  if (needed <= 0) {
    return { shouldBuy: false, reason: 'target_reached', ball, targetStock };
  }

  const gold =
    state?.bridge?.gold != null && Number.isFinite(Number(state.bridge.gold))
      ? Number(state.bridge.gold)
      : dom?.getTrainerInfo?.()?.gold ?? null;

  let qty = Math.min(5000, needed);
  if (ball.priceGold > 0 && gold != null) {
    const spendable = Math.max(0, gold - minReserve);
    const maxAffordable = Math.floor(spendable / ball.priceGold);
    if (maxAffordable <= 0) {
      return { shouldBuy: false, reason: 'no_gold', ball, gold, minReserve, targetStock };
    }
    qty = Math.min(qty, maxAffordable);
  }

  return {
    shouldBuy: true,
    reason: 'ok',
    ball,
    ballId: ball.id,
    ballLabel: ball.label,
    qty,
    targetStock,
    totalCost: ball.priceGold > 0 ? qty * ball.priceGold : 0,
    currentStock: ball.currentStock,
  };
}

export function tickAutoBuyBalls(ctx, { force = false, now = Date.now() } = {}) {
  const { config, state } = ctx || {};
  if (!ctx?.isAlive?.()) return { bought: 0 };
  if (!force && (config.paused || !config.capture.autoBuyEnabled)) return { bought: 0 };
  if (!state.bridge?.socketReady) {
    if (force) ctx.setNote('⚠️ Dê F5 no jogo (1x) para comprar Pokébolas pela ponte.');
    return { bought: 0 };
  }
  if (!force && now - (state.lastAutoBuyBallAt || 0) < 12_000) return { bought: 0 };

  const plan = planAutoBuyBalls(ctx, { force });
  if (!plan.shouldBuy) {
    if (force) {
      if (plan.reason === 'no_gold') {
        ctx.setNote(`Ouro insuficiente para comprar ${plan.ball.label} (respeitando reserva).`);
      } else if (plan.reason === 'not_buyable') {
        ctx.setNote(`${plan.ball.label} não é vendida por Ouro na loja.`);
      } else if (plan.reason === 'target_reached') {
        ctx.setNote(`Estoque de ${plan.ball.label} já atingiu o alvo (${plan.targetStock}).`);
      } else {
        ctx.setNote(`Estoque de ${plan.ball.label} já está suficiente.`);
      }
    }
    return { bought: 0, reason: plan.reason };
  }

  state.lastAutoBuyBallAt = now;
  ctx.sendBridgeCmd({ cmd: 'shop.buyBall', ballId: plan.ballId, qty: plan.qty });
  if (state.stats) {
    state.stats.ballsBought = (state.stats.ballsBought || 0) + plan.qty;
  }

  const costTxt = plan.totalCost > 0 ? ` (${formatCompactPt(plan.totalCost)} ouro)` : '';
  ctx.pushEvent('ok', `🛒 Auto-compra: +${plan.qty}× ${plan.ballLabel}${costTxt}`);
  ctx.setNote(`🛒 Comprando +${plan.qty}× ${plan.ballLabel}${costTxt}...`);
  ctx.renderHud?.();
  return { bought: plan.qty, ballId: plan.ballId, ballLabel: plan.ballLabel, totalCost: plan.totalCost };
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
  if (!config.paused) {
    processBridgeCaidos(ctx);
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
      const recorded = recordCaptureEvent(ctx, { source: 'panel', count: delta });
      if (recorded) {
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
