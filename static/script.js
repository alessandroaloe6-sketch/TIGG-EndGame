// ══════════════════════════════════════════════════════════
// ╔══════════════════════════════════════════════════════════╗
// ║  CONFIGURAZIONE — modifica solo questi valori            ║
// ╚══════════════════════════════════════════════════════════╝
//
// 1) URL del backend GameApi (es. https://mio-backend.onrender.com):
//    Viene letto dal localStorage oppure dal form nella Home.
let APIURL = localStorage.getItem("oca_backend_url") || "http://localhost:3000";
//
// 2) API Key (deve corrispondere a quella in users.json del backend):
const FIXED_API_KEY =
  "00e664b2-9d3f-4193-a4f3-8a6f37d95c2207dc0e4220be4814a12ad7deb66c7e58";
//
// ════════════════════════════════════════════════════════════

const CELLS = 90;
const COLS = 10;
const TOKEN_IMGS = [
  "assets/pawn1.png",
  "assets/pawn2.png",
  "assets/pawn3.png",
  "assets/pawn4.png",
];

// ══════════════════════════════════════════════════════════
// STATO
// ══════════════════════════════════════════════════════════
const G = {
  apiKey: "",
  gameId: "",
  myId: "",
  myName: "",
  isCreator: false,
  players: [], // [{id,name,tokenIdx,pos,skip,curse,isBot}]
  botIds: [],
  turn: 0,
  log: [],
  over: false,
  winner: null,
  ver: 0,
  boardConfig: null, // {pos:{type,icon,label,action,...}}
  _initRolls: null, // per l'animazione lancio iniziale
  _movePath: null, // waypoints registrati durante un turno locale
  _turnStarted: null, // timestamp inizio turno corrente (per rilevare disconnessioni)
  _disconnected: new Set(), // playerIds attualmente disconnessi
  _isAutoSkip: false, // flag: il creatore sta tirando per un disconnesso
};
let _syncLock = false; // impedisce polling durante animazione remota
let _animating = false; // true mentre qualsiasi animazione è in corso
let _doRollRunning = false; // impedisce doRoll concorrenti
let _pendingBotTurnVer = -1; // versione G.ver quando è stato schedulato il prossimo bot roll
let _waitTransitioning = false; // impedisce doppio avvio partita nei client in attesa
let _initRollRunning = false; // true durante l'animazione dadi iniziale (blocca autoRoll/bot)
let _joining = false; // impedisce join concorrenti (doppio click, connessione lenta)
const _tokenEffect = {}; // {playerId: cssClass} – effetti visivi transitori sui token

const L = {
  available: [],
  messages: [],
  chatMsgCount: 0,
  pendingGame: null,
  currentScreen: "home",
};

let pollTimer = null;
let autoRollTimer = null;
let autoRollCount = 0;

// BroadcastChannel: notifica istantanea tra tab dello stesso browser dopo ogni mossa
// Elimina il ritardo di polling (350ms) per tab sulla stessa macchina
const _bc =
  typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("oca_sync")
    : null;
if (_bc) {
  _bc.onmessage = (e) => {
    if (e.data?.gameId === G.gameId && !_syncLock && !_doRollRunning) {
      syncGame(); // aggiornamento immediato su notifica da un altro tab
    }
  };
}
let autoRollTurnId = null;

// ══════════════════════════════════════════════════════════
// GENERA BOARD CONFIG CASUALE
// ══════════════════════════════════════════════════════════
function generateBoardConfig() {
  const cfg = {};
  const taken = new Set([0, CELLS]);

  function rnd(a, b) {
    return a + Math.floor(Math.random() * (b - a + 1));
  }

  function findSlot(min, max) {
    for (let t = 0; t < 80; t++) {
      const p = rnd(min, max);
      if (!taken.has(p)) return p;
    }
    return null;
  }

  // Oche (~18): ogni ~4-5 celle con jitter
  const gBase = [
    5, 9, 14, 18, 23, 27, 32, 36, 41, 45, 50, 54, 59, 63, 68, 72, 77, 81,
  ];
  gBase.forEach((b) => {
    const p = rnd(Math.max(2, b - 2), Math.min(CELLS - 2, b + 2));
    if (!taken.has(p)) {
      taken.add(p);
      cfg[p] = { type: "goose", icon: "🦆", label: "Oca", action: "goose" };
    }
  });

  // Ponti (2)
  [
    [8, 22],
    [46, 60],
  ].forEach(([mn, mx]) => {
    const from = findSlot(mn, mx);
    if (!from) return;
    taken.add(from);
    const to = findSlot(from + 10, Math.min(from + 24, CELLS - 4));
    if (to) {
      taken.add(to);
      cfg[from] = {
        type: "bridge",
        icon: "🌉",
        label: "Ponte",
        action: "jump",
        to,
      };
    } else {
      taken.delete(from);
    }
  });

  // Maledizione Paperosa (1)
  const cp = findSlot(20, CELLS - 10);
  if (cp) {
    taken.add(cp);
    cfg[cp] = {
      type: "curse",
      icon: "💜",
      label: "Maledizione",
      action: "curse",
      turns: 5,
    };
  }

  // Labirinti (2)
  [
    [35, 52],
    [62, 78],
  ].forEach(([mn, mx]) => {
    const p = findSlot(mn, mx);
    if (p) {
      taken.add(p);
      cfg[p] = {
        type: "maze",
        icon: "🌀",
        label: "Labirinto",
        action: "jump",
        to: rnd(4, Math.max(4, p - 12)),
      };
    }
  });

  // Prigioni (2)
  [
    [15, 40],
    [55, 75],
  ].forEach(([mn, mx]) => {
    const p = findSlot(mn, mx);
    if (p) {
      taken.add(p);
      cfg[p] = {
        type: "prison",
        icon: "🔒",
        label: "Prigione",
        action: "prison",
        turns: rnd(2, 4),
      };
    }
  });

  // Morte (1)
  const dp = findSlot(55, CELLS - 4);
  if (dp) {
    taken.add(dp);
    cfg[dp] = { type: "death", icon: "💀", label: "Morte", action: "death" };
  }

  return cfg;
}

// ══════════════════════════════════════════════════════════
// HTTP
// ══════════════════════════════════════════════════════════
async function req(method, path, body, _retry = 0) {
  try {
    const r = await fetch(APIURL + path, {
      method,
      headers: { "Content-Type": "application/json", "X-API-Key": G.apiKey },
      body: body ? JSON.stringify(body) : undefined,
    });
    // 502/504 = server/tunnel temporaneamente sovraccarico → riprova fino a 2 volte
    if ((r.status === 502 || r.status === 504) && _retry < 2) {
      await wait(600 + _retry * 400);
      return req(method, path, body, _retry + 1);
    }
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
    return d;
  } catch (e) {
    // Errore di rete (fetch fallito) → riprova una volta dopo 800ms
    if (_retry < 1 && e instanceof TypeError) {
      await wait(800);
      return req(method, path, body, _retry + 1);
    }
    throw e;
  }
}

async function register() {
  // Usa sempre la chiave fissa configurata in cima al file (FIXED_API_KEY).
  // Per cambiare chiave o server all'esame, modifica solo il blocco CONFIGURAZIONE ESAME.
  localStorage.setItem("oca_apikey", FIXED_API_KEY); // aggiorna anche il localStorage per coerenza
  return FIXED_API_KEY;
}

// ══════════════════════════════════════════════════════════
// HOME
// ══════════════════════════════════════════════════════════
 //Stub precoce: evita "switchHomeTab is not defined" se un bottone viene cliccat
 // prima che lo script principale (in fondo al body) sia stato parsato — può succedere
 // su connessioni lente dove il browser renderizza l'HTML prima di aver scaricato tutto.
function switchHomeTab(t) {
  document.querySelectorAll(".tab-btn").forEach(function (b) {
    b.classList.toggle("active", b.id === "tab-btn-" + t);
  });
  var cp = document.getElementById("tab-create"),
    jp = document.getElementById("tab-join");
  if (cp) cp.classList.toggle("hidden", t !== "create");
  if (jp) jp.classList.toggle("hidden", t !== "join");
}

function saveBackendUrl() {
  const inp = document.getElementById("h-backend-url");
  let url = (inp ? inp.value.trim() : "").replace(/\/+$/, "");
  if (url && !url.startsWith("http")) url = "https://" + url;
  APIURL = url;
  try {
    if (url) localStorage.setItem("oca_backend_url", url);
    else localStorage.removeItem("oca_backend_url");
  } catch (_) {}
  updateBackendStatus();
  if (url) toast("✅ Backend configurato: " + url);
}

function updateBackendStatus() {
  const inp = document.getElementById("h-backend-url");
  const st = document.getElementById("backend-status");
  if (!st || !inp) return;
  const val = inp.value.trim();
  if (!val) {
    st.textContent = APIURL ? "salvato" : "non configurato";
    st.style.color = APIURL ? "#4caf50" : "#888";
    st.style.background = APIURL ? "rgba(76,175,80,0.18)" : "rgba(0,0,0,0.4)";
  } else {
    st.textContent = "non salvato";
    st.style.color = "#f5af19";
    st.style.background = "rgba(245,175,25,0.12)";
  }
}

function switchHomeTab(tab) {
  document
    .getElementById("tab-btn-create")
    .classList.toggle("active", tab === "create");
  document
    .getElementById("tab-btn-join")
    .classList.toggle("active", tab === "join");
  document
    .getElementById("tab-create")
    .classList.toggle("hidden", tab !== "create");
  document
    .getElementById("tab-join")
    .classList.toggle("hidden", tab !== "join");
}

function togglePrivate() {
  const checked = document.getElementById("h-private").checked;
  const wrap = document.getElementById("h-password-wrap");
  const inp = document.getElementById("h-password");
  wrap.style.display = checked ? "block" : "none";
  if (!checked) inp.value = "";
}

async function createGame() {
  const lobbyName =
    document.getElementById("h-lobby").value.trim() || "Gioco dell'Oca";
  const name = document.getElementById("h-name").value.trim();
  const max = parseInt(document.getElementById("h-max").value);
  const isPrivate = document.getElementById("h-private").checked;
  const password = document.getElementById("h-password").value.trim();

  if (!name) return setSt("home", "Inserisci il tuo nome", "err");
  if (isPrivate && !password)
    return setSt(
      "home",
      "Inserisci una password per la partita privata",
      "err",
    );

  setSt("home", "Connessione…", "");
  try {
    G.apiKey = await register();
    G.myName = name;
    G.isCreator = true;
    G.botIds = [];

    const gr = await req("POST", "/games", {
      name: lobbyName,
      maxPlayers: max,
      isPrivate,
      password: isPrivate ? password : null,
    });
    G.gameId = gr.game.id;

    const pr = await req("POST", "/games/" + G.gameId + "/players", { name });
    G.myId = pr.player.id;
    G.players = [
      {
        id: pr.player.id,
        name,
        tokenIdx: 0,
        pos: 0,
        skip: 0,
        curse: 0,
        isBot: false,
      },
    ];

    // Salva anche la password nel config move (usata per la verifica lato client)
    await req("POST", "/games/" + G.gameId + "/moves", {
      playerId: G.myId,
      data: {
        type: "config",
        maxPlayers: max,
        bots: [],
        isPrivate,
        password: isPrivate ? password : null,
      },
    });

    saveLocal();
    updateHash();
    showScreen("sc-lobby");
    await renderLobby();
    startPoll("lobby");
  } catch (e) {
    setSt("home", "Errore: " + e.message, "err");
  }
}

