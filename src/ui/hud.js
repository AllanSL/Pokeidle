import { VERSION, HUD_HOST_ID, TYPE_LABELS_PT } from '../core/constants.js';
import { formatCompactPt, formatRatePerHour, formatDurationShort, escapeHtml } from '../core/utils.js';
import { HUD_CSS } from './hud-styles.js';
import { computeLiveMetrics, goQuickBestXpHunt, benchmarkBestXpHunt, goToRecommendedSlug } from '../modules/xp-grind.js';
import {
  computeCaptureRateMetrics,
  createCaptureTracker,
  resolveAutoBuyBallChoice,
  tickAutoBuyBalls,
} from '../modules/target-capture.js';
import {
  rankHuntsForPokemon,
  getSpeciesCatalogSize,
  listCatchableTargetSpecies,
  findHuntForTargetSpecies,
} from '../modules/hunt-advisor.js';
import { ratePokemonStats, compareWithBoxBest, compareTwoPokemons, diagnosePokemon } from '../modules/pokemon-rater.js';
import {
  getPendingDuplicateCount,
  runDuplicateStorage,
  getPendingBoxUpgradeCount,
  runBoxUpgrades,
} from '../modules/duplicate-keeper.js';
import { getBoxCleanupPreview, runBoxCleanup } from '../modules/box-cleaner.js';
import {
  getFilteredExportItems,
  getOwnedSpeciesOptions,
  copyFilteredPokemonsToClipboard,
  downloadFilteredPokemonsCsv,
} from '../modules/pokemon-exporter.js';
import { applyEcoMode, tickDailyPass, tickFreePrey, hopTopCatchRoute, goNextManualQueueHunt } from '../modules/extras-qol.js';
import { tickCenterRecovery } from '../modules/center-recovery.js';

