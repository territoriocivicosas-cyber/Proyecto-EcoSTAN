/* ==========================================
   modules/juntas/mi-junta.js
   Sección "Mi junta": lo que el vecino hace con la Junta de Acción Comunal de su barrio.
   Pasos: completar barrio → aceptar participar → afiliarse → avisos, eventos, carnet, actas y directiva.
========================================== */
import { datosUsuarioApp, exigirLogin, irALogin, sesionCiudadano } from '../../core/authService.js';
import { escaparHtml as esc, mostrarToast, registrarErrorApp } from '../../core/utils.js';
import { alEntrarEnSeccion, cerrarMenu, mostrarSeccion } from '../../core/navigation.js';
import { conectarMiJunta, consultarInvitacion, mensajeError, mijunta, pedir, responderInvitacion } from './datos.js';

const TIPOS_EVENTO = { asamblea_ordinaria: 'Asamblea ordinaria', asamblea_extraordinaria: 'Asamblea extraordinaria', reunion_directiva: 'Reunión de directiva',
    comision: 'Reunión de comisión', jornada: 'Jornada comunitaria', evento: 'Evento' };
const LIBROS = { asamblea: 'Asamblea', directiva: 'Junta directiva', convivencia: 'Convivencia y conciliación', comision: 'Comisiones' };
const CARGOS = { presidente: 'Presidente', vicepresidente: 'Vicepresidente', secretario: 'Secretario', tesorero: 'Tesorero', fiscal: 'Fiscal',
    conciliador: 'Conciliador', delegado_asojuntas: 'Delegado a Asojuntas', coordinador_comision: 'Coordinador de comisión', otro: 'Otro' };
const AUTORIZACION = 'Autorizo a la Junta de Acción Comunal y a Territorio Cívico para tratar mis datos personales (nombre, documento, fecha de nacimiento, ' +
    'dirección y contacto) con el fin de llevar el libro de afiliados, convocarme a las actividades de la junta y cumplir los reportes que exige la ley, ' +
    'conforme a la Ley 1581 de 2012. Puedo conocer, actualizar o pedir la corrección de mis datos en cualquier momento.';

