/**
 * @fileoverview CH Geladas PDV — Sync Module v11.0.0
 *
 * Novidades v11:
 *  - Coleções separadas por módulo (vendas, produtos, fiado, etc.)
 *  - addDoc para vendas (nunca sobrescreve)
 *  - setDoc para produtos, fiado, financeiro, config, caixa, ponto, comandas
 *  - onSnapshot por coleção (tempo real por módulo)
 *  - Login anônimo Firebase Auth antes de qualquer operação
 *  - Backup diário mantido
 */

import {
  doc,
  collection,
  addDoc,
  setDoc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  query,
  orderBy,
  limit,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

import {
  getAuth,
  signInAnonymously,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

import { getApps } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";

/* ═══════════════════════════════════════════════════════════════════
   CONSTANTS
═══════════════════════════════════════════════════════════════════ */
function _getLojaConfig() {
  try { return JSON.parse(localStorage.getItem('LOJA_CONFIG') || '{}'); }
  catch (e) { return {}; }
}
const _lojaCfg = _getLojaConfig();

function _deriveKey(suffix, fallback) {
  const pid = _lojaCfg.firebase?.projectId;
  if (pid && pid !== 'ch-geladas') {
    const slug = pid.toUpperCase().replace(/-/g, '_').replace(/[^A-Z0-9_]/g, '');
    return 'PDV_' + suffix + '_' + slug;
  }
  return fallback;
}

const STORAGE_KEY     = _deriveKey('DB', 'CH_GELADAS_DB_ENTERPRISE');
const BASE_COL        = 'ch-geladas';
const FIREBASE_WAIT   = 6000;
const BACKUP_DEBOUNCE = 1500;

/* ═══════════════════════════════════════════════════════════════════
   ESTADO INTERNO
═══════════════════════════════════════════════════════════════════ */
let _db            = null;
let _initCalled    = false;
let _backupTimer   = null;
let _unsubscribers = [];
let _isOffline     = false;
let _lastLocalSave = 0;       // timestamp do último save local
const LOCAL_LOCK_MS = 5000;   // ignora snapshot por 5s após save local

/* ═══════════════════════════════════════════════════════════════════
   UI
═══════════════════════════════════════════════════════════════════ */
function _setDot(status) {
  requestAnimationFrame(function() {
    var dot = document.getElementById('syncDot');
    if (!dot) return;
    dot.style.display = 'block';
    var colors = { online:'#10b981', syncing:'#f59e0b', offline:'#ef4444', error:'#ef4444' };
    dot.style.background = colors[status] || '#ef4444';
  });
}

/* ═══════════════════════════════════════════════════════════════════
   BOOT
═══════════════════════════════════════════════════════════════════ */
async function _waitFirebase() {
  if (window.firestoreDB) return window.firestoreDB;
  return new Promise(function(resolve) {
    var t = Date.now();
    (function check() {
      if (window.firestoreDB) return resolve(window.firestoreDB);
      if (Date.now() - t > FIREBASE_WAIT) return resolve(null);
      setTimeout(check, 200);
    })();
  });
}

async function _signIn() {
  try {
    // Usa auth já inicializado pelo firebase.js
    var auth = window.firebaseAuth;
    if (!auth) {
      var apps = getApps();
      if (!apps.length) return;
      auth = getAuth(apps[0]);
    }
    await signInAnonymously(auth);
    console.info('[Sync v11] Auth anonimo OK');
  } catch (err) {
    console.warn('[Sync v11] Auth falhou:', err.message);
  }
}

/* ═══════════════════════════════════════════════════════════════════
   HELPERS
═══════════════════════════════════════════════════════════════════ */
function _col(module) {
  return collection(_db, BASE_COL, 'dados', module);
}
function _docRef(module, id) {
  return doc(_db, BASE_COL, 'dados', module, id || 'main');
}
function _deviceId() {
  var id = localStorage.getItem('CH_DEVICE_ID');
  if (!id) { id = 'dev_' + Math.random().toString(36).slice(2,10); localStorage.setItem('CH_DEVICE_ID', id); }
  return id;
}

/* ═══════════════════════════════════════════════════════════════════
   RESTORE
═══════════════════════════════════════════════════════════════════ */
async function _restoreFirestore() {
  try {
    var db = await _waitFirebase();
    if (!db) { _callInit(); return; }
    _db = db;

    await _signIn();
    _setDot('syncing');

    var state = {};
    try { var raw = localStorage.getItem(STORAGE_KEY); state = raw ? JSON.parse(raw) : {}; } catch(_) {}

    await Promise.allSettled([
      _restoreVendas(state),
      _restoreSingle('produtos',   state, 'estoque'),
      _restoreSingle('fiado',      state, 'fiado'),
      _restoreSingle('financeiro', state, 'financeiro'),
      _restoreSingle('config',     state, 'config'),
      _restoreSingle('caixa',      state, 'caixaTurnos'),
      _restoreSingle('ponto',      state, 'ponto'),
      _restoreSingle('comandas',   state, 'comandas'),
    ]);

    if (typeof Store !== 'undefined' && Object.keys(state).length > 0) {
      Store.setState(state, true);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.assign({}, state, { _updatedAt: Date.now() })));
    }

    _setDot('online');
    _isOffline = false;
    _callInit();
    _startListeners();
    _scheduleDailyBackup();

  } catch (err) {
    console.error('[Sync v11] Restore falhou:', err);
    _setDot('error');
    _callInit();
  }
}

