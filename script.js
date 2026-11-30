"use strict";

const byId = (id) => document.getElementById(id);
const SVG_NS = "http://www.w3.org/2000/svg";
const COLORS = ["purple", "green"];
const CAPACITY = 100;
const guide = byId("guide");
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
const freshCounts = () => ({ purple: 0, green: 0 });
const state = {
  mode: "free", paused: false, sound: true, round: 0, feedback: "",
  added: freshCounts(), pending: freshCounts(), landed: freshCounts(),
  order: [], flights: [], passed: 0, nextSide: 0, untilDrop: 150,
  frame: 0, previousTime: null, won: false
};
const holds = new Map();
const bumps = new Map();
const goalFeedback = byId("hint-text");
let audio;
let storyIndex = 0;
let narration = null;
let trayCapacity = 0;
let trayGrid = null;

function icon(element, name) {
  element.querySelector("use").setAttribute("href", "#ico-" + name);
}
function label(element, text) {
  element.setAttribute("aria-label", text);
  element.title = text;
}
function announce(text) { byId("status").textContent = text; }

function enableAudio() {
  if (!state.sound) return;
  try {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    audio ??= new Context();
    if (audio.state === "suspended") audio.resume().catch(() => {});
  } catch { /* Los controles visuales funcionan también con el audio bloqueado. */ }
}
function tone(hz, length = .1, delay = 0) {
  if (!state.sound || audio?.state !== "running") return;
  const start = audio.currentTime + delay;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = hz;
  gain.gain.setValueAtTime(.001, start);
  gain.gain.exponentialRampToValueAtTime(.07, start + .014);
  gain.gain.exponentialRampToValueAtTime(.001, start + length);
  osc.connect(gain);
  gain.connect(audio.destination);
  osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  osc.start(start);
  osc.stop(start + length);
}

// Busca un tamaño que mantenga cada canica dentro de su caja, incluso al llegar a 200.
function gridFor(count, width, height, largest) {
  let best = { cell: 0, columns: 1 };
  for (let columns = 1; columns <= Math.max(1, count); columns++) {
    const rows = Math.max(1, Math.ceil(count / columns));
    const cell = Math.min(largest, width / columns, height / rows);
    if (cell > best.cell) best = { cell, columns: Math.floor(width / cell + .00001) };
    if (cell === largest) break;
  }
  return best;
}
function positionInGrid(index, grid, center, bottom) {
  const row = Math.floor(index / grid.columns);
  const slot = index % grid.columns;
  const offset = slot % 2 === 0 ? -slot / 2 : (slot + 1) / 2;
  const column = Math.floor((grid.columns - 1) / 2) + offset;
  return {
    x: center + (column - (grid.columns - 1) / 2) * grid.cell,
    y: bottom - (row + .5) * grid.cell,
    scale: grid.cell / 20.6
  };
}
function setPosition(node, p) {
  node.setAttribute("transform", "translate(" + p.x + " " + p.y + ") scale(" + p.scale + ")");
}
function makeBall(color, point) {
  const node = document.createElementNS(SVG_NS, "use");
  node.setAttribute("href", "#ball-" + color);
  setPosition(node, point);
  return node;
}
function drawQueue(color) {
  const n = state.pending[color];
  const grid = gridFor(n, 91, 36, 16);
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < n; i++) fragment.append(makeBall(color, positionInGrid(i, grid, 0, 96)));
  byId("queue-" + color).replaceChildren(fragment);
}
function ensureTray(count) {
  if (trayGrid && count <= trayCapacity) return;
  trayGrid = gridFor(count, 214, 60, 20);
  trayCapacity = trayGrid.columns * Math.floor(60 / trayGrid.cell + .00001);
  for (let i = 0; i < state.order.length; i++) {
    setPosition(byId("collected").children[i], positionInGrid(i, trayGrid, 200, 314));
  }
}
function score() {
  for (const color of COLORS) byId("score-" + color).textContent = state.landed[color];
  byId("score-total").textContent = state.order.length;
}
const nextGoal = document.createElement("button");
nextGoal.id = "next-goal";
nextGoal.type = "button";
nextGoal.textContent = "Otro reto ›";
nextGoal.hidden = true;
byId("hint").append(nextGoal);

