// ==UserScript==
// @name         PokeIdle Companion — Grind & QoL
// @namespace    https://pokeidle.io/
// @version      1.22.1
// @description  Cura automática no Centro Pokémon, retorno à hunt, otimizador de XP, captura por alvo e treino de equipe para pokeidle.io
// @match        https://pokeidle.io/app*
// @match        https://www.pokeidle.io/app*
// @run-at       document-start
// @grant        none
// ==/UserScript==

/**
 * Ponte leve no contexto MAIN da página (sem gravação de logs, sem requisições externas).
 * Gerencia detecção de `noCentro`, trava de combate (`centroLivreEm`), fila inteligente de ida ao Centro
 * ("aguardar sair de combate -> centro.ir -> centro.curar -> hunt.select") e comandos da Enfermeira.
 */
(() => {
  'use strict';
  if (window.top !== window || window.__pihPageBridgeActive) return;
  window.__pihPageBridgeActive = true;
  if (document.documentElement) {
    document.documentElement.dataset.pihBridge = '1';
  }

  let activeWs = null;
  let huntsCatalog = [];
  let serverOffsetMs = 0;
  let combatFreeAtLocalMs = 0;
  let officialRaterFn = null;
  let officialRaterLoading = false;
  let pokemonsMetaDirty = true;
  let lastServerError = '';
  let learnedFleeFrame = null;

  const ensureOfficialRater = () => {
    if (officialRaterFn || officialRaterLoading) return;
    officialRaterLoading = true;
    (async () => {
      try {
        const toUrl = (p) => new URL(p, location.origin).href;
        const [notaMod, linMod] = await Promise.all([
          import(toUrl('/shared/nota-pokemon.mjs')),
          import(toUrl('/shared/linhagem-nota.mjs')),
        ]);
        const readJson = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        const parts = await Promise.all(
          ['/assets/creatures.json', '/assets/creatures-novos.json'].map(readJson)
        );
        const list = parts.flatMap((p) => p?.creatures ?? []);
        if (!list.length) return;
        const byId = new Map(list.map((c) => [Number(c.pokeId), c]));
        const byName = new Map(list.map((c) => [String(c.name || '').toLowerCase(), c]));
        if (typeof linMod?.anotarLinhagemDaNota === 'function') {
          linMod.anotarLinhagemDaNota(list, (id) => byId.get(Number(id)));
        }
        if (typeof notaMod?.notaDePokemon === 'function') {
          officialRaterFn = (pk) => {
            if (typeof pk.nota === 'number' && Number.isFinite(pk.nota)) return pk.nota;
            const esp = byId.get(Number(pk.speciesId)) || byName.get(String(pk.nome || '').toLowerCase());
            if (!esp) return null;
            try {
              const n = notaMod.notaDePokemon(pk, esp);
              return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
            } catch {
              return null;
            }
          };
          pokemonsMetaDirty = true;
          emitState(false);
        }
      } catch {
        // Fallback automático para cálculo por IV/Qualidade/Potência no pokemon-rater.js
      }
    })();
  };

  const compactPoke = (p) => {
    const nota =
      typeof p.nota === 'number' && Number.isFinite(p.nota)
        ? p.nota
        : officialRaterFn
        ? officialRaterFn(p)
        : null;
    const naColecao = Boolean(
      p.naColecao || p.colecao || p.travado || gameState.lockedIds.has(String(p.id))
    );
    return {
      id: p.id,
      speciesId: p.speciesId ?? null,
      nome: p.nome || '',
      level: Number(p.level) || 1,
      slot: p.slot ?? null,
      shiny: Boolean(p.shiny),
      hp: p.hp != null ? Number(p.hp) : null,
      maxHp: p.maxHp != null ? Number(p.maxHp) : null,
      potencia: p.potencia != null ? Number(p.potencia) : null,
      iv: p.iv != null ? Number(p.iv) : null,
      ivs: p.ivs && typeof p.ivs === 'object' ? p.ivs : null,
      qualidade: p.qualidade ?? p.quality ?? null,
      nota,
      naColecao,
      anunciado: Boolean(p.anunciado),
      ehTeste: Boolean(p.ehTeste),
    };
  };

  const buildTeamAndBoxBest = () => {
    const all = [...gameState.pokemons.values()];
    const teamRaw = all
      .filter((p) => p && p.slot != null)
      .sort((a, b) => Number(a.slot) - Number(b.slot));
    const teamDetails = teamRaw.map(compactPoke);

    const collectionDetails = [];
    const teamSpeciesIds = new Set(teamDetails.map((p) => p.speciesId).filter((id) => id != null));
    const boxBestBySpecies = {};
    const boxBestByMetric = new Map();

    for (const p of all) {
      if (!p || p.slot != null) continue;
      const inCollection = Boolean(
        p.naColecao || p.colecao || p.travado || gameState.lockedIds.has(String(p.id))
      );
      const isTeamSpecies = teamSpeciesIds.size > 0 && teamSpeciesIds.has(p.speciesId);
      if (!inCollection && !isTeamSpecies) continue;

      const c = compactPoke(p);
      if (inCollection) {
        collectionDetails.push(c);
      }
      if (isTeamSpecies && !c.anunciado && !c.ehTeste) {
        const key = String(p.speciesId);
        const cur = boxBestBySpecies[key];
        const rankMetric = (x) => (x.nota != null ? x.nota * 100 : Number(x.iv || 0));
        if (!cur || rankMetric(c) > rankMetric(cur)) {
          boxBestBySpecies[key] = c;
        }
        // Guarda o melhor candidato do Box por espécie em cada critério (rank, iv, level, potencia)
        const metricPickers = [
          ['rank', rankMetric(c)],
          ['iv', Number(c.iv || 0)],
          ['level', Number(c.level || 1)],
          ['potencia', Number(c.potencia || 1) * 1000 + rankMetric(c)],
        ];
        for (const [mName, val] of metricPickers) {
          const mk = `${key}:${mName}`;
          const prev = boxBestByMetric.get(mk);
          if (!prev || val > prev.val) {
            boxBestByMetric.set(mk, { val, poke: c });
          }
        }
      }
    }

    const boxCandidatesMap = new Map();
    for (const entry of boxBestByMetric.values()) {
      boxCandidatesMap.set(String(entry.poke.id), entry.poke);
    }
    const boxSameSpeciesCandidates = [...boxCandidatesMap.values()];

    return { teamDetails, collectionDetails, boxBestBySpecies, boxSameSpeciesCandidates };
  };

  // Fila ativa: { mode: 'heal_and_return' | 'go_center_only', stage: 'waiting_combat' | 'going_center' | 'healing' | 'returning', returnSlug, startedAt, lastSendAt, healedAt }
  let queue = null;
  let queueTimer = null;

  const gameState = {
    hasState: false,
    level: null,
    huntSlug: null,
    lastActiveHuntSlug: null,
    noCentro: false,
    inSpecial: false,
    centroLivreEm: 0,
    activeId: null,
    huntsLiberadas: [],
    lockedIds: new Set(),
    captureBoost: 1,
    pokemons: new Map(),
    balls: {},
    ballCatalog: [],
    gold: null,
    fieldMobs: new Map(),
  };

  const isGameWsUrl = (rawUrl) => {
    try {
      if (!rawUrl) return false;
      const u = new URL(String(rawUrl), location.href);
      return u.host === location.host || /pokeidle\.io$/i.test(u.hostname);
    } catch {
      return false;
    }
  };

  const computeTeamHpSummary = () => {
    const all = [...gameState.pokemons.values()];
    const slotted = all.filter((p) => p && p.slot != null);
    const active = gameState.activeId != null ? gameState.pokemons.get(gameState.activeId) : null;
    const team = slotted.length > 0 ? slotted : active ? [active] : [];
    if (team.length === 0) return { teamCount: 0, allDead: false, needsHeal: false };
    const allDead = team.every((p) => p.hp != null && Number(p.hp) <= 0);
    const needsHeal = team.some((p) => p.hp != null && Number(p.hp) < Number(p.maxHp ?? 1));
    return { teamCount: team.length, allDead, needsHeal };
  };

  const emitToContent = (eventName, payload) => {
    try {
      document.dispatchEvent(new CustomEvent(eventName, { detail: JSON.stringify(payload) }));
    } catch {
      // ignore serialization issues
    }
  };

  const getQueueSnapshot = () => {
    if (!queue) return null;
    const now = Date.now();
    return {
      active: true,
      mode: queue.mode,
      stage: queue.stage,
      returnSlug: queue.returnSlug || null,
      label: queue.label || null,
      combatLeftMs: Math.max(0, Math.round(combatFreeAtLocalMs - now)),
    };
  };

  const buildAllPokemonMeta = () => {
    const out = {};
    for (const p of gameState.pokemons.values()) {
      if (!p || p.id == null) continue;
      const nota =
        typeof p.nota === 'number' && Number.isFinite(p.nota)
          ? p.nota
          : officialRaterFn
          ? officialRaterFn(p)
          : null;
      const ivsArr =
        p.ivs && typeof p.ivs === 'object'
          ? [
              Number(p.ivs.hp ?? 0),
              Number(p.ivs.atk ?? 0),
              Number(p.ivs.def ?? 0),
              Number(p.ivs.spAtk ?? p.ivs.spa ?? 0),
              Number(p.ivs.spDef ?? p.ivs.spd ?? 0),
              Number(p.ivs.speed ?? p.ivs.spe ?? 0),
            ]
          : null;
      const inCol = Boolean(
        p.naColecao || p.colecao || p.travado || gameState.lockedIds.has(String(p.id))
      );
      const hasRefino =
        p.refino &&
        typeof p.refino === 'object' &&
        Object.values(p.refino).some((v) => Number(v) > 0);
      let flags = 0;
      if (p.anunciado) flags |= 1;
      if (p.ehTeste) flags |= 2;
      if (p.starter === true) flags |= 4;
      if (Number(p.heldItemId) > 0) flags |= 8;
      if (p.mega || p.isMega || p.megaDeDex != null) flags |= 16;
      if (p.tmElemental || p.zmove || p.zMove || p.tmAoe || p.aoe || hasRefino) flags |= 32;
      if (
        p.lendario ||
        p.mitico ||
        p.legendary ||
        p.mythic ||
        p.rarity === 'LEGENDARY' ||
        p.rarity === 'MYTHIC'
      ) {
        flags |= 64;
      }
      out[String(p.id)] = [
        p.iv != null ? Number(p.iv) : null,
        p.potencia != null ? Number(p.potencia) : null,
        p.qualidade ?? p.quality ?? null,
        nota,
        p.shiny ? 1 : 0,
        p.nome || '',
        Number(p.level) || 1,
        p.slot != null ? Number(p.slot) : null,
        p.speciesId ?? null,
        ivsArr,
        inCol ? 1 : 0,
        flags,
      ];
    }
    return out;
  };

  const getActiveCaidos = (now = Date.now()) => {
    const out = [];
    for (const [slot, mob] of gameState.fieldMobs.entries()) {
      if (!mob || !mob.morto || mob.chefeTorre) continue;
      const resta = (mob.expiraEm || 0) - now;
      if (resta <= 0) {
        gameState.fieldMobs.delete(slot);
        continue;
      }
      out.push({
        slot: mob.slot,
        nome: mob.nome || '',
        level: Number(mob.level) || 1,
        shiny: Boolean(mob.shiny),
        expiraEm: mob.expiraEm,
        resta,
      });
    }
    return out.sort((a, b) => a.resta - b.resta);
  };

  const emitState = (includeHunts = false) => {
    const hpInfo = computeTeamHpSummary();
    const { teamDetails, collectionDetails, boxBestBySpecies, boxSameSpeciesCandidates } = buildTeamAndBoxBest();
    const payload = {
      socketReady: Boolean(activeWs && activeWs.readyState === 1),
      hasState: gameState.hasState,
      level: gameState.level,
      activeId: gameState.activeId,
      huntSlug: gameState.huntSlug,
      lastActiveHuntSlug: gameState.lastActiveHuntSlug,
      noCentro: Boolean(gameState.noCentro),
      inSpecial: Boolean(gameState.inSpecial),
      centroLivreEm: combatFreeAtLocalMs,
      combatLeftMs: Math.max(0, Math.round(combatFreeAtLocalMs - Date.now())),
      huntsLiberadas: gameState.huntsLiberadas,
      captureBoost: gameState.captureBoost || 1,
      teamCount: hpInfo.teamCount,
      teamAllDead: hpInfo.allDead,
      teamNeedsHeal: hpInfo.needsHeal,
      teamDetails,
      collectionDetails,
      boxBestBySpecies,
      boxSameSpeciesCandidates,
      balls: { ...gameState.balls },
      gold: gameState.gold,
      caidos: getActiveCaidos(),
      queue: getQueueSnapshot(),
    };
    if (includeHunts && huntsCatalog.length > 0) {
      payload.hunts = huntsCatalog;
    }
    if (includeHunts && gameState.ballCatalog.length > 0) {
      payload.ballCatalog = gameState.ballCatalog;
    }
    if (includeHunts || pokemonsMetaDirty) {
      payload.pokemonMeta = buildAllPokemonMeta();
      pokemonsMetaDirty = false;
    }
    emitToContent('__pih_state', payload);
  };

  const origSend = WebSocket.prototype.send;

  const sendToGameWs = (frameObj) => {
    if (!activeWs || activeWs.readyState !== 1) return false;
    try {
      origSend.call(activeWs, JSON.stringify(frameObj));
      return true;
    } catch {
      return false;
    }
  };

  const isElemVisible = (el) => {
    if (!el || el.disabled) return false;
    try {
      const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
        return false;
      }
    } catch {
      // ignore
    }
    return true;
  };

  const findFleeButtonInDom = () => {
    try {
      if (typeof document.querySelector !== 'function') return null;
      const direct = document.querySelector(
        '#desistir-combate, button.desistir-combate, #btn-desistir, #btn-fugir, [data-acao="desistir"], [data-acao="fugir"]'
      );
      if (direct && isElemVisible(direct)) return direct;

      if (typeof document.querySelectorAll !== 'function') return null;
      const btns = document.querySelectorAll('button, [role="button"]');
      const fleeRe = /\b(desistir|fugir|sair do combate|flee)\b/i;
      for (const btn of btns) {
        if (!btn || !isElemVisible(btn)) continue;
        if (typeof btn.closest === 'function' && btn.closest('#pih-companion-root')) continue;
        const txt = String(btn.textContent || '').trim();
        const title = String(btn.getAttribute?.('title') || '').trim();
        const aria = String(btn.getAttribute?.('aria-label') || '').trim();
        if (fleeRe.test(txt) || fleeRe.test(title) || fleeRe.test(aria)) {
          return btn;
        }
      }
    } catch {
      // ignore
    }
    return null;
  };

  const confirmFleeDialog = () => {
    let attempts = 0;
    const tryClickConfirm = () => {
      attempts++;
      try {
        const simBtn =
          typeof document.querySelector === 'function'
            ? document.querySelector('#confirmar-sim')
            : null;
        if (simBtn && isElemVisible(simBtn) && typeof simBtn.click === 'function') {
          simBtn.click();
          combatFreeAtLocalMs = Math.min(combatFreeAtLocalMs, Date.now() + 220);
          return true;
        }
      } catch {
        // ignore
      }
      if (attempts < 12) {
        setTimeout(tryClickConfirm, 50);
      }
      return false;
    };
    setTimeout(tryClickConfirm, 40);
  };

  /**
   * Cessa o combate imediatamente clicando no botão nativo #desistir-combate + #confirmar-sim
   * (ou reenviando o frame WebSocket aprendido no modo Pocket).
   */
  const tryFleeCombatNow = () => {
    const btn = findFleeButtonInDom();
    if (btn && typeof btn.click === 'function') {
      try {
        btn.click();
        confirmFleeDialog();
        combatFreeAtLocalMs = Math.min(combatFreeAtLocalMs, Date.now() + 340);
        return true;
      } catch {
        // fallback abaixo
      }
    }
    if (learnedFleeFrame && sendToGameWs(learnedFleeFrame)) {
      combatFreeAtLocalMs = Math.min(combatFreeAtLocalMs, Date.now() + 240);
      return true;
    }
    return false;
  };

  const stopQueue = (eventPayload = null) => {
    queue = null;
    if (queueTimer) {
      clearInterval(queueTimer);
      queueTimer = null;
    }
    if (eventPayload) emitToContent('__pih_battle_ev', eventPayload);
    emitState(false);
  };

  const stepQueue = () => {
    if (!queue) return;
    if (!activeWs || activeWs.readyState !== 1) return;

    const now = Date.now();
    // Segurança: expira se ficar mais de 90s preso em combate ininterrupto (ex: boss longo)
    if (now - queue.startedAt > 90_000) {
      stopQueue({ kind: 'queueExpired' });
      return;
    }

    // Etapa 1: Ainda fora do Centro Pokémon
    if (!gameState.noCentro) {
      // Modo `switch_hunt`: aguarda sair de combate e troca direto para a rota escolhida
      if (queue.mode === 'switch_hunt') {
        if (gameState.huntSlug === queue.returnSlug) {
          stopQueue({ kind: 'huntSwitchDone', slug: queue.returnSlug });
          return;
        }
        if (now < combatFreeAtLocalMs) {
          if (queue.stage !== 'waiting_combat') queue.stage = 'waiting_combat';
          if (now - (queue.lastFleeTryAt || 0) >= 950) {
            queue.lastFleeTryAt = now;
            tryFleeCombatNow();
          }
          if (now - (queue.lastUiEmitAt || 0) >= 400) {
            queue.lastUiEmitAt = now;
            emitState(false);
          }
          return;
        }
        if (now - (queue.lastSendAt || 0) >= 950) {
          queue.stage = 'returning';
          queue.lastSendAt = now;
          sendToGameWs({ t: 'hunt.select', slug: String(queue.returnSlug) });
          emitState(false);
        }
        return;
      }

      // Se já curou/trocou equipe e voltou para a hunt com sucesso!
      if (queue.mode === 'team_ops_and_return' && queue.opsDoneAt > 0) {
        const doneSlug = gameState.huntSlug || queue.returnSlug || '';
        stopQueue({ kind: 'teamOpsDone', slug: doneSlug, label: queue.label || '', boxIds: queue.boxIds || [] });
        return;
      }
      if (queue.mode !== 'team_ops_and_return' && queue.healedAt > 0) {
        const doneSlug = gameState.huntSlug || queue.returnSlug || '';
        stopQueue({ kind: 'healTripDone', slug: doneSlug });
        return;
      }

      if (now < combatFreeAtLocalMs) {
        if (queue.stage !== 'waiting_combat') {
          queue.stage = 'waiting_combat';
        }
        if (now - (queue.lastFleeTryAt || 0) >= 950) {
          queue.lastFleeTryAt = now;
          tryFleeCombatNow();
        }
        // Atualiza contagem regressiva na UI a cada ~400ms
        if (now - (queue.lastUiEmitAt || 0) >= 400) {
          queue.lastUiEmitAt = now;
          emitState(false);
        }
        return;
      }

      if (now - (queue.lastSendAt || 0) >= 850) {
        queue.stage = 'going_center';
        queue.lastSendAt = now;
        sendToGameWs({ t: 'centro.ir' });
        emitState(false);
      }
      return;
    }

    // Etapa 2: Chegou no Centro Pokémon (`gameState.noCentro === true`)!
    if (queue.healedAt === 0) {
      queue.stage = 'healing';
      queue.healedAt = now;
      queue.lastSendAt = now;
      sendToGameWs({ t: 'centro.curar' });
      emitState(false);

      if (queue.mode === 'go_center_only') {
        stopQueue({ kind: 'goCenterDone' });
      }
      return;
    }

    // Etapa 2.5: Modo `team_ops_and_return` -> executa as trocas de equipe/Box no Centro Pokémon!
    if (queue.mode === 'team_ops_and_return') {
      if (now - queue.healedAt < 300) return;
      const ops = Array.isArray(queue.ops) ? queue.ops : [];
      if (queue.opIdx < ops.length) {
        const nextFrame = ops[queue.opIdx];

        // Segurança 1: se o frame exige que o Pokémon esteja na Coleção antes de mover p/ equipe, aguarda confirmação
        if (nextFrame && nextFrame._requireInCollectionId != null) {
          const reqId = nextFrame._requireInCollectionId;
          const pkInState =
            gameState.pokemons.get(reqId) ||
            gameState.pokemons.get(Number(reqId)) ||
            gameState.pokemons.get(String(reqId));
          const inCollection = Boolean(
            gameState.lockedIds.has(String(reqId)) ||
              pkInState?.naColecao ||
              pkInState?.colecao ||
              pkInState?.travado ||
              pkInState?.slot != null
          );
          if (!inCollection) {
            if (!queue.waitGuardSince) queue.waitGuardSince = now;
            if (now - queue.waitGuardSince < 1800) {
              return;
            }
            queue.waitGuardSince = 0;
            queue.opIdx++;
            emitToContent('__pih_battle_ev', {
              kind: 'teamOpsWarn',
              boxId: String(reqId),
              reason: lastServerError || 'Não foi possível mover o Pokémon do Depósito para a Coleção.',
            });
            return;
          }
          queue.waitGuardSince = 0;
        }

        // Segurança 2: se o frame exige que o Pokémon promovido já esteja confirmado na equipe pelo servidor,
        // aguarda até 1.8s pela confirmação; se não entrou no time, ABORTA a remoção do antigo!
        if (nextFrame && nextFrame._requireInTeamId != null) {
          const reqId = nextFrame._requireInTeamId;
          const pkInState =
            gameState.pokemons.get(reqId) ||
            gameState.pokemons.get(Number(reqId)) ||
            gameState.pokemons.get(String(reqId));
          const confirmedInTeam = Boolean(pkInState && pkInState.slot != null);
          if (!confirmedInTeam) {
            if (!queue.waitGuardSince) queue.waitGuardSince = now;
            if (now - queue.waitGuardSince < 1800) {
              return;
            }
            // Não confirmou entrada no time -> pula este frame para NUNCA remover o Pokémon do usuário sem substituto!
            queue.waitGuardSince = 0;
            queue.opIdx++;
            emitToContent('__pih_battle_ev', {
              kind: 'teamOpsWarn',
              boxId: String(reqId),
              reason: lastServerError || 'O Pokémon do Box não entrou no time; remoção cancelada por segurança.',
            });
            return;
          }
          queue.waitGuardSince = 0;
        }

        if (now - (queue.lastOpSentAt || 0) >= 320) {
          queue.stage = 'swapping_team';
          queue.lastOpSentAt = now;
          queue.opIdx++;
          if (nextFrame && nextFrame.t) {
            const cleanFrame = { ...nextFrame };
            delete cleanFrame._requireInTeamId;
            delete cleanFrame._requireInCollectionId;
            lastServerError = '';
            sendToGameWs(cleanFrame);
          }
          emitState(false);
        }
        return;
      }
      if (queue.opsDoneAt === 0) {
        queue.opsDoneAt = now;
        emitState(false);
        return;
      }
      if (now - queue.opsDoneAt < 360) return;

      const slug = queue.returnSlug;
      if (!slug) {
        stopQueue({ kind: 'teamOpsDone', slug: null, label: queue.label || '', boxIds: queue.boxIds || [] });
        return;
      }
      if (now < combatFreeAtLocalMs) return;
      if (queue.stage !== 'returning' || now - (queue.lastSendAt || 0) >= 1100) {
        queue.stage = 'returning';
        queue.lastSendAt = now;
        sendToGameWs({ t: 'hunt.select', slug: String(slug) });
        emitState(false);
      }
      return;
    }

    // Etapa 3: Modo `heal_and_return` ou `switch_hunt` (estando no Centro) -> após curar (~380ms), seleciona a hunt!
    if (queue.mode === 'heal_and_return' || queue.mode === 'switch_hunt') {
      if (now - queue.healedAt < 380) return;

      const slug = queue.returnSlug || gameState.lastActiveHuntSlug || gameState.huntSlug;
      if (!slug) {
        // Sem slug conhecido na ponte: entrega pro fallback DOM abrir o Mapa já com a equipe curada!
        stopQueue({ kind: 'healedNeedDomReturn' });
        return;
      }

      if (now < combatFreeAtLocalMs) return;

      if (queue.stage !== 'returning' || now - (queue.lastSendAt || 0) >= 1100) {
        queue.stage = 'returning';
        queue.lastSendAt = now;
        // Garante cura caso o primeiro pacote tenha chegado junto com a transição
        const hpInfo = computeTeamHpSummary();
        if (hpInfo.needsHeal || hpInfo.allDead) {
          sendToGameWs({ t: 'centro.curar' });
        }
        sendToGameWs({ t: 'hunt.select', slug: String(slug) });
        emitState(false);
      }
    }
  };

  const startQueue = (mode, returnSlug = null, extra = null) => {
    const fallbackSlug =
      mode === 'team_ops_and_return'
        ? returnSlug
        : returnSlug || gameState.huntSlug || gameState.lastActiveHuntSlug || null;
    // Se estamos em hunt e o botão #desistir-combate está visível, já cessa o combate imediatamente!
    let fledOnStart = false;
    if (!gameState.noCentro) {
      const fleeBtn = findFleeButtonInDom();
      if (fleeBtn) {
        fledOnStart = tryFleeCombatNow();
      }
    }
    queue = {
      mode,
      stage: gameState.noCentro ? 'healing' : Date.now() < combatFreeAtLocalMs ? 'waiting_combat' : mode === 'switch_hunt' ? 'returning' : 'going_center',
      returnSlug: mode === 'heal_and_return' || mode === 'switch_hunt' || mode === 'team_ops_and_return' ? fallbackSlug : null,
      ops: Array.isArray(extra?.ops) ? extra.ops : [],
      boxIds: Array.isArray(extra?.boxIds) ? extra.boxIds : [],
      opIdx: 0,
      lastOpSentAt: 0,
      opsDoneAt: 0,
      label: extra?.label ? String(extra.label) : '',
      startedAt: Date.now(),
      lastFleeTryAt: fledOnStart ? Date.now() : 0,
      lastSendAt: 0,
      lastUiEmitAt: 0,
      healedAt: 0,
    };
    if (!queueTimer) {
      queueTimer = setInterval(stepQueue, 100);
    }
    emitState(false);
    stepQueue();
  };

  const mergeEstado = (patch, full = false) => {
    if (!patch || typeof patch !== 'object') return;
    gameState.hasState = true;

    if (full || patch.cheio) {
      gameState.pokemons = new Map();
    }

    if (patch.servidorAgora != null) {
      const srv = Number(patch.servidorAgora);
      if (Number.isFinite(srv) && srv > 0) {
        serverOffsetMs = srv - Date.now();
      }
    }

    if (patch.level != null) gameState.level = Number(patch.level) || gameState.level;
    if (patch.gold != null) {
      const g = Number(patch.gold);
      if (Number.isFinite(g) && g >= 0) gameState.gold = g;
    }
    if ('noCentro' in patch) {
      gameState.noCentro = Boolean(patch.noCentro);
    }
    if ('torre' in patch || 'boss' in patch || 'casa' in patch || 'safari' in patch) {
      gameState.inSpecial = Boolean(
        patch.torre || patch.boss?.arena || patch.casa?.dentro || patch.safari?.dentro
      );
    }
    if ('huntSlug' in patch) {
      gameState.huntSlug = patch.huntSlug || null;
      if (gameState.huntSlug && !gameState.noCentro) {
        gameState.lastActiveHuntSlug = gameState.huntSlug;
      } else if (gameState.huntSlug && !gameState.lastActiveHuntSlug) {
        gameState.lastActiveHuntSlug = gameState.huntSlug;
      }
    }
    if ('centroLivreEm' in patch) {
      const raw = Number(patch.centroLivreEm) || 0;
      gameState.centroLivreEm = raw;
      combatFreeAtLocalMs = raw > 0 ? raw - serverOffsetMs : 0;
    }
    if (patch.activeId !== undefined) {
      gameState.activeId = patch.activeId;
    }
    if (Array.isArray(patch.huntsLiberadas)) {
      gameState.huntsLiberadas = patch.huntsLiberadas.map(String);
    }
    if (Array.isArray(patch.automation?.pokemonTravado)) {
      gameState.lockedIds = new Set(patch.automation.pokemonTravado.map(String));
    }
    if (patch.loja?.boosts && typeof patch.loja.boosts === 'object') {
      const capExp = Number(patch.loja.boosts.captura ?? patch.loja.boosts.capture ?? 0);
      gameState.captureBoost = capExp > Date.now() + serverOffsetMs ? 2 : 1;
    }
    if (patch.balls && typeof patch.balls === 'object') {
      gameState.balls = { ...gameState.balls, ...patch.balls };
    }

    if (Array.isArray(patch.pokemons)) {
      gameState.pokemons = new Map();
      for (const p of patch.pokemons) {
        if (p && p.id != null) gameState.pokemons.set(p.id, { ...p });
      }
      pokemonsMetaDirty = true;
    }
    if (Array.isArray(patch.pkMud)) {
      for (const delta of patch.pkMud) {
        if (!delta || delta.id == null) continue;
        const prev = gameState.pokemons.get(delta.id) || {};
        gameState.pokemons.set(delta.id, { ...prev, ...delta });
      }
      if (patch.pkMud.length > 0) pokemonsMetaDirty = true;
    }
    if (Array.isArray(patch.pkFora)) {
      for (const id of patch.pkFora) {
        gameState.pokemons.delete(id);
      }
      if (patch.pkFora.length > 0) pokemonsMetaDirty = true;
    }
  };

  const TYPE_RE = /"t"\s*:\s*"(welcome|estado|batalha|erro|campo\.init|campo)"/;

  const applyFieldMobsDelta = (msg, reset = false) => {
    const now = Date.now();
    if (reset) {
      gameState.fieldMobs.clear();
    }
    let caidosChanged = reset;
    if (Array.isArray(msg.mobs)) {
      for (const b of msg.mobs) {
        if (!b || b.s == null) continue;
        const slot = b.s;
        let mob = gameState.fieldMobs.get(slot);
        if (!mob) {
          mob = { slot, nome: '', level: 1, shiny: false, chefeTorre: false, morto: false, expiraEm: 0 };
          gameState.fieldMobs.set(slot, mob);
        }
        const wasDead = mob.morto;
        if (b.n !== undefined) mob.nome = String(b.n);
        if (b.nv !== undefined) mob.level = Number(b.nv) || mob.level;
        if (b.sh !== undefined) mob.shiny = Boolean(b.sh);
        if (b.ch !== undefined) mob.chefeTorre = Boolean(b.ch);
        if (b.x !== undefined) mob.morto = Boolean(b.x);
        if (b.xr !== undefined) mob.expiraEm = now + (Number(b.xr) || 0);
        if (mob.morto && (!wasDead || b.xr !== undefined)) {
          if (!mob.expiraEm) mob.expiraEm = now + 30_000;
          caidosChanged = true;
        }
      }
    }
    if (Array.isArray(msg.fora)) {
      for (const slot of msg.fora) {
        const prev = gameState.fieldMobs.get(slot);
        if (prev?.morto) caidosChanged = true;
        gameState.fieldMobs.delete(slot);
      }
    }
    return caidosChanged;
  };

  const handleMessage = (raw) => {
    if (typeof raw !== 'string' || raw.charCodeAt(0) !== 123) return;
    const head = raw.length > 220 ? raw.slice(0, 220) : raw;
    if (!TYPE_RE.test(head) && !TYPE_RE.test(raw)) return;

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.t === 'welcome') {
      if (Array.isArray(msg.catalogoBolas)) {
        gameState.ballCatalog = msg.catalogoBolas
          .filter((b) => b && b.id != null)
          .map((b) => ({
            id: Number(b.id),
            nome: String(b.nome || ''),
            priceGold: Number(b.priceGold) || 0,
            compravel: b.compravel !== false && (Number(b.priceGold) || 0) > 0,
          }));
      }
      if (Array.isArray(msg.hunts)) {
        huntsCatalog = msg.hunts
          .filter((h) => h && h.slug)
          .map((h) => ({
            slug: String(h.slug),
            nome: String(h.nome || h.slug),
            area: String(h.area || 'kanto'),
            regiao: String(h.regiao || h.area || 'Kanto'),
            nivel: Number(h.nivel) || 1,
            requer: Boolean(h.requer),
            especies: Array.isArray(h.especies)
              ? h.especies.map((e) => ({ pokeId: e?.pokeId, nome: e?.nome || '', pontos: Number(e?.pontos) || 1 }))
              : [],
          }));
      }
      mergeEstado(msg.estado || {}, true);
      ensureOfficialRater();
      emitState(true);
      if (queue) stepQueue();
      return;
    }

    if (msg.t === 'estado') {
      mergeEstado(msg.estado || {}, false);
      emitState(false);
      if (queue) stepQueue();
      return;
    }

    if (msg.t === 'campo.init') {
      applyFieldMobsDelta(msg, true);
      emitState(false);
      return;
    }

    if (msg.t === 'campo') {
      if (applyFieldMobsDelta(msg, false)) {
        emitState(false);
      }
      return;
    }

    if (msg.t === 'erro') {
      // Caso o servidor informe "em combate — espere 2.6s sem tomar nem dar dano", sincroniza o tempo exato e mantém na fila!
      const errTxt = String(msg.msg || msg.erro || '');
      if (errTxt) lastServerError = errTxt;
      const waitMatch = errTxt.match(/espere\s+([\d.,]+)\s*s/i);
      if (waitMatch) {
        const sec = parseFloat(waitMatch[1].replace(',', '.'));
        if (Number.isFinite(sec) && sec > 0) {
          combatFreeAtLocalMs = Math.max(combatFreeAtLocalMs, Date.now() + Math.ceil(sec * 1000) + 160);
          emitState(false);
        }
      }
      return;
    }

    if (msg.t === 'batalha' && Array.isArray(msg.ev)) {
      let stateChanged = false;
      for (const ev of msg.ev) {
        if (!ev || !ev.k) continue;
        if (ev.k === 'ataque' && !gameState.noCentro) {
          // Cada golpe dado ou recebido em combate renova a trava de ~3s do servidor!
          combatFreeAtLocalMs = Math.max(combatFreeAtLocalMs, Date.now() + 3050);
        } else if (ev.k === 'centro') {
          gameState.hasState = true;
          gameState.noCentro = true;
          combatFreeAtLocalMs = 0;
          stateChanged = true;
          emitToContent('__pih_battle_ev', { kind: 'centro', motivo: ev.motivo || '' });
        } else if (ev.k === 'autoHuntSemItens') {
          emitToContent('__pih_battle_ev', { kind: 'semItens' });
        } else if (ev.k === 'hunt') {
          gameState.hasState = true;
          gameState.noCentro = false;
          if (ev.slug) {
            gameState.huntSlug = String(ev.slug);
            gameState.lastActiveHuntSlug = String(ev.slug);
          }
          stateChanged = true;
          emitToContent('__pih_battle_ev', { kind: 'hunt', slug: ev.slug || '', nome: ev.nome || '' });
        } else if (ev.k === 'capturado' && ev.pokemon) {
          const cap = compactPoke(ev.pokemon);
          emitToContent('__pih_battle_ev', {
            kind: 'capturado',
            species: cap.nome,
            level: cap.level,
            shiny: cap.shiny,
            pokemon: cap,
          });
        }
      }
      if (stateChanged) emitState(false);
      if (queue) stepQueue();
    }
  };

  const bindSocket = (ws, urlHint) => {
    try {
      if (!ws || ws.__pihBound) return;
      if (!isGameWsUrl(urlHint || ws.url)) return;
      ws.__pihBound = true;
      activeWs = ws;

      ws.addEventListener('message', (ev) => {
        if (ws === activeWs) handleMessage(ev.data);
      });
      ws.addEventListener('open', () => {
        if (ws === activeWs) emitState(true);
      });
      ws.addEventListener('close', () => {
        if (ws === activeWs) emitState(false);
      });

      emitState(true);
    } catch {
      // ignore binding edge cases
    }
  };

  const NativeWS = window.WebSocket;
  if (typeof NativeWS === 'function') {
    window.WebSocket = new Proxy(NativeWS, {
      construct(target, args, newTarget) {
        const ws = Reflect.construct(target, args, newTarget);
        bindSocket(ws, args[0]);
        return ws;
      },
    });

    NativeWS.prototype.send = function (data) {
      bindSocket(this, this?.url);
      if (
        typeof data === 'string' &&
        data.charCodeAt(0) === 123 &&
        /desist|fugir|flee|abandon|combate\.sair|batalha\.sair|luta\.sair/i.test(data)
      ) {
        try {
          const parsed = JSON.parse(data);
          if (parsed && typeof parsed.t === 'string') {
            learnedFleeFrame = parsed;
          }
        } catch {
          // ignore
        }
      }
      return origSend.apply(this, arguments);
    };
  }

  document.addEventListener('__pih_cmd', (ev) => {
    let req;
    try {
      req = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
    } catch {
      return;
    }
    if (!req || !req.cmd) return;

    if (req.cmd === 'ping') {
      emitState(true);
    } else if (req.cmd === 'healTrip.start') {
      startQueue('heal_and_return', req.slug || null);
    } else if (req.cmd === 'huntSwitch.queue' && req.slug) {
      startQueue('switch_hunt', String(req.slug));
    } else if (req.cmd === 'goCenter.queue') {
      startQueue('go_center_only', null);
    } else if (req.cmd === 'teamOps.queue' && Array.isArray(req.ops) && req.ops.length > 0) {
      const slug = req.returnSlug !== undefined ? req.returnSlug : (gameState.noCentro ? null : (gameState.huntSlug || gameState.lastActiveHuntSlug || null));
      startQueue('team_ops_and_return', slug, { ops: req.ops, label: req.label || '', boxIds: req.boxIds || [] });
    } else if (req.cmd === 'queue.cancel') {
      stopQueue({ kind: 'queueCancelled' });
    } else if (req.cmd === 'centro.curar') {
      const ok = sendToGameWs({ t: 'centro.curar' });
      emitToContent('__pih_cmd_ack', { cmd: 'centro.curar', ok });
    } else if (req.cmd === 'centro.ir') {
      const ok = sendToGameWs({ t: 'centro.ir' });
      emitToContent('__pih_cmd_ack', { cmd: 'centro.ir', ok });
    } else if (req.cmd === 'hunt.select' && req.slug) {
      const ok = sendToGameWs({ t: 'hunt.select', slug: String(req.slug) });
      emitToContent('__pih_cmd_ack', { cmd: 'hunt.select', slug: String(req.slug), ok });
    } else if (req.cmd === 'team.active' && req.pokemonId != null) {
      const ok = sendToGameWs({ t: 'team.active', pokemonId: req.pokemonId });
      emitToContent('__pih_cmd_ack', { cmd: 'team.active', pokemonId: req.pokemonId, ok });
    } else if (req.cmd === 'team.move' && req.pokemonId != null) {
      const slotVal = req.slot == null ? null : Number(req.slot);
      const ok = sendToGameWs({ t: 'team.move', pokemonId: req.pokemonId, slot: slotVal });
      emitToContent('__pih_cmd_ack', { cmd: 'team.move', pokemonId: req.pokemonId, slot: slotVal, ok });
    } else if (req.cmd === 'colecao.mover' && req.pokemonId != null) {
      const para = String(req.para || 'depot');
      const ok = sendToGameWs({ t: 'colecao.mover', pokemonId: req.pokemonId, para });
      emitToContent('__pih_cmd_ack', { cmd: 'colecao.mover', pokemonId: req.pokemonId, para, ok });
    } else if (req.cmd === 'ball.throw' && req.ballId != null && req.slot != null) {
      const ballId = Number(req.ballId);
      const slot = Number(req.slot);
      const ok = sendToGameWs({ t: 'ball.throw', ballId, slot });
      emitToContent('__pih_cmd_ack', { cmd: 'ball.throw', ballId, slot, ok });
    } else if (req.cmd === 'shop.buyBall' && req.ballId != null && req.qty != null) {
      const id = Number(req.ballId);
      const qty = Math.floor(Number(req.qty) || 0);
      const entry = gameState.ballCatalog.find((b) => b && Number(b.id) === id) || null;
      const isBuyable = entry ? Boolean(entry.compravel) : id >= 1 && id <= 4;
      const ok =
        Number.isInteger(id) &&
        id > 0 &&
        qty >= 1 &&
        qty <= 5000 &&
        isBuyable &&
        sendToGameWs({ t: 'shop.buy', kind: 'ball', id, qty });
      emitToContent('__pih_cmd_ack', { cmd: 'shop.buyBall', ballId: id, qty, ok });
    } else if (req.cmd === 'shop.sellPokemon' && req.pokemonId != null) {
      const pid = Number(req.pokemonId);
      const pk =
        gameState.pokemons.get(pid) ||
        gameState.pokemons.get(String(pid)) ||
        null;
      const hasRefino =
        pk?.refino &&
        typeof pk.refino === 'object' &&
        Object.values(pk.refino).some((v) => Number(v) > 0);
      const inCol = Boolean(
        pk &&
          (pk.naColecao || pk.colecao || pk.travado || gameState.lockedIds.has(String(pk.id)))
      );
      // Trava de segurança dupla direto na ponte antes de qualquer venda irreversível!
      const blocked =
        !pk ||
        !Number.isInteger(pid) ||
        pid <= 0 ||
        pk.slot != null ||
        inCol ||
        pk.shiny ||
        pk.anunciado ||
        pk.ehTeste ||
        pk.starter === true ||
        Number(pk.heldItemId) > 0 ||
        pk.mega ||
        pk.isMega ||
        pk.megaDeDex != null ||
        pk.lendario ||
        pk.mitico ||
        pk.legendary ||
        pk.mythic ||
        pk.rarity === 'LEGENDARY' ||
        pk.rarity === 'MYTHIC' ||
        pk.tmElemental ||
        pk.zmove ||
        pk.zMove ||
        pk.tmAoe ||
        pk.aoe ||
        hasRefino ||
        Number(pk.level || 1) > 100;
      const ok = blocked ? false : sendToGameWs({ t: 'shop.sellPokemon', pokemonId: pid });
      emitToContent('__pih_cmd_ack', { cmd: 'shop.sellPokemon', pokemonId: pid, ok, blocked });
    }
  });
})();


