// ═══════════════════════════════════════════════════════════════════════════
// CXC AUTOMÁTICO (MÓDULO DE PRUEBA) — solo administradores
// ═══════════════════════════════════════════════════════════════════════════
// Lleva un CXC propio, en paralelo al actual, para compararlos unas semanas:
//   1. Se carga UNA vez un archivo del CXC (PDF original o Excel): es la "base".
//   2. Cada día, a las 11:45 p. m. (hora de Venezuela), hay un CORTE: las ventas
//      de los cierres pasados por los vendedores entran a la cuenta de cada cliente.
//   3. Los pagos se montan a mano en la pestaña Pagos, ya verificados en el banco.
//   4. La pestaña Comparar lo cruza con el CXC que se sigue cargando como siempre.
//
// NO MODIFICA NADA DEL SISTEMA ACTUAL. Del resto solo LEE: cierres, usuarios,
// clientes, tasas y el CXC cargado. Todo lo que escribe va en sus tres colecciones:
//   artifacts/{PUBLIC_DATA_ID}/public/data/
//     cxc_auto_config/estado        prueba en curso, vendedores excluidos, vínculos
//     cxc_auto_base/{run}_{n}       CXC cargado al iniciar (por bloques, en JSON)
//     cxc_auto_dias/{run}_{fecha}   un documento por día: corte, movimientos, notas
//
// SOBRE LA HORA DEL CORTE: la app es una página web, sin un servidor que trabaje
// de noche. El corte se arma la primera vez que un administrador abre el módulo
// después de las 11:45 p. m., y el resultado es el mismo que si se hubiera hecho a
// esa hora, porque depende de la hora en que se pasó cada cierre y no de cuándo se
// abre la pantalla. Si pasan varios días sin abrirlo, se arman todos los pendientes.
// ═══════════════════════════════════════════════════════════════════════════
(function () {
    'use strict';

    let _db, _userId, _appId, _mainContent, _showMainMenu, _showModal, _floatingControls;
    let _collection, _doc, _getDoc, _getDocs, _setDoc, _query, _where, _runTransaction;

    window.initCxcAuto = function (deps) {
        _db = deps.db; _userId = deps.userId; _appId = deps.appId;
        _mainContent = deps.mainContent; _showMainMenu = deps.showMainMenu; _showModal = deps.showModal;
        _floatingControls = deps.floatingControls;
        _collection = deps.collection; _doc = deps.doc; _getDoc = deps.getDoc; _getDocs = deps.getDocs;
        _setDoc = deps.setDoc; _query = deps.query; _where = deps.where; _runTransaction = deps.runTransaction;
    };

    // ═══════════════════════════ CONSTANTES Y UTILIDADES ═══════════════════════════
    const RUTA = () => `artifacts/${window.AppConfig.PUBLIC_DATA_ID}/public/data`;
    const HORA_CORTE = '23:45:00';
    const TXT_CORTE = '11:45 p. m.';
    const DIAS_ATRAS_TARDIOS = 30;      // cierres que llegan tarde (teléfono sin señal)
    const TAM_BLOQUE = 600000;          // caracteres por documento de la base (límite de Firestore: 1 MB)
    const VACIOS = ['1/4', '350', '1.25'];
    const TIPOS_VACIO = ['1/4 - 1/3', 'ret 350 ml', 'ret 1.25 Lts'];   // como se guardan en las ventas
    const AZUL = '#16305C';
    const NOMBRE_TIPO = { F: 'Factura', T: 'Transferencia', E: 'Efectivo', C: 'Consignación', D: 'Devolución / descuento', R: 'Comprobante de retención', P: 'Prestado', V: 'Vacíos' };
    const MEDIOS = {
        transferencia: { txt: 'Transferencia / pago móvil', tipo: 'T', moneda: 'Bs' },
        zelle: { txt: 'Zelle', tipo: 'T', moneda: '$' },
        efectivo_usd: { txt: 'Efectivo en dólares', tipo: 'E', moneda: '$' },
        efectivo_bs: { txt: 'Efectivo en bolívares', tipo: 'E', moneda: 'Bs' },
        efectivo_cop: { txt: 'Efectivo en pesos', tipo: 'E', moneda: 'COP' },
        retencion: { txt: 'Comprobante de retención', tipo: 'R', moneda: '$' }
    };
    const BANCOS = ['Mercantil', 'Venezuela', 'Banesco', 'Provincial', 'BNC', 'Bicentenario', 'Tesoro', 'Exterior', 'Bancamiga', 'Sofitasa', 'Plaza', 'Caroní', 'Activo'];
    const TIPOS_NOTA = ['Cliente nuevo', 'Pago por confirmar', 'Diferencia o reclamo', 'Devolución', 'Vacíos', 'Consignación', 'Otro'];

    const _esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const _norm = (s) => String(s || '').replace(/[\u00A0\u200B\u200C\u200D\uFEFF\t]/g, ' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
    const _clave = (n) => (_norm(n).replace(/ /g, '_') || 'sin_nombre').slice(0, 300);
    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const _usd = (n) => { const v = r2(n); return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
    const _bs = (n) => Number(n || 0).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const _ms = (f) => { if (!f) return 0; if (typeof f.toMillis === 'function') return f.toMillis(); if (typeof f.toDate === 'function') return f.toDate().getTime(); const n = new Date(f).getTime(); return isNaN(n) ? 0 : n; };
    const _id = (p) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const _yo = () => window.userNombre || 'Administrador';
    const _limpio = (o) => JSON.parse(JSON.stringify(o));       // quita los undefined (Firestore no los acepta)

    // Fechas: siempre en hora de Venezuela (UTC-4 todo el año), como texto AAAA-MM-DD
    const _isoVE = (ms) => new Date(ms - 4 * 3600000).toISOString().slice(0, 10);
    const _hoy = () => _isoVE(Date.now());
    const _masDias = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    const _difDias = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 86400000);
    const _msCorte = (iso) => Date.parse(`${iso}T${HORA_CORTE}-04:00`);
    // Día al que pertenece algo hecho en ese momento: después del corte ya es el día siguiente
    const _diaDeTrabajo = (ms) => { const d = _isoVE(ms); return ms > _msCorte(d) ? _masDias(d, 1) : d; };
    const _f = (iso) => iso ? iso.split('-').reverse().join('/') : '';
    const _DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    const _nomDia = (iso) => _DIAS[new Date(iso + 'T12:00:00Z').getUTCDay()];
    const _hora = (ms) => new Date(ms).toLocaleTimeString('es-VE', { timeZone: 'America/Caracas', hour: 'numeric', minute: '2-digit', hour12: true });
    function _isoDeTexto(s) {           // "9/12/2026" o "09/12/26" → "2026-12-09"
        const t = _fechaTexto(s); if (!t) return '';
        const [d, m, a] = t.split('/').map(Number);
        return `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    // Parecido entre dos nombres (0 a 100), igual que el bloqueo de crédito
    function _puntaje(a, b) {
        const x = _norm(a), y = _norm(b);
        if (!x || !y) return 0;
        if (x === y) return 100;
        if (x.includes(y) || y.includes(x)) return Math.min(x.length, y.length) >= 8 ? 80 : 0;
        const tx = x.split(' ').filter(t => t.length > 2), ty = y.split(' ').filter(t => t.length > 2);
        if (!tx.length || !ty.length) return 0;
        const r = tx.filter(t => ty.includes(t)).length / Math.max(tx.length, ty.length);
        return r >= 0.6 ? Math.round(r * 70) : 0;
    }
    const _sinRed = () => !navigator.onLine || (() => { try { return localStorage.getItem('manualOfflineMode') === 'true'; } catch (e) { return false; } })();
    function _exigeRed() {
        if (!_sinRed()) return true;
        _showModal('Sin conexión', 'Este módulo necesita conexión para guardar. Conéctese e intente de nuevo.');
        return false;
    }

    // ═══════════════════════════ LECTOR DEL ARCHIVO DEL CXC ═══════════════════════════
    // Copia de la lectura del módulo CXC (cxc.js), que además lee los vacíos. Va aparte
    // a propósito: así este módulo no depende del actual ni obliga a tocarlo.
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

    function _msDeFecha(texto) {
        const t = _fechaTexto(texto);
        if (!t) return null;
        const [d, m, a] = t.split('/').map(Number);
        return new Date(a, m - 1, d).getTime();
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
        let col = { tipoDesde: 95, montoDesde: 118, vacioDesde: 170, retDesde: 272, retHasta: 312, vac: [170, 205, 240] };
        // Vacíos de la fila (1/4 · 350 · 1.25): cada cifra va a la columna más cercana.
        const vaciosFila = (f) => {
            const v = [0, 0, 0];
            f.items.filter(i => i.x >= col.vacioDesde && i.x < col.retDesde - 4 && /^-?\s*\d+$/.test(i.s)).forEach(i => {
                const n = parseInt(i.s.replace(/\s/g, ''), 10) || 0;
                let k = 0;
                for (let q = 1; q < 3; q++) if (i.x >= col.vac[q] - 6) k = q;
                v[k] += n;
            });
            return v;
        };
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
                        retHasta: xRet + 40,
                        vac: [xVacios[0], xVacios[1] || xVacios[0] + 35, xVacios[2] || xVacios[0] + 70]
                    };
                }
                const filaTot = filas.find(f => f.items[0].s.toUpperCase() === 'TOTALES');
                const monto = filaTot ? valorCelda(filaTot.items.filter(i => i.x >= col.montoDesde && i.x < col.vacioDesde)) : 0;
                if (!nombre) { hojasSinNombre.push(`página ${p}`); actual = null; continue; }
                actual = { name: nombre, personName, amount: monto, vac: filaTot ? vaciosFila(filaTot) : [0, 0, 0], transactions: [] };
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

                const fecha = primero.s, vac = vaciosFila(f);
                const esAbono = (type !== 'F' && type !== 'C' && type !== 'R');
                if (esAbono && montoReten !== 0) {
                    actual.transactions.push({ date: fecha, type: 'R', amount: montoReten, retencion: montoReten });
                    actual.transactions.push({ date: fecha, type, amount: montoDeuda, retencion: 0, vac });
                } else {
                    actual.transactions.push({ date: fecha, type, amount: type === 'R' ? montoReten : montoDeuda, retencion: montoReten, vac });
                }
            });
        }
        return { allClients, hojasSinNombre, fechaArchivo };
    }

    async function _clientesDesdeExcel(buffer) {
        await window.cargarLibreria('xlsx');
        const workbook = XLSX.read(new Uint8Array(buffer), { type: 'array', cellDates: true });
        const entero = (c) => { const n = parseInt(String(c == null ? '' : c).replace(/[^0-9-]/g, ''), 10); return isNaN(n) ? 0 : n; };
        const vaciosDe = (fila) => [entero(fila[3]), entero(fila[4]), entero(fila[5])];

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
                currentClientData = { name: clientName, personName: _pname, amount: 0, vac: [0, 0, 0], transactions: [] };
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
                if (currentClientData) { currentClientData.amount = totalAmount; currentClientData.vac = vaciosDe(totalRow); }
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
                        let nuevoTotal = 0, nuevoVac = [0, 0, 0];
                        for (let j = i + 1; j < Math.min(i + 6, rows.length); j++) {
                            const rj = rows[j];
                            if (rj && rj[0] && rj[0].toString().toUpperCase() === 'TOTALES') {
                                nuevoVac = vaciosDe(rj);
                                const rawT = rj[2];
                                const rawTS = (rawT == null ? '' : rawT.toString()).trim();
                                const cero = rawTS === '' || rawTS === '-' || rawTS.replace(/[$\s]/g, '') === '-';
                                nuevoTotal = cero ? 0 : (parseFloat(rawTS.replace(/[^0-9.-]/g, '')) || 0);
                                break;
                            }
                        }
                        // Cerrar cliente actual, abrir el nuevo
                        currentClientData = { name: nuevoNombre, personName: '', amount: nuevoTotal, vac: nuevoVac, transactions: [] };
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
                        retencion: 0,
                        vac: vaciosDe(row)
                    });
                } else {
                    currentClientData.transactions.push({
                        date: dateRaw.toString(),
                        type: type,
                        amount: amountVal,
                        retencion: montoReten,  // se guarda SIEMPRE la retención de la fila
                        vac: vaciosDe(row)
                    });
                }
            }
        });

        return { allClients, hojasSinNombre, fechaArchivo: _fechaArchivoExcel(workbook) };
    }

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

    async function _leerArchivo(file, avance) {
        const buffer = await file.arrayBuffer();
        const esPdf = /\.pdf$/i.test(file.name);
        if (!esPdf && !/\.(xlsx|xls)$/i.test(file.name)) throw new Error('El archivo debe ser el PDF del CXC o su Excel.');
        const { allClients, hojasSinNombre, fechaArchivo } = esPdf ? await _clientesDesdePdf(buffer, avance) : await _clientesDesdeExcel(buffer);
        if (!allClients.length) throw new Error('No se encontraron clientes en el archivo.');
        const vistos = {};
        const clientes = allClients.map(c => {
            let key = _clave(c.name);
            if (vistos[key]) key = `${key}__${++vistos[key]}`; else vistos[key] = 1;   // dos cuentas con el mismo nombre
            return {
                k: key, n: c.name, p: c.personName || '', a: r2(c.amount), v: c.vac || [0, 0, 0],
                x: c.transactions.map(t => ({ d: _isoDeTexto(t.date), t: t.type, a: r2(t.amount), r: r2(t.retencion), v: (t.vac || []).some(Boolean) ? t.vac : 0 }))
            };
        });
        return { clientes, hojasSinNombre: hojasSinNombre || [], fecha: fechaArchivo ? _isoVE(fechaArchivo + 12 * 3600000) : '' };
    }

    // ═══════════════════════════ DATOS ═══════════════════════════
    let _est = null;               // prueba en curso (cxc_auto_config/estado)
    let _base = [];                // clientes del archivo cargado
    let _dias = new Map();         // 'AAAA-MM-DD' → { corte, movs, notas, comp }
    let _cuentas = new Map();      // clave → cuenta del cliente con saldo al momento
    let _usuarios = [];            // [{ id, nombre, prueba }]
    let _clientesApp = [];         // fichas del módulo Clientes
    let _cierresEnEspera = [];     // cierres recibidos que entran al próximo corte
    let _avisoCorte = '';
    let _baseRun = null;           // para no volver a bajar la base si no cambió

    const _refEstado = () => _doc(_db, `${RUTA()}/cxc_auto_config`, 'estado');
    const _refDia = (dia, run) => _doc(_db, `${RUTA()}/cxc_auto_dias`, `${run || _est.run}_${dia}`);
    const _movs = (dia) => Object.entries((_dias.get(dia) || {}).movs || {}).map(([id, m]) => ({ id, dia, ...m }));
    const _todosMovs = () => [..._dias.keys()].sort().flatMap(_movs);

    async function _cargarTodo() {
        const s = await _getDoc(_refEstado());
        _est = s.exists() ? s.data() : null;
        const [us, cs] = await Promise.all([
            window.getUsuariosSnapshot ? window.getUsuariosSnapshot() : _getDocs(_collection(_db, 'users')),
            (window.getClientesSnapshot ? window.getClientesSnapshot() : _getDocs(_collection(_db, `${RUTA()}/clientes`)))
        ]);
        _usuarios = us.docs.map(d => {
            const u = d.data();
            return { id: d.id, rol: u.role || '', nombre: [u.nombre, u.apellido].filter(Boolean).join(' ') || u.email || d.id, prueba: /prueba/i.test(u.zonaPreventa || '') };
        }).filter(u => u.rol !== 'pendiente').sort((a, b) => a.nombre.localeCompare(b.nombre));
        _clientesApp = cs.docs.map(d => { const c = d.data(); return { id: d.id, nombre: c.nombreComercial || c.nombrePersonal || '', persona: c.nombrePersonal || '', retencion: !!c.aplicaRetencion }; });
        if (!_est || !_est.run) return;
        if (_baseRun !== _est.run) {
            const partes = await Promise.all(Array.from({ length: _est.bloques }, (_, i) => _getDoc(_doc(_db, `${RUTA()}/cxc_auto_base`, `${_est.run}_${i}`))));
            if (partes.some(p => !p.exists())) throw new Error('Falta una parte del CXC de prueba. Vuelva a cargar el archivo en Ajustes.');
            _base = partes.flatMap(p => JSON.parse(p.data().json));
            _baseRun = _est.run;
        }
        await _cargarDias();
    }

    async function _cargarDias() {
        const snap = await _getDocs(_query(_collection(_db, `${RUTA()}/cxc_auto_dias`), _where('run', '==', _est.run)));
        _dias = new Map(snap.docs.map(d => [d.data().dia, d.data()]));
        _recalcular();
    }

    // Arma el saldo de cada cliente: CXC cargado + movimientos vigentes
    function _calcular(hastaDia) {
        const m = new Map();
        _base.forEach(c => m.set(c.k, { k: c.k, nombre: c.n, persona: c.p, base: c, saldo: c.a, vac: [...c.v], ret: r2(c.x.reduce((s, t) => s + (t.r || 0), 0)), movs: [], nuevo: false }));
        _todosMovs().sort((a, b) => a.dia.localeCompare(b.dia) || (a.ms || 0) - (b.ms || 0)).forEach(x => {
            if (x.est !== 'ok' || (hastaDia && x.dia > hastaDia)) return;
            if (!m.has(x.clave)) m.set(x.clave, { k: x.clave, nombre: x.cliente, persona: x.persona || '', base: null, saldo: 0, vac: [0, 0, 0], ret: 0, movs: [], nuevo: true });
            const c = m.get(x.clave);
            c.movs.push(x);
            c.saldo = r2(c.saldo + (x.monto || 0));
            c.ret = r2(c.ret + (x.ret || 0));
            (x.vac || []).forEach((v, i) => { c.vac[i] += v || 0; });
        });
        return m;
    }
    function _recalcular() { _cuentas = _calcular(); }

    // Guarda datos en el documento de un día sin tocar lo demás y actualiza la copia local
    async function _guardarEnDia(dia, cambios) {
        const datos = _limpio({ run: _est.run, dia, ...cambios });
        await _setDoc(_refDia(dia), datos, { merge: true });
        const d = _dias.get(dia) || { run: _est.run, dia };
        ['movs', 'notas'].forEach(k => { if (datos[k]) { d[k] = { ...(d[k] || {}) }; Object.entries(datos[k]).forEach(([id, v]) => { d[k][id] = { ...(d[k][id] || {}), ...v }; }); } });
        if (datos.comp) d.comp = datos.comp;
        _dias.set(dia, d);
        _recalcular();
    }

    // ═══════════════════════════ CORTE DIARIO ═══════════════════════════
    // A qué cuenta del CXC pertenece un cliente de la app
    function _resolverCliente(appId, nombre, persona, conocidas) {
        const v = appId && (_est.vinculos || {})[appId];
        if (v && conocidas.has(v)) return { clave: v, cliente: conocidas.get(v).nombre };
        const k = _clave(nombre);
        if (conocidas.has(k)) return { clave: k, cliente: conocidas.get(k).nombre };
        let mejor = null, pm = 0;
        conocidas.forEach(c => {
            let p = _puntaje(nombre, c.nombre);
            if (persona && _norm(c.persona) === _norm(persona)) p = Math.max(p, 60);
            if (p > pm) { pm = p; mejor = c; }
        });
        if (mejor && pm >= 42) return { clave: k, cliente: nombre, sug: mejor.k, similar: true };
        return { clave: k, cliente: nombre, nuevo: true };
    }

    // Una factura por cliente, tipo y día de venta dentro del cierre (la venta puede
    // estar guardada en varios registros, uno por rubro), con la fecha de la VENTA.
    function _gruposDeCierre(cierre) {
        const g = {};
        (cierre.ventas || []).forEach((v, i) => {
            const consig = v.tipoOperacion === 'consignacion' || v.origen === 'Consignación';
            const fecha = _isoVE(_ms(v.fecha) || _ms(cierre.fecha));
            const k = `${v.clienteId || _norm(v.clienteNombre)}|${consig ? 'C' : 'F'}|${fecha}`;
            const x = g[k] = g[k] || { appId: v.clienteId || '', nombre: v.clienteNombre || 'Sin nombre', persona: v.clienteNombrePersonal || '', tipo: consig ? 'C' : 'F', fecha, total: 0, vac: [0, 0, 0], gravado: 0, idx: [] };
            x.idx.push(i);
            x.total += Number(v.total) || 0;
            const pct = Number(v.descuentoTotalAC && v.descuentoTotalAC.porcentaje) || 0, factor = pct > 0 && pct < 100 ? 1 - pct / 100 : 1;
            (v.productos || []).forEach(p => {
                const q = p.cantidadVendida || {}, pr = p.precios || {};
                const iv = TIPOS_VACIO.indexOf(p.tipoVacio);
                if (p.manejaVacios && iv >= 0) x.vac[iv] += q.cj || 0;
                if (parseFloat(p.iva) > 0) x.gravado += ((pr.cj || 0) * (q.cj || 0) + (pr.paq || 0) * (q.paq || 0) + (pr.und || 0) * (q.und || 0)) * factor;
            });
            const dev = v.vaciosDevueltosPorTipo || {};
            TIPOS_VACIO.forEach((t, k2) => { x.vac[k2] -= Number(dev[t]) || 0; });
        });
        return Object.keys(g).sort().map(k => ({ ...g[k], total: r2(g[k].total), gravado: r2(g[k].gravado) })).filter(x => x.total || x.vac.some(Boolean));
    }

    // Movimientos que genera un cierre. Los identificadores son fijos (dependen del
    // cierre), así que repetir el proceso nunca duplica una venta.
    function _movsDeCierre(c, conocidas) {
        const out = {};
        _gruposDeCierre(c.datos).forEach((g, n) => {
            const r = _resolverCliente(g.appId, g.nombre, g.persona, conocidas);
            const cuenta = conocidas.get(r.clave);
            const ficha = _clientesApp.find(x => x.id === g.appId);
            const duplicado = !!(cuenta && cuenta.base && cuenta.base.x.some(t => t.t === g.tipo && t.d && Math.abs(_difDias(t.d, g.fecha)) <= 1 && (Math.abs(t.a - g.total) < 0.02 || Math.abs(t.a + t.r - g.total) < 0.02)));
            const flags = [];
            if (r.similar) flags.push('similar');
            if (r.nuevo) flags.push('nuevo');
            if (duplicado) flags.push('duplicado');
            const retSug = ficha && ficha.retencion && g.tipo === 'F' ? r2(g.gravado / 1.16 * 0.16 * 0.75) : 0;
            if (ficha && ficha.retencion && g.tipo === 'F') flags.push('retencion');
            out[`v_${c.id}_${n}`] = {
                clave: r.clave, cliente: r.cliente, persona: g.persona, appId: g.appId, nombreApp: g.nombre, sug: r.sug,
                fecha: g.fecha, tipo: g.total ? g.tipo : 'V', monto: g.total, ret: 0, vac: g.vac, org: 'cierre', uid: c.uid, vend: c.vend, cierre: c.id, idx: g.idx,
                est: (r.similar || duplicado) ? 'revisar' : 'ok', flags, retSug: retSug || undefined, ms: c.ms + n
            };
            // Un cliente nuevo ya queda "conocido" para las ventas siguientes
            if (r.nuevo) conocidas.set(r.clave, { k: r.clave, nombre: r.cliente, persona: g.persona, base: null });
        });
        return out;
    }

    // Lee los cierres pasados después de la base que todavía no están en ningún corte
    // atras = días hacia atrás donde buscar cierres que llegaron tarde: al hacer un corte
    // se revisa un mes; para mostrar el día en curso basta con lo que va después del último.
    async function _leerCierresPendientes(atras) {
        const yaVistos = new Set();
        _dias.forEach(d => { if (d.corte) [...(d.corte.cierres || []), ...(d.corte.omitidos || [])].forEach(c => yaVistos.add(c.id)); });
        const desde = Math.max(_msCorte(_est.fechaBase), _msCorte(_masDias(_est.corteHasta, -atras)));
        const listas = await Promise.all(_usuarios.map(async u => {
            const s = await _getDocs(_query(_collection(_db, `artifacts/${_appId}/users/${u.id}/cierres`), _where('fecha', '>', new Date(desde))));
            // Sin señal Firestore responde con lo que tenga guardado: con eso no se hace un corte
            if (s.metadata && s.metadata.fromCache) throw new Error('sin conexión con el servidor');
            return s.docs.map(d => { const x = d.data(); return { id: d.id, uid: u.id, vend: u.nombre, ms: _ms(x.fecha), datos: x }; });
        }));
        return listas.flat().filter(c => c.ms && !yaVistos.has(c.id)).sort((a, b) => a.ms - b.ms);
    }

    let _procesando = null;
    function _procesarCortes() {
        if (!_procesando) _procesando = _hacerCortes().finally(() => { _procesando = null; });
        return _procesando;
    }
    async function _hacerCortes() {
        _avisoCorte = '';
        if (!_est) return;
        if (_sinRed()) { _avisoCorte = 'Sin conexión: los cortes pendientes se harán cuando vuelva la señal.'; return; }
        try {
            const hayCorte = _msCorte(_masDias(_est.corteHasta, 1)) <= Date.now();
            let pendientes = await _leerCierresPendientes(hayCorte ? DIAS_ATRAS_TARDIOS : 0);
            const excl = new Set(_est.excluidos || []);
            for (let dia = _masDias(_est.corteHasta, 1); _msCorte(dia) <= Date.now(); dia = _masDias(dia, 1)) {
                const limite = _msCorte(dia), anterior = _msCorte(_masDias(dia, -1));
                const delDia = pendientes.filter(c => c.ms <= limite);
                const conocidas = new Map(_cuentas);
                const movs = {}, cierres = [], omitidos = [];
                delDia.forEach(c => {
                    if (excl.has(c.uid)) { omitidos.push({ id: c.id, vend: c.vend }); return; }
                    const m = _movsDeCierre(c, conocidas), l = Object.values(m), tarde = c.ms <= anterior;
                    if (tarde) l.forEach(x => x.flags.push('tardio'));
                    Object.assign(movs, m);
                    const suma = (t) => r2(l.filter(x => x.tipo === t).reduce((s, x) => s + x.monto, 0));
                    cierres.push({ id: c.id, uid: c.uid, vend: c.vend, ms: c.ms, n: l.length, ventas: suma('F'), consig: suma('C'), tarde });
                });
                const con = new Set(cierres.map(c => c.uid));
                const sinCierre = _usuarios.filter(u => !excl.has(u.id) && (u.rol === 'vendedor' || u.rol === 'user') && !con.has(u.id)).map(u => u.nombre);
                const corte = { ms: Date.now(), por: _yo(), cierres, omitidos, sinCierre };
                const hecho = await _runTransaction(_db, async (tx) => {
                    const [e, d] = await Promise.all([tx.get(_refEstado()), tx.get(_refDia(dia))]);
                    // Otro administrador lo hizo en este mismo momento, o reinició la prueba
                    if (!e.exists() || e.data().run !== _est.run || (d.exists() && d.data().corte)) return false;
                    tx.set(_refDia(dia), _limpio({ run: _est.run, dia, corte, movs }), { merge: true });
                    tx.set(_refEstado(), { corteHasta: dia }, { merge: true });
                    return true;
                });
                if (!hecho) { await _cargarTodo(); pendientes = await _leerCierresPendientes(DIAS_ATRAS_TARDIOS); if (_est.corteHasta < dia) break; continue; }
                _est.corteHasta = dia;
                const d = _dias.get(dia) || { run: _est.run, dia };
                _dias.set(dia, { ...d, corte: _limpio(corte), movs: { ...(d.movs || {}), ..._limpio(movs) } });
                _recalcular();
                const usados = new Set(delDia.map(c => c.id));
                pendientes = pendientes.filter(c => !usados.has(c.id));
            }
            _cierresEnEspera = pendientes.filter(c => !excl.has(c.uid));
        } catch (e) {
            console.error('CXC Automático: no se pudo completar el corte.', e);
            _avisoCorte = `No se pudieron leer todos los cierres (${e.message || e}). No se hizo ningún corte a medias: toque Actualizar para intentar de nuevo.`;
        }
    }

    // ═══════════════════════════ PANTALLA ═══════════════════════════
    let _tab = 'resumen';
    let _reloj = null;
    let _formPago = { medio: 'transferencia', banco: '', fecha: '' };
    let _pagoCliente = null;
    let _tasas = {};
    let _busca = '', _soloDeuda = true, _filtroComp = 'dif', _comparacion = null, _diaAbierto = null, _nuevaBase = null;

    const _tarj = (html, extra) => `<div class="bg-white border border-gray-200 rounded-xl p-3 ${extra || ''}">${html}</div>`;
    const _btn = (a, txt, datos, clase) => `<button data-a="${a}" ${Object.entries(datos || {}).map(([k, v]) => `data-${k}="${_esc(v)}"`).join(' ')} class="px-3 py-2 rounded-lg text-xs font-bold ${clase || 'text-white'}" ${clase ? '' : `style="background:${AZUL}"`}>${txt}</button>`;
    const BL = 'bg-white border border-[#16305C] text-[#16305C]', RJ = 'bg-white border border-red-300 text-red-700';
    const _tit = (t, sub) => `<h3 class="text-xs font-bold uppercase tracking-wider text-gray-500">${t}</h3>${sub ? `<p class="text-[11px] text-gray-500 mt-0.5">${sub}</p>` : ''}`;
    const _vacTxt = (v) => (v || []).map((n, i) => n ? `${n > 0 ? '+' : ''}${n} (${VACIOS[i]})` : '').filter(Boolean).join(' · ');
    const _color = (n) => n > 0.009 ? 'text-red-600' : (n < -0.009 ? 'text-green-700' : 'text-gray-500');

    window.showCxcAuto = async function () {
        if (!window.esAdmin || !window.esAdmin()) { _showModal('Acceso restringido', 'Este módulo es solo para administradores.'); return; }
        if (_floatingControls) _floatingControls.classList.add('hidden');
        _tab = 'resumen'; _comparacion = null; _diaAbierto = null; _nuevaBase = null;
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4 pt-6 w-full max-w-4xl mx-auto pb-24">
                <div id="caRaiz" class="bg-gray-50 rounded-xl shadow-lg overflow-hidden min-h-[80vh]">
                    ${window.Comun.cabecera('CXC Automático', 'Módulo de prueba · no cambia el CXC actual', 'caVolver')}
                    <div id="caTabs"></div>
                    <div id="caCuerpo" class="p-3 sm:p-4 space-y-3"></div>
                </div>
            </div>`;
        document.getElementById('caVolver').addEventListener('click', () => { clearInterval(_reloj); _showMainMenu(); });
        const raiz = document.getElementById('caRaiz');
        raiz.addEventListener('click', _alTocar);
        raiz.addEventListener('input', _alEscribir);
        raiz.addEventListener('change', _alCambiar);
        await _actualizar();
        // Si la pantalla sigue abierta a la hora del corte, se hace en ese momento
        clearInterval(_reloj);
        _reloj = setInterval(() => {
            if (!document.getElementById('caRaiz')) { clearInterval(_reloj); return; }
            if (_est && !_procesando && !_sinRed() && _msCorte(_masDias(_est.corteHasta, 1)) <= Date.now() && !document.getElementById('caPanel')) _actualizar();
        }, 60000);
    };

    async function _actualizar() {
        const c = document.getElementById('caCuerpo');
        if (c) c.innerHTML = '<p class="text-center text-gray-500 py-16 text-sm">Leyendo cierres y cuentas...</p>';
        try {
            await _cargarTodo();
            await _procesarCortes();
        } catch (e) {
            console.error('CXC Automático: error al cargar.', e);
            const c2 = document.getElementById('caCuerpo');
            if (c2) c2.innerHTML = _tarj(`<p class="text-sm text-red-700 font-semibold">No se pudo abrir la prueba</p><p class="text-xs text-gray-600 mt-1">${_esc(e.message || e)}</p><div class="mt-3">${_btn('actualizar', 'Intentar de nuevo')}</div>`);
            return;
        }
        _comparacion = null;
        _pintar();
    }

    function _pintar() {
        const c = document.getElementById('caCuerpo'), t = document.getElementById('caTabs');
        if (!c) return;
        if (!_est || !_est.run || _nuevaBase) { t.innerHTML = ''; c.innerHTML = _vistaInicio(); return; }
        const porVer = _porAtender().length;
        const tabs = [['resumen', 'Resumen'], ['clientes', 'Clientes'], ['pagos', 'Pagos'], ['cortes', 'Cortes'], ['comparar', 'Comparar'], ['ajustes', 'Ajustes']];
        t.innerHTML = `<div class="flex overflow-x-auto bg-white border-b border-gray-200">${tabs.map(([k, n]) => `<button data-a="tab" data-k="${k}" class="flex-1 px-3 py-2.5 text-xs font-bold whitespace-nowrap border-b-2 ${_tab === k ? 'border-[#16305C] text-[#16305C]' : 'border-transparent text-gray-500'}">${n}${k === 'resumen' && porVer ? ` <span class="px-1.5 py-0.5 rounded-full bg-amber-400 text-amber-950 text-[10px]">${porVer}</span>` : ''}</button>`).join('')}</div>`;
        c.innerHTML = ({ resumen: _vistaResumen, clientes: _vistaClientes, pagos: _vistaPagos, cortes: _vistaCortes, comparar: _vistaComparar, ajustes: _vistaAjustes })[_tab]();
        if (_tab === 'pagos') _refrescarPago();
        if (_tab === 'comparar' && !_comparacion) _comparar();
    }

    // ─────────── Inicio: cargar el archivo ───────────
    function _vistaInicio() {
        if (!_nuevaBase) return _tarj(`
            <h3 class="font-bold text-[#16305C]">Iniciar la prueba</h3>
            <p class="text-sm text-gray-600 mt-1">Cargue el archivo del CXC (el PDF original o su Excel). A partir de ahí este módulo lleva las cuentas solo, con los cierres de los vendedores y los pagos que se monten aquí.</p>
            <p class="text-xs text-gray-500 mt-2">No cambia el CXC actual ni Gestión CXC: la prueba se guarda aparte.</p>
            <label class="mt-3 block w-full py-3 text-center text-white font-bold rounded-lg cursor-pointer text-sm" style="background:${AZUL}">Elegir archivo del CXC<input id="caArchivo" type="file" accept=".pdf,.xlsx,.xls" class="hidden"></label>`);
        const b = _nuevaBase, tot = r2(b.clientes.reduce((s, c) => s + c.a, 0)), v = [0, 1, 2].map(i => b.clientes.reduce((s, c) => s + (c.v[i] || 0), 0));
        return _tarj(`
            <h3 class="font-bold text-[#16305C]">Revise antes de iniciar</h3>
            <p class="text-xs text-gray-500">${_esc(b.archivo)}${b.fecha ? ` · CXC del ${_f(b.fecha)}` : ''}</p>
            <div class="grid grid-cols-3 gap-2 text-center my-3">
                <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">CLIENTES</p><p class="font-bold">${b.clientes.length}</p></div>
                <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">DEUDA TOTAL</p><p class="font-bold">${_usd(tot)}</p></div>
                <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">VACÍOS</p><p class="font-bold text-xs">${v.map((n, i) => `${VACIOS[i]}: ${n}`).join('<br>')}</p></div>
            </div>
            ${b.hojasSinNombre.length ? `<p class="text-xs text-amber-700 mb-2">No se pudo leer el nombre en: ${b.hojasSinNombre.map(_esc).join(', ')}</p>` : ''}
            <p class="text-xs text-gray-600 mb-2">Compare la deuda total con la de la primera página del archivo. Puede variar en centavos si esa lista deja por fuera alguna ficha.</p>
            <label class="block text-xs font-bold text-gray-700 mt-2">Este CXC ya incluye los cierres hasta el día:
                <input id="caFechaBase" type="date" value="${b.fecha || _masDias(_hoy(), -1)}" max="${_hoy()}" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal"></label>
            <p class="text-[11px] text-gray-500 mt-1">Solo se tomarán los cierres pasados después de las ${TXT_CORTE} de ese día.</p>
            <p class="text-xs font-bold text-gray-700 mt-3">Vendedores que entran al corte:</p>
            ${_listaVendedores(new Set((_est && _est.excluidos) || _usuarios.filter(u => u.prueba).map(u => u.id)))}
            <div class="flex gap-2 mt-4">${_btn('cancelarBase', 'Cancelar', {}, BL + ' flex-1')}${_btn('iniciar', 'Iniciar la prueba', {}, 'bg-[#16305C] text-white flex-1')}</div>`);
    }
    const _listaVendedores = (excl) => `<div class="mt-1 grid sm:grid-cols-2 gap-1">${_usuarios.map(u => `<label class="flex items-center gap-2 text-sm py-1"><input type="checkbox" class="caVend w-4 h-4" value="${_esc(u.id)}" ${excl.has(u.id) ? '' : 'checked'}> ${_esc(u.nombre)} <span class="text-[10px] text-gray-400">${u.rol === 'admin' ? 'admin' : (u.prueba ? 'ruta de prueba' : '')}</span></label>`).join('')}</div>`;

    async function _iniciarPrueba() {
        const fecha = document.getElementById('caFechaBase').value;
        if (!fecha || fecha > _hoy()) { _showModal('Fecha no válida', 'Indique hasta qué día incluye cierres este CXC (no puede ser una fecha futura).'); return; }
        if (!_exigeRed()) return;
        const excluidos = [...document.querySelectorAll('.caVend')].filter(i => !i.checked).map(i => i.value);
        const b = _nuevaBase, run = _id('p');
        _showModal('Guardando', 'Guardando el CXC de prueba...', null, '', null, false);
        try {
            const bloques = []; let actual = [], tam = 0;
            b.clientes.forEach(c => { const n = JSON.stringify(c).length; if (tam + n > TAM_BLOQUE && actual.length) { bloques.push(actual); actual = []; tam = 0; } actual.push(c); tam += n; });
            if (actual.length) bloques.push(actual);
            for (let i = 0; i < bloques.length; i++) await _setDoc(_doc(_db, `${RUTA()}/cxc_auto_base`, `${run}_${i}`), { run, json: JSON.stringify(bloques[i]) });
            // El estado va de último: si algo falla antes, la prueba anterior sigue intacta
            const est = {
                run, fechaBase: fecha, corteHasta: fecha, bloques: bloques.length, archivo: b.archivo, fechaArchivo: b.fecha || '',
                nClientes: b.clientes.length, deudaBase: r2(b.clientes.reduce((s, c) => s + c.a, 0)), excluidos, vinculos: (_est && _est.vinculos) || {}, creadoMs: Date.now(), creadoPor: _yo()
            };
            await _setDoc(_refEstado(), est);
            _nuevaBase = null; _tab = 'resumen';
            document.getElementById('modalContainer')?.classList.add('hidden');
            await _actualizar();
        } catch (e) { console.error('CXC Automático: no se pudo iniciar.', e); _showModal('Error', `No se pudo guardar la prueba: ${_esc(e.message || e)}`); }
    }

    // ─────────── Resumen ───────────
    const _FLAGS = { similar: 'Nombre parecido', nuevo: 'Cliente nuevo', duplicado: 'Posible duplicado', retencion: 'Aplica retención', tardio: 'Cierre llegó tarde' };
    // Casos del día que piden una decisión del administrador
    const _porAtender = () => _todosMovs().filter(m => m.est !== 'anulado' && !m.rev && (m.flags || []).some(f => f !== 'tardio'));

    function _tarjetaCaso(m) {
        const d = { dia: m.dia, id: m.id }, cab = `<div class="flex justify-between gap-2"><p class="font-bold text-sm text-gray-800">${_esc(m.nombreApp || m.cliente)}</p><p class="font-bold text-sm shrink-0">${_usd(m.monto)}</p></div><p class="text-[11px] text-gray-500">${NOMBRE_TIPO[m.tipo]} del ${_f(m.fecha)} · ${_esc(m.vend || '')}</p>`;
        const fl = m.flags || [];
        let txt, bts;
        if (fl.includes('similar')) {
            const s = _cuentas.get(m.sug);
            txt = `<b>¿Es el mismo cliente?</b> En el CXC hay uno parecido: <b>${_esc(s ? s.nombre : '')}</b>. La venta no se suma hasta que lo confirme; la respuesta queda guardada para las próximas ventas.`;
            bts = _btn('vincular', 'Sí, es el mismo', { ...d, k: m.sug }) + _btn('elegirCuenta', 'Es otro del CXC', d, BL) + _btn('esNuevo', 'Es cliente nuevo', d, BL);
        } else if (fl.includes('duplicado')) {
            txt = 'El CXC que se cargó al iniciar <b>ya tiene una factura con este monto y fecha</b>. No se suma hasta que lo confirme.';
            bts = _btn('descartar', 'Ya estaba: no sumarla', d) + _btn('incluir', 'Es otra venta: sumarla', d, BL);
        } else if (fl.includes('nuevo')) {
            txt = '<b>Cliente nuevo:</b> no aparece en el CXC cargado. Ya se le abrió su cuenta. Revise que no exista con otro nombre.';
            bts = _btn('visto', 'Es nuevo, está bien', d) + _btn('elegirCuenta', 'Existe con otro nombre', d, BL);
        } else {
            txt = `Este cliente <b>aplica retención</b>. La factura se sumó completa. Si va a entregar comprobante, se puede separar la retención${m.retSug ? ` (calculada: <b>${_usd(m.retSug)}</b>)` : ''}.`;
            bts = _btn('separarRet', 'Separar retención', d) + _btn('visto', 'Dejar completa', d, BL);
        }
        return `<div class="border border-amber-300 bg-amber-50 rounded-lg p-3">${cab}<p class="text-xs text-gray-700 my-2">${txt}</p><div class="flex flex-wrap gap-2">${bts}</div></div>`;
    }

    function _vistaResumen() {
        const cs = [..._cuentas.values()], deuda = r2(cs.reduce((s, c) => s + c.saldo, 0)), v = [0, 1, 2].map(i => cs.reduce((s, c) => s + c.vac[i], 0));
        const casos = _porAtender(), hoy = _masDias(_est.corteHasta, 1), espera = _cierresEnEspera;
        const pagosHoy = _movs(_diaDeTrabajo(Date.now())).filter(m => m.est === 'ok' && m.org === 'pago');
        return `
            ${_avisoCorte ? _tarj(`<p class="text-xs text-red-700 font-semibold">${_esc(_avisoCorte)}</p>`, '!border-red-300 !bg-red-50') : ''}
            <div class="rounded-xl p-4 text-white" style="background:${AZUL}">
                <div class="flex justify-between items-start gap-2">
                    <div><p class="text-[10px] text-blue-100/80">DEUDA TOTAL EN LA PRUEBA</p><p class="text-2xl font-extrabold">${_usd(deuda)}</p></div>
                    <button data-a="actualizar" class="px-3 py-1.5 bg-white/10 rounded-md text-xs font-bold">Actualizar</button>
                </div>
                <p class="text-[11px] text-blue-100/80 mt-1">Vacíos: ${v.map((n, i) => `${VACIOS[i]}: ${n}`).join(' · ')}</p>
                <p class="text-[11px] text-blue-100/80">Último corte: <b class="text-white">${_est.corteHasta === _est.fechaBase ? 'todavía ninguno' : _f(_est.corteHasta)}</b> · Próximo: <b class="text-white">${_f(hoy)}, ${TXT_CORTE}</b></p>
                <p class="text-[11px] text-blue-100/80">Empezó con el CXC del ${_f(_est.fechaBase)} (${_est.nClientes} clientes, ${_usd(_est.deudaBase)})</p>
            </div>
            ${casos.length ? _tarj(`${_tit(`Casos por atender (${casos.length})`)}<div class="space-y-2 mt-2">${casos.map(_tarjetaCaso).join('')}</div>`) : ''}
            ${_tarj(`${_tit(`Día en curso · ${_nomDia(hoy)} ${_f(hoy)}`, `Entra al corte de las ${TXT_CORTE}`)}
                <div class="mt-2 space-y-1">${espera.map(c => { const g = _gruposDeCierre(c.datos); return `<div class="flex justify-between text-sm"><span>${_esc(c.vend)} <span class="text-[10px] text-gray-400">${_f(_isoVE(c.ms)).slice(0, 5)} ${_hora(c.ms)} · ${g.length} venta(s)</span></span><b>${_usd(g.reduce((s, x) => s + x.total, 0))}</b></div>`; }).join('') || '<p class="text-xs text-gray-500">Todavía no hay cierres nuevos.</p>'}</div>
                <p class="text-xs text-gray-600 mt-2 pt-2 border-t border-gray-100">Pagos montados: <b>${pagosHoy.length}</b> por <b>${_usd(-pagosHoy.reduce((s, m) => s + m.monto, 0))}</b></p>
                <div class="flex flex-wrap gap-2 mt-3">${_btn('tab', 'Montar un pago', { k: 'pagos' })}${_btn('nuevaNota', 'Agregar nota del día', { dia: hoy }, BL)}</div>
                ${_listaNotas(hoy)}`)}`;
    }

    function _listaNotas(dia) {
        const n = Object.entries((_dias.get(dia) || {}).notas || {}).filter(([, x]) => !x.borrada).sort((a, b) => a[1].ms - b[1].ms);
        return n.length ? `<div class="mt-3 space-y-1.5">${n.map(([id, x]) => `<div class="border-l-4 border-blue-300 bg-blue-50 rounded-r-lg px-2.5 py-1.5"><div class="flex justify-between gap-2"><p class="text-[11px] font-bold text-[#16305C]">${_esc(x.tipo)}${x.cliente ? ' · ' + _esc(x.cliente) : ''}</p><button data-a="borrarNota" data-dia="${dia}" data-id="${id}" class="text-gray-400 text-sm leading-none" title="Quitar nota">×</button></div><p class="text-xs text-gray-700 whitespace-pre-line">${_esc(x.texto)}</p><p class="text-[10px] text-gray-400">${_esc(x.por)} · ${_f(_isoVE(x.ms))} ${_hora(x.ms)}</p></div>`).join('')}</div>` : '';
    }

    // ─────────── Clientes ───────────
    function _vistaClientes() {
        return `<input id="caBuscar" type="search" value="${_esc(_busca)}" placeholder="Buscar cliente..." autocomplete="off" class="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-base outline-none focus:border-[#16305C]">
            <label class="flex items-center gap-2 text-xs text-gray-600"><input id="caSoloDeuda" type="checkbox" ${_soloDeuda ? 'checked' : ''}> Solo clientes con saldo distinto de cero</label>
            <div id="caLista" class="space-y-1.5">${_filasClientes()}</div>`;
    }
    function _buscarCuentas(q) {
        const pal = _norm(q).split(' ').filter(Boolean);
        return [..._cuentas.values()].filter(c => { const t = _norm(c.nombre + ' ' + c.persona); return pal.every(p => t.includes(p)); }).sort((a, b) => a.nombre.localeCompare(b.nombre));
    }
    function _filasClientes() {
        const l = _buscarCuentas(_busca).filter(c => _busca || !_soloDeuda || Math.abs(c.saldo) > 0.009);
        return `<p class="text-[11px] text-gray-500">${l.length} cliente(s) · ${_usd(l.reduce((s, c) => s + c.saldo, 0))}</p>` + l.slice(0, 80).map(c => `
            <button data-a="cuenta" data-k="${_esc(c.k)}" class="w-full text-left bg-white border border-gray-200 rounded-lg px-3 py-2 flex justify-between items-center gap-2">
                <span class="min-w-0"><span class="block text-sm font-semibold text-gray-800 truncate">${_esc(c.nombre)}</span><span class="block text-[11px] text-gray-500 truncate">${_esc(c.persona)}${c.nuevo ? ' <b class="text-amber-700">· nuevo</b>' : ''}${c.movs.length ? ` · ${c.movs.length} mov. en la prueba` : ''}</span></span>
                <span class="font-bold text-sm shrink-0 ${_color(c.saldo)}">${_usd(c.saldo)}</span></button>`).join('') + (l.length > 80 ? '<p class="text-center text-xs text-gray-500 py-2">Hay más: use el buscador.</p>' : '');
    }

    function _filaMov(m, conCliente) {
        const an = m.est === 'anulado', rv = m.est === 'revisar', v = _vacTxt(m.vac);
        const det = [m.vend, m.medio && MEDIOS[m.medio] ? MEDIOS[m.medio].txt : '', m.banco, m.ref ? 'Ref. ' + m.ref : '', m.moneda && m.moneda !== '$' ? `${m.moneda} ${_bs(m.montoOrig)} a ${_bs(m.tasa)}` : '', m.ret ? `Retención ${_usd(m.ret)}` : '', v ? `Vacíos ${v}` : '', m.nota].filter(Boolean).map(_esc).join(' · ');
        return `<div class="flex justify-between gap-2 py-1.5 border-b border-gray-100 ${an ? 'opacity-50' : ''}">
            <div class="min-w-0"><p class="text-xs font-semibold text-gray-800 ${an ? 'line-through' : ''}">${conCliente ? _esc(m.cliente) + ' · ' : ''}${_f(m.fecha)} · ${NOMBRE_TIPO[m.tipo] || m.tipo}${rv ? ' <span class="text-amber-700">(por confirmar, no suma)</span>' : ''}</p><p class="text-[11px] text-gray-500">${det}</p>${an ? `<p class="text-[10px] text-red-600">Anulado por ${_esc(m.anulPor || '')}${m.motivo ? ': ' + _esc(m.motivo) : ''}</p>` : ''}</div>
            <div class="text-right shrink-0"><p class="text-sm font-bold ${an ? 'line-through text-gray-400' : _color(m.monto)}">${_usd(m.monto)}</p>
            <div class="flex gap-2 justify-end">${m.org === 'cierre' ? `<button data-a="verVenta" data-dia="${m.dia}" data-id="${m.id}" class="text-[11px] font-bold text-[#16305C] underline">Ver venta</button>` : ''}<button data-a="${an ? 'restaurar' : 'anular'}" data-dia="${m.dia}" data-id="${m.id}" class="text-[11px] font-bold ${an ? 'text-[#16305C]' : 'text-red-600'} underline">${an ? 'Restaurar' : 'Anular'}</button></div></div></div>`;
    }

    function _panelCuenta(k) {
        const c = _cuentas.get(k); if (!c) return;
        const nuevos = _todosMovs().filter(m => m.clave === k).reverse(), viejos = c.base ? [...c.base.x].reverse() : [];
        _panel(c.nombre, c.persona, `
            <div class="grid grid-cols-3 gap-2 text-center mb-3">
                <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">DEUDA</p><p class="font-extrabold ${_color(c.saldo)}">${_usd(c.saldo)}</p></div>
                <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">VACÍOS</p><p class="font-bold text-xs">${_vacTxt(c.vac) || '0'}</p></div>
                <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">RETENCIÓN PEND.</p><p class="font-bold">${_usd(c.ret)}</p></div>
            </div>
            <div class="flex flex-wrap gap-2 mb-3">${_btn('pagarA', 'Montar pago', { k })}${_btn('otroMov', 'Otro movimiento', { k }, BL)}${_btn('nuevaNota', 'Nota', { dia: _diaDeTrabajo(Date.now()), k }, BL)}</div>
            ${_tit('Desde que empezó la prueba')}
            <div class="mb-3">${nuevos.map(m => _filaMov(m)).join('') || '<p class="text-xs text-gray-500 py-2">Sin movimientos.</p>'}</div>
            ${c.base ? `${_tit('Del CXC cargado', `Saldo con el que empezó: ${_usd(c.base.a)}`)}
            <div>${viejos.slice(0, 40).map(t => `<div class="flex justify-between text-xs py-1 border-b border-gray-100"><span>${_f(t.d)} · ${NOMBRE_TIPO[t.t] || _esc(t.t)}${t.v ? ` <span class="text-gray-400">vacíos ${_vacTxt(t.v)}</span>` : ''}${t.r && t.t !== 'R' ? ` <span class="text-gray-400">ret. ${_usd(t.r)}</span>` : ''}</span><b class="${_color(t.a)}">${_usd(t.a)}</b></div>`).join('')}${viejos.length > 40 ? `<p class="text-[11px] text-gray-500 py-1">Se muestran los últimos 40 de ${viejos.length}.</p>` : ''}</div>` : ''}`);
    }

    // ─────────── Panel sobre la pantalla (estado de cuenta, formularios) ───────────
    function _panel(titulo, sub, html) {
        _cerrarPanel();
        const p = document.createElement('div');
        p.id = 'caPanel';
        p.className = 'fixed inset-0 z-[9000] bg-black/50 flex items-end sm:items-center justify-center sm:p-4';
        p.innerHTML = `<div class="bg-white w-full sm:max-w-xl rounded-t-2xl sm:rounded-xl overflow-hidden flex flex-col max-h-[92vh]">
            <div class="px-4 py-3 flex items-center justify-between gap-2 text-white shrink-0" style="background:${AZUL}"><div class="min-w-0"><p class="font-bold text-sm truncate">${_esc(titulo)}</p><p class="text-[11px] text-blue-100/80 truncate">${_esc(sub || '')}</p></div><button data-a="cerrarPanel" class="px-3 py-1.5 bg-white/10 rounded-md text-xs font-bold shrink-0">Cerrar</button></div>
            <div id="caPanelCuerpo" class="p-4 overflow-y-auto">${html}</div></div>`;
        document.body.appendChild(p);
        p.addEventListener('click', (e) => { if (e.target === p) _cerrarPanel(); else _alTocar(e); });
        p.addEventListener('input', _alEscribir);
    }
    function _cerrarPanel() { document.getElementById('caPanel')?.remove(); }
    const _val = (id) => (document.getElementById(id)?.value || '').trim();
    const _campo = (id, et, extra, tipo) => `<label class="block text-xs font-bold text-gray-700">${et}<input id="${id}" type="${tipo || 'text'}" ${extra || ''} class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal outline-none focus:border-[#16305C]"></label>`;
    const _num = (t) => { const n = _numeroVE(t); return isNaN(n) ? 0 : n; };

    // ─────────── Pagos ───────────
    async function _tasaDe(iso) {
        if (!iso) return 0;
        if (_tasas[iso] === undefined) {
            try { const s = await _getDoc(_doc(_db, `${RUTA()}/tasas_bcv`, iso)); _tasas[iso] = s.exists() ? Number(s.data().rate) || 0 : 0; } catch (e) { return 0; }
        }
        return _tasas[iso];
    }
    function _vistaPagos() {
        const dia = _diaDeTrabajo(Date.now()), f = _formPago;
        const lista = _movs(dia).filter(m => m.org === 'pago').sort((a, b) => b.ms - a.ms), ok = lista.filter(m => m.est === 'ok');
        const porMedio = {}; ok.forEach(m => { porMedio[m.medio] = r2((porMedio[m.medio] || 0) - (m.tipo === 'R' ? m.ret : m.monto)); });
        return _tarj(`${_tit('Montar un pago', 'Móntelo cuando ya lo haya verificado en el banco')}
            <div class="mt-3 space-y-3">
                <div id="caPagoCliente"></div>
                <div class="grid grid-cols-2 gap-2">
                    ${_campo('caPagoFecha', 'Fecha del pago', `value="${f.fecha || _hoy()}" max="${_hoy()}"`, 'date')}
                    <label class="block text-xs font-bold text-gray-700">Medio<select id="caPagoMedio" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal bg-white">${Object.entries(MEDIOS).map(([k, m]) => `<option value="${k}" ${f.medio === k ? 'selected' : ''}>${m.txt}</option>`).join('')}</select></label>
                </div>
                <div class="grid grid-cols-2 gap-2">
                    ${_campo('caPagoMonto', '<span id="caPagoMontoEt">Monto</span>', 'inputmode="decimal" autocomplete="off" placeholder="0,00"')}
                    <div id="caPagoTasaCaja">${_campo('caPagoTasa', 'Tasa', 'inputmode="decimal" autocomplete="off"')}</div>
                </div>
                <div class="grid grid-cols-2 gap-2" id="caPagoBancoCaja">
                    ${_campo('caPagoBanco', 'Banco', `list="caBancos" value="${_esc(f.banco)}" autocomplete="off"`)}
                    ${_campo('caPagoRef', 'Referencia', 'autocomplete="off"')}
                    <datalist id="caBancos">${BANCOS.map(b => `<option value="${b}">`).join('')}</datalist>
                </div>
                ${_campo('caPagoNota', 'Nota (opcional)', 'maxlength="200" autocomplete="off"')}
                <div id="caPagoCalculo" class="text-sm bg-gray-50 rounded-lg p-2.5"></div>
                <button data-a="guardarPago" class="w-full py-3 rounded-lg text-white font-bold text-sm" style="background:${AZUL}">Guardar pago</button>
            </div>`)
            + _tarj(`${_tit(`Pagos montados hoy (${ok.length})`, Object.entries(porMedio).map(([k, n]) => `${MEDIOS[k] ? MEDIOS[k].txt : k}: ${_usd(n)}`).join(' · '))}
                <div class="mt-2">${lista.map(m => _filaMov(m, true)).join('') || '<p class="text-xs text-gray-500">Ninguno todavía.</p>'}</div>`);
    }
    function _pintarClientePago() {
        const d = document.getElementById('caPagoCliente'); if (!d) return;
        const c = _pagoCliente && _cuentas.get(_pagoCliente);
        d.innerHTML = c
            ? `<div class="flex justify-between items-center gap-2 border border-blue-300 bg-blue-50 rounded-lg px-3 py-2"><div class="min-w-0"><p class="text-sm font-bold text-gray-800 truncate">${_esc(c.nombre)}</p><p class="text-[11px] text-gray-600">Debe <b>${_usd(c.saldo)}</b>${Math.abs(c.ret) > 0.009 ? ` · retención pendiente ${_usd(c.ret)}` : ''}</p></div><button data-a="quitarClientePago" class="text-xs font-bold text-[#16305C] underline shrink-0">Cambiar</button></div>`
            : `<label class="block text-xs font-bold text-gray-700">Cliente<input id="caPagoBuscar" type="search" autocomplete="off" placeholder="Escriba el nombre" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal outline-none focus:border-[#16305C]"></label><div id="caPagoLista" class="space-y-1 mt-1"></div>`;
    }
    const _opciones = (q, accion, extra) => _norm(q).length < 2 ? '' : (_buscarCuentas(q).slice(0, 8).map(c => `<button data-a="${accion}" data-k="${_esc(c.k)}" ${extra || ''} class="w-full flex justify-between gap-2 text-left border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white"><span class="truncate">${_esc(c.nombre)}</span><b class="shrink-0 ${_color(c.saldo)}">${_usd(c.saldo)}</b></button>`).join('') || '<p class="text-xs text-gray-500">No hay clientes con ese nombre.</p>');

    async function _refrescarPago(cambioTasa) {
        _pintarClientePago();
        const med = MEDIOS[_formPago.medio], tasa = document.getElementById('caPagoTasa'); if (!tasa) return;
        document.getElementById('caPagoTasaCaja').classList.toggle('hidden', med.moneda === '$');
        document.getElementById('caPagoBancoCaja').classList.toggle('hidden', med.tipo !== 'T');
        document.getElementById('caPagoMontoEt').textContent = `Monto en ${med.moneda === '$' ? 'dólares' : (med.moneda === 'Bs' ? 'bolívares' : 'pesos')}`;
        if (med.moneda === 'Bs' && cambioTasa !== false) {
            const iso = _val('caPagoFecha'), t = await _tasaDe(iso), el = document.getElementById('caPagoTasa');
            if (el && _val('caPagoFecha') === iso) { el.value = t ? String(t).replace('.', ',') : ''; el.placeholder = t ? '' : 'Sin tasa ese día'; }
        } else if (med.moneda === 'COP' && cambioTasa !== false) {
            let g = ''; try { g = localStorage.getItem('caTasaCOP') || ''; } catch (e) { /* sin almacenamiento */ }
            tasa.value = g; tasa.placeholder = 'Pesos por dólar';
        }
        _calcularPago();
    }
    function _datosPago() {
        const med = MEDIOS[_formPago.medio], orig = _num(_val('caPagoMonto')), tasa = med.moneda === '$' ? 1 : _num(_val('caPagoTasa'));
        return { med, orig, tasa, usd: orig > 0 && tasa > 0 ? r2(orig / tasa) : 0 };
    }
    function _calcularPago() {
        const d = document.getElementById('caPagoCalculo'); if (!d) return;
        const { med, orig, tasa, usd } = _datosPago(), c = _pagoCliente && _cuentas.get(_pagoCliente);
        if (!usd) { d.innerHTML = `<span class="text-gray-500 text-xs">${orig && !tasa ? 'Falta la tasa.' : 'Indique el monto para ver cómo queda la cuenta.'}</span>`; return; }
        const queda = c ? r2((med.tipo === 'R' ? c.ret : c.saldo) - usd) : 0;
        d.innerHTML = `${med.moneda === '$' ? '' : `${med.moneda} ${_bs(orig)} ÷ ${_bs(tasa)} = `}<b>${_usd(usd)}</b>${c ? `<br><span class="text-xs text-gray-600">${med.tipo === 'R' ? 'Retención pendiente' : 'Deuda'}: ${_usd(med.tipo === 'R' ? c.ret : c.saldo)} → <b class="${_color(queda)}">${_usd(queda)}</b>${queda < -0.009 ? ' (saldo a favor)' : ''}</span>` : ''}`;
    }
    // Avisa si el pago ya está montado (mismo cliente y monto cerca de esa fecha, o misma referencia)
    function _pagoRepetido(k, tipo, monto, fecha, ref) {
        const l = [];
        const c = _cuentas.get(k), cerca = (f) => f && Math.abs(_difDias(f, fecha)) <= 2;
        const val = (t) => tipo === 'R' ? t.r : t.a;
        if (c && c.base) c.base.x.forEach(t => { if (t.t === tipo && cerca(t.d) && Math.abs(val(t) + monto) < 0.02) l.push(`${_f(t.d)} · ${_usd(monto)}, en el CXC cargado al iniciar`); });
        _todosMovs().forEach(m => {
            if (m.est === 'anulado' || m.org !== 'pago') return;
            const v = m.tipo === 'R' ? m.ret : m.monto;
            if (m.clave === k && m.tipo === tipo && cerca(m.fecha) && Math.abs(v + monto) < 0.02) l.push(`${_f(m.fecha)} · ${_usd(monto)}, montado por ${m.por || ''}`);
            else if (ref && ref.length >= 4 && m.ref === ref) l.push(`Referencia ${ref} · ${m.cliente} · ${_f(m.fecha)} · ${_usd(-v)}`);
        });
        return l;
    }
    async function _guardarPago(boton) {
        const c = _pagoCliente && _cuentas.get(_pagoCliente), { med, orig, tasa, usd } = _datosPago(), fecha = _val('caPagoFecha'), ref = _val('caPagoRef');
        if (!c) { _showModal('Falta el cliente', 'Escoja el cliente que hizo el pago.'); return; }
        if (!usd) { _showModal('Falta el monto', orig && !tasa ? 'Indique la tasa de cambio.' : 'Indique el monto del pago.'); return; }
        if (!fecha || fecha > _hoy()) { _showModal('Fecha no válida', 'La fecha del pago no puede ser futura.'); return; }
        if (!_exigeRed()) return;
        const guardar = async () => {
            if (boton) { boton.disabled = true; boton.textContent = 'Guardando...'; }
            const id = _id('p'), esR = med.tipo === 'R';
            try {
                await _guardarEnDia(_diaDeTrabajo(Date.now()), { movs: { [id]: {
                    clave: c.k, cliente: c.nombre, fecha, tipo: med.tipo, monto: esR ? 0 : -usd, ret: esR ? -usd : 0, org: 'pago', est: 'ok', medio: _formPago.medio,
                    moneda: med.moneda, montoOrig: orig, tasa, banco: med.tipo === 'T' ? _val('caPagoBanco') : '', ref: med.tipo === 'T' ? ref : '', nota: _val('caPagoNota'), ms: Date.now(), por: _yo()
                } } });
                if (med.moneda === 'COP') { try { localStorage.setItem('caTasaCOP', _val('caPagoTasa')); } catch (e) { /* sin almacenamiento */ } }
                // Se conservan fecha, medio y banco para montar el siguiente
                _formPago.fecha = fecha; _formPago.banco = _val('caPagoBanco'); _pagoCliente = null;
                _pintar();
                document.getElementById('caPagoBuscar')?.focus();
            } catch (e) {
                console.error('CXC Automático: no se pudo guardar el pago.', e);
                if (boton) { boton.disabled = false; boton.textContent = 'Guardar pago'; }
                _showModal('Error', 'No se pudo guardar el pago. Intente de nuevo.');
            }
        };
        const rep = _pagoRepetido(c.k, med.tipo, usd, fecha, ref);
        if (rep.length) _showModal('Este pago puede estar repetido', `<div class="text-left text-sm">Ya hay uno igual o con la misma referencia:<br><br>${rep.slice(0, 5).map(x => '• ' + _esc(x)).join('<br>')}<br><br>¿Guardarlo de todas formas?</div>`, guardar, 'Sí, guardar');
        else guardar();
    }

    // ─────────── Cortes ───────────
    function _vistaCortes() {
        if (_diaAbierto) return _detalleDia(_diaAbierto);
        const dias = [..._dias.keys()].filter(d => _dias.get(d).corte || (d <= _est.corteHasta && _movs(d).length)).sort().reverse();
        return dias.map(d => {
            const x = _dias.get(d), m = _movs(d).filter(y => y.est === 'ok'), suma = (f) => r2(m.filter(f).reduce((s, y) => s + y.monto, 0));
            const notas = Object.values(x.notas || {}).filter(n => !n.borrada).length, saldo = r2([..._calcular(d).values()].reduce((s, c) => s + c.saldo, 0));
            return `<button data-a="abrirDia" data-dia="${d}" class="w-full text-left bg-white border border-gray-200 rounded-xl p-3">
                <div class="flex justify-between"><p class="font-bold text-sm text-[#16305C] capitalize">${_nomDia(d)} ${_f(d)}</p><p class="font-bold text-sm">${_usd(saldo)}</p></div>
                <p class="text-xs text-gray-600 mt-0.5">${x.corte ? x.corte.cierres.length : 0} cierre(s) · Ventas ${_usd(suma(y => y.org === 'cierre'))} · Pagos ${_usd(-suma(y => y.org === 'pago'))}${notas ? ` · ${notas} nota(s)` : ''}</p></button>`;
        }).join('') || _tarj(`<p class="text-sm text-gray-600">Todavía no hay cortes. El primero será el ${_f(_masDias(_est.corteHasta, 1))} a las ${TXT_CORTE}</p>`);
    }
    function _detalleDia(dia) {
        const x = _dias.get(dia), c = x.corte || { cierres: [] }, ms = _movs(dia).sort((a, b) => (a.cliente || '').localeCompare(b.cliente || ''));
        const ventas = ms.filter(m => m.org === 'cierre'), otros = ms.filter(m => m.org !== 'cierre');
        const nov = ventas.filter(m => (m.flags || []).length || m.rev);
        return `<div class="flex justify-between items-center"><p class="font-bold text-[#16305C] capitalize">${_nomDia(dia)} ${_f(dia)}</p>${_btn('cerrarDia', '← Todos los cortes', {}, BL)}</div>
            ${_tarj(`${_tit('Cierres de vendedores', `Pasados hasta las ${TXT_CORTE}`)}<div class="mt-2">${c.cierres.map(v => `<div class="flex justify-between text-sm py-1 border-b border-gray-100"><span>${_esc(v.vend)} <span class="text-[11px] text-gray-500">${v.tarde ? `<b class="text-amber-700">llegó tarde (${_f(_isoVE(v.ms))})</b>` : _hora(v.ms)} · ${v.n} factura(s)${v.consig ? ` · consignación ${_usd(v.consig)}` : ''}</span></span><b>${_usd(v.ventas)}</b></div>`).join('') || '<p class="text-xs text-gray-500">Ningún vendedor pasó cierre.</p>'}
                ${c.cierres.length ? `<div class="flex justify-between text-sm font-bold pt-1.5"><span>Total ventas</span><span>${_usd(c.cierres.reduce((s, v) => s + v.ventas, 0))}</span></div>` : ''}</div>
                ${(c.sinCierre || []).length ? `<p class="text-xs text-gray-600 mt-2"><b>Sin cierre ese día:</b> ${c.sinCierre.map(_esc).join(', ')}</p>` : ''}
                ${(c.omitidos || []).length ? `<p class="text-xs text-gray-500 mt-1">No incluidos (vendedor excluido): ${c.omitidos.map(o => _esc(o.vend)).join(', ')}</p>` : ''}`)}
            ${_tarj(`<div class="flex justify-between items-center">${_tit('Notas y casos del día')}${_btn('nuevaNota', 'Agregar nota', { dia }, BL)}</div>
                ${nov.length ? `<div class="mt-2 space-y-0.5">${nov.map(m => `<p class="text-xs text-gray-700">• ${(m.flags || []).length ? `<b>${m.flags.map(f => _FLAGS[f]).join(', ')}:</b> ` : ''}${_esc(m.nombreApp || m.cliente)} (${_usd(m.monto)})${m.rev ? ` <span class="text-green-700">✓ ${_esc(m.rev)}</span>` : ''}</p>`).join('')}</div>` : ''}${_listaNotas(dia)}${!nov.length && !Object.keys(x.notas || {}).length ? '<p class="text-xs text-gray-500 mt-1">Sin novedades.</p>' : ''}`)}
            ${_tarj(`${_tit(`Pagos y otros movimientos (${otros.length})`)}${otros.map(m => _filaMov(m, true)).join('') || '<p class="text-xs text-gray-500 mt-1">Ninguno.</p>'}`)}
            ${_tarj(`${_tit(`Ventas (${ventas.length})`)}${ventas.map(m => _filaMov(m, true)).join('') || '<p class="text-xs text-gray-500 mt-1">Ninguna.</p>'}`)}`;
    }

    // ─────────── Comparar con el CXC actual (solo lo lee) ───────────
    async function _comparar() {
        _comparacion = { cargando: true };
        try {
            const [m, l] = await Promise.all([_getDoc(_doc(_db, `${RUTA()}/cxc`, 'metadata')), _getDoc(_doc(_db, `${RUTA()}/cxc`, 'list'))]);
            if (!l.exists()) throw new Error('No hay un CXC cargado en el sistema.');
            const meta = m.exists() ? m.data() : {};
            const dia = meta.fechaArchivo ? _isoVE(meta.fechaArchivo + 12 * 3600000) : (meta.updatedAt ? _isoVE(_ms(meta.updatedAt)) : _hoy());
            _comparacion = _cruzar(l.data().clients || [], dia);
            _comparacion.cargado = _ms(meta.updatedAt);
            const r = _comparacion.resumen;
            // Queda anotado el resultado de cada día para ver cómo va la prueba
            if (dia > _est.fechaBase && dia <= _est.corteHasta && !_sinRed()) await _guardarEnDia(dia, { comp: { ms: Date.now(), ...r } });
        } catch (e) {
            console.error('CXC Automático: no se pudo comparar.', e);
            _comparacion = { error: e.message || String(e) };
        }
        if (_tab === 'comparar') _pintar();
    }
    function _cruzar(actuales, dia) {
        const prueba = _calcular(dia), usados = new Set(), filas = [], vistos = {};
        const huella = (t) => `${t.d}|${t.t}|${Math.round(t.a * 100)}|${Math.round((t.r || 0) * 100)}`;
        const enRevision = new Set(_todosMovs().filter(m => m.est === 'revisar' && m.dia <= dia).map(m => m.sug || m.clave));
        actuales.forEach(a => {
            let k = _clave(a.name); if (vistos[k]) k = `${k}__${++vistos[k]}`; else vistos[k] = 1;
            let c = prueba.get(k);
            if (!c) {     // puede estar con otro nombre: solo se buscan cuentas abiertas durante la prueba
                let pm = 0; prueba.forEach(x => { const p = x.nuevo && !usados.has(x.k) ? _puntaje(x.nombre, a.name) : 0; if (p > pm) { pm = p; c = x; } });
                if (pm < 80) c = null;
            }
            const tx = (a.transactions || []).map(t => ({ d: _isoDeTexto(t.date), t: t.type, a: r2(t.amount), r: r2(t.retencion) }));
            if (c) usados.add(c.k);
            const saldoA = r2(a.amount), saldoP = c ? c.saldo : 0;
            // Lo que se agregó en el CXC actual desde la base, y lo que se le quitó
            const cuenta = {}; (c && c.base ? c.base.x : []).forEach(t => { const h = huella(t); (cuenta[h] = cuenta[h] || []).push(t); });
            const nuevos = tx.filter(t => { const l = cuenta[huella(t)]; if (l && l.length) { l.pop(); return false; } return true; });
            const quitados = Object.values(cuenta).flat();
            const mios = (c ? c.movs : []).filter(m => m.monto || m.ret).map(m => ({ d: m.fecha, t: m.tipo, a: m.monto, r: m.ret, id: m.id, dia: m.dia }));
            const det = [], pareja = (cond) => { for (let i = nuevos.length - 1; i >= 0; i--) { const j = mios.findIndex(m => cond(nuevos[i], m)); if (j >= 0) { const par = [nuevos[i], mios[j]]; nuevos.splice(i, 1); mios.splice(j, 1); if (Math.abs(par[0].a - par[1].a) > 0.05) det.push({ q: 'monto', a: par[0], p: par[1] }); } } };
            const val = (t) => t.a || t.r;
            pareja((n, m) => Math.abs(val(n) - val(m)) <= 0.05 && Math.abs(_difDias(n.d || dia, m.d)) <= 5);
            pareja((n, m) => n.t === m.t && n.d === m.d && Math.sign(n.a) === Math.sign(m.a));
            nuevos.forEach(t => det.push({ q: 'actual', a: t })); mios.forEach(t => det.push({ q: 'prueba', p: t })); quitados.forEach(t => det.push({ q: 'quitado', a: t }));
            filas.push({ k: c ? c.k : '', nombre: a.name, a: saldoA, p: saldoP, dif: r2(saldoP - saldoA), det, sin: c ? '' : 'prueba', rev: c ? enRevision.has(c.k) : false });
        });
        prueba.forEach(c => { if (!usados.has(c.k)) filas.push({ k: c.k, nombre: c.nombre, a: 0, p: c.saldo, dif: c.saldo, det: c.movs.map(m => ({ q: 'prueba', p: { d: m.fecha, t: m.tipo, a: m.monto, r: m.ret } })), sin: 'actual', rev: enRevision.has(c.k) }); });
        const igual = (f) => Math.abs(f.dif) <= 0.05, dif = filas.filter(f => !igual(f));
        const s = (k) => r2(filas.reduce((t, f) => t + f[k], 0));
        return { dia, filas, resumen: { total: filas.length, iguales: filas.length - dif.length, dif: dif.length, actual: s('a'), prueba: s('p') } };
    }
    function _vistaComparar() {
        const c = _comparacion;
        if (!c || c.cargando) return '<p class="text-center text-gray-500 py-16 text-sm">Comparando con el CXC actual...</p>';
        if (c.error) return _tarj(`<p class="text-sm text-red-700">${_esc(c.error)}</p><div class="mt-2">${_btn('comparar', 'Intentar de nuevo')}</div>`);
        const r = c.resumen, TX = (t) => `${NOMBRE_TIPO[t.t] || _esc(t.t)} del ${_f(t.d)} por ${_usd(t.a || t.r)}`;
        const linea = (d) => d.q === 'monto' ? `<span class="text-amber-700 font-bold">Monto distinto:</span> ${TX(d.a)} en el actual; ${_usd(d.p.a)} en la prueba`
            : d.q === 'actual' ? `<span class="text-red-600 font-bold">Falta en la prueba:</span> ${TX(d.a)}`
                : d.q === 'prueba' ? `<span class="text-blue-700 font-bold">Falta en el actual:</span> ${TX(d.p)}`
                    : `<span class="text-gray-600 font-bold">Se cambió o borró en el actual:</span> ${TX(d.a)}`;
        const lista = c.filas.filter(f => _filtroComp === 'todos' || Math.abs(f.dif) > 0.05 || (_filtroComp === 'mov' && f.det.length)).sort((a, b) => Math.abs(b.dif) - Math.abs(a.dif) || a.nombre.localeCompare(b.nombre));
        const hist = [..._dias.keys()].filter(d => _dias.get(d).comp).sort().reverse();
        return `
            ${c.dia > _est.corteHasta ? _tarj(`<p class="text-xs text-amber-800">El CXC actual es del <b>${_f(c.dia)}</b> y la prueba solo tiene cortes hasta el <b>${_f(_est.corteHasta)}</b>. Las ventas de ese día saldrán como faltantes hasta el corte de las ${TXT_CORTE}</p>`, '!bg-amber-50 !border-amber-300') : ''}
            ${c.dia <= _est.fechaBase ? _tarj(`<p class="text-xs text-amber-800">El CXC actual es del <b>${_f(c.dia)}</b>, igual o anterior al que se cargó aquí. La comparación útil empieza cuando se cargue uno más nuevo en el módulo CXC.</p>`, '!bg-amber-50 !border-amber-300') : ''}
            ${_tarj(`<div class="flex justify-between items-start gap-2">${_tit(`Al ${_f(c.dia)}`, `CXC actual cargado ${c.cargado ? `el ${_f(_isoVE(c.cargado))}, ${_hora(c.cargado)}` : ''}`)}${_btn('comparar', 'Volver a comparar', {}, BL)}</div>
                <div class="grid grid-cols-3 gap-2 text-center mt-3">
                    <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">CXC ACTUAL</p><p class="font-bold text-sm">${_usd(r.actual)}</p></div>
                    <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">PRUEBA</p><p class="font-bold text-sm">${_usd(r.prueba)}</p></div>
                    <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">DIFERENCIA</p><p class="font-bold text-sm">${_usd(r.prueba - r.actual)}</p></div>
                </div>
                <p class="text-sm mt-2 text-center"><b class="text-green-700">${r.iguales}</b> de ${r.total} clientes cuadran · <b class="text-red-600">${r.dif}</b> con diferencia</p>`)}
            <select id="caFiltroComp" class="w-full border border-gray-300 rounded-lg p-2 text-sm bg-white">
                <option value="dif" ${_filtroComp === 'dif' ? 'selected' : ''}>Clientes con diferencia en el saldo</option>
                <option value="mov" ${_filtroComp === 'mov' ? 'selected' : ''}>También los que cuadran pero con movimientos distintos</option>
                <option value="todos" ${_filtroComp === 'todos' ? 'selected' : ''}>Todos los clientes</option></select>
            ${lista.slice(0, 120).map(f => `<div class="bg-white border border-gray-200 rounded-lg p-3">
                <div class="flex justify-between gap-2"><button ${f.k ? `data-a="cuenta" data-k="${_esc(f.k)}"` : ''} class="text-sm font-bold text-gray-800 text-left ${f.k ? 'underline decoration-dotted' : ''}">${_esc(f.nombre)}</button><b class="text-sm shrink-0 ${Math.abs(f.dif) > 0.05 ? 'text-red-600' : 'text-green-700'}">${Math.abs(f.dif) > 0.05 ? _usd(f.dif) : 'Cuadra'}</b></div>
                <p class="text-[11px] text-gray-500">Actual ${_usd(f.a)} · Prueba ${_usd(f.p)}${f.sin ? ` · <b class="text-amber-700">no está en ${f.sin === 'actual' ? 'el CXC actual' : 'la prueba'}</b>` : ''}</p>
                ${f.rev ? '<p class="text-[11px] text-amber-700 font-bold">Tiene una venta por confirmar en Resumen.</p>' : ''}
                <div class="mt-1 space-y-0.5">${f.det.slice(0, 10).map(d => `<p class="text-xs text-gray-700">${linea(d)}</p>`).join('')}${f.det.length > 10 ? `<p class="text-[11px] text-gray-500">y ${f.det.length - 10} más</p>` : ''}</div></div>`).join('') || _tarj('<p class="text-sm text-green-700 font-bold text-center">Todos los clientes cuadran.</p>')}
            ${hist.length ? _tarj(`${_tit('Resultado de cada día')}<div class="mt-2">${hist.map(d => { const x = _dias.get(d).comp; return `<div class="flex justify-between text-xs py-1 border-b border-gray-100"><span>${_f(d)}</span><span>${x.iguales} de ${x.total} cuadran</span><b>${_usd(x.prueba - x.actual)}</b></div>`; }).join('')}</div>`) : ''}`;
    }

    // ─────────── Ajustes ───────────
    function _vistaAjustes() {
        const v = Object.entries(_est.vinculos || {}).filter(([, k]) => k);
        return `${_tarj(`${_tit('Vendedores que entran al corte', 'El cambio vale para los próximos cortes')}${_listaVendedores(new Set(_est.excluidos || []))}<div class="mt-2">${_btn('guardarVend', 'Guardar')}</div>`)}
            ${_tarj(`${_tit('Clientes vinculados', 'Clientes de la app que en el CXC tienen otro nombre')}<div class="mt-2">${v.map(([id, k]) => { const a = _clientesApp.find(x => x.id === id), c = _cuentas.get(k); return `<div class="flex justify-between items-center gap-2 text-xs py-1.5 border-b border-gray-100"><span><b>${_esc(a ? a.nombre : id)}</b> → ${_esc(c ? c.nombre : k)}</span><button data-a="desvincular" data-id="${_esc(id)}" class="text-red-600 font-bold underline shrink-0">Quitar</button></div>`; }).join('') || '<p class="text-xs text-gray-500">Ninguno todavía.</p>'}</div>`)}
            ${_tarj(`${_tit('Empezar de nuevo')}<p class="text-xs text-gray-600 mt-1">Carga otro archivo del CXC y reinicia la prueba desde esa fecha. Lo llevado hasta ahora deja de mostrarse, pero no se borra de la base de datos.</p><p class="text-[11px] text-gray-500 mt-1">Prueba actual: ${_esc(_est.archivo)} · iniciada por ${_esc(_est.creadoPor)} el ${_f(_isoVE(_est.creadoMs))}</p>
                <label class="mt-3 inline-block px-3 py-2 rounded-lg text-xs font-bold cursor-pointer ${RJ}">Cargar otro CXC y reiniciar<input id="caArchivo" type="file" accept=".pdf,.xlsx,.xls" class="hidden"></label>`)}`;
    }

    // ─────────── Formularios en panel ───────────
    function _panelNota(dia, k) {
        const c = k && _cuentas.get(k);
        _panel('Nota del día', `${_nomDia(dia)} ${_f(dia)}`, `
            <div class="space-y-3"><label class="block text-xs font-bold text-gray-700">Tipo<select id="caNotaTipo" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal bg-white">${TIPOS_NOTA.map(t => `<option>${t}</option>`).join('')}</select></label>
            ${_campo('caNotaCliente', 'Cliente (opcional)', `list="caNotaClientes" value="${_esc(c ? c.nombre : '')}" autocomplete="off"`)}<datalist id="caNotaClientes">${[..._cuentas.values()].map(x => `<option value="${_esc(x.nombre)}">`).join('')}</datalist>
            <label class="block text-xs font-bold text-gray-700">Nota<textarea id="caNotaTexto" rows="4" maxlength="1000" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal"></textarea></label>
            ${_btn('guardarNota', 'Guardar nota', { dia }, 'w-full bg-[#16305C] text-white !py-3')}</div>`);
    }
    function _panelOtroMov(k) {
        const c = _cuentas.get(k);
        _panel('Otro movimiento', c.nombre, `
            <p class="text-xs text-gray-600 mb-3">Para lo que no viene en un cierre ni es un pago: una devolución, un descuento, vacíos entregados aparte o una corrección.</p>
            <div class="space-y-3"><label class="block text-xs font-bold text-gray-700">Tipo<select id="caMovTipo" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal bg-white">
                <option value="D">Devolución o descuento (baja la deuda)</option><option value="F">Factura fuera de cierre (sube la deuda)</option><option value="C">Consignación (sube la deuda)</option><option value="P">Prestado (sube la deuda)</option><option value="V">Solo vacíos</option></select></label>
            <div class="grid grid-cols-2 gap-2">${_campo('caMovFecha', 'Fecha', `value="${_hoy()}" max="${_hoy()}"`, 'date')}${_campo('caMovMonto', 'Monto en dólares', 'inputmode="decimal" placeholder="0,00" autocomplete="off"')}</div>
            <p class="text-xs font-bold text-gray-700 !mb-1">Vacíos <span class="font-normal text-gray-500">(positivo si se los lleva, negativo si los devuelve)</span></p>
            <div class="grid grid-cols-3 gap-2 !mt-0">${VACIOS.map((v, i) => _campo(`caMovVac${i}`, v, 'placeholder="0"', 'number')).join('')}</div>
            ${_campo('caMovNota', 'Motivo', 'maxlength="200" autocomplete="off"')}
            ${_btn('guardarMov', 'Guardar', { k }, 'w-full bg-[#16305C] text-white !py-3')}</div>`);
    }
    function _panelElegir(dia, id) {
        const m = _mov(dia, id);
        _panel('¿Cuál es en el CXC?', m.nombreApp || m.cliente, `<input id="caElegir" data-dia="${dia}" data-id="${id}" type="search" autocomplete="off" placeholder="Escriba el nombre como sale en el CXC" class="w-full border border-gray-300 rounded-lg p-2 text-base outline-none focus:border-[#16305C]"><div id="caElegirLista" class="space-y-1 mt-2"></div>`);
        document.getElementById('caElegir').focus();
    }
    async function _panelVenta(dia, id) {
        const m = _mov(dia, id);
        _panel('Venta', m.cliente, '<p class="text-sm text-gray-500 text-center py-8">Buscando la venta...</p>');
        try {
            const s = await _getDoc(_doc(_db, `artifacts/${_appId}/users/${m.uid}/cierres`, m.cierre));
            const vs = s.exists() ? (m.idx || []).map(i => (s.data().ventas || [])[i]).filter(Boolean) : [];
            const cuerpo = document.getElementById('caPanelCuerpo'); if (!cuerpo) return;
            if (!vs.length) { cuerpo.innerHTML = '<p class="text-sm text-gray-600">No se encontró el detalle de esta venta en el cierre.</p>'; return; }
            const filas = vs.flatMap(v => v.productos || []).map(p => { const q = p.cantidadVendida || {}, pr = p.precios || {}; return `<tr class="border-b border-gray-100"><td class="py-1 pr-2">${_esc(p.presentacion)} <span class="text-gray-400">${_esc(p.marca || '')}</span></td><td class="py-1 pr-2 whitespace-nowrap">${[q.cj && `${q.cj} cj`, q.paq && `${q.paq} paq`, q.und && `${q.und} und`].filter(Boolean).join(' ')}</td><td class="py-1 text-right">${_usd((pr.cj || 0) * (q.cj || 0) + (pr.paq || 0) * (q.paq || 0) + (pr.und || 0) * (q.und || 0))}</td></tr>`; }).join('');
            cuerpo.innerHTML = `<p class="text-xs text-gray-600 mb-2">${_f(m.fecha)} · ${_esc(m.vend)} · cierre del ${_f(_isoVE(_ms(s.data().fecha)))}</p><table class="w-full text-xs">${filas}</table>
                <div class="flex justify-between font-bold mt-2"><span>Total</span><span>${_usd(r2(m.monto + (m.ret || 0)))}</span></div>${_vacTxt(m.vac) ? `<p class="text-xs text-gray-600 mt-1">Vacíos: ${_vacTxt(m.vac)}</p>` : ''}`;
        } catch (e) { console.error(e); const x = document.getElementById('caPanelCuerpo'); if (x) x.innerHTML = '<p class="text-sm text-red-600">No se pudo leer el cierre. Revise la conexión.</p>'; }
    }

    // ═══════════════════════════ ACCIONES ═══════════════════════════
    const _mov = (dia, id) => ({ id, dia, ...((_dias.get(dia) || {}).movs || {})[id] });
    async function _cambiarMov(dia, id, cambios) { await _guardarEnDia(dia, { movs: { [id]: cambios } }); }

    // Decide a qué cuenta va un cliente de la app y lo aplica a todas sus ventas de la prueba
    async function _asignarCuenta(m, clave, nombre) {
        if (m.appId) { await _setDoc(_refEstado(), { vinculos: { [m.appId]: clave } }, { merge: true }); _est.vinculos = { ...(_est.vinculos || {}), [m.appId]: clave }; }
        const iguales = _todosMovs().filter(x => x.org === 'cierre' && (x.id === m.id || (m.appId && x.appId === m.appId)));
        const porDia = {};
        iguales.forEach(x => {
            const dup = (x.flags || []).includes('duplicado'), ret = (x.flags || []).includes('retencion');
            // Si además era posible duplicado, falta esa respuesta: sigue sin sumar
            (porDia[x.dia] = porDia[x.dia] || {})[x.id] = { clave, cliente: nombre, flags: (x.flags || []).filter(f => f !== 'similar' && f !== 'nuevo'), est: x.est === 'revisar' && !dup ? 'ok' : x.est, rev: (dup || ret) ? (x.rev || null) : `Asignado a ${nombre} por ${_yo()}` };
        });
        for (const d of Object.keys(porDia)) await _guardarEnDia(d, { movs: porDia[d] });
    }
    const _siYNo = (titulo, html, fn, si) => _showModal(titulo, html, async () => { try { await fn(); } catch (e) { console.error('CXC Automático:', e); setTimeout(() => _showModal('Error', 'No se pudo guardar. Intente de nuevo.'), 100); } }, si, null, true);

    const ACCIONES = {
        tab: (d) => { _tab = d.k; _diaAbierto = null; _pintar(); },
        actualizar: () => _actualizar(),
        cerrarPanel: () => _cerrarPanel(),
        cancelarBase: () => { _nuevaBase = null; _pintar(); },
        iniciar: () => (_est && _est.run) ? _showModal('Reiniciar la prueba', 'La prueba actual dejará de mostrarse y empezará otra con el archivo nuevo. ¿Continuar?', () => setTimeout(_iniciarPrueba, 50), 'Sí, reiniciar') : _iniciarPrueba(),
        cuenta: (d) => _panelCuenta(d.k),
        verVenta: (d) => _panelVenta(d.dia, d.id),
        abrirDia: (d) => { _diaAbierto = d.dia; _pintar(); window.scrollTo(0, 0); },
        cerrarDia: () => { _diaAbierto = null; _pintar(); },
        comparar: () => { _comparacion = null; _pintar(); },
        // Pagos
        clientePago: (d) => { _pagoCliente = d.k; _refrescarPago(false); document.getElementById('caPagoMonto')?.focus(); },
        quitarClientePago: () => { _pagoCliente = null; _refrescarPago(false); document.getElementById('caPagoBuscar')?.focus(); },
        pagarA: (d) => { _cerrarPanel(); _pagoCliente = d.k; _tab = 'pagos'; _pintar(); window.scrollTo(0, 0); },
        guardarPago: (d, b) => _guardarPago(b),
        // Notas y otros movimientos
        nuevaNota: (d) => _panelNota(d.dia, d.k),
        guardarNota: async (d) => {
            const texto = _val('caNotaTexto'); if (!texto) { _showModal('Falta la nota', 'Escriba la nota.'); return; }
            if (!_exigeRed()) return;
            await _guardarEnDia(d.dia, { notas: { [_id('n')]: { tipo: _val('caNotaTipo'), cliente: _val('caNotaCliente'), texto, ms: Date.now(), por: _yo() } } });
            _cerrarPanel(); _pintar();
        },
        borrarNota: (d) => _siYNo('Quitar nota', '¿Quitar esta nota del día?', async () => { await _guardarEnDia(d.dia, { notas: { [d.id]: { borrada: true, borradaPor: _yo() } } }); _pintar(); }, 'Sí, quitar'),
        otroMov: (d) => _panelOtroMov(d.k),
        guardarMov: async (d) => {
            const tipo = _val('caMovTipo'), monto = r2(Math.abs(_num(_val('caMovMonto')))), vac = [0, 1, 2].map(i => parseInt(_val(`caMovVac${i}`), 10) || 0), nota = _val('caMovNota'), fecha = _val('caMovFecha');
            if (tipo === 'V' ? !vac.some(Boolean) : !monto) { _showModal('Falta la cantidad', tipo === 'V' ? 'Indique los vacíos.' : 'Indique el monto.'); return; }
            if (!nota) { _showModal('Falta el motivo', 'Escriba el motivo, para saber después por qué se hizo.'); return; }
            if (!fecha || fecha > _hoy()) { _showModal('Fecha no válida', 'La fecha no puede ser futura.'); return; }
            if (!_exigeRed()) return;
            const c = _cuentas.get(d.k);
            await _guardarEnDia(_diaDeTrabajo(Date.now()), { movs: { [_id('a')]: { clave: c.k, cliente: c.nombre, fecha, tipo, monto: tipo === 'V' ? 0 : (tipo === 'D' ? -monto : monto), ret: 0, vac, org: 'ajuste', est: 'ok', nota, ms: Date.now(), por: _yo() } } });
            _pintar(); _panelCuenta(d.k);
        },
        anular: (d) => {
            const m = _mov(d.dia, d.id), k = document.getElementById('caPanel') ? m.clave : null;
            _siYNo('Anular movimiento', `<div class="text-left text-sm">${NOMBRE_TIPO[m.tipo]} de <b>${_esc(m.cliente)}</b> por <b>${_usd(m.monto || m.ret)}</b>. Deja de sumar en la cuenta, pero queda anotado quién lo anuló.<input id="caMotivo" class="mt-3 w-full border border-gray-300 rounded-lg p-2 text-base" placeholder="Motivo" maxlength="150"></div>`, async () => {
                await _cambiarMov(d.dia, d.id, { est: 'anulado', estAntes: m.est, anulPor: _yo(), anulMs: Date.now(), motivo: _val('caMotivo') }); _pintar(); if (k) _panelCuenta(k);
            }, 'Sí, anular');
        },
        restaurar: (d) => {
            const m = _mov(d.dia, d.id), k = document.getElementById('caPanel') ? m.clave : null;
            _siYNo('Restaurar movimiento', `¿Volver a sumar este movimiento en la cuenta de <b>${_esc(m.cliente)}</b>?`, async () => { await _cambiarMov(d.dia, d.id, { est: 'ok', motivo: '', anulPor: '' }); _pintar(); if (k) _panelCuenta(k); }, 'Sí, restaurar');
        },
        // Casos por atender
        vincular: async (d) => { if (!_exigeRed()) return; const m = _mov(d.dia, d.id), c = _cuentas.get(d.k); await _asignarCuenta(m, c.k, c.nombre); _cerrarPanel(); _pintar(); },
        elegirCuenta: (d) => _panelElegir(d.dia, d.id),
        esNuevo: async (d) => { if (!_exigeRed()) return; const m = _mov(d.dia, d.id); await _asignarCuenta(m, _clave(m.nombreApp), m.nombreApp); _pintar(); },
        incluir: async (d) => { if (!_exigeRed()) return; const m = _mov(d.dia, d.id); await _cambiarMov(d.dia, d.id, { est: 'ok', flags: m.flags.filter(f => f !== 'duplicado'), rev: m.flags.includes('retencion') ? null : `Sumada por ${_yo()}` }); _pintar(); },
        descartar: async (d) => { if (!_exigeRed()) return; await _cambiarMov(d.dia, d.id, { est: 'anulado', anulPor: _yo(), anulMs: Date.now(), motivo: 'Ya estaba en el CXC cargado', rev: `Ya estaba en el CXC (${_yo()})` }); _pintar(); },
        visto: async (d) => { if (!_exigeRed()) return; const m = _mov(d.dia, d.id), falta = m.flags.includes('nuevo') && m.flags.includes('retencion'); await _cambiarMov(d.dia, d.id, falta ? { flags: m.flags.filter(f => f !== 'nuevo') } : { rev: `Revisado por ${_yo()}` }); _pintar(); },
        separarRet: (d) => {
            const m = _mov(d.dia, d.id);
            _siYNo('Separar retención', `<div class="text-left text-sm">Factura de <b>${_esc(m.cliente)}</b> por <b>${_usd(m.monto)}</b>. La retención sale de la deuda y queda pendiente hasta que entregue el comprobante.<label class="block mt-3 text-xs font-bold">Retención en dólares<input id="caRet" inputmode="decimal" value="${m.retSug ? String(m.retSug).replace('.', ',') : ''}" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal"></label></div>`, async () => {
                const x = r2(_num(_val('caRet')));
                if (!(x > 0 && x < m.monto)) { setTimeout(() => _showModal('Monto no válido', 'La retención debe ser mayor que cero y menor que la factura.'), 100); return; }
                await _cambiarMov(d.dia, d.id, { monto: r2(m.monto - x), ret: x, rev: `Retención separada por ${_yo()}` }); _pintar();
            }, 'Separar');
        },
        // Ajustes
        guardarVend: async () => {
            if (!_exigeRed()) return;
            const ex = [...document.querySelectorAll('.caVend')].filter(i => !i.checked).map(i => i.value);
            await _setDoc(_refEstado(), { excluidos: ex }, { merge: true }); _est.excluidos = ex;
            _showModal('Guardado', 'Lista de vendedores actualizada.'); _actualizar();
        },
        desvincular: (d) => _siYNo('Quitar vínculo', 'Las ventas ya sumadas no cambian. En la próxima venta de este cliente se volverá a preguntar.', async () => { await _setDoc(_refEstado(), { vinculos: { [d.id]: '' } }, { merge: true }); delete _est.vinculos[d.id]; _pintar(); }, 'Sí, quitar')
    };

    let _ocupado = false;
    async function _alTocar(e) {
        const b = e.target.closest('[data-a]'); if (!b || _ocupado) return;
        const f = ACCIONES[b.dataset.a]; if (!f) return;
        const r = f(b.dataset, b);
        if (r && typeof r.then === 'function') {
            _ocupado = true;      // evita guardar dos veces por un doble toque
            try { await r; } catch (err) { console.error('CXC Automático:', err); _showModal('Error', 'No se pudo completar. Revise la conexión e intente de nuevo.'); }
            finally { _ocupado = false; }
        }
    }
    let _espera = null;
    function _alEscribir(e) {
        const id = e.target.id, v = e.target.value;
        if (id === 'caBuscar') { _busca = v; clearTimeout(_espera); _espera = setTimeout(() => { const l = document.getElementById('caLista'); if (l) l.innerHTML = _filasClientes(); }, 150); }
        else if (id === 'caPagoBuscar') document.getElementById('caPagoLista').innerHTML = _opciones(v, 'clientePago');
        else if (id === 'caPagoMonto' || id === 'caPagoTasa') _calcularPago();
        else if (id === 'caElegir') document.getElementById('caElegirLista').innerHTML = _opciones(v, 'vincular', `data-dia="${_esc(e.target.dataset.dia)}" data-id="${_esc(e.target.dataset.id)}"`);
    }
    async function _alCambiar(e) {
        const id = e.target.id;
        if (id === 'caArchivo') {
            const file = e.target.files[0]; if (!file) return;
            _showModal('Leyendo archivo', 'Leyendo el CXC... (puede tardar un poco)', null, '', null, false);
            try {
                const r = await _leerArchivo(file, (p, n) => _showModal('Leyendo archivo', `Leyendo el CXC... página ${p} de ${n}`, null, '', null, false));
                _nuevaBase = { ...r, archivo: file.name };
                document.getElementById('modalContainer')?.classList.add('hidden');
                _pintar();
            } catch (err) { console.error('CXC Automático: no se pudo leer el archivo.', err); _showModal('Error', `No se pudo leer el archivo: ${_esc(err.message || err)}`); }
        } else if (id === 'caPagoMedio') { _formPago.medio = e.target.value; _refrescarPago(); }
        else if (id === 'caPagoFecha') { _formPago.fecha = e.target.value; _refrescarPago(); }
        else if (id === 'caSoloDeuda') { _soloDeuda = e.target.checked; document.getElementById('caLista').innerHTML = _filasClientes(); }
        else if (id === 'caFiltroComp') { _filtroComp = e.target.value; _pintar(); }
    }
})();
