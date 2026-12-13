// neomosh app: user interface (plan §11). Camera, focus, and layout code are from neocamera v1.5.0.
/* global VERSION, WORKER_SRC */

import { remuxOriginal } from '../mux/remux.js';
import { upscaleConfig, upscaleExport } from './upscale.js';
import { selfTest, timelineCheck } from './selftest.js';
import { sessionSize, fileStamp, formatTime } from './geometry.js';
import { Store } from './store.js';
import { Recorder, ST, prepareKernels } from './recorder.js';
import { DEFAULT_SETTINGS, checkSettings } from '../codec/encoder.js';
import { Player } from './player.js';

const $ = (id) => document.getElementById(id);
const el = {
  body: document.body,
  stage: $('stage'), frame: $('frame'), preview: $('preview'), mosh: $('mosh'), overlay: $('overlay'),
  fileVideo: $('fileVideo'), fileInput: $('fileInput'), fileScrub: $('fileScrub'), fileTime: $('fileTime'),
  importBtn: $('importBtn'), fileClose: $('fileClose'), modes: $('modes'), gateFile: $('gateFile'),
  toast: $('toast'), timer: $('timer'), clipLbl: $('clipLbl'), shutter: $('shutter'), flip: $('flip'),
  thumbBtn: $('thumbBtn'), thumbImg: $('thumbImg'), slider: $('opacity'), pct: $('pct'),
  orientBtn: $('orientBtn'), ratios: [...document.querySelectorAll('.ratio')],
  focusBox: $('focusBox'), expoSun: $('expoSun'),
  lensBar: $('lensBar'), zoomChip: $('zoomChip'),
  menuBtn: $('menuBtn'), exportBtn: $('exportBtn'), dropBadge: $('dropBadge'), dropN: $('dropN'),
  gate: $('gate'), gateTitle: $('gateTitle'), gateText: $('gateText'), gateBtn: $('gateBtn'), gateNew: $('gateNew'),
  player: $('player'), playBtn: $('playBtn'), scrub: $('scrub'), playTime: $('playTime'), cards: $('cards'),
  newVideo: $('newVideo'), confirmTitle: $('confirmTitle'), confirmText: $('confirmText'),
  confirmYes: $('confirmYes'), confirmNo: $('confirmNo'),
  sheetBack: $('sheetBack'), info: $('info'), infoMethod: $('infoMethod'), infoDrops: $('infoDrops'), infoWarn: $('infoWarn'), lockHint: $('lockHint'), fpsHint: $('fpsHint'), storageInfo: $('storageInfo'),
  qp: $('qp'), qpVal: $('qpVal'), skipBias: $('skipBias'), skipVal: $('skipVal'), encReset: $('encReset'),
  bloomBtn: $('bloomBtn'),
  debugGroup: $('debugGroup'), selfTest: $('selfTest'), selfTestOut: $('selfTestOut'),
  expMode: $('expMode'), expScale: $('expScale'), upRow: $('upRow'), upLbl: $('upLbl'),
  cutList: $('cutList'), allCuts: $('allCuts'), progress: $('progress').firstElementChild, exportMsg: $('exportMsg'),
  exportGo: $('exportGo'), exportCancel: $('exportCancel'), exportShare: $('exportShare'), exportDownload: $('exportDownload'),
};

// Debug options in the address: #debug (the self-test), capture=yuv|bitmap|draw (the crop way of the
// capture worker, D22), gpu=0 (the live view by bitmaps, as before D31), ipcm=1 (I_PCM I-frames, as
// before D33). Example: #debug&capture=yuv&gpu=0
const HASH = new URLSearchParams(location.hash.slice(1));

// D30: compile the WebAssembly module now, once for all workers (it does not block the page).
prepareKernels();

// Display and session preferences. Kept in localStorage (a per-viewer convenience only).
const PREF_KEY = 'neomosh.prefs';
const S = {
  source: 'camera', // or 'file' (plan §11.5)
  fileUrl: '',
  file: null, // the File of the file source (D25)
  facing: 'environment',
  lenses: [], // D28: the rear cameras: [{ id, name }]
  lensId: null, // the rear camera in use (null: the one that facingMode gives)
  aspect: '4:3',
  orient: 'auto', // auto, v, or h
  size: 480,
  fps: 30,
  preview: true,
  mirrorFront: true,
  theme: 'default', // D26: default, os, contrast, night
  enc: { ...DEFAULT_SETTINGS }, // the encoder settings for the next video (plan §7.2)
  stream: null,
  hasVideo: false,
  multiCam: true,
  expoCap: null,
  expoVal: 0,
  locked: false,
  focusActive: false,
  focusTimers: [],
};
try {
  Object.assign(S, JSON.parse(localStorage.getItem(PREF_KEY) || '{}'));
} catch {
  /* no stored preferences */
}
// D26: the UI theme (colours only), on <html> so that the whole page uses it.
const THEMES = ['default', 'os', 'contrast', 'night'];
function applyTheme() {
  if (!THEMES.includes(S.theme)) S.theme = 'default';
  document.documentElement.dataset.theme = S.theme;
}
applyTheme();

function savePrefs() {
  try {
    const { aspect, size, fps, preview, mirrorFront, enc, theme } = S;
    localStorage.setItem(PREF_KEY, JSON.stringify({ aspect, size, fps, preview, mirrorFront, enc, theme }));
  } catch {
    /* storage not available */
  }
}

try {
  S.enc = checkSettings(S.enc);
} catch {
  S.enc = { ...DEFAULT_SETTINGS }; // stored values from another version
}

// D17: the encoder speed of this device, in ms for each megapixel (measured at each pause).
// D17: the measured speed, in ms for each megapixel: { enc, cap }. enc: the encoder worker (with the
// capture on the page path). cap: the capture worker. A capture probe for the selected size is used
// before this cap value (it is the time of the way that is in use).
const SPEED_KEY = 'neomosh.speed2';
function loadSpeed() {
  try {
    const v = JSON.parse(localStorage.getItem(SPEED_KEY));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function saveSpeed(v) {
  try {
    localStorage.setItem(SPEED_KEY, JSON.stringify({ ...loadSpeed(), ...v }));
  } catch {
    /* storage not available */
  }
}

let store = null;
let rec = null;
let player = null;
let restoreSession = null; // a stored session for "Continue last video" (plan §11.6)

/* ---------------- helpers ---------------- */

function toast(msg, ms = 2600) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toast.id);
  toast.id = setTimeout(() => el.toast.classList.remove('show'), ms);
}

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const videoTrack = () => (S.stream ? S.stream.getVideoTracks()[0] || null : null);
const state = () => (rec ? rec.state : 'gate');
const sessionLocked = () => !!(rec && rec.hasFrames);
// D8: the front camera is mirrored as displayed, and encoded the same way. A file is never mirrored.
const mirrored = () => S.source === 'camera' && S.facing === 'user' && S.mirrorFront;
const activeVideo = () => (S.source === 'file' ? el.fileVideo : el.preview);
const sourceReady = () => (S.source === 'file'
  ? !!S.fileUrl && el.fileVideo.readyState >= 2 && el.fileVideo.videoWidth > 0
  : S.hasVideo && el.preview.videoWidth > 0);

/* ---------------- frame geometry ---------------- */

function isPortrait() {
  if (S.orient === 'v') return true;
  if (S.orient === 'h') return false;
  const r = el.stage.getBoundingClientRect();
  return r.height >= r.width;
}

// The picture size: the locked session size, or the size that the next recording will use.
function pictureSize() {
  if (sessionLocked()) return { w: rec.session.w, h: rec.session.h };
  return sessionSize(S.size, S.aspect, isPortrait());
}

function layoutFrame() {
  const r = el.stage.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const { w: pw, h: ph } = pictureSize();
  const a = pw / ph;
  let w = r.width, h = w / a;
  if (h > r.height) {
    h = r.height;
    w = h * a;
  }
  el.frame.style.width = Math.round(w) + 'px';
  el.frame.style.height = Math.round(h) + 'px';
}

