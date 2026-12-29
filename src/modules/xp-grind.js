import { STORAGE_KEYS } from '../core/constants.js';
import { openMapModal, collectMapCandidates, travelToCandidate } from '../dom/map-navigator.js';
import { healTeamAtCenter } from './center-recovery.js';
import { loadSpeciesTypeCatalog, rankHuntsForPokemon, isCatalogHuntUnlocked } from './hunt-advisor.js';

export function createSessionRecord(hunt, poke, snap = null, markerMeta = null, now = Date.now()) {
  return {
    huntKey: hunt ? hunt.key : 'Centro / Fora',
    targetName: hunt ? hunt.targetName : 'Nenhum',
    targetLevel: hunt ? hunt.targetLevel : null,
    markerMeta,
    pokemonName: poke ? poke.name : 'Desconhecido',
    pokemonLevel: poke ? poke.level : null,
    startedAt: now,
    startSnap: snap,
    latestSnap: snap,
    logKills: 0,
    logCaptures: 0,
    logXp: 0,
    logGold: 0,
    minHpPct: poke?.hpPercent ?? 100,
  };
}

export function computeLiveMetrics(session, now = Date.now()) {
  if (!session) {
    return {
      elapsedSec: 0,
      kills: 0,
      killsPerMin: 0,
      captures: 0,
      capturesPerHour: 0,
      xpPerMin: 0,
      xpPerHour: 0,
      goldPerHour: 0,
      safe: true,
      source: 'none',
    };
  }
  const elapsedSec = Math.max(1, Math.floor((now - session.startedAt) / 1000));
  const minutes = elapsedSec / 60;

  const a = session.startSnap;
  const b = session.latestSnap || a;
  const usePanel = Boolean(a && b);

  if (usePanel) {
    const dKills = Math.max(0, b.abates - a.abates);
    const panelCaps =
      b.capturas != null && a.capturas != null ? Math.max(0, b.capturas - a.capturas) : 0;
    const dCaptures = panelCaps > 0 ? panelCaps : session.logCaptures || 0;
    const dXp = Math.max(0, b.xpPokemon - a.xpPokemon);
    const dGold = Math.max(0, b.gold - a.gold);
    const dRevives = Math.max(0, b.revivesUsados - a.revivesUsados);
    const dPotions = Math.max(0, b.pocoesUsadas - a.pocoesUsadas);

    const killsPerMin = +(dKills / minutes).toFixed(2);
    const capturesPerHour = dCaptures > 0 ? +((dCaptures / minutes) * 60).toFixed(1) : 0;
    const xpPerMin = Math.round(dXp / minutes);
    const xpPerHour = b.xpPokemonH > 0 ? b.xpPokemonH : xpPerMin * 60;
    const goldPerHour = b.goldH > 0 ? b.goldH : Math.round((dGold / minutes) * 60);
    const safe = dRevives === 0 && dPotions / minutes <= 2 && session.minHpPct >= 25;

    return {
      elapsedSec,
      kills: dKills,
      killsPerMin,
      captures: dCaptures,
      capturesPerHour,
      xpPerMin,
      xpPerHour,
      goldPerHour,
      safe,
      source: 'painel',
    };
  }

  const killsPerMin = +(session.logKills / minutes).toFixed(2);
  const dCaptures = session.logCaptures || 0;
  const capturesPerHour = dCaptures > 0 ? +((dCaptures / minutes) * 60).toFixed(1) : 0;
  const xpPerMin = Math.round(session.logXp / minutes);
  return {
    elapsedSec,
    kills: session.logKills,
    killsPerMin,
    captures: dCaptures,
    capturesPerHour,
    xpPerMin,
    xpPerHour: xpPerMin * 60,
    goldPerHour: Math.round((session.logGold / minutes) * 60),
    safe: session.minHpPct >= 30,
    source: 'log',
  };
}