const dia = f => f ? new Date(String(f).length === 10 ? f + 'T12:00:00' : f).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const diaHora = f => new Date(f).toLocaleString('es-CO', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const dato = (e, v) => v ? `<div class="jt-dato"><span>${e}</span><b>${esc(v)}</b></div>` : '';
const vacio = t => `<p class="aviso-vacio">${t}</p>`;
function edadDe(nacimiento) {
    const n = new Date(nacimiento + 'T12:00:00'), h = new Date();
    return h.getFullYear() - n.getFullYear() - (h.getMonth() > n.getMonth() || (h.getMonth() === n.getMonth() && h.getDate() >= n.getDate()) ? 0 : 1);
}

let junta = null, yo = null;   // junta { id, nombre } y mi fila de afiliado
let turno = 0;                 // descarta respuestas viejas si la persona cambia rápido de pantalla

/* ---------- Ayudas de pantalla ---------- */
const caja = () => document.getElementById('miJuntaContenido');

async function pintar(destino, vista) {
    const mio = ++turno, el = document.createElement('div');
    el.innerHTML = vacio('Cargando…');
    destino.replaceChildren(el);
    try { await vista(el); } catch (e) {
        if (mio !== turno) return;
        registrarErrorApp('mi-junta', e);
        el.innerHTML = `${vacio(esc(mensajeError(e)))}<div class="jt-botones"><button type="button" class="jt-btn">Reintentar</button></div>`;
        el.querySelector('button').onclick = () => pintar(destino, vista);
    }
}
function alTocar(el, selector, fn) {
    el.querySelectorAll(selector).forEach(b => {
        b.onclick = async () => {
            b.disabled = true;
            try { await fn(b); } catch (e) { mostrarToast(mensajeError(e)); } finally { b.disabled = false; }
        };
    });
}
function alEnviar(form, fn) {
    form.onsubmit = async e => {
        e.preventDefault();
        const b = form.querySelector('[type=submit]');
        b.disabled = true;
        const v = {};
        [...form.elements].forEach(c => { if (c.name) v[c.name] = c.type === 'checkbox' ? c.checked : (c.value.trim() || null); });
        try { await fn(v); } catch (err) { mostrarToast(mensajeError(err)); } finally { b.disabled = false; }
    };
}
const recargar = () => pintar(caja(), entrada);
const campo = (etq, nombre, extra = '') => `<label class="jt-campo"><span>${etq}</span><input name="${nombre}" ${extra}></label>`;

/* ---------- Entrada: decide qué paso le toca ---------- */
async function entrada(el) {
    if (!(await sesionCiudadano())) {
        el.innerHTML = `<div class="jt-tarjeta"><h3>Vuelve a ingresar</h3><p>Tu sesión venció. Ingresa de nuevo con tu correo y contraseña para ver tu junta.</p>
            <div class="jt-botones"><button type="button" class="primary-btn">Ingresar</button></div></div>`;
        el.querySelector('button').onclick = irALogin;
        return;
    }
    const inv = await consultarInvitacion();
    if (!inv.disponible) {
        el.innerHTML = `<div class="jt-tarjeta"><h3>Completa tus datos</h3><p>Para encontrar tu junta necesitamos tu edad, municipio y barrio. Puedes participar desde los 14 años.</p>
            <div class="jt-botones"><button type="button" class="primary-btn">Completar mis datos</button></div></div>`;
        el.querySelector('button').onclick = () => window.intentarAccesoPerfil('datos-personales');
        return;
    }
    if (inv.respuesta !== 'si') {
        el.innerHTML = `<div class="jt-tarjeta"><h3>${inv.junta ? esc(inv.junta) : 'La junta de ' + esc(inv.barrio)}</h3>
            <p>${inv.junta ? 'Entérate de los avisos y reuniones de tu barrio, afíliate y participa en las decisiones.' : 'Tu junta todavía no está en EcoSTAN. Si te interesa, te avisamos cuando llegue.'}</p>
            <div class="jt-botones"><button type="button" class="primary-btn">${inv.junta ? 'Quiero participar' : 'Avísame'}</button></div></div>`;
        alTocar(el, 'button', async () => { await responderInvitacion('si'); recargar(); });
        return;
    }
    if (!inv.junta_id) {
        el.innerHTML = `<div class="jt-tarjeta"><h3>Ya estás en la lista</h3><p>La junta de <b>${esc(inv.barrio)}</b> aún no está en EcoSTAN. Te avisaremos cuando llegue.</p></div>${botonSalir}`;
        return conectarSalir(el);
    }
    junta = { id: inv.junta_id, nombre: inv.junta };
    const usuario = await conectarMiJunta();
    const filas = await pedir(mijunta().from('jac_afiliados').select('*').eq('user_id', usuario.id).eq('junta_id', junta.id));
    yo = filas[0] || null;
    if (yo?.estado === 'activo') return principal(el);
    if (!yo) return afiliarse(el, usuario);
    const textos = {
        pendiente: ['Tu solicitud está en revisión', 'La directiva está revisando tus datos. Cuando te apruebe, aquí verás los avisos, los eventos y tu carnet.'],
        suspendido: ['Tu afiliación está suspendida', 'Comunícate con la directiva para conocer los detalles.'],
        rechazado: ['Tu solicitud no fue aprobada', 'Si crees que es un error, comunícate con la directiva de tu junta.'],
        desafiliado: ['Ya no estás afiliado', 'Si quieres volver a afiliarte, comunícate con la directiva de tu junta.']
    }[yo.estado];
    el.innerHTML = `<div class="jt-tarjeta"><h3>${textos[0]}</h3><p>${textos[1]}</p>${dato('Junta', junta.nombre)}${dato('Nombre', `${yo.nombres} ${yo.apellidos}`)}${dato('Enviada', dia(yo.created_at))}
        <div class="jt-botones"><button type="button" class="jt-btn" data-actualizar>Actualizar</button></div></div>${botonSalir}`;
    el.querySelector('[data-actualizar]').onclick = recargar;
    conectarSalir(el);
}

const botonSalir = '<p class="jt-pie"><button type="button" class="jt-enlace" data-salir>Ya no quiero recibir avisos de la junta</button></p>';
function conectarSalir(el) {
    alTocar(el, '[data-salir]', async () => {
        if (!confirm('Dejarás de ver la junta en EcoSTAN y no te enviaremos avisos. Si ya eres afiliado, tu afiliación no cambia: eso se habla con la directiva. ¿Continuar?')) return;
        await responderInvitacion('no');
        mostrarToast('Listo, no te enviaremos más avisos de la junta.');
        recargar();
    });
}

/* ---------- Afiliación ---------- */
function afiliarse(el, usuario) {
    const partes = String(datosUsuarioApp().nombre || '').trim().split(/\s+/).filter(Boolean), mitad = Math.ceil(partes.length / 2);
    const hoy = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    el.innerHTML = `
        <div class="jt-tarjeta jt-verde"><h3>${esc(junta.nombre)}</h3><p>Afíliate para ver los avisos, confirmar tu asistencia y tener tu carnet.</p></div>
        <details class="jt-tarjeta"><summary>Ya soy afiliado y tengo un código</summary>
            <form data-codigo>${campo('Código de acceso', 'codigo', 'required autocomplete="off" placeholder="A1B2C-D3E4F"')}
            <button type="submit" class="primary-btn">Usar código</button></form></details>
        <form class="jt-tarjeta" data-solicitud><h3>Solicitud de afiliación</h3>
            ${campo('Nombres', 'nombres', `required value="${esc(partes.slice(0, mitad).join(' '))}"`)}
            ${campo('Apellidos', 'apellidos', `required value="${esc(partes.slice(mitad).join(' '))}"`)}
            <label class="jt-campo"><span>Tipo de documento</span><select name="tipo_documento"><option value="CC">Cédula de ciudadanía</option><option value="TI">Tarjeta de identidad</option>
                <option value="CE">Cédula de extranjería</option><option value="PPT">Permiso por Protección Temporal</option><option value="PA">Pasaporte</option></select></label>
            ${campo('Número de documento', 'numero_documento', 'required autocomplete="off"')}
            ${campo('Fecha de nacimiento', 'fecha_nacimiento', `type="date" required max="${hoy}"`)}
            ${campo('Celular', 'celular', 'type="tel"')}
            ${campo('Dirección de residencia', 'direccion', 'required placeholder="Ej: Calle 10 # 5-20, casa 3"')}
            <fieldset data-menor hidden><legend>Padre, madre o acudiente</legend><p>Por ser menor de edad, un adulto responsable debe autorizar la afiliación.</p>
                ${campo('Nombre completo', 'responsable_nombre')}${campo('Documento', 'responsable_documento')}
                <label class="jt-campo"><span>Parentesco</span><select name="responsable_parentesco"><option>Madre</option><option>Padre</option><option>Acudiente</option></select></label></fieldset>
            <p class="jt-legal">${AUTORIZACION}</p>
            <label class="jt-check"><input type="checkbox" name="autoriza_datos" required><span>Acepto. Si soy menor de edad, mi padre, madre o acudiente también acepta.</span></label>
            <button type="submit" class="primary-btn">Enviar solicitud a la junta</button></form>${botonSalir}`;
    conectarSalir(el);

    alEnviar(el.querySelector('[data-codigo]'), async ({ codigo }) => {
        const info = await pedir(mijunta().rpc('jac_consultar_codigo', { p_codigo: codigo }));
        if (!info) throw new Error('El código no existe, ya se usó o se venció.');
        if (info.cargo) throw new Error('Ese código es de la directiva. Úsalo en la app MiJunta.');
        await pedir(mijunta().rpc('jac_usar_codigo', { p_codigo: codigo }));
        recargar();
    });

    const f = el.querySelector('[data-solicitud]'), menor = f.querySelector('[data-menor]');
    f.fecha_nacimiento.onchange = () => {
        const e = f.fecha_nacimiento.value ? edadDe(f.fecha_nacimiento.value) : 99;
        menor.hidden = e >= 18;
        f.responsable_nombre.required = f.responsable_documento.required = e < 18;
        f.fecha_nacimiento.setCustomValidity(e < 14 ? 'Para afiliarte a la junta debes tener 14 años o más.' : '');
        f.fecha_nacimiento.reportValidity();
    };
    alEnviar(f, async v => {
        if (edadDe(v.fecha_nacimiento) >= 18) v.responsable_nombre = v.responsable_documento = v.responsable_parentesco = null;
        v.numero_documento = v.numero_documento.replace(/[\s.\-]/g, '').toUpperCase();
        await pedir(mijunta().from('jac_afiliados').insert({ ...v, junta_id: junta.id, user_id: usuario.id, correo: usuario.email, estado: 'pendiente' }));
        mostrarToast('Solicitud enviada a la junta.');
        recargar();
    });
}

/* ---------- Afiliado activo ---------- */
const VISTAS = { avisos: ['Avisos', verAvisos], eventos: ['Eventos', verEventos], carnet: ['Carnet', verCarnet], actas: ['Actas', verActas], junta: ['La junta', verJunta] };
const listar = tabla => mijunta().from(tabla).select('*').eq('junta_id', junta.id);

function principal(el) {
    el.innerHTML = `<div class="jt-tarjeta jt-verde"><h3>Hola, ${esc(yo.nombres.split(' ')[0])}</h3><p>${esc(junta.nombre)}</p></div>
        <div class="jt-tabs" role="tablist">${Object.entries(VISTAS).map(([k, [t]]) => `<button type="button" role="tab" data-tab="${k}">${t}</button>`).join('')}</div><div data-cuerpo></div>`;
    const abrir = k => {
        el.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === k));
        return pintar(el.querySelector('[data-cuerpo]'), VISTAS[k][1]);
    };
    el.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => abrir(b.dataset.tab); });
    abrir('avisos');
}