function setAspect(a) {
  if (sessionLocked()) return;
  S.aspect = a;
  savePrefs();
  relayout();
}

function setOrient() {
  if (sessionLocked()) return;
  S.orient = isPortrait() ? 'h' : 'v';
  relayout();
}

function updateRatioLabels() {
  const p = isPortrait();
  el.ratios.forEach((b) => {
    b.textContent = p ? b.dataset.v : b.dataset.a;
    b.classList.toggle('active', b.dataset.a === S.aspect);
  });
  el.orientBtn.textContent = p ? 'Vertical' : 'Horizontal';
}

function relayout() {
  updateRatioLabels();
  layoutFrame();
}

/* ---------------- camera ---------------- */

// lensId (D28): a rear camera by its deviceId, else the camera that facingMode gives.
function videoWanted(facing, lensId = null) {
  const size = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
  return lensId && facing === 'environment' ? { deviceId: { exact: lensId }, ...size } : { facingMode: { ideal: facing }, ...size };
}

function stopStream() {
  if (!S.stream) return;
  S.stream.getTracks().forEach((t) => t.stop());
  S.stream = null;
}

async function startStream(facing) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showGate('Not available', 'This browser does not give access to the camera. Open the page with https or localhost.', true);
    return false;
  }
  stopStream();
  try {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoWanted(facing, S.lensId), audio: false });
    } catch (e) {
      if (!S.lensId || facing !== 'environment') throw e;
      S.lensId = null; // that lens did not open: the default rear camera
      stream = await navigator.mediaDevices.getUserMedia({ video: videoWanted(facing), audio: false });
    }
    applyStream(stream, facing);
    return true;
  } catch (err) {
    const why = err && err.name === 'NotAllowedError'
      ? 'Permission was refused. Give permission to the camera, then try again.'
      : 'No camera was found.';
    showGate('No access', why, true);
    return false;
  }
}

function applyStream(stream, facing) {
  S.stream = stream;
  S.facing = facing;
  S.hasVideo = stream.getVideoTracks().length > 0;
  const tr = stream.getVideoTracks()[0];
  if (facing === 'environment' && tr && tr.getSettings) S.lensId = tr.getSettings().deviceId || S.lensId;
  clearFocus();
  el.preview.srcObject = stream;
  el.preview.classList.toggle('mirror', mirrored());
  const p = el.preview.play();
  if (p && p.catch) p.catch(() => {});
  readCapabilities();
  const t = videoTrack();
  // R-24: the camera stopped -> pause.
  if (t) t.addEventListener('ended', () => rec && S.source === 'camera' && rec.pause('The camera stopped. Recording paused.'));
  hideGate();
  refreshUI();
  countCameras();
  layoutFrame();
  setTimeout(layoutFrame, 150);
  setTimeout(scheduleProbe, 300); // the track settings are ready after a short time
}

function readCapabilities() {
  const t = videoTrack();
  S.expoCap = null;
  S.zoomCap = null;
  S.zoom = 1;
  showZoom(false);
  if (!t || !t.getCapabilities) return;
  let caps;
  try {
    caps = t.getCapabilities() || {};
  } catch {
    return;
  }
  if (caps.exposureCompensation) S.expoCap = caps.exposureCompensation;
  // D29: pinch zoom when the camera has a zoom range (for example one rear camera with all the lenses).
  if (caps.zoom && caps.zoom.max > caps.zoom.min) {
    S.zoomCap = caps.zoom;
    const st = t.getSettings ? t.getSettings() : {};
    S.zoomBase = st.zoom || Math.max(caps.zoom.min, Math.min(caps.zoom.max, 1)); // the zoom at the start: "1×"
    S.zoom = S.zoomBase;
  }
}

/* D29: zoom. The pinch scale times the zoom at the start of the pinch, within the camera range. At
   most one applyConstraints at a time (the next value waits for it). The chip shows the level while
   it is not 1×; touch it to go back. */
let zoomBusy = false, zoomNext = null, zoomTimer = 0;

function setZoom(z) {
  const c = S.zoomCap;
  if (!c) return;
  const step = c.step || 0.1;
  z = Math.max(c.min, Math.min(c.max, Math.round(z / step) * step));
  if (Math.abs(z - S.zoom) < step / 2) return;
  S.zoom = z;
  showZoom(true);
  zoomNext = z;
  if (!zoomBusy) applyZoom();
}

function applyZoom() {
  const t = videoTrack();
  if (zoomNext === null || !t) return;
  const z = zoomNext;
  zoomNext = null;
  zoomBusy = true;
  t.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {}).finally(() => {
    zoomBusy = false;
    applyZoom();
  });
}

// pinching: show the level now; else only when it is not 1×.
function showZoom(pinching) {
  const off = !S.zoomCap || S.source !== 'camera';
  const level = S.zoomCap ? S.zoom / (S.zoomBase || 1) : 1;
  el.zoomChip.textContent = `${level < 9.95 ? level.toFixed(1) : level.toFixed(0)}×`;
  clearTimeout(zoomTimer);
  zoomTimer = 0;
  if (off) {
    el.zoomChip.hidden = true;
    return;
  }
  const away = Math.abs(level - 1) > 0.04;
  el.zoomChip.hidden = !(pinching || away);
  if (pinching && !away) zoomTimer = setTimeout(() => (el.zoomChip.hidden = true), 1200);
}

el.zoomChip.addEventListener('click', () => {
  if (S.zoomCap) setZoom(S.zoomBase);
});

function countCameras() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  navigator.mediaDevices.enumerateDevices().then((list) => {
    const cams = list.filter((d) => d.kind === 'videoinput');
    S.multiCam = cams.length > 1;
    S.lenses = rearLenses(cams);
    refreshUI();
  }).catch(() => {});
}

/* D28: the rear cameras. The labels come after the camera permission. iPhone labels name the lens
   ("Back Ultra Wide Camera", "Back Camera", "Back Telephoto Camera"); its virtual "Dual" and "Triple"
   cameras are left out. Android labels ("camera2 2, facing back") do not name the lens: numbers. */
function rearLenses(cams) {
  const back = cams.filter((d) => /back|rear|environment/i.test(d.label) && !/dual|triple/i.test(d.label));
  if (back.length < 2) return [];
  const kind = (l) => (/ultra ?wide/i.test(l) ? 0 : /tele/i.test(l) ? 2 : /wide|back camera$/i.test(l) ? 1 : -1);
  if (back.every((d) => kind(d.label) >= 0)) {
    return back.map((d) => ({ id: d.deviceId, k: kind(d.label) })).sort((a, b) => a.k - b.k)
      .map((d) => ({ id: d.id, name: ['0.5×', '1×', 'Tele'][d.k] }));
  }
  return back.map((d, i) => ({ id: d.deviceId, name: String(i + 1) }));
}

function renderLenses() {
  const st = state();
  const show = S.source === 'camera' && S.facing === 'environment' && S.lenses.length > 1 && (st === ST.IDLE || st === ST.PAUSED);
  el.lensBar.hidden = !show;
  if (!show) return;
  const key = S.lenses.map((l) => l.id + l.name).join() + '|' + S.lensId;
  if (el.lensBar.dataset.key === key) return;
  el.lensBar.dataset.key = key;
  el.lensBar.textContent = '';
  for (const l of S.lenses) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = l.name;
    b.setAttribute('aria-label', `Rear camera ${l.name}`);
    b.classList.toggle('active', l.id === S.lensId);
    b.addEventListener('click', () => selectLens(l.id));
    el.lensBar.appendChild(b);
  }
}

// A lens change is a camera change: only while IDLE or PAUSED (as the camera switch).
function selectLens(id) {
  const st = state();
  if (!S.hasVideo || id === S.lensId || (st !== ST.IDLE && st !== ST.PAUSED)) return;
  S.lensId = id;
  startStream('environment').then(refreshUI);
}

function flipCamera() {
  const st = state();
  if (!S.hasVideo || (st !== ST.IDLE && st !== ST.PAUSED)) return;
  el.flip.disabled = true;
  startStream(S.facing === 'user' ? 'environment' : 'user').then(refreshUI);
}

