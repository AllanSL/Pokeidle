export const VERSION = '1.22.1';
export const HUD_HOST_ID = 'pih-companion-root';
export const ECO_STYLE_ID = 'pih-companion-eco-style';

export const STORAGE_KEYS = {
  CONFIG: 'pih_companion_config_v1',
  LAST_HUNT: 'pih_companion_last_hunt_v1',
  BENCHMARKS: 'pih_companion_benchmarks_v1',
  PASS_NEXT: 'pih_companion_pass_next_v1',
  PREY_DAY: 'pih_companion_prey_day_v1',
  QUEUE: 'pih_companion_hunt_queue_v1',
};

export const SEL = {
  // Cabeçalho do Treinador
  trLevel: '#tr-level',
  trGold: '#tr-gold',
  trDiamonds: '#tr-diamantes',
  trGems: '#tr-gemas',

  // Pokémon ativo & evolução
  ativoCard: '#ativo-card',
  ativoNome: '.ativo-nome',
  ativoLv: '.pl-lv',
  ativoSub: '.ativo-sub',
  ativoTipo: '.ativo-sub .tipo',
  hpSpan: '.barra.hp span',
  hpFill: '.barra.hp .fill',
  btnEvoluir: '#btn-evoluir',
  confirmarSim: '#confirmar-sim',
  confirmarNao: '#confirmar-nao',
  dlgReq: '.dlg-req',

  // Equipe lateral
  teamList: '#time',
  teamRow: '.poke-linha',
  teamRowActive: '#time .poke-linha.ativo',
  teamRowName: '.pl-nome',
  teamRowLv: '.pl-lv',
  teamRowHpFill: '.mini-hp i',
  teamRowInfo: '.pl-info',

  // Hunt, Sessão, Dia Sazonal & Log
  hudHunt: '#hud-hunt',
  seasonalDayBtn: '#cena-dia-tipo',
  sessionPanel: '#sessao-painel',
  hudLog: '#hud-log',
  versionWarning: '#aviso-versao',

  // Caídos & Pokébolas
  caidosList: '#caidos-lista',
  caidoBtn: 'button.caido',
  caidoWho: '.caido-quem',
  caidosBallsHost: '#caidos-bolas',
  caidosBallBtn: 'button.caidos-bola',
  autoBallOpts: '#auto-ball-opts',
  autoReviveOpts: '#auto-revive-opts',
  autoPotionOpts: '#auto-potion-opts',
  autoChip: '.auto-chip',
  chipQty: '.q',

  // Automação nativa
  autoReviveChk: '#auto-revive',
  autoPotionChk: '#auto-potion',
  autoVoltarHuntChk: '#auto-voltar-hunt',

  // Mapa & Modais
  modal: '.modal-caixa, .modal',
  modalClose: '#modal-fechar',
  mapBar: '.mapa-barra',
  mapWorld: '.mapa-mundi',
  mapViewModeBtns: '.mapa-modo button.mapa-modo-bt',
  mapRegionUnlocked: 'button.mapa-reg-bt:not(.mapa-area-travada)',
  mapMarkerUnlocked: 'button.marcador:not(.travado)',

  // Extras: Passe Diário & Prey
  passClaimBtn: 'button.ps-resgatar',
  passClock: 'b[data-ps-relogio]',
  preyRoot: '#pry',
  preyCards: '.pry-cartela:not(.bloqueada)',
  preySpinBtn: 'button.pry-girar',
  preyChooseBox: '.pry-quad-pokemon.escolhivel',
  preyPokeCells: '.pry-c-pk[data-pk]:not(.vazio)',
};

export const SEASONAL_DAYS = {
  'dia de ceu limpo': 'NORMAL',
  'dia escaldante': 'FIRE',
  'dia chuvoso': 'WATER',
  'dia florido': 'GRASS',
  'dia de tempestade': 'ELECTRIC',
  'dia de nevasca': 'ICE',
  'dia de treino': 'FIGHTING',
  'dia toxico': 'POISON',
  'dia de terremoto': 'GROUND',
  'dia de ventania': 'FLYING',
  'dia telepatico': 'PSYCHIC',
  'dia do enxame': 'BUG',
  'dia de avalanche': 'ROCK',
  'dia assombrado': 'GHOST',
  'dia do dragao': 'DRAGON',
  'noite eterna': 'DARK',
  'dia da forja': 'STEEL',
  'dia encantado': 'FAIRY',
};