// Los primeros retos se resuelven copiando colores. Después el jugador
// decide cuándo comprobar su respuesta y puede corregir una canica cada vez.
const challenges = [
  { kind: "copy", purple: 2, green: 1 }, { kind: "copy", purple: 1, green: 3 },
  { kind: "copy", purple: 3, green: 2 }, { kind: "copy", purple: 4, green: 3 },
  { kind: "missing", seed: 2, total: 5 }, { kind: "missing", seed: 4, total: 6 },
  { kind: "total", total: 6 }, { kind: "double", seed: 3 },
  { kind: "missing", seed: 3, total: 8 }, { kind: "total", total: 9 },
  { kind: "double", seed: 5 }, { kind: "missing", seed: 6, total: 10 },
  { kind: "total", total: 12 }, { kind: "double", seed: 6 },
  { kind: "missing", seed: 7, total: 15 }, { kind: "total", total: 16 },
  { kind: "double", seed: 9 }, { kind: "total", total: 20 }
];
function challenge() { return challenges[state.round - 1]; }
function busy() { return state.flights.length > 0 || COLORS.some(c => state.pending[c] > 0); }
function goalPips() {
  const container = byId("goals");
  container.replaceChildren();
  container.hidden = state.mode !== "challenge" || state.won;
  if (container.hidden) return;
  const level = challenge();
  const addPiece = (className, value) => {
    const piece = document.createElement("span");
    piece.className = className;
    piece.textContent = value;
    container.append(piece);
  };
  if (level.kind !== "copy") {
    addPiece("math-chip purple", level.seed ?? "?");
    if (level.kind === "double") {
      addPiece("", "=");
      addPiece("math-chip green", "?");
    } else {
      addPiece("", "+");
      addPiece("math-chip green", "?");
      addPiece("", "=");
      addPiece("math-chip blue", level.total);
    }
    return;
  }
  for (const color of COLORS) {
    const row = document.createElement("span");
    row.className = "goal-line " + color;
    row.setAttribute("role", "img");
    row.setAttribute("aria-label", state.added[color] + " de " + level[color] + (color === "purple" ? " moradas" : " verdes"));
    for (let i = 0; i < level[color]; i++) {
      const dot = document.createElement("i");
      dot.className = i < state.added[color] ? "target filled" : "target";
      row.append(dot);
    }
    container.append(row);
  }
}
function checkTools() {
  const advanced = state.mode === "challenge" && challenge().kind !== "copy" && !state.won;
  byId("attempt-tools").hidden = !advanced;
  if (!advanced) return;
  byId("check-sum").disabled = busy();
  byId("undo").disabled = busy() || state.order.length <= (challenge().seed || 0);
}
function completed() {
  const level = challenge();
  if (level.kind === "copy") return COLORS.every(c => state.landed[c] === level[c]);
  if (level.kind === "double") return state.landed.green === level.seed;
  if (level.kind === "total") return state.order.length === level.total && COLORS.every(c => state.landed[c] > 0);
  return state.order.length === level.total;
}
function win() {
  state.won = true;
  state.feedback = "";
  controls();
  tone(523, .14); tone(659, .16, .14); tone(784, .19, .3);
}
byId("check-sum").addEventListener("click", () => {
  if (state.mode !== "challenge" || busy() || state.won) return;
  if (completed()) { win(); announce("¡Lo lograste!"); return; }
  const level = challenge();
  if (level.kind === "total" && state.order.length === level.total) state.feedback = "Usa los dos colores";
  else state.feedback = state.order.length > (level.total ?? level.seed * 2) ? "Quita una canica" : "Añade otra canica";
  showHint();
  announce(state.feedback);
});
byId("undo").addEventListener("click", () => {
  if (state.mode !== "challenge" || state.won || busy() || state.order.length <= (challenge().seed || 0)) return;
  const color = state.order.pop();
  byId("collected").lastElementChild.remove();
  state.landed[color]--;
  state.added[color]--;
  state.passed--;
  byId("counter").textContent = state.passed;
  byId("gear").setAttribute("transform", "rotate(" + state.passed * 30 + ")");
  state.feedback = "";
  score(); controls();
});
function showHint() {
  let words = "¡Toca una caja!";
  let symbol = "tap";
  if (state.won) { words = "¡Lo lograste!"; symbol = "star"; }
  else if (state.paused) { words = "En pausa"; symbol = "pause"; }
  else if (state.mode === "challenge") {
    const cues = { copy: "Copia", missing: "Completa", total: "Usa ambos", double: "Iguala" };
    words = state.feedback || cues[challenge().kind];
    symbol = "star";
  }
  else if (COLORS.every(c => state.added[c] === CAPACITY)) { words = "¡Jardín lleno!"; symbol = "star"; }
  else if (COLORS.some(c => state.added[c] === CAPACITY)) { words = "¡Prueba la otra caja!"; }
  else if (state.added.purple + state.added.green > 0) { words = "Mantén para añadir más"; }
  goalFeedback.textContent = words;
  icon(byId("hint-icon"), symbol);
  nextGoal.hidden = !state.won;
  goalPips();
  byId("level-count").hidden = state.mode !== "challenge";
  byId("level-count").textContent = "★ " + state.round + " / " + challenges.length;
  nextGoal.textContent = state.round === challenges.length ? "Volver a jugar" : "Otro reto ›";
  checkTools();
}
function controls() {
  byId("free-mode").setAttribute("aria-pressed", String(state.mode === "free"));
  byId("challenge-mode").setAttribute("aria-pressed", String(state.mode === "challenge"));
  const pause = byId("pause");
  pause.setAttribute("aria-pressed", String(state.paused));
  label(pause, state.paused ? "Soltar las canicas" : "Pausar la caída");
  icon(pause, state.paused ? "play" : "pause");
  for (const color of COLORS) {
    const button = byId("add-" + color);
    const full = state.added[color] >= maximum(color);
    button.setAttribute("aria-disabled", String(full));
    byId("bowl-" + color).classList.toggle("full", full);
  }
  showHint();
}
function maximum(color) {
  if (state.mode !== "challenge") return CAPACITY;
  const level = challenge();
  if (state.won) return state.added[color];
  if (level.kind === "copy") return level[color];
  if (level.seed && color === "purple") return level.seed;
  return CAPACITY;
}
function stopHold(pointerId) {
  const hold = holds.get(pointerId);
  if (!hold) return;
  clearTimeout(hold.timer);
  holds.delete(pointerId);
}
function stopAllHolds() { for (const id of holds.keys()) stopHold(id); }

