import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

import { VERSION } from '../src/core/constants.js';
import {
  parseNumber,
  parseLevel,
  extractSpeciesFromCaidoText,
  matchesTargetSpecies,
  parseCombatLogEntry,
  getTypeMultiplier,
  parseManualQueue,
  formatRatePerHour,
  formatDurationShort,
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
  createCaptureTracker,
  recordCaptureEvent,
  computeCaptureRateMetrics,
  processCaidosContainer,
  processBridgeCaidos,
  selectBestBallIdFromBridge,
  resolveAutoBuyBallChoice,
  planAutoBuyBalls,
  tickAutoBuyBalls,
  isPocketModeActive,
  isCaptureControlClickable,
} from '../src/modules/target-capture.js';
import {
  chooseNextTeamPokemon,
  evaluateEvolutionDialogRows,
  shouldHealForDeadTeammates,
  pickPostHealTrainee,
} from '../src/modules/team-trainer.js';
import { computeLiveMetrics, scoreHuntMetrics, createSessionRecord } from '../src/modules/xp-grind.js';
import {
  rankHuntsForPokemon,
  calcMatchupAmp,
  listCatchableTargetSpecies,
  findHuntForTargetSpecies,
  calculateSpeciesCatchChances,
  getHuntCatchChances,
} from '../src/modules/hunt-advisor.js';
import { ratePokemonStats, compareWithBoxBest, meetsMinRank, compareTwoPokemons, diagnosePokemon } from '../src/modules/pokemon-rater.js';
import { planDuplicateStorage, planBoxUpgradesForTeam } from '../src/modules/duplicate-keeper.js';
import { planBoxCleanup, getSellProtectionReasons } from '../src/modules/box-cleaner.js';
import {
  listOwnedSpeciesForExport,
  filterPokemonsForExport,
  formatPokemonsAsMarkdown,
  formatPokemonsAsCsv,
} from '../src/modules/pokemon-exporter.js';
import { syncGameOverlays, parseCardStatsFromText } from '../src/ui/game-overlays.js';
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
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.version, '1.22.1');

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

  // Regressão Number(null) === 0: quando iv é null mas ivs individuais existem, deve somar os 6 IVs (nunca 0%!)
  const dratiniNullIv = ratePokemonStats({
    id: 5,
    nome: 'Dratini',
    iv: null,
    ivs: { hp: 16, atk: 18, def: 15, spAtk: 17, spDef: 16, speed: 16 }, // soma = 98 (53%)
    potencia: 2,
    qualidade: 1.57,
    nota: 2.253,
  });
  assert.equal(dratiniNullIv.ivTotal, 98);
  assert.equal(dratiniNullIv.ivPct, 53);
  assert.equal(dratiniNullIv.rank, 'A');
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

test('Dropdown de Pokémon Alvo: lista apenas espécies de rotas liberadas e encontra a melhor rota para ir', () => {
  const hunts = [
    {
      slug: 'rota-24',
      nome: 'Rota 24',
      area: 'kanto',
      nivel: 12,
      especies: [
        { pokeId: 63, nome: 'Abra', pontos: 3 },
        { pokeId: 43, nome: 'Oddish', pontos: 2 },
      ],
    },
    {
      slug: 'rota-25',
      nome: 'Rota 25',
      area: 'kanto',
      nivel: 15,
      especies: [{ pokeId: 63, nome: 'Abra', pontos: 6 }],
    },
    {
      slug: 'caverna-cerulean',
      nome: 'Caverna Cerulean',
      area: 'kanto',
      nivel: 60,
      especies: [{ pokeId: 150, nome: 'Mewtwo', pontos: 1 }],
    },
  ];

  // Treinador Nv 20: Caverna Cerulean (Nv 60) não deve aparecer; Abra deve apontar para Rota 25 (maior peso de spawn)
  const species = listCatchableTargetSpecies(hunts, { trainerLevel: 20 });
  assert.deepEqual(
    species.map((s) => s.name),
    ['Abra', 'Oddish']
  );

  const abraHunt = findHuntForTargetSpecies('Abra', hunts, { trainerLevel: 20 });
  assert.ok(abraHunt);
  assert.equal(abraHunt.bestSlug, 'rota-25');
  assert.equal(abraHunt.bestHuntLevel, 15);

  const locked = findHuntForTargetSpecies('Mewtwo', hunts, { trainerLevel: 20 });
  assert.equal(locked, null);
});

test('Promover Mais Forte do Box p/ Equipe: troca mesma espécie mais forte, protege Shinies e funciona até com 1 Pokémon no time', () => {
  // Cenário 1: Time com 1 Bulbasaur (Rank C) e no Box existe Bulbasaur (Rank S)
  const singleTeam = [
    { id: 10, speciesId: 1, nome: 'Bulbasaur', level: 20, slot: 0, hp: 60, maxHp: 60, iv: 65, potencia: 1, nota: 1.2, shiny: false },
  ];
  const box = [
    { id: 20, speciesId: 1, nome: 'Bulbasaur', level: 10, slot: null, hp: 35, maxHp: 35, iv: 168, potencia: 3, nota: 2.55, shiny: false },
    { id: 21, speciesId: 25, nome: 'Pikachu', level: 30, slot: null, hp: 80, maxHp: 80, iv: 175, potencia: 4, nota: 2.9, shiny: false },
  ];

  // Critério 'rank': promove Bulbasaur id 20 (mesma espécie!) usando slot livre 1; NÃO troca por Pikachu (espécie diferente)
  const upRank = planBoxUpgradesForTeam({
    teamDetails: singleTeam,
    boxCandidates: box,
    activeId: 10,
    options: { criterion: 'rank', protectShiny: true },
  });
  assert.equal(upRank.totalUpgrades, 1);
  assert.equal(upRank.upgrades[0].teamPokemon.id, 10);
  assert.equal(upRank.upgrades[0].boxPokemon.id, 20);
  assert.equal(upRank.upgrades[0].freeSlot, 1, 'Deve usar slot livre para nunca esvaziar time de 1 Pokémon');
  assert.equal(upRank.upgrades[0].wasActive, true);

  // Critério 'level': Bulbasaur da equipe (Nv 20) já é mais forte que o do Box (Nv 10) -> não promove
  const upLevel = planBoxUpgradesForTeam({
    teamDetails: singleTeam,
    boxCandidates: box,
    activeId: 10,
    options: { criterion: 'level', protectShiny: true },
  });
  assert.equal(upLevel.totalUpgrades, 0);

  // Empate de nota (diferença <= 0.02) NÃO deve disparar troca infinita
  const equalBox = [
    { id: 22, speciesId: 1, nome: 'Bulbasaur', level: 12, slot: null, hp: 40, maxHp: 40, iv: 68, potencia: 1, nota: 1.21, shiny: false },
  ];
  const upEqual = planBoxUpgradesForTeam({
    teamDetails: singleTeam,
    boxCandidates: equalBox,
    activeId: 10,
    options: { criterion: 'rank', protectShiny: true },
  });
  assert.equal(upEqual.totalUpgrades, 0, 'Pokémon com mesma nota (diferença <= 0.02) não deve causar troca');

  // Circuit-breaker: ID em skipBoxIds não deve ser tentado novamente no modo automático
  const upSkipped = planBoxUpgradesForTeam({
    teamDetails: singleTeam,
    boxCandidates: box,
    activeId: 10,
    options: { criterion: 'rank', protectShiny: true, skipBoxIds: new Set(['20']) },
  });
  assert.equal(upSkipped.totalUpgrades, 0, 'ID em pausa (skipBoxIds) não deve disparar loop');

  // Proteção de Shiny: se o da equipe for Shiny, NÃO substitui por um normal mais forte
  const shinyTeam = [{ ...singleTeam[0], shiny: true }];
  const upShiny = planBoxUpgradesForTeam({
    teamDetails: shinyTeam,
    boxCandidates: box,
    activeId: 10,
    options: { criterion: 'rank', protectShiny: true },
  });
  assert.equal(upShiny.totalUpgrades, 0);
});

