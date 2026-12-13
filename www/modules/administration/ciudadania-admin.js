/* ==========================================
   modules/administration/ciudadania-admin.js
   Panel "Propuestas ciudadanas" (Ciudadanía Activa):
   - Alertas: propuestas sin revisar, radicados por vencer/vencidos, respuestas sin publicar,
     compromisos por verificar y documentos municipales por actualizar (con aviso de escritorio).
   - Propuestas: revisar, descartar con motivo, agrupar similares y radicar.
   - Radicados: plazo en días hábiles (Ley 1755) y registro de la respuesta de la entidad.
   - Respuestas: publicar al ciudadano y seguimiento de compromisos.
   - Documentos municipales: fuentes oficiales con fecha de revisión.
   Toda la lógica sensible vive en funciones de Supabase (admin_*), que validan permisos.
========================================== */
import { supabaseClient } from '../../core/supabaseClient.js';
import { escaparHtml as esc } from '../../core/utils.js';

const ESTADOS = {
    recibida: { t: 'Recibida', c: 'gris' }, en_revision: { t: 'En revisión', c: 'azul' },
    radicada: { t: 'Radicada', c: 'verde' }, respondida: { t: 'Respondida', c: 'morado' },
    cerrada: { t: 'Cerrada', c: 'oscuro' }, descartada: { t: 'Descartada', c: 'rojo' }
};
const TIPOS_RESPUESTA = {
    aprobada: '✅ Aprobada / se hará', programada: '🕒 En estudio o programada', trasladada: '↪️ Trasladada a otra entidad',
    negada: '❌ Negada', incompleta: '⚠️ Incompleta o evasiva'
};
const TIPOS_FUENTE = {
    plan_desarrollo: 'Plan de Desarrollo', presupuesto: 'Presupuesto aprobado', ejecucion_presupuestal: 'Ejecución presupuestal',
    contratos: 'Contratos (SECOP)', pot: 'POT', informe_gestion: 'Informe de gestión', otro: 'Otro'
};
const FRECUENCIAS = [[7, 'Semanal'], [30, 'Mensual'], [90, 'Trimestral'], [180, 'Semestral'], [365, 'Anual'], [1460, 'Cada 4 años']];

const st = {
    pestana: 'propuestas', propuestas: [], radicados: [], respuestas: [], fuentes: [],
    municipios: [], categorias: {}, seleccion: new Set(), alertas: [], filtros: { municipio: '', estado: 'activas', categoria: '', texto: '' }
};

const $ = id => document.getElementById(id);
const fecha = f => f ? new Date(String(f).length === 10 ? f + 'T12:00:00' : f).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const hoyISO = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);   // hora de Colombia
const badgeEstado = e => { const x = ESTADOS[e] || { t: e, c: 'gris' }; return `<span class="cadm-badge ${x.c}">${esc(x.t)}</span>`; };
const nombreCat = id => st.categorias[id]?.nombre || id || '';
const iconoCat = id => st.categorias[id]?.icono || '💡';

function mensajeError(err) {
    const t = String(err?.message || err || '');
    const m = t.match(/^[A-Z_]+:\s*(.*)$/);
    if (m) return m[1];
    if (/permission|row-level|SIN_PERMISO/i.test(t)) return 'Tu usuario no tiene permiso para gestionar propuestas. Pide al superadmin que te habilite "Propuestas ciudadanas" en Dependencias y casos.';
    return t || 'Ocurrió un error.';
}
async function rpc(nombre, args) {
    const { data, error } = await supabaseClient.rpc(nombre, args || {});
    if (error) throw error;
    return data;
}