export function createHudController(ctx) {
  const { config, state, dom } = ctx;
  const doc = dom.doc;
  const win = dom.win;

  let hostEl = null;
  let shadow = null;
  let panelEl = null;
  let lastManualHuntSig = '';
  let lastTargetSpeciesSig = '';
  let lastCompareSig = '';
  let lastExportSpeciesSig = '';
  let compareIdA = '';
  let compareIdB = '';
  let cleanConfirmUntil = 0;
  const exportFilters = {
    speciesQuery: '',
    speciesList: [],
    location: 'all',
    minRank: 'any',
    onlyShiny: false,
  };
  const refs = {};

  const toggleBool = (obj, key) => {
    obj[key] = !obj[key];
    ctx.saveConfig();
    render();
  };

  function buildTemplate() {
    return `
      <style>${HUD_CSS}</style>
      <div class="panel ${config.hud.minimized ? 'min' : ''}" id="pih-panel">
        <div class="head" id="pih-drag">
          <div class="brand">
            <span class="dot" id="pih-dot"></span>
            <span>PokeIdle Companion</span>
            <span class="brand-ver">v${VERSION}</span>
          </div>
          <div class="head-btns">
            <button class="icon-btn" id="btn-pause" title="Pausar / Retomar">${config.paused ? '▶' : '⏸'}</button>
            <button class="icon-btn" id="btn-min" title="Minimizar / Expandir">${config.hud.minimized ? '+' : '−'}</button>
          </div>
        </div>

        <div class="summary-bar">
          <div class="sum-hero">
            <div class="sum-item wide">
              <span class="sum-lbl">Pokémon</span>
              <span class="sum-val" id="sum-poke">—</span>
            </div>
            <div class="hp-mini"><div class="hp-mini-fill" id="sum-hp-bar" style="width:100%"></div></div>
          </div>
          <div class="sum-metrics">
            <div class="metric-chip">
              <span class="sum-lbl">Local</span>
              <span class="sum-val" id="sum-loc">—</span>
            </div>
            <div class="metric-chip">
              <span class="sum-lbl">XP/h</span>
              <span class="sum-val" id="sum-xph">—</span>
            </div>
            <div class="metric-chip">
              <span class="sum-lbl">Abates/m</span>
              <span class="sum-val" id="sum-kpm">—</span>
            </div>
            <div class="metric-chip">
              <span class="sum-lbl">Cap/h</span>
              <span class="sum-val cap-rate-val" id="sum-cph">—</span>
            </div>
          </div>
          <div class="sum-item wide target-banner" id="sum-target-row" style="display:none">
            <span class="sum-lbl">🎯 Alvo</span>
            <span class="sum-val target-tag" id="sum-target">—</span>
          </div>
        </div>

        <div class="tabs">
          <button class="tab" data-tab="grind">⚔️ Grind</button>
          <button class="tab" data-tab="capture">🎯 Captura</button>
          <button class="tab" data-tab="team">🐾 Equipe</button>
          <button class="tab" data-tab="box">📦 Box</button>
          <button class="tab" data-tab="compare">⚖️ Comparar</button>
          <button class="tab" data-tab="extras">⚙️ Extras</button>
        </div>

        <div class="body">
          <!-- ABA 1: GRIND & CENTRO -->
          <div class="pane" data-pane="grind">
            <div class="card">
              <div class="card-title">
                <span>🏥 Centro Pokémon (Anti-Parada)</span>
                <span id="lbl-wipes">0 retornos</span>
              </div>
              <div class="row" style="font-size:10.5px;color:#94a3b8;">
                <span>Conexão Enfermeira:</span>
                <b id="lbl-bridge-status" style="color:#fcd34d;">Sincronizando...</b>
              </div>
              <div class="tog" id="tog-center-rec">
                <span>Voltar para a hunt após wipe</span>
                <span class="state"></span>
              </div>
              <div class="tog" id="tog-center-fallback">
                <span>Recuar p/ rota fraca se morrer repetido</span>
                <span class="state"></span>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>Espera no Centro (s)</label>
                  <input type="number" id="inp-center-wait" min="2" max="60" />
                </div>
                <div class="field">
                  <label>Mortes p/ recuar</label>
                  <input type="number" id="inp-center-wipes" min="1" max="10" />
                </div>
              </div>
              <button class="btn sm" id="btn-recover-now">🏥 Forçar Retorno do Centro Agora</button>
            </div>

            <div class="card">
              <div class="card-title">
                <span>⚡ Grind de XP & Rotas</span>
                <span id="lbl-day-type">Dia: —</span>
              </div>
              <div class="grid2">
                <button class="btn primary" id="btn-best-xp">🚀 Melhor Hunt XP</button>
                <button class="btn" id="btn-bench-xp">📊 Testar Top 3</button>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>Foco da Rota</label>
                  <select id="sel-focus-mode">
                    <option value="xp">Máximo XP</option>
                    <option value="seguro">100% Seguro</option>
                    <option value="equilibrado">XP + Ouro</option>
                  </select>
                </div>
                <div class="field">
                  <label>Margem Nível (+)</label>
                  <input type="number" id="inp-lv-margin" min="-10" max="15" />
                </div>
              </div>
              <div class="tog" id="tog-type-adv">
                <span>Priorizar Vantagem Elemental</span>
                <span class="state"></span>
              </div>
              <div class="tog" id="tog-auto-adv">
                <span>Avançar rota a cada +<b id="lbl-step-val">5</b> níveis</span>
                <span class="state"></span>
              </div>
              <div class="field" style="margin-top:2px">
                <label>🗺️ Selecionar Rota Manualmente (liberadas)</label>
                <div class="row">
                  <select id="sel-manual-hunt">
                    <option value="">Carregando rotas...</option>
                  </select>
                  <button class="btn sm primary" id="btn-go-manual-hunt" style="flex-shrink:0">Ir</button>
                </div>
              </div>
              <div class="field" style="margin-top:2px">
                <label>🎯 Top 3 Hunts p/ seu Pokémon (por Vantagem + XP)</label>
                <div class="rec-list" id="rec-hunts-box">
                  <div class="ev">Carregando recomendações...</div>
                </div>
              </div>
            </div>
          </div>

          <!-- ABA 2: CAPTURA & ALVO -->
          <div class="pane" data-pane="capture">
            <div class="card">
              <div class="card-title">
                <span>📊 Ritmo de Capturas</span>
                <div class="row" style="gap:6px">
                  <span class="pill-time" id="lbl-cap-elapsed">0s</span>
                  <button class="btn sm" id="btn-reset-cap-rate" title="Zerar contador de Capturas/h">Zerar</button>
                </div>
              </div>
              <div class="cap-stats-grid">
                <div class="metric-chip">
                  <span class="sum-lbl">Capturas/h</span>
                  <span class="sum-val cap-rate-val" id="cap-rate-session">—</span>
                </div>
                <div class="metric-chip">
                  <span class="sum-lbl">Ritmo (10m)</span>
                  <span class="sum-val" id="cap-rate-10m">—</span>
                </div>
                <div class="metric-chip">
                  <span class="sum-lbl">Sessão / 1h</span>
                  <span class="sum-val" id="cap-total-1h">0 (0/1h)</span>
                </div>
                <div class="metric-chip">
                  <span class="sum-lbl">Acerto Bolas</span>
                  <span class="sum-val" id="cap-efficiency">—</span>
                </div>
              </div>
            </div>

            <div class="card highlight">
              <div class="card-title">
                <span>🎯 Caçar Pokémon e Parar</span>
                <span id="lbl-target-prog">0 / 1</span>
              </div>
              <div class="tog" id="tog-target-mode">
                <span>Ativar Captura por Meta</span>
                <span class="state"></span>
              </div>
              <div class="field">
                <label>Pokémon Alvo (rotas liberadas)</label>
                <div class="row">
                  <select id="sel-target-species" style="flex:1">
                    <option value="">Carregando Pokémon...</option>
                  </select>
                  <button class="btn sm primary" id="btn-go-target-hunt" title="Ir para a rota onde este Pokémon aparece">🗺️ Ir</button>
                  <button class="btn sm" id="btn-use-current-hunt" title="Selecionar o Pokémon da hunt atual">Atual</button>
                </div>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>Qtd. para capturar</label>
                  <input type="number" id="inp-target-goal" min="1" max="999" />
                </div>
                <div class="field">
                  <label>Rank mínimo p/ contar</label>
                  <select id="sel-target-min-rank">
                    <option value="any">Qualquer Rank</option>
                    <option value="B">Rank B ou maior</option>
                    <option value="A">Rank A ou maior</option>
                    <option value="S">Rank S ou maior</option>
                    <option value="S+">Apenas Rank S+</option>
                  </select>
                </div>
              </div>
              <button class="btn sm" id="btn-reset-target">Zerar Contador da Meta</button>
              <div class="tog" id="tog-target-only">
                <span>Jogar bola APENAS no alvo (economizar)</span>
                <span class="state"></span>
              </div>
              <div class="field">
                <label>Ao concluir a captura:</label>
                <select id="sel-target-complete">
                  <option value="stop_capture">Parar captura e continuar no XP</option>
                  <option value="pause_all">Pausar extensão + alerta sonoro</option>
                  <option value="go_center">Voltar ao Centro Pokémon e parar</option>
                </select>
              </div>
            </div>

            <div class="card">
              <div class="card-title">
                <span>🔴 Captura Geral & Shinies</span>
                <span id="lbl-catches">0 capturas</span>
              </div>
              <div class="tog" id="tog-auto-catch">
                <span>Capturar Caídos Automaticamente</span>
                <span class="state"></span>
              </div>
              <div class="tog" id="tog-shiny-guard">
                <span>✨ Guardião de Shiny (Alerta + Melhor Bola)</span>
                <span class="state"></span>
              </div>
              <div class="field">
                <label>Pokébola Preferida (Normais)</label>
                <select id="sel-ball-pref">
                  <option value="auto">Automática (inteligente por nível)</option>
                  <option value="poke">Poke Ball</option>
                  <option value="great">Great Ball</option>
                  <option value="super">Super Ball</option>
                  <option value="ultra">Ultra Ball</option>
                </select>
              </div>
            </div>

            <div class="card">
              <div class="card-title">
                <span>🛒 Compra Automática de Pokébolas</span>
                <span id="lbl-autobuy-stock">Estoque: —</span>
              </div>
              <div class="tog" id="tog-autobuy-balls">
                <span>Repor Pokébolas automaticamente</span>
                <span class="state"></span>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>Pokébola p/ comprar</label>
                  <select id="sel-autobuy-ball">
                    <option value="pref">Mesma da Preferida</option>
                    <option value="poke">Poke Ball</option>
                    <option value="great">Great Ball</option>
                    <option value="super">Super Ball</option>
                    <option value="ultra">Ultra Ball</option>
                  </select>
                </div>
                <div class="field">
                  <label>Comprar se estoque &lt;</label>
                  <input type="number" id="inp-autobuy-min" min="1" max="50000" />
                </div>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>Completar até (alvo)</label>
                  <input type="number" id="inp-autobuy-target" min="1" max="50000" />
                </div>
                <div class="field">
                  <label>Reserva mín. de Ouro</label>
                  <input type="number" id="inp-autobuy-reserve" min="0" max="999999999" step="1000" />
                </div>
              </div>
              <button class="btn sm primary" id="btn-autobuy-now">🛒 Completar até o Alvo</button>
            </div>

            <div class="card">
              <div class="card-title">
                <span>📜 Histórico de Capturas</span>
                <button class="btn sm" id="btn-clear-caps">Limpar</button>
              </div>
              <div class="cap-hist" id="cap-hist-box">
                <div class="ev">Nenhuma captura registrada nesta sessão ainda.</div>
              </div>
            </div>
          </div>

          <!-- ABA 3: EQUIPE -->
          <div class="pane" data-pane="team">
            <div class="card">
              <div class="card-title">
                <span>🐾 Meus Pokémons (Clique p/ ativar)</span>
                <span id="lbl-team-count">0</span>
              </div>
              <div class="team-list" id="team-list-box">
                <div class="ev">Carregando equipe...</div>
              </div>
            </div>

            <div class="card">
              <div class="card-title">
                <span>🔄 Rotação & Evolução</span>
              </div>
              <div class="field">
                <label>Modo de Treino da Equipe</label>
                <select id="sel-team-mode">
                  <option value="off">Desligado (manter atual)</option>
                  <option value="equilibrar">Equilibrar Time (upa o mais fraco)</option>
                  <option value="meta_nivel">Meta de Nível (upa até Nv X e troca)</option>
                  <option value="sazonal">Tipo do Dia Sazonal (bônus diário)</option>
                </select>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>Meta de Nível (Nv)</label>
                  <input type="number" id="inp-team-cap" min="2" max="50000" />
                </div>
                <div class="field">
                  <label>Resgate se HP &lt; (%)</label>
                  <input type="number" id="inp-rescue-hp" min="15" max="85" />
                </div>
              </div>
              <div class="tog" id="tog-heal-allies">
                <span>🏥 Curar no Centro se colegas morrerem/ferirem (anti-gap)</span>
                <span class="state"></span>
              </div>
              <div class="field">
                <label>Quando voltar ao Centro p/ curar equipe:</label>
                <select id="sel-heal-allies-mode">
                  <option value="only_strongest_alive">Só o mais forte apto (outros mortos ou resgatados)</option>
                  <option value="any_dead">Assim que qualquer colega morrer ou for resgatado</option>
                </select>
              </div>
              <div class="tog" id="tog-auto-evolve">
                <span>Auto-Evoluir Seguro (sem Shiny Stone)</span>
                <span class="state"></span>
              </div>
            </div>
          </div>

          <!-- ABA 4: BOX & REPETIDOS -->
          <div class="pane" data-pane="box">
            <div class="card">
              <div class="card-title">
                <span>📦 Repetidos & Melhor do Box</span>
                <span id="lbl-dup-count">0 repetidos</span>
              </div>
              <div class="tog" id="tog-auto-box-up">
                <span>⬆️ Trazer mais forte do Box p/ Equipe</span>
                <span class="state"></span>
              </div>
              <div class="tog" id="tog-auto-dup">
                <span>📦 Guardar repetidos automaticamente</span>
                <span class="state"></span>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>Critério (mais forte por):</label>
                  <select id="sel-dup-criterion">
                    <option value="rank">Melhor Rank / Nota</option>
                    <option value="iv">Maior IV (%)</option>
                    <option value="level">Maior Nível</option>
                    <option value="potencia">Maior Potência</option>
                  </select>
                </div>
                <div class="field">
                  <label>Onde limpar repetidos:</label>
                  <select id="sel-dup-scope">
                    <option value="team">Só da Equipe</option>
                    <option value="both">Equipe + Coleção</option>
                    <option value="collection">Só da Coleção</option>
                  </select>
                </div>
              </div>
              <div class="tog" id="tog-dup-shiny">
                <span>✨ Nunca trocar/guardar Shinies</span>
                <span class="state"></span>
              </div>
              <div class="grid2">
                <button class="btn sm primary" id="btn-run-box-up">⬆️ Promover do Box</button>
                <button class="btn sm" id="btn-run-dup">📦 Guardar Repetidos</button>
              </div>
            </div>

            <div class="card">
              <div class="card-title">
                <span>🧹 Limpeza da Box (Vender Fracos)</span>
                <span id="lbl-clean-count">0 p/ vender</span>
              </div>
              <div class="tog" id="tog-auto-clean">
                <span>🧹 Vender fracos do Depósito automaticamente</span>
                <span class="state"></span>
              </div>
              <div class="field">
                <label>Vender Pokémon com Rank abaixo de:</label>
                <select id="sel-clean-rank">
                  <option value="S+">Abaixo de S+ (mantém só S+)</option>
                  <option value="S">Abaixo de S (mantém S e S+)</option>
                  <option value="A">Abaixo de A (mantém A, S, S+)</option>
                  <option value="B">Abaixo de B (mantém B+)</option>
                  <option value="C">Abaixo de C (vende só Rank D)</option>
                </select>
              </div>
              <div class="tog" id="tog-clean-p4">
                <span>⚡ Proteger Potência P4 e P5</span>
                <span class="state"></span>
              </div>
              <div class="tog" id="tog-clean-keep1">
                <span>🐾 Manter pelo menos 1 de cada espécie</span>
                <span class="state"></span>
              </div>
              <div class="guide-tip" style="font-size:10.2px">
                🛡️ <b>Sempre protegidos:</b> Equipe, Coleção, ✨ Shiny, Lendários, Míticos, Megas, Inicial, Nv &gt; 100, Itens/TMs/Refino e Anunciados.
              </div>
              <div class="ev" id="lbl-clean-preview" style="font-size:10.6px;color:#94a3b8">
                Aguardando sincronização do Depósito...
              </div>
              <button class="btn sm warn" id="btn-run-clean">🧹 Vender Elegíveis Agora</button>
            </div>

            <div class="card">
              <div class="card-title">
                <span>📤 Exportar Pokémons (Com Filtro)</span>
                <span id="lbl-export-count">0 Pokémon</span>
              </div>
              <div class="field">
                <label>Espécie (selecione ou clique em + para filtrar várias)</label>
                <div class="row">
                  <select id="sel-export-species" style="flex:1">
                    <option value="">— Todas as espécies —</option>
                  </select>
                  <button class="btn sm primary" id="btn-export-add-sp" title="Adicionar espécie à lista de filtro">+</button>
                </div>
                <div class="exp-chips" id="export-species-chips" style="display:none"></div>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>Local</label>
                  <select id="sel-export-loc">
                    <option value="all">Todos (Equipe + Col + Depósito)</option>
                    <option value="team">Só Equipe</option>
                    <option value="collection">Só Coleção</option>
                    <option value="depot">Só Depósito</option>
                  </select>
                </div>
                <div class="field">
                  <label>Rank mínimo</label>
                  <select id="sel-export-rank">
                    <option value="any">Qualquer Rank</option>
                    <option value="B">Rank B ou maior</option>
                    <option value="A">Rank A ou maior</option>
                    <option value="S">Rank S ou maior</option>
                    <option value="S+">Apenas Rank S+</option>
                  </select>
                </div>
              </div>
              <div class="tog" id="tog-export-shiny">
                <span>✨ Apenas Shinies</span>
                <span class="state"></span>
              </div>
              <div class="grid2">
                <button class="btn sm primary" id="btn-export-copy">📋 Copiar Tabela</button>
                <button class="btn sm" id="btn-export-csv">💾 Baixar CSV</button>
              </div>
            </div>
          </div>

          <!-- ABA 5: COMPARAR POKÉMONS -->
          <div class="pane" data-pane="compare">
            <div class="card">
              <div class="card-title">
                <span>⚖️ Comparar Pokémons (IVs & Stats)</span>
                <button class="btn sm" id="btn-cmp-best" title="Comparar Pokémon ativo com o melhor da mesma espécie no Box">⚡ Ativo vs Box</button>
              </div>
              <div class="grid2">
                <div class="field">
                  <label>Pokémon A</label>
                  <select id="sel-cmp-a">
                    <option value="">Escolha A...</option>
                  </select>
                </div>
                <div class="field">
                  <label>Pokémon B</label>
                  <select id="sel-cmp-b">
                    <option value="">Escolha B...</option>
                  </select>
                </div>
              </div>
              <div class="cmp-box" id="cmp-result-box">
                <div class="ev">Selecione dois Pokémon acima para comparar IVs, Nota, Potência e Qualidade lado a lado.</div>
              </div>
            </div>

            <div class="card">
              <div class="card-title">
                <span>📖 Como julgar se um Pokémon é bom?</span>
                <span>Guia Rápido</span>
              </div>
              <div class="guide-grid">
                <div class="guide-item">
                  <b>⭐ Nota (N) & Rank (S+..D)</b>
                  <span>É o <b>resumo oficial</b> do jogo — já pesa tudo junto. Na dúvida, compare sempre pela Nota/Rank primeiro!</span>
                </div>
                <div class="guide-item">
                  <b>⚡ Potência (P1 a P5)</b>
                  <span>É o atributo <b>mais raro</b>. P3 já é ótimo; P4 e P5 dão um salto enorme de poder e valem muito guardar.</span>
                </div>
                <div class="guide-item">
                  <b>💎 Qualidade (Q)</b>
                  <span>Multiplicador geral dos status (1,00 é comum · 1,30+ é bom · 1,50+ é excelente).</span>
                </div>
                <div class="guide-item">
                  <b>🧬 IVs (0 a 186 / %)</b>
                  <span>Soma dos 6 genes (0–31 cada). Acima de 75% é muito bom — mas veja <b>onde</b> estão os pontos!</span>
                </div>
              </div>
              <div class="guide-tip">
                💡 <b>Qual IV importa mais?</b> Atacante físico (ex: Machop, Growlithe) valoriza <b>Atk + Spe</b>; especial (ex: Abra, Gastly) valoriza <b>SpA + Spe</b>; tanque (ex: Snorlax, Chansey) valoriza <b>HP + Def/SpD</b>.
              </div>
            </div>
          </div>

          <!-- ABA 4: EXTRAS / AVANÇADO -->
          <div class="pane" data-pane="extras">
            <div class="card">
              <div class="card-title"><span>🎁 Bônus Diários & Desempenho</span></div>
              <div class="tog" id="tog-daily-pass">
                <span>Resgatar Passe Diário Grátis</span>
                <span class="state"></span>
              </div>
              <div class="tog" id="tog-free-prey">
                <span>Roletar Prey Grátis do Dia</span>
                <span class="state"></span>
              </div>
              <div class="tog" id="tog-eco-mode">
                <span>🍃 Modo Leve (reduzir animações CSS)</span>
                <span class="state"></span>
              </div>
              <div class="tog" id="tog-inline-badges">
                <span>🏷️ Mostrar Ranks na interface do jogo</span>
                <span class="state"></span>
              </div>
              <div class="grid2">
                <button class="btn sm" id="btn-claim-now">🎁 Checar Bônus</button>
                <button class="btn sm" id="btn-top-catch">🗺️ Rota Top Catch</button>
              </div>
            </div>

            <div class="card">
              <div class="card-title"><span>📋 Fila /hunt Manual</span></div>
              <textarea id="inp-manual-queue" placeholder="Ex: Kakuna Nv 10&#10;Geodude Nv 14"></textarea>
              <button class="btn sm primary" id="btn-next-queue">▶ Ir para Próxima da Fila</button>
            </div>

            <div class="card">
              <div class="card-title">
                <span>📜 Eventos Recentes</span>
                <button class="btn sm" id="btn-clear-events">Limpar</button>
              </div>
              <div class="events" id="events-box"></div>
            </div>
          </div>
        </div>

        <div class="foot" id="pih-foot">Pronto para refinar seu farm!</div>
      </div>
    `;
  }

  function setupDragging(dragBar) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    dragBar.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = config.hud.left;
      origTop = config.hud.top;
      e.preventDefault();
    });

    win.addEventListener('mousemove', (e) => {
      if (!dragging || !hostEl) return;
      const maxL = Math.max(20, (win.innerWidth || 1024) - 80);
      const maxT = Math.max(20, (win.innerHeight || 768) - 44);
      config.hud.left = Math.max(4, Math.min(maxL, origLeft + (e.clientX - startX)));
      config.hud.top = Math.max(4, Math.min(maxT, origTop + (e.clientY - startY)));
      hostEl.style.left = `${config.hud.left}px`;
      hostEl.style.top = `${config.hud.top}px`;
    });

    win.addEventListener('mouseup', () => {
      if (dragging) {
        dragging = false;
        ctx.saveConfig();
      }
    });
  }

  function bindEvents() {
    const q = (sel) => shadow.querySelector(sel);

    refs.panel = q('#pih-panel');
    refs.dot = q('#pih-dot');
    refs.btnPause = q('#btn-pause');
    refs.btnMin = q('#btn-min');
    refs.sumPoke = q('#sum-poke');
    refs.sumHpBar = q('#sum-hp-bar');
    refs.sumLoc = q('#sum-loc');
    refs.sumXph = q('#sum-xph');
    refs.sumKpm = q('#sum-kpm');
    refs.sumCph = q('#sum-cph');
    refs.sumTargetRow = q('#sum-target-row');
    refs.sumTarget = q('#sum-target');
    refs.foot = q('#pih-foot');

    // Impede que atalhos de teclado do jogo (1..6 troca Pokémon, M abre mapa, etc.)
    // capturem teclas digitadas dentro dos inputs/selects/textareas do Shadow DOM
    const stopGameShortcuts = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
        e.stopPropagation();
      }
    };
    refs.panel.addEventListener('keydown', stopGameShortcuts);
    refs.panel.addEventListener('keypress', stopGameShortcuts);
    refs.panel.addEventListener('keyup', stopGameShortcuts);

    setupDragging(q('#pih-drag'));

    refs.btnPause.addEventListener('click', () => {
      config.paused = !config.paused;
      ctx.saveConfig();
      ctx.setNote(config.paused ? 'Automação pausada pelo usuário.' : 'Automação retomada!');
      render();
    });

    refs.btnMin.addEventListener('click', () => {
      const vw = win.innerWidth || 1280;
      const expandedW = Math.min(540, Math.max(268, vw - 24));
      const minimizedW = 268;
      const prevW = hostEl?.getBoundingClientRect?.().width || (config.hud.minimized ? minimizedW : expandedW);
      const nextMinimized = !config.hud.minimized;
      const nextW = nextMinimized ? minimizedW : expandedW;

      // Mantém a borda direita fixa: expande para a esquerda e colapsa para a direita!
      const rightEdge = (Number(config.hud.left) || 0) + prevW;
      const maxLeft = Math.max(4, vw - nextW - 4);
      config.hud.left = Math.max(4, Math.min(maxLeft, Math.round(rightEdge - nextW)));
      config.hud.minimized = nextMinimized;
      if (hostEl) {
        hostEl.style.left = `${config.hud.left}px`;
      }
      ctx.saveConfig();
      render();
    });

    shadow.querySelectorAll('.tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        config.hud.tab = tabBtn.dataset.tab;
        ctx.saveConfig();
        render();
      });
    });

    // ABA 1: Grind & Centro
    q('#tog-center-rec').addEventListener('click', () => toggleBool(config.centerRecovery, 'enabled'));
    q('#tog-center-fallback').addEventListener('click', () => toggleBool(config.centerRecovery, 'smartFallbackOnWipes'));
    q('#inp-center-wait').addEventListener('change', (e) => {
      config.centerRecovery.idleWaitSec = Math.max(2, Math.min(60, Number(e.target.value) || 5));
      ctx.saveConfig();
      render();
    });
    q('#inp-center-wipes').addEventListener('change', (e) => {
      config.centerRecovery.maxWipes = Math.max(1, Math.min(10, Number(e.target.value) || 2));
      ctx.saveConfig();
      render();
    });
    q('#btn-recover-now').addEventListener('click', () => {
      state.manualCenterHold = false;
      if (state.bridge?.queue?.active) {
        ctx.sendBridgeCmd({ cmd: 'queue.cancel' });
        return;
      }
      const atCenter = Boolean(state.bridge?.noCentro) || dom.isAtPokemonCenter() || dom.isTeamAllDead();
      if (!atCenter && state.bridge?.socketReady) {
        const returnSlug =
          state.bridge.huntSlug ||
          state.bridge.lastActiveHuntSlug ||
          state.lastHunt?.slug ||
          null;
        ctx.sendBridgeCmd({ cmd: 'healTrip.start', slug: returnSlug });
        ctx.setNote('⏳ Na fila: aguardando sair de combate p/ ir ao Centro, curar e voltar...');
        return;
      }
      void tickCenterRecovery(ctx, { immediate: true });
    });

    q('#btn-best-xp').addEventListener('click', () => void goQuickBestXpHunt(ctx));
    q('#btn-bench-xp').addEventListener('click', () => void benchmarkBestXpHunt(ctx));
    q('#sel-focus-mode').addEventListener('change', (e) => {
      config.grind.focusMode = e.target.value;
      ctx.saveConfig();
      render();
    });
    q('#inp-lv-margin').addEventListener('change', (e) => {
      config.grind.maxLevelAbovePoke = Math.max(-10, Math.min(15, Number(e.target.value) || 0));
      ctx.saveConfig();
      render();
    });
    q('#tog-type-adv').addEventListener('click', () => toggleBool(config.grind, 'preferTypeAdvantage'));
    q('#tog-auto-adv').addEventListener('click', () => toggleBool(config.grind, 'autoAdvanceOnLevel'));
    q('#btn-go-manual-hunt').addEventListener('click', () => {
      const sel = q('#sel-manual-hunt');
      const slug = sel?.value || '';
      if (!slug) {
        ctx.setNote('Escolha uma rota no menu primeiro.');
        return;
      }
      const label = sel.options[sel.selectedIndex]?.textContent || slug;
      void goToRecommendedSlug(ctx, slug, label);
    });
    q('#rec-hunts-box').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-rec-slug]');
      if (!btn) return;
      void goToRecommendedSlug(ctx, btn.dataset.recSlug, btn.dataset.recLabel || '');
    });

    // ABA 2: Captura & Alvo
    q('#btn-reset-cap-rate').addEventListener('click', () => {
      state.captureTracker = createCaptureTracker(Date.now());
      ctx.setNote('Contador de Capturas/h zerado.');
      render();
    });
    q('#tog-target-mode').addEventListener('click', () => {
      config.capture.targetModeEnabled = !config.capture.targetModeEnabled;
      if (config.capture.targetModeEnabled) state.manualCenterHold = false;
      ctx.saveConfig();
      render();
    });
    q('#sel-target-species').addEventListener('change', (e) => {
      const val = e.target.value || '';
      if (config.capture.targetSpecies !== val) {
        config.capture.targetSpecies = val;
        config.capture.targetCapturedCount = 0;
        ctx.saveConfig();
        render();
      }
    });
    q('#btn-go-target-hunt').addEventListener('click', () => {
      const sel = q('#sel-target-species');
      const species = sel?.value || config.capture.targetSpecies || '';
      if (!species) {
        ctx.setNote('Escolha um Pokémon alvo no menu primeiro.');
        return;
      }
      const poke = dom.getActivePokemon();
      const trainerLv = dom.getTrainerInfo()?.level ?? poke?.level ?? 1;
      const found = findHuntForTargetSpecies(species, state.bridge?.hunts || [], {
        trainerLevel: trainerLv,
        unlockedSlugs: state.bridge?.huntsLiberadas || [],
      });
      if (!found) {
        ctx.setNote(`Nenhuma rota liberada encontrada para ${species}.`);
        return;
      }
      if (!config.capture.targetModeEnabled) {
        config.capture.targetModeEnabled = true;
        ctx.saveConfig();
      }
      void goToRecommendedSlug(
        ctx,
        found.bestSlug,
        `${found.name} → ${found.bestHuntName} (Nv ${found.bestHuntLevel})`
      );
      render();
    });
    q('#btn-use-current-hunt').addEventListener('click', () => {
      const hunt = dom.getCurrentHunt();
      if (hunt?.targetName) {
        config.capture.targetSpecies = hunt.targetName;
        config.capture.targetCapturedCount = 0;
        config.capture.targetModeEnabled = true;
        lastTargetSpeciesSig = '';
        ctx.saveConfig();
        ctx.setNote(`Alvo definido: ${hunt.targetName}`);
        render();
      } else {
        ctx.setNote('Entre em uma hunt primeiro para copiar o Pokémon atual.');
      }
    });
    q('#inp-target-goal').addEventListener('change', (e) => {
      config.capture.targetGoalCount = Math.max(1, Math.min(999, Number(e.target.value) || 1));
      ctx.saveConfig();
      render();
    });
    q('#sel-target-min-rank').addEventListener('change', (e) => {
      config.capture.targetMinRank = e.target.value || 'any';
      ctx.saveConfig();
      render();
    });
    q('#btn-reset-target').addEventListener('click', () => {
      config.capture.targetCapturedCount = 0;
      ctx.saveConfig();
      ctx.setNote('Contador da meta de captura zerado.');
      render();
    });
    q('#tog-target-only').addEventListener('click', () => toggleBool(config.capture, 'targetOnlyCatch'));
    q('#sel-target-complete').addEventListener('change', (e) => {
      config.capture.targetOnComplete = e.target.value;
      ctx.saveConfig();
    });
    q('#tog-auto-catch').addEventListener('click', () => toggleBool(config.capture, 'autoCatchEnabled'));
    q('#tog-shiny-guard').addEventListener('click', () => toggleBool(config.capture, 'shinyGuard'));
    q('#sel-ball-pref').addEventListener('change', (e) => {
      config.capture.ballPref = e.target.value;
      ctx.saveConfig();
      render();
    });
    q('#tog-autobuy-balls').addEventListener('click', () => toggleBool(config.capture, 'autoBuyEnabled'));
    q('#sel-autobuy-ball').addEventListener('change', (e) => {
      config.capture.autoBuyBall = e.target.value || 'pref';
      ctx.saveConfig();
      render();
    });
    q('#inp-autobuy-min').addEventListener('change', (e) => {
      config.capture.autoBuyMinStock = Math.max(1, Math.min(50000, Math.floor(Number(e.target.value) || 50)));
      ctx.saveConfig();
      render();
    });
    q('#inp-autobuy-target').addEventListener('change', (e) => {
      config.capture.autoBuyTargetStock = Math.max(1, Math.min(50000, Math.floor(Number(e.target.value) || 200)));
      ctx.saveConfig();
      render();
    });
    q('#inp-autobuy-reserve').addEventListener('change', (e) => {
      config.capture.autoBuyMinGoldReserve = Math.max(0, Math.floor(Number(e.target.value) || 0));
      ctx.saveConfig();
      render();
    });
    q('#btn-autobuy-now').addEventListener('click', () => {
      tickAutoBuyBalls(ctx, { force: true });
      render();
    });
    q('#btn-clear-caps').addEventListener('click', () => {
      state.captureHistory = [];
      render();
    });
    q('#cap-hist-box').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cmp-cap-id]');
      if (!btn) return;
      const capId = btn.dataset.cmpCapId;
      const bridgeTeam = state.bridge?.teamDetails || [];
      const activeId = state.bridge?.activeId;
      const activePk =
        bridgeTeam.find((p) => activeId != null && String(p.id) === String(activeId)) ||
        bridgeTeam[0] ||
        null;
      compareIdA = activePk ? String(activePk.id) : '';
      compareIdB = String(capId);
      config.hud.tab = 'compare';
      lastCompareSig = '';
      ctx.saveConfig();
      render();
    });

    // ABA 3: Equipe
    q('#team-list-box').addEventListener('click', (e) => {
      const row = e.target.closest('[data-poke-idx]');
      if (!row) return;
      const idx = Number(row.dataset.pokeIdx);
      const team = dom.getTeamPokemons();
      const target = team[idx];
      if (target && !target.isActive) {
        const clickEl = dom.$('.pl-info', target.el) || target.el;
        clickEl.click();
        ctx.setNote(`Trocando para ${target.name}...`);
      }
    });
    q('#sel-team-mode').addEventListener('change', (e) => {
      config.team.rotationMode = e.target.value;
      ctx.saveConfig();
      render();
    });
    q('#inp-team-cap').addEventListener('change', (e) => {
      config.team.targetLevelCap = Math.max(2, Number(e.target.value) || 25);
      ctx.saveConfig();
    });
    q('#inp-rescue-hp').addEventListener('change', (e) => {
      config.team.rescueHpPct = Math.max(15, Math.min(85, Number(e.target.value) || 45));
      ctx.saveConfig();
    });
    q('#tog-heal-allies').addEventListener('click', () => toggleBool(config.team, 'healWhenAlliesDead'));
    q('#sel-heal-allies-mode').addEventListener('change', (e) => {
      config.team.healAlliesMode = e.target.value || 'only_strongest_alive';
      ctx.saveConfig();
      render();
    });
    q('#tog-auto-evolve').addEventListener('click', () => toggleBool(config.team, 'autoEvolve'));
    q('#tog-auto-box-up').addEventListener('click', () => toggleBool(config.team, 'autoUpgradeFromBox'));
    q('#tog-auto-dup').addEventListener('click', () => toggleBool(config.team, 'autoStoreDuplicates'));
    q('#sel-dup-criterion').addEventListener('change', (e) => {
      config.team.duplicateCriterion = e.target.value || 'rank';
      ctx.saveConfig();
      render();
    });
    q('#sel-dup-scope').addEventListener('change', (e) => {
      config.team.duplicateScope = e.target.value || 'team';
      ctx.saveConfig();
      render();
    });
    q('#tog-dup-shiny').addEventListener('click', () => toggleBool(config.team, 'duplicateProtectShiny'));
    q('#btn-run-box-up').addEventListener('click', () => void runBoxUpgrades(ctx, { force: true }));
    q('#btn-run-dup').addEventListener('click', () => void runDuplicateStorage(ctx, { force: true }));
    q('#tog-auto-clean').addEventListener('click', () => toggleBool(config.team, 'autoCleanBox'));
    q('#sel-clean-rank').addEventListener('change', (e) => {
      config.team.cleanBelowRank = e.target.value || 'A';
      cleanConfirmUntil = 0;
      ctx.saveConfig();
      render();
    });
    q('#tog-clean-p4').addEventListener('click', () => {
      cleanConfirmUntil = 0;
      toggleBool(config.team, 'cleanProtectPotencia4');
    });
    q('#tog-clean-keep1').addEventListener('click', () => {
      cleanConfirmUntil = 0;
      toggleBool(config.team, 'cleanKeepOnePerSpecies');
    });
    q('#btn-run-clean').addEventListener('click', () => {
      const preview = getBoxCleanupPreview(ctx);
      if (preview.toSell.length === 0) {
        cleanConfirmUntil = 0;
        ctx.setNote(`Nenhum Pokémon elegível abaixo de Rank ${config.team.cleanBelowRank || 'A'} no Depósito.`);
        render();
        return;
      }
      const now = Date.now();
      if (now < cleanConfirmUntil) {
        cleanConfirmUntil = 0;
        void runBoxCleanup(ctx, { force: true });
        render();
        return;
      }
      cleanConfirmUntil = now + 6000;
      ctx.setNote(`⚠️ Clique novamente em 6s para confirmar venda de ${preview.toSell.length} Pokémon!`);
      render();
    });
    q('#sel-export-species').addEventListener('change', (e) => {
      exportFilters.speciesQuery = e.target.value || '';
      render();
    });
    q('#btn-export-add-sp').addEventListener('click', () => {
      const sel = q('#sel-export-species');
      const val = (sel?.value || '').trim();
      if (!val) {
        ctx.setNote('Escolha uma espécie no menu antes de clicar em +.');
        return;
      }
      if (!exportFilters.speciesList.some((s) => s.toLowerCase() === val.toLowerCase())) {
        exportFilters.speciesList.push(val);
      }
      exportFilters.speciesQuery = '';
      if (sel) sel.value = '';
      lastExportSpeciesSig = '';
      render();
    });
    q('#export-species-chips').addEventListener('click', (e) => {
      const rmBtn = e.target.closest('[data-rm-exp-sp]');
      if (!rmBtn) return;
      const idx = Number(rmBtn.dataset.rmExpSp);
      if (Number.isInteger(idx) && idx >= 0) {
        exportFilters.speciesList.splice(idx, 1);
        lastExportSpeciesSig = '';
        render();
      }
    });
    q('#sel-export-loc').addEventListener('change', (e) => {
      exportFilters.location = e.target.value || 'all';
      render();
    });
    q('#sel-export-rank').addEventListener('change', (e) => {
      exportFilters.minRank = e.target.value || 'any';
      render();
    });
    q('#tog-export-shiny').addEventListener('click', () => {
      exportFilters.onlyShiny = !exportFilters.onlyShiny;
      render();
    });
    q('#btn-export-copy').addEventListener('click', () => void copyFilteredPokemonsToClipboard(ctx, exportFilters));
    q('#btn-export-csv').addEventListener('click', () => downloadFilteredPokemonsCsv(ctx, exportFilters));
    q('#sel-cmp-a').addEventListener('change', (e) => {
      compareIdA = e.target.value || '';
      renderCompareResult();
    });
    q('#sel-cmp-b').addEventListener('change', (e) => {
      compareIdB = e.target.value || '';
      renderCompareResult();
    });
    q('#btn-cmp-best').addEventListener('click', () => {
      const bridgeTeam = state.bridge?.teamDetails || [];
      const activeId = state.bridge?.activeId;
      const activePk =
        bridgeTeam.find((p) => activeId != null && String(p.id) === String(activeId)) ||
        bridgeTeam[0] ||
        null;
      if (!activePk) {
        ctx.setNote('Dê F5 (1x) para carregar seus Pokémon no comparador.');
        return;
      }
      compareIdA = String(activePk.id);
      const boxBest =
        activePk.speciesId != null
          ? state.bridge?.boxBestBySpecies?.[String(activePk.speciesId)]
          : null;
      if (boxBest && String(boxBest.id) !== compareIdA) {
        compareIdB = String(boxBest.id);
      } else {
        // Senão compara com o 2º Pokémon do time ou outro da mesma espécie
        const allList = buildAllCompareList();
        const sameSp = allList.find(
          (p) =>
            String(p.id) !== compareIdA &&
            activePk.speciesId != null &&
            String(p.speciesId) === String(activePk.speciesId)
        );
        const fallback = allList.find((p) => String(p.id) !== compareIdA);
        compareIdB = sameSp ? String(sameSp.id) : fallback ? String(fallback.id) : '';
      }
      lastCompareSig = '';
      render();
    });

    // ABA 4: Extras
    q('#tog-daily-pass').addEventListener('click', () => toggleBool(config.extras, 'autoDailyPass'));
    q('#tog-free-prey').addEventListener('click', () => toggleBool(config.extras, 'autoFreePrey'));
    q('#tog-eco-mode').addEventListener('click', () => {
      config.extras.ecoMode = !config.extras.ecoMode;
      applyEcoMode(doc, config.extras.ecoMode);
      ctx.saveConfig();
      render();
    });
    q('#tog-inline-badges').addEventListener('click', () => {
      config.extras.showInlineBadges = !config.extras.showInlineBadges;
      ctx.saveConfig();
      ctx.syncOverlays?.();
      render();
    });
    q('#btn-claim-now').addEventListener('click', async () => {
      await tickDailyPass(ctx, true);
      await tickFreePrey(ctx, true);
    });
    q('#btn-top-catch').addEventListener('click', () => void hopTopCatchRoute(ctx, true));
    q('#inp-manual-queue').addEventListener('change', (e) => {
      config.extras.manualQueueText = e.target.value;
      ctx.saveConfig();
    });
    q('#btn-next-queue').addEventListener('click', () => {
      config.extras.manualQueueText = q('#inp-manual-queue').value;
      ctx.saveConfig();
      void goNextManualQueueHunt(ctx);
    });
    q('#btn-clear-events').addEventListener('click', () => {
      state.events = [];
      render();
    });
  }

  function buildAllCompareList() {
    const meta = state.bridge?.pokemonMeta || {};
    const list = [];
    for (const [id, arr] of Object.entries(meta)) {
      if (!Array.isArray(arr)) continue;
      const ivsArr = Array.isArray(arr[9]) ? arr[9] : null;
      const pk = {
        id,
        iv: arr[0],
        potencia: arr[1],
        qualidade: arr[2],
        nota: arr[3],
        shiny: Boolean(arr[4]),
        nome: arr[5] || `#${id}`,
        level: arr[6] || 1,
        slot: arr[7] != null ? arr[7] : null,
        speciesId: arr[8] ?? null,
        ivs: ivsArr
          ? { hp: ivsArr[0], atk: ivsArr[1], def: ivsArr[2], spAtk: ivsArr[3], spDef: ivsArr[4], speed: ivsArr[5] }
          : null,
        naColecao: Boolean(arr[10]),
      };
      const rated = ratePokemonStats(pk);
      list.push({ ...pk, _rated: rated });
    }
    // Ordena: Equipe primeiro, depois Coleção, depois Box; dentro de cada grupo por nome e Nota desc
    const locOrder = (p) => (p.slot != null ? 0 : p.naColecao ? 1 : 2);
    return list.sort(
      (a, b) =>
        locOrder(a) - locOrder(b) ||
        a.nome.localeCompare(b.nome, 'pt-BR') ||
        (b._rated?.score ?? 0) - (a._rated?.score ?? 0)
    );
  }

  function renderCompareResult() {
    if (!shadow) return;
    const box = shadow.querySelector('#cmp-result-box');
    if (!box) return;
    const allList = buildAllCompareList();
    const pkA = allList.find((p) => String(p.id) === String(compareIdA));
    const pkB = allList.find((p) => String(p.id) === String(compareIdB));

    if (!pkA || !pkB) {
      box.innerHTML =
        '<div class="ev">Selecione dois Pokémon acima (ou clique em <b>⚡ Ativo vs Box</b>) para comparar IVs e stats lado a lado.</div>';
      return;
    }

    const cmp = compareTwoPokemons(pkA, pkB);
    if (!cmp) return;

    const bannerCls =
      cmp.overallWinner === 'a' ? 'win-a' : cmp.overallWinner === 'b' ? 'win-b' : '';

    const fmtNum = (n, dec = 0) =>
      n == null ? '—' : dec > 0 ? Number(n).toFixed(dec).replace('.', ',') : String(n);

    const rowHtml = (label, sub, valA, valB, winner) => `
      <div class="cmp-row">
        <span class="cmp-val-a ${winner === 'a' ? 'cmp-win' : winner === 'b' ? 'cmp-lose' : ''}">${valA}</span>
        <span class="cmp-lbl">${label}${sub ? `<span class="cmp-sub">${sub}</span>` : ''}</span>
        <span class="cmp-val-b ${winner === 'b' ? 'cmp-win' : winner === 'a' ? 'cmp-lose' : ''}">${valB}</span>
      </div>`;

    const rA = cmp.a.rated;
    const rB = cmp.b.rated;
    const diagA = diagnosePokemon(pkA);
    const diagB = diagnosePokemon(pkB);
    const hasIvs = cmp.ivs.some((s) => s.aVal != null && s.bVal != null);

    const ivBarsHtml = hasIvs
      ? cmp.ivs
          .map((s) => {
            const pctA = Math.min(100, Math.round(((s.aVal || 0) / 31) * 100));
            const pctB = Math.min(100, Math.round(((s.bVal || 0) / 31) * 100));
            const diffTxt =
              s.diff == null || s.diff === 0 ? '=' : s.diff > 0 ? `+${s.diff}` : String(s.diff);
            const diffColor = s.diff > 0 ? '#4ade80' : s.diff < 0 ? '#c084fc' : '#64748b';
            return `
              <div class="cmp-iv-row">
                <span class="${s.winner === 'a' ? 'cmp-win' : ''}">${s.aVal ?? '—'}</span>
                <div class="cmp-bar-wrap left"><div class="cmp-bar-fill ${s.winner === 'a' ? 'win' : ''}" style="width:${pctA}%"></div></div>
                <span class="cmp-lbl" style="text-align:center;font-size:10px;color:#94a3b8">${s.label}<br><b style="color:${diffColor};font-size:9.5px">${diffTxt}</b></span>
                <div class="cmp-bar-wrap"><div class="cmp-bar-fill ${s.winner === 'b' ? 'win-b' : ''}" style="width:${pctB}%"></div></div>
                <span style="text-align:right" class="${s.winner === 'b' ? 'cmp-win' : ''}">${s.bVal ?? '—'}</span>
              </div>`;
          })
          .join('')
      : '<div class="ev" style="text-align:center">IVs individuais serão exibidos assim que sincronizados pela ponte.</div>';

    box.innerHTML = `
      <div class="cmp-banner ${bannerCls}">${escapeHtml(cmp.summary)}</div>
      <div class="cmp-table">
        ${rowHtml(
          'Rank',
          'resumo geral',
          `<span class="rank-badge ${escapeHtml(rA.tierClass)}">${escapeHtml(rA.rank)}</span>`,
          `<span class="rank-badge ${escapeHtml(rB.tierClass)}">${escapeHtml(rB.rank)}</span>`,
          cmp.metrics.nota.winner !== 'tie' ? cmp.metrics.nota.winner : cmp.metrics.score.winner
        )}
        ${rowHtml('Nota (N)', 'principal', fmtNum(rA.nota, 2), fmtNum(rB.nota, 2), cmp.metrics.nota.winner)}
        ${rowHtml('Potência', 'mais raro', rA.potencia != null ? `P${rA.potencia}` : '—', rB.potencia != null ? `P${rB.potencia}` : '—', cmp.metrics.potencia.winner)}
        ${rowHtml('Qualidade', 'mult. base', fmtNum(rA.qualidade, 2), fmtNum(rB.qualidade, 2), cmp.metrics.qualidade.winner)}
        ${rowHtml(
          'IV Total',
          'genes 0–186',
          rA.ivTotal != null ? `${rA.ivTotal} (${rA.ivPct}%)` : '—',
          rB.ivTotal != null ? `${rB.ivTotal} (${rB.ivPct}%)` : '—',
          cmp.metrics.ivTotal.winner
        )}
        ${rowHtml('Nível', 'atual', `Nv ${pkA.level}`, `Nv ${pkB.level}`, cmp.metrics.level.winner)}
      </div>
      <div style="display:flex;flex-direction:column;gap:5px;margin-top:2px">
        ${ivBarsHtml}
      </div>
      <div class="grid2" style="margin-top:4px;font-size:10px;color:#94a3b8">
        <div><b style="color:#86efac">A:</b> ${escapeHtml(diagA.headline)}</div>
        <div style="text-align:right"><b style="color:#d8b4fe">B:</b> ${escapeHtml(diagB.headline)}</div>
      </div>
    `;
  }

  function setToggleVisual(sel, on) {
    const el = shadow.querySelector(sel);
    if (!el) return;
    el.classList.toggle('on', Boolean(on));
    const st = el.querySelector('.state');
    if (st) st.textContent = on ? 'ON' : 'OFF';
  }

  function renderSummaryOnly() {
    if (!shadow) return;
    const poke = dom.getActivePokemon();
    const hunt = dom.getCurrentHunt();
    const atCenter = dom.isAtPokemonCenter();
    const metrics = computeLiveMetrics(state.session);

    // Dot status
    let dotCls = 'dot';
    if (config.paused) dotCls = 'dot paused';
    else if (state.shinyOnScreen) dotCls = 'dot shiny';
    else if (atCenter) dotCls = 'dot center';
    refs.dot.className = dotCls;

    refs.btnPause.textContent = config.paused ? '▶' : '⏸';
    refs.btnPause.classList.toggle('pause-on', Boolean(config.paused));

    if (poke) {
      const typesLabel = poke.types.map((t) => TYPE_LABELS_PT[t] || t).join('/');
      refs.sumPoke.textContent = `${poke.name} Nv ${poke.level}${typesLabel ? ` (${typesLabel})` : ''}`;
      const hp = poke.hpPercent ?? 100;
      refs.sumHpBar.style.width = `${Math.max(0, Math.min(100, hp))}%`;
      refs.sumHpBar.classList.toggle('low', hp < 40);
    } else {
      refs.sumPoke.textContent = 'Aguardando login...';
      refs.sumHpBar.style.width = '0%';
    }

    if (hunt) {
      refs.sumLoc.textContent = `${hunt.targetName} · Nv ${hunt.targetLevel}`;
      refs.sumLoc.className = 'sum-val';
    } else if (atCenter) {
      refs.sumLoc.textContent = '🏥 Centro Pokémon';
      refs.sumLoc.className = 'sum-val center-tag';
    } else {
      refs.sumLoc.textContent = 'Fora de hunt';
      refs.sumLoc.className = 'sum-val';
    }

    refs.sumXph.textContent = metrics.xpPerHour > 0 ? formatCompactPt(metrics.xpPerHour) : '—';
    refs.sumKpm.textContent = metrics.killsPerMin > 0 ? String(metrics.killsPerMin) : '—';
    const capMetrics = computeCaptureRateMetrics(state.captureTracker);
    const liveCapRate = capMetrics.capturesPerHour > 0 ? capMetrics.capturesPerHour : metrics.capturesPerHour;
    if (refs.sumCph) {
      refs.sumCph.textContent = formatRatePerHour(liveCapRate);
    }

    if (config.capture.targetModeEnabled && config.capture.targetSpecies.trim()) {
      refs.sumTargetRow.style.display = 'flex';
      const rankSuffix = config.capture.targetMinRank && config.capture.targetMinRank !== 'any'
        ? ` ≥${config.capture.targetMinRank}`
        : '';
      refs.sumTarget.textContent = `${config.capture.targetSpecies.trim()}${rankSuffix} (${config.capture.targetCapturedCount}/${config.capture.targetGoalCount})`;
    } else {
      refs.sumTargetRow.style.display = 'none';
    }

    refs.foot.textContent = state.lastNote || 'Monitorando interface do jogo';
  }

  function render() {
    if (!shadow) return;
    renderSummaryOnly();

    const q = (sel) => shadow.querySelector(sel);
    refs.panel.classList.toggle('min', Boolean(config.hud.minimized));
    refs.btnMin.textContent = config.hud.minimized ? '+' : '−';

    shadow.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === config.hud.tab));
    shadow.querySelectorAll('.pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === config.hud.tab));

    // Sync toggles & inputs (avoid overwriting focused inputs)
    const setVal = (sel, val) => {
      const el = q(sel);
      if (el && shadow.activeElement !== el) el.value = String(val ?? '');
    };

    // Aba 1
    setToggleVisual('#tog-center-rec', config.centerRecovery.enabled);
    setToggleVisual('#tog-center-fallback', config.centerRecovery.smartFallbackOnWipes);
    setVal('#inp-center-wait', config.centerRecovery.idleWaitSec);
    setVal('#inp-center-wipes', config.centerRecovery.maxWipes);
    q('#lbl-wipes').textContent = `${state.stats.centerReturns} retorno(s)`;
    const bridgeLbl = q('#lbl-bridge-status');
    if (bridgeLbl) {
      if (state.bridge?.socketReady) {
        bridgeLbl.textContent = '✓ Conectada';
        bridgeLbl.style.color = '#86efac';
      } else {
        bridgeLbl.textContent = '⚠️ Dê F5 no jogo (1x)';
        bridgeLbl.style.color = '#fcd34d';
      }
    }

    const recBtn = q('#btn-recover-now');
    if (recBtn) {
      const qState = state.bridge?.queue;
      const atCenter = Boolean(state.bridge?.noCentro) || dom.isAtPokemonCenter() || dom.isTeamAllDead();
      if (qState?.active) {
        recBtn.classList.add('warn');
        if (qState.stage === 'waiting_combat') {
          const secTxt = qState.combatLeftMs > 0 ? ` (${(qState.combatLeftMs / 1000).toFixed(1)}s)` : '...';
          const actionLbl =
            qState.mode === 'switch_hunt'
              ? 'trocar rota'
              : qState.mode === 'team_ops_and_return'
              ? 'trocar equipe'
              : 'sair de combate';
          recBtn.textContent = `⏳ Na fila: ${actionLbl}${secTxt} · Cancelar`;
        } else if (qState.stage === 'going_center') {
          recBtn.textContent =
            qState.mode === 'team_ops_and_return'
              ? '🏥 Indo ao Centro trocar equipe... (Cancelar)'
              : '🏥 Indo ao Centro... (Cancelar)';
        } else if (qState.stage === 'swapping_team') {
          recBtn.textContent = '⬆️ Trocando Pokémon do Box na Equipe...';
        } else {
          recBtn.textContent =
            qState.mode === 'switch_hunt'
              ? '🚀 Entrando na rota...'
              : qState.mode === 'team_ops_and_return'
              ? '🚀 Voltando à hunt com equipe nova...'
              : '✨ Curando e voltando à hunt...';
        }
      } else {
        recBtn.classList.remove('warn');
        recBtn.textContent = atCenter
          ? '⚡ Curar e Voltar p/ Hunt Agora'
          : '🏥 Ir ao Centro, Curar e Voltar';
      }
    }

    const dayType = dom.getSeasonalDayType();
    q('#lbl-day-type').textContent = `Dia: ${dayType ? TYPE_LABELS_PT[dayType] || dayType : '—'}`;
    setVal('#sel-focus-mode', config.grind.focusMode);
    setVal('#inp-lv-margin', config.grind.maxLevelAbovePoke);
    q('#lbl-step-val').textContent = String(config.grind.levelStep || 5);
    setToggleVisual('#tog-type-adv', config.grind.preferTypeAdvantage);
    setToggleVisual('#tog-auto-adv', config.grind.autoAdvanceOnLevel);

    // Dropdown de Seleção Manual + Top 3 Recomendações Elementais
    const recBox = q('#rec-hunts-box');
    const manualSel = q('#sel-manual-hunt');
    const poke = dom.getActivePokemon();
    const trainerLv = dom.getTrainerInfo()?.level ?? poke?.level ?? 1;
    const huntsList = state.bridge?.hunts || [];

    if (manualSel && shadow.activeElement !== manualSel) {
      const sig = `${trainerLv}|${poke?.name || ''}|${(poke?.types || []).join(',')}|${huntsList.length}|${getSpeciesCatalogSize()}|${state.bridge.huntSlug || ''}`;
      if (sig !== lastManualHuntSig) {
        lastManualHuntSig = sig;
        if (huntsList.length === 0) {
          manualSel.innerHTML = '<option value="">Dê F5 (1x) para carregar rotas</option>';
        } else {
          const allUnlocked = rankHuntsForPokemon(huntsList, poke || { level: trainerLv, types: [] }, {
            trainerLevel: trainerLv,
            unlockedSlugs: state.bridge.huntsLiberadas,
            maxLevel: trainerLv,
            focusMode: config.grind.focusMode,
            preferTypeAdvantage: config.grind.preferTypeAdvantage,
          }).sort((a, b) => b.nivel - a.nivel || b.offMult - a.offMult || a.nome.localeCompare(b.nome));

          const prevVal = manualSel.value || state.bridge.huntSlug || '';
          manualSel.innerHTML = allUnlocked
            .map((h) => {
              const typesTxt = h.defenderTypes.map((t) => TYPE_LABELS_PT[t] || t).join('/');
              const multTxt = `${h.offMult}×`;
              const selected = h.slug === prevVal ? ' selected' : '';
              return `<option value="${escapeHtml(h.slug)}"${selected}>Nv ${h.nivel} · ${escapeHtml(h.nome)} (${multTxt}${typesTxt ? ` · ${escapeHtml(typesTxt)}` : ''})</option>`;
            })
            .join('');
        }
      }
    }

    if (recBox) {
      if (!poke || huntsList.length === 0) {
        recBox.innerHTML = '<div class="ev">Dê F5 (1x) ou entre em jogo para ver o Top 3 elemental.</div>';
      } else {
        const margin = config.grind.focusMode === 'seguro' ? 0 : config.grind.maxLevelAbovePoke;
        const maxLv = Math.max(1, Math.min(trainerLv, poke.level + margin));
        const top3 = rankHuntsForPokemon(huntsList, poke, {
          trainerLevel: trainerLv,
          unlockedSlugs: state.bridge.huntsLiberadas,
          maxLevel: maxLv,
          focusMode: config.grind.focusMode,
          preferTypeAdvantage: config.grind.preferTypeAdvantage,
        }).slice(0, 3);

        if (top3.length === 0) {
          recBox.innerHTML = '<div class="ev">Nenhuma rota liberada encontrada para este nível.</div>';
        } else {
          recBox.innerHTML = top3
            .map((h, idx) => {
              const multCls = h.offMult >= 2 ? 'mult-good' : h.offMult < 1 ? 'mult-bad' : 'mult-ok';
              const defLabel = h.defenderTypes.map((t) => TYPE_LABELS_PT[t] || t).join('/');
              const isHere = state.bridge.huntSlug === h.slug && !state.bridge.noCentro;
              return `
                <div class="rec-item">
                  <div class="rec-info">
                    <span class="rec-name">#${idx + 1} ${escapeHtml(h.nome)} (Nv ${h.nivel})</span>
                    <span class="rec-sub"><span class="${multCls}">${h.offMult}× dano</span>${defLabel ? ` · ${escapeHtml(defLabel)}` : ''}</span>
                  </div>
                  <button class="btn sm ${isHere ? 'success' : 'primary'}" data-rec-slug="${escapeHtml(h.slug)}" data-rec-label="${escapeHtml(h.nome)} (Nv ${h.nivel})">${isHere ? 'Aqui' : 'Ir'}</button>
                </div>`;
            })
            .join('');
        }
      }
    }

    // Aba 2
    const capRate = computeCaptureRateMetrics(state.captureTracker);
    const capElapsedEl = q('#lbl-cap-elapsed');
    if (capElapsedEl) capElapsedEl.textContent = formatDurationShort(capRate.elapsedSec);
    const capSessEl = q('#cap-rate-session');
    if (capSessEl) capSessEl.textContent = formatRatePerHour(capRate.capturesPerHour);
    const cap10mEl = q('#cap-rate-10m');
    if (cap10mEl) cap10mEl.textContent = formatRatePerHour(capRate.recentCapturesPerHour);
    const capTotEl = q('#cap-total-1h');
    if (capTotEl) capTotEl.textContent = `${capRate.totalCaptures} (${capRate.last60mCaptures}/1h)`;
    const capEffEl = q('#cap-efficiency');
    if (capEffEl) {
      capEffEl.textContent =
        capRate.catchRatePct != null
          ? `${capRate.catchRatePct}% (${capRate.totalCaptures}/${capRate.ballsThrown})`
          : '—';
    }

    setToggleVisual('#tog-target-mode', config.capture.targetModeEnabled);
    const targetSel = q('#sel-target-species');
    if (targetSel && shadow.activeElement !== targetSel) {
      const curTarget = String(config.capture.targetSpecies || '').trim();
      const tSig = `${trainerLv}|${huntsList.length}|${(state.bridge.huntsLiberadas || []).length}|${curTarget}`;
      if (tSig !== lastTargetSpeciesSig) {
        lastTargetSpeciesSig = tSig;
        const speciesOpts = listCatchableTargetSpecies(huntsList, {
          trainerLevel: trainerLv,
          unlockedSlugs: state.bridge.huntsLiberadas,
        });
        if (speciesOpts.length === 0) {
          targetSel.innerHTML = curTarget
            ? `<option value="${escapeHtml(curTarget)}" selected>${escapeHtml(curTarget)}</option>`
            : '<option value="">Dê F5 (1x) para carregar Pokémon</option>';
        } else {
          const hasCur = curTarget && speciesOpts.some((s) => s.name.toLowerCase() === curTarget.toLowerCase());
          const extraCurOpt =
            curTarget && !hasCur
              ? `<option value="${escapeHtml(curTarget)}" selected>${escapeHtml(curTarget)} (atual)</option>`
              : '';
          targetSel.innerHTML =
            '<option value="">— Escolha um Pokémon —</option>' +
            extraCurOpt +
            speciesOpts
              .map((s) => {
                const selected = curTarget && s.name.toLowerCase() === curTarget.toLowerCase() ? ' selected' : '';
                return `<option value="${escapeHtml(s.name)}"${selected}>${escapeHtml(s.name)} — ${escapeHtml(s.bestHuntName)} (Nv ${s.bestHuntLevel})</option>`;
              })
              .join('');
        }
      }
    }
    setVal('#inp-target-goal', config.capture.targetGoalCount);
    setVal('#sel-target-min-rank', config.capture.targetMinRank || 'any');
    q('#lbl-target-prog').textContent = `${config.capture.targetCapturedCount} / ${config.capture.targetGoalCount}`;
    setToggleVisual('#tog-target-only', config.capture.targetOnlyCatch);
    setVal('#sel-target-complete', config.capture.targetOnComplete);
    setToggleVisual('#tog-auto-catch', config.capture.autoCatchEnabled);
    setToggleVisual('#tog-shiny-guard', config.capture.shinyGuard);
    setVal('#sel-ball-pref', config.capture.ballPref);
    q('#lbl-catches').textContent = `${state.stats.captures} captura(s)`;

    setToggleVisual('#tog-autobuy-balls', config.capture.autoBuyEnabled);
    setVal('#sel-autobuy-ball', config.capture.autoBuyBall || 'pref');
    setVal('#inp-autobuy-min', config.capture.autoBuyMinStock ?? 50);
    setVal('#inp-autobuy-target', config.capture.autoBuyTargetStock ?? 200);
    setVal('#inp-autobuy-reserve', config.capture.autoBuyMinGoldReserve ?? 0);
    const autoBuyInfo = resolveAutoBuyBallChoice(ctx);
    const autoBuyStockEl = q('#lbl-autobuy-stock');
    if (autoBuyStockEl) {
      const stkTxt = autoBuyInfo.currentStock != null ? formatCompactPt(autoBuyInfo.currentStock) : '—';
      autoBuyStockEl.textContent = `${autoBuyInfo.label}: ${stkTxt}`;
    }
    const capHistBox = q('#cap-hist-box');
    if (capHistBox) {
      const hist = state.captureHistory || [];
      if (hist.length === 0) {
        capHistBox.innerHTML = '<div class="ev">Nenhuma captura registrada nesta sessão ainda.</div>';
      } else {
        capHistBox.innerHTML = hist
          .slice(0, 20)
          .map((item) => {
            const diag = item.pokemon ? diagnosePokemon(item.pokemon) : null;
            const r = diag?.rated || null;
            const rankBadge = r && r.rank !== '?'
              ? `<span class="rank-badge ${escapeHtml(r.tierClass)}">${escapeHtml(r.rank)}</span>`
              : '';
            const tagBadge = diag
              ? `<span class="cap-tag ${escapeHtml(diag.tagClass)}">${escapeHtml(diag.tagText)}</span>`
              : '';
            const statsParts = [];
            if (r?.nota != null) statsParts.push(`Nota ${r.nota.toFixed(2).replace('.', ',')}`);
            if (r?.potencia != null) statsParts.push(`P${r.potencia}`);
            if (r?.qualidade != null) statsParts.push(`Q ${r.qualidade.toFixed(2).replace('.', ',')}`);
            if (r?.ivPct != null) statsParts.push(`IV ${r.ivPct}%`);
            const cmpBtn =
              item.pokemon?.id != null
                ? `<button class="btn sm" data-cmp-cap-id="${escapeHtml(item.pokemon.id)}" title="Comparar com seu Pokémon ativo">⚖️</button>`
                : '';
            return `
              <div class="cap-item">
                <div class="cap-left">
                  <div class="cap-top">
                    <span style="color:#64748b;font-size:10px">[${escapeHtml(item.time)}]</span>
                    <b>${item.shiny ? '✨ ' : ''}${escapeHtml(item.species)}</b>
                    <span style="color:#94a3b8">Nv ${item.level}</span>
                    ${rankBadge}
                    ${tagBadge}
                  </div>
                  <div class="cap-sub">${escapeHtml(statsParts.join(' · ') || 'Capturado')}${diag?.headline ? ` — ${escapeHtml(diag.headline)}` : ''}</div>
                </div>
                ${cmpBtn}
              </div>`;
          })
          .join('');
      }
    }

    // Aba 3: Equipe com Rank de IV / Nota / Comparação com Box
    const team = dom.getTeamPokemons();
    const bridgeTeam = state.bridge?.teamDetails || [];
    const boxBestMap = state.bridge?.boxBestBySpecies || {};
    q('#lbl-team-count').textContent = `${team.length} no time`;
    const teamBox = q('#team-list-box');
    if (team.length === 0) {
      teamBox.innerHTML = '<div class="ev">Nenhum Pokémon visível na barra lateral.</div>';
    } else {
      teamBox.innerHTML = team
        .map((p, i) => {
          const detail =
            bridgeTeam.find((b) => String(b.id) === String(p.id)) ||
            bridgeTeam[i] ||
            null;
          const rated = detail ? ratePokemonStats(detail) : null;
          const boxTip =
            detail && detail.speciesId != null
              ? compareWithBoxBest(detail, boxBestMap[String(detail.speciesId)])
              : null;

          const badgeHtml = rated
            ? `<span class="rank-badge ${escapeHtml(rated.tierClass)}" title="${escapeHtml(rated.verdict)}">Rank ${escapeHtml(rated.rank)}</span>`
            : '';

          const metaParts = [];
          if (rated?.ivTotal != null) metaParts.push(`IV ${rated.ivTotal}/186 (${rated.ivPct}%)`);
          if (rated?.potencia != null) metaParts.push(`P${rated.potencia}`);
          if (rated?.qualidade != null) metaParts.push(`Q ${rated.qualidade.toFixed(2).replace('.', ',')}`);
          if (rated?.nota != null) metaParts.push(`Nota ${rated.nota.toFixed(2).replace('.', ',')}`);

          const ivsLine = rated?.breakdown
            ? `<div class="team-ivs">HP ${rated.breakdown.hp} · Atk ${rated.breakdown.atk} · Def ${rated.breakdown.def} · SpA ${rated.breakdown.spAtk} · SpD ${rated.breakdown.spDef} · Spe ${rated.breakdown.speed}</div>`
            : '';

          const metaLine = metaParts.length
            ? `<div class="team-meta">${escapeHtml(metaParts.join(' · '))}</div>`
            : '<div class="team-meta">Dê F5 (1x) para ler IVs e calcular Rank</div>';

          const diag = detail ? diagnosePokemon(detail) : null;
          const verdictLine = diag?.headline
            ? `<div class="team-verdict">${escapeHtml(diag.headline)}</div>`
            : rated?.score != null
            ? `<div class="team-verdict">${escapeHtml(rated.verdict)}</div>`
            : '';
          const boxLine = boxTip ? `<div class="team-box-tip">${escapeHtml(boxTip.text)}</div>` : '';

          return `
          <div class="team-item ${p.isActive ? 'active' : ''}" data-poke-idx="${i}">
            <div class="team-top">
              <span class="team-left">${p.isActive ? '⚔️ ' : ''}${escapeHtml(p.name)} <b>Nv ${p.level}</b> ${badgeHtml}</span>
              <span class="team-hp ${p.hpPercent < 40 ? 'low' : ''}">${p.hpPercent}% HP</span>
            </div>
            ${metaLine}
            ${ivsLine}
            ${verdictLine}
            ${boxLine}
          </div>`;
        })
        .join('');
    }
    setVal('#sel-team-mode', config.team.rotationMode);
    setVal('#inp-team-cap', config.team.targetLevelCap);
    setVal('#inp-rescue-hp', config.team.rescueHpPct);
    setToggleVisual('#tog-heal-allies', config.team.healWhenAlliesDead);
    setVal('#sel-heal-allies-mode', config.team.healAlliesMode || 'only_strongest_alive');
    setToggleVisual('#tog-auto-evolve', config.team.autoEvolve);
    setToggleVisual('#tog-auto-box-up', config.team.autoUpgradeFromBox);
    setToggleVisual('#tog-auto-dup', config.team.autoStoreDuplicates);
    setVal('#sel-dup-criterion', config.team.duplicateCriterion || 'rank');
    setVal('#sel-dup-scope', config.team.duplicateScope || 'team');
    setToggleVisual('#tog-dup-shiny', config.team.duplicateProtectShiny !== false);
    const dupCount = getPendingDuplicateCount(ctx);
    const upCount = getPendingBoxUpgradeCount(ctx);
    const dupSummary = [];
    if (upCount > 0) dupSummary.push(`${upCount} ⬆️ Box`);
    dupSummary.push(dupCount === 1 ? '1 repetido' : `${dupCount} repetidos`);
    q('#lbl-dup-count').textContent = dupSummary.join(' · ');

    // Card: Limpeza da Box (Vender Fracos)
    setToggleVisual('#tog-auto-clean', config.team.autoCleanBox);
    setVal('#sel-clean-rank', config.team.cleanBelowRank || 'A');
    setToggleVisual('#tog-clean-p4', config.team.cleanProtectPotencia4 !== false);
    setToggleVisual('#tog-clean-keep1', config.team.cleanKeepOnePerSpecies !== false);
    const cleanPreview = getBoxCleanupPreview(ctx);
    const sellCount = cleanPreview.toSell.length;
    const minKeepRk = config.team.cleanBelowRank || 'A';
    q('#lbl-clean-count').textContent = `${sellCount} p/ vender`;
    const cleanPreviewEl = q('#lbl-clean-preview');
    if (cleanPreviewEl) {
      if (!state.bridge?.hasState) {
        cleanPreviewEl.textContent = 'Aguardando sincronização do Depósito...';
      } else {
        const keepSpTxt =
          cleanPreview.keptSpeciesGuardCount > 0
            ? ` · ${cleanPreview.keptSpeciesGuardCount} mantido(s) (único da espécie)`
            : '';
        cleanPreviewEl.textContent = `${sellCount} abaixo de Rank ${minKeepRk} p/ vender · ${cleanPreview.keptByRankCount} mantido(s) por Rank · ${cleanPreview.protectedCount} protegido(s)${keepSpTxt}`;
      }
    }
    const cleanBtn = q('#btn-run-clean');
    if (cleanBtn) {
      if (cleanConfirmUntil && Date.now() < cleanConfirmUntil && sellCount > 0) {
        cleanBtn.textContent = `⚠️ Confirmar venda de ${Math.min(sellCount, 40)} Pokémon? (Clique de novo)`;
      } else {
        cleanConfirmUntil = 0;
        cleanBtn.textContent =
          sellCount > 0
            ? `🧹 Vender ${Math.min(sellCount, 40)} Elegível(is) Agora`
            : '🧹 Vender Elegíveis Agora';
      }
    }

    // Card: Exportar Pokémons (Com Filtro)
    const expSel = q('#sel-export-species');
    if (expSel && shadow.activeElement !== expSel) {
      const ownedSp = getOwnedSpeciesOptions(ctx);
      const spSig = `${ownedSp.length}|${ownedSp.map((s) => `${s.name}:${s.count}`).join(',')}|${exportFilters.speciesQuery}|${exportFilters.speciesList.join(',')}`;
      if (spSig !== lastExportSpeciesSig) {
        lastExportSpeciesSig = spSig;
        const placeholder =
          exportFilters.speciesList.length > 0
            ? '— Adicionar outra espécie —'
            : '— Todas as espécies —';
        expSel.innerHTML =
          `<option value="">${placeholder}</option>` +
          ownedSp
            .map((s) => {
              const selected =
                exportFilters.speciesQuery &&
                s.name.toLowerCase() === exportFilters.speciesQuery.toLowerCase()
                  ? ' selected'
                  : '';
              return `<option value="${escapeHtml(s.name)}"${selected}>${escapeHtml(s.name)} (${s.count})</option>`;
            })
            .join('');
      }
    }
    const chipsBox = q('#export-species-chips');
    if (chipsBox) {
      if (exportFilters.speciesList.length === 0) {
        chipsBox.style.display = 'none';
        chipsBox.innerHTML = '';
      } else {
        chipsBox.style.display = 'flex';
        chipsBox.innerHTML = exportFilters.speciesList
          .map(
            (sp, i) =>
              `<span class="exp-chip">${escapeHtml(sp)} <button type="button" data-rm-exp-sp="${i}" title="Remover">×</button></span>`
          )
          .join('');
      }
    }
    setVal('#sel-export-loc', exportFilters.location);
    setVal('#sel-export-rank', exportFilters.minRank);
    setToggleVisual('#tog-export-shiny', exportFilters.onlyShiny);
    const expCountEl = q('#lbl-export-count');
    if (expCountEl) {
      const expCount = getFilteredExportItems(ctx, exportFilters).length;
      expCountEl.textContent = `${expCount} Pokémon`;
    }

    // Dropdowns do Comparador de Pokémons (A vs B)
    const selCmpA = q('#sel-cmp-a');
    const selCmpB = q('#sel-cmp-b');
    if (selCmpA && selCmpB && shadow.activeElement !== selCmpA && shadow.activeElement !== selCmpB) {
      const metaKeys = Object.keys(state.bridge?.pokemonMeta || {});
      const cSig = `${metaKeys.length}|${compareIdA}|${compareIdB}|${state.bridge?.activeId ?? ''}`;
      if (cSig !== lastCompareSig) {
        lastCompareSig = cSig;
        const allList = buildAllCompareList();
        if (allList.length === 0) {
          selCmpA.innerHTML = '<option value="">Dê F5 (1x) p/ carregar</option>';
          selCmpB.innerHTML = '<option value="">Dê F5 (1x) p/ carregar</option>';
        } else {
          const buildOpts = (selectedId) =>
            '<option value="">— Selecione —</option>' +
            allList
              .map((p) => {
                const tag = p.slot != null ? 'Time' : p.naColecao ? 'Col' : 'Box';
                const shiny = p.shiny ? '✨' : '';
                const rk = p._rated?.rank && p._rated.rank !== '?' ? ` · ${p._rated.rank}` : '';
                const sel = String(p.id) === String(selectedId) ? ' selected' : '';
                return `<option value="${escapeHtml(p.id)}"${sel}>[${tag}] ${shiny}${escapeHtml(p.nome)} Nv ${p.level}${rk}</option>`;
              })
              .join('');
          selCmpA.innerHTML = buildOpts(compareIdA);
          selCmpB.innerHTML = buildOpts(compareIdB);
        }
        renderCompareResult();
      }
    }

    // Aba 4
    setToggleVisual('#tog-daily-pass', config.extras.autoDailyPass);
    setToggleVisual('#tog-free-prey', config.extras.autoFreePrey);
    setToggleVisual('#tog-eco-mode', config.extras.ecoMode);
    setToggleVisual('#tog-inline-badges', config.extras.showInlineBadges !== false);
    setVal('#inp-manual-queue', config.extras.manualQueueText);

    const evBox = q('#events-box');
    if (state.events.length === 0) {
      evBox.innerHTML = '<div class="ev">Nenhum evento registrado ainda.</div>';
    } else {
      evBox.innerHTML = state.events
        .slice(0, 25)
        .map((ev) => `<div class="ev ${escapeHtml(ev.tone)}">[${escapeHtml(ev.time)}] ${escapeHtml(ev.text)}</div>`)
        .join('');
    }
  }

  function mount() {
    doc.getElementById(HUD_HOST_ID)?.remove();
    hostEl = doc.createElement('div');
    hostEl.id = HUD_HOST_ID;
    hostEl.style.left = `${Math.max(4, config.hud.left)}px`;
    hostEl.style.top = `${Math.max(4, config.hud.top)}px`;

    shadow = hostEl.attachShadow({ mode: 'open' });
    shadow.innerHTML = buildTemplate();
    doc.body.appendChild(hostEl);

    panelEl = shadow.querySelector('#pih-panel');
    bindEvents();
    applyEcoMode(doc, config.extras.ecoMode);
    render();
  }

  function resetPosition() {
    config.hud.left = 16;
    config.hud.top = 64;
    config.hud.minimized = false;
    ctx.saveConfig();
    if (hostEl) {
      hostEl.style.left = '16px';
      hostEl.style.top = '64px';
    }
    render();
  }

  function unmount() {
    hostEl?.remove();
    hostEl = null;
    shadow = null;
    panelEl = null;
  }

  return { mount, render, resetPosition, unmount };
}
