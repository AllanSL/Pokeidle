import { normalizeText } from '../core/utils.js';
import { ratePokemonStats, meetsMinRank } from './pokemon-rater.js';
import { getSpeciesRarity } from './hunt-advisor.js';

const pauseCleanMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Pokédex oficial de Lendários, Míticos, Ultra Beasts e Paradoxos (Gen 1–9)
export const LEGENDARY_MYTHICAL_DEX = new Set([
  // Gen 1
  144, 145, 146, 150, 151,
  // Gen 2
  243, 244, 245, 249, 250, 251,
  // Gen 3
  377, 378, 379, 380, 381, 382, 383, 384, 385, 386,
  // Gen 4
  480, 481, 482, 483, 484, 485, 486, 487, 488, 489, 490, 491, 492, 493,
  // Gen 5
  494, 638, 639, 640, 641, 642, 643, 644, 645, 646, 647, 648, 649,
  // Gen 6
  716, 717, 718, 719, 720, 721,
  // Gen 7 (Lendários, Míticos & Ultra Beasts)
  772, 773, 785, 786, 787, 788, 789, 790, 791, 792, 793, 794, 795, 796, 797, 798, 799, 800, 801, 802, 803, 804, 805, 806, 807, 808, 809,
  // Gen 8
  888, 889, 890, 891, 892, 893, 894, 895, 896, 897, 898, 905,
  // Gen 9 (Lendários, Míticos & Paradoxos especiais)
  1001, 1002, 1003, 1004, 1007, 1008, 1009, 1010, 1014, 1015, 1016, 1017, 1020, 1021, 1022, 1023, 1024, 1025,
]);

export function baseDexFromSpeciesId(speciesId) {
  const id = Number(speciesId);
  if (!Number.isFinite(id) || id <= 0) return null;
  if (id >= 13000 && id < 14000) return id - 13000;
  if (id >= 14000 && id < 15000) return id % 1000;
  if (id > 9000 && id < 10000) return id - 9000;
  if (id >= 3000 && id < 4000) return id - 3000;
  if (id >= 4000 && id < 13000) return id % 1000;
  return id;
}

export function isMegaSpeciesId(speciesId) {
  const id = Number(speciesId);
  if (!Number.isFinite(id) || id <= 0) return false;
  return (id >= 3000 && id < 4000) || (id > 9000 && id < 10000) || (id >= 13000 && id < 14000);
}

/**
 * Converte o índice compacto `state.bridge.pokemonMeta` em objetos completos de Pokémon
 * (incluindo os flags de proteção enviados pela ponte).
 */
export function buildAllPokemonsFromMeta(pokemonMeta = {}) {
  const out = [];
  if (!pokemonMeta || typeof pokemonMeta !== 'object') return out;
  for (const [id, arr] of Object.entries(pokemonMeta)) {
    if (!Array.isArray(arr)) continue;
    const flags = Number(arr[11]) || 0;
    const ivsArr = Array.isArray(arr[9]) ? arr[9] : null;
    out.push({
      id: Number.isFinite(Number(id)) ? Number(id) : id,
      iv: arr[0],
      potencia: arr[1],
      qualidade: arr[2],
      nota: arr[3],
      shiny: Boolean(arr[4]),
      nome: arr[5] || '',
      level: Number(arr[6]) || 1,
      slot: arr[7] != null ? Number(arr[7]) : null,
      speciesId: arr[8] ?? null,
      ivs: ivsArr
        ? { hp: ivsArr[0], atk: ivsArr[1], def: ivsArr[2], spAtk: ivsArr[3], spDef: ivsArr[4], speed: ivsArr[5] }
        : null,
      naColecao: Boolean(arr[10]),
      anunciado: Boolean(flags & 1),
      ehTeste: Boolean(flags & 2),
      starter: Boolean(flags & 4),
      heldItemId: flags & 8 ? 1 : 0,
      mega: Boolean(flags & 16),
      hasTmOrRefino: Boolean(flags & 32),
      lendario: Boolean(flags & 64),
    });
  }
  return out;
}

/**
 * Retorna a lista de motivos pelos quais um Pokémon NÃO pode ser vendido na limpeza da Box.
 */