// ══════════════════════════════════════════════════════════
// BROWSE
// ══════════════════════════════════════════════════════════
async function showBrowse() {
  showScreen("sc-browse");
  await fetchLobbies();
}

async function fetchLobbies() {
  setSt("browse", "", "");
  document.getElementById("games-grid").innerHTML =
    '<div class="no-games">Caricamento…</div>';
  try {
    // 1. IL TRUCCO È QUI: Se non abbiamo l'API key in memoria, la carichiamo subito!
    if (!G.apiKey) {
      G.apiKey = await register(); 
    }

    // 2. Ora la richiesta a /games avrà la chiave e non darà più errore 401
    const r = await req("GET", "/games");
    
    const TWO_HOURS = 5 * 60 * 1000;
    const now = Date.now();

    // Pulizia vecchie partite (opzionale, ma mantiene pulito il DB)
    const old = (r.games || []).filter(
      (g) => now - new Date(g.createdAt).getTime() >= TWO_HOURS
    );
    old.forEach((g) => {
      req("DELETE", "/games/" + g.id).catch(() => {});
    });

    // Mappiamo i dati del DB per farli capire all'interfaccia grafica
    const mappedGames = (r.games || []).map(g => {
      const cfg = g.moves?.find(m => m.data && m.data.type === "config");
      return {
        id: g.id,
        name: g.name,
        playerCount: g.players ? g.players.length : 0,
        maxPlayers: cfg ? cfg.data.maxPlayers : 4,
        isPrivate: cfg ? !!cfg.data.isPrivate : false,
        createdAt: g.createdAt,
        apiKey: G.apiKey
      };
    });

    // Mostriamo solo partite recenti e con posti liberi
    L.available = mappedGames.filter(
      (g) =>
        g.playerCount > 0 &&
        g.playerCount < g.maxPlayers && 
        now - new Date(g.createdAt).getTime() < TWO_HOURS
    );
    
    renderBrowse();
  } catch (e) {
    document.getElementById("games-grid").innerHTML =
      '<div class="no-games">Errore: ' + esc(e.message) + "</div>";
  }
}

function renderBrowse() {
  const grid = document.getElementById("games-grid");
  const q = (document.getElementById("search-lobby")?.value || "")
    .trim()
    .toLowerCase();
  const list = q
    ? L.available.filter((g) => (g.name || "").toLowerCase().includes(q))
    : L.available;
  if (!list.length) {
    grid.innerHTML = q
      ? '<div class="no-games">Nessuna partita trovata per "' +
        esc(q) +
        '"</div>'
      : '<div class="no-games">Nessuna partita disponibile.<br>Creane una dalla schermata principale!</div>';
    return;
  }
  grid.innerHTML = "";
  list.forEach((g) => {
    const full = g.playerCount >= g.maxPlayers;
    const div = document.createElement("div");
    div.className = "game-card" + (full ? " full" : "");
    if (!full) div.onclick = () => clickGame(g);
    div.innerHTML =
      '<div class="gc-icon">🎲</div>' +
      '<div class="gc-info"><div class="gc-name">' +
      esc(g.name || "Partita") +
      "</div>" +
      '<div class="gc-meta">Creata ' +
      timeAgo(g.createdAt) +
      "</div></div>" +
      '<div class="gc-right"><div class="gc-slots">👥 ' +
      g.playerCount +
      "/" +
      g.maxPlayers +
      (full ? " • piena" : "") +
      "</div>" +
      (g.isPrivate
        ? '<div class="gc-lock">🔒 Privata</div>'
        : '<div class="gc-open">🔓 Aperta</div>') +
      "</div>";
    grid.appendChild(div);
  });
}

async function clickGame(g) {
  const name = document.getElementById("b-name").value.trim();
  if (!name) {
    setSt("browse", "Inserisci prima il tuo nome", "err");
    return;
  }
  if (g.isPrivate) {
    L.pendingGame = g;
    document.getElementById("pw-name").value = name;
    document.getElementById("pw-modal").classList.add("on");
  } else {
    try {
      await doJoinLobby(g.id, g.apiKey, name, null);
    } catch (e) {
      setSt("browse", "Errore: " + e.message, "err");
    }
  }
}

async function quickMatch() {
  const name = document.getElementById("b-name").value.trim();
  if (!name) {
    setSt("browse", "Inserisci prima il tuo nome", "err");
    return;
  }
  setSt("browse", "⚡ Cercando partita…", "");
  document.getElementById("btn-quick").disabled = true;
  try {
    await fetchLobbies();
    const open = L.available.find(
      (g) => !g.isPrivate && g.playerCount < g.maxPlayers,
    );
    if (!open) {
      setSt("browse", "Nessuna partita aperta. Creane una!", "err");
      document.getElementById("btn-quick").disabled = false;
      return;
    }
    await doJoinLobby(open.id, open.apiKey, name, null);
  } catch (e) {
    setSt("browse", "Errore: " + e.message, "err");
    document.getElementById("btn-quick").disabled = false;
  }
}

async function doJoinLobby(gameId, gameApiKey, name, password) {
  // Protezione contro click multipli rapidi o chiamate concorrenti (connessione lenta)
  if (_joining) return;
  _joining = true;
  document
    .querySelectorAll(".btn-home-join,.btn-home-browse,.btn-lobby-join")
    .forEach((b) => (b.disabled = true));

  try {
    G.apiKey = gameApiKey;
    G.gameId = gameId;
    G.myName = name;
    G.isCreator = false;

    // ── Controlla se siamo già in questa partita (pagina ricaricata con connessione lenta) ──
    // saveLocal() salva 'oca_me_{gameId}' → usiamolo per riconoscerci
    let savedId = null;
    try {
      savedId = localStorage.getItem("oca_me_" + gameId);
    } catch (_) {}
    if (savedId) {
      try {
        const pr2 = await req("GET", "/games/" + gameId + "/players");
        const already = pr2.players.find((p) => p.id === savedId);
        if (already) {
          // Siamo già dentro: vai direttamente alla schermata di attesa senza creare un doppione
          G.myId = savedId;
          await syncPlayers();
          saveLocal();
          updateHash();
          closeModal();
          showScreen("sc-wait");
          renderWait();
          startPoll("wait");
          return;
        }
      } catch (_) {} // se la GET fallisce, procedi con il join normale
    }
    // ─────────────────────────────────────────────────────────────────────────

    const { maxPlayers, playerCount, cfgPassword, cfgPrivate } =
      await getConfig();

    // Verifica password lato frontend (il backend non fa questo check)
    if (cfgPrivate && cfgPassword) {
      if (!password || password !== cfgPassword)
        throw new Error("Password errata!");
    }
    if (playerCount >= maxPlayers)
      throw new Error("Partita piena (" + playerCount + "/" + maxPlayers + ")");

    const pr = await req("POST", "/games/" + gameId + "/players", { name });
    G.myId = pr.player.id;

    await syncPlayers();
    saveLocal();
    updateHash();
    closeModal();
    showScreen("sc-wait");
    renderWait();
    startPoll("wait");
  } finally {
    _joining = false;
    document
      .querySelectorAll(".btn-home-join,.btn-home-browse,.btn-lobby-join")
      .forEach((b) => (b.disabled = false));
  }
}

// ══════════════════════════════════════════════════════════
// MODAL PASSWORD
// ══════════════════════════════════════════════════════════
async function confirmJoin() {
  const name = document.getElementById("pw-name").value.trim();
  const password = document.getElementById("pw-input").value.trim();
  if (!name) return setSt("modal", "Inserisci il tuo nome", "err");
  if (!password) return setSt("modal", "Inserisci la password", "err");
  if (!L.pendingGame) return;
  try {
    await doJoinLobby(L.pendingGame.id, L.pendingGame.apiKey, name, password);
    L.pendingGame = null;
  } catch (e) {
    setSt("modal", "Errore: " + e.message, "err");
  }
}
function closeModal() {
  document.getElementById("pw-modal").classList.remove("on");
  document.getElementById("pw-input").value = "";
  setSt("modal", "", "");
}

// ══════════════════════════════════════════════════════════
// JOIN DA URL DIRETTO
// ══════════════════════════════════════════════════════════
// Nota: _joining è definito sopra, in cima alle var globali — doJoinLobby lo usa come guard unico
async function joinGame() {
  const name = document.getElementById("j-name").value.trim();
  let gameId = document.getElementById("j-id").value.trim();
  if (!gameId) {
    const h = hashParams();
    gameId = h.g || "";
  }
  if (!name) return setSt("join", "Inserisci il tuo nome", "err");
  if (!gameId) return setSt("join", "Inserisci il Game ID", "err");

  setSt("join", "Connessione…", "");
  // Recupera o genera apiKey (dal link di invito oppure tramite registrazione)
  let apiKey;
  try {
    const h = hashParams();
    apiKey = h.k || (await register());
  } catch (e) {
    setSt("join", "Errore registrazione: " + e.message, "err");
    return;
  }

  try {
    await doJoinLobby(gameId, apiKey, name, null);
  } catch (e) {
    setSt("join", "Errore: " + e.message, "err");
  }
}

async function getConfig() {
  const [mr, pr] = await Promise.all([
    req("GET", "/games/" + G.gameId + "/moves"),
    req("GET", "/games/" + G.gameId + "/players"),
  ]);
  const cfg = mr.moves.find((m) => m.data && m.data.type === "config");
  return {
    maxPlayers: cfg ? cfg.data.maxPlayers : 4,
    playerCount: pr.players.length,
    cfgPrivate: cfg ? !!cfg.data.isPrivate : false,
    cfgPassword: cfg ? cfg.data.password : null,
  };
}

// ══════════════════════════════════════════════════════════
// BOT
// ══════════════════════════════════════════════════════════
let _addingBot = false;

