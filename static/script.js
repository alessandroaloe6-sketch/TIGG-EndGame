// ══════════════════════════════════════════════════════════
// CONFIGURAZIONE
// ══════════════════════════════════════════════════════════
let APIURL = localStorage.getItem("oca_backend_url") || "http://localhost:3000";
const FIXED_API_KEY = "00e664b2-9d3f-4193-a4f3-8a6f37d95c2207dc0e4220be4814a12ad7deb66c7e58";

const CELLS = 90;
const COLS = 10;
const TOKEN_IMGS = ["assets/pawn1.png","assets/pawn2.png","assets/pawn3.png","assets/pawn4.png"];

// ══════════════════════════════════════════════════════════
// STATO
// ══════════════════════════════════════════════════════════
const G = {
  apiKey: "", gameId: "", myId: "", myName: "", isCreator: false,
  players: [], botIds: [], turn: 0, log: [], over: false, winner: null, ver: 0,
  boardConfig: null, _initRolls: null, _movePath: null, _turnStarted: null,
  _disconnected: new Set(), _isAutoSkip: false,
};

let _syncLock = false;
let _animating = false;
let _doRollRunning = false;
let _pendingBotTurnVer = -1;
let _botCountdownTimer = null;   // ← NUOVO: timer visivo bot countdown
let _botCountdownVal = 0;        // ← NUOVO: valore countdown bot
let _waitTransitioning = false;
let _initRollRunning = false;
let _joining = false;
const _tokenEffect = {};

const L = { available: [], messages: [], chatMsgCount: 0, pendingGame: null, currentScreen: "home" };

let pollTimer = null;
let autoRollTimer = null;
let autoRollCount = 0;
let autoRollTurnId = null;

const _bc = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("oca_sync") : null;
if (_bc) {
  _bc.onmessage = (e) => {
    if (e.data?.gameId === G.gameId && !_syncLock && !_doRollRunning) syncGame();
  };
}

// ══════════════════════════════════════════════════════════
// BOARD CONFIG
// ══════════════════════════════════════════════════════════
function generateBoardConfig() {
  const cfg = {};
  const taken = new Set([0, CELLS]);
  function rnd(a, b) { return a + Math.floor(Math.random() * (b - a + 1)); }
  function findSlot(min, max) {
    for (let t = 0; t < 80; t++) { const p = rnd(min, max); if (!taken.has(p)) return p; }
    return null;
  }
  const gBase = [5,9,14,18,23,27,32,36,41,45,50,54,59,63,68,72,77,81];
  gBase.forEach((b) => {
    const p = rnd(Math.max(2,b-2), Math.min(CELLS-2,b+2));
    if (!taken.has(p)) { taken.add(p); cfg[p] = {type:"goose",icon:"🦆",label:"Oca",action:"goose"}; }
  });
  [[8,22],[46,60]].forEach(([mn,mx]) => {
    const from = findSlot(mn,mx); if (!from) return; taken.add(from);
    const to = findSlot(from+10, Math.min(from+24,CELLS-4));
    if (to) { taken.add(to); cfg[from] = {type:"bridge",icon:"🌉",label:"Ponte",action:"jump",to}; }
    else taken.delete(from);
  });
  const cp = findSlot(20,CELLS-10);
  if (cp) { taken.add(cp); cfg[cp] = {type:"curse",icon:"💜",label:"Maledizione",action:"curse",turns:5}; }
  [[35,52],[62,78]].forEach(([mn,mx]) => {
    const p = findSlot(mn,mx);
    if (p) { taken.add(p); cfg[p] = {type:"maze",icon:"🌀",label:"Labirinto",action:"jump",to:rnd(4,Math.max(4,p-12))}; }
  });
  [[15,40],[55,75]].forEach(([mn,mx]) => {
    const p = findSlot(mn,mx);
    if (p) { taken.add(p); cfg[p] = {type:"prison",icon:"🔒",label:"Prigione",action:"prison",turns:rnd(2,4)}; }
  });
  const dp = findSlot(55,CELLS-4);
  if (dp) { taken.add(dp); cfg[dp] = {type:"death",icon:"💀",label:"Morte",action:"death"}; }
  return cfg;
}

// ══════════════════════════════════════════════════════════
// HTTP
// ══════════════════════════════════════════════════════════
async function req(method, path, body, _retry = 0) {
  try {
    const r = await fetch(APIURL + path, {
      method,
      headers: {"Content-Type":"application/json","X-API-Key":G.apiKey},
      body: body ? JSON.stringify(body) : undefined,
    });
    if ((r.status === 502 || r.status === 504) && _retry < 2) {
      await wait(600 + _retry * 400);
      return req(method, path, body, _retry + 1);
    }
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
    return d;
  } catch (e) {
    if (_retry < 1 && e instanceof TypeError) { await wait(800); return req(method, path, body, _retry + 1); }
    throw e;
  }
}

async function register() {
  localStorage.setItem("oca_apikey", FIXED_API_KEY);
  return FIXED_API_KEY;
}

// ══════════════════════════════════════════════════════════
// HOME
// ══════════════════════════════════════════════════════════
function switchHomeTab(t) {
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.id === "tab-btn-" + t));
  const cp = document.getElementById("tab-create"), jp = document.getElementById("tab-join");
  if (cp) cp.classList.toggle("hidden", t !== "create");
  if (jp) jp.classList.toggle("hidden", t !== "join");
}

