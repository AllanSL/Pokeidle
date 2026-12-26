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

  state.duplicateRunBusy = true;
  state.lastDuplicateRunAt = now;
  let moved = 0;

  try {
    const batch = plan.actions.slice(0, 6);
    for (const act of batch) {
      if (!state.alive) break;
      if (act.kind === 'team_to_depot') {
        if (act.switchActiveTo != null) {
          sendBridgeCmd({ cmd: 'team.active', pokemonId: act.switchActiveTo });
          await pauseMs(240);
        }
        sendBridgeCmd({ cmd: 'team.move', pokemonId: act.pokemon.id, slot: null });
      } else if (act.kind === 'collection_to_depot') {
        sendBridgeCmd({ cmd: 'colecao.mover', pokemonId: act.pokemon.id, para: 'depot' });
      }
      moved += 1;
      state.stats.duplicatesStored = (state.stats.duplicatesStored || 0) + 1;
      const where = act.kind === 'team_to_depot' ? 'Equipe → Depósito' : 'Coleção → Depósito';
      ctx.pushEvent(
        'ok',
        `📦 Guardou ${act.pokemon.nome} Nv ${act.pokemon.level} (${where}: ${act.reason})`
      );
      await pauseMs(220);
    }

    if (moved > 0) {
      ctx.setNote(`📦 ${moved} Pokémon repetido(s) mais fraco(s) guardado(s)!`);
    }
  } finally {
    state.duplicateRunBusy = false;
    ctx.renderHud?.();
  }

  return { moved };
}