/* ---------------- focus, exposure, lock (camera source only) ---------------- */

function clearFocusTimers() {
  S.focusTimers.forEach(clearTimeout);
  S.focusTimers = [];
}

function clearFocus() {
  clearFocusTimers();
  S.locked = false;
  S.expoVal = 0;
  S.focusActive = false;
  el.body.setAttribute('data-lock', '0');
  el.focusBox.classList.remove('pop', 'expo');
  el.focusBox.style.opacity = '0';
  el.expoSun.style.transform = 'translateY(0)';
}

function showFocusBox(x, y, lock) {
  clearFocusTimers();
  const b = el.focusBox;
  b.style.left = x + 'px';
  b.style.top = y + 'px';
  b.classList.remove('pop');
  void b.offsetWidth;
  b.classList.toggle('expo', !!S.expoCap);
  b.style.opacity = '1';
  b.classList.add('pop');
  S.focusActive = true;
  S.locked = !!lock;
  el.body.setAttribute('data-lock', lock ? '1' : '0');
  // The animation holds its last frame, thus the class comes off before a fade.
  S.focusTimers.push(setTimeout(() => b.classList.remove('pop'), 320));
  S.focusTimers.push(setTimeout(() => {
    if (!S.locked) b.style.opacity = '0.6';
  }, 1100));
  if (!lock) {
    S.focusTimers.push(setTimeout(() => {
      b.style.opacity = '0';
      S.focusActive = false;
    }, 2800));
  }
}

function applyFocus(nx, ny, lock) {
  const t = videoTrack();
  if (!t || !t.applyConstraints) return;
  let caps = {};
  try {
    caps = (t.getCapabilities && t.getCapabilities()) || {};
  } catch {
    /* no capabilities */
  }
  const adv = {};
  if (caps.pointsOfInterest) adv.pointsOfInterest = [{ x: nx, y: ny }];
  if (caps.focusMode && caps.focusMode.indexOf('single-shot') >= 0) adv.focusMode = 'single-shot';
  if (caps.exposureMode) {
    const want = lock ? 'single-shot' : 'continuous';
    if (caps.exposureMode.indexOf(want) >= 0) adv.exposureMode = want;
  }
  if (!Object.keys(adv).length) return;
  t.applyConstraints({ advanced: [adv] }).catch(() => {});
}

function nudgeExposure(dy) {
  if (!S.expoCap) return;
  const span = S.expoCap.max - S.expoCap.min || 1;
  const step = S.expoCap.step || span / 32;
  let val = S.expoVal - (dy / 90) * span;
  val = Math.max(S.expoCap.min, Math.min(S.expoCap.max, val));
  val = Math.round(val / step) * step;
  if (val === S.expoVal) return;
  S.expoVal = val;
  const t = videoTrack();
  if (t && t.applyConstraints) t.applyConstraints({ advanced: [{ exposureCompensation: val }] }).catch(() => {});
  const mid = (S.expoCap.max + S.expoCap.min) / 2;
  const off = -((val - mid) / (span / 2)) * 32;
  el.expoSun.style.transform = 'translateY(' + off.toFixed(1) + 'px)';
}

(() => {
  let start = null, moved = false, longFired = false, longId = 0, lastY = 0;
  const pts = new Map(); // D29: the fingers on the view
  let pinch = null; // { d0, z0 }
  const dist = () => {
    const [a, b] = [...pts.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  };
  const lift = (e) => {
    pts.delete(e.pointerId);
    if (pinch && pts.size < 2) {
      pinch = null;
      showZoom(false);
    }
  };

  el.frame.addEventListener('pointerdown', (e) => {
    if (!S.hasVideo || S.source !== 'camera') return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      el.frame.setPointerCapture(e.pointerId);
    } catch { /* not an active pointer */ }
    // Two fingers: a pinch, not a focus tap or a lock.
    if (pts.size === 2 && S.zoomCap) {
      clearTimeout(longId);
      start = null;
      pinch = { d0: dist(), z0: S.zoom };
      return;
    }
    if (pts.size > 1) return;
    start = { x: e.clientX, y: e.clientY };
    moved = false;
    longFired = false;
    lastY = e.clientY;
    longId = setTimeout(() => {
      if (moved || !start) return;
      longFired = true;
      focusHere(start.x, start.y, true);
      if (navigator.vibrate) navigator.vibrate(12);
      toast('Focus and exposure are locked.');
    }, 520);
  });

  el.frame.addEventListener('pointermove', (e) => {
    if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size === 2) {
      setZoom(pinch.z0 * (dist() / pinch.d0));
      return;
    }
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!moved && Math.abs(dx) + Math.abs(dy) > 10) {
      moved = true;
      clearTimeout(longId);
    }
    if (moved && S.focusActive && Math.abs(dy) > Math.abs(dx)) nudgeExposure(e.clientY - lastY);
    lastY = e.clientY;
  });

  el.frame.addEventListener('pointerup', (e) => {
    lift(e);
    if (!start) return;
    clearTimeout(longId);
    const s = start;
    start = null;
    if (longFired || moved) return; // the long press set the lock, a drag set the exposure
    focusHere(s.x, s.y, false);
  });

  el.frame.addEventListener('pointercancel', (e) => {
    lift(e);
    clearTimeout(longId);
    start = null;
  });

  function focusHere(cx, cy, lock) {
    const r = el.frame.getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, cx - r.left));
    const y = Math.max(0, Math.min(r.height, cy - r.top));
    S.expoVal = 0;
    el.expoSun.style.transform = 'translateY(0)';
    showFocusBox(x, y, lock);
    applyFocus(x / r.width, y / r.height, lock);
  }
})();

/* ---------------- recorder ---------------- */

let pillTimer = 0;

function onState(st) {
  el.body.setAttribute('data-state', st);
  // Plan §11.5 step 5: the file pauses with the recording.
  if (st !== ST.RECORDING && !el.fileVideo.paused) el.fileVideo.pause();
  if (S.source === 'file') updateFileBar();
  // The time in the pill changes only while recording. No timer runs in the other states.
  const ticking = st === ST.RECORDING || st === ST.PAUSING || st === ST.BLOOMING;
  if (ticking && !pillTimer) pillTimer = setInterval(updatePill, 250);
  if (!ticking && pillTimer) {
    clearInterval(pillTimer);
    pillTimer = 0;
  }
  if (rec && !rec.drops) el.body.removeAttribute('data-drops');
  // A video with no frames (new video, revert to the start): no picture of the last video stays in the
  // view. Until the first decoded frame of the new clip, the live source shows.
  if (rec && !rec.hasFrames && (st === ST.IDLE || st === ST.RECORDING)) {
    const c = el.mosh;
    c.getContext('2d').clearRect(0, 0, c.width, c.height);
  }
  if (rec && st === ST.IDLE && !rec.hasFrames && el.thumbImg.src) {
    URL.revokeObjectURL(el.thumbImg.src);
    el.thumbImg.removeAttribute('src');
  }
  refreshUI();
  updatePill();
}

function updatePill() {
  if (!rec) return;
  const st = rec.state;
  if (st === ST.PAUSED || st === ST.EXPORTING || st === ST.PAUSING) {
    el.timer.textContent = st === ST.PAUSING ? formatTime(rec.timeUs) : 'PAUSED';
  } else el.timer.textContent = formatTime(rec.timeUs);
  el.clipLbl.textContent = rec.clip ? '· clip ' + rec.clip : '';
}

// New video: no picture of the old video stays in the view (the decoded view and the guide overlay).
function clearViews() {
  for (const c of [el.mosh, el.overlay]) c.getContext('2d').clearRect(0, 0, c.width, c.height);
}

// bitmap: an ImageBitmap, or a VideoFrame (D31: the GPU converts the colour when it is drawn).
function onDecoded(bitmap) {
  const c = el.mosh;
  const bw = bitmap.displayWidth || bitmap.width, bh = bitmap.displayHeight || bitmap.height;
  if (c.width !== bw || c.height !== bh) {
    c.width = bw;
    c.height = bh;
  }
  c.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close();
}

