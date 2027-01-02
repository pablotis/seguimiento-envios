// La página del seguimiento de envíos (TAB-03): solo pinta estado/estado.js, el insumo que arma scripts/seguimiento_envios.R. No
// calcula nada del negocio.
// El insumo se carga como <script> y no con fetch(): abierta desde el disco, una página no puede leer un .json local.
// En el sitio público (GitHub Pages) el insumo viaja cifrado: ahí pages/descifrar.js define window.FUENTE_ESTADO y la app lee de él.
// Cada minuto vuelve a pedirlo y, si cambió `generado`, repinta conservando lo que estaba abierto, el filtro y el scroll.
(function () {
  'use strict';

  var ESQUEMA = 1;
  var INSUMO = '../estado/estado.js';
  var CADA_MS = 60 * 1000;
  var VIEJO_MIN = 45;    // el job corre cada diez minutos: con más de 45, algo no está corriendo

  var ETIQUETAS = { enviado: 'Enviado', parcial: 'Parcial', observado: 'Con observación', no_salio: 'No salió', pendiente: 'Pendiente',
                    pausado: 'Pausado', no_oficial: 'No es oficial', no_tocaba: 'No tocaba', sin_dato: 'Sin dato' };
  var GLIFOS = { enviado: '✓', parcial: '◐', observado: '◐', no_salio: '✕', pendiente: '…', pausado: '‖', no_oficial: '–',
                 no_tocaba: '–', sin_dato: '?' };
  var GRUPOS = [['diario', 'Diarios'], ['semanal', 'Semanales'], ['mensual', 'Mensuales']];

  var actual = null;        // el estado pintado
  var filtro = 'todos';
  var tieneCascara = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.fito);

  // ---- Utilidades -------------------------------------------------------------------------------------------------------------

  // Arma un elemento. Los textos entran siempre como nodos de texto: nada del insumo se interpreta como HTML.
  function el(etiqueta, attrs) {
    var e = document.createElement(etiqueta);
    Object.keys(attrs || {}).forEach(function (k) {
      if (attrs[k] === null || attrs[k] === undefined || attrs[k] === false) return;
      if (k === 'class') e.className = attrs[k]; else e.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) agregar(e, arguments[i]);
    return e;
  }
  function agregar(e, hijo) {
    if (hijo === null || hijo === undefined || hijo === false || hijo === '') return;
    if (Array.isArray(hijo)) { hijo.forEach(function (h) { agregar(e, h); }); return; }
    e.appendChild(typeof hijo === 'string' || typeof hijo === 'number' ? document.createTextNode(String(hijo)) : hijo);
  }
  function mayuscula(t) { return t ? t.charAt(0).toUpperCase() + t.slice(1) : t; }
  function dma(iso) { var p = String(iso).slice(0, 10).split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function dm(iso) { var p = String(iso).slice(0, 10).split('-'); return p[2] + '/' + p[1]; }
  function horaDe(iso) { var d = new Date(iso); return isNaN(d) ? '' : dm(iso) + ' ' + String(iso).slice(11, 16); }
  function minutosDesde(iso) { var d = new Date(iso); return isNaN(d) ? null : Math.round((Date.now() - d.getTime()) / 60000); }
  function hace(min) {
    if (min === null) return '';
    if (min < 1) return 'recién';
    if (min < 60) return 'hace ' + min + ' min';
    if (min < 48 * 60) return 'hace ' + Math.floor(min / 60) + ' h ' + (min % 60) + ' min';
    return 'hace ' + Math.floor(min / 1440) + ' días';
  }

  function chip(estado) {
    return el('span', { class: 'chip ' + estado }, el('span', { class: 'glifo', 'aria-hidden': 'true' }, GLIFOS[estado]), ETIQUETAS[estado]);
  }
  function chipDeclarado(estado) {
    if (!estado) return el('span', { class: 'tag neutro' }, 'sin declarar');
    return el('span', { class: 'tag ' + (estado === 'activo' ? 'activo' : 'neutro') }, estado.replace('_', ' '));
  }
  function cuenta(n) { return el('span', { class: 'cuenta' }, String(n)); }

  // ---- El detalle que se abre -------------------------------------------------------------------------------------------------

  function dato(rotulo, contenido) {
    if (contenido === '' || contenido === null || contenido === undefined) return null;
    return [el('dt', {}, rotulo), el('dd', {}, contenido)];
  }
  function tablaRegistro(filas) {
    if (!filas || filas.length === 0) return 'Sin filas: el registro no existe o está vacío.';
    return el('table', { class: 'registro' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Hora'), el('th', {}, 'Resultado'), el('th', {}, 'Detalle'))),
      el('tbody', {}, filas.map(function (f) {
        return el('tr', {}, el('td', { class: 'mono' }, f.hora), el('td', { class: 'mono' }, f.resultado), el('td', {}, f.detalle));
      })));
  }
  // Los disparos del timer de un período: cuándo corrió, cómo terminó y qué hizo con el envío.
  function listaDisparos(disparos, despues) {
    if (!disparos || disparos.length === 0) return '';
    var cola = despues > 0 ? el('li', { class: 'suave disparo-linea' }, despues === 1 ? 'Y una corrida más, con el correo ya enviado.'
      : 'Y ' + despues + ' corridas más, con el correo ya enviado.') : null;
    return el('ul', { class: 'disparos' }, disparos.map(function (d) {
      return el('li', { class: 'disparo-linea' }, el('span', { class: 'mono' }, d.hora),
        el('span', { class: 'disparo-efecto ' + claseEfecto(d.efecto) }, d.efecto),
        el('span', { class: 'suave' }, d.termino + (d.segundos !== null && d.segundos !== undefined ? ' · ' + d.segundos + ' s' : '')));
    }), cola);
  }
  function claseEfecto(efecto) {
    return efecto === 'Mandó el correo' ? 'bien' : (efecto === 'Intentó mandar y falló' || efecto === 'Intento sin confirmar') ? 'mal' : '';
  }
  function cuandoSalio(o) { return [o.cuando, o.llega, o.formato].filter(Boolean).join(' · '); }
  function detalle(o) {
    var sinRegistro = ['pausado', 'no_oficial', 'no_tocaba', 'sin_dato'].indexOf(o.estado) >= 0;
    return el('dl', { class: 'detalle' },
      dato(o.estado === 'no_salio' ? 'Por qué no salió' : 'Qué pasó', o.breve),
      dato(o.estado === 'pausado' || o.estado === 'no_oficial' ? 'Motivo declarado' : 'Lo que dice el registro', o.detalle),
      dato('Lo que vio la corrida', o.locales),
      dato('La corrida del timer', o.corrida),
      dato('Disparos del timer', listaDisparos(o.disparos, o.disparos_despues || 0)),
      dato('Aviso de que no salió', o.aviso),
      dato('Qué sigue', o.sigue),
      dato('Cuándo salió', cuandoSalio(o)),
      sinRegistro ? null : dato('Registro', tablaRegistro(o.registro)),
      dato('Archivo', el('code', {}, o.archivo)));
  }
  function idDe(prefijo, o) { return prefijo + '|' + o.clave + '|' + o.clave_periodo; }
  function tarjeta(o) {
    return el('details', { class: 'caso ' + o.estado, 'data-id': idDe('caso', o) },
      el('summary', {}, chip(o.estado), el('span', { class: 'caso-titulo' }, o.nombre + ' ' + o.periodo), el('span', { class: 'caso-breve' }, o.breve)),
      detalle(o));
  }

  // ---- Todos los envíos -------------------------------------------------------------------------------------------------------

  function filaEnvio(e, suyos) {   // `suyos`: sus períodos, del más nuevo al más viejo
    var ultimo = suyos[0];
    var paraMirar = suyos.some(function (o) { return ['no_salio', 'parcial', 'observado'].indexOf(o.estado) >= 0; });
    var conteo = {};
    suyos.forEach(function (o) { conteo[o.estado] = (conteo[o.estado] || 0) + 1; });
    var resumenTira = Object.keys(conteo).map(function (k) { return conteo[k] + ' ' + ETIQUETAS[k].toLowerCase(); }).join(', ');
    var tira = suyos.slice().reverse().map(function (o) {
      var titulo = mayuscula(o.periodo.replace(/^de la |^del |^de /, '')) + ' · ' + ETIQUETAS[o.estado] + (o.cuando ? ' · ' + o.cuando : '');
      return el('span', { class: 'celda ' + o.estado, title: titulo }, GLIFOS[o.estado]);
    });
    var esCorreo = e.canal === 'correo';
    return el('details', { class: 'envio', 'data-id': 'envio|' + e.clave, 'data-activo': e.declarado === 'activo' ? '1' : '0', 'data-mirar': paraMirar ? '1' : '0' },
      el('summary', {},
        el('span', { class: 'envio-nombre' }, e.nombre),
        el('span', { class: 'envio-declarado' }, chipDeclarado(e.declarado)),
        el('span', { class: 'envio-ultimo' },
          !esCorreo ? el('span', { class: 'suave' }, 'Fuera del correo: sin registro acá')
            : !ultimo ? el('span', { class: 'suave' }, 'Sin períodos en la ventana')
            : [chip(ultimo.estado), el('span', { class: 'suave' }, ' ' + ultimo.periodo + (ultimo.cuando ? ' · salió el ' + ultimo.cuando : ''))]),
        el('span', { class: 'tira', role: 'img', 'aria-label': suyos.length + ' períodos: ' + resumenTira }, tira)),
      el('div', { class: 'envio-cuerpo' },
        el('p', { class: 'declaracion' },
          el('strong', {}, mayuscula((e.declarado || 'sin declarar').replace('_', ' ')) + (e.desde ? ' desde el ' + dma(e.desde) : '')),
          e.quien ? ' · ' + e.quien : '', e.motivo ? [el('br', {}), e.motivo] : ''),
        !esCorreo ? null
          : suyos.length === 0 ? el('p', { class: 'suave' }, 'No le tocó ningún período en la ventana.')
          : el('ul', { class: 'periodos' }, suyos.map(function (o) {
              if (o.estado === 'enviado') {
                return el('li', {}, el('div', { class: 'periodo-linea' }, chip(o.estado),
                  el('span', { class: 'periodo-nombre' }, mayuscula(o.periodo)), el('span', { class: 'suave' }, cuandoSalio(o))));
              }
              return el('li', {}, el('details', { class: 'periodo', 'data-id': idDe('periodo', o) },
                el('summary', {}, chip(o.estado), el('span', { class: 'periodo-nombre' }, mayuscula(o.periodo)), el('span', { class: 'suave' }, o.breve)),
                detalle(o)));
            }))));
  }
  function grupoEnvios(titulo, lista, periodosDe) {
    if (lista.length === 0) return null;
    lista = lista.slice().sort(function (a, b) {
      return (a.declarado !== 'activo') - (b.declarado !== 'activo') || a.nombre.localeCompare(b.nombre, 'es');
    });
    var activos = lista.filter(function (e) { return e.declarado === 'activo'; }).length;
    return el('div', { class: 'grupo' }, el('h3', {}, titulo, el('span', { class: 'cuenta' }, lista.length + ', ' + activos + ' activos')),
            el('div', { class: 'lista-envios' }, lista.map(function (e) { return filaEnvio(e, periodosDe[e.clave] || []); })));
  }

  function tile(rotulo, valor, nota, clase) {
    return el('div', { class: 'tile ' + (clase || '') }, el('div', { class: 'tile-rotulo' }, rotulo),
      el('div', { class: 'tile-valor' }, String(valor)), nota ? el('div', { class: 'tile-nota' }, nota) : null);
  }

  // ---- Pintar -----------------------------------------------------------------------------------------------------------------

  function pintarCabecera(s) {
    var meta = document.getElementById('meta');
    var avisos = document.getElementById('avisos');
    avisos.textContent = '';
    if (!s) { meta.textContent = 'Sin insumo'; return; }
    var min = minutosDesde(s.generado);
    var origen = { servidor: 'registros del servidor', copia: 'copia del servidor', local: 'data/ de esta máquina' }[s.fuente.origen] || s.fuente.origen;
    meta.textContent = 'Actualizado ' + horaDe(s.generado) + ' (' + hace(min) + ') · ventana del ' + dm(s.ventana.desde) + ' al ' + dma(s.ventana.hasta) +
      ' · ' + origen + ' hasta el ' + dma(s.cobertura);
    if (min !== null && min > VIEJO_MIN) {
      avisos.appendChild(el('p', { class: 'aviso grave' }, el('strong', {}, 'Ojo: '),
        'el insumo es de ' + hace(min) + '. El flujo que lo rearma no está corriendo: mirá actualizar.log en la carpeta del insumo o corré scripts/seguimiento_actualizar.sh.'));
    }
    if (s.fuente.origen !== 'servidor') {
      avisos.appendChild(el('p', { class: 'aviso' }, el('strong', {}, 'Sin servidor: '),
        (s.fuente.detalle || 'no se trajeron los registros') + '. ' +
        (s.fuente.traido ? 'Lo que se ve es lo traído el ' + horaDe(s.fuente.traido) + '.' : 'Se usa lo que hay en esta máquina.')));
    }
    if (s.atrasado) {
      avisos.appendChild(el('p', { class: 'aviso' }, el('strong', {}, 'Registros atrasados: '),
        'llegan al ' + dma(s.cobertura) + '. Lo posterior figura "Sin dato".'));
    }
  }

  function pintar(s) {
    var app = document.getElementById('app');
    var abiertos = Array.prototype.map.call(document.querySelectorAll('details[open][data-id]'), function (d) { return d.getAttribute('data-id'); });
    var scroll = window.scrollY;
    app.textContent = '';
    pintarCabecera(s);
    if (!s) {
      // Con el pedido de la clave a la vista (SIN_INSUMO vacío) no hace falta decir nada más.
      if (window.FUENTE_ESTADO) { if (window.SIN_INSUMO) app.appendChild(el('div', { class: 'sin-insumo' }, window.SIN_INSUMO)); }
      else app.appendChild(el('div', { class: 'sin-insumo' }, el('strong', {}, 'Todavía no hay insumo. '),
        'Corré ', el('code', {}, 'bash scripts/seguimiento_actualizar.sh'), ' en el proyecto para generarlo.'));
      return;
    }
    if (s.esquema !== ESQUEMA) {
      app.appendChild(el('div', { class: 'sin-insumo' }, 'El insumo tiene el esquema ' + s.esquema + ' y esta app conoce el ' + ESQUEMA + ': hay que actualizar la app.'));
      return;
    }
    var r = s.resumen;
    var de = function (estados) { return s.periodos.filter(function (o) { return estados.indexOf(o.estado) >= 0; }); };
    var noSalieron = de(['no_salio']), pendientes = de(['pendiente']), conAlgo = de(['parcial', 'observado']);
    var disparosHoy = s.disparos_hoy || [];
    var periodosDe = {};
    s.periodos.forEach(function (o) { (periodosDe[o.clave] = periodosDe[o.clave] || []).push(o); });
    var presentes = Object.keys(ETIQUETAS).filter(function (k) { return s.periodos.some(function (o) { return o.estado === k; }); });
    var correo = s.envios.filter(function (e) { return e.canal === 'correo'; });
    var otros = s.envios.filter(function (e) { return e.canal !== 'correo'; });

    agregar(app, [
      el('section', { class: 'tiles' },
        tile('Debían salir', r.debian, 'en ' + s.ventana.dias + ' días'),
        tile('Salieron', r.salieron, r.con_observacion > 0 ? r.con_observacion + ' parciales o con observación' : 'todos completos'),
        tile('No salieron', r.no_salieron, r.no_salieron === 0 ? 'nada para mirar' : 'con el porqué abajo', r.no_salieron > 0 ? 'mal' : ''),
        tile('Pendientes hoy', r.pendientes, 'todavía tienen intento'),
        tile('Envíos activos', r.activos, 'de ' + r.por_correo + ' por correo; ' + r.pausados + ' pausados')),
      el('section', {},
        el('h2', {}, 'Debían salir y no salieron', cuenta(noSalieron.length)),
        noSalieron.length === 0 ? el('p', { class: 'vacio' }, 'Nada para mirar: todo lo que debía salir en la ventana, salió.')
          : [el('p', { class: 'suave' }, 'Del más nuevo al más viejo. Tocá un caso para ver el detalle.'), el('div', { class: 'casos' }, noSalieron.map(tarjeta))],
        pendientes.length > 0 ? [el('h3', {}, 'Pendientes de hoy', cuenta(pendientes.length)), el('div', { class: 'casos' }, pendientes.map(tarjeta))] : null,
        disparosHoy.length > 0 ? el('details', { class: 'plegado', 'data-id': 'plegado|disparos_hoy' },
          el('summary', {}, 'Disparos de hoy', cuenta(disparosHoy.length)),
          el('div', { class: 'lista-envios' }, disparosHoy.map(function (d) {
            return el('div', { class: 'disparo-hoy' }, el('span', { class: 'mono' }, d.hora), el('span', { class: 'disparo-unidad' }, d.unidad),
              el('span', { class: 'suave' }, d.termino + (d.segundos !== null && d.segundos !== undefined ? ' · ' + d.segundos + ' s' : '')),
              el('span', { class: 'disparo-envios' }, d.envios.length === 0 ? el('span', { class: 'suave' }, 'Sin envíos activos en esta unit')
                : d.envios.map(function (x) { return el('div', {}, el('span', { class: 'disparo-efecto ' + claseEfecto(x.efecto) }, x.efecto), ' ', x.nombre); })));
          }))) : null,
        conAlgo.length > 0 ? el('details', { class: 'plegado', 'data-id': 'plegado|con_algo' },
          el('summary', {}, 'Salieron parciales o con observación', cuenta(conAlgo.length)), el('div', { class: 'casos' }, conAlgo.map(tarjeta))) : null),
      el('section', {},
        el('h2', {}, 'Todos los envíos', cuenta(s.envios.length)),
        el('div', { class: 'barra' },
          el('div', { class: 'filtros', role: 'group', 'aria-label': 'Filtrar envíos' },
            [['todos', 'Todos'], ['activos', 'Activos'], ['mirar', 'Con algo para mirar']].map(function (f) {
              return el('button', { type: 'button', class: 'pill' + (f[0] === filtro ? ' activa' : ''), 'data-filtro': f[0] }, f[1]);
            })),
          el('div', { class: 'leyenda' }, presentes.map(function (k) {
            return el('span', { class: 'leyenda-item' }, el('span', { class: 'celda ' + k }, GLIFOS[k]), ETIQUETAS[k]);
          }))),
        el('p', { class: 'suave' }, 'Cada cuadrado es un período, del más viejo al más nuevo. Tocá un envío para ver cada período y su motivo.'),
        GRUPOS.map(function (g) { return grupoEnvios(g[1], correo.filter(function (e) { return e.producto === g[0]; }), periodosDe); }),
        grupoEnvios('Otros canales', otros, periodosDe))
    ]);

    abiertos.forEach(function (id) {
      var d = document.querySelector('details[data-id="' + id.replace(/"/g, '\\"') + '"]');
      if (d) d.open = true;
    });
    aplicarFiltro();
    window.scrollTo(0, scroll);
  }

  function aplicarFiltro() {
    Array.prototype.forEach.call(document.querySelectorAll('.pill'), function (b) { b.classList.toggle('activa', b.getAttribute('data-filtro') === filtro); });
    Array.prototype.forEach.call(document.querySelectorAll('.envio'), function (e) {
      e.hidden = !(filtro === 'todos' || (filtro === 'activos' && e.getAttribute('data-activo') === '1') ||
                   (filtro === 'mirar' && e.getAttribute('data-mirar') === '1'));
    });
    // Un grupo sin ningún envío visible no deja su título y una caja vacía.
    Array.prototype.forEach.call(document.querySelectorAll('.grupo'), function (g) {
      g.hidden = !g.querySelector('.envio:not([hidden])');
    });
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest ? ev.target.closest('.pill') : null;
    if (!b) return;
    filtro = b.getAttribute('data-filtro');
    aplicarFiltro();
  });

  // ---- Cargar el insumo -------------------------------------------------------------------------------------------------------

  var primera = true;
  // Con la misma hora de armado no se repinta todo (se perdería lo que está abierto), pero la cabecera sí sale del insumo nuevo:
  // una copia que quedó sin servidor conserva la hora y cambia su `fuente`.
  function tomar(nuevo) {
    var cambio = !actual || actual.generado !== nuevo.generado;
    actual = nuevo;
    if (cambio) pintar(actual); else pintarCabecera(actual);
  }
  function cargar() {
    if (window.FUENTE_ESTADO) {
      // Sin clave (o con una que ya no sirve) devuelve null y no queda nada pintado; si falla la red, queda lo último que se vio.
      window.FUENTE_ESTADO().then(function (nuevo) {
        if (!nuevo) { actual = null; pintar(null); }
        else { tomar(nuevo); }
        primera = false;
      }, function (e) {
        if (!actual) { window.SIN_INSUMO = 'No se pudo leer el seguimiento: ' + (e && e.message ? e.message : 'sin conexión') + '.'; pintar(null); }
        primera = false;
      });
      return;
    }
    var viejo = document.getElementById('insumo');
    if (viejo) viejo.remove();
    var s = document.createElement('script');
    s.id = 'insumo';
    s.src = INSUMO + '?t=' + Date.now();
    s.onload = function () {
      var nuevo = window.ESTADO_ENVIOS;
      if (!nuevo) { if (primera) pintar(null); primera = false; return; }
      tomar(nuevo);
      primera = false;
    };
    s.onerror = function () { if (!actual) pintar(null); primera = false; };
    document.head.appendChild(s);
  }

  // Lo que usa la cáscara de macOS: le pide a la página que vuelva a leer el insumo y le avisa cuando terminó de actualizar.
  window.recargarEstado = cargar;
  window.resumenParaCascara = function () { return actual ? JSON.stringify({ generado: actual.generado, resumen: actual.resumen }) : ''; };
  window.actualizacionTermino = function (ok) {
    var b = document.getElementById('actualizar');
    b.disabled = false;
    b.textContent = ok ? 'Actualizar ahora' : 'Falló: mirá el log';
    cargar();
  };
  var boton = document.getElementById('actualizar');
  if (tieneCascara) {
    boton.hidden = false;
    boton.addEventListener('click', function () {
      boton.disabled = true;
      boton.textContent = 'Actualizando…';
      window.webkit.messageHandlers.fito.postMessage('actualizar');
    });
  }

  cargar();
  setInterval(cargar, CADA_MS);
})();
