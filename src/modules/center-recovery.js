import { SEL } from '../core/constants.js';
import { normalizeText } from '../core/utils.js';
import { openMapModal, collectMapCandidates, travelToCandidate } from '../dom/map-navigator.js';
import { loadSpeciesTypeCatalog, rankHuntsForPokemon, isCatalogHuntUnlocked } from './hunt-advisor.js';

export function shouldRetreatToSaferRoute(wipeTimestamps, nowMs, maxWipes = 2, windowMin = 5) {
  const cutoff = nowMs - Math.max(1, windowMin) * 60_000;
  const recent = (wipeTimestamps || []).filter((ts) => ts >= cutoff);
  return {
    recentCount: recent.length,
    retreat: recent.length >= Math.max(1, maxWipes),
    trimmed: recent,
  };
}

/**
 * Escolhe o slug da hunt para retornar via ponte direta (`hunt.select`), suportando:
 * - retorno exato para a última hunt (`lastSlug`)
 * - recuo automático para uma rota mais fraca após wipes repetidos (`retreat: true`)
 * - fallback para a melhor hunt segura do catálogo se nenhuma anterior for conhecida
 */
export function selectRecoverySlugFromCatalog(
  hunts,
  {
    trainerLevel = 1,
    pokeLevel = 1,
    unlockedSlugs = [],
    lastSlug = null,
    lastHunt = null,
    retreat = false,
  } = {}
) {
  const list = Array.isArray(hunts) ? hunts : [];
  const safePokeLv = Math.max(1, Number(pokeLevel) || 1);
  const safeTrainerLv = Math.max(safePokeLv, Number(trainerLevel) || safePokeLv);
  const unlocked = list
    .filter((h) => isCatalogHuntUnlocked(h, safeTrainerLv, unlockedSlugs))
    .sort((a, b) => (Number(b.nivel) || 1) - (Number(a.nivel) || 1));

  const currentObj = lastSlug ? list.find((h) => h.slug === lastSlug) : null;

  if (retreat) {
    if (unlocked.length === 0) {
      return lastSlug
        ? { slug: lastSlug, nome: lastHunt?.targetName || lastSlug, nivel: lastHunt?.targetLevel || safePokeLv }
        : null;
    }
    const prevLv = currentObj?.nivel ?? lastHunt?.targetLevel ?? safePokeLv;
    const ceiling = Math.max(1, Math.min(safePokeLv, prevLv - 1));
    const safer = unlocked.filter((h) => h.nivel <= ceiling && h.slug !== lastSlug);
    if (safer.length > 0) return safer[0];
    return unlocked[unlocked.length - 1];
  }

  // Sem recuo: se já temos o slug exato da última hunt, retorna direto para ele!
  if (lastSlug) {
    return currentObj || { slug: lastSlug, nome: lastHunt?.targetName || lastSlug, nivel: lastHunt?.targetLevel || safePokeLv };
  }

  if (unlocked.length === 0) return null;

  // Tenta casar pelo nome da última hunt vista no DOM
  if (lastHunt?.targetName) {
    const needle = normalizeText(lastHunt.targetName);
    const byName = unlocked.filter(
      (h) =>
        normalizeText(h.nome).includes(needle) ||
        (Array.isArray(h.especies) && h.especies.some((e) => normalizeText(e.nome) === needle))
    );
    if (byName.length > 0) {
      return (lastHunt.targetLevel && byName.find((h) => h.nivel === lastHunt.targetLevel)) || byName[0];
    }
  }

  // Sem histórico: escolhe a hunt liberada mais alta até o nível do Pokémon ativo
  const safePool = unlocked.filter((h) => h.nivel <= safePokeLv);
  return safePool[0] || unlocked[unlocked.length - 1];
}