function newRound(mode, changeGoal = false) {
  stopAllHolds();
  cancelAnimationFrame(state.frame);
  state.frame = 0;
  state.previousTime = null;
  if (mode === "challenge" && (changeGoal || state.round === 0)) {
    state.round = (state.round % challenges.length) + 1;
  }
  state.feedback = "";
  state.mode = mode;
  state.paused = false;
  state.won = false;
  state.added = freshCounts();
  state.pending = freshCounts();
  state.landed = freshCounts();
  state.order = [];
  state.flights = [];
  state.passed = 0;
  state.untilDrop = 150;
  state.nextSide = 0;
  trayCapacity = 0;
  trayGrid = null;
  byId("moving").replaceChildren();
  byId("collected").replaceChildren();
  byId("counter").textContent = "0";
  byId("gear").removeAttribute("transform");
  if (mode === "challenge" && challenge().seed) {
    const count = challenge().seed;
    state.added.purple = count;
    state.landed.purple = count;
    state.passed = count;
    ensureTray(count);
    for (let i = 0; i < count; i++) {
      byId("collected").append(makeBall("purple", positionInGrid(i, trayGrid, 200, 314)));
      state.order.push("purple");
    }
    byId("counter").textContent = count;
  }
  COLORS.forEach(drawQueue);
  score();
  controls();
  announce(mode === "free" ? "Juego libre. Toca una caja." : "Reto " + state.round + ". " + byId("hint-text").textContent);
}
function stopped() { return byId("play-screen").hidden || state.paused || guide.open || document.hidden; }
function schedule() {
  if (!state.frame && !stopped() && (state.flights.length || COLORS.some(c => state.pending[c]))) {
    state.frame = requestAnimationFrame(tick);
  }
}
function suspendFrames() {
  cancelAnimationFrame(state.frame);
  state.frame = 0;
  state.previousTime = null;
}
function add(color) {
  if (byId("play-screen").hidden || guide.open || document.hidden || state.added[color] >= maximum(color)) return false;
  state.feedback = "";
  state.added[color]++;
  state.pending[color]++;
  drawQueue(color);
  const bowl = byId("bowl-" + color);
  bowl.classList.add("bumped");
  clearTimeout(bumps.get(color));
  bumps.set(color, setTimeout(() => bowl.classList.remove("bumped"), 115));
  tone(color === "purple" ? 370 : 465, .07);
  controls();
  schedule();
  return true;
}