function _setBotBtnsLoading(loading) {
  document.querySelectorAll(".btn-bot").forEach((b) => {
    b.disabled = loading;
    if (loading) b.dataset.origText = b.textContent;
    else if (b.dataset.origText) b.textContent = b.dataset.origText;
  });
}

async function addBot() {
  if (_addingBot) return;
  _addingBot = true;
  _setBotBtnsLoading(true);
  try {
    const mr = await req("GET", "/games/" + G.gameId + "/moves");
    const cfg = mr.moves.find((m) => m.data && m.data.type === "config");
    const max = cfg ? cfg.data.maxPlayers : 4;
    if (G.players.length >= max) {
      toast("Partita già piena!", true);
      return;
    }

    const botNum = G.players.filter((p) => p.isBot).length + 1;
    const botName = "Bot " + botNum;
    const pr = await req("POST", "/games/" + G.gameId + "/players", {
      name: botName,
    });
    const tidx = G.players.length % 4;

    G.players.push({
      id: pr.player.id,
      name: botName,
      tokenIdx: tidx,
      pos: 0,
      skip: 0,
      curse: 0,
      isBot: true,
    });
    G.botIds.push(pr.player.id);

    await req("POST", "/games/" + G.gameId + "/moves", {
      playerId: G.myId,
      data: { type: "config_update", bots: G.botIds },
    });
    await renderLobby();
  } catch (e) {
    toast("Errore aggiunta bot: " + e.message, true);
  } finally {
    _addingBot = false;
    _setBotBtnsLoading(false);
  }
}

async function removeBot() {
  if (_addingBot) return;
  if (G.botIds.length === 0) return;
  _addingBot = true;
  _setBotBtnsLoading(true);
  const lastBotId = G.botIds[G.botIds.length - 1];
  try {
    await req("DELETE", "/games/" + G.gameId + "/players/" + lastBotId);
    G.players = G.players.filter((p) => p.id !== lastBotId);
    G.botIds = G.botIds.filter((id) => id !== lastBotId);
    await req("POST", "/games/" + G.gameId + "/moves", {
      playerId: G.myId,
      data: { type: "config_update", bots: G.botIds },
    });
    await renderLobby();
  } catch (e) {
    toast("Errore rimozione bot: " + e.message, true);
  } finally {
    _addingBot = false;
    _setBotBtnsLoading(false);
  }
}

// ══════════════════════════════════════════════════════════
// AVVIA PARTITA
// ══════════════════════════════════════════════════════════
async function startGame() {
  // Ferma SUBITO il lobby poll: se scattasse un altro poll('lobby') chiamerebbe
  // syncPlayers() che resetta G.players all'ordine del server, sovrascrivendo
  // il sort per lancio iniziale e facendo sempre partire il creatore per primo.
  if (pollTimer) clearInterval(pollTimer);

  try {
    // Genera board randomica
    G.boardConfig = generateBoardConfig();

    // Lancia dado per tutti i giocatori (lancio iniziale)
    const initRolls = {};
    G.players.forEach((p) => {
      initRolls[p.id] = Math.floor(Math.random() * 6) + 1;
    });

    // Gestione pareggi: ri-tira TUTTI i pareggiati (non solo il primo posto)
    // finché ogni giocatore ha un numero unico.
    const tieRounds = [];
    let currentRolls = { ...initRolls };

    function findAllTied(rolls) {
      const groups = {};
      Object.entries(rolls).forEach(([id, val]) => {
        groups[val] = groups[val] || [];
        groups[val].push(id);
      });
      return Object.values(groups)
        .filter((ids) => ids.length > 1)
        .flat();
    }

    let _tiedIds = findAllTied(currentRolls);
    while (_tiedIds.length > 0) {
      const round = {};
      _tiedIds.forEach((id) => {
        round[id] = Math.floor(Math.random() * 6) + 1;
      });
      tieRounds.push(round);
      _tiedIds.forEach((id) => {
        currentRolls[id] = round[id];
      });
      _tiedIds = findAllTied(currentRolls);
    }
    const winnerId = G.players.reduce(
      (best, p) =>
        (currentRolls[p.id] || 0) > (currentRolls[best] || 0) ? p.id : best,
      G.players[0].id,
    );

    // Ordina per dado finale decrescente (il vincitore è sempre primo)
    G.players = [...G.players].sort((a, b) => {
      if (a.id === winnerId) return -1;
      if (b.id === winnerId) return 1;
      return (currentRolls[b.id] || 0) - (currentRolls[a.id] || 0);
    });

    // Posta move start con config
    await req("POST", "/games/" + G.gameId + "/moves", {
      playerId: G.myId,
      data: {
        type: "start",
        boardConfig: G.boardConfig,
        playerOrder: G.players.map((p) => p.id),
        initRolls,
        tieRounds,
        winnerId,
      },
    });
    await req("PUT", "/games/" + G.gameId, { status: "active" });

    G.turn = 0;
    G.log = [];
    G.over = false;
    G.winner = null;
    G.ver = 0;
    _waitTransitioning = false; // reset: i joiner possono ora ricevere il segnale di start

    // Mostra il game screen subito (senza video intermissione — ora la facciamo prima)
    // poi mostra l'animazione dadi iniziale visibile sul board, poi avvia i bot
    await showGameScreen();
    await showInitRollAnimation({ rolls: initRolls, tieRounds, winnerId });
    G._turnStarted = Date.now(); // resetta timer turno DOPO l'animazione iniziale
    render(); // aggiorna UI: avvia autoRoll se è il mio turno
    checkBotTurn();
  } catch (e) {
    setSt("lobby", "Errore: " + e.message, "err");
  }
}

// ══════════════════════════════════════════════════════════
// ANIMAZIONE LANCIO INIZIALE
// ══════════════════════════════════════════════════════════
async function showInitRollAnimation(rollData) {
  if (_initRollRunning) return; // evita doppia animazione simultanea
  _initRollRunning = true;
  // Compatibilità con vecchio formato (oggetto piatto {id:roll})
  const rolls = rollData.rolls || rollData;
  const tieRounds = rollData.tieRounds || [];
  const winnerId = rollData.winnerId || G.players[0]?.id;

  const ov = document.getElementById("initroll-ov");
  const grid = document.getElementById("initroll-grid");
  const winEl = document.getElementById("initroll-winner");
  if (!ov) {
    _initRollRunning = false;
    return;
  }

  clearAutoRollTimer(); // blocca il countdown durante l'animazione iniziale
  ov.classList.add("on");
  grid.innerHTML = "";
  winEl.textContent = "";

  // Crea un cubo 3D reale per ogni giocatore
  G.players.forEach((p, idx) => {
    const div = document.createElement("div");
    div.className = "ir-player";
    div.innerHTML =
      '<img class="ir-tok" src="' +
      TOKEN_IMGS[p.tokenIdx !== undefined ? p.tokenIdx % 4 : idx % 4] +
      '" alt="">' +
      '<div class="ir-name">' +
      esc(p.name) +
      "</div>" +
      '<div class="ir-die">' +
      '<div class="dice-scene" style="width:62px;height:62px">' +
      cubeHTML("ird-" + p.id, "ir-cube") +
      "</div>" +
      "</div>";
    grid.appendChild(div);
  });
  initCubes(); // popola i pallini sulle facce dei nuovi cubi

  // Lancio "casuale" iniziale per mostrare che si sta tirando
  G.players.forEach((p) => {
    const el = document.getElementById("ird-" + p.id);
    if (el) setDiceVal(el, Math.ceil(Math.random() * 6));
  });

  await wait(1100); // attendi fine primo spin

  // Mostra dadi primo turno — evidenzia TUTTI i pareggiati (non solo il massimo)
  const maxFirst = Math.max(...G.players.map((p) => rolls[p.id] || 0));
  const hasTie = tieRounds.length > 0;
  // Trova tutti i valori duplicati nel lancio iniziale
  const rollCounts = {};
  G.players.forEach((p) => {
    const v = rolls[p.id] || 1;
    rollCounts[v] = (rollCounts[v] || 0) + 1;
  });
  G.players.forEach((p) => {
    const el = document.getElementById("ird-" + p.id);
    if (!el) return;
    el.classList.remove("ir-winner", "ir-tied");
    setDiceVal(el, rolls[p.id] || 1);
    const v = rolls[p.id] || 1;
    if (rollCounts[v] > 1) {
      el.classList.add("ir-tied"); // pareggiato a qualsiasi valore
    } else if (v === maxFirst && !hasTie) {
      el.classList.add("ir-winner");
    }
  });

  await wait(1100); // attendi fine spin risultato

  // Rounds di spareggio
  for (let ri = 0; ri < tieRounds.length; ri++) {
    const round = tieRounds[ri];
    const tiedInRound = G.players.filter((p) => round[p.id] !== undefined);

    await wait(700);
    winEl.textContent =
      "🤝 Pareggio! Ri-tiro per: " + tiedInRound.map((p) => p.name).join(" e ");

    await wait(300);
    // Lancia casuale per i giocatori in pareggio
    tiedInRound.forEach((p) => {
      const el = document.getElementById("ird-" + p.id);
      if (el) {
        el.classList.remove("ir-winner", "ir-tied");
        setDiceVal(el, Math.ceil(Math.random() * 6));
      }
    });

    await wait(1100); // attendi spin casuale
    const stillTied = ri < tieRounds.length - 1;
    // Evidenzia pareggi residui in questo round
    const roundCounts = {};
    tiedInRound.forEach((p) => {
      const v = round[p.id] || 1;
      roundCounts[v] = (roundCounts[v] || 0) + 1;
    });
    tiedInRound.forEach((p) => {
      const el = document.getElementById("ird-" + p.id);
      if (!el) return;
      setDiceVal(el, round[p.id] || 1);
      if (roundCounts[round[p.id] || 1] > 1 || stillTied) {
        el.classList.add("ir-tied");
      } else {
        el.classList.add("ir-winner");
      }
    });
    await wait(1100); // attendi spin risultato spareggio
    winEl.textContent = "";
  }

  await wait(600);
  const winner = G.players.find((p) => p.id === winnerId) || G.players[0];
  winEl.textContent = "🏆 " + winner.name + " inizia per primo!";

  await wait(2800);
  ov.classList.remove("on");
  _initRollRunning = false;
}