/* ==========================================
   ESTRUCTURA DEL PANEL
========================================== */
function montar() {
    const panel = $('panelPropuestasCA');
    if (!panel || panel.dataset.montado) return;
    panel.dataset.montado = '1';
    panel.innerHTML = `
    <div class="card-admin-banner cadm-alertas" id="cadmAlertasCaja">
        <h3>🔔 Alertas y pendientes <span class="cadm-contador" id="cadmNumAlertas"></span>
            <button type="button" class="cadm-btn sec" style="float:right" onclick="caAdmRecargar()">↻ Actualizar</button></h3>
        <div id="cadmAlertas"><p class="cadm-vacio">Cargando...</p></div>
    </div>

    <div class="cadm-tabs" role="tablist">
        <button type="button" data-tab="propuestas" onclick="caAdmTab('propuestas')">📥 Propuestas</button>
        <button type="button" data-tab="radicados" onclick="caAdmTab('radicados')">📨 Radicados</button>
        <button type="button" data-tab="respuestas" onclick="caAdmTab('respuestas')">📬 Respuestas y compromisos</button>
        <button type="button" data-tab="documentos" onclick="caAdmTab('documentos')">📚 Documentos municipales</button>
    </div>

    <div class="card-admin-banner cadm-tab" data-panel="propuestas">
        <div class="cadm-filtros">
            <select id="cadmFMunicipio" onchange="caAdmFiltro()"><option value="">Todos los municipios</option></select>
            <select id="cadmFEstado" onchange="caAdmFiltro()">
                <option value="activas">Pendientes (recibidas y en revisión)</option>
                <option value="">Todos los estados</option>
                ${Object.entries(ESTADOS).map(([k, v]) => `<option value="${k}">${v.t}</option>`).join('')}
            </select>
            <select id="cadmFCategoria" onchange="caAdmFiltro()"><option value="">Todas las categorías</option></select>
            <input id="cadmFTexto" type="search" placeholder="Buscar barrio, tema o texto..." oninput="caAdmFiltro()">
        </div>
        <div class="cadm-barra">
            <span id="cadmSelInfo">Selecciona propuestas para radicarlas juntas.</span>
            <button type="button" class="cadm-btn" id="cadmBtnRadicarSel" onclick="caAdmAbrirRadicar()" disabled>📨 Radicar seleccionadas</button>
        </div>
        <div class="cadm-tabla-wrap"><table class="cadm-tabla">
            <thead><tr><th></th><th>Fecha</th><th>Lugar</th><th>Tema</th><th>Resumen</th><th>Estado</th><th></th></tr></thead>
            <tbody id="cadmTbPropuestas"></tbody>
        </table></div>
    </div>

    <div class="card-admin-banner cadm-tab" data-panel="radicados">
        <p class="cadm-ayuda">Plazos en días hábiles según la Ley 1755 de 2015 (15 general · 10 documentos · 30 consultas), descontando fines de semana y festivos de Colombia.</p>
        <div class="cadm-tabla-wrap"><table class="cadm-tabla">
            <thead><tr><th>N.º radicado</th><th>Entidad</th><th>Municipio</th><th>Radicado el</th><th>Vence</th><th>Propuestas</th><th>Estado</th><th></th></tr></thead>
            <tbody id="cadmTbRadicados"></tbody>
        </table></div>
    </div>

    <div class="card-admin-banner cadm-tab" data-panel="respuestas">
        <div class="cadm-tabla-wrap"><table class="cadm-tabla">
            <thead><tr><th>Radicado</th><th>Respuesta</th><th>Resumen para el ciudadano</th><th>Compromiso</th><th>Publicación</th></tr></thead>
            <tbody id="cadmTbRespuestas"></tbody>
        </table></div>
    </div>

    <div class="card-admin-banner cadm-tab" data-panel="documentos">
        <p class="cadm-ayuda">Registra aquí los documentos oficiales de cada municipio y cada cuánto se actualizan. El panel te avisa 7 días antes de la fecha de revisión y cuando ya están desactualizados.</p>
        <form class="cadm-form-fuente" onsubmit="caAdmGuardarFuente(event)">
            <input type="hidden" id="cadmFuenteId">
            <select id="cadmFuenteMunicipio" required></select>
            <input id="cadmFuenteNombre" placeholder="Nombre del documento" required>
            <select id="cadmFuenteTipo">${Object.entries(TIPOS_FUENTE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
            <input id="cadmFuenteUrl" type="url" placeholder="Enlace oficial (opcional)">
            <select id="cadmFuenteFrecuencia">${FRECUENCIAS.map(([d, t]) => `<option value="${d}" ${d === 90 ? 'selected' : ''}>${t}</option>`).join('')}</select>
            <label class="cadm-mini">Última actualización <input id="cadmFuenteFecha" type="date"></label>
            <input id="cadmFuenteResponsable" placeholder="Responsable (opcional)">
            <button type="submit" class="cadm-btn" id="cadmFuenteBoton">➕ Agregar documento</button>
            <button type="button" class="cadm-btn sec" onclick="caAdmLimpiarFuente()">Limpiar</button>
        </form>
        <div class="cadm-tabla-wrap"><table class="cadm-tabla">
            <thead><tr><th>Municipio</th><th>Documento</th><th>Frecuencia</th><th>Última actualización</th><th>Próxima revisión</th><th></th></tr></thead>
            <tbody id="cadmTbFuentes"></tbody>
        </table></div>
    </div>

    <div class="cadm-modal" id="cadmModal" onclick="if(event.target===this) caAdmCerrarModal()">
        <div class="cadm-modal-caja"><button type="button" class="cadm-cerrar" onclick="caAdmCerrarModal()" aria-label="Cerrar">✕</button>
            <div id="cadmModalCuerpo"></div></div>
    </div>`;
}

function abrirModal(html) { $('cadmModalCuerpo').innerHTML = html; $('cadmModal').classList.add('activo'); }
function cerrarModal() { $('cadmModal')?.classList.remove('activo'); }

function cambiarTab(t) {
    st.pestana = t;
    document.querySelectorAll('#panelPropuestasCA .cadm-tabs button').forEach(b => b.classList.toggle('activo', b.dataset.tab === t));
    document.querySelectorAll('#panelPropuestasCA .cadm-tab').forEach(p => { p.style.display = p.dataset.panel === t ? '' : 'none'; });
}

/* ==========================================
   CARGA DE DATOS
========================================== */
async function cargarCatalogos() {
    if (st.municipios.length) return;
    const [m, c] = await Promise.all([
        supabaseClient.from('territorios_municipios').select('id, nombre').eq('activo', true).order('orden').order('nombre'),
        supabaseClient.from('categorias').select('id, nombre, icono')
    ]);
    st.municipios = m.data || [];
    (c.data || []).forEach(x => { st.categorias[x.id] = x; });
    const opMun = st.municipios.map(x => `<option value="${x.id}">${esc(x.nombre)}</option>`).join('');
    $('cadmFMunicipio').insertAdjacentHTML('beforeend', opMun);
    $('cadmFuenteMunicipio').innerHTML = opMun;
    $('cadmFCategoria').insertAdjacentHTML('beforeend',
        Object.values(st.categorias).map(x => `<option value="${x.id}">${esc(x.icono || '')} ${esc(x.nombre)}</option>`).join(''));
}