function onPaused(bitmap, thumb) {
  // D17: measure the speed of this device (only after a clip of some length).
  if (rec && rec.session && rec.encMs && rec.clipFrames > 10) {
    speedMeasured = true;
    const mp = (rec.session.w * rec.session.h) / 1e6;
    saveSpeed(rec.captureMode === 'worker' && rec.capMs ? { enc: rec.encMs / mp, cap: rec.capMs / mp } : { enc: rec.encMs / mp });
  }
  checkStorage();
  // Plan §8.4 step 7, R-22: the overlay has the same size and crop as the viewfinder.
  const c = el.overlay;
  if (bitmap) {
    c.width = bitmap.width;
    c.height = bitmap.height;
    c.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
  }
  setOpacity(el.slider.value);
  if (thumb) {
    if (el.thumbImg.src) URL.revokeObjectURL(el.thumbImg.src);
    el.thumbImg.src = URL.createObjectURL(thumb);
  }
}

let pulseId = 0;
function onDrop(n) {
  el.dropN.textContent = n;
  el.body.setAttribute('data-drops', '1');
  el.body.setAttribute('data-pulse', '0');
  void el.dropBadge.offsetWidth;
  el.body.setAttribute('data-pulse', '1');
  clearTimeout(pulseId);
  pulseId = setTimeout(() => el.body.setAttribute('data-pulse', '0'), 700);
}

function setOpacity(v) {
  el.overlay.style.opacity = (v / 100).toString();
  el.pct.textContent = Math.round(v) + '%';
}

async function shutter() {
  if (!rec) return;
  const st = rec.state;
  if (st === ST.RECORDING) return rec.pause();
  if (st !== ST.IDLE && st !== ST.PAUSED) return;
  if (!sourceReady()) {
    toast(S.source === 'file' ? 'The video file is not ready.' : 'The camera is not ready.');
    return;
  }
  const fv = el.fileVideo;
  if (S.source === 'file' && (fv.ended || fv.currentTime >= fv.duration - 0.05)) {
    toast('The file is at its end. Move the file position back.');
    return;
  }
  const { w, h } = pictureSize();
  el.shutter.disabled = true;
  try {
    rec.setSource(activeVideo(), S.source, S.file);
    await rec.record({ w, h, fps: S.fps, aspect: S.aspect, orient: isPortrait() ? 'v' : 'h', mirror: mirrored() });
    // Plan §11.5 step 4: the file plays at normal speed (R-32), when it is on the page path. D25: the
    // capture worker reads the file itself (no real time); the <video> stays still.
    if (S.source === 'file' && rec.state === ST.RECORDING && rec.captureMode !== 'file') playFile();
  } catch (e) {
    toast('The recording did not start: ' + (e && e.message));
  }
  refreshUI();
}

/* ---------------- file source (plan §11.5) ---------------- */

function playFile() {
  el.fileVideo.play().catch(() => rec && rec.pause('The video file did not play.'));
}

// D25: the file position while the capture worker reads the file (the <video> does not move).
function onFileTime(us, durationUs) {
  const d = el.fileVideo.duration || durationUs / 1e6;
  if (!fileScrubbing && d) el.fileScrub.value = Math.round((1000 * us) / 1e6 / d);
  el.fileTime.textContent = `${formatTime(us)} / ${formatTime(d * 1e6)}`;
}

// D25: a file clip ended: the file position goes to the frame after its last frame.
function onFileStopped(nextUs, ended) {
  const v = el.fileVideo;
  if (v.duration) v.currentTime = Math.min(v.duration, ended ? v.duration : nextUs / 1e6);
  updateFileBar();
}

function setSource(kind) {
  const st = state();
  if (st !== ST.IDLE && st !== ST.PAUSED) return;
  S.source = kind;
  el.body.setAttribute('data-source', kind);
  clearFocus();
  if (kind === 'camera') {
    el.fileVideo.pause();
    // The camera stream stayed open (step 7). Only its display was paused.
    const p = el.preview.play();
    if (p && p.catch) p.catch(() => {});
  } else el.preview.pause();
  if (rec) rec.setSource(activeVideo(), kind, S.file);
  showZoom(false); // D29: zoom is for the camera only
  updateFileBar();
  refreshUI();
  layoutFrame();
}

async function openFile(file) {
  el.fileInput.value = '';
  if (!file) return;
  const v = el.fileVideo;
  const url = URL.createObjectURL(file);
  const ok = await new Promise((resolve) => {
    v.onloadeddata = () => resolve(true);
    v.onerror = () => resolve(false);
    v.src = url;
    v.load();
  });
  v.onloadeddata = v.onerror = null;
  if (!ok || !v.videoWidth) {
    URL.revokeObjectURL(url);
    toast('This video file did not open. Try an MP4 or a MOV file.');
    if (S.fileUrl) v.src = S.fileUrl;
    return;
  }
  if (S.fileUrl) URL.revokeObjectURL(S.fileUrl);
  S.fileUrl = url;
  S.file = file; // D25: the capture worker reads this file
  v.pause();
  hideGate();
  setSource('file');
  toast(file.name);
}

function updateFileBar() {
  const v = el.fileVideo;
  const d = v.duration || 0;
  if (!fileScrubbing && d) el.fileScrub.value = Math.round((1000 * v.currentTime) / d);
  el.fileTime.textContent = `${formatTime(v.currentTime * 1e6)} / ${formatTime(d * 1e6)}`;
}

let fileScrubbing = false;
el.fileScrub.addEventListener('input', () => {
  const v = el.fileVideo;
  if (!v.duration || state() === ST.RECORDING) return;
  fileScrubbing = true;
  v.currentTime = (Number(el.fileScrub.value) / 1000) * v.duration;
  updateFileBar();
});
el.fileScrub.addEventListener('change', () => (fileScrubbing = false));
el.fileVideo.addEventListener('seeked', updateFileBar);
el.fileVideo.addEventListener('loadedmetadata', updateFileBar);
// Step 6: the end of the file pauses the recording.
el.fileVideo.addEventListener('ended', () => {
  if (rec && rec.state === ST.RECORDING && S.source === 'file') rec.pause('The file ended.');
  updateFileBar();
});
// Back from an imported file to the camera (the Camera button of the file bar, or the active mode).
function toCamera() {
  if (S.source !== 'file') return;
  if (!S.hasVideo) {
    toast('The camera is not available.');
    return;
  }
  setSource('camera');
}
el.fileClose.addEventListener('click', toCamera);
el.importBtn.addEventListener('click', () => {
  const st = state();
  if (st !== ST.IDLE && st !== ST.PAUSED) return;
  // Import goes back to the file imported before; a second touch (or no file yet) selects a file.
  if (S.source === 'file' || !S.fileUrl) el.fileInput.click();
  else setSource('file');
});

/* ---------------- camera modes ---------------- */

// The modes strip turns to the right: the mode in the centre is active. Only Datamosh for now; a new
// mode is a new button in #modes (index.html) and a case in selectMode.
let mode = 'datamosh';

function selectMode(name, scroll = true) {
  const b = el.modes.querySelector(`.mode[data-mode="${name}"]`);
  if (!b) return;
  if (name === mode) {
    toCamera(); // the active mode again: back to the camera from a file
  } else {
    const st = state();
    if (st !== ST.IDLE && st !== ST.PAUSED) return;
    mode = name;
  }
  for (const x of el.modes.querySelectorAll('.mode')) {
    x.classList.toggle('active', x === b);
    x.setAttribute('aria-selected', String(x === b));
  }
  if (scroll) b.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
}

