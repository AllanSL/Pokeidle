import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

import {
  parseNumber,
  parseLevel,
  extractSpeciesFromCaidoText,
  matchesTargetSpecies,
  parseCombatLogEntry,
  getTypeMultiplier,
  parseManualQueue,
} from '../src/core/utils.js';
import {
  shouldRetreatToSaferRoute,
  selectRecoveryCandidate,
  selectRecoverySlugFromCatalog,
  tickCenterRecovery,
} from '../src/modules/center-recovery.js';
import {
  isShinyCaidoButton,
  shouldThrowAtCaido,
  handleTargetCaptured,
} from '../src/modules/target-capture.js';
import { chooseNextTeamPokemon, evaluateEvolutionDialogRows } from '../src/modules/team-trainer.js';
import { computeLiveMetrics, scoreHuntMetrics, createSessionRecord } from '../src/modules/xp-grind.js';
import { rankHuntsForPokemon, calcMatchupAmp } from '../src/modules/hunt-advisor.js';
import { ratePokemonStats, compareWithBoxBest, meetsMinRank } from '../src/modules/pokemon-rater.js';
import { planDuplicateStorage } from '../src/modules/duplicate-keeper.js';
import { createDomHelpers } from '../src/dom/readers.js';

test('utils: parseNumber, parseLevel e extração de espécie de caídos', () => {
  assert.equal(parseNumber('8.771.347'), 8771347);
  assert.equal(parseLevel('Porygon2 Nv 30'), 30);
  assert.equal(parseLevel('Paras · nível 1'), 1);
  assert.equal(extractSpeciesFromCaidoText('✨ Pikachu Nv 9 4s'), 'Pikachu');
  assert.equal(extractSpeciesFromCaidoText('Shiny Abra Nv.14'), 'Abra');
  assert.equal(matchesTargetSpecies('Abra', 'Pikachu, abra'), true);
  assert.equal(matchesTargetSpecies('Zubat', 'Pikachu, Abra'), false);
});

test('utils: parseCombatLogEntry reconhece abates e capturas com nome da espécie', () => {
  const kill = parseCombatLogEntry('Rattata derrotado! +1.250 xp pokémon +300 ouro');
  assert.deepEqual(kill, { kind: 'kill', species: 'Rattata', xp: 1250, gold: 300 });

  const cap1 = parseCombatLogEntry('Abra foi Capturado');
  assert.equal(cap1.kind, 'capture');
  assert.equal(cap1.species, 'Abra');
  assert.equal(cap1.isShiny, false);

  const cap2 = parseCombatLogEntry('Capturado SHINY: Pikachu (Nv 12) · P2');
  assert.equal(cap2.kind, 'capture');
  assert.equal(cap2.species, 'Pikachu');
  assert.equal(cap2.isShiny, true);
});

test('DOM readers: findClickableByText encontra botões com ícone cujo textContent é espaço em branco usando title/aria-label', () => {
  const iconMapBtn = {
    isConnected: true,
    offsetParent: {},
    disabled: false,
    textContent: '\n   \n',
    getAttribute: (attr) => (attr === 'title' ? 'Mapa (M)' : null),
    closest: () => null,
  };
  const fakeDoc = {
    querySelector: () => null,
    querySelectorAll: (sel) => (sel.includes('button') ? [iconMapBtn] : []),
  };
  const dom = createDomHelpers(fakeDoc, {});
  assert.equal(dom.findClickableByText('Mapa'), iconMapBtn);
});

test('DOM readers: getCurrentHunt retorna null quando bridge indica noCentro=true (mesmo com #hud-hunt mantendo texto antigo)', () => {
  const staleHudHunt = {
    isConnected: true,
    offsetParent: {},
    textContent: 'Paras · nível 1',
    getAttribute: () => null,
    closest: () => null,
  };
  const bridge = { hasState: true, noCentro: true, huntSlug: 'kanto-1', teamCount: 2, teamAllDead: true };
  const fakeDoc = {
    querySelector: (sel) => (sel === '#hud-hunt' ? staleHudHunt : null),
    querySelectorAll: () => [],
  };
  const dom = createDomHelpers(fakeDoc, {}, () => bridge);
  assert.equal(dom.getCurrentHunt(), null);
  assert.equal(dom.isAtPokemonCenter(), true);
  assert.equal(dom.isTeamAllDead(), true);
});