async function cargarTodo() {
    const [p, r, rr, f] = await Promise.all([
        supabaseClient.from('propuestas')
            .select('id, created_at, estado, categoria_ciudadano, categoria_ia, subtema, texto_ciudadano, respuestas, resumen_ia, es_su_barrio, rango_edad, nombre_contacto, contacto, municipio_id, barrio_id, barrio_texto, latitud, longitud, municipio:territorios_municipios!propuestas_municipio_fk(nombre), barrio:barrios_geo!propuestas_barrio_fk(barrio)')
            .order('created_at', { ascending: false }).limit(500),
        supabaseClient.from('radicados_panel').select('*').order('fecha_vencimiento', { ascending: true }).limit(300),
        supabaseClient.from('respuestas_panel').select('*').order('created_at', { ascending: false }).limit(300),
        supabaseClient.from('fuentes_municipales').select('*, municipio:territorios_municipios(nombre)').eq('activo', true).order('proxima_revision', { ascending: true, nullsFirst: true })
    ]);
    for (const x of [p, r, rr, f]) if (x.error) throw x.error;
    st.propuestas = p.data || [];
    st.radicados = r.data || [];
    st.respuestas = rr.data || [];
    st.fuentes = f.data || [];
    const vivas = new Set(st.propuestas.map(x => x.id));
    st.seleccion.forEach(id => { if (!vivas.has(id)) st.seleccion.delete(id); });
}

async function cargarAlertas() {
    try { st.alertas = await rpc('admin_alertas') || []; }
    catch (e) { st.alertas = []; console.warn('admin_alertas', e); }
    return st.alertas;
}

/* ==========================================
   ALERTAS
========================================== */
const ICONO_ALERTA = { propuesta: '📥', radicado: '⏰', respuesta: '📬', compromiso: '🤝', documento: '📚' };
const ORDEN_NIVEL = { alta: 0, media: 1, baja: 2 };

function pintarAlertas() {
    const cont = $('cadmAlertas');
    const lista = [...st.alertas].sort((a, b) => (ORDEN_NIVEL[a.nivel] - ORDEN_NIVEL[b.nivel]) || String(a.fecha).localeCompare(String(b.fecha)));
    const altas = lista.filter(a => a.nivel === 'alta').length;
    $('cadmNumAlertas').textContent = lista.length ? `${lista.length}${altas ? ` · ${altas} urgentes` : ''}` : '';
    if (!lista.length) { cont.innerHTML = '<p class="cadm-vacio">✅ Todo al día. No hay pendientes.</p>'; return; }
    cont.innerHTML = '<ul class="cadm-lista-alertas">' + lista.slice(0, 40).map(a => `
        <li class="nivel-${esc(a.nivel)}">
            <span class="cadm-ico">${ICONO_ALERTA[a.tipo] || '🔔'}</span>
            <div><strong>${esc(a.titulo)}</strong><small>${esc(a.detalle)}</small></div>
            ${botonAlerta(a)}
        </li>`).join('') + '</ul>' + (lista.length > 40 ? `<p class="cadm-ayuda">y ${lista.length - 40} más...</p>` : '');
}

function botonAlerta(a) {
    const ref = esc(a.referencia);
    switch (a.tipo) {
        case 'propuesta': return `<button type="button" class="cadm-btn" onclick="caAdmVerPropuesta('${ref}')">Revisar</button>`;
        case 'radicado': return `<button type="button" class="cadm-btn" onclick="caAdmAbrirRespuesta(${Number(a.referencia)})">Registrar respuesta</button>`;
        case 'respuesta': return `<button type="button" class="cadm-btn" onclick="caAdmPublicar(${Number(a.referencia)})">Publicar</button>`;
        case 'compromiso': return `<span class="cadm-acciones"><button type="button" class="cadm-btn" onclick="caAdmCompromiso(${Number(a.referencia)}, 'cumplido')">Cumplido</button><button type="button" class="cadm-btn sec" onclick="caAdmCompromiso(${Number(a.referencia)}, 'incumplido')">Incumplido</button></span>`;
        case 'documento': return `<span class="cadm-acciones"><button type="button" class="cadm-btn" onclick="caAdmFuenteActualizada(${Number(a.referencia)})">Ya lo actualicé</button><button type="button" class="cadm-btn sec" onclick="caAdmTab('documentos')">Ver</button></span>`;
        default: return '';
    }
}

/* ==========================================
   PROPUESTAS
========================================== */
const claveSimilar = p => [p.municipio_id, p.barrio_id || String(p.barrio_texto || '').toLowerCase().trim(), (p.categoria_ia || p.categoria_ciudadano), (p.subtema || '').toLowerCase().trim()].join('|');

function propuestasFiltradas() {
    const f = st.filtros;
    const txt = f.texto.toLowerCase().trim();
    return st.propuestas.filter(p => {
        if (f.municipio && String(p.municipio_id) !== f.municipio) return false;
        if (f.estado === 'activas' && !['recibida', 'en_revision'].includes(p.estado)) return false;
        if (f.estado && f.estado !== 'activas' && p.estado !== f.estado) return false;
        if (f.categoria && (p.categoria_ia || p.categoria_ciudadano) !== f.categoria) return false;
        if (txt) {
            const hay = [p.barrio?.barrio, p.barrio_texto, p.subtema, p.texto_ciudadano, p.resumen_ia?.resumen_objetivo].join(' ').toLowerCase();
            if (!hay.includes(txt)) return false;
        }
        return true;
    });
}

