import { SEL } from '../core/constants.js';
import { normalizeText } from '../core/utils.js';

/**
 * Escolhe qual Pokémon da equipe deve entrar em campo de acordo com o modo configurado:
 * - 'equilibrar': treina o Pokémon elegível de menor nível, mas resgata (troca pro mais forte) se o HP cair abaixo de rescueHpPct.
 * - 'sazonal': troca para o mais forte que possua o Tipo do Dia Sazonal.
 * - 'meta_nivel': treina o Pokémon ativo até atingir targetLevelCap, depois passa pro próximo abaixo da meta.
 */
export function chooseNextTeamPokemon(team, active, teamCfg, { trainerLevel = null, huntLevel = 1, dayType = null } = {}) {
  if (!Array.isArray(team) || team.length < 2 || !active) return null;
  const mode = teamCfg?.rotationMode || 'off';
  if (mode === 'off') return null;

  const eligible = team.filter((p) => {
    if (p.hpPercent <= 0) return false;
    if (trainerLevel !== null && p.level > trainerLevel + 5) return false;
    return true;
  });
  if (eligible.length < 2) return null;

  const strongest = [...eligible].sort((a, b) => b.level - a.level || (b.power ?? 0) - (a.power ?? 0))[0];
  const activeRow = team.find((p) => p.isActive) || null;

  // Resgate automático de HP baixo em qualquer modo de treino!
  const rescueHp = Number(teamCfg.rescueHpPct) || 45;
  if (
    active.hpPercent !== null &&
    active.hpPercent < rescueHp &&
    strongest &&
    !strongest.isActive &&
    strongest.hpPercent >= 60
  ) {
    return { target: strongest, reason: `🛡️ Resgate: ${strongest.name} (${active.name} com ${active.hpPercent}% HP)` };
  }

  if (mode === 'sazonal') {
    if (!dayType || active.types?.includes(dayType)) return null;
    const matching = eligible
      .filter((p) => !p.isActive && p.types?.includes(dayType) && p.hpPercent >= (teamCfg.minTrainHpPct || 75))
      .sort((a, b) => b.level - a.level || (b.power ?? 0) - (a.power ?? 0));
    if (matching.length > 0) {
      return { target: matching[0], reason: `🌤️ Bônus do Dia (${dayType}): ${matching[0].name}` };
    }
    return null;
  }

  if (mode === 'meta_nivel') {
    const cap = Math.max(2, Number(teamCfg.targetLevelCap) || 25);
    if ((active.level ?? 1) < cap && (active.hpPercent === null || active.hpPercent >= rescueHp)) {
      return null; // Ainda treinando rumo à meta
    }
    const belowCap = eligible
      .filter((p) => !p.isActive && p.level < cap && p.hpPercent >= (teamCfg.minTrainHpPct || 75))
      .sort((a, b) => b.level - a.level); // pega o mais próximo de fechar a meta primeiro
    if (belowCap.length > 0) {
      return {
        target: belowCap[0],
        reason: `🎯 Meta Nv ${cap}: trocando para ${belowCap[0].name} (Nv ${belowCap[0].level})`,
      };
    }
    return null;
  }

  if (mode === 'equilibrar') {
    // Permite treinar qualquer colega vivo com HP >= minTrainHpPct (o resgate por HP baixo já protege contra morte!)
    const candidates = eligible
      .filter((p) => p.hpPercent >= (teamCfg.minTrainHpPct || 75))
      .sort((a, b) => a.level - b.level || (a.power ?? 0) - (b.power ?? 0));

    if (candidates.length > 0 && !candidates[0].isActive && candidates[0].level + 1 < (active.level ?? 1)) {
      return {
        target: candidates[0],
        reason: `⚖️ Equilibrar equipe: treinando ${candidates[0].name} (Nv ${candidates[0].level})`,
      };
    }
  }

  return null;
}

/**
 * Detecta quando colegas de nível mais baixo desmaiaram OU foram resgatados com HP baixo
 * (ficando no banco abaixo de minTrainHpPct) enquanto um carry forte (ex: Venusaur Nv 160)
 * continua segurando a rota sozinho, evitando que a diferença de nível cresça infinitamente.
 */
