import { TYPE_CHART, HUNT_AMP } from '../core/constants.js';
import { canonicalizeType, normalizeText, xpBaseByLevel } from '../core/utils.js';

export function isCatalogHuntUnlocked(hunt, trainerLevel = 0, unlockedSlugs = []) {
  if (!hunt || !hunt.slug) return false;
  if (String(hunt.area || '').toLowerCase() === 'outland') return false;
  if (trainerLevel > 0 && Number(hunt.nivel || 0) > trainerLevel) return false;
  if (hunt.requer && Array.isArray(unlockedSlugs) && unlockedSlugs.length > 0) {
    if (!unlockedSlugs.includes(String(hunt.slug))) return false;
  }
  return true;
}

let speciesCachePromise = null;
let speciesMapById = new Map();
let speciesMapByName = new Map();
let speciesParentOf = new Set();

export const CATCH_STAGE_FACTOR = Object.freeze({ 20: 2.8669, 40: 3.5745, 100: 4.4681 });
export const BRANCHED_EVOLUTIONS = Object.freeze({
  44: [45, 182], // Gloom -> Vileplume / Bellossom
  61: [62, 186], // Poliwhirl -> Poliwrath / Politoed
  79: [80, 199], // Slowpoke -> Slowbro / Slowking
  133: [134, 135, 136, 196, 197, 470, 471, 700], // Eevee
  236: [106, 107, 237], // Tyrogue
  265: [266, 268], // Wurmple
  281: [282, 475], // Kirlia
  290: [291, 292], // Nincada
  361: [362, 478], // Snorunt
  366: [367, 368], // Clamperl
});

export const CATCH_BALL_DEFS = Object.freeze([
  { ballId: 1, key: 'poke', short: 'P', dot: '🔴', label: 'Poké Ball', eff: 1 },
  { ballId: 2, key: 'great', short: 'G', dot: '🔵', label: 'Great Ball', eff: 2 },
  { ballId: 3, key: 'super', short: 'S', dot: '🟢', label: 'Super Ball', eff: 3 },
  { ballId: 4, key: 'ultra', short: 'U', dot: '🟡', label: 'Ultra Ball', eff: 4 },
  { ballId: 5, key: 'beast', short: 'B', dot: '🟣', label: 'Beast Ball', eff: 8 },
]);

/**
 * Carrega o catálogo estático de espécies do próprio domínio do jogo (/assets/creatures.json)
 * apenas 1 vez por sessão para obter os tipos reais (type1/type2) de cada Pokémon das hunts.
 */
export function getSpeciesCatalogSize() {
  return speciesMapById.size;
}

export function getSpeciesRarity(speciesId, name = '') {
  const byId = speciesId != null ? speciesMapById.get(Number(speciesId)) : null;
  if (byId?.rarity) return byId.rarity;
  const byName = name ? speciesMapByName.get(normalizeText(name)) : null;
  return byName?.rarity || '';
}

export async function loadSpeciesTypeCatalog(fetchFn = globalThis.fetch) {
  if (speciesMapById.size > 0) {
    return { byId: speciesMapById, byName: speciesMapByName };
  }
  if (speciesCachePromise) return speciesCachePromise;
  if (typeof fetchFn !== 'function') {
    return { byId: speciesMapById, byName: speciesMapByName };
  }

  speciesCachePromise = (async () => {
    const urls = ['/assets/creatures.json', '/assets/creatures-novos.json'];
    const results = await Promise.all(
      urls.map((u) =>
        fetchFn(u)
          .then((r) => (r && r.ok ? r.json() : null))
          .catch(() => null)
      )
    );
    const byId = new Map();
    const byName = new Map();
    const parentOf = new Set();
    for (const part of results) {
      const list = part?.creatures;
      if (!Array.isArray(list)) continue;
      for (const c of list) {
        if (!c) continue;
        const types = [canonicalizeType(c.type1), canonicalizeType(c.type2)].filter(Boolean);
        if (types.length === 0) continue;
        const evolvesToId = c.evolvesToId != null && Number(c.evolvesToId) > 0 ? Number(c.evolvesToId) : null;
        const entry = {
          pokeId: c.pokeId != null ? Number(c.pokeId) : null,
          name: String(c.name || ''),
          types,
          rarity: String(c.rarity || '').toUpperCase(),
          evolvesToId,
        };
        if (entry.pokeId != null && !Number.isNaN(entry.pokeId)) {
          byId.set(entry.pokeId, entry);
        }
        if (entry.name) {
          byName.set(normalizeText(entry.name), entry);
        }
        if (evolvesToId) parentOf.add(evolvesToId);
      }
    }
    for (const targets of Object.values(BRANCHED_EVOLUTIONS)) {
      for (const tId of targets) parentOf.add(Number(tId));
    }
    if (byId.size > 0) {
      speciesMapById = byId;
      speciesMapByName = byName;
      speciesParentOf = parentOf;
    } else {
      speciesCachePromise = null;
    }
    return { byId: speciesMapById, byName: speciesMapByName, parentOf: speciesParentOf };
  })();

  return speciesCachePromise;
}

