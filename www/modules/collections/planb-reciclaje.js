/* ==========================================
   modules/collections/planb-reciclaje.js
   Plan B de "Entrega a recicladores":
   si pasan 24 horas y ningún reciclador acepta la solicitud, el ciudadano ve
   otras formas de entregar su material:
     1. ECA o punto de acopio más cercano
     2. Bodegas o chatarrerías cercanas
     3. Guardar la bolsa blanca para la ruta de aprovechamiento de su municipio
   Los puntos se administran en el panel (Operación de recicladores > Puntos de entrega)
   y viven en la tabla puntos_aprovechamiento. Las rutas salen de rutas_recoleccion.
========================================== */
import { supabaseClient } from '../../core/supabaseClient.js';
import { escaparHtml, normalizarTexto, abrirEnlaceExterno } from '../../core/utils.js';
import { mostrarSeccion } from '../../core/navigation.js';
import { canonizarMunicipio } from '../map_routing/map.js';

export const HORAS_PLAN_B = 24;
const MAX_POR_TIPO = 3;
const ID_CONTENEDOR = 'planBReciclaje';

// Una solicitud de reciclaje sigue esperando si nadie la ha aceptado todavía
function sigueEsperando(rep) {
    const est = normalizarTexto(rep.estado || 'pendiente');
    return est === 'pendiente' && !rep.reciclador_id;
}

function horasDesde(fecha) {
    return (Date.now() - new Date(fecha).getTime()) / 36e5;
}

// Distancia en km entre dos coordenadas (fórmula de Haversine)
function distanciaKm(lat1, lng1, lat2, lng2) {
    const r = 6371, rad = x => x * Math.PI / 180;
    const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * r * Math.asin(Math.sqrt(a));
}

const textoDistancia = km => km == null ? '' : (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`);

function contenedor() {
    let el = document.getElementById(ID_CONTENEDOR);
    if (el) return el;
    const ancla = document.getElementById('contenedorFotoAdjunta');
    if (!ancla) return null;
    el = document.createElement('div');
    el.id = ID_CONTENEDOR;
    ancla.parentNode.insertBefore(el, ancla);
    return el;
}

// Ordena por cercanía si hay coordenadas; si no, deja primero los del mismo municipio
function ordenarPorCercania(lista, lat, lng, municipio) {
    const mun = normalizarTexto(municipio);
    return lista.map(p => {
        const tieneCoords = lat != null && lng != null && p.lat != null && p.lng != null;
        return { ...p, km: tieneCoords ? distanciaKm(lat, lng, p.lat, p.lng) : null };
    }).sort((a, b) => {
        if (a.km != null && b.km != null) return a.km - b.km;
        if (a.km != null) return -1;
        if (b.km != null) return 1;
        return (normalizarTexto(b.municipio) === mun) - (normalizarTexto(a.municipio) === mun);
    });
}

function tarjetaPunto(p) {
    const destino = (p.lat != null && p.lng != null)
        ? `${p.lat},${p.lng}`
        : encodeURIComponent(`${p.direccion || p.nombre}, ${p.municipio}, Santander`);
    const url = `https://www.google.com/maps/dir/?api=1&destination=${destino}`;
    const tel = String(p.telefono || '').replace(/[^\d+]/g, '');
    return `
        <div class="planb-punto">
            <div class="planb-punto-cab">
                <strong>${escaparHtml(p.nombre)}</strong>
                ${p.km != null ? `<span class="planb-km">${textoDistancia(p.km)}</span>` : ''}
            </div>
            <p>${escaparHtml(p.direccion || '')}${p.municipio ? ` · ${escaparHtml(p.municipio)}` : ''}</p>
            ${p.horario ? `<p>🕒 ${escaparHtml(p.horario)}</p>` : ''}
            ${p.materiales ? `<p>♻️ ${escaparHtml(p.materiales)}</p>` : ''}
            <div class="planb-acciones">
                <button type="button" class="planb-btn" data-url="${escaparHtml(url)}">📍 Cómo llegar</button>
                ${tel ? `<a class="planb-btn secundario" href="tel:${escaparHtml(tel)}">📞 Llamar</a>` : ''}
            </div>
        </div>`;
}

function bloqueOpcion(icono, titulo, descripcion, cuerpo) {
    return `
        <details class="planb-opcion">
            <summary><span class="planb-ico">${icono}</span><span><strong>${titulo}</strong><small>${descripcion}</small></span></summary>
            <div class="planb-cuerpo">${cuerpo}</div>
        </details>`;
}

const esRutaAprovechamiento = r => /aprovech|recicl|bolsa blanca/i.test(normalizarTexto(r.tipo_servicio || ''));