function pintarPropuestas() {
    const lista = propuestasFiltradas();
    const similares = {};
    st.propuestas.filter(p => ['recibida', 'en_revision'].includes(p.estado)).forEach(p => { const k = claveSimilar(p); similares[k] = (similares[k] || 0) + 1; });

    $('cadmTbPropuestas').innerHTML = lista.length ? lista.map(p => {
        const cat = p.categoria_ia || p.categoria_ciudadano;
        const reclas = p.categoria_ia && p.categoria_ia !== p.categoria_ciudadano;
        const nSim = similares[claveSimilar(p)] || 0;
        const seleccionable = ['recibida', 'en_revision'].includes(p.estado);
        const resumen = p.resumen_ia?.resumen_objetivo || p.texto_ciudadano;
        return `<tr>
            <td>${seleccionable ? `<input type="checkbox" ${st.seleccion.has(p.id) ? 'checked' : ''} onchange="caAdmSeleccionar('${p.id}', this.checked)" aria-label="Seleccionar">` : ''}</td>
            <td>${fecha(p.created_at)}</td>
            <td><strong>${esc(p.barrio?.barrio || p.barrio_texto || 'Sin barrio')}</strong><br><small>${esc(p.municipio?.nombre || '')}${p.es_su_barrio ? ' · vecino' : ' · no reside'}</small></td>
            <td>${iconoCat(cat)} ${esc(nombreCat(cat))}${reclas ? ' <small title="Reclasificada por IA">(IA)</small>' : ''}${p.subtema ? `<br><small>${esc(p.subtema)}</small>` : ''}
                ${nSim > 1 && seleccionable ? `<br><button type="button" class="cadm-link" onclick="caAdmSeleccionarSimilares('${p.id}')">👥 ${nSim} similares</button>` : ''}</td>
            <td class="cadm-resumen">${esc(resumen.length > 160 ? resumen.slice(0, 160) + '…' : resumen)}</td>
            <td>${badgeEstado(p.estado)}</td>
            <td><button type="button" class="cadm-btn" onclick="caAdmVerPropuesta('${p.id}')">Ver</button></td>
        </tr>`;
    }).join('') : '<tr><td colspan="7" class="cadm-vacio">No hay propuestas con estos filtros.</td></tr>';
    actualizarSeleccion();
}

function actualizarSeleccion() {
    const n = st.seleccion.size;
    $('cadmSelInfo').textContent = n ? `${n} propuesta(s) seleccionada(s) para radicar juntas.` : 'Selecciona propuestas para radicarlas juntas.';
    $('cadmBtnRadicarSel').disabled = !n;
}

function seleccionar(id, marcado) { marcado ? st.seleccion.add(id) : st.seleccion.delete(id); actualizarSeleccion(); }

function seleccionarSimilares(id) {
    const base = st.propuestas.find(p => p.id === id);
    if (!base) return;
    const k = claveSimilar(base);
    st.propuestas.filter(p => ['recibida', 'en_revision'].includes(p.estado) && claveSimilar(p) === k).forEach(p => st.seleccion.add(p.id));
    pintarPropuestas();
}

async function verPropuesta(id) {
    let p = st.propuestas.find(x => x.id === id);
    if (!p) { await recargar(); p = st.propuestas.find(x => x.id === id); }
    if (!p) return alert('No se encontró la propuesta.');
    const { data: hist } = await supabaseClient.from('propuesta_historial').select('estado, nota, created_at').eq('propuesta_id', id).order('id');
    const ia = p.resumen_ia;
    const resp = Object.entries(p.respuestas || {}).map(([k, v]) => `<li><strong>${esc(k.replace(/_/g, ' '))}:</strong> ${esc(Array.isArray(v) ? v.join(', ') : v)}</li>`).join('');
    const rangos = { menor_18: 'Menor de 18', '18_28': '18 a 28', '29_59': '29 a 59', '60_mas': '60 o más' };
    const editable = ['recibida', 'en_revision'].includes(p.estado);
    abrirModal(`
        <h3>${iconoCat(p.categoria_ciudadano)} ${esc(nombreCat(p.categoria_ciudadano))} ${badgeEstado(p.estado)}</h3>
        <p class="cadm-ayuda">${esc(p.barrio?.barrio || p.barrio_texto || 'Sin barrio')}, ${esc(p.municipio?.nombre || '')} · recibida el ${fecha(p.created_at)} · ${p.es_su_barrio ? 'el ciudadano vive en el barrio' : 'el ciudadano no vive en el barrio'}</p>
        ${ia ? `<div class="cadm-ia"><strong>🤖 Resumen IA:</strong> ${esc(ia.resumen_objetivo)}<br>
            <small>Tema: ${esc(ia.subtema)} · Categoría IA: ${esc(nombreCat(ia.categoria_ia))} · Dependencia sugerida: ${esc(ia.dependencia_sugerida)}
            ${ia.es_peticion_formal ? ' · ⚠️ parece petición formal' : ''}${ia.es_emergencia ? ' · 🚨 posible emergencia' : ''}</small></div>` : '<p class="cadm-ayuda">Sin resumen de IA.</p>'}
        <h4>Texto del ciudadano</h4><p class="cadm-texto">${esc(p.texto_ciudadano)}</p>
        ${resp ? `<h4>Respuestas del formulario</h4><ul>${resp}</ul>` : ''}
        <h4>Contacto</h4><p>${esc(p.nombre_contacto || '—')} · ${esc(p.contacto || '—')} · Edad: ${esc(rangos[p.rango_edad] || '—')}</p>
        <h4>Historial</h4><ul class="cadm-historial">${(hist || []).map(h => `<li>${fecha(h.created_at)} · ${badgeEstado(h.estado)}${h.nota ? ` — ${esc(h.nota)}` : ''}</li>`).join('')}</ul>
        ${editable ? `<div class="cadm-acciones-modal">
            ${p.estado === 'recibida' ? `<button type="button" class="cadm-btn sec" onclick="caAdmEstado('${p.id}', 'en_revision')">👀 Marcar en revisión</button>` : ''}
            <button type="button" class="cadm-btn rojo" onclick="caAdmEstado('${p.id}', 'descartada')">Descartar</button>
            <button type="button" class="cadm-btn" onclick="caAdmAbrirRadicar(['${p.id}'])">📨 Radicar</button>
        </div>` : ''}`);
}