// ══════════════════════════════════════════════════════════
// SYNC GIOCATORI
// ══════════════════════════════════════════════════════════
async function syncPlayers() {
  const [pr, mr] = await Promise.all([
    req("GET", "/games/" + G.gameId + "/players"),
    req("GET", "/games/" + G.gameId + "/moves"),
  ]);

  // Usa SOLO config_update (non il config iniziale) per aggiornare G.botIds.
  // Se non è ancora arrivato nessun config_update (es. durante addBot prima del POST)
  // teniamo il valore locale già impostato, evitando il flash "Bot: 0 aggiunti".
  const cfgUpdateMoves = mr.moves.filter(
    (m) => m.data && m.data.type === "config_update",
  );
  const latestCfgUpdate = cfgUpdateMoves[cfgUpdateMoves.length - 1];
  if (latestCfgUpdate) {
    G.botIds = latestCfgUpdate.data.bots || [];
  }
  // se nessun config_update trovato, G.botIds resta invariato (valore locale)
  const botSet = new Set(G.botIds);

  const existing = {};
  G.players.forEach((p) => (existing[p.id] = p));

  G.players = pr.players.map((p, i) => {
    const isBot = botSet.has(p.id);
    if (existing[p.id]) return { ...existing[p.id], name: p.name, isBot };
    return {
      id: p.id,
      name: p.name,
      tokenIdx: i % 4,
      pos: 0,
      skip: 0,
      curse: 0,
      isBot,
    };
  });
}

// ══════════════════════════════════════════════════════════
// POLLING
// ══════════════════════════════════════════════════════════
function startPoll(phase) {
  if (pollTimer) clearInterval(pollTimer);
  // Reset flag di transizione quando si entra in una nuova fase di attesa
  if (phase === "wait") _waitTransitioning = false;
  // Lobby/wait: 2000ms — nessuna fretta, riduce carico sul server/tunnel
  // In partita: 800ms — abbastanza reattivo senza sovraccaricare il tunnel
  // (BroadcastChannel gestisce gli aggiornamenti istantanei tra tab stessa macchina)
  const interval = phase === "game" ? 800 : 2000;
  pollTimer = setInterval(() => poll(phase), interval);
}

async function poll(phase) {
  try {
    if (phase === "lobby") {
      await syncPlayers();
      const mr = await req("GET", "/games/" + G.gameId + "/moves");
      syncChatFromMoves(mr.moves);
      await renderLobby(mr);
    } else if (phase === "wait") {
      await syncPlayers();
      const mr = await req("GET", "/games/" + G.gameId + "/moves");
      syncChatFromMoves(mr.moves);
      renderWait();
      const startMv = mr.moves.find((m) => m.data && m.data.type === "start");
      if (startMv && !_waitTransitioning) {
        _waitTransitioning = true;
        clearInterval(pollTimer);
        await loadGameState(mr);
        await showGameScreen(); // salta intermissione, mostra subito il board
        if (G._initRolls) {
          await showInitRollAnimation(G._initRolls);
          G._initRolls = null;
        }
        G._turnStarted = Date.now(); // resetta timer turno DOPO l'animazione iniziale
        render(); // aggiorna UI: avvia autoRoll se è il mio turno
        checkBotTurn();
      }
    } else if (phase === "game") {
      await syncGame();
    }
  } catch (_) {}
}

async function loadGameState(mr) {
  if (!mr) mr = await req("GET", "/games/" + G.gameId + "/moves");

  const startMv = mr.moves.find((m) => m.data && m.data.type === "start");
  if (startMv) {
    if (startMv.data.boardConfig) G.boardConfig = startMv.data.boardConfig;
    if (startMv.data.initRolls)
      G._initRolls = {
        rolls: startMv.data.initRolls,
        tieRounds: startMv.data.tieRounds || [],
        winnerId: startMv.data.winnerId || startMv.data.playerOrder?.[0],
      };
    if (startMv.data.playerOrder) {
      const order = startMv.data.playerOrder;
      G.players = order
        .map((id) => G.players.find((p) => p.id === id))
        .filter(Boolean);
    }
  }

  const sts = mr.moves.filter((m) => m.data && m.data.type === "state");
  if (!sts.length) {
    G.turn = 0;
    G.log = [];
    G.over = false;
    G.ver = 0;
  } else {
    applyState(sts[sts.length - 1].data);
    G.ver = sts.length;
  }
  syncChatFromMoves(mr.moves);
}

async function syncGame() {
  if (G.over || _syncLock) return;
  _syncLock = true;
  try {
    const mr = await req("GET", "/games/" + G.gameId + "/moves");
    const sts = mr.moves.filter((m) => m.data && m.data.type === "state");

    syncChatFromMoves(mr.moves);

    if (!sts.length || sts.length <= G.ver) {
      checkDisconnectedPlayer(); // nessuna mossa nuova: controlla se qualcuno è disconnesso
      return;
    }

    const newState = sts[sts.length - 1].data;
    G.ver = sts.length;
    G._turnStarted = Date.now(); // nuova mossa ricevuta: resetta timer turno

    // Rileva se un giocatore disconnesso è tornato (ha tirato da solo)
    if (
      newState.animPlayerId &&
      !newState.autoSkipped &&
      G._disconnected.has(newState.animPlayerId)
    ) {
      const back = G.players.find((p) => p.id === newState.animPlayerId);
      if (back) {
        G._disconnected.delete(newState.animPlayerId);
        toast("✅ " + back.name + " è tornato!");
        addLog("✅ " + back.name + " si è ricollegato");
      }
    }

    // Mostra il dado dell'avversario PRIMA dell'animazione (come farebbe un dado fisico)
    const movedPlayer = G.players.find((p) => p.id === newState.animPlayerId);
    const isManagedLocally =
      newState.animPlayerId === G.myId ||
      (canManage() && movedPlayer?.isBot) ||
      (canManage() && newState.autoSkipped);
    if (newState.lastRoll && !isManagedLocally) {
      const dEl = document.getElementById("dice");
      const rEl = document.getElementById("dice-red");
      const rdw = document.getElementById("dice-red-wrap");
      // Avvia rotazione 3D del dado avversario
      if (dEl) setDiceVal(dEl, newState.lastRoll);
      if (rEl) {
        if (newState.lastRedRoll) {
          if (rdw) rdw.style.display = "flex";
          rEl.offsetHeight; // forza reflow perché la transizione parta correttamente
          setDiceVal(rEl, newState.lastRedRoll);
        } else {
          if (rdw) rdw.style.display = "none";
        }
      }
      await wait(1100); // attendi fine transizione
    }

    // Replay animazione pedina remota (solo se non è una mossa già animata localmente)
    if (
      newState.animPath &&
      newState.animPath.length > 1 &&
      newState.animPlayerId &&
      !isManagedLocally
    ) {
      if (!_animating) {
        if (movedPlayer) {
          movedPlayer.pos = newState.animPath[0];
          for (let i = 1; i < newState.animPath.length; i++) {
            const fromPos = newState.animPath[i - 1];
            const targetPos = newState.animPath[i];
            // Dal secondo waypoint in poi, il giocatore è su una casella speciale
            const sp = i >= 2 && G.boardConfig ? G.boardConfig[fromPos] : null;
            if (sp?.type === "maze") {
              await animateTeleport(movedPlayer, targetPos);
            } else if (sp?.action === "death") {
              await animateDeath(movedPlayer);
            } else if (sp?.type === "bridge") {
              flashCell(fromPos, "cell-flash-gold", 320);
              await animateMovement(movedPlayer, targetPos, 60);
            } else if (sp?.action === "goose") {
              flashCell(fromPos, "cell-flash-green", 420);
              await animateMovement(movedPlayer, targetPos, 150);
            } else {
              await animateMovement(movedPlayer, targetPos);
            }
          }
        }
        _animating = false; // reset solo se abbiamo effettivamente animato noi
      }
      // Se _animating era già true (animazione locale in corso), NON resettiamo
    }

    applyState(newState);
    render();
    if (G.over) {
      clearInterval(pollTimer);
      showWinner();
      return;
    }
    checkBotTurn();
  } catch (_) {
  } finally {
    _syncLock = false;
  }
}

function applyState(s) {
  // Usa currentPlayerId (stabile, order-independent) se disponibile,
  // altrimenti fallback a currentPlayerIndex per compatibilità con stati vecchi.
  if (s.currentPlayerId) {
    const idx = G.players.findIndex((p) => p.id === s.currentPlayerId);
    G.turn = idx >= 0 ? idx : 0;
  } else {
    G.turn = s.currentPlayerIndex || 0;
  }
  G.over = !!s.gameOver;
  G.winner = s.winner || null;
  G.log = s.log ? s.log.map((l) => l.text) : G.log;
  if (s.boardConfig && !G.boardConfig) G.boardConfig = s.boardConfig;
  G.players.forEach((p) => {
    if (s.positions && s.positions[p.id] !== undefined)
      p.pos = s.positions[p.id];
    if (s.skippedTurns && s.skippedTurns[p.id] !== undefined)
      p.skip = s.skippedTurns[p.id];
    if (s.curseState && s.curseState[p.id] !== undefined)
      p.curse = s.curseState[p.id];
  });
}

// ══════════════════════════════════════════════════════════
// CHAT
// ══════════════════════════════════════════════════════════
function syncChatFromMoves(moves) {
  const chatMoves = moves.filter((m) => m.data && m.data.type === "chat");
  if (chatMoves.length <= L.chatMsgCount) return;
  for (let i = L.chatMsgCount; i < chatMoves.length; i++) {
    const m = chatMoves[i];
    L.messages.push({
      playerName: m.data.playerName,
      text: m.data.text,
      isSystem: !!m.data.isSystem,
      isMe: m.data.playerName === G.myName,
    });
  }
  L.chatMsgCount = chatMoves.length;
  renderChat();
}

function renderChat() {
  ["lobby", "wait", "game"].forEach((ctx) => {
    const el = document.getElementById("chat-" + ctx);
    if (!el) return;
    if (!L.messages.length) {
      el.innerHTML = '<div class="chat-msg sys">Nessun messaggio…</div>';
      return;
    }
    el.innerHTML = "";
    L.messages.forEach((msg) => {
      const d = document.createElement("div");
      d.className =
        "chat-msg" + (msg.isSystem ? " sys" : "") + (msg.isMe ? " me" : "");
      d.innerHTML = msg.isSystem
        ? "⚙ " + esc(msg.text)
        : '<span class="cm-name">' +
          esc(msg.playerName) +
          ":</span>" +
          esc(msg.text);
      el.appendChild(d);
    });
    el.scrollTop = el.scrollHeight;
  });
}

async function sendMessage() {
  const ids = ["ci-lobby", "ci-wait", "ci-game"];
  let input = null;
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el && el.offsetParent !== null) {
      input = el;
      break;
    }
  }
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  L.messages.push({
    playerName: G.myName || "Anonimo",
    text,
    isSystem: false,
    isMe: true,
  });
  L.chatMsgCount++;
  renderChat();
  try {
    await req("POST", "/games/" + G.gameId + "/moves", {
      playerId: G.myId,
      data: { type: "chat", playerName: G.myName || "Anonimo", text },
    });
  } catch (e) {
    console.warn("chat send failed", e.message);
  }
}