test('Centro Pokémon (Catálogo & Ponte): cura na Enfermeira ANTES de enviar hunt.select e recua após wipes', async () => {
  const catalog = [
    { slug: 'rota-1', nome: 'Rota 1', area: 'kanto', nivel: 3, especies: [{ nome: 'Pidgey' }] },
    { slug: 'floresta-viridian', nome: 'Floresta de Viridian', area: 'kanto', nivel: 8, especies: [{ nome: 'Kakuna' }] },
    { slug: 'mt-moon', nome: 'Mt. Moon', area: 'kanto', nivel: 14, especies: [{ nome: 'Zubat' }] },
    { slug: 'outland-1', nome: 'Outland 1', area: 'outland', nivel: 150, especies: [] },
  ];

  // 1) Retorno normal pelo último slug
  const same = selectRecoverySlugFromCatalog(catalog, {
    trainerLevel: 15,
    pokeLevel: 12,
    lastSlug: 'mt-moon',
    retreat: false,
  });
  assert.equal(same.slug, 'mt-moon');

  // 2) Recuo após wipes repetidos (desce de Nv 14 para rota <= Nv 12 -> floresta-viridian Nv 8)
  const safer = selectRecoverySlugFromCatalog(catalog, {
    trainerLevel: 15,
    pokeLevel: 12,
    lastSlug: 'mt-moon',
    retreat: true,
  });
  assert.equal(safer.slug, 'floresta-viridian');

  // 3) Ciclo completo tickCenterRecovery: envia centro.curar -> restaura HP -> envia hunt.select!
  const sentCmds = [];
  const bridge = {
    socketReady: true,
    hasState: true,
    noCentro: true,
    centroLivreEm: 0,
    huntSlug: 'floresta-viridian',
    lastActiveHuntSlug: 'floresta-viridian',
    huntsLiberadas: [],
    hunts: catalog,
    teamCount: 3,
    teamAllDead: true,
  };

  const fakeCtx = {
    config: {
      paused: false,
      centerRecovery: {
        enabled: true,
        idleWaitSec: 2,
        autoHealClick: true,
        keepNativeAutoReturn: true,
        smartFallbackOnWipes: true,
        maxWipes: 2,
        wipeWindowMin: 5,
      },
      grind: { preferTypeAdvantage: true },
    },
    state: {
      modalLock: null,
      wasInHunt: false,
      centerDetectedAt: Date.now() - 5000,
      manualCenterHold: false,
      wipeTimestamps: [],
      lastHunt: { slug: 'floresta-viridian', targetName: 'Floresta de Viridian', targetLevel: 8 },
      lastMarkerMeta: null,
      bridge,
      stats: { wipes: 1, centerReturns: 0 },
    },
    isAlive: () => true,
    sendBridgeCmd: (payload) => {
      sentCmds.push(payload);
      if (payload.cmd === 'centro.curar') {
        bridge.teamAllDead = false; // Enfermeira curou a equipe!
      } else if (payload.cmd === 'hunt.select') {
        bridge.noCentro = false;
        bridge.huntSlug = payload.slug; // Entrou na hunt!
      }
    },
    setNote: () => {},
    pushEvent: () => {},
    rememberLastHunt: () => {},
    withModalLock: async (_lbl, fn) => fn(),
    dom: {
      $: () => null,
      $$: () => [],
      isInSpecialArena: () => false,
      getCurrentHunt: () => (bridge.noCentro ? null : { key: 'Floresta · nível 8', targetName: 'Kakuna', targetLevel: 8 }),
      isAtPokemonCenter: () => bridge.noCentro,
      isTeamAllDead: () => bridge.teamAllDead,
      getVisibleModal: () => null,
      getActivePokemon: () => ({ name: 'Charmander', level: 10, types: ['FIRE'], hpPercent: bridge.teamAllDead ? 0 : 100 }),
      getTrainerInfo: () => ({ level: 12 }),
      sleep: async () => {},
      waitFor: async (fn) => fn() || null,
      findClickableByText: () => null,
    },
  };

  await tickCenterRecovery(fakeCtx);

  assert.deepEqual(
    sentCmds.map((c) => c.cmd),
    ['centro.curar', 'hunt.select'],
    'Deve SEMPRE curar na Enfermeira antes de selecionar a hunt'
  );
  assert.equal(sentCmds[1].slug, 'floresta-viridian');
  assert.equal(fakeCtx.state.stats.centerReturns, 1);
  assert.equal(bridge.noCentro, false);
});

