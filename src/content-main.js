import { STORAGE_KEYS, SEL } from './core/constants.js';
import { formatCompactPt, formatRatePerHour } from './core/utils.js';
import { createStorage } from './core/storage.js';
import { createDomHelpers } from './dom/readers.js';
import { tickCenterRecovery } from './modules/center-recovery.js';
import { tickTelemetry, computeLiveMetrics, tickAutoAdvanceHunt } from './modules/xp-grind.js';
import {
  ensureCaptureObservers,
  handleTargetCaptured,
  createCaptureTracker,
  recordCaptureEvent,
  computeCaptureRateMetrics,
  processBridgeCaidos,
  tickAutoBuyBalls,
} from './modules/target-capture.js';
import { tickTeamRotation, tickAutoEvolve, tickTeamHealCheck, pickPostHealTrainee } from './modules/team-trainer.js';
import { runDuplicateStorage, runBoxUpgrades } from './modules/duplicate-keeper.js';
import { runBoxCleanup } from './modules/box-cleaner.js';
import { tickDailyPass, tickFreePrey, applyEcoMode } from './modules/extras-qol.js';
import { loadSpeciesTypeCatalog } from './modules/hunt-advisor.js';
import { createHudController } from './ui/hud.js';
import { syncGameOverlays, clearGameOverlays } from './ui/game-overlays.js';

