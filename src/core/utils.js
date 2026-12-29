import { TYPE_CHART, HUNT_AMP, TYPE_ALIASES, VALID_TYPES } from './constants.js';

export const normalizeText = (str) =>
  String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

export const cleanSpeciesKey = (str) =>
  normalizeText(str)
    .replace(/\b(shiny|selvagem|wild)\b/g, '')
    .replace(/[^a-z0-9♀♂-]/g, '')
    .trim();

export const parseNumber = (text) => {
  const digits = String(text ?? '').replace(/\D/g, '');
  if (!digits) return null;
  const n = parseInt(digits, 10);
  return Number.isNaN(n) ? null : n;
};

export const parseSignedNumber = (text) => {
  const raw = String(text ?? '').trim();
  const neg = raw.startsWith('-') || raw.startsWith('−');
  const n = parseNumber(raw);
  if (n === null) return null;
  return neg ? -n : n;
};

export const parseLevel = (text) => {
  const raw = String(text ?? '');
  const m = raw.match(/(?:\bnv|\blvl?|\bn[ií]vel|\blevel)\.?\s*(\d+)/i) || raw.match(/\b(\d+)\b/);
  if (!m) return null;
  const n = parseInt(m[1] ?? m[0], 10);
  return Number.isNaN(n) ? null : n;
};

export const canonicalizeType = (raw) => {
  const clean = normalizeText(raw);
  if (TYPE_ALIASES[clean]) return TYPE_ALIASES[clean];
  const up = clean.toUpperCase();
  return VALID_TYPES.has(up) ? up : null;
};

export const getTypeMultiplier = (attackerTypes, defenderTypes) => {
  if (!Array.isArray(attackerTypes) || !Array.isArray(defenderTypes) || !attackerTypes.length || !defenderTypes.length) {
    return 1;
  }
  let best = 0;
  for (const atk of attackerTypes) {
    const atkKey = canonicalizeType(atk);
    if (!atkKey) continue;
    const chart = TYPE_CHART[atkKey] || {};
    let raw = 1;
    for (const def of defenderTypes) {
      const defKey = canonicalizeType(def);
      if (!defKey) continue;
      const f = chart[defKey];
      raw *= f !== undefined ? f : 1;
    }
    const amp = HUNT_AMP[raw] !== undefined ? HUNT_AMP[raw] : raw;
    if (amp > best) best = amp;
  }
  return best || 1;
};

export const xpBaseByLevel = (level) => {
  const lv = Math.max(1, Number(level) || 1);
  const anchor = 150;
  const xpAnchor = 0.6 * anchor * anchor;
  return lv <= anchor
    ? Math.floor((6 * lv * lv) / 10) + 8
    : Math.round(xpAnchor * Math.pow(lv / anchor, 1.25));
};

/**
 * Extrai o nome limpo da espécie de um botão de caído ("✨ Pikachu Nv 9 4s" -> "Pikachu").
 */
export const extractSpeciesFromCaidoText = (rawText) => {
  const txt = String(rawText ?? '')
    .replace(/✨|★|⭐/g, ' ')
    .replace(/\bshiny\b/gi, ' ')
    .replace(/(?:\bnv|\blvl?|\bn[ií]vel|\blevel)\.?\s*\d+.*/i, ' ')
    .replace(/\b\d+\s*s\b/gi, ' ')
    .replace(/[·|()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return txt;
};

/**
 * Converte string de alvos ("Abra, Pikachu; Eevee") em lista normalizada.
 */
export const parseTargetSpeciesList = (rawInput) =>
  String(rawInput ?? '')
    .split(/[,;\n|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

/**
 * Verifica se o nome de uma espécie bate com algum alvo configurado pelo usuário.
 */
export const matchesTargetSpecies = (speciesName, targetInput) => {
  const candidate = cleanSpeciesKey(speciesName);
  if (!candidate) return false;
  const list = Array.isArray(targetInput) ? targetInput : parseTargetSpeciesList(targetInput);
  if (list.length === 0) return false;
  return list.some((item) => {
    const target = cleanSpeciesKey(item);
    return Boolean(target) && candidate === target;
  });
};

/**
 * Interpreta uma linha do log de combate (#hud-log) para abates e capturas com nome da espécie.
 * Exemplos reais do jogo:
 * - "Rattata derrotado! +1.250 xp pokémon +300 ouro"
 * - "Pidgey foi Capturado" / "✨ Abra foi capturado!" / "Capturado: Chimchar (Nv 20)"
 */
export const parseCombatLogEntry = (rawText) => {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  const text = rawText.replace(/\s+/g, ' ').trim();
  const norm = normalizeText(text);

  if (norm.includes('derrotado')) {
    const whoMatch = text.match(/^(.+?)\s+derrotad[oa]/i);
    const xpMatch = text.match(/\+([\d.]+)\s*xp(?:\s*pok[eé]mon)?/i);
    const goldMatch = text.match(/\+([\d.]+)\s*(?:ouro|gold)/i);
    return {
      kind: 'kill',
      species: whoMatch ? extractSpeciesFromCaidoText(whoMatch[1]) : null,
      xp: xpMatch ? parseNumber(xpMatch[1]) ?? 0 : 0,
      gold: goldMatch ? parseNumber(goldMatch[1]) ?? 0 : 0,
    };
  }

  if (norm.includes('capturado') || norm.includes('caught')) {
    let species = null;
    const prefixMatch = text.match(/^(?:capturado|caught)(?:\s+shiny)?\s*:\s*([^(·\n]+)/i);
    const suffixMatch = text.match(/^(.+?)\s+(?:foi\s+)?(?:capturado|caught)\b/i);
    if (prefixMatch) {
      species = extractSpeciesFromCaidoText(prefixMatch[1]);
    } else if (suffixMatch) {
      species = extractSpeciesFromCaidoText(suffixMatch[1]);
    }
    return {
      kind: 'capture',
      species: species || null,
      isShiny: norm.includes('shiny') || text.includes('✨'),
    };
  }

  return null;
};

export const parseManualQueue = (rawText) => {
  const seen = new Set();
  const out = [];
  String(rawText || '')
    .split(/[\n>|;]+/)
    .flatMap((chunk) => chunk.split(/,(?!\d)/))
    .forEach((piece) => {
      const cleaned = piece
        .replace(/[✓✗✔✘⚠☠]/g, '')
        .replace(/^[\s\d.)\-•*]+/, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned.length < 2) return;
      const m = cleaned.match(/^(.*?)\s+(?:n[ií]vel|nv\.?|lv\.?)\s*(\d+)\b/i);
      const name = (m ? m[1] : cleaned).trim();
      const level = m ? parseInt(m[2], 10) : null;
      if (!/[a-zà-ÿ]{2,}/i.test(name)) return;
      const key = `${normalizeText(name)}|${level ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ name, level });
    });
  return out;
};

export const formatCompactPt = (num) => {
  const n = Number(num);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`;
  if (abs >= 10_000) return `${(n / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
  return Math.round(n).toLocaleString('pt-BR');
};

export const formatRatePerHour = (rate) => {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 10) return `${Math.round(n).toLocaleString('pt-BR')}/h`;
  return `${Number(n.toFixed(1)).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}/h`;
};

export const formatDurationShort = (sec) => {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
};

export const escapeHtml = (str) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
