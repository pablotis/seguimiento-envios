// La fuente del insumo en el sitio público (GitHub Pages): baja estado.cifrado.json y lo descifra en el navegador.
// La página pide la clave una vez. De lo que se escribe sale la clave de cifrado con PBKDF2 (la sal y las vueltas vienen en el
// archivo publicado); en el dispositivo queda guardada la clave de cifrado, no lo que se escribió. También entra un enlace que
// trae la clave de cifrado después del # (la parte de una dirección que el navegador no le manda al servidor): se guarda y se
// saca de la barra de direcciones.
// La app (app.js) no sabe nada de esto: llama a window.FUENTE_ESTADO() y pinta lo que devuelve.
(function () {
  'use strict';

  var ARCHIVO = 'estado.cifrado.json';
  var GUARDADA = 'seguimiento-envios-clave';
  var FORMA_CLAVE = /^(?:\S*#)?([A-Za-z0-9_-]{43})$/;   // 32 bytes en base64url, sola o al final de un enlace
  var PEDIDO = 'Para ver el seguimiento, escribí la clave.';
  var enMemoria = '';        // por si el navegador no deja guardar (modo privado)
  var escrita = '';          // lo que se escribió en el formulario, hasta que se prueba
  var ultimo = { iv: '', estado: null };

  function guardar(k) { enMemoria = k; try { localStorage.setItem(GUARDADA, k); } catch (e) { /* queda en memoria */ } }
  function clave() { try { return localStorage.getItem(GUARDADA) || enMemoria; } catch (e) { return enMemoria; } }
  function olvidar() { enMemoria = ''; ultimo = { iv: '', estado: null }; try { localStorage.removeItem(GUARDADA); } catch (e) { /* nada */ } }
  function sacarClave(texto) { var m = FORMA_CLAVE.exec((texto || '').trim()); return m ? m[1] : ''; }

  // La clave del enlace: se guarda y se borra de la dirección, para que no quede en el historial ni en una captura.
  var delEnlace = sacarClave(location.hash);
  if (delEnlace) {
    guardar(delEnlace);
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
  }

  function bytes(b64url) {
    var s = b64url.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = atob(s), a = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return a;
  }
  function b64url(a) {
    var bin = '';
    for (var i = 0; i < a.length; i++) bin += String.fromCharCode(a[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // La misma cuenta que pages.py: sin espacios en las puntas, acentos en una sola forma, PBKDF2-SHA256.
  function derivar(texto, kdf) {
    if (!kdf || kdf.alg !== 'PBKDF2-SHA256') return Promise.resolve('');
    var frase = new TextEncoder().encode(texto.trim().normalize('NFC'));
    return crypto.subtle.importKey('raw', frase, 'PBKDF2', false, ['deriveBits']).then(function (m) {
      return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(kdf.sal), iterations: kdf.vueltas }, m, 256);
    }).then(function (b) { return b64url(new Uint8Array(b)); });
  }

  function pedirClave(mensaje) {
    var caja = document.getElementById('acceso');
    if (!caja) return;
    caja.textContent = '';
    caja.className = 'acceso';
    var p = document.createElement('p');
    p.textContent = mensaje;
    var f = document.createElement('form');
    var campo = document.createElement('input');
    campo.type = 'password';
    campo.autocomplete = 'current-password';
    campo.spellcheck = false;
    campo.setAttribute('autocapitalize', 'off');
    campo.setAttribute('autocorrect', 'off');
    campo.setAttribute('aria-label', 'Clave de acceso');
    campo.placeholder = 'Clave';
    var boton = document.createElement('button');
    boton.type = 'submit';
    boton.className = 'boton';
    boton.textContent = 'Entrar';
    var ver = document.createElement('label');
    ver.className = 'acceso-ver';
    var tilde = document.createElement('input');
    tilde.type = 'checkbox';
    tilde.addEventListener('change', function () { campo.type = tilde.checked ? 'text' : 'password'; });
    ver.appendChild(tilde);
    ver.appendChild(document.createTextNode(' Mostrar lo que escribo'));
    f.appendChild(campo);
    f.appendChild(boton);
    f.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var v = campo.value.trim();
      if (!v) return;
      var k = sacarClave(v);
      if (k) guardar(k); else escrita = v;
      boton.disabled = true;
      boton.textContent = 'Abriendo…';
      if (window.recargarEstado) window.recargarEstado();
    });
    caja.appendChild(p);
    caja.appendChild(f);
    caja.appendChild(ver);
    caja.hidden = false;
    window.SIN_INSUMO = '';
  }

  window.FUENTE_ESTADO = function () {
    var k = clave();
    if (!k && !escrita) { pedirClave(PEDIDO); return Promise.resolve(null); }
    if (!window.crypto || !window.crypto.subtle || typeof DecompressionStream === 'undefined') {
      window.SIN_INSUMO = 'Este navegador no puede abrir el seguimiento: hace falta uno más nuevo.';
      return Promise.resolve(null);
    }
    var porEscrita = !k;
    // no-cache: el navegador pregunta si cambió y, si no, no vuelve a bajarlo.
    return fetch(ARCHIVO, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('no se pudo bajar el seguimiento (' + r.status + ')');
      return r.json();
    }).then(function (c) {
      if (k && c.iv === ultimo.iv && ultimo.estado) return ultimo.estado;
      var texto = escrita;
      escrita = '';
      return (k ? Promise.resolve(k) : derivar(texto, c.kdf)).then(function (kk) {
        if (!kk) { pedirClave('Esta página se abre con su enlace completo: pedilo y abrilo, o pegalo acá.'); return null; }
        return crypto.subtle.importKey('raw', bytes(kk), 'AES-GCM', false, ['decrypt']).then(function (llave) {
          return crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(c.iv) }, llave, bytes(c.datos));
        }).then(function (plano) {
          return new Response(new Blob([plano]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
        }, function () {
          // AES-GCM no descifra con otra clave: o se escribió mal, o la guardada es de antes de un cambio de clave.
          olvidar();
          pedirClave(porEscrita ? 'Esa clave no es correcta. Probá de nuevo.' : 'La clave cambió: escribí la nueva.');
          return null;
        }).then(function (plano) {
          if (plano === null) return null;
          guardar(kk);
          var caja = document.getElementById('acceso');
          if (caja) caja.hidden = true;
          ultimo = { iv: c.iv, estado: JSON.parse(plano) };
          return ultimo.estado;
        });
      });
    });
  };

  document.addEventListener('click', function (ev) {
    if (!ev.target || ev.target.id !== 'olvidar') return;
    ev.preventDefault();
    olvidar();
    location.reload();
  });
})();
