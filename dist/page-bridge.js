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