export function shouldHealForDeadTeammates(team, teamCfg = {}) {
  if (!teamCfg?.healWhenAlliesDead) return null;
  if (!Array.isArray(team) || team.length < 2) return null;

  const rescueHp = Math.max(10, Number(teamCfg.rescueHpPct) || 45);
  const minTrainHp = Math.max(rescueHp, Number(teamCfg.minTrainHpPct) || 75);

  const isUnable = (p) => {
    const hp = Number(p.hpPercent);
    if (!Number.isFinite(hp)) return false;
    if (hp <= 0) return true;
    // Se caiu abaixo do resgate, ou está no banco abaixo do mínimo para voltar a treinar
    if (hp < rescueHp) return true;
    if (!p.isActive && hp < minTrainHp) return true;
    return false;
  };

  const alive = team.filter((p) => p && Number(p.hpPercent) > 0);
  const unable = team.filter((p) => p && isUnable(p));
  const ready = team.filter((p) => p && !isUnable(p));
  const dead = team.filter((p) => p && Number(p.hpPercent) <= 0);

  if (unable.length === 0 || alive.length === 0) return null;

  const mode = teamCfg.healAlliesMode || 'only_strongest_alive';
  if (mode === 'any_dead') {
    const woundedOnly = unable.length - dead.length;
    const statusTxt =
      dead.length > 0 && woundedOnly > 0
        ? `${dead.length} desmaiado(s) e ${woundedOnly} ferido(s)`
        : dead.length > 0
        ? `${dead.length} colega(s) desmaiado(s)`
        : `${woundedOnly} colega(s) resgatado(s) c/ HP baixo`;
    return {
      shouldHeal: true,
      deadCount: unable.length,
      reason: `🏥 ${statusTxt} — indo ao Centro curar p/ equilibrar XP!`,
    };
  }

  // Modo 'only_strongest_alive': se só restou 1 Pokémon apto (o carry) enquanto os outros morreram ou foram resgatados!
  if (ready.length <= 1 && alive.length >= 1) {
    const carry = ready[0] || alive[0];
    return {
      shouldHeal: true,
      deadCount: unable.length,
      reason: `🏥 Só ${carry.name} (Nv ${carry.level}) apto — indo ao Centro curar ${unable.length} colega(s)!`,
    };
  }

  if (teamCfg.rotationMode === 'meta_nivel') {
    const cap = Math.max(2, Number(teamCfg.targetLevelCap) || 25);
    const unableBelowCap = unable.filter((p) => (Number(p.level) || 1) < cap);
    const readyBelowCap = ready.filter((p) => (Number(p.level) || 1) < cap);
    if (unableBelowCap.length > 0 && readyBelowCap.length === 0) {
      return {
        shouldHeal: true,
        deadCount: unableBelowCap.length,
        reason: `🏥 Colegas abaixo da Meta Nv ${cap} sem HP p/ treinar — indo ao Centro curar!`,
      };
    }
  }

  return null;
}

export function pickPostHealTrainee(teamDetails = [], teamCfg = {}) {
  const alive = (Array.isArray(teamDetails) ? teamDetails : []).filter(
    (p) => p && p.id != null && (p.hp == null || Number(p.hp) > 0)
  );
  if (alive.length < 2) return null;

  if (teamCfg.rotationMode === 'meta_nivel') {
    const cap = Math.max(2, Number(teamCfg.targetLevelCap) || 25);
    const belowCap = alive
      .filter((p) => (Number(p.level) || 1) < cap)
      .sort((a, b) => (Number(a.level) || 1) - (Number(b.level) || 1));
    if (belowCap.length > 0) return belowCap[0];
  }

  const sorted = [...alive].sort((a, b) => (Number(a.level) || 1) - (Number(b.level) || 1));
  return sorted[0] || null;
}

export function evaluateEvolutionDialogRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, reason: 'requisitos não visíveis' };
  }
  if (rows.some((r) => /shiny/i.test(normalizeText(r.text)))) {
    return { ok: false, reason: 'usa Shiny Stone (protegido)' };
  }
  const missing = rows.filter((r) => !r.ok);
  if (missing.length > 0) {
    return { ok: false, reason: `falta ${missing.map((m) => m.text).join(', ')}` };
  }
  return { ok: true, reason: '' };
}

export function tickTeamRotation(ctx) {
  const { config, state, dom } = ctx;
  if (config.paused || config.team.rotationMode === 'off') return;
  if (state.modalLock || dom.isInSpecialArena()) return;

  const now = Date.now();
  if (now - (state.lastTeamSwapAt || 0) < 9000) return;

  const active = dom.getActivePokemon();
  let team = dom.getTeamPokemons();
  if (team.length < 2 && Array.isArray(state.bridge?.teamDetails) && state.bridge.teamDetails.length >= 2) {
    const activeId = state.bridge.activeId;
    team = state.bridge.teamDetails.map((p) => ({
      id: p.id,
      name: p.nome || '',
      level: Number(p.level) || 1,
      power: 0,
      types: [],
      hpPercent: p.maxHp > 0 && p.hp != null ? Math.round((p.hp / p.maxHp) * 100) : 100,
      isActive: activeId != null && String(p.id) === String(activeId),
      el: null,
    }));
  }
  const hunt = dom.getCurrentHunt();
  const trainerLv = dom.getTrainerInfo()?.level ?? null;
  const dayType = dom.getSeasonalDayType();

  const decision = chooseNextTeamPokemon(team, active, config.team, {
    trainerLevel: trainerLv,
    huntLevel: hunt?.targetLevel ?? 1,
    dayType,
  });

  if (!decision?.target) return;

  const clickEl = decision.target.el ? dom.$(SEL.teamRowInfo, decision.target.el) || decision.target.el : null;
  if (clickEl && dom.isVisible(clickEl)) {
    clickEl.click();
  } else if (state.bridge?.socketReady && decision.target.id != null) {
    ctx.sendBridgeCmd({ cmd: 'team.active', pokemonId: decision.target.id });
  } else {
    return;
  }

  state.lastTeamSwapAt = now;
  state.stats.teamSwaps++;
  ctx.pushEvent('info', decision.reason);
  ctx.setNote(decision.reason);
}