el.modes.querySelectorAll('.mode').forEach((b) => b.addEventListener('click', () => selectMode(b.dataset.mode)));
// A swipe on the strip: the mode that stops in the centre becomes active.
let modeScroll = 0;
el.modes.addEventListener('scroll', () => {
  clearTimeout(modeScroll);
  modeScroll = setTimeout(() => {
    const r = el.modes.getBoundingClientRect(), mid = r.left + r.width / 2;
    let best = null, d = Infinity;
    for (const b of el.modes.querySelectorAll('.mode')) {
      const q = b.getBoundingClientRect(), e = Math.abs(q.left + q.width / 2 - mid);
      if (e < d) [best, d] = [b, e];
    }
    if (best && best.dataset.mode !== mode) selectMode(best.dataset.mode, false);
  }, 120);
}, { passive: true });
el.fileInput.addEventListener('change', () => openFile(el.fileInput.files && el.fileInput.files[0]));

/* ---------------- capture probe (D22) ---------------- */

// The fastest crop way of the capture worker depends on the browser, the camera, and the sizes. It is
// measured once before the recording (about 1 s) and kept for 7 days.
const CAP_KEY = 'neomosh.capture';
const CAP_DAYS = 7;
let capSaved = null;
let probing = null;
let probeTimer = 0;

function capStore() {
  if (!capSaved) {
    try {
      capSaved = JSON.parse(localStorage.getItem(CAP_KEY)) || {};
    } catch {
      capSaved = {};
    }
  }
  return capSaved;
}

function capKey() {
  const t = videoTrack();
  const st = t && t.getSettings ? t.getSettings() : {};
  const { w, h } = pictureSize();
  // The camera label (for example "camera2 0, facing back") is stable; the deviceId can change for each load.
  return [browserName(), (t && t.label) || S.facing, `${st.width}x${st.height}`, `${w}x${h}`].join('|');
}

function scheduleProbe() {
  if (!rec || S.source !== 'camera' || !S.stream || (rec.state !== ST.IDLE && rec.state !== ST.PAUSED)) return;
  const key = capKey();
  const saved = capStore()[key];
  if (saved && Date.now() - saved.time < CAP_DAYS * 864e5) {
    rec.setCapPreset(saved);
    return;
  }
  if (probing === key) return;
  clearTimeout(probeTimer);
  probeTimer = setTimeout(async () => {
    if (capKey() !== key || probing) return;
    probing = key;
    const { w, h } = pictureSize();
    let r = null;
    try {
      r = await rec.probeCapture(w, h, mirrored());
    } catch {
      r = null;
    }
    probing = null;
    if (!r) return;
    const all = capStore();
    all[key] = { ...r, time: Date.now() };
    try {
      localStorage.setItem(CAP_KEY, JSON.stringify(all));
    } catch { /* the result stays for this page */ }
    if (capKey() === key) rec.setCapPreset(all[key]);
    updateFpsHint(); // the capture time of this size is known now
  }, 700);
}

function refreshUI() {
  scheduleProbe();
  renderLenses();
  const st = state();
  const idleOrPaused = st === ST.IDLE || st === ST.PAUSED;
  el.shutter.disabled = !(S.source === 'file' ? !!S.fileUrl : S.hasVideo) || !(idleOrPaused || st === ST.RECORDING);
  el.importBtn.disabled = el.fileClose.disabled = !idleOrPaused;
  el.modes.querySelectorAll('.mode').forEach((b) => (b.disabled = !idleOrPaused && !b.classList.contains('active')));
  // D25: a file clip in the capture worker: the <video> does not move, so the view shows the decoded output.
  el.body.dataset.capture = rec && st === ST.RECORDING ? rec.captureMode || '' : '';
  // D24: Bloom while paused, when there are frames; held down while blooming.
  el.bloomBtn.disabled = !rec || !rec.hasFrames || (st !== ST.PAUSED && st !== ST.BLOOMING);
  el.shutter.setAttribute('aria-label', st === ST.RECORDING ? 'Pause' : st === ST.PAUSED ? 'Resume' : 'Record');
  el.flip.disabled = !S.hasVideo || !S.multiCam || !idleOrPaused || S.source !== 'camera';
  const locked = sessionLocked() || !idleOrPaused;
  el.orientBtn.disabled = locked;
  el.ratios.forEach((b) => (b.disabled = locked));
  el.exportBtn.disabled = !(rec && rec.hasFrames && idleOrPaused);
  el.preview.classList.toggle('mirror', mirrored());
  el.body.setAttribute('data-preview', S.preview ? '1' : '0');
  updateSettingsSheet();
}

/* ---------------- sheets ---------------- */

function openSheet(name) {
  el.body.setAttribute('data-sheet', name);
}

function closeSheet() {
  const sheet = el.body.getAttribute('data-sheet');
  if (sheet === 'export') {
    if (exportCtl) exportCtl.abort();
    exportBlob = null; // release the file from memory
  }
  if (sheet === 'review') closeReview();
  el.body.removeAttribute('data-sheet');
}

// A confirm sheet (custom UI, not confirm()). Resolves true for yes.
function ask(title, text, yes) {
  el.confirmTitle.textContent = title;
  el.confirmText.textContent = text;
  el.confirmYes.textContent = yes;
  el.body.setAttribute('data-confirm', '1');
  return new Promise((resolve) => {
    const end = (v) => {
      el.body.removeAttribute('data-confirm');
      el.confirmYes.onclick = el.confirmNo.onclick = null;
      resolve(v);
    };
    el.confirmYes.onclick = () => end(true);
    el.confirmNo.onclick = () => end(false);
  });
}

/* ---------------- review: player and history (plan §11.4) ---------------- */

let cardUrls = [];
let scrubbing = false;

async function openReview() {
  if (!rec || rec.state !== ST.PAUSED || !rec.hasFrames) return;
  rec.setState(ST.REVIEW);
  renderCards();
  el.body.setAttribute('data-playing', '0');
  setPlayTime(0);
  openSheet('review');
  if (!player) {
    player = new Player({
      workerSrc: WORKER_SRC, store,
      on: {
        frame: drawPlayer,
        time: setPlayTime,
        state: (p) => el.body.setAttribute('data-playing', p ? '1' : '0'),
      },
    });
  }
  try {
    await player.open(rec.session, rec.pointList, rec.frameCount, rec.sessionEndUs);
  } catch (e) {
    toast('The player did not open: ' + (e && e.message), 5000);
  }
}

function closeReview() {
  if (player) player.close();
  cardUrls.forEach((u) => URL.revokeObjectURL(u));
  cardUrls = [];
  if (rec && rec.state === ST.REVIEW) rec.setState(ST.PAUSED);
}

function drawPlayer(bitmap) {
  const c = el.player;
  if (c.width !== bitmap.width || c.height !== bitmap.height) {
    c.width = bitmap.width;
    c.height = bitmap.height;
  }
  c.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close();
}

function setPlayTime(t) {
  const end = rec ? rec.sessionEndUs : 0;
  if (!scrubbing && end) el.scrub.value = Math.round((1000 * t) / end);
  el.playTime.textContent = `${formatTime(t)} / ${formatTime(end)}`;
  el.player.dataset.t = t; // the time of the picture now (also used by the tests)
}

function renderCards() {
  cardUrls.forEach((u) => URL.revokeObjectURL(u));
  cardUrls = [];
  el.cards.textContent = '';
  for (const p of rec.pointList) {
    if (!p) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'card' + (p.n === rec.points ? ' now' : '');
    const pic = document.createElement('span');
    pic.className = 'pic';
    if (p.thumb) {
      const u = URL.createObjectURL(p.thumb);
      cardUrls.push(u);
      pic.style.backgroundImage = `url("${u}")`;
    } else pic.textContent = 'Start';
    const title = document.createElement('b');
    title.textContent = p.n === 0 ? 'Start' : `Clip ${p.n}`;
    const time = document.createElement('small');
    time.textContent = formatTime(p.tsUs) + (p.n === rec.points ? ' · now' : '');
    b.append(pic, title, time);
    if (p.drops) {
      const d = document.createElement('small');
      d.className = 'warn';
      d.textContent = `${p.drops} dropped`;
      b.append(d);
    }
    b.addEventListener('click', () => revertTo(p.n));
    el.cards.appendChild(b);
  }
}