export function scoreHuntMetrics(metrics, focusMode = 'xp') {
  if (!metrics || metrics.kills <= 0) return 0;
  const safetyWeight = metrics.safe ? 1 : 0.2;
  if (focusMode === 'seguro') {
    return (metrics.killsPerMin * 120 + metrics.xpPerMin * 0.5) * (metrics.safe ? 1.2 : 0.1);
  }
  if (focusMode === 'equilibrado') {
    return (metrics.xpPerMin * 0.7 + (metrics.goldPerHour / 60) * 0.3) * safetyWeight;
  }
  return metrics.xpPerMin * safetyWeight;
}

export function tickTelemetry(ctx) {
  const { state, dom } = ctx;
  const hunt = dom.getCurrentHunt();
  const poke = dom.getActivePokemon();
  const snap = dom.readSessionPanel();

  if (!state.session) {
    state.session = createSessionRecord(hunt, poke, snap, state.lastMarkerMeta);
    return;
  }

  const currHuntKey = hunt ? hunt.key : 'Centro / Fora';
  const currPokeName = poke ? poke.name : state.session.pokemonName;

  if (currHuntKey !== state.session.huntKey || (poke && currPokeName !== state.session.pokemonName)) {
    saveSessionBenchmark(ctx);
    state.session = createSessionRecord(hunt, poke, snap, state.lastMarkerMeta);
    return;
  }

  if (poke) {
    state.session.pokemonLevel = poke.level;
    if (poke.hpPercent !== null && poke.hpPercent < state.session.minHpPct) {
      state.session.minHpPct = poke.hpPercent;
    }
  }

  if (snap) {
    if (!state.session.startSnap || snap.abates < state.session.startSnap.abates) {
      state.session.startSnap = snap;
      state.session.startedAt = Date.now();
    }
    state.session.latestSnap = snap;
  }
}

export function saveSessionBenchmark(ctx) {
  const { state, storage } = ctx;
  const s = state.session;
  if (!s || !s.huntKey || s.huntKey === 'Centro / Fora') return;
  const m = computeLiveMetrics(s);
  if (m.elapsedSec < 15 || m.kills < 2) return;

  const history = storage.getJson(STORAGE_KEYS.BENCHMARKS, {});
  const key = `${s.pokemonName}__${s.huntKey}`;
  history[key] = {
    pokemon: s.pokemonName,
    pokemonLevel: s.pokemonLevel,
    huntKey: s.huntKey,
    xpPerHour: m.xpPerHour,
    killsPerMin: m.killsPerMin,
    capturesPerHour: m.capturesPerHour,
    safe: m.safe,
    updatedAt: Date.now(),
  };
  storage.setJson(STORAGE_KEYS.BENCHMARKS, history);
}

export async function goToRecommendedSlug(ctx, slug, label = '') {
  const { state } = ctx;
  if (!slug) return false;
  if (!state.bridge.socketReady) {
    ctx.setNote('⚠️ Dê F5 no jogo (1x) para trocar de rota pelo painel.');
    return false;
  }
  state.manualCenterHold = false;
  ctx.sendBridgeCmd({ cmd: 'huntSwitch.queue', slug });
  ctx.setNote(`⏳ Agendando ida para ${label || slug}...`);
  return true;
}