test('Captura por Alvo: filtra apenas o alvo + shinies, deduplica evento duplo e para ao concluir meta', async () => {
  const cfg = {
    autoCatchEnabled: true,
    shinyGuard: true,
    targetModeEnabled: true,
    targetSpecies: 'Abra',
    targetOnlyCatch: true,
    targetGoalCount: 2,
    targetCapturedCount: 0,
    targetOnComplete: 'stop_capture',
  };

  assert.equal(shouldThrowAtCaido(cfg, { isShiny: false, speciesName: 'Rattata' }), false);
  assert.equal(shouldThrowAtCaido(cfg, { isShiny: false, speciesName: 'Abra' }), true);
  assert.equal(shouldThrowAtCaido(cfg, { isShiny: true, speciesName: 'Rattata' }), true);
  assert.equal(isShinyCaidoButton({ className: 'caido', textContent: '✨ Rattata Nv 4' }), true);

  const fakeCtx = {
    config: { paused: false, capture: { ...cfg } },
    state: { manualCenterHold: false, lastTargetCaptureTs: 0, lastTargetCaptureName: '' },
    dom: { playTone: () => {}, playChime: async () => {}, findClickableByText: () => null },
    saveConfig: () => {},
    pushEvent: () => {},
    setNote: () => {},
    renderHud: () => {},
  };

  // 1ª captura
  await handleTargetCaptured(fakeCtx, 'Abra');
  assert.equal(fakeCtx.config.capture.targetCapturedCount, 1);
  // Evento duplicado no mesmo segundo (ex: bridge + hud-log) é ignorado
  await handleTargetCaptured(fakeCtx, 'Abra');
  assert.equal(fakeCtx.config.capture.targetCapturedCount, 1);

  // Simula 2 segundos depois -> 2ª captura fecha a meta 2/2!
  fakeCtx.state.lastTargetCaptureTs -= 2000;
  const done = await handleTargetCaptured(fakeCtx, 'Abra');
  assert.equal(done, true);
  assert.equal(fakeCtx.config.capture.targetCapturedCount, 2);
  assert.equal(fakeCtx.config.capture.targetModeEnabled, false);
  assert.equal(fakeCtx.config.capture.autoCatchEnabled, false);
});

