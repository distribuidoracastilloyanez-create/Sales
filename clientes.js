/* Protección de textos: respaldo por si en este equipo quedó una versión anterior de comun.js (ver comun.js, SEGURIDAD). */
if (!window.escHTML) { window.escHTML = t => String(t == null ? '' : t).replace(/&(?!(?:amp|lt|gt|quot|nbsp|#39);)|[<>"']/g, c => `&#${c.charCodeAt(0)};`); window.escURL = u => /^(https?:|blob:|data:image\/(?!svg)|[^:]*$)/i.test(String(u || '').trim()) ? window.escHTML(u) : '#'; window.escJS = t => String(t == null ? '' : t).replace(/[\\'"\r\n]/g, c => '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`); }
// --- Lógica del módulo de Clientes ---

(function() {
    // Variables locales del módulo que se inicializarán desde index.html
    let _db, _storage, _userId, _userRole, _appId, _mainContent, _floatingControls, _activeListeners;
    let _showMainMenu, _showModal, _showAddItemModal, _populateDropdown;
    let _collection, _onSnapshot, _doc, _addDoc, _setDoc, _deleteDoc, _getDoc, _getDocs, _query, _where, _writeBatch, _runTransaction, _limit; 

    let _clientesCache = []; // Caché local para búsquedas y ediciones rápidas
    let _clientesParaImportar = []; // Caché para la data del Excel a importar
    let _clientesConAdc = new Set(); // Caché reactivo de IDs de clientes con ADC

    // Definir rutas usando la configuración global para datos públicos
    const PUBLIC_DATA_ID = window.AppConfig.PUBLIC_DATA_ID;
    const CLIENTES_COLLECTION_PATH = `artifacts/${PUBLIC_DATA_ID}/public/data/clientes`;
    const SECTORES_COLLECTION_PATH = `artifacts/${PUBLIC_DATA_ID}/public/data/sectores`;
    // Rutas de reparto (campo aparte del sector). La lista la administra el
    // administrador en Clientes → Asignar Rutas y se guarda en config/rutas_reparto.
    // Mientras carga (o si nunca se ha guardado) se usa la última conocida en este
    // teléfono o, si no hay, la lista original.
    const RUTAS_DEFECTO = ['Palo Gordo', 'Santa Teresa', 'Ruta Prueba'];
    const RUTAS_DOC = () => _doc(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/config`, 'rutas_reparto');
    (function () {
        let guardadas = null;
        try { guardadas = JSON.parse(localStorage.getItem('rutasReparto') || 'null'); } catch (e) { guardadas = null; }
        window.RUTAS_REPARTO = Array.isArray(guardadas) ? guardadas : (window.RUTAS_REPARTO || RUTAS_DEFECTO.slice());
    })();
    function _fijarRutas(lista) {
        window.RUTAS_REPARTO = lista.slice();
        try { localStorage.setItem('rutasReparto', JSON.stringify(window.RUTAS_REPARTO)); } catch (e) { /* sin espacio */ }
    }
    // Lee la lista actual de rutas (la usan Clientes, Usuarios, Pre-Venta y Gestión CXC)
    window.cargarRutasReparto = async function () {
        if (!_db) return window.RUTAS_REPARTO;
        try {
            const s = await _getDoc(RUTAS_DOC());
            if (s.exists() && Array.isArray(s.data().lista)) _fijarRutas(s.data().lista);
        } catch (e) { console.warn('Clientes: no se pudo leer la lista de rutas; se usa la guardada.', e); }
        return window.RUTAS_REPARTO;
    };

    // --- Tipos de Vacío ---
    const TIPOS_VACIO = ["1/4 - 1/3", "ret 350 ml", "ret 1.25 Lts"];

    /**
     * Inicializa el módulo con las dependencias necesarias desde la app principal.
     */
    window.initClientes = function(dependencies) {
        _db = dependencies.db;
        _storage = dependencies.storage;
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
        _getDoc = dependencies.getDoc;
        _addDoc = dependencies.addDoc;
        _setDoc = dependencies.setDoc;
        _deleteDoc = dependencies.deleteDoc;
        _getDocs = dependencies.getDocs;
        _query = dependencies.query;
        _where = dependencies.where;
        _writeBatch = dependencies.writeBatch;
        _runTransaction = dependencies.runTransaction;
        _limit = dependencies.limit; 
        window.cargarRutasReparto();   // en segundo plano: deja la lista de rutas al día

        console.log("Módulo Clientes inicializado (Botón WhatsApp Integrado)."); 
    };

    /**
     * Renderiza el menú de subopciones de clientes.
     */
    window.showClientesSubMenu = function() {
         _floatingControls.classList.add('hidden');
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden text-center">
                        ${window.Comun.cabeceraCard('Clientes', 'Registro, búsqueda y expedientes', 'backToMenuBtn')}<div class="space-y-4">
                            ${window.Comun.tarjetaMenu('verClientesBtn', 'Buscar Cliente', 'Encontrar un cliente y abrir su expediente.')}
                            ${window.Comun.tarjetaMenu('agregarClienteBtn', 'Agregar Cliente', 'Registrar un cliente nuevo con sus datos y ubicación.')}
                            ${window.Comun.tarjetaMenu('saldosVaciosBtn', 'Consultar Saldos de Vacíos', 'Ver los envases retornables que debe cada cliente.')}
                            ${window.Comun.tarjetaMenu('asignarRutasBtn', 'Asignar Rutas', 'Definir la ruta de pre-venta de cada cliente.')}
                            ${window.esAdmin() ? `
                            ${window.Comun.tarjetaMenu('editarSaldosVaciosBtn', 'Editar Saldo de Vacíos', 'Corregir manualmente los envases de un cliente.')}
                            ${window.Comun.tarjetaMenu('funcionesAvanzadasBtn', 'Funciones Avanzadas', 'Importar clientes y herramientas de mantenimiento.')}
                            ` : ''}
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.getElementById('verClientesBtn').addEventListener('click', showVerClientesView);
        document.getElementById('agregarClienteBtn')?.addEventListener('click', showAgregarClienteView);
        if (window.esAdmin()) {
            document.getElementById('editarSaldosVaciosBtn')?.addEventListener('click', showEditarSaldosVaciosView);
            document.getElementById('funcionesAvanzadasBtn')?.addEventListener('click', showFuncionesAvanzadasView);
        }
        document.getElementById('saldosVaciosBtn').addEventListener('click', showSaldosVaciosView);
        document.getElementById('asignarRutasBtn')?.addEventListener('click', showAsignarRutasView);
        document.getElementById('backToMenuBtn').addEventListener('click', _showMainMenu);
    }

    // ==========================================
    // SECCIÓN EDITAR SALDO VACÍOS (ADMIN)
    // ==========================================

    function showEditarSaldosVaciosView() {
        if (!window.esAdmin()) return;
        _floatingControls.classList.add('hidden');
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto max-w-5xl">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabeceraCard('Saldos de Vacíos', 'Envases retornables que debe el cliente', 'backToClientesFromEditSaldosBtn')}<input type="text" id="edit-saldo-search-input" placeholder="Buscar cliente por nombre..." class="w-full px-4 py-2 border border-teal-300 rounded-lg mb-4 focus:ring-2 focus:ring-teal-500 outline-none">
                        
                        <div id="editSaldosListContainer" class="overflow-x-auto max-h-[60vh] border rounded bg-gray-50">
                            <p class="text-gray-500 text-center py-8 animate-pulse">Cargando todos los clientes...</p>
                        </div>
                        
                        <button id="backToClientesFromEditSaldosBtn" class="mt-6 w-full px-6 py-3 bg-white border border-[#16305C] text-[#16305C] font-semibold rounded-lg shadow-md hover:bg-[#EEF3FA] transition">Volver</button>
                    </div>
                </div>
            </div>
        `;
        
        document.getElementById('backToClientesFromEditSaldosBtn').addEventListener('click', showClientesSubMenu);
        const searchInput = document.getElementById('edit-saldo-search-input');
        let _saldosSearchDebounce = null;
        if (searchInput) searchInput.addEventListener('input', () => {
            clearTimeout(_saldosSearchDebounce);
            _saldosSearchDebounce = setTimeout(renderEditSaldosList, 200);
        });

        if (_clientesCache.length === 0) {
            const clientesRef = _collection(_db, CLIENTES_COLLECTION_PATH);
            const unsubscribe = _onSnapshot(clientesRef, (snapshot) => {
                _clientesCache = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
                renderEditSaldosList(); 
            }, (error) => {
                if (error.code === 'permission-denied' || error.code === 'unauthenticated') return;
                console.error("Error cargando clientes:", error);
            });
            _activeListeners.push(unsubscribe);
        } else {
            renderEditSaldosList();
        }
    }

    function renderEditSaldosList() {
        const container = document.getElementById('editSaldosListContainer');
        const searchInput = document.getElementById('edit-saldo-search-input');
        if (!container || !searchInput) return;

        const searchTerm = searchInput.value.toLowerCase();
        
        let filteredClients = _clientesCache.filter(c => {
             const nameMatch = (c.nombreComercial || '').toLowerCase().includes(searchTerm) || (c.nombrePersonal || '').toLowerCase().includes(searchTerm);
             return nameMatch; 
        });

        filteredClients.sort((a, b) => (a.nombreComercial || '').localeCompare(b.nombreComercial || ''));

        if (filteredClients.length === 0) {
            container.innerHTML = `<p class="text-center text-gray-500 p-8">No se encontraron clientes.</p>`;
            return;
        }

        let tableHTML = `<table class="min-w-full bg-white text-sm">
            <thead class="bg-teal-100 text-teal-800 sticky top-0 z-10"><tr>
                <th class="py-2 px-4 border-b text-left">Cliente</th>`;
        
        TIPOS_VACIO.forEach(tipo => {
             tableHTML += `<th class="py-2 px-4 border-b text-center">${escHTML(tipo)}</th>`;
        });
        tableHTML += `<th class="py-2 px-4 border-b text-center w-24">Acción</th></tr></thead><tbody>`;

        filteredClients.forEach(cliente => {
            const saldoVacios = cliente.saldoVacios || {};
            tableHTML += `<tr class="hover:bg-gray-50 transition">
                <td class="py-2 px-4 border-b font-medium text-gray-800">${escHTML(cliente.nombreComercial)}</td>`;
            
            TIPOS_VACIO.forEach(tipo => {
                const saldo = saldoVacios[tipo] || 0;
                const saldoClass = saldo > 0 ? 'text-red-600 font-bold' : (saldo < 0 ? 'text-green-600 font-bold' : 'text-gray-400');
                 tableHTML += `<td class="py-2 px-4 border-b text-center ${saldoClass}">${escHTML(saldo)}</td>`;
            });

            tableHTML += `
                <td class="py-2 px-4 border-b text-center">
                    <button onclick="window.clientesModule.showEditSaldoModal('${escJS(cliente.id)}')" class="px-3 py-1.5 bg-[#16305C] text-white text-xs font-bold rounded hover:bg-[#0F2346] shadow-sm transition">Modificar</button>
                </td>
            </tr>`;
        });
        tableHTML += `</tbody></table>`;
        container.innerHTML = tableHTML;
    }

    function showEditSaldoModal(clienteId) {
        const cliente = _clientesCache.find(c => c.id === clienteId);
        if (!cliente) return;
        const saldoVacios = cliente.saldoVacios || {};
        
        let inputsHTML = '';
        TIPOS_VACIO.forEach(tipo => {
            const currentVal = saldoVacios[tipo] || 0;
            const safeId = `override_vacio_${tipo.replace(/[\s\/-]/g, '')}`;
            inputsHTML += `
                <div class="flex justify-between items-center bg-white p-3 rounded border border-gray-200 mb-2 shadow-sm">
                    <label class="font-semibold text-gray-700 w-1/2">${escHTML(tipo)}:</label>
                    <input type="number" id="${escHTML(safeId)}" data-tipo="${escHTML(tipo)}" value="${escHTML(currentVal)}" class="override-vacio-input w-24 px-3 py-1.5 border border-teal-300 rounded focus:ring-2 focus:ring-teal-500 text-center font-bold text-lg">
                </div>
            `;
        });

        const modalContent = `
            <div class="text-left">
                <h3 class="text-xl font-bold text-gray-800 mb-1">Sobrescribir Saldos</h3>
                <p class="text-sm text-gray-600 mb-4 border-b pb-2">Cliente: <span class="font-black text-teal-700">${escHTML(cliente.nombreComercial)}</span></p>
                
                <div class="bg-yellow-50 p-3 border-l-4 border-yellow-400 rounded mb-4">
                    <p class="text-xs text-yellow-800 font-bold mb-1">⚠️ AJUSTE ABSOLUTO</p>
                    <p class="text-xs text-yellow-700">Cambia los números para imponer el saldo exacto actual. Escribe 0 si el cliente no debe ni tiene cajas a favor.</p>
                </div>
                
                <div class="bg-gray-50 p-2 rounded">
                    ${inputsHTML}
                </div>
            </div>
        `;
        
        _showModal('Editar Saldos', modalContent, async () => {
            // Partir de TODAS las claves existentes del cliente en 0: como el guardado usa
            // merge, una clave ausente NO se borra; incluirla en 0 evita saldos fantasma de
            // tipos de vacío que ya no existan en TIPOS_VACIO.
            const newSaldos = {};
            Object.keys(saldoVacios).forEach(t => { newSaldos[t] = 0; });
            document.querySelectorAll('.override-vacio-input').forEach(input => {
                const tipo = input.dataset.tipo;
                const val = parseInt(input.value, 10);
                newSaldos[tipo] = isNaN(val) ? 0 : val;
            });
            
            _showModal('Progreso', 'Sobrescribiendo saldos en la base de datos...', null, '', null, false);
            try {
                const clienteRef = _doc(_db, CLIENTES_COLLECTION_PATH, clienteId);
                await _setDoc(clienteRef, { saldoVacios: newSaldos }, { merge: true });
                window.invalidarClientes?.();
                
                const pModal = document.getElementById('modalContainer');
                if(pModal && pModal.querySelector('h3')?.textContent.startsWith('Progreso')) pModal.classList.add('hidden');
                
                setTimeout(() => {
                    _showModal('Éxito', 'Saldos actualizados correctamente.');
                    renderEditSaldosList();
                }, 300);

            } catch(e) {
                console.error(e);
                _showModal('Error', escHTML('No se pudieron actualizar los saldos: ' + e.message));
            }
            return false;
            
        }, 'Guardar Cambios Absolutos', null, true);
    }

    // ==========================================

    function showFuncionesAvanzadasView() {
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto max-w-lg">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabeceraCard('Funciones Avanzadas', 'Importación y herramientas de mantenimiento', 'backToClientesMenuBtn')}
                        <div class="space-y-3">
                            ${window.Comun.tarjetaMenu('importarClientesBtn', 'Importar Clientes', 'Carga masiva de clientes desde un archivo Excel o CSV.')}
                            ${window.Comun.tarjetaMenu('datosMaestrosSectoresBtn', 'Gestionar Sectores', 'Agregar, renombrar o eliminar los sectores de los clientes.')}
                            <div class="pt-3 mt-1 border-t border-gray-100">
                                <p class="text-[10px] font-bold uppercase tracking-wider text-red-700 mb-2">Zona de riesgo</p>
                                <button id="deleteAllClientesBtn" class="w-full text-left p-4 bg-white border border-red-200 rounded-lg hover:border-red-500 hover:bg-red-50 hover:shadow-md transition group">
                                    <p class="font-semibold text-red-700">Eliminar Todos los Clientes</p>
                                    <p class="text-xs text-gray-500 mt-0.5 leading-snug">Borra todos los registros de clientes. Pide confirmación y no se puede deshacer.</p>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.getElementById('importarClientesBtn').addEventListener('click', showImportarClientesView);
        document.getElementById('datosMaestrosSectoresBtn').addEventListener('click', showDatosMaestrosSectoresView);
        document.getElementById('deleteAllClientesBtn').addEventListener('click', handleDeleteAllClientes);
        document.getElementById('backToClientesMenuBtn').addEventListener('click', showClientesSubMenu);
    }

    function showImportarClientesView() {
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto max-w-4xl">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabeceraCard('Importar Clientes', 'Carga masiva desde un archivo CSV o Excel', 'backToAdvancedFunctionsBtn')}<input type="file" id="excel-uploader" accept=".xlsx, .xls, .csv" class="w-full p-4 border-2 border-dashed rounded-lg">
                        <div id="preview-container" class="mt-6 overflow-auto max-h-96"></div>
                        <div id="import-actions" class="mt-6 flex flex-col sm:flex-row gap-4 hidden">
                             <button id="confirmImportBtn" class="w-full px-6 py-3 bg-green-500 text-white font-semibold rounded-lg shadow-md hover:bg-green-600">Confirmar e Importar</button>
                             <button id="cancelImportBtn" class="w-full px-6 py-3 bg-white border border-[#16305C] text-[#16305C] font-semibold rounded-lg shadow-md hover:bg-[#EEF3FA]">Cancelar</button>
                        </div>
                         <button id="backToAdvancedFunctionsBtn" class="mt-6 w-full px-6 py-3 bg-white border border-[#16305C] text-[#16305C] font-semibold rounded-lg shadow-md hover:bg-[#EEF3FA]">Volver</button>
                    </div>
                </div>
            </div>
        `;
        document.getElementById('excel-uploader').addEventListener('change', handleFileUpload);
        document.getElementById('backToAdvancedFunctionsBtn').addEventListener('click', showFuncionesAvanzadasView);
    }

    function parseCSV(text) {
        const rows = [];
        let currentRow = [];
        let currentCell = '';
        let insideQuotes = false;

        text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        
        for (let i = 0; i < text.length; i++) {
            const char = text[i];
            const nextChar = text[i + 1];

            if (char === '"') {
                if (insideQuotes && nextChar === '"') {
                    currentCell += '"';
                    i++; 
                } else {
                    insideQuotes = !insideQuotes;
                }
            } else if (char === ',' && !insideQuotes) {
                currentRow.push(currentCell.trim());
                currentCell = '';
            } else if (char === '\n' && !insideQuotes) {
                currentRow.push(currentCell.trim());
                if (currentRow.length > 0 && (currentRow.length > 1 || currentRow[0] !== '')) {
                     rows.push(currentRow);
                }
                currentRow = [];
                currentCell = '';
            } else {
                currentCell += char;
            }
        }
        if (currentCell || currentRow.length > 0) {
             currentRow.push(currentCell.trim());
             rows.push(currentRow);
        }
        
        return rows;
    }

    async function handleFileUpload(event) {
        const file = event.target.files[0];
        if (!file) return;
        _clientesParaImportar = [];

        const fileName = file.name.toLowerCase();
        const isCSV = fileName.endsWith('.csv') || file.type === 'text/csv';
        const isExcel = fileName.endsWith('.xlsx') || fileName.endsWith('.xls');
        if (isExcel) { try { await window.cargarLibreria('xlsx'); } catch (e) { /* se avisa más abajo: "La librería para leer Excel no está cargada" */ } }

        const reader = new FileReader();

        reader.onload = function(e) {
            const data = e.target.result;
            let jsonData = [];

            try {
                if (isCSV) {
                    jsonData = parseCSV(data);
                } else if (isExcel) {
                    if (typeof XLSX !== 'undefined') {
                        const workbook = XLSX.read(data, { type: 'binary' });
                        const firstSheetName = workbook.SheetNames[0];
                        const worksheet = workbook.Sheets[firstSheetName];
                        jsonData = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
                    } else {
                        throw new Error("La librería para leer Excel (XLSX) no está cargada. Por favor guarda tu archivo como CSV e inténtalo de nuevo.");
                    }
                } else {
                    throw new Error("Formato de archivo no reconocido.");
                }
            } catch (readError) {
                 _showModal('Error de Lectura', escHTML(readError.message));
                 renderPreviewTable([]); 
                 return;
            }

            if (jsonData.length < 2) {
                _showModal('Error', 'El archivo está vacío o no tiene datos después de la fila de encabezado.');
                renderPreviewTable([]);
                return;
            }

            const headers = jsonData[0].map(h => (h ? h.toString().toLowerCase().trim().replace(/\s+/g, '') : ''));
            const requiredHeaders = ['sector', 'nombrecomercial', 'nombrepersonal', 'telefono', 'cep'];
            const optionalHeaders = ['retencioniva', 'apilicaretencion', 'coordenadas', 'x', 'y', 'latitud', 'longitud', 'lat', 'lon', 'correo', 'email']; 
            const headerMap = {};
            let missingHeader = false;

            requiredHeaders.forEach(rh => {
                const index = headers.indexOf(rh);
                if (index !== -1) {
                    headerMap[rh] = index;
                } else {
                      _showModal('Error', `Falta la columna requerida: "${escHTML(rh)}" (sin espacios) en el archivo.`);
                      missingHeader = true;
                }
            });
             if (missingHeader) {
                 renderPreviewTable([]);
                 return;
             }

            optionalHeaders.forEach(oh => {
                const index = headers.indexOf(oh);
                if (index !== -1) {
                    headerMap[oh] = index;
                }
            });

            _clientesParaImportar = jsonData.slice(1).map((row, rowIndex) => {
                if (row.length <= 1 && (!row[0] || row[0].trim() === '')) return null;

                let coordenadas = '';
                
                if (headerMap['coordenadas'] !== undefined) {
                    coordenadas = (row[headerMap['coordenadas']] || '').toString().trim().replace(/^"|"$/g, '');
                } 
                else if ((headerMap['latitud'] !== undefined || headerMap['lat'] !== undefined) && 
                         (headerMap['longitud'] !== undefined || headerMap['lon'] !== undefined)) {
                    
                    let lat = headerMap['latitud'] !== undefined ? row[headerMap['latitud']] : row[headerMap['lat']];
                    let lon = headerMap['longitud'] !== undefined ? row[headerMap['longitud']] : row[headerMap['lon']];
                    
                    lat = (lat || '').toString().trim();
                    lon = (lon || '').toString().trim();

                    if (lat && lon) {
                        coordenadas = `${lat}, ${lon}`;
                    }
                }
                else if (headerMap['x'] !== undefined && headerMap['y'] !== undefined) {
                    const x = (row[headerMap['x']] || '').toString().trim();
                    const y = (row[headerMap['y']] || '').toString().trim();
                    if (x && y) {
                        coordenadas = `${y}, ${x}`; 
                    }
                }

                let aplicaRetencion = false;
                if (headerMap['retencioniva'] !== undefined || headerMap['apilicaretencion'] !== undefined) {
                    const retIndex = headerMap['retencioniva'] !== undefined ? headerMap['retencioniva'] : headerMap['apilicaretencion'];
                    const retValue = (row[retIndex] || '').toString().trim().toUpperCase();
                    if (retValue === 'SI' || retValue === 'SÍ' || retValue === 'TRUE' || retValue === '1') {
                        aplicaRetencion = true;
                    }
                }

                const saldoVaciosInicial = {};
                TIPOS_VACIO.forEach(tipo => saldoVaciosInicial[tipo] = 0);

                // Ruta opcional: se normaliza contra las rutas oficiales (Palo Gordo / Santa Teresa)
                let rutaImport = (row[headerMap['ruta']] || '').toString().trim();
                if (rutaImport) {
                    const rutaNorm = (window.RUTAS_REPARTO || []).find(r => r.toLowerCase() === rutaImport.toLowerCase());
                    rutaImport = rutaNorm || '';
                }

                const cliente = {
                    sector: (row[headerMap['sector']] || '').toString().trim().toUpperCase(),
                    ruta: rutaImport,
                    nombreComercial: (row[headerMap['nombrecomercial']] || '').toString().trim().toUpperCase(), 
                    nombrePersonal: (row[headerMap['nombrepersonal']] || '').toString().trim().toUpperCase(), 
                    telefono: (row[headerMap['telefono']] || '').toString().trim(),
                    codigoCEP: (row[headerMap['cep']] || 'N/A').toString().trim(),
                    coordenadas: coordenadas,
                    correo: (headerMap['correo'] !== undefined ? (row[headerMap['correo']] || '') : (headerMap['email'] !== undefined ? (row[headerMap['email']] || '') : '')).toString().trim(),
                    aplicaRetencion: aplicaRetencion,
                    saldoVacios: saldoVaciosInicial 
                };
                if (!cliente.codigoCEP) cliente.codigoCEP = 'N/A';
                if (!cliente.nombreComercial && !cliente.nombrePersonal) {
                      console.warn(`Fila ${rowIndex + 2}: Faltan Nombre Comercial y Nombre Personal. Fila ignorada.`);
                      return null; 
                }
                return cliente;
            }).filter(c => c !== null); 

            renderPreviewTable(_clientesParaImportar);
        };

        reader.onerror = function(e) {
             _showModal('Error de Archivo', 'No se pudo leer el archivo seleccionado.');
             renderPreviewTable([]);
        };

        if (isCSV) {
            reader.readAsText(file, 'UTF-8');
        } else {
            reader.readAsBinaryString(file); 
        }
    }

    function renderPreviewTable(clientes) {
        const container = document.getElementById('preview-container');
        const actionsContainer = document.getElementById('import-actions');
        const backButton = document.getElementById('backToAdvancedFunctionsBtn');
        const uploadInput = document.getElementById('excel-uploader');

        if(!container || !actionsContainer || !backButton || !uploadInput) return;


        if (clientes.length === 0) {
            container.innerHTML = `<p class="text-center text-red-500 p-4">No se encontraron clientes válidos para importar o el archivo está vacío.</p>`;
            actionsContainer.classList.add('hidden');
            backButton.classList.remove('hidden'); 
            return;
        }

        let tableHTML = `<div class="p-4">
                            <h3 class="font-bold text-lg mb-2">Vista Previa (${clientes.length} clientes a importar)</h3>
                            <table class="min-w-full bg-white text-xs">
                                <thead class="bg-gray-200 sticky top-0"><tr>
                                    <th class="py-1 px-2 text-left">Sector</th>
                                    <th class="py-1 px-2 text-left">N. Comercial</th>
                                    <th class="py-1 px-2 text-left">N. Personal</th>
                                    <th class="py-1 px-2 text-left">Teléfono</th>
                                    <th class="py-1 px-2 text-left">CEP</th>
                                    <th class="py-1 px-2 text-left">Retención IVA</th>
                                    <th class="py-1 px-2 text-left">Coordenadas</th>
                                </tr></thead><tbody>`;

        clientes.forEach(c => {
            tableHTML += `<tr class="border-b">
                <td class="py-1 px-2">${escHTML(c.sector)}</td>
                <td class="py-1 px-2">${escHTML(c.nombreComercial)}</td>
                <td class="py-1 px-2">${escHTML(c.nombrePersonal)}</td>
                <td class="py-1 px-2">${escHTML(c.telefono)}</td>
                <td class="py-1 px-2">${escHTML(c.codigoCEP)}</td>
                <td class="py-1 px-2">${c.aplicaRetencion ? 'SI' : 'NO'}</td>
                <td class="py-1 px-2">${escHTML(c.coordenadas || 'N/A')}</td>
            </tr>`;
        });
        tableHTML += '</tbody></table></div>';
        container.innerHTML = tableHTML;

        actionsContainer.classList.remove('hidden');
        backButton.classList.add('hidden'); 
        document.getElementById('confirmImportBtn').onclick = handleConfirmImport;
        document.getElementById('cancelImportBtn').onclick = () => {
             _clientesParaImportar = [];
             uploadInput.value = ''; 
             container.innerHTML = '';
             actionsContainer.classList.add('hidden');
             backButton.classList.remove('hidden');
        };
    }

    async function handleConfirmImport() {
        if (_clientesParaImportar.length === 0) {
            _showModal('Error', 'No hay clientes válidos para importar.');
            return;
        }

        _showModal('Progreso', `Importando ${_clientesParaImportar.length} clientes...`);

        try {
            const sectoresRef = _collection(_db, SECTORES_COLLECTION_PATH);
            const sectoresSnapshot = await _getDocs(sectoresRef);
            const existingSectores = new Map(sectoresSnapshot.docs.map(doc => [doc.data().name.toUpperCase(), doc.id]));

            const newSectores = new Set(
                _clientesParaImportar
                    .map(c => c.sector)
                    .filter(s => s && !existingSectores.has(s)) 
            );

            const batch = _writeBatch(_db);
            let operations = 0;
            const BATCH_LIMIT = 490; 

            newSectores.forEach(sectorName => {
                const newSectorRef = _doc(sectoresRef);
                batch.set(newSectorRef, { name: sectorName });
                operations++;
            });
            if (operations > 0) {
                 await batch.commit(); 
                 console.log(`Added ${newSectores.size} new sectors.`);
            }

            const clientesRef = _collection(_db, CLIENTES_COLLECTION_PATH);
            let clientBatch = _writeBatch(_db); 
            let clientOperations = 0;
            let clientsAdded = 0;

            for (const cliente of _clientesParaImportar) {
                 const newClienteRef = _doc(clientesRef);
                 clientBatch.set(newClienteRef, cliente);
                 clientOperations++;
                 clientsAdded++;

                 if (clientOperations >= BATCH_LIMIT) {
                     _showModal('Progreso', `Importando clientes (${clientsAdded}/${_clientesParaImportar.length})...`);
                     await clientBatch.commit();
                     clientBatch = _writeBatch(_db); 
                     clientOperations = 0;
                 }
            }

            if (clientOperations > 0) {
                 _showModal('Progreso', `Finalizando importación (${clientsAdded}/${_clientesParaImportar.length})...`);
                 await clientBatch.commit();
            }

            _showModal('Éxito', `Se han importado ${clientsAdded} clientes y ${newSectores.size} nuevos sectores.`);
            showFuncionesAvanzadasView(); 

        } catch (error) {
            console.error("Error during import:", error); 
            _showModal('Error', `Ocurrió un error durante la importación: ${escHTML(error.message)}`);
        } finally {
            _clientesParaImportar = []; 
        }
    }

    function getCurrentCoordinates(inputId) {
        const coordsInput = document.getElementById(inputId);
        if (!coordsInput) return;

        if (navigator.geolocation) {
            const originalPlaceholder = coordsInput.placeholder;
            coordsInput.placeholder = 'Obteniendo...';
            coordsInput.disabled = true;

            navigator.geolocation.getCurrentPosition(position => {
                const lat = position.coords.latitude;
                const lon = position.coords.longitude;
                coordsInput.value = `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
                coordsInput.placeholder = originalPlaceholder;
                coordsInput.disabled = false;
            }, error => {
                _showModal('Error de Geolocalización', `No se pudo obtener la ubicación: ${escHTML(error.message)}`);
                coordsInput.placeholder = originalPlaceholder;
                coordsInput.disabled = false;
            }, {
                 enableHighAccuracy: true, 
                 timeout: 10000, 
                 maximumAge: 0 
            });
        } else {
            _showModal('No Soportado', 'La geolocalización no es soportada por este navegador.');
        }
    }


    function showAgregarClienteView() {
         _floatingControls.classList.add('hidden');
        _mainContent.innerHTML = `
            <div class="p-4 pt-8 w-full max-w-4xl mx-auto flex flex-col">
                <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                    ${window.Comun.cabeceraCard('Agregar Cliente', 'Alta de un cliente nuevo', 'backToClientesBtn')}<form id="clienteForm" class="space-y-4 text-left" novalidate>
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label for="sector" class="block text-gray-700 font-medium mb-2">Sector / Zona <span class="text-red-500">*</span></label>
                                <div class="flex items-center space-x-2">
                                    <select id="sector" class="w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500" required></select>
                                    <button type="button" id="addSectorBtn" class="px-4 py-2 bg-white border border-[#16305C] text-[#16305C] font-bold rounded-lg hover:bg-[#EEF3FA] transition">+</button>
                                </div>
                                <div class="mt-2">
                                    <label for="ruta" class="block text-gray-700 font-medium mb-1 text-sm">Ruta de reparto: <span class="text-red-500">*</span></label>
                                    <select id="ruta" class="w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500">
                                        <option value="">— Seleccione la ruta —</option>
                                        ${(window.RUTAS_REPARTO || []).map(r => `<option value="${escHTML(r)}">${escHTML(r)}</option>`).join('')}
                                    </select>
                                </div>
                            </div>

                            <div class="grid grid-cols-3 gap-2">
                                <div class="col-span-1">
                                    <label for="tipoDoc" class="block text-gray-700 font-medium mb-2">Doc: <span class="text-red-500">*</span></label>
                                    <select id="tipoDoc" class="w-full px-2 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-indigo-500">
                                        <option value="V">V (Cédula)</option>
                                        <option value="J">J (Jurídico)</option>
                                        <option value="E">E (Emprend.)</option>
                                        <option value="FP">FP (Firma)</option>
                                    </select>
                                </div>
                                <div class="col-span-2">
                                    <label for="numDoc" class="block text-gray-700 font-medium mb-2">Número: <span class="text-red-500">*</span></label>
                                    <input type="text" inputmode="numeric" id="numDoc" class="w-full px-4 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-indigo-500" placeholder="Ej: 12345678" oninput="this.value = this.value.replace(/[^0-9]/g, '')">
                                </div>
                            </div>
                        </div>

                        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                            <div>
                                <label for="nombreComercial" class="block text-gray-700 font-medium mb-2">Razón Social / Comercio <span class="text-red-500">*</span></label>
                                <input type="text" id="nombreComercial" class="w-full px-4 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-indigo-500" required>
                            </div>
                            <div>
                                <label for="nombrePersonal" class="block text-gray-700 font-medium mb-2">Nombre y Apellido del Representante: <span class="text-red-500">*</span></label>
                                <input type="text" id="nombrePersonal" class="w-full px-4 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-indigo-500" placeholder="Ej: María Pérez">
                            </div>
                        </div>

                        <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
                            <div>
                                <label for="telefono" class="block text-gray-700 font-medium mb-2">Teléfono: <span class="text-red-500">*</span></label>
                                <input type="tel" id="telefono" class="w-full px-4 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-indigo-500" placeholder="Ej: 0414-1234567">
                            </div>
                            <div>
                                <label for="codigoCEP" class="block text-gray-700 font-medium mb-2">Código CEP:</label>
                                <div class="flex items-center bg-white border rounded-lg overflow-hidden focus-within:ring-2 focus-within:ring-indigo-500">
                                    <input type="text" id="codigoCEP" class="w-full px-4 py-2 outline-none">
                                    <div class="flex items-center pr-3 bg-gray-50 border-l px-2 py-2">
                                        <input type="checkbox" id="cepNA" class="h-4 w-4 cursor-pointer">
                                        <label for="cepNA" class="ml-1 text-xs text-gray-600 font-bold cursor-pointer whitespace-nowrap">N/A</label>
                                    </div>
                                </div>
                            </div>
                            <div>
                                <label for="coordenadas" class="block text-gray-700 font-medium mb-2">Coordenadas: <span class="text-red-500">*</span></label>
                                <div class="flex items-center space-x-2">
                                    <input type="text" id="coordenadas" class="w-full px-4 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 font-mono text-sm" placeholder="Ej: 8.29, -71.98">
                                    <button type="button" id="getCoordsBtn" class="px-4 py-2 bg-[#16305C] text-white font-bold rounded-lg hover:bg-[#0F2346] transition">GPS</button>
                                </div>
                            </div>
                        </div>
                        
                        <div class="mt-4">
                            <label for="correo" class="block text-gray-700 font-medium mb-2">Correo Electrónico: <span class="text-red-500">*</span></label>
                            <input type="email" id="correo" class="w-full px-4 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-indigo-500" placeholder="Ej: cliente@correo.com">
                        </div>

                        <div class="mt-4 p-4 rounded-lg border-2 border-dashed border-indigo-200 bg-indigo-50/40">
                            <label class="block text-gray-700 font-medium mb-1">Fotos de los documentos (cédula, RIF…): <span class="text-red-500">*</span></label>
                            <p class="text-xs text-gray-500 mb-2">Agregue al menos uno; puede agregar varios (por ejemplo la cédula y el RIF), hasta ${DOCS_ALTA_MAX}. Se guardan en <b>Archivos &gt; Documentos</b> del cliente.</p>
                            <div id="fotoDocumentoPrevia" class="space-y-2 mb-2"></div>
                            <label id="fotoDocumentoBtn" class="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-bold cursor-pointer active:bg-indigo-700">
                                <span id="fotoDocumentoBtnTxt">+ Agregar documento</span>
                                <input type="file" id="fotoDocumento" accept="image/*,.pdf,application/pdf" multiple class="hidden">
                            </label>
                        </div>

                        <div class="mt-4">
                            <label for="datosAdicionales" class="block text-gray-700 font-medium mb-2">Datos Adicionales (Opcional):</label>
                            <input type="text" id="datosAdicionales" class="w-full px-4 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-indigo-500" placeholder="Ej: referencias de dirección, etc.">
                        </div>
                        
                        <div class="mt-4 bg-gray-50 p-4 rounded-lg border border-gray-200">
                            <label class="flex items-center space-x-3 cursor-pointer w-fit">
                                <input type="checkbox" id="aplicaRetencion" class="form-checkbox h-5 w-5 text-indigo-600 rounded border-gray-300 focus:ring-indigo-500 cursor-pointer">
                                <span class="text-gray-800 font-bold text-sm select-none">Este cliente es agente de Retención de IVA</span>
                            </label>
                            <p class="text-xs text-gray-500 mt-1 ml-8">Márcalo solo si el cliente retiene IVA en sus pagos.</p>
                        </div>

                        <div class="flex flex-col sm:flex-row gap-3 pt-4 border-t border-gray-200 mt-6">
                            <button type="submit" class="w-full sm:w-2/3 px-6 py-3 bg-green-600 text-white font-bold text-lg rounded-lg shadow-md hover:bg-green-700 transition">GUARDAR CLIENTE</button>
                            <button type="button" id="backToClientesBtn" class="w-full sm:w-1/3 px-6 py-3 bg-white border border-[#16305C] text-[#16305C] font-bold rounded-lg shadow-md hover:bg-[#EEF3FA] transition">CANCELAR</button>
                        </div>
                    </form>
                </div>
            </div>
        `;
        _populateDropdown(SECTORES_COLLECTION_PATH, 'sector', 'Sector');

        const cepInput = document.getElementById('codigoCEP');
        const cepNACheckbox = document.getElementById('cepNA');
        cepNACheckbox.addEventListener('change', () => {
            if (cepNACheckbox.checked) {
                cepInput.value = 'N/A';
                cepInput.disabled = true;
            } else {
                cepInput.value = '';
                cepInput.disabled = false;
                cepInput.focus();
            }
        });

        document.getElementById('clienteForm').addEventListener('submit', agregarCliente);
        document.getElementById('backToClientesBtn').addEventListener('click', showClientesSubMenu);
        document.getElementById('addSectorBtn').addEventListener('click', () => _showAddItemModal(SECTORES_COLLECTION_PATH, 'Sector', 'sector')); 
        document.getElementById('getCoordsBtn').addEventListener('click', () => getCurrentCoordinates('coordenadas'));
        _docsAlta = [];
        document.getElementById('fotoDocumento').addEventListener('change', _agregarDocumentosAlta);
        _mostrarPreviaDocumento();
    }

    // ── Fotos de los documentos al crear el cliente (una o varias) ──────────
    // Se acumulan en _docsAlta: cada vez que se toca "+ Agregar documento" se
    // suman los archivos elegidos (en el teléfono la cámara toma una foto por vez).
    const DOCS_ALTA_MAX = 5;
    const TIPOS_DOC_ALTA = ['Cédula', 'RIF', 'Otro'];
    let _docsAlta = [];   // [{ file, tipo, url }]

    function _tipoDocSugerido() {
        // Primero lo que indica el tipo de documento del cliente; luego el que falte
        const t = (document.getElementById('tipoDoc') || {}).value || '';
        const primero = /^[JG]/.test(t) ? 'RIF' : 'Cédula';
        const usados = _docsAlta.map(d => d.tipo);
        if (!usados.includes(primero)) return primero;
        const otro = primero === 'RIF' ? 'Cédula' : 'RIF';
        return usados.includes(otro) ? 'Otro' : otro;
    }

    function _agregarDocumentosAlta(ev) {
        const input = ev.target;
        const nuevos = Array.from(input.files || []);
        input.value = '';   // para poder elegir de nuevo el mismo archivo
        let sobran = 0;
        nuevos.forEach(f => {
            if (_docsAlta.length >= DOCS_ALTA_MAX) { sobran++; return; }
            _docsAlta.push({ file: f, tipo: _tipoDocSugerido(), url: f.type.startsWith('image/') ? URL.createObjectURL(f) : '' });
        });
        _mostrarPreviaDocumento();
        if (sobran) _showModal('Límite de documentos', `Se pueden agregar hasta ${DOCS_ALTA_MAX} documentos al crear el cliente. Los demás se pueden subir después en Archivos &gt; Documentos.`);
    }

    function _limpiarDocumentosAlta() {
        _docsAlta.forEach(d => { if (d.url) { try { URL.revokeObjectURL(d.url); } catch (e) { /* ya liberada */ } } });
        _docsAlta = [];
        _mostrarPreviaDocumento();
    }

    function _mostrarPreviaDocumento() {
        const cont = document.getElementById('fotoDocumentoPrevia');
        if (!cont) return;
        const esc = (t) => String(t || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        cont.innerHTML = _docsAlta.map((d, i) => `
            <div class="flex items-center gap-2 bg-white border border-gray-200 rounded-lg p-2">
                ${d.url ? `<img src="${escURL(d.url)}" alt="Documento" class="w-14 h-14 object-cover rounded border border-gray-200 shrink-0">` : '<div class="w-14 h-14 rounded border border-gray-200 bg-gray-50 flex items-center justify-center text-xl shrink-0">📄</div>'}
                <div class="min-w-0 flex-1">
                    <select data-doc="${i}" class="doc-alta-tipo text-sm font-semibold border border-gray-300 rounded px-2 py-1 bg-white">
                        ${TIPOS_DOC_ALTA.map(t => `<option ${d.tipo === t ? 'selected' : ''}>${escHTML(t)}</option>`).join('')}
                    </select>
                    <p class="text-[11px] text-gray-500 truncate mt-0.5">${esc(d.file.name)} · ${Math.round(d.file.size / 1024)} KB${d.file.size > 10 * 1024 * 1024 ? ' <b class="text-red-600">(más de 10 MB)</b>' : ''}</p>
                </div>
                <button type="button" data-quitar="${i}" class="w-8 h-8 rounded-full text-gray-400 hover:bg-red-50 hover:text-red-600 text-lg leading-none shrink-0" title="Quitar">×</button>
            </div>`).join('');
        cont.querySelectorAll('.doc-alta-tipo').forEach(sel => sel.addEventListener('change', () => { const d = _docsAlta[Number(sel.dataset.doc)]; if (d) d.tipo = sel.value; }));
        cont.querySelectorAll('[data-quitar]').forEach(b => b.addEventListener('click', () => {
            const d = _docsAlta.splice(Number(b.dataset.quitar), 1)[0];
            if (d && d.url) { try { URL.revokeObjectURL(d.url); } catch (e) { /* ya liberada */ } }
            _mostrarPreviaDocumento();
        }));
        const btn = document.getElementById('fotoDocumentoBtn');
        const txt = document.getElementById('fotoDocumentoBtnTxt');
        if (txt) txt.textContent = _docsAlta.length ? '+ Agregar otro documento' : '+ Agregar documento';
        if (btn) btn.classList.toggle('hidden', _docsAlta.length >= DOCS_ALTA_MAX);
    }

    // Reduce fotos muy pesadas (las de la cámara pueden pasar de 5 MB) sin perder
    // legibilidad: lado mayor hasta 2000 px, JPEG de buena calidad. Los PDF y las
    // imágenes livianas se suben tal cual. Si algo falla, se sube el original.
    async function _prepararArchivoDocumento(file) {
        if (!file || !file.type.startsWith('image/') || file.size <= 1.5 * 1024 * 1024) return file;
        try {
            const url = URL.createObjectURL(file);
            const img = await new Promise((ok, mal) => { const i = new Image(); i.onload = () => ok(i); i.onerror = mal; i.src = url; });
            const escala = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.naturalWidth * escala);
            canvas.height = Math.round(img.naturalHeight * escala);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            URL.revokeObjectURL(url);
            const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.85));
            if (!blob || blob.size >= file.size) return file;
            const nombre = file.name.replace(/\.[^.]+$/, '') + '.jpg';
            return new File([blob], nombre, { type: 'image/jpeg' });
        } catch (e) {
            console.warn('No se pudo reducir la foto del documento; se sube la original.', e);
            return file;
        }
    }

    // Campos obligatorios del alta de cliente. Devuelve la lista de lo que falta.
    function _faltantesAltaCliente(d) {
        const faltan = [];
        const digitosTel = (d.telefono || '').replace(/\D/g, '');
        if (digitosTel.length < 10 || digitosTel.length > 13) faltan.push('Teléfono válido (ej: 0414-1234567)');
        if (!d.nombreComercial) faltan.push('Nombre comercial / Razón social');
        const palabras = (d.nombrePersonal || '').split(/\s+/).filter(w => w.replace(/[^A-ZÁÉÍÓÚÑÜ]/gi, '').length >= 2);
        if (palabras.length < 2) faltan.push('Nombre y apellido del representante');
        if (!d.sector) faltan.push('Sector / Zona');
        if (!d.ruta) faltan.push('Ruta de reparto');
        if (!d.tipoDoc || !/^\d{6,10}$/.test(d.numDoc || '')) faltan.push('Documento: cédula o RIF (número de 6 a 10 dígitos)');
        if (!_coordsValidas(d.coordenadas)) faltan.push('Coordenadas (use el botón GPS)');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.correo || '')) faltan.push('Correo electrónico válido');
        const docs = d.archivos || [];
        if (!docs.length) faltan.push('Foto del documento (cédula o RIF)');
        else if (docs.some(f => f.size > 10 * 1024 * 1024)) faltan.push('Cada foto de documento debe pesar menos de 10 MB');
        return faltan;
    }

    async function agregarCliente(e) {
        e.preventDefault();
        const form = e.target;

        const sector = form.sector.value.toUpperCase(); 
        const ruta = (document.getElementById('ruta')?.value || '').trim(); 
        const tipoDoc = form.tipoDoc.value;
        const numDoc = form.numDoc.value.trim();
        const nombreComercial = form.nombreComercial.value.trim().toUpperCase();
        const nombrePersonal = form.nombrePersonal.value.trim().toUpperCase();
        const telefono = form.telefono.value.trim();
        const codigoCEP = form.codigoCEP.value.trim();
        const coordenadas = form.coordenadas.value.trim();
        const correo = (document.getElementById('correo')?.value || '').trim();
        const datosAdicionales = form.datosAdicionales.value.trim(); 
        
        const aplicaRetencion = document.getElementById('aplicaRetencion').checked;
        const docsAlta = _docsAlta.slice();   // fotos de los documentos (una o varias)

        // Todos los datos son obligatorios (incluida la foto del documento)
        const faltan = _faltantesAltaCliente({ telefono, nombreComercial, nombrePersonal, sector, ruta, tipoDoc, numDoc, coordenadas, correo, archivos: docsAlta.map(d => d.file) });
        if (faltan.length) {
            _showModal('Faltan datos obligatorios',
                `<div class="text-left"><p class="text-sm mb-2">Para crear el cliente complete:</p>
                 <ul class="text-sm bg-red-50 border border-red-200 rounded p-3">${faltan.map(x => `<li class="py-0.5">• ${escHTML(x)}</li>`).join('')}</ul></div>`);
            return;
        }
        if (!navigator.onLine) {
            _showModal('Sin conexión', 'Para crear el cliente se necesita internet, porque la foto del documento se sube a la nube. Intente de nuevo cuando tenga conexión.');
            return;
        }
        if (!_storage || !window.firebaseStorageFunctions) {
            _showModal('Error', 'El servicio para subir archivos no está disponible. Recargue la aplicación e intente de nuevo.');
            return;
        }

        const normComercial = nombreComercial.toLowerCase();
        const normPersonal = nombrePersonal.toLowerCase();

         let duplicado = null;
         let motivo = "";
         for (const c of _clientesCache) {
             if (c.nombreComercial.toLowerCase() === normComercial) { duplicado = c; motivo = "nombre comercial"; break; }
             if (nombrePersonal && c.nombrePersonal && c.nombrePersonal.toLowerCase() === normPersonal) { duplicado = c; motivo = "nombre personal"; break; }
             if (telefono && c.telefono === telefono) { duplicado = c; motivo = "teléfono"; break; }
             if (numDoc && c.numeroDocumento === numDoc) { duplicado = c; motivo = "número de documento"; break; }
             if (codigoCEP && codigoCEP.toLowerCase() !== 'n/a' && c.codigoCEP === codigoCEP) { duplicado = c; motivo = "código CEP"; break; }
         }

        if (!duplicado) {
             try {
                const clientesRef = _collection(_db, CLIENTES_COLLECTION_PATH);
                const qComercial = _query(clientesRef, _where("nombreComercial", "==", nombreComercial));
                const qPersonal = nombrePersonal ? _query(clientesRef, _where("nombrePersonal", "==", nombrePersonal)) : null;
                const qTel = telefono ? _query(clientesRef, _where("telefono", "==", telefono)) : null;
                const qDoc = numDoc ? _query(clientesRef, _where("numeroDocumento", "==", numDoc)) : null;
                const qCEP = codigoCEP && codigoCEP.toLowerCase() !== 'n/a' ? _query(clientesRef, _where("codigoCEP", "==", codigoCEP)) : null;

                const [snapComercial, snapPersonal, snapTel, snapDoc, snapCEP] = await Promise.all([
                     _getDocs(qComercial), 
                     qPersonal ? _getDocs(qPersonal) : { empty: true },
                     qTel ? _getDocs(qTel) : { empty: true },
                     qDoc ? _getDocs(qDoc) : { empty: true },
                     qCEP ? _getDocs(qCEP) : { empty: true }
                ]);

                if (!snapComercial.empty) { duplicado = { id: snapComercial.docs[0].id, ...snapComercial.docs[0].data() }; motivo = "nombre comercial"; }
                else if (qPersonal && !snapPersonal.empty) { duplicado = { id: snapPersonal.docs[0].id, ...snapPersonal.docs[0].data() }; motivo = "nombre personal"; }
                else if (qTel && !snapTel.empty) { duplicado = { id: snapTel.docs[0].id, ...snapTel.docs[0].data() }; motivo = "teléfono"; }
                else if (qDoc && !snapDoc.empty) { duplicado = { id: snapDoc.docs[0].id, ...snapDoc.docs[0].data() }; motivo = "número de documento"; }
                else if (qCEP && !snapCEP.empty) { duplicado = { id: snapCEP.docs[0].id, ...snapCEP.docs[0].data() }; motivo = "código CEP"; }

             } catch (queryError) {
                  console.error("Error checking for duplicates in Firestore:", queryError);
             }
        }

        const guardar = async () => {
            const saldoVaciosInicial = {};
            TIPOS_VACIO.forEach(tipo => saldoVaciosInicial[tipo] = 0);

            const clienteData = {
                sector: sector,
                ruta: ruta,
                tipoDocumento: tipoDoc,
                numeroDocumento: numDoc,
                nombreComercial: nombreComercial,
                nombrePersonal: nombrePersonal,
                telefono: telefono,
                codigoCEP: codigoCEP,
                coordenadas: coordenadas,
                correo: correo,
                datosAdicionales: datosAdicionales, 
                aplicaRetencion: aplicaRetencion,
                saldoVacios: saldoVaciosInicial 
            };
            // Orden: 1) se reserva el código del cliente, 2) se sube la foto del
            // documento, 3) se guarda el cliente, 4) se registra la foto en
            // Archivos > Documentos (igual que si se subiera desde ese módulo).
            // Si la foto no sube, no se crea el cliente.
            const btn = form.querySelector('button[type="submit"]');
            if (btn) { btn.disabled = true; btn.textContent = 'GUARDANDO...'; }
            const avisar = (titulo, msg) => setTimeout(() => _showModal(titulo, msg), 80);
            let clienteGuardado = false;
            try {
                _showModal('Guardando...', `Subiendo ${docsAlta.length > 1 ? `las ${docsAlta.length} fotos de los documentos` : 'la foto del documento'} y guardando el cliente...`);
                const nuevoRef = _doc(_collection(_db, CLIENTES_COLLECTION_PATH));
                const clienteId = nuevoRef.id;
                const ahoraMs = Date.now();
                // 1) Se suben TODAS las fotos; si alguna falla, no se crea el cliente
                const subidos = [];
                for (let i = 0; i < docsAlta.length; i++) {
                    const archivo = await _prepararArchivoDocumento(docsAlta[i].file);
                    const nombre = `${docsAlta[i].tipo} - ${archivo.name}`;
                    const storagePath = `clientes/${clienteId}/documentos/${ahoraMs}_${i}_${archivo.name}`;
                    const refObj = window.firebaseStorageFunctions.ref(_storage, storagePath);
                    await window.firebaseStorageFunctions.uploadBytes(refObj, archivo);
                    const url = await window.firebaseStorageFunctions.getDownloadURL(refObj);
                    subidos.push({ fileName: nombre, storagePath, url, fechaCreacion: new Date(ahoraMs + i).toISOString() });
                }

                // 2) Se guarda el cliente
                await _setDoc(nuevoRef, clienteData);
                clienteGuardado = true;
                window.invalidarClientes?.();

                // 3) Cada foto queda como un registro en Archivos > Documentos
                await Promise.all(subidos.map(s => _addDoc(_collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/archivos_clientes`), {
                    clienteId,
                    categoria: 'documentos',
                    fileName: s.fileName,
                    storagePath: s.storagePath,
                    url: s.url,
                    fechaCreacion: s.fechaCreacion,
                    subidoPor: _userId,
                    origen: 'alta_cliente'
                })));

                document.getElementById('modalContainer')?.classList.add('hidden');
                avisar('Éxito', `Cliente agregado correctamente. ${subidos.length > 1 ? `Las ${subidos.length} fotos de los documentos quedaron` : 'La foto del documento quedó'} en Archivos > Documentos.`);
                form.reset();
                _limpiarDocumentosAlta();
                 _populateDropdown(SECTORES_COLLECTION_PATH, 'sector', 'Sector'); 
                const cepNACheckbox = document.getElementById('cepNA');
                if (cepNACheckbox) {
                    cepNACheckbox.checked = false;
                    document.getElementById('codigoCEP').disabled = false;
                }
                document.getElementById('aplicaRetencion').checked = false;
            } catch (error) {
                console.error("Error al agregar cliente:", error);
                document.getElementById('modalContainer')?.classList.add('hidden');
                if (clienteGuardado) {
                    avisar('Cliente guardado con aviso', 'El cliente se guardó, pero las fotos de los documentos no quedaron registradas en Archivos. Súbalas desde <b>Archivos &gt; Documentos</b> del cliente.');
                    form.reset();
                    _limpiarDocumentosAlta();
                } else {
                    avisar('Error', `No se pudo guardar el cliente${/storage|upload|network|red/i.test(String(error && (error.code || error.message))) ? ' porque las fotos de los documentos no se pudieron subir' : ''}. No se guardó nada; revise la conexión e intente de nuevo.`);
                }
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'GUARDAR CLIENTE'; }
            }
        };

        if (duplicado) {
            _showModal(
                'Posible Duplicado',
                `Ya existe un cliente con el mismo ${motivo}: "${escHTML(duplicado.nombreComercial)}". ¿Deseas agregarlo de todas formas?`,
                guardar, 
                'Sí, agregar',
                 null, 
                 true 
            );
        } else {
            await guardar(); 
        }
    }


    function showVerClientesView() {
         _floatingControls.classList.add('hidden');
        _mainContent.innerHTML = `
            <div class="p-2 pt-3 w-full max-w-6xl mx-auto flex flex-col h-screen">
                <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden flex flex-col flex-grow overflow-hidden">
                    ${window.Comun.cabeceraCard('Buscar Cliente', 'Encuentre un cliente por nombre o sector', 'backToClientesBtn')}${getFiltrosHTML()}

                    <div id="clientesListContainer" class="overflow-x-auto overflow-y-auto flex-grow border border-gray-200 rounded-lg shadow-inner bg-gray-50">
                        <p class="text-gray-500 text-center py-6 animate-pulse">Cargando datos del sistema...</p>
                    </div>
                </div>
            </div>
        `;
        document.getElementById('backToClientesBtn').addEventListener('click', showClientesSubMenu);
        setupFiltros('clientesListContainer'); 

        // Escuchar cambios en ADC para el filtro
        const archivosRef = _collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/archivos_clientes`);
        const qAdc = _query(archivosRef, _where("categoria", "==", "adc"));
        const unsubAdc = _onSnapshot(qAdc, (snap) => {
            _clientesConAdc.clear();
            snap.forEach(doc => {
                const data = doc.data();
                if(data.clienteId) _clientesConAdc.add(data.clienteId);
            });
            renderClientesList('clientesListContainer', false);
        }, err => console.error("Error cargando ADCs:", err));
        _activeListeners.push(unsubAdc);

        const container = document.getElementById('clientesListContainer');
        const clientesRef = _collection(_db, CLIENTES_COLLECTION_PATH);
        const unsubscribe = _onSnapshot(clientesRef, (snapshot) => {
            _clientesCache = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            renderClientesList('clientesListContainer', false); 
        }, (error) => {
            if (error.code === 'permission-denied' || error.code === 'unauthenticated') return; 
            console.error("Error al cargar clientes:", error);
            if (container) container.innerHTML = `<p class="text-red-500 text-center py-6 font-bold">Error de conexión con la base de datos.</p>`;
        });

        _activeListeners.push(unsubscribe); 
    }

    function getFiltrosHTML() {
        return `
            <div class="mb-2 space-y-2">
                <div class="flex gap-2">
                    <input type="text" id="search-input" placeholder="Buscar por Nombre, Doc/RIF o CEP..." class="flex-1 min-w-0 px-3 py-2 border border-gray-300 rounded-lg bg-gray-50 outline-none focus:bg-white focus:ring-2 focus:ring-indigo-500 transition text-sm">
                    <select id="filter-sector" class="w-32 sm:w-44 shrink-0 px-2 py-2 border border-gray-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-indigo-500 bg-gray-50 focus:bg-white transition"><option value="">Sector: todos</option></select>
                </div>
                <div class="flex items-center gap-2 flex-wrap text-xs">
                    <label class="flex items-center gap-1.5 cursor-pointer text-gray-600 font-medium select-none"><input type="checkbox" id="filter-incompletos" class="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer">Solo incompletos</label>
                    <label class="flex items-center gap-1.5 cursor-pointer text-blue-800 font-bold bg-blue-50 px-2 py-1 rounded border border-blue-200 select-none"><input type="checkbox" id="filter-adc" class="h-4 w-4 rounded border-blue-300 text-blue-600 focus:ring-blue-500 cursor-pointer">Con Equipo ADC</label>
                    <button id="clear-filters-btn" class="ml-auto bg-gray-200 text-gray-600 font-bold rounded py-1 px-3 hover:bg-gray-300 transition">Limpiar</button>
                </div>
            </div>
        `;
    }

    function setupFiltros(containerId) {
        const selectElement = document.getElementById('filter-sector');
        if (selectElement) {
            const collectionRef = _collection(_db, SECTORES_COLLECTION_PATH);
             _getDocs(collectionRef).then(snapshot => {
                const items = snapshot.docs.map(doc => doc.data().name).sort();
                const currentValue = selectElement.value;
                selectElement.innerHTML = `<option value="">TODOS</option>`;
                items.forEach(item => {
                    selectElement.innerHTML += `<option value="${escHTML(item)}">${escHTML(item)}</option>`;
                });
                selectElement.value = currentValue;
             }).catch(error => {
                if (error.code === 'permission-denied' || error.code === 'unauthenticated') return;
                 console.error("Error cargando sectores para filtro:", error);
                 selectElement.innerHTML = `<option value="">ERROR</option>`;
                 selectElement.disabled = true;
             });
        }

        const searchInput = document.getElementById('search-input');
        const sectorFilter = document.getElementById('filter-sector');
        const clearBtn = document.getElementById('clear-filters-btn');
        const incompletosFilter = document.getElementById('filter-incompletos');
        const adcFilter = document.getElementById('filter-adc');

        const applyFilters = () => renderClientesList(containerId, false);

        let _clientListDebounce = null;
        searchInput?.addEventListener('input', () => {
            clearTimeout(_clientListDebounce);
            _clientListDebounce = setTimeout(applyFilters, 200);
        });
        sectorFilter?.addEventListener('change', applyFilters);
        incompletosFilter?.addEventListener('change', applyFilters);
        adcFilter?.addEventListener('change', applyFilters);

        clearBtn?.addEventListener('click', () => {
            if(searchInput) searchInput.value = '';
            if(sectorFilter) sectorFilter.value = '';
            if(incompletosFilter) incompletosFilter.checked = false;
            if(adcFilter) adcFilter.checked = false;
            applyFilters();
        });
    }

    function renderClientesList(elementId, readOnly = false) {
        const container = document.getElementById(elementId);
        if (!container) return;

        const searchTerm = (document.getElementById('search-input')?.value.toLowerCase() || '');
        const sectorFilter = document.getElementById('filter-sector')?.value || '';
        const incompletosFilter = document.getElementById('filter-incompletos')?.checked;
        const adcFilter = document.getElementById('filter-adc')?.checked;

        const filteredClients = _clientesCache.filter(cliente => {
            const nombreComercialLower = (cliente.nombreComercial || '').toLowerCase();
            const nombrePersonalLower = (cliente.nombrePersonal || '').toLowerCase();
            const docLower = (cliente.numeroDocumento || '').toLowerCase();
            const codigoCEPLower = (cliente.codigoCEP || '').toLowerCase();

            const searchMatch = !searchTerm ||
                nombreComercialLower.includes(searchTerm) ||
                nombrePersonalLower.includes(searchTerm) ||
                docLower.includes(searchTerm) ||
                (cliente.codigoCEP && codigoCEPLower.includes(searchTerm));

            const sectorMatch = !sectorFilter || cliente.sector === sectorFilter;

            const isComplete = cliente.nombreComercial && cliente.nombrePersonal && cliente.telefono && cliente.coordenadas && cliente.numeroDocumento;
            const incompletosMatch = !incompletosFilter || (incompletosFilter && !isComplete);

            const adcMatch = !adcFilter || _clientesConAdc.has(cliente.id);

            return searchMatch && sectorMatch && incompletosMatch && adcMatch;
        });

        if (filteredClients.length === 0) {
            if (_clientesCache.length > 0) {
                container.innerHTML = `<p class="text-gray-500 text-center p-6 font-medium">No se encontraron resultados.</p>`;
            } else {
                container.innerHTML = `<p class="text-gray-500 text-center p-6 animate-pulse">Cargando...</p>`;
            }
            return;
        }

        let tableHTML = `
            <table class="min-w-full bg-white text-sm">
                <thead class="bg-gray-800 text-white sticky top-0 z-10 shadow">
                    <tr>
                        <th class="py-3 px-4 border-b border-gray-700 text-left font-semibold uppercase tracking-wider text-xs">Comercio</th>
                        <th class="py-3 px-4 border-b border-gray-700 text-left font-semibold uppercase tracking-wider text-xs hidden sm:table-cell">Doc/RIF</th>
                        <th class="py-3 px-4 border-b border-gray-700 text-center font-semibold uppercase tracking-wider text-xs w-32">Acción</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-200">
        `;
        
        filteredClients.forEach(cliente => {
            const isComplete = cliente.nombreComercial && cliente.nombrePersonal && cliente.telefono && cliente.coordenadas && cliente.numeroDocumento;
            const rowClass = isComplete ? 'hover:bg-blue-50' : 'bg-red-50 hover:bg-red-100';
            const completenessIcon = isComplete ? '' : '<span title="Faltan datos requeridos" class="text-red-500 ml-1 text-[10px] uppercase font-bold border border-red-500 px-1 rounded">Incompleto</span>';
            
            const adcIcon = _clientesConAdc.has(cliente.id) ? '<span title="Posee equipo ADC" class="text-blue-700 bg-blue-100 border border-blue-300 px-1 rounded ml-1 text-[10px] font-black">ADC</span>' : '';
            const docFormat = cliente.numeroDocumento ? `${cliente.tipoDocumento}-${cliente.numeroDocumento}` : 'S/D';

            tableHTML += `
                <tr class="${rowClass} transition-colors">
                    <td class="py-2 px-4 text-sm font-semibold text-gray-800 align-middle">
                        ${escHTML(cliente.nombreComercial)} ${adcIcon} ${completenessIcon}
                        <div class="sm:hidden text-xs text-gray-500 font-mono mt-0.5">${escHTML(docFormat)}</div>
                    </td>
                    <td class="py-2 px-4 text-sm text-gray-600 hidden sm:table-cell align-middle font-mono">${escHTML(docFormat)}</td>
                    <td class="py-2 px-2 text-center align-middle">
                        <div class="flex gap-2 items-center justify-center">
                            <button onclick="window.clientesModule.showClienteInfo('${escJS(cliente.id)}')" class="w-full max-w-[110px] px-3 py-1.5 bg-[#16305C] text-white font-bold text-xs rounded hover:bg-[#0F2346] shadow-sm transition">INFO</button>
                            <button onclick="window.clientesModule.editCliente('${escJS(cliente.id)}')" class="w-full max-w-[110px] px-3 py-1.5 bg-gray-600 text-white font-bold text-xs rounded hover:bg-gray-700 shadow-sm transition">EDITAR</button>
                        </div>
                    </td>
                </tr>
            `;
        });
        tableHTML += `</tbody></table>`;
        container.innerHTML = tableHTML;
    }

    // --- NUEVA VISTA: VER INFO. DEL CLIENTE (FICHA COMPLETA INTELIGENTE) ---
    async function showClienteInfo(clienteId) {
        if (_floatingControls) _floatingControls.classList.add('hidden');
        const cliente = _clientesCache.find(c => c.id === clienteId);
        if (!cliente) return;

        _mainContent.innerHTML = `
            <div class="p-4 pt-8 w-full max-w-4xl mx-auto flex flex-col">
                <div class="bg-white/95 backdrop-blur-sm p-6 rounded-lg shadow-xl text-center">
                    <p class="animate-pulse text-blue-600 font-bold text-lg">Analizando Expediente...</p>
                </div>
            </div>
        `;

        let docsList = [];
        let imgList = [];
        let adcEquipos = [];

        try {
            const archivosRef = _collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/archivos_clientes`);
            const q = _query(archivosRef, _where("clienteId", "==", clienteId));
            const snap = await _getDocs(q);

            snap.forEach(doc => {
                const data = doc.data();
                if (data.categoria === 'documentos') docsList.push(data);
                else if (data.categoria === 'imagenes') imgList.push(data);
                else if (data.categoria === 'adc' && data.adcInfo) {
                    adcEquipos.push(data.adcInfo);
                }
            });
        } catch (e) {
            console.error("Error consultando archivos del cliente:", e);
        }

        // Equipos ADC: la fuente es Gestión de ADC (adc_equipos). Los registros viejos
        // guardados como archivo solo se muestran si ese código aún no está en Gestión
        // de ADC (así un equipo eliminado, quitado o pasado a otro cliente no aparece).
        try {
            const pathEq = `artifacts/${PUBLIC_DATA_ID}/public/data/adc_equipos`;
            const snapEq = await _getDocs(_query(_collection(_db, pathEq), _where('clienteId', '==', clienteId)));
            const oficiales = snapEq.docs.map(d => ({ codigo: d.id, ...d.data() }));
            const viejos = [];
            for (const info of adcEquipos) {
                const cod = String(info.codigo || '').trim().toUpperCase().replace(/\s+/g, '');
                if (!cod) { viejos.push(info); continue; }
                if (oficiales.some(o => o.codigo === cod)) continue;
                const s = await _getDoc(_doc(_db, pathEq, cod)).catch(() => null);
                if (!s || !s.exists()) viejos.push(info);
            }
            adcEquipos = oficiales.map(o => ({
                codigo: o.codigo, modelo: o.tipo || 'Sin tipo', division: o.rubro || '',
                track: o.gpsTrack, porRegularizar: o.porRegularizar
            })).concat(viejos);
        } catch (e) {
            console.warn('Expediente: no se pudo leer Gestión de ADC; se muestran los registros de Archivos.', e);
        }

        // Aplanar los arrays por si vienen del nuevo sistema de múltiple subida
        let flatDocs = [];
        docsList.forEach(d => { if(d.archivos) flatDocs.push(...d.archivos); else flatDocs.push(d); });
        
        let flatImgs = [];
        imgList.forEach(d => { if(d.archivos) flatImgs.push(...d.archivos); else flatImgs.push(d); });

        let mapBtnHTML = '';
        if (cliente.coordenadas) {
            // Normalizar "lat, lng" a "lat,lng" sin espacios para máxima compatibilidad
            // con la app de Google Maps en Android y con el navegador.
            const coordsLimpias = cliente.coordenadas.toString().replace(/\s+/g, '');
            const urlCoords = encodeURIComponent(coordsLimpias);
            mapBtnHTML = `<a href="https://www.google.com/maps/search/?api=1&query=${urlCoords}" target="_blank" rel="noopener noreferrer" class="inline-block mt-3 w-full text-center px-4 py-2 bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold rounded shadow-sm hover:bg-indigo-100 transition text-sm uppercase tracking-wide">Abrir en Google Maps</a>`;
        }

        // Lógica Inteligente para Documentos (Sin Emojis, diseño limpio)
        let docLinksHTML = `<p class="text-sm text-gray-400 italic">No hay documentos registrados.</p>`;
        if (flatDocs.length > 0) {
            docLinksHTML = '<ul class="space-y-2 mt-2">';
            flatDocs.forEach((d, i) => {
                docLinksHTML += `
                    <li>
                        <a href="${escURL(d.url)}" target="_blank" class="text-sm font-semibold text-indigo-600 hover:text-indigo-800 hover:underline flex items-center gap-2">
                            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13"></path></svg> 
                            ${escHTML(d.fileName || 'Documento ' + (i+1))}
                        </a>
                    </li>`;
            });
            docLinksHTML += '</ul>';
        }

        // Lógica Inteligente para Imágenes (Sin Emojis, Galería Grid)
        let imgLinksHTML = `<p class="text-sm text-gray-400 italic">No hay imágenes registradas.</p>`;
        if (flatImgs.length > 0) {
            imgLinksHTML = '<div class="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-3">';
            flatImgs.forEach((img) => {
                imgLinksHTML += `
                    <a href="${escURL(img.url)}" target="_blank" class="block border border-gray-200 rounded overflow-hidden hover:border-indigo-400 transition-colors shadow-sm relative group" title="${escHTML(img.fileName || 'Imagen')}">
                        <img src="${escURL(img.url)}" class="w-full h-20 object-cover group-hover:scale-105 transition-transform" alt="Imagen Cliente">
                        <div class="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                            <span class="text-white text-xs font-bold">VER</span>
                        </div>
                    </a>`;
            });
            imgLinksHTML += '</div>';
        }

        // Lógica Inteligente para ADC (Si está vacío, no se genera la caja)
        let adcBoxHTML = '';
        if (adcEquipos.length > 0) {
            let adcListHTML = '<div class="space-y-3">';
            adcEquipos.forEach(eq => {
                adcListHTML += `
                    <div class="bg-white p-3 rounded border border-gray-200 shadow-sm flex flex-col relative overflow-hidden">
                        <div class="absolute right-0 top-0 w-1 h-full bg-blue-400"></div>
                        <span class="text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">CÓDIGO: ${escHTML(eq.codigo || 'S/C')}</span>
                        <span class="text-sm font-bold text-gray-800">${escHTML(eq.modelo)}</span>
                        <span class="text-xs text-gray-600">${escHTML([eq.division, eq.puertas ? eq.puertas + ' Ptas.' : '', eq.track ? 'Connect Track' : ''].filter(Boolean).join(' — '))}${eq.porRegularizar ? ' <b class="text-amber-700">· Por regularizar</b>' : ''}</span>
                    </div>`;
            });
            adcListHTML += '</div>';

            adcBoxHTML = `
                <div class="bg-gray-50 p-5 rounded-lg border border-gray-200 shadow-sm">
                    <h4 class="font-black text-gray-700 mb-4 border-b border-gray-300 pb-2 uppercase tracking-wider text-xs">Activos en Comodato (ADC)</h4>
                    ${adcListHTML}
                </div>
            `;
        }

        // Lógica Inteligente para Vacíos (Si está vacío, no se genera la caja)
        let vaciosBoxHTML = '';
        let tieneVacios = false;
        let vaciosHTML = '<ul class="space-y-2 text-sm">';
        if (cliente.saldoVacios) {
            Object.entries(cliente.saldoVacios).forEach(([tipo, cant]) => {
                if (cant !== 0) {
                    tieneVacios = true;
                    const colorClass = cant > 0 ? 'text-red-600 bg-red-50 border-red-200' : 'text-green-600 bg-green-50 border-green-200';
                    vaciosHTML += `
                        <li class="flex justify-between items-center border border-gray-200 bg-white p-2 rounded shadow-sm">
                            <span class="font-semibold text-gray-700">${escHTML(tipo)}</span> 
                            <span class="font-black px-2 py-1 rounded border ${colorClass}">${escHTML(cant)}</span>
                        </li>`;
                }
            });
        }
        vaciosHTML += '</ul>';
        
        if (tieneVacios) {
            vaciosBoxHTML = `
                <div class="bg-gray-50 p-5 rounded-lg border border-gray-200 shadow-sm">
                    <h4 class="font-black text-gray-700 mb-4 border-b border-gray-300 pb-2 uppercase tracking-wider text-xs">Saldo de Envases (Vacíos)</h4>
                    ${vaciosHTML}
                </div>
            `;
        }

        // Ajuste de Layout: Si falta ADC y Vacíos, los demás se expanden
        const gridColClass = (!tieneVacios && adcEquipos.length === 0) ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2';

        const retencionBadge = cliente.aplicaRetencion ? '<span class="inline-block ml-3 px-2.5 py-0.5 bg-gray-800 text-white text-[10px] font-black rounded uppercase tracking-wider align-middle">Agente Retención</span>' : '';
        const docFormat = cliente.numeroDocumento ? `${cliente.tipoDocumento}-${cliente.numeroDocumento}` : 'Sin Documento Registrado';

        let telefonoHTML = `<span class="font-medium text-gray-800">${escHTML(cliente.telefono || 'N/A')}</span>`;
        if (cliente.telefono) {
            let cleaned = cliente.telefono.replace(/\D/g, '');
            if (cleaned.startsWith('580')) cleaned = '58' + cleaned.substring(3);
            else if (cleaned.startsWith('0')) cleaned = '58' + cleaned.substring(1);
            else if (cleaned.length === 10) cleaned = '58' + cleaned;
            
            if (cleaned.length === 12 && cleaned.startsWith('58')) {
                telefonoHTML = `
                    <div class="flex items-center gap-2">
                        <span class="font-medium text-gray-800">${escHTML(cliente.telefono)}</span>
                        <a href="https://wa.me/${escHTML(cleaned)}" target="_blank" rel="noopener noreferrer" class="text-green-500 hover:text-green-600 transition-transform hover:scale-110" title="Escribir por WhatsApp">
                            <svg viewBox="0 0 24 24" class="w-5 h-5" fill="currentColor">
                                <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51h-.57c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
                            </svg>
                        </a>
                    </div>
                `;
            }
        }

        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4 pt-8 pb-24 w-full max-w-5xl mx-auto flex flex-col">
                <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden flex flex-col">
                    
                    ${window.Comun.cabeceraCard('Expediente de Cliente', 'Datos, documentos y equipos del cliente', 'btnVolverInfo')}<div class="mb-6 bg-gray-50 p-4 rounded border border-gray-200">
                        <h3 class="text-2xl sm:text-3xl font-black text-blue-900 mb-1 leading-tight uppercase">${escHTML(cliente.nombreComercial)} ${retencionBadge}</h3>
                        <p class="text-gray-600 text-sm mt-1">Representante Legal: <span class="text-gray-800 font-bold">${escHTML(cliente.nombrePersonal || 'N/A')}</span></p>
                    </div>

                    <div class="grid ${gridColClass} gap-6 mb-6">
                        
                        <!-- DATOS GENERALES -->
                        <div class="bg-white p-4 sm:p-5 rounded-lg border border-gray-300 shadow-sm flex flex-col justify-between">
                            <div>
                                <h4 class="font-bold text-gray-800 mb-4 border-b border-gray-200 pb-2 uppercase tracking-wider text-xs">Datos Generales</h4>
                                <div class="space-y-2 text-sm">
                                    <p class="flex justify-between border-b border-gray-50 pb-1.5"><strong class="text-gray-600">Doc/RIF:</strong> <span class="font-mono font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100">${escHTML(docFormat)}</span></p>
                                    <p class="flex justify-between border-b border-gray-50 pb-1.5 items-center"><strong class="text-gray-600">Teléfono:</strong> ${telefonoHTML}</p>
                                    <p class="flex justify-between border-b border-gray-50 pb-1.5"><strong class="text-gray-600">Correo:</strong> <span class="font-medium text-gray-800 break-all">${escHTML(cliente.correo || 'N/A')}</span></p>
                                    <p class="flex justify-between border-b border-gray-50 pb-1.5"><strong class="text-gray-600">Sector:</strong> <span class="font-medium text-gray-800">${escHTML(cliente.sector || 'N/A')}</span></p>
                                    <p class="flex justify-between border-b border-gray-50 pb-1.5"><strong class="text-gray-600">CEP:</strong> <span class="font-medium text-gray-800">${escHTML(cliente.codigoCEP || 'N/A')}</span></p>
                                </div>
                                <div class="mt-4 pt-3">
                                    <strong class="text-gray-600 text-xs block mb-1 uppercase">Datos Adicionales:</strong>
                                    <p class="text-sm text-gray-800 font-medium bg-gray-50 p-2 rounded border border-gray-100">${escHTML(cliente.datosAdicionales) || '<span class="text-gray-400 italic">Ningún dato adicional registrado.</span>'}</p>
                                </div>
                                <div class="mt-4 pt-3 border-t border-gray-100">
                                    <strong class="text-gray-600 text-xs block mb-1 uppercase">Coordenadas GPS:</strong>
                                    ${cliente.coordenadas ? `<p class="text-xs text-gray-800 font-mono bg-gray-50 p-2 rounded break-all border border-gray-100">${escHTML(cliente.coordenadas)}</p>` : '<p class="text-xs text-red-500 font-bold uppercase">No registradas</p>'}
                                </div>
                            </div>
                            <div class="mt-4">
                                ${mapBtnHTML}
                            </div>
                        </div>

                        <!-- RESPALDO DOCUMENTAL -->
                        <div class="bg-gray-50 p-4 sm:p-5 rounded-lg border border-gray-300 shadow-sm flex flex-col justify-start">
                            <h4 class="font-bold text-gray-800 mb-4 border-b border-gray-200 pb-2 uppercase tracking-wider text-xs">Respaldo Documental</h4>
                            
                            <div class="mb-5">
                                <span class="text-xs font-bold text-gray-500 uppercase tracking-wider block mb-2">Archivos Formales (PDF/Word)</span> 
                                <div class="bg-white p-3 rounded border border-gray-200 shadow-sm">
                                    ${docLinksHTML}
                                </div>
                            </div>

                            <div>
                                <span class="text-xs font-bold text-gray-500 uppercase tracking-wider block mb-2">Imágenes Anexas</span> 
                                <div class="bg-white p-3 rounded border border-gray-200 shadow-sm">
                                    ${imgLinksHTML}
                                </div>
                            </div>
                        </div>

                        <!-- CAJAS DINÁMICAS (Solo aparecen si hay data) -->
                        ${vaciosBoxHTML}
                        ${adcBoxHTML}

                    </div>
                </div>
            </div>
        `;

        document.getElementById('btnVolverInfo').addEventListener('click', showVerClientesView);
        window.scrollTo(0, 0);   // el expediente se lee con el desplazamiento normal de la página
    }

    function editCliente(clienteId) {
         _floatingControls.classList.add('hidden');
        const cliente = _clientesCache.find(c => c.id === clienteId);
        if (!cliente) return;

        const isRetencionChecked = cliente.aplicaRetencion ? 'checked' : '';
        
        const tipoDoc = cliente.tipoDocumento || 'V';
        const numDoc = cliente.numeroDocumento || '';

        _mainContent.innerHTML = `
            <div class="p-4 pt-8 w-full max-w-4xl mx-auto flex flex-col">
                <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                    ${window.Comun.cabeceraCard('Editar Cliente', 'Cambios en los datos del cliente', 'backToVerClientesBtn')}<form id="editClienteForm" class="space-y-4 text-left">
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label for="editSector" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Sector / Zona</label>
                                <select id="editSector" class="w-full px-4 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white focus:ring-2 focus:ring-yellow-500 outline-none text-sm" required>
                                </select>
                                <label for="editRuta" class="block text-gray-700 font-bold text-sm mb-1 mt-2 uppercase">Ruta de reparto</label>
                                <select id="editRuta" class="w-full px-4 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white focus:ring-2 focus:ring-yellow-500 outline-none text-sm">
                                    <option value="">— Sin ruta —</option>
                                    ${(window.RUTAS_REPARTO || []).map(r => `<option value="${escHTML(r)}" ${(cliente.ruta || '') === r ? 'selected' : ''}>${escHTML(r)}</option>`).join('')}
                                </select>
                            </div>
                            
                            <div class="grid grid-cols-3 gap-2">
                                <div class="col-span-1">
                                    <label for="editTipoDoc" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Doc.</label>
                                    <select id="editTipoDoc" class="w-full px-2 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white outline-none focus:ring-2 focus:ring-yellow-500 text-sm font-bold">
                                        <option value="V" ${tipoDoc === 'V' ? 'selected' : ''}>V</option>
                                        <option value="J" ${tipoDoc === 'J' ? 'selected' : ''}>J</option>
                                        <option value="E" ${tipoDoc === 'E' ? 'selected' : ''}>E</option>
                                        <option value="FP" ${tipoDoc === 'FP' ? 'selected' : ''}>FP</option>
                                    </select>
                                </div>
                                <div class="col-span-2">
                                    <label for="editNumDoc" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Número</label>
                                    <input type="text" inputmode="numeric" id="editNumDoc" value="${escHTML(numDoc)}" class="w-full px-4 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white outline-none focus:ring-2 focus:ring-yellow-500 text-sm font-mono font-bold" oninput="this.value = this.value.replace(/[^0-9]/g, '')">
                                </div>
                            </div>
                        </div>

                        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                            <div>
                                <label for="editNombreComercial" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Razón Social / Comercio <span class="text-red-500">*</span></label>
                                <input type="text" id="editNombreComercial" value="${escHTML(cliente.nombreComercial || '')}" class="w-full px-4 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white focus:ring-2 focus:ring-yellow-500 outline-none text-sm" required>
                            </div>
                            <div>
                                <label for="editNombrePersonal" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Representante Legal</label>
                                <input type="text" id="editNombrePersonal" value="${escHTML(cliente.nombrePersonal || '')}" class="w-full px-4 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white focus:ring-2 focus:ring-yellow-500 outline-none text-sm">
                            </div>
                        </div>

                        <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
                            <div>
                                <label for="editTelefono" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Teléfono</label>
                                <input type="tel" id="editTelefono" value="${escHTML(cliente.telefono || '')}" class="w-full px-4 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white focus:ring-2 focus:ring-yellow-500 outline-none text-sm">
                            </div>
                            <div>
                                <label for="editCodigoCEP" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Código CEP</label>
                                <div class="flex items-center bg-gray-50 border border-gray-300 rounded overflow-hidden focus-within:bg-white focus-within:ring-2 focus-within:ring-yellow-500 transition">
                                    <input type="text" id="editCodigoCEP" value="${escHTML(cliente.codigoCEP || '')}" class="w-full px-3 py-2 outline-none bg-transparent text-sm">
                                    <div class="flex items-center pr-3 border-l border-gray-300 px-2 py-2">
                                        <input type="checkbox" id="editCepNA" class="h-4 w-4 cursor-pointer">
                                        <label for="editCepNA" class="ml-1 text-xs text-gray-600 font-bold cursor-pointer whitespace-nowrap">N/A</label>
                                    </div>
                                </div>
                            </div>
                            <div>
                                <label for="editCoordenadas" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Coordenadas</label>
                                <div class="flex items-center space-x-2">
                                    <input type="text" id="editCoordenadas" value="${escHTML(cliente.coordenadas || '')}" class="w-full px-3 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white font-mono text-xs focus:ring-2 focus:ring-yellow-500 outline-none">
                                    <button type="button" id="getEditCoordsBtn" class="px-3 py-2 bg-gray-600 text-white font-bold rounded hover:bg-gray-700 transition text-xs">GPS</button>
                                </div>
                            </div>
                        </div>

                        <div class="mt-4">
                            <label for="editCorreo" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Correo Electrónico</label>
                            <input type="email" id="editCorreo" value="${escHTML(cliente.correo || '')}" class="w-full px-4 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white focus:ring-2 focus:ring-yellow-500 outline-none text-sm" placeholder="Ej: cliente@correo.com">
                        </div>

                        <div class="mt-4">
                            <label for="editDatosAdicionales" class="block text-gray-700 font-bold text-sm mb-1 uppercase">Datos Adicionales (Opcional)</label>
                            <input type="text" id="editDatosAdicionales" value="${escHTML(cliente.datosAdicionales || '')}" class="w-full px-4 py-2 border border-gray-300 rounded bg-gray-50 focus:bg-white focus:ring-2 focus:ring-yellow-500 outline-none text-sm" placeholder="Referencias de dirección, etc.">
                        </div>

                        <div class="mt-4 bg-gray-100 p-3 rounded border border-gray-300">
                            <label class="flex items-center space-x-3 cursor-pointer w-fit">
                                <input type="checkbox" id="editAplicaRetencion" class="form-checkbox h-5 w-5 text-yellow-600 rounded border-gray-400 focus:ring-yellow-500 cursor-pointer" ${isRetencionChecked}>
                                <span class="text-gray-800 font-bold text-sm select-none uppercase tracking-wide">Agente de Retención de IVA</span>
                            </label>
                        </div>

                        <div class="flex flex-col sm:flex-row gap-3 mt-6 pt-4 border-t border-gray-200">
                            <button type="submit" class="w-full sm:w-2/3 px-6 py-3 bg-[#16305C] text-white font-black rounded shadow-md hover:bg-[#0F2346] transition text-sm tracking-widest uppercase">Actualizar Registro</button>
                            <button type="button" id="backToVerClientesBtn" class="w-full sm:w-1/3 px-6 py-3 bg-gray-300 text-gray-800 font-bold rounded shadow-md hover:bg-gray-400 transition text-sm uppercase">Cancelar</button>
                        </div>
                    </form>
                    
                    ${window.esAdmin() ? `
                        <div class="mt-8 pt-6 border-t border-red-200 bg-red-50 p-4 rounded text-left">
                            <p class="text-[10px] text-red-500 mb-1 font-black uppercase tracking-wider text-center">Precaución: Acción Destructiva</p>
                            <button type="button" onclick="window.clientesModule.deleteCliente('${escJS(cliente.id)}')" class="w-full px-4 py-2 bg-white text-red-600 border border-red-400 hover:bg-red-600 hover:text-white font-bold rounded shadow-sm transition text-xs uppercase">
                                Eliminar Cliente Permanentemente
                            </button>
                        </div>
                    ` : ''}

                </div>
            </div>
        `;
        _populateDropdown(SECTORES_COLLECTION_PATH, 'editSector', 'sector', cliente.sector);

        const editCepInput = document.getElementById('editCodigoCEP');
        const editCepNACheckbox = document.getElementById('editCepNA');

        const syncEditCepState = () => {
             const cepValue = (editCepInput.value || '').trim().toLowerCase();
            if (cepValue === 'n/a') {
                editCepNACheckbox.checked = true;
                editCepInput.disabled = true;
            } else {
                editCepNACheckbox.checked = false;
                editCepInput.disabled = false;
            }
        };

        editCepNACheckbox.addEventListener('change', () => {
            if (editCepNACheckbox.checked) {
                editCepInput.value = 'N/A';
                editCepInput.disabled = true;
            } else {
                editCepInput.value = ''; 
                editCepInput.disabled = false;
                editCepInput.focus();
            }
        });
        syncEditCepState(); 

        document.getElementById('getEditCoordsBtn').addEventListener('click', () => getCurrentCoordinates('editCoordenadas'));

        document.getElementById('editClienteForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const sectorValue = document.getElementById('editSector').value;
             if (!sectorValue) {
                 _showModal('Error', 'Debes seleccionar un sector.');
                 return;
             }

            const tipoDoc = document.getElementById('editTipoDoc').value;
            const numDoc = document.getElementById('editNumDoc').value.trim();
            const datosAdicionales = document.getElementById('editDatosAdicionales').value.trim(); 
            const aplicaRetencion = document.getElementById('editAplicaRetencion').checked;

            const updatedData = {
                sector: sectorValue.toUpperCase(),
                ruta: (document.getElementById('editRuta')?.value || '').trim(),
                tipoDocumento: tipoDoc,
                numeroDocumento: numDoc,
                nombreComercial: (document.getElementById('editNombreComercial').value || '').toUpperCase(),
                nombrePersonal: (document.getElementById('editNombrePersonal').value || '').toUpperCase(),
                telefono: document.getElementById('editTelefono').value || '',
                codigoCEP: document.getElementById('editCodigoCEP').value || '',
                coordenadas: (document.getElementById('editCoordenadas').value || '').trim(),
                correo: (document.getElementById('editCorreo')?.value || '').trim(),
                datosAdicionales: datosAdicionales, 
                aplicaRetencion: aplicaRetencion
                // saldoVacios NO se envía: el guardado es con merge, así se conserva el saldo
                // real del servidor (antes se pisaba con la copia de pantalla y se perdían
                // los vacíos de ventas hechas mientras el formulario estaba abierto).
            };

            if (!updatedData.nombreComercial) {
                 _showModal('Error', 'El Nombre Comercial (Razón Social) es requerido para identificar al cliente.');
                 return;
            }

            _showModal('Progreso', 'Guardando cambios...');

            try {
                await _setDoc(_doc(_db, CLIENTES_COLLECTION_PATH, clienteId), updatedData, { merge: true });
                window.invalidarClientes?.();
                _showModal('Éxito', 'Cliente modificado exitosamente.', showVerClientesView, 'Continuar');
            } catch (error) {
                console.error("Error al modificar el cliente:", error);
                _showModal('Error', `Hubo un error al modificar el cliente: ${escHTML(error.message)}`);
            }
        });
        document.getElementById('backToVerClientesBtn').addEventListener('click', showVerClientesView);
    };

    function deleteCliente(clienteId) {
        _showModal('Confirmar Eliminación', '¿Estás seguro de que deseas eliminar este cliente? Se perderá su información básica (El historial de ventas se mantiene).', async () => {
            _showModal('Progreso', 'Eliminando cliente...'); 
            try {
                await _deleteDoc(_doc(_db, CLIENTES_COLLECTION_PATH, clienteId));
                window.invalidarClientes?.();
                // Volver a la lista PRIMERO y luego confirmar: así el usuario no queda
                // atrapado en la ficha del cliente (el botón "Cerrar" del modal ya no estanca).
                showVerClientesView();
                _showModal('Éxito', 'Cliente eliminado correctamente.');
            } catch (error) {
                console.error("Error al eliminar el cliente:", error);
                _showModal('Error', 'Hubo un error al eliminar el cliente.');
            }
        }, 'Sí, Eliminar Definitivamente', null, true); 
    };

    function showDatosMaestrosSectoresView() {
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto max-w-2xl">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabeceraCard('Sectores', 'Zonas en las que se agrupan los clientes', 'backToClientesBtn')}<div id="sectores-list" class="space-y-2 max-h-96 overflow-y-auto border p-4 rounded-lg"></div>
                        <div class="mt-6 flex flex-col sm:flex-row gap-4">
                            <button id="addSectorMaestroBtn" class="w-full px-6 py-3 bg-[#16305C] text-white font-semibold rounded-lg shadow-md hover:bg-[#0F2346]">Agregar Nuevo Sector</button>
                            <button id="backToClientesBtn" class="w-full px-6 py-3 bg-white border border-[#16305C] text-[#16305C] font-semibold rounded-lg shadow-md hover:bg-[#EEF3FA]">Volver</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.getElementById('addSectorMaestroBtn').addEventListener('click', () => _showAddItemModal(SECTORES_COLLECTION_PATH, 'Sector'));
        document.getElementById('backToClientesBtn').addEventListener('click', showFuncionesAvanzadasView);
        renderSectoresParaGestion();
    }

    function renderSectoresParaGestion() {
        const container = document.getElementById('sectores-list');
        if (!container) return;

        const collectionRef = _collection(_db, SECTORES_COLLECTION_PATH);
        const unsubscribe = _onSnapshot(collectionRef, (snapshot) => {
            const items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
            if (items.length === 0) {
                container.innerHTML = `<p class="text-gray-500 text-center">No hay sectores definidos.</p>`;
                return;
            }
            // El nombre va escapado: un sector con apóstrofo (ej. D'KSA) rompía los botones
            const html = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            const arg = (t) => html(String(t || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
            container.innerHTML = items.map(item => `
                <div class="flex justify-between items-center bg-gray-50 p-2 rounded">
                    <span class="text-gray-800 flex-grow">${html(item.name)}</span>
                    <button onclick="window.clientesModule.editSector('${arg(item.id)}', '${arg(item.name)}')" class="px-3 py-1 bg-[#16305C] text-white text-xs rounded-lg hover:bg-[#0F2346] mr-2">Editar</button>
                    <button onclick="window.clientesModule.deleteSector('${arg(item.id)}', '${arg(item.name)}')" class="px-3 py-1 bg-red-500 text-white text-xs rounded-lg hover:bg-red-600">Eliminar</button>
                </div>
            `).join('');
        }, (error) => {
            if (error.code === 'permission-denied' || error.code === 'unauthenticated') { 
                console.log(`Sectores listener error ignored (assumed logout).`); 
                return;
            }
            console.error("Error en listener de gestión sectores:", error);
            if (container) {
                 container.innerHTML = `<p class="text-red-500 text-center">Error al cargar sectores.</p>`;
            }
        });
        _activeListeners.push(unsubscribe);
    }

    async function editSector(sectorId, currentName) {
        const newName = prompt('Introduce el nuevo nombre para el sector:', currentName);
        if (newName && newName.trim() !== '' && newName.trim().toUpperCase() !== currentName.toUpperCase()) {
            const nuevoNombreMayus = newName.trim().toUpperCase();
            _showModal('Progreso', 'Verificando y actualizando...');
            try {
                const q = _query(_collection(_db, SECTORES_COLLECTION_PATH), _where("name", "==", nuevoNombreMayus));
                const querySnapshot = await _getDocs(q); 
                if (!querySnapshot.empty && querySnapshot.docs[0].id !== sectorId) { 
                    _showModal('Error', `El sector "${escHTML(nuevoNombreMayus)}" ya existe.`);
                    return;
                }

                await _setDoc(_doc(_db, SECTORES_COLLECTION_PATH, sectorId), { name: nuevoNombreMayus }); 

                const clientesRef = _collection(_db, CLIENTES_COLLECTION_PATH);
                const clientesQuery = _query(clientesRef, _where("sector", "==", currentName));
                const clientesSnapshot = await _getDocs(clientesQuery); 
                let updatedClientsCount = 0;

                if (!clientesSnapshot.empty) {
                      updatedClientsCount = clientesSnapshot.size;
                      _showModal('Progreso', `Actualizando ${updatedClientsCount} cliente(s)...`);
                    const batch = _writeBatch(_db); 
                    clientesSnapshot.docs.forEach(doc => {
                        batch.update(doc.ref, { sector: nuevoNombreMayus });
                    });
                    await batch.commit();
                    window.invalidarClientes?.();
                }

                _showModal('Éxito', `Sector renombrado a "${escHTML(nuevoNombreMayus)}" y actualizado en ${updatedClientsCount} cliente(s).`);
            } catch (error) {
                 console.error("Error al renombrar sector:", error);
                _showModal('Error', `Ocurrió un error al renombrar el sector: ${escHTML(error.message)}`);
            }
        } else if (newName !== null) { 
            _showModal('Aviso', 'El nombre no cambió o está vacío.');
        }
    }

    async function deleteSector(sectorId, sectorName) {
         _showModal('Progreso', `Verificando uso del sector "${escHTML(sectorName)}"...`);
        const clientesRef = _collection(_db, CLIENTES_COLLECTION_PATH);
        const q = _query(clientesRef, _where("sector", "==", sectorName), _limit(1)); 

        try {
            const usageSnapshot = await _getDocs(q); 
            if (!usageSnapshot.empty) {
                _showModal('Error al Eliminar', `No se puede eliminar el sector "${escHTML(sectorName)}" porque está siendo utilizado por al menos un cliente.`);
                return;
            }

            _showModal('Confirmar Eliminación', `¿Estás seguro de que deseas eliminar el sector "${escHTML(sectorName)}"? Esta acción no se puede deshacer.`, async () => {
                 _showModal('Progreso', `Eliminando sector "${escHTML(sectorName)}"...`);
                 try {
                     await _deleteDoc(_doc(_db, SECTORES_COLLECTION_PATH, sectorId)); 
                     _showModal('Éxito', `El sector "${escHTML(sectorName)}" ha sido eliminado.`);
                 } catch (deleteError) {
                      console.error("Error al eliminar sector:", deleteError);
                      _showModal('Error', `Ocurrió un error al eliminar el sector: ${escHTML(deleteError.message)}`);
                 }
            }, 'Sí, Eliminar', null, true); 

        } catch (error) {
            console.error("Error verificando uso de sector:", error);
            _showModal('Error', `Ocurrió un error al intentar verificar el uso del sector: ${escHTML(error.message)}`);
        }
    }

    async function handleDeleteAllClientes() {
        _showModal('Confirmación Extrema', '¿Estás SEGURO de que quieres eliminar TODOS los clientes? Esta acción es irreversible.', async () => {
            _showModal('Progreso', 'Eliminando todos los clientes...');
            try {
                const collectionRef = _collection(_db, CLIENTES_COLLECTION_PATH);
                const snapshot = await _getDocs(collectionRef); 
                if (snapshot.empty) {
                    _showModal('Aviso', 'No hay clientes para eliminar.');
                    return;
                }

                const BATCH_LIMIT = 490;
                let batch = _writeBatch(_db); 
                let count = 0;
                let totalDeleted = 0;

                for (const docSnapshot of snapshot.docs) {
                     batch.delete(docSnapshot.ref);
                     count++;
                     if (count === BATCH_LIMIT) {
                         _showModal('Progreso', `Eliminando clientes (${totalDeleted + count}/${snapshot.size})...`);
                         await batch.commit();
                         totalDeleted += count;
                         batch = _writeBatch(_db); 
                         count = 0;
                     }
                }
                if (count > 0) {
                     _showModal('Progreso', `Finalizando eliminación (${totalDeleted + count}/${snapshot.size})...`);
                     await batch.commit();
                     totalDeleted += count;
                }

                _showModal('Éxito', `Todos los ${totalDeleted} clientes han sido eliminados.`);
                 _clientesCache = []; 
                 renderClientesList('clientesListContainer', false); 

            } catch (error) {
                console.error("Error al eliminar todos los clientes:", error);
                _showModal('Error', `Hubo un error al eliminar los clientes: ${escHTML(error.message)}`);
            }
        }, 'Sí, Eliminar Todos', null, true); 
    }

    // --- Lógica de Saldos de Vacíos ---

    function showSaldosVaciosView() {
        _floatingControls.classList.add('hidden');
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabeceraCard('Envases Retornables', 'Vacíos pendientes por cliente', 'backToClientesBtn')}<input type="text" id="saldo-search-input" placeholder="Buscar cliente..." class="w-full px-4 py-2 border rounded-lg mb-4">
                        <div id="saldosListContainer" class="overflow-x-auto max-h-96">
                            <p class="text-gray-500 text-center">Cargando saldos de clientes...</p>
                        </div>
                        <button id="backToClientesBtn" class="mt-6 w-full px-6 py-3 bg-white border border-[#16305C] text-[#16305C] font-semibold rounded-lg shadow-md hover:bg-[#EEF3FA]">Volver</button>
                    </div>
                </div>
            </div>
        `;
        document.getElementById('backToClientesBtn').addEventListener('click', showClientesSubMenu);
        const searchInput = document.getElementById('saldo-search-input');
        if (searchInput) {
             let _saldosDebounce = null;
             searchInput.addEventListener('input', () => {
                 clearTimeout(_saldosDebounce);
                 _saldosDebounce = setTimeout(renderSaldosList, 200);
             });
        }

        const clientesRef = _collection(_db, CLIENTES_COLLECTION_PATH);
        const unsubscribe = _onSnapshot(clientesRef, (snapshot) => {
            _clientesCache = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            renderSaldosList(); 
        }, (error) => {
            if (error.code === 'permission-denied' || error.code === 'unauthenticated') { 
                console.log(`Saldos listener error ignored (assumed logout)`);
                return; 
            }
            console.error("Error al cargar saldos:", error);
             const container = document.getElementById('saldosListContainer');
             if(container) container.innerHTML = '<p class="text-red-500 text-center">Error al cargar los saldos.</p>';
        });
        _activeListeners.push(unsubscribe); 
    }

    function renderSaldosList() {
        const container = document.getElementById('saldosListContainer');
        const searchInput = document.getElementById('saldo-search-input');

        if (!container || !searchInput) return;

        const searchTerm = searchInput.value.toLowerCase();

        const filteredClients = _clientesCache.filter(c => {
             const nameMatch = (c.nombreComercial || '').toLowerCase().includes(searchTerm) || (c.nombrePersonal || '').toLowerCase().includes(searchTerm);
             const hasSaldo = c.saldoVacios && Object.values(c.saldoVacios).some(saldo => saldo !== 0);
             return nameMatch && hasSaldo; 
        });

        if (filteredClients.length === 0) {
            container.innerHTML = `<p class="text-center text-gray-500 p-4">No se encontraron clientes con saldos pendientes ${searchTerm ? 'que coincidan.' : '.'}</p>`;
            return;
        }

        let tableHTML = `<table class="min-w-full bg-white text-sm">
            <thead class="bg-gray-200 sticky top-0 z-10"><tr>
                <th class="py-2 px-4 border-b text-left">Cliente</th>`;
        TIPOS_VACIO.forEach(tipo => {
             tableHTML += `<th class="py-2 px-4 border-b text-center">${escHTML(tipo)}</th>`;
        });
        tableHTML += `<th class="py-2 px-4 border-b text-center">Acciones</th></tr></thead><tbody>`;

        filteredClients.forEach(cliente => {
            const saldoVacios = cliente.saldoVacios || {};
            tableHTML += `<tr class="hover:bg-gray-50">
                <td class="py-2 px-4 border-b">${escHTML(cliente.nombreComercial)}</td>`;
            TIPOS_VACIO.forEach(tipo => {
                const saldo = saldoVacios[tipo] || 0;
                const saldoClass = saldo > 0 ? 'text-red-600 font-bold' : (saldo < 0 ? 'text-green-600 font-bold' : 'text-gray-500');
                 tableHTML += `<td class="py-2 px-4 border-b text-center ${saldoClass}">${escHTML(saldo)}</td>`;
            });
            tableHTML += `
                <td class="py-2 px-4 border-b text-center">
                    <button onclick="window.clientesModule.showSaldoDetalleModal('${escJS(cliente.id)}')" class="px-3 py-1 bg-[#16305C] text-white text-xs rounded-lg hover:bg-[#0F2346]">Ajustar</button>
                </td>
            </tr>`;
        });
        tableHTML += `</tbody></table>`;
        container.innerHTML = tableHTML;
    }

    async function showSaldoDetalleModal(clienteId) {
        const clienteIndex = _clientesCache.findIndex(c => c.id === clienteId);
        if (clienteIndex === -1) {
             _showModal('Error', 'Cliente no encontrado en la caché.');
             return;
        }
        const cliente = _clientesCache[clienteIndex];

        const retencionBadge = cliente.aplicaRetencion 
            ? '<span class="px-2 py-1 bg-red-100 text-red-800 text-xs font-bold rounded-full border border-red-300">Aplica Retención IVA</span>' 
            : '';

        const saldoVacios = cliente.saldoVacios || {};
        let detalleHTML = '<ul class="space-y-2 mb-4">';
        let hasSaldos = false;
        TIPOS_VACIO.forEach(tipo => {
            const saldo = saldoVacios[tipo] || 0;
            const saldoClass = saldo > 0 ? 'text-red-600' : (saldo < 0 ? 'text-green-600' : 'text-gray-500');
            detalleHTML += `<li class="flex justify-between items-center text-sm">
                                <span>${escHTML(tipo)}:</span>
                                <span class="font-bold ${saldoClass}">${escHTML(saldo)}</span>
                            </li>`;
            if (saldo !== 0) hasSaldos = true;
        });
        detalleHTML += '</ul>';
        if (!hasSaldos) {
            detalleHTML = '<p class="text-center text-gray-500 mb-4 text-sm">Este cliente no tiene saldos pendientes.</p>';
        }

        let optionsHTML = '<option value="">Seleccione tipo...</option>';
        TIPOS_VACIO.forEach(tipo => {
            optionsHTML += `<option value="${escHTML(tipo)}">${escHTML(tipo)}</option>`;
        });

        const modalContentHTML = `
            <div class="flex flex-col gap-1 mb-4 border-b pb-2">
                <h3 class="text-xl font-bold text-gray-800 leading-tight">${escHTML(cliente.nombreComercial)}</h3>
                <div>${retencionBadge}</div>
            </div>
            <div class="mb-6">${detalleHTML}</div>
            <h4 class="text-lg font-semibold mb-2">Ajuste Manual</h4>
            <div class="space-y-4">
                <div>
                    <label for="ajusteTipoVacio" class="block text-sm font-medium mb-1">Tipo de Vacío a Ajustar:</label>
                    <select id="ajusteTipoVacio" class="w-full px-2 py-1 border rounded-lg">${optionsHTML}</select>
                </div>
                <div>
                    <label for="ajusteCantidad" class="block text-sm font-medium mb-1">Cantidad de Cajas:</label>
                    <input type="number" id="ajusteCantidad" min="1" class="w-full px-2 py-1 border rounded-lg">
                </div>
                <div class="flex flex-col sm:flex-row gap-3">
                    <button id="ajusteDevolucionBtn" class="w-full px-4 py-2 bg-green-500 text-white rounded-lg hover:bg-green-600 text-sm font-medium">Registrar Devolución (-)</button>
                    <button id="ajustePrestamoBtn" class="w-full px-4 py-2 bg-[#16305C] text-gray-800 rounded-lg hover:bg-[#0F2346] text-sm font-medium">Registrar Préstamo (+)</button>
                </div>
                <p id="ajusteErrorMsg" class="text-red-500 text-xs h-4"></p> 
            </div>
        `;
        _showModal('Detalle/Ajuste de Saldo', modalContentHTML, null, '');

        const devolucionBtn = document.getElementById('ajusteDevolucionBtn');
        const prestamoBtn = document.getElementById('ajustePrestamoBtn');
        const errorMsgP = document.getElementById('ajusteErrorMsg');

        const performAdjustment = (tipoAjuste) => {
             const tipoVacioSelect = document.getElementById('ajusteTipoVacio');
             const cantidadInput = document.getElementById('ajusteCantidad');
             errorMsgP.textContent = ''; 

             const tipoVacio = tipoVacioSelect?.value;
             const cantidad = cantidadInput ? parseInt(cantidadInput.value, 10) : NaN;

             if(!tipoVacio) {
                 errorMsgP.textContent = 'Selecciona un tipo de vacío.';
                 tipoVacioSelect?.focus();
                 return;
             }
             if(isNaN(cantidad) || cantidad <= 0) {
                  errorMsgP.textContent = 'Ingresa una cantidad válida (mayor que 0).';
                  cantidadInput?.focus();
                  return;
             }
             handleAjusteManualVacios(clienteId, tipoVacio, cantidad, tipoAjuste);
        };

        if(devolucionBtn) {
            devolucionBtn.addEventListener('click', () => performAdjustment('devolucion'));
        }

       if(prestamoBtn) {
            prestamoBtn.addEventListener('click', () => performAdjustment('prestamo'));
       }
    }

    async function handleAjusteManualVacios(clienteId, tipoVacio, cantidad, tipoAjuste) {
        const clienteRef = _doc(_db, CLIENTES_COLLECTION_PATH, clienteId);
        _showModal('Progreso', 'Actualizando saldo...');
        try {
            await _runTransaction(_db, async (transaction) => {
                const clienteDoc = await transaction.get(clienteRef);
                if (!clienteDoc.exists()) {
                    throw "El cliente no existe.";
                }

                const data = clienteDoc.data();
                const saldoVacios = data.saldoVacios && typeof data.saldoVacios === 'object' ? { ...data.saldoVacios } : {};

                const saldoActual = saldoVacios[tipoVacio] || 0;
                let nuevoSaldo = saldoActual;

                if (tipoAjuste === 'devolucion') {
                    nuevoSaldo -= cantidad;
                } else { 
                    nuevoSaldo += cantidad;
                }
                 if (saldoVacios[tipoVacio] !== nuevoSaldo) {
                    saldoVacios[tipoVacio] = nuevoSaldo;
                    transaction.update(clienteRef, { saldoVacios: saldoVacios }); window.invalidarClientes?.();
                 } else {
                      console.log(`Saldo for ${tipoVacio} already ${nuevoSaldo}, no update needed.`);
                 }

            });
             const progressModal = document.getElementById('modalContainer');
             if(progressModal && progressModal.querySelector('h3')?.textContent.startsWith('Progreso')) {
                 progressModal.classList.add('hidden');
             }
             _showModal('Éxito', 'El saldo de vacíos se ha actualizado.');
            showSaldoDetalleModal(clienteId);
        } catch (error) {
            console.error("Error en el ajuste manual de vacíos:", error);
             const progressModal = document.getElementById('modalContainer');
            if(progressModal && progressModal.querySelector('h3')?.textContent.startsWith('Progreso')) {
                 progressModal.classList.add('hidden');
            }
            _showModal('Error', `No se pudo actualizar el saldo: ${escHTML(error.message || error)}`);
        }
    }

    // Exponer funciones públicas al objeto window
    window.clientesModule = {
        editCliente,
        deleteCliente,
        editSector,
        deleteSector,
        showSaldoDetalleModal,
        showEditSaldoModal,
        showClienteInfo 
    };


    // ─────────────────────────────────────────────────────────────
    // ASIGNAR RUTAS — asigna la ruta (Palo Gordo / Santa Teresa) a los
    // clientes, filtrando por sector, uno por uno o en bloque.
    // ─────────────────────────────────────────────────────────────
    let _arClientes = [];
    let _arPendientes = new Map();   // cid → ruta elegida y aún NO guardada
    let _arFiltroSector = '';
    let _arBusqueda = '';
    let _arFiltroRuta = 'todos'; // todos | sin | <nombre de ruta>

    async function showAsignarRutasView() {
        _floatingControls.classList.add('hidden');
        _arPendientes = new Map();
        await window.cargarRutasReparto();
        if (_arFiltroRuta !== 'todos' && _arFiltroRuta !== 'sin' && !window.RUTAS_REPARTO.includes(_arFiltroRuta)) _arFiltroRuta = 'todos';
        const _escR = (t) => String(t || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        _mainContent.innerHTML = `
            <div class="p-3 pt-5 w-full max-w-3xl mx-auto">
                <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                    ${window.Comun.cabeceraCard('Asignar Rutas', 'Ruta de pre-venta de cada cliente', 'arBack')}<p class="text-[11px] text-gray-500 mb-3">Asigna a cada cliente su ruta de reparto y toca <b>Guardar cambios</b>.</p>

                    ${window.esAdmin() ? `
                    <div class="border border-[#BBD2EE] bg-[#F5F8FC] rounded-lg p-3 mb-3">
                        <div class="flex items-center justify-between mb-2">
                            <span class="text-xs font-bold text-[#16305C]">Rutas de reparto</span>
                            <span class="text-[10px] text-gray-500">Solo administradores</span>
                        </div>
                        <div id="arRutasChips" class="flex flex-wrap gap-1.5 mb-3">
                            ${window.RUTAS_REPARTO.map(r => `<span class="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white border border-[#BBD2EE] text-[#16305C]">${_escR(r)}<span class="ar-cnt text-[10px] text-gray-400 font-normal" data-ruta="${_escR(r)}"></span></span>`).join('') || '<span class="text-[11px] text-gray-400">No hay rutas.</span>'}
                        </div>
                        <div class="flex gap-2">
                            <button id="arBtnCrear" class="flex-1 text-xs px-3 py-2 bg-[#16305C] text-white rounded font-bold hover:bg-[#0F2346]">+ Crear ruta</button>
                            <button id="arBtnEliminar" class="flex-1 text-xs px-3 py-2 bg-white border border-red-300 text-red-700 rounded font-bold hover:bg-red-50" ${window.RUTAS_REPARTO.length ? '' : 'disabled'}>Eliminar ruta</button>
                        </div>
                        <div id="arPanelCrear" class="hidden mt-2">
                            <div class="flex gap-2">
                                <input id="arNuevaRuta" type="text" maxlength="40" placeholder="Nombre de la ruta nueva" class="flex-1 min-w-0 text-xs border border-gray-300 rounded p-2 outline-none focus:border-[#16305C] bg-white">
                                <button id="arCrearRuta" class="text-xs px-3 py-2 bg-[#16305C] text-white rounded font-bold hover:bg-[#0F2346] shrink-0">Guardar</button>
                                <button id="arCancelarCrear" class="text-xs px-2 py-2 text-gray-500 rounded font-bold hover:bg-gray-100 shrink-0">Cancelar</button>
                            </div>
                        </div>
                    </div>` : ''}

                    <div id="arLoading" class="text-center text-gray-400 py-8 text-sm">Cargando clientes...</div>

                    <div id="arCuerpo" class="hidden">
                        <div class="grid grid-cols-2 gap-2 mb-2">
                            <select id="arSector" class="text-xs border border-blue-300 rounded p-2 bg-white outline-none">
                                <option value="">Todos los sectores</option>
                            </select>
                            <select id="arRutaFiltro" class="text-xs border border-blue-300 rounded p-2 bg-white outline-none">
                                <option value="todos">Todas las rutas</option>
                                <option value="sin">Sin ruta asignada</option>
                                ${(window.RUTAS_REPARTO || []).map(r => `<option value="${escHTML(r)}">${escHTML(r)}</option>`).join('')}
                            </select>
                        </div>

                        <div class="relative mb-2">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
                            <input id="arBuscar" type="search" autocomplete="off" value="${_escR(_arBusqueda)}" placeholder="Buscar por nombre, RIF o teléfono" title="Busca por nombre comercial, representante, sector, RIF o teléfono" class="w-full text-sm border border-gray-300 rounded-lg pl-9 pr-9 py-2.5 outline-none focus:border-[#16305C] focus:ring-1 focus:ring-[#16305C]">
                            <button id="arBuscarLimpiar" class="${_arBusqueda ? '' : 'hidden'} absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full text-gray-400 hover:bg-gray-100 hover:text-gray-700 leading-none" title="Limpiar búsqueda">×</button>
                        </div>
                        <div class="text-[11px] text-gray-500 mb-2"><span id="arContador"></span></div>

                        <div id="arLista" class="space-y-1.5 max-h-[55vh] overflow-y-auto"></div>

                        <div id="arBarraGuardar" class="sticky bottom-0 mt-3 -mx-3 sm:-mx-4 -mb-3 sm:-mb-4 px-3 sm:px-4 py-3 bg-white border-t border-gray-200 flex items-center gap-2">
                            <span id="arPendTxt" class="text-xs text-gray-500 flex-1">Sin cambios por guardar.</span>
                            <button id="arDescartar" class="text-xs px-3 py-2 bg-white border border-gray-300 text-gray-600 rounded font-bold hover:bg-gray-50 disabled:opacity-40" disabled>Descartar</button>
                            <button id="arGuardar" class="text-sm px-4 py-2 bg-[#16305C] text-white rounded font-bold hover:bg-[#0F2346] disabled:opacity-40" disabled>Guardar cambios</button>
                        </div>
                    </div>
                </div>
            </div>`;

        document.getElementById('arBack').addEventListener('click', () => {
            if (!_arPendientes.size) { window.showClientesSubMenu(); return; }
            _showModal('Cambios sin guardar', `Tiene <b>${_arPendientes.size}</b> cambio(s) de ruta sin guardar. ¿Salir y descartarlos?`,
                () => { _arPendientes = new Map(); setTimeout(() => window.showClientesSubMenu(), 50); }, 'Salir sin guardar', null, true);
        });
        document.getElementById('arGuardar').addEventListener('click', guardarCambiosRutas);
        document.getElementById('arDescartar').addEventListener('click', () => { _arPendientes = new Map(); renderArLista(); });
        // Crear ruta: el campo aparece solo después de tocar "+ Crear ruta"
        document.getElementById('arBtnCrear')?.addEventListener('click', () => {
            if (_hayPendientesRutas()) return;
            document.getElementById('arPanelCrear').classList.remove('hidden');
            document.getElementById('arNuevaRuta').focus();
        });
        document.getElementById('arCancelarCrear')?.addEventListener('click', () => {
            document.getElementById('arNuevaRuta').value = '';
            document.getElementById('arPanelCrear').classList.add('hidden');
        });
        document.getElementById('arCrearRuta')?.addEventListener('click', crearRutaReparto);
        document.getElementById('arNuevaRuta')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') crearRutaReparto(); });
        document.getElementById('arBtnEliminar')?.addEventListener('click', elegirRutaAEliminar);
        // Buscador
        const _inpB = document.getElementById('arBuscar');
        _inpB.addEventListener('input', () => {
            _arBusqueda = _inpB.value;
            document.getElementById('arBuscarLimpiar').classList.toggle('hidden', !_arBusqueda);
            renderArLista();
        });
        document.getElementById('arBuscarLimpiar').addEventListener('click', () => {
            _arBusqueda = ''; _inpB.value = '';
            document.getElementById('arBuscarLimpiar').classList.add('hidden');
            renderArLista(); _inpB.focus();
        });

        try {
            const snap = await _getDocs(_collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/clientes`));
            _arClientes = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        } catch (e) {
            console.error('Error cargando clientes para rutas:', e);
            { const _l = document.getElementById('arLoading'); if (_l) _l.innerHTML = '<span class="text-red-500">Error al cargar.</span>'; }
            return;
        }

        { const _l = document.getElementById('arLoading'); if (!_l) return; _l.classList.add('hidden'); }
        document.getElementById('arCuerpo').classList.remove('hidden');

        // Poblar sectores
        const sectores = [...new Set(_arClientes.map(c => c.sector).filter(Boolean))].sort();
        const selSec = document.getElementById('arSector');
        selSec.innerHTML = '<option value="">Todos los sectores</option>' + sectores.map(s => `<option value="${escHTML(s)}">${escHTML(s)}</option>`).join('');
        selSec.addEventListener('change', (e) => { _arFiltroSector = e.target.value; renderArLista(); });
        document.getElementById('arRutaFiltro').addEventListener('change', (e) => { _arFiltroRuta = e.target.value; renderArLista(); });


        renderArLista();
    }

    // ── Crear / eliminar rutas (solo administradores) ──
    // La lista se guarda en config/rutas_reparto (solo el administrador escribe en config).
    async function _leerRutasServidor() {
        const s = await _getDoc(RUTAS_DOC());
        return (s.exists() && Array.isArray(s.data().lista)) ? s.data().lista.slice() : window.RUTAS_REPARTO.slice();
    }
    async function _guardarRutas(lista) {
        await _setDoc(RUTAS_DOC(), { lista, actualizado: new Date().toISOString(), actualizadoPor: _userId });
        _fijarRutas(lista);
    }

    function _hayPendientesRutas() {
        if (!_arPendientes.size) return false;
        _showModal('Cambios sin guardar', 'Primero guarde o descarte los cambios de ruta de los clientes.');
        return true;
    }

    async function crearRutaReparto() {
        if (!window.esAdmin() || _hayPendientesRutas()) return;
        const inp = document.getElementById('arNuevaRuta');
        const nombre = (inp?.value || '').replace(/\s+/g, ' ').trim();
        if (!nombre) { _showModal('Falta el nombre', 'Escriba el nombre de la ruta nueva.'); return; }
        if (/[<>"'\/]/.test(nombre)) { _showModal('Nombre no válido', 'El nombre no puede tener los signos &lt; &gt; " \' ni /.'); return; }
        if (!navigator.onLine || localStorage.getItem('manualOfflineMode') === 'true') { _showModal('Sin conexión', 'Para crear una ruta se necesita conexión.'); return; }
        try {
            const lista = await _leerRutasServidor();
            const existe = lista.find(r => r.toLowerCase() === nombre.toLowerCase());
            if (existe) { _showModal('Ya existe', `La ruta <b>${escHTML(existe.replace(/[&<>]/g, ''))}</b> ya existe.`); return; }
            lista.push(nombre);
            await _guardarRutas(lista);
            showAsignarRutasView();
            setTimeout(() => _showModal('Ruta creada', `Se creó la ruta <b>${escHTML(nombre.replace(/[&<>]/g, ''))}</b>. Ya se puede asignar a clientes y vendedores.`), 300);
        } catch (e) {
            console.error('Error creando ruta:', e);
            _showModal('Error', 'No se pudo crear la ruta.');
        }
    }

    // "Eliminar ruta": se elige la ruta en una lista (con cuántos clientes la tienen)
    function elegirRutaAEliminar() {
        if (!window.esAdmin() || _hayPendientesRutas()) return;
        const esc = (t) => String(t || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const filas = (window.RUTAS_REPARTO || []).map(r => {
            const n = _arClientes.filter(c => c.ruta === r).length;
            return `<button class="ar-elegir w-full flex items-center justify-between text-left px-3 py-2.5 border rounded-lg ${n ? 'border-gray-200 text-gray-500' : 'border-red-200 hover:bg-red-50 text-gray-800'}" data-ruta="${esc(r)}">
                        <span class="font-semibold text-sm">${esc(r)}</span>
                        <span class="text-xs ${n ? 'text-gray-400' : 'text-red-600 font-bold'}">${n ? `${n} cliente(s)` : 'Sin clientes'}</span>
                    </button>`;
        }).join('');
        _showModal('Eliminar ruta', `
            <p class="text-sm text-left text-gray-600 mb-3">Elija la ruta que desea eliminar. Solo se puede eliminar si ningún cliente ni vendedor la tiene asignada.</p>
            <div class="space-y-2 max-h-[50vh] overflow-y-auto">${filas || '<p class="text-sm text-gray-400">No hay rutas.</p>'}</div>
        `, null, 'Cancelar');
        document.querySelectorAll('.ar-elegir').forEach(b => b.addEventListener('click', () => {
            document.getElementById('modalContainer')?.classList.add('hidden');
            setTimeout(() => eliminarRutaReparto(b.dataset.ruta), 50);
        }));
    }

    async function eliminarRutaReparto(nombre) {
        if (!window.esAdmin() || !nombre || _hayPendientesRutas()) return;
        if (!navigator.onLine || localStorage.getItem('manualOfflineMode') === 'true') { _showModal('Sin conexión', 'Para eliminar una ruta se necesita conexión (hay que revisar en el servidor que nadie la tenga asignada).'); return; }
        const nom = nombre.replace(/[&<>]/g, '');
        try {
            // Se revisa en el servidor (no en la lista de pantalla) quién tiene la ruta
            const [cliSnap, usrSnap] = await Promise.all([
                _getDocs(_query(_collection(_db, CLIENTES_COLLECTION_PATH), _where('ruta', '==', nombre))),
                _getDocs(_query(_collection(_db, 'users'), _where('zonaPreventa', '==', nombre)))
            ]);
            if (!cliSnap.empty || !usrSnap.empty) {
                const ejemplos = cliSnap.docs.slice(0, 5).map(d => `• ${escHTML((d.data().nombreComercial || '(sin nombre)').replace(/[&<>]/g, ''))}`).join('<br>');
                const vend = usrSnap.docs.map(d => { const u = d.data(); return `• ${escHTML(([u.nombre, u.apellido].filter(Boolean).join(' ') || u.email || d.id).replace(/[&<>]/g, ''))}`; }).join('<br>');
                _showModal('No se puede eliminar', `La ruta <b>${escHTML(nom)}</b> está asignada a:<br><br>
                    ${!cliSnap.empty ? `<b>${cliSnap.size} cliente(s)</b>${ejemplos ? '<br>' + ejemplos + (cliSnap.size > 5 ? '<br>…' : '') : ''}<br><br>` : ''}
                    ${!usrSnap.empty ? `<b>${usrSnap.size} vendedor(es)/despachador(es)</b><br>${vend}<br><br>` : ''}
                    Cámbieles la ruta primero (clientes aquí mismo con el filtro de ruta; vendedores en Gestión de Usuarios) y vuelva a intentar.`);
                return;
            }
            _showModal('Eliminar ruta', `¿Eliminar la ruta <b>${escHTML(nom)}</b>? Ningún cliente ni vendedor la tiene asignada.`, async () => {
                try {
                    const lista = (await _leerRutasServidor()).filter(r => r !== nombre);
                    await _guardarRutas(lista);
                    if (_arFiltroRuta === nombre) _arFiltroRuta = 'todos';
                    showAsignarRutasView();
                } catch (e) {
                    console.error('Error eliminando ruta:', e);
                    setTimeout(() => _showModal('Error', 'No se pudo eliminar la ruta.'), 300);
                }
            }, 'Sí, eliminar', null, true);
        } catch (e) {
            console.error('Error revisando la ruta:', e);
            _showModal('Error', 'No se pudo revisar si la ruta está en uso.');
        }
    }

    const _arNorm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    function arClientesFiltrados() {
        let lista = _arClientes.slice();
        // Búsqueda: todas las palabras deben aparecer (sin importar acentos ni mayúsculas)
        // (se ignoran guiones y puntos: "J-40123", "0414-555" o "4.012" también encuentran)
        const palabras = _arNorm(_arBusqueda).replace(/[-.]/g, '').split(/\s+/).filter(Boolean);
        if (palabras.length) {
            lista = lista.filter(c => {
                const tel = String(c.telefono || '').replace(/\D/g, '');
                const txt = _arNorm([c.nombreComercial, c.nombrePersonal, c.sector, c.ruta, c.tipoDocumento, c.numeroDocumento, `${c.tipoDocumento || ''}${c.numeroDocumento || ''}`, c.telefono].join(' ')).replace(/[-.]/g, '');
                return palabras.every(p => txt.includes(p) || (/^\d{3,}$/.test(p) && tel.includes(p)));
            });
        }
        if (_arFiltroSector) lista = lista.filter(c => c.sector === _arFiltroSector);
        if (_arFiltroRuta === 'sin') lista = lista.filter(c => !c.ruta);
        else if (_arFiltroRuta !== 'todos') lista = lista.filter(c => c.ruta === _arFiltroRuta);
        lista.sort((a, b) => (a.nombreComercial || '').localeCompare(b.nombreComercial || ''));
        return lista;
    }

    function renderArLista() {
        const cont = document.getElementById('arLista');
        if (!cont) return;
        document.querySelectorAll('.ar-cnt').forEach(el => {
            const n = _arClientes.filter(c => c.ruta === el.dataset.ruta).length;
            el.textContent = `(${n})`;
        });
        const lista = arClientesFiltrados();
        document.getElementById('arContador').textContent = `${lista.length} de ${_arClientes.length} cliente(s)`;
        _pintarBarraGuardar();
        if (!lista.length) { cont.innerHTML = `<p class="text-center text-gray-400 py-6 text-sm">${_arBusqueda.trim() ? 'Ningún cliente coincide con la búsqueda.' : 'No hay clientes con este filtro.'}</p>`; return; }

        cont.innerHTML = lista.map(c => {
            const pend = _arPendientes.has(c.id);
            const val = pend ? _arPendientes.get(c.id) : (c.ruta || '');
            return `
            <div class="ar-fila border ${pend ? 'border-amber-400 bg-amber-50' : 'border-gray-200'} rounded-lg p-2 flex items-center justify-between gap-2" data-fila="${escHTML(c.id)}">
                <div class="min-w-0">
                    <div class="text-xs font-bold text-gray-800 truncate">${escHTML(c.nombreComercial || '(sin nombre)')}</div>
                    <div class="text-[10px] text-gray-400 truncate">${escHTML(c.sector || 'Sin sector')}${c.nombrePersonal ? escHTML(' · ' + c.nombrePersonal) : ''}</div>
                    <div class="ar-antes text-[10px] font-semibold text-amber-700 ${pend ? '' : 'hidden'}">Sin guardar · antes: ${escHTML(c.ruta || 'sin ruta')}</div>
                </div>
                <select data-cid="${escHTML(c.id)}" class="ar-sel text-xs border ${pend ? 'border-amber-500' : (val ? 'border-blue-300' : 'border-gray-300')} rounded p-1.5 bg-white outline-none shrink-0">
                    <option value="">— Sin ruta —</option>
                    ${(window.RUTAS_REPARTO || []).map(r => `<option value="${escHTML(r)}" ${val === r ? 'selected' : ''}>${escHTML(r)}</option>`).join('')}
                </select>
            </div>`;
        }).join('');

        // Elegir una ruta NO guarda: queda pendiente hasta "Guardar cambios"
        cont.querySelectorAll('.ar-sel').forEach(sel =>
            sel.addEventListener('change', () => {
                const c = _arClientes.find(x => x.id === sel.dataset.cid);
                if (!c) return;
                if (sel.value === (c.ruta || '')) _arPendientes.delete(c.id); else _arPendientes.set(c.id, sel.value);
                const pend = _arPendientes.has(c.id);
                const fila = sel.closest('.ar-fila');
                fila.classList.toggle('border-amber-400', pend); fila.classList.toggle('bg-amber-50', pend); fila.classList.toggle('border-gray-200', !pend);
                fila.querySelector('.ar-antes').classList.toggle('hidden', !pend);
                sel.classList.toggle('border-amber-500', pend);
                _pintarBarraGuardar();
            }));
    }

    function _pintarBarraGuardar() {
        const n = _arPendientes.size;
        const txt = document.getElementById('arPendTxt');
        if (!txt) return;
        txt.innerHTML = n ? `<b class="text-amber-700">${n} cambio(s) sin guardar</b>` : 'Sin cambios por guardar.';
        document.getElementById('arGuardar').disabled = !n;
        document.getElementById('arDescartar').disabled = !n;
    }

    async function guardarCambiosRutas() {
        const cambios = [..._arPendientes.entries()];
        if (!cambios.length) return;
        const porRuta = {};
        cambios.forEach(([, r]) => { const k = r || '(quitar ruta)'; porRuta[k] = (porRuta[k] || 0) + 1; });
        const resumen = Object.entries(porRuta).map(([r, n]) => `• ${escHTML(r)}: <b>${escHTML(n)}</b> cliente(s)`).join('<br>');
        _showModal('Guardar cambios', `Se cambiará la ruta de <b>${cambios.length}</b> cliente(s):<br><br>${resumen}<br><br>¿Confirmar?`, async () => {
            const btn = document.getElementById('arGuardar');
            if (btn) { btn.disabled = true; btn.textContent = 'Guardando...'; }
            const sinRed = !navigator.onLine || localStorage.getItem('manualOfflineMode') === 'true';
            let ok = 0;
            try {
                for (let i = 0; i < cambios.length; i += 400) {
                    const trozo = cambios.slice(i, i + 400);
                    const batch = _writeBatch(_db);
                    trozo.forEach(([cid, ruta]) => batch.set(_doc(_db, CLIENTES_COLLECTION_PATH, cid), { ruta }, { merge: true }));
                    const p = batch.commit();
                    if (sinRed) p.catch(e => console.warn('Rutas: pendiente de sincronizar.', e)); else await p;
                    trozo.forEach(([cid, ruta]) => { const c = _arClientes.find(x => x.id === cid); if (c) c.ruta = ruta; _arPendientes.delete(cid); ok++; });
                }
                if (btn) btn.textContent = 'Guardar cambios';
                renderArLista();
                setTimeout(() => _showModal('Cambios guardados', `Se guardó la ruta de <b>${ok}</b> cliente(s).${sinRed ? '<br><br>Está sin conexión: se enviarán al servidor cuando vuelva la señal.' : ''}`), 300);
            } catch (e) {
                console.error('Error guardando rutas:', e);
                if (btn) btn.textContent = 'Guardar cambios';
                renderArLista();
                setTimeout(() => _showModal('Error', `No se pudieron guardar todos los cambios (${ok} de ${cambios.length} guardados). Los que faltan siguen marcados en amarillo: intente de nuevo.`), 300);
            }
        }, 'Sí, guardar', null, true);
    }

    // ═══════════════════════════════════════════════════════════════════════
    // VALIDACIÓN DE DATOS DEL CLIENTE (compartida por Venta Directa y Pre-Venta)
    // Criterio definido: se considera INCOMPLETO si le falta alguno de:
    //   documento (tipo + número), nombre comercial, nombre del representante,
    //   teléfono, coordenadas, correo electrónico, o si NO tiene al menos
    //   un archivo en "Documentos" Y al menos uno en "Imágenes".
    //   (La categoría "adc" —equipos de la compañía— se ignora a propósito.)
    // ═══════════════════════════════════════════════════════════════════════
    const _cacheArchivosCliente = {};   // clienteId -> {doc:bool, img:bool}
    const _clientesYaAvisados = new Set(); // evita repetir el aviso en la sesión

    function _coordsValidas(coord) {
        if (!coord) return false;
        const partes = coord.toString().split(',');
        if (partes.length !== 2) return false;
        const lat = parseFloat(partes[0]), lon = parseFloat(partes[1]);
        return !isNaN(lat) && !isNaN(lon) && lat !== 0 && lon !== 0;
    }

    // Revisa solo los campos del registro (sin tocar la red)
    window.evaluarDatosCliente = function(cliente) {
        const faltantes = [];
        if (!cliente) return faltantes;
        if (!cliente.tipoDocumento || !cliente.numeroDocumento) faltantes.push('Documento (V/J/E-Número)');
        if (!(cliente.nombreComercial || '').trim())  faltantes.push('Razón Social / Comercio');
        if (!(cliente.nombrePersonal || '').trim())   faltantes.push('Nombre del Representante');
        if (!(cliente.telefono || '').trim())         faltantes.push('Teléfono');
        if (!_coordsValidas(cliente.coordenadas))     faltantes.push('Coordenadas');
        const correo = (cliente.correo || '').trim();
        if (!correo || correo.indexOf('@') === -1)    faltantes.push('Correo Electrónico');
        return faltantes;
    };

    // Consulta si el cliente tiene documentos e imágenes cargados (1 lectura, con caché)
    window.verificarArchivosCliente = async function(clienteId) {
        if (!clienteId) return { doc: false, img: false };
        if (_cacheArchivosCliente[clienteId]) return _cacheArchivosCliente[clienteId];
        const res = { doc: false, img: false };
        try {
            const q = _query(
                _collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/archivos_clientes`),
                _where('clienteId', '==', clienteId)
            );
            const snap = await _getDocs(q);
            snap.forEach(d => {
                const cat = d.data().categoria;
                if (cat === 'documentos') res.doc = true;
                if (cat === 'imagenes')   res.img = true;
            });
            _cacheArchivosCliente[clienteId] = res;
        } catch (e) {
            console.warn('No se pudo verificar archivos del cliente:', e);
            return { doc: true, img: true }; // ante fallo de red, no molestar
        }
        return res;
    };

    // Permite refrescar la caché si el usuario acaba de subir un archivo

    // Orquestador: evalúa y (si aplica) muestra el aviso. NO bloquea la operación.
    // Devuelve la lista de faltantes.
    window.chequearClienteIncompleto = async function(cliente, contexto) {
        try {
            if (!cliente || !cliente.id) return [];
            const faltantes = window.evaluarDatosCliente(cliente);
            const arch = await window.verificarArchivosCliente(cliente.id);
            if (!arch.doc) faltantes.push('Sin documento cargado (Archivos)');
            if (!arch.img) faltantes.push('Sin imagen cargada (Archivos)');
            if (!faltantes.length) return [];
            if (_clientesYaAvisados.has(cliente.id)) return faltantes; // ya se avisó
            _clientesYaAvisados.add(cliente.id);

            if (window.notificarDatosIncompletos) {
                window.notificarDatosIncompletos(cliente.nombreComercial || 'Cliente', faltantes);
            }
            const lista = faltantes.map(x => `<li class="flex items-start gap-2 py-0.5"><span class="text-amber-500 mt-0.5">•</span><span>${escHTML(x)}</span></li>`).join('');
            const msg = `
                <div class="text-left">
                    <p class="text-sm text-gray-700 mb-2">El cliente <strong>${escHTML(cliente.nombreComercial || '')}</strong> tiene datos pendientes por completar:</p>
                    <ul class="text-sm text-gray-800 bg-amber-50 border border-amber-200 rounded p-3 mb-2">${lista}</ul>
                    <p class="text-xs text-gray-500">Puedes continuar con la operación. Completa la información en el módulo <strong>Clientes</strong> (y en <strong>Archivos</strong> los documentos e imágenes).</p>
                </div>`;
            if (_showModal) _showModal('⚠️ Datos incompletos del cliente', msg);
            return faltantes;
        } catch (e) {
            console.warn('Chequeo de cliente incompleto falló:', e);
            return [];
        }
    };


})();
