/**
 * @fileoverview CH Geladas — Device Authentication
 * @version 1.0.0
 *
 * Medidas profissionais implementadas:
 *  1️⃣  Apenas 1 aparelho registra vendas (PDV)
 *  2️⃣  Outro aparelho apenas admin (Controle)
 *  3️⃣  Login por email: pdv@chgeladas | admin@chgeladas
 *
 * Fluxo:
 *  Primeiro uso  → Tela de configuração do dispositivo
 *  Usos seguintes → Tela de login com email + senha
 *  Login OK       → Aplica classe device-pdv ou device-admin ao body
 */

'use strict';

const DeviceAuth = (() => {
  /* ═══════════════════════════════════════════════════════
     CONSTANTES
  ═══════════════════════════════════════════════════════ */
  const MODE_KEY  = 'CH_DEVICE_MODE';       // 'pdv' | 'admin'
  const HASH_KEY  = 'CH_DEVICE_PASS_HASH';  // SHA-256 da senha
  const SETUP_KEY = 'CH_DEVICE_CONFIGURED'; // flag de setup feito

  const EMAIL = {
    pdv:   'pdv@chgeladas',
    admin: 'admin@chgeladas',
  };

  /* ═══════════════════════════════════════════════════════
     UTILITÁRIOS
  ═══════════════════════════════════════════════════════ */
  async function _sha256(str) {
    const buf = await crypto.subtle.digest(
      'SHA-256', new TextEncoder().encode(str)
    );
    return Array.from(new Uint8Array(buf))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }

  function _getMode() {
    return localStorage.getItem(MODE_KEY); // null | 'pdv' | 'admin'
  }

  function _isConfigured() {
    return !!localStorage.getItem(SETUP_KEY);
  }

  /* ═══════════════════════════════════════════════════════
     APLICAR MODO AO BODY
  ═══════════════════════════════════════════════════════ */
  function _applyMode(mode) {
    document.body.classList.remove('device-pdv', 'device-admin');
    document.body.classList.add(`device-${mode}`);
    window.CH_DEVICE_MODE = mode;

    // Badge de modo no header (se existir)
    const badge = document.getElementById('deviceModeBadge');
    if (badge) {
      badge.textContent = mode === 'admin' ? '🖥 Admin' : '📱 PDV';
      badge.className   = `badge ${mode === 'admin' ? 'b-blue' : 'b-purple'}`;
      badge.style.display = 'inline-flex';
    }
  }

  /* ═══════════════════════════════════════════════════════
     SETUP — primeira configuração do dispositivo
  ═══════════════════════════════════════════════════════ */
  function _showSetup() {
    const el = document.getElementById('deviceSetupScreen');
    if (el) el.style.display = 'flex';
  }

  function _hideSetup() {
    const el = document.getElementById('deviceSetupScreen');
    if (el) el.style.display = 'none';
  }

  // Chamado pelos botões PDV / Admin no setup
  window.deviceSetupSelectMode = function (mode) {
    window._pendingMode = mode;
    document.querySelectorAll('.setup-mode-card').forEach(c => {
      c.classList.remove('ring-2', 'ring-blue-500', 'bg-blue-500/10');
    });
    const card = document.getElementById(`setupCard_${mode}`);
    if (card) card.classList.add('ring-2', 'ring-blue-500', 'bg-blue-500/10');

    const emailEl = document.getElementById('setupEmailHint');
    if (emailEl) emailEl.textContent = EMAIL[mode];

    const pwSection = document.getElementById('setupPasswordSection');
    if (pwSection) pwSection.style.display = 'block';
  };

  // Chamado pelo botão "Confirmar" no setup
  window.deviceSetupConfirm = async function () {
    const mode  = window._pendingMode;
    const pass1 = document.getElementById('setupPass1')?.value || '';
    const pass2 = document.getElementById('setupPass2')?.value || '';
    const errEl = document.getElementById('setupError');

    const showErr = (msg) => { if (errEl) { errEl.textContent = msg; errEl.style.display = 'block'; } };

    if (!mode)        { showErr('Selecione PDV ou Admin'); return; }
    if (pass1.length < 6) { showErr('Senha mínimo 6 caracteres'); return; }
    if (pass1 !== pass2)  { showErr('Senhas não coincidem');      return; }

    const hash = await _sha256(pass1);
    localStorage.setItem(MODE_KEY,  mode);
    localStorage.setItem(HASH_KEY,  hash);
    localStorage.setItem(SETUP_KEY, '1');

    _hideSetup();
    _applyMode(mode);
    _updateLoginUI(mode);
  };

  /* ═══════════════════════════════════════════════════════
     LOGIN — tela de acesso (runs every time)
  ═══════════════════════════════════════════════════════ */
  function _updateLoginUI(mode) {
    // Preenche email (readonly)
    const emailEl = document.getElementById('loginEmailDisplay');
    if (emailEl) emailEl.textContent = EMAIL[mode] || `${mode}@chgeladas`;

    // Badge do modo
    const badgeEl = document.getElementById('loginModeBadge');
    if (badgeEl) {
      badgeEl.textContent = mode === 'admin' ? '🖥 Controle (Admin)' : '📱 PDV (Vendas)';
      badgeEl.className   = `badge text-[9px] ${mode === 'admin' ? 'b-blue' : 'b-purple'}`;
    }

    // Adapta campo de PIN para senha livre
    const pin = document.getElementById('pinInput');
    if (pin) {
      pin.placeholder   = '••••••';
      pin.type          = 'password';
      pin.maxLength     = 64;
      pin.inputMode     = 'text';
      pin.autocomplete  = 'current-password';
      pin.removeAttribute('pattern');
      // Remove auto-check de 3/5 dígitos
      pin.removeAttribute('oninput');
      pin.setAttribute('oninput', ''); // neutraliza checkPin
    }
  }

  /* ═══════════════════════════════════════════════════════
     VALIDAÇÃO DO LOGIN
  ═══════════════════════════════════════════════════════ */
  async function validateLogin(password) {
    const stored = localStorage.getItem(HASH_KEY);
    if (!stored) return false;
    const hash = await _sha256(String(password));
    return hash === stored;
  }

  /* ═══════════════════════════════════════════════════════
     RESET DO DISPOSITIVO (botão oculto)
  ═══════════════════════════════════════════════════════ */
  window.deviceReset = function () {
    const pin = prompt('PIN de reset (confirme com o administrador):');
    if (!pin) return;
    // qualquer senha válida do dispositivo também permite reset
    _sha256(pin).then(h => {
      if (h === localStorage.getItem(HASH_KEY)) {
        localStorage.removeItem(MODE_KEY);
        localStorage.removeItem(HASH_KEY);
        localStorage.removeItem(SETUP_KEY);
        location.reload();
      } else {
        alert('PIN incorreto');
      }
    });
  };

  /* ═══════════════════════════════════════════════════════
     BOOT — decide setup vs login
  ═══════════════════════════════════════════════════════ */
  function boot() {
    const ready = () => {
      const mode = _getMode();

      if (!mode || !_isConfigured()) {
        _showSetup();
        return;
      }

      _applyMode(mode);
      _updateLoginUI(mode);
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', ready);
    } else {
      ready();
    }
  }

  /* ═══════════════════════════════════════════════════════
     API PÚBLICA
  ═══════════════════════════════════════════════════════ */
  return Object.freeze({
    boot,
    validateLogin,
    getMode: _getMode,
    applyMode: _applyMode,
    EMAIL,
  });
})();

