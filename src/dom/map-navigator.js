import { SEL, TYPE_LABELS_PT } from '../core/constants.js';
import { normalizeText, parseLevel } from '../core/utils.js';

export const computeMaxSafeLevel = (trainerLv, pokeLv, margin = 2) => {
  const p = Number.isFinite(pokeLv) ? pokeLv : 1;
  const t = Number.isFinite(trainerLv) ? trainerLv : p;
  const m = Number.isFinite(margin) ? margin : 0;
  return Math.max(1, Math.min(t, p + m));
};

export const getMarkerSignature = (btn, regionName) => {
  const left = btn.style?.left || '';
  const top = btn.style?.top || '';
  const title = btn.getAttribute?.('title') || btn.getAttribute?.('aria-label') || '';
  const level = parseLevel(btn.textContent) ?? 0;
  return `${regionName}::${level}::${left},${top}::${title}`;
};

export const isTravelConfirmText = (txt) => {
  const t = normalizeText(txt);
  return t === 'ir' || t.includes('viajar') || t.includes('cacar') || t.includes('entrar');
};

export const isMapModalOpen = (dom) => {
  const modal = dom.getVisibleModal();
  return Boolean(modal && dom.$(SEL.mapBar, modal));
};

export function findMapOpenButton(dom) {
  const byId = dom.$('#btn-mapa');
  if (byId && dom.isInteractable(byId)) return byId;
  return (
    dom.findMenuButtonByImg('menu-mapa') ||
    dom.findMenuButtonByImg('mapa') ||
    dom.findClickableByText('Mapa')
  );
}

export async function openMapModal(ctx) {
  const { dom, isAlive } = ctx;
  if (isMapModalOpen(dom)) return dom.getVisibleModal();
  if (dom.getVisibleModal()) await dom.closeActiveModal();

  const mapBtn = findMapOpenButton(dom);
  if (!mapBtn) return null;
  mapBtn.click();

  const modal = await dom.waitFor(() => (isMapModalOpen(dom) ? dom.getVisibleModal() : null), 3600, 90, isAlive);
  if (modal) await dom.sleep(dom.randomDelay(200, 320));
  return modal;
}

export async function ensureMapViewMode(dom, modal, modeLabel = 'MAPA') {
  const btns = dom.$$(SEL.mapViewModeBtns, modal);
  const target = btns.find((b) => normalizeText(b.textContent) === normalizeText(modeLabel));
  if (target && !target.classList.contains('on') && dom.isInteractable(target)) {
    target.click();
    await dom.sleep(dom.randomDelay(180, 280));
  }
}

export async function applyMapFilters(
  ctx,
  modal,
  { pokemonTypes = [], useTypeAdvantage = false, onlyUnlocked = true, pokedexFilter = null } = {}
) {
  const { dom, isAlive } = ctx;
  const bar = dom.$(SEL.mapBar, modal);
  if (!bar) return;

  const tipoBtn = dom.$$('button', bar).find((b) => normalizeText(b.textContent).startsWith('tipo'));
  if (tipoBtn && dom.isInteractable(tipoBtn)) {
    const openTipo = async () => {
      if (!dom.findClickableByText('todos os tipos', modal, true)) {
        tipoBtn.click();
        await dom.waitFor(() => dom.findClickableByText('todos os tipos', modal, true), 1200, 80, isAlive);
        await dom.sleep(110);
      }
    };
    await openTipo();
    const resetBtn = dom.findClickableByText('todos os tipos', modal, true);
    if (resetBtn) {
      resetBtn.click();
      await dom.sleep(130);
    }
    if (useTypeAdvantage && pokemonTypes.length > 0) {
      await openTipo();
      for (const type of pokemonTypes) {
        const ptLabel = TYPE_LABELS_PT[type] || type;
        const opt =
          dom.findClickableByText(ptLabel, modal, true) ||
          dom.findClickableByText(type, modal, true);
        if (opt) {
          opt.click();
          await dom.sleep(110);
        }
      }
      const weakBtn = dom.findClickableByText('Fraco contra', modal, true);
      if (weakBtn) {
        weakBtn.click();
        await dom.sleep(130);
      }
    }
    if (dom.findClickableByText('todos os tipos', modal, true)) {
      tipoBtn.click();
      await dom.sleep(110);
    }
  }

  const dexBtn = dom.$$('button', bar).find((b) => normalizeText(b.textContent).startsWith('pokedex'));
  if (dexBtn && dom.isInteractable(dexBtn)) {
    const wanted = pokedexFilter || 'Todos';
    if (!normalizeText(dexBtn.textContent).includes(normalizeText(wanted))) {
      dexBtn.click();
      const opt = await dom.waitFor(
        () => dom.findClickableByText(wanted, modal, wanted === 'Todos'),
        1200,
        80,
        isAlive
      );
      if (opt) {
        opt.click();
        await dom.sleep(130);
      } else {
        dexBtn.click();
        await dom.sleep(100);
      }
    }
  }

  if (onlyUnlocked) {
    const nivelBtn = dom.$$('button', bar).find((b) => normalizeText(b.textContent).startsWith('nivel'));
    if (nivelBtn && dom.isInteractable(nivelBtn)) {
      const findCb = () =>
        dom.$$('input[type="checkbox"]', modal).find((cb) => {
          const holder = cb.closest('label, div');
          return normalizeText(holder?.textContent).includes('liberadas') && dom.isVisible(cb);
        });
      if (!findCb()) {
        nivelBtn.click();
        await dom.waitFor(findCb, 1200, 80, isAlive);
        await dom.sleep(110);
      }
      const cb = findCb();
      if (cb && !cb.checked) {
        cb.click();
        await dom.sleep(130);
      }
      if (findCb()) {
        nivelBtn.click();
        await dom.sleep(100);
      }
    }
  }
}

