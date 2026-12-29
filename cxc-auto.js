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
//     cxc_auto_config/conciliacion  índice de la conciliación bancaria subida aquí
//     cxc_auto_base/{run}_{n}       CXC cargado al iniciar (por bloques, en JSON)
//     cxc_auto_base/conc_{AAAA-MM}  conciliación bancaria de cada mes (archivo subido)
//     cxc_auto_base/nr_{AAAA-MM}    transferencias no reportadas montadas a mano
//     cxc_auto_base/{run}_corr      correcciones a movimientos viejos del CXC cargado
//
// CLIENTES OMITIDOS (cxc_auto_config/estado → omitidos): cuentas que no son deudas, como
// un gasto de la empresa o la recarga de un camión a otro. Sus ventas se registran igual,
// pero no suman en la deuda, ni en la comparación, ni en el Excel, y queda el aviso.
//
// CORREGIR LO VIEJO: el archivo cargado nunca se modifica. Cada fila editada o eliminada
// se guarda aparte, con el motivo y quién lo hizo, y se puede dejar como estaba.
//
// Al entrar hay dos opciones: CONTROL DE CUENTAS (saldos, pagos, cortes) y CONCILIACIÓN
// BANCARIA (todas las transferencias: las montadas a clientes y las no reportadas).
//     cxc_auto_dias/{run}_{fecha}   un documento por día: corte, movimientos, notas
//
// SOBRE LA HORA DEL CORTE: la app es una página web, sin un servidor que trabaje de
// noche. El corte lo hace solo el teléfono o la computadora de cualquier administrador
// que tenga el programa abierto, en cualquier pantalla (_vigilarCorte); si nadie lo tiene
// abierto a esa hora, se hace apenas un administrador entre. El resultado es el mismo que
// a las 11:45 p. m., porque depende de la hora en que se pasó cada cierre. Un corte hecho
// a mano solo adelanta los cierres recibidos: a las 11:45 p. m. el día se completa.
// ═══════════════════════════════════════════════════════════════════════════
(function () {
    'use strict';

    let _db, _userId, _appId, _mainContent, _showMainMenu, _showModal, _floatingControls;
    let _vigia = null, _proxVigia = 0;
    let _collection, _doc, _getDoc, _getDocs, _setDoc, _query, _where, _runTransaction;

    window.initCxcAuto = function (deps) {
        _db = deps.db; _userId = deps.userId; _appId = deps.appId;
        _mainContent = deps.mainContent; _showMainMenu = deps.showMainMenu; _showModal = deps.showModal;
        _floatingControls = deps.floatingControls;
        _collection = deps.collection; _doc = deps.doc; _getDoc = deps.getDoc; _getDocs = deps.getDocs;
        _setDoc = deps.setDoc; _query = deps.query; _where = deps.where; _runTransaction = deps.runTransaction;
        clearInterval(_vigia); _proxVigia = Date.now() + 15000;
        _vigia = setInterval(_vigilarCorte, 30000);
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
        zelle: { txt: 'Zelle', tipo: 'T', moneda: '$', oculto: true },     // ya no se ofrece; queda para los pagos viejos
        efectivo_usd: { txt: 'Efectivo en dólares', tipo: 'E', moneda: '$' },
        efectivo_bs: { txt: 'Efectivo en bolívares', tipo: 'E', moneda: 'Bs' },
        efectivo_cop: { txt: 'Efectivo en pesos', tipo: 'E', moneda: 'COP' },
        retencion: { txt: 'Comprobante de retención', tipo: 'R', moneda: '$' }
    };
    // Bancos de la empresa donde CAEN las transferencias (no el banco del cliente). Para agregar otro, basta sumarlo aquí.
    const BANCOS = ['MERCANTIL', 'VENEZUELA'];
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

        let fechaArchivo = null, colVend = null;
        const vendedores = {};
        for (let p = 1; p <= pdf.numPages; p++) {
            if (alAvanzar && p % 20 === 0) alAvanzar(p, pdf.numPages);
            const filas = await _filasPaginaPdf(await pdf.getPage(p));
            if (!filas.length) continue;
            // La fecha del CXC va arriba en la primera página (junto a "FACTURA").
            if (!fechaArchivo) {
                const it = filas.slice(0, 6).flatMap(f => f.items).find(i => esFecha(i.s));
                if (it) fechaArchivo = _msDeFecha(it.s);
            }

            // Primeras páginas: relación de deudores, con el vendedor de cada uno
            if (!allClients.length) {
                const it = (re) => filas.flatMap(f => f.items).find(i => re.test(i.s.trim().toUpperCase()));
                const xv = it(/^VENDEDOR$/), xn = it(/^NOMBRE CLIENTE$/);
                if (xv && xn) colVend = { v: xv.x, n: xn.x };
                if (colVend) filas.forEach(f => {
                    const v = f.items.find(i => Math.abs(i.x - colVend.v) < 12 && /^[A-ZÑ ]{3,}$/i.test(i.s.trim())), n = f.items.filter(i => i.x < colVend.n - 3 && !/^\d+$/.test(i.s.trim())).map(i => i.s).join(' ');
                    if (v && _norm(n)) vendedores[_clave(n)] = v.s.trim().toUpperCase();
                });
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
        return { allClients, hojasSinNombre, fechaArchivo, vendedores };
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

        const vendedores = {}, primera = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, raw: false });
        const enc = primera.slice(0, 15).find(r => r.some(x => /^VENDEDOR$/i.test(String(x || '').trim())));
        if (enc) { const iv = enc.findIndex(x => /^VENDEDOR$/i.test(String(x || '').trim())); primera.forEach(r => { const v = String(r[iv] || '').trim(); if (r[1] && /^[A-ZÑ ]{3,}$/i.test(v)) vendedores[_clave(r[1])] = v.toUpperCase(); }); }
        return { allClients, hojasSinNombre, fechaArchivo: _fechaArchivoExcel(workbook), vendedores };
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

    // ═══════════════════════════ CONCILIACIÓN BANCARIA ═══════════════════════════
    // Lectura copiada de cxc.js (mismo archivo PDF o Excel). Aquí se guarda aparte:
    //   cxc_auto_config/conciliacion   índice { meses: { '2026-12': { ms, n, archivo, por } } }
    //   cxc_auto_base/conc_{AAAA-MM}   { mes, json } con las filas del mes y sus notas
    function _parsearLineaConciliacion(linea) {
        const l = (linea || '').replace(/\s+/g, ' ').trim();
        const m = l.match(/^(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(.+?)\s+Bs\.?S?\.?\s*([\d.,\s]*\d,\d{2})\s+([\d.]*\d,\d{3,})\s+([\d.]*\d,\d{2})$/i);
        if (!m) return null;
        const resto = m[2].trim().split(' ');
        const banco = resto.length > 1 ? resto.pop() : '';
        return _filaConciliacion(m[1], resto.join(' '), banco, m[3], m[4], m[5]);
    }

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

    const _esHojaDeMes = (nombre) => /^(ENE|FEB|MAR|ABR|MAY|JUN|JUI|JUL|AGO|SEP|SET|OCT|NOV|DIC)/.test(_norm(nombre).toUpperCase());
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
        const texto = (v) => _norm(v == null ? '' : String(v)).toUpperCase();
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

    const _PALABRAS_VACIAS = new Set(['de', 'la', 'el', 'los', 'las', 'y', 'del', 'ca', 'fp', 'c', 'a', 'bodega', 'bodegon', 'abasto', 'comercializadora', 'inversiones', 'variedades', 'panaderia', 'licoreria', 'lic', 'licores', 'emprendimiento', 'minimarket', 'mini', 'market', 'tienda', 'kiosco', 'charcuteria', 'distribuidora', 'restaurant', 'restaurante', 'pasteleria', 'super']);
    const _palabrasNombre = (s) => _norm(s).split(' ').filter(t => t.length > 1 && !_PALABRAS_VACIAS.has(t));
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
    const _BANCOS_BS = new Set(['MERCANTIL', 'VENEZUELA', 'BANESCO', 'PROVINCIAL', 'BNC', 'BICENTENARIO', 'TESORO', 'EXTERIOR', 'BANCAMIGA', 'SOFITASA', 'PLAZA', 'CARONI', 'ACTIVO', 'BANCARIBE', 'BANPLUS', 'VENEZOLANO DE CREDITO', 'DEL SUR', 'FONDO COMUN', 'BFC', '100% BANCO', 'BANCRECER', 'MI BANCO', 'R4', 'BANGENTE', 'BANFANB', 'AGRICOLA', 'BANAVIH', 'PAGO MOVIL']);

    async function _leerArchivo(file, avance) {
        const buffer = await file.arrayBuffer();
        const esPdf = /\.pdf$/i.test(file.name);
        if (!esPdf && !/\.(xlsx|xls)$/i.test(file.name)) throw new Error('El archivo debe ser el PDF del CXC o su Excel.');
        const { allClients, hojasSinNombre, fechaArchivo, vendedores } = esPdf ? await _clientesDesdePdf(buffer, avance) : await _clientesDesdeExcel(buffer);
        if (!allClients.length) throw new Error('No se encontraron clientes en el archivo.');
        const vistos = {};
        const clientes = allClients.map(c => {
            let key = _clave(c.name);
            if (vistos[key]) key = `${key}__${++vistos[key]}`; else vistos[key] = 1;   // dos cuentas con el mismo nombre
            return {
                k: key, n: c.name, p: c.personName || '', vd: (vendedores || {})[_clave(c.name)] || '', a: r2(c.amount), v: c.vac || [0, 0, 0],
                x: c.transactions.map(t => ({ d: _isoDeTexto(t.date), t: t.type, a: r2(t.amount), r: r2(t.retencion), v: (t.vac || []).some(Boolean) ? t.vac : 0 }))
            };
        });
        return { clientes, hojasSinNombre: hojasSinNombre || [], fecha: fechaArchivo ? _isoVE(fechaArchivo + 12 * 3600000) : '' };
    }

    // ═══════════════════════════ DATOS ═══════════════════════════
    let _est = null;               // prueba en curso (cxc_auto_config/estado)
    let _baseOrig = [];            // clientes del archivo cargado, tal como vinieron
    let _corr = {};                // correcciones: clave del cliente → { fila: { est, d, t, a, r, v, ... } }
    let _base = [];                // los mismos clientes, ya con las correcciones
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
            return { id: d.id, rol: u.role || '', nombre: [u.nombre, u.apellido].filter(Boolean).join(' ') || u.email || d.id, ruta: String(u.zonaPreventa || '').trim(), prueba: /prueba/i.test(u.zonaPreventa || '') };
        }).filter(u => u.rol !== 'pendiente').sort((a, b) => a.nombre.localeCompare(b.nombre));
        _clientesApp = cs.docs.map(d => { const c = d.data(); return { id: d.id, nombre: c.nombreComercial || c.nombrePersonal || '', persona: c.nombrePersonal || '', retencion: !!c.aplicaRetencion, ruta: String(c.ruta || '').trim() }; });
        if (!_est || !_est.run) return;
        if (_baseRun !== _est.run) {
            const partes = await Promise.all(Array.from({ length: _est.bloques }, (_, i) => _getDoc(_doc(_db, `${RUTA()}/cxc_auto_base`, `${_est.run}_${i}`))));
            if (partes.some(p => !p.exists())) throw new Error('Falta una parte del CXC de prueba. Vuelva a cargar el archivo en Ajustes.');
            _baseOrig = partes.flatMap(p => JSON.parse(p.data().json));
            _baseRun = _est.run;
        }
        await _cargarDias();
    }

    async function _cargarDias() {
        const [snap, co] = await Promise.all([_getDocs(_query(_collection(_db, `${RUTA()}/cxc_auto_dias`), _where('run', '==', _est.run))), _getDoc(_refCorr())]);
        _dias = new Map(snap.docs.map(d => [d.data().dia, d.data()]));
        _corr = co.exists() ? co.data().filas || {} : {};
        _corregirBase();
        _recalcular();
    }

    // ── Correcciones a los movimientos viejos ──
    const _refCorr = () => _doc(_db, `${RUTA()}/cxc_auto_base`, `${_est.run}_corr`);
    const _corregida = (z) => !!z && (z.est === 'editado' || z.est === 'eliminado');
    const _enDeuda = (t) => t && t.t !== 'R' ? t.a : 0;       // el comprobante de retención no baja la deuda
    // Cambia solo la diferencia: el saldo del archivo puede no ser la suma exacta de sus filas
    function _corregirBase() {
        _base = _baseOrig.map(c => {
            const q = _corr[c.k]; if (!q || !Object.values(q).some(_corregida)) return c;
            let a = c.a; const v = [...c.v], x = [];
            c.x.forEach((t, i) => {
                if (!_corregida(q[i])) { x.push(t); return; }
                const z = q[i], n = z.est === 'editado' ? { d: z.d || '', t: z.t, a: r2(z.a), r: r2(z.r), v: (z.v || []).some(Boolean) ? z.v : 0, i } : null;
                a += _enDeuda(n) - _enDeuda(t);
                v.forEach((_, j) => { v[j] += ((n && n.v && n.v[j]) || 0) - ((t.v && t.v[j]) || 0); });
                if (n) x.push(n);
            });
            return { ...c, a: r2(a), a0: c.a, v, x };
        });
    }
    // Filas del archivo de un cliente: o = como vino, t = como queda (null si se eliminó), z = corrección
    function _filasViejas(k) {
        const o = _baseOrig.find(c => c.k === k), e = _base.find(c => c.k === k); if (!o) return [];
        return o.x.map((t, i) => { const z = (_corr[k] || {})[i]; return _corregida(z) ? { i, o: t, z, t: e.x.find(y => y.i === i) || null } : { i, o: t, z: null, t }; });
    }

    // ── Clientes omitidos ──
    const _omit = (k) => { const o = ((_est && _est.omitidos) || {})[k]; return o && o.ms ? o : null; };
    const _vivas = (m) => [...(m || _cuentas).values()].filter(c => !c.omit);
    const _listaOmit = () => Object.keys((_est && _est.omitidos) || {}).filter(_omit).map(k => ({ k, ..._omit(k), c: _cuentas.get(k) })).sort((a, b) => a.n.localeCompare(b.n));
    const _porQue = (o) => [o.motivo, o.detalle].filter(Boolean).join(': ');

    // Arma el saldo de cada cliente: CXC cargado + movimientos vigentes
    function _calcular(hastaDia) {
        const m = new Map();
        _base.forEach(c => m.set(c.k, { k: c.k, nombre: c.n, persona: c.p, base: c, saldo: c.a, vac: [...c.v], ret: r2(c.x.reduce((s, t) => s + (t.r || 0), 0)), movs: [], nuevo: false, omit: _omit(c.k) }));
        _todosMovs().sort((a, b) => a.dia.localeCompare(b.dia) || (a.ms || 0) - (b.ms || 0)).forEach(x => {
            if (x.est !== 'ok' || (hastaDia && x.dia > hastaDia)) return;
            if (!m.has(x.clave)) m.set(x.clave, { k: x.clave, nombre: x.cliente, persona: x.persona || '', base: null, saldo: 0, vac: [0, 0, 0], ret: 0, movs: [], nuevo: true, omit: _omit(x.clave) });
            const c = m.get(x.clave);
            c.movs.push(x);
            c.saldo = r2(c.saldo + (x.monto || 0));
            c.ret = r2(c.ret + (x.ret || 0));
            (x.vac || []).forEach((v, i) => { c.vac[i] += v || 0; });
        });
        return m;
    }
    function _recalcular() { _cuentas = _calcular(); _cruceConc = _cruceVer = null; }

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
        if (_omit(k)) return { clave: k, cliente: nombre };       // omitido: no se pregunta si se parece a otro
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
                if (p.manejaVacios && iv >= 0) x.vac[iv] += Number(q.cj) || 0;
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
            let reintentos = 0;
            for (let dia = _masDias(_est.corteHasta, 1); _msCorte(dia) <= Date.now(); dia = _masDias(dia, 1)) {
                const delDia = pendientes.filter(c => c.ms <= _msCorte(dia));
                if (!await _grabarCorte(dia, delDia, false)) { await _cargarTodo(); pendientes = await _leerCierresPendientes(DIAS_ATRAS_TARDIOS); if (_est.corteHasta < dia) { if (++reintentos > 3) throw new Error('otro administrador está haciendo el corte'); dia = _masDias(dia, -1); } continue; }
                const usados = new Set(delDia.map(c => c.id));
                pendientes = pendientes.filter(c => !usados.has(c.id));
            }
            _cierresEnEspera = pendientes.filter(c => !excl.has(c.uid));
        } catch (e) {
            console.error('CXC Automático: no se pudo completar el corte.', e);
            _avisoCorte = `No se pudieron leer todos los cierres (${e.message || e}). No se hizo ningún corte a medias: toque Actualizar para intentar de nuevo.`;
        }
    }

    // Guarda el corte de un día. Un corte a mano queda "parcial": suma los cierres que ya
    // llegaron y el automático de las 11:45 p. m. completa el mismo día con el resto.
    async function _grabarCorte(dia, delDia, aMano) {
        const excl = new Set(_est.excluidos || []), anterior = _msCorte(_masDias(dia, -1));
        const conocidas = new Map(_cuentas), movs = {}, nuevos = [], omit = [];
        delDia.forEach(c => {
            if (excl.has(c.uid)) { omit.push({ id: c.id, vend: c.vend }); return; }
            const m = _movsDeCierre(c, conocidas), l = Object.values(m), tarde = c.ms <= anterior;
            if (tarde) l.forEach(x => x.flags.push('tardio'));
            Object.assign(movs, m);
            const suma = (t) => r2(l.filter(x => x.tipo === t).reduce((s, x) => s + x.monto, 0));
            nuevos.push({ id: c.id, uid: c.uid, vend: c.vend, ms: c.ms, n: l.length, ventas: suma('F'), consig: suma('C'), tarde });
        });
        let corte = null;
        const hecho = await _runTransaction(_db, async (tx) => {
            const [e, d] = await Promise.all([tx.get(_refEstado()), tx.get(_refDia(dia))]);
            const prev = (d.exists() && d.data().corte) || null;
            // Otro administrador lo hizo en este mismo momento, o reinició la prueba
            if (!e.exists() || e.data().run !== _est.run || (prev && !prev.parcial) || e.data().corteHasta >= dia) return false;
            const antes = prev ? prev.cierres || [] : [], ya = new Set(antes.map(c => c.id));
            // Si otro corte a mano ya tomó alguno de estos cierres, se vuelve a leer todo
            if (nuevos.some(c => ya.has(c.id))) return false;
            const cierres = [...antes, ...nuevos], con = new Set(cierres.map(c => c.uid));
            corte = _limpio({
                ms: Date.now(), por: _yo(), parcial: aMano, cierres, omitidos: [...((prev && prev.omitidos) || []), ...omit],
                manuales: [...((prev && prev.manuales) || []), ...(aMano ? [{ ms: Date.now(), por: _yo(), n: nuevos.length }] : [])],
                sinCierre: _usuarios.filter(u => !excl.has(u.id) && (u.rol === 'vendedor' || u.rol === 'user') && !con.has(u.id)).map(u => u.nombre)
            });
            tx.set(_refDia(dia), _limpio({ run: _est.run, dia, corte, movs }), { merge: true });
            if (!aMano) tx.set(_refEstado(), { corteHasta: dia }, { merge: true });
            return true;
        });
        if (!hecho) return false;
        if (!aMano) _est.corteHasta = dia;
        const d = _dias.get(dia) || { run: _est.run, dia };
        _dias.set(dia, { ...d, corte, movs: { ...(d.movs || {}), ..._limpio(movs) } });
        _recalcular();
        return true;
    }

    // Botón "Hacer el corte ahora"
    async function _pedirCorteManual() {
        if (!_exigeRed()) return;
        _showModal('Un momento', 'Buscando los cierres de los vendedores...', null, '', null, false);
        await _cargarTodo(); await _procesarCortes(); _pintar();
        if (_avisoCorte) { _showModal('No se pudo hacer el corte', _esc(_avisoCorte)); return; }
        const dia = _masDias(_est.corteHasta, 1), l = _cierresEnEspera;
        if (!l.length) { _showModal('No hay cierres por cortar', `Ningún vendedor ha pasado un cierre nuevo. El corte automático del ${_f(dia)} se hará igual a las ${TXT_CORTE}`); return; }
        _showModal('Hacer el corte ahora', `<div class="text-left text-sm">Se sumarán al CXC de prueba las ventas de <b>${l.length} cierre(s)</b>, en el corte del <b>${_nomDia(dia)} ${_f(dia)}</b>:
            <div class="my-2">${l.map(c => `<div class="flex justify-between py-1 border-b border-gray-100"><span>${_esc(c.vend)} <span class="text-[11px] text-gray-500">${_f(_isoVE(c.ms)).slice(0, 5)}, ${_hora(c.ms)}</span></span><b>${_usd(_gruposDeCierre(c.datos).reduce((s, x) => s + x.total, 0))}</b></div>`).join('')}</div>
            Los cierres que lleguen después entran en el corte automático de las ${TXT_CORTE}<br><br>¿Confirma que desea hacer el corte?</div>`, async () => {
            try {
                const ok = await _grabarCorte(dia, l, true);
                if (ok) _cierresEnEspera = []; else await _actualizar();
                _pintar();
                setTimeout(() => _showModal(ok ? 'Corte hecho' : 'No se hizo el corte', ok ? `Se sumaron ${l.length} cierre(s) al corte del ${_f(dia)}.` : 'Otro administrador acaba de hacer un corte. Revise la lista e intente de nuevo si hace falta.'), 100);
            } catch (e) { console.error('CXC Automático: no se pudo hacer el corte.', e); setTimeout(() => _showModal('Error', 'No se pudo hacer el corte y no se guardó nada. Intente de nuevo.'), 100); }
        }, 'Sí, hacer el corte', null, true);
    }

    // Corte automático con el programa abierto en cualquier pantalla
    let _vigilando = null;
    function _vigilarCorte() {
        if (_vigilando || Date.now() < _proxVigia || !window.esAdmin || !window.esAdmin() || _sinRed() || document.getElementById('caRaiz')) return;
        _vigilando = (async () => {
            try {
                if (!_est) { const s = await _getDoc(_refEstado()); _est = s.exists() ? s.data() : null; }
                if (!_est || !_est.run) { _est = null; _proxVigia = Date.now() + 3600000; return; }
                if (_msCorte(_masDias(_est.corteHasta, 1)) > Date.now()) return;
                await _cargarTodo(); await _procesarCortes();
                if (_avisoCorte) _proxVigia = Date.now() + 600000;
            } catch (e) { console.warn('CXC Automático: el corte se intentará más tarde.', e); _proxVigia = Date.now() + 600000; }
        })().finally(() => { _vigilando = null; });
    }

    // ═══════════════════════════ PANTALLA ═══════════════════════════
    let _seccion = '';             // '' = entrada con las dos opciones · 'cuentas' · 'conc'
    let _tab = 'resumen';
    let _reloj = null;
    let _formPago = { medio: 'transferencia', banco: '', fecha: '' };
    let _pagoCliente = null;
    let _tasas = {};
    let _busca = '', _soloDeuda = true, _filtroComp = 'dif', _comparacion = null, _diaAbierto = null, _nuevaBase = null, _mesCal = '';

    const _tarj = (html, extra) => `<div class="bg-white border border-gray-200 rounded-xl p-3 ${extra || ''}">${html}</div>`;
    const _btn = (a, txt, datos, clase) => `<button data-a="${a}" ${Object.entries(datos || {}).map(([k, v]) => `data-${k}="${_esc(v)}"`).join(' ')} class="px-3 py-2 rounded-lg text-xs font-bold ${clase || 'text-white'}" ${clase ? '' : `style="background:${AZUL}"`}>${txt}</button>`;
    const BL = 'bg-white border border-[#16305C] text-[#16305C]', RJ = 'bg-white border border-red-300 text-red-700';
    const _tit = (t, sub) => `<h3 class="text-xs font-bold uppercase tracking-wider text-gray-500">${t}</h3>${sub ? `<p class="text-[11px] text-gray-500 mt-0.5">${sub}</p>` : ''}`;
    const _vacTxt = (v) => (v || []).map(n => Number(n) || 0).map((n, i) => n ? `${n > 0 ? '+' : ''}${n} (${VACIOS[i]})` : '').filter(Boolean).join(' · ');
    const _color = (n) => n > 0.009 ? 'text-red-600' : (n < -0.009 ? 'text-green-700' : 'text-gray-500');

    window.showCxcAuto = async function () {
        if (!window.esAdmin || !window.esAdmin()) { _showModal('Acceso restringido', 'Este módulo es solo para administradores.'); return; }
        if (_floatingControls) _floatingControls.classList.add('hidden');
        _seccion = ''; _tab = 'resumen'; _comparacion = null; _diaAbierto = null; _nuevaBase = null; _mesCal = '';
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4 pt-6 w-full max-w-4xl mx-auto pb-24">
                <div id="caRaiz" class="bg-gray-50 rounded-xl shadow-lg overflow-hidden min-h-[80vh]">
                    <div id="caCab"></div>
                    <div id="caTabs"></div>
                    <div id="caCuerpo" class="p-3 sm:p-4 space-y-3"></div>
                </div>
            </div>`;
        _pintarCab();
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

    const _SECCIONES = { '': ['CXC Automático', 'Módulo de prueba · no cambia el CXC actual'], cuentas: ['Control de Cuentas', 'CXC Automático · módulo de prueba'], conc: ['Conciliación Bancaria', 'CXC Automático · módulo de prueba'] };
    function _pintarCab() {
        const d = document.getElementById('caCab'); if (!d) return;
        d.innerHTML = window.Comun.cabecera(..._SECCIONES[_seccion], 'caVolver');
        document.getElementById('caVolver').addEventListener('click', () => { if (_seccion) _irA(''); else { clearInterval(_reloj); _showMainMenu(); } });
    }
    function _irA(sec) { _seccion = sec; _diaAbierto = null; _nuevaBase = null; _pintarCab(); _pintar(); window.scrollTo(0, 0); }

    async function _actualizar() {
        const c = document.getElementById('caCuerpo');
        if (c) c.innerHTML = '<p class="text-center text-gray-500 py-16 text-sm">Leyendo cierres y cuentas...</p>';
        try {
            if (_vigilando) await _vigilando;
            if (_procesando) await _procesando;
            _concTodo = false;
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
        if (_seccion === '') { t.innerHTML = ''; c.innerHTML = _vistaEntrada(); _leerConcFresca(); return; }
        if (_seccion === 'conc') { t.innerHTML = ''; c.innerHTML = _vistaConc(); if (!_concLista) _leerConcFresca(); return; }
        if (!_est || !_est.run || _nuevaBase) { t.innerHTML = ''; c.innerHTML = _vistaInicio(); return; }
        const porVer = _porAtender().length;
        const tabs = [['resumen', 'Resumen'], ['clientes', 'Clientes'], ['pagos', 'Pagos'], ['cortes', 'Cortes'], ['comparar', 'Comparar'], ['ajustes', 'Ajustes']];
        t.innerHTML = `<div class="flex overflow-x-auto bg-white border-b border-gray-200">${tabs.map(([k, n]) => `<button data-a="tab" data-k="${k}" class="flex-1 px-3 py-2.5 text-xs font-bold whitespace-nowrap border-b-2 ${_tab === k ? 'border-[#16305C] text-[#16305C]' : 'border-transparent text-gray-500'}">${n}${k === 'resumen' && porVer ? ` <span class="px-1.5 py-0.5 rounded-full bg-amber-400 text-amber-950 text-[10px]">${porVer}</span>` : ''}</button>`).join('')}</div>`;
        c.innerHTML = ({ resumen: _vistaResumen, clientes: _vistaClientes, pagos: _vistaPagos, cortes: _vistaCortes, comparar: _vistaComparar, ajustes: _vistaAjustes })[_tab]();
        if (_tab === 'pagos') _refrescarPago();
        // Para avisar si una transferencia ya está en la conciliación
        if (_tab === 'pagos' && !_concLista) _cargarConc().then(_calcularPago).catch(e => console.warn('CXC Automático: no se pudo leer la conciliación.', e));
        if (_tab === 'comparar' && !_comparacion) _comparar();
    }

    // ─────────── Entrada: las dos opciones ───────────
    function _vistaEntrada() {
        const op = (k, titulo, texto, dato) => `<button data-a="seccion" data-k="${k}" class="w-full text-left bg-white border border-gray-200 rounded-xl p-4 shadow-sm active:bg-gray-50"><span class="flex justify-between items-center gap-3"><span class="min-w-0"><span class="block text-lg font-extrabold" style="color:${AZUL}">${titulo}</span><span class="block text-xs text-gray-600 mt-0.5">${texto}</span></span><span class="text-2xl text-gray-400 shrink-0">›</span></span><span class="block mt-3 pt-3 border-t border-gray-100 text-sm text-gray-800">${dato}</span></button>`;
        const activa = _est && _est.run, casos = activa ? _porAtender().length : 0;
        const cuentas = activa ? `Deuda total: <b>${_usd(_vivas().reduce((s, c) => s + c.saldo, 0))}</b>${casos ? ` · <b class="text-amber-700">${casos} caso(s) por atender</b>` : ''}` : 'Cargue el archivo del CXC para empezar.';
        let conc = '<span class="text-gray-500">Leyendo...</span>';
        if (_concLista) { const mes = _hoy().slice(0, 7), l = _libro().filter(x => x.iso.startsWith(mes)), nr = l.filter(x => x.noRep); conc = `${_nomMes(mes).replace(/^./, x => x.toUpperCase())}: <b>${l.length}</b> transferencia(s) · <b class="${nr.length ? 'text-amber-700' : ''}">${nr.length} no reportada(s)</b> por ${_usd(nr.reduce((s, x) => s + x.usd, 0))}`; }
        return `${_avisoCorte ? _tarj(`<p class="text-xs text-red-700 font-semibold">${_esc(_avisoCorte)}</p>`, '!border-red-300 !bg-red-50') : ''}
            ${op('cuentas', 'Control de Cuentas', 'Saldos de los clientes, pagos, cortes diarios y comparación', cuentas)}
            ${op('conc', 'Conciliación Bancaria', 'Transferencias recibidas, no reportadas y descarga en Excel', conc)}`;
    }
    // Trae lo que otro administrador haya montado en la conciliación (solo baja lo que cambió)
    let _leyendoConc = false;
    function _leerConcFresca() {
        if (_leyendoConc) return;
        const antes = _concLista; _leyendoConc = true;
        _cargarConc(true).then(cambio => { _leyendoConc = false; if ((cambio || !antes) && _seccion !== 'cuentas' && document.getElementById('caCuerpo')) { if (_seccion === 'conc') _pintar(); else document.getElementById('caCuerpo').innerHTML = _vistaEntrada(); } })
            .catch(e => { _leyendoConc = false; console.error('CXC Automático: no se pudo leer la conciliación.', e); const x = document.getElementById('caCuerpo'); if (_seccion === 'conc' && x) x.innerHTML = _tarj(`<p class="text-sm text-red-700">No se pudo leer la conciliación. Revise la conexión.</p><div class="mt-2">${_btn('seccion', 'Intentar de nuevo', { k: 'conc' })}</div>`); });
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
                nClientes: b.clientes.length, deudaBase: r2(b.clientes.reduce((s, c) => s + c.a, 0)), excluidos, vinculos: (_est && _est.vinculos) || {}, omitidos: (_est && _est.omitidos) || {}, creadoMs: Date.now(), creadoPor: _yo()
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
    const _porAtender = () => _todosMovs().filter(m => m.est !== 'anulado' && !m.rev && !_omit(m.clave) && (m.flags || []).some(f => f !== 'tardio'));

    function _tarjetaCaso(m) {
        const d = { dia: m.dia, id: m.id }, cab = `<div class="flex justify-between gap-2"><p class="font-bold text-sm text-gray-800">${_esc(m.nombreApp || m.cliente)}</p><p class="font-bold text-sm shrink-0">${_usd(m.monto)}</p></div><p class="text-[11px] text-gray-500">${NOMBRE_TIPO[m.tipo]} del ${_f(m.fecha)} · ${_esc(m.vend || '')}</p>`;
        const fl = m.flags || [], noDeuda = _btn('omitir', 'No es una deuda: omitirlo', { ...d, k: _clave(m.nombreApp || m.cliente), n: m.nombreApp || m.cliente }, BL);
        let txt, bts;
        if (fl.includes('similar')) {
            const s = _cuentas.get(m.sug);
            txt = `<b>¿Es el mismo cliente?</b> En el CXC hay uno parecido: <b>${_esc(s ? s.nombre : '')}</b>. La venta no se suma hasta que lo confirme; la respuesta queda guardada para las próximas ventas.`;
            bts = _btn('vincular', 'Sí, es el mismo', { ...d, k: m.sug }) + _btn('elegirCuenta', 'Es otro del CXC', d, BL) + _btn('esNuevo', 'Es cliente nuevo', d, BL) + noDeuda;
        } else if (fl.includes('duplicado')) {
            txt = 'El CXC que se cargó al iniciar <b>ya tiene una factura con este monto y fecha</b>. No se suma hasta que lo confirme.';
            bts = _btn('descartar', 'Ya estaba: no sumarla', d) + _btn('incluir', 'Es otra venta: sumarla', d, BL);
        } else if (fl.includes('nuevo')) {
            txt = '<b>Cliente nuevo:</b> no aparece en el CXC cargado. Ya se le abrió su cuenta. Revise que no exista con otro nombre.';
            bts = _btn('visto', 'Es nuevo, está bien', d) + _btn('elegirCuenta', 'Existe con otro nombre', d, BL) + noDeuda;
        } else {
            txt = `Este cliente <b>aplica retención</b>. La factura se sumó completa. Si va a entregar comprobante, se puede separar la retención${m.retSug ? ` (calculada: <b>${_usd(m.retSug)}</b>)` : ''}.`;
            bts = _btn('separarRet', 'Separar retención', d) + _btn('visto', 'Dejar completa', d, BL);
        }
        return `<div class="border border-amber-300 bg-amber-50 rounded-lg p-3">${cab}<p class="text-xs text-gray-700 my-2">${txt}</p><div class="flex flex-wrap gap-2">${bts}</div></div>`;
    }

    // Último pago montado (o última transferencia), con todos sus datos
    const _ultimoPago = (soloTransf) => _todosMovs().filter(m => m.org === 'pago' && m.est === 'ok' && (!soloTransf || m.medio === 'transferencia')).sort((a, b) => b.ms - a.ms)[0];
    function _tarjetaPago(m, titulo) {
        if (!m) return _tarj(`${_tit(titulo)}<p class="text-xs text-gray-500 mt-1">Todavía no se ha montado ninguno.</p>`);
        const c = _cuentas.get(m.clave), x = -(m.tipo === 'R' ? m.ret : m.monto);
        const d = (a, v) => v ? `<div class="min-w-0"><p class="text-[10px] text-gray-500 uppercase">${a}</p><p class="text-xs font-semibold text-gray-800 break-words">${v}</p></div>` : '';
        const orig = m.moneda === '$' ? (Math.abs(m.montoOrig - x) > 0.009 ? _usd(m.montoOrig) : '') : `${m.moneda} ${_bs(m.montoOrig)}`;
        return _tarj(`${_tit(titulo)}
            <div class="flex justify-between gap-2 mt-1.5"><button data-a="cuenta" data-k="${_esc(m.clave)}" class="text-sm font-bold text-[#16305C] text-left underline decoration-dotted">${_esc(m.cliente)}</button><p class="text-lg font-extrabold text-green-700 shrink-0 leading-tight">${_usd(x)}</p></div>
            <div class="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-2 mt-2">
                ${d('Fecha del pago', _f(m.fecha))}${d('Montado', `${_f(_isoVE(m.ms))}, ${_hora(m.ms)}`)}${d('Medio', MEDIOS[m.medio] ? MEDIOS[m.medio].txt : '')}
                ${d('Banco', _esc(m.banco))}${d('Referencia', _esc(m.ref))}${d(MEDIOS[m.medio] && MEDIOS[m.medio].tipo === 'E' ? 'Recibido' : 'Monto', orig)}
                ${d('Tasa', m.moneda === 'Bs' && m.tasa ? _tasaTxt(m.tasa) : '')}${d('Montado por', _esc(m.por))}${d('Saldo del cliente', c ? _usd(c.saldo) : '')}
                ${d('En la conciliación', m.conc ? (m.concC ? _esc(m.concC) : (m.concC === '' ? 'No reportada' : 'Sí')) : '')}${d('Nota de la conciliación', _esc(m.concN && m.concN !== m.ref ? m.concN : ''))}${d('Nota', _esc(m.nota))}
            </div>`);
    }

    function _vistaResumen() {
        const uc = _dias.get(_est.corteHasta), sinCierres = _est.corteHasta > _est.fechaBase && uc && uc.corte && !uc.corte.cierres.length;
        const parcial = (_dias.get(_masDias(_est.corteHasta, 1)) || {}).corte;
        const cs = _vivas(), omit = _listaOmit(), corr = _listaCorr(), deuda = r2(cs.reduce((s, c) => s + c.saldo, 0)), v = [0, 1, 2].map(i => cs.reduce((s, c) => s + c.vac[i], 0));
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
                ${corr.length ? `<p class="text-[11px] text-blue-100/80">Correcciones a movimientos viejos: <b class="text-white">${corr.length}</b> (${_signo(corr.reduce((s, x) => s + x.efecto, 0))} en la deuda)</p>` : ''}
            </div>
            ${sinCierres ? _tarj(`<p class="text-xs text-blue-900"><b>No hubo cierres</b> el ${_nomDia(_est.corteHasta)} ${_f(_est.corteHasta)}. El corte de las ${TXT_CORTE} se hizo sin ventas.</p>`, '!bg-blue-50 !border-blue-200') : ''}
            ${omit.length ? _tarj(`<div class="flex justify-between items-start gap-2"><div>${_tit(`Clientes omitidos (${omit.length})`, 'No son deudas: no suman en la deuda total, en la comparación ni en el Excel')}</div>${_btn('tab', 'Administrar', { k: 'ajustes' }, BL + ' shrink-0')}</div><div class="mt-2">${omit.map(o => _filaOmit(o)).join('')}</div>`, '!bg-slate-50') : ''}
            ${_tarjetaPago(_ultimoPago(true), 'Última transferencia montada')}
            ${casos.length ? _tarj(`${_tit(`Casos por atender (${casos.length})`)}<div class="space-y-2 mt-2">${casos.map(_tarjetaCaso).join('')}</div>`) : ''}
            ${_tarj(`${_tit(`Día en curso · ${_nomDia(hoy)} ${_f(hoy)}`, `Entra al corte de las ${TXT_CORTE}`)}
                <div class="mt-2 space-y-1">${espera.map(c => { const g = _gruposDeCierre(c.datos); return `<div class="flex justify-between text-sm"><span>${_esc(c.vend)} <span class="text-[10px] text-gray-400">${_f(_isoVE(c.ms)).slice(0, 5)} ${_hora(c.ms)} · ${g.length} venta(s)</span></span><b>${_usd(g.reduce((s, x) => s + x.total, 0))}</b></div>`; }).join('') || '<p class="text-xs text-gray-500">No hay cierres esperando el corte.</p>'}</div>
                ${parcial ? `<p class="text-xs text-gray-600 mt-2">Ya se hizo un corte a mano: ${parcial.cierres.length} cierre(s) por <b>${_usd(parcial.cierres.reduce((s, x) => s + x.ventas + x.consig, 0))}</b>.</p>` : ''}
                <p class="text-xs text-gray-600 mt-2 pt-2 border-t border-gray-100">Pagos montados: <b>${pagosHoy.length}</b> por <b>${_usd(-pagosHoy.reduce((s, m) => s + m.monto, 0))}</b></p>
                <div class="flex flex-wrap gap-2 mt-3">${_btn('tab', 'Montar un pago', { k: 'pagos' })}${_btn('nuevaNota', 'Agregar nota del día', { dia: hoy }, BL)}</div>
                ${_listaNotas(hoy)}`)}`;
    }

    // Aviso de un cliente omitido: por qué, cuánto lleva y su último movimiento
    const _signo = (n) => (r2(n) > 0 ? '+' : '') + _usd(n);
    function _filaOmit(o, quitar) {
        const c = o.c, u = c && c.movs[c.movs.length - 1];
        return `<div class="flex justify-between gap-2 py-1.5 border-b border-gray-200"><div class="min-w-0"><button ${c ? `data-a="cuenta" data-k="${_esc(o.k)}"` : ''} class="text-sm font-bold text-gray-800 text-left ${c ? 'underline decoration-dotted' : ''}">${_esc(o.n)}</button>
            <p class="text-[11px] text-gray-600">${_esc(_porQue(o))} · omitido por ${_esc(o.por)} el ${_f(_isoVE(o.ms))}</p>${u ? `<p class="text-[11px] text-gray-500">Último movimiento: ${NOMBRE_TIPO[u.tipo] || _esc(u.tipo)} del ${_f(u.fecha)} por ${_usd(u.monto || u.ret)}${u.vend ? ', ' + _esc(u.vend) : ''}</p>` : ''}</div>
            <div class="text-right shrink-0"><b class="text-sm text-gray-500">${_usd(c ? c.saldo : 0)}</b>${quitar ? `<br><button data-a="incluirCliente" data-k="${_esc(o.k)}" class="text-[11px] font-bold text-[#16305C] underline">Volver a incluir</button>` : ''}</div></div>`;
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
        const t = _buscarCuentas(_busca).filter(c => _busca || !_soloDeuda || Math.abs(c.saldo) > 0.009), vivos = t.filter(c => !c.omit), om = t.filter(c => c.omit), l = [...vivos, ...(_busca ? om : [])];
        return `<p class="text-[11px] text-gray-500">${vivos.length} cliente(s) · ${_usd(vivos.reduce((s, c) => s + c.saldo, 0))}${om.length ? ` · ${om.length} omitido(s) que no suman` : ''}</p>` + l.slice(0, 80).map(c => `
            <button data-a="cuenta" data-k="${_esc(c.k)}" class="w-full text-left bg-white border border-gray-200 rounded-lg px-3 py-2 flex justify-between items-center gap-2">
                <span class="min-w-0"><span class="block text-sm font-semibold text-gray-800 truncate">${_esc(c.nombre)}</span><span class="block text-[11px] text-gray-500 truncate">${_esc(c.persona)}${c.omit ? ' <b class="text-slate-600">· omitido, no suma</b>' : (c.nuevo ? ' <b class="text-amber-700">· nuevo</b>' : '')}${c.movs.length ? ` · ${c.movs.length} mov. en la prueba` : ''}</span></span>
                <span class="font-bold text-sm shrink-0 ${_color(c.saldo)}">${_usd(c.saldo)}</span></button>`).join('') + (l.length > 80 ? '<p class="text-center text-xs text-gray-500 py-2">Hay más: use el buscador.</p>' : '');
    }

    function _filaMov(m, conCliente, banco) {
        const an = m.est === 'anulado', rv = m.est === 'revisar', v = _vacTxt(m.vac);
        const det = [m.vend, m.medio && MEDIOS[m.medio] ? MEDIOS[m.medio].txt : '', m.banco, m.ref ? 'Ref. ' + m.ref : '', m.moneda && m.moneda !== '$' ? `${m.moneda} ${_bs(m.montoOrig)}${m.equiv ? ' recibidos (equivalente)' : ` a ${_tasaTxt(m.tasa)}`}` : (m.equiv ? `Recibido ${_usd(m.montoOrig)} (equivalente)` : ''), m.conc ? 'En la conciliación' : '', m.ret ? `Retención ${_usd(m.ret)}` : '', v ? `Vacíos ${v}` : '', m.nota].filter(Boolean).map(_esc).join(' · ');
        return `<div class="flex justify-between gap-2 py-1.5 border-b border-gray-100 ${an ? 'opacity-50' : ''}">
            <div class="min-w-0"><p class="text-xs font-semibold text-gray-800 ${an ? 'line-through' : ''}">${conCliente ? _esc(m.cliente) + ' · ' : ''}${_f(m.fecha)} · ${NOMBRE_TIPO[m.tipo] || m.tipo}${rv ? ' <span class="text-amber-700">(por confirmar, no suma)</span>' : ''}</p><p class="text-[11px] text-gray-500">${det}</p>${banco ? `<div class="mt-0.5">${banco}</div>` : ''}${m.avisos ? '<p class="text-[10px] text-amber-700 font-bold">Se guardó con aviso de seguridad</p>' : ''}${an ? `<p class="text-[10px] text-red-600">Anulado por ${_esc(m.anulPor || '')}${m.motivo ? ': ' + _esc(m.motivo) : ''}</p>` : ''}</div>
            <div class="text-right shrink-0"><p class="text-sm font-bold ${an ? 'line-through text-gray-400' : _color(m.monto)}">${_usd(m.monto)}</p>
            <div class="flex gap-2 justify-end">${m.org === 'cierre' ? `<button data-a="verVenta" data-dia="${m.dia}" data-id="${_esc(m.id)}" class="text-[11px] font-bold text-[#16305C] underline">Ver venta</button>` : ''}<button data-a="${an ? 'restaurar' : 'anular'}" data-dia="${m.dia}" data-id="${_esc(m.id)}" class="text-[11px] font-bold ${an ? 'text-[#16305C]' : 'text-red-600'} underline">${an ? 'Restaurar' : 'Anular'}</button></div></div></div>`;
    }

    // Datos del banco de un pago, como en el CXC actual: banco, tasa, bolívares exactos y si
    // en el banco salió con otra fecha o monto. t = fila del CXC cargado, o m = pago de aquí.
    function _bancoHTML(tipo, fecha, monto, llave, deAqui) {
        if (tipo !== 'T' && tipo !== 'E') return '';
        const g = 'text-[10px] text-gray-500 leading-tight', am = 'text-[10px] text-amber-700 leading-tight';
        if (!_concTodo) return _concError ? '' : `<p class="${g} italic">Buscando en la conciliación...</p>`;
        const z = _cruceTodo(), h = z.mapa.get(llave);
        if (h) {
            const x = h.items[0], meds = h.items.map(_medioConc), b = _norm(x.b).toUpperCase(), esBanco = meds[0].tipo === 'T' && (x.manual || _BANCOS_BS.has(b) || /^BANCO/.test(b)), bancos = [...new Set(h.items.map(y => y.b).filter(Boolean))].join(' / ');
            const uno = (y, i) => meds[i].moneda === '$' ? _usd(y.bs) : (meds[i].moneda === 'Bs' ? `Bs. ${_bs(y.bs)}` : _bs(y.bs)), igual = meds.every(y => y.moneda === meds[0].moneda);
            const refs = [...new Set(h.items.map(_refConc).filter(Boolean))].join(', '), fechas = [...new Set(h.items.map(y => y.iso))].filter(f => f !== fecha);
            return `<p class="${g}"><b class="text-emerald-700">✓ ${meds[0].tipo === 'E' ? 'Efectivo' : (esBanco ? 'Transferencia · ' : '') + _esc(bancos)}</b>${h.items.length === 1 && meds[0].moneda !== '$' ? ` <span class="whitespace-nowrap">· Tasa: ${_tasaTxt(x.t)}</span>` : ''}</p>
                <p class="text-xs font-bold text-gray-800 leading-tight">${igual ? uno({ bs: h.items.reduce((t, y) => t + y.bs, 0) }, 0) : h.items.map(uno).join(' + ')}</p>
                ${h.modo === 'suma' ? `<p class="${g}">${h.items.length} pagos: ${h.items.map(uno).join(' + ')}</p>` : ''}${fechas.length ? `<p class="${h.items.some(y => Math.abs(_difDias(y.iso, fecha)) > 3) ? am : g}">En el banco: ${fechas.map(_f).join(', ')}</p>` : ''}
                ${h.modo === 'centavos' ? `<p class="${am}">En el banco: ${_usd(x.u)} (CXC ${_usd(Math.abs(monto))})</p>` : ''}${h.modo === 'sin_nombre' ? `<p class="${g}">En el banco: "${_esc(x.noRep ? 'NO REPORTADA' : x.c)}"</p>` : ''}${refs ? `<p class="${g}">Ref. ${_esc(refs)}</p>` : ''}`;
        }
        const cubierto = tipo === 'T' && (_concMeses[fecha.slice(0, 7)] || _concExtra[fecha.slice(0, 7)]), falta = !cubierto ? '' : (fecha > z.hasta ? `la conciliación llega hasta el ${_f(z.hasta)}` : 'no está en la conciliación');
        if (deAqui) return falta ? `<p class="${fecha > z.hasta ? g : am}">${falta.replace(/^./, y => y.toUpperCase())}</p>` : '';
        const tasa = _tasaConc[+fecha.slice(8) + '/' + +fecha.slice(5, 7) + '/' + fecha.slice(0, 4)] || _tasas[fecha];
        return tasa ? `<p class="${g}">Tasa: ${_tasaTxt(tasa)} · referencial${falta ? ` · ${falta}` : ''}</p><p class="text-xs font-bold text-gray-500 leading-tight">≈ Bs. ${_bs(Math.abs(monto) * tasa)}</p>` : `<p class="${g} italic">${falta || (tasa === 0 ? 'Sin tasa registrada' : '')}</p>`;
    }
    let _concError = false;
    // La conciliación y las tasas se leen con la cuenta ya abierta; al llegar se completa
    async function _completarCuenta(k, viejos) {
        const sigue = () => document.getElementById('caPanel')?.dataset.cuenta === k, repinta = () => { if (!sigue()) return; const y = document.getElementById('caPanelCuerpo').scrollTop; _panelCuenta(k, true); document.getElementById('caPanelCuerpo').scrollTop = y; };
        if (!_concTodo) {
            try { await _cargarConcTodo(); _concError = false; } catch (e) { console.warn('CXC Automático: no se pudo leer la conciliación.', e); _concError = true; }
            repinta();
        }
        const faltan = [...new Set(viejos.filter(t => t.t === 'T' || t.t === 'E').map(t => t.d))].filter(d => d && _tasas[d] === undefined && !_tasaConc[+d.slice(8) + '/' + +d.slice(5, 7) + '/' + d.slice(0, 4)]);
        if (faltan.length && sigue()) { await Promise.all(faltan.map(_tasaDe)); repinta(); }
    }

    function _panelCuenta(k, completa) {
        const c = _cuentas.get(k); if (!c) return;
        const nuevos = _todosMovs().filter(m => m.clave === k).reverse(), viejas = _filasViejas(k).reverse(), tope = _verViejos.k === k ? _verViejos.n : 40;
        const desc = (t) => `${_f(t.d)} · ${NOMBRE_TIPO[t.t] || _esc(t.t)}${t.v ? ` <span class="text-gray-400">vacíos ${_vacTxt(t.v)}</span>` : ''}${t.r && t.t !== 'R' ? ` <span class="text-gray-400">ret. ${_usd(t.r)}</span>` : ''}`;
        const fila = ({ i, o, t, z }) => `<div class="flex justify-between gap-3 text-xs py-1.5 border-b border-gray-100"><div class="min-w-0"><span class="${t ? '' : 'line-through text-gray-400'}">${desc(t || o)}</span>
            ${z ? `<p class="text-[10px] text-amber-700 leading-tight">${t ? `Corregido (antes: ${_txMov(o)})` : 'Eliminado'} por ${_esc(z.por)} el ${_f(_isoVE(z.ms))}: ${_esc(z.motivo)}</p>` : ''}
            <button data-a="corregir" data-k="${_esc(k)}" data-i="${i}" class="text-[11px] font-bold text-[#16305C] underline">Corregir</button></div>
            <div class="text-right shrink-0 max-w-[62%]"><b class="${t ? _color(t.a) : 'line-through text-gray-400'}">${_usd((t || o).a)}</b>${t ? _bancoHTML(t.t, t.d, t.a, t) : ''}</div></div>`;
        _panel(c.nombre, c.persona, `
            <div class="grid grid-cols-3 gap-2 text-center mb-3">
                <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">DEUDA</p><p class="font-extrabold ${_color(c.saldo)}">${_usd(c.saldo)}</p></div>
                <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">VACÍOS</p><p class="font-bold text-xs">${_vacTxt(c.vac) || '0'}</p></div>
                <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">RETENCIÓN PEND.</p><p class="font-bold">${_usd(c.ret)}</p></div>
            </div>
            ${c.omit ? `<div class="mb-3 border border-slate-300 bg-slate-50 rounded-lg p-2.5 text-xs text-gray-700"><b>Cliente omitido.</b> ${_esc(_porQue(c.omit))}. No suma en la deuda total, en la comparación ni en el Excel. Omitido por ${_esc(c.omit.por)} el ${_f(_isoVE(c.omit.ms))}.</div>` : ''}
            <div class="flex flex-wrap gap-2 mb-3">${_btn('pagarA', 'Montar pago', { k })}${_btn('otroMov', 'Otro movimiento', { k }, BL)}${_btn('nuevaNota', 'Nota', { dia: _diaDeTrabajo(Date.now()), k }, BL)}${c.omit ? _btn('incluirCliente', 'Volver a incluir', { k }, BL) : _btn('omitir', 'Omitir cliente', { k }, BL)}</div>
            ${_tit('Desde que empezó la prueba')}
            <div class="mb-3">${nuevos.map(m => _filaMov(m, false, m.org === 'pago' && m.est === 'ok' ? _bancoHTML(m.tipo, m.fecha, m.monto, m.id, true) : '')).join('') || '<p class="text-xs text-gray-500 py-2">Sin movimientos.</p>'}</div>
            ${c.base ? `${_tit('Del CXC cargado', `Saldo con el que empezó: ${_usd(c.base.a)}${c.base.a0 !== undefined && Math.abs(c.base.a0 - c.base.a) > 0.004 ? ` (el archivo decía ${_usd(c.base.a0)})` : ''}`)}
            <div>${viejas.slice(0, tope).map(fila).join('')}</div>${viejas.length > tope ? `<div class="py-2 text-center"><p class="text-[11px] text-gray-500 mb-1">Se muestran los últimos ${tope} de ${viejas.length}.</p>${_btn('masViejos', 'Ver más antiguos', { k }, BL)}</div>` : ''}` : ''}`);
        document.getElementById('caPanel').dataset.cuenta = k;
        if (!completa) _completarCuenta(k, viejas.slice(0, tope).map(y => y.t).filter(Boolean));
    }
    let _verViejos = { k: '', n: 40 };
    const _txMov = (t) => `${NOMBRE_TIPO[t.t] || _esc(t.t)} del ${_f(t.d) || 'sin fecha'} por ${_usd(t.a || t.r)}`;

    // ─────────── Corregir un movimiento viejo del CXC cargado ───────────
    const _listaCorr = () => Object.entries(_corr).flatMap(([k, q]) => Object.keys(q).some(i => _corregida(q[i])) ? _filasViejas(k).filter(y => y.z).map(y => ({ k, ...y, cliente: (_cuentas.get(k) || {}).nombre || k, efecto: r2(_enDeuda(y.t) - _enDeuda(y.o)) })) : []).sort((a, b) => b.z.ms - a.z.ms);
    const _SUBE = { F: 1, C: 1, P: 1, T: -1, E: -1, D: -1, R: -1 };
    function _panelCorregir(k, i) {
        const y = _filasViejas(k)[i], c = _cuentas.get(k); if (!y || !c) return;
        const t = y.t || y.o, esR = t.t === 'R', m = esR ? t.r : t.a, n = (v) => v ? String(v).replace('.', ',') : '', tipos = NOMBRE_TIPO[t.t] ? NOMBRE_TIPO : { [t.t]: t.t, ...NOMBRE_TIPO };
        _panel('Corregir movimiento viejo', c.nombre, `
            <p class="text-xs text-gray-600 mb-3">Viene del CXC con el que empezó la prueba: <b>${_txMov(y.o)}</b>. El archivo cargado no se toca: la corrección se guarda aparte y se puede deshacer.</p>
            ${y.z ? `<p class="text-xs text-amber-800 bg-amber-50 border border-amber-300 rounded-lg p-2 mb-3">${y.t ? `Ya está corregido: ${_txMov(y.t)}` : 'Está eliminado: no suma en la cuenta'}. ${_esc(y.z.por)}, ${_f(_isoVE(y.z.ms))}: ${_esc(y.z.motivo)}</p>` : ''}
            <div class="space-y-3"><div class="grid grid-cols-2 gap-2">
                <label class="block text-xs font-bold text-gray-700">Tipo<select id="caVjTipo" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal bg-white">${Object.entries(tipos).map(([q, x]) => `<option value="${_esc(q)}" ${q === t.t ? 'selected' : ''}>${_esc(x)}</option>`).join('')}</select></label>
                <label class="block text-xs font-bold text-gray-700">Efecto<select id="caVjEfecto" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal bg-white"><option value="1" ${m >= 0 ? 'selected' : ''}>Sube la deuda</option><option value="-1" ${m < 0 ? 'selected' : ''}>Baja la deuda</option></select></label>
                ${_campo('caVjFecha', 'Fecha', `value="${_esc(t.d)}" max="${_hoy()}"`, 'date')}${_campo('caVjMonto', 'Monto en dólares', `inputmode="decimal" autocomplete="off" value="${n(Math.abs(m))}"`)}
            </div>
            <div id="caVjRetCaja" class="${esR ? 'hidden' : ''}">${_campo('caVjRet', 'Retención en dólares (si tiene)', `inputmode="decimal" autocomplete="off" placeholder="0,00" value="${esR ? '' : n(t.r)}"`)}</div>
            <div class="grid grid-cols-3 gap-2">${VACIOS.map((v, j) => _campo(`caVjVac${j}`, `Vacíos ${v}`, `placeholder="0" value="${(t.v && Number(t.v[j])) || ''}"`, 'number')).join('')}</div>
            ${_campo('caVjMotivo', 'Motivo de la corrección', 'maxlength="200" autocomplete="off" placeholder="Obligatorio"')}
            <div class="flex flex-wrap gap-2">${_btn('guardarViejo', y.t ? 'Guardar cambios' : 'Restaurar con estos datos', { k, i }, 'flex-1 bg-[#16305C] text-white !py-3')}${y.t ? _btn('eliminarViejo', 'Eliminar', { k, i }, RJ + ' !py-3') : ''}${y.z ? _btn('originalViejo', 'Dejar como vino', { k, i }, BL + ' !py-3') : ''}</div></div>
            ${y.z && (y.z.hist || []).length ? `<div class="mt-4">${_tit('Historial')}${[...y.z.hist].reverse().map(h => `<p class="text-[11px] text-gray-600 py-1 border-b border-gray-100">${_f(_isoVE(h.ms))} ${_hora(h.ms)}, ${_esc(h.por)}: ${h.de ? _txMov(h.de) : 'Eliminado'} → ${h.a ? _txMov(h.a) : 'Eliminado'}. ${_esc(h.motivo)}</p>`).join('')}</div>` : ''}`);
    }
    function _leerCorreccion() {
        const t = _val('caVjTipo'), m = r2(Math.abs(_num(_val('caVjMonto')))) * (_val('caVjEfecto') === '-1' ? -1 : 1), esR = t === 'R';
        return { d: _val('caVjFecha'), t, a: m || 0, r: esR ? (m || 0) : r2(_num(_val('caVjRet'))), v: [0, 1, 2].map(j => parseInt(_val(`caVjVac${j}`), 10) || 0) };
    }
    async function _guardarCorreccion(k, i, est, datos, motivo) {
        await _cargarDias();          // trae lo que otro administrador haya corregido mientras tanto
        const y = _filasViejas(k)[i]; if (!y) throw new Error('No se encontró el movimiento.');
        const corto = (t) => t ? { d: t.d, t: t.t, a: t.a, r: t.r } : null, final = est === 'eliminado' ? null : (est === 'editado' ? datos : y.o);
        const quien = { motivo, por: _yo(), ms: Date.now() }, antes = ((_corr[k] || {})[i] || {}).hist || [];
        const reg = _limpio({ est, ...(est === 'editado' ? datos : {}), ...quien, hist: [...antes, { de: corto(y.t), a: corto(final), ...quien }].slice(-20) });
        await _setDoc(_refCorr(), { run: _est.run, filas: { [k]: { [i]: reg } } }, { merge: true });
        _corr = { ..._corr, [k]: { ...(_corr[k] || {}), [i]: reg } };
        _corregirBase(); _recalcular(); _comparacion = null;
        _pintar(); _panelCuenta(k);
    }

    // ─────────── Omitir un cliente ───────────
    const MOTIVOS_OMITIR = ['Gasto de la empresa', 'Recarga de un camión a otro', 'Uso interno', 'Otro'];
    function _panelOmitir(k, nombre, dia, id) {
        const c = _cuentas.get(k), n = c ? c.nombre : nombre;
        _panel('Omitir cliente', n, `
            <p class="text-xs text-gray-600 mb-3">Para cuentas que no son una deuda. Deja de sumar en la deuda total, en la comparación y en el Excel. Sus ventas se siguen registrando y queda el aviso en Resumen y en Comparar.${c && Math.abs(c.saldo) > 0.009 ? `<br><br>Hoy tiene un saldo de <b>${_usd(c.saldo)}</b>, que saldrá de la deuda total.` : ''}</p>
            <div class="space-y-3"><label class="block text-xs font-bold text-gray-700">Motivo<select id="caOmMotivo" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal bg-white">${MOTIVOS_OMITIR.map(t => `<option>${t}</option>`).join('')}</select></label>
            ${_campo('caOmDetalle', 'Detalle (obligatorio si es "Otro")', 'maxlength="200" autocomplete="off"')}
            ${_btn('guardarOmitir', 'Omitir este cliente', { k, n, dia: dia || '', id: id || '' }, 'w-full bg-[#16305C] text-white !py-3')}</div>`);
    }
    async function _notaOmitir(nombre, texto) {
        await _guardarEnDia(_diaDeTrabajo(Date.now()), { notas: { [_id('n')]: { tipo: 'Cliente omitido', cliente: nombre, texto, ms: Date.now(), por: _yo() } } });
    }

    let _concMeses = {};           // '2026-12' → filas del mes
    let _concInfo = {};            // índice de meses cargados
    let _concLista = false;        // ya se leyó en esta sesión
    let _cruceConc = null;         // resultado del cruce (se rehace si cambian cuentas o conciliación)
    let _cruceVer = null;          // igual, sumando los meses que solo están en el CXC actual
    let _concExtra = {}, _concExtraMs = {}, _concTodo = false;
    let _nrMeses = {}, _nrInfo = {};       // no reportadas montadas a mano: '2026-12' → { id: {...} }
    let _concFiltro = 'todas', _concBusca = '', _concSel = null;
    const _MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const _nomMes = (m) => `${_MESES[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
    const _noRep = (r) => !r.c || /NO\s*REPORTAD/i.test(r.c);
    const _tasaTxt = (t) => Number(t || 0).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    const _digitos = (s) => String(s || '').replace(/\D/g, '');
    // Las referencias a veces se anotan completas y a veces solo las últimas cifras
    // (con menos de 6 cifras puede ser casualidad: solo cuenta si las fechas son cercanas)
    const _mismaRef = (a, b, dias) => { const x = _digitos(a), y = _digitos(b), n = Math.min(x.length, y.length); return n >= 4 && (n >= 6 || dias <= 5) && (x.endsWith(y) || y.endsWith(x)); };
    // Referencia anotada en la conciliación ("1309", "… REFERENCIA 084735001097 …"). "278.17" es un monto.
    const _refDeNota = (n) => { const t = String(n || ''), l = t.match(/REFERENCIA\s+(\d{4,})/i); return l ? l[1] : (t.split(' · ').map(x => x.trim()).find(x => /^\d{4,}$/.test(x)) || ''); };

    async function _cargarConc(forzar) {
        if (_concLista && !forzar) return false;
        const s = await _getDoc(_doc(_db, `${RUTA()}/cxc_auto_config`, 'conciliacion')), v = s.exists() ? s.data() : {};
        const idx = v.meses || {}, nr = v.nr || {}; let cambio = false;
        const bajar = (id) => _getDoc(_doc(_db, `${RUTA()}/cxc_auto_base`, id));
        await Promise.all([
            ...Object.keys(idx).filter(m => !(_concMeses[m] && _concInfo[m] && _concInfo[m].ms === idx[m].ms)).map(async m => { const d = await bajar(`conc_${m}`); _concMeses[m] = d.exists() ? JSON.parse(d.data().json) : []; cambio = true; }),
            ...Object.keys(nr).filter(m => !(_nrMeses[m] && _nrInfo[m] === nr[m])).map(async m => { const d = await bajar(`nr_${m}`); _nrMeses[m] = d.exists() ? (d.data().filas || {}) : {}; cambio = true; })
        ]);
        _concInfo = idx; _nrInfo = nr; _concLista = true; if (cambio) _cruceConc = _cruceVer = null;
        return cambio;
    }

    // Guarda los meses leídos. Un archivo parcial solo reemplaza desde su primer día.
    async function _guardarConc(porMes, por) {
        const indice = {}, ms = Date.now();
        for (const mes of Object.keys(porMes).sort()) {
            const { rows: nuevas, archivo } = porMes[mes], viejas = _concMeses[mes] || [];
            const desde = nuevas.map(r => _isoDeTexto(r.f)).sort()[0];
            const k = (r) => `${r.f}|${r.b}|${Number(r.bs).toFixed(2)}`, notas = {};
            viejas.forEach(r => { (notas[k(r)] = notas[k(r)] || []).push(r.n || ''); });      // el PDF no trae notas: se conservan
            const rows = [...viejas.filter(r => _isoDeTexto(r.f) < desde), ...nuevas.map(r => { const n = (notas[k(r)] || []).shift(); return r.n || !n ? r : { ...r, n }; })];
            await _setDoc(_doc(_db, `${RUTA()}/cxc_auto_base`, `conc_${mes}`), { mes, json: JSON.stringify(rows) });
            _concMeses[mes] = rows;
            indice[mes] = { ms, n: rows.length, archivo, por };
        }
        await _setDoc(_doc(_db, `${RUTA()}/cxc_auto_config`, 'conciliacion'), { meses: indice }, { merge: true });
        _concInfo = { ..._concInfo, ...indice }; _concLista = true; _concTodo = false; _cruceConc = _cruceVer = null;
        const ultimo = Object.keys(porMes).sort().pop(); if (ultimo) _fijarPeriodo('mes', `${ultimo}-01`);
    }

    async function _subirConc(files) {
        if (!_exigeRed()) return;
        await _cargarConc(true);
        const porMes = {}; let leidas = 0, malas = 0; const sin = [];
        for (const file of files) {
            _showModal('Leyendo archivo', `Leyendo la conciliación bancaria...<br><span class="text-xs text-gray-500">${_esc(file.name)}</span>`, null, '', null, false);
            const { filas, descartadas } = await _leerArchivoConciliacion(file);
            malas += descartadas; leidas += filas.length;
            if (!filas.length) { sin.push(file.name); continue; }
            const del = {};
            filas.forEach(r => { const m = _isoDeTexto(r.f).slice(0, 7); (del[m] = del[m] || []).push(r); });
            Object.keys(del).forEach(m => { if (!porMes[m] || del[m].length > porMes[m].rows.length) porMes[m] = { rows: del[m], archivo: file.name }; });
        }
        const meses = Object.keys(porMes).sort();
        if (!meses.length) { _showModal('Sin datos', 'No se encontraron transferencias. El archivo debe ser la conciliación bancaria (PDF o Excel) con FECHA, CLIENTE, BANCO, MONTO, TASA y DÓLAR.'); return; }
        const hasta = (rows) => (rows || []).map(r => _isoDeTexto(r.f)).sort().pop() || '';
        const viejo = meses.filter(m => _concMeses[m] && hasta(porMes[m].rows) < hasta(_concMeses[m]));
        const guardar = async () => {
            _showModal('Guardando', 'Guardando la conciliación...', null, '', null, false);
            try {
                await _guardarConc(porMes, _yo());
                _pintar();
                const n = _cruzarConc().filas.filter(_porAplicar).length;
                _showModal('Conciliación cargada', `<div class="text-left text-sm"><b>${leidas}</b> transferencias leídas (${meses.map(_nomMes).join(', ')}).${malas ? `<br><span class="text-red-600">${malas} línea(s) no se pudieron leer.</span>` : ''}${sin.length ? `<br><span class="text-red-600">Sin transferencias: ${sin.map(_esc).join(', ')}</span>` : ''}<br><br>Por aplicar a un cliente: <b>${n}</b></div>`);
            } catch (e) { console.error('CXC Automático: no se pudo guardar la conciliación.', e); _showModal('Error', `No se pudo guardar la conciliación: ${_esc(e.message || e)}`); }
        };
        if (viejo.length) _showModal('Archivo más viejo', `<div class="text-left text-sm">${viejo.map(m => `<b>${_nomMes(m)}</b>: el archivo llega hasta el ${_f(hasta(porMes[m].rows))} y ya hay datos hasta el <b>${_f(hasta(_concMeses[m]))}</b>.`).join('<br>')}<br><br>Si continúa se pierden las transferencias posteriores.</div>`, () => setTimeout(guardar, 50), 'Reemplazar de todas formas');
        else await guardar();
    }

    // Un mes de la conciliación del módulo CXC, con sus notas (solo lectura)
    async function _mesDelCxc(m) {
        const [d, n] = await Promise.all([_getDoc(_doc(_db, `${RUTA()}/cxc`, `conciliacion_${m}`)), _getDoc(_doc(_db, `${RUTA()}/conciliacion_notas`, m)).catch(() => null)]);
        const notas = n && n.exists() ? (n.data().notas || {}) : {};
        return d.exists() ? (d.data().rows || []).map((r, i) => notas[i] ? { ...r, n: notas[i] } : r) : [];
    }
    // Para el estado de cuenta: la conciliación de este módulo y, donde falte o esté más
    // vieja, la del CXC actual. Se queda en memoria: no se copia ni cambia nada.
    let _leyendoTodo = null;
    function _cargarConcTodo() {
        if (_concTodo) return Promise.resolve();
        if (!_leyendoTodo) _leyendoTodo = (async () => {
            await _cargarConc();
            const s = await _getDoc(_doc(_db, `${RUTA()}/cxc`, 'conciliacion_indice')), idx = s.exists() ? (s.data().meses || {}) : {}, extra = {}, marcas = {};
            await Promise.all(Object.keys(idx).map(async m => {
                const ms = _ms(idx[m].updatedAt); if (_concInfo[m] && _concInfo[m].ms >= ms) return;
                extra[m] = _concExtraMs[m] === ms ? _concExtra[m] : await _mesDelCxc(m); marcas[m] = ms;
            }));
            _concExtra = extra; _concExtraMs = marcas; _concTodo = true; _cruceVer = null;
        })().finally(() => { _leyendoTodo = null; });
        return _leyendoTodo;
    }
    const _cruceTodo = () => !Object.keys(_concExtra).length ? _cruzarConc() : (_cruceVer = _cruceVer || _hacerCruce({ ..._concMeses, ..._concExtra }));

    // Trae la que ya se cargó en el módulo CXC (solo la lee), para no subirla dos veces
    async function _traerConc() {
        if (!_exigeRed()) return;
        _showModal('Un momento', 'Copiando la conciliación del CXC actual...', null, '', null, false);
        await _cargarConc(true);
        const s = await _getDoc(_doc(_db, `${RUTA()}/cxc`, 'conciliacion_indice')), idx = s.exists() ? (s.data().meses || {}) : {};
        const meses = Object.keys(idx).filter(m => !_concInfo[m] || _ms(idx[m].updatedAt) > _concInfo[m].ms);
        if (!meses.length) { _showModal('Sin cambios', Object.keys(idx).length ? 'La conciliación de este módulo ya está igual o más nueva que la del CXC actual.' : 'El módulo CXC no tiene ninguna conciliación cargada.'); return; }
        const porMes = {};
        await Promise.all(meses.map(async m => { const rows = await _mesDelCxc(m); if (rows.length) porMes[m] = { rows, archivo: idx[m].archivo || 'CXC actual' }; }));
        await _guardarConc(porMes, _yo());
        _pintar();
        _showModal('Listo', `Se copió la conciliación de ${Object.keys(porMes).sort().map(_nomMes).join(', ')}. La del CXC actual no se modificó.`);
    }

    function _medioConc(r) {
        if (r.manual) return { tipo: 'T', moneda: 'Bs' };
        const b = _norm(r.b).toUpperCase(), efe = b === 'EFECTIVO' || b === 'E';
        const moneda = r.t <= 1.0001 ? '$' : ((_BANCOS_BS.has(b) || /^BANCO/.test(b) || efe) && r.t < 1.7 * (_tasaConc[r.f] || r.t) ? 'Bs' : 'otra moneda');
        return { tipo: efe ? 'E' : 'T', moneda };
    }
    let _tasaConc = {};

    // Compara la conciliación con las cuentas de la prueba (mismos criterios que cxc.js)
    // para saber cuáles transferencias ya están y cuáles faltan por aplicar.
    const _cruzarConc = () => (_cruceConc = _cruceConc || _hacerCruce(_concMeses));
    function _hacerCruce(meses) {
        const nDia = (iso) => Math.round(Date.parse(iso + 'T12:00:00Z') / 86400000);
        const filas = [], porClave = new Map();
        Object.keys(meses).sort().forEach(mes => {
            const veces = {};
            meses[mes].forEach(r => {
                const iso = _isoDeTexto(r.f); if (!iso) return;
                const k0 = `${r.f}|${r.b}|${Number(r.bs).toFixed(2)}`, n = veces[k0] = (veces[k0] || 0) + 1;
                const x = { ...r, key: `${k0}|${n}`, mes, iso, dia: nDia(iso), cent: Math.round(r.u * 100), noRep: _noRep(r), aplicado: 0, movs: [], est: 'libre' };
                if (r.t > 1 && _BANCOS_BS.has(r.b) && !_tasaConc[r.f]) _tasaConc[r.f] = r.t;
                filas.push(x); porClave.set(x.key, x);
            });
        });
        // No reportadas montadas a mano. Si después sube el archivo del banco y la trae,
        // es la misma: se usa la fila del archivo para no contarla dos veces.
        const tomadas = new Set();
        Object.keys(_nrMeses).sort().forEach(mes => Object.entries(_nrMeses[mes]).sort((a, b) => a[1].ms - b[1].ms).forEach(([id, r]) => {
            if (r.borrada) return;
            const igual = filas.find(x => !x.manual && !tomadas.has(x) && Math.abs(x.bs - r.bs) < 0.01 && Math.abs(_difDias(x.iso, r.iso)) <= 1);
            if (igual) { tomadas.add(igual); porClave.set(`nr|${id}`, igual); if (!igual.n) igual.n = [r.ref, r.nota].filter(Boolean).join(' · '); return; }
            const x = { f: _f(r.iso), c: '', b: r.b, bs: r.bs, t: r.t, u: r2(r.bs / r.t), n: [r.ref, r.nota].filter(Boolean).join(' · '), manual: id, ref: r.ref, nota: r.nota, por: r.por, ms: r.ms, key: `nr|${id}`, mes: r.iso.slice(0, 7), iso: r.iso, dia: nDia(r.iso), noRep: true, aplicado: 0, movs: [], est: 'libre' };
            x.cent = Math.round(x.u * 100); filas.push(x); porClave.set(x.key, x);
        }));
        const huerfanos = [], enBanco = new Set(), mapa = new Map();     // mapa: movimiento → { modo, items }
        _todosMovs().forEach(m => {
            if (!m.conc) return;
            const x = porClave.get(m.conc);
            if (x && m.ref) x[m.est === 'ok' ? 'refMov' : 'refAnul'] = m.ref;     // referencia escrita al aplicarla
            if (m.est !== 'ok') return;
            if (!x) { if (filas.length) huerfanos.push(m); return; }
            x.aplicado = r2(x.aplicado + (m.concU || -m.monto)); x.movs.push(m); mapa.set(m.id, { modo: 'exacto', items: [x] });
            x.est = x.u - x.aplicado > 0.02 ? 'parcial' : 'aplicada';
        });
        const libres = new Set(filas.filter(x => x.est === 'libre')), maxDia = filas.reduce((m, x) => Math.max(m, x.dia), 0);
        const porCent = new Map(), porDia = new Map(), meter = (m, k, x) => { if (!m.has(k)) m.set(k, []); m.get(k).push(x); };
        libres.forEach(x => { meter(porCent, x.cent, x); meter(porDia, x.dia, x); });
        const deMonto = (u, h) => { const c = Math.round(u * 100), o = []; for (let k = c - h; k <= c + h; k++) (porCent.get(k) || []).forEach(x => { if (libres.has(x)) o.push(x); }); return o; };
        const deDias = (d, h) => { const o = []; for (let k = d - h; k <= d + h; k++) (porDia.get(k) || []).forEach(x => { if (libres.has(x)) o.push(x); }); return o; };
        let pend = [];
        _cuentas.forEach(c => {
            let pal = null;
            const ver = (t, d, a, mov, tx) => {
                if ((t !== 'T' && t !== 'E') || !d || !a || !(meses[d.slice(0, 7)] || _nrMeses[d.slice(0, 7)])) return;
                const dia = nDia(d); if (dia > maxDia) return;
                pal = pal || [_palabrasNombre(c.nombre), _palabrasNombre(c.persona)];
                pend.push({ c, d, dia, u: Math.abs(a), pal, mov, tx });
            };
            if (c.base) c.base.x.forEach(t => ver(t.t, t.d, t.a, null, t));
            c.movs.forEach(m => { if (!m.conc) ver(m.tipo, m.fecha, m.monto, m); });
        });
        const nombre = (x, f) => !x.noRep && _similitudNombre(x.c, f.pal) >= 0.5;
        const cerca = (f) => (a, b) => Math.abs(a.dia - f.dia) - Math.abs(b.dia - f.dia);
        const paso = (fn, est, modo) => { pend = pend.filter(f => { const l = fn(f); if (!l || !l.length) return true; mapa.set(f.tx || f.mov.id, { modo: modo || 'exacto', items: l }); if (f.mov && !est) enBanco.add(f.mov.id); l.forEach(x => { libres.delete(x); x.est = est || 'cuadra'; x.conMov = f.mov; x.con = { k: f.c.k, nombre: f.c.nombre, fecha: f.d }; }); return false; }); };
        // Lo montado aquí trae los bolívares exactos: con eso basta, aunque el nombre no coincida
        paso(f => f.mov && f.mov.moneda !== '$' && f.mov.montoOrig ? deDias(f.dia, 3).filter(x => Math.abs(x.bs - f.mov.montoOrig) < 0.01).sort(cerca(f)).slice(0, 1) : null);
        paso(f => deMonto(f.u, 1).filter(x => x.dia === f.dia && nombre(x, f)).slice(0, 1));
        paso(f => deMonto(f.u, 1).filter(x => Math.abs(x.dia - f.dia) <= 3 && nombre(x, f)).sort(cerca(f)).slice(0, 1), '', 'fecha');
        paso(f => {          // varias transferencias que suman un solo abono
            const c = deDias(f.dia, 3).filter(x => nombre(x, f)).sort(cerca(f)).slice(0, 10); let mejor = null;
            for (let m = 1; m < (1 << c.length); m++) {
                const s = c.filter((_, k) => m & (1 << k)); if (s.length < 2 || s.length > 4) continue;
                if (Math.abs(s.reduce((t, x) => t + x.u, 0) - f.u) <= 0.011 * s.length && (!mejor || s.length < mejor.length)) mejor = s;
            }
            return mejor;
        }, '', 'suma');
        const rep = {}; pend.forEach(f => { const k = f.dia + '|' + Math.round(f.u * 100); rep[k] = (rep[k] || 0) + 1; });
        paso(f => { const c = deMonto(f.u, 1).filter(x => x.dia === f.dia), k = Math.round(f.u * 100); return c.length === 1 && (rep[`${f.dia}|${k}`] || 0) + (rep[`${f.dia}|${k - 1}`] || 0) + (rep[`${f.dia}|${k + 1}`] || 0) === 1 ? c : null; }, 'posible', 'sin_nombre');
        paso(f => deMonto(f.u, 1).filter(x => Math.abs(x.dia - f.dia) <= 10 && nombre(x, f)).sort(cerca(f)).slice(0, 1), '', 'fecha');
        paso(f => deDias(f.dia, 1).filter(x => Math.abs(x.u - f.u) <= 0.05 && nombre(x, f)).slice(0, 1), '', 'centavos');
        return { mapa, filas, porClave, huerfanos, enBanco, hasta: maxDia ? new Date(maxDia * 86400000).toISOString().slice(0, 10) : '' };
    }
    const _resta = (x) => r2(x.u - x.aplicado);
    // Lo que pide acción: las no reportadas sin dueño y las que ya traen nombre pero no están en ninguna cuenta
    const _porAplicar = (x) => (x.est === 'libre' || x.est === 'parcial') && x.u > 0.02 && (x.noRep || x.est === 'parcial' || (_est && x.iso > _masDias(_est.fechaBase, -4)));

    // Referencia de una transferencia: la guardada con ella o la que se escribió al aplicarla
    const _refConc = (x) => x.ref || _refDeNota(x.n) || x.refMov || '';

    // Clientes a los que puede pertenecer una transferencia
    function _sugerencias(x) {
        const l = new Map(), poner = (c, p, por) => { if (!l.has(c.k) || l.get(c.k).p < p) l.set(c.k, { c, p, por }); };
        if (!x.noRep) {
            const n = _norm(x.c);
            _todosMovs().forEach(m => { if (m.concC && m.est === 'ok' && _norm(m.concC) === n && _cuentas.has(m.clave)) poner(_cuentas.get(m.clave), 300, 'Así se aplicó antes'); });
            _cuentas.forEach(c => {
                const s = _similitudNombre(x.c, [_palabrasNombre(c.nombre), _palabrasNombre(c.persona)]), q = _puntaje(x.c, c.nombre);
                const igual = Math.abs(c.saldo - x.u) <= 0.05 ? 20 : 0;
                if (s >= 0.5 || q >= 42) poner(c, 100 * s + q + igual + (c.saldo > 0.05 ? 5 : 0), 'Nombre parecido');
            });
        } else _cuentas.forEach(c => {
            if (Math.abs(c.saldo - x.u) <= 0.05) poner(c, 50, 'Debe ese mismo monto');
            else if (c.saldo > 0.05 && ((c.base ? c.base.x.slice(-8) : []).some(t => t.t === 'F' && Math.abs(t.a - x.u) <= 0.02) || c.movs.some(m => m.tipo === 'F' && Math.abs(m.monto - x.u) <= 0.02))) poner(c, 40, 'Tiene una factura por ese monto');
        });
        return [...l.values()].sort((a, b) => b.p - a.p).slice(0, 4);
    }

    // ─────────── Libro de transferencias ───────────
    // Todo lo recibido, sin repetir: lo del archivo del banco, las no reportadas montadas a
    // mano y las transferencias que se montaron directo a un cliente en Pagos.
    function _libro() {
        const z = _cruzarConc(), l = [];
        z.filas.forEach(x => {
            const base = { x, iso: x.iso, banco: x.b, bs: x.bs, tasa: x.t, usd: x.u, moneda: _medioConc(x).moneda, ref: _refConc(x), nota: x.manual ? x.nota : (x.n || ''), por: x.por || '', ms: x.ms || 0, noRep: x.noRep, cliente: x.noRep ? '' : x.c, estado: x.noRep ? 'No reportada' : 'Con nombre, sin montar al cliente' };
            if (x.movs.length) {
                let bs = x.bs, u = x.u;            // repartida entre varios: una línea por cada uno
                x.movs.forEach(m => {
                    const parte = x.movs.length > 1 || x.est === 'parcial', b = parte ? m.montoOrig : x.bs, v = m.concU || -m.monto;
                    bs = r2(bs - b); u = r2(u - v);
                    l.push({ ...base, bs: b, usd: parte ? v : x.u, noRep: false, cliente: m.cliente, k: m.clave, estado: x.noRep ? 'No reportada, aplicada al cliente' : 'Montada al cliente', ref: base.ref || m.ref || '', nota: [base.nota, m.nota].filter(Boolean).join(' · '), por: m.por, ms: m.ms });
                });
                if (x.est === 'parcial') l.push({ ...base, bs, usd: u, estado: x.noRep ? 'No reportada (resto)' : 'Resto sin montar' });
            } else if (x.est === 'cuadra') l.push({ ...base, noRep: false, cliente: x.con.nombre, k: x.con.k, estado: x.conMov ? 'Montada al cliente' : 'Ya estaba en el CXC', por: x.conMov ? x.conMov.por : base.por, ms: x.conMov ? x.conMov.ms : base.ms, ref: base.ref || (x.conMov && x.conMov.ref) || '' });
            else if (x.est === 'posible') l.push({ ...base, estado: `${base.estado} (posible: ${x.con.nombre})` });
            else l.push(base);
        });
        const sueltas = new Set(z.huerfanos.map(m => m.id));
        _todosMovs().forEach(m => {
            if (m.org !== 'pago' || m.est !== 'ok' || m.medio !== 'transferencia' || z.enBanco.has(m.id) || (m.conc && z.filas.length && !sueltas.has(m.id))) return;
            l.push({ iso: m.fecha, banco: String(m.banco || '').toUpperCase(), bs: m.montoOrig, tasa: m.tasa, usd: -m.monto, moneda: m.moneda, ref: m.ref || '', nota: m.nota || '', por: m.por, ms: m.ms, noRep: false, cliente: m.cliente, k: m.clave, estado: 'Montada al cliente' });
        });
        return l.sort((a, b) => a.iso.localeCompare(b.iso) || (a.ms || 0) - (b.ms || 0));
    }

    // ─────────── Período: día, semana, mes o lapso ───────────
    const _per = { modo: 'mes', d: '', h: '', ancla: '', vista: '', abierto: false };
    function _fijarPeriodo(modo, iso) {
        _per.modo = modo; _per.ancla = ''; _per.vista = iso.slice(0, 7);
        const [a, m] = iso.split('-').map(Number), ds = (new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7;
        if (modo === 'semana') { _per.d = _masDias(iso, -ds); _per.h = _masDias(_per.d, 6); }
        else if (modo === 'mes') { _per.d = `${iso.slice(0, 7)}-01`; _per.h = new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10); }
        else if (modo === 'todo') { _per.d = ''; _per.h = ''; }
        else { _per.d = iso; _per.h = iso; }
    }
    function _tocarDia(iso) {
        if (_per.modo !== 'lapso') { const v = _per.vista; _fijarPeriodo(_per.modo, iso); _per.vista = v; return; }
        // Lapso: el primer toque marca el inicio y el segundo el final
        if (!_per.ancla) { _per.ancla = _per.d = _per.h = iso; }
        else { [_per.d, _per.h] = [_per.ancla, iso].sort(); _per.ancla = ''; }
    }
    const _enPeriodo = (x) => _per.modo === 'todo' || (x.iso >= _per.d && x.iso <= _per.h);
    const _txtPeriodo = () => _per.modo === 'todo' ? 'Todo lo registrado' : (_per.modo === 'mes' ? _nomMes(_per.d.slice(0, 7)).replace(/^./, c => c.toUpperCase()) : (_per.d === _per.h ? `${_nomDia(_per.d)} ${_f(_per.d)}`.replace(/^./, c => c.toUpperCase()) : `Del ${_f(_per.d)} al ${_f(_per.h)}`));
    function _calPeriodo(libro) {
        const [a, m] = _per.vista.split('-').map(Number), n = new Date(Date.UTC(a, m, 0)).getUTCDate(), hueco = (new Date(Date.UTC(a, m - 1, 1)).getUTCDay() + 6) % 7;
        const cuenta = {}, nr = {}; libro.forEach(x => { if (x.iso.startsWith(_per.vista)) { cuenta[x.iso] = (cuenta[x.iso] || 0) + 1; if (x.noRep) nr[x.iso] = 1; } });
        const mueve = (k) => new Date(Date.UTC(a, m - 1 + k, 1)).toISOString().slice(0, 7);
        return `<div class="mt-3 pt-3 border-t border-gray-100">
            <div class="flex justify-between items-center mb-2">${_btn('perMes', '‹', { m: mueve(-1) }, BL)}<p class="font-bold text-sm text-[#16305C] capitalize">${_nomMes(_per.vista)}</p>${_btn('perMes', '›', { m: mueve(1) }, BL)}</div>
            <div class="grid grid-cols-7 gap-1 text-center">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(x => `<span class="text-[10px] font-bold text-gray-500">${x}</span>`).join('')}${'<span></span>'.repeat(hueco)}${Array.from({ length: n }, (_, i) => {
        const d = `${_per.vista}-${String(i + 1).padStart(2, '0')}`, si = _enPeriodo({ iso: d });
        return `<button data-a="perDia" data-d="${d}" class="rounded-lg py-1.5 leading-tight ${si ? 'text-white' : (cuenta[d] ? 'bg-gray-100 text-gray-800' : 'text-gray-400')} ${d === _hoy() ? 'ring-2 ring-[#3A6FA8]' : ''}" ${si ? `style="background:${AZUL}"` : ''}><span class="block text-sm font-bold">${i + 1}</span><span class="block text-[9px]">${cuenta[d] || '&nbsp;'}${nr[d] ? ' <b class="text-amber-500">●</b>' : ''}</span></button>`;
    }).join('')}</div>
            <p class="text-[11px] text-gray-500 mt-2">${_per.modo === 'lapso' ? (_per.ancla ? `Desde el <b>${_f(_per.ancla)}</b>. Toque ahora el último día.` : 'Toque el primer día y luego el último.') : (_per.modo === 'mes' ? 'Use las flechas para cambiar de mes.' : `Toque ${_per.modo === 'semana' ? 'cualquier día de la semana' : 'el día'} que quiere ver.`)} <b class="text-amber-500">●</b> tiene no reportadas.</p></div>`;
    }

    // ─────────── Pantalla de la conciliación ───────────
    function _vistaConc() {
        if (!_concLista) return '<p class="text-center text-gray-500 py-16 text-sm">Leyendo la conciliación...</p>';
        if (!_per.d && _per.modo !== 'todo') _fijarPeriodo('mes', _hoy());
        const ult = Object.values(_concInfo).sort((a, b) => b.ms - a.ms)[0], op = (v, t, s) => `<option value="${v}" ${v === s ? 'selected' : ''}>${t}</option>`;
        const libro = _libro(), l = libro.filter(_enPeriodo), nr = l.filter(x => x.noRep), con = l.filter(x => !x.noRep), suma = (q) => _usd(q.reduce((s, x) => s + x.usd, 0));
        const dato = (t, q, cl) => `<div class="rounded-lg p-2 ${cl}"><p class="text-[10px] text-gray-600">${t}</p><p class="font-extrabold text-sm">${suma(q)}</p><p class="text-[11px] text-gray-600">${q.length} transf.</p></div>`;
        return `${_btn('nrNueva', '+ Montar transferencia no reportada', {}, 'w-full bg-[#16305C] text-white !py-3 !text-sm')}
            ${_tarj(`<div class="flex justify-between items-end gap-2"><label class="flex-1 min-w-0 text-[10px] font-bold uppercase tracking-wider text-gray-500">Período<select id="caPerModo" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-sm font-normal normal-case tracking-normal text-gray-800 bg-white">${[['dia', 'Un día'], ['semana', 'Una semana'], ['mes', 'Un mes'], ['lapso', 'Lapso de tiempo'], ['todo', 'Todo']].map(([v, t]) => op(v, t, _per.modo)).join('')}</select></label>${_per.modo === 'todo' ? '' : _btn('perCal', _per.abierto ? 'Cerrar calendario' : 'Calendario', {}, BL + ' shrink-0 !py-2.5')}</div>
                <p class="text-sm font-bold text-[#16305C] mt-2">${_txtPeriodo()}</p>
                ${_per.abierto && _per.modo !== 'todo' ? _calPeriodo(libro) : ''}
                <div class="grid grid-cols-3 gap-2 text-center mt-3">${dato('TOTAL', l, 'bg-gray-50')}${dato('CON CLIENTE', con, 'bg-green-50')}${dato('NO REPORTADAS', nr, 'bg-amber-50')}</div>
                <div class="mt-3">${_btn('concExcel', `Descargar Excel · ${_txtPeriodo()}`, {}, 'w-full border border-green-700 text-green-800 bg-white !py-2.5')}</div>`)}
            <div class="grid grid-cols-2 gap-2">
                <select id="caConcFiltro" class="border border-gray-300 rounded-lg p-2 text-sm bg-white">${[['todas', 'Todas'], ['norep', 'No reportadas'], ['cliente', 'Con cliente'], ['aplicar', 'Sin montar al cliente']].map(([v, t]) => op(v, t, _concFiltro)).join('')}</select>
                <input id="caConcBuscar" type="search" value="${_esc(_concBusca)}" placeholder="Buscar..." autocomplete="off" class="border border-gray-300 rounded-lg px-3 py-2 text-base outline-none focus:border-[#16305C]">
            </div>
            <div id="caConcLista" class="space-y-2">${_filasConc(l)}</div>
            ${_tarj(`${_tit('Archivo del banco (opcional)', ult ? `Última carga: ${_f(_isoVE(ult.ms))}, ${_hora(ult.ms)} · ${_esc(ult.por || '')} · ${_esc(ult.archivo || '')}` : 'Si ya lleva la conciliación en PDF o Excel, puede subirla: se une con lo montado aquí sin repetir')}
                <div class="flex flex-wrap gap-2 mt-3"><label class="px-3 py-2 rounded-lg text-xs font-bold cursor-pointer ${BL}">Subir conciliación<input id="caConcArchivo" type="file" accept=".pdf,.xlsx,.xls" multiple class="hidden"></label>${_btn('traerConc', 'Copiar la del CXC actual', {}, BL)}</div>`)}`;
    }
    function _filasConc(dadas) {
        const z = _cruzarConc(), q = _norm(_concBusca), qn = _digitos(_concBusca), activa = _est && _est.run;
        const l = (dadas || _libro().filter(_enPeriodo)).filter(y => (_concFiltro === 'todas' || (_concFiltro === 'norep' ? y.noRep : (_concFiltro === 'cliente' ? !y.noRep : y.x && _porAplicar(y.x) && !y.k)))
            && (!q || _norm(`${y.cliente} ${y.banco} ${y.ref} ${y.nota} ${y.noRep ? 'no reportada' : ''}`).includes(q) || (qn.length >= 2 && (_digitos(Number(y.bs).toFixed(2)).startsWith(qn) || _digitos(y.usd.toFixed(2)).startsWith(qn))))).reverse();
        return `${z.huerfanos.length ? _tarj(`<p class="text-xs text-amber-800"><b>${z.huerfanos.length} pago(s) aplicado(s)</b> ya no aparecen igual en la conciliación cargada: ${z.huerfanos.slice(0, 5).map(m => `${_esc(m.cliente)} ${_f(m.fecha)} ${_usd(-m.monto)}`).join(' · ')}. Revise si se corrigió el monto o la fecha.</p>`, '!bg-amber-50 !border-amber-300') : ''}
            <p class="text-[11px] text-gray-500">${l.length} transferencia(s) · ${_usd(l.reduce((s, y) => s + y.usd, 0))}</p>${l.slice(0, 100).map(y => {
        const x = y.x, puede = x && activa && !y.k && x.u > 0.02;
        return `<div class="border rounded-lg p-3 ${y.noRep ? 'bg-amber-50 border-amber-300' : 'bg-white border-gray-200'}">
                <div class="flex justify-between gap-2"><p class="text-sm font-bold ${y.noRep ? 'text-amber-800' : 'text-gray-800'} min-w-0 break-words">${y.noRep ? 'NO REPORTADA' : (y.k ? `<button data-a="cuenta" data-k="${_esc(y.k)}" class="text-left underline decoration-dotted">${_esc(y.cliente)}</button>` : _esc(y.cliente))}</p><p class="text-sm font-bold shrink-0">${_usd(y.usd)}</p></div>
                <p class="text-[11px] text-gray-600">${_f(y.iso)} · ${_esc(y.banco || 'sin banco')} · ${y.moneda === '$' ? 'dólares' : `${y.moneda} ${_bs(y.bs)} a ${_tasaTxt(y.tasa)}`}${y.ref ? ` · Ref. ${_esc(y.ref)}` : ''}</p>
                ${y.nota && y.nota !== y.ref ? `<p class="text-[11px] text-gray-500 italic break-words">${_esc(y.nota)}</p>` : ''}
                <p class="text-[11px] ${y.k ? 'text-green-700' : 'text-amber-700'}">${y.k ? '✓ ' : ''}${_esc(y.estado)}${y.por ? ` · <span class="text-gray-500">${_esc(y.por)}, ${_f(_isoVE(y.ms))} ${_hora(y.ms)}</span>` : ''}</p>
                ${puede || (x && x.manual && !x.movs.length) ? `<div class="flex flex-wrap gap-2 mt-2">${puede ? _btn('concAplicar', 'Aplicar a un cliente', { key: x.key }) : ''}${x.manual && !x.movs.length && !y.k ? _btn('nrEditar', 'Editar', { id: x.manual }, BL) + _btn('nrBorrar', 'Eliminar', { id: x.manual }, RJ) : ''}</div>` : ''}</div>`;
    }).join('') || _tarj('<p class="text-sm text-gray-600 text-center">No hay transferencias en este período con ese filtro.</p>')}${l.length > 100 ? '<p class="text-center text-xs text-gray-500 py-2">Se muestran las 100 más recientes. Use el buscador o un período más corto; el Excel las trae todas.</p>' : ''}`;
    }

    // ─────────── Montar una no reportada ───────────
    const _formNR = { fecha: '', banco: 'MERCANTIL' };
    const _nrDe = (id) => Object.keys(_nrMeses).filter(m => _nrMeses[m][id]).map(m => ({ ..._nrMeses[m][id], mes: m })).sort((a, b) => (a.borrada ? 1 : 0) - (b.borrada ? 1 : 0))[0] || null;
    function _panelNR(id) {
        const r = id ? _nrDe(id) : null, num = (n) => n ? String(n).replace('.', ',') : '';
        _panel(id ? 'Editar no reportada' : 'Transferencia no reportada', 'Dinero que llegó al banco y no se sabe de quién es', `
            <div class="space-y-3">
                <div class="grid grid-cols-2 gap-2">${_campo('caNrFecha', 'Fecha', `value="${r ? r.iso : (_formNR.fecha || _hoy())}" max="${_hoy()}"`, 'date')}${_selBanco('caNrBanco', r ? r.b : _formNR.banco, !!r)}</div>
                <div class="grid grid-cols-2 gap-2">${_campo('caNrMonto', 'Monto en bolívares', `inputmode="decimal" autocomplete="off" placeholder="0,00" value="${r ? num(r.bs) : ''}"`)}${_campo('caNrTasa', 'Tasa BCV', `inputmode="decimal" autocomplete="off" value="${r ? num(r.t) : ''}"`)}</div>
                ${_campo('caNrRef', 'Referencia', `autocomplete="off" value="${_esc(r ? r.ref : '')}"`)}
                ${_campo('caNrNota', 'Nota (opcional)', `maxlength="300" autocomplete="off" placeholder="Teléfono, quién transfirió, concepto..." value="${_esc(r ? r.nota : '')}"`)}
                <div id="caNrCalculo"></div>
                ${_btn('nrGuardar', id ? 'Guardar cambios' : 'Guardar', { id: id || '' }, 'w-full bg-[#16305C] text-white !py-3 !text-sm')}</div>`);
        if (r) _calcularNR(); else _tasaNR();
    }
    async function _tasaNR() {
        const iso = _val('caNrFecha'), t = await _tasaDe(iso), el = document.getElementById('caNrTasa');
        if (el && _val('caNrFecha') === iso) { el.value = t ? String(t).replace('.', ',') : ''; el.placeholder = t ? '' : 'Sin tasa ese día'; }
        _calcularNR();
    }
    const _datosNR = () => ({ iso: _val('caNrFecha'), b: _val('caNrBanco').toUpperCase(), bs: r2(_num(_val('caNrMonto'))), t: _num(_val('caNrTasa')), ref: _val('caNrRef'), nota: _val('caNrNota') });
    // ¿Ya está en la conciliación, a nombre de un cliente o como no reportada?
    function _revisarNR(d, id) {
        const graves = [];
        _libro().forEach(y => {
            if (y.x && id && y.x.manual === id) return;
            const dias = d.iso ? Math.abs(_difDias(y.iso, d.iso)) : 99, r = d.ref && y.ref && _mismaRef(d.ref, y.ref, dias), m = d.bs > 0 && y.moneda !== '$' && Math.abs(y.bs - d.bs) < 0.01 && dias <= 3;
            if (r || m) graves.push(`${r ? 'Misma referencia' : 'Mismo monto en bolívares'}: ${y.noRep ? 'no reportada' : y.cliente}, ${_f(y.iso)}, Bs ${_bs(y.bs)}${y.banco ? ', ' + y.banco : ''}${y.ref ? ', ref. ' + y.ref : ''}${y.por ? ` (montada por ${y.por})` : ''}`);
        });
        return { graves: [...new Set(graves)], leves: [], info: '' };
    }
    function _calcularNR() {
        const c = document.getElementById('caNrCalculo'); if (!c) return;
        const d = _datosNR(), id = document.querySelector('#caPanel [data-a=nrGuardar]')?.dataset.id;
        c.innerHTML = `<p class="text-sm bg-gray-50 rounded-lg p-2.5">${d.bs > 0 && d.t > 0 ? `Bs ${_bs(d.bs)} ÷ ${_tasaTxt(d.t)} = <b>${_usd(d.bs / d.t)}</b>` : `<span class="text-xs text-gray-500">${d.bs > 0 ? 'Falta la tasa.' : 'Indique el monto.'}</span>`}</p>${_avisosHTML(_revisarNR(d, id))}`;
    }
    async function _grabarNR(mes, id, datos) {
        const ms = Date.now(), limpio = _limpio(datos);
        await _setDoc(_doc(_db, `${RUTA()}/cxc_auto_base`, `nr_${mes}`), { mes, filas: { [id]: limpio } }, { merge: true });
        await _setDoc(_doc(_db, `${RUTA()}/cxc_auto_config`, 'conciliacion'), { nr: { [mes]: ms } }, { merge: true });
        // No se anota la marca nueva como propia: la próxima lectura trae también lo de otros
        _nrMeses[mes] = { ...(_nrMeses[mes] || {}), [id]: { ...((_nrMeses[mes] || {})[id] || {}), ...limpio } };
        _cruceConc = _cruceVer = null;
    }
    async function _guardarNR(id) {
        const d = _datosNR();
        if (!d.iso || d.iso > _hoy()) { _showModal('Fecha no válida', 'La fecha de la transferencia no puede ser futura.'); return; }
        if (!(d.bs > 0)) { _showModal('Falta el monto', 'Indique el monto en bolívares.'); return; }
        if (!(d.t > 0)) { _showModal('Falta la tasa', 'Indique la tasa BCV de ese día.'); return; }
        if (!d.b) { _showModal('Falta el banco', 'Indique a qué banco llegó.'); return; }
        if (!_exigeRed()) return;
        if (_est && _est.run) await _cargarDias();
        await _cargarConc(true);           // por si otro administrador ya la montó
        const rev = _revisarNR(d, id), viejo = id ? _nrDe(id) : null, nid = id || _id('t'), mes = d.iso.slice(0, 7);
        if (viejo) { const x = _cruzarConc().porClave.get(`nr|${id}`); if (viejo.borrada || (x && x.movs.length)) { _cerrarPanel(); _pintar(); _showModal('No se puede editar', viejo.borrada ? 'Otro administrador eliminó esta transferencia.' : 'Esta transferencia ya se aplicó a un cliente.'); return; } }
        await _confirmarPago(rev, async () => {
            await _grabarNR(mes, nid, { ...d, borrada: false, ms: viejo ? viejo.ms : Date.now(), por: viejo ? viejo.por : _yo(), ...(viejo ? { editada: Date.now(), editPor: _yo() } : {}) });
            if (viejo && viejo.mes !== mes) await _grabarNR(viejo.mes, nid, { borrada: true });
            _formNR.fecha = d.iso; _formNR.banco = d.b;
            if (_per.modo !== 'todo' && !_enPeriodo(d)) _fijarPeriodo('mes', d.iso);
            _cerrarPanel(); _pintar();
        }, 'transferencia');
    }
    function _borrarNR(id) {
        const r = _nrDe(id); if (!r) return;
        _siYNo('Eliminar no reportada', `¿Eliminar la transferencia del <b>${_f(r.iso)}</b> por <b>Bs ${_bs(r.bs)}</b>? Dejará de salir en la conciliación.`, async () => {
            await _cargarConc(true); if (_est && _est.run) await _cargarDias();
            const x = _cruzarConc().porClave.get(`nr|${id}`);
            if (x && x.movs.length) { setTimeout(() => _showModal('No se puede eliminar', 'Esta transferencia ya se aplicó a un cliente. Anule primero ese pago.'), 100); _pintar(); return; }
            await _grabarNR(r.mes, id, { borrada: true, borradaPor: _yo(), borradaMs: Date.now() }); _pintar();
        }, 'Sí, eliminar');
    }

    function _panelConc() {
        const x = _cruzarConc().porClave.get(_concSel.key); if (!x) return;
        const c = _concSel.k && _cuentas.get(_concSel.k), m = _medioConc(x), dato = (a, b) => b ? `<div class="flex justify-between gap-3 py-1 border-b border-gray-100 text-sm"><span class="text-gray-500">${a}</span><span class="font-semibold text-right break-words min-w-0">${b}</span></div>` : '';
        const fila = (y, por) => `<button data-a="concCliente" data-k="${_esc(y.k)}" class="w-full flex justify-between gap-2 text-left border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white"><span class="min-w-0"><span class="block truncate font-semibold">${_esc(y.nombre)}</span><span class="block text-[11px] text-gray-500">${por}</span></span><b class="shrink-0 ${_color(y.saldo)}">${_usd(y.saldo)}</b></button>`;
        const sug = c ? [] : _sugerencias(x);
        _panel('Aplicar transferencia', x.noRep ? 'No reportada' : x.c, `
            <div class="mb-3">${dato('Fecha', _f(x.iso))}${dato('Banco', _esc(x.b))}${dato('Monto', m.moneda === '$' ? _usd(x.bs) : `${m.moneda} ${_bs(x.bs)}`)}${m.moneda === '$' ? '' : dato('Tasa', _tasaTxt(x.t))}${dato('En dólares', _usd(x.u))}${dato('Referencia', _esc(_refConc(x)))}${x.aplicado ? dato('Por aplicar', _usd(_resta(x))) : ''}${dato('Nota', _esc(x.n && x.n !== _refConc(x) ? x.n : ''))}</div>
            ${x.est === 'posible' ? `<p class="text-xs text-amber-800 bg-amber-50 border border-amber-300 rounded-lg p-2.5 mb-3">Revise antes: <b>${_esc(x.con.nombre)}</b> ya tiene un abono del ${_f(x.con.fecha)} por este mismo monto. Puede ser esta misma transferencia.</p>` : ''}
            ${c ? `<div class="flex justify-between items-center gap-2 border border-blue-300 bg-blue-50 rounded-lg px-3 py-2"><div class="min-w-0"><p class="text-sm font-bold truncate">${_esc(c.nombre)}</p><p class="text-[11px] text-gray-600">Debe <b>${_usd(c.saldo)}</b></p></div><button data-a="concCliente" data-k="" class="text-xs font-bold text-[#16305C] underline shrink-0">Cambiar</button></div>
                ${m.tipo === 'T' && !_refConc(x) ? `<div class="mt-3">${_campo('caConcRef', 'Número de referencia', `inputmode="numeric" autocomplete="off" placeholder="Completo o los últimos 4 números" value="${_esc(_concSel.ref === undefined ? (x.refAnul || '') : _concSel.ref)}"`)}</div>` : ''}
                <div class="grid grid-cols-2 gap-2 mt-3">${_campo('caConcMonto', 'Monto a aplicar ($)', `inputmode="decimal" autocomplete="off" value="${String(_resta(x)).replace('.', ',')}"`)}${_campo('caConcNota', 'Nota (opcional)', 'maxlength="200" autocomplete="off"')}</div>
                <div id="caConcCalculo" class="mt-3"></div>
                <div class="mt-3">${_btn('concGuardar', 'Aplicar al cliente', {}, 'w-full bg-[#16305C] text-white !py-3 !text-sm')}</div>`
        : `${sug.length ? `${_tit('Posibles clientes')}<div class="space-y-1 mt-1 mb-3">${sug.map(s => fila(s.c, s.por)).join('')}</div>` : ''}
                <label class="block text-xs font-bold text-gray-700">Buscar cliente<input id="caConcCliente" type="search" autocomplete="off" placeholder="Escriba el nombre" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal outline-none focus:border-[#16305C]"></label><div id="caConcOpc" class="space-y-1 mt-1"></div>`}`);
        if (c) _calcularConc();
    }
    function _datosConc() {
        const x = _cruzarConc().porClave.get(_concSel.key), c = _cuentas.get(_concSel.k), usd = r2(_num(_val('caConcMonto'))), m = _medioConc(x);
        const todo = Math.abs(usd - x.u) <= 0.005;
        return { x, c, usd, p: { k: c.k, tipo: m.tipo, usd, moneda: m.moneda, orig: todo ? x.bs : r2(x.bs * usd / x.u), fecha: x.iso, ref: _refConc(x) || _val('caConcRef'), conc: x.key } };
    }
    function _calcularConc() {
        const d = document.getElementById('caConcCalculo'); if (!d) return;
        const { x, c, usd, p } = _datosConc();
        if (!(usd > 0)) { d.innerHTML = '<p class="text-xs text-gray-500">Indique el monto.</p>'; return; }
        if (usd > _resta(x) + 0.005) { d.innerHTML = `<p class="text-xs text-red-600 font-bold">No puede pasar de ${_usd(_resta(x))}.</p>`; return; }
        const q = r2(c.saldo - usd);
        d.innerHTML = `<p class="text-xs text-gray-600 bg-gray-50 rounded-lg p-2.5">Deuda: ${_usd(c.saldo)} → <b class="${_color(q)}">${_usd(q)}</b>${q < -0.009 ? ' (saldo a favor)' : ''}</p>${_avisosHTML(_revisarPago(p))}`;
    }
    async function _guardarConcAplicada(sinRef) {
        const { x, c, usd } = _datosConc();
        if (!(usd > 0) || usd > _resta(x) + 0.005) { _showModal('Monto no válido', `Indique un monto entre $0.01 y ${_usd(_resta(x))}.`); return; }
        if (!_exigeRed()) return;
        // Sin referencia guardada se pide aquí; si de verdad no se tiene, hay que confirmarlo
        const pide = document.getElementById('caConcRef');
        if (pide && !sinRef) {
            if (!pide.value.trim()) { _showModal('Falta la referencia', 'Escriba el número de referencia de la transferencia. Si no lo tiene, puede aplicarla sin referencia.', () => setTimeout(() => _guardarConcAplicada(true).catch(e => { console.error('CXC Automático:', e); _showModal('Error', 'No se pudo guardar. Intente de nuevo.'); }), 50), 'Aplicar sin referencia'); return; }
            if (_digitos(pide.value).length < 4) { _showModal('Referencia incompleta', 'Escriba al menos los últimos 4 números de la referencia.'); return; }
        }
        const key = x.key, nota = _val('caConcNota');
        await _cargarDias();                       // por si otro administrador la aplicó mientras tanto
        const y = _cruzarConc().porClave.get(key);
        if (!y || usd > _resta(y) + 0.005) { _cerrarPanel(); _pintar(); _showModal('Ya fue aplicada', `Esta transferencia ya se aplicó a ${_esc(((y && y.movs) || []).map(m => m.cliente).join(', ') || 'otro cliente')}.`); return; }
        const m = _medioConc(y), { p } = _datosConc(), rev = _revisarPago(p);
        const guardar = async () => {
            await _guardarEnDia(_diaDeTrabajo(Date.now()), { movs: { [_id('p')]: {
                clave: c.k, cliente: c.nombre, fecha: y.iso, tipo: m.tipo, monto: -usd, ret: 0, org: 'pago', est: 'ok', medio: m.tipo === 'E' ? (m.moneda === '$' ? 'efectivo_usd' : 'efectivo_bs') : 'transferencia',
                moneda: m.moneda, montoOrig: p.orig, tasa: y.t, banco: y.b, ref: p.ref, nota, conc: key, concC: y.noRep ? '' : y.c, concN: y.n || '', avisos: rev.graves.length + rev.leves.length, ms: Date.now(), por: _yo()
            } } });
            _concSel = null; _cerrarPanel(); _pintar();
        };
        await _confirmarPago(rev, guardar);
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
        p.addEventListener('change', _alCambiar);
    }
    function _cerrarPanel() { document.getElementById('caPanel')?.remove(); }
    const _val = (id) => (document.getElementById(id)?.value || '').trim();
    const _campo = (id, et, extra, tipo) => `<label class="block text-xs font-bold text-gray-700">${et}<input id="${id}" type="${tipo || 'text'}" ${extra || ''} class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal outline-none focus:border-[#16305C]"></label>`;
    // conserva = al editar algo ya guardado con un banco que hoy no está en la lista
    const _selBanco = (id, actual, conserva) => { const l = conserva && actual && !BANCOS.includes(actual) ? [...BANCOS, actual] : BANCOS; return `<label class="block text-xs font-bold text-gray-700">Banco donde cayó<select id="${id}" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal bg-white"><option value="">Escoja el banco</option>${l.map(b => `<option value="${_esc(b)}" ${b === actual ? 'selected' : ''}>${_esc(b.charAt(0) + b.slice(1).toLowerCase())}</option>`).join('')}</select></label>`; };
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
        const porMedio = {}; ok.forEach(m => { const x = porMedio[m.medio] = porMedio[m.medio] || { n: 0, rec: 0 }; x.n = r2(x.n - (m.tipo === 'R' ? m.ret : m.monto)); if (m.equiv) x.rec = r2(x.rec + m.montoOrig); });
        const cortes = [..._dias.keys()].filter(d => d <= _est.corteHasta && _dias.get(d).corte).sort().reverse().slice(0, 31);
        return _tarjetaPago(_ultimoPago(false), 'Último pago montado') + _tarj(`${_tit('Montar un pago', 'Móntelo cuando ya lo haya verificado en el banco')}
            <div class="mt-3 space-y-3">
                <div id="caPagoCliente"></div>
                <div class="grid grid-cols-2 gap-2">
                    ${_campo('caPagoFecha', 'Fecha del pago', `value="${f.fecha || _hoy()}" max="${_hoy()}"`, 'date')}
                    <label class="block text-xs font-bold text-gray-700">Medio<select id="caPagoMedio" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal bg-white">${Object.entries(MEDIOS).filter(([, m]) => !m.oculto).map(([k, m]) => `<option value="${k}" ${f.medio === k ? 'selected' : ''}>${m.txt}</option>`).join('')}</select></label>
                </div>
                <div class="grid grid-cols-2 gap-2">
                    ${_campo('caPagoMonto', '<span id="caPagoMontoEt">Monto</span>', 'inputmode="decimal" autocomplete="off" placeholder="0,00"')}
                    <div id="caPagoTasaCaja">${_campo('caPagoTasa', 'Tasa', 'inputmode="decimal" autocomplete="off"')}</div>
                    <div id="caPagoEquivCaja">${_campo('caPagoEquiv', 'Equivalente en $ a BCV', 'inputmode="decimal" autocomplete="off" placeholder="0,00"')}</div>
                </div>
                <p id="caPagoEquivTxt" class="text-[11px] text-gray-500 !mt-1"></p>
                <div class="grid grid-cols-2 gap-2" id="caPagoBancoCaja">
                    ${_selBanco('caPagoBanco', f.banco)}
                    ${_campo('caPagoRef', 'Referencia', 'autocomplete="off"')}
                </div>
                ${_campo('caPagoNota', 'Nota (opcional)', 'maxlength="200" autocomplete="off"')}
                <div id="caPagoCalculo" class="text-sm bg-gray-50 rounded-lg p-2.5"></div>
                <div id="caPagoAvisos"></div>
                <button data-a="guardarPago" class="w-full py-3 rounded-lg text-white font-bold text-sm" style="background:${AZUL}">Guardar pago</button>
            </div>`)
            + _tarj(`${_tit(`Pagos montados hoy (${ok.length})`, Object.entries(porMedio).map(([k, x]) => `${MEDIOS[k] ? MEDIOS[k].txt : k}: ${_usd(x.n)}${x.rec ? ` (recibido ${MEDIOS[k].moneda === '$' ? _usd(x.rec) : `${MEDIOS[k].moneda} ${_bs(x.rec)}`})` : ''}`).join(' · '))}
                <div class="mt-2">${lista.map(m => _filaMov(m, true)).join('') || '<p class="text-xs text-gray-500">Ninguno todavía.</p>'}</div>`)
            + _tarj(`${_tit('Descargar el CXC en Excel', 'Con el mismo formato del archivo que se sube al módulo CXC')}
                <div class="flex flex-wrap gap-2 mt-3"><select id="caExcelHasta" class="flex-1 min-w-[10rem] border border-gray-300 rounded-lg p-2 text-sm bg-white"><option value="">Al momento, con los pagos de hoy</option>${cortes.map(d => `<option value="${d}">Al corte del ${_f(d)}</option>`).join('')}</select>${_btn('excel', 'Descargar Excel')}</div>`);
    }
    function _pintarClientePago() {
        const d = document.getElementById('caPagoCliente'); if (!d) return;
        const c = _pagoCliente && _cuentas.get(_pagoCliente);
        d.innerHTML = c
            ? `<div class="flex justify-between items-center gap-2 border border-blue-300 bg-blue-50 rounded-lg px-3 py-2"><div class="min-w-0"><p class="text-sm font-bold text-gray-800 truncate">${_esc(c.nombre)}</p><p class="text-[11px] text-gray-600">Debe <b>${_usd(c.saldo)}</b>${Math.abs(c.ret) > 0.009 ? ` · retención pendiente ${_usd(c.ret)}` : ''}</p></div><button data-a="quitarClientePago" class="text-xs font-bold text-[#16305C] underline shrink-0">Cambiar</button></div>`
            : `<label class="block text-xs font-bold text-gray-700">Cliente<input id="caPagoBuscar" type="search" autocomplete="off" placeholder="Escriba el nombre" class="mt-1 w-full border border-gray-300 rounded-lg p-2 text-base font-normal outline-none focus:border-[#16305C]"></label><div id="caPagoLista" class="space-y-1 mt-1"></div>`;
    }
    const _opciones = (q, accion, extra) => _norm(q).length < 2 ? '' : (_buscarCuentas(q).slice(0, 8).map(c => `<button data-a="${accion}" data-k="${_esc(c.k)}" ${extra || ''} class="w-full flex justify-between gap-2 text-left border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white"><span class="truncate">${_esc(c.nombre)}${c.omit ? ' <span class="text-[11px] text-gray-500">(omitido)</span>' : ''}</span><b class="shrink-0 ${_color(c.saldo)}">${_usd(c.saldo)}</b></button>`).join('') || '<p class="text-xs text-gray-500">No hay clientes con ese nombre.</p>');

    async function _refrescarPago(cambioTasa) {
        _pintarClientePago();
        const med = MEDIOS[_formPago.medio], tasa = document.getElementById('caPagoTasa'); if (!tasa) return;
        const efe = med.tipo === 'E', ver = (id, si) => document.getElementById(id).classList.toggle('hidden', !si);
        ver('caPagoTasaCaja', med.moneda === 'Bs' && !efe); ver('caPagoEquivCaja', efe); ver('caPagoEquivTxt', efe); ver('caPagoBancoCaja', med.tipo === 'T');
        document.getElementById('caPagoMontoEt').textContent = `${efe ? 'Recibido' : 'Monto'} en ${med.moneda === '$' ? 'dólares' : (med.moneda === 'Bs' ? 'bolívares' : 'pesos')}`;
        document.getElementById('caPagoEquivTxt').textContent = !efe ? '' : `Es lo que se le descuenta al cliente del CXC. ${{ $: 'Si lo deja vacío, se descuenta lo mismo que se recibió.', Bs: 'Si lo deja vacío, se calcula con la tasa BCV del día.', COP: 'En pesos hay que indicarlo siempre.' }[med.moneda]}`;
        if (med.moneda === 'Bs' && cambioTasa !== false) {
            const iso = _val('caPagoFecha'), t = await _tasaDe(iso), el = document.getElementById('caPagoTasa');
            if (el && _val('caPagoFecha') === iso) { el.value = t ? String(t).replace('.', ',') : ''; el.placeholder = t ? '' : 'Sin tasa ese día'; }
        }
        _calcularPago();
    }
    function _datosPago() {
        const med = MEDIOS[_formPago.medio], efe = med.tipo === 'E', orig = r2(_num(_val('caPagoMonto'))), eq = efe ? r2(_num(_val('caPagoEquiv'))) : 0;
        let tasa = med.moneda === 'Bs' ? _num(_val('caPagoTasa')) : (med.moneda === '$' ? 1 : 0);
        const usd = orig > 0 ? (eq > 0 ? eq : (tasa > 0 ? r2(orig / tasa) : 0)) : 0;
        if (eq > 0) tasa = Math.round(orig / eq * 1e6) / 1e6;
        return { med, orig, tasa, usd, equiv: eq > 0, falta: med.moneda === 'COP' ? 'Falta el equivalente en dólares.' : 'Falta la tasa del día.' };
    }
    function _calcularPago() {
        const d = document.getElementById('caPagoCalculo'), av = document.getElementById('caPagoAvisos'); if (!d) return;
        const { med, orig, tasa, usd, equiv, falta } = _datosPago(), c = _pagoCliente && _cuentas.get(_pagoCliente);
        const p = _pagoDelFormulario(); av.innerHTML = usd || _digitos(p.ref).length >= 4 ? _avisosHTML(_revisarPago(p)) : '';
        if (!usd) { d.innerHTML = `<span class="text-gray-500 text-xs">${orig ? falta : 'Indique el monto para ver cómo queda la cuenta.'}</span>`; return; }
        const queda = c ? r2((med.tipo === 'R' ? c.ret : c.saldo) - usd) : 0, rec = med.moneda === '$' ? _usd(orig) : `${med.moneda} ${_bs(orig)}`;
        d.innerHTML = `${equiv ? `Recibido ${rec} · se descuenta ` : (med.moneda === '$' ? '' : `${rec} ÷ ${_tasaTxt(tasa)} = `)}<b>${_usd(usd)}</b>${c ? `<br><span class="text-xs text-gray-600">${med.tipo === 'R' ? 'Retención pendiente' : 'Deuda'}: ${_usd(med.tipo === 'R' ? c.ret : c.saldo)} → <b class="${_color(queda)}">${_usd(queda)}</b>${queda < -0.009 ? ' (saldo a favor)' : ''}</span>` : ''}`;
    }
    const _pagoDelFormulario = () => { const { med, orig, usd, equiv } = _datosPago(); return { k: _pagoCliente, tipo: med.tipo, usd, moneda: med.moneda, orig, equiv, fecha: _val('caPagoFecha'), ref: med.tipo === 'T' ? _val('caPagoRef') : '', banco: med.tipo === 'T' ? _val('caPagoBanco') : '', manual: med.tipo === 'T' }; };

    // ── Avisos de seguridad ──
    // graves: casi seguro que ya está montado · leves: algo coincide y conviene mirarlo
    function _revisarPago(p) {
        const graves = [], leves = [], cerca = (f, n) => f && p.fecha && Math.abs(_difDias(f, p.fecha)) <= n;
        const c = p.k && _cuentas.get(p.k), igual = (v) => p.usd > 0 && Math.abs(v + p.usd) < 0.02;
        const txt = (m) => `${m.cliente}, ${_f(m.fecha)}, ${_usd(-(m.tipo === 'R' ? m.ret : m.monto))}${m.banco ? ', ' + m.banco : ''}${m.ref ? ', ref. ' + m.ref : ''} (montado por ${m.por || '—'} el ${_f(_isoVE(m.ms))}, ${_hora(m.ms)})`;
        _todosMovs().forEach(m => {
            if (m.est !== 'ok' || m.org !== 'pago' || (p.conc && m.conc === p.conc)) return;
            const v = m.tipo === 'R' ? m.ret : m.monto, clase = (m.tipo === 'R') === (p.tipo === 'R');
            if (p.ref && m.ref && _mismaRef(p.ref, m.ref, p.fecha ? Math.abs(_difDias(m.fecha, p.fecha)) : 0)) graves.push(`Misma referencia: ${txt(m)}`);
            else if (clase && m.clave === p.k && igual(v) && cerca(m.fecha, 3)) graves.push(`Mismo cliente y monto: ${txt(m)}`);
            else if (p.tipo === 'T' && m.tipo === 'T' && p.moneda !== '$' && m.moneda === p.moneda && p.orig > 0 && Math.abs(m.montoOrig - p.orig) < 0.01 && cerca(m.fecha, 3)) graves.push(`Mismo monto exacto en ${p.moneda}: ${txt(m)}`);
            else if (clase && m.clave === p.k && m.fecha === p.fecha) leves.push(`Este cliente ya tiene otro pago de esa fecha: ${txt(m)}`);
            else if (p.tipo === 'T' && m.tipo === 'T' && igual(v) && m.fecha === p.fecha) leves.push(`Otro cliente con el mismo monto en dólares y la misma fecha: ${txt(m)}`);
        });
        // Lo que ya venía en el CXC cargado al iniciar
        if (p.usd > 0) _cuentas.forEach(y => { if (y.base) y.base.x.forEach(t => {
            const v = p.tipo === 'R' ? t.r : t.a; if (v >= 0 || !igual(v)) return;
            if (y.k === p.k && cerca(t.d, 3)) graves.push(`Ya está en el CXC cargado al iniciar: ${NOMBRE_TIPO[t.t] || t.t} del ${_f(t.d)} por ${_usd(p.usd)}`);
            else if (y.k !== p.k && p.tipo === 'T' && t.t === 'T' && p.moneda !== '$' && t.d === p.fecha) leves.push(`En el CXC cargado, ${y.nombre} tiene una transferencia igual: ${_f(t.d)}, ${_usd(p.usd)}`);
        }); });
        if (p.fecha && p.fecha <= _est.fechaBase && p.usd > 0 && !graves.length) leves.push(`La fecha es igual o anterior al CXC cargado (${_f(_est.fechaBase)}). Revise que este pago no esté ya descontado en la cuenta.`);
        if (p.equiv && p.moneda === '$' && p.usd < p.orig) leves.push(`El equivalente (${_usd(p.usd)}) es menor que lo recibido (${_usd(p.orig)}).`);
        if (p.equiv && p.moneda === '$' && p.usd > p.orig * 2) leves.push(`El equivalente (${_usd(p.usd)}) es más del doble de lo recibido (${_usd(p.orig)}).`);
        if (c && p.usd > 0 && p.tipo !== 'R' && p.usd > c.saldo + 0.05) leves.push(`El pago es mayor que la deuda de ${c.nombre} (${_usd(c.saldo)}).`);
        // Transferencia escrita a mano: se busca en la conciliación
        let conc = null, info = '';
        if (p.manual && p.orig > 0 && p.moneda !== '$' && _concLista) {
            const z = _cruzarConc(), l = z.filas.filter(x => Math.abs(x.bs - p.orig) < 0.01 && Math.abs(_difDias(x.iso, p.fecha)) <= 3), libres = l.filter(x => x.est === 'libre' || x.est === 'posible'), usada = l.find(x => x.est === 'aplicada' || x.est === 'cuadra');
            if (libres.length) { conc = libres.find(x => x.iso === p.fecha) || libres[0]; info = `Está en la conciliación: ${_f(conc.iso)}, ${conc.b}, Bs ${_bs(conc.bs)}, ${conc.noRep ? 'no reportada' : 'a nombre de ' + conc.c}.`; if (Math.abs(conc.u - p.usd) > 0.02) leves.push(`La conciliación usa la tasa ${_tasaTxt(conc.t)}: con esa tasa son ${_usd(conc.u)}, no ${_usd(p.usd)}.`); if (!conc.noRep && c && _similitudNombre(conc.c, [_palabrasNombre(c.nombre), _palabrasNombre(c.persona)]) < 0.5) leves.push(`En la conciliación esa transferencia está a nombre de ${conc.c}, no de ${c.nombre}.`); }
            else if (usada) { if (!graves.length) graves.push(`En la conciliación esa transferencia ya está usada: ${usada.con ? usada.con.nombre : usada.movs.map(m => m.cliente).join(', ')}, ${_f(usada.iso)}, Bs ${_bs(usada.bs)}`); }
            else if (z.hasta && p.fecha <= z.hasta) leves.push(`No aparece en la conciliación, que llega hasta el ${_f(z.hasta)}. Verifique el monto en bolívares.`);
        }
        return { graves: [...new Set(graves)], leves: [...new Set(leves)], conc, info };
    }
    function _avisosHTML(r) {
        const caja = (l, t, cl) => l.length ? `<div class="mt-2 border rounded-lg p-2.5 text-xs ${cl}"><p class="font-bold">${t}</p>${l.slice(0, 5).map(x => `<p class="mt-0.5">• ${_esc(x)}</p>`).join('')}${l.length > 5 ? `<p class="mt-0.5">y ${l.length - 5} más</p>` : ''}</div>` : '';
        return caja(r.graves, 'Posible duplicado', 'border-red-300 bg-red-50 text-red-800') + caja(r.leves, 'Revise', 'border-amber-300 bg-amber-50 text-amber-900') + (r.info ? `<p class="mt-2 border border-green-300 bg-green-50 text-green-800 rounded-lg p-2.5 text-xs">✓ ${_esc(r.info)}</p>` : '');
    }
    // Con avisos, no se guarda sin una confirmación aparte
    async function _confirmarPago(rev, guardar, que) {
        if (!rev.graves.length && !rev.leves.length) return guardar();
        _showModal(rev.graves.length ? (que ? 'Posible transferencia repetida' : 'Posible pago duplicado') : 'Revise antes de guardar', `<div class="text-left">${_avisosHTML({ ...rev, info: '' })}<p class="text-sm mt-3">¿Guardar ${que ? 'la ' + que : 'el pago'} de todas formas?</p></div>`,
            async () => { try { await guardar(); } catch (e) { console.error('CXC Automático: no se pudo guardar el pago.', e); setTimeout(() => _showModal('Error', 'No se pudo guardar. Intente de nuevo.'), 100); } }, 'Sí, guardar', null, true);
    }
    async function _guardarPago() {
        const c = _pagoCliente && _cuentas.get(_pagoCliente), { med, orig, tasa, usd, equiv, falta } = _datosPago(), fecha = _val('caPagoFecha'), p = _pagoDelFormulario(), nota = _val('caPagoNota');
        if (!c) { _showModal('Falta el cliente', 'Escoja el cliente que hizo el pago.'); return; }
        if (!usd) { _showModal('Falta el monto', orig ? falta : 'Indique el monto del pago.'); return; }
        if (!fecha || fecha > _hoy()) { _showModal('Fecha no válida', 'La fecha del pago no puede ser futura.'); return; }
        if (med.tipo === 'T' && !p.banco) { _showModal('Falta el banco', 'Escoja el banco de la empresa donde cayó la transferencia, no el banco del cliente.'); return; }
        if (!_exigeRed()) return;
        const medio = _formPago.medio, esR = med.tipo === 'R';
        await _cargarDias();          // trae lo que otro administrador haya montado mientras tanto
        const rev = _revisarPago(p);
        await _confirmarPago(rev, async () => {
            await _guardarEnDia(_diaDeTrabajo(Date.now()), { movs: { [_id('p')]: {
                clave: c.k, cliente: c.nombre, fecha, tipo: med.tipo, monto: esR ? 0 : -usd, ret: esR ? -usd : 0, org: 'pago', est: 'ok', medio,
                moneda: med.moneda, montoOrig: orig, tasa, equiv: equiv || undefined, banco: p.banco, ref: p.ref, nota,
                conc: rev.conc ? rev.conc.key : undefined, concC: rev.conc ? (rev.conc.noRep ? '' : rev.conc.c) : undefined, concN: rev.conc ? rev.conc.n : undefined, concU: rev.conc ? rev.conc.u : undefined,
                avisos: rev.graves.length + rev.leves.length, ms: Date.now(), por: _yo()
            } } });
            // Se conservan fecha, medio y banco para montar el siguiente
            _formPago.fecha = fecha; _formPago.banco = p.banco || _formPago.banco; _pagoCliente = null;
            _pintar(); window.scrollTo(0, 0);
        });
    }

    // ─────────── Cortes ───────────
    function _vistaCortes() {
        if (_diaAbierto) return _detalleDia(_diaAbierto);
        const hoy = _hoy(), prox = _masDias(_est.corteHasta, 1), parcial = (_dias.get(prox) || {}).corte;
        const visibles = [..._dias.keys()].filter(d => _dias.get(d).corte || (d <= _est.corteHasta && _movs(d).length)).sort().reverse();
        if (!_mesCal) _mesCal = (visibles[0] || hoy).slice(0, 7);
        const delMes = visibles.filter(d => d.startsWith(_mesCal)), [a, m] = _mesCal.split('-').map(Number);
        const n = new Date(Date.UTC(a, m, 0)).getUTCDate(), hueco = (new Date(Date.UTC(a, m - 1, 1)).getUTCDay() + 6) % 7;
        const celdas = Array.from({ length: n }, (_, i) => {
            const d = `${_mesCal}-${String(i + 1).padStart(2, '0')}`, x = _dias.get(d), cc = x && x.corte, k = cc ? cc.cierres.length : 0;
            const cl = !cc ? 'text-gray-400' : (cc.parcial ? 'bg-amber-100 text-amber-900 border border-amber-300' : (k ? 'text-white' : 'bg-gray-200 text-gray-600'));
            return `<button ${cc ? `data-a="abrirDia" data-dia="${d}"` : 'disabled'} class="rounded-lg py-1.5 leading-tight ${cl} ${d === hoy ? 'ring-2 ring-[#3A6FA8]' : ''}" ${cc && !cc.parcial && k ? `style="background:${AZUL}"` : ''}><span class="block text-sm font-bold">${i + 1}</span><span class="block text-[9px]">${cc ? (k ? `${k} cierre${k > 1 ? 's' : ''}` : 'sin cierres') : '&nbsp;'}</span></button>`;
        }).join('');
        const flecha = (t, d, si) => si ? _btn('mesCal', t, { m: d }, BL) : '<span class="w-9"></span>', mueve = (k) => new Date(Date.UTC(a, m - 1 + k, 1)).toISOString().slice(0, 7);
        return `${_avisoCorte ? _tarj(`<p class="text-xs text-red-700 font-semibold">${_esc(_avisoCorte)}</p>`, '!border-red-300 !bg-red-50') : ''}
            ${_tarj(`<div class="flex justify-between items-center gap-3"><div>${_tit(`Próximo corte: ${_nomDia(prox)} ${_f(prox)}`, `Se hace solo a las ${TXT_CORTE}`)}
                <p class="text-xs text-gray-600 mt-1">${_cierresEnEspera.length ? `<b>${_cierresEnEspera.length} cierre(s)</b> esperando el corte` : 'No hay cierres esperando'}${parcial ? ` · a mano ya entraron ${parcial.cierres.length}` : ''}</p></div>${_btn('corteYa', 'Hacer el corte ahora', {}, BL + ' shrink-0')}</div>`)}
            ${_tarj(`<div class="flex justify-between items-center mb-2">${flecha('‹', mueve(-1), _mesCal > _est.fechaBase.slice(0, 7))}<p class="font-bold text-sm text-[#16305C] capitalize">${_nomMes(_mesCal)}</p>${flecha('›', mueve(1), _mesCal < prox.slice(0, 7))}</div>
                <div class="grid grid-cols-7 gap-1 text-center">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(x => `<span class="text-[10px] font-bold text-gray-500">${x}</span>`).join('')}${'<span></span>'.repeat(hueco)}${celdas}</div>
                <p class="text-[11px] text-gray-500 mt-2">Toque un día para ver su corte.</p>`)}
            ${delMes.map(d => {
        const x = _dias.get(d), mv = _movs(d).filter(y => y.est === 'ok'), suma = (f) => r2(mv.filter(f).reduce((s, y) => s + y.monto, 0)), cc = x.corte, sOm = suma(y => y.org === 'cierre' && _omit(y.clave));
        const notas = Object.values(x.notas || {}).filter(q => !q.borrada).length, saldo = r2(_vivas(_calcular(d)).reduce((s, y) => s + y.saldo, 0));
        return `<button data-a="abrirDia" data-dia="${d}" class="w-full text-left bg-white border border-gray-200 rounded-xl p-3">
                <div class="flex justify-between"><p class="font-bold text-sm text-[#16305C] capitalize">${_nomDia(d)} ${_f(d)}</p><p class="font-bold text-sm">${_usd(saldo)}</p></div>
                <p class="text-xs text-gray-600 mt-0.5">${cc && cc.cierres.length ? `${cc.cierres.length} cierre(s) · Ventas ${_usd(suma(y => y.org === 'cierre' && !_omit(y.clave)))}${sOm ? ` (aparte, omitidos ${_usd(sOm)})` : ''}` : '<b class="text-amber-700">No hubo cierres ese día</b>'} · Pagos ${_usd(-suma(y => y.org === 'pago'))}${notas ? ` · ${notas} nota(s)` : ''}${cc && cc.parcial ? ' · <b class="text-amber-700">hecho a mano, falta el automático</b>' : ''}</p></button>`;
    }).join('') || _tarj('<p class="text-sm text-gray-600 text-center">No hay cortes en este mes.</p>')}`;
    }
    function _detalleDia(dia) {
        const x = _dias.get(dia), c = x.corte || { cierres: [] }, ms = _movs(dia).sort((a, b) => (a.cliente || '').localeCompare(b.cliente || ''));
        const ventas = ms.filter(m => m.org === 'cierre'), otros = ms.filter(m => m.org !== 'cierre');
        const nov = ventas.filter(m => (m.flags || []).length || m.rev), omi = ms.filter(m => m.est === 'ok' && _omit(m.clave)), sOm = r2(omi.filter(m => m.org === 'cierre' && m.tipo === 'F').reduce((s, m) => s + m.monto, 0));
        return `<div class="flex justify-between items-center"><p class="font-bold text-[#16305C] capitalize">${_nomDia(dia)} ${_f(dia)}</p>${_btn('cerrarDia', '← Todos los cortes', {}, BL)}</div>
            ${_tarj(`${_tit('Cierres de vendedores', c.parcial ? `Corte hecho a mano. El automático de las ${TXT_CORTE} agregará los que falten` : `Pasados hasta las ${TXT_CORTE}`)}${(c.manuales || []).map(q => `<p class="text-[11px] text-gray-500">A mano: ${_esc(q.por)}, ${_f(_isoVE(q.ms))}, ${_hora(q.ms)} (${q.n} cierre(s))</p>`).join('')}<div class="mt-2">${c.cierres.map(v => `<div class="flex justify-between text-sm py-1 border-b border-gray-100"><span>${_esc(v.vend)} <span class="text-[11px] text-gray-500">${v.tarde ? `<b class="text-amber-700">llegó tarde (${_f(_isoVE(v.ms))})</b>` : _hora(v.ms)} · ${v.n} factura(s)${v.consig ? ` · consignación ${_usd(v.consig)}` : ''}</span></span><b>${_usd(v.ventas)}</b></div>`).join('') || '<p class="text-sm text-amber-700 font-bold">No hubo cierres ese día.</p>'}
                ${c.cierres.length ? `<div class="flex justify-between text-sm font-bold pt-1.5"><span>Total ventas</span><span>${_usd(c.cierres.reduce((s, v) => s + v.ventas, 0))}</span></div>${sOm ? `<p class="text-[11px] text-gray-500 text-right">Incluye ${_usd(sOm)} de clientes omitidos</p>` : ''}` : ''}</div>
                ${(c.sinCierre || []).length ? `<p class="text-xs text-gray-600 mt-2"><b>Sin cierre ese día:</b> ${c.sinCierre.map(_esc).join(', ')}</p>` : ''}
                ${(c.omitidos || []).length ? `<p class="text-xs text-gray-500 mt-1">No incluidos (vendedor excluido): ${c.omitidos.map(o => _esc(o.vend)).join(', ')}</p>` : ''}`)}
            ${_tarj(`<div class="flex justify-between items-center">${_tit('Notas y casos del día')}${_btn('nuevaNota', 'Agregar nota', { dia }, BL)}</div>
                ${omi.map(m => `<p class="text-xs text-gray-700 mt-1">• <b>Cliente omitido, no suma en la deuda:</b> ${_esc(m.cliente)}, ${NOMBRE_TIPO[m.tipo] || _esc(m.tipo)} por ${_usd(m.monto || m.ret)} (${_esc(_porQue(_omit(m.clave)))})</p>`).join('')}
                ${nov.length ? `<div class="mt-2 space-y-0.5">${nov.map(m => `<p class="text-xs text-gray-700">• ${(m.flags || []).length ? `<b>${m.flags.map(f => _FLAGS[f]).join(', ')}:</b> ` : ''}${_esc(m.nombreApp || m.cliente)} (${_usd(m.monto)})${m.rev ? ` <span class="text-green-700">✓ ${_esc(m.rev)}</span>` : ''}</p>`).join('')}</div>` : ''}${_listaNotas(dia)}${!nov.length && !omi.length && !Object.keys(x.notas || {}).length ? '<p class="text-xs text-gray-500 mt-1">Sin novedades.</p>' : ''}`)}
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
        const prueba = _calcular(dia), usados = new Set(), filas = [], omitidos = [], vistos = {};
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
            const om = (c && c.omit) || _omit(k);
            if (om) { omitidos.push({ ...om, k: c && c.omit ? c.k : k, a: saldoA, p: saldoP, enActual: true }); return; }
            // Lo que se agregó en el CXC actual desde la base, y lo que se le quitó
            const cuenta = {}; (c && c.base ? c.base.x : []).forEach(t => { const h = huella(t); (cuenta[h] = cuenta[h] || []).push(t); });
            const nuevos = tx.filter(t => { const l = cuenta[huella(t)]; if (l && l.length) { l.pop(); return false; } return true; });
            const quitados = Object.values(cuenta).flat(), det = [];
            // Lo que se corrigió aquí y en el CXC actual sigue como estaba
            if (c && c.base) _filasViejas(c.k).filter(y => y.z).forEach(y => {
                const j = nuevos.findIndex(t => huella(t) === huella(y.o)), e = y.t ? quitados.indexOf(y.t) : -1;
                if (j < 0 || (y.t && e < 0)) return;
                nuevos.splice(j, 1); if (y.t) quitados.splice(e, 1);
                det.push({ q: 'corr', a: y.o, p: y.t, i: y.i });
            });
            const mios = (c ? c.movs : []).filter(m => m.monto || m.ret).map(m => ({ d: m.fecha, t: m.tipo, a: m.monto, r: m.ret, id: m.id, dia: m.dia }));
            const pareja = (cond) => { for (let i = nuevos.length - 1; i >= 0; i--) { const j = mios.findIndex(m => cond(nuevos[i], m)); if (j >= 0) { const par = [nuevos[i], mios[j]]; nuevos.splice(i, 1); mios.splice(j, 1); if (Math.abs(par[0].a - par[1].a) > 0.05) det.push({ q: 'monto', a: par[0], p: par[1] }); } } };
            const val = (t) => t.a || t.r;
            pareja((n, m) => Math.abs(val(n) - val(m)) <= 0.05 && Math.abs(_difDias(n.d || dia, m.d)) <= 5);
            pareja((n, m) => n.t === m.t && n.d === m.d && Math.sign(n.a) === Math.sign(m.a));
            nuevos.forEach(t => det.push({ q: 'actual', a: t })); mios.forEach(t => det.push({ q: 'prueba', p: t })); quitados.forEach(t => det.push({ q: 'quitado', a: t, i: t.i !== undefined ? t.i : (_baseOrig.find(z => z.k === c.k) || { x: [] }).x.indexOf(t) }));
            filas.push({ k: c ? c.k : '', ko: c ? c.k : k, nombre: a.name, a: saldoA, p: saldoP, dif: r2(saldoP - saldoA), det, sin: c ? '' : 'prueba', rev: c ? enRevision.has(c.k) : false });
        });
        prueba.forEach(c => { if (usados.has(c.k)) return; if (c.omit) { omitidos.push({ ...c.omit, k: c.k, a: 0, p: c.saldo }); return; } filas.push({ k: c.k, ko: c.k, nombre: c.nombre, a: 0, p: c.saldo, dif: c.saldo, det: c.movs.map(m => ({ q: 'prueba', p: { d: m.fecha, t: m.tipo, a: m.monto, r: m.ret } })), sin: 'actual', rev: enRevision.has(c.k) }); });
        const igual = (f) => Math.abs(f.dif) <= 0.05, dif = filas.filter(f => !igual(f));
        const s = (k) => r2(filas.reduce((t, f) => t + f[k], 0));
        return { dia, filas, omitidos: omitidos.sort((a, b) => a.n.localeCompare(b.n)), resumen: { total: filas.length, iguales: filas.length - dif.length, dif: dif.length, actual: s('a'), prueba: s('p') } };
    }
    function _vistaComparar() {
        const c = _comparacion;
        if (!c || c.cargando) return '<p class="text-center text-gray-500 py-16 text-sm">Comparando con el CXC actual...</p>';
        if (c.error) return _tarj(`<p class="text-sm text-red-700">${_esc(c.error)}</p><div class="mt-2">${_btn('comparar', 'Intentar de nuevo')}</div>`);
        const r = c.resumen, TX = (t) => `${NOMBRE_TIPO[t.t] || _esc(t.t)} del ${_f(t.d)} por ${_usd(t.a || t.r)}`;
        const linea = (d, k) => d.q === 'corr' ? `<span class="text-slate-600 font-bold">Corregido aquí; en el actual sigue:</span> ${TX(d.a)}${d.p ? ` → aquí ${TX(d.p)}` : ' → aquí eliminado'}` : d.q === 'monto' ? `<span class="text-amber-700 font-bold">Monto distinto:</span> ${TX(d.a)} en el actual; ${_usd(d.p.a)} en la prueba`
            : d.q === 'actual' ? `<span class="text-red-600 font-bold">Falta en la prueba:</span> ${TX(d.a)}`
                : d.q === 'prueba' ? `<span class="text-blue-700 font-bold">Falta en el actual:</span> ${TX(d.p)}`
                    : `<span class="text-gray-600 font-bold">Se cambió o borró en el actual:</span> ${TX(d.a)}${d.i >= 0 ? ` <button data-a="corregir" data-k="${_esc(k)}" data-i="${d.i}" class="font-bold text-[#16305C] underline">Corregir aquí</button>` : ''}`;
        const lista = c.filas.filter(f => _filtroComp === 'todos' || Math.abs(f.dif) > 0.05 || (_filtroComp === 'mov' && f.det.length)).sort((a, b) => Math.abs(b.dif) - Math.abs(a.dif) || a.nombre.localeCompare(b.nombre));
        const hist = [..._dias.keys()].filter(d => _dias.get(d).comp).sort().reverse();
        return `
            ${c.dia > _est.corteHasta ? _tarj(`<p class="text-xs text-amber-800">El CXC actual es del <b>${_f(c.dia)}</b> y la prueba tiene cortes completos hasta el <b>${_f(_est.corteHasta)}</b>. Las ventas que falten por cortar saldrán como diferencia hasta las ${TXT_CORTE}</p>`, '!bg-amber-50 !border-amber-300') : ''}
            ${c.dia <= _est.fechaBase ? _tarj(`<p class="text-xs text-amber-800">El CXC actual es del <b>${_f(c.dia)}</b>, igual o anterior al que se cargó aquí. La comparación útil empieza cuando se cargue uno más nuevo en el módulo CXC.</p>`, '!bg-amber-50 !border-amber-300') : ''}
            ${_tarj(`<div class="flex justify-between items-start gap-2"><div>${_tit(`Al ${_f(c.dia)}`, `CXC actual cargado ${c.cargado ? `el ${_f(_isoVE(c.cargado))}, ${_hora(c.cargado)}` : ''}`)}</div>${_btn('comparar', 'Volver a comparar', {}, BL)}</div>
                <div class="grid grid-cols-3 gap-2 text-center mt-3">
                    <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">CXC ACTUAL</p><p class="font-bold text-sm">${_usd(r.actual)}</p></div>
                    <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">PRUEBA</p><p class="font-bold text-sm">${_usd(r.prueba)}</p></div>
                    <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] text-gray-500">DIFERENCIA</p><p class="font-bold text-sm">${_usd(r.prueba - r.actual)}</p></div>
                </div>
                <p class="text-sm mt-2 text-center"><b class="text-green-700">${r.iguales}</b> de ${r.total} clientes cuadran · <b class="text-red-600">${r.dif}</b> con diferencia</p>`)}
            ${c.omitidos.length ? _tarj(`${_tit(`Clientes omitidos (${c.omitidos.length})`, 'No entran en los totales ni en las diferencias')}<div class="mt-2">${c.omitidos.map(o => `<div class="flex justify-between gap-2 py-1.5 border-b border-gray-200 text-xs"><div class="min-w-0"><p class="font-bold text-gray-800">${_esc(o.n)}</p><p class="text-[11px] text-gray-600">${_esc(_porQue(o))} · ${_esc(o.por)}, ${_f(_isoVE(o.ms))}</p></div><div class="text-right shrink-0"><p class="text-gray-600">${o.enActual ? `Actual ${_usd(o.a)}` : 'No está en el actual'}<br>Prueba ${_usd(o.p)}</p><button data-a="incluirCliente" data-k="${_esc(o.k)}" class="text-[11px] font-bold text-[#16305C] underline">Volver a incluir</button></div></div>`).join('')}</div>`, '!bg-slate-50') : ''}
            <select id="caFiltroComp" class="w-full border border-gray-300 rounded-lg p-2 text-sm bg-white">
                <option value="dif" ${_filtroComp === 'dif' ? 'selected' : ''}>Clientes con diferencia en el saldo</option>
                <option value="mov" ${_filtroComp === 'mov' ? 'selected' : ''}>También los que cuadran pero con movimientos distintos</option>
                <option value="todos" ${_filtroComp === 'todos' ? 'selected' : ''}>Todos los clientes</option></select>
            ${lista.slice(0, 120).map(f => `<div class="bg-white border border-gray-200 rounded-lg p-3">
                <div class="flex justify-between gap-2"><button ${f.k ? `data-a="cuenta" data-k="${_esc(f.k)}"` : ''} class="text-sm font-bold text-gray-800 text-left ${f.k ? 'underline decoration-dotted' : ''}">${_esc(f.nombre)}</button><b class="text-sm shrink-0 ${Math.abs(f.dif) > 0.05 ? 'text-red-600' : 'text-green-700'}">${Math.abs(f.dif) > 0.05 ? _usd(f.dif) : 'Cuadra'}</b></div>
                <p class="text-[11px] text-gray-500">Actual ${_usd(f.a)} · Prueba ${_usd(f.p)}${f.sin ? ` · <b class="text-amber-700">no está en ${f.sin === 'actual' ? 'el CXC actual' : 'la prueba'}</b>` : ''}</p>
                ${f.rev ? '<p class="text-[11px] text-amber-700 font-bold">Tiene una venta por confirmar en Resumen.</p>' : ''}
                <div class="mt-1 space-y-0.5">${f.det.slice(0, 10).map(d => `<p class="text-xs text-gray-700">${linea(d, f.k)}</p>`).join('')}${f.det.length > 10 ? `<p class="text-[11px] text-gray-500">y ${f.det.length - 10} más</p>` : ''}</div>
                ${Math.abs(f.dif) > 0.05 ? `<div class="text-right"><button data-a="omitir" data-k="${_esc(f.ko)}" data-n="${_esc(f.nombre)}" class="text-[11px] font-bold text-gray-600 underline">No es una deuda: omitir</button></div>` : ''}</div>`).join('') || _tarj('<p class="text-sm text-green-700 font-bold text-center">Todos los clientes cuadran.</p>')}
            ${hist.length ? _tarj(`${_tit('Resultado de cada día')}<div class="mt-2">${hist.map(d => { const x = _dias.get(d).comp; return `<div class="flex justify-between text-xs py-1 border-b border-gray-100"><span>${_f(d)}</span><span>${x.iguales} de ${x.total} cuadran</span><b>${_usd(x.prueba - x.actual)}</b></div>`; }).join('')}</div>`) : ''}`;
    }

    // ─────────── Ajustes ───────────
    function _vistaAjustes() {
        const v = Object.entries(_est.vinculos || {}).filter(([, k]) => k), om = _listaOmit(), corr = _listaCorr();
        return `${_tarj(`${_tit('Clientes omitidos', 'Cuentas que no son deudas: no suman en la deuda total, en la comparación ni en el Excel')}
                <div class="mt-2">${om.map(o => _filaOmit(o, true)).join('') || '<p class="text-xs text-gray-500">Ninguno todavía.</p>'}</div>
                <div class="mt-3">${_campo('caOmBuscar', 'Agregar un cliente', 'placeholder="Escriba el nombre" autocomplete="off"', 'search')}<div id="caOmLista" class="space-y-1 mt-1"></div></div>`)}
            ${_tarj(`${_tit(`Correcciones a movimientos viejos (${corr.length})`, 'Del CXC con el que empezó la prueba. Para corregir otro, abra la cuenta del cliente y toque Corregir')}
                <div class="mt-2">${corr.map(x => `<div class="flex justify-between gap-2 py-1.5 border-b border-gray-100 text-xs"><div class="min-w-0"><p class="font-bold text-gray-800">${_esc(x.cliente)}</p><p class="text-gray-700">${_txMov(x.o)} → ${x.t ? _txMov(x.t) : 'eliminado'}</p><p class="text-[11px] text-gray-500">${_esc(x.z.motivo)} · ${_esc(x.z.por)}, ${_f(_isoVE(x.z.ms))}</p></div><div class="text-right shrink-0"><b class="${_color(x.efecto)}">${_signo(x.efecto)}</b><br><button data-a="corregir" data-k="${_esc(x.k)}" data-i="${x.i}" class="text-[11px] font-bold text-[#16305C] underline">Abrir</button></div></div>`).join('') || '<p class="text-xs text-gray-500">Ninguna todavía.</p>'}</div>`)}
            ${_tarj(`${_tit('Vendedores que entran al corte', 'El cambio vale para los próximos cortes')}${_listaVendedores(new Set(_est.excluidos || []))}<div class="mt-2">${_btn('guardarVend', 'Guardar')}</div>`)}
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
        _panel('¿Cuál es en el CXC?', m.nombreApp || m.cliente, `<input id="caElegir" data-dia="${dia}" data-id="${_esc(id)}" type="search" autocomplete="off" placeholder="Escriba el nombre como sale en el CXC" class="w-full border border-gray-300 rounded-lg p-2 text-base outline-none focus:border-[#16305C]"><div id="caElegirLista" class="space-y-1 mt-2"></div>`);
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
            const filas = vs.flatMap(v => v.productos || []).map(p => { const q = p.cantidadVendida || {}, pr = p.precios || {}; return `<tr class="border-b border-gray-100"><td class="py-1 pr-2">${_esc(p.presentacion)} <span class="text-gray-400">${_esc(p.marca || '')}</span></td><td class="py-1 pr-2 whitespace-nowrap">${_esc([q.cj && `${q.cj} cj`, q.paq && `${q.paq} paq`, q.und && `${q.und} und`].filter(Boolean).join(' '))}</td><td class="py-1 text-right">${_usd((pr.cj || 0) * (q.cj || 0) + (pr.paq || 0) * (q.paq || 0) + (pr.und || 0) * (q.und || 0))}</td></tr>`; }).join('');
            cuerpo.innerHTML = `<p class="text-xs text-gray-600 mb-2">${_f(m.fecha)} · ${_esc(m.vend)} · cierre del ${_f(_isoVE(_ms(s.data().fecha)))}</p><table class="w-full text-xs">${filas}</table>
                <div class="flex justify-between font-bold mt-2"><span>Total</span><span>${_usd(r2(m.monto + (m.ret || 0)))}</span></div>${_vacTxt(m.vac) ? `<p class="text-xs text-gray-600 mt-1">Vacíos: ${_vacTxt(m.vac)}</p>` : ''}`;
        } catch (e) { console.error(e); const x = document.getElementById('caPanelCuerpo'); if (x) x.innerHTML = '<p class="text-sm text-red-600">No se pudo leer el cierre. Revise la conexión.</p>'; }
    }


    // ═══════════════════════════ EXCEL CON EL FORMATO DEL CXC ═══════════════════════════
    // Primera hoja con la relación de deudores y una hoja por cliente, como el archivo
    // que se sube al CXC. Los totales van con fórmula, para poder seguir trabajándolo.
    const PRECIO_VACIO = [7.99, 12.28, 12.4];      // los de la primera hoja del CXC original
    const _fEx = (iso) => iso ? new Date(iso + 'T00:00:00Z') : null;
    // Vendedor de la cuenta: el del archivo, el último que le vendió o el de su ruta
    function _vendedorDe(c) {
        if (c.base && c.base.vd) return c.base.vd;
        const m = [...c.movs].reverse().find(x => x.org === 'cierre' && x.vend);
        const app = _clientesApp.find(a => (_est.vinculos || {})[a.id] === c.k) || _clientesApp.find(a => _clave(a.nombre) === c.k);
        const u = app && app.ruta && _usuarios.find(x => x.ruta === app.ruta && x.rol !== 'admin');
        return u ? u.nombre.toUpperCase() : (m ? m.vend.toUpperCase() : '');
    }
    async function _armarExcel(hasta) {
        await window.cargarLibreria('exceljs');
        const cuentas = _vivas(_calcular(hasta || undefined)).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
        const fecha = hasta || _hoy(), tasa = await _tasaDe(fecha);
        const wb = new window.ExcelJS.Workbook(); wb.created = new Date();
        const fino = { style: 'thin' }, borde = { top: fino, left: fino, bottom: fino, right: fino };
        const pinta = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
        const VERDE = pinta('FF8ED973'), VERDE2 = pinta('FF92D050'), AZ = pinta('FF00AFEF'), GRIS = pinta('FFD9D9D9'), ROJO = pinta('FFFFC6CE'), CONSIG = pinta('FFC6EFCE');
        const L = { name: 'Aptos Narrow', size: 11, color: { argb: 'FF000000' } }, FE = 'd/m/yyyy;@', USD = '_("$"* #,##0.00_);_("$"* -#,##0.00;_("$"* "-"??_);_(@_)', NUM = '#,##0.00;-#,##0.00;"-"';
        const est = (o) => ({ font: L, ...o }), al = (h, x) => ({ horizontal: h, vertical: 'middle', ...x });
        const pon = (ws, r, c, v, st) => { const x = ws.getCell(r, c); if (v !== undefined && v !== null) x.value = v; if (st) x.style = st; return x; };

        // Nombres de hoja: máximo 31 letras, sin signos especiales y sin repetir
        const usados = new Set(['cxc', 'ventas']), hoja = new Map();
        cuentas.forEach(c => {
            const b = c.nombre.replace(/[\\/?*[\]:']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31).trim() || 'CLIENTE'; let n = b, i = 2;
            while (usados.has(n.toLowerCase())) { const s = ` (${i++})`; n = b.slice(0, 31 - s.length) + s; }
            usados.add(n.toLowerCase()); hoja.set(c.k, n);
        });

        // ── Primera hoja ──
        const w = wb.addWorksheet('CXC', { pageSetup: { paperSize: 5, fitToPage: true, fitToWidth: 1, fitToHeight: 0 }, views: [{ state: 'frozen', ySplit: 9 }] });
        [5, 42, 40, 16, 14, 14, 14, 15, 14, 14].forEach((n, i) => { w.getColumn(i + 1).width = n; });
        const T1 = est({ alignment: al('left') }), TB = est({ alignment: al('left'), border: borde }), TC = est({ alignment: al('center'), border: borde });
        pon(w, 1, 3, 'DISTRIBUIDORA CASTILLO YAÑEZ C.A', T1); pon(w, 2, 3, 'J-40214875-5', T1); pon(w, 3, 3, 'CEP 22405697', T1); pon(w, 4, 3, 'V72151 ZONA 1728 INICIO RUTA 4-6-2025', T1);
        pon(w, 5, 3, _fEx(fecha), est({ alignment: al('left'), numFmt: FE }));
        [['F', 'FACTURA'], ['T', 'TRANSFERENCIA'], ['E', 'EFECTIVO'], ['P', 'PRESTADO'], ['O', 'OBSEQUIO']].forEach(([a, b], i) => { pon(w, i + 1, 7, a, TC); pon(w, i + 1, 8, b, TB); });
        pon(w, 1, 9, _fEx(fecha), est({ alignment: al('right'), numFmt: FE }));
        pon(w, 3, 9, 'BCV', T1); if (tasa) pon(w, 4, 9, tasa, est({ alignment: al('right'), numFmt: '0.0000' }));
        const F0 = 10, F1 = F0 + cuentas.length - 1, suma = (col, res) => ({ formula: `SUM(${col}${F0}:${col}${F1})`, result: res });
        const vt = [0, 1, 2].map(i => cuentas.reduce((s, c) => s + c.vac[i], 0)), deuda = r2(cuentas.reduce((s, c) => s + c.saldo, 0)), rt = r2(cuentas.reduce((s, c) => s + c.ret, 0));
        const D = (n, f, h) => est({ alignment: al(h || 'right'), border: borde, numFmt: n, ...(f ? { fill: f } : {}) });
        pon(w, 6, 2, 'TOTAL', TB); pon(w, 6, 3, null, TB); pon(w, 6, 4, suma('D', deuda), D(NUM, VERDE2));
        ['E', 'F', 'G'].forEach((col, i) => { pon(w, 6, 5 + i, { formula: `${col}7*${col}9`, result: r2(vt[i] * PRECIO_VACIO[i]) }, D('"$"#,##0.00;"$"-#,##0.00', i ? AZ : null)); });
        pon(w, 6, 8, { formula: 'E6+F6+G6', result: r2(vt.reduce((s, n, i) => s + n * PRECIO_VACIO[i], 0)) }, D(NUM, VERDE2));
        pon(w, 7, 2, 'SUB TOTAL', TC); pon(w, 7, 3, null, TB); pon(w, 7, 4, null, TB);
        ['E', 'F', 'G'].forEach((col, i) => pon(w, 7, 5 + i, suma(col, vt[i]), D('0', i ? AZ : null)));
        pon(w, 7, 8, suma('H', rt), D('#,##0.00'));
        pon(w, 8, 2, 'DEUDOR', TC); pon(w, 8, 3, null, TB);
        ['MONTO', 'VACIO 1/4', 'VACIO 355', 'VACIO 1.25', 'RETENCION', 'VENDEDOR', 'ULTIMO P O C'].forEach((t, i) => pon(w, 8, 4 + i, t, est({ alignment: al('left'), border: borde, ...(i === 2 || i === 3 ? { fill: AZ } : {}) })));
        pon(w, 9, 2, 'RAZON SOCIAL', TB); pon(w, 9, 3, 'NOMBRE CLIENTE', TB); PRECIO_VACIO.forEach((p, i) => pon(w, 9, 5 + i, p, D('"$"0.00', i ? AZ : null)));
        const sA = D('0', null, 'center'), sB = est({ alignment: al('left'), border: borde, font: { ...L, color: { argb: 'FF1F5E85' }, underline: true } }), sD = D(NUM, VERDE), sE = D('0'), sF = D('0', AZ), sH = D(NUM), sJ = D(FE, null, 'center'), sJr = est({ alignment: al('center'), border: borde, numFmt: FE, fill: ROJO, font: { ...L, color: { argb: 'FF9C0006' } } });
        cuentas.forEach((c, i) => {
            const r = F0 + i, q = `'${hoja.get(c.k)}'!`, ult = [...(c.base ? c.base.x.map(t => t.d) : []), ...c.movs.filter(m => m.monto || m.ret).map(m => m.fecha)].filter(Boolean).sort().pop();
            pon(w, r, 1, i + 1, sA); pon(w, r, 2, { text: c.nombre, hyperlink: `#${q}A1` }, sB); pon(w, r, 3, c.persona || '', TB);
            pon(w, r, 4, { formula: `${q}C3`, result: c.saldo }, sD);
            ['D', 'E', 'F'].forEach((col, j) => pon(w, r, 5 + j, { formula: `${q}${col}3`, result: c.vac[j] }, j ? sF : sE));
            pon(w, r, 8, { formula: `${q}G3`, result: c.ret }, sH); pon(w, r, 9, _vendedorDe(c), TB);
            pon(w, r, 10, _fEx(ult), ult && _difDias(fecha, ult) > 7 ? sJr : sJ);
        });

        // ── Una hoja por cliente ──
        const cT = est({ alignment: al('left') }), tot = (n, h) => D(n, VERDE, h), enc = (f) => est({ alignment: al('center', { wrapText: true }), border: borde, ...(f ? { fill: f } : {}) });
        const dF = D(FE), dT = D('@', null, 'left'), dM = D(USD), dV = D('0'), dFc = D(FE, CONSIG), dTc = D('@', CONSIG, 'left'), e1 = enc(), e2 = enc(GRIS), e3 = enc(AZ), t1 = tot('@', 'left'), t2 = tot(USD), t3 = tot('0');
        cuentas.forEach(c => {
            const s = wb.addWorksheet(hoja.get(c.k), { pageSetup: { paperSize: 5, fitToPage: true, fitToWidth: 1, fitToHeight: 0 }, views: [{ state: 'frozen', ySplit: 4 }] });
            [16, 5, 17, 11, 11, 11, 13].forEach((n, i) => { s.getColumn(i + 1).width = n; });
            pon(s, 1, 1, 'CLIENTE', cT); pon(s, 1, 2, c.nombre, cT); pon(s, 2, 1, 'NOMBRE', cT); pon(s, 2, 2, c.persona || '', cT);
            const filas = [...(c.base ? c.base.x.map(t => ({ d: t.d, t: t.t, a: t.t === 'R' ? 0 : t.a, r: t.r, v: t.v || [0, 0, 0] })) : []),
                ...c.movs.map(m => ({ d: m.fecha, t: m.tipo, a: m.monto, r: m.ret, v: m.vac || [0, 0, 0] })).sort((a, b) => a.d.localeCompare(b.d))];
            const fin = 4 + filas.length + 12;
            // El CXC original puede traer un TOTALES que no es la suma exacta de sus filas
            // (centavos del redondeo o vacíos anteriores): esa diferencia queda en la fórmula.
            const total = (col, val, f) => { const dif = r2(val - filas.reduce((x, y) => x + (f(y) || 0), 0)); return { formula: `SUM(${col}5:${col}${fin})${dif ? (dif > 0 ? '+' : '') + dif : ''}`, result: val }; };
            pon(s, 3, 1, 'TOTALES', t1); pon(s, 3, 2, null, t1); pon(s, 3, 3, total('C', c.saldo, y => y.a), t2);
            ['D', 'E', 'F'].forEach((col, j) => pon(s, 3, 4 + j, total(col, c.vac[j], y => y.v[j]), t3));
            pon(s, 3, 7, total('G', c.ret, y => y.r), t2);
            ['FECHA', 'F-\nE-\nT-', 'DEUDA Y ABONOS', 'VACIO\n1/4', 'VACIO 350', 'VACIO 1.25', 'RETECION'].forEach((t, j) => pon(s, 4, j + 1, t, j < 3 ? e1 : (j === 3 ? e2 : e3)));
            s.getRow(4).height = 45;
            for (let r = 5; r <= fin; r++) {
                const y = filas[r - 5], cg = y && y.t === 'C';
                pon(s, r, 1, y ? _fEx(y.d) : null, cg ? dFc : dF); pon(s, r, 2, y ? y.t : null, cg ? dTc : dT); pon(s, r, 3, y && y.a ? y.a : null, dM);
                [0, 1, 2].forEach(j => pon(s, r, 4 + j, y && y.v[j] ? y.v[j] : null, dV)); pon(s, r, 7, y && y.r ? y.r : null, dM);
            }
        });

        // ── Ventas por día y vendedor (las tablas del final del archivo) ──
        const dias = [..._dias.keys()].filter(d => d <= fecha && _dias.get(d).corte && _dias.get(d).corte.cierres.length).sort();
        if (dias.length) {
            const v = wb.addWorksheet('VENTAS'), vend = [...new Set(dias.flatMap(d => _dias.get(d).corte.cierres.map(x => x.vend)))].sort();
            pon(v, 1, 1, 'FECHA', e1); vend.forEach((n, j) => pon(v, 1, j + 2, n.toUpperCase(), e1)); pon(v, 1, vend.length + 2, 'TOTAL', e1);
            v.getColumn(1).width = 15; [...vend, ''].forEach((n, j) => { v.getColumn(j + 2).width = 19; });
            dias.forEach((d, i) => { const cs = _dias.get(d).corte.cierres, l = vend.map(n => r2(cs.filter(x => x.vend === n).reduce((s, x) => s + x.ventas, 0))); pon(v, i + 2, 1, _fEx(d), dF); l.forEach((n, j) => pon(v, i + 2, j + 2, n || null, sH)); pon(v, i + 2, vend.length + 2, r2(l.reduce((s, n) => s + n, 0)), D(NUM, VERDE2)); });
        }
        return { wb, cuentas: cuentas.length, deuda, fecha };
    }
    const _fArch = (iso) => iso.split('-').reverse().map((n, i) => i === 2 ? n.slice(2) : +n).join('.');
    async function _bajarLibro(wb, nombre) {
        const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
        const a = document.createElement('a'); a.href = url; a.download = `${nombre}.xlsx`;
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    }

    // Conciliación en Excel: una hoja por mes con el formato del archivo original (las no
    // reportadas en amarillo) más referencia, nota y estado, y una hoja de resumen.
    async function _excelConc() {
        _showModal('Un momento', 'Preparando el Excel...', null, '', null, false);
        if (!_sinRed()) { if (_est && _est.run) await _cargarDias(); await _cargarConc(true); }
        const l = _libro().filter(_enPeriodo);
        if (!l.length) { _showModal('Sin transferencias', `No hay transferencias en el período: ${_txtPeriodo()}.`); return; }
        await window.cargarLibreria('exceljs');
        const wb = new window.ExcelJS.Workbook(), fino = { style: 'thin' }, borde = { top: fino, left: fino, bottom: fino, right: fino };
        const F = { name: 'Calibri', size: 11, color: { argb: 'FF000000' } }, N = { ...F, bold: true }, cen = { horizontal: 'center', vertical: 'middle', wrapText: true }, izq = { horizontal: 'left', vertical: 'middle', wrapText: true };
        const pinta = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } }), AM = pinta('FFFFFF00'), VE = pinta('FF92D050'), VT = pinta('FF66FF33'), GR = pinta('FFF2F2F2');
        const BS = '_ [$Bs.S-200A]* #,##0.00_ ;_ [$Bs.S-200A]* \\-#,##0.00_ ;_ [$Bs.S-200A]* "-"??_ ;_ @_ ', FE = 'd/m/yyyy', US = '#,##0.00';
        const pon = (ws, r, c, v, st) => { const x = ws.getCell(r, c); if (v !== undefined && v !== null && v !== '') x.value = v; x.style = st; };
        const S = (font, alignment, numFmt, fill) => ({ font, alignment, border: borde, ...(numFmt ? { numFmt } : {}), ...(fill ? { fill } : {}) });
        const titulo = (ws, cols, sub) => [['DISTRIBUIDORA CASTILLO YAÑEZ C.A', 16], ['J-40214875-5', 14], [sub, 14]].forEach(([t, z], i) => { ws.mergeCells(i + 1, 1, i + 1, cols); const c = ws.getCell(i + 1, 1); c.value = t; c.style = { font: { ...N, size: z }, alignment: cen }; });
        const meses = [...new Set(l.map(x => x.iso.slice(0, 7)))].sort(), varios = new Set(meses.map(m => m.slice(0, 4))).size > 1;
        meses.forEach(mes => {
            const w = wb.addWorksheet((_MESES[+mes.slice(5) - 1] + (varios ? ' ' + mes.slice(0, 4) : '')).toUpperCase(), { views: [{ state: 'frozen', ySplit: 4 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
            [12, 38, 15, 20, 13, 12, 17, 42, 34, 18, 26].forEach((n, i) => { w.getColumn(i + 1).width = n; });
            titulo(w, 6, 'CONCILIACIÓN BANCARIA'); w.getRow(4).height = 39;
            ['FECHA', 'CLIENTE', 'BANCO', 'MONTO TRANSFERENCIA', 'TASA BCV', 'DOLAR', 'REFERENCIA', 'NOTA', 'ESTADO', 'MONTADA POR', 'MONTADA EL'].forEach((t, i) => pon(w, 4, i + 1, t, S(N, cen, '', i === 5 ? VT : GR)));
            const fs = l.filter(x => x.iso.startsWith(mes)), otras = [];
            fs.forEach((x, i) => {
                const r = 5 + i, f = x.noRep ? AM : null, esBs = x.moneda === 'Bs'; if (!esBs) otras.push(r);
                pon(w, r, 1, _fEx(x.iso), S(F, cen, FE, f)); pon(w, r, 2, x.noRep ? 'NO REPORTADA' : x.cliente, S(F, cen, '', f)); pon(w, r, 3, x.banco, S(F, cen, '', f));
                pon(w, r, 4, x.bs, S(F, cen, esBs ? BS : US, f)); pon(w, r, 5, x.tasa, S(F, cen, '#,##0.0000', f));
                // DOLAR con fórmula, como el original; si no cuadra con Bs ÷ tasa (reparto o equivalente) va el monto
                pon(w, r, 6, x.tasa > 0 && Math.abs(x.bs / x.tasa - x.usd) < 0.0051 ? { formula: `D${r}/E${r}`, result: x.bs / x.tasa } : x.usd, S(F, cen, '0.00', VE));
                pon(w, r, 7, x.ref, S(F, cen, '@', f)); pon(w, r, 8, x.nota !== x.ref ? x.nota : '', S(F, izq, '', f)); pon(w, r, 9, x.estado, S(F, izq, '', f)); pon(w, r, 10, x.por, S(F, cen, '', f)); pon(w, r, 11, x.ms ? `${_f(_isoVE(x.ms))} ${_hora(x.ms)}` : '', S(F, cen, '', f));
            });
            const fin = 4 + fs.length, t = fin + 1, sumaBs = r2(fs.filter(x => x.moneda === 'Bs').reduce((s, x) => s + x.bs, 0));
            w.autoFilter = `A4:K${fin}`;
            pon(w, t, 3, 'TOTAL', S(N, cen, '', GR));
            pon(w, t, 4, { formula: otras.length ? `SUM(D5:D${fin})${otras.map(r => `-D${r}`).join('')}` : `SUBTOTAL(9,D5:D${fin})`, result: sumaBs }, S(N, cen, BS, GR));
            pon(w, t, 5, '', S(N, cen, '', GR));
            pon(w, t, 6, { formula: `SUBTOTAL(9,F5:F${fin})`, result: r2(fs.reduce((s, x) => s + x.usd, 0)) }, S(N, cen, US, VT));
        });
        // ── Resumen por día y por banco ──
        const v = wb.addWorksheet('RESUMEN', { pageSetup: { fitToPage: true, fitToWidth: 1, fitToHeight: 0 } }); [16, 17, 22, 15, 15, 15, 18, 18].forEach((n, i) => { v.getColumn(i + 1).width = n; });
        titulo(v, 8, `RESUMEN · ${_txtPeriodo().toUpperCase()}`);
        const tabla = (r0, nombre, claves, de, fmt) => {
            [nombre, 'TRANSFERENCIAS', 'BOLIVARES', 'DOLARES', 'CON CLIENTE', 'DOLARES CON CLIENTE', 'NO REPORTADAS', 'DOLARES NO REPORTADAS'].forEach((t, i) => pon(v, r0, i + 1, t, S(N, cen, '', i > 5 ? AM : GR))); v.getRow(r0).height = 32;
            claves.forEach((k, i) => {
                const q = l.filter(x => de(x) === k), nr = q.filter(x => x.noRep), con = q.filter(x => !x.noRep), u = (a) => r2(a.reduce((s, x) => s + x.usd, 0));
                [fmt ? _fEx(k) : k, q.length, r2(q.filter(x => x.moneda === 'Bs').reduce((s, x) => s + x.bs, 0)), u(q), con.length, u(con), nr.length, u(nr)].forEach((n, j) => pon(v, r0 + 1 + i, j + 1, n, S(F, cen, j === 0 ? (fmt ? FE : '') : (j === 2 ? BS : (j === 1 || j === 4 || j === 6 ? '0' : US)))));
            });
            const a = r0 + 1, b = r0 + claves.length, r = b + 1;
            pon(v, r, 1, 'TOTAL', S(N, cen, '', GR));
            for (let j = 2; j <= 8; j++) { const col = String.fromCharCode(64 + j); let res = 0; for (let k = a; k <= b; k++) res += Number(v.getCell(k, j).value) || 0; pon(v, r, j, { formula: `SUM(${col}${a}:${col}${b})`, result: r2(res) }, S(N, cen, j === 3 ? BS : (j === 2 || j === 5 || j === 7 ? '0' : US), GR)); }
            return r + 3;
        };
        const sig = tabla(5, 'FECHA', [...new Set(l.map(x => x.iso))].sort(), x => x.iso, true);
        tabla(sig, 'BANCO', [...new Set(l.map(x => x.banco || 'SIN BANCO'))].sort(), x => x.banco || 'SIN BANCO', false);
        const rango = _per.modo === 'todo' ? 'COMPLETA' : (_per.modo === 'mes' ? _nomMes(_per.d.slice(0, 7)).toUpperCase() : (_per.d === _per.h ? _fArch(_per.d) : `${_fArch(_per.d)} al ${_fArch(_per.h)}`));
        await _bajarLibro(wb, `CONCILIACION BANCARIA ${rango}`);
        const nr = l.filter(x => x.noRep);
        _showModal('Excel descargado', `${_txtPeriodo()}: <b>${l.length}</b> transferencia(s) por <b>${_usd(l.reduce((s, x) => s + x.usd, 0))}</b>, de ellas <b>${nr.length}</b> no reportada(s) por ${_usd(nr.reduce((s, x) => s + x.usd, 0))}.`);
    }

    async function _descargarExcel() {
        const hasta = _val('caExcelHasta');
        _showModal('Un momento', 'Preparando el Excel... En el teléfono puede tardar un poco.', null, '', null, false);
        await new Promise(r => setTimeout(r, 60));
        const { wb, cuentas, deuda, fecha } = await _armarExcel(hasta);
        await _bajarLibro(wb, `CXC AUTOMATICO ${_fArch(fecha)}`);
        const sin = _todosMovs().filter(m => m.est === 'revisar').length;
        const om = _listaOmit();
        _showModal('Excel descargado', `${cuentas} clientes · deuda total <b>${_usd(deuda)}</b>.${om.length ? `<br><br>No incluye ${om.length} cliente(s) omitido(s): ${om.map(o => _esc(o.n)).join(', ')}.` : ''}${sin ? `<br><br>No incluye ${sin} venta(s) que están por confirmar en Resumen.` : ''}`);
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
        seccion: (d) => { _irA(d.k); if (d.k === 'conc') _leerConcFresca(); },
        tab: (d) => { if (_seccion !== 'cuentas') { _seccion = 'cuentas'; _pintarCab(); } _tab = d.k; _diaAbierto = null; _pintar(); },
        actualizar: () => _actualizar(),
        cerrarPanel: () => _cerrarPanel(),
        cancelarBase: () => { _nuevaBase = null; _pintar(); },
        iniciar: () => (_est && _est.run) ? _showModal('Reiniciar la prueba', 'La prueba actual dejará de mostrarse y empezará otra con el archivo nuevo. ¿Continuar?', () => setTimeout(_iniciarPrueba, 50), 'Sí, reiniciar') : _iniciarPrueba(),
        cuenta: (d) => { _verViejos = { k: d.k, n: 40 }; _panelCuenta(d.k); },
        masViejos: (d) => { const y = document.getElementById('caPanelCuerpo').scrollTop; _verViejos = { k: d.k, n: (_verViejos.k === d.k ? _verViejos.n : 40) + 100 }; _panelCuenta(d.k); document.getElementById('caPanelCuerpo').scrollTop = y; },
        // Movimientos viejos
        corregir: (d) => _panelCorregir(d.k, +d.i),
        guardarViejo: async (d) => {
            const x = _leerCorreccion(), motivo = _val('caVjMotivo'), y = _filasViejas(d.k)[+d.i];
            if (!x.d || x.d > _hoy()) { _showModal('Fecha no válida', 'Indique la fecha del movimiento. No puede ser futura.'); return; }
            if (!x.a && !x.r && !x.v.some(Boolean)) { _showModal('Falta el monto', 'Indique el monto. Si el movimiento no debe estar, use Eliminar.'); return; }
            const v = (t) => [0, 1, 2].map(j => (t.v && Number(t.v[j])) || 0).join();
            if (y.t && x.d === y.t.d && x.t === y.t.t && x.a === y.t.a && x.r === r2(y.t.r) && v(x) === v(y.t)) { _showModal('Sin cambios', 'No cambió ningún dato del movimiento.'); return; }
            if (!motivo) { _showModal('Falta el motivo', 'Escriba el motivo, para saber después por qué se corrigió.'); return; }
            if (!_exigeRed()) return;
            await _guardarCorreccion(d.k, +d.i, 'editado', x, motivo);
        },
        eliminarViejo: (d) => {
            const y = _filasViejas(d.k)[+d.i], motivo = _val('caVjMotivo');
            if (!motivo) { _showModal('Falta el motivo', 'Escriba el motivo, para saber después por qué se eliminó.'); return; }
            if (!_exigeRed()) return;
            const c = _cuentas.get(d.k), queda = r2(c.saldo - _enDeuda(y.t));
            _siYNo('Eliminar movimiento viejo', `<div class="text-left text-sm">${_txMov(y.t)}, de <b>${_esc(c.nombre)}</b>.<br><br>Deuda: ${_usd(c.saldo)} → <b>${_usd(queda)}</b>. Queda tachado en la cuenta y se puede restaurar.</div>`, () => _guardarCorreccion(d.k, +d.i, 'eliminado', null, motivo), 'Sí, eliminar');
        },
        originalViejo: (d) => { if (!_exigeRed()) return; _siYNo('Dejar como vino', `El movimiento vuelve a quedar como estaba en el CXC cargado: ${_txMov(_filasViejas(d.k)[+d.i].o)}.`, () => _guardarCorreccion(d.k, +d.i, 'original', null, 'Se dejó como vino en el archivo'), 'Sí, dejarlo'); },
        // Clientes omitidos
        omitir: (d) => _panelOmitir(d.k, d.n || d.k, d.dia, d.id),
        guardarOmitir: async (d) => {
            const motivo = _val('caOmMotivo'), detalle = _val('caOmDetalle');
            if (motivo === 'Otro' && !detalle) { _showModal('Falta el detalle', 'Escriba por qué se omite este cliente.'); return; }
            if (!_exigeRed()) return;
            // Si venía de un caso sin responder, la venta queda en su propia cuenta
            if (d.id) { const m = _mov(d.dia, d.id); if (m.clave !== d.k || m.est === 'revisar') await _asignarCuenta(m, d.k, d.n); }
            const o = { n: d.n, motivo, detalle, por: _yo(), ms: Date.now() };
            await _setDoc(_refEstado(), { omitidos: { [d.k]: o } }, { merge: true });
            _est.omitidos = { ...(_est.omitidos || {}), [d.k]: o };
            await _notaOmitir(d.n, `No se toma en cuenta en la deuda total ni en la comparación. Motivo: ${_porQue(o)}.`);
            _recalcular(); _comparacion = null; _cerrarPanel(); _pintar();
        },
        incluirCliente: (d) => {
            const o = _omit(d.k); if (!o) return;
            if (!_exigeRed()) return;
            const abierto = !!document.getElementById('caPanel');
            _siYNo('Volver a incluir', `<b>${_esc(o.n)}</b> volverá a sumar en la deuda total, en la comparación y en el Excel.`, async () => {
                await _setDoc(_refEstado(), { omitidos: { [d.k]: null } }, { merge: true });
                _est.omitidos = { ..._est.omitidos, [d.k]: null };
                await _notaOmitir(o.n, 'Se vuelve a tomar en cuenta en la deuda total y en la comparación.');
                _recalcular(); _comparacion = null; _pintar(); if (abierto) _panelCuenta(d.k);
            }, 'Sí, incluirlo');
        },
        verVenta: (d) => _panelVenta(d.dia, d.id),
        abrirDia: (d) => { _diaAbierto = d.dia; _pintar(); window.scrollTo(0, 0); },
        cerrarDia: () => { _diaAbierto = null; _pintar(); },
        mesCal: (d) => { _mesCal = d.m; _pintar(); },
        corteYa: () => _pedirCorteManual(),
        excel: () => _descargarExcel(),
        // Conciliación
        traerConc: () => _traerConc(),
        concAplicar: (d) => { _concSel = { key: d.key, k: '' }; _panelConc(); },
        concCliente: (d) => { _concSel.k = d.k; _panelConc(); },
        concGuardar: () => _guardarConcAplicada(),
        nrNueva: () => _panelNR(''),
        nrEditar: (d) => _panelNR(d.id),
        nrGuardar: (d) => _guardarNR(d.id),
        nrBorrar: (d) => _borrarNR(d.id),
        perCal: () => { _per.abierto = !_per.abierto; _pintar(); },
        perMes: (d) => { _per.vista = d.m; if (_per.modo === 'mes') _fijarPeriodo('mes', `${d.m}-01`); _pintar(); },
        perDia: (d) => { _tocarDia(d.d); _pintar(); },
        concExcel: () => _excelConc(),
        comparar: () => { _comparacion = null; _pintar(); },
        // Pagos
        clientePago: (d) => { _pagoCliente = d.k; _refrescarPago(false); document.getElementById('caPagoMonto')?.focus(); },
        quitarClientePago: () => { _pagoCliente = null; _refrescarPago(false); document.getElementById('caPagoBuscar')?.focus(); },
        pagarA: (d) => { _cerrarPanel(); _pagoCliente = d.k; _seccion = 'cuentas'; _tab = 'pagos'; _pintarCab(); _pintar(); window.scrollTo(0, 0); },
        guardarPago: () => _guardarPago(),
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
        restaurar: async (d) => {
            const m = _mov(d.dia, d.id), k = document.getElementById('caPanel') ? m.clave : null;
            if (m.conc) await _cargarConc();
            const cr = m.conc && _cruzarConc().porClave.get(m.conc), otra = cr && cr.movs.length && _resta(cr) - (m.concU || -m.monto) < -0.02 ? cr.movs[0] : null;
            if (otra) { _showModal('No se puede restaurar', `Esa transferencia de la conciliación ya se aplicó a <b>${_esc(otra.cliente)}</b>. Anule primero ese pago.`); return; }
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
        else if (['caPagoMonto', 'caPagoTasa', 'caPagoEquiv', 'caPagoRef'].includes(id)) { clearTimeout(_espera); _espera = setTimeout(_calcularPago, 200); }
        else if (['caNrMonto', 'caNrTasa', 'caNrRef'].includes(id)) { clearTimeout(_espera); _espera = setTimeout(_calcularNR, 200); }
        else if (id === 'caConcMonto') _calcularConc();
        else if (id === 'caConcRef') { _concSel.ref = v; clearTimeout(_espera); _espera = setTimeout(_calcularConc, 200); }
        else if (id === 'caConcCliente') document.getElementById('caConcOpc').innerHTML = _opciones(v, 'concCliente');
        else if (id === 'caConcBuscar') { _concBusca = v; clearTimeout(_espera); _espera = setTimeout(() => { const l = document.getElementById('caConcLista'); if (l) l.innerHTML = _filasConc(); }, 200); }
        else if (id === 'caOmBuscar') document.getElementById('caOmLista').innerHTML = _opciones(v, 'omitir');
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
        } else if (id === 'caVjTipo') {
            const q = _SUBE[e.target.value]; if (q) document.getElementById('caVjEfecto').value = String(q);
            document.getElementById('caVjRetCaja').classList.toggle('hidden', e.target.value === 'R');
        } else if (id === 'caPagoMedio') { _formPago.medio = e.target.value; _refrescarPago(); }
        else if (id === 'caPagoFecha') { _formPago.fecha = e.target.value; _refrescarPago(); }
        else if (id === 'caSoloDeuda') { _soloDeuda = e.target.checked; document.getElementById('caLista').innerHTML = _filasClientes(); }
        else if (id === 'caConcFiltro') { _concFiltro = e.target.value; document.getElementById('caConcLista').innerHTML = _filasConc(); }
        else if (id === 'caPerModo') { _fijarPeriodo(e.target.value, _per.d || _hoy()); _per.abierto = e.target.value !== 'todo'; _pintar(); }
        else if (id === 'caNrFecha') _tasaNR();
        else if (id === 'caConcArchivo') {
            const files = [...e.target.files]; e.target.value = ''; if (!files.length) return;
            try { await _subirConc(files); } catch (err) { console.error('CXC Automático: no se pudo leer la conciliación.', err); _showModal('Error', `No se pudo leer la conciliación: ${_esc(err.message || err)}`); }
        } else if (id === 'caFiltroComp') { _filtroComp = e.target.value; _pintar(); }
    }
})();
