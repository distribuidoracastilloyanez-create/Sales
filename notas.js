// ═════════════════════════════════════════════════════════════════
// NOTAS PERSONALES — notas y listas de cosas por hacer de cada usuario
// ═════════════════════════════════════════════════════════════════
// · Se abren con el ícono de la esquina superior derecha del Menú Principal.
// · Son de cada usuario: se guardan en artifacts/{appId}/users/{uid}/notas
//   y las reglas de Firebase solo dejan leerlas y escribirlas a su dueño.
// · Cada nota tiene un nombre y puede ser:
//     - Texto: un texto libre.
//     - Lista: tareas con casilla para marcar como hechas.
// · Funcionan sin conexión: se guardan en el teléfono y se suben al volver la señal.
// ═════════════════════════════════════════════════════════════════
(function () {
    'use strict';

    let _db, _userId, _appId, _mainContent, _showMainMenu, _showModal;
    let _collection, _doc, _getDocs, _setDoc, _deleteDoc;
    const AZUL = '#16305C';

    let _notas = [];          // [{ id, titulo, tipo, texto, items, fijada, creadoMs, actualizadoMs }]
    let _busqueda = '';
    let _edit = null;         // copia de la nota abierta
    let _sinGuardar = false;

    window.initNotas = function (deps) {
        _db = deps.db; _userId = deps.userId; _appId = deps.appId;
        _mainContent = deps.mainContent; _showMainMenu = deps.showMainMenu; _showModal = deps.showModal;
        _collection = deps.collection; _doc = deps.doc; _getDocs = deps.getDocs; _setDoc = deps.setDoc; _deleteDoc = deps.deleteDoc;
    };

    const RUTA = () => `artifacts/${_appId}/users/${_userId}/notas`;
    const _esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const _norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const _sinRed = () => !navigator.onLine || localStorage.getItem('manualOfflineMode') === 'true';
    function _fecha(ms) {
        if (!ms) return '';
        const d = new Date(ms), hoy = new Date();
        const mismoDia = d.toDateString() === hoy.toDateString();
        return mismoDia
            ? 'Hoy ' + d.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' })
            : d.toLocaleDateString('es-VE', { day: '2-digit', month: '2-digit', year: '2-digit' });
    }
    // Guardar sin quedarse esperando cuando no hay señal (Firestore lo sube después)
    async function _escribir(p) {
        if (_sinRed()) { p.catch(e => console.warn('Notas: pendiente de sincronizar.', e)); return; }
        await p;
    }

    // Ícono para el Menú Principal
    window.iconoNotasHTML = function (id) {
        return `<button id="${id}" title="Mis notas" aria-label="Mis notas"
            class="absolute right-2.5 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full flex items-center justify-center text-white hover:bg-white/15 active:bg-white/25 transition">
            <svg xmlns="http://www.w3.org/2000/svg" class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9">
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"/>
            </svg>
        </button>`;
    };

    // ═══════════════════════════ LISTA ═══════════════════════════
    window.showNotas = async function () {
        _edit = null; _sinGuardar = false;
        _mainContent.innerHTML = `<div class="p-3 pt-5 max-w-lg mx-auto"><div class="bg-white rounded-xl shadow-lg p-8 text-center text-gray-500">Cargando notas...</div></div>`;
        try {
            const snap = await _getDocs(_collection(_db, RUTA()));
            _notas = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        } catch (e) {
            console.error('Notas: no se pudieron cargar.', e);
            _notas = [];
        }
        _renderLista();
    };

    function _ordenadas() {
        const palabras = _norm(_busqueda).split(/\s+/).filter(Boolean);
        return _notas
            .filter(n => {
                if (!palabras.length) return true;
                const txt = _norm([n.titulo, n.texto, ...(n.items || []).map(i => i.t)].join(' '));
                return palabras.every(p => txt.includes(p));
            })
            .sort((a, b) => (b.fijada ? 1 : 0) - (a.fijada ? 1 : 0) || (b.actualizadoMs || 0) - (a.actualizadoMs || 0));
    }

    function _vistaPrevia(n) {
        if (n.tipo === 'lista') {
            const items = n.items || [];
            const hechas = items.filter(i => i.hecho).length;
            const pend = items.filter(i => !i.hecho).slice(0, 3).map(i => `<li class="truncate">☐ ${_esc(i.t)}</li>`).join('');
            return `<ul class="text-xs text-gray-500 mt-1 space-y-0.5">${pend || '<li class="text-green-700">✓ Todo hecho</li>'}</ul>
                    <p class="text-[10px] text-gray-400 mt-1">${hechas} de ${items.length} hechas</p>`;
        }
        const t = String(n.texto || '').trim();
        return t ? `<p class="text-xs text-gray-500 mt-1 line-clamp-2 whitespace-pre-line">${_esc(t.slice(0, 200))}</p>` : '';
    }

    function _renderLista() {
        const lista = _ordenadas();
        _mainContent.innerHTML = `
            <div class="p-3 pt-5 w-full max-w-lg mx-auto">
                <div class="bg-white rounded-xl shadow-lg overflow-hidden">
                    ${window.Comun.cabecera('Mis notas', 'Solo las ve usted', 'notasVolver')}
                    <div class="p-3 sm:p-4">
                        <div class="grid grid-cols-2 gap-2 mb-3">
                            <button id="notasNuevaTexto" class="py-2.5 text-white rounded-lg font-bold text-sm shadow-sm" style="background:${AZUL}">+ Nota</button>
                            <button id="notasNuevaLista" class="py-2.5 bg-white border-2 rounded-lg font-bold text-sm" style="border-color:${AZUL};color:${AZUL}">+ Lista por hacer</button>
                        </div>
                        ${_notas.length > 3 ? `
                        <div class="relative mb-3">
                            <input id="notasBuscar" type="search" value="${_esc(_busqueda)}" placeholder="Buscar en mis notas" autocomplete="off"
                                class="w-full text-sm border border-gray-300 rounded-lg pl-3 pr-3 py-2 outline-none focus:border-[#16305C]">
                        </div>` : ''}
                        <div id="notasLista" class="space-y-2">
                            ${lista.map(n => `
                                <button data-id="${_esc(n.id)}" class="nota-item w-full text-left p-3 rounded-lg border ${n.fijada ? 'border-amber-300 bg-amber-50/60' : 'border-gray-200 bg-white'} hover:border-[#16305C] hover:shadow-sm transition">
                                    <div class="flex items-start justify-between gap-2">
                                        <p class="font-semibold text-sm text-gray-800 truncate">${n.fijada ? '📌 ' : ''}${_esc(n.titulo || 'Sin nombre')}</p>
                                        <span class="text-[10px] text-gray-400 shrink-0">${_fecha(n.actualizadoMs)}</span>
                                    </div>
                                    ${_vistaPrevia(n)}
                                </button>`).join('')
                            || `<p class="text-sm text-gray-400 text-center py-10">${_notas.length ? 'Ninguna nota coincide con la búsqueda.' : 'Todavía no tiene notas.<br>Cree una con los botones de arriba.'}</p>`}
                        </div>
                    </div>
                </div>
            </div>`;
        document.getElementById('notasVolver').addEventListener('click', () => _showMainMenu());
        document.getElementById('notasNuevaTexto').addEventListener('click', () => _abrir(null, 'texto'));
        document.getElementById('notasNuevaLista').addEventListener('click', () => _abrir(null, 'lista'));
        const b = document.getElementById('notasBuscar');
        if (b) b.addEventListener('input', () => {
            _busqueda = b.value;
            const pos = b.selectionStart;
            _renderLista();
            const nb = document.getElementById('notasBuscar');
            if (nb) { nb.focus(); try { nb.setSelectionRange(pos, pos); } catch (e) { /* algunos tipos no lo permiten */ } }
        });
        _mainContent.querySelectorAll('.nota-item').forEach(el => el.addEventListener('click', () => {
            const n = _notas.find(x => x.id === el.dataset.id);
            if (n) _abrir(n);
        }));
    }

    // ═══════════════════════════ EDITOR ═══════════════════════════
    function _abrir(nota, tipoNuevo) {
        _edit = nota
            ? JSON.parse(JSON.stringify(nota))
            : { id: null, titulo: '', tipo: tipoNuevo || 'texto', texto: '', items: [], fijada: false };
        if (!Array.isArray(_edit.items)) _edit.items = [];
        _sinGuardar = false;
        _renderEditor();
        if (!nota) setTimeout(() => document.getElementById('notaTitulo')?.focus(), 50);
    }

    function _marcarCambio() {
        _sinGuardar = true;
        const b = document.getElementById('notaGuardar');
        if (b) { b.disabled = false; b.textContent = 'Guardar'; }
    }

    function _itemsHTML() {
        return _edit.items.map((it, i) => `
            <div class="flex items-center gap-2 py-1.5 border-b border-gray-100">
                <input type="checkbox" data-chk="${i}" ${it.hecho ? 'checked' : ''} class="w-5 h-5 shrink-0 accent-[#16305C]">
                <input type="text" data-txt="${i}" value="${_esc(it.t)}" class="flex-1 min-w-0 text-sm outline-none bg-transparent ${it.hecho ? 'line-through text-gray-400' : 'text-gray-800'}">
                <button data-del="${i}" class="w-7 h-7 rounded-full text-gray-400 hover:bg-red-50 hover:text-red-600 text-lg leading-none shrink-0" title="Quitar">×</button>
            </div>`).join('');
    }

    function _renderEditor() {
        const e = _edit;
        const esLista = e.tipo === 'lista';
        _mainContent.innerHTML = `
            <div class="p-3 pt-5 w-full max-w-lg mx-auto pb-24">
                <div class="bg-white rounded-xl shadow-lg overflow-hidden">
                    ${window.Comun.cabecera(e.id ? 'Editar nota' : (esLista ? 'Nueva lista' : 'Nueva nota'), esLista ? 'Lista de cosas por hacer' : 'Nota personal', 'notaVolver')}
                    <div class="p-3 sm:p-4">
                        <input id="notaTitulo" type="text" maxlength="80" value="${_esc(e.titulo)}" placeholder="Nombre de la nota"
                            class="w-full text-lg font-bold text-gray-800 border-0 border-b-2 border-gray-200 focus:border-[#16305C] outline-none px-1 py-2 mb-3">
                        ${esLista ? `
                            <div id="notaItems">${_itemsHTML()}</div>
                            <div class="flex gap-2 mt-2">
                                <input id="notaNuevoItem" type="text" maxlength="200" placeholder="Agregar tarea…" class="flex-1 min-w-0 text-sm border border-gray-300 rounded-lg px-3 py-2 outline-none focus:border-[#16305C]">
                                <button id="notaAgregarItem" class="px-4 py-2 text-white rounded-lg font-bold text-sm shrink-0" style="background:${AZUL}">Agregar</button>
                            </div>
                            ${e.items.some(i => i.hecho) ? '<button id="notaLimpiarHechas" class="mt-2 text-xs font-bold text-gray-500 hover:text-red-600">Quitar las tareas hechas</button>' : ''}
                        ` : `
                            <textarea id="notaTexto" rows="12" placeholder="Escriba aquí…" class="w-full text-sm text-gray-800 border border-gray-200 rounded-lg p-3 outline-none focus:border-[#16305C] leading-relaxed" style="min-height:45vh">${_esc(e.texto)}</textarea>
                        `}
                        <label class="flex items-center gap-2 mt-3 text-sm text-gray-600 select-none">
                            <input id="notaFijada" type="checkbox" ${e.fijada ? 'checked' : ''} class="w-4 h-4 accent-[#16305C]"> Fijar arriba en la lista
                        </label>
                        <div class="grid ${e.id ? 'grid-cols-2' : 'grid-cols-1'} gap-2 mt-4">
                            ${e.id ? '<button id="notaEliminar" class="py-2.5 bg-white border border-red-300 text-red-700 rounded-lg font-bold text-sm">Eliminar</button>' : ''}
                            <button id="notaGuardar" class="py-2.5 text-white rounded-lg font-bold text-sm disabled:opacity-50" style="background:${AZUL}" ${e.id ? 'disabled' : ''}>${e.id ? 'Guardado' : 'Guardar'}</button>
                        </div>
                        ${e.actualizadoMs ? `<p class="text-[10px] text-gray-400 mt-2 text-right">Última modificación: ${new Date(e.actualizadoMs).toLocaleString('es-VE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</p>` : ''}
                    </div>
                </div>
            </div>`;

        document.getElementById('notaVolver').addEventListener('click', _volverDeEditor);
        document.getElementById('notaGuardar').addEventListener('click', () => _guardar(true));
        document.getElementById('notaEliminar')?.addEventListener('click', _eliminar);
        document.getElementById('notaTitulo').addEventListener('input', (ev) => { e.titulo = ev.target.value; _marcarCambio(); });
        document.getElementById('notaFijada').addEventListener('change', (ev) => { e.fijada = ev.target.checked; _marcarCambio(); });
        if (esLista) {
            const agregar = () => {
                const inp = document.getElementById('notaNuevoItem');
                const t = inp.value.trim();
                if (!t) return;
                e.items.push({ t, hecho: false });
                _marcarCambio();
                document.getElementById('notaItems').innerHTML = _itemsHTML();
                _enlazarItems();
                inp.value = ''; inp.focus();
            };
            document.getElementById('notaAgregarItem').addEventListener('click', agregar);
            document.getElementById('notaNuevoItem').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); agregar(); } });
            document.getElementById('notaLimpiarHechas')?.addEventListener('click', () => {
                e.items = e.items.filter(i => !i.hecho);
                _marcarCambio(); _renderEditor(); _marcarCambio();
            });
            _enlazarItems();
        } else {
            document.getElementById('notaTexto').addEventListener('input', (ev) => { e.texto = ev.target.value; _marcarCambio(); });
        }
        window.scrollTo(0, 0);
    }

    function _enlazarItems() {
        const cont = document.getElementById('notaItems');
        if (!cont) return;
        cont.querySelectorAll('[data-chk]').forEach(c => c.addEventListener('change', () => {
            const it = _edit.items[Number(c.dataset.chk)];
            if (!it) return;
            it.hecho = c.checked;
            const txt = cont.querySelector(`[data-txt="${c.dataset.chk}"]`);
            txt.classList.toggle('line-through', it.hecho); txt.classList.toggle('text-gray-400', it.hecho); txt.classList.toggle('text-gray-800', !it.hecho);
            // Marcar una tarea se guarda solo (es lo que más se hace en el día)
            if (_edit.id) _guardar(false); else _marcarCambio();
        }));
        cont.querySelectorAll('[data-txt]').forEach(t => t.addEventListener('input', () => {
            const it = _edit.items[Number(t.dataset.txt)];
            if (it) { it.t = t.value; _marcarCambio(); }
        }));
        cont.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
            _edit.items.splice(Number(b.dataset.del), 1);
            _marcarCambio();
            cont.innerHTML = _itemsHTML();
            _enlazarItems();
        }));
    }

    async function _guardar(avisar) {
        const e = _edit;
        if (!e) return;
        e.titulo = (e.titulo || '').trim();
        if (!e.titulo) {
            const sugerido = e.tipo === 'lista'
                ? ((e.items[0] && e.items[0].t) || '')
                : String(e.texto || '').trim().split('\n')[0];
            e.titulo = sugerido.slice(0, 60) || (e.tipo === 'lista' ? 'Lista por hacer' : 'Nota sin nombre');
            const ti = document.getElementById('notaTitulo'); if (ti) ti.value = e.titulo;
        }
        if (e.tipo === 'lista') e.items = e.items.map(i => ({ t: String(i.t || '').trim(), hecho: !!i.hecho })).filter(i => i.t);
        const ahora = Date.now();
        const ref = e.id ? _doc(_db, RUTA(), e.id) : _doc(_collection(_db, RUTA()));
        const datos = {
            titulo: e.titulo, tipo: e.tipo, texto: e.tipo === 'texto' ? String(e.texto || '') : '',
            items: e.tipo === 'lista' ? e.items : [], fijada: !!e.fijada,
            creadoMs: e.creadoMs || ahora, actualizadoMs: ahora
        };
        const btn = document.getElementById('notaGuardar');
        if (btn) { btn.disabled = true; btn.textContent = 'Guardando...'; }
        try {
            await _escribir(_setDoc(ref, datos));
            const nueva = !e.id;
            e.id = ref.id; Object.assign(e, datos);
            const i = _notas.findIndex(n => n.id === e.id);
            const copia = JSON.parse(JSON.stringify(e));
            if (i >= 0) _notas[i] = copia; else _notas.push(copia);
            _sinGuardar = false;
            if (nueva || avisar) _renderEditor();
            const b2 = document.getElementById('notaGuardar');
            if (b2) { b2.disabled = true; b2.textContent = 'Guardado ✓'; }
        } catch (err) {
            console.error('Notas: no se pudo guardar.', err);
            if (btn) { btn.disabled = false; btn.textContent = 'Guardar'; }
            _showModal('Error', 'No se pudo guardar la nota. Intente de nuevo.');
        }
    }

    function _volverDeEditor() {
        if (!_sinGuardar) { _edit = null; _renderLista(); return; }
        const vacia = !(_edit.titulo || '').trim() && !(_edit.texto || '').trim() && !(_edit.items || []).length;
        if (vacia) { _edit = null; _sinGuardar = false; _renderLista(); return; }
        _showModal('Cambios sin guardar', '¿Guardar los cambios de esta nota antes de salir?', async () => {
            await _guardar(false);
            _edit = null;
            setTimeout(_renderLista, 50);
        }, 'Guardar y salir', () => {
            // Cerrar el aviso sin guardar: se queda en el editor
        }, true);
        // Botón extra para salir sin guardar
        setTimeout(() => {
            const cont = document.getElementById('modalContent');
            if (!cont || document.getElementById('notaSalirSinGuardar')) return;
            const b = document.createElement('button');
            b.id = 'notaSalirSinGuardar';
            b.className = 'mt-3 w-full py-2 text-sm font-bold text-red-700 hover:underline';
            b.textContent = 'Salir sin guardar';
            b.addEventListener('click', () => {
                document.getElementById('modalContainer')?.classList.add('hidden');
                _edit = null; _sinGuardar = false; _renderLista();
            });
            cont.appendChild(b);
        }, 30);
    }

    function _eliminar() {
        const e = _edit;
        if (!e || !e.id) return;
        _showModal('Eliminar nota', `¿Eliminar la nota <b>${_esc(e.titulo || 'Sin nombre')}</b>? No se puede deshacer.`, async () => {
            try {
                await _escribir(_deleteDoc(_doc(_db, RUTA(), e.id)));
                _notas = _notas.filter(n => n.id !== e.id);
                _edit = null; _sinGuardar = false;
                setTimeout(_renderLista, 50);
            } catch (err) {
                console.error('Notas: no se pudo eliminar.', err);
                setTimeout(() => _showModal('Error', 'No se pudo eliminar la nota.'), 100);
            }
        }, 'Sí, eliminar', null, true);
    }
})();