// ══════════════════════════════════════════════════════════
// RENDER LOBBY / WAIT
// ══════════════════════════════════════════════════════════
let _lobbyRenderKey = ""; // chiave per evitare re-render inutili

async function renderLobby(mr) {
  // Calcola una chiave che rappresenta lo stato attuale della lobby
  const newKey =
    G.players.map((p) => p.id + "|" + p.name + "|" + p.isBot).join(",") +
    "|bots:" +
    G.botIds.length;
  const forceRender = newKey !== _lobbyRenderKey;
  _lobbyRenderKey = newKey;

  // Ridisegna la lista solo se qualcosa è cambiato (evita flickering)
  if (forceRender) {
    const ul = document.getElementById("lobby-players");
    ul.innerHTML = "";
    G.players.forEach((p, idx) => {
      const div = document.createElement("div");
      div.className = "player-item";
      div.innerHTML =
        '<img class="pdot" style="width:24px;height:24px;border-radius:50%;object-fit:cover;border:2px solid rgba(255,255,255,0.3)" src="' +
        TOKEN_IMGS[p.tokenIdx !== undefined ? p.tokenIdx % 4 : idx % 4] +
        '" alt="">' +
        '<div class="pinfo"><div class="pname">' +
        esc(p.name) +
        (p.isBot ? '<span class="bot-badge">🤖 Bot</span>' : "") +
        "</div>" +
        '<div class="ptag' +
        (p.id === G.myId ? " you" : "") +
        '">' +
        (p.id === G.myId
          ? "👑 Tu (creatore)"
          : p.isBot
            ? "🤖 Giocatore automatico"
            : "✅ Entrato") +
        "</div></div>";
      ul.appendChild(div);
    });
  }

  // Usa le moves già disponibili (passate dal poll) per evitare una richiesta extra
  try {
    const moves = mr?.moves || [];
    const cfg = moves.find((m) => m.data && m.data.type === "config");
    const max = cfg ? cfg.data.maxPlayers : 4;
    const canAdd = G.players.length < max;
    const bs = document.getElementById("bot-section");
    const botHtml =
      canAdd || G.botIds.length > 0
        ? '<div class="bot-section">' +
          '<div class="bot-section-title">🤖 Bot: ' +
          G.botIds.length +
          " aggiunti</div>" +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
          (G.botIds.length > 0
            ? '<button class="btn btn-gray btn-bot" onclick="removeBot()" style="flex:1">➖ Rimuovi Bot</button>'
            : "") +
          (canAdd
            ? '<button class="btn btn-purple btn-bot" onclick="addBot()" style="flex:1">➕ Aggiungi Bot</button>'
            : "") +
          "</div></div>"
        : "";
    if (bs.innerHTML !== botHtml) bs.innerHTML = botHtml;
  } catch (_) {}

  const can = G.players.length >= 2;
  document.getElementById("btn-start").disabled = !can;
  document.getElementById("lobby-hint").textContent = can
    ? G.players.length + " partecipanti — puoi iniziare!"
    : "Aspetta almeno un altro giocatore… (" + G.players.length + " presenti)";
  document.getElementById("lobby-url").textContent = "🔗 " + buildShareUrl();
}

let _waitRenderKey = "";

function renderWait() {
  const newKey = G.players.map((p) => p.id + "|" + p.name).join(",");
  if (newKey === _waitRenderKey) return; // nessun cambiamento, non ridisegnare
  _waitRenderKey = newKey;

  const ul = document.getElementById("wait-players");
  ul.innerHTML = "";
  G.players.forEach((p, idx) => {
    const div = document.createElement("div");
    div.className = "player-item";
    div.innerHTML =
      '<img class="pdot" style="width:24px;height:24px;border-radius:50%;object-fit:cover;border:2px solid rgba(255,255,255,0.3)" src="' +
      TOKEN_IMGS[p.tokenIdx !== undefined ? p.tokenIdx % 4 : idx % 4] +
      '" alt="">' +
      '<div class="pinfo"><div class="pname">' +
      esc(p.name) +
      (p.isBot ? '<span class="bot-badge">🤖 Bot</span>' : "") +
      "</div>" +
      '<div class="ptag' +
      (p.id === G.myId ? " you" : "") +
      '">' +
      (p.id === G.myId ? "✅ Sei tu" : p.isBot ? "🤖 Bot" : "In attesa") +
      "</div></div>";
    ul.appendChild(div);
  });
}

// ══════════════════════════════════════════════════════════
// GAME SCREEN
// ══════════════════════════════════════════════════════════
async function showGameScreen() {
    document.querySelectorAll(".screen").forEach((s) => {
        s.classList.remove("on")
        s.style.display = "none";
  });
  document.getElementById("game-screen").style.display = "flex";
  if (!G.boardConfig) G.boardConfig = generateBoardConfig();
  buildBoard();
  render();
  renderChat();
  startPoll("game");
  saveSession(); // salva sessione per eventuale riconnessione
}

function buildBoard() {
  const board = document.getElementById("board");
  board.innerHTML = "";
  const rows = Math.ceil((CELLS + 1) / COLS);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < COLS; c++) {
      const ac = r % 2 === 1 ? COLS - 1 - c : c;
      const n = r * COLS + ac;
      const div = document.createElement("div");
      if (n > CELLS) {
        div.className = "cell";
        div.style.visibility = "hidden";
        board.appendChild(div);
        continue;
      }
      const sp = G.boardConfig ? G.boardConfig[n] : null;
      let cls = "cell";
      if (n === 0) cls += " c-start";
      else if (n === CELLS) cls += " c-finish";
      else if (sp) cls += " c-" + sp.type;
      div.className = cls;
      div.id = "c" + n;
      let html = '<span class="cn">' + n + "</span>";
      if (n === 0)
        html += '<span class="ci">🏁</span><span class="cl">Partenza</span>';
      else if (n === CELLS)
        html += '<span class="ci">🏆</span><span class="cl">Arrivo</span>';
      else if (sp)
        html +=
          '<span class="ci">' +
          sp.icon +
          '</span><span class="cl">' +
          sp.label +
          (sp.to !== undefined ? "→" + sp.to : "") +
          "</span>";
      
      html += '<div class="pcw"></div>';
      div.innerHTML = html;
      board.appendChild(div);
    }
  }
}

// ══════════════════════════════════════════════════════════
// RENDER
// ══════════════════════════════════════════════════════════
function render() {
  renderToks();

  const sb = document.getElementById("scores");
  sb.innerHTML = "";
  G.players.forEach((p, idx) => {
    const div = document.createElement("div");
    div.className =
      "sr" +
      (idx === G.turn && !G.over ? " active" : "") +
      (p.id === G.myId ? " me" : "");
    const pct = Math.round((p.pos / CELLS) * 100);
    div.innerHTML =
      '<img class="sdot" src="' +
      TOKEN_IMGS[p.tokenIdx !== undefined ? p.tokenIdx % 4 : idx % 4] +
      '" alt="">' +
      '<div class="sname">' +
      esc(p.name) +
      (p.isBot ? '<span class="bot-badge">Bot</span>' : "") +
      (p.id === G.myId ? ' <small style="color:#f5af19">(tu)</small>' : "") +
      "</div>" +
      '<div class="spos-wrap">' +
      '<div class="spos">' +
      p.pos +
      "/" +
      CELLS +
      (p.skip > 0 ? " ⏸" + p.skip : "") +
      (p.curse > 0 ? " 💜" + p.curse : "") +
      "</div>" +
      '<div class="spbar-bg"><div class="spbar" style="width:' +
      pct +
      '%"></div></div>' +
      "</div>";
    sb.appendChild(div);
  });

  const lb = document.getElementById("log-box");
  lb.innerHTML = "";
  [...G.log].reverse().forEach((t) => {
    const e = document.createElement("div");
    e.className = "log-e";
    e.textContent = t;
    lb.appendChild(e);
  });

  const p = G.players[G.turn];
  const btn = document.getElementById("btn-roll");
  const tn = document.getElementById("turn-name");
  const badge = document.getElementById("turn-badge");
  if (G.over || !p) {
    tn.textContent = "Partita finita!";
    badge.innerHTML = "";
    if (btn) btn.disabled = true;
    clearAutoRollTimer();
    return;
  }

  const myTurn = p.id === G.myId && !p.isBot;
  tn.innerHTML =
    "<span>" +
    (p.isBot ? "🤖 " : "") +
    esc(p.name) +
    (p.curse > 0 ? " 💜" : "") +
    "</span>";
  // Disabilita anche se un tiro è già in corso (_doRollRunning), per evitare doppio click
  if (btn) btn.disabled = !myTurn || _doRollRunning;
  badge.innerHTML = p.isBot
    ? '<span class="badge-turn badge-wait">🤖 Turno del Bot…</span>'
    : myTurn
      ? '<span class="badge-turn badge-go">🎯 Tocca a TE!</span>'
      : '<span class="badge-turn badge-wait">⏳ Turno di ' +
        esc(p.name) +
        "…</span>";

  if (myTurn) startAutoRollTimer();
  else clearAutoRollTimer();
}

// ══════════════════════════════════════════════════════════
// AUTO-ROLL TIMER
// ══════════════════════════════════════════════════════════
function startAutoRollTimer() {
  if (_initRollRunning) return; // non avviare durante l'animazione dadi iniziale
  const tid = G.players[G.turn]?.id;
  if (autoRollTurnId === tid && autoRollTimer) return;
  clearAutoRollTimer();
  autoRollTurnId = tid;
  autoRollCount = 10;
  updateARDisplay();
  autoRollTimer = setInterval(() => {
    autoRollCount--;
    updateARDisplay();
    if (autoRollCount <= 0) {
      clearAutoRollTimer();
      rollDice();
    }
  }, 1000);
}

function clearAutoRollTimer() {
  if (autoRollTimer) {
    clearInterval(autoRollTimer);
    autoRollTimer = null;
  }
  autoRollCount = 0;
  autoRollTurnId = null;
  updateARDisplay();
}

function updateARDisplay() {
  const el = document.getElementById("autoroll-countdown");
  if (!el) return;
  if (autoRollCount > 0) {
    el.textContent = "⏱ Auto-tiro in " + autoRollCount + "s…";
    el.style.display = "block";
  } else {
    el.textContent = "";
    el.style.display = "none";
  }
}

// ══════════════════════════════════════════════════════════
// DADO
// ══════════════════════════════════════════════════════════
async function rollDice() {
  if (G.over) return;
  const p = G.players[G.turn];
  if (!p || p.id !== G.myId) return;
  await doRoll(p);
}