export function selectRecoveryCandidate(candidates, { lastHunt, lastMeta, pokeLevel, retreat = false } = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const safePokeLv = Number.isFinite(pokeLevel) ? pokeLevel : 1;

  if (retreat) {
    const prevLv = lastMeta?.areaLevel ?? lastHunt?.targetLevel ?? safePokeLv;
    const saferCeiling = Math.max(1, Math.min(safePokeLv, prevLv - 1));
    const safer = candidates.filter((c) => c.areaLevel <= saferCeiling);
    if (safer.length > 0) return safer[0];
    return candidates[candidates.length - 1];
  }

  if (lastMeta?.signature) {
    const bySig = candidates.find((c) => c.signature === lastMeta.signature);
    if (bySig) return bySig;
  }

  if (lastHunt?.targetName) {
    const needle = normalizeText(lastHunt.targetName);
    const byTarget = candidates.filter(
      (c) =>
        normalizeText(c.title).includes(needle) ||
        normalizeText(c.labelText).includes(needle) ||
        normalizeText(c.regionName).includes(needle)
    );
    if (byTarget.length > 0) {
      return (
        (lastHunt.targetLevel && byTarget.find((c) => c.areaLevel === lastHunt.targetLevel)) ||
        byTarget[0]
      );
    }
  }

  if (lastHunt?.targetLevel) {
    const byLevel = candidates.find((c) => c.areaLevel === lastHunt.targetLevel);
    if (byLevel) return byLevel;
  }

  const safeForPoke = candidates.filter((c) => c.areaLevel <= safePokeLv);
  return safeForPoke[0] || candidates[candidates.length - 1];
}

export async function healTeamAtCenter(ctx) {
  const { config, state, dom } = ctx;
  if (!config.centerRecovery.autoHealClick) return false;

  // 1) Cura primária via Ponte WebSocket da página (`centro.curar` — mesmo comando da Enfermeira do <canvas>)
  if (state.bridge.socketReady) {
    // Caso todos tenham morrido mas ainda não esteja marcado noCentro, solicita ida ao Centro primeiro
    if (!state.bridge.noCentro && dom.isTeamAllDead()) {
      const lockLeft = Math.max(0, (state.bridge.centroLivreEm || 0) - Date.now());
      if (lockLeft > 0 && lockLeft < 6000) await dom.sleep(lockLeft + 150);
      ctx.sendBridgeCmd({ cmd: 'centro.ir' });
      await dom.waitFor(() => state.bridge.noCentro, 2200, 120, ctx.isAlive);
    }

    ctx.sendBridgeCmd({ cmd: 'centro.curar' });
    // Aguarda o servidor devolver o patch com HP restaurado
    await dom.waitFor(
      () => !state.bridge.teamAllDead && !dom.isTeamAllDead(),
      2000,
      120,
      ctx.isAlive
    );
    await dom.sleep(320);
    return true;
  }

  // 2) Fallback por botão DOM caso exista em alguma tela
  const healBtn =
    dom.findClickableByText('Curar no Centro') ||
    dom.findClickableByText('Curar Equipe') ||
    dom.findClickableByText('Curar');
  if (healBtn) {
    healBtn.click();
    await dom.sleep(450);
    return true;
  }

  return false;
}

export function ensureNativeAutoReturnCheckbox(ctx) {
  const { config, dom } = ctx;
  if (!config.centerRecovery.keepNativeAutoReturn) return;
  const chk = dom.$(SEL.autoVoltarHuntChk);
  if (chk && chk.checked === false && dom.isInteractable(chk)) {
    chk.click();
  }
}