function launch() {
  for (let skip = 0; skip < COLORS.length; skip++) {
    const i = (state.nextSide + skip) % COLORS.length;
    const color = COLORS[i];
    if (!state.pending[color]) continue;
    const origin = color === "purple" ? 93 : 307;
    const point = positionInGrid(state.pending[color] - 1, gridFor(state.pending[color], 91, 36, 16), origin, 96);
    state.pending[color]--;
    state.nextSide = (i + 1) % COLORS.length;
    drawQueue(color);
    const node = makeBall(color, point);
    byId("moving").append(node);
    state.flights.push({ color, origin, point, node, progress: 0, passed: false });
    return;
  }
}
function mix(a, b, t) { return a + (b - a) * t; }
function bend(a, b, c, t) { return mix(mix(a, b, t), mix(b, c, t), t); }

function flightPoint(f, end) {
  const t = f.progress;
  const x = f.origin;
  const direction = x < 200 ? 1 : -1;
  if (t < .22) {
    const u = t / .22;
    return { x: bend(f.point.x, x, x, u), y: mix(f.point.y, 133, u), scale: mix(f.point.scale, .9, u) };
  }
  if (t < .31) {
    const u = (t - .22) / .09;
    return { x: bend(x, x, x + 12 * direction, u), y: bend(133, 143, 149, u), scale: .9 };
  }
  if (t < .57) {
    const u = (t - .31) / .26;
    return { x: mix(x + 12 * direction, 200 - 14 * direction, u), y: mix(149, 192, u), scale: .9 };
  }
  if (t < .68) {
    const u = (t - .57) / .11;
    return { x: bend(200 - 14 * direction, 200, 200, u), y: bend(192, 199, 215, u), scale: .9 };
  }
  if (t < .81) return { x: 200, y: mix(215, 253, (t - .68) / .13), scale: .9 };
  const u = (t - .81) / .19;
  return { x: mix(200, end.x, u), y: bend(253, 255, end.y, u), scale: mix(.9, end.scale, u) };
}

function tick(time) {
  state.frame = 0;
  if (stopped()) { state.previousTime = null; return; }
  const delta = state.previousTime === null ? 0 : Math.min(time - state.previousTime, 64);
  state.previousTime = time;
  const waiting = state.pending.purple + state.pending.green;
  if (waiting) {
    state.untilDrop -= delta;
    if (state.untilDrop <= 0) {
      launch();
      state.untilDrop = waiting > 8 ? 148 : 255;
    }
  } else { state.untilDrop = 110; }

  const airborne = [];
  if (state.flights.length) ensureTray(state.order.length + state.flights.length);
  for (const flight of state.flights) {
    flight.progress = Math.min(1, flight.progress + delta / 950);
    if (!flight.passed && flight.progress >= .63) {
      flight.passed = true;
      state.passed++;
      byId("counter").textContent = state.passed;
      byId("gear").setAttribute("transform", "rotate(" + (state.passed * 30) + ")");
      tone(320 + (state.passed % 8) * 26, .085);
    }
    const end = positionInGrid(state.order.length + airborne.length, trayGrid, 200, 314);
    if (flight.progress >= 1) {
      state.landed[flight.color]++;
      state.order.push(flight.color);
      setPosition(flight.node, end);
      flight.node.removeAttribute("visibility");
      byId("collected").append(flight.node);
      score();
    } else {
      if (reduced.matches) flight.node.setAttribute("visibility", "hidden");
      else { flight.node.removeAttribute("visibility"); setPosition(flight.node, flightPoint(flight, end)); }
      airborne.push(flight);
    }
  }
  state.flights = airborne;
  if (state.flights.length || COLORS.some(c => state.pending[c])) { schedule(); return; }
  state.previousTime = null;
  if (state.mode === "challenge" && challenge().kind === "copy" && completed()) win();
  checkTools();
  announce((state.won ? "¡Lo lograste! " : "") + state.landed.purple + " más " + state.landed.green + " son " + state.order.length + ".");
}