async function cambiarEstado(id, estado) {
    let nota = null;
    if (estado === 'descartada') {
        nota = prompt('¿Por qué se descarta? El ciudadano verá este mensaje (ej: "Ya existe un radicado con la misma solicitud" o "No es competencia municipal").');
        if (!nota || !nota.trim()) return;
    }
    try {
        await rpc('admin_cambiar_estado_propuesta', { p_id: id, p_estado: estado, p_nota: nota });
        cerrarModal();
        await recargar();
    } catch (e) { alert(mensajeError(e)); }
}

/* ==========================================
   RADICAR
========================================== */
function abrirRadicar(ids) {
    const lista = (ids && ids.length) ? ids : [...st.seleccion];
    const props = st.propuestas.filter(p => lista.includes(p.id));
    if (!props.length) return;
    const municipios = new Set(props.map(p => p.municipio_id));
    if (municipios.size > 1) return alert('Las propuestas seleccionadas son de municipios distintos. Radica cada municipio por separado.');
    const mun = props[0].municipio?.nombre || '';
    const dep = props.find(p => p.resumen_ia?.dependencia_sugerida)?.resumen_ia?.dependencia_sugerida || '';
    abrirModal(`
        <h3>📨 Radicar ${props.length} propuesta(s)</h3>
        <p class="cadm-ayuda">${props.map(p => `${esc(p.barrio?.barrio || p.barrio_texto || '')} · ${esc(p.subtema || nombreCat(p.categoria_ciudadano))}`).join('<br>')}</p>
        <form class="cadm-form" onsubmit="caAdmRadicar(event)">
            <input type="hidden" id="cadmRadIds" value="${esc(JSON.stringify(props.map(p => p.id)))}">
            <label>Número de radicado *<input id="cadmRadNumero" required placeholder="Ej: 2026-ER-012345"></label>
            <label>Entidad *<input id="cadmRadEntidad" required value="Alcaldía de ${esc(mun)}"></label>
            <label>Dependencia<input id="cadmRadDependencia" value="${esc(dep !== 'Otra' ? dep : '')}"></label>
            <label>Fecha de radicación *<input id="cadmRadFecha" type="date" required value="${hoyISO()}" max="${hoyISO()}"></label>
            <label>Tipo de petición
                <select id="cadmRadTipo">
                    <option value="general">General · 15 días hábiles</option>
                    <option value="documentos">Información o documentos · 10 días hábiles</option>
                    <option value="consulta">Consulta · 30 días hábiles</option>
                </select></label>
            <label>Canal<select id="cadmRadCanal"><option>Ventanilla única</option><option>Correo electrónico</option><option>Portal web PQRSD</option><option>Otro</option></select></label>
            <label class="ancho">Notas internas<textarea id="cadmRadNotas" rows="2"></textarea></label>
            <p class="cadm-ayuda ancho">Al guardar, la fecha de vencimiento se calcula sola y cada ciudadano recibe un aviso en la app con el número de radicado.</p>
            <button type="submit" class="cadm-btn ancho" id="cadmRadBoton">Guardar radicado</button>
        </form>`);
}

async function radicar(ev) {
    ev.preventDefault();
    const boton = $('cadmRadBoton'); boton.disabled = true;
    try {
        await rpc('admin_radicar', {
            p_propuestas: JSON.parse($('cadmRadIds').value),
            p_numero: $('cadmRadNumero').value, p_entidad: $('cadmRadEntidad').value,
            p_fecha: $('cadmRadFecha').value, p_tipo: $('cadmRadTipo').value,
            p_dependencia: $('cadmRadDependencia').value || null, p_canal: $('cadmRadCanal').value,
            p_notas: $('cadmRadNotas').value || null
        });
        st.seleccion.clear();
        cerrarModal();
        await recargar();
        cambiarTab('radicados');
    } catch (e) { alert(mensajeError(e)); boton.disabled = false; }
}

/* ==========================================
   RADICADOS
========================================== */
function semaforo(r) {
    if (r.estado !== 'en_tramite') return `<span class="cadm-badge gris">${fecha(r.fecha_vencimiento)}</span>`;
    const d = r.dias_restantes;
    const c = d < 0 ? 'rojo' : (d <= 3 ? 'amarillo' : 'verde');
    const t = d < 0 ? `Vencido hace ${-d} día(s) hábil(es)` : (d === 0 ? 'Vence hoy' : `${d} día(s) hábil(es)`);
    return `<span class="cadm-badge ${c}" title="${t}">${fecha(r.fecha_vencimiento)}</span><br><small>${t}</small>`;
}
const ESTADO_RAD = { en_tramite: 'En trámite', respondido: 'Respondido', trasladado: 'Trasladado', cerrado: 'Cerrado' };