window.addEventListener('DOMContentLoaded', () => {
/**
 * PokeIdle Companion — Grind & QoL v1.22.1
 * Gerado automaticamente por src/build.mjs
 */
(() => {
  'use strict';

// --- src/core/constants.js ---
const VERSION = '1.22.1';const HUD_HOST_ID = 'pih-companion-root';const ECO_STYLE_ID = 'pih-companion-eco-style';const STORAGE_KEYS = {
  CONFIG: 'pih_companion_config_v1',
  LAST_HUNT: 'pih_companion_last_hunt_v1',
  BENCHMARKS: 'pih_companion_benchmarks_v1',
  PASS_NEXT: 'pih_companion_pass_next_v1',
  PREY_DAY: 'pih_companion_prey_day_v1',
  QUEUE: 'pih_companion_hunt_queue_v1',
};const SEL = {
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
};const SEASONAL_DAYS = {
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
};const TYPE_ALIASES = {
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
};const TYPE_LABELS_PT = {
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
};const TYPE_CHART = {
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
};const HUNT_AMP = { 0: 0, 0.25: 0.167, 0.5: 0.333, 1: 1, 2: 2.5, 4: 5.5 };const VALID_TYPES = new Set(Object.keys(TYPE_CHART));const BALL_MATCHERS = [
  { idx: 0, key: 'poke', label: 'Poke Ball', token: 'poke ball', img: 'ball-poke' },
  { idx: 1, key: 'great', label: 'Great Ball', token: 'great ball', img: 'ball-great' },
  { idx: 2, key: 'super', label: 'Super Ball', token: 'super ball', img: 'ball-super' },
  { idx: 3, key: 'ultra', label: 'Ultra Ball', token: 'ultra ball', img: 'ball-ultra' },
  { idx: 4, key: 'beast', label: 'Beast Ball', token: 'beast ball', img: 'ball-beast' },
];const DEFAULT_CONFIG = {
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

// --- src/core/utils.js ---
const normalizeText = (str) =>
  String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();const cleanSpeciesKey = (str) =>
  normalizeText(str)
    .replace(/\b(shiny|selvagem|wild)\b/g, '')
    .replace(/[^a-z0-9♀♂-]/g, '')
    .trim();const parseNumber = (text) => {
  const digits = String(text ?? '').replace(/\D/g, '');
  if (!digits) return null;
  const n = parseInt(digits, 10);
  return Number.isNaN(n) ? null : n;
};const parseSignedNumber = (text) => {
  const raw = String(text ?? '').trim();
  const neg = raw.startsWith('-') || raw.startsWith('−');
  const n = parseNumber(raw);
  if (n === null) return null;
  return neg ? -n : n;
};const parseLevel = (text) => {
  const raw = String(text ?? '');
  const m = raw.match(/(?:\bnv|\blvl?|\bn[ií]vel|\blevel)\.?\s*(\d+)/i) || raw.match(/\b(\d+)\b/);
  if (!m) return null;
  const n = parseInt(m[1] ?? m[0], 10);
  return Number.isNaN(n) ? null : n;
};const canonicalizeType = (raw) => {
  const clean = normalizeText(raw);
  if (TYPE_ALIASES[clean]) return TYPE_ALIASES[clean];
  const up = clean.toUpperCase();
  return VALID_TYPES.has(up) ? up : null;
};const getTypeMultiplier = (attackerTypes, defenderTypes) => {
  if (!Array.isArray(attackerTypes) || !Array.isArray(defenderTypes) || !attackerTypes.length || !defenderTypes.length) {
    return 1;
  }
  let best = 0;
  for (const atk of attackerTypes) {
    const atkKey = canonicalizeType(atk);
    if (!atkKey) continue;
    const chart = TYPE_CHART[atkKey] || {};
    let raw = 1;
    for (const def of defenderTypes) {
      const defKey = canonicalizeType(def);
      if (!defKey) continue;
      const f = chart[defKey];
      raw *= f !== undefined ? f : 1;
    }
    const amp = HUNT_AMP[raw] !== undefined ? HUNT_AMP[raw] : raw;
    if (amp > best) best = amp;
  }
  return best || 1;
};const xpBaseByLevel = (level) => {
  const lv = Math.max(1, Number(level) || 1);
  const anchor = 150;
  const xpAnchor = 0.6 * anchor * anchor;
  return lv <= anchor
    ? Math.floor((6 * lv * lv) / 10) + 8
    : Math.round(xpAnchor * Math.pow(lv / anchor, 1.25));
};

/**
 * Extrai o nome limpo da espécie de um botão de caído ("✨ Pikachu Nv 9 4s" -> "Pikachu").
 */const extractSpeciesFromCaidoText = (rawText) => {
  const txt = String(rawText ?? '')
    .replace(/✨|★|⭐/g, ' ')
    .replace(/\bshiny\b/gi, ' ')
    .replace(/(?:\bnv|\blvl?|\bn[ií]vel|\blevel)\.?\s*\d+.*/i, ' ')
    .replace(/\b\d+\s*s\b/gi, ' ')
    .replace(/[·|()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return txt;
};

/**
 * Converte string de alvos ("Abra, Pikachu; Eevee") em lista normalizada.
 */const parseTargetSpeciesList = (rawInput) =>
  String(rawInput ?? '')
    .split(/[,;\n|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

/**
 * Verifica se o nome de uma espécie bate com algum alvo configurado pelo usuário.
 */const matchesTargetSpecies = (speciesName, targetInput) => {
  const candidate = cleanSpeciesKey(speciesName);
  if (!candidate) return false;
  const list = Array.isArray(targetInput) ? targetInput : parseTargetSpeciesList(targetInput);
  if (list.length === 0) return false;
  return list.some((item) => {
    const target = cleanSpeciesKey(item);
    return Boolean(target) && candidate === target;
  });
};

/**
 * Interpreta uma linha do log de combate (#hud-log) para abates e capturas com nome da espécie.
 * Exemplos reais do jogo:
 * - "Rattata derrotado! +1.250 xp pokémon +300 ouro"
 * - "Pidgey foi Capturado" / "✨ Abra foi capturado!" / "Capturado: Chimchar (Nv 20)"
 */const parseCombatLogEntry = (rawText) => {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  const text = rawText.replace(/\s+/g, ' ').trim();
  const norm = normalizeText(text);

  if (norm.includes('derrotado')) {
    const whoMatch = text.match(/^(.+?)\s+derrotad[oa]/i);
    const xpMatch = text.match(/\+([\d.]+)\s*xp(?:\s*pok[eé]mon)?/i);
    const goldMatch = text.match(/\+([\d.]+)\s*(?:ouro|gold)/i);
    return {
      kind: 'kill',
      species: whoMatch ? extractSpeciesFromCaidoText(whoMatch[1]) : null,
      xp: xpMatch ? parseNumber(xpMatch[1]) ?? 0 : 0,
      gold: goldMatch ? parseNumber(goldMatch[1]) ?? 0 : 0,
    };
  }

  if (norm.includes('capturado') || norm.includes('caught')) {
    let species = null;
    const prefixMatch = text.match(/^(?:capturado|caught)(?:\s+shiny)?\s*:\s*([^(·\n]+)/i);
    const suffixMatch = text.match(/^(.+?)\s+(?:foi\s+)?(?:capturado|caught)\b/i);
    if (prefixMatch) {
      species = extractSpeciesFromCaidoText(prefixMatch[1]);
    } else if (suffixMatch) {
      species = extractSpeciesFromCaidoText(suffixMatch[1]);
    }
    return {
      kind: 'capture',
      species: species || null,
      isShiny: norm.includes('shiny') || text.includes('✨'),
    };
  }

  return null;
};const parseManualQueue = (rawText) => {
  const seen = new Set();
  const out = [];
  String(rawText || '')
    .split(/[\n>|;]+/)
    .flatMap((chunk) => chunk.split(/,(?!\d)/))
    .forEach((piece) => {
      const cleaned = piece
        .replace(/[✓✗✔✘⚠☠]/g, '')
        .replace(/^[\s\d.)\-•*]+/, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned.length < 2) return;
      const m = cleaned.match(/^(.*?)\s+(?:n[ií]vel|nv\.?|lv\.?)\s*(\d+)\b/i);
      const name = (m ? m[1] : cleaned).trim();
      const level = m ? parseInt(m[2], 10) : null;
      if (!/[a-zà-ÿ]{2,}/i.test(name)) return;
      const key = `${normalizeText(name)}|${level ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ name, level });
    });
  return out;
};const formatCompactPt = (num) => {
  const n = Number(num);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`;
  if (abs >= 10_000) return `${(n / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
  return Math.round(n).toLocaleString('pt-BR');
};const formatRatePerHour = (rate) => {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 10) return `${Math.round(n).toLocaleString('pt-BR')}/h`;
  return `${Number(n.toFixed(1)).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}/h`;
};const formatDurationShort = (sec) => {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
};const escapeHtml = (str) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// --- src/core/storage.js ---
function deepMerge(defaults, saved) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return structuredClone(defaults);
  const out = {};
  for (const key of Object.keys(defaults)) {
    const defVal = defaults[key];
    const savVal = saved[key];
    if (defVal && typeof defVal === 'object' && !Array.isArray(defVal)) {
      out[key] = deepMerge(defVal, savVal);
    } else if (savVal !== undefined && typeof savVal === typeof defVal) {
      out[key] = savVal;
    } else {
      out[key] = defVal;
    }
  }
  return out;
}
function createStorage(win = globalThis.window) {
  const ls = win?.localStorage;

  const getRaw = (key) => {
    try {
      return ls ? ls.getItem(key) : null;
    } catch {
      return null;
    }
  };

  const setRaw = (key, value) => {
    try {
      if (ls) ls.setItem(key, String(value));
    } catch {
      // ignore quota / sandbox errors
    }
  };

  const getJson = (key, fallback) => {
    const raw = getRaw(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  };

  const setJson = (key, value) => {
    try {
      setRaw(key, JSON.stringify(value));
    } catch {
      // ignore serialization errors
    }
  };

  const loadConfig = () => {
    const saved = getJson(STORAGE_KEYS.CONFIG, null);
    return deepMerge(DEFAULT_CONFIG, saved);
  };

  const saveConfig = (cfg) => {
    setJson(STORAGE_KEYS.CONFIG, cfg);
    try {
      if (globalThis.chrome?.storage?.local) {
        globalThis.chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: cfg });
      }
    } catch {
      // ignore outside extension context
    }
  };

  return {
    getRaw,
    setRaw,
    getJson,
    setJson,
    loadConfig,
    saveConfig,
  };
}

// --- src/dom/readers.js ---
function createDomHelpers(doc = globalThis.document, win = globalThis.window, getBridge = () => null) {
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

// --- src/dom/map-navigator.js ---
const computeMaxSafeLevel = (trainerLv, pokeLv, margin = 2) => {
  const p = Number.isFinite(pokeLv) ? pokeLv : 1;
  const t = Number.isFinite(trainerLv) ? trainerLv : p;
  const m = Number.isFinite(margin) ? margin : 0;
  return Math.max(1, Math.min(t, p + m));
};
const getMarkerSignature = (btn, regionName) => {
  const left = btn.style?.left || '';
  const top = btn.style?.top || '';
  const title = btn.getAttribute?.('title') || btn.getAttribute?.('aria-label') || '';
  const level = parseLevel(btn.textContent) ?? 0;
  return `${regionName}::${level}::${left},${top}::${title}`;
};
const isTravelConfirmText = (txt) => {
  const t = normalizeText(txt);
  return t === 'ir' || t.includes('viajar') || t.includes('cacar') || t.includes('entrar');
};
const isMapModalOpen = (dom) => {
  const modal = dom.getVisibleModal();
  return Boolean(modal && dom.$(SEL.mapBar, modal));
};
function findMapOpenButton(dom) {
  const byId = dom.$('#btn-mapa');
  if (byId && dom.isInteractable(byId)) return byId;
  return (
    dom.findMenuButtonByImg('menu-mapa') ||
    dom.findMenuButtonByImg('mapa') ||
    dom.findClickableByText('Mapa')
  );
}
async function openMapModal(ctx) {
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
async function ensureMapViewMode(dom, modal, modeLabel = 'MAPA') {
  const btns = dom.$$(SEL.mapViewModeBtns, modal);
  const target = btns.find((b) => normalizeText(b.textContent) === normalizeText(modeLabel));
  if (target && !target.classList.contains('on') && dom.isInteractable(target)) {
    target.click();
    await dom.sleep(dom.randomDelay(180, 280));
  }
}
async function applyMapFilters(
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
async function collectMapCandidates(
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
async function travelToCandidate(ctx, meta) {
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

// --- src/modules/hunt-advisor.js ---
function isCatalogHuntUnlocked(hunt, trainerLevel = 0, unlockedSlugs = []) {
  if (!hunt || !hunt.slug) return false;
  if (String(hunt.area || '').toLowerCase() === 'outland') return false;
  if (trainerLevel > 0 && Number(hunt.nivel || 0) > trainerLevel) return false;
  if (hunt.requer && Array.isArray(unlockedSlugs) && unlockedSlugs.length > 0) {
    if (!unlockedSlugs.includes(String(hunt.slug))) return false;
  }
  return true;
}

let speciesCachePromise = null;
let speciesMapById = new Map();
let speciesMapByName = new Map();
let speciesParentOf = new Set();
const CATCH_STAGE_FACTOR = Object.freeze({ 20: 2.8669, 40: 3.5745, 100: 4.4681 });
const BRANCHED_EVOLUTIONS = Object.freeze({
  44: [45, 182], // Gloom -> Vileplume / Bellossom
  61: [62, 186], // Poliwhirl -> Poliwrath / Politoed
  79: [80, 199], // Slowpoke -> Slowbro / Slowking
  133: [134, 135, 136, 196, 197, 470, 471, 700], // Eevee
  236: [106, 107, 237], // Tyrogue
  265: [266, 268], // Wurmple
  281: [282, 475], // Kirlia
  290: [291, 292], // Nincada
  361: [362, 478], // Snorunt
  366: [367, 368], // Clamperl
});
const CATCH_BALL_DEFS = Object.freeze([
  { ballId: 1, key: 'poke', short: 'P', dot: '🔴', label: 'Poké Ball', eff: 1 },
  { ballId: 2, key: 'great', short: 'G', dot: '🔵', label: 'Great Ball', eff: 2 },
  { ballId: 3, key: 'super', short: 'S', dot: '🟢', label: 'Super Ball', eff: 3 },
  { ballId: 4, key: 'ultra', short: 'U', dot: '🟡', label: 'Ultra Ball', eff: 4 },
  { ballId: 5, key: 'beast', short: 'B', dot: '🟣', label: 'Beast Ball', eff: 8 },
]);

/**
 * Carrega o catálogo estático de espécies do próprio domínio do jogo (/assets/creatures.json)
 * apenas 1 vez por sessão para obter os tipos reais (type1/type2) de cada Pokémon das hunts.
 */
function getSpeciesCatalogSize() {
  return speciesMapById.size;
}
function getSpeciesRarity(speciesId, name = '') {
  const byId = speciesId != null ? speciesMapById.get(Number(speciesId)) : null;
  if (byId?.rarity) return byId.rarity;
  const byName = name ? speciesMapByName.get(normalizeText(name)) : null;
  return byName?.rarity || '';
}
async function loadSpeciesTypeCatalog(fetchFn = globalThis.fetch) {
  if (speciesMapById.size > 0) {
    return { byId: speciesMapById, byName: speciesMapByName };
  }
  if (speciesCachePromise) return speciesCachePromise;
  if (typeof fetchFn !== 'function') {
    return { byId: speciesMapById, byName: speciesMapByName };
  }

  speciesCachePromise = (async () => {
    const urls = ['/assets/creatures.json', '/assets/creatures-novos.json'];
    const results = await Promise.all(
      urls.map((u) =>
        fetchFn(u)
          .then((r) => (r && r.ok ? r.json() : null))
          .catch(() => null)
      )
    );
    const byId = new Map();
    const byName = new Map();
    const parentOf = new Set();
    for (const part of results) {
      const list = part?.creatures;
      if (!Array.isArray(list)) continue;
      for (const c of list) {
        if (!c) continue;
        const types = [canonicalizeType(c.type1), canonicalizeType(c.type2)].filter(Boolean);
        if (types.length === 0) continue;
        const evolvesToId = c.evolvesToId != null && Number(c.evolvesToId) > 0 ? Number(c.evolvesToId) : null;
        const entry = {
          pokeId: c.pokeId != null ? Number(c.pokeId) : null,
          name: String(c.name || ''),
          types,
          rarity: String(c.rarity || '').toUpperCase(),
          evolvesToId,
        };
        if (entry.pokeId != null && !Number.isNaN(entry.pokeId)) {
          byId.set(entry.pokeId, entry);
        }
        if (entry.name) {
          byName.set(normalizeText(entry.name), entry);
        }
        if (evolvesToId) parentOf.add(evolvesToId);
      }
    }
    for (const targets of Object.values(BRANCHED_EVOLUTIONS)) {
      for (const tId of targets) parentOf.add(Number(tId));
    }
    if (byId.size > 0) {
      speciesMapById = byId;
      speciesMapByName = byName;
      speciesParentOf = parentOf;
    } else {
      speciesCachePromise = null;
    }
    return { byId: speciesMapById, byName: speciesMapByName, parentOf: speciesParentOf };
  })();

  return speciesCachePromise;
}

/**
 * Calcula o multiplicador de ataque oficial do pokeidle.io (HUNT_AMP: 0, 0.167, 0.333, 1, 2.5, 5.5)
 * considerando o melhor tipo ofensivo do atacante contra os tipos do defensor.
 */
function calcMatchupAmp(attackerTypes, defenderTypes) {
  const atks = (attackerTypes || []).map(canonicalizeType).filter(Boolean);
  const defs = (defenderTypes || []).map(canonicalizeType).filter(Boolean);
  if (atks.length === 0 || defs.length === 0) return 1;

  let best = 0;
  for (const atk of atks) {
    const chart = TYPE_CHART[atk] || {};
    let raw = 1;
    for (const def of defs) {
      const f = chart[def];
      raw *= f !== undefined ? f : 1;
    }
    const amp = HUNT_AMP[raw] !== undefined ? HUNT_AMP[raw] : raw;
    if (amp > best) best = amp;
  }
  return best;
}

/**
 * Avalia uma hunt específica para o Pokémon ativo:
 * - offMult: média ponderada do multiplicador de dano que o seu Pokémon causa nos selvagens da hunt
 * - defMult: média ponderada do dano que os selvagens causam no seu Pokémon
 * - score: pontuação combinando XP base do nível × velocidade de abate (offMult) ÷ risco defensivo (defMult)
 */
function evaluateHuntForPokemon(
  hunt,
  poke,
  { byId = speciesMapById, byName = speciesMapByName, focusMode = 'xp', preferTypeAdvantage = true } = {}
) {
  const pokeTypes = (poke?.types || []).map(canonicalizeType).filter(Boolean);
  const pokeLv = Math.max(1, Number(poke?.level) || 1);
  const huntLv = Math.max(1, Number(hunt?.nivel) || 1);

  const speciesList = Array.isArray(hunt?.especies) ? hunt.especies : [];
  let weightSum = 0;
  let offWeighted = 0;
  let defWeighted = 0;
  const matchedTypesSet = new Set();

  for (const sp of speciesList) {
    const w = Math.max(1, Number(sp?.pontos) || 1);
    const info =
      (sp?.pokeId != null && byId?.get(Number(sp.pokeId))) ||
      (sp?.nome && byName?.get(normalizeText(sp.nome))) ||
      null;

    if (!info || !info.types?.length) continue;
    info.types.forEach((t) => matchedTypesSet.add(t));

    const off = calcMatchupAmp(pokeTypes, info.types);
    const def = calcMatchupAmp(info.types, pokeTypes);
    offWeighted += off * w;
    defWeighted += def * w;
    weightSum += w;
  }

  // Fallback pelo nome da hunt caso `especies` não venha preenchido
  if (weightSum === 0 && hunt?.nome) {
    const info = byName?.get(normalizeText(hunt.nome));
    if (info && info.types?.length) {
      info.types.forEach((t) => matchedTypesSet.add(t));
      offWeighted = calcMatchupAmp(pokeTypes, info.types);
      defWeighted = calcMatchupAmp(info.types, pokeTypes);
      weightSum = 1;
    }
  }

  const offMult = weightSum > 0 ? +(offWeighted / weightSum).toFixed(2) : 1;
  const defMult = weightSum > 0 ? +(defWeighted / weightSum).toFixed(2) : 1;

  const baseXp = xpBaseByLevel(huntLv);
  const levelGap = huntLv - pokeLv;
  // Penalidade se a hunt for muito acima do nível do Pokémon (mais chance de morrer)
  const levelRisk = levelGap > 0 ? 1 + levelGap * 0.14 : 1;
  // Fator ofensivo: se preferTypeAdvantage está ligado, 2.5× e 5.5× dão ganho real enorme de kills/min;
  // dano resistido (< 1×) derruba fortemente o score (ex: Grass batendo em Bug/Metapod!)
  const offFactor = preferTypeAdvantage ? Math.pow(Math.max(0.1, offMult), 1.25) : Math.max(0.2, offMult);
  // Fator defensivo: penaliza sofrer 2.5× / 5.5× (especialmente no modo seguro)
  const defPenalty =
    focusMode === 'seguro'
      ? Math.pow(Math.max(0.5, defMult), 1.4)
      : Math.pow(Math.max(0.6, defMult), 0.75);

  let score = (baseXp * offFactor) / (defPenalty * levelRisk);

  if (focusMode === 'seguro' && (defMult > 1.2 || huntLv > pokeLv)) {
    score *= 0.35;
  }

  return {
    slug: hunt.slug,
    nome: hunt.nome || hunt.slug,
    nivel: huntLv,
    regiao: hunt.regiao || hunt.area || 'Kanto',
    offMult,
    defMult,
    defenderTypes: [...matchedTypesSet].slice(0, 3),
    score: Math.round(score * 10) / 10,
  };
}

/**
 * Ranqueia todas as hunts liberadas para o Pokémon ativo (da melhor para a pior).
 */
function rankHuntsForPokemon(
  hunts,
  poke,
  {
    trainerLevel = 1,
    unlockedSlugs = [],
    maxLevel = null,
    focusMode = 'xp',
    preferTypeAdvantage = true,
    excludeSlug = null,
    byId = speciesMapById,
    byName = speciesMapByName,
  } = {}
) {
  const list = Array.isArray(hunts) ? hunts : [];
  const safeTrainerLv = Math.max(1, Number(trainerLevel) || Number(poke?.level) || 1);
  const ceiling = maxLevel != null ? Math.max(1, Number(maxLevel)) : safeTrainerLv;

  return list
    .filter((h) => {
      if (!isCatalogHuntUnlocked(h, safeTrainerLv, unlockedSlugs)) return false;
      if (Number(h.nivel || 1) > ceiling) return false;
      if (excludeSlug && h.slug === excludeSlug) return false;
      return true;
    })
    .map((h) =>
      evaluateHuntForPokemon(h, poke, {
        byId,
        byName,
        focusMode,
        preferTypeAdvantage,
      })
    )
    .sort((a, b) => b.score - a.score || b.offMult - a.offMult || b.nivel - a.nivel);
}

/**
 * Lista todas as espécies disponíveis nas hunts liberadas, ordenadas alfabeticamente,
 * associando cada espécie à melhor rota liberada onde ela aparece (maior peso de spawn).
 */
function listCatchableTargetSpecies(hunts, { trainerLevel = 1, unlockedSlugs = [] } = {}) {
  const list = Array.isArray(hunts) ? hunts : [];
  const safeTrainerLv = Math.max(1, Number(trainerLevel) || 1);
  const bySpecies = new Map();

  for (const h of list) {
    if (!isCatalogHuntUnlocked(h, safeTrainerLv, unlockedSlugs)) continue;
    const huntLv = Math.max(1, Number(h.nivel) || 1);
    const speciesList =
      Array.isArray(h.especies) && h.especies.length > 0
        ? h.especies
        : h.nome
        ? [{ pokeId: null, nome: h.nome, pontos: 1 }]
        : [];

    for (const sp of speciesList) {
      const rawName = String(sp?.nome || '').trim();
      const key = normalizeText(rawName);
      if (!key) continue;
      const pontos = Math.max(1, Number(sp?.pontos) || 1);
      const cur = bySpecies.get(key);
      const isBetter =
        !cur ||
        pontos > cur.points ||
        (pontos === cur.points && huntLv < cur.bestHuntLevel);

      if (isBetter) {
        bySpecies.set(key, {
          name: rawName,
          norm: key,
          pokeId: sp?.pokeId ?? null,
          bestSlug: String(h.slug),
          bestHuntName: String(h.nome || h.slug),
          bestHuntLevel: huntLv,
          bestArea: String(h.regiao || h.area || 'Kanto'),
          points: pontos,
        });
      }
    }
  }

  return [...bySpecies.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * Encontra a melhor hunt liberada onde uma espécie-alvo aparece.
 */
function findHuntForTargetSpecies(
  targetSpecies,
  hunts,
  { trainerLevel = 1, unlockedSlugs = [] } = {}
) {
  const norm = normalizeText(String(targetSpecies || '').split(/[,;\n]/)[0] || '');
  if (!norm) return null;
  const all = listCatchableTargetSpecies(hunts, { trainerLevel, unlockedSlugs });
  const exact = all.find((s) => s.norm === norm);
  if (exact) return exact;
  return all.find((s) => s.norm.includes(norm) || norm.includes(s.norm)) || null;
}

/**
 * Calcula a chance oficial de captura por Pokébola (Poké, Great, Super, Ultra, Beast)
 * para uma espécie, seguindo a fórmula oficial do pokeidle.io:
 *   base = 0.0075 * (eficiência / fatorEstágio) * 1.4
 *   chance = min(0.10, max(0.003, base) * boost)
 */
function calculateSpeciesCatchChances(
  speciesId,
  speciesName = '',
  { boost = 1, byId = speciesMapById, byName = speciesMapByName, parentOf = speciesParentOf } = {}
) {
  const esp =
    (speciesId != null && byId?.get(Number(speciesId))) ||
    (speciesName && byName?.get(normalizeText(speciesName))) ||
    null;

  const pokeId = Number(esp?.pokeId ?? speciesId);
  const effectiveParentOf =
    parentOf && parentOf.size > 0
      ? parentOf
      : (() => {
          const s = new Set();
          if (byId instanceof Map) {
            for (const c of byId.values()) {
              if (c?.evolvesToId) s.add(Number(c.evolvesToId));
            }
          }
          for (const arr of Object.values(BRANCHED_EVOLUTIONS)) {
            for (const t of arr) s.add(Number(t));
          }
          return s;
        })();

  const branches = BRANCHED_EVOLUTIONS[pokeId] || [];
  const nextIds = [esp?.evolvesToId, ...branches].filter((id) => Number(id) > 0);
  const firstOfThree =
    Number.isFinite(pokeId) &&
    !effectiveParentOf.has(pokeId) &&
    nextIds.some((nextId) => {
      const next = byId?.get(Number(nextId));
      return Number(next?.evolvesToId) > 0 || Boolean(BRANCHED_EVOLUTIONS[nextId]?.length);
    });

  const stage = firstOfThree ? 20 : nextIds.length > 0 ? 40 : 100;
  const stageLabel =
    stage === 20 ? '1º de 3 estágios' : stage === 40 ? 'evolui' : 'forma final / único';
  const factor = CATCH_STAGE_FACTOR[stage];
  const safeBoost = Number.isFinite(Number(boost)) && Number(boost) > 0 ? Number(boost) : 1;

  const balls = CATCH_BALL_DEFS.map((b) => {
    const base = 0.0075 * (b.eff / factor) * 1.4;
    const chance = Math.min(0.1, Math.max(0.003, base) * safeBoost);
    const pct = Math.round(chance * 10000) / 100; // ex: 1.46 (%)
    const pctText = `${pct.toFixed(2).replace('.', ',')}%`;
    const avgThrows = chance > 0 ? Math.round(1 / chance) : null;
    return {
      ...b,
      chance,
      pct,
      pctText,
      avgThrows,
    };
  });

  return {
    pokeId: Number.isFinite(pokeId) ? pokeId : null,
    name: esp?.name || speciesName || '',
    stage,
    stageLabel,
    boost: safeBoost,
    balls,
  };
}

/**
 * Retorna a lista de espécies da hunt atual com suas chances exatas de captura por Pokébola.
 */
function getHuntCatchChances(
  huntObj,
  { boost = 1, byId = speciesMapById, byName = speciesMapByName, parentOf = speciesParentOf } = {}
) {
  if (!huntObj) return [];
  if (String(huntObj.area || '').toLowerCase() === 'outland') return [];

  const rawList =
    Array.isArray(huntObj.especies) && huntObj.especies.length > 0
      ? huntObj.especies
      : huntObj.nome
      ? [{ pokeId: null, nome: huntObj.nome, pontos: 1 }]
      : [];

  const totalPoints = rawList.reduce((acc, e) => acc + Math.max(1, Number(e?.pontos) || 1), 0) || 1;
  const seen = new Set();
  const out = [];

  for (const sp of [...rawList].sort((a, b) => (Number(b?.pontos) || 1) - (Number(a?.pontos) || 1))) {
    const key = sp?.pokeId != null ? `id:${sp.pokeId}` : `nm:${normalizeText(sp?.nome || '')}`;
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const w = Math.max(1, Number(sp?.pontos) || 1);
    const spawnPct = Math.round((w / totalPoints) * 100);
    const calc = calculateSpeciesCatchChances(sp?.pokeId, sp?.nome || '', {
      boost,
      byId,
      byName,
      parentOf,
    });
    out.push({
      ...calc,
      name: sp?.nome || calc.name || 'Pokémon',
      spawnPct,
    });
  }

  return out;
}

// --- src/modules/pokemon-rater.js ---
const MAX_TOTAL_IV = 186; // 6 stats × 31
const RANK_ORDER = ['D', 'C', 'B', 'A', 'S', 'S+'];
function meetsMinRank(actualRank, minRank) {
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
function extractIvSummary(pk) {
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

  const rawIv = pk.iv != null && pk.iv !== '' ? Number(pk.iv) : NaN;
  const total = Number.isFinite(rawIv) && rawIv > 0 ? rawIv : sumFromObj != null ? sumFromObj : Number.isFinite(rawIv) && rawIv === 0 ? 0 : null;
  const pct = total != null ? Math.max(0, Math.min(100, Math.round((total / MAX_TOTAL_IV) * 100))) : null;

  return { total, pct, breakdown };
}

/**
 * Calcula uma pontuação composta (0..100) e um Rank (S+, S, A, B, C, D) para o Pokémon.
 * Usa a Nota oficial do jogo (`nota`) quando disponível, combinada com IV% (0..186), Qualidade (Q) e Potência (P).
 */
function ratePokemonStats(pk) {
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
function compareWithBoxBest(teamPk, boxBest) {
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

/**
 * Compara dois Pokémon lado a lado (Nota, Rank, IV Total, 6 IVs individuais, Potência, Qualidade e Nível).
 */
function compareTwoPokemons(pkA, pkB) {
  if (!pkA || !pkB) return null;
  const rA = ratePokemonStats(pkA);
  const rB = ratePokemonStats(pkB);

  const cmpNum = (a, b, eps = 0.001) => {
    if (a == null || b == null) return { diff: null, winner: 'tie' };
    const diff = +(a - b).toFixed(3);
    if (diff > eps) return { diff, winner: 'a' };
    if (diff < -eps) return { diff, winner: 'b' };
    return { diff: 0, winner: 'tie' };
  };

  const notaCmp = cmpNum(rA.nota, rB.nota, 0.005);
  const scoreCmp = cmpNum(rA.score, rB.score, 0.5);
  const ivCmp = cmpNum(rA.ivTotal, rB.ivTotal, 0.5);
  const potCmp = cmpNum(rA.potencia, rB.potencia, 0.1);
  const qualCmp = cmpNum(rA.qualidade, rB.qualidade, 0.005);
  const lvCmp = cmpNum(Number(pkA.level) || 1, Number(pkB.level) || 1, 0.1);

  const statDefs = [
    { key: 'hp', label: 'HP' },
    { key: 'atk', label: 'Atk' },
    { key: 'def', label: 'Def' },
    { key: 'spAtk', label: 'SpA' },
    { key: 'spDef', label: 'SpD' },
    { key: 'speed', label: 'Spe' },
  ];

  const ivs = statDefs.map(({ key, label }) => {
    const aVal = rA.breakdown ? rA.breakdown[key] : null;
    const bVal = rB.breakdown ? rB.breakdown[key] : null;
    const c = cmpNum(aVal, bVal, 0.1);
    return { key, label, aVal, bVal, diff: c.diff, winner: c.winner };
  });

  // Vencedor geral: Nota oficial -> Score -> IV Total -> Potência -> Nível
  const overallWinner =
    notaCmp.winner !== 'tie'
      ? notaCmp.winner
      : scoreCmp.winner !== 'tie'
      ? scoreCmp.winner
      : ivCmp.winner !== 'tie'
      ? ivCmp.winner
      : potCmp.winner !== 'tie'
      ? potCmp.winner
      : lvCmp.winner;

  const summaryParts = [];
  if (notaCmp.diff != null && Math.abs(notaCmp.diff) >= 0.01) {
    const absN = Math.abs(notaCmp.diff).toFixed(2).replace('.', ',');
    summaryParts.push(`+${absN} Nota`);
  }
  if (ivCmp.diff != null && Math.abs(ivCmp.diff) >= 1) {
    summaryParts.push(`+${Math.abs(ivCmp.diff)} IV`);
  }
  if (potCmp.diff != null && Math.abs(potCmp.diff) >= 1) {
    summaryParts.push(`+${Math.abs(potCmp.diff)} Pot.`);
  }

  let summary = '🤝 Empate técnico nos atributos';
  if (overallWinner === 'a') {
    summary = `🏆 ${pkA.nome || 'Pokémon A'} (A) vence${summaryParts.length ? ` (${summaryParts.join(' · ')})` : ''}`;
  } else if (overallWinner === 'b') {
    summary = `🏆 ${pkB.nome || 'Pokémon B'} (B) vence${summaryParts.length ? ` (${summaryParts.join(' · ')})` : ''}`;
  }

  return {
    a: { pk: pkA, rated: rA },
    b: { pk: pkB, rated: rB },
    metrics: {
      nota: notaCmp,
      score: scoreCmp,
      ivTotal: ivCmp,
      potencia: potCmp,
      qualidade: qualCmp,
      level: lvCmp,
    },
    ivs,
    overallWinner,
    summary,
  };
}

/**
 * Gera um diagnóstico claro em português explicando POR QUE um Pokémon é bom ou fraco
 * (destacando Potência, Qualidade, IVs e melhores/piores atributos individuais).
 */
function diagnosePokemon(pk) {
  const rated = ratePokemonStats(pk);
  const reasons = [];

  if (rated.potencia != null) {
    if (rated.potencia >= 4) reasons.push(`Potência rara (P${rated.potencia})`);
    else if (rated.potencia === 3) reasons.push('Boa Potência (P3)');
    else if (rated.potencia === 1) reasons.push('Potência inicial (P1)');
  }

  if (rated.qualidade != null) {
    if (rated.qualidade >= 1.45) reasons.push(`Qualidade alta (${rated.qualidade.toFixed(2).replace('.', ',')})`);
    else if (rated.qualidade < 1.1) reasons.push('Qualidade comum');
  }

  if (rated.ivPct != null) {
    if (rated.ivPct >= 78) reasons.push(`IVs ótimos (${rated.ivPct}%)`);
    else if (rated.ivPct <= 40) reasons.push(`IVs baixos (${rated.ivPct}%)`);
  }

  let statTip = '';
  if (rated.breakdown) {
    const entries = [
      ['HP', rated.breakdown.hp],
      ['Atk', rated.breakdown.atk],
      ['Def', rated.breakdown.def],
      ['SpA', rated.breakdown.spAtk],
      ['SpD', rated.breakdown.spDef],
      ['Spe', rated.breakdown.speed],
    ].sort((a, b) => b[1] - a[1]);
    const best1 = entries[0];
    const best2 = entries[1];
    const worst = entries[entries.length - 1];
    statTip = `Melhor: ${best1[0]} ${best1[1]} & ${best2[0]} ${best2[1]} · Menor: ${worst[0]} ${worst[1]}`;
  }

  let tagText = '➖ Comum';
  let tagClass = 'tag-mid';
  if (pk?.shiny) {
    tagText = '✨ Shiny';
    tagClass = 'tag-shiny';
  } else if (rated.rank === 'S+' || rated.rank === 'S') {
    tagText = '🌟 Excelente';
    tagClass = 'tag-top';
  } else if (rated.rank === 'A') {
    tagText = '✅ Muito Bom';
    tagClass = 'tag-good';
  } else if (rated.rank === 'B') {
    tagText = '👍 Bom';
    tagClass = 'tag-mid';
  } else if (rated.rank === 'C' || rated.rank === 'D') {
    tagText = '♻️ Fraco';
    tagClass = 'tag-weak';
  }

  const headline = reasons.length > 0 ? reasons.join(' · ') : rated.verdict;
  return {
    rated,
    headline,
    statTip,
    tagText,
    tagClass,
  };
}

// --- src/modules/center-recovery.js ---
function shouldRetreatToSaferRoute(wipeTimestamps, nowMs, maxWipes = 2, windowMin = 5) {
  const cutoff = nowMs - Math.max(1, windowMin) * 60_000;
  const recent = (wipeTimestamps || []).filter((ts) => ts >= cutoff);
  return {
    recentCount: recent.length,
    retreat: recent.length >= Math.max(1, maxWipes),
    trimmed: recent,
  };
}

/**
 * Escolhe o slug da hunt para retornar via ponte direta (`hunt.select`), suportando:
 * - retorno exato para a última hunt (`lastSlug`)
 * - recuo automático para uma rota mais fraca após wipes repetidos (`retreat: true`)
 * - fallback para a melhor hunt segura do catálogo se nenhuma anterior for conhecida
 */
function selectRecoverySlugFromCatalog(
  hunts,
  {
    trainerLevel = 1,
    pokeLevel = 1,
    unlockedSlugs = [],
    lastSlug = null,
    lastHunt = null,
    retreat = false,
  } = {}
) {
  const list = Array.isArray(hunts) ? hunts : [];
  const safePokeLv = Math.max(1, Number(pokeLevel) || 1);
  const safeTrainerLv = Math.max(safePokeLv, Number(trainerLevel) || safePokeLv);
  const unlocked = list
    .filter((h) => isCatalogHuntUnlocked(h, safeTrainerLv, unlockedSlugs))
    .sort((a, b) => (Number(b.nivel) || 1) - (Number(a.nivel) || 1));

  const currentObj = lastSlug ? list.find((h) => h.slug === lastSlug) : null;

  if (retreat) {
    if (unlocked.length === 0) {
      return lastSlug
        ? { slug: lastSlug, nome: lastHunt?.targetName || lastSlug, nivel: lastHunt?.targetLevel || safePokeLv }
        : null;
    }
    const prevLv = currentObj?.nivel ?? lastHunt?.targetLevel ?? safePokeLv;
    const ceiling = Math.max(1, Math.min(safePokeLv, prevLv - 1));
    const safer = unlocked.filter((h) => h.nivel <= ceiling && h.slug !== lastSlug);
    if (safer.length > 0) return safer[0];
    return unlocked[unlocked.length - 1];
  }

  // Sem recuo: se já temos o slug exato da última hunt, retorna direto para ele!
  if (lastSlug) {
    return currentObj || { slug: lastSlug, nome: lastHunt?.targetName || lastSlug, nivel: lastHunt?.targetLevel || safePokeLv };
  }

  if (unlocked.length === 0) return null;

  // Tenta casar pelo nome da última hunt vista no DOM
  if (lastHunt?.targetName) {
    const needle = normalizeText(lastHunt.targetName);
    const byName = unlocked.filter(
      (h) =>
        normalizeText(h.nome).includes(needle) ||
        (Array.isArray(h.especies) && h.especies.some((e) => normalizeText(e.nome) === needle))
    );
    if (byName.length > 0) {
      return (lastHunt.targetLevel && byName.find((h) => h.nivel === lastHunt.targetLevel)) || byName[0];
    }
  }

  // Sem histórico: escolhe a hunt liberada mais alta até o nível do Pokémon ativo
  const safePool = unlocked.filter((h) => h.nivel <= safePokeLv);
  return safePool[0] || unlocked[unlocked.length - 1];
}
function selectRecoveryCandidate(candidates, { lastHunt, lastMeta, pokeLevel, retreat = false } = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const safePokeLv = Number.isFinite(pokeLevel) ? pokeLevel : 1;

  if (retreat) {
    const prevLv = lastMeta?.areaLevel ?? lastHunt?.targetLevel ?? safePokeLv;
    const saferCeiling = Math.max(1, Math.min(safePokeLv, prevLv - 1));
    const safer = candidates.filter((c) => c.areaLevel <= saferCeiling);
    if (safer.length > 0) return safer[0];
    return candidates[candidates.length - 1];
  }

  if (lastMeta?.signature) {
    const bySig = candidates.find((c) => c.signature === lastMeta.signature);
    if (bySig) return bySig;
  }

  if (lastHunt?.targetName) {
    const needle = normalizeText(lastHunt.targetName);
    const byTarget = candidates.filter(
      (c) =>
        normalizeText(c.title).includes(needle) ||
        normalizeText(c.labelText).includes(needle) ||
        normalizeText(c.regionName).includes(needle)
    );
    if (byTarget.length > 0) {
      return (
        (lastHunt.targetLevel && byTarget.find((c) => c.areaLevel === lastHunt.targetLevel)) ||
        byTarget[0]
      );
    }
  }

  if (lastHunt?.targetLevel) {
    const byLevel = candidates.find((c) => c.areaLevel === lastHunt.targetLevel);
    if (byLevel) return byLevel;
  }

  const safeForPoke = candidates.filter((c) => c.areaLevel <= safePokeLv);
  return safeForPoke[0] || candidates[candidates.length - 1];
}
async function healTeamAtCenter(ctx) {
  const { config, state, dom } = ctx;
  if (!config.centerRecovery.autoHealClick) return false;

  // 1) Cura primária via Ponte WebSocket da página (`centro.curar` — mesmo comando da Enfermeira do <canvas>)
  if (state.bridge.socketReady) {
    // Caso todos tenham morrido mas ainda não esteja marcado noCentro, solicita ida ao Centro primeiro
    if (!state.bridge.noCentro && dom.isTeamAllDead()) {
      const lockLeft = Math.max(0, (state.bridge.centroLivreEm || 0) - Date.now());
      if (lockLeft > 0 && lockLeft < 6000) await dom.sleep(lockLeft + 150);
      ctx.sendBridgeCmd({ cmd: 'centro.ir' });
      await dom.waitFor(() => state.bridge.noCentro, 2200, 120, ctx.isAlive);
    }

    ctx.sendBridgeCmd({ cmd: 'centro.curar' });
    // Aguarda o servidor devolver o patch com HP restaurado
    await dom.waitFor(
      () => !state.bridge.teamAllDead && !dom.isTeamAllDead(),
      2000,
      120,
      ctx.isAlive
    );
    await dom.sleep(320);
    return true;
  }

  // 2) Fallback por botão DOM caso exista em alguma tela
  const healBtn =
    dom.findClickableByText('Curar no Centro') ||
    dom.findClickableByText('Curar Equipe') ||
    dom.findClickableByText('Curar');
  if (healBtn) {
    healBtn.click();
    await dom.sleep(450);
    return true;
  }

  return false;
}
function ensureNativeAutoReturnCheckbox(ctx) {
  const { config, dom } = ctx;
  if (!config.centerRecovery.keepNativeAutoReturn) return;
  const chk = dom.$(SEL.autoVoltarHuntChk);
  if (chk && chk.checked === false && dom.isInteractable(chk)) {
    chk.click();
  }
}
async function tickCenterRecovery(ctx, { immediate = false } = {}) {
  const { config, state, dom } = ctx;
  if (!immediate && (config.paused || !config.centerRecovery.enabled)) {
    state.centerDetectedAt = null;
    return;
  }
  if (state.modalLock || dom.isInSpecialArena()) return;
  // Se a ponte já está executando uma ida agendada ao Centro ("em fila"), deixa a fila concluir sem conflitar
  if (!immediate && state.bridge?.queue?.active) return;

  const hunt = dom.getCurrentHunt();
  if (hunt && !immediate) {
    state.wasInHunt = true;
    state.centerDetectedAt = null;
    state.manualCenterHold = false;
    ctx.rememberLastHunt(hunt, state.lastMarkerMeta);
    ensureNativeAutoReturnCheckbox(ctx);
    return;
  }

  if (state.manualCenterHold && !immediate) return;

  const atCenter = Boolean(state.bridge?.noCentro) || dom.isAtPokemonCenter() || dom.isTeamAllDead();
  if (!atCenter && !immediate) {
    state.centerDetectedAt = null;
    return;
  }

  // Quando a ponte está conectada, curar e voltar via WebSocket não mexe em modais da tela — nunca bloqueia por modal!
  if (!immediate && !state.bridge.socketReady && dom.getVisibleModal()) return;

  if (!state.bridge.socketReady) {
    ctx.sendBridgeCmd({ cmd: 'ping' });
    if (dom.isTeamAllDead()) {
      ctx.setNote('⚠️ Dê F5 na página do jogo (1x) para ativar a Enfermeira do Centro!');
      return;
    }
  }

  const now = Date.now();
  if (!state.centerDetectedAt) {
    state.centerDetectedAt = now;
    if (state.wasInHunt) {
      state.wasInHunt = false;
      state.stats.wipes++;
      state.wipeTimestamps.push(now);
      ctx.pushEvent('warn', '🏥 Time enviado ao Centro Pokémon — preparando cura e retorno...');
    }
  }

  const waitMs = immediate ? 0 : Math.max(2, Number(config.centerRecovery.idleWaitSec) || 5) * 1000;
  const elapsed = now - state.centerDetectedAt;
  if (elapsed < waitMs) {
    const leftSec = Math.ceil((waitMs - elapsed) / 1000);
    ctx.setNote(`🏥 No Centro — curando e voltando em ${leftSec}s...`);
    return;
  }

  // Throttle de retentativa automática (3.5s) caso a primeira tentativa ainda esteja em cooldown de combate
  if (!immediate && now - (state.lastCenterAttemptAt || 0) < 3500) {
    return;
  }
  state.lastCenterAttemptAt = now;

  await ctx.withModalLock(
    'Curando e voltando à hunt',
    async () => {
      // Passo 1: Curar a equipe na Enfermeira!
      await healTeamAtCenter(ctx);
      ensureNativeAutoReturnCheckbox(ctx);

      const poke = dom.getActivePokemon();
      const trainerLv = dom.getTrainerInfo()?.level ?? poke?.level ?? 1;

      const wipeCheck = shouldRetreatToSaferRoute(
        state.wipeTimestamps,
        Date.now(),
        config.centerRecovery.maxWipes,
        config.centerRecovery.wipeWindowMin
      );
      state.wipeTimestamps = wipeCheck.trimmed;
      const retreat = Boolean(config.centerRecovery.smartFallbackOnWipes && wipeCheck.retreat);

      // Passo 2A: Retorno direto via Ponte (`hunt.select`) — rápido, sem abrir modal e funciona até com aba minimizada!
      if (state.bridge.socketReady) {
        const lastSlug =
          state.bridge.lastActiveHuntSlug ||
          state.lastHunt?.slug ||
          state.bridge.huntSlug ||
          null;

        let chosenCatalogHunt = null;
        if ((retreat || !lastSlug) && state.bridge.hunts.length > 0 && poke) {
          const catalog = await loadSpeciesTypeCatalog();
          const prevObj = lastSlug ? state.bridge.hunts.find((h) => h.slug === lastSlug) : null;
          const prevLv = prevObj?.nivel ?? state.lastHunt?.targetLevel ?? (poke.level || 1);
          const safeCeiling = retreat
            ? Math.max(1, Math.min(trainerLv, poke.level || 1, prevLv - 1))
            : Math.max(1, Math.min(trainerLv, poke.level || 1));
          const ranked = rankHuntsForPokemon(state.bridge.hunts, poke, {
            trainerLevel: trainerLv,
            unlockedSlugs: state.bridge.huntsLiberadas,
            maxLevel: safeCeiling,
            focusMode: retreat ? 'seguro' : config.grind.focusMode,
            preferTypeAdvantage: config.grind.preferTypeAdvantage,
            excludeSlug: retreat ? lastSlug : null,
            byId: catalog.byId,
            byName: catalog.byName,
          });
          if (ranked.length > 0) chosenCatalogHunt = ranked[0];
        }
        if (!chosenCatalogHunt) {
          chosenCatalogHunt = selectRecoverySlugFromCatalog(state.bridge.hunts, {
            trainerLevel: trainerLv,
            pokeLevel: poke?.level ?? 1,
            unlockedSlugs: state.bridge.huntsLiberadas,
            lastSlug,
            lastHunt: state.lastHunt,
            retreat,
          });
        }

        if (chosenCatalogHunt?.slug) {
          const lockLeft = Math.max(0, (state.bridge.centroLivreEm || 0) - Date.now());
          if (lockLeft > 0 && lockLeft < 8000) await dom.sleep(lockLeft + 200);

          await dom.sleep(350);
          ctx.sendBridgeCmd({ cmd: 'hunt.select', slug: chosenCatalogHunt.slug });

          let entered = await dom.waitFor(
            () => !state.bridge.noCentro && Boolean(state.bridge.huntSlug),
            1600,
            120,
            ctx.isAlive
          );

          // Segunda tentativa rápida caso o servidor ainda estivesse processando a cura
          if (!entered && state.bridge.noCentro && ctx.isAlive()) {
            ctx.sendBridgeCmd({ cmd: 'centro.curar' });
            await dom.sleep(500);
            ctx.sendBridgeCmd({ cmd: 'hunt.select', slug: chosenCatalogHunt.slug });
            entered = await dom.waitFor(
              () => !state.bridge.noCentro && Boolean(state.bridge.huntSlug),
              1800,
              120,
              ctx.isAlive
            );
          }

          if (entered) {
            state.centerDetectedAt = null;
            state.stats.centerReturns++;
            if (retreat) {
              state.wipeTimestamps = [];
              ctx.pushEvent('info', `🛡️ Equipe curada + Recuo seguro -> ${chosenCatalogHunt.nome} (Nv ${chosenCatalogHunt.nivel})`);
            } else {
              ctx.pushEvent('ok', `⚔️ Equipe curada + Retorno à hunt -> ${chosenCatalogHunt.nome}`);
            }
            ctx.setNote(`De volta ao combate: ${chosenCatalogHunt.nome}`);
          } else {
            ctx.setNote('Aguardando liberação do Centro para reentrar na hunt...');
          }
          return;
        }
      }

      // Passo 2B: Fallback abrindo o Modal do Mapa via DOM (agora com a equipe já curada!)
      const modal = await openMapModal(ctx);
      if (!modal) {
        ctx.setNote(
          state.bridge.socketReady
            ? 'Centro: recarregue (F5) 1x para carregar a lista de rotas.'
            : '⚠️ Dê F5 na página do jogo 1x para conectar a Enfermeira!'
        );
        state.centerDetectedAt = Date.now();
        return;
      }

      let candidates = [];
      try {
        candidates = await collectMapCandidates(ctx, modal, {
          poke,
          maxLevelOverride: retreat
            ? Math.max(1, poke?.level ?? 1)
            : Math.max(poke?.level ?? 1, (state.lastHunt?.targetLevel ?? 1) + 5),
          useTypeAdvantage: retreat && config.grind.preferTypeAdvantage,
        });
        if (candidates.length === 0) {
          candidates = await collectMapCandidates(ctx, modal, {
            poke,
            maxLevelOverride: 99999,
            useTypeAdvantage: false,
          });
        }
      } finally {
        await dom.closeActiveModal();
      }

      const chosen = selectRecoveryCandidate(candidates, {
        lastHunt: state.lastHunt,
        lastMeta: state.lastMarkerMeta,
        pokeLevel: poke?.level ?? 1,
        retreat,
      });

      if (!chosen) {
        ctx.setNote('Centro: nenhuma rota liberada encontrada.');
        state.centerDetectedAt = Date.now();
        return;
      }

      const traveled = await travelToCandidate(ctx, chosen);
      state.centerDetectedAt = null;
      if (traveled) {
        state.stats.centerReturns++;
        if (retreat) state.wipeTimestamps = [];
        ctx.pushEvent(
          retreat ? 'info' : 'ok',
          `${retreat ? '🛡️ Recuo seguro' : '⚔️ Retorno do Centro'} -> ${chosen.regionName} (Nv ${chosen.areaLevel})`
        );
        ctx.setNote(`De volta ao combate: ${chosen.regionName} Nv ${chosen.areaLevel}`);
      } else {
        ctx.setNote('Tentando reentrar na hunt...');
      }
    },
    { force: immediate }
  );
}

// --- src/modules/xp-grind.js ---
function createSessionRecord(hunt, poke, snap = null, markerMeta = null, now = Date.now()) {
  return {
    huntKey: hunt ? hunt.key : 'Centro / Fora',
    targetName: hunt ? hunt.targetName : 'Nenhum',
    targetLevel: hunt ? hunt.targetLevel : null,
    markerMeta,
    pokemonName: poke ? poke.name : 'Desconhecido',
    pokemonLevel: poke ? poke.level : null,
    startedAt: now,
    startSnap: snap,
    latestSnap: snap,
    logKills: 0,
    logCaptures: 0,
    logXp: 0,
    logGold: 0,
    minHpPct: poke?.hpPercent ?? 100,
  };
}function computeLiveMetrics(session, now = Date.now()) {
  if (!session) {
    return {
      elapsedSec: 0,
      kills: 0,
      killsPerMin: 0,
      captures: 0,
      capturesPerHour: 0,
      xpPerMin: 0,
      xpPerHour: 0,
      goldPerHour: 0,
      safe: true,
      source: 'none',
    };
  }
  const elapsedSec = Math.max(1, Math.floor((now - session.startedAt) / 1000));
  const minutes = elapsedSec / 60;

  const a = session.startSnap;
  const b = session.latestSnap || a;
  const usePanel = Boolean(a && b);

  if (usePanel) {
    const dKills = Math.max(0, b.abates - a.abates);
    const panelCaps =
      b.capturas != null && a.capturas != null ? Math.max(0, b.capturas - a.capturas) : 0;
    const dCaptures = panelCaps > 0 ? panelCaps : session.logCaptures || 0;
    const dXp = Math.max(0, b.xpPokemon - a.xpPokemon);
    const dGold = Math.max(0, b.gold - a.gold);
    const dRevives = Math.max(0, b.revivesUsados - a.revivesUsados);
    const dPotions = Math.max(0, b.pocoesUsadas - a.pocoesUsadas);

    const killsPerMin = +(dKills / minutes).toFixed(2);
    const capturesPerHour = dCaptures > 0 ? +((dCaptures / minutes) * 60).toFixed(1) : 0;
    const xpPerMin = Math.round(dXp / minutes);
    const xpPerHour = b.xpPokemonH > 0 ? b.xpPokemonH : xpPerMin * 60;
    const goldPerHour = b.goldH > 0 ? b.goldH : Math.round((dGold / minutes) * 60);
    const safe = dRevives === 0 && dPotions / minutes <= 2 && session.minHpPct >= 25;

    return {
      elapsedSec,
      kills: dKills,
      killsPerMin,
      captures: dCaptures,
      capturesPerHour,
      xpPerMin,
      xpPerHour,
      goldPerHour,
      safe,
      source: 'painel',
    };
  }

  const killsPerMin = +(session.logKills / minutes).toFixed(2);
  const dCaptures = session.logCaptures || 0;
  const capturesPerHour = dCaptures > 0 ? +((dCaptures / minutes) * 60).toFixed(1) : 0;
  const xpPerMin = Math.round(session.logXp / minutes);
  return {
    elapsedSec,
    kills: session.logKills,
    killsPerMin,
    captures: dCaptures,
    capturesPerHour,
    xpPerMin,
    xpPerHour: xpPerMin * 60,
    goldPerHour: Math.round((session.logGold / minutes) * 60),
    safe: session.minHpPct >= 30,
    source: 'log',
  };
}function scoreHuntMetrics(metrics, focusMode = 'xp') {
  if (!metrics || metrics.kills <= 0) return 0;
  const safetyWeight = metrics.safe ? 1 : 0.2;
  if (focusMode === 'seguro') {
    return (metrics.killsPerMin * 120 + metrics.xpPerMin * 0.5) * (metrics.safe ? 1.2 : 0.1);
  }
  if (focusMode === 'equilibrado') {
    return (metrics.xpPerMin * 0.7 + (metrics.goldPerHour / 60) * 0.3) * safetyWeight;
  }
  return metrics.xpPerMin * safetyWeight;
}function tickTelemetry(ctx) {
  const { state, dom } = ctx;
  const hunt = dom.getCurrentHunt();
  const poke = dom.getActivePokemon();
  const snap = dom.readSessionPanel();

  if (!state.session) {
    state.session = createSessionRecord(hunt, poke, snap, state.lastMarkerMeta);
    return;
  }

  const currHuntKey = hunt ? hunt.key : 'Centro / Fora';
  const currPokeName = poke ? poke.name : state.session.pokemonName;

  if (currHuntKey !== state.session.huntKey || (poke && currPokeName !== state.session.pokemonName)) {
    saveSessionBenchmark(ctx);
    state.session = createSessionRecord(hunt, poke, snap, state.lastMarkerMeta);
    return;
  }

  if (poke) {
    state.session.pokemonLevel = poke.level;
    if (poke.hpPercent !== null && poke.hpPercent < state.session.minHpPct) {
      state.session.minHpPct = poke.hpPercent;
    }
  }

  if (snap) {
    if (!state.session.startSnap || snap.abates < state.session.startSnap.abates) {
      state.session.startSnap = snap;
      state.session.startedAt = Date.now();
    }
    state.session.latestSnap = snap;
  }
}function saveSessionBenchmark(ctx) {
  const { state, storage } = ctx;
  const s = state.session;
  if (!s || !s.huntKey || s.huntKey === 'Centro / Fora') return;
  const m = computeLiveMetrics(s);
  if (m.elapsedSec < 15 || m.kills < 2) return;

  const history = storage.getJson(STORAGE_KEYS.BENCHMARKS, {});
  const key = `${s.pokemonName}__${s.huntKey}`;
  history[key] = {
    pokemon: s.pokemonName,
    pokemonLevel: s.pokemonLevel,
    huntKey: s.huntKey,
    xpPerHour: m.xpPerHour,
    killsPerMin: m.killsPerMin,
    capturesPerHour: m.capturesPerHour,
    safe: m.safe,
    updatedAt: Date.now(),
  };
  storage.setJson(STORAGE_KEYS.BENCHMARKS, history);
}async function goToRecommendedSlug(ctx, slug, label = '') {
  const { state } = ctx;
  if (!slug) return false;
  if (!state.bridge.socketReady) {
    ctx.setNote('⚠️ Dê F5 no jogo (1x) para trocar de rota pelo painel.');
    return false;
  }
  state.manualCenterHold = false;
  ctx.sendBridgeCmd({ cmd: 'huntSwitch.queue', slug });
  ctx.setNote(`⏳ Agendando ida para ${label || slug}...`);
  return true;
}async function goQuickBestXpHunt(ctx) {
  const { config, state, dom } = ctx;
  return ctx.withModalLock(
    'Buscando Hunt XP',
    async () => {
      // Se estiver no Centro com time desmaiado, cura antes de tentar viajar!
      if (dom.isAtPokemonCenter() || dom.isTeamAllDead()) {
        await healTeamAtCenter(ctx);
      }

      const poke = dom.getActivePokemon();
      if (!poke) {
        ctx.setNote('Nenhum Pokémon ativo detectado.');
        return false;
      }

      const margin = config.grind.focusMode === 'seguro' ? 0 : config.grind.maxLevelAbovePoke;
      const trainerLv = dom.getTrainerInfo()?.level ?? poke.level;
      const maxLv = Math.max(1, Math.min(trainerLv, poke.level + margin));

      // 1) Motor Elemental via Catálogo do jogo (instantâneo, usa multiplicador real 5.5x / 2.5x / 1x / 0.333x!)
      if (state.bridge.socketReady && state.bridge.hunts.length > 0) {
        const catalog = await loadSpeciesTypeCatalog();
        const ranked = rankHuntsForPokemon(state.bridge.hunts, poke, {
          trainerLevel: trainerLv,
          unlockedSlugs: state.bridge.huntsLiberadas,
          maxLevel: maxLv,
          focusMode: config.grind.focusMode,
          preferTypeAdvantage: config.grind.preferTypeAdvantage,
          byId: catalog.byId,
          byName: catalog.byName,
        });
        const best = ranked[0];
        if (best) {
          const lockLeft = Math.max(0, (state.bridge.centroLivreEm || 0) - Date.now());
          if (lockLeft > 0 && lockLeft < 8000) {
            ctx.setNote(`Aguardando sair de combate (${(lockLeft / 1000).toFixed(1)}s)...`);
            await dom.sleep(lockLeft + 200);
          }
          ctx.sendBridgeCmd({ cmd: 'hunt.select', slug: best.slug });
          const entered = await dom.waitFor(
            () => state.bridge.huntSlug === best.slug && !state.bridge.noCentro,
            2600,
            120,
            ctx.isAlive
          );
          if (entered) {
            state.lastAdvancePokeLevel = poke.level;
            ctx.pushEvent('ok', `🚀 Melhor rota (${best.offMult}× dano): ${best.nome} (Nv ${best.nivel})`);
            ctx.setNote(`Farmando em ${best.nome} Nv ${best.nivel} (${best.offMult}× dano)`);
            return true;
          }
        }
      }

      // 2) Fallback via Modal do Mapa (DOM) caso o catálogo da ponte ainda não esteja carregado
      const modal = await openMapModal(ctx);
      if (modal) {
        let candidates = [];
        try {
          if (config.grind.preferTypeAdvantage && poke.types.length > 0) {
            candidates = await collectMapCandidates(ctx, modal, {
              poke,
              maxLevelOverride: maxLv,
              useTypeAdvantage: true,
            });
          }
          if (candidates.length === 0) {
            candidates = await collectMapCandidates(ctx, modal, {
              poke,
              maxLevelOverride: maxLv,
              useTypeAdvantage: false,
            });
          }
        } finally {
          await dom.closeActiveModal();
        }

        if (candidates.length > 0) {
          const best = candidates[0];
          ctx.setNote(`Indo para ${best.regionName} (Nv ${best.areaLevel})...`);
          const ok = await travelToCandidate(ctx, best);
          if (ok) {
            state.lastAdvancePokeLevel = poke.level;
            state.session = createSessionRecord(dom.getCurrentHunt(), dom.getActivePokemon(), dom.readSessionPanel(), best);
            ctx.pushEvent('ok', `🚀 Melhor rota selecionada: ${best.regionName} (Nv ${best.areaLevel})`);
            ctx.setNote(`Farmando em ${best.regionName} Nv ${best.areaLevel}`);
            return true;
          }
        }
      }

      ctx.setNote('Nenhuma rota compatível encontrada (ou em combate).');
      return false;
    },
    { force: true }
  );
}async function benchmarkBestXpHunt(ctx) {
  const { config, state, dom } = ctx;
  return ctx.withModalLock(
    'Testando Melhores Hunts',
    async () => {
      if (dom.isAtPokemonCenter() || dom.isTeamAllDead()) {
        await healTeamAtCenter(ctx);
      }

      const poke = dom.getActivePokemon();
      if (!poke) return null;

      const modal = await openMapModal(ctx);
      if (!modal) return null;

      let candidates = [];
      try {
        if (config.grind.preferTypeAdvantage && poke.types.length > 0) {
          candidates = await collectMapCandidates(ctx, modal, { poke, useTypeAdvantage: true });
        }
        if (candidates.length < 2) {
          const broad = await collectMapCandidates(ctx, modal, { poke, useTypeAdvantage: false });
          for (const c of broad) {
            if (!candidates.some((x) => x.signature === c.signature)) candidates.push(c);
          }
        }
      } finally {
        await dom.closeActiveModal();
      }

      const toTest = candidates.slice(0, 3);
      if (toTest.length === 0) {
        ctx.setNote('Sem rotas candidatas para testar.');
        return null;
      }

      const results = [];
      const secPerArea = Math.max(12, Math.min(60, Number(config.grind.benchmarkSec) || 22));

      for (let i = 0; i < toTest.length; i++) {
        if (!ctx.isAlive() || (config.capture.shinyGuard && state.shinyOnScreen)) break;
        const cand = toTest[i];
        ctx.setNote(`Medindo ${i + 1}/${toTest.length}: ${cand.regionName} Nv${cand.areaLevel}...`);

        const ok = await travelToCandidate(ctx, cand);
        if (!ok) continue;

        state.session = createSessionRecord(dom.getCurrentHunt(), dom.getActivePokemon(), dom.readSessionPanel(), cand);
        let aborted = false;
        const endAt = Date.now() + secPerArea * 1000;

        while (Date.now() < endAt && ctx.isAlive()) {
          await dom.sleep(1000);
          if (config.capture.shinyGuard && state.shinyOnScreen) return null;
          tickTelemetry(ctx);
          ctx.renderHud();
          const livePoke = dom.getActivePokemon();
          if (livePoke?.hpPercent !== null && livePoke.hpPercent < 25) {
            aborted = true;
            break;
          }
        }

        const metrics = computeLiveMetrics(state.session);
        const safe = !aborted && metrics.safe && metrics.kills > 0;
        const score = Math.round(scoreHuntMetrics({ ...metrics, safe }, config.grind.focusMode));
        results.push({ cand, metrics, safe, score });
      }

      if (results.length === 0) return null;
      results.sort((a, b) => b.score - a.score);
      const safeOnes = results.filter((r) => r.safe);
      const winner = (safeOnes.length > 0 ? safeOnes : results)[0];

      await travelToCandidate(ctx, winner.cand);
      state.lastAdvancePokeLevel = dom.getActivePokemon()?.level ?? poke.level;
      state.session = createSessionRecord(dom.getCurrentHunt(), dom.getActivePokemon(), dom.readSessionPanel(), winner.cand);
      ctx.pushEvent(
        'ok',
        `🏆 Campeã (${config.grind.focusMode}): ${winner.cand.regionName} Nv${winner.cand.areaLevel} (${winner.metrics.xpPerMin} XP/min)`
      );
      ctx.setNote(`Melhor Hunt: ${winner.cand.regionName} Nv${winner.cand.areaLevel}`);
      return winner;
    },
    { force: true }
  );
}async function tickAutoAdvanceHunt(ctx) {
  const { config, state, dom } = ctx;
  if (config.paused || !config.grind.autoAdvanceOnLevel) return;
  if (state.modalLock || dom.isInSpecialArena() || dom.getVisibleModal() || state.shinyOnScreen) return;
  if (!dom.getCurrentHunt()) return;

  const poke = dom.getActivePokemon();
  if (!poke?.level) return;

  if (state.lastAdvancePokeLevel === null) {
    state.lastAdvancePokeLevel = poke.level;
    return;
  }

  const step = Math.max(1, Number(config.grind.levelStep) || 5);
  if (poke.level >= state.lastAdvancePokeLevel + step && Date.now() - (state.lastAutoAdvanceAt || 0) >= 120_000) {
    state.lastAutoAdvanceAt = Date.now();
    state.lastAdvancePokeLevel = poke.level;
    ctx.pushEvent('info', `📈 ${poke.name} subiu +${step} níveis — avançando rota...`);
    await goQuickBestXpHunt(ctx);
  }
}

// --- src/modules/target-capture.js ---
const BALL_KEY_TO_IDX = { poke: 0, great: 1, super: 2, ultra: 3, beast: 4 };
const CAPTURE_WINDOW_10M_MS = 10 * 60 * 1000;
const CAPTURE_WINDOW_60M_MS = 60 * 60 * 1000;function createCaptureTracker(now = Date.now()) {
  return {
    startedAt: now,
    totalCaptures: 0,
    ballsThrown: 0,
    shiniesCaptured: 0,
    timestamps: [],
  };
}function recordCaptureEvent(ctx, { source = 'bridge', count = 1, isShiny = false, now = Date.now() } = {}) {
  const { state } = ctx;
  if (!state) return false;

  if (source === 'bridge') {
    state.lastBridgeCaptureAt = now;
  } else if (source === 'log') {
    const recentlyBridged = now - (state.lastBridgeCaptureAt || 0) < 2500;
    state.lastLogCaptureAt = now;
    if (recentlyBridged) return false;
  } else if (source === 'panel') {
    const recentlyHandled =
      now - (state.lastBridgeCaptureAt || 0) < 2500 ||
      now - (state.lastLogCaptureAt || 0) < 2500;
    if (recentlyHandled) return false;
  }

  const safeCount = Math.max(1, Math.floor(Number(count) || 1));
  if (state.stats) {
    state.stats.captures = (state.stats.captures || 0) + safeCount;
  }
  if (state.session) {
    state.session.logCaptures = (state.session.logCaptures || 0) + safeCount;
  }
  if (!state.captureTracker) {
    state.captureTracker = createCaptureTracker(now);
  }

  const tracker = state.captureTracker;
  tracker.totalCaptures += safeCount;
  if (isShiny) tracker.shiniesCaptured += 1;

  for (let i = 0; i < safeCount; i++) {
    tracker.timestamps.push(now);
  }
  const cutoff = now - CAPTURE_WINDOW_60M_MS;
  if (tracker.timestamps.length > 0 && tracker.timestamps[0] < cutoff) {
    tracker.timestamps = tracker.timestamps.filter((ts) => ts >= cutoff);
  }
  return true;
}function computeCaptureRateMetrics(tracker, now = Date.now()) {
  if (!tracker) {
    return {
      elapsedSec: 0,
      totalCaptures: 0,
      shiniesCaptured: 0,
      capturesPerHour: 0,
      recentCapturesPerHour: 0,
      last10mCaptures: 0,
      last60mCaptures: 0,
      ballsThrown: 0,
      catchRatePct: null,
    };
  }

  const elapsedSec = Math.max(1, Math.floor((now - tracker.startedAt) / 1000));
  const totalCaptures = Math.max(0, Number(tracker.totalCaptures) || 0);
  const capturesPerHour = totalCaptures > 0 ? +(totalCaptures / (elapsedSec / 3600)).toFixed(1) : 0;

  const ts = Array.isArray(tracker.timestamps) ? tracker.timestamps : [];
  const cutoff10m = now - CAPTURE_WINDOW_10M_MS;
  const cutoff60m = now - CAPTURE_WINDOW_60M_MS;
  let last10mCaptures = 0;
  let last60mCaptures = 0;
  for (const t of ts) {
    if (t <= now) {
      if (t >= cutoff60m) last60mCaptures++;
      if (t >= cutoff10m) last10mCaptures++;
    }
  }

  const recentWindowSec = Math.max(1, Math.min(elapsedSec, 600));
  const recentCapturesPerHour =
    last10mCaptures > 0 ? +(last10mCaptures / (recentWindowSec / 3600)).toFixed(1) : 0;

  const ballsThrown = Math.max(0, Number(tracker.ballsThrown) || 0);
  const catchRatePct =
    ballsThrown > 0 ? Math.min(100, Math.round((totalCaptures / ballsThrown) * 100)) : null;

  return {
    elapsedSec,
    totalCaptures,
    shiniesCaptured: Math.max(0, Number(tracker.shiniesCaptured) || 0),
    capturesPerHour,
    recentCapturesPerHour,
    last10mCaptures,
    last60mCaptures,
    ballsThrown,
    catchRatePct,
  };
}function isShinyCaidoButton(btn) {
  if (!btn) return false;
  const cls = (btn.className || '').toLowerCase();
  const txt = btn.textContent || '';
  return (
    cls.includes('shiny') ||
    btn.dataset?.shiny === '1' ||
    btn.dataset?.shiny === 'true' ||
    txt.includes('✨') ||
    normalizeText(txt).includes('shiny')
  );
}function getCaidoSpeciesName(btn) {
  if (!btn) return '';
  const whoEl = btn.querySelector?.(SEL.caidoWho);
  const raw = whoEl ? whoEl.textContent : btn.textContent;
  return extractSpeciesFromCaidoText(raw);
}function resolveBallOrder(captureCfg, { isShiny = false, targetLv = 1 } = {}) {
  if (isShiny) {
    const base = [4, 3, 2, 1, 0];
    const pref = BALL_KEY_TO_IDX[captureCfg.shinyBall];
    return pref !== undefined ? [pref, ...base.filter((i) => i !== pref)] : base;
  }
  const pref = BALL_KEY_TO_IDX[captureCfg.ballPref];
  if (pref !== undefined) {
    const base = [0, 1, 2, 3, 4];
    return [pref, ...base.filter((i) => i !== pref)];
  }
  return targetLv >= 25 ? [3, 2, 1, 0] : [0, 1, 2, 3];
}function shouldThrowAtCaido(captureCfg, { isShiny, speciesName }) {
  if (isShiny && captureCfg.shinyGuard) return true;
  if (!captureCfg.autoCatchEnabled && !captureCfg.targetModeEnabled) return false;

  const targets = parseTargetSpeciesList(captureCfg.targetSpecies);
  if (captureCfg.targetModeEnabled && targets.length > 0) {
    const isTarget = matchesTargetSpecies(speciesName, targets);
    if (isTarget) return true;
    if (captureCfg.targetOnlyCatch) return false;
  }

  return Boolean(captureCfg.autoCatchEnabled);
}function isPocketModeActive(ctx) {
  const { state, dom } = ctx || {};
  if (!dom) return false;
  const ativo = dom.$(SEL.ativoCard);
  if (ativo && dom.isVisible(ativo)) return false;
  if (state?.bridge?.hasState && !state.bridge.noCentro) return true;
  const docEl = dom.doc?.documentElement;
  const body = dom.doc?.body;
  const cls = `${docEl?.className || ''} ${body?.className || ''}`.toLowerCase();
  if (cls.includes('pocket') || cls.includes('economia') || cls.includes('compact')) return true;
  const caidos = dom.$(SEL.caidosList);
  return Boolean(caidos && !dom.isVisible(caidos));
}function isCaptureControlClickable(ctx, el) {
  const { dom } = ctx || {};
  if (!el || !dom) return false;
  if (dom.isInteractable(el)) return true;
  if (!isPocketModeActive(ctx)) return false;
  if (!el.isConnected || dom.isInsideHud(el)) return false;
  if (el.disabled || el.hidden || el.classList?.contains?.('hidden')) return false;
  if (el.getAttribute?.('aria-disabled') === 'true' || el.getAttribute?.('aria-hidden') === 'true') return false;
  return true;
}

function selectBestBallInDom(ctx, targetBtn) {
  const { config, dom } = ctx;
  const isShiny = isShinyCaidoButton(targetBtn);
  const targetLv = parseLevel(targetBtn?.textContent) ?? dom.getCurrentHunt()?.targetLevel ?? 1;
  const order = resolveBallOrder(config.capture, { isShiny, targetLv });

  const inv = dom.getBallInventory();
  let chosenIdx = -1;

  if (inv.chips && inv.chips.length > 0 && inv.counts) {
    const currentIdx = inv.chips.findIndex((c) => c.classList.contains('on'));
    for (const idx of order) {
      if (inv.chips[idx] && inv.counts[idx] > 0) {
        chosenIdx = idx;
        break;
      }
    }
    if (chosenIdx !== -1 && chosenIdx !== currentIdx && isCaptureControlClickable(ctx, inv.chips[chosenIdx])) {
      inv.chips[chosenIdx].click();
    }
  }

  const host = dom.$(SEL.caidosBallsHost);
  if (host) {
    const btns = dom.$$(SEL.caidosBallBtn, host);
    const byIdx = new Map();
    btns.forEach((btn, pos) => {
      const title = normalizeText(btn.getAttribute('title') || '');
      const img = normalizeText(dom.$('img', btn)?.getAttribute('src') || '');
      const m = BALL_MATCHERS.find((x) => title.includes(x.token) || img.includes(x.img));
      byIdx.set(m ? m.idx : pos, btn);
    });
    let btnToPick = chosenIdx !== -1 ? byIdx.get(chosenIdx) : null;
    if (!btnToPick) {
      for (const idx of order) {
        if (byIdx.has(idx)) {
          btnToPick = byIdx.get(idx);
          break;
        }
      }
    }
    if (btnToPick && !btnToPick.classList.contains('on') && isCaptureControlClickable(ctx, btnToPick)) {
      btnToPick.click();
    }
  }
}async function handleTargetCaptured(ctx, speciesName, capturedPokemon = null) {
  const { config, state, dom } = ctx;
  if (!config.capture.targetModeEnabled) return false;
  const targets = parseTargetSpeciesList(config.capture.targetSpecies);
  if (targets.length === 0) return false;
  if (!matchesTargetSpecies(speciesName, targets)) return false;

  const minRank = config.capture.targetMinRank || 'any';

  // Se há filtro de Rank mínimo, só avalia eventos vindos com os dados completos do Pokémon (ponte),
  // evitando que o log simples (#hud-log, sem IVs) dispare parada num Rank fraco.
  if (minRank !== 'any' && !capturedPokemon) {
    return false;
  }

  // Deduplicação de 1.5s caso o evento chegue tanto pela ponte quanto pelo #hud-log
  const now = Date.now();
  const dedupKey = capturedPokemon?.id != null ? String(capturedPokemon.id) : normalizeText(speciesName);
  if (
    state.lastTargetCaptureTs &&
    now - state.lastTargetCaptureTs < 1500 &&
    state.lastTargetCaptureName === dedupKey
  ) {
    return false;
  }
  state.lastTargetCaptureTs = now;
  state.lastTargetCaptureName = dedupKey;

  const rated = capturedPokemon ? ratePokemonStats(capturedPokemon) : null;
  const rankTag = rated && rated.rank !== '?' ? `Rank ${rated.rank}${rated.ivPct != null ? ` · IV ${rated.ivPct}%` : ''}` : '';

  if (minRank !== 'any') {
    if (!rated || !meetsMinRank(rated.rank, minRank)) {
      const gotTxt = rankTag || 'Rank desconhecido';
      ctx.pushEvent('info', `🎯 ${speciesName} capturado (${gotTxt}) — abaixo de ≥ ${minRank}, continuando...`);
      ctx.setNote(`${speciesName} (${gotTxt}) < ${minRank} — seguindo caça!`);
      return false;
    }
  }

  config.capture.targetCapturedCount = (Number(config.capture.targetCapturedCount) || 0) + 1;
  const goal = Math.max(1, Number(config.capture.targetGoalCount) || 1);
  ctx.saveConfig();

  const detailSuffix = rankTag ? ` [${rankTag}]` : '';
  ctx.pushEvent('ok', `🎯 Alvo capturado: ${speciesName}${detailSuffix} (${config.capture.targetCapturedCount}/${goal})!`);

  if (config.capture.targetCapturedCount < goal) {
    ctx.setNote(`Alvo ${speciesName}${detailSuffix}: ${config.capture.targetCapturedCount}/${goal}`);
    dom.playTone(988, 0.14);
    return false;
  }

  void dom.playChime([784, 988, 1175, 1568]);
  const action = config.capture.targetOnComplete || 'stop_capture';
  config.capture.targetModeEnabled = false;

  if (action === 'pause_all') {
    config.paused = true;
    ctx.saveConfig();
    ctx.pushEvent('ok', `🏁 Meta concluída (${speciesName})! Extensão pausada.`);
    ctx.setNote(`🎯 ${speciesName} capturado! Automação pausada.`);
  } else if (action === 'go_center') {
    config.capture.autoCatchEnabled = false;
    state.manualCenterHold = true;
    ctx.saveConfig();
    ctx.pushEvent('ok', `🏁 Meta concluída (${speciesName})! Na fila para ir ao Centro assim que sair de combate...`);
    ctx.setNote(`🎯 ${speciesName} capturado! Aguardando sair de combate p/ Centro...`);
    if (state.bridge?.socketReady) {
      ctx.sendBridgeCmd({ cmd: 'goCenter.queue' });
    } else {
      setTimeout(() => {
        const centerBtn =
          dom.findClickableByText('Centro Médico') ||
          dom.findClickableByText('Ir ao Centro') ||
          dom.findClickableByText('Centro');
        if (centerBtn && dom.isInteractable(centerBtn)) centerBtn.click();
      }, 3300);
    }
  } else {
    config.capture.autoCatchEnabled = false;
    ctx.saveConfig();
    ctx.pushEvent('ok', `🏁 Meta concluída (${speciesName})! Captura desligada, seguindo no XP.`);
    ctx.setNote(`🎯 ${speciesName} capturado! Seguindo apenas no XP.`);
  }

  ctx.renderHud();
  return true;
}function processCaidosContainer(ctx, container) {
  const { config, state, dom } = ctx;
  if (!ctx.isAlive() || config.paused || !container) return;

  const allBtns = dom.$$(SEL.caidoBtn, container).filter((btn) => isCaptureControlClickable(ctx, btn));
  const shinyBtns = allBtns.filter(isShinyCaidoButton);

  if (shinyBtns.length > 0) {
    state.shinyOnScreen = true;
    for (const b of shinyBtns) {
      const slotKey = b.dataset?.slot || b.textContent;
      if (!state.notifiedShinies.has(slotKey)) {
        state.notifiedShinies.add(slotKey);
        state.stats.shiniesSeen++;
        if (config.capture.shinySound) dom.playTone(1245, 0.25);
        const who = getCaidoSpeciesName(b) || 'Pokémon';
        ctx.pushEvent('shiny', `✨ SHINY EM CAMPO: ${who}!`);
        ctx.setNote(`✨ SHINY DETECTADO: ${who}!`);
      }
    }
  } else {
    state.shinyOnScreen = false;
  }

  const eligible = allBtns.filter((btn) =>
    shouldThrowAtCaido(config.capture, {
      isShiny: isShinyCaidoButton(btn),
      speciesName: getCaidoSpeciesName(btn),
    })
  );

  if (eligible.length === 0 || state.throwPending) return;
  if (dom.getVisibleModal() && !(config.capture.shinyGuard && shinyBtns.length > 0)) return;

  const inv = dom.getBallInventory();
  if (inv.total !== null && inv.total <= 0) {
    ctx.setNote('Sem Pokébolas no estoque!');
    if (config.capture.autoBuyEnabled) tickAutoBuyBalls(ctx, { force: false });
    return;
  }

  const now = Date.now();
  const shiniesFirst = eligible.filter(isShinyCaidoButton);
  const normals = eligible.filter((b) => !isShinyCaidoButton(b));
  const orderedNormals = config.capture.prioritizeExpiring
    ? [
        ...normals.filter((b) => b.classList?.contains('acabando')),
        ...normals.filter((b) => !b.classList?.contains('acabando')),
      ]
    : normals;
  const ordered = [...shiniesFirst, ...orderedNormals];

  const nextBtn = ordered.find((btn) => {
    const lastTry = parseInt(btn.dataset?.pihTriedAt || '0', 10) || 0;
    const retryMs = isShinyCaidoButton(btn) ? 1350 : 4200;
    return now - lastTry >= retryMs;
  });

  if (!nextBtn) return;

  const waitMs = Math.max(0, 1150 - (now - (state.lastThrowAt || 0))) + dom.randomDelay(70, 160);
  state.throwPending = true;

  state.throwTimer = setTimeout(() => {
    state.throwTimer = null;
    state.throwPending = false;
    if (!ctx.isAlive() || config.paused) return;
    if (!isCaptureControlClickable(ctx, nextBtn)) return;

    selectBestBallInDom(ctx, nextBtn);
    const species = getCaidoSpeciesName(nextBtn);
    if (nextBtn.dataset) nextBtn.dataset.pihTriedAt = String(Date.now());
    state.lastThrowAt = Date.now();
    state.lastThrownSpecies = species;
    state.lastThrownAt = Date.now();

    nextBtn.click();
    state.stats.ballsThrown++;
    if (state.captureTracker) {
      state.captureTracker.ballsThrown++;
    }

    if (state.observedCaidosNode) {
      processCaidosContainer(ctx, state.observedCaidosNode);
    }
  }, waitMs);
}function onCombatLogMutation(ctx, node) {
  const { state } = ctx;
  if (!ctx.isAlive() || !node || node.nodeType !== 1) return;
  const parsed = parseCombatLogEntry(node.textContent || '');
  if (!parsed) return;

  if (parsed.kind === 'kill') {
    if (state.session) {
      state.session.logKills++;
      state.session.logXp += parsed.xp;
      state.session.logGold += parsed.gold;
    }
  } else if (parsed.kind === 'capture') {
    recordCaptureEvent(ctx, { source: 'log', count: 1, isShiny: Boolean(parsed.isShiny) });
    const capturedSpecies = parsed.species || state.lastThrownSpecies || '';
    if (parsed.isShiny) {
      ctx.pushEvent('shiny', `✨ SHINY CAPTURADO: ${capturedSpecies || 'Pokémon'}!`);
    }
    if (capturedSpecies) {
      void handleTargetCaptured(ctx, capturedSpecies);
    }
  }
}function selectBestBallIdFromBridge(ctx, { isShiny = false, targetLv = 1 } = {}) {
  const { config, state, dom } = ctx;
  const order = resolveBallOrder(config.capture, { isShiny, targetLv });
  const balls = state?.bridge?.balls || {};
  const catalog = Array.isArray(state?.bridge?.ballCatalog) ? state.bridge.ballCatalog : [];

  const idxToBallId = new Map();
  for (const entry of catalog) {
    if (!entry || entry.id == null) continue;
    const normName = normalizeText(entry.nome || '');
    const matched = BALL_MATCHERS.find((m) => normName.includes(m.token) || normName.includes(m.key));
    if (matched) idxToBallId.set(matched.idx, Number(entry.id));
  }
  for (const m of BALL_MATCHERS) {
    if (!idxToBallId.has(m.idx)) idxToBallId.set(m.idx, m.idx + 1);
  }

  const hasBridgeCounts = Object.keys(balls).length > 0;
  if (hasBridgeCounts) {
    for (const idx of order) {
      const id = idxToBallId.get(idx);
      const qty = Number(balls[id] ?? balls[String(id)] ?? 0);
      if (id != null && qty > 0) return id;
    }
    return null;
  }

  const inv = dom?.getBallInventory?.();
  if (inv && Array.isArray(inv.counts)) {
    for (const idx of order) {
      if ((inv.counts[idx] || 0) > 0) return idxToBallId.get(idx) ?? idx + 1;
    }
    if (inv.total !== null && inv.total <= 0) return null;
  }

  return idxToBallId.get(order[0]) ?? 1;
}function processBridgeCaidos(ctx) {
  const { config, state, dom } = ctx;
  if (!ctx.isAlive() || config.paused) return false;
  if (!state.bridge?.socketReady) return false;

  // Se há botões de caído visíveis no DOM normal, deixa o fluxo DOM agir para evitar arremesso duplo
  const caidosNode = dom.$(SEL.caidosList);
  if (caidosNode) {
    const visibleDomBtns = dom.$$(SEL.caidoBtn, caidosNode).filter(dom.isInteractable);
    if (visibleDomBtns.length > 0) return false;
  }

  const now = Date.now();
  const rawCaidos = Array.isArray(state.bridge.caidos) ? state.bridge.caidos : [];
  const activeCaidos = rawCaidos.filter((c) => c && c.slot != null && (c.expiraEm || 0) > now);
  if (activeCaidos.length === 0) {
    if (!caidosNode || !dom.isVisible(caidosNode)) {
      state.shinyOnScreen = false;
    }
    return false;
  }

  const shinyCaidos = activeCaidos.filter((c) => Boolean(c.shiny));
  if (shinyCaidos.length > 0) {
    state.shinyOnScreen = true;
    for (const c of shinyCaidos) {
      const slotKey = `ws:${c.slot}`;
      if (!state.notifiedShinies.has(slotKey)) {
        state.notifiedShinies.add(slotKey);
        state.stats.shiniesSeen++;
        if (config.capture.shinySound) dom.playTone(1245, 0.25);
        const who = c.nome || 'Pokémon';
        ctx.pushEvent('shiny', `✨ SHINY EM CAMPO (Pocket): ${who}!`);
        ctx.setNote(`✨ SHINY DETECTADO: ${who}!`);
      }
    }
  } else {
    state.shinyOnScreen = false;
  }

  const eligible = activeCaidos.filter((c) =>
    shouldThrowAtCaido(config.capture, {
      isShiny: Boolean(c.shiny),
      speciesName: c.nome || '',
    })
  );

  if (eligible.length === 0 || state.throwPending) return false;
  if (dom.getVisibleModal() && !(config.capture.shinyGuard && shinyCaidos.length > 0)) return false;

  const shiniesFirst = eligible.filter((c) => Boolean(c.shiny));
  const normals = eligible.filter((c) => !c.shiny);
  const orderedNormals = config.capture.prioritizeExpiring
    ? [...normals].sort((a, b) => (a.expiraEm || 0) - (b.expiraEm || 0))
    : normals;
  const ordered = [...shiniesFirst, ...orderedNormals];

  if (!state.bridgeCaidoTriedAt) state.bridgeCaidoTriedAt = new Map();
  const nextCaido = ordered.find((c) => {
    const lastTry = state.bridgeCaidoTriedAt.get(String(c.slot)) || 0;
    const retryMs = c.shiny ? 1350 : 4200;
    return now - lastTry >= retryMs;
  });

  if (!nextCaido) return false;

  const ballId = selectBestBallIdFromBridge(ctx, {
    isShiny: Boolean(nextCaido.shiny),
    targetLv: nextCaido.level || dom.getCurrentHunt()?.targetLevel || 1,
  });
  if (ballId == null) {
    ctx.setNote('Sem Pokébolas no estoque!');
    if (config.capture.autoBuyEnabled) tickAutoBuyBalls(ctx, { force: false });
    return false;
  }

  const waitMs = Math.max(0, 1150 - (now - (state.lastThrowAt || 0))) + dom.randomDelay(70, 160);
  state.throwPending = true;

  state.throwTimer = setTimeout(() => {
    state.throwTimer = null;
    state.throwPending = false;
    if (!ctx.isAlive() || config.paused || !state.bridge?.socketReady) return;

    const currentStillAlive = (state.bridge.caidos || []).some(
      (c) => c && String(c.slot) === String(nextCaido.slot) && (c.expiraEm || 0) > Date.now()
    );
    if (!currentStillAlive) return;

    const chosenBallId = selectBestBallIdFromBridge(ctx, {
      isShiny: Boolean(nextCaido.shiny),
      targetLv: nextCaido.level || dom.getCurrentHunt()?.targetLevel || 1,
    });
    if (chosenBallId == null) {
      ctx.setNote('Sem Pokébolas no estoque!');
      return;
    }

    const thrownNow = Date.now();
    state.bridgeCaidoTriedAt.set(String(nextCaido.slot), thrownNow);
    state.lastThrowAt = thrownNow;
    state.lastThrownSpecies = nextCaido.nome || '';
    state.lastThrownAt = thrownNow;

    ctx.sendBridgeCmd({ cmd: 'ball.throw', ballId: chosenBallId, slot: nextCaido.slot });
    state.stats.ballsThrown++;
    if (state.captureTracker) {
      state.captureTracker.ballsThrown++;
    }

    if ((state.bridge.caidos || []).length > 1) {
      processBridgeCaidos(ctx);
    }
  }, waitMs);

  return true;
}function resolveAutoBuyBallChoice(ctx) {
  const { config, state, dom } = ctx || {};
  const cap = config?.capture || {};
  let key = cap.autoBuyBall || 'pref';
  if (key === 'pref') {
    const pref = cap.ballPref || 'auto';
    if (pref === 'auto') {
      const huntLv = dom?.getCurrentHunt?.()?.targetLevel ?? 1;
      key = huntLv >= 25 ? 'ultra' : 'poke';
    } else {
      key = pref;
    }
  }
  const matcher = BALL_MATCHERS.find((m) => m.key === key && m.key !== 'beast') || BALL_MATCHERS[0];
  const catalog = Array.isArray(state?.bridge?.ballCatalog) ? state.bridge.ballCatalog : [];
  const catEntry =
    catalog.find((b) => {
      const norm = normalizeText(b?.nome || '');
      return norm.includes(matcher.token) || norm.includes(matcher.key);
    }) ||
    catalog.find((b) => Number(b?.id) === matcher.idx + 1) ||
    null;

  const id = catEntry ? Number(catEntry.id) : matcher.idx + 1;
  const label = catEntry?.nome || matcher.label;
  const priceGold = catEntry ? Number(catEntry.priceGold) || 0 : 0;
  const compravel = catEntry ? Boolean(catEntry.compravel) : id >= 1 && id <= 4;

  const bridgeBalls = state?.bridge?.balls || {};
  let currentStock = null;
  if (Object.keys(bridgeBalls).length > 0) {
    currentStock = Number(bridgeBalls[id] ?? bridgeBalls[String(id)] ?? 0);
  } else {
    const inv = dom?.getBallInventory?.();
    if (inv && Array.isArray(inv.counts) && inv.counts[matcher.idx] != null) {
      currentStock = Number(inv.counts[matcher.idx]) || 0;
    }
  }

  return { id, key: matcher.key, label, priceGold, compravel, currentStock };
}function planAutoBuyBalls(ctx, { force = false } = {}) {
  const { config, state, dom } = ctx || {};
  const cap = config?.capture || {};
  const ball = resolveAutoBuyBallChoice(ctx);

  const minStock = Math.max(1, Math.floor(Number(cap.autoBuyMinStock) || 50));
  const targetStock = Math.max(minStock, Math.min(50000, Math.floor(Number(cap.autoBuyTargetStock) || 200)));
  const minReserve = Math.max(0, Math.floor(Number(cap.autoBuyMinGoldReserve) || 0));

  if (!ball.compravel) {
    return { shouldBuy: false, reason: 'not_buyable', ball };
  }

  if (!force && ball.currentStock !== null && ball.currentStock >= minStock) {
    return { shouldBuy: false, reason: 'stock_ok', ball, targetStock };
  }

  const needed = ball.currentStock !== null ? Math.max(0, targetStock - ball.currentStock) : targetStock;
  if (needed <= 0) {
    return { shouldBuy: false, reason: 'target_reached', ball, targetStock };
  }

  const gold =
    state?.bridge?.gold != null && Number.isFinite(Number(state.bridge.gold))
      ? Number(state.bridge.gold)
      : dom?.getTrainerInfo?.()?.gold ?? null;

  let qty = Math.min(5000, needed);
  if (ball.priceGold > 0 && gold != null) {
    const spendable = Math.max(0, gold - minReserve);
    const maxAffordable = Math.floor(spendable / ball.priceGold);
    if (maxAffordable <= 0) {
      return { shouldBuy: false, reason: 'no_gold', ball, gold, minReserve, targetStock };
    }
    qty = Math.min(qty, maxAffordable);
  }

  return {
    shouldBuy: true,
    reason: 'ok',
    ball,
    ballId: ball.id,
    ballLabel: ball.label,
    qty,
    targetStock,
    totalCost: ball.priceGold > 0 ? qty * ball.priceGold : 0,
    currentStock: ball.currentStock,
  };
}function tickAutoBuyBalls(ctx, { force = false, now = Date.now() } = {}) {
  const { config, state } = ctx || {};
  if (!ctx?.isAlive?.()) return { bought: 0 };
  if (!force && (config.paused || !config.capture.autoBuyEnabled)) return { bought: 0 };
  if (!state.bridge?.socketReady) {
    if (force) ctx.setNote('⚠️ Dê F5 no jogo (1x) para comprar Pokébolas pela ponte.');
    return { bought: 0 };
  }
  if (!force && now - (state.lastAutoBuyBallAt || 0) < 12_000) return { bought: 0 };

  const plan = planAutoBuyBalls(ctx, { force });
  if (!plan.shouldBuy) {
    if (force) {
      if (plan.reason === 'no_gold') {
        ctx.setNote(`Ouro insuficiente para comprar ${plan.ball.label} (respeitando reserva).`);
      } else if (plan.reason === 'not_buyable') {
        ctx.setNote(`${plan.ball.label} não é vendida por Ouro na loja.`);
      } else if (plan.reason === 'target_reached') {
        ctx.setNote(`Estoque de ${plan.ball.label} já atingiu o alvo (${plan.targetStock}).`);
      } else {
        ctx.setNote(`Estoque de ${plan.ball.label} já está suficiente.`);
      }
    }
    return { bought: 0, reason: plan.reason };
  }

  state.lastAutoBuyBallAt = now;
  ctx.sendBridgeCmd({ cmd: 'shop.buyBall', ballId: plan.ballId, qty: plan.qty });
  if (state.stats) {
    state.stats.ballsBought = (state.stats.ballsBought || 0) + plan.qty;
  }

  const costTxt = plan.totalCost > 0 ? ` (${formatCompactPt(plan.totalCost)} ouro)` : '';
  ctx.pushEvent('ok', `🛒 Auto-compra: +${plan.qty}× ${plan.ballLabel}${costTxt}`);
  ctx.setNote(`🛒 Comprando +${plan.qty}× ${plan.ballLabel}${costTxt}...`);
  ctx.renderHud?.();
  return { bought: plan.qty, ballId: plan.ballId, ballLabel: plan.ballLabel, totalCost: plan.totalCost };
}function ensureCaptureObservers(ctx) {
  const { config, state, dom } = ctx;
  if (!ctx.isAlive()) return;

  const caidosNode = dom.$(SEL.caidosList);
  if (caidosNode !== state.observedCaidosNode) {
    state.caidosObserver?.disconnect();
    state.caidosObserver = null;
    state.observedCaidosNode = null;
    if (caidosNode && typeof MutationObserver === 'function') {
      state.observedCaidosNode = caidosNode;
      state.caidosObserver = new MutationObserver(() => processCaidosContainer(ctx, caidosNode));
      state.caidosObserver.observe(caidosNode, { childList: true, subtree: false });
    }
  }
  if (state.observedCaidosNode && !config.paused) {
    processCaidosContainer(ctx, state.observedCaidosNode);
  }
  if (!config.paused) {
    processBridgeCaidos(ctx);
  }

  const logNode = dom.$(SEL.hudLog);
  if (logNode !== state.observedLogNode) {
    state.logObserver?.disconnect();
    state.logObserver = null;
    state.observedLogNode = null;
    if (logNode && typeof MutationObserver === 'function') {
      state.observedLogNode = logNode;
      state.logObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const added of m.addedNodes) onCombatLogMutation(ctx, added);
        }
      });
      state.logObserver.observe(logNode, { childList: true });
    }
  }

  const snap = dom.readSessionPanel();
  if (snap) {
    if (state.lastPanelCaptures !== null && snap.capturas > state.lastPanelCaptures) {
      const delta = snap.capturas - state.lastPanelCaptures;
      const recorded = recordCaptureEvent(ctx, { source: 'panel', count: delta });
      if (recorded) {
        if (
          config.capture.targetModeEnabled &&
          state.lastThrownSpecies &&
          Date.now() - (state.lastThrownAt || 0) < 7000
        ) {
          void handleTargetCaptured(ctx, state.lastThrownSpecies);
        }
      }
    }
    state.lastPanelCaptures = snap.capturas;
  }
}

// --- src/modules/team-trainer.js ---
/**
 * Escolhe qual Pokémon da equipe deve entrar em campo de acordo com o modo configurado:
 * - 'equilibrar': treina o Pokémon elegível de menor nível, mas resgata (troca pro mais forte) se o HP cair abaixo de rescueHpPct.
 * - 'sazonal': troca para o mais forte que possua o Tipo do Dia Sazonal.
 * - 'meta_nivel': treina o Pokémon ativo até atingir targetLevelCap, depois passa pro próximo abaixo da meta.
 */
function chooseNextTeamPokemon(team, active, teamCfg, { trainerLevel = null, huntLevel = 1, dayType = null } = {}) {
  if (!Array.isArray(team) || team.length < 2 || !active) return null;
  const mode = teamCfg?.rotationMode || 'off';
  if (mode === 'off') return null;

  const eligible = team.filter((p) => {
    if (p.hpPercent <= 0) return false;
    if (trainerLevel !== null && p.level > trainerLevel + 5) return false;
    return true;
  });
  if (eligible.length < 2) return null;

  const strongest = [...eligible].sort((a, b) => b.level - a.level || (b.power ?? 0) - (a.power ?? 0))[0];
  const activeRow = team.find((p) => p.isActive) || null;

  // Resgate automático de HP baixo em qualquer modo de treino!
  const rescueHp = Number(teamCfg.rescueHpPct) || 45;
  if (
    active.hpPercent !== null &&
    active.hpPercent < rescueHp &&
    strongest &&
    !strongest.isActive &&
    strongest.hpPercent >= 60
  ) {
    return { target: strongest, reason: `🛡️ Resgate: ${strongest.name} (${active.name} com ${active.hpPercent}% HP)` };
  }

  if (mode === 'sazonal') {
    if (!dayType || active.types?.includes(dayType)) return null;
    const matching = eligible
      .filter((p) => !p.isActive && p.types?.includes(dayType) && p.hpPercent >= (teamCfg.minTrainHpPct || 75))
      .sort((a, b) => b.level - a.level || (b.power ?? 0) - (a.power ?? 0));
    if (matching.length > 0) {
      return { target: matching[0], reason: `🌤️ Bônus do Dia (${dayType}): ${matching[0].name}` };
    }
    return null;
  }

  if (mode === 'meta_nivel') {
    const cap = Math.max(2, Number(teamCfg.targetLevelCap) || 25);
    if ((active.level ?? 1) < cap && (active.hpPercent === null || active.hpPercent >= rescueHp)) {
      return null; // Ainda treinando rumo à meta
    }
    const belowCap = eligible
      .filter((p) => !p.isActive && p.level < cap && p.hpPercent >= (teamCfg.minTrainHpPct || 75))
      .sort((a, b) => b.level - a.level); // pega o mais próximo de fechar a meta primeiro
    if (belowCap.length > 0) {
      return {
        target: belowCap[0],
        reason: `🎯 Meta Nv ${cap}: trocando para ${belowCap[0].name} (Nv ${belowCap[0].level})`,
      };
    }
    return null;
  }

  if (mode === 'equilibrar') {
    // Permite treinar qualquer colega vivo com HP >= minTrainHpPct (o resgate por HP baixo já protege contra morte!)
    const candidates = eligible
      .filter((p) => p.hpPercent >= (teamCfg.minTrainHpPct || 75))
      .sort((a, b) => a.level - b.level || (a.power ?? 0) - (b.power ?? 0));

    if (candidates.length > 0 && !candidates[0].isActive && candidates[0].level + 1 < (active.level ?? 1)) {
      return {
        target: candidates[0],
        reason: `⚖️ Equilibrar equipe: treinando ${candidates[0].name} (Nv ${candidates[0].level})`,
      };
    }
  }

  return null;
}

/**
 * Detecta quando colegas de nível mais baixo desmaiaram OU foram resgatados com HP baixo
 * (ficando no banco abaixo de minTrainHpPct) enquanto um carry forte (ex: Venusaur Nv 160)
 * continua segurando a rota sozinho, evitando que a diferença de nível cresça infinitamente.
 */
function shouldHealForDeadTeammates(team, teamCfg = {}) {
  if (!teamCfg?.healWhenAlliesDead) return null;
  if (!Array.isArray(team) || team.length < 2) return null;

  const rescueHp = Math.max(10, Number(teamCfg.rescueHpPct) || 45);
  const minTrainHp = Math.max(rescueHp, Number(teamCfg.minTrainHpPct) || 75);

  const isUnable = (p) => {
    const hp = Number(p.hpPercent);
    if (!Number.isFinite(hp)) return false;
    if (hp <= 0) return true;
    // Se caiu abaixo do resgate, ou está no banco abaixo do mínimo para voltar a treinar
    if (hp < rescueHp) return true;
    if (!p.isActive && hp < minTrainHp) return true;
    return false;
  };

  const alive = team.filter((p) => p && Number(p.hpPercent) > 0);
  const unable = team.filter((p) => p && isUnable(p));
  const ready = team.filter((p) => p && !isUnable(p));
  const dead = team.filter((p) => p && Number(p.hpPercent) <= 0);

  if (unable.length === 0 || alive.length === 0) return null;

  const mode = teamCfg.healAlliesMode || 'only_strongest_alive';
  if (mode === 'any_dead') {
    const woundedOnly = unable.length - dead.length;
    const statusTxt =
      dead.length > 0 && woundedOnly > 0
        ? `${dead.length} desmaiado(s) e ${woundedOnly} ferido(s)`
        : dead.length > 0
        ? `${dead.length} colega(s) desmaiado(s)`
        : `${woundedOnly} colega(s) resgatado(s) c/ HP baixo`;
    return {
      shouldHeal: true,
      deadCount: unable.length,
      reason: `🏥 ${statusTxt} — indo ao Centro curar p/ equilibrar XP!`,
    };
  }

  // Modo 'only_strongest_alive': se só restou 1 Pokémon apto (o carry) enquanto os outros morreram ou foram resgatados!
  if (ready.length <= 1 && alive.length >= 1) {
    const carry = ready[0] || alive[0];
    return {
      shouldHeal: true,
      deadCount: unable.length,
      reason: `🏥 Só ${carry.name} (Nv ${carry.level}) apto — indo ao Centro curar ${unable.length} colega(s)!`,
    };
  }

  if (teamCfg.rotationMode === 'meta_nivel') {
    const cap = Math.max(2, Number(teamCfg.targetLevelCap) || 25);
    const unableBelowCap = unable.filter((p) => (Number(p.level) || 1) < cap);
    const readyBelowCap = ready.filter((p) => (Number(p.level) || 1) < cap);
    if (unableBelowCap.length > 0 && readyBelowCap.length === 0) {
      return {
        shouldHeal: true,
        deadCount: unableBelowCap.length,
        reason: `🏥 Colegas abaixo da Meta Nv ${cap} sem HP p/ treinar — indo ao Centro curar!`,
      };
    }
  }

  return null;
}
function pickPostHealTrainee(teamDetails = [], teamCfg = {}) {
  const alive = (Array.isArray(teamDetails) ? teamDetails : []).filter(
    (p) => p && p.id != null && (p.hp == null || Number(p.hp) > 0)
  );
  if (alive.length < 2) return null;

  if (teamCfg.rotationMode === 'meta_nivel') {
    const cap = Math.max(2, Number(teamCfg.targetLevelCap) || 25);
    const belowCap = alive
      .filter((p) => (Number(p.level) || 1) < cap)
      .sort((a, b) => (Number(a.level) || 1) - (Number(b.level) || 1));
    if (belowCap.length > 0) return belowCap[0];
  }

  const sorted = [...alive].sort((a, b) => (Number(a.level) || 1) - (Number(b.level) || 1));
  return sorted[0] || null;
}
function evaluateEvolutionDialogRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, reason: 'requisitos não visíveis' };
  }
  if (rows.some((r) => /shiny/i.test(normalizeText(r.text)))) {
    return { ok: false, reason: 'usa Shiny Stone (protegido)' };
  }
  const missing = rows.filter((r) => !r.ok);
  if (missing.length > 0) {
    return { ok: false, reason: `falta ${missing.map((m) => m.text).join(', ')}` };
  }
  return { ok: true, reason: '' };
}
function tickTeamRotation(ctx) {
  const { config, state, dom } = ctx;
  if (config.paused || config.team.rotationMode === 'off') return;
  if (state.modalLock || dom.isInSpecialArena()) return;

  const now = Date.now();
  if (now - (state.lastTeamSwapAt || 0) < 9000) return;

  const active = dom.getActivePokemon();
  let team = dom.getTeamPokemons();
  if (team.length < 2 && Array.isArray(state.bridge?.teamDetails) && state.bridge.teamDetails.length >= 2) {
    const activeId = state.bridge.activeId;
    team = state.bridge.teamDetails.map((p) => ({
      id: p.id,
      name: p.nome || '',
      level: Number(p.level) || 1,
      power: 0,
      types: [],
      hpPercent: p.maxHp > 0 && p.hp != null ? Math.round((p.hp / p.maxHp) * 100) : 100,
      isActive: activeId != null && String(p.id) === String(activeId),
      el: null,
    }));
  }
  const hunt = dom.getCurrentHunt();
  const trainerLv = dom.getTrainerInfo()?.level ?? null;
  const dayType = dom.getSeasonalDayType();

  const decision = chooseNextTeamPokemon(team, active, config.team, {
    trainerLevel: trainerLv,
    huntLevel: hunt?.targetLevel ?? 1,
    dayType,
  });

  if (!decision?.target) return;

  const clickEl = decision.target.el ? dom.$(SEL.teamRowInfo, decision.target.el) || decision.target.el : null;
  if (clickEl && dom.isVisible(clickEl)) {
    clickEl.click();
  } else if (state.bridge?.socketReady && decision.target.id != null) {
    ctx.sendBridgeCmd({ cmd: 'team.active', pokemonId: decision.target.id });
  } else {
    return;
  }

  state.lastTeamSwapAt = now;
  state.stats.teamSwaps++;
  ctx.pushEvent('info', decision.reason);
  ctx.setNote(decision.reason);
}
function tickTeamHealCheck(ctx) {
  const { config, state, dom } = ctx;
  if (!state.alive || config.paused || !config.team.healWhenAlliesDead) return false;
  if (state.modalLock || dom.isInSpecialArena() || state.shinyOnScreen) return false;
  if (!state.bridge?.socketReady || state.bridge.noCentro || state.bridge.queue?.active) return false;

  const now = Date.now();
  // Cooldown mínimo de 25s entre viagens automáticas de cura de colegas
  if (now - (state.lastAllyHealAt || 0) < 25000) return false;

  const bridgeTeam = state.bridge.teamDetails || [];
  let team = [];
  if (bridgeTeam.length >= 2) {
    const activeId = state.bridge.activeId;
    team = bridgeTeam.map((p) => ({
      id: p.id,
      name: p.nome || '',
      level: Number(p.level) || 1,
      hpPercent: p.maxHp > 0 && p.hp != null ? Math.round((p.hp / p.maxHp) * 100) : 100,
      isActive: activeId != null && String(p.id) === String(activeId),
    }));
  } else {
    team = dom.getTeamPokemons();
  }

  const check = shouldHealForDeadTeammates(team, config.team);
  if (!check?.shouldHeal) return false;

  state.lastAllyHealAt = now;
  state.switchLowestAfterHeal = true;
  const returnSlug = state.bridge.huntSlug || state.bridge.lastActiveHuntSlug || state.lastHunt?.slug || null;
  ctx.sendBridgeCmd({ cmd: 'healTrip.start', slug: returnSlug });
  ctx.pushEvent('info', check.reason);
  ctx.setNote(check.reason);
  return true;
}
async function tickAutoEvolve(ctx) {
  const { config, state, dom } = ctx;
  if (config.paused || !config.team.autoEvolve) return;
  if (state.modalLock || dom.getVisibleModal() || dom.isInSpecialArena() || state.shinyOnScreen) return;
  if (Date.now() < (state.nextEvolveCheckAt || 0)) return;

  const evolveBtn = dom.$(SEL.btnEvoluir);
  if (!evolveBtn || !dom.isInteractable(evolveBtn)) return;

  const active = dom.getActivePokemon();
  if (!active || normalizeText(active.name) === 'eevee') {
    state.nextEvolveCheckAt = Date.now() + 300_000;
    return;
  }

  await ctx.withModalLock('Verificando evolução', async () => {
    state.nextEvolveCheckAt = Date.now() + 300_000;
    evolveBtn.click();

    const confirmBtn = await dom.waitFor(
      () => {
        const b = dom.$(SEL.confirmarSim);
        return b && dom.isInteractable(b) ? b : null;
      },
      2400,
      90,
      ctx.isAlive
    );

    if (!confirmBtn) {
      if (dom.getVisibleModal()) await dom.closeActiveModal();
      return;
    }

    const dialog = confirmBtn.closest('.modal-caixa') || dom.getVisibleModal();
    const rows = dialog
      ? dom.$$(SEL.dlgReq, dialog).map((r) => ({
          ok: !r.classList.contains('falta'),
          text: (r.textContent || '').replace(/\s+/g, ' ').trim(),
        }))
      : [];

    const verdict = evaluateEvolutionDialogRows(rows);
    if (!verdict.ok) {
      const cancelBtn = dom.$(SEL.confirmarNao);
      if (cancelBtn && dom.isInteractable(cancelBtn)) cancelBtn.click();
      await dom.sleep(220);
      if (dom.getVisibleModal()) await dom.closeActiveModal();
      return;
    }

    confirmBtn.click();
    await dom.sleep(360);
    state.nextEvolveCheckAt = Date.now() + 20_000;
    state.stats.evolutions++;
    ctx.pushEvent('ok', `✨ ${active.name} evoluiu com sucesso!`);
    ctx.setNote(`${active.name} evoluído!`);
  });
}

// --- src/modules/duplicate-keeper.js ---
const pauseMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DUPLICATE_CRITERIA = {
  rank: 'Melhor Rank / Nota',
  iv: 'Maior IV (%)',
  level: 'Maior Nível',
  potencia: 'Maior Potência',
};

function getSpeciesKey(pk) {
  if (!pk) return '';
  if (pk.speciesId != null && pk.speciesId !== '') return `sp:${pk.speciesId}`;
  const norm = normalizeText(pk.nome || pk.name || '');
  return norm ? `nm:${norm}` : '';
}

function getMetricVector(pk, criterion) {
  const rated = ratePokemonStats(pk);
  const rankScore = rated.score != null ? rated.score : rated.ivPct != null ? rated.ivPct : 0;
  const ivTotal = rated.ivTotal != null ? rated.ivTotal : 0;
  const level = Number(pk.level) || 1;
  const potencia = rated.potencia != null ? rated.potencia : 1;
  const nota = rated.nota != null ? rated.nota : 0;

  if (criterion === 'iv') {
    return [ivTotal, rankScore, nota, level, potencia];
  }
  if (criterion === 'level') {
    return [level, rankScore, ivTotal, nota, potencia];
  }
  if (criterion === 'potencia') {
    return [potencia, rankScore, ivTotal, nota, level];
  }
  // default: 'rank'
  return [rankScore, nota, ivTotal, potencia, level];
}
function comparePokemonsByCriterion(a, b, criterion = 'rank') {
  const va = getMetricVector(a, criterion);
  const vb = getMetricVector(b, criterion);
  for (let i = 0; i < va.length; i++) {
    if (vb[i] !== va[i]) return vb[i] - va[i];
  }
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

function formatMetricSummary(pk, criterion) {
  const rated = ratePokemonStats(pk);
  if (criterion === 'level') return `Nv ${pk.level || 1}`;
  if (criterion === 'iv') return rated.ivPct != null ? `IV ${rated.ivPct}%` : `Nv ${pk.level || 1}`;
  if (criterion === 'potencia') return `P${rated.potencia || 1} · Rank ${rated.rank}`;
  return `Rank ${rated.rank}${rated.nota != null ? ` (${rated.nota.toFixed(2)})` : ''}`;
}

/**
 * Planeja quais Pokémon repetidos devem ser guardados (enviados ao Depósito),
 * mantendo sempre o(s) mais forte(s) conforme o critério escolhido.
 */
function planDuplicateStorage({
  teamDetails = [],
  collectionDetails = [],
  activeId = null,
  options = {},
} = {}) {
  const scope = options.scope || 'team';
  const criterion = options.criterion || 'rank';
  const keepCount = Math.max(1, Math.floor(Number(options.keepCount) || 1));
  const protectShiny = options.protectShiny !== false;

  const actions = [];

  // 1. Repetidos na Equipe (6 slots) -> tirar os mais fracos do time (team.move slot: null)
  if (scope === 'team' || scope === 'both') {
    const teamList = Array.isArray(teamDetails) ? teamDetails.filter((p) => p && p.id != null) : [];
    const groups = new Map();
    for (const pk of teamList) {
      const key = getSpeciesKey(pk);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(pk);
    }

    let remainingTeamCount = teamList.length;
    let remainingAliveCount = teamList.filter((p) => p.hp == null || Number(p.hp) > 0).length;
    const removedIds = new Set();

    for (const group of groups.values()) {
      if (group.length <= keepCount) continue;
      const sorted = [...group].sort((a, b) => comparePokemonsByCriterion(a, b, criterion));
      const keptBest = sorted[0];
      const candidates = sorted.slice(keepCount);

      for (const pk of candidates) {
        if (protectShiny && pk.shiny) continue;
        if (pk.anunciado || pk.ehTeste) continue;

        // Nunca deixar a equipe vazia nem remover o último Pokémon vivo do time
        if (remainingTeamCount <= 1) continue;
        const isAlive = pk.hp == null || Number(pk.hp) > 0;
        if (isAlive && remainingAliveCount <= 1) continue;

        let switchActiveTo = null;
        if (activeId != null && String(pk.id) === String(activeId)) {
          const replacement =
            (keptBest && (keptBest.hp == null || Number(keptBest.hp) > 0) ? keptBest : null) ||
            teamList.find(
              (t) =>
                String(t.id) !== String(pk.id) &&
                !removedIds.has(String(t.id)) &&
                (t.hp == null || Number(t.hp) > 0)
            ) ||
            keptBest;
          if (!replacement || String(replacement.id) === String(pk.id)) continue;
          switchActiveTo = replacement.id;
        }

        removedIds.add(String(pk.id));
        remainingTeamCount -= 1;
        if (isAlive) remainingAliveCount -= 1;

        actions.push({
          kind: 'team_to_depot',
          pokemon: pk,
          keptBest,
          switchActiveTo,
          reason: `${formatMetricSummary(pk, criterion)} < ${formatMetricSummary(keptBest, criterion)}`,
        });
      }
    }
  }

  // 2. Repetidos na Coleção -> mover os mais fracos para o Depósito (colecao.mover para: 'depot')
  if (scope === 'collection' || scope === 'both') {
    const colList = Array.isArray(collectionDetails)
      ? collectionDetails.filter((p) => p && p.id != null && p.slot == null)
      : [];
    const groups = new Map();
    for (const pk of colList) {
      const key = getSpeciesKey(pk);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(pk);
    }

    for (const group of groups.values()) {
      if (group.length <= keepCount) continue;
      const sorted = [...group].sort((a, b) => comparePokemonsByCriterion(a, b, criterion));
      const keptBest = sorted[0];
      const candidates = sorted.slice(keepCount);

      for (const pk of candidates) {
        if (protectShiny && pk.shiny) continue;
        if (pk.anunciado || pk.ehTeste) continue;

        actions.push({
          kind: 'collection_to_depot',
          pokemon: pk,
          keptBest,
          switchActiveTo: null,
          reason: `${formatMetricSummary(pk, criterion)} < ${formatMetricSummary(keptBest, criterion)}`,
        });
      }
    }
  }

  return {
    actions,
    totalDuplicates: actions.length,
  };
}
function getPendingDuplicateCount(ctx) {
  const { config, state } = ctx;
  const plan = planDuplicateStorage({
    teamDetails: state.bridge?.teamDetails || [],
    collectionDetails: state.bridge?.collectionDetails || [],
    activeId: state.bridge?.activeId ?? null,
    options: {
      scope: config.team.duplicateScope || 'team',
      criterion: config.team.duplicateCriterion || 'rank',
      keepCount: config.team.duplicateKeepCount || 1,
      protectShiny: config.team.duplicateProtectShiny !== false,
    },
  });
  return plan.totalDuplicates;
}
async function runDuplicateStorage(ctx, { force = false } = {}) {
  const { config, state, dom, sendBridgeCmd } = ctx;
  if (!state.alive) return { moved: 0 };
  if (!force && (config.paused || !config.team.autoStoreDuplicates)) return { moved: 0 };
  if (state.duplicateRunBusy) return { moved: 0 };

  const now = Date.now();
  if (!force && now - (state.lastDuplicateRunAt || 0) < 12000) return { moved: 0 };
  if (!force && (dom.isInSpecialArena() || state.shinyOnScreen || state.bridge?.queue?.active)) {
    return { moved: 0 };
  }

  if (!state.bridge?.socketReady || !state.bridge?.hasState) {
    if (force) {
      ctx.setNote('Aguardando dados da conta — dê F5 (1x) para sincronizar.');
    }
    return { moved: 0 };
  }

  const plan = planDuplicateStorage({
    teamDetails: state.bridge.teamDetails || [],
    collectionDetails: state.bridge.collectionDetails || [],
    activeId: state.bridge.activeId ?? null,
    options: {
      scope: config.team.duplicateScope || 'team',
      criterion: config.team.duplicateCriterion || 'rank',
      keepCount: config.team.duplicateKeepCount || 1,
      protectShiny: config.team.duplicateProtectShiny !== false,
    },
  });

  if (plan.actions.length === 0) {
    if (force) {
      ctx.setNote('Nenhum Pokémon repetido mais fraco para guardar.');
    }
    return { moved: 0 };
  }

  if (state.bridge?.queue?.active) {
    if (force) ctx.setNote('Já existe uma ação em fila — aguarde concluir ou cancele.');
    return { moved: 0 };
  }

  state.duplicateRunBusy = true;
  state.lastDuplicateRunAt = now;
  let moved = 0;

  try {
    const batch = plan.actions.slice(0, 6);
    const teamOps = [];
    const colOps = [];
    const teamSummaries = [];

    for (const act of batch) {
      if (act.kind === 'team_to_depot') {
        if (act.switchActiveTo != null) {
          teamOps.push({ t: 'team.active', pokemonId: act.switchActiveTo });
        }
        teamOps.push({ t: 'team.move', pokemonId: act.pokemon.id, slot: null });
        teamSummaries.push(`${act.pokemon.nome} Nv ${act.pokemon.level} (${act.reason})`);
        moved += 1;
      } else if (act.kind === 'collection_to_depot') {
        colOps.push(act);
      }
    }

    // Coleção -> Depósito não precisa ir ao Centro Pokémon
    for (const act of colOps) {
      if (!state.alive) break;
      sendBridgeCmd({ cmd: 'colecao.mover', pokemonId: act.pokemon.id, para: 'depot' });
      moved += 1;
      state.stats.duplicatesStored = (state.stats.duplicatesStored || 0) + 1;
      ctx.pushEvent(
        'ok',
        `📦 Guardou ${act.pokemon.nome} Nv ${act.pokemon.level} (Coleção → Depósito: ${act.reason})`
      );
      await pauseMs(220);
    }

    // Equipe -> Depósito usa a fila segura do Centro Pokémon (sai de combate -> Centro -> guarda -> volta p/ hunt!)
    if (teamOps.length > 0) {
      state.stats.duplicatesStored = (state.stats.duplicatesStored || 0) + teamSummaries.length;
      const label = `Guardar repetido(s): ${teamSummaries.slice(0, 2).join(', ')}`;
      const returnSlug = state.bridge.noCentro
        ? null
        : state.bridge.huntSlug || state.bridge.lastActiveHuntSlug || null;
      sendBridgeCmd({ cmd: 'teamOps.queue', ops: teamOps, returnSlug, label });
      ctx.pushEvent('info', `📦 Na fila do Centro para guardar: ${teamSummaries.join(' · ')}`);
      ctx.setNote(
        state.bridge.noCentro
          ? `📦 Guardando ${teamSummaries.length} repetido(s) da equipe...`
          : `⏳ Na fila: indo ao Centro guardar ${teamSummaries.length} repetido(s) e voltar à hunt...`
      );
    } else if (moved > 0) {
      ctx.setNote(`📦 ${moved} Pokémon repetido(s) guardado(s)!`);
    }
  } finally {
    state.duplicateRunBusy = false;
    ctx.renderHud?.();
  }

  return { moved };
}

/**
 * Planeja promoções automáticas da Box/Coleção para a Equipe:
 * para cada Pokémon na Equipe, verifica se existe um exemplar da MESMA espécie
 * fora da equipe (Box/Depósito/Coleção) estritamente mais forte segundo o critério escolhido.
 */
function planBoxUpgradesForTeam({
  teamDetails = [],
  boxCandidates = [],
  activeId = null,
  options = {},
} = {}) {
  const criterion = options.criterion || 'rank';
  const protectShiny = options.protectShiny !== false;
  const skipBoxIds = options.skipBoxIds instanceof Set ? options.skipBoxIds : new Set();

  const teamList = Array.isArray(teamDetails) ? teamDetails.filter((p) => p && p.id != null) : [];
  const boxList = Array.isArray(boxCandidates)
    ? boxCandidates.filter(
        (p) =>
          p &&
          p.id != null &&
          p.slot == null &&
          !p.anunciado &&
          !p.ehTeste &&
          !skipBoxIds.has(String(p.id))
      )
    : [];

  if (teamList.length === 0 || boxList.length === 0) {
    return { upgrades: [], totalUpgrades: 0 };
  }

  // Agrupa candidatos do Box por espécie, ordenados do mais forte para o mais fraco
  const boxBySpecies = new Map();
  for (const pk of boxList) {
    // Nunca promover um Pokémon desmaiado para o lugar de um vivo
    if (pk.hp != null && Number(pk.hp) <= 0) continue;
    const key = getSpeciesKey(pk);
    if (!key) continue;
    if (!boxBySpecies.has(key)) boxBySpecies.set(key, []);
    boxBySpecies.get(key).push(pk);
  }
  for (const arr of boxBySpecies.values()) {
    arr.sort((a, b) => comparePokemonsByCriterion(a, b, criterion));
  }

  // Ordena a equipe do mais fraco para o mais forte dentro de cada espécie para melhorar primeiro o pior slot
  const usedBoxIds = new Set();
  const usedSlots = new Set(teamList.map((p) => Number(p.slot)).filter((s) => Number.isFinite(s) && s >= 0));
  const findFreeSlot = () => {
    for (let s = 0; s < 6; s++) {
      if (!usedSlots.has(s)) return s;
    }
    return null;
  };

  const upgrades = [];

  for (const teamPk of teamList) {
    if (protectShiny && teamPk.shiny) continue;
    const key = getSpeciesKey(teamPk);
    if (!key) continue;
    const candidates = boxBySpecies.get(key);
    if (!candidates || candidates.length === 0) continue;

    const bestBox = candidates.find((c) => !usedBoxIds.has(String(c.id)));
    if (!bestBox) continue;

    // Só promove se o exemplar do Box for ESTRITAMENTE mais forte no critério principal
    // (com margem mínima para evitar loop entre Pokémon com mesma nota / empate de arredondamento)
    const vBox = getMetricVector(bestBox, criterion);
    const vTeam = getMetricVector(teamPk, criterion);
    const minDelta = criterion === 'rank' ? 0.5 : 0.001;
    const strictlyBetterPrimary = vBox[0] > vTeam[0] + minDelta;
    if (!strictlyBetterPrimary) continue;
    if (criterion === 'rank') {
      const nBox = typeof bestBox.nota === 'number' ? bestBox.nota : null;
      const nTeam = typeof teamPk.nota === 'number' ? teamPk.nota : null;
      if (nBox != null && nTeam != null && nBox <= nTeam + 0.02) continue;
    }

    usedBoxIds.add(String(bestBox.id));
    const targetSlot = Number.isFinite(Number(teamPk.slot)) ? Number(teamPk.slot) : 0;
    const freeSlot = findFreeSlot();
    const isActive = activeId != null && String(teamPk.id) === String(activeId);

    // Se há slot livre (< 6 no time), coloca o novo antes de remover o antigo (100% seguro até com 1 Pokémon no time!)
    // Se o time está cheio (6 slots) e o substituído é o ativo, troca ativo temporariamente para outro vivo
    let tempActiveId = null;
    if (freeSlot == null && isActive) {
      const otherAlive = teamList.find(
        (t) => String(t.id) !== String(teamPk.id) && (t.hp == null || Number(t.hp) > 0)
      );
      if (!otherAlive) continue;
      tempActiveId = otherAlive.id;
    }

    upgrades.push({
      teamPokemon: teamPk,
      boxPokemon: bestBox,
      targetSlot,
      freeSlot,
      wasActive: isActive,
      tempActiveId,
      reason: `${formatMetricSummary(bestBox, criterion)} > ${formatMetricSummary(teamPk, criterion)}`,
    });
  }

  return {
    upgrades,
    totalUpgrades: upgrades.length,
  };
}

function getActiveSkipBoxIds(state) {
  const map = state?.failedBoxUpgradeUntil;
  const skip = new Set();
  if (!(map instanceof Map)) return skip;
  const now = Date.now();
  for (const [id, until] of map.entries()) {
    if (until > now) skip.add(id);
    else map.delete(id);
  }
  return skip;
}
function getPendingBoxUpgradeCount(ctx) {
  const { config, state } = ctx;
  const plan = planBoxUpgradesForTeam({
    teamDetails: state.bridge?.teamDetails || [],
    boxCandidates: state.bridge?.boxSameSpeciesCandidates || [],
    activeId: state.bridge?.activeId ?? null,
    options: {
      criterion: config.team.duplicateCriterion || 'rank',
      protectShiny: config.team.duplicateProtectShiny !== false,
      skipBoxIds: getActiveSkipBoxIds(state),
    },
  });
  return plan.totalUpgrades;
}
async function runBoxUpgrades(ctx, { force = false } = {}) {
  const { config, state, dom, sendBridgeCmd } = ctx;
  if (!state.alive) return { upgraded: 0 };
  if (!force && (config.paused || !config.team.autoUpgradeFromBox)) return { upgraded: 0 };
  if (state.duplicateRunBusy) return { upgraded: 0 };

  const now = Date.now();
  if (!force && now - (state.lastBoxUpgradeAt || 0) < 30000) return { upgraded: 0 };
  if (!force && (dom.isInSpecialArena() || state.shinyOnScreen || state.bridge?.queue?.active)) {
    return { upgraded: 0 };
  }

  if (!state.bridge?.socketReady || !state.bridge?.hasState) {
    if (force) {
      ctx.setNote('Aguardando dados da conta — dê F5 (1x) para sincronizar.');
    }
    return { upgraded: 0 };
  }

  if (force && state.failedBoxUpgradeUntil instanceof Map) {
    state.failedBoxUpgradeUntil.clear();
  }

  const plan = planBoxUpgradesForTeam({
    teamDetails: state.bridge.teamDetails || [],
    boxCandidates: state.bridge.boxSameSpeciesCandidates || [],
    activeId: state.bridge.activeId ?? null,
    options: {
      criterion: config.team.duplicateCriterion || 'rank',
      protectShiny: config.team.duplicateProtectShiny !== false,
      skipBoxIds: force ? new Set() : getActiveSkipBoxIds(state),
    },
  });

  if (plan.upgrades.length === 0) {
    if (force) {
      ctx.setNote('Sua equipe já tem os exemplares mais fortes do Box!');
    }
    return { upgraded: 0 };
  }

  if (state.bridge?.queue?.active) {
    if (force) ctx.setNote('Já existe uma ação em fila — aguarde concluir ou cancele.');
    return { upgraded: 0 };
  }

  state.duplicateRunBusy = true;
  state.lastBoxUpgradeAt = now;
  let upgraded = 0;

  try {
    // Monta os frames de troca e envia pela fila segura do Centro Pokémon
    // (aguarda sair de combate -> vai ao Centro -> cura -> troca o Pokémon do Box -> volta p/ hunt!)
    const batch = plan.upgrades.slice(0, 3);
    const ops = [];
    const summaries = [];
    const boxIds = [];

    for (const up of batch) {
      boxIds.push(String(up.boxPokemon.id));
      const needsCollectionMove = !up.boxPokemon.naColecao;
      // Se o exemplar mais forte ainda está no Depósito (fora da Coleção), move para a Coleção antes de colocar no time!
      if (needsCollectionMove) {
        ops.push({ t: 'colecao.mover', pokemonId: up.boxPokemon.id, para: 'colecao' });
      }
      if (up.freeSlot != null) {
        const moveInFrame = { t: 'team.move', pokemonId: up.boxPokemon.id, slot: up.freeSlot };
        if (needsCollectionMove) moveInFrame._requireInCollectionId = up.boxPokemon.id;
        ops.push(moveInFrame);
        if (up.wasActive) {
          ops.push({
            t: 'team.active',
            pokemonId: up.boxPokemon.id,
            _requireInTeamId: up.boxPokemon.id,
          });
        }
        // Só remove o Pokémon antigo do time SE o servidor confirmar que o mais forte realmente entrou!
        ops.push({
          t: 'team.move',
          pokemonId: up.teamPokemon.id,
          slot: null,
          _requireInTeamId: up.boxPokemon.id,
        });
      } else {
        if (up.tempActiveId != null) {
          ops.push({ t: 'team.active', pokemonId: up.tempActiveId });
        }
        const removeOldFrame = { t: 'team.move', pokemonId: up.teamPokemon.id, slot: null };
        if (needsCollectionMove) removeOldFrame._requireInCollectionId = up.boxPokemon.id;
        ops.push(removeOldFrame);
        ops.push({ t: 'team.move', pokemonId: up.boxPokemon.id, slot: up.targetSlot });
        if (up.wasActive) {
          ops.push({
            t: 'team.active',
            pokemonId: up.boxPokemon.id,
            _requireInTeamId: up.boxPokemon.id,
          });
        }
      }
      upgraded += 1;
      summaries.push(`${up.boxPokemon.nome} Nv ${up.boxPokemon.level} (${up.reason})`);
    }

    if (ops.length > 0) {
      state.stats.boxUpgrades = (state.stats.boxUpgrades || 0) + upgraded;
      const returnSlug = state.bridge.noCentro
        ? null
        : state.bridge.huntSlug || state.bridge.lastActiveHuntSlug || null;
      const label = `Promover do Box: ${summaries.slice(0, 2).join(', ')}`;
      sendBridgeCmd({ cmd: 'teamOps.queue', ops, boxIds, returnSlug, label });
      ctx.pushEvent('info', `⬆️ Na fila do Centro para promover do Box: ${summaries.join(' · ')}`);
      ctx.setNote(
        state.bridge.noCentro
          ? `⬆️ Promovendo ${upgraded} Pokémon do Box para a Equipe...`
          : `⏳ Na fila: saindo de combate p/ ir ao Centro trocar pelo mais forte do Box...`
      );
    }
  } finally {
    state.duplicateRunBusy = false;
    ctx.renderHud?.();
  }

  return { upgraded };
}

// --- src/modules/box-cleaner.js ---
const pauseCleanMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Pokédex oficial de Lendários, Míticos, Ultra Beasts e Paradoxos (Gen 1–9)
const LEGENDARY_MYTHICAL_DEX = new Set([
  // Gen 1
  144, 145, 146, 150, 151,
  // Gen 2
  243, 244, 245, 249, 250, 251,
  // Gen 3
  377, 378, 379, 380, 381, 382, 383, 384, 385, 386,
  // Gen 4
  480, 481, 482, 483, 484, 485, 486, 487, 488, 489, 490, 491, 492, 493,
  // Gen 5
  494, 638, 639, 640, 641, 642, 643, 644, 645, 646, 647, 648, 649,
  // Gen 6
  716, 717, 718, 719, 720, 721,
  // Gen 7 (Lendários, Míticos & Ultra Beasts)
  772, 773, 785, 786, 787, 788, 789, 790, 791, 792, 793, 794, 795, 796, 797, 798, 799, 800, 801, 802, 803, 804, 805, 806, 807, 808, 809,
  // Gen 8
  888, 889, 890, 891, 892, 893, 894, 895, 896, 897, 898, 905,
  // Gen 9 (Lendários, Míticos & Paradoxos especiais)
  1001, 1002, 1003, 1004, 1007, 1008, 1009, 1010, 1014, 1015, 1016, 1017, 1020, 1021, 1022, 1023, 1024, 1025,
]);
function baseDexFromSpeciesId(speciesId) {
  const id = Number(speciesId);
  if (!Number.isFinite(id) || id <= 0) return null;
  if (id >= 13000 && id < 14000) return id - 13000;
  if (id >= 14000 && id < 15000) return id % 1000;
  if (id > 9000 && id < 10000) return id - 9000;
  if (id >= 3000 && id < 4000) return id - 3000;
  if (id >= 4000 && id < 13000) return id % 1000;
  return id;
}
function isMegaSpeciesId(speciesId) {
  const id = Number(speciesId);
  if (!Number.isFinite(id) || id <= 0) return false;
  return (id >= 3000 && id < 4000) || (id > 9000 && id < 10000) || (id >= 13000 && id < 14000);
}

/**
 * Converte o índice compacto `state.bridge.pokemonMeta` em objetos completos de Pokémon
 * (incluindo os flags de proteção enviados pela ponte).
 */
function buildAllPokemonsFromMeta(pokemonMeta = {}) {
  const out = [];
  if (!pokemonMeta || typeof pokemonMeta !== 'object') return out;
  for (const [id, arr] of Object.entries(pokemonMeta)) {
    if (!Array.isArray(arr)) continue;
    const flags = Number(arr[11]) || 0;
    const ivsArr = Array.isArray(arr[9]) ? arr[9] : null;
    out.push({
      id: Number.isFinite(Number(id)) ? Number(id) : id,
      iv: arr[0],
      potencia: arr[1],
      qualidade: arr[2],
      nota: arr[3],
      shiny: Boolean(arr[4]),
      nome: arr[5] || '',
      level: Number(arr[6]) || 1,
      slot: arr[7] != null ? Number(arr[7]) : null,
      speciesId: arr[8] ?? null,
      ivs: ivsArr
        ? { hp: ivsArr[0], atk: ivsArr[1], def: ivsArr[2], spAtk: ivsArr[3], spDef: ivsArr[4], speed: ivsArr[5] }
        : null,
      naColecao: Boolean(arr[10]),
      anunciado: Boolean(flags & 1),
      ehTeste: Boolean(flags & 2),
      starter: Boolean(flags & 4),
      heldItemId: flags & 8 ? 1 : 0,
      mega: Boolean(flags & 16),
      hasTmOrRefino: Boolean(flags & 32),
      lendario: Boolean(flags & 64),
    });
  }
  return out;
}

/**
 * Retorna a lista de motivos pelos quais um Pokémon NÃO pode ser vendido na limpeza da Box.
 */
function getSellProtectionReasons(pk, { protectPotencia4 = true, rarityLookup = getSpeciesRarity } = {}) {
  const reasons = [];
  if (!pk || typeof pk !== 'object') return ['inválido'];

  if (pk.slot != null) reasons.push('equipe');
  if (pk.naColecao || pk.colecao || pk.travado) reasons.push('coleção');
  if (pk.anunciado || pk.ehTeste) reasons.push('anunciado');
  if (pk.shiny) reasons.push('shiny');
  if (pk.starter === true) reasons.push('inicial');
  if (Number(pk.heldItemId) > 0) reasons.push('item equipado');
  if (pk.hasTmOrRefino || pk.tmElemental || pk.zmove || pk.zMove || pk.tmAoe || pk.aoe) {
    reasons.push('TM/refino');
  }

  const spId = Number(pk.speciesId ?? pk.pokeId);
  const dex = baseDexFromSpeciesId(spId);
  const catalogRarity = typeof rarityLookup === 'function' ? rarityLookup(spId, pk.nome || '') : '';
  const rarity = String(pk.rarity || catalogRarity || '').toUpperCase();
  const isLegendOrMythic = Boolean(
    pk.lendario ||
      pk.mitico ||
      pk.legendary ||
      pk.mythic ||
      rarity === 'LEGENDARY' ||
      rarity === 'MYTHIC' ||
      (dex != null && LEGENDARY_MYTHICAL_DEX.has(dex))
  );
  if (isLegendOrMythic) reasons.push('lendário/mítico');

  if (pk.mega || pk.isMega || pk.megaDeDex != null || isMegaSpeciesId(spId)) {
    reasons.push('mega');
  }

  if ((Number(pk.level) || 1) > 100) reasons.push('nível > 100');

  if (protectPotencia4 && Number(pk.potencia) >= 4) {
    reasons.push(`P${Math.floor(Number(pk.potencia))}`);
  }

  return reasons;
}

function speciesGroupKey(pk) {
  if (pk.speciesId != null && pk.speciesId !== '') return `sp:${pk.speciesId}`;
  const norm = normalizeText(pk.nome || '');
  return norm ? `nm:${norm}` : `id:${pk.id}`;
}

/**
 * Planeja quais Pokémon do Depósito estão abaixo do Rank mínimo (`minKeepRank`) e podem ser vendidos
 * com segurança — sempre protegendo Equipe, Coleção, Shinies, Lendários, Míticos, Megas, P4/P5, etc.
 */
function planBoxCleanup(allPokemons = [], options = {}) {
  const minKeepRank = options.minKeepRank || 'A';
  const protectPotencia4 = options.protectPotencia4 !== false;
  const keepOnePerSpecies = options.keepOnePerSpecies !== false;
  const rarityLookup = options.rarityLookup || getSpeciesRarity;

  const list = Array.isArray(allPokemons) ? allPokemons.filter((p) => p && p.id != null) : [];
  if (list.length === 0) {
    return { toSell: [], protectedCount: 0, keptByRankCount: 0, keptSpeciesGuardCount: 0 };
  }

  // Se keepOnePerSpecies está ligado, identifica o melhor exemplar de cada espécie (entre Equipe + Coleção + Depósito)
  const bestIdBySpecies = new Map();
  if (keepOnePerSpecies) {
    const groups = new Map();
    for (const pk of list) {
      const k = speciesGroupKey(pk);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(pk);
    }
    for (const [k, group] of groups.entries()) {
      const sorted = [...group].sort((a, b) => {
        // Prioriza quem já está na Equipe ou Coleção para ser o "exemplar mantido"
        const locA = a.slot != null ? 2 : a.naColecao ? 1 : 0;
        const locB = b.slot != null ? 2 : b.naColecao ? 1 : 0;
        if (locB !== locA) return locB - locA;
        const rA = ratePokemonStats(a);
        const rB = ratePokemonStats(b);
        const nA = rA?.nota ?? (rA?.score ?? 0) / 40;
        const nB = rB?.nota ?? (rB?.score ?? 0) / 40;
        if (nB !== nA) return nB - nA;
        return (Number(b.level) || 1) - (Number(a.level) || 1);
      });
      if (sorted[0]) bestIdBySpecies.set(k, String(sorted[0].id));
    }
  }

  const toSell = [];
  let protectedCount = 0;
  let keptByRankCount = 0;
  let keptSpeciesGuardCount = 0;

  for (const pk of list) {
    // Só contabiliza proteção para Pokémon fora da equipe (no Depósito/Coleção)
    const reasons = getSellProtectionReasons(pk, { protectPotencia4, rarityLookup });
    if (reasons.length > 0) {
      if (pk.slot == null) protectedCount++;
      continue;
    }

    const rated = ratePokemonStats(pk);
    // Sem nota/score confiável: NUNCA vende às cegas!
    if (!rated || rated.score == null || rated.rank === '?') {
      protectedCount++;
      continue;
    }

    // Se atinge ou supera o Rank mínimo configurado, MANTÉM!
    if (meetsMinRank(rated.rank, minKeepRank)) {
      keptByRankCount++;
      continue;
    }

    // Se "Manter pelo menos 1 de cada espécie" estiver ligado e este for o melhor/único exemplar da espécie, MANTÉM!
    if (keepOnePerSpecies && bestIdBySpecies.get(speciesGroupKey(pk)) === String(pk.id)) {
      keptSpeciesGuardCount++;
      continue;
    }

    toSell.push({
      pokemon: pk,
      rated,
    });
  }

  // Vende primeiro os de menor nota/rank
  toSell.sort((a, b) => (a.rated.score ?? 0) - (b.rated.score ?? 0));

  return {
    toSell,
    protectedCount,
    keptByRankCount,
    keptSpeciesGuardCount,
  };
}
function getBoxCleanupPreview(ctx) {
  const { config, state } = ctx;
  const all = buildAllPokemonsFromMeta(state.bridge?.pokemonMeta || {});
  return planBoxCleanup(all, {
    minKeepRank: config.team.cleanBelowRank || 'A',
    protectPotencia4: config.team.cleanProtectPotencia4 !== false,
    keepOnePerSpecies: config.team.cleanKeepOnePerSpecies !== false,
  });
}
async function runBoxCleanup(ctx, { force = false } = {}) {
  const { config, state, dom, sendBridgeCmd } = ctx;
  if (!state.alive) return { sold: 0 };
  if (!force && (config.paused || !config.team.autoCleanBox)) return { sold: 0 };
  if (state.boxCleanBusy) return { sold: 0 };

  const now = Date.now();
  if (!force && now - (state.lastBoxCleanAt || 0) < 45000) return { sold: 0 };
  if (!force && (dom.isInSpecialArena() || state.shinyOnScreen || state.bridge?.queue?.active)) {
    return { sold: 0 };
  }

  if (!state.bridge?.socketReady || !state.bridge?.hasState) {
    if (force) ctx.setNote('Aguardando dados da conta — dê F5 (1x) para sincronizar.');
    return { sold: 0 };
  }

  const minKeepRank = config.team.cleanBelowRank || 'A';
  const plan = getBoxCleanupPreview(ctx);

  if (plan.toSell.length === 0) {
    if (force) {
      ctx.setNote(`Nenhum Pokémon elegível abaixo de Rank ${minKeepRank} no Depósito.`);
    }
    return { sold: 0 };
  }

  state.boxCleanBusy = true;
  state.lastBoxCleanAt = now;
  let sold = 0;

  try {
    const maxBatch = force ? 40 : 12;
    const batch = plan.toSell.slice(0, maxBatch);
    for (const item of batch) {
      if (!state.alive) break;
      const pid = Number(item.pokemon.id);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      sendBridgeCmd({ cmd: 'shop.sellPokemon', pokemonId: pid });
      sold += 1;
      state.stats.boxSold = (state.stats.boxSold || 0) + 1;
      await pauseCleanMs(160);
    }

    if (sold > 0) {
      const remaining = Math.max(0, plan.toSell.length - sold);
      const moreTxt = remaining > 0 ? ` (${remaining} restante(s))` : '';
      ctx.pushEvent(
        'ok',
        `🧹 Limpeza da Box: vendeu ${sold} Pokémon abaixo de Rank ${minKeepRank}${moreTxt}.`
      );
      ctx.setNote(`🧹 ${sold} Pokémon fraco(s) vendido(s) do Depósito!`);
    }
  } finally {
    state.boxCleanBusy = false;
    ctx.renderHud?.();
  }

  return { sold };
}

// --- src/modules/pokemon-exporter.js ---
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
function listOwnedSpeciesForExport(allPokemons = []) {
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
function getOwnedSpeciesOptions(ctx) {
  const all = buildAllPokemonsFromMeta(ctx.state.bridge?.pokemonMeta || {});
  return listOwnedSpeciesForExport(all);
}

/**
 * Filtra e ordena os Pokémon da conta para exportação (Markdown ou CSV).
 */
function filterPokemonsForExport(allPokemons = [], filters = {}) {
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
function formatPokemonsAsMarkdown(items = []) {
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
function formatPokemonsAsCsv(items = []) {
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
function getFilteredExportItems(ctx, filters) {
  const all = buildAllPokemonsFromMeta(ctx.state.bridge?.pokemonMeta || {});
  return filterPokemonsForExport(all, filters);
}
async function copyFilteredPokemonsToClipboard(ctx, filters) {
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
function downloadFilteredPokemonsCsv(ctx, filters) {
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

// --- src/modules/extras-qol.js ---
function applyEcoMode(doc, enabled) {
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
async function tickDailyPass(ctx, force = false) {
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
async function tickFreePrey(ctx, force = false) {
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
async function hopTopCatchRoute(ctx, force = false) {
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
async function goNextManualQueueHunt(ctx) {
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

// --- src/ui/hud-styles.js ---
const HUD_CSS = `
  :host {
    all: initial;
    position: fixed;
    z-index: 2147483640;
    font-family: 'Inter', 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif;
    font-size: 13px;
    color: #e2e8f0;
    user-select: none;
    -webkit-font-smoothing: antialiased;
  }
  * {
    box-sizing: border-box;
  }

  /* Custom sleek scrollbars */
  ::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  ::-webkit-scrollbar-track {
    background: rgba(15, 23, 42, 0.35);
    border-radius: 999px;
  }
  ::-webkit-scrollbar-thumb {
    background: rgba(148, 163, 184, 0.28);
    border-radius: 999px;
  }
  ::-webkit-scrollbar-thumb:hover {
    background: rgba(148, 163, 184, 0.48);
  }

  .panel {
    width: 540px;
    max-width: calc(100vw - 24px);
    background: linear-gradient(180deg, rgba(13, 19, 34, 0.96) 0%, rgba(8, 12, 23, 0.97) 100%);
    backdrop-filter: blur(18px) saturate(140%);
    -webkit-backdrop-filter: blur(18px) saturate(140%);
    border: 1px solid rgba(148, 163, 184, 0.2);
    border-radius: 16px;
    box-shadow:
      0 22px 54px rgba(0, 0, 0, 0.72),
      0 0 0 1px rgba(59, 130, 246, 0.12),
      inset 0 1px 0 rgba(255, 255, 255, 0.08);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    transition: box-shadow 0.2s ease;
  }

  /* Modo minimizado: pílula compacta e discreta */
  .panel.min {
    width: 268px;
    border-radius: 14px;
    box-shadow:
      0 12px 30px rgba(0, 0, 0, 0.6),
      inset 0 1px 0 rgba(255, 255, 255, 0.08);
  }
  .panel.min .tabs,
  .panel.min .body,
  .panel.min .foot,
  .panel.min .sum-metrics,
  .panel.min #sum-target-row {
    display: none !important;
  }
  .panel.min .head {
    padding: 8px 12px;
  }
  .panel.min .summary-bar {
    padding: 7px 12px 9px;
    border-bottom: none;
    background: rgba(15, 23, 42, 0.55);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 11px 14px;
    background: linear-gradient(135deg, rgba(30, 41, 59, 0.85) 0%, rgba(15, 23, 42, 0.92) 100%);
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    cursor: grab;
  }
  .head:active {
    cursor: grabbing;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 9px;
    font-weight: 700;
    font-size: 13.5px;
    letter-spacing: -0.15px;
    color: #f8fafc;
  }
  .brand-ver {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 999px;
    background: rgba(59, 130, 246, 0.18);
    border: 1px solid rgba(96, 165, 250, 0.35);
    color: #93c5fd;
    letter-spacing: 0.2px;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #22c55e;
    box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.2), 0 0 10px #22c55e;
    flex-shrink: 0;
  }
  .dot.paused {
    background: #f59e0b;
    box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.2), 0 0 10px #f59e0b;
  }
  .dot.shiny {
    background: #fde047;
    box-shadow: 0 0 0 3px rgba(253, 224, 71, 0.28), 0 0 14px #fde047;
  }
  .dot.center {
    background: #38bdf8;
    box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.22), 0 0 10px #38bdf8;
  }
  .head-btns {
    display: flex;
    gap: 6px;
  }
  .icon-btn {
    border: 1px solid rgba(148, 163, 184, 0.22);
    background: rgba(51, 65, 85, 0.45);
    color: #e2e8f0;
    height: 26px;
    min-width: 28px;
    padding: 0 8px;
    border-radius: 8px;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background 0.15s, border-color 0.15s, transform 0.1s;
  }
  .icon-btn:hover {
    background: rgba(71, 85, 105, 0.78);
    border-color: rgba(148, 163, 184, 0.42);
    color: #ffffff;
  }
  .icon-btn:active {
    transform: translateY(1px);
  }
  .icon-btn.pause-on {
    background: rgba(245, 158, 11, 0.25);
    border-color: rgba(251, 191, 36, 0.6);
    color: #fef3c7;
  }

  /* Summary dashboard */
  .summary-bar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 11px 14px;
    background: rgba(15, 23, 42, 0.52);
    border-bottom: 1px solid rgba(148, 163, 184, 0.12);
  }
  .sum-hero {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .sum-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    overflow: hidden;
  }
  .sum-item.wide {
    width: 100%;
  }
  .sum-lbl {
    font-size: 11px;
    font-weight: 600;
    color: #94a3b8;
    flex-shrink: 0;
  }
  .sum-val {
    font-size: 12px;
    color: #f8fafc;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: right;
  }
  .sum-val.center-tag {
    color: #38bdf8;
  }
  .sum-val.target-tag {
    color: #fbbf24;
  }
  .hp-mini {
    width: 100%;
    height: 6px;
    background: rgba(15, 23, 42, 0.9);
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 999px;
    overflow: hidden;
  }
  .hp-mini-fill {
    height: 100%;
    background: linear-gradient(90deg, #16a34a, #4ade80);
    border-radius: 999px;
    transition: width 0.28s ease;
    box-shadow: 0 0 8px rgba(74, 222, 128, 0.35);
  }
  .hp-mini-fill.low {
    background: linear-gradient(90deg, #dc2626, #f97316);
    box-shadow: 0 0 8px rgba(239, 68, 68, 0.45);
  }
  .sum-metrics {
    display: grid;
    grid-template-columns: 1.45fr 0.95fr 0.85fr 0.85fr;
    gap: 7px;
  }
  .cap-rate-val {
    color: #86efac;
  }
  .cap-stats-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
  }
  .pill-time {
    font-size: 10.5px;
    text-transform: none;
    letter-spacing: 0;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.65);
    border: 1px solid rgba(148, 163, 184, 0.18);
    color: #cbd5e1;
  }
  .metric-chip {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 9px;
    border-radius: 10px;
    background: rgba(30, 41, 59, 0.5);
    border: 1px solid rgba(148, 163, 184, 0.12);
    overflow: hidden;
  }
  .metric-chip .sum-lbl {
    font-size: 9.8px;
    text-transform: uppercase;
    letter-spacing: 0.45px;
    color: #64748b;
  }
  .metric-chip .sum-val {
    font-size: 11.8px;
    text-align: left;
  }
  .target-banner {
    padding: 6px 10px;
    border-radius: 9px;
    background: rgba(245, 158, 11, 0.12);
    border: 1px solid rgba(251, 191, 36, 0.35);
  }

  /* Segmented pill tabs (6 abas dedicadas) */
  .tabs {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 4px;
    padding: 7px 12px;
    background: rgba(9, 13, 24, 0.72);
    border-bottom: 1px solid rgba(148, 163, 184, 0.12);
  }
  .tab {
    border: 1px solid transparent;
    background: transparent;
    color: #94a3b8;
    padding: 7px 4px;
    border-radius: 10px;
    font-size: 11.2px;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.16s ease;
    white-space: nowrap;
  }
  .tab:hover {
    color: #f1f5f9;
    background: rgba(255, 255, 255, 0.05);
  }
  .tab.active {
    color: #ffffff;
    background: linear-gradient(135deg, rgba(37, 99, 235, 0.85), rgba(79, 70, 229, 0.85));
    border-color: rgba(147, 197, 253, 0.35);
    box-shadow: 0 4px 14px rgba(37, 99, 235, 0.32);
  }

  /* Scrollable body */
  .body {
    padding: 13px 15px;
    max-height: 620px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 11px;
  }
  .pane {
    display: none;
    flex-direction: column;
    gap: 11px;
  }
  .pane.active {
    display: flex;
  }

  /* Cards */
  .card {
    background: linear-gradient(180deg, rgba(30, 41, 59, 0.44) 0%, rgba(15, 23, 42, 0.56) 100%);
    border: 1px solid rgba(148, 163, 184, 0.15);
    border-radius: 12px;
    padding: 12px 13px;
    display: flex;
    flex-direction: column;
    gap: 9px;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
  }
  .card.highlight {
    border-color: rgba(251, 191, 36, 0.38);
    background: linear-gradient(180deg, rgba(251, 191, 36, 0.09) 0%, rgba(15, 23, 42, 0.62) 100%);
  }
  .card-title {
    font-size: 11.2px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.55px;
    color: #93c5fd;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding-bottom: 4px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.1);
  }
  .card-title > span:last-child:not(:first-child) {
    font-size: 10.5px;
    text-transform: none;
    letter-spacing: 0;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.65);
    border: 1px solid rgba(148, 163, 184, 0.18);
    color: #cbd5e1;
  }
  .card.highlight .card-title {
    color: #fcd34d;
    border-bottom-color: rgba(251, 191, 36, 0.16);
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .field label {
    font-size: 11px;
    font-weight: 600;
    color: #94a3b8;
  }

  input[type="text"],
  input[type="number"],
  select,
  textarea {
    width: 100%;
    background: rgba(10, 15, 28, 0.85);
    border: 1px solid rgba(148, 163, 184, 0.24);
    color: #f8fafc;
    border-radius: 9px;
    padding: 7px 10px;
    font-size: 12px;
    font-family: inherit;
    user-select: text;
    transition: border-color 0.15s, box-shadow 0.15s;
  }
  input:hover,
  select:hover,
  textarea:hover {
    border-color: rgba(148, 163, 184, 0.42);
  }
  input:focus,
  select:focus,
  textarea:focus {
    outline: none;
    border-color: #60a5fa;
    box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.22);
  }
  textarea {
    min-height: 58px;
    max-height: 130px;
    resize: vertical;
  }

  /* Modern sliding pill toggle switches */
  .tog {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(15, 23, 42, 0.56);
    border: 1px solid rgba(148, 163, 184, 0.14);
    cursor: pointer;
    font-size: 12px;
    color: #e2e8f0;
    transition: background 0.15s, border-color 0.15s;
  }
  .tog:hover {
    background: rgba(30, 41, 59, 0.65);
    border-color: rgba(148, 163, 184, 0.28);
  }
  .tog.on {
    background: rgba(16, 185, 129, 0.12);
    border-color: rgba(52, 211, 153, 0.38);
    color: #f8fafc;
  }
  .tog span.state {
    position: relative;
    width: 36px;
    height: 20px;
    border-radius: 999px;
    background: rgba(71, 85, 105, 0.72);
    border: 1px solid rgba(148, 163, 184, 0.28);
    font-size: 0;
    color: transparent;
    flex-shrink: 0;
    transition: background 0.18s ease, border-color 0.18s ease;
  }
  .tog span.state::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #cbd5e1;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.45);
    transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), background 0.18s ease;
  }
  .tog.on span.state {
    background: linear-gradient(135deg, #10b981, #22c55e);
    border-color: rgba(134, 239, 172, 0.55);
  }
  .tog.on span.state::after {
    transform: translateX(16px);
    background: #ffffff;
  }

  /* Buttons */
  .btn {
    border: 1px solid rgba(148, 163, 184, 0.24);
    background: rgba(51, 65, 85, 0.55);
    color: #f1f5f9;
    border-radius: 9px;
    padding: 8px 11px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    text-align: center;
    transition: background 0.15s, border-color 0.15s, transform 0.08s, box-shadow 0.15s;
  }
  .btn:hover {
    background: rgba(71, 85, 105, 0.82);
    border-color: rgba(148, 163, 184, 0.42);
  }
  .btn:active {
    transform: translateY(1px);
  }
  .btn.primary {
    background: linear-gradient(135deg, rgba(37, 99, 235, 0.85), rgba(59, 130, 246, 0.85));
    border-color: rgba(147, 197, 253, 0.45);
    color: #ffffff;
    box-shadow: 0 4px 12px rgba(37, 99, 235, 0.26);
  }
  .btn.primary:hover {
    background: linear-gradient(135deg, rgba(37, 99, 235, 1), rgba(59, 130, 246, 1));
    box-shadow: 0 6px 16px rgba(37, 99, 235, 0.38);
  }
  .btn.success {
    background: linear-gradient(135deg, rgba(16, 185, 129, 0.35), rgba(34, 197, 94, 0.3));
    border-color: rgba(52, 211, 153, 0.55);
    color: #ecfdf5;
  }
  .btn.warn {
    background: linear-gradient(135deg, rgba(217, 119, 6, 0.38), rgba(245, 158, 11, 0.32));
    border-color: rgba(251, 191, 36, 0.65);
    color: #fef3c7;
  }
  .btn.warn:hover {
    background: linear-gradient(135deg, rgba(217, 119, 6, 0.52), rgba(245, 158, 11, 0.45));
  }
  .btn.sm {
    padding: 6px 10px;
    font-size: 11.5px;
  }

  /* Team cards */
  .team-list {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 7px;
    max-height: 360px;
    overflow-y: auto;
    padding-right: 2px;
  }
  .team-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 9px 11px;
    border-radius: 10px;
    background: rgba(15, 23, 42, 0.68);
    border: 1px solid rgba(148, 163, 184, 0.16);
    font-size: 12px;
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s, transform 0.1s;
  }
  .team-item:hover {
    border-color: rgba(96, 165, 250, 0.5);
    background: rgba(30, 41, 59, 0.72);
  }
  .team-item.active {
    border-color: rgba(96, 165, 250, 0.72);
    background: linear-gradient(135deg, rgba(37, 99, 235, 0.2), rgba(15, 23, 42, 0.78));
    box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.25);
  }
  .team-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .team-left {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow: hidden;
    font-weight: 600;
    color: #f8fafc;
  }
  .rank-badge {
    font-size: 10.5px;
    font-weight: 800;
    padding: 2px 7px;
    border-radius: 6px;
    letter-spacing: 0.3px;
    flex-shrink: 0;
  }
  .rank-splus { background: rgba(250, 204, 21, 0.22); color: #fde047; border: 1px solid rgba(250, 204, 21, 0.65); }
  .rank-s { background: rgba(168, 85, 247, 0.24); color: #e9d5ff; border: 1px solid rgba(168, 85, 247, 0.6); }
  .rank-a { background: rgba(34, 197, 94, 0.22); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.55); }
  .rank-b { background: rgba(56, 189, 248, 0.2); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.5); }
  .rank-c { background: rgba(251, 146, 60, 0.2); color: #fdba74; border: 1px solid rgba(251, 146, 60, 0.5); }
  .rank-d { background: rgba(239, 68, 68, 0.22); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.55); }
  .rank-mid { background: rgba(148, 163, 184, 0.18); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.35); }

  .team-meta {
    font-size: 11px;
    color: #cbd5e1;
    line-height: 1.35;
  }
  .team-ivs {
    font-size: 10.5px;
    color: #94a3b8;
    font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
  }
  .team-verdict {
    font-size: 10.8px;
    color: #93c5fd;
  }
  .team-box-tip {
    font-size: 10.8px;
    color: #fde047;
    font-weight: 600;
  }
  .team-hp {
    font-size: 11px;
    color: #86efac;
    font-weight: 700;
    flex-shrink: 0;
  }
  .team-hp.low {
    color: #fca5a5;
  }

  /* Recommendations list */
  .rec-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 2px;
  }
  .rec-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 10px;
    border-radius: 9px;
    background: rgba(15, 23, 42, 0.66);
    border: 1px solid rgba(148, 163, 184, 0.14);
    font-size: 11.5px;
    transition: border-color 0.15s;
  }
  .rec-item:hover {
    border-color: rgba(96, 165, 250, 0.38);
  }
  .rec-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: hidden;
  }
  .rec-name {
    color: #f8fafc;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rec-sub {
    color: #94a3b8;
    font-size: 10.8px;
  }
  .mult-good { color: #4ade80; font-weight: 700; }
  .mult-bad { color: #f87171; font-weight: 700; }
  .mult-ok { color: #cbd5e1; font-weight: 600; }

  /* Events log */
  .events {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 145px;
    overflow-y: auto;
    font-size: 11.2px;
    background: rgba(10, 15, 28, 0.72);
    border: 1px solid rgba(148, 163, 184, 0.12);
    padding: 8px 10px;
    border-radius: 10px;
  }
  .ev {
    color: #cbd5e1;
    line-height: 1.4;
  }
  .ev.ok { color: #86efac; }
  .ev.warn { color: #fcd34d; }
  .ev.shiny { color: #fde047; font-weight: 700; }
  .ev.info { color: #93c5fd; }

  /* Comparator */
  .cmp-box {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 9px 10px;
    border-radius: 10px;
    background: rgba(10, 15, 28, 0.72);
    border: 1px solid rgba(148, 163, 184, 0.16);
  }
  .cmp-banner {
    font-size: 11.5px;
    font-weight: 700;
    padding: 6px 9px;
    border-radius: 8px;
    background: rgba(59, 130, 246, 0.14);
    border: 1px solid rgba(96, 165, 250, 0.35);
    color: #dbeafe;
    text-align: center;
  }
  .cmp-banner.win-a {
    background: rgba(34, 197, 94, 0.14);
    border-color: rgba(74, 222, 128, 0.42);
    color: #bbf7d0;
  }
  .cmp-banner.win-b {
    background: rgba(168, 85, 247, 0.16);
    border-color: rgba(192, 132, 252, 0.45);
    color: #e9d5ff;
  }
  .cmp-table {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .cmp-row {
    display: grid;
    grid-template-columns: 1fr 78px 1fr;
    align-items: center;
    gap: 6px;
    font-size: 11.2px;
    padding: 3px 4px;
    border-radius: 6px;
    background: rgba(30, 41, 59, 0.35);
  }
  .cmp-row .cmp-lbl {
    text-align: center;
    font-size: 10.2px;
    font-weight: 700;
    color: #94a3b8;
    text-transform: uppercase;
    letter-spacing: 0.3px;
  }
  .cmp-val-a {
    text-align: left;
    font-weight: 600;
    color: #cbd5e1;
  }
  .cmp-val-b {
    text-align: right;
    font-weight: 600;
    color: #cbd5e1;
  }
  .cmp-win {
    color: #4ade80 !important;
    font-weight: 800;
  }
  .cmp-lose {
    color: #94a3b8 !important;
  }
  .cmp-diff {
    font-size: 10px;
    font-weight: 700;
    margin-left: 4px;
    opacity: 0.9;
  }
  .cmp-iv-row {
    display: grid;
    grid-template-columns: 36px 1fr 44px 1fr 36px;
    align-items: center;
    gap: 6px;
    font-size: 10.8px;
    font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
  }
  .cmp-bar-wrap {
    height: 6px;
    background: rgba(15, 23, 42, 0.9);
    border-radius: 999px;
    overflow: hidden;
    display: flex;
  }
  .cmp-bar-wrap.left {
    justify-content: flex-end;
  }
  .cmp-bar-fill {
    height: 100%;
    border-radius: 999px;
    background: #64748b;
  }
  .cmp-bar-fill.win {
    background: linear-gradient(90deg, #22c55e, #4ade80);
  }
  .cmp-bar-fill.win-b {
    background: linear-gradient(90deg, #a855f7, #c084fc);
  }

  /* Capture History & Quality Tags */
  .cap-hist {
    display: flex;
    flex-direction: column;
    gap: 5px;
    max-height: 170px;
    overflow-y: auto;
    padding-right: 2px;
  }
  .cap-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 9px;
    border-radius: 9px;
    background: rgba(15, 23, 42, 0.68);
    border: 1px solid rgba(148, 163, 184, 0.14);
    font-size: 11.2px;
  }
  .cap-left {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: hidden;
  }
  .cap-top {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }
  .cap-sub {
    font-size: 10.2px;
    color: #94a3b8;
  }
  .cap-tag {
    font-size: 9.8px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 999px;
    white-space: nowrap;
  }
  .cap-tag.tag-top { background: rgba(250, 204, 21, 0.2); color: #fde047; border: 1px solid rgba(250, 204, 21, 0.5); }
  .cap-tag.tag-good { background: rgba(34, 197, 94, 0.2); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.48); }
  .cap-tag.tag-mid { background: rgba(148, 163, 184, 0.16); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.35); }
  .cap-tag.tag-weak { background: rgba(239, 68, 68, 0.18); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.42); }
  .cap-tag.tag-shiny { background: rgba(253, 224, 71, 0.28); color: #fef08a; border: 1px solid rgba(250, 204, 21, 0.75); }

  /* Stat Guide Grid */
  .guide-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 7px;
  }
  .guide-item {
    padding: 7px 9px;
    border-radius: 9px;
    background: rgba(15, 23, 42, 0.65);
    border: 1px solid rgba(148, 163, 184, 0.14);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .guide-item b {
    font-size: 11px;
    color: #93c5fd;
  }
  .guide-item span {
    font-size: 10.4px;
    color: #cbd5e1;
    line-height: 1.35;
  }
  .guide-tip {
    font-size: 10.6px;
    color: #fcd34d;
    background: rgba(251, 191, 36, 0.08);
    border: 1px solid rgba(251, 191, 36, 0.25);
    border-radius: 8px;
    padding: 6px 9px;
    line-height: 1.35;
  }
  .cmp-sub {
    display: block;
    font-size: 8.8px;
    font-weight: 500;
    color: #64748b;
    text-transform: none;
    letter-spacing: 0;
  }

  /* Export species chips */
  .exp-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 2px;
  }
  .exp-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border-radius: 999px;
    background: rgba(59, 130, 246, 0.2);
    border: 1px solid rgba(96, 165, 250, 0.45);
    color: #dbeafe;
    font-size: 11px;
    font-weight: 600;
  }
  .exp-chip button {
    border: none;
    background: transparent;
    color: #93c5fd;
    font-size: 12px;
    font-weight: 800;
    line-height: 1;
    cursor: pointer;
    padding: 0 2px;
  }
  .exp-chip button:hover {
    color: #fca5a5;
  }

  /* Footer status bar */
  .foot {
    padding: 9px 14px;
    font-size: 11.2px;
    font-weight: 500;
    color: #93c5fd;
    background: rgba(8, 12, 23, 0.92);
    border-top: 1px solid rgba(148, 163, 184, 0.14);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
`;

// --- src/ui/game-overlays.js ---
const INLINE_STYLE_ID = 'pih-inline-badges-style';
const BADGE_CLASS = 'pih-inline-badge';

let isMutating = false;
const overlayObservers = new Map(); // key -> { node, observer }

const INLINE_CSS = `
  .${BADGE_CLASS} {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin-left: 5px;
    padding: 1px 5px;
    border-radius: 4px;
    font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
    font-size: 10px;
    font-weight: 800;
    line-height: 1.25;
    letter-spacing: 0.2px;
    vertical-align: middle;
    white-space: nowrap;
    cursor: help;
  }
  .${BADGE_CLASS}.rank-splus { background: rgba(250, 204, 21, 0.25); color: #fde047; border: 1px solid rgba(250, 204, 21, 0.7); }
  .${BADGE_CLASS}.rank-s { background: rgba(168, 85, 247, 0.26); color: #e9d5ff; border: 1px solid rgba(168, 85, 247, 0.65); }
  .${BADGE_CLASS}.rank-a { background: rgba(34, 197, 94, 0.24); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.6); }
  .${BADGE_CLASS}.rank-b { background: rgba(56, 189, 248, 0.22); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.55); }
  .${BADGE_CLASS}.rank-c { background: rgba(251, 146, 60, 0.22); color: #fdba74; border: 1px solid rgba(251, 146, 60, 0.55); }
  .${BADGE_CLASS}.rank-d { background: rgba(239, 68, 68, 0.25); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.6); }
  .${BADGE_CLASS}.rank-mid { background: rgba(148, 163, 184, 0.2); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.4); }
  .${BADGE_CLASS}.box-tip { background: rgba(234, 179, 8, 0.24); color: #fef08a; border: 1px solid rgba(250, 204, 21, 0.65); font-size: 9.5px; }
  .${BADGE_CLASS}.mult-good { background: rgba(34, 197, 94, 0.24); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.6); }
  .${BADGE_CLASS}.mult-ok { background: rgba(148, 163, 184, 0.2); color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.45); }
  .${BADGE_CLASS}.mult-bad { background: rgba(239, 68, 68, 0.26); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.65); }
  .${BADGE_CLASS}.catch-strip {
    position: absolute;
    display: inline-flex;
    align-items: center;
    background: rgba(20, 14, 24, 0.88);
    color: #f1f5f9;
    border: 1px solid rgba(168, 130, 150, 0.45);
    border-radius: 8px;
    box-shadow: 0 3px 10px rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(4px);
    gap: 6px;
    margin-left: 0;
    padding: 4px 9px;
    font-size: 11px;
    font-weight: 700;
    line-height: 1.25;
    flex-wrap: wrap;
    max-width: calc(100% - 220px);
    pointer-events: auto;
  }
  .${BADGE_CLASS}.catch-strip .cb-mult {
    padding: 1px 5px;
    border-radius: 4px;
    font-size: 10.5px;
    font-weight: 800;
  }
  .${BADGE_CLASS}.catch-strip .cb-mult.mult-good { background: rgba(34, 197, 94, 0.24); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.6); }
  .${BADGE_CLASS}.catch-strip .cb-mult.mult-ok { background: rgba(148, 163, 184, 0.2); color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.45); }
  .${BADGE_CLASS}.catch-strip .cb-mult.mult-bad { background: rgba(239, 68, 68, 0.26); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.65); }
  .${BADGE_CLASS}.catch-strip .cb-sp { color: #fde68a; font-weight: 800; }
  .${BADGE_CLASS}.catch-strip .cb-poke { color: #fca5a5; }
  .${BADGE_CLASS}.catch-strip .cb-great { color: #7dd3fc; }
  .${BADGE_CLASS}.catch-strip .cb-super { color: #86efac; }
  .${BADGE_CLASS}.catch-strip .cb-ultra { color: #fde047; }
  .${BADGE_CLASS}.catch-strip .cb-beast { color: #e9d5ff; }
  .${BADGE_CLASS}.pih-box-corner {
    position: absolute;
    top: 6px;
    left: 6px;
    margin-left: 0;
    z-index: 4;
    pointer-events: auto;
    backdrop-filter: blur(3px);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.6);
    font-size: 10.5px;
    padding: 2px 6px;
  }
  .${BADGE_CLASS}.pih-box-corner-right {
    position: absolute;
    top: 6px;
    right: 6px;
    margin-left: 0;
    z-index: 4;
    pointer-events: auto;
    backdrop-filter: blur(3px);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.6);
    font-size: 10.5px;
    padding: 2px 6px;
  }
`;

function ensureInlineStyles(doc) {
  if (!doc || doc.getElementById(INLINE_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = INLINE_STYLE_ID;
  style.textContent = INLINE_CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

function disconnectOverlayObservers() {
  for (const entry of overlayObservers.values()) {
    try {
      entry.observer.disconnect();
    } catch {
      // ignore
    }
  }
  overlayObservers.clear();
}

function ensureObserverOn(key, node, onChange, opts = { childList: true, subtree: true }) {
  if (typeof MutationObserver !== 'function') return;
  const existing = overlayObservers.get(key);
  if (existing?.node === node) return;
  if (existing) {
    try {
      existing.observer.disconnect();
    } catch {
      // ignore
    }
    overlayObservers.delete(key);
  }
  if (!node) return;
  const observer = new MutationObserver(() => {
    if (isMutating) return;
    onChange();
  });
  observer.observe(node, opts);
  overlayObservers.set(key, { node, observer });
}function clearGameOverlays(doc) {
  disconnectOverlayObservers();
  if (!doc) return;
  isMutating = true;
  try {
    doc.querySelectorAll(`.${BADGE_CLASS}`).forEach((el) => el.remove());
    doc.getElementById(INLINE_STYLE_ID)?.remove();
  } finally {
    isMutating = false;
  }
}

function buildTooltip(rated, boxTip, pk = null) {
  const lines = [];
  if (rated) {
    lines.push(`Rank ${rated.rank}${rated.nota != null ? ` · Nota oficial: ${rated.nota.toFixed(2).replace('.', ',')} (resumo geral)` : ''}`);
    const details = [];
    if (rated.potencia != null) details.push(`Potência: P${rated.potencia} (mais raro)`);
    if (rated.qualidade != null) details.push(`Qualidade: ${rated.qualidade.toFixed(2).replace('.', ',')} (mult. base)`);
    if (rated.ivTotal != null) details.push(`IVs: ${rated.ivTotal}/186 (${rated.ivPct}%)`);
    if (details.length) lines.push(details.join(' · '));
    if (rated.breakdown) {
      const b = rated.breakdown;
      lines.push(`Genes: HP ${b.hp} · Atk ${b.atk} · Def ${b.def} · SpA ${b.spAtk} · SpD ${b.spDef} · Spe ${b.speed}`);
    }
    const diag = pk ? diagnosePokemon(pk) : null;
    if (diag?.headline) lines.push(`Resumo: ${diag.headline}`);
    else if (rated.verdict) lines.push(rated.verdict);
  }
  if (boxTip?.text) lines.push(boxTip.text);
  return lines.join('\n');
}

function upsertBadge(doc, hostEl, slotKey, { text, cls, title }) {
  if (!hostEl) return;
  const sig = `${text}|${cls}|${title}`;
  let el = hostEl.querySelector(`.${BADGE_CLASS}[data-pih-slot="${slotKey}"]`);
  if (el && el.dataset.pihSig === sig) return;
  if (!el) {
    el = doc.createElement('span');
    el.dataset.pihSlot = slotKey;
    hostEl.appendChild(el);
  }
  el.className = `${BADGE_CLASS} ${cls}`;
  el.textContent = text;
  el.title = title;
  el.dataset.pihSig = sig;
}

function removeBadge(hostEl, slotKey) {
  if (!hostEl) return;
  hostEl.querySelector(`.${BADGE_CLASS}[data-pih-slot="${slotKey}"]`)?.remove();
}

function extractElementPokemonId(el) {
  if (!el || typeof el.getAttribute !== 'function') return '';
  return (
    el.getAttribute('data-id') ||
    el.getAttribute('data-pokemon-id') ||
    el.getAttribute('data-poke-id') ||
    el.getAttribute('data-pk-id') ||
    el.getAttribute('data-pid') ||
    ''
  );
}

function getPokeFromMeta(pokemonMeta, id) {
  const entry = pokemonMeta?.[String(id)];
  if (!Array.isArray(entry)) return null;
  return {
    id,
    iv: entry[0],
    potencia: entry[1],
    qualidade: entry[2],
    nota: entry[3],
    shiny: Boolean(entry[4]),
  };
}

function getSpacedText(el) {
  if (!el) return '';
  if (typeof el.innerText === 'string' && el.innerText.trim()) {
    return el.innerText.replace(/\s+/g, ' ').trim();
  }
  if (el.childNodes && el.childNodes.length > 0) {
    const parts = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        const t = String(node.nodeValue || '').trim();
        if (t) parts.push(t);
        return;
      }
      if (node.childNodes && node.childNodes.length > 0) {
        for (const ch of node.childNodes) walk(ch);
      } else {
        const t = String(node.textContent || '').trim();
        if (t) parts.push(t);
      }
    };
    walk(el);
    if (parts.length > 0) return parts.join(' ').replace(/\s+/g, ' ').trim();
  }
  return String(el.textContent || '').replace(/\s+/g, ' ').trim();
}function parseCardStatsFromText(rawText) {
  const txt = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!txt || txt.length > 420) return null;

  // Tolerante mesmo se spans adjacentes ficarem colados sem espaço (ex: "DepotP1IV 106Q 1,474N 2,449117")
  const nMatch = txt.match(/(?:^|[^A-Za-z])N\s*(\d+[.,]\d{1,3})/i);
  const ivMatch = txt.match(/(?:^|[^A-Za-z])IV\s*(\d{1,3})(?!\d)/i);
  const pMatch = txt.match(/(?:^|[^A-Z])P([1-5])(?!\d)/);
  const qMatch = txt.match(/(?:^|[^A-Za-z])Q\s*(\d+[.,]\d{1,3})/i);

  // Precisa ter pelo menos Nota + (IV ou Potência/Qualidade) para garantir que é um card de Pokémon
  if (!nMatch || (!ivMatch && !pMatch && !qMatch)) return null;

  const toNum = (m) => (m ? parseFloat(m[1].replace(',', '.')) : null);
  const nota = toNum(nMatch);
  const iv = ivMatch ? parseInt(ivMatch[1], 10) : null;
  const potencia = pMatch ? parseInt(pMatch[1], 10) : null;
  const qualidade = toNum(qMatch);

  if (!Number.isFinite(nota)) return null;
  return { iv, potencia, qualidade, nota };
}

function placeCornerBadge(doc, dom, el, rated, pk, { inlineHost = null, alignRight = false } = {}) {
  const tooltip = buildTooltip(rated, null, pk);
  // Em linhas horizontais baixas (ex: painel CAPTURAS), insere inline logo após o pill "N X,XXX" para nunca sobrepor P/IV!
  if (inlineHost) {
    upsertBadge(doc, inlineHost, 'box-rank', {
      text: `Rank ${rated.rank}`,
      cls: rated.tierClass,
      title: tooltip,
    });
    return;
  }
  try {
    const pos = dom.win?.getComputedStyle?.(el)?.position;
    if (!pos || pos === 'static') el.style.position = 'relative';
  } catch {
    // ignore
  }
  const posCls = alignRight ? 'pih-box-corner-right' : 'pih-box-corner';
  upsertBadge(doc, el, 'box-rank', {
    text: `Rank ${rated.rank}`,
    cls: `${rated.tierClass} ${posCls}`,
    title: tooltip,
  });
}

const NOTA_PILL_RE = /^N\s*\d+[.,]\d{1,3}$/i;

/**
 * Injeta selos de Rank (S+..D) em todos os cards/linhas de Pokémon visíveis em qualquer tela do jogo
 * (Market Comprar/Vender, Box, Depósito, Coleção, Mochila, Sacrifício, etc.).
 */
function syncBoxModalBadges(ctx, doc, reSync) {
  const { state, dom } = ctx;
  const pokemonMeta = state.bridge?.pokemonMeta || {};
  const badgedCards = new Set();

  const modalRoots = dom
    .$$('.modal-caixa, .modal, #bolsa-corpo, #modal-corpo, [role="dialog"]')
    .filter((el) => dom.isVisible(el));

  if (modalRoots[0]) {
    ensureObserverOn('box-modal', modalRoots[0], reSync, { childList: true, subtree: true });
  }

  // Pass 1: Cards identificados por data-id dentro de modais (acesso completo aos 6 IVs via ponte)
  const idSelector = '[data-id], [data-pokemon-id], [data-poke-id], [data-pk-id], [data-pid]';
  for (const root of modalRoots) {
    const candidates = dom.$$(idSelector, root);
    for (const el of candidates) {
      if (badgedCards.has(el)) continue;
      if (el.closest?.(`#${SEL.teamList.replace('#', '')}`)) continue;

      const rawId = extractElementPokemonId(el);
      if (!rawId) continue;
      const pk = getPokeFromMeta(pokemonMeta, rawId);
      if (!pk) continue;

      let parent = el.parentElement;
      let hasSameIdAncestor = false;
      while (parent && parent !== root) {
        if (extractElementPokemonId(parent) === rawId) {
          hasSameIdAncestor = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (hasSameIdAncestor) continue;

      const rated = ratePokemonStats(pk);
      if (!rated || rated.score == null) continue;

      badgedCards.add(el);
      const nameHost =
        dom.$('.pl-nome, .pk-nome, .poke-nome, .dp-nome, .col-nome, .card-nome, .nome', el) || null;
      const tooltip = buildTooltip(rated, null, pk);

      if (nameHost) {
        upsertBadge(doc, nameHost, 'box-rank', {
          text: rated.rank,
          cls: rated.tierClass,
          title: tooltip,
        });
      } else {
        placeCornerBadge(doc, dom, el, rated, pk);
      }
    }
  }

  // Pass 2: Localiza diretamente os pills "N X,XXX" visíveis em qualquer tela (Market Comprar/Vender, Box, Depósito, Coleção)
  // e sobe até o card individual MAIS INTERNO do Pokémon (nunca sobe para o grid/modal!).
  const uniqueScanRoots = [];
  const rawRoots = modalRoots.length > 0 ? modalRoots : doc.body ? [doc.body] : [];
  for (const r of rawRoots) {
    if (!rawRoots.some((other) => other !== r && typeof other.contains === 'function' && other.contains(r))) {
      uniqueScanRoots.push(r);
    }
  }
  let observedGrid = null;

  for (const root of uniqueScanRoots) {
    const allEls = dom.$$('span, div, b, small, p, li', root);
    const notaPills = [];
    for (const el of allEls) {
      if (el.children && el.children.length > 0) continue;
      const t = String(el.textContent || '').trim();
      if (t.length >= 4 && t.length <= 12 && NOTA_PILL_RE.test(t)) {
        if (el.closest?.('#pih-companion-root')) continue;
        if (el.closest?.(`#${SEL.teamList.replace('#', '')}`)) continue;
        if (dom.isVisible(el)) notaPills.push(el);
      }
    }

    if (notaPills.length === 0) continue;

    const countNotaInside = (ancestor) => {
      if (!ancestor || typeof ancestor.contains !== 'function') return 1;
      let c = 0;
      for (const pill of notaPills) {
        if (ancestor.contains(pill)) c++;
        if (c > 1) return c;
      }
      return c;
    };

    const isCardSized = (el) => {
      if (typeof el.getBoundingClientRect !== 'function') return true;
      const rect = el.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return true;
      return rect.width <= 460 && rect.height <= 460;
    };

    for (const pill of notaPills) {
      let cur = pill.parentElement;
      let fallbackCard = null;
      let chosenCard = null;
      let depth = 0;

      while (cur && cur !== root && cur !== doc.body && depth < 5) {
        if (countNotaInside(cur) > 1) {
          if (!observedGrid) observedGrid = cur;
          break;
        }
        if (!isCardSized(cur)) break;

        const parsed = parseCardStatsFromText(getSpacedText(cur));
        if (parsed) {
          if (!fallbackCard) fallbackCard = { el: cur, parsed };
          // Assim que encontrar o card mais interno que contém o sprite (<img>) ou botão de ação, PARA imediatamente!
          const hasMediaOrAction = Boolean(cur.querySelector?.('img, button'));
          if (hasMediaOrAction) {
            chosenCard = { el: cur, parsed };
            if (!observedGrid && cur.parentElement && cur.parentElement !== doc.body) {
              observedGrid = cur.parentElement;
            }
            break;
          }
        }
        cur = cur.parentElement;
        depth++;
      }

      const bestCard = chosenCard || fallbackCard;
      if (!bestCard || badgedCards.has(bestCard.el)) continue;
      if (bestCard.el.querySelector?.(`.${BADGE_CLASS}[data-pih-slot="box-rank"]`)) continue;

      const rated = ratePokemonStats(bestCard.parsed);
      if (!rated || rated.score == null) continue;
      badgedCards.add(bestCard.el);

      let isHorizontalRow = false;
      if (typeof bestCard.el.getBoundingClientRect === 'function') {
        const r = bestCard.el.getBoundingClientRect();
        if (r && r.height > 0 && r.height <= 115 && r.width > r.height * 1.8) {
          isHorizontalRow = true;
        }
      }
      const hasSpriteImg = Boolean(bestCard.el.querySelector?.('img'));
      let inlineHost = isHorizontalRow ? pill.parentElement : null;
      // No Mercado da Comunidade (bloco sem <img>), coloca inline logo ao lado de "Nv 100"
      // para NUNCA tampar nomes longos (ex: "Furious Magmar") nem tipos!
      if (!inlineHost && !hasSpriteImg) {
        const subEls = dom.$$('div, span, p, small', bestCard.el);
        const lvEl = subEls.find((el) => {
          if (el.children && el.children.length > 0) return false;
          return /^Nv\.?\s*[\d.,]+$/i.test(String(el.textContent || '').trim());
        });
        if (lvEl) {
          inlineHost = lvEl;
        } else if (pill.parentElement) {
          inlineHost = pill.parentElement;
        }
      }
      placeCornerBadge(doc, dom, bestCard.el, rated, bestCard.parsed, {
        inlineHost,
        alignRight: false,
      });
    }
  }

  if (observedGrid) {
    ensureObserverOn('stat-cards-grid', observedGrid, reSync, { childList: true, subtree: true });
  }
}

/**
 * Injeta e mantém estáveis (via MutationObserver síncrono antes do repaint) os selos de Rank (S+..D)
 * na barra da equipe (#time), no Pokémon ativo (#ativo-card), na Box/Coleção/Depósito e o multiplicador em #hud-hunt.
 */function syncGameOverlays(ctx) {
  const { config, state, dom } = ctx;
  const doc = dom.doc;
  if (!doc) return;

  if (config.extras?.showInlineBadges === false) {
    clearGameOverlays(doc);
    return;
  }

  if (isMutating) return;
  isMutating = true;

  try {
    ensureInlineStyles(doc);

    const timeContainer = dom.$(SEL.teamList);
    const activeCard = dom.$(SEL.ativoCard);
    const hudHuntEl = dom.$(SEL.hudHunt);

    // Liga MutationObservers para reinserir instantaneamente se o jogo redesenhar o HTML durante o combate (0 flicker!)
    const reSync = () => syncGameOverlays(ctx);
    ensureObserverOn('time', timeContainer, reSync);
    ensureObserverOn('ativo', activeCard, reSync);
    if (hudHuntEl) ensureObserverOn('hunt', hudHuntEl, reSync);
    if (doc.body) ensureObserverOn('body-modals', doc.body, reSync, { childList: true, subtree: false });

    const bridgeTeam = state.bridge?.teamDetails || [];
    const boxBestMap = state.bridge?.boxBestBySpecies || {};

    // 1) Selos de Rank na lista lateral da equipe do jogo (#time .poke-linha)
    const teamRows = dom.$$(`${SEL.teamList} ${SEL.teamRow}`);
    teamRows.forEach((row, idx) => {
      if (activeCard && (row === activeCard || row.contains?.(activeCard))) return;
      const rowId = row.getAttribute('data-id') || '';
      const detail =
        bridgeTeam.find((b) => rowId && String(b.id) === String(rowId)) ||
        bridgeTeam[idx] ||
        null;
      const host = dom.$(SEL.teamRowName, row) || dom.$(SEL.teamRowInfo, row) || row;

      if (!detail) {
        removeBadge(host, 'rank');
        removeBadge(host, 'box');
        return;
      }

      const rated = ratePokemonStats(detail);
      const boxTip =
        detail.speciesId != null
          ? compareWithBoxBest(detail, boxBestMap[String(detail.speciesId)])
          : null;

      if (rated && rated.score != null) {
        upsertBadge(doc, host, 'rank', {
          text: rated.rank,
          cls: rated.tierClass,
          title: buildTooltip(rated, boxTip),
        });
      } else {
        removeBadge(host, 'rank');
      }

      if (boxTip) {
        upsertBadge(doc, host, 'box', {
          text: '★Box',
          cls: 'box-tip',
          title: boxTip.text,
        });
      } else {
        removeBadge(host, 'box');
      }
    });

    // 2) Selo de Rank + IV% no card do Pokémon Ativo (#ativo-card .ativo-nome)
    if (activeCard) {
      const activeNameEl = dom.$(SEL.ativoNome, activeCard);
      const activeHost = activeNameEl || activeCard;
      // Remove eventual selo duplicado solto diretamente no rodapé de #ativo-card
      if (activeNameEl && activeCard.children) {
        for (const ch of [...activeCard.children]) {
          if (ch.dataset?.pihSlot === 'active-rank') ch.remove();
        }
      }
      const bridgeActiveId = state.bridge?.activeId;
      const activeRowId = dom.$(SEL.teamRowActive)?.getAttribute('data-id') || '';
      const activeCardId = activeCard.getAttribute?.('data-id') || '';
      const activeNameTxt = activeNameEl
        ? String(activeNameEl.textContent || '').replace(/Nv\s*\d+.*/i, '').replace(/★.*/, '').trim().toLowerCase()
        : '';
      const activeDetail =
        (bridgeActiveId != null && bridgeTeam.find((b) => String(b.id) === String(bridgeActiveId))) ||
        (activeCardId && bridgeTeam.find((b) => String(b.id) === String(activeCardId))) ||
        (activeRowId && bridgeTeam.find((b) => String(b.id) === String(activeRowId))) ||
        (activeNameTxt && bridgeTeam.find((b) => String(b.nome || '').toLowerCase() === activeNameTxt)) ||
        bridgeTeam[0] ||
        null;
      const rated = activeDetail ? ratePokemonStats(activeDetail) : null;
      if (rated && rated.score != null) {
        const ivTxt = rated.ivPct != null ? ` ${rated.ivPct}%` : '';
        const boxTip =
          activeDetail.speciesId != null
            ? compareWithBoxBest(activeDetail, boxBestMap[String(activeDetail.speciesId)])
            : null;
        upsertBadge(doc, activeHost, 'active-rank', {
          text: `${rated.rank}${ivTxt}`,
          cls: rated.tierClass,
          title: buildTooltip(rated, boxTip, activeDetail),
        });
      } else {
        removeBadge(activeHost, 'active-rank');
      }
    }

    // 3) Faixa flutuante ao lado de #hud-hunt (sobre o <canvas>!) com Multiplicador Elemental + Chances de Captura por Pokébola
    if (hudHuntEl && hudHuntEl.parentElement) {
      const parent = hudHuntEl.parentElement;
      // Remove eventual selo antigo separado
      removeBadge(parent, 'hunt-mult');

      const huntVisible = dom.isVisible(hudHuntEl);
      const currentSlug = state.bridge?.huntSlug;
      const domHunt = dom.getCurrentHunt();
      const huntObj =
        (currentSlug ? (state.bridge?.hunts || []).find((h) => h.slug === currentSlug) : null) ||
        (domHunt?.targetName
          ? {
              slug: currentSlug || domHunt.targetName,
              nome: domHunt.targetName,
              nivel: domHunt.targetLevel || 1,
              especies: [{ pokeId: null, nome: domHunt.targetName, pontos: 1 }],
            }
          : null);
      const activePoke = dom.getActivePokemon();

      const catchList =
        huntVisible && huntObj && !state.bridge?.noCentro
          ? getHuntCatchChances(huntObj, { boost: state.bridge?.captureBoost || 1 })
          : [];

      if (huntVisible && huntObj && !state.bridge?.noCentro && (activePoke || catchList.length > 0)) {
        const partsHtml = [];
        const tooltipLines = [];

        if (activePoke) {
          const ev = evaluateHuntForPokemon(huntObj, activePoke, {
            focusMode: config.grind.focusMode,
            preferTypeAdvantage: true,
          });
          const cls = ev.offMult >= 2 ? 'mult-good' : ev.offMult < 1 ? 'mult-bad' : 'mult-ok';
          partsHtml.push(`<span class="cb-mult ${cls}">${ev.offMult}×</span>`);
          tooltipLines.push(
            `⚔️ Dano do seu ${activePoke.name} nesta hunt: ${ev.offMult}× (recebido: ${ev.defMult}×)`
          );
        }

        if (catchList.length > 0) {
          const uniqueStages = new Set(catchList.map((c) => c.stage));
          const showPerSpecies = catchList.length > 1 && uniqueStages.size > 1;
          const boostTag = (state.bridge?.captureBoost || 1) > 1 ? ` (${state.bridge.captureBoost}×)` : '';

          tooltipLines.push(`🎯 Chance de Captura na Rota${boostTag}:`);
          for (const sp of catchList) {
            const spHeader =
              catchList.length > 1
                ? `• ${sp.name} (${sp.stageLabel} · ${sp.spawnPct}% spawn):`
                : `• ${sp.name} (${sp.stageLabel}):`;
            tooltipLines.push(spHeader);
            tooltipLines.push(
              '  ' +
                sp.balls
                  .map((b) => `${b.dot} ${b.label}: ${b.pctText} (~${b.avgThrows} bolas)`)
                  .join('\n  ')
            );
          }

          const formatBallsHtml = (sp, includeName = false) => {
            const prefix = includeName ? `<span class="cb-sp">${sp.name}:</span> ` : '';
            return (
              prefix +
              sp.balls
                .map((b) => `<span class="cb-${b.key}">${b.dot}${b.pctText}</span>`)
                .join(' ')
            );
          };

          const catchHtml = showPerSpecies
            ? catchList.slice(0, 3).map((sp) => formatBallsHtml(sp, true)).join(' <span style="opacity:.45">|</span> ')
            : `🎯 ${formatBallsHtml(catchList[0], false)}${boostTag ? ` <span class="cb-sp">${boostTag}</span>` : ''}`;
          partsHtml.push(catchHtml);
        }

        const html = partsHtml.join(' ');
        const tooltip = tooltipLines.join('\n');

        // Posiciona exatamente ao lado direito de #hud-hunt (e acima do <canvas>, respeitando o mesmo z-index de #hud-hunt!)
        const topPx = Number.isFinite(hudHuntEl.offsetTop) ? hudHuntEl.offsetTop : 10;
        const leftPx =
          (Number.isFinite(hudHuntEl.offsetLeft) ? hudHuntEl.offsetLeft : 10) +
          (Number.isFinite(hudHuntEl.offsetWidth) && hudHuntEl.offsetWidth > 0 ? hudHuntEl.offsetWidth + 8 : 168);
        let zIdx = 12;
        try {
          const cs = dom.win?.getComputedStyle?.(hudHuntEl);
          const parsedZ = cs && cs.zIndex !== 'auto' ? parseInt(cs.zIndex, 10) : NaN;
          if (Number.isFinite(parsedZ) && parsedZ > 0) zIdx = parsedZ;
        } catch {
          // ignore
        }

        const sig = `${html}|${tooltip}|${topPx}|${leftPx}|${zIdx}`;
        let catchEl = parent.querySelector(`.${BADGE_CLASS}[data-pih-slot="hunt-catch"]`);
        if (!catchEl || catchEl.dataset.pihSig !== sig) {
          if (!catchEl) {
            catchEl = doc.createElement('div');
            catchEl.dataset.pihSlot = 'hunt-catch';
            hudHuntEl.insertAdjacentElement('afterend', catchEl);
          }
          catchEl.className = `${BADGE_CLASS} catch-strip`;
          catchEl.style.top = `${topPx}px`;
          catchEl.style.left = `${leftPx}px`;
          catchEl.style.zIndex = String(zIdx);
          catchEl.innerHTML = html;
          catchEl.title = tooltip;
          catchEl.dataset.pihSig = sig;
        }
      } else {
        removeBadge(parent, 'hunt-catch');
      }
    }
    // 4) Selos de Rank dentro de modais abertos (Box / Depósito / Coleção / Mochila)
    syncBoxModalBadges(ctx, doc, reSync);
  } finally {
    isMutating = false;
  }
}

// --- src/ui/hud.js ---
function createHudController(ctx) {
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

// --- src/content-main.js ---
function bootPokeIdleCompanion(win = globalThis.window, doc = globalThis.document) {
  if (!win || !doc || win.top !== win) return null;

  if (win.__pihCompanionInstance && typeof win.__pihCompanionInstance.stop === 'function') {
    win.__pihCompanionInstance.stop();
  }

  const storage = createStorage(win);
  const config = storage.loadConfig();
  const savedLastHunt = storage.getJson(STORAGE_KEYS.LAST_HUNT, null);

  const state = {
    alive: true,
    modalLock: null,
    lastNote: 'Iniciado — monitorando jogo',
    wasInHunt: false,
    centerDetectedAt: null,
    manualCenterHold: false,
    wipeTimestamps: [],
    lastHunt: savedLastHunt?.hunt || null,
    lastMarkerMeta: savedLastHunt?.meta || null,
    lastAreaSwitchAt: 0,
    lastAdvancePokeLevel: null,
    lastAutoAdvanceAt: 0,
    session: null,
    shinyOnScreen: false,
    notifiedShinies: new Set(),
    throwPending: false,
    throwTimer: null,
    lastThrowAt: 0,
    lastThrownSpecies: '',
    lastThrownAt: 0,
    lastPanelCaptures: null,
    lastLogCaptureAt: 0,
    lastBridgeCaptureAt: 0,
    lastTargetCaptureTs: 0,
    lastTargetCaptureName: '',
    lastAutoBuyBallAt: 0,
    bridgeCaidoTriedAt: new Map(),
    observedCaidosNode: null,
    caidosObserver: null,
    observedLogNode: null,
    logObserver: null,
    lastTeamSwapAt: 0,
    lastAllyHealAt: 0,
    switchLowestAfterHeal: false,
    nextEvolveCheckAt: 0,
    lastDuplicateRunAt: 0,
    lastBoxUpgradeAt: 0,
    lastBoxCleanAt: 0,
    boxCleanBusy: false,
    failedBoxUpgradeUntil: new Map(),
    duplicateRunBusy: false,
    lastPreyCheckAt: 0,
    visitedTopCatch: [],
    queueIndex: 0,
    events: [],
    captureHistory: [],
    captureTracker: createCaptureTracker(),
    timers: [],
    bridge: {
      socketReady: false,
      hasState: false,
      level: null,
      huntSlug: null,
      lastActiveHuntSlug: savedLastHunt?.hunt?.slug || null,
      noCentro: false,
      centroLivreEm: 0,
      huntsLiberadas: [],
      hunts: [],
      captureBoost: 1,
      teamCount: 0,
      teamAllDead: false,
      teamNeedsHeal: false,
      teamDetails: [],
      collectionDetails: [],
      boxBestBySpecies: {},
      boxSameSpeciesCandidates: [],
      pokemonMeta: {},
      balls: {},
      ballCatalog: [],
      gold: null,
      caidos: [],
      combatLeftMs: 0,
      queue: null,
    },
    stats: {
      wipes: 0,
      centerReturns: 0,
      captures: 0,
      ballsThrown: 0,
      ballsBought: 0,
      shiniesSeen: 0,
      teamSwaps: 0,
      evolutions: 0,
      duplicatesStored: 0,
      boxUpgrades: 0,
      boxSold: 0,
    },
  };

  const dom = createDomHelpers(doc, win, () => state.bridge);
  let hud = null;

  const sendBridgeCmd = (payload) => {
    try {
      doc.dispatchEvent(new CustomEvent('__pih_cmd', { detail: JSON.stringify(payload) }));
    } catch {
      // ignore
    }
  };

  const ctx = {
    config,
    state,
    dom,
    storage,
    sendBridgeCmd,
    isAlive: () => state.alive,
    saveConfig: () => storage.saveConfig(config),
    setNote: (msg) => {
      state.lastNote = msg;
      hud?.render();
    },
    pushEvent: (tone, text) => {
      const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      state.events.unshift({ tone, text, time });
      if (state.events.length > 40) state.events.length = 40;
      hud?.render();
    },
    rememberLastHunt: (hunt, meta = null) => {
      if (!hunt) return;
      const slug = hunt.slug || state.bridge.lastActiveHuntSlug || state.lastHunt?.slug || null;
      state.lastHunt = { ...hunt, slug };
      if (slug) state.bridge.lastActiveHuntSlug = slug;
      if (meta) state.lastMarkerMeta = meta;
      storage.setJson(STORAGE_KEYS.LAST_HUNT, {
        hunt: state.lastHunt,
        meta: state.lastMarkerMeta,
        updatedAt: Date.now(),
      });
    },
    withModalLock: async (label, fn, { force = false } = {}) => {
      if (!state.alive || (config.paused && !force)) return null;
      if (!force && dom.isInSpecialArena()) return null;
      if (!force && config.capture.shinyGuard && state.shinyOnScreen) return null;
      if (state.modalLock) return null;

      state.modalLock = label;
      ctx.setNote(`${label}...`);
      try {
        return await fn();
      } finally {
        state.modalLock = null;
        hud?.render();
      }
    },
    renderHud: () => {
      hud?.render();
      syncGameOverlays(ctx);
    },
    syncOverlays: () => syncGameOverlays(ctx),
  };

  let reactiveRecoveryTimer = null;
  const scheduleReactiveRecovery = () => {
    if (reactiveRecoveryTimer || !state.alive || config.paused || !config.centerRecovery.enabled) return;
    const waitMs = Math.max(2, Number(config.centerRecovery.idleWaitSec) || 5) * 1000 + 250;
    reactiveRecoveryTimer = setTimeout(() => {
      reactiveRecoveryTimer = null;
      if (state.alive && !config.paused && config.centerRecovery.enabled) {
        void tickCenterRecovery(ctx);
      }
    }, waitMs);
  };

  // Escuta atualizações em tempo real vindas da ponte MAIN (`page-bridge.js`)
  const onBridgeState = (ev) => {
    if (!state.alive) return;
    let data;
    try {
      data = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;

    const prevNoCentro = state.bridge.noCentro;
    state.bridge.socketReady = Boolean(data.socketReady);
    if (data.hasState) state.bridge.hasState = true;
    if (data.level != null) state.bridge.level = data.level;
    if (data.activeId !== undefined) state.bridge.activeId = data.activeId;
    if ('huntSlug' in data) state.bridge.huntSlug = data.huntSlug;
    if (data.lastActiveHuntSlug) {
      state.bridge.lastActiveHuntSlug = data.lastActiveHuntSlug;
    }
    if ('noCentro' in data) state.bridge.noCentro = Boolean(data.noCentro);
    if ('inSpecial' in data) state.bridge.inSpecial = Boolean(data.inSpecial);
    if (data.centroLivreEm != null) state.bridge.centroLivreEm = Number(data.centroLivreEm) || 0;
    if (Array.isArray(data.huntsLiberadas)) state.bridge.huntsLiberadas = data.huntsLiberadas;
    if (data.captureBoost != null) state.bridge.captureBoost = Number(data.captureBoost) || 1;
    if (Array.isArray(data.hunts) && data.hunts.length > 0) state.bridge.hunts = data.hunts;
    if (data.teamCount != null) state.bridge.teamCount = data.teamCount;
    if ('teamAllDead' in data) state.bridge.teamAllDead = Boolean(data.teamAllDead);
    if ('teamNeedsHeal' in data) state.bridge.teamNeedsHeal = Boolean(data.teamNeedsHeal);
    if (Array.isArray(data.teamDetails)) state.bridge.teamDetails = data.teamDetails;
    if (Array.isArray(data.collectionDetails)) state.bridge.collectionDetails = data.collectionDetails;
    if (data.boxBestBySpecies && typeof data.boxBestBySpecies === 'object') {
      state.bridge.boxBestBySpecies = data.boxBestBySpecies;
    }
    if (Array.isArray(data.boxSameSpeciesCandidates)) {
      state.bridge.boxSameSpeciesCandidates = data.boxSameSpeciesCandidates;
    }
    if (data.pokemonMeta && typeof data.pokemonMeta === 'object') {
      state.bridge.pokemonMeta = data.pokemonMeta;
    }
    if (data.balls && typeof data.balls === 'object') {
      state.bridge.balls = data.balls;
    }
    if (data.gold != null && Number.isFinite(Number(data.gold))) {
      state.bridge.gold = Number(data.gold);
    }
    if (Array.isArray(data.ballCatalog) && data.ballCatalog.length > 0) {
      state.bridge.ballCatalog = data.ballCatalog;
    }
    if (Array.isArray(data.caidos)) {
      state.bridge.caidos = data.caidos;
      if (!config.paused && data.caidos.length > 0) {
        processBridgeCaidos(ctx);
      }
    }
    if (data.combatLeftMs != null) state.bridge.combatLeftMs = Number(data.combatLeftMs) || 0;
    if ('queue' in data) state.bridge.queue = data.queue || null;

    if (state.bridge.queue?.active) {
      if (state.bridge.queue.stage === 'waiting_combat') {
        const s = state.bridge.queue.combatLeftMs > 0 ? ` (${(state.bridge.queue.combatLeftMs / 1000).toFixed(1)}s)` : '';
        const dest =
          state.bridge.queue.mode === 'switch_hunt'
            ? 'trocar de rota'
            : state.bridge.queue.mode === 'team_ops_and_return'
              ? 'trocar equipe no Centro'
              : 'ir ao Centro';
        state.lastNote = `⏳ Na fila: aguardando sair de combate${s} p/ ${dest}...`;
      } else if (state.bridge.queue.stage === 'going_center') {
        state.lastNote =
          state.bridge.queue.mode === 'team_ops_and_return'
            ? '🏥 Fora de combate! Indo ao Centro atualizar equipe...'
            : '🏥 Fora de combate! Indo ao Centro Pokémon...';
      } else if (state.bridge.queue.stage === 'swapping_team') {
        state.lastNote = '⬆️ Trocando Pokémon do Box na Equipe...';
      } else if (state.bridge.queue.stage === 'healing' || state.bridge.queue.stage === 'returning') {
        state.lastNote =
          state.bridge.queue.mode === 'switch_hunt'
            ? '🚀 Entrando na rota selecionada...'
            : state.bridge.queue.mode === 'team_ops_and_return'
              ? '🚀 Equipe atualizada! Voltando para a hunt...'
              : '✨ Curando equipe no Centro e retornando à hunt...';
      }
      hud?.render();
      return;
    }

    if (state.bridge.noCentro) {
      state.shinyOnScreen = false;
      if (!prevNoCentro) {
        if (!state.centerDetectedAt) state.centerDetectedAt = Date.now();
        scheduleReactiveRecovery();
      }
    } else if (state.bridge.huntSlug) {
      state.wasInHunt = true;
      state.centerDetectedAt = null;
      const cat = state.bridge.hunts.find((h) => h.slug === state.bridge.huntSlug);
      ctx.rememberLastHunt(
        {
          key: cat ? `${cat.nome} · nível ${cat.nivel}` : state.bridge.huntSlug,
          slug: state.bridge.huntSlug,
          targetName: cat?.nome || state.lastHunt?.targetName || state.bridge.huntSlug,
          targetLevel: cat?.nivel || state.lastHunt?.targetLevel || 1,
        },
        state.lastMarkerMeta
      );
    }

    hud?.render();
    syncGameOverlays(ctx);
  };

  const onBridgeBattleEv = (ev) => {
    if (!state.alive) return;
    let data;
    try {
      data = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
    } catch {
      return;
    }
    if (!data || !data.kind) return;

    if (data.kind === 'centro') {
      state.bridge.hasState = true;
      state.bridge.noCentro = true;
      state.shinyOnScreen = false;
      // Só contabiliza morte/wipe se o servidor informou motivo === 'morte' (idas manuais/fila não contam como morte!)
      if (data.motivo === 'morte') {
        state.wasInHunt = false;
        state.stats.wipes++;
        state.wipeTimestamps.push(Date.now());
        if (!state.centerDetectedAt) state.centerDetectedAt = Date.now();
        ctx.pushEvent('warn', '🏥 Equipe derrotada — preparando cura no Centro Pokémon...');
      } else if (!state.bridge.queue?.active) {
        if (!state.centerDetectedAt) state.centerDetectedAt = Date.now();
      }
      if (!state.bridge.queue?.active) {
        scheduleReactiveRecovery();
      }
      hud?.render();
    } else if (data.kind === 'healTripDone') {
      state.centerDetectedAt = null;
      state.stats.centerReturns++;
      state.lastAllyHealAt = Date.now();
      ctx.pushEvent('ok', '🏥 Fila concluída: equipe curada no Centro e de volta à hunt!');
      ctx.setNote('Equipe 100% curada e de volta ao combate!');
      if (
        state.switchLowestAfterHeal ||
        config.team.healWhenAlliesDead ||
        config.team.rotationMode === 'equilibrar' ||
        config.team.rotationMode === 'meta_nivel'
      ) {
        state.switchLowestAfterHeal = false;
        setTimeout(() => {
          if (!state.alive || config.paused || state.bridge.noCentro) return;
          const trainee = pickPostHealTrainee(state.bridge.teamDetails || [], config.team);
          if (trainee && String(trainee.id) !== String(state.bridge.activeId)) {
            sendBridgeCmd({ cmd: 'team.active', pokemonId: trainee.id });
            state.lastTeamSwapAt = Date.now();
            ctx.pushEvent('info', `⚖️ Pós-cura: colocando ${trainee.nome} (Nv ${trainee.level}) para upar!`);
          }
        }, 400);
      }
    } else if (data.kind === 'huntSwitchDone') {
      state.centerDetectedAt = null;
      const cat = state.bridge.hunts.find((h) => h.slug === data.slug);
      const nome = cat ? `${cat.nome} (Nv ${cat.nivel})` : data.slug;
      ctx.pushEvent('ok', `🗺️ Rota alterada para: ${nome}`);
      ctx.setNote(`Farmando em ${nome}`);
    } else if (data.kind === 'goCenterDone') {
      state.centerDetectedAt = null;
      ctx.pushEvent('ok', '🏥 Chegou ao Centro Pokémon e curou a equipe!');
      ctx.setNote('Parado no Centro Pokémon com HP cheio.');
    } else if (data.kind === 'teamOpsDone') {
      state.centerDetectedAt = null;
      state.lastBoxUpgradeAt = Date.now();
      const suffix = data.slug ? ' e de volta à hunt!' : ' no Centro Pokémon!';
      ctx.pushEvent('ok', `✅ ${data.label || 'Equipe atualizada'}${suffix}`);
      ctx.setNote(`✅ Equipe atualizada${suffix}`);
    } else if (data.kind === 'teamOpsWarn') {
      state.lastBoxUpgradeAt = Date.now();
      if (data.boxId) {
        // Coloca este Pokémon do Box em pausa de 5 minutos para impedir loop Centro <-> Hunt!
        state.failedBoxUpgradeUntil.set(String(data.boxId), Date.now() + 5 * 60 * 1000);
      }
      ctx.pushEvent('warn', `⚠️ Troca pausada (5 min): ${data.reason || 'remoção cancelada por segurança.'}`);
      ctx.setNote(`⚠️ ${data.reason || 'Troca pausada por segurança.'}`);
    } else if (data.kind === 'healedNeedDomReturn') {
      void tickCenterRecovery(ctx, { immediate: true });
    } else if (data.kind === 'queueCancelled') {
      ctx.setNote('Fila de ida ao Centro cancelada.');
    } else if (data.kind === 'queueExpired') {
      ctx.pushEvent('warn', '⏳ Fila de ida ao Centro expirou (combate contínuo > 90s).');
      ctx.setNote('Fila expirou — tente novamente.');
    } else if (data.kind === 'semItens') {
      ctx.pushEvent('warn', '⚠️ Auto-hunt nativo parou por falta de itens — assumindo controle...');
    } else if (data.kind === 'hunt' && data.slug) {
      state.bridge.noCentro = false;
      state.bridge.huntSlug = data.slug;
      state.bridge.lastActiveHuntSlug = data.slug;
      state.wasInHunt = true;
      state.centerDetectedAt = null;
      const cat = state.bridge.hunts.find((h) => h.slug === data.slug);
      ctx.rememberLastHunt(
        {
          key: `${data.nome || cat?.nome || data.slug} · nível ${cat?.nivel || 1}`,
          slug: data.slug,
          targetName: data.nome || cat?.nome || data.slug,
          targetLevel: cat?.nivel || 1,
        },
        state.lastMarkerMeta
      );
      hud?.render();
    } else if (data.kind === 'capturado' && data.species) {
      const isShiny = Boolean(data.shiny || data.pokemon?.shiny);
      recordCaptureEvent(ctx, { source: 'bridge', count: 1, isShiny });
      const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      state.captureHistory.unshift({
        time,
        species: data.species,
        level: data.level || data.pokemon?.level || 1,
        shiny: isShiny,
        pokemon: data.pokemon || null,
      });
      if (state.captureHistory.length > 30) state.captureHistory.length = 30;
      if (isShiny) {
        ctx.pushEvent('shiny', `✨ SHINY CAPTURADO: ${data.species} (Nv ${data.level})!`);
      }
      void handleTargetCaptured(ctx, data.species, data.pokemon || null);
      hud?.render();
    }
  };

  doc.addEventListener('__pih_state', onBridgeState);
  doc.addEventListener('__pih_battle_ev', onBridgeBattleEv);

  hud = createHudController(ctx);
  hud.mount();

  // Sincroniza estado inicial com a ponte da página e carrega tipos das espécies para o recomendador de hunts
  sendBridgeCmd({ cmd: 'ping' });
  void loadSpeciesTypeCatalog().then(() => {
    hud?.render();
    syncGameOverlays(ctx);
  });

  const snap = dom.readSessionPanel();
  if (snap) state.lastPanelCaptures = snap.capturas;
  const currentHunt = dom.getCurrentHunt();
  if (currentHunt) {
    state.wasInHunt = true;
    ctx.rememberLastHunt(currentHunt, state.lastMarkerMeta);
  }
  ensureCaptureObservers(ctx);
  tickTelemetry(ctx);

  const checkGameVersionBanner = () => {
    const banner = dom.$(SEL.versionWarning);
    if (banner && dom.isVisible(banner) && !config.paused) {
      ctx.setNote('⚠️ Nova versão do jogo detectada — recarregue a página!');
    }
  };

  // Loop rápido (1.8s): telemetria, observadores, cura & retorno do Centro Pokémon
  state.timers.push(
    setInterval(() => {
      if (!state.alive) return;
      try {
        if (!state.bridge.socketReady) sendBridgeCmd({ cmd: 'ping' });
        ensureCaptureObservers(ctx);
        tickTelemetry(ctx);
        checkGameVersionBanner();
        void tickCenterRecovery(ctx);
        hud.render();
        syncGameOverlays(ctx);
      } catch (err) {
        console.warn('[PokeIdle Companion] tick error:', err);
      }
    }, 1800)
  );

  // Loop médio (5s): rotação de equipe, cura se colegas morreram, evolução, promoção do Box, guardar repetidos e auto-compra
  state.timers.push(
    setInterval(() => {
      if (!state.alive) return;
      tickTeamRotation(ctx);
      tickTeamHealCheck(ctx);
      tickAutoBuyBalls(ctx, { force: false });
      void tickAutoEvolve(ctx);
      void runBoxUpgrades(ctx, { force: false });
      void runDuplicateStorage(ctx, { force: false });
    }, 5000)
  );

  // Loop lento (15s): progressão automática de rota por nível, limpeza da Box e bônus diários grátis
  state.timers.push(
    setInterval(() => {
      if (!state.alive) return;
      void tickAutoAdvanceHunt(ctx);
      void runBoxCleanup(ctx, { force: false });
      void tickDailyPass(ctx, false);
      void tickFreePrey(ctx, false);
    }, 15000)
  );

  const getStatusSnapshot = () => {
    const poke = dom.getActivePokemon();
    const hunt = dom.getCurrentHunt();
    const metrics = computeLiveMetrics(state.session);
    const capMetrics = computeCaptureRateMetrics(state.captureTracker);
    const liveCapRate = capMetrics.capturesPerHour > 0 ? capMetrics.capturesPerHour : metrics.capturesPerHour;
    return {
      paused: config.paused,
      lastNote: state.lastNote,
      pokemon: poke ? `${poke.name} Nv ${poke.level} (${poke.hpPercent ?? 100}% HP)` : 'Aguardando...',
      location: hunt
        ? `${hunt.targetName} · Nv ${hunt.targetLevel}`
        : dom.isAtPokemonCenter()
          ? '🏥 Centro Pokémon'
          : 'Fora de hunt',
      xpPerHour: metrics.xpPerHour > 0 ? formatCompactPt(metrics.xpPerHour) : '—',
      capturesPerHour:
        liveCapRate > 0
          ? `${formatRatePerHour(liveCapRate)} (${capMetrics.totalCaptures})`
          : capMetrics.totalCaptures > 0
            ? `${capMetrics.totalCaptures} cap.`
            : '—',
      targetSummary:
        config.capture.targetModeEnabled && config.capture.targetSpecies.trim()
          ? `${config.capture.targetSpecies.trim()} (${config.capture.targetCapturedCount}/${config.capture.targetGoalCount})`
          : 'Desligado',
    };
  };

  if (globalThis.chrome?.runtime?.onMessage) {
    globalThis.chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return false;
      if (msg.type === 'PIH_GET_STATUS') {
        sendResponse(getStatusSnapshot());
        return true;
      }
      if (msg.type === 'PIH_TOGGLE_PAUSE') {
        config.paused = !config.paused;
        ctx.saveConfig();
        ctx.setNote(config.paused ? 'Pausado via popup.' : 'Retomado via popup!');
        sendResponse(getStatusSnapshot());
        return true;
      }
      if (msg.type === 'PIH_RESET_HUD') {
        hud.resetPosition();
        sendResponse(getStatusSnapshot());
        return true;
      }
      return false;
    });
  }

  const stop = () => {
    state.alive = false;
    if (reactiveRecoveryTimer) clearTimeout(reactiveRecoveryTimer);
    doc.removeEventListener('__pih_state', onBridgeState);
    doc.removeEventListener('__pih_battle_ev', onBridgeBattleEv);
    if (state.throwTimer) clearTimeout(state.throwTimer);
    state.timers.forEach(clearInterval);
    state.timers = [];
    state.caidosObserver?.disconnect();
    state.logObserver?.disconnect();
    applyEcoMode(doc, false);
    clearGameOverlays(doc);
    hud?.unmount();
  };

  const api = { ctx, stop, getStatusSnapshot };
  win.__pihCompanionInstance = api;
  return api;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !globalThis.__PIH_TEST_ENV__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => bootPokeIdleCompanion(window, document), { once: true });
  } else {
    bootPokeIdleCompanion(window, document);
  }
}
})();

}, { once: true });
