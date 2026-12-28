import { normalizeText } from '../core/utils.js';
import { ratePokemonStats } from './pokemon-rater.js';

const pauseMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const DUPLICATE_CRITERIA = {
  rank: 'Melhor Rank / Nota',
  iv: 'Maior IV (%)',
  level: 'Maior Nível',
  potencia: 'Maior Potência',
};

function getSpeciesKey(pk) {
  if (!pk) return '';
  if (pk.speciesId != null && pk.speciesId !== '') return `sp:${pk.speciesId}`;
  const norm = normalizeText(pk.nome || pk.name || '');
  return norm ? `nm:${norm}` : '';
}

function getMetricVector(pk, criterion) {
  const rated = ratePokemonStats(pk);
  const rankScore = rated.score != null ? rated.score : rated.ivPct != null ? rated.ivPct : 0;
  const ivTotal = rated.ivTotal != null ? rated.ivTotal : 0;
  const level = Number(pk.level) || 1;
  const potencia = rated.potencia != null ? rated.potencia : 1;
  const nota = rated.nota != null ? rated.nota : 0;

  if (criterion === 'iv') {
    return [ivTotal, rankScore, nota, level, potencia];
  }
  if (criterion === 'level') {
    return [level, rankScore, ivTotal, nota, potencia];
  }
  if (criterion === 'potencia') {
    return [potencia, rankScore, ivTotal, nota, level];
  }
  // default: 'rank'
  return [rankScore, nota, ivTotal, potencia, level];
}