function pintarRadicados() {
    $('cadmTbRadicados').innerHTML = st.radicados.length ? st.radicados.map(r => `<tr>
        <td><strong>${esc(r.numero_radicado)}</strong><br><small>${esc(r.canal || '')}</small></td>
        <td>${esc(r.entidad)}${r.dependencia ? `<br><small>${esc(r.dependencia)}</small>` : ''}</td>
        <td>${esc(r.municipio || '')}</td>
        <td>${fecha(r.fecha_radicacion)}</td>
        <td>${semaforo(r)}</td>
        <td>${r.n_propuestas}</td>
        <td>${esc(ESTADO_RAD[r.estado] || r.estado)}</td>
        <td>${r.estado === 'en_tramite' ? `<button type="button" class="cadm-btn" onclick="caAdmAbrirRespuesta(${r.id})">Registrar respuesta</button>` : ''}</td>
    </tr>`).join('') : '<tr><td colspan="8" class="cadm-vacio">Aún no hay radicados.</td></tr>';
}

/* ==========================================
   RESPUESTAS
========================================== */
function abrirRespuesta(radicadoId) {
    const r = st.radicados.find(x => x.id === radicadoId);
    if (!r) return alert('No se encontró el radicado.');
    abrirModal(`
        <h3>📬 Respuesta al radicado ${esc(r.numero_radicado)}</h3>
        <p class="cadm-ayuda">${esc(r.entidad)} · radicado el ${fecha(r.fecha_radicacion)} · vencía el ${fecha(r.fecha_vencimiento)}</p>
        <form class="cadm-form" onsubmit="caAdmGuardarRespuesta(event, ${r.id})">
            <label>Fecha de la respuesta *<input id="cadmResFecha" type="date" required value="${hoyISO()}" max="${hoyISO()}"></label>
            <label>Tipo de respuesta *<select id="cadmResTipo" onchange="document.getElementById('cadmResTraslado').parentElement.style.display = this.value === 'trasladada' ? '' : 'none'">
                ${Object.entries(TIPOS_RESPUESTA).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
            <label class="ancho" style="display:none">Entidad a la que se trasladó<input id="cadmResTraslado"></label>
            <label class="ancho">Resumen para el ciudadano * <small>(3 o 4 líneas, lenguaje sencillo: qué respondieron, qué va a pasar y cuándo)</small>
                <textarea id="cadmResResumen" rows="4" required maxlength="600"></textarea></label>
            <label class="ancho">Enlace al documento oficial (PDF)<input id="cadmResUrl" type="url" placeholder="https://..."></label>
            <label>Fecha del compromiso<input id="cadmResCompFecha" type="date"></label>
            <label>¿Qué se comprometieron a hacer?<input id="cadmResComp" placeholder="Ej: Reparar la vía de la calle 5"></label>
            <label class="ancho cadm-check"><input type="checkbox" id="cadmResPublicar"> Publicar ya al ciudadano (si no, queda como pendiente para revisarla)</label>
            <button type="submit" class="cadm-btn ancho" id="cadmResBoton">Guardar respuesta</button>
        </form>`);
}

async function guardarRespuesta(ev, radicadoId) {
    ev.preventDefault();
    const tipo = $('cadmResTipo').value;
    const compFecha = $('cadmResCompFecha').value || null;
    if (compFecha && !$('cadmResComp').value.trim()) return alert('Describe el compromiso o borra la fecha.');
    const boton = $('cadmResBoton'); boton.disabled = true;
    try {
        await rpc('admin_registrar_respuesta', {
            p_radicado: radicadoId, p_fecha: $('cadmResFecha').value, p_tipo: tipo,
            p_resumen: $('cadmResResumen').value, p_url: $('cadmResUrl').value || null,
            p_entidad_traslado: tipo === 'trasladada' ? ($('cadmResTraslado').value || null) : null,
            p_compromiso_fecha: compFecha, p_compromiso: $('cadmResComp').value || null,
            p_publicar: $('cadmResPublicar').checked
        });
        cerrarModal();
        await recargar();
        cambiarTab('respuestas');
        if (tipo === 'trasladada') alert('Respuesta guardada. Cuando tengas el nuevo número de radicado de la otra entidad, radica de nuevo las propuestas desde la pestaña Propuestas (filtra por estado "Respondida").');
    } catch (e) { alert(mensajeError(e)); boton.disabled = false; }
}

function pintarRespuestas() {
    const comp = r => {
        if (!r.compromiso_fecha) return '—';
        const est = { pendiente: '<span class="cadm-badge amarillo">Pendiente</span>', cumplido: '<span class="cadm-badge verde">Cumplido</span>', incumplido: '<span class="cadm-badge rojo">Incumplido</span>' }[r.compromiso_estado] || '';
        const botones = r.compromiso_estado === 'pendiente'
            ? `<br><button type="button" class="cadm-link" onclick="caAdmCompromiso(${r.id}, 'cumplido')">Marcar cumplido</button> · <button type="button" class="cadm-link" onclick="caAdmCompromiso(${r.id}, 'incumplido')">Incumplido</button>` : '';
        return `${fecha(r.compromiso_fecha)} ${est}<br><small>${esc(r.compromiso_descripcion || '')}</small>${botones}`;
    };
    $('cadmTbRespuestas').innerHTML = st.respuestas.length ? st.respuestas.map(r => `<tr>
        <td><strong>${esc(r.numero_radicado)}</strong><br><small>${esc(r.entidad)}</small></td>
        <td>${esc(TIPOS_RESPUESTA[r.tipo] || r.tipo)}<br><small>${fecha(r.fecha_respuesta)}</small>${r.documento_url ? `<br><a href="${esc(r.documento_url)}" target="_blank" rel="noopener">Ver documento</a>` : ''}</td>
        <td class="cadm-resumen">${esc(r.resumen_ciudadano)}</td>
        <td>${comp(r)}</td>
        <td>${r.publicada ? `<span class="cadm-badge verde">Publicada</span><br><small>${fecha(r.publicada_at)}</small>` : `<button type="button" class="cadm-btn" onclick="caAdmPublicar(${r.id})">Publicar al ciudadano</button>`}</td>
    </tr>`).join('') : '<tr><td colspan="5" class="cadm-vacio">Aún no hay respuestas registradas.</td></tr>';
}