async function doRoll(p) {
  if (_doRollRunning) return; // evita chiamate concorrenti (es. due dispositivi come stesso giocatore)
  _doRollRunning = true;
  const btn = document.getElementById("btn-roll");
  if (btn) btn.disabled = true;
  clearAutoRollTimer();

  // ── SAFETY WATCHDOG: se doRoll non si risolve entro 25s, sblocca automaticamente ──
  // Protegge da background-tab setTimeout throttling o eccezioni impreviste.
  const _watchdog = setTimeout(() => {
    if (_doRollRunning) {
      console.warn("doRoll watchdog: sblocco forzato dopo 25s");
      _animating = false;
      _doRollRunning = false;
      const btn2 = document.getElementById("btn-roll");
      if (btn2) btn2.disabled = false;
      render();
      checkBotTurn();
    }
  }, 25000);

  // ── PRE-FLIGHT: verifica sul server che sia ancora il turno di p ──────────
  // Con più dispositivi contemporanei, due client potrebbero tirare quasi in
  // contemporanea. Questa GET rapida rileva se qualcun altro ha già tirato
  // (G.ver < sts.length) e, in quel caso, annulla questo tiro e sincronizza.
  try {
    const _mr = await req("GET", "/games/" + G.gameId + "/moves");
    const _sts = _mr.moves.filter((m) => m.data && m.data.type === "state");
    if (_sts.length > G.ver) {
      const _latest = _sts[_sts.length - 1].data;
      // Usa currentPlayerId (nuovo) o fallback a currentPlayerIndex (vecchi stati)
      const _serverPlayerId =
        _latest.currentPlayerId ||
        G.players[_latest.currentPlayerIndex ?? 0]?.id;
      if (_serverPlayerId !== p.id) {
        // Sul server non è più il turno di p — qualcun altro ha già tirato
        clearTimeout(_watchdog);
        _doRollRunning = false;
        G.ver = _sts.length;
        applyState(_latest);
        syncChatFromMoves(_mr.moves);
        render();
        checkBotTurn();
        return; // annulla questo tiro
      }
      // È ancora il turno di p ma ci sono altre mosse nuove — aggiorna e prosegui
      G.ver = _sts.length;
      applyState(_latest);
    }
  } catch (_e) {
    /* errore di rete: procedi comunque */
  }
  // ─────────────────────────────────────────────────────────────────────────

  // Avvolgi tutta la logica di gioco in try/catch: se qualcosa va storto
  // (rete, eccezione inattesa) _doRollRunning viene comunque resettato
  // e il gioco non si blocca.
  try {
    G._movePath = [p.pos]; // inizio registrazione percorso

    // Turno saltato
    if (p.skip > 0) {
      p.skip--;
      addLog(
        p.name +
          " salta il turno (" +
          (p.skip > 0 ? p.skip + " rimasti" : "ultimo salto") +
          ")",
      );
      _animating = false;
      await saveMove(0, p.name + " salta il turno");
      clearTimeout(_watchdog);
      _doRollRunning = false;
      nextTurn();
      return;
    }

    // Animazione dadi 3D
    const dEl = document.getElementById("dice");
    const rEl = document.getElementById("dice-red");
    const isCursed = (p.curse || 0) > 0;

    const roll = Math.floor(Math.random() * 6) + 1;
    const redRoll = isCursed ? Math.floor(Math.random() * 3) + 1 : 0;

    // Mostra/nascondi dado rosso
    const rdw = document.getElementById("dice-red-wrap");
    if (isCursed && rEl) {
      if (rdw) rdw.style.display = "flex";
      // Forza un reflow prima di cambiare il transform, altrimenti la transizione CSS
      // non parte perché il browser unisce display:flex + transform nello stesso frame
      if (rEl) rEl.offsetHeight; // eslint-disable-line no-unused-expressions
    } else if (rEl) {
      if (rdw) rdw.style.display = "none";
    }

    // Avvia rotazione 3D (la transizione CSS dura 1.1 s)
    if (dEl) setDiceVal(dEl, roll);
    if (isCursed && rEl) setDiceVal(rEl, redRoll);

    await wait(1100); // attendi fine transizione

    if (isCursed && rEl) {
      p.curse--;
      if (p.curse === 0)
        addLog("✨ " + p.name + " è guarito dalla Maledizione Paperosa!");
      else
        addLog(
          "💜 Maledizione! –" + redRoll + " (" + p.curse + " turni rimasti)",
        );
    }

    const movement = Math.max(0, roll - redRoll);
    const rawPos = p.pos + movement;
    const bounced = rawPos > CELLS;
    const np = bounced ? Math.max(0, CELLS - (rawPos - CELLS)) : rawPos;
    let msg;

    if (movement === 0) {
      msg =
        p.name +
        " tira " +
        roll +
        (isCursed ? " –" + redRoll + " = 0, non si muove!" : "");
    } else if (bounced) {
      msg =
        p.name +
        " tira " +
        roll +
        (isCursed ? " –" + redRoll : "") +
        ", rimbalza → Casella " +
        np;
    } else {
      msg =
        p.name +
        " tira " +
        roll +
        (isCursed
          ? " –" + redRoll + (movement !== roll ? " = " + movement : "")
          : "") +
        " → Casella " +
        np;
    }

    addLog(msg);

    // Animazione saltello sequenziale (curva andata + eventuale rimbalzo)
    if (bounced) {
      await animateMovement(p, CELLS); // va fino alla fine
      await animateMovement(p, np); // rimbalza indietro
    } else {
      await animateMovement(p, np);
    }

    await applySpecial(p, movement || roll);

    if (p.pos === CELLS) {
      G.over = true;
      G.winner = p.name;
      addLog("🏆 " + p.name + " HA VINTO!");
      _animating = false;
      await saveMove(roll, p.name + " HA VINTO!", redRoll);
      clearTimeout(_watchdog);
      _doRollRunning = false;
      render();
      showWinner();
      return;
    }
    _animating = false; // animazione locale completata
    await saveMove(roll, msg, redRoll);
    clearTimeout(_watchdog);
    _doRollRunning = false;
    nextTurn();
  } catch (e) {
    // Qualcosa è andato storto: sblocca sempre _doRollRunning per evitare freeze
    console.warn("doRoll error:", e);
    clearTimeout(_watchdog);
    _animating = false;
    _doRollRunning = false;
    toast('⚠️ Errore durante il tiro — premi "Risincronizza"', true);
    render();
  }
}

// Verifica bot turn — il giocatore con indice più basso gestisce i bot (evita doppioni)
// Restituisce true se questo client è il gestore (primo umano o creatore)
function canManage() {
  if (G.isCreator) return true;
  const myIdx = G.players.findIndex((pl) => pl.id === G.myId);
  const firstHuman = G.players.findIndex((pl) => !pl.isBot);
  return myIdx === firstHuman;
}

// Verifica bot turn + gestione disconnessi
function checkBotTurn() {
  if (G.over) return;
  if (_initRollRunning) return; // non schedulare bot durante l'animazione dadi iniziale
  const p = G.players[G.turn];
  if (!p) return;
  const isDisconnected = G._disconnected.has(p.id) && p.id !== G.myId;
  if (!p.isBot && !isDisconnected) return;
  if (!canManage()) return;
  // Evita di schedulare due volte per la stessa versione di stato (doppio call da nextTurn+syncGame)
  if (_pendingBotTurnVer === G.ver) return;
  _pendingBotTurnVer = G.ver;
  // Per i bot: 2200ms (> intervallo polling 1500ms) per rilevare mosse già salvate.
  // Per i disconnessi: 15s — abbastanza per riconnettersi e premere il pulsante,
  // ma non così tanto da bloccare il gioco. Si annulla se arriva una mossa genuina.
  const delay = isDisconnected ? 15000 : 2200;
  const capturedVer = G.ver;
  setTimeout(() => {
    // Se nel frattempo è stato schedulato un timer più recente (ver diversa), non interferire
    if (_pendingBotTurnVer !== capturedVer) return;
    _pendingBotTurnVer = -1;
    if (!G.over && G.players[G.turn]?.id === p.id) {
      // Se G.ver è cambiato, il giocatore si è riconnesso e ha tirato da solo → non fare nulla
      if (isDisconnected && G.ver !== capturedVer) return;
      if (isDisconnected) G._isAutoSkip = true;
      doRoll(G.players[G.turn]);
    }
  }, delay);
}

// Auto-skip giocatore disconnesso (tutti i giocatori, timeout scaglionato per evitare doppioni)
function checkDisconnectedPlayer() {
  if (G.over) return;
  const p = G.players[G.turn];
  if (!p || p.isBot || p.id === G.myId) return; // solo giocatori umani altrui
  if (!G._turnStarted) return;
  const elapsed = Date.now() - G._turnStarted;
  // Soglia: 30s base + 15s per ogni indice superiore (scaglionato per evitare doppioni).
  const myIdx = G.players.findIndex((pl) => pl.id === G.myId);
  const threshold = 30000 + Math.max(0, myIdx) * 15000;
  if (elapsed >= threshold) {
    G._turnStarted = Date.now(); // resetta subito per evitare doppio trigger
    const capturedId = p.id; // cattura l'ID ora — G.turn potrebbe cambiare dopo
    const capturedVer = G.ver;

    // Verifica sul server che sia ancora davvero il turno di questo giocatore
    // (evita di far tirare il bot per il giocatore sbagliato in caso di stato locale confuso)
    req("GET", "/games/" + G.gameId + "/moves")
      .then((mr) => {
        const sts = mr.moves.filter((m) => m.data && m.data.type === "state");

        if (sts.length > capturedVer) {
          // Sul server c'è una mossa più recente — sincronizza e non fare nulla
          G.ver = sts.length;
          applyState(sts[sts.length - 1].data);
          syncChatFromMoves(mr.moves);
          render();
          return;
        }

        // Verifica che G.turn punti ancora allo stesso giocatore (protezione da race condition)
        const current = G.players[G.turn];
        if (!current || current.id !== capturedId) return;

        // OK: è davvero disconnesso — flagga e schedula il tiro
        if (!G._disconnected.has(capturedId)) {
          G._disconnected.add(capturedId);
          toast(
            "📴 " +
              current.name +
              " si è disconnesso — un bot subentra al suo posto",
          );
          addLog(
            "📴 " +
              current.name +
              " disconnesso! Un bot gioca per lui finché non torna.",
          );
        }
        setTimeout(() => {
          // Ultimo controllo: il turno è ancora dello stesso giocatore e nessuno ha mosso?
          if (
            !G.over &&
            G.players[G.turn]?.id === capturedId &&
            G.ver === capturedVer
          ) {
            G._isAutoSkip = true;
            doRoll(G.players[G.turn]);
          }
        }, 3000);
      })
      .catch(() => {
        // Errore di rete: procedi con il comportamento originale (cautela minima)
        if (!G._disconnected.has(capturedId)) return; // non flaggare senza conferma server
      });
  }
}

