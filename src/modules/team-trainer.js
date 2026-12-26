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
    const minSafeLv = Math.max(1, (huntLevel || 1) - 2);
    const candidates = eligible
      .filter((p) => p.level >= minSafeLv && p.hpPercent >= (teamCfg.minTrainHpPct || 75))
      .sort((a, b) => a.level - b.level || (a.power ?? 0) - (b.power ?? 0));

    if (candidates.length > 0 && !candidates[0].isActive && candidates[0].level + 1 < (active.level ?? 1)) {
      return {
        target: candidates[0],
        reason: `⚖️ Equilibrar equipe: treinando ${candidates[0].name} (Nv ${candidates[0].level})`,
      };
    }
    // Se o ativo está preso num nível onde ninguém mais aguenta e há alguém muito mais forte caso ativo esteja ferido
    if (activeRow && active.level < minSafeLv && strongest && !strongest.isActive) {
      return { target: strongest, reason: `🛡️ Rota forte: colocando ${strongest.name} (Nv ${strongest.level})` };
    }
  }

  return null;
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
  const team = dom.getTeamPokemons();
  const hunt = dom.getCurrentHunt();
  const trainerLv = dom.getTrainerInfo()?.level ?? null;
  const dayType = dom.getSeasonalDayType();

  const decision = chooseNextTeamPokemon(team, active, config.team, {
    trainerLevel: trainerLv,
    huntLevel: hunt?.targetLevel ?? 1,
    dayType,
  });

  if (!decision?.target) return;

  const clickEl = dom.$(SEL.teamRowInfo, decision.target.el) || decision.target.el;
  if (!dom.isVisible(clickEl)) return;

  clickEl.click();
  state.lastTeamSwapAt = now;
  state.stats.teamSwaps++;
  ctx.pushEvent('info', decision.reason);
  ctx.setNote(decision.reason);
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