test('Treino de Equipe & Telemetria & Bundles dist/*', () => {
  const team = [
    { name: 'Charmander', level: 20, power: 60, types: ['FIRE'], hpPercent: 95, isActive: false },
    { name: 'Pidgey', level: 10, power: 25, types: ['NORMAL', 'FLYING'], hpPercent: 30, isActive: true },
  ];
  const rescue = chooseNextTeamPokemon(
    team,
    { name: 'Pidgey', level: 10, types: ['NORMAL'], hpPercent: 30 },
    { rotationMode: 'equilibrar', rescueHpPct: 45, minTrainHpPct: 75 },
    { trainerLevel: 20, huntLevel: 9 }
  );
  assert.equal(rescue.target.name, 'Charmander');
  assert.equal(evaluateEvolutionDialogRows([{ ok: true, text: '1x Shiny Stone' }]).ok, false);

  const start = { abates: 10, xpPokemon: 1000, gold: 500, revivesUsados: 0, pocoesUsadas: 0, xpPokemonH: 0, goldH: 0 };
  const end = { abates: 30, xpPokemon: 4000, gold: 1100, revivesUsados: 0, pocoesUsadas: 0, xpPokemonH: 0, goldH: 0 };
  const rec = createSessionRecord({ key: 'Rota 2 · nível 5', targetName: 'Pidgey', targetLevel: 5 }, { name: 'Charmander', level: 12, hpPercent: 85 }, start, null, 1_000_000);
  rec.latestSnap = end;
  const m = computeLiveMetrics(rec, 1_000_000 + 60_000);
  assert.equal(m.xpPerHour, 180000);
  assert.ok(scoreHuntMetrics(m, 'xp') > 0);
  assert.ok(getTypeMultiplier(['FIRE'], ['GRASS']) > 1);
  assert.equal(parseManualQueue('1. Kakuna Nv 10\n2. Geodude Nv 14').length, 2);
  assert.equal(shouldRetreatToSaferRoute([1000, 2000], 3000, 2, 5).retreat, true);
  assert.ok(selectRecoveryCandidate([{ regionName: 'Rota 1', areaLevel: 3, title: 'Pidgey', labelText: 'Nv 3', signature: 'r1' }], { pokeLevel: 5 }));

  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.version, '1.8.0');

  for (const rel of ['dist/page-bridge.js', 'dist/content-early.js', 'dist/content.js', 'dist/pokeidle-companion.user.js']) {
    const code = fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    assert.ok(code.length > 200, rel);
    assert.doesNotThrow(() => new vm.Script(code, { filename: rel }));
  }
});