export async function goQuickBestXpHunt(ctx) {
  const { config, state, dom } = ctx;
  return ctx.withModalLock(
    'Buscando Hunt XP',
    async () => {
      // Se estiver no Centro com time desmaiado, cura antes de tentar viajar!
      if (dom.isAtPokemonCenter() || dom.isTeamAllDead()) {
        await healTeamAtCenter(ctx);
      }

      const poke = dom.getActivePokemon();
      if (!poke) {
        ctx.setNote('Nenhum Pokémon ativo detectado.');
        return false;
      }

      const margin = config.grind.focusMode === 'seguro' ? 0 : config.grind.maxLevelAbovePoke;
      const trainerLv = dom.getTrainerInfo()?.level ?? poke.level;
      const maxLv = Math.max(1, Math.min(trainerLv, poke.level + margin));

      // 1) Motor Elemental via Catálogo do jogo (instantâneo, usa multiplicador real 5.5x / 2.5x / 1x / 0.333x!)
      if (state.bridge.socketReady && state.bridge.hunts.length > 0) {
        const catalog = await loadSpeciesTypeCatalog();
        const ranked = rankHuntsForPokemon(state.bridge.hunts, poke, {
          trainerLevel: trainerLv,
          unlockedSlugs: state.bridge.huntsLiberadas,
          maxLevel: maxLv,
          focusMode: config.grind.focusMode,
          preferTypeAdvantage: config.grind.preferTypeAdvantage,
          byId: catalog.byId,
          byName: catalog.byName,
        });
        const best = ranked[0];
        if (best) {
          const lockLeft = Math.max(0, (state.bridge.centroLivreEm || 0) - Date.now());
          if (lockLeft > 0 && lockLeft < 8000) {
            ctx.setNote(`Aguardando sair de combate (${(lockLeft / 1000).toFixed(1)}s)...`);
            await dom.sleep(lockLeft + 200);
          }
          ctx.sendBridgeCmd({ cmd: 'hunt.select', slug: best.slug });
          const entered = await dom.waitFor(
            () => state.bridge.huntSlug === best.slug && !state.bridge.noCentro,
            2600,
            120,
            ctx.isAlive
          );
          if (entered) {
            state.lastAdvancePokeLevel = poke.level;
            ctx.pushEvent('ok', `🚀 Melhor rota (${best.offMult}× dano): ${best.nome} (Nv ${best.nivel})`);
            ctx.setNote(`Farmando em ${best.nome} Nv ${best.nivel} (${best.offMult}× dano)`);
            return true;
          }
        }
      }

      // 2) Fallback via Modal do Mapa (DOM) caso o catálogo da ponte ainda não esteja carregado
      const modal = await openMapModal(ctx);
      if (modal) {
        let candidates = [];
        try {
          if (config.grind.preferTypeAdvantage && poke.types.length > 0) {
            candidates = await collectMapCandidates(ctx, modal, {
              poke,
              maxLevelOverride: maxLv,
              useTypeAdvantage: true,
            });
          }
          if (candidates.length === 0) {
            candidates = await collectMapCandidates(ctx, modal, {
              poke,
              maxLevelOverride: maxLv,
              useTypeAdvantage: false,
            });
          }
        } finally {
          await dom.closeActiveModal();
        }

        if (candidates.length > 0) {
          const best = candidates[0];
          ctx.setNote(`Indo para ${best.regionName} (Nv ${best.areaLevel})...`);
          const ok = await travelToCandidate(ctx, best);
          if (ok) {
            state.lastAdvancePokeLevel = poke.level;
            state.session = createSessionRecord(dom.getCurrentHunt(), dom.getActivePokemon(), dom.readSessionPanel(), best);
            ctx.pushEvent('ok', `🚀 Melhor rota selecionada: ${best.regionName} (Nv ${best.areaLevel})`);
            ctx.setNote(`Farmando em ${best.regionName} Nv ${best.areaLevel}`);
            return true;
          }
        }
      }

      ctx.setNote('Nenhuma rota compatível encontrada (ou em combate).');
      return false;
    },
    { force: true }
  );
}