function saveBackendUrl() {
  const inp = document.getElementById("h-backend-url");
  let url = (inp ? inp.value.trim() : "").replace(/\/+$/, "");
  if (url && !url.startsWith("http")) url = "https://" + url;
  APIURL = url;
  try { if (url) localStorage.setItem("oca_backend_url", url); else localStorage.removeItem("oca_backend_url"); } catch (_) {}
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

function togglePrivate() {
  const checked = document.getElementById("h-private").checked;
  document.getElementById("h-password-wrap").style.display = checked ? "block" : "none";
  if (!checked) document.getElementById("h-password").value = "";
}

async function createGame() {
  const lobbyName = document.getElementById("h-lobby").value.trim() || "Gioco dell'Oca";
  const name = document.getElementById("h-name").value.trim();
  const max = parseInt(document.getElementById("h-max").value);
  const isPrivate = document.getElementById("h-private").checked;
  const password = document.getElementById("h-password").value.trim();
  if (!name) return setSt("home","Inserisci il tuo nome","err");
  if (isPrivate && !password) return setSt("home","Inserisci una password per la partita privata","err");
  setSt("home","Connessione…","");
  try {
    G.apiKey = await register();
    G.myName = name; G.isCreator = true; G.botIds = [];
    const gr = await req("POST","/games",{name:lobbyName,maxPlayers:max,isPrivate,password:isPrivate?password:null});
    G.gameId = gr.game.id;
    const pr = await req("POST","/games/"+G.gameId+"/players",{name});
    G.myId = pr.player.id;
    G.players = [{id:pr.player.id,name,tokenIdx:0,pos:0,skip:0,curse:0,isBot:false}];
    await req("POST","/games/"+G.gameId+"/moves",{playerId:G.myId,data:{type:"config",maxPlayers:max,bots:[],isPrivate,password:isPrivate?password:null}});
    saveLocal(); updateHash(); showScreen("sc-lobby"); await renderLobby(); startPoll("lobby");
  } catch (e) { setSt("home","Errore: "+e.message,"err"); }
}

// ══════════════════════════════════════════════════════════
// BROWSE
// ══════════════════════════════════════════════════════════
async function showBrowse() { showScreen("sc-browse"); await fetchLobbies(); }

async function fetchLobbies() {
  setSt("browse","","");
  document.getElementById("games-grid").innerHTML = '<div class="no-games">Caricamento…</div>';
  try {
    if (!G.apiKey) G.apiKey = await register();
    const r = await req("GET","/games");
    const TWO_HOURS = 5 * 60 * 1000;
    const now = Date.now();
    const old = (r.games||[]).filter(g => now - new Date(g.createdAt).getTime() >= TWO_HOURS);
    old.forEach(g => req("DELETE","/games/"+g.id).catch(()=>{}));
    const mappedGames = (r.games||[]).map(g => {
      const cfg = g.moves?.find(m => m.data && m.data.type === "config");
      return {id:g.id,name:g.name,playerCount:g.players?g.players.length:0,maxPlayers:cfg?cfg.data.maxPlayers:4,isPrivate:cfg?!!cfg.data.isPrivate:false,createdAt:g.createdAt,apiKey:G.apiKey};
    });
    L.available = mappedGames.filter(g => g.playerCount > 0 && g.playerCount < g.maxPlayers && now - new Date(g.createdAt).getTime() < TWO_HOURS);
    renderBrowse();
  } catch (e) {
    document.getElementById("games-grid").innerHTML = '<div class="no-games">Errore: ' + esc(e.message) + "</div>";
  }
}

function renderBrowse() {
  const grid = document.getElementById("games-grid");
  const q = (document.getElementById("search-lobby")?.value||"").trim().toLowerCase();
  const list = q ? L.available.filter(g => (g.name||"").toLowerCase().includes(q)) : L.available;
  if (!list.length) {
    grid.innerHTML = q ? '<div class="no-games">Nessuna partita trovata per "'+esc(q)+'"</div>' : '<div class="no-games">Nessuna partita disponibile.<br>Creane una dalla schermata principale!</div>';
    return;
  }
  grid.innerHTML = "";
  list.forEach(g => {
    const full = g.playerCount >= g.maxPlayers;
    const div = document.createElement("div");
    div.className = "game-card" + (full?" full":"");
    if (!full) div.onclick = () => clickGame(g);
    div.innerHTML = '<div class="gc-icon">🎲</div><div class="gc-info"><div class="gc-name">'+esc(g.name||"Partita")+'</div><div class="gc-meta">Creata '+timeAgo(g.createdAt)+'</div></div><div class="gc-right"><div class="gc-slots">👥 '+g.playerCount+"/"+g.maxPlayers+(full?" • piena":"")+'</div>'+(g.isPrivate?'<div class="gc-lock">🔒 Privata</div>':'<div class="gc-open">🔓 Aperta</div>')+'</div>';
    grid.appendChild(div);
  });
}

async function clickGame(g) {
  const name = document.getElementById("b-name").value.trim();
  if (!name) { setSt("browse","Inserisci prima il tuo nome","err"); return; }
  if (g.isPrivate) { L.pendingGame = g; document.getElementById("pw-name").value = name; document.getElementById("pw-modal").classList.add("on"); }
  else { try { await doJoinLobby(g.id,g.apiKey,name,null); } catch (e) { setSt("browse","Errore: "+e.message,"err"); } }
}

async function quickMatch() {
  const name = document.getElementById("b-name").value.trim();
  if (!name) { setSt("browse","Inserisci prima il tuo nome","err"); return; }
  setSt("browse","⚡ Cercando partita…","");
  document.getElementById("btn-quick").disabled = true;
  try {
    await fetchLobbies();
    const open = L.available.find(g => !g.isPrivate && g.playerCount < g.maxPlayers);
    if (!open) { setSt("browse","Nessuna partita aperta. Creane una!","err"); document.getElementById("btn-quick").disabled = false; return; }
    await doJoinLobby(open.id,open.apiKey,name,null);
  } catch (e) { setSt("browse","Errore: "+e.message,"err"); document.getElementById("btn-quick").disabled = false; }
}

async function doJoinLobby(gameId, gameApiKey, name, password) {
  if (_joining) return;
  _joining = true;
  document.querySelectorAll(".btn-home-join,.btn-home-browse,.btn-lobby-join").forEach(b => b.disabled = true);
  try {
    G.apiKey = gameApiKey; G.gameId = gameId; G.myName = name; G.isCreator = false;
    let savedId = null;
    try { savedId = localStorage.getItem("oca_me_"+gameId); } catch (_) {}
    if (savedId) {
      try {
        const pr2 = await req("GET","/games/"+gameId+"/players");
        const already = pr2.players.find(p => p.id === savedId);
        if (already) { G.myId = savedId; await syncPlayers(); saveLocal(); updateHash(); closeModal(); showScreen("sc-wait"); renderWait(); startPoll("wait"); return; }
      } catch (_) {}
    }
    const {maxPlayers,playerCount,cfgPassword,cfgPrivate} = await getConfig();
    if (cfgPrivate && cfgPassword) { if (!password || password !== cfgPassword) throw new Error("Password errata!"); }
    if (playerCount >= maxPlayers) throw new Error("Partita piena ("+playerCount+"/"+maxPlayers+")");
    const pr = await req("POST","/games/"+gameId+"/players",{name});
    G.myId = pr.player.id;
    await syncPlayers(); saveLocal(); updateHash(); closeModal(); showScreen("sc-wait"); renderWait(); startPoll("wait");
  } finally {
    _joining = false;
    document.querySelectorAll(".btn-home-join,.btn-home-browse,.btn-lobby-join").forEach(b => b.disabled = false);
  }
}

async function confirmJoin() {
  const name = document.getElementById("pw-name").value.trim();
  const password = document.getElementById("pw-input").value.trim();
  if (!name) return setSt("modal","Inserisci il tuo nome","err");
  if (!password) return setSt("modal","Inserisci la password","err");
  if (!L.pendingGame) return;
  try { await doJoinLobby(L.pendingGame.id,L.pendingGame.apiKey,name,password); L.pendingGame = null; }
  catch (e) { setSt("modal","Errore: "+e.message,"err"); }
}

function closeModal() {
  document.getElementById("pw-modal").classList.remove("on");
  document.getElementById("pw-input").value = "";
  setSt("modal","","");
}

async function joinGame() {
  const name = document.getElementById("j-name").value.trim();
  let gameId = document.getElementById("j-id").value.trim();
  if (!gameId) { const h = hashParams(); gameId = h.g || ""; }
  if (!name) return setSt("join","Inserisci il tuo nome","err");
  if (!gameId) return setSt("join","Inserisci il Game ID","err");
  setSt("join","Connessione…","");
  let apiKey;
  try { const h = hashParams(); apiKey = h.k || (await register()); }
  catch (e) { setSt("join","Errore registrazione: "+e.message,"err"); return; }
  try { await doJoinLobby(gameId,apiKey,name,null); }
  catch (e) { setSt("join","Errore: "+e.message,"err"); }
}

async function getConfig() {
  const [mr,pr] = await Promise.all([req("GET","/games/"+G.gameId+"/moves"),req("GET","/games/"+G.gameId+"/players")]);
  const cfg = mr.moves.find(m => m.data && m.data.type === "config");
  return {maxPlayers:cfg?cfg.data.maxPlayers:4,playerCount:pr.players.length,cfgPrivate:cfg?!!cfg.data.isPrivate:false,cfgPassword:cfg?cfg.data.password:null};
}

// ══════════════════════════════════════════════════════════
// BOT
// ══════════════════════════════════════════════════════════
let _addingBot = false;

function _setBotBtnsLoading(loading) {
  document.querySelectorAll(".btn-bot").forEach(b => {
    b.disabled = loading;
    if (loading) b.dataset.origText = b.textContent;
    else if (b.dataset.origText) b.textContent = b.dataset.origText;
  });
}

async function addBot() {
  if (_addingBot) return; _addingBot = true; _setBotBtnsLoading(true);
  try {
    const mr = await req("GET","/games/"+G.gameId+"/moves");
    const cfg = mr.moves.find(m => m.data && m.data.type === "config");
    const max = cfg ? cfg.data.maxPlayers : 4;
    if (G.players.length >= max) { toast("Partita già piena!",true); return; }
    const botNum = G.players.filter(p => p.isBot).length + 1;
    const botName = "Bot " + botNum;
    const pr = await req("POST","/games/"+G.gameId+"/players",{name:botName});
    const tidx = G.players.length % 4;
    G.players.push({id:pr.player.id,name:botName,tokenIdx:tidx,pos:0,skip:0,curse:0,isBot:true});
    G.botIds.push(pr.player.id);
    await req("POST","/games/"+G.gameId+"/moves",{playerId:G.myId,data:{type:"config_update",bots:G.botIds}});
    await renderLobby();
  } catch (e) { toast("Errore aggiunta bot: "+e.message,true); }
  finally { _addingBot = false; _setBotBtnsLoading(false); }
}

async function removeBot() {
  if (_addingBot || G.botIds.length === 0) return;
  _addingBot = true; _setBotBtnsLoading(true);
  const lastBotId = G.botIds[G.botIds.length-1];
  try {
    await req("DELETE","/games/"+G.gameId+"/players/"+lastBotId);
    G.players = G.players.filter(p => p.id !== lastBotId);
    G.botIds = G.botIds.filter(id => id !== lastBotId);
    await req("POST","/games/"+G.gameId+"/moves",{playerId:G.myId,data:{type:"config_update",bots:G.botIds}});
    await renderLobby();
  } catch (e) { toast("Errore rimozione bot: "+e.message,true); }
  finally { _addingBot = false; _setBotBtnsLoading(false); }
}

// ══════════════════════════════════════════════════════════
// BOT COUNTDOWN — timer visivo "Bot tira in Xs"
// ══════════════════════════════════════════════════════════
function startBotCountdown(seconds, onFire) {
  clearBotCountdown();
  _botCountdownVal = seconds;
  _updateBotCountdownDisplay();
  _botCountdownTimer = setInterval(() => {
    _botCountdownVal--;
    _updateBotCountdownDisplay();
    if (_botCountdownVal <= 0) {
      clearBotCountdown();
      onFire();
    }
  }, 1000);
}

function clearBotCountdown() {
  if (_botCountdownTimer) { clearInterval(_botCountdownTimer); _botCountdownTimer = null; }
  _botCountdownVal = 0;
  _updateBotCountdownDisplay();
}

function _updateBotCountdownDisplay() {
  const el = document.getElementById("autoroll-countdown");
  if (!el) return;
  if (_botCountdownVal > 0) {
    el.textContent = "🤖 Bot tira in " + _botCountdownVal + "s…";
    el.style.display = "block";
  } else {
    // Lascia che autoRoll gestisca il proprio display
    if (autoRollCount <= 0) { el.textContent = ""; el.style.display = "none"; }
  }
}

// ══════════════════════════════════════════════════════════
// AVVIA PARTITA
// ══════════════════════════════════════════════════════════
async function startGame() {
  if (pollTimer) clearInterval(pollTimer);
  try {
    G.boardConfig = generateBoardConfig();
    const initRolls = {};
    G.players.forEach(p => { initRolls[p.id] = Math.floor(Math.random()*6)+1; });
    // Risolve l'ordine COMPLETO dei giocatori gestendo i pareggi a ogni livello.
    // Non solo il primo posto: se ale=bot1=bot2=4 e bot3=5, i tre con 4
    // ritirano tra loro per stabilire l'ordine 2°/3°/4°.
    const tieRounds = [];
    const currentRolls = {...initRolls};
    const orderedPlayerIds = []; // ordine finale dei giocatori (1°, 2°, 3°, 4°)
    let remaining = G.players.map(p => p.id);

    while (remaining.length > 0) {
      // Trova il massimo tra i giocatori ancora da posizionare
      const maxVal = Math.max(...remaining.map(id => currentRolls[id] || 0));
      let group = remaining.filter(id => (currentRolls[id] || 0) === maxVal);

      if (group.length === 1) {
        // Nessun pareggio: questo giocatore prende il prossimo posto
        orderedPlayerIds.push(group[0]);
        remaining = remaining.filter(id => id !== group[0]);
      } else {
        // Pareggio tra i giocatori del gruppo: ritiro finché non emerge un vincitore
        while (group.length > 1) {
          const round = {};
          group.forEach(id => { round[id] = Math.floor(Math.random() * 6) + 1; });
          tieRounds.push(round);
          group.forEach(id => { currentRolls[id] = round[id]; });
          // Trova chi ha il massimo nel ritiro
          const roundMax = Math.max(...group.map(id => round[id]));
          const roundLeaders = group.filter(id => round[id] === roundMax);
          if (roundLeaders.length === 1) {
            // Un vincitore nel gruppo: prende il prossimo posto
            orderedPlayerIds.push(roundLeaders[0]);
            remaining = remaining.filter(id => id !== roundLeaders[0]);
            // I perdenti del ritiro rimangono in remaining con i nuovi valori
            group = []; // esci dal while interno, riparti dal while esterno
          } else {
            // Ancora pareggio tra i leader del ritiro: riduci il gruppo
            group = roundLeaders;
          }
        }
        // Se rimasto un solo elemento nel group (loop interno uscito per pareggio ridotto)
        if (group.length === 1) {
          orderedPlayerIds.push(group[0]);
          remaining = remaining.filter(id => id !== group[0]);
        }
      }
    }

    // Il primo nell'ordine è il winner (chi inizia)
    const winnerId = orderedPlayerIds[0];
    // Riordina G.players seguendo l'ordine completo calcolato
    G.players = orderedPlayerIds.map(id => G.players.find(p => p.id === id)).filter(Boolean);
    await req("POST","/games/"+G.gameId+"/moves",{playerId:G.myId,data:{type:"start",boardConfig:G.boardConfig,playerOrder:G.players.map(p=>p.id),initRolls,tieRounds,winnerId}});
    await req("PUT","/games/"+G.gameId,{status:"active"});
    G.turn=0; G.log=[]; G.over=false; G.winner=null; G.ver=0; _waitTransitioning=false;
    // FIX: mostra il game screen senza avviare ancora il polling
    // Il polling parte DOPO l'animazione per evitare che syncGame() 
    // sovrascriva G.turn mentre i dadi stanno ancora girando
    await showGameScreenNoPolling();
    await showInitRollAnimation({rolls:initRolls,tieRounds,winnerId});
    G._turnStarted = Date.now();
    // FIX 5: verifica esplicita che G.turn punti al vincitore del lancio iniziale.
    // Dopo il sort, G.players[0] è sempre il winnerId. G.turn deve essere 0.
    // Questo protegge da edge case in cui syncGame() avesse modificato G.turn
    // durante l'animazione (non dovrebbe più succedere con showGameScreenNoPolling,
    // ma è una garanzia extra).
    const winnerIdx = G.players.findIndex(p => p.id === winnerId);
    G.turn = winnerIdx >= 0 ? winnerIdx : 0;
    // Solo ora il turno è assegnato correttamente → avvia polling e render
    startPoll("game");
    render();
    checkBotTurn();
  } catch (e) { setSt("lobby","Errore: "+e.message,"err"); }
}

// ══════════════════════════════════════════════════════════
// ANIMAZIONE LANCIO INIZIALE
// ══════════════════════════════════════════════════════════
async function showInitRollAnimation(rollData) {
  if (_initRollRunning) return;
  _initRollRunning = true;
  const rolls = rollData.rolls||rollData;
  const tieRounds = rollData.tieRounds||[];
  const winnerId = rollData.winnerId||G.players[0]?.id;
  const ov = document.getElementById("initroll-ov");
  const grid = document.getElementById("initroll-grid");
  const winEl = document.getElementById("initroll-winner");
  if (!ov) { _initRollRunning = false; return; }
  clearAutoRollTimer(); clearBotCountdown();
  ov.classList.add("on"); grid.innerHTML = ""; winEl.textContent = "";
  G.players.forEach((p,idx) => {
    const div = document.createElement("div");
    div.className = "ir-player";
    div.innerHTML = '<img class="ir-tok" src="'+TOKEN_IMGS[p.tokenIdx!==undefined?p.tokenIdx%4:idx%4]+'" alt=""><div class="ir-name">'+esc(p.name)+'</div><div class="ir-die"><div class="dice-scene" style="width:62px;height:62px">'+cubeHTML("ird-"+p.id,"ir-cube")+'</div></div>';
    grid.appendChild(div);
  });
  initCubes();
  // Spin casuale iniziale (effetto visivo "dado che gira")
  G.players.forEach(p => { const el=document.getElementById("ird-"+p.id); if(el) setDiceVal(el,Math.ceil(Math.random()*6)); });
  await wait(1200); // aspetta fine transizione CSS prima di impostare il valore reale

  // FIX 3: piccola pausa per evitare sovrapposizione transizioni CSS (reflow)
  await wait(80);

  // Mostra il valore reale del dado
  const maxFirst = Math.max(...G.players.map(p=>rolls[p.id]||0));
  const hasTie = tieRounds.length > 0;
  // FIX 3: calcola i pareggiati solo tra chi ha il punteggio massimo (coerente con startGame)
  const maxLeaders = G.players.filter(p=>(rolls[p.id]||0)===maxFirst);
  const hasMaxTie = maxLeaders.length > 1;
  G.players.forEach(p => {
    const el = document.getElementById("ird-"+p.id); if(!el) return;
    el.classList.remove("ir-winner","ir-tied");
    setDiceVal(el, rolls[p.id]||1);
    if (hasMaxTie && (rolls[p.id]||0)===maxFirst) {
      el.classList.add("ir-tied"); // pareggiato al massimo → ritiro
    } else if (!hasMaxTie && (rolls[p.id]||0)===maxFirst) {
      el.classList.add("ir-winner"); // vincitore chiaro al primo turno
    }
    // chi ha un punteggio inferiore al massimo non viene evidenziato
  });
  await wait(1200);
  // Traccia i giocatori già posizionati (escono dal gioco dei dadi)
  const placedIds = new Set();

  for (let ri=0; ri<tieRounds.length; ri++) {
    const round = tieRounds[ri];
    // Chi partecipa a questo round (ha una voce in round)
    const tiedInRound = G.players.filter(p => round[p.id] !== undefined);
    const tiedIds = new Set(tiedInRound.map(p => p.id));

    await wait(700);

    // Calcola chi ha vinto questo round (per il messaggio)
    const roundMaxVal = Math.max(...tiedInRound.map(p => round[p.id] || 0));
    const roundWinners = tiedInRound.filter(p => (round[p.id]||0) === roundMaxVal);
    const nextRoundIds = ri < tieRounds.length-1
      ? new Set(Object.keys(tieRounds[ri+1]))
      : new Set();

    winEl.textContent = "🤝 Pareggio! Ri-tiro per: " + tiedInRound.map(p=>p.name).join(" e ");
    await wait(300);

    // Greyout: già posizionati = grigio scuro, non nel round = grigio chiaro, nel round = pieno
    G.players.forEach(p => {
      const playerDiv = document.getElementById("ird-"+p.id)?.closest(".ir-player");
      if (!playerDiv) return;
      if (placedIds.has(p.id)) {
        playerDiv.style.opacity = "0.15"; // già ha il suo posto
      } else if (!tiedIds.has(p.id)) {
        playerDiv.style.opacity = "0.3"; // spettatore di questo round
      } else {
        playerDiv.style.opacity = "1"; // protagonista del round
      }
    });

    // Spin casuale per chi partecipa
    tiedInRound.forEach(p => {
      const el = document.getElementById("ird-"+p.id);
      if (el) { el.classList.remove("ir-winner","ir-tied"); setDiceVal(el, Math.ceil(Math.random()*6)); }
    });
    await wait(1200);
    await wait(80);

    // Mostra i valori reali del round
    tiedInRound.forEach(p => {
      const el = document.getElementById("ird-"+p.id); if (!el) return;
      setDiceVal(el, round[p.id] || 1);
      if ((round[p.id]||0) === roundMaxVal) {
        if (roundWinners.length > 1) {
          el.classList.add("ir-tied"); // ancora pareggio tra i migliori
        } else {
          el.classList.add("ir-winner"); // vincitore di questo round
        }
      }
      // I perdenti del round (punteggio < max) vengono posizionati e greyout
      if ((round[p.id]||0) < roundMaxVal) {
        placedIds.add(p.id); // perde e viene posizionato in fondo
        const playerDiv = document.getElementById("ird-"+p.id)?.closest(".ir-player");
        if (playerDiv) playerDiv.style.opacity = "0.2";
      }
    });

    // Il vincitore del round (se unico) viene posizionato
    if (roundWinners.length === 1 && !nextRoundIds.has(roundWinners[0].id)) {
      placedIds.add(roundWinners[0].id);
    }

    await wait(1200);
    winEl.textContent = "";
  }

  // Ripristina opacità per la schermata finale
  G.players.forEach(p => {
    const playerDiv = document.getElementById("ird-"+p.id)?.closest(".ir-player");
    if (playerDiv) playerDiv.style.opacity = "1";
    const el = document.getElementById("ird-"+p.id);
    if (el) el.classList.remove("ir-winner","ir-tied");
  });

  // Evidenzia il vincitore finale
  await wait(600);
  const winner = G.players.find(p => p.id === winnerId) || G.players[0];
  const winnerEl = document.getElementById("ird-"+winner.id);
  if (winnerEl) winnerEl.classList.add("ir-winner");
  winEl.textContent = "🏆 " + winner.name + " inizia per primo!";
  await wait(2800);
  ov.classList.remove("on");
  _initRollRunning = false;
}

// ══════════════════════════════════════════════════════════
// SYNC GIOCATORI
// ══════════════════════════════════════════════════════════
async function syncPlayers() {
  const [pr,mr] = await Promise.all([req("GET","/games/"+G.gameId+"/players"),req("GET","/games/"+G.gameId+"/moves")]);
  const cfgUpdateMoves = mr.moves.filter(m=>m.data&&m.data.type==="config_update");
  const latestCfgUpdate = cfgUpdateMoves[cfgUpdateMoves.length-1];
  if (latestCfgUpdate) G.botIds = latestCfgUpdate.data.bots||[];
  const botSet = new Set(G.botIds);
  const existing = {};
  G.players.forEach(p => existing[p.id]=p);
  G.players = pr.players.map((p,i) => { const isBot=botSet.has(p.id); if(existing[p.id])return{...existing[p.id],name:p.name,isBot}; return{id:p.id,name:p.name,tokenIdx:i%4,pos:0,skip:0,curse:0,isBot}; });
}

// ══════════════════════════════════════════════════════════
// POLLING
// ══════════════════════════════════════════════════════════
function startPoll(phase) {
  if (pollTimer) clearInterval(pollTimer);
  if (phase === "wait") _waitTransitioning = false;
  const interval = phase === "game" ? 800 : 2000;
  pollTimer = setInterval(() => poll(phase), interval);
}

async function poll(phase) {
  try {
    if (phase === "lobby") {
      await syncPlayers();
      const mr = await req("GET","/games/"+G.gameId+"/moves");
      syncChatFromMoves(mr.moves); await renderLobby(mr);
    } else if (phase === "wait") {
      await syncPlayers();
      const mr = await req("GET","/games/"+G.gameId+"/moves");
      syncChatFromMoves(mr.moves); renderWait();
      const startMv = mr.moves.find(m=>m.data&&m.data.type==="start");
      if (startMv && !_waitTransitioning) {
        _waitTransitioning = true; clearInterval(pollTimer);
        await loadGameState(mr); await showGameScreen();
        if (G._initRolls) { await showInitRollAnimation(G._initRolls); G._initRolls = null; }
        G._turnStarted = Date.now(); render(); checkBotTurn();
      }
    } else if (phase === "game") { await syncGame(); }
  } catch (_) {}
}

async function loadGameState(mr) {
  if (!mr) mr = await req("GET","/games/"+G.gameId+"/moves");
  const startMv = mr.moves.find(m=>m.data&&m.data.type==="start");
  if (startMv) {
    if (startMv.data.boardConfig) G.boardConfig = startMv.data.boardConfig;
    if (startMv.data.initRolls) G._initRolls = {rolls:startMv.data.initRolls,tieRounds:startMv.data.tieRounds||[],winnerId:startMv.data.winnerId||startMv.data.playerOrder?.[0]};
    if (startMv.data.playerOrder) { const order=startMv.data.playerOrder; G.players=order.map(id=>G.players.find(p=>p.id===id)).filter(Boolean); }
  }
  const sts = mr.moves.filter(m=>m.data&&m.data.type==="state");
  if (!sts.length) { G.turn=0; G.log=[]; G.over=false; G.ver=0; }
  else { applyState(sts[sts.length-1].data); G.ver=sts.length; }
  syncChatFromMoves(mr.moves);
}

async function syncGame() {
  if (G.over||_syncLock) return;
  _syncLock = true;
  try {
    const mr = await req("GET","/games/"+G.gameId+"/moves");
    const sts = mr.moves.filter(m=>m.data&&m.data.type==="state");
    syncChatFromMoves(mr.moves);
    if (!sts.length||sts.length<=G.ver) { checkDisconnectedPlayer(); return; }
    const newState = sts[sts.length-1].data;
    G.ver = sts.length; G._turnStarted = Date.now();

    // Se arriva una nuova mossa mentre il bot countdown è attivo → annullalo
    // (significa che qualcuno ha già mosso, il bot non deve tirare)
    clearBotCountdown();
    clearOpponentCountdown(); // BUG 3 FIX: reset countdown avversario
    _clearDisconnectCountdown(); // BUG 4 FIX: reset banner disconnessione

    if (newState.animPlayerId&&!newState.autoSkipped&&G._disconnected.has(newState.animPlayerId)) {
      const back = G.players.find(p=>p.id===newState.animPlayerId);
      if (back) { G._disconnected.delete(newState.animPlayerId); toast("✅ "+back.name+" è tornato!"); addLog("✅ "+back.name+" si è ricollegato"); }
    }
    const movedPlayer = G.players.find(p=>p.id===newState.animPlayerId);
    const isManagedLocally = newState.animPlayerId===G.myId||(canManage()&&movedPlayer?.isBot)||(canManage()&&newState.autoSkipped);
    if (newState.lastRoll&&!isManagedLocally) {
      const dEl=document.getElementById("dice"),rEl=document.getElementById("dice-red"),rdw=document.getElementById("dice-red-wrap");
      if (dEl) setDiceVal(dEl,newState.lastRoll);
      if (rEl) { if(newState.lastRedRoll){if(rdw)rdw.style.display="flex";rEl.offsetHeight;setDiceVal(rEl,newState.lastRedRoll);}else{if(rdw)rdw.style.display="none";} }
      await wait(1100);
    }
    if (newState.animPath&&newState.animPath.length>1&&newState.animPlayerId&&!isManagedLocally) {
      // BUG 2 FIX: aspetta che eventuali animazioni precedenti finiscano prima
      // di iniziarne una nuova. Senza questo, _animating rimane true e blocca
      // tutte le animazioni future. Max 3s di attesa per sicurezza.
      if (_animating) {
        const deadline = Date.now() + 3000;
        while (_animating && Date.now() < deadline) await wait(50);
      }
      if (movedPlayer) {
        _animating = true;
        try {
          movedPlayer.pos = newState.animPath[0];
          for (let i=1;i<newState.animPath.length;i++) {
            const fromPos=newState.animPath[i-1],targetPos=newState.animPath[i];
            const sp=i>=2&&G.boardConfig?G.boardConfig[fromPos]:null;
            // BUG 2 FIX: ogni step attende il completamento prima del prossimo
            if(sp?.type==="maze") { await animateTeleport(movedPlayer,targetPos); }
            else if(sp?.action==="death") { await animateDeath(movedPlayer); }
            else if(sp?.type==="bridge") { flashCell(fromPos,"cell-flash-gold",320); await animateMovement(movedPlayer,targetPos,60); }
            else if(sp?.action==="goose") { flashCell(fromPos,"cell-flash-green",420); await animateMovement(movedPlayer,targetPos,150); }
            else { await animateMovement(movedPlayer,targetPos); }
            // Pausa minima tra step per evitare sovrapposizioni visive
            await wait(40);
          }
        } finally {
          _animating = false;
        }
      }
    }
    applyState(newState); render();
    if (G.over) { clearInterval(pollTimer); showWinner(); return; }
    checkBotTurn();
  } catch (_) {} finally { _syncLock = false; }
}

function applyState(s) {
  if (s.currentPlayerId) { const idx=G.players.findIndex(p=>p.id===s.currentPlayerId); G.turn=idx>=0?idx:0; }
  else G.turn = s.currentPlayerIndex||0;
  G.over=!!s.gameOver; G.winner=s.winner||null;
  G.log = s.log?s.log.map(l=>l.text):G.log;
  if (s.boardConfig&&!G.boardConfig) G.boardConfig=s.boardConfig;
  G.players.forEach(p => {
    if(s.positions&&s.positions[p.id]!==undefined) p.pos=s.positions[p.id];
    if(s.skippedTurns&&s.skippedTurns[p.id]!==undefined) p.skip=s.skippedTurns[p.id];
    if(s.curseState&&s.curseState[p.id]!==undefined) p.curse=s.curseState[p.id];
  });
}

// ══════════════════════════════════════════════════════════
// CHAT
// ══════════════════════════════════════════════════════════
function syncChatFromMoves(moves) {
  const chatMoves = moves.filter(m=>m.data&&m.data.type==="chat");
  if (chatMoves.length<=L.chatMsgCount) return;
  for (let i=L.chatMsgCount;i<chatMoves.length;i++) {
    const m=chatMoves[i];
    L.messages.push({playerName:m.data.playerName,text:m.data.text,isSystem:!!m.data.isSystem,isMe:m.data.playerName===G.myName});
  }
  L.chatMsgCount = chatMoves.length; renderChat();
}

function renderChat() {
  ["lobby","wait","game"].forEach(ctx => {
    const el=document.getElementById("chat-"+ctx); if(!el) return;
    if (!L.messages.length) { el.innerHTML='<div class="chat-msg sys">Nessun messaggio…</div>'; return; }
    el.innerHTML = "";
    L.messages.forEach(msg => {
      const d=document.createElement("div");
      d.className="chat-msg"+(msg.isSystem?" sys":"")+(msg.isMe?" me":"");
      d.innerHTML=msg.isSystem?"⚙ "+esc(msg.text):'<span class="cm-name">'+esc(msg.playerName)+":</span>"+esc(msg.text);
      el.appendChild(d);
    });
    el.scrollTop=el.scrollHeight;
  });
}

async function sendMessage() {
  const ids=["ci-lobby","ci-wait","ci-game"]; let input=null;
  for (const id of ids) { const el=document.getElementById(id); if(el&&el.offsetParent!==null){input=el;break;} }
  if (!input) return;
  const text=input.value.trim(); if(!text) return; input.value="";
  L.messages.push({playerName:G.myName||"Anonimo",text,isSystem:false,isMe:true});
  L.chatMsgCount++; renderChat();
  try { await req("POST","/games/"+G.gameId+"/moves",{playerId:G.myId,data:{type:"chat",playerName:G.myName||"Anonimo",text}}); }
  catch (e) { console.warn("chat send failed",e.message); }
}

// ══════════════════════════════════════════════════════════
// RENDER LOBBY / WAIT
// ══════════════════════════════════════════════════════════
let _lobbyRenderKey = "";

async function renderLobby(mr) {
  const newKey = G.players.map(p=>p.id+"|"+p.name+"|"+p.isBot).join(",")+"|bots:"+G.botIds.length;
  const forceRender = newKey !== _lobbyRenderKey; _lobbyRenderKey = newKey;
  if (forceRender) {
    const ul=document.getElementById("lobby-players"); ul.innerHTML="";
    G.players.forEach((p,idx) => {
      const div=document.createElement("div"); div.className="player-item";
      div.innerHTML='<img class="pdot" style="width:24px;height:24px;border-radius:50%;object-fit:cover;border:2px solid rgba(255,255,255,0.3)" src="'+TOKEN_IMGS[p.tokenIdx!==undefined?p.tokenIdx%4:idx%4]+'" alt=""><div class="pinfo"><div class="pname">'+esc(p.name)+(p.isBot?'<span class="bot-badge">🤖 Bot</span>':"")+'</div><div class="ptag'+(p.id===G.myId?" you":"")+'">'+( p.id===G.myId?"👑 Tu (creatore)":p.isBot?"🤖 Giocatore automatico":"✅ Entrato")+"</div></div>";
      ul.appendChild(div);
    });
  }
  try {
    const moves=mr?.moves||[];
    const cfg=moves.find(m=>m.data&&m.data.type==="config");
    const max=cfg?cfg.data.maxPlayers:4, canAdd=G.players.length<max;
    const bs=document.getElementById("bot-section");
    const botHtml=(canAdd||G.botIds.length>0)?'<div class="bot-section"><div class="bot-section-title">🤖 Bot: '+G.botIds.length+' aggiunti</div><div style="display:flex;gap:8px;flex-wrap:wrap">'+(G.botIds.length>0?'<button class="btn btn-gray btn-bot" onclick="removeBot()" style="flex:1">➖ Rimuovi Bot</button>':"")+(canAdd?'<button class="btn btn-purple btn-bot" onclick="addBot()" style="flex:1">➕ Aggiungi Bot</button>':"")+"</div></div>":"";
    if (bs.innerHTML!==botHtml) bs.innerHTML=botHtml;
  } catch (_) {}
  const can=G.players.length>=2;
  document.getElementById("btn-start").disabled=!can;
  document.getElementById("lobby-hint").textContent=can?G.players.length+" partecipanti — puoi iniziare!":"Aspetta almeno un altro giocatore… ("+G.players.length+" presenti)";
  document.getElementById("lobby-url").textContent="🔗 "+buildShareUrl();
}

let _waitRenderKey = "";
function renderWait() {
  const newKey=G.players.map(p=>p.id+"|"+p.name).join(",");
  if (newKey===_waitRenderKey) return; _waitRenderKey=newKey;
  const ul=document.getElementById("wait-players"); ul.innerHTML="";
  G.players.forEach((p,idx) => {
    const div=document.createElement("div"); div.className="player-item";
    div.innerHTML='<img class="pdot" style="width:24px;height:24px;border-radius:50%;object-fit:cover;border:2px solid rgba(255,255,255,0.3)" src="'+TOKEN_IMGS[p.tokenIdx!==undefined?p.tokenIdx%4:idx%4]+'" alt=""><div class="pinfo"><div class="pname">'+esc(p.name)+(p.isBot?'<span class="bot-badge">🤖 Bot</span>':"")+'</div><div class="ptag'+(p.id===G.myId?" you":"")+'">'+( p.id===G.myId?"✅ Sei tu":p.isBot?"🤖 Bot":"In attesa")+"</div></div>";
    ul.appendChild(div);
  });
}

// ══════════════════════════════════════════════════════════
// GAME SCREEN
// ══════════════════════════════════════════════════════════
// Versione usata dai joiner (poll già avviato dopo loadGameState)
async function showGameScreen() {
  document.querySelectorAll(".screen").forEach(s=>{s.classList.remove("on");s.style.display="none";});
  document.getElementById("game-screen").style.display="flex";
  if (!G.boardConfig) G.boardConfig=generateBoardConfig();
  buildBoard(); render(); renderChat(); startPoll("game"); saveSession();
}

// Versione usata dal creatore: NON avvia il polling subito.
// Il poll parte solo dopo showInitRollAnimation() per evitare
// che syncGame() sovrascriva G.turn durante l'animazione dadi.
async function showGameScreenNoPolling() {
  document.querySelectorAll(".screen").forEach(s=>{s.classList.remove("on");s.style.display="none";});
  document.getElementById("game-screen").style.display="flex";
  if (!G.boardConfig) G.boardConfig=generateBoardConfig();
  buildBoard(); render(); renderChat(); saveSession();
  // startPoll("game") viene chiamato dal chiamante dopo l'animazione
}

function buildBoard() {
  const board=document.getElementById("board"); board.innerHTML="";
  const rows=Math.ceil((CELLS+1)/COLS);
  for (let r=0;r<rows;r++) {
    for (let c=0;c<COLS;c++) {
      const ac=r%2===1?COLS-1-c:c;
      const n=r*COLS+ac;
      const div=document.createElement("div");
      if (n>CELLS) { div.className="cell"; div.style.visibility="hidden"; board.appendChild(div); continue; }
      const sp=G.boardConfig?G.boardConfig[n]:null;
      let cls="cell";
      if(n===0) cls+=" c-start"; else if(n===CELLS) cls+=" c-finish"; else if(sp) cls+=" c-"+sp.type;
      div.className=cls; div.id="c"+n;
      let html='<span class="cn">'+n+"</span>";
      if(n===0) html+='<span class="ci">🏁</span><span class="cl">Partenza</span>';
      else if(n===CELLS) html+='<span class="ci">🏆</span><span class="cl">Arrivo</span>';
      else if(sp) html+='<span class="ci">'+sp.icon+'</span><span class="cl">'+sp.label+(sp.to!==undefined?"→"+sp.to:"")+"</span>";
      html+='<div class="pcw"></div>'; div.innerHTML=html; board.appendChild(div);
    }
  }
}

// ══════════════════════════════════════════════════════════
// RENDER
// ══════════════════════════════════════════════════════════
function render() {
  renderToks();
  const sb=document.getElementById("scores"); sb.innerHTML="";
  G.players.forEach((p,idx) => {
    const div=document.createElement("div");
    div.className="sr"+(idx===G.turn&&!G.over?" active":"")+(p.id===G.myId?" me":"");
    const pct=Math.round((p.pos/CELLS)*100);
    div.innerHTML='<img class="sdot" src="'+TOKEN_IMGS[p.tokenIdx!==undefined?p.tokenIdx%4:idx%4]+'" alt=""><div class="sname">'+esc(p.name)+(p.isBot?'<span class="bot-badge">Bot</span>':"")+(p.id===G.myId?' <small style="color:#f5af19">(tu)</small>':"")+'</div><div class="spos-wrap"><div class="spos">'+p.pos+"/"+CELLS+(p.skip>0?" ⏸"+p.skip:"")+(p.curse>0?" 💜"+p.curse:"")+'</div><div class="spbar-bg"><div class="spbar" style="width:'+pct+'%"></div></div></div>';
    sb.appendChild(div);
  });
  const lb=document.getElementById("log-box"); lb.innerHTML="";
  [...G.log].reverse().forEach(t => { const e=document.createElement("div"); e.className="log-e"; e.textContent=t; lb.appendChild(e); });
  const p=G.players[G.turn];
  const btn=document.getElementById("btn-roll"),tn=document.getElementById("turn-name"),badge=document.getElementById("turn-badge");
  if (G.over||!p) { tn.textContent="Partita finita!"; badge.innerHTML=""; if(btn)btn.disabled=true; clearAutoRollTimer(); clearBotCountdown(); return; }
  const myTurn=p.id===G.myId&&!p.isBot;
  tn.innerHTML="<span>"+(p.isBot?"🤖 ":"")+esc(p.name)+(p.curse>0?" 💜":"")+"</span>";
  if (btn) btn.disabled=!myTurn||_doRollRunning;
  badge.innerHTML=p.isBot
    ?'<span class="badge-turn badge-wait">🤖 Bot in gioco…</span>'
    :myTurn
      ?'<span class="badge-turn badge-go">🎯 Tocca a TE!</span>'
      :'<span class="badge-turn badge-wait">⏳ Turno di '+esc(p.name)+"…</span>";
  if (myTurn) {
    startAutoRollTimer();
    clearOpponentCountdown(); // BUG 3 FIX: stoppa countdown avversario se tocca a noi
  } else {
    clearAutoRollTimer();
    // BUG 3 FIX: mostra countdown visivo anche quando è il turno dell'avversario
    startOpponentCountdown(p.name, p.isBot);
  }
}

// ══════════════════════════════════════════════════════════
// AUTO-ROLL TIMER (giocatore umano)
// ══════════════════════════════════════════════════════════
function startAutoRollTimer() {
  if (_initRollRunning) return;
  const tid=G.players[G.turn]?.id;
  if (autoRollTurnId===tid&&autoRollTimer) return;
  clearAutoRollTimer();
  autoRollTurnId=tid; autoRollCount=10; updateARDisplay();
  autoRollTimer=setInterval(()=>{ autoRollCount--; updateARDisplay(); if(autoRollCount<=0){clearAutoRollTimer();rollDice();} },1000);
}

function clearAutoRollTimer() {
  if (autoRollTimer) { clearInterval(autoRollTimer); autoRollTimer=null; }
  autoRollCount=0; autoRollTurnId=null; updateARDisplay();
}

function updateARDisplay() {
  const el=document.getElementById("autoroll-countdown"); if(!el) return;
  // Priorità: bot countdown > autoroll umano > opponent > nascosto
  if (_botCountdownVal>0) return; // gestito da _updateBotCountdownDisplay
  if (autoRollCount>0) { el.textContent="⏱ Auto-tiro in "+autoRollCount+"s…"; el.style.display="block"; }
  // opponent countdown gestito da _updateOpponentCountdownDisplay
}

// BUG 3 FIX: countdown visivo per il turno dell'avversario (solo display, non tira)
let _opponentCountdownTimer = null;
let _opponentCountdownVal = 0;
let _opponentCountdownName = "";

function startOpponentCountdown(playerName, isBot) {
  // Non riavviare se è già per lo stesso giocatore
  if (_opponentCountdownTimer && _opponentCountdownName === playerName) return;
  clearOpponentCountdown();
  _opponentCountdownName = playerName;
  _opponentCountdownVal = 10; // stesso timeout dell'autoroll
  _updateOpponentCountdownDisplay();
  _opponentCountdownTimer = setInterval(() => {
    _opponentCountdownVal--;
    _updateOpponentCountdownDisplay();
    if (_opponentCountdownVal <= 0) clearOpponentCountdown();
  }, 1000);
}

function clearOpponentCountdown() {
  if (_opponentCountdownTimer) { clearInterval(_opponentCountdownTimer); _opponentCountdownTimer = null; }
  _opponentCountdownVal = 0;
  _opponentCountdownName = "";
  _updateOpponentCountdownDisplay();
}

function _updateOpponentCountdownDisplay() {
  const el = document.getElementById("autoroll-countdown"); if (!el) return;
  if (_botCountdownVal > 0 || autoRollCount > 0) return; // priorità a bot e autoroll
  if (_opponentCountdownVal > 0) {
    const icon = _opponentCountdownName.startsWith("Bot") ? "🤖" : "⏳";
    el.textContent = icon + " " + _opponentCountdownName + " tira in " + _opponentCountdownVal + "s…";
    el.style.display = "block";
  } else {
    el.textContent = ""; el.style.display = "none";
  }
}

// ══════════════════════════════════════════════════════════
// DADO
// ══════════════════════════════════════════════════════════
async function rollDice() {
  if (G.over) return;
  const p=G.players[G.turn];
  if (!p||p.id!==G.myId) return;
  await doRoll(p);
}

async function doRoll(p) {
  if (_doRollRunning) return;
  _doRollRunning=true;
  clearBotCountdown(); // annulla countdown bot appena inizia il tiro
  const btn=document.getElementById("btn-roll");
  if (btn) btn.disabled=true;
  clearAutoRollTimer();
  const _watchdog=setTimeout(()=>{
    if(_doRollRunning){console.warn("doRoll watchdog");_animating=false;_doRollRunning=false;const b=document.getElementById("btn-roll");if(b)b.disabled=false;render();checkBotTurn();}
  },25000);
  try {
    const _mr=await req("GET","/games/"+G.gameId+"/moves");
    const _sts=_mr.moves.filter(m=>m.data&&m.data.type==="state");
    if (_sts.length>G.ver) {
      const _latest=_sts[_sts.length-1].data;
      const _serverPlayerId=_latest.currentPlayerId||G.players[_latest.currentPlayerIndex??0]?.id;
      if (_serverPlayerId!==p.id) {
        clearTimeout(_watchdog); _doRollRunning=false; G.ver=_sts.length; applyState(_latest); syncChatFromMoves(_mr.moves); render(); checkBotTurn(); return;
      }
      G.ver=_sts.length; applyState(_latest);
    }
  } catch (_e) {}
  try {
    G._movePath=[p.pos];
    if (p.skip>0) {
      p.skip--;
      addLog(p.name+" salta il turno ("+(p.skip>0?p.skip+" rimasti":"ultimo salto")+")");
      _animating=false; await saveMove(0,p.name+" salta il turno");
      clearTimeout(_watchdog); _doRollRunning=false; nextTurn(); return;
    }
    const dEl=document.getElementById("dice"),rEl=document.getElementById("dice-red");
    const isCursed=(p.curse||0)>0;
    const roll=Math.floor(Math.random()*6)+1;
    const redRoll=isCursed?Math.floor(Math.random()*3)+1:0;
    const rdw=document.getElementById("dice-red-wrap");
    if (isCursed&&rEl) { if(rdw)rdw.style.display="flex"; if(rEl)rEl.offsetHeight; }
    else if (rEl) { if(rdw)rdw.style.display="none"; }
    if (dEl) setDiceVal(dEl,roll);
    if (isCursed&&rEl) setDiceVal(rEl,redRoll);
    await wait(1100);
    if (isCursed&&rEl) { p.curse--; if(p.curse===0)addLog("✨ "+p.name+" è guarito dalla Maledizione Paperosa!"); else addLog("💜 Maledizione! –"+redRoll+" ("+p.curse+" turni rimasti)"); }
    const movement=Math.max(0,roll-redRoll);
    const rawPos=p.pos+movement, bounced=rawPos>CELLS;
    const np=bounced?Math.max(0,CELLS-(rawPos-CELLS)):rawPos;
    let msg;
    if(movement===0) msg=p.name+" tira "+roll+(isCursed?" –"+redRoll+" = 0, non si muove!":"");
    else if(bounced) msg=p.name+" tira "+roll+(isCursed?" –"+redRoll:"")+", rimbalza → Casella "+np;
    else msg=p.name+" tira "+roll+(isCursed?" –"+redRoll+(movement!==roll?" = "+movement:""):"")+(" → Casella "+np);
    addLog(msg);
    if(bounced){await animateMovement(p,CELLS);await animateMovement(p,np);}
    else await animateMovement(p,np);
    await applySpecial(p,movement||roll);
    if (p.pos===CELLS) {
      G.over=true; G.winner=p.name; addLog("🏆 "+p.name+" HA VINTO!");
      _animating=false; await saveMove(roll,p.name+" HA VINTO!",redRoll);
      clearTimeout(_watchdog); _doRollRunning=false; render(); showWinner(); return;
    }
    _animating=false; await saveMove(roll,msg,redRoll);
    clearTimeout(_watchdog); _doRollRunning=false; nextTurn();
  } catch (e) {
    console.warn("doRoll error:",e); clearTimeout(_watchdog); _animating=false; _doRollRunning=false;
    toast('⚠️ Errore durante il tiro — premi "Risincronizza"',true); render();
  }
}

function canManage() {
  if (G.isCreator) return true;
  const myIdx=G.players.findIndex(pl=>pl.id===G.myId);
  const firstHuman=G.players.findIndex(pl=>!pl.isBot);
  return myIdx===firstHuman;
}

// ══════════════════════════════════════════════════════════
// BUG 4 FIX: countdown visivo disconnessione — mostra banner prominente
// ══════════════════════════════════════════════════════════
let _disconnectCountdownTimer = null;
let _disconnectCountdownName = "";

function _showDisconnectCountdown(playerName, seconds) {
  // Annulla eventuale countdown precedente
  if (_disconnectCountdownTimer) { clearInterval(_disconnectCountdownTimer); _disconnectCountdownTimer = null; }
  _disconnectCountdownName = playerName;
  let remaining = seconds;

  // Crea o aggiorna il banner di disconnessione
  function updateBanner() {
    const el = document.getElementById("autoroll-countdown");
    if (el) {
      el.textContent = "📴 " + playerName + " disconnesso — bot subentra in " + remaining + "s…";
      el.style.display = "block";
      el.style.color = "#ef5350"; // rosso per disconnessione
    }
    // Aggiorna anche il badge del turno
    const badge = document.getElementById("turn-badge");
    if (badge && remaining > 0) {
      badge.innerHTML = '<span class="badge-turn badge-wait" style="color:#ef5350;border-color:#ef5350">📴 ' + playerName + ' disconnesso — bot in ' + remaining + 's</span>';
    }
  }

  updateBanner();
  _disconnectCountdownTimer = setInterval(() => {
    remaining--;
    if (remaining <= 0) {
      clearInterval(_disconnectCountdownTimer);
      _disconnectCountdownTimer = null;
      // Ripristina colore countdown normale (il bot countdown prenderà il controllo)
      const el = document.getElementById("autoroll-countdown");
      if (el) el.style.color = "";
    } else {
      updateBanner();
    }
  }, 1000);
}

// Annulla il banner di disconnessione (chiamato quando arriva una mossa)
function _clearDisconnectCountdown() {
  if (_disconnectCountdownTimer) { clearInterval(_disconnectCountdownTimer); _disconnectCountdownTimer = null; }
  const el = document.getElementById("autoroll-countdown");
  if (el) el.style.color = ""; // ripristina colore
}

// ══════════════════════════════════════════════════════════
// CHECK BOT TURN — con countdown visivo e protezione re-entry
// ══════════════════════════════════════════════════════════
function checkBotTurn() {
  if (G.over||_initRollRunning) return;
  const p=G.players[G.turn]; if(!p) return;
  const isDisconnected=G._disconnected.has(p.id)&&p.id!==G.myId;
  if (!p.isBot&&!isDisconnected) return;
  if (!canManage()) return;

  // PROTEZIONE RE-ENTRY: se stiamo già aspettando per questa versione, non rilanciare
  if (_pendingBotTurnVer===G.ver) return;
  _pendingBotTurnVer=G.ver;

  const capturedVer=G.ver;
  const capturedPlayerId=p.id;
  const delay=isDisconnected?15:3; // secondi del countdown

  // Avvia countdown visivo
  startBotCountdown(delay, () => {
    // Quando scatta il countdown, verifica che il turno sia ancora dello stesso giocatore
    // e che non siano arrivate mosse nuove nel frattempo (protezione re-entry principale)
    if (_pendingBotTurnVer!==capturedVer) return; // qualcosa è cambiato, annulla
    _pendingBotTurnVer=-1;
    if (G.over) return;
    const current=G.players[G.turn];
    if (!current||current.id!==capturedPlayerId) return; // turno cambiato, annulla
    if (G.ver!==capturedVer) return; // nuove mosse arrivate, annulla
    if (_doRollRunning) return; // tiro già in corso, annulla
    if (isDisconnected) G._isAutoSkip=true;
    doRoll(G.players[G.turn]);
  });
}

function checkDisconnectedPlayer() {
  if (G.over) return;
  const p=G.players[G.turn]; if(!p||p.isBot||p.id===G.myId) return;
  if (!G._turnStarted) return;
  const elapsed=Date.now()-G._turnStarted;
  const myIdx=G.players.findIndex(pl=>pl.id===G.myId);
  const threshold=30000+Math.max(0,myIdx)*15000;
  if (elapsed>=threshold) {
    G._turnStarted=Date.now();
    const capturedId=p.id, capturedVer=G.ver;
    req("GET","/games/"+G.gameId+"/moves").then(mr=>{
      const sts=mr.moves.filter(m=>m.data&&m.data.type==="state");
      if(sts.length>capturedVer){G.ver=sts.length;applyState(sts[sts.length-1].data);syncChatFromMoves(mr.moves);render();return;}
      const current=G.players[G.turn]; if(!current||current.id!==capturedId) return;
      if(!G._disconnected.has(capturedId)){
        G._disconnected.add(capturedId);
        addLog("📴 "+current.name+" disconnesso! Un bot gioca per lui finché non torna.");
        // BUG 4 FIX: mostra toast con countdown visivo della disconnessione
        _showDisconnectCountdown(current.name, 15);
      }
      checkBotTurn();
    }).catch(()=>{if(!G._disconnected.has(capturedId))return;});
  }
}

// ══════════════════════════════════════════════════════════
// CASELLE SPECIALI
// ══════════════════════════════════════════════════════════
async function applySpecial(p, roll) {
  if (!G.boardConfig) return;
  const sp=G.boardConfig[p.pos]; if(!sp) return;
  switch(sp.action) {
    case "goose": {
      const rawNp=p.pos+roll, np=rawNp>CELLS?Math.max(0,CELLS-(rawNp-CELLS)):rawNp;
      addLog("🦆 OCA! "+p.name+" avanza ancora di "+roll+" → Casella "+np);
      flashCell(p.pos,"cell-flash-green",420); await animateMovement(p,np,150); await applySpecial(p,roll); break;
    }
    case "jump":
      addLog(sp.icon+" "+sp.label+"! "+p.name+" va alla casella "+sp.to);
      if(sp.type==="maze") await animateTeleport(p,sp.to);
      else{flashCell(p.pos,"cell-flash-gold",320);await animateMovement(p,sp.to,60);}
      break;
    case "curse":
      p.curse=sp.turns||5;
      addLog("💜 MALEDIZIONE PAPEROSA! "+p.name+" è maledetto per "+(sp.turns||5)+" turni!");
      flashCell(p.pos,"cell-flash-purple",1300); _tokenEffect[p.id]="tok-pulse-purple"; renderToks(p.id); await wait(1350); delete _tokenEffect[p.id]; renderToks(); break;
    case "prison":
      p.skip=sp.turns||3;
      addLog("🔒 PRIGIONE! "+p.name+" salta "+(sp.turns||3)+" turni!");
      flashCell(p.pos,"cell-flash-red",720); _tokenEffect[p.id]="tok-shake"; renderToks(p.id); await wait(750); delete _tokenEffect[p.id]; renderToks(); break;
    case "death":
      addLog("💀 MORTE! "+p.name+" torna alla partenza!"); await animateDeath(p); break;
  }
}

// ══════════════════════════════════════════════════════════
// ANIMAZIONI
// ══════════════════════════════════════════════════════════
async function animateMovement(player, targetPos, stepMs=280) {
  if (G._movePath!==null) G._movePath.push(targetPos);
  const from=player.pos; if(from===targetPos) return;
  _animating=true;
  try {
    const step=targetPos>from?1:-1;
    for(let pos=from+step;step>0?pos<=targetPos:pos>=targetPos;pos+=step){
      player.pos=pos; try{renderToks(player.id);}catch(e){} await wait(stepMs);
    }
    try{renderToks();}catch(e){}
  } finally { _animating=false; }
}

async function animateTeleport(player, targetPos) {
  if (G._movePath!==null) G._movePath.push(targetPos);
  _animating=true;
  try {
    _tokenEffect[player.id]="tok-shake"; try{renderToks(player.id);}catch(e){} await wait(680);
    _tokenEffect[player.id]="tok-fade-out"; try{renderToks(player.id);}catch(e){} await wait(340);
    player.pos=targetPos; _tokenEffect[player.id]="tok-fade-in"; try{renderToks(player.id);}catch(e){} await wait(500);
    delete _tokenEffect[player.id]; try{renderToks();}catch(e){}
  } finally { _animating=false; }
}

async function animateDeath(player) {
  if (G._movePath!==null) G._movePath.push(0);
  _animating=true;
  try {
    for(let i=0;i<3;i++){_tokenEffect[player.id]="tok-blink";try{renderToks(player.id);}catch(e){}await wait(300);delete _tokenEffect[player.id];try{renderToks(player.id);}catch(e){}await wait(160);}
    flashCell(player.pos,"cell-flash-red",400); _tokenEffect[player.id]="tok-fade-out"; try{renderToks(player.id);}catch(e){} await wait(360);
    player.pos=0; _tokenEffect[player.id]="tok-fade-in"; try{renderToks(player.id);}catch(e){} await wait(520);
    delete _tokenEffect[player.id]; try{renderToks();}catch(e){}
  } finally { _animating=false; }
}

function renderToks(hopPid) {
  document.querySelectorAll(".pcw").forEach(el=>el.innerHTML="");
  G.players.forEach((p,idx) => {
    const cell=document.getElementById("c"+p.pos); if(!cell) return;
    const t=document.createElement("img");
    const fx=_tokenEffect[p.id];
    const hopClass=p.id===hopPid&&!fx?" tok-hop":"";
    const fxClass=fx?" "+fx:"";
    t.className="tok"+hopClass+fxClass;
    t.src=TOKEN_IMGS[p.tokenIdx!==undefined?p.tokenIdx%4:idx%4];
    t.title=p.name;
    cell.querySelector(".pcw").appendChild(t);
  });
}

function flashCell(pos,cls,ms=700) {
  const cell=document.getElementById("c"+pos); if(!cell) return;
  cell.classList.add(cls); setTimeout(()=>cell.classList.remove(cls),ms);
}

// ══════════════════════════════════════════════════════════
// TURNO / SAVE
// ══════════════════════════════════════════════════════════
async function forceResync() {
  if (!G.gameId) return;
  try {
    const mr=await req("GET","/games/"+G.gameId+"/moves");
    const sts=mr.moves.filter(m=>m.data&&m.data.type==="state"); if(!sts.length) return;
    G.ver=sts.length; applyState(sts[sts.length-1].data); syncChatFromMoves(mr.moves);
    _doRollRunning=false; _animating=false; _pendingBotTurnVer=-1; clearBotCountdown(); clearOpponentCountdown(); _clearDisconnectCountdown();
    G._turnStarted=Date.now(); render(); checkBotTurn();
    if (!G.over) toast("🔄 Stato risincronizzato");
  } catch (e) { toast("❌ Errore di sincronizzazione",true); }
}

function nextTurn() {
  G.turn=(G.turn+1)%G.players.length; G._turnStarted=Date.now(); render(); checkBotTurn();
}

function addLog(t) { G.log.push(t); }

async function saveMove(roll, action, redRoll=0) {
  const pos={},skp={},crs={};
  G.players.forEach(p=>{pos[p.id]=p.pos;skp[p.id]=p.skip;crs[p.id]=p.curse||0;});
  const animPath=G._movePath?[...G._movePath]:null;
  const animPlayerId=G.players[G.turn].id;
  const autoSkipped=G._isAutoSkip;
  G._movePath=null; G._isAutoSkip=false; G.ver++;
  try {
    await req("POST","/games/"+G.gameId+"/moves",{playerId:animPlayerId,data:{type:"state",positions:pos,skippedTurns:skp,curseState:crs,currentPlayerId:G.players[G.over?G.turn:(G.turn+1)%G.players.length]?.id,lastRoll:roll,lastRedRoll:redRoll||0,lastAction:action,gameOver:G.over,winner:G.winner,log:G.log.slice(-30).map(t=>({text:t})),boardConfig:G.boardConfig,animPath,animPlayerId,autoSkipped}});
    if (_bc) _bc.postMessage({gameId:G.gameId});
  } catch (e) { G.ver--; console.warn("save failed",e.message); }
}

function showWinner() {
  document.getElementById("wtext").textContent="🏆 "+G.winner+" ha vinto!";
  document.getElementById("wsub").textContent="Complimenti! La partita è terminata.";
  document.getElementById("winner-ov").classList.add("on");
  clearSavedGame();
  setTimeout(async()=>{try{await req("DELETE","/games/"+G.gameId);}catch(_){}},35000);
}

// ══════════════════════════════════════════════════════════
// SESSIONE
// ══════════════════════════════════════════════════════════
const SAVE_KEY="gioco-oca-session";
function saveSession() { try{localStorage.setItem(SAVE_KEY,JSON.stringify({gameId:G.gameId,apiKey:G.apiKey,myId:G.myId,myName:G.myName,isCreator:G.isCreator,savedAt:Date.now()}));}catch(_){} }
function clearSavedGame() { try{localStorage.removeItem(SAVE_KEY);}catch(_){} document.getElementById("rejoin-banner").style.display="none"; }
function checkSavedSession() {
  try {
    const raw=localStorage.getItem(SAVE_KEY); if(!raw) return;
    const s=JSON.parse(raw);
    if(!s.gameId||!s.apiKey||Date.now()-s.savedAt>2*60*60*1000){clearSavedGame();return;}
    document.getElementById("rejoin-info").textContent='Come "'+s.myName+'" — ID: '+s.gameId.slice(0,8)+"…";
    document.getElementById("rejoin-banner").style.display="block";
  } catch(_) {}
}
async function rejoinGame() {
  try {
    const raw=localStorage.getItem(SAVE_KEY); if(!raw) return;
    const s=JSON.parse(raw);
    G.apiKey=s.apiKey;G.gameId=s.gameId;G.myId=s.myId;G.myName=s.myName;G.isCreator=s.isCreator;
    _waitTransitioning=false; toast("Riconnessione in corso…");
    await syncPlayers(); const mr=await req("GET","/games/"+G.gameId+"/moves"); await loadGameState(mr);
    G._initRolls=null; G._turnStarted=Date.now(); await showGameScreen(); toast("✅ Ricollegato alla partita!");
  } catch (e) {
    const msg=e.message||"";
    const isGone=msg.includes("404")||msg.toLowerCase().includes("not found")||msg.toLowerCase().includes("game")||msg.toLowerCase().includes("partita");
    if(isGone){toast("Partita non trovata o terminata",true);clearSavedGame();}
    else toast("❌ Errore di connessione — riprova tra poco",true);
  }
}

// ══════════════════════════════════════════════════════════
// DADO 3D
// ══════════════════════════════════════════════════════════
const DICE_FACE_ROTS={1:{x:0,y:0},2:{x:0,y:-90},3:{x:90,y:0},4:{x:-90,y:0},5:{x:0,y:90},6:{x:0,y:180}};

function pipHTML(val) {
  const M={1:[0,0,0,0,1,0,0,0,0],2:[0,0,1,0,0,0,1,0,0],3:[0,0,1,0,1,0,1,0,0],4:[1,0,1,0,0,0,1,0,1],5:[1,0,1,0,1,0,1,0,1],6:[1,0,1,1,0,1,1,0,1]};
  const layout=M[val]||[0,0,0,0,1,0,0,0,0];
  return layout.map(p=>`<div class="pip${p?"":" _"}"></div>`).join("");
}

function initCubes() {
  const faceVals={"face-front":1,"face-back":6,"face-right":2,"face-left":5,"face-top":3,"face-bottom":4};
  document.querySelectorAll(".cube-face").forEach(face=>{const key=Object.keys(faceVals).find(k=>face.classList.contains(k));if(key)face.innerHTML=pipHTML(faceVals[key]);});
}

function cubeHTML(id,extraClass) {
  const cls=["dice-cube",extraClass].filter(Boolean).join(" ");
  return `<div class="${cls}" id="${id}" data-acc-x="-22" data-acc-y="28">`+["face-front","face-back","face-right","face-left","face-top","face-bottom"].map(f=>`<div class="cube-face ${f}"></div>`).join("")+`</div>`;
}

function setDiceVal(el,val) {
  if(!el||!val||!DICE_FACE_ROTS[val]) return;
  if(!el.classList.contains("dice-cube")){el.innerHTML=pipHTML(val);return;}
  const target=DICE_FACE_ROTS[val];
  let accX=parseFloat(el.dataset.accX)||-22, accY=parseFloat(el.dataset.accY)||28;
  const curXn=((accX%360)+360)%360, curYn=((accY%360)+360)%360;
  const tXn=((target.x%360)+360)%360, tYn=((target.y%360)+360)%360;
  const dX=(tXn-curXn+360)%360, dY=(tYn-curYn+360)%360;
  const newAccX=accX+dX+720, newAccY=accY+dY+720;
  el.dataset.accX=newAccX; el.dataset.accY=newAccY;
  el.style.transform=`rotateX(${newAccX}deg) rotateY(${newAccY}deg)`;
}

// ══════════════════════════════════════════════════════════
// UTILS
// ══════════════════════════════════════════════════════════
function esc(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}
function timeAgo(iso){const m=Math.floor((Date.now()-new Date(iso).getTime())/60000);if(m<1)return"adesso";if(m<60)return m+" min fa";const h=Math.floor(m/60);if(h<24)return h+" ore fa";return Math.floor(h/24)+" giorni fa";}
function showScreen(id){document.querySelectorAll(".screen").forEach(s=>{s.style.display="none";s.classList.remove("on");});const el=document.getElementById(id);if(el){el.style.display="flex";el.classList.add("on");}L.currentScreen=id;}
function setSt(ctx,msg,cls){const el=document.getElementById("st-"+ctx);if(!el)return;el.textContent=msg;el.className="st"+(cls?" "+cls:"");}
let _toastTimer=null;
function toast(msg,err=false){const el=document.getElementById("toast");if(!el)return;el.textContent=msg;el.className="toast"+(err?" err":"");el.classList.add("on");clearTimeout(_toastTimer);_toastTimer=setTimeout(()=>el.classList.remove("on"),3200);}
function buildShareUrl(){return location.origin+location.pathname+"?g="+G.gameId+"&k="+encodeURIComponent(G.apiKey);}
function hashParams(){const p={};location.search.slice(1).split("&").forEach(s=>{const[k,v]=s.split("=");if(k)p[k]=decodeURIComponent(v||"");});return p;}
function updateHash(){}
function saveLocal(){try{localStorage.setItem("oca_me_"+G.gameId,G.myId);}catch(_){}}
function copyLink(){const url=buildShareUrl();navigator.clipboard.writeText(url).then(()=>toast("🔗 Link copiato!")).catch(()=>toast("Copia manuale: "+url));}
function copyId(){navigator.clipboard.writeText(G.gameId).then(()=>toast("ID copiato: "+G.gameId)).catch(()=>{});}
function toggleLegend(){document.getElementById("legend-panel").classList.toggle("collapsed");}
function wait(ms){return new Promise(r=>setTimeout(r,ms));}

// ══════════════════════════════════════════════════════════
// INIT
// ══════════════════════════════════════════════════════════
(function init() {
  initCubes();
  checkSavedSession();
  const savedUrl=localStorage.getItem("oca_backend_url")||"";
  if (savedUrl) { APIURL=savedUrl; const inp=document.getElementById("h-backend-url"); if(inp)inp.value=savedUrl; }
  updateBackendStatus();
  try {
    const savedName=localStorage.getItem("oca_player_name");
    if (savedName) { ["h-name","j-name","b-name"].forEach(id=>{const el=document.getElementById(id);if(el&&!el.value)el.value=savedName;}); }
  } catch(_) {}
  ["h-name","j-name","b-name"].forEach(id=>{const el=document.getElementById(id);if(el)el.addEventListener("input",()=>{try{localStorage.setItem("oca_player_name",el.value.trim());}catch(_){}});});
  const params=hashParams();
  if (params.g) { switchHomeTab("join"); const jid=document.getElementById("j-id"); if(jid)jid.value=params.g; }
})();