// Los dos dedos pueden mantener presionadas cajas distintas al mismo tiempo.
for (const color of COLORS) {
  const button = byId("add-" + color);
  button.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    enableAudio();
    if (!add(color)) return;
    button.setPointerCapture(event.pointerId);
    const id = event.pointerId;
    function repeat() {
      const hold = holds.get(id);
      if (!hold) return;
      if (!add(color)) { stopHold(id); return; }
      hold.timer = setTimeout(repeat, 125);
    }
    stopHold(id);
    holds.set(id, { timer: setTimeout(repeat, 460) });
  });
  for (const eventName of ["pointerup", "pointercancel", "lostpointercapture"]) {
    button.addEventListener(eventName, event => stopHold(event.pointerId));
  }
  button.addEventListener("contextmenu", event => event.preventDefault());
  button.addEventListener("click", event => {
    if (event.detail === 0) { enableAudio(); add(color); } // Teclado o tecnología de asistencia.
  });
}
window.addEventListener("blur", stopAllHolds);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { stopAllHolds(); suspendFrames(); }
  else schedule();
});
byId("pause").addEventListener("click", () => {
  stopAllHolds();
  state.paused = !state.paused;
  if (state.paused) suspendFrames(); else schedule();
  controls();
  announce(state.paused ? "En pausa. Puedes seguir llenando las cajas." : "Las canicas vuelven a caer.");
});
byId("reset").addEventListener("click", () => newRound(state.mode));
byId("free-mode").addEventListener("click", () => { if (state.mode !== "free") newRound("free"); });
byId("challenge-mode").addEventListener("click", () => { if (state.mode !== "challenge") newRound("challenge"); });
nextGoal.addEventListener("click", () => { if (state.won) newRound("challenge", true); });
byId("sound").addEventListener("click", () => {
  state.sound = !state.sound;
  const button = byId("sound");
  label(button, state.sound ? "Silenciar sonidos" : "Activar sonidos");
  icon(button, state.sound ? "audio" : "muted");
  if (state.sound) enableAudio();
  else { stopVoice(); if (audio) audio.suspend().catch(() => {}); }
});

const story = [
  { image: "panel-purple", narration: "¡Hola! Soy Uvi, la uva. Toca mi bote morado. Mira, pongo dos canicas. Una y dos." },
  { image: "panel-green", narration: "Ahora le toca a Lía, la pera. Toca su bote verde para poner una canica más." },
  { image: "panel-sum", narration: "¡Mira cómo bajan! Dos moradas y una verde se juntan en la caja azul. Una, dos, tres. ¡Ahora juega tú!" }
];
const voicePlayer = byId("story-audio");
let voiceVersion = 0;
function stopVoice() {
  voiceVersion++;
  voicePlayer.pause();
  if (narration && window.speechSynthesis) {
    narration.onerror = null;
    window.speechSynthesis.cancel();
    narration = null;
  }
}
function speakScene() {
  stopVoice();
  const version = voiceVersion;
  byId("voice-note").textContent = "";
  voicePlayer.currentTime = 0;
  voicePlayer.play().catch(() => {
    if (version !== voiceVersion || !guide.open) return;
    if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
      narration = new SpeechSynthesisUtterance(story[storyIndex].narration);
      narration.lang = "es-MX";
      narration.rate = .9;
      narration.onerror = () => { byId("voice-note").textContent = "Toca la bocina para intentar otra vez."; };
      window.speechSynthesis.speak(narration);
    } else byId("voice-note").textContent = "Toca la bocina para intentar otra vez.";
  });
}
function showStory() {
  stopVoice();
  const page = story[storyIndex];
  byId("scene-image").setAttribute("href", "#" + page.image);
  byId("scene-description").textContent = page.narration;
  voicePlayer.setAttribute("src", "audio/escena-" + (storyIndex + 1) + ".wav");
  byId("voice-note").textContent = "";
  byId("previous").disabled = storyIndex === 0;
  const last = storyIndex === story.length - 1;
  icon(byId("next"), last ? "play" : "next");
  label(byId("next"), last ? "Jugar" : "Escena siguiente");
  Array.from(byId("page-dots").children).forEach((dot, i) => dot.classList.toggle("current", i === storyIndex));
  if (state.sound) speakScene();
}
function openGuide() {
  stopAllHolds(); suspendFrames();
  storyIndex = 0;
  guide.showModal();
  showStory();
}
function enterGame() {
  byId("home").hidden = true;
  byId("play-screen").hidden = false;
  byId("add-purple").focus({ preventScroll: true });
  schedule();
}
byId("start-game").addEventListener("click", enterGame);
byId("home-button").addEventListener("click", () => {
  stopAllHolds(); suspendFrames();
  byId("play-screen").hidden = true;
  byId("home").hidden = false;
  byId("start-game").focus({ preventScroll: true });
});
byId("menu-guide").addEventListener("click", openGuide);
byId("help-button").addEventListener("click", openGuide);
byId("close-guide").addEventListener("click", () => guide.close());
guide.addEventListener("close", () => { stopVoice(); schedule(); });
byId("previous").addEventListener("click", () => { if (storyIndex > 0) { storyIndex--; showStory(); } });
byId("next").addEventListener("click", () => {
  if (storyIndex === story.length - 1) {
    guide.close();
    enterGame();
  } else { storyIndex++; showStory(); }
});
byId("listen").addEventListener("click", speakScene);

newRound("free");
