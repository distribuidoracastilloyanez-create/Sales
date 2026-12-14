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
// Los administradores ven el mismo aviso, pero pueden continuar con la venta.
// Si el CXC no está disponible o el cliente no aparece en el CXC, NO se bloquea.
// Editar una venta o un pedido que ya existe no pasa por esta revisión.
// ═══════════════════════════════════════════════════════════════════════════
(function () {
    'use strict';

    const DIAS_LIMITE = 15;        // días desde la emisión de la factura
    const FACTURAS_LIMITE = 2;     // facturas pendientes acumuladas después del último pago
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
    function evaluarConLista(cliente, lista, hoy) {
        if (!cliente || !lista || !lista.length) return null;
        const c = _buscarEnCXC(cliente, lista);
        if (!c) return null;
        const hoy0 = hoy || _hoy0();
        const { deuda, abiertas, ultimoPago } = _pendientes(c);
        abiertas.forEach(a => { a.dias = a.fecha ? Math.round((hoy0 - a.fecha) / DIA) : 9999; });
        const viejas = abiertas.filter(a => a.saldoAnterior || a.dias >= DIAS_LIMITE);
        // Facturas pendientes emitidas después del último pago (o todas, si nunca pagó)
        const sinAbono = abiertas.filter(a => !a.saldoAnterior && (!ultimoPago || a.fecha > ultimoPago));
        const motivos = [];
        if (viejas.length) motivos.push({ tipo: 'antiguedad', facturas: viejas });
        if (sinAbono.length >= FACTURAS_LIMITE) motivos.push({ tipo: 'sinAbono', facturas: sinAbono });
        return { bloqueado: motivos.length > 0, motivos, deuda, abiertas, ultimoPago, cxc: c };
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
            const lista = await _listaCXC();
            const r = evaluarConLista(cliente, lista);
            if (r) r.fechaCXC = window.cxcModule && window.cxcModule.fechaDatosCXC ? window.cxcModule.fechaDatosCXC() : null;
            return r;
        } catch (e) {
            console.warn('Crédito: no se pudo evaluar al cliente.', e);
            return null;
        }
    }

    function _htmlAviso(cliente, r, admin) {
        const fila = (a) => `<li class="flex justify-between gap-3 py-0.5"><span>${a.saldoAnterior ? 'Saldo anterior' : 'Factura del ' + _fmtFecha(a.fecha)}${a.abonada ? ' <span class="text-gray-500">(con abono)</span>' : ''}${a.saldoAnterior ? '' : ` · <b>${a.dias} días</b>`}</span><span class="font-semibold tabular-nums">$${_fmtUSD(a.monto)}</span></li>`;
        const bloques = r.motivos.map(m => m.tipo === 'antiguedad'
            ? `<p class="font-semibold text-red-700 mt-2">Tiene deuda de ${DIAS_LIMITE} días o más:</p><ul class="text-sm">${m.facturas.map(fila).join('')}</ul>`
            : `<p class="font-semibold text-red-700 mt-2">Acumuló ${m.facturas.length} facturas sin hacer ningún abono${r.ultimoPago ? ` (último pago: ${_fmtFecha(r.ultimoPago)})` : ' (no tiene pagos registrados)'}:</p><ul class="text-sm">${m.facturas.map(fila).join('')}</ul>`).join('');
        return `
            <div class="text-left text-sm">
                <p><b>${_esc(cliente.nombreComercial || 'Este cliente')}</b> no puede recibir ventas nuevas por ahora.</p>
                <div class="mt-1 bg-red-50 border border-red-200 rounded-lg p-3">${bloques}
                    <p class="mt-2 pt-2 border-t border-red-200 flex justify-between"><span>Deuda total</span><b class="tabular-nums">$${_fmtUSD(r.deuda)}</b></p>
                </div>
                <p class="text-xs text-gray-500 mt-2">Según el CXC${r.fechaCXC ? ` cargado el ${_fmtFecha(r.fechaCXC)}` : ''}. Si el cliente ya pagó, debe enviar el comprobante a administración para que se actualice el CXC.</p>
                ${admin ? '<p class="text-xs text-blue-800 bg-blue-50 rounded p-2 mt-2">Como administrador puede autorizar esta venta.</p>' : ''}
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

        const admin = _esAdmin();
        console.info(`Crédito: ${contexto || 'venta'} bloqueada para "${cliente.nombreComercial}".`, r.motivos.map(m => m.tipo));
        if (!window.showModal) return admin;
        return new Promise(resolve => {
            let respondido = false;
            const responder = (v) => { if (!respondido) { respondido = true; resolve(v); } };
            if (admin) {
                window.showModal('Cliente con deuda atrasada', _htmlAviso(cliente, r, true),
                    () => responder(true), 'Autorizar y continuar', () => responder(false));
            } else {
                window.showModal('Venta bloqueada', _htmlAviso(cliente, r, false), null, '', () => responder(false));
            }
        });
    }

    window.Credito = { verificar, evaluar, evaluarConLista, DIAS_LIMITE, FACTURAS_LIMITE };
})();
