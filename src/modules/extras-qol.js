import { ECO_STYLE_ID, SEL, STORAGE_KEYS } from '../core/constants.js';
import { normalizeText, parseLevel, parseManualQueue } from '../core/utils.js';
import { openMapModal, collectMapCandidates, travelToCandidate } from '../dom/map-navigator.js';

export function applyEcoMode(doc, enabled) {
  const existing = doc.getElementById(ECO_STYLE_ID);
  if (!enabled) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const style = doc.createElement('style');
  style.id = ECO_STYLE_ID;
  style.textContent = `
    body *:not(#pih-companion-root),
    body *:not(#pih-companion-root)::before,
    body *:not(#pih-companion-root)::after {
      animation-duration: 0.001ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.001ms !important;
    }
  `;
  (doc.head || doc.documentElement).appendChild(style);
}

export async function tickDailyPass(ctx, force = false) {
  const { config, state, dom, storage } = ctx;
  if (!force && (config.paused || !config.extras.autoDailyPass)) return;
  if (state.modalLock || dom.isInSpecialArena() || state.shinyOnScreen) return;

  const trainerLv = dom.getTrainerInfo()?.level;
  if (!force && trainerLv !== null && trainerLv < 10) return;

  const nextMs = parseInt(storage.getRaw(STORAGE_KEYS.PASS_NEXT) || '0', 10);
  if (!force && nextMs > Date.now()) return;

  await ctx.withModalLock('Passe Diário', async () => {
    if (dom.getVisibleModal()) await dom.closeActiveModal();
    const passBtn = dom.findMenuButtonByImg('passe-') || dom.findClickableByText('Passe');
    if (!passBtn) {
      storage.setRaw(STORAGE_KEYS.PASS_NEXT, String(Date.now() + 1800_000));
      return;
    }
    passBtn.click();
    try {
      const claimBtn = await dom.waitFor(() => dom.$(SEL.passClaimBtn), 3200, 90, ctx.isAlive);
      if (!claimBtn) return;
      await dom.sleep(260);
      if (!claimBtn.disabled && dom.isInteractable(claimBtn)) {
        claimBtn.click();
        ctx.pushEvent('ok', '🎁 Passe Diário resgatado!');
        ctx.setNote('Passe Diário resgatado!');
        await dom.sleep(500);
      }
      const upd = dom.$(SEL.passClaimBtn);
      const nextTs = parseInt(upd?.querySelector(SEL.passClock)?.getAttribute('data-ps-relogio') || '0', 10);
      storage.setRaw(
        STORAGE_KEYS.PASS_NEXT,
        String(nextTs > Date.now() ? nextTs + 5000 : Date.now() + 3600_000)
      );
    } finally {
      await dom.closeActiveModal();
    }
  }, { force });
}

export async function tickFreePrey(ctx, force = false) {
  const { config, state, dom, storage } = ctx;
  if (!force && (config.paused || !config.extras.autoFreePrey)) return;
  if (state.modalLock || dom.isInSpecialArena() || state.shinyOnScreen) return;

  const now = Date.now();
  if (!force && now - (state.lastPreyCheckAt || 0) < 300_000) return;
  state.lastPreyCheckAt = now;

  const savedDay = storage.getRaw(STORAGE_KEYS.PREY_DAY) || '';
  const todayIso = new Date().toISOString().slice(0, 10);
  if (!force && savedDay === todayIso) return;

  await ctx.withModalLock('Prey Diária', async () => {
    if (dom.getVisibleModal()) await dom.closeActiveModal();
    const bagBtn = dom.findMenuButtonByImg('menu-mochila') || dom.findClickableByText('Mochila');
    if (!bagBtn) return;
    bagBtn.click();

    try {
      const modal = await dom.waitFor(() => dom.getVisibleModal(), 3000, 90, ctx.isAlive);
      if (!modal) return;
      await dom.sleep(240);

      const preyTab = dom.findClickableByText('Prey', modal) || dom.$('[data-bolso="prey"]', modal);
      if (preyTab) {
        preyTab.click();
        await dom.sleep(260);
      }

      const root = await dom.waitFor(() => dom.$(SEL.preyRoot), 2200, 90, ctx.isAlive);
      if (!root) return;
      const dia = root.getAttribute('data-dia') || todayIso;
      if (!force && savedDay === dia) return;

      const cards = dom.$$(SEL.preyCards, root);
      const activeLv = dom.getActivePokemon()?.level ?? 1;
      const huntTarget = normalizeText(dom.getCurrentHunt()?.targetName);

      for (const card of cards) {
        const spinBtn = dom.$(SEL.preySpinBtn, card);
        if (spinBtn && !spinBtn.hidden && !spinBtn.disabled && dom.isInteractable(spinBtn)) {
          spinBtn.click();
          await dom.waitFor(() => dom.$(SEL.preyChooseBox, card), 2400, 90, ctx.isAlive);
          await dom.sleep(240);
        }
        const chooseBox = dom.$(SEL.preyChooseBox, card);
        if (chooseBox) {
          const cells = dom.$$(SEL.preyPokeCells, card).filter(dom.isInteractable);
          if (cells.length > 0) {
            const byHunt = huntTarget
              ? cells.find((c) => normalizeText(`${c.title} ${c.textContent}`).includes(huntTarget))
              : null;
            const byLv = [...cells]
              .map((c) => ({ c, lv: parseLevel(c.textContent || c.title) ?? 9999 }))
              .filter((x) => x.lv <= activeLv)
              .sort((a, b) => b.lv - a.lv)[0]?.c;
            const pick = byHunt || byLv || cells[0];
            pick.click();
            await dom.sleep(280);
            const confirm = dom.$(SEL.confirmarSim) || dom.findClickableByText('Confirmar');
            if (confirm && dom.isInteractable(confirm)) confirm.click();
            ctx.pushEvent('ok', '🎯 Prey grátis do dia escolhida!');
            await dom.sleep(320);
          }
        }
      }

      if (cards.length > 0 && cards.every((c) => c.classList.contains('completa'))) {
        storage.setRaw(STORAGE_KEYS.PREY_DAY, dia);
      }
    } finally {
      await dom.closeActiveModal();
    }
  }, { force });
}

