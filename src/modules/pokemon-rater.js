export const MAX_TOTAL_IV = 186; // 6 stats × 31
export const RANK_ORDER = ['D', 'C', 'B', 'A', 'S', 'S+'];

export function meetsMinRank(actualRank, minRank) {
  if (!minRank || minRank === 'any') return true;
  const aIdx = RANK_ORDER.indexOf(actualRank);
  const mIdx = RANK_ORDER.indexOf(minRank);
  if (mIdx === -1) return true;
  if (aIdx === -1) return false;
  return aIdx >= mIdx;
}

/**
 * Extrai a soma total de IVs (0..186) e os 6 IVs individuais quando disponíveis.
 */
export function extractIvSummary(pk) {
  if (!pk || typeof pk !== 'object') {
    return { total: null, pct: null, breakdown: null };
  }

  let breakdown = null;
  let sumFromObj = null;
  if (pk.ivs && typeof pk.ivs === 'object') {
    const hp = Number(pk.ivs.hp);
    const atk = Number(pk.ivs.atk);
    const def = Number(pk.ivs.def);
    const spAtk = Number(pk.ivs.spAtk ?? pk.ivs.spa);
    const spDef = Number(pk.ivs.spDef ?? pk.ivs.spd);
    const speed = Number(pk.ivs.speed ?? pk.ivs.spe);
    const vals = [hp, atk, def, spAtk, spDef, speed];
    if (vals.every((v) => Number.isFinite(v))) {
      breakdown = { hp, atk, def, spAtk, spDef, speed };
      sumFromObj = vals.reduce((a, b) => a + b, 0);
    }
  }

  const rawIv = Number(pk.iv);
  const total = Number.isFinite(rawIv) && rawIv >= 0 ? rawIv : sumFromObj;
  const pct = total != null ? Math.max(0, Math.min(100, Math.round((total / MAX_TOTAL_IV) * 100))) : null;

  return { total, pct, breakdown };
}

/**
 * Calcula uma pontuação composta (0..100) e um Rank (S+, S, A, B, C, D) para o Pokémon.
 * Usa a Nota oficial do jogo (`nota`) quando disponível, combinada com IV% (0..186), Qualidade (Q) e Potência (P).
 */
export function ratePokemonStats(pk) {
  if (!pk || typeof pk !== 'object') return null;

  const { total: ivTotal, pct: ivPct, breakdown } = extractIvSummary(pk);
  const potencia = Number.isFinite(Number(pk.potencia)) && Number(pk.potencia) > 0 ? Number(pk.potencia) : null;
  const rawQual = pk.qualidade ?? pk.quality;
  const qualidade = Number.isFinite(Number(rawQual)) && Number(rawQual) > 0 ? Number(rawQual) : null;
  const nota = Number.isFinite(Number(pk.nota)) && Number(pk.nota) > 0 ? Number(pk.nota) : null;

  // Normaliza cada sinal disponível para uma escala 0..100 para classificação consistente
  let score = null;
  if (nota !== null) {
    // Nota oficial do pokeidle.io costuma variar ~0.8 (muito fraco) até ~3.0+ (top endgame)
    score = Math.max(0, Math.min(100, Math.round(((nota - 0.7) / 2.2) * 100)));
  } else {
    const parts = [];
    if (ivPct !== null) parts.push({ val: ivPct, w: 0.55 });
    if (qualidade !== null) {
      // Qualidade típica ~0.7 a ~2.0
      const qNorm = Math.max(0, Math.min(100, ((qualidade - 0.7) / 1.15) * 100));
      parts.push({ val: qNorm, w: 0.3 });
    }
    if (potencia !== null) {
      // Potência P1..P5
      const pNorm = Math.max(0, Math.min(100, ((potencia - 1) / 4) * 100));
      parts.push({ val: pNorm, w: 0.15 });
    }
    if (parts.length > 0) {
      const wSum = parts.reduce((a, p) => a + p.w, 0);
      score = Math.round(parts.reduce((a, p) => a + p.val * p.w, 0) / wSum);
    }
  }

  let rank = '?';
  let tierClass = 'rank-mid';
  let verdict = 'Sem dados de IV/Nota ainda';

  if (score !== null) {
    if (score >= 88 || (nota !== null && nota >= 2.7) || (ivPct !== null && ivPct >= 88 && (nota === null || nota >= 2.4))) {
      rank = 'S+';
      tierClass = 'rank-splus';
      verdict = 'Excelente! Top de linha — vale investir XP e evoluir.';
    } else if (score >= 74 || (nota !== null && nota >= 2.3)) {
      rank = 'S';
      tierClass = 'rank-s';
      verdict = 'Muito forte! Ótimo Pokémon para evoluir no seu time.';
    } else if (score >= 60 || (nota !== null && nota >= 1.9)) {
      rank = 'A';
      tierClass = 'rank-a';
      verdict = 'Bom! Ótimo para progredir e upar tranquilamente.';
    } else if (score >= 45 || (nota !== null && nota >= 1.5)) {
      rank = 'B';
      tierClass = 'rank-b';
      verdict = 'Mediano — serve por agora, mas troque se capturar um melhor.';
    } else if (score >= 30 || (nota !== null && nota >= 1.15)) {
      rank = 'C';
      tierClass = 'rank-c';
      verdict = 'Fraco — evite gastar pedras ou muito recurso nele.';
    } else {
      rank = 'D';
      tierClass = 'rank-d';
      verdict = 'Stats muito baixos — substitua assim que pegar outro!';
    }
  }

  return {
    rank,
    tierClass,
    score,
    verdict,
    ivTotal,
    ivPct,
    breakdown,
    potencia,
    qualidade,
    nota,
  };
}

/**
 * Compara um Pokémon do time com o melhor exemplar da mesma espécie guardado no Box.
 * Retorna mensagem de alerta se houver um exemplar claramente superior no Box.
 */
export function compareWithBoxBest(teamPk, boxBest) {
  if (!teamPk || !boxBest || String(teamPk.id) === String(boxBest.id)) return null;
  const cur = ratePokemonStats(teamPk);
  const best = ratePokemonStats(boxBest);
  if (!cur || !best || best.score === null || cur.score === null) return null;

  const notaBetter = best.nota !== null && cur.nota !== null && best.nota > cur.nota + 0.08;
  const ivBetter = best.ivTotal !== null && cur.ivTotal !== null && best.ivTotal >= cur.ivTotal + 12;
  const scoreBetter = best.score >= cur.score + 8;

  if (!notaBetter && !ivBetter && !scoreBetter) return null;

  const detail =
    best.nota !== null
      ? `N ${best.nota.toFixed(2).replace('.', ',')}`
      : best.ivTotal !== null
      ? `IV ${best.ivTotal}/186`
      : `Score ${best.score}`;

  return {
    rank: best.rank,
    level: boxBest.level,
    detail,
    text: `💡 Melhor no Box: Rank ${best.rank} (${detail} · Nv ${boxBest.level ?? '?'})`,
  };
}