export function tickTeamHealCheck(ctx) {
  const { config, state, dom } = ctx;
  if (!state.alive || config.paused || !config.team.healWhenAlliesDead) return false;
  if (state.modalLock || dom.isInSpecialArena() || state.shinyOnScreen) return false;
  if (!state.bridge?.socketReady || state.bridge.noCentro || state.bridge.queue?.active) return false;

  const now = Date.now();
  // Cooldown mínimo de 25s entre viagens automáticas de cura de colegas
  if (now - (state.lastAllyHealAt || 0) < 25000) return false;

  const bridgeTeam = state.bridge.teamDetails || [];
  let team = [];
  if (bridgeTeam.length >= 2) {
    const activeId = state.bridge.activeId;
    team = bridgeTeam.map((p) => ({
      id: p.id,
      name: p.nome || '',
      level: Number(p.level) || 1,
      hpPercent: p.maxHp > 0 && p.hp != null ? Math.round((p.hp / p.maxHp) * 100) : 100,
      isActive: activeId != null && String(p.id) === String(activeId),
    }));
  } else {
    team = dom.getTeamPokemons();
  }

  const check = shouldHealForDeadTeammates(team, config.team);
  if (!check?.shouldHeal) return false;

  state.lastAllyHealAt = now;
  state.switchLowestAfterHeal = true;
  const returnSlug = state.bridge.huntSlug || state.bridge.lastActiveHuntSlug || state.lastHunt?.slug || null;
  ctx.sendBridgeCmd({ cmd: 'healTrip.start', slug: returnSlug });
  ctx.pushEvent('info', check.reason);
  ctx.setNote(check.reason);
  return true;
}

export async function tickAutoEvolve(ctx) {
  const { config, state, dom } = ctx;
  if (config.paused || !config.team.autoEvolve) return;
  if (state.modalLock || dom.getVisibleModal() || dom.isInSpecialArena() || state.shinyOnScreen) return;
  if (Date.now() < (state.nextEvolveCheckAt || 0)) return;

  const evolveBtn = dom.$(SEL.btnEvoluir);
  if (!evolveBtn || !dom.isInteractable(evolveBtn)) return;

  const active = dom.getActivePokemon();
  if (!active || normalizeText(active.name) === 'eevee') {
    state.nextEvolveCheckAt = Date.now() + 300_000;
    return;
  }

  await ctx.withModalLock('Verificando evolução', async () => {
    state.nextEvolveCheckAt = Date.now() + 300_000;
    evolveBtn.click();

    const confirmBtn = await dom.waitFor(
      () => {
        const b = dom.$(SEL.confirmarSim);
        return b && dom.isInteractable(b) ? b : null;
      },
      2400,
      90,
      ctx.isAlive
    );

    if (!confirmBtn) {
      if (dom.getVisibleModal()) await dom.closeActiveModal();
      return;
    }

    const dialog = confirmBtn.closest('.modal-caixa') || dom.getVisibleModal();
    const rows = dialog
      ? dom.$$(SEL.dlgReq, dialog).map((r) => ({
          ok: !r.classList.contains('falta'),
          text: (r.textContent || '').replace(/\s+/g, ' ').trim(),
        }))
      : [];

    const verdict = evaluateEvolutionDialogRows(rows);
    if (!verdict.ok) {
      const cancelBtn = dom.$(SEL.confirmarNao);
      if (cancelBtn && dom.isInteractable(cancelBtn)) cancelBtn.click();
      await dom.sleep(220);
      if (dom.getVisibleModal()) await dom.closeActiveModal();
      return;
    }

    confirmBtn.click();
    await dom.sleep(360);
    state.nextEvolveCheckAt = Date.now() + 20_000;
    state.stats.evolutions++;
    ctx.pushEvent('ok', `✨ ${active.name} evoluiu com sucesso!`);
    ctx.setNote(`${active.name} evoluído!`);
  });
}
