/* ==========================================
   modules/ciudadania/ciudadania.js
   Ciudadanía Activa: propuesta ciudadana en pasos.
   1. Categoría  2. Lugar (mi barrio u otro)  3. Preguntas + texto abierto  4. Revisión y envío
   - Categorías y preguntas vienen de Supabase (tablas categorias / preguntas): se cambian sin publicar la app.
   - Municipios: territorios_municipios (activos). Barrios: barrios_geo + barrios_alias.
   - Nombre, contacto, edad y residencia los completa Supabase (trigger tg_propuesta_completar).
   También alimenta la lista de barrios de "Datos personales", la pantalla "Mis propuestas"
   y los avisos personales de la campana (tabla notificaciones_usuario).
========================================== */
import { supabaseClient } from '../../core/supabaseClient.js';
import { datosUsuarioApp, emailUsuarioApp, obtenerSesionActual, irALogin } from '../../core/authService.js';
import { escaparHtml, mostrarToast, registrarErrorApp } from '../../core/utils.js';
import { mostrarSeccion, alEntrarEnSeccion } from '../../core/navigation.js';
import { registrarNovedadCampana } from '../../core/notifications.js';

const SECCION = 'reporte-ciudadania-activa';
const TEXTO_MIN = 10;
const TEXTO_MAX = 600;

const cache = { categorias: null, preguntas: null, municipios: null, barrios: {} };

const estadoCA = {
    paso: 1,
    categoria: null,        // { id, nombre, icono }
    lugarModo: 'mio',       // 'mio' | 'otro'
    residencia: { municipioId: null, municipioNombre: '', barrioId: null, barrioNombre: '' },
    lugar: { municipioId: null, municipioNombre: '', barrioId: null, barrioNombre: '', lat: null, lng: null },
    respuestas: {},
    texto: '',
    enviando: false,
    analisis: null,         // resultado de Gemini (o null si no se pudo)
    analisisClave: '',      // evita volver a llamar a la IA si nada cambió
    analizando: false
};

/* ---------- utilidades ---------- */
const $ = id => document.getElementById(id);
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();

function mostrarAviso(texto) {
    const aviso = $('caAvisoPerfil');
    if (!aviso) return;
    aviso.textContent = texto || '';
    aviso.hidden = !texto;
}

/* ---------- datos desde Supabase (con caché) ---------- */
async function cargarCatalogos() {
    if (cache.categorias && cache.preguntas && cache.municipios) return;
    const [cats, pregs, muns] = await Promise.all([
        supabaseClient.from('categorias').select('id, nombre, icono, orden').eq('activo', true).order('orden'),
        supabaseClient.from('preguntas').select('categoria_id, orden, clave, texto, tipo, opciones, obligatoria')
            .eq('activo', true).order('orden'),
        supabaseClient.from('territorios_municipios').select('id, nombre, orden').eq('activo', true)
            .order('orden').order('nombre')
    ]);
    for (const r of [cats, pregs, muns]) if (r.error) throw r.error;
    cache.categorias = cats.data || [];
    cache.preguntas = pregs.data || [];
    cache.municipios = muns.data || [];
}

// Barrios oficiales + alias (nombres populares) de un municipio
async function cargarBarrios(municipioNombre) {
    const clave = norm(municipioNombre);
    if (!clave) return { opciones: [], indice: new Map() };
    if (cache.barrios[clave]) return cache.barrios[clave];

    const sinTilde = municipioNombre.normalize('NFD').replace(/[̀-ͯ]/g, '');
    const filtro = `municipio.ilike.${municipioNombre},municipio.ilike.${sinTilde}`;

    const [oficiales, alias] = await Promise.all([
        supabaseClient.from('barrios_geo').select('id, barrio, tipo, comuna_nombre, centro_lat, centro_lng').or(filtro).not('oculto', 'is', true).order('barrio'),
        supabaseClient.from('barrios_alias').select('alias, barrio_id, barrios_geo!inner(municipio, barrio)')
            .or(filtro, { referencedTable: 'barrios_geo' })
    ]);
    if (oficiales.error) throw oficiales.error;

    const opciones = [];
    const indice = new Map();
    (oficiales.data || []).forEach(b => {
        const etiqueta = b.tipo === 'vereda' ? 'Vereda' : (b.comuna_nombre ? `Comuna ${b.comuna_nombre}` : 'Barrio');
        opciones.push({ valor: b.barrio, etiqueta });
        indice.set(norm(b.barrio), { id: b.id, nombre: b.barrio, lat: b.centro_lat, lng: b.centro_lng });
    });
    // Si la tabla de alias no existe o falla, se sigue solo con los oficiales
    (alias.error ? [] : (alias.data || [])).forEach(a => {
        const oficial = a.barrios_geo?.barrio || '';
        opciones.push({ valor: a.alias, etiqueta: `Sector de ${oficial}` });
        if (!indice.has(norm(a.alias))) indice.set(norm(a.alias), { id: a.barrio_id, nombre: oficial });
    });
    opciones.sort((x, y) => x.valor.localeCompare(y.valor, 'es'));

    cache.barrios[clave] = { opciones, indice };
    return cache.barrios[clave];
}