export function bootPokeIdleCompanion(win = globalThis.window, doc = globalThis.document) {
  if (!win || !doc || win.top !== win) return null;

  if (win.__pihCompanionInstance && typeof win.__pihCompanionInstance.stop === 'function') {
    win.__pihCompanionInstance.stop();
  }

  const storage = createStorage(win);
  const config = storage.loadConfig();
  const savedLastHunt = storage.getJson(STORAGE_KEYS.LAST_HUNT, null);

  const state = {
    alive: true,
    modalLock: null,
    lastNote: 'Iniciado — monitorando jogo',
    wasInHunt: false,
    centerDetectedAt: null,
    manualCenterHold: false,
    wipeTimestamps: [],
    lastHunt: savedLastHunt?.hunt || null,
    lastMarkerMeta: savedLastHunt?.meta || null,
    lastAreaSwitchAt: 0,
    lastAdvancePokeLevel: null,
    lastAutoAdvanceAt: 0,
    session: null,
    shinyOnScreen: false,
    notifiedShinies: new Set(),
    throwPending: false,
    throwTimer: null,
    lastThrowAt: 0,
    lastThrownSpecies: '',
    lastThrownAt: 0,
    lastPanelCaptures: null,
    lastLogCaptureAt: 0,
    lastBridgeCaptureAt: 0,
    lastTargetCaptureTs: 0,
    lastTargetCaptureName: '',
    lastAutoBuyBallAt: 0,
    bridgeCaidoTriedAt: new Map(),
    observedCaidosNode: null,
    caidosObserver: null,
    observedLogNode: null,
    logObserver: null,
    lastTeamSwapAt: 0,
    lastAllyHealAt: 0,
    switchLowestAfterHeal: false,
    nextEvolveCheckAt: 0,
    lastDuplicateRunAt: 0,
    lastBoxUpgradeAt: 0,
    lastBoxCleanAt: 0,
    boxCleanBusy: false,
    failedBoxUpgradeUntil: new Map(),
    duplicateRunBusy: false,
    lastPreyCheckAt: 0,
    visitedTopCatch: [],
    queueIndex: 0,
    events: [],
    captureHistory: [],
    captureTracker: createCaptureTracker(),
    timers: [],
    bridge: {
      socketReady: false,
      hasState: false,
      level: null,
      huntSlug: null,
      lastActiveHuntSlug: savedLastHunt?.hunt?.slug || null,
      noCentro: false,
      centroLivreEm: 0,
      huntsLiberadas: [],
      hunts: [],
      captureBoost: 1,
      teamCount: 0,
      teamAllDead: false,
      teamNeedsHeal: false,
      teamDetails: [],
      collectionDetails: [],
      boxBestBySpecies: {},
      boxSameSpeciesCandidates: [],
      pokemonMeta: {},
      balls: {},
      ballCatalog: [],
      gold: null,
      caidos: [],
      combatLeftMs: 0,
      queue: null,
    },
    stats: {
      wipes: 0,
      centerReturns: 0,
      captures: 0,
      ballsThrown: 0,
      ballsBought: 0,
      shiniesSeen: 0,
      teamSwaps: 0,
      evolutions: 0,
      duplicatesStored: 0,
      boxUpgrades: 0,
      boxSold: 0,
    },
  };

  const dom = createDomHelpers(doc, win, () => state.bridge);
  let hud = null;

  const sendBridgeCmd = (payload) => {
    try {
      doc.dispatchEvent(new CustomEvent('__pih_cmd', { detail: JSON.stringify(payload) }));
    } catch {
      // ignore
    }
  };

  const ctx = {
    config,
    state,
    dom,
    storage,
    sendBridgeCmd,
    isAlive: () => state.alive,
    saveConfig: () => storage.saveConfig(config),
    setNote: (msg) => {
      state.lastNote = msg;
      hud?.render();
    },
    pushEvent: (tone, text) => {
      const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      state.events.unshift({ tone, text, time });
      if (state.events.length > 40) state.events.length = 40;
      hud?.render();
    },
    rememberLastHunt: (hunt, meta = null) => {
      if (!hunt) return;
      const slug = hunt.slug || state.bridge.lastActiveHuntSlug || state.lastHunt?.slug || null;
      state.lastHunt = { ...hunt, slug };
      if (slug) state.bridge.lastActiveHuntSlug = slug;
      if (meta) state.lastMarkerMeta = meta;
      storage.setJson(STORAGE_KEYS.LAST_HUNT, {
        hunt: state.lastHunt,
        meta: state.lastMarkerMeta,
        updatedAt: Date.now(),
      });
    },
    withModalLock: async (label, fn, { force = false } = {}) => {
      if (!state.alive || (config.paused && !force)) return null;
      if (!force && dom.isInSpecialArena()) return null;
      if (!force && config.capture.shinyGuard && state.shinyOnScreen) return null;
      if (state.modalLock) return null;

      state.modalLock = label;
      ctx.setNote(`${label}...`);
      try {
        return await fn();
      } finally {
        state.modalLock = null;
        hud?.render();
      }
    },
    renderHud: () => {
      hud?.render();
      syncGameOverlays(ctx);
    },
    syncOverlays: () => syncGameOverlays(ctx),
  };

  let reactiveRecoveryTimer = null;
  const scheduleReactiveRecovery = () => {
    if (reactiveRecoveryTimer || !state.alive || config.paused || !config.centerRecovery.enabled) return;
    const waitMs = Math.max(2, Number(config.centerRecovery.idleWaitSec) || 5) * 1000 + 250;
    reactiveRecoveryTimer = setTimeout(() => {
      reactiveRecoveryTimer = null;
      if (state.alive && !config.paused && config.centerRecovery.enabled) {
        void tickCenterRecovery(ctx);
      }
    }, waitMs);
  };

  // Escuta atualizações em tempo real vindas da ponte MAIN (`page-bridge.js`)
  const onBridgeState = (ev) => {
    if (!state.alive) return;
    let data;
    try {
      data = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;

    const prevNoCentro = state.bridge.noCentro;
    state.bridge.socketReady = Boolean(data.socketReady);
    if (data.hasState) state.bridge.hasState = true;
    if (data.level != null) state.bridge.level = data.level;
    if (data.activeId !== undefined) state.bridge.activeId = data.activeId;
    if ('huntSlug' in data) state.bridge.huntSlug = data.huntSlug;
    if (data.lastActiveHuntSlug) {
      state.bridge.lastActiveHuntSlug = data.lastActiveHuntSlug;
    }
    if ('noCentro' in data) state.bridge.noCentro = Boolean(data.noCentro);
    if ('inSpecial' in data) state.bridge.inSpecial = Boolean(data.inSpecial);
    if (data.centroLivreEm != null) state.bridge.centroLivreEm = Number(data.centroLivreEm) || 0;
    if (Array.isArray(data.huntsLiberadas)) state.bridge.huntsLiberadas = data.huntsLiberadas;
    if (data.captureBoost != null) state.bridge.captureBoost = Number(data.captureBoost) || 1;
    if (Array.isArray(data.hunts) && data.hunts.length > 0) state.bridge.hunts = data.hunts;
    if (data.teamCount != null) state.bridge.teamCount = data.teamCount;
    if ('teamAllDead' in data) state.bridge.teamAllDead = Boolean(data.teamAllDead);
    if ('teamNeedsHeal' in data) state.bridge.teamNeedsHeal = Boolean(data.teamNeedsHeal);
    if (Array.isArray(data.teamDetails)) state.bridge.teamDetails = data.teamDetails;
    if (Array.isArray(data.collectionDetails)) state.bridge.collectionDetails = data.collectionDetails;
    if (data.boxBestBySpecies && typeof data.boxBestBySpecies === 'object') {
      state.bridge.boxBestBySpecies = data.boxBestBySpecies;
    }
    if (Array.isArray(data.boxSameSpeciesCandidates)) {
      state.bridge.boxSameSpeciesCandidates = data.boxSameSpeciesCandidates;
    }
    if (data.pokemonMeta && typeof data.pokemonMeta === 'object') {
      state.bridge.pokemonMeta = data.pokemonMeta;
    }
    if (data.balls && typeof data.balls === 'object') {
      state.bridge.balls = data.balls;
    }
    if (data.gold != null && Number.isFinite(Number(data.gold))) {
      state.bridge.gold = Number(data.gold);
    }
    if (Array.isArray(data.ballCatalog) && data.ballCatalog.length > 0) {
      state.bridge.ballCatalog = data.ballCatalog;
    }
    if (Array.isArray(data.caidos)) {
      state.bridge.caidos = data.caidos;
      if (!config.paused && data.caidos.length > 0) {
        processBridgeCaidos(ctx);
      }
    }
    if (data.combatLeftMs != null) state.bridge.combatLeftMs = Number(data.combatLeftMs) || 0;
    if ('queue' in data) state.bridge.queue = data.queue || null;

    if (state.bridge.queue?.active) {
      if (state.bridge.queue.stage === 'waiting_combat') {
        const s = state.bridge.queue.combatLeftMs > 0 ? ` (${(state.bridge.queue.combatLeftMs / 1000).toFixed(1)}s)` : '';
        const dest =
          state.bridge.queue.mode === 'switch_hunt'
            ? 'trocar de rota'
            : state.bridge.queue.mode === 'team_ops_and_return'
              ? 'trocar equipe no Centro'
              : 'ir ao Centro';
        state.lastNote = `⏳ Na fila: aguardando sair de combate${s} p/ ${dest}...`;
      } else if (state.bridge.queue.stage === 'going_center') {
        state.lastNote =
          state.bridge.queue.mode === 'team_ops_and_return'
            ? '🏥 Fora de combate! Indo ao Centro atualizar equipe...'
            : '🏥 Fora de combate! Indo ao Centro Pokémon...';
      } else if (state.bridge.queue.stage === 'swapping_team') {
        state.lastNote = '⬆️ Trocando Pokémon do Box na Equipe...';
      } else if (state.bridge.queue.stage === 'healing' || state.bridge.queue.stage === 'returning') {
        state.lastNote =
          state.bridge.queue.mode === 'switch_hunt'
            ? '🚀 Entrando na rota selecionada...'
            : state.bridge.queue.mode === 'team_ops_and_return'
              ? '🚀 Equipe atualizada! Voltando para a hunt...'
              : '✨ Curando equipe no Centro e retornando à hunt...';
      }
      hud?.render();
      return;
    }

    if (state.bridge.noCentro) {
      state.shinyOnScreen = false;
      if (!prevNoCentro) {
        if (!state.centerDetectedAt) state.centerDetectedAt = Date.now();
        scheduleReactiveRecovery();
      }
    } else if (state.bridge.huntSlug) {
      state.wasInHunt = true;
      state.centerDetectedAt = null;
      const cat = state.bridge.hunts.find((h) => h.slug === state.bridge.huntSlug);
      ctx.rememberLastHunt(
        {
          key: cat ? `${cat.nome} · nível ${cat.nivel}` : state.bridge.huntSlug,
          slug: state.bridge.huntSlug,
          targetName: cat?.nome || state.lastHunt?.targetName || state.bridge.huntSlug,
          targetLevel: cat?.nivel || state.lastHunt?.targetLevel || 1,
        },
        state.lastMarkerMeta
      );
    }

    hud?.render();
    syncGameOverlays(ctx);
  };

  const onBridgeBattleEv = (ev) => {
    if (!state.alive) return;
    let data;
    try {
      data = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
    } catch {
      return;
    }
    if (!data || !data.kind) return;

    if (data.kind === 'centro') {
      state.bridge.hasState = true;
      state.bridge.noCentro = true;
      state.shinyOnScreen = false;
      // Só contabiliza morte/wipe se o servidor informou motivo === 'morte' (idas manuais/fila não contam como morte!)
      if (data.motivo === 'morte') {
        state.wasInHunt = false;
        state.stats.wipes++;
        state.wipeTimestamps.push(Date.now());
        if (!state.centerDetectedAt) state.centerDetectedAt = Date.now();
        ctx.pushEvent('warn', '🏥 Equipe derrotada — preparando cura no Centro Pokémon...');
      } else if (!state.bridge.queue?.active) {
        if (!state.centerDetectedAt) state.centerDetectedAt = Date.now();
      }
      if (!state.bridge.queue?.active) {
        scheduleReactiveRecovery();
      }
      hud?.render();
    } else if (data.kind === 'healTripDone') {
      state.centerDetectedAt = null;
      state.stats.centerReturns++;
      state.lastAllyHealAt = Date.now();
      ctx.pushEvent('ok', '🏥 Fila concluída: equipe curada no Centro e de volta à hunt!');
      ctx.setNote('Equipe 100% curada e de volta ao combate!');
      if (
        state.switchLowestAfterHeal ||
        config.team.healWhenAlliesDead ||
        config.team.rotationMode === 'equilibrar' ||
        config.team.rotationMode === 'meta_nivel'
      ) {
        state.switchLowestAfterHeal = false;
        setTimeout(() => {
          if (!state.alive || config.paused || state.bridge.noCentro) return;
          const trainee = pickPostHealTrainee(state.bridge.teamDetails || [], config.team);
          if (trainee && String(trainee.id) !== String(state.bridge.activeId)) {
            sendBridgeCmd({ cmd: 'team.active', pokemonId: trainee.id });
            state.lastTeamSwapAt = Date.now();
            ctx.pushEvent('info', `⚖️ Pós-cura: colocando ${trainee.nome} (Nv ${trainee.level}) para upar!`);
          }
        }, 400);
      }
    } else if (data.kind === 'huntSwitchDone') {
      state.centerDetectedAt = null;
      const cat = state.bridge.hunts.find((h) => h.slug === data.slug);
      const nome = cat ? `${cat.nome} (Nv ${cat.nivel})` : data.slug;
      ctx.pushEvent('ok', `🗺️ Rota alterada para: ${nome}`);
      ctx.setNote(`Farmando em ${nome}`);
    } else if (data.kind === 'goCenterDone') {
      state.centerDetectedAt = null;
      ctx.pushEvent('ok', '🏥 Chegou ao Centro Pokémon e curou a equipe!');
      ctx.setNote('Parado no Centro Pokémon com HP cheio.');
    } else if (data.kind === 'teamOpsDone') {
      state.centerDetectedAt = null;
      state.lastBoxUpgradeAt = Date.now();
      const suffix = data.slug ? ' e de volta à hunt!' : ' no Centro Pokémon!';
      ctx.pushEvent('ok', `✅ ${data.label || 'Equipe atualizada'}${suffix}`);
      ctx.setNote(`✅ Equipe atualizada${suffix}`);
    } else if (data.kind === 'teamOpsWarn') {
      state.lastBoxUpgradeAt = Date.now();
      if (data.boxId) {
        // Coloca este Pokémon do Box em pausa de 5 minutos para impedir loop Centro <-> Hunt!
        state.failedBoxUpgradeUntil.set(String(data.boxId), Date.now() + 5 * 60 * 1000);
      }
      ctx.pushEvent('warn', `⚠️ Troca pausada (5 min): ${data.reason || 'remoção cancelada por segurança.'}`);
      ctx.setNote(`⚠️ ${data.reason || 'Troca pausada por segurança.'}`);
    } else if (data.kind === 'healedNeedDomReturn') {
      void tickCenterRecovery(ctx, { immediate: true });
    } else if (data.kind === 'queueCancelled') {
      ctx.setNote('Fila de ida ao Centro cancelada.');
    } else if (data.kind === 'queueExpired') {
      ctx.pushEvent('warn', '⏳ Fila de ida ao Centro expirou (combate contínuo > 90s).');
      ctx.setNote('Fila expirou — tente novamente.');
    } else if (data.kind === 'semItens') {
      ctx.pushEvent('warn', '⚠️ Auto-hunt nativo parou por falta de itens — assumindo controle...');
    } else if (data.kind === 'hunt' && data.slug) {
      state.bridge.noCentro = false;
      state.bridge.huntSlug = data.slug;
      state.bridge.lastActiveHuntSlug = data.slug;
      state.wasInHunt = true;
      state.centerDetectedAt = null;
      const cat = state.bridge.hunts.find((h) => h.slug === data.slug);
      ctx.rememberLastHunt(
        {
          key: `${data.nome || cat?.nome || data.slug} · nível ${cat?.nivel || 1}`,
          slug: data.slug,
          targetName: data.nome || cat?.nome || data.slug,
          targetLevel: cat?.nivel || 1,
        },
        state.lastMarkerMeta
      );
      hud?.render();
    } else if (data.kind === 'capturado' && data.species) {
      const isShiny = Boolean(data.shiny || data.pokemon?.shiny);
      recordCaptureEvent(ctx, { source: 'bridge', count: 1, isShiny });
      const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      state.captureHistory.unshift({
        time,
        species: data.species,
        level: data.level || data.pokemon?.level || 1,
        shiny: isShiny,
        pokemon: data.pokemon || null,
      });
      if (state.captureHistory.length > 30) state.captureHistory.length = 30;
      if (isShiny) {
        ctx.pushEvent('shiny', `✨ SHINY CAPTURADO: ${data.species} (Nv ${data.level})!`);
      }
      void handleTargetCaptured(ctx, data.species, data.pokemon || null);
      hud?.render();
    }
  };

  doc.addEventListener('__pih_state', onBridgeState);
  doc.addEventListener('__pih_battle_ev', onBridgeBattleEv);

  hud = createHudController(ctx);
  hud.mount();

  // Sincroniza estado inicial com a ponte da página e carrega tipos das espécies para o recomendador de hunts
  sendBridgeCmd({ cmd: 'ping' });
  void loadSpeciesTypeCatalog().then(() => {
    hud?.render();
    syncGameOverlays(ctx);
  });

  const snap = dom.readSessionPanel();
  if (snap) state.lastPanelCaptures = snap.capturas;
  const currentHunt = dom.getCurrentHunt();
  if (currentHunt) {
    state.wasInHunt = true;
    ctx.rememberLastHunt(currentHunt, state.lastMarkerMeta);
  }
  ensureCaptureObservers(ctx);
  tickTelemetry(ctx);

  const checkGameVersionBanner = () => {
    const banner = dom.$(SEL.versionWarning);
    if (banner && dom.isVisible(banner) && !config.paused) {
      ctx.setNote('⚠️ Nova versão do jogo detectada — recarregue a página!');
    }
  };

  // Loop rápido (1.8s): telemetria, observadores, cura & retorno do Centro Pokémon
  state.timers.push(
    setInterval(() => {
      if (!state.alive) return;
      try {
        if (!state.bridge.socketReady) sendBridgeCmd({ cmd: 'ping' });
        ensureCaptureObservers(ctx);
        tickTelemetry(ctx);
        checkGameVersionBanner();
        void tickCenterRecovery(ctx);
        hud.render();
        syncGameOverlays(ctx);
      } catch (err) {
        console.warn('[PokeIdle Companion] tick error:', err);
      }
    }, 1800)
  );

  // Loop médio (5s): rotação de equipe, cura se colegas morreram, evolução, promoção do Box, guardar repetidos e auto-compra
  state.timers.push(
    setInterval(() => {
      if (!state.alive) return;
      tickTeamRotation(ctx);
      tickTeamHealCheck(ctx);
      tickAutoBuyBalls(ctx, { force: false });
      void tickAutoEvolve(ctx);
      void runBoxUpgrades(ctx, { force: false });
      void runDuplicateStorage(ctx, { force: false });
    }, 5000)
  );

  // Loop lento (15s): progressão automática de rota por nível, limpeza da Box e bônus diários grátis
  state.timers.push(
    setInterval(() => {
      if (!state.alive) return;
      void tickAutoAdvanceHunt(ctx);
      void runBoxCleanup(ctx, { force: false });
      void tickDailyPass(ctx, false);
      void tickFreePrey(ctx, false);
    }, 15000)
  );

  const getStatusSnapshot = () => {
    const poke = dom.getActivePokemon();
    const hunt = dom.getCurrentHunt();
    const metrics = computeLiveMetrics(state.session);
    const capMetrics = computeCaptureRateMetrics(state.captureTracker);
    const liveCapRate = capMetrics.capturesPerHour > 0 ? capMetrics.capturesPerHour : metrics.capturesPerHour;
    return {
      paused: config.paused,
      lastNote: state.lastNote,
      pokemon: poke ? `${poke.name} Nv ${poke.level} (${poke.hpPercent ?? 100}% HP)` : 'Aguardando...',
      location: hunt
        ? `${hunt.targetName} · Nv ${hunt.targetLevel}`
        : dom.isAtPokemonCenter()
          ? '🏥 Centro Pokémon'
          : 'Fora de hunt',
      xpPerHour: metrics.xpPerHour > 0 ? formatCompactPt(metrics.xpPerHour) : '—',
      capturesPerHour:
        liveCapRate > 0
          ? `${formatRatePerHour(liveCapRate)} (${capMetrics.totalCaptures})`
          : capMetrics.totalCaptures > 0
            ? `${capMetrics.totalCaptures} cap.`
            : '—',
      targetSummary:
        config.capture.targetModeEnabled && config.capture.targetSpecies.trim()
          ? `${config.capture.targetSpecies.trim()} (${config.capture.targetCapturedCount}/${config.capture.targetGoalCount})`
          : 'Desligado',
    };
  };

  if (globalThis.chrome?.runtime?.onMessage) {
    globalThis.chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return false;
      if (msg.type === 'PIH_GET_STATUS') {
        sendResponse(getStatusSnapshot());
        return true;
      }
      if (msg.type === 'PIH_TOGGLE_PAUSE') {
        config.paused = !config.paused;
        ctx.saveConfig();
        ctx.setNote(config.paused ? 'Pausado via popup.' : 'Retomado via popup!');
        sendResponse(getStatusSnapshot());
        return true;
      }
      if (msg.type === 'PIH_RESET_HUD') {
        hud.resetPosition();
        sendResponse(getStatusSnapshot());
        return true;
      }
      return false;
    });
  }

  const stop = () => {
    state.alive = false;
    if (reactiveRecoveryTimer) clearTimeout(reactiveRecoveryTimer);
    doc.removeEventListener('__pih_state', onBridgeState);
    doc.removeEventListener('__pih_battle_ev', onBridgeBattleEv);
    if (state.throwTimer) clearTimeout(state.throwTimer);
    state.timers.forEach(clearInterval);
    state.timers = [];
    state.caidosObserver?.disconnect();
    state.logObserver?.disconnect();
    applyEcoMode(doc, false);
    clearGameOverlays(doc);
    hud?.unmount();
  };

  const api = { ctx, stop, getStatusSnapshot };
  win.__pihCompanionInstance = api;
  return api;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !globalThis.__PIH_TEST_ENV__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => bootPokeIdleCompanion(window, document), { once: true });
  } else {
    bootPokeIdleCompanion(window, document);
  }
}
