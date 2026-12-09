(function() {
    let _db, _userId, _userRole, _appId, _mainContent, _floatingControls, _showMainMenu, _showModal, _collection, _getDocs, _doc, _setDoc, _getDoc, _query, _where, _limit, _orderBy, _deleteDoc;

    const PUBLIC_DATA_ID = window.AppConfig.PUBLIC_DATA_ID;
    const CXC_COLLECTION_PATH = `artifacts/${PUBLIC_DATA_ID}/public/data/cxc`;
    const TASAS_COLLECTION_PATH = `artifacts/${PUBLIC_DATA_ID}/public/data/tasas_bcv`;
    
    const LS_KEY_DATE = 'cxc_local_date'; // Mantenemos la fecha en LocalStorage (es pequeña)

    // Variables de Estado
    let _cxcDataCache = null;
    let _tasasCache = {}; 

    // --- MANEJO DE INDEXEDDB (Base de datos local potente) ---
    const DB_NAME = 'DistCastilloDB';
    const STORE_NAME = 'cxc_store';
    const DB_VERSION = 1;

    function openDB() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onerror = (event) => reject("Error abriendo DB local: " + event.target.errorCode);
            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME);
                }
            };
            request.onsuccess = (event) => resolve(event.target.result);
        });
    }

    async function saveToLocalDB(data) {
        try {
            const db = await openDB();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction([STORE_NAME], "readwrite");
                const store = transaction.objectStore(STORE_NAME);
                const request = store.put(data, 'clients_data'); // Guardamos todo bajo una llave
                request.onsuccess = () => resolve();
                request.onerror = (e) => reject(e.target.error);
            });
        } catch (e) {
            console.error("Error guardando en IndexedDB:", e);
        }
    }

    async function loadFromLocalDB() {
        try {
            const db = await openDB();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction([STORE_NAME], "readonly");
                const store = transaction.objectStore(STORE_NAME);
                const request = store.get('clients_data');
                request.onsuccess = () => resolve(request.result);
                request.onerror = (e) => reject(e.target.error);
            });
        } catch (e) {
            console.warn("No se pudo leer IndexedDB (quizás primera vez):", e);
            return null;
        }
    }
    // ---------------------------------------------------------

    window.initCXC = function(dependencies) {
        _db = dependencies.db;
        _userId = dependencies.userId;
        _userRole = dependencies.userRole;
        _appId = dependencies.appId;
        _mainContent = dependencies.mainContent;
        _floatingControls = dependencies.floatingControls;
        _showMainMenu = dependencies.showMainMenu;
        _showModal = dependencies.showModal;
        _collection = dependencies.collection;
        _getDocs = dependencies.getDocs;
        _doc = dependencies.doc;
        _setDoc = dependencies.setDoc;
        _getDoc = dependencies.getDoc;
        _query = dependencies.query;
        _where = dependencies.where;
        _limit = dependencies.limit;
        _orderBy = dependencies.orderBy;
        _deleteDoc = dependencies.deleteDoc;
        
        console.log("Módulo CXC inicializado (Desglose Estricto según Excel). Public ID:", PUBLIC_DATA_ID);
    };

    window.showCXCView = async function() {
        if (_floatingControls) _floatingControls.classList.add('hidden');
        
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4 pt-6 w-full max-w-4xl mx-auto">
                <div class="bg-white rounded-xl shadow-lg min-h-[80vh] flex flex-col overflow-hidden">
                    ${window.Comun.cabecera('Cuentas por Cobrar', 'Deudas, abonos y recibos de los clientes', 'backToMenuBtn')}
                    <div class="p-3 sm:p-4 flex flex-col flex-grow overflow-hidden">
                    <!-- Tasa del día y acciones de administrador. En el teléfono la
                         tasa va arriba y los dos botones comparten la línea de abajo. -->
                    <div class="mb-3 flex flex-wrap items-center gap-2">
                        <button id="cxcTasaBcvDisplay" class="flex items-baseline gap-1.5 hover:opacity-80 transition cursor-pointer" title="Toca para ver el calendario de tasas">
                            <span class="text-[10px] font-bold tracking-wide text-gray-500">BCV</span>
                            <span class="text-xl font-bold leading-none" style="color:#16305C">-----</span>
                            <span class="text-[10px] font-semibold text-gray-500">--/--/--</span>
                        </button>
                        <span id="dataStatusLabel" class="text-[10px] font-semibold ml-auto" style="color:#16305C"></span>
                    </div>

                    ${window.esAdmin() ? `
                    <div class="mb-3 flex gap-2">
                        <button id="manageTasasBtn" class="flex-1 px-3 py-2 text-white rounded-md shadow hover:opacity-90 text-xs font-semibold flex items-center justify-center gap-1 transition" style="background:#16305C">
                            Tasas BCV
                        </button>
                        <button id="updateCXCBtn" class="flex-1 px-3 py-2 text-white rounded-md shadow hover:opacity-90 text-xs font-semibold flex items-center justify-center gap-1 transition" style="background:#16305C">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
                            Cargar Excel CXC
                        </button>
                        <input type="file" id="fileInput" accept=".xlsx, .xls" class="hidden">
                    </div>
                    ` : ''}

                    <div class="mb-4 relative">
                        <input type="text" id="clientSearch" placeholder="Buscar cliente..." class="w-full px-4 py-2.5 border border-gray-300 rounded-lg shadow-sm focus:ring-2 focus:ring-orange-500 outline-none pl-10 text-base">
                        <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5 absolute left-3 top-3 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                    </div>

                    <div id="cxcListContainer" class="flex-grow overflow-y-auto border border-gray-200 rounded-lg bg-gray-50 p-2 space-y-2.5">
                        <p class="text-center text-gray-500 py-10 animate-pulse font-medium">Cargando datos...</p>
                    </div>
                    </div>
                </div>
            </div>
        `;

        document.getElementById('backToMenuBtn').addEventListener('click', _showMainMenu);

        // Mostrar la tasa BCV de hoy bajo el título + clic abre el calendario (solo lectura)
        (async () => {
            const disp = document.getElementById('cxcTasaBcvDisplay');
            if (disp && window.htmlTasaHoyBCV) {
                disp.innerHTML = await window.htmlTasaHoyBCV(
                    'text-xl font-bold leading-none text-[#16305C]', 'text-[10px] font-semibold text-gray-500');
                disp.addEventListener('click', () => {
                    if (window.abrirCalendarioTasas) window.abrirCalendarioTasas(() => window.showCXCView());
                });
            }
        })();
        
        if (window.esAdmin()) {
            document.getElementById('manageTasasBtn').addEventListener('click', showTasasBCVManagementView);
            const btn = document.getElementById('updateCXCBtn');
            const input = document.getElementById('fileInput');
            btn.addEventListener('click', () => {
                input.value = ''; 
                input.click();
            });
            input.addEventListener('change', handleFileUpload);
        }

        let _cxcSearchDebounce = null;
        document.getElementById('clientSearch').addEventListener('input', (e) => {
            clearTimeout(_cxcSearchDebounce);
            _cxcSearchDebounce = setTimeout(() => renderCXCList(e.target.value), 200);
        });

        loadTasasBCV();
        await syncAndLoadData();
    };

    // --- GESTIÓN DE TASAS BCV ---
    async function loadTasasBCV() {
        try {
            const tasasRef = _collection(_db, TASAS_COLLECTION_PATH);
            const q = _query(tasasRef);
            const snap = await _getDocs(q);
            _tasasCache = {};
            snap.forEach(doc => { _tasasCache[doc.id] = doc.data().rate; });
        } catch (e) { console.error("Error cargando tasas:", e); }
    }

    // ═══════════════════════════════════════════════════════════
    // TASAS BCV — Vista tipo CALENDARIO
    // ═══════════════════════════════════════════════════════════
    let _calYear, _calMonth; // mes/año actualmente visible en el calendario
    let _calSoloLectura = false; // true = vista de solo lectura (no admin)
    let _calVolverFn = null;     // función de "Volver" personalizada

    async function showTasasBCVManagementView(opciones) {
        opciones = opciones || {};
        _calSoloLectura = !!opciones.soloLectura;
        _calVolverFn = opciones.volver || null;
        const hoy = new Date();
        _calYear  = hoy.getFullYear();
        _calMonth = hoy.getMonth(); // 0-11

        // Asegurar que las tasas estén cargadas (si se abre sin pasar por CXC)
        if (!_tasasCache || Object.keys(_tasasCache).length === 0) {
            try { await loadTasasBCV(); } catch (e) { console.error('CXC: no se pudieron cargar las tasas del BCV.', e); }
        }

        const btnVolver = _calSoloLectura && _calVolverFn
            ? `<button id="calVolverBtn" class="px-3 py-1.5 bg-gray-400 text-white text-sm rounded hover:bg-gray-500 font-bold transition">Volver</button>`
            : `<button onclick="window.showCXCView()" class="px-3 py-1.5 bg-gray-400 text-white text-sm rounded hover:bg-gray-500 font-bold transition">Volver</button>`;

        _mainContent.innerHTML = `
            <div class="p-3 pt-8 w-full max-w-lg mx-auto">
                <div class="bg-white/95 backdrop-blur-sm p-4 sm:p-6 rounded-lg shadow-xl">
                    <div class="flex items-center justify-between mb-4">
                        <h2 class="text-xl font-bold text-gray-800 flex items-center gap-2">Tasas BCV${_calSoloLectura ? ' <span class="text-[10px] bg-gray-200 text-gray-500 px-1.5 py-0.5 rounded font-bold uppercase">Solo lectura</span>' : ''}</h2>
                        ${btnVolver}
                    </div>
                    <p class="text-xs text-gray-500 mb-4">${_calSoloLectura ? 'Consulta los valores históricos de la tasa BCV. Los días con tasa aparecen resaltados.' : 'Toca un día para registrar o editar su tasa. Los días con tasa aparecen resaltados.'}</p>

                    <!-- Navegación de mes -->
                    <div class="flex items-center justify-between mb-3 bg-gray-50 rounded-lg p-2 border border-gray-200">
                        <button id="calPrev" class="w-9 h-9 flex items-center justify-center rounded-full hover:bg-gray-200 text-gray-700 font-black text-lg transition">‹</button>
                        <div class="text-center">
                            <div id="calMonthLabel" class="font-black text-gray-800 text-base capitalize"></div>
                        </div>
                        <button id="calNext" class="w-9 h-9 flex items-center justify-center rounded-full hover:bg-gray-200 text-gray-700 font-black text-lg transition">›</button>
                    </div>

                    <!-- Cabecera de días -->
                    <div class="grid grid-cols-7 gap-1 mb-1">
                        ${['D','L','M','M','J','V','S'].map(d => `<div class="text-center text-[10px] font-black text-gray-400 uppercase py-1">${d}</div>`).join('')}
                    </div>

                    <!-- Grilla del calendario -->
                    <div id="calGrid" class="grid grid-cols-7 gap-1"></div>

                    <!-- Resumen del mes -->
                    <div id="calResumen" class="mt-4 pt-3 border-t border-gray-200 text-xs text-gray-500 text-center"></div>

                    <button id="calHoy" class="w-full mt-3 bg-purple-100 text-purple-700 py-2 rounded-lg hover:bg-purple-200 font-bold text-sm transition">Ir al mes actual</button>
                </div>
            </div>
        `;

        document.getElementById('calPrev').addEventListener('click', () => cambiarMesCalendario(-1));
        document.getElementById('calNext').addEventListener('click', () => cambiarMesCalendario(1));
        document.getElementById('calHoy').addEventListener('click', () => {
            const h = new Date();
            _calYear = h.getFullYear(); _calMonth = h.getMonth();
            renderCalendario();
        });
        const volverBtn = document.getElementById('calVolverBtn');
        if (volverBtn && _calVolverFn) volverBtn.addEventListener('click', _calVolverFn);

        renderCalendario();
    }

    function cambiarMesCalendario(delta) {
        _calMonth += delta;
        if (_calMonth < 0)  { _calMonth = 11; _calYear--; }
        if (_calMonth > 11) { _calMonth = 0;  _calYear++; }
        renderCalendario();
    }

    function _fechaISO(y, m, d) {
        return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }

    function renderCalendario() {
        const grid  = document.getElementById('calGrid');
        const label = document.getElementById('calMonthLabel');
        if (!grid || !label) return;

        const nombreMes = new Date(_calYear, _calMonth, 1)
            .toLocaleDateString('es-ES', { timeZone: 'America/Caracas', month: 'long', year: 'numeric' });
        label.textContent = nombreMes;

        const primerDia   = new Date(_calYear, _calMonth, 1).getDay(); // 0=Dom
        const diasEnMes    = new Date(_calYear, _calMonth + 1, 0).getDate();
        const hoyISO       = _fechaISO(new Date().getFullYear(), new Date().getMonth(), new Date().getDate());

        let html = '';
        // Celdas vacías antes del primer día
        for (let i = 0; i < primerDia; i++) html += `<div></div>`;

        let conTasa = 0;
        for (let d = 1; d <= diasEnMes; d++) {
            const iso   = _fechaISO(_calYear, _calMonth, d);
            const tasa  = _tasasCache[iso];
            const tiene = tasa !== undefined && tasa !== null;
            if (tiene) conTasa++;
            const esHoy = iso === hoyISO;

            html += `
                <button data-iso="${iso}" data-dia="${d}"
                    class="cal-day relative flex flex-col items-center justify-center rounded-lg py-1.5 transition
                        ${tiene ? 'bg-purple-600 text-white shadow-sm hover:bg-purple-700' : 'bg-gray-50 text-gray-700 hover:bg-gray-200'}
                        ${esHoy && !tiene ? 'ring-2 ring-purple-400' : ''}
                        ${esHoy && tiene ? 'ring-2 ring-yellow-300' : ''}">
                    <span class="text-sm font-bold leading-none">${d}</span>
                    ${tiene
                        ? `<span class="text-[8px] font-semibold leading-none mt-0.5 opacity-90">${Number(tasa).toFixed(4)}</span>`
                        : `<span class="text-[9px] leading-none mt-0.5 text-gray-300">—</span>`}
                </button>`;
        }
        grid.innerHTML = html;

        grid.querySelectorAll('.cal-day').forEach(btn => {
            btn.addEventListener('click', () => abrirEditorTasa(btn.dataset.iso));
        });

        const resumen = document.getElementById('calResumen');
        if (resumen) {
            resumen.innerHTML = conTasa > 0
                ? `<span class="font-bold text-purple-700">${conTasa}</span> día(s) con tasa registrada este mes`
                : 'Sin tasas registradas este mes';
        }
    }

    function abrirEditorTasa(iso) {
        const existente = _tasasCache[iso];
        const [y, m, d] = iso.split('-');
        const fechaLegible = new Date(parseInt(y), parseInt(m) - 1, parseInt(d))
            .toLocaleDateString('es-ES', { timeZone: 'America/Caracas', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

        document.getElementById('tasaEditorOverlay')?.remove();
        const overlay = document.createElement('div');
        overlay.id = 'tasaEditorOverlay';
        overlay.className = 'fixed inset-0 z-[9998] bg-black/50 flex items-center justify-center p-4';

        // MODO SOLO LECTURA: solo muestra el valor, sin editar
        if (_calSoloLectura) {
            overlay.innerHTML = `
                <div class="bg-white w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
                    <div class="bg-purple-600 text-white px-4 py-3">
                        <div class="text-xs opacity-80 uppercase tracking-wider">Tasa BCV</div>
                        <div class="font-bold text-base capitalize">${fechaLegible}</div>
                    </div>
                    <div class="p-6 text-center">
                        ${existente !== undefined && existente !== null
                            ? `<div class="text-3xl font-black text-purple-800">${Number(existente).toFixed(4)}</div><div class="text-xs text-gray-500 mt-1">Bs / USD</div>`
                            : `<div class="text-2xl font-black text-gray-300">-----</div><div class="text-xs text-gray-400 mt-1">Sin tasa registrada ese día</div>`}
                    </div>
                    <div class="p-3 border-t"><button id="tasaVerCerrar" class="w-full py-2.5 bg-gray-100 text-gray-600 font-bold rounded-lg hover:bg-gray-200 transition text-sm">Cerrar</button></div>
                </div>`;
            document.body.appendChild(overlay);
            overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
            document.getElementById('tasaVerCerrar').addEventListener('click', () => overlay.remove());
            return;
        }

        overlay.innerHTML = `
            <div class="bg-white w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
                <div class="bg-purple-600 text-white px-4 py-3">
                    <div class="text-xs opacity-80 uppercase tracking-wider">Tasa BCV</div>
                    <div class="font-bold text-base capitalize">${fechaLegible}</div>
                </div>
                <div class="p-5">
                    <label class="block text-xs font-bold text-gray-600 mb-1 uppercase tracking-wider">Valor (Bs/USD):</label>
                    <input type="number" id="tasaEditorInput" step="0.0001" inputmode="decimal"
                        value="${existente !== undefined ? existente : ''}"
                        placeholder="0.0000"
                        class="w-full p-3 border-2 border-purple-200 rounded-lg text-lg font-bold text-purple-900 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none text-center">
                    <div class="flex gap-2 mt-4">
                        ${existente !== undefined ? `
                        <button id="tasaEditorDelete" class="px-4 py-2.5 bg-red-100 text-red-700 font-bold rounded-lg hover:bg-red-200 transition text-sm">Borrar</button>` : ''}
                        <button id="tasaEditorCancel" class="flex-1 px-4 py-2.5 bg-gray-100 text-gray-600 font-bold rounded-lg hover:bg-gray-200 transition text-sm">Cancelar</button>
                        <button id="tasaEditorSave" class="flex-1 px-4 py-2.5 bg-green-600 text-white font-bold rounded-lg hover:bg-green-700 transition text-sm">Guardar</button>
                    </div>
                </div>
            </div>`;
        document.body.appendChild(overlay);

        const input = document.getElementById('tasaEditorInput');
        input.focus();
        input.select();

        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
        document.getElementById('tasaEditorCancel').addEventListener('click', () => overlay.remove());

        document.getElementById('tasaEditorSave').addEventListener('click', async () => {
            const rate = parseFloat(input.value);
            if (isNaN(rate) || rate <= 0) {
                input.classList.add('border-red-400', 'ring-2', 'ring-red-300');
                input.focus();
                return;
            }
            const btn = document.getElementById('tasaEditorSave');
            btn.textContent = 'Guardando...'; btn.disabled = true;
            try {
                await _setDoc(_doc(_db, TASAS_COLLECTION_PATH, iso), { rate });
                _tasasCache[iso] = rate;
                overlay.remove();
                renderCalendario();
            } catch (err) {
                _showModal('Error', err.message);
                btn.textContent = 'Guardar'; btn.disabled = false;
            }
        });

        const delBtn = document.getElementById('tasaEditorDelete');
        if (delBtn) {
            delBtn.addEventListener('click', async () => {
                delBtn.textContent = '...'; delBtn.disabled = true;
                try {
                    await _deleteDoc(_doc(_db, TASAS_COLLECTION_PATH, iso));
                    delete _tasasCache[iso];
                    overlay.remove();
                    renderCalendario();
                } catch (err) {
                    _showModal('Error', err.message);
                    delBtn.textContent = 'Borrar'; delBtn.disabled = false;
                }
            });
        }
    }


    // --- SINCRONIZACIÓN Y CARGA DE DATOS ---
    async function syncAndLoadData() {
        const statusLabel = document.getElementById('dataStatusLabel');
        
        const localData = await loadFromLocalDB();
        const localDateStr = localStorage.getItem(LS_KEY_DATE);
        
        if (localData) {
            _cxcDataCache = localData;
            updateUI(localDateStr ? new Date(localDateStr) : new Date());
            if (statusLabel) statusLabel.textContent = "Datos locales (verificando...)";
        }

        try {
            const metaRef = _doc(_db, CXC_COLLECTION_PATH, 'metadata');
            const metaSnap = await _getDoc(metaRef);
            
            if (metaSnap.exists()) {
                const serverDate = metaSnap.data().updatedAt ? metaSnap.data().updatedAt.toDate() : null;
                const localDate = localDateStr ? new Date(localDateStr) : new Date(0);

                if (serverDate && serverDate > localDate) {
                    if (statusLabel) statusLabel.textContent = "Descargando actualización...";
                    
                    const listRef = _doc(_db, CXC_COLLECTION_PATH, 'list');
                    const listSnap = await _getDoc(listRef);

                    if (listSnap.exists()) {
                        const data = listSnap.data();
                        _cxcDataCache = data.clients || [];
                        
                        await saveToLocalDB(_cxcDataCache);
                        localStorage.setItem(LS_KEY_DATE, serverDate.toISOString());
                        
                        if (statusLabel) statusLabel.textContent = "Datos actualizados.";
                        updateUI(serverDate);
                    }
                } else {
                    if (statusLabel) statusLabel.textContent = "Al día.";
                }
            }
        } catch (error) {
            console.error("Error conectando al servidor:", error);
            if (!localData) {
                renderError("Sin conexión y sin datos locales.");
            } else if (statusLabel) {
                statusLabel.textContent = "Offline (datos guardados).";
            }
        }
    }

    function updateUI(dateObj) {
        const label = document.getElementById('lastUpdateLabel');
        if (label && dateObj) label.textContent = `Fecha datos: ${dateObj.toLocaleDateString()} ${dateObj.toLocaleTimeString()}`;
        renderCXCList();
    }

    function renderError(msg) {
        const container = document.getElementById('cxcListContainer');
        if(container) container.innerHTML = `<p class="text-center text-red-500 py-10 font-medium">${msg}</p>`;
    }

    function renderCXCList(searchTerm = '') {
        const container = document.getElementById('cxcListContainer');
        if (!container) return; 

        if (!_cxcDataCache || _cxcDataCache.length === 0) {
            container.innerHTML = `<p class="text-center text-gray-500 py-10">Lista vacía o cargando...</p>`;
            return;
        }

        const term = searchTerm.toLowerCase().replace(/\u00A0/g, ' ');
        let filtered = _cxcDataCache.filter(c => c.name.toLowerCase().replace(/\u00A0/g, ' ').includes(term));
        filtered.sort((a, b) => a.name.localeCompare(b.name));

        const totalMatches = filtered.length;
        if (totalMatches > 50 && term.length === 0) filtered = filtered.slice(0, 50);

        if (filtered.length === 0) {
            container.innerHTML = `<p class="text-center text-gray-500 py-4 text-sm font-medium">No se encontraron clientes.</p>`;
            return;
        }

        const availableDates = Object.keys(_tasasCache).sort();
        const latestDate = availableDates.length > 0 ? availableDates[availableDates.length - 1] : null;
        const currentRate = latestDate ? _tasasCache[latestDate] : 0;

        let html = '';
        filtered.forEach((client) => {
            const amount = client.amount || 0;
            const amountClass = amount > 0 ? 'text-red-600' : 'text-green-600';
            const amountLabel = amount > 0 ? 'Deuda' : 'Saldo a Favor';
            const bgClass = amount > 0 ? 'bg-white' : 'bg-green-50';
            const safeName = client.name.replace(/'/g, "\\'").replace(/"/g, '&quot;');
            
            let bsTotalHtml = '';
            if (currentRate > 0 && amount !== 0) {
                const bsTotal = amount * currentRate;
                bsTotalHtml = `<p class="text-[11px] text-gray-500 font-semibold leading-tight mt-0.5">Bs. ${bsTotal.toLocaleString('es-VE', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</p>`;
            }

            html += `
                <div class="${bgClass} p-3 rounded-lg shadow-sm border border-gray-200 flex flex-col gap-2">
                    <div class="flex justify-between items-start">
                        <div class="max-w-[65%]">
                            <h3 class="font-bold text-gray-800 text-base leading-tight break-words">${client.name}</h3>
                        </div>
                        <div class="text-right">
                            <p class="text-[9px] text-gray-500 uppercase font-bold tracking-wider">${amountLabel}</p>
                            <p class="text-xl font-bold ${amountClass} leading-none mt-0.5">$${Math.abs(amount).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</p>
                            ${bsTotalHtml}
                        </div>
                    </div>
                    
                    <div class="flex gap-2 mt-0.5">
                        <button onclick="window.cxcModule.showClientDetailsByName('${safeName}')" 
                            class="flex-1 py-1.5 bg-blue-600 text-white font-semibold rounded hover:bg-blue-700 active:bg-blue-800 transition flex justify-center items-center gap-1.5 text-xs">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
                            Detalle
                        </button>
                        <button onclick="window.cxcModule.handleShareClientHistory('${safeName}')" 
                            class="flex-1 py-1.5 bg-orange-500 text-white font-semibold rounded hover:bg-orange-600 active:bg-orange-700 transition flex justify-center items-center gap-1.5 text-xs">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" /></svg>
                            Compartir
                        </button>
                    </div>
                </div>
            `;
        });
        container.innerHTML = html;
    }

    function showClientDetailsByName(clientName) {
        const client = _cxcDataCache.find(c => c.name === clientName);
        if (!client) return;

        const safeClientName = client.name.replace(/'/g, "\\'").replace(/"/g, '&quot;');
        const safePersonName = (client.personName || '').replace(/'/g, "\\'").replace(/"/g, '&quot;');
        let rowsHTML = '';
        
        // 1. EXTRAER TRANSACCIONES
        const allTxs = client.transactions || [];
        
        // 2. MATEMÁTICA EXACTA BASADA EN EXCEL
        const deudaTotal = client.amount || 0;
        
        // Extraemos las consignaciones para sumarlas. IMPORTANTE: Las dejamos también en el array 
        // original (allTxs) para que el historial muestre EXACTAMENTE lo que dice el Excel en orden cronológico.
        const consigTxs = allTxs.filter(t => t.type === 'C');
        const totalConsignado = consigTxs.reduce((sum, t) => sum + t.amount, 0);
        
        const totalFacturado = deudaTotal - totalConsignado;

        // Retención pendiente = suma neta de toda la columna retención (todas las filas).
        // Positivas (generadas en ventas) menos negativas (compensadas por el cliente).
        // Solo se muestra si el cliente TIENE historial de retenciones.
        const tieneRetencion = allTxs.some(t => (t.retencion || 0) !== 0);
        const retencionPendiente = allTxs.reduce((sum, t) => sum + (t.retencion || 0), 0);

        if (allTxs.length > 0) {
            // Ordenadas por FECHA REAL, de la más reciente a la más antigua
            const reversedTransactions = ordenarPorFechaDesc(allTxs);
            
            reversedTransactions.forEach(t => {
                const reten = t.retencion || 0;
                // Para ventas con retención, el monto FACTURADO es deuda + retención
                const facturado = (t.type === 'F') ? (t.amount + reten) : t.amount;
                const amountClass = facturado > 0 ? 'text-red-600' : 'text-green-600';
                const sign = facturado > 0 ? '+' : '';

                let typeLabel = t.type;
                let actionButton = '';
                let bsAmountHtml = '';
                let retenHtml = '';

                if (t.type === 'F') {
                    typeLabel = 'Venta';
                    // El botón busca por el FACTURADO (deuda + retención) para que el ticket coincida
                    actionButton = `
                        <button onclick="window.cxcModule.searchSaleDetails('${safeClientName}', '${t.date}', ${facturado}, '${safePersonName}')" 
                            class="p-1 bg-blue-100 text-blue-700 rounded-full border border-blue-200 hover:bg-blue-200 flex-shrink-0 transition-colors ml-1" title="Ver Detalle de Venta">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                        </button>
                    `;
                    // Recuadro de detalle: retención y neto (el facturado ya se ve grande arriba)
                    if (reten > 0) {
                        const neto = t.amount;
                        retenHtml = `<div class="text-[10px] text-gray-500 font-normal leading-snug mt-1 text-right bg-gray-50 rounded px-1.5 py-0.5 border border-gray-200 inline-block">Retención: <span class="font-bold text-purple-700">-$${reten.toFixed(2)}</span> · Neto: <span class="font-bold text-gray-700">$${neto.toFixed(2)}</span></div>`;
                    }
                } else if (t.type === 'T') typeLabel = 'Transf';
                else if (t.type === 'E') typeLabel = 'Efectivo';
                else if (t.type === 'R') typeLabel = 'Retenc';
                else if (t.type === '%') typeLabel = 'Dscto';
                else if (t.type === 'C') { 
                    typeLabel = 'Consignación';
                    // Nota: Aquí quitamos la lupa individual para las consignaciones.
                    // Ahora la lupa de consignación estará UNIFICADA arriba.
                    actionButton = ``;
                }

                if (t.type === 'T' || t.type === 'E') {
                    const parts = t.date.split('/');
                    if (parts.length === 3) {
                        const day = parts[0].padStart(2, '0');
                        const month = parts[1].padStart(2, '0');
                        const year = parts[2];
                        const isoDate = `${year}-${month}-${day}`;
                        
                        const rate = _tasasCache[isoDate];
                        if (rate) {
                            const absAmount = Math.abs(t.amount);
                            const bsVal = absAmount * rate;
                            bsAmountHtml = `<div class="text-[9px] text-gray-400 font-normal leading-none mt-1 text-right">Tasa: ${rate.toFixed(4)}</div><div class="text-[11px] text-gray-500 font-bold leading-tight text-right">Bs. ${bsVal.toLocaleString('es-VE', {minimumFractionDigits: 2})}</div>`;
                        } else {
                            bsAmountHtml = `<div class="text-[9px] text-gray-400 italic mt-1 text-right">Sin tasa registrada</div>`;
                        }
                    }
                }

                rowsHTML += `
                    <tr class="border-b hover:bg-gray-50 text-sm">
                        <td class="py-2 px-2 text-gray-600 whitespace-nowrap align-top text-xs">${t.date}</td>
                        <td class="py-2 px-2 font-medium align-top text-xs ${t.type === 'C' ? 'text-orange-700' : ''}">${typeLabel}</td>
                        <td class="py-2 px-2 align-top text-right">
                            <div class="flex justify-end items-center">
                                <span class="${t.type === 'C' ? 'text-orange-600' : amountClass} font-bold text-sm">${sign}$${facturado.toFixed(2)}</span>
                                ${actionButton}
                            </div>
                            ${retenHtml}
                            ${bsAmountHtml}
                        </td>
                    </tr>
                `;
            });
        } else {
            // Cliente sin historial (nuevo punto de partida tras cuadre de cuentas).
            // Puede tener deuda pero sin movimientos registrados.
            const msgVacio = deudaTotal !== 0
                ? 'Sin movimientos en el historial. La deuda mostrada es el saldo inicial (nuevo punto de partida).'
                : 'Sin movimientos registrados.';
            rowsHTML = `<tr><td colspan="3" class="p-4 text-center text-gray-500 text-sm">${msgVacio}</td></tr>`;
        }

        const modalHTML = `
            <div class="text-left">
                <div class="bg-white border border-gray-200 p-4 rounded-lg mb-4 shadow-sm">
                    <p class="text-[10px] text-gray-500 uppercase tracking-wider font-bold mb-1">Resumen de Cuenta</p>
                    <h2 class="text-xl font-black text-gray-800 leading-tight mb-4">${client.name}</h2>
                    
                    <div class="space-y-3">
                        <div class="flex justify-between items-center bg-gray-50 p-2 rounded border border-gray-200">
                            <span class="font-bold text-gray-700 text-sm">${tieneRetencion ? 'DEUDA NETA:' : 'DEUDA TOTAL:'}</span>
                            <span class="font-black text-xl ${deudaTotal > 0 ? 'text-red-600' : 'text-green-600'}">
                                $${deudaTotal.toLocaleString('en-US', {minimumFractionDigits: 2})}
                            </span>
                        </div>
                        ${tieneRetencion ? `
                        <div class="flex justify-between items-center bg-purple-50 p-2 rounded border border-purple-200">
                            <span class="font-bold text-purple-800 text-sm">Retención Pendiente:</span>
                            <span class="font-black text-lg ${retencionPendiente > 0 ? 'text-purple-700' : (retencionPendiente < 0 ? 'text-green-600' : 'text-gray-500')}">
                                $${retencionPendiente.toLocaleString('en-US', {minimumFractionDigits: 2})}
                            </span>
                        </div>` : ''}
                        
                        ${totalConsignado > 0 ? `
                        <div class="flex justify-between items-center px-2">
                            <span class="font-bold text-gray-600 text-sm">Venta Facturada:</span>
                            <span class="font-bold text-lg text-slate-700">$${totalFacturado.toLocaleString('en-US', {minimumFractionDigits: 2})}</span>
                        </div>
                        
                        <div class="flex justify-between items-center bg-orange-50 p-2 rounded border border-orange-200">
                            <span class="font-bold text-orange-800 text-sm">Consignación:</span>
                            <div class="flex items-center gap-2">
                                <span class="font-black text-lg text-orange-600">$${totalConsignado.toLocaleString('en-US', {minimumFractionDigits: 2})}</span>
                                <button onclick="window.cxcModule.searchConsolidatedConsignments('${safeClientName}')" class="bg-orange-200 hover:bg-orange-300 text-orange-800 rounded-full p-1.5 shadow-sm transition" title="Ver detalle de consignaciones">
                                    <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                                </button>
                            </div>
                        </div>
                        ` : ''}
                    </div>
                </div>

                <!-- SIMULADOR DE ABONO -->
                <div class="bg-emerald-50 border border-emerald-200 p-3 rounded-lg mb-4 shadow-sm">
                    <div class="flex items-center justify-between mb-2">
                        <p class="text-[11px] text-emerald-800 uppercase tracking-wider font-bold">Simulador de Pago</p>
                        <span class="text-[9px] text-gray-400">solo cálculo, no modifica el CXC</span>
                    </div>
                    <div class="flex gap-2 items-stretch">
                        <div class="flex-1">
                            <input type="number" id="simAbonoBs" inputmode="decimal" placeholder="Monto en Bs."
                                   oninput="window.cxcModule.simularAbono(${deudaTotal})"
                                   class="w-full text-sm border border-emerald-300 rounded p-2 outline-none focus:ring-2 focus:ring-emerald-400">
                        </div>
                        <button onclick="document.getElementById('simAbonoBs').value='';window.cxcModule.simularAbono(${deudaTotal})"
                                class="px-3 bg-gray-100 text-gray-500 rounded text-xs font-bold hover:bg-gray-200 transition">Limpiar</button>
                    </div>
                    <div id="simAbonoResultado" class="mt-2 text-xs text-gray-500">Ingresa el monto en bolívares del abono para ver cómo quedaría la deuda.</div>
                </div>
                
                <h3 class="font-bold text-gray-700 mb-1 px-1 text-xs uppercase tracking-wider">Historial del Excel</h3>
                <div class="overflow-y-auto max-h-[45vh] border rounded bg-white shadow-sm">
                    <table class="w-full text-left border-collapse">
                        <thead class="bg-gray-200/80 backdrop-blur-sm sticky top-0 z-10">
                            <tr>
                                <th class="py-1.5 px-2 text-[10px] text-gray-600 font-bold uppercase w-1/4 border-b border-gray-300">FECHA</th>
                                <th class="py-1.5 px-2 text-[10px] text-gray-600 font-bold uppercase w-1/4 border-b border-gray-300">TIPO</th>
                                <th class="py-1.5 px-2 text-[10px] text-gray-600 font-bold uppercase text-right w-1/2 border-b border-gray-300">MONTO / DETALLE</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHTML}</tbody>
                    </table>
                </div>
            </div>
        `;
        _showModal('Estado de Cuenta', modalHTML, null, 'Cerrar');
    }

    // HELPER: Normalizador estricto para comparar textos ignorando acentos y mayúsculas
    function normalizeStr(str) {
        if (!str) return '';
        // Reemplaza non-breaking spaces (\xa0) y otros espacios unicode por espacio normal
        // antes de normalizar, para evitar que clientes del Excel con \xa0 no sean encontrados
        return str
            .replace(/[\u00A0\u200B\u200C\u200D\uFEFF\t]/g, ' ')
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9 ]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    // Puntaje de coincidencia entre el nombre del CXC y el de una venta.
    // 0 = no coincide. Evita que clientes distintos que comparten la primera
    // palabra (ej. "BODEGA DE ORO" vs "BODEGA GREYSI") se confundan entre sí.
    function puntajeNombreCliente(nombreCXC, nombreVenta) {
        const a = normalizeStr(nombreCXC);
        const b = normalizeStr(nombreVenta);
        if (!a || !b) return 0;
        if (a === b) return 100;                       // coincidencia exacta
        if (a.includes(b) || b.includes(a)) {
            // Uno contiene al otro: solo vale si la parte común es sustancial
            // ("bodega" suelto NO alcanza; "bodega greysi jauregui" sí).
            const corto = a.length < b.length ? a : b;
            return corto.length >= 8 ? 80 : 0;
        }
        // Comparar por palabras significativas (ignora "de", "la", "el"...)
        const ta = a.split(' ').filter(t => t.length > 2);
        const tb = b.split(' ').filter(t => t.length > 2);
        if (!ta.length || !tb.length) return 0;
        const comunes = ta.filter(t => tb.includes(t)).length;
        const ratio = comunes / Math.max(ta.length, tb.length);
        return ratio >= 0.7 ? Math.round(ratio * 70) : 0;
    }
    const PUNTAJE_MINIMO_NOMBRE = 60;

    // ─────────────────────────────────────────────────────────────────────────
    // LUPA DE CONSIGNACIONES
    // ─────────────────────────────────────────────────────────────────────────
    // El CXC y el sistema no siempre registran las consignaciones igual:
    //   · A veces el CXC ACUMULA en una sola fila varias consignaciones que en el
    //     sistema son tickets distintos (ej. VERIHUZKA ARELLANO: fila C del 08/07
    //     por $77.97 = ticket 08/07 $42.00 + ticket 23/07 $35.97).
    //   · A veces el ticket se guardó como VENTA y el CXC lo marca como C.
    //   · A veces el monto del CXC no coincide con ningún ticket (devolución
    //     parcial, cambio de producto, error de transcripción).
    // Antes se buscaba cada fila C por su monto exacto (±$1) y ±2 días; si no
    // aparecía se descartaba en silencio y, si ninguna aparecía, se mostraba un
    // aviso genérico. Ahora se CONCILIA: monto exacto → suma de varios tickets →
    // ticket marcado como venta, y se muestra el desglose de lo que cuadró y lo
    // que no, para que la diferencia se vea en vez de "no se consigue".

    const _aFecha = (x) => {
        if (!x) return null;
        if (typeof x.toDate === 'function') return x.toDate();
        if (x instanceof Date) return x;
        if (typeof x.seconds === 'number') return new Date(x.seconds * 1000);
        const d = new Date(x);
        return isNaN(d.getTime()) ? null : d;
    };
    const _fmtFecha = (d) => d ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` : '—';
    const _esConsignacion = (v) => v && (v.tipoOperacion === 'consignacion' || v.origen === 'Consignación');
    const DIA_MS = 86400000;
    const TOLERANCIA_MONTO = 1.0;

    // Busca el subconjunto MÁS PEQUEÑO de registros cuya suma cuadra con el monto.
    // La cantidad de consignaciones por cliente es pequeña, así que la búsqueda
    // exhaustiva es instantánea; por seguridad se limita a 14 registros.
    function _subconjuntoQueSuma(registros, monto) {
        const lista = registros.slice(0, 14);
        let mejor = null;
        const total = 1 << lista.length;
        for (let mask = 1; mask < total; mask++) {
            let suma = 0, n = 0;
            for (let i = 0; i < lista.length; i++) if (mask & (1 << i)) { suma += lista[i].total; n++; }
            if (Math.abs(suma - monto) <= TOLERANCIA_MONTO && (!mejor || n < mejor.n)) mejor = { mask, n };
        }
        if (!mejor) return null;
        return lista.filter((_, i) => mejor.mask & (1 << i));
    }

    // filasC: transacciones C del CXC. registros: [{ total, fecha(Date), esConsig, ... }]
    // Devuelve, por cada fila, los registros del sistema que la explican.
    function _conciliarConsignaciones(filasC, registros) {
        const usados = new Set();
        const libres = (pred) => registros.filter(r => !usados.has(r) && pred(r));
        const filas = filasC
            .map(t => ({ tx: t, fecha: _fechaTx(t), monto: Math.abs(t.amount || 0), registros: [], modo: null }))
            .sort((a, b) => (a.fecha || 0) - (b.fecha || 0));
        const distanciaDias = (r, f) => (r.fecha && f) ? Math.abs(r.fecha - f) / DIA_MS : 9999;

        // 1) Un ticket de consignación con el mismo monto y fecha cercana (±10 días)
        filas.forEach(fila => {
            const cand = libres(r => r.esConsig && Math.abs(r.total - fila.monto) <= TOLERANCIA_MONTO && distanciaDias(r, fila.fecha) <= 10)
                .sort((a, b) => distanciaDias(a, fila.fecha) - distanciaDias(b, fila.fecha));
            if (cand.length) { fila.registros = [cand[0]]; fila.modo = 'exacto'; usados.add(cand[0]); }
        });

        // 2) Varios tickets de consignación que juntos suman el monto de la fila
        //    (el CXC acumula en la fila más antigua las consignaciones posteriores).
        filas.filter(f => !f.modo).forEach(fila => {
            const desde = fila.fecha ? fila.fecha.getTime() - 10 * DIA_MS : 0;
            const cand = libres(r => r.esConsig && (!r.fecha || r.fecha.getTime() >= desde))
                .sort((a, b) => distanciaDias(a, fila.fecha) - distanciaDias(b, fila.fecha));
            const sub = _subconjuntoQueSuma(cand, fila.monto);
            if (sub) { fila.registros = sub; fila.modo = sub.length > 1 ? 'suma' : 'otra_fecha'; sub.forEach(r => usados.add(r)); }
        });

        // 3) Un ticket guardado como VENTA con el mismo monto y casi la misma fecha
        filas.filter(f => !f.modo).forEach(fila => {
            const cand = libres(r => !r.esConsig && Math.abs(r.total - fila.monto) <= TOLERANCIA_MONTO && distanciaDias(r, fila.fecha) <= 3)
                .sort((a, b) => distanciaDias(a, fila.fecha) - distanciaDias(b, fila.fecha));
            if (cand.length) { fila.registros = [cand[0]]; fila.modo = 'como_venta'; usados.add(cand[0]); }
        });

        const sobrantes = registros.filter(r => r.esConsig && !usados.has(r));
        return { filas, sobrantes };
    }

    // Igual que la lupa de ventas: consulta datos de otros vendedores.
    async function searchConsolidatedConsignments(clientName) {
        if (window.requiereConexion && !window.requiereConexion('La búsqueda de consignaciones')) return;
        _showModal('Buscando', 'Consolidando inventario en consignación...', null, '', null, false);
        try {
            const client = _cxcDataCache.find(c => c.name === clientName);
            if (!client || !client.transactions) { _showModal('Aviso', 'No se encontró el cliente en el CXC cargado.'); return; }
            const cTxs = client.transactions.filter(t => t.type === 'C');
            if (cTxs.length === 0) {
                _showModal('Aviso', 'No hay consignaciones registradas para este cliente.');
                return;
            }
            const personName = client.personName || '';
            const puntaje = (nombreVenta) => Math.max(
                puntajeNombreCliente(clientName, nombreVenta),
                personName ? puntajeNombreCliente(personName, nombreVenta) : 0
            );

            let usuarios = [{ id: _userId, nombre: '' }];
            try {
                const usersSnap = await (window.getUsuariosSnapshot ? window.getUsuariosSnapshot() : _getDocs(_collection(_db, "users")));
                if (!usersSnap.empty) usuarios = usersSnap.docs.map(d => {
                    const u = d.data() || {};
                    return { id: d.id, nombre: `${u.nombre || ''} ${u.apellido || ''}`.trim() };
                });
            } catch (e) {
                console.error('CXC: no se pudo leer la lista de vendedores; la búsqueda queda limitada a este usuario.', e);
            }

            const fechasC = cTxs.map(_fechaTx).filter(Boolean);
            const minC = fechasC.length ? Math.min(...fechasC.map(d => d.getTime())) : Date.now() - 90 * DIA_MS;
            const maxC = fechasC.length ? Math.max(...fechasC.map(d => d.getTime())) : Date.now();

            let fuentesFallidas = 0;
            const registros = [];
            const vistos = new Set();
            // Un mismo ticket puede aparecer dos veces si el cierre se guardó duplicado:
            // se descarta por vendedor + fecha/hora del ticket + monto.
            const agregar = (v, uid, fechaCierre) => {
                if (!v) return;
                if (puntaje(v.clienteNombre) < PUNTAJE_MINIMO_NOMBRE) return;
                const fecha = _aFecha(v.fecha) || _aFecha(fechaCierre);
                const total = Math.abs(v.total || 0);
                const clave = `${uid}|${fecha ? fecha.getTime() : ''}|${total.toFixed(2)}`;
                if (vistos.has(clave)) return;
                vistos.add(clave);
                registros.push({ venta: v, total, fecha, esConsig: _esConsignacion(v), uid });
            };

            const leerRango = async (desde, hasta) => {
                for (const u of usuarios) {
                    try {
                        const ref = _collection(_db, `artifacts/${_appId}/users/${u.id}/cierres`);
                        const snap = await _getDocs(_query(ref, _where("fecha", ">=", desde), _where("fecha", "<=", hasta)));
                        snap.docs.forEach(d => {
                            const c = d.data();
                            (c.ventas || []).forEach(v => agregar(v, u.id, c.fecha));
                        });
                    } catch (e) {
                        fuentesFallidas++;
                        console.error('CXC: fallo al revisar los cierres de un vendedor al consolidar consignaciones.', u.id, e);
                    }
                }
            };

            // Ventas activas (aún sin cierre) de todos los vendedores
            for (const u of usuarios) {
                try {
                    const snap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${u.id}/ventas`));
                    snap.docs.forEach(d => agregar(d.data(), u.id, null));
                } catch (e) {
                    fuentesFallidas++;
                    console.error('CXC: fallo al revisar ventas activas al consolidar consignaciones.', u.id, e);
                }
            }

            // Paso 1: alrededor de las fechas del CXC (±10 días). Rápido.
            const desde = new Date(minC - 10 * DIA_MS);
            let hastaLeido = new Date(maxC + 11 * DIA_MS);
            await leerRango(desde, hastaLeido);
            let resultado = _conciliarConsignaciones(cTxs, registros);

            // Paso 2: si alguna fila no cuadró, puede que el CXC haya sumado en ella
            // consignaciones posteriores. Se amplía la búsqueda hasta hoy.
            if (resultado.filas.some(f => !f.modo) && hastaLeido < new Date()) {
                _showModal('Buscando', 'Ampliando la búsqueda de consignaciones posteriores...', null, '', null, false);
                await leerRango(new Date(hastaLeido.getTime() + 1), new Date());
                hastaLeido = new Date();
                resultado = _conciliarConsignaciones(cTxs, registros);
            }

            // ── Desglose para el usuario ──
            const nombreVendedor = (uid) => (usuarios.find(u => u.id === uid) || {}).nombre || 'Vendedor';
            const totalCXC = cTxs.reduce((s, t) => s + Math.abs(t.amount || 0), 0);
            const encontrados = resultado.filas.flatMap(f => f.registros);
            const totalSistema = encontrados.reduce((s, r) => s + r.total, 0);
            const pendientes = resultado.filas.filter(f => !f.modo);

            const etiquetaModo = {
                exacto:     '<span class="text-green-700 font-bold">✓ Cuadra</span>',
                suma:       '<span class="text-amber-700 font-bold">✓ Cuadra sumando varios tickets</span>',
                otra_fecha: '<span class="text-amber-700 font-bold">✓ Mismo monto, pero en otra fecha</span>',
                como_venta: '<span class="text-amber-700 font-bold">⚠ En el sistema está como VENTA</span>'
            };
            const filasHTML = resultado.filas.map(f => {
                const detalle = f.registros.length
                    ? f.registros.map(r => `${_fmtFecha(r.fecha)} · $${r.total.toFixed(2)} · ${nombreVendedor(r.uid)}`).join('<br>')
                    : '<span class="text-red-600 font-bold">✗ Ningún ticket del sistema cuadra con este monto</span>';
                return `<tr class="border-b align-top">
                    <td class="py-1.5 px-2 whitespace-nowrap">${_fmtFecha(f.fecha)}<br><b>$${f.monto.toFixed(2)}</b></td>
                    <td class="py-1.5 px-2">${f.modo ? etiquetaModo[f.modo] + '<br>' : ''}${detalle}</td>
                </tr>`;
            }).join('');
            const sobrantesHTML = resultado.sobrantes.length ? `
                <p class="mt-3 text-[11px] text-gray-600 font-bold uppercase">Otras consignaciones de este cliente en el sistema (no reflejadas como C en el CXC)</p>
                <p class="text-[11px] text-gray-500 mb-1">Pueden ser consignaciones ya facturadas o devueltas, o una diferencia con el CXC.</p>
                <ul class="text-xs text-gray-700 list-disc pl-5">
                    ${resultado.sobrantes.sort((a, b) => (a.fecha || 0) - (b.fecha || 0)).map(r => `<li>${_fmtFecha(r.fecha)} · $${r.total.toFixed(2)} · ${nombreVendedor(r.uid)}</li>`).join('')}
                </ul>` : '';
            const avisoFallos = fuentesFallidas
                ? `<p class="mt-2 text-xs text-red-700"><strong>Atención:</strong> no se pudieron revisar ${fuentesFallidas} fuente(s) de datos; puede faltar algún ticket. Revise la conexión y vuelva a intentarlo.</p>`
                : '';
            const resumenHTML = `
                <div class="text-left mt-3">
                    <div class="flex justify-between text-sm mb-1">
                        <span class="font-bold text-gray-700">Consignación en el CXC:</span><span class="font-black text-orange-600">$${totalCXC.toFixed(2)}</span>
                    </div>
                    <div class="flex justify-between text-sm mb-2">
                        <span class="font-bold text-gray-700">Encontrado en el sistema:</span>
                        <span class="font-black ${Math.abs(totalCXC - totalSistema) <= TOLERANCIA_MONTO ? 'text-green-700' : 'text-red-600'}">$${totalSistema.toFixed(2)}</span>
                    </div>
                    <div class="overflow-y-auto max-h-[30vh] border rounded">
                        <table class="w-full text-xs">
                            <thead class="bg-gray-100"><tr><th class="py-1 px-2 text-left">Fila C del CXC</th><th class="py-1 px-2 text-left">Ticket(s) en el sistema</th></tr></thead>
                            <tbody>${filasHTML}</tbody>
                        </table>
                    </div>
                    ${sobrantesHTML}
                    ${avisoFallos}
                </div>`;

            // Sin ningún ticket que cuadre: se muestra el desglose (no un aviso genérico)
            if (!encontrados.length) {
                _showModal(fuentesFallidas ? 'Búsqueda incompleta' : 'Consignación sin ticket que cuadre',
                    `<p class="text-sm text-gray-600 text-left">No se encontró ningún ticket del sistema que cuadre con la consignación del CXC de <b>${clientName}</b>.</p>${resumenHTML}`,
                    null, 'Cerrar');
                return;
            }

            // Productos consolidados de los tickets encontrados
            const allProducts = {};
            encontrados.forEach(r => {
                (r.venta.productos || []).forEach(p => {
                    if (!allProducts[p.id]) {
                        allProducts[p.id] = { ...p, cantidadVendida: { cj: 0, paq: 0, und: 0 }, totalUnidadesVendidas: 0 };
                    }
                    allProducts[p.id].cantidadVendida.cj  += (p.cantidadVendida?.cj  || 0);
                    allProducts[p.id].cantidadVendida.paq += (p.cantidadVendida?.paq || 0);
                    allProducts[p.id].cantidadVendida.und += (p.cantidadVendida?.und || 0);
                    allProducts[p.id].totalUnidadesVendidas += (p.totalUnidadesVendidas || 0);
                });
            });
            const finalProductsArray = Object.values(allProducts);

            const ventaFicticia = {
                cliente: { nombreComercial: clientName, nombrePersonal: '' },
                fecha: new Date(),
                total: totalSistema
            };

            const ticketHTML = window.ventasUI.getTicketHTML(
                ventaFicticia,
                finalProductsArray,
                {},
                'Resumen de Consignaciones Activas',
                'consignacion'
            );

            const tempDiv = document.createElement('div');
            tempDiv.style.position = 'absolute';
            tempDiv.style.left = '-9999px';
            tempDiv.style.top = '0';
            tempDiv.innerHTML = ticketHTML;
            document.body.appendChild(tempDiv);

            const ticketElement = tempDiv.querySelector('#temp-ticket-for-image') || tempDiv.firstElementChild;
            if (!ticketElement) {
                document.body.removeChild(tempDiv);
                _showModal('Inventario a Consignación', resumenHTML, null, 'Cerrar');
                return;
            }
            setTimeout(async () => {
                try {
                    const canvas = await html2canvas(ticketElement, { scale: 2 });
                    const dataUrl = canvas.toDataURL('image/png');
                    const avisoPendientes = pendientes.length
                        ? `<div class="mb-3 p-2 rounded bg-red-50 border border-red-200 text-xs text-red-800 text-left"><strong>Diferencia con el CXC:</strong> ${pendientes.length} fila(s) C no cuadran con ningún ticket. El resumen muestra solo lo encontrado ($${totalSistema.toFixed(2)} de $${totalCXC.toFixed(2)}).</div>`
                        : '';

                    const modalWrapper = `
                        ${avisoPendientes}
                        <div class="flex justify-center items-center w-full bg-gray-100 rounded p-1 mb-4 border border-gray-300">
                            <img src="${dataUrl}" class="w-full max-h-[50vh] object-contain shadow-sm rounded" alt="Recibo Consignaciones" />
                        </div>
                        <button id="btnCompartirReciboConsignacion" class="w-full py-3 bg-orange-600 hover:bg-orange-700 text-white font-bold rounded-lg shadow-lg transition-colors flex justify-center items-center gap-2">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" /></svg>
                            Compartir Resumen
                        </button>
                        ${resumenHTML}
                    `;
                    _showModal('Inventario a Consignación', modalWrapper, null, 'Cerrar');

                    const shareBtn = document.getElementById('btnCompartirReciboConsignacion');
                    if (shareBtn) {
                        shareBtn.onclick = async () => {
                            canvas.toBlob(async (blob) => {
                                if (!blob) return;
                                if (navigator.share) {
                                    try { await navigator.share({ files: [new File([blob], `Consignacion_${clientName.replace(/[\s/]/g, '_')}.png`, { type: "image/png" })], title: 'Consignación' }); } catch (e) { if (e && e.name !== 'AbortError') console.error('CXC: no se pudo compartir la imagen.', e); }
                                } else {
                                    const url = URL.createObjectURL(blob);
                                    const a = document.createElement('a'); a.href = url; a.download = "Consignacion.png"; a.click();
                                }
                            });
                        };
                    }
                } catch (e) {
                    console.error(e);
                    _showModal('Error', 'No se pudo generar la imagen del resumen.');
                } finally { document.body.removeChild(tempDiv); }
            }, 250);
        } catch (err) {
            console.error('CXC: error al consultar las consignaciones.', err);
            _showModal('Error', 'Error al consultar las consignaciones en la base de datos.');
        }
    }

    async function searchSaleDetails(clientName, dateStr, amount, personName = '') {
        // Busca en cierres y ventas de todos los vendedores: sin conexión devolvería
        // vacío y parecería que el recibo no existe.
        if (window.requiereConexion && !window.requiereConexion('La búsqueda del recibo original')) return;
        _showModal('Buscando', `Buscando el recibo original...`, null, '', null, false);
        // La venta pudo guardarse bajo la razón social ("LA VAQUERITA BURGUER") o el
        // nombre personal ("ALIRIO MONCADA"); se toma el mejor puntaje de ambos.
        const _puntajeNombre = (nombreVenta) => Math.max(
            puntajeNombreCliente(clientName, nombreVenta),
            personName ? puntajeNombreCliente(personName, nombreVenta) : 0
        );
        try {
            // 1. OBTENER USUARIOS
            let userIds = [_userId]; 
            try {
                const usersSnap = await (window.getUsuariosSnapshot ? window.getUsuariosSnapshot() : _getDocs(_collection(_db, "users")));
                if (!usersSnap.empty) {
                     userIds = usersSnap.docs.map(d => d.id);
                }
            } catch (permError) {
                console.warn("Búsqueda restringida: Buscará solo en sus registros por reglas de seguridad.");
            }

            // 2. PARSEO DE FECHAS ESTRICTO (LATAM: DD/MM/YYYY)
            let searchDate;
            const dateStrClean = dateStr.trim();
            const parts = dateStrClean.split(/[\/\-]/); 
            
            if (parts.length === 3) {
                let day = parseInt(parts[0], 10);
                let month = parseInt(parts[1], 10) - 1; 
                let year = parseInt(parts[2], 10);
                
                if (parts[0].length === 4) {
                    year = parseInt(parts[0], 10);
                    month = parseInt(parts[1], 10) - 1;
                    day = parseInt(parts[2], 10);
                } else if (year < 100) {
                    year += 2000;
                }
                searchDate = new Date(year, month, day);
            } else {
                searchDate = new Date(dateStrClean);
            }

            if (isNaN(searchDate.getTime())) {
                _showModal('Error', `Formato de fecha inválido para búsqueda: ${dateStr}`);
                return;
            }

            let foundVenta = null;
            // La venta de un cliente puede estar guardada como VARIOS registros dentro de un
            // mismo cierre (uno por rubro). Por eso se AGRUPAN las ventas por cliente dentro de
            // cada cierre y se compara la SUMA de sus totales contra el monto buscado.
            //
            // RENDIMIENTO: se filtra por fecha con un margen AMPLIO de ±10 días, calculado en
            // UTC puro. El margen es tan holgado que ningún desfase de horario (GMT-4) ni un
            // cierre guardado con retraso puede quedar fuera, pero evita descargar el histórico
            // completo de cierres en cada búsqueda.
            // Si una fuente no se puede leer, la venta buscada puede existir y no
            // aparecer. Se cuentan los fallos para no decirle al usuario que el
            // recibo "no existe" cuando en realidad la búsqueda quedó incompleta.
            let fuentesFallidas = 0;
            const MARGEN_DIAS = 10;
            const startRange = new Date(Date.UTC(searchDate.getFullYear(), searchDate.getMonth(), searchDate.getDate() - MARGEN_DIAS, 0, 0, 0, 0));
            const endRange   = new Date(Date.UTC(searchDate.getFullYear(), searchDate.getMonth(), searchDate.getDate() + MARGEN_DIAS, 23, 59, 59, 999));
            const candidatos = [];

            const procesarGrupo = (ventasGrupo, meta) => {
                // Agrupa por nombre de cliente normalizado Y por tipo de operación.
                // Una venta y una consignación del mismo cliente en el mismo cierre son
                // operaciones distintas: si se suman, el total no coincide con ninguna de
                // las dos y el recibo "no aparece".
                const grupos = {};
                ventasGrupo.forEach(v => {
                    const punt = _puntajeNombre(v.clienteNombre);
                    if (punt < PUNTAJE_MINIMO_NOMBRE) return;
                    const tipo = (v.tipoOperacion === 'consignacion' || v.origen === 'Consignación') ? 'consignacion' : 'venta';
                    const k = normalizeStr(v.clienteNombre) + '|' + tipo;
                    if (!grupos[k]) grupos[k] = { ventas: [], total: 0, puntaje: punt, nombre: v.clienteNombre };
                    grupos[k].ventas.push(v);
                    grupos[k].total += (v.total || 0);
                    grupos[k].puntaje = Math.max(grupos[k].puntaje, punt);
                });
                for (const k in grupos) {
                    const g = grupos[k];
                    const difMonto = Math.abs(Math.abs(g.total) - Math.abs(amount));
                    if (difMonto > 1.0) continue;
                    // Combinar en una sola venta: se concatenan productos y vacíos.
                    const productos = [];
                    const vaciosComb = {};
                    let tipoOperacion = null;
                    g.ventas.forEach(v => {
                        (v.productos || []).forEach(p => productos.push(p));
                        const vd = v.vaciosDevueltosPorTipo || {};
                        for (const t in vd) vaciosComb[t] = (vaciosComb[t] || 0) + (vd[t] || 0);
                        tipoOperacion = tipoOperacion || v.tipoOperacion || v.origen;
                    });
                    const base = g.ventas[0];
                    candidatos.push({
                        venta: {
                            ...base,
                            clienteNombre: g.nombre,
                            total: g.total,
                            productos,
                            vaciosDevueltosPorTipo: vaciosComb,
                            tipoOperacion,
                            ...meta
                        },
                        puntaje: g.puntaje,
                        difMonto
                    });
                }
            };

            const barrerCierres = async (conFiltroFecha) => {
                for (const uid of userIds) {
                    try {
                        const cierresRef = _collection(_db, `artifacts/${_appId}/users/${uid}/cierres`);
                        const snap = conFiltroFecha
                            ? await _getDocs(_query(cierresRef, _where("fecha", ">=", startRange), _where("fecha", "<=", endRange)))
                            : await _getDocs(cierresRef);
                        for (const doc of snap.docs) {
                            const cierre = doc.data();
                            procesarGrupo(cierre.ventas || [], { vendedorId: uid, cierreFecha: cierre.fecha });
                        }
                    } catch (err) {
                        fuentesFallidas++;
                        console.error('CXC: no se pudieron leer los cierres del vendedor', uid, err);
                    }
                }
            };

            await barrerCierres(true);
            // Red de seguridad: si con el margen de ±10 días no apareció, se repasa sin filtro.
            // Solo ocurre en el caso raro, así que no penaliza la búsqueda normal.
            if (!candidatos.length) await barrerCierres(false);

            if (candidatos.length) {
                candidatos.sort((a, b) => (b.puntaje - a.puntaje) || (a.difMonto - b.difMonto));
                foundVenta = candidatos[0].venta;
            }

            if (!foundVenta) {
                // Respaldo: ventas activas (aún no cerradas), también agrupadas por cliente.
                const activas = [];
                for (const uid of userIds) {
                    try {
                        const ventasActivasSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${uid}/ventas`));
                        ventasActivasSnap.docs.forEach(d => activas.push({ ...d.data(), id: d.id, isActiva: true }));
                    } catch (err) {
                        fuentesFallidas++;
                        console.error('CXC: no se pudieron leer las ventas activas del vendedor', uid, err);
                    }
                }
                const antes = candidatos.length;
                procesarGrupo(activas, { isActiva: true });
                if (candidatos.length > antes) {
                    candidatos.sort((a, b) => (b.puntaje - a.puntaje) || (a.difMonto - b.difMonto));
                    foundVenta = candidatos[0].venta;
                }
            }

            if (foundVenta) {
                if (window.ventasUI && typeof window.ventasUI.getTicketHTML === 'function') {
                    
                    _showModal('Cargando Recibo', 'Renderizando el recibo original...', null, '', null, false);

                    const productosFormateados = (foundVenta.productos || []).map(p => ({
                        ...p,
                        cantidadVendida: p.cantidadVendida || { cj: 0, paq: 0, und: 0 },
                        totalUnidadesVendidas: p.totalUnidadesVendidas || 0,
                        precios: p.precios || { und: 0, paq: 0, cj: 0 }
                    }));

                    const ventaFicticia = {
                        cliente: { nombreComercial: foundVenta.clienteNombre, nombrePersonal: foundVenta.clienteNombrePersonal || '' },
                        fecha: foundVenta.fecha || foundVenta.cierreFecha || new Date(),
                        total: foundVenta.total
                    };

                    const tipoOperacionValue = foundVenta.tipoOperacion || (foundVenta.origen === 'Consignación' ? 'consignacion' : 'venta');

                    const ticketHTML = window.ventasUI.getTicketHTML(
                        ventaFicticia, 
                        productosFormateados, 
                        foundVenta.vaciosDevueltosPorTipo || {}, 
                        'Recuperación de Venta',
                        tipoOperacionValue 
                    );

                    const tempDiv = document.createElement('div');
                    tempDiv.style.position = 'absolute';
                    tempDiv.style.left = '-9999px';
                    tempDiv.style.top = '0';
                    tempDiv.innerHTML = ticketHTML;
                    document.body.appendChild(tempDiv);

                    const ticketElement = tempDiv.querySelector('#temp-ticket-for-image') || tempDiv.firstElementChild;
                    
                    if (ticketElement) {
                        setTimeout(async () => {
                            try {
                                const canvas = await html2canvas(ticketElement, { scale: 2 }); 
                                const dataUrl = canvas.toDataURL('image/png');
                                
                                const modalWrapper = `
                                    <div class="flex justify-center items-center w-full bg-gray-100 rounded p-1 mb-4 border border-gray-300">
                                        <img src="${dataUrl}" class="w-full max-h-[60vh] object-contain shadow-sm rounded" alt="Recibo de Venta" />
                                    </div>
                                    <button id="btnCompartirReciboEncontrado" class="w-full py-3 bg-green-600 hover:bg-green-700 text-white font-bold rounded-lg shadow-lg transition-colors flex justify-center items-center gap-2">
                                        <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" /></svg>
                                        Compartir Ticket
                                    </button>
                                    <button id="btnFacturarReciboEncontrado" class="w-full mt-2 py-2.5 bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold rounded-lg border border-blue-200 transition-colors flex justify-center items-center gap-2 text-sm">
                                        <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2M12 11h4M12 15h4M8 11h.01M8 15h.01" /></svg>
                                        Facturar esta venta →
                                    </button>
                                `;
                                
                                _showModal('Recibo Encontrado', modalWrapper, null, 'Cerrar');
                                
                                const shareBtn = document.getElementById('btnCompartirReciboEncontrado');
                                if(shareBtn) {
                                    shareBtn.onclick = async () => {
                                        canvas.toBlob(async (blob) => {
                                            if (!blob) return;
                                            if (navigator.share && blob) {
                                                try {
                                                    await navigator.share({ 
                                                        files: [new File([blob], `Ticket_${ventaFicticia.cliente.nombreComercial.replace(/[\s/]/g,'_')}.png`, {type:"image/png"})],
                                                        title: 'Ticket'
                                                    });
                                                } catch(e) { if (e && e.name !== 'AbortError') console.error('CXC: no se pudo compartir la imagen.', e); }
                                            } else {
                                                const url = URL.createObjectURL(blob);
                                                const link = document.createElement('a'); link.href=url; link.download="Ticket.png"; link.click();
                                            }
                                        });
                                    };
                                }

                                // Enlace a Facturación: pasa esta venta y salta al paso 3 (tipo de facturación)
                                const facturarBtn = document.getElementById('btnFacturarReciboEncontrado');
                                if (facturarBtn) {
                                    facturarBtn.onclick = () => {
                                        window.__ventaDesdeCXC = {
                                            productos:             foundVenta.productos || [],
                                            total:                 foundVenta.total || 0,
                                            clienteId:             foundVenta.clienteId || '',
                                            clienteNombre:         foundVenta.clienteNombre || '',
                                            clienteNombrePersonal: foundVenta.clienteNombrePersonal || '',
                                            clienteRif:            foundVenta.clienteRif || '',
                                            aplicaRetencion:       foundVenta.aplicaRetencion || false
                                        };
                                        if (typeof window.showFacturacionView === 'function') {
                                            // Cerrar el modal del recibo antes de navegar
                                            const m = document.getElementById('modalContainer');
                                            if (m) m.classList.add('hidden');
                                            window.showFacturacionView();
                                        } else {
                                            _showModal('Error', 'El módulo de Facturación no está disponible.');
                                        }
                                    };
                                }
                            } catch (e) {
                                console.error("Error generando imagen:", e);
                                _showModal('Error', 'No se pudo generar la imagen del recibo.');
                            } finally {
                                document.body.removeChild(tempDiv);
                            }
                        }, 250); 
                    } else {
                        document.body.removeChild(tempDiv);
                        _showModal('Error', 'Estructura de ticket no encontrada.');
                    }
                } else {
                    _showModal('Error', 'El módulo de interfaz de ventas no está cargado.');
                }
            } else {
                const nombresBuscados = personName && personName !== clientName
                    ? `<b>${(clientName || '').toUpperCase()}</b> (${personName.toUpperCase()})`
                    : `<b>${(clientName || '').toUpperCase()}</b>`;
                _showModal(fuentesFallidas ? 'Búsqueda incompleta' : 'Sin resultados',
                    `No se encontró el recibo de ${nombresBuscados} por <b>$${Number(amount).toFixed(2)}</b>.<br><br>`
                    + (fuentesFallidas
                        ? `<strong>Atención:</strong> no se pudieron revisar ${fuentesFallidas} fuente(s) de datos, así que el recibo podría existir y no haber aparecido. Revise la conexión e inténtelo otra vez antes de darlo por inexistente.`
                        : 'Verifique que la venta esté registrada en el sistema.'));
            }
        } catch (error) {
            console.error("Search error:", error);
            _showModal('Error', 'Error de conexión buscando la factura.');
        }
    }

    // Fecha de una transacción del CXC ("27/10/2026", "5/10/2026" o ISO).
    // Devuelve null si no se puede interpretar.
    function _fechaTx(t) {
        const raw = (t && t.date) ? t.date.toString().trim() : '';
        if (!raw) return null;
        let m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
        if (m) {
            let a = parseInt(m[3], 10);
            if (a < 100) a += 2000;
            const d = new Date(a, parseInt(m[2], 10) - 1, parseInt(m[1], 10));
            return isNaN(d.getTime()) ? null : d;
        }
        m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
        const d = new Date(raw);
        return isNaN(d.getTime()) ? null : d;
    }

    // Ordena las transacciones por FECHA REAL (más reciente primero).
    // En el Excel los pagos reportados a destiempo quedan fuera de secuencia
    // (p. ej. una transferencia del día 5 listada después de una del 27);
    // aquí se reordenan para que el historial cuadre a simple vista.
    // Las que no tienen fecha legible conservan su posición original al final.
    function ordenarPorFechaDesc(lista) {
        return [...(lista || [])]
            .map((t, i) => ({ t, i, f: _fechaTx(t) }))
            .sort((a, b) => {
                if (a.f && b.f) return (b.f - a.f) || (b.i - a.i);
                if (a.f) return -1;
                if (b.f) return 1;
                return b.i - a.i;
            })
            .map(x => x.t);
    }

    async function handleShareClientHistory(clientName) {
        const client = _cxcDataCache.find(c => c.name === clientName);
        if (!client) return;

        _showModal('Generando', 'Creando imagen del historial...');

        const allTxs = client.transactions || [];
        const consigTxs = allTxs.filter(t => t.type === 'C');
        const normalTxs = allTxs.filter(t => t.type !== 'C');
        
        const totalConsignado = consigTxs.reduce((sum, t) => sum + t.amount, 0);
        const deudaTotal = client.amount || 0;
        const totalFacturado = deudaTotal - totalConsignado;

        const tieneRetencion = allTxs.some(t => (t.retencion || 0) !== 0);
        const retencionPendiente = allTxs.reduce((sum, t) => sum + (t.retencion || 0), 0);

        let last12 = ordenarPorFechaDesc(allTxs).slice(0, 12); 

        let rows = '';
        last12.forEach(t => {
            const type = t.type;
            let typeLabel = type;
            let rowColor = '';
            let bsAmount = '';

            if (type === 'F') { typeLabel = 'Venta'; rowColor = 'text-red-600'; }
            else if (type === 'T') { typeLabel = 'Transf'; rowColor = 'text-green-600'; }
            else if (type === 'E') { typeLabel = 'Efectivo'; rowColor = 'text-green-600'; }
            else if (type === 'R') { typeLabel = 'Retenc'; rowColor = 'text-green-600'; }
            else if (type === '%') { typeLabel = 'Dscto'; rowColor = 'text-blue-600'; }
            else if (type === 'C') { typeLabel = 'Consignación'; rowColor = 'text-orange-600'; } 

            if (type === 'T' || type === 'E') {
                const parts = t.date.split('/');
                if (parts.length === 3) {
                    const day = parts[0].padStart(2, '0');
                    const month = parts[1].padStart(2, '0');
                    const year = parts[2];
                    const isoDate = `${year}-${month}-${day}`;
                    
                    const rate = _tasasCache[isoDate];
                    if (rate) {
                        const absAmount = Math.abs(t.amount);
                        const bsVal = absAmount * rate;
                        bsAmount = `<div class="text-[10px] text-gray-500 font-normal">Tasa: ${rate.toFixed(4)}</div><div class="text-xs text-gray-600 font-bold">Bs. ${bsVal.toLocaleString('es-VE', {minimumFractionDigits: 2})}</div>`;
                    } else {
                        bsAmount = `<div class="text-[10px] text-gray-400 italic">Sin tasa</div>`;
                    }
                }
            }

            rows += `
                <tr class="border-b border-gray-200">
                    <td class="py-2 px-2 text-sm text-gray-700">${t.date}</td>
                    <td class="py-2 px-2 text-sm font-semibold text-gray-800 ${type === 'C' ? 'text-orange-700' : ''}">${typeLabel}</td>
                    <td class="py-2 px-2 text-right">
                        <div class="text-sm font-bold ${rowColor}">$${t.amount.toFixed(2)}</div>
                        ${bsAmount}
                    </td>
                </tr>
            `;
        });

        let breakdownHTML = '';
        if (totalConsignado > 0) {
            breakdownHTML = `
                <div class="flex justify-between items-center mt-3 pt-3 border-t border-gray-300">
                    <div class="text-left">
                        <span class="text-[9px] text-gray-500 font-bold uppercase tracking-wider block">Venta Facturada</span>
                        <span class="text-lg font-black text-gray-800">$${totalFacturado.toLocaleString('en-US', {minimumFractionDigits: 2})}</span>
                    </div>
                    <div class="text-right">
                        <span class="text-[9px] text-orange-500 font-bold uppercase tracking-wider block">Consignación</span>
                        <span class="text-lg font-black text-orange-600">$${totalConsignado.toLocaleString('en-US', {minimumFractionDigits: 2})}</span>
                    </div>
                </div>
            `;
        }

        const htmlContent = `
            <div id="history-ticket" class="bg-white p-6" style="width: 450px; font-family: 'Inter', sans-serif;">
                <div class="text-center border-b-2 border-gray-800 pb-4 mb-4">
                    <h2 class="text-2xl font-bold text-gray-900">DIST. CASTILLO</h2>
                    <p class="text-sm text-gray-500">ESTADO DE CUENTA</p>
                </div>
                <div class="mb-6">
                    <p class="text-xs text-gray-500 uppercase font-bold">CLIENTE</p>
                    <h1 class="text-xl font-bold text-gray-800">${client.name}</h1>
                    <div class="flex flex-col mt-3 bg-gray-100 p-3 rounded border border-gray-200 shadow-sm">
                        <div class="flex justify-between items-end">
                            <span class="font-bold text-gray-800 text-sm">${tieneRetencion ? 'DEUDA NETA:' : 'DEUDA TOTAL:'}</span>
                            <span class="text-2xl font-black ${deudaTotal > 0 ? 'text-red-600' : 'text-green-600'} leading-none">$${deudaTotal.toLocaleString('en-US', {minimumFractionDigits: 2})}</span>
                        </div>
                        ${tieneRetencion ? `
                        <div class="flex justify-between items-center mt-2 pt-2 border-t border-gray-300">
                            <span class="font-bold text-purple-800 text-xs">RETENCIÓN PENDIENTE:</span>
                            <span class="text-lg font-black ${retencionPendiente > 0 ? 'text-purple-700' : (retencionPendiente < 0 ? 'text-green-600' : 'text-gray-500')} leading-none">$${retencionPendiente.toLocaleString('en-US', {minimumFractionDigits: 2})}</span>
                        </div>` : ''}
                        ${breakdownHTML}
                    </div>
                </div>
                <div class="mb-2">
                    <p class="text-xs text-gray-500 font-bold uppercase mb-2 border-b">Últimos Movimientos del Excel</p>
                    <table class="w-full">${rows}</table>
                </div>
                <div class="mt-6 text-center text-xs text-gray-400">Generado el ${new Date().toLocaleDateString()}</div>
            </div>
        `;

        const tempDiv = document.createElement('div');
        tempDiv.style.position = 'absolute';
        tempDiv.style.left = '-9999px';
        tempDiv.style.top = '0';
        tempDiv.innerHTML = htmlContent;
        document.body.appendChild(tempDiv);

        try {
            await new Promise(r => setTimeout(r, 200));
            const canvas = await html2canvas(tempDiv.firstElementChild, { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
            const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
            
            // El nombre del archivo se limpia: acentos, puntos y símbolos producían
            // nombres inválidos (p. ej. "CAFÉ RACER." -> "Historial_CAFÉ_RACER..png")
            // y el sistema rechazaba el compartir solo para esos clientes.
            const nombreArchivo = `Historial_${
                (client.name || 'cliente')
                    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')  // quita acentos
                    .replace(/[^a-zA-Z0-9]+/g, '_')                     // solo letras y números
                    .replace(/^_+|_+$/g, '')                            // sin guiones sobrantes
                    .slice(0, 60) || 'cliente'
            }.png`;

            const descargar = () => {
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url; a.download = nombreArchivo; a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            };

            if (!blob) throw new Error('No se pudo generar la imagen.');

            const file = new File([blob], nombreArchivo, { type: 'image/png' });
            if (navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share({ files: [file], title: `Estado de Cuenta: ${client.name}` });
            } else {
                // Si el equipo no admite compartir archivos, se descarga la imagen
                descargar();
            }
            const m = document.getElementById('modalContainer'); if(m) m.classList.add('hidden');
        } catch (e) {
            if (e && e.name === 'AbortError') {
                // El usuario cerró el menú de compartir: no es un error
                const m = document.getElementById('modalContainer'); if(m) m.classList.add('hidden');
            } else {
                console.error('CXC compartir historial:', e);
                _showModal('Error', `No se pudo compartir el historial.<br><br><span class="text-xs text-gray-500">${(e && e.message) || e}</span>`);
            }
        } finally {
            document.body.removeChild(tempDiv);
        }
    }

    async function handleFileUpload(event) {
        const file = event.target.files[0];
        if (!file) return;
        // Validar extensión
        if (!file.name.match(/\.(xlsx|xls)$/i)) {
            _showModal('Error', 'El archivo debe ser un Excel (.xlsx o .xls).');
            return;
        }

        _showModal('Procesando', 'Leyendo archivo Excel... Extrayendo historial detallado.');
        const reader = new FileReader();
        reader.onload = async (e) => {
            try {
                const data = new Uint8Array(e.target.result);
                const workbook = XLSX.read(data, { type: 'array', cellDates: true });
                
                let allClients = [];
                let currentClientData = null; // MEMORIA PARA "ARRASTRAR" CLIENTES EN HOJAS SIN CABECERA
                const hojasSinNombre = [];    // hojas que parecen de cliente pero sin nombre legible

                workbook.SheetNames.forEach(sheetName => {
                    const sheet = workbook.Sheets[sheetName];
                    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, dateNF: 'dd/mm/yyyy' });
                    // Descartar solo hojas completamente vacías. NO descartar por tener pocas
                    // filas: un cliente con deuda pero sin historial (cuadre/borrón de cuentas)
                    // tiene solo CLIENTE, NOMBRE, TOTALES, FECHA (4 filas) y DEBE incluirse.
                    // La decisión real de descartar (hoja que no es de cliente ni continuación)
                    // se toma más abajo, tras detectar la estructura.
                    if (!rows || rows.length === 0) return;

                    let clientName = "";
                    let totalAmount = 0;
                    let isClientSheet = false;

                    const headerRowIndex = rows.findIndex(r => r[0] && r[0].toString().toUpperCase().includes('CLIENTE'));
                    if (headerRowIndex !== -1 && rows[headerRowIndex][1]) {
                        // Concatenar col[1] + col[2] por si el nombre está partido
                        // en dos celdas (celdas combinadas rotas al exportar a Excel)
                        const part1 = (rows[headerRowIndex][1] || '').toString().trim();
                        const part2 = (rows[headerRowIndex][2] || '').toString().trim();
                        // Si part2 existe y no es un encabezado conocido, concatenar
                        const isHeaderVal = ['TOTALES','FECHA','NOMBRE','DEUDA'].some(h => part2.toUpperCase().startsWith(h));
                        clientName = (part1 + (part2 && !isHeaderVal ? part2 : '')).trim();
                        isClientSheet = true;
                    }
                    // A veces la conversión PDF→Excel corrompe la celda A1 (queda una fecha
                    // tipo 1900-01-04, un fragmento como 'don', etc.) y la palabra "CLIENTE"
                    // se pierde. Pero el NOMBRE COMERCIAL sigue estando en B1. Se detecta
                    // por la estructura de la hoja (filas NOMBRE / TOTALES / FECHA).
                    if (!clientName && rows[0] && rows[0][1]) {
                        const b1 = rows[0][1].toString().trim();
                        const esTipoTx = /^[FETRCP]$/i.test(b1);          // 'T', 'F', 'E'... = fila de datos
                        const esNumero = /^[\d.,\s$-]+$/.test(b1);        // un monto = tabla de totales
                        if (b1 && !esTipoTx && !esNumero) {
                            let tieneNombre = false, tieneTotales = false, tieneFecha = false;
                            for (let i = 1; i < Math.min(5, rows.length); i++) {
                                const c0 = ((rows[i] && rows[i][0]) || '').toString().toUpperCase().trim();
                                if (c0 === 'NOMBRE')     tieneNombre  = true;
                                if (c0 === 'TOTALES')    tieneTotales = true;
                                if (c0.includes('FECHA')) tieneFecha  = true;
                            }
                            if ((tieneNombre || tieneTotales) && tieneFecha) {
                                const part2 = (rows[0][2] || '').toString().trim();
                                const isHeaderVal = ['TOTALES','FECHA','NOMBRE','DEUDA'].some(h => part2.toUpperCase().startsWith(h));
                                clientName = (b1 + (part2 && !isHeaderVal ? part2 : '')).trim();
                                isClientSheet = true;
                            }
                        }
                    }

                    // NOTA: antes existía un último recurso que usaba la fila NOMBRE
                    // (el nombre PERSONAL) cuando no se hallaba el comercial. Se eliminó
                    // porque guardaba clientes con un nombre que no se podía reconocer
                    // (ej. "CLUB DEPORTIVO PALO GORDO" quedaba como "JOSÉ RAMIREZ").
                    // Ahora, si la hoja parece de cliente pero no se puede leer su nombre
                    // comercial, se registra para avisar al usuario al terminar la carga.
                    if (!clientName) {
                        const pareceCliente = rows.some((r, i) => {
                            if (i > 4 || !r || !r[0]) return false;
                            const v = r[0].toString().toUpperCase().trim();
                            return v === 'NOMBRE' || v === 'TOTALES';
                        });
                        if (pareceCliente) hojasSinNombre.push(sheetName);
                    }

                    if (!isClientSheet && !clientName) {
                        // Hoja de CONTINUACIÓN (arrastre): sus filas deben parecer transacciones
                        // reales, es decir fecha + una LETRA de operación (F/E/T/R/C/P).
                        // Sin esta validación, las tablas de totales diarios del final del
                        // archivo (que también empiezan con fecha pero llevan números en esa
                        // columna) se le pegaban al último cliente e inflaban su historial.
                        const looksLikeDataSheet = rows.slice(0, 5).some(r => {
                            if (!r || !r[0]) return false;
                            const val = r[0].toString().trim();
                            // Acepta días/meses de 1 o 2 dígitos: la conversión PDF→Excel
                            // produce fechas como "22/5/2026" o "1/6/2026" (sin cero a la
                            // izquierda). La regex estricta dd/mm/aaaa descartaba hojas de
                            // continuación enteras (p.ej. Sevillana perdía mayo-julio 2026).
                            const esFecha = val.match(/^\d{4}-\d{2}-\d{2}/) || val.match(/^\d{1,2}\/\d{1,2}\/\d{2,4}/);
                            if (!esFecha) return false;
                            const tipo = (r[1] || '').toString().trim().toUpperCase();
                            return /^[FETRCP]$/.test(tipo);
                        });

                        if (looksLikeDataSheet && currentClientData) {
                            clientName = currentClientData.name;
                            isClientSheet = true;
                        } else {
                            return; 
                        }
                    } else if (isClientSheet && clientName) {
                        const _nrow = rows.find(r => r[0] && r[0].toString().toUpperCase().trim() === 'NOMBRE');
                        const _pname = (_nrow && _nrow[1]) ? _nrow[1].toString().trim() : '';
                        currentClientData = { name: clientName, personName: _pname, amount: 0, sheetName: sheetName, transactions: [] };
                        allClients.push(currentClientData);
                    }

                    const totalRow = rows.find(r => r[0] && r[0].toString().toUpperCase() === 'TOTALES');
                    if (totalRow) {
                        // El monto (DEUDA Y ABONOS) siempre está en col[2].
                        // Un guion '-' o null significa deuda $0, NO buscar la siguiente columna
                        // (que contiene vacíos y causaría confundir vacíos con deuda).
                        const rawMonto = totalRow[2];
                        const rawStr = (rawMonto == null ? '' : rawMonto.toString()).trim();
                        const isCero = rawStr === '' || rawStr === '-' || rawStr.replace(/[$\s]/g, '') === '-';
                        totalAmount = isCero ? 0 : (parseFloat(rawStr.replace(/[^0-9.-]/g, '')) || 0);
                        if (currentClientData) currentClientData.amount = totalAmount;
                    }

                    let startRowIndex = 0;
                    const tableHeaderIndex = rows.findIndex(r => r[0] && r[0].toString().toUpperCase().includes('FECHA'));
                    if (tableHeaderIndex !== -1) {
                        startRowIndex = tableHeaderIndex + 1;
                    } else if (headerRowIndex !== -1) {
                        // La fila de encabezados 'FECHA' viene corrupta (columna A vacía por la
                        // conversión PDF→Excel). Sin este ajuste, el barrido arrancaba en la fila 0,
                        // re-procesaba la fila CLIENTE como "cliente embutido" y DUPLICABA al
                        // cliente: una entrada sin historial y otra con él (caso Doris Caicedo).
                        startRowIndex = headerRowIndex + 1;
                    }

                    // Helper para parsear un número de una celda (número o texto)
                    const parseCell = (cell) => {
                        if (cell === null || cell === undefined) return 0;
                        if (typeof cell === 'number') return cell;
                        const v = parseFloat(cell.toString().replace(/[^0-9.-]/g, ''));
                        return isNaN(v) ? 0 : v;
                    };

                    for (let i = startRowIndex; i < rows.length; i++) {
                        const row = rows[i];
                        if (!row || row.length < 2) continue;

                        // ── NUEVA CABECERA DE CLIENTE EMBUTIDA EN LA MISMA HOJA ──
                        // A veces la conversión PDF→Excel mete DOS o más clientes en una
                        // sola hoja. Si aparece una fila "CLIENTE" a media hoja, se cierra
                        // el cliente actual y se abre uno nuevo con esta cabecera.
                        const col0 = (row[0] || '').toString().trim().toUpperCase();
                        if (col0 === 'CLIENTE' || col0.startsWith('CLIENTE ')) {
                            // Nombre del nuevo cliente (col[1] + posible col[2])
                            const p1 = (row[1] || '').toString().trim();
                            const p2 = (row[2] || '').toString().trim();
                            const p2EsHeader = ['TOTALES','FECHA','NOMBRE','DEUDA'].some(h => p2.toUpperCase().startsWith(h));
                            const nuevoNombre = (p1 + (p2 && !p2EsHeader ? p2 : '')).trim();
                            if (nuevoNombre) {
                                // Buscar el TOTALES de este nuevo cliente en las filas siguientes
                                let nuevoTotal = 0;
                                for (let j = i + 1; j < Math.min(i + 6, rows.length); j++) {
                                    const rj = rows[j];
                                    if (rj && rj[0] && rj[0].toString().toUpperCase() === 'TOTALES') {
                                        const rawT = rj[2];
                                        const rawTS = (rawT == null ? '' : rawT.toString()).trim();
                                        const cero = rawTS === '' || rawTS === '-' || rawTS.replace(/[$\s]/g, '') === '-';
                                        nuevoTotal = cero ? 0 : (parseFloat(rawTS.replace(/[^0-9.-]/g, '')) || 0);
                                        break;
                                    }
                                }
                                // Cerrar cliente actual, abrir el nuevo
                                currentClientData = { name: nuevoNombre, personName: '', amount: nuevoTotal, sheetName: sheetName, transactions: [] };
                                allClients.push(currentClientData);
                                // Saltar hasta después de la fila FECHA de este nuevo cliente
                                let salto = i + 1;
                                for (let j = i + 1; j < Math.min(i + 8, rows.length); j++) {
                                    const rj = rows[j];
                                    if (rj && rj[0] && rj[0].toString().toUpperCase().includes('FECHA')) { salto = j + 1; break; }
                                    salto = j + 1;
                                }
                                i = salto - 1; // -1 porque el for hace i++
                            }
                            continue;
                        }
                        // Saltar filas de cabecera intermedias (NOMBRE, TOTALES, FECHA sueltas)
                        if (['NOMBRE','TOTALES','FECHA','DEUDA'].some(h => col0.startsWith(h))) continue;

                        const dateRaw = row[0];
                        if (!dateRaw) continue;

                        let typeRaw = (row[1] || '').toString().trim().toUpperCase();

                        // Dos componentes independientes de cada fila:
                        //   col[2] = deuda/abono   ·   col[6] = retención
                        const montoDeuda   = parseCell(row[2]);
                        const montoReten   = parseCell(row[6]);

                        // Clasificación por CONTENIDO (no por el tipo escrito, que puede
                        // venir mal marcado por error humano):
                        //   - Si col[2] tiene valor → es venta/abono normal.
                        //   - Si col[2] = 0 pero col[6] tiene valor → es una fila de Retención pura.
                        let type;
                        if (typeRaw.startsWith('C') || typeRaw.includes('CONSIG')) {
                            type = 'C';
                        } else if (montoDeuda === 0 && montoReten !== 0) {
                            type = 'R'; // retención pura (aunque el humano la haya dejado sin tipo)
                        } else if (!typeRaw) {
                            type = 'F';
                        } else {
                            type = typeRaw;
                        }

                        // Para filas de retención pura, el "amount" visible es la retención misma.
                        // Para el resto, el amount es la deuda/abono de col[2].
                        let amountVal = (type === 'R') ? montoReten : montoDeuda;

                        // Saltar filas completamente vacías (sin deuda ni retención)
                        if (montoDeuda === 0 && montoReten === 0) continue;

                        if (!currentClientData) continue;

                        // ── Separación de filas MIXTAS ──────────────────────────────
                        // Si es un ABONO (no venta F, no consignación, no retención pura)
                        // que ADEMÁS trae retención, se divide en DOS movimientos:
                        //   1) el abono/transferencia (con su monto de deuda)
                        //   2) la entrega de retención (fila R independiente, misma fecha)
                        // Así el usuario ve por separado cuándo transfirió y cuándo entregó
                        // el comprobante de retención.
                        // Las ventas F NO se separan: ahí la retención es parte del facturado.
                        const esAbono = (type !== 'F' && type !== 'C' && type !== 'R');
                        if (esAbono && montoReten !== 0) {
                            // Se pushea [retención, abono] en orden cronológico para que,
                            // como el historial se muestra invertido (más nuevo arriba),
                            // el abono quede ARRIBA y la retención JUSTO DEBAJO, misma fecha.
                            currentClientData.transactions.push({
                                date: dateRaw.toString(),
                                type: 'R',
                                amount: montoReten,
                                retencion: montoReten
                            });
                            currentClientData.transactions.push({
                                date: dateRaw.toString(),
                                type: type,
                                amount: montoDeuda,
                                retencion: 0
                            });
                        } else {
                            currentClientData.transactions.push({
                                date: dateRaw.toString(),
                                type: type,
                                amount: amountVal,
                                retencion: montoReten  // se guarda SIEMPRE la retención de la fila
                            });
                        }
                    }
                });

                if (allClients.length === 0) { _showModal('Error', 'No se encontraron clientes.'); return; }
                await uploadCXCToFirebase(allClients, hojasSinNombre);

            } catch (error) { console.error("Excel Error:", error); _showModal('Error', 'Error crítico al procesar Excel: ' + error.message); }
        };
        reader.readAsArrayBuffer(file);
        event.target.value = '';
    }

    async function uploadCXCToFirebase(clients, hojasSinNombre) {
        _showModal('Subiendo', `Guardando historial de ${clients.length} clientes...`);
        try {
            const updateDate = new Date();
            await saveToLocalDB(clients); 
            _cxcDataCache = clients;
            localStorage.setItem(LS_KEY_DATE, updateDate.toISOString());

            const listRef = _doc(_db, CXC_COLLECTION_PATH, 'list');
            let listSubida = true;
            try {
                await _setDoc(listRef, { clients: clients });
            } catch (docError) {
                listSubida = false;
                console.warn("No se pudo subir la lista completa a Firestore.", docError);
            }

            // Si la lista NO subió, NO se actualiza metadata: de lo contrario los demás
            // dispositivos verían "hay datos nuevos", bajarían la lista VIEJA y quedarían
            // marcados como al día con datos desactualizados (inconsistencia silenciosa).
            if (!listSubida) {
                _showModal('Atención',
                    `Los datos se procesaron y quedaron guardados <strong>solo en este dispositivo</strong>.<br><br>` +
                    `No se pudieron subir al servidor (revisa la conexión). Los demás teléfonos ` +
                    `<strong>NO verán esta actualización</strong>. Vuelve a presionar "Cargar Excel CXC" ` +
                    `cuando tengas conexión para reintentar la subida.`,
                    showCXCView);
                return;
            }

            const metaRef = _doc(_db, CXC_COLLECTION_PATH, 'metadata');
            await _setDoc(metaRef, { updatedAt: updateDate, updatedBy: _userId, recordCount: clients.length });

            // Si alguna hoja parecía de cliente pero no se pudo leer su nombre comercial,
            // se avisa para que se pueda corregir el archivo (en vez de perderla en silencio).
            const sinNombre = hojasSinNombre || [];
            if (sinNombre.length) {
                _showModal('Carga con avisos',
                    `Base de datos actualizada con <strong>${clients.length}</strong> cliente(s).<br><br>` +
                    `<div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:8px;text-align:left;">` +
                    `<strong style="color:#b45309;">${sinNombre.length} hoja(s) no se pudieron leer</strong><br>` +
                    `<span style="font-size:11px;color:#78350f;">Parecen de cliente pero no tienen un nombre legible en la fila 1 (columna B). No se cargaron:</span><br>` +
                    `<span style="font-size:11px;color:#92400e;font-weight:700;">${sinNombre.join(', ')}</span><br>` +
                    `<span style="font-size:10px;color:#a16207;">Revisa esas hojas en el Excel y vuelve a subirlo.</span></div>`,
                    showCXCView);
            } else {
                _showModal('Éxito', `Base de datos actualizada con <strong>${clients.length}</strong> cliente(s).`, showCXCView);
            }
        } catch (error) {
            console.error("Upload error:", error);
            _showModal('Error', `Error al procesar: ${error.message}`);
        }
    }

    // ── SIMULADOR DE ABONO ──
    // Calcula cómo quedaría la deuda ($) si el cliente abona X bolívares hoy,
    // usando la tasa BCV del día. Es solo un cálculo; NO modifica el CXC.
    function simularAbono(deudaTotal) {
        const input = document.getElementById('simAbonoBs');
        const out = document.getElementById('simAbonoResultado');
        if (!input || !out) return;

        // Obtener la tasa de HOY
        const h = new Date();
        const iso = `${h.getFullYear()}-${String(h.getMonth()+1).padStart(2,'0')}-${String(h.getDate()).padStart(2,'0')}`;
        const tasaHoy = _tasasCache ? _tasasCache[iso] : undefined;

        const bs = parseFloat((input.value || '').toString().replace(',', '.'));

        // Sin tasa de hoy → pedir que la actualicen
        if (tasaHoy === undefined || tasaHoy === null || !(tasaHoy > 0)) {
            out.innerHTML = `<div class="bg-amber-100 border border-amber-300 rounded p-2 text-amber-800 text-[11px] font-semibold">
                No hay tasa BCV registrada para hoy (${h.toLocaleDateString('es-VE', { timeZone: 'America/Caracas' })}).<br>
                Actualiza la tasa del día para poder simular el abono.</div>`;
            return;
        }

        if (!bs || bs <= 0) {
            out.innerHTML = `Ingresa el monto en bolívares del abono para ver cómo quedaría la deuda. <span class="text-emerald-700 font-semibold">(Tasa hoy: Bs. ${Number(tasaHoy).toFixed(4)})</span>`;
            return;
        }

        const abonoUSD = bs / tasaHoy;
        const nuevaDeuda = deudaTotal - abonoUSD;
        const fBs = (n) => n.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const fUSD = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        const quedaAFavor = nuevaDeuda < -0.001;
        const saldada = Math.abs(nuevaDeuda) <= 0.001;

        out.innerHTML = `
            <div class="bg-white border border-emerald-200 rounded-lg p-2.5 space-y-1.5">
                <div class="flex justify-between items-center text-[11px]">
                    <span class="text-gray-500">Abono en Bs.</span>
                    <span class="font-bold text-gray-700">Bs. ${fBs(bs)}</span>
                </div>
                <div class="flex justify-between items-center text-[11px]">
                    <span class="text-gray-500">Equivale a (tasa Bs. ${Number(tasaHoy).toFixed(4)})</span>
                    <span class="font-bold text-emerald-700">$${fUSD(abonoUSD)}</span>
                </div>
                <div class="flex justify-between items-center text-[11px]">
                    <span class="text-gray-500">Deuda actual</span>
                    <span class="font-semibold text-gray-600">$${fUSD(deudaTotal)}</span>
                </div>
                <div class="border-t border-gray-100 pt-1.5 flex justify-between items-center">
                    <span class="text-xs font-bold text-gray-700">${saldada ? 'Deuda saldada' : (quedaAFavor ? 'Queda a favor del cliente' : 'Nueva deuda')}</span>
                    <span class="font-black text-base ${saldada ? 'text-gray-600' : (quedaAFavor ? 'text-green-600' : (nuevaDeuda > 0 ? 'text-red-600' : 'text-green-600'))}">
                        ${quedaAFavor ? '$' + fUSD(Math.abs(nuevaDeuda)) : '$' + fUSD(nuevaDeuda)}
                    </span>
                </div>
                ${quedaAFavor ? '<p class="text-[10px] text-green-600">El abono supera la deuda; el excedente queda a favor.</p>' : ''}
            </div>`;
    }

    window.cxcModule = {
        showClientDetailsByName,
        searchSaleDetails,
        handleShareClientHistory,
        searchConsolidatedConsignments,
        simularAbono
    };

    // Acceso directo desde otros módulos: abre la vista CXC y muestra el detalle
    // del cliente indicado (por nombre). Busca coincidencia tolerante si no es exacta.
    // ═══════════════════════════════════════════════════════════
    // API GLOBAL DE TASAS BCV (para menú principal y CXC header)
    // ═══════════════════════════════════════════════════════════
    // Devuelve { rate, fecha, iso } de la tasa de HOY, o null si no está cargada.
    window.getTasaHoyBCV = async function() {
        if (!_tasasCache || Object.keys(_tasasCache).length === 0) {
            try { await loadTasasBCV(); } catch (e) { console.error('CXC: no se pudieron cargar las tasas del BCV.', e); }
        }
        const h = new Date();
        const iso = `${h.getFullYear()}-${String(h.getMonth()+1).padStart(2,'0')}-${String(h.getDate()).padStart(2,'0')}`;
        const rate = _tasasCache ? _tasasCache[iso] : undefined;
        if (rate === undefined || rate === null) return { rate: null, iso, fecha: h };
        return { rate: Number(rate), iso, fecha: h };
    };

    // Abre el calendario de tasas en modo SOLO LECTURA. volverFn = a dónde regresar.
    window.abrirCalendarioTasas = async function(volverFn) {
        await showTasasBCVManagementView({ soloLectura: true, volver: volverFn });
    };

    // Formatea el texto "(BCV valor dd/mm/yy)" para hoy. Rayitas si no hay tasa.
    window.textoTasaHoyBCV = async function() {
        const t = await window.getTasaHoyBCV();
        const h = t.fecha;
        const dd = String(h.getDate()).padStart(2,'0');
        const mm = String(h.getMonth()+1).padStart(2,'0');
        const yy = String(h.getFullYear()).slice(-2);
        const valor = (t.rate !== null && t.rate !== undefined) ? t.rate.toFixed(4) : '-----';
        return `(BCV ${valor} ${dd}/${mm}/${yy})`;
    };

    // La misma tasa pero con el valor grande, para las cabeceras donde se consulta
    // de un vistazo. Las clases se pasan desde afuera porque el fondo cambia:
    // azul en el menú principal, blanco en CXC.
    window.htmlTasaHoyBCV = async function(claseValor, claseResto) {
        const t = await window.getTasaHoyBCV();
        const h = t.fecha;
        const dd = String(h.getDate()).padStart(2,'0');
        const mm = String(h.getMonth()+1).padStart(2,'0');
        const yy = String(h.getFullYear()).slice(-2);
        const valor = (t.rate !== null && t.rate !== undefined) ? t.rate.toFixed(4) : '-----';
        const r = claseResto || '', v = claseValor || '';
        return `<span class="${r}">BCV</span> <span class="${v}">${valor}</span> <span class="${r}">${dd}/${mm}/${yy}</span>`;
    };

    window.abrirCXCCliente = async function(nombre) {
        await window.showCXCView();
        // Esperar a que _cxcDataCache esté listo tras cargar la vista
        const buscar = () => {
            if (!_cxcDataCache || !_cxcDataCache.length) return null;
            const norm = s => normalizeStr(s || '');
            const n = norm(nombre);
            // Exacto primero, luego tolerante
            let cli = _cxcDataCache.find(c => c.name === nombre);
            if (!cli) cli = _cxcDataCache.find(c => norm(c.name) === n);
            if (!cli) cli = _cxcDataCache.find(c => norm(c.name).includes(n) || n.includes(norm(c.name)));
            return cli;
        };
        let intentos = 0;
        const timer = setInterval(() => {
            intentos++;
            const cli = buscar();
            if (cli) {
                clearInterval(timer);
                showClientDetailsByName(cli.name);
            } else if (intentos > 20) {
                clearInterval(timer); // ~2s sin encontrar: dejar la vista CXC abierta
            }
        }, 100);
    };
})();
