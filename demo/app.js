// app.js: plays a recording or the model's speech under a load, draws the predicted vocal tract and the gestural score.
import { Anatomy, LA_CLOSED, onJaw } from './tract.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const FAKE = new URLSearchParams(location.search).has('fakeclock');   // local testing only
async function getJSON(u) { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.json(); }

const ORGAN = ['LIPS', 'TT', 'TBODY', 'JAW', 'VEL', 'GLO'];
const ORGAN_NAME = { LIPS: 'Lips', TT: 'Tongue tip', TBODY: 'Tongue body', JAW: 'Jaw', VEL: 'Velum', GLO: 'Glottis' };
const ORGAN_VAR = { LIPS: 'c-lips', TT: 'c-tt', TBODY: 'c-tb', JAW: 'c-jaw', VEL: 'c-vel', GLO: 'c-glo' };

// ---------------------------------------------------------------- theme
let C = {};
function readTheme() {
  const probe = document.createElement('span'); document.body.append(probe);
  const names = ['ink', 'ink2', 'ink3', 'line', 'line2', 'panel', 'soft', 'blue', 'c-lips', 'c-tt', 'c-tb', 'c-jaw', 'c-vel', 'c-glo', 'c-pitch',
    'a-skin', 'a-skin-edge', 'a-air', 'a-bone', 'a-bone-edge', 'a-tongue', 'a-tongue-edge', 'a-lip', 'a-soft', 'a-soft-edge', 'a-tooth', 'a-tooth-edge'];
  // light-dark() values resolve only through a used colour, so read each through a probe element
  C = Object.fromEntries(names.map((n) => { probe.style.color = `var(--${n})`; return [n, getComputedStyle(probe).color || '#888']; }));
  probe.remove();
}
readTheme();

// ---------------------------------------------------------------- data
const manifest = await getJSON('data/manifest.json');
const anat = await getJSON('data/anatomy.json');
const A = new Anatomy(anat.mean_cm, anat.palate_cm.flat(), anat.LA_CLOSED || LA_CLOSED);
const clipCache = new Map();
function getClip(id) {
  if (!clipCache.has(id)) {
    const clip = getJSON(manifest.clips.find((c) => c.id === id).file);
    clipCache.set(id, clip); clip.catch(() => clipCache.delete(id));
  }
  return clipCache.get(id);
}