export async function benchmarkBestXpHunt(ctx) {
  const { config, state, dom } = ctx;
  return ctx.withModalLock(
    'Testando Melhores Hunts',
    async () => {
      if (dom.isAtPokemonCenter() || dom.isTeamAllDead()) {
        await healTeamAtCenter(ctx);
      }

      const poke = dom.getActivePokemon();
      if (!poke) return null;

      const modal = await openMapModal(ctx);
      if (!modal) return null;

      let candidates = [];
      try {
        if (config.grind.preferTypeAdvantage && poke.types.length > 0) {
          candidates = await collectMapCandidates(ctx, modal, { poke, useTypeAdvantage: true });
        }
        if (candidates.length < 2) {
          const broad = await collectMapCandidates(ctx, modal, { poke, useTypeAdvantage: false });
          for (const c of broad) {
            if (!candidates.some((x) => x.signature === c.signature)) candidates.push(c);
          }
        }
      } finally {
        await dom.closeActiveModal();
      }

      const toTest = candidates.slice(0, 3);
      if (toTest.length === 0) {
        ctx.setNote('Sem rotas candidatas para testar.');
        return null;
      }

      const results = [];
      const secPerArea = Math.max(12, Math.min(60, Number(config.grind.benchmarkSec) || 22));

      for (let i = 0; i < toTest.length; i++) {
        if (!ctx.isAlive() || (config.capture.shinyGuard && state.shinyOnScreen)) break;
        const cand = toTest[i];
        ctx.setNote(`Medindo ${i + 1}/${toTest.length}: ${cand.regionName} Nv${cand.areaLevel}...`);

        const ok = await travelToCandidate(ctx, cand);
        if (!ok) continue;

        state.session = createSessionRecord(dom.getCurrentHunt(), dom.getActivePokemon(), dom.readSessionPanel(), cand);
        let aborted = false;
        const endAt = Date.now() + secPerArea * 1000;

        while (Date.now() < endAt && ctx.isAlive()) {
          await dom.sleep(1000);
          if (config.capture.shinyGuard && state.shinyOnScreen) return null;
          tickTelemetry(ctx);
          ctx.renderHud();
          const livePoke = dom.getActivePokemon();
          if (livePoke?.hpPercent !== null && livePoke.hpPercent < 25) {
            aborted = true;
            break;
          }
        }

        const metrics = computeLiveMetrics(state.session);
        const safe = !aborted && metrics.safe && metrics.kills > 0;
        const score = Math.round(scoreHuntMetrics({ ...metrics, safe }, config.grind.focusMode));
        results.push({ cand, metrics, safe, score });
      }

      if (results.length === 0) return null;
      results.sort((a, b) => b.score - a.score);
      const safeOnes = results.filter((r) => r.safe);
      const winner = (safeOnes.length > 0 ? safeOnes : results)[0];

      await travelToCandidate(ctx, winner.cand);
      state.lastAdvancePokeLevel = dom.getActivePokemon()?.level ?? poke.level;
      state.session = createSessionRecord(dom.getCurrentHunt(), dom.getActivePokemon(), dom.readSessionPanel(), winner.cand);
      ctx.pushEvent(
        'ok',
        `🏆 Campeã (${config.grind.focusMode}): ${winner.cand.regionName} Nv${winner.cand.areaLevel} (${winner.metrics.xpPerMin} XP/min)`
      );
      ctx.setNote(`Melhor Hunt: ${winner.cand.regionName} Nv${winner.cand.areaLevel}`);
      return winner;
    },
    { force: true }
  );
}

export async function tickAutoAdvanceHunt(ctx) {
  const { config, state, dom } = ctx;
  if (config.paused || !config.grind.autoAdvanceOnLevel) return;
  if (state.modalLock || dom.isInSpecialArena() || dom.getVisibleModal() || state.shinyOnScreen) return;
  if (!dom.getCurrentHunt()) return;

  const poke = dom.getActivePokemon();
  if (!poke?.level) return;

  if (state.lastAdvancePokeLevel === null) {
    state.lastAdvancePokeLevel = poke.level;
    return;
  }

  const step = Math.max(1, Number(config.grind.levelStep) || 5);
  if (poke.level >= state.lastAdvancePokeLevel + step && Date.now() - (state.lastAutoAdvanceAt || 0) >= 120_000) {
    state.lastAutoAdvanceAt = Date.now();
    state.lastAdvancePokeLevel = poke.level;
    ctx.pushEvent('info', `📈 ${poke.name} subiu +${step} níveis — avançando rota...`);
    await goQuickBestXpHunt(ctx);
  }
}