export const TYPE_ALIASES = {
  normal: 'NORMAL',
  fire: 'FIRE', fogo: 'FIRE',
  water: 'WATER', agua: 'WATER',
  electric: 'ELECTRIC', eletrico: 'ELECTRIC',
  grass: 'GRASS', planta: 'GRASS', grama: 'GRASS',
  ice: 'ICE', gelo: 'ICE',
  fighting: 'FIGHTING', lutador: 'FIGHTING', luta: 'FIGHTING',
  poison: 'POISON', venenoso: 'POISON', veneno: 'POISON',
  ground: 'GROUND', terra: 'GROUND', terrestre: 'GROUND',
  flying: 'FLYING', voador: 'FLYING', voo: 'FLYING',
  psychic: 'PSYCHIC', psiquico: 'PSYCHIC',
  bug: 'BUG', inseto: 'BUG',
  rock: 'ROCK', pedra: 'ROCK', rocha: 'ROCK',
  ghost: 'GHOST', fantasma: 'GHOST',
  dragon: 'DRAGON', dragao: 'DRAGON',
  dark: 'DARK', sombrio: 'DARK', noturno: 'DARK',
  steel: 'STEEL', aco: 'STEEL', metal: 'STEEL',
  fairy: 'FAIRY', fada: 'FAIRY',
};

export const TYPE_LABELS_PT = {
  NORMAL: 'Normal',
  FIRE: 'Fogo',
  WATER: 'Água',
  ELECTRIC: 'Elétrico',
  GRASS: 'Planta',
  ICE: 'Gelo',
  FIGHTING: 'Lutador',
  POISON: 'Venenoso',
  GROUND: 'Terrestre',
  FLYING: 'Voador',
  PSYCHIC: 'Psíquico',
  BUG: 'Inseto',
  ROCK: 'Pedra',
  GHOST: 'Fantasma',
  DRAGON: 'Dragão',
  DARK: 'Sombrio',
  STEEL: 'Aço',
  FAIRY: 'Fada',
};

export const TYPE_CHART = {
  NORMAL:   { ROCK: 0.5, GHOST: 0, STEEL: 0.5 },
  FIRE:     { FIRE: 0.5, WATER: 0.5, GRASS: 2, ICE: 2, BUG: 2, ROCK: 0.5, DRAGON: 0.5, STEEL: 2 },
  WATER:    { FIRE: 2, WATER: 0.5, GRASS: 0.5, GROUND: 2, ROCK: 2, DRAGON: 0.5 },
  ELECTRIC: { WATER: 2, ELECTRIC: 0.5, GRASS: 0.5, GROUND: 0, FLYING: 2, DRAGON: 0.5 },
  GRASS:    { FIRE: 0.5, WATER: 2, GRASS: 0.5, POISON: 0.5, GROUND: 2, FLYING: 0.5, BUG: 0.5, ROCK: 2, DRAGON: 0.5, STEEL: 0.5 },
  ICE:      { FIRE: 0.5, WATER: 0.5, GRASS: 2, ICE: 0.5, GROUND: 2, FLYING: 2, DRAGON: 2, STEEL: 0.5 },
  FIGHTING: { NORMAL: 2, ICE: 2, POISON: 0.5, FLYING: 0.5, PSYCHIC: 0.5, BUG: 0.5, ROCK: 2, GHOST: 0, DARK: 2, STEEL: 2, FAIRY: 0.5 },
  POISON:   { GRASS: 2, POISON: 0.5, GROUND: 0.5, ROCK: 0.5, GHOST: 0.5, STEEL: 0, FAIRY: 2 },
  GROUND:   { FIRE: 2, ELECTRIC: 2, GRASS: 0.5, POISON: 2, FLYING: 0, BUG: 0.5, ROCK: 2, STEEL: 2 },
  FLYING:   { ELECTRIC: 0.5, GRASS: 2, FIGHTING: 2, BUG: 2, ROCK: 0.5, STEEL: 0.5 },
  PSYCHIC:  { FIGHTING: 2, POISON: 2, PSYCHIC: 0.5, DARK: 0, STEEL: 0.5 },
  BUG:      { FIRE: 0.5, GRASS: 2, FIGHTING: 0.5, POISON: 0.5, FLYING: 0.5, PSYCHIC: 2, GHOST: 0.5, DARK: 2, STEEL: 0.5, FAIRY: 0.5 },
  ROCK:     { FIRE: 2, ICE: 2, FIGHTING: 0.5, GROUND: 0.5, FLYING: 2, BUG: 2, STEEL: 0.5 },
  GHOST:    { NORMAL: 0, PSYCHIC: 2, GHOST: 2, DARK: 0.5 },
  DRAGON:   { DRAGON: 2, STEEL: 0.5, FAIRY: 0 },
  DARK:     { FIGHTING: 0.5, PSYCHIC: 2, GHOST: 2, DARK: 0.5, FAIRY: 0.5 },
  STEEL:    { FIRE: 0.5, WATER: 0.5, ELECTRIC: 0.5, ICE: 2, ROCK: 2, STEEL: 0.5, FAIRY: 2 },
  FAIRY:    { FIRE: 0.5, FIGHTING: 2, POISON: 0.5, DRAGON: 2, DARK: 2, STEEL: 0.5 },
};