// ---------------------------------------------------------------- audio: one clock, variants switched in place
async function fetchAudio(url) {
  async function bytes(path, options) {
    const response = await fetch(path, options);
    if (!response.ok) { const error = new Error(`Audio request failed (${response.status})`); error.status = response.status; throw error; }
    return response.arrayBuffer();
  }
  try { return await bytes(url); }
  catch (error) {
    if (error.status && error.status < 500 && ![408, 429].includes(error.status)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 250));
    const retry = new URL(url, document.baseURI); retry.searchParams.set('audio-retry', '1');
    return bytes(retry, { cache: 'reload' });
  }
}
class Player {
  constructor() { this.ctx = null; this.buf = new Map(); this.raw = new Map(); this.src = null; this.gain = null; this.url = null; this.t0 = 0; this.off = 0; this.playing = false; this.starting = false; this.revision = 0; this.dur = 0; this.onstart = null; this.onend = null; }
  ensure() {
    if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }
  prefetch(url) {
    if (!url || this.raw.has(url)) return;
    const bytes = fetchAudio(url); this.raw.set(url, bytes);
    bytes.catch(() => this.raw.delete(url));
  }
  async buffer(url) {
    if (!this.buf.has(url)) {
      this.prefetch(url);
      const decoded = this.raw.get(url).then((a) => new Promise((res, rej) => this.ctx.decodeAudioData(a.slice(0), res, rej)));
      this.buf.set(url, decoded);
      decoded.catch(() => { this.buf.delete(url); this.raw.delete(url); });
    }
    return this.buf.get(url);
  }
  time() { if (FAKE && this.playing) return clamp((performance.now() / 1000) - this.f0, 0, this.dur); return this.playing ? clamp(this.ctx.currentTime - this.t0, 0, this.dur) : this.off; }
  async play(url, from = this.off) {
    const revision = ++this.revision;
    this.starting = true; this.ensure();
    let b;
    try { b = await this.buffer(url); }
    catch (error) { if (revision !== this.revision) return false; this.starting = false; throw error; }
    if (revision !== this.revision) return false;
    this.starting = false; const ctx = this.ctx;
    if (from == null) from = this.time();
    this.stopSrc();
    const g = ctx.createGain(), s = ctx.createBufferSource(); s.buffer = b; s.connect(g); g.connect(ctx.destination);
    const now = ctx.currentTime + 0.03, at = clamp(from, 0, Math.max(b.duration - 0.05, 0));
    g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(1, now + 0.03);
    s.start(now, at); this.src = s; this.gain = g; this.url = url; this.t0 = now - at; this.f0 = performance.now() / 1000 - at; this.dur = b.duration; this.playing = true;
    s.onended = () => { if (this.src === s) { this.playing = false; this.off = 0; this.src = null; this.onend && this.onend(); } };
    this.onstart?.();
    return true;
  }
  pause() { ++this.revision; this.starting = false; if (!this.playing) return; this.off = this.time(); this.stopSrc(); this.playing = false; }
  stopSrc() {
    if (!this.src) return; const s = this.src, g = this.gain, now = this.ctx.currentTime; this.src = null;
    g.gain.cancelScheduledValues(now); g.gain.setValueAtTime(g.gain.value, now); g.gain.linearRampToValueAtTime(0, now + 0.03); s.onended = null; s.stop(now + 0.04);
  }
  async swap(url) {
    this.requestedUrl = url;
    if (this.starting || (this.playing && url !== this.url)) { await this.play(url, null); }
    else this.url = url;
  }
  seek(t) {
    if (this.playing || this.starting) this.play(this.requestedUrl || this.url, t).catch(() => this.onfail?.());
    else this.off = t;
  }
}
const player = new Player();