async function revertTo(n) {
  if (n === rec.points) {
    toast('This is the current point.');
    return;
  }
  if (!(await ask('Revert to here?', 'This deletes all clips after this point. You cannot undo this.', 'Revert'))) return;
  const job = rec.revert(n); // sets the busy state at once
  closeSheet();
  try {
    await job;
    toast(n === 0 ? 'Back at the start.' : `Back after clip ${n}.`);
  } catch (e) {
    toast('The revert failed: ' + (e && e.message), 5000);
  }
  relayout();
  refreshUI();
}

el.playBtn.addEventListener('click', () => {
  if (!player) return;
  if (el.body.getAttribute('data-playing') === '1') player.pause();
  else player.play();
});
el.scrub.addEventListener('input', () => {
  if (!player || !rec) return;
  scrubbing = true;
  player.pause();
  const t = (Number(el.scrub.value) / 1000) * rec.sessionEndUs;
  el.playTime.textContent = `${formatTime(t)} / ${formatTime(rec.sessionEndUs)}`;
  player.seek(t);
});
el.scrub.addEventListener('change', () => (scrubbing = false));
el.newVideo.addEventListener('click', async () => {
  if (!(await ask('New video?', 'This deletes the video and its history. You cannot undo this.', 'Delete'))) return;
  closeSheet();
  await rec.discard();
  relayout();
  refreshUI();
});

// Settings (plan §7.1 and §7.3; the encoder settings and the full Info section come in Phase 7).
const encSettings = () => (rec ? rec.settings : S.enc);
const canEdit = () => !rec || rec.state === ST.IDLE || rec.state === ST.PAUSED;

function updateSettingsSheet() {
  const locked = sessionLocked();
  const edit = canEdit(); // R-12: while recording, the values show but do not change
  const enc = encSettings();
  const val = { size: S.size, fps: S.fps, preview: S.preview ? 1 : 0, mirror: S.mirrorFront ? 1 : 0, theme: S.theme, ...enc };
  if (locked) {
    val.size = Math.min(rec.session.w, rec.session.h);
    val.fps = rec.session.fps;
  }
  document.querySelectorAll('#settingsSheet .seg').forEach((seg) => {
    const k = seg.dataset.key;
    seg.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === String(val[k]));
      b.disabled = ((k === 'size' || k === 'fps') && locked) || (k in enc && !edit);
    });
  });
  el.qp.value = enc.qp;
  el.qpVal.textContent = enc.qp;
  el.skipBias.value = enc.skipBias;
  el.skipVal.textContent = enc.skipBias;
  el.qp.disabled = el.skipBias.disabled = el.encReset.disabled = !edit;
  el.lockHint.textContent = locked
    ? 'Size and frame rate are locked for this video.'
    : 'Size, frame rate, and shape lock at the first recorded frame.';
  updateFpsHint();
  // The info section (D26): what is relevant to the user. The details are for #debug only.
  el.infoMethod.textContent = methodPhrase();
  el.infoDrops.textContent = rec && rec.hasFrames
    ? `Dropped frames: ${rec.drops}${rec.clipDrops && rec.clipDrops !== rec.drops ? ` (${rec.clipDrops} in the last clip)` : ''}.`
    : 'Dropped frames: none yet.';
  el.info.hidden = !HASH.has('debug');
  if (rec) {
    const worker = rec.captureMode === 'worker' && rec.capMs;
    el.info.textContent = (worker
      ? `Capture worker: ${rec.capMs.toFixed(1)} ms. Encoder worker: ${rec.encMs.toFixed(1)} ms ` +
        `(RGB to YUV ${rec.grabMs.toFixed(1)}, encode ${(rec.encMs - rec.grabMs).toFixed(1)}). They work in parallel, each per frame `
      : `Encoder: ${rec.encMs ? rec.encMs.toFixed(1) : '–'} ms per frame ` +
        (rec.encMs ? `(capture ${rec.grabMs.toFixed(1)}, encode ${(rec.encMs - rec.grabMs).toFixed(1)}) ` : '')) +
      `(budget ${(1000 / (locked ? rec.session.fps : S.fps)).toFixed(1)} ms). ` +
      `Dropped frames: ${rec.drops} (this clip ${rec.clipDrops}: encoder busy ${rec.dropKinds.enc}, page late ${rec.dropKinds.page}, capture late ${rec.dropKinds.cap}; the camera skipped ${rec.camSkips || 0}, not drops; ` +
      `view skipped ${rec.viewSkips || 0}, the file has these frames). ` +
      `Frames: ${rec.frameCount}${rec.bloomFrames ? ` (bloom ${rec.bloomFrames} in this clip)` : ''}. ` +
      `Camera: ${el.preview.videoWidth}×${el.preview.videoHeight}. Capture: ${rec.captureMode === 'file' ? `file (each frame decoded, not real time${rec.capMethod ? `; ${rec.capMethod}` : ''})` : rec.captureMode === 'worker' ? `worker${rec.capMethod ? ` (${rec.capMethod})` : ''}` : rec.captureMode === 'page' ? `page${rec.capReason ? ` (${rec.capReason})` : ''}` : '–'}. ` +
      `Codec: ${rec.wasm === undefined ? '–' : rec.wasm ? 'WebAssembly SIMD' : 'JavaScript'}. ` +
      `Browser: ${browserName()}${typeof VideoDecoder === 'undefined' ? ', no WebCodecs' : ''}. neomosh v${VERSION}`;
  }
}

// One plain sentence: how this browser records (D26). From the last clip, else from the measurement
// before the recording (camera), else what the next recording will try.
function methodPhrase() {
  const wasm = rec && rec.wasm !== undefined ? rec.wasm : true;
  const coder = wasm ? 'the fast WebAssembly encoder' : 'the slower JavaScript encoder (this browser has no WebAssembly SIMD)';
  const mode = rec && rec.captureMode;
  let how;
  if (S.source === 'file' && mode !== 'page') how = 'decodes each frame of an MP4 or MOV file, so no frame is dropped';
  else if (mode === 'page') how = S.source === 'file' ? 'plays the file in real time' : 'takes the camera frames on the main page, which is slower';
  else {
    const preset = rec && rec.capPreset ? rec.capPreset.method : (capStore()[capKey()] || {}).method;
    const m = (rec && rec.captureMode === 'worker' && rec.capMethod ? rec.capMethod.split(';')[0] : null) || preset;
    how = m === 'yuv' ? 'reads the raw camera frames directly, the fastest way'
      : m === 'bitmap' ? 'scales the camera frames with the graphics chip'
        : m === 'draw' ? 'scales the camera frames in a background worker'
          : 'reads the camera in a background worker';
  }
  return `${browserName()} ${how}, and uses ${coder}.`;
}