export function getSellProtectionReasons(pk, { protectPotencia4 = true, rarityLookup = getSpeciesRarity } = {}) {
  const reasons = [];
  if (!pk || typeof pk !== 'object') return ['inválido'];

  if (pk.slot != null) reasons.push('equipe');
  if (pk.naColecao || pk.colecao || pk.travado) reasons.push('coleção');
  if (pk.anunciado || pk.ehTeste) reasons.push('anunciado');
  if (pk.shiny) reasons.push('shiny');
  if (pk.starter === true) reasons.push('inicial');
  if (Number(pk.heldItemId) > 0) reasons.push('item equipado');
  if (pk.hasTmOrRefino || pk.tmElemental || pk.zmove || pk.zMove || pk.tmAoe || pk.aoe) {
    reasons.push('TM/refino');
  }

  const spId = Number(pk.speciesId ?? pk.pokeId);
  const dex = baseDexFromSpeciesId(spId);
  const catalogRarity = typeof rarityLookup === 'function' ? rarityLookup(spId, pk.nome || '') : '';
  const rarity = String(pk.rarity || catalogRarity || '').toUpperCase();
  const isLegendOrMythic = Boolean(
    pk.lendario ||
      pk.mitico ||
      pk.legendary ||
      pk.mythic ||
      rarity === 'LEGENDARY' ||
      rarity === 'MYTHIC' ||
      (dex != null && LEGENDARY_MYTHICAL_DEX.has(dex))
  );
  if (isLegendOrMythic) reasons.push('lendário/mítico');

  if (pk.mega || pk.isMega || pk.megaDeDex != null || isMegaSpeciesId(spId)) {
    reasons.push('mega');
  }

  if ((Number(pk.level) || 1) > 100) reasons.push('nível > 100');

  if (protectPotencia4 && Number(pk.potencia) >= 4) {
    reasons.push(`P${Math.floor(Number(pk.potencia))}`);
  }

  return reasons;
}

function speciesGroupKey(pk) {
  if (pk.speciesId != null && pk.speciesId !== '') return `sp:${pk.speciesId}`;
  const norm = normalizeText(pk.nome || '');
  return norm ? `nm:${norm}` : `id:${pk.id}`;
}

/**
 * Planeja quais Pokémon do Depósito estão abaixo do Rank mínimo (`minKeepRank`) e podem ser vendidos
 * com segurança — sempre protegendo Equipe, Coleção, Shinies, Lendários, Míticos, Megas, P4/P5, etc.
 */
export function planBoxCleanup(allPokemons = [], options = {}) {
  const minKeepRank = options.minKeepRank || 'A';
  const protectPotencia4 = options.protectPotencia4 !== false;
  const keepOnePerSpecies = options.keepOnePerSpecies !== false;
  const rarityLookup = options.rarityLookup || getSpeciesRarity;

  const list = Array.isArray(allPokemons) ? allPokemons.filter((p) => p && p.id != null) : [];
  if (list.length === 0) {
    return { toSell: [], protectedCount: 0, keptByRankCount: 0, keptSpeciesGuardCount: 0 };
  }

  // Se keepOnePerSpecies está ligado, identifica o melhor exemplar de cada espécie (entre Equipe + Coleção + Depósito)
  const bestIdBySpecies = new Map();
  if (keepOnePerSpecies) {
    const groups = new Map();
    for (const pk of list) {
      const k = speciesGroupKey(pk);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(pk);
    }
    for (const [k, group] of groups.entries()) {
      const sorted = [...group].sort((a, b) => {
        // Prioriza quem já está na Equipe ou Coleção para ser o "exemplar mantido"
        const locA = a.slot != null ? 2 : a.naColecao ? 1 : 0;
        const locB = b.slot != null ? 2 : b.naColecao ? 1 : 0;
        if (locB !== locA) return locB - locA;
        const rA = ratePokemonStats(a);
        const rB = ratePokemonStats(b);
        const nA = rA?.nota ?? (rA?.score ?? 0) / 40;
        const nB = rB?.nota ?? (rB?.score ?? 0) / 40;
        if (nB !== nA) return nB - nA;
        return (Number(b.level) || 1) - (Number(a.level) || 1);
      });
      if (sorted[0]) bestIdBySpecies.set(k, String(sorted[0].id));
    }
  }

  const toSell = [];
  let protectedCount = 0;
  let keptByRankCount = 0;
  let keptSpeciesGuardCount = 0;

  for (const pk of list) {
    // Só contabiliza proteção para Pokémon fora da equipe (no Depósito/Coleção)
    const reasons = getSellProtectionReasons(pk, { protectPotencia4, rarityLookup });
    if (reasons.length > 0) {
      if (pk.slot == null) protectedCount++;
      continue;
    }

    const rated = ratePokemonStats(pk);
    // Sem nota/score confiável: NUNCA vende às cegas!
    if (!rated || rated.score == null || rated.rank === '?') {
      protectedCount++;
      continue;
    }

    // Se atinge ou supera o Rank mínimo configurado, MANTÉM!
    if (meetsMinRank(rated.rank, minKeepRank)) {
      keptByRankCount++;
      continue;
    }

    // Se "Manter pelo menos 1 de cada espécie" estiver ligado e este for o melhor/único exemplar da espécie, MANTÉM!
    if (keepOnePerSpecies && bestIdBySpecies.get(speciesGroupKey(pk)) === String(pk.id)) {
      keptSpeciesGuardCount++;
      continue;
    }

    toSell.push({
      pokemon: pk,
      rated,
    });
  }

  // Vende primeiro os de menor nota/rank
  toSell.sort((a, b) => (a.rated.score ?? 0) - (b.rated.score ?? 0));

  return {
    toSell,
    protectedCount,
    keptByRankCount,
    keptSpeciesGuardCount,
  };
}