function llenarDatalist(datalistId, opciones) {
    const lista = $(datalistId);
    if (!lista) return;
    lista.innerHTML = opciones
        .map(o => `<option value="${escaparHtml(o.valor)}">${escaparHtml(o.etiqueta)}</option>`)
        .join('');
}

/* ---------- navegación entre pasos ---------- */
function irPaso(n) {
    estadoCA.paso = n;
    for (let i = 1; i <= 5; i++) $('caPaso' + i)?.classList.toggle('activo', i === n);
    const barras = document.querySelectorAll('#caProgreso span');
    barras.forEach((b, i) => b.classList.toggle('activo', i < Math.min(n, 4)));
    const progreso = $('caProgreso');
    if (progreso) progreso.style.visibility = n === 5 ? 'hidden' : 'visible';
    $(SECCION)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function volver() {
    if (estadoCA.paso > 1 && estadoCA.paso < 5) irPaso(estadoCA.paso - 1);
    else if (typeof window.volverAtras === 'function') window.volverAtras('menu-crear-reporte');
    else mostrarSeccion('menu-crear-reporte', true);
}

/* ---------- PASO 1: categorías ---------- */
function pintarCategorias() {
    const cont = $('caCategorias');
    if (!cont) return;
    if (!cache.categorias.length) {
        cont.innerHTML = '<p class="ca-ayuda">No hay categorías disponibles en este momento.</p>';
        return;
    }
    cont.innerHTML = cache.categorias.map(c => `
        <button type="button" class="ca-cat" onclick="caElegirCategoria('${escaparHtml(c.id)}')">
            <span class="ca-cat-icono">${escaparHtml(c.icono || '💡')}</span>
            <span>${escaparHtml(c.nombre)}</span>
        </button>`).join('');
}

function elegirCategoria(id) {
    const cat = cache.categorias.find(c => c.id === id);
    if (!cat) return;
    if (estadoCA.categoria?.id !== id) estadoCA.respuestas = {};
    estadoCA.categoria = cat;
    prepararPasoLugar();
    irPaso(2);
}

/* ---------- PASO 2: lugar ---------- */
async function prepararPasoLugar() {
    const usuario = datosUsuarioApp();
    const res = estadoCA.residencia;
    const mun = (cache.municipios || []).find(m => norm(m.nombre) === norm(usuario.municipio));

    res.municipioId = mun ? mun.id : null;
    res.municipioNombre = mun ? mun.nombre : (usuario.municipio || '');
    res.barrioId = null;
    res.barrioNombre = usuario.barrio || '';

    // Selector de municipios (para "otro lugar")
    const select = $('caMunicipio');
    if (select && !select.options.length) {
        select.innerHTML = '<option value="">Selecciona el municipio</option>' +
            cache.municipios.map(m => `<option value="${m.id}">${escaparHtml(m.nombre)}</option>`).join('');
    }

    const etiqueta = $('caMiBarrioTexto');
    const opcionMia = $('caOpcionMiBarrio');

    if (!usuario.municipio || !usuario.barrio) {
        if (opcionMia) opcionMia.hidden = true;
        mostrarAviso('Aún no tienes tu barrio y municipio en "Datos personales". Puedes elegir el lugar aquí abajo.');
        marcarModo('otro');
        return;
    }
    if (!mun) {
        if (opcionMia) opcionMia.hidden = true;
        mostrarAviso(`Todavía no recibimos propuestas para ${usuario.municipio}. Puedes elegir otro municipio.`);
        marcarModo('otro');
        return;
    }

    if (opcionMia) opcionMia.hidden = false;
    if (etiqueta) etiqueta.textContent = `${usuario.barrio} (${mun.nombre})`;

    try {
        const { indice } = await cargarBarrios(mun.nombre);
        const encontrado = indice.get(norm(usuario.barrio));
        if (encontrado) { res.barrioId = encontrado.id; res.barrioNombre = encontrado.nombre; }
        mostrarAviso('');
    } catch (e) {
        registrarErrorApp('ciudadania.barriosResidencia', e);
    }
    marcarModo(estadoCA.lugarModo || 'mio');
}

function marcarModo(modo) {
    estadoCA.lugarModo = modo;
    document.querySelectorAll('input[name="caLugar"]').forEach(r => { r.checked = r.value === modo; });
    const otro = $('caOtroLugar');
    if (otro) otro.hidden = modo !== 'otro';
    if (modo === 'otro') setTimeout(prepararMapaLugar, 50);

    const select = $('caMunicipio');
    if (select) {
        select.disabled = modo === 'mio';
        if (modo === 'mio' && estadoCA.residencia.municipioId) {
            select.value = String(estadoCA.residencia.municipioId);
            cambiarMunicipio();
        }
    }
}

async function cambiarMunicipio() {
    const select = $('caMunicipio');
    const mun = (cache.municipios || []).find(m => String(m.id) === select?.value);
    const input = $('caBarrio');
    if (input && input.dataset.municipio && input.dataset.municipio !== select?.value && !estadoCA.desdeGPS) { input.value = ''; quitarPunto(); }
    if (input) input.dataset.municipio = select?.value || '';
    estadoCA.desdeGPS = false;
    if (mun && mapaLugar && !estadoCA.lugar.lat) centrarEnMunicipio(mun.nombre);
}

/* ---------- Mapa del lugar: el barrio se escribe, se busca en el mapa, se toma del GPS o se marca tocando ---------- */
let mapaLugar = null, marcaLugar = null;
const nominatim = 'https://nominatim.openstreetmap.org';
const ayudaLugar = t => { const e = $('caUbicAyuda'); if (e) e.textContent = t; };
const municipioElegido = () => (cache.municipios || []).find(m => String(m.id) === $('caMunicipio')?.value);
function quitarPunto() { estadoCA.lugar.lat = estadoCA.lugar.lng = null; if (marcaLugar) { marcaLugar.remove(); marcaLugar = null; } }
function ponerPunto(lat, lng, zoom) {
    estadoCA.lugar.lat = lat; estadoCA.lugar.lng = lng;
    if (!mapaLugar) return;
    if (!marcaLugar) marcaLugar = L.marker([lat, lng], { draggable: true }).addTo(mapaLugar).on('dragend', e => { const p = e.target.getLatLng(); ponerPunto(p.lat, p.lng); });
    else marcaLugar.setLatLng([lat, lng]);
    mapaLugar.setView([lat, lng], zoom || Math.max(mapaLugar.getZoom(), 16));
}
async function centrarEnMunicipio(nombre) {
    try {
        const j = await (await fetch(`${nominatim}/search?format=jsonv2&limit=1&countrycodes=co&q=${encodeURIComponent(nombre + ', Santander')}`)).json();
        if (j && j[0] && mapaLugar && estadoCA.lugar.lat == null) mapaLugar.setView([+j[0].lat, +j[0].lon], 14);
    } catch (e) {}
}
function prepararMapaLugar() {
    const div = $('caMapa');
    if (!div || !window.L) return;
    div.hidden = false;
    if (!mapaLugar) {
        mapaLugar = L.map(div).setView([7.1, -73.11], 12);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(mapaLugar);
        mapaLugar.on('click', e => { ponerPunto(e.latlng.lat, e.latlng.lng); nombreDesdePunto(e.latlng.lat, e.latlng.lng, false); });
        const mun = municipioElegido();
        if (mun) centrarEnMunicipio(mun.nombre);
    }
    setTimeout(() => mapaLugar.invalidateSize(), 150);
}
// Con el punto, OpenStreetMap dice en qué barrio queda
async function nombreDesdePunto(lat, lng, reemplazar) {
    try {
        const j = await (await fetch(`${nominatim}/reverse?format=jsonv2&zoom=16&addressdetails=1&lat=${lat}&lon=${lng}`)).json();
        const a = (j && j.address) || {};
        const barrio = a.neighbourhood || a.suburb || a.quarter || a.residential || a.hamlet || a.village || '';
        const ciudad = a.city || a.town || a.municipality || a.village || '';
        const mun = (cache.municipios || []).find(m => norm(m.nombre) === norm(ciudad));
        const sel = $('caMunicipio');
        if (mun && sel && sel.value !== String(mun.id)) { estadoCA.desdeGPS = true; sel.value = String(mun.id); cambiarMunicipio(); }
        const input = $('caBarrio');
        if (barrio && input && (reemplazar || !input.value.trim())) input.value = barrio;
        ayudaLugar(barrio ? `📍 Punto marcado${barrio ? ' en ' + barrio : ''}. Si el nombre no es correcto, corrígelo arriba.` : '📍 Punto marcado. Escribe el nombre del barrio arriba.');
    } catch (e) { ayudaLugar('📍 Punto marcado. Escribe el nombre del barrio arriba.'); }
}
async function buscarBarrio() {
    prepararMapaLugar();
    const texto = ($('caBarrio')?.value || '').trim(), mun = municipioElegido();
    if (!mun) { mostrarToast('Primero selecciona el municipio.'); return; }
    if (texto.length < 3) { mostrarToast('Escribe el nombre del barrio.'); return; }
    ayudaLugar('Buscando en el mapa...');
    try {
        // Primero en los barrios que ya conoce EcoSTAN, luego en OpenStreetMap
        const { indice } = await cargarBarrios(mun.nombre);
        const propio = indice.get(norm(texto));
        if (propio && propio.lat != null) { ponerPunto(propio.lat, propio.lng, 16); ayudaLugar(`📍 ${propio.nombre}. Puedes mover el punto si hace falta.`); return; }
        const j = await (await fetch(`${nominatim}/search?format=jsonv2&limit=1&countrycodes=co&q=${encodeURIComponent(`${texto}, ${mun.nombre}, Santander`)}`)).json();
        if (j && j[0]) { ponerPunto(+j[0].lat, +j[0].lon, 16); ayudaLugar('📍 Lo ubicamos en el mapa. Si no es ahí, toca el lugar correcto.'); }
        else ayudaLugar('No lo encontramos en el mapa. Puedes continuar así o tocar el mapa para marcar el lugar.');
    } catch (e) { ayudaLugar('No se pudo buscar en el mapa. Puedes continuar con el nombre escrito.'); }
}
function usarGPS() {
    if (estadoCA.lugarModo !== 'otro') { const r = document.querySelector('input[name="caLugar"][value="otro"]'); if (r) { r.checked = true; marcarModo('otro'); $('caMunicipio').disabled = false; } }
    prepararMapaLugar();
    if (!navigator.geolocation) { mostrarToast('Tu celular no permite usar el GPS aquí.'); return; }
    ayudaLugar('Buscando tu ubicación...');
    navigator.geolocation.getCurrentPosition(p => {
        ponerPunto(p.coords.latitude, p.coords.longitude, 17);
        nombreDesdePunto(p.coords.latitude, p.coords.longitude, true);
    }, () => ayudaLugar('No pudimos usar tu ubicación. Revisa que el GPS esté encendido y que la app tenga permiso.'), { enableHighAccuracy: true, timeout: 15000 });
}

async function confirmarLugar() {
    const res = estadoCA.residencia;
    const lugar = estadoCA.lugar;

    if (estadoCA.lugarModo === 'mio') {
        if (!res.municipioId) { mostrarToast('Elige el lugar de tu propuesta.'); return; }
        lugar.municipioId = res.municipioId;
        lugar.municipioNombre = res.municipioNombre;
        lugar.barrioId = res.barrioId;
        lugar.barrioNombre = res.barrioNombre;
        lugar.lat = lugar.lng = null;
        return pasarAPreguntas();
    } else {
        const select = $('caMunicipio');
        const mun = (cache.municipios || []).find(m => String(m.id) === select?.value);
        if (!mun) { mostrarToast('Selecciona el municipio.'); return; }
        lugar.municipioId = mun.id;
        lugar.municipioNombre = mun.nombre;
    }

    const texto = ($('caBarrio')?.value || '').trim().slice(0, 120);
    if (texto.length < 3) { mostrarToast('Escribe el nombre del barrio, vereda o sector.'); $('caBarrio')?.focus(); return; }
    // Si el nombre coincide con un barrio conocido se enlaza; si no, se guarda tal como lo escribió
    let encontrado = null;
    try { encontrado = (await cargarBarrios(lugar.municipioNombre)).indice.get(norm(texto)); } catch (e) { registrarErrorApp('ciudadania.confirmarLugar', e); }
    lugar.barrioId = encontrado ? encontrado.id : null;
    lugar.barrioNombre = encontrado ? encontrado.nombre : texto;
    pasarAPreguntas();
}

/* ---------- PASO 3: preguntas ---------- */
function preguntasDeCategoria() {
    return cache.preguntas.filter(p => p.categoria_id === estadoCA.categoria?.id)
        .sort((a, b) => a.orden - b.orden);
}

function pasarAPreguntas() {
    const cont = $('caPreguntas');
    const titulo = $('caTituloCategoria');
    if (titulo) titulo.textContent = `${estadoCA.categoria.icono || ''} ${estadoCA.categoria.nombre}`.trim();

    if (cont) {
        cont.innerHTML = preguntasDeCategoria().map(p => {
            const multiple = p.tipo === 'multiple';
            const opciones = Array.isArray(p.opciones) ? p.opciones : [];
            const previa = estadoCA.respuestas[p.clave];
            return `
            <fieldset class="ca-pregunta" style="border:0; padding:0; margin:0 0 14px;">
                <p>${escaparHtml(p.texto)}${multiple ? ' <span class="ca-nota">(puedes elegir varias)</span>' : ''}</p>
                <div class="ca-chips">
                    ${opciones.map(op => {
                        const marcado = multiple ? (previa || []).includes(op) : previa === op;
                        return `<label class="ca-chip">
                            <input type="${multiple ? 'checkbox' : 'radio'}" name="caP_${escaparHtml(p.clave)}"
                                   value="${escaparHtml(op)}" ${marcado ? 'checked' : ''}>
                            <span>${escaparHtml(op)}</span>
                        </label>`;
                    }).join('')}
                </div>
            </fieldset>`;
        }).join('');
    }
    irPaso(3);
}

function leerRespuestas() {
    const respuestas = {};
    for (const p of preguntasDeCategoria()) {
        const marcadas = [...document.querySelectorAll(`input[name="caP_${CSS.escape(p.clave)}"]:checked`)].map(i => i.value);
        if (p.obligatoria && !marcadas.length) return { error: `Responde: "${p.texto}"` };
        if (marcadas.length) respuestas[p.clave] = p.tipo === 'multiple' ? marcadas : marcadas[0];
    }
    return { respuestas };
}

/* ---------- PASO 4: revisión ---------- */
function irRevision() {
    const { respuestas, error } = leerRespuestas();
    if (error) { mostrarToast(error); return; }

    const texto = ($('caTexto')?.value || '').trim();
    if (texto.length < TEXTO_MIN) {
        mostrarToast(`Cuéntanos tu propuesta con un poco más de detalle (mínimo ${TEXTO_MIN} caracteres).`);
        $('caTexto')?.focus();
        return;
    }
    estadoCA.respuestas = respuestas;
    estadoCA.texto = texto.slice(0, TEXTO_MAX);

    const filas = [
        ['Tipo de propuesta', `${estadoCA.categoria.icono || ''} ${estadoCA.categoria.nombre}`],
        ['Lugar', `${estadoCA.lugar.barrioNombre}, ${estadoCA.lugar.municipioNombre}` +
                  (estadoCA.lugarModo === 'mio' ? ' (tu barrio)' : '')]
    ];
    preguntasDeCategoria().forEach(p => {
        const r = respuestas[p.clave];
        if (r) filas.push([p.texto, Array.isArray(r) ? r.join(', ') : r]);
    });
    filas.push(['Tu propuesta', estadoCA.texto]);

    const resumen = $('caResumen');
    if (resumen) {
        resumen.innerHTML = '<dl style="margin:0">' + filas
            .map(([t, v]) => `<dt>${escaparHtml(t)}</dt><dd>${escaparHtml(v)}</dd>`).join('') + '</dl>';
    }
    irPaso(4);
    analizarPropuesta();
}

/* ---------- análisis con IA (Edge Function analizar-propuesta) ---------- */
const NOMBRES_CATEGORIA = id => cache.categorias?.find(c => c.id === id)?.nombre || id;

async function analizarPropuesta() {
    const clave = JSON.stringify([estadoCA.categoria.id, estadoCA.lugar.barrioId, estadoCA.respuestas, estadoCA.texto]);
    if (clave === estadoCA.analisisClave && estadoCA.analisis) { pintarAnalisis({ ok: true, analisis: estadoCA.analisis }); return; }

    estadoCA.analisis = null;
    estadoCA.analisisClave = clave;
    estadoCA.analizando = true;
    pintarAnalisis({ cargando: true });

    let resultado = { ok: false, motivo: 'ia' };
    try {
        const { data, error } = await supabaseClient.functions.invoke('analizar-propuesta', {
            body: {
                categoria: estadoCA.categoria.id,
                categoria_nombre: estadoCA.categoria.nombre,
                municipio: estadoCA.lugar.municipioNombre,
                barrio: estadoCA.lugar.barrioNombre,
                respuestas: estadoCA.respuestas,
                texto: estadoCA.texto
            }
        });
        if (error) throw error;
        if (data) resultado = data;
    } catch (e) {
        registrarErrorApp('ciudadania.analizar', e);
    }
    // Si el ciudadano cambió algo mientras esperaba, se ignora esta respuesta
    if (clave !== estadoCA.analisisClave) return;

    estadoCA.analizando = false;
    estadoCA.analisis = resultado.ok ? resultado.analisis : null;
    pintarAnalisis(resultado);
}

function pintarAnalisis(r) {
    const caja = $('caAnalisis');
    const boton = $('caBtnEnviar');
    if (boton) boton.disabled = !!r.cargando;
    if (!caja) return;
    caja.hidden = false;

    if (r.cargando) {
        caja.className = 'ca-analisis cargando';
        caja.innerHTML = '<p>⏳ Espera un momento mientras analizamos tu propuesta...</p>';
        return;
    }
    if (!r.ok) {
        caja.className = 'ca-analisis sin-ia';
        caja.innerHTML = r.motivo === 'limite'
            ? '<p>Hoy ya usaste el resumen automático varias veces. Puedes enviar tu propuesta igual: el equipo de EcoSTAN la revisará.</p>'
            : '<p>No pudimos generar el resumen automático en este momento. Tu propuesta se puede enviar igual.</p>';
        return;
    }

    const a = r.analisis;
    let extra = '';
    if (a.categoria_ia && a.categoria_ia !== estadoCA.categoria.id) {
        extra += `<p class="ca-nota-ia">Por su contenido, la agruparemos como <strong>${escaparHtml(NOMBRES_CATEGORIA(a.categoria_ia))}</strong> para analizarla junto a propuestas similares.</p>`;
    }
    if (a.es_emergencia) {
        extra += '<p class="ca-alerta">⚠️ Si hay un riesgo inmediato para la vida o la integridad de alguien, llama ya a la <strong>Línea 123</strong>. Este canal no atiende emergencias.</p>';
    }
    if (a.es_peticion_formal) {
        extra += '<p class="ca-alerta suave">Parece que necesitas una respuesta formal (derecho de petición). Puedes enviarla aquí como propuesta, pero para que corran los plazos legales radícala también en el canal oficial de PQRSD de la alcaldía.</p>';
    }
    caja.className = 'ca-analisis';
    caja.innerHTML = `
        <p class="ca-analisis-titulo">🤖 Resumen de tu propuesta</p>
        <p>${escaparHtml(a.resumen_objetivo)}</p>
        <p class="ca-analisis-meta">Tema: ${escaparHtml(a.subtema)} · Entidad que normalmente lo atiende: ${escaparHtml(a.dependencia_sugerida)}</p>
        ${extra}
        <p class="ca-analisis-meta">Resumen automático, puede tener errores. El equipo de EcoSTAN lo revisa antes de radicar.</p>`;
}

/* ---------- envío ---------- */
const MENSAJES_ERROR = {
    PERFIL_INCOMPLETO: 'Completa tus datos personales (nombre, edad, municipio y barrio) antes de enviar la propuesta.',
    MUNICIPIO_NO_ENCONTRADO: 'Revisa el municipio en tus datos personales.',
    MUNICIPIO_NO_ACTIVO: 'Aún no recibimos propuestas para ese municipio.',
    BARRIO_INVALIDO: 'El barrio elegido no corresponde al municipio. Vuelve a elegirlo.'
};

function mensajeDeError(err) {
    const texto = String(err?.message || err || '');
    const codigo = Object.keys(MENSAJES_ERROR).find(c => texto.includes(c));
    if (codigo) return MENSAJES_ERROR[codigo];
    if (/row-level security|JWT|permission/i.test(texto)) return 'Tu sesión expiró. Vuelve a iniciar sesión e inténtalo de nuevo.';
    return 'No se pudo enviar la propuesta. Revisa tu conexión e inténtalo de nuevo.';
}

async function usuarioBloqueado(email) {
    if (!email) return false;
    try {
        const { data, error } = await supabaseClient.from('usuarios_bloqueados').select('email').eq('email', email).limit(1);
        if (error) throw error;
        return Array.isArray(data) && data.length > 0;
    } catch (e) { return false; }
}

async function enviar() {
    if (estadoCA.enviando || estadoCA.analizando) return;
    if (!$('caAutorizaDatos')?.checked || !$('caAutorizaRadicar')?.checked) {
        mostrarToast('Para enviar, marca las dos autorizaciones.');
        return;
    }
    if (!supabaseClient) { mostrarToast('No hay conexión con el servidor.'); return; }

    const sesion = await obtenerSesionActual();
    if (!sesion) {
        mostrarToast('Inicia sesión para enviar tu propuesta.');
        irALogin();
        return;
    }
    if (await usuarioBloqueado(emailUsuarioApp())) {
        alert('Tu cuenta se encuentra bloqueada y no puede enviar propuestas. Si crees que es un error, comunícate con EcoSTAN.');
        return;
    }

    const boton = $('caBtnEnviar');
    estadoCA.enviando = true;
    if (boton) { boton.disabled = true; boton.textContent = 'Enviando...'; }

    try {
        const { error } = await supabaseClient.from('propuestas').insert([{
            municipio_id: estadoCA.lugar.municipioId,
            barrio_id: estadoCA.lugar.barrioId,
            barrio_texto: estadoCA.lugar.barrioNombre || null,
            latitud: estadoCA.lugar.lat,
            longitud: estadoCA.lugar.lng,
            es_su_barrio: estadoCA.lugarModo === 'mio',
            categoria_ciudadano: estadoCA.categoria.id,
            texto_ciudadano: estadoCA.texto,
            respuestas: estadoCA.respuestas,
            resumen_ia: estadoCA.analisis,
            categoria_ia: estadoCA.analisis?.categoria_ia || null,
            subtema: estadoCA.analisis?.subtema || null,
            autoriza_datos: true,
            autoriza_radicar: true,
            estado: 'recibida'
        }]);
        if (error) throw error;

        irPaso(5);
        mostrarToast('¡Propuesta enviada!');
    } catch (err) {
        registrarErrorApp('ciudadania.enviar', err);
        alert(mensajeDeError(err));
    } finally {
        estadoCA.enviando = false;
        if (boton) { boton.disabled = false; boton.textContent = 'Sí, enviar'; }
    }
}

function descartar() {
    if (!confirm('¿Seguro que quieres descartar esta propuesta? No se guardará nada.')) return;
    reiniciar();
    mostrarSeccion('inicio', true);
}

/* ---------- reinicio al entrar ---------- */
function reiniciar() {
    Object.assign(estadoCA, {
        paso: 1, categoria: null, lugarModo: 'mio', respuestas: {}, texto: '', enviando: false,
        analisis: null, analisisClave: '', analizando: false,
        lugar: { municipioId: null, municipioNombre: '', barrioId: null, barrioNombre: '' }
    });
    const limpiar = (id, prop = 'value', v = '') => { const el = $(id); if (el) el[prop] = v; };
    limpiar('caTexto'); limpiar('caBarrio'); limpiar('caContador', 'textContent', '0');
    limpiar('caAutorizaDatos', 'checked', false); limpiar('caAutorizaRadicar', 'checked', false);
    const otro = $('caOtroLugar');
    if (otro) { otro.hidden = true; delete otro.dataset.forzado; }
    mostrarAviso('');
    const caja = $('caAnalisis');
    if (caja) { caja.hidden = true; caja.innerHTML = ''; }
    irPaso(1);
}

async function alEntrar() {
    if (estadoCA.paso === 5 || estadoCA.paso === 1) reiniciar();
    try {
        await cargarCatalogos();
        pintarCategorias();
    } catch (e) {
        registrarErrorApp('ciudadania.cargarCatalogos', e);
        const cont = $('caCategorias');
        if (cont) cont.innerHTML = '<p class="ca-ayuda">No se pudieron cargar las opciones. Revisa tu conexión e intenta de nuevo.</p>';
    }
}

/* ---------- lista de barrios en "Datos personales" ---------- */
// El barrio del perfil se escribe libremente (ya no se elige de una lista)
async function actualizarBarriosPerfil() {}

/* ---------- Mis propuestas ---------- */
const ESTADO_TXT = { recibida: 'Recibida', en_revision: 'En revisión', radicada: 'Radicada', respondida: 'Respondida', cerrada: 'Cerrada', descartada: 'Descartada' };
const RESPUESTA_TXT = { aprobada: '✅ Aprobada', programada: '🕒 En estudio o programada', trasladada: '↪️ Trasladada a otra entidad', negada: '❌ Negada', incompleta: '⚠️ Respuesta incompleta' };
const fechaCorta = f => f ? new Date(String(f).length === 10 ? f + 'T12:00:00' : f).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const ORDEN_ESTADO = ['recibida', 'en_revision', 'radicada', 'respondida', 'cerrada'];

function tarjetaPropuesta(p) {
    const nivel = ORDEN_ESTADO.indexOf(p.estado);
    const hecho = paso => (p.estado !== 'descartada' && nivel >= ORDEN_ESTADO.indexOf(paso)) ? 'hecho' : '';
    const url = p.respuesta_url && /^https?:\/\//.test(p.respuesta_url) ? p.respuesta_url : '';
    const compromiso = p.compromiso_fecha
        ? `<br>Compromiso para el ${fechaCorta(p.compromiso_fecha)}: ${escaparHtml(p.compromiso_descripcion || '')}${p.compromiso_estado === 'cumplido' ? ' · ✅ cumplido' : (p.compromiso_estado === 'incumplido' ? ' · en seguimiento' : '')}` : '';
    return `<article class="ca-mi">
        <div class="ca-mi-cab">
            <div><h4>${escaparHtml(p.icono || '💡')} ${escaparHtml(p.categoria || '')}</h4>
                <small>${escaparHtml([p.barrio, p.municipio].filter(Boolean).join(', '))} · ${fechaCorta(p.created_at)}</small></div>
            <span class="ca-estado ${escaparHtml(p.estado)}">${escaparHtml(ESTADO_TXT[p.estado] || p.estado)}</span>
        </div>
        <p class="ca-mi-resumen">${escaparHtml(p.resumen || '')}</p>
        ${p.estado === 'descartada' ? '<p class="ca-mi-meta">Esta propuesta no pudo ser radicada. Revisa el motivo en la campana de avisos.</p>' : `
        <ol class="ca-pasos">
            <li class="${hecho('recibida')}">Recibida</li>
            <li class="${hecho('en_revision')}">En revisión por EcoSTAN</li>
            <li class="${hecho('radicada')}">Radicada${p.numero_radicado ? ` · <strong>N.º ${escaparHtml(p.numero_radicado)}</strong> ante ${escaparHtml(p.entidad || '')}<br>Plazo de respuesta: hasta el ${fechaCorta(p.fecha_vencimiento)}` : ''}</li>
            <li class="${hecho('respondida')}">Respuesta de la entidad${p.respuesta_resumen ? `
                <div class="ca-respuesta"><strong>${escaparHtml(RESPUESTA_TXT[p.respuesta_tipo] || '')}</strong> · ${fechaCorta(p.respuesta_fecha)}<br>
                ${escaparHtml(p.respuesta_resumen)}${compromiso}
                ${url ? `<br><a href="${escaparHtml(url)}" target="_blank" rel="noopener">Ver respuesta oficial</a>` : ''}</div>` : ''}</li>
            <li class="${hecho('cerrada')}">Cerrada</li>
        </ol>`}
    </article>`;
}

async function cargarMisPropuestas() {
    const cont = $('caMisPropuestas');
    if (!cont || !supabaseClient) return;
    cont.innerHTML = '<p class="ca-ayuda">Cargando...</p>';
    try {
        const { data, error } = await supabaseClient.rpc('mis_propuestas');
        if (error) throw error;
        cont.innerHTML = (data && data.length)
            ? data.map(tarjetaPropuesta).join('')
            : '<p class="ca-ayuda">Aún no has enviado propuestas. ¡Anímate a proponer algo para tu barrio!</p>';
        // Al verlas, los avisos quedan como leídos
        supabaseClient.from('notificaciones_usuario').update({ leida: true }).eq('leida', false).then(() => {});
    } catch (e) {
        registrarErrorApp('ciudadania.misPropuestas', e);
        cont.innerHTML = '<p class="ca-ayuda">No se pudieron cargar tus propuestas. Revisa tu conexión.</p>';
    }
}

/* ---------- avisos personales en la campana ---------- */
function avisoACampana(n) {
    return registrarNovedadCampana({
        id: 'ca' + n.id, tipo: 'estado', titulo: n.titulo, mensaje: n.mensaje,
        fecha: n.created_at, destino: 'mis-propuestas-ca'
    });
}

async function iniciarAvisos() {
    if (!supabaseClient) return;
    const sesion = await obtenerSesionActual();
    const uid = sesion?.user?.id;
    if (!uid) return;
    try {
        const { data } = await supabaseClient.from('notificaciones_usuario')
            .select('id, titulo, mensaje, created_at').eq('leida', false)
            .order('created_at', { ascending: true }).limit(20);
        (data || []).forEach(avisoACampana);
    } catch (e) { /* la tabla puede no existir todavía */ }

    supabaseClient.channel('ca-avisos-' + uid)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notificaciones_usuario', filter: `user_id=eq.${uid}` }, payload => {
            const n = payload.new;
            if (n && avisoACampana(n)) mostrarToast(`🔔 ${n.titulo}`);
            if (document.getElementById('mis-propuestas-ca')?.classList.contains('activa')) cargarMisPropuestas();
        })
        .subscribe();
}

