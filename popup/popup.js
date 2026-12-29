const $ = (id) => document.getElementById(id);

async function findGameTab() {
  const tabs = await chrome.tabs.query({ url: ['https://pokeidle.io/app*', 'https://www.pokeidle.io/app*'] });
  return tabs[0] || null;
}

async function sendToGame(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    return null;
  }
}

function renderSnapshot(snap) {
  const badge = $('badge');
  const statusLine = $('status-line');
  const btnPause = $('btn-toggle-pause');
  const btnShow = $('btn-show-hud');

  if (!snap) {
    badge.textContent = 'Offline';
    badge.className = 'badge off';
    statusLine.textContent = 'Abra pokeidle.io/app para usar o painel';
    btnPause.disabled = true;
    btnShow.disabled = true;
    return;
  }

  btnPause.disabled = false;
  btnShow.disabled = false;

  if (snap.paused) {
    badge.textContent = 'Pausado';
    badge.className = 'badge paused';
    btnPause.textContent = '▶ Retomar Automação';
  } else {
    badge.textContent = 'Ativo';
    badge.className = 'badge';
    btnPause.textContent = '⏸ Pausar Automação';
  }

  statusLine.textContent = snap.lastNote || 'Monitorando interface do jogo';
  $('st-poke').textContent = snap.pokemon || '—';
  $('st-hunt').textContent = snap.location || '—';
  $('st-xph').textContent = snap.xpPerHour || '—';
  $('st-cph').textContent = snap.capturesPerHour || '—';
  $('st-target').textContent = snap.targetSummary || 'Desligado';
}

async function init() {
  const tab = await findGameTab();

  $('btn-open-game').addEventListener('click', async () => {
    const existing = await findGameTab();
    if (existing) {
      await chrome.tabs.update(existing.id, { active: true });
      await chrome.windows.update(existing.windowId, { focused: true });
    } else {
      await chrome.tabs.create({ url: 'https://pokeidle.io/app' });
    }
    window.close();
  });

  if (!tab) {
    renderSnapshot(null);
    return;
  }

  $('btn-open-game').textContent = 'Ir para aba do jogo';
  const snap = await sendToGame(tab.id, { type: 'PIH_GET_STATUS' });
  renderSnapshot(snap);

  $('btn-toggle-pause').addEventListener('click', async () => {
    const updated = await sendToGame(tab.id, { type: 'PIH_TOGGLE_PAUSE' });
    renderSnapshot(updated);
  });

  $('btn-show-hud').addEventListener('click', async () => {
    const updated = await sendToGame(tab.id, { type: 'PIH_RESET_HUD' });
    renderSnapshot(updated);
  });
}

init();
