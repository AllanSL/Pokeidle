import { HUD_HOST_ID, SEL, SEASONAL_DAYS, VALID_TYPES, BALL_MATCHERS } from '../core/constants.js';
import { normalizeText, parseNumber, parseSignedNumber, parseLevel, canonicalizeType } from '../core/utils.js';

export function createDomHelpers(doc = globalThis.document, win = globalThis.window, getBridge = () => null) {
  const $ = (sel, root = doc) => (root && typeof root.querySelector === 'function' ? root.querySelector(sel) : null);
  const $$ = (sel, root = doc) =>
    root && typeof root.querySelectorAll === 'function' ? Array.from(root.querySelectorAll(sel)) : [];

  const isInsideHud = (el) => Boolean(el && el.closest && el.closest(`#${HUD_HOST_ID}`));

  const isVisible = (el) => {
    if (!el || !el.isConnected || isInsideHud(el)) return false;
    if (el.hidden || el.classList?.contains?.('hidden') || el.getAttribute?.('aria-hidden') === 'true') {
      return false;
    }
    const style = win?.getComputedStyle ? win.getComputedStyle(el) : null;
    if (style) {
      if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') {
        return false;
      }
      const op = parseFloat(style.opacity);
      if (Number.isFinite(op) && op < 0.15) return false;
    }
    if (el.offsetParent === null && (!style || style.position !== 'fixed')) {
      return false;
    }
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
    }
    return true;
  };

  const isInteractable = (el) => {
    if (!isVisible(el)) return false;
    if (el.disabled || el.getAttribute?.('aria-disabled') === 'true') return false;
    const style = win?.getComputedStyle ? win.getComputedStyle(el) : null;
    if (!style) return true;
    const op = parseFloat(style.opacity);
    return style.pointerEvents !== 'none' && (!Number.isFinite(op) || op >= 0.45);
  };

  const getDirectText = (el) => {
    if (!el || !el.childNodes) return '';
    let out = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) out += n.textContent;
    }
    return out.trim() || (el.textContent || '').trim();
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const randomDelay = (min = 90, max = 210) => Math.floor(Math.random() * (max - min + 1)) + min;

  const waitFor = async (fn, timeoutMs = 3600, pollMs = 90, isAlive = () => true) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!isAlive()) return null;
      const res = fn();
      if (res) return res;
      await sleep(pollMs);
    }
    return null;
  };

  const playTone = (freq = 880, dur = 0.15) => {
    try {
      const Ctx = win?.AudioContext || win?.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.onended = () => {
        try {
          ctx.close?.();
        } catch {
          // ignore
        }
      };
      osc.start();
      osc.stop(ctx.currentTime + dur);
    } catch {
      // ignore blocked audio
    }
  };

  const playChime = async (notes = [784, 988, 1175]) => {
    for (const n of notes) {
      playTone(n, 0.12);
      await sleep(130);
    }
  };

  const getTrainerInfo = () => {
    const b = getBridge();
    return {
      level: parseNumber($(SEL.trLevel)?.textContent) ?? b?.level ?? null,
      gold: parseNumber($(SEL.trGold)?.textContent),
      diamonds: parseNumber($(SEL.trDiamonds)?.textContent),
      gems: parseNumber($(SEL.trGems)?.textContent),
    };
  };

  const getActivePokemon = () => {
    const card = $(SEL.ativoCard);
    if (!card || !isVisible(card)) {
      // Fallback para modo Pocket / ULTRA Economia (quando #ativo-card está oculto)
      const b = getBridge();
      const team = b?.teamDetails || [];
      if (team.length > 0) {
        const pk = team.find((p) => b.activeId != null && String(p.id) === String(b.activeId)) || team[0];
        if (pk) {
          const hpPercent = pk.hp != null && pk.maxHp ? Math.round((pk.hp / pk.maxHp) * 100) : 100;
          return {
            name: pk.nome || 'Pokémon',
            level: pk.level || 1,
            types: [],
            power: null,
            hpCurrent: pk.hp,
            hpMax: pk.maxHp,
            hpPercent,
          };
        }
      }
      return null;
    }

    const nameEl = $(SEL.ativoNome, card);
    const lvEl = $(SEL.ativoLv, card);
    const name = getDirectText(nameEl) || 'Desconhecido';
    const level = parseLevel(lvEl?.textContent) ?? parseNumber(lvEl?.textContent) ?? 1;

    const types = [];
    $$(SEL.ativoTipo, card).forEach((el) => {
      const t = canonicalizeType(el.textContent);
      if (t && !types.includes(t)) types.push(t);
    });

    const subTxt = $(SEL.ativoSub, card)?.textContent || '';
    const powerMatch = subTxt.match(/poder\s+([\d.]+)/i);
    const power = powerMatch ? parseNumber(powerMatch[1]) : null;

    const hpTxt = $(SEL.hpSpan, card)?.textContent || '';
    const hpMatch = hpTxt.match(/([\d.]+)\s*\/\s*([\d.]+)/);
    const hpCurrent = hpMatch ? parseNumber(hpMatch[1]) : null;
    const hpMax = hpMatch ? parseNumber(hpMatch[2]) : null;

    let hpPercent = null;
    if (hpCurrent !== null && hpMax) {
      hpPercent = Math.round((hpCurrent / hpMax) * 100);
    } else {
      const fillW = $(SEL.hpFill, card)?.style?.width || '';
      if (fillW.endsWith('%')) {
        const parsed = parseFloat(fillW);
        if (Number.isFinite(parsed)) hpPercent = Math.round(parsed);
      }
    }

    return { name, level, types, power, hpCurrent, hpMax, hpPercent };
  };

  const getTeamPokemons = () => {
    const list = $(SEL.teamList);
    if (!list) return [];
    return $$(SEL.teamRow, list).map((el, idx) => {
      const id = el.getAttribute('data-id') || String(idx);
      const isActive = el.classList.contains('ativo');
      const name = getDirectText($(SEL.teamRowName, el)) || 'Pokémon';
      const level = parseLevel($(SEL.teamRowLv, el)?.textContent) ?? 1;
      const titleAttr = el.getAttribute('title') || '';
      const powerMatch = titleAttr.match(/poder\s+([\d.]+)/i);
      const power = powerMatch ? parseNumber(powerMatch[1]) : null;

      const types = [];
      titleAttr.split(/[\s/·,|]+/).forEach((tok) => {
        const canonical = canonicalizeType(tok);
        if (canonical && !types.includes(canonical)) types.push(canonical);
      });

      const hpStyle = ($(SEL.teamRowHpFill, el)?.style?.width || '').trim();
      const parsedHp = hpStyle ? parseFloat(hpStyle) : NaN;
      const hpPercent = Number.isFinite(parsedHp) ? Math.round(parsedHp) : 100;

      return { el, id, key: `${id}_${name}`, name, level, power, types, hpPercent, isActive };
    });
  };

  const isTeamAllDead = () => {
    const b = getBridge();
    if (b?.hasState && b.teamCount > 0) {
      return Boolean(b.teamAllDead);
    }
    const active = getActivePokemon();
    const team = getTeamPokemons();
    if (team.length > 0) {
      const allTeamZero = team.every((p) => p.hpPercent <= 0);
      if (allTeamZero) return true;
    }
    if (active && active.hpCurrent === 0 && (team.length <= 1 || team.every((p) => p.hpPercent <= 0))) {
      return true;
    }
    return false;
  };

  const readSessionPanel = () => {
    const panel = $(SEL.sessionPanel);
    if (!panel || !$('b[data-k]', panel)) return null;

    const getK = (k, signed = false) => {
      const el = $(`b[data-k="${k}"]`, panel);
      if (!el) return 0;
      return (signed ? parseSignedNumber(el.textContent) : parseNumber(el.textContent)) ?? 0;
    };
    const sumPrefix = (prefix) =>
      $$(`b[data-k^="${prefix}"]`, panel).reduce((acc, el) => acc + (parseNumber(el.textContent) ?? 0), 0);
    const getById = (id, signed = false) => {
      const el = $(`#${id}`, panel);
      if (!el) return 0;
      return (signed ? parseSignedNumber(el.textContent) : parseNumber(el.textContent)) ?? 0;
    };

    const lugar = ($('.ss-lugar', panel)?.textContent || '').replace('·', '').trim();
    return {
      xpBonusText: $('.bxp-total b', panel)?.textContent?.trim() || '+0%',
      lugar,
      xpTreinador: getK('xpTreinador'),
      xpPokemon: getK('xpPokemon'),
      gold: getK('gold'),
      abates: getK('abates'),
      capturas: getK('capturas'),
      lucro: getK('lucro', true),
      shiniesVistos: getK('shiniesVistos'),
      shinies: getK('shinies'),
      pocoesUsadas: sumPrefix('pocao:'),
      revivesUsados: sumPrefix('revive:'),
      xpPokemonH: getById('sessao-xp-pokemon-h'),
      goldH: getById('sessao-gold-h'),
      lucroH: getById('sessao-lucro-h', true),
      abatesH: getById('sessao-abates-h'),
      tempo: $('#sessao-tempo', panel)?.textContent?.trim() || '0:00:00',
    };
  };

  const getCurrentHunt = () => {
    const b = getBridge();
    // Se a ponte confirma que estamos no Centro Pokémon ou com o time todo desmaiado, NÃO estamos em hunt ativa!
    if (b?.hasState && b.noCentro) return null;
    if (isTeamAllDead()) return null;

    const snap = readSessionPanel();
    if (snap?.lugar && normalizeText(snap.lugar).includes('centro')) {
      return null;
    }

    const el = $(SEL.hudHunt);
    if (el && isVisible(el)) {
      const text = (el.textContent || '').trim();
      const norm = normalizeText(text);
      if (text && norm !== 'centro' && !norm.includes('centro medico') && !norm.includes('centro pokemon')) {
        const match = text.match(/^(.+?)\s*·\s*n[ií]vel\s*([\d.]+)$/i);
        if (match) {
          return {
            key: text,
            slug: b?.huntSlug || null,
            pokeId: el.getAttribute('data-poke-id') || null,
            targetName: match[1].trim(),
            targetLevel: parseNumber(match[2]) ?? 1,
          };
        }
      }
    }

    // Fallback pela ponte caso o HUD nativo esteja compacto/oculto
    if (b?.hasState && !b.noCentro && b.huntSlug) {
      const catalogEntry = (b.hunts || []).find((h) => h.slug === b.huntSlug);
      return {
        key: catalogEntry ? `${catalogEntry.nome} · nível ${catalogEntry.nivel}` : b.huntSlug,
        slug: b.huntSlug,
        pokeId: null,
        targetName: catalogEntry?.nome || b.huntSlug,
        targetLevel: catalogEntry?.nivel || 1,
      };
    }

    return null;
  };

  const getSeasonalDayType = () => {
    const btn = $(SEL.seasonalDayBtn);
    if (!btn) return null;
    const direct = canonicalizeType(btn.getAttribute('data-tipo'));
    if (direct) return direct;
    const imgSrc = $('img', btn)?.getAttribute('src') || '';
    const m = imgSrc.match(/\/tipos\/([a-z]+)\./i);
    if (m && VALID_TYPES.has(m[1].toUpperCase())) return m[1].toUpperCase();
    const probe = normalizeText(btn.getAttribute('title') || btn.textContent || '');
    for (const [dayLabel, type] of Object.entries(SEASONAL_DAYS)) {
      if (probe.includes(dayLabel)) return type;
    }
    return null;
  };

  const isInSpecialArena = () => {
    const b = getBridge();
    if (b?.hasState && b.noCentro) return false;
    if (b?.hasState && b.inSpecial) return true;
    const snap = readSessionPanel();
    if (snap?.lugar) {
      const loc = normalizeText(snap.lugar);
      if (loc.includes('boss') || loc.includes('mistica') || loc.includes('safari') || loc.includes('raid') || loc.includes('torre')) {
        return true;
      }
    }
    for (const btn of $$('button')) {
      if (isInsideHud(btn) || !isInteractable(btn)) continue;
      const txt = normalizeText(btn.textContent);
      if (txt.includes('abandonar arena') || txt.includes('sair de casa') || txt.includes('sair da torre')) {
        return true;
      }
    }
    return false;
  };

  const isAtPokemonCenter = () => {
    const b = getBridge();
    if (b?.hasState) {
      if (isInSpecialArena()) return false;
      return Boolean(b.noCentro || b.teamAllDead);
    }

    const loggedIn = Boolean(getActivePokemon() || $(SEL.trLevel)?.textContent?.trim());
    if (!loggedIn) return false;
    if (isInSpecialArena()) return false;
    if (isTeamAllDead()) return true;

    const hunt = getCurrentHunt();
    if (hunt) return false;

    const snap = readSessionPanel();
    if (snap?.lugar && normalizeText(snap.lugar).includes('centro')) {
      return true;
    }
    return true;
  };

  const getBallInventory = () => {
    const opts = $(SEL.autoBallOpts);
    if (opts) {
      const chips = $$(SEL.autoChip, opts);
      if (chips.length > 0) {
        const counts = chips.map((c) => parseNumber($(SEL.chipQty, c)?.textContent ?? c.textContent) ?? 0);
        return { counts, total: counts.reduce((a, b) => a + b, 0), chips };
      }
    }
    const host = $(SEL.caidosBallsHost);
    if (host) {
      const btns = $$(SEL.caidosBallBtn, host);
      if (btns.length > 0) {
        const counts = [0, 0, 0, 0, 0];
        btns.forEach((btn, idx) => {
          const title = normalizeText(btn.getAttribute('title') || '');
          const imgSrc = normalizeText($('img', btn)?.getAttribute('src') || '');
          const found = BALL_MATCHERS.find((m) => title.includes(m.token) || imgSrc.includes(m.img));
          const pos = found ? found.idx : idx;
          if (pos < counts.length) counts[pos] = parseNumber(btn.getAttribute('title') || btn.textContent) ?? 0;
        });
        return { counts, total: counts.reduce((a, b) => a + b, 0), chips: [] };
      }
    }
    return { counts: null, total: null, chips: [] };
  };

  /**
   * Busca botão/link pelo texto visível OU aria-label OU title (corrige botões com ícone cujo textContent é só espaço/quebra de linha).
   */
  const findClickableByText = (text, root = doc, exact = false) => {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const needle = normalizeText(text);
    const matches = (el) => {
      const candidates = [
        normalizeText(el.textContent),
        normalizeText(el.getAttribute?.('aria-label')),
        normalizeText(el.getAttribute?.('title')),
      ].filter(Boolean);
      return candidates.some((c) => (exact ? c === needle : c.includes(needle)));
    };
    const primary = $$('button, a, [role="button"]', root).filter((el) => !isInsideHud(el) && isInteractable(el) && matches(el));
    if (primary.length > 0) {
      primary.sort((a, b) => (a.textContent || '').trim().length - (b.textContent || '').trim().length);
      return primary[0];
    }
    return null;
  };

  const findMenuButtonByImg = (srcPart) =>
    $$('button').find((b) => !isInsideHud(b) && isInteractable(b) && Boolean($(`img[src*="${srcPart}"]`, b))) || null;

  const getVisibleModal = () => {
    const modals = $$(SEL.modal).filter(isVisible);
    return modals[modals.length - 1] || null;
  };

  const closeActiveModal = async () => {
    const closeById = $(SEL.modalClose);
    if (closeById && isInteractable(closeById)) {
      closeById.click();
      await waitFor(() => !getVisibleModal(), 1300);
      await sleep(randomDelay(140, 220));
      return;
    }
    const modal = getVisibleModal();
    if (!modal) return;

    const closeBtn =
      $('.modal-acoes button', modal) ||
      $$('button, a', modal).find((b) => {
        if (!isInteractable(b)) return false;
        const t = normalizeText(b.textContent);
        const aria = normalizeText(b.getAttribute('aria-label'));
        return t === 'x' || t === '×' || t === '✕' || t === 'fechar' || aria.includes('fechar') || aria.includes('close');
      });

    if (closeBtn && isInteractable(closeBtn)) {
      closeBtn.click();
    } else {
      doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    }
    await waitFor(() => !getVisibleModal(), 1300);
    await sleep(randomDelay(140, 220));
  };

  return {
    doc,
    win,
    $,
    $$,
    isInsideHud,
    isVisible,
    isInteractable,
    getDirectText,
    sleep,
    randomDelay,
    waitFor,
    playTone,
    playChime,
    getTrainerInfo,
    getActivePokemon,
    getTeamPokemons,
    isTeamAllDead,
    getCurrentHunt,
    readSessionPanel,
    getSeasonalDayType,
    isInSpecialArena,
    isAtPokemonCenter,
    getBallInventory,
    findClickableByText,
    findMenuButtonByImg,
    getVisibleModal,
    closeActiveModal,
  };
}