// ---------------------------------------------------------------- state, clips, UI
const S = { kind: 'speech', clip: null, load: null, reflex: true, t: 0, ema: null };
const SHELF = {
  weight: { name: 'Weight', title: 'A weight hanging from the chin', icon: '<circle cx="24" cy="10.5" r="4.2" fill="none" stroke="#8fa0ad" stroke-width="2.6"/><path d="M16.5 15.5h15l5.2 21.3q.9 4.7-3.6 4.7H14.9q-4.5 0-3.6-4.7z" fill="#5a6b78" stroke="#38464f" stroke-width="1.6" stroke-linejoin="round"/><path d="M18 21h12" stroke="#c2d0da" stroke-width="2" stroke-linecap="round" opacity=".7"/>' },
  pen: { name: 'Pen', title: 'A pen held between the teeth', icon: '<g transform="rotate(-118 24 24)"><rect x="20" y="5" width="8" height="28" rx="1.5" fill="#f2a93b" stroke="#8a560c" stroke-width="1.6"/><path d="M20 33h8l-4 9z" fill="#f3dfc0" stroke="#8a560c" stroke-width="1.6" stroke-linejoin="round"/><path d="M22.6 38.9h2.8L24 42z" fill="#3a2a12"/><rect x="20" y="5" width="8" height="5" rx="1.5" fill="#e2574c" stroke="#8a560c" stroke-width="1.6"/></g>' },
  band: { name: 'Band', title: 'A rubber band from the lower lip to the chin', icon: '<ellipse cx="24" cy="24" rx="15" ry="10.5" fill="none" stroke="#8c2a24" stroke-width="6" transform="rotate(-18 24 24)"/><ellipse cx="24" cy="24" rx="15" ry="10.5" fill="none" stroke="#e2574c" stroke-width="3.2" transform="rotate(-18 24 24)"/>' },
  gum: { name: 'Gum', title: 'Gum on the tongue', icon: '<path d="M9.5 31c-.9-7.6 4.2-13.3 10.7-12.3 2.7-4.7 9.9-4.6 12.5.3 5.6-.3 9.3 5.4 8 12z" fill="#c9f0dc" stroke="#4f9a78" stroke-width="1.7" stroke-linejoin="round"/><path d="M17 26.5q2.5-2.8 5.5-1.5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/><path d="M13 35.5h23" stroke="#4f9a78" stroke-width="1.7" stroke-linecap="round"/>' },
  hand: { name: 'Hand', title: 'A hand pushing the chin up', icon: '<path d="M8 27.5c0-2.2 1.8-4 4-4h17.5c2 0 3.5 1.4 3.5 3.2 0 1.9-1.5 3.3-3.5 3.3H26l11.2.1c2 0 3.3 1.3 3.3 3 0 1.8-1.3 3-3.3 3l-2.7.1c1.7.2 2.8 1.3 2.8 2.8 0 1.7-1.3 2.8-3.2 2.8H17.5C12 41.8 8 37.9 8 32.5z" fill="#c3d0d9" stroke="#51626e" stroke-width="1.7" stroke-linejoin="round"/><path d="M22 18V7.5M17.2 12.3 22 7.5l4.8 4.8" fill="none" stroke="#51626e" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>' },
};
const shelf = $('#shelf');
for (const [k, v] of Object.entries(SHELF)) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'tok'; b.dataset.load = k; b.title = v.title; b.setAttribute('aria-pressed', 'false');
  b.innerHTML = `<span class="disc"><svg viewBox="0 0 48 48" aria-hidden="true">${v.icon}</svg></span>${v.name}`;
  b.onclick = () => setLoad(S.load === k ? null : k); shelf.appendChild(b);
}
$('#reflex').onclick = () => { S.reflex = !S.reflex; $('#reflex').setAttribute('aria-checked', String(S.reflex)); applyVariant(); };

function variant() {   // the original recording; with a load, our voice under that load
  const c = S.clip; if (!c) return null;
  if (S.load && c.loads && c.loads[S.load]) { const v = c.loads[S.load][S.reflex ? 'on' : 'off']; return { url: v.audio, ema: v.ema, v }; }
  return { url: c.audio.orig, ema: c.ema };
}
let variantRevision = 0;
async function applyVariant() {
  const revision = ++variantRevision;
  const v = variant(); if (!v) return;
  player.prefetch(v.url);
  try { await player.swap(v.url); }
  catch { if (revision === variantRevision) $('#playcap').textContent = 'Audio could not load. Press play to retry.'; return; }
  if (revision !== variantRevision) return;
  S.ema = v.ema;
  renderScoreStatic(); updateCaptions(); needDraw = true;
}
function setLoad(k) {
  if (S.kind !== 'speech') return;
  S.load = k;
  if (k && S.clip.loads?.[k]) { player.prefetch(S.clip.loads[k].on.audio); player.prefetch(S.clip.loads[k].off.audio); }
  for (const button of shelf.children) button.setAttribute('aria-pressed', String(button.dataset.load === k));
  const tag = $('#loadtag'); tag.hidden = !k; if (k) tag.textContent = SHELF[k].title;
  applyVariant();
}
function updateCaptions() {
  const c = S.clip; if (!c) return;
  const loaded = c.kind === 'speech' && S.load && c.loads?.[S.load];
  $('#voicecap').textContent = loaded ? `Our synthesis · controller ${S.reflex ? 'on' : 'off'}` : c.kind === 'song' ? 'Original singing' : 'Original recording';
  $('#reflex').disabled = !loaded;
  const heard = $('#heard');
  if (loaded) {
    const result = loaded[S.reflex ? 'on' : 'off'];
    heard.textContent = 'A speech recognizer heard ';
    const quote = document.createElement('q'); quote.textContent = result.hyp || '…'; heard.append(quote);
  } else heard.textContent = 'Choose a load to hear our synthesized voice.';
}
function renderClipList() {
  const select = $('#clips'), clips = manifest.clips.filter((c) => c.kind === S.kind);
  const index = clips.findIndex((c) => c.id === S.clip.id);
  select.replaceChildren(...clips.map((c, i) => new Option(c.title, c.id, false, i === index)));
  $('#clip-no').textContent = `${S.kind === 'speech' ? 'Sentence' : 'Song'} ${index + 1} of ${clips.length}`;
}
$('#clips').onchange = (e) => loadClip(e.target.value);
function setKind(k) {
  S.kind = k;
  $('#t-speech').setAttribute('aria-pressed', String(k === 'speech'));
  $('#t-song').setAttribute('aria-pressed', String(k === 'song'));
  $('#loadcard').hidden = k !== 'speech';
  for (const b of shelf.children) b.disabled = k !== 'speech';
  const first = manifest.clips.find((c) => c.kind === k);
  if (first) loadClip(first.id);
}
$('#t-speech').onclick = () => setKind('speech');
$('#t-song').onclick = () => setKind('song');