// ══════════════════════════════════════════════════════════
// CASELLE SPECIALI
// ══════════════════════════════════════════════════════════
async function applySpecial(p, roll) {
  if (!G.boardConfig) return;
  const sp = G.boardConfig[p.pos];
  if (!sp) return;
  switch (sp.action) {
    case "goose": {
      const rawNp = p.pos + roll;
      const np = rawNp > CELLS ? Math.max(0, CELLS - (rawNp - CELLS)) : rawNp;
      addLog(
        "🦆 OCA! " + p.name + " avanza ancora di " + roll + " → Casella " + np,
      );
      // Flash verde sulla casella oca + movimento veloce
      flashCell(p.pos, "cell-flash-green", 420);
      await animateMovement(p, np, 150);
      await applySpecial(p, roll);
      break;
    }

    case "jump":
      addLog(
        sp.icon + " " + sp.label + "! " + p.name + " va alla casella " + sp.to,
      );
      if (sp.type === "maze") {
        // Labirinto: confusione → teletrasporto indietro
        await animateTeleport(p, sp.to);
      } else {
        // Ponte: flash oro + scivolata veloce
        flashCell(p.pos, "cell-flash-gold", 320);
        await animateMovement(p, sp.to, 60);
      }
      break;

    case "curse":
      p.curse = sp.turns || 5;
      addLog(
        "💜 MALEDIZIONE PAPEROSA! " +
          p.name +
          " è maledetto per " +
          (sp.turns || 5) +
          " turni!",
      );
      // Aura viola pulsante + flash cella
      flashCell(p.pos, "cell-flash-purple", 1300);
      _tokenEffect[p.id] = "tok-pulse-purple";
      renderToks(p.id);
      await wait(1350);
      delete _tokenEffect[p.id];
      renderToks();
      break;

    case "prison":
      p.skip = sp.turns || 3;
      addLog(
        "🔒 PRIGIONE! " + p.name + " salta " + (sp.turns || 3) + " turni!",
      );
      // Tremore + flash rosso (come sbattere contro le sbarre)
      flashCell(p.pos, "cell-flash-red", 720);
      _tokenEffect[p.id] = "tok-shake";
      renderToks(p.id);
      await wait(750);
      delete _tokenEffect[p.id];
      renderToks();
      break;

    case "death":
      addLog("💀 MORTE! " + p.name + " torna alla partenza!");
      await animateDeath(p);
      break;
  }
}

// ══════════════════════════════════════════════════════════
// ANIMAZIONE MOVIMENTO SEQUENZIALE
// ══════════════════════════════════════════════════════════
// stepMs: millisecondi per casella (280=normale, 60=ponte veloce, 150=oca)
async function animateMovement(player, targetPos, stepMs = 280) {
  if (G._movePath !== null) G._movePath.push(targetPos);
  const from = player.pos;
  if (from === targetPos) return;
  _animating = true;
  try {
    const step = targetPos > from ? 1 : -1;
    for (
      let pos = from + step;
      step > 0 ? pos <= targetPos : pos >= targetPos;
      pos += step
    ) {
      player.pos = pos;
      try {
        renderToks(player.id);
      } catch (e) {
        console.warn("renderToks err:", e);
      }
      await wait(stepMs);
    }
    try {
      renderToks();
    } catch (e) {
      console.warn("renderToks err:", e);
    }
  } finally {
    _animating = false;
  }
}

// Teleport: shake → dissolvenza → riappare alla destinazione (Labirinto)
async function animateTeleport(player, targetPos) {
  if (G._movePath !== null) G._movePath.push(targetPos);
  _animating = true;
  try {
    // Fase 1: tremito (confusione nel labirinto)
    _tokenEffect[player.id] = "tok-shake";
    try {
      renderToks(player.id);
    } catch (e) {
      console.warn("renderToks err:", e);
    }
    await wait(680);
    // Fase 2: dissolvenza in uscita
    _tokenEffect[player.id] = "tok-fade-out";
    try {
      renderToks(player.id);
    } catch (e) {
      console.warn("renderToks err:", e);
    }
    await wait(340);
    // Fase 3: teletrasporto + apparizione
    player.pos = targetPos;
    _tokenEffect[player.id] = "tok-fade-in";
    try {
      renderToks(player.id);
    } catch (e) {
      console.warn("renderToks err:", e);
    }
    await wait(500);
    delete _tokenEffect[player.id];
    try {
      renderToks();
    } catch (e) {
      console.warn("renderToks err:", e);
    }
  } finally {
    _animating = false;
  }
}

// Morte: lampeggio × 3 → dissolvenza → ricompare a 0
async function animateDeath(player) {
  if (G._movePath !== null) G._movePath.push(0);
  _animating = true;
  try {
    // Fase 1: 3 lampeggi rapidi
    for (let i = 0; i < 3; i++) {
      _tokenEffect[player.id] = "tok-blink";
      try {
        renderToks(player.id);
      } catch (e) {
        console.warn("renderToks err:", e);
      }
      await wait(300);
      delete _tokenEffect[player.id];
      try {
        renderToks(player.id);
      } catch (e) {
        console.warn("renderToks err:", e);
      }
      await wait(160);
    }
    // Fase 2: flash rosso sulla cella + dissolvenza pedina
    flashCell(player.pos, "cell-flash-red", 400);
    _tokenEffect[player.id] = "tok-fade-out";
    try {
      renderToks(player.id);
    } catch (e) {
      console.warn("renderToks err:", e);
    }
    await wait(360);
    // Fase 3: ricompare alla partenza
    player.pos = 0;
    _tokenEffect[player.id] = "tok-fade-in";
    try {
      renderToks(player.id);
    } catch (e) {
      console.warn("renderToks err:", e);
    }
    await wait(520);
    delete _tokenEffect[player.id];
    try {
      renderToks();
    } catch (e) {
      console.warn("renderToks err:", e);
    }
  } finally {
    _animating = false;
  }
}

// ══════════════════════════════════════════════════════════
// RENDER TOKEN (pedine)
// ══════════════════════════════════════════════════════════
function renderToks(hopPid) {
  document.querySelectorAll(".pcw").forEach((el) => (el.innerHTML = ""));
  G.players.forEach((p, idx) => {
    const cell = document.getElementById("c" + p.pos);
    if (!cell) return;
    const t = document.createElement("img");
    const fx = _tokenEffect[p.id];
    // tok-hop e effetti speciali si escludono: se c'è un effetto speciale attivo, non applico hop
    const hopClass = p.id === hopPid && !fx ? " tok-hop" : "";
    const fxClass = fx ? " " + fx : "";
    t.className = "tok" + hopClass + fxClass;
    t.src = TOKEN_IMGS[p.tokenIdx !== undefined ? p.tokenIdx % 4 : idx % 4];
    t.title = p.name;
    cell.querySelector(".pcw").appendChild(t);
  });
}

// Flash temporaneo su una cella (non-blocking)
function flashCell(pos, cls, ms = 700) {
  const cell = document.getElementById("c" + pos);
  if (!cell) return;
  cell.classList.add(cls);
  setTimeout(() => cell.classList.remove(cls), ms);
}

// ══════════════════════════════════════════════════════════
// TURNO
// ══════════════════════════════════════════════════════════
// Forza la rilettura dello stato dal server — utile quando i client si desincronizzano
async function forceResync() {
  if (!G.gameId) return;
  try {
    const mr = await req("GET", "/games/" + G.gameId + "/moves");
    const sts = mr.moves.filter((m) => m.data && m.data.type === "state");
    if (!sts.length) return;
    G.ver = sts.length;
    applyState(sts[sts.length - 1].data);
    syncChatFromMoves(mr.moves);
    // Sblocca eventuali flag rimasti bloccati quando la scheda era chiusa/in background
    _doRollRunning = false;
    _animating = false;
    _pendingBotTurnVer = -1;
    G._turnStarted = Date.now();
    render();
    // Riavvia il turno del bot se era il suo turno quando la scheda è stata chiusa
    checkBotTurn();
    if (!G.over) toast("🔄 Stato risincronizzato");
  } catch (e) {
    toast("❌ Errore di sincronizzazione", true);
  }
}

function nextTurn() {
  G.turn = (G.turn + 1) % G.players.length;
  G._turnStarted = Date.now();
  render();
  checkBotTurn();
}

function addLog(t) {
  G.log.push(t);
}

// ══════════════════════════════════════════════════════════
// SAVE MOVE
// ══════════════════════════════════════════════════════════
async function saveMove(roll, action, redRoll = 0) {
  const pos = {},
    skp = {},
    crs = {};
  G.players.forEach((p) => {
    pos[p.id] = p.pos;
    skp[p.id] = p.skip;
    crs[p.id] = p.curse || 0;
  });
  // Cattura percorso e poi svuota subito (prima dell'await)
  const animPath = G._movePath ? [...G._movePath] : null;
  const animPlayerId = G.players[G.turn].id;
  const autoSkipped = G._isAutoSkip;
  G._movePath = null;
  G._isAutoSkip = false;
  G.ver++; // incrementa PRIMA dell'await per evitare race condition con syncGame
  try {
    await req("POST", "/games/" + G.gameId + "/moves", {
      playerId: animPlayerId,
      data: {
        type: "state",
        positions: pos,
        skippedTurns: skp,
        curseState: crs,
        currentPlayerId:
          G.players[G.over ? G.turn : (G.turn + 1) % G.players.length]?.id,
        lastRoll: roll,
        lastRedRoll: redRoll || 0,
        lastAction: action,
        gameOver: G.over,
        winner: G.winner,
        log: G.log.slice(-30).map((t) => ({ text: t })),
        boardConfig: G.boardConfig,
        animPath, // percorso per replay animazione sui client remoti
        animPlayerId,
        autoSkipped, // true se il creatore ha tirato per un disconnesso
      },
    });
    // Notifica istantanea agli altri tab dello stesso browser
    if (_bc) _bc.postMessage({ gameId: G.gameId });
  } catch (e) {
    G.ver--;
    console.warn("save failed", e.message);
  }
}

// ══════════════════════════════════════════════════════════
// WINNER
// ══════════════════════════════════════════════════════════
function showWinner() {
  document.getElementById("wtext").textContent =
    "🏆 " + G.winner + " ha vinto!";
  document.getElementById("wsub").textContent =
    "Complimenti! La partita è terminata.";
  document.getElementById("winner-ov").classList.add("on");
  clearSavedGame(); // partita finita: cancella sessione salvata
  setTimeout(async () => {
    try {
      await req("DELETE", "/games/" + G.gameId);
    } catch (_) {}
  }, 35000);
}

