/* Protección de textos: respaldo por si en este equipo quedó una versión anterior de comun.js (ver comun.js, SEGURIDAD). */
if (!window.escHTML) { window.escHTML = t => String(t == null ? '' : t).replace(/&(?!(?:amp|lt|gt|quot|nbsp|#39);)|[<>"']/g, c => `&#${c.charCodeAt(0)};`); window.escURL = u => /^(https?:|blob:|data:image\/(?!svg)|[^:]*$)/i.test(String(u || '').trim()) ? window.escHTML(u) : '#'; window.escJS = t => String(t == null ? '' : t).replace(/[\\'"\r\n]/g, c => '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`); }
(function() {
    let _db, _userId, _userRole, _appId, _mainContent, _floatingControls, _showMainMenu, _showModal, _collection, _getDocs, _doc, _setDoc, _getDoc, _query, _where, _limit, _orderBy, _deleteDoc;

    const PUBLIC_DATA_ID = window.AppConfig.PUBLIC_DATA_ID;
    const CXC_COLLECTION_PATH = `artifacts/${PUBLIC_DATA_ID}/public/data/cxc`;
    const TASAS_COLLECTION_PATH = `artifacts/${PUBLIC_DATA_ID}/public/data/tasas_bcv`;
    // Notas de la conciliación (columnas G en adelante del Excel: referencia,
    // teléfono, cédula, cuenta...). Colección aparte porque SOLO los administradores
    // pueden leerla (lo hacen cumplir las reglas de Firestore).
    const NOTAS_CONC_COLLECTION_PATH = `artifacts/${PUBLIC_DATA_ID}/public/data/conciliacion_notas`;
    
    const LS_KEY_DATE = 'cxc_local_date'; // Mantenemos la fecha en LocalStorage (es pequeña)
    let _ultimaSincronizacionCXC = 0;     // última revisión del servidor pedida por la revisión de crédito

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
        if (document.getElementById('cxcPantalla')) cerrarPantalla();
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
                        <!-- Fecha y hora en que un administrador cargó el CXC por última vez -->
                        <div class="ml-auto text-right leading-tight">
                            <div id="cxcFechaCarga" class="hidden">
                                <span class="block text-[10px] font-semibold text-gray-500">CXC actualizado</span>
                                <span id="cxcFechaCargaTxt" class="block text-xs font-bold whitespace-nowrap" style="color:#16305C"></span>
                            </div>
                            <span id="dataStatusLabel" class="block text-[10px] font-semibold" style="color:#16305C"></span>
                        </div>
                    </div>

                    ${window.esAdmin() ? `
                    <div class="mb-3 flex gap-2">
                        <button id="manageTasasBtn" class="flex-1 px-3 py-2 text-white rounded-md shadow hover:opacity-90 text-xs font-semibold flex items-center justify-center gap-1 transition" style="background:#16305C">
                            Tasas BCV
                        </button>
                        <button id="updateCXCBtn" title="Cargar el CXC: PDF original o Excel" class="flex-1 px-3 py-2 text-white rounded-md shadow hover:opacity-90 text-xs font-semibold flex items-center justify-center gap-1 transition" style="background:#16305C">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
                            Cargar CXC
                        </button>
                        <input type="file" id="fileInput" accept=".pdf, .xlsx, .xls" class="hidden">
                        <button id="updateConciliacionBtn" class="flex-1 px-3 py-2 text-white rounded-md shadow hover:opacity-90 text-xs font-semibold flex items-center justify-center gap-1 transition" style="background:#1C6B4A" title="Cargar la conciliación bancaria del mes (PDF o Excel) para mostrar los Bs exactos de cada transferencia">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
                            Cargar Conciliación
                        </button>
                        <input type="file" id="conciliacionInput" accept=".pdf, .xlsx, .xls" multiple class="hidden">
                    </div>
                    ` : ''}

                    <button id="noReportadasBtn" class="mb-3 w-full px-3 py-2 rounded-lg text-sm font-semibold border border-slate-300 bg-white text-[#16305C] shadow-sm active:bg-slate-50 transition" title="Ver todas las transferencias recibidas según la conciliación bancaria">
                        <span class="flex items-center justify-center gap-2">
                        <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 10h18M5 10V20m4-10v10m6-10v10m4-10v10M3 20h18M12 3l9 5H3l9-5z"/></svg>
                        Conciliación Bancaria
                        <span id="noReportadasCount" class="hidden px-2 py-0.5 rounded-full bg-amber-400 text-amber-950 text-[11px] font-bold leading-none"></span>
                        </span>
                        <span id="concFechaCarga" class="hidden mt-1 text-[11px] font-medium text-gray-500 leading-tight"></span>
                    </button>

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
        document.getElementById('noReportadasBtn').addEventListener('click', () => abrirConciliacion('todas'));
        _actualizarBotonNoReportadas();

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
            const concBtn = document.getElementById('updateConciliacionBtn');
            const concInput = document.getElementById('conciliacionInput');
            concBtn.addEventListener('click', () => {
                if (window.requiereConexion && !window.requiereConexion('La carga de la conciliación bancaria')) return;
                concInput.value = '';
                concInput.click();
            });
            concInput.addEventListener('change', handleConciliacionUpload);
        }

        let _cxcSearchDebounce = null;
        document.getElementById('clientSearch').addEventListener('input', (e) => {
            clearTimeout(_cxcSearchDebounce);
            _cxcSearchDebounce = setTimeout(() => renderCXCList(e.target.value), 200);
        });

        loadTasasBCV();
        loadConciliacion();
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
        // Registrar o editar tasas es solo de administradores, venga de donde venga la llamada.
        _calSoloLectura = !!opciones.soloLectura || !window.esAdmin();
        _calVolverFn = opciones.volver || null;
        const hoy = new Date();
        _calYear  = hoy.getFullYear();
        _calMonth = hoy.getMonth(); // 0-11

        // Asegurar que las tasas estén cargadas (si se abre sin pasar por CXC)
        if (!_tasasCache || Object.keys(_tasasCache).length === 0) {
            try { await loadTasasBCV(); } catch (e) { console.error('CXC: no se pudieron cargar las tasas del BCV.', e); }
        }

        const btnVolver = _calSoloLectura && _calVolverFn
            ? `<button id="calVolverBtn" class="px-3 py-1.5 bg-white/10 text-white text-xs rounded-md hover:bg-white/20 font-medium transition shrink-0">Volver</button>`
            : `<button onclick="window.showCXCView()" class="px-3 py-1.5 bg-white/10 text-white text-xs rounded-md hover:bg-white/20 font-medium transition shrink-0">Volver</button>`;

        _mainContent.innerHTML = `
            <div class="p-3 pt-8 w-full max-w-lg mx-auto">
                <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                    <div class="-m-3 sm:-m-4 mb-3 sm:mb-4 px-4 py-3 flex items-center justify-between text-left" style="background:#16305C">
                        <div class="min-w-0">
                            <h2 class="text-base font-semibold text-white tracking-tight truncate flex items-center gap-2">Tasas BCV${_calSoloLectura ? ' <span class="text-[9px] bg-white/15 text-white px-1.5 py-0.5 rounded font-bold uppercase">Solo lectura</span>' : ''}</h2>
                            <p class="text-[10px] mt-0.5 truncate" style="color:#BBD2EE">Tasa oficial del Banco Central por día</p>
                        </div>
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
                        ${['D','L','M','M','J','V','S'].map(d => `<div class="text-center text-[10px] font-black text-gray-400 uppercase py-1">${escHTML(d)}</div>`).join('')}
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
                        ${tiene ? 'bg-[#16305C] text-white shadow-sm hover:bg-[#0F2346]' : 'bg-gray-50 text-gray-700 hover:bg-gray-200'}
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
                        value="${existente !== undefined ? escHTML(existente) : ''}"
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
                _showModal('Error', escHTML(err.message));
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
                    _showModal('Error', escHTML(err.message));
                    delBtn.textContent = 'Borrar'; delBtn.disabled = false;
                }
            });
        }
    }


    // ═══════════════════════════════════════════════════════════════════════
    // CONCILIACIÓN BANCARIA → MONTO EN BS EXACTO DE CADA TRANSFERENCIA
    // ═══════════════════════════════════════════════════════════════════════
    // El CXC solo trae el monto en $ redondeado a 2 decimales. Reconvertirlo
    // con la tasa del día da un monto en Bs aproximado que no coincide con lo
    // que el cliente transfirió. La conciliación bancaria del mes trae el monto
    // REAL en Bs de cada transferencia (fecha, cliente, banco, Bs, tasa, $).
    // Aquí se carga ese archivo y se cruza cada fila T del CXC con su
    // transferencia para mostrar los Bs exactos. Los pagos en efectivo, pesos o
    // dólares no están en la conciliación y siguen mostrando el cálculo
    // referencial.
    //
    // Se guarda un documento por mes en la colección del CXC:
    //   artifacts/{PUBLIC_DATA_ID}/public/data/cxc/conciliacion_AAAA-MM
    // con { rows: [{ f:'d/m/aaaa', c:cliente, b:banco, bs, t:tasa, u:$ }] }.

    // Índice de meses cargados: cxc/conciliacion_indice
    //   { meses: { '2026-12': { updatedAt: ms, n, archivo } } }
    // Permite cargar meses anteriores y bajar solo los que cambiaron.
    const IDB_KEY_CONCILIACION = 'conciliacion_data';
    let _conciliacionPorMes = {};      // { '2026-12': [rows...] }
    let _conciliacionInfo = {};        // { '2026-12': { updatedAt, n, archivo } }
    let _conciliacionNotas = {};       // SOLO admin: { '2026-12': { índiceFila: 'nota' } }
    const IDB_KEY_NOTAS = 'conciliacion_notas';
    let _mapaConciliacion = null;      // { mapa: Map(transacción CXC → { modo, items }), asignadaA, ... }
    const _esNoReportada = (r) => !r.c || /NO\s*REPORTAD/i.test(r.c);

    async function _idbPut(clave, valor) {
        try {
            const db = await openDB();
            await new Promise((resolve, reject) => {
                const tx = db.transaction([STORE_NAME], 'readwrite');
                const req = tx.objectStore(STORE_NAME).put(valor, clave);
                req.onsuccess = () => resolve();
                req.onerror = (e) => reject(e.target.error);
            });
        } catch (e) { console.warn('CXC: no se pudo guardar en el almacenamiento local.', clave, e); }
    }
    async function _idbGet(clave) {
        try {
            const db = await openDB();
            return await new Promise((resolve, reject) => {
                const tx = db.transaction([STORE_NAME], 'readonly');
                const req = tx.objectStore(STORE_NAME).get(clave);
                req.onsuccess = () => resolve(req.result);
                req.onerror = (e) => reject(e.target.error);
            });
        } catch (e) { return null; }
    }

    const _mesClave = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const _fmtBs = (n) => Number(n).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const _fmtTasa = (n) => Number(n).toLocaleString('es-VE', { minimumFractionDigits: 4, maximumFractionDigits: 4 });

    // "1.938.709,67" → 1938709.67 · "16087.68" → 16087.68 · admite espacios sueltos
    // entre cifras, que aparecen al leer algunos PDF ("1 6.087,68").
    function _numeroVE(v) {
        if (typeof v === 'number') return v;
        let s = (v == null ? '' : v.toString()).replace(/Bs\.?S?\.?|\$|\s/gi, '');
        if (!s) return NaN;
        if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
        else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, '');
        const n = parseFloat(s);
        return isNaN(n) ? NaN : n;
    }

    function _fechaTexto(v) {
        if (v instanceof Date && !isNaN(v.getTime())) {
            // Excel guarda la fecha como número; al convertirla puede quedar unos
            // segundos antes o después de la medianoche (o en hora UTC). Se lleva al
            // mediodía para que nunca salte al día anterior.
            const d = new Date(v.getTime() + 12 * 3600 * 1000);
            return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
        }
        const s = (v == null ? '' : v.toString()).trim();
        let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
        if (m) { let a = +m[3]; if (a < 100) a += 2000; return `${+m[1]}/${+m[2]}/${a}`; }
        m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) return `${+m[3]}/${+m[2]}/${+m[1]}`;
        return null;
    }

    // Una línea de texto del PDF: "7/12/2026 VERIHUZCA ARELLANO MERCANTIL Bs.S 188.375,27 936,3518 201,18"
    function _parsearLineaConciliacion(linea) {
        const l = (linea || '').replace(/\s+/g, ' ').trim();
        const m = l.match(/^(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(.+?)\s+Bs\.?S?\.?\s*([\d.,\s]*\d,\d{2})\s+([\d.]*\d,\d{3,})\s+([\d.]*\d,\d{2})$/i);
        if (!m) return null;
        const resto = m[2].trim().split(' ');
        const banco = resto.length > 1 ? resto.pop() : '';
        return _filaConciliacion(m[1], resto.join(' '), banco, m[3], m[4], m[5]);
    }

    // Una fila de Excel (celdas sueltas). Los montos pueden venir como número o texto.
    function _parsearCeldasConciliacion(celdas) {
        const cs = (celdas || []).filter(c => c !== null && c !== undefined && c.toString().trim() !== '');
        if (cs.length < 4) return null;
        const fecha = _fechaTexto(cs[0]);
        if (!fecha) return null;
        // Si todo viene como texto en pocas celdas, se trata como una línea.
        const comoLinea = _parsearLineaConciliacion(cs.map(c => c instanceof Date ? fecha : c.toString()).join(' '));
        if (comoLinea) return comoLinea;
        const textos = [], numeros = [];
        cs.slice(1).forEach(c => {
            const s = c.toString().trim();
            if (/^bs\.?s?\.?$/i.test(s)) return;
            const n = _numeroVE(c);
            if (typeof c === 'number' || (/^[\d.,\s]+$/.test(s.replace(/Bs\.?S?\.?|\$/gi, '')) && !isNaN(n))) numeros.push(n);
            else textos.push(s);
        });
        if (numeros.length < 2 || !textos.length) return null;
        let bs, tasa, usd;
        if (numeros.length >= 3) [bs, tasa, usd] = numeros.slice(-3);
        else { [bs, tasa] = numeros; usd = Math.round(bs / tasa * 100) / 100; }
        const banco = textos.length > 1 ? textos.pop() : '';
        return _filaConciliacion(fecha, textos.join(' '), banco, bs, tasa, usd);
    }

    function _filaConciliacion(fecha, cliente, banco, bs, tasa, usd) {
        const f = _fechaTexto(fecha);
        const nBs = _numeroVE(bs), nT = _numeroVE(tasa), nU = _numeroVE(usd);
        // nU puede ser 0,00: transferencias de prueba de Bs 1 que en $ redondean a cero
        if (!f || !(nBs > 0) || !(nT > 0) || !(nU >= 0)) return null;
        // Control: el $ de la conciliación es Bs ÷ tasa redondeado. Si no cuadra,
        // la fila se leyó mal y se descarta.
        if (Math.abs(nBs / nT - nU) > 0.02) return null;
        return { f, c: (cliente || '').trim(), b: (banco || '').trim().toUpperCase(), bs: nBs, t: nT, u: nU };
    }

    let _pdfjsPromesa = null;
    function _cargarPdfJs() {
        if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
        if (_pdfjsPromesa) return _pdfjsPromesa;
        _pdfjsPromesa = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
            s.onload = () => {
                window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
                resolve(window.pdfjsLib);
            };
            s.onerror = () => { _pdfjsPromesa = null; reject(new Error('No se pudo cargar el lector de PDF (revise la conexión).')); };
            document.head.appendChild(s);
        });
        return _pdfjsPromesa;
    }

    // Texto del PDF reconstruido en líneas (agrupando por altura en la página).
    async function _lineasDePdf(buffer) {
        const pdfjsLib = await _cargarPdfJs();
        const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
        const lineas = [];
        for (let p = 1; p <= pdf.numPages; p++) {
            const page = await pdf.getPage(p);
            const tc = await page.getTextContent();
            const filas = [];
            tc.items.forEach(it => {
                if (!it.str || !it.str.trim()) return;
                const y = it.transform[5], x = it.transform[4];
                let fila = filas.find(f => Math.abs(f.y - y) < 3);
                if (!fila) { fila = { y, items: [] }; filas.push(fila); }
                fila.items.push({ x, s: it.str });
            });
            filas.sort((a, b) => b.y - a.y).forEach(f => {
                lineas.push(f.items.sort((a, b) => a.x - b.x).map(i => i.s).join(' '));
            });
        }
        return lineas;
    }

    async function _leerArchivoConciliacion(file) {
        const buffer = await file.arrayBuffer();
        const esPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
        const filas = [];
        let descartadas = 0;
        if (esPdf) {
            const lineas = await _lineasDePdf(buffer);
            lineas.forEach(l => {
                if (!/^\s*\d{1,2}\/\d{1,2}\/\d{2,4}/.test(l)) return;
                const r = _parsearLineaConciliacion(l);
                if (r) filas.push(r); else if (/Bs/i.test(l)) descartadas++;
            });
        } else {
            await window.cargarLibreria('xlsx');
            // sheetRows: el formato del Excel original llega hasta la fila 1.048.576;
            // sin este límite el teléfono se congela recorriendo filas vacías.
            const wb = XLSX.read(new Uint8Array(buffer), { type: 'array', cellDates: true, sheetRows: 5000 });
            const hojasMes = wb.SheetNames.filter(_esHojaDeMes);
            if (hojasMes.length) {
                // Excel ORIGINAL: una hoja por mes. Las demás hojas ("TRANSF SIN
                // CAPTURE", "CONSOLIDADO"...) repiten transferencias y se ignoran.
                hojasMes.forEach(n => {
                    const r = _leerHojaMesConciliacion(wb.Sheets[n]);
                    r.filas.forEach(f => filas.push(f));
                    descartadas += r.descartadas;
                });
            } else {
                // Excel convertido desde el PDF (ilovepdf)
                wb.SheetNames.forEach(n => {
                    XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true }).forEach(celdas => {
                        if (!celdas || !celdas.length) return;
                        const r = _parsearCeldasConciliacion(celdas);
                        if (r) filas.push(r);
                        else if (_fechaTexto(celdas.find(c => c != null && c !== '')) && celdas.some(c => typeof c === 'number' && c > 0)) descartadas++;
                    });
                });
            }
        }
        return { filas, descartadas };
    }

    // Hojas ENERO..DICIEMBRE (admite abreviaturas y errores como "JUINIO")
    const _esHojaDeMes = (nombre) => /^(ENE|FEB|MAR|ABR|MAY|JUN|JUI|JUL|AGO|SEP|SET|OCT|NOV|DIC)/.test(normalizeStr(nombre).toUpperCase());

    // Una hoja de mes del Excel original. Se ubica la fila de títulos (FECHA,
    // CLIENTE, BANCO, MONTO, TASA, DÓLAR) y se lee por columnas. Lo que haya a la
    // derecha de DÓLAR son notas (referencia, quién transfirió...).
    function _leerHojaMesConciliacion(ws) {
        const filas = [];
        let descartadas = 0;
        if (!ws || !ws['!ref']) return { filas, descartadas };
        const rango = XLSX.utils.decode_range(ws['!ref']);
        const celda = (r, c) => {
            const x = ws[XLSX.utils.encode_cell({ r, c })];
            if (!x || x.t === 'e' || x.t === 'z') return null;          // errores (#DIV/0!) y vacías
            return x.v;
        };
        const texto = (v) => normalizeStr(v == null ? '' : String(v)).toUpperCase();
        let col = null, filaTitulos = -1;
        for (let r = rango.s.r; r <= Math.min(rango.e.r, rango.s.r + 20) && !col; r++) {
            const t = {};
            for (let c = rango.s.c; c <= rango.e.c; c++) {
                const v = texto(celda(r, c));
                if (v === 'FECHA') t.fecha = c;
                else if (v.startsWith('CLIENTE')) t.cliente = c;
                else if (v.startsWith('BANCO')) t.banco = c;
                else if (v.startsWith('MONTO')) t.monto = c;
                else if (v.includes('TASA')) t.tasa = c;
                else if (v.startsWith('DOLAR')) t.dolar = c;
            }
            if (t.fecha != null && t.cliente != null && t.monto != null && t.tasa != null) { col = t; filaTitulos = r; }
        }
        if (!col) return { filas, descartadas };
        const ultimaCol = Math.max(...Object.values(col));
        for (let r = filaTitulos + 1; r <= rango.e.r; r++) {
            const fecha = _fechaTexto(celda(r, col.fecha));
            const monto = _numeroVE(celda(r, col.monto));
            const tasa = _numeroVE(celda(r, col.tasa));
            const cliente = String(celda(r, col.cliente) || '').replace(/\s+/g, ' ').trim();
            if (!fecha) continue;
            if (!(monto > 0) || !(tasa > 0)) { if (cliente) descartadas++; continue; }   // fila preparada sin datos
            const banco = col.banco != null ? String(celda(r, col.banco) || '').replace(/\s+/g, ' ').trim() : '';
            const fila = _filaConciliacion(fecha, cliente, banco, monto, tasa, Math.round(monto / tasa * 100) / 100);
            if (!fila) { descartadas++; continue; }
            const notas = [];
            for (let c = ultimaCol + 1; c <= rango.e.c; c++) {
                const v = celda(r, c);
                if (v == null || String(v).trim() === '') continue;
                notas.push(v instanceof Date ? _fechaTexto(v) : String(v).replace(/\s+/g, ' ').trim());
            }
            if (notas.length) fila.n = notas.join(' · ');
            filas.push(fila);
        }
        return { filas, descartadas };
    }

    async function handleConciliacionUpload(event) {
        const files = Array.from((event.target.files) || []);
        event.target.value = '';
        if (!files.length) return;
        if (!window.esAdmin()) { _showModal('Acceso denegado', 'Solo un administrador puede cargar la conciliación bancaria.'); return; }
        try {
            // Se pueden elegir VARIOS archivos (p. ej. los meses anteriores de una vez).
            // Cada mes se guarda aparte. Si dos archivos traen el mismo mes, se queda
            // el que tenga más transferencias de ese mes (el archivo es acumulado).
            const porMes = {};       // mes → { rows, archivo }
            let leidas = 0, descartadasTot = 0;
            const sinDatos = [];
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                _showModal('Procesando', `Leyendo la conciliación bancaria${files.length > 1 ? ` (${i + 1} de ${files.length})` : ''}...<br><span class="text-xs text-gray-500">${escHTML(file.name)}</span>`, null, '', null, false);
                const { filas, descartadas } = await _leerArchivoConciliacion(file);
                descartadasTot += descartadas;
                if (!filas.length) { sinDatos.push(file.name); continue; }
                leidas += filas.length;
                const delArchivo = {};
                filas.forEach(r => {
                    const p = r.f.split('/');
                    const k = `${p[2]}-${String(p[1]).padStart(2, '0')}`;
                    (delArchivo[k] = delArchivo[k] || []).push(r);
                });
                for (const mes in delArchivo) {
                    if (!porMes[mes] || delArchivo[mes].length > porMes[mes].rows.length) porMes[mes] = { rows: delArchivo[mes], archivo: file.name };
                }
            }
            const meses = Object.keys(porMes).sort();
            if (!meses.length) {
                _showModal('Sin datos', 'No se encontraron transferencias en el archivo. Debe ser la conciliación bancaria (PDF original o su Excel) con las columnas FECHA, CLIENTE, BANCO, MONTO, TASA y DÓLAR.');
                return;
            }
            // Protección por fecha: si para algún mes el archivo llega a una fecha
            // anterior a la que ya está guardada, se pide confirmación.
            const hastaDe = (rows) => (rows || []).reduce((m, r) => Math.max(m, _msDeFecha(r.f) || 0), 0);
            const masViejos = meses
                .map(m => ({ mes: m, nuevo: hastaDe(porMes[m].rows), actual: hastaDe(_conciliacionPorMes[m]) }))
                .filter(x => x.actual && x.nuevo < x.actual);
            if (masViejos.length) {
                const ok = await _confirmar('Archivo más viejo',
                    `<div class="text-left text-sm">${masViejos.map(x =>
                        `<p class="mb-1"><b class="capitalize">${escHTML(_nombreMes(x.mes))}</b>: el archivo llega hasta el <b>${_fmtFecha(new Date(x.nuevo))}</b>, ` +
                        `pero el sistema ya tiene hasta el <b class="text-green-700">${_fmtFecha(new Date(x.actual))}</b>.</p>`).join('')}` +
                    `<p class="mt-2">Si continúas, se pierden del sistema las transferencias posteriores hasta que vuelvas a cargar el archivo más reciente.</p></div>`,
                    'Reemplazar de todas formas');
                if (!ok) { _showModal('Carga cancelada', 'No se hizo ningún cambio. El sistema conserva la conciliación más reciente.'); return; }
            }
            _showModal('Guardando', `Guardando ${meses.length} mes(es) de conciliación...`, null, '', null, false);
            const ahora = Date.now();
            const indice = {};
            const actualizaciones = [];
            for (const mes of meses) {
                const { archivo } = porMes[mes];
                // ACTUALIZACIÓN PARCIAL: el archivo nuevo reemplaza solo desde su
                // primer día en adelante. Lo anterior a ese día se conserva. Así sirve
                // tanto el PDF del mes completo como uno con solo los últimos días.
                const nuevas = porMes[mes].rows;
                const desde = nuevas.reduce((m, r) => Math.min(m, _msDeFecha(r.f) || Infinity), Infinity);
                const viejas = (_conciliacionPorMes[mes] || []).map((r, i) => ({ ...r, n: (_conciliacionNotas[mes] || {})[i] }));
                const conservadas = viejas.filter(r => (_msDeFecha(r.f) || 0) < desde);
                // Las notas solo vienen en el Excel original. Si el archivo nuevo (PDF)
                // no las trae, se recuperan de la versión guardada para cada
                // transferencia que sigue estando (misma fecha, banco y monto).
                // (Si hay dos transferencias idénticas, cada nota se usa una sola vez.)
                const clave = (r) => `${r.f}|${r.b}|${Number(r.bs).toFixed(2)}`;
                const notaPrevia = new Map();
                viejas.forEach(r => { if (!notaPrevia.has(clave(r))) notaPrevia.set(clave(r), []); notaPrevia.get(clave(r)).push(r.n || ''); });
                const combinadas = [...conservadas, ...nuevas.map(r => {
                    const lista = notaPrevia.get(clave(r));
                    const n = lista && lista.length ? lista.shift() : '';
                    if (r.n) return r;
                    return n ? { ...r, n } : r;
                })];
                if (viejas.length) actualizaciones.push({ mes, desde, hasta: combinadas.reduce((m, r) => Math.max(m, _msDeFecha(r.f) || 0), 0), conservadas: conservadas.length, nuevas: nuevas.length });

                // Las notas (columnas G en adelante) se guardan aparte, donde solo
                // los administradores pueden leerlas. Se enlazan por posición.
                const notas = {};
                const rows = combinadas.map((r, i) => {
                    const { n, ...resto } = r;
                    if (n) notas[i] = n;
                    return resto;
                });
                await _setDoc(_doc(_db, CXC_COLLECTION_PATH, `conciliacion_${mes}`), {
                    rows, archivo, updatedAt: new Date(ahora), updatedBy: _userId
                });
                await _setDoc(_doc(_db, NOTAS_CONC_COLLECTION_PATH, mes), { notas, updatedAt: new Date(ahora) });
                _conciliacionNotas[mes] = notas;
                indice[mes] = { updatedAt: ahora, n: rows.length, archivo };
                _conciliacionPorMes[mes] = rows;
                _conciliacionInfo[mes] = indice[mes];
            }
            await _setDoc(_doc(_db, CXC_COLLECTION_PATH, 'conciliacion_indice'), { meses: indice }, { merge: true });
            await _guardarConciliacionLocal();
            await _guardarNotasLocal();
            _mapaConciliacion = null;
            _actualizarBotonNoReportadas();

            const resumen = _resumenConciliacion(meses);
            const noRep = meses.reduce((s, m) => s + porMes[m].rows.filter(_esNoReportada).length, 0);
            _showModal('Conciliación cargada', `
                <div class="text-left text-sm">
                    <p><b>${leidas}</b> transferencias leídas · mes(es): <b>${escHTML(meses.map(_nombreMes).join(', '))}</b>.
                    ${actualizaciones.filter(a => a.conservadas).map(a => `<br><span class="text-blue-800">${escHTML(_nombreMes(a.mes).replace(/^./, c => c.toUpperCase()))}: se actualizó del <b>${_fmtFecha(new Date(a.desde))}</b> al <b>${_fmtFecha(new Date(a.hasta))}</b>; se conservaron ${escHTML(a.conservadas)} transferencias anteriores.</span>`).join('')}
                    ${descartadasTot ? `<br><span class="text-red-600">${escHTML(descartadasTot)} línea(s) no se pudieron leer y se omitieron.</span>` : ''}
                    ${sinDatos.length ? `<br><span class="text-red-600">Sin transferencias: ${escHTML(sinDatos.join(', '))}</span>` : ''}</p>
                    <p class="mt-2">Cruzadas con una transferencia del CXC: <b class="text-green-700">${escHTML(resumen.usadas)}</b></p>
                    <p>No reportadas (en amarillo): <b class="text-amber-700">${escHTML(noRep)}</b> — se consultan en <b>Conciliación Bancaria</b> → No reportadas.</p>
                    <p>Transferencias del CXC del período sin pareja en la conciliación: <b class="${resumen.filasSin.length ? 'text-amber-700' : ''}">${resumen.filasSin.length}</b></p>
                    ${resumen.filasSin.length ? `<div class="mt-1 max-h-[20vh] overflow-y-auto border rounded p-2 text-xs bg-amber-50">${resumen.filasSin.map(x => `${escHTML(x.fecha)} · ${escHTML(x.cliente)} · $${x.monto.toFixed(2)}`).join('<br>')}</div>` : ''}
                    <p class="mt-2">Transferencias con cliente que no aparecen en el CXC: <b>${resumen.concSin.filter(r => !_esNoReportada(r)).length}</b></p>
                    ${resumen.concSin.filter(r => !_esNoReportada(r)).length ? `<div class="mt-1 max-h-[20vh] overflow-y-auto border rounded p-2 text-xs bg-gray-50">${resumen.concSin.filter(r => !_esNoReportada(r)).map(r => `${escHTML(r.f)} · ${escHTML(r.c)} · Bs. ${_fmtBs(r.bs)} ($${r.u.toFixed(2)})`).join('<br>')}</div>` : ''}
                    <p class="mt-2 text-[11px] text-gray-500">Los pagos en efectivo, pesos o dólares no están en la conciliación: esos siguen mostrando el monto en Bs calculado con la tasa.</p>
                </div>`, null, 'Cerrar');
        } catch (e) {
            console.error('CXC: error al cargar la conciliación bancaria.', e);
            _showModal('Error', `No se pudo cargar la conciliación: ${escHTML(e.message)}`);
        }
    }

    const _MESES_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const _nombreMes = (mes) => { const [a, m] = mes.split('-'); return `${_MESES_ES[+m - 1]} ${a}`; };

    async function _guardarNotasLocal() {
        if (window.esAdmin()) await _idbPut(IDB_KEY_NOTAS, _conciliacionNotas);
    }

    async function _guardarConciliacionLocal() {
        const meses = {};
        Object.keys(_conciliacionPorMes).forEach(m => { meses[m] = { info: _conciliacionInfo[m] || {}, rows: _conciliacionPorMes[m] }; });
        await _idbPut(IDB_KEY_CONCILIACION, { meses });
    }

    // Carga la conciliación de TODOS los meses del índice. Usa la copia local y
    // solo baja del servidor los meses que cambiaron desde la última vez.
    async function loadConciliacion() {
        if (window.esAdmin()) _conciliacionNotas = (await _idbGet(IDB_KEY_NOTAS)) || {};
        const local = await _idbGet(IDB_KEY_CONCILIACION);
        if (local && local.meses) {
            _conciliacionPorMes = {}; _conciliacionInfo = {};
            Object.keys(local.meses).forEach(m => { _conciliacionPorMes[m] = local.meses[m].rows || []; _conciliacionInfo[m] = local.meses[m].info || {}; });
            _mapaConciliacion = null;
        }
        try {
            const idxSnap = await _getDoc(_doc(_db, CXC_COLLECTION_PATH, 'conciliacion_indice'));
            const indice = idxSnap.exists() ? (idxSnap.data().meses || {}) : {};
            const nuevoRows = {}, nuevoInfo = {};
            const recargados = new Set();
            for (const mes of Object.keys(indice)) {
                const info = indice[mes] || {};
                const ts = (x) => (x && typeof x.toMillis === 'function') ? x.toMillis() : x;
                if (_conciliacionPorMes[mes] && ts(_conciliacionInfo[mes]?.updatedAt) === ts(info.updatedAt)) {
                    nuevoRows[mes] = _conciliacionPorMes[mes];
                } else {
                    const snap = await _getDoc(_doc(_db, CXC_COLLECTION_PATH, `conciliacion_${mes}`));
                    if (!snap.exists()) continue;
                    nuevoRows[mes] = snap.data().rows || [];
                    recargados.add(mes);
                }
                nuevoInfo[mes] = { ...info, updatedAt: ts(info.updatedAt) };
            }
            _conciliacionPorMes = nuevoRows;
            _conciliacionInfo = nuevoInfo;
            await _guardarConciliacionLocal();
            // Notas: solo administradores (para los demás las reglas lo impiden).
            if (window.esAdmin()) {
                const localNotas = (await _idbGet(IDB_KEY_NOTAS)) || {};
                const notas = {};
                for (const mes of Object.keys(nuevoRows)) {
                    const bajarDeNuevo = recargados.has(mes) || !localNotas[mes];
                    if (!bajarDeNuevo) { notas[mes] = localNotas[mes]; continue; }
                    try {
                        const sn = await _getDoc(_doc(_db, NOTAS_CONC_COLLECTION_PATH, mes));
                        notas[mes] = sn.exists() ? (sn.data().notas || {}) : {};
                    } catch (e) { notas[mes] = localNotas[mes] || {}; }
                }
                _conciliacionNotas = notas;
                await _guardarNotasLocal();
            } else {
                _conciliacionNotas = {};
            }
        } catch (e) {
            console.warn('CXC: no se pudo leer la conciliación bancaria del servidor; se usa la copia local.', e);
        }
        _mapaConciliacion = null;
        _actualizarBotonNoReportadas();
    }

    // ── Comparación tolerante de nombres ──
    // La conciliación usa nombres abreviados o mal escritos ("KOOP", "VERIHUZCA",
    // "ABASATO LAS CUADRAS", "LIC TURENA"). Se comparan palabras significativas,
    // aceptando prefijos y una letra de diferencia.
    const _PALABRAS_VACIAS = new Set(['de', 'la', 'el', 'los', 'las', 'y', 'del', 'ca', 'fp', 'c', 'a', 'bodega', 'bodegon', 'abasto', 'comercializadora', 'inversiones', 'variedades', 'panaderia', 'licoreria', 'lic', 'licores', 'emprendimiento', 'minimarket', 'mini', 'market', 'tienda', 'kiosco', 'charcuteria', 'distribuidora', 'restaurant', 'restaurante', 'pasteleria', 'super']);
    const _palabrasNombre = (s) => normalizeStr(s).split(' ').filter(t => t.length > 1 && !_PALABRAS_VACIAS.has(t));
    function _distancia1(a, b) {
        if (Math.abs(a.length - b.length) > 1) return false;
        let i = 0, j = 0, dif = 0;
        while (i < a.length && j < b.length) {
            if (a[i] === b[j]) { i++; j++; continue; }
            if (++dif > 1) return false;
            if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
        }
        return dif + (a.length - i) + (b.length - j) <= 1;
    }
    const _mismaPalabra = (x, y) => x === y
        || (x.length >= 4 && y.length >= 4 && (x.startsWith(y) || y.startsWith(x)))
        || (x.length >= 5 && y.length >= 5 && _distancia1(x, y));
    function _similitudNombre(nombreConc, palabrasCliente) {
        const tc = _palabrasNombre(nombreConc);
        if (!tc.length) return 0;
        let mejor = 0;
        palabrasCliente.forEach(tn => {
            if (!tn.length) return;
            const n = tc.filter(t => tn.some(u => _mismaPalabra(t, u))).length;
            mejor = Math.max(mejor, n / tc.length);
        });
        return mejor;
    }

    // ── Medio de pago de cada fila de la conciliación ──
    // La columna BANCO no siempre es un banco: también trae EFECTIVO / E, ZELLE,
    // CAMBIO DAVID, VJ, BANCOLOMBIA... Se clasifica para mostrar en el CXC qué
    // tipo de pago fue y en qué moneda está el monto.
    const _BANCOS_BS = new Set(['MERCANTIL', 'VENEZUELA', 'BANESCO', 'PROVINCIAL', 'BNC', 'BICENTENARIO', 'TESORO', 'EXTERIOR', 'BANCAMIGA', 'SOFITASA', 'PLAZA', 'CARONI', 'ACTIVO', 'BANCARIBE', 'BANPLUS', 'VENEZOLANO DE CREDITO', 'DEL SUR', 'FONDO COMUN', 'BFC', '100% BANCO', 'BANCRECER', 'MI BANCO', 'R4', 'BANGENTE', 'BANFANB', 'AGRICOLA', 'BANAVIH', 'PAGO MOVIL']);
    function _medioPago(r, tasaDelDia) {
        const b = normalizeStr(r.b || '').toUpperCase();
        let tipo;
        if (_BANCOS_BS.has(b) || /^BANCO/.test(b)) tipo = 'Transferencia';
        else if (b === 'EFECTIVO' || b === 'E') tipo = 'Efectivo';
        else if (b === 'ZELLE') tipo = 'Zelle';
        else tipo = (r.b || 'Otro').toString().split(/\s+/).map(w => w.length <= 3 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
        // Moneda del monto: tasa 1 = dólares; tasa del día = bolívares;
        // otra tasa muy distinta (p. ej. 2.800) = otra moneda (pesos).
        let moneda;
        if (r.t <= 1.0001) moneda = '$';
        else if (!tasaDelDia || Math.abs(r.t / tasaDelDia - 1) < 0.08) moneda = 'Bs';
        else moneda = '';
        return { tipo, moneda, esTransferencia: tipo === 'Transferencia' };
    }
    const _montoConMoneda = (x) => x.medio.moneda === 'Bs' ? `Bs. ${_fmtBs(x.bs)}`
        : (x.medio.moneda === '$' ? `$${_fmtUSD(x.bs)}` : `${_fmtBs(x.bs)} <span class="opacity-70">(tasa ${_fmtTasa(x.t)})</span>`);

    // Cruza TODAS las transferencias (T) del CXC con la conciliación cargada.
    // Se hace de forma global para que una transferencia del banco no se asigne
    // a dos filas distintas. Usa índices por monto y por día para que siga siendo
    // rápido con muchos meses cargados.
    function _construirMapaConciliacion() {
        const mapa = new Map();
        const asignadaA = new Map();   // fila de la conciliación → { cliente, fecha }
        const conc = [];
        Object.entries(_conciliacionPorMes).forEach(([mes, rows]) => (rows || []).forEach((r, idx) => {
            const p = (r.f || '').split('/');
            if (p.length !== 3) return;
            conc.push({ ...r, mes, idx, ms: new Date(+p[2], +p[1] - 1, +p[0]).getTime(), centavos: Math.round(r.u * 100) });
        }));
        // Tasa BCV de cada día según las transferencias bancarias (para saber en
        // qué moneda está un pago en efectivo).
        const tasaDia = new Map();
        conc.forEach(x => { if (x.t > 1 && _BANCOS_BS.has(x.b) && !tasaDia.has(x.ms)) tasaDia.set(x.ms, x.t); });
        conc.forEach(x => { x.medio = _medioPago(x, tasaDia.get(x.ms)); });
        const vacio = { mapa, asignadaA, conc, filas: [], usados: new Set() };
        if (!conc.length || !_cxcDataCache) return vacio;
        const maxF = Math.max(...conc.map(x => x.ms));
        const meses = new Set(Object.keys(_conciliacionPorMes));

        const porCentavos = new Map(), porDia = new Map();
        conc.forEach(x => {
            if (!porCentavos.has(x.centavos)) porCentavos.set(x.centavos, []);
            porCentavos.get(x.centavos).push(x);
            if (!porDia.has(x.ms)) porDia.set(x.ms, []);
            porDia.get(x.ms).push(x);
        });
        const DIA = 86400000;
        const deMonto = (u, holgura) => { const c = Math.round(u * 100), out = []; for (let k = c - holgura; k <= c + holgura; k++) (porCentavos.get(k) || []).forEach(x => out.push(x)); return out; };
        const deDias = (ms, dias) => { const out = []; for (let d = -dias; d <= dias; d++) { const k = new Date(ms + d * DIA); k.setHours(0, 0, 0, 0); (porDia.get(k.getTime()) || []).forEach(x => out.push(x)); } return out; };

        const filas = [];
        _cxcDataCache.forEach(c => {
            const palabras = [_palabrasNombre(c.name), _palabrasNombre(c.personName || '')];
            (c.transactions || []).forEach(t => {
                // Transferencias y efectivo: en la conciliación también están los
                // pagos en efectivo, Zelle, cambios, etc., y en el CXC suelen ir como T o E.
                if (t.type !== 'T' && t.type !== 'E') return;
                const f = _fechaTx(t);
                if (!f || !meses.has(_mesClave(f)) || f.getTime() > maxF) return;
                filas.push({ c, t, ms: f.getTime(), u: Math.abs(t.amount || 0), palabras });
            });
        });

        const usados = new Set();
        const asignar = (fila, modo, items) => {
            fila.hecho = true;
            mapa.set(fila.t, { modo, items });
            items.forEach(x => { usados.add(x); asignadaA.set(x, { cliente: fila.c.name, fecha: fila.t.date, modo }); });
        };
        const cerca = (fila) => (a, b) => Math.abs(a.ms - fila.ms) - Math.abs(b.ms - fila.ms);
        const nombreOk = (x, fila) => !_esNoReportada(x) && _similitudNombre(x.c, fila.palabras) >= 0.5;
        const pend = () => filas.filter(f => !f.hecho);

        // 1) Misma fecha, mismo monto en $ y nombre parecido
        pend().forEach(fila => {
            const c = deMonto(fila.u, 1).filter(x => !usados.has(x) && x.ms === fila.ms && nombreOk(x, fila));
            if (c.length) asignar(fila, 'exacto', [c[0]]);
        });
        // 2) Mismo monto y nombre, fecha a ±3 días (pago reportado otro día)
        pend().forEach(fila => {
            const c = deMonto(fila.u, 1).filter(x => !usados.has(x) && Math.abs(x.ms - fila.ms) <= 3 * DIA && nombreOk(x, fila)).sort(cerca(fila));
            if (c.length) asignar(fila, 'fecha_cercana', [c[0]]);
        });
        // 3) Varias transferencias del mismo cliente que suman la fila del CXC
        pend().forEach(fila => {
            const c = deDias(fila.ms, 3).filter(x => !usados.has(x) && nombreOk(x, fila)).sort(cerca(fila)).slice(0, 10);
            let mejor = null;
            for (let m = 1; m < (1 << c.length); m++) {
                const sub = c.filter((_, k) => m & (1 << k));
                if (sub.length < 2 || sub.length > 4) continue;
                const suma = sub.reduce((s, x) => s + x.u, 0);
                if (Math.abs(suma - fila.u) <= 0.011 * sub.length && (!mejor || sub.length < mejor.length)) mejor = sub;
            }
            if (mejor) asignar(fila, 'suma', mejor);
        });
        // 4) Misma fecha y monto, sin nombre reconocible, pero única en ambos lados
        //    (incluye las NO REPORTADAS: si cuadran exacto y sin otra opción, se asocian).
        pend().forEach(fila => {
            const c = deMonto(fila.u, 1).filter(x => !usados.has(x) && x.ms === fila.ms);
            const otras = pend().filter(g => g !== fila && g.ms === fila.ms && Math.abs(g.u - fila.u) <= 0.011);
            if (c.length === 1 && !otras.length) asignar(fila, 'sin_nombre', c);
        });
        // 5) Mismo monto y nombre pero la fecha del CXC difiere hasta 10 días
        pend().forEach(fila => {
            const c = deMonto(fila.u, 1).filter(x => !usados.has(x) && Math.abs(x.ms - fila.ms) <= 10 * DIA && nombreOk(x, fila)).sort(cerca(fila));
            if (c.length) asignar(fila, 'fecha_distinta', [c[0]]);
        });
        // 6) Mismo nombre y fecha, diferencia de pocos centavos en $
        pend().forEach(fila => {
            const c = deDias(fila.ms, 1).filter(x => !usados.has(x) && Math.abs(x.u - fila.u) <= 0.05 && nombreOk(x, fila)).sort((a, b) => Math.abs(a.u - fila.u) - Math.abs(b.u - fila.u));
            if (c.length) asignar(fila, 'centavos', [c[0]]);
        });

        return { mapa, asignadaA, conc, filas, usados };
    }

    function _obtenerMapaConciliacion() {
        if (!_mapaConciliacion) _mapaConciliacion = _construirMapaConciliacion();
        return _mapaConciliacion;
    }

    function _resumenConciliacion(mesesCargados) {
        const r = _obtenerMapaConciliacion();
        const enMeses = (x) => mesesCargados.some(m => (x.f || '').endsWith(`/${+m.split('-')[1]}/${m.split('-')[0]}`));
        return {
            usadas: r.usados.size,
            filasSin: r.filas.filter(f => !f.hecho).map(f => ({ fecha: f.t.date, cliente: f.c.name, monto: f.u })),
            concSin: r.conc.filter(x => !r.usados.has(x) && enMeses(x))
        };
    }

    // HTML del monto en Bs de una transacción T/E para el estado de cuenta.
    // compacto=false: modal de detalle · compacto=true: imagen compartida.
    function _htmlBsTransaccion(t, compacto) {
        if (t.type !== 'T' && t.type !== 'E') return '';
        const cls = compacto
            ? { nota: 'text-[10px] text-gray-500 font-normal', monto: 'text-xs text-gray-700 font-bold', alerta: 'text-[10px] text-amber-700' }
            : { nota: 'text-[9px] text-gray-400 font-normal leading-none mt-1 text-right', monto: 'text-[11px] text-gray-800 font-bold leading-tight text-right', alerta: 'text-[9px] text-amber-700 leading-tight text-right' };

        {
            const r = _obtenerMapaConciliacion();
            const m = r.mapa.get(t);
            if (m) {
                const bsTotal = m.items.reduce((s, x) => s + x.bs, 0);
                const medio = m.items[0].medio;
                const mismoMedio = m.items.every(x => x.medio.tipo === medio.tipo && x.medio.moneda === medio.moneda);
                const bancos = medio.esTransferencia ? [...new Set(m.items.map(x => x.b).filter(Boolean))].join(' / ') : '';
                const etiqueta = `${medio.tipo}${bancos ? ' · ' + bancos : ''}`;
                const montoTxt = mismoMedio
                    ? (medio.moneda === 'Bs' ? `Bs. ${_fmtBs(bsTotal)}` : (medio.moneda === '$' ? `$${_fmtUSD(bsTotal)}` : `${_fmtBs(bsTotal)}`))
                    : m.items.map(_montoConMoneda).join(' + ');
                let extra = '';
                if (m.modo === 'suma') extra = `<div class="${escHTML(cls.nota)}">${m.items.length} pagos: ${m.items.map(_montoConMoneda).join(' + ')}</div>`;
                if (m.modo === 'fecha_cercana' || m.modo === 'fecha_distinta') extra += `<div class="${m.modo === 'fecha_distinta' ? escHTML(cls.alerta) : escHTML(cls.nota)}">En el banco: ${escHTML([...new Set(m.items.map(x => x.f))].join(', '))}</div>`;
                if (m.modo === 'centavos') extra += `<div class="${escHTML(cls.alerta)}">En el banco: $${m.items[0].u.toFixed(2)} (CXC $${Math.abs(t.amount).toFixed(2)})</div>`;
                if (m.modo === 'sin_nombre') extra += `<div class="${escHTML(cls.nota)}">En el banco: "${escHTML(m.items[0].c || 'sin nombre')}"</div>`;
                const tasa = (m.items.length === 1 && medio.moneda !== '$') ? ` · Tasa: ${_fmtTasa(m.items[0].t)}` : '';
                return `<div class="${escHTML(cls.nota)}"><span class="text-emerald-700 font-semibold">✓ ${escHTML(etiqueta)}</span>${tasa}</div>`
                    + `<div class="${escHTML(cls.monto)}">${montoTxt}</div>${extra}`;
            }
        }

        // Sin conciliación: monto referencial con la tasa del día
        const f = _fechaTx(t);
        const iso = f ? `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}` : '';
        const rate = _tasasCache[iso];
        if (!rate) return `<div class="${escHTML(cls.nota)} italic">Sin tasa registrada</div>`;
        const bsVal = Math.abs(t.amount) * rate;
        const periodoCargado = t.type === 'T' && f && _conciliacionPorMes[_mesClave(f)];
        const nota = periodoCargado ? ' · no está en la conciliación' : '';
        return `<div class="${escHTML(cls.nota)}">Tasa: ${_fmtTasa(rate)} · referencial${nota}</div>`
            + `<div class="${compacto ? 'text-xs text-gray-500 font-bold' : 'text-[11px] text-gray-500 font-bold leading-tight text-right'}">≈ Bs. ${_fmtBs(bsVal)}</div>`;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // CARGA DEL CXC DIRECTAMENTE DESDE EL PDF ORIGINAL
    // ─────────────────────────────────────────────────────────────────────────
    // El PDF del CXC tiene texto real (no es una imagen), así que se lee con
    // pdf.js y se reconstruye cada fila por su posición en la página. Cada
    // cliente empieza en una página con CLIENTE / NOMBRE / TOTALES y la tabla
    // FECHA · F-E-T · DEUDA Y ABONOS · VACÍO 1/4 · 350 · 1.25 · RETENCIÓN; si el
    // historial no cabe, sigue en la página siguiente sin encabezado.
    // Produce exactamente la misma estructura que la carga desde Excel, así que
    // el resto del sistema no cambia. Evita la conversión con ilovepdf, que a
    // veces rompía nombres, fechas o celdas.

    // Filas de texto de una página: [{ y, items:[{x, s}] }] de arriba hacia abajo.
    async function _filasPaginaPdf(page) {
        const tc = await page.getTextContent();
        const filas = [];
        tc.items.forEach(it => {
            const s = (it.str || '').trim();
            if (!s) return;
            const x = it.transform[4], y = it.transform[5];
            let fila = filas.find(f => Math.abs(f.y - y) < 3);
            if (!fila) { fila = { y, items: [] }; filas.push(fila); }
            fila.items.push({ x, s });
        });
        filas.forEach(f => f.items.sort((a, b) => a.x - b.x));
        return filas.sort((a, b) => b.y - a.y);
    }

    async function _clientesDesdePdf(buffer, alAvanzar) {
        const pdfjsLib = await _cargarPdfJs();
        const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
        const allClients = [];
        const hojasSinNombre = [];
        let actual = null;
        // Límites de columnas (x). Se recalculan con el encabezado de cada página
        // de cliente; las páginas de continuación usan los de la anterior.
        let col = { tipoDesde: 95, montoDesde: 118, vacioDesde: 170, retDesde: 272, retHasta: 312 };
        const esFecha = (s) => /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s);
        const valorCelda = (items) => {
            // Solo cifras: a la derecha de la retención hay columnas de notas
            // (fechas, "100.000 COP"...) que no son parte del CXC.
            const txt = items.filter(i => /^[-$\d.,\s]+$/.test(i.s)).map(i => i.s).join('').replace(/[$\s]/g, '').trim();
            if (!txt || /^-+$/.test(txt)) return 0;
            const n = _numeroVE(txt);
            return isNaN(n) ? 0 : n;
        };

        let fechaArchivo = null;
        for (let p = 1; p <= pdf.numPages; p++) {
            if (alAvanzar && p % 20 === 0) alAvanzar(p, pdf.numPages);
            const filas = await _filasPaginaPdf(await pdf.getPage(p));
            if (!filas.length) continue;
            // La fecha del CXC va arriba en la primera página (junto a "FACTURA").
            if (!fechaArchivo) {
                const it = filas.slice(0, 6).flatMap(f => f.items).find(i => esFecha(i.s));
                if (it) fechaArchivo = _msDeFecha(it.s);
            }

            let filaCliente = filas.find(f => f.items[0].s.toUpperCase() === 'CLIENTE' && f.items.length > 1 && f.items[0].x < 90);
            // A veces en el PDF original la celda "CLIENTE" sale dañada (p. ej. "3/7/1900"
            // en LICORERIA TORCOROMA). Se reconoce la página por sus filas NOMBRE y
            // TOTALES: la fila de arriba de NOMBRE es la del cliente.
            if (!filaCliente) {
                const iNombre = filas.findIndex(f => f.items[0].s.toUpperCase() === 'NOMBRE' && f.items[0].x < 90);
                const hayTotales = filas.some(f => f.items[0].s.toUpperCase() === 'TOTALES');
                if (iNombre > 0 && hayTotales) {
                    const arriba = filas[iNombre - 1];
                    const nombreItems = arriba.items.filter(i => i.x >= 95);
                    if (nombreItems.length) filaCliente = { y: arriba.y, items: [{ x: 52, s: 'CLIENTE' }, ...nombreItems] };
                }
            }
            if (filaCliente) {
                const nombre = filaCliente.items.slice(1).map(i => i.s).join(' ').replace(/\s+/g, ' ').trim();
                const filaNombre = filas.find(f => f.items[0].s.toUpperCase() === 'NOMBRE' && f.items[0].x < 90);
                const personName = filaNombre ? filaNombre.items.slice(1).map(i => i.s).join(' ').replace(/\s+/g, ' ').trim() : '';
                // Columnas a partir del encabezado de la tabla
                const todos = filas.flatMap(f => f.items);
                const xDe = (re) => { const it = todos.find(i => re.test(i.s.toUpperCase())); return it ? it.x : null; };
                const xDeuda = xDe(/^DEUDA/), xRet = xDe(/^RETE[NC]/);
                const xVacios = todos.filter(i => /^VAC[IÍ]O/.test(i.s.toUpperCase())).map(i => i.x).sort((a, b) => a - b);
                const xTipo = xDe(/^F-$/);
                if (xDeuda && xRet && xVacios.length) {
                    col = {
                        tipoDesde: (xTipo || 104) - 9,
                        montoDesde: (xTipo || 104) + 14,
                        vacioDesde: xVacios[0] - 5,
                        retDesde: xRet - 2,
                        retHasta: xRet + 40
                    };
                }
                const filaTot = filas.find(f => f.items[0].s.toUpperCase() === 'TOTALES');
                const monto = filaTot ? valorCelda(filaTot.items.filter(i => i.x >= col.montoDesde && i.x < col.vacioDesde)) : 0;
                if (!nombre) { hojasSinNombre.push(`página ${p}`); actual = null; continue; }
                actual = { name: nombre, personName, amount: monto, sheetName: `Página ${p}`, transactions: [] };
                allClients.push(actual);
            } else {
                // Página de continuación: solo si sus filas parecen movimientos
                // (fecha + letra de operación). Así no se pegan al último cliente
                // las listas del final (consignaciones, vendedores, totales).
                const pareceMovimientos = filas.slice(0, 6).some(f =>
                    esFecha(f.items[0].s) && f.items[0].x < col.tipoDesde &&
                    f.items.some(i => i.x >= col.tipoDesde && i.x < col.montoDesde && /^[A-Z%][A-Z. ]{0,3}$/i.test(i.s)));
                if (!pareceMovimientos) continue;
            }
            if (!actual) continue;

            filas.forEach(f => {
                const primero = f.items[0];
                if (!esFecha(primero.s) || primero.x >= col.tipoDesde) return;
                const tipoRaw = f.items.filter(i => i.x >= col.tipoDesde && i.x < col.montoDesde && i.s !== '$').map(i => i.s).join(' ').trim().toUpperCase();
                const montoDeuda = valorCelda(f.items.filter(i => i.x >= col.montoDesde && i.x < col.vacioDesde));
                const montoReten = valorCelda(f.items.filter(i => i.x >= col.retDesde && i.x < col.retHasta));

                // Misma clasificación que la carga desde Excel
                let type;
                if (tipoRaw.startsWith('C') || tipoRaw.includes('CONSIG')) type = 'C';
                else if (montoDeuda === 0 && montoReten !== 0) type = 'R';
                else if (!tipoRaw) type = 'F';
                else type = tipoRaw;
                if (montoDeuda === 0 && montoReten === 0) return;

                const fecha = primero.s;
                const esAbono = (type !== 'F' && type !== 'C' && type !== 'R');
                if (esAbono && montoReten !== 0) {
                    actual.transactions.push({ date: fecha, type: 'R', amount: montoReten, retencion: montoReten });
                    actual.transactions.push({ date: fecha, type, amount: montoDeuda, retencion: 0 });
                } else {
                    actual.transactions.push({ date: fecha, type, amount: type === 'R' ? montoReten : montoDeuda, retencion: montoReten });
                }
            });
        }
        return { allClients, hojasSinNombre, fechaArchivo };
    }

    async function _subirCxcDesdePdf(file) {
        _showModal('Procesando', 'Leyendo el PDF del CXC... (puede tardar un poco)', null, '', null, false);
        const buffer = await file.arrayBuffer();
        const { allClients, hojasSinNombre, fechaArchivo } = await _clientesDesdePdf(buffer, (p, n) => {
            _showModal('Procesando', `Leyendo el PDF del CXC... página ${escHTML(p)} de ${escHTML(n)}`, null, '', null, false);
        });
        if (!allClients.length) {
            _showModal('Error', 'No se encontraron clientes en el PDF. Verifique que sea el CXC original (con páginas CLIENTE / NOMBRE / TOTALES).');
            return;
        }
        await uploadCXCToFirebase(allClients, hojasSinNombre, fechaArchivo);
    }

    // --- SINCRONIZACIÓN Y CARGA DE DATOS ---
    async function syncAndLoadData() {
        const statusLabel = document.getElementById('dataStatusLabel');
        
        const localData = await loadFromLocalDB();
        const localDateStr = localStorage.getItem(LS_KEY_DATE);
        
        if (localData) {
            _pintarFechaCXC(localDateStr);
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
                        _pintarFechaCXC(serverDate);
                        updateUI(serverDate);
                    }
                } else if (serverDate && localDate > serverDate) {
                    // La última carga hecha en este teléfono no llegó al servidor: la fecha
                    // que se ve es la de esa carga local, no la que tienen los demás.
                    if (statusLabel) statusLabel.textContent = "Solo en este teléfono (sin subir).";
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
        _mapaConciliacion = null; // el cruce con la conciliación depende de los datos del CXC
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
            const safeName = client.name;   // escJS lo protege en cada botón
            
            let bsTotalHtml = '';
            if (currentRate > 0 && amount !== 0) {
                const bsTotal = amount * currentRate;
                bsTotalHtml = `<p class="text-[11px] text-gray-500 font-semibold leading-tight mt-0.5">Bs. ${bsTotal.toLocaleString('es-VE', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</p>`;
            }

            html += `
                <div class="${bgClass} p-3 rounded-lg shadow-sm border border-gray-200 flex flex-col gap-2">
                    <div class="flex justify-between items-start">
                        <div class="max-w-[65%]">
                            <h3 class="font-bold text-gray-800 text-base leading-tight break-words">${escHTML(client.name)}</h3>
                        </div>
                        <div class="text-right">
                            <p class="text-[9px] text-gray-500 uppercase font-bold tracking-wider">${amountLabel}</p>
                            <p class="text-xl font-bold ${amountClass} leading-none mt-0.5">$${Math.abs(amount).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</p>
                            ${bsTotalHtml}
                        </div>
                    </div>
                    
                    <div class="flex gap-2 mt-0.5">
                        <button onclick="window.cxcModule.showClientDetailsByName('${escJS(safeName)}')" 
                            class="flex-1 py-1.5 bg-[#16305C] text-white font-semibold rounded hover:bg-[#0F2346] active:bg-blue-800 transition flex justify-center items-center gap-1.5 text-xs">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
                            Detalle
                        </button>
                        <button onclick="window.cxcModule.handleShareClientHistory('${escJS(safeName)}')" 
                            class="flex-1 py-1.5 bg-[#16305C] text-white font-semibold rounded hover:bg-[#0F2346] active:bg-orange-700 transition flex justify-center items-center gap-1.5 text-xs">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" /></svg>
                            Compartir
                        </button>
                    </div>
                </div>
            `;
        });
        container.innerHTML = html;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // PANTALLAS COMPLETAS DEL CXC (estado de cuenta y No Reportadas)
    // ═══════════════════════════════════════════════════════════════════════
    // En el teléfono el modal genérico deja márgenes y obliga a desplazar dentro
    // de una caja pequeña. Estas pantallas ocupan todo el alto disponible
    // (100dvh), con cabecera fija en azul corporativo y la lista desplazándose
    // debajo. El botón "atrás" de Android también las cierra.
    // Van por debajo del modal genérico (z 10000) para que las lupas y avisos
    // se abran encima.

    const _AZUL = '#16305C';
    let _pantallaEnHistorial = false;

    function _abrirPantalla(html) {
        let el = document.getElementById('cxcPantalla');
        if (!el) {
            el = document.createElement('div');
            el.id = 'cxcPantalla';
            el.className = 'fixed inset-0 z-[9000] bg-slate-100 flex flex-col text-left';
            el.style.height = '100dvh';
            document.body.appendChild(el);
            document.body.style.overflow = 'hidden';
            try { history.pushState({ cxcPantalla: true }, ''); _pantallaEnHistorial = true; } catch (e) { _pantallaEnHistorial = false; }
        }
        el.innerHTML = html;
        return el;
    }

    function cerrarPantalla(desdeHistorial) {
        const el = document.getElementById('cxcPantalla');
        if (!el) return;
        el.remove();
        document.body.style.overflow = '';
        if (_pantallaEnHistorial && desdeHistorial !== true) {
            _pantallaEnHistorial = false;
            try { history.back(); } catch (e) { /* sin historial */ }
        }
        _pantallaEnHistorial = false;
    }
    window.addEventListener('popstate', () => {
        if (document.getElementById('cxcPantalla')) { _pantallaEnHistorial = false; cerrarPantalla(true); }
    });

    const _icono = {
        atras: '<svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M15 19l-7-7 7-7"/></svg>',
        compartir: '<svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"/></svg>',
        lupa: '<svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>',
        calc: '<svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>'
    };

    const _fmtUSD = (n) => Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const _DIAS_ES = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

    function _tasaMasReciente() {
        const fechas = Object.keys(_tasasCache || {}).sort();
        const f = fechas[fechas.length - 1];
        return f ? { iso: f, rate: Number(_tasasCache[f]) } : null;
    }

    // Estilo de cada tipo de movimiento
    const _TIPOS_MOV = {
        F: { etiqueta: 'Venta', fondo: '#FDECEC', color: '#B42318', grupo: 'venta' },
        C: { etiqueta: 'Consignación', fondo: '#FFF1E0', color: '#B54708', grupo: 'venta' },
        T: { etiqueta: 'Transferencia', fondo: '#E7F6EC', color: '#067647', grupo: 'pago' },
        E: { etiqueta: 'Efectivo', fondo: '#E7F6EC', color: '#067647', grupo: 'pago' },
        R: { etiqueta: 'Retención', fondo: '#F1ECFB', color: '#6941C6', grupo: 'pago' },
        '%': { etiqueta: 'Descuento', fondo: '#E8F1FB', color: '#175CD3', grupo: 'otro' },
        D: { etiqueta: 'Descuento', fondo: '#E8F1FB', color: '#175CD3', grupo: 'otro' },
        P: { etiqueta: 'Prestado', fondo: '#EEF0F3', color: '#475467', grupo: 'otro' },
        O: { etiqueta: 'Obsequio', fondo: '#EEF0F3', color: '#475467', grupo: 'otro' }
    };

    // ─────────────────────────── ESTADO DE CUENTA ───────────────────────────
    function showClientDetailsByName(clientName) {
        const client = _cxcDataCache.find(c => c.name === clientName);
        if (!client) return;

        const safeClientName = client.name;   // escJS lo protege en cada botón
        const safePersonName = client.personName || '';
        const allTxs = client.transactions || [];

        // Matemática igual al Excel: la deuda total incluye la consignación.
        const deudaTotal = client.amount || 0;
        const totalConsignado = allTxs.filter(t => t.type === 'C').reduce((s, t) => s + t.amount, 0);
        const totalFacturado = deudaTotal - totalConsignado;
        const tieneRetencion = allTxs.some(t => (t.retencion || 0) !== 0);
        const retencionPendiente = allTxs.reduce((s, t) => s + (t.retencion || 0), 0);

        const ordenadas = ordenarPorFechaDesc(allTxs);
        const ultimoPago = ordenadas.find(t => t.type === 'T' || t.type === 'E');
        const tasa = _tasaMasReciente();
        const etiquetaDeuda = deudaTotal < -0.004 ? 'SALDO A FAVOR' : (tieneRetencion ? 'DEUDA NETA' : 'DEUDA TOTAL');
        const conteo = { todos: allTxs.length, venta: 0, pago: 0, otro: 0 };
        allTxs.forEach(t => { conteo[(_TIPOS_MOV[t.type] || { grupo: 'otro' }).grupo]++; });

        // ── Movimientos agrupados por mes ──
        let listaHTML = '';
        let mesActual = null;
        ordenadas.forEach(t => {
            const f = _fechaTx(t);
            const mes = f ? `${_MESES_ES[f.getMonth()]} ${f.getFullYear()}` : 'Sin fecha';
            if (mes !== mesActual) {
                mesActual = mes;
                listaHTML += `<div class="cxc-mes sticky top-0 z-10 px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 bg-slate-100/95 backdrop-blur border-b border-slate-200">${mes}</div>`;
            }
            const tipo = _TIPOS_MOV[t.type] || { etiqueta: t.type || 'Otro', fondo: '#EEF0F3', color: '#475467', grupo: 'otro' };
            const reten = t.retencion || 0;
            // En ventas con retención el FACTURADO es deuda + retención (así cuadra el ticket)
            const facturado = t.type === 'F' ? (t.amount + reten) : t.amount;
            const esCargo = facturado > 0;
            const colorMonto = t.type === 'C' ? 'text-orange-600' : (esCargo ? 'text-red-600' : 'text-emerald-700');
            const signo = esCargo ? '+' : '−';
            const lupa = t.type === 'F' ? `
                <button onclick="window.cxcModule.searchSaleDetails('${escJS(safeClientName)}', '${escJS(t.date)}', ${Number(facturado) || 0}, '${escJS(safePersonName)}')"
                    class="ml-1.5 w-8 h-8 rounded-full bg-blue-50 text-blue-700 border border-blue-200 active:bg-blue-100 flex items-center justify-center shrink-0" title="Ver el recibo de esta venta">${_icono.lupa}</button>` : '';
            const detalleReten = (t.type === 'F' && reten > 0)
                ? `<p class="text-[11px] text-slate-500 mt-0.5">Retención <b class="text-purple-700">−$${_fmtUSD(reten)}</b> · Neto <b class="text-slate-700">$${_fmtUSD(t.amount)}</b></p>` : '';
            const bs = (t.type === 'T' || t.type === 'E') ? _htmlBsTransaccion(t, false) : '';
            const diaSemana = f ? _DIAS_ES[f.getDay()] : '';
            listaHTML += `
                <div class="cxc-mov flex items-start gap-3 px-4 py-3 bg-white border-b border-slate-100" data-grupo="${escHTML(tipo.grupo)}">
                    <div class="w-10 h-10 rounded-xl flex items-center justify-center text-xs font-extrabold shrink-0" style="background:${escHTML(tipo.fondo)};color:${escHTML(tipo.color)}">${escHTML((t.type || '?').slice(0, 2))}</div>
                    <div class="flex-1 min-w-0">
                        <p class="text-[15px] font-semibold text-slate-800 leading-tight">${escHTML(tipo.etiqueta)}</p>
                        <p class="text-xs text-slate-500 mt-0.5">${diaSemana} ${f ? _fmtFecha(f) : escHTML(t.date)}</p>
                        ${detalleReten}
                    </div>
                    <div class="text-right shrink-0 max-w-[58%]">
                        <div class="flex items-center justify-end">
                            <span class="text-base font-bold tabular-nums ${colorMonto}">${signo}$${_fmtUSD(facturado)}</span>
                            ${lupa}
                        </div>
                        ${bs}
                    </div>
                </div>`;
        });
        if (!allTxs.length) {
            listaHTML = `<div class="p-8 text-center text-sm text-slate-500">${deudaTotal !== 0
                ? 'Sin movimientos en el historial. La deuda mostrada es el saldo inicial (nuevo punto de partida).'
                : 'Sin movimientos registrados.'}</div>`;
        }

        const tarjeta = (etiqueta, valor, extra = '', ancho = '') => `
            <div class="rounded-xl bg-white/10 px-3 py-1.5 min-w-0 ${ancho}">
                <p class="text-[10px] font-semibold uppercase tracking-wider text-blue-100/80 truncate">${etiqueta}</p>
                <div class="flex items-center justify-between gap-1 mt-0.5"><p class="text-[15px] font-bold tabular-nums truncate">${valor}</p>${extra}</div>
            </div>`;
        const tarjetas = [];
        if (totalConsignado > 0) {
            tarjetas.push(tarjeta('Venta facturada', `$${_fmtUSD(totalFacturado)}`));
            tarjetas.push(tarjeta('Consignación', `<span class="text-orange-200">$${_fmtUSD(totalConsignado)}</span>`,
                `<button onclick="window.cxcModule.searchConsolidatedConsignments('${escJS(safeClientName)}')" class="w-7 h-7 rounded-full bg-orange-400/90 text-white flex items-center justify-center shrink-0" title="Ver detalle de consignaciones">${_icono.lupa}</button>`));
        }
        if (tieneRetencion) tarjetas.push(tarjeta('Retención pendiente', `$${_fmtUSD(retencionPendiente)}`));
        // La última tarjeta ocupa las dos columnas si quedan en número impar
        tarjetas.push(tarjeta('Último pago', ultimoPago ? `${_fmtFecha(_fechaTx(ultimoPago))}` : '—', '', tarjetas.length % 2 === 0 ? 'col-span-2' : ''));

        const filtro = (clave, texto) => `
            <button data-filtro="${clave}" onclick="window.cxcModule.filtrarMovimientos('${escJS(clave)}')"
                class="cxc-filtro flex-1 py-2 text-xs font-semibold rounded-lg transition ${clave === 'todos' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}">${texto} <span class="opacity-60">${escHTML(conteo[clave])}</span></button>`;

        _abrirPantalla(`
            <div class="shrink-0 text-white" style="background:${_AZUL};padding-top:env(safe-area-inset-top)">
                <div class="flex items-center gap-2 px-2 pt-2">
                    <button onclick="window.cxcModule.cerrarPantalla()" class="w-10 h-10 rounded-full flex items-center justify-center active:bg-white/15" title="Volver">${_icono.atras}</button>
                    <div class="flex-1 min-w-0">
                        <p class="text-[10px] uppercase tracking-widest text-blue-100/80 font-semibold">Estado de cuenta</p>
                        <h2 class="text-base font-bold leading-tight truncate">${escHTML(client.name)}</h2>
                        ${client.personName && client.personName !== client.name ? `<p class="text-xs text-blue-100/80 truncate">${escHTML(client.personName)}</p>` : ''}
                    </div>
                    <button onclick="window.cxcModule.handleShareClientHistory('${escJS(safeClientName)}')" class="w-10 h-10 rounded-full flex items-center justify-center active:bg-white/15" title="Compartir historial">${_icono.compartir}</button>
                </div>
                <div class="px-4 pt-2 pb-3">
                    <p class="text-[11px] font-semibold tracking-wider text-blue-100/80">${etiquetaDeuda}</p>
                    <p class="text-[32px] leading-none font-extrabold tabular-nums mt-1 ${deudaTotal < -0.004 ? 'text-emerald-300' : ''}">$${_fmtUSD(deudaTotal)}</p>
                    ${tasa && deudaTotal !== 0 ? `<p class="text-xs text-blue-100/80 mt-1">≈ Bs. ${_fmtBs(Math.abs(deudaTotal) * tasa.rate)} · tasa ${_fmtTasa(tasa.rate)}</p>` : ''}
                    <div class="grid grid-cols-2 gap-2 mt-2.5">${tarjetas.join('')}</div>
                </div>
            </div>
            <div class="shrink-0 bg-white border-b border-slate-200 px-3 py-2 space-y-2">
                <div class="flex gap-1 bg-slate-100 rounded-xl p-1">
                    ${filtro('todos', 'Todos')}${filtro('venta', 'Ventas')}${filtro('pago', 'Pagos')}${conteo.otro ? filtro('otro', 'Otros') : ''}
                </div>
                <details class="group">
                    <summary class="list-none flex items-center gap-2 text-xs font-semibold text-emerald-800 cursor-pointer select-none">
                        ${_icono.calc} Simular un pago en Bs.
                        <span class="ml-auto text-slate-400 group-open:rotate-180 transition">▾</span>
                    </summary>
                    <div class="mt-2 pb-1">
                        <div class="flex gap-2">
                            <input type="number" id="simAbonoBs" inputmode="decimal" placeholder="Monto en Bs."
                                oninput="window.cxcModule.simularAbono(${Number(deudaTotal) || 0})"
                                class="flex-1 text-base border border-emerald-300 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-emerald-400">
                            <button onclick="document.getElementById('simAbonoBs').value='';window.cxcModule.simularAbono(${Number(deudaTotal) || 0})"
                                class="px-3 bg-slate-100 text-slate-500 rounded-lg text-xs font-bold">Limpiar</button>
                        </div>
                        <div id="simAbonoResultado" class="mt-2 text-xs text-slate-500">Ingresa el monto en bolívares del abono para ver cómo quedaría la deuda. Solo es un cálculo: no modifica el CXC.</div>
                    </div>
                </details>
            </div>
            <div id="cxcMovimientos" class="flex-1 overflow-y-auto overscroll-contain" style="padding-bottom:env(safe-area-inset-bottom)">
                ${listaHTML}
            </div>
        `);
    }

    function filtrarMovimientos(grupo) {
        const cont = document.getElementById('cxcMovimientos');
        if (!cont) return;
        cont.querySelectorAll('.cxc-mov').forEach(el => { el.style.display = (grupo === 'todos' || el.dataset.grupo === grupo) ? '' : 'none'; });
        // Ocultar los títulos de mes que quedaron sin movimientos visibles
        cont.querySelectorAll('.cxc-mes').forEach(h => {
            let sig = h.nextElementSibling, hay = false;
            while (sig && !sig.classList.contains('cxc-mes')) { if (sig.style.display !== 'none') { hay = true; break; } sig = sig.nextElementSibling; }
            h.style.display = hay ? '' : 'none';
        });
        document.querySelectorAll('#cxcPantalla .cxc-filtro').forEach(b => {
            const activo = b.dataset.filtro === grupo;
            b.classList.toggle('bg-white', activo); b.classList.toggle('text-slate-900', activo); b.classList.toggle('shadow-sm', activo);
            b.classList.toggle('text-slate-500', !activo);
        });
        cont.scrollTop = 0;
    }

    // ───────────────────────── CONCILIACIÓN BANCARIA ─────────────────────────
    // Vista de la conciliación completa del mes, con las mismas columnas del PDF
    // (fecha, cliente, banco, monto Bs, tasa BCV, dólar). Las transferencias
    // "NO REPORTADA" (amarillas en el PDF) se resaltan igual y se pueden ver
    // solas con el filtro "No reportadas". Si un cliente asegura que pagó y su
    // pago no aparece en el CXC, aquí se ubica por día, banco y monto.

    // Nota de una fila (columnas G en adelante del Excel). Solo existe para administradores.
    const _notaDe = (r) => ((_conciliacionNotas[r.mes] || {})[r.idx]) || '';

    // Mismas filas que usa el cruce (así se sabe cuáles ya quedaron asociadas al CXC).
    const _noReportadas = () => _obtenerMapaConciliacion().conc.filter(_esNoReportada);

    // Fecha y hora de una carga, siempre en hora de Venezuela: "26/12/26, 7:05 p. m."
    function _fmtFechaHoraCarga(fecha) {
        const d = fecha instanceof Date ? fecha : new Date(fecha);
        if (isNaN(d.getTime())) return '';
        const zona = { timeZone: 'America/Caracas' };
        return d.toLocaleDateString('es-VE', { ...zona, day: '2-digit', month: '2-digit', year: '2-digit' }) + ', ' +
               d.toLocaleTimeString('es-VE', { ...zona, hour: 'numeric', minute: '2-digit', hour12: true });
    }

    // Última carga del CXC (arriba a la derecha). Sin fecha conocida no se muestra nada.
    function _pintarFechaCXC(fecha) {
        const txt = document.getElementById('cxcFechaCargaTxt');
        if (!txt) return;
        const t = fecha ? _fmtFechaHoraCarga(fecha) : '';
        txt.textContent = t;
        document.getElementById('cxcFechaCarga').classList.toggle('hidden', !t);
    }

    // Última carga de la conciliación, de cualquier mes (franja "Conciliación Bancaria")
    function _pintarFechaConciliacion() {
        const el = document.getElementById('concFechaCarga');
        if (!el) return;
        const ms = Object.values(_conciliacionInfo).reduce((m, i) => Math.max(m, Number(i && i.updatedAt) || 0), 0);
        el.textContent = ms ? `Actualizada: ${_fmtFechaHoraCarga(ms)}` : '';
        el.classList.toggle('hidden', !ms);
        el.classList.toggle('block', !!ms);
    }

    function _actualizarBotonNoReportadas() {
        _pintarFechaConciliacion();
        const b = document.getElementById('noReportadasCount');
        if (!b) return;
        // Se cuenta el mes más reciente cargado (el que se está trabajando).
        const meses = Object.keys(_conciliacionPorMes).sort();
        const ultimo = meses[meses.length - 1];
        const n = ultimo ? (_conciliacionPorMes[ultimo] || []).filter(_esNoReportada).length : 0;
        b.textContent = n ? `${n} no reportada${n === 1 ? '' : 's'}` : '';
        b.classList.toggle('hidden', !n);
    }

    // Abreviatura del banco para que la tabla quepa en el teléfono
    const _BANCOS_CORTOS = { MERCANTIL: 'MERC', VENEZUELA: 'BDV', BANESCO: 'BANE', PROVINCIAL: 'PROV', BNC: 'BNC', BICENTENARIO: 'BICE', TESORO: 'TESO', EXTERIOR: 'EXTE', BANCAMIGA: 'BAMI', SOFITASA: 'SOFI', PLAZA: 'PLAZ', CARONI: 'CARO', ACTIVO: 'ACTI' };
    const _bancoCorto = (b) => _BANCOS_CORTOS[b] || (b || '—').slice(0, 4);

    let _concFiltro = 'todas';

    function abrirConciliacion(filtroInicial) {
        _concFiltro = filtroInicial === 'noreport' ? 'noreport' : 'todas';
        const meses = Object.keys(_conciliacionPorMes).sort().reverse();   // más reciente primero
        const ultimaFecha = _obtenerMapaConciliacion().conc.reduce((m, r) => r.ms > m ? r.ms : m, 0);
        const sub = meses.length
            ? `Transferencias recibidas${ultimaFecha ? ` · actualizada al ${_fmtFecha(new Date(ultimaFecha))}` : ''}`
            : 'Aún no se ha cargado ninguna conciliación bancaria';
        const nPorMes = (m) => (_conciliacionPorMes[m] || []).length;
        const segmento = (clave, texto) => `
            <button data-filtro="${clave}" onclick="window.cxcModule.cambiarFiltroConciliacion('${escJS(clave)}')"
                class="conc-filtro flex-1 py-1.5 text-xs font-semibold rounded-lg transition">${texto} <span class="conc-cuenta opacity-60" data-cuenta="${clave}"></span></button>`;

        _abrirPantalla(`
            <div class="shrink-0 text-white" style="background:${_AZUL};padding-top:env(safe-area-inset-top)">
                <div class="flex items-center gap-2 px-2 py-2">
                    <button onclick="window.cxcModule.cerrarPantalla()" class="w-10 h-10 rounded-full flex items-center justify-center active:bg-white/15" title="Volver">${_icono.atras}</button>
                    <div class="flex-1 min-w-0">
                        <h2 class="text-base font-bold leading-tight">Conciliación Bancaria</h2>
                        <p class="text-[11px] text-blue-100/80 truncate">${sub}</p>
                    </div>
                </div>
            </div>
            ${meses.length ? `
            <div class="shrink-0 bg-white border-b border-slate-200 px-3 py-2.5">
                <div class="max-w-4xl mx-auto space-y-2">
                    <div class="flex items-center gap-2">
                        <label for="concMes" class="text-[10px] font-bold uppercase tracking-wider text-slate-500 shrink-0">Mes</label>
                        <select id="concMes" onchange="window.cxcModule.filtrarConciliacion()" class="flex-1 text-base font-semibold border border-slate-300 rounded-lg px-2 py-2 bg-white">
                            <option value="todos">Todos los meses (${escHTML(meses.reduce((s, m) => s + nPorMes(m), 0))})</option>
                            ${meses.map((m, i) => `<option value="${escHTML(m)}" ${i === 0 ? 'selected' : ''}>${escHTML(_nombreMes(m).replace(/^./, c => c.toUpperCase()))} (${nPorMes(m)})</option>`).join('')}
                        </select>
                    </div>
                    <div class="flex gap-1 bg-slate-100 rounded-xl p-1">
                        ${segmento('todas', 'Todas')}${segmento('noreport', 'No reportadas')}
                    </div>
                    <div class="relative">
                        <input type="search" id="concBuscar" oninput="window.cxcModule.filtrarConciliacion()" placeholder="Buscar cliente o monto..."
                            class="w-full text-base border border-slate-300 rounded-lg pl-9 pr-3 py-2 outline-none focus:ring-2 focus:ring-blue-300">
                        <span class="absolute left-3 top-2.5 text-slate-400">${_icono.lupa}</span>
                    </div>
                    <p id="concConteo" class="text-xs text-slate-500"></p>
                </div>
            </div>` : ''}
            <div id="concLista" class="flex-1 overflow-y-auto overscroll-contain p-2 sm:p-4" style="padding-bottom:calc(0.75rem + env(safe-area-inset-bottom))"></div>
        `);
        cambiarFiltroConciliacion(_concFiltro);
    }

    function cambiarFiltroConciliacion(filtro) {
        _concFiltro = filtro;
        document.querySelectorAll('#cxcPantalla .conc-filtro').forEach(b => {
            const activo = b.dataset.filtro === filtro;
            b.classList.toggle('bg-white', activo); b.classList.toggle('text-slate-900', activo); b.classList.toggle('shadow-sm', activo);
            b.classList.toggle('text-slate-500', !activo);
            b.classList.toggle('text-amber-800', !activo && b.dataset.filtro === 'noreport');
        });
        filtrarConciliacion();
    }

    // Lista las transferencias del mes elegido, de la más reciente a la más antigua.
    function filtrarConciliacion() {
        const cont = document.getElementById('concLista');
        if (!cont) return;
        if (!Object.keys(_conciliacionPorMes).length) {
            cont.innerHTML = `<div class="p-6 text-center text-sm text-slate-500">Todavía no hay conciliación bancaria cargada. Un administrador debe cargarla con el botón <b>Conciliación</b>.</div>`;
            return;
        }
        const mes = document.getElementById('concMes').value;     // aaaa-mm, o 'todos'
        const todos = mes === 'todos';
        const nombrePeriodo = todos ? 'ningún mes' : _nombreMes(mes);
        const buscar = (document.getElementById('concBuscar').value || '').trim();
        const delMes = _obtenerMapaConciliacion().conc
            .filter(r => todos || _mesClave(new Date(r.ms)) === mes)
            .sort((a, b) => (b.ms - a.ms));
        // Contadores de los filtros (sobre el mes completo)
        const nNoRep = delMes.filter(_esNoReportada).length;
        document.querySelectorAll('#cxcPantalla .conc-cuenta').forEach(s => {
            s.textContent = s.dataset.cuenta === 'noreport' ? nNoRep : delMes.length;
        });

        let lista = _concFiltro === 'noreport' ? delMes.filter(_esNoReportada) : delMes;
        if (buscar) {
            // Busca por cliente o por monto (Bs o $), aceptando "1.138,04", "1138,04" o "1138.04"
            const texto = normalizeStr(buscar);
            const num = _numeroVE(buscar);
            const digitos = buscar.replace(/[^\d]/g, '');
            const esAdm = window.esAdmin();
            lista = lista.filter(r =>
                normalizeStr(r.c).includes(texto) ||
                (esAdm && normalizeStr(_notaDe(r)).includes(texto)) ||
                (!isNaN(num) && num > 0 && (Math.abs(r.bs - num) <= 1 || Math.abs(r.u - num) <= 0.02)) ||
                (digitos.length >= 3 && (String(Math.round(r.bs * 100)).includes(digitos) || String(Math.round(r.u * 100)).includes(digitos))));
        }

        const asignadas = _obtenerMapaConciliacion().asignadaA;
        // El total en Bs suma solo los pagos en bolívares (no el efectivo en $ ni otras monedas)
        const total = lista.reduce((s, r) => s + (r.medio && r.medio.moneda !== 'Bs' ? 0 : r.bs), 0);
        const totalUsd = lista.reduce((s, r) => s + r.u, 0);
        const verNotas = window.esAdmin();
        document.getElementById('concConteo').innerHTML = lista.length
            ? `<b>${lista.length}</b> transferencia(s) · Bs. ${_fmtBs(total)} · $${_fmtUSD(totalUsd)}`
            : '';
        if (!lista.length) {
            cont.innerHTML = `<div class="p-6 text-center text-sm text-slate-500">${buscar
                ? 'Ninguna transferencia coincide con la búsqueda.'
                : (_concFiltro === 'noreport' ? `No hay transferencias no reportadas en ${escHTML(nombrePeriodo)}.` : `No hay transferencias en ${escHTML(nombrePeriodo)}.`)}</div>`;
            return;
        }

        // Tabla al estilo del PDF. En el teléfono: letra y márgenes más pequeños,
        // fecha sin año (el mes ya está elegido), banco abreviado y el cliente
        // encima de la fecha, para que todo quepa sin desplazar de lado.
        const th = 'px-1 sm:px-2 py-2 text-[9px] sm:text-[10px] font-bold uppercase tracking-wide text-white whitespace-nowrap';
        const td = 'px-1 sm:px-2 py-1.5 sm:py-2 text-[11px] sm:text-sm tabular-nums whitespace-nowrap';
        const MAX = 600;
        let filasHTML = '';
        lista.slice(0, MAX).forEach(r => {
            const f = new Date(r.ms);
            const noRep = _esNoReportada(r);
            const asig = asignadas.get(r);
            // Con "Todos los meses" el teléfono también muestra el año (hay meses de años distintos)
            const fecha = `<span class="hidden sm:inline text-slate-400">${_DIAS_ES[f.getDay()]} </span>${f.getDate()}/${f.getMonth() + 1}${todos ? `<span class="sm:hidden">/${String(f.getFullYear()).slice(-2)}</span>` : ''}<span class="hidden sm:inline">/${f.getFullYear()}</span>`;
            const marca = asig && !noRep ? `<span class="text-emerald-600 font-bold" title="Cruzada con el CXC: ${escHTML(asig.cliente)} (${escHTML(asig.fecha)})">✓</span> ` : '';
            const cliente = noRep ? '<span class="font-bold text-amber-800">NO REPORTADA</span>' : `${marca}${escHTML(r.c)}`;
            filasHTML += `
                <tr class="${noRep ? 'bg-amber-100' : 'bg-white even:bg-slate-50'} border-b ${noRep ? 'border-amber-200' : 'border-slate-100'}">
                    <td class="${td} text-slate-600 hidden sm:table-cell">${fecha}</td>
                    <td class="px-1 sm:px-2 py-1.5 sm:py-2 text-[11px] sm:text-sm text-slate-800 max-w-[7.5rem] sm:max-w-[16rem]">
                        <div class="truncate font-semibold" title="${escHTML((r.c || '').replace(/"/g, '&quot;'))}">${cliente}</div>
                        <div class="sm:hidden text-[10px] text-slate-500 tabular-nums">${fecha}</div>
                        ${verNotas && _notaDe(r) ? `<div class="text-[10px] sm:text-[11px] text-slate-500 italic leading-snug whitespace-normal break-words">📝 ${escHTML(_notaDe(r).replace(/</g, '&lt;'))}</div>` : ''}
                    </td>
                    <td class="${td} text-slate-700 font-semibold"><span class="sm:hidden">${escHTML(_bancoCorto(r.b))}</span><span class="hidden sm:inline">${escHTML(r.b || '—')}</span></td>
                    <td class="${td} text-right font-bold text-slate-900">${_fmtBs(r.bs)}${r.medio && r.medio.moneda !== 'Bs' ? `<div class="text-[9px] font-semibold text-amber-700">${r.medio.moneda === '$' ? 'USD efectivo' : escHTML(r.medio.tipo)}</div>` : ''}</td>
                    <td class="${td} text-right text-slate-600">${_fmtTasa(r.t)}</td>
                    <td class="${td} text-right font-semibold text-slate-900">${_fmtUSD(r.u)}</td>
                </tr>
                ${asig && noRep ? `<tr class="bg-blue-50 border-b border-blue-100"><td colspan="6" class="px-2 py-1 text-[11px] text-blue-800">↳ Posiblemente de <b>${escHTML(asig.cliente)}</b>: cuadra con su transferencia del ${escHTML(asig.fecha)} en el CXC.</td></tr>` : ''}`;
        });
        cont.innerHTML = `
            <div class="max-w-4xl mx-auto bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
                <table class="w-full border-collapse">
                    <thead class="sticky top-0 z-10" style="background:${_AZUL}">
                        <tr>
                            <th class="${th} text-left hidden sm:table-cell">Fecha</th>
                            <th class="${th} text-left">Cliente</th>
                            <th class="${th} text-left">Banco</th>
                            <th class="${th} text-right"><span class="sm:hidden">Bs.S</span><span class="hidden sm:inline">Monto Bs.S</span></th>
                            <th class="${th} text-right"><span class="sm:hidden">Tasa</span><span class="hidden sm:inline">Tasa BCV</span></th>
                            <th class="${th} text-right">Dólar</th>
                        </tr>
                    </thead>
                    <tbody>${filasHTML}</tbody>
                    <tfoot>
                        <tr class="bg-slate-100 border-t-2 border-slate-300">
                            <td class="${td} font-bold text-slate-700 hidden sm:table-cell"></td>
                            <td colspan="2" class="${td} font-bold text-slate-700">TOTAL <span class="font-semibold text-slate-500">(${lista.length})</span></td>
                            <td class="${td} text-right font-extrabold text-slate-900">${_fmtBs(total)}</td>
                            <td class="${td}"></td>
                            <td class="${td} text-right font-extrabold text-slate-900">${_fmtUSD(totalUsd)}</td>
                        </tr>
                    </tfoot>
                </table>
            </div>
            ${lista.length > MAX ? `<p class="text-center text-xs text-slate-500 py-2">Se muestran ${MAX} de ${lista.length}. Use la búsqueda para acotar (el total sí incluye todas).</p>` : ''}`;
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
                    ? f.registros.map(r => `${_fmtFecha(r.fecha)} · $${r.total.toFixed(2)} · ${escHTML(nombreVendedor(r.uid))}`).join('<br>')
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
                    ${resultado.sobrantes.sort((a, b) => (a.fecha || 0) - (b.fecha || 0)).map(r => `<li>${_fmtFecha(r.fecha)} · $${r.total.toFixed(2)} · ${escHTML(nombreVendedor(r.uid))}</li>`).join('')}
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
                    `<p class="text-sm text-gray-600 text-left">No se encontró ningún ticket del sistema que cuadre con la consignación del CXC de <b>${escHTML(clientName)}</b>.</p>${resumenHTML}`,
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
                            <img src="${escURL(dataUrl)}" class="w-full max-h-[50vh] object-contain shadow-sm rounded" alt="Recibo Consignaciones" />
                        </div>
                        <button id="btnCompartirReciboConsignacion" class="w-full py-3 bg-[#16305C] hover:bg-[#0F2346] text-white font-bold rounded-lg shadow-lg transition-colors flex justify-center items-center gap-2">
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
                _showModal('Error', `Formato de fecha inválido para búsqueda: ${escHTML(dateStr)}`);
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
                                        <img src="${escURL(dataUrl)}" class="w-full max-h-[60vh] object-contain shadow-sm rounded" alt="Recibo de Venta" />
                                    </div>
                                    <button id="btnCompartirReciboEncontrado" class="w-full py-3 bg-green-600 hover:bg-green-700 text-white font-bold rounded-lg shadow-lg transition-colors flex justify-center items-center gap-2">
                                        <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" /></svg>
                                        Compartir Ticket
                                    </button>
                                    <button id="btnFacturarReciboEncontrado" class="w-full mt-2 py-2.5 bg-[#EEF3FA] hover:bg-[#DCE7F5] text-[#16305C] font-bold rounded-lg border border-[#BBD2EE] transition-colors flex justify-center items-center gap-2 text-sm">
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
                                            aplicaRetencion:       foundVenta.aplicaRetencion || false,
                                            descuentoTotalAC:      foundVenta.descuentoTotalAC || null
                                        };
                                        if (typeof window.showFacturacionView === 'function') {
                                            // Cerrar el modal del recibo antes de navegar
                                            const m = document.getElementById('modalContainer');
                                            if (m) m.classList.add('hidden');
                                            // Cerrar también el estado de cuenta a pantalla completa: si no,
                                            // Facturación se abría DEBAJO de él y parecía que el botón no hacía nada.
                                            cerrarPantalla();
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
                    ? `<b>${escHTML((clientName || '').toUpperCase())}</b> (${escHTML(personName.toUpperCase())})`
                    : `<b>${escHTML((clientName || '').toUpperCase())}</b>`;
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
                bsAmount = _htmlBsTransaccion(t, true);
            }

            rows += `
                <tr class="border-b border-gray-200">
                    <td class="py-2 px-2 text-sm text-gray-700">${escHTML(t.date)}</td>
                    <td class="py-2 px-2 text-sm font-semibold text-gray-800 ${type === 'C' ? 'text-orange-700' : ''}">${escHTML(typeLabel)}</td>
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
                        <span class="text-lg font-black text-orange-600">$${escHTML(totalConsignado.toLocaleString('en-US', {minimumFractionDigits: 2}))}</span>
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
                    <h1 class="text-xl font-bold text-gray-800">${escHTML(client.name)}</h1>
                    <div class="flex flex-col mt-3 bg-gray-100 p-3 rounded border border-gray-200 shadow-sm">
                        <div class="flex justify-between items-end">
                            <span class="font-bold text-gray-800 text-sm">${tieneRetencion ? 'DEUDA NETA:' : 'DEUDA TOTAL:'}</span>
                            <span class="text-2xl font-black ${deudaTotal > 0 ? 'text-red-600' : 'text-green-600'} leading-none">$${escHTML(deudaTotal.toLocaleString('en-US', {minimumFractionDigits: 2}))}</span>
                        </div>
                        ${tieneRetencion ? `
                        <div class="flex justify-between items-center mt-2 pt-2 border-t border-gray-300">
                            <span class="font-bold text-purple-800 text-xs">RETENCIÓN PENDIENTE:</span>
                            <span class="text-lg font-black ${retencionPendiente > 0 ? 'text-purple-700' : (retencionPendiente < 0 ? 'text-green-600' : 'text-gray-500')} leading-none">$${escHTML(retencionPendiente.toLocaleString('en-US', {minimumFractionDigits: 2}))}</span>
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
                _showModal('Error', `No se pudo compartir el historial.<br><br><span class="text-xs text-gray-500">${escHTML((e && e.message) || e)}</span>`);
            }
        } finally {
            document.body.removeChild(tempDiv);
        }
    }

    async function handleFileUpload(event) {
        const file = event.target.files[0];
        if (!file) return;
        if (!window.esAdmin()) { event.target.value = ''; _showModal('Acceso denegado', 'Solo un administrador puede cargar el CXC.'); return; }
        // PDF original del CXC: se lee directo, sin convertirlo a Excel.
        if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
            event.target.value = '';
            try { await _subirCxcDesdePdf(file); }
            catch (e) {
                console.error('CXC: error al leer el PDF.', e);
                _showModal('Error', `No se pudo leer el PDF del CXC: ${escHTML(e.message)}`);
            }
            return;
        }
        // Validar extensión
        if (!file.name.match(/\.(xlsx|xls)$/i)) {
            _showModal('Error', 'El archivo debe ser el PDF del CXC o su Excel (.xlsx o .xls).');
            return;
        }

        _showModal('Procesando', 'Leyendo archivo Excel... Extrayendo historial detallado.');
        const reader = new FileReader();
        reader.onload = async (e) => {
            try {
                await window.cargarLibreria('xlsx');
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
                await uploadCXCToFirebase(allClients, hojasSinNombre, _fechaArchivoExcel(workbook));

            } catch (error) { console.error("Excel Error:", error); _showModal('Error', escHTML('Error crítico al procesar Excel: ' + error.message)); }
        };
        reader.readAsArrayBuffer(file);
        event.target.value = '';
    }

    // ── PROTECCIÓN POR FECHA AL CARGAR ARCHIVOS ──
    // Evita reemplazar por error datos más nuevos con un archivo más viejo.
    // Devuelve true si el usuario confirma.
    function _confirmar(titulo, html, textoSi) {
        return new Promise(resolve => {
            _showModal(titulo, html, () => resolve(true), textoSi, () => resolve(false));
        });
    }
    function _msDeFecha(texto) {
        const t = _fechaTexto(texto);
        if (!t) return null;
        const [d, m, a] = t.split('/').map(Number);
        return new Date(a, m - 1, d).getTime();
    }

    // Fecha del CXC en un Excel convertido: la primera fecha de las primeras
    // filas de la primera hoja (en el original va arriba, junto a "FACTURA").
    function _fechaArchivoExcel(workbook) {
        try {
            const hoja = workbook.Sheets[workbook.SheetNames[0]];
            const filas = XLSX.utils.sheet_to_json(hoja, { header: 1, raw: true }).slice(0, 8);
            for (const fila of filas) for (const c of (fila || [])) {
                if (c instanceof Date || (typeof c === 'string' && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(c.trim()))) {
                    const ms = _msDeFecha(c);
                    if (ms) return ms;
                }
            }
        } catch (e) { /* sin fecha legible: no se compara */ }
        return null;
    }

    async function uploadCXCToFirebase(clients, hojasSinNombre, fechaArchivo) {
        // Comparar la fecha del archivo con la del CXC que ya está cargado
        if (fechaArchivo) {
            let fechaActual = null;
            try {
                const meta = await _getDoc(_doc(_db, CXC_COLLECTION_PATH, 'metadata'));
                fechaActual = meta.exists() ? (meta.data().fechaArchivo || null) : null;
            } catch (e) { /* sin conexión: no se puede comparar */ }
            if (fechaActual && fechaArchivo < fechaActual) {
                const ok = await _confirmar('Archivo más viejo',
                    `<div class="text-left text-sm">El archivo que vas a cargar es del <b>${_fmtFecha(new Date(fechaArchivo))}</b>, ` +
                    `pero el sistema ya tiene el CXC del <b class="text-green-700">${_fmtFecha(new Date(fechaActual))}</b>.<br><br>` +
                    `Si continúas, el CXC <b>más nuevo se reemplaza</b> por el más viejo.</div>`,
                    'Reemplazar de todas formas');
                if (!ok) { _showModal('Carga cancelada', 'No se hizo ningún cambio. El sistema conserva el CXC más reciente.'); return; }
            }
        }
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
            await _setDoc(metaRef, { updatedAt: updateDate, updatedBy: _userId, recordCount: clients.length, fechaArchivo: fechaArchivo || null });

            // Si alguna hoja parecía de cliente pero no se pudo leer su nombre comercial,
            // se avisa para que se pueda corregir el archivo (en vez de perderla en silencio).
            const sinNombre = hojasSinNombre || [];
            if (sinNombre.length) {
                _showModal('Carga con avisos',
                    `Base de datos actualizada con <strong>${clients.length}</strong> cliente(s).<br><br>` +
                    `<div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:8px;text-align:left;">` +
                    `<strong style="color:#b45309;">${sinNombre.length} hoja(s) no se pudieron leer</strong><br>` +
                    `<span style="font-size:11px;color:#78350f;">Parecen de cliente pero no tienen un nombre legible en la fila 1 (columna B). No se cargaron:</span><br>` +
                    `<span style="font-size:11px;color:#92400e;font-weight:700;">${escHTML(sinNombre.join(', '))}</span><br>` +
                    `<span style="font-size:10px;color:#a16207;">Revisa esas hojas en el Excel y vuelve a subirlo.</span></div>`,
                    showCXCView);
            } else {
                _showModal('Éxito', `Base de datos actualizada con <strong>${clients.length}</strong> cliente(s).`, showCXCView);
            }
        } catch (error) {
            console.error("Upload error:", error);
            _showModal('Error', `Error al procesar: ${escHTML(error.message)}`);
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
                    <span class="font-bold text-emerald-700">$${escHTML(fUSD(abonoUSD))}</span>
                </div>
                <div class="flex justify-between items-center text-[11px]">
                    <span class="text-gray-500">Deuda actual</span>
                    <span class="font-semibold text-gray-600">$${escHTML(fUSD(deudaTotal))}</span>
                </div>
                <div class="border-t border-gray-100 pt-1.5 flex justify-between items-center">
                    <span class="text-xs font-bold text-gray-700">${saldada ? 'Deuda saldada' : (quedaAFavor ? 'Queda a favor del cliente' : 'Nueva deuda')}</span>
                    <span class="font-black text-base ${saldada ? 'text-gray-600' : (quedaAFavor ? 'text-green-600' : (nuevaDeuda > 0 ? 'text-red-600' : 'text-green-600'))}">
                        ${quedaAFavor ? escHTML('$' + fUSD(Math.abs(nuevaDeuda))) : escHTML('$' + fUSD(nuevaDeuda))}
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
        simularAbono,
        cerrarPantalla,
        filtrarMovimientos,
        abrirConciliacion,
        abrirNoReportadas: () => abrirConciliacion('noreport'),
        cambiarFiltroConciliacion,
        filtrarConciliacion,
        // Para Gestión CXC (gestion-cxc.js): lista de clientes del CXC. Si el CXC
        // no se ha abierto en esta sesión, la carga (copia local o servidor).
        // Con { actualizar: true } (revisión de crédito al vender) además se
        // revisa si hay un CXC más nuevo en el servidor, como máximo cada 5 minutos.
        obtenerClientesCXC: async (opciones) => {
            const vacio = !_cxcDataCache || !_cxcDataCache.length;
            const toca = opciones && opciones.actualizar && (Date.now() - _ultimaSincronizacionCXC > 5 * 60 * 1000);
            if (vacio || toca) {
                try { await syncAndLoadData(); _ultimaSincronizacionCXC = Date.now(); } catch (e) { console.error('CXC: no se pudieron cargar los datos.', e); }
            }
            return _cxcDataCache || [];
        },
        // Lo que ya está cargado en memoria, sin esperar a nada (puede estar vacío)
        getClientesCXCCargados: () => _cxcDataCache || [],
        // Fecha en que se cargó el CXC que tiene este equipo
        fechaDatosCXC: () => {
            try { const s = localStorage.getItem(LS_KEY_DATE); return s ? new Date(s) : null; } catch (e) { return null; }
        }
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
        return `<span class="${escHTML(r)}">BCV</span> <span class="${escHTML(v)}">${valor}</span> <span class="${escHTML(r)}">${dd}/${mm}/${yy}</span>`;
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