let loadSeq = 0, lastWord = -1;
async function loadClip(id) {
  const seq = ++loadSeq; const was = player.playing || player.starting; player.pause(); player.off = 0;
  ++variantRevision; setPlayIcon(false);
  $('#play').disabled = true; $('#scrub').disabled = true;
  let c;
  try { c = await getClip(id); }
  catch { if (seq === loadSeq) $('#playcap').textContent = 'Recording unavailable. Choose another clip.'; return; }
  if (seq !== loadSeq) return;
  S.clip = c; S.t = 0;
  if (c.kind !== 'speech') { S.load = null; $('#loadtag').hidden = true; for (const b of shelf.children) b.setAttribute('aria-pressed', 'false'); }
  renderClipList();
  const say = $('#say'); say.innerHTML = '';
  if (c.words && c.words.length) for (const [w, t0, t1] of c.words) { const s = document.createElement('span'); s.className = 'w2'; s.textContent = w; s.dataset.t0 = t0; s.dataset.t1 = t1; say.append(s, ' '); }
  else say.textContent = c.text;
  $('#who').textContent = c.speaker || '';
  const scrub = $('#scrub'); scrub.max = c.dur.toFixed(3); scrub.value = '0';
  lastWord = -1;
  await applyVariant(); if (seq !== loadSeq) return;
  $('#play').disabled = false; $('#scrub').disabled = false; $('#playcap').textContent = '';
  $('#scoremeta').textContent = `${c.gestures.length} gestures · ${c.dur.toFixed(2)} s`;
  if (was) play();
}

const ICON = { play: 'M7 4.5v15l13-7.5z', pause: 'M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z' };
function setPlayIcon(p) { $('#play-icon').setAttribute('d', p ? ICON.pause : ICON.play); $('#play').setAttribute('aria-label', p ? 'Pause' : 'Play'); }
async function play() {
  const v = variant(); if (!v) return;
  try { await player.play(v.url, player.off); }
  catch { player.onfail(); }
}
player.onstart = () => { setPlayIcon(true); $('#playcap').textContent = ''; };
player.onfail = () => { setPlayIcon(player.playing); $('#playcap').textContent = 'Audio could not load. Press play to retry.'; };
player.onend = () => { setPlayIcon(false); needDraw = true; };
const scrubber = $('#scrub');
scrubber.addEventListener('input', () => { player.seek(Number(scrubber.value)); needDraw = true; });
$('#play').onclick = () => { if (player.playing || player.starting) { player.pause(); setPlayIcon(false); } else play(); };
addEventListener('keydown', (e) => { if (e.code === 'Space' && !/INPUT|TEXTAREA|BUTTON|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); $('#play').click(); } });

// ---------------------------------------------------------------- posture at time t
const z = new Float64Array(12);
function postureAt(t) {
  const c = S.clip, E = S.ema; if (!c || !E) return null;
  const f = clamp(t * c.fps, 0, c.T - 1), i = Math.floor(f), j = Math.min(i + 1, c.T - 1), a = f - i;
  for (let k = 0; k < 12; k++) z[k] = lerp(E[k][i], E[k][j], a);
  return f;
}