/**
 * Calcula o multiplicador de ataque oficial do pokeidle.io (HUNT_AMP: 0, 0.167, 0.333, 1, 2.5, 5.5)
 * considerando o melhor tipo ofensivo do atacante contra os tipos do defensor.
 */
export function calcMatchupAmp(attackerTypes, defenderTypes) {
  const atks = (attackerTypes || []).map(canonicalizeType).filter(Boolean);
  const defs = (defenderTypes || []).map(canonicalizeType).filter(Boolean);
  if (atks.length === 0 || defs.length === 0) return 1;

  let best = 0;
  for (const atk of atks) {
    const chart = TYPE_CHART[atk] || {};
    let raw = 1;
    for (const def of defs) {
      const f = chart[def];
      raw *= f !== undefined ? f : 1;
    }
    const amp = HUNT_AMP[raw] !== undefined ? HUNT_AMP[raw] : raw;
    if (amp > best) best = amp;
  }
  return best;
}

/**
 * Avalia uma hunt específica para o Pokémon ativo:
 * - offMult: média ponderada do multiplicador de dano que o seu Pokémon causa nos selvagens da hunt
 * - defMult: média ponderada do dano que os selvagens causam no seu Pokémon
 * - score: pontuação combinando XP base do nível × velocidade de abate (offMult) ÷ risco defensivo (defMult)
 */
export function evaluateHuntForPokemon(
  hunt,
  poke,
  { byId = speciesMapById, byName = speciesMapByName, focusMode = 'xp', preferTypeAdvantage = true } = {}
) {
  const pokeTypes = (poke?.types || []).map(canonicalizeType).filter(Boolean);
  const pokeLv = Math.max(1, Number(poke?.level) || 1);
  const huntLv = Math.max(1, Number(hunt?.nivel) || 1);

  const speciesList = Array.isArray(hunt?.especies) ? hunt.especies : [];
  let weightSum = 0;
  let offWeighted = 0;
  let defWeighted = 0;
  const matchedTypesSet = new Set();

  for (const sp of speciesList) {
    const w = Math.max(1, Number(sp?.pontos) || 1);
    const info =
      (sp?.pokeId != null && byId?.get(Number(sp.pokeId))) ||
      (sp?.nome && byName?.get(normalizeText(sp.nome))) ||
      null;

    if (!info || !info.types?.length) continue;
    info.types.forEach((t) => matchedTypesSet.add(t));

    const off = calcMatchupAmp(pokeTypes, info.types);
    const def = calcMatchupAmp(info.types, pokeTypes);
    offWeighted += off * w;
    defWeighted += def * w;
    weightSum += w;
  }

  // Fallback pelo nome da hunt caso `especies` não venha preenchido
  if (weightSum === 0 && hunt?.nome) {
    const info = byName?.get(normalizeText(hunt.nome));
    if (info && info.types?.length) {
      info.types.forEach((t) => matchedTypesSet.add(t));
      offWeighted = calcMatchupAmp(pokeTypes, info.types);
      defWeighted = calcMatchupAmp(info.types, pokeTypes);
      weightSum = 1;
    }
  }

  const offMult = weightSum > 0 ? +(offWeighted / weightSum).toFixed(2) : 1;
  const defMult = weightSum > 0 ? +(defWeighted / weightSum).toFixed(2) : 1;

  const baseXp = xpBaseByLevel(huntLv);
  const levelGap = huntLv - pokeLv;
  // Penalidade se a hunt for muito acima do nível do Pokémon (mais chance de morrer)
  const levelRisk = levelGap > 0 ? 1 + levelGap * 0.14 : 1;
  // Fator ofensivo: se preferTypeAdvantage está ligado, 2.5× e 5.5× dão ganho real enorme de kills/min;
  // dano resistido (< 1×) derruba fortemente o score (ex: Grass batendo em Bug/Metapod!)
  const offFactor = preferTypeAdvantage ? Math.pow(Math.max(0.1, offMult), 1.25) : Math.max(0.2, offMult);
  // Fator defensivo: penaliza sofrer 2.5× / 5.5× (especialmente no modo seguro)
  const defPenalty =
    focusMode === 'seguro'
      ? Math.pow(Math.max(0.5, defMult), 1.4)
      : Math.pow(Math.max(0.6, defMult), 0.75);

  let score = (baseXp * offFactor) / (defPenalty * levelRisk);

  if (focusMode === 'seguro' && (defMult > 1.2 || huntLv > pokeLv)) {
    score *= 0.35;
  }

  return {
    slug: hunt.slug,
    nome: hunt.nome || hunt.slug,
    nivel: huntLv,
    regiao: hunt.regiao || hunt.area || 'Kanto',
    offMult,
    defMult,
    defenderTypes: [...matchedTypesSet].slice(0, 3),
    score: Math.round(score * 10) / 10,
  };
}

