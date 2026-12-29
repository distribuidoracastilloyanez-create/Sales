/* Protección de textos: respaldo por si en este equipo quedó una versión anterior de comun.js (ver comun.js, SEGURIDAD). */
if (!window.escHTML) { window.escHTML = t => String(t == null ? '' : t).replace(/&(?!(?:amp|lt|gt|quot|nbsp|#39);)|[<>"']/g, c => `&#${c.charCodeAt(0)};`); window.escURL = u => /^(https?:|blob:|data:image\/(?!svg)|[^:]*$)/i.test(String(u || '').trim()) ? window.escHTML(u) : '#'; window.escJS = t => String(t == null ? '' : t).replace(/[\\'"\r\n]/g, c => '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`); }
// --- Módulo de Inventario ---

(function() {
    let _db, _userId, _userRole, _appId, _mainContent, _floatingControls, _activeListeners;
    let _showMainMenu, _showModal, _showAddItemModal, _populateDropdown;
    let _collection, _onSnapshot, _doc, _addDoc, _setDoc, _deleteDoc, _query, _where, _getDocs, _writeBatch, _getDoc;
    let _increment;
    let _runTransaction; 

    // --- SISTEMA DE CACHÉ DOBLE ---
    let _masterCatalogCache = {}; 
    let _userStockCache = {};     
    let _inventarioCache = [];   
    
    let _listenersUnsubscribes = []; 
    let _lastFilters = { searchTerm: '', rubro: '', segmento: '', marca: '' };
    // Edición de precios en línea (solo admin): productoId -> { cj?, paq?, und? }
    // Nada se escribe en Firestore hasta que se presiona "Guardar precios".
    let _precioCambios = {};
    // Posición de scroll de la lista de productos. null = conservar la que tenga.
    let _listaScrollTop = null;
    let _recargaTempState = {}; 
    let _recargaModelosState = {}; // productId -> { modelo: unidadesAAgregar } (recarga por modelo)

    const PUBLIC_DATA_ID = window.AppConfig.PUBLIC_DATA_ID; 

    window.initInventario = function(dependencies) {
        _db = dependencies.db;
        _userId = dependencies.userId;
        _userRole = dependencies.userRole;
        _appId = dependencies.appId;
        _mainContent = dependencies.mainContent;
        _floatingControls = dependencies.floatingControls;
        _activeListeners = dependencies.activeListeners;
        _showMainMenu = dependencies.showMainMenu;
        _showModal = dependencies.showModal;
        _showAddItemModal = dependencies.showAddItemModal;
        _populateDropdown = dependencies.populateDropdown;
        _collection = dependencies.collection;
        _onSnapshot = dependencies.onSnapshot;
        _doc = dependencies.doc;
        _addDoc = dependencies.addDoc;
        _setDoc = dependencies.setDoc;
        _deleteDoc = dependencies.deleteDoc;
        _query = dependencies.query;
        _where = dependencies.where;
        _getDocs = dependencies.getDocs;
        _writeBatch = dependencies.writeBatch;
        _getDoc = dependencies.getDoc;
        _increment = dependencies.increment; 
        _runTransaction = dependencies.runTransaction;
        
        console.log("Módulo Inventario Inicializado (Bloqueo Scroll en Inputs). Public ID:", PUBLIC_DATA_ID);
    };

    function startMainInventarioListener(callback) {
        _listenersUnsubscribes.forEach(unsub => { try { unsub(); } catch(e) { /* un listener ya cerrado no es un problema */ } });
        _listenersUnsubscribes = [];

        const combineAndNotify = () => {
            _inventarioCache = [];
            const allIds = new Set([...Object.keys(_masterCatalogCache), ...Object.keys(_userStockCache)]);
            
            allIds.forEach(id => {
                const master = _masterCatalogCache[id];
                const stockData = _userStockCache[id];
                
                if (master) {
                    _inventarioCache.push({ ...master, cantidadUnidades: stockData ? (stockData.cantidadUnidades || 0) : 0, modelosStock: (stockData && stockData.modelosStock) ? stockData.modelosStock : {}, id: id });
                } else if (stockData) {
                    _inventarioCache.push({ ...stockData, id: id });
                }
            });

            if (callback && typeof callback === 'function') {
                Promise.resolve(callback()).catch(cbError => console.error("Callback Error:", cbError));
            }
        };

        const masterRef = _collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`);
        const unsubMaster = _onSnapshot(masterRef, (snap) => {
            _masterCatalogCache = {};
            snap.forEach(d => { _masterCatalogCache[d.id] = { id: d.id, ...d.data() }; });
            combineAndNotify();
        }, (err) => handleListenerError(err, "Maestro"));
        _listenersUnsubscribes.push(unsubMaster);

        const stockRef = _collection(_db, `artifacts/${_appId}/users/${_userId}/inventario`);
        const unsubStock = _onSnapshot(stockRef, (snap) => {
            _userStockCache = {};
            snap.forEach(d => { _userStockCache[d.id] = { id: d.id, ...d.data() }; });
            combineAndNotify();
        }, (err) => handleListenerError(err, "Stock"));
        _listenersUnsubscribes.push(unsubStock);

        _activeListeners.push(..._listenersUnsubscribes);
    }

    function handleListenerError(error, source) {
        if (error.code === 'permission-denied' || error.code === 'unauthenticated') return;
        if (error.code !== 'cancelled' && source === "Stock") _showModal('Error', 'Fallo de conexión inventario.');
    }

    // ==============================================================================
    // --- HELPER DE FORMATEO MATEMÁTICO DE STOCK (REGLAS DE NEGOCIO ESTRICTAS) ---
    // ==============================================================================
    function formatStockDisplay(p, forcedStockBase = null) {
        const vPor = p.ventaPor || {und: true};
        const baseUnits = forcedStockBase !== null ? forcedStockBase : (p.cantidadUnidades || 0);
        
        let prefixColor = "text-gray-800";
        if (baseUnits < 0) prefixColor = "text-red-600 font-black"; // Resaltar negativos en pantalla
        
        if (vPor.und) {
            // REGLA 1: Si se vende por unidades, forzar mostrar siempre en unidades.
            return `<span class="font-bold ${prefixColor}">${escHTML(baseUnits)} Und</span>`;
        } else {
            // REGLA 2: Si NO se vende por unidades, mostrar Cajas/Paquetes exactos y ocultar residuos.
            if (vPor.cj && p.unidadesPorCaja > 1) {
                const cjas = Math.floor(baseUnits / p.unidadesPorCaja);
                return `<span class="font-bold ${baseUnits < 0 ? 'text-red-600' : 'text-blue-700'}">${cjas} Cj</span>`;
            } else if (vPor.paq && p.unidadesPorPaquete > 1) {
                const paqs = Math.floor(baseUnits / p.unidadesPorPaquete);
                return `<span class="font-bold ${baseUnits < 0 ? 'text-red-600' : 'text-blue-700'}">${paqs} Pq</span>`;
            }
            // Fallback por si la configuración está corrupta
            return `<span class="font-bold ${prefixColor}">${escHTML(baseUnits)} Und</span>`;
        }
    }

    // ==============================================================================
    // --- MOTOR DE ORDENAMIENTO (COORDENADAS + ESCUDO ALFABÉTICO) ---
    // ==============================================================================
    window.getGlobalProductSortFunction = async () => {
        return (a, b) => {
            // 1. Nivel Rubro: Siempre alfabético
            const rStrA = (a.rubro || 'SIN RUBRO').toUpperCase();
            const rStrB = (b.rubro || 'SIN RUBRO').toUpperCase();
            if (rStrA !== rStrB) return rStrA.localeCompare(rStrB);

            // 2. Nivel Segmento: Por Coordenada visual
            const sOrdA = a.ordenSegmento ?? 9999;
            const sOrdB = b.ordenSegmento ?? 9999;
            if (sOrdA !== sOrdB) return sOrdA - sOrdB;
            const sStrA = (a.segmento || 'SIN SEGMENTO').toUpperCase();
            const sStrB = (b.segmento || 'SIN SEGMENTO').toUpperCase();
            if (sStrA !== sStrB) return sStrA.localeCompare(sStrB);

            // 3. Nivel Marca: Por Coordenada visual
            const mOrdA = a.ordenMarca ?? 9999;
            const mOrdB = b.ordenMarca ?? 9999;
            if (mOrdA !== mOrdB) return mOrdA - mOrdB;
            const mStrA = (a.marca || 'S/M').toUpperCase();
            const mStrB = (b.marca || 'S/M').toUpperCase();
            if (mStrA !== mStrB) return mStrA.localeCompare(mStrB);

            // 4. Nivel Producto: Por Coordenada visual
            const pOrdA = a.ordenProducto ?? 9999;
            const pOrdB = b.ordenProducto ?? 9999;
            if (pOrdA !== pOrdB) return pOrdA - pOrdB;
            const pStrA = (a.presentacion || '').toUpperCase();
            const pStrB = (b.presentacion || '').toUpperCase();
            return pStrA.localeCompare(pStrB);
        };
    };

    function invalidateSegmentOrderCache() {
        if (window.catalogoModule?.invalidateCache) window.catalogoModule.invalidateCache();
        if (window.ventasModule?.invalidateCache) window.ventasModule.invalidateCache();
    }

    // --- FUNCIÓN HÍBRIDA PARA POBLAR DROPDOWNS ---
    async function populateMergedDropdown(collectionName, selectId, itemKey, defaultLabel, currentValParam = null) {
        const select = document.getElementById(selectId);
        if (!select) return;
        
        const currentVal = currentValParam !== null ? currentValParam : select.value;
        const uniqueValues = new Set();
        
        _inventarioCache.forEach(p => {
             if (p[itemKey]) uniqueValues.add((p[itemKey] || '').trim().toUpperCase());
        });
        
        try {
            const snap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${_userId}/${collectionName}`));
            snap.docs.forEach(d => {
                if (d.data().name) uniqueValues.add((d.data().name || '').trim().toUpperCase());
            });
        } catch(e) {
            console.warn(`Error al cargar coleccion ${collectionName} auxiliar:`, e);
        }
        
        const sorted = [...uniqueValues].sort();
        const optionDefault = defaultLabel === 'Todos' ? 'Todos' : `-- Seleccione ${defaultLabel} --`;
        select.innerHTML = `<option value="">${optionDefault}</option>`;
        
        sorted.forEach(val => {
            const opt = document.createElement('option');
            opt.value = val;
            opt.textContent = val;
            if (val === currentVal) opt.selected = true;
            select.appendChild(opt);
        });
        
        if (currentVal && !uniqueValues.has((currentVal || '').trim().toUpperCase())) select.value = "";
    }

    // --- VISTAS ---
    window.showInventarioSubMenu = function() {
        if (_floatingControls) _floatingControls.classList.add('hidden');
        _listenersUnsubscribes.forEach(u => u()); _listenersUnsubscribes = [];
        const isAdmin = window.esAdmin();
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto max-w-lg">
                    <div class="bg-white rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabecera('Inventario', isAdmin ? 'Catálogo, recargas y herramientas de administrador' : 'Consulta y recarga de productos', 'backToMenuBtn')}
                        <div class="p-4 space-y-3">
                            ${window.Comun.tarjetaMenu('verModificarBtn', 'Ver Productos / Modificar Def.', 'Consultar el catálogo, editar precios en línea y modificar productos.')}
                            ${isAdmin ? `${window.Comun.tarjetaMenu('agregarProductoBtn', 'Agregar Producto', 'Dar de alta un producto nuevo en el catálogo maestro.')}` : ''}
                            ${window.Comun.tarjetaMenu('recargaProductosBtn', 'Recarga de Productos', 'Cargar stock al inventario de un vendedor.')}
                            ${isAdmin ? `${window.Comun.tarjetaMenu('ordenarSegmentosBtn', 'Ordenar Catálogo', 'Definir el orden en que se listan los productos.')}` : ''}
                            ${isAdmin ? `${window.Comun.tarjetaMenu('modificarDatosBtn', 'Modificar Datos Maestros', 'Rubros, segmentos y marcas del catálogo.')}` : ''}
                            ${isAdmin ? `${window.Comun.tarjetaMenu('edicionCodigosBtn', 'Edición de Códigos', 'Asignar el Cod P. (Código Polar) a varios productos a la vez.')}` : ''}
                            ${isAdmin ? `${window.Comun.tarjetaMenu('diagnosticoInvBtn', 'Diagnóstico de Inventarios', 'Buscar productos huérfanos en el stock de los vendedores.')}` : ''}
                        </div>
                    </div>
                </div>
            </div>
        `;

        document.getElementById('verModificarBtn').addEventListener('click', () => {
            _lastFilters = { searchTerm: '', rubro: '', segmento: '', marca: '' };
            showModifyDeleteView();
        });
        if (isAdmin) {
            document.getElementById('agregarProductoBtn')?.addEventListener('click', showAgregarProductoView);
            document.getElementById('ordenarSegmentosBtn')?.addEventListener('click', showOrdenarSegmentosMarcasView);
            document.getElementById('modificarDatosBtn')?.addEventListener('click', showModificarDatosView);
            document.getElementById('edicionCodigosBtn')?.addEventListener('click', showEdicionCodigosView);
            document.getElementById('diagnosticoInvBtn')?.addEventListener('click', showDiagnosticoInventariosView);
        }
        document.getElementById('recargaProductosBtn').addEventListener('click', showRecargaProductosView);
        document.getElementById('backToMenuBtn').addEventListener('click', () => {
            _listenersUnsubscribes.forEach(u => u());
            _showMainMenu();
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // EDICIÓN DE CÓDIGOS (solo admin)
    // Permite cargar el "Cod P." (Código Polar) de muchos productos de una vez,
    // en vez de entrar a editar producto por producto. El código se guarda
    // SIEMPRE en mayúsculas y debe ser ÚNICO: si se repite, se avisa.
    // ═══════════════════════════════════════════════════════════════════════
    let _codProds = [];
    let _codCambios = {};   // productoId -> código nuevo

    async function showEdicionCodigosView() {
        if (!window.esAdmin()) return;
        if (_floatingControls) _floatingControls.classList.add('hidden');
        _codCambios = {};

        _mainContent.innerHTML = `
            <div class="p-2 sm:p-3 pt-5 w-full max-w-3xl mx-auto">
                <div class="bg-white rounded-xl shadow-2xl overflow-hidden border border-slate-200">
                    <div class="px-4 py-3 flex items-center justify-between" style="background:#16305C">
                        <div>
                            <h2 class="text-base font-semibold text-white tracking-tight">Edición de Códigos</h2>
                            <p class="text-[10px] mt-0.5" style="color:#BBD2EE">Cod P. (Código Polar) de los productos</p>
                        </div>
                        <button id="codVolver" class="px-3 py-1.5 bg-white/10 text-slate-100 text-xs rounded-md hover:bg-white/20 font-medium transition">Volver</button>
                    </div>
                    <div class="p-4">
                        <div id="codAvance" class="mb-2"></div>
                        <div class="grid grid-cols-3 gap-1.5 mb-1.5">
                            <select id="codFRubro" class="text-xs border border-slate-300 rounded-md p-1.5 bg-white outline-none"><option value="">Rubro</option></select>
                            <select id="codFSegmento" class="text-xs border border-slate-300 rounded-md p-1.5 bg-white outline-none"><option value="">Segmento</option></select>
                            <select id="codFMarca" class="text-xs border border-slate-300 rounded-md p-1.5 bg-white outline-none"><option value="">Marca</option></select>
                        </div>
                        <div class="flex gap-1.5 mb-2">
                            <input type="text" id="codBuscar" placeholder="Buscar producto..." class="flex-1 min-w-0 text-xs border border-slate-300 rounded-md p-2 outline-none focus:ring-2 focus:ring-slate-400">
                            <select id="codFEstado" class="w-32 text-xs border border-slate-300 rounded-md p-1.5 bg-white outline-none">
                                <option value="">Todos</option>
                                <option value="sin">Sin código</option>
                                <option value="con">Con código</option>
                            </select>
                        </div>
                        <div id="codLista" class="max-h-[50vh] overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                            <p class="text-xs text-slate-400 text-center py-6 animate-pulse">Cargando productos...</p>
                        </div>
                        <button id="codGuardar" class="w-full mt-3 py-2.5 bg-[#16305C] text-white rounded-lg font-semibold text-sm hover:bg-[#0F2346] transition disabled:opacity-40" disabled>Guardar cambios</button>
                    </div>
                </div>
            </div>`;
        document.getElementById('codVolver').addEventListener('click', showInventarioSubMenu);
        document.getElementById('codGuardar').addEventListener('click', guardarCodigos);

        try {
            const snap = window.getCatalogoSnapshot
                ? await window.getCatalogoSnapshot(true)
                : await _getDocs(_collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`));
            _codProds = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            try { const fn = window.getGlobalProductSortFunction ? await window.getGlobalProductSortFunction() : null; if (fn) _codProds.sort(fn); } catch (e) { console.error('Inventario: no se pudo aplicar el orden global; la lista queda sin ordenar.', e); }
        } catch (e) {
            document.getElementById('codLista').innerHTML = '<p class="text-xs text-red-500 text-center py-6">Error al cargar el catálogo.</p>';
            return;
        }

        const uniq = (arr) => [...new Set(arr.filter(Boolean))].sort((a, b) => a.localeCompare(b));
        document.getElementById('codFRubro').innerHTML = '<option value="">Rubro</option>' + uniq(_codProds.map(p => p.rubro)).map(v => `<option>${escHTML(v)}</option>`).join('');
        ['codFRubro', 'codFSegmento', 'codFMarca', 'codFEstado'].forEach(id =>
            document.getElementById(id).addEventListener('change', renderCodLista));
        document.getElementById('codBuscar').addEventListener('input', renderCodLista);
        renderCodLista();
    }

    function renderCodLista() {
        const cont = document.getElementById('codLista');
        if (!cont) return;
        const uniq = (arr) => [...new Set(arr.filter(Boolean))].sort((a, b) => a.localeCompare(b));
        const rv = document.getElementById('codFRubro').value;
        const sv = document.getElementById('codFSegmento').value;
        const mv = document.getElementById('codFMarca').value;
        const est = document.getElementById('codFEstado').value;
        const q = (document.getElementById('codBuscar').value || '').toLowerCase().trim();

        // Filtros en cascada
        document.getElementById('codFSegmento').innerHTML = '<option value="">Segmento</option>' +
            uniq(_codProds.filter(p => !rv || p.rubro === rv).map(p => p.segmento)).map(v => `<option ${v === sv ? 'selected' : ''}>${escHTML(v)}</option>`).join('');
        document.getElementById('codFMarca').innerHTML = '<option value="">Marca</option>' +
            uniq(_codProds.filter(p => (!rv || p.rubro === rv) && (!sv || p.segmento === sv)).map(p => p.marca)).map(v => `<option ${v === mv ? 'selected' : ''}>${escHTML(v)}</option>`).join('');

        const valorDe = (p) => (_codCambios[p.id] !== undefined ? _codCambios[p.id] : (p.codigoPolar || ''));

        let lista = _codProds.filter(p =>
            (!rv || p.rubro === rv) && (!sv || p.segmento === sv) && (!mv || p.marca === mv) &&
            (!q || [p.presentacion, p.marca, p.segmento].filter(Boolean).join(' ').toLowerCase().includes(q)));
        if (est === 'sin') lista = lista.filter(p => !valorDe(p));
        if (est === 'con') lista = lista.filter(p => !!valorDe(p));

        // Avance global
        const conCod = _codProds.filter(p => valorDe(p)).length;
        const avance = document.getElementById('codAvance');
        if (avance) {
            const pct = _codProds.length ? Math.round(conCod * 100 / _codProds.length) : 0;
            avance.innerHTML = `
                <div class="bg-slate-50 border border-slate-200 rounded-lg p-2">
                    <div class="flex justify-between text-[11px] font-semibold text-slate-600">
                        <span>${conCod} de ${_codProds.length} productos con Cod P.</span>
                        <span>${pct}%</span>
                    </div>
                    <div class="h-1.5 bg-slate-200 rounded mt-1 overflow-hidden"><div class="h-full bg-slate-700" style="width:${pct}%"></div></div>
                </div>`;
        }

        if (!lista.length) {
            cont.innerHTML = '<p class="text-xs text-slate-400 text-center py-6">Sin productos que coincidan.</p>';
            return;
        }
        cont.innerHTML = lista.map(p => {
            const val = valorDe(p);
            const cambiado = _codCambios[p.id] !== undefined;
            return `
            <div class="flex items-center gap-2 px-2.5 py-1.5 ${cambiado ? 'bg-amber-50' : ''}">
                <div class="flex-1 min-w-0">
                    <div class="text-xs font-semibold text-slate-800 truncate">${escHTML(p.presentacion || '')}</div>
                    <div class="text-[10px] text-slate-400 truncate">${escHTML([p.rubro, p.segmento, p.marca].filter(Boolean).join(' · '))}</div>
                </div>
                <input type="text" value="${escHTML(val)}" data-id="${escHTML(p.id)}" placeholder="Cod P."
                       class="cod-inp w-28 shrink-0 px-2 py-1.5 border border-slate-300 rounded text-xs font-bold text-center uppercase outline-none focus:ring-2 focus:ring-slate-400">
            </div>`;
        }).join('');

        cont.querySelectorAll('.cod-inp').forEach(i => i.addEventListener('input', () => {
            i.value = i.value.toUpperCase();
            const id = i.dataset.id;
            const orig = (_codProds.find(p => p.id === id)?.codigoPolar || '');
            const nuevo = i.value.trim().toUpperCase();
            if (nuevo === orig) delete _codCambios[id]; else _codCambios[id] = nuevo;
            document.getElementById('codGuardar').disabled = Object.keys(_codCambios).length === 0;
            document.getElementById('codGuardar').textContent = Object.keys(_codCambios).length
                ? `Guardar ${Object.keys(_codCambios).length} cambio(s)` : 'Guardar cambios';
            // Aviso inmediato si el código ya está en uso por otro producto
            const dup = nuevo && _codProds.some(p => p.id !== id &&
                ((_codCambios[p.id] !== undefined ? _codCambios[p.id] : (p.codigoPolar || '')) === nuevo));
            i.classList.toggle('border-red-500', !!dup);
            i.classList.toggle('bg-red-50', !!dup);
            i.title = dup ? 'Este código ya está asignado a otro producto' : '';
        }));
    }

    async function guardarCodigos() {
        const ids = Object.keys(_codCambios);
        if (!ids.length) return;

        // Validar unicidad antes de guardar
        const mapa = {};
        const repetidos = [];
        _codProds.forEach(p => {
            const v = (_codCambios[p.id] !== undefined ? _codCambios[p.id] : (p.codigoPolar || '')).trim().toUpperCase();
            if (!v) return;
            if (mapa[v]) repetidos.push({ codigo: v, a: mapa[v], b: p.presentacion || p.id });
            else mapa[v] = p.presentacion || p.id;
        });
        if (repetidos.length) {
            _showModal('Códigos repetidos',
                `El Cod P. debe ser único. Se encontraron códigos asignados a más de un producto:<br><br>` +
                repetidos.slice(0, 6).map(r => `<div class="text-xs"><strong>${escHTML(r.codigo)}</strong>: ${escHTML(r.a)} / ${escHTML(r.b)}</div>`).join('') +
                `<br>Corrige esos códigos antes de guardar.`);
            return;
        }

        const btn = document.getElementById('codGuardar');
        btn.disabled = true; btn.textContent = 'Guardando...';
        try {
            let batch = _writeBatch(_db);
            let ops = 0;
            for (const id of ids) {
                batch.set(_doc(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`, id),
                          { codigoPolar: _codCambios[id], lastUpdated: new Date() }, { merge: true });
                ops++;
                if (ops >= 400) { await batch.commit(); batch = _writeBatch(_db); ops = 0; }
            }
            if (ops > 0) await batch.commit();
            // Reflejar en memoria y refrescar el caché global del catálogo
            ids.forEach(id => { const p = _codProds.find(x => x.id === id); if (p) p.codigoPolar = _codCambios[id]; });
            window.invalidarCatalogo?.();
            _codCambios = {};
            btn.textContent = 'Guardar cambios';
            renderCodLista();
            _showModal('Guardado', `Se actualizaron ${ids.length} código(s).`);
        } catch (e) {
            console.error('Códigos:', e);
            _showModal('Error', 'No se pudieron guardar los códigos.');
            btn.disabled = false; btn.textContent = 'Guardar cambios';
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // DIAGNÓSTICO DE INVENTARIOS (solo admin)
    // Detecta "productos huérfanos": documentos en el inventario de un vendedor
    // cuyo ID ya NO existe en el catálogo maestro (producto eliminado o recreado).
    // Son los que producen la hoja "SIN RUBRO" en los cierres.
    // Se cruzan contra 'productos_eliminados' para poder decir QUÉ producto era.
    // ═══════════════════════════════════════════════════════════════════════
    let _diagHuerfanos = []; // [{uid, vendedor, productoId, cantidad, nombre, fechaEliminado, eliminadoPor}]
    let _diagFallos = [];    // vendedores cuyo inventario no se pudo leer en el diagnóstico

    async function showDiagnosticoInventariosView() {
        if (!window.esAdmin()) { _showModal('Acceso denegado', 'Solo los administradores pueden usar esta herramienta.'); return; }
        _mainContent.innerHTML = `
            <div class="p-3 pt-6 w-full max-w-3xl mx-auto">
                <div class="bg-white rounded-xl shadow-lg overflow-hidden">
                    ${window.Comun.cabecera('Diagnóstico de Inventarios', 'Productos huérfanos en el stock de los vendedores', 'diagVolver')}
                    <div class="p-4">
                    <p class="text-gray-500 mb-3 text-xs">Busca productos que quedaron en el inventario de los vendedores pero que ya no existen en el catálogo maestro. Son los que generan la hoja "SIN RUBRO" en los cierres.</p>
                    <div id="diagCont"><p class="text-sm text-gray-400 text-center py-6 animate-pulse">Revisando inventarios de todos los vendedores...</p></div>
                </div>
                    </div>
            </div>`;
        document.getElementById('diagVolver').addEventListener('click', window.showInventarioSubMenu);

        try {
            // 1. Catálogo maestro (IDs vigentes)
            const masterSnap = window.getCatalogoSnapshot
                ? await window.getCatalogoSnapshot(true)
                : await _getDocs(_collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`));
            const idsVigentes = new Set(masterSnap.docs.map(d => d.id));

            // 2. Archivo de productos eliminados (para saber qué era cada huérfano)
            const tumbas = {};
            try {
                const tSnap = await _getDocs(_collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos_eliminados`));
                tSnap.docs.forEach(d => { tumbas[d.id] = d.data(); });
            } catch (e) {
                // Sin el archivo de eliminados los huérfanos salen "sin registro"
                console.error('Inventario: no se pudo leer el archivo de productos eliminados.', e);
            }

            // 3. Vendedores (rol legado: 'user' o 'vendedor')
            const usersSnap = await _getDocs(_query(_collection(_db, 'users'), _where('role', 'in', ['user', 'vendedor'])));
            const vendedores = usersSnap.docs.map(d => ({ uid: d.id, ...d.data() }));

            // 4. Revisar el inventario de cada vendedor
            _diagHuerfanos = [];
            _diagFallos = [];
            for (const v of vendedores) {
                const nombreVend = [v.nombre, v.apellido].filter(Boolean).join(' ') || v.email || v.uid;
                try {
                    const invSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${v.uid}/inventario`));
                    invSnap.docs.forEach(d => {
                        if (idsVigentes.has(d.id)) return; // producto vigente, todo bien
                        const data = d.data() || {};
                        const t = tumbas[d.id] || {};
                        _diagHuerfanos.push({
                            uid: v.uid,
                            vendedor: nombreVend,
                            productoId: d.id,
                            cantidad: data.cantidadUnidades || 0,
                            nombre: [t.marca, t.segmento, t.presentacion].filter(Boolean).join(' · ') || '(sin registro del producto)',
                            rubro: t.rubro || '',
                            fechaEliminado: t.fechaEliminado && t.fechaEliminado.toDate ? t.fechaEliminado.toDate().toLocaleDateString('es-ES', { timeZone: 'America/Caracas' }) : '',
                            eliminadoPor: t.eliminadoPor || ''
                        });
                    });
                } catch (e) {
                    // Si falta el inventario de un vendedor el diagnóstico queda incompleto
                    console.error('Inventario: no se pudo leer el inventario del vendedor', v.uid, e);
                    _diagFallos.push(nombreVend);
                }
            }
            _diagRender(vendedores.length);
        } catch (e) {
            console.error('diagnóstico:', e);
            const c = document.getElementById('diagCont');
            if (c) c.innerHTML = '<p class="text-sm text-red-500 text-center py-6">Error al revisar los inventarios.</p>';
        }
    }

    function _diagRender(totalVendedores) {
        const cont = document.getElementById('diagCont');
        if (!cont) return;

        // Un diagnóstico al que le faltan vendedores no sirve para decidir nada:
        // más vale decir que quedó incompleto que dar un "todo en orden" falso.
        const avisoFallos = _diagFallos.length
            ? `<div class="mb-3 p-3 rounded-lg border border-amber-300 bg-amber-50 text-[12px] text-amber-900 leading-snug">
                   <strong>Diagnóstico incompleto.</strong> No se pudo leer el inventario de:
                   ${escHTML(_diagFallos.join(', '))}. Revise la conexión y vuelva a ejecutarlo.
               </div>`
            : '';

        if (!_diagHuerfanos.length) {
            cont.innerHTML = avisoFallos + `<div class="text-center py-8">
                <p class="${_diagFallos.length ? 'text-gray-700' : 'text-emerald-700'} font-bold">${_diagFallos.length ? 'Sin huérfanos en lo revisado' : 'Todo en orden'}</p>
                <p class="text-xs text-gray-500 mt-1">No se encontraron productos huérfanos en los ${totalVendedores - _diagFallos.length} vendedores revisados.</p>
            </div>`;
            return;
        }
        const vacios = _diagHuerfanos.filter(h => !h.cantidad);
        const conStock = _diagHuerfanos.filter(h => h.cantidad);
        const fila = (h) => `
            <div class="flex items-center gap-2 py-2 border-b border-gray-100">
                <div class="flex-1 min-w-0">
                    <div class="text-xs font-semibold text-gray-800 truncate">${escHTML(h.nombre)}</div>
                    <div class="text-[10px] text-gray-500 truncate">${escHTML(h.vendedor)}${h.fechaEliminado ? escHTML(' · eliminado el ' + h.fechaEliminado) : ''}</div>
                    <div class="text-[9px] text-gray-300 truncate">${escHTML(h.productoId)}</div>
                </div>
                <div class="shrink-0 text-right">
                    <div class="text-xs font-black ${h.cantidad ? 'text-amber-600' : 'text-gray-400'}">${escHTML(h.cantidad)} und</div>
                </div>
            </div>`;
        cont.innerHTML = avisoFallos + `
            <div class="bg-rose-50 border border-rose-200 rounded-lg p-3 mb-3">
                <div class="text-sm font-bold text-rose-800">${_diagHuerfanos.length} producto(s) huérfano(s)</div>
                <div class="text-[11px] text-rose-700 mt-0.5">${vacios.length} sin existencias (se pueden limpiar) · ${conStock.length} con existencias (requieren decisión)</div>
            </div>

            ${conStock.length ? `
            <div class="mb-4">
                <h3 class="text-xs font-black text-amber-700 uppercase tracking-wide mb-1">Con existencias — revisar antes de borrar</h3>
                <p class="text-[10px] text-gray-500 mb-1">Estas unidades pueden ser mercancía real que el vendedor aún tiene. Descárgala o ajústala antes de eliminar el registro.</p>
                <div class="max-h-56 overflow-y-auto">${conStock.map(fila).join('')}</div>
            </div>` : ''}

            ${vacios.length ? `
            <div class="mb-4">
                <h3 class="text-xs font-black text-gray-600 uppercase tracking-wide mb-1">Sin existencias — limpieza segura</h3>
                <div class="max-h-56 overflow-y-auto">${vacios.map(fila).join('')}</div>
                <button id="diagLimpiar" class="w-full mt-2 px-4 py-2.5 bg-rose-600 text-white text-sm font-bold rounded-lg shadow hover:bg-rose-700">Eliminar los ${vacios.length} registros en 0</button>
            </div>` : ''}
        `;
        document.getElementById('diagLimpiar')?.addEventListener('click', () => _diagLimpiarVacios(vacios));
    }

    async function _diagLimpiarVacios(lista) {
        if (!lista.length) return;
        _showModal('Confirmar limpieza',
            `Se eliminarán <b>${lista.length}</b> registros de productos que ya no existen en el catálogo y que están en <b>0 unidades</b>.<br><br>No afecta ventas ni cierres anteriores (cada venta guarda su propia copia de los datos del producto).`,
            async () => {
                _showModal('Progreso', 'Limpiando registros...');
                try {
                    let batch = _writeBatch(_db);
                    let ops = 0, hechos = 0;
                    for (const h of lista) {
                        batch.delete(_doc(_db, `artifacts/${_appId}/users/${h.uid}/inventario`, h.productoId));
                        ops++; hechos++;
                        if (ops >= 400) { await batch.commit(); batch = _writeBatch(_db); ops = 0; }
                    }
                    if (ops > 0) await batch.commit();
                    _showModal('Listo', `Se eliminaron ${hechos} registros huérfanos.`, showDiagnosticoInventariosView, 'Ver de nuevo');
                } catch (e) {
                    console.error(e);
                    _showModal('Error', 'No se pudo completar la limpieza.');
                }
            }, 'Sí, eliminar', null, true);
    }

    function getFiltrosHTML(prefix) {
        const currentSearch = _lastFilters.searchTerm || '';
        return `
            <div class="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6 p-4 border rounded-lg bg-white shadow-sm">
                <input type="text" id="${prefix}-search-input" placeholder="Buscar por Nombre, Marca o Segmento..." class="md:col-span-4 w-full px-4 py-3 border rounded-lg text-sm bg-gray-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none transition" value="${escHTML(currentSearch)}">
                <div>
                    <label for="${prefix}-filter-rubro" class="text-xs font-bold text-gray-500 uppercase tracking-wider">Rubro</label>
                    <select id="${prefix}-filter-rubro" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm bg-gray-50 outline-none focus:ring-2 focus:ring-blue-500"><option value="">Todos</option></select>
                </div>
                <div>
                    <label for="${prefix}-filter-segmento" class="text-xs font-bold text-gray-500 uppercase tracking-wider">Segmento</label>
                    <select id="${prefix}-filter-segmento" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm bg-gray-50 outline-none focus:ring-2 focus:ring-blue-500" disabled><option value="">Todos</option></select>
                </div>
                <div>
                    <label for="${prefix}-filter-marca" class="text-xs font-bold text-gray-500 uppercase tracking-wider">Marca</label>
                    <select id="${prefix}-filter-marca" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm bg-gray-50 outline-none focus:ring-2 focus:ring-blue-500" disabled><option value="">Todos</option></select>
                </div>
                <button id="${prefix}-clear-filters-btn" class="bg-gray-200 text-sm font-bold text-gray-700 rounded-lg self-end py-2 px-4 hover:bg-gray-300 transition-colors">Limpiar Filtros</button>
            </div>
        `;
    }

    function setupFiltros(prefix, renderCallback) {
        const searchInput=document.getElementById(`${prefix}-search-input`);
        const rubroFilter=document.getElementById(`${prefix}-filter-rubro`);
        const segmentoFilter=document.getElementById(`${prefix}-filter-segmento`);
        const marcaFilter=document.getElementById(`${prefix}-filter-marca`);
        const clearBtn=document.getElementById(`${prefix}-clear-filters-btn`);
        if(!searchInput || !rubroFilter || !segmentoFilter || !marcaFilter || !clearBtn) return {};

        function updateDependentDropdowns(trigger) {
            const selectedRubro = rubroFilter.value;
            const currentSegmentoValue = (trigger === 'init' || trigger === 'rubro') ? _lastFilters.segmento : segmentoFilter.value;
            const currentMarcaValue = (trigger === 'init' || trigger === 'rubro' || trigger === 'segmento') ? _lastFilters.marca : marcaFilter.value;

            segmentoFilter.innerHTML = '<option value="">Todos</option>'; segmentoFilter.disabled = true; segmentoFilter.value = "";
            if (selectedRubro) {
                const segmentos = [...new Set(_inventarioCache.filter(p => p.rubro === selectedRubro && p.segmento).map(p => p.segmento))].sort();
                if (segmentos.length > 0) {
                    segmentos.forEach(s => { const option = document.createElement('option'); option.value = s; option.textContent = s; if (s === currentSegmentoValue) { option.selected = true; } segmentoFilter.appendChild(option); });
                    segmentoFilter.disabled = false; segmentoFilter.value = currentSegmentoValue; 
                }
            }
            if (segmentoFilter.value !== currentSegmentoValue) { _lastFilters.segmento = ''; }

            marcaFilter.innerHTML = '<option value="">Todos</option>'; marcaFilter.disabled = true; marcaFilter.value = "";
            if (selectedRubro) {
                const marcas = [...new Set(_inventarioCache.filter(p => p.rubro === selectedRubro && (!segmentoFilter.value || p.segmento === segmentoFilter.value) && p.marca).map(p => p.marca))].sort();
                if (marcas.length > 0) {
                    marcas.forEach(m => { const option = document.createElement('option'); option.value = m; option.textContent = m; if (m === currentMarcaValue) { option.selected = true; } marcaFilter.appendChild(option); });
                    marcaFilter.disabled = false; marcaFilter.value = currentMarcaValue;
                }
            }
            if (marcaFilter.value !== currentMarcaValue) { _lastFilters.marca = ''; }
        }

        const applyAndSaveChanges = () => {
            _listaScrollTop = 0; // al cambiar un filtro la lista arranca desde arriba
            _lastFilters.searchTerm = searchInput.value || '';
            _lastFilters.rubro = rubroFilter.value || '';
            _lastFilters.segmento = segmentoFilter.value || '';
            _lastFilters.marca = marcaFilter.value || '';
            if (typeof renderCallback === 'function') renderCallback();
        };

        searchInput.addEventListener('input', applyAndSaveChanges);
        rubroFilter.addEventListener('change', () => { _lastFilters.segmento = ''; _lastFilters.marca = ''; updateDependentDropdowns('rubro'); applyAndSaveChanges(); });
        segmentoFilter.addEventListener('change', () => { _lastFilters.marca = ''; updateDependentDropdowns('segmento'); applyAndSaveChanges(); });
        marcaFilter.addEventListener('change', applyAndSaveChanges);
        clearBtn.addEventListener('click', () => { searchInput.value = ''; rubroFilter.value = ''; _lastFilters.segmento = ''; _lastFilters.marca = ''; updateDependentDropdowns('rubro'); applyAndSaveChanges(); });
        
        return { updateDependentDropdowns };
    }

    async function showModifyDeleteView() {
        if (_floatingControls) _floatingControls.classList.add('hidden'); 
        const isAdmin = window.esAdmin();
        _precioCambios = {}; // se entra siempre sin cambios de precio pendientes
       
        _mainContent.innerHTML = `
            <div class="p-2 md:p-6 pt-8 max-w-7xl mx-auto"> 
                <div class="bg-white rounded-xl shadow-lg overflow-hidden">
                    ${window.Comun.cabecera(isAdmin ? 'Gestión del Catálogo' : 'Consultar Inventario', isAdmin ? 'Ver, editar precios y modificar productos' : 'Stock y precios de los productos', 'backToInventarioBtnTop')}
                    <div class="p-3 md:p-5">
                    
                    ${getFiltrosHTML('modify')} 

                    ${isAdmin ? `
                    <div class="mb-4 p-3 rounded-lg border border-emerald-200 bg-emerald-50/70 flex flex-col lg:flex-row lg:items-center gap-3">
                        <p class="text-xs text-emerald-900 flex-1 leading-relaxed">
                            <strong>Edición rápida de precios:</strong> escribe el nuevo precio directamente en la columna <strong>Precio</strong>.
                            Los cambios se marcan en amarillo y se guardan todos juntos, sin salir de esta pantalla ni perder los filtros.
                        </p>
                        <div class="flex items-center gap-2 shrink-0">
                            <input type="number" id="precioAjustePct" step="0.01" placeholder="%" title="Ejemplo: 5 sube 5%, -5 baja 5%" class="w-24 px-2 py-2 border border-emerald-300 rounded-lg text-sm text-center font-bold outline-none focus:ring-2 focus:ring-emerald-400">
                            <button id="precioAjusteBtn" class="px-4 py-2 bg-emerald-600 text-white text-xs font-bold rounded-lg shadow hover:bg-emerald-700 transition whitespace-nowrap">Aplicar % a lo filtrado</button>
                        </div>
                    </div>` : ''}

                    <div id="productosListContainer" class="overflow-x-auto max-h-[65vh] border border-gray-300 rounded-xl shadow-inner bg-white"> 
                         <p class="text-gray-500 text-center p-8 font-medium animate-pulse">Cargando y organizando inventario...</p>
                    </div> 

                    ${isAdmin ? `
                    <div id="precioBarra" class="hidden sticky bottom-3 z-30 mt-4 bg-white border-2 border-emerald-500 rounded-xl shadow-2xl p-3 flex items-center gap-3 flex-wrap">
                        <span id="precioBarraTxt" class="text-sm font-bold text-emerald-800 flex-1 min-w-[170px]"></span>
                        <button id="precioDescartar" class="px-4 py-2 bg-gray-200 text-gray-700 text-xs font-bold rounded-lg hover:bg-gray-300 transition">Descartar</button>
                        <button id="precioGuardar" class="px-6 py-2 bg-emerald-600 text-white text-sm font-bold rounded-lg shadow hover:bg-emerald-700 transition">Guardar precios</button>
                    </div>` : ''}
                    
                    <div class="mt-6 flex flex-col sm:flex-row gap-4 justify-between"> 
                        <button id="backToInventarioBtnBottom" class="w-full sm:w-auto px-8 py-3 bg-white border border-[#16305C] text-[#16305C] font-bold rounded-lg shadow hover:bg-[#EEF3FA] transition-colors">Volver al Menú</button> 
                        ${isAdmin ? `<button id="deleteAllProductosBtn" class="w-full sm:w-auto px-8 py-3 bg-red-600 text-white font-bold rounded-lg shadow hover:bg-red-700 transition-colors">Eliminar Todo el Catálogo</button>` : ''} 
                    </div> 
                </div>
                    </div> 
            </div>`;

        document.getElementById('backToInventarioBtnTop').addEventListener('click', showInventarioSubMenu);
        document.getElementById('backToInventarioBtnBottom').addEventListener('click', showInventarioSubMenu);
        
        if (isAdmin) {
            document.getElementById('deleteAllProductosBtn')?.addEventListener('click', handleDeleteAllProductos);
            document.getElementById('precioAjusteBtn')?.addEventListener('click', ajustarPreciosFiltrados);
            document.getElementById('precioGuardar')?.addEventListener('click', guardarPrecios);
            document.getElementById('precioDescartar')?.addEventListener('click', descartarPrecios);
            _actualizarBarraPrecios();
        }

        const baseRender = () => renderProductosList('productosListContainer', !isAdmin);
        const { updateDependentDropdowns } = setupFiltros('modify', baseRender);

        let isFirstLoad = true;
        const smartListenerCallback = async () => {
            await baseRender();
            populateMergedDropdown('rubros', 'modify-filter-rubro', 'rubro', 'Todos', _lastFilters.rubro); 
            if (isFirstLoad && _inventarioCache.length > 0) {
                updateDependentDropdowns('init');
                await baseRender();
                isFirstLoad = false;
            }
        };
        startMainInventarioListener(smartListenerCallback);
    }

    // Corrige a 0 los productos con stock físico negativo del inventario del vendedor.
    // La información de faltantes NO se pierde: queda en el reporte de "No despachado".
    async function corregirStockNegativo() {
        const negativos = _inventarioCache.filter(p => (p.cantidadUnidades || 0) < 0);
        if (!negativos.length) { _showModal('Sin negativos', 'No hay productos con stock negativo.'); return; }
        _showModal('Corregir negativos', `Se encontraron <strong>${negativos.length}</strong> producto(s) con stock negativo. Se pondrán en <strong>0</strong> para que las recargas sean coherentes. La información de faltantes se conserva en el reporte de Pre-Venta. ¿Continuar?`, async () => {
            try {
                const batch = _writeBatch(_db);
                negativos.forEach(p => {
                    const ref = _doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, p.id);
                    // merge NO borra un mapa con {}; hay que setear cada clave existente a 0
                    const _zeroMod = {}; Object.keys(p.modelosStock || {}).forEach(k => { _zeroMod[k] = 0; });
                    batch.set(ref, { cantidadUnidades: 0, modelosStock: _zeroMod }, { merge: true });
                    p.cantidadUnidades = 0; p.modelosStock = {}; // actualizar cache local
                });
                await batch.commit();
                _showModal('Listo', `Se corrigieron <strong>${negativos.length}</strong> producto(s) a 0.`);
                renderProductosList(_lastRenderElementId || 'productosListContainer', _lastRenderReadOnly);
            } catch (e) {
                console.error('Error corrigiendo negativos:', e);
                _showModal('Error', 'No se pudieron corregir los negativos.');
            }
        }, 'Sí, corregir', () => {});
    }
    let _lastRenderElementId = null, _lastRenderReadOnly = false;

    async function renderProductosList(elementId, readOnly = false) {
        _lastRenderElementId = elementId; _lastRenderReadOnly = readOnly;
        const container = document.getElementById(elementId);
        if (!container) return;

        // Conservar el punto donde estaba la lista: al guardar un precio (o volver de
        // editar un producto) NO se debe saltar al principio de la pantalla.
        const scrollPrevio = (_listaScrollTop !== null) ? _listaScrollTop : (container.scrollTop || 0);
        _listaScrollTop = null;

        container.innerHTML = '<div class="flex justify-center items-center p-12 text-gray-500 font-bold animate-pulse">Procesando y Ordenando...</div>';

        let filtrados = _inventarioCache.filter(p => {
            const term = (_lastFilters.searchTerm || '').toLowerCase();
            const textMatch = !term || 
                (p.presentacion || '').toLowerCase().includes(term) ||
                (p.marca || '').toLowerCase().includes(term) ||
                (p.segmento || '').toLowerCase().includes(term);
                
            const rMatch = !_lastFilters.rubro || p.rubro === _lastFilters.rubro;
            const sMatch = !_lastFilters.segmento || p.segmento === _lastFilters.segmento;
            const mMatch = !_lastFilters.marca || p.marca === _lastFilters.marca;
            
            return textMatch && rMatch && sMatch && mMatch;
        });

        const sortFn = await window.getGlobalProductSortFunction();
        filtrados.sort(sortFn);

        // Unidades ya apartadas por pedidos de pre-venta del vendedor (para la columna Pedidos)
        let comprometidos = {};
        try { comprometidos = window.getPedidosComprometidos ? await window.getPedidosComprometidos(_userId) : {}; }
        catch (e) { comprometidos = {}; }

        if (filtrados.length === 0) {
            container.innerHTML = `<div class="p-12 text-center text-gray-500 font-medium text-lg">No se encontraron productos con estos filtros.</div>`;
            return;
        }

        const numCols = readOnly ? 7 : 8; // +1 por la columna Cod P.

        // Aviso de negativos: si hay productos con stock físico negativo, ofrecer corregirlos.
        const hayNegativos = _inventarioCache.filter(p => (p.cantidadUnidades || 0) < 0).length;
        let html = '';
        if (hayNegativos > 0) {
            html += `<div class="bg-rose-50 border border-rose-200 rounded-lg p-3 mb-3 flex items-center justify-between gap-3 flex-wrap">
                <div class="text-xs text-rose-700">
                    <strong>${hayNegativos} producto(s)</strong> con stock negativo. Esto descuadra las recargas.
                    <span class="text-rose-400">La info de faltantes queda en el reporte de Pre-Venta.</span>
                </div>
                <button id="btnCorregirNegativos" class="text-xs px-3 py-1.5 bg-rose-600 text-white rounded-lg font-bold hover:bg-rose-700 transition shrink-0">Corregir a 0</button>
            </div>`;
        }

        html += `
            <table class="min-w-full bg-white text-sm text-left whitespace-nowrap">
                <thead class="bg-gray-800 text-white sticky top-0 z-20 shadow-md">
                    <tr>
                        <th class="py-3 px-4 uppercase font-semibold tracking-wider">Presentación</th>
                        <th class="py-3 px-4 uppercase font-semibold tracking-wider hidden sm:table-cell">Marca</th>
                        <th class="py-3 px-4 uppercase font-semibold tracking-wider text-center">Cod P.</th>
                        <th class="py-3 px-4 uppercase font-semibold tracking-wider text-right">Precio${readOnly ? '' : ' <span class="normal-case text-[10px] font-normal text-emerald-300">(editable)</span>'}</th>
                        <th class="py-3 px-4 uppercase font-semibold tracking-wider text-center">Stock</th>
                        <th class="py-3 px-4 uppercase font-semibold tracking-wider text-center">Pedidos</th>
                        <th class="py-3 px-4 uppercase font-semibold tracking-wider text-center">Disponible</th>
                        ${!readOnly ? `<th class="py-3 px-4 uppercase font-semibold tracking-wider text-center">Acciones</th>` : ''}
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-200">
        `;

        let currentGroup = null;

        filtrados.forEach(p => {
            const rName = (p.rubro || 'SIN RUBRO').toUpperCase();
            const sName = (p.segmento || 'SIN SEGMENTO').toUpperCase();
            const groupName = `${rName} > ${sName}`;

            if (groupName !== currentGroup) {
                currentGroup = groupName;
                html += `
                    <tr class="bg-blue-50/90 border-t-2 border-blue-200">
                        <td colspan="${numCols}" class="py-2.5 px-4 font-extrabold text-blue-900 sticky top-[44px] z-10 backdrop-blur-sm shadow-sm tracking-wide">
                            📁 ${escHTML(currentGroup)}
                        </td>
                    </tr>
                `;
            }

            const vPor = p.ventaPor || {und:true};
            const pre = p.precios || {und: p.precioPorUnidad || 0};
            
            let labelPres = escHTML(p.presentacion || 'N/A');
            let labelPrecio = '$0.00';

            if (vPor.cj && p.unidadesPorCaja > 1) {
                labelPres += ` <span class="text-gray-400 text-xs">(${escHTML(p.unidadesPorCaja)}u)</span>`;
                labelPrecio = `<span class="text-gray-500 text-xs">Cj</span> $${(pre.cj || 0).toFixed(2)}`;
            } else if (vPor.paq && p.unidadesPorPaquete > 1) {
                labelPres += ` <span class="text-gray-400 text-xs">(${escHTML(p.unidadesPorPaquete)}u)</span>`;
                labelPrecio = `<span class="text-gray-500 text-xs">Pq</span> $${(pre.paq || 0).toFixed(2)}`;
            } else {
                labelPrecio = `<span class="text-gray-500 text-xs">Un</span> $${(pre.und || 0).toFixed(2)}`;
            }

            // --- CELDA DE PRECIO ---
            // El vendedor solo la lee. El administrador la edita aquí mismo, sin salir de
            // la pantalla de filtros: un campo por cada presentación que el producto
            // realmente vende (Cj / Pq / Un). Nada se guarda hasta presionar "Guardar precios".
            // Los productos que ya no existen en el catálogo maestro (huérfanos) no se editan.
            const enMaestro = !!_masterCatalogCache[p.id];
            const celdaPrecio = (readOnly || !enMaestro)
                ? labelPrecio
                : _preciosActivos(p).map(x => {
                    const val = _precioValorDe(p, x.k);
                    const editado = !!(_precioCambios[p.id] && _precioCambios[p.id][x.k] !== undefined);
                    return `<div class="flex items-center justify-end gap-1 py-0.5">
                                <span class="text-[10px] font-bold text-gray-400 w-5 text-right">${escHTML(x.lab)}</span>
                                <span class="text-xs text-gray-400">$</span>
                                <input type="number" step="0.01" min="0" inputmode="decimal"
                                       value="${val.toFixed(2)}" data-pid="${escHTML(p.id)}" data-pk="${escHTML(x.k)}"
                                       class="precio-inp w-20 px-1.5 py-1 border rounded text-sm font-bold text-right outline-none focus:ring-2 focus:ring-emerald-400 ${editado ? 'border-amber-500 bg-amber-50' : 'border-gray-300'}">
                            </div>`;
                  }).join('');

            const stockReal = p.cantidadUnidades || 0;
            const apartado = comprometidos[p.id] || 0;
            const disponible = stockReal - apartado;

            const stockDisplayHtml = formatStockDisplay(p);
            const pedidosDisplayHtml = apartado > 0
                ? formatStockDisplay(p, apartado).replace('text-blue-700', 'text-amber-600').replace('text-gray-800', 'text-amber-600')
                : '<span class="text-gray-300">—</span>';
            const dispDisplayHtml = formatStockDisplay(p, disponible);

            html += `
                <tr class="hover:bg-amber-50 transition-colors duration-150">
                    <td class="py-3 px-4 font-semibold text-gray-800">
                        ${labelPres}
                        <span class="block sm:hidden text-xs text-gray-500 font-normal mt-0.5">${escHTML(p.marca || 'S/M')}</span>
                        ${p.manejaModelos && p.modelos && p.modelos.length ? `<div class="text-[10px] text-indigo-600 font-normal mt-0.5">Modelos: ${p.modelos.map(m => `${escHTML(m)} <b>${escHTML((p.modelosStock && p.modelosStock[m]) || 0)}</b>`).join(' · ')}</div>` : ''}
                    </td>
                    <td class="py-3 px-4 text-gray-600 hidden sm:table-cell">${escHTML(p.marca || 'S/M')}</td>
                    <td class="py-3 px-4 text-center">${p.codigoPolar ? `<span class="font-bold text-gray-700">${escHTML(p.codigoPolar)}</span>` : '<span class="text-gray-300">—</span>'}</td>
                    <td class="py-2 px-3 font-bold text-gray-900 text-right">${celdaPrecio}</td>
                    <td class="py-3 px-4 text-center text-gray-500">
                        ${stockDisplayHtml}
                    </td>
                    <td class="py-3 px-4 text-center">
                        ${pedidosDisplayHtml}
                    </td>
                    <td class="py-3 px-4 text-center bg-green-50/50 font-bold">
                        ${dispDisplayHtml}
                    </td>
                    ${!readOnly ? `
                    <td class="py-3 px-4">
                        <div class="flex justify-center space-x-2">
                            <button onclick="window.inventarioModule.editProducto('${escJS(p.id)}')" class="px-3 py-1.5 bg-[#16305C] text-white font-medium text-xs rounded hover:bg-[#0F2346] shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-400 transition-all">Editar</button>
                            <button onclick="window.inventarioModule.deleteProducto('${escJS(p.id)}')" class="px-3 py-1.5 bg-red-500 text-white font-medium text-xs rounded hover:bg-red-600 shadow-sm focus:outline-none focus:ring-2 focus:ring-red-400 transition-all">Borrar</button>
                        </div>
                    </td>
                    ` : ''}
                </tr>
            `;
        });

        html += `</tbody></table>`;
        container.innerHTML = html;
        container.scrollTop = scrollPrevio;
        document.getElementById('btnCorregirNegativos')?.addEventListener('click', corregirStockNegativo);
        if (!readOnly) { _wirePrecioInputs(container); _actualizarBarraPrecios(); }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // EDICIÓN DE PRECIOS EN LÍNEA (solo admin)
    // Se edita el precio en la misma pantalla de filtros (Rubro / Segmento / Marca),
    // sin entrar al formulario completo del producto y sin volver al tope de la
    // página después de cada guardado. Los cambios se acumulan y se escriben en
    // una sola pasada al catálogo maestro, que es de donde todos los módulos leen
    // el precio vigente.
    // ═══════════════════════════════════════════════════════════════════════
    const _PRECIO_KEYS = [{ k: 'cj', lab: 'Cj' }, { k: 'paq', lab: 'Pq' }, { k: 'und', lab: 'Un' }];

    // Solo las presentaciones que el producto realmente vende.
    function _preciosActivos(p) {
        const vPor = p.ventaPor || { und: true };
        const activos = _PRECIO_KEYS.filter(x => vPor[x.k]);
        return activos.length ? activos : [{ k: 'und', lab: 'Un' }];
    }

    // Valor a mostrar: el que el admin acaba de escribir, o el guardado.
    function _precioValorDe(p, k) {
        const ch = _precioCambios[p.id];
        if (ch && ch[k] !== undefined) return Number(ch[k]) || 0;
        const pre = p.precios || { und: p.precioPorUnidad || 0 };
        return Number(pre[k] || 0);
    }

    function _actualizarBarraPrecios() {
        const barra = document.getElementById('precioBarra');
        if (!barra) return;
        const n = Object.keys(_precioCambios).length;
        barra.classList.toggle('hidden', n === 0);
        const txt = document.getElementById('precioBarraTxt');
        if (txt) txt.innerHTML = `<strong>${n}</strong> producto(s) con precio modificado sin guardar.`;
    }

    function _wirePrecioInputs(container) {
        container.querySelectorAll('.precio-inp').forEach(inp => {
            inp.addEventListener('focus', () => { try { inp.select(); } catch (e) { /* algunos navegadores no permiten select() en number */ } });
            // Evita que la rueda del mouse cambie el precio sin querer al desplazar la lista
            inp.addEventListener('wheel', () => { inp.blur(); }, { passive: true });
            inp.addEventListener('input', () => {
                const pid = inp.dataset.pid, k = inp.dataset.pk;
                const prod = _inventarioCache.find(x => x.id === pid);
                if (!prod) return;
                const orig = Number((prod.precios || {})[k] || 0);
                const txt = (inp.value || '').trim();
                const nuevo = parseFloat(txt);
                const invalido = txt === '' || isNaN(nuevo) || nuevo < 0;

                const olvidar = () => {
                    if (!_precioCambios[pid]) return;
                    delete _precioCambios[pid][k];
                    if (!Object.keys(_precioCambios[pid]).length) delete _precioCambios[pid];
                };

                if (invalido || Math.abs(nuevo - orig) < 0.0001) {
                    olvidar();
                } else {
                    if (!_precioCambios[pid]) _precioCambios[pid] = {};
                    _precioCambios[pid][k] = Math.round(nuevo * 100) / 100;
                }

                const marcado = !!(_precioCambios[pid] && _precioCambios[pid][k] !== undefined);
                inp.classList.toggle('border-red-500', invalido);
                inp.classList.toggle('bg-red-50', invalido);
                inp.classList.toggle('border-amber-500', marcado && !invalido);
                inp.classList.toggle('bg-amber-50', marcado && !invalido);
                inp.classList.toggle('border-gray-300', !marcado && !invalido);
                _actualizarBarraPrecios();
            });
        });
    }

    // Sube o baja un porcentaje a TODOS los productos que están en pantalla según
    // los filtros actuales. Solo llena los campos: nada se guarda hasta confirmar.
    function ajustarPreciosFiltrados() {
        if (!window.esAdmin()) return;
        const pct = parseFloat(document.getElementById('precioAjustePct')?.value);
        if (isNaN(pct) || pct === 0) {
            _showModal('Ajuste de precios', 'Escribe un porcentaje distinto de 0.<br><br>Ejemplo: <strong>5</strong> para subir 5%, <strong>-5</strong> para bajar 5%.');
            return;
        }
        const inputs = Array.from(document.querySelectorAll('#productosListContainer .precio-inp'));
        const ids = new Set(inputs.map(i => i.dataset.pid));
        if (!ids.size) { _showModal('Ajuste de precios', 'No hay productos editables en pantalla con estos filtros.'); return; }

        _showModal('Confirmar ajuste',
            `Se aplicará <strong>${pct > 0 ? '+' : ''}${pct}%</strong> a los precios de los <strong>${ids.size}</strong> producto(s) que están en pantalla con los filtros actuales.<br><br>Los precios quedan marcados en amarillo y <u>NO se guardan</u> hasta que presiones <strong>Guardar precios</strong>.`,
            () => {
                let tocados = 0;
                inputs.forEach(inp => {
                    const actual = parseFloat(inp.value);
                    if (isNaN(actual) || actual <= 0) return; // no se puede escalar desde 0
                    inp.value = (Math.round(actual * (1 + pct / 100) * 100) / 100).toFixed(2);
                    inp.dispatchEvent(new Event('input', { bubbles: true }));
                    tocados++;
                });
                _actualizarBarraPrecios();
                document.getElementById('precioAjustePct').value = '';
                _showModal('Ajuste aplicado', `Se recalcularon <strong>${tocados}</strong> precio(s) en pantalla. Revísalos y presiona <strong>Guardar precios</strong> para confirmar.`);
            }, 'Sí, aplicar', () => {});
    }

    function descartarPrecios() {
        if (!Object.keys(_precioCambios).length) return;
        _showModal('Descartar cambios', 'Se perderán los precios modificados que todavía no has guardado. ¿Continuar?', async () => {
            _precioCambios = {};
            _actualizarBarraPrecios();
            await renderProductosList(_lastRenderElementId || 'productosListContainer', _lastRenderReadOnly);
        }, 'Sí, descartar', () => {});
    }

    async function guardarPrecios() {
        if (!window.esAdmin()) return;
        const ids = Object.keys(_precioCambios).filter(id => !!_masterCatalogCache[id]);
        if (!ids.length) { _precioCambios = {}; _actualizarBarraPrecios(); return; }

        const btn = document.getElementById('precioGuardar');
        if (btn) { btn.disabled = true; btn.textContent = 'Guardando...'; }
        try {
            let batch = _writeBatch(_db);
            let ops = 0;
            for (const id of ids) {
                const prod = _masterCatalogCache[id] || {};
                const nuevos = { und: 0, paq: 0, cj: 0, ...(prod.precios || {}), ..._precioCambios[id] };
                batch.set(_doc(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`, id),
                          { precios: nuevos, lastUpdated: new Date() }, { merge: true });
                // Reflejar de una vez en memoria para que la lista muestre el precio nuevo
                prod.precios = nuevos;
                const enLista = _inventarioCache.find(x => x.id === id);
                if (enLista) enLista.precios = { ...nuevos };
                ops++;
                if (ops >= 400) { await batch.commit(); batch = _writeBatch(_db); ops = 0; }
            }
            if (ops > 0) await batch.commit();
            window.invalidarCatalogo?.();

            const n = ids.length;
            _precioCambios = {};
            _actualizarBarraPrecios();
            if (btn) { btn.disabled = false; btn.textContent = 'Guardar precios'; }
            await renderProductosList(_lastRenderElementId || 'productosListContainer', _lastRenderReadOnly);
            _showModal('Precios actualizados', `Se guardaron los precios de <strong>${n}</strong> producto(s).`);
        } catch (e) {
            console.error('Precios:', e);
            if (btn) { btn.disabled = false; btn.textContent = 'Guardar precios'; }
            _showModal('Error', 'No se pudieron guardar los precios. Revisa la conexión e inténtalo de nuevo.');
        }
    }

    // =========================================================================================
    // VISTA "ORDENAR SEGMENTOS Y MARCAS" (MODO COMPACTO)
    // =========================================================================================

    function showOrdenarSegmentosMarcasView() {
        if (!window.esAdmin()) {
            _showModal('Acceso Denegado', 'Solo administradores.');
            return;
        }
        if (_floatingControls) _floatingControls.classList.add('hidden');
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4 pt-6">
                <div class="container mx-auto max-w-4xl">
                    <div class="bg-white rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabecera('Ordenar Catálogo', 'Arrastre los elementos para definir el orden', 'backToInventarioBtn')}
                        <div class="p-4 sm:p-5">
                        
                        <div class="mb-4 bg-gray-50 p-3 sm:p-4 border border-gray-200 rounded-lg shadow-inner">
                           <label for="ordenarRubroFilter" class="block text-blue-800 font-bold mb-2 text-sm uppercase">Paso 1: Seleccione el Rubro a ordenar</label>
                           <select id="ordenarRubroFilter" class="w-full px-3 py-2 border border-blue-300 rounded shadow-sm text-sm font-semibold focus:ring-2 focus:ring-blue-400 outline-none transition-all cursor-pointer bg-white">
                               <option value="">-- Elija un Rubro Obligatoriamente --</option>
                           </select>
                        </div>

                        <div id="segmentos-marcas-sortable-list" class="space-y-3 max-h-[65vh] overflow-y-auto pb-4 px-1">
                            </div>
                        
                        <div class="mt-4 flex flex-col sm:flex-row gap-3 justify-end border-t border-gray-200 pt-4">
                            <div class="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
                                <button id="resetOrderBtn" class="w-full sm:w-auto px-4 py-2 bg-red-500 text-white font-bold rounded shadow hover:bg-red-600 transition-colors hidden text-sm">Restablecer Orden</button>
                                <button id="saveOrderBtn" class="w-full sm:w-auto px-6 py-2 text-white font-bold rounded shadow hover:opacity-90" style="background:#16305C" transition-colors hidden text-sm">Guardar Orden</button>
                            </div>
                        </div>
                    </div>
                </div>
                    </div>
            </div>
        `;
        document.getElementById('backToInventarioBtn').addEventListener('click', showInventarioSubMenu);
        document.getElementById('saveOrderBtn').addEventListener('click', handleGuardarOrdenJerarquia);
        document.getElementById('resetOrderBtn').addEventListener('click', handleResetOrderJerarquia);
        
        populateMergedDropdown('rubros', 'ordenarRubroFilter', 'rubro', 'Elija un Rubro');
        
        const rubroFilter = document.getElementById('ordenarRubroFilter');
        rubroFilter.addEventListener('change', () => renderSortableHierarchy(rubroFilter.value));
        
        renderSortableHierarchy('');
    }

    async function renderSortableHierarchy(rubroFiltro) {
        const container = document.getElementById('segmentos-marcas-sortable-list');
        const saveBtn = document.getElementById('saveOrderBtn');
        const resetBtn = document.getElementById('resetOrderBtn');
        if (!container) return;
        
        if (!rubroFiltro) {
            container.innerHTML = `
                <div class="p-6 text-center bg-gray-50 rounded-lg border-2 border-dashed border-gray-300">
                    <span class="text-3xl mb-2 block">👆</span>
                    <h3 class="text-lg font-bold text-gray-700 mb-1">Esperando Selección</h3>
                    <p class="text-gray-500 text-sm">Debe seleccionar un rubro para visualizar y ordenar sus elementos.</p>
                </div>`;
            saveBtn.classList.add('hidden');
            resetBtn.classList.add('hidden');
            return;
        }

        container.innerHTML = `<div class="flex justify-center p-6"><span class="text-gray-500 font-bold text-sm animate-pulse">Cargando estructura...</span></div>`;
        saveBtn.classList.remove('hidden');
        resetBtn.classList.remove('hidden');
        
        try {
            let prodsEnRubro = _inventarioCache.filter(p => p.rubro === rubroFiltro);
            const sortFn = await window.getGlobalProductSortFunction();
            prodsEnRubro.sort(sortFn);

            const hierarchy = new Map(); 
            
            prodsEnRubro.forEach(p => {
                const seg = p.segmento || 'SIN SEGMENTO';
                const mar = (p.marca || 'S/M').trim().toUpperCase();
                
                if (!hierarchy.has(seg)) hierarchy.set(seg, new Map());
                const segMap = hierarchy.get(seg);
                
                if (!segMap.has(mar)) segMap.set(mar, []);
                segMap.get(mar).push(p);
            });

            container.innerHTML = '';
            if (hierarchy.size === 0) {
                container.innerHTML = `<p class="text-gray-500 text-center p-6 text-sm font-medium">Este rubro no contiene productos actualmente.</p>`;
                saveBtn.classList.add('hidden');
                resetBtn.classList.add('hidden');
                return;
            }

            hierarchy.forEach((marcasMap, segName) => {
                const segCont = document.createElement('div');
                segCont.className = 'segmento-container bg-white border border-blue-300 rounded-lg mb-3 shadow-sm overflow-hidden';
                segCont.dataset.name = segName;
                segCont.dataset.type = 'segmento';
                segCont.draggable = true; 

                const segTitle = document.createElement('div');
                segTitle.className = 'segmento-title p-2 bg-blue-100/50 flex items-center font-bold text-blue-900 border-b border-blue-200 cursor-move hover:bg-blue-100 transition-colors';
                segTitle.innerHTML = `<span class="mr-2 drag-handle-seg px-2 py-0.5 bg-white rounded shadow-sm text-gray-500 pointer-events-none text-xs">↕</span>
                                      <span class="uppercase tracking-wider pointer-events-none text-sm">📁 ${escHTML(segName)}</span>`;
                segCont.appendChild(segTitle);

                const marcasList = document.createElement('ul');
                marcasList.className = 'marcas-list p-2 space-y-2 bg-gray-50/50 min-h-[30px]';

                marcasMap.forEach((prodsArray, marcaName) => {
                    const li = document.createElement('li');
                    li.className = 'marca-container p-2 bg-white rounded-md border border-gray-200 shadow-sm hover:border-blue-300 transition-colors';
                    li.dataset.name = marcaName;
                    li.dataset.type = 'marca';
                    li.draggable = true; 

                    const marcaTitle = document.createElement('div');
                    marcaTitle.className = 'marca-title font-semibold text-gray-800 cursor-move mb-2 flex items-center bg-gray-100 p-1.5 rounded border border-gray-200 text-sm';
                    marcaTitle.innerHTML = `<span class="mr-2 drag-handle-mar px-2 py-0.5 bg-white rounded shadow-sm text-gray-400 pointer-events-none text-xs">↕</span>
                                            <span class="pointer-events-none truncate">🏷${escHTML(marcaName)}</span>`;
                    li.appendChild(marcaTitle);

                    const prodList = document.createElement('ul');
                    prodList.className = 'productos-sortable-list pl-2 space-y-1 min-h-[20px] border-l-2 border-dashed border-gray-200 ml-2';

                    prodsArray.forEach(p => {
                        const pLi = document.createElement('li');
                        pLi.dataset.id = p.id;
                        pLi.dataset.type = 'producto';
                        pLi.className = 'producto-item flex items-center p-1.5 bg-white border border-gray-200 rounded text-xs hover:bg-yellow-50 hover:border-yellow-300 transition-all cursor-move shadow-sm';
                        pLi.draggable = true; 
                        
                        pLi.innerHTML = `
                            <span class="mr-2 drag-handle-prod px-1.5 py-0.5 bg-gray-100 rounded text-gray-400 pointer-events-none">⋮</span>
                            <span class="flex-grow font-medium text-gray-700 pointer-events-none truncate" title="${escHTML(p.presentacion)}">${escHTML(p.presentacion)}</span>
                        `;
                        prodList.appendChild(pLi);
                    });

                    li.appendChild(prodList);
                    marcasList.appendChild(li);
                });
                
                segCont.appendChild(marcasList);
                container.appendChild(segCont);
            });

            setupNativeDragAndDrop(container);

        } catch (error) {
            console.error("Error al renderizar jerarquía:", error);
            container.innerHTML = `<p class="text-red-500 text-center font-bold p-6 text-sm">Error: ${escHTML(error.message)}</p>`;
        }
    }

    function setupNativeDragAndDrop(container) {
        let draggedItem = null;
        let draggedType = null;
        let sourceList = null;
        let placeholder = document.createElement('div');

        container.addEventListener('dragstart', e => {
            if (e.target.classList.contains('segmento-container')) {
                draggedItem = e.target;
                draggedType = 'segmento';
            } else if (e.target.classList.contains('marca-container')) {
                draggedItem = e.target;
                draggedType = 'marca';
            } else if (e.target.classList.contains('producto-item')) {
                draggedItem = e.target;
                draggedType = 'producto';
            }

            if (!draggedItem) return;
            
            sourceList = draggedItem.parentNode;
            e.stopPropagation(); 
            
            setTimeout(() => draggedItem.classList.add('opacity-40', 'scale-[0.98]'), 0);
            e.dataTransfer.effectAllowed = 'move';
            
            placeholder.className = draggedItem.className + ' bg-blue-50/80 border border-dashed border-blue-400 shadow-inner rounded';
            placeholder.innerHTML = '<div class="w-full h-full flex items-center justify-center text-blue-400 font-semibold text-xs">Soltar aquí</div>';
            placeholder.style.height = draggedItem.offsetHeight + 'px';
        });

        container.addEventListener('dragend', e => {
            if (draggedItem) draggedItem.classList.remove('opacity-40', 'scale-[0.98]');
            if (placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);
            draggedItem = null;
            draggedType = null;
            sourceList = null;
        });

        container.addEventListener('dragover', e => {
            e.preventDefault();
            if (!draggedItem) return;
            e.stopPropagation();

            let dropZoneClass = '';
            if (draggedType === 'segmento') dropZoneClass = '#segmentos-marcas-sortable-list';
            else if (draggedType === 'marca') dropZoneClass = '.marcas-list';
            else if (draggedType === 'producto') dropZoneClass = '.productos-sortable-list';

            const dropZone = e.target.closest(dropZoneClass);
            
            // ESCUDO DE PROTECCIÓN
            if (!dropZone || dropZone !== sourceList) {
                e.dataTransfer.dropEffect = 'none';
                return;
            }

            e.dataTransfer.dropEffect = 'move';
            const afterElement = getDragAfterElement(dropZone, e.clientY, draggedType);
            if (afterElement == null) {
                dropZone.appendChild(placeholder);
            } else {
                dropZone.insertBefore(placeholder, afterElement);
            }
        });

        container.addEventListener('drop', e => {
            e.preventDefault();
            e.stopPropagation();
            if (draggedItem && placeholder.parentNode) {
                placeholder.parentNode.insertBefore(draggedItem, placeholder);
            }
        });

        function getDragAfterElement(container, y, type) {
            let itemClass = '';
            if (type === 'segmento') itemClass = 'segmento-container';
            else if (type === 'marca') itemClass = 'marca-container';
            else if (type === 'producto') itemClass = 'producto-item';

            const draggableElements = [...container.querySelectorAll(`.${itemClass}:not(.opacity-40)`)];
            return draggableElements.reduce((closest, child) => {
                const box = child.getBoundingClientRect();
                const offset = y - box.top - box.height / 2;
                if (offset < 0 && offset > closest.offset) {
                    return { offset: offset, element: child };
                } else {
                    return closest;
                }
            }, { offset: Number.NEGATIVE_INFINITY }).element;
        }
    }

    async function handleGuardarOrdenJerarquia() {
        if (!window.esAdmin()) return;
        
        const rubroValue = document.getElementById('ordenarRubroFilter')?.value;
        if (!rubroValue) {
            _showModal('Aviso', 'Seleccione un rubro primero.'); return;
        }

        const segConts = document.querySelectorAll('#segmentos-marcas-sortable-list .segmento-container'); 
        if (segConts.length === 0) { _showModal('Aviso', 'No hay elementos para ordenar.'); return; }
        
        const updates = [];
        
        segConts.forEach((segCont, sIdx) => {
            const marcaItems = segCont.querySelectorAll('.marcas-list > .marca-container');
            marcaItems.forEach((mItem, mIdx) => {
                const prodItems = mItem.querySelectorAll('.productos-sortable-list .producto-item');
                prodItems.forEach((pi, pIdx) => {
                    const pId = pi.dataset.id;
                    const prod = _inventarioCache.find(p => p.id === pId);
                    
                    if (prod) {
                        if (prod.ordenSegmento !== sIdx || prod.ordenMarca !== mIdx || prod.ordenProducto !== pIdx) {
                            updates.push({
                                pId: pId,
                                ordenSegmento: sIdx,
                                ordenMarca: mIdx,
                                ordenProducto: pIdx
                            });
                        }
                    }
                });
            });
        });

        if (updates.length === 0) {
            _showModal('Aviso', 'No se detectaron cambios visuales para guardar.');
            return;
        }

        _showModal('Progreso', 'Guardando coordenadas en la base de datos (por favor espere)...', null, '', null, false);

        try {
            // 1. APAGAR LISTENERS PARA EVITAR COLAPSO QUIC (Self-DDoS)
            _listenersUnsubscribes.forEach(unsub => { try { unsub(); } catch(e) { /* un listener ya cerrado no es un problema */ } });
            _listenersUnsubscribes = [];

            let totalOps = 0;
            let batch = _writeBatch(_db);
            
            for (const u of updates) {
                let fueActualizado = false;

                if (_masterCatalogCache[u.pId]) {
                    const refMaster = _doc(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`, u.pId);
                    batch.set(refMaster, { 
                        ordenSegmento: u.ordenSegmento,
                        ordenMarca: u.ordenMarca,
                        ordenProducto: u.ordenProducto
                    }, { merge: true });
                    totalOps++;
                    fueActualizado = true;
                }
                
                if (_userStockCache[u.pId] || !fueActualizado) {
                    const refStock = _doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, u.pId);
                    batch.set(refStock, { 
                        ordenSegmento: u.ordenSegmento,
                        ordenMarca: u.ordenMarca,
                        ordenProducto: u.ordenProducto
                    }, { merge: true });
                    totalOps++;
                }
                
                // 2. REDUCIR BATCH Y DAR UN RESPIRO A LA RED
                if (totalOps >= 250) { 
                    await batch.commit();
                    window.invalidarCatalogo?.(); // se escribió en el catálogo maestro
                    await new Promise(resolve => setTimeout(resolve, 300)); // Respiro de 300ms para la red
                    batch = _writeBatch(_db);
                    totalOps = 0;
                }
            }
            
            if (totalOps > 0) {
                await batch.commit();
                window.invalidarCatalogo?.(); // se escribió en el catálogo maestro
            }

            invalidateSegmentOrderCache(); 
            
            // 3. RETORNAR AL MENÚ (Esto reiniciará los listeners de forma limpia y segura al entrar a otra vista)
            _showModal('Éxito', `Coordenadas actualizadas en ${updates.length} productos.`, showInventarioSubMenu);

        } catch (error) {
            console.error("Error al guardar orden:", error);
            _showModal('Error', `Fallo al guardar: ${escHTML(error.message)}`, showInventarioSubMenu);
        }
    }

    async function handleResetOrderJerarquia() {
        const rubroValue = document.getElementById('ordenarRubroFilter')?.value;
        if (!rubroValue) return;

        _showModal('Confirmación Crítica', `¿Desea hacer una LIMPIEZA PROFUNDA y restablecer todo el rubro "${escHTML(rubroValue)}" a su orden alfabético original?`, async () => {
            _showModal('Progreso', 'Borrando coordenadas y restableciendo...', null, '', null, false);
            
            // 1. APAGAR LISTENERS PARA EVITAR COLAPSO QUIC
            _listenersUnsubscribes.forEach(unsub => { try { unsub(); } catch(e) { /* un listener ya cerrado no es un problema */ } });
            _listenersUnsubscribes = [];

            const prods = _inventarioCache.filter(p => p.rubro === rubroValue);
            let batch = _writeBatch(_db);
            let totalOps = 0;

            try {
                for(const p of prods) {
                    if (p.ordenSegmento !== undefined || p.ordenMarca !== undefined || p.ordenProducto !== undefined) {
                        if (_masterCatalogCache[p.id]) {
                            batch.set(_doc(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`, p.id), {
                                ordenSegmento: null, ordenMarca: null, ordenProducto: null
                            }, {merge: true});
                            totalOps++;
                        }
                        if (_userStockCache[p.id]) {
                            batch.set(_doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, p.id), {
                                ordenSegmento: null, ordenMarca: null, ordenProducto: null
                            }, {merge: true});
                            totalOps++;
                        }
                        
                        // 2. REDUCIR BATCH Y DAR RESPIRO A LA RED
                        if (totalOps >= 250) { 
                            await batch.commit(); 
                            window.invalidarCatalogo?.(); // se escribió en el catálogo maestro
                            await new Promise(resolve => setTimeout(resolve, 300)); 
                            batch = _writeBatch(_db); 
                            totalOps = 0; 
                        }
                    }
                }
                if (totalOps > 0) await batch.commit();
                window.invalidarCatalogo?.(); // se escribió en el catálogo maestro
                
                invalidateSegmentOrderCache();
                
                _showModal('Éxito', 'Limpieza profunda exitosa. Orden alfabético restablecido.', showInventarioSubMenu);

            } catch (error) {
                console.error("Error al resetear:", error);
                _showModal('Error', `Fallo al restablecer: ${escHTML(error.message)}`, showInventarioSubMenu);
            }
        }, 'Sí, Limpiar y Restablecer');
    }

    // =========================================================================================
    // RESTO DE FUNCIONES DEL MÓDULO (AGREGAR, EDITAR, BORRAR)
    // =========================================================================================

    async function showAgregarProductoView() {
        if (!window.esAdmin()) return;
        if (_floatingControls) _floatingControls.classList.add('hidden');
        
        _mainContent.innerHTML = `<div class="p-3 sm:p-4 pt-6"> <div class="container mx-auto max-w-2xl"> <div class="bg-white rounded-xl shadow-lg overflow-hidden text-center">${window.Comun.cabecera('Nuevo Producto', 'Alta de un producto en el catálogo maestro', 'backToMenuBtn')} <div class="p-4 sm:p-6"> <form id="addProductoForm" class="space-y-4 text-left"> <div class="grid grid-cols-1 md:grid-cols-2 gap-4"> <div> <label for="rubro">Rubro:</label> <div class="flex items-center space-x-2"> <select id="rubro" class="w-full px-4 py-2 border rounded-lg" required></select> <button type="button" onclick="window.inventarioModule.showAddCategoryModal('rubros','Rubro')" class="px-3 py-2 bg-[#16305C] text-white rounded-lg text-xs hover:bg-[#0F2346]">+</button> </div> </div> <div> <label for="segmento">Segmento:</label> <div class="flex items-center space-x-2"> <select id="segmento" class="w-full px-4 py-2 border rounded-lg" required></select> <button type="button" onclick="window.inventarioModule.showAddCategoryModal('segmentos','Segmento')" class="px-3 py-2 bg-[#16305C] text-white rounded-lg text-xs hover:bg-[#0F2346]">+</button> </div> </div> <div> <label for="marca">Marca:</label> <div class="flex items-center space-x-2"> <select id="marca" class="w-full px-4 py-2 border rounded-lg" required></select> <button type="button" onclick="window.inventarioModule.showAddCategoryModal('marcas','Marca')" class="px-3 py-2 bg-[#16305C] text-white rounded-lg text-xs hover:bg-[#0F2346]">+</button> </div> </div> <div> <label for="presentacion">Presentación:</label> <input type="text" id="presentacion" class="w-full px-4 py-2 border rounded-lg" required> </div> <div> <label for="codigoPolar">Cod P. (Código Polar):</label> <input type="text" id="codigoPolar" placeholder="Opcional" class="w-full px-4 py-2 border rounded-lg uppercase"> <p class="text-[10px] text-gray-500 mt-1">Se guarda en mayúsculas.</p> </div> </div> <div class="border-t pt-4 mt-4"> <div class="flex flex-col md:flex-row justify-between items-start md:items-center gap-4"> <div> <label class="block mb-2 font-medium">Venta por:</label> <div id="ventaPorContainer" class="flex space-x-4"> <label class="flex items-center"><input type="checkbox" id="ventaPorUnd" class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"> <span class="ml-2">Und.</span></label> <label class="flex items-center"><input type="checkbox" id="ventaPorPaq" class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"> <span class="ml-2">Paq.</span></label> <label class="flex items-center"><input type="checkbox" id="ventaPorCj" class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"> <span class="ml-2">Cj.</span></label> </div> </div> <div class="mt-4 md:mt-0"> <label class="flex items-center cursor-pointer"> <input type="checkbox" id="manejaVaciosCheck" class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"> <span class="ml-2 font-medium">Maneja Vacío</span> </label> <div id="tipoVacioContainer" class="mt-2 hidden"> <label for="tipoVacioSelect" class="block text-sm font-medium">Tipo:</label> <select id="tipoVacioSelect" class="w-full mt-1 px-2 py-1 border rounded-lg text-sm bg-gray-50"> <option value="">Seleccione...</option> <option value="1/4 - 1/3">1/4 - 1/3</option> <option value="ret 350 ml">Ret 350 ml</option> <option value="ret 1.25 Lts">Ret 1.25 Lts</option> </select> </div> </div> </div> <div id="manejaModelosBlock" class="mt-4 border-t pt-4"> <label class="flex items-center cursor-pointer"> <input type="checkbox" id="manejaModelosCheck" class="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"> <span class="ml-2 font-medium">Maneja modelos (ej: plumita, tornillo, vermicelli, dedal)</span> </label> <div id="modelosContainer" class="mt-2 hidden"> <div class="flex items-center gap-2"> <input type="text" id="modeloInput" placeholder="Nombre del modelo" class="flex-1 px-3 py-2 border rounded-lg text-sm"> <button type="button" id="modeloAddBtn" class="px-4 py-2 bg-[#16305C] text-white rounded-lg text-sm font-bold hover:bg-[#0F2346]">+</button> </div> <div id="modelosLista" class="flex flex-wrap gap-2 mt-2"></div> <p class="text-[10px] text-gray-500 mt-1">Agrega cada modelo y presiona +. El stock por modelo se asigna en la Recarga.</p> </div> </div> <div id="empaquesContainer" class="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4"></div> <div id="preciosContainer" class="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4"></div> </div> <div class="border-t pt-4 mt-4"> <div class="grid grid-cols-1 md:grid-cols-2 gap-4"> <div> <label for="cantidadActual" class="block font-medium">Stock Inicial (Und. Base):</label> <input type="number" id="cantidadActual" value="0" class="w-full mt-1 px-4 py-2 border rounded-lg bg-gray-100 text-gray-500 cursor-not-allowed" readonly title="El stock se gestiona en 'Recarga de Productos'"> <p class="text-[10px] text-gray-500 mt-1">El stock se asigna en "Recarga de Productos" tras crear el ítem.</p> </div> <div> <label for="ivaTipo" class="block font-medium">IVA:</label> <select id="ivaTipo" class="w-full mt-1 px-4 py-2 border rounded-lg bg-white" required> <option value="16">16%</option> <option value="0">Exento 0%</option> </select> </div> </div> </div> <button type="submit" class="w-full px-6 py-3 text-white font-semibold rounded-lg shadow hover:opacity-90 transition" style="background:#16305C">Agregar Producto</button> </form> </div> </div> </div> </div>`;

        const setupDropdowns = async () => {
            await Promise.all([
                populateMergedDropdown('rubros', 'rubro', 'rubro', 'Rubro'),
                populateMergedDropdown('segmentos', 'segmento', 'segmento', 'Segmento'),
                populateMergedDropdown('marcas', 'marca', 'marca', 'Marca')
            ]);
        };

        if (_inventarioCache.length === 0) {
            startMainInventarioListener(setupDropdowns);
        } else {
            await setupDropdowns();
        }

        const ventaPorContainer=document.getElementById('ventaPorContainer');
        const preciosContainer=document.getElementById('preciosContainer');
        const empaquesContainer=document.getElementById('empaquesContainer');
        const manejaVaciosCheck=document.getElementById('manejaVaciosCheck');
        const tipoVacioContainer=document.getElementById('tipoVacioContainer');
        const tipoVacioSelect=document.getElementById('tipoVacioSelect');

        const updateDynamicInputs = () => {
            empaquesContainer.innerHTML='';
            preciosContainer.innerHTML='';
            const ventaPaq=document.getElementById('ventaPorPaq').checked;
            const ventaCj=document.getElementById('ventaPorCj').checked;
            const ventaUnd=document.getElementById('ventaPorUnd').checked;

            if(ventaPaq) empaquesContainer.innerHTML += `<div><label for="unidadesPorPaquete" class="block text-sm font-medium">Und./Paquete:</label><input type="number" id="unidadesPorPaquete" min="1" class="w-full mt-1 px-2 py-1 border rounded-lg" value="1" required></div>`;
            if(ventaCj) empaquesContainer.innerHTML += `<div><label for="unidadesPorCaja" class="block text-sm font-medium">Und./Caja:</label><input type="number" id="unidadesPorCaja" min="1" class="w-full mt-1 px-2 py-1 border rounded-lg" value="1" required></div>`;

            if(ventaUnd) preciosContainer.innerHTML += `<div><label for="precioUnd" class="block text-sm font-medium">Precio Und.:</label><input type="number" step="0.01" min="0" id="precioUnd" class="w-full mt-1 px-2 py-1 border rounded-lg" required></div>`;
            if(ventaPaq) preciosContainer.innerHTML += `<div><label for="precioPaq" class="block text-sm font-medium">Precio Paq.:</label><input type="number" step="0.01" min="0" id="precioPaq" class="w-full mt-1 px-2 py-1 border rounded-lg" required></div>`;
            if(ventaCj) preciosContainer.innerHTML += `<div><label for="precioCj" class="block text-sm font-medium">Precio Cj.:</label><input type="number" step="0.01" min="0" id="precioCj" class="w-full mt-1 px-2 py-1 border rounded-lg" required></div>`;

             preciosContainer.querySelectorAll('input[type="number"]').forEach(input => {
                 const type = input.id.substring(6).toLowerCase(); 
                 input.required = document.getElementById(`ventaPor${type.charAt(0).toUpperCase() + type.slice(1)}`)?.checked ?? false;
             });
        };

        manejaVaciosCheck.addEventListener('change', () => {
            if(manejaVaciosCheck.checked){
                tipoVacioContainer.classList.remove('hidden');
                tipoVacioSelect.required = true;
            } else {
                tipoVacioContainer.classList.add('hidden');
                tipoVacioSelect.required = false;
                tipoVacioSelect.value = '';
            }
        });

        ventaPorContainer.addEventListener('change', updateDynamicInputs);
        
        document.getElementById('ventaPorUnd').checked = true;
        updateDynamicInputs();

        _setupModelosUI([]);
        const _cpInp_addProductoForm = document.getElementById('codigoPolar');
        if (_cpInp_addProductoForm) _cpInp_addProductoForm.addEventListener('input', () => { _cpInp_addProductoForm.value = _cpInp_addProductoForm.value.toUpperCase(); });
        document.getElementById('addProductoForm').addEventListener('submit', handleAddProducto);
        document.getElementById('backToMenuBtn').addEventListener('click', showInventarioSubMenu);
    }

    async function handleAddProducto(e) {
        e.preventDefault();
        const data = getProductoDataFromForm(false); 
        if (!data.rubro||!data.segmento||!data.marca||!data.presentacion){_showModal('Error','Completa Rubro, Segmento, Marca y Presentación.');return;}
        if (!data.ventaPor.und&&!data.ventaPor.paq&&!data.ventaPor.cj){_showModal('Error','Selecciona al menos una forma de venta.');return;}
        
        let precioValido = (data.ventaPor.und && data.precios.und > 0) || 
                           (data.ventaPor.paq && data.precios.paq > 0) || 
                           (data.ventaPor.cj && data.precios.cj > 0);
        if(!precioValido){_showModal('Error','Ingresa al menos un precio válido (> 0) para la forma de venta seleccionada.');return;}
        
        if (data.manejaVacios && !data.tipoVacio){_showModal('Error','Si maneja vacío, selecciona el tipo.');return;}
        if (data.manejaModelos && (!data.modelos || !data.modelos.length)){_showModal('Error','Si el producto maneja modelos, agrega al menos un modelo.');return;}

        _showModal('Progreso', 'Creando producto en Catálogo Maestro...', null, '', null, false);
        try {
            const newId = _doc(_collection(_db, 'dummy')).id;
            if (window.adminModule?.propagateProductChange) {
                await window.adminModule.propagateProductChange(newId, data);
                _showModal('Éxito', 'Producto agregado al Catálogo y propagado.', showInventarioSubMenu);
            } else {
                throw new Error("Módulo Admin no disponible.");
            }
        } catch (err) {
            console.error("Error agregando producto:", err);
            _showModal('Error', `No se pudo agregar: ${escHTML(err.message)}`);
        }
    }

    function showAddCategoryModal(collectionName, title) {
        // La lista del formulario donde debe aparecer lo agregado
        const destino = { rubros: 'rubro', segmentos: 'segmento', marcas: 'marca' }[collectionName];
        if (_showAddItemModal) {
            _showAddItemModal(collectionName, title, destino);
        } else {
            _showModal('No disponible', 'La función para agregar categorías no está disponible. Recargue la aplicación.');
        }
    }

    function showModificarDatosView() {
        if (!window.esAdmin()) return;
        if (_floatingControls) _floatingControls.classList.add('hidden');
        
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto max-w-lg">
                    <div class="bg-white rounded-xl shadow-lg overflow-hidden text-center">
                        ${window.Comun.cabecera('Datos Maestros', 'Rubros, segmentos y marcas del catálogo', 'backToInvBtn')}
                        <div class="p-4">
                        
                        <button id="cleanDataBtn" class="w-full px-6 py-3 bg-red-600 text-white font-semibold rounded-lg shadow-md hover:bg-red-700 mb-4">
                            Eliminar Categorías No Usadas
                        </button>
                        
                        </div>
                    </div>
                </div>
            </div>
        `;
        
        document.getElementById('cleanDataBtn').addEventListener('click', handleDeleteAllDatosMaestros);
        document.getElementById('backToInvBtn').addEventListener('click', showInventarioSubMenu);
    }

    async function handleDeleteDataItem(collectionName, id) {
        try {
            await _deleteDoc(_doc(_db, `artifacts/${_appId}/users/${_userId}/${collectionName}`, id));
            return true;
        } catch(e) {
            console.error("Error eliminando item de datos:", e);
            throw e;
        }
    }

    // ── MODELOS de producto (ej: plumita, tornillo, vermicelli, dedal) ──
    // Estado del formulario mientras se agrega/edita un producto.
    let _modelosForm = [];
    function _renderModelosChips() {
        const cont = document.getElementById('modelosLista');
        if (!cont) return;
        cont.innerHTML = _modelosForm.map((m, i) =>
            `<span class="inline-flex items-center gap-1 bg-indigo-100 text-indigo-800 text-sm font-medium px-2.5 py-1 rounded-full">${escHTML(m)}<button type="button" data-i="${i}" class="modelo-del text-indigo-500 hover:text-indigo-800 font-bold leading-none">&times;</button></span>`
        ).join('');
        cont.querySelectorAll('.modelo-del').forEach(b => b.addEventListener('click', () => {
            _modelosForm.splice(parseInt(b.dataset.i, 10), 1);
            _renderModelosChips();
        }));
    }
    function _setupModelosUI(initial) {
        _modelosForm = Array.isArray(initial) ? initial.slice() : [];
        const check = document.getElementById('manejaModelosCheck');
        const cont = document.getElementById('modelosContainer');
        const input = document.getElementById('modeloInput');
        const addBtn = document.getElementById('modeloAddBtn');
        if (!check || !cont) return;
        const toggle = () => cont.classList.toggle('hidden', !check.checked);
        check.addEventListener('change', toggle);
        const add = () => {
            const val = (input.value || '').trim();
            if (!val) return;
            if (!_modelosForm.some(m => m.toLowerCase() === val.toLowerCase())) _modelosForm.push(val);
            input.value = '';
            _renderModelosChips();
            input.focus();
        };
        addBtn && addBtn.addEventListener('click', add);
        input && input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
        if (Array.isArray(initial) && initial.length) check.checked = true;
        toggle();
        _renderModelosChips();
    }

    function getProductoDataFromForm(isUpdate) {
        const rubro = document.getElementById('rubro').value;
        const segmento = document.getElementById('segmento').value;
        const marca = document.getElementById('marca').value;
        const presentacion = document.getElementById('presentacion').value.trim().toUpperCase();
        
        const ventaPor = {
            und: document.getElementById('ventaPorUnd').checked,
            paq: document.getElementById('ventaPorPaq').checked,
            cj: document.getElementById('ventaPorCj').checked
        };
        
        const unidadesPorPaquete = ventaPor.paq ? parseInt(document.getElementById('unidadesPorPaquete').value) : 0;
        const unidadesPorCaja = ventaPor.cj ? parseInt(document.getElementById('unidadesPorCaja').value) : 0;
        
        const precios = {};
        if (ventaPor.und) precios.und = parseFloat(document.getElementById('precioUnd').value);
        if (ventaPor.paq) precios.paq = parseFloat(document.getElementById('precioPaq').value);
        if (ventaPor.cj) precios.cj = parseFloat(document.getElementById('precioCj').value);
        
        const manejaVacios = document.getElementById('manejaVaciosCheck').checked;
        const tipoVacio = manejaVacios ? document.getElementById('tipoVacioSelect').value : null;

        const manejaModelos = document.getElementById('manejaModelosCheck')?.checked || false;
        const modelos = manejaModelos ? _modelosForm.slice() : [];

        const ivaTipo = parseInt(document.getElementById('ivaTipo').value);
        
        // Cod P. (Código Polar): dato opcional, SIEMPRE en mayúsculas para que coincida
        // con el formato de la compañía. Nace vacío y no afecta ningún flujo de venta.
        const codigoPolar = (document.getElementById('codigoPolar')?.value || '').trim().toUpperCase();

        const data = {
            rubro, segmento, marca, presentacion, codigoPolar,
            ventaPor, unidadesPorPaquete, unidadesPorCaja,
            precios, manejaVacios, tipoVacio, manejaModelos, modelos, iva: ivaTipo
        };

        if (!isUpdate) {
             data.cantidadUnidades = 0; 
        }
        
        return data;
    }

    async function editProducto(productId) {
        // Recordar dónde estaba la lista para regresar al mismo punto al guardar
        _listaScrollTop = document.getElementById('productosListContainer')?.scrollTop || 0;
        if (!window.esAdmin()) { _showModal('Acceso Denegado', 'Solo administradores pueden editar definiciones.'); return; } const prod = _inventarioCache.find(p => p.id === productId); if (!prod) { _showModal('Error', 'Producto no encontrado en caché.'); return; } if (_floatingControls) _floatingControls.classList.add('hidden');
        _mainContent.innerHTML = `<div class="p-3 sm:p-4 pt-6"> <div class="container mx-auto max-w-2xl"> <div class="bg-white rounded-xl shadow-lg overflow-hidden text-center">${window.Comun.cabecera('Editar Producto', 'Cambios se propagan al inventario de los vendedores', 'backToModifyDeleteBtn')} <div class="p-4 sm:p-6"> <form id="editProductoForm" class="space-y-4 text-left"> <div class="grid grid-cols-1 md:grid-cols-2 gap-4"> <div> <label for="rubro">Rubro:</label> <div class="flex items-center space-x-2"> <select id="rubro" class="w-full px-4 py-2 border rounded-lg" required></select> <button type="button" onclick="window.inventarioModule.showAddCategoryModal('rubros','Rubro')" class="px-3 py-2 bg-[#16305C] text-white rounded-lg text-xs hover:bg-[#0F2346]">+</button> </div> </div> <div> <label for="segmento">Segmento:</label> <div class="flex items-center space-x-2"> <select id="segmento" class="w-full px-4 py-2 border rounded-lg" required></select> <button type="button" onclick="window.inventarioModule.showAddCategoryModal('segmentos','Segmento')" class="px-3 py-2 bg-[#16305C] text-white rounded-lg text-xs hover:bg-[#0F2346]">+</button> </div> </div> <div> <label for="marca">Marca:</label> <div class="flex items-center space-x-2"> <select id="marca" class="w-full px-4 py-2 border rounded-lg" required></select> <button type="button" onclick="window.inventarioModule.showAddCategoryModal('marcas','Marca')" class="px-3 py-2 bg-[#16305C] text-white rounded-lg text-xs hover:bg-[#0F2346]">+</button> </div> </div> <div> <label for="presentacion">Presentación:</label> <input type="text" id="presentacion" class="w-full px-4 py-2 border rounded-lg" required> </div> <div> <label for="codigoPolar">Cod P. (Código Polar):</label> <input type="text" id="codigoPolar" value="${escHTML(prod.codigoPolar || '')}" placeholder="Opcional" class="w-full px-4 py-2 border rounded-lg uppercase"> <p class="text-[10px] text-gray-500 mt-1">Se guarda en mayúsculas.</p> </div> </div> <div class="border-t pt-4 mt-4"> <div class="flex flex-col md:flex-row justify-between items-start md:items-center gap-4"> <div> <label class="block mb-2 font-medium">Venta por:</label> <div id="ventaPorContainer" class="flex space-x-4"> <label class="flex items-center"><input type="checkbox" id="ventaPorUnd" class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"> <span class="ml-2">Und.</span></label> <label class="flex items-center"><input type="checkbox" id="ventaPorPaq" class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"> <span class="ml-2">Paq.</span></label> <label class="flex items-center"><input type="checkbox" id="ventaPorCj" class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"> <span class="ml-2">Cj.</span></label> </div> </div> <div class="mt-4 md:mt-0"> <label class="flex items-center cursor-pointer"> <input type="checkbox" id="manejaVaciosCheck" class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"> <span class="ml-2 font-medium">Maneja Vacío</span> </label> <div id="tipoVacioContainer" class="mt-2 hidden"> <label for="tipoVacioSelect" class="block text-sm font-medium">Tipo:</label> <select id="tipoVacioSelect" class="w-full mt-1 px-2 py-1 border rounded-lg text-sm bg-gray-50"> <option value="">Seleccione...</option> <option value="1/4 - 1/3">1/4 - 1/3</option> <option value="ret 350 ml">Ret 350 ml</option> <option value="ret 1.25 Lts">Ret 1.25 Lts</option> </select> </div> </div> </div> <div id="manejaModelosBlock" class="mt-4 border-t pt-4"> <label class="flex items-center cursor-pointer"> <input type="checkbox" id="manejaModelosCheck" class="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"> <span class="ml-2 font-medium">Maneja modelos (ej: plumita, tornillo, vermicelli, dedal)</span> </label> <div id="modelosContainer" class="mt-2 hidden"> <div class="flex items-center gap-2"> <input type="text" id="modeloInput" placeholder="Nombre del modelo" class="flex-1 px-3 py-2 border rounded-lg text-sm"> <button type="button" id="modeloAddBtn" class="px-4 py-2 bg-[#16305C] text-white rounded-lg text-sm font-bold hover:bg-[#0F2346]">+</button> </div> <div id="modelosLista" class="flex flex-wrap gap-2 mt-2"></div> <p class="text-[10px] text-gray-500 mt-1">Agrega cada modelo y presiona +. El stock por modelo se asigna en la Recarga.</p> </div> </div> <div id="empaquesContainer" class="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4"></div> <div id="preciosContainer" class="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4"></div> </div> <div class="border-t pt-4 mt-4"> <div class="grid grid-cols-1 md:grid-cols-2 gap-4"> <div> <label for="cantidadActual" class="block font-medium">Stock Actual (Und. Base):</label> <input type="number" id="cantidadActual" value="${escHTML(prod.cantidadUnidades||0)}" class="w-full mt-1 px-4 py-2 border rounded-lg bg-gray-100 text-gray-500 cursor-not-allowed" readonly title="La cantidad se modifica en 'Ajuste Masivo'"> <p class="text-[10px] text-gray-500 mt-1">Modificar en "Recarga" o "Ajuste Masivo".</p> </div> <div> <label for="ivaTipo" class="block font-medium">IVA:</label> <select id="ivaTipo" class="w-full mt-1 px-4 py-2 border rounded-lg bg-white" required> <option value="16">16%</option> <option value="0">Exento 0%</option> </select> </div> </div> </div> <button type="submit" class="w-full px-6 py-3 text-white font-semibold rounded-lg shadow hover:opacity-90 transition" style="background:#16305C">Guardar Cambios y Propagar</button> </form> </div> </div> </div> </div>`;

        await Promise.all([
             populateMergedDropdown('rubros', 'rubro', 'rubro', 'Rubro', prod.rubro),
             populateMergedDropdown('segmentos', 'segmento', 'segmento', 'Segmento', prod.segmento),
             populateMergedDropdown('marcas', 'marca', 'marca', 'Marca', prod.marca)
        ]);

        const ventaPorContainer=document.getElementById('ventaPorContainer');
        const preciosContainer=document.getElementById('preciosContainer');
        const empaquesContainer=document.getElementById('empaquesContainer');
        const manejaVaciosCheck=document.getElementById('manejaVaciosCheck');
        const tipoVacioContainer=document.getElementById('tipoVacioContainer');
        const tipoVacioSelect=document.getElementById('tipoVacioSelect');

        const updateDynamicInputs=()=>{
            empaquesContainer.innerHTML='';
            preciosContainer.innerHTML='';
            const ventaPaq=document.getElementById('ventaPorPaq').checked;
            const ventaCj=document.getElementById('ventaPorCj').checked;
            const ventaUnd=document.getElementById('ventaPorUnd').checked;

            if(ventaPaq) empaquesContainer.innerHTML += `<div><label for="unidadesPorPaquete" class="block text-sm font-medium">Und./Paquete:</label><input type="number" id="unidadesPorPaquete" min="1" class="w-full mt-1 px-2 py-1 border rounded-lg" value="1" required></div>`;
            if(ventaCj) empaquesContainer.innerHTML += `<div><label for="unidadesPorCaja" class="block text-sm font-medium">Und./Caja:</label><input type="number" id="unidadesPorCaja" min="1" class="w-full mt-1 px-2 py-1 border rounded-lg" value="1" required></div>`;

            if(ventaUnd) preciosContainer.innerHTML += `<div><label for="precioUnd" class="block text-sm font-medium">Precio Und.:</label><input type="number" step="0.01" min="0" id="precioUnd" class="w-full mt-1 px-2 py-1 border rounded-lg" required></div>`;
            if(ventaPaq) preciosContainer.innerHTML += `<div><label for="precioPaq" class="block text-sm font-medium">Precio Paq.:</label><input type="number" step="0.01" min="0" id="precioPaq" class="w-full mt-1 px-2 py-1 border rounded-lg" required></div>`;
            if(ventaCj) preciosContainer.innerHTML += `<div><label for="precioCj" class="block text-sm font-medium">Precio Cj.:</label><input type="number" step="0.01" min="0" id="precioCj" class="w-full mt-1 px-2 py-1 border rounded-lg" required></div>`;

             preciosContainer.querySelectorAll('input[type="number"]').forEach(input => {
                 const type = input.id.substring(6).toLowerCase(); 
                 input.required = document.getElementById(`ventaPor${type.charAt(0).toUpperCase() + type.slice(1)}`)?.checked ?? false;
             });
        };

        manejaVaciosCheck.addEventListener('change',()=>{
            if(manejaVaciosCheck.checked){
                tipoVacioContainer.classList.remove('hidden');
                tipoVacioSelect.required = true;
            } else {
                tipoVacioContainer.classList.add('hidden');
                tipoVacioSelect.required = false;
                tipoVacioSelect.value = '';
            }
        });

        ventaPorContainer.addEventListener('change', updateDynamicInputs);

        document.getElementById('presentacion').value = prod.presentacion || '';
        document.getElementById('ivaTipo').value = prod.iva !== undefined ? prod.iva : 16;
        const ventaPor = prod.ventaPor || { und: true };
        document.getElementById('ventaPorUnd').checked = ventaPor.und || false;
        document.getElementById('ventaPorPaq').checked = ventaPor.paq || false;
        document.getElementById('ventaPorCj').checked = ventaPor.cj || false;
        updateDynamicInputs();
        const uPaqInput = document.getElementById('unidadesPorPaquete');
        if (uPaqInput && ventaPor.paq) uPaqInput.value = prod.unidadesPorPaquete || 1;
        const uCjInput = document.getElementById('unidadesPorCaja');
        if (uCjInput && ventaPor.cj) uCjInput.value = prod.unidadesPorCaja || 1;
        const preciosExistentes = prod.precios || { und: prod.precioPorUnidad || 0 };
        const pUndInput = document.getElementById('precioUnd');
        if (pUndInput) pUndInput.value = preciosExistentes.und || 0;
        const pPaqInput = document.getElementById('precioPaq');
        if (pPaqInput) pPaqInput.value = preciosExistentes.paq || 0;
        const pCjInput = document.getElementById('precioCj');
        if (pCjInput) pCjInput.value = preciosExistentes.cj || 0;
        if (prod.manejaVacios) {
            manejaVaciosCheck.checked = true;
            tipoVacioContainer.classList.remove('hidden');
            tipoVacioSelect.required = true;
            tipoVacioSelect.value = prod.tipoVacio || '';
        } else {
            manejaVaciosCheck.checked = false;
            tipoVacioContainer.classList.add('hidden');
            tipoVacioSelect.required = false;
        }

        _setupModelosUI(prod.modelos || []);
        const _cpInp_editProductoForm = document.getElementById('codigoPolar');
        if (_cpInp_editProductoForm) _cpInp_editProductoForm.addEventListener('input', () => { _cpInp_editProductoForm.value = _cpInp_editProductoForm.value.toUpperCase(); });
        document.getElementById('editProductoForm').addEventListener('submit', (e) => handleUpdateProducto(e, productId));
        document.getElementById('backToModifyDeleteBtn').addEventListener('click', showModifyDeleteView);
    }

    async function handleUpdateProducto(e, productId) {
        e.preventDefault(); if (!window.esAdmin()) return; 
        const updatedData = getProductoDataFromForm(true); 
        if (!updatedData.rubro||!updatedData.segmento||!updatedData.marca||!updatedData.presentacion){_showModal('Error','Completa Rubro, Segmento, Marca y Presentación.');return;} if (!updatedData.ventaPor.und&&!updatedData.ventaPor.paq&&!updatedData.ventaPor.cj){_showModal('Error','Selecciona al menos una forma de venta.');return;} if (updatedData.manejaVacios&&!updatedData.tipoVacio){_showModal('Error','Si maneja vacío, selecciona el tipo.');document.getElementById('tipoVacioSelect')?.focus();return;} if (updatedData.manejaModelos&&(!updatedData.modelos||!updatedData.modelos.length)){_showModal('Error','Si el producto maneja modelos, agrega al menos un modelo.');return;} let precioValido=(updatedData.ventaPor.und&&updatedData.precios.und>0)||(updatedData.ventaPor.paq&&updatedData.precios.paq>0)||(updatedData.ventaPor.cj&&updatedData.precios.cj>0); if(!precioValido){_showModal('Error','Ingresa al menos un precio válido (> 0) para la forma de venta seleccionada.');document.querySelector('#preciosContainer input[required]')?.focus();return;}
        
        delete updatedData.cantidadUnidades; 

        _showModal('Progreso','Guardando cambios en Catálogo Maestro...', null, '', null, false); 
        try { 
            if (window.adminModule?.propagateProductChange) { 
                await window.adminModule.propagateProductChange(productId, updatedData); 
                 _showModal('Éxito','Producto modificado y propagado correctamente. Recuerde reordenarlo en la vista de Orden.', showModifyDeleteView); 
            } else {
                throw new Error("Módulo Admin no cargado.");
            }
        } catch (err) { 
            console.error("Error modificando producto:", err); 
            _showModal('Error',`Ocurrió un error al guardar: ${escHTML(err.message)}`); 
        }
    }

    function deleteProducto(productId) {
        if (!window.esAdmin()) { _showModal('Acceso Denegado', 'Solo administradores.'); return; } const prod = _inventarioCache.find(p => p.id === productId); if (!prod) { _showModal('Error', 'Producto no encontrado.'); return; }
        _showModal('Confirmar Eliminación', `¿Estás seguro de eliminar el producto "${escHTML(prod.presentacion)}"? Esta acción se propagará a todos los usuarios y es IRREVERSIBLE.`, async () => { _showModal('Progreso', `Eliminando "${escHTML(prod.presentacion)}"...`, null, '', null, false); try { if (window.adminModule?.propagateProductChange) { await window.adminModule.propagateProductChange(productId, null); } else { await _deleteDoc(_doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, productId)); } _showModal('Éxito',`Producto "${escHTML(prod.presentacion)}" eliminado y propagado.`); } catch (e) { console.error("Error eliminando producto:", e); _showModal('Error', `No se pudo eliminar: ${escHTML(e.message)}`); } }, 'Sí, Eliminar', null, true);
    }

    async function handleDeleteAllProductos() {
        if (!window.esAdmin()) return; 
        _showModal('Confirmación Extrema', `¿Estás SEGURO de eliminar TODOS los productos del inventario? Esta acción es IRREVERSIBLE y se propagará.`, async () => { 
            _showModal('Progreso', 'Eliminando productos...', null, '', null, false); 
            try { 
                _listenersUnsubscribes.forEach(unsub => { try { unsub(); } catch(e) { /* un listener ya cerrado no es un problema */ } });
                _listenersUnsubscribes = [];

                const collectionRef = _collection(_db, `artifacts/${_appId}/users/${_userId}/inventario`); 
                const snapshot = await _getDocs(collectionRef); 
                if (snapshot.empty) { _showModal('Aviso', 'No hay productos en el inventario para eliminar.'); return; } 
                const productIds = snapshot.docs.map(d => d.id); 
        
                if (window.adminModule?.propagateProductChange) { 
                    let propagationErrors = 0; 
                    for (const productId of productIds) { 
                        try { 
                            await window.adminModule.propagateProductChange(productId, null); 
                            await new Promise(r => setTimeout(r, 50)); 
                        } catch (propError) { 
                            console.error(`Error propagando eliminación de ${productId}:`, propError); propagationErrors++; 
                        } 
                    } 
                    _showModal(propagationErrors > 0 ? 'Advertencia' : 'Éxito', `Se eliminaron ${productIds.length} productos.${propagationErrors > 0 ? ` Ocurrieron ${propagationErrors} errores al propagar.` : ' Propagado correctamente.'}`, showInventarioSubMenu); 
                } else { 
                    _showModal('Error', `La función de propagación no está disponible.`); 
                } 
            } catch (error) { 
                console.error("Error al eliminar todos los productos:", error); 
                _showModal('Error', `Hubo un error al eliminar los productos: ${escHTML(error.message)}`, showInventarioSubMenu); 
            } 
        }, 'Sí, Eliminar Todos', null, true);
    }

    async function handleDeleteAllDatosMaestros() {
        if (!window.esAdmin()) return;
        _showModal('Confirmar Borrado Datos Maestros', `¿Eliminar TODOS los Rubros, Segmentos y Marcas que NO estén siendo usados actualmente en el inventario? Esta acción es IRREVERSIBLE y se propagará.`, async () => {
            _showModal('Progreso', 'Verificando uso de datos maestros...', null, '', null, false);
            try {
                const collectionsToClean = ['rubros', 'segmentos', 'marcas'];
                const itemsToDelete = { rubros: [], segmentos: [], marcas: [] };
                const itemsInUse = { rubros: new Set(), segmentos: new Set(), marcas: new Set() };
                let totalFound = 0, totalToDelete = 0;

                _inventarioCache.forEach(data => {
                    if (data.rubro) itemsInUse.rubros.add(data.rubro);
                    if (data.segmento) itemsInUse.segmentos.add(data.segmento);
                    if (data.marca) itemsInUse.marcas.add(data.marca);
                });

                for (const colName of collectionsToClean) {
                    const categorySnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${_userId}/${colName}`));
                    categorySnap.docs.forEach(doc => {
                        const name = doc.data().name;
                        totalFound++;
                        if (name && !itemsInUse[colName].has(name)) {
                            itemsToDelete[colName].push({ id: doc.id, name: name });
                            totalToDelete++;
                        }
                    });
                }

                if (totalToDelete === 0) {
                    _showModal('Aviso', 'No se encontraron Rubros, Segmentos o Marcas no utilizados para eliminar.');
                    return; 
                }

                _showModal('Confirmación Final', `Se eliminarán ${totalToDelete} datos maestros no utilizados (${itemsToDelete.rubros.length} Rubros, ${itemsToDelete.segmentos.length} Segmentos, ${itemsToDelete.marcas.length} Marcas). Esta acción se propagará. ¿Continuar?`, async () => {
                    _showModal('Progreso', `Eliminando ${totalToDelete} datos maestros localmente...`, null, '', null, false);
                    try { 
                        _listenersUnsubscribes.forEach(unsub => { try { unsub(); } catch(e) { /* un listener ya cerrado no es un problema */ } });
                        _listenersUnsubscribes = [];

                        let propagationErrors = 0;
                        if (window.adminModule?.propagateCategoryChange) {
                            for (const colName in itemsToDelete) {
                                for (const item of itemsToDelete[colName]) {
                                    try {
                                         await window.adminModule.propagateCategoryChange(colName, item.id, null);
                                         await new Promise(r => setTimeout(r, 50)); 
                                    } catch (propError) {
                                         console.error(`Error propagando eliminación de ${colName}/${item.id}:`, propError);
                                         propagationErrors++;
                                    }
                                }
                            }
                            _showModal(propagationErrors > 0 ? 'Advertencia' : 'Éxito', `Se eliminaron ${totalToDelete} datos maestros no utilizados.${propagationErrors > 0 ? ` Ocurrieron ${propagationErrors} errores al propagar.` : ' Propagado correctamente.'}`, showInventarioSubMenu);
                        } else {
                            _showModal('Advertencia', `La función de propagación no está disponible.`, showInventarioSubMenu);
                        }
                        invalidateSegmentOrderCache(); 

                    } catch (deletePropError) { 
                         console.error("Error durante eliminación/propagación de datos maestros:", deletePropError);
                         _showModal('Error', `Ocurrió un error durante la eliminación/propagación: ${escHTML(deletePropError.message)}`, showInventarioSubMenu);
                    }
                }, 'Sí, Eliminar No Usados', null, true); 

            } catch (error) { 
                console.error("Error al verificar/eliminar datos maestros:", error);
                _showModal('Error', `Ocurrió un error: ${escHTML(error.message)}`);
            }
        }, 'Sí, Eliminar No Usados', null, true); 
    }

    async function showRecargaProductosView() {
         if (_floatingControls) _floatingControls.classList.add('hidden');
         _recargaTempState = {}; _recargaModelosState = {};

        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabeceraCard('Recarga de Productos', 'Cantidades a añadir al stock', 'recargaVolverBtn')}
                        <p class="text-center text-gray-600 mb-4 text-sm">Ingrese la CANTIDAD A AÑADIR. Este valor se sumará al stock actual. Los cambios se mantienen al cambiar de filtro.</p>
                        ${getFiltrosHTML('recarga')}
                        <div id="recargaListContainer" class="overflow-x-auto max-h-[60vh] border rounded-lg shadow-inner bg-white">
                            <p class="text-gray-500 text-center p-4">Cargando productos...</p>
                        </div>
                        <div class="mt-6 flex flex-col sm:flex-row gap-4">
                            <button id="backToInventarioBtn" class="w-full px-6 py-3 bg-white border border-[#16305C] text-[#16305C] font-bold rounded-lg shadow-md hover:bg-[#EEF3FA]">Volver</button>
                            <button id="saveRecargaBtn" class="w-full px-6 py-3 bg-green-600 text-white font-bold rounded-lg shadow-md hover:bg-green-700">Confirmar Recarga</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.getElementById('backToInventarioBtn').addEventListener('click', showInventarioSubMenu);
        document.getElementById('recargaVolverBtn')?.addEventListener('click', () => document.getElementById('backToInventarioBtn').click());
        document.getElementById('saveRecargaBtn').addEventListener('click', handleGuardarRecarga);

        const baseRender = () => renderRecargaList();
        const { updateDependentDropdowns } = setupFiltros('recarga', baseRender);

        const rubroSelect = document.getElementById('recarga-filter-rubro');
        if (rubroSelect) rubroSelect.value = _lastFilters.rubro || '';

        let isFirstLoad = true;
        const smartListenerCallback = async () => {
            await baseRender();
            populateMergedDropdown('rubros', 'recarga-filter-rubro', 'rubro', 'Todos');
            
            if (isFirstLoad && _inventarioCache.length > 0) {
                updateDependentDropdowns('init');
                await baseRender();
                isFirstLoad = false;
            }
        };

        startMainInventarioListener(smartListenerCallback);
    }

    async function renderRecargaList() {
        const container = document.getElementById('recargaListContainer');
        if (!container) return;
        
        let productos = [..._inventarioCache];
        productos = productos.filter(p => {
             const searchTermLower = (_lastFilters.searchTerm || '').toLowerCase();
             const textMatch = !searchTermLower || (p.presentacion && p.presentacion.toLowerCase().includes(searchTermLower)) || (p.marca && p.marca.toLowerCase().includes(searchTermLower)) || (p.segmento && p.segmento.toLowerCase().includes(searchTermLower));
             const rubroMatch = !_lastFilters.rubro || p.rubro === _lastFilters.rubro;
             const segmentoMatch = !_lastFilters.segmento || p.segmento === _lastFilters.segmento;
             const marcaMatch = !_lastFilters.marca || p.marca === _lastFilters.marca;
             return textMatch && rubroMatch && segmentoMatch && marcaMatch;
        });

        const sortFunction = await window.getGlobalProductSortFunction();
        productos.sort(sortFunction);

        if (productos.length === 0) { 
            container.innerHTML = `<p class="text-gray-500 text-center p-4">No hay productos que coincidan con los filtros.</p>`; 
            return; 
        }

        let tableHTML = `
            <table class="min-w-full bg-white text-sm">
                <thead class="bg-gray-800 text-white sticky top-0 z-10 shadow-md">
                    <tr>
                        <th class="py-3 px-4 border-b text-left">Producto</th>
                        <th class="py-3 px-4 border-b text-center w-28">Precio</th>
                        <th class="py-3 px-4 border-b text-center w-32">Stock Actual</th>
                        <th class="py-3 px-4 border-b text-center w-40">Cantidad a Recargar</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-200">`;
        
        let lastHeader = null;
        
        productos.forEach(p => {
            let currentHeaderValue = `${(p.rubro || 'Sin Rubro').toUpperCase()} > ${(p.segmento || 'Sin Segmento').toUpperCase()}`;

            if (currentHeaderValue !== lastHeader) { 
                lastHeader = currentHeaderValue; 
                tableHTML += `
                    <tr class="bg-blue-50/90 border-t-2 border-blue-200">
                        <td colspan="4" class="py-2.5 px-4 font-extrabold text-blue-900 sticky top-[44px] z-10 backdrop-blur-sm shadow-sm tracking-wide">
                            ${escHTML(lastHeader)}
                        </td>
                    </tr>`; 
            }
            
            const vPor = p.ventaPor || {und:true};
            
            let factor = 1;
            let unitLabel = 'Und';

            if (vPor.und) {
                factor = 1;
                unitLabel = 'Und';
            } else if (vPor.paq) {
                factor = p.unidadesPorPaquete || 1;
                unitLabel = 'Paq';
            } else if (vPor.cj) {
                factor = p.unidadesPorCaja || 1;
                unitLabel = 'Cj';
            }

            // Precio de la MISMA unidad en la que se recarga (Und/Paq/Cj), para que el
            // vendedor detecte precios mal cargados al momento de hacer la recarga.
            const _pre = p.precios || { und: p.precioPorUnidad || 0 };
            let _precioUnidad = 0;
            if (unitLabel === 'Und')      _precioUnidad = _pre.und || p.precioPorUnidad || 0;
            else if (unitLabel === 'Paq') _precioUnidad = _pre.paq || 0;
            else if (unitLabel === 'Cj')  _precioUnidad = _pre.cj  || 0;

            const _precioOk = Number(_precioUnidad) > 0;
            const _precioHtml = _precioOk
                ? `<p class="font-bold text-gray-800">$${Number(_precioUnidad).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                   <p class="text-[10px] font-semibold uppercase text-gray-400">por ${unitLabel}</p>`
                : `<p class="font-bold text-red-600">Sin precio</p>
                   <p class="text-[10px] font-semibold uppercase text-red-400">avisar al admin</p>`;

            const currentDisplayStockHtml = formatStockDisplay(p);

            let inputValue = '';
            if (_recargaTempState.hasOwnProperty(p.id)) {
                inputValue = _recargaTempState[p.id];
            }

            tableHTML += `
                <tr class="hover:bg-amber-50 transition-colors">
                    <td class="py-3 px-4">
                        <p class="font-bold text-gray-800">${escHTML(p.presentacion)}</p>
                        <p class="text-[11px] font-semibold uppercase text-gray-500">${escHTML(p.marca||'S/M')}</p>
                    </td>
                    <td class="py-3 px-4 text-center align-middle ${_precioOk ? '' : 'bg-red-50'}">
                        ${_precioHtml}
                    </td>
                    <td class="py-3 px-4 text-center align-middle">
                        ${currentDisplayStockHtml}
                    </td>
                    <td class="py-3 px-4 text-center align-middle bg-green-50/30">
                        <div class="flex items-center justify-center">
                            <input type="number" 
                                value="${escHTML(inputValue)}" 
                                data-doc-id="${escHTML(p.id)}"
                                data-factor="${escHTML(factor)}"
                                min="0" step="1" 
                                placeholder="0"
                                class="w-24 p-1.5 text-center border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 focus:border-green-500 recarga-qty-input font-bold bg-white text-green-700 shadow-sm">
                            <span class="ml-2 text-xs font-bold text-gray-500 whitespace-nowrap">x ${unitLabel}</span>
                        </div>
                        ${p.manejaModelos ? (() => {
                            // Stock que ya está en el inventario pero no está asignado a ningún modelo
                            // (por ajustes, devoluciones o recargas viejas). Se muestra para que no
                            // sorprenda verlo en "Distribuir modelos" aunque la recarga sea 0.
                            const sinModelo = Math.floor(_unidadesSinModelo(p) / factor);
                            const aviso = sinModelo > 0 && !_recargaModelosState[p.id]
                                ? `<div class="text-[10px] font-semibold text-amber-700 mt-0.5">${sinModelo} ${unitLabel} en stock sin modelo</div>` : '';
                            return `<div class="mt-1.5"><button type="button" data-doc-id="${escHTML(p.id)}" class="recarga-modelos-btn text-[11px] font-bold ${_recargaModelosState[p.id] ? 'text-green-600' : 'text-[#16305C]'} hover:underline">${_recargaModelosState[p.id] ? 'Modelos distribuidos' : 'Distribuir modelos'}</button>${aviso}</div>`;
                        })() : ''}
                    </td>
                </tr>`;
        });
        tableHTML += `</tbody></table>`; 
        container.innerHTML = tableHTML;

        // --- SOLUCIÓN AL BUG DEL SCROLL DEL MOUSE EN LOS INPUTS ---
        container.querySelectorAll('.recarga-qty-input').forEach(input => {
            
            // 1. Guardar valor al teclear
            input.addEventListener('input', (e) => {
                const val = e.target.value;
                _recargaTempState[e.target.dataset.docId] = val;
                // Si cambia la cantidad, la distribución previa de modelos deja de ser válida
                if (_recargaModelosState[e.target.dataset.docId]) delete _recargaModelosState[e.target.dataset.docId];
            });

            // 2. Interceptar el scroll de la rueda del ratón y anularlo
            input.addEventListener('wheel', (e) => {
                e.preventDefault(); // Evita que el número cambie
                input.blur();       // Quita el foco del input para permitir el scroll de la página
            }, { passive: false }); // 'passive: false' es necesario para que preventDefault funcione en wheel
            
        });

        container.querySelectorAll('.recarga-modelos-btn').forEach(btn => {
            btn.addEventListener('click', () => abrirDistribucionRecarga(btn.dataset.docId));
        });
    }

    // Reconcilia un mapa de modelos para que su suma no exceda 'target'
    // (escala proporcional si quedó por encima, p.ej. tras ventas directas).
    function _scaleModelos(modelos, target) {
        const keys = Object.keys(modelos || {});
        const sum = keys.reduce((a, k) => a + (modelos[k] || 0), 0);
        if (sum <= target || sum <= 0) return { ...modelos };
        const res = {}; let acc = 0;
        keys.forEach(k => { res[k] = Math.floor((modelos[k] || 0) * target / sum); acc += res[k]; });
        let rem = target - acc;
        keys.slice().sort((a, b) => (modelos[b] || 0) - (modelos[a] || 0)).forEach(k => { if (rem > 0) { res[k] += 1; rem--; } });
        return res;
    }

    // Unidades del stock actual que no están asignadas a ningún modelo
    function _unidadesSinModelo(p) {
        const total = Math.max(0, p.cantidadUnidades || 0);
        const raw = {}; (p.modelos || []).forEach(m => { raw[m] = (p.modelosStock && p.modelosStock[m]) || 0; });
        const existing = _scaleModelos(raw, total);
        const asignado = (p.modelos || []).reduce((a, m) => a + (existing[m] || 0), 0);
        return Math.max(0, total - asignado);
    }

    // Modal para distribuir en modelos la cantidad a recargar (+ stock existente sin asignar).
    function abrirDistribucionRecarga(productId) {
        const p = _inventarioCache.find(x => x.id === productId);
        if (!p || !p.manejaModelos) return;
        const modelos = p.modelos || [];
        const vPor = p.ventaPor || { und: true };
        let factor = 1;
        if (vPor.und) factor = 1; else if (vPor.paq) factor = p.unidadesPorPaquete || 1; else if (vPor.cj) factor = p.unidadesPorCaja || 1;
        const inputVal = parseInt(String(_recargaTempState[p.id] != null ? _recargaTempState[p.id] : '').trim(), 10) || 0;
        const toAdd = inputVal * factor;
        const _existRaw = {}; modelos.forEach(m => { _existRaw[m] = (p.modelosStock && p.modelosStock[m]) || 0; });
        const existing = _scaleModelos(_existRaw, p.cantidadUnidades || 0);
        const assigned = modelos.reduce((a, m) => a + (existing[m] || 0), 0);
        const unassigned = Math.max(0, (p.cantidadUnidades || 0) - assigned);
        const totalToDistribute = unassigned + toAdd;
        if (totalToDistribute <= 0) { _showModal('Sin unidades', 'No hay unidades por distribuir. Ingresa una cantidad a recargar (o el stock ya está todo asignado).'); return; }
        // La distribución se pide en la UNIDAD MENOR DE VENTA (si el producto solo se
        // vende por paquetes, se pide en paquetes, no en unidades sueltas).
        const etiqU = vPor.und ? 'Und' : (vPor.paq ? 'Paq' : 'Cj');
        const totalVenta = Math.round(totalToDistribute / factor);
        const unassignedVenta = Math.round(unassigned / factor);
        const prev = _recargaModelosState[p.id] || {};
        document.getElementById('recModelosOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'recModelosOverlay';
        ov.className = 'fixed inset-0 z-[9999] bg-[#0F2346]/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';
        const filas = modelos.map(m => `
            <div class="flex items-center justify-between gap-3 py-2 px-3 border-b border-slate-100 last:border-0">
                <div class="min-w-0"><div class="text-sm font-medium text-slate-800">${escHTML(m)}</div><div class="text-[11px] text-slate-400">Actual: ${Math.floor((existing[m] || 0) / factor)} ${etiqU}</div></div>
                <input type="number" min="0" value="${Math.round((prev[m] || 0) / factor)}" data-modelo="${escHTML(m)}" class="rec-mod-inp w-24 px-2 py-1.5 text-center border border-slate-300 rounded-lg text-sm font-bold text-slate-800 focus:ring-2 focus:ring-[#BBD2EE] outline-none">
            </div>`).join('');
        ov.innerHTML = `
            <div class="bg-white w-full max-w-md rounded-t-xl sm:rounded-xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col border border-slate-200">
                <div class="bg-[#16305C] text-white px-5 py-4 shrink-0">
                    <div class="text-[10px] uppercase tracking-wider text-[#BBD2EE] font-semibold">Recarga &middot; Modelos</div>
                    <div class="font-semibold text-base truncate">${escHTML(p.presentacion)} &middot; ${escHTML(p.marca || '')}</div>
                    <div class="text-xs text-[#DCE7F5] mt-1.5 space-y-0.5">
                        <div class="flex justify-between gap-4"><span>Recarga de hoy</span><strong>${Math.round(toAdd / factor)} ${etiqU}</strong></div>
                        ${unassignedVenta > 0 ? `<div class="flex justify-between gap-4"><span>Ya en stock sin modelo asignado</span><strong>${unassignedVenta} ${etiqU}</strong></div>` : ''}
                        <div class="flex justify-between gap-4 border-t border-white/20 pt-0.5 text-white"><span>Total a distribuir</span><strong>${totalVenta} ${etiqU}</strong></div>
                    </div>
                    ${unassignedVenta > 0 ? `<div class="text-[10px] text-[#BBD2EE] mt-1.5">El stock sin modelo viene de ajustes, devoluciones o recargas anteriores sin distribuir. Al asignarlo no cambia el total del inventario.</div>` : ''}
                </div>
                <div class="overflow-y-auto p-4 flex-1">
                    <div class="border border-slate-200 rounded-lg overflow-hidden">${filas}</div>
                    <div id="recModEstado" class="mt-3 text-center text-sm font-bold"></div>
                </div>
                <div class="p-4 border-t border-slate-100 shrink-0 space-y-2">
                    <button id="recModGuardar" class="w-full py-3 bg-[#16305C] text-white rounded-lg font-medium text-sm hover:bg-[#0F2346] transition disabled:opacity-40">Guardar distribución</button>
                    <button id="recModCancelar" class="w-full py-2.5 text-slate-400 hover:text-slate-600 font-medium text-sm">Cancelar</button>
                </div>
            </div>`;
        document.body.appendChild(ov);
        const getInputs = () => Array.from(ov.querySelectorAll('.rec-mod-inp'));
        const guardar = document.getElementById('recModGuardar');
        const estado = document.getElementById('recModEstado');
        const recompute = () => {
            const suma = getInputs().reduce((a, i) => a + (parseInt(i.value, 10) || 0), 0);
            const dif = totalVenta - suma;
            if (dif === 0) { estado.textContent = 'Distribución completa'; estado.className = 'mt-3 text-center text-sm font-bold text-green-600'; guardar.disabled = false; }
            else if (dif > 0) { estado.textContent = `Faltan ${dif} ${etiqU} por asignar`; estado.className = 'mt-3 text-center text-sm font-bold text-amber-600'; guardar.disabled = true; }
            else { estado.textContent = `Sobran ${-dif} ${etiqU} (reduce)`; estado.className = 'mt-3 text-center text-sm font-bold text-rose-600'; guardar.disabled = true; }
        };
        getInputs().forEach(i => i.addEventListener('input', recompute));
        recompute();
        ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
        document.getElementById('recModCancelar').addEventListener('click', () => ov.remove());
        guardar.addEventListener('click', () => {
            const dist = {};
            // Se guarda en UNIDADES (x factor) para no alterar el stock ni la auditoría
            getInputs().forEach(i => { const v = parseInt(i.value, 10) || 0; if (v > 0) dist[i.dataset.modelo] = v * factor; });
            _recargaModelosState[p.id] = dist;
            ov.remove();
            renderRecargaList();
        });
    }

    async function handleGuardarRecarga() {
        if (_inventarioCache.length === 0) { _showModal('Aviso', 'No hay productos en inventario.'); return; }
        
        const batch = _writeBatch(_db);   // respaldo sin conexión
        const opsRecarga = [];            // operaciones para la transacción (con conexión)
        const negativos = [];             // productos con stock negativo que la recarga llevará a 0
        let changesCount = 0;
        let invalidValues = false;
        const recargaDetalles = []; 
        const modelosPendientes = [];

        // Ordenar primero para que el Snapshot del historial mantenga el orden visual
        let productosOrdenados = [..._inventarioCache];
        const sortFunction = await window.getGlobalProductSortFunction();
        productosOrdenados.sort(sortFunction);

        productosOrdenados.forEach(p => {
            let inputValStr = '';
            if (_recargaTempState.hasOwnProperty(p.id)) {
                inputValStr = String(_recargaTempState[p.id]).trim();
            }
            const inputVal = inputValStr === '' ? 0 : parseInt(inputValStr, 10);

            if (isNaN(inputVal) || inputVal < 0) {
                invalidValues = true;
                return; 
            }

            const vPor = p.ventaPor || {und:true};
            let factor = 1;
            if (vPor.und) factor = 1;
            else if (vPor.paq) factor = p.unidadesPorPaquete || 1;
            else if (vPor.cj) factor = p.unidadesPorCaja || 1;

            const currentBaseRaw = p.cantidadUnidades || 0;
            const currentBaseSano = currentBaseRaw < 0 ? 0 : currentBaseRaw;
            const unitsToAdd = inputVal * factor;
            const newBaseTotal = currentBaseSano + unitsToAdd;

            const _detalle = {
                productoId: p.id,
                presentacion: p.presentacion || 'Desconocido',
                marca: p.marca || 'S/M',
                segmento: p.segmento || 'S/S',
                rubro: p.rubro || 'SIN RUBRO',
                unidadesAnteriores: currentBaseRaw,
                unidadesNuevas: newBaseTotal,
                diferenciaUnidades: unitsToAdd,
                factorUtilizado: factor
            };
            const invRef = _doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, p.id);

            if (p.manejaModelos) {
                const mods = p.modelos || [];
                const _existRaw = {}; mods.forEach(m => { _existRaw[m] = (p.modelosStock && p.modelosStock[m]) || 0; });
                const existing = _scaleModelos(_existRaw, currentBaseSano);
                const assigned = mods.reduce((a, m) => a + (existing[m] || 0), 0);
                const unassigned = Math.max(0, currentBaseSano - assigned);
                const totalToDistribute = unassigned + unitsToAdd;
                const dist = _recargaModelosState[p.id] || null;
                const sumDist = dist ? Object.values(dist).reduce((a, b) => a + (b || 0), 0) : 0;

                if (unitsToAdd > 0) {
                    if (!dist || sumDist !== totalToDistribute) { modelosPendientes.push(`${escHTML(p.presentacion)} (${escHTML(p.marca || '')})`); recargaDetalles.push(_detalle); return; }
                } else if (dist && sumDist > 0) {
                    if (sumDist !== unassigned) { modelosPendientes.push(`${escHTML(p.presentacion)} (${escHTML(p.marca || '')})`); recargaDetalles.push(_detalle); return; }
                } else {
                    recargaDetalles.push(_detalle); return; // no se recarga ni redistribuye este producto
                }
                const newModelos = {};
                mods.forEach(m => { newModelos[m] = (existing[m] || 0) + ((dist && dist[m]) || 0); });
                // Limpiar modelos huérfanos (quitados del catálogo): setear en 0 para que el merge los actualice
                Object.keys(p.modelosStock || {}).forEach(k => { if (!(k in newModelos)) newModelos[k] = 0; });
                _detalle.modelosDistribucion = dist || {};
                _detalle.modelosStockNuevo = newModelos;
                recargaDetalles.push(_detalle);
                batch.set(invRef, { cantidadUnidades: newBaseTotal, modelosStock: newModelos }, { merge: true });
                opsRecarga.push({ invRef, p, detalle: _detalle, unitsToAdd, modelos: true, newModelos, baseVista: currentBaseRaw, modelosVista: { ...(p.modelosStock || {}) } });
                if (currentBaseRaw < 0) negativos.push(`${escHTML(p.presentacion)} (${escHTML(currentBaseRaw)} und)`);
                changesCount++;
            } else {
                recargaDetalles.push(_detalle);
                if (unitsToAdd > 0 || currentBaseRaw < 0) {
                    batch.set(invRef, { cantidadUnidades: newBaseTotal }, { merge: true });
                    opsRecarga.push({ invRef, p, detalle: _detalle, unitsToAdd, modelos: false });
                    if (currentBaseRaw < 0) negativos.push(`${escHTML(p.presentacion)} (${escHTML(currentBaseRaw)} und)`);
                    changesCount++;
                }
            }
        });

        if (invalidValues) { _showModal('Error', 'Hay valores inválidos (negativos) en las casillas. Por favor revise.'); return; }
        if (modelosPendientes.length) { _showModal('Falta distribuir modelos', `Antes de recargar, distribuye los modelos de:<br><br>• ${modelosPendientes.join('<br>• ')}`); return; }

        const _avisoNeg = negativos.length
            ? `<br><br><span class="text-amber-700"><b>Atención:</b> estos productos tienen stock negativo y quedarán en 0 antes de sumar la recarga:<br>• ${negativos.join('<br>• ')}</span>`
            : '';
        _showModal('Confirmar Recarga', `Se guardará un reporte del catálogo completo (${recargaDetalles.length} items) y se actualizará el stock de ${changesCount} productos.${_avisoNeg}<br><br>¿Continuar?`, async () => {
            _showModal('Progreso', 'Procesando recarga...', null, '', null, false);
            try {
                const recargaLogRef = _collection(_db, `artifacts/${_appId}/users/${_userId}/recargas`);
                const _logBase = {
                    fecha: new Date().toISOString(), 
                    usuarioId: _userId,
                    totalProductos: recargaDetalles.length,
                    itemsModificados: changesCount,
                    detalles: recargaDetalles
                };

                // Modo sin conexión manual (interruptor de la app) también cuenta: ahí la
                // red de Firestore está apagada y una transacción no puede completarse.
                const _sinRedRec = navigator.onLine === false || localStorage.getItem('manualOfflineMode') === 'true';
                if (_runTransaction && !_sinRedRec && opsRecarga.length) {
                    // Con conexión: se lee el stock REAL del servidor y se suma sobre él,
                    // de forma atómica con el registro histórico. Si una venta cambió el
                    // stock mientras se llenaba la recarga, no se pisa.
                    await _runTransaction(_db, async (tx) => {
                        const snaps = await Promise.all(opsRecarga.map(op => tx.get(op.invRef)));
                        opsRecarga.forEach((op, i) => {
                            const d = snaps[i].exists() ? snaps[i].data() : {};
                            const raw = d.cantidadUnidades || 0;
                            if (op.modelos) {
                                // La distribución por modelo se hizo sobre lo que se veía en pantalla;
                                // si cambió en el servidor, hay que volver a distribuir.
                                const modsSrv = d.modelosStock || {};
                                const igualMod = Object.keys({ ...modsSrv, ...op.modelosVista }).every(k => (modsSrv[k] || 0) === (op.modelosVista[k] || 0));
                                if (raw !== op.baseVista || !igualMod) {
                                    const err = new Error('STOCK_CAMBIO'); err.producto = op.p.presentacion; throw err;
                                }
                                tx.set(op.invRef, { cantidadUnidades: Math.max(0, raw) + op.unitsToAdd, modelosStock: op.newModelos }, { merge: true });
                            } else {
                                const nuevo = Math.max(0, raw) + op.unitsToAdd;
                                op.detalle.unidadesAnteriores = raw;
                                op.detalle.unidadesNuevas = nuevo;
                                tx.set(op.invRef, { cantidadUnidades: nuevo }, { merge: true });
                            }
                        });
                        tx.set(_doc(recargaLogRef), _logBase);
                    });
                } else {
                    // Sin conexión: se mantiene el comportamiento anterior (cola local).
                    await _addDoc(recargaLogRef, _logBase);
                    if (changesCount > 0) await batch.commit();
                }
                
                _recargaTempState = {}; _recargaModelosState = {};
                renderRecargaList(); 

                const pModal = document.getElementById('modalContainer');
                if(pModal && pModal.querySelector('h3')?.textContent === 'Progreso') {
                    pModal.classList.add('hidden');
                }

                setTimeout(() => {
                     _showModal('Recarga Exitosa', 'La recarga y el registro histórico se guardaron correctamente.', () => {}, 'Continuar');
                }, 300);
                
            } catch (error) {
                if (error && error.message === 'STOCK_CAMBIO') {
                    _showModal('Stock cambió', `El stock de <b>${escHTML(error.producto)}</b> cambió mientras preparabas la recarga (por ejemplo, una venta). No se guardó nada.<br><br>Vuelve a abrir la distribución de modelos de ese producto y procesa la recarga otra vez.`);
                    return;
                }
                console.error("Error en recarga:", error);
                _showModal('Error', `Error al procesar: ${escHTML(error.message)}`);
            }
        }, 'Sí, Procesar', null, true);
    }

    window.inventarioModule = {
        editProducto,
        deleteProducto,
        handleDeleteDataItem,
        showAddCategoryModal,
        invalidateSegmentOrderCache 
    };

})();
