/* Protección de textos: respaldo por si en este equipo quedó una versión anterior de comun.js (ver comun.js, SEGURIDAD). */
if (!window.escHTML) { window.escHTML = t => String(t == null ? '' : t).replace(/&(?!(?:amp|lt|gt|quot|nbsp|#39);)|[<>"']/g, c => `&#${c.charCodeAt(0)};`); window.escURL = u => /^(https?:|blob:|data:image\/(?!svg)|[^:]*$)/i.test(String(u || '').trim()) ? window.escHTML(u) : '#'; window.escJS = t => String(t == null ? '' : t).replace(/[\\'"\r\n]/g, c => '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`); }
// --- Lógica del módulo de Gestión de Obsequios ---

(function() {
    // Variables locales del módulo
    let _db, _userId, _userRole, _appId, _mainContent, _floatingControls, _activeListeners;
    let _showMainMenu, _showModal;
    let _collection, _onSnapshot, _doc, _getDoc, _addDoc, _setDoc, _getDocs, _writeBatch, _runTransaction, _query, _where, _orderBy, _limit, _deleteDoc;

    // Estado específico del módulo
    let _clientesCache = [];
    let _inventarioCache = []; 
    let _usersCache = []; // Caché de vendedores para el panel Admin
    let _obsequioConfig = { productoIds: [], productos: [] }; 
    let _obsequioActual = { cliente: null, producto: null, cantidadEntregada: 0, vaciosRecibidos: 0, observacion: '' };
    let _lastObsequiosSearch = []; 

    const TIPOS_VACIO = window.TIPOS_VACIO_GLOBAL || ["1/4 - 1/3", "ret 350 ml", "ret 1.25 Lts"];
    
    const PUBLIC_DATA_ID = window.AppConfig.PUBLIC_DATA_ID;
    let OBSEQUIO_CONFIG_PATH;
    let CLIENTES_PUBLIC_PATH;

    window.initObsequios = function(dependencies) {
        _db = dependencies.db;
        _userId = dependencies.userId;
        _userRole = dependencies.userRole;
        _appId = dependencies.appId; 
        _mainContent = dependencies.mainContent;
        _floatingControls = dependencies.floatingControls;
        _showMainMenu = dependencies.showMainMenu;
        _showModal = dependencies.showModal;
        _activeListeners = dependencies.activeListeners;
        _collection = dependencies.collection;
        _onSnapshot = dependencies.onSnapshot;
        _doc = dependencies.doc;
        _getDoc = dependencies.getDoc;
        _addDoc = dependencies.addDoc;
        _setDoc = dependencies.setDoc;
        _getDocs = dependencies.getDocs;
        _writeBatch = dependencies.writeBatch; 
        _runTransaction = dependencies.runTransaction;
        _query = dependencies.query;
        _where = dependencies.where;
        _orderBy = dependencies.orderBy;
        _limit = dependencies.limit;
        _deleteDoc = dependencies.deleteDoc;

        OBSEQUIO_CONFIG_PATH = `artifacts/${PUBLIC_DATA_ID}/public/data/config/obsequio`;
        CLIENTES_PUBLIC_PATH = `artifacts/${PUBLIC_DATA_ID}/public/data/clientes`;
        
        console.log("Módulo Obsequios inicializado. Public ID:", PUBLIC_DATA_ID);
    };

    window.showGestionObsequiosView = function() {
        if (_floatingControls) _floatingControls.classList.add('hidden');
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto max-w-lg">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden text-center">
                        ${window.Comun.cabeceraCard('Obsequios', 'Generar y consultar obsequios entregados', 'backToMenuBtn')}<div class="space-y-4">
                            ${window.Comun.tarjetaMenu('generarObsequioBtn', 'Generar Obsequio', 'Registrar un obsequio entregado a un cliente.')}
                            ${window.Comun.tarjetaMenu('registroObsequiosBtn', 'Registro de Obsequios', 'Consultar el historial de obsequios por vendedor y fecha.')}
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.getElementById('generarObsequioBtn').onclick = showGenerarObsequioView;
        document.getElementById('registroObsequiosBtn').onclick = showRegistroObsequiosView;
        document.getElementById('backToMenuBtn').onclick = _showMainMenu;
    };

    async function showGenerarObsequioView() {
        _mainContent.innerHTML = `
            <div class="p-4 pt-8">
                <div class="container mx-auto max-w-lg bg-white p-8 rounded-xl shadow-lg overflow-hidden">
                    ${window.Comun.cabeceraCard('Generar Obsequio', 'Registrar un obsequio para un cliente', 'obsGenVolver')}
                    <div id="obs-form-loader" class="text-center p-8 font-medium text-gray-500 animate-pulse">Sincronizando Catálogo y Clientes...</div>
                    <div id="obs-form-content" class="hidden space-y-4">
                        <div>
                            <label class="block text-sm font-bold text-gray-700 mb-1">Producto a obsequiar:</label>
                            <select id="obsProdSelect" class="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-cyan-500 outline-none shadow-sm font-medium bg-white">
                                <option value="">-- Seleccione el producto --</option>
                            </select>
                        </div>
                        <div class="relative" id="cliSearchContainer">
                            <label class="block text-sm font-bold text-gray-700 mb-1">Buscar Cliente:</label>
                            <input type="text" id="cliSearch" placeholder="Escriba el nombre comercial..." class="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-cyan-500 outline-none shadow-sm">
                            <div id="cliDrop" class="w-full bg-white border border-gray-200 rounded-lg shadow-lg mt-1 hidden max-h-64 overflow-y-auto"></div>
                        </div>
                        <div id="cliSel" class="hidden p-4 bg-cyan-50 border border-cyan-200 rounded-lg flex justify-between items-center shadow-sm">
                            <span id="cliName" class="font-black text-cyan-900 text-lg"></span>
                            <button onclick="window.resetClientSelection()" class="text-xs font-bold text-cyan-600 hover:text-cyan-800 uppercase tracking-wider bg-white px-2 py-1 rounded border border-cyan-200">Cambiar</button>
                        </div>
                        <form id="formObs" class="hidden space-y-4 border-t pt-6 mt-2">
                            <div class="bg-gray-50 p-4 rounded-lg text-center border border-gray-200 shadow-inner">
                                <p class="text-xs text-gray-500 font-bold tracking-widest uppercase mb-1">PRODUCTO SELECCIONADO</p>
                                <p id="prodName" class="font-black text-gray-800 text-lg leading-tight"></p>
                                <p class="text-sm text-gray-600 mt-2 bg-blue-100 inline-block px-3 py-1 rounded-full font-medium">Stock Disponible: <span id="prodStock" class="font-bold text-blue-800"></span></p>
                            </div>
                            <div class="grid grid-cols-2 gap-4">
                                <div>
                                    <label class="block text-sm font-bold text-gray-700 mb-1">Cajas a Entregar:</label>
                                    <input type="number" id="cantEnt" min="1" class="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-cyan-500 outline-none font-bold text-center text-xl text-cyan-700 shadow-sm" placeholder="0" required>
                                </div>
                                <div>
                                    <label class="block text-sm font-bold text-gray-700 mb-1">Vacíos Recibidos:</label>
                                    <input type="number" id="vacRec" min="0" value="0" class="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-cyan-500 outline-none font-bold text-center text-xl shadow-sm">
                                    <p id="vacTipo" class="text-[10px] text-gray-500 mt-1 text-center font-semibold uppercase"></p>
                                </div>
                            </div>
                            <div>
                                <label class="block text-sm font-bold text-gray-700 mb-1">Observación (Opcional):</label>
                                <textarea id="obsText" placeholder="Motivo del obsequio..." class="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-cyan-500 outline-none text-sm shadow-sm"></textarea>
                            </div>
                            <button type="submit" class="w-full py-4 mt-4 bg-gradient-to-r from-cyan-500 to-blue-600 text-white rounded-lg font-black shadow-lg hover:from-cyan-600 hover:to-blue-700 transition-all text-lg transform hover:scale-[1.02]">Confirmar Entrega</button>
                        </form>
                    </div>
                </div>
            </div>
        `;
        document.getElementById('obsGenVolver')?.addEventListener('click', () => window.showGestionObsequiosView());

        await Promise.all([_loadClientes(), _loadInventarioHibrido(), _loadObsequioProduct()]);

        const loader = document.getElementById('obs-form-loader');
        const content = document.getElementById('obs-form-content');

        if (_obsequioConfig.productos && _obsequioConfig.productos.length) {
            loader.classList.add('hidden');
            content.classList.remove('hidden');
            setupObsequioUI();
        } else {
            loader.innerHTML = `
                <div class="text-red-500 font-bold mb-2">Error: El Producto de Obsequio no ha sido configurado.</div>
                <p class="text-sm text-gray-600">Por favor, pida a un Administrador que defina el producto de obsequio en las configuraciones.</p>
            `;
            loader.classList.remove('animate-pulse');
        }
    }

    async function _loadObsequioProduct() {
        try {
            const snap = await _getDoc(_doc(_db, OBSEQUIO_CONFIG_PATH));
            if (snap.exists()) {
                const data = snap.data();
                // Compat: acepta el nuevo 'productoIds' (array) o el viejo 'productoId' (único)
                const ids = Array.isArray(data.productoIds) ? data.productoIds : (data.productoId ? [data.productoId] : []);
                _obsequioConfig.productoIds = ids;
                _obsequioConfig.productos = ids.map(id => _inventarioCache.find(p => p.id === id)).filter(Boolean);
            }
        } catch (e) {
            console.warn("Error cargando config obsequio:", e);
        }
    }

    async function _loadInventarioHibrido() {
        try {
            const masterSnap = (window.getCatalogoSnapshot ? await window.getCatalogoSnapshot() : await _getDocs(_collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`)));
            const masterMap = {};
            masterSnap.docs.forEach(d => masterMap[d.id] = { id: d.id, ...d.data() });

            const stockSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${_userId}/inventario`));
            const stockMap = {};
            stockSnap.docs.forEach(d => stockMap[d.id] = { id: d.id, ...d.data() });

            _inventarioCache = [];
            const allIds = new Set([...Object.keys(masterMap), ...Object.keys(stockMap)]);
            
            allIds.forEach(id => {
                const master = masterMap[id];
                const stock = stockMap[id];
                
                if (master) {
                    _inventarioCache.push({
                        ...master,
                        cantidadUnidades: stock ? (stock.cantidadUnidades || 0) : 0,
                        id: id
                    });
                } else if (stock) {
                    _inventarioCache.push({ ...stock, id: id });
                }
            });
        } catch (e) {
            console.error("Error carga híbrida obsequios:", e);
        }
    }

    async function _loadClientes() {
        try {
            const snap = await (window.getClientesSnapshot ? window.getClientesSnapshot() : _getDocs(_collection(_db, CLIENTES_PUBLIC_PATH)));
            _clientesCache = snap.docs.map(d => ({id: d.id, ...d.data()}));
        } catch (e) { console.error("Error cargando clientes:", e); }
    }

    function setupObsequioUI() {
        const sel = document.getElementById('obsProdSelect');
        const productos = _obsequioConfig.productos || [];
        sel.innerHTML = '<option value="">-- Seleccione el producto --</option>' +
            productos.map(p => `<option value="${escHTML(p.id)}">${p.marca ? escHTML(p.marca + ' - ') : ''}${escHTML(p.presentacion)}</option>`).join('');

        const actualizarInfoProducto = () => {
            const p = _obsequioActual.producto;
            const nEl = document.getElementById('prodName'), sEl = document.getElementById('prodStock'), tEl = document.getElementById('vacTipo');
            if (!p) { if (nEl) nEl.textContent = '—'; if (sEl) sEl.textContent = '—'; if (tEl) tEl.textContent = ''; return; }
            if (nEl) nEl.textContent = p.presentacion;
            const uCaja = p.unidadesPorCaja || 1;
            if (sEl) sEl.textContent = `${Math.floor((p.cantidadUnidades || 0) / uCaja)} Cajas`;
            if (tEl) tEl.textContent = p.tipoVacio ? `Tipo: ${p.tipoVacio}` : '';
        };
        sel.onchange = () => {
            _obsequioActual.producto = productos.find(p => p.id === sel.value) || null;
            actualizarInfoProducto();
        };
        // Si hay un solo producto configurado, se preselecciona
        if (productos.length === 1) { sel.value = productos[0].id; _obsequioActual.producto = productos[0]; }
        actualizarInfoProducto();

        const input = document.getElementById('cliSearch');
        const drop = document.getElementById('cliDrop');

        input.oninput = () => {
            const term = input.value.toUpperCase();
            const list = _clientesCache.filter(c => (c.nombreComercial||'').toUpperCase().includes(term) || (c.nombrePersonal||'').toUpperCase().includes(term)).slice(0, 5);
            drop.innerHTML = list.map(c => `<div class="p-3 border-b hover:bg-cyan-50 cursor-pointer text-sm font-medium text-gray-800 transition" onclick="window.selectClientObs('${escJS(c.id)}')">${escHTML(c.nombreComercial)}</div>`).join('');
            drop.classList.toggle('hidden', list.length === 0);
        };

        window.selectClientObs = (id) => {
            const c = _clientesCache.find(x => x.id === id);
            _obsequioActual.cliente = c;
            document.getElementById('cliSearchContainer').classList.add('hidden');
            document.getElementById('cliSel').classList.remove('hidden');
            document.getElementById('cliName').textContent = c.nombreComercial;
            document.getElementById('formObs').classList.remove('hidden');
            drop.classList.add('hidden');
        };

        window.resetClientSelection = () => {
            document.getElementById('cliSearchContainer').classList.remove('hidden');
            document.getElementById('cliSel').classList.add('hidden');
            document.getElementById('formObs').classList.add('hidden');
            document.getElementById('cliSearch').value = '';
            _obsequioActual.cliente = null;
        };

        document.getElementById('formObs').onsubmit = handleRegistrarObsequio;
    }

    async function handleRegistrarObsequio(e) {
        e.preventDefault();
        const cjs = parseInt(document.getElementById('cantEnt').value);
        const vRec = parseInt(document.getElementById('vacRec').value) || 0;
        const p = _obsequioActual.producto;

        if (!p) { _showModal('Error', 'Selecciona el producto a obsequiar.'); return; }
        if (isNaN(cjs) || cjs <= 0) {
            _showModal('Error', 'Debe ingresar una cantidad válida de cajas a entregar.');
            return;
        }

        const currentStockEnCajas = Math.floor((p.cantidadUnidades || 0) / (p.unidadesPorCaja || 1));
        if (cjs > currentStockEnCajas) {
            _showModal('Error', `Stock Insuficiente. Solo dispone de ${currentStockEnCajas} cajas de este producto en el inventario.`);
            return;
        }

        _showModal('Confirmar Entrega', `¿Está seguro de entregar <b>${cjs} Cajas</b> como obsequio a <br><br><span class="text-blue-600 font-bold">${escHTML(_obsequioActual.cliente.nombreComercial)}</span>?`, async () => {
            _showModal('Progreso', 'Registrando transacción de obsequio...', null, '', null, false);
            try {
                const regRef = _doc(_collection(_db, `artifacts/${_appId}/users/${_userId}/obsequios_entregados`));
                const invRef = _doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, p.id);
                const cliRef = _doc(_db, CLIENTES_PUBLIC_PATH, _obsequioActual.cliente.id);

                const regData = {
                    fecha: new Date(),
                    clienteId: _obsequioActual.cliente.id,
                    clienteNombre: _obsequioActual.cliente.nombreComercial,
                    productoId: p.id,
                    productoNombre: p.presentacion,
                    cantidadCajas: cjs,
                    vaciosRecibidos: vRec,
                    tipoVacio: p.tipoVacio || null,
                    unidadesPorCaja: p.unidadesPorCaja || 1, 
                    observacion: document.getElementById('obsText').value,
                    userId: _userId
                };

                await _runTransaction(_db, async (t) => {
                    const cDoc = await t.get(cliRef);
                    const iDoc = await t.get(invRef);
                    
                    const currentStock = iDoc.exists() ? (iDoc.data().cantidadUnidades || 0) : 0;
                    const unidadesARestar = cjs * (p.unidadesPorCaja || 1);
                    const newStock = currentStock - unidadesARestar;

                    if (newStock < 0) {
                        throw new Error("Transacción fallida: Stock insuficiente al momento de escribir en la base de datos.");
                    }
                    
                    const sv = cDoc.exists() ? (cDoc.data().saldoVacios || {}) : {};
                    if(p.tipoVacio) {
                        sv[p.tipoVacio] = (sv[p.tipoVacio] || 0) + cjs - vRec;
                        t.update(cliRef, { saldoVacios: sv });
                    }
                    
                    // Productos con modelos: descontar también por modelo (antes solo se
                    // bajaba el total y la suma de modelos quedaba mayor que el stock).
                    // Se toma de los modelos con más existencia y se guarda el reparto
                    // en el registro para devolverlo exacto si se elimina.
                    const invUpd = { cantidadUnidades: newStock };
                    const iData = iDoc.exists() ? iDoc.data() : {};
                    const ms = iData.modelosStock || {};
                    if ((p.manejaModelos || iData.manejaModelos) && Object.keys(ms).length) {
                        const nuevoMs = { ...ms };
                        const dist = {};
                        let falta = unidadesARestar;
                        Object.keys(nuevoMs).sort((a, b) => (nuevoMs[b] || 0) - (nuevoMs[a] || 0)).forEach(m => {
                            if (falta <= 0) return;
                            const toma = Math.min(falta, Math.max(0, nuevoMs[m] || 0));
                            if (toma > 0) { nuevoMs[m] -= toma; dist[m] = toma; falta -= toma; }
                        });
                        invUpd.modelosStock = nuevoMs;
                        regData.modelosDistribucion = dist;
                    }
                    t.set(invRef, invUpd, { merge: true });
                    t.set(regRef, regData);
                });

                _showSharingOptionsObsequio(regData, p, window.showGestionObsequiosView);
            } catch (err) { 
                _showModal('Error', escHTML(err.message)); 
            }
        }, 'Sí, Entregar Obsequio', null, true);
    }
    
    function _showSharingOptionsObsequio(reg, prod, callback) {
        const html = `
            <div class="text-center space-y-4">
                <p class="font-medium text-gray-700">Entrega de obsequio registrada exitosamente.<br>¿Cómo desea enviar el comprobante?</p>
                <button id="btnImg" class="w-full py-3 bg-green-600 text-white font-bold rounded-lg shadow hover:bg-green-700 transition">Compartir Imagen (WhatsApp)</button>
                <button id="btnTxt" class="w-full py-3 bg-[#16305C] text-white font-bold rounded-lg shadow hover:bg-[#0F2346] transition">Copiar Texto</button>
            </div>
        `;
        _showModal('Comprobante Generado', html, null, '');
        
        document.getElementById('btnImg').onclick = async () => {
            const dateObj = reg.fecha?.toDate ? reg.fecha.toDate() : (new Date(reg.fecha));
            const dateStr = isNaN(dateObj) ? '' : dateObj.toLocaleDateString('es-ES', { timeZone: 'America/Caracas',day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute:'2-digit'});

            const ticketHTML = `
                <div id="ticket-ob" class="p-6 bg-white text-black font-mono text-xl" style="width:500px;">
                    <h2 class="text-center font-bold border-b pb-2 text-2xl">DIST. CASTILLO</h2>
                    <p class="mt-4 font-bold text-center uppercase tracking-widest text-lg">--- OBSEQUIO ---</p>
                    <p class="mt-4">FECHA: ${dateStr}</p>
                    <p>CLIENTE: ${escHTML(reg.clienteNombre)}</p>
                    <hr class="my-4 border-dashed border-gray-400">
                    <p class="font-bold">PRODUCTO:</p>
                    <p>${escHTML(reg.productoNombre)}</p>
                    <p class="mt-2">CANTIDAD ENTREGADA: <span class="font-bold">${escHTML(reg.cantidadCajas)} CAJAS</span></p>
                    <hr class="my-4 border-dashed border-gray-400">
                    <p>VACIOS RECIBIDOS: ${escHTML(reg.vaciosRecibidos)} (${escHTML(reg.tipoVacio || 'N/A')})</p>
                    ${reg.observacion ? `<p class="mt-4 text-sm italic">Obs: ${escHTML(reg.observacion)}</p>` : ''}
                    <div class="mt-16 border-t pt-2 text-center text-sm font-bold">Firma de Conformidad del Cliente</div>
                </div>
            `;
            const temp = document.createElement('div');
            temp.style.position = 'absolute'; temp.style.left = '-9999px';
            temp.innerHTML = ticketHTML; document.body.appendChild(temp);
            
            try {
                const canvas = await html2canvas(document.getElementById('ticket-ob'), { scale: 2 });
                canvas.toBlob(blob => {
                    if (navigator.share && blob) {
                        navigator.share({ files: [new File([blob], "ticket_obsequio.png", {type:"image/png"})] });
                    } else {
                        const url = URL.createObjectURL(blob);
                        const link = document.createElement('a'); link.href=url; link.download="ticket_obsequio.png"; link.click();
                    }
                    document.body.removeChild(temp);
                    const pModal = document.getElementById('modalContainer'); if(pModal) pModal.classList.add('hidden');
                    if (callback) callback();
                });
            } catch (err) {
                console.error("Error generando ticket imagen:", err);
                document.body.removeChild(temp);
                _showModal('Error', 'No se pudo generar la imagen del ticket.');
            }
        };

        document.getElementById('btnTxt').onclick = () => {
            const dateObj = reg.fecha?.toDate ? reg.fecha.toDate() : (new Date(reg.fecha));
            const dStr = isNaN(dateObj) ? '' : dateObj.toLocaleDateString('es-ES', { timeZone: 'America/Caracas',day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute:'2-digit'});
            
            const txt = `*DIST. CASTILLO*\n*--- OBSEQUIO ---*\nFECHA: ${dStr}\nCLIENTE: ${reg.clienteNombre}\n\n*PRODUCTO:*\n${reg.productoNombre}\n*CANTIDAD:* ${reg.cantidadCajas} CAJAS\n\nVACIOS RECIBIDOS: ${reg.vaciosRecibidos} (${reg.tipoVacio || 'N/A'})`;
            
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).then(() => {
                    _showModal('Copiado', 'Texto copiado al portapapeles. Puede pegarlo en WhatsApp.', callback);
                });
            } else {
                const el = document.createElement('textarea'); el.value = txt; document.body.appendChild(el); el.select();
                document.execCommand('copy'); document.body.removeChild(el);
                _showModal('Copiado', 'Texto copiado al portapapeles. Puede pegarlo en WhatsApp.', callback);
            }
        };
    }

    async function showRegistroObsequiosView() {
        if (window.esAdmin() && _usersCache.length === 0) {
            try {
                const usersSnap = await _getDocs(_collection(_db, "users"));
                _usersCache = usersSnap.docs.map(d => ({id: d.id, ...d.data()}));
            } catch (e) {
                console.warn("No se pudo cargar la lista de usuarios.", e);
            }
        }

        // Fecha de "hoy" en hora LOCAL (no UTC), para que filtros nocturnos
        // no salten al día siguiente. toISOString() siempre da UTC.
        const today = (() => {
            const d = new Date();
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, '0');
            const dd = String(d.getDate()).padStart(2, '0');
            return `${y}-${m}-${dd}`;
        })();

        let adminFiltersHTML = '';
        if (window.esAdmin()) {
            adminFiltersHTML = `
                <div>
                    <label class="block text-xs font-bold text-gray-700 mb-1 uppercase tracking-wider">Vendedor:</label>
                    <select id="obsUserSelect" class="w-full p-2.5 border border-gray-300 rounded-lg bg-white text-sm focus:ring-2 focus:ring-blue-500 outline-none">
                        <option value="all">Todos los Vendedores</option>
                        ${_usersCache.map(u => {
                            const nameDisplay = (u.nombre && u.apellido) ? `${u.nombre} ${u.apellido}` : (u.nombre || u.email);
                            return `<option value="${escHTML(u.id)}">${escHTML(nameDisplay)}</option>`;
                        }).join('')}
                    </select>
                </div>
            `;
        }

        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4 pt-8">
                <div class="container mx-auto max-w-4xl bg-white p-4 sm:p-6 md:p-8 rounded-xl shadow-lg overflow-hidden">
                    ${window.Comun.cabeceraCard('Registro de Obsequios', 'Historial de lo entregado por cada vendedor', 'obsRegVolver')}<div class="grid grid-cols-1 md:grid-cols-${window.esAdmin() ? '4' : '3'} gap-4 mb-6 bg-blue-50 p-4 rounded-lg border border-blue-100 shadow-inner">
                        ${adminFiltersHTML}
                        <div>
                            <label class="block text-xs font-bold text-gray-700 mb-1 uppercase tracking-wider">Desde Fecha:</label>
                            <input type="date" id="obsDateStart" value="${today}" class="w-full p-2.5 border border-gray-300 rounded-lg bg-white text-sm focus:ring-2 focus:ring-blue-500 outline-none">
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-gray-700 mb-1 uppercase tracking-wider">Hasta Fecha:</label>
                            <input type="date" id="obsDateEnd" value="${today}" class="w-full p-2.5 border border-gray-300 rounded-lg bg-white text-sm focus:ring-2 focus:ring-blue-500 outline-none">
                        </div>
                        <div class="flex items-end">
                            <button id="btnSearch" class="w-full bg-[#16305C] hover:bg-[#0F2346] text-white font-bold px-4 py-2.5 rounded-lg shadow-md transition-colors">Buscar</button>
                        </div>
                    </div>
                    
                    <div id="rList" class="space-y-3 max-h-[60vh] overflow-y-auto pr-2 pb-4">
                        <p class="text-center text-gray-500 italic mt-10">Presione buscar para cargar los registros.</p>
                    </div>
                    <button onclick="window.showGestionObsequiosView()" class="w-full mt-6 py-3 bg-white border border-[#16305C] hover:bg-[#EEF3FA] text-[#16305C] font-bold rounded-lg shadow transition">Volver al Menú</button>
                </div>
            </div>
        `;
        document.getElementById('obsRegVolver')?.addEventListener('click', () => window.showGestionObsequiosView());
        document.getElementById('btnSearch').onclick = handleSearchObsequios;
        handleSearchObsequios();
    }

    async function handleSearchObsequios() {
        const dStartStr = document.getElementById('obsDateStart').value;
        const dEndStr = document.getElementById('obsDateEnd').value;
        let selectedUserId = _userId;

        if (window.esAdmin()) {
            const selectEl = document.getElementById('obsUserSelect');
            if (selectEl) selectedUserId = selectEl.value;
        }

        if (!dStartStr || !dEndStr) {
            _showModal('Aviso', 'Seleccione un rango de fechas válido.');
            return;
        }

        const [sY, sM, sD] = dStartStr.split('-');
        const dStart = new Date(sY, sM - 1, sD, 0, 0, 0, 0);

        const [eY, eM, eD] = dEndStr.split('-');
        const dEnd = new Date(eY, eM - 1, eD, 23, 59, 59, 999);

        const list = document.getElementById('rList');
        list.innerHTML = '<p class="text-center text-blue-500 font-bold animate-pulse py-10">Buscando en activos e historial...</p>';

        try {
            let uidsToSearch = [selectedUserId];
            if (selectedUserId === 'all') {
                uidsToSearch = _usersCache.map(u => u.id);
            }

            let results = [];

            for (const uid of uidsToSearch) {
                // 1. BUSCAR EN ACTIVOS (No cerrados aún)
                try {
                    const qActivos = _query(_collection(_db, `artifacts/${_appId}/users/${uid}/obsequios_entregados`));
                    const snapActivos = await _getDocs(qActivos);
                    
                    snapActivos.docs.forEach(d => {
                        const data = d.data();
                        const dObj = data.fecha?.toDate ? data.fecha.toDate() : new Date(data.fecha);
                        if (dObj >= dStart && dObj <= dEnd) {
                            results.push({
                                id: d.id, 
                                vendedorId: uid, 
                                isCerrado: false, 
                                ...data, 
                                fechaParaOrdenar: dObj
                            });
                        }
                    });
                } catch(folderErr) { console.error('Obsequios: no se pudo leer una carpeta de entregas; el reporte puede quedar incompleto.', folderErr); }

                // 2. BUSCAR EN HISTORIAL (Cierres ya procesados)
                try {
                    const qCierres = _query(_collection(_db, `artifacts/${_appId}/users/${uid}/cierres`),
                              _where("fecha", ">=", dStart),
                              _where("fecha", "<=", dEnd));
                    
                    const snapCierres = await _getDocs(qCierres);
                    
                    snapCierres.docs.forEach(dCierre => {
                        const cierreData = dCierre.data();
                        const obsArray = cierreData.obsequios || [];
                        
                        obsArray.forEach((obs, index) => {
                            const dObj = obs.fecha?.toDate ? obs.fecha.toDate() : (obs.fecha ? new Date(obs.fecha) : cierreData.fecha.toDate());
                            results.push({ 
                                id: `${dCierre.id}_${index}`, 
                                vendedorId: uid, 
                                isCerrado: true, 
                                ...obs, 
                                fecha: dObj, 
                                fechaParaOrdenar: dObj 
                            });
                        });
                    });
                } catch(folderErr) { console.error('Obsequios: no se pudo leer una carpeta de entregas; el reporte puede quedar incompleto.', folderErr); }
            }
            
            // Ordenar de más reciente a más antiguo
            results.sort((a, b) => b.fechaParaOrdenar - a.fechaParaOrdenar);

            _lastObsequiosSearch = results;

            if (results.length === 0) {
                list.innerHTML = `<div class="text-center p-8 bg-gray-50 border border-dashed border-gray-300 rounded-lg text-gray-500 font-medium">No se encontraron obsequios en este rango de fechas.</div>`;
                return;
            }

            list.innerHTML = results.map(r => {
                const fStr = r.fechaParaOrdenar.toLocaleDateString('es-ES', { timeZone: 'America/Caracas',day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute:'2-digit'});
                
                let vendedorBadge = '';
                if (window.esAdmin()) {
                    // Extraer nombre y apellido de la caché de usuarios
                    const userObj = _usersCache.find(u => u.id === r.vendedorId) || {};
                    let vName = 'Desconocido';
                    
                    if (userObj.nombre && userObj.apellido) {
                        vName = `${userObj.nombre} ${userObj.apellido}`;
                    } else if (userObj.nombre) {
                        vName = userObj.nombre;
                    } else if (userObj.email) {
                        vName = userObj.email.split('@')[0];
                    }
                    
                    vendedorBadge = `<span class="bg-purple-100 text-purple-800 text-[10px] px-2 py-0.5 rounded font-bold uppercase ml-2 border border-purple-200" title="${escHTML(userObj.email || '')}">Vend: ${escHTML(vName)}</span>`;
                }

                let statusBadge = r.isCerrado 
                    ? `<span class="bg-gray-200 text-gray-700 text-[10px] px-2 py-0.5 rounded font-bold uppercase ml-2 border border-gray-300">🔒 Cerrado</span>` 
                    : `<span class="bg-green-100 text-green-800 text-[10px] px-2 py-0.5 rounded font-bold uppercase ml-2 border border-green-200">🟢 Activo</span>`;

                let actionButton = r.isCerrado 
                    ? `<button onclick="window.showModal('Acción Protegida', 'Este obsequio pertenece a un <b>Cierre de Ventas auditado del pasado</b>.<br><br>Ya no puede eliminarse desde aquí para no afectar las estadísticas cerradas. Si necesita corregir el stock, use la herramienta de <b>Edición de Inventario</b>.', null, 'Entendido')" class="text-gray-400 p-3 hover:bg-gray-100 rounded-lg transition-colors border border-transparent" title="Protegido por Cierre">
                        <svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
                       </button>`
                    : `<button onclick="window.obsequiosModule.deleteObsequio('${escJS(r.id)}')" class="text-red-500 p-3 hover:bg-red-50 rounded-lg transition-colors border border-transparent hover:border-red-200" title="Eliminar y Revertir Stock">
                        <svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                       </button>`;

                return `
                <div class="p-4 border border-gray-200 rounded-xl flex justify-between items-center text-sm bg-white shadow-sm hover:shadow transition-shadow">
                    <div class="w-full pr-4">
                        <div class="flex items-center mb-1 flex-wrap gap-1">
                            <span class="text-[10px] text-gray-400 font-bold tracking-wider uppercase">${fStr}</span>
                            ${statusBadge}
                            ${vendedorBadge}
                        </div>
                        <div class="text-blue-900 font-black text-base mb-0.5 leading-tight">${escHTML(r.clienteNombre)}</div>
                        <div class="text-gray-700 font-medium">${escHTML(r.productoNombre)}</div> 
                        <div class="mt-1.5 flex items-center flex-wrap gap-2">
                            <span class="font-black text-gray-800 bg-gray-100 px-2 py-1 rounded border border-gray-200 text-xs">${escHTML(r.cantidadCajas)} CAJAS</span>
                            ${r.vaciosRecibidos > 0 ? `<span class="text-[11px] font-bold text-green-700 bg-green-50 px-2 py-1 rounded border border-green-200">✓ Recibió ${escHTML(r.vaciosRecibidos)} vacíos</span>` : ''}
                        </div>
                        ${r.observacion ? `<div class="mt-2 text-xs text-gray-700 bg-yellow-50 p-2 rounded border border-yellow-200 italic w-full"><b>Nota:</b> ${escHTML(r.observacion)}</div>` : ''}
                    </div>
                    ${actionButton}
                </div>
                `;
            }).join('');
        } catch(e) {
            console.error("Error buscando obsequios:", e);
            list.innerHTML = `<p class="text-red-500 text-center font-bold bg-red-50 p-4 rounded-lg">Error de conexión: ${escHTML(e.message)}</p>`;
        }
    }

    async function deleteObsequio(id) {
        const r = _lastObsequiosSearch.find(x => x.id === id);
        if(!r) return;

        if (r.isCerrado) {
            _showModal('Error', 'No puede borrar un obsequio que ya fue cerrado.');
            return;
        }

        const targetUserId = r.vendedorId || r.userId || _userId;

        _showModal('Eliminar Registro', `¿Borrar el obsequio de <br><b class="text-blue-600">${escHTML(r.cantidadCajas)} Cajas</b> a <br><b class="text-gray-800">${escHTML(r.clienteNombre)}</b>?<br><br><span class="text-red-600 text-xs font-bold">⚠️ Esta acción devolverá automáticamente el producto al stock del vendedor y revertirá los vacíos.</span>`, async () => {
            _showModal('Progreso', 'Revirtiendo transacción...', null, '', null, false);
            try {
                const iRef = _doc(_db, `artifacts/${_appId}/users/${targetUserId}/inventario`, r.productoId);
                const cRef = _doc(_db, CLIENTES_PUBLIC_PATH, r.clienteId);
                
                const prodDef = _inventarioCache.find(p => p.id === r.productoId) || { unidadesPorCaja: 1 }; 

                await _runTransaction(_db, async (t) => {
                    const i = await t.get(iRef);
                    const c = await t.get(cRef);
                    
                    const currentStock = i.exists() ? (i.data().cantidadUnidades || 0) : 0;
                    
                    const factorHistorico = r.unidadesPorCaja || prodDef.unidadesPorCaja || 1;
                    const unidadesARestaurar = r.cantidadCajas * factorHistorico;
                    
                    const restUpd = { cantidadUnidades: currentStock + unidadesARestaurar };
                    if (r.modelosDistribucion && Object.keys(r.modelosDistribucion).length && i.exists()) {
                        const ms = { ...(i.data().modelosStock || {}) };
                        for (const m in r.modelosDistribucion) ms[m] = (ms[m] || 0) + (r.modelosDistribucion[m] || 0);
                        restUpd.modelosStock = ms;
                    }
                    t.set(iRef, restUpd, { merge: true });
                    
                    if (c.exists()) {
                        const sv = c.data().saldoVacios || {};
                        if (r.tipoVacio) {
                            sv[r.tipoVacio] = (sv[r.tipoVacio] || 0) - r.cantidadCajas + r.vaciosRecibidos;
                            t.update(cRef, { saldoVacios: sv });
                        }
                    }
                    
                    t.delete(_doc(_db, `artifacts/${_appId}/users/${targetUserId}/obsequios_entregados`, id));
                });
                
                const pModal = document.getElementById('modalContainer'); if(pModal) pModal.classList.add('hidden');
                setTimeout(() => _showModal('Éxito', 'El obsequio fue eliminado y el stock restaurado correctamente.'), 300);
                
                handleSearchObsequios();
            } catch(e) {
                console.error(e);
                _showModal('Error', `Fallo al revertir el obsequio: ${escHTML(e.message)}`);
            }
        }, 'Sí, Eliminar y Restaurar', null, true);
    }

    window.obsequiosModule = { deleteObsequio };

})();