export function comparePokemonsByCriterion(a, b, criterion = 'rank') {
  const va = getMetricVector(a, criterion);
  const vb = getMetricVector(b, criterion);
  for (let i = 0; i < va.length; i++) {
    if (vb[i] !== va[i]) return vb[i] - va[i];
  }
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

function formatMetricSummary(pk, criterion) {
  const rated = ratePokemonStats(pk);
  if (criterion === 'level') return `Nv ${pk.level || 1}`;
  if (criterion === 'iv') return rated.ivPct != null ? `IV ${rated.ivPct}%` : `Nv ${pk.level || 1}`;
  if (criterion === 'potencia') return `P${rated.potencia || 1} · Rank ${rated.rank}`;
  return `Rank ${rated.rank}${rated.nota != null ? ` (${rated.nota.toFixed(2)})` : ''}`;
}

/**
 * Planeja quais Pokémon repetidos devem ser guardados (enviados ao Depósito),
 * mantendo sempre o(s) mais forte(s) conforme o critério escolhido.
 */
export function planDuplicateStorage({
  teamDetails = [],
  collectionDetails = [],
  activeId = null,
  options = {},
} = {}) {
  const scope = options.scope || 'team';
  const criterion = options.criterion || 'rank';
  const keepCount = Math.max(1, Math.floor(Number(options.keepCount) || 1));
  const protectShiny = options.protectShiny !== false;

  const actions = [];

  // 1. Repetidos na Equipe (6 slots) -> tirar os mais fracos do time (team.move slot: null)
  if (scope === 'team' || scope === 'both') {
    const teamList = Array.isArray(teamDetails) ? teamDetails.filter((p) => p && p.id != null) : [];
    const groups = new Map();
    for (const pk of teamList) {
      const key = getSpeciesKey(pk);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(pk);
    }

    let remainingTeamCount = teamList.length;
    let remainingAliveCount = teamList.filter((p) => p.hp == null || Number(p.hp) > 0).length;
    const removedIds = new Set();

    for (const group of groups.values()) {
      if (group.length <= keepCount) continue;
      const sorted = [...group].sort((a, b) => comparePokemonsByCriterion(a, b, criterion));
      const keptBest = sorted[0];
      const candidates = sorted.slice(keepCount);

      for (const pk of candidates) {
        if (protectShiny && pk.shiny) continue;
        if (pk.anunciado || pk.ehTeste) continue;

        // Nunca deixar a equipe vazia nem remover o último Pokémon vivo do time
        if (remainingTeamCount <= 1) continue;
        const isAlive = pk.hp == null || Number(pk.hp) > 0;
        if (isAlive && remainingAliveCount <= 1) continue;

        let switchActiveTo = null;
        if (activeId != null && String(pk.id) === String(activeId)) {
          const replacement =
            (keptBest && (keptBest.hp == null || Number(keptBest.hp) > 0) ? keptBest : null) ||
            teamList.find(
              (t) =>
                String(t.id) !== String(pk.id) &&
                !removedIds.has(String(t.id)) &&
                (t.hp == null || Number(t.hp) > 0)
            ) ||
            keptBest;
          if (!replacement || String(replacement.id) === String(pk.id)) continue;
          switchActiveTo = replacement.id;
        }

        removedIds.add(String(pk.id));
        remainingTeamCount -= 1;
        if (isAlive) remainingAliveCount -= 1;

        actions.push({
          kind: 'team_to_depot',
          pokemon: pk,
          keptBest,
          switchActiveTo,
          reason: `${formatMetricSummary(pk, criterion)} < ${formatMetricSummary(keptBest, criterion)}`,
        });
      }
    }
  }

  // 2. Repetidos na Coleção -> mover os mais fracos para o Depósito (colecao.mover para: 'depot')
  if (scope === 'collection' || scope === 'both') {
    const colList = Array.isArray(collectionDetails)
      ? collectionDetails.filter((p) => p && p.id != null && p.slot == null)
      : [];
    const groups = new Map();
    for (const pk of colList) {
      const key = getSpeciesKey(pk);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(pk);
    }

    for (const group of groups.values()) {
      if (group.length <= keepCount) continue;
      const sorted = [...group].sort((a, b) => comparePokemonsByCriterion(a, b, criterion));
      const keptBest = sorted[0];
      const candidates = sorted.slice(keepCount);

      for (const pk of candidates) {
        if (protectShiny && pk.shiny) continue;
        if (pk.anunciado || pk.ehTeste) continue;

        actions.push({
          kind: 'collection_to_depot',
          pokemon: pk,
          keptBest,
          switchActiveTo: null,
          reason: `${formatMetricSummary(pk, criterion)} < ${formatMetricSummary(keptBest, criterion)}`,
        });
      }
    }
  }

  return {
    actions,
    totalDuplicates: actions.length,
  };
}

export function getPendingDuplicateCount(ctx) {
  const { config, state } = ctx;
  const plan = planDuplicateStorage({
    teamDetails: state.bridge?.teamDetails || [],
    collectionDetails: state.bridge?.collectionDetails || [],
    activeId: state.bridge?.activeId ?? null,
    options: {
      scope: config.team.duplicateScope || 'team',
      criterion: config.team.duplicateCriterion || 'rank',
      keepCount: config.team.duplicateKeepCount || 1,
      protectShiny: config.team.duplicateProtectShiny !== false,
    },
  });
  return plan.totalDuplicates;
}

export async function runDuplicateStorage(ctx, { force = false } = {}) {
  const { config, state, dom, sendBridgeCmd } = ctx;
  if (!state.alive) return { moved: 0 };
  if (!force && (config.paused || !config.team.autoStoreDuplicates)) return { moved: 0 };
  if (state.duplicateRunBusy) return { moved: 0 };

  const now = Date.now();
  if (!force && now - (state.lastDuplicateRunAt || 0) < 12000) return { moved: 0 };
  if (!force && (dom.isInSpecialArena() || state.shinyOnScreen || state.bridge?.queue?.active)) {
    return { moved: 0 };
  }

  if (!state.bridge?.socketReady || !state.bridge?.hasState) {
    if (force) {
      ctx.setNote('Aguardando dados da conta — dê F5 (1x) para sincronizar.');
    }
    return { moved: 0 };
  }

  const plan = planDuplicateStorage({
    teamDetails: state.bridge.teamDetails || [],
    collectionDetails: state.bridge.collectionDetails || [],
    activeId: state.bridge.activeId ?? null,
    options: {
      scope: config.team.duplicateScope || 'team',
      criterion: config.team.duplicateCriterion || 'rank',
      keepCount: config.team.duplicateKeepCount || 1,
      protectShiny: config.team.duplicateProtectShiny !== false,
    },
  });

  if (plan.actions.length === 0) {
    if (force) {
      ctx.setNote('Nenhum Pokémon repetido mais fraco para guardar.');
    }
    return { moved: 0 };
  }

  if (state.bridge?.queue?.active) {
    if (force) ctx.setNote('Já existe uma ação em fila — aguarde concluir ou cancele.');
    return { moved: 0 };
  }

  state.duplicateRunBusy = true;
  state.lastDuplicateRunAt = now;
  let moved = 0;

  try {
    const batch = plan.actions.slice(0, 6);
    const teamOps = [];
    const colOps = [];
    const teamSummaries = [];

    for (const act of batch) {
      if (act.kind === 'team_to_depot') {
        if (act.switchActiveTo != null) {
          teamOps.push({ t: 'team.active', pokemonId: act.switchActiveTo });
        }
        teamOps.push({ t: 'team.move', pokemonId: act.pokemon.id, slot: null });
        teamSummaries.push(`${act.pokemon.nome} Nv ${act.pokemon.level} (${act.reason})`);
        moved += 1;
      } else if (act.kind === 'collection_to_depot') {
        colOps.push(act);
      }
    }

    // Coleção -> Depósito não precisa ir ao Centro Pokémon
    for (const act of colOps) {
      if (!state.alive) break;
      sendBridgeCmd({ cmd: 'colecao.mover', pokemonId: act.pokemon.id, para: 'depot' });
      moved += 1;
      state.stats.duplicatesStored = (state.stats.duplicatesStored || 0) + 1;
      ctx.pushEvent(
        'ok',
        `📦 Guardou ${act.pokemon.nome} Nv ${act.pokemon.level} (Coleção → Depósito: ${act.reason})`
      );
      await pauseMs(220);
    }

    // Equipe -> Depósito usa a fila segura do Centro Pokémon (sai de combate -> Centro -> guarda -> volta p/ hunt!)
    if (teamOps.length > 0) {
      state.stats.duplicatesStored = (state.stats.duplicatesStored || 0) + teamSummaries.length;
      const label = `Guardar repetido(s): ${teamSummaries.slice(0, 2).join(', ')}`;
      const returnSlug = state.bridge.noCentro
        ? null
        : state.bridge.huntSlug || state.bridge.lastActiveHuntSlug || null;
      sendBridgeCmd({ cmd: 'teamOps.queue', ops: teamOps, returnSlug, label });
      ctx.pushEvent('info', `📦 Na fila do Centro para guardar: ${teamSummaries.join(' · ')}`);
      ctx.setNote(
        state.bridge.noCentro
          ? `📦 Guardando ${teamSummaries.length} repetido(s) da equipe...`
          : `⏳ Na fila: indo ao Centro guardar ${teamSummaries.length} repetido(s) e voltar à hunt...`
      );
    } else if (moved > 0) {
      ctx.setNote(`📦 ${moved} Pokémon repetido(s) guardado(s)!`);
    }
  } finally {
    state.duplicateRunBusy = false;
    ctx.renderHud?.();
  }

  return { moved };
}

/**
 * Planeja promoções automáticas da Box/Coleção para a Equipe:
 * para cada Pokémon na Equipe, verifica se existe um exemplar da MESMA espécie
 * fora da equipe (Box/Depósito/Coleção) estritamente mais forte segundo o critério escolhido.
 */
export function planBoxUpgradesForTeam({
  teamDetails = [],
  boxCandidates = [],
  activeId = null,
  options = {},
} = {}) {
  const criterion = options.criterion || 'rank';
  const protectShiny = options.protectShiny !== false;
  const skipBoxIds = options.skipBoxIds instanceof Set ? options.skipBoxIds : new Set();

  const teamList = Array.isArray(teamDetails) ? teamDetails.filter((p) => p && p.id != null) : [];
  const boxList = Array.isArray(boxCandidates)
    ? boxCandidates.filter(
        (p) =>
          p &&
          p.id != null &&
          p.slot == null &&
          !p.anunciado &&
          !p.ehTeste &&
          !skipBoxIds.has(String(p.id))
      )
    : [];

  if (teamList.length === 0 || boxList.length === 0) {
    return { upgrades: [], totalUpgrades: 0 };
  }

  // Agrupa candidatos do Box por espécie, ordenados do mais forte para o mais fraco
  const boxBySpecies = new Map();
  for (const pk of boxList) {
    // Nunca promover um Pokémon desmaiado para o lugar de um vivo
    if (pk.hp != null && Number(pk.hp) <= 0) continue;
    const key = getSpeciesKey(pk);
    if (!key) continue;
    if (!boxBySpecies.has(key)) boxBySpecies.set(key, []);
    boxBySpecies.get(key).push(pk);
  }
  for (const arr of boxBySpecies.values()) {
    arr.sort((a, b) => comparePokemonsByCriterion(a, b, criterion));
  }

  // Ordena a equipe do mais fraco para o mais forte dentro de cada espécie para melhorar primeiro o pior slot
  const usedBoxIds = new Set();
  const usedSlots = new Set(teamList.map((p) => Number(p.slot)).filter((s) => Number.isFinite(s) && s >= 0));
  const findFreeSlot = () => {
    for (let s = 0; s < 6; s++) {
      if (!usedSlots.has(s)) return s;
    }
    return null;
  };

  const upgrades = [];

  for (const teamPk of teamList) {
    if (protectShiny && teamPk.shiny) continue;
    const key = getSpeciesKey(teamPk);
    if (!key) continue;
    const candidates = boxBySpecies.get(key);
    if (!candidates || candidates.length === 0) continue;

    const bestBox = candidates.find((c) => !usedBoxIds.has(String(c.id)));
    if (!bestBox) continue;

    // Só promove se o exemplar do Box for ESTRITAMENTE mais forte no critério principal
    // (com margem mínima para evitar loop entre Pokémon com mesma nota / empate de arredondamento)
    const vBox = getMetricVector(bestBox, criterion);
    const vTeam = getMetricVector(teamPk, criterion);
    const minDelta = criterion === 'rank' ? 0.5 : 0.001;
    const strictlyBetterPrimary = vBox[0] > vTeam[0] + minDelta;
    if (!strictlyBetterPrimary) continue;
    if (criterion === 'rank') {
      const nBox = typeof bestBox.nota === 'number' ? bestBox.nota : null;
      const nTeam = typeof teamPk.nota === 'number' ? teamPk.nota : null;
      if (nBox != null && nTeam != null && nBox <= nTeam + 0.02) continue;
    }

    usedBoxIds.add(String(bestBox.id));
    const targetSlot = Number.isFinite(Number(teamPk.slot)) ? Number(teamPk.slot) : 0;
    const freeSlot = findFreeSlot();
    const isActive = activeId != null && String(teamPk.id) === String(activeId);

    // Se há slot livre (< 6 no time), coloca o novo antes de remover o antigo (100% seguro até com 1 Pokémon no time!)
    // Se o time está cheio (6 slots) e o substituído é o ativo, troca ativo temporariamente para outro vivo
    let tempActiveId = null;
    if (freeSlot == null && isActive) {
      const otherAlive = teamList.find(
        (t) => String(t.id) !== String(teamPk.id) && (t.hp == null || Number(t.hp) > 0)
      );
      if (!otherAlive) continue;
      tempActiveId = otherAlive.id;
    }

    upgrades.push({
      teamPokemon: teamPk,
      boxPokemon: bestBox,
      targetSlot,
      freeSlot,
      wasActive: isActive,
      tempActiveId,
      reason: `${formatMetricSummary(bestBox, criterion)} > ${formatMetricSummary(teamPk, criterion)}`,
    });
  }

  return {
    upgrades,
    totalUpgrades: upgrades.length,
  };
}

function getActiveSkipBoxIds(state) {
  const map = state?.failedBoxUpgradeUntil;
  const skip = new Set();
  if (!(map instanceof Map)) return skip;
  const now = Date.now();
  for (const [id, until] of map.entries()) {
    if (until > now) skip.add(id);
    else map.delete(id);
  }
  return skip;
}

export function getPendingBoxUpgradeCount(ctx) {
  const { config, state } = ctx;
  const plan = planBoxUpgradesForTeam({
    teamDetails: state.bridge?.teamDetails || [],
    boxCandidates: state.bridge?.boxSameSpeciesCandidates || [],
    activeId: state.bridge?.activeId ?? null,
    options: {
      criterion: config.team.duplicateCriterion || 'rank',
      protectShiny: config.team.duplicateProtectShiny !== false,
      skipBoxIds: getActiveSkipBoxIds(state),
    },
  });
  return plan.totalUpgrades;
}

export async function runBoxUpgrades(ctx, { force = false } = {}) {
  const { config, state, dom, sendBridgeCmd } = ctx;
  if (!state.alive) return { upgraded: 0 };
  if (!force && (config.paused || !config.team.autoUpgradeFromBox)) return { upgraded: 0 };
  if (state.duplicateRunBusy) return { upgraded: 0 };

  const now = Date.now();
  if (!force && now - (state.lastBoxUpgradeAt || 0) < 30000) return { upgraded: 0 };
  if (!force && (dom.isInSpecialArena() || state.shinyOnScreen || state.bridge?.queue?.active)) {
    return { upgraded: 0 };
  }

  if (!state.bridge?.socketReady || !state.bridge?.hasState) {
    if (force) {
      ctx.setNote('Aguardando dados da conta — dê F5 (1x) para sincronizar.');
    }
    return { upgraded: 0 };
  }

  if (force && state.failedBoxUpgradeUntil instanceof Map) {
    state.failedBoxUpgradeUntil.clear();
  }

  const plan = planBoxUpgradesForTeam({
    teamDetails: state.bridge.teamDetails || [],
    boxCandidates: state.bridge.boxSameSpeciesCandidates || [],
    activeId: state.bridge.activeId ?? null,
    options: {
      criterion: config.team.duplicateCriterion || 'rank',
      protectShiny: config.team.duplicateProtectShiny !== false,
      skipBoxIds: force ? new Set() : getActiveSkipBoxIds(state),
    },
  });

  if (plan.upgrades.length === 0) {
    if (force) {
      ctx.setNote('Sua equipe já tem os exemplares mais fortes do Box!');
    }
    return { upgraded: 0 };
  }

  if (state.bridge?.queue?.active) {
    if (force) ctx.setNote('Já existe uma ação em fila — aguarde concluir ou cancele.');
    return { upgraded: 0 };
  }

  state.duplicateRunBusy = true;
  state.lastBoxUpgradeAt = now;
  let upgraded = 0;

  try {
    // Monta os frames de troca e envia pela fila segura do Centro Pokémon
    // (aguarda sair de combate -> vai ao Centro -> cura -> troca o Pokémon do Box -> volta p/ hunt!)
    const batch = plan.upgrades.slice(0, 3);
    const ops = [];
    const summaries = [];
    const boxIds = [];

    for (const up of batch) {
      boxIds.push(String(up.boxPokemon.id));
      const needsCollectionMove = !up.boxPokemon.naColecao;
      // Se o exemplar mais forte ainda está no Depósito (fora da Coleção), move para a Coleção antes de colocar no time!
      if (needsCollectionMove) {
        ops.push({ t: 'colecao.mover', pokemonId: up.boxPokemon.id, para: 'colecao' });
      }
      if (up.freeSlot != null) {
        const moveInFrame = { t: 'team.move', pokemonId: up.boxPokemon.id, slot: up.freeSlot };
        if (needsCollectionMove) moveInFrame._requireInCollectionId = up.boxPokemon.id;
        ops.push(moveInFrame);
        if (up.wasActive) {
          ops.push({
            t: 'team.active',
            pokemonId: up.boxPokemon.id,
            _requireInTeamId: up.boxPokemon.id,
          });
        }
        // Só remove o Pokémon antigo do time SE o servidor confirmar que o mais forte realmente entrou!
        ops.push({
          t: 'team.move',
          pokemonId: up.teamPokemon.id,
          slot: null,
          _requireInTeamId: up.boxPokemon.id,
        });
      } else {
        if (up.tempActiveId != null) {
          ops.push({ t: 'team.active', pokemonId: up.tempActiveId });
        }
        const removeOldFrame = { t: 'team.move', pokemonId: up.teamPokemon.id, slot: null };
        if (needsCollectionMove) removeOldFrame._requireInCollectionId = up.boxPokemon.id;
        ops.push(removeOldFrame);
        ops.push({ t: 'team.move', pokemonId: up.boxPokemon.id, slot: up.targetSlot });
        if (up.wasActive) {
          ops.push({
            t: 'team.active',
            pokemonId: up.boxPokemon.id,
            _requireInTeamId: up.boxPokemon.id,
          });
        }
      }
      upgraded += 1;
      summaries.push(`${up.boxPokemon.nome} Nv ${up.boxPokemon.level} (${up.reason})`);
    }

    if (ops.length > 0) {
      state.stats.boxUpgrades = (state.stats.boxUpgrades || 0) + upgraded;
      const returnSlug = state.bridge.noCentro
        ? null
        : state.bridge.huntSlug || state.bridge.lastActiveHuntSlug || null;
      const label = `Promover do Box: ${summaries.slice(0, 2).join(', ')}`;
      sendBridgeCmd({ cmd: 'teamOps.queue', ops, boxIds, returnSlug, label });
      ctx.pushEvent('info', `⬆️ Na fila do Centro para promover do Box: ${summaries.join(' · ')}`);
      ctx.setNote(
        state.bridge.noCentro
          ? `⬆️ Promovendo ${upgraded} Pokémon do Box para a Equipe...`
          : `⏳ Na fila: saindo de combate p/ ir ao Centro trocar pelo mais forte do Box...`
      );
    }
  } finally {
    state.duplicateRunBusy = false;
    ctx.renderHud?.();
  }

  return { upgraded };
}