/**
 * Ranqueia todas as hunts liberadas para o Pokémon ativo (da melhor para a pior).
 */
export function rankHuntsForPokemon(
  hunts,
  poke,
  {
    trainerLevel = 1,
    unlockedSlugs = [],
    maxLevel = null,
    focusMode = 'xp',
    preferTypeAdvantage = true,
    excludeSlug = null,
    byId = speciesMapById,
    byName = speciesMapByName,
  } = {}
) {
  const list = Array.isArray(hunts) ? hunts : [];
  const safeTrainerLv = Math.max(1, Number(trainerLevel) || Number(poke?.level) || 1);
  const ceiling = maxLevel != null ? Math.max(1, Number(maxLevel)) : safeTrainerLv;

  return list
    .filter((h) => {
      if (!isCatalogHuntUnlocked(h, safeTrainerLv, unlockedSlugs)) return false;
      if (Number(h.nivel || 1) > ceiling) return false;
      if (excludeSlug && h.slug === excludeSlug) return false;
      return true;
    })
    .map((h) =>
      evaluateHuntForPokemon(h, poke, {
        byId,
        byName,
        focusMode,
        preferTypeAdvantage,
      })
    )
    .sort((a, b) => b.score - a.score || b.offMult - a.offMult || b.nivel - a.nivel);
}

/**
 * Lista todas as espécies disponíveis nas hunts liberadas, ordenadas alfabeticamente,
 * associando cada espécie à melhor rota liberada onde ela aparece (maior peso de spawn).
 */