// The browser name and version, for the info section (the capture path depends on the browser).
function browserName() {
  const ua = navigator.userAgent;
  // The first name in this list that is in the string (the others also write "Chrome/").
  for (const [name, re] of [['Opera', /OPR\/(\d+)/], ['Samsung Internet', /SamsungBrowser\/(\d+)/], ['Edge', /EdgA?\/(\d+)/],
    ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Chrome', /(?:CriOS|Chrome)\/(\d+)/]]) {
    const m = ua.match(re);
    if (m) return `${name} ${m[1]}${/; wv\)/.test(ua) ? ' (WebView)' : ''}`;
  }
  const s = ua.match(/Version\/(\d+(\.\d+)?).*Safari/);
  return s ? `Safari ${s[1]}` : ua.slice(0, 60);
}

// The time for each frame of the slowest worker. The capture worker and the encoder work in parallel.
function frameMs() {
  return rec.captureMode === 'worker' ? Math.max(rec.encMs, rec.capMs) : rec.encMs;
}

// D17: a hint when the frame rate is more than this device can hold at this size.
// D17, D26: the hint shows only after a clip was recorded since the app opened (the speed of this
// device with the way that is in use now is then known), and not for a file (D25: no drops).
let speedMeasured = false;

function updateFpsHint() {
  const show = (on) => {
    el.fpsHint.hidden = !on;
    el.infoWarn.hidden = !on;
  };
  if (!speedMeasured || S.source === 'file') return show(false);
  const sp = loadSpeed();
  const { w, h } = pictureSize();
  const mp = (w * h) / 1e6;
  const fps = sessionLocked() ? rec.session.fps : S.fps;
  // The encoder and the capture worker work in parallel: the slower one sets the rate.
  const probe = S.source === 'camera' ? capStore()[capKey()] : null;
  const enc = sp.enc ? sp.enc * mp : 0;
  const capt = probe && probe.ms ? probe.ms : sp.cap ? sp.cap * mp : 0;
  const est = Math.max(enc, capt);
  const fits = (f) => est <= 0.85 * (1000 / f);
  if (!est || fits(fps)) return show(false);
  const lower = [24, 15].filter((f) => f < fps && fits(f));
  el.fpsHint.textContent = `${Math.min(w, h)} at ${fps} fps can drop frames on this device. ` +
    (lower.length ? `${lower.join(' or ')} fps is safer.` : 'A smaller size is safer.');
  show(true);
}

// R-26: warn when free storage is low (at each pause).
async function checkStorage() {
  const e = await Store.estimate();
  if (e && e.free < 200 * 1048576) toast(`Free storage is low: ${(e.free / 1048576).toFixed(0)} MB. Export the video soon.`, 4500);
}

// Plan §7.4: storage used and free.
async function updateStorageInfo() {
  const e = await Store.estimate();
  el.storageInfo.textContent = e ? `Storage: ${(e.used / 1048576).toFixed(0)} MB used, ${(e.free / 1048576).toFixed(0)} MB free.` : '';
}

function setEnc(change) {
  if (!canEdit()) return;
  const next = checkSettings({ ...encSettings(), ...change });
  if (rec) rec.setSettings(next);
  S.enc = next;
  savePrefs();
  updateSettingsSheet();
}

document.querySelectorAll('#settingsSheet .seg button').forEach((b) => {
  b.addEventListener('click', () => {
    const k = b.parentElement.dataset.key;
    const v = b.dataset.v;
    if (k === 'searchRange') return setEnc({ searchRange: Number(v) });
    if (k === 'precision' || k === 'heal' || k === 'denoise') return setEnc({ [k]: v });
    if (k === 'size' && !sessionLocked()) S.size = Number(v);
    if (k === 'fps' && !sessionLocked()) S.fps = Number(v);
    if (k === 'preview') S.preview = v === '1';
    if (k === 'mirror') S.mirrorFront = v === '1'; // a change while paused applies to the next clip
    if (k === 'theme') {
      S.theme = v;
      applyTheme();
    }
    savePrefs();
    relayout();
    refreshUI();
  });
});
el.qp.addEventListener('input', () => setEnc({ qp: Number(el.qp.value) }));
el.skipBias.addEventListener('input', () => setEnc({ skipBias: Number(el.skipBias.value) }));
el.encReset.addEventListener('click', () => setEnc({ ...DEFAULT_SETTINGS }));

// Export (plan §9.1, §9.2: Original mode).
let exportCtl = null;
let exportBlob = null;
let exportName = '';
let cutModes = [];
let expMode = 'original'; // plan §9.1
let expSmooth = false;
let upConfig = null; // the VideoEncoder configuration, or null: no Upscale mode (plan §9.3)

function renderMode() {
  el.expMode.parentElement.hidden = !upConfig;
  if (!upConfig) expMode = 'original';
  el.upRow.hidden = expMode !== 'upscale';
  if (upConfig) el.upLbl.textContent = `${upConfig.outW}×${upConfig.outH}`;
  el.expMode.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === expMode));
  el.expScale.querySelectorAll('button').forEach((b) => b.classList.toggle('active', (b.dataset.v === 'smooth') === expSmooth));
}

function renderCuts() {
  el.cutList.textContent = '';
  cutModes.forEach((m, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = m;
    b.textContent = `Cut ${i + 1} · ${m === 'clean' ? 'Clean' : 'Mosh'}`;
    b.addEventListener('click', () => {
      cutModes[i] = m === 'clean' ? 'mosh' : 'clean';
      renderCuts();
    });
    el.cutList.appendChild(b);
  });
  el.allCuts.parentElement.style.display = cutModes.length ? '' : 'none';
  el.allCuts.querySelectorAll('button').forEach((b) => b.classList.toggle('active', cutModes.every((m) => m === b.dataset.v)));
}

function exportButtons(phase) {
  el.exportGo.hidden = phase !== 'ready';
  el.exportCancel.hidden = phase !== 'running';
  el.exportShare.hidden = phase !== 'done' || !canShareFile();
  el.exportDownload.hidden = phase !== 'done';
}

function canShareFile() {
  if (!exportBlob || !navigator.canShare) return false;
  try {
    return navigator.canShare({ files: [new File([exportBlob], exportName, { type: 'video/mp4' })] });
  } catch {
    return false;
  }
}

function openExport() {
  if (!rec || !rec.hasFrames || (rec.state !== ST.PAUSED && rec.state !== ST.IDLE)) return;
  if (cutModes.length !== rec.cuts.length) cutModes = rec.cuts.map((_, i) => cutModes[i] || 'mosh');
  exportBlob = null;
  el.progress.style.width = '0';
  el.exportMsg.textContent = `${rec.frameCount} frames, ${rec.cuts.length} cuts.`;
  renderCuts();
  upConfig = null;
  renderMode();
  exportButtons('ready');
  openSheet('export');
  const p = rec.params;
  upscaleConfig(p.w, p.h, p.fps).then((c) => {
    upConfig = c;
    renderMode();
  });
}

async function runExport() {
  const prev = rec.state;
  rec.setState(ST.EXPORTING);
  exportButtons('running');
  exportCtl = new AbortController();
  const total = rec.frameCount;
  try {
    await rec.store.flush();
    const opts = {
      blobChunk: 32 * 1048576, // D32: the data in Blobs of 32 MB, not all in RAM
      cuts: cutModes.slice(),
      smooth: expSmooth,
      signal: exportCtl.signal,
      onProgress: (n) => (el.progress.style.width = ((100 * n) / total).toFixed(1) + '%'),
    };
    const frames = rec.store.readFrames(rec.session.id);
    const r = expMode === 'upscale' && upConfig
      ? await upscaleExport(WORKER_SRC, rec.params, upConfig, frames, opts)
      : await remuxOriginal(rec.params, frames, opts);
    exportBlob = new Blob(r.parts, { type: 'video/mp4' });
    exportName = `neomosh_${fileStamp()}.mp4`;
    el.exportMsg.textContent = `${exportName} · ${(exportBlob.size / 1048576).toFixed(1)} MB`;
    exportButtons('done');
  } catch (e) {
    el.exportMsg.textContent = exportCtl.signal.aborted ? 'The export was cancelled.' : 'The export failed: ' + (e && e.message);
    exportButtons('ready');
  } finally {
    exportCtl = null;
    rec.setState(prev);
  }
}

el.allCuts.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
  cutModes = cutModes.map(() => b.dataset.v);
  renderCuts();
}));
el.expMode.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
  expMode = b.dataset.v;
  renderMode();
}));
el.expScale.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
  expSmooth = b.dataset.v === 'smooth';
  renderMode();
}));
el.exportGo.addEventListener('click', runExport);
el.exportCancel.addEventListener('click', () => exportCtl && exportCtl.abort());
el.exportDownload.addEventListener('click', () => exportBlob && save(exportBlob, exportName));
el.exportShare.addEventListener('click', () => {
  if (!exportBlob) return;
  const file = new File([exportBlob], exportName, { type: 'video/mp4' });
  navigator.share({ files: [file] }).catch(() => {});
});

/* ---------------- gate ---------------- */