export const HUNT_AMP = { 0: 0, 0.25: 0.167, 0.5: 0.333, 1: 1, 2: 2.5, 4: 5.5 };
export const VALID_TYPES = new Set(Object.keys(TYPE_CHART));

export const BALL_MATCHERS = [
  { idx: 0, key: 'poke', label: 'Poke Ball', token: 'poke ball', img: 'ball-poke' },
  { idx: 1, key: 'great', label: 'Great Ball', token: 'great ball', img: 'ball-great' },
  { idx: 2, key: 'super', label: 'Super Ball', token: 'super ball', img: 'ball-super' },
  { idx: 3, key: 'ultra', label: 'Ultra Ball', token: 'ultra ball', img: 'ball-ultra' },
  { idx: 4, key: 'beast', label: 'Beast Ball', token: 'beast ball', img: 'ball-beast' },
];

export const DEFAULT_CONFIG = {
  paused: false,
  hud: {
    tab: 'grind',
    minimized: false,
    left: 16,
    top: 64,
  },
  centerRecovery: {
    enabled: true,
    idleWaitSec: 5,
    autoHealClick: true,
    keepNativeAutoReturn: true,
    smartFallbackOnWipes: true,
    maxWipes: 2,
    wipeWindowMin: 5,
  },
  grind: {
    focusMode: 'xp', // 'xp' | 'equilibrado' | 'seguro'
    preferTypeAdvantage: true,
    maxLevelAbovePoke: 2,
    autoAdvanceOnLevel: false,
    levelStep: 5,
    benchmarkSec: 22,
  },
  capture: {
    autoCatchEnabled: true,
    prioritizeExpiring: true,
    ballPref: 'auto', // 'auto' | 'poke' | 'great' | 'super' | 'ultra'
    shinyGuard: true,
    shinySound: true,
    shinyBall: 'best',
    targetModeEnabled: false,
    targetSpecies: '',
    targetOnlyCatch: true,
    targetGoalCount: 1,
    targetCapturedCount: 0,
    targetMinRank: 'any', // 'any' | 'B' | 'A' | 'S' | 'S+'
    targetOnComplete: 'stop_capture', // 'stop_capture' | 'pause_all' | 'go_center'
    autoBuyEnabled: false,
    autoBuyBall: 'pref', // 'pref' | 'poke' | 'great' | 'super' | 'ultra'
    autoBuyMinStock: 50,
    autoBuyTargetStock: 200,
    autoBuyMinGoldReserve: 0,
  },
  team: {
    rotationMode: 'off', // 'off' | 'equilibrar' | 'sazonal' | 'meta_nivel'
    targetLevelCap: 25,
    rescueHpPct: 45,
    minTrainHpPct: 75,
    healWhenAlliesDead: false,
    healAlliesMode: 'only_strongest_alive', // 'only_strongest_alive' | 'any_dead'
    autoEvolve: false,
    autoStoreDuplicates: false,
    autoUpgradeFromBox: false,
    duplicateCriterion: 'rank', // 'rank' | 'iv' | 'level' | 'potencia'
    duplicateScope: 'team', // 'team' | 'collection' | 'both'
    duplicateProtectShiny: true,
    duplicateKeepCount: 1,
    autoCleanBox: false,
    cleanBelowRank: 'A', // 'S+' | 'S' | 'A' | 'B' | 'C'
    cleanProtectPotencia4: true,
    cleanKeepOnePerSpecies: true,
  },
  extras: {
    autoDailyPass: true,
    autoFreePrey: true,
    topCatchHop: false,
    ecoMode: false,
    showInlineBadges: true,
    manualQueueText: '',
  },
};
