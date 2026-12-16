// ═══════════════════════════════════════════════════════════════════════════
// CRÉDITO — Bloqueo de ventas a clientes con deuda atrasada
// ═══════════════════════════════════════════════════════════════════════════
// No se permite registrar una venta nueva (Venta Directa) ni tomar un pedido
// nuevo (Pre-Venta) a un cliente que, según el CXC cargado:
//   1. tiene una factura pendiente con 15 días o más desde su emisión, o
//   2. tiene 2 o más facturas pendientes emitidas después de su último pago
//      (acumuló facturas sin hacer ningún abono desde entonces).
//
// Cómo se calcula (con el CXC, igual que Gestión CXC):
//   · Deuda del cliente = saldo del CXC menos las consignaciones.
//   · Los pagos se aplican a las facturas más viejas primero; quedan pendientes
//     las más recientes que suman la deuda (la más vieja puede estar abonada).
//   · Pago = transferencia o efectivo (T / E en el CXC). Las retenciones,
//     descuentos y consignaciones no cuentan como abono.
//   · Saldos pendientes menores a $1 se ignoran (redondeos).
//
// Autorización: si el cliente paga en el momento (abono o pago total), el
// vendedor o el administrador pueden autorizar la venta indicando qué recibió
// y el monto. Cada autorización queda registrada en 'credito_autorizaciones'.
//
// Bloqueo total: con 3 o más facturas acumuladas sin ningún pago no se puede
// vender ni tomar pedido (nadie puede autorizarlo) hasta que se actualice el CXC.
//
// Excepciones por cliente (Gestión CXC → cliente → Plazo de crédito), guardadas
// en config/credito_clientes:
//   · plazo 21 días o 1 mes: la regla 1 usa ese plazo en vez de 15 días.
//   · sinAcumuladas: no se aplica la regla 2 ni el bloqueo total por facturas
//     acumuladas (la regla 1 sí).
//
// Si el CXC no está disponible o el cliente no aparece en el CXC, NO se bloquea.
// Editar una venta o un pedido que ya existe no pasa por esta revisión.
// ═══════════════════════════════════════════════════════════════════════════
(function () {
    'use strict';

    const DIAS_LIMITE = 15;        // días desde la emisión de la factura
    const FACTURAS_LIMITE = 2;     // facturas pendientes acumuladas después del último pago
    const FACTURAS_BLOQUEO_TOTAL = 3; // con esta cantidad ya no se puede autorizar
    const VIGENCIA_AUTORIZACION_MS = 12 * 3600000; // una autorización vale para ese cliente durante 12 horas en este equipo
    const MONTO_MINIMO = 1;        // se ignoran saldos menores (centavos de redondeo)
    const ESPERA_MAXIMA_MS = 8000;  // si el CXC no carga en este tiempo, no se bloquea
    const DIA = 86400000;

    const _esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const _norm = (s) => String(s || '').replace(/[ ​‌‍﻿\t]/g, ' ').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
    const _fmtUSD = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const _fmtFecha = (d) => d ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` : '';
    const _hoy0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
    function _fechaTx(s) {
        const m = String(s || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
        if (!m) return null;
        let a = +m[3]; if (a < 100) a += 2000;
        return new Date(a, +m[2] - 1, +m[1]);
    }
    function _puntaje(a, b) {
        const x = _norm(a), y = _norm(b);
        if (!x || !y) return 0;
        if (x === y) return 100;
        if (x.includes(y) || y.includes(x)) return Math.min(x.length, y.length) >= 8 ? 80 : 0;
        const tx = x.split(' ').filter(t => t.length > 2), ty = y.split(' ').filter(t => t.length > 2);
        if (!tx.length || !ty.length) return 0;
        const r = tx.filter(t => ty.includes(t)).length / Math.max(tx.length, ty.length);
        return r >= 0.7 ? Math.round(r * 70) : 0;
    }
    const _esAdmin = () => !!(window.esAdmin && window.esAdmin());

    let _db = null, _collection = null, _addDoc = null, _userId = null, _doc = null, _getDoc = null;
    window.initCredito = function (deps) {
        _db = deps.db; _collection = deps.collection; _addDoc = deps.addDoc; _userId = deps.userId;
        _doc = deps.doc; _getDoc = deps.getDoc;
    };
    const _clave = (nombreCXC) => (_norm(nombreCXC).replace(/ /g, '_') || 'sin_nombre').slice(0, 300);   // igual que Gestión CXC

    // Excepciones por cliente (plazo y facturas acumuladas). Si no cargan a tiempo
    // se usa lo último leído (o ninguna excepción).
    let _excepciones = {};
    async function _cargarExcepciones() {
        if (!_db || !_doc || !_getDoc) return _excepciones;
        try {
            const pub = (window.AppConfig && window.AppConfig.PUBLIC_DATA_ID) || '';
            const lectura = _getDoc(_doc(_db, `artifacts/${pub}/public/data/config`, 'credito_clientes'))
                .then(s => { _excepciones = (s.exists() && s.data().clientes) || {}; return _excepciones; })
                .catch(() => _excepciones);
            return await Promise.race([lectura, new Promise(r => setTimeout(() => r(_excepciones), 4000))]);
        } catch (e) { return _excepciones; }
    }
    const _autorizados = new Map();   // clienteId|nombre → fecha de la autorización (en este equipo)
    const _claveAut = (c) => c.id || _norm(c.nombreComercial);

    // Busca al cliente de la app en el CXC. Se exige una coincidencia clara:
    // ante la duda no se bloquea a nadie.
    function _buscarEnCXC(cliente, lista) {
        const nc = _norm(cliente.nombreComercial), np = _norm(cliente.nombrePersonal);
        let mejor = null, pm = 0;
        lista.forEach(c => {
            let p = 0;
            if (nc && _norm(c.name) === nc) p = 100;
            else {
                p = _puntaje(cliente.nombreComercial, c.name);
                if (p < 90 && np && _norm(c.personName) === np && _puntaje(cliente.nombreComercial, c.name) >= 40) p = 90;
            }
            if (p > pm) { pm = p; mejor = c; }
        });
        return pm >= 80 ? mejor : null;
    }

    // Facturas pendientes del cliente del CXC (de la más vieja a la más nueva)
    function _pendientes(c) {
        const txs = c.transactions || [];
        const consignado = txs.filter(t => t.type === 'C').reduce((s, t) => s + (t.amount || 0), 0);
        const deuda = Math.round(((c.amount || 0) - consignado) * 100) / 100;
        const facturas = txs.map((t, i) => ({ t, i, f: _fechaTx(t.date) }))
            .filter(x => x.t.type === 'F' && (x.t.amount || 0) > 0 && x.f)
            .sort((a, b) => (b.f - a.f) || (b.i - a.i));
        const abiertas = [];
        let resta = deuda;
        for (const x of facturas) {
            if (resta <= 0.009) break;
            const toma = Math.min(x.t.amount, resta);
            abiertas.push({ fecha: x.f, monto: toma, total: x.t.amount, abonada: toma < x.t.amount - 0.009 });
            resta -= toma;
        }
        if (resta > 0.009) {
            const primera = txs.map(t => _fechaTx(t.date)).filter(Boolean).sort((a, b) => a - b)[0] || null;
            abiertas.push({ fecha: primera, monto: resta, total: resta, saldoAnterior: true });
        }
        abiertas.sort((a, b) => (a.fecha || 0) - (b.fecha || 0));
        // Fecha del último pago (transferencia o efectivo)
        let ultimoPago = null;
        txs.forEach(t => {
            const tipo = String(t.type || '').trim().toUpperCase();
            if (!(tipo.startsWith('T') || tipo.startsWith('E')) || !Math.abs(t.amount || 0)) return;   // en el CXC los pagos vienen en negativo
            const f = _fechaTx(t.date);
            if (f && (!ultimoPago || f > ultimoPago)) ultimoPago = f;
        });
        return { deuda, ultimoPago, abiertas: abiertas.filter(a => a.monto >= MONTO_MINIMO) };
    }

    // Evalúa la regla. Devuelve { bloqueado, motivos, deuda, cxc, fechaCXC } o null si no hay datos.
    function evaluarConLista(cliente, lista, hoy, excepciones) {
        if (!cliente || !lista || !lista.length) return null;
        const c = _buscarEnCXC(cliente, lista);
        if (!c) return null;
        const hoy0 = hoy || _hoy0();
        const ex = (excepciones || _excepciones || {})[_clave(c.name)] || {};
        const limiteDias = Math.max(DIAS_LIMITE, Number(ex.plazo) || 0);   // plazo de 21 días / 1 mes
        const sinAcumuladas = ex.sinAcumuladas === true;
        const { deuda, abiertas, ultimoPago } = _pendientes(c);
        abiertas.forEach(a => { a.dias = a.fecha ? Math.round((hoy0 - a.fecha) / DIA) : 9999; });
        const viejas = abiertas.filter(a => a.saldoAnterior || a.dias >= limiteDias);
        // Facturas pendientes emitidas después del último pago (o todas, si nunca pagó)
        const sinAbono = abiertas.filter(a => !a.saldoAnterior && (!ultimoPago || a.fecha > ultimoPago));
        const motivos = [];
        if (viejas.length) motivos.push({ tipo: 'antiguedad', facturas: viejas });
        if (!sinAcumuladas && sinAbono.length >= FACTURAS_LIMITE) motivos.push({ tipo: 'sinAbono', facturas: sinAbono });
        const total = !sinAcumuladas && sinAbono.length >= FACTURAS_BLOQUEO_TOTAL;
        return { bloqueado: motivos.length > 0, total, motivos, deuda, abiertas, ultimoPago, cxc: c, limiteDias, sinAcumuladas };
    }

    // Lista del CXC. Si el equipo ya la tiene, se usa de inmediato y en segundo
    // plano se revisa si hay una más nueva (para la próxima venta). Si no la
    // tiene, se espera a que cargue, como máximo ESPERA_MAXIMA_MS.
    async function _listaCXC() {
        const m = window.cxcModule;
        if (!m || !m.obtenerClientesCXC) return [];
        const local = m.getClientesCXCCargados ? m.getClientesCXCCargados() : null;
        const carga = m.obtenerClientesCXC({ actualizar: true }).catch(() => []);
        if (local && local.length) return local;
        const limite = new Promise(r => setTimeout(() => r(null), ESPERA_MAXIMA_MS));
        const lista = await Promise.race([carga, limite]);
        return lista || [];
    }

    async function evaluar(cliente) {
        try {
            const [lista, ex] = await Promise.all([_listaCXC(), _cargarExcepciones()]);
            const r = evaluarConLista(cliente, lista, null, ex);
            if (r) r.fechaCXC = window.cxcModule && window.cxcModule.fechaDatosCXC ? window.cxcModule.fechaDatosCXC() : null;
            return r;
        } catch (e) {
            console.warn('Crédito: no se pudo evaluar al cliente.', e);
            return null;
        }
    }

    function _htmlAviso(cliente, r, puedeAutorizar) {
        const fila = (a) => `<li class="flex justify-between gap-3 py-0.5"><span>${a.saldoAnterior ? 'Saldo anterior' : 'Factura del ' + _fmtFecha(a.fecha)}${a.abonada ? ' <span class="text-gray-500">(con abono)</span>' : ''}${a.saldoAnterior ? '' : ` · <b>${a.dias} días</b>`}</span><span class="font-semibold tabular-nums">$${_fmtUSD(a.monto)}</span></li>`;
        const bloques = r.motivos.map(m => m.tipo === 'antiguedad'
            ? `<p class="font-semibold text-red-700 mt-2">Tiene deuda de ${r.limiteDias || DIAS_LIMITE} días o más${(r.limiteDias || DIAS_LIMITE) > DIAS_LIMITE ? ' (su plazo de crédito)' : ''}:</p><ul class="text-sm">${m.facturas.map(fila).join('')}</ul>`
            : `<p class="font-semibold text-red-700 mt-2">Acumuló ${m.facturas.length} facturas sin hacer ningún abono${r.ultimoPago ? ` (último pago: ${_fmtFecha(r.ultimoPago)})` : ' (no tiene pagos registrados)'}:</p><ul class="text-sm">${m.facturas.map(fila).join('')}</ul>`).join('');
        return `
            <div class="text-left text-sm">
                <p><b>${_esc(cliente.nombreComercial || 'Este cliente')}</b> no puede recibir ventas nuevas por ahora.</p>
                <div class="mt-1 bg-red-50 border border-red-200 rounded-lg p-3">${bloques}
                    <p class="mt-2 pt-2 border-t border-red-200 flex justify-between"><span>Deuda total</span><b class="tabular-nums">$${_fmtUSD(r.deuda)}</b></p>
                </div>
                <p class="text-xs text-gray-500 mt-2">Según el CXC${r.fechaCXC ? ` cargado el ${_fmtFecha(r.fechaCXC)}` : ''}. Si el cliente ya pagó, debe enviar el comprobante a administración para que se actualice el CXC.</p>
                ${r.total
                    ? `<p class="text-sm font-bold text-red-800 bg-red-100 rounded p-2 mt-2">Con ${FACTURAS_BLOQUEO_TOTAL} o más facturas sin ningún pago no se puede despachar mercancía hasta que se actualice el CXC.</p>`
                    : (puedeAutorizar ? '<p class="text-xs text-blue-800 bg-blue-50 rounded p-2 mt-2">Si el cliente está pagando ahora (abono o pago total), puede autorizar la venta registrando el pago recibido.</p>' : '')}
            </div>`;
    }

    // Revisa al cliente antes de una venta o un pedido nuevo.
    // Devuelve true si se puede continuar.
    async function verificar(cliente, contexto) {
        if (!cliente) return true;
        const modal = document.getElementById('modalContainer');
        let mostrado = false;
        const t = setTimeout(() => {
            if (!window.showModal) return;
            window.showModal('Verificando crédito', `<p class="text-sm">Revisando la cuenta de <b>${_esc(cliente.nombreComercial || '')}</b>...</p><span id="creditoVerificando"></span>`);
            mostrado = true;
        }, 400);
        const r = await evaluar(cliente);
        clearTimeout(t);
        if (mostrado && document.getElementById('creditoVerificando') && modal) modal.classList.add('hidden');
        if (!r || !r.bloqueado) return true;

        const clave = _claveAut(cliente);
        const previa = _autorizados.get(clave);
        if (!r.total && previa && Date.now() - previa < VIGENCIA_AUTORIZACION_MS) return true;

        const rol = window.userRole === 'user' ? 'vendedor' : window.userRole;
        const puedeAutorizar = !r.total && (_esAdmin() || rol === 'vendedor');
        console.info(`Crédito: ${contexto || 'venta'} ${r.total ? 'bloqueada (total)' : 'bloqueada'} para "${cliente.nombreComercial}".`, r.motivos.map(m => m.tipo));
        if (!window.showModal) return false;
        if (!puedeAutorizar) {
            return new Promise(resolve => {
                window.showModal(r.total ? 'Venta bloqueada' : 'Venta bloqueada', _htmlAviso(cliente, r, false), null, '', () => resolve(false));
            });
        }
        // Puede autorizar: primero el aviso, luego el formulario del pago recibido
        const quiere = await new Promise(resolve => {
            let listo = false;
            const responder = (v) => { if (!listo) { listo = true; resolve(v); } };
            window.showModal('Cliente con deuda atrasada', _htmlAviso(cliente, r, true),
                () => responder(true), 'El cliente está pagando', () => responder(false));
        });
        if (!quiere) return false;
        const pago = await _pedirPago(cliente, r, '', null);
        if (!pago) return false;
        _autorizados.set(clave, Date.now());
        _registrarAutorizacion(cliente, r, pago, contexto, rol);
        return true;
    }

    // Formulario: qué recibió y cuánto. Se repite si falta el monto.
    function _pedirPago(cliente, r, error, prev) {
        const v = prev || {};
        return new Promise(resolve => {
            let listo = false;
            const responder = (v) => { if (!listo) { listo = true; resolve(v); } };
            const html = `
                <div class="text-left text-sm space-y-3">
                    <p>Autorizar venta a <b>${_esc(cliente.nombreComercial || '')}</b> (deuda $${_fmtUSD(r.deuda)}).</p>
                    ${error ? `<p class="text-red-700 font-semibold">${error}</p>` : ''}
                    <label class="block"><span class="text-xs font-bold text-gray-600">¿Qué pagó el cliente?</span>
                        <select id="credTipoPago" class="mt-1 w-full border border-gray-300 rounded-lg px-2 py-2 bg-white">
                            <option value="abono">Abono</option><option value="pago_total" ${v.tipo === 'pago_total' ? 'selected' : ''}>Pago total de la deuda</option>
                        </select></label>
                    <label class="block"><span class="text-xs font-bold text-gray-600">Monto recibido ($)</span>
                        <input id="credMonto" type="number" inputmode="decimal" step="0.01" min="0" class="mt-1 w-full border border-gray-300 rounded-lg px-2 py-2" placeholder="0.00" value="${v.monto > 0 ? v.monto : ''}"></label>
                    <label class="block"><span class="text-xs font-bold text-gray-600">Forma de pago y referencia</span>
                        <input id="credNota" type="text" class="mt-1 w-full border border-gray-300 rounded-lg px-2 py-2" placeholder="Ej: Pago móvil ref. 1234 / efectivo" value="${_esc(v.nota || '')}"></label>
                    <p class="text-xs text-gray-500">Queda registrado con su usuario. Recuerde enviar el comprobante a administración.</p>
                </div>`;
            window.showModal('Registrar pago recibido', html, () => {
                const tipo = (document.getElementById('credTipoPago') || {}).value || 'abono';
                const monto = parseFloat(String((document.getElementById('credMonto') || {}).value || '').replace(',', '.'));
                const nota = ((document.getElementById('credNota') || {}).value || '').trim();
                if (!(monto > 0) || !nota) {
                    listo = true;   // se vuelve a pedir; el cierre de este aviso no cuenta como cancelación
                    setTimeout(() => _pedirPago(cliente, r, !(monto > 0) ? 'Indique el monto recibido.' : 'Indique la forma de pago y la referencia.', { tipo, monto, nota }).then(resolve), 60);
                    return;
                }
                responder({ tipo, monto: Math.round(monto * 100) / 100, nota });
            }, 'Autorizar venta', () => responder(null));
        });
    }

    function _registrarAutorizacion(cliente, r, pago, contexto, rol) {
        if (!_db || !_addDoc || !_collection) return;
        const pub = (window.AppConfig && window.AppConfig.PUBLIC_DATA_ID) || '';
        const reg = {
            fechaMs: Date.now(), contexto: contexto || '', clienteId: cliente.id || null,
            clienteNombre: cliente.nombreComercial || '', cxcNombre: r.cxc ? r.cxc.name : '',
            deuda: Math.round(r.deuda * 100) / 100, motivos: r.motivos.map(m => m.tipo),
            tipoPago: pago.tipo, monto: pago.monto, nota: pago.nota,
            usuarioId: _userId || null, usuario: window.userNombre || '', rol: rol || ''
        };
        _addDoc(_collection(_db, `artifacts/${pub}/public/data/credito_autorizaciones`), reg)
            .catch(e => console.warn('Crédito: no se pudo registrar la autorización.', e));
    }

    window.Credito = { verificar, evaluar, evaluarConLista, DIAS_LIMITE, FACTURAS_LIMITE, FACTURAS_BLOQUEO_TOTAL };
})();