// allowFile: show "Use a video file" (no camera: the file source still works, plan §4).
function showGate(title, text, allowFile = false) {
  el.gateTitle.textContent = title;
  el.gateText.textContent = text;
  el.gateFile.hidden = !allowFile;
  el.gateBtn.disabled = el.gateNew.disabled = false;
  el.gate.classList.add('show');
}
function hideGate() {
  el.gate.classList.remove('show');
}

// Plan §11.6: when a stored session has frames, the gate offers "Continue last video" and "Start new".
async function initGate() {
  try {
    store = await Store.open();
    const list = (await store.listSessions()).sort((a, b) => b.created - a.created);
    for (const s of list) {
      if (await store.countFrames(s.id)) {
        restoreSession = s;
        break;
      }
    }
  } catch {
    return;
  }
  if (restoreSession) {
    el.gateText.textContent = 'You have a video that is not finished.';
    el.gateBtn.textContent = 'Continue last video';
    el.gateNew.hidden = false;
  }
}

async function start(fresh) {
  el.gateBtn.disabled = el.gateNew.disabled = true;
  if (fresh && store) {
    for (const s of await store.listSessions()) await store.deleteSession(s.id);
    restoreSession = null;
  }
  try {
    if (!store) store = await Store.open();
  } catch (e) {
    showGate('No storage', 'This browser does not give storage (IndexedDB) to this page. ' + (e && e.message ? e.message : ''));
    return;
  }
  if (!rec) {
    rec = new Recorder({
      captureMethod: HASH.get('capture'),
      debugOpts: { gpu: HASH.get('gpu') !== '0', pcmI: HASH.get('ipcm') === '1' },
      workerSrc: WORKER_SRC, store, video: el.preview,
      on: {
        state: onState, decoded: onDecoded, paused: onPaused, drop: onDrop, toast, error: (m) => toast(m, 5000),
        filePlay: playFile, fileTime: onFileTime, fileStopped: onFileStopped, discard: clearViews,
        // The decoded live view shows (style.css #mosh): Mosh preview on, a file clip in the capture
        // worker, or a bloom. Else the decoder makes no pictures for the page.
        viewShown: () => S.preview || rec.captureMode === 'file' || rec.state === ST.BLOOMING,
        bloom: (on) => {
          el.bloomBtn.classList.toggle('on', on);
          el.bloomBtn.setAttribute('aria-pressed', String(on));
        },
      },
    });
    rec.settings = { ...S.enc };
  }
  await startStream(S.facing); // without a camera, the gate offers a video file
  if (restoreSession) {
    const s = restoreSession;
    restoreSession = null;
    S.aspect = s.aspect;
    S.orient = s.orient === 'v' ? 'v' : 'h';
    try {
      if (await rec.restore(s)) toast(`Continued: ${rec.frameCount} frames, clip ${rec.clip}.`);
    } catch (e) {
      toast('The last video did not open: ' + (e && e.message), 5000);
    }
  }
  onState(rec.state);
  relayout();
}

/* ---------------- events ---------------- */

el.gateBtn.addEventListener('click', () => start(false));
el.gateNew.addEventListener('click', () => start(true));
el.gateFile.addEventListener('click', () => el.fileInput.click());
el.shutter.addEventListener('click', shutter);
el.flip.addEventListener('click', flipCamera);
el.ratios.forEach((b) => b.addEventListener('click', () => setAspect(b.dataset.a)));
el.orientBtn.addEventListener('click', setOrient);
el.slider.addEventListener('input', () => setOpacity(el.slider.value));
el.menuBtn.addEventListener('click', () => {
  refreshUI();
  updateStorageInfo();
  openSheet('settings');
});
el.exportBtn.addEventListener('click', openExport);

// Bloom (D24): hold the button (or the B key) while paused. It makes a bloom clip.
el.bloomBtn.addEventListener('pointerdown', (e) => {
  if (!rec) return;
  e.preventDefault();
  try {
    el.bloomBtn.setPointerCapture(e.pointerId);
  } catch { /* no capture */ }
  rec.startBloom();
});
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.bloomBtn.addEventListener(ev, () => rec && rec.stopBloom());
el.bloomBtn.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  if ((e.key === 'b' || e.key === 'B') && !e.repeat && rec && !el.body.hasAttribute('data-sheet')) rec.startBloom();
});
document.addEventListener('keyup', (e) => {
  if ((e.key === 'b' || e.key === 'B') && rec) rec.stopBloom();
});

// Plan §13.3: the self-test is a hidden debug setting. Open the page with #debug to show it.
el.debugGroup.hidden = !HASH.has('debug');
el.selfTest.addEventListener('click', async () => {
  if (!rec || !rec.hasFrames || (rec.state !== ST.PAUSED && rec.state !== ST.IDLE)) {
    el.selfTestOut.textContent = 'Record a video first. Then pause and run the self-test.';
    return;
  }
  const prev = rec.state;
  rec.setState(ST.EXPORTING);
  el.selfTest.disabled = true;
  el.selfTestOut.textContent = 'Running…';
  try {
    await rec.store.flush();
    // Software decoder: exact. Hardware decoder: the one that players use (plan §13.3).
    // First the timeline of the stored frames: are frames missing that no counter shows?
    const meta = [];
    for await (const f of rec.store.readFrames(rec.session.id)) meta.push({ type: f.type, clip: f.clip, tsUs: f.tsUs });
    const lines = [timelineCheck(meta, rec.params.fps, rec.drops)];
    let ok = true;
    for (const [hw, name] of [['prefer-software', 'Software decoder'], ['prefer-hardware', 'Hardware decoder']]) {
      const r = await selfTest(WORKER_SRC, rec.params, rec.store.readFrames(rec.session.id),
        (n) => (el.selfTestOut.textContent = [...lines, `${name}: running… ${n} frames`].join('\n')), hw);
      lines.push(`${name}: ${r.ok ? 'PASS' : 'FAIL'}. ${r.message}`);
      ok = ok && r.ok;
    }
    el.selfTestOut.textContent = lines.join('\n');
    el.selfTestOut.dataset.result = ok ? 'pass' : 'fail';
  } catch (e) {
    el.selfTestOut.textContent = 'The self-test failed: ' + (e && e.message);
    el.selfTestOut.dataset.result = 'fail';
  } finally {
    el.selfTest.disabled = false;
    rec.setState(prev);
  }
});
el.sheetBack.addEventListener('click', closeSheet);
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeSheet));
el.thumbBtn.addEventListener('click', openReview);
// R-19: the help depends on the cause of the drops in this clip.
el.dropBadge.addEventListener('click', () => {
  const k = rec ? rec.dropKinds : { enc: 0, page: 0, cap: 0 };
  const help = k.enc >= k.page + k.cap
    ? 'The encoder was busy. Use a smaller size, a smaller search range, or a lower frame rate.'
    : 'The app did not get all camera frames in time. Close other apps, or use a smaller size or a lower frame rate.';
  toast(`${rec ? rec.drops : 0} frames dropped (this clip: encoder busy ${k.enc}, page late ${k.page}, capture late ${k.cap}). ${help}`, 5000);
});

el.preview.addEventListener('loadedmetadata', layoutFrame);
el.preview.addEventListener('resize', layoutFrame);
el.preview.addEventListener('playing', layoutFrame);
window.addEventListener('resize', relayout);
window.addEventListener('orientationchange', () => setTimeout(relayout, 260));

document.addEventListener('keydown', (e) => {
  if (e.key === ' ' || e.key === 'Enter') {
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') return;
    if (el.body.hasAttribute('data-sheet')) return;
    e.preventDefault();
    el.shutter.click();
  }
});

// R-24: the page is hidden -> pause, not stop. A bloom clip ends.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && rec) rec.stopBloom();
  if (document.hidden && rec && rec.state === ST.RECORDING) rec.pause('Recording paused.');
});
window.addEventListener('pagehide', () => {
  if (rec) rec.stopCaptureNow();
  if (rec && rec.state === ST.RECORDING) rec.pause();
  if (store) store.flush().catch(() => {});
});

/* ---------------- start ---------------- */

document.title = 'neomosh ' + VERSION;
relayout();
initGate();
