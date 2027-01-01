import { normalizeText } from '../core/utils.js';
import { ratePokemonStats, meetsMinRank } from './pokemon-rater.js';
import { buildAllPokemonsFromMeta } from './box-cleaner.js';

function getLocationKey(pk) {
  if (pk.slot != null) return 'team';
  if (pk.naColecao || pk.colecao || pk.travado) return 'collection';
  return 'depot';
}

function getLocationLabel(loc) {
  if (loc === 'team') return 'Equipe';
  if (loc === 'collection') return 'Coleção';
  return 'Depósito';
}

/**
 * Lista todas as espécies distintas que o jogador possui (Equipe + Coleção + Depósito),
 * ordenadas alfabeticamente com a contagem de exemplares de cada espécie.
 */
export function listOwnedSpeciesForExport(allPokemons = []) {
  const counts = new Map();
  for (const pk of Array.isArray(allPokemons) ? allPokemons : []) {
    if (!pk || pk.id == null) continue;
    const rawName = String(pk.nome || pk.name || '').trim();
    const key = normalizeText(rawName);
    if (!key) continue;
    const cur = counts.get(key);
    if (cur) {
      cur.count += 1;
    } else {
      counts.set(key, { name: rawName, norm: key, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export function getOwnedSpeciesOptions(ctx) {
  const all = buildAllPokemonsFromMeta(ctx.state.bridge?.pokemonMeta || {});
  return listOwnedSpeciesForExport(all);
}

/**
 * Filtra e ordena os Pokémon da conta para exportação (Markdown ou CSV).
 */
export function filterPokemonsForExport(allPokemons = [], filters = {}) {
  const fromArray = Array.isArray(filters.speciesList)
    ? filters.speciesList.map((t) => normalizeText(t)).filter(Boolean)
    : [];
  const rawQuery = String(filters.speciesQuery || '').trim();
  const fromQuery = rawQuery
    ? rawQuery
        .split(/[,;\n]+/)
        .map((t) => normalizeText(t))
        .filter(Boolean)
    : [];
  const terms = [...new Set([...fromArray, ...fromQuery])];
  const location = filters.location || 'all';
  const minRank = filters.minRank || 'any';
  const onlyShiny = Boolean(filters.onlyShiny);

  const list = Array.isArray(allPokemons) ? allPokemons : [];
  const results = [];

  for (const pk of list) {
    if (!pk || pk.id == null) continue;
    const loc = getLocationKey(pk);

    if (location !== 'all' && loc !== location) continue;
    if (onlyShiny && !pk.shiny) continue;

    if (terms.length > 0) {
      const normName = normalizeText(pk.nome || pk.name || '');
      if (!terms.some((t) => normName.includes(t))) continue;
    }

    const rated = ratePokemonStats(pk);
    if (minRank !== 'any') {
      if (!rated || !meetsMinRank(rated.rank, minRank)) continue;
    }

    results.push({
      pokemon: pk,
      location: loc,
      locationLabel: getLocationLabel(loc),
      rated,
    });
  }

  // Ordena do mais forte para o mais fraco (Nota -> Score -> IV Total -> Potência -> Nível)
  results.sort((a, b) => {
    const nA = a.rated?.nota ?? -1;
    const nB = b.rated?.nota ?? -1;
    if (nB !== nA) return nB - nA;
    const sA = a.rated?.score ?? -1;
    const sB = b.rated?.score ?? -1;
    if (sB !== sA) return sB - sA;
    const ivA = a.rated?.ivTotal ?? -1;
    const ivB = b.rated?.ivTotal ?? -1;
    if (ivB !== ivA) return ivB - ivA;
    return (Number(b.pokemon.level) || 1) - (Number(a.pokemon.level) || 1);
  });

  return results;
}

const fmtPt = (n, dec = 2) =>
  n != null && Number.isFinite(Number(n)) ? Number(n).toFixed(dec).replace('.', ',') : '—';

/**
 * Formata a lista filtrada como tabela Markdown compacta (pronta para colar em chat/Discord/análise).
 */
export function formatPokemonsAsMarkdown(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return 'Nenhum Pokémon encontrado com os filtros selecionados.';
  }
  const header =
    '| Nome | Local | Nv | Rank | Nota | P | Q | IV | HP | Atk | Def | SpA | SpD | Spe |\n' +
    '|---|---|---:|:---:|---:|:---:|---:|---:|---:|---:|---:|---:|---:|---:|';
  const rows = items.map(({ pokemon: pk, locationLabel, rated }) => {
    const name = `${pk.shiny ? '✨ ' : ''}${pk.nome || `#${pk.id}`}`;
    const b = rated?.breakdown;
    const ivCell =
      rated?.ivTotal != null ? `${rated.ivTotal} (${rated.ivPct}%)` : '—';
    return `| ${name} | ${locationLabel} | ${pk.level || 1} | ${rated?.rank || '?'} | ${fmtPt(rated?.nota, 3)} | ${rated?.potencia != null ? `P${rated.potencia}` : '—'} | ${fmtPt(rated?.qualidade, 3)} | ${ivCell} | ${b ? b.hp : '—'} | ${b ? b.atk : '—'} | ${b ? b.def : '—'} | ${b ? b.spAtk : '—'} | ${b ? b.spDef : '—'} | ${b ? b.speed : '—'} |`;
  });
  return `${header}\n${rows.join('\n')}`;
}

function csvCell(val) {
  const s = val == null ? '' : String(val);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * Formata a lista filtrada como CSV UTF-8 (com BOM para abrir acentos corretamente no Excel).
 */
export function formatPokemonsAsCsv(items = []) {
  const cols = [
    'id',
    'nome',
    'local',
    'shiny',
    'nivel',
    'rank',
    'nota',
    'potencia',
    'qualidade',
    'iv_total',
    'iv_pct',
    'hp',
    'atk',
    'def',
    'spAtk',
    'spDef',
    'speed',
  ];
  const lines = [cols.join(',')];
  for (const { pokemon: pk, locationLabel, rated } of items || []) {
    const b = rated?.breakdown;
    lines.push(
      [
        pk.id,
        pk.nome || '',
        locationLabel,
        pk.shiny ? 'sim' : 'nao',
        pk.level || 1,
        rated?.rank || '',
        rated?.nota != null ? rated.nota.toFixed(3) : '',
        rated?.potencia != null ? rated.potencia : '',
        rated?.qualidade != null ? rated.qualidade.toFixed(3) : '',
        rated?.ivTotal != null ? rated.ivTotal : '',
        rated?.ivPct != null ? rated.ivPct : '',
        b ? b.hp : '',
        b ? b.atk : '',
        b ? b.def : '',
        b ? b.spAtk : '',
        b ? b.spDef : '',
        b ? b.speed : '',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

export function getFilteredExportItems(ctx, filters) {
  const all = buildAllPokemonsFromMeta(ctx.state.bridge?.pokemonMeta || {});
  return filterPokemonsForExport(all, filters);
}

export async function copyFilteredPokemonsToClipboard(ctx, filters) {
  const items = getFilteredExportItems(ctx, filters);
  if (items.length === 0) {
    ctx.setNote('Nenhum Pokémon encontrado com esses filtros para copiar.');
    return { ok: false, count: 0 };
  }
  const text = formatPokemonsAsMarkdown(items);
  const win = ctx.dom?.win || globalThis.window;
  const doc = ctx.dom?.doc || globalThis.document;

  let copied = false;
  try {
    if (win?.navigator?.clipboard?.writeText) {
      await win.navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    // fallback via textarea abaixo
  }

  if (!copied && doc?.body) {
    try {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      ta.select();
      copied = doc.execCommand('copy');
      ta.remove();
    } catch {
      copied = false;
    }
  }

  if (copied) {
    ctx.pushEvent('ok', `📋 Tabela copiada com ${items.length} Pokémon (pronta p/ colar!).`);
    ctx.setNote(`📋 ${items.length} Pokémon copiado(s) p/ área de transferência!`);
  } else {
    ctx.setNote('Não foi possível copiar automaticamente — use Baixar CSV.');
  }
  return { ok: copied, count: items.length };
}

export function downloadFilteredPokemonsCsv(ctx, filters) {
  const items = getFilteredExportItems(ctx, filters);
  if (items.length === 0) {
    ctx.setNote('Nenhum Pokémon encontrado com esses filtros para baixar.');
    return { ok: false, count: 0 };
  }
  const csv = formatPokemonsAsCsv(items);
  const win = ctx.dom?.win || globalThis.window;
  const doc = ctx.dom?.doc || globalThis.document;
  if (!win?.URL?.createObjectURL || !doc?.body) return { ok: false, count: 0 };

  const nameSource =
    (Array.isArray(filters?.speciesList) && filters.speciesList.length > 0
      ? filters.speciesList.join('-')
      : filters?.speciesQuery) || 'todos';
  const slugPart = normalizeText(nameSource)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32) || 'todos';
  const datePart = new Date().toISOString().slice(0, 10);
  const filename = `pokeidle-${slugPart}-${datePart}.csv`;

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = win.URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = url;
  a.download = filename;
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => win.URL.revokeObjectURL(url), 1000);

  ctx.pushEvent('ok', `💾 CSV baixado: ${filename} (${items.length} Pokémon).`);
  ctx.setNote(`💾 CSV baixado com ${items.length} Pokémon!`);
  return { ok: true, count: items.length, filename };
}