// ---------------------------------------------------------------- the side view (mid-sagittal cut)
const xr = $('#xray'), fg = xr.getContext('2d');
const SENSORS = ['TD', 'TB', 'TT', 'LI', 'UL', 'LL'];
function sizeXray() { const r = xr.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2); xr.width = Math.max(1, Math.round(r.width * d)); xr.height = Math.max(1, Math.round(r.height * d)); needDraw = true; }
function arrow(x0, y0, x1, y1, color, lw) {
  const a = Math.atan2(y1 - y0, x1 - x0), h = 0.32;
  fg.strokeStyle = color; fg.fillStyle = color; fg.lineWidth = lw; fg.lineCap = 'round';
  fg.beginPath(); fg.moveTo(x0, y0); fg.lineTo(x1 - h * 0.6 * Math.cos(a), y1 - h * 0.6 * Math.sin(a)); fg.stroke();
  fg.beginPath(); fg.moveTo(x1, y1); fg.lineTo(x1 - h * Math.cos(a - 0.45), y1 - h * Math.sin(a - 0.45)); fg.lineTo(x1 - h * Math.cos(a + 0.45), y1 - h * Math.sin(a + 0.45)); fg.closePath(); fg.fill();
}
function drawFlat(P) {
  const W = xr.width, H = xr.height, x0 = -10.3, x1 = 3.4, y0 = -8.9, y1 = 4.9, s = Math.min(W / (x1 - x0), H / (y1 - y0)) * 0.96;
  const ox = (W - s * (x1 - x0)) / 2, oy = (H - s * (y1 - y0)) / 2;
  fg.setTransform(1, 0, 0, 1, 0, 0); fg.fillStyle = C['a-air']; fg.fillRect(0, 0, W, H);
  fg.setTransform(s, 0, 0, -s, ox - x0 * s, oy + y1 * s);
  const poly = (pts, fc, ec, lw = 0.04) => { fg.beginPath(); fg.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) fg.lineTo(pts[i], pts[i + 1]); fg.closePath(); if (fc) { fg.fillStyle = fc; fg.fill(); } if (ec) { fg.strokeStyle = ec; fg.lineWidth = lw; fg.stroke(); } };
  const line = (pts, ec, lw = 0.04) => { fg.beginPath(); fg.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) fg.lineTo(pts[i], pts[i + 1]); fg.strokeStyle = ec; fg.lineWidth = lw; fg.stroke(); };
  poly(P.skin, C['a-skin']); poly(A.nasal, C['a-air']); poly(P.pharynx, C['a-air']); poly(P.oral, C['a-air']);
  for (const v of A.verts) poly(v, C['a-bone'], C['a-bone-edge'], 0.025);
  poly(A.bone, C['a-bone'], C['a-bone-edge']); poly(A.velum, C['a-soft'], C['a-soft-edge']); poly(P.sym, C['a-bone'], C['a-bone-edge']);
  poly(P.tongue.body, C['a-tongue'], C['a-tongue-edge']); poly(A.epi, C['a-soft'], C['a-soft-edge'], 0.03); poly(P.hy, C['a-bone'], C['a-bone-edge'], 0.03);
  poly(A.ui, C['a-tooth'], C['a-tooth-edge'], 0.03); poly(P.li, C['a-tooth'], C['a-tooth-edge'], 0.03);
  poly(P.ulip, C['a-lip']); poly(P.llip, C['a-lip']);
  line(P.profUp, C['a-skin-edge']); line(P.profLo, C['a-skin-edge']); line(A.pw, C['a-skin-edge']);
  // the load, where it acts
  const chin = onJaw(P.J, 0.35, -4.95);
  if (S.load === 'gum') { fg.fillStyle = '#7fd3a6'; fg.strokeStyle = '#4f9a78'; fg.lineWidth = 0.03; fg.beginPath(); fg.ellipse(P.S.TB[0], P.S.TB[1] + 0.3, 0.55, 0.26, 0, 0, Math.PI * 2); fg.fill(); fg.stroke(); }
  if (S.load === 'pen') { fg.fillStyle = '#f2a93b'; fg.strokeStyle = '#8a560c'; fg.lineWidth = 0.04; fg.beginPath(); fg.arc(-0.55, (P.el + P.eu) / 2 - 0.25, 0.4, 0, Math.PI * 2); fg.fill(); fg.stroke(); }
  if (S.load === 'weight') { arrow(chin[0], chin[1] - 0.2, chin[0], chin[1] - 1.45, '#5a6b78', 0.08); fg.fillStyle = '#5a6b78'; fg.fillRect(chin[0] - 0.4, chin[1] - 2.25, 0.8, 0.65); }
  if (S.load === 'hand') arrow(chin[0] + 0.1, chin[1] - 1.7, chin[0] + 0.1, chin[1] - 0.25, '#51626e', 0.08);
  if (S.load === 'band') { const ll = P.S.LL; fg.strokeStyle = '#e2574c'; fg.lineWidth = 0.09; fg.lineCap = 'round'; fg.beginPath(); fg.moveTo(ll[0] + 0.25, ll[1]); fg.quadraticCurveTo(chin[0] + 0.9, (ll[1] + chin[1]) / 2, chin[0] + 0.2, chin[1]); fg.stroke(); }
  const col = { TD: C['c-tb'], TB: C['c-tb'], TT: C['c-tt'], LI: C['c-jaw'], UL: C['c-lips'], LL: C['c-lips'] };
  for (const k of SENSORS) { const p = P.S[k]; fg.beginPath(); fg.arc(p[0], p[1], 0.15, 0, Math.PI * 2); fg.fillStyle = col[k]; fg.fill(); fg.lineWidth = 0.045; fg.strokeStyle = '#ffffff'; fg.stroke(); }
}