async function verAvisos(el) {
    const l = await pedir(listar('jac_avisos').order('fijado', { ascending: false }).order('created_at', { ascending: false }).limit(50));
    el.innerHTML = l.map(a => `<article class="jt-tarjeta ${a.tipo === 'alerta' ? 'jt-alerta' : ''}"><small>${a.fijado ? '📌 ' : ''}${a.tipo === 'alerta' ? 'Alerta · ' : ''}${dia(a.created_at)}</small>
        <h3>${esc(a.titulo)}</h3><p class="jt-texto">${esc(a.cuerpo)}</p></article>`).join('') || vacio('Todavía no hay avisos.');
}

async function verEventos(el) {
    const [l, mias] = await Promise.all([
        pedir(listar('jac_eventos').neq('estado', 'cancelado').gte('inicia', new Date(Date.now() - 86400000).toISOString()).order('inicia')),
        pedir(mijunta().from('jac_asistencias').select('evento_id, confirmo, asistio').eq('afiliado_id', yo.id))]);
    const mia = Object.fromEntries(mias.map(a => [a.evento_id, a]));
    el.innerHTML = l.map(ev => `<article class="jt-tarjeta"><small>${TIPOS_EVENTO[ev.tipo]}</small><h3>${esc(ev.titulo)}</h3>
        <p>📅 ${diaHora(ev.inicia)}${ev.lugar ? '<br>📍 ' + esc(ev.lugar) : ''}</p>${ev.descripcion ? `<p class="jt-texto">${esc(ev.descripcion)}</p>` : ''}
        ${ev.orden_del_dia ? `<details><summary>Orden del día</summary><p class="jt-texto">${esc(ev.orden_del_dia)}</p></details>` : ''}
        ${mia[ev.id]?.asistio ? '<b class="jt-ok">Asististe</b>' : mia[ev.id]?.confirmo ? '<b class="jt-ok">Confirmaste tu asistencia</b>'
            : ev.estado === 'programado' ? `<button type="button" class="primary-btn" data-id="${ev.id}">Voy a asistir</button>` : ''}</article>`).join('') || vacio('No hay eventos programados.');
    alTocar(el, '[data-id]', async b => {
        await pedir(mijunta().from('jac_asistencias').upsert({ evento_id: b.dataset.id, junta_id: junta.id, afiliado_id: yo.id, confirmo: true }, { onConflict: 'evento_id,afiliado_id' }));
        mostrarToast('Gracias por confirmar.');
        pintar(el.parentElement, verEventos);
    });
}

