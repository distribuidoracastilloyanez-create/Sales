/* Protección de textos: respaldo por si en este equipo quedó una versión anterior de comun.js (ver comun.js, SEGURIDAD). */
if (!window.escHTML) { window.escHTML = t => String(t == null ? '' : t).replace(/&(?!(?:amp|lt|gt|quot|nbsp|#39);)|[<>"']/g, c => `&#${c.charCodeAt(0)};`); window.escURL = u => /^(https?:|blob:|data:image\/(?!svg)|[^:]*$)/i.test(String(u || '').trim()) ? window.escHTML(u) : '#'; window.escJS = t => String(t == null ? '' : t).replace(/[\\'"\r\n]/g, c => '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`); }
(function() {
    let _db, _userId, _userRole, _appId, _mainContent, _floatingControls;
    let _showMainMenu, _showModal, _activeListeners;
    let _collection, _onSnapshot, _doc, _getDoc, _addDoc, _setDoc, _deleteDoc, _getDocs, _writeBatch, _runTransaction, _query, _where, _orderBy, _limit;
    let _increment;

    // --- VARIABLES FASE 2 ---
    const PUBLIC_DATA_ID = window.AppConfig.PUBLIC_DATA_ID; 
    
    let _masterCatalogCache = {}; // Cache del Catálogo Maestro
    let _userStockCache = {};     // Cache del Stock Privado

    let _clientesCache = [];
    let _inventarioCache = []; // Esta será la FUSIÓN de Maestro + Stock
    let _comprometidoVentas = {}; // unidades apartadas por pedidos de pre-venta del vendedor
    // Stock DISPONIBLE = stock físico − apartado por pedidos (nunca modifica el cache)
    function stockDisponible(prod) {
        const fisico = prod.cantidadUnidades || 0;
        const apartado = _comprometidoVentas[prod.id] || 0;
        return fisico - apartado;
    }
    let _ventasGlobal = [];
    let _ventaActual = { cliente: null, productos: {}, vaciosDevueltosPorTipo: {} };
    // ── ACUERDO COMERCIAL ──
    // Guarda el acuerdo del cliente seleccionado (o null si no tiene / no existe el módulo).
    let _acuerdoCliente = null;

    // Devuelve el producto con los precios del acuerdo aplicados.
    // Si NO hay acuerdo para ese producto, devuelve el producto TAL CUAL:
    // así, sin acuerdo, la venta se comporta exactamente igual que siempre.
    function aplicarAcuerdo(prod) {
        if (!prod || !_acuerdoCliente || !window.acAplicarDescuento) return prod;
        try {
            const r = window.acAplicarDescuento(_acuerdoCliente, prod, prod.precios); // producto completo: permite reglas por rubro/marca/segmento
            if (!r || !r.aplicado || !r.aplicado.length) return prod;
            return { ...prod, precios: r.precios, _acDescuento: r.aplicado, _acPreciosOriginales: prod.precios };
        } catch (e) {
            console.warn('AC: no se pudo aplicar el descuento, se usa el precio normal.', e);
            return prod;
        }
    }

    let _acReglaTotalUsada = null; // regla de total aplicada en la venta en curso

    // Aplica el descuento de "total de la venta" (Acuerdo Comercial) al monto final.
    // Devuelve { total, pct, reglaId }. Sin regla vigente devuelve el total intacto.
    function aplicarDescuentoTotal(total) {
        try {
            if (!_acuerdoCliente || !window.acReglaTotalVenta) return { total, pct: 0, reglaId: null };
            const r = window.acReglaTotalVenta(_acuerdoCliente);
            const pct = r ? (Number(r.pctTotal) || 0) : 0;
            if (!r || pct <= 0) return { total, pct: 0, reglaId: null };
            return { total: total * (1 - pct / 100), pct, reglaId: r.id };
        } catch (e) { return { total, pct: 0, reglaId: null }; }
    }

    // (El consumo de reglas limitadas ahora se hace dentro de la transacción de la venta.)

    // Carga el acuerdo de un cliente. Ante cualquier fallo deja null (venta normal).
    async function cargarAcuerdoCliente(clienteId) {
        _acuerdoCliente = null;
        if (!clienteId || !window.acGetAcuerdoCliente) return;
        try { _acuerdoCliente = await window.acGetAcuerdoCliente(clienteId, { paraVenta: true }); }
        catch (e) { console.warn('AC: no se pudo cargar el acuerdo.', e); _acuerdoCliente = null; }
    }
    let _originalVentaForEdit = null;
    let _tasaCOP = 0;
    let _tasaBs = 0;
    let _monedaActual = 'USD';

    // Usaremos window.TIPOS_VACIO_GLOBAL si existe, o un default
    const TIPOS_VACIO = window.TIPOS_VACIO_GLOBAL || ["1/4 - 1/3", "ret 350 ml", "ret 1.25 Lts"];
    
    window.initVentas = function(dependencies) {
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
        _deleteDoc = dependencies.deleteDoc;
        _getDocs = dependencies.getDocs;
        _writeBatch = dependencies.writeBatch;
        _runTransaction = dependencies.runTransaction; 
        _query = dependencies.query;
        _where = dependencies.where;
        _orderBy = dependencies.orderBy;
        _limit = dependencies.limit;
        _increment = dependencies.increment;

        if (!_runTransaction) console.error("Error Crítico: 'runTransaction' no disponible en initVentas.");
        if (!_increment) console.warn("Advertencia: 'increment' no disponible. Ventas offline limitadas.");
        
        console.log("Módulo Ventas inicializado (Subtotales en UI Restaurados). Public ID:", PUBLIC_DATA_ID);
    };

    window.showVentasView = function() {
        if (_floatingControls) _floatingControls.classList.add('hidden');
        
        if (!window.ventasUI) {
            _mainContent.innerHTML = `<div class="p-8 text-center text-red-600">Error: Módulo de Interfaz (ventas-ui.js) no cargado.</div>`;
            return;
        }

        _mainContent.innerHTML = window.ventasUI.getMainViewTemplate();

        document.getElementById('nuevaVentaBtn').addEventListener('click', showNuevaVentaView);
        document.getElementById('backToMenuBtn').addEventListener('click', _showMainMenu);
    }

    function showNuevaVentaView() {
        _originalVentaForEdit = null;
        if (_floatingControls) _floatingControls.classList.add('hidden');
        _monedaActual = 'USD';

      _ventaActual = { cliente: null, productos: {}, vaciosDevueltosPorTipo: {} };
      _acuerdoCliente = null;

      TIPOS_VACIO.forEach(tipo => _ventaActual.vaciosDevueltosPorTipo[tipo] = 0);

      _mainContent.innerHTML = window.ventasUI.getNewSaleTemplate(TIPOS_VACIO);

      const clienteSearchInput = document.getElementById('clienteSearch');

      let _clienteSearchDebounce = null;
      clienteSearchInput.addEventListener('input', () => {
          clearTimeout(_clienteSearchDebounce);
          _clienteSearchDebounce = setTimeout(() => {
              const term = clienteSearchInput.value.toLowerCase();
              const filtered = _clientesCache.filter(c=>(c.nombreComercial||'').toLowerCase().includes(term)||(c.nombrePersonal||'').toLowerCase().includes(term));
              renderClienteDropdown(filtered);
              document.getElementById('clienteDropdown').classList.remove('hidden');
          }, 200);
      });

      const savedTasa = localStorage.getItem('tasaCOP'); if (savedTasa) { _tasaCOP = parseFloat(savedTasa); document.getElementById('tasaCopInput').value = _tasaCOP; }

      // Tasa Bs. predeterminada = tasa BCV del día (la que se ingresa en CXC).
      // Se puede actualizar manualmente; si el usuario ya la cambió hoy, se respeta su valor.
      (async () => {
          try {
              const inp = document.getElementById('tasaBsInput');
              if (!inp) return;
              const tHoy = window.getTasaHoyBCV ? await window.getTasaHoyBCV() : null;
              const savedBs = localStorage.getItem('tasaBs');
              const savedBsFecha = localStorage.getItem('tasaBsFecha');
              const hoyISO = tHoy ? tHoy.iso : '';
              // Si el usuario ya editó la tasa HOY, respetar su valor; si no, usar la del día.
              if (savedBs && savedBsFecha === hoyISO) {
                  _tasaBs = parseFloat(savedBs) || 0;
              } else if (tHoy && tHoy.rate) {
                  _tasaBs = Number(tHoy.rate);
                  localStorage.setItem('tasaBs', _tasaBs);
                  localStorage.setItem('tasaBsFecha', hoyISO);
              } else if (savedBs) {
                  _tasaBs = parseFloat(savedBs) || 0;
              }
              if (_tasaBs > 0) {
                  inp.value = _tasaBs;
                  if (_monedaActual === 'Bs') { renderVentasInventario(); updateVentaTotal(); }
              }
          } catch (e) { console.warn('No se pudo cargar la tasa BCV del día:', e); }
      })();

      document.getElementById('tasaCopInput').addEventListener('input', (e) => { _tasaCOP = parseFloat(e.target.value) || 0; localStorage.setItem('tasaCOP', _tasaCOP); if (_monedaActual === 'COP') { renderVentasInventario(); updateVentaTotal(); } });

      document.getElementById('tasaBsInput').addEventListener('input', (e) => { _tasaBs = parseFloat(e.target.value) || 0; localStorage.setItem('tasaBs', _tasaBs); const h = new Date(); localStorage.setItem('tasaBsFecha', `${h.getFullYear()}-${String(h.getMonth()+1).padStart(2,'0')}-${String(h.getDate()).padStart(2,'0')}`); if (_monedaActual === 'Bs') { renderVentasInventario(); updateVentaTotal(); } });

      document.getElementById('rubroFilter').addEventListener('change', renderVentasInventario);
        document.getElementById('generarTicketBtn').addEventListener('click', generarTicket); 
        document.getElementById('backToVentasBtn').addEventListener('click', showVentasView);
        loadDataForNewSale();
    }

    function loadDataForNewSale() {
        const clientesRef = _collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/clientes`);
        const unsubClientes = _onSnapshot(clientesRef, snap => { 
            _clientesCache = snap.docs.map(d => ({ id: d.id, ...d.data() })); 
        }, err => { 
            if (err.code === 'permission-denied' || err.code === 'unauthenticated') return;
            console.error("Error clientes:", err); 
      });

        const masterRef = _collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`);
        const unsubMaster = _onSnapshot(masterRef, snap => {
            _masterCatalogCache = {};
            snap.forEach(d => { _masterCatalogCache[d.id] = { id: d.id, ...d.data() }; });
            mergeInventarioCache(); 
      }, err => {
            if (err.code === 'permission-denied' || err.code === 'unauthenticated') return;
            console.error("Error Maestro:", err);
      });


      const inventarioRef = _collection(_db, `artifacts/${_appId}/users/${_userId}/inventario`);
        const unsubStock = _onSnapshot(inventarioRef, snap => { 
            _userStockCache = {};
            snap.forEach(d => {
                const data = d.data();
                _userStockCache[d.id] = {
                  cantidadUnidades: data.cantidadUnidades || 0,
                  _legacyData: data 
                };
            });
            mergeInventarioCache(); 
        }, err => { 
            if (err.code === 'permission-denied' || err.code === 'unauthenticated') return;
            console.error("Error inventario stock:", err); 
          const b = document.getElementById('inventarioTableBody'); if(b) b.innerHTML = '<tr><td colspan="4" class="text-red-500">Error inventario</td></tr>'; 
      });

        _activeListeners.push(unsubClientes, unsubMaster, unsubStock);
    }

    function mergeInventarioCache() {
        _inventarioCache = [];
        const allIds = new Set([...Object.keys(_masterCatalogCache), ...Object.keys(_userStockCache)]);
        
        allIds.forEach(id => {
            const master = _masterCatalogCache[id];
            const stock = _userStockCache[id];

            if (master) {
                _inventarioCache.push({
                  ...master,
                  cantidadUnidades: stock ? stock.cantidadUnidades : 0,
                  modelosStock: (stock && stock._legacyData && stock._legacyData.modelosStock) ? stock._legacyData.modelosStock : {},
                  id: id
                });
            } else if (stock && stock._legacyData) {
                _inventarioCache.push({ ...stock._legacyData, id: id });
            }
        });

        populateRubroFilter();
        if (_ventaActual.cliente) renderVentasInventario();
    }

    function populateRubroFilter() {
        const rF = document.getElementById('rubroFilter'); if(!rF) return;
        const rubros = [...new Set(_inventarioCache.map(p => p.rubro))].sort(); const cV = rF.value;
        rF.innerHTML = '<option value="">Todos</option>'; rubros.forEach(r => { if(r) rF.innerHTML += `<option value="${escHTML(r)}">${escHTML(r)}</option>`; }); rF.value = rubros.includes(cV) ? cV : '';
    }

    function renderClienteDropdown(filteredClients) {
        const cD = document.getElementById('clienteDropdown'); if(!cD) return; cD.innerHTML = '';
        filteredClients.forEach(cli => { const i = document.createElement('div'); i.className = 'autocomplete-item'; i.textContent = `${cli.nombreComercial} (${cli.nombrePersonal})`; i.addEventListener('click', () => selectCliente(cli)); cD.appendChild(i); });
    }

  async function selectCliente(cliente) {
      // Bloqueo por crédito (credito.js): deuda de 15 días o más, o 2 facturas acumuladas sin ningún pago.
      // Si no se puede vender, el cliente no queda elegido.
      if (window.Credito) {
          let puede = true;
          try { puede = await window.Credito.verificar(cliente, 'Venta Directa'); }
          catch (e) { console.warn('Revisión de crédito (venta directa):', e); puede = true; }
          if (!puede) {
              const si = document.getElementById('clienteSearch'); if (si) si.value = '';
              const dd = document.getElementById('clienteDropdown'); if (dd) dd.classList.add('hidden');
              return;
          }
      }
      _ventaActual.cliente = cliente; 

      // Aviso (no bloqueante) si el cliente tiene datos incompletos
      try {
          const rolVD = window.userRole === 'user' ? 'vendedor' : window.userRole;
          if ((rolVD === 'vendedor' || rolVD === 'admin') && window.chequearClienteIncompleto) {
              setTimeout(() => window.chequearClienteIncompleto(cliente, 'Venta Directa'), 600);
          }
      } catch (e) { console.warn('Chequeo cliente (venta directa):', e); }

      // Cargar el Acuerdo Comercial del cliente (si tiene). Si no, queda null
      // y los precios se comportan igual que siempre.
      await cargarAcuerdoCliente(cliente && cliente.id);

      // Cargar las unidades ya apartadas por pedidos de pre-venta (para vender por disponible)
      try { _comprometidoVentas = window.getPedidosComprometidos ? await window.getPedidosComprometidos(_userId) : {}; }
      catch (e) { _comprometidoVentas = {}; }

      const searchInput = document.getElementById('clienteSearch');
        if (searchInput) searchInput.blur();

        document.getElementById('client-search-container').classList.add('hidden'); 
        document.getElementById('clienteDropdown').classList.add('hidden');
        document.getElementById('selected-client-name').textContent = cliente.nombreComercial; 
        document.getElementById('client-display-container').classList.remove('hidden');
        
        setTimeout(() => {
            const invContainer = document.getElementById('inventarioTableContainer');
            const footerSection = document.getElementById('venta-footer-section');
            const vaciosSection = document.getElementById('vacios-devueltos-section');

          if(invContainer) invContainer.classList.remove('hidden'); 
            if(footerSection) footerSection.classList.remove('hidden'); 
            if(vaciosSection) vaciosSection.classList.remove('hidden');
            
            renderVentasInventario();
        }, 250);
    }

    function toggleMoneda() {
        const cycle = ['USD', 'COP', 'Bs'], rates = { 'USD': 1, 'COP': _tasaCOP, 'Bs': _tasaBs }; let cI = cycle.indexOf(_monedaActual), nI = (cI + 1) % cycle.length;
        while (nI !== cI) { if (rates[cycle[nI]] > 0) { _monedaActual = cycle[nI]; renderVentasInventario(); updateVentaTotal(); return; } nI = (nI + 1) % cycle.length; }
        _showModal('Aviso', (_tasaCOP <= 0 && _tasaBs <= 0) ? 'Ingresa tasas para alternar.' : 'Ingresa tasa válida (> 0).');
  }

    async function renderVentasInventario() {
        const body = document.getElementById('inventarioTableBody'), rF = document.getElementById('rubroFilter'); if (!body || !rF) return; body.innerHTML = `<tr><td colspan="4" class="text-center text-gray-500">Cargando...</td></tr>`;
        const selRubro = rF.value; const invFilt = _inventarioCache.filter(p => stockDisponible(p) > 0 || _ventaActual.productos[p.id]); let filtInv = selRubro ? invFilt.filter(p => p.rubro === selRubro) : invFilt;
        
        if (window.getGlobalProductSortFunction) {
            const sortFunc = await window.getGlobalProductSortFunction();
            filtInv.sort(sortFunc);
        }

        // Aplicar el Acuerdo Comercial del cliente (si tiene) para MOSTRAR el precio rebajado
        if (_acuerdoCliente) filtInv = filtInv.map(aplicarAcuerdo);

        // Para la UI se muestra el DISPONIBLE (stock físico − apartado por pedidos), sin tocar el cache
        const filtInvUI = filtInv.map(p => ({ ...p, cantidadUnidades: stockDisponible(p) }));

        body.innerHTML = window.ventasUI.getInventoryTableRows(filtInvUI, _ventaActual.productos, _monedaActual, _tasaCOP, _tasaBs, 'segmento');
        _vdEnlazarModelosInline();
        
        updateVentaTotal();
    }

    async function renderEditVentasInventario() {
        const body = document.getElementById('inventarioTableBody'), rF = document.getElementById('rubroFilter'); if (!body || !rF) return; body.innerHTML = `<tr><td colspan="4" class="text-center text-gray-500">Cargando...</td></tr>`;
        
        const selRubro = rF.value; 
        let invToShow = _inventarioCache.filter(p => _originalVentaForEdit.productos.some(oP => oP.id === p.id) || (p.cantidadUnidades || 0) > 0);
        if (selRubro) invToShow = invToShow.filter(p => p.rubro === selRubro);
        
        if (window.getGlobalProductSortFunction) {
            const sortFunc = await window.getGlobalProductSortFunction(); 
            invToShow.sort(sortFunc);
        }

        // Aplicar el Acuerdo Comercial del cliente (si tiene) también al editar
        if (_acuerdoCliente) invToShow = invToShow.map(aplicarAcuerdo);

        const mappedInv = invToShow.map(p => {
             const copy = { ...p };
             const orig = _originalVentaForEdit.productos.find(op => op.id === p.id);
             if (orig) {
               copy.cantidadUnidades = (copy.cantidadUnidades || 0) + (orig.totalUnidadesVendidas || 0);
               // Al editar, el stock de la venta original vuelve a estar disponible.
               // También hay que devolverlo POR MODELO, o el disponible de cada
               // modelo se mostraría más bajo de lo real.
               if (p.manejaModelos && orig.modelosDistribucion) {
                   copy.modelosStock = { ...(p.modelosStock || {}) };
                   Object.entries(orig.modelosDistribucion).forEach(([m, u]) => {
                       copy.modelosStock[m] = (copy.modelosStock[m] || 0) + (u || 0);
                   });
               }
           }
           return copy;
      });

      body.innerHTML = window.ventasUI.getInventoryTableRows(mappedInv, _ventaActual.productos, _monedaActual, _tasaCOP, _tasaBs, 'segmento');
      _vdEnlazarModelosInline();

      updateVentaTotal();
  }

  function handleQuantityChange(event) {
      const inp=event.target, pId=inp.dataset.productId, tV=inp.dataset.tipoVenta, prodBase=_inventarioCache.find(p=>p.id===pId); if(!prodBase) return;
      // El producto entra a la venta ya con el precio del Acuerdo Comercial (si aplica)
      const prod = aplicarAcuerdo(prodBase);
      if(!_ventaActual.productos[pId]) _ventaActual.productos[pId]={...prod, cantCj:0,cantPaq:0,cantUnd:0,totalUnidadesVendidas:0};
      const qty=parseInt(inp.value,10)||0; _ventaActual.productos[pId][`cant${tV[0].toUpperCase()+tV.slice(1)}`]=qty; const pV=_ventaActual.productos[pId], uCj=pV.unidadesPorCaja||1, uPaq=pV.unidadesPorPaquete||1;
      
      let stockU = stockDisponible(prod);
      if (_originalVentaForEdit) {
           const origP = _originalVentaForEdit.productos.find(op => op.id === pId);
           if (origP) stockU += (origP.totalUnidadesVendidas || 0);
      }

      const totU=(pV.cantCj*uCj)+(pV.cantPaq*uPaq)+(pV.cantUnd||0); 
      
      if(totU > stockU){ 
          _showModal('Stock Insuficiente',`Ajustado al máximo disponible.`); 
          let ex=totU-stockU; 
            if(tV==='cj')inp.value=Math.max(0,qty-Math.ceil(ex/uCj)); 
            else if(tV==='paq')inp.value=Math.max(0,qty-Math.ceil(ex/uPaq)); 
            else inp.value=Math.max(0,qty-ex); 
            handleQuantityChange({target:inp}); 
            return; 
        }
        pV.totalUnidadesVendidas=totU;
      // Modelos: al cambiar la cantidad, la distribución previa deja de ser válida
      if (pV.modelosDistribucion) delete pV.modelosDistribucion;
      if(totU===0&&pV.cantCj===0&&pV.cantPaq===0&&pV.cantUnd===0) delete _ventaActual.productos[pId]; updateVentaTotal();
      // Re-dibujar para mostrar u ocultar las filas de modelos según la cantidad
      // Actualizar SOLO la fila de modelos de este producto.
      // Antes se redibujaba la tabla completa, lo que hacía que la pantalla
      // saltara hacia arriba y se perdiera el foco del campo en el teléfono.
      if (prod.manejaModelos) {
          try { _vdRefrescarFilaModelos(pId); } catch (e) { console.warn('No se pudo refrescar los modelos', e); }
      }
    }

    // Inserta, actualiza o elimina ÚNICAMENTE la fila de modelos de un producto,
    // sin tocar el resto de la tabla: así no se mueve el scroll ni se pierde el
    // foco del campo que el vendedor está escribiendo.
    function _vdRefrescarFilaModelos(pId) {
        const prod = _inventarioCache.find(p => p.id === pId);
        if (!prod || !prod.manejaModelos || !window.ventasUI?.getModelosRowHTML) return;

        const filaExistente = document.querySelector(`tr[data-modrow="${pId}"]`);
        const html = window.ventasUI.getModelosRowHTML(prod, _ventaActual.productos[pId] || {});

        if (!html) { filaExistente?.remove(); return; }

        if (filaExistente) {
            const tmp = document.createElement('tbody');
            tmp.innerHTML = html;
            filaExistente.replaceWith(tmp.firstElementChild);
        } else {
            // Colocarla justo después de la última fila de cantidades del producto
            const inputs = document.querySelectorAll(`input[data-product-id="${pId}"]`);
            const ultima = inputs.length ? inputs[inputs.length - 1].closest('tr') : null;
            if (!ultima) return;
            const tmp = document.createElement('tbody');
            tmp.innerHTML = html;
            ultima.insertAdjacentElement('afterend', tmp.firstElementChild);
        }
        _vdEnlazarModelosInline();
    }

    // Enlaza los campos de modelos que se muestran en línea bajo cada producto
    function _vdEnlazarModelosInline() {
        document.querySelectorAll('.vd-mod-inline').forEach(i => {
            if (i.dataset.bound) return;
            i.dataset.bound = '1';
            i.addEventListener('input', () => _vdDistribucionInline(i.dataset.pid));
        });
    }

    // Unidad MENOR en que se vende el producto (factor de conversión a unidades)
    function _vdFactorVenta(prod) {
        const vPor = prod.ventaPor || {};
        if (vPor.und) return { factor: 1, etiqueta: 'Und' };
        if (vPor.paq) return { factor: prod.unidadesPorPaquete || 1, etiqueta: 'Paq' };
        return { factor: prod.unidadesPorCaja || 1, etiqueta: 'Cj' };
    }

    // Captura la distribución escrita en línea y actualiza el estado visual.
    // Lo que el vendedor escribe está en la unidad de venta; internamente la
    // distribución se sigue guardando en UNIDADES para no alterar el descuento
    // de stock ni los tickets.
    function _vdDistribucionInline(pId) {
        const prod = _inventarioCache.find(p => p.id === pId);
        if (!prod || !prod.manejaModelos) return;
        const pa = _ventaActual.productos[pId];
        if (!pa) return;
        const { factor, etiqueta } = _vdFactorVenta(prod);
        const totU = (pa.cantCj || 0) * (prod.unidadesPorCaja || 1) + (pa.cantPaq || 0) * (prod.unidadesPorPaquete || 1) + (pa.cantUnd || 0);
        const totalAsignar = Math.round(totU / factor);

        const inputs = Array.from(document.querySelectorAll(`.vd-mod-inline[data-pid="${pId}"]`));
        const dist = {};
        let suma = 0;
        inputs.forEach(i => {
            const v = Math.max(0, parseInt(i.value, 10) || 0);
            suma += v;
            if (v > 0) dist[i.dataset.modelo] = v * factor;   // guardar en unidades
        });
        pa.modelosDistribucion = Object.keys(dist).length ? dist : null;

        const est = document.querySelector(`.vd-mod-estado[data-pid="${pId}"]`);
        if (est) {
            const dif = totalAsignar - suma;
            if (dif === 0) { est.textContent = 'Completo'; est.className = 'vd-mod-estado text-[10px] font-bold text-green-600'; }
            else if (dif > 0) { est.textContent = `Faltan ${dif} ${etiqueta}`; est.className = 'vd-mod-estado text-[10px] font-bold text-amber-600'; }
            else { est.textContent = `Sobran ${-dif} ${etiqueta}`; est.className = 'vd-mod-estado text-[10px] font-bold text-rose-600'; }
            est.dataset.pid = pId;
        }
    }
    window.ventasModule = window.ventasModule || {};


    function handleTipoVacioChange(event) { const inp=event.target, tipo=inp.dataset.tipoVacio, cant=parseInt(inp.value,10)||0; if(tipo&&_ventaActual.vaciosDevueltosPorTipo.hasOwnProperty(tipo)) _ventaActual.vaciosDevueltosPorTipo[tipo]=cant; }

    function updateVentaTotal() {
        const tEl=document.getElementById('ventaTotal'); if(!tEl) return;
        const tUSD=Object.values(_ventaActual.productos).reduce((s,p)=>{const pr=p.precios||{und:p.precioPorUnidad||0}; return s+(pr.cj||0)*(p.cantCj||0)+(pr.paq||0)*(p.cantPaq||0)+(pr.und||0)*(p.cantUnd||0);},0);
        if(_monedaActual==='COP'&&_tasaCOP>0)tEl.textContent=`Total: COP ${(Math.ceil((tUSD*_tasaCOP)/100)*100).toLocaleString('es-CO')}`; else if(_monedaActual==='Bs'&&_tasaBs>0)tEl.textContent=`Total: Bs.S ${(tUSD*_tasaBs).toLocaleString('es-VE',{minimumFractionDigits:2,maximumFractionDigits:2})}`; else tEl.textContent=`Total: $${tUSD.toFixed(2)}`;
    }

    async function handleShareTicket(htmlContent, callbackDespuesDeCompartir) {
         _showModal('Progreso', 'Generando imagen...', null, '', null, false);
        const tempDiv = document.createElement('div'); 
        tempDiv.style.position = 'absolute'; 
        tempDiv.style.left = '-9999px'; 
        tempDiv.style.top = '0'; 
        tempDiv.innerHTML = htmlContent; 
        document.body.appendChild(tempDiv);
        
        const ticketElement = tempDiv.querySelector('#temp-ticket-for-image') || tempDiv.firstElementChild;
        
        if (!ticketElement) { _showModal('Error', 'No se pudo encontrar elemento ticket.'); document.body.removeChild(tempDiv); if(callbackDespuesDeCompartir) callbackDespuesDeCompartir(false); return; }
        try { 
            await new Promise(resolve => setTimeout(resolve, 100)); 
            const canvas = await html2canvas(ticketElement, { scale: 3 }); 
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            
            if (navigator.share && blob) { 
                await navigator.share({ files: [new File([blob], "venta.png", { type: "image/png" })], title: "Ticket de Venta" }); 
            } else { 
              _showModal('Error', 'Función compartir no disponible.'); 
          }
          if(callbackDespuesDeCompartir) callbackDespuesDeCompartir(true);
      } catch(e) { 
          _showModal('Error', `No se pudo generar/compartir: ${escHTML(e.message)}`); 
          if(callbackDespuesDeCompartir) callbackDespuesDeCompartir(false); 
      } finally { 
          document.body.removeChild(tempDiv); 
      }
  }

  async function handleShareRawText(textContent, callbackDespuesDeCompartir) {
      let success = false;
         if (navigator.share) { try { await navigator.share({ title: 'Ticket de Venta', text: textContent }); success = true; } catch (err) { console.warn("Share API error:", err.name); } }
         else { try { legacyCopyToClipboard(textContent, (copySuccess) => { success = copySuccess; }); } catch (copyErr) { console.error('Fallback copy failed:', copyErr); } } 
         setTimeout(() => {
            if (callbackDespuesDeCompartir) callbackDespuesDeCompartir(success);
         }, 100); 
    }
    
    function legacyCopyToClipboard(textContent, callbackDespuesDeCopia) {
        const textArea = document.createElement("textarea"); textArea.value = textContent; textArea.style.position = "fixed"; textArea.style.left = "-9999px"; document.body.appendChild(textArea); textArea.select();
        let success = false;
        try { document.execCommand('copy'); _showModal('Copiado', 'Texto copiado.'); success = true;}
        catch (err) { console.error('Fallback copy failed:', err); _showModal('Error', 'No se pudo copiar el texto.'); success = false;}
        finally { document.body.removeChild(textArea); if(callbackDespuesDeCopia) callbackDespuesDeCopia(success); }
    }

  function showSharingOptions(venta, productos, vaciosDevueltosPorTipo, tipo, callbackFinal, tipoOperacion) {
      const modalContent = `<div class="text-center"><h3 class="text-xl font-bold mb-4">Generar ${escHTML(tipo)}</h3><p class="mb-6">Elige formato.</p><div class="space-y-4"><button id="printTextBtn" class="w-full px-6 py-3 bg-[#16305C] text-white rounded-lg hover:bg-[#0F2346] font-bold shadow">Imprimir (Texto)</button><button id="shareImageBtn" class="w-full px-6 py-3 bg-green-600 text-white rounded-lg hover:bg-green-700 font-bold shadow">Compartir (Imagen)</button></div></div>`;
        _showModal('Elige opción', modalContent, null, ''); 
        
        setTimeout(() => {
            const printBtn = document.getElementById('printTextBtn');
            const shareBtn = document.getElementById('shareImageBtn');
            
            if (printBtn) {
                printBtn.addEventListener('click', () => { 
    const rawText = window.ventasUI.getTicketRawText(venta, productos, vaciosDevueltosPorTipo, tipoOperacion); 
                  handleShareRawText(rawText, callbackFinal); 
                });
            }
            if (shareBtn) {
                shareBtn.addEventListener('click', () => { 
                  const html = window.ventasUI.getTicketHTML(venta, productos, vaciosDevueltosPorTipo, tipo, tipoOperacion); 
                  handleShareTicket(html, callbackFinal); 
                });
            }
        }, 150);
    }

    async function _processAndSaveVenta() {
        const tipoOperacionSelect = document.getElementById('tipoOperacionSelect');
        const tipoOperacion = tipoOperacionSelect ? tipoOperacionSelect.value : 'venta';

        const SNAPSHOT_DOC_PATH = `artifacts/${_appId}/users/${_userId}/config/auditoriaBaseSnapshot`;
        const snapshotRef = _doc(_db, SNAPSHOT_DOC_PATH);
        try {
            const snapshotDoc = await _getDoc(snapshotRef);
            if (!snapshotDoc.exists()) {
                 if (_inventarioCache && _inventarioCache.length > 0) {
                     // Sin "await": offline, setDoc guarda en el teléfono al instante pero su
                     // promesa no se resuelve hasta que el servidor confirme. Esperarla aquí
                     // impediría que la venta siquiera comenzara a procesarse.
                     _setDoc(snapshotRef, { inventario: _inventarioCache, fecha: new Date() })
                         .catch(err => console.warn('Snapshot de auditoría pendiente de sincronizar.', err));
                 }
            }
        } catch (e) { console.warn("Snapshot check failed (non-blocking)", e); }

        const prodsParaGuardar = Object.values(_ventaActual.productos);

      if (prodsParaGuardar.length === 0 && Object.values(_ventaActual.vaciosDevueltosPorTipo).every(v => v === 0)) {
            throw new Error("No hay productos ni vacíos para guardar.");
      }

        const ventaRef = _doc(_collection(_db, `artifacts/${_appId}/users/${_userId}/ventas`));
        const clientRef = _doc(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/clientes`, _ventaActual.cliente.id);

        const isOffline = !navigator.onLine || localStorage.getItem('manualOfflineMode') === 'true';

        // Reglas del Acuerdo Comercial usadas en esta venta, y cuáles son de uso limitado
        // ('próxima venta' / 'X ventas'): esas se validan y consumen dentro de la transacción.
        const _idsAC = [];
        prodsParaGuardar.forEach(p => (p._acDescuento || []).forEach(a => { if (a.reglaId) _idsAC.push(a.reglaId); }));
        const _rTotAC = aplicarDescuentoTotal(1).reglaId;
        if (_rTotAC) _idsAC.push(_rTotAC);
        const _idsLimitadas = window.acReglasLimitadas ? window.acReglasLimitadas(_acuerdoCliente, _idsAC) : [];
        if (isOffline && _idsLimitadas.length) {
            throw new Error('Esta venta tiene una promoción de uso limitado (próxima venta / X ventas) y sin conexión no se puede verificar si ya se usó. Conéctese, o salga y vuelva a abrir la venta del cliente para venderle sin esa promoción.');
        }
        
        if (isOffline) {
            console.log("Modo Offline Detectado: Usando Batch Write");
            if (!_increment) throw new Error("Dependencia 'increment' no disponible para modo offline.");

            const batch = _writeBatch(_db);
            let totalVenta = 0;
            const itemsVenta = [];
            const vaciosChanges = {};

            for (const p of prodsParaGuardar) {
                const stockLocal = p.cantidadUnidades || 0; 
              const qtyNeeded = p.totalUnidadesVendidas || 0;
              
              if (qtyNeeded > 0) {
                    if (stockLocal < qtyNeeded) throw new Error(`Stock insuficiente localmente para: ${p.presentacion}`);
                    // Lo apartado por pedidos de pre-venta no se puede vender (antes solo lo limitaba la pantalla)
                    const _apartOff = _comprometidoVentas[p.id] || 0;
                    if (_apartOff > 0 && (stockLocal - _apartOff) < qtyNeeded) throw new Error(`Stock de ${p.presentacion} reservado por pedidos de pre-venta. Disponible para venta: ${Math.max(0, stockLocal - _apartOff)} und, solicitado: ${qtyNeeded} und.`);
                    const invRef = _doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, p.id);
                    const _updOff = { cantidadUnidades: _increment(-qtyNeeded) };
                    if (p.manejaModelos && p.modelosDistribucion) {
                        const _newMod = { ...(p.modelosStock || {}) };
                        for (const _m in p.modelosDistribucion) _newMod[_m] = Math.max(0, (_newMod[_m] || 0) - (p.modelosDistribucion[_m] || 0));
                        _updOff.modelosStock = _newMod;
                    }
                    batch.update(invRef, _updOff);
                }

                const precios = p.precios || { und: p.precioPorUnidad || 0 };
                totalVenta += (precios.cj || 0) * (p.cantCj || 0) + (precios.paq || 0) * (p.cantPaq || 0) + (precios.und || 0) * (p.cantUnd || 0);

                if (p.manejaVacios && p.tipoVacio) {
                  const cjV = p.cantCj || 0;
                  if (cjV > 0) vaciosChanges[p.tipoVacio] = (vaciosChanges[p.tipoVacio] || 0) + cjV;
              }

              if (qtyNeeded > 0) {
                  itemsVenta.push({
                      id: p.id, presentacion: p.presentacion, rubro: p.rubro??null, marca: p.marca??null, segmento: p.segmento??null,
                      precios: p.precios, ventaPor: p.ventaPor, unidadesPorPaquete: p.unidadesPorPaquete, unidadesPorCaja: p.unidadesPorCaja,
                      cantidadVendida: { cj: p.cantCj||0, paq: p.cantPaq||0, und: p.cantUnd||0 },
                      totalUnidadesVendidas: p.totalUnidadesVendidas,
                      iva: p.iva??0, manejaVacios: p.manejaVacios||false, tipoVacio: p.tipoVacio||null, manejaModelos: p.manejaModelos||false, modelosDistribucion: p.modelosDistribucion||null,
                      descuentoAC: p._acDescuento || null, preciosOriginales: p._acPreciosOriginales || null
                  });
              }
          }

          for (const tV in _ventaActual.vaciosDevueltosPorTipo) {
              const dev = _ventaActual.vaciosDevueltosPorTipo[tV] || 0;
              if (dev > 0) vaciosChanges[tV] = (vaciosChanges[tV] || 0) - dev;
            }

            for (const tV in vaciosChanges) {
                const ch = vaciosChanges[tV];
                if (ch !== 0) {
                    const fieldPath = `saldoVacios.${tV}`;
                    batch.update(clientRef, { [fieldPath]: _increment(ch) }); window.invalidarClientes?.();
                }
          }

          // Acuerdo Comercial: descuento sobre el TOTAL de la factura (si hay regla vigente)
          const _dt1 = aplicarDescuentoTotal(totalVenta);
          const ventaDataToSave = {
              clienteId: _ventaActual.cliente.id,
              clienteNombre: _ventaActual.cliente.nombreComercial || _ventaActual.cliente.nombrePersonal,
              clienteNombrePersonal: _ventaActual.cliente.nombrePersonal,
              fecha: new Date(),
              total: _dt1.total,
              totalSinDescuento: _dt1.pct > 0 ? totalVenta : null,
              descuentoTotalAC: _dt1.pct > 0 ? { porcentaje: _dt1.pct, reglaId: _dt1.reglaId } : null,
              productos: itemsVenta,
              vaciosDevueltosPorTipo: _ventaActual.vaciosDevueltosPorTipo,
              origen: "offline",
              tipoOperacion: tipoOperacion
          };

          batch.set(ventaRef, ventaDataToSave);

          // OFFLINE: Firestore escribe en el disco del teléfono al instante, pero la
          // promesa de commit() SOLO se resuelve cuando el servidor confirma. Si aquí
          // se hiciera "await", sin señal la pantalla quedaría congelada en "Procesando..."
          // para siempre, aunque la venta ya esté guardada — y el vendedor la registraría
          // dos veces. Por eso NO se espera: se deja sincronizando en segundo plano.
          batch.commit()
              .then(() => { console.log('Venta sincronizada con el servidor.'); })
              .catch(err => { console.warn('Venta guardada localmente; se sincronizará luego.', err); });

          // Sin conexión no se aplican reglas limitadas (ver arriba): no hay uso que registrar.

          return { venta: ventaDataToSave, productos: itemsVenta, vaciosDevueltosPorTipo: ventaDataToSave.vaciosDevueltosPorTipo, _guardadaLocal: true };

      } else {
            if (!_runTransaction) throw new Error("Dependencia crítica 'runTransaction' no disponible.");
            console.log("Modo Online: Usando Transaction");

            try {
                const savedData = await _runTransaction(_db, async (transaction) => {
                    const clientDoc = await transaction.get(clientRef);
                    if (!clientDoc.exists()) throw "El cliente no existe.";
                    // Promociones de uso limitado: verificar que sigan disponibles (lectura)
                    const _acCtx = (_idsLimitadas.length && window.acUsoTxLeer)
                        ? await window.acUsoTxLeer(transaction, _ventaActual.cliente.id, _idsLimitadas) : null;
                    const invRefs = [];
                    for (const p of prodsParaGuardar) {
                        const ref = _doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, p.id);
                        invRefs.push({ id: p.id, ref: ref, qty: p.totalUnidadesVendidas || 0, presentacion: p.presentacion });
                  }
                    const invDocs = await Promise.all(invRefs.map(item => transaction.get(item.ref)));
                    
                    let totalVenta = 0;
                    const itemsVenta = [];
                    const vaciosChanges = {};

                    invRefs.forEach((item, index) => {
                        const invDoc = invDocs[index];
                        if (!invDoc.exists()) throw new Error(`Producto ${item.presentacion} no existe en inventario.`);
                        
                        const currentStock = invDoc.data().cantidadUnidades || 0;
                        if (currentStock < item.qty) {
                            throw new Error(`Stock insuficiente para ${item.presentacion}. Disponible: ${currentStock}, Solicitado: ${item.qty}`);
                        }
                        const _apartOn = _comprometidoVentas[item.id] || 0;
                        if (item.qty > 0 && _apartOn > 0 && (currentStock - _apartOn) < item.qty) {
                            throw new Error(`Stock de ${item.presentacion} reservado por pedidos de pre-venta. Disponible para venta: ${Math.max(0, currentStock - _apartOn)} und, solicitado: ${item.qty} und.`);
                        }

                        const p = prodsParaGuardar.find(prod => prod.id === item.id);
                        if (item.qty > 0) {
                            const _updOn = { cantidadUnidades: currentStock - item.qty };
                            if (p && p.manejaModelos && p.modelosDistribucion) {
                                const _newMod = { ...(invDoc.data().modelosStock || {}) };
                                for (const _m in p.modelosDistribucion) _newMod[_m] = Math.max(0, (_newMod[_m] || 0) - (p.modelosDistribucion[_m] || 0));
                                _updOn.modelosStock = _newMod;
                            }
                            transaction.update(item.ref, _updOn);
                        }
                        const precios = p.precios || { und: p.precioPorUnidad || 0 };
                      const sub = (precios.cj || 0) * (p.cantCj || 0) + (precios.paq || 0) * (p.cantPaq || 0) + (precios.und || 0) * (p.cantUnd || 0);
                      totalVenta += sub;

                      if (p.manejaVacios && p.tipoVacio) {
                          const tV = p.tipoVacio;
                          const cjV = p.cantCj || 0;
                          if (cjV > 0) vaciosChanges[tV] = (vaciosChanges[tV] || 0) + cjV;
                      }

                        if (item.qty > 0) {
                            itemsVenta.push({
                               id: p.id, presentacion: p.presentacion, rubro: p.rubro??null, marca: p.marca??null, segmento: p.segmento??null,
                               precios: p.precios, ventaPor: p.ventaPor,
                               unidadesPorPaquete: p.unidadesPorPaquete, unidadesPorCaja: p.unidadesPorCaja,
                               cantidadVendida: { cj: p.cantCj||0, paq: p.cantPaq||0, und: p.cantUnd||0 },
                               totalUnidadesVendidas: p.totalUnidadesVendidas,
                               iva: p.iva??0, manejaVacios: p.manejaVacios||false, tipoVacio: p.tipoVacio||null, manejaModelos: p.manejaModelos||false, modelosDistribucion: p.modelosDistribucion||null,
                               descuentoAC: p._acDescuento || null, preciosOriginales: p._acPreciosOriginales || null
                            });
                      }
                  });

                  for (const tV in _ventaActual.vaciosDevueltosPorTipo) {
                      const dev = _ventaActual.vaciosDevueltosPorTipo[tV] || 0;
                      if (dev > 0) vaciosChanges[tV] = (vaciosChanges[tV] || 0) - dev;
                  }

                    if (Object.values(vaciosChanges).some(c => c !== 0)) {
                        const cliData = clientDoc.data();
                      const sVac = cliData.saldoVacios || {};
                      for (const tV in vaciosChanges) {
                          const ch = vaciosChanges[tV];
                          if (ch !== 0) sVac[tV] = (sVac[tV] || 0) + ch;
                      }
                      transaction.update(clientRef, { saldoVacios: sVac }); window.invalidarClientes?.();
                  }

                  // Acuerdo Comercial: descuento sobre el TOTAL de la factura
                  const _dt2 = aplicarDescuentoTotal(totalVenta);
                  _acReglaTotalUsada = _dt2.reglaId;
                  const ventaDataToSave = {
                      clienteId: _ventaActual.cliente.id,
                      clienteNombre: _ventaActual.cliente.nombreComercial || _ventaActual.cliente.nombrePersonal,
                      clienteNombrePersonal: _ventaActual.cliente.nombrePersonal,
                      fecha: new Date(),
                      total: _dt2.total,
                      totalSinDescuento: _dt2.pct > 0 ? totalVenta : null,
                      descuentoTotalAC: _dt2.pct > 0 ? { porcentaje: _dt2.pct, reglaId: _dt2.reglaId } : null,
                      productos: itemsVenta,
                      vaciosDevueltosPorTipo: _ventaActual.vaciosDevueltosPorTipo,
                      origen: "online",
                      tipoOperacion: tipoOperacion
                  };
                  
                  transaction.set(ventaRef, ventaDataToSave);
                  // Consumir la promoción en la MISMA transacción que la venta
                  if (_acCtx && window.acUsoTxEscribir) window.acUsoTxEscribir(transaction, _acCtx);
                  
                  return { venta: ventaDataToSave, productos: itemsVenta, vaciosDevueltosPorTipo: ventaDataToSave.vaciosDevueltosPorTipo }; 
              });
                _acReglaTotalUsada = null;
                return savedData;
            } catch (e) {
                if (e && e.message === 'AC_AGOTADA') {
                    throw new Error(`La promoción "${e.regla}" de este cliente ya fue usada (posiblemente en otra venta). Salga y vuelva a abrir la venta del cliente para continuar sin ella.`);
                }
                console.error("Transaction failed: ", e);
                throw e;
            }
        }
    }

    let _isSavingVenta = false; // Guardia contra doble-clic / doble-tap al guardar

    async function generarTicket() {
        if (!_ventaActual.cliente) { _showModal('Error', 'Selecciona cliente.'); return; }
        const prods = Object.values(_ventaActual.productos);
        const hayVac = Object.values(_ventaActual.vaciosDevueltosPorTipo).some(c => c > 0);
        if (prods.length === 0 && !hayVac) { _showModal('Error', 'Agrega productos o registra vacíos devueltos.'); return; }

        // Validar distribución de modelos completa
        const _faltanMod = prods.filter(p => {
            if (!p.manejaModelos) return false;
            const totU = p.totalUnidadesVendidas || 0;
            const d = p.modelosDistribucion;
            const sum = d ? Object.values(d).reduce((a, b) => a + (b || 0), 0) : 0;
            return totU > 0 && (!d || sum !== totU);
        });
        if (_faltanMod.length) { _showModal('Falta distribuir modelos', `Antes de guardar, distribuye los modelos de:<br><br>• ${_faltanMod.map(p => escHTML(p.presentacion)).join('<br>• ')}`); return; }

      const ticketBtn = document.getElementById('generarTicketBtn');

      _showModal('Confirmar Operación', '¿Guardar esta transacción?', async () => {
          // Si ya hay un guardado en curso, ignorar confirmaciones repetidas
          if (_isSavingVenta) return false;
          _isSavingVenta = true;
          if (ticketBtn) { ticketBtn.disabled = true; ticketBtn.classList.add('opacity-50', 'cursor-not-allowed'); }

          _showModal('Progreso', 'Guardando transacción...', null, '', null, false); 
          const hideProgress = () => { const pModal = document.getElementById('modalContainer'); if (pModal) pModal.classList.add('hidden'); };
          try {
                const savedData = await _processAndSaveVenta();
                hideProgress();
              
                setTimeout(() => {
                    showSharingOptions(
                        { cliente: _ventaActual.cliente, fecha: savedData.venta.fecha }, 
                        savedData.productos, 
                      savedData.vaciosDevueltosPorTipo, 
                      'Nota de Entrega',
                      () => {
                          // Sin conexión la venta queda guardada en el teléfono y sube sola
                          // después; se le dice al vendedor para que no la registre otra vez.
                          const _sinRed = !navigator.onLine || localStorage.getItem('manualOfflineMode') === 'true';
                          _showModal('Éxito',
                              _sinRed
                                  ? 'Operación registrada y ticket generado.<br><br><strong>Guardada en este dispositivo.</strong> Se enviará automáticamente al servidor cuando haya conexión. No la registres de nuevo.'
                                  : 'Operación registrada y ticket generado/compartido.',
                              showNuevaVentaView);
                      },
                      savedData.venta.tipoOperacion
                    );
                }, 300);

            } catch (saveError) {
                console.error("Error al guardar venta:", saveError);
                hideProgress();
                _showModal('Error', `Error al guardar la venta: ${escHTML(saveError.message || saveError)}`);
            } finally {
                _isSavingVenta = false;
                if (ticketBtn) { ticketBtn.disabled = false; ticketBtn.classList.remove('opacity-50', 'cursor-not-allowed'); }
            }
            return false; 
        }, 'Sí, Generar Ticket', null, true); 
    }

    window.showVentasTotalesView = showVentasTotalesView;
    function showVentasTotalesView() {
        if (_floatingControls) _floatingControls.classList.add('hidden');
        if (!window.ventasUI) { _showModal('Error', 'UI no cargada.'); return; }
        
        _mainContent.innerHTML = window.ventasUI.getSalesMenuTemplate();
        
        document.getElementById('ventasActualesBtn').addEventListener('click', showVentasActualesView);
        document.getElementById('cierreVentasBtn').addEventListener('click', showCierreSubMenuView);
        document.getElementById('backToVentasBtn').addEventListener('click', _showMainMenu);
    }

    function showVentasActualesView() {
        if (_floatingControls) _floatingControls.classList.add('hidden');
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4 w-full"> <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                <div class="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4"> 
                    ${window.Comun.cabeceraCard('Ventas Totales', 'Ventas y consignaciones de la jornada', 'backToVentasTotalesBtn')}<div class="flex gap-2 w-full md:w-auto">
                        <button id="descargarCierrePrevioBtn" class="flex-1 md:flex-none px-4 py-2 bg-green-600 text-white rounded-lg shadow-md hover:bg-green-700 transition font-bold flex items-center justify-center gap-1">
                            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                            Cierre Previo
                        </button> 
                    </div>
                </div>
                <div id="ventasListContainer" class="overflow-x-auto"><p class="text-center text-gray-500">Cargando...</p></div>
            </div></div>
        `;
        document.getElementById('backToVentasTotalesBtn').addEventListener('click', showVentasTotalesView);
        document.getElementById('descargarCierrePrevioBtn').addEventListener('click', handleDescargarCierrePrevio);
        renderVentasList();
  }

  // --- NUEVO MOTOR CRONOLÓGICO (Filtra las ventas después del Snapshot) ---
  async function calcularStockTeoricoExacto(userId, ventasActivas, obsequiosActivos) {
      await ensureHybridCacheLoaded();
        
        const AUDIT_SNAPSHOT_PATH = `artifacts/${_appId}/users/${userId}/config/auditoriaBaseSnapshot`;
        let baseItems = [];
        let fechaCargaInicial = new Date(0);
        
        const snapshotDoc = await _getDoc(_doc(_db, AUDIT_SNAPSHOT_PATH));
        if (snapshotDoc.exists()) {
            const data = snapshotDoc.data();
            baseItems = data.inventario || [];
            fechaCargaInicial = data.fecha?.toDate ? data.fecha.toDate() : new Date(data.fecha);
        }

        // Si el snapshot no trae fecha utilizable se parte del origen del tiempo:
        // así la consulta nunca falla y se comporta como antes (sin filtro).
        if (!(fechaCargaInicial instanceof Date) || isNaN(fechaCargaInicial.getTime())) fechaCargaInicial = new Date(0);

        const [rSnapFull, cSnapFull, cierresSnapFull] = await Promise.all([
            _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/recargas`)),
            _getDocs(_collection(_db, `artifacts/${_appId}/users/${userId}/historial_correcciones`)),
            _getDocs(_query(_collection(_db, `artifacts/${_appId}/users/${userId}/cierres`),
                            _where('fecha', '>=', fechaCargaInicial)))
        ]);

        const recargas = rSnapFull.docs.map(d => d.data()).filter(r => (r.fecha?.toDate ? r.fecha.toDate() : new Date(r.fecha)) >= fechaCargaInicial);
        const correcciones = cSnapFull.docs.map(d => d.data()).filter(c => (c.fecha?.toDate ? c.fecha.toDate() : new Date(c.fecha)) >= fechaCargaInicial);
        const cierresPasados = cierresSnapFull.docs.map(d => d.data()).filter(c => (c.fecha?.toDate ? c.fecha.toDate() : new Date(c.fecha)) >= fechaCargaInicial);

      const ventasPostSnapshot = ventasActivas.filter(v => {
          const dObj = v.fecha?.toDate ? v.fecha.toDate() : new Date(v.fecha);
          return dObj >= fechaCargaInicial;
      });

      const obsequiosPostSnapshot = obsequiosActivos.filter(o => {
          const dObj = o.fecha?.toDate ? o.fecha.toDate() : new Date(o.fecha);
          return dObj >= fechaCargaInicial;
        });

        const cargaInicialExcelMap = new Map(); 

        baseItems.forEach(item => { 
            cargaInicialExcelMap.set(item.productoId || item.id, item.cantidadUnidades || 0); 
        });

        recargas.forEach(r => {
            (r.detalles || []).forEach(d => {
                cargaInicialExcelMap.set(d.productoId, (cargaInicialExcelMap.get(d.productoId) || 0) + (d.diferenciaUnidades || 0));
          });
      });

      correcciones.forEach(c => {
          if (c.tipoAjuste === 'LIMPIEZA_PROFUNDA') return;
          (c.detalles || []).forEach(d => {
              const ajuste = d.ajusteBase !== undefined ? d.ajusteBase : (d.ajuste !== undefined ? d.ajuste : (d.diferenciaUnidades || d.diferencia || 0));
              if (d.productoId && d.productoId !== 'ALL') {
                    cargaInicialExcelMap.set(d.productoId, (cargaInicialExcelMap.get(d.productoId) || 0) + ajuste);
                }
          });
      });

      cierresPasados.forEach(c => {
          (c.ventas || []).forEach(v => {
              (v.productos || []).forEach(vp => {
                  cargaInicialExcelMap.set(vp.id, (cargaInicialExcelMap.get(vp.id) || 0) - (vp.totalUnidadesVendidas || 0));
              });
          });
          (c.obsequios || []).forEach(o => {
              const pMaster = _masterCatalogCache[o.productoId] || { unidadesPorCaja: 1 };
              const factor = o.unidadesPorCaja || pMaster.unidadesPorCaja || 1;
              cargaInicialExcelMap.set(o.productoId, (cargaInicialExcelMap.get(o.productoId) || 0) - ((o.cantidadCajas || 0) * factor));
          });
      });

      const cargaParaExcel = [];
      cargaInicialExcelMap.forEach((qty, pId) => {
          if (qty > 0 || ventasPostSnapshot.some(v => v.productos.some(vp => vp.id === pId)) || obsequiosPostSnapshot.some(o => o.productoId === pId)) {
              const pMaster = _masterCatalogCache[pId] || {};
              cargaParaExcel.push({
                  productoId: pId,
                  presentacion: pMaster.presentacion || 'Desconocido',
                  rubro: pMaster.rubro || 'SIN RUBRO',
                  segmento: pMaster.segmento || 'SIN SEGMENTO',
                  marca: pMaster.marca || 'S/M',
                  cantidadUnidades: qty
              });
          }
      });

      return { cargaParaExcel, ventasPostSnapshot, obsequiosPostSnapshot };
  }

  async function handleDescargarCierrePrevio() {
      _showModal('Progreso', 'Calculando y Generando Cierre Previo (Excel)...');
      try {
            const ventasSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${_userId}/ventas`)); 
            const ventas = ventasSnap.docs.map(d => ({ id: d.id, ...d.data() }));
            const obsequiosSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${_userId}/obsequios_entregados`));
            const obsequios = obsequiosSnap.docs.map(d => ({ id: d.id, ...d.data() }));

            const { cargaParaExcel } = await calcularStockTeoricoExacto(_userId, ventas, obsequios);

          // vendedorInfo SIEMPRE (antes dependía de userRole==='user', que tras la
          // normalización a 'vendedor' nunca se cumplía y dejaba el cierre sin nombre)
          let vendedorInfo = { userId: _userId };
            try {
                 const uDoc = await _getDoc(_doc(_db, "users", _userId)); 
                 const uData = uDoc.exists() ? uDoc.data() : {};
                 vendedorInfo = { userId: _userId, nombre: uData.nombre || '', apellido: uData.apellido || '', camion: uData.camion || '', email: uData.email || '' };
            } catch (e) { console.error('Ventas: no se pudieron leer los datos del vendedor; la venta se registra sin ellos.', e); }

            const fechaCierre = new Date();
            let obsequiosTotal = 0;
            obsequios.forEach(o => {
                 const p = _masterCatalogCache[o.productoId] || {};
                 obsequiosTotal += (o.cantidadCajas || 0) * (p.precios?.cj || 0);
            });
          
          const cierreDataForExport = { 
               fecha: { toDate: () => fechaCierre }, 
               ventas: ventas.map(({id, ...rest}) => rest), 
               obsequios: obsequios.map(({id, ...rest}) => rest),
               total: ventas.reduce((s, v) => s + (v.total || 0), 0) + obsequiosTotal,
               cargaInicialInventario: cargaParaExcel,
               vendedorInfo: vendedorInfo
          }; 

            if (window.dataModule?.exportSingleClosingToExcel) {
                await window.dataModule.exportSingleClosingToExcel(cierreDataForExport, true); 
                document.getElementById('modalContainer')?.classList.add('hidden');
            } else { throw new Error("Módulo de reportes no cargado."); }
      } catch(e) { _showModal('Error', `Fallo al generar Cierre Previo: ${escHTML(e.message)}`); }
  }

    function renderVentasList() {
        const cont = document.getElementById('ventasListContainer'); if (!cont) return;
        const vRef = _collection(_db, `artifacts/${_appId}/users/${_userId}/ventas`); const q = _query(vRef);
        
        const unsub = _onSnapshot(q, (snap) => {
            _ventasGlobal = snap.docs.map(d => ({ id: d.id, ...d.data() })); 
            _ventasGlobal.sort((a,b) => (b.fecha?.toDate()??0) - (a.fecha?.toDate()??0));
          
          cont.innerHTML = window.ventasUI.getSalesListTemplate(_ventasGlobal);
            
        }, (err) => { 
            if (err.code === 'permission-denied' || err.code === 'unauthenticated') return;
            console.error("Error lista ventas:", err); 
          if(cont) cont.innerHTML = `<p class="text-red-500">Error al cargar.</p>`; 
        });
        
        _activeListeners.push(unsub);
    }

    function showCierreSubMenuView() {
         _mainContent.innerHTML = window.ventasUI.getClosingMenuTemplate();
         
        document.getElementById('verCierreBtn').addEventListener('click', showVerCierreView);
        document.getElementById('ejecutarCierreBtn').addEventListener('click', ejecutarCierre); 
        document.getElementById('backToVentasTotalesBtn').addEventListener('click', showVentasTotalesView);
    }

    // --- NUEVO SISTEMA DE VISTA PREVIA FULL SCREEN (TABS POR HOJAS) ---
    async function showVerCierreView() {
        _showModal('Progreso', 'Generando vista previa interactiva...');
        try {
            const ventasSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${_userId}/ventas`));
            const ventas = ventasSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            const obsequiosSnap = await _getDocs(_collection(_db, `artifacts/${_appId}/users/${_userId}/obsequios_entregados`));
            const obsequios = obsequiosSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

            if (ventas.length === 0 && obsequios.length === 0) { 
                _showModal('Aviso', 'No hay ventas ni obsequios registrados.'); 
                return; 
            }

            const { cargaParaExcel, ventasPostSnapshot, obsequiosPostSnapshot } = await calcularStockTeoricoExacto(_userId, ventas, obsequios);

            if (!window.dataModule?._processSalesDataForModal) throw new Error("Módulo de datos no disponible.");

            // Extraemos finalData para obtener los subtotales por rubro
            const { clientData, grandTotalValue, sortedClients, finalProductOrder, vaciosMovementsPorTipo, finalData } = 
                await window.dataModule._processSalesDataForModal(ventasPostSnapshot, obsequiosPostSnapshot, cargaParaExcel, _userId);

            const enrichedProductOrder = finalProductOrder.map(p => {
                const liveProd = _inventarioCache.find(inv => inv.id === p.id);
                return liveProd ? { ...p, ventaPor: liveProd.ventaPor, unidadesPorCaja: liveProd.unidadesPorCaja, unidadesPorPaquete: liveProd.unidadesPorPaquete } : p;
            });

            // Agrupar por Rubro para las pestañas
            const rubrosMap = {};
            enrichedProductOrder.forEach(p => {
                const r = p.rubro || 'SIN RUBRO';
                if(!rubrosMap[r]) rubrosMap[r] = [];
                rubrosMap[r].push(p);
            });
            const rubrosKeys = Object.keys(rubrosMap).sort();

            // Info Vendedor
            let vendedorInfo = { userId: _userId };
            try {
                 const uDoc = await _getDoc(_doc(_db, "users", _userId));
                 const uData = uDoc.exists() ? uDoc.data() : {};
                 vendedorInfo = { userId: _userId, nombre: uData.nombre || '', apellido: uData.apellido || '', camion: uData.camion || '', email: uData.email || '' };
            } catch (e) { console.error('Ventas: no se pudieron leer los datos del vendedor; la venta se registra sin ellos.', e); }
            let vNameModal = vendedorInfo.nombre || 'Desconocido';
            if(!vendedorInfo.nombre && vendedorInfo.userId && window._usersMapCache && window._usersMapCache.has(vendedorInfo.userId)){
                 vNameModal = window._usersMapCache.get(vendedorInfo.userId).nombre;
            }
            const fechaCierreStr = new Date().toLocaleString('es-ES', { timeZone: 'America/Caracas' });

            const overlayId = 'fullScreenPreviewOverlay';
            const existing = document.getElementById(overlayId);
            if(existing) existing.remove();

            const overlay = document.createElement('div');
            overlay.id = overlayId;
            overlay.className = 'fixed inset-0 z-[9999] bg-gray-100 flex flex-col overflow-hidden animate-fade-in font-sans';
            overlay.innerHTML = `<style>.hide-scrollbar::-webkit-scrollbar { display: none; } .hide-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }</style>`;

            let html = `
                <div class="bg-gray-800 text-white p-3 sm:p-4 flex justify-between items-center shadow-md shrink-0">
                    <div>
                        <h2 class="text-lg sm:text-xl font-bold uppercase tracking-wider">Vista Previa de Cierre</h2>
                        <p class="text-xs sm:text-sm text-gray-300">Vend: ${escHTML(vNameModal)} ${escHTML(vendedorInfo.apellido||'')} | Camión: ${escHTML(vendedorInfo.camion||'N/A')}</p>
                    </div>
                    <button id="closePreviewOverlayBtn" class="bg-red-600 hover:bg-red-700 text-white px-3 sm:px-4 py-1.5 sm:py-2 rounded shadow font-bold transition-colors">Cerrar</button>
                </div>
            `;

            const sheets = [{ id: 'tab-consolidado', name: 'Consolidado', type: 'summary' }];
            rubrosKeys.forEach((r, i) => sheets.push({ id: `tab-rubro-${i}`, name: r, type: 'rubro', rubroKey: r, prods: rubrosMap[r] }));
            sheets.push({ id: 'tab-vacios', name: 'Vacíos', type: 'vacios' });

            html += `<div class="bg-white border-b border-gray-300 flex overflow-x-auto shrink-0 hide-scrollbar shadow-sm">`;
            sheets.forEach((s, i) => {
                const activeCls = i === 0 ? 'border-b-4 border-blue-600 text-blue-800 font-bold bg-blue-50' : 'text-gray-600 hover:bg-gray-50 font-medium';
                html += `<button data-target="${escHTML(s.id)}" class="preview-tab-btn px-4 sm:px-5 py-2.5 sm:py-3 whitespace-nowrap text-xs sm:text-sm uppercase tracking-wide transition-colors ${activeCls}">${escHTML(s.name)}</button>`;
            });
            html += `</div>`;

            html += `<div class="flex-1 overflow-auto bg-gray-50 p-1 sm:p-4 hide-scrollbar" style="-webkit-overflow-scrolling: touch;">`;

            sheets.forEach((sheet, index) => {
                const isHidden = index === 0 ? '' : 'hidden';
                html += `<div id="${escHTML(sheet.id)}" class="preview-sheet ${isHidden} bg-white rounded shadow-md border border-gray-200 h-full flex flex-col overflow-hidden">`;

                if (sheet.type === 'vacios') {
                    // --- VISTA DE VACÍOS (Mantiene lógica anterior) ---
                    const TIPOS_VACIO_GLOBAL = window.TIPOS_VACIO_GLOBAL || ["1/4 - 1/3", "ret 350 ml", "ret 1.25 Lts"];
                    const cliVacios = Object.keys(vaciosMovementsPorTipo || {}).filter(cli =>
                        TIPOS_VACIO_GLOBAL.some(t => ((vaciosMovementsPorTipo[cli][t]?.entregados || 0) > 0 || (vaciosMovementsPorTipo[cli][t]?.devueltos || 0) > 0))
                    ).sort();

                    if (cliVacios.length > 0) {
                        html += `
                        <div class="p-3 sm:p-4 bg-gray-50 border-b border-gray-200 shrink-0">
                            <h3 class="text-base sm:text-lg font-bold text-gray-800 uppercase tracking-wide">Resumen de Envases (Vacíos)</h3>
                        </div>
                        <div class="flex-1 overflow-auto hide-scrollbar">
                            <table class="min-w-full bg-white text-xs sm:text-sm">
                                <thead class="bg-gray-800 text-white sticky top-0 z-10 shadow-sm">
                                    <tr>
                                        <th class="py-2.5 px-2 sm:px-4 text-left font-semibold uppercase min-w-[120px] max-w-[120px] sm:min-w-[150px] sm:max-w-none truncate text-white">Cliente</th>
                                        <th class="py-2.5 px-2 sm:px-4 text-center font-semibold uppercase text-white">Tipo</th>
                                        <th class="py-2.5 px-2 sm:px-4 text-center font-semibold uppercase text-white">Entreg.</th>
                                        <th class="py-2.5 px-2 sm:px-4 text-center font-semibold uppercase text-white">Devuel.</th>
                                        <th class="py-2.5 px-2 sm:px-4 text-center font-semibold uppercase text-white">Pendiente</th>
                                    </tr>
                                </thead>
                                <tbody class="divide-y divide-gray-200">`;
                        cliVacios.forEach(cli => {
                            const movs = vaciosMovementsPorTipo[cli];
                            TIPOS_VACIO_GLOBAL.forEach(t => {
                                const mov = movs[t];
                                if (mov && (mov.entregados > 0 || mov.devueltos > 0)) {
                                    const neto = mov.entregados - mov.devueltos;
                                    const nClass = neto > 0 ? 'text-red-600 font-bold bg-red-50' : (neto < 0 ? 'text-green-600 font-bold bg-green-50' : 'text-gray-500');
                                    html += `
                                    <tr class="hover:bg-gray-50 transition-colors">
                                        <td class="py-2 sm:py-3 px-2 sm:px-4 text-gray-800 font-medium min-w-[120px] max-w-[120px] sm:min-w-[150px] sm:max-w-none truncate" title="${escHTML(cli)}">${escHTML(cli)}</td>
                                        <td class="py-2 sm:py-3 px-2 sm:px-4 text-center text-gray-600 whitespace-nowrap">${escHTML(t)}</td>
                                        <td class="py-2 sm:py-3 px-2 sm:px-4 text-center font-semibold text-gray-700">${escHTML(mov.entregados)}</td>
                                        <td class="py-2 sm:py-3 px-2 sm:px-4 text-center font-semibold text-gray-700">${escHTML(mov.devueltos)}</td>
                                        <td class="py-2 sm:py-3 px-2 sm:px-4 text-center whitespace-nowrap ${nClass}">${neto > 0 ? '+'+neto : neto}</td>
                                    </tr>`;
                                }
                            });
                        });
                        html += `</tbody></table></div>`;
                    } else {
                        html += `<div class="p-8 text-center text-gray-500 font-medium">No hay movimientos de vacíos registrados.</div>`;
                    }

                } else if (sheet.type === 'summary') {
                    // --- VISTA CONSOLIDADA (SIN PRODUCTOS) ---
                    html += `
                        <div class="flex-1 overflow-auto hide-scrollbar">
                            <table class="min-w-full text-sm sm:text-base border-collapse">
                                <thead class="bg-gray-200 sticky top-0 z-30 shadow-sm">
                                    <tr>
                                        <th class="p-4 border-b border-gray-300 text-left uppercase tracking-wider text-gray-700 font-bold">Cliente</th>
                                        <th class="p-4 border-b border-gray-300 text-right uppercase tracking-wider text-gray-700 font-bold w-40">Total Venta ($)</th>
                                    </tr>
                                </thead>
                                <tbody class="divide-y divide-gray-200">`;

                    sortedClients.forEach(cli => {
                        const cCli = clientData[cli];
                        let rowClass = 'hover:bg-blue-50';
                        if (cCli.isObsequioRow) rowClass = 'bg-blue-100 hover:bg-blue-200 text-blue-900';
                        if (cCli.isConsignacionRow) rowClass = 'bg-orange-50 hover:bg-orange-100 text-orange-900';

                        html += `<tr class="${rowClass} transition-colors">
                            <td class="p-4 border-b border-gray-100 font-bold text-gray-800">${escHTML(cli)}</td>
                            <td class="p-4 border-b border-gray-100 text-right font-black text-blue-700">$${cCli.totalValue.toFixed(2)}</td>
                        </tr>`;
                    });

                    html += `</tbody>
                            <tfoot class="bg-gray-200 sticky bottom-0 z-30 font-black shadow-[0_-1px_0_0_#d1d5db]">
                                <tr>
                                    <td class="p-4 border-t border-gray-300 uppercase">Totales Jornada</td>
                                    <td class="p-4 border-t border-gray-300 text-right text-lg">$${grandTotalValue.toFixed(2)}</td>
                                </tr>
                            </tfoot>
                        </table></div>`;

                } else {
                    // --- VISTA DE RUBRO ESPECÍFICO ---
                    const rubroData = finalData.rubros[sheet.rubroKey];
                    
                    html += `<div class="flex-1 overflow-auto hide-scrollbar" style="-webkit-overflow-scrolling: touch;">
                        <table class="min-w-full text-[11px] sm:text-sm border-collapse">
                            <thead class="bg-gray-200 sticky top-0 z-30 shadow-sm">
                                <tr>
                                    <th class="p-1.5 sm:p-3 border-b border-gray-300 sticky left-0 z-40 bg-gray-200 min-w-[120px] max-w-[120px] sm:min-w-[150px] sm:max-w-none w-[120px] sm:w-auto truncate text-left uppercase tracking-wider text-gray-700 shadow-[1px_0_0_0_#d1d5db]">Cliente</th>`;

                    sheet.prods.forEach(p => {
                        html += `<th class="p-1.5 sm:p-3 border-b border-gray-300 whitespace-nowrap uppercase tracking-wider text-gray-700 align-bottom" title="${escHTML(p.marca||'')} - ${escHTML(p.segmento||'')}">
                            <div class="flex flex-col items-center justify-end h-full">
                                <span class="text-[8px] sm:text-[10px] text-gray-400 font-semibold leading-none mb-0.5">${escHTML(p.segmento || 'S/S')}</span>
                                <span class="text-[9px] sm:text-[11px] text-gray-500 font-bold leading-none mb-1">${escHTML(p.marca || 'S/M')}</span>
                                <span>${escHTML(p.presentacion)}</span>
                            </div>
                        </th>`;
                    });

                    html += `<th class="p-1.5 sm:p-3 border-b border-gray-300 sticky right-0 z-40 bg-gray-200 text-right uppercase tracking-wider text-gray-700 shadow-[-1px_0_0_0_#d1d5db]">Sub-Total</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-gray-200">`;

                    sortedClients.forEach(cli => {
                        const cCliInRubro = rubroData.clients[cli];
                        if (!cCliInRubro) return; // Si el cliente no tiene nada en este rubro, saltar

                        let rowClass = 'hover:bg-blue-50';
                        if (cCliInRubro.isObsequioRow) rowClass = 'bg-blue-100 hover:bg-blue-200 text-blue-900';
                        if (cCliInRubro.isConsignacionRow) rowClass = 'bg-orange-50 hover:bg-orange-100 text-orange-900';

                        html += `<tr class="${rowClass} transition-colors">
                            <td class="p-1.5 sm:p-3 border-b border-gray-200 font-bold bg-white sticky left-0 z-20 min-w-[120px] max-w-[120px] sm:min-w-[150px] sm:max-w-none w-[120px] sm:w-auto truncate shadow-[1px_0_0_0_#e5e7eb]" title="${escHTML(cli)}">${escHTML(cli)}</td>`;

                        sheet.prods.forEach(p => {
                            const qU = cCliInRubro.products[p.id] || 0;
                            const qtyDisplay = window.dataModule.getDisplayQty(qU, p);
                            let suffix = cCliInRubro.isObsequioRow && qU > 0 ? ` <span class="text-[9px] text-blue-600 font-black ml-0.5">(R)</span>` : '';
                            let dQ = qU > 0 ? (typeof qtyDisplay.value === 'number' ? `${escHTML(qtyDisplay.value)} ${escHTML(qtyDisplay.unit)}` : escHTML(qtyDisplay.value)) + suffix : '';
                            let cellClass = qU > 0 ? 'font-bold text-gray-900' : 'text-gray-400';
                            html += `<td class="p-1.5 sm:p-3 border-b border-gray-200 text-center whitespace-nowrap ${cellClass}">${dQ}</td>`;
                        });

                        // Aquí mostramos el SUBTOTAL del rubro para este cliente
                        html += `<td class="p-1.5 sm:p-3 border-b border-gray-200 text-right font-black bg-white sticky right-0 z-20 shadow-[-1px_0_0_0_#e5e7eb]">$${cCliInRubro.totalValue.toFixed(2)}</td>
                        </tr>`;
                    });

                    html += `</tbody>
                            <tfoot class="bg-gray-200 sticky bottom-0 z-30 font-black shadow-[0_-1px_0_0_#d1d5db]">
                                <tr>
                                    <td class="p-1.5 sm:p-3 border-t border-gray-300 sticky left-0 z-40 bg-gray-200 uppercase shadow-[1px_0_0_0_#d1d5db] min-w-[120px] max-w-[120px] sm:min-w-[150px] sm:max-w-none w-[120px] sm:w-auto truncate" title="Totales">Totales Rubro</td>`;

                    sheet.prods.forEach(p => {
                        const tQ = rubroData.productTotals[p.id]?.totalSold || 0;
                        const qtyDisplay = window.dataModule.getDisplayQty(tQ, p);
                        let dT = tQ > 0 ? (typeof qtyDisplay.value === 'number' ? `${qtyDisplay.value} ${qtyDisplay.unit}` : qtyDisplay.value) : '';
                        html += `<td class="p-1.5 sm:p-3 border-t border-gray-300 text-center whitespace-nowrap text-blue-800">${escHTML(dT)}</td>`;
                    });

                    html += `<td class="p-1.5 sm:p-3 border-t border-gray-300 text-right sticky right-0 z-40 bg-gray-200 shadow-[-1px_0_0_0_#d1d5db]">$${rubroData.totalValue.toFixed(2)}</td>
                                </tr>
                            </tfoot>
                        </table></div>`;
                }
                html += `</div>`;
            });

            html += `</div>`;
            overlay.insertAdjacentHTML('beforeend', html);
            document.body.appendChild(overlay);

            const m = document.getElementById('modalContainer');
            if (m) m.classList.add('hidden');

            overlay.querySelector('#closePreviewOverlayBtn').addEventListener('click', () => overlay.remove());

            overlay.querySelectorAll('.preview-tab-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    overlay.querySelectorAll('.preview-tab-btn').forEach(b => {
                        b.classList.remove('border-b-4', 'border-blue-600', 'text-blue-800', 'font-bold', 'bg-blue-50');
                        b.classList.add('text-gray-600', 'font-medium');
                    });
                    overlay.querySelectorAll('.preview-sheet').forEach(s => s.classList.add('hidden'));
                    e.target.classList.add('border-b-4', 'border-blue-600', 'text-blue-800', 'font-bold', 'bg-blue-50');
                    e.target.classList.remove('text-gray-600', 'font-medium');
                    overlay.querySelector(`#${e.target.getAttribute('data-target')}`).classList.remove('hidden');
                });
            });

        } catch (error) { 
            console.error("Error generando detalle:", error); 
            _showModal('Error', `No se pudo generar la vista previa: ${escHTML(error.message)}`); 
        }
    }

  async function ejecutarCierre() {
      // Verificar consignaciones activas antes de cerrar
      const ventasRef2 = _collection(_db, `artifacts/${_appId}/users/${_userId}/ventas`);
      const snapCheck = await _getDocs(ventasRef2);
      const consignacionesActivas = snapCheck.docs.filter(d => d.data().tipoOperacion === 'consignacion');
      const totalConsig = consignacionesActivas.reduce((s, d) => s + (d.data().total || 0), 0);

      const msgCierre = consignacionesActivas.length > 0
          ? `Tienes <strong>${consignacionesActivas.length} consignación(es) activa(s)</strong> por un total de <strong>$${totalConsig.toFixed(2)}</strong> que también serán incluidas en el cierre.<br><br>Se generará el reporte y se limpiará la jornada. ¿Deseas continuar?`
          : 'Se generará el reporte y se limpiará la jornada para iniciar una nueva. ¿Deseas continuar?';

      _showModal('Confirmar Cierre Definitivo', msgCierre, async () => {
          _showModal('Progreso', 'Guardando reporte de cierre y limpiando jornada...', null, '', null, false);
          try {
                const ventasRef = _collection(_db, `artifacts/${_appId}/users/${_userId}/ventas`); 
                const ventasSnap = await _getDocs(ventasRef); 
                const ventas = ventasSnap.docs.map(d=>({id: d.id, ...d.data()}));
              
                const obsequiosRef = _collection(_db, `artifacts/${_appId}/users/${_userId}/obsequios_entregados`);
                const obsequiosSnap = await _getDocs(obsequiosRef);
                const obsequios = obsequiosSnap.docs.map(d => ({id: d.id, ...d.data()}));

                if (ventas.length === 0 && obsequios.length === 0) { _showModal('Aviso', 'No hay ventas activas ni obsequios para cerrar.'); return false; }


              const { cargaParaExcel, ventasPostSnapshot, obsequiosPostSnapshot } = await calcularStockTeoricoExacto(_userId, ventas, obsequios);


              _showModal('Progreso', 'Generando Reporte y Finalizando...');

              let vendedorInfo = { userId: _userId };
                try {
                    const uDoc = await _getDoc(_doc(_db, "users", _userId)); 
                    vendedorInfo = uDoc.exists() ? { userId:_userId, nombre:uDoc.data().nombre||'', apellido:uDoc.data().apellido||'', camion:uDoc.data().camion||'', email:uDoc.data().email||'' } : { userId: _userId };
                } catch (e) { console.error('Ventas: no se pudieron leer los datos del vendedor; la venta se registra sin ellos.', e); }

                const fechaCierre = new Date();
                let obsequiosTotal = 0;
                obsequiosPostSnapshot.forEach(o => { obsequiosTotal += (o.cantidadCajas || 0) * (_masterCatalogCache[o.productoId]?.precios?.cj || 0); });
                
                const cierreData = { 
                   fecha: fechaCierre, 
                   ventas: ventasPostSnapshot.map(({id,...r})=>r), 
                   obsequios: obsequiosPostSnapshot.map(({id,...r})=>r),
                   total: ventasPostSnapshot.reduce((s,v)=>s+(v.total||0),0) + obsequiosTotal,
                  cargaInicialInventario: cargaParaExcel, 
                  vendedorInfo: vendedorInfo 
              }; 

              if (window.dataModule?.exportSingleClosingToExcel) await window.dataModule.exportSingleClosingToExcel({ ...cierreData, fecha: { toDate: () => fechaCierre } });
                
              // Operaciones del cierre: el registro del cierre + borrar ventas, obsequios y
              // los pedidos de pre-venta ya cerrados. Un lote de Firestore admite 500
              // operaciones; con jornadas grandes el cierre fallaba entero.
              const opsBorrar = [];
                ventasPostSnapshot.forEach(v => { opsBorrar.push(_doc(ventasRef, v.id)); });
                obsequiosPostSnapshot.forEach(o => { opsBorrar.push(_doc(obsequiosRef, o.id)); });

                // Limpiar los PEDIDOS de pre-venta cuyas VENTAS se están cerrando en este cierre.
                // Se cierra exactamente el pedido que generó cada venta de preventa incluida,
                // evitando dejar pedidos o ventas huérfanas.
                try {
                    const pedidoIdsCerrados = new Set(
                        ventasPostSnapshot
                            .filter(v => v.origen === 'preventa' && v.pedidoId)
                            .map(v => v.pedidoId)
                    );
                    if (pedidoIdsCerrados.size) {
                        const pedidosRef = _collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/preventa_pedidos`);
                        pedidoIdsCerrados.forEach(pid => { opsBorrar.push(_doc(pedidosRef, pid)); });
                    }
                } catch (ePed) { console.warn('No se pudieron limpiar pedidos de preventa en el cierre:', ePed); }

                const LOTE = 450;
                // Primer lote: el cierre junto con las primeras eliminaciones (atómico).
                // En una jornada normal (< 450 operaciones) todo va en este único lote.
                const batchLimp = _writeBatch(_db);
                batchLimp.set(_doc(_collection(_db, `artifacts/${_appId}/users/${_userId}/cierres`)), cierreData);
                opsBorrar.slice(0, LOTE).forEach(ref => batchLimp.delete(ref));
                await batchLimp.commit();
                // Lotes siguientes (solo jornadas muy grandes), con reintentos.
                for (let i = LOTE; i < opsBorrar.length; i += LOTE) {
                    const trozo = opsBorrar.slice(i, i + LOTE);
                    let ok = false;
                    for (let intento = 0; intento < 3 && !ok; intento++) {
                        try { const b = _writeBatch(_db); trozo.forEach(ref => b.delete(ref)); await b.commit(); ok = true; }
                        catch (eL) { console.warn('Cierre: reintentando limpieza de lote', eL); await new Promise(r => setTimeout(r, 1500)); }
                    }
                    if (!ok) throw new Error(`El cierre se guardó, pero quedaron ${opsBorrar.length - i} registros sin limpiar. NO repita el cierre: avise al administrador.`);
                }
                if (window.invalidarComprometidoCache) window.invalidarComprometidoCache();
                _showModal('Éxito', 'Cierre completado. La jornada se ha limpiado correctamente.', showVentasTotalesView);
                return true;

          } catch(e) { _showModal('Error', `Error al cerrar: ${escHTML(e.message)}`); return false; }
      }, 'Sí, Ejecutar Cierre', null, true);
  }

    async function ensureHybridCacheLoaded() {
        try {
            const [masterSnap, stockSnap] = await Promise.all([
                (window.getCatalogoSnapshot ? window.getCatalogoSnapshot() : _getDocs(_collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`))),
                _getDocs(_collection(_db, `artifacts/${_appId}/users/${_userId}/inventario`))
            ]);
            
            _masterCatalogCache = {};
            masterSnap.forEach(d => { _masterCatalogCache[d.id] = { id: d.id, ...d.data() }; });
            
            _userStockCache = {};
            stockSnap.forEach(d => { 
                const data = d.data();
                _userStockCache[d.id] = { cantidadUnidades: data.cantidadUnidades || 0, _legacyData: data };
          });
          
          mergeInventarioCache();

      } catch (err) {
          console.error("Error al cargar caché híbrido para edición:", err);
          throw err;
        }
    }

    window.showPastSaleOptions = function(ventaId, tipo = 'ticket') {
        const venta = _ventasGlobal.find(v => v.id === ventaId);

      if (!venta) { _showModal('Error', 'Venta no encontrada.'); return; }

      const productosFormateados = (venta.productos || []).map(p => ({
          ...p,
          cantidadVendida: p.cantidadVendida || { cj: 0, paq: 0, und: 0 },
          totalUnidadesVendidas: p.totalUnidadesVendidas || 0,
          precios: p.precios || { und: 0, paq: 0, cj: 0 }
      }));

      // PASO CLAVE: Leer de la db el tipo, si no existe asumir 'venta' a menos que el origen diga Consignacion
      const tipoOp = venta.tipoOperacion || (venta.origen === 'Consignación' ? 'consignacion' : 'venta');

      showSharingOptions(venta, productosFormateados, venta.vaciosDevueltosPorTipo || {}, tipo, showVentasActualesView, tipoOp);
  };


  function editVenta(ventaId) {
      const venta = _ventasGlobal.find(v => v.id === ventaId);
      if (!venta) { _showModal('Error', 'Venta no encontrada.'); return; }
      if (venta.origen === 'preventa') {
          _showModal('No permitido', 'Esta venta proviene de un <strong>pedido de Pre-Venta</strong>, por eso no se puede editar desde Ventas Totales. Para corregirla, usa <strong>\u201cAnular entrega\u201d</strong> en Pre-Venta \u2192 Estado del Pedido y vuelve a tomarla/entregarla.');
          return;
      }
       _originalVentaForEdit = JSON.parse(JSON.stringify(venta));
      showEditVentaView(venta);
    }
    
    function deleteVenta(ventaId) {
         const venta = _ventasGlobal.find(v => v.id === ventaId);

       if (!venta) { _showModal('Error', 'Venta no encontrada en la lista actual.'); return; }
       if (venta.origen === 'preventa') {
           _showModal('No permitido', 'Esta venta proviene de un <strong>pedido de Pre-Venta</strong>, por eso no se puede eliminar desde Ventas Totales. Para revertirla, usa <strong>\u201cAnular entrega\u201d</strong> en Pre-Venta \u2192 Estado del Pedido.');
           return;
       }

      _showModal('Confirmar Eliminación', `¿Eliminar venta de ${escHTML(venta.clienteNombre)}? <strong class="text-red-600">Esta acción revertirá el stock y el saldo de vacíos asociados a esta venta.</strong> ¿Continuar?`, async () => {
          _showModal('Progreso', 'Eliminando venta y ajustando datos...');
          try {
                const ventaRef = _doc(_db, `artifacts/${_appId}/users/${_userId}/ventas`, ventaId);
                const clienteRef = _doc(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/clientes`, venta.clienteId);

                if (!_runTransaction) throw new Error("Dependencia crítica 'runTransaction' no disponible.");

                await _runTransaction(_db, async (transaction) => {
                    const ventaDoc = await transaction.get(ventaRef);
                    const clienteDoc = await transaction.get(clienteRef);
                    if (!ventaDoc.exists()) throw new Error("La venta ya no existe.");

                  const ventaData = ventaDoc.data();
                  const productosVendidos = ventaData.productos || [];

                  const inventarioRefs = {};
                    const productoIds = productosVendidos.map(p => p.id).filter(id => id);
                    const inventarioDocsMap = new Map();
                    if (productoIds.length > 0) {
                        const uniqueProductIds = [...new Set(productoIds)];
                        const inventarioGetPromises = uniqueProductIds.map(id => {
                            const ref = _doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, id);
                            inventarioRefs[id] = ref;
                            return transaction.get(ref);
                        });
                        const inventarioDocs = await Promise.all(inventarioGetPromises);
                        inventarioDocs.forEach((docSnap, index) => {
                            inventarioDocsMap.set(uniqueProductIds[index], docSnap);
                        });
                  }

                  const nuevosSaldoVaciosCliente = { ...(clienteDoc.exists() ? clienteDoc.data().saldoVacios : {}) };
                  const ajustesInventario = [];
                  const ajustesVaciosNetos = {};

                  for (const productoVendido of productosVendidos) {
                      const unidadesARestaurar = productoVendido.totalUnidadesVendidas || 0;
                      if (unidadesARestaurar > 0) {
                          const productoInventarioRef = inventarioRefs[productoVendido.id];
                          if (productoInventarioRef) {
                              ajustesInventario.push({ ref: productoInventarioRef, cantidad: unidadesARestaurar, id: productoVendido.id, datosBackup: productoVendido });
                          }
                      }
                      if (productoVendido.manejaVacios && productoVendido.tipoVacio) {
                          const tipo = productoVendido.tipoVacio;
                          const cajasEntregadas = productoVendido.cantidadVendida?.cj || 0;
                          if (cajasEntregadas > 0) ajustesVaciosNetos[tipo] = (ajustesVaciosNetos[tipo] || 0) - cajasEntregadas;
                      }
                  }

                  const vaciosDevueltosEnVenta = ventaData.vaciosDevueltosPorTipo || {};
                  for (const tipo in vaciosDevueltosEnVenta) {
                      const cajasDevueltas = vaciosDevueltosEnVenta[tipo] || 0;
                      if (cajasDevueltas > 0) ajustesVaciosNetos[tipo] = (ajustesVaciosNetos[tipo] || 0) + cajasDevueltas;
                  }
                
                    for (const ajuste of ajustesInventario) {
                         const invDoc = inventarioDocsMap.get(ajuste.id);
                         let dataToSet = {};
                         if (invDoc && invDoc.exists()) {
                             const stockActual = invDoc.data().cantidadUnidades || 0;
                             dataToSet = { cantidadUnidades: stockActual + ajuste.cantidad };
                             const _bk = ajuste.datosBackup || {};
                             if (_bk.manejaModelos && _bk.modelosDistribucion) {
                                 const _newMod = { ...(invDoc.data().modelosStock || {}) };
                                 for (const _m in _bk.modelosDistribucion) _newMod[_m] = (_newMod[_m] || 0) + (_bk.modelosDistribucion[_m] || 0);
                                 dataToSet.modelosStock = _newMod;
                             }
                         } else {
                             const bk = ajuste.datosBackup;
                             dataToSet = {
                                 presentacion: bk.presentacion || 'Producto Restaurado',
                                 rubro: bk.rubro || 'Restaurados',
                                 marca: bk.marca || 'Genérica',
                                 cantidadUnidades: ajuste.cantidad,
                                 precios: bk.precios,
                                 unidadesPorCaja: bk.unidadesPorCaja,
                                 unidadesPorPaquete: bk.unidadesPorPaquete,
                                 ventaPor: bk.ventaPor
                             };
                         }
                         transaction.set(ajuste.ref, dataToSet, { merge: true });
                  }
                
                    if (clienteDoc.exists()) {
                        let modificado = false;
                        for (const tipo in ajustesVaciosNetos) {
                            if (ajustesVaciosNetos[tipo] !== 0) {
                                nuevosSaldoVaciosCliente[tipo] = (nuevosSaldoVaciosCliente[tipo] || 0) + ajustesVaciosNetos[tipo];
                                modificado = true;
                            }
                      }
                      if (modificado) transaction.update(clienteRef, { saldoVacios: nuevosSaldoVaciosCliente }); window.invalidarClientes?.();
                  }
                  
                  transaction.delete(ventaRef);
              });

              _showModal('Éxito', 'Venta eliminada. Inventario y saldos de vacíos ajustados.');

          } catch (error) { console.error("Error eliminando:", error); _showModal('Error', `No se pudo eliminar: ${escHTML(error.message)}`); }

      }, 'Sí, Eliminar y Revertir', null, true);
  }

    async function showEditVentaView(venta) {
        if (_floatingControls) _floatingControls.classList.add('hidden'); _monedaActual = 'USD';
        
        _mainContent.innerHTML = window.ventasUI.getEditSaleTemplate(venta, TIPOS_VACIO);

      document.getElementById('saveChangesBtn').addEventListener('click', handleGuardarVentaEditada); 
      document.getElementById('backToVentasBtn').addEventListener('click', showVentasActualesView);

      _showModal('Progreso', 'Cargando datos de la venta...', null, '', null, false);

      try {
          await ensureHybridCacheLoaded();

          // Cargar el Acuerdo Comercial del cliente para que la edición respete sus descuentos
          await cargarAcuerdoCliente(venta.clienteId);

          _ventaActual = { 
              cliente: { id: venta.clienteId, nombreComercial: venta.clienteNombre, nombrePersonal: venta.clienteNombrePersonal }, 
              productos: (venta.productos||[]).reduce((acc,p)=>{
                  const pComp=aplicarAcuerdo(_inventarioCache.find(inv=>inv.id===p.id)||p); 
                    const cant=p.cantidadVendida||{}; 
                    acc[p.id]={
                        ...pComp, 
                        cantCj:cant.cj||0, 
                        cantPaq:cant.paq||0, 
                        cantUnd:cant.und||0, 
                        totalUnidadesVendidas:p.totalUnidadesVendidas||0,
                        // Restaurar la distribución de modelos de la venta original.
                        // Sin esto, al editar una venta con modelos la distribución
                        // aparecía vacía y el guardado quedaba bloqueado.
                        modelosDistribucion: p.modelosDistribucion || null
                  }; 
                  return acc;
              },{}), 
              vaciosDevueltosPorTipo: venta.vaciosDevueltosPorTipo||{} 
          };

          TIPOS_VACIO.forEach(t => { if(!_ventaActual.vaciosDevueltosPorTipo[t]) _ventaActual.vaciosDevueltosPorTipo[t]=0; });

          document.getElementById('rubroFilter').addEventListener('change', renderEditVentasInventario); 
          populateRubroFilter(); 
          document.getElementById('rubroFilter').value = '';
          
          renderEditVentasInventario(); 
          const m = document.getElementById('modalContainer'); if(m) m.classList.add('hidden');

      } catch (error) { 
          console.error("Error edit init:", error); 
          _showModal('Error', `Error al inicializar edición: ${escHTML(error.message)}`); 
          showVentasActualesView(); 
      }
  }


  async function handleGuardarVentaEditada() {
      if (!_originalVentaForEdit) { _showModal('Error', 'Venta original no encontrada.'); return; }
      const prods = Object.values(_ventaActual.productos).filter(p => p.totalUnidadesVendidas > 0);
      const hayVac = Object.values(_ventaActual.vaciosDevueltosPorTipo || {}).some(c => c > 0);

      if (prods.length === 0 && !hayVac && Object.values(_originalVentaForEdit.vaciosDevueltosPorTipo || {}).every(c => c === 0)) { _showModal('Error', 'La venta no puede quedar vacía.'); return; }

      const _faltanModE = prods.filter(p => {
          if (!p.manejaModelos) return false;
          const totU = p.totalUnidadesVendidas || 0;
          const d = p.modelosDistribucion;
          const sum = d ? Object.values(d).reduce((a, b) => a + (b || 0), 0) : 0;
          return totU > 0 && (!d || sum !== totU);
      });
      if (_faltanModE.length) { _showModal('Falta distribuir modelos', `Antes de guardar, distribuye los modelos de:<br><br>• ${_faltanModE.map(p => escHTML(p.presentacion)).join('<br>• ')}`); return; }

      // LEER EL SELECTOR EN LA VISTA DE EDICIÓN
      const editTipoOperacionSelect = document.getElementById('editTipoOperacion');
      const nuevoTipoOperacion = editTipoOperacionSelect ? editTipoOperacionSelect.value : (_originalVentaForEdit.tipoOperacion || 'venta');

      _showModal('Confirmar Cambios', '¿Guardar cambios? Stock y saldos se ajustarán.', async () => {
          _showModal('Progreso', 'Guardando y ajustando...');
          try {
                const ventaRef = _doc(_db, `artifacts/${_appId}/users/${_userId}/ventas`, _originalVentaForEdit.id);
                const clientRef = _doc(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/clientes`, _originalVentaForEdit.clienteId);

                if (!_runTransaction) throw new Error("Dependencia crítica 'runTransaction' no disponible.");

                await _runTransaction(_db, async (transaction) => {
                    const origProds = new Map((_originalVentaForEdit.productos||[]).map(p=>[p.id,p]));
                    const newProds = new Map(Object.values(_ventaActual.productos).map(p=>[p.id,p]));
                    const allPIds = new Set([...origProds.keys(),...newProds.keys()]);
                    const clientDoc = await transaction.get(clientRef);
                    
                    const invRefs = [];
                    allPIds.forEach(id => { invRefs.push({ id: id, ref: _doc(_db, `artifacts/${_appId}/users/${_userId}/inventario`, id) }); });
                    const invDocs = await Promise.all(invRefs.map(item => transaction.get(item.ref)));
                    const invMap = new Map();
                    invDocs.forEach((doc, i) => { if (doc.exists()) invMap.set(invRefs[i].id, doc); });

                    const vaciosAdj = {}; TIPOS_VACIO.forEach(t=>vaciosAdj[t]=0);
                    
                    for (const pId of allPIds) {
                          const origP = origProds.get(pId);
                          const newP = newProds.get(pId);
                          const origU = origP ? (origP.totalUnidadesVendidas||0) : 0;
                          const newU = newP ? (newP.totalUnidadesVendidas||0) : 0;
                          const deltaU = origU - newU; 
                        
                          const invDoc = invMap.get(pId);
                        
                          if (!invDoc) { 
                              if (deltaU < 0) throw new Error(`Producto ${pId} no existe, imposible vender más.`); 
                              if (deltaU > 0) {
                                  const ref = invRefs.find(r=>r.id===pId).ref;
                                  transaction.set(ref, { 
                                      cantidadUnidades: deltaU,
                                      presentacion: origP.presentacion || 'Restaurado (Edit)',
                                      rubro: origP.rubro || 'Varios'
                                  }, { merge: true });
                              }
                          }
                        
                          if (invDoc) {
                              const pData = invDoc.data();
                              const _emUpd = {};
                              if (deltaU !== 0) {
                                  const currentStock = pData.cantidadUnidades || 0;
                                  if ((currentStock + deltaU) < 0) throw new Error(`Stock insuficiente: ${pData.presentacion}`);
                                  _emUpd.cantidadUnidades = currentStock + deltaU;
                              }
                              // Modelos (orientativo): ajustar por diferencia origDist - newDist
                              const _oD = (origP && origP.modelosDistribucion) || {};
                              const _nD = (newP && newP.modelosDistribucion) || {};
                              const _cl = new Set([...Object.keys(_oD), ...Object.keys(_nD)]);
                              if (_cl.size) {
                                  const _nm = { ...(pData.modelosStock || {}) };
                                  _cl.forEach(m => { _nm[m] = Math.max(0, (_nm[m] || 0) + (_oD[m] || 0) - (_nD[m] || 0)); });
                                  _emUpd.modelosStock = _nm;
                              }
                              if (Object.keys(_emUpd).length) transaction.update(invRefs.find(r=>r.id===pId).ref, _emUpd);

                          }

                          // Vacíos: se decide con los datos del producto VENDIDO (venta) o del
                          // catálogo maestro, no con el doc de inventario (que puede no tener
                          // esos campos o no existir). Igual que deleteVenta.
                          {
                              const _m = _masterCatalogCache[pId] || {};
                              const _src = [newP, origP, _m, invDoc ? invDoc.data() : null].find(x => x && x.manejaVacios !== undefined) || {};
                              const _tV = _src.tipoVacio || newP?.tipoVacio || origP?.tipoVacio || _m.tipoVacio;
                              if (_src.manejaVacios && _tV) {
                                  const deltaCj = (newP?.cantCj || 0) - (origP?.cantidadVendida?.cj || 0); 
                                  if (vaciosAdj.hasOwnProperty(_tV)) vaciosAdj[_tV] += deltaCj;
                              }
                          }
                    }

                    const origVac = _originalVentaForEdit.vaciosDevueltosPorTipo || {};
                    const newVac = _ventaActual.vaciosDevueltosPorTipo || {};
                    TIPOS_VACIO.forEach(t => { if (vaciosAdj.hasOwnProperty(t)) vaciosAdj[t] -= ((newVac[t] || 0) - (origVac[t] || 0)); });

                    if (clientDoc.exists() && Object.values(vaciosAdj).some(a => a !== 0)) {
                        const sVac = clientDoc.data().saldoVacios || {};
                        for (const tV in vaciosAdj) if (vaciosAdj[tV] !== 0) sVac[tV] = (sVac[tV] || 0) + vaciosAdj[tV];
                        transaction.update(clientRef, { saldoVacios: sVac }); window.invalidarClientes?.();
                    }

                    let nTotal = 0;
                    const nItems = Object.values(_ventaActual.productos).filter(p => p.totalUnidadesVendidas > 0).map(p => {
                        const pr = p.precios || { und: p.precioPorUnidad || 0 };
                        nTotal += (pr.cj || 0) * (p.cantCj || 0) + (pr.paq || 0) * (p.cantPaq || 0) + (pr.und || 0) * (p.cantUnd || 0);
                        return {
                            id: p.id, presentacion: p.presentacion, rubro: p.rubro, marca: p.marca, segmento: p.segmento,
                            precios: p.precios, ventaPor: p.ventaPor, unidadesPorPaquete: p.unidadesPorPaquete, unidadesPorCaja: p.unidadesPorCaja,
                            cantidadVendida: { cj: p.cantCj || 0, paq: p.cantPaq || 0, und: p.cantUnd || 0 },
                            totalUnidadesVendidas: (p.cantCj||0)*(p.unidadesPorCaja||1) + (p.cantPaq||0)*(p.unidadesPorPaquete||1) + (p.cantUnd||0), 
                            iva: p.iva ?? 0, manejaVacios: p.manejaVacios || false, tipoVacio: p.tipoVacio || null,
                            descuentoAC: p._acDescuento || null, preciosOriginales: p._acPreciosOriginales || null
                        };
                    });
                    
                    transaction.update(ventaRef, { 
                        productos: nItems, 
                        total: nTotal, 
                        vaciosDevueltosPorTipo: _ventaActual.vaciosDevueltosPorTipo, 
                        fechaModificacion: new Date(),
                        tipoOperacion: nuevoTipoOperacion 
                    });
              });
              
              const index = _ventasGlobal.findIndex(v => v.id === _originalVentaForEdit.id);
                if(index !== -1) {
                    _ventasGlobal[index].tipoOperacion = nuevoTipoOperacion;
              }

              _originalVentaForEdit=null; 
              _showModal('Éxito','Venta actualizada.', showVentasActualesView);

          } catch (error) { console.error("Error edit:", error); _showModal('Error', `Error: ${escHTML(error.message)}`); }
      }, 'Sí, Guardar', null, true);
  }

  window.ventasModule = { toggleMoneda, handleQuantityChange,
        handleTipoVacioChange, showPastSaleOptions, editVenta, deleteVenta, invalidateCache: () => { } };
})();