export async function collectMapCandidates(
  ctx,
  modal,
  { poke = null, maxLevelOverride = null, useTypeAdvantage = false, pokedexFilter = null, ascending = false } = {}
) {
  const { config, dom } = ctx;
  await ensureMapViewMode(dom, modal, 'MAPA');
  await applyMapFilters(ctx, modal, {
    pokemonTypes: poke?.types || [],
    useTypeAdvantage,
    onlyUnlocked: true,
    pokedexFilter,
  });

  const pokeLv = poke?.level ?? 1;
  const trainerLv = dom.getTrainerInfo()?.level ?? pokeLv;
  const maxLv =
    maxLevelOverride !== null
      ? maxLevelOverride
      : computeMaxSafeLevel(trainerLv, pokeLv, config.grind.maxLevelAbovePoke);

  const regions = dom.$$(SEL.mapRegionUnlocked, modal);
  const candidates = [];

  for (const regBtn of regions) {
    const regionName = (regBtn.textContent || '').split('\n')[0].trim();
    if (!regBtn.classList.contains('on')) {
      regBtn.click();
      await dom.sleep(dom.randomDelay(200, 310));
    }
    const markers = dom.$$(SEL.mapMarkerUnlocked, modal).filter(dom.isInteractable);
    markers.forEach((btn, idx) => {
      const areaLevel = parseLevel(btn.textContent) ?? 1;
      if (areaLevel > maxLv) return;
      const title = btn.getAttribute('title') || btn.getAttribute('aria-label') || (btn.textContent || '').trim();
      candidates.push({
        regionName,
        areaLevel,
        title,
        labelText: (btn.textContent || '').replace(/\s+/g, ' ').trim(),
        indexInRegion: idx,
        signature: getMarkerSignature(btn, regionName),
        isCurrent: btn.classList.contains('on'),
      });
    });
  }

  candidates.sort((a, b) => (ascending ? a.areaLevel - b.areaLevel : b.areaLevel - a.areaLevel));
  return candidates;
}

export async function travelToCandidate(ctx, meta) {
  const { config, state, dom, isAlive } = ctx;
  if (!meta) return false;
  if (config.capture.shinyGuard && state.shinyOnScreen) return false;

  const cooldownLeft = 10500 - (Date.now() - (state.lastAreaSwitchAt || 0));
  if (cooldownLeft > 0) {
    ctx.setNote(`Aguardando trava de mapa (${(cooldownLeft / 1000).toFixed(1)}s)...`);
    await dom.sleep(cooldownLeft);
  }
  if (config.capture.shinyGuard && state.shinyOnScreen) return false;

  const modal = await openMapModal(ctx);
  if (!modal) return false;

  await ensureMapViewMode(dom, modal, 'MAPA');
  await applyMapFilters(ctx, modal, { useTypeAdvantage: false, onlyUnlocked: true, pokedexFilter: null });

  const regBtn = dom.$$(SEL.mapRegionUnlocked, modal).find((b) =>
    normalizeText(b.textContent).startsWith(normalizeText(meta.regionName))
  );
  if (!regBtn) {
    await dom.closeActiveModal();
    return false;
  }
  if (!regBtn.classList.contains('on')) {
    regBtn.click();
    await dom.sleep(dom.randomDelay(200, 310));
  }

  const markers = dom.$$(SEL.mapMarkerUnlocked, modal).filter(dom.isInteractable);
  let targetBtn = markers.find((b) => getMarkerSignature(b, meta.regionName) === meta.signature);
  if (!targetBtn && meta.title) {
    targetBtn = markers.find(
      (b) =>
        normalizeText(b.getAttribute('title') || b.textContent) === normalizeText(meta.title) &&
        (parseLevel(b.textContent) ?? 0) === meta.areaLevel
    );
  }
  if (!targetBtn && markers[meta.indexInRegion]) targetBtn = markers[meta.indexInRegion];

  if (!targetBtn) {
    await dom.closeActiveModal();
    return false;
  }

  if (targetBtn.classList.contains('on') && dom.getCurrentHunt()) {
    await dom.closeActiveModal();
    state.lastMarkerMeta = meta;
    return true;
  }

  const prevHuntKey = dom.getCurrentHunt()?.key || null;
  targetBtn.click();

  const ok = await dom.waitFor(
    () => {
      if (!dom.getVisibleModal() && dom.getCurrentHunt()) return true;
      const nowKey = dom.getCurrentHunt()?.key || null;
      if (nowKey && nowKey !== prevHuntKey) return true;
      const activeModal = dom.getVisibleModal();
      if (activeModal) {
        const confirmBtn =
          dom.$(SEL.confirmarSim) ||
          dom.$$('button', activeModal).find((b) => {
            if (!dom.isInteractable(b) || b.closest(SEL.mapBar) || b.closest(SEL.mapWorld)) return false;
            return isTravelConfirmText(b.textContent);
          });
        if (confirmBtn && dom.isInteractable(confirmBtn)) confirmBtn.click();
      }
      return false;
    },
    2900,
    130,
    isAlive
  );

  if (dom.getVisibleModal()) await dom.closeActiveModal();
  if (ok) {
    state.lastAreaSwitchAt = Date.now();
    state.lastMarkerMeta = meta;
    ctx.rememberLastHunt(dom.getCurrentHunt(), meta);
    await dom.sleep(dom.randomDelay(260, 420));
  }
  return Boolean(ok);
}