export async function tickCenterRecovery(ctx, { immediate = false } = {}) {
  const { config, state, dom } = ctx;
  if (!immediate && (config.paused || !config.centerRecovery.enabled)) {
    state.centerDetectedAt = null;
    return;
  }
  if (state.modalLock || dom.isInSpecialArena()) return;
  // Se a ponte já está executando uma ida agendada ao Centro ("em fila"), deixa a fila concluir sem conflitar
  if (!immediate && state.bridge?.queue?.active) return;

  const hunt = dom.getCurrentHunt();
  if (hunt && !immediate) {
    state.wasInHunt = true;
    state.centerDetectedAt = null;
    state.manualCenterHold = false;
    ctx.rememberLastHunt(hunt, state.lastMarkerMeta);
    ensureNativeAutoReturnCheckbox(ctx);
    return;
  }

  if (state.manualCenterHold && !immediate) return;

  const atCenter = Boolean(state.bridge?.noCentro) || dom.isAtPokemonCenter() || dom.isTeamAllDead();
  if (!atCenter && !immediate) {
    state.centerDetectedAt = null;
    return;
  }

  // Quando a ponte está conectada, curar e voltar via WebSocket não mexe em modais da tela — nunca bloqueia por modal!
  if (!immediate && !state.bridge.socketReady && dom.getVisibleModal()) return;

  if (!state.bridge.socketReady) {
    ctx.sendBridgeCmd({ cmd: 'ping' });
    if (dom.isTeamAllDead()) {
      ctx.setNote('⚠️ Dê F5 na página do jogo (1x) para ativar a Enfermeira do Centro!');
      return;
    }
  }

  const now = Date.now();
  if (!state.centerDetectedAt) {
    state.centerDetectedAt = now;
    if (state.wasInHunt) {
      state.wasInHunt = false;
      state.stats.wipes++;
      state.wipeTimestamps.push(now);
      ctx.pushEvent('warn', '🏥 Time enviado ao Centro Pokémon — preparando cura e retorno...');
    }
  }

  const waitMs = immediate ? 0 : Math.max(2, Number(config.centerRecovery.idleWaitSec) || 5) * 1000;
  const elapsed = now - state.centerDetectedAt;
  if (elapsed < waitMs) {
    const leftSec = Math.ceil((waitMs - elapsed) / 1000);
    ctx.setNote(`🏥 No Centro — curando e voltando em ${leftSec}s...`);
    return;
  }

  // Throttle de retentativa automática (3.5s) caso a primeira tentativa ainda esteja em cooldown de combate
  if (!immediate && now - (state.lastCenterAttemptAt || 0) < 3500) {
    return;
  }
  state.lastCenterAttemptAt = now;

  await ctx.withModalLock(
    'Curando e voltando à hunt',
    async () => {
      // Passo 1: Curar a equipe na Enfermeira!
      await healTeamAtCenter(ctx);
      ensureNativeAutoReturnCheckbox(ctx);

      const poke = dom.getActivePokemon();
      const trainerLv = dom.getTrainerInfo()?.level ?? poke?.level ?? 1;

      const wipeCheck = shouldRetreatToSaferRoute(
        state.wipeTimestamps,
        Date.now(),
        config.centerRecovery.maxWipes,
        config.centerRecovery.wipeWindowMin
      );
      state.wipeTimestamps = wipeCheck.trimmed;
      const retreat = Boolean(config.centerRecovery.smartFallbackOnWipes && wipeCheck.retreat);

      // Passo 2A: Retorno direto via Ponte (`hunt.select`) — rápido, sem abrir modal e funciona até com aba minimizada!
      if (state.bridge.socketReady) {
        const lastSlug =
          state.bridge.lastActiveHuntSlug ||
          state.lastHunt?.slug ||
          state.bridge.huntSlug ||
          null;

        let chosenCatalogHunt = null;
        if ((retreat || !lastSlug) && state.bridge.hunts.length > 0 && poke) {
          const catalog = await loadSpeciesTypeCatalog();
          const prevObj = lastSlug ? state.bridge.hunts.find((h) => h.slug === lastSlug) : null;
          const prevLv = prevObj?.nivel ?? state.lastHunt?.targetLevel ?? (poke.level || 1);
          const safeCeiling = retreat
            ? Math.max(1, Math.min(trainerLv, poke.level || 1, prevLv - 1))
            : Math.max(1, Math.min(trainerLv, poke.level || 1));
          const ranked = rankHuntsForPokemon(state.bridge.hunts, poke, {
            trainerLevel: trainerLv,
            unlockedSlugs: state.bridge.huntsLiberadas,
            maxLevel: safeCeiling,
            focusMode: retreat ? 'seguro' : config.grind.focusMode,
            preferTypeAdvantage: config.grind.preferTypeAdvantage,
            excludeSlug: retreat ? lastSlug : null,
            byId: catalog.byId,
            byName: catalog.byName,
          });
          if (ranked.length > 0) chosenCatalogHunt = ranked[0];
        }
        if (!chosenCatalogHunt) {
          chosenCatalogHunt = selectRecoverySlugFromCatalog(state.bridge.hunts, {
            trainerLevel: trainerLv,
            pokeLevel: poke?.level ?? 1,
            unlockedSlugs: state.bridge.huntsLiberadas,
            lastSlug,
            lastHunt: state.lastHunt,
            retreat,
          });
        }

        if (chosenCatalogHunt?.slug) {
          const lockLeft = Math.max(0, (state.bridge.centroLivreEm || 0) - Date.now());
          if (lockLeft > 0 && lockLeft < 8000) await dom.sleep(lockLeft + 200);

          await dom.sleep(350);
          ctx.sendBridgeCmd({ cmd: 'hunt.select', slug: chosenCatalogHunt.slug });

          let entered = await dom.waitFor(
            () => !state.bridge.noCentro && Boolean(state.bridge.huntSlug),
            1600,
            120,
            ctx.isAlive
          );

          // Segunda tentativa rápida caso o servidor ainda estivesse processando a cura
          if (!entered && state.bridge.noCentro && ctx.isAlive()) {
            ctx.sendBridgeCmd({ cmd: 'centro.curar' });
            await dom.sleep(500);
            ctx.sendBridgeCmd({ cmd: 'hunt.select', slug: chosenCatalogHunt.slug });
            entered = await dom.waitFor(
              () => !state.bridge.noCentro && Boolean(state.bridge.huntSlug),
              1800,
              120,
              ctx.isAlive
            );
          }

          if (entered) {
            state.centerDetectedAt = null;
            state.stats.centerReturns++;
            if (retreat) {
              state.wipeTimestamps = [];
              ctx.pushEvent('info', `🛡️ Equipe curada + Recuo seguro -> ${chosenCatalogHunt.nome} (Nv ${chosenCatalogHunt.nivel})`);
            } else {
              ctx.pushEvent('ok', `⚔️ Equipe curada + Retorno à hunt -> ${chosenCatalogHunt.nome}`);
            }
            ctx.setNote(`De volta ao combate: ${chosenCatalogHunt.nome}`);
          } else {
            ctx.setNote('Aguardando liberação do Centro para reentrar na hunt...');
          }
          return;
        }
      }

      // Passo 2B: Fallback abrindo o Modal do Mapa via DOM (agora com a equipe já curada!)
      const modal = await openMapModal(ctx);
      if (!modal) {
        ctx.setNote(
          state.bridge.socketReady
            ? 'Centro: recarregue (F5) 1x para carregar a lista de rotas.'
            : '⚠️ Dê F5 na página do jogo 1x para conectar a Enfermeira!'
        );
        state.centerDetectedAt = Date.now();
        return;
      }

      let candidates = [];
      try {
        candidates = await collectMapCandidates(ctx, modal, {
          poke,
          maxLevelOverride: retreat
            ? Math.max(1, poke?.level ?? 1)
            : Math.max(poke?.level ?? 1, (state.lastHunt?.targetLevel ?? 1) + 5),
          useTypeAdvantage: retreat && config.grind.preferTypeAdvantage,
        });
        if (candidates.length === 0) {
          candidates = await collectMapCandidates(ctx, modal, {
            poke,
            maxLevelOverride: 99999,
            useTypeAdvantage: false,
          });
        }
      } finally {
        await dom.closeActiveModal();
      }

      const chosen = selectRecoveryCandidate(candidates, {
        lastHunt: state.lastHunt,
        lastMeta: state.lastMarkerMeta,
        pokeLevel: poke?.level ?? 1,
        retreat,
      });

      if (!chosen) {
        ctx.setNote('Centro: nenhuma rota liberada encontrada.');
        state.centerDetectedAt = Date.now();
        return;
      }

      const traveled = await travelToCandidate(ctx, chosen);
      state.centerDetectedAt = null;
      if (traveled) {
        state.stats.centerReturns++;
        if (retreat) state.wipeTimestamps = [];
        ctx.pushEvent(
          retreat ? 'info' : 'ok',
          `${retreat ? '🛡️ Recuo seguro' : '⚔️ Retorno do Centro'} -> ${chosen.regionName} (Nv ${chosen.areaLevel})`
        );
        ctx.setNote(`De volta ao combate: ${chosen.regionName} Nv ${chosen.areaLevel}`);
      } else {
        ctx.setNote('Tentando reentrar na hunt...');
      }
    },
    { force: immediate }
  );
}