test('Fila teamOps.queue: sai de combate, vai ao Centro, cura, troca Pokémon do Box na Equipe e volta para a hunt', async () => {
  const bridgeCode = fs.readFileSync(new URL('../src/bridge/page-bridge.js', import.meta.url), 'utf8');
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
  ws.receiveServerFrame({
    t: 'welcome',
    hunts: [{ slug: 'rota-2', nome: 'Rota 2', area: 'kanto', nivel: 5 }],
    estado: {
      servidorAgora: now0,
      centroLivreEm: now0 + 120,
      level: 15,
      noCentro: false,
      huntSlug: 'rota-2',
      activeId: 10,
      pokemons: [
        { id: 10, speciesId: 1, nome: 'Bulbasaur', level: 10, slot: 0, hp: 40, maxHp: 40 },
        { id: 20, speciesId: 1, nome: 'Bulbasaur', level: 8, slot: null, hp: 35, maxHp: 35 },
      ],
    },
  });

  // Dispara fila de promoção do Box estando em hunt + combate
  sandbox.document.dispatchEvent(
    new sandbox.CustomEvent('__pih_cmd', {
      detail: JSON.stringify({
        cmd: 'teamOps.queue',
        returnSlug: 'rota-2',
        label: 'Promover Bulbasaur',
        ops: [
          { t: 'team.move', pokemonId: 20, slot: 1 },
          { t: 'team.active', pokemonId: 20 },
          { t: 'team.move', pokemonId: 10, slot: null },
        ],
      }),
    })
  );

  // Aguarda trava de combate acabar e enviar centro.ir
  await new Promise((r) => setTimeout(r, 260));
  assert.ok(ws.sent.some((f) => f.t === 'centro.ir'), 'Deve enviar centro.ir após sair de combate');

  // Servidor confirma chegada no Centro Pokémon
  ws.receiveServerFrame({ t: 'estado', estado: { noCentro: true, centroLivreEm: 0 } });

  // Aguarda cura + envio dos 3 frames de troca + hunt.select
  await new Promise((r) => setTimeout(r, 2250));
  const types = ws.sent.map((f) => f.t);
  assert.ok(types.includes('centro.curar'), 'Deve curar no Centro');
  assert.ok(ws.sent.some((f) => f.t === 'team.move' && f.pokemonId === 20 && f.slot === 1), 'Deve mover exemplar do Box para slot 1');
  assert.ok(ws.sent.some((f) => f.t === 'team.active' && f.pokemonId === 20), 'Deve ativar o exemplar promovido');
  assert.ok(ws.sent.some((f) => f.t === 'team.move' && f.pokemonId === 10 && f.slot === null), 'Deve guardar o antigo no Depósito');
  assert.ok(ws.sent.some((f) => f.t === 'hunt.select' && f.slug === 'rota-2'), 'Deve voltar automaticamente para a rota-2');

  // Servidor confirma retorno para a hunt
  ws.receiveServerFrame({ t: 'estado', estado: { noCentro: false, huntSlug: 'rota-2' } });
  assert.ok(emittedEvents.some((e) => e.kind === 'teamOpsDone'), 'Deve emitir teamOpsDone ao retornar à hunt');
});

test('Selos de Rank na Box/Depósito: injeta badge de Rank em cards com data-id dentro do modal aberto sem duplicar em filhos', () => {
  const createdBadges = [];
  const makeNode = (attrs = {}, parent = null) => {
    const children = [];
    const node = {
      dataset: {},
      style: {},
      parentElement: parent,
      children,
      className: '',
      textContent: '',
      title: '',
      isConnected: true,
      offsetParent: {},
      getAttribute: (k) => attrs[k] ?? null,
      closest: () => null,
      querySelector: (sel) => {
        if (sel.includes('data-pih-slot')) {
          return children.find((c) => c.dataset?.pihSlot) || null;
        }
        return null;
      },
      appendChild: (c) => {
        c.parentElement = node;
        children.push(c);
        return c;
      },
      remove: () => {},
    };
    return node;
  };

  const modal = makeNode({ class: 'modal-caixa' });
  const cardS = makeNode({ 'data-id': '501' }, modal);
  const childBtnSameId = makeNode({ 'data-id': '501' }, cardS);
  const cardD = makeNode({ 'data-id': '502' }, modal);
  modal.querySelectorAll = (sel) => (sel.includes('[data-id]') ? [cardS, childBtnSameId, cardD] : []);

  const fakeDoc = {
    head: makeNode(),
    body: null,
    getElementById: () => null,
    createElement: (tag) => {
      const el = makeNode();
      el.tagName = tag.toUpperCase();
      if (tag === 'span') createdBadges.push(el);
      return el;
    },
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel.includes('.modal-caixa')) return [modal];
      if (sel.includes('[data-id]')) return [cardS, childBtnSameId, cardD];
      return [];
    },
  };
  const fakeWin = {
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', position: 'static' }),
  };

  const dom = createDomHelpers(fakeDoc, fakeWin);
  syncGameOverlays({
    config: { extras: { showInlineBadges: true }, grind: { focusMode: 'xp' } },
    state: {
      bridge: {
        teamDetails: [],
        boxBestBySpecies: {},
        pokemonMeta: {
          501: [165, 3, 1.5, 2.55, 0], // Rank S
          502: [40, 1, 1.0, 0.85, 0],  // Rank D
        },
      },
    },
    dom,
  });

  assert.equal(createdBadges.length, 2, 'Deve criar exatamente 2 selos (sem duplicar no botão filho com mesmo data-id)');
  assert.equal(createdBadges[0].textContent, 'Rank S+');
  assert.equal(createdBadges[1].textContent, 'Rank D');
  assert.equal(cardS.style.position, 'relative');
});

test('Regressão _requireInTeamId: NÃO remove Pokémon da equipe se o exemplar do Box falhar ao entrar no time', async () => {
  const bridgeCode = fs.readFileSync(new URL('../src/bridge/page-bridge.js', import.meta.url), 'utf8');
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
      for (const fn of this.listeners.message || []) fn({ data: JSON.stringify(obj) });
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
        if (ev.type === '__pih_battle_ev') emittedEvents.push(JSON.parse(ev.detail));
        for (const fn of docListeners[ev.type] || []) fn(ev);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox.window;
  vm.runInNewContext(bridgeCode, sandbox);

  const ws = new sandbox.WebSocket('wss://pokeidle.io/ws');
  ws.receiveServerFrame({
    t: 'welcome',
    hunts: [],
    estado: {
      noCentro: true,
      activeId: 10,
      pokemons: [
        { id: 10, speciesId: 58, nome: 'Growlithe', level: 10, slot: 3, hp: 35, maxHp: 35 },
        { id: 20, speciesId: 58, nome: 'Growlithe', level: 10, slot: null, hp: 35, maxHp: 35 },
      ],
    },
  });

  // Simula promoção onde o servidor NÃO coloca o id 20 na equipe (slot permanece null)
  sandbox.document.dispatchEvent(
    new sandbox.CustomEvent('__pih_cmd', {
      detail: JSON.stringify({
        cmd: 'teamOps.queue',
        returnSlug: null,
        label: 'Promover Growlithe',
        ops: [
          { t: 'colecao.mover', pokemonId: 20, para: 'colecao' },
          { t: 'team.move', pokemonId: 20, slot: 4 },
          { t: 'team.move', pokemonId: 10, slot: null, _requireInTeamId: 20 },
        ],
      }),
    })
  );

  await new Promise((r) => setTimeout(r, 3200));
  assert.ok(ws.sent.some((f) => f.t === 'colecao.mover' && f.pokemonId === 20 && f.para === 'colecao'));
  assert.ok(ws.sent.some((f) => f.t === 'team.move' && f.pokemonId === 20 && f.slot === 4));
  assert.equal(
    ws.sent.some((f) => f.t === 'team.move' && f.pokemonId === 10 && f.slot === null),
    false,
    'NÃO pode remover Growlithe id 10 do time quando id 20 não entrou no time!'
  );
  assert.ok(emittedEvents.some((e) => e.kind === 'teamOpsWarn' && e.boxId === '20'));
});