export function listCatchableTargetSpecies(hunts, { trainerLevel = 1, unlockedSlugs = [] } = {}) {
  const list = Array.isArray(hunts) ? hunts : [];
  const safeTrainerLv = Math.max(1, Number(trainerLevel) || 1);
  const bySpecies = new Map();

  for (const h of list) {
    if (!isCatalogHuntUnlocked(h, safeTrainerLv, unlockedSlugs)) continue;
    const huntLv = Math.max(1, Number(h.nivel) || 1);
    const speciesList =
      Array.isArray(h.especies) && h.especies.length > 0
        ? h.especies
        : h.nome
        ? [{ pokeId: null, nome: h.nome, pontos: 1 }]
        : [];

    for (const sp of speciesList) {
      const rawName = String(sp?.nome || '').trim();
      const key = normalizeText(rawName);
      if (!key) continue;
      const pontos = Math.max(1, Number(sp?.pontos) || 1);
      const cur = bySpecies.get(key);
      const isBetter =
        !cur ||
        pontos > cur.points ||
        (pontos === cur.points && huntLv < cur.bestHuntLevel);

      if (isBetter) {
        bySpecies.set(key, {
          name: rawName,
          norm: key,
          pokeId: sp?.pokeId ?? null,
          bestSlug: String(h.slug),
          bestHuntName: String(h.nome || h.slug),
          bestHuntLevel: huntLv,
          bestArea: String(h.regiao || h.area || 'Kanto'),
          points: pontos,
        });
      }
    }
  }

  return [...bySpecies.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * Encontra a melhor hunt liberada onde uma espécie-alvo aparece.
 */
export function findHuntForTargetSpecies(
  targetSpecies,
  hunts,
  { trainerLevel = 1, unlockedSlugs = [] } = {}
) {
  const norm = normalizeText(String(targetSpecies || '').split(/[,;\n]/)[0] || '');
  if (!norm) return null;
  const all = listCatchableTargetSpecies(hunts, { trainerLevel, unlockedSlugs });
  const exact = all.find((s) => s.norm === norm);
  if (exact) return exact;
  return all.find((s) => s.norm.includes(norm) || norm.includes(s.norm)) || null;
}

/**
 * Calcula a chance oficial de captura por Pokébola (Poké, Great, Super, Ultra, Beast)
 * para uma espécie, seguindo a fórmula oficial do pokeidle.io:
 *   base = 0.0075 * (eficiência / fatorEstágio) * 1.4
 *   chance = min(0.10, max(0.003, base) * boost)
 */
export function calculateSpeciesCatchChances(
  speciesId,
  speciesName = '',
  { boost = 1, byId = speciesMapById, byName = speciesMapByName, parentOf = speciesParentOf } = {}
) {
  const esp =
    (speciesId != null && byId?.get(Number(speciesId))) ||
    (speciesName && byName?.get(normalizeText(speciesName))) ||
    null;

  const pokeId = Number(esp?.pokeId ?? speciesId);
  const effectiveParentOf =
    parentOf && parentOf.size > 0
      ? parentOf
      : (() => {
          const s = new Set();
          if (byId instanceof Map) {
            for (const c of byId.values()) {
              if (c?.evolvesToId) s.add(Number(c.evolvesToId));
            }
          }
          for (const arr of Object.values(BRANCHED_EVOLUTIONS)) {
            for (const t of arr) s.add(Number(t));
          }
          return s;
        })();

  const branches = BRANCHED_EVOLUTIONS[pokeId] || [];
  const nextIds = [esp?.evolvesToId, ...branches].filter((id) => Number(id) > 0);
  const firstOfThree =
    Number.isFinite(pokeId) &&
    !effectiveParentOf.has(pokeId) &&
    nextIds.some((nextId) => {
      const next = byId?.get(Number(nextId));
      return Number(next?.evolvesToId) > 0 || Boolean(BRANCHED_EVOLUTIONS[nextId]?.length);
    });

  const stage = firstOfThree ? 20 : nextIds.length > 0 ? 40 : 100;
  const stageLabel =
    stage === 20 ? '1º de 3 estágios' : stage === 40 ? 'evolui' : 'forma final / único';
  const factor = CATCH_STAGE_FACTOR[stage];
  const safeBoost = Number.isFinite(Number(boost)) && Number(boost) > 0 ? Number(boost) : 1;

  const balls = CATCH_BALL_DEFS.map((b) => {
    const base = 0.0075 * (b.eff / factor) * 1.4;
    const chance = Math.min(0.1, Math.max(0.003, base) * safeBoost);
    const pct = Math.round(chance * 10000) / 100; // ex: 1.46 (%)
    const pctText = `${pct.toFixed(2).replace('.', ',')}%`;
    const avgThrows = chance > 0 ? Math.round(1 / chance) : null;
    return {
      ...b,
      chance,
      pct,
      pctText,
      avgThrows,
    };
  });

  return {
    pokeId: Number.isFinite(pokeId) ? pokeId : null,
    name: esp?.name || speciesName || '',
    stage,
    stageLabel,
    boost: safeBoost,
    balls,
  };
}

/**
 * Retorna a lista de espécies da hunt atual com suas chances exatas de captura por Pokébola.
 */
export function getHuntCatchChances(
  huntObj,
  { boost = 1, byId = speciesMapById, byName = speciesMapByName, parentOf = speciesParentOf } = {}
) {
  if (!huntObj) return [];
  if (String(huntObj.area || '').toLowerCase() === 'outland') return [];

  const rawList =
    Array.isArray(huntObj.especies) && huntObj.especies.length > 0
      ? huntObj.especies
      : huntObj.nome
      ? [{ pokeId: null, nome: huntObj.nome, pontos: 1 }]
      : [];

  const totalPoints = rawList.reduce((acc, e) => acc + Math.max(1, Number(e?.pontos) || 1), 0) || 1;
  const seen = new Set();
  const out = [];

  for (const sp of [...rawList].sort((a, b) => (Number(b?.pontos) || 1) - (Number(a?.pontos) || 1))) {
    const key = sp?.pokeId != null ? `id:${sp.pokeId}` : `nm:${normalizeText(sp?.nome || '')}`;
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const w = Math.max(1, Number(sp?.pontos) || 1);
    const spawnPct = Math.round((w / totalPoints) * 100);
    const calc = calculateSpeciesCatchChances(sp?.pokeId, sp?.nome || '', {
      boost,
      byId,
      byName,
      parentOf,
    });
    out.push({
      ...calc,
      name: sp?.nome || calc.name || 'Pokémon',
      spawnPct,
    });
  }

  return out;
}