async function publicar(id) {
    const r = st.respuestas.find(x => x.id === id);
    if (r && !confirm(`Se enviará este resumen a los ciudadanos:\n\n"${r.resumen_ciudadano}"\n\n¿Publicar?`)) return;
    try { await rpc('admin_publicar_respuesta', { p_respuesta: id }); await recargar(); }
    catch (e) { alert(mensajeError(e)); }
}

async function compromiso(id, estado) {
    if (!confirm(estado === 'cumplido' ? '¿Confirmas que la entidad cumplió? Se cerrarán las propuestas y se avisará a los ciudadanos.' : '¿Marcar como incumplido? Se avisará a los ciudadanos que harás seguimiento.')) return;
    try { await rpc('admin_compromiso', { p_respuesta: id, p_estado: estado }); await recargar(); }
    catch (e) { alert(mensajeError(e)); }
}

/* ==========================================
   DOCUMENTOS MUNICIPALES
========================================== */
function pintarFuentes() {
    const hoy = hoyISO();
    const en7 = new Date(Date.now() + 7 * 864e5 - 5 * 3600e3).toISOString().slice(0, 10);
    const freq = d => (FRECUENCIAS.find(x => x[0] === d) || [d, `Cada ${d} días`])[1];
    $('cadmTbFuentes').innerHTML = st.fuentes.length ? st.fuentes.map(f => {
        let est;
        if (!f.ultima_actualizacion) est = '<span class="cadm-badge rojo">Sin cargar</span>';
        else if (f.proxima_revision < hoy) est = `<span class="cadm-badge rojo">${fecha(f.proxima_revision)}</span><br><small>Desactualizado</small>`;
        else if (f.proxima_revision <= en7) est = `<span class="cadm-badge amarillo">${fecha(f.proxima_revision)}</span><br><small>Revisar pronto</small>`;
        else est = `<span class="cadm-badge verde">${fecha(f.proxima_revision)}</span>`;
        return `<tr>
            <td>${esc(f.municipio?.nombre || 'General')}</td>
            <td><strong>${esc(f.nombre)}</strong><br><small>${esc(TIPOS_FUENTE[f.tipo] || f.tipo)}${f.responsable ? ' · ' + esc(f.responsable) : ''}</small>
                ${f.url ? `<br><a href="${esc(f.url)}" target="_blank" rel="noopener">Abrir fuente oficial</a>` : ''}</td>
            <td>${esc(freq(f.frecuencia_dias))}</td>
            <td>${fecha(f.ultima_actualizacion)}</td>
            <td>${est}</td>
            <td><div class="cadm-acciones">
                <button type="button" class="cadm-btn" onclick="caAdmFuenteActualizada(${f.id})">✔ Actualizado</button>
                <button type="button" class="cadm-btn sec" onclick="caAdmEditarFuente(${f.id})">Editar</button>
                <button type="button" class="cadm-btn sec" onclick="caAdmQuitarFuente(${f.id})">Quitar</button>
            </div></td>
        </tr>`;
    }).join('') : '<tr><td colspan="6" class="cadm-vacio">Aún no hay documentos registrados. Empieza por el Plan de Desarrollo y la ejecución presupuestal de cada municipio.</td></tr>';
}

function limpiarFuente() {
    ['cadmFuenteId', 'cadmFuenteNombre', 'cadmFuenteUrl', 'cadmFuenteFecha', 'cadmFuenteResponsable'].forEach(id => { $(id).value = ''; });
    $('cadmFuenteFrecuencia').value = '90';
    $('cadmFuenteTipo').value = 'otro';
    $('cadmFuenteBoton').textContent = '➕ Agregar documento';
}

function editarFuente(id) {
    const f = st.fuentes.find(x => x.id === id);
    if (!f) return;
    $('cadmFuenteId').value = f.id;
    $('cadmFuenteMunicipio').value = f.municipio_id || '';
    $('cadmFuenteNombre').value = f.nombre || '';
    $('cadmFuenteTipo').value = f.tipo || 'otro';
    $('cadmFuenteUrl').value = f.url || '';
    if (![...$('cadmFuenteFrecuencia').options].some(o => o.value === String(f.frecuencia_dias))) {
        $('cadmFuenteFrecuencia').insertAdjacentHTML('beforeend', `<option value="${f.frecuencia_dias}">Cada ${f.frecuencia_dias} días</option>`);
    }
    $('cadmFuenteFrecuencia').value = String(f.frecuencia_dias);
    $('cadmFuenteFecha').value = f.ultima_actualizacion || '';
    $('cadmFuenteResponsable').value = f.responsable || '';
    $('cadmFuenteBoton').textContent = '💾 Guardar cambios';
    $('cadmFuenteNombre').focus();
}