test('Comparador de Pokémons: calcula diferenças exatas de Nota, IV Total, 6 IVs individuais, Potência e vencedor geral', () => {
  const pkA = {
    id: '1',
    nome: 'Growlithe',
    level: 25,
    potencia: 2,
    qualidade: 1.25,
    nota: 1.85,
    ivs: { hp: 20, atk: 28, def: 15, spAtk: 18, spDef: 16, speed: 22 },
  };
  const pkB = {
    id: '2',
    nome: 'Growlithe',
    level: 12,
    potencia: 3,
    qualidade: 1.5,
    nota: 2.42,
    ivs: { hp: 29, atk: 30, def: 26, spAtk: 25, spDef: 24, speed: 27 },
  };

  const cmp = compareTwoPokemons(pkA, pkB);
  assert.ok(cmp);
  assert.equal(cmp.overallWinner, 'b');
  assert.equal(cmp.metrics.nota.winner, 'b');
  assert.equal(cmp.metrics.ivTotal.winner, 'b');
  assert.equal(cmp.metrics.level.winner, 'a');
  const atkRow = cmp.ivs.find((r) => r.key === 'atk');
  assert.equal(atkRow.aVal, 28);
  assert.equal(atkRow.bVal, 30);
  assert.equal(atkRow.diff, -2);
  assert.equal(atkRow.winner, 'b');
  assert.match(cmp.summary, /Growlithe \(B\) vence/);

  const diagB = diagnosePokemon(pkB);
  assert.equal(diagB.tagText, '🌟 Excelente');
  assert.match(diagB.headline, /Boa Potência \(P3\)/);
  assert.match(diagB.statTip, /Atk 30/);
});

test('Desistir do Combate instantâneo: clica no botão Desistir, interrompe espera de 3s e troca de hunt na hora', async () => {
  const bridgeCode = fs.readFileSync(new URL('../src/bridge/page-bridge.js', import.meta.url), 'utf8');
  const docListeners = {};
  let fleeClicked = 0;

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
      for (const fn of this.listeners.message || []) fn({ data: JSON.stringify(obj) });
    }
  }

  let activeWsRef = null;
  let confirmOpen = false;
  let confirmClicked = 0;
  const fakeConfirmBtn = {
    disabled: false,
    textContent: 'Confirmar',
    click: () => {
      confirmClicked++;
      confirmOpen = false;
      // Simula o jogo enviando o frame WS de desistência e liberando o combate na hora
      activeWsRef.send(JSON.stringify({ t: 'combate.desistir' }));
      activeWsRef.receiveServerFrame({ t: 'estado', estado: { centroLivreEm: 0 } });
    },
  };
  const fakeFleeBtn = {
    disabled: false,
    textContent: 'Desistir do Combate',
    getAttribute: () => '',
    closest: () => null,
    click: () => {
      fleeClicked++;
      confirmOpen = true;
    },
  };

  const sandbox = {
    window: null,
    location: { href: 'https://pokeidle.io/app', host: 'pokeidle.io', hostname: 'pokeidle.io' },
    URL,
    setTimeout,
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
      querySelector: (sel) => {
        if (sel.includes('#confirmar-sim')) return confirmOpen ? fakeConfirmBtn : null;
        if (sel.includes('#desistir-combate')) return fakeFleeBtn;
        return null;
      },
      querySelectorAll: () => [fakeFleeBtn],
      addEventListener(type, fn) {
        (docListeners[type] ||= []).push(fn);
      },
      dispatchEvent(ev) {
        for (const fn of docListeners[ev.type] || []) fn(ev);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox.window;
  vm.runInNewContext(bridgeCode, sandbox);

  const ws = new sandbox.WebSocket('wss://pokeidle.io/ws');
  activeWsRef = ws;
  const now0 = Date.now();
  ws.receiveServerFrame({
    t: 'welcome',
    hunts: [
      { slug: 'rota-2', nome: 'Rota 2', area: 'kanto', nivel: 5 },
      { slug: 'rota-25', nome: 'Rota 25', area: 'kanto', nivel: 15 },
    ],
    estado: {
      servidorAgora: now0,
      centroLivreEm: now0 + 3000,
      level: 20,
      noCentro: false,
      huntSlug: 'rota-2',
      activeId: 1,
      pokemons: [{ id: 1, slot: 0, hp: 60, maxHp: 60 }],
    },
  });

  // Pede troca de rota estando com trava de 3s de combate!
  sandbox.document.dispatchEvent(
    new sandbox.CustomEvent('__pih_cmd', {
      detail: JSON.stringify({ cmd: 'huntSwitch.queue', slug: 'rota-25' }),
    })
  );

  // Deve clicar em Desistir + Confirmar e mandar hunt.select em menos de 450ms (sem esperar 3s!)
  await new Promise((r) => setTimeout(r, 420));
  assert.equal(fleeClicked, 1, 'Deve clicar no botão nativo #desistir-combate');
  assert.equal(confirmClicked, 1, 'Deve confirmar automaticamente em #confirmar-sim');
  assert.ok(
    ws.sent.some((f) => f.t === 'hunt.select' && f.slug === 'rota-25'),
    'Deve enviar hunt.select imediatamente após desistir do combate'
  );
  // Encerra a fila limpando o interval
  ws.receiveServerFrame({ t: 'estado', estado: { huntSlug: 'rota-25' } });
});

