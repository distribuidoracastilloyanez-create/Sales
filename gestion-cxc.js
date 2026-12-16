// ═══════════════════════════════════════════════════════════════════════════
// GESTIÓN CXC — Documentos de cobranza a partir del CXC (solo administradores)
// ═══════════════════════════════════════════════════════════════════════════
// · Se elige un cliente del CXC y el programa arma el documento con su deuda:
//   facturas abiertas, vencimientos, días de atraso y totales.
// · Documentos: Orden de cobranza, Constancia de visita, Compromiso de pago,
//   Recepción de mercancía en abono, Dación en pago e Intimación extrajudicial.
//   Se pueden crear plantillas nuevas.
// · Edición en tres niveles:
//     1. Plantilla general (vale para todos los clientes).
//     2. Plantilla propia de un cliente (reemplaza a la general solo para él).
//     3. El documento ya armado, antes de imprimir (solo ese documento).
// · Cada documento impreso queda en el historial y se puede volver a abrir.
//
// De dónde sale la deuda: del CXC. A cada cliente se le aplican sus pagos a las
// facturas más viejas primero; quedan abiertas las más recientes que suman su
// deuda. No incluye consignaciones. El módulo NO modifica el CXC.
//
// Datos (artifacts/{PUBLIC_DATA_ID}/public/data/..., solo administradores):
//   gestion_cxc/config               datos de la empresa y de pago
//   gestion_cxc/plantillas           plantillas generales { lista: { id: {...} } }
//   gestion_cxc_clientes/{clave}     datos legales, plazo y plantillas propias del cliente
//   gestion_cxc_documentos/{auto}    historial de documentos impresos
// ═══════════════════════════════════════════════════════════════════════════
(function () {
    'use strict';

    let _db, _userId, _mainContent, _showMainMenu, _showModal;
    let _collection, _doc, _getDoc, _getDocs, _setDoc, _addDoc, _query, _where;
    const RUTA = () => `artifacts/${window.AppConfig.PUBLIC_DATA_ID}/public/data`;
    const PLAZOS = [[7, '7 días'], [15, '15 días'], [21, '21 días'], [30, '1 mes']];

    const _AZUL = '#16305C';
    const DIA = 86400000;

    // ── Estado ──
    let _cfg = null;
    let _plantillas = {};          // id → { nombre, html, orden, propia }
    let _datosClientes = new Map(); // clave → datos guardados del cliente
    let _clientesApp = [];         // colección clientes (para RIF y teléfono)
    let _analisis = [];            // clientes del CXC con su deuda calculada
    let _infoCXC = {};             // { fechaArchivo, actualizado }
    let _tasa = null;
    let _pestana = 'generar';
    let _busqueda = '';
    let _minDias = 15;             // filtro de la lista: más de X días de atraso
    let _modoAtraso = 'dias';      // 'dias' | 'mes' (de un mes hacia atrás) | 'rango' (entre dos fechas)
    let _mesHasta = '';            // 'aaaa-mm' para el modo 'mes'
    let _rangoDesde = '';          // 'aaaa-mm-dd' para el modo 'rango' (vacío = sin límite)
    let _rangoHasta = '';
    let _orden = 'monto';          // 'monto' (mayor a menor) | 'fecha' (más antigua a más reciente)
    let _ruta = '';                // filtro ruta / vendedor: '' todas, '__sin' sin ruta, o el nombre de la ruta
    let _usuarios = [];            // para saber el vendedor de cada ruta
    let _ultimaLista = [];         // lo que se ve en pantalla (para compartir)
    let _clienteSel = null;        // clave del cliente elegido
    let _historialCliente = null;

    window.initGestionCXC = function (deps) {
        _db = deps.db; _userId = deps.userId; _mainContent = deps.mainContent;
        _showMainMenu = deps.showMainMenu; _showModal = deps.showModal;
        _collection = deps.collection; _doc = deps.doc; _getDoc = deps.getDoc; _getDocs = deps.getDocs;
        _setDoc = deps.setDoc; _addDoc = deps.addDoc; _query = deps.query; _where = deps.where;
    };

    // ═══════════════════════════ UTILIDADES ═══════════════════════════
    const _esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const _norm = (s) => String(s || '').replace(/[ ​‌‍﻿\t]/g, ' ').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
    const _clave = (nombreCXC) => (_norm(nombreCXC).replace(/ /g, '_') || 'sin_nombre').slice(0, 300);
    const _fmtUSD = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const _fmtBs = (n) => Number(n || 0).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const _fmtFecha = (d) => d ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` : '';
    const _MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const _hoy0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
    const _sumarDias = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
    const _diasEntre = (a, b) => Math.round((b - a) / DIA);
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

    // Limpia el HTML editado antes de guardarlo (quita scripts, eventos y enlaces peligrosos)
    function _limpiarHTML(html) {
        const t = document.createElement('template');
        t.innerHTML = html;
        t.content.querySelectorAll('script,style,iframe,object,embed,link,meta,form,input,button,textarea,select').forEach(e => e.remove());
        t.content.querySelectorAll('*').forEach(el => {
            [...el.attributes].forEach(a => {
                const n = a.name.toLowerCase();
                if (n.startsWith('on') || n === 'contenteditable' || ((n === 'href' || n === 'src') && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
            });
        });
        return t.innerHTML;
    }

    // ═══════════════════════════ PLANTILLAS POR DEFECTO ═══════════════════════════
    // Variables entre llaves: se reemplazan con los datos del cliente al generar.
    const VARIABLES = [
        ['Cliente', [
            ['cliente', 'Razón social / nombre del cliente'], ['rif', 'RIF o documento'], ['representante', 'Representante legal'],
            ['cedula', 'Cédula del representante'], ['direccion', 'Dirección fiscal'], ['telefono', 'Teléfono'], ['nombre_cxc', 'Nombre en el CXC']]],
        ['Deuda', [
            ['total_vencido', 'Total vencido (USD)'], ['total_deuda', 'Deuda total (USD)'], ['total_vencido_bs', 'Total vencido en Bs'],
            ['total_deuda_bs', 'Deuda total en Bs'], ['tasa', 'Tasa BCV de hoy'], ['dias_atraso', 'Días de atraso'],
            ['fecha_vencimiento', 'Vencimiento más antiguo'], ['plazo', 'Plazo de crédito (días)'],
            ['tabla_facturas', 'Tabla: facturas vencidas'], ['tabla_facturas_todas', 'Tabla: todas las facturas abiertas']]],
        ['Fecha', [['fecha', 'Fecha (dd/mm/aaaa)'], ['fecha_larga', 'Fecha en letras'], ['dia', 'Día'], ['mes', 'Mes'], ['anio', 'Año']]],
        ['Empresa', [
            ['empresa', 'Nombre de la distribuidora'], ['empresa_rif', 'RIF de la distribuidora'], ['empresa_direccion', 'Dirección de la distribuidora'],
            ['empresa_telefono', 'Teléfono de la distribuidora'], ['ciudad', 'Ciudad'], ['datos_pago', 'Datos de pago'],
            ['firmante', 'Nombre de quien firma'], ['firmante_cargo', 'Cargo de quien firma']]],
        ['Para llenar a mano', [['linea', 'Línea en blanco'], ['huella', 'Recuadro para huella']]]
    ];

    const MEMBRETE = `<div class="membrete"><div><b>{empresa}</b><br>RIF: {empresa_rif}<br>{empresa_direccion}</div><div style="text-align:right">Fecha: {fecha}</div></div>`;
    const FIRMAS = `<div class="firmas">
<div><div class="firma">Por EL CLIENTE<br>Nombre: {representante}<br>C.I.: {cedula}<br>Firma y sello</div>{huella}<div style="font-size:10px">Huella</div></div>
<div><div class="firma">Por {empresa}<br>Nombre: {firmante}<br>Cargo: {firmante_cargo}<br>Firma</div></div>
</div>`;
    const FILAS = (n, cols) => Array.from({ length: n }, () => `<tr>${'<td>&nbsp;</td>'.repeat(cols)}</tr>`).join('');

    const PLANTILLAS_BASE = {
        orden: { nombre: 'Orden de cobranza', orden: 1, html: `${MEMBRETE}
<h1>Orden de cobranza</h1>
<p><b>Cliente:</b> {cliente} &nbsp; <b>RIF:</b> {rif}<br><b>Representante:</b> {representante} &nbsp; <b>Teléfono:</b> {telefono}<br><b>Dirección:</b> {direccion}</p>
<p>Por medio de la presente le informamos que su cuenta con <b>{empresa}</b> presenta los siguientes documentos pendientes de pago al {fecha}:</p>
{tabla_facturas_todas}
<p><b>Total vencido: {total_vencido} USD</b> (Bs. {total_vencido_bs} a la tasa BCV de hoy, {tasa}). Deuda total: {total_deuda} USD.</p>
<p><b>Datos para el pago:</b> {datos_pago}</p>
<p>Le agradecemos realizar el pago a la brevedad y enviarnos el comprobante. Si ya realizó el pago, por favor haga caso omiso de esta orden y envíenos el soporte para actualizar su estado de cuenta.</p>
<p><b>Cobrador asignado:</b> {linea} &nbsp; <b>Fecha de la visita:</b> {linea}</p>
<p><b>Observaciones:</b></p>
<p class="renglon">&nbsp;</p><p class="renglon">&nbsp;</p>
<div class="firmas">
<div><div class="firma">Recibido por EL CLIENTE<br>Nombre: {linea}<br>C.I.: {linea}<br>Firma y sello</div></div>
<div><div class="firma">Por {empresa}<br>Nombre: {firmante}<br>Cargo: {firmante_cargo}</div></div>
</div>` },

        visita: { nombre: 'Constancia de visita de cobranza', orden: 2, html: `${MEMBRETE}
<h1>Constancia de visita de cobranza</h1>
<p>En la ciudad de {ciudad}, a los {dia} días del mes de {mes} de {anio}, siendo las {linea} horas, se deja constancia de la visita realizada por {linea}, en representación de <b>{empresa}</b>, al establecimiento de <b>{cliente}</b>, RIF {rif}, ubicado en {direccion}, con el fin de gestionar el pago de la deuda vencida que se detalla:</p>
{tabla_facturas}
<p>Persona que atendió la visita: {linea} C.I.: {linea} Cargo: {linea}</p>
<p><b>Resultado de la visita:</b><br>☐ Realizó el pago por {linea} &nbsp; ☐ Firmó compromiso de pago &nbsp; ☐ Entregó mercancía en abono &nbsp; ☐ No se encontraba el responsable &nbsp; ☐ Se negó a pagar &nbsp; ☐ Otro</p>
<p><b>Observaciones:</b></p>
<p class="renglon">&nbsp;</p><p class="renglon">&nbsp;</p><p class="renglon">&nbsp;</p>
${FIRMAS}` },

        compromiso: { nombre: 'Acta de compromiso de pago', orden: 3, html: `${MEMBRETE}
<h1>Acta de reconocimiento de deuda y compromiso de pago</h1>
<p>En la ciudad de {ciudad}, a los {dia} días del mes de {mes} de {anio}, <b>{cliente}</b>, RIF {rif}, representada en este acto por <b>{representante}</b>, titular de la Cédula de Identidad {cedula} (en lo adelante EL DEUDOR), reconoce adeudar a <b>{empresa}</b>, RIF {empresa_rif} (en lo adelante LA DISTRIBUIDORA), la cantidad de <b>{total_vencido} USD</b> (o su equivalente en bolívares a la tasa oficial del Banco Central de Venezuela del día del pago), correspondiente a las siguientes facturas vencidas:</p>
{tabla_facturas}
<p>EL DEUDOR se compromete a pagar dicha cantidad de la siguiente forma:</p>
<table><thead><tr><th style="width:40px">N°</th><th>Fecha de pago</th><th style="text-align:right">Monto (USD)</th></tr></thead>
<tbody><tr><td>1</td><td>&nbsp;</td><td>&nbsp;</td></tr><tr><td>2</td><td>&nbsp;</td><td>&nbsp;</td></tr><tr><td>3</td><td>&nbsp;</td><td>&nbsp;</td></tr><tr><td>4</td><td>&nbsp;</td><td>&nbsp;</td></tr></tbody></table>
<p>EL DEUDOR declara conocer que el incumplimiento de cualquiera de los pagos aquí acordados dará lugar a la suspensión de los despachos y de la línea de crédito, y a la continuación de las gestiones de cobro, extrajudiciales o judiciales, por la totalidad de lo adeudado.</p>
<p>Se firman dos (2) ejemplares de un mismo tenor y a un solo efecto.</p>
${FIRMAS}` },

        mercancia: { nombre: 'Acta de recepción de mercancía en abono', orden: 4, html: `${MEMBRETE}
<h1>Acta de recepción de mercancía en abono a deuda</h1>
<p>En la ciudad de {ciudad}, a los {dia} días del mes de {mes} de {anio}, entre <b>{cliente}</b>, RIF {rif}, representada en este acto por <b>{representante}</b>, titular de la Cédula de Identidad {cedula} (en lo adelante EL DEUDOR), y <b>{empresa}</b>, RIF {empresa_rif} (en lo adelante LA DISTRIBUIDORA), se deja constancia de la entrega voluntaria y recepción conforme de los siguientes productos, adquiridos previamente a LA DISTRIBUIDORA, con el fin de ser abonados al saldo pendiente de <b>{total_vencido} USD</b> correspondiente a las facturas vencidas que se detallan:</p>
{tabla_facturas}
<table><thead><tr><th>Código</th><th>Descripción del producto</th><th>Lote / Vencimiento</th><th>Cantidad</th><th>Precio unit. acordado</th><th>Total abonado</th></tr></thead>
<tbody>${FILAS(6, 6)}<tr><td colspan="5"><b>TOTAL ABONADO</b></td><td>&nbsp;</td></tr></tbody></table>
<p><b>Condiciones:</b></p>
<p>1. La mercancía recibida se encuentra en empaques originales sellados, en óptimas condiciones sanitarias y con fecha de consumo vigente.</p>
<p>2. El monto total abonado de {linea} USD será descontado del saldo adeudado mediante la emisión de la nota de crédito correspondiente, quedando un saldo pendiente de {linea} USD, que EL DEUDOR se compromete a pagar a más tardar el día {linea}.</p>
${FIRMAS}` },

        dacion: { nombre: 'Contrato de dación en pago', orden: 5, html: `${MEMBRETE}
<h1>Contrato de dación en pago y reconocimiento de deuda</h1>
<p>Entre <b>{empresa}</b>, RIF {empresa_rif} (en lo adelante LA ACREEDORA), y <b>{cliente}</b>, RIF {rif}, representada en este acto por <b>{representante}</b>, titular de la Cédula de Identidad {cedula}, domiciliada en {direccion} (en lo adelante EL DEUDOR), se conviene en celebrar el presente contrato, que se regirá por las siguientes cláusulas:</p>
<p><b>PRIMERA (De la deuda):</b> EL DEUDOR reconoce adeudar a LA ACREEDORA, de plazo vencido, líquida y exigible, la cantidad de <b>{total_vencido} USD</b>, derivada de las siguientes facturas y/o notas de entrega conformadas:</p>
{tabla_facturas}
<p><b>SEGUNDA (De la dación en pago):</b> EL DEUDOR entrega en este acto a LA ACREEDORA, en calidad de dación en pago, la plena propiedad, posesión y dominio de los siguientes bienes muebles y/o mercancías de su exclusiva propiedad, libres de gravámenes, reservas de dominio o reclamaciones de terceros:</p>
<table><thead><tr><th>Descripción detallada (marca / modelo / serial)</th><th>Cantidad</th><th>Valor de adjudicación (USD)</th></tr></thead>
<tbody>${FILAS(4, 3)}<tr><td colspan="2"><b>TOTAL ADJUDICADO</b></td><td>&nbsp;</td></tr></tbody></table>
<p><b>TERCERA (Saneamiento y saldo):</b> EL DEUDOR declara que los bienes entregados son de lícita procedencia y se obliga al saneamiento de ley en caso de evicción o vicios ocultos. Si el valor adjudicado cubre la totalidad de la deuda, LA ACREEDORA otorgará el finiquito correspondiente; de existir una diferencia a favor de LA ACREEDORA por {linea} USD, EL DEUDOR se obliga a pagarla en un plazo máximo de {linea} días continuos.</p>
<p>Se firman dos (2) ejemplares de un mismo tenor y a un solo efecto, en la ciudad de {ciudad}, a los {dia} días del mes de {mes} de {anio}.</p>
<div class="firmas">
<div><div class="firma">EL DEUDOR<br>Nombre: {representante}<br>C.I.: {cedula}<br>Firma y sello</div>{huella}<div style="font-size:10px">Huella</div></div>
<div><div class="firma">LA ACREEDORA<br>Nombre: {firmante}<br>Cargo: {firmante_cargo}<br>Firma</div></div>
</div>` },

        intimacion: { nombre: 'Carta de intimación extrajudicial', orden: 6, html: `${MEMBRETE}
<h1>Notificación formal de cobro extrajudicial</h1>
<p>Señores:<br><b>{cliente}</b> (RIF: {rif})<br>Atención: {representante} (C.I.: {cedula})<br>Dirección: {direccion}</p>
<p>Estimados señores:</p>
<p>Por medio de la presente, en representación de <b>{empresa}</b>, procedemos a INTIMARLES FORMALMENTE al pago inmediato de la obligación mercantil de plazo vencido correspondiente a las facturas que se detallan, por la cantidad líquida y exigible de <b>{total_vencido} USD</b>, más los intereses y gastos a que hubiere lugar conforme a la ley:</p>
{tabla_facturas}
<p>Habiéndose agotado las gestiones amistosas de cobranza sin obtener cumplimiento, se les otorga un plazo de cinco (5) días hábiles, contados a partir de la recepción de la presente comunicación, para pagar la totalidad de lo adeudado o comparecer ante nuestras oficinas a suscribir un convenio de pago con garantía suficiente.</p>
<p>Vencido dicho lapso sin respuesta satisfactoria, procederemos sin más aviso a ejercer las acciones judiciales correspondientes para el cobro de lo adeudado, incluyendo la solicitud de las medidas preventivas y ejecutivas que permita la ley, corriendo por su cuenta las costas y costos del proceso.</p>
<p>Atentamente,</p>
<div class="firma" style="margin-top:50px;width:280px">{firmante}<br>{firmante_cargo}<br><b>{empresa}</b></div>
<p style="margin-top:36px;font-size:12px"><b>Recibido por:</b> Nombre: {linea} C.I.: {linea} Fecha: {linea} Firma y sello: {linea}</p>` }
    };

    const CONFIG_DEFECTO = {
        empresa: 'Distribuidora Castillo Yañez', empresaRif: '', empresaDireccion: '', empresaTelefono: '',
        ciudad: '', datosPago: '', firmante: '', firmanteCargo: 'Gerencia de Crédito y Cobranzas', plazo: 7
    };

    // Estilos del documento (pantalla e impresión)
    const CSS_DOC = `
        .gcx-hoja { font-family: 'Times New Roman', Georgia, serif; color: #111; font-size: 13.5px; line-height: 1.55; background: #fff; }
        .gcx-hoja h1 { font-size: 16px; font-weight: 700; text-align: center; text-transform: uppercase; margin: 6px 0 14px; letter-spacing: .02em; }
        .gcx-hoja p { margin: 0 0 9px; text-align: justify; }
        .gcx-hoja table { width: 100%; border-collapse: collapse; margin: 6px 0 12px; font-size: 12.5px; }
        .gcx-hoja th, .gcx-hoja td { border: 1px solid #444; padding: 4px 6px; text-align: left; vertical-align: top; }
        .gcx-hoja .num { text-align: right; }
        .gcx-hoja table.gcx-lista { font-size: 11px; }
        .gcx-hoja table.gcx-lista th, .gcx-hoja table.gcx-lista td { padding: 3px 5px; }
        .gcx-hoja table.gcx-lista thead { display: table-header-group; }
        .gcx-hoja table.gcx-lista tr { page-break-inside: avoid; }
        .gcx-hoja .linea { display: inline-block; min-width: 130px; border-bottom: 1px solid #000; }
        .gcx-hoja .renglon { border-bottom: 1px solid #000; height: 22px; }
        .gcx-hoja .firmas { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 46px; }
        .gcx-hoja .firma { border-top: 1px solid #000; padding-top: 4px; font-size: 12px; text-align: left; }
        .gcx-hoja .huella { width: 70px; height: 80px; border: 1px solid #888; display: inline-block; margin-top: 6px; }
        .gcx-hoja .membrete { display: flex; justify-content: space-between; gap: 12px; border-bottom: 2px solid #16305C; padding-bottom: 6px; margin-bottom: 10px; font-size: 12px; }
        .gcx-hoja .var { background: #FFF4CC; border-radius: 3px; padding: 0 2px; font-family: ui-monospace, monospace; font-size: 11.5px; color: #8A5A00; }
        .gcx-hoja[contenteditable="true"] { outline: none; }
        .gcx-hoja[contenteditable="true"]:focus-within { box-shadow: 0 0 0 3px #BBD2EE; }
        @media print {
            @page { size: letter; margin: 16mm 18mm; }
            body > *:not(#gcxDoc) { display: none !important; }
            #gcxDoc { position: static !important; background: #fff !important; overflow: visible !important; height: auto !important; }
            #gcxDoc .no-print { display: none !important; }
            #gcxDoc .gcx-hoja { box-shadow: none !important; margin: 0 !important; padding: 0 !important; max-width: none !important; }
            #gcxDoc .gcx-hoja .var { background: none; color: inherit; font-family: inherit; font-size: inherit; }
        }`;
    function _asegurarCSS() {
        if (document.getElementById('gcxEstilos')) return;
        const st = document.createElement('style');
        st.id = 'gcxEstilos';
        st.textContent = CSS_DOC;
        document.head.appendChild(st);
    }

    // ═══════════════════════════ CARGA ═══════════════════════════
    async function _cargar() {
        const R = RUTA();
        const [snapCfg, snapPl, snapCli, snapApp, snapMeta, tasa, cxc] = await Promise.all([
            _getDoc(_doc(_db, `${R}/gestion_cxc`, 'config')).catch(e => { console.warn('Gestión CXC: configuración no disponible.', e); return null; }),
            _getDoc(_doc(_db, `${R}/gestion_cxc`, 'plantillas')).catch(e => { console.warn('Gestión CXC: plantillas no disponibles.', e); return null; }),
            _getDocs(_collection(_db, `${R}/gestion_cxc_clientes`)).catch(e => { console.warn('Gestión CXC: datos de clientes no disponibles.', e); return null; }),
            _getDocs(_collection(_db, `${R}/clientes`)).catch(e => { console.warn('Gestión CXC: clientes no disponibles.', e); return null; }),
            _getDoc(_doc(_db, `${R}/cxc`, 'metadata')).catch(() => null),
            (window.getTasaHoyBCV ? window.getTasaHoyBCV().catch(() => null) : Promise.resolve(null)),
            (window.cxcModule && window.cxcModule.obtenerClientesCXC ? window.cxcModule.obtenerClientesCXC() : Promise.resolve([]))
        ]);
        try {
            const us = window.getUsuariosSnapshot ? await window.getUsuariosSnapshot() : await _getDocs(_collection(_db, 'users'));
            _usuarios = us && us.docs ? us.docs.map(d => ({ id: d.id, ...d.data() })) : [];
        } catch (e) { console.warn('Gestión CXC: usuarios no disponibles.', e); _usuarios = []; }
        _cfg = { ...CONFIG_DEFECTO, ...((snapCfg && snapCfg.exists()) ? snapCfg.data() : {}) };
        const guardadas = (snapPl && snapPl.exists() && snapPl.data().lista) || {};
        _plantillas = {};
        Object.entries(PLANTILLAS_BASE).forEach(([id, p]) => { _plantillas[id] = { ...p }; });
        Object.entries(guardadas).forEach(([id, p]) => {
            if (!p) return;
            if (p.eliminada) { if (!PLANTILLAS_BASE[id]) delete _plantillas[id]; return; }
            _plantillas[id] = { ...(_plantillas[id] || {}), ...p, propia: !PLANTILLAS_BASE[id], modificada: !!PLANTILLAS_BASE[id] };
        });
        _datosClientes = new Map();
        if (snapCli) snapCli.docs.forEach(d => _datosClientes.set(d.id, d.data()));
        _clientesApp = snapApp ? snapApp.docs.map(d => ({ id: d.id, ...d.data() })) : [];
        const meta = snapMeta && snapMeta.exists() ? snapMeta.data() : {};
        _infoCXC = { fechaArchivo: meta.fechaArchivo || null, actualizado: meta.updatedAt && meta.updatedAt.toDate ? meta.updatedAt.toDate() : null };
        _tasa = tasa && tasa.rate ? tasa.rate : null;
        _analizar(cxc || []);
    }

    // Busca la ficha del cliente en la app (para RIF, representante y teléfono)
    function _clienteApp(cxc) {
        const k = _norm(cxc.name);
        let mejor = null, pm = 0;
        _clientesApp.forEach(c => {
            let p = _norm(c.nombreComercial) === k ? 100 : _puntaje(c.nombreComercial, cxc.name);
            if (p < 100 && cxc.personName && _norm(c.nombrePersonal) === _norm(cxc.personName) && _puntaje(c.nombreComercial, cxc.name) >= 40) p = Math.max(p, 90);
            if (p > pm) { pm = p; mejor = c; }
        });
        return pm >= 70 ? mejor : null;
    }

    function _analizar(cxc) {
        const hoy = _hoy0();
        _analisis = cxc.map(c => {
            const txs = c.transactions || [];
            const consignado = txs.filter(t => t.type === 'C').reduce((s, t) => s + (t.amount || 0), 0);
            const deuda = Math.round(((c.amount || 0) - consignado) * 100) / 100;
            const clave = _clave(c.name);
            const datos = _datosClientes.get(clave) || {};
            const plazo = Number(datos.plazo) || Number(_cfg.plazo) || 7;
            const facturas = txs.map((t, i) => ({ t, i, f: _fechaTx(t.date) }))
                .filter(x => x.t.type === 'F' && (x.t.amount || 0) > 0 && x.f)
                .sort((a, b) => (b.f - a.f) || (b.i - a.i));
            const abiertas = [];
            let resta = deuda;
            for (const x of facturas) {
                if (resta <= 0.009) break;
                const toma = Math.min(x.t.amount, resta);
                abiertas.push({ fecha: x.f, monto: toma, total: x.t.amount, parcial: toma < x.t.amount - 0.009 });
                resta -= toma;
            }
            if (resta > 0.009) {
                const primera = txs.map(t => _fechaTx(t.date)).filter(Boolean).sort((a, b) => a - b)[0] || hoy;
                abiertas.push({ fecha: primera, monto: resta, total: resta, saldoAnterior: true });
            }
            abiertas.forEach(a => { a.vence = _sumarDias(a.fecha, plazo); a.dias = _diasEntre(a.vence, hoy); });
            abiertas.sort((a, b) => a.fecha - b.fecha);
            const vencidas = abiertas.filter(a => a.dias > 0);
            const vencido = vencidas.reduce((s, a) => s + a.monto, 0);
            const maxDias = vencidas.length ? Math.max(...vencidas.map(a => a.dias)) : 0;
            const app = _clienteApp(c);
            const ruta = (app && app.ruta) ? String(app.ruta).trim() : '';
            const vendedor = ruta ? _usuarios
                .filter(u => (u.role === 'user' || u.role === 'vendedor') && String(u.zonaPreventa || '').trim() === ruta)
                .map(u => [u.nombre, u.apellido].filter(Boolean).join(' ')).filter(Boolean).join(' / ') : '';
            const venceDesde = vencidas.length ? vencidas[0].vence : null;
            return { clave, cxc: c, deuda, plazo, abiertas, vencidas, vencido, maxDias, app, ruta, vendedor, venceDesde };
        });
    }

    // ═══════════════════════════ DATOS PARA LAS VARIABLES ═══════════════════════════
    function _tablaFacturas(filas, conEstado) {
        if (!filas.length) return '<p><i>No hay facturas pendientes.</i></p>';
        const estado = (x) => x.dias > 0 ? `Vencida (${x.dias} d)` : (x.dias === 0 ? 'Vence hoy' : `Por vencer (${-x.dias} d)`);
        const total = filas.reduce((s, x) => s + x.monto, 0);
        return `<table><thead><tr><th>Factura (fecha)</th><th>Vencimiento</th><th>${conEstado ? 'Estado' : 'Días de atraso'}</th><th class="num">Monto pendiente (USD)</th></tr></thead><tbody>
${filas.map(x => `<tr><td>${x.saldoAnterior ? 'Saldo anterior' : _fmtFecha(x.fecha)}${x.parcial ? ' (saldo)' : ''}</td><td>${_fmtFecha(x.vence)}</td><td>${conEstado ? estado(x) : Math.max(0, x.dias)}</td><td class="num">${_fmtUSD(x.monto)}</td></tr>`).join('')}
<tr><td colspan="3"><b>TOTAL${conEstado ? '' : ' VENCIDO'}</b></td><td class="num"><b>${_fmtUSD(total)}</b></td></tr></tbody></table>`;
    }

    function _datosDe(a) {
        const d = _datosClientes.get(a.clave) || {};
        const app = a.app || {};
        const docApp = app.numeroDocumento ? `${app.tipoDocumento ? app.tipoDocumento + '-' : ''}${app.numeroDocumento}` : '';
        return {
            razonSocial: d.razonSocial || app.nombreComercial || a.cxc.name,
            rif: d.rif || docApp,
            repLegal: d.repLegal || app.nombrePersonal || a.cxc.personName || '',
            repCedula: d.repCedula || '',
            direccion: d.direccion || '',
            telefono: d.telefono || app.telefono || '',
            plazo: a.plazo
        };
    }

    function _variables(a) {
        const hoy = new Date();
        const d = _datosDe(a);
        const tasa = _tasa;
        const masVieja = a.vencidas[0] || a.abiertas[0];
        const v = {
            cliente: d.razonSocial, rif: d.rif, representante: d.repLegal, cedula: d.repCedula, direccion: d.direccion,
            telefono: d.telefono, nombre_cxc: a.cxc.name,
            total_vencido: _fmtUSD(a.vencido), total_deuda: _fmtUSD(a.deuda),
            total_vencido_bs: tasa ? _fmtBs(a.vencido * tasa) : '', total_deuda_bs: tasa ? _fmtBs(a.deuda * tasa) : '',
            tasa: tasa ? tasa.toLocaleString('es-VE', { minimumFractionDigits: 4, maximumFractionDigits: 4 }) : '',
            dias_atraso: String(a.maxDias || 0), fecha_vencimiento: masVieja ? _fmtFecha(masVieja.vence) : '', plazo: String(a.plazo),
            fecha: _fmtFecha(hoy), fecha_larga: `${hoy.getDate()} de ${_MESES[hoy.getMonth()]} de ${hoy.getFullYear()}`,
            dia: String(hoy.getDate()), mes: _MESES[hoy.getMonth()], anio: String(hoy.getFullYear()),
            empresa: _cfg.empresa, empresa_rif: _cfg.empresaRif, empresa_direccion: _cfg.empresaDireccion, empresa_telefono: _cfg.empresaTelefono,
            ciudad: _cfg.ciudad, datos_pago: _cfg.datosPago, firmante: _cfg.firmante, firmante_cargo: _cfg.firmanteCargo
        };
        const html = {};
        Object.entries(v).forEach(([k, val]) => { html[k] = val ? _esc(val) : '<span class="linea">&nbsp;</span>'; });
        html.tabla_facturas = _tablaFacturas(a.vencidas.length ? a.vencidas : a.abiertas, !a.vencidas.length);
        html.tabla_facturas_todas = _tablaFacturas(a.abiertas, true);
        html.linea = '<span class="linea">&nbsp;</span>';
        html.huella = '<span class="huella"></span>';
        return html;
    }

    // Una tabla sola en su párrafo ({tabla_facturas}) no puede ir dentro de <p>
    const _llenar = (plantilla, vars) => String(plantilla || '')
        .replace(/<p>\s*\{(tabla_facturas(?:_todas)?)\}\s*<\/p>/g, '{$1}')
        .replace(/\{([a-z_]+)\}/g, (m, k) => (k in vars ? vars[k] : m));

    function _plantillaPara(a, id) {
        const d = _datosClientes.get(a.clave);
        if (d && d.plantillas && d.plantillas[id]) return { html: d.plantillas[id], propiaCliente: true };
        return { html: (_plantillas[id] || {}).html || '', propiaCliente: false };
    }

    // ═══════════════════════════ PANTALLA PRINCIPAL ═══════════════════════════
    window.showGestionCXC = async function () {
        if (!window.esAdmin || !window.esAdmin()) { _showModal('Acceso restringido', 'Esta función es solo para administradores.'); return; }
        _asegurarCSS();
        _mainContent.innerHTML = `<div class="p-2 sm:p-4 pt-6 w-full max-w-4xl mx-auto"><div class="bg-white rounded-xl shadow-lg p-8 text-center text-gray-500">Cargando el CXC...</div></div>`;
        try {
            await _cargar();
        } catch (e) {
            console.error('Gestión CXC: error al cargar.', e);
            _mainContent.innerHTML = `<div class="p-4 max-w-4xl mx-auto"><div class="bg-white rounded-xl shadow p-6 text-center text-red-600">No se pudo cargar: ${_esc(e.message)}</div></div>`;
            return;
        }
        _clienteSel = null; _busqueda = '';
        _render();
    };

    function _render() {
        const fechaCXC = _infoCXC.fechaArchivo ? new Date(_infoCXC.fechaArchivo) : _infoCXC.actualizado;
        const tab = (id, txt) => `<button onclick="window.gestionCXC.pestana('${id}')" class="flex-1 py-2.5 text-xs sm:text-sm font-semibold border-b-2 ${_pestana === id ? 'border-[#16305C] text-[#16305C]' : 'border-transparent text-gray-500'}">${txt}</button>`;
        _mainContent.innerHTML = `
            <div class="p-2 sm:p-4 pt-6 w-full max-w-4xl mx-auto">
                <div class="bg-white rounded-xl shadow-lg min-h-[80vh] flex flex-col overflow-hidden">
                    ${window.Comun.cabecera('Gestión CXC', `Documentos de cobranza${fechaCXC ? ' · CXC del ' + _fmtFecha(fechaCXC) : ''}`, 'gcxVolver')}
                    <div class="flex border-b border-gray-200 bg-white">
                        ${tab('generar', 'Generar')}${tab('plantillas', 'Plantillas')}${tab('historial', 'Historial')}${tab('empresa', 'Empresa')}
                    </div>
                    <div id="gcxCuerpo" class="p-3 sm:p-4 flex-1"></div>
                </div>
            </div>`;
        document.getElementById('gcxVolver').addEventListener('click', () => _showMainMenu());
        if (_pestana === 'generar') { if (_clienteSel) _renderCliente(); else _renderLista(); }
        else if (_pestana === 'plantillas') _renderPlantillas();
        else if (_pestana === 'historial') _renderHistorial();
        else _renderEmpresa();
    }

    // ── Lista de clientes del CXC ──
    function _renderLista() {
        const cuerpo = document.getElementById('gcxCuerpo');
        if (!_analisis.length) {
            cuerpo.innerHTML = `<p class="p-6 text-center text-sm text-gray-500">No hay datos del CXC. Cargue el CXC desde el módulo CXC.</p>`;
            return;
        }
        cuerpo.innerHTML = `
            <input id="gcxBuscar" type="search" value="${_esc(_busqueda)}" placeholder="Buscar cliente..." autocomplete="off"
                class="w-full text-base border border-gray-300 rounded-lg px-3 py-2.5 outline-none focus:ring-2 focus:ring-blue-300">
            <div class="mt-2 grid grid-cols-2 gap-2">
                <label class="block min-w-0"><span class="text-[10px] font-bold uppercase tracking-wider text-gray-500">Atraso</span>
                    <select onchange="window.gestionCXC.filtroAtraso(this.value)" class="mt-0.5 w-full text-sm border border-gray-300 rounded-lg px-2 py-2 bg-white outline-none focus:ring-2 focus:ring-blue-300">
                        ${[[7, 'Más de 7 días'], [15, 'Más de 15 días'], [21, 'Más de 21 días'], [30, 'Más de 1 mes']].map(([n, t]) => `<option value="${n}" ${_modoAtraso === 'dias' && _minDias === n ? 'selected' : ''}>${t}</option>`).join('')}
                        <option value="mes" ${_modoAtraso === 'mes' ? 'selected' : ''}>Desde un mes hacia atrás…</option>
                        <option value="rango" ${_modoAtraso === 'rango' ? 'selected' : ''}>Rango de fechas…</option>
                    </select></label>
                <label class="block min-w-0"><span class="text-[10px] font-bold uppercase tracking-wider text-gray-500">Ordenar</span>
                    <select onchange="window.gestionCXC.ordenar(this.value)" class="mt-0.5 w-full text-sm border border-gray-300 rounded-lg px-2 py-2 bg-white outline-none focus:ring-2 focus:ring-blue-300">
                        <option value="monto" ${_orden === 'monto' ? 'selected' : ''}>Mayor monto</option>
                        <option value="fecha" ${_orden === 'fecha' ? 'selected' : ''}>Más antigua</option>
                    </select></label>
            </div>
            <div id="gcxFechas"></div>
            <div class="mt-2 flex gap-2 items-end">
                <label class="block flex-1 min-w-0"><span class="text-[10px] font-bold uppercase tracking-wider text-gray-500">Ruta / vendedor</span>
                    <select onchange="window.gestionCXC.filtroRuta(this.value)" class="mt-0.5 w-full text-sm border border-gray-300 rounded-lg px-2 py-2 bg-white outline-none focus:ring-2 focus:ring-blue-300">
                        ${_opcionesRuta()}
                    </select></label>
                <button onclick="window.gestionCXC.imprimirLista()" title="Imprimir o guardar la lista en PDF" class="h-[38px] px-3 rounded-lg text-sm font-bold text-white bg-[#16305C] active:bg-[#0F2346] flex items-center gap-1.5 shrink-0">
                    <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z"/></svg><span class="hidden sm:inline">PDF</span></button>
                <button onclick="window.gestionCXC.compartirLista()" title="Compartir la lista por WhatsApp" class="h-[38px] px-3 rounded-lg text-sm font-bold text-white bg-emerald-600 active:bg-emerald-700 flex items-center gap-1.5 shrink-0">
                    <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor"><path d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.61-.92-2.21-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.21 3.08c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.08 1.76-.72 2.01-1.42.25-.7.25-1.29.17-1.42-.07-.12-.27-.2-.57-.35zM12.05 21.5a9.4 9.4 0 01-4.79-1.31l-.34-.2-3.56.93.95-3.47-.22-.36a9.4 9.4 0 01-1.44-5.01c0-5.2 4.23-9.43 9.43-9.43 2.52 0 4.89.98 6.67 2.76a9.36 9.36 0 012.76 6.67c0 5.2-4.23 9.43-9.43 9.43zm8.02-17.45A11.27 11.27 0 0012.05.75C5.8.75.72 5.83.72 12.08c0 2 .52 3.95 1.51 5.67L.63 23.25l5.63-1.48a11.3 11.3 0 005.78 1.47c6.25 0 11.33-5.08 11.33-11.33 0-3.03-1.18-5.87-3.31-8.01z"/></svg><span class="hidden sm:inline">Compartir</span></button>
            </div>
            <p id="gcxNota" class="text-[11px] text-gray-500 mt-1 mb-1 px-1"></p>
            <div id="gcxLista" class="space-y-1.5"></div>`;
        const inp = document.getElementById('gcxBuscar');
        inp.addEventListener('input', () => { _busqueda = inp.value; _pintarLista(); });
        _pintarFechas();
        _pintarLista();
    }

    // ── Filtro por fechas de factura ──
    // 'mes'  : facturas vencidas emitidas en el mes elegido o antes.
    // 'rango': facturas vencidas emitidas entre dos fechas.
    // En ambos casos el monto vencido y los días de cada cliente cuentan solo esas facturas.
    const _mesDe = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const _nombreMesClave = (k) => { const [y, m] = k.split('-').map(Number); return `${_MESES[m - 1].replace(/^./, c => c.toUpperCase())} ${y}`; };
    const _fechaInput = (v) => { if (!v) return null; const [y, m, d] = v.split('-').map(Number); return new Date(y, m - 1, d); };
    function _mesesConFacturas() {
        const set = new Set();
        _analisis.forEach(a => a.vencidas.forEach(x => set.add(_mesDe(x.fecha))));
        return [...set].sort().reverse();
    }
    function _pintarFechas() {
        const cont = document.getElementById('gcxFechas');
        if (!cont) return;
        const input = 'mt-0.5 w-full text-sm border border-gray-300 rounded-lg px-2 py-2 bg-white outline-none focus:ring-2 focus:ring-blue-300';
        if (_modoAtraso === 'mes') {
            const meses = _mesesConFacturas();
            if (!_mesHasta || !meses.includes(_mesHasta)) {
                const ant = new Date(); ant.setDate(1); ant.setMonth(ant.getMonth() - 1);
                _mesHasta = meses.find(m => m <= _mesDe(ant)) || meses[0] || '';
            }
            cont.innerHTML = `
                <div class="mt-2 p-2 rounded-lg bg-slate-50 border border-slate-200">
                    <label class="block"><span class="text-[10px] font-bold uppercase tracking-wider text-gray-500">Facturas de este mes hacia atrás</span>
                        <select onchange="window.gestionCXC.mesHasta(this.value)" class="${input}">
                            ${meses.map(m => `<option value="${m}" ${m === _mesHasta ? 'selected' : ''}>${_nombreMesClave(m)} y anteriores</option>`).join('')}
                        </select></label>
                </div>`;
        } else if (_modoAtraso === 'rango') {
            cont.innerHTML = `
                <div class="mt-2 p-2 rounded-lg bg-slate-50 border border-slate-200">
                    <p class="text-[10px] font-bold uppercase tracking-wider text-gray-500">Facturas emitidas entre</p>
                    <div class="grid grid-cols-2 gap-2">
                        <label class="block"><span class="text-[10px] text-gray-500">Desde</span>
                            <input type="date" value="${_rangoDesde}" onchange="window.gestionCXC.rango('desde', this.value)" class="${input}"></label>
                        <label class="block"><span class="text-[10px] text-gray-500">Hasta</span>
                            <input type="date" value="${_rangoHasta}" onchange="window.gestionCXC.rango('hasta', this.value)" class="${input}"></label>
                    </div>
                    <p class="text-[10px] text-gray-400 mt-1">Deje una fecha vacía para no poner límite de ese lado.</p>
                </div>`;
        } else cont.innerHTML = '';
    }

    // Devuelve la "vista" de un cliente según el filtro de fechas (o null si no entra)
    function _vistaFechas(a) {
        let desde = null, hasta = null;
        if (_modoAtraso === 'mes') {
            if (!_mesHasta) return null;
            const [y, m] = _mesHasta.split('-').map(Number);
            hasta = new Date(y, m, 0);                 // último día del mes elegido
        } else {
            desde = _fechaInput(_rangoDesde);
            hasta = _fechaInput(_rangoHasta);
        }
        const fs = a.vencidas.filter(x => (!desde || x.fecha >= desde) && (!hasta || x.fecha <= hasta));
        if (!fs.length) return null;
        const vencido = fs.reduce((s, x) => s + x.monto, 0);
        if (vencido < 1) return null;
        return { ...a, vencido, maxDias: Math.max(...fs.map(x => x.dias)), venceDesde: fs[0].vence, nFacturas: fs.length };
    }

    const _ORDEN_TXT = { monto: 'de mayor a menor monto vencido', fecha: 'del vencimiento más antiguo al más reciente' };
    const _textoAtraso = () => _minDias === 30 ? '1 mes' : `${_minDias} días`;
    function _textoFiltro() {
        if (_modoAtraso === 'mes') return _mesHasta ? `facturas vencidas de ${_nombreMesClave(_mesHasta).toLowerCase()} hacia atrás` : 'sin mes elegido';
        if (_modoAtraso === 'rango') {
            const d = _fechaInput(_rangoDesde), h = _fechaInput(_rangoHasta);
            if (d && h) return `facturas vencidas emitidas del ${_fmtFecha(d)} al ${_fmtFecha(h)}`;
            if (d) return `facturas vencidas emitidas desde el ${_fmtFecha(d)}`;
            if (h) return `facturas vencidas emitidas hasta el ${_fmtFecha(h)}`;
            return 'todas las facturas vencidas';
        }
        return `más de ${_textoAtraso()} de atraso`;
    }
    const _compNombre = (x, y) => x.localeCompare(y, 'es', { numeric: true, sensitivity: 'base' });

    // Rutas con su vendedor: las oficiales y las que aparezcan en las fichas de los clientes
    function _rutasConVendedor() {
        const rutas = new Map();
        (window.RUTAS_REPARTO || []).forEach(r => rutas.set(r, ''));
        _analisis.forEach(a => { if (a.ruta) rutas.set(a.ruta, a.vendedor || rutas.get(a.ruta) || ''); });
        return [...rutas.entries()].sort((x, y) => _compNombre(x[0], y[0]));
    }
    const _etiquetaRuta = (r) => {
        if (!r) return 'Todas las rutas';
        if (r === '__sin') return 'Sin ruta asignada';
        const v = (_rutasConVendedor().find(x => x[0] === r) || [])[1];
        return v ? `${r} · ${v}` : `${r} · sin vendedor`;
    };
    function _opcionesRuta() {
        const ops = [['', 'Todas las rutas']].concat(_rutasConVendedor().map(([r]) => [r, _etiquetaRuta(r)]), [['__sin', 'Sin ruta asignada']]);
        return ops.map(([v, t]) => `<option value="${_esc(v)}" ${_ruta === v ? 'selected' : ''}>${_esc(t)}</option>`).join('');
    }

    function _listaActual() {
        const b = _norm(_busqueda);
        let l;
        if (b) l = _analisis.filter(a => _norm(a.cxc.name).includes(b) || _norm(a.cxc.personName).includes(b));
        else if (_modoAtraso === 'dias') l = _analisis.filter(a => a.vencido >= 1 && a.maxDias > _minDias);
        else l = _analisis.map(_vistaFechas).filter(Boolean);
        if (_ruta === '__sin') l = l.filter(a => !a.ruta);
        else if (_ruta) l = l.filter(a => a.ruta === _ruta);
        const porMonto = (x, y) => (y.vencido - x.vencido) || (y.deuda - x.deuda);
        const porFecha = (x, y) => (y.maxDias - x.maxDias) || porMonto(x, y);
        return l.sort(_orden === 'fecha' ? porFecha : porMonto);
    }

    function _tarjetaCliente(a) {
        const propia = _datosClientes.get(a.clave) && _datosClientes.get(a.clave).plantillas && Object.keys(_datosClientes.get(a.clave).plantillas).length;
        const extra = [];
        if (!_ruta && a.ruta) extra.push(_esc(a.ruta));
        if (!_ruta && a.vendedor) extra.push(_esc(a.vendedor));
        return `
            <button onclick="window.gestionCXC.elegir('${_esc(a.clave)}')" class="w-full text-left bg-white border border-gray-200 rounded-lg px-3 py-2.5 active:bg-gray-50 hover:border-[#16305C] transition">
                <div class="flex items-baseline justify-between gap-2">
                    <p class="font-semibold text-gray-900 text-sm truncate min-w-0">${_esc(a.cxc.name)}</p>
                    <p class="font-bold tabular-nums shrink-0 ${a.vencido > 0 ? 'text-red-700' : 'text-gray-800'}">$${_fmtUSD(a.deuda)}</p>
                </div>
                <div class="flex flex-wrap items-baseline justify-between gap-x-2">
                    <p class="text-[11px] text-gray-500 truncate min-w-0">${_esc(a.cxc.personName || '')}${extra.length ? ' · ' + extra.join(' · ') : ''}${propia ? ' · <span class="text-indigo-700 font-semibold">plantilla propia</span>' : ''}</p>
                    <p class="text-[11px] shrink-0 ${a.maxDias > 0 ? 'text-red-600 font-semibold' : 'text-gray-500'}">${a.deuda <= 0.009 ? 'Sin deuda' : (a.maxDias > 0 ? `vencido $${_fmtUSD(a.vencido)} · ${a.maxDias} d · desde ${_fmtFecha(a.venceDesde).replace(/\/(\d{2})(\d{2})$/, '/$2')}` : 'Al día')}</p>
                </div>
            </button>`;
    }

    function _pintarLista() {
        const cont = document.getElementById('gcxLista');
        if (!cont) return;
        const b = _norm(_busqueda);
        const l = _listaActual();
        _ultimaLista = l;
        const nota = document.getElementById('gcxNota');
        const totalVencido = l.reduce((s, a) => s + a.vencido, 0);
        if (nota) nota.textContent = b
            ? `Búsqueda en todos los clientes del CXC, sin importar el atraso${_ruta ? ' (' + _etiquetaRuta(_ruta) + ')' : ''}.`
            : `${l.length} cliente${l.length === 1 ? '' : 's'} · ${_textoFiltro()}${_ruta ? ' · ' + _etiquetaRuta(_ruta) : ''} · vencido $${_fmtUSD(totalVencido)} · ${_ORDEN_TXT[_orden]}.`;
        if (!l.length) { cont.innerHTML = `<p class="p-4 text-center text-sm text-gray-500">${b ? 'Sin coincidencias.' : (_modoAtraso === 'dias' ? 'Ningún cliente con ese atraso.' : 'Ningún cliente con facturas vencidas en esas fechas.')}</p>`; return; }

        const max = 150;
        cont.innerHTML = l.slice(0, max).map(_tarjetaCliente).join('')
            + (l.length > max ? `<p class="text-center text-[11px] text-gray-400 py-2">${l.length - max} más… use el buscador (al compartir se envía la lista completa)</p>` : '');
    }

    // ── Compartir la lista por WhatsApp ──
    // En el teléfono abre el menú de compartir (WhatsApp, Telegram, correo…);
    // en la computadora abre WhatsApp Web con el texto escrito.
    function _textoLista(items) {
        const fechaCXC = _infoCXC.fechaArchivo ? new Date(_infoCXC.fechaArchivo) : _infoCXC.actualizado;
        const b = _norm(_busqueda);
        const lin = [];
        lin.push(`*${_cfg.empresa || 'Clientes'} – Cuentas vencidas*`);
        lin.push(b ? `Búsqueda: "${_busqueda.trim()}"` : `Clientes con ${_textoFiltro()}`);
        if (_ruta) lin.push(`*Ruta: ${_etiquetaRuta(_ruta)}*`);
        lin.push(`Orden: ${_ORDEN_TXT[_orden]}`);
        lin.push(`CXC del ${_fmtFecha(fechaCXC)} · Generado el ${_fmtFecha(new Date())}`);
        lin.push('');
        const fila = (a, n) => `${n}. ${a.cxc.name} – vencido $${_fmtUSD(a.vencido)} · ${a.maxDias} d (desde ${_fmtFecha(a.venceDesde)})${a.deuda - a.vencido > 0.009 ? ` · deuda $${_fmtUSD(a.deuda)}` : ''}`;
        items.forEach((a, i) => lin.push(fila(a, i + 1)));
        lin.push('');
        const tv = items.reduce((s, a) => s + a.vencido, 0);
        lin.push(`*Total: ${items.length} cliente${items.length === 1 ? '' : 's'} · vencido $${_fmtUSD(tv)}*`);
        return lin.join('\n');
    }

    // ── Imprimir / guardar en PDF la lista que se ve en pantalla ──
    // Se abre en el mismo visor de documentos (se puede corregir antes de imprimir)
    // y con "Imprimir / PDF" el teléfono o la computadora permiten guardarla en PDF.
    function imprimirLista() {
        const items = _ultimaLista;
        if (!items.length) { _showModal('Nada que imprimir', 'La lista está vacía.'); return; }
        const fechaCXC = _infoCXC.fechaArchivo ? new Date(_infoCXC.fechaArchivo) : _infoCXC.actualizado;
        const b = _norm(_busqueda);
        const tv = items.reduce((s, a) => s + a.vencido, 0);
        const td = items.reduce((s, a) => s + a.deuda, 0);
        const filtro = b ? `Búsqueda: "${_esc(_busqueda.trim())}"` : `Clientes con ${_esc(_textoFiltro())}`;
        const filas = items.map((a, i) => `<tr>
            <td class="num">${i + 1}</td>
            <td><b>${_esc(a.cxc.name)}</b>${a.cxc.personName ? `<br><span style="font-size:10px;color:#555">${_esc(a.cxc.personName)}</span>` : ''}</td>
            <td>${_esc(a.ruta || '—')}${a.vendedor ? `<br><span style="font-size:10px;color:#555">${_esc(a.vendedor)}</span>` : ''}</td>
            <td>${a.venceDesde ? _fmtFecha(a.venceDesde) : '—'}</td>
            <td class="num">${a.maxDias || 0}</td>
            <td class="num"><b>${_fmtUSD(a.vencido)}</b></td>
            <td class="num">${_fmtUSD(a.deuda)}</td></tr>`).join('');
        const html = `
<div class="membrete"><div><b>${_esc(_cfg.empresa || '')}</b>${_cfg.empresaRif ? '<br>RIF: ' + _esc(_cfg.empresaRif) : ''}</div><div style="text-align:right">Fecha: ${_fmtFecha(new Date())}${fechaCXC ? '<br>CXC del ' + _fmtFecha(fechaCXC) : ''}</div></div>
<h1>Clientes con deuda vencida</h1>
<p style="text-align:left;margin-bottom:4px">${filtro}${_ruta ? ` · Ruta: <b>${_esc(_etiquetaRuta(_ruta))}</b>` : ''} · Orden: ${_esc(_ORDEN_TXT[_orden])}.</p>
<p style="text-align:left"><b>${items.length}</b> cliente${items.length === 1 ? '' : 's'} · vencido <b>$${_fmtUSD(tv)}</b> · deuda total $${_fmtUSD(td)}</p>
<table class="gcx-lista"><thead><tr><th class="num">N°</th><th>Cliente</th><th>Ruta / vendedor</th><th>Vence desde</th><th class="num">Días</th><th class="num">Vencido (USD)</th><th class="num">Deuda (USD)</th></tr></thead>
<tbody>${filas}
<tr><td colspan="5"><b>TOTAL</b></td><td class="num"><b>${_fmtUSD(tv)}</b></td><td class="num"><b>${_fmtUSD(td)}</b></td></tr></tbody></table>`;
        _abrirEditor({
            modo: 'lista', titulo: 'Lista de clientes con deuda',
            subtitulo: `${items.length} clientes · vencido $${_fmtUSD(tv)}`,
            aviso: 'Puede corregir o borrar texto antes de imprimir. Para guardar en PDF elija "Guardar como PDF" en la ventana de impresión.'
        }, html);
    }

    async function compartirLista() {
        const items = _ultimaLista;
        if (!items.length) { _showModal('Nada que compartir', 'La lista está vacía.'); return; }
        const texto = _textoLista(items);
        const movil = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
        if (movil && navigator.share) {
            try { await navigator.share({ text: texto }); return; }
            catch (e) { if (e && e.name === 'AbortError') return; }
        }
        // Computadora (o si el menú de compartir falla): WhatsApp con el texto escrito.
        // Si la lista es muy larga para un enlace, se copia y se abre WhatsApp vacío.
        if (encodeURIComponent(texto).length < 7000) {
            window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank');
            return;
        }
        let copiado = false;
        try { await navigator.clipboard.writeText(texto); copiado = true; } catch (e) { copiado = false; }
        _showModal('Lista muy larga',
            copiado
                ? `La lista (${items.length} clientes) se copió. Se abrirá WhatsApp: elija el chat y pegue el texto.`
                : `<p class="text-sm mb-2">Copie el texto y péguelo en WhatsApp:</p><textarea readonly class="w-full h-48 text-xs border rounded p-2">${_esc(texto)}</textarea>`,
            copiado ? () => window.open('https://wa.me/', '_blank') : null, 'Abrir WhatsApp');
    }

    // ── Cliente elegido: resumen, datos legales y documentos ──
    async function elegir(clave) {
        _clienteSel = clave;
        _historialCliente = null;
        _render();
        try {
            const snap = await _getDocs(_query(_collection(_db, `${RUTA()}/gestion_cxc_documentos`), _where('clave', '==', clave)));
            _historialCliente = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => b.fechaMs - a.fechaMs);
        } catch (e) { console.warn('Gestión CXC: historial no disponible.', e); _historialCliente = []; }
        if (_clienteSel === clave && _pestana === 'generar') _renderCliente();
    }

    function _renderCliente() {
        const a = _analisis.find(x => x.clave === _clienteSel);
        const cuerpo = document.getElementById('gcxCuerpo');
        if (!a || !cuerpo) { _clienteSel = null; _renderLista(); return; }
        const d = _datosDe(a);
        const guard = _datosClientes.get(a.clave) || {};
        const propias = guard.plantillas || {};
        const campo = (id, et, val, ph = '', tipo = 'text') => `
            <label class="block"><span class="text-[10px] font-bold uppercase tracking-wider text-gray-500">${et}</span>
            <input id="${id}" type="${tipo}" value="${_esc(val)}" placeholder="${_esc(ph)}" class="mt-0.5 w-full text-base border border-gray-300 rounded-lg px-2.5 py-2 outline-none focus:ring-2 focus:ring-blue-300"></label>`;
        const ids = Object.keys(_plantillas).sort((x, y) => (_plantillas[x].orden || 99) - (_plantillas[y].orden || 99));
        cuerpo.innerHTML = `
            <button onclick="window.gestionCXC.volverLista()" class="text-sm font-semibold text-[#16305C] mb-2">‹ Otro cliente</button>
            <div class="rounded-xl p-4 text-white" style="background:${_AZUL}">
                <p class="font-bold leading-tight">${_esc(a.cxc.name)}</p>
                <p class="text-xs text-blue-100/80">${_esc(a.cxc.personName || '')}${d.telefono ? ' · ' + _esc(d.telefono) : ''}</p>
                <div class="mt-3 grid grid-cols-3 gap-2 text-center">
                    <div><p class="text-[10px] text-blue-100/80">VENCIDO</p><p class="font-extrabold text-lg tabular-nums">$${_fmtUSD(a.vencido)}</p></div>
                    <div><p class="text-[10px] text-blue-100/80">DEUDA TOTAL</p><p class="font-extrabold text-lg tabular-nums">$${_fmtUSD(a.deuda)}</p></div>
                    <div><p class="text-[10px] text-blue-100/80">ATRASO</p><p class="font-extrabold text-lg">${a.maxDias} d</p></div>
                </div>
                ${guard.sinAcumuladas ? '<p class="mt-2 text-[11px] font-bold text-amber-200">⚠ Sin restricción de facturas acumuladas</p>' : ''}
            </div>

            <section class="mt-3 border border-gray-200 rounded-xl p-3">
                <h3 class="text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">Plazo de crédito</h3>
                <div class="grid grid-cols-4 gap-1.5">${PLAZOS.map(([n, et]) => `<label class="flex items-center justify-center gap-1.5 py-2 rounded-lg border cursor-pointer ${a.plazo === n ? 'border-blue-500 bg-blue-50 font-bold' : 'border-gray-300'} text-sm"><input type="radio" name="gcxPlazo" value="${n}" ${a.plazo === n ? 'checked' : ''} onchange="window.gestionCXC.marcarPlazo()"> ${et}</label>`).join('')}</div>
                <button id="gcxGuardarPlazo" onclick="window.gestionCXC.guardarPlazo()" disabled class="mt-2 w-full py-2 rounded-lg text-white text-sm font-bold disabled:opacity-40" style="background:${_AZUL}">Guardar plazo</button>
                <p class="text-[10px] text-gray-500 mt-1">Con 21 días o 1 mes, el bloqueo de ventas por deuda atrasada empieza al cumplirse ese plazo (en vez de a los ${window.Credito ? window.Credito.DIAS_LIMITE : 15} días).</p>

                <div class="mt-3 pt-3 border-t border-gray-100">
                    <p class="text-xs font-bold text-gray-700">Restricción de facturas acumuladas</p>
                    <p class="text-[11px] text-gray-500 mb-2">${guard.sinAcumuladas
                        ? `<b class="text-amber-700">Quitada.</b> A este cliente se le puede vender aunque acumule facturas sin abonar (2, 3 o más). Sigue aplicando el bloqueo por deuda atrasada.${guard.sinAcumuladasPor ? ` · Quitada por ${_esc(guard.sinAcumuladasPor)}${guard.sinAcumuladasMs ? ' el ' + _fmtFecha(new Date(guard.sinAcumuladasMs)) : ''}` : ''}`
                        : 'Activa. Con 2 facturas sin abonar la venta se bloquea (se puede autorizar con un pago) y con 3 o más no se puede despachar.'}</p>
                    <button onclick="window.gestionCXC.alternarAcumuladas()" class="w-full py-2 rounded-lg text-sm font-bold border-2 ${guard.sinAcumuladas ? 'border-[#16305C] text-[#16305C] bg-white' : 'border-amber-500 text-amber-800 bg-amber-50'}">${guard.sinAcumuladas ? 'Restaurar restricción de facturas acumuladas' : 'Quitar restricción de facturas acumuladas'}</button>
                </div>
            </section>

            <section class="mt-3 border border-gray-200 rounded-xl p-3">
                <h3 class="text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">Facturas abiertas (plazo ${a.plazo === 30 ? '1 mes' : a.plazo + ' días'})</h3>
                <table class="w-full text-xs">
                    <thead><tr class="text-gray-400 text-[10px] uppercase"><th class="text-left font-semibold">Factura</th><th class="text-left font-semibold">Vence</th><th class="text-right font-semibold">Atraso</th><th class="text-right font-semibold">Pendiente</th></tr></thead>
                    <tbody>${a.abiertas.map(x => `<tr class="border-b border-gray-100">
                        <td class="py-1.5">${x.saldoAnterior ? '<i>Saldo anterior</i>' : _fmtFecha(x.fecha)}${x.parcial ? ' <span class="text-[10px] text-gray-400">(saldo)</span>' : ''}</td>
                        <td class="py-1.5">${_fmtFecha(x.vence)}</td>
                        <td class="py-1.5 text-right ${x.dias > 0 ? 'text-red-700 font-bold' : 'text-gray-500'}">${x.dias > 0 ? x.dias + ' d' : (x.dias === 0 ? 'hoy' : 'en ' + (-x.dias) + ' d')}</td>
                        <td class="py-1.5 text-right font-semibold tabular-nums">$${_fmtUSD(x.monto)}</td></tr>`).join('') || '<tr><td colspan="4" class="py-2 text-gray-500">Sin facturas pendientes.</td></tr>'}</tbody>
                </table>
            </section>

            <section class="mt-3 border border-gray-200 rounded-xl p-3">
                <h3 class="text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Generar documento</h3>
                <div class="space-y-1.5">
                    ${ids.map(id => `
                        <div class="flex gap-1.5">
                            <button onclick="window.gestionCXC.generar('${id}')" class="flex-1 text-left py-2.5 px-3 rounded-lg border border-gray-200 text-sm font-semibold text-gray-800 active:bg-gray-50 hover:border-[#16305C]">
                                📄 ${_esc(_plantillas[id].nombre)}${propias[id] ? ' <span class="text-[10px] font-bold text-indigo-700">· plantilla de este cliente</span>' : ''}
                            </button>
                            <button onclick="window.gestionCXC.editarPlantilla('${id}','${_esc(a.clave)}')" title="Editar la plantilla solo para este cliente" class="px-3 rounded-lg border border-gray-200 text-gray-500 text-xs font-semibold">✎</button>
                        </div>`).join('')}
                </div>
                <p class="text-[11px] text-gray-500 mt-2">📄 arma el documento y lo puede corregir antes de imprimir. ✎ cambia la plantilla solo para este cliente.</p>
            </section>

            <section class="mt-3 border border-gray-200 rounded-xl p-3 space-y-2">
                <h3 class="text-xs font-bold uppercase tracking-wider text-gray-500">Datos del cliente para los documentos</h3>
                ${campo('gcxRazon', 'Razón social', d.razonSocial)}
                ${campo('gcxRif', 'RIF / Documento', d.rif, 'J-00000000-0')}
                ${campo('gcxRep', 'Representante legal', d.repLegal)}
                ${campo('gcxCed', 'Cédula del representante', d.repCedula, 'V-00.000.000')}
                ${campo('gcxDir', 'Dirección fiscal', d.direccion)}
                ${campo('gcxTel', 'Teléfono', d.telefono, '', 'tel')}
                <button onclick="window.gestionCXC.guardarCliente()" class="w-full py-2.5 rounded-lg text-white text-sm font-bold" style="background:${_AZUL}">Guardar datos del cliente</button>
                ${a.app ? `<p class="text-[10px] text-gray-400">Datos tomados de la ficha de cliente "${_esc(a.app.nombreComercial)}" cuando no se han guardado aquí.</p>` : ''}
            </section>

            <section class="mt-3 border border-gray-200 rounded-xl p-3">
                <h3 class="text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Documentos impresos de este cliente</h3>
                ${_historialCliente == null ? '<p class="text-xs text-gray-400">Cargando...</p>' : (_historialCliente.length ? _historialCliente.map(_filaHistorial).join('') : '<p class="text-xs text-gray-400">Ninguno todavía.</p>')}
            </section>`;
    }

    function _filaHistorial(h) {
        const f = new Date(h.fechaMs);
        return `<button onclick="window.gestionCXC.abrirHistorial('${_esc(h.id)}')" class="w-full text-left py-2 px-2 border-b border-gray-100 active:bg-gray-50">
            <p class="text-sm font-semibold text-gray-800">${_esc(h.nombreDocumento || h.tipo)}${_pestana === 'historial' ? ' · ' + _esc(h.cxcNombre) : ''}</p>
            <p class="text-[11px] text-gray-500">${_fmtFecha(f)} ${f.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' })} · ${_esc(h.usuario || '')}${h.editado ? ' · editado a mano' : ''} · deuda $${_fmtUSD(h.deuda)}</p>
        </button>`;
    }

    async function guardarCliente() {
        const a = _analisis.find(x => x.clave === _clienteSel);
        if (!a) return;
        const v = (id) => ((document.getElementById(id) || {}).value || '').trim();
        // (el plazo se guarda aparte, en la sección "Plazo de crédito")
        const datos = {
            cxcNombre: a.cxc.name, razonSocial: v('gcxRazon'), rif: v('gcxRif'), repLegal: v('gcxRep'), repCedula: v('gcxCed'),
            direccion: v('gcxDir'), telefono: v('gcxTel'),
            actualizadoMs: Date.now(), actualizadoPor: window.userNombre || _userId
        };
        try {
            await _setDoc(_doc(_db, `${RUTA()}/gestion_cxc_clientes`, a.clave), datos, { merge: true });
            _datosClientes.set(a.clave, { ...(_datosClientes.get(a.clave) || {}), ...datos });
            _analizar(_analisis.map(x => x.cxc));
            _renderCliente();
            _showModal('Guardado', 'Datos del cliente actualizados.');
        } catch (e) { console.error(e); _showModal('Error', 'No se pudieron guardar los datos. Revise la conexión.'); }
    }

    // ── Plazo de crédito y restricción de facturas acumuladas ──
    // Se guardan en gestion_cxc_clientes (Gestión CXC) y también en config/credito_clientes,
    // que es lo que lee el bloqueo de ventas (credito.js) en los teléfonos de los vendedores
    // (config la puede leer todo el personal; solo el administrador la escribe).
    function _plazoElegido() {
        const pz = document.querySelector('input[name="gcxPlazo"]:checked');
        return pz ? Number(pz.value) : null;
    }
    function marcarPlazo() {
        const a = _analisis.find(x => x.clave === _clienteSel);
        const b = document.getElementById('gcxGuardarPlazo');
        if (a && b) b.disabled = _plazoElegido() === a.plazo;
        document.querySelectorAll('input[name="gcxPlazo"]').forEach(r => {
            const l = r.closest('label');
            l.classList.toggle('border-blue-500', r.checked); l.classList.toggle('bg-blue-50', r.checked);
            l.classList.toggle('font-bold', r.checked); l.classList.toggle('border-gray-300', !r.checked);
        });
    }
    async function _guardarCredito(a, cambios) {
        const guard = _datosClientes.get(a.clave) || {};
        const nuevo = { ...guard, ...cambios };
        await _setDoc(_doc(_db, `${RUTA()}/gestion_cxc_clientes`, a.clave), { cxcNombre: a.cxc.name, ...cambios }, { merge: true });
        await _setDoc(_doc(_db, `${RUTA()}/config`, 'credito_clientes'), {
            clientes: { [a.clave]: {
                nombre: a.cxc.name,
                plazo: Number(nuevo.plazo) || Number(_cfg.plazo) || 7,
                sinAcumuladas: !!nuevo.sinAcumuladas,
                ms: Date.now(), por: window.userNombre || _userId
            } }
        }, { merge: true });
        _datosClientes.set(a.clave, nuevo);
    }
    async function guardarPlazo() {
        const a = _analisis.find(x => x.clave === _clienteSel);
        const n = _plazoElegido();
        if (!a || !n || n === a.plazo) return;
        const et = (PLAZOS.find(p => p[0] === n) || [n, n + ' días'])[1];
        _showModal('Cambiar plazo', `¿Cambiar el plazo de crédito de <b>${_esc(a.cxc.name)}</b> a <b>${et}</b>?`, async () => {
            try {
                await _guardarCredito(a, { plazo: n, plazoMs: Date.now(), plazoPor: window.userNombre || _userId });
                _analizar(_analisis.map(x => x.cxc));
                _renderCliente();
                setTimeout(() => _showModal('Guardado', `Plazo de crédito: <b>${et}</b>.`), 250);
            } catch (e) { console.error(e); setTimeout(() => _showModal('Error', 'No se pudo guardar el plazo. Revise la conexión.'), 250); }
        }, 'Sí, cambiar', null, true);
    }
    function alternarAcumuladas() {
        const a = _analisis.find(x => x.clave === _clienteSel);
        if (!a) return;
        const quitar = !(_datosClientes.get(a.clave) || {}).sinAcumuladas;
        const msg = quitar
            ? `¿Quitar la restricción de facturas acumuladas a <b>${_esc(a.cxc.name)}</b>?<br><br>Se le podrá vender aunque tenga 2, 3 o más facturas sin abonar. El bloqueo por deuda atrasada (facturas con más días que su plazo) sigue aplicando.`
            : `¿Restaurar la restricción de facturas acumuladas a <b>${_esc(a.cxc.name)}</b>?<br><br>Con 2 facturas sin abonar la venta se bloqueará de nuevo, y con 3 o más no se podrá despachar.`;
        _showModal(quitar ? 'Quitar restricción' : 'Restaurar restricción', msg, async () => {
            try {
                await _guardarCredito(a, quitar
                    ? { sinAcumuladas: true, sinAcumuladasMs: Date.now(), sinAcumuladasPor: window.userNombre || _userId }
                    : { sinAcumuladas: false, sinAcumuladasMs: Date.now(), sinAcumuladasPor: window.userNombre || _userId });
                _renderCliente();
                setTimeout(() => _showModal('Guardado', quitar ? 'Restricción de facturas acumuladas <b>quitada</b> para este cliente.' : 'Restricción de facturas acumuladas <b>restaurada</b>.'), 250);
            } catch (e) { console.error(e); setTimeout(() => _showModal('Error', 'No se pudo guardar. Revise la conexión.'), 250); }
        }, quitar ? 'Sí, quitar' : 'Sí, restaurar', null, true);
    }

    // ═══════════════════════════ EDITOR (documento y plantillas) ═══════════════════════════
    // Pantalla completa con la hoja editable. modo:
    //   'documento'  → documento ya armado de un cliente (se imprime y queda en el historial)
    //   'plantilla'  → plantilla general o de un cliente (con variables {…})
    //   'historial'  → documento guardado, para volver a imprimir
    let _ed = null;   // { modo, id, clave, a, nombre, editado }
    let _rango = null;

    function _abrirEditor(cfg, html) {
        _ed = { ...cfg, editado: false };
        _asegurarCSS();
        let cont = document.getElementById('gcxDoc');
        if (!cont) {
            cont = document.createElement('div');
            cont.id = 'gcxDoc';
            cont.className = 'fixed inset-0 z-[9500] bg-slate-200 overflow-y-auto';
            document.body.appendChild(cont);
            try { history.pushState({ gcxDoc: true }, ''); } catch (e) { /* sin historial */ }
        }
        const esPl = cfg.modo === 'plantilla';
        const bt = (txt, accion, titulo, extra = '') => `<button onmousedown="event.preventDefault()" onclick="${accion}" title="${titulo}" class="h-9 min-w-[36px] px-2 shrink-0 whitespace-nowrap rounded-md bg-white/10 text-white text-sm font-semibold active:bg-white/25 ${extra}">${txt}</button>`;
        const opcionesVar = VARIABLES.map(([g, vs]) => `<optgroup label="${g}">${vs.map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</optgroup>`).join('');
        cont.innerHTML = `
            <div class="no-print sticky top-0 z-10 bg-[#16305C] text-white shadow" style="padding-top:env(safe-area-inset-top)">
                <div class="flex items-center gap-2 px-2 pt-2">
                    <button onclick="window.gestionCXC.cerrarEditor()" class="px-3 h-9 rounded-md bg-white/15 text-sm font-bold">Cerrar</button>
                    <div class="flex-1 min-w-0">
                        <p class="text-sm font-bold truncate">${_esc(cfg.titulo)}</p>
                        <p class="text-[10px] text-blue-100/80 truncate">${_esc(cfg.subtitulo || '')}</p>
                    </div>
                    ${esPl
                        ? `<button onclick="window.gestionCXC.guardarPlantilla()" class="px-3 h-9 rounded-md bg-white text-[#16305C] text-sm font-bold">Guardar</button>`
                        : `<button onclick="window.gestionCXC.imprimir()" class="px-3 h-9 rounded-md bg-white text-[#16305C] text-sm font-bold">Imprimir / PDF</button>`}
                </div>
                <div class="flex gap-1 overflow-x-auto px-2 py-2">
                    ${bt('<b>B</b>', "window.gestionCXC.formato('bold')", 'Negrita')}
                    ${bt('<i>I</i>', "window.gestionCXC.formato('italic')", 'Cursiva')}
                    ${bt('<u>U</u>', "window.gestionCXC.formato('underline')", 'Subrayado')}
                    ${bt('⯇≡', "window.gestionCXC.formato('justifyLeft')", 'Alinear a la izquierda')}
                    ${bt('≡', "window.gestionCXC.formato('justifyCenter')", 'Centrar')}
                    ${bt('☰', "window.gestionCXC.formato('justifyFull')", 'Justificar')}
                    ${bt('＋fila', 'window.gestionCXC.fila(1)', 'Agregar fila a la tabla donde está el cursor')}
                    ${bt('−fila', 'window.gestionCXC.fila(-1)', 'Quitar la fila donde está el cursor')}
                    ${bt('↶', "window.gestionCXC.formato('undo')", 'Deshacer')}
                </div>
                ${esPl ? `<div class="px-2 pb-2"><select onchange="window.gestionCXC.insertarVariable(this.value);this.value=''" class="w-full h-9 rounded-md bg-white text-[#16305C] text-sm font-bold px-2"><option value="">+ Insertar dato del cliente o de la empresa…</option>${opcionesVar}</select></div>` : ''}
                ${cfg.aviso ? `<div class="px-3 pb-2 text-[11px] text-blue-100">${cfg.aviso}</div>` : ''}
            </div>
            ${esPl ? `<div class="no-print max-w-[816px] mx-auto mt-3 px-3"><label class="block"><span class="text-[10px] font-bold uppercase tracking-wider text-slate-600">Nombre del documento</span>
                <input id="gcxNombrePl" value="${_esc(cfg.nombre || '')}" ${cfg.clave ? 'disabled' : ''} class="mt-0.5 w-full text-base border border-slate-300 rounded-lg px-2.5 py-2 bg-white"></label></div>` : ''}
            <div id="gcxHoja" class="gcx-hoja shadow-lg mx-auto my-3 p-6 sm:p-10 max-w-[816px]" contenteditable="true" spellcheck="true">${esPl ? _marcarVariables(html) : html}</div>
            ${cfg.pie ? `<div class="no-print max-w-[816px] mx-auto px-3 pb-8 flex flex-wrap gap-2">${cfg.pie}</div>` : ''}`;
        const hoja = document.getElementById('gcxHoja');
        hoja.addEventListener('input', () => { _ed.editado = true; });
        // Pegar como texto simple (evita traer formatos raros de WhatsApp o Word)
        hoja.addEventListener('paste', (e) => {
            e.preventDefault();
            const t = (e.clipboardData || window.clipboardData).getData('text/plain');
            document.execCommand('insertText', false, t);
        });
        document.addEventListener('selectionchange', _recordarRango);
        cont.scrollTop = 0;
    }

    function _recordarRango() {
        const s = window.getSelection();
        const hoja = document.getElementById('gcxHoja');
        if (s && s.rangeCount && hoja && hoja.contains(s.anchorNode)) _rango = s.getRangeAt(0).cloneRange();
    }
    function _restaurarRango() {
        const hoja = document.getElementById('gcxHoja');
        if (!hoja) return;
        hoja.focus();
        if (_rango) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(_rango); }
    }

    // En las plantillas, las variables se resaltan para verlas (no se guardan resaltadas)
    const _marcarVariables = (html) => String(html || '').replace(/\{([a-z_]+)\}/g, '<span class="var">{$1}</span>');
    function _desmarcarVariables(html) {
        const t = document.createElement('template');
        t.innerHTML = html;
        t.content.querySelectorAll('span.var').forEach(s => s.replaceWith(document.createTextNode(s.textContent)));
        return t.innerHTML;
    }

    function formato(cmd) { _restaurarRango(); document.execCommand(cmd, false, null); if (_ed) _ed.editado = true; }

    function fila(delta) {
        _restaurarRango();
        const s = window.getSelection();
        let n = s && s.anchorNode;
        while (n && n.nodeName !== 'TR' && n.id !== 'gcxHoja') n = n.parentNode;
        if (!n || n.nodeName !== 'TR') { _showModal('Tablas', 'Ponga el cursor dentro de una fila de la tabla y vuelva a tocar el botón.'); return; }
        if (delta > 0) {
            const nueva = n.cloneNode(true);
            nueva.querySelectorAll('td,th').forEach(c => { c.innerHTML = '&nbsp;'; });
            n.after(nueva);
        } else {
            if (n.parentNode.querySelectorAll('tr').length <= 1) return;
            n.remove();
        }
        if (_ed) _ed.editado = true;
    }

    function insertarVariable(k) {
        if (!k) return;
        _restaurarRango();
        document.execCommand('insertText', false, `{${k}}`);
        _ed.editado = true;
    }

    function cerrarEditor(desdeAtras) {
        const cerrar = () => {
            document.removeEventListener('selectionchange', _recordarRango);
            const c = document.getElementById('gcxDoc'); if (c) c.remove();
            _ed = null; _rango = null;
            if (!desdeAtras) { try { if (history.state && history.state.gcxDoc) history.back(); } catch (e) { /* sin historial */ } }
        };
        if (_ed && _ed.editado && _ed.modo === 'plantilla') {
            _showModal('Cambios sin guardar', '¿Cerrar sin guardar los cambios de la plantilla?', cerrar, 'Cerrar sin guardar');
            return;
        }
        cerrar();
    }
    window.addEventListener('popstate', () => { if (document.getElementById('gcxDoc')) cerrarEditor(true); });

    // ── Documento de un cliente ──
    function generar(id) {
        const a = _analisis.find(x => x.clave === _clienteSel);
        const p = _plantillas[id];
        if (!a || !p) return;
        const pl = _plantillaPara(a, id);
        _abrirEditor({
            modo: 'documento', id, clave: a.clave, a, nombre: p.nombre,
            titulo: p.nombre, subtitulo: a.cxc.name + (pl.propiaCliente ? ' · plantilla de este cliente' : ''),
            aviso: 'Toque cualquier texto para corregirlo. Los cambios valen solo para este documento.'
        }, _llenar(pl.html, _variables(a)));
    }

    async function imprimir() {
        if (!_ed) return;
        const hoja = document.getElementById('gcxHoja');
        if (_ed.modo === 'documento') {
            const a = _ed.a;
            const reg = {
                clave: a.clave, cxcNombre: a.cxc.name, tipo: _ed.id, nombreDocumento: _ed.nombre,
                html: _limpiarHTML(hoja.innerHTML), editado: !!_ed.editado,
                deuda: Math.round(a.deuda * 100) / 100, vencido: Math.round(a.vencido * 100) / 100,
                fechaMs: Date.now(), usuario: window.userNombre || _userId, usuarioId: _userId
            };
            _addDoc(_collection(_db, `${RUTA()}/gestion_cxc_documentos`), reg)
                .then(ref => { if (_historialCliente && _clienteSel === a.clave) _historialCliente.unshift({ id: ref.id, ...reg }); })
                .catch(e => console.warn('Gestión CXC: no se pudo guardar en el historial.', e));
            _ed.modo = 'historial';   // si vuelve a imprimir, no se duplica
        }
        hoja.blur();
        setTimeout(() => window.print(), 50);
    }

    // ── Plantillas ──
    // clave = null → plantilla general; clave = cliente → plantilla propia de ese cliente
    function editarPlantilla(id, clave) {
        const nueva = id === '__nueva';
        const p = nueva ? { nombre: 'Nuevo documento', html: `${MEMBRETE}\n<h1>Título del documento</h1>\n<p>Escriba aquí el texto. Use "+ Insertar dato" para poner los datos del cliente, por ejemplo {cliente} o {total_vencido}.</p>\n{tabla_facturas}\n${FIRMAS}` } : _plantillas[id];
        if (!p) return;
        let html = p.html, aviso, titulo, subtitulo, pie = '';
        if (clave) {
            const a = _analisis.find(x => x.clave === clave);
            const d = _datosClientes.get(clave) || {};
            const propia = d.plantillas && d.plantillas[id];
            if (propia) html = propia;
            titulo = `${p.nombre} · solo para este cliente`;
            subtitulo = a ? a.cxc.name : '';
            aviso = propia ? 'Este cliente ya tiene su propia versión.' : 'Parte de la plantilla general. Al guardar, este cliente tendrá su propia versión.';
            if (propia) pie = `<button onclick="window.gestionCXC.quitarPlantillaCliente('${id}','${_esc(clave)}')" class="px-3 py-2 rounded-lg bg-white border border-red-300 text-red-700 text-sm font-semibold">Quitar la versión de este cliente (usar la general)</button>`;
        } else {
            titulo = nueva ? 'Nueva plantilla' : `${p.nombre} · plantilla general`;
            subtitulo = 'Vale para todos los clientes que no tengan su propia versión';
            aviso = 'Los datos entre llaves (resaltados) se llenan solos con la información de cada cliente.';
            if (!nueva && PLANTILLAS_BASE[id] && p.modificada) pie = `<button onclick="window.gestionCXC.restaurarPlantilla('${id}')" class="px-3 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 text-sm font-semibold">Restaurar el texto original</button>`;
            if (!nueva && p.propia) pie += `<button onclick="window.gestionCXC.eliminarPlantilla('${id}')" class="px-3 py-2 rounded-lg bg-white border border-red-300 text-red-700 text-sm font-semibold">Eliminar esta plantilla</button>`;
        }
        _abrirEditor({ modo: 'plantilla', id: nueva ? null : id, clave: clave || null, nombre: p.nombre, titulo, subtitulo, aviso, pie }, html);
    }

    async function _guardarListaPlantillas() {
        const lista = {};
        Object.entries(_plantillas).forEach(([id, p]) => {
            if (PLANTILLAS_BASE[id] && !p.modificada) return;
            lista[id] = { nombre: p.nombre, html: p.html, orden: p.orden || 99, actualizadoMs: p.actualizadoMs || Date.now() };
        });
        // Las plantillas propias eliminadas se marcan para que no reaparezcan
        Object.keys(_eliminadas).forEach(id => { lista[id] = { eliminada: true }; });
        await _setDoc(_doc(_db, `${RUTA()}/gestion_cxc`, 'plantillas'), { lista, actualizadoMs: Date.now(), actualizadoPor: window.userNombre || _userId });
    }
    const _eliminadas = {};

    async function guardarPlantilla() {
        if (!_ed || _ed.modo !== 'plantilla') return;
        const hoja = document.getElementById('gcxHoja');
        const html = _limpiarHTML(_desmarcarVariables(hoja.innerHTML));
        try {
            if (_ed.clave) {
                const d = _datosClientes.get(_ed.clave) || {};
                const plantillas = { ...(d.plantillas || {}), [_ed.id]: html };
                const a = _analisis.find(x => x.clave === _ed.clave);
                await _setDoc(_doc(_db, `${RUTA()}/gestion_cxc_clientes`, _ed.clave), { plantillas, cxcNombre: a ? a.cxc.name : (d.cxcNombre || ''), actualizadoMs: Date.now() }, { merge: true });
                _datosClientes.set(_ed.clave, { ...d, plantillas });
            } else {
                const nombre = ((document.getElementById('gcxNombrePl') || {}).value || '').trim() || 'Documento';
                let id = _ed.id;
                if (!id) {
                    id = 'p_' + Date.now().toString(36);
                    const max = Math.max(0, ...Object.values(_plantillas).map(p => p.orden || 0));
                    _plantillas[id] = { orden: max + 1, propia: true };
                }
                _plantillas[id] = { ..._plantillas[id], nombre, html, actualizadoMs: Date.now(), modificada: !!PLANTILLAS_BASE[id] };
                delete _eliminadas[id];
                await _guardarListaPlantillas();
            }
            _ed.editado = false;
            cerrarEditor();
            _render();
            _showModal('Guardado', 'Plantilla guardada.');
        } catch (e) { console.error(e); _showModal('Error', 'No se pudo guardar la plantilla. Revise la conexión.'); }
    }

    function restaurarPlantilla(id) {
        _showModal('Restaurar plantilla', `¿Volver al texto original de "${_esc(PLANTILLAS_BASE[id].nombre)}"? Se pierden los cambios hechos a la plantilla general.`, async () => {
            try {
                _plantillas[id] = { ...PLANTILLAS_BASE[id] };
                await _guardarListaPlantillas();
                if (_ed) _ed.editado = false;
                cerrarEditor(); _render();
            } catch (e) { console.error(e); _showModal('Error', 'No se pudo restaurar. Revise la conexión.'); }
        }, 'Restaurar');
    }

    function eliminarPlantilla(id) {
        const p = _plantillas[id];
        if (!p || !p.propia) return;
        _showModal('Eliminar plantilla', `¿Eliminar "${_esc(p.nombre)}"? Los documentos ya impresos se mantienen en el historial.`, async () => {
            try {
                delete _plantillas[id];
                _eliminadas[id] = true;
                await _guardarListaPlantillas();
                if (_ed) _ed.editado = false;
                cerrarEditor(); _render();
            } catch (e) { console.error(e); _showModal('Error', 'No se pudo eliminar. Revise la conexión.'); }
        }, 'Eliminar');
    }

    function quitarPlantillaCliente(id, clave) {
        _showModal('Usar la plantilla general', 'Este cliente volverá a usar la plantilla general para este documento.', async () => {
            try {
                const d = _datosClientes.get(clave) || {};
                const plantillas = { ...(d.plantillas || {}) };
                delete plantillas[id];
                // mergeFields reemplaza el mapa completo (con merge normal la versión quitada no se borraría)
                await _setDoc(_doc(_db, `${RUTA()}/gestion_cxc_clientes`, clave), { plantillas, actualizadoMs: Date.now() }, { mergeFields: ['plantillas', 'actualizadoMs'] });
                _datosClientes.set(clave, { ...d, plantillas });
                if (_ed) _ed.editado = false;
                cerrarEditor(); _render();
            } catch (e) { console.error(e); _showModal('Error', 'No se pudo quitar. Revise la conexión.'); }
        }, 'Usar la general');
    }

    function _renderPlantillas() {
        const cuerpo = document.getElementById('gcxCuerpo');
        const ids = Object.keys(_plantillas).sort((x, y) => (_plantillas[x].orden || 99) - (_plantillas[y].orden || 99));
        const conPropia = {};
        _datosClientes.forEach(d => Object.keys(d.plantillas || {}).forEach(id => { conPropia[id] = (conPropia[id] || 0) + 1; }));
        cuerpo.innerHTML = `
            <p class="text-xs text-gray-600 mb-3">Plantillas generales: valen para todos los clientes. Para cambiar un documento solo para un cliente, elíjalo en <b>Generar</b> y toque ✎.</p>
            <div class="space-y-1.5">
                ${ids.map(id => { const p = _plantillas[id]; return `
                    <button onclick="window.gestionCXC.editarPlantilla('${id}')" class="w-full text-left py-2.5 px-3 rounded-lg border border-gray-200 hover:border-[#16305C] active:bg-gray-50">
                        <p class="text-sm font-semibold text-gray-800">📄 ${_esc(p.nombre)}</p>
                        <p class="text-[11px] text-gray-500">${p.propia ? 'Creada por ustedes' : (p.modificada ? 'Texto modificado' : 'Texto original')}${conPropia[id] ? ` · ${conPropia[id]} cliente${conPropia[id] === 1 ? '' : 's'} con versión propia` : ''}</p>
                    </button>`; }).join('')}
            </div>
            <button onclick="window.gestionCXC.editarPlantilla('__nueva')" class="mt-3 w-full py-2.5 rounded-lg border-2 border-dashed border-gray-300 text-sm font-semibold text-gray-600">＋ Nueva plantilla</button>
            <p class="text-[11px] text-amber-800 bg-amber-50 rounded-lg p-2 mt-3">Recomendación: que un abogado revise los textos de las actas, el contrato y la carta de intimación antes de usarlos con los clientes.</p>`;
    }

    // ── Historial ──
    async function _renderHistorial() {
        const cuerpo = document.getElementById('gcxCuerpo');
        cuerpo.innerHTML = '<p class="text-xs text-gray-400">Cargando...</p>';
        try {
            const desde = Date.now() - 120 * DIA;
            const snap = await _getDocs(_query(_collection(_db, `${RUTA()}/gestion_cxc_documentos`), _where('fechaMs', '>=', desde)));
            const l = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => b.fechaMs - a.fechaMs);
            _historialGeneral = l;
            if (_pestana !== 'historial') return;
            cuerpo.innerHTML = `<p class="text-xs text-gray-600 mb-2">Documentos impresos en los últimos 4 meses. Toque uno para verlo o reimprimirlo.</p>`
                + (l.length ? l.map(_filaHistorial).join('') : '<p class="text-sm text-gray-500 p-4 text-center">No hay documentos impresos todavía.</p>');
        } catch (e) {
            console.error(e);
            cuerpo.innerHTML = '<p class="text-sm text-red-600 p-4">No se pudo cargar el historial.</p>';
        }
    }
    let _historialGeneral = [];

    function abrirHistorial(id) {
        const h = (_historialCliente || []).find(x => x.id === id) || _historialGeneral.find(x => x.id === id);
        if (!h) return;
        const f = new Date(h.fechaMs);
        _abrirEditor({
            modo: 'historial', id: h.tipo, clave: h.clave, nombre: h.nombreDocumento,
            titulo: h.nombreDocumento || 'Documento', subtitulo: `${h.cxcNombre} · impreso el ${_fmtFecha(f)}`,
            aviso: 'Copia del documento tal como se imprimió. Puede corregirlo y volver a imprimirlo.'
        }, h.html || '');
    }

    // ── Datos de la empresa ──
    function _renderEmpresa() {
        const cuerpo = document.getElementById('gcxCuerpo');
        const c = _cfg;
        const campo = (id, et, val, ayuda = '') => `
            <label class="block"><span class="text-[10px] font-bold uppercase tracking-wider text-gray-500">${et}</span>
            <input id="${id}" value="${_esc(val)}" class="mt-0.5 w-full text-base border border-gray-300 rounded-lg px-2.5 py-2 outline-none focus:ring-2 focus:ring-blue-300">
            ${ayuda ? `<span class="text-[10px] text-gray-400">${ayuda}</span>` : ''}</label>`;
        cuerpo.innerHTML = `
            <p class="text-xs text-gray-600 mb-3">Estos datos se usan en todos los documentos.</p>
            <div class="space-y-2">
                ${campo('gcxEmp', 'Nombre de la distribuidora', c.empresa)}
                ${campo('gcxERif', 'RIF de la distribuidora', c.empresaRif)}
                ${campo('gcxEDir', 'Dirección', c.empresaDireccion)}
                ${campo('gcxETel', 'Teléfono', c.empresaTelefono)}
                ${campo('gcxCiu', 'Ciudad', c.ciudad, 'Para "En la ciudad de…"')}
                ${campo('gcxPago', 'Datos de pago', c.datosPago, 'Banco, cuenta, pago móvil… en una línea')}
                ${campo('gcxFirm', 'Nombre de quien firma por la empresa', c.firmante)}
                ${campo('gcxCargo', 'Cargo de quien firma', c.firmanteCargo)}
                <div>
                    <span class="text-[10px] font-bold uppercase tracking-wider text-gray-500">Plazo de crédito por defecto</span>
                    <div class="mt-1 flex gap-2">${[7, 15].map(n => `<label class="flex-1 flex items-center justify-center gap-2 py-2 rounded-lg border ${Number(c.plazo) === n ? 'border-blue-500 bg-blue-50 font-bold' : 'border-gray-300'} text-sm"><input type="radio" name="gcxPlazoDef" value="${n}" ${Number(c.plazo) === n ? 'checked' : ''}> ${n} días</label>`).join('')}</div>
                </div>
                <button onclick="window.gestionCXC.guardarEmpresa()" class="w-full py-2.5 rounded-lg text-white text-sm font-bold" style="background:${_AZUL}">Guardar</button>
            </div>`;
    }

    async function guardarEmpresa() {
        const v = (id) => ((document.getElementById(id) || {}).value || '').trim();
        const pz = document.querySelector('input[name="gcxPlazoDef"]:checked');
        const datos = {
            empresa: v('gcxEmp'), empresaRif: v('gcxERif'), empresaDireccion: v('gcxEDir'), empresaTelefono: v('gcxETel'),
            ciudad: v('gcxCiu'), datosPago: v('gcxPago'), firmante: v('gcxFirm'), firmanteCargo: v('gcxCargo'),
            plazo: pz ? Number(pz.value) : 7, actualizadoMs: Date.now(), actualizadoPor: window.userNombre || _userId
        };
        try {
            await _setDoc(_doc(_db, `${RUTA()}/gestion_cxc`, 'config'), datos, { merge: true });
            _cfg = { ..._cfg, ...datos };
            _analizar(_analisis.map(x => x.cxc));
            _showModal('Guardado', 'Datos de la empresa actualizados.');
        } catch (e) { console.error(e); _showModal('Error', 'No se pudo guardar. Revise la conexión.'); }
    }

    // ═══════════════════════════ EXPORTAR ═══════════════════════════
    window.gestionCXC = {
        pestana: (p) => { _pestana = p; _render(); },
        filtroDias: (n) => { _modoAtraso = 'dias'; _minDias = n; _pintarFechas(); _pintarLista(); },
        filtroAtraso: (v) => {
            if (v === 'mes' || v === 'rango') _modoAtraso = v;
            else { _modoAtraso = 'dias'; _minDias = Number(v) || 15; }
            _pintarFechas(); _pintarLista();
        },
        mesHasta: (m) => { _mesHasta = m; _pintarLista(); },
        rango: (lado, v) => { if (lado === 'desde') _rangoDesde = v; else _rangoHasta = v; _pintarLista(); },
        ordenar: (k) => { _orden = k; _pintarLista(); },
        filtroRuta: (r) => { _ruta = r; _pintarLista(); },
        compartirLista, imprimirLista, marcarPlazo, guardarPlazo, alternarAcumuladas,
        elegir, volverLista: () => { _clienteSel = null; _render(); },
        guardarCliente, generar, imprimir, cerrarEditor: () => cerrarEditor(false),
        formato, fila, insertarVariable,
        editarPlantilla: (id, clave) => editarPlantilla(id, clave || null),
        guardarPlantilla, restaurarPlantilla, eliminarPlantilla, quitarPlantillaCliente,
        abrirHistorial, guardarEmpresa
    };
})();