async function _restoreVendas(state) {
  try {
    var q = query(_col('vendas'), orderBy('_ts', 'desc'), limit(500));
    var snap = await getDocs(q);
    if (snap.empty) return;
    var vendas = [];
    snap.forEach(function(d) { vendas.push(Object.assign({}, d.data(), { _firestoreId: d.id })); });
    state.vendas = vendas;
  } catch (err) { console.warn('[Sync v11] restoreVendas:', err.message); }
}

async function _restoreSingle(module, state, stateKey) {
  try {
    var snap = await getDocs(_col(module));
    if (snap.empty) return;
    var mainDoc = null;
    snap.forEach(function(d) { if (d.id === 'main') mainDoc = d; });
    if (mainDoc) {
      var data = mainDoc.data();
      state[stateKey] = data._value !== undefined ? data._value : data;
    } else {
      var arr = [];
      snap.forEach(function(d) { arr.push(Object.assign({}, d.data(), { _firestoreId: d.id })); });
      if (arr.length) state[stateKey] = arr;
    }
  } catch (err) { console.warn('[Sync v11] restore ' + module + ':', err.message); }
}

/* ═══════════════════════════════════════════════════════════════════
   LISTENERS
═══════════════════════════════════════════════════════════════════ */
function _startListeners() {
  _unsubscribers.forEach(function(u) { u(); });
  _unsubscribers = [];
  _listenVendas();
  _listenSingle('produtos',   'estoque');
  _listenSingle('fiado',      'fiado');
  _listenSingle('financeiro', 'financeiro');
  _listenSingle('config',     'config');
  _listenSingle('caixa',      'caixaTurnos');
  _listenSingle('ponto',      'ponto');
  _listenSingle('comandas',   'comandas');
}

function _listenVendas() {
  try {
    var q = query(_col('vendas'), orderBy('_ts', 'desc'), limit(500));
    var unsub = onSnapshot(q, function(snap) {
      if (!snap || snap.empty) return;
      var vendas = [];
      snap.forEach(function(d) { vendas.push(Object.assign({}, d.data(), { _firestoreId: d.id })); });
      if (typeof Store !== 'undefined') {
        // vendas: snapshot só adiciona novas, não sobrescreve
        if (Date.now() - _lastLocalSave < LOCAL_LOCK_MS) return;
        Store.mutate(function(s) { s.vendas = vendas; }, false);
        _saveLocal();
      }
    }, function(err) { console.warn('[Sync v11] snap vendas:', err.message); });
    _unsubscribers.push(unsub);
  } catch (err) { console.warn('[Sync v11] listenVendas:', err.message); }
}

function _listenSingle(module, stateKey) {
  try {
    var unsub = onSnapshot(_col(module), function(snap) {
      if (!snap || snap.empty) return;
      var value;
      var mainDoc = null;
      snap.forEach(function(d) { if (d.id === 'main') mainDoc = d; });
      if (mainDoc) {
        var data = mainDoc.data();
        value = data._value !== undefined ? data._value : data;
      } else {
        var arr = [];
        snap.forEach(function(d) { arr.push(Object.assign({}, d.data(), { _firestoreId: d.id })); });
        value = arr;
      }
      if (typeof Store !== 'undefined' && value !== undefined) {
        // Ignora snapshot se save local aconteceu há menos de LOCAL_LOCK_MS
        if (Date.now() - _lastLocalSave < LOCAL_LOCK_MS) {
          console.info('[Sync v11] snapshot ignorado — save local recente:', module);
          return;
        }
        Store.mutate(function(s) { s[stateKey] = value; }, false);
        _saveLocal();
      }
    }, function(err) { console.warn('[Sync v11] snap ' + module + ':', err.message); });
    _unsubscribers.push(unsub);
  } catch (err) { console.warn('[Sync v11] listen ' + module + ':', err.message); }
}