async function verCarnet(el) {
    el.innerHTML = `<div class="jt-tarjeta jt-verde jt-carnet"><small>${esc(junta.nombre)}</small><h3>${esc(yo.nombres)} ${esc(yo.apellidos)}</h3><p>${esc(yo.tipo_documento)} ${esc(yo.numero_documento)}</p>
            <div class="jt-qr"></div><small>Afiliado desde ${dia(yo.fecha_afiliacion)}. Muestra este código al llegar a las asambleas.</small></div>
        <form class="jt-tarjeta"><h3>Mis datos en la junta</h3>${campo('Celular', 'celular', `type="tel" value="${esc(yo.celular || '')}"`)}
            ${campo('Dirección de residencia', 'direccion', `required value="${esc(yo.direccion)}"`)}<button type="submit" class="jt-btn">Guardar cambios</button></form>`;
    new window.QRCode(el.querySelector('.jt-qr'), { text: 'MIJUNTA:' + yo.qr_token, width: 200, height: 200, correctLevel: window.QRCode.CorrectLevel.M });
    alEnviar(el.querySelector('form'), async v => {
        await pedir(mijunta().rpc('jac_actualizar_contacto', { p_afiliado: yo.id, p_celular: v.celular, p_direccion: v.direccion }));
        Object.assign(yo, v);
        mostrarToast('Datos actualizados en tu junta.');
    });
}