export function getBoxCleanupPreview(ctx) {
  const { config, state } = ctx;
  const all = buildAllPokemonsFromMeta(state.bridge?.pokemonMeta || {});
  return planBoxCleanup(all, {
    minKeepRank: config.team.cleanBelowRank || 'A',
    protectPotencia4: config.team.cleanProtectPotencia4 !== false,
    keepOnePerSpecies: config.team.cleanKeepOnePerSpecies !== false,
  });
}

export async function runBoxCleanup(ctx, { force = false } = {}) {
  const { config, state, dom, sendBridgeCmd } = ctx;
  if (!state.alive) return { sold: 0 };
  if (!force && (config.paused || !config.team.autoCleanBox)) return { sold: 0 };
  if (state.boxCleanBusy) return { sold: 0 };

  const now = Date.now();
  if (!force && now - (state.lastBoxCleanAt || 0) < 45000) return { sold: 0 };
  if (!force && (dom.isInSpecialArena() || state.shinyOnScreen || state.bridge?.queue?.active)) {
    return { sold: 0 };
  }

  if (!state.bridge?.socketReady || !state.bridge?.hasState) {
    if (force) ctx.setNote('Aguardando dados da conta — dê F5 (1x) para sincronizar.');
    return { sold: 0 };
  }

  const minKeepRank = config.team.cleanBelowRank || 'A';
  const plan = getBoxCleanupPreview(ctx);

  if (plan.toSell.length === 0) {
    if (force) {
      ctx.setNote(`Nenhum Pokémon elegível abaixo de Rank ${minKeepRank} no Depósito.`);
    }
    return { sold: 0 };
  }

  state.boxCleanBusy = true;
  state.lastBoxCleanAt = now;
  let sold = 0;

  try {
    const maxBatch = force ? 40 : 12;
    const batch = plan.toSell.slice(0, maxBatch);
    for (const item of batch) {
      if (!state.alive) break;
      const pid = Number(item.pokemon.id);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      sendBridgeCmd({ cmd: 'shop.sellPokemon', pokemonId: pid });
      sold += 1;
      state.stats.boxSold = (state.stats.boxSold || 0) + 1;
      await pauseCleanMs(160);
    }

    if (sold > 0) {
      const remaining = Math.max(0, plan.toSell.length - sold);
      const moreTxt = remaining > 0 ? ` (${remaining} restante(s))` : '';
      ctx.pushEvent(
        'ok',
        `🧹 Limpeza da Box: vendeu ${sold} Pokémon abaixo de Rank ${minKeepRank}${moreTxt}.`
      );
      ctx.setNote(`🧹 ${sold} Pokémon fraco(s) vendido(s) do Depósito!`);
    }
  } finally {
    state.boxCleanBusy = false;
    ctx.renderHud?.();
  }

  return { sold };
}