test('Selos de Rank no Market (Comprar/Vender): lê P / IV / Q / N direto dos cards (mesmo sem espaços ou classe .modal) e aplica Rank S+..D', () => {
  // Testa inclusive texto colado sem espaços entre spans (como ocorre em textContent real do navegador!)
  const smushed = parseCardStatsFromText('PoliwhirlNv 71 · DepotP1IV 106Q 1,474N 2,449117Vender');
  assert.deepEqual(smushed, { iv: 106, potencia: 1, qualidade: 1.474, nota: 2.449 });

  const staryuTop = parseCardStatsFromText('Staryu Nv 20 · Depot P2 IV 126 Q 1,456 N 2,577 815 Vender');
  assert.deepEqual(staryuTop, { iv: 126, potencia: 2, qualidade: 1.456, nota: 2.577 });

  const weak = parseCardStatsFromText('Staryu Nv 20 · Depot P1 IV 68 Q 1,012 N 0,574 566 Vender');
  assert.deepEqual(weak, { iv: 68, potencia: 1, qualidade: 1.012, nota: 0.574 });

  const createdBadges = [];
  const makeNode = (text = '', parent = null) => {
    const children = [];
    const node = {
      dataset: {},
      style: {},
      parentElement: parent,
      children,
      className: '',
      textContent: text,
      title: '',
      isConnected: true,
      offsetParent: {},
      getAttribute: () => null,
      closest: () => null,
      contains: (other) => {
        if (other === node) return true;
        return children.some((c) => c === other || (typeof c.contains === 'function' && c.contains(other)));
      },
      querySelector: (sel) => {
        if (sel.includes('data-pih-slot')) return children.find((c) => c.dataset?.pihSlot) || null;
        return null;
      },
      appendChild: (c) => {
        c.parentElement = node;
        children.push(c);
        return c;
      },
      remove: () => {},
    };
    if (parent) parent.children.push(node);
    return node;
  };

  // Simula Market renderizado fora de .modal-caixa, com pills N X,XXX separados dentro de cada card
  const body = makeNode('');
  const gridWrapper = makeNode('', body);
  const card1 = makeNode('Staryu Nv 20 · Depot P2 IV 126 Q 1,456 N 2,577 815 Vender', gridWrapper);
  const pill1 = makeNode('N 2,577', card1);
  const card2 = makeNode('Staryu Nv 20 · Depot P1 IV 68 Q 1,012 N 0,574 566 Vender', gridWrapper);
  const pill2 = makeNode('N 0,574', card2);
  body.querySelectorAll = () => [gridWrapper, card1, pill1, card2, pill2];

  const fakeDoc = {
    head: makeNode(),
    body,
    getElementById: () => null,
    createElement: (tag) => {
      const el = makeNode();
      el.tagName = tag.toUpperCase();
      if (tag === 'span') createdBadges.push(el);
      return el;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const fakeWin = {
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', position: 'static' }),
  };

  syncGameOverlays({
    config: { extras: { showInlineBadges: true }, grind: { focusMode: 'xp' } },
    state: { bridge: { teamDetails: [], boxBestBySpecies: {}, pokemonMeta: {} } },
    dom: createDomHelpers(fakeDoc, fakeWin),
  });

  assert.equal(createdBadges.length, 2, 'Deve injetar selo apenas nos 2 cards individuais (não no grid wrapper)');
  assert.equal(createdBadges[0].textContent, 'Rank S');
  assert.equal(createdBadges[1].textContent, 'Rank D');
  assert.equal(createdBadges[0].parentElement, card1);
  assert.equal(createdBadges[1].parentElement, card2);

  // Regressão: Market com APENAS 1 card (ex: 1 Poliwhirl) NÃO pode subir e colar o selo no cabeçalho do modal!
  const singleBadges = [];
  const modalOuter = makeNode('', null);
  modalOuter.getBoundingClientRect = () => ({ width: 900, height: 700 });
  const marketBody = makeNode('', modalOuter);
  marketBody.getBoundingClientRect = () => ({ width: 860, height: 600 });
  const singleCard = makeNode('Poliwhirl Nv 71 · Depot P1 IV 106 Q 1,474 N 2,449 117 Vender', marketBody);
  singleCard.getBoundingClientRect = () => ({ width: 185, height: 265 });
  const singleStats = makeNode('P1 IV 106 Q 1,474 N 2,449', singleCard);
  singleStats.getBoundingClientRect = () => ({ width: 160, height: 48 });
  const singlePill = makeNode('N 2,449', singleStats);
  singleCard.querySelector = (sel) => {
    if (sel.includes('data-pih-slot')) return singleCard.children.find((c) => c.dataset?.pihSlot) || null;
    if (sel.includes('img')) return { tagName: 'IMG' };
    return null;
  };
  modalOuter.querySelectorAll = () => [marketBody, singleCard, singleStats, singlePill];

  const singleDoc = {
    head: makeNode(),
    body: modalOuter,
    getElementById: () => null,
    createElement: (tag) => {
      const el = makeNode();
      el.tagName = tag.toUpperCase();
      if (tag === 'span') singleBadges.push(el);
      return el;
    },
    querySelector: () => null,
    querySelectorAll: (sel) => (sel.includes('.modal-caixa') ? [modalOuter, marketBody] : []),
  };

  syncGameOverlays({
    config: { extras: { showInlineBadges: true }, grind: { focusMode: 'xp' } },
    state: { bridge: { teamDetails: [], boxBestBySpecies: {}, pokemonMeta: {} } },
    dom: createDomHelpers(singleDoc, fakeWin),
  });

  assert.equal(singleBadges.length, 1, 'Deve criar exatamente 1 selo mesmo com modal aninhado e apenas 1 card');
  assert.equal(singleBadges[0].parentElement, singleCard, 'O selo DEVE ficar dentro do card do Poliwhirl, nunca no cabeçalho do Market!');
  assert.equal(singleBadges[0].textContent, 'Rank S');
});

test('Capturas/h: rastreia ritmo da sessão, janela de 10m/1h, eficiência de bolas e deduplica fontes', () => {
  assert.equal(formatRatePerHour(0), '—');
  assert.equal(formatRatePerHour(4.54), '4,5/h');
  assert.equal(formatRatePerHour(42.4), '42/h');
  assert.equal(formatDurationShort(45), '45s');
  assert.equal(formatDurationShort(125), '2m 05s');
  assert.equal(formatDurationShort(3720), '1h 02m');

  const t0 = 1_000_000;
  const ctx = {
    state: {
      stats: { captures: 0, ballsThrown: 0 },
      session: createSessionRecord({ key: 'Rota 1 · nível 3', targetName: 'Pidgey', targetLevel: 3 }, { name: 'Pikachu', level: 10, hpPercent: 100 }, null, null, t0),
      captureTracker: createCaptureTracker(t0),
      lastBridgeCaptureAt: 0,
      lastLogCaptureAt: 0,
    },
  };

  // 1) Captura via bridge + evento duplicado no log 100ms depois + painel 500ms depois -> conta apenas 1x!
  assert.equal(recordCaptureEvent(ctx, { source: 'bridge', count: 1, now: t0 + 60_000 }), true);
  assert.equal(recordCaptureEvent(ctx, { source: 'log', count: 1, now: t0 + 60_100 }), false);
  assert.equal(recordCaptureEvent(ctx, { source: 'panel', count: 1, now: t0 + 60_500 }), false);
  assert.equal(ctx.state.stats.captures, 1);
  assert.equal(ctx.state.session.logCaptures, 1);

  // 2) Mais capturas ao longo de 30 minutos (15 capturas no total: 5 nos primeiros 20m + 10 nos últimos 10m)
  for (let i = 1; i < 5; i++) {
    recordCaptureEvent(ctx, { source: 'bridge', count: 1, now: t0 + (i + 1) * 3 * 60_000 });
  }
  for (let i = 0; i < 10; i++) {
    recordCaptureEvent(ctx, { source: 'bridge', count: 1, now: t0 + 21 * 60_000 + i * 45_000 });
  }
  ctx.state.captureTracker.ballsThrown = 25;

  const now30m = t0 + 30 * 60_000;
  const rate = computeCaptureRateMetrics(ctx.state.captureTracker, now30m);
  assert.equal(rate.totalCaptures, 15);
  assert.equal(rate.capturesPerHour, 30, '15 capturas em 30 min = 30/h na sessão');
  assert.equal(rate.last10mCaptures, 10, '10 capturas nos últimos 10 min');
  assert.equal(rate.recentCapturesPerHour, 60, '10 capturas em 10 min = 60/h no ritmo recente');
  assert.equal(rate.last60mCaptures, 15);
  assert.equal(rate.catchRatePct, 60, '15 capturas em 25 bolas = 60%');

  // 3) computeLiveMetrics também calcula capturesPerHour (via log e via painel)
  const liveLog = computeLiveMetrics(ctx.state.session, now30m);
  assert.equal(liveLog.captures, 15);
  assert.equal(liveLog.capturesPerHour, 30);

  const startSnap = { abates: 10, capturas: 2, xpPokemon: 1000, gold: 500, revivesUsados: 0, pocoesUsadas: 0, xpPokemonH: 0, goldH: 0 };
  const endSnap = { abates: 40, capturas: 14, xpPokemon: 4000, gold: 1100, revivesUsados: 0, pocoesUsadas: 0, xpPokemonH: 0, goldH: 0 };
  const panelRec = createSessionRecord({ key: 'Rota 2 · nível 5', targetName: 'Rattata', targetLevel: 5 }, { name: 'Pikachu', level: 10, hpPercent: 90 }, startSnap, null, t0);
  panelRec.latestSnap = endSnap;
  const livePanel = computeLiveMetrics(panelRec, t0 + 15 * 60_000);
  assert.equal(livePanel.captures, 12);
  assert.equal(livePanel.capturesPerHour, 48, '12 capturas em 15 min = 48/h');
});

test('Modo Pocket: captura automática continua clicando em caídos e Pokébolas mesmo com container oculto', async () => {
  let ballClicked = false;
  let caidoClicked = false;

  const hiddenAtivoCard = {
    isConnected: true,
    offsetParent: null,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    closest: () => null,
  };
  const hiddenBallBtn = {
    isConnected: true,
    offsetParent: null,
    disabled: false,
    classList: { contains: () => false },
    getAttribute: (a) => (a === 'title' ? 'Ultra Ball (12)' : null),
    querySelector: () => null,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    closest: () => null,
    click: () => {
      ballClicked = true;
    },
  };
  const hiddenCaidoBtn = {
    isConnected: true,
    offsetParent: null,
    disabled: false,
    className: 'caido',
    classList: { contains: () => false },
    textContent: 'Abra Nv 30 5s',
    dataset: {},
    getAttribute: () => null,
    querySelector: () => null,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    closest: () => null,
    click: () => {
      caidoClicked = true;
    },
  };
  const caidosHost = {
    isConnected: true,
    offsetParent: null,
    querySelectorAll: () => [hiddenCaidoBtn],
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    closest: () => null,
  };
  const ballsHost = {
    isConnected: true,
    offsetParent: null,
    querySelectorAll: () => [hiddenBallBtn],
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    closest: () => null,
  };

  const fakeDoc = {
    documentElement: { className: 'pocket-mode' },
    body: { className: '' },
    querySelector: (sel) => {
      if (sel === '#ativo-card') return hiddenAtivoCard;
      if (sel === '#caidos-lista') return caidosHost;
      if (sel === '#caidos-bolas') return ballsHost;
      return null;
    },
    querySelectorAll: () => [],
  };

  const bridge = { hasState: true, noCentro: false, huntSlug: 'rota-24' };
  const dom = createDomHelpers(fakeDoc, {}, () => bridge);
  dom.randomDelay = () => 0;

  const ctx = {
    config: {
      paused: false,
      capture: {
        autoCatchEnabled: true,
        prioritizeExpiring: true,
        ballPref: 'ultra',
        shinyGuard: true,
        shinySound: false,
        shinyBall: 'best',
        targetModeEnabled: false,
        targetSpecies: '',
      },
    },
    state: {
      alive: true,
      shinyOnScreen: false,
      notifiedShinies: new Set(),
      throwPending: false,
      throwTimer: null,
      lastThrowAt: Date.now() - 5000,
      lastThrownSpecies: '',
      lastThrownAt: 0,
      observedCaidosNode: null,
      bridge,
      stats: { ballsThrown: 0, shiniesSeen: 0, captures: 0 },
      captureTracker: createCaptureTracker(),
    },
    dom,
    isAlive: () => true,
    setNote: () => {},
    pushEvent: () => {},
  };

  assert.equal(dom.isInteractable(hiddenCaidoBtn), false, 'DOM normal considera o botão oculto não-interagível');
  assert.equal(isPocketModeActive(ctx), true, 'Deve detectar Modo Pocket ativo');
  assert.equal(isCaptureControlClickable(ctx, hiddenCaidoBtn), true, 'Em Modo Pocket, botão conectado e ativo deve ser clicável');

  processCaidosContainer(ctx, caidosHost);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(ballClicked, true, 'Deve selecionar a Pokébola mesmo oculta no Modo Pocket');
  assert.equal(caidoClicked, true, 'Deve clicar no Pokémon caído mesmo oculto no Modo Pocket');
  assert.equal(ctx.state.stats.ballsThrown, 1);
  assert.equal(ctx.state.captureTracker.ballsThrown, 1);
});

test('Modo Pocket via WebSocket (page-bridge): rastreia campo.mobs caídos e envia ball.throw mesmo sem #caidos-lista no DOM', async () => {
  const bridgeCode = fs.readFileSync(new URL('../src/bridge/page-bridge.js', import.meta.url), 'utf8');
  const emittedStates = [];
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
        for (const fn of docListeners[ev.type] || []) fn(ev);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox.window;

  vm.runInNewContext(bridgeCode, sandbox);

  const ws = new sandbox.WebSocket('wss://pokeidle.io/ws');
  ws.receiveServerFrame({
    t: 'welcome',
    catalogoBolas: [
      { id: 1, nome: 'Poke Ball' },
      { id: 2, nome: 'Great Ball' },
      { id: 3, nome: 'Super Ball' },
      { id: 4, nome: 'Ultra Ball' },
      { id: 5, nome: 'Beast Ball' },
    ],
    hunts: [{ slug: 'torre-lavander', nome: 'Torre de Lavander', area: 'kanto', nivel: 35 }],
    estado: {
      level: 40,
      noCentro: false,
      huntSlug: 'torre-lavander',
      balls: { 1: 100, 4: 50 },
      pokemons: [{ id: 1, slot: 0, hp: 100, maxHp: 100 }],
    },
  });

  // Servidor envia mob Gastly caindo no slot 7 (morto: x=1, resta 30s: xr=30000)
  ws.receiveServerFrame({
    t: 'campo',
    mobs: [{ s: 7, n: 'Gastly', nv: 35, sh: 0, x: 1, xr: 30000 }],
  });

  const latest = emittedStates.at(-1);
  assert.equal(latest.caidos.length, 1);
  assert.equal(latest.caidos[0].slot, 7);
  assert.equal(latest.caidos[0].nome, 'Gastly');

  // Simula DOM vazio no Modo Pocket (#caidos-lista não existe!)
  const fakeDoc = {
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const dom = createDomHelpers(fakeDoc, {}, () => latest);
  dom.randomDelay = () => 0;

  const ctx = {
    config: {
      paused: false,
      capture: {
        autoCatchEnabled: true,
        prioritizeExpiring: true,
        ballPref: 'ultra',
        shinyGuard: true,
        shinySound: false,
        shinyBall: 'best',
        targetModeEnabled: false,
        targetSpecies: '',
      },
    },
    state: {
      alive: true,
      shinyOnScreen: false,
      notifiedShinies: new Set(),
      throwPending: false,
      throwTimer: null,
      lastThrowAt: Date.now() - 5000,
      lastThrownSpecies: '',
      lastThrownAt: 0,
      bridgeCaidoTriedAt: new Map(),
      bridge: {
        ...latest,
        ballCatalog: emittedStates.find((s) => s.ballCatalog)?.ballCatalog || [],
      },
      stats: { ballsThrown: 0, shiniesSeen: 0, captures: 0 },
      captureTracker: createCaptureTracker(),
    },
    dom,
    isAlive: () => true,
    setNote: () => {},
    pushEvent: () => {},
    sendBridgeCmd: (payload) => {
      sandbox.document.dispatchEvent(new sandbox.CustomEvent('__pih_cmd', { detail: JSON.stringify(payload) }));
    },
  };

  assert.equal(selectBestBallIdFromBridge(ctx, { isShiny: false, targetLv: 35 }), 4);
  const scheduled = processBridgeCaidos(ctx);
  assert.equal(scheduled, true);
  await new Promise((r) => setTimeout(r, 30));

  assert.deepEqual(ws.sent, [{ t: 'ball.throw', ballId: 4, slot: 7 }]);
  assert.equal(ctx.state.stats.ballsThrown, 1);

  // Quando servidor remove slot 7 em `fora`, caidos fica vazio
  ws.receiveServerFrame({ t: 'campo', fora: [7] });
  assert.equal(emittedStates.at(-1).caidos.length, 0);
});

test('Limpeza da Box (planBoxCleanup): vende abaixo do Rank escolhido mas NUNCA vende Shiny, Lendário, Mítico, Mega, Coleção, Equipe ou P4+', () => {
  const all = [
    // Elegíveis p/ venda (Depósito, abaixo de Rank A, 2 Staryus fracos + 1 forte)
    { id: 1, speciesId: 120, nome: 'Staryu', level: 20, slot: null, naColecao: false, iv: 68, potencia: 1, qualidade: 1.01, nota: 0.57, shiny: false }, // Rank D
    { id: 2, speciesId: 120, nome: 'Staryu', level: 20, slot: null, naColecao: false, iv: 100, potencia: 2, qualidade: 1.05, nota: 1.25, shiny: false }, // Rank C
    { id: 3, speciesId: 120, nome: 'Staryu', level: 20, slot: null, naColecao: false, iv: 140, potencia: 2, qualidade: 1.45, nota: 2.50, shiny: false }, // Rank S (mantém!)
    // Protegidos mesmo com nota baixa (Rank D):
    { id: 4, speciesId: 120, nome: 'Staryu', level: 20, slot: null, naColecao: false, iv: 50, potencia: 1, qualidade: 1.0, nota: 0.80, shiny: true }, // Shiny!
    { id: 5, speciesId: 150, nome: 'Mewtwo', level: 50, slot: null, naColecao: false, iv: 50, potencia: 1, qualidade: 1.0, nota: 0.90, shiny: false }, // Lendário (dex 150)!
    { id: 6, speciesId: 151, nome: 'Mew', level: 50, slot: null, naColecao: false, iv: 50, potencia: 1, qualidade: 1.0, nota: 0.90, shiny: false }, // Mítico (dex 151)!
    { id: 7, speciesId: 120, nome: 'Staryu', level: 20, slot: null, naColecao: true, iv: 50, potencia: 1, qualidade: 1.0, nota: 0.80, shiny: false }, // Coleção!
    { id: 8, speciesId: 120, nome: 'Staryu', level: 20, slot: 0, naColecao: false, iv: 50, potencia: 1, qualidade: 1.0, nota: 0.80, shiny: false }, // Equipe!
    { id: 9, speciesId: 120, nome: 'Staryu', level: 20, slot: null, naColecao: false, iv: 50, potencia: 4, qualidade: 1.0, nota: 0.95, shiny: false }, // Potência P4!
    { id: 10, speciesId: 3006, nome: 'Mega Charizard', level: 50, slot: null, naColecao: false, iv: 50, potencia: 1, qualidade: 1.0, nota: 0.90, shiny: false }, // Mega!
    { id: 11, speciesId: 129, nome: 'Magikarp', level: 5, slot: null, naColecao: false, iv: 50, potencia: 1, qualidade: 1.0, nota: 0.80, shiny: false }, // Único Magikarp!
  ];

  // Com keepOnePerSpecies=true e minKeepRank='A': vende apenas Staryus id 1 e 2 (Magikarp id 11 é único da espécie!)
  const planKeep1 = planBoxCleanup(all, {
    minKeepRank: 'A',
    protectPotencia4: true,
    keepOnePerSpecies: true,
  });
  assert.deepEqual(
    planKeep1.toSell.map((x) => x.pokemon.id),
    [1, 2],
    'Deve vender apenas os 2 Staryus fracos e proteger Shiny/Lendário/Mítico/Coleção/Equipe/P4/Mega/único Magikarp'
  );
  assert.equal(planKeep1.keptSpeciesGuardCount, 1);

  // Com keepOnePerSpecies=false: agora também inclui Magikarp id 11, mas CONTINUA protegendo todos os especiais!
  const planAll = planBoxCleanup(all, {
    minKeepRank: 'A',
    protectPotencia4: true,
    keepOnePerSpecies: false,
  });
  assert.deepEqual(
    planAll.toSell.map((x) => x.pokemon.id).sort((a, b) => a - b),
    [1, 2, 11]
  );

  // Verifica motivos explícitos de proteção
  assert.ok(getSellProtectionReasons(all[4]).includes('lendário/mítico'));
  assert.ok(getSellProtectionReasons(all[5]).includes('lendário/mítico'));
  assert.ok(getSellProtectionReasons(all[3]).includes('shiny'));
  assert.ok(getSellProtectionReasons(all[8]).includes('P4'));
});

test('Trava dupla na ponte (shop.sellPokemon): bloqueia venda de Shiny/Coleção/Equipe e permite venda segura do Depósito', () => {
  const bridgeCode = fs.readFileSync(new URL('../src/bridge/page-bridge.js', import.meta.url), 'utf8');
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
      for (const fn of this.listeners.message || []) fn({ data: JSON.stringify(obj) });
    }
  }

  const sandbox = {
    window: null,
    location: { href: 'https://pokeidle.io/app', host: 'pokeidle.io', hostname: 'pokeidle.io' },
    URL,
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
        for (const fn of docListeners[ev.type] || []) fn(ev);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox.window;
  vm.runInNewContext(bridgeCode, sandbox);

  const ws = new sandbox.WebSocket('wss://pokeidle.io/ws');
  ws.receiveServerFrame({
    t: 'welcome',
    hunts: [],
    estado: {
      noCentro: true,
      automation: { pokemonTravado: [202] },
      pokemons: [
        { id: 201, speciesId: 120, nome: 'Staryu', level: 20, slot: null, shiny: false }, // Depósito normal -> PODE vender
        { id: 202, speciesId: 120, nome: 'Staryu', level: 20, slot: null, shiny: false }, // Na Coleção -> BLOQUEADO!
        { id: 203, speciesId: 120, nome: 'Staryu', level: 20, slot: null, shiny: true },  // Shiny -> BLOQUEADO!
        { id: 204, speciesId: 120, nome: 'Staryu', level: 20, slot: 0, shiny: false },    // Na Equipe -> BLOQUEADO!
      ],
    },
  });

  for (const id of [201, 202, 203, 204]) {
    sandbox.document.dispatchEvent(
      new sandbox.CustomEvent('__pih_cmd', {
        detail: JSON.stringify({ cmd: 'shop.sellPokemon', pokemonId: id }),
      })
    );
  }

  assert.deepEqual(ws.sent, [{ t: 'shop.sellPokemon', pokemonId: 201 }]);
});

test('Chance de Captura por Pokébola: calcula taxas oficiais por estágio evolutivo (3 estágios, 2 estágios, forma final) e boost 2x', () => {
  const byId = new Map([
    [4, { pokeId: 4, name: 'Charmander', evolvesToId: 5 }],
    [5, { pokeId: 5, name: 'Charmeleon', evolvesToId: 6 }],
    [6, { pokeId: 6, name: 'Charizard', evolvesToId: null }],
    [120, { pokeId: 120, name: 'Staryu', evolvesToId: 121 }],
    [121, { pokeId: 121, name: 'Starmie', evolvesToId: null }],
    [131, { pokeId: 131, name: 'Lapras', evolvesToId: null }],
  ]);

  // Charmander (1º de 3 estágios -> fator 2.8669): Poké 0.37%, Ultra 1.46%, Beast 2.93%
  const charm = calculateSpeciesCatchChances(4, 'Charmander', { byId });
  assert.equal(charm.stage, 20);
  assert.equal(charm.balls.find((b) => b.key === 'poke').pct, 0.37);
  assert.equal(charm.balls.find((b) => b.key === 'ultra').pct, 1.46);
  assert.equal(charm.balls.find((b) => b.key === 'beast').pct, 2.93);

  // Staryu (2 estágios -> fator 3.5745): Poké piso 0.30%, Great 0.59%, Ultra 1.17%, Beast 2.35%
  const staryu = calculateSpeciesCatchChances(120, 'Staryu', { byId });
  assert.equal(staryu.stage, 40);
  assert.equal(staryu.balls.find((b) => b.key === 'poke').pct, 0.3);
  assert.equal(staryu.balls.find((b) => b.key === 'great').pct, 0.59);
  assert.equal(staryu.balls.find((b) => b.key === 'ultra').pct, 1.17);
  assert.equal(staryu.balls.find((b) => b.key === 'beast').pct, 2.35);

  // Lapras (forma final -> fator 4.4681): Ultra 0.94%, Beast 1.88%; com boost 2x -> Beast 3.76%
  const lapras = calculateSpeciesCatchChances(131, 'Lapras', { byId });
  assert.equal(lapras.stage, 100);
  assert.equal(lapras.balls.find((b) => b.key === 'ultra').pct, 0.94);
  const lapras2x = calculateSpeciesCatchChances(131, 'Lapras', { byId, boost: 2 });
  assert.equal(lapras2x.balls.find((b) => b.key === 'beast').pct, 3.76);

  // Hunt com múltiplas espécies
  const huntRates = getHuntCatchChances(
    {
      slug: 'rota-mista',
      nome: 'Rota Mista',
      area: 'kanto',
      especies: [
        { pokeId: 4, nome: 'Charmander', pontos: 3 },
        { pokeId: 120, nome: 'Staryu', pontos: 1 },
      ],
    },
    { byId }
  );
  assert.equal(huntRates.length, 2);
  assert.equal(huntRates[0].name, 'Charmander');
  assert.equal(huntRates[0].spawnPct, 75);
  assert.equal(huntRates[1].name, 'Staryu');
  assert.equal(huntRates[1].spawnPct, 25);
});

test('Compra Automática de Pokébolas: respeita estoque mínimo, reserva de ouro, cooldown e trava na ponte (shop.buyBall)', () => {
  const bridgeCode = fs.readFileSync(new URL('../src/bridge/page-bridge.js', import.meta.url), 'utf8');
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
      for (const fn of this.listeners.message || []) fn({ data: JSON.stringify(obj) });
    }
  }

  const sandbox = {
    window: null,
    location: { href: 'https://pokeidle.io/app', host: 'pokeidle.io', hostname: 'pokeidle.io' },
    URL,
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
        for (const fn of docListeners[ev.type] || []) fn(ev);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox.window;

  vm.runInNewContext(bridgeCode, sandbox);

  const ws = new sandbox.WebSocket('wss://pokeidle.io/ws');
  const catalog = [
    { id: 1, nome: 'Poke Ball', priceGold: 50, compravel: true },
    { id: 2, nome: 'Great Ball', priceGold: 150, compravel: true },
    { id: 3, nome: 'Super Ball', priceGold: 300, compravel: true },
    { id: 4, nome: 'Ultra Ball', priceGold: 600, compravel: true },
    { id: 5, nome: 'Beast Ball', priceGold: 0, compravel: false },
  ];
  ws.receiveServerFrame({
    t: 'welcome',
    catalogoBolas: catalog,
    estado: { level: 30, gold: 45_000, balls: { 1: 200, 4: 15 } },
  });

  const ctx = {
    config: {
      paused: false,
      capture: {
        ballPref: 'ultra',
        autoBuyEnabled: true,
        autoBuyBall: 'pref',
        autoBuyMinStock: 50,
        autoBuyTargetStock: 200,
        autoBuyMinGoldReserve: 15_000,
      },
    },
    state: {
      alive: true,
      lastAutoBuyBallAt: 0,
      bridge: {
        socketReady: true,
        gold: 45_000,
        balls: { 1: 200, 4: 15 },
        ballCatalog: catalog,
      },
      stats: { ballsBought: 0 },
    },
    dom: {
      getCurrentHunt: () => ({ targetLevel: 30 }),
      getTrainerInfo: () => ({ gold: 45_000 }),
      getBallInventory: () => ({ counts: [200, 0, 0, 15, 0], total: 215 }),
    },
    isAlive: () => true,
    setNote: () => {},
    pushEvent: () => {},
    renderHud: () => {},
    sendBridgeCmd: (payload) => {
      sandbox.document.dispatchEvent(new sandbox.CustomEvent('__pih_cmd', { detail: JSON.stringify(payload) }));
    },
  };

  // 1) Resolve 'pref' -> Ultra Ball (id 4, estoque 15 < 50, alvo 200 -> faltam 185).
  // Ouro livre: 45.000 - 15.000 = 30.000 -> limita a 50 Ultra Balls (50 × 600)
  const choice = resolveAutoBuyBallChoice(ctx);
  assert.equal(choice.id, 4);
  assert.equal(choice.currentStock, 15);

  const plan = planAutoBuyBalls(ctx);
  assert.equal(plan.shouldBuy, true);
  assert.equal(plan.qty, 50, 'Deve limitar a quantidade ao ouro disponível acima da reserva');
  assert.equal(plan.totalCost, 30_000);

  // Com bastante ouro (200.000), compra exatamente o que falta até o alvo: 200 - 15 = 185
  ctx.state.bridge.gold = 200_000;
  const planFull = planAutoBuyBalls(ctx);
  assert.equal(planFull.shouldBuy, true);
  assert.equal(planFull.qty, 185, 'Deve comprar exatamente (alvo - estoque atual) = 185');
  ctx.state.bridge.gold = 45_000;

  // 2) Executa compra -> envia { t: 'shop.buy', kind: 'ball', id: 4, qty: 50 } no WebSocket
  const res = tickAutoBuyBalls(ctx, { now: 100_000 });
  assert.equal(res.bought, 50);
  assert.deepEqual(ws.sent, [{ t: 'shop.buy', kind: 'ball', id: 4, qty: 50 }]);
  assert.equal(ctx.state.stats.ballsBought, 50);

  // 3) Cooldown de 12s impede compra duplicada imediata
  const dup = tickAutoBuyBalls(ctx, { now: 105_000 });
  assert.equal(dup.bought, 0);
  assert.equal(ws.sent.length, 1);

  // 4) Quando estoque >= minStock (ex: 65), não dispara automático; mas force=true completa até o alvo (200 - 65 = 135)
  ctx.state.bridge.balls[4] = 65;
  ctx.state.bridge.gold = 200_000;
  const okStock = planAutoBuyBalls(ctx);
  assert.equal(okStock.shouldBuy, false);
  assert.equal(okStock.reason, 'stock_ok');

  const topUp = planAutoBuyBalls(ctx, { force: true });
  assert.equal(topUp.shouldBuy, true);
  assert.equal(topUp.qty, 135);

  // 4b) Quando estoque já está >= alvo (200), nem force compra
  ctx.state.bridge.balls[4] = 200;
  const atTarget = planAutoBuyBalls(ctx, { force: true });
  assert.equal(atTarget.shouldBuy, false);
  assert.equal(atTarget.reason, 'target_reached');

  // 5) Ponte bloqueia compra de Beast Ball (compravel: false)
  ctx.sendBridgeCmd({ cmd: 'shop.buyBall', ballId: 5, qty: 10 });
  assert.equal(ws.sent.length, 1, 'Beast Ball não comprável com ouro deve ser bloqueada na ponte');
});

test('HUD Shadow DOM: impede propagação de keydown/keypress/keyup em inputs para não disparar atalhos 1..6 do jogo', () => {
  const hudSrc = fs.readFileSync(new URL('../src/ui/hud.js', import.meta.url), 'utf8');
  assert.ok(hudSrc.includes("refs.panel.addEventListener('keydown', stopGameShortcuts)"));
  assert.ok(hudSrc.includes("refs.panel.addEventListener('keypress', stopGameShortcuts)"));
  assert.ok(hudSrc.includes("refs.panel.addEventListener('keyup', stopGameShortcuts)"));
});

test('Anti-gap de nível: cura no Centro quando só o carry (ex: Venusaur Nv 160) sobra vivo e escolhe o mais fraco pós-cura', () => {
  const teamOnlyCarryAlive = [
    { id: 1, name: 'Venusaur', level: 160, hpPercent: 100, isActive: true },
    { id: 2, name: 'Charmander', level: 36, hpPercent: 0, isActive: false },
    { id: 3, name: 'Staryu', level: 20, hpPercent: 0, isActive: false },
  ];

  // Modo 'only_strongest_alive': dispara quando só o Venusaur sobrou vivo
  const res1 = shouldHealForDeadTeammates(teamOnlyCarryAlive, {
    healWhenAlliesDead: true,
    healAlliesMode: 'only_strongest_alive',
  });
  assert.ok(res1?.shouldHeal);
  assert.equal(res1.deadCount, 2);

  // Quando ainda há 2 vivos (Venusaur + Charmander) e 1 morto (Staryu):
  const teamTwoAlive = [
    { id: 1, name: 'Venusaur', level: 160, hpPercent: 100, isActive: false },
    { id: 2, name: 'Charmander', level: 36, hpPercent: 80, isActive: true },
    { id: 3, name: 'Staryu', level: 20, hpPercent: 0, isActive: false },
  ];
  assert.equal(
    shouldHealForDeadTeammates(teamTwoAlive, { healWhenAlliesDead: true, healAlliesMode: 'only_strongest_alive' }),
    null
  );
  // Mas no modo 'any_dead' já dispara com 1 colega morto!
  const resAny = shouldHealForDeadTeammates(teamTwoAlive, {
    healWhenAlliesDead: true,
    healAlliesMode: 'any_dead',
  });
  assert.ok(resAny?.shouldHeal);
  assert.equal(resAny.deadCount, 1);

  // Caso Resgate HP < 45%: colegas NÃO morreram, mas foram resgatados e ficaram no banco com 30% e 40% HP
  // enquanto só Venusaur (100%) está apto -> DEVE disparar cura no Centro!
  const teamRescuedOnlyCarryReady = [
    { id: 1, name: 'Venusaur', level: 160, hpPercent: 100, isActive: true },
    { id: 2, name: 'Charmander', level: 36, hpPercent: 32, isActive: false },
    { id: 3, name: 'Staryu', level: 20, hpPercent: 40, isActive: false },
  ];
  const resRescued = shouldHealForDeadTeammates(teamRescuedOnlyCarryReady, {
    healWhenAlliesDead: true,
    healAlliesMode: 'only_strongest_alive',
    rescueHpPct: 45,
    minTrainHpPct: 75,
  });
  assert.ok(resRescued?.shouldHeal, 'Deve ir ao Centro quando colegas foram resgatados (< resgate/minTrainHp) e só sobrou o carry apto!');
  assert.equal(resRescued.deadCount, 2);

  // Após curar todos no Centro, pickPostHealTrainee escolhe o de menor nível (Staryu Nv 20) p/ upar em vez do Venusaur!
  const healedTeam = [
    { id: 1, nome: 'Venusaur', level: 160, hp: 500, maxHp: 500 },
    { id: 2, nome: 'Charmander', level: 36, hp: 120, maxHp: 120 },
    { id: 3, nome: 'Staryu', level: 20, hp: 80, maxHp: 80 },
  ];
  const next = pickPostHealTrainee(healedTeam, { rotationMode: 'equilibrar' });
  assert.equal(next.id, 3);
  assert.equal(next.nome, 'Staryu');
});

test('Exportar Pokémons com Filtro: filtra por espécie, local, Rank e Shiny, ordena por Nota e formata Markdown/CSV', () => {
  const all = [
    { id: 1, nome: 'Dratini', level: 54, slot: 4, naColecao: false, shiny: false, potencia: 2, qualidade: 1.57, nota: 2.253, ivs: { hp: 16, atk: 24, def: 15, spAtk: 17, spDef: 12, speed: 14 } },
    { id: 2, nome: 'Dragonair', level: 40, slot: null, naColecao: true, shiny: false, potencia: 3, qualidade: 1.52, nota: 2.68, ivs: { hp: 22, atk: 29, def: 18, spAtk: 20, spDef: 19, speed: 27 } },
    { id: 3, nome: 'Dratini', level: 30, slot: null, naColecao: false, shiny: false, potencia: 1, qualidade: 1.02, nota: 0.95, ivs: { hp: 10, atk: 12, def: 8, spAtk: 9, spDef: 11, speed: 10 } },
    { id: 4, nome: 'Staryu', level: 20, slot: null, naColecao: true, shiny: true, potencia: 2, qualidade: 1.45, nota: 2.72, ivs: { hp: 20, atk: 18, def: 21, spAtk: 28, spDef: 24, speed: 29 } },
  ];

  // Filtro "dratini, dragonair" + Rank >= A -> retorna Dragonair (id 2, 1º por maior Nota) e Dratini (id 1); exclui Dratini Rank D e Staryu
  const filtered = filterPokemonsForExport(all, {
    speciesQuery: 'dratini, dragonair',
    location: 'all',
    minRank: 'A',
    onlyShiny: false,
  });
  assert.deepEqual(
    filtered.map((x) => x.pokemon.id),
    [2, 1]
  );

  // Markdown contém cabeçalho, Dragonair e seus IVs individuais (Atk 29, Spe 27)
  const md = formatPokemonsAsMarkdown(filtered);
  assert.match(md, /\| Dragonair \| Coleção \| 40 \| S\+/);
  assert.match(md, /\| 29 \|/);

  // CSV tem BOM UTF-8, cabeçalho e 2 linhas de dados
  const csv = formatPokemonsAsCsv(filtered);
  assert.ok(csv.startsWith('\uFEFFid,nome,local,shiny,nivel,rank,nota'));
  assert.equal(csv.trim().split('\r\n').length, 3);

  // Filtro apenas Shinies -> retorna só Staryu Shiny (id 4)
  const shinies = filterPokemonsForExport(all, { onlyShiny: true });
  assert.deepEqual(
    shinies.map((x) => x.pokemon.id),
    [4]
  );

  // Dropdown de espécies possuídas + filtro por múltiplos chips (speciesList)
  const owned = listOwnedSpeciesForExport(all);
  assert.deepEqual(
    owned.map((s) => `${s.name}:${s.count}`),
    ['Dragonair:1', 'Dratini:2', 'Staryu:1']
  );
  const byChips = filterPokemonsForExport(all, { speciesList: ['Dratini', 'Dragonair'] });
  assert.equal(byChips.length, 3);
});