async function verActas(el) {
    const l = await pedir(listar('jac_actas').eq('estado', 'aprobada').order('fecha', { ascending: false }));
    el.innerHTML = l.map(a => `<details class="jt-tarjeta"><summary>Acta ${a.numero} · ${LIBROS[a.libro]}<br><small>${dia(a.fecha)}${a.asistentes != null ? ` · ${a.asistentes} asistentes` : ''}</small></summary>
        <p class="jt-texto">${esc(a.contenido || 'Sin contenido.')}</p></details>`).join('') || vacio('Aún no hay actas publicadas.');
}

async function verJunta(el) {
    const [j, directiva] = await Promise.all([
        pedir(mijunta().from('jac_juntas').select('*').eq('id', junta.id).maybeSingle()), pedir(mijunta().rpc('jac_directiva_publica', { p_junta: junta.id }))]);
    el.innerHTML = `<div class="jt-tarjeta"><h3>${esc(j?.nombre || junta.nombre)}</h3>${dato('Sede', j?.direccion_sede)}${dato('Teléfono', j?.telefono)}${dato('Correo', j?.correo)}</div>
        <div class="jt-tarjeta"><h3>Directiva</h3>${directiva.map(d => dato(CARGOS[d.cargo], d.nombre)).join('') || '<p>La directiva aún no está registrada.</p>'}</div>${botonSalir}`;
    conectarSalir(el);
}

export function iniciarMiJunta() {
    alEntrarEnSeccion('mi-junta', recargar);
    window.abrirMiJunta = () => {
        cerrarMenu();
        if (exigirLogin('Inicia sesión para ver la junta de tu barrio.')) mostrarSeccion('mi-junta', true);
    };
}