/* ═══════════════════════════════════════════════════════════════════
   SAVE LOCAL
═══════════════════════════════════════════════════════════════════ */
function _saveLocal() {
  try {
    if (typeof Store === 'undefined') return;
    var state = Object.assign({}, Store.getState(), { _updatedAt: Date.now() });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    _lastLocalSave = Date.now(); // marca lock local
  } catch(_) {}
}

/* ═══════════════════════════════════════════════════════════════════
   PERSIST — chamado pelo app
═══════════════════════════════════════════════════════════════════ */
function persistNow() {
  _saveLocal();
  clearTimeout(_backupTimer);
  _backupTimer = setTimeout(_pushToFirestore, BACKUP_DEBOUNCE);
}

async function _pushToFirestore() {
  if (!_db || _isOffline) return;
  try {
    _setDot('syncing');
    var state = Store.getState();
    await Promise.allSettled([
      _pushProdutos(state.estoque),
      _pushSingle('fiado',      state.fiado),
      _pushSingle('financeiro', state.financeiro),
      _pushSingle('config',     state.config),
      _pushSingle('caixa',      state.caixaTurnos),
      _pushSingle('ponto',      state.ponto),
      _pushComandas(state.comandas),
    ]);
    _setDot('online');
  } catch (err) {
    console.error('[Sync v11] push falhou:', err);
    _setDot('error');
  }
}

async function _pushProdutos(estoque) {
  if (!Array.isArray(estoque)) return;
  await Promise.allSettled(estoque.map(function(p) {
    var id = String(p.id || p._id || p.nome || Math.random());
    return setDoc(_docRef('produtos', id), Object.assign({}, p, { _updatedAt: serverTimestamp(), _device: _deviceId() }), { merge: true });
  }));
}

async function _pushSingle(module, value) {
  if (value === undefined || value === null) return;
  await setDoc(_docRef(module, 'main'), { _value: value, _updatedAt: serverTimestamp(), _device: _deviceId() }, { merge: true });
}

async function _pushComandas(comandas) {
  if (!Array.isArray(comandas)) return;
  await Promise.allSettled(comandas.map(function(c) {
    var id = String(c.id || c._id || Math.random());
    return setDoc(_docRef('comandas', id), Object.assign({}, c, { _updatedAt: serverTimestamp(), _device: _deviceId() }), { merge: true });
  }));
}

/* ═══════════════════════════════════════════════════════════════════
   ADD VENDA — addDoc (nunca sobrescreve)
═══════════════════════════════════════════════════════════════════ */
async function addVenda(venda) {
  if (!_db) return;
  try {
    await addDoc(_col('vendas'), Object.assign({}, venda, {
      _ts: serverTimestamp(),
      _device: _deviceId(),
      _version: 1,
    }));
    console.info('[Sync v11] Venda salva OK');
  } catch (err) {
    console.error('[Sync v11] addVenda falhou:', err);
  }
}

/* ═══════════════════════════════════════════════════════════════════
   BACKUP DIÁRIO
═══════════════════════════════════════════════════════════════════ */
function _scheduleDailyBackup() {
  setTimeout(_dailyBackup, 10000);
}

async function _dailyBackup() {
  try {
    var today = new Date().toISOString().slice(0,10);
    if (localStorage.getItem('CH_LAST_DAILY_BACKUP') === today) return;
    if (!_db) return;
    var state = typeof Store !== 'undefined' ? Store.getState() : {};
    await setDoc(doc(_db, 'ch_geladas_backups', today), { data: state, _ts: serverTimestamp(), _device: _deviceId() });
    localStorage.setItem('CH_LAST_DAILY_BACKUP', today);
    console.info('[Sync v11] Backup diario OK:', today);
  } catch (err) { console.warn('[Sync v11] backup falhou:', err.message); }
}

/* ═══════════════════════════════════════════════════════════════════
   INIT
═══════════════════════════════════════════════════════════════════ */
function _callInit() {
  if (_initCalled) return;
  _initCalled = true;
  if (typeof window.CH_INIT === 'function') window.CH_INIT();
}

setTimeout(function() { if (!_initCalled) _callInit(); }, FIREBASE_WAIT + 2000);
window.addEventListener('beforeunload', function() { _saveLocal(); });

_restoreFirestore();

window.SyncService = Object.freeze({
  persistNow: persistNow,
  persist:    persistNow,
  addVenda:   addVenda,
  deviceId:   _deviceId,
  isOffline:  function() { return _isOffline; },
});

// Bridge para app-core.js — chama persistNow quando SyncService.persist() dispara
window.CH_BACKUP = persistNow;
