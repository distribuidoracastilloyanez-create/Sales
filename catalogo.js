/* Protección de textos: respaldo por si en este equipo quedó una versión anterior de comun.js (ver comun.js, SEGURIDAD). */
if (!window.escHTML) { window.escHTML = t => String(t == null ? '' : t).replace(/&(?!(?:amp|lt|gt|quot|nbsp|#39);)|[<>"']/g, c => `&#${c.charCodeAt(0)};`); window.escURL = u => /^(https?:|blob:|data:image\/(?!svg)|[^:]*$)/i.test(String(u || '').trim()) ? window.escHTML(u) : '#'; window.escJS = t => String(t == null ? '' : t).replace(/[\\'"\r\n]/g, c => '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`); }
(function() {
    let _db, _userId, _userRole, _appId, _mainContent, _showMainMenu, _collection, _getDocs, _floatingControls, _doc, _setDoc, _getDoc, _showModal, _onSnapshot;
    
    // --- VARIABLES FASE 2 ---
    const PUBLIC_DATA_ID = window.AppConfig.PUBLIC_DATA_ID;
    
    let _masterCatalogCache = {}; 
    let _userStockCache = {};     
    let _inventarioCache = []; // Cache fusionada (Vista)

    let _catalogoTasaCOP = 0;
    let _catalogoMonedaActual = 'USD';
    let _currentRubros = [];
    let _currentBgImage = '';
    
    // NUEVO: Variables para almacenar la jerarquía de grupos (Rubro > Segmento)
    let _gruposCache = [];
    let _productosAgrupadosCache = {};
    
    // Control de listeners
    let _listenersUnsubscribes = [];

    window.initCatalogo = function(dependencies) {
        _db = dependencies.db;
        _userId = dependencies.userId;
        _userRole = dependencies.userRole;
        _appId = dependencies.appId;
        _mainContent = dependencies.mainContent;
        _showMainMenu = dependencies.showMainMenu;
        _collection = dependencies.collection;
        _getDocs = dependencies.getDocs;
        _floatingControls = dependencies.floatingControls;
        _doc = dependencies.doc;
        _setDoc = dependencies.setDoc;
        _getDoc = dependencies.getDoc;
        _showModal = dependencies.showModal;
        _onSnapshot = dependencies.onSnapshot;

        if (!_floatingControls) console.warn("Catalogo Init Warning: floatingControls no encontrado.");
        if (!_doc || !_setDoc || !_getDoc || !_showModal || !_onSnapshot) {
            console.error("Catalogo Init Error: Faltan dependencias críticas.");
        }
        console.log("Módulo Catálogo (Jerárquico) inicializado. Public ID:", PUBLIC_DATA_ID);
    };

    window.showCatalogoSubMenu = function() {
        if (_floatingControls) _floatingControls.classList.add('hidden');
        document.body.classList.remove('catalogo-active');
        document.body.style.removeProperty('--catalogo-bg-image');
        
        _listenersUnsubscribes.forEach(u => u());
        _listenersUnsubscribes = [];

        // Tarjeta de rubro: mismo formato que el resto de la app, con una franja
        // de color que conserva la identidad visual de cada catálogo.
        // OJO: una etiqueta sólo admite UN atributo class, así que la clase extra
        // se concatena dentro del mismo atributo, nunca se agrega aparte.
        const tarjetaRubro = (rubros, bg, titulo, desc, color, claseExtra, id) => `
            <button ${id ? `id="${id}"` : ''} data-rubros='${rubros}' data-bg="${bg}" data-title="${titulo}" class="${claseExtra ? claseExtra + ' ' : ''}w-full text-left p-4 bg-white border border-gray-200 rounded-lg hover:border-[#16305C] hover:shadow-md transition group flex items-center gap-3">
                <span class="w-1.5 h-9 rounded-full shrink-0" style="background:${color}"></span>
                <span class="min-w-0 block">
                    <span class="block font-semibold text-gray-900 group-hover:text-[#16305C] transition">${titulo}</span>
                    <span class="block text-xs text-gray-500 mt-0.5 leading-snug">${desc}</span>
                </span>
            </button>`;

        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4">
                <div class="container mx-auto max-w-lg">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabeceraCard('Catálogo de Productos', 'Listas de precios para compartir con el cliente', 'backToMenuBtn')}
                        <div class="space-y-3">
                            ${tarjetaRubro('["CERVECERIA Y VINOS"]', 'images/cervezayvinos.png', 'Cerveza y Vinos', 'Cervecería y vinos.', '#9A6414', 'catalogo-btn')}
                            ${tarjetaRubro('["MALTIN &amp; PEPSI"]', 'images/maltinypepsi.png', 'Maltin y Pepsicola', 'Refrescos y maltas.', '#22508A', 'catalogo-btn')}
                            ${tarjetaRubro('["ALIMENTOS"]', 'images/alimentospolar.png', 'Alimentos Polar', 'Harinas, pastas y alimentos.', '#A33131', 'catalogo-btn')}
                            ${tarjetaRubro('["P&amp;G"]', 'images/p&g.png', 'Procter &amp; Gamble', 'Cuidado personal y del hogar.', '#2E7CA6', 'catalogo-btn')}
                            ${tarjetaRubro('[]', '', 'Unificado (Todos)', 'Todos los rubros en una sola lista.', '#46566E', 'catalogo-btn')}
                        </div>
                        <div class="mt-4 pt-3 border-t border-gray-200 space-y-3">
                            ${tarjetaRubro('[]', '', 'Físico / Presentación', 'Catálogo con fotos, para imprimir o presentar.', '#16305C', '', 'catFisicoBtn')}
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.querySelectorAll('.catalogo-btn').forEach(button => {
            button.addEventListener('click', (e) => {
                // currentTarget = el <button>; e.target podría ser un <span> de adentro.
                const btn = e.currentTarget;
                try { _currentRubros = JSON.parse(btn.dataset.rubros || '[]'); }
                catch (parseError) { console.error("Error parsing rubros:", parseError); _currentRubros = []; }
                const title = btn.dataset.title || 'Catálogo'; const bgImage = btn.dataset.bg || '';
                showCatalogoView(title, bgImage);
            });
        });
        document.getElementById('catFisicoBtn')?.addEventListener('click', () => {
            if (window.showCatalogoFisico) window.showCatalogoFisico(() => window.showCatalogoSubMenu());
            else _showModal('Aviso', 'El módulo de catálogo físico no está disponible.');
        });
        document.getElementById('backToMenuBtn').addEventListener('click', _showMainMenu);
    }

    // ==============================================================================
    // --- MOTOR DE ORDENAMIENTO (SINCRONIZADO CON INVENTARIO.JS) ---
    // ==============================================================================
    // El orden global de productos lo define window.getGlobalProductSortFunction en inventario.js (única fuente).
    

    function showCatalogoView(title, bgImage) {
        _currentBgImage = bgImage; if (bgImage) { document.body.style.setProperty('--catalogo-bg-image', `url('${bgImage}')`); document.body.classList.add('catalogo-active'); } else { document.body.classList.remove('catalogo-active'); document.body.style.removeProperty('--catalogo-bg-image'); } _catalogoMonedaActual = 'USD';
        if (_floatingControls) _floatingControls.classList.add('hidden'); if (!_mainContent) { console.error("CRITICAL: mainContent no disponible"); alert("Error crítico."); return; }
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4">
                <div class="container mx-auto max-w-3xl">
                    <div class="bg-white p-3 sm:p-4 rounded-xl shadow-lg overflow-hidden">
                        ${window.Comun.cabeceraCard('Catálogo', title, 'backToCatalogoMenuBtn')}
                        <div id="catalogo-container-wrapper" class="max-h-[calc(100vh-11rem)] overflow-y-auto">
                            <div id="catalogo-para-imagen">
                                <h2 class="text-2xl md:text-3xl font-bold mb-1 text-center text-gray-900">${escHTML(title)}</h2>
                                <p class="text-center text-gray-700 text-xs md:text-sm">DISTRIBUIDORA CASTILLO YAÑEZ C.A</p>
                                <p class="text-center text-gray-500 mb-4 text-[11px] md:text-xs italic">(Precios incluyen IVA)</p>
                                <div id="tasa-input-container" class="mb-4">
                                    <label for="catalogoTasaCopInput" class="block text-xs font-semibold text-gray-600 mb-1">Tasa (USD a COP):</label>
                                    <input type="number" id="catalogoTasaCopInput" placeholder="Ej: 4000" class="w-full px-3 py-2 border border-gray-300 rounded-md text-sm outline-none focus:ring-2 focus:ring-[#BBD2EE]">
                                </div>
                                <div id="catalogo-content" class="space-y-6"><p class="text-center text-gray-500 p-4">Cargando...</p></div>
                            </div>
                        </div>
                        <div id="catalogo-buttons-container" class="mt-4 pt-3 border-t border-gray-200">
                            <button id="generateCatalogoImageBtn" class="w-full px-4 py-3 text-white text-sm font-semibold rounded-lg shadow hover:opacity-90 transition" style="background:#16305C">Generar Imagen</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
        const tasaInput = document.getElementById('catalogoTasaCopInput'); if (tasaInput) { const savedTasa = localStorage.getItem('tasaCOP'); if (savedTasa) { _catalogoTasaCOP = parseFloat(savedTasa); tasaInput.value = _catalogoTasaCOP; } tasaInput.addEventListener('input', (e) => { _catalogoTasaCOP = parseFloat(e.target.value) || 0; localStorage.setItem('tasaCOP', _catalogoTasaCOP); if (_catalogoMonedaActual === 'COP') renderCatalogo(); }); }
        document.getElementById('backToCatalogoMenuBtn').addEventListener('click', showCatalogoSubMenu); document.getElementById('generateCatalogoImageBtn').addEventListener('click', handleGenerateCatalogoImage); 
        
        startHybridCatalogListener();
    }

    window.toggleCatalogoMoneda = function() {
        if (_catalogoTasaCOP <= 0) { window.showModal('Aviso', 'Ingresa tasa USD a COP válida.'); return; }
        _catalogoMonedaActual = _catalogoMonedaActual === 'USD' ? 'COP' : 'USD'; renderCatalogo();
    };

    async function startHybridCatalogListener() {
        const cont = document.getElementById('catalogo-content'); if (cont) cont.innerHTML = `<p class="text-center text-gray-500 p-4">Sincronizando datos...</p>`;
        
        // 1. Maestro (Público)
        const masterRef = _collection(_db, `artifacts/${PUBLIC_DATA_ID}/public/data/productos`);
        const unsubMaster = _onSnapshot(masterRef, snap => {
            _masterCatalogCache = {};
            snap.forEach(d => { _masterCatalogCache[d.id] = { id: d.id, ...d.data() }; });
            mergeAndRender();
        }, err => console.error("Error Catalogo Maestro:", err));
        _listenersUnsubscribes.push(unsubMaster);

        // 2. Stock (Privado)
        const stockRef = _collection(_db, `artifacts/${_appId}/users/${_userId}/inventario`);
        const unsubStock = _onSnapshot(stockRef, snap => {
            _userStockCache = {};
            snap.forEach(d => {
                const data = d.data();
                _userStockCache[d.id] = {
                    cantidadUnidades: data.cantidadUnidades || 0,
                    _legacyData: data 
                };
            });
            mergeAndRender();
        }, err => console.error("Error Catalogo Stock:", err));
        _listenersUnsubscribes.push(unsubStock);
    }

    function mergeAndRender() {
        _inventarioCache = [];
        const allIds = new Set([...Object.keys(_masterCatalogCache), ...Object.keys(_userStockCache)]);
        
        allIds.forEach(id => {
            const master = _masterCatalogCache[id];
            const stock = _userStockCache[id];
            let item = null;

            if (master) {
                item = { 
                    ...master, 
                    cantidadUnidades: stock ? (stock.cantidadUnidades || 0) : 0, 
                    id: id 
                };
            } else if (stock && stock._legacyData) {
                item = { ...stock._legacyData, id: id };
            } else if (stock) {
                 item = { ...stock, id: id };
            }

            // Mostrar TODOS los productos, independientemente del stock (Tengan 0 o más)
            if (item) {
                _inventarioCache.push(item);
            }
        });
        
        renderCatalogo();
    }

    async function renderCatalogo() {
        const cont = document.getElementById('catalogo-content'); if (!cont) return;
        try { 
            let prods = [..._inventarioCache]; 
            if (_currentRubros?.length > 0) prods = prods.filter(p => p.rubro && _currentRubros.includes(p.rubro));
            
            const sortFunc = await window.getGlobalProductSortFunction(); 
            prods.sort(sortFunc);
            
            if (prods.length === 0) { 
                cont.innerHTML = `<p class="text-center text-gray-500 p-4">No hay productos en esta categoría.</p>`; 
                _gruposCache = []; 
                _productosAgrupadosCache = {}; 
                return; 
            }
            
            // NUEVO: Agrupar por Rubro > Segmento
            const groupsMap = new Map();
            prods.forEach(p => {
                const rName = (p.rubro || 'SIN RUBRO').toUpperCase();
                const sName = (p.segmento || 'SIN SEGMENTO').toUpperCase();
                // Si la vista es de un solo rubro, mostrar solo el segmento en el título para que sea más limpio
                const groupName = _currentRubros.length === 1 ? sName : `${rName} > ${sName}`;
                
                if (!groupsMap.has(groupName)) groupsMap.set(groupName, []);
                groupsMap.get(groupName).push(p);
            });
            
            _gruposCache = Array.from(groupsMap.keys());
            _productosAgrupadosCache = Object.fromEntries(groupsMap);
            
            let html = '<div class="space-y-4">'; 
            const monLabel = _catalogoMonedaActual === 'COP' ? 'PRECIO (COP)' : 'PRECIO (USD)';
            
            _gruposCache.forEach(groupName => { 
                html += `<table class="min-w-full bg-transparent text-sm mb-4"> 
                            <thead class="text-black"> 
                                <tr><th colspan="2" class="py-1.5 px-2 md:px-4 bg-gray-200 font-black text-left text-base rounded-t-lg border-b-2 border-gray-400 uppercase tracking-wider">${escHTML(groupName)}</th></tr> 
                                <tr> 
                                    <th class="py-1 px-2 md:px-4 text-left font-bold text-xs border-b border-gray-300 text-gray-700 uppercase">Marca - Presentación</th> 
                                    <th class="py-1 px-2 md:px-4 text-right font-bold text-xs border-b border-gray-300 price-toggle cursor-pointer hover:bg-gray-100 uppercase" onclick="window.toggleCatalogoMoneda()" title="Clic para cambiar">${monLabel} <span class="text-[10px]">⇆</span></th> 
                                </tr> 
                            </thead> 
                            <tbody>`;
                
                const prodsGroup = _productosAgrupadosCache[groupName] || []; 
                prodsGroup.forEach(p => { 
                    const vPor=p.ventaPor||{und:true}, precios=p.precios||{und:p.precioPorUnidad||0}; 
                    let pBaseUSD=0, dPres=`${p.presentacion||'N/A'}`, uInfo=''; 
                    
                    if(vPor.cj&&precios.cj>0){pBaseUSD=precios.cj;uInfo=`(Cj/${p.unidadesPorCaja||1} und)`;}
                    else if(vPor.paq&&precios.paq>0){pBaseUSD=precios.paq;uInfo=`(Paq/${p.unidadesPorPaquete||1} und)`;}
                    else{pBaseUSD=precios.und||0;uInfo=`(Und)`;} 
                    
                    let pMostrado; 
                    if(_catalogoMonedaActual==='COP'&&_catalogoTasaCOP>0){pMostrado=`COP ${(Math.ceil((pBaseUSD*_catalogoTasaCOP)/100)*100).toLocaleString('es-CO')}`; }
                    else{pMostrado=`$${pBaseUSD.toFixed(2)}`;} 
                    
                    // Mostrar "Marca - Presentación"
                    const marcaText = p.marca ? `<span class="font-bold text-gray-800">${escHTML(p.marca)}</span> - ` : '';
                    
                    html+=`<tr class="border-b border-gray-200 last:border-0 hover:bg-gray-50 transition-colors">
                                    <td class="py-1 px-2 align-middle">
                                        ${marcaText}${escHTML(dPres)} 
                                        ${uInfo?`<span class="inline-block ml-1 text-[10px] text-gray-500 font-semibold">${escHTML(uInfo)}</span>`:''}
                                    </td>
                                    <td class="py-1 px-2 text-right font-bold align-middle text-gray-900">${pMostrado}</td>
                               </tr>`; 
                }); 
                html += `</tbody></table>`; 
            }); 
            html += '</div>'; 
            cont.innerHTML = html;
        } catch (error) { console.error("Error render catálogo:", error); cont.innerHTML = `<p class="text-red-500">Error al mostrar.</p>`; }
    }

    async function handleGenerateCatalogoImage() {
        // Reducido a 5 grupos por página para evitar cortes en imágenes si los segmentos son muy largos
        const MAX_GROUPS_PER_PAGE = 5; 
        const shareBtn=document.getElementById('generateCatalogoImageBtn'), tasaCont=document.getElementById('tasa-input-container'), btnsCont=document.getElementById('catalogo-buttons-container');
        if (!_gruposCache || _gruposCache.length === 0) { window.showModal('Aviso', 'No hay productos.'); return; }
        
        if (_currentBgImage) {
            _showModal('Progreso', 'Cargando imagen de fondo...');
            try {
                await new Promise((resolve, reject) => {
                    const img = new Image(); img.onload = resolve; img.onerror = reject; img.src = _currentBgImage;
                });
            } catch (e) {
                console.warn("No se pudo precargar la imagen de fondo, continuando sin ella.", e);
                _currentBgImage = ''; 
            }
        }
        
        const pages = []; 
        for (let i = 0; i < _gruposCache.length; i += MAX_GROUPS_PER_PAGE) {
            pages.push(_gruposCache.slice(i, i + MAX_GROUPS_PER_PAGE)); 
        }
        const totalP = pages.length;
        
        if (shareBtn){shareBtn.textContent=`Generando ${totalP} imagen(es)...`; shareBtn.disabled=true;} if (tasaCont)tasaCont.classList.add('hidden'); if (btnsCont)btnsCont.classList.add('hidden'); 
        
        const progressModal = document.getElementById('modalContainer');
        if(progressModal && progressModal.querySelector('h3')?.textContent.startsWith('Progreso')) { progressModal.classList.add('hidden'); }
        _showModal('Progreso', `Generando ${totalP} página(s)...`);
        
        try { 
            const titleEl=document.querySelector('#catalogo-para-imagen h2');
            const title=titleEl?titleEl.textContent.trim():'Catálogo';

            const imgFiles = await Promise.all(pages.map(async (groupsPage, idx) => { 
                const pNum=idx+1; 
                let contHtml='<div class="space-y-3">'; 
                const monLabel=_catalogoMonedaActual==='COP'?'PRECIO (COP)':'PRECIO (USD)'; 
                
                groupsPage.forEach(groupName=>{
                    contHtml+=`<table class="min-w-full bg-transparent text-sm mb-2"> 
                                <thead class="text-black"> 
                                    <tr><th colspan="2" class="py-1 px-2 bg-gray-200 font-black text-left text-base uppercase border-b-2 border-gray-400">${escHTML(groupName)}</th></tr> 
                                    <tr><th class="py-0.5 px-2 text-left font-bold text-[11px] border-b border-gray-300 text-gray-700">MARCA - PRESENTACIÓN</th><th class="py-0.5 px-2 text-right font-bold text-[11px] border-b border-gray-300 text-gray-700">${monLabel}</th></tr> 
                                </thead><tbody>`; 
                    const prodsGroup=_productosAgrupadosCache[groupName]||[]; 
                    prodsGroup.forEach(p=>{ 
                        const vPor=p.ventaPor||{und:true}, precios=p.precios||{und:p.precioPorUnidad||0}; let pBaseUSD=0, dPres=`${p.presentacion||'N/A'}`, uInfo=''; 
                        if(vPor.cj&&precios.cj>0){pBaseUSD=precios.cj;uInfo=`(Cj/${p.unidadesPorCaja||1} und)`;}
                        else if(vPor.paq&&precios.paq>0){pBaseUSD=precios.paq;uInfo=`(Paq/${p.unidadesPorPaquete||1} und)`;}
                        else{pBaseUSD=precios.und||0;uInfo=`(Und)`;} 
                        
                        let pMostrado=_catalogoMonedaActual==='COP'&&_catalogoTasaCOP>0?`COP ${(Math.ceil((pBaseUSD*_catalogoTasaCOP)/100)*100).toLocaleString('es-CO')}`:`$${pBaseUSD.toFixed(2)}`; 
                        
                        const marcaText = p.marca ? `<span class="font-bold text-gray-800">${escHTML(p.marca)}</span> - ` : '';
                        
                        contHtml+=`<tr class="border-b border-gray-200 last:border-0">
                                        <td class="py-1 px-2 align-middle">
                                            ${marcaText}${escHTML(dPres)} 
                                            ${uInfo?`<span class="inline-block ml-1 text-[10px] text-gray-500 font-semibold">${escHTML(uInfo)}</span>`:''}
                                        </td>
                                        <td class="py-1 px-2 text-right font-bold align-middle text-gray-900">${pMostrado}</td>
                                   </tr>`; 
                    }); 
                    contHtml+=`</tbody></table>`;
                }); 
                contHtml+='</div>'; 
                
                const fPageHtml = `<div class="bg-white p-4" style="width: 800px; box-shadow: none; border: 1px solid #eee;"> 
                                        <h2 class="text-2xl font-bold mb-1 text-center">${escHTML(title)}</h2> 
                                        <p class="text-center mb-0.5 text-xs">DISTRIBUIDORA CASTILLO YAÑEZ C.A</p> 
                                        <p class="text-center mb-2 text-xs italic">(Precios incluyen IVA)</p> 
                                        ${contHtml} 
                                        <p class="text-center mt-3 text-xs font-semibold text-gray-400">Página ${pNum} de ${totalP}</p> 
                                      </div>`;
                                      
                const tempDiv=document.createElement('div'); tempDiv.style.position='absolute'; tempDiv.style.left='-9999px'; tempDiv.style.top='0'; tempDiv.innerHTML=fPageHtml; document.body.appendChild(tempDiv); const pWrap=tempDiv.firstElementChild; 
                
                if(_currentBgImage){
                    pWrap.style.backgroundImage=`linear-gradient(rgba(255,255,255,0.85), rgba(255,255,255,0.85)), url('${_currentBgImage}')`; 
                    pWrap.style.backgroundSize='cover'; 
                    pWrap.style.backgroundPosition='center';
                }
                
                await new Promise(resolve => setTimeout(resolve, 50)); 
                
                const canvasOpts = { scale: 1.5, useCORS: true, allowTaint: true, backgroundColor: _currentBgImage ? null : '#FFFFFF' }; 
                const canvas = await html2canvas(pWrap, canvasOpts); 
                const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.8)); 
                
                document.body.removeChild(tempDiv); 
                const safeTitle = title.replace(/[^a-z0-9]/gi, '_').toLowerCase(); 
                return new File([blob], `catalogo_${safeTitle}_p${pNum}.jpeg`, { type: "image/jpeg" }); 
            })); 
            
            const modalCont = document.getElementById('modalContainer'); if(modalCont) modalCont.classList.add('hidden');
            
            try {
                console.log(`Intentando compartir ${imgFiles.length} archivos...`);
                await navigator.share({ files: imgFiles, title: `Catálogo: ${title}`, text: `Catálogo (${title}) - ${totalP} páginas` });
            } catch (shareErr) {
                console.warn("Error al compartir:", shareErr.name);
                if (shareErr.name !== 'AbortError') {
                    _showModal('Error al Compartir', 'No se pudieron compartir las imágenes. Es posible que el navegador no lo soporte o los archivos sean muy grandes.');
                }
            }

        } catch (error) { 
            console.error("Error generating catalog image: ", error); 
            _showModal('Error Grave', `Error al generar: ${escHTML(error.message || error)}`); 
        } finally { 
            if(shareBtn){shareBtn.textContent='Generar Imagen'; shareBtn.disabled=false;} 
            if(tasaCont)tasaCont.classList.remove('hidden'); 
            if(btnsCont)btnsCont.classList.remove('hidden'); 
            const modalCont=document.getElementById('modalContainer'); 
            if(modalCont && !modalCont.classList.contains('hidden') && modalCont.querySelector('h3')?.textContent.startsWith('Progreso')) modalCont.classList.add('hidden'); 
        }
    }
    
    window.catalogoModule = {
        invalidateCache: () => {} 
    };

})();