/* ---------- arranque ---------- */
export function iniciarCiudadania() {
    alEntrarEnSeccion(SECCION, alEntrar);
    alEntrarEnSeccion('mis-propuestas-ca', cargarMisPropuestas);
    iniciarAvisos();
    alEntrarEnSeccion('perfil-datos-personales', () => setTimeout(actualizarBarriosPerfil, 0));
    $('perfilMunicipio')?.addEventListener('change', () => {
        const barrio = $('perfilBarrio');
        if (barrio) barrio.value = '';
        actualizarBarriosPerfil();
    });

    document.addEventListener('change', e => {
        if (e.target?.name === 'caLugar') {
            const otro = $('caOtroLugar');
            if (otro) delete otro.dataset.forzado;
            marcarModo(e.target.value);
            if (e.target.value === 'otro') {
                const select = $('caMunicipio');
                if (select) { select.disabled = false; }
                if (otro) otro.hidden = false;
            }
        }
        if (e.target?.id === 'caMunicipio') cambiarMunicipio();
    });
    $('caTexto')?.addEventListener('input', e => {
        const c = $('caContador');
        if (c) c.textContent = String(e.target.value.length);
    });
}

Object.assign(window, {
    caVolver: volver, caIrPaso: irPaso, caElegirCategoria: elegirCategoria,
    caConfirmarLugar: confirmarLugar, caBuscarBarrio: buscarBarrio, caUsarGPS: usarGPS, caIrRevision: irRevision, caEnviar: enviar, caDescartar: descartar
});