// ---------------------------------------------------------------- the gestural score
const sc = $('#score'), sg = sc.getContext('2d'), tip = $('#tip');
let SL = null;
function scoreRows(c) {
  const rows = ORGAN.map((o) => ({ id: o, name: ORGAN_NAME[o], color: C[ORGAN_VAR[o]] }));
  if (c.kind === 'song') rows.push({ id: 'F0', name: 'Melody (f0)', color: C['c-pitch'] });
  return rows;
}
function seriesOf(E, c) {   // traces in mm: lip opening, tongue tip height, tongue body height, jaw height
  const n = c.T, LA = new Float32Array(n), TTY = new Float32Array(n), TBY = new Float32Array(n), JAW = new Float32Array(n);
  for (let i = 0; i < n; i++) { LA[i] = (E[9][i] - E[11][i]) * 10; TTY[i] = E[5][i] * 10; TBY[i] = E[3][i] * 10; JAW[i] = E[7][i] * 10; }
  return { LIPS: LA, TT: TTY, TBODY: TBY, JAW };
}
const monoFont = "ui-monospace, Menlo, monospace";
function renderScoreStatic() {
  const c = S.clip; if (!c || !S.ema) return;
  const box = $('#scorebox'), dpr = Math.min(devicePixelRatio || 1, 2), W = Math.max(box.clientWidth, 560), H = 300;
  sc.width = Math.round(W * dpr); sc.height = Math.round(H * dpr); sc.style.width = W + 'px';
  const off = document.createElement('canvas'); off.width = sc.width; off.height = sc.height; const g = off.getContext('2d'); g.scale(dpr, dpr);
  const rows = scoreRows(c), gut = 104, top = 26, bot = 20, rh = (H - top - bot) / rows.length, dur = c.T / c.fps, xw = W - gut - 10, span = dur;
  const X = (t) => gut + (t / span) * xw;
  g.font = '500 12px Inter, sans-serif'; g.textBaseline = 'middle';
  rows.forEach((r, k) => {
    const y = top + k * rh;
    g.fillStyle = k % 2 ? C.panel : C.soft; g.fillRect(gut, y, xw, rh);
    g.fillStyle = r.color; g.fillRect(6, y + rh / 2 - 4, 8, 8);
    g.fillStyle = C.ink2; g.fillText(r.name, 20, y + rh / 2);
  });
  const rowIx = Object.fromEntries(rows.map((r, k) => [r.id, k]));
  const boxes = [];
  for (const [ph, org, on, offF, deg] of c.gestures) {
    const k = rowIx[org]; if (k == null) continue;
    const t0 = Math.max(on, 0) / c.fps, t1 = Math.max(offF, on + 1) / c.fps, x0 = X(t0), x1 = Math.max(X(t1), x0 + 2), y = top + k * rh + 3, h = rh - 6;
    g.globalAlpha = 0.16 + 0.6 * clamp(deg, 0, 1); g.fillStyle = rows[k].color; roundRect(g, x0, y, x1 - x0, h, 3); g.fill();
    g.globalAlpha = 0.9; g.strokeStyle = rows[k].color; g.lineWidth = 1; roundRect(g, x0 + 0.5, y + 0.5, x1 - x0 - 1, h - 1, 3); g.stroke(); g.globalAlpha = 1;
    if (x1 - x0 > 18) { g.fillStyle = deg > 0.55 ? '#ffffff' : C.ink; g.font = `500 11px ${monoFont}`; g.fillText(ph, x0 + 3, y + h / 2); }
    boxes.push({ x0, x1, y, h, ph, org, t0, t1, deg });
  }
  const cur = seriesOf(S.ema, c), base = S.load ? seriesOf(c.ema, c) : null;
  const trace = (arr, k, color, dash, lw, lo, hi) => {
    const y0 = top + k * rh + 4, hh = rh - 8; g.beginPath();
    for (let i = 0; i < c.T; i++) { const x = X(i / c.fps), y = y0 + hh - ((arr[i] - lo) / (hi - lo || 1)) * hh; i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.setLineDash(dash || []); g.strokeStyle = color; g.lineWidth = lw; g.stroke(); g.setLineDash([]);
  };
  for (const id of ['LIPS', 'TT', 'TBODY', 'JAW']) {
    const k = rowIx[id]; let lo = Infinity, hi = -Infinity;
    for (const a of [cur[id], base && base[id]]) if (a) for (const v of a) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    if (base) trace(base[id], k, C.ink3, [3, 3], 1.1, lo, hi);
    trace(cur[id], k, C.ink, null, 1.4, lo, hi);
  }
  if (rowIx.F0 != null && c.f0) {
    const k = rowIx.F0, y0 = top + k * rh + 4, hh = rh - 8, f = c.f0.filter((v) => v > 0), lo = Math.log(Math.min(...f) * 0.9), hi = Math.log(Math.max(...f) * 1.1);
    g.strokeStyle = C['c-pitch']; g.lineWidth = 1.6; g.beginPath(); let pen = false;
    c.f0.forEach((v, i) => { if (v <= 0) { pen = false; return; } const x = X(i / c.fps), y = y0 + hh - ((Math.log(v) - lo) / (hi - lo)) * hh; pen ? g.lineTo(x, y) : g.moveTo(x, y); pen = true; });
    g.stroke();
  }
  if (c.words) c.words.forEach(([w, t0, t1], i) => {
    const x0 = X(t0), x1 = X(t1); g.fillStyle = i % 2 ? C.soft : C.line2; g.fillRect(x0, 3, Math.max(x1 - x0 - 1, 1), top - 7);
    g.fillStyle = C.ink2; g.font = '500 12px Inter, sans-serif'; g.save(); g.beginPath(); g.rect(x0, 0, x1 - x0, top); g.clip(); g.fillText(w, x0 + 3, (top - 4) / 2 + 1); g.restore();
  });
  g.fillStyle = C.ink3; g.font = `500 11px ${monoFont}`; g.textBaseline = 'alphabetic';
  const step = dur > 8 ? 1 : 0.5;
  for (let t = 0; t <= dur + 1e-6; t += step) { const x = X(t); g.fillRect(x, H - bot, 1, 4); g.fillText(`${t.toFixed(step < 1 ? 1 : 0)}s`, x + 2, H - 5); }
  SL = { off, W, H, X, gut, xw, top, rh, dur, span, boxes, dpr };
  drawScore(player.time());
}
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function drawScore(t) {
  if (!SL) return;
  sg.setTransform(1, 0, 0, 1, 0, 0); sg.clearRect(0, 0, sc.width, sc.height); sg.drawImage(SL.off, 0, 0);
  sg.setTransform(SL.dpr, 0, 0, SL.dpr, 0, 0);
  const x = SL.X(clamp(t, 0, SL.dur));
  sg.fillStyle = C.blue; sg.fillRect(x - 1, 0, 2, SL.H - 18);
  sg.beginPath(); sg.moveTo(x - 5, 0); sg.lineTo(x + 5, 0); sg.lineTo(x, 6); sg.closePath(); sg.fill();
}
function scoreT(ev) { const r = sc.getBoundingClientRect(); const x = ev.clientX - r.left; return { x, y: ev.clientY - r.top, t: clamp((x - SL.gut) / SL.xw * SL.span, 0, SL.dur) }; }
let scrubbing = false;
sc.addEventListener('pointerdown', (e) => { if (!SL) return; scrubbing = true; sc.setPointerCapture(e.pointerId); const { t } = scoreT(e); player.seek(t); S.t = t; needDraw = true; });
sc.addEventListener('pointermove', (e) => {
  if (!SL) return; const { x, y, t } = scoreT(e);
  if (scrubbing) { player.seek(t); S.t = t; needDraw = true; }
  const b = SL.boxes.find((q) => x >= q.x0 && x <= q.x1 && y >= q.y && y <= q.y + q.h);
  if (b) {
    tip.hidden = false; tip.textContent = `${ORGAN_NAME[b.org]} · ${b.ph} · degree ${b.deg.toFixed(2)} · ${b.t0.toFixed(2)}–${b.t1.toFixed(2)} s`;
    const bx = $('#scorebox').getBoundingClientRect(); tip.style.left = Math.min(x + 12, bx.width - 260) + 'px'; tip.style.top = (y + 14) + 'px';
  } else tip.hidden = true;
});
sc.addEventListener('pointerup', () => { scrubbing = false; });
sc.addEventListener('pointerleave', () => { tip.hidden = true; });

// ---------------------------------------------------------------- main loop
let needDraw = true, lastT = -1;
function frame() {
  requestAnimationFrame(frame);
  const t = player.time(); S.t = t;
  if (!needDraw && t === lastT) return;
  needDraw = false; lastT = t;
  if (postureAt(t) != null) {
    drawFlat(A.pose(z));
    const ws = $('#say').children;
    let cw = -1; for (let i = 0; i < ws.length; i++) { const s = ws[i]; if (t >= +s.dataset.t0 && t < +s.dataset.t1) cw = i; }
    if (cw !== lastWord) { for (let i = 0; i < ws.length; i++) { ws[i].classList.toggle('now', i === cw); ws[i].classList.toggle('done', player.playing && i < cw); } lastWord = cw; }
  }
  if (S.clip) { $('#time').textContent = `${t.toFixed(1)} / ${S.clip.dur.toFixed(1)} s`; scrubber.value = t; }
  drawScore(t);
}
new ResizeObserver(sizeXray).observe(xr);
new ResizeObserver(() => renderScoreStatic()).observe($('#scorebox'));
const reTheme = () => { readTheme(); renderScoreStatic(); needDraw = true; };
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', reTheme);
new MutationObserver(reTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

sizeXray();
setKind('speech');
requestAnimationFrame(frame);
window.__ready = true;