// Auto-inicializa
DeviceAuth.boot();
window.DeviceAuth = DeviceAuth;

/* ═══════════════════════════════════════════════════════
   HELPERS GLOBAIS PARA O SETUP SCREEN (chamados via onclick no HTML)
═══════════════════════════════════════════════════════ */
let _setupSelectedMode = null;

window.deviceSetupSelectMode = function(mode) {
  _setupSelectedMode = mode;
  // visual feedback
  document.querySelectorAll('.setup-mode-card').forEach(function(el) {
    el.style.borderColor = 'rgba(255,255,255,0.1)';
    el.style.background = 'rgba(15,23,42,1)';
  });
  const card = document.getElementById('setupCard_' + mode);
  if (card) {
    card.style.borderColor = '#3b82f6';
    card.style.background = 'rgba(59,130,246,0.1)';
  }
  // mostra seção de senha
  const sec = document.getElementById('setupPasswordSection');
  if (sec) sec.style.display = 'block';
  // mostra email hint
  const hint = document.getElementById('setupEmailHint');
  if (hint) hint.textContent = DeviceAuth.EMAIL[mode] || '';
};

window.deviceSetupConfirm = function() {
  const err = document.getElementById('setupError');
  const p1 = document.getElementById('setupPass1');
  const p2 = document.getElementById('setupPass2');
  if (!_setupSelectedMode) {
    if (err) { err.textContent = 'Escolha um modo (PDV ou Admin).'; err.style.display = 'block'; }
    return;
  }
  if (!p1.value || p1.value.length < 6) {
    if (err) { err.textContent = 'Senha deve ter no mínimo 6 caracteres.'; err.style.display = 'block'; }
    return;
  }
  if (p1.value !== p2.value) {
    if (err) { err.textContent = 'As senhas não coincidem.'; err.style.display = 'block'; }
    return;
  }
  // Salva via SHA-256
  async function sha256(msg) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(msg));
    return Array.from(new Uint8Array(buf)).map(function(b) { return b.toString(16).padStart(2,'0'); }).join('');
  }
  sha256(p1.value).then(function(hash) {
    localStorage.setItem('CH_DEVICE_MODE', _setupSelectedMode);
    localStorage.setItem('CH_DEVICE_PASS_HASH', hash);
    localStorage.setItem('CH_DEVICE_CONFIGURED', '1');
    // Esconde setup, aplica modo
    const setup = document.getElementById('deviceSetupScreen');
    if (setup) setup.style.display = 'none';
    DeviceAuth.applyMode(_setupSelectedMode);
    // Mostra lock screen normalmente
    const lock = document.getElementById('lock');
    if (lock) {
      lock.style.display = 'flex';
      lock.style.justifyContent = 'center';
      lock.style.alignItems = 'center';
    }
  });
};