// ══════════════════════════════════════════════════════════
// UTILS
// ══════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════
// SALVATAGGIO / RIPRISTINO SESSIONE (localStorage)
// ══════════════════════════════════════════════════════════
const SAVE_KEY = "gioco-oca-session";

function saveSession() {
  try {
    localStorage.setItem(
      SAVE_KEY,
      JSON.stringify({
        gameId: G.gameId,
        apiKey: G.apiKey,
        myId: G.myId,
        myName: G.myName,
        isCreator: G.isCreator,
        savedAt: Date.now(),
      }),
    );
  } catch (_) {}
}

function clearSavedGame() {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch (_) {}
  document.getElementById("rejoin-banner").style.display = "none";
}

function checkSavedSession() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return;
    const s = JSON.parse(raw);
    // Ignora sessioni più vecchie di 2 ore
    if (!s.gameId || !s.apiKey || Date.now() - s.savedAt > 2 * 60 * 60 * 1000) {
      clearSavedGame();
      return;
    }
    document.getElementById("rejoin-info").textContent =
      'Come "' + s.myName + '" — ID: ' + s.gameId.slice(0, 8) + "…";
    document.getElementById("rejoin-banner").style.display = "block";
  } catch (_) {}
}

async function rejoinGame() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return;
    const s = JSON.parse(raw);
    G.apiKey = s.apiKey;
    G.gameId = s.gameId;
    G.myId = s.myId;
    G.myName = s.myName;
    G.isCreator = s.isCreator;
    _waitTransitioning = false; // resetta flag: potrebbe essere rimasto bloccato
    toast("Riconnessione in corso…");
    // Carica lo stato attuale della partita
    await syncPlayers();
    const mr = await req("GET", "/games/" + G.gameId + "/moves");
    await loadGameState(mr);
    G._initRolls = null; // non ri-mostrare l'animazione dadi iniziale al rientro
    G._turnStarted = Date.now(); // resetta timer turno alla riconnessione
    await showGameScreen(); // reconnect: salta intermissione
    toast("✅ Ricollegato alla partita!");
  } catch (e) {
    // Distingui errori di rete (temporanei) da partita non trovata:
    // se è un errore di rete, non cancellare la sessione — l'utente può riprovare
    const msg = e.message || "";
    const isGone =
      msg.includes("404") ||
      msg.toLowerCase().includes("not found") ||
      msg.toLowerCase().includes("game") ||
      msg.toLowerCase().includes("partita");
    if (isGone) {
      toast("Partita non trovata o terminata", true);
      clearSavedGame();
    } else {
      toast("❌ Errore di connessione — riprova tra poco", true);
      // Non cancellare la sessione: l'utente può riprovare
    }
  }
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ══════════════════════════════════════════════════════════
// DADO 3D — cubo vero con rotazione CSS
// ══════════════════════════════════════════════════════════

// Rotazioni del cubo per portare in primo piano ciascun valore
// face-front=1, face-back=6, face-right=2, face-left=5, face-top=3, face-bottom=4
const DICE_FACE_ROTS = {
  1: { x: 0, y: 0 }, // front
  2: { x: 0, y: -90 }, // right
  3: { x: 90, y: 0 }, // top
  4: { x: -90, y: 0 }, // bottom
  5: { x: 0, y: 90 }, // left
  6: { x: 0, y: 180 }, // back
};

// Layout pallini: 9 celle in griglia 3×3 [TL,TC,TR, ML,MC,MR, BL,BC,BR]
function pipHTML(val) {
  const M = {
    1: [0, 0, 0, 0, 1, 0, 0, 0, 0],
    2: [0, 0, 1, 0, 0, 0, 1, 0, 0],
    3: [0, 0, 1, 0, 1, 0, 1, 0, 0],
    4: [1, 0, 1, 0, 0, 0, 1, 0, 1],
    5: [1, 0, 1, 0, 1, 0, 1, 0, 1],
    6: [1, 0, 1, 1, 0, 1, 1, 0, 1],
  };
  const layout = M[val] || [0, 0, 0, 0, 1, 0, 0, 0, 0];
  return layout.map((p) => `<div class="pip${p ? "" : " _"}"></div>`).join("");
}

// Popola le 6 facce di tutti i cubi presenti nel DOM
function initCubes() {
  const faceVals = {
    "face-front": 1,
    "face-back": 6,
    "face-right": 2,
    "face-left": 5,
    "face-top": 3,
    "face-bottom": 4,
  };
  document.querySelectorAll(".cube-face").forEach((face) => {
    const key = Object.keys(faceVals).find((k) => face.classList.contains(k));
    if (key) face.innerHTML = pipHTML(faceVals[key]);
  });
}

// HTML per un cubo 3D completo (per generazione dinamica, es. initroll)
function cubeHTML(id, extraClass) {
  const cls = ["dice-cube", extraClass].filter(Boolean).join(" ");
  return (
    `<div class="${cls}" id="${id}" data-acc-x="-22" data-acc-y="28">` +
    [
      "face-front",
      "face-back",
      "face-right",
      "face-left",
      "face-top",
      "face-bottom",
    ]
      .map((f) => `<div class="cube-face ${f}"></div>`)
      .join("") +
    `</div>`
  );
}

// Ruota il cubo per mostrare il valore val in primo piano (con spin di 720° extra)
function setDiceVal(el, val) {
  if (!el || !val || !DICE_FACE_ROTS[val]) return;
  if (!el.classList.contains("dice-cube")) {
    el.innerHTML = pipHTML(val);
    return; // fallback legacy
  }
  const target = DICE_FACE_ROTS[val];
  let accX = parseFloat(el.dataset.accX) || -22;
  let accY = parseFloat(el.dataset.accY) || 28;
  // Angolo corrente normalizzato 0–360
  const curXn = ((accX % 360) + 360) % 360;
  const curYn = ((accY % 360) + 360) % 360;
  const tXn = ((target.x % 360) + 360) % 360;
  const tYn = ((target.y % 360) + 360) % 360;
  // Delta minimo in avanti per raggiungere il target
  const dX = (tXn - curXn + 360) % 360;
  const dY = (tYn - curYn + 360) % 360;
  // Accumula + 720° per l'effetto lancio
  const newAccX = accX + dX + 720;
  const newAccY = accY + dY + 720;
  el.dataset.accX = newAccX;
  el.dataset.accY = newAccY;
  el.style.transform = `rotateX(${newAccX}deg) rotateY(${newAccY}deg)`;
}
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
function timeAgo(iso) {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "adesso";
  if (m < 60) return m + " min fa";
  const h = Math.floor(m / 60);
  if (h < 24) return h + " ore fa";
  return Math.floor(h / 24) + " giorni fa";
}
function showScreen(id) {
  document.querySelectorAll(".screen").forEach((s) => {
    s.style.display = "none";
    s.classList.remove("on");
  });
  const el = document.getElementById(id);
  if (el) {
    el.style.display = "flex";
    el.classList.add("on");
  }
  L.currentScreen = id;
}

function setSt(ctx, msg, cls) {
  const el = document.getElementById("st-" + ctx);
  if (!el) return;
  el.textContent = msg;
  el.className = "st" + (cls ? " " + cls : "");
}

let _toastTimer = null;
function toast(msg, err = false) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.className = "toast" + (err ? " err" : "");
  el.classList.add("on");
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove("on"), 3200);
}

function buildShareUrl() {
  const base = location.origin + location.pathname;
  return base + "?g=" + G.gameId + "&k=" + encodeURIComponent(G.apiKey);
}

function hashParams() {
  const p = {};
  const q = location.search.slice(1);
  q.split("&").forEach((s) => {
    const [k, v] = s.split("=");
    if (k) p[k] = decodeURIComponent(v || "");
  });
  return p;
}

function updateHash() {}

function saveLocal() {
  try {
    localStorage.setItem("oca_me_" + G.gameId, G.myId);
  } catch (_) {}
}

function copyLink() {
  const url = buildShareUrl();
  navigator.clipboard
    .writeText(url)
    .then(() => toast("🔗 Link copiato!"))
    .catch(() => toast("Copia manuale: " + url));
}

function copyId() {
  navigator.clipboard
    .writeText(G.gameId)
    .then(() => toast("ID copiato: " + G.gameId))
    .catch(() => {});
}

function toggleLegend() {
  document.getElementById("legend-panel").classList.toggle("collapsed");
}

function saveBackendUrl() {
  const inp = document.getElementById("h-backend-url");
  let url = (inp ? inp.value.trim() : "").replace(/\/+$/, "");
  if (url && !url.startsWith("http")) url = "https://" + url;
  APIURL = url;
  try {
    if (url) localStorage.setItem("oca_backend_url", url);
    else localStorage.removeItem("oca_backend_url");
  } catch (_) {}
  updateBackendStatus();
  if (url) toast("✅ Backend configurato: " + url);
}

function updateBackendStatus() {
  const inp = document.getElementById("h-backend-url");
  const st = document.getElementById("backend-status");
  if (!st) return;
  const val = inp ? inp.value.trim() : "";
  if (!val) {
    st.textContent = APIURL ? "salvato" : "non configurato";
    st.style.color = APIURL ? "#4caf50" : "#888";
    st.style.background = APIURL ? "rgba(76,175,80,0.18)" : "rgba(0,0,0,0.4)";
  } else {
    st.textContent = "non salvato";
    st.style.color = "#f5af19";
    st.style.background = "rgba(245,175,25,0.12)";
  }
}

// ══════════════════════════════════════════════════════════
// INIT
// ══════════════════════════════════════════════════════════
(function init() {
  initCubes();
  checkSavedSession();

  // Ripristina URL backend da localStorage
  const savedUrl = localStorage.getItem("oca_backend_url") || "";
  if (savedUrl) {
    APIURL = savedUrl;
    const inp = document.getElementById("h-backend-url");
    if (inp) inp.value = savedUrl;
  }
  updateBackendStatus();

  // Pre-popola nome da localStorage
  try {
    const savedName = localStorage.getItem("oca_player_name");
    if (savedName) {
      ["h-name", "j-name", "b-name"].forEach((id) => {
        const el = document.getElementById(id);
        if (el && !el.value) el.value = savedName;
      });
    }
  } catch (_) {}

  // Salva nome in localStorage quando cambia
  ["h-name", "j-name", "b-name"].forEach((id) => {
    const el = document.getElementById(id);
    if (el)
      el.addEventListener("input", () => {
        try {
          localStorage.setItem("oca_player_name", el.value.trim());
        } catch (_) {}
      });
  });

  // Gestione URL params per join diretto da link condiviso
  const params = hashParams();
  if (params.g) {
    switchHomeTab("join");
    const jid = document.getElementById("j-id");
    if (jid) jid.value = params.g;
  }
})();