test('Regressão page-bridge + modo automático: campo.init da cidade e modal oculto position:fixed NÃO impedem a cura automática', async () => {
  const bridgeCode = fs.readFileSync(new URL('../src/bridge/page-bridge.js', import.meta.url), 'utf8');
  const emittedStates = [];
  const docListeners = {};
  let latestWs = null;

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.listeners = {};
      this.sent = [];
      latestWs = this;
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    send(data) {
      this.sent.push(data);
    }
    receiveServerFrame(obj) {
      for (const fn of this.listeners.message || []) {
        fn({ data: JSON.stringify(obj) });
      }
    }
  }

  const sandbox = {
    window: null,
    location: { href: 'https://pokeidle.io/app', host: 'pokeidle.io', hostname: 'pokeidle.io' },
    URL,
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    WebSocket: FakeWebSocket,
    document: {
      documentElement: { dataset: {} },
      addEventListener(type, fn) {
        (docListeners[type] ||= []).push(fn);
      },
      dispatchEvent(ev) {
        if (ev.type === '__pih_state') emittedStates.push(JSON.parse(ev.detail));
        for (const fn of docListeners[ev.type] || []) fn(ev);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox.window;

  vm.runInNewContext(bridgeCode, sandbox);

  // Jogo abre WebSocket, entra na rota-2, depois morre e recebe campo.init da cidade ("pallet")
  const ws = new sandbox.WebSocket('wss://pokeidle.io/ws');
  ws.receiveServerFrame({
    t: 'welcome',
    hunts: [{ slug: 'rota-2', nome: 'Rota 2', area: 'kanto', nivel: 5 }],
    estado: { level: 10, noCentro: false, huntSlug: 'rota-2', activeId: 1, pokemons: [{ id: 1, slot: 0, hp: 100, maxHp: 100 }] },
  });
  ws.receiveServerFrame({ t: 'batalha', ev: [{ k: 'centro', motivo: 'morte' }] });
  ws.receiveServerFrame({ t: 'estado', estado: { noCentro: true, pkMud: [{ id: 1, hp: 0 }] } });
  // Pacote campo.init da cidade que antes sobrescrevia noCentro = false!
  ws.receiveServerFrame({ t: 'campo.init', mapa: 'centro', slug: 'praca-pallet' });

  const lastEmitted = emittedStates.at(-1);
  assert.equal(lastEmitted.noCentro, true, 'noCentro DEVE continuar true mesmo após campo.init da Praça/Centro');
  assert.equal(lastEmitted.lastActiveHuntSlug, 'rota-2', 'lastActiveHuntSlug DEVE continuar sendo rota-2');
  assert.equal(lastEmitted.teamAllDead, true);

  // Verifica que modal oculto com position:fixed + opacity:0 NÃO é tratado como modal visível
  const hiddenFixedModal = {
    isConnected: true,
    offsetParent: null,
    classList: { contains: () => false },
    getAttribute: () => null,
    closest: () => null,
  };
  const domWithHiddenModal = createDomHelpers(
    {
      querySelector: () => null,
      querySelectorAll: (sel) => (sel.includes('modal') ? [hiddenFixedModal] : []),
    },
    {
      getComputedStyle: () => ({ position: 'fixed', display: 'flex', visibility: 'visible', opacity: '0', pointerEvents: 'none' }),
    },
    () => lastEmitted
  );
  assert.equal(domWithHiddenModal.getVisibleModal(), null, 'Modal position:fixed com opacity:0 não pode bloquear o modo automático');

  // Verifica que retreat=true com catálogo vazio ainda volta para lastSlug em vez de retornar null
  const fallbackOn2ndWipe = selectRecoverySlugFromCatalog([], {
    trainerLevel: 10,
    pokeLevel: 10,
    lastSlug: 'rota-2',
    retreat: true,
  });
  assert.equal(fallbackOn2ndWipe?.slug, 'rota-2');
});

test('Fila em Combate (healTrip): aguarda sair de combate, vai ao Centro, cura e retorna para a hunt', async () => {
  const bridgeCode = fs.readFileSync(new URL('../src/bridge/page-bridge.js', import.meta.url), 'utf8');
  const emittedStates = [];
  const emittedEvents = [];
  const docListeners = {};

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.listeners = {};
      this.sent = [];
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    receiveServerFrame(obj) {
      for (const fn of this.listeners.message || []) {
        fn({ data: JSON.stringify(obj) });
      }
    }
  }

  const sandbox = {
    window: null,
    location: { href: 'https://pokeidle.io/app', host: 'pokeidle.io', hostname: 'pokeidle.io' },
    URL,
    setInterval,
    clearInterval,
    Date,
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    WebSocket: FakeWebSocket,
    document: {
      documentElement: { dataset: {} },
      addEventListener(type, fn) {
        (docListeners[type] ||= []).push(fn);
      },
      dispatchEvent(ev) {
        if (ev.type === '__pih_state') emittedStates.push(JSON.parse(ev.detail));
        if (ev.type === '__pih_battle_ev') emittedEvents.push(JSON.parse(ev.detail));
        for (const fn of docListeners[ev.type] || []) fn(ev);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox.window;

  vm.runInNewContext(bridgeCode, sandbox);

  const ws = new sandbox.WebSocket('wss://pokeidle.io/ws');
  const now0 = Date.now();

  // 1) Jogador está na hunt "floresta-viridian" e em combate ativo (ataque acabou de acontecer!)
  ws.receiveServerFrame({
    t: 'welcome',
    hunts: [{ slug: 'floresta-viridian', nome: 'Floresta de Viridian', area: 'kanto', nivel: 8 }],
    estado: {
      servidorAgora: now0,
      centroLivreEm: now0 + 2600,
      level: 12,
      noCentro: false,
      huntSlug: 'floresta-viridian',
      activeId: 1,
      pokemons: [{ id: 1, slot: 0, hp: 40, maxHp: 100 }],
    },
  });

  // 2) Jogador clica no botão "Ir ao Centro, Curar e Voltar" durante o combate
  sandbox.document.dispatchEvent(
    new sandbox.CustomEvent('__pih_cmd', {
      detail: JSON.stringify({ cmd: 'healTrip.start', slug: 'floresta-viridian' }),
    })
  );

  // Enquanto em combate, NÃO envia centro.ir prematuramente e reporta stage === 'waiting_combat'
  assert.equal(ws.sent.length, 0, 'Não deve enviar centro.ir durante trava de combate');
  assert.equal(emittedStates.at(-1)?.queue?.active, true);
  assert.equal(emittedStates.at(-1)?.queue?.stage, 'waiting_combat');
  assert.ok(emittedStates.at(-1)?.queue?.combatLeftMs > 1000);

  // 3) Servidor libera a trava de combate (centroLivreEm expirou!)
  const now1 = Date.now();
  ws.receiveServerFrame({
    t: 'estado',
    estado: { servidorAgora: now1, centroLivreEm: now1 - 50 },
  });

  assert.deepEqual(ws.sent, [{ t: 'centro.ir' }], 'Assim que sai de combate, envia centro.ir imediatamente');

  // 4) Servidor confirma chegada ao Centro Pokémon -> ponte envia centro.curar imediatamente!
  ws.receiveServerFrame({
    t: 'estado',
    estado: { noCentro: true },
  });
  assert.deepEqual(ws.sent, [{ t: 'centro.ir' }, { t: 'centro.curar' }], 'Ao chegar no Centro, cura imediatamente');

  // Simula resposta da cura (HP cheio) e aguarda ~430ms para o passo de retorno à hunt
  ws.receiveServerFrame({
    t: 'estado',
    estado: { pkMud: [{ id: 1, hp: 100 }] },
  });
  await new Promise((r) => setTimeout(r, 460));

  assert.deepEqual(
    ws.sent,
    [{ t: 'centro.ir' }, { t: 'centro.curar' }, { t: 'hunt.select', slug: 'floresta-viridian' }],
    'Após curar, envia hunt.select para voltar à mesma hunt'
  );

  // 5) Servidor confirma reentrada na hunt -> fila encerra limpa e emite healTripDone!
  ws.receiveServerFrame({
    t: 'batalha',
    ev: [{ k: 'hunt', slug: 'floresta-viridian', nome: 'Floresta de Viridian' }],
  });

  assert.equal(emittedStates.at(-1)?.queue, null, 'Fila limpa ao concluir');
  assert.ok(emittedEvents.some((e) => e.kind === 'healTripDone' && e.slug === 'floresta-viridian'));
});

test('Hunt Advisor Elemental: Bulbasaur Nv 29 prioriza Pedra/Terra (5.5x) e Água/Terra (2.5x) muito acima de Metapod Nv 10 (Bug)', () => {
  const byId = new Map([
    [11, { pokeId: 11, name: 'Metapod', types: ['BUG'] }],
    [60, { pokeId: 60, name: 'Poliwag', types: ['WATER'] }],
    [50, { pokeId: 50, name: 'Diglett', types: ['GROUND'] }],
    [74, { pokeId: 74, name: 'Geodude', types: ['ROCK', 'GROUND'] }],
  ]);
  const byName = new Map([...byId.values()].map((c) => [c.name.toLowerCase(), c]));

  const hunts = [
    { slug: 'metapod-10', nome: 'Metapod', area: 'kanto', nivel: 10, especies: [{ pokeId: 11, nome: 'Metapod', pontos: 10 }] },
    { slug: 'poliwag-10', nome: 'Poliwag', area: 'kanto', nivel: 10, especies: [{ pokeId: 60, nome: 'Poliwag', pontos: 10 }] },
    { slug: 'diglett-10', nome: 'Diglett', area: 'kanto', nivel: 10, especies: [{ pokeId: 50, nome: 'Diglett', pontos: 10 }] },
    { slug: 'geodude-10', nome: 'Geodude', area: 'kanto', nivel: 10, especies: [{ pokeId: 74, nome: 'Geodude', pontos: 10 }] },
  ];

  const bulbasaur = { name: 'Bulbasaur', level: 29, types: ['GRASS', 'POISON'] };
  assert.equal(calcMatchupAmp(['GRASS', 'POISON'], ['ROCK', 'GROUND']), 5.5);
  assert.equal(calcMatchupAmp(['GRASS', 'POISON'], ['WATER']), 2.5);
  assert.equal(calcMatchupAmp(['GRASS', 'POISON'], ['GROUND']), 2.5);
  assert.equal(calcMatchupAmp(['GRASS', 'POISON'], ['BUG']), 1);

  const ranked = rankHuntsForPokemon(hunts, bulbasaur, {
    trainerLevel: 10,
    maxLevel: 10,
    focusMode: 'xp',
    preferTypeAdvantage: true,
    byId,
    byName,
  });

  assert.equal(ranked[0].slug, 'geodude-10', 'Geodude (Pedra/Terra 5.5x) deve ser #1 para Bulbasaur');
  assert.ok(['poliwag-10', 'diglett-10'].includes(ranked[1].slug), 'Água/Terra (2.5x) devem ficar acima de Metapod');
  assert.equal(ranked.at(-1).slug, 'metapod-10', 'Metapod (Bug) deve ficar por último!');
});

test('Avaliador de Rank/IV: classifica S+ até D e detecta exemplar melhor guardado no Box', () => {
  const top = ratePokemonStats({
    id: 1,
    nome: 'Bulbasaur',
    ivs: { hp: 29, atk: 28, def: 30, spAtk: 31, spDef: 27, speed: 29 },
    potencia: 4,
    qualidade: 1.72,
    nota: 2.82,
  });
  assert.equal(top.rank, 'S+');
  assert.equal(top.ivTotal, 174);
  assert.equal(top.ivPct, 94);

  const fraco = ratePokemonStats({
    id: 2,
    nome: 'Magikarp',
    ivs: { hp: 5, atk: 8, def: 4, spAtk: 6, spDef: 7, speed: 9 },
    potencia: 1,
    qualidade: 0.85,
    nota: 0.95,
  });
  assert.equal(fraco.rank, 'D');
  assert.equal(fraco.ivTotal, 39);

  const bomNoBox = {
    id: 99,
    nome: 'Magikarp',
    level: 5,
    iv: 152,
    potencia: 3,
    qualidade: 1.55,
    nota: 2.38,
  };
  const tip = compareWithBoxBest({ id: 2, iv: 39, nota: 0.95 }, bomNoBox);
  assert.ok(tip, 'Deve avisar que existe um Magikarp muito melhor no Box');
  assert.equal(tip.rank, 'S');
});

test('Captura por Alvo com Rank Mínimo: ignora Rank C e só para quando capturar Rank >= A', async () => {
  assert.equal(meetsMinRank('C', 'A'), false);
  assert.equal(meetsMinRank('A', 'A'), true);
  assert.equal(meetsMinRank('S+', 'S'), true);

  const fakeCtx = {
    config: {
      paused: false,
      capture: {
        autoCatchEnabled: true,
        targetModeEnabled: true,
        targetSpecies: 'Abra',
        targetOnlyCatch: true,
        targetGoalCount: 1,
        targetCapturedCount: 0,
        targetMinRank: 'A',
        targetOnComplete: 'stop_capture',
      },
    },
    state: { manualCenterHold: false, lastTargetCaptureTs: 0, lastTargetCaptureName: '' },
    dom: { playTone: () => {}, playChime: async () => {}, findClickableByText: () => null },
    saveConfig: () => {},
    pushEvent: () => {},
    setNote: () => {},
    renderHud: () => {},
  };

  // 1) Evento simples do #hud-log (sem stats) não pode parar quando há filtro de Rank
  const fromLog = await handleTargetCaptured(fakeCtx, 'Abra', null);
  assert.equal(fromLog, false);
  assert.equal(fakeCtx.config.capture.targetCapturedCount, 0);

  // 2) Captura um Abra Rank C -> não conta e continua caçando!
  const rankC = await handleTargetCaptured(fakeCtx, 'Abra', { id: 10, nome: 'Abra', iv: 65, nota: 1.25 });
  assert.equal(rankC, false);
  assert.equal(fakeCtx.config.capture.targetCapturedCount, 0);
  assert.equal(fakeCtx.config.capture.autoCatchEnabled, true);

  // 3) Captura um Abra Rank S -> passa no filtro (>= A), conclui meta e desliga a captura!
  const rankS = await handleTargetCaptured(fakeCtx, 'Abra', { id: 11, nome: 'Abra', iv: 155, nota: 2.45 });
  assert.equal(rankS, true);
  assert.equal(fakeCtx.config.capture.targetCapturedCount, 1);
  assert.equal(fakeCtx.config.capture.targetModeEnabled, false);
  assert.equal(fakeCtx.config.capture.autoCatchEnabled, false);
});

test('Guardar Repetidos Mais Fracos: respeita critério (Rank, IV, Nível, Potência), protege Shinies e troca ativo antes de guardar', () => {
  const team = [
    // Dois Bulbasaurs: id 1 tem nível alto (29) mas Rank C; id 2 tem nível menor (14) mas Rank S e IV alto
    { id: 1, speciesId: 1, nome: 'Bulbasaur', level: 29, slot: 0, hp: 90, maxHp: 90, iv: 60, potencia: 1, nota: 1.15, shiny: false },
    { id: 2, speciesId: 1, nome: 'Bulbasaur', level: 14, slot: 1, hp: 50, maxHp: 50, iv: 162, potencia: 3, nota: 2.45, shiny: false },
    // Dois Magikarps: id 3 é fraco mas SHINY (deve ser protegido!), id 4 é normal mais forte
    { id: 3, speciesId: 129, nome: 'Magikarp', level: 5, slot: 2, hp: 20, maxHp: 20, iv: 40, potencia: 1, nota: 0.9, shiny: true },
    { id: 4, speciesId: 129, nome: 'Magikarp', level: 12, slot: 3, hp: 40, maxHp: 40, iv: 120, potencia: 2, nota: 1.8, shiny: false },
  ];

  // Critério 'rank': guarda Bulbasaur id 1 (Rank C) e troca ativo para id 2 (Rank S); NÃO guarda Magikarp Shiny!
  const byRank = planDuplicateStorage({
    teamDetails: team,
    activeId: 1,
    options: { scope: 'team', criterion: 'rank', protectShiny: true },
  });
  assert.equal(byRank.totalDuplicates, 1);
  assert.equal(byRank.actions[0].kind, 'team_to_depot');
  assert.equal(byRank.actions[0].pokemon.id, 1);
  assert.equal(byRank.actions[0].keptBest.id, 2);
  assert.equal(byRank.actions[0].switchActiveTo, 2, 'Deve trocar o Pokémon ativo antes de remover do time');

  // Critério 'level': mantém Bulbasaur id 1 (Nv 29) e guarda id 2 (Nv 14)
  const byLevel = planDuplicateStorage({
    teamDetails: team,
    activeId: 1,
    options: { scope: 'team', criterion: 'level', protectShiny: true },
  });
  assert.equal(byLevel.totalDuplicates, 1);
  assert.equal(byLevel.actions[0].pokemon.id, 2);
  assert.equal(byLevel.actions[0].keptBest.id, 1);
  assert.equal(byLevel.actions[0].switchActiveTo, null);

  // Critério 'iv' + scope 'collection': move repetido mais fraco da Coleção para o Depósito
  const collection = [
    { id: 101, speciesId: 25, nome: 'Pikachu', level: 10, slot: null, naColecao: true, iv: 155, potencia: 2, nota: 2.1, shiny: false },
    { id: 102, speciesId: 25, nome: 'Pikachu', level: 18, slot: null, naColecao: true, iv: 88, potencia: 1, nota: 1.4, shiny: false },
  ];
  const byColIv = planDuplicateStorage({
    teamDetails: team,
    collectionDetails: collection,
    activeId: 1,
    options: { scope: 'collection', criterion: 'iv', protectShiny: true },
  });
  assert.equal(byColIv.totalDuplicates, 1);
  assert.equal(byColIv.actions[0].kind, 'collection_to_depot');
  assert.equal(byColIv.actions[0].pokemon.id, 102);
  assert.equal(byColIv.actions[0].keptBest.id, 101);
});