async function guardarFuente(ev) {
    ev.preventDefault();
    const id = $('cadmFuenteId').value;
    const fila = {
        municipio_id: Number($('cadmFuenteMunicipio').value) || null,
        nombre: $('cadmFuenteNombre').value.trim(),
        tipo: $('cadmFuenteTipo').value,
        url: $('cadmFuenteUrl').value.trim() || null,
        frecuencia_dias: Number($('cadmFuenteFrecuencia').value),
        ultima_actualizacion: $('cadmFuenteFecha').value || null,
        responsable: $('cadmFuenteResponsable').value.trim() || null
    };
    try {
        const q = id ? supabaseClient.from('fuentes_municipales').update(fila).eq('id', Number(id))
                     : supabaseClient.from('fuentes_municipales').insert([fila]);
        const { error } = await q;
        if (error) throw error;
        limpiarFuente();
        await recargar();
    } catch (e) { alert(mensajeError(e)); }
}

async function fuenteActualizada(id) {
    const f = st.fuentes.find(x => x.id === id);
    const dia = prompt(`¿En qué fecha se actualizó "${f ? f.nombre : 'el documento'}"? (AAAA-MM-DD)`, hoyISO());
    if (!dia) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return alert('Escribe la fecha como AAAA-MM-DD, por ejemplo ' + hoyISO());
    try { await rpc('admin_fuente_actualizada', { p_id: id, p_fecha: dia }); await recargar(); }
    catch (e) { alert(mensajeError(e)); }
}

async function quitarFuente(id) {
    if (!confirm('¿Quitar este documento de la lista? Dejarás de recibir avisos sobre él.')) return;
    try {
        const { error } = await supabaseClient.from('fuentes_municipales').update({ activo: false }).eq('id', id);
        if (error) throw error;
        await recargar();
    } catch (e) { alert(mensajeError(e)); }
}

/* ==========================================
   CICLO PRINCIPAL
========================================== */
function pintarTodo() {
    pintarAlertas();
    pintarPropuestas();
    pintarRadicados();
    pintarRespuestas();
    pintarFuentes();
}

async function recargar() {
    try {
        await Promise.all([cargarTodo(), cargarAlertas()]);
        pintarTodo();
    } catch (e) {
        $('cadmAlertas').innerHTML = `<p class="cadm-error">${esc(mensajeError(e))}</p>`;
        console.warn('Propuestas ciudadanas', e);
    }
}

async function cargar() {
    montar();
    cambiarTab(st.pestana);
    try { await cargarCatalogos(); } catch (e) { console.warn(e); }
    await recargar();
}

// Número para el menú lateral: propuestas nuevas + alertas urgentes
async function contarPendientes() {
    const [alertas, nuevas] = await Promise.all([
        cargarAlertas(),
        supabaseClient.from('propuestas').select('id', { count: 'exact', head: true }).eq('estado', 'recibida')
    ]);
    return (nuevas.count || 0) + alertas.filter(a => a.nivel === 'alta' && a.tipo !== 'propuesta').length;
}

// Revisa alertas cada 5 minutos y avisa en el escritorio las urgentes (una vez al día por cada una)
function iniciarVigilancia(notificar) {
    const revisar = async () => {
        const alertas = await cargarAlertas();
        const dia = hoyISO();
        const vistas = JSON.parse(localStorage.getItem('cadmAvisadas') || '{}');
        Object.keys(vistas).forEach(k => { if (vistas[k] !== dia) delete vistas[k]; });
        const nuevas = alertas.filter(a => a.nivel === 'alta' && !vistas[a.tipo + a.referencia]);
        if (nuevas.length && typeof notificar === 'function') {
            notificar(nuevas.length === 1 ? nuevas[0].titulo : `${nuevas.length} pendientes urgentes en Propuestas ciudadanas`,
                      nuevas.length === 1 ? nuevas[0].detalle : nuevas.slice(0, 3).map(a => a.titulo).join(' · '));
        }
        nuevas.forEach(a => { vistas[a.tipo + a.referencia] = dia; });
        localStorage.setItem('cadmAvisadas', JSON.stringify(vistas));
        if ($('panelPropuestasCA')?.style.display === 'block') pintarAlertas();
    };
    revisar();
    setInterval(revisar, 5 * 60 * 1000);

    // Propuesta nueva en tiempo real
    supabaseClient.channel('cadm-propuestas')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'propuestas' }, () => {
            if (typeof notificar === 'function') notificar('Nueva propuesta ciudadana', 'Llegó una propuesta nueva a Ciudadanía Activa.');
            if ($('panelPropuestasCA')?.style.display === 'block') recargar();
        })
        .subscribe();
}

export function crearCiudadaniaAdmin() {
    return { cargar, contarPendientes, iniciarVigilancia };
}

Object.assign(window, {
    caAdmTab: cambiarTab, caAdmRecargar: recargar, caAdmCerrarModal: cerrarModal,
    caAdmFiltro: () => {
        st.filtros = { municipio: $('cadmFMunicipio').value, estado: $('cadmFEstado').value, categoria: $('cadmFCategoria').value, texto: $('cadmFTexto').value };
        pintarPropuestas();
    },
    caAdmSeleccionar: seleccionar, caAdmSeleccionarSimilares: seleccionarSimilares,
    caAdmVerPropuesta: verPropuesta, caAdmEstado: cambiarEstado,
    caAdmAbrirRadicar: abrirRadicar, caAdmRadicar: radicar,
    caAdmAbrirRespuesta: abrirRespuesta, caAdmGuardarRespuesta: guardarRespuesta,
    caAdmPublicar: publicar, caAdmCompromiso: compromiso,
    caAdmGuardarFuente: guardarFuente, caAdmEditarFuente: editarFuente, caAdmLimpiarFuente: limpiarFuente,
    caAdmFuenteActualizada: fuenteActualizada, caAdmQuitarFuente: quitarFuente
});