export async function hopTopCatchRoute(ctx, force = false) {
  const { state, dom } = ctx;
  return ctx.withModalLock('Top Catch Hop', async () => {
    const poke = dom.getActivePokemon();
    const modal = await openMapModal(ctx);
    if (!modal) return false;

    let candidates = [];
    try {
      candidates = await collectMapCandidates(ctx, modal, {
        poke,
        useTypeAdvantage: false,
        pokedexFilter: 'Top Catch',
        ascending: true,
      });
      candidates = candidates.filter((c) => !c.isCurrent);
    } finally {
      await dom.closeActiveModal();
    }

    if (candidates.length === 0) {
      ctx.setNote('Top Catch: todas as rotas liberadas já concluídas!');
      return false;
    }

    const unseen = candidates.filter((c) => !state.visitedTopCatch.includes(c.signature));
    const next = unseen[0] || candidates[0];
    state.visitedTopCatch = [...state.visitedTopCatch.slice(-15), next.signature];

    const ok = await travelToCandidate(ctx, next);
    if (ok) {
      ctx.pushEvent('info', `🗺️ Top Catch -> ${next.regionName} (Nv ${next.areaLevel})`);
      ctx.setNote(`Top Catch: ${next.regionName} Nv ${next.areaLevel}`);
    }
    return ok;
  }, { force });
}

export async function goNextManualQueueHunt(ctx) {
  const { config, state, dom, storage } = ctx;
  const entries = parseManualQueue(config.extras.manualQueueText);
  if (entries.length === 0) {
    ctx.setNote('Fila vazia: digite ou cole rotas na aba Avançado.');
    return false;
  }

  return ctx.withModalLock('Fila /hunt', async () => {
    const poke = dom.getActivePokemon();
    const modal = await openMapModal(ctx);
    if (!modal) return false;

    let candidates = [];
    try {
      candidates = await collectMapCandidates(ctx, modal, {
        poke,
        maxLevelOverride: 99999,
        useTypeAdvantage: false,
      });
    } finally {
      await dom.closeActiveModal();
    }

    const saved = storage.getJson(STORAGE_KEYS.QUEUE, { index: 0 });
    const startIdx = (Number(saved.index) || 0) % entries.length;

    for (let offset = 0; offset < entries.length; offset++) {
      const idx = (startIdx + offset) % entries.length;
      const item = entries[idx];
      const needle = normalizeText(item.name);

      const matches = candidates.filter(
        (c) =>
          normalizeText(c.regionName).includes(needle) ||
          normalizeText(c.title).includes(needle) ||
          normalizeText(c.labelText).includes(needle)
      );
      const chosen = (item.level && matches.find((c) => c.areaLevel === item.level)) || matches[0];
      if (!chosen) continue;

      storage.setJson(STORAGE_KEYS.QUEUE, { index: (idx + 1) % entries.length });
      state.queueIndex = (idx + 1) % entries.length;

      const ok = await travelToCandidate(ctx, chosen);
      if (ok) {
        ctx.pushEvent('ok', `📋 Fila /hunt (${idx + 1}/${entries.length}): ${chosen.regionName} Nv${chosen.areaLevel}`);
        ctx.setNote(`Fila: ${chosen.regionName} Nv${chosen.areaLevel}`);
        return true;
      }
    }

    ctx.setNote('Nenhuma rota da fila encontrada entre as áreas liberadas.');
    return false;
  }, { force: true });
}
