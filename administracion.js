/* Protección de textos: respaldo por si en este equipo quedó una versión anterior de comun.js (ver comun.js, SEGURIDAD). */
if (!window.escHTML) { window.escHTML = t => String(t == null ? '' : t).replace(/&(?!(?:amp|lt|gt|quot|nbsp|#39);)|[<>"']/g, c => `&#${c.charCodeAt(0)};`); window.escURL = u => /^(https?:|blob:|data:image\/(?!svg)|[^:]*$)/i.test(String(u || '').trim()) ? window.escHTML(u) : '#'; window.escJS = t => String(t == null ? '' : t).replace(/[\\'"\r\n]/g, c => '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`); }
// ============================================================
// Módulo: Administración (solo admin)
//   1. Inventario total consolidado (multi-vendedor)
//   2. Analista de datos de ventas
// ============================================================

(function () {
    let _db, _userId, _userRole, _appId, _mainContent, _floatingControls;
    let _showMainMenu, _showModal;
    let _collection, _getDocs, _doc, _getDoc, _setDoc, _query, _where;

    // Se leen de forma perezosa (window.AppConfig ya está cargado al ejecutarse las funciones)
    const getPublicDataId = () => window.AppConfig.PUBLIC_DATA_ID;
    const getAdminConfigPath = () => `artifacts/${getPublicDataId()}/public/data/config/administracion`;

    let _usersCache      = [];
    let _masterCache     = {};   // id -> producto maestro
    let _sortFn          = null;
    let _admConfig       = { inventarioVendedores: [], analistaVendedores: [], analistaExcluidos: [] };

    // ─── INIT ───────────────────────────────────────────────
    // Estilo profesional (azul corporativo), igual que Admin Panel, Data y Editar Inventario.
    const AZUL = window.Comun.AZUL;
    const AZUL_CLARO = window.Comun.AZUL_CLARO;

    const cabecera = window.Comun.cabecera;

    const cabeceraCard = window.Comun.cabeceraCard;

    const tarjetaMenu = window.Comun.tarjetaMenu;

    window.initAdministracion = function (deps) {
        _db               = deps.db;
        _userId           = deps.userId;
        _userRole         = deps.userRole;
        _appId            = deps.appId;
        _mainContent      = deps.mainContent;
        _floatingControls = deps.floatingControls;
        _showMainMenu     = deps.showMainMenu;
        _showModal        = deps.showModal;
        _collection       = deps.collection;
        _getDocs          = deps.getDocs;
        _doc              = deps.doc;
        _getDoc           = deps.getDoc;
        _setDoc           = deps.setDoc;
        _query            = deps.query;
        _where            = deps.where;
        console.log('Módulo Administración inicializado.');
    };

    // ─── Utilidades ─────────────────────────────────────────
    async function getSortFn() {
        if (_sortFn) return _sortFn;
        if (window.getGlobalProductSortFunction) {
            _sortFn = await window.getGlobalProductSortFunction();
        } else {
            _sortFn = (a, b) => (a.presentacion || '').localeCompare(b.presentacion || '');
        }
        return _sortFn;
    }

    // Convierte unidades totales a "unidad mayor" (Cj / Paq) + resto Und
    function formatUnidadMayor(prod, unidades) {
        // La "unidad mayor" es la agrupación FÍSICA más grande del producto:
        // caja si existe (unidadesPorCaja > 1), si no paquete (unidadesPorPaquete > 1),
        // si no unidad. NO depende de ventaPor — un producto puede venderse por unidad
        // pero venir físicamente en cajas (ej: cerveza 1/4 en cajas de 36).
        const uCj = prod.unidadesPorCaja || 0;
        const uPaq = prod.unidadesPorPaquete || 0;

        if (uCj > 1) {
            const cajas = Math.floor(unidades / uCj);
            const resto = unidades % uCj;
            if (cajas === 0 && resto === 0) return '0 Cj';
            let s = '';
            if (cajas > 0) s += `${cajas} Cj`;
            if (resto > 0) s += (s ? ' + ' : '') + `${resto} Und`;
            return s || '0 Cj';
        }
        if (uPaq > 1) {
            const paqs = Math.floor(unidades / uPaq);
            const resto = unidades % uPaq;
            if (paqs === 0 && resto === 0) return '0 Paq';
            let s = '';
            if (paqs > 0) s += `${paqs} Paq`;
            if (resto > 0) s += (s ? ' + ' : '') + `${resto} Und`;
            return s || '0 Paq';
        }
        return `${unidades} Und`;
    }

    async function loadUsers() {
        if (_usersCache.length) return _usersCache;
        const snap = await (window.getUsuariosSnapshot ? window.getUsuariosSnapshot() : _getDocs(_collection(_db, 'users')));
        _usersCache = snap.docs.map(d => ({ id: d.id, ...d.data() }))
            .filter(u => (u.role || u.rol) !== 'admin' || true); // incluir todos; admin decide
        return _usersCache;
    }

    async function loadMaster() {
        if (Object.keys(_masterCache).length) return _masterCache;
        const snap = (window.getCatalogoSnapshot ? await window.getCatalogoSnapshot() : await _getDocs(_collection(_db, `artifacts/${getPublicDataId()}/public/data/productos`)));
        _masterCache = {};
        snap.docs.forEach(d => { _masterCache[d.id] = { id: d.id, ...d.data() }; });
        return _masterCache;
    }

    async function loadConfig() {
        try {
            const snap = await _getDoc(_doc(_db, getAdminConfigPath()));
            if (snap.exists()) {
                const d = snap.data();
                _admConfig = {
                    inventarioVendedores: d.inventarioVendedores || [],
                    analistaVendedores: d.analistaVendedores || [],
                    analistaExcluidos: d.analistaExcluidos || []
                };
            }
        } catch (e) { console.warn('No se pudo cargar config administración:', e); }
        return _admConfig;
    }

    async function saveConfig() {
        try {
            await _setDoc(_doc(_db, getAdminConfigPath()), _admConfig, { merge: true });
        } catch (e) { console.error('Error guardando config administración:', e); }
    }

    function nombreVendedor(u) {
        return `${u.nombre || ''} ${u.apellido || ''}`.trim() || u.email || u.id;
    }

    // ─── DATOS PARA ANALISTA DE CLIENTES ────────────────────
    let _clientesCache = null;   // [{id, nombreComercial, nombrePersonal, ...}]
    let _cxcCache      = null;   // [{name, amount, transactions[]}]
    let _adcSet        = null;   // Set de clienteId que poseen ADC
    let _indiceNombres = null;   // Map nombreNormalizado -> clienteId

    // Normaliza nombres para hacer match entre CXC (por nombre) y clientes (por id)
    function normNombre(s) {
        return (s || '')
            .toString()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')  // sin acentos
            .replace(/\u00A0/g, ' ')                            // NBSP → espacio
            .replace(/\s+/g, ' ')                               // espacios múltiples
            .trim()
            .toUpperCase();
    }

    async function loadClientes() {
        if (_clientesCache) return _clientesCache;
        try {
            const snap = await _getDocs(_collection(_db, `artifacts/${getPublicDataId()}/public/data/clientes`));
            _clientesCache = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        } catch (e) { console.warn('No se pudieron cargar clientes:', e); _clientesCache = []; }
        // Índice nombre normalizado -> id (comercial y personal)
        _indiceNombres = new Map();
        _clientesCache.forEach(cl => {
            const nc = normNombre(cl.nombreComercial);
            const np = normNombre(cl.nombrePersonal);
            if (nc) _indiceNombres.set(nc, cl.id);
            if (np && !_indiceNombres.has(np)) _indiceNombres.set(np, cl.id);
        });
        return _clientesCache;
    }

    async function loadCXC() {
        if (_cxcCache) return _cxcCache;
        try {
            const snap = await _getDoc(_doc(_db, `artifacts/${getPublicDataId()}/public/data/cxc`, 'list'));
            _cxcCache = snap.exists() ? (snap.data().clients || []) : [];
        } catch (e) { console.warn('No se pudo cargar CXC:', e); _cxcCache = []; }
        return _cxcCache;
    }

    async function loadADC() {
        if (_adcSet) return _adcSet;
        _adcSet = new Set();
        try {
            const archivosRef = _collection(_db, `artifacts/${getPublicDataId()}/public/data/archivos_clientes`);
            const q = _query(archivosRef, _where('categoria', '==', 'adc'));
            const snap = await _getDocs(q);
            snap.forEach(d => { const x = d.data(); if (x.clienteId) _adcSet.add(x.clienteId); });
        } catch (e) { console.warn('No se pudo cargar ADC:', e); }
        return _adcSet;
    }

    // ─── DATOS PARA ANALISTA POR DATOS ──────────────────────
    let _docsSet = null;   // Set de clienteId con documentos
    let _imgsSet = null;   // Set de clienteId con imágenes
    let _ultimaCompraMap = null; // Map clienteId -> fecha última compra (Date)

    // Carga los sets de clientes con documentos y con imágenes (una lectura por categoría)
    async function loadArchivosCategorias() {
        if (_docsSet && _imgsSet) return;
        _docsSet = new Set();
        _imgsSet = new Set();
        try {
            const archivosRef = _collection(_db, `artifacts/${getPublicDataId()}/public/data/archivos_clientes`);
            const snap = await _getDocs(archivosRef);
            snap.forEach(d => {
                const x = d.data();
                if (!x.clienteId) return;
                if (x.categoria === 'documentos') _docsSet.add(x.clienteId);
                else if (x.categoria === 'imagenes') _imgsSet.add(x.clienteId);
            });
        } catch (e) { console.warn('No se pudieron cargar categorías de archivos:', e); }
    }

    // Calcula la fecha de última compra por cliente (recorre ventas + cierres)
    async function loadUltimaCompra(forzar) {
        if (_ultimaCompraMap && !forzar) return _ultimaCompraMap;
        _ultimaCompraMap = new Map();
        const registrar = (cid, fecha) => {
            if (!cid || !fecha) return;
            const prev = _ultimaCompraMap.get(cid);
            if (!prev || fecha > prev) _ultimaCompraMap.set(cid, fecha);
        };
        for (const u of _usersCache) {
            try {
                const [ventasSnap, cierresSnap] = await Promise.all([
                    _getDocs(_collection(_db, `artifacts/${_appId}/users/${u.id}/ventas`)),
                    _getDocs(_collection(_db, `artifacts/${_appId}/users/${u.id}/cierres`))
                ]);
                const proc = (v) => {
                    const f = v.fecha?.toDate ? v.fecha.toDate() : (v.fecha ? new Date(v.fecha) : null);
                    if (f && !isNaN(f.getTime())) registrar(v.clienteId, f);
                };
                ventasSnap.docs.forEach(d => proc(d.data()));
                cierresSnap.docs.forEach(dc => (dc.data().ventas || []).forEach(proc));
            } catch (e) { console.warn('Error leyendo ventas de', u.id, e); }
        }
        return _ultimaCompraMap;
    }

    // ─── HISTORIAL DE COMPRAS DE UN CLIENTE (desde las ventas del sistema) ───
    // Recorre ventas y cierres de todos los vendedores y devuelve las compras de
    // ese cliente. Se cachea por cliente para no releer en cada consulta.
    const _histComprasCache = new Map();

    async function cargarHistorialCompras(clienteId, nombreCliente) {
        const clave = clienteId || ('nombre:' + normNombre(nombreCliente || ''));
        if (_histComprasCache.has(clave)) return _histComprasCache.get(clave);

        const nomNorm = normNombre(nombreCliente || '');
        const compras = [];
        const coincide = (v) => {
            if (clienteId && v.clienteId === clienteId) return true;
            if (!nomNorm) return false;
            const n1 = normNombre(v.clienteNombre || '');
            const n2 = normNombre(v.clienteNombrePersonal || '');
            return (n1 && (n1 === nomNorm || n1.includes(nomNorm) || nomNorm.includes(n1)))
                || (n2 && (n2 === nomNorm || n2.includes(nomNorm) || nomNorm.includes(n2)));
        };

        for (const u of _usersCache) {
            try {
                const [ventasSnap, cierresSnap] = await Promise.all([
                    _getDocs(_collection(_db, `artifacts/${_appId}/users/${u.id}/ventas`)),
                    _getDocs(_collection(_db, `artifacts/${_appId}/users/${u.id}/cierres`))
                ]);
                const vendedor = [u.nombre, u.apellido].filter(Boolean).join(' ') || u.email || u.id;
                const proc = (v, fuente, fechaCierre) => {
                    if (!coincide(v)) return;
                    let f = v.fecha?.toDate ? v.fecha.toDate() : (v.fecha ? new Date(v.fecha) : null);
                    if ((!f || isNaN(f.getTime())) && fechaCierre) f = fechaCierre.toDate ? fechaCierre.toDate() : new Date(fechaCierre);
                    if (!f || isNaN(f.getTime())) return;
                    compras.push({
                        fecha: f,
                        monto: Number(v.total) || 0,
                        vendedor,
                        vendedorId: u.id,
                        fuente,
                        items: (v.productos || []).length,
                        tipoOperacion: v.tipoOperacion || (v.origen === 'Consignación' ? 'consignacion' : ''),
                        venta: v            // la venta completa, para ver y compartir su ticket
                    });
                };
                ventasSnap.docs.forEach(d => proc(d.data(), 'activa', null));
                cierresSnap.docs.forEach(dc => { const cd = dc.data(); (cd.ventas || []).forEach(v => proc(v, 'cierre:' + dc.id, cd.fecha)); });
            } catch (e) { console.warn('Historial compras: error leyendo', u.id, e); }
        }
        compras.sort((a, b) => a.fecha - b.fecha);
        // Una misma venta puede estar guardada en varios registros (uno por rubro) con la
        // misma hora. Se unen en UNA compra (igual que la lupa del CXC) para que el monto
        // coincida con la factura y el ticket salga completo.
        const unidas = [];
        compras.forEach(c => {
            const tipo = c.tipoOperacion === 'consignacion' ? 'consignacion' : 'venta';
            const prev = unidas[unidas.length - 1];
            const prevTipo = prev && (prev.tipoOperacion === 'consignacion' ? 'consignacion' : 'venta');
            if (prev && prev.vendedorId === c.vendedorId && prev.fuente === c.fuente && prevTipo === tipo
                && Math.abs(c.fecha - prev.ultimaFecha) <= 2 * 60 * 1000) {
                prev.monto += c.monto;
                prev.items += c.items;
                prev.ventas.push(c.venta);
                prev.ultimaFecha = c.fecha;
            } else {
                unidas.push({ ...c, ventas: [c.venta], ultimaFecha: c.fecha });
            }
        });
        compras.length = 0;
        unidas.forEach(c => { delete c.venta; compras.push(c); });
        _histComprasCache.set(clave, compras);
        return compras;
    }

    // Construye una LÍNEA DE TIEMPO unificada: compras (ventas del sistema) +
    // pagos (CXC), ordenada por la FECHA REAL del movimiento.
    // En el CXC los pagos a veces se reportan a destiempo y quedan listados fuera
    // de orden (un pago del 15-10 después de una venta del 20-10); aquí se
    // reordena todo por fecha para que la lectura sea cronológica de verdad.
    function construirLineaTiempo(compras, cxcClient) {
        const eventos = [];

        (compras || []).forEach(c => {
            eventos.push({
                fecha: c.fecha,
                clase: 'compra',
                etiqueta: c.tipoOperacion === 'consignacion' ? 'Consignación (sistema)' : 'Compra',
                monto: c.monto,
                detalle: c.vendedor ? `Vendedor: ${c.vendedor}` : '',
                origen: 'Sistema',
                compra: c
            });
        });

        // Facturas (F) del CXC: para saber qué ventas del sistema SÍ están en el CXC
        const DIA = 24 * 60 * 60 * 1000, MARGEN = 10 * DIA;
        const facturasCXC = [];
        ((cxcClient && cxcClient.transactions) || []).forEach(t => {
            if ((t.type || '').toUpperCase() !== 'F') return;
            const f = parseFechaCXC(t.date);
            if (f) facturasCXC.push({ fecha: f, monto: Math.abs((Number(t.amount) || 0) + (Number(t.retencion) || 0)) });
        });
        const ventaEstaEnCXC = (c) => facturasCXC.some(fc => Math.abs(fc.monto - c.monto) <= 1 && Math.abs(fc.fecha - c.fecha) <= MARGEN);
        // Un pago (T / E) del CXC que tiene el mismo monto que una venta del sistema
        // (±$1, ±10 días) cuya factura NO aparece en el CXC, probablemente es esa venta
        // marcada con la letra equivocada.
        const ventaParaPago = (fecha, monto) => (compras || [])
            .filter(c => c.tipoOperacion !== 'consignacion' && Math.abs(c.monto - monto) <= 1 && Math.abs(c.fecha - fecha) <= MARGEN && !ventaEstaEnCXC(c))
            .sort((a, b) => Math.abs(a.fecha - fecha) - Math.abs(b.fecha - fecha))[0] || null;

        const TIPOS = {
            E: 'Pago en efectivo', T: 'Transferencia', P: 'Pago',
            R: 'Retención', D: 'Descuento', C: 'Consignación', F: 'Factura CXC'
        };
        ((cxcClient && cxcClient.transactions) || []).forEach(t => {
            const fecha = parseFechaCXC(t.date);
            if (!fecha) return;
            const tipo = (t.type || '').toUpperCase();
            const monto = Number(t.amount) || 0;
            if (tipo === 'F') return;            // la compra ya viene del sistema
            if (monto >= 0 && tipo !== 'R' && tipo !== 'D' && tipo !== 'C') return;
            const esPago = !(tipo === 'R' || tipo === 'D' || tipo === 'C');
            eventos.push({
                fecha,
                clase: esPago ? 'pago' : 'otro',
                etiqueta: TIPOS[tipo] || 'Movimiento',
                monto: Math.abs(monto),
                detalle: '',
                origen: 'CXC',
                ventaPosible: (esPago && (tipo === 'T' || tipo === 'E')) ? ventaParaPago(fecha, Math.abs(monto)) : null
            });
        });

        // ORDEN CRONOLÓGICO REAL (lo más reciente primero)
        eventos.sort((a, b) => b.fecha - a.fecha);
        return eventos;
    }

    // Resuelve el clienteId a partir de un nombre CXC (o null si no hay match)
    function idDesdeNombreCXC(nombreCXC) {
        if (!_indiceNombres) return null;
        const n = normNombre(nombreCXC);
        if (_indiceNombres.has(n)) return _indiceNombres.get(n);
        // Búsqueda tolerante: por inclusión (nombre CXC contiene o está contenido)
        for (const [nom, id] of _indiceNombres.entries()) {
            if (nom.includes(n) || n.includes(nom)) return id;
        }
        return null;
    }

    // ─── CACHÉ DE CIERRES (localStorage) ────────────────────
    // Los cierres de días ANTERIORES a hoy son inmutables, así que se cachean
    // para no releerlos de Firebase. Las ventas del día actual siempre se leen frescas.
    const CACHE_PREFIX = 'adm_cierres_v1';

    function hoyISO() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    // Clave por vendedor + mes: adm_cierres_v1:{uid}:{YYYY-MM}
    function cacheKey(uid, mesISO) {
        return `${CACHE_PREFIX}:${uid}:${mesISO}`;
    }

    function leerCacheMes(uid, mesISO) {
        try {
            const raw = localStorage.getItem(cacheKey(uid, mesISO));
            if (!raw) return null;
            const obj = JSON.parse(raw);
            // El caché es válido solo para meses ya cerrados (anteriores al mes actual).
            // Para el mes actual, guardamos hasta qué día se cacheó para completar el resto.
            return obj;
        } catch (e) { return null; }
    }

    function guardarCacheMes(uid, mesISO, data) {
        try {
            localStorage.setItem(cacheKey(uid, mesISO), JSON.stringify(data));
        } catch (e) {
            // localStorage lleno o no disponible: limpiar caché viejo y reintentar una vez
            try {
                limpiarCacheAntiguo();
                localStorage.setItem(cacheKey(uid, mesISO), JSON.stringify(data));
            } catch (e2) { console.warn('No se pudo cachear (localStorage):', e2); }
        }
    }

    function limpiarCacheAntiguo() {
        // Elimina entradas de caché de más de 8 meses para no acumular
        try {
            const ahora = new Date();
            const limite = new Date(ahora.getFullYear(), ahora.getMonth() - 8, 1);
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith(CACHE_PREFIX)) {
                    const parts = k.split(':');
                    const mesISO = parts[2];
                    if (mesISO) {
                        const [y, m] = mesISO.split('-').map(Number);
                        if (new Date(y, m - 1, 1) < limite) localStorage.removeItem(k);
                    }
                }
            }
        } catch (e) { /* limpiar la caché local es opcional: si el navegador no deja, se sigue */ }
    }

    function limpiarTodoElCache() {
        try {
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
            }
        } catch (e) { /* limpiar la caché local es opcional: si el navegador no deja, se sigue */ }
    }

    // ─── FILTROS EN CASCADA (dependientes) ──────────────────
    // Puebla rubro/segmento/marca de forma que segmento solo muestre los del
    // rubro elegido, y marca solo las del rubro+segmento elegidos. Conserva la
    // selección actual si sigue siendo válida tras el cambio.
    function poblarFiltrosCascada(data, ids) {
        const { rubro: idR, segmento: idS, marca: idM } = ids;
        const elR = document.getElementById(idR);
        const elS = document.getElementById(idS);
        const elM = document.getElementById(idM);
        if (!elR || !elS || !elM) return;

        const selR = elR.value || '';
        let selS = elS.value || '';
        let selM = elM.value || '';

        // Rubros: siempre todos
        const rubros = [...new Set(data.map(p => p.rubro).filter(Boolean))].sort();

        // Segmentos: solo los del rubro elegido (o todos si no hay rubro)
        const baseSeg = selR ? data.filter(p => p.rubro === selR) : data;
        const segs = [...new Set(baseSeg.map(p => p.segmento).filter(Boolean))].sort();
        if (selS && !segs.includes(selS)) selS = ''; // la selección ya no aplica

        // Marcas: del rubro + segmento elegidos
        let baseMarca = baseSeg;
        if (selS) baseMarca = baseMarca.filter(p => p.segmento === selS);
        const marcas = [...new Set(baseMarca.map(p => p.marca).filter(Boolean))].sort();
        if (selM && !marcas.includes(selM)) selM = '';

        const fill = (el, arr, label, sel) => {
            el.innerHTML = `<option value="">${escHTML(label)}</option>` +
                arr.map(v => `<option value="${escHTML(v)}" ${v === sel ? 'selected' : ''}>${escHTML(v)}</option>`).join('');
        };
        fill(elR, rubros, 'Rubro', selR);
        fill(elS, segs, 'Segmento', selS);
        fill(elM, marcas, 'Marca', selM);
    }

    // ─── MENÚ PRINCIPAL ─────────────────────────────────────
    window.showAdministracionMenu = async function () {
        if (_floatingControls) _floatingControls.classList.add('hidden');
        _mainContent.classList.remove('hidden');

        _mainContent.innerHTML = `
            <div class="p-3 sm:p-4 pt-6 w-full max-w-3xl mx-auto">
                <div class="bg-white rounded-xl shadow-lg overflow-hidden">
                    ${cabecera('Administración', 'Análisis de inventario, ventas y clientes', 'admBack')}
                    <div class="p-4 space-y-3">
                        ${tarjetaMenu('admInvBtn', 'Inventario Total Consolidado', 'Suma el inventario de los vendedores que elijas.')}
                        ${tarjetaMenu('admAnaBtn', 'Analista de Datos de Ventas', 'Productos con más salida en el periodo que escojas.')}
                        ${tarjetaMenu('admInvAnaBtn', 'Analista de Inventario', 'Productos que se venden y están agotados o bajos.')}
                        ${tarjetaMenu('admCliBtn', 'Analista de Clientes por Compras y Pagos', 'Ranking por volumen de compra y calificación de pago (CXC).')}
                        ${tarjetaMenu('admCliDatosBtn', 'Analista de Clientes por Datos', 'Estado de datos, documentos, última compra y errores.')}
                    </div>
                </div>
            </div>`;

        document.getElementById('admBack').addEventListener('click', _showMainMenu);
        document.getElementById('admInvBtn').addEventListener('click', showInventarioConsolidado);
        document.getElementById('admAnaBtn').addEventListener('click', showAnalistaDatos);
        document.getElementById('admInvAnaBtn').addEventListener('click', showAnalistaInventario);
        document.getElementById('admCliBtn').addEventListener('click', showAnalistaClientes);
        document.getElementById('admCliDatosBtn').addEventListener('click', showAnalistaClientesDatos);

        // Precargar datos base
        await Promise.all([loadUsers(), loadMaster(), loadConfig(), getSortFn()]);
    };

    // ════════════════════════════════════════════════════════
    // 1. INVENTARIO TOTAL CONSOLIDADO
    // ════════════════════════════════════════════════════════
    let _invData = [];        // productos consolidados
    let _invPorVendedor = {}; // id -> { userId: unidades }

    async function showInventarioConsolidado() {
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-3 pt-6 w-full max-w-3xl mx-auto">
                <div class="bg-white rounded-xl shadow-lg overflow-hidden p-3 sm:p-4">
                    ${cabeceraCard('Inventario Consolidado', 'Stock sumado de los vendedores seleccionados', 'invBack')}

                    <!-- Selección de vendedores -->
                    <div class="bg-gray-50 border border-gray-200 rounded-lg p-3 mb-3">
                        <div class="flex items-center justify-between mb-2">
                            <span class="text-[11px] font-semibold text-gray-600 uppercase tracking-wide">Vendedores a sumar (máx. 3)</span>
                            <button id="invVendConfig" class="text-xs font-semibold hover:underline" style="color:${AZUL}">Configurar</button>
                        </div>
                        <div id="invVendList" class="flex flex-wrap gap-1.5"></div>
                    </div>

                    <!-- Filtros -->
                    <div class="grid grid-cols-3 gap-2 mb-2">
                        <select id="invFRubro" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-blue-400 outline-none"><option value="">Rubro</option></select>
                        <select id="invFSeg" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-blue-400 outline-none"><option value="">Segmento</option></select>
                        <select id="invFMarca" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-blue-400 outline-none"><option value="">Marca</option></select>
                    </div>
                    <div class="flex gap-2 mb-3">
                        <input type="text" id="invSearch" placeholder="Buscar producto..." class="flex-1 text-xs border border-gray-300 rounded p-1.5 focus:ring-2 focus:ring-blue-400 outline-none">
                        <select id="invOrden" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-blue-400 outline-none max-w-[140px]">
                            <option value="inv">Orden inventario</option>
                            <option value="existDesc">Existencia ↓ (mayor)</option>
                            <option value="existAsc">Existencia ↑ (menor)</option>
                        </select>
                        <button id="invExport" class="text-xs text-white rounded-md px-3 py-1.5 font-semibold shadow hover:opacity-90 transition whitespace-nowrap shrink-0" style="background:${AZUL}">Excel</button>
                    </div>

                    <div id="invLoading" class="text-center py-10 text-gray-400 text-sm">
                        <svg class="animate-spin h-6 w-6 mx-auto mb-2 text-blue-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path></svg>
                        Selecciona vendedores para ver el inventario.
                    </div>
                    <div id="invTableWrap" class="hidden overflow-x-auto max-h-[55vh] overflow-y-auto rounded border border-gray-200"></div>
                    <div id="invResumen" class="hidden text-xs text-gray-500 mt-2 text-center"></div>
                </div>
            </div>`;

        document.getElementById('invBack').addEventListener('click', window.showAdministracionMenu);
        document.getElementById('invVendConfig').addEventListener('click', abrirSelectorVendedores);
        document.getElementById('invExport').addEventListener('click', exportarInventarioExcel);

        ['invFRubro','invFSeg'].forEach(id =>
            document.getElementById(id).addEventListener('change', () => {
                poblarFiltrosCascada(_invData, { rubro: 'invFRubro', segmento: 'invFSeg', marca: 'invFMarca' });
                renderInvTable();
            }));
        ['invFMarca','invOrden'].forEach(id =>
            document.getElementById(id).addEventListener('change', renderInvTable));
        let deb = null;
        document.getElementById('invSearch').addEventListener('input', () => {
            clearTimeout(deb); deb = setTimeout(renderInvTable, 180);
        });

        renderVendChips();
        if (_admConfig.inventarioVendedores.length) {
            await cargarInventarioConsolidado();
        }
    }

    function renderVendChips() {
        const cont = document.getElementById('invVendList');
        if (!cont) return;
        const sel = _admConfig.inventarioVendedores;
        if (!sel.length) {
            cont.innerHTML = '<span class="text-xs text-gray-400 italic">Ninguno seleccionado — toca Configurar</span>';
            return;
        }
        cont.innerHTML = sel.map(uid => {
            const u = _usersCache.find(x => x.id === uid);
            return `<span class="text-xs text-white px-2 py-1 rounded-full font-medium" style="background:#16305C">${u ? escHTML(nombreVendedor(u)) : escHTML(uid)}</span>`;
        }).join('');
    }

    function abrirSelectorVendedores() {
        const sel = new Set(_admConfig.inventarioVendedores);
        document.getElementById('admVendOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'admVendOverlay';
        ov.className = 'fixed inset-0 z-[9998] bg-black/50 flex items-center justify-center p-4';
        ov.innerHTML = `
            <div class="bg-white w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
                <div class="bg-blue-600 text-white px-4 py-3 font-bold">Seleccionar vendedores (máx. 3)</div>
                <div class="p-3 max-h-[60vh] overflow-y-auto space-y-1">
                    ${_usersCache.map(u => `
                        <label class="flex items-center gap-2 p-2 rounded hover:bg-gray-50 cursor-pointer border border-gray-100">
                            <input type="checkbox" class="vend-cb w-4 h-4" value="${escHTML(u.id)}" ${sel.has(u.id) ? 'checked' : ''}>
                            <span class="text-sm text-gray-800">${escHTML(nombreVendedor(u))}</span>
                            <span class="text-[10px] text-gray-400 ml-auto">${escHTML(u.email || '')}</span>
                        </label>`).join('')}
                </div>
                <div class="p-3 border-t flex gap-2">
                    <button id="vendCancel" class="flex-1 py-2 bg-gray-100 text-gray-600 rounded font-bold text-sm">Cancelar</button>
                    <button id="vendSave" class="flex-1 py-2 text-white rounded-md font-semibold text-sm shadow" style="background:#16305C">Guardar</button>
                </div>
                <p id="vendMsg" class="text-center text-xs text-red-500 pb-2 h-4"></p>
            </div>`;
        document.body.appendChild(ov);

        ov.querySelectorAll('.vend-cb').forEach(cb => cb.addEventListener('change', () => {
            const checked = ov.querySelectorAll('.vend-cb:checked');
            if (checked.length > 3) { cb.checked = false; document.getElementById('vendMsg').textContent = 'Máximo 3 vendedores.'; }
            else document.getElementById('vendMsg').textContent = '';
        }));
        document.getElementById('vendCancel').addEventListener('click', () => ov.remove());
        document.getElementById('vendSave').addEventListener('click', async () => {
            const ids = Array.from(ov.querySelectorAll('.vend-cb:checked')).map(c => c.value);
            _admConfig.inventarioVendedores = ids;
            await saveConfig();
            ov.remove();
            renderVendChips();
            await cargarInventarioConsolidado();
        });
    }

    async function cargarInventarioConsolidado() {
        const loading = document.getElementById('invLoading');
        const wrap = document.getElementById('invTableWrap');
        if (loading) { loading.classList.remove('hidden'); loading.innerHTML = '<svg class="animate-spin h-6 w-6 mx-auto mb-2 text-blue-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path></svg>Consolidando inventarios...'; }
        if (wrap) wrap.classList.add('hidden');

        const vendedores = _admConfig.inventarioVendedores;
        _invPorVendedor = {};
        const totalUnidades = {}; // id -> unidades sumadas

        try {
            const snaps = await Promise.all(vendedores.map(uid =>
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${uid}/inventario`))
            ));
            snaps.forEach((snap, idx) => {
                const uid = vendedores[idx];
                snap.docs.forEach(d => {
                    const u = d.data();
                    const cant = u.cantidadUnidades || 0;
                    totalUnidades[d.id] = (totalUnidades[d.id] || 0) + cant;
                    if (!_invPorVendedor[d.id]) _invPorVendedor[d.id] = {};
                    _invPorVendedor[d.id][uid] = cant;
                });
            });

            // Combinar con maestro
            _invData = Object.keys(totalUnidades).map(id => {
                const m = _masterCache[id] || {};
                return { id, ...m, totalUnidades: totalUnidades[id] };
            }).filter(p => p.presentacion || p.marca);

            _invData.sort(_sortFn);
            poblarFiltrosInv();
            renderInvTable();
        } catch (e) {
            console.error('Error consolidando inventario:', e);
            if (loading) loading.textContent = 'Error al cargar los inventarios.';
        }
    }

    function poblarFiltrosInv() {
        poblarFiltrosCascada(_invData, { rubro: 'invFRubro', segmento: 'invFSeg', marca: 'invFMarca' });
    }

    function getInvFiltered() {
        const fR = document.getElementById('invFRubro')?.value || '';
        const fS = document.getElementById('invFSeg')?.value || '';
        const fM = document.getElementById('invFMarca')?.value || '';
        const term = (document.getElementById('invSearch')?.value || '').toLowerCase().trim();
        const orden = document.getElementById('invOrden')?.value || 'inv';

        let list = _invData.filter(p =>
            (!fR || p.rubro === fR) &&
            (!fS || p.segmento === fS) &&
            (!fM || p.marca === fM) &&
            (!term || (p.presentacion || '').toLowerCase().includes(term) || (p.marca || '').toLowerCase().includes(term))
        );

        if (orden === 'existDesc') list = [...list].sort((a, b) => b.totalUnidades - a.totalUnidades);
        else if (orden === 'existAsc') list = [...list].sort((a, b) => a.totalUnidades - b.totalUnidades);
        // 'inv' ya viene ordenado por _sortFn

        return list;
    }

    function renderInvTable() {
        const wrap = document.getElementById('invTableWrap');
        const loading = document.getElementById('invLoading');
        const resumen = document.getElementById('invResumen');
        if (!wrap) return;

        if (!_admConfig.inventarioVendedores.length) {
            loading.classList.remove('hidden');
            loading.textContent = 'Selecciona vendedores para ver el inventario.';
            wrap.classList.add('hidden');
            resumen.classList.add('hidden');
            return;
        }

        const list = getInvFiltered();
        loading.classList.add('hidden');
        wrap.classList.remove('hidden');
        resumen.classList.remove('hidden');

        if (!list.length) {
            wrap.innerHTML = '<p class="text-center text-gray-400 py-6 text-sm">No hay productos con estos filtros.</p>';
            resumen.textContent = '';
            return;
        }

        let html = `<table class="min-w-full text-sm">
            <thead class="bg-gray-200 sticky top-0"><tr class="text-xs uppercase text-gray-600">
                <th class="py-2 px-2 text-left">Producto</th>
                <th class="py-2 px-2 text-center">Existencia</th>
                <th class="py-2 px-2 text-center">Total Und</th>
            </tr></thead><tbody>`;

        let lastSeg = null;
        list.forEach(p => {
            const seg = p.segmento || 'Sin segmento';
            if (seg !== lastSeg) {
                lastSeg = seg;
                html += `<tr><td colspan="3" class="bg-gray-100 py-1 px-2 font-bold text-gray-700 text-xs uppercase border-y border-gray-300">${escHTML(seg)}</td></tr>`;
            }
            const mayor = formatUnidadMayor(p, p.totalUnidades);
            const agotado = p.totalUnidades <= 0;
            const bajo = p.totalUnidades > 0 && p.totalUnidades <= (p.unidadesPorCaja || p.unidadesPorPaquete || 12);
            const rowCls = agotado ? 'bg-red-50' : (bajo ? 'bg-amber-50' : '');
            const existCls = agotado ? 'text-red-600' : (bajo ? 'text-amber-700' : 'text-gray-800');
            const alerta = agotado ? '<span class="text-[9px] bg-red-200 text-red-800 px-1 rounded ml-1">AGOTADO</span>'
                          : (bajo ? '<span class="text-[9px] bg-amber-200 text-amber-800 px-1 rounded ml-1">BAJO</span>' : '');

            html += `<tr class="border-b border-gray-100 hover:bg-blue-50 cursor-pointer ${rowCls}" data-id="${escHTML(p.id)}">
                <td class="py-2 px-2">
                    <div class="font-medium text-gray-800 text-xs leading-tight">${escHTML(p.presentacion || 'Producto')}${alerta}</div>
                    <div class="text-[10px] text-gray-400">${escHTML(p.marca || '')}</div>
                </td>
                <td class="py-2 px-2 text-center font-bold ${existCls}">${escHTML(mayor)}</td>
                <td class="py-2 px-2 text-center text-gray-500 text-xs">${escHTML(p.totalUnidades)}</td>
            </tr>`;
        });
        html += '</tbody></table>';
        wrap.innerHTML = html;

        // Click para desglose por vendedor
        wrap.querySelectorAll('tr[data-id]').forEach(tr =>
            tr.addEventListener('click', () => mostrarDesgloseVendedor(tr.dataset.id)));

        const totalU = list.reduce((s, p) => s + p.totalUnidades, 0);
        resumen.textContent = `${list.length} producto(s) · ${totalU.toLocaleString('es-VE')} unidades totales`;
    }

    function mostrarDesgloseVendedor(prodId) {
        const p = _invData.find(x => x.id === prodId);
        if (!p) return;
        const desglose = _invPorVendedor[prodId] || {};
        document.getElementById('admDesgloseOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'admDesgloseOverlay';
        ov.className = 'fixed inset-0 z-[9998] bg-black/50 flex items-center justify-center p-4';
        const filas = _admConfig.inventarioVendedores.map(uid => {
            const u = _usersCache.find(x => x.id === uid);
            const cant = desglose[uid] || 0;
            return `<div class="flex justify-between items-center py-2 border-b border-gray-100">
                <span class="text-sm text-gray-700">${u ? escHTML(nombreVendedor(u)) : escHTML(uid)}</span>
                <span class="text-sm font-bold text-gray-900">${escHTML(formatUnidadMayor(p, cant))} <span class="text-[10px] text-gray-400">(${escHTML(cant)} und)</span></span>
            </div>`;
        }).join('');
        ov.innerHTML = `
            <div class="bg-white w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
                <div class="bg-blue-600 text-white px-4 py-3">
                    <div class="font-bold text-sm">${escHTML(p.presentacion || 'Producto')}</div>
                    <div class="text-xs opacity-80">${escHTML(p.marca || '')}</div>
                </div>
                <div class="p-4">
                    <p class="text-xs font-bold text-gray-500 uppercase mb-2">Desglose por vendedor</p>
                    ${filas}
                    <div class="flex justify-between items-center pt-2 mt-1">
                        <span class="text-sm font-black text-gray-800">TOTAL</span>
                        <span class="text-base font-black text-blue-700">${escHTML(formatUnidadMayor(p, p.totalUnidades))}</span>
                    </div>
                </div>
                <div class="p-3 border-t"><button id="desgCerrar" class="w-full py-2 bg-gray-100 text-gray-600 rounded font-bold text-sm">Cerrar</button></div>
            </div>`;
        document.body.appendChild(ov);
        ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
        document.getElementById('desgCerrar').addEventListener('click', () => ov.remove());
    }

    async function exportarInventarioExcel() {
        if (!_invData.length) { _showModal('Aviso', 'No hay datos para exportar.'); return; }
        if (!(await window.asegurarLibreria('xlsx'))) return;
        const list = getInvFiltered();
        const rows = [['Rubro', 'Segmento', 'Marca', 'Producto', 'Existencia (mayor)', 'Total Unidades',
            ..._admConfig.inventarioVendedores.map(uid => {
                const u = _usersCache.find(x => x.id === uid); return u ? nombreVendedor(u) : uid;
            })]];
        list.forEach(p => {
            const desg = _invPorVendedor[p.id] || {};
            rows.push([
                p.rubro || '', p.segmento || '', p.marca || '', p.presentacion || '',
                formatUnidadMayor(p, p.totalUnidades), p.totalUnidades,
                ..._admConfig.inventarioVendedores.map(uid => desg[uid] || 0)
            ]);
        });
        try {
            const ws = XLSX.utils.aoa_to_sheet(rows);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Inventario');
            const fecha = new Date();
            const fname = `Inventario_Consolidado_${fecha.getFullYear()}-${String(fecha.getMonth()+1).padStart(2,'0')}-${String(fecha.getDate()).padStart(2,'0')}.xlsx`;
            XLSX.writeFile(wb, fname);
        } catch (e) {
            console.error('Error exportando:', e);
            _showModal('Error', 'No se pudo generar el Excel.');
        }
    }

    // ════════════════════════════════════════════════════════
    // 2. ANALISTA DE DATOS DE VENTAS
    // ════════════════════════════════════════════════════════
    let _anaData = [];  // productos con salida agregada
    let _anaGrafico = 'porDia';
    let _anaLabel = '';

    function mesActualISO() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    }

    async function showAnalistaDatos() {
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-3 pt-6 w-full max-w-3xl mx-auto">
                <div class="bg-white rounded-xl shadow-lg overflow-hidden p-3 sm:p-4">
                    ${cabeceraCard('Analista de Datos de Ventas', 'Productos con más salida en el periodo', 'anaBack')}

                    <!-- Vendedores -->
                    <div class="bg-gray-50 border border-gray-200 rounded-lg p-3 mb-2">
                        <div class="flex items-center justify-between mb-2">
                            <span class="text-[11px] font-semibold text-gray-600 uppercase tracking-wide">Vendedores a analizar (máx. 3)</span>
                            <button id="anaVendConfig" class="text-xs font-semibold hover:underline" style="color:${AZUL}">Configurar</button>
                        </div>
                        <div id="anaVendList" class="flex flex-wrap gap-1.5"></div>
                    </div>

                    <!-- Controles -->
                    <div class="bg-gray-50 border border-gray-200 rounded-lg p-3 mb-3 space-y-2">
                        <div>
                            <label class="block text-[10px] font-bold text-green-800 uppercase mb-1">Periodo a analizar</label>
                            <select id="anaPeriodo" class="w-full text-xs border border-green-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-green-400 outline-none mb-1.5">
                                <option value="dia">Día específico</option>
                                <option value="semana">Semana específica</option>
                                <option value="semanaAnterior">Semana anterior (lun-dom)</option>
                                <option value="mes" selected>Mes específico</option>
                                <option value="mesAnterior">Mes anterior</option>
                                <option value="anioCurso">Año en curso</option>
                                <option value="anioEspecifico">Año específico</option>
                            </select>
                            <div id="anaPeriodoControl"></div>
                        </div>
                        <div class="flex gap-2">
                            <button id="anaRun" class="flex-1 py-2 text-white font-semibold rounded-md text-sm shadow hover:opacity-90 transition" style="background:#16305C">Analizar Ventas</button>
                            <button id="anaRefresh" title="Actualizar datos (recargar de Firebase)" class="px-3 py-2 bg-gray-100 text-gray-600 rounded text-sm hover:bg-gray-200 transition font-bold flex items-center gap-1">🔄</button>
                        </div>
                        <p id="anaCacheInfo" class="text-[10px] text-gray-400 text-center"></p>
                    </div>

                    <!-- Filtros -->
                    <div class="grid grid-cols-3 gap-2 mb-2">
                        <select id="anaFRubro" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-green-400 outline-none"><option value="">Rubro</option></select>
                        <select id="anaFSeg" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-green-400 outline-none"><option value="">Segmento</option></select>
                        <select id="anaFMarca" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-green-400 outline-none"><option value="">Marca</option></select>
                    </div>
                    <div class="flex items-center justify-between mb-2">
                        <button id="anaExcluir" class="text-xs text-red-600 font-bold hover:underline flex items-center gap-1">🚫 Excluidos (<span id="anaExcCount">0</span>)</button>
                        <select id="anaOrden" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-green-400 outline-none">
                            <option value="salidaDesc">Más salida ↓</option>
                            <option value="salidaAsc">Menos salida ↑</option>
                            <option value="inv">Orden inventario</option>
                        </select>
                    </div>

                    <div id="anaLoading" class="text-center py-10 text-gray-400 text-sm">Selecciona vendedores y un periodo, luego «Analizar Ventas».</div>
                    <div id="anaChart" class="hidden mb-3"></div>
                    <div id="anaTableWrap" class="hidden overflow-x-auto max-h-[45vh] overflow-y-auto rounded border border-gray-200"></div>
                    <div id="anaResumen" class="hidden text-xs text-gray-500 mt-2 text-center"></div>
                </div>
            </div>`;

        document.getElementById('anaBack').addEventListener('click', window.showAdministracionMenu);
        document.getElementById('anaVendConfig').addEventListener('click', abrirSelectorVendedoresAna);
        document.getElementById('anaRun').addEventListener('click', () => ejecutarAnalisis(false));
        document.getElementById('anaRefresh').addEventListener('click', () => {
            limpiarTodoElCache();
            ejecutarAnalisis(true);
        });
        document.getElementById('anaExcluir').addEventListener('click', abrirSelectorExcluidos);
        ['anaFRubro','anaFSeg'].forEach(id =>
            document.getElementById(id).addEventListener('change', () => {
                poblarFiltrosCascada(_anaData, { rubro: 'anaFRubro', segmento: 'anaFSeg', marca: 'anaFMarca' });
                renderAnaTabla();
            }));
        ['anaFMarca','anaOrden'].forEach(id =>
            document.getElementById(id).addEventListener('change', renderAnaTabla));
        document.getElementById('anaPeriodo').addEventListener('change', renderPeriodoControl);

        renderVendChipsAna();
        actualizarContadorExcluidos();
        renderPeriodoControl();
    }

    // Renderiza el control secundario según el tipo de periodo elegido
    function renderPeriodoControl() {
        const tipo = document.getElementById('anaPeriodo').value;
        const cont = document.getElementById('anaPeriodoControl');
        if (!cont) return;
        const cls = 'w-full text-xs border border-green-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-green-400 outline-none';
        const hoy = new Date();
        const anioActual = hoy.getFullYear();

        if (tipo === 'dia') {
            cont.innerHTML = `<input type="date" id="anaFecha" value="${hoyISO()}" class="${cls}">`;
        } else if (tipo === 'semana') {
            cont.innerHTML = `<input type="week" id="anaSemana" class="${cls}">`;
        } else if (tipo === 'mes') {
            cont.innerHTML = `<input type="month" id="anaMes" value="${mesActualISO()}" class="${cls}">`;
        } else if (tipo === 'anioEspecifico') {
            let opts = '';
            for (let y = anioActual; y >= anioActual - 6; y--) opts += `<option value="${y}">${y}</option>`;
            cont.innerHTML = `<select id="anaAnio" class="${cls}">${opts}</select>`;
        } else {
            // semanaAnterior, mesAnterior, anioCurso: no requieren control extra
            cont.innerHTML = '';
        }
    }

    function renderVendChipsAna() {
        const cont = document.getElementById('anaVendList');
        if (!cont) return;
        const sel = _admConfig.analistaVendedores;
        if (!sel.length) {
            cont.innerHTML = '<span class="text-xs text-gray-400 italic">Ninguno seleccionado — toca Configurar</span>';
            return;
        }
        cont.innerHTML = sel.map(uid => {
            const u = _usersCache.find(x => x.id === uid);
            return `<span class="text-xs bg-green-600 text-white px-2 py-1 rounded-full font-medium">${u ? escHTML(nombreVendedor(u)) : escHTML(uid)}</span>`;
        }).join('');
    }

    function abrirSelectorVendedoresAna() {
        const sel = new Set(_admConfig.analistaVendedores);
        document.getElementById('admVendAnaOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'admVendAnaOverlay';
        ov.className = 'fixed inset-0 z-[9998] bg-black/50 flex items-center justify-center p-4';
        ov.innerHTML = `
            <div class="bg-white w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
                <div class="bg-green-600 text-white px-4 py-3 font-bold">Vendedores a analizar (máx. 3)</div>
                <div class="p-3 max-h-[60vh] overflow-y-auto space-y-1">
                    ${_usersCache.map(u => `
                        <label class="flex items-center gap-2 p-2 rounded hover:bg-gray-50 cursor-pointer border border-gray-100">
                            <input type="checkbox" class="vendA-cb w-4 h-4" value="${escHTML(u.id)}" ${sel.has(u.id) ? 'checked' : ''}>
                            <span class="text-sm text-gray-800">${escHTML(nombreVendedor(u))}</span>
                        </label>`).join('')}
                </div>
                <div class="p-3 border-t flex gap-2">
                    <button id="vendACancel" class="flex-1 py-2 bg-gray-100 text-gray-600 rounded font-bold text-sm">Cancelar</button>
                    <button id="vendASave" class="flex-1 py-2 bg-green-600 text-white rounded font-bold text-sm">Guardar</button>
                </div>
                <p id="vendAMsg" class="text-center text-xs text-red-500 pb-2 h-4"></p>
            </div>`;
        document.body.appendChild(ov);

        ov.querySelectorAll('.vendA-cb').forEach(cb => cb.addEventListener('change', () => {
            const checked = ov.querySelectorAll('.vendA-cb:checked');
            if (checked.length > 3) { cb.checked = false; document.getElementById('vendAMsg').textContent = 'Máximo 3 vendedores.'; }
            else document.getElementById('vendAMsg').textContent = '';
        }));
        document.getElementById('vendACancel').addEventListener('click', () => ov.remove());
        document.getElementById('vendASave').addEventListener('click', async () => {
            _admConfig.analistaVendedores = Array.from(ov.querySelectorAll('.vendA-cb:checked')).map(c => c.value);
            await saveConfig();
            ov.remove();
            renderVendChipsAna();
        });
    }

    function actualizarContadorExcluidos() {
        const el = document.getElementById('anaExcCount');
        if (el) el.textContent = _admConfig.analistaExcluidos.length;
    }

    // Guardamos por producto: unidades, monto y desglose por día (para gráficos).
    // _anaData tendrá: { id, ...master, unidades, monto, porDia: { 'YYYY-MM-DD': unidades } }
    // Calcula el rango de fechas [inicio, fin] (inclusive) y metadatos según el periodo elegido.
    function calcularRangoPeriodo() {
        const tipo = document.getElementById('anaPeriodo').value;
        const hoy = new Date();
        const y = hoy.getFullYear(), mo = hoy.getMonth();
        const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

        if (tipo === 'dia') {
            const val = document.getElementById('anaFecha')?.value;
            if (!val) return null;
            return { inicio: val, fin: val, label: `Día ${val.split('-').reverse().join('/')}`, grafico: 'ninguno' };
        }
        if (tipo === 'semana') {
            const val = document.getElementById('anaSemana')?.value; // formato YYYY-Www
            if (!val) return null;
            const [yy, ww] = val.split('-W').map(Number);
            // ISO week: el jueves de la semana 1 define el año
            const simple = new Date(yy, 0, 1 + (ww - 1) * 7);
            const dow = simple.getDay();
            const lunes = new Date(simple);
            lunes.setDate(simple.getDate() - ((dow + 6) % 7)); // retroceder al lunes
            const domingo = new Date(lunes); domingo.setDate(lunes.getDate() + 6);
            return { inicio: iso(lunes), fin: iso(domingo), label: `Semana ${ww}/${yy}`, grafico: 'porDia' };
        }
        if (tipo === 'semanaAnterior') {
            const dow = hoy.getDay();
            const lunesEsta = new Date(hoy); lunesEsta.setDate(hoy.getDate() - ((dow + 6) % 7));
            const lunesAnt = new Date(lunesEsta); lunesAnt.setDate(lunesEsta.getDate() - 7);
            const domAnt = new Date(lunesAnt); domAnt.setDate(lunesAnt.getDate() + 6);
            return { inicio: iso(lunesAnt), fin: iso(domAnt), label: 'Semana anterior', grafico: 'porDia' };
        }
        if (tipo === 'mes') {
            const val = document.getElementById('anaMes')?.value; // YYYY-MM
            if (!val) return null;
            const [yy, mm] = val.split('-').map(Number);
            const ini = new Date(yy, mm - 1, 1), fin = new Date(yy, mm, 0);
            return { inicio: iso(ini), fin: iso(fin), label: val, grafico: 'porDia' };
        }
        if (tipo === 'mesAnterior') {
            const ini = new Date(y, mo - 1, 1), fin = new Date(y, mo, 0);
            return { inicio: iso(ini), fin: iso(fin), label: 'Mes anterior', grafico: 'porDia' };
        }
        if (tipo === 'anioCurso') {
            return { inicio: `${y}-01-01`, fin: iso(hoy), label: `Año ${y} (en curso)`, grafico: 'porMes' };
        }
        if (tipo === 'anioEspecifico') {
            const yy = Number(document.getElementById('anaAnio')?.value || y);
            return { inicio: `${yy}-01-01`, fin: `${yy}-12-31`, label: `Año ${yy}`, grafico: 'porMes' };
        }
        return null;
    }

    // Lista de meses ISO (YYYY-MM) que cubre un rango de fechas
    function mesesEnRango(inicioISO, finISO) {
        const [yi, mi] = inicioISO.split('-').map(Number);
        const [yf, mf] = finISO.split('-').map(Number);
        const meses = [];
        let y = yi, m = mi;
        while (y < yf || (y === yf && m <= mf)) {
            meses.push(`${y}-${String(m).padStart(2, '0')}`);
            m++; if (m > 12) { m = 1; y++; }
        }
        return meses;
    }

    async function ejecutarAnalisis(forzarRecarga) {
        const rango = calcularRangoPeriodo();
        if (!rango) { _showModal('Aviso', 'Selecciona un periodo válido.'); return; }
        const vendedores = _admConfig.analistaVendedores;
        if (!vendedores.length) { _showModal('Aviso', 'Selecciona al menos un vendedor (botón Configurar).'); return; }

        const loading = document.getElementById('anaLoading');
        const wrap = document.getElementById('anaTableWrap');
        const chart = document.getElementById('anaChart');
        const cacheInfo = document.getElementById('anaCacheInfo');
        loading.classList.remove('hidden');
        loading.innerHTML = '<svg class="animate-spin h-6 w-6 mx-auto mb-2 text-green-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path></svg>Analizando ventas...';
        wrap.classList.add('hidden');
        chart.classList.add('hidden');

        _anaGrafico = rango.grafico;   // 'porDia' | 'porMes' | 'ninguno'
        _anaLabel = rango.label;

        const mesActual = mesActualISO();
        const meses = mesesEnRango(rango.inicio, rango.fin);

        // salida[id] = { unidades, monto, porDia: {dia: u}, porMes: {mes: u} }
        const salida = {};
        let lecturasFirebase = 0, desdeCache = 0;

        const dentroRango = (diaISO) => diaISO >= rango.inicio && diaISO <= rango.fin;
        const acumular = (id, unidades, monto, diaISO) => {
            if (!salida[id]) salida[id] = { unidades: 0, monto: 0, porDia: {}, porMes: {} };
            salida[id].unidades += unidades;
            salida[id].monto += monto;
            if (diaISO) {
                salida[id].porDia[diaISO] = (salida[id].porDia[diaISO] || 0) + unidades;
                const mesISO = diaISO.slice(0, 7);
                salida[id].porMes[mesISO] = (salida[id].porMes[mesISO] || 0) + unidades;
            }
        };

        try {
            for (const uid of vendedores) {
                // Procesamos mes por mes: usamos caché para meses cerrados
                for (const mes of meses) {
                    const esMesActual = (mes === mesActual);
                    const cache = forzarRecarga ? null : leerCacheMes(uid, mes);

                    if (cache && !esMesActual) {
                        // El caché guarda por día; filtramos por el rango exacto
                        Object.entries(cache.productos || {}).forEach(([id, d]) => {
                            Object.entries(d.porDia || {}).forEach(([dia, u]) => {
                                if (dentroRango(dia)) {
                                    // Reconstruir monto proporcional no es exacto; guardamos monto aparte
                                    acumular(id, u, 0, dia);
                                }
                            });
                            // Monto: solo si el mes entero está dentro del rango
                            const mesInicio = `${mes}-01`;
                            const [yy, mm] = mes.split('-').map(Number);
                            const mesFin = `${mes}-${String(new Date(yy, mm, 0).getDate()).padStart(2, '0')}`;
                            if (mesInicio >= rango.inicio && mesFin <= rango.fin && salida[id]) {
                                salida[id].monto += d.monto || 0;
                            }
                        });
                        desdeCache++;
                        continue;
                    }

                    // Leer de Firebase
                    const [year, month] = mes.split('-').map(Number);
                    // Solo los cierres del mes consultado, con 3 días de margen a cada
                    // lado por si un cierre contiene ventas de la jornada anterior.
                    const iniMes = new Date(year, month - 1, 1 - 3);
                    const finMes = new Date(year, month, 1 + 3);
                    const ventasSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${uid}/ventas`));
                    const cierresSnap = await _getDocs(_query(
                        _collection(_db, `artifacts/${_appId}/users/${uid}/cierres`),
                        _where('fecha', '>=', iniMes), _where('fecha', '<=', finMes)));
                    lecturasFirebase += ventasSnap.size + cierresSnap.size;

                    const cacheProd = {};

                    const procesarVenta = (v) => {
                        const f = v.fecha?.toDate ? v.fecha.toDate() : new Date(v.fecha);
                        if (!f || f.getFullYear() !== year || (f.getMonth() + 1) !== month) return;
                        const diaISO = `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
                        (v.productos || []).forEach(p => {
                            if (!p.id) return;
                            const m = _masterCache[p.id] || {};
                            const uCj = m.unidadesPorCaja || 1, uPaq = m.unidadesPorPaquete || 1;
                            const cv = p.cantidadVendida || {};
                            const unidades = (cv.cj || 0) * uCj + (cv.paq || 0) * uPaq + (cv.und || 0);
                            const monto = (p.precios?.cj || 0) * (cv.cj || 0) + (p.precios?.paq || 0) * (cv.paq || 0) + (p.precios?.und || 0) * (cv.und || 0);

                            // Guardar en caché del mes (todos los días del mes, para reuso futuro)
                            if (diaISO < hoyISO()) {
                                if (!cacheProd[p.id]) cacheProd[p.id] = { unidades: 0, monto: 0, porDia: {} };
                                cacheProd[p.id].unidades += unidades;
                                cacheProd[p.id].monto += monto;
                                cacheProd[p.id].porDia[diaISO] = (cacheProd[p.id].porDia[diaISO] || 0) + unidades;
                            }
                            // Acumular al resultado solo si cae dentro del rango consultado
                            if (dentroRango(diaISO)) acumular(p.id, unidades, monto, diaISO);
                        });
                    };

                    ventasSnap.docs.forEach(d => procesarVenta(d.data()));
                    cierresSnap.docs.forEach(dc => (dc.data().ventas || []).forEach(procesarVenta));

                    guardarCacheMes(uid, mes, { productos: cacheProd, cachedAt: hoyISO() });
                }
            }

            _anaData = Object.keys(salida)
                .filter(id => !_admConfig.analistaExcluidos.includes(id))
                .map(id => {
                    const m = _masterCache[id] || {};
                    return { id, ...m, unidades: salida[id].unidades, monto: salida[id].monto, porDia: salida[id].porDia, porMes: salida[id].porMes };
                })
                .filter(p => p.presentacion || p.marca);

            if (cacheInfo) {
                const partes = [`Periodo: ${rango.label}`];
                if (desdeCache > 0) partes.push(`${desdeCache} desde caché`);
                if (lecturasFirebase > 0) partes.push(`${lecturasFirebase} lectura(s) Firebase`);
                cacheInfo.textContent = partes.join(' · ');
            }

            poblarFiltrosAna();
            renderAnaTabla();
        } catch (e) {
            console.error('Error analizando ventas:', e);
            loading.textContent = 'Error al analizar las ventas.';
        }
    }

    function poblarFiltrosAna() {
        poblarFiltrosCascada(_anaData, { rubro: 'anaFRubro', segmento: 'anaFSeg', marca: 'anaFMarca' });
    }

    function getAnaFiltered() {
        const fR = document.getElementById('anaFRubro')?.value || '';
        const fS = document.getElementById('anaFSeg')?.value || '';
        const fM = document.getElementById('anaFMarca')?.value || '';
        const orden = document.getElementById('anaOrden')?.value || 'salidaDesc';

        let list = _anaData.filter(p =>
            (!fR || p.rubro === fR) && (!fS || p.segmento === fS) && (!fM || p.marca === fM));

        if (orden === 'salidaDesc') list = [...list].sort((a, b) => b.unidades - a.unidades);
        else if (orden === 'salidaAsc') list = [...list].sort((a, b) => a.unidades - b.unidades);
        else list = [...list].sort(_sortFn);

        return list;
    }

    function renderAnaTabla() {
        const wrap = document.getElementById('anaTableWrap');
        const loading = document.getElementById('anaLoading');
        const chart = document.getElementById('anaChart');
        const resumen = document.getElementById('anaResumen');
        if (!wrap) return;

        const list = getAnaFiltered();
        loading.classList.add('hidden');
        wrap.classList.remove('hidden');
        resumen.classList.remove('hidden');

        if (!list.length) {
            wrap.innerHTML = '<p class="text-center text-gray-400 py-6 text-sm">Sin ventas para estos filtros en el mes seleccionado.</p>';
            chart.classList.add('hidden');
            resumen.textContent = '';
            return;
        }

        // Gráficos: Top productos + ventas por día del mes
        renderGraficos(list);
        chart.classList.remove('hidden');

        let html = `<table class="min-w-full text-sm">
            <thead class="bg-gray-200 sticky top-0"><tr class="text-xs uppercase text-gray-600">
                <th class="py-2 px-2 text-left">#</th>
                <th class="py-2 px-2 text-left">Producto</th>
                <th class="py-2 px-2 text-center">Salida</th>
                <th class="py-2 px-2 text-right">Monto $</th>
            </tr></thead><tbody>`;

        const maxU = Math.max(...list.map(p => p.unidades), 1);
        list.forEach((p, i) => {
            const pct = (p.unidades / maxU) * 100;
            const mayor = formatUnidadMayor(p, p.unidades);
            html += `<tr class="border-b border-gray-100 hover:bg-green-50 cursor-pointer" data-id="${escHTML(p.id)}">
                <td class="py-2 px-2 text-gray-400 font-bold text-xs">${escHTML(i + 1)}</td>
                <td class="py-2 px-2">
                    <div class="font-medium text-gray-800 text-xs leading-tight">${escHTML(p.presentacion || 'Producto')}</div>
                    <div class="text-[10px] text-gray-400">${escHTML(p.marca || '')}${p.segmento ? escHTML(' · ' + p.segmento) : ''}</div>
                    <div class="w-full bg-gray-100 rounded-full h-1 mt-1"><div class="bg-green-500 h-1 rounded-full" style="width:${pct}%"></div></div>
                </td>
                <td class="py-2 px-2 text-center font-bold text-green-700">${escHTML(mayor)}<div class="text-[9px] text-gray-400 font-normal">${escHTML(p.unidades.toLocaleString('es-VE'))} und</div></td>
                <td class="py-2 px-2 text-right text-gray-600 text-xs">$${p.monto.toFixed(2)}</td>
            </tr>`;
        });
        html += '</tbody></table>';
        wrap.innerHTML = html;

        // Click en producto → distribución por día
        wrap.querySelectorAll('tr[data-id]').forEach(tr =>
            tr.addEventListener('click', () => mostrarVentasPorDiaProducto(tr.dataset.id)));

        const totalU = list.reduce((s, p) => s + p.unidades, 0);
        const totalM = list.reduce((s, p) => s + p.monto, 0);
        resumen.textContent = `${list.length} producto(s) · ${totalU.toLocaleString('es-VE')} und vendidas · $${totalM.toFixed(2)}`;
    }

    function renderGraficos(list) {
        const chart = document.getElementById('anaChart');
        if (!chart) return;

        // 1) Top 10 productos por salida (siempre)
        const top = list.slice(0, 10);
        const maxTop = Math.max(...top.map(p => p.unidades), 1);
        const topHtml = top.map((p, i) => {
            const pct = (p.unidades / maxTop) * 100;
            const nombre = (p.presentacion || 'Producto').length > 22 ? (p.presentacion || '').slice(0, 22) + '…' : (p.presentacion || 'Producto');
            return `<div class="flex items-center gap-2">
                <span class="text-[10px] text-gray-400 w-4 text-right">${i + 1}</span>
                <div class="flex-1 min-w-0">
                    <div class="flex justify-between items-center mb-0.5">
                        <span class="text-[10px] text-gray-700 truncate">${escHTML(nombre)}</span>
                        <span class="text-[10px] font-bold text-green-700 shrink-0 ml-1">${escHTML(formatUnidadMayor(p, p.unidades))}</span>
                    </div>
                    <div class="w-full bg-gray-200 rounded-full h-2"><div class="bg-green-500 h-2 rounded-full transition-all" style="width:${pct}%"></div></div>
                </div>
            </div>`;
        }).join('');

        // 2) Gráfico temporal según el periodo: por día, por mes, o ninguno
        let temporalHtml = '';
        const MESES = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];

        if (_anaGrafico === 'porDia') {
            const porDia = {};
            list.forEach(p => Object.entries(p.porDia || {}).forEach(([dia, u]) => {
                porDia[dia] = (porDia[dia] || 0) + u;
            }));
            // Solo días con ventas (no rellenamos días vacíos)
            const dias = Object.keys(porDia).sort();
            if (dias.length) {
                const maxDia = Math.max(...Object.values(porDia), 1);
                const diaMax = dias.reduce((a, b) => (porDia[b] > (porDia[a] || 0) ? b : a), dias[0]);
                temporalHtml = `
                <div class="bg-gray-50 border border-gray-200 rounded-lg p-3 mt-2">
                    <p class="text-[10px] font-bold text-gray-500 uppercase mb-2">Ventas por día (unidades) · pico: ${escHTML(diaMax.split('-')[2])}/${escHTML(diaMax.split('-')[1])}</p>
                    <div class="flex items-end gap-0.5 h-24 overflow-x-auto">
                        ${dias.map(dia => {
                            const h = (porDia[dia] / maxDia) * 100;
                            const [yy, mm, dd] = dia.split('-');
                            const esPico = dia === diaMax;
                            return `<div class="flex flex-col items-center justify-end h-full" style="min-width:14px;flex:1">
                                <div class="w-full ${esPico ? 'bg-green-600' : 'bg-green-400'} rounded-t transition-all hover:bg-green-700" style="height:${h}%" title="${escHTML(dd)}/${escHTML(mm)}: ${escHTML(porDia[dia].toLocaleString('es-VE'))} und"></div>
                                <span class="text-[7px] text-gray-400 mt-0.5">${escHTML(dd)}</span>
                            </div>`;
                        }).join('')}
                    </div>
                </div>`;
            }
        } else if (_anaGrafico === 'porMes') {
            const porMes = {};
            list.forEach(p => Object.entries(p.porMes || {}).forEach(([mes, u]) => {
                porMes[mes] = (porMes[mes] || 0) + u;
            }));
            const meses = Object.keys(porMes).sort();
            if (meses.length) {
                const maxMes = Math.max(...Object.values(porMes), 1);
                const mesMax = meses.reduce((a, b) => (porMes[b] > (porMes[a] || 0) ? b : a), meses[0]);
                temporalHtml = `
                <div class="bg-gray-50 border border-gray-200 rounded-lg p-3 mt-2">
                    <p class="text-[10px] font-bold text-gray-500 uppercase mb-2">Ventas por mes (unidades) · pico: ${MESES[Number(mesMax.split('-')[1]) - 1]}</p>
                    <div class="flex items-end gap-1 h-28">
                        ${meses.map(mes => {
                            const h = (porMes[mes] / maxMes) * 100;
                            const mNum = Number(mes.split('-')[1]);
                            const esPico = mes === mesMax;
                            return `<div class="flex-1 flex flex-col items-center justify-end h-full">
                                <span class="text-[8px] font-bold text-green-700 mb-0.5">${porMes[mes] >= 1000 ? (porMes[mes]/1000).toFixed(1)+'k' : escHTML(porMes[mes])}</span>
                                <div class="w-full ${esPico ? 'bg-green-600' : 'bg-green-400'} rounded-t transition-all hover:bg-green-700" style="height:${h}%" title="${MESES[mNum-1]}: ${escHTML(porMes[mes].toLocaleString('es-VE'))} und"></div>
                                <span class="text-[8px] text-gray-400 mt-0.5">${MESES[mNum-1]}</span>
                            </div>`;
                        }).join('')}
                    </div>
                </div>`;
            }
        }
        // _anaGrafico === 'ninguno' (día específico): sin gráfico temporal

        chart.innerHTML = `
            <div class="bg-gray-50 border border-gray-200 rounded-lg p-3">
                <p class="text-[10px] font-bold text-gray-500 uppercase mb-2">Top ${top.length} — Más salida${_anaLabel ? escHTML(' · ' + _anaLabel) : ''}</p>
                <div class="space-y-1.5">${topHtml}</div>
            </div>
            ${temporalHtml}`;
    }


    function mostrarVentasPorDiaProducto(prodId) {
        const p = _anaData.find(x => x.id === prodId);
        if (!p || !p.porDia) return;
        const dias = Object.keys(p.porDia).sort();
        if (!dias.length) return;
        const maxDia = Math.max(...Object.values(p.porDia), 1);
        const diaMax = dias.reduce((a, b) => (p.porDia[b] > (p.porDia[a] || 0) ? b : a), dias[0]);

        document.getElementById('admDiaProdOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'admDiaProdOverlay';
        ov.className = 'fixed inset-0 z-[9998] bg-black/50 flex items-center justify-center p-4';
        ov.innerHTML = `
            <div class="bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden">
                <div class="bg-green-600 text-white px-4 py-3">
                    <div class="font-bold text-sm">${escHTML(p.presentacion || 'Producto')}</div>
                    <div class="text-xs opacity-80">${escHTML(p.marca || '')} · salida por día</div>
                </div>
                <div class="p-4">
                    <p class="text-[10px] text-gray-500 mb-2">Día con más salida: <span class="font-bold text-green-700">${escHTML(diaMax.split('-')[2])}</span> (${escHTML(formatUnidadMayor(p, p.porDia[diaMax]))})</p>
                    <div class="flex items-end gap-0.5 h-32">
                        ${dias.map(dia => {
                            const h = (p.porDia[dia] / maxDia) * 100;
                            const d = dia.split('-')[2];
                            const esPico = dia === diaMax;
                            return `<div class="flex-1 flex flex-col items-center justify-end h-full">
                                <div class="w-full ${esPico ? 'bg-green-600' : 'bg-green-400'} rounded-t hover:bg-green-700" style="height:${h}%" title="Día ${escHTML(d)}: ${escHTML(formatUnidadMayor(p, p.porDia[dia]))}"></div>
                                <span class="text-[7px] text-gray-400 mt-0.5">${escHTML(d)}</span>
                            </div>`;
                        }).join('')}
                    </div>
                </div>
                <div class="p-3 border-t"><button id="diaProdCerrar" class="w-full py-2 bg-gray-100 text-gray-600 rounded font-bold text-sm">Cerrar</button></div>
            </div>`;
        document.body.appendChild(ov);
        ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
        document.getElementById('diaProdCerrar').addEventListener('click', () => ov.remove());
    }

    function abrirSelectorExcluidos() {
        const excl = new Set(_admConfig.analistaExcluidos);
        const productos = Object.values(_masterCache).filter(p => p.presentacion || p.marca).sort(_sortFn);
        const rubros = [...new Set(productos.map(p => p.rubro).filter(Boolean))].sort();
        const segs   = [...new Set(productos.map(p => p.segmento).filter(Boolean))].sort();
        const marcas = [...new Set(productos.map(p => p.marca).filter(Boolean))].sort();

        document.getElementById('admExclOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'admExclOverlay';
        ov.className = 'fixed inset-0 z-[9998] bg-black/50 flex items-center justify-center p-4';
        ov.innerHTML = `
            <div class="bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
                <div class="bg-red-600 text-white px-4 py-3 shrink-0">
                    <div class="font-bold">Productos excluidos del análisis</div>
                    <div class="text-xs opacity-80">Marca los que NO deben contar (dejaron de llegar, etc.)</div>
                </div>
                <div class="p-2 border-b shrink-0 space-y-2">
                    <input type="text" id="exclSearch" placeholder="Buscar producto..." class="w-full text-sm border border-gray-300 rounded p-2 focus:ring-2 focus:ring-red-400 outline-none">
                    <div class="grid grid-cols-3 gap-1.5">
                        <select id="exclFRubro" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-red-400 outline-none"><option value="">Rubro</option>${rubros.map(r => `<option value="${escHTML(r)}">${escHTML(r)}</option>`).join('')}</select>
                        <select id="exclFSeg" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-red-400 outline-none"><option value="">Segmento</option>${segs.map(s => `<option value="${escHTML(s)}">${escHTML(s)}</option>`).join('')}</select>
                        <select id="exclFMarca" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-red-400 outline-none"><option value="">Marca</option>${marcas.map(m => `<option value="${escHTML(m)}">${escHTML(m)}</option>`).join('')}</select>
                    </div>
                </div>
                <div id="exclList" class="p-2 overflow-y-auto flex-1 space-y-1"></div>
                <div class="p-3 border-t flex gap-2 shrink-0">
                    <button id="exclCancel" class="flex-1 py-2 bg-gray-100 text-gray-600 rounded font-bold text-sm">Cancelar</button>
                    <button id="exclSave" class="flex-1 py-2 bg-red-600 text-white rounded font-bold text-sm">Guardar</button>
                </div>
            </div>`;
        document.body.appendChild(ov);

        const renderExcl = () => {
            const term = (document.getElementById('exclSearch').value || '').toLowerCase().trim();
            const fR = document.getElementById('exclFRubro').value;
            const fS = document.getElementById('exclFSeg').value;
            const fM = document.getElementById('exclFMarca').value;
            const list = document.getElementById('exclList');
            const filt = productos.filter(p =>
                (!fR || p.rubro === fR) && (!fS || p.segmento === fS) && (!fM || p.marca === fM) &&
                (!term || (p.presentacion || '').toLowerCase().includes(term) || (p.marca || '').toLowerCase().includes(term)));
            list.innerHTML = filt.map(p => `
                <label class="flex items-center gap-2 p-2 rounded hover:bg-gray-50 cursor-pointer border border-gray-100">
                    <input type="checkbox" class="excl-cb w-4 h-4" value="${escHTML(p.id)}" ${excl.has(p.id) ? 'checked' : ''}>
                    <span class="text-xs text-gray-800 flex-1">${escHTML(p.presentacion || 'Producto')} <span class="text-gray-400">${escHTML(p.marca || '')}</span></span>
                </label>`).join('') || '<p class="text-center text-gray-400 text-xs py-4">Sin resultados.</p>';
            list.querySelectorAll('.excl-cb').forEach(cb => cb.addEventListener('change', () => {
                if (cb.checked) excl.add(cb.value); else excl.delete(cb.value);
            }));
        };
        renderExcl();

        let deb = null;
        document.getElementById('exclSearch').addEventListener('input', () => {
            clearTimeout(deb); deb = setTimeout(renderExcl, 180);
        });
        document.getElementById('exclFMarca').addEventListener('change', renderExcl);
        ['exclFRubro','exclFSeg'].forEach(id =>
            document.getElementById(id).addEventListener('change', () => {
                poblarFiltrosCascada(productos, { rubro: 'exclFRubro', segmento: 'exclFSeg', marca: 'exclFMarca' });
                renderExcl();
            }));
        document.getElementById('exclCancel').addEventListener('click', () => ov.remove());
        document.getElementById('exclSave').addEventListener('click', async () => {
            _admConfig.analistaExcluidos = Array.from(excl);
            await saveConfig();
            ov.remove();
            actualizarContadorExcluidos();
            if (_anaData.length) {
                _anaData = _anaData.filter(p => !_admConfig.analistaExcluidos.includes(p.id));
                renderAnaTabla();
            }
        });
    }


    // ════════════════════════════════════════════════════════
    // 3. ANALISTA DE INVENTARIO
    //    Cruza histórico de ventas (últimos 6 meses) con el inventario
    //    consolidado actual (mismos vendedores del inventario). Alerta:
    //      - Productos que se vendían y ahora están AGOTADOS
    //      - Productos con inventario BAJO (≤ 1 caja/paquete)
    // ════════════════════════════════════════════════════════
    let _invAnaData = { agotados: [], muyBajo: [], bajo: [], porVigilar: [] };

    async function showAnalistaInventario() {
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-3 pt-6 w-full max-w-3xl mx-auto">
                <div class="bg-white rounded-xl shadow-lg overflow-hidden p-3 sm:p-4">
                    ${cabeceraCard('Analista de Inventario', 'Productos que se venden y están agotados o bajos', 'invAnaBack')}

                    <div class="bg-gray-50 border border-gray-200 rounded-lg p-3 mb-3">
                        <p class="text-xs text-amber-800 leading-relaxed">
                            Cruza los productos <b>vendidos en los últimos 6 meses</b> con el inventario consolidado actual
                            (vendedores: <b id="invAnaVends">—</b>). Muestra los que están <b>agotados</b> o con inventario bajo en 3 niveles.
                        </p>
                        <button id="invAnaRun" class="w-full mt-2 py-2 text-white font-semibold rounded-md text-sm shadow hover:opacity-90 transition" style="background:#16305C">Analizar Inventario</button>
                    </div>

                    <!-- Filtros -->
                    <div class="grid grid-cols-3 gap-2 mb-2">
                        <select id="invAnaFRubro" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-amber-400 outline-none"><option value="">Rubro</option></select>
                        <select id="invAnaFSeg" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-amber-400 outline-none"><option value="">Segmento</option></select>
                        <select id="invAnaFMarca" class="text-xs border border-gray-300 rounded p-1.5 bg-white focus:ring-2 focus:ring-amber-400 outline-none"><option value="">Marca</option></select>
                    </div>

                    <div id="invAnaLoading" class="text-center py-10 text-gray-400 text-sm">Toca «Analizar Inventario» para comenzar.</div>
                    <div id="invAnaResult" class="hidden space-y-3"></div>
                </div>
            </div>`;

        document.getElementById('invAnaBack').addEventListener('click', window.showAdministracionMenu);
        document.getElementById('invAnaRun').addEventListener('click', ejecutarAnalisisInventario);
        ['invAnaFRubro','invAnaFSeg'].forEach(id =>
            document.getElementById(id).addEventListener('change', () => {
                const all = [..._invAnaData.agotados, ..._invAnaData.muyBajo, ..._invAnaData.bajo, ..._invAnaData.porVigilar];
                poblarFiltrosCascada(all, { rubro: 'invAnaFRubro', segmento: 'invAnaFSeg', marca: 'invAnaFMarca' });
                renderInvAnaResult();
            }));
        document.getElementById('invAnaFMarca').addEventListener('change', renderInvAnaResult);

        // Mostrar los vendedores configurados (los del inventario consolidado)
        const vends = _admConfig.inventarioVendedores.map(uid => {
            const u = _usersCache.find(x => x.id === uid); return u ? nombreVendedor(u) : uid;
        });
        const el = document.getElementById('invAnaVends');
        if (el) el.textContent = vends.length ? vends.join(', ') : 'ninguno configurado';
    }

    async function ejecutarAnalisisInventario() {
        const vendedores = _admConfig.inventarioVendedores;
        if (!vendedores.length) {
            _showModal('Aviso', 'Primero configura los vendedores en «Inventario Consolidado».');
            return;
        }

        const loading = document.getElementById('invAnaLoading');
        const result = document.getElementById('invAnaResult');
        loading.classList.remove('hidden');
        loading.innerHTML = '<svg class="animate-spin h-6 w-6 mx-auto mb-2 text-amber-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path></svg>Cruzando ventas con inventario...';
        result.classList.add('hidden');

        try {
            // 1) Productos vendidos en los últimos 6 meses (con su total de unidades)
            const hoy = new Date();
            const limite = new Date(hoy.getFullYear(), hoy.getMonth() - 6, 1);
            const vendidos = {}; // id -> unidades vendidas en el periodo

            // Margen de días por si un cierre guarda ventas de la jornada anterior
            const limiteCierres = new Date(limite.getTime() - 3 * 24 * 60 * 60 * 1000);

            for (const uid of vendedores) {
                const ventasSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${uid}/ventas`));
                const cierresSnap = await _getDocs(_query(
                    _collection(_db, `artifacts/${_appId}/users/${uid}/cierres`),
                    _where('fecha', '>=', limiteCierres)));

                const procesar = (v) => {
                    const f = v.fecha?.toDate ? v.fecha.toDate() : new Date(v.fecha);
                    if (!f || f < limite) return;
                    (v.productos || []).forEach(p => {
                        if (!p.id) return;
                        const m = _masterCache[p.id] || {};
                        const uCj = m.unidadesPorCaja || 1, uPaq = m.unidadesPorPaquete || 1;
                        const cv = p.cantidadVendida || {};
                        const u = (cv.cj || 0) * uCj + (cv.paq || 0) * uPaq + (cv.und || 0);
                        vendidos[p.id] = (vendidos[p.id] || 0) + u;
                    });
                };
                ventasSnap.docs.forEach(d => procesar(d.data()));
                cierresSnap.docs.forEach(dc => (dc.data().ventas || []).forEach(procesar));
            }

            // 2) Inventario consolidado actual (mismos vendedores)
            const inv = {}; // id -> unidades en inventario
            const invSnaps = await Promise.all(vendedores.map(uid =>
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${uid}/inventario`))));
            invSnaps.forEach(snap => snap.docs.forEach(d => {
                inv[d.id] = (inv[d.id] || 0) + (d.data().cantidadUnidades || 0);
            }));

            // 3) Cruce: agotados + 3 niveles EXCLUYENTES de inventario bajo (por cajas):
            //    Muy bajo  = existencia < 1 caja
            //    Bajo      = 1 a < 3 cajas
            //    Por vigilar = 3 a < 5 cajas
            const agotados = [], muyBajo = [], bajo = [], porVigilar = [];
            Object.keys(vendidos).forEach(id => {
                const m = _masterCache[id] || {};
                if (!m.presentacion && !m.marca) return;
                const existencia = inv[id] || 0;
                // Tamaño de 1 unidad mayor física (caja, o paquete si no hay caja) en unidades.
                // No depende de ventaPor: la agrupación física es la que manda.
                const uCaja = (m.unidadesPorCaja > 1) ? m.unidadesPorCaja
                            : (m.unidadesPorPaquete > 1) ? m.unidadesPorPaquete : 1;
                const item = { id, ...m, existencia, vendido: vendidos[id] };
                if (existencia <= 0) { agotados.push(item); return; }
                const cajas = existencia / uCaja;
                if (cajas < 1)      muyBajo.push(item);
                else if (cajas < 3) bajo.push(item);
                else if (cajas < 5) porVigilar.push(item);
            });

            // Ordenar cada nivel por más vendidos (más urgente primero)
            [agotados, muyBajo, bajo, porVigilar].forEach(arr => arr.sort((a, b) => b.vendido - a.vendido));

            _invAnaData = { agotados, muyBajo, bajo, porVigilar };
            poblarFiltrosInvAna();
            renderInvAnaResult();
        } catch (e) {
            console.error('Error analizando inventario:', e);
            loading.textContent = 'Error al analizar el inventario.';
        }
    }

    function poblarFiltrosInvAna() {
        const all = [..._invAnaData.agotados, ..._invAnaData.muyBajo, ..._invAnaData.bajo, ..._invAnaData.porVigilar];
        poblarFiltrosCascada(all, { rubro: 'invAnaFRubro', segmento: 'invAnaFSeg', marca: 'invAnaFMarca' });
    }

    function renderInvAnaResult() {
        const result = document.getElementById('invAnaResult');
        const loading = document.getElementById('invAnaLoading');
        if (!result) return;

        const fR = document.getElementById('invAnaFRubro')?.value || '';
        const fS = document.getElementById('invAnaFSeg')?.value || '';
        const fM = document.getElementById('invAnaFMarca')?.value || '';
        const aplica = (arr) => arr.filter(p =>
            (!fR || p.rubro === fR) && (!fS || p.segmento === fS) && (!fM || p.marca === fM));

        const agotados   = aplica(_invAnaData.agotados);
        const muyBajo    = aplica(_invAnaData.muyBajo);
        const bajo       = aplica(_invAnaData.bajo);
        const porVigilar = aplica(_invAnaData.porVigilar);

        loading.classList.add('hidden');
        result.classList.remove('hidden');

        const cardProducto = (p, color) => {
            const mayor = formatUnidadMayor(p, p.existencia);
            return `<div class="flex items-center justify-between py-2 px-2 border-b border-gray-100">
                <div class="min-w-0">
                    <div class="font-medium text-gray-800 text-xs leading-tight truncate">${escHTML(p.presentacion || 'Producto')}</div>
                    <div class="text-[10px] text-gray-400">${escHTML(p.marca || '')}${p.segmento ? escHTML(' · ' + p.segmento) : ''}</div>
                </div>
                <div class="text-right shrink-0 ml-2">
                    <div class="text-xs font-bold ${escHTML(color)}">${escHTML(mayor)}</div>
                    <div class="text-[9px] text-gray-400">vendió ${escHTML(p.vendido.toLocaleString('es-VE'))} und/6m</div>
                </div>
            </div>`;
        };

        // Secciones: cada una con su color, ícono y etiqueta de prioridad
        const seccion = (titulo, items, cfg, vacio) => `
            <div class="border ${escHTML(cfg.border)} rounded-lg overflow-hidden">
                <div class="${escHTML(cfg.headBg)} px-3 py-2 flex items-center justify-between">
                    <span class="text-xs font-bold ${escHTML(cfg.headText)} uppercase tracking-wide">${escHTML(cfg.icon)} ${titulo}</span>
                    <span class="text-xs font-black ${escHTML(cfg.countText)}">${items.length}</span>
                </div>
                <div class="max-h-[26vh] overflow-y-auto">
                    ${items.length ? items.map(p => cardProducto(p, cfg.itemText)).join('') : `<p class="text-center text-gray-400 text-xs py-4">${vacio}</p>`}
                </div>
            </div>`;

        let html = '';
        html += seccion('Agotados que se vendían', agotados, {
            icon: '🔴', border: 'border-red-200', headBg: 'bg-red-100', headText: 'text-red-800',
            countText: 'text-red-700', itemText: 'text-red-600'
        }, 'Ninguno — todo lo que se vende tiene existencia.');

        html += seccion('Muy bajo (menos de 1 caja)', muyBajo, {
            icon: '🟠', border: 'border-orange-200', headBg: 'bg-orange-100', headText: 'text-orange-800',
            countText: 'text-orange-700', itemText: 'text-orange-600'
        }, 'Ninguno en este nivel.');

        html += seccion('Bajo (1 a 3 cajas)', bajo, {
            icon: '🟡', border: 'border-amber-200', headBg: 'bg-amber-100', headText: 'text-amber-800',
            countText: 'text-amber-700', itemText: 'text-amber-700'
        }, 'Ninguno en este nivel.');

        html += seccion('Por vigilar (3 a 5 cajas)', porVigilar, {
            icon: '🔵', border: 'border-blue-200', headBg: 'bg-blue-100', headText: 'text-blue-800',
            countText: 'text-blue-700', itemText: 'text-blue-600'
        }, 'Ninguno en este nivel.');

        result.innerHTML = html;
    }


    // ════════════════════════════════════════════════════════
    // ANALISTA DE CLIENTES
    // ════════════════════════════════════════════════════════
    let _cliVolData = [];   // ranking por volumen
    let _cliPagoData = [];  // calificación de pago
    let _cliModo = 'volumen';
    let _cliVolMedir = 'unidades';
    let _cliVolRango = null;
    let _cliVolFiltrada = [];

    // ── Parseo de fecha CXC (formatos dd/mm/yyyy o yyyy-mm-dd) ──
    function parseFechaCXC(raw) {
        if (!raw) return null;
        const s = raw.toString().trim();
        let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
        if (m) {
            let [_, d, mo, y] = m;
            if (y.length === 2) y = '20' + y;
            return new Date(Number(y), Number(mo) - 1, Number(d));
        }
        m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        const d = new Date(s);
        return isNaN(d.getTime()) ? null : d;
    }

    const UMBRAL_COMPROMISO = 0.80; // se considera "cumplido" si el pendiente es ≤ 20%

    // Rangos de días (ajustados): Excelente ≤8, Buena ≤15, Regular ≤21, Mala >21
    function clasificarPorDias(dias) {
        if (dias <= 8)  return { calif: 'Excelente', califColor: 'green', califIcon: '🟢' };
        if (dias <= 15) return { calif: 'Buena',     califColor: 'blue',  califIcon: '🔵' };
        if (dias <= 21) return { calif: 'Regular',   califColor: 'amber', califIcon: '🟡' };
        return              { calif: 'Mala',      califColor: 'red',   califIcon: '🔴' };
    }

    // ── Calificación de estructura de pago (MODELO CUENTA CORRIENTE) ──
    // El signo del monto en la columna deuda/abonos manda:
    //   monto > 0  → venta/despacho (sube el saldo)
    //   monto < 0  → abono/pago      (baja el saldo, FIFO sobre las ventas)
    // Las letras (F/T/E) se usan solo como referencia secundaria.
    // Retención (R) y consignación (C) NO afectan el saldo de deuda.
    //
    // Produce DOS calificaciones:
    //   1) Compromiso de pago (estado ACTUAL): saldo pendiente hoy vs lo despachado.
    //      La venta más reciente aún activa se evalúa con el umbral del 80%.
    //   2) Tiempo promedio de pago: días que tardó cada venta en cancelarse al 100%
    //      (FIFO). Ventas viejas sin saldar cuentan días hasta HOY (penaliza).
    function calificarPagoCliente(client) {
        const txs = (client.transactions || [])
            .map(t => ({ ...t, fecha: parseFechaCXC(t.date) }))
            .filter(t => t.fecha)
            .sort((a, b) => a.fecha - b.fecha);

        const hoy = new Date();

        // Cola FIFO de ventas (despachos) con su saldo pendiente
        const ventas = [];   // {fecha, monto, pagado, canceladaFecha}
        const ventasCerradas = []; // ventas pagadas 100% con sus días
        let ultimoAbonoFecha = null; // fecha del abono/pago más reciente

        txs.forEach(t => {
            const tipo = (t.type || '').toUpperCase();
            const monto = t.amount || 0;
            // Ignorar retención y consignación (no son deuda/abono real)
            if (tipo === 'R' || tipo === 'C') return;

            if (monto > 0) {
                // Venta / despacho: sube el saldo
                ventas.push({ fecha: t.fecha, monto: monto, pagado: 0, canceladaFecha: null });
            } else if (monto < 0) {
                // Registrar la fecha del abono más reciente
                if (!ultimoAbonoFecha || t.fecha > ultimoAbonoFecha) ultimoAbonoFecha = t.fecha;
                // Abono / pago: baja el saldo, FIFO sobre las ventas más viejas
                let restante = -monto;
                for (const v of ventas) {
                    if (v.canceladaFecha) continue;
                    if (restante <= 0) break;
                    const falta = v.monto - v.pagado;      // lo que falta para el 100%
                    const aplica = Math.min(restante, falta);
                    v.pagado += aplica;
                    restante -= aplica;
                    // Cancelada al 100% (con pequeña tolerancia por redondeo)
                    if (v.pagado >= v.monto - 0.01) {
                        v.canceladaFecha = t.fecha;
                        const dias = Math.max(0, Math.round((t.fecha - v.fecha) / 86400000));
                        ventasCerradas.push({ fecha: v.fecha, monto: v.monto, dias, cancelada: true });
                    }
                }
                // Si sobra abono (pagó de más), se ignora el excedente
            }
        });

        // ── Calificación 2: TIEMPO PROMEDIO DE PAGO ──
        // Ventas cerradas (100%) + ventas activas que ya "vencieron" cuentan días hasta hoy.
        const todasParaPromedio = [...ventasCerradas];
        ventas.forEach(v => {
            if (!v.canceladaFecha) {
                const dias = Math.max(0, Math.round((hoy - v.fecha) / 86400000));
                todasParaPromedio.push({ fecha: v.fecha, monto: v.monto, dias, cancelada: false });
            }
        });

        if (!todasParaPromedio.length) return null;

        const clasif = { excelente: 0, buena: 0, regular: 0, mala: 0 };
        let sumaDias = 0;
        todasParaPromedio.forEach(f => {
            sumaDias += f.dias;
            const cl = clasificarPorDias(f.dias);
            if (cl.calif === 'Excelente') clasif.excelente++;
            else if (cl.calif === 'Buena') clasif.buena++;
            else if (cl.calif === 'Regular') clasif.regular++;
            else clasif.mala++;
        });
        const diasProm = sumaDias / todasParaPromedio.length;
        const califTiempo = clasificarPorDias(diasProm);

        // ── Calificación 1: COMPROMISO DE PAGO (estado actual) ──
        // Saldo pendiente hoy y desde cuándo (la venta activa más antigua no saldada).
        const ventasActivas = ventas.filter(v => !v.canceladaFecha);
        const saldoPendiente = ventasActivas.reduce((s, v) => s + (v.monto - v.pagado), 0);
        const totalVentas = ventas.reduce((s, v) => s + v.monto, 0);

        // % pendiente respecto a lo despachado en el ciclo activo
        const despachadoActivo = ventasActivas.reduce((s, v) => s + v.monto, 0);
        const pendientePct = despachadoActivo > 0 ? (saldoPendiente / despachadoActivo) : 0;

        // Días desde la venta activa más antigua (la que arrastra la deuda)
        let diasCompromiso = 0;
        if (ventasActivas.length) {
            const masVieja = ventasActivas.reduce((a, b) => (a.fecha < b.fecha ? a : b));
            diasCompromiso = Math.max(0, Math.round((hoy - masVieja.fecha) / 86400000));
        }

        // Si el pendiente es ≤ 20%, el compromiso está cumplido (no penaliza).
        // Se usa una pequeña tolerancia para que el 20% EXACTO cuente como cumplido
        // (evita el problema de punto flotante de 1 - 0.80 = 0.1999...).
        const MAX_PENDIENTE = 0.20 + 0.0001;
        let califCompromiso;
        if (saldoPendiente <= 0.01 || pendientePct <= MAX_PENDIENTE) {
            califCompromiso = { calif: 'Al día', califColor: 'green', califIcon: '🟢' };
        } else {
            // Debe más del 20%: califica según cuántos días lleva arrastrando
            califCompromiso = clasificarPorDias(diasCompromiso);
        }

        const totalFacturado = ventas.reduce((s, v) => s + v.monto, 0);

        return {
            // Tiempo promedio de pago (calificación 2)
            calif: califTiempo.calif, califColor: califTiempo.califColor, califIcon: califTiempo.califIcon,
            diasProm, numFacturas: todasParaPromedio.length, clasif, totalFacturado,
            // Compromiso de pago (calificación 1)
            compromiso: {
                calif: califCompromiso.calif, califColor: califCompromiso.califColor, califIcon: califCompromiso.califIcon,
                saldoPendiente, pendientePct, diasCompromiso, despachadoActivo,
                ultimoAbonoFecha,
                diasDesdeUltimoAbono: ultimoAbonoFecha ? Math.max(0, Math.round((hoy - ultimoAbonoFecha) / 86400000)) : null
            },
            pendientePromedio: pendientePct,
            facturas: todasParaPromedio.sort((a, b) => b.fecha - a.fecha)
        };
    }

    // ── Análisis de volumen de compra por cliente ──
    // Lee ventas/cierres de todos los vendedores una vez, agrupa por cliente,
    // filtrando por rango de fechas y por alcance (todo/rubro/segmento/marca/producto).
    async function analizarVolumenClientes(rango, alcance, clienteFiltro) {
        // clienteFiltro (opcional): { id, nombre } → solo ese cliente (ahorra lecturas)
        const dentroRango = (diaISO) => diaISO >= rango.inicio && diaISO <= rango.fin;
        const nFiltroNombre = clienteFiltro ? normNombre(clienteFiltro.nombre) : '';

        const pasaAlcance = (prodId) => {
            if (alcance.tipo === 'todo') return true;
            const m = _masterCache[prodId] || {};
            if (alcance.tipo === 'rubro')    return m.rubro === alcance.valor;
            if (alcance.tipo === 'segmento') return m.segmento === alcance.valor;
            if (alcance.tipo === 'marca')    return m.marca === alcance.valor;
            if (alcance.tipo === 'producto') return prodId === alcance.valor;
            return true;
        };

        // ¿La venta pertenece al cliente filtrado? (por id o por nombre normalizado)
        const esDelCliente = (v) => {
            if (!clienteFiltro) return true;
            if (clienteFiltro.id && v.clienteId === clienteFiltro.id) return true;
            return normNombre(v.clienteNombre) === nFiltroNombre ||
                   normNombre(v.clienteNombre).includes(nFiltroNombre) ||
                   nFiltroNombre.includes(normNombre(v.clienteNombre));
        };

        // clienteId -> { id, nombre, unidades, monto }
        const porCliente = {};
        const todosVendedores = _usersCache.map(u => u.id);

        for (const uid of todosVendedores) {
            // Ventas activas: si hay cliente con id, usar query filtrado (menos lecturas)
            let ventasSnap;
            if (clienteFiltro && clienteFiltro.id) {
                ventasSnap = await _getDocs(_query(
                    _collection(_db, `artifacts/${_appId}/users/${uid}/ventas`),
                    _where('clienteId', '==', clienteFiltro.id)));
            } else {
                ventasSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${uid}/ventas`));
            }
            // Cierres: se leen completos (las ventas están dentro de un array, no se
            // pueden filtrar por query); se filtra por cliente en memoria.
            const cierresSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${uid}/cierres`));

            const procesar = (v) => {
                if (!esDelCliente(v)) return;
                const f = v.fecha?.toDate ? v.fecha.toDate() : new Date(v.fecha);
                if (!f) return;
                const diaISO = `${f.getFullYear()}-${String(f.getMonth()+1).padStart(2,'0')}-${String(f.getDate()).padStart(2,'0')}`;
                if (!dentroRango(diaISO)) return;
                const cid = v.clienteId || ('nombre:' + normNombre(v.clienteNombre));
                const cnombre = v.clienteNombre || 'Sin nombre';
                (v.productos || []).forEach(p => {
                    if (!p.id || !pasaAlcance(p.id)) return;
                    const m = _masterCache[p.id] || {};
                    const uCj = m.unidadesPorCaja || 1, uPaq = m.unidadesPorPaquete || 1;
                    const cv = p.cantidadVendida || {};
                    const unidades = (cv.cj||0)*uCj + (cv.paq||0)*uPaq + (cv.und||0);
                    const monto = (p.precios?.cj||0)*(cv.cj||0) + (p.precios?.paq||0)*(cv.paq||0) + (p.precios?.und||0)*(cv.und||0);
                    if (!porCliente[cid]) porCliente[cid] = { id: cid, nombre: cnombre, unidades: 0, monto: 0, productos: {} };
                    porCliente[cid].unidades += unidades;
                    porCliente[cid].monto += monto;
                    // Desglose por producto (para ver qué compra el cliente)
                    if (!porCliente[cid].productos[p.id]) porCliente[cid].productos[p.id] = { unidades: 0, monto: 0 };
                    porCliente[cid].productos[p.id].unidades += unidades;
                    porCliente[cid].productos[p.id].monto += monto;
                });
            };
            ventasSnap.docs.forEach(d => procesar(d.data()));
            cierresSnap.docs.forEach(dc => (dc.data().ventas || []).forEach(procesar));
        }
        return Object.values(porCliente);
    }



    // ── VISTA PRINCIPAL ──
    async function showAnalistaClientes() {
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-3 pt-6 w-full max-w-3xl mx-auto">
                <div class="bg-white rounded-xl shadow-lg overflow-hidden p-3 sm:p-4">
                    ${cabeceraCard('Analista de Clientes', 'Volumen de compra y estructura de pago', 'cliBack')}

                    <div class="grid grid-cols-2 gap-2 mb-3">
                        <button id="cliModoVol" class="py-2 rounded-md text-xs font-semibold border border-transparent text-white transition" style="background:#16305C">Volumen de compra</button>
                        <button id="cliModoPago" class="py-2 rounded-md text-xs font-semibold border transition bg-white text-gray-600 border-gray-300 hover:border-gray-400">Estructura de pago</button>
                    </div>

                    <div class="bg-gray-50 border border-gray-200 rounded-lg p-3 mb-3 space-y-2">
                        <label class="flex items-center gap-2 cursor-pointer">
                            <input type="checkbox" id="cliADC" class="w-4 h-4 accent-purple-600">
                            <span class="text-xs font-bold text-purple-800">Solo clientes con ADC</span>
                        </label>

                        <!-- Selector de cliente ANTES de analizar (ahorra lecturas) -->
                        <div>
                            <label class="block text-[10px] font-bold text-purple-800 uppercase mb-1">Cliente</label>
                            <input type="text" id="cliPreBuscar" placeholder="Todos los clientes (escribe para elegir uno)" list="cliDatalist" class="w-full text-xs border border-purple-300 rounded p-1.5 bg-white outline-none">
                            <datalist id="cliDatalist"></datalist>
                            <p id="cliPreHint" class="text-[9px] text-gray-400 mt-0.5">Deja vacío para analizar todos. Elige uno para leer solo sus datos.</p>
                        </div>

                        <!-- Controles VOLUMEN -->
                        <div id="cliVolControls" class="space-y-2">
                            <div>
                                <label class="block text-[10px] font-bold text-purple-800 uppercase mb-1">Periodo</label>
                                <select id="cliPeriodo" class="w-full text-xs border border-purple-300 rounded p-1.5 bg-white outline-none mb-1.5">
                                    <option value="dia">Día específico</option>
                                    <option value="semana">Semana específica</option>
                                    <option value="semanaAnterior">Semana anterior</option>
                                    <option value="mes" selected>Mes específico</option>
                                    <option value="mesAnterior">Mes anterior</option>
                                    <option value="anioCurso">Año en curso</option>
                                    <option value="anioEspecifico">Año específico</option>
                                </select>
                                <div id="cliPeriodoControl"></div>
                            </div>
                            <p class="text-[9px] text-gray-400">Tras analizar podrás filtrar por rubro, segmento, marca, producto o monto sin releer datos.</p>
                        </div>

                        <!-- Controles PAGO -->
                        <div id="cliPagoControls" class="space-y-2 hidden">
                            <div>
                                <label class="block text-[10px] font-bold text-purple-800 uppercase mb-1">Calificación a mostrar</label>
                                <select id="cliTipoCalif" class="w-full text-xs border border-purple-300 rounded p-1.5 bg-white outline-none">
                                    <option value="compromiso">Compromiso de pago (estado actual)</option>
                                    <option value="tiempo">Tiempo promedio de pago (histórico)</option>
                                </select>
                            </div>
                        </div>

                        <button id="cliRun" class="w-full py-2 bg-[#16305C] text-white font-bold rounded text-sm hover:bg-[#0F2346] transition">📈 Analizar</button>
                        <p id="cliInfo" class="text-[10px] text-gray-400 text-center"></p>
                    </div>

                    <!-- Buscador + filtro (aparecen tras analizar) -->
                    <!-- Filtros post-análisis del modo VOLUMEN (cambian sin releer) -->
                    <div id="cliVolPostFiltros" class="hidden bg-indigo-50 border border-indigo-200 rounded-lg p-2 mb-2 space-y-1.5">
                        <p class="text-[9px] font-bold text-indigo-700 uppercase">Filtrar el ranking (sin releer datos)</p>
                        <div class="grid grid-cols-3 gap-1.5">
                            <select id="cliVolAlcanceTipo" class="text-xs border border-indigo-300 rounded p-1.5 bg-white outline-none">
                                <option value="todo">Todo</option>
                                <option value="rubro">Por rubro</option>
                                <option value="segmento">Por segmento</option>
                                <option value="marca">Por marca</option>
                                <option value="producto">Por producto</option>
                            </select>
                            <div id="cliVolAlcanceValorWrap" class="col-span-1"></div>
                            <select id="cliVolMedir2" class="text-xs border border-indigo-300 rounded p-1.5 bg-white outline-none">
                                <option value="unidades">Unidades</option>
                                <option value="monto">Monto $</option>
                            </select>
                        </div>
                        <div class="grid grid-cols-2 gap-1.5">
                            <select id="cliVolZona" class="text-xs border border-indigo-300 rounded p-1.5 bg-white outline-none">
                                <option value="">Todas las zonas</option>
                            </select>
                            <select id="cliVolOrden" class="text-xs border border-indigo-300 rounded p-1.5 bg-white outline-none">
                                <option value="desc">Mayor a menor</option>
                                <option value="asc">Menor a mayor</option>
                                <option value="pago">Por calificación de pago</option>
                            </select>
                        </div>
                    </div>

                    <div id="cliFiltros" class="hidden flex gap-2 mb-2">
                        <select id="cliFiltroCalif" class="flex-1 text-xs border border-gray-300 rounded p-1.5 bg-white outline-none hidden">
                            <option value="">Todas</option>
                            <option value="Excelente">🟢 Excelente</option>
                            <option value="Buena">🔵 Buena</option>
                            <option value="Regular">🟡 Regular</option>
                            <option value="Mala">🔴 Mala</option>
                            <option value="Al día">🟢 Al día</option>
                        </select>
                    </div>

                    <div id="cliLoading" class="text-center py-10 text-gray-400 text-sm">Elige el modo y toca «Analizar».</div>
                    <div id="cliRiesgo" class="hidden mb-3"></div>
                    <div id="cliEstrella" class="hidden mb-3"></div>
                    <div id="cliChart" class="hidden mb-3"></div>
                    <div id="cliTableWrap" class="hidden overflow-x-auto max-h-[45vh] overflow-y-auto rounded border border-gray-200"></div>
                    <div id="cliResumen" class="hidden text-xs text-gray-500 mt-2 text-center"></div>
                </div>
            </div>`;

        document.getElementById('cliBack').addEventListener('click', window.showAdministracionMenu);
        document.getElementById('cliModoVol').addEventListener('click', () => setCliModo('volumen'));
        document.getElementById('cliModoPago').addEventListener('click', () => setCliModo('pago'));
        document.getElementById('cliRun').addEventListener('click', ejecutarAnalisisClientes);
        document.getElementById('cliPeriodo').addEventListener('change', renderCliPeriodoControl);
        document.getElementById('cliTipoCalif').addEventListener('change', () => { if (_cliPagoData.length) renderPago(_cliPagoData); });
        document.getElementById('cliVolAlcanceTipo').addEventListener('change', () => { renderCliVolAlcanceValor(); aplicarFiltrosVolumen(); });
        document.getElementById('cliVolMedir2').addEventListener('change', aplicarFiltrosVolumen);
        document.getElementById('cliVolZona').addEventListener('change', aplicarFiltrosVolumen);
        document.getElementById('cliVolOrden').addEventListener('change', aplicarFiltrosVolumen);

        document.getElementById('cliFiltroCalif').addEventListener('change', aplicarFiltroClientes);

        document.getElementById('cliLoading').innerHTML = '<svg class="animate-spin h-6 w-6 mx-auto mb-2 text-purple-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path></svg>Cargando datos...';
        await Promise.all([loadMaster(), loadUsers(), loadClientes(), loadCXC(), loadADC(), getSortFn()]);
        document.getElementById('cliLoading').textContent = 'Elige el modo y toca «Analizar».';

        // Poblar datalist con nombres de clientes (para el selector previo)
        poblarDatalistClientes();

        renderCliPeriodoControl();
        setCliModo('volumen');
    }

    // Llena el datalist con nombres de clientes (comercial). Combina la lista de
    // clientes registrados + los nombres del CXC (por si alguno no está en clientes).
    function poblarDatalistClientes() {
        const dl = document.getElementById('cliDatalist');
        if (!dl) return;
        const nombres = new Set();
        (_clientesCache || []).forEach(cl => { if (cl.nombreComercial) nombres.add(cl.nombreComercial); });
        (_cxcCache || []).forEach(cx => { if (cx.name) nombres.add(cx.name.trim()); });
        const orden = [...nombres].sort((a, b) => a.localeCompare(b));
        dl.innerHTML = orden.map(n => `<option value="${escHTML(n.replace(/"/g, '&quot;'))}"></option>`).join('');
    }

    // Devuelve el nombre del cliente elegido en el selector previo, o '' si es "todos"
    function clienteElegidoPrevio() {
        return (document.getElementById('cliPreBuscar')?.value || '').trim();
    }

    function setCliModo(modo) {
        _cliModo = modo;
        const bVol = document.getElementById('cliModoVol');
        const bPago = document.getElementById('cliModoPago');
        const on = 'py-2 rounded-md text-xs font-semibold border border-transparent text-white transition';
        const off = 'py-2 rounded-md text-xs font-semibold border transition bg-white text-gray-600 border-gray-300 hover:border-gray-400';
        document.getElementById('cliVolControls').classList.toggle('hidden', modo !== 'volumen');
        document.getElementById('cliPagoControls').classList.toggle('hidden', modo !== 'pago');
        document.getElementById('cliFiltroCalif').classList.toggle('hidden', modo !== 'pago');
        bVol.className = modo === 'volumen' ? on : off;
        bPago.className = modo === 'pago' ? on : off;
        // El activo lleva el azul corporativo; el inactivo queda en blanco
        bVol.style.background = modo === 'volumen' ? AZUL : '';
        bPago.style.background = modo === 'pago' ? AZUL : '';

        ['cliRiesgo','cliEstrella','cliChart','cliTableWrap','cliResumen','cliFiltros','cliVolPostFiltros'].forEach(id =>
            document.getElementById(id)?.classList.add('hidden'));
        document.getElementById('cliLoading').classList.remove('hidden');
        document.getElementById('cliLoading').textContent = 'Toca «Analizar».';
    }

    function renderCliPeriodoControl() {
        const tipo = document.getElementById('cliPeriodo').value;
        const cont = document.getElementById('cliPeriodoControl');
        if (!cont) return;
        const cls = 'w-full text-xs border border-purple-300 rounded p-1.5 bg-white outline-none';
        const anioActual = new Date().getFullYear();
        if (tipo === 'dia') cont.innerHTML = `<input type="date" id="cliFecha" value="${hoyISO()}" class="${cls}">`;
        else if (tipo === 'semana') cont.innerHTML = `<input type="week" id="cliSemana" class="${cls}">`;
        else if (tipo === 'mes') cont.innerHTML = `<input type="month" id="cliMes" value="${mesActualISO()}" class="${cls}">`;
        else if (tipo === 'anioEspecifico') {
            let opts = '';
            for (let y = anioActual; y >= anioActual - 6; y--) opts += `<option value="${y}">${y}</option>`;
            cont.innerHTML = `<select id="cliAnio" class="${cls}">${opts}</select>`;
        } else cont.innerHTML = '';
    }


    // Rellena el selector de valor del alcance POST-análisis (rubro/segmento/marca/producto)
    function renderCliVolAlcanceValor() {
        const tipo = document.getElementById('cliVolAlcanceTipo').value;
        const wrap = document.getElementById('cliVolAlcanceValorWrap');
        if (!wrap) return;
        const cls = 'w-full text-xs border border-indigo-300 rounded p-1.5 bg-white outline-none';
        if (tipo === 'todo') { wrap.innerHTML = ''; return; }
        // Solo mostrar valores que EXISTEN en los datos analizados (productos comprados)
        const idsComprados = new Set();
        _cliVolData.forEach(c => Object.keys(c.productos || {}).forEach(pid => idsComprados.add(pid)));
        const prods = [...idsComprados].map(pid => _masterCache[pid]).filter(Boolean);
        let opts = '<option value="">— elegir —</option>';
        if (tipo === 'rubro') [...new Set(prods.map(p => p.rubro).filter(Boolean))].sort().forEach(v => opts += `<option value="${escHTML(v)}">${escHTML(v)}</option>`);
        else if (tipo === 'segmento') [...new Set(prods.map(p => p.segmento).filter(Boolean))].sort().forEach(v => opts += `<option value="${escHTML(v)}">${escHTML(v)}</option>`);
        else if (tipo === 'marca') [...new Set(prods.map(p => p.marca).filter(Boolean))].sort().forEach(v => opts += `<option value="${escHTML(v)}">${escHTML(v)}</option>`);
        else if (tipo === 'producto') prods.sort(_sortFn).forEach(p => opts += `<option value="${escHTML(p.id)}">${escHTML(p.presentacion || 'Producto')} · ${escHTML(p.marca || '')}</option>`);
        wrap.innerHTML = `<select id="cliVolAlcanceValor" class="${cls}" onchange="void 0">${opts}</select>`;
        // El listener del valor se delega porque el elemento se recrea
        const sel = document.getElementById('cliVolAlcanceValor');
        if (sel) sel.addEventListener('change', aplicarFiltrosVolumen);
    }

    function calcularRangoCli() {
        const tipo = document.getElementById('cliPeriodo').value;
        const hoy = new Date();
        const y = hoy.getFullYear(), mo = hoy.getMonth();
        const iso = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        if (tipo === 'dia') { const v = document.getElementById('cliFecha')?.value; return v ? { inicio:v, fin:v, label:`Día ${v}` } : null; }
        if (tipo === 'semana') {
            const v = document.getElementById('cliSemana')?.value; if (!v) return null;
            const [yy, ww] = v.split('-W').map(Number);
            const simple = new Date(yy, 0, 1 + (ww-1)*7); const dow = simple.getDay();
            const lunes = new Date(simple); lunes.setDate(simple.getDate() - ((dow+6)%7));
            const dom = new Date(lunes); dom.setDate(lunes.getDate()+6);
            return { inicio: iso(lunes), fin: iso(dom), label: `Semana ${ww}/${yy}` };
        }
        if (tipo === 'semanaAnterior') {
            const dow = hoy.getDay(); const lunesEsta = new Date(hoy); lunesEsta.setDate(hoy.getDate()-((dow+6)%7));
            const lunesAnt = new Date(lunesEsta); lunesAnt.setDate(lunesEsta.getDate()-7);
            const domAnt = new Date(lunesAnt); domAnt.setDate(lunesAnt.getDate()+6);
            return { inicio: iso(lunesAnt), fin: iso(domAnt), label: 'Semana anterior' };
        }
        if (tipo === 'mes') { const v = document.getElementById('cliMes')?.value; if (!v) return null;
            const [yy,mm]=v.split('-').map(Number); return { inicio: iso(new Date(yy,mm-1,1)), fin: iso(new Date(yy,mm,0)), label: v }; }
        if (tipo === 'mesAnterior') return { inicio: iso(new Date(y,mo-1,1)), fin: iso(new Date(y,mo,0)), label: 'Mes anterior' };
        if (tipo === 'anioCurso') return { inicio: `${y}-01-01`, fin: iso(hoy), label: `Año ${y}` };
        if (tipo === 'anioEspecifico') { const yy = Number(document.getElementById('cliAnio')?.value || y); return { inicio: `${yy}-01-01`, fin: `${yy}-12-31`, label: `Año ${yy}` }; }
        return null;
    }

    // Filtro de búsqueda + calificación (re-renderiza la tabla del modo activo)
    function aplicarFiltroClientes() {
        if (_cliModo === 'volumen') renderVolumen(_cliVolFiltrada, _cliVolMedir, _cliVolRango);
        else renderPago(_cliPagoData);
    }

    async function ejecutarAnalisisClientes() {
        const loading = document.getElementById('cliLoading');
        const soloADC = document.getElementById('cliADC').checked;
        loading.classList.remove('hidden');
        loading.innerHTML = '<svg class="animate-spin h-6 w-6 mx-auto mb-2 text-purple-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path></svg>Analizando...';
        ['cliRiesgo','cliEstrella','cliChart','cliTableWrap','cliResumen'].forEach(id => document.getElementById(id).classList.add('hidden'));

        try {
            if (_cliModo === 'volumen') {
                await ejecutarVolumen(soloADC);
            } else {
                await ejecutarPago(soloADC);
            }
        } catch (e) {
            console.error('Error en análisis de clientes:', e);
            loading.textContent = 'Error al analizar.';
        }
    }

    // Helper: ¿el cliente (por id) tiene ADC?
    function clienteTieneADC(cid) { return _adcSet && _adcSet.has(cid); }

    // Devuelve la zona/sector de un cliente (por id o por nombre normalizado)
    function zonaDeCliente(cid, nombre) {
        if (!_clientesCache) return '';
        let cl = null;
        if (cid) cl = _clientesCache.find(x => x.id === cid);
        if (!cl && nombre) {
            const n = normNombre(nombre);
            cl = _clientesCache.find(x => normNombre(x.nombreComercial) === n || normNombre(x.nombrePersonal) === n);
        }
        return cl && cl.sector ? cl.sector : '';
    }

    // Une datos de volumen + calificación de pago por cliente (para badges cruzados)
    function calificacionDe(cid, nombre) {
        // Busca el cliente CXC que corresponde a este id/nombre
        const cxc = _cxcCache.find(c => {
            const idc = idDesdeNombreCXC(c.name);
            if (cid && idc === cid) return true;
            return normNombre(c.name) === normNombre(nombre);
        });
        if (!cxc) return null;
        return calificarPagoCliente(cxc);
    }

    // ═══ MODO VOLUMEN ═══
    async function ejecutarVolumen(soloADC) {
        const rango = calcularRangoCli();
        if (!rango) { _showModal('Aviso', 'Selecciona un periodo válido.'); document.getElementById('cliLoading').textContent = 'Toca «Analizar».'; return; }

        // ¿Cliente específico elegido en el selector previo?
        const elegido = clienteElegidoPrevio();
        let clienteFiltro = null;
        if (elegido) {
            const nEleg = normNombre(elegido);
            const cl = (_clientesCache || []).find(x =>
                normNombre(x.nombreComercial) === nEleg || normNombre(x.nombrePersonal) === nEleg);
            clienteFiltro = { id: cl ? cl.id : null, nombre: elegido };
        }

        // Se lee SIN filtro de alcance (alcance 'todo'), guardando el desglose completo
        // por producto de cada cliente. El filtro por rubro/segmento/marca/producto se
        // aplica DESPUÉS en memoria, para poder cambiarlo sin releer datos.
        let lista = await analizarVolumenClientes(rango, { tipo: 'todo', valor: '' }, clienteFiltro);
        if (elegido && !lista.length) {
            _showModal('Aviso', 'Ese cliente no tiene compras en el periodo elegido.');
            document.getElementById('cliLoading').textContent = 'Toca «Analizar».';
            return;
        }

        // Resolver id real, ADC, zona/sector; adjuntar calificación de pago
        lista.forEach(c => {
            const realId = (c.id && !c.id.startsWith('nombre:')) ? c.id : idDesdeNombreCXC(c.nombre);
            c.realId = realId;
            c.tieneADC = realId ? clienteTieneADC(realId) : false;
            c.pago = calificacionDe(realId, c.nombre);
            c.zona = zonaDeCliente(realId, c.nombre);
        });
        if (soloADC) lista = lista.filter(c => c.tieneADC);

        _cliVolData = lista;   // datos crudos con desglose completo por producto
        _cliVolRango = rango;

        // Mostrar los controles post-análisis (alcance + métrica + zona) y aplicar
        document.getElementById('cliFiltros').classList.remove('hidden');
        document.getElementById('cliVolPostFiltros').classList.remove('hidden');
        poblarZonasVolumen();
        aplicarFiltrosVolumen();
    }

    // Puebla el selector de zonas con las zonas presentes en los clientes analizados
    function poblarZonasVolumen() {
        const sel = document.getElementById('cliVolZona');
        if (!sel) return;
        const zonas = [...new Set(_cliVolData.map(c => c.zona).filter(Boolean))].sort();
        sel.innerHTML = '<option value="">Todas las zonas</option>' +
            zonas.map(z => `<option value="${escHTML(z)}">${escHTML(z)}</option>`).join('');
    }

    // Recalcula el ranking según alcance + métrica elegidos (en memoria, sin releer)
    function aplicarFiltrosVolumen() {
        let tipoAlc = document.getElementById('cliVolAlcanceTipo')?.value || 'todo';
        const valorAlc = document.getElementById('cliVolAlcanceValor')?.value || '';
        const medir = document.getElementById('cliVolMedir2')?.value || 'unidades';
        _cliVolMedir = medir;

        // Si se eligió un tipo de alcance pero aún no un valor, mostrar TODO
        // (no filtrar a vacío). El filtro real aplica cuando se elige el valor.
        if (tipoAlc !== 'todo' && !valorAlc) tipoAlc = 'todo';

        const pasaAlcance = (prodId) => {
            if (tipoAlc === 'todo') return true;
            const m = _masterCache[prodId] || {};
            if (tipoAlc === 'rubro')    return m.rubro === valorAlc;
            if (tipoAlc === 'segmento') return m.segmento === valorAlc;
            if (tipoAlc === 'marca')    return m.marca === valorAlc;
            if (tipoAlc === 'producto') return prodId === valorAlc;
            return true;
        };

        const zonaFiltro = document.getElementById('cliVolZona')?.value || '';

        // Recalcular volumen de cada cliente según el alcance, desde su desglose
        let recalculada = _cliVolData.map(c => {
            let unidades = 0, monto = 0;
            Object.entries(c.productos || {}).forEach(([pid, d]) => {
                if (pasaAlcance(pid)) { unidades += d.unidades; monto += d.monto; }
            });
            return { ...c, unidades, monto };
        }).filter(c => (tipoAlc === 'todo') || c.unidades > 0 || c.monto > 0);

        // Filtro por zona
        if (zonaFiltro) recalculada = recalculada.filter(c => c.zona === zonaFiltro);

        // Orden elegido: mayor→menor, menor→mayor, o por calificación de pago
        const orden = document.getElementById('cliVolOrden')?.value || 'desc';
        const val = (c) => medir === 'monto' ? c.monto : c.unidades;
        if (orden === 'pago') {
            // Ranking de pago: mejor primero (menos días promedio); sin pago va al final
            const rank = { 'Al día': 0, 'Excelente': 1, 'Buena': 2, 'Regular': 3, 'Mala': 4 };
            recalculada.sort((a, b) => {
                const ra = a.pago ? (rank[a.pago.calif] ?? 5) : 6;
                const rb = b.pago ? (rank[b.pago.calif] ?? 5) : 6;
                if (ra !== rb) return ra - rb;
                return val(b) - val(a); // desempate por volumen
            });
        } else if (orden === 'asc') {
            recalculada.sort((a, b) => val(a) - val(b));
        } else {
            recalculada.sort((a, b) => val(b) - val(a));
        }
        _cliVolFiltrada = recalculada;
        renderVolumen(recalculada, medir, _cliVolRango);
    }

    function renderVolumen(listaFull, medir, rango) {
        const loading = document.getElementById('cliLoading');
        const chart = document.getElementById('cliChart');
        const wrap = document.getElementById('cliTableWrap');
        const resumen = document.getElementById('cliResumen');
        const riesgo = document.getElementById('cliRiesgo');
        const estrella = document.getElementById('cliEstrella');
        loading.classList.add('hidden');

        // Aplicar buscador
        const term = '';  // buscador eliminado (el selector de cliente previo lo reemplaza)
        const lista = term ? listaFull.filter(c => (c.nombre || '').toLowerCase().includes(term)) : listaFull;

        if (!listaFull.length) {
            wrap.classList.remove('hidden');
            wrap.innerHTML = '<p class="text-center text-gray-400 py-6 text-sm">Sin compras para estos filtros.</p>';
            chart.classList.add('hidden'); riesgo.classList.add('hidden'); estrella.classList.add('hidden');
            resumen.classList.add('hidden');
            return;
        }

        const valorDe = (c) => medir === 'monto' ? c.monto : c.unidades;
        const fmtValor = (c) => medir === 'monto' ? '$' + c.monto.toFixed(2) : c.unidades.toLocaleString('es-VE') + ' und';

        // M3/M1 usan la lista completa (no filtrada por búsqueda)
        const umbralAlto = listaFull.length > 3 ? valorDe(listaFull[Math.floor(listaFull.length * 0.25)]) : 0;
        const estrellas = listaFull.filter(c => valorDe(c) >= umbralAlto && c.pago && c.pago.calif === 'Excelente').slice(0, 5);
        if (estrellas.length && !term) {
            estrella.classList.remove('hidden');
            estrella.innerHTML = `<div class="bg-gradient-to-r from-yellow-50 to-amber-50 border border-amber-300 rounded-lg p-3">
                <p class="text-[10px] font-bold text-amber-800 uppercase mb-2">⭐ Clientes estrella (alto volumen + excelente pago)</p>
                ${estrellas.map(c => `<div class="flex justify-between items-center py-1 text-xs"><span class="font-medium text-gray-800">${escHTML(c.nombre)}${c.tieneADC ? ' <span class="text-[8px] bg-purple-200 text-purple-700 px-1 rounded">ADC</span>' : ''}</span><span class="font-bold text-amber-700">${escHTML(fmtValor(c))}</span></div>`).join('')}
            </div>`;
        } else estrella.classList.add('hidden');

        const riesgos = listaFull.filter(c => valorDe(c) >= umbralAlto && c.pago && c.pago.calif === 'Mala').slice(0, 5);
        if (riesgos.length && !term) {
            riesgo.classList.remove('hidden');
            riesgo.innerHTML = `<div class="bg-red-50 border border-red-300 rounded-lg p-3">
                <p class="text-[10px] font-bold text-red-800 uppercase mb-2">⚠️ Clientes en riesgo (te compran mucho pero pagan mal)</p>
                ${riesgos.map(c => `<div class="flex justify-between items-center py-1 text-xs"><span class="font-medium text-gray-800">${escHTML(c.nombre)}</span><span class="text-right"><span class="font-bold text-red-700">${escHTML(fmtValor(c))}</span> <span class="text-[9px] text-gray-500">· ${c.pago.diasProm.toFixed(0)}d</span></span></div>`).join('')}
            </div>`;
        } else riesgo.classList.add('hidden');

        // Gráfico Top 10 (de la lista visible)
        const top = lista.slice(0, 10);
        if (top.length && !term) {
            const maxV = Math.max(...top.map(valorDe), 1);
            chart.classList.remove('hidden');
            chart.innerHTML = `<div class="bg-gray-50 border border-gray-200 rounded-lg p-3">
                <p class="text-[10px] font-bold text-gray-500 uppercase mb-2">Top ${top.length} clientes · ${escHTML(rango.label)}</p>
                <div class="space-y-1.5">${top.map((c, i) => {
                    const pct = (valorDe(c) / maxV) * 100;
                    const nombre = c.nombre.length > 22 ? c.nombre.slice(0, 22) + '…' : c.nombre;
                    return `<div class="flex items-center gap-2"><span class="text-[10px] text-gray-400 w-4 text-right">${i+1}</span><div class="flex-1 min-w-0"><div class="flex justify-between items-center mb-0.5"><span class="text-[10px] text-gray-700 truncate">${escHTML(nombre)}</span><span class="text-[10px] font-bold text-purple-700 shrink-0 ml-1">${escHTML(fmtValor(c))}</span></div><div class="w-full bg-gray-200 rounded-full h-2"><div class="bg-purple-500 h-2 rounded-full" style="width:${pct}%"></div></div></div></div>`;
                }).join('')}</div></div>`;
        } else chart.classList.add('hidden');

        // Tabla (clic para ver productos del cliente)
        const badge = (p) => p ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-${escHTML(p.califColor)}-100 text-${escHTML(p.califColor)}-700 font-bold">${escHTML(p.califIcon)}</span>` : '<span class="text-[9px] text-gray-300">—</span>';
        wrap.classList.remove('hidden');
        if (!lista.length) {
            wrap.innerHTML = '<p class="text-center text-gray-400 py-6 text-sm">Ningún cliente coincide con la búsqueda.</p>';
        } else {
            let html = `<table class="min-w-full text-sm"><thead class="bg-gray-200 sticky top-0"><tr class="text-xs uppercase text-gray-600"><th class="py-2 px-2 text-left">#</th><th class="py-2 px-2 text-left">Cliente</th><th class="py-2 px-2 text-center">Volumen</th><th class="py-2 px-2 text-center">Pago</th></tr></thead><tbody>`;
            lista.forEach((c, i) => {
                const idx = listaFull.indexOf(c);
                html += `<tr class="border-b border-gray-100 hover:bg-purple-50 cursor-pointer" data-idx="${idx}"><td class="py-2 px-2 text-gray-400 font-bold text-xs">${escHTML(i+1)}</td><td class="py-2 px-2"><div class="font-medium text-gray-800 text-xs">${escHTML(c.nombre)}${c.tieneADC ? ' <span class="text-[8px] bg-purple-200 text-purple-700 px-1 rounded">ADC</span>' : ''}</div><div class="text-[9px] text-purple-400">toca para ver productos</div></td><td class="py-2 px-2 text-center font-bold text-purple-700 text-xs">${escHTML(fmtValor(c))}</td><td class="py-2 px-2 text-center">${badge(c.pago)}</td></tr>`;
            });
            html += '</tbody></table>';
            wrap.innerHTML = html;
            wrap.querySelectorAll('tr[data-idx]').forEach(tr =>
                tr.addEventListener('click', () => mostrarProductosCliente(listaFull[Number(tr.dataset.idx)], medir)));
        }

        resumen.classList.remove('hidden');
        resumen.innerHTML = `${lista.length}${term ? ' de ' + listaFull.length : ''} cliente(s) · <button id="cliExportVol" class="font-semibold hover:underline" style="color:${AZUL}">Exportar Excel</button>`;
        document.getElementById('cliExportVol').addEventListener('click', () => exportarClientesExcel(listaFull, medir, 'volumen'));
    }

    // Ver los productos que compra un cliente y sus cantidades
    function mostrarProductosCliente(c, medir) {
        if (!c || !c.productos) return;
        const prods = Object.entries(c.productos).map(([id, d]) => {
            const m = _masterCache[id] || {};
            return { id, ...m, unidades: d.unidades, monto: d.monto };
        }).sort((a, b) => (medir === 'monto' ? b.monto - a.monto : b.unidades - a.unidades));

        document.getElementById('cliProdOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'cliProdOverlay';
        ov.className = 'fixed inset-0 z-[9998] bg-black/50 flex items-center justify-center p-4';
        const filas = prods.map(p => `
            <div class="flex items-center justify-between py-2 px-2 border-b border-gray-100">
                <div class="min-w-0"><div class="font-medium text-gray-800 text-xs truncate">${escHTML(p.presentacion || 'Producto')}</div><div class="text-[10px] text-gray-400">${escHTML(p.marca || '')}${p.segmento ? escHTML(' · ' + p.segmento) : ''}</div></div>
                <div class="text-right shrink-0 ml-2"><div class="text-xs font-bold text-purple-700">${escHTML(formatUnidadMayor(p, p.unidades))}</div><div class="text-[9px] text-gray-400">$${p.monto.toFixed(2)} · ${escHTML(p.unidades.toLocaleString('es-VE'))} und</div></div>
            </div>`).join('');
        ov.innerHTML = `<div class="bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
            <div class="bg-purple-600 text-white px-4 py-3 shrink-0"><div class="font-bold text-sm">${escHTML(c.nombre)}</div><div class="text-xs opacity-80">Productos que compra · ${prods.length} distintos</div></div>
            <div class="overflow-y-auto flex-1">${filas || '<p class="text-center text-gray-400 text-xs py-6">Sin detalle de productos.</p>'}</div>
            <div class="p-3 border-t shrink-0 flex gap-2">
                <button id="cliProdHist" class="flex-1 py-2 bg-[#16305C] text-white rounded font-bold text-sm hover:bg-[#0F2346] transition">Historial y tickets</button>
                <button id="cliProdCerrar" class="flex-1 py-2 bg-gray-100 text-gray-600 rounded font-bold text-sm">Cerrar</button>
            </div>
        </div>`;
        document.body.appendChild(ov);
        ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
        document.getElementById('cliProdCerrar').addEventListener('click', () => ov.remove());
        document.getElementById('cliProdHist').addEventListener('click', () => mostrarHistorialCliente(c));
    }

    async function ejecutarPago(soloADC) {
        // Si hay un cliente elegido en el selector previo, solo se califica ese
        const elegido = clienteElegidoPrevio();
        const nElegido = elegido ? normNombre(elegido) : '';

        let fuente = _cxcCache;
        if (nElegido) {
            fuente = _cxcCache.filter(cx => {
                const n = normNombre(cx.name);
                return n === nElegido || n.includes(nElegido) || nElegido.includes(n);
            });
            if (!fuente.length) { _showModal('Aviso', 'Ese cliente no tiene historial en el CXC.'); document.getElementById('cliLoading').textContent = 'Toca «Analizar».'; return; }
        }

        // Calificar los clientes CXC de la fuente
        let lista = [];
        fuente.forEach(cxc => {
            const cal = calificarPagoCliente(cxc);
            if (!cal) return;
            const realId = idDesdeNombreCXC(cxc.name);
            const tieneADC = realId ? clienteTieneADC(realId) : false;
            lista.push({ nombre: cxc.name, realId, tieneADC, ...cal });
        });
        if (soloADC) lista = lista.filter(c => c.tieneADC);

        // Ordenar: mejores primero (menos días promedio)
        lista.sort((a, b) => a.diasProm - b.diasProm);
        _cliPagoData = lista;

        document.getElementById('cliFiltros').classList.remove('hidden');
        document.getElementById('cliFiltroCalif').value = '';
        renderPago(lista);
    }

    // Devuelve la calificación activa (compromiso o tiempo) de un cliente
    function califActiva(c) {
        const tipo = document.getElementById('cliTipoCalif')?.value || 'compromiso';
        if (tipo === 'compromiso' && c.compromiso) {
            return { calif: c.compromiso.calif, color: c.compromiso.califColor, icon: c.compromiso.califIcon };
        }
        return { calif: c.calif, color: c.califColor, icon: c.califIcon };
    }

    function renderPago(listaFull) {
        const loading = document.getElementById('cliLoading');
        const chart = document.getElementById('cliChart');
        const wrap = document.getElementById('cliTableWrap');
        const resumen = document.getElementById('cliResumen');
        loading.classList.add('hidden');
        document.getElementById('cliRiesgo')?.classList.add('hidden');
        document.getElementById('cliEstrella')?.classList.add('hidden');

        const tipoCalif = document.getElementById('cliTipoCalif')?.value || 'compromiso';

        // Filtros: búsqueda + calificación
        const term = '';  // buscador eliminado (el selector de cliente previo lo reemplaza)
        const filtroCalif = document.getElementById('cliFiltroCalif')?.value || '';
        let lista = listaFull;
        if (term) lista = lista.filter(c => (c.nombre || '').toLowerCase().includes(term));
        if (filtroCalif) lista = lista.filter(c => califActiva(c).calif === filtroCalif);

        if (!listaFull.length) {
            wrap.classList.remove('hidden');
            wrap.innerHTML = '<p class="text-center text-gray-400 py-6 text-sm">Sin historial CXC para calificar.</p>';
            chart.classList.add('hidden'); resumen.classList.add('hidden');
            return;
        }

        // Distribución de calificaciones (según tipo activo), solo sin búsqueda
        if (!term && !filtroCalif) {
            const dist = {};
            listaFull.forEach(c => { const k = califActiva(c).calif; dist[k] = (dist[k] || 0) + 1; });
            const orden = ['Al día', 'Excelente', 'Buena', 'Regular', 'Mala'];
            const colores = { 'Al día': 'green', Excelente: 'green', Buena: 'blue', Regular: 'amber', Mala: 'red' };
            const iconos = { 'Al día': '🟢', Excelente: '🟢', Buena: '🔵', Regular: '🟡', Mala: '🔴' };
            const totalC = listaFull.length;
            const claves = orden.filter(k => dist[k]);
            chart.classList.remove('hidden');
            chart.innerHTML = `<div class="bg-gray-50 border border-gray-200 rounded-lg p-3">
                <p class="text-[10px] font-bold text-gray-500 uppercase mb-2">Distribución · ${tipoCalif === 'compromiso' ? 'Compromiso de pago' : 'Tiempo promedio'}</p>
                <div class="space-y-1.5">${claves.map(k => {
                    const pct = totalC ? (dist[k] / totalC) * 100 : 0;
                    return `<div class="flex items-center gap-2"><span class="text-[10px] w-16 text-gray-700">${iconos[k]} ${escHTML(k)}</span><div class="flex-1 bg-gray-200 rounded-full h-2.5"><div class="bg-${colores[k]}-500 h-2.5 rounded-full" style="width:${pct}%"></div></div><span class="text-[10px] font-bold text-gray-600 w-8 text-right">${escHTML(dist[k])}</span></div>`;
                }).join('')}</div></div>`;
        } else chart.classList.add('hidden');

        // Tabla
        wrap.classList.remove('hidden');
        if (!lista.length) {
            wrap.innerHTML = '<p class="text-center text-gray-400 py-6 text-sm">Ningún cliente coincide con el filtro.</p>';
        } else {
            const esCompromiso = tipoCalif === 'compromiso';
            const colTitulo = esCompromiso ? 'Pendiente' : 'Días prom.';
            // En compromiso se agrega una columna con los días desde el último pago
            const colExtra = esCompromiso ? '<th class="py-2 px-2 text-center">Últ. pago</th>' : '';
            let html = `<table class="min-w-full text-sm"><thead class="bg-gray-200 sticky top-0"><tr class="text-xs uppercase text-gray-600"><th class="py-2 px-2 text-left">#</th><th class="py-2 px-2 text-left">Cliente</th><th class="py-2 px-2 text-center">Calif.</th><th class="py-2 px-2 text-center">${colTitulo}</th>${colExtra}<th class="py-2 px-2 text-center">Ventas</th></tr></thead><tbody>`;
            lista.forEach((c, i) => {
                const idx = listaFull.indexOf(c);
                const ca = califActiva(c);
                const dato = esCompromiso
                    ? (c.compromiso ? (c.compromiso.saldoPendiente <= 0.01 ? '$0' : '$' + c.compromiso.saldoPendiente.toFixed(0) + ' (' + (c.compromiso.pendientePct*100).toFixed(0) + '%)') : '—')
                    : c.diasProm.toFixed(1) + 'd';
                // Días desde el último abono (solo modo compromiso)
                let celdaUltPago = '';
                if (esCompromiso) {
                    const d = c.compromiso ? c.compromiso.diasDesdeUltimoAbono : null;
                    const txt = (d === null || d === undefined) ? 'sin pagos' : d + 'd';
                    const col = (d === null || d === undefined) ? 'text-gray-400'
                              : d <= 8 ? 'text-green-600' : d <= 21 ? 'text-amber-600' : 'text-red-600';
                    celdaUltPago = `<td class="py-2 px-2 text-center font-bold text-xs ${col}">${escHTML(txt)}</td>`;
                }
                html += `<tr class="border-b border-gray-100 hover:bg-purple-50 cursor-pointer" data-idx="${idx}"><td class="py-2 px-2 text-gray-400 font-bold text-xs">${escHTML(i+1)}</td><td class="py-2 px-2"><div class="font-medium text-gray-800 text-xs">${escHTML(c.nombre)}${c.tieneADC ? ' <span class="text-[8px] bg-purple-200 text-purple-700 px-1 rounded">ADC</span>' : ''}</div></td><td class="py-2 px-2 text-center"><span class="text-[10px] px-1.5 py-0.5 rounded bg-${escHTML(ca.color)}-100 text-${escHTML(ca.color)}-700 font-bold whitespace-nowrap">${escHTML(ca.icon)} ${escHTML(ca.calif)}</span></td><td class="py-2 px-2 text-center font-bold text-gray-700 text-xs">${dato}</td>${celdaUltPago}<td class="py-2 px-2 text-center text-[10px] text-gray-500">${escHTML(c.numFacturas)}</td></tr>`;
            });
            html += '</tbody></table>';
            wrap.innerHTML = html;
            wrap.querySelectorAll('tr[data-idx]').forEach(tr =>
                tr.addEventListener('click', () => mostrarDetallePago(listaFull[Number(tr.dataset.idx)])));
        }

        resumen.classList.remove('hidden');
        resumen.innerHTML = `${lista.length}${(term||filtroCalif) ? ' de ' + listaFull.length : ''} cliente(s) · <button id="cliExportPago" class="font-semibold hover:underline" style="color:${AZUL}">Exportar Excel</button>`;
        document.getElementById('cliExportPago').addEventListener('click', () => exportarClientesExcel(listaFull, null, 'pago'));
    }

    // ─── HISTORIAL UNIFICADO: compras del sistema + pagos del CXC ───
    async function mostrarHistorialCliente(c) {
        document.getElementById('cliHistOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'cliHistOverlay';
        ov.className = 'fixed inset-0 z-[9999] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4';
        ov.innerHTML = `
            <div class="bg-white w-full max-w-lg rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
                <div class="bg-[#16305C] text-white px-4 py-3 shrink-0">
                    <div class="font-bold text-sm">${escHTML(c.nombre)}</div>
                    <div class="text-[11px] text-slate-300">Compras y pagos en orden cronológico</div>
                </div>
                <div class="px-4 pt-3 shrink-0 flex gap-1.5">
                    <button data-f="todo"   class="hist-f flex-1 py-1.5 rounded text-[11px] font-bold border bg-[#16305C] text-white border-[#16305C]">Todo</button>
                    <button data-f="compra" class="hist-f flex-1 py-1.5 rounded text-[11px] font-bold border bg-white text-slate-700 border-slate-300">Compras</button>
                    <button data-f="pago"   class="hist-f flex-1 py-1.5 rounded text-[11px] font-bold border bg-white text-slate-700 border-slate-300">Pagos</button>
                </div>
                <div id="histCuerpo" class="p-4 overflow-y-auto flex-1">
                    <p class="text-sm text-slate-400 text-center py-8 animate-pulse">Reuniendo compras y pagos...</p>
                </div>
                <div class="p-3 border-t shrink-0">
                    <button id="histCerrar" class="w-full py-2 bg-gray-100 text-gray-600 rounded font-bold text-sm">Cerrar</button>
                </div>
            </div>`;
        document.body.appendChild(ov);
        ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
        document.getElementById('histCerrar').addEventListener('click', () => ov.remove());

        try {
            const clienteId = (c.id && !String(c.id).startsWith('nombre:')) ? c.id : idDesdeNombreCXC(c.nombre);
            const compras = await cargarHistorialCompras(clienteId, c.nombre);
            const cxcClient = (_cxcCache || []).find(x => {
                const idc = idDesdeNombreCXC(x.name);
                return (clienteId && idc === clienteId) || normNombre(x.name) === normNombre(c.nombre);
            });
            const eventos = construirLineaTiempo(compras, cxcClient);
            let filtro = 'todo';

            const pintar = () => {
                const cuerpo = document.getElementById('histCuerpo');
                if (!cuerpo) return;
                const lista = eventos.filter(e => filtro === 'todo' ? true : e.clase === filtro);
                if (!lista.length) {
                    cuerpo.innerHTML = '<p class="text-sm text-slate-400 text-center py-8">Sin movimientos para mostrar.</p>';
                    return;
                }
                const totC = eventos.filter(e => e.clase === 'compra').reduce((s, e) => s + e.monto, 0);
                const totP = eventos.filter(e => e.clase === 'pago').reduce((s, e) => s + e.monto, 0);

                // Agrupar por mes para que se lea fácil
                let htmlFilas = '';
                let mesActual = null;
                const _fmtM = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                const _ddmm = (d) => d.toLocaleDateString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit' });
                const btnLupa = (idx, titulo) => `<button data-ticket="${idx}" class="ml-1.5 w-7 h-7 rounded-full bg-blue-50 text-blue-700 border border-blue-200 active:bg-blue-100 flex items-center justify-center shrink-0" title="${titulo}"><svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg></button>`;
                lista.forEach(e => {
                    const idxEv = eventos.indexOf(e);
                    const mes = e.fecha.toLocaleDateString('es-VE', { timeZone: 'America/Caracas', month: 'long', year: 'numeric' });
                    if (mes !== mesActual) {
                        mesActual = mes;
                        htmlFilas += `<div class="text-[10px] font-black text-slate-400 uppercase tracking-wider mt-3 mb-1 capitalize">${mes}</div>`;
                    }
                    const esCompra = e.clase === 'compra';
                    const esPago = e.clase === 'pago';
                    const color = esCompra ? 'text-slate-800' : (esPago ? 'text-emerald-700' : 'text-amber-600');
                    const signo = esCompra ? '' : '−';
                    const borde = esCompra ? 'border-slate-300' : (esPago ? 'border-emerald-400' : 'border-amber-400');
                    // Lupa: en cada compra del sistema, y en los pagos del CXC que coinciden
                    // con una venta que no aparece facturada en el CXC (letra equivocada).
                    const lupa = (esCompra && e.compra) ? btnLupa(idxEv, 'Ver el ticket de esta venta')
                               : (e.ventaPosible ? btnLupa(idxEv, 'Ver la venta que coincide') : '');
                    const aviso = e.ventaPosible
                        ? `<div class="text-[10px] text-amber-700 font-semibold mt-0.5">⚠ Coincide con una venta del ${_ddmm(e.ventaPosible.fecha)} por $${escHTML(_fmtM(e.ventaPosible.monto))} que no está facturada en el CXC. Puede ser esa venta marcada con otra letra.</div>`
                        : '';
                    htmlFilas += `
                        <div class="flex items-start gap-2 py-1.5 border-l-2 ${e.ventaPosible ? 'border-amber-500 bg-amber-50/60' : borde} pl-2 mb-1">
                            <div class="w-14 shrink-0 text-[11px] text-slate-500 font-semibold">${_ddmm(e.fecha)}</div>
                            <div class="flex-1 min-w-0">
                                <div class="text-xs font-semibold ${color}">${escHTML(e.etiqueta)}${e.origen === 'CXC' ? ' <span class="text-[9px] font-bold text-slate-400">(CXC)</span>' : ''}</div>
                                ${e.detalle ? `<div class="text-[10px] text-slate-400 truncate">${escHTML(e.detalle)}</div>` : ''}
                                ${aviso}
                            </div>
                            <div class="shrink-0 flex items-center">
                                <span class="text-xs font-black ${color}">${signo}$${escHTML(_fmtM(e.monto))}</span>
                                ${lupa}
                            </div>
                        </div>`;
                });

                cuerpo.innerHTML = `
                    <div class="grid grid-cols-2 gap-2 mb-2 text-center">
                        <div class="bg-slate-50 rounded p-2">
                            <div class="text-sm font-black text-slate-800">$${escHTML(totC.toLocaleString('en-US', { maximumFractionDigits: 0 }))}</div>
                            <div class="text-[9px] text-slate-500 uppercase">Total comprado</div>
                        </div>
                        <div class="bg-emerald-50 rounded p-2">
                            <div class="text-sm font-black text-emerald-700">$${escHTML(totP.toLocaleString('en-US', { maximumFractionDigits: 0 }))}</div>
                            <div class="text-[9px] text-emerald-600 uppercase">Total pagado</div>
                        </div>
                    </div>
                    <p class="text-[9px] text-slate-400 mb-1">Ordenado por la fecha real del movimiento, sin importar cuándo se reportó en el CXC. Toque la lupa para ver y compartir el ticket.</p>
                    ${htmlFilas}`;
                cuerpo.querySelectorAll('[data-ticket]').forEach(b => b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const e = eventos[Number(b.dataset.ticket)];
                    const compra = e && (e.compra || e.ventaPosible);
                    if (compra) abrirTicketCompra(compra, c, e.ventaPosible ? e : null);
                }));
            };

            pintar();
            ov.querySelectorAll('.hist-f').forEach(b => b.addEventListener('click', () => {
                filtro = b.dataset.f;
                ov.querySelectorAll('.hist-f').forEach(x => {
                    const act = x.dataset.f === filtro;
                    x.className = `hist-f flex-1 py-1.5 rounded text-[11px] font-bold border ${act ? 'bg-[#16305C] text-white border-[#16305C]' : 'bg-white text-slate-700 border-slate-300'}`;
                });
                pintar();
            }));
        } catch (e) {
            console.error('Historial cliente:', e);
            const cuerpo = document.getElementById('histCuerpo');
            if (cuerpo) cuerpo.innerHTML = '<p class="text-sm text-red-500 text-center py-8">No se pudo construir el historial.</p>';
        }
    }

    // ─── TICKET DE UNA VENTA DEL HISTORIAL ───────────────────
    // Igual que la lupa del CXC: arma el ticket original de la venta del sistema,
    // lo muestra como imagen y permite compartirlo o llevarlo a Facturación.
    // Sirve sobre todo cuando en el CXC una venta quedó marcada como pago (T/E) y
    // allí no aparece la lupa, mientras se corrige el CXC que se carga al sistema.
    async function abrirTicketCompra(compra, cliente, eventoPago) {
        if (!window.ventasUI || typeof window.ventasUI.getTicketHTML !== 'function') {
            _showModal('Error', 'El módulo de tickets no está disponible.');
            return;
        }
        const ventas = compra.ventas || [];
        const base = ventas[0] || {};
        const productos = [];
        const vacios = {};
        ventas.forEach(v => {
            (v.productos || []).forEach(p => productos.push({
                ...p,
                cantidadVendida: p.cantidadVendida || { cj: 0, paq: 0, und: 0 },
                totalUnidadesVendidas: p.totalUnidadesVendidas || 0,
                precios: p.precios || { und: 0, paq: 0, cj: 0 }
            }));
            const vd = v.vaciosDevueltosPorTipo || {};
            for (const t in vd) vacios[t] = (vacios[t] || 0) + (vd[t] || 0);
        });
        const nombreCli = base.clienteNombre || (cliente && cliente.nombre) || 'Cliente';
        const ventaTicket = {
            cliente: { nombreComercial: nombreCli, nombrePersonal: base.clienteNombrePersonal || '' },
            fecha: compra.fecha,
            total: compra.monto
        };
        const tipoOp = compra.tipoOperacion === 'consignacion' ? 'consignacion' : (base.tipoOperacion || 'venta');

        _showModal('Cargando ticket', 'Armando el ticket de la venta...', null, '', null, false);
        const temp = document.createElement('div');
        temp.style.position = 'absolute'; temp.style.left = '-9999px'; temp.style.top = '0';
        temp.innerHTML = window.ventasUI.getTicketHTML(ventaTicket, productos, vacios, 'Recuperación de Venta', tipoOp);
        document.body.appendChild(temp);
        const el = temp.querySelector('#temp-ticket-for-image') || temp.firstElementChild;
        try {
            if (!el || typeof html2canvas !== 'function') throw new Error('No se pudo preparar la imagen del ticket.');
            const canvas = await html2canvas(el, { scale: 2, backgroundColor: '#ffffff' });
            const dataUrl = canvas.toDataURL('image/png');
            const fechaTxt = compra.fecha.toLocaleDateString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', year: 'numeric' });
            const avisoPago = eventoPago
                ? `<div class="text-left text-xs bg-amber-50 border border-amber-300 text-amber-800 rounded-lg p-2 mb-3">En el CXC hay un movimiento <b>${escHTML(eventoPago.etiqueta)}</b> por <b>$${eventoPago.monto.toFixed(2)}</b> que coincide con esta venta, y la venta no aparece facturada en el CXC. Verifique y corrija el CXC de origen.</div>`
                : '';
            _showModal('Ticket de venta', `
                ${avisoPago}
                <div class="text-xs text-slate-500 mb-2">${fechaTxt} · ${escHTML(compra.vendedor || '')} · $${compra.monto.toFixed(2)}</div>
                <div class="flex justify-center items-center w-full bg-gray-100 rounded p-1 mb-4 border border-gray-300">
                    <img src="${escURL(dataUrl)}" class="w-full max-h-[55vh] object-contain shadow-sm rounded" alt="Ticket de venta" />
                </div>
                <button id="admTicketCompartir" class="w-full py-3 bg-green-600 hover:bg-green-700 text-white font-bold rounded-lg shadow transition-colors">Compartir Ticket</button>
                <button id="admTicketFacturar" class="w-full mt-2 py-2.5 bg-[#EEF3FA] hover:bg-[#DCE7F5] text-[#16305C] font-bold rounded-lg border border-[#BBD2EE] transition-colors">Facturar esta venta →</button>
            `, null, 'Cerrar');
            document.getElementById('admTicketCompartir')?.addEventListener('click', () => {
                canvas.toBlob(async (blob) => {
                    if (!blob) return;
                    const nombre = `Ticket_${nombreCli.replace(/[^\wÁÉÍÓÚÑáéíóúñ-]+/g, '_')}_${fechaTxt.replace(/\//g, '-')}`;
                    const file = new File([blob], `${nombre}.png`, { type: 'image/png' });
                    if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
                        try { await navigator.share({ files: [file], title: 'Ticket' }); return; }
                        catch (e) { if (e && e.name === 'AbortError') return; console.error('Administración: no se pudo compartir el ticket.', e); }
                    }
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a'); a.href = url; a.download = `${nombre}.png`; a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 2000);
                }, 'image/png');
            });
            document.getElementById('admTicketFacturar')?.addEventListener('click', () => {
                if (typeof window.showFacturacionView !== 'function') { _showModal('Error', 'El módulo de Facturación no está disponible.'); return; }
                window.__ventaDesdeCXC = {
                    productos,
                    total: compra.monto,
                    clienteId: base.clienteId || '',
                    clienteNombre: nombreCli,
                    clienteNombrePersonal: base.clienteNombrePersonal || '',
                    clienteRif: base.clienteRif || '',
                    aplicaRetencion: base.aplicaRetencion || false,
                    descuentoTotalAC: base.descuentoTotalAC || null
                };
                document.getElementById('modalContainer')?.classList.add('hidden');
                ['cliHistOverlay', 'cliDetalleOverlay', 'cliProdOverlay'].forEach(id => document.getElementById(id)?.remove());
                window.showFacturacionView();
            });
        } catch (e) {
            console.error('Administración: no se pudo armar el ticket.', e);
            _showModal('Error', 'No se pudo generar la imagen del ticket.');
        } finally {
            temp.remove();
        }
    }

    function mostrarDetallePago(c) {
        document.getElementById('cliDetalleOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'cliDetalleOverlay';
        ov.className = 'fixed inset-0 z-[9998] bg-black/50 flex items-center justify-center p-4';

        // Evolución: comparar días de pago de la primera mitad vs segunda mitad de facturas
        const fs = [...c.facturas].sort((a, b) => a.fecha - b.fecha);
        let tendencia = '';
        if (fs.length >= 4) {
            const mitad = Math.floor(fs.length / 2);
            const prom1 = fs.slice(0, mitad).reduce((s, f) => s + f.dias, 0) / mitad;
            const prom2 = fs.slice(mitad).reduce((s, f) => s + f.dias, 0) / (fs.length - mitad);
            if (prom2 < prom1 - 1) tendencia = `<span class="text-green-600 font-bold">📈 Mejorando</span> (de ${prom1.toFixed(0)}d a ${prom2.toFixed(0)}d)`;
            else if (prom2 > prom1 + 1) tendencia = `<span class="text-red-600 font-bold">📉 Empeorando</span> (de ${prom1.toFixed(0)}d a ${prom2.toFixed(0)}d)`;
            else tendencia = `<span class="text-gray-600 font-bold">➡️ Estable</span> (~${prom2.toFixed(0)}d)`;
        } else tendencia = '<span class="text-gray-400">Pocas facturas para evaluar tendencia</span>';

        const maxD = Math.max(...fs.map(f => f.dias), 1);
        const barras = fs.map(f => {
            const h = (f.dias / maxD) * 100;
            const col = f.dias <= 8 ? 'green' : f.dias <= 15 ? 'blue' : f.dias <= 21 ? 'amber' : 'red';
            const fecha = f.fecha.toLocaleDateString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit' });
            return `<div class="flex flex-col items-center justify-end h-full" style="flex:1;min-width:12px">
                <div class="w-full bg-${col}-500 rounded-t hover:opacity-75" style="height:${h}%" title="${fecha}: ${escHTML(f.dias)}d${f.cancelada ? '' : ' (activa)'}"></div>
            </div>`;
        }).join('');

        ov.innerHTML = `
            <div class="bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
                <div class="bg-purple-600 text-white px-4 py-3 shrink-0">
                    <div class="font-bold text-sm">${escHTML(c.nombre)}${c.tieneADC ? ' <span class="text-[8px] bg-white/30 px-1 rounded align-middle">ADC</span>' : ''}</div>
                    <div class="text-xs opacity-80">Tiempo prom.: ${escHTML(c.califIcon)} ${escHTML(c.calif)} (${c.diasProm.toFixed(1)}d) · Compromiso: ${c.compromiso ? escHTML(c.compromiso.califIcon + ' ' + c.compromiso.calif) : '—'}</div>
                </div>
                <div class="p-4 overflow-y-auto">
                    <div class="grid grid-cols-3 gap-2 mb-3 text-center">
                        <div class="bg-gray-50 rounded p-2"><div class="text-base font-black text-gray-800">${escHTML(c.numFacturas)}</div><div class="text-[9px] text-gray-500 uppercase">Ventas</div></div>
                        <div class="bg-gray-50 rounded p-2"><div class="text-base font-black text-gray-800">$${c.totalFacturado.toFixed(0)}</div><div class="text-[9px] text-gray-500 uppercase">Facturado</div></div>
                        <div class="bg-gray-50 rounded p-2"><div class="text-base font-black text-${c.compromiso && c.compromiso.saldoPendiente > 0.01 ? 'red' : 'green'}-700">$${c.compromiso ? c.compromiso.saldoPendiente.toFixed(0) : '0'}</div><div class="text-[9px] text-gray-500 uppercase">Debe hoy</div></div>
                    </div>
                    <div class="mb-3 text-xs text-center bg-gray-50 rounded p-2">Tendencia de pago: ${tendencia}</div>
                    <p class="text-[10px] font-bold text-gray-500 uppercase mb-1">Días de pago por factura (cronológico)</p>
                    <div class="flex items-end gap-0.5 h-28 mb-2">${barras}</div>
                    <div class="text-[9px] text-gray-400 text-center">Verde ≤8d · Azul ≤15d · Ámbar ≤21d · Rojo &gt;21d</div>
                    <p class="text-[10px] text-gray-500 mt-2">Pendiente actual: <strong>${c.compromiso ? (c.compromiso.pendientePct*100).toFixed(1) : 0}%</strong> de lo despachado en el ciclo activo</p>
                    <p class="text-[10px] text-gray-500 mt-1">Último pago: <strong>${c.compromiso && c.compromiso.diasDesdeUltimoAbono !== null && c.compromiso.diasDesdeUltimoAbono !== undefined ? escHTML('hace ' + c.compromiso.diasDesdeUltimoAbono + ' día(s)') : 'sin abonos registrados'}</strong></p>
                </div>
                <div class="p-3 border-t shrink-0 flex gap-2">
                    <button id="cliDetHist" class="flex-1 py-2 bg-[#16305C] text-white rounded font-bold text-sm hover:bg-[#0F2346] transition">Historial y tickets</button>
                    <button id="cliDetCXC" class="flex-1 py-2 bg-[#16305C] text-white rounded font-bold text-sm hover:bg-[#0F2346] transition">Ver en CXC</button>
                    <button id="cliDetCerrar" class="flex-1 py-2 bg-gray-100 text-gray-600 rounded font-bold text-sm">Cerrar</button>
                </div>
            </div>`;
        document.body.appendChild(ov);
        ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
        document.getElementById('cliDetCerrar').addEventListener('click', () => ov.remove());
        document.getElementById('cliDetHist').addEventListener('click', () => mostrarHistorialCliente(c));
        document.getElementById('cliDetCXC').addEventListener('click', () => {
            ov.remove();
            if (window.abrirCXCCliente) window.abrirCXCCliente(c.nombre);
            else _showModal('Aviso', 'No se pudo abrir el CXC.');
        });
    }

    // M2 — Exportar a Excel
    async function exportarClientesExcel(lista, medir, modo) {
        if (!(await window.asegurarLibreria('xlsx'))) return;
        try {
            let rows;
            if (modo === 'volumen') {
                rows = [['#', 'Cliente', 'ADC', medir === 'monto' ? 'Monto $' : 'Unidades', 'Calificación pago', 'Días prom.']];
                lista.forEach((c, i) => rows.push([i+1, c.nombre, c.tieneADC ? 'Sí' : 'No',
                    medir === 'monto' ? c.monto.toFixed(2) : c.unidades,
                    c.pago ? c.pago.calif : '—', c.pago ? c.pago.diasProm.toFixed(1) : '—']));
            } else {
                rows = [['#', 'Cliente', 'ADC', 'Compromiso (actual)', 'Debe hoy $', 'Pendiente %',
                         'Tiempo prom. (calif)', 'Días prom.', 'Ventas', 'Excelente', 'Buena', 'Regular', 'Mala', 'Facturado $']];
                lista.forEach((c, i) => rows.push([i+1, c.nombre, c.tieneADC ? 'Sí' : 'No',
                    c.compromiso ? c.compromiso.calif : '—',
                    c.compromiso ? c.compromiso.saldoPendiente.toFixed(2) : '0',
                    c.compromiso ? (c.compromiso.pendientePct*100).toFixed(1) : '0',
                    c.calif, c.diasProm.toFixed(1), c.numFacturas,
                    c.clasif.excelente, c.clasif.buena, c.clasif.regular, c.clasif.mala,
                    c.totalFacturado.toFixed(2)]));
            }
            const ws = XLSX.utils.aoa_to_sheet(rows);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, modo === 'volumen' ? 'Volumen' : 'Pago');
            const fecha = new Date();
            XLSX.writeFile(wb, `Clientes_${modo}_${fecha.getFullYear()}-${String(fecha.getMonth()+1).padStart(2,'0')}-${String(fecha.getDate()).padStart(2,'0')}.xlsx`);
        } catch (e) {
            console.error('Error exportando:', e);
            _showModal('Error', 'No se pudo generar el Excel.');
        }
    }


    // ════════════════════════════════════════════════════════
    // ANALISTA DE CLIENTES POR DATOS
    // ════════════════════════════════════════════════════════
    let _cliDatosData = [];   // clientes enriquecidos con estado de datos
    let _cliDatosVista = 'estado'; // 'estado' | 'ultimaCompra' | 'errores'
    // Estado de cada chip-filtro: 0=apagado, 1=con (✓), 2=sin (✗)
    const CD_CHIPS = [
        { key: 'cep',  label: 'CEP' },
        { key: 'gps',  label: 'GPS' },
        { key: 'adc',  label: 'ADC' },
        { key: 'doc',  label: 'Doc' },
        { key: 'foto', label: 'Foto' },
        { key: 'tel',  label: 'Tel' },
        { key: 'retencion', label: 'Ret' }
    ];
    let _cdChipEstados = {}; // key -> 0|1|2
    let _cdZonasDisponibles = [];
    let _cdZonasSel = new Set();        // zonas marcadas (vista estado)
    let _cdZonasCompraSel = new Set();  // zonas marcadas (vista última compra)

    // Construye el objeto de estado de datos de cada cliente
    function construirDatosClientes() {
        const hoy = new Date();
        return (_clientesCache || []).map(cl => {
            const cep = (cl.codigoCEP || '').toString().trim().toUpperCase();
            const tieneCEP = cep && cep !== 'N/A' && cep !== '';
            const coord = (cl.coordenadas || '').toString().trim();
            const tieneGPS = coord && /-?\d+\.?\d*\s*,\s*-?\d+\.?\d*/.test(coord);
            const tel = (cl.telefono || '').toString().trim();
            const tieneTel = tel.length >= 7;
            const ultimaCompra = _ultimaCompraMap ? _ultimaCompraMap.get(cl.id) : null;
            const diasSinComprar = ultimaCompra ? Math.floor((hoy - ultimaCompra) / 86400000) : null;

            const estados = {
                cep: tieneCEP,
                gps: tieneGPS,
                adc: _adcSet ? _adcSet.has(cl.id) : false,
                doc: _docsSet ? _docsSet.has(cl.id) : false,
                foto: _imgsSet ? _imgsSet.has(cl.id) : false,
                tel: tieneTel,
                retencion: !!cl.aplicaRetencion
            };
            // Completitud: cuántos de los 5 datos "importantes" tiene (cep, gps, doc, foto, tel)
            const importantes = ['cep', 'gps', 'doc', 'foto', 'tel'];
            const completos = importantes.filter(k => estados[k]).length;
            const completitud = Math.round((completos / importantes.length) * 100);

            return {
                id: cl.id,
                nombreComercial: cl.nombreComercial || '(sin nombre)',
                nombrePersonal: cl.nombrePersonal || '',
                zona: cl.sector || '',
                telefono: tel,
                documento: [cl.tipoDocumento, cl.numeroDocumento].filter(Boolean).join('-'),
                correo: (cl.correo || '').toString().trim(),
                codigoCEP: tieneCEP ? cep : '',
                coordenadas: coord,
                aplicaRetencion: !!cl.aplicaRetencion,
                saldoVacios: cl.saldoVacios || {},
                estados, completitud,
                ultimaCompra, diasSinComprar,
                _raw: cl
            };
        });
    }

    // ── DETECCIÓN DE ERRORES / COINCIDENCIAS ──
    // Distancia de Levenshtein normalizada para nombres muy parecidos
    function similitud(a, b) {
        a = normNombre(a); b = normNombre(b);
        if (!a || !b) return 0;
        if (a === b) return 1;
        const m = a.length, n = b.length;
        const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
        for (let j = 0; j <= n; j++) dp[0][j] = j;
        for (let i = 1; i <= m; i++)
            for (let j = 1; j <= n; j++)
                dp[i][j] = Math.min(
                    dp[i-1][j] + 1, dp[i][j-1] + 1,
                    dp[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
        const dist = dp[m][n];
        return 1 - dist / Math.max(m, n);
    }

    function detectarErroresClientes() {
        const data = _cliDatosData;
        const problemas = [];

        // 1. Nombres comerciales EXACTAMENTE duplicados
        const porNombre = {};
        data.forEach(c => {
            const n = normNombre(c.nombreComercial);
            if (!n) return;
            (porNombre[n] = porNombre[n] || []).push(c);
        });
        Object.entries(porNombre).forEach(([n, arr]) => {
            if (arr.length > 1) problemas.push({
                tipo: 'duplicado_exacto',
                icono: '👯',
                titulo: 'Nombre comercial duplicado',
                detalle: `"${arr[0].nombreComercial}" aparece ${arr.length} veces`,
                clientes: arr
            });
        });

        // 2. Códigos CEP duplicados (dos clientes con el mismo CEP)
        const porCEP = {};
        data.forEach(c => {
            if (!c.codigoCEP) return;
            (porCEP[c.codigoCEP] = porCEP[c.codigoCEP] || []).push(c);
        });
        Object.entries(porCEP).forEach(([cep, arr]) => {
            if (arr.length > 1) problemas.push({
                tipo: 'cep_duplicado',
                icono: '🔢',
                titulo: 'Código CEP repetido',
                detalle: `El CEP "${cep}" lo tienen ${arr.length} clientes`,
                clientes: arr
            });
        });

        // 3. Teléfonos duplicados
        const porTel = {};
        data.forEach(c => {
            const t = (c.telefono || '').replace(/\D/g, '');
            if (t.length < 7) return;
            (porTel[t] = porTel[t] || []).push(c);
        });
        Object.entries(porTel).forEach(([tel, arr]) => {
            if (arr.length > 1) problemas.push({
                tipo: 'tel_duplicado',
                icono: '📞',
                titulo: 'Teléfono repetido',
                detalle: `El teléfono "${tel}" lo tienen ${arr.length} clientes`,
                clientes: arr
            });
        });

        // 4. Coordenadas GPS idénticas (posible error de copiado)
        const porCoord = {};
        data.forEach(c => {
            if (!c.estados.gps) return;
            const key = c.coordenadas.replace(/\s/g, '');
            (porCoord[key] = porCoord[key] || []).push(c);
        });
        Object.entries(porCoord).forEach(([co, arr]) => {
            if (arr.length > 1) problemas.push({
                tipo: 'gps_duplicado',
                icono: '📍',
                titulo: 'Coordenadas GPS idénticas',
                detalle: `${arr.length} clientes comparten la misma ubicación`,
                clientes: arr
            });
        });

        // 5. Nombres MUY parecidos (posible mismo cliente escrito distinto)
        const yaReportados = new Set();
        for (let i = 0; i < data.length; i++) {
            for (let j = i + 1; j < data.length; j++) {
                const a = data[i], b = data[j];
                const na = normNombre(a.nombreComercial), nb = normNombre(b.nombreComercial);
                if (na === nb) continue; // ya cubierto por duplicado exacto
                const sim = similitud(a.nombreComercial, b.nombreComercial);
                if (sim >= 0.82) {
                    const key = [a.id, b.id].sort().join('|');
                    if (yaReportados.has(key)) continue;
                    yaReportados.add(key);
                    problemas.push({
                        tipo: 'nombre_parecido',
                        icono: '🔍',
                        titulo: 'Nombres muy parecidos',
                        detalle: `"${a.nombreComercial}" vs "${b.nombreComercial}" (${Math.round(sim*100)}% similar)`,
                        clientes: [a, b]
                    });
                }
            }
        }

        // 6. Cliente donde el nombre comercial y personal están invertidos o iguales
        data.forEach(c => {
            if (c.nombrePersonal && normNombre(c.nombreComercial) === normNombre(c.nombrePersonal)) {
                problemas.push({
                    tipo: 'nombre_igual',
                    icono: '⚠️',
                    titulo: 'Nombre comercial = personal',
                    detalle: `"${c.nombreComercial}" tiene el mismo nombre comercial y personal`,
                    clientes: [c]
                });
            }
        });

        return problemas;
    }


    // ── VISTA PRINCIPAL: ANALISTA DE CLIENTES POR DATOS ──
    async function showAnalistaClientesDatos() {
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-3 pt-6 w-full max-w-3xl mx-auto">
                <div class="bg-white rounded-xl shadow-lg overflow-hidden p-3 sm:p-4">
                    ${cabeceraCard('Clientes por Datos', 'Estado de datos, documentos, última compra y errores', 'cdBack')}

                    <!-- Sub-vistas -->
                    <div class="grid grid-cols-2 gap-1.5 mb-3">
                        <button id="cdVistaEstado" class="py-2 rounded-md text-[11px] font-semibold border border-transparent text-white transition" style="background:#16305C">Datos y Compra</button>
                        <button id="cdVistaErrores" class="py-2 rounded-md text-[11px] font-semibold border transition bg-white text-gray-600 border-gray-300 hover:border-gray-400">Errores</button>
                    </div>

                    <div id="cdLoading" class="text-center py-10 text-gray-400 text-sm">Cargando datos...</div>

                    <!-- FILTROS (estado de datos) -->
                    <div id="cdFiltrosEstado" class="hidden bg-gray-50 border border-gray-200 rounded-lg p-2 mb-3 space-y-2">
                        <input type="text" id="cdBuscar" placeholder="Buscar cliente..." class="w-full text-xs border border-cyan-300 rounded p-1.5 outline-none">
                        <!-- Chips de ZONA (multi-selección) -->
                        <div>
                            <div class="flex items-center justify-between mb-1">
                                <span class="text-[9px] font-bold text-cyan-700 uppercase">Zonas (toca para marcar varias)</span>
                                <button id="cdZonasReset" class="text-[9px] text-gray-400 hover:text-gray-600 underline">Todas</button>
                            </div>
                            <div id="cdZonaChips" class="flex flex-wrap gap-1 max-h-24 overflow-y-auto"></div>
                        </div>
                        <!-- Barra de chips de datos (3 estados: neutro / con / sin) -->
                        <div>
                            <div class="flex items-center justify-between mb-1">
                                <span class="text-[9px] font-bold text-cyan-700 uppercase">Datos (toca: con ✓ / sin ✗ / apagado)</span>
                                <button id="cdChipsReset" class="text-[9px] text-gray-400 hover:text-gray-600 underline">Limpiar</button>
                            </div>
                            <div id="cdChips" class="flex flex-wrap gap-1"></div>
                        </div>
                        <!-- Filtro por COMPRA (dirección + período) -->
                        <div class="border-t border-cyan-200 pt-2">
                            <span class="text-[9px] font-bold text-cyan-700 uppercase block mb-1">Compra (opcional)</span>
                            <div class="grid grid-cols-2 gap-1.5">
                                <select id="cdCompraDir" class="text-xs border border-cyan-300 rounded p-1.5 bg-white outline-none">
                                    <option value="off">Sin filtro de compra</option>
                                    <option value="con">Con compra en...</option>
                                    <option value="sin">Sin compra en...</option>
                                </select>
                                <select id="cdCompraRango" class="text-xs border border-cyan-300 rounded p-1.5 bg-white outline-none" disabled>
                                    <option value="semanaActual">la semana actual</option>
                                    <option value="semanaAnterior">la semana anterior</option>
                                    <option value="15">los últimos 15 días</option>
                                    <option value="30">el último mes (30 días)</option>
                                    <option value="nunca">nunca han comprado</option>
                                </select>
                            </div>
                        </div>
                        <div class="grid grid-cols-2 gap-1.5">
                            <select id="cdOrden" class="text-xs border border-cyan-300 rounded p-1.5 bg-white outline-none">
                                <option value="nombre">Orden: nombre</option>
                                <option value="completitud">Menos completos primero</option>
                                <option value="zona">Por zona</option>
                                <option value="compra">Por última compra</option>
                            </select>
                            <button id="cdCompartir" class="text-xs text-white rounded-md px-3 py-1.5 font-semibold shadow hover:opacity-90 transition" style="background:${AZUL}">Exportar Excel</button>
                        </div>
                    </div>

                    <!-- Resumen -->
                    <div id="cdResumen" class="hidden text-[11px] text-gray-600 mb-2 bg-gray-50 rounded p-2 border border-gray-200"></div>

                    <!-- Contenido -->
                    <div id="cdContenido" class="hidden"></div>
                </div>
            </div>`;

        document.getElementById('cdBack').addEventListener('click', window.showAdministracionMenu);
        document.getElementById('cdVistaEstado').addEventListener('click', () => setCdVista('estado'));
        document.getElementById('cdVistaErrores').addEventListener('click', () => setCdVista('errores'));

        // Cargar todos los datos necesarios
        document.getElementById('cdLoading').innerHTML = '<svg class="animate-spin h-6 w-6 mx-auto mb-2 text-cyan-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path></svg>Cargando clientes, documentos y compras...';
        await Promise.all([loadClientes(), loadUsers(), loadADC(), loadArchivosCategorias()]);
        await loadUltimaCompra();
        _cliDatosData = construirDatosClientes();

        // Zonas disponibles (para los chips de zona)
        _cdZonasDisponibles = [...new Set(_cliDatosData.map(c => c.zona).filter(Boolean))].sort();
        _cdZonasSel = new Set();        // vista estado
        _cdZonasCompraSel = new Set();  // vista última compra

        // Listeners de filtros
        let deb = null;
        document.getElementById('cdBuscar').addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(renderCdEstado, 180); });
        renderCdChips();
        renderCdZonaChips('estado');
        document.getElementById('cdChipsReset').addEventListener('click', () => {
            _cdChipEstados = {}; renderCdChips(); renderCdEstado();
        });
        document.getElementById('cdZonasReset').addEventListener('click', () => {
            _cdZonasSel.clear(); renderCdZonaChips('estado'); renderCdEstado();
        });
        document.getElementById('cdOrden').addEventListener('change', renderCdEstado);
        // Filtro de compra fusionado: al elegir dirección se habilita el período
        document.getElementById('cdCompraDir').addEventListener('change', (e) => {
            document.getElementById('cdCompraRango').disabled = (e.target.value === 'off');
            renderCdEstado();
        });
        document.getElementById('cdCompraRango').addEventListener('change', renderCdEstado);
        document.getElementById('cdCompartir').addEventListener('click', () => exportarExcelDatos('estado'));

        setCdVista('estado');
    }

    function setCdVista(vista) {
        _cliDatosVista = vista;
        document.getElementById('cdLoading').classList.add('hidden');
        const on = 'py-2 rounded-md text-[11px] font-semibold border border-transparent text-white transition';
        const off = 'py-2 rounded-md text-[11px] font-semibold border transition bg-white text-gray-600 border-gray-300 hover:border-gray-400';
        const bEstado = document.getElementById('cdVistaEstado');
        const bErrores = document.getElementById('cdVistaErrores');
        bEstado.className = vista === 'estado' ? on : off;
        bErrores.className = vista === 'errores' ? on : off;
        bEstado.style.background = vista === 'estado' ? AZUL : '';
        bErrores.style.background = vista === 'errores' ? AZUL : '';

        document.getElementById('cdFiltrosEstado').classList.toggle('hidden', vista !== 'estado');

        if (vista === 'estado') renderCdEstado();
        else renderCdErrores();
    }


    // Chip de estado ✅/❌
    function chipEstado(ok, label) {
        return `<span class="inline-flex items-center gap-0.5 text-[9px] px-1 py-0.5 rounded ${ok ? 'bg-green-100 text-green-700' : 'bg-red-50 text-red-400'}">${ok ? '✅' : '❌'} ${label}</span>`;
    }

    // Dibuja los chips de ZONA (multi-selección). destino: 'estado' | 'compra'
    function renderCdZonaChips(destino) {
        const contId = destino === 'compra' ? 'cdZonaCompraChips' : 'cdZonaChips';
        const cont = document.getElementById(contId);
        if (!cont) return;
        const sel = destino === 'compra' ? _cdZonasCompraSel : _cdZonasSel;
        cont.innerHTML = _cdZonasDisponibles.map(z => {
            const on = sel.has(z);
            const cls = on ? 'text-white border-transparent' : 'bg-white text-gray-500 border-gray-300';
            const sty = on ? ` style="background:${AZUL}"` : '';
            return `<button class="cd-zona-chip text-[10px] font-bold px-2 py-1 rounded-full border transition ${cls}"${sty} data-zona="${escHTML(z.replace(/"/g,'&quot;'))}">${escHTML(z)}</button>`;
        }).join('') || '<span class="text-[10px] text-gray-400">Sin zonas</span>';
        cont.querySelectorAll('.cd-zona-chip').forEach(el => el.addEventListener('click', () => {
            const z = el.dataset.zona;
            if (sel.has(z)) sel.delete(z); else sel.add(z);
            renderCdZonaChips(destino);
            if (destino === 'compra') renderCdCompra(); else renderCdEstado();
        }));
    }

    // Dibuja los chips-filtro con color según su estado (0 apagado, 1 con ✓, 2 sin ✗)
    function renderCdChips() {
        const cont = document.getElementById('cdChips');
        if (!cont) return;
        cont.innerHTML = CD_CHIPS.map(ch => {
            const est = _cdChipEstados[ch.key] || 0;
            let cls, txt;
            if (est === 1) { cls = 'bg-green-600 text-white border-green-600'; txt = '✓ ' + ch.label; }
            else if (est === 2) { cls = 'bg-red-500 text-white border-red-500'; txt = '✗ ' + ch.label; }
            else { cls = 'bg-white text-gray-500 border-gray-300'; txt = ch.label; }
            return `<button class="cd-chip text-[11px] font-bold px-2 py-1 rounded-full border transition ${cls}" data-key="${escHTML(ch.key)}">${escHTML(txt)}</button>`;
        }).join('');
        cont.querySelectorAll('.cd-chip').forEach(el => el.addEventListener('click', () => {
            const k = el.dataset.key;
            _cdChipEstados[k] = ((_cdChipEstados[k] || 0) + 1) % 3; // 0→1→2→0
            renderCdChips();
            renderCdEstado();
        }));
    }

    function filtrarEstado() {
        const term = (document.getElementById('cdBuscar')?.value || '').toLowerCase().trim();
        const orden = document.getElementById('cdOrden')?.value || 'nombre';

        let lista = _cliDatosData.slice();
        if (term) lista = lista.filter(c => c.nombreComercial.toLowerCase().includes(term) || (c.nombrePersonal || '').toLowerCase().includes(term));
        if (_cdZonasSel.size) lista = lista.filter(c => _cdZonasSel.has(c.zona));

        // Aplicar chips marcables (se combinan todos con AND)
        CD_CHIPS.forEach(ch => {
            const est = _cdChipEstados[ch.key] || 0;
            if (est === 0) return;
            const quiereCon = est === 1;
            lista = lista.filter(c => {
                const tiene = ch.key === 'retencion' ? c.aplicaRetencion : c.estados[ch.key];
                return quiereCon ? tiene : !tiene;
            });
        });

        // Filtro por COMPRA (dirección con/sin + período), se combina con AND
        const dir = document.getElementById('cdCompraDir')?.value || 'off';
        if (dir !== 'off') {
            const rango = document.getElementById('cdCompraRango')?.value || 'semanaActual';
            // Límites de la semana calendario (lunes 00:00 → domingo 23:59)
            const rangoSemana = (cuantasAtras) => {
                const hoy = new Date();
                const dow = (hoy.getDay() + 6) % 7; // 0 = lunes ... 6 = domingo
                const lunes = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - dow - (cuantasAtras * 7));
                const finDomingo = new Date(lunes.getFullYear(), lunes.getMonth(), lunes.getDate() + 7); // exclusivo
                return { desde: lunes, hasta: finDomingo };
            };
            lista = lista.filter(c => {
                const d = c.diasSinComprar; // null = nunca compró
                const fecha = c.ultimaCompra;  // Date o null

                // Semana calendario: se compara la FECHA de la última compra contra el rango
                if (rango === 'semanaActual' || rango === 'semanaAnterior') {
                    const { desde, hasta } = rangoSemana(rango === 'semanaActual' ? 0 : 1);
                    const comproEnEsaSemana = fecha && fecha >= desde && fecha < hasta;
                    return dir === 'con' ? comproEnEsaSemana : !comproEnEsaSemana;
                }

                if (rango === 'nunca') {
                    // "con compra + nunca" no tiene sentido → vacío; "sin compra + nunca" = los que nunca compraron
                    return dir === 'sin' ? (d === null) : false;
                }
                const limite = parseInt(rango, 10);
                if (dir === 'con') {
                    // Compró dentro del período (días sin comprar <= límite)
                    return d !== null && d <= limite;
                } else {
                    // Sin compra en el período (nunca, o más días que el límite)
                    return d === null || d > limite;
                }
            });
        }

        if (orden === 'completitud') lista.sort((a, b) => a.completitud - b.completitud || a.nombreComercial.localeCompare(b.nombreComercial));
        else if (orden === 'zona') lista.sort((a, b) => (a.zona || '').localeCompare(b.zona || '') || a.nombreComercial.localeCompare(b.nombreComercial));
        else if (orden === 'compra') lista.sort((a, b) => (b.diasSinComprar ?? 99999) - (a.diasSinComprar ?? 99999) || a.nombreComercial.localeCompare(b.nombreComercial));
        else lista.sort((a, b) => a.nombreComercial.localeCompare(b.nombreComercial));
        return lista;
    }

    function renderCdEstado() {
        const cont = document.getElementById('cdContenido');
        const resumen = document.getElementById('cdResumen');
        cont.classList.remove('hidden');
        resumen.classList.remove('hidden');

        const lista = filtrarEstado();
        const total = _cliDatosData.length;
        const sinCep = _cliDatosData.filter(c => !c.estados.cep).length;
        const sinGps = _cliDatosData.filter(c => !c.estados.gps).length;
        const sinFoto = _cliDatosData.filter(c => !c.estados.foto).length;
        const sinDoc = _cliDatosData.filter(c => !c.estados.doc).length;
        const conAdc = _cliDatosData.filter(c => c.estados.adc).length;
        resumen.innerHTML = `<strong>${total}</strong> clientes · ${sinCep} sin CEP · ${sinGps} sin GPS · ${sinFoto} sin fotos · ${sinDoc} sin docs · ${conAdc} con ADC`;

        if (!lista.length) { cont.innerHTML = '<p class="text-center text-gray-400 py-6 text-sm">Ningún cliente coincide.</p>'; return; }

        cont.innerHTML = `<p class="text-[10px] text-gray-400 mb-1">${lista.length} cliente(s) · toca para ver la ficha</p>
            <div id="cdCards" class="space-y-1.5 max-h-[52vh] overflow-y-auto">
            ${lista.map(c => `
                <div class="border border-gray-200 rounded-lg p-2 hover:bg-cyan-50 cursor-pointer cd-card" data-id="${escHTML(c.id)}">
                    <div class="flex items-center justify-between gap-2">
                        <div class="min-w-0">
                            <div class="font-bold text-gray-800 text-xs truncate">${escHTML(c.nombreComercial)}</div>
                            <div class="text-[10px] text-gray-400 truncate">${escHTML(c.nombrePersonal || '—')}${c.zona ? escHTML(' · ' + c.zona) : ''}</div>
                        </div>
                        <div class="shrink-0 text-right">
                            <div class="text-[10px] font-bold ${c.completitud === 100 ? 'text-green-600' : c.completitud >= 60 ? 'text-amber-600' : 'text-red-500'}">${escHTML(c.completitud)}%</div>
                            <div class="text-[9px] ${c.diasSinComprar === null ? 'text-gray-400' : c.diasSinComprar > 21 ? 'text-red-500' : c.diasSinComprar >= 15 ? 'text-amber-600' : 'text-gray-500'}">${c.diasSinComprar === null ? 'sin compras' : escHTML('compró hace ' + c.diasSinComprar + 'd')}</div>
                        </div>
                    </div>
                    <div class="flex flex-wrap gap-1 mt-1.5">
                        ${chipEstado(c.estados.cep, 'CEP')}${chipEstado(c.estados.gps, 'GPS')}${chipEstado(c.estados.adc, 'ADC')}${chipEstado(c.estados.doc, 'Doc')}${chipEstado(c.estados.foto, 'Foto')}${chipEstado(c.estados.tel, 'Tel')}${c.aplicaRetencion ? '<span class="inline-flex items-center text-[9px] px-1 py-0.5 rounded bg-blue-100 text-blue-700">Ret</span>' : ''}
                    </div>
                </div>`).join('')}
            </div>`;
        cont.querySelectorAll('.cd-card').forEach(el =>
            el.addEventListener('click', () => mostrarFichaCliente(el.dataset.id)));
    }

    function renderCdCompra() {
        const cont = document.getElementById('cdContenido');
        const resumen = document.getElementById('cdResumen');
        cont.classList.remove('hidden');
        resumen.classList.remove('hidden');

        const rango = document.getElementById('cdRangoCompra')?.value || '7';

        let lista = _cliDatosData.slice();
        if (_cdZonasCompraSel.size) lista = lista.filter(c => _cdZonasCompraSel.has(c.zona));

        // Filtrar por rango de días sin comprar
        lista = lista.filter(c => {
            if (rango === 'nunca') return c.diasSinComprar === null;
            if (c.diasSinComprar === null) return rango === 'mas21'; // nunca compró = más de 21
            if (rango === '7') return c.diasSinComprar >= 7;
            if (rango === '15') return c.diasSinComprar >= 15;
            if (rango === '21') return c.diasSinComprar >= 21;
            if (rango === 'mas21') return c.diasSinComprar > 21;
            return true;
        });
        lista.sort((a, b) => (b.diasSinComprar || 99999) - (a.diasSinComprar || 99999));

        resumen.innerHTML = `<strong>${lista.length}</strong> cliente(s) coinciden con el filtro de última compra`;

        if (!lista.length) { cont.innerHTML = '<p class="text-center text-gray-400 py-6 text-sm">Ningún cliente en este rango.</p>'; return; }

        cont.innerHTML = `<p class="text-[10px] text-gray-400 mb-1">${lista.length} cliente(s)</p>
            <div id="cdCards" class="space-y-1.5 max-h-[52vh] overflow-y-auto">
            ${lista.map(c => {
                const dias = c.diasSinComprar;
                const txt = dias === null ? 'Nunca ha comprado' : `Hace ${dias} día(s)`;
                const col = dias === null ? 'text-gray-400' : dias > 21 ? 'text-red-600' : dias >= 15 ? 'text-amber-600' : 'text-gray-600';
                const fecha = c.ultimaCompra ? c.ultimaCompra.toLocaleDateString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', year: '2-digit' }) : '—';
                return `<div class="border border-gray-200 rounded-lg p-2 hover:bg-cyan-50 cursor-pointer cd-card" data-id="${escHTML(c.id)}">
                    <div class="flex items-center justify-between gap-2">
                        <div class="min-w-0">
                            <div class="font-bold text-gray-800 text-xs truncate">${escHTML(c.nombreComercial)}</div>
                            <div class="text-[10px] text-gray-400 truncate">${escHTML(c.zona || '—')}${c.telefono ? escHTML(' · ' + c.telefono) : ''}</div>
                        </div>
                        <div class="shrink-0 text-right">
                            <div class="text-[11px] font-bold ${col}">${escHTML(txt)}</div>
                            <div class="text-[9px] text-gray-400">últ: ${fecha}</div>
                        </div>
                    </div>
                </div>`;
            }).join('')}
            </div>`;
        cont.querySelectorAll('.cd-card').forEach(el =>
            el.addEventListener('click', () => mostrarFichaCliente(el.dataset.id)));
    }

    function renderCdErrores() {
        const cont = document.getElementById('cdContenido');
        const resumen = document.getElementById('cdResumen');
        cont.classList.remove('hidden');
        resumen.classList.remove('hidden');

        const problemas = detectarErroresClientes();
        resumen.innerHTML = problemas.length
            ? `Se encontraron <strong>${problemas.length}</strong> posible(s) coincidencia(s) o error(es)`
            : '✅ No se encontraron errores ni coincidencias sospechosas';

        if (!problemas.length) { cont.innerHTML = '<p class="text-center text-green-600 py-6 text-sm">✅ Todo en orden. Sin duplicados ni errores detectados.</p>'; return; }

        // Agrupar por tipo
        cont.innerHTML = `<div class="space-y-2 max-h-[55vh] overflow-y-auto">
            ${problemas.map(p => `
                <div class="border border-amber-200 bg-amber-50 rounded-lg p-2">
                    <div class="flex items-center gap-1.5 mb-1">
                        <span>${escHTML(p.icono)}</span>
                        <span class="font-bold text-xs text-amber-800">${escHTML(p.titulo)}</span>
                    </div>
                    <div class="text-[11px] text-gray-600 mb-1.5">${escHTML(p.detalle)}</div>
                    <div class="flex flex-wrap gap-1">
                        ${p.clientes.map(c => `<button class="text-[10px] bg-white border border-amber-300 rounded px-1.5 py-0.5 hover:bg-amber-100 cd-err-cli" data-id="${escHTML(c.id)}">${escHTML(c.nombreComercial)}${c.zona ? escHTML(' · ' + c.zona) : ''}</button>`).join('')}
                    </div>
                </div>`).join('')}
            </div>`;
        cont.querySelectorAll('.cd-err-cli').forEach(el =>
            el.addEventListener('click', () => mostrarFichaCliente(el.dataset.id)));
    }


    // ── FICHA PROFESIONAL DEL CLIENTE ──
    function mostrarFichaCliente(id) {
        const c = _cliDatosData.find(x => x.id === id);
        if (!c) return;
        document.getElementById('cdFichaOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'cdFichaOverlay';
        ov.className = 'fixed inset-0 z-[9998] bg-black/50 flex items-center justify-center p-4';

        const fila = (label, valor, ok) => `
            <div class="flex items-center justify-between py-1.5 border-b border-gray-100">
                <span class="text-[11px] text-gray-500">${label}</span>
                <span class="text-xs font-semibold ${ok === false ? 'text-red-400' : 'text-gray-800'} text-right">${escHTML(valor)}</span>
            </div>`;

        const fecha = c.ultimaCompra ? c.ultimaCompra.toLocaleDateString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: 'long', year: 'numeric' }) : 'Sin registro';
        const diasTxt = c.diasSinComprar === null ? '—' : `hace ${c.diasSinComprar} día(s)`;

        // Saldo de vacíos (si tiene)
        const vaciosArr = Object.entries(c.saldoVacios || {}).filter(([k, v]) => v && v !== 0);
        const vaciosTxt = vaciosArr.length ? vaciosArr.map(([k, v]) => `${k}: ${v}`).join(', ') : 'Sin deuda de envases';

        ov.innerHTML = `
            <div class="bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden max-h-[88vh] flex flex-col">
                <div id="cdFichaCapturable" class="overflow-y-auto">
                    <div class="bg-gradient-to-r from-cyan-600 to-cyan-700 text-white px-4 py-3">
                        <div class="font-bold text-base">${escHTML(c.nombreComercial)}</div>
                        <div class="text-xs opacity-90">${escHTML(c.nombrePersonal || 'Sin nombre personal')}</div>
                        <div class="mt-1.5 inline-flex items-center gap-1 text-[10px] bg-white/20 px-2 py-0.5 rounded-full">
                            Completitud de datos: <strong>${escHTML(c.completitud)}%</strong>
                        </div>
                    </div>
                    <div class="p-4">
                        <div class="grid grid-cols-2 gap-1.5 mb-3">
                            ${chipEstadoGrande(c.estados.cep, 'CEP')}
                            ${chipEstadoGrande(c.estados.gps, 'GPS')}
                            ${chipEstadoGrande(c.estados.adc, 'ADC')}
                            ${chipEstadoGrande(c.estados.doc, 'Documentos')}
                            ${chipEstadoGrande(c.estados.foto, 'Fotos')}
                            ${chipEstadoGrande(c.estados.tel, 'Teléfono')}
                        </div>
                        <div class="bg-gray-50 rounded-lg p-3">
                            ${fila('Zona / Sector', c.zona || 'No asignada', !!c.zona)}
                            ${fila('Teléfono', c.telefono || 'Sin teléfono', c.estados.tel)}
                            ${fila('Código CEP', c.codigoCEP || 'No registrado', c.estados.cep)}
                            ${fila('Coordenadas', c.estados.gps ? c.coordenadas : 'Sin GPS', c.estados.gps)}
                            ${fila('Aplica retención', c.aplicaRetencion ? 'Sí' : 'No', true)}
                            ${fila('Envases (vacíos)', vaciosTxt, true)}
                            ${fila('Última compra', fecha + ' (' + diasTxt + ')', c.diasSinComprar === null ? false : true)}
                        </div>
                    </div>
                </div>
                <div class="p-3 border-t shrink-0 flex gap-2">
                    <button id="cdFichaImg" class="flex-1 py-2 bg-[#16305C] text-white rounded font-bold text-sm hover:bg-[#0F2346] transition">📤 Compartir</button>
                    <button id="cdFichaCerrar" class="flex-1 py-2 bg-gray-100 text-gray-600 rounded font-bold text-sm">Cerrar</button>
                </div>
            </div>`;
        document.body.appendChild(ov);
        ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
        document.getElementById('cdFichaCerrar').addEventListener('click', () => ov.remove());
        document.getElementById('cdFichaImg').addEventListener('click', () => capturarYCompartir(document.getElementById('cdFichaCapturable'), `Ficha_${c.nombreComercial.replace(/[\s/]/g,'_')}`));
    }

    function chipEstadoGrande(ok, label) {
        return `<div class="flex items-center gap-1.5 p-1.5 rounded ${ok ? 'bg-green-50' : 'bg-red-50'}">
            <span>${ok ? '✅' : '❌'}</span>
            <span class="text-[11px] font-semibold ${ok ? 'text-green-700' : 'text-red-500'}">${label}</span>
        </div>`;
    }

    // ── COMPARTIR IMAGEN DE LA LISTA (por zona/filtro) ──
    // Exporta la lista filtrada a Excel bien estructurado
    async function exportarExcelDatos(modo) {
        if (!(await window.asegurarLibreria('xlsx'))) return;
        let lista, hojaNombre, headers, filas;
        const fmtFecha = (d) => d ? d.toLocaleDateString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
        const si = (b) => b ? 'Sí' : 'No';

        {
            lista = filtrarEstado();
            hojaNombre = 'Datos y compra';
            headers = ['#', 'Nombre Comercial', 'Nombre Personal', 'Zona', 'Documento/RIF', 'Correo', 'Teléfono', 'CEP',
                       'GPS', 'ADC', 'Documentos', 'Fotos', 'Retención', 'Coordenadas', 'Completitud %', 'Última compra', 'Días sin comprar'];
            filas = lista.map((c, i) => [
                i + 1, c.nombreComercial, c.nombrePersonal || '', c.zona || '',
                c.documento || 'FALTA', c.correo || 'FALTA', c.telefono || '',
                c.estados.cep ? c.codigoCEP : 'FALTA',
                si(c.estados.gps), si(c.estados.adc), si(c.estados.doc), si(c.estados.foto),
                si(c.aplicaRetencion), c.coordenadas || '', c.completitud,
                c.ultimaCompra ? fmtFecha(c.ultimaCompra) : 'Nunca',
                c.diasSinComprar === null ? 'Nunca compró' : c.diasSinComprar
            ]);
        }

        if (!lista.length) { _showModal('Aviso', 'No hay clientes para exportar con este filtro.'); return; }

        try {
            const hoy = new Date();
            const fechaStr = `${hoy.getFullYear()}-${String(hoy.getMonth()+1).padStart(2,'0')}-${String(hoy.getDate()).padStart(2,'0')}`;

            // Encabezado con título antes de la tabla
            const zonasTxt = _cdZonasSel.size ? [..._cdZonasSel].join(', ') : 'Todas las zonas';
            const aoa = [
                ['DISTRIBUIDORA CASTILLO YAÑEZ - ' + hojaNombre.toUpperCase()],
                ['Fecha: ' + hoy.toLocaleDateString('es-VE', { timeZone: 'America/Caracas' }), 'Zonas: ' + zonasTxt, 'Total: ' + lista.length + ' clientes'],
                [],
                headers,
                ...filas
            ];
            const ws = XLSX.utils.aoa_to_sheet(aoa);

            // Anchos de columna
            const anchos = headers.map((h, idx) => {
                if (idx === 0) return { wch: 4 };
                if (idx === 1) return { wch: 32 };
                if (idx === 2) return { wch: 22 };
                if (h === 'Documento/RIF') return { wch: 18 };
                if (h === 'Correo') return { wch: 26 };
                if (h === 'Coordenadas') return { wch: 24 };
                return { wch: 14 };
            });
            ws['!cols'] = anchos;

            // Combinar el título en la primera fila
            ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: headers.length - 1 } }];

            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, hojaNombre.slice(0, 31));
            XLSX.writeFile(wb, `Clientes_${hojaNombre.replace(/\s/g,'_')}_${fechaStr}.xlsx`);
        } catch (e) {
            console.error('Error exportando Excel:', e);
            _showModal('Error', 'No se pudo generar el Excel.');
        }
    }

    // Captura un elemento y lo comparte/descarga como PNG
    async function capturarYCompartir(elemento, nombreArchivo) {
        try {
            const canvas = await html2canvas(elemento, { scale: 2, backgroundColor: '#ffffff' });
            canvas.toBlob(async (blob) => {
                if (!blob) return;
                const file = new File([blob], `${nombreArchivo}.png`, { type: 'image/png' });
                if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
                    try { await navigator.share({ files: [file], title: nombreArchivo }); return; } catch (e) { if (e && e.name !== 'AbortError') console.error('Administración: no se pudo compartir el archivo.', e); }
                }
                // Fallback: descargar
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url; a.download = `${nombreArchivo}.png`;
                a.click();
                URL.revokeObjectURL(url);
            }, 'image/png');
        } catch (e) {
            console.error('Error al capturar imagen:', e);
            _showModal('Error', 'No se pudo generar la imagen.');
        }
    }

})();
// redeploy trigger 1783190804