function cuerpoRutas(rutas, municipio) {
    const consejo = `<p class="planb-nota">Guarda el material <strong>limpio y seco en bolsa blanca</strong> y sácalo solo el día y la hora de la ruta de aprovechamiento de tu sector.</p>`;
    if (!rutas.length) {
        return consejo + `<p class="planb-nota">Aún no tenemos registrada la ruta de aprovechamiento de ${escaparHtml(municipio || 'tu municipio')}. Consulta en la sección Rutas o con la empresa de aseo.</p>
            <button type="button" class="planb-btn" data-seccion="rutas">🚛 Ver rutas</button>`;
    }
    return consejo + rutas.slice(0, 5).map(r => `
        <div class="planb-punto">
            <strong>${escaparHtml(r.barrio)}</strong> <small>${escaparHtml(r.municipio || '')}</small>
            <p>${escaparHtml(String(r.dia_semana || '').split(',').map(d => d.trim()).filter(Boolean).join(' - '))}${r.hora_estimada ? ` · 🕒 ${escaparHtml(r.hora_estimada)}` : ''}</p>
        </div>`).join('') + `<button type="button" class="planb-btn" data-seccion="rutas">🚛 Ver todas las rutas</button>`;
}

function activarBotones(el) {
    el.querySelectorAll('[data-url]').forEach(b => b.onclick = () => abrirEnlaceExterno(b.dataset.url));
    el.querySelectorAll('[data-seccion]').forEach(b => b.onclick = () => mostrarSeccion(b.dataset.seccion, true));
}

/**
 * Pinta (o limpia) el plan B en el detalle de una solicitud.
 * @param {object} rep   fila de reportes_reciclaje
 * @param {boolean} esMio solo el dueño de la solicitud ve el plan B
 */
export async function mostrarPlanBReciclaje(rep, esMio) {
    const el = contenedor();
    if (!el) return;
    el.innerHTML = '';
    if (!rep || !esMio || !sigueEsperando(rep)) return;

    const horas = horasDesde(rep.created_at);
    if (horas < HORAS_PLAN_B) {
        const faltan = Math.max(1, Math.ceil(HORAS_PLAN_B - horas));
        el.innerHTML = `<div class="planb-espera">⏳ Estamos buscando un reciclador para ti. Si en ${faltan} h nadie acepta tu solicitud, aquí te mostraremos otras formas de entregar tu material.</div>`;
        return;
    }

    el.innerHTML = `<div class="planb-caja"><p class="planb-nota">Buscando otras opciones cerca de ti…</p></div>`;

    const municipio = canonizarMunicipio(rep.municipio) || '';
    const lat = rep.lat ?? rep.latitud, lng = rep.lng ?? rep.longitud;
    const latN = lat != null ? parseFloat(lat) : null, lngN = lng != null ? parseFloat(lng) : null;

    let puntos = [], rutas = [];
    try {
        const [rp, rr] = await Promise.all([
            supabaseClient.from('puntos_aprovechamiento').select('*').eq('activo', true),
            supabaseClient.from('rutas_recoleccion').select('barrio, municipio, dia_semana, hora_estimada, tipo_servicio')
        ]);
        puntos = rp.data || [];
        rutas = (rr.data || []).filter(esRutaAprovechamiento)
            .filter(r => !municipio || normalizarTexto(r.municipio) === normalizarTexto(municipio));
    } catch (e) {
        console.warn('Plan B reciclaje:', e);
    }

    // Si el usuario cambió de solicitud mientras cargaba, no se pinta nada
    if (document.getElementById(ID_CONTENEDOR) !== el) return;

    const cercanos = tipo => ordenarPorCercania(puntos.filter(p => p.tipo === tipo), latN, lngN, municipio).slice(0, MAX_POR_TIPO);
    const ecas = cercanos('eca'), bodegas = cercanos('bodega');
    const sinPuntos = '<p class="planb-nota">Todavía no hay puntos registrados en tu zona. Estamos sumando más.</p>';

    el.innerHTML = `
        <div class="planb-caja">
            <h4>♻️ Ningún reciclador ha aceptado tu solicitud todavía</h4>
            <p class="planb-nota">Tu solicitud sigue publicada, pero ya pasaron más de ${HORAS_PLAN_B} horas. Si prefieres, puedes entregar tu material de otra forma:</p>
            ${bloqueOpcion('🏭', 'Llevarlo a una ECA o punto de acopio', 'Estaciones de clasificación y aprovechamiento', ecas.length ? ecas.map(tarjetaPunto).join('') : sinPuntos)}
            ${bloqueOpcion('🏪', 'Llevarlo a una bodega o chatarrería', 'Algunas compran el material', bodegas.length ? bodegas.map(tarjetaPunto).join('') : sinPuntos)}
            ${bloqueOpcion('🚛', 'Guardarlo para la ruta de reciclaje', 'Bolsa blanca, el día de la ruta de aprovechamiento', cuerpoRutas(rutas, municipio))}
        </div>`;
    activarBotones(el);
}
