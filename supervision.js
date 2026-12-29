/* Protección de textos: respaldo por si en este equipo quedó una versión anterior de comun.js (ver comun.js, SEGURIDAD). */
if (!window.escHTML) { window.escHTML = t => String(t == null ? '' : t).replace(/&(?!(?:amp|lt|gt|quot|nbsp|#39);)|[<>"']/g, c => `&#${c.charCodeAt(0)};`); window.escURL = u => /^(https?:|blob:|data:image\/(?!svg)|[^:]*$)/i.test(String(u || '').trim()) ? window.escHTML(u) : '#'; window.escJS = t => String(t == null ? '' : t).replace(/[\\'"\r\n]/g, c => '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`); }
(function() {
    let _db, _userId, _userRole, _appId, _mainContent, _floatingControls;
    let _showMainMenu, _showModal, _collection, _getDocs, _getDoc, _query, _where, _doc, _setDoc, _writeBatch, _runTransaction;

    const PUBLIC_DATA_ID = window.AppConfig.PUBLIC_DATA_ID;
    let _usersCache = [];
    let _masterMapCache = {};
    let _lastAuditData = [];

    // Lleva el stock al teórico SOLO si sigue igual al valor auditado (físico).
    // Antes se sobrescribía directo y una venta hecha entre la auditoría y el clic se perdía.
    async function _aTeoricoSeguro(userId, items) {
        if (!_runTransaction) throw new Error('Sin conexión estable para aplicar la corrección.');
        await _runTransaction(_db, async (tx) => {
            const refs = items.map(it => _doc(_db, `artifacts/${_appId}/users/${userId}/inventario`, it.id));
            const snaps = await Promise.all(refs.map(r => tx.get(r)));
            snaps.forEach((s, i) => {
                const actual = s.exists() ? (s.data().cantidadUnidades || 0) : 0;
                if (actual !== Number(items[i].fisico)) {
                    const e = new Error('STOCK_CAMBIO');
                    e.producto = (s.exists() && s.data().presentacion) || items[i].id;
                    throw e;
                }
            });
            refs.forEach((r, i) => tx.set(r, { cantidadUnidades: Number(items[i].teorico) }, { merge: true }));
        });
    }
    function _avisoStockCambio(e) {
        setTimeout(() => _showModal('Stock cambió', `El stock de <b>${escHTML(e.producto)}</b> cambió desde la auditoría (por ejemplo, una venta). No se aplicó ninguna corrección.<br><br>La auditoría se actualizó: revise y vuelva a aplicar.`), 400);
    }

    window.initSupervision = function(dependencies) {
        _db               = dependencies.db;
        _userId           = dependencies.userId;
        _userRole         = dependencies.userRole;
        _appId            = dependencies.appId;
        _mainContent      = dependencies.mainContent;
        _floatingControls = dependencies.floatingControls;
        _showMainMenu     = dependencies.showMainMenu;
        _showModal        = dependencies.showModal;
        _collection       = dependencies.collection;
        _getDocs          = dependencies.getDocs;
        _getDoc           = dependencies.getDoc;
        _setDoc           = dependencies.setDoc;
        _query            = dependencies.query;
        _where            = dependencies.where;
        _doc              = dependencies.doc;
        _writeBatch       = dependencies.writeBatch;
        _runTransaction   = dependencies.runTransaction;
        console.log("Módulo Supervisión Inicializado.");
    };

    async function loadMasterCatalog() {
        if (Object.keys(_masterMapCache).length > 0) return _masterMapCache;
        const snap = (window.getCatalogoSnapshot ? await window.getCatalogoSnapshot() : await _getDocs(_collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`)));
        _masterMapCache = {};
        snap.forEach(d => { _masterMapCache[d.id] = { id: d.id, ...d.data() }; });
        return _masterMapCache;
    }

    async function loadUsers() {
        if (_usersCache.length > 0) return _usersCache;
        const snap = await _getDocs(_query(_collection(_db, 'users'), _where('role', 'in', ['user', 'vendedor'])));
        _usersCache = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        return _usersCache;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // HELPER: detecta si un documento de venta es una consignación
    // Busca los campos más comunes que se usan para marcarla.
    // ─────────────────────────────────────────────────────────────────────────
    function esConsignacion(data) {
        return data.tipoVenta    === 'consignacion'
            || data.tipo         === 'consignacion'
            || data.tipoOperacion === 'consignacion'
            || data.esConsignacion === true;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // CONFIGURACIÓN DE TIPOS DE OPERACIÓN
    // ─────────────────────────────────────────────────────────────────────────
    const TIPO_CONFIG = {
        'Venta':        { badge: 'bg-green-100 text-green-800 border-green-300',  countEnTotal: true  },
        'Consignación': { badge: 'bg-amber-100  text-amber-800  border-amber-300', countEnTotal: false },
        'Obsequio':     { badge: 'bg-blue-100   text-blue-800   border-blue-300',  countEnTotal: false }
    };

    // ─────────────────────────────────────────────────────────────────────────
    // MENÚ PRINCIPAL DE SUPERVISIÓN
    // ─────────────────────────────────────────────────────────────────────────
    window.showSupervisionMenu = function() {
        if (!window.esAdmin()) {
            _showModal('Acceso Denegado', 'Solo administradores pueden acceder a este módulo.');
            return;
        }
        if (_floatingControls) _floatingControls.classList.add('hidden');

        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto max-w-lg">
                    <div class="bg-white rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabecera('Supervisión', 'Monitoreo en vivo y auditoría de inventarios', 'btnVolverMenuSup')}
                        <div class="p-4 space-y-3">
                            ${window.Comun.tarjetaMenu('btnVentasEnVivo', 'Monitoreo de Ventas en Vivo', 'Ver en el momento qué está vendiendo cada vendedor y a quién.')}
                            ${window.Comun.tarjetaMenu('btnAuditoria', 'Auditoría de Cuadre', 'Comparar el stock calculado contra el que el vendedor tiene cargado.')}
                        </div>
                    </div>
                </div>
            </div>
        `;

        document.getElementById('btnVentasEnVivo').addEventListener('click', showVentasEnVivoView);
        document.getElementById('btnAuditoria').addEventListener('click', showAuditoriaView);
        document.getElementById('btnVolverMenuSup').addEventListener('click', _showMainMenu);
    };

    // =========================================================================
    // VISTA 1: VENTAS EN VIVO
    // =========================================================================
    async function showVentasEnVivoView() {
        await loadUsers();

        _mainContent.innerHTML = `
            <div class="p-2 md:p-4 pt-8 h-screen flex flex-col">
                <div class="container mx-auto max-w-5xl flex flex-col flex-grow">
                    <div class="bg-white rounded-xl shadow-lg flex flex-col flex-grow overflow-hidden">
                        ${window.Comun.cabecera('Ventas en Vivo', 'Lo que se está vendiendo en este momento', 'btnBackSup1')}
                        <div class="p-3 md:p-4 flex flex-col flex-grow overflow-hidden">

                        <div class="mb-6 p-4 bg-gray-50 border border-gray-200 rounded-lg">
                            <label class="block text-[11px] font-semibold text-gray-600 mb-1 uppercase tracking-wide">Seleccione el Vendedor a monitorear:</label>
                            <select id="supUserSelect" class="w-full border border-gray-300 rounded-md p-2 text-sm focus:ring-2 focus:ring-[#16305C]/30 outline-none bg-white">
                                <option value="">-- Seleccione un vendedor --</option>
                                ${_usersCache.map(u => `<option value="${escHTML(u.id)}">${escHTML(u.nombre || '')} ${escHTML(u.apellido || '')} (${escHTML(u.email)})</option>`).join('')}
                            </select>
                        </div>

                        <!-- Panel de datos (oculto hasta seleccionar vendedor) -->
                        <!-- FIX Bug 4: evitar clases conflictivas hidden+flex.
                             Ahora sólo usamos 'hidden' para ocultar y lo removemos al mostrar. -->
                        <div class="hidden flex-col flex-grow overflow-hidden" id="liveDataContainer">

                            <!-- Estadísticas: 3 tarjetas (Venta / Consignación / Operaciones) -->
                            <div class="grid grid-cols-3 gap-3 p-4 bg-white border-b border-gray-200">
                                <div class="bg-green-50 border border-green-200 p-3 rounded-lg text-center">
                                    <p class="text-[10px] font-bold text-green-700 uppercase leading-tight">Total<br>Facturado</p>
                                    <p class="text-xl font-black text-green-900 mt-1" id="liveTotalSales">$0.00</p>
                                </div>
                                <div class="bg-amber-50 border border-amber-200 p-3 rounded-lg text-center">
                                    <p class="text-[10px] font-bold text-amber-700 uppercase leading-tight">En<br>Consignación</p>
                                    <p class="text-xl font-black text-amber-900 mt-1" id="liveTotalConsig">$0.00</p>
                                </div>
                                <div class="bg-blue-50 border border-blue-200 p-3 rounded-lg text-center">
                                    <p class="text-[10px] font-bold text-blue-700 uppercase leading-tight">Cant.<br>Operaciones</p>
                                    <p class="text-xl font-black text-blue-900 mt-1" id="liveTotalOps">0</p>
                                </div>
                            </div>

                            <p class="text-[10px] text-gray-500 px-1 pb-1">Toca una operación para ver el detalle de lo vendido (solo lectura).</p>
                            <div class="flex-grow overflow-auto">
                                <table class="min-w-full bg-white text-sm">
                                    <thead class="bg-indigo-800 text-white sticky top-0 z-10 shadow-md">
                                        <tr>
                                            <th class="py-2.5 px-3 text-left font-semibold">Cliente</th>
                                            <th class="py-2.5 px-3 text-center font-semibold">Hora</th>
                                            <th class="py-2.5 px-3 text-center font-semibold">Tipo</th>
                                            <th class="py-2.5 px-3 text-right font-semibold">Total</th>
                                        </tr>
                                    </thead>
                                    <tbody id="liveTableBody" class="divide-y divide-gray-200"></tbody>
                                </table>
                            </div>
                        </div>

                        <div id="liveEmptyState" class="text-center p-8 text-gray-500 font-medium bg-gray-50 mt-4 rounded border border-dashed flex-grow flex items-center justify-center">
                            Seleccione un vendedor para ver sus operaciones del día.
                        </div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        document.getElementById('btnBackSup1').addEventListener('click', window.showSupervisionMenu);
        document.getElementById('supUserSelect').addEventListener('change', fetchLiveSales);
    }

    async function fetchLiveSales() {
        const userId      = document.getElementById('supUserSelect').value;
        const container   = document.getElementById('liveDataContainer');
        const emptyState  = document.getElementById('liveEmptyState');
        const tbody       = document.getElementById('liveTableBody');
        const totalSalesEl  = document.getElementById('liveTotalSales');
        const totalConsigEl = document.getElementById('liveTotalConsig');
        const totalOpsEl    = document.getElementById('liveTotalOps');

        // ── Ocultar panel y mostrar estado vacío ───────────────────────────
        // FIX Bug 4: usar solo 'hidden', sin manipular 'flex' directamente
        const ocultarPanel = () => {
            container.style.display  = 'none';
            emptyState.style.display = '';
        };
        const mostrarPanel = () => {
            container.style.display  = 'flex';
            emptyState.style.display = 'none';
        };

        if (!userId) {
            ocultarPanel();
            emptyState.innerHTML = 'Seleccione un vendedor para ver sus operaciones del día.';
            return;
        }

        ocultarPanel();
        emptyState.innerHTML = '<span class="animate-pulse font-semibold text-indigo-600">Consultando base de datos en vivo...</span>';
        tbody.innerHTML = '';

        try {
            const [vSnap, oSnap] = await Promise.all([
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/ventas`)),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/obsequios_entregados`))
            ]);

            const operaciones = [];
            let granTotal      = 0;   // Solo ventas normales confirmadas
            let totalConsig    = 0;   // Consignaciones (pendientes de confirmar)

            // ── FIX Bug 1 y Bug 2: detectar tipo real de cada documento ────
            vSnap.docs.forEach(d => {
                const data   = d.data();
                const total  = data.total || 0;
                const dObj   = data.fecha?.toDate ? data.fecha.toDate() : new Date(data.fecha || Date.now());
                const tipo   = esConsignacion(data) ? 'Consignación' : 'Venta';

                if (tipo === 'Consignación') {
                    totalConsig += total;
                } else {
                    granTotal   += total;
                }

                operaciones.push({
                    id:      d.id,
                    tipo,
                    cliente: data.clienteNombre || 'Desconocido',
                    total,
                    fecha:   dObj,
                    datos:   data   // copia completa, solo para VER el ticket
                });
            });

            oSnap.docs.forEach(d => {
                const data = d.data();
                const dObj = data.fecha?.toDate ? data.fecha.toDate() : new Date(data.fecha || Date.now());
                operaciones.push({
                    id:      d.id,
                    tipo:    'Obsequio',
                    cliente: data.clienteNombre || 'Desconocido',
                    total:   0,
                    fecha:   dObj,
                    datos:   data
                });
            });

            if (operaciones.length === 0) {
                emptyState.innerHTML = '<span class="text-gray-500 font-bold">El vendedor no tiene facturas ni obsequios activos (sin cerrar) en este momento.</span>';
                return;
            }

            operaciones.sort((a, b) => b.fecha - a.fecha);

            totalSalesEl.textContent  = `$${granTotal.toFixed(2)}`;
            totalConsigEl.textContent = `$${totalConsig.toFixed(2)}`;
            totalOpsEl.textContent    = operaciones.length;

            let html = '';
            operaciones.forEach(op => {
                const horaStr    = op.fecha.toLocaleTimeString('es-ES', { timeZone: 'America/Caracas', hour: '2-digit', minute: '2-digit' });
                const badgeClass = (TIPO_CONFIG[op.tipo] || TIPO_CONFIG['Venta']).badge;
                const esPagado   = op.tipo === 'Venta';
                const esConsig   = op.tipo === 'Consignación';

                // Total: verde para ventas, ámbar para consignaciones, guión para obsequios
                const totalHtml = op.tipo === 'Obsequio'
                    ? '<span class="text-gray-400 font-bold">-</span>'
                    : `<span class="font-black ${esConsig ? 'text-amber-700' : 'text-gray-900'}">$${op.total.toFixed(2)}</span>`;

                html += `
                    <tr class="sup-op-row hover:bg-indigo-50 transition-colors cursor-pointer" data-op="${escHTML(op.id)}" title="Toca para ver el detalle">
                        <td class="py-3 px-3 font-bold text-gray-800 text-xs">${escHTML(op.cliente)}</td>
                        <td class="py-3 px-3 text-center text-gray-500 text-xs">${horaStr}</td>
                        <td class="py-3 px-3 text-center">
                            <span class="px-2 py-0.5 rounded text-[10px] font-black border ${escHTML(badgeClass)}">${escHTML(op.tipo)}</span>
                        </td>
                        <td class="py-3 px-3 text-right">${totalHtml}</td>
                    </tr>
                `;
            });

            tbody.innerHTML = html;
            // Guardar para el detalle y enlazar el clic (solo lectura)
            _opsEnVivo = operaciones;
            tbody.querySelectorAll('.sup-op-row').forEach(tr => tr.addEventListener('click', () => {
                const op = _opsEnVivo.find(x => x.id === tr.dataset.op);
                if (op) verDetalleOperacion(op);
            }));
            mostrarPanel();

        } catch (error) {
            console.error("Error en Live Sales:", error);
            emptyState.innerHTML = `<span class="text-red-500 font-bold">Error al consultar: ${escHTML(error.message)}</span>`;
        }
    }

    // ─────────────────────────────────────────────────────────────────────
    // DETALLE DE LA OPERACIÓN (ticket) — SOLO LECTURA
    // Supervisión es un módulo de consulta: aquí no se edita, no se elimina
    // ni se guarda nada. Únicamente se muestra lo que el vendedor registró.
    // ─────────────────────────────────────────────────────────────────────
    let _opsEnVivo = [];

    function verDetalleOperacion(op) {
        document.getElementById('supTicketOverlay')?.remove();
        const d = op.datos || {};
        const productos = d.productos || [];
        const vacios = d.vaciosDevueltosPorTipo || {};
        const fechaStr = op.fecha.toLocaleString('es-VE', { timeZone: 'America/Caracas', dateStyle: 'medium', timeStyle: 'short' });

        // Desglose de lo vendido por presentación (cj / paq / und)
        const filaProducto = (p) => {
            const cv = p.cantidadVendida || {};
            const partes = [];
            if (cv.cj)  partes.push(`${cv.cj} Cj`);
            if (cv.paq) partes.push(`${cv.paq} Paq`);
            if (cv.und) partes.push(`${cv.und} Und`);
            const cant = partes.join(' + ') || `${p.totalUnidadesVendidas || 0} Und`;
            const pre = p.precios || {};
            const sub = (cv.cj || 0) * (pre.cj || 0) + (cv.paq || 0) * (pre.paq || 0) + (cv.und || 0) * (pre.und || 0);
            const dsc = (p.descuentoAC && p.descuentoAC.length) ? ' <span class="text-[9px] text-emerald-700 font-bold">(desc.)</span>' : '';
            return `
                <div class="flex items-start justify-between gap-2 py-1.5 border-b border-gray-100">
                    <div class="min-w-0">
                        <div class="text-xs font-semibold text-gray-800 truncate">${escHTML(p.presentacion || 'Producto')}${dsc}</div>
                        <div class="text-[10px] text-gray-400 truncate">${escHTML([p.marca, p.segmento].filter(Boolean).join(' · '))}</div>
                        <div class="text-[10px] text-indigo-600 font-bold">${escHTML(cant)}</div>
                    </div>
                    <div class="text-xs font-black text-gray-700 shrink-0">$${sub.toFixed(2)}</div>
                </div>`;
        };

        const vaciosKeys = Object.keys(vacios).filter(k => vacios[k]);
        const ov = document.createElement('div');
        ov.id = 'supTicketOverlay';
        ov.className = 'fixed inset-0 z-[9999] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4';
        ov.innerHTML = `
            <div class="bg-white w-full max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
                <div class="bg-[#16305C] text-white px-4 py-3 shrink-0">
                    <div class="flex items-center justify-between gap-2">
                        <div class="min-w-0">
                            <div class="font-bold text-sm truncate">${escHTML(op.cliente)}</div>
                            <div class="text-[11px] text-slate-300">${escHTML(fechaStr)}</div>
                        </div>
                        <span class="text-[10px] bg-white/15 px-2 py-1 rounded font-black shrink-0">${escHTML(op.tipo)}</span>
                    </div>
                </div>

                <div class="px-4 py-2 bg-amber-50 border-b border-amber-200 shrink-0">
                    <p class="text-[10px] text-amber-800 font-semibold">Vista de solo lectura. Esta información no se puede modificar desde Supervisión.</p>
                </div>

                <div class="p-4 overflow-y-auto flex-1">
                    ${productos.length ? `
                        <p class="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-1">Productos (${productos.length})</p>
                        ${productos.map(filaProducto).join('')}
                    ` : '<p class="text-xs text-gray-400 py-3">Esta operación no tiene productos registrados.</p>'}

                    ${vaciosKeys.length ? `
                        <p class="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mt-4 mb-1">Vacíos devueltos</p>
                        ${vaciosKeys.map(k => `<div class="flex justify-between text-xs py-1 border-b border-gray-100"><span class="text-gray-600">${escHTML(k)}</span><span class="font-bold text-gray-800">${escHTML(vacios[k])}</span></div>`).join('')}
                    ` : ''}

                    ${d.descuentoTotalAC ? `
                        <div class="mt-3 text-[11px] text-emerald-700 font-semibold">
                            Descuento sobre el total: ${escHTML(d.descuentoTotalAC.porcentaje)}%
                            ${d.totalSinDescuento ? `<span class="text-gray-400 font-normal">(antes $${Number(d.totalSinDescuento).toFixed(2)})</span>` : ''}
                        </div>` : ''}

                    <div class="flex justify-between items-center mt-4 pt-3 border-t-2 border-gray-200">
                        <span class="text-sm font-bold text-gray-600">Total</span>
                        <span class="text-lg font-black ${op.tipo === 'Consignación' ? 'text-amber-700' : 'text-gray-900'}">${op.tipo === 'Obsequio' ? '—' : '$' + op.total.toFixed(2)}</span>
                    </div>
                </div>

                <div class="p-3 border-t shrink-0">
                    <button id="supTicketCerrar" class="w-full py-2.5 bg-gray-100 text-gray-600 rounded-lg font-bold text-sm hover:bg-gray-200">Cerrar</button>
                </div>
            </div>`;
        document.body.appendChild(ov);
        ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
        document.getElementById('supTicketCerrar').addEventListener('click', () => ov.remove());
    }

    // =========================================================================
    // VISTA 2: AUDITORÍA DE CUADRE PERPETUO
    // =========================================================================
    async function showAuditoriaView() {
        await loadUsers();
        await loadMasterCatalog();

        _mainContent.innerHTML = `
            <div class="p-2 md:p-4 pt-8 h-screen flex flex-col">
                <div class="container mx-auto max-w-6xl flex flex-col flex-grow">
                    <div class="bg-white rounded-xl shadow-lg flex flex-col flex-grow overflow-hidden">
                        ${window.Comun.cabecera('Auditoría de Cuadre', 'Stock calculado frente al stock cargado', 'btnBackSup2')}
                        <div class="p-3 md:p-4 flex flex-col flex-grow overflow-hidden">

                        <div class="mb-4 p-4 bg-gray-50 border border-gray-200 rounded-lg flex flex-col gap-3">
                            <div class="flex gap-4 items-end">
                                <div class="flex-grow">
                                    <label class="block text-[11px] font-semibold text-gray-600 mb-1 uppercase tracking-wide">Seleccione Vendedor para Auditar:</label>
                                    <select id="auditUserSelect" class="w-full border border-gray-300 rounded-md p-2 text-sm focus:ring-2 focus:ring-[#16305C]/30 outline-none bg-white">
                                        <option value="">-- Seleccione un vendedor --</option>
                                        ${_usersCache.map(u => `<option value="${escHTML(u.id)}">${escHTML(u.nombre || '')} ${escHTML(u.apellido || '')} (${escHTML(u.email)})</option>`).join('')}
                                    </select>
                                </div>
                                <button id="btnEjecutarAuditoria" class="bg-red-600 text-white px-6 py-2 rounded-md font-bold hover:bg-red-700 shadow transition h-[38px]">Auditar Ahora</button>
                            </div>

                            <div class="flex gap-2 pt-3 border-t border-red-200">
                                <button id="btnVerSnapshot"   class="flex-1 bg-white text-blue-700   border border-blue-300   px-4 py-2 rounded-md text-xs font-bold hover:bg-blue-50   shadow-sm transition">👁️ Ver Registro del Punto de Partida</button>
                                <button id="btnFijarSnapshot" class="flex-1 bg-white text-orange-700 border border-orange-300 px-4 py-2 rounded-md text-xs font-bold hover:bg-orange-50 shadow-sm transition">📸 Fijar Nuevo Punto de Partida</button>
                                <button id="btnLimpiarHuerfanos" class="flex-1 bg-white text-purple-700 border border-purple-300 px-4 py-2 rounded-md text-xs font-bold hover:bg-purple-50 shadow-sm transition">🧹 Limpiar Huérfanos</button>
                            </div>
                        </div>

                        <div id="auditResultsPanel" class="hidden flex-col flex-grow overflow-hidden">
                            <div id="auditSummary" class="mb-4 p-4 rounded-lg border"></div>

                            <div id="auditFilters" class="mb-4 grid grid-cols-1 sm:grid-cols-4 gap-3 bg-white p-3 rounded-lg border border-gray-200 shadow-sm hidden">
                                <input type="text" id="auditSearchInput" placeholder="Buscar presentación..." class="border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-red-500 outline-none">
                                <select id="auditRubroFilter" class="border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-red-500 outline-none bg-white">
                                    <option value="">Todos los Rubros</option>
                                </select>
                                <select id="auditMarcaFilter" class="border border-gray-300 rounded p-2 text-sm focus:ring-2 focus:ring-red-500 outline-none bg-white">
                                    <option value="">Todas las Marcas</option>
                                </select>
                                <label class="flex items-center justify-center space-x-2 bg-red-50 px-3 py-2 rounded border border-red-200 cursor-pointer hover:bg-red-100 transition">
                                    <input type="checkbox" id="auditOnlyErrors" class="rounded text-red-600 focus:ring-red-500 w-4 h-4">
                                    <span class="text-xs font-bold text-red-800 uppercase tracking-wider">Solo Errores</span>
                                </label>
                            </div>

                            <div class="flex-grow overflow-auto border border-gray-300 rounded-lg bg-gray-50">
                                <table class="min-w-full bg-white text-sm relative">
                                    <thead class="bg-gray-800 text-white sticky top-0 z-10 shadow-sm">
                                        <tr>
                                            <th class="py-2.5 px-3 text-left font-semibold">Producto</th>
                                            <th class="py-2.5 px-3 text-center font-semibold bg-gray-700" title="Lo que debería tener">Teórico</th>
                                            <th class="py-2.5 px-3 text-center font-semibold bg-blue-900" title="Lo que tiene en BD">Físico</th>
                                            <th class="py-2.5 px-3 text-center font-semibold">Diferencia</th>
                                        </tr>
                                    </thead>
                                    <tbody id="auditTableBody" class="divide-y divide-gray-200"></tbody>
                                </table>
                            </div>
                        </div>
                        <div id="auditEmptyState" class="text-center p-8 text-gray-500 font-medium bg-gray-50 mt-2 rounded border border-dashed flex-grow flex items-center justify-center">
                            Seleccione un vendedor y presione "Auditar Ahora".
                        </div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        document.getElementById('btnBackSup2').addEventListener('click', window.showSupervisionMenu);
        document.getElementById('btnEjecutarAuditoria').addEventListener('click', executeAudit);
        document.getElementById('btnLimpiarHuerfanos').addEventListener('click', limpiarHuerfanos);
        document.getElementById('btnVerSnapshot').addEventListener('click', handleViewSnapshot);
        document.getElementById('btnFijarSnapshot').addEventListener('click', handleCreateSnapshot);
        document.getElementById('auditSearchInput').addEventListener('input', renderAuditTable);
        document.getElementById('auditRubroFilter').addEventListener('change', renderAuditTable);
        document.getElementById('auditMarcaFilter').addEventListener('change', renderAuditTable);
        document.getElementById('auditOnlyErrors').addEventListener('change', renderAuditTable);
    }

    function formatStockStrict(baseUnits, pMaster) {
        if (baseUnits === 0) return `<span class="text-gray-400">0</span>`;
        const vPor = pMaster?.ventaPor || { und: true };
        if (vPor.cj && pMaster.unidadesPorCaja > 1) {
            const cjas  = Math.floor(baseUnits / pMaster.unidadesPorCaja);
            const resto = baseUnits % pMaster.unidadesPorCaja;
            let res = `<span class="font-bold">${cjas} Cj</span>`;
            if (resto > 0) res += ` <span class="text-[10px] text-gray-500 ml-1">+${resto}u</span>`;
            return res;
        } else if (vPor.paq && pMaster.unidadesPorPaquete > 1) {
            const paqs  = Math.floor(baseUnits / pMaster.unidadesPorPaquete);
            const resto = baseUnits % pMaster.unidadesPorPaquete;
            let res = `<span class="font-bold">${paqs} Pq</span>`;
            if (resto > 0) res += ` <span class="text-[10px] text-gray-500 ml-1">+${resto}u</span>`;
            return res;
        }
        return `<span class="font-bold">${escHTML(baseUnits)} Und</span>`;
    }

    // ── Snapshot: Fijar Punto de Partida ──────────────────────────────────────
    async function handleCreateSnapshot() {
        const userId = document.getElementById('auditUserSelect').value;
        if (!userId) { _showModal('Error', 'Seleccione un vendedor primero.'); return; }

        _showModal('Fijar Punto de Partida Permanente',
            `¿Desea fijar el <b>inventario físico actual de la base de datos</b> como el nuevo punto de partida absoluto?<br><br>
            <span class="text-sm text-gray-600">Al confirmar, el sistema tomará una fotografía de todo lo que el vendedor tiene AHORA MISMO y la matemática a futuro se calculará desde aquí.</span>`,
            async () => {
                _showModal('Progreso', 'Tomando fotografía del inventario...', null, '', null, false);
                try {
                    const AUDIT_SNAPSHOT_PATH = `artifacts/${_appId}/users/${userId}/config/auditoriaBaseSnapshot`;
                    await loadMasterCatalog();
                    const iSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/inventario`));

                    const snapshotArray = [];
                    iSnap.docs.forEach(d => {
                        const qty = d.data().cantidadUnidades || 0;
                        if (qty > 0) {
                            const pMaster = _masterMapCache[d.id] || {};
                            snapshotArray.push({
                                productoId:      d.id,
                                presentacion:    pMaster.presentacion || 'Desconocido',
                                rubro:           pMaster.rubro        || 'SIN RUBRO',
                                segmento:        pMaster.segmento     || 'SIN SEGMENTO',
                                marca:           pMaster.marca        || 'S/M',
                                cantidadUnidades: qty
                            });
                        }
                    });

                    await _setDoc(_doc(_db, AUDIT_SNAPSHOT_PATH), { fecha: new Date(), inventario: snapshotArray });
                    _showModal('Éxito', '✅ Punto de Partida actualizado exitosamente con el stock físico actual.');
                    if (!document.getElementById('auditResultsPanel').classList.contains('hidden')) {
                        executeAudit();
                    }
                } catch (err) {
                    console.error(err);
                    _showModal('Error', escHTML('Fallo al guardar el punto de partida: ' + err.message));
                }
            }, 'Sí, Fijar Inventario Base', null, true);
    }

    // ── Snapshot: Ver Registro ────────────────────────────────────────────────
    async function handleViewSnapshot() {
        const userId = document.getElementById('auditUserSelect').value;
        if (!userId) { _showModal('Error', 'Seleccione un vendedor primero.'); return; }

        _showModal('Progreso', 'Leyendo base de datos...', null, '', null, false);
        try {
            const AUDIT_SNAPSHOT_PATH = `artifacts/${_appId}/users/${userId}/config/auditoriaBaseSnapshot`;
            const snap = await _getDoc(_doc(_db, AUDIT_SNAPSHOT_PATH));

            if (!snap.exists()) {
                _showModal('Aviso', 'No hay ningún Punto de Partida registrado para este vendedor.');
                return;
            }

            const data     = snap.data();
            const fechaStr = data.fecha?.toDate ? data.fecha.toDate().toLocaleString('es-ES', { timeZone: 'America/Caracas' }) : new Date(data.fecha).toLocaleString('es-ES', { timeZone: 'America/Caracas' });
            await loadMasterCatalog();

            let itemsGlobales = (data.inventario || []).map(item => {
                const pMaster = _masterMapCache[item.productoId] || {};
                return {
                    ...item,
                    rubro:          pMaster.rubro     || item.rubro     || 'SIN RUBRO',
                    segmento:       pMaster.segmento  || item.segmento  || 'SIN SEGMENTO',
                    marca:          pMaster.marca     || item.marca     || 'S/M',
                    ordenSegmento:  pMaster.ordenSegmento  ?? 9999,
                    ordenMarca:     pMaster.ordenMarca     ?? 9999,
                    ordenProducto:  pMaster.ordenProducto  ?? 9999,
                    pMaster
                };
            });

            if (window.getGlobalProductSortFunction) {
                const sortFn = await window.getGlobalProductSortFunction();
                itemsGlobales.sort(sortFn);
            } else {
                itemsGlobales.sort((a, b) => (a.presentacion || '').localeCompare(b.presentacion || ''));
            }

            const rubrosDisponibles = new Set(itemsGlobales.map(i => i.rubro));

            const renderTableRows = (filterRubro = '') => {
                const items = filterRubro ? itemsGlobales.filter(i => i.rubro === filterRubro) : itemsGlobales;
                if (!items.length) return `<tr><td colspan="2" class="text-center py-8 text-gray-500 font-medium">No hay productos en este rubro.</td></tr>`;

                let html = '';
                let currentGroup = null;
                items.forEach(p => {
                    const groupName = `${(p.rubro || 'SIN RUBRO').toUpperCase()} > ${(p.segmento || 'SIN SEGMENTO').toUpperCase()}`;
                    if (groupName !== currentGroup) {
                        currentGroup = groupName;
                        html += `<tr class="bg-blue-50/90 border-t border-blue-200"><td colspan="2" class="py-1.5 px-3 font-extrabold text-blue-900 tracking-wide text-[10px] uppercase">📁 ${escHTML(currentGroup)}</td></tr>`;
                    }
                    html += `
                        <tr class="hover:bg-gray-50 border-b border-gray-100">
                            <td class="py-1.5 px-3"><div class="font-bold text-gray-800 text-xs">${escHTML(p.presentacion)}</div><div class="text-[10px] text-gray-500 uppercase">${escHTML(p.marca)}</div></td>
                            <td class="py-1.5 px-3 text-right text-xs align-middle">${formatStockStrict(p.cantidadUnidades, p.pMaster)}</td>
                        </tr>
                    `;
                });
                return html;
            };

            let rubrosOptions = `<option value="">Todos los Rubros</option>`;
            Array.from(rubrosDisponibles).sort().forEach(r => { rubrosOptions += `<option value="${escHTML(r)}">${escHTML(r)}</option>`; });

            const modalHtml = `
                <div class="text-left flex flex-col h-full">
                    <div class="flex flex-col sm:flex-row justify-between gap-2 mb-4">
                        <div class="text-xs text-gray-600 bg-gray-100 p-2 rounded border border-gray-200 flex-grow">
                            Fecha de Registro: <br><b class="text-blue-700">${escHTML(fechaStr)}</b>
                        </div>
                        <div class="flex-shrink-0 min-w-[150px]">
                            <label class="block text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1">Filtrar Rubro:</label>
                            <select id="modalRubroFilter" class="w-full border border-blue-300 rounded p-1.5 text-xs focus:ring-2 focus:ring-blue-500 outline-none bg-white font-semibold">${rubrosOptions}</select>
                        </div>
                    </div>
                    <div class="flex-grow max-h-[50vh] overflow-y-auto border border-gray-300 rounded-lg shadow-inner bg-white relative">
                        <table class="min-w-full text-sm">
                            <thead class="bg-gray-800 text-white sticky top-0 shadow-sm z-10">
                                <tr>
                                    <th class="py-2 px-3 text-left font-semibold">Producto</th>
                                    <th class="py-2 px-3 text-right font-semibold">Stock Fijado</th>
                                </tr>
                            </thead>
                            <tbody id="modalSnapshotTableBody">${renderTableRows('')}</tbody>
                        </table>
                    </div>
                </div>
            `;

            _showModal('Punto de Partida Registrado', modalHtml, null, 'Cerrar');
            setTimeout(() => {
                const rf = document.getElementById('modalRubroFilter');
                const tb = document.getElementById('modalSnapshotTableBody');
                if (rf && tb) rf.addEventListener('change', e => { tb.innerHTML = renderTableRows(e.target.value); });
            }, 100);

        } catch (err) {
            console.error(err);
            _showModal('Error', escHTML('Fallo al obtener el registro: ' + err.message));
        }
    }

    // ── Limpieza de productos huérfanos (Opción B) ─────────────────────────────
    // Un "huérfano" es un id que existe en los datos del vendedor (inventario físico
    // o historia) pero YA NO está en el catálogo maestro (producto eliminado/recreado).
    // La limpieza: (1) borra el doc de inventario físico del huérfano y
    // (2) escribe una corrección que neutraliza su stock teórico, para que
    // desaparezca por completo del cuadre y el inventario quede coherente.
    async function limpiarHuerfanos() {
        const userId = document.getElementById('auditUserSelect').value;
        if (!userId) { _showModal('Error', 'Seleccione un vendedor primero.'); return; }

        _showModal('Progreso', 'Buscando productos huérfanos...', null, '', null, false);
        try {
            await loadMasterCatalog();

            const AUDIT_SNAPSHOT_PATH = `artifacts/${_appId}/users/${userId}/config/auditoriaBaseSnapshot`;
            const snapshotDoc = await _getDoc(_doc(_db, AUDIT_SNAPSHOT_PATH));
            const snapData = snapshotDoc.exists() ? snapshotDoc.data() : { inventario: [], fecha: new Date(0) };
            const baseItems = snapData.inventario || [];
            let fechaCargaInicial = snapData.fecha?.toDate ? snapData.fecha.toDate() : new Date(snapData.fecha || 0);
            if (!(fechaCargaInicial instanceof Date) || isNaN(fechaCargaInicial.getTime())) fechaCargaInicial = new Date(0);

            const [vSnap, oSnap, iSnap, rSnapFull, cSnapFull, cierresSnapFull, tombSnap] = await Promise.all([
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/ventas`)),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/obsequios_entregados`)),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/inventario`)),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/recargas`)),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/historial_correcciones`)),
                _getDocs(_query(_collection(_db, `artifacts/${_appId}/users/${userId}/cierres`),
                                _where('fecha', '>=', fechaCargaInicial))),
                _getDocs(_collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos_eliminados`))
            ]);

            const inventarioActualMap = new Map(iSnap.docs.map(d => [d.id, d.data().cantidadUnidades || 0]));
            const tombMap = {}; tombSnap.forEach(d => { tombMap[d.id] = d.data(); });
            const despuesDeSnapshot = (datos) => datos.filter(v => {
                const dd = v.fecha?.toDate ? v.fecha.toDate() : new Date(v.fecha);
                return dd instanceof Date && !isNaN(dd) && dd >= fechaCargaInicial;
            });
            const ventasActivas    = despuesDeSnapshot(vSnap.docs.map(d => d.data()));
            const obsequiosActivos = despuesDeSnapshot(oSnap.docs.map(d => d.data()));
            const recargas         = despuesDeSnapshot(rSnapFull.docs.map(d => d.data()));
            const correcciones     = despuesDeSnapshot(cSnapFull.docs.map(d => d.data()));
            const cierres          = despuesDeSnapshot(cierresSnapFull.docs.map(d => d.data()));

            // Cálculo teórico (idéntico a la auditoría)
            const mapaStockTeorico = new Map();
            baseItems.forEach(item => { mapaStockTeorico.set(item.productoId || item.id, item.cantidadUnidades || 0); });
            recargas.forEach(r => (r.detalles || []).forEach(d => {
                mapaStockTeorico.set(d.productoId, (mapaStockTeorico.get(d.productoId) || 0) + (d.diferenciaUnidades || 0));
            }));
            correcciones.forEach(c => {
                if (c.tipoAjuste === 'LIMPIEZA_PROFUNDA') return;
                (c.detalles || []).forEach(d => {
                    const ajuste = d.ajusteBase !== undefined ? d.ajusteBase : d.ajuste !== undefined ? d.ajuste : (d.diferenciaUnidades || d.diferencia || 0);
                    if (d.productoId && d.productoId !== 'ALL') mapaStockTeorico.set(d.productoId, (mapaStockTeorico.get(d.productoId) || 0) + ajuste);
                });
            });
            ventasActivas.forEach(v => (v.productos || []).forEach(vp => {
                mapaStockTeorico.set(vp.id, (mapaStockTeorico.get(vp.id) || 0) - (vp.totalUnidadesVendidas || 0));
            }));
            obsequiosActivos.forEach(oo => {
                const pM = _masterMapCache[oo.productoId] || { unidadesPorCaja: 1 };
                mapaStockTeorico.set(oo.productoId, (mapaStockTeorico.get(oo.productoId) || 0) - ((oo.cantidadCajas || 0) * (oo.unidadesPorCaja || pM.unidadesPorCaja || 1)));
            });
            cierres.forEach(c => {
                (c.ventas || []).forEach(v => (v.productos || []).forEach(vp => mapaStockTeorico.set(vp.id, (mapaStockTeorico.get(vp.id) || 0) - (vp.totalUnidadesVendidas || 0))));
                (c.consignaciones || []).forEach(v => (v.productos || []).forEach(vp => mapaStockTeorico.set(vp.id, (mapaStockTeorico.get(vp.id) || 0) - (vp.totalUnidadesVendidas || 0))));
                (c.obsequios || []).forEach(oo => {
                    const pM = _masterMapCache[oo.productoId] || { unidadesPorCaja: 1 };
                    mapaStockTeorico.set(oo.productoId, (mapaStockTeorico.get(oo.productoId) || 0) - ((oo.cantidadCajas || 0) * (oo.unidadesPorCaja || pM.unidadesPorCaja || 1)));
                });
            });

            // Huérfanos: id NO presente en el catálogo maestro, con teórico o físico != 0
            const allIds = new Set([...mapaStockTeorico.keys(), ...inventarioActualMap.keys()]);
            const huerfanos = [];
            allIds.forEach(pId => {
                if (_masterMapCache[pId]) return; // existe en catálogo → no es huérfano
                const teorico = mapaStockTeorico.get(pId) || 0;
                const fisico  = inventarioActualMap.get(pId) || 0;
                if (teorico === 0 && fisico === 0) return;
                const t = tombMap[pId] || {};
                huerfanos.push({ id: pId, nombre: t.presentacion || '(producto eliminado)', marca: t.marca || '', teorico, fisico });
            });

            const pModal = document.getElementById('modalContainer');
            if (pModal) pModal.classList.add('hidden');

            if (!huerfanos.length) { _showModal('Sin huérfanos', 'El inventario de este vendedor ya está coherente con el catálogo actual. No se encontraron productos huérfanos.'); return; }

            const filas = huerfanos.map(h => `<tr class="border-b border-gray-100">
                <td class="py-1.5 px-2 text-xs text-gray-700">${escHTML(h.nombre)} ${h.marca ? escHTML('· ' + h.marca) : ''}<div class="text-[10px] text-gray-400 font-mono">${escHTML(h.id)}</div></td>
                <td class="py-1.5 px-2 text-xs text-center text-gray-500">${escHTML(h.teorico)}</td>
                <td class="py-1.5 px-2 text-xs text-center text-blue-700 font-semibold">${escHTML(h.fisico)}</td>
            </tr>`).join('');
            const detalleHTML = `
                <p class="text-sm text-gray-600 mb-3">Se encontraron <strong>${huerfanos.length}</strong> producto(s) huérfano(s) (ya no existen en el catálogo). Se eliminarán de su inventario y se neutralizará su stock teórico para que el cuadre quede limpio.</p>
                <div class="max-h-64 overflow-auto border border-gray-200 rounded">
                    <table class="min-w-full text-left"><thead class="bg-gray-100 sticky top-0"><tr>
                        <th class="py-1.5 px-2 text-[10px] font-bold text-gray-600 uppercase">Producto (id)</th>
                        <th class="py-1.5 px-2 text-[10px] font-bold text-gray-600 uppercase text-center">Teórico</th>
                        <th class="py-1.5 px-2 text-[10px] font-bold text-gray-600 uppercase text-center">Físico</th>
                    </tr></thead><tbody>${filas}</tbody></table>
                </div>`;

            _showModal('Limpiar Productos Huérfanos', detalleHTML, async () => {
                _showModal('Progreso', 'Limpiando inventario...', null, '', null, false);
                try {
                    const batch = _writeBatch(_db);
                    const invPath = `artifacts/${_appId}/users/${userId}/inventario`;
                    huerfanos.forEach(h => { batch.delete(_doc(_db, invPath, h.id)); });
                    // Corrección que neutraliza el teórico (para que desaparezcan del cuadre)
                    const corrRef = _doc(_collection(_db, `artifacts/${_appId}/users/${userId}/historial_correcciones`));
                    batch.set(corrRef, {
                        fecha: new Date(),
                        usuarioId: _userId,
                        tipoAjuste: 'LIMPIEZA_HUERFANOS',
                        detalles: huerfanos.map(h => ({ productoId: h.id, ajusteBase: -(h.teorico || 0), nota: 'Limpieza de producto huérfano (eliminado del catálogo)' }))
                    });
                    await batch.commit();
                    const pM2 = document.getElementById('modalContainer'); if (pM2) pM2.classList.add('hidden');
                    setTimeout(() => _showModal('Limpieza completada', `Se limpiaron <strong>${huerfanos.length}</strong> producto(s) huérfano(s). El inventario quedó coherente con el catálogo actual.`, () => executeAudit()), 300);
                } catch (e) {
                    console.error('Error limpiando huérfanos:', e);
                    _showModal('Error', `No se pudo completar la limpieza: ${escHTML(e.message)}`);
                }
            }, 'Sí, Limpiar', null, true);

        } catch (e) {
            console.error('Error buscando huérfanos:', e);
            _showModal('Error', `No se pudo analizar: ${escHTML(e.message)}`);
        }
    }

    // ── Auditoría Perpetua ────────────────────────────────────────────────────
    async function executeAudit() {
        const userId     = document.getElementById('auditUserSelect').value;
        const panel      = document.getElementById('auditResultsPanel');
        const emptyState = document.getElementById('auditEmptyState');
        const summary    = document.getElementById('auditSummary');

        if (!userId) { _showModal('Error', 'Seleccione un vendedor.'); return; }

        panel.classList.add('hidden');
        panel.classList.remove('flex');
        emptyState.innerHTML = '<span class="animate-pulse font-bold text-red-600">Realizando cálculos matemáticos del inventario...</span>';
        emptyState.classList.remove('hidden');

        try {
            await loadMasterCatalog();
            const AUDIT_SNAPSHOT_PATH = `artifacts/${_appId}/users/${userId}/config/auditoriaBaseSnapshot`;

            const snapshotDoc = await _getDoc(_doc(_db, AUDIT_SNAPSHOT_PATH));
            if (!snapshotDoc.exists()) {
                emptyState.innerHTML = `
                    <div class="text-center p-4">
                        <p class="text-red-500 font-bold mb-2">El vendedor no tiene un Punto de Partida Permanente registrado.</p>
                        <p class="text-sm text-gray-500 mb-6">Fije el inventario una vez para activar la auditoría avanzada.</p>
                        <button onclick="document.getElementById('btnFijarSnapshot').click()" class="bg-[#16305C] text-white px-5 py-2.5 rounded-lg shadow-md hover:bg-[#0F2346] font-bold text-sm transition">📸 Fijar Punto de Partida Ahora</button>
                    </div>
                `;
                return;
            }

            const snapData         = snapshotDoc.data();
            const baseItems        = snapData.inventario || [];
            let fechaCargaInicial = snapData.fecha?.toDate ? snapData.fecha.toDate() : new Date(snapData.fecha);
            if (!(fechaCargaInicial instanceof Date) || isNaN(fechaCargaInicial.getTime())) fechaCargaInicial = new Date(0);

            const [vSnap, oSnap, iSnap, rSnapFull, cSnapFull, cierresSnapFull] = await Promise.all([
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/ventas`)),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/obsequios_entregados`)),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/inventario`)),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/recargas`)),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/historial_correcciones`)),
                _getDocs(_query(_collection(_db, `artifacts/${_appId}/users/${userId}/cierres`),
                                _where('fecha', '>=', fechaCargaInicial)))
            ]);

            const inventarioActualMap = new Map(iSnap.docs.map(d => [d.id, d.data().cantidadUnidades || 0]));

            // Helper de filtrado por fecha
            const despuesDeSnapshot = (datos) => datos.filter(v => {
                const d = v.fecha?.toDate ? v.fecha.toDate() : new Date(v.fecha);
                return d instanceof Date && !isNaN(d) && d >= fechaCargaInicial;
            });

            const ventasActivas    = despuesDeSnapshot(vSnap.docs.map(d => d.data()));
            const obsequiosActivos = despuesDeSnapshot(oSnap.docs.map(d => d.data()));
            const recargas         = despuesDeSnapshot(rSnapFull.docs.map(d => d.data()));
            const correcciones     = despuesDeSnapshot(cSnapFull.docs.map(d => d.data()));
            const cierres          = despuesDeSnapshot(cierresSnapFull.docs.map(d => d.data()));

            // ── El Gran Cálculo Teórico ────────────────────────────────────
            const mapaStockTeorico = new Map();

            // 1. Base (snapshot)
            baseItems.forEach(item => {
                const pId = item.productoId || item.id;
                mapaStockTeorico.set(pId, item.cantidadUnidades || 0);
            });

            // 2. Recargas
            recargas.forEach(r => {
                (r.detalles || []).forEach(d => {
                    mapaStockTeorico.set(d.productoId, (mapaStockTeorico.get(d.productoId) || 0) + (d.diferenciaUnidades || 0));
                });
            });

            // 3. Correcciones
            correcciones.forEach(c => {
                if (c.tipoAjuste === 'LIMPIEZA_PROFUNDA') return;
                (c.detalles || []).forEach(d => {
                    const ajuste = d.ajusteBase !== undefined ? d.ajusteBase
                                 : d.ajuste     !== undefined ? d.ajuste
                                 : (d.diferenciaUnidades || d.diferencia || 0);
                    if (d.productoId && d.productoId !== 'ALL') {
                        mapaStockTeorico.set(d.productoId, (mapaStockTeorico.get(d.productoId) || 0) + ajuste);
                    }
                });
            });

            // 4. Ventas activas (normales y consignaciones)
            // Las consignaciones SÍ reducen el inventario físico (mercancía entregada),
            // así que se descuentan igual que las ventas normales.
            ventasActivas.forEach(v => {
                (v.productos || []).forEach(vp => {
                    mapaStockTeorico.set(vp.id, (mapaStockTeorico.get(vp.id) || 0) - (vp.totalUnidadesVendidas || 0));
                });
            });

            // 5. Obsequios activos
            obsequiosActivos.forEach(o => {
                const pMaster = _masterMapCache[o.productoId] || { unidadesPorCaja: 1 };
                const uRegaladas = (o.cantidadCajas || 0) * (o.unidadesPorCaja || pMaster.unidadesPorCaja || 1);
                mapaStockTeorico.set(o.productoId, (mapaStockTeorico.get(o.productoId) || 0) - uRegaladas);
            });

            // FIX Bug 3: Procesar cierres históricos también para
            // consignaciones si el cierre las guarda en c.consignaciones
            cierres.forEach(c => {
                // Ventas normales en cierre
                (c.ventas || []).forEach(v => {
                    (v.productos || []).forEach(vp => {
                        mapaStockTeorico.set(vp.id, (mapaStockTeorico.get(vp.id) || 0) - (vp.totalUnidadesVendidas || 0));
                    });
                });
                // Obsequios en cierre
                (c.obsequios || []).forEach(o => {
                    const pMaster = _masterMapCache[o.productoId] || { unidadesPorCaja: 1 };
                    mapaStockTeorico.set(o.productoId, (mapaStockTeorico.get(o.productoId) || 0) - ((o.cantidadCajas || 0) * (o.unidadesPorCaja || pMaster.unidadesPorCaja || 1)));
                });
                // FIX: Consignaciones guardadas en el cierre (si las hay)
                (c.consignaciones || []).forEach(v => {
                    (v.productos || []).forEach(vp => {
                        mapaStockTeorico.set(vp.id, (mapaStockTeorico.get(vp.id) || 0) - (vp.totalUnidadesVendidas || 0));
                    });
                });
            });

            // ── Comparación ───────────────────────────────────────────────
            const allIds = new Set([...mapaStockTeorico.keys(), ...inventarioActualMap.keys()]);
            const results = [];

            allIds.forEach(pId => {
                const teorico = mapaStockTeorico.get(pId) || 0;
                const fisico  = inventarioActualMap.get(pId) || 0;
                if (teorico === 0 && fisico === 0) return;

                const pMaster = _masterMapCache[pId] || { presentacion: 'Producto Desconocido', rubro: 'SIN RUBRO', marca: 'S/M' };
                results.push({
                    id:           pId,
                    presentacion: pMaster.presentacion || 'Producto Desconocido',
                    rubro:        pMaster.rubro        || 'SIN RUBRO',
                    marca:        pMaster.marca        || 'S/M',
                    segmento:     pMaster.segmento     || 'SIN SEGMENTO',
                    teorico,
                    fisico,
                    diff:         fisico - teorico,
                    pMaster,
                    ordenSegmento: pMaster.ordenSegmento ?? 9999,
                    ordenMarca:    pMaster.ordenMarca    ?? 9999,
                    ordenProducto: pMaster.ordenProducto ?? 9999
                });
            });

            if (window.getGlobalProductSortFunction) {
                const sortFn = await window.getGlobalProductSortFunction();
                results.sort(sortFn);
            } else {
                results.sort((a, b) => a.presentacion.localeCompare(b.presentacion));
            }

            _lastAuditData = results;

            const rubrosSet  = new Set();
            const marcasSet  = new Set();
            let discrepanciasCount = 0;
            let totalEvaluados     = 0;

            results.forEach(r => {
                totalEvaluados++;
                if (r.diff !== 0) discrepanciasCount++;
                rubrosSet.add(r.rubro);
                marcasSet.add(r.marca);
            });

            document.getElementById('auditRubroFilter').innerHTML =
                '<option value="">Todos los Rubros</option>' + [...rubrosSet].sort().map(r => `<option value="${escHTML(r)}">${escHTML(r)}</option>`).join('');
            document.getElementById('auditMarcaFilter').innerHTML =
                '<option value="">Todas las Marcas</option>' + [...marcasSet].sort().map(m => `<option value="${escHTML(m)}">${escHTML(m)}</option>`).join('');

            if (discrepanciasCount === 0) {
                summary.className = 'mb-4 p-4 rounded-lg border border-green-300 bg-green-50 text-green-800 flex items-center justify-between shadow-sm';
                summary.innerHTML = `<div><h3 class="font-black text-lg">✅ Cuadre Perfecto</h3><p class="text-sm">Se evaluaron ${totalEvaluados} productos. El stock físico coincide exactamente con la matemática.</p></div>`;
            } else {
                summary.className = 'mb-4 p-4 rounded-lg border border-red-300 bg-red-50 text-red-800 shadow-sm';
                summary.innerHTML = `
                    <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                        <div>
                            <h3 class="font-black text-lg">⚠️ Discrepancias Detectadas (${discrepanciasCount})</h3>
                            <p class="text-sm">El inventario físico no cuadra con las operaciones registradas.</p>
                        </div>
                        <button onclick="window.supervisionModule.showBulkCorrectionModal()" class="bg-red-700 text-white px-4 py-2 rounded text-sm font-bold shadow hover:bg-red-800 transition">🛠️ Corrección Masiva</button>
                    </div>
                `;
            }

            document.getElementById('auditFilters').classList.remove('hidden');
            renderAuditTable();
            panel.classList.remove('hidden');
            panel.classList.add('flex');
            emptyState.classList.add('hidden');

        } catch (error) {
            console.error("Error ejecutando auditoría:", error);
            emptyState.innerHTML = `<span class="text-red-500 font-bold">Error de Auditoría: ${escHTML(error.message)}</span>`;
        }
    }

    function renderAuditTable() {
        const tbody      = document.getElementById('auditTableBody');
        const searchTerm = document.getElementById('auditSearchInput').value.toLowerCase();
        const filterRubro  = document.getElementById('auditRubroFilter').value;
        const filterMarca  = document.getElementById('auditMarcaFilter').value;
        const onlyErrors   = document.getElementById('auditOnlyErrors').checked;

        const filtered = _lastAuditData.filter(r => {
            if (onlyErrors && r.diff === 0) return false;
            if (filterRubro && r.rubro !== filterRubro) return false;
            if (filterMarca && r.marca !== filterMarca) return false;
            if (searchTerm && !r.presentacion.toLowerCase().includes(searchTerm) && !r.marca.toLowerCase().includes(searchTerm)) return false;
            return true;
        });

        let html = '';
        let currentGroup = null;

        filtered.forEach(r => {
            const groupName = `${(r.rubro || 'SIN RUBRO').toUpperCase()} > ${(r.pMaster?.segmento || 'SIN SEGMENTO').toUpperCase()}`;
            if (groupName !== currentGroup) {
                currentGroup = groupName;
                html += `<tr class="bg-blue-50/90 border-t border-blue-200"><td colspan="4" class="py-1.5 px-3 font-extrabold text-blue-900 tracking-wide text-[10px] uppercase">📁 ${escHTML(groupName)}</td></tr>`;
            }

            let rowClass = 'hover:bg-gray-50';
            let diffHtml = '<span class="text-gray-400 font-bold">OK</span>';

            if (r.diff !== 0) {
                const isFaltante = r.diff < 0;
                rowClass = isFaltante ? 'bg-red-50 hover:bg-red-100' : 'bg-blue-50 hover:bg-blue-100';
                const textColor = isFaltante ? 'text-red-700' : 'text-blue-700';
                const signo     = r.diff > 0 ? '+' : '';
                const etiqueta  = isFaltante ? 'FALTANTE' : 'SOBRANTE';
                diffHtml = `
                    <div class="${textColor} font-black">
                        ${signo}${escHTML(r.diff)} Und
                        <div class="text-[9px] uppercase">${etiqueta}</div>
                    </div>
                    <button onclick="window.supervisionModule.showCorrectionModal('${escJS(r.id)}')"
                        class="mt-1.5 text-[10px] bg-white text-indigo-700 border border-indigo-300 px-2 py-0.5 rounded hover:bg-indigo-50 transition font-bold shadow-sm block mx-auto w-full">
                        Corregir
                    </button>
                `;
            }

            html += `
                <tr class="${rowClass} border-b border-gray-100">
                    <td class="py-2 px-3"><p class="font-bold text-gray-800 text-xs">${escHTML(r.presentacion)}</p><p class="text-[10px] text-gray-500 uppercase">${escHTML(r.marca)}</p></td>
                    <td class="py-2 px-3 text-center bg-gray-50 text-xs border-l border-r border-gray-200">${formatStockStrict(r.teorico, r.pMaster)}</td>
                    <td class="py-2 px-3 text-center text-xs">${formatStockStrict(r.fisico, r.pMaster)}</td>
                    <td class="py-2 px-3 text-center align-middle border-l border-gray-200">${diffHtml}</td>
                </tr>
            `;
        });

        if (!filtered.length) {
            html = `<tr><td colspan="4" class="text-center py-8 text-gray-500 font-medium">No se encontraron resultados con estos filtros.</td></tr>`;
        }

        tbody.innerHTML = html;
    }

    // =========================================================================
    // CORRECCIONES INDIVIDUAL Y MASIVA
    // =========================================================================
    window.supervisionModule = {
        showCorrectionModal: function(pId) {
            const item = _lastAuditData.find(r => r.id === pId);
            if (!item) return;
            const diff = item.fisico - item.teorico;

            _showModal('Resolución Individual', `
                <div class="text-left">
                    <p class="mb-4 text-sm text-gray-700">Existe una discrepancia en <b>${escHTML(item.presentacion)}</b>.</p>
                    <div class="flex justify-between bg-gray-100 p-3 rounded-lg border border-gray-300 mb-4 text-sm">
                        <div class="text-center w-1/2 border-r border-gray-300">
                            <span class="block text-[10px] font-bold text-gray-500 uppercase">Teórico (Matemática)</span>
                            <span class="text-xl font-black text-gray-800">${escHTML(item.teorico)}</span>
                        </div>
                        <div class="text-center w-1/2">
                            <span class="block text-[10px] font-bold text-gray-500 uppercase">Físico (BD Vendedor)</span>
                            <span class="text-xl font-black text-gray-800">${escHTML(item.fisico)}</span>
                        </div>
                    </div>
                    <p class="text-xs font-bold text-gray-600 mb-2 uppercase tracking-wide">Seleccione la solución:</p>
                    <div class="space-y-3">
                        <button onclick="window.supervisionModule.applyCorrection('${escJS(pId)}', 'TO_TEORICO', ${Number(item.teorico) || 0}, ${Number(item.fisico) || 0})"
                            class="w-full text-left p-3 border border-gray-300 rounded-lg hover:bg-blue-50 hover:border-blue-400 transition group">
                            <div class="font-bold text-blue-800">Mantener el Teórico (${escHTML(item.teorico)})</div>
                            <div class="text-xs text-gray-500 mt-1">Sobrescribe la Base de Datos para igualarla a la matemática.</div>
                        </button>
                        <button onclick="window.supervisionModule.applyCorrection('${escJS(pId)}', 'TO_FISICO', ${Number(item.teorico) || 0}, ${Number(item.fisico) || 0})"
                            class="w-full text-left p-3 border border-gray-300 rounded-lg hover:bg-orange-50 hover:border-orange-400 transition group">
                            <div class="font-bold text-orange-800">Mantener el Físico (${escHTML(item.fisico)})</div>
                            <div class="text-xs text-gray-500 mt-1">Crea un ajuste de <b>${diff > 0 ? '+'+diff : diff} Und</b> en el historial.</div>
                        </button>
                    </div>
                </div>
            `, null, 'Cerrar');
        },

        applyCorrection: async function(pId, type, teorico, fisico) {
            const userId = document.getElementById('auditUserSelect').value;
            if (!userId) return;
            const diff = fisico - teorico;
            _showModal('Progreso', 'Aplicando corrección de auditoría...', null, '', null, false);
            try {
                if (type === 'TO_TEORICO') {
                    // Solo se sobrescribe si el stock sigue siendo el que se auditó: si el
                    // vendedor vendió algo mientras tanto, se pide volver a auditar.
                    await _aTeoricoSeguro(userId, [{ id: pId, teorico, fisico }]);
                } else {
                    await _setDoc(_doc(_collection(_db, `artifacts/${_appId}/users/${userId}/historial_correcciones`)), {
                        fecha: new Date(), usuarioId: _userId, tipoAjuste: 'AUDITORIA_RESOLUCION',
                        detalles: [{ productoId: pId, ajusteBase: diff, nota: 'Ajuste de cuadre en auditoría (Físico manda)' }]
                    });
                }
                await executeAudit();
                setTimeout(() => _showModal('Éxito', 'Corrección aplicada exitosamente.'), 400);
            } catch (e) {
                if (e && e.message === 'STOCK_CAMBIO') { _avisoStockCambio(e); await executeAudit(); return; }
                console.error(e);
                _showModal('Error', escHTML('Fallo al corregir: ' + e.message));
            }
        },

        showBulkCorrectionModal: function() {
            const errores = _lastAuditData.filter(r => r.diff !== 0);
            if (!errores.length) return;
            _showModal('Corrección Masiva de Errores', `
                <div class="text-left">
                    <p class="mb-4 text-sm text-gray-700">Se detectaron <b>${errores.length} productos</b> con diferencias.</p>
                    <div class="space-y-3">
                        <button onclick="window.supervisionModule.applyBulkCorrection('TO_TEORICO')"
                            class="w-full text-left p-3 border border-gray-300 rounded-lg hover:bg-blue-50 hover:border-blue-400 transition group">
                            <div class="font-bold text-blue-800">Mantener el Teórico en Todos (La Matemática Manda)</div>
                            <div class="text-xs text-gray-500 mt-1">Se sobrescribirá el stock de los ${errores.length} productos para igualarlos a la matemática.</div>
                        </button>
                        <button onclick="window.supervisionModule.applyBulkCorrection('TO_FISICO')"
                            class="w-full text-left p-3 border border-gray-300 rounded-lg hover:bg-orange-50 hover:border-orange-400 transition group">
                            <div class="font-bold text-orange-800">Mantener el Físico en Todos (La Realidad Manda)</div>
                            <div class="text-xs text-gray-500 mt-1">Se creará un ajuste maestro en el historial que justificará las diferencias de los ${errores.length} productos.</div>
                        </button>
                    </div>
                </div>
            `, null, 'Cancelar');
        },

        applyBulkCorrection: async function(type) {
            const userId = document.getElementById('auditUserSelect').value;
            if (!userId) return;
            const errores = _lastAuditData.filter(r => r.diff !== 0);
            if (!errores.length) return;

            _showModal('Progreso', 'Aplicando corrección masiva en lote...', null, '', null, false);
            try {
                const batch = _writeBatch(_db);

                if (type === 'TO_TEORICO') {
                    for (let i = 0; i < errores.length; i += 200) {
                        await _aTeoricoSeguro(userId, errores.slice(i, i + 200));
                    }
                } else {
                    batch.set(_doc(_collection(_db, `artifacts/${_appId}/users/${userId}/historial_correcciones`)), {
                        fecha: new Date(), usuarioId: _userId, tipoAjuste: 'AUDITORIA_RESOLUCION_MASIVA',
                        detalles: errores.map(item => ({ productoId: item.id, ajusteBase: item.diff, nota: 'Ajuste masivo de cuadre en auditoría' }))
                    });
                    await batch.commit();
                }

                await executeAudit();
                setTimeout(() => _showModal('Éxito', 'Corrección masiva aplicada exitosamente.'), 400);
            } catch (e) {
                if (e && e.message === 'STOCK_CAMBIO') { _avisoStockCambio(e); await executeAudit(); return; }
                console.error(e);
                _showModal('Error', escHTML('Fallo al corregir en lote: ' + e.message));
            }
        }
    };

})();
