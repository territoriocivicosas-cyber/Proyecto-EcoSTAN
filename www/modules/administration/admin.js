/* ==========================================
   modules/administration/admin.js
   Panel de gestión (superadmin y dependencias): bandejas de reportes, chat con ciudadanos,
   usuarios bloqueados, banners y métricas, rutas, KPIs, mapa de calor, usuarios del panel,
   configuración de dependencias y alertas.
   La sesión, el cliente de Supabase y las rutas vienen de /core.
========================================== */
import { supabaseClient, crearClienteSinSesion } from '../../core/supabaseClient.js';
import { RUTAS, datosAdminApp, guardarDependenciaAdmin, cerrarSesionGlobal, validarPermisosAdministrativos } from '../../core/authService.js';
import { crearAnalitica } from './analitica.js';
import { crearTerritorios } from './territorios.js';
import { crearCiudadaniaAdmin } from './ciudadania-admin.js';
import { crearRutasEmpresa } from './rutas-empresa.js';
import { crearEquipoOrg } from './equipo-org.js';
import { crearPGIRS } from './pgirs.js';
import { crearErrores, crearSeguridad } from './soporte.js';
import { crearTiendasAdmin } from './tiendas-admin.js';
import { crearJuntasAdmin } from './juntas-admin.js';
import { escaparHtml as escaparHTML, normalizarTexto as normTxt, fechaLocalISO as hoyLocal, alDOMListo } from '../../core/utils.js';

let dependenciaUsuario = datosAdminApp().dependencia;
const ciudadaniaAdmin = crearCiudadaniaAdmin();
let datosOriginales = [];
let datosFiltrados = [];
let reporteActivoChat = null;

let colaReportesNuevos = [];
let alertaEnProceso = false;
let alertaChatPendiente = null;

/* ==========================================
   FUNCIÓN PARA COMPRIMIR IMÁGENES
========================================== */
async function comprimirImagen(file, maxWidth = 800, quality = 0.75) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = event => {
            const img = new Image();
            img.src = event.target.result;
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let width = img.width;
                let height = img.height;

                if (width > maxWidth) {
                    height = Math.round((height * maxWidth) / width);
                    width = maxWidth;
                }

                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                canvas.toBlob(blob => {
                    if (!blob) {
                        reject(new Error("Falló la compresión"));
                        return;
                    }
                    const archivoComprimido = new File([blob], file.name, {
                        type: 'image/jpeg',
                        lastModified: Date.now()
                    });
                    resolve(archivoComprimido);
                }, 'image/jpeg', quality);
            };
            img.onerror = error => reject(error);
        };
        reader.onerror = error => reject(error);
    });
}

/* ==========================================
   BARRIOS DESTINO DE UNA PUBLICACIÓN
   Sin barrios elegidos = todo el municipio. Con barrios = solo los ciudadanos
   registrados en esos barrios ven el banner y reciben la notificación.
========================================== */
let barriosBannerOpciones = [], barriosBannerElegidos = new Set(), alcanceBannerTimer = null;

async function cargarBarriosBanner() {
    const mun = document.getElementById('bannerMunicipio')?.value;
    const lista = document.getElementById('bannerBarriosLista');
    const buscar = document.getElementById('bannerBarriosBuscar');
    if (!lista) return;
    barriosBannerElegidos = new Set(); barriosBannerOpciones = [];
    if (buscar) { buscar.value = ''; buscar.disabled = !mun || mun === 'Todos'; }
    pintarBarriosElegidos();
    if (!mun || mun === 'Todos') { lista.innerHTML = '<small>Para dirigir a barrios, elige primero un municipio.</small>'; actualizarAlcanceBanner(); return; }
    lista.innerHTML = '<small>Cargando barrios...</small>';
    const [geo, vec] = await Promise.all([
        supabaseClient.from('barrios_geo').select('barrio').eq('municipio', mun).or('oculto.is.null,oculto.eq.false').order('barrio').limit(2000),
        supabaseClient.rpc('eco_vecinos_por_barrio', { p_municipio: mun })
    ]);
    const mapa = new Map();
    (geo.data || []).forEach(b => { const k = normTxt(b.barrio); if (k && !mapa.has(k)) mapa.set(k, { barrio: b.barrio, ciudadanos: 0, con_celular: 0 }); });
    (vec.data || []).forEach(v => { const k = normTxt(v.barrio); mapa.set(k, { barrio: (mapa.get(k) || v).barrio, ciudadanos: v.ciudadanos, con_celular: v.con_celular }); });
    barriosBannerOpciones = [...mapa.values()].sort((a, b) => (b.ciudadanos - a.ciudadanos) || a.barrio.localeCompare(b.barrio, 'es'));
    filtrarBarriosBanner();
    actualizarAlcanceBanner();
}

function filtrarBarriosBanner() {
    const lista = document.getElementById('bannerBarriosLista');
    const q = normTxt(document.getElementById('bannerBarriosBuscar')?.value);
    const vis = barriosBannerOpciones.filter(b => !q || normTxt(b.barrio).includes(q));
    lista.innerHTML = vis.length ? vis.map(b => `
        <label><input type="checkbox" value="${escaparHTML(b.barrio)}" ${barriosBannerElegidos.has(b.barrio) ? 'checked' : ''} onchange="elegirBarrioBanner(this.value, this.checked)">
            ${escaparHTML(b.barrio)} ${b.ciudadanos ? `<span class="vecinos">(${b.ciudadanos} vecino${b.ciudadanos === 1 ? '' : 's'})</span>` : ''}</label>`).join('')
        : '<small>No hay barrios que coincidan.</small>';
}

function elegirBarrioBanner(barrio, si) {
    if (si) barriosBannerElegidos.add(barrio); else barriosBannerElegidos.delete(barrio);
    pintarBarriosElegidos(); filtrarBarriosBanner(); actualizarAlcanceBanner();
}

function pintarBarriosElegidos() {
    const cont = document.getElementById('bannerBarriosElegidos');
    if (!cont) return;
    cont.innerHTML = [...barriosBannerElegidos].map(b => `<span title="Quitar" onclick="elegirBarrioBanner(this.dataset.b, false)" data-b="${escaparHTML(b)}">${escaparHTML(b)} ✕</span>`).join('');
}

function actualizarAlcanceBanner() {
    clearTimeout(alcanceBannerTimer);
    alcanceBannerTimer = setTimeout(async () => {
        const el = document.getElementById('bannerAlcance');
        if (!el) return;
        const mun = document.getElementById('bannerMunicipio')?.value;
        const barrios = [...barriosBannerElegidos];
        const { data, error } = await supabaseClient.rpc('eco_contar_destinatarios', { p_municipio: mun === 'Todos' ? null : mun, p_barrios: barrios.length ? barrios : null });
        if (error || !data) { el.textContent = ''; return; }
        const donde = barrios.length ? `los barrios elegidos (${barrios.length})` : (mun && mun !== 'Todos' ? `todo ${mun}` : 'todos los municipios');
        el.textContent = `👥 Llegará a ${data.ciudadanos} ciudadano${data.ciudadanos === 1 ? '' : 's'} registrado${data.ciudadanos === 1 ? '' : 's'} de ${donde}` +
            ` · ${data.con_celular} con la app en el celular (notificación push si es importante).`;
        el.style.color = barrios.length && !data.ciudadanos ? '#c62828' : '';
        if (barrios.length && !data.ciudadanos) el.textContent += ' Aún no hay ciudadanos registrados en esos barrios.';
    }, 250);
}

/* ==========================================
   LÓGICA PARA PUBLICAR BANNERS CON COMPRESIÓN
========================================== */
function inicializarFormularioBanners() {
    const formBanner = document.getElementById('formPublicarBanner');
    if (!formBanner) return;
    document.getElementById('bannerMunicipio')?.addEventListener('change', cargarBarriosBanner);
    cargarBarriosBanner();

    formBanner.addEventListener('submit', async (e) => {
        e.preventDefault();
        const badge = document.getElementById('bannerBadge').value;
        const municipioDestino = document.getElementById('bannerMunicipio').value;
        const barriosDestino = [...barriosBannerElegidos];
        const titulo = document.getElementById('bannerTitulo').value.trim();
        const descripcion = document.getElementById('bannerDescripcion').value.trim();
        const fileInput = document.getElementById('bannerImagenFile');
        let archivo = fileInput.files[0];

        if (!archivo) {
            alert("Por favor selecciona una imagen para el banner.");
            return;
        }

        try {
            // Comprimir antes de subir para ahorrar memoria
            archivo = await comprimirImagen(archivo, 800, 0.75);

            const nombreArchivo = `${Date.now()}_${archivo.name}`;
            const { error: uploadError } = await supabaseClient.storage
                .from('banners')
                .upload(nombreArchivo, archivo);

            if (uploadError) throw uploadError;

            const { data: urlData } = supabaseClient.storage
                .from('banners')
                .getPublicUrl(nombreArchivo);

            const imagenUrl = urlData.publicUrl;

            const tipoEnlace = document.getElementById('bannerTipoEnlace').value;
            const urlExterna = document.getElementById('bannerUrlExterna').value.trim();
            const notaAviso = document.getElementById('bannerNotaAviso').value.trim();
            if (tipoEnlace === 'url' && !/^https?:\/\//i.test(urlExterna)) throw new Error("Escribe una URL válida que empiece por http:// o https://");
            if (tipoEnlace === 'aviso' && !notaAviso) throw new Error("Redacta la nota corta / aviso que verá el ciudadano.");

            const { error: insertError } = await supabaseClient.from('banners').insert([{
                badge: badge,
                titulo: titulo,
                descripcion: descripcion,
                imagen_fondo: imagenUrl,
                municipio: municipioDestino,
                barrios: barriosDestino.length ? barriosDestino : null,
                texto_boton: 'Ver detalles',
                enlace_boton: tipoEnlace === 'url' ? urlExterna : 'avisos',
                tipo_enlace: tipoEnlace,
                url_externa: tipoEnlace === 'url' ? urlExterna : null,
                nota_aviso: tipoEnlace === 'aviso' ? notaAviso : null,
                origen: document.getElementById('bannerOrigen').value,
                importante: document.getElementById('bannerImportante').checked,
                activo: true
            }]);

            if (insertError) throw insertError;

            if (document.getElementById('bannerImportante').checked && alertaActiva('banner_importante')) {
                const p = plantillaAlerta('banner_importante', { titulo: titulo, origen: document.getElementById('bannerOrigen').value });
                await crearNotificacion({ tipo: 'banner', ...p, municipio: municipioDestino, barrios: barriosDestino, origen: document.getElementById('bannerOrigen').value });
            }
            alert(barriosDestino.length ? `¡Banner publicado! Solo lo verán los vecinos de: ${barriosDestino.join(', ')}.` : "¡Banner comprimido y publicado con éxito!");
            formBanner.reset();
            cargarBarriosBanner();
            alternarTipoEnlaceBanner();
            prepararOrigenBanner();
            cargarMetricasBanners();
        } catch (err) {
            console.error("Error al publicar banner:", err);
            alert("Ocurrió un error al publicar el banner: " + err.message);
        }
    });
}

/* ==========================================
   CARGAR MÉTRICAS Y BOTÓN DE ELIMINAR
========================================== */
async function cargarMetricasBanners() {
    const cuerpoMetricas = document.getElementById('cuerpoTablaMetricasBanners');
    if (!cuerpoMetricas) return;

    try {
        const { data: banners, error: errBanners } = await supabaseClient.from('banners').select('*').order('created_at', { ascending: false });
        if (errBanners) throw errBanners;
        const { data: eventos, error: errVistas } = await supabaseClient.from('banner_vistas').select('banner_id, user_email, tipo');
        if (errVistas) throw errVistas;

        if (!banners || banners.length === 0) {
            cuerpoMetricas.innerHTML = `<tr><td colspan="8" style="text-align:center;">No hay banners publicados registrados.</td></tr>`;
            return;
        }

        const m = {};
        (eventos || []).forEach(ev => {
            const k = String(ev.banner_id);
            m[k] = m[k] || { vistas: 0, clics: 0, unicos: new Set() };
            if (ev.tipo === 'clic') m[k].clics++;
            else { m[k].vistas++; m[k].unicos.add((ev.user_email || 'anonimo').toLowerCase()); }
        });

        const etiquetaOrigen = { alcaldia: '🏛️ Alcaldía', aseo: '🚛 Aseo', recicladores: '♻️ Recicladores' };
        cuerpoMetricas.innerHTML = banners.map(b => {
            const x = m[String(b.id)] || { vistas: 0, clics: 0, unicos: new Set() };
            const activo = b.activo !== false;
            return `
                <tr>
                    <td><strong>${b.importante ? '⭐ ' : ''}${escaparHTML(b.titulo || 'Sin título')}</strong></td>
                    <td>${escaparHTML(b.badge || '---')}<br><small style="color:#777;">${etiquetaOrigen[b.origen] || ''}</small></td>
                    <td>${escaparHTML(b.municipio || 'Todos')}${(b.barrios || []).length ? `<br><small style="color:#2e7d32;">🏘️ ${escaparHTML(b.barrios.join(', '))}</small>` : ''}</td>
                    <td><span class="status-badge ${activo ? 'status-resuelto' : 'status-cancelada'}">${activo ? 'Habilitado' : 'Deshabilitado'}</span></td>
                    <td><span class="pct-badge pct-alto">👁️ ${x.vistas}</span></td>
                    <td>👤 ${x.unicos.size}</td>
                    <td>🖱️ ${x.clics}${x.vistas ? ` <small style="color:#777;">(${(x.clics / x.vistas * 100).toFixed(1)}%)</small>` : ''}</td>
                    <td>
                        <button class="btn-chat-admin" onclick="alternarBannerActivo('${b.id}', ${!activo})">${activo ? '⏸️ Deshabilitar' : '▶️ Habilitar'}</button>
                        <button class="btn-logout" style="padding: 5px 10px; font-size: 11px;" onclick="eliminarBanner('${b.id}', '${b.imagen_fondo || ''}')">🗑️</button>
                    </td>
                </tr>`;
        }).join('');
    } catch (err) {
        console.error("Error al cargar métricas:", err);
        cuerpoMetricas.innerHTML = `<tr><td colspan="8" style="text-align:center; color:red;">Error al cargar las métricas: ${escaparHTML(err.message)} (¿ejecutaste cambios_supabase.sql?)</td></tr>`;
    }
}

async function alternarBannerActivo(id, activo) {
    const { error } = await supabaseClient.from('banners').update({ activo }).eq('id', id);
    if (error) alert("Error: " + error.message); else cargarMetricasBanners();
}

/* ==========================================
   FUNCIÓN PARA ELIMINAR BANNERS (TABLA Y STORAGE)
========================================== */
async function eliminarBanner(id, urlImagen) {
    if (!confirm("¿Estás seguro de eliminar este banner? Se borrará el anuncio y su imagen del sistema.")) return;

    try {
        // 1. Borrar archivo del Storage si existe
        if (urlImagen) {
            const partesUrl = urlImagen.split('/');
            const nombreArchivo = partesUrl[partesUrl.length - 1];
            if (nombreArchivo) {
                await supabaseClient.storage.from('banners').remove([nombreArchivo]);
            }
        }

        // 2. Borrar registro de la tabla banners
        const { error } = await supabaseClient.from('banners').delete().eq('id', id);
        if (error) throw error;

        alert("¡Banner eliminado correctamente!");
        cargarMetricasBanners();
    } catch (err) {
        console.error("Error al eliminar el banner:", err);
        alert("No se pudo eliminar el banner: " + err.message);
    }
}

function cambiarBandeja() {
    limpiarFiltros();
    cargarDatosBandeja();
}

// Población con discapacidad (dato sensible: los tipos solo se muestran si la persona lo autorizó)
const TIPOS_DISCAPACIDAD = { fisica: 'Física', visual: 'Visual', auditiva: 'Auditiva', sordoceguera: 'Sordoceguera', intelectual: 'Intelectual', psicosocial: 'Psicosocial (mental)', multiple: 'Múltiple', otra: 'Otra' };
function tiposDiscapacidad(u) {
    if (u.discapacidad !== 'si' || !u.autoriza_dato_sensible || !Array.isArray(u.tipos_discapacidad)) return '';
    return u.tipos_discapacidad.map(t => TIPOS_DISCAPACIDAD[t] || t).join(', ');
}
function textoDiscapacidad(u, soloRespuesta) {
    if (u.discapacidad === 'si') { const t = tiposDiscapacidad(u); return soloRespuesta || !t ? 'Sí' : 'Sí · ' + t; }
    if (u.discapacidad === 'no') return 'No';
    return soloRespuesta ? 'No respondió' : '---';
}

async function cargarDatosBandeja() {
    const tabla = document.getElementById('selectBandeja').value;
    const panelBanners = document.getElementById('panelGestionBanners');
    const filtrosCard = document.getElementById('contenedorFiltrosGenerales');
    const cardSecundaria = document.getElementById('cardSecundariaBox');
    const cardTotal = document.querySelector('.cards-grid');
    const tablaContainer = document.getElementById('contenedorTablaPrincipal');
    const panelBloqueo = document.getElementById('panelBloqueoUsuarios');
    construirMenuLateral();   // mantiene el menú lateral sincronizado con la bandeja activa

    if (panelBloqueo) panelBloqueo.style.display = (tabla === 'usuarios_bloqueados') ? 'flex' : 'none';

    // Filtros avanzados: se muestran solo los que aplican a cada bandeja
    const esUsuariosTab = (tabla === 'usuarios_registrados' || tabla === 'usuarios_bloqueados');
    const grpEstado = document.getElementById('filtroEstadoContainer');
    const grpMunicipio = document.getElementById('grupoFiltroMunicipio');
    if (grpEstado) grpEstado.style.display = (esUsuariosTab || tabla === 'analitica_kpi' || tabla === 'plan_premium') ? 'none' : 'flex';
    if (grpMunicipio) grpMunicipio.style.display = (esUsuariosTab || tabla === 'reportes_ciudadania') ? 'none' : 'flex';

    const panelRutas = document.getElementById('panelRutas');
    const panelAnalitica = document.getElementById('panelAnalitica');
    const panelPremium = document.getElementById('panelPremium');
    const panelSuper = document.getElementById('panelSuperadmin');
    const panelInicio = document.getElementById('panelInicio');
    const panelOperacion = document.getElementById('panelOperacion');
    const panelEquipo = document.getElementById('panelEquipo');
    if (panelEquipo) panelEquipo.style.display = (tabla === 'equipo_org') ? 'block' : 'none';
    const esOperacion = String(tabla).startsWith('operacion_');
    const esPropuestas = tabla === 'propuestas_ciudadania';
    const panelPropuestas = document.getElementById('panelPropuestasCA');
    if (panelPropuestas) panelPropuestas.style.display = esPropuestas ? 'block' : 'none';
    if (panelOperacion) panelOperacion.style.display = esOperacion ? 'block' : 'none';
    if (panelInicio) panelInicio.style.display = (tabla === 'inicio_resumen') ? 'block' : 'none';
    if (panelSuper) panelSuper.style.display = (tabla === 'superadmin_panel') ? 'block' : 'none';
    if (panelRutas) panelRutas.style.display = (tabla === 'gestion_rutas') ? 'block' : 'none';
    if (panelAnalitica) panelAnalitica.style.display = (tabla === 'analitica_kpi') ? 'block' : 'none';
    if (panelPremium) panelPremium.style.display = (tabla === 'plan_premium') ? 'block' : 'none';

    if (tabla === 'gestion_rutas' || tabla === 'analitica_kpi' || tabla === 'plan_premium' || tabla === 'superadmin_panel' || tabla === 'inicio_resumen' || tabla === 'equipo_org' || esOperacion || esPropuestas) {
        panelBanners.style.display = 'none';
        if (cardTotal) cardTotal.style.display = 'none';
        if (tablaContainer) tablaContainer.style.display = 'none';
        if (filtrosCard) filtrosCard.style.display = (tabla === 'analitica_kpi' || tabla === 'plan_premium') ? 'flex' : 'none';
        if (tabla === 'gestion_rutas') { cargarRutas(); mostrarSeccionRutas(seccionRutas); }
        else if (tabla === 'superadmin_panel') { cargarSuperadmin(); mostrarSeccionSuper(seccionSuper); }
        else if (tabla === 'inicio_resumen') cargarResumen();
        else if (esOperacion) cargarOperacion(tabla);
        else if (esPropuestas) ciudadaniaAdmin.cargar();
        else if (tabla === 'equipo_org') equipoOrg.cargar();
        else if (tabla === 'plan_premium') cargarPremium();
        else cargarAnalitica();
        return;
    }

    if (tabla === 'gestion_banners') {
        panelBanners.style.display = 'block';
        if (filtrosCard) filtrosCard.style.display = 'none';
        if (cardTotal) cardTotal.style.display = 'none';
        if (tablaContainer) tablaContainer.style.display = 'none';
        document.getElementById('tituloTabla').textContent = 'Gestión de Banners y Publicidad';
        cargarMetricasBanners();
        return;
    } else {
        panelBanners.style.display = 'none';
        if (cardTotal) cardTotal.style.display = 'grid';
        if (tablaContainer) tablaContainer.style.display = 'block';
    }

    const titulos = {
        'reportes_retiro': 'Solicitudes de Gestión de Residuos',
        'reportes_abandonados': 'Reportes de Problemas de la Ciudad',
        'reportes_violencia_animal': 'Reportes de Violencia Animal',
        'reportes_ciudadania': 'Propuestas y Veeduría - Ciudadanía Activa',
        'usuarios_registrados': 'Listado de Usuarios Registrados',
        'usuarios_bloqueados': 'Gestión de Usuarios Bloqueados (Lista Negra)'
    };
    document.getElementById('tituloTabla').textContent = titulos[tabla] || 'Listado';

    if (tabla === 'usuarios_registrados' || tabla === 'usuarios_bloqueados') {
        if (filtrosCard) filtrosCard.style.display = 'flex';
        if (cardSecundaria) cardSecundaria.style.display = 'none';
        document.getElementById('labelCardTotal').textContent = (tabla === 'usuarios_bloqueados') ? 'Total Usuarios Bloqueados' : 'Total Usuarios Registrados';
    } else {
        if (filtrosCard) filtrosCard.style.display = 'flex';
        if (cardSecundaria) cardSecundaria.style.display = 'block';
        document.getElementById('labelCardTotal').textContent = 'Total de Registros Visibles';
    }

    try {
        const consulta = supabaseClient.from(tabla).select('*').order('created_at', { ascending: false });
        const limite = new Promise((_, rechazar) => setTimeout(() => rechazar(new Error('La consulta tardó demasiado. Cierra otras pestañas de la app, recarga con Ctrl+F5 y vuelve a iniciar sesión.')), 15000));
        const { data, error } = await Promise.race([consulta, limite]);
        if (error) throw error;
        datosOriginales = filtrarPorCompetencia(tabla, data || []);
        aplicarFiltros();
    } catch (err) {
        document.getElementById('cuerpoTabla').innerHTML = `<tr><td colspan="7" style="text-align:center; color:red;">Error: ${err.message}</td></tr>`;
    }
}

function iniciarEscuchaRealtimeAdmin() {
    const tablasMonitoreadas = ['reportes_abandonados', 'reportes_violencia_animal', 'reportes_ciudadania', 'usuarios_registrados'];

    tablasMonitoreadas.forEach(tabla => {
        supabaseClient
            .channel(`admin-realtime-enterprise-${tabla}`)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: tabla }, payload => {
                if (tabla !== 'usuarios_registrados' && bandejaDisponible(tabla)) {
                    if (alertaActiva('nuevo_reporte')) colaReportesNuevos.push({ tipo: 'reporte', tabla: tabla, data: payload.new });
                    if (document.getElementById('panelAnalitica')?.style.display === 'block') cargarMapaCalor();
                    refrescarContadores();
                    procesarColaAlertas();
                }
            })
            .subscribe();
    });

    supabaseClient
        .channel('admin-realtime-enterprise-chat')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_reportes' }, payload => {
            manejarMensajeCiudadano(payload.new);
        })
        .subscribe();
}

function procesarColaAlertas() {
    if (alertaEnProceso || colaReportesNuevos.length === 0) return;

    alertaEnProceso = true;
    const itemActual = colaReportesNuevos.shift();
    mostrarPopupEmpresarial(itemActual.tabla, itemActual.data, itemActual.tipo);
}

function bandejaDisponible(tabla) {
    const select = document.getElementById('selectBandeja');
    return Array.from(select.options).some(op => op.value === tabla);
}

async function manejarMensajeCiudadano(mensaje) {
    if (!mensaje || mensaje.emisor !== 'usuario') return;
    if (!bandejaDisponible(mensaje.tabla_origen)) return;

    if (reporteActivoChat && String(reporteActivoChat.id) === String(mensaje.reporte_id)) {
        cargarMensajesModalAdmin();
        reproducirBeepEmpresarial();
        return;
    }

    let codigoMostrar = `#${String(mensaje.reporte_id).substring(0, 6)}`;
    try {
        const { data } = await supabaseClient.from(mensaje.tabla_origen).select('codigo').eq('id', mensaje.reporte_id).single();
        if (data && data.codigo) codigoMostrar = `#${data.codigo}`;
    } catch (e) {}

    colaReportesNuevos.push({ tipo: 'chat', tabla: mensaje.tabla_origen, data: { ...mensaje, codigoMostrar: codigoMostrar } });
    procesarColaAlertas();
}

function solicitarPermisoNotificacionesEscritorio() {
    if ('Notification' in window && Notification.permission === 'default') {
        try { Notification.requestPermission(); } catch (e) {}
    }
}

function notificarEscritorio(titulo, cuerpo) {
    if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification(titulo, { body: cuerpo }); } catch (e) {}
    }
}

function mostrarPopupEmpresarial(tabla, nuevoItem, tipo = 'reporte') {
    const popup = document.getElementById('adminPopupAlerta');
    const titulo = document.getElementById('popupTitulo');
    const msg = document.getElementById('popupMensaje');
    const btnVer = document.getElementById('btnPopupVer');

    const nombresTablas = {
        'reportes_retiro': '♻️ Retiro de Residuos',
        'reportes_abandonados': '🗑️ Problema Ciudadano',
        'reportes_violencia_animal': '🐾 Violencia Animal',
        'reportes_ciudadania': '💡 Ciudadanía Activa'
    };

    if (bandejaDisponible(tabla)) {
        document.getElementById('selectBandeja').value = tabla;
    }

    const totalPendientesCola = colaReportesNuevos.length;
    const badgeCola = totalPendientesCola > 0 ? ` <span style="background:#c62828; color:#fff; padding:2px 6px; border-radius:10px; font-size:11px;">+${totalPendientesCola} en cola</span>` : '';

    if (tipo === 'ruta') {
        alertaChatPendiente = null;
        titulo.innerHTML = `⚠️ Baja eficiencia logística${badgeCola}`;
        msg.innerHTML = `<strong>${escaparHTML(nuevoItem.barrio)} (${escaparHTML(nuevoItem.municipio)})</strong><br>Cumplimiento: ${Number(nuevoItem.cumplimiento)}%, por debajo del umbral de ${UMBRAL_EFICIENCIA}%`;
        btnVer.textContent = 'Ver rutas';
        notificarEscritorio('Baja eficiencia en ruta', `${nuevoItem.barrio}: ${nuevoItem.cumplimiento}%`);
    } else if (tipo === 'chat') {
        alertaChatPendiente = { id: nuevoItem.reporte_id, tabla: tabla, codigo: nuevoItem.codigoMostrar };
        const vistaPrevia = String(nuevoItem.mensaje || '').substring(0, 80);

        titulo.innerHTML = `Nuevo Mensaje de Ciudadano 💬${badgeCola}`;
        msg.innerHTML = `<strong>${nombresTablas[tabla] || 'Incidencia'}</strong><br>Reporte ${escaparHTML(nuevoItem.codigoMostrar)}<br><small style="color:#666;">"${escaparHTML(vistaPrevia)}"</small>`;
        btnVer.textContent = 'Abrir chat';
        notificarEscritorio('Nuevo mensaje de ciudadano', `${nuevoItem.codigoMostrar}: ${vistaPrevia}`);
    } else {
        alertaChatPendiente = null;

        titulo.innerHTML = `Nuevo Reporte Entrante${badgeCola}`;
        msg.innerHTML = `<strong>${nombresTablas[tabla] || 'Incidencia'}</strong><br>Código: #${nuevoItem.codigo || nuevoItem.id}<br><small style="color:#666;">Municipio: ${nuevoItem.municipio || 'No especificado'}</small>`;
        btnVer.textContent = 'Actualizar y Ver';
        notificarEscritorio('Nuevo reporte entrante', `${nombresTablas[tabla] || 'Incidencia'} - #${nuevoItem.codigo || nuevoItem.id}`);
    }

    popup.classList.add('activo');
    reproducirBeepEmpresarial();
}

function reproducirBeepEmpresarial() {
    try {
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 587.33;
        gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.5);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.5);
    } catch(e) {}
}

function refrescarYVerAlerta() {
    const popup = document.getElementById('adminPopupAlerta');
    popup.classList.remove('activo');
    alertaEnProceso = false;

    const chatPendiente = alertaChatPendiente;
    alertaChatPendiente = null;

    cargarDatosBandeja().then(() => {
        if (chatPendiente) {
            abrirChatModal(chatPendiente.id, chatPendiente.tabla, chatPendiente.codigo);
        }
        setTimeout(() => {
            procesarColaAlertas();
        }, 400);
    });
}

function aplicarFiltros() {
    const tabla = document.getElementById('selectBandeja').value;

    if (tabla === 'gestion_banners' || tabla === 'gestion_rutas' || tabla === 'superadmin_panel' || tabla === 'inicio_resumen' || String(tabla).startsWith('operacion_')) return;
    if (tabla === 'analitica_kpi') { cargarAnalitica(); return; }
    if (tabla === 'plan_premium') { cargarPremium(); return; }
    const esUsuarios = (tabla === 'usuarios_registrados' || tabla === 'usuarios_bloqueados');

    const estadoSel = document.getElementById('filtroEstado').value;
    const municipioSel = document.getElementById('filtroMunicipio').value;
    const fechaIni = document.getElementById('filtroFechaInicio').value;
    const fechaFin = document.getElementById('filtroFechaFin').value;

    datosFiltrados = datosOriginales.filter(item => {
        if (!esUsuarios && estadoSel !== 'todos' && (item.estado || 'pendiente').toLowerCase() !== estadoSel) return false;
        if (!esUsuarios && tabla !== 'reportes_ciudadania' && municipioSel !== 'todos' && (item.municipio || '').toLowerCase() !== municipioSel.toLowerCase()) return false;

        if (fechaIni) {
            const fechaItem = new Date(item.created_at).toISOString().split('T')[0];
            if (fechaItem < fechaIni) return false;
        }
        if (fechaFin) {
            const fechaItem = new Date(item.created_at).toISOString().split('T')[0];
            if (fechaItem > fechaFin) return false;
        }
        return true;
    });

    renderizarTabla();
}

function renderizarTabla() {
    const tabla = document.getElementById('selectBandeja').value;
    if (tabla === 'gestion_banners' || tabla === 'gestion_rutas' || tabla === 'analitica_kpi' || tabla === 'plan_premium' || tabla === 'superadmin_panel' || tabla === 'inicio_resumen' || String(tabla).startsWith('operacion_')) return;

    const cuerpo = document.getElementById('cuerpoTabla');
    const encabezado = document.getElementById('encabezadoTabla');
    const esListaUsuarios = (tabla === 'usuarios_registrados' || tabla === 'usuarios_bloqueados');

    const btnCerrados = document.getElementById('btnEliminarCerrados');
    if (btnCerrados) btnCerrados.style.display = (puedeEliminarReportes() && ['reportes_abandonados', 'reportes_violencia_animal', 'reportes_ciudadania'].includes(tabla)) ? 'inline-block' : 'none';
    document.getElementById('totalRegistros').textContent = datosFiltrados.length;
    if (!esListaUsuarios) {
        document.getElementById('casosPendientes').textContent = datosFiltrados.filter(r => (r.estado || '').toLowerCase() === 'pendiente').length;
    }

    if (tabla === 'reportes_retiro') {
        encabezado.innerHTML = `<th>Código / Fecha</th><th>Tipo Residuo</th><th>Foto y Descarga</th><th>Ubicación GPS / Ruta</th><th>Municipio</th><th>Estado Actual</th><th>Cambiar Estado</th><th>Acciones</th>`;
    } else if (tabla === 'reportes_abandonados') {
        encabezado.innerHTML = `<th>Código / Fecha</th><th>Afectación</th><th>Foto y Descarga</th><th>Ubicación GPS / Ruta</th><th>Municipio</th><th>Lugar</th><th>Estado Actual</th><th>Cambiar Estado</th><th>Acciones</th>`;
    } else if (tabla === 'reportes_violencia_animal') {
        encabezado.innerHTML = `<th>Código / Fecha</th><th>Tipo Situación</th><th>Foto y Descarga</th><th>Ubicación GPS</th><th>Municipio</th><th>Lugar / Detalle</th><th>Estado Actual</th><th>Cambiar Estado</th><th>Acciones</th>`;
    } else if (tabla === 'reportes_ciudadania') {
        encabezado.innerHTML = `<th>Código / Fecha</th><th>Tipo Propuesta</th><th>Detalle</th><th>Estado Actual</th><th>Cambiar Estado</th><th>Acciones</th>`;
    } else if (tabla === 'usuarios_registrados') {
        encabezado.innerHTML = `<th>Fecha Registro</th><th>Nombre Completo</th><th>Correo Electrónico</th><th>Edad</th><th>Municipio</th><th>Barrio de Residencia</th><th>Discapacidad</th>`;
    } else if (tabla === 'usuarios_bloqueados') {
        encabezado.innerHTML = `<th>Fecha de Bloqueo</th><th>Correo Electrónico</th><th>Motivo</th><th>Acciones</th>`;
    }

    if (datosFiltrados.length === 0) {
        cuerpo.innerHTML = `<tr><td colspan="9" style="text-align:center;">No hay registros.</td></tr>`;
        return;
    }

    cuerpo.innerHTML = datosFiltrados.map(item => {
        const fecha = new Date(item.created_at).toLocaleString();

        if (tabla === 'usuarios_registrados') {
            return `
                <tr>
                    <td>${fecha}</td>
                    <td><strong>${item.nombre || 'No registrado'}</strong></td>
                    <td>${item.email || 'Sin correo'}</td>
                    <td>${item.edad !== null && item.edad !== undefined ? item.edad : '---'}</td>
                    <td>${item.municipio || '---'}</td>
                    <td>${item.barrio || '---'}</td>
                    <td>${escaparHTML(textoDiscapacidad(item))}</td>
                </tr>
            `;
        }

        if (tabla === 'usuarios_bloqueados') {
            return `
                <tr>
                    <td>${fecha}</td>
                    <td><strong>${escaparHTML(item.email)}</strong></td>
                    <td>${escaparHTML(item.motivo) || '---'}</td>
                    <td><button class="btn-chat-admin" onclick="desbloquearUsuario('${item.id}')">✅ Desbloquear</button></td>
                </tr>
            `;
        }

        const codigo = item.codigo ? `#${item.codigo}` : `#${String(item.id).substring(0,6)}`;
        const estado = (item.estado || 'pendiente').toLowerCase();
        const municipioTexto = item.municipio || 'No especificado';

        let fotoHtml = 'Sin foto';
        if (item.foto_url) {
            const nombreArchivo = `foto_${item.codigo || item.id}.jpg`;
            fotoHtml = `
                <div style="display:flex; flex-direction:column; align-items:flex-start; gap:4px;">
                    <a href="${item.foto_url}" target="_blank">
                        <img src="${item.foto_url}" style="width:45px; height:45px; object-fit:cover; border-radius:4px; border:1px solid #ccc;">
                    </a>
                    <a href="${item.foto_url}" download="${nombreArchivo}" target="_blank" class="btn-accion-tabla">📥 Descargar</a>
                </div>
            `;
        }

        let gpsHtml = 'No disponible';
        if (item.latitud && item.longitud) {
            const urlMaps = `https://www.google.com/maps/search/?api=1&query=${item.latitud},${item.longitud}`;
            gpsHtml = `
                <div style="font-size:11px; color:#555;">
                    Lat: ${item.latitud}<br>Lon: ${item.longitud}<br>
                    <a href="${urlMaps}" target="_blank" class="gps-link">📍 Ver en Mapa / Ruta</a>
                </div>
            `;
        } else if (item.lugar_gps) {
            gpsHtml = `<span style="font-size:11px; color:#666;">${item.lugar_gps}</span>`;
        }

        let detalleEspecifico = '';
        if (tabla === 'reportes_retiro') {
            detalleEspecifico = `<td>${item.tipo_residuo || item.nombre_reporte || 'Varios'}</td><td>${fotoHtml}</td><td>${gpsHtml}</td><td>${municipioTexto}</td>`;
        } else if (tabla === 'reportes_abandonados') {
            detalleEspecifico = `<td>${item.tipo_afectacion || 'General'}</td><td>${fotoHtml}</td><td>${gpsHtml}</td><td>${municipioTexto}</td><td>${item.lugar_direccion || 'No registrada'}</td>`;
        } else if (tabla === 'reportes_violencia_animal') {
            detalleEspecifico = `<td>${item.tipo_situacion || 'Maltrato'}</td><td>${fotoHtml}</td><td>${gpsHtml}</td><td>${municipioTexto}</td><td>${item.lugar_direccion || ''}<br><small>${item.detalle_situacion || ''}</small></td>`;
        } else {
            detalleEspecifico = `<td>${item.tipo_propuesta || 'Sugerencia'}</td><td>${item.detalle_propuesta || ''}</td>`;
        }

        return `
            <tr>
                <td><strong>${codigo}</strong><br><small style="color:#777">${fecha}</small></td>
                ${detalleEspecifico}
                <td><span class="status-badge status-${estado}">${estado}</span></td>
                <td>
                    <select class="select-estado" onchange="actualizarEstado('${tabla}', '${item.id}', this.value, '${item.codigo || ''}')">
                        <option value="pendiente" ${estado === 'pendiente' ? 'selected' : ''}>Pendiente</option>
                        <option value="en_proceso" ${estado === 'en_proceso' ? 'selected' : ''}>En Proceso</option>
                        <option value="resuelto" ${estado === 'resuelto' ? 'selected' : ''}>Resuelto</option>
                        <option value="cancelada" ${estado === 'cancelada' ? 'selected' : ''}>Cancelada</option>
                    </select>
                </td>
                <td>
                    <button class="btn-chat-admin" onclick="abrirChatModal('${item.id}', '${tabla}', '${codigo}')">💬 Chat</button>
                    ${puedeEliminarReportes() && tabla !== 'reportes_reciclaje' ? `<button class="btn-chat-admin" style="background:#c62828; margin-top:4px;" onclick="eliminarReporte('${tabla}', '${item.id}', '${codigo}')">🗑️ Eliminar</button>` : ''}
                </td>
            </tr>
        `;
    }).join('');
}

function limpiarFiltros() {
    document.getElementById('filtroEstado').value = 'todos';
    document.getElementById('filtroMunicipio').value = 'todos';
    document.getElementById('filtroFechaInicio').value = '';
    document.getElementById('filtroFechaFin').value = '';
    aplicarFiltros();
}

/* ==========================================
   ELIMINAR REPORTES + BITÁCORA ANÓNIMA
   Al borrar, el reporte, su foto y su chat desaparecen; queda una fila estadística
   (tipo, municipio, barrio, zona aproximada y tiempos) en reportes_bitacora para KPIs y el Asistente IA.
   El permiso se valida en la base de datos (superadmin y Alcaldía).
   ========================================== */
function puedeEliminarReportes() {
    return !!esSuperadmin || dependenciaUsuario === 'alcaldia';
}

async function eliminarReporte(tabla, id, codigo) {
    if (!confirm(`¿Eliminar el reporte ${codigo}?\n\nSe borrarán el reporte, su foto y su chat.\nSolo quedará el registro estadístico anónimo (tipo, lugar aproximado y tiempos) para los KPIs.`)) return;
    const { error } = await supabaseClient.rpc('eco_eliminar_reporte', { p_tabla: tabla, p_id: String(id) });
    if (error) { alert('No se pudo eliminar: ' + error.message); return; }
    datosOriginales = datosOriginales.filter(r => String(r.id) !== String(id));
    aplicarFiltros();
}

async function eliminarCerradosBandeja() {
    const tabla = document.getElementById('selectBandeja').value;
    const n = datosOriginales.filter(r => ['resuelto', 'cancelada'].includes((r.estado || '').toLowerCase())).length;
    if (!n) { alert('No hay reportes resueltos o cancelados en esta bandeja.'); return; }
    if (!confirm(`¿Eliminar los ${n} reportes resueltos/cancelados de esta bandeja?\n\nSe borran con su chat. Queda la bitácora anónima para los KPIs.`)) return;
    const { data, error } = await supabaseClient.rpc('eco_eliminar_cerrados', { p_tabla: tabla });
    if (error) { alert('No se pudo eliminar: ' + error.message); return; }
    alert(`Se eliminaron ${data} reportes.`);
    datosOriginales = datosOriginales.filter(r => !['resuelto', 'cancelada'].includes((r.estado || '').toLowerCase()));
    aplicarFiltros();
}

async function actualizarEstado(tabla, id, nuevoEstado, codigoItem) {
    try {
        const { error } = await supabaseClient.from(tabla).update({ estado: nuevoEstado }).eq('id', id);
        if (error) throw error;

        if (nuevoEstado === 'resuelto') {
            const horaHora = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const msgResuelto = `Hola,\n\nTu aviso ${codigoItem ? 'nº ' + codigoItem : ''} ha sido atendido y resuelto por el personal de la Alcaldía de Bucaramanga / Ciudad Limpia.\n\nGracias por reportar y ayudar a proteger nuestra ciudad y bienestar animal 🐾`;

            await supabaseClient.from('chat_reportes').insert([
                { reporte_id: id, tabla_origen: tabla, mensaje: msgResuelto, emisor: 'institucion', hora: horaHora }
            ]);
        }

        alert("¡Estado actualizado correctamente!");
        const item = datosOriginales.find(r => String(r.id) === String(id));
        if (item) item.estado = nuevoEstado;
        aplicarFiltros();
    } catch (err) {
        alert("Error al actualizar estado: " + err.message);
    }
}

async function bloquearUsuario() {
    const email = (document.getElementById('bloqueoEmail').value || '').trim().toLowerCase();
    const motivo = (document.getElementById('bloqueoMotivo').value || '').trim();

    if (!email || !email.includes('@')) {
        alert("Escribe un correo electrónico válido.");
        return;
    }

    try {
        const { data: existente, error: errorBusqueda } = await supabaseClient
            .from('usuarios_bloqueados')
            .select('email')
            .eq('email', email)
            .limit(1);
        if (errorBusqueda) throw errorBusqueda;

        if (existente && existente.length > 0) {
            alert("Este usuario ya se encuentra bloqueado.");
            return;
        }

        const { error } = await supabaseClient.from('usuarios_bloqueados').insert([{ email: email, motivo: motivo }]);
        if (error) throw error;

        document.getElementById('bloqueoEmail').value = '';
        document.getElementById('bloqueoMotivo').value = '';
        alert("Usuario bloqueado correctamente.");
        await cargarDatosBandeja();
    } catch (err) {
        alert("Error al bloquear usuario: " + err.message);
    }
}

async function desbloquearUsuario(id) {
    const usuario = datosOriginales.find(r => String(r.id) === String(id));
    const etiqueta = usuario && usuario.email ? usuario.email : 'este usuario';
    if (!confirm(`¿Deseas desbloquear a ${etiqueta}?`)) return;

    try {
        const { error } = await supabaseClient.from('usuarios_bloqueados').delete().eq('id', id);
        if (error) throw error;

        alert("Usuario desbloqueado correctamente.");
        await cargarDatosBandeja();
    } catch (err) {
        alert("Error al desbloquear usuario: " + err.message);
    }
}

async function abrirChatModal(id, tablaOrigen, codigo) {
    reporteActivoChat = { id, tablaOrigen, codigo };
    document.getElementById('chatModalTitulo').textContent = `Chat - Reporte ${codigo}`;
    document.getElementById('modalChatAdmin').classList.add('activo');
    await cargarMensajesModalAdmin();
}

function cerrarChatModal() {
    document.getElementById('modalChatAdmin').classList.remove('activo');
    reporteActivoChat = null;
}

async function cargarMensajesModalAdmin() {
    if (!reporteActivoChat) return;
    const body = document.getElementById('chatModalBody');

    try {
        const { data, error } = await supabaseClient
            .from('chat_reportes')
            .select('*')
            .eq('reporte_id', String(reporteActivoChat.id))
            .eq('tabla_origen', reporteActivoChat.tablaOrigen)
            .order('created_at', { ascending: true });

        if (error) throw error;

        if (!data || data.length === 0) {
            body.innerHTML = `<p style="text-align:center; color:#888; font-size:13px; margin-top:20px;">Sin mensajes registrados en este chat.</p>`;
            return;
        }

        body.innerHTML = data.map(m => `
            <div class="chat-msg ${m.emisor === 'institucion' ? 'institucion' : 'usuario'}">
                <strong>${m.emisor === 'institucion' ? 'Administrador' : 'Ciudadano'}:</strong>
                <p style="margin-top:4px;">${m.mensaje.replace(/\n/g, '<br>')}</p>
                <span class="msg-time">${m.hora || ''}</span>
            </div>
        `).join('');

        body.scrollTop = body.scrollHeight;
    } catch (err) {
        body.innerHTML = `<p style="color:red; text-align:center;">Error al cargar mensajes: ${err.message}</p>`;
    }
}

async function enviarMensajeAdmin() {
    const input = document.getElementById('inputChatAdmin');
    const mensaje = input.value.trim();
    if (!mensaje || !reporteActivoChat) return;

    const horaAhora = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    try {
        const { error } = await supabaseClient.from('chat_reportes').insert([
            {
                reporte_id: String(reporteActivoChat.id),
                tabla_origen: reporteActivoChat.tablaOrigen,
                mensaje: mensaje,
                emisor: 'institucion',
                hora: horaAhora
            }
        ]);

        if (error) throw error;

        input.value = '';
        await cargarMensajesModalAdmin();
    } catch (err) {
        alert("Error al enviar mensaje: " + err.message);
    }
}

function exportarExcel() {
    if (!datosFiltrados.length) { alert("No hay datos para exportar."); return; }
    const tabla = document.getElementById('selectBandeja').value;
    if (tabla === 'gestion_banners') return;

    if (tabla === 'gestion_rutas' || tabla === 'analitica_kpi' || tabla === 'plan_premium' || tabla === 'superadmin_panel' || tabla === 'inicio_resumen' || String(tabla).startsWith('operacion_')) return;
    let columnas = ["Código", "Fecha", "Nombre Reporte", "Estado", "Latitud", "Longitud"];
    let claveCampos = ["codigo", "created_at", "nombre_reporte", "estado", "latitud", "longitud"];

    if (tabla === 'usuarios_registrados') {
        columnas = ["Fecha Registro", "Nombre Completo", "Correo Electrónico", "Edad", "Municipio", "Barrio de Residencia", "Discapacidad", "Tipo de discapacidad"];
        claveCampos = ["created_at", "nombre", "email", "edad", "municipio", "barrio", "_discapacidad", "_tipos_discapacidad"];
    } else if (tabla === 'usuarios_bloqueados') {
        columnas = ["Fecha de Bloqueo", "Correo Electrónico", "Motivo"];
        claveCampos = ["created_at", "email", "motivo"];
    } else if (tabla !== 'reportes_ciudadania') {
        columnas.push("Municipio");
        claveCampos.push("municipio");
    }

    let contenidoCSV = "\uFEFF" + columnas.join(";") + "\n";
    datosFiltrados.forEach(original => {
        const row = tabla === 'usuarios_registrados' ? { ...original, _discapacidad: textoDiscapacidad(original, true), _tipos_discapacidad: tiposDiscapacidad(original) } : original;
        let fila = claveCampos.map(clave => `"${String(row[clave] || '').replace(/"/g, '""')}"`);
        contenidoCSV += fila.join(";") + "\n";
    });

    const blob = new Blob([contenidoCSV], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${tabla}_${new Date().toISOString().slice(0,10)}.csv`;
    link.click();
}

/* ==========================================
   RUTAS, LOGÍSTICA, KPIs Y ASISTENTE IA
========================================== */
let UMBRAL_EFICIENCIA = 70;
const TABLAS_REPORTES = ['reportes_abandonados', 'reportes_violencia_animal', 'reportes_ciudadania'];
const NOMBRES_TABLAS = { reportes_abandonados: 'Problemas de la ciudad', reportes_violencia_animal: 'Violencia animal', reportes_ciudadania: 'Ciudadanía activa' };
let rutasDatos = [];
const alertasRutaRecientes = {};

function alternarTipoEnlaceBanner() {
    const esUrl = document.getElementById('bannerTipoEnlace').value === 'url';
    document.getElementById('grupoBannerUrl').style.display = esUrl ? 'flex' : 'none';
    document.getElementById('grupoBannerNota').style.display = esUrl ? 'none' : 'flex';
}

function claseCumplimiento(p) { return p < UMBRAL_EFICIENCIA ? 'pct-bajo' : (p < 90 ? 'pct-medio' : 'pct-alto'); }
function claseEstadoRuta(e) { return { programada: 'pendiente', en_curso: 'en_proceso', completada: 'resuelto', incumplida: 'cancelada', suspendida: 'cancelada' }[e] || 'pendiente'; }

async function cargarRutas() {
    try {
        const { data, error } = await supabaseClient.from('rutas_recoleccion').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        rutasDatos = data || [];
        renderizarRutas();
        iniciarMapaRutas();
        cargarPlanesGuardados();
    } catch (err) {
        document.getElementById('cuerpoTablaRutas').innerHTML = `<tr><td colspan="7" style="text-align:center; color:red;">Error: ${escaparHTML(err.message)} (¿ejecutaste cambios_supabase.sql?)</td></tr>`;
    }
}

function renderizarRutas() {
    const mun = document.getElementById('filtroRutaMunicipio').value;
    const est = document.getElementById('filtroRutaEstado').value;
    const d1 = document.getElementById('filtroRutaDesde').value;
    const d2 = document.getElementById('filtroRutaHasta').value;
    const lista = rutasDatos.filter(r => (mun === 'todos' || r.municipio === mun) && (est === 'todos' || r.estado_recorrido === est)
        && (!d1 || (r.created_at || '').slice(0, 10) >= d1) && (!d2 || (r.created_at || '').slice(0, 10) <= d2));
    const bajas = lista.filter(r => Number(r.cumplimiento) < UMBRAL_EFICIENCIA).length;
    document.getElementById('rutasResumen').innerHTML = `${lista.length} ruta(s) visibles` + (bajas ? ` · <strong style="color:#b71c1c;">⚠️ ${bajas} por debajo del ${UMBRAL_EFICIENCIA}%</strong>` : '');
    document.getElementById('cuerpoTablaRutas').innerHTML = lista.length ? lista.map(r => {
        const p = Number(r.cumplimiento) || 0;
        return `<tr>
            <td><strong>${escaparHTML(r.barrio)}</strong><br><small style="color:#777;">${escaparHTML(r.tipo_servicio || '')}</small></td><td>${escaparHTML(r.municipio)}</td><td>${escaparHTML(r.dia_semana)}</td><td>${escaparHTML(r.hora_estimada)}</td>
            <td><span class="pct-badge ${claseCumplimiento(p)}">${p}%</span>${p < UMBRAL_EFICIENCIA ? ' ⚠️' : ''}</td>
            <td><span class="status-badge status-${claseEstadoRuta(r.estado_recorrido)}">${escaparHTML((r.estado_recorrido || '').replace('_', ' '))}</span></td>
            <td><button class="btn-chat-admin" onclick="avisarPasoCamion('${r.id}')">🔔 Avisar paso</button>
                ${r.plan_id ? `<button class="btn-chat-admin" onclick="editarPlan('${r.plan_id}')">🗺️ Ver ruta</button>` : ''}
                <button class="btn-logout" style="padding:6px 10px; font-size:12px;" onclick="eliminarRuta('${r.id}')">🗑️</button></td>
        </tr>`;
    }).join('') : `<tr><td colspan="7" style="text-align:center;">No hay rutas registradas.</td></tr>`;
}

async function eliminarRuta(id) {
    if (!confirm("¿Eliminar esta ruta?")) return;
    try {
        const { error } = await supabaseClient.from('rutas_recoleccion').delete().eq('id', id);
        if (error) throw error;
        await cargarRutas();
    } catch (err) {
        alert("No se pudo eliminar: " + err.message);
    }
}

// Alerta automática de baja eficiencia (< umbral)
function encolarAlertaRuta(ruta) {
    if (!ruta || !alertaActiva('baja_eficiencia') || Number(ruta.cumplimiento) >= UMBRAL_EFICIENCIA) return;
    const k = `${ruta.id}:${ruta.cumplimiento}`;
    if (alertasRutaRecientes[k] && Date.now() - alertasRutaRecientes[k] < 10000) return;
    alertasRutaRecientes[k] = Date.now();
    colaReportesNuevos.push({ tipo: 'ruta', tabla: 'gestion_rutas', data: ruta });
    procesarColaAlertas();
}

function escucharRutasAdmin() {
    supabaseClient.channel('admin-realtime-rutas')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'rutas_recoleccion' }, payload => {
            if (payload.eventType !== 'DELETE') encolarAlertaRuta(payload.new);
            if (document.getElementById('selectBandeja').value === 'gestion_rutas') cargarRutas();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'rutas_planes' }, () => {
            if (document.getElementById('selectBandeja').value === 'gestion_rutas') cargarPlanesGuardados();
        })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'rutas_novedades' }, () => {
            if (document.getElementById('selectBandeja').value === 'gestion_rutas') cargarPlanesGuardados();
        })
        .subscribe();
}

function formatoHoras(h) {
    if (h === null) return 'N/D';
    if (h < 1) return Math.round(h * 60) + ' min';
    return h < 48 ? h.toFixed(1) + ' h' : (h / 24).toFixed(1) + ' días';
}

// KPIs: ICLR, Tasa de Resolución y TPR + recomendaciones del Asistente IA
async function cargarAnalitica() {
    cargarMapaCalor();
    analitica.cargarPanorama();
}

async function cargarPremium() {
    const nota = document.getElementById('notaPremiumAdmin');
    if (nota) nota.style.display = esSuperadmin ? '' : 'none';
    const premium = await planPremiumActivo(true);
    document.getElementById('bloquePremium').style.display = premium ? 'block' : 'none';
    document.getElementById('avisoPremium').style.display = premium ? 'none' : 'block';
    if (premium) analitica.cargarPremium();
}

/* ==========================================
   BITÁCORA HISTÓRICA (KPIs de casos ya cerrados o depurados) + recomendaciones IA
   ========================================== */
function formatoMin(m) {
    if (m === null || m === undefined) return 'N/D';
    return formatoHoras(Number(m) / 60);
}

function recomendacionesBitacora(r) {
    const recs = [];
    const cats = (r.por_categoria || []).filter(c => c.prom_cierre_min !== null && c.total >= 3);
    const lenta = cats.slice().sort((a, b) => b.prom_cierre_min - a.prom_cierre_min)[0];
    if (lenta && lenta.prom_cierre_min > 72 * 60)
        recs.push({ t: 'alerta', m: `🐢 <b>${escaparHTML(lenta.categoria)}</b> tarda en promedio ${formatoMin(lenta.prom_cierre_min)} en cerrarse (${lenta.total} casos). Revisar recursos y protocolo de esa bandeja.` });
    const muns = (r.por_municipio || []);
    if (muns.length > 1 && r.total >= 10 && muns[0].total / r.total >= 0.5)
        recs.push({ t: '', m: `📍 <b>${escaparHTML(muns[0].municipio)}</b> concentra el ${Math.round(muns[0].total / r.total * 100)}% de los casos históricos. Evaluar presencia permanente de cuadrilla allí.` });
    const bar = (r.por_barrio || [])[0];
    if (bar && bar.total >= 3)
        recs.push({ t: '', m: `🏘️ El barrio con más casos históricos es <b>${escaparHTML(bar.barrio)}</b> (${escaparHTML(bar.municipio || '')}, ${bar.total}). Candidato a ruta o campaña de cultura ciudadana.` });
    const tipo = (r.por_tipo || [])[0];
    if (tipo && tipo.total >= 5 && r.total && tipo.total / r.total >= 0.3)
        recs.push({ t: '', m: `♻️ El tipo de novedad más repetido es <b>${escaparHTML(tipo.tipo)}</b> (${Math.round(tipo.total / r.total * 100)}% del histórico). Reforzar la prevención y la información sobre ese caso.` });
    const meses = r.por_mes || [];
    if (meses.length >= 2) {
        const ult = meses[meses.length - 1].total, ant = meses[meses.length - 2].total;
        if (ant >= 5 && ult >= ant * 1.3)
            recs.push({ t: 'alerta', m: `📈 Los reportes del último mes (${ult}) subieron ${Math.round((ult / ant - 1) * 100)}% frente al mes anterior (${ant}). Anticipar capacidad operativa.` });
    }
    return recs;
}

async function renderBitacora(iaCont) {
    const cont = document.getElementById('bitacoraContenido');
    if (!cont) return;
    const mun = document.getElementById('filtroMunicipio').value;
    const d1 = document.getElementById('filtroFechaInicio').value || null;
    const d2 = document.getElementById('filtroFechaFin').value || null;
    const { data: r, error } = await supabaseClient.rpc('eco_bitacora_resumen', { p_desde: d1, p_hasta: d2, p_municipio: mun });
    if (error || !r) {
        cont.innerHTML = `<p style="color:#b91c1c; font-size:13px;">${escaparHTML(error ? error.message : 'Sin datos')} (¿ejecutaste 22_ECOSTAN_bitacora_reportes.sql?)</p>`;
        return;
    }
    const tarjeta = (t, v, n) => `<div class="kpi-card"><h4>${t}</h4><div class="kpi-valor">${v}</div><small>${n}</small></div>`;
    const tabla = (cab, filas) => `<div style="overflow-x:auto; margin:8px 0 14px;"><table><thead><tr>${cab.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${filas.join('') || `<tr><td colspan="${cab.length}" style="text-align:center;">Sin datos</td></tr>`}</tbody></table></div>`;
    const maxMes = Math.max(1, ...(r.por_mes || []).map(m => m.total));
    cont.innerHTML = `
        <div class="kpi-grid">
            ${tarjeta('Casos archivados', r.total, 'Cerrados o depurados')}
            ${tarjeta('Resueltos', r.resueltos, `${r.cancelados} cancelados · ${r.eliminados_sin_cerrar} borrados sin cerrar`)}
            ${tarjeta('Tiempo medio de 1ª respuesta', formatoMin(r.prom_primera_respuesta_min), 'Desde que se reporta')}
            ${tarjeta('Tiempo medio de cierre', formatoMin(r.prom_cierre_min), 'Solo casos resueltos')}
        </div>
        <h4 style="margin:10px 0 4px;">Por categoría</h4>
        ${tabla(['Categoría', 'Casos', '1ª respuesta', 'Cierre'], (r.por_categoria || []).map(c => `<tr><td>${escaparHTML(c.categoria)}</td><td>${c.total}</td><td>${formatoMin(c.prom_resp_min)}</td><td>${formatoMin(c.prom_cierre_min)}</td></tr>`))}
        <h4 style="margin:10px 0 4px;">Por municipio</h4>
        ${tabla(['Municipio', 'Casos', 'Cierre medio'], (r.por_municipio || []).map(c => `<tr><td>${escaparHTML(c.municipio)}</td><td>${c.total}</td><td>${formatoMin(c.prom_cierre_min)}</td></tr>`))}
        <h4 style="margin:10px 0 4px;">Barrios con más casos</h4>
        ${tabla(['Barrio', 'Municipio', 'Casos'], (r.por_barrio || []).map(c => `<tr><td>${escaparHTML(c.barrio)}</td><td>${escaparHTML(c.municipio || '')}</td><td>${c.total}</td></tr>`))}
        <h4 style="margin:10px 0 4px;">Tipos de novedad más frecuentes</h4>
        ${tabla(['Tipo', 'Casos'], (r.por_tipo || []).map(c => `<tr><td>${escaparHTML(c.tipo)}</td><td>${c.total}</td></tr>`))}
        <h4 style="margin:10px 0 4px;">Casos por mes</h4>
        <div>${(r.por_mes || []).map(m => `<div style="display:flex; align-items:center; gap:8px; font-size:12px; margin:3px 0;"><span style="width:70px;">${escaparHTML(m.mes)}</span><div style="background:#2e7d32; height:12px; border-radius:6px; width:${Math.max(4, Math.round(m.total / maxMes * 70))}%;"></div><span>${m.total}</span></div>`).join('') || '<p style="font-size:12px; color:#888;">Sin datos</p>'}</div>`;

    const recs = recomendacionesBitacora(r);
    if (iaCont && recs.length) {
        iaCont.insertAdjacentHTML('beforeend', `<p style="font-size:11px; color:#777; margin:14px 0 8px;">Con base en el histórico archivado (${r.total} casos):</p>` +
            recs.map(x => `<div class="ia-item ${x.t}">${x.m}</div>`).join(''));
    }
}

async function exportarBitacora() {
    const mun = document.getElementById('filtroMunicipio').value;
    const d1 = document.getElementById('filtroFechaInicio').value || null;
    const d2 = document.getElementById('filtroFechaFin').value || null;
    const { data, error } = await supabaseClient.rpc('eco_bitacora_listar', { p_desde: d1, p_hasta: d2, p_municipio: mun, p_solo_borrados: false });
    if (error) { alert('No se pudo exportar: ' + error.message); return; }
    const cols = ['creado_at', 'categoria', 'tipo', 'municipio', 'barrio', 'zona_lat', 'zona_lng', 'estado_final', 'min_primera_respuesta', 'min_cierre', 'cerrado_at', 'eliminado_at', 'motivo_eliminacion'];
    const celda = v => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
    const csv = '\uFEFF' + cols.join(',') + '\n' + (data || []).map(f => cols.map(c => celda(f[c])).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = 'bitacora_reportes_' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
}

/* ==========================================
   SUPERADMIN, PERMISOS POR DEPENDENCIA, PLAN PREMIUM Y MAPA DE CALOR
========================================== */
const BANDEJAS_CONFIG = { reportes_abandonados: 'Problemas de la ciudad', reportes_violencia_animal: 'Violencia animal', reportes_ciudadania: 'Ciudadanía activa (formulario anterior)', propuestas_ciudadania: 'Propuestas ciudadanas (radicados y respuestas)', usuarios_registrados: 'Usuarios registrados', usuarios_bloqueados: 'Usuarios bloqueados', gestion_banners: 'Banners', gestion_rutas: 'Rutas y logística', operacion_recicladores: 'Recicladores (CicloGo)', operacion_pesajes: 'Báscula y pesajes (CicloGo)', operacion_ecas: 'Empresas ECA (CicloGo)', operacion_puntos: 'Puntos de entrega (plan B reciclaje)', operacion_interesados: 'Quiero participar (recicladores, próximamente)', analitica_kpi: 'Analítica ejecutiva' };
const SUPERADMIN_EMAILS = ['superadmin@territoriocivico.com']; // solo muestra el menú; la seguridad real la dan las políticas RLS
// Permisos por defecto: se usan mientras el superadmin no haya guardado una configuración propia
const DEFECTO_BANDEJAS = {
    alcaldia: Object.keys(BANDEJAS_CONFIG).filter(b => b !== 'propuestas_ciudadania'),   // las propuestas las gestiona el equipo EcoSTAN
    aseo: ['gestion_rutas', 'operacion_pesajes', 'operacion_puntos'],
    recicladores: ['operacion_recicladores', 'operacion_pesajes', 'operacion_puntos', 'operacion_interesados'],
    publicidad: ['gestion_banners'],
    marketing: ['gestion_banners']
};
let modulosUsuario = [];
let alcanceActual = { limitado: false }, esSuperadmin = false, configDependencia = null, usuariosPanel = [], emailActual = '', permisosPromesa = null;
let mapaCalor = null, capaCalor = null;
const listaCSV = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);

// Cuenta activa + dependencia + bandejas permitidas
async function aplicarPermisosDependencia() {
    try {
        // El correo se toma de la sesión de Supabase o, si el login no la usa, de lo guardado en el navegador
        const { data: ses } = await supabaseClient.auth.getUser();
        let email = ((ses && ses.user && ses.user.email) || '').toLowerCase(), rolPanel = '';
        if (!email) { window.location.href = RUTAS.loginAdmin; return; }
        emailActual = email;
        if (email) {
            const { data: fila, error: errFila } = await supabaseClient.from('usuarios_panel').select('*').eq('email', email).maybeSingle();
            if (errFila) throw errFila;
            const perfil = await validarPermisosAdministrativos(ses.user.id);
            rolPanel = ((perfil && perfil.rol) || '').toLowerCase();
            // Un ciudadano registrado no es personal: sin fila en el panel ni perfil asignado, no entra
            if (!fila && !perfil) { alert("Tu correo no tiene acceso al panel administrativo."); cerrarSesion(); return; }
            if (fila) {
                if (fila.activo === false) { alert("Tu cuenta está desactivada. Contacta al administrador del sistema."); cerrarSesion(); return; }
                dependenciaUsuario = (fila.dependencia || '').toLowerCase();
                guardarDependenciaAdmin(dependenciaUsuario);
            }
        }
        // Dueño del sistema: por dependencia, por rol guardado o por correo de arranque
        esSuperadmin = (dependenciaUsuario === 'superadmin' || rolPanel === 'superadmin' || SUPERADMIN_EMAILS.includes(email));
        if (esSuperadmin) dependenciaUsuario = 'superadmin';
        console.info('[Panel] correo:', email || '(sin sesión)', '| dependencia:', dependenciaUsuario, '| superadmin:', esSuperadmin);
        configDependencia = null;   // "Dependencias y casos" se retiró: los permisos se fijan en Accesos y módulos

        alcanceActual = { limitado: false };
        if (!esSuperadmin) { const { data: al } = await supabaseClient.rpc('eco_mi_alcance'); if (al) alcanceActual = al; }
        if (alcanceActual.limitado && alcanceActual.organizacion && alcanceActual.organizacion.activo === false) { alert("La organización de tu cuenta está suspendida. Contacta al administrador."); cerrarSesion(); return; }
        let permitidas = DEFECTO_BANDEJAS[dependenciaUsuario];
        if (!esSuperadmin && Array.isArray(alcanceActual.modulos) && alcanceActual.modulos.length) permitidas = alcanceActual.modulos;   // módulos fijados por el superadmin
        modulosUsuario = Array.isArray(permitidas) ? permitidas : [];
        limitarMunicipios();
        const select = document.getElementById('selectBandeja');
        Array.from(select.options).forEach(op => {
            if (op.value === 'inicio_resumen' || op.value === 'plan_premium') return;   // el resumen general y el Plan Premium (con aviso si no lo tiene) los ve todo el personal
            if (op.value === 'superadmin_panel') { if (!esSuperadmin) op.remove(); return; }
            if (esSuperadmin) return;
            if (permitidas && !permitidas.includes(op.value) && !(op.value === 'gestion_rutas' && permitidas.some(k => String(k).startsWith('rutas_')))) op.remove();
        });
        if (!Array.from(select.options).some(o => o.value === select.value)) select.selectedIndex = 0;
        actualizarChipUsuario();
        construirMenuLateral();
        await cargarConfigAlertas();
        prepararOrigenBanner();
        cargarDatosBandeja();
        refrescarContadores();
    } catch (e) { console.warn("No se pudieron aplicar los permisos:", e); }
}

// Deja en los selectores solo los municipios de la organización
function limitarMunicipios() {
    if (!alcanceActual.limitado) return;
    const permitidos = (alcanceActual.municipios || []).map(normTxt);
    ['filtroMunicipio', 'bannerMunicipio', 'mapaRutaMun', 'filtroRutaMunicipio'].forEach(id => {
        const s = document.getElementById(id); if (!s) return;
        Array.from(s.options).forEach(o => { const v = o.value || o.textContent; if (['todos', 'Todos'].includes(v)) return; if (!permitidos.includes(normTxt(v))) o.remove(); });
        const hay = Array.from(s.options).filter(o => !['todos', 'Todos'].includes(o.value));
        if (hay.length === 1) { s.value = hay[0].value || hay[0].textContent; }
        else if (!hay.length) s.innerHTML = '<option value="todos">Sin municipios asignados</option>';
    });
}

// Solo muestra los tipos de reporte de competencia de la dependencia
function filtrarPorCompetencia(tabla, lista) {
    if (esSuperadmin || !configDependencia) return lista;
    const mapa = { reportes_retiro: ['tipos_residuo', ['tipo_residuo', 'nombre_reporte']], reportes_abandonados: ['tipos_afectacion', ['tipo_afectacion']], reportes_violencia_animal: ['tipos_afectacion', ['tipo_situacion']] };
    const def = mapa[tabla];
    if (!def) return lista;
    const permitidos = (configDependencia[def[0]] || []).map(normTxt);
    if (!permitidos.length) return lista;
    return lista.filter(r => {
        const t = normTxt(def[1].map(k => r[k]).find(Boolean));
        return permitidos.some(p => t.includes(p) || (t && p.includes(t)));
    });
}

// Premium = superadmin o el usuario lo tiene activo (botón 💎 Premium)
async function planPremiumActivo() {
    try { if (permisosPromesa) await permisosPromesa; } catch (e) {}
    if (esSuperadmin) return true;
    try {
        const usr = await supabaseClient.from('usuarios_panel').select('premium').eq('email', emailActual).maybeSingle();
        return !!(usr.data && usr.data.premium);
    } catch (e) { return false; }
}

// Mapa de calor general (todas las dependencias)
async function cargarMapaCalor() {
    const cont = document.getElementById('mapaCalor');
    const info = document.getElementById('mapaCalorInfo');
    if (!cont || !window.L || !L.heatLayer) { if (info) info.textContent = 'No se pudo cargar la librería del mapa.'; return; }
    if (!mapaCalor) {
        mapaCalor = L.map('mapaCalor').setView([7.1193, -73.1227], 12);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(mapaCalor);
    }
    setTimeout(() => mapaCalor.invalidateSize(), 200);
    const mun = document.getElementById('filtroMunicipio').value;
    const d1 = document.getElementById('filtroFechaInicio').value;
    const d2 = document.getElementById('filtroFechaFin').value;
    try {
        const res = await Promise.all(['reportes_abandonados', 'reportes_violencia_animal'].map(t => supabaseClient.from(t).select('latitud,longitud,estado,municipio,created_at')));
        const puntos = [];
        res.forEach(r => (r.data || []).forEach(p => {
            const lat = parseFloat(p.latitud), lng = parseFloat(p.longitud), f = (p.created_at || '').slice(0, 10);
            if (isNaN(lat) || isNaN(lng)) return;
            if (mun !== 'todos' && p.municipio !== mun) return;
            if ((d1 && f < d1) || (d2 && f > d2)) return;
            puntos.push([lat, lng, p.estado === 'resuelto' ? 0.4 : 1]);
        }));
        if (capaCalor) mapaCalor.removeLayer(capaCalor);
        capaCalor = L.heatLayer(puntos, { radius: 25, blur: 20, maxZoom: 15 }).addTo(mapaCalor);
        if (puntos.length) mapaCalor.fitBounds(puntos.map(p => [p[0], p[1]]), { padding: [30, 30], maxZoom: 15 });
        info.textContent = `${puntos.length} reporte(s) georreferenciados. Las zonas más intensas concentran más reportes pendientes.`;
    } catch (err) { info.textContent = 'Error al cargar el mapa: ' + err.message; }
}

/* ---------- Panel Superadministrador ---------- */
function cargarSuperadmin() { territorios.cargar(); territorios.montarFormUsuario(); cargarUsuariosPanel(); renderConfigAlertas(); renderHistorialNotificaciones(); renderErroresApp(); cargarMantenimiento(); }

async function cargarUsuariosPanel() {
    const c = document.getElementById('cuerpoUsuariosPanel');
    const { data, error } = await supabaseClient.from('usuarios_panel').select('*').order('created_at', { ascending: false });
    if (error) { c.innerHTML = `<tr><td colspan="5" style="color:red; text-align:center;">Error: ${escaparHTML(error.message)} (¿ejecutaste cambios_supabase.sql?)</td></tr>`; return; }
    usuariosPanel = data || [];
    c.innerHTML = usuariosPanel.length ? usuariosPanel.map(u => `<tr>
        <td><strong>${escaparHTML(u.nombre)}</strong></td><td>${escaparHTML(u.email)}</td><td>${escaparHTML(u.dependencia)}</td>
        <td><span class="status-badge ${u.activo ? 'status-resuelto' : 'status-cancelada'}">${u.activo ? 'Activo' : 'Inactivo'}</span></td>
        <td><button class="btn-chat-admin" onclick="alternarUsuarioPanel('${u.id}', ${!u.activo})">${u.activo ? '⏸️ Desactivar' : '▶️ Activar'}</button>
            <button class="btn-chat-admin" onclick="editarUsuarioPanel('${u.id}')">✏️ Editar</button>
            <button class="btn-chat-admin" onclick="restablecerClaveUsuario('${escaparHTML(u.email)}')">📧 Restablecer clave</button>
            <button class="btn-chat-admin" style="background:${u.premium ? '#f9a825' : '#888'};" onclick="alternarPremiumUsuario('${u.id}', ${!u.premium})">${u.premium ? '💎 Premium: Sí' : '💎 Premium: No'}</button></td>
    </tr>`).join('') : `<tr><td colspan="5" style="text-align:center;">Sin usuarios registrados.</td></tr>`;
}

async function crearUsuarioPanel(e) {
    e.preventDefault();
    const nombre = document.getElementById('usrNombre').value.trim();
    const email = document.getElementById('usrEmail').value.trim().toLowerCase();
    const clave = document.getElementById('usrClave').value;
    const dependencia = document.getElementById('usrDependencia').value;
    const errOrg = territorios.validarFormUsuario(); if (errOrg) { alert(errOrg); return; }
    try {
        let userId = null;
        if (!document.getElementById('usrYaExiste').checked) {
            if (clave.length < 6) throw new Error("La clave debe tener al menos 6 caracteres.");
            // Cliente auxiliar: no reemplaza la sesión del superadministrador
            const aux = crearClienteSinSesion();
            const { data: alta, error: eAuth } = await aux.auth.signUp({ email, password: clave, options: { data: { nombre } } });
            if (eAuth) throw eAuth;
            if (!alta.user || (alta.user.identities && alta.user.identities.length === 0)) throw new Error("Ese correo ya tiene una cuenta. Usa la casilla \"La cuenta ya existe\".");
            userId = alta.user.id;
            // El login exige una fila en profiles para permitir el acceso al panel
            const { error: eProf } = await supabaseClient.from('profiles').upsert([{ id: userId, email, rol: dependencia === 'superadmin' ? 'superadmin' : 'admin', dependencia }]);
            if (eProf) throw new Error("La cuenta se creó pero no se pudo registrar su perfil: " + eProf.message);
        }
        const { data: filaU, error } = await supabaseClient.from('usuarios_panel').insert([{ nombre, email, dependencia, activo: true, user_id: userId }]).select().single();
        if (error) throw error;
        const orgCreada = await territorios.vincularUsuario(filaU.id);
        document.getElementById('formUsuarioPanel').reset();
        await cargarUsuariosPanel();
        alert("Usuario registrado" + (orgCreada ? " y vinculado a " + orgCreada.nombre + " con sus módulos por defecto" : "") + ".\n\nIngresa por: https://ecostan.territoriocivico.com/admin-login\nSi la cuenta es nueva, primero debe confirmar el correo que le llega.");
        territorios.cargar(); territorios.montarFormUsuario();
    } catch (err) { alert("Error al registrar el usuario: " + err.message); }
}

async function alternarUsuarioPanel(id, activo) {
    const u = usuariosPanel.find(x => String(x.id) === String(id));
    if (!u || (!activo && !confirm(`¿Desactivar la cuenta de ${u.email}? No podrá usar el panel.`))) return;
    const { error } = await supabaseClient.from('usuarios_panel').update({ activo }).eq('id', id);
    if (error) alert("Error: " + error.message); else cargarUsuariosPanel();
}

async function editarUsuarioPanel(id) {
    const u = usuariosPanel.find(x => String(x.id) === String(id));
    if (!u) return;
    const nombre = prompt("Nombre / Entidad:", u.nombre);
    if (nombre === null) return;
    const dependencia = (prompt("Dependencia (alcaldia, aseo, recicladores, publicidad, superadmin):", u.dependencia) || '').trim().toLowerCase();
    if (!['alcaldia', 'aseo', 'recicladores', 'publicidad', 'superadmin'].includes(dependencia)) { alert("Dependencia no válida."); return; }
    const { error } = await supabaseClient.from('usuarios_panel').update({ nombre: nombre.trim(), dependencia }).eq('id', id);
    if (error) alert("Error: " + error.message); else cargarUsuariosPanel();
}

async function restablecerClaveUsuario(email) {
    if (!confirm(`¿Enviar a ${email} un correo para restablecer su clave?`)) return;
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo: RUTAS.login });
    alert(error ? "Error: " + error.message : "Correo de restablecimiento enviado.");
}

async function alternarPremiumUsuario(id, premium) {
    const { error } = await supabaseClient.from('usuarios_panel').update({ premium }).eq('id', id);
    if (error) alert("Error: " + error.message); else cargarUsuariosPanel();
}

/* ==========================================
   ALERTAS, NOTIFICACIONES Y RUTAS (días múltiples)
========================================== */
let configAlertas = {};
const ALERTAS_BASE = [
    { clave: 'estado_reporte', nombre: 'Cambio de estado de un reporte', donde: 'Celular del ciudadano', titulo: 'Actualización de Reporte #{codigo}', mensaje: 'Tu reporte cambió de estado a: {estado}', variables: '{codigo} {estado}' },
    { clave: 'cambio_ruta', nombre: 'Cambio en una ruta de recolección', donde: 'Campana de los ciudadanos del barrio', titulo: 'Cambio en la ruta de recolección', mensaje: '{barrio} ({municipio}): {detalle}', variables: '{barrio} {municipio} {detalle}' },
    { clave: 'paso_camion', nombre: 'Recordatorio del día en que pasa el camión (con guía de separación)', donde: 'Campana y celular de los vecinos del barrio', titulo: '🚛 {cuando} pasa el camión por {barrio}', mensaje: '{cuando} hacia las {hora} pasa el camión de la basura por {barrio}. Saca solo la bolsa negra (lo que no se recicla). Reciclables limpios y secos en bolsa blanca; orgánicos en bolsa verde.', variables: '{cuando} {barrio} {municipio} {hora}', valor: 120, etiquetaValor: 'Minutos antes de la hora de la ruta' },
    { clave: 'camion_cerca', nombre: 'El camión está cerca del barrio', donde: 'Campana y celular de los vecinos del barrio', titulo: '📍 El camión está cerca de {barrio}', mensaje: 'El camión de la basura va llegando a {barrio}. Saca ya tu bolsa negra; no la dejes en el andén antes de tiempo.', variables: '{barrio} {municipio}', valor: 800, etiquetaValor: 'Distancia del camión al barrio (metros)' },
    { clave: 'ruta_nueva', nombre: 'Nueva ruta o cambio de horario en el barrio', donde: 'Campana y celular de los vecinos del barrio', titulo: '📅 Horario del camión en {barrio}', mensaje: 'El camión de la basura pasa por {barrio} los {dias} desde las {hora}. Te avisaremos ese día y cuando esté cerca.', variables: '{barrio} {municipio} {dias} {hora}' },
    { clave: 'banner_importante', nombre: 'Banner marcado como importante', donde: 'Campana de los ciudadanos', titulo: '⭐ Aviso importante', mensaje: '{titulo}', variables: '{titulo} {origen}' },
    { clave: 'reciclaje_asignado', nombre: 'Reciclador asignado a una entrega', donde: 'Chat y celular del ciudadano' },
    { clave: 'ecopuntos', nombre: 'EcoPuntos acreditados o canjeados', donde: 'Campana y celular del ciudadano' },
    { clave: 'recordatorio_trivia', nombre: 'Recordatorio del desafío diario', donde: 'Campana del ciudadano' },
    { clave: 'nuevo_reporte', nombre: 'Pop-up y sonido por nuevo reporte', donde: 'Panel administrativo' },
    { clave: 'baja_eficiencia', nombre: 'Alerta por baja eficiencia de una ruta', donde: 'Panel administrativo', valor: 70, etiquetaValor: 'Umbral de cumplimiento (%)' }
];

async function cargarConfigAlertas() {
    configAlertas = {};
    try {
        const { data } = await supabaseClient.from('config_alertas').select('*');
        (data || []).forEach(f => { configAlertas[f.clave] = f; });
    } catch (e) {}
    const u = configAlertas.baja_eficiencia;
    if (u && u.valor !== null && u.valor !== undefined) UMBRAL_EFICIENCIA = Number(u.valor);
}
function alertaActiva(clave) { return configAlertas[clave] ? configAlertas[clave].activa !== false : true; }
function aplicarVars(texto, vars) { return String(texto || '').replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] !== undefined ? vars[k] : m)); }
function plantillaAlerta(clave, vars) {
    const base = ALERTAS_BASE.find(x => x.clave === clave) || {};
    const cfg = configAlertas[clave] || {};
    return { titulo: aplicarVars(cfg.titulo || base.titulo, vars), mensaje: aplicarVars(cfg.mensaje || base.mensaje, vars) };
}

async function crearNotificacion(n) {
    try {
        const { error } = await supabaseClient.from('notificaciones').insert([{
            tipo: n.tipo, titulo: n.titulo, mensaje: n.mensaje,
            municipio: (n.municipio && n.municipio !== 'Todos') ? n.municipio : null,
            barrio: n.barrio || null, barrios: (n.barrios && n.barrios.length) ? n.barrios : null,
            origen: n.origen || null, clave_unica: n.clave_unica || null
        }]);
        if (error) throw error;
        return true;
    } catch (e) { console.warn("No se pudo crear la notificación:", e); return false; }
}

async function notificarCambioRuta(ant, r) {
    if (!r || !alertaActiva('cambio_ruta')) return;
    const cambios = [];
    if (!ant) cambios.push(`nueva ruta: ${r.dia_semana} hacia las ${r.hora_estimada}`);
    else {
        if (ant.dia_semana !== r.dia_semana) cambios.push(`nuevos días de paso: ${r.dia_semana}`);
        if (ant.hora_estimada !== r.hora_estimada) cambios.push(`nueva hora estimada: ${r.hora_estimada}`);
        if (ant.estado_recorrido !== r.estado_recorrido && ['incumplida', 'suspendida'].includes(r.estado_recorrido)) cambios.push(`el recorrido quedó ${r.estado_recorrido}`);
    }
    if (!cambios.length) return;
    const p = plantillaAlerta('cambio_ruta', { barrio: r.barrio, municipio: r.municipio, detalle: cambios.join('; ') });
    await crearNotificacion({ tipo: 'ruta', ...p, municipio: r.municipio, barrio: r.barrio, origen: dependenciaUsuario });
}

async function avisarPasoCamion(id) {
    const r = rutasDatos.find(x => String(x.id) === String(id));
    if (!r) return;
    if (!confirm(`¿Avisar ahora a los ciudadanos de ${r.barrio} (${r.municipio}) que el camión va a pasar?`)) return;
    const p = plantillaAlerta('paso_camion', { cuando: 'Hoy', barrio: r.barrio, municipio: r.municipio, hora: String(r.hora_estimada || '').slice(0, 5) });
    const ok = await crearNotificacion({ tipo: 'camion', ...p, municipio: r.municipio, barrio: r.barrio, origen: dependenciaUsuario, clave_unica: `camion:${r.id}:${hoyLocal()}` });
    alert(ok ? "Aviso enviado a los ciudadanos del sector." : "No se pudo enviar. Es posible que ya se haya avisado hoy esta ruta, o que falte ejecutar cambios_supabase.sql.");
}

function diasSeleccionadosRuta() { return [...document.querySelectorAll('#rutaDias input:checked')].map(i => i.value).join(', '); }
function marcarDiasRuta(texto) {
    const dias = String(texto || '').split(',').map(d => d.trim());
    document.querySelectorAll('#rutaDias input').forEach(i => { i.checked = dias.includes(i.value); });
}

// Cada empresa solo publica banners a nombre de su dependencia (el superadmin elige libremente)
function prepararOrigenBanner() {
    const sel = document.getElementById('bannerOrigen');
    if (!sel) return;
    const dep = (dependenciaUsuario || '').toLowerCase();
    // El origen ya no se pregunta: se toma de la dependencia de quien publica (superadmin = alcaldía)
    sel.value = ['alcaldia', 'aseo', 'recicladores'].includes(dep) ? dep : 'alcaldia';
}

/* ---------- Panel superadmin: alertas ---------- */
async function renderConfigAlertas() {
    const cont = document.getElementById('configAlertas');
    const { data, error } = await supabaseClient.from('config_alertas').select('*');
    (data || []).forEach(f => { configAlertas[f.clave] = f; });
    const aviso = error ? `<p style="color:#c62828; font-size:12px;">No se pudo leer config_alertas (${escaparHTML(error.message)}). Ejecuta cambios_supabase.sql.</p>` : '';
    const automatico = {
        estado_reporte: 'Se envía solo cuando un funcionario cambia el estado de un reporte.',
        cambio_ruta: 'Se envía solo cuando se crea o modifica una ruta (días, hora o recorrido incumplido).',
        paso_camion: 'Se envía solo, a los vecinos registrados en cada barrio de la ruta, antes de la hora de paso (si la ruta es antes de las 6 a. m., la noche anterior a las 7 p. m.).',
        camion_cerca: 'Se envía solo cuando el GPS de la tripulación en CicloGo está a esa distancia de un barrio de su ruta que aún no ha recorrido. Una vez al día por barrio.',
        ruta_nueva: 'Se envía solo al crear una ruta de camión o cambiar sus días u hora: cada barrio recibe su horario.',
        banner_importante: 'Se envía solo cuando se publica un banner marcado como importante.',
        reciclaje_asignado: 'Mensaje automático en el chat cuando un reciclador de CicloGo acepta la entrega.',
        ecopuntos: 'Aviso cuando se acreditan EcoPuntos (trivia, módulos, QR, pesaje) o se canjean en CicloGo.',
        recordatorio_trivia: 'Aviso en la campana si el ciudadano aún no ha jugado la trivia del día.',
        nuevo_reporte: 'Pop-up y sonido en el panel cuando llega un reporte nuevo.',
        baja_eficiencia: 'Pop-up en el panel cuando una ruta baja del umbral de cumplimiento.'
    };
    cont.innerHTML = aviso + ALERTAS_BASE.map(al => `
        <label class="alerta-fila">
            <span><strong>${al.nombre}</strong><br><small>${al.donde} · ${automatico[al.clave] || ''}</small></span>
            <span class="alerta-control"><span id="estado-al-${al.clave}" class="alerta-estado"></span>
                <input type="checkbox" ${alertaActiva(al.clave) ? 'checked' : ''} onchange="guardarConfigAlerta('${al.clave}', this.checked)"></span>
        </label>`).join('');
}

// Guarda al instante; conserva los textos y valores que ya tenía la alerta
async function guardarConfigAlerta(clave, activa) {
    const base = ALERTAS_BASE.find(x => x.clave === clave);
    const actual = configAlertas[clave] || {};
    const fila = {
        clave, nombre: base.nombre, activa,
        titulo: actual.titulo ?? base.titulo ?? null,
        mensaje: actual.mensaje ?? base.mensaje ?? null,
        valor: actual.valor ?? base.valor ?? null
    };
    const estado = document.getElementById('estado-al-' + clave);
    const { error } = await supabaseClient.from('config_alertas').upsert([fila], { onConflict: 'clave' });
    if (error) { alert("Error: " + error.message); renderConfigAlertas(); return; }
    configAlertas[clave] = fila;
    if (estado) { estado.textContent = activa ? '✔ Activada' : '✔ Desactivada'; setTimeout(() => { estado.textContent = ''; }, 2500); }
}

// Errores de la app y Ciberseguridad (soporte.js)
let soporteErrores = null, soporteSeguridad = null;
function renderErroresApp() {
    if (!soporteErrores) soporteErrores = crearErrores({ db: supabaseClient, esc: escaparHTML, email: () => emailActual });
    if (!soporteSeguridad) soporteSeguridad = crearSeguridad({ db: supabaseClient, esc: escaparHTML });
    soporteErrores.pintar(); soporteSeguridad.pintar(false);
}

async function renderHistorialNotificaciones() {
    const c = document.getElementById('cuerpoHistorialNotif');
    const { data, error } = await supabaseClient.from('notificaciones').select('*').order('created_at', { ascending: false }).limit(15);
    if (error) { c.innerHTML = `<tr><td colspan="4" style="color:red; text-align:center;">${escaparHTML(error.message)}</td></tr>`; return; }
    c.innerHTML = (data || []).length ? data.map(n => `<tr><td>${new Date(n.created_at).toLocaleString()}</td><td>${escaparHTML(n.tipo)}</td><td>${escaparHTML(n.titulo)}<br><small style="color:#777;">${escaparHTML(n.mensaje)}</small></td><td>${escaparHTML([n.municipio, n.barrio].filter(Boolean).join(' · ') || 'Todos')}</td></tr>`).join('') : `<tr><td colspan="4" style="text-align:center;">Aún no se han enviado notificaciones.</td></tr>`;
}


/* ============================================================
   MANTENIMIENTO (superadmin): tamaño de la base y limpieza segura.
   Todo pasa por funciones SQL (eco_mant_*) que validan en la base que seas superadmin.
   ============================================================ */
function mantFormatoBytes(b) {
    b = Number(b) || 0;
    if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round(b / 1024)) + ' KB';
}

async function cargarMantenimiento() {
    const uso = document.getElementById('mantUso');
    if (!uso) return;
    const { data, error } = await supabaseClient.rpc('eco_mant_resumen');
    if (error) {
        uso.innerHTML = `<span style="color:red;">${escaparHTML(error.message)} (¿ejecutaste 21_ECOSTAN_mantenimiento.sql?)</span>`;
        return;
    }
    const usado = Number(data.bytes_db) || 0, limite = Number(data.limite_bytes) || 524288000;
    const pct = Math.min(100, Math.round(usado * 100 / limite));
    const color = pct >= 85 ? '#c62828' : (pct >= 60 ? '#f9a825' : '#2e7d32');
    uso.innerHTML = `<div style="font-size:14px; margin-bottom:6px;"><strong>${mantFormatoBytes(usado)}</strong> usados de ${mantFormatoBytes(limite)} (${pct} %)</div>
        <div style="background:#e0e0e0; border-radius:8px; height:14px; overflow:hidden;"><div style="width:${pct}%; background:${color}; height:100%;"></div></div>`;

    document.getElementById('cuerpoMantTablas').innerHTML = (data.tablas || []).map(t =>
        `<tr><td>${escaparHTML(t.tabla)}</td><td>${Number(t.filas) > 0 ? Number(t.filas).toLocaleString() : '—'}</td><td>${mantFormatoBytes(t.bytes)}</td></tr>`).join('')
        || '<tr><td colspan="3" style="text-align:center;">Sin datos</td></tr>';

    document.getElementById('cuerpoMantTareas').innerHTML = (data.tareas || []).map(t => `<tr>
        <td>${escaparHTML(t.titulo)}</td><td>${escaparHTML(t.detalle)}</td>
        <td><strong>${Number(t.filas).toLocaleString()}</strong></td>
        <td><button type="button" class="btn-publicar-banner btn-mant" data-tarea="${escaparHTML(t.tarea)}" data-filas="${Number(t.filas)}"
            style="margin:0; padding:6px 12px; background:#c62828;" disabled onclick="ejecutarMantenimiento('${escaparHTML(t.tarea)}')">🧹 Limpiar</button></td></tr>`).join('');

    document.getElementById('cuerpoMantHistorial').innerHTML = (data.historial || []).length
        ? data.historial.map(h => `<tr><td>${new Date(h.created_at).toLocaleString()}</td><td>${escaparHTML(h.email || '')}</td><td>${escaparHTML(h.tarea)}</td><td>${Number(h.filas_borradas).toLocaleString()}</td></tr>`).join('')
        : '<tr><td colspan="4" style="text-align:center;">Sin limpiezas todavía</td></tr>';
    mantRevisarConfirmacion();
}

function mantRevisarConfirmacion() {
    const ok = ((document.getElementById('mantConfirmar') || {}).value || '').trim() === 'BORRAR';
    document.querySelectorAll('.btn-mant').forEach(b => { b.disabled = !(ok && Number(b.dataset.filas) > 0); b.style.opacity = b.disabled ? '0.5' : '1'; });
}

async function ejecutarMantenimiento(tarea) {
    const msg = document.getElementById('mantMensaje');
    if (((document.getElementById('mantConfirmar') || {}).value || '').trim() !== 'BORRAR') return;
    document.querySelectorAll('.btn-mant').forEach(b => { b.disabled = true; });
    msg.style.color = '#555'; msg.textContent = 'Limpiando...';
    const { data, error } = await supabaseClient.rpc('eco_mant_ejecutar', { p_tarea: tarea });
    if (error) { msg.style.color = 'red'; msg.textContent = 'Error: ' + error.message; mantRevisarConfirmacion(); return; }
    msg.style.color = '#2e7d32'; msg.textContent = `✔ Listo: se borraron ${Number(data).toLocaleString()} filas.`;
    document.getElementById('mantConfirmar').value = '';
    cargarMantenimiento();
}

async function cerrarSesion() {
    await cerrarSesionGlobal();
    window.location.href = RUTAS.loginAdmin;
}


/* ============================================================
   ESTRUCTURA EMPRESARIAL: menú lateral por áreas, barra superior, Resumen general
   El selector #selectBandeja (oculto) sigue siendo la fuente de verdad: el menú solo lo controla,
   así se conservan todos los permisos por dependencia y la lógica existente.
   ============================================================ */
const MENU_AREAS = [
    { area: 'General', items: [{ v: 'inicio_resumen', ico: '🏠', t: 'Resumen general' }] },
    { area: 'Atención ciudadana', items: [
        { v: 'reportes_abandonados', ico: '🗑️', t: 'Problemas de la ciudad' },
        { v: 'reportes_violencia_animal', ico: '🐾', t: 'Violencia animal' },
        { v: 'propuestas_ciudadania', ico: '🗳️', t: 'Propuestas ciudadanas' },
        { v: 'reportes_ciudadania', ico: '💡', t: 'Ciudadanía activa (anterior)' }] },
    { area: 'Logística y operación', items: [
        { v: 'gestion_rutas', sec: 'mapa', mod: 'rutas_recoleccion', ico: '🗺️', t: 'Rutas y disposición final' },
        { v: 'gestion_rutas', sec: 'importar', mod: 'rutas_importar', ico: '📄', t: 'Importar rutas (PDF)' },
        { v: 'gestion_rutas', sec: 'tripulaciones', mod: 'rutas_tripulacion', ico: '🚛', t: 'Tripulaciones de camión' },
        { v: 'gestion_rutas', sec: 'barrido', mod: 'rutas_barrido', ico: '🧹', t: 'Barrido y cuadrillas' }] },
    { area: 'Operación de recicladores', items: [
        { v: 'operacion_recicladores', ico: '🚚', t: 'Recicladores' },
        { v: 'operacion_pesajes', ico: '⚖️', t: 'Báscula y pesajes' },
        { v: 'operacion_ecas', ico: '🏢', t: 'Empresas ECA' },
        { v: 'operacion_puntos', ico: '📍', t: 'Puntos de entrega' },
        { v: 'operacion_interesados', ico: '🙋', t: 'Quiero participar' },
        { v: 'operacion_politica', ico: '⭐', t: 'Política de EcoPuntos' }] },
    { area: 'Comunicación', items: [{ v: 'gestion_banners', ico: '📢', t: 'Banners y publicidad' }] },
    { area: 'Analítica', items: [
        { v: 'analitica_kpi', ico: '📈', t: 'Analítica' },
        { v: 'plan_premium', ico: '💎', t: 'Plan Premium (KPIs e IA)' }] },
    { area: 'Usuarios de la app', items: [
        { v: 'usuarios_registrados', ico: '👥', t: 'Usuarios registrados' },
        { v: 'usuarios_bloqueados', ico: '🚫', t: 'Usuarios bloqueados' }] },
    { area: 'Organización', items: [{ v: 'equipo_org', ico: '🏢', t: 'Empresas y equipos', tOrg: 'Mi equipo' }] },
    { area: 'Administración', items: [
        { v: 'superadmin_panel', sec: 'territorios', ico: '🗺️', t: 'Territorios (municipios)' },
        { v: 'superadmin_panel', sec: 'organizaciones', ico: '🏢', t: 'Organizaciones' },
        { v: 'superadmin_panel', sec: 'tiendas', ico: '🏪', t: 'MiTienda (tenderos)' },
        { v: 'superadmin_panel', sec: 'juntas', ico: '🏘️', t: 'MiJunta (juntas comunales)' },
        { v: 'superadmin_panel', sec: 'accesos', ico: '🔑', t: 'Accesos y módulos' },
        { v: 'superadmin_panel', sec: 'usuarios', ico: '🛡️', t: 'Usuarios del panel' },
        { v: 'superadmin_panel', sec: 'alertas', ico: '🔔', t: 'Alertas y notificaciones' },
        { v: 'superadmin_panel', sec: 'errores', ico: '🛠️', t: 'Errores de la app' },
        { v: 'superadmin_panel', sec: 'seguridad', ico: '🛡️', t: 'Ciberseguridad' },
        { v: 'superadmin_panel', sec: 'mantenimiento', ico: '🧹', t: 'Mantenimiento' }] }
];
const COLUMNAS_RESUMEN = {
    reportes_abandonados: 'id,codigo,estado,created_at,municipio,tipo_afectacion,nombre_reporte',
    reportes_violencia_animal: 'id,codigo,estado,created_at,municipio,tipo_situacion,nombre_reporte',
    reportes_ciudadania: 'id,codigo,estado,created_at,tipo_propuesta'
};
let seccionSuper = 'usuarios', seccionRutas = 'mapa', contadores = {}, ultimosReportes = [], temporizadorContadores = null;

function etiquetaRol() {
    if (esSuperadmin) return 'Superadministrador';
    const mapa = { alcaldia: 'Alcaldía', aseo: 'Empresa de aseo', recicladores: 'Recicladores', publicidad: 'Publicidad', marketing: 'Publicidad' };
    return mapa[dependenciaUsuario] || dependenciaUsuario || 'Personal';
}

function actualizarChipUsuario() {
    const e = emailActual || '';
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('sbUserEmail', e || 'Sin sesión');
    set('sbAvatar', (e[0] || '?'));
    set('sbUserRol', etiquetaRol());
    set('chipRol', etiquetaRol());
}

// Rutas se divide por áreas (rutas_recoleccion, rutas_importar, rutas_tripulacion, rutas_barrido).
// Si el usuario no tiene ninguno de esos sub-permisos (cuentas anteriores), ve todas las secciones.
const usaSubRutas = () => modulosUsuario.some(k => String(k).startsWith('rutas_'));
const subPermitido = i => !i.mod || esSuperadmin || !usaSubRutas() || modulosUsuario.includes(i.mod);
const tituloItem = i => (i.tOrg && !esSuperadmin) ? i.tOrg : i.t;
function secRutasPermitida(sec) {
    const items = MENU_AREAS.flatMap(a => a.items).filter(i => i.v === 'gestion_rutas' && subPermitido(i));
    return items.some(i => i.sec === sec) ? sec : ((items[0] || {}).sec || 'mapa');
}

function construirMenuLateral() {
    const nav = document.getElementById('sbNav');
    const sel = document.getElementById('selectBandeja');
    if (!nav || !sel) return;
    const disponibles = new Set(Array.from(sel.options).map(o => o.value));
    const actual = sel.value;
    nav.innerHTML = MENU_AREAS.map(a => {
        const items = a.items.filter(i => disponibles.has(i.v) && subPermitido(i));
        if (!items.length) return '';
        return `<div class="sb-area"><div class="sb-area-t">${escaparHTML(a.area)}</div>` + items.map(i => {
            const activo = i.v === actual && (!i.sec || i.sec === secDe(i.v));
            const n = contadores[i.v] ? contadores[i.v].pend : 0;
            return `<button type="button" class="sb-item${activo ? ' activo' : ''}" onclick="irAModulo('${i.v}'${i.sec ? `, '${i.sec}'` : ''})">
                <span class="sb-ico">${i.ico}</span><span class="sb-txt">${escaparHTML(tituloItem(i))}</span>${n ? `<span class="sb-badge">${n}</span>` : ''}</button>`;
        }).join('') + '</div>';
    }).join('');
    actualizarTituloModulo();
}

function actualizarTituloModulo() {
    const sel = document.getElementById('selectBandeja');
    if (!sel) return;
    let area = 'General', titulo = 'Resumen general';
    MENU_AREAS.forEach(a => a.items.forEach(i => {
        if (i.v === sel.value && (!i.sec || i.sec === secDe(i.v))) { area = a.area; titulo = tituloItem(i); }
    }));
    const c = document.getElementById('crumb'), t = document.getElementById('tituloModulo');
    if (c) c.textContent = area;
    if (t) t.textContent = titulo;
}

const secDe = v => v === 'gestion_rutas' ? seccionRutas : seccionSuper;

// Rutas tiene tres secciones: el mapa de rutas, importar PDF y barrido (rutas-empresa.js)
function mostrarSeccionRutas(sec) {
    seccionRutas = secRutasPermitida(sec || 'mapa');
    document.querySelectorAll('#panelRutas > [data-rsec]').forEach(c => { c.style.display = (c.dataset.rsec === seccionRutas) ? '' : 'none'; });
    if (seccionRutas === 'importar') rutasEmpresa.pintarImportar();
    else if (seccionRutas === 'barrido') rutasEmpresa.pintarBarrido(null, 'barrido');
    else if (seccionRutas === 'tripulaciones') rutasEmpresa.pintarBarrido(null, 'recoleccion');
    else if (mapaRutas) setTimeout(() => mapaRutas.invalidateSize(), 200);
    actualizarTituloModulo();
}

let tiendasAdmin = null, juntasAdmin = null;
function mostrarSeccionSuper(sec) {
    seccionSuper = sec || 'usuarios';
    document.querySelectorAll('#panelSuperadmin > [data-sec]').forEach(c => { c.style.display = (c.dataset.sec === seccionSuper) ? '' : 'none'; });
    if (seccionSuper === 'tiendas') {
        if (!tiendasAdmin) tiendasAdmin = crearTiendasAdmin({ db: supabaseClient, esc: escaparHTML });
        tiendasAdmin.pintar();
    }
    if (seccionSuper === 'juntas') {
        if (!juntasAdmin) juntasAdmin = crearJuntasAdmin({ db: supabaseClient, esc: escaparHTML });
        juntasAdmin.pintar();
    }
    actualizarTituloModulo();
}

function irAModulo(valor, sec) {
    const sel = document.getElementById('selectBandeja');
    if (!sel || !Array.from(sel.options).some(o => o.value === valor)) return;
    if (valor === 'superadmin_panel') seccionSuper = sec || seccionSuper || 'usuarios';
    if (valor === 'gestion_rutas') seccionRutas = sec || 'mapa';
    sel.value = valor;
    cambiarBandeja();
    if (valor === 'superadmin_panel') mostrarSeccionSuper(seccionSuper);
    if (valor === 'gestion_rutas') mostrarSeccionRutas(seccionRutas);
    construirMenuLateral();
    alternarSidebar(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function alternarSidebar(forzar) {
    const sb = document.getElementById('sidebar'), ov = document.getElementById('sidebarOverlay');
    if (!sb) return;
    const abrir = (typeof forzar === 'boolean') ? forzar : !sb.classList.contains('abierto');
    sb.classList.toggle('abierto', abrir);
    if (ov) ov.classList.toggle('visible', abrir);
}

// Contadores por bandeja (solo columnas livianas: las fotos van dentro de la tabla y pesan mucho)
async function cargarContadores() {
    const sel = document.getElementById('selectBandeja');
    if (!sel) return contadores;
    const disp = new Set(Array.from(sel.options).map(o => o.value));
    const tablas = TABLAS_REPORTES.filter(t => disp.has(t));
    const out = {}, filas = [];
    await Promise.all(tablas.map(async t => {
        let r = await supabaseClient.from(t).select(COLUMNAS_RESUMEN[t]).order('created_at', { ascending: false }).limit(500);
        if (r.error) r = await supabaseClient.from(t).select('id,estado,created_at').order('created_at', { ascending: false }).limit(500);
        const lista = filtrarPorCompetencia(t, r.data || []);
        const est = x => String(x.estado || 'pendiente').toLowerCase();
        out[t] = { total: lista.length, pend: lista.filter(x => est(x) === 'pendiente').length,
                   proc: lista.filter(x => est(x) === 'en_proceso').length, res: lista.filter(x => est(x) === 'resuelto').length };
        lista.slice(0, 8).forEach(x => filas.push({ ...x, _tabla: t }));
    }));
    if (disp.has('propuestas_ciudadania')) {
        try { out.propuestas_ciudadania = { pend: await ciudadaniaAdmin.contarPendientes() }; } catch (e) { /* sin permiso o sin tablas */ }
    }
    contadores = out;
    ultimosReportes = filas.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 8);
    return out;
}

function refrescarContadores() {
    clearTimeout(temporizadorContadores);
    temporizadorContadores = setTimeout(async () => {
        try {
            await cargarContadores();
            construirMenuLateral();
            const sel = document.getElementById('selectBandeja');
            if (sel && sel.value === 'inicio_resumen') pintarResumen();
        } catch (e) { console.warn('No se pudieron actualizar los contadores', e); }
    }, 1200);
}

async function cargarResumen() {
    const h = new Date().getHours();
    const saludo = h < 12 ? 'Buenos días' : (h < 19 ? 'Buenas tardes' : 'Buenas noches');
    const nombre = (emailActual || '').split('@')[0];
    const g = document.getElementById('saludoInicio'), s = document.getElementById('subSaludo');
    if (g) g.textContent = `${saludo}${nombre ? ', ' + nombre : ''}`;
    if (s) s.textContent = `${etiquetaRol()} · ${new Date().toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
    try { await cargarContadores(); } catch (e) { console.warn(e); }
    construirMenuLateral();
    pintarResumen();
}

async function pintarResumen() {
    const kpi = document.getElementById('kpiInicio');
    if (!kpi) return;
    const sel = document.getElementById('selectBandeja');
    const disp = new Set(Array.from(sel.options).map(o => o.value));
    const tarjeta = (titulo, valor, nota, destino, alerta) =>
        `<div class="kpi-card clicable${alerta ? ' alerta' : ''}" onclick="irAModulo('${destino}')"><h4>${escaparHTML(titulo)}</h4><div class="kpi-valor">${valor}</div><small>${nota}</small></div>`;
    let html = Object.keys(contadores).map(t => {
        const c = contadores[t];
        return tarjeta(NOMBRES_TABLAS[t] || t, c.pend, `pend. · ${c.proc} en proceso · ${c.res} resueltos`, t, c.pend > 0);
    }).join('');
    if (disp.has('usuarios_registrados')) {
        try {
            const { count } = await supabaseClient.from('usuarios_registrados').select('id', { count: 'exact', head: true });
            html += tarjeta('Usuarios registrados', count === null || count === undefined ? 'N/D' : count.toLocaleString(), 'Ciudadanos en la app', 'usuarios_registrados', false);
        } catch (e) {}
    }
    if (disp.has('gestion_rutas')) {
        try {
            const { data } = await supabaseClient.from('rutas_recoleccion').select('estado_recorrido,cumplimiento');
            const rutas = data || [];
            const alerta = rutas.filter(r => ['incumplida', 'suspendida'].includes(r.estado_recorrido)).length;
            const prom = rutas.length ? Math.round(rutas.reduce((a, r) => a + (Number(r.cumplimiento) || 0), 0) / rutas.length) : null;
            html += tarjeta('Rutas con novedad', alerta, `${rutas.length} ruta(s) · cumplimiento medio ${prom === null ? 'N/D' : prom + '%'}`, 'gestion_rutas', alerta > 0);
        } catch (e) {}
    }
    if (disp.has('operacion_recicladores')) {
        const r = await puenteCiclo('resumen');
        if (r) html += tarjeta('Recicladores en línea', r.en_linea, `${r.recicladores} registrados · ${r.sin_verificar} sin verificar · ${Math.round(r.kg_30d).toLocaleString()} kg en 30 días`, 'operacion_recicladores', false);
    }
    kpi.innerHTML = html || '<p style="color:#888;">No hay indicadores disponibles para tu perfil.</p>';

    const cuerpo = document.getElementById('cuerpoUltimosReportes');
    if (cuerpo) {
        cuerpo.innerHTML = ultimosReportes.length ? ultimosReportes.map(r => {
            const est = String(r.estado || 'pendiente').toLowerCase();
            const detalle = r.tipo_residuo || r.tipo_afectacion || r.tipo_situacion || r.tipo_propuesta || r.nombre_reporte || '—';
            return `<tr><td>${new Date(r.created_at).toLocaleString()}</td><td>${escaparHTML(NOMBRES_TABLAS[r._tabla] || r._tabla)}</td>
                <td>${escaparHTML(detalle)}</td><td>${escaparHTML(r.municipio || '—')}</td>
                <td><span class="status-badge status-${est}">${est}</span></td>
                <td><button class="btn-chat-admin" onclick="irAModulo('${r._tabla}')">Abrir</button></td></tr>`;
        }).join('') : '<tr><td colspan="6" style="text-align:center;">Sin reportes recientes.</td></tr>';
    }
    const acc = document.getElementById('accesosRapidos');
    if (acc) {
        acc.innerHTML = MENU_AREAS.flatMap(a => a.items).filter(i => i.v !== 'inicio_resumen' && disp.has(i.v))
            .map(i => `<button type="button" class="quick-btn" onclick="irAModulo('${i.v}'${i.sec ? `, '${i.sec}'` : ''})">${i.ico} ${escaparHTML(i.t)}</button>`).join('');
    }
}

/* ============================================================
   RUTAS DE RECOLECCIÓN: se arman en el mapa (barrios + días + hora).
   - Al guardar queda "programada". El reloj del servidor (pg_cron, SQL 28) la pasa a "en curso" a la hora.
   - El resto de estados y las novedades los cambia el operador (CicloGo) o el panel, con rutas_cambiar_estado().
   - rutas_recoleccion se mantiene sincronizada (una fila por barrio) para la app ciudadana y las notificaciones.
   - Límites de barrios: OpenStreetMap (Overpass). Orden eficiente y calles reales: OSRM.
   ============================================================ */
let mapaRutas = null, capaBarrios = null, capaRecorrido = null, barriosGeo = [], capasPorBarrio = {}, mapaRutasListo = false;
let planBarrios = [], planGeometria = null, planDistancia = null, planDuracion = null, planesGuardados = [], planEditandoId = null, novedadesHoy = {};
const normNombre = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const infoMapaRuta = (m, error) => { const e = document.getElementById('mapaRutaInfo'); if (e) { e.textContent = m || ''; e.style.color = error ? '#b71c1c' : '#555'; } };
const ESTADOS_RUTA = { programada: ['🕒', 'Programada'], en_curso: ['🚛', 'En curso'], completada: ['✅', 'Completada'], incumplida: ['❌', 'Incumplida'], suspendida: ['⏸️', 'Suspendida'] };
const chipEstado = e => { const x = ESTADOS_RUTA[e] || ESTADOS_RUTA.programada; return `<span class="rt-chip rt-${ESTADOS_RUTA[e] ? e : 'programada'}">${x[0]} ${x[1]}</span>`; };
const diaHoyNombre = () => { const d = new Intl.DateTimeFormat('es-CO', { weekday: 'long', timeZone: 'America/Bogota' }).format(new Date()); return d.charAt(0).toUpperCase() + d.slice(1); };
const planPasaHoy = p => String(p.dias || '').split(',').map(x => x.trim()).includes(diaHoyNombre());
const TIPOS_VER = { inicio: '▶ Inicio', finalizada: '✅ Finalizada', incumplida: '❌ Incumplida', suspendida: '⏸ Suspendida', nota: '📝 Nota' };
const TIPOS_NOVEDAD = { retraso: '⏳ Retraso', falla: '🔧 Falla del camión', cierre_vial: '🚧 Cierre vial', clima: '🌧️ Clima', otra: '📝 Otra' };

function iniciarMapaRutas() {
    if (!window.L || !document.getElementById('mapaRutas')) { infoMapaRuta('No se pudo cargar la librería del mapa.', true); return; }
    if (!mapaRutas) {
        mapaRutas = L.map('mapaRutas').setView([7.1193, -73.1227], 12);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(mapaRutas);
        capaBarrios = L.featureGroup().addTo(mapaRutas);
        capaRecorrido = L.featureGroup().addTo(mapaRutas);
        if (mapaRutas.on) mapaRutas.on('zoomend', () => document.getElementById('mapaRutas').classList.toggle('rt-sinlabels', mapaRutas.getZoom() < 14));
    }
    setTimeout(() => mapaRutas.invalidateSize(), 250);
    if (!mapaRutasListo) { mapaRutasListo = true; cargarBarriosMapa(); } else refrescarEstiloBarrios();
    rutasEmpresa.cargarEmpresas().then(() => { const c = document.getElementById('planEmpresaCont'); if (c) c.innerHTML = rutasEmpresa.selectorEmpresa('planEmpresa'); });
}

async function cargarBarriosMapa() {
    const mun = document.getElementById('mapaRutaMun').value;
    capaBarrios.clearLayers(); capasPorBarrio = {};
    dibujarComunasMapa(mun);
    const { data, error } = await supabaseClient.from('barrios_geo').select('id,barrio,municipio,geojson,centro_lat,centro_lng,comuna,comuna_nombre,fuente')
        .eq('municipio', mun).not('oculto', 'is', true).order('barrio');
    if (error) { infoMapaRuta('Error: ' + error.message + ' (¿ejecutaste el SQL de barrios ocultos?)', true); return; }
    barriosGeo = data || [];
    if (!barriosGeo.length) { infoMapaRuta(`Aún no hay barrios de ${mun}. Pulsa "Cargar límites de barrios" (se hace una sola vez).`); pintarComunas(); return; }
    barriosGeo.forEach(b => {
        const capa = L.geoJSON(b.geojson, {
            style: () => estiloBarrio(b),
            pointToLayer: (f, ll) => L.circleMarker(ll, { radius: 9, ...estiloBarrio(b) })   // barrios que solo tienen un punto
        });
        capa.bindTooltip(b.barrio, { permanent: true, direction: 'center', className: 'rt-lbl' });
        capa.on('click', () => alternarBarrioPlan(b));
        capa.on('contextmenu', (e) => { if (e.originalEvent) e.originalEvent.preventDefault(); ocultarBarrioMapa(b); });
        capa.on('mouseover', () => capa.setStyle({ weight: 3.5, fillOpacity: 0.4 }));
        capa.on('mouseout', () => capa.setStyle(estiloBarrio(b)));
        capa.addTo(capaBarrios);
        capasPorBarrio[normNombre(b.barrio)] = capa;
    });
    try { mapaRutas.fitBounds(capaBarrios.getBounds(), { padding: [20, 20] }); } catch (e) {}
    const conComuna = barriosGeo.some(b => b.comuna != null);
    infoMapaRuta(`${barriosGeo.length} barrios en ${mun}${conComuna ? ' (agrupados por comuna)' : ''}. Toca un barrio para agregarlo a la ruta · clic derecho para ocultarlo · "➕ Agregar barrio" si falta alguno.`);
    pintarComunas(); filtrarBuscadorBarrios();
}

const COLORES_COMUNA = { 1: '#f472b6', 2: '#fb923c', 3: '#2dd4bf', 4: '#a3e635', 5: '#a78bfa', 6: '#f87171', 7: '#facc15', 8: '#60a5fa' };
const enPlan = b => planBarrios.findIndex(p => normNombre(p.barrio) === normNombre(b.barrio) && p.municipio === b.municipio);
const enOtraRuta = b => planesGuardados.some(p => String(p.id) !== String(planEditandoId) && p.activo !== false
    && (p.barrios || []).some(x => normNombre(x.barrio) === normNombre(b.barrio) && x.municipio === b.municipio));

function estiloBarrio(b) {
    if (enPlan(b) >= 0) { const c = document.getElementById('planColor').value || '#2563eb'; return { color: c, weight: 3, fillColor: c, fillOpacity: 0.55 }; }
    const cc = COLORES_COMUNA[b.comuna] || '#94a3b8';
    if (enOtraRuta(b)) return { color: '#d97706', weight: 3, dashArray: '6 4', fillColor: cc, fillOpacity: 0.28 };
    return { color: '#475569', weight: 1.6, fillColor: cc, fillOpacity: 0.22 };
}

function refrescarEstiloBarrios() {
    barriosGeo.forEach(b => { const c = capasPorBarrio[normNombre(b.barrio)]; if (c) c.setStyle(estiloBarrio(b)); });
    pintarPlanLista(); filtrarBuscadorBarrios();
}

function centroBarrio(b) {
    if (b.centro_lat != null && b.centro_lng != null) return [b.centro_lat, b.centro_lng];
    const c = capasPorBarrio[normNombre(b.barrio)];
    const ctr = c ? c.getBounds().getCenter() : mapaRutas.getCenter();
    return [ctr.lat, ctr.lng];
}

function alternarBarrioPlan(b) {
    const i = enPlan(b);
    if (i >= 0) planBarrios.splice(i, 1);
    else { const [lat, lng] = centroBarrio(b); planBarrios.push({ barrio: b.barrio, municipio: b.municipio, lat, lng, comuna: b.comuna }); }
    planGeometria = null; planDistancia = planDuracion = null;
    capaRecorrido.clearLayers();
    refrescarEstiloBarrios();
}

function pintarComunas() {
    const c = document.getElementById('planComunas');
    if (!c) return;
    const m = new Map();
    barriosGeo.forEach(b => { if (b.comuna != null) m.set(b.comuna, b.comuna_nombre || ('Comuna ' + b.comuna)); });
    c.innerHTML = m.size ? [...m.entries()].sort((a, b) => a[0] - b[0]).map(([n, nom]) => `<button type="button" data-ruta="comuna" data-n="${n}" style="border-color:${COLORES_COMUNA[n] || '#94a3b8'}" title="Agregar o quitar todos los barrios de la comuna">${n} · ${escaparHTML(nom)}</button>`).join('') : '';
}

function alternarComuna(n) {
    const bs = barriosGeo.filter(b => String(b.comuna) === String(n));
    if (!bs.length) return;
    const todos = bs.every(b => enPlan(b) >= 0);
    bs.forEach(b => { const i = enPlan(b); if (todos && i >= 0) planBarrios.splice(i, 1); else if (!todos && i < 0) { const [lat, lng] = centroBarrio(b); planBarrios.push({ barrio: b.barrio, municipio: b.municipio, lat, lng, comuna: b.comuna }); } });
    planGeometria = null; planDistancia = planDuracion = null; capaRecorrido.clearLayers();
    refrescarEstiloBarrios();
}

function filtrarBuscadorBarrios() {
    const q = normNombre((document.getElementById('planBuscar') || {}).value), c = document.getElementById('planSugerencias');
    if (!c) return;
    if (!q) { c.innerHTML = ''; return; }
    const r = barriosGeo.filter(b => enPlan(b) < 0 && normNombre(b.barrio).includes(q)).slice(0, 8);
    c.innerHTML = r.length ? r.map(b => `<button type="button" data-ruta="add" data-k="${escaparHTML(normNombre(b.barrio))}">+ ${escaparHTML(b.barrio)}${b.comuna ? ' <small>(C' + b.comuna + ')</small>' : ''}</button>`).join('') : '<span style="color:#888; font-size:12px;">Sin coincidencias</span>';
}

function pintarPlanLista() {
    const ol = document.getElementById('planLista'), res = document.getElementById('planResumen');
    if (!ol) return;
    const col = document.getElementById('planColor').value;
    ol.innerHTML = planBarrios.length ? planBarrios.map((p, i) => `<li>
        <span class="rt-num" style="background:${col};">${i + 1}</span>
        <span style="flex:1;">${escaparHTML(p.barrio)}${p.comuna ? ' <small style="color:#94a3b8;">C' + p.comuna + '</small>' : ''}</span>
        <button type="button" data-plan="sube" data-i="${i}">↑</button><button type="button" data-plan="baja" data-i="${i}">↓</button><button type="button" data-plan="quita" data-i="${i}" class="rt-x">✕</button></li>`).join('')
        : '<li class="rt-vacio">Toca barrios en el mapa para agregarlos.</li>';
    res.textContent = planDistancia != null ? `🛣️ ${(planDistancia / 1000).toFixed(1)} km · ⏱️ ${Math.round(planDuracion / 60)} min conduciendo (sin paradas)` : (planBarrios.length ? `${planBarrios.length} barrio(s) en la ruta` : '');
}

document.addEventListener('click', e => {
    const bp = e.target.closest('[data-plan]');
    if (bp) {
        const i = Number(bp.dataset.i), a = bp.dataset.plan;
        if (a === 'sube' && i > 0) [planBarrios[i - 1], planBarrios[i]] = [planBarrios[i], planBarrios[i - 1]];
        else if (a === 'baja' && i < planBarrios.length - 1) [planBarrios[i + 1], planBarrios[i]] = [planBarrios[i], planBarrios[i + 1]];
        else if (a === 'quita') planBarrios.splice(i, 1);
        planGeometria = null; planDistancia = planDuracion = null; if (capaRecorrido) capaRecorrido.clearLayers();
        refrescarEstiloBarrios();
        return;
    }
    const br = e.target.closest('[data-ruta]');
    if (!br) return;
    const a = br.dataset.ruta, id = br.dataset.id;
    if (a === 'comuna') alternarComuna(br.dataset.n);
    else if (a === 'add') { const b = barriosGeo.find(x => normNombre(x.barrio) === br.dataset.k); if (b) { alternarBarrioPlan(b); document.getElementById('planBuscar').value = ''; filtrarBuscadorBarrios(); } }
    else if (a === 'ver') verPlanGuardado(id);
    else if (a === 'editar') editarPlan(id);
    else if (a === 'borrar') borrarPlanGuardado(id);
    else if (a === 'pausa') alternarActivoPlan(id);
    else if (a === 'estado') cambiarEstadoPlan(id, br.dataset.est);
    else if (a === 'novedad') registrarNovedad(id);
});

function limpiarPlanRuta() {
    planBarrios = []; planGeometria = null; planDistancia = planDuracion = null; planEditandoId = null;
    if (capaRecorrido) capaRecorrido.clearLayers();
    ['planNombre', 'planHora', 'planBuscar'].forEach(i => { const e = document.getElementById(i); if (e) e.value = ''; });
    document.getElementById('planServicio').value = 'Recolección de residuos ordinarios';
    if (document.getElementById('planDisposicion')) document.getElementById('planDisposicion').value = '';
    if (document.getElementById('planPlaca')) document.getElementById('planPlaca').value = '';
    document.getElementById('planTipo').value = 'recoleccion';
    marcarDiasRuta('');
    document.getElementById('rtTitulo').textContent = '🗺️ Crear ruta desde el mapa';
    document.getElementById('btnGuardarPlan').textContent = '💾 Guardar ruta';
    refrescarEstiloBarrios();
}

// Orden más corto por calles reales (OSRM). El primer barrio elegido es el punto de salida.
async function calcularRecorrido(optimizar) {
    if (planBarrios.length < 2) { infoMapaRuta('Selecciona al menos 2 barrios.', true); return false; }
    const coords = planBarrios.map(p => `${p.lng},${p.lat}`).join(';');
    const url = optimizar
        ? `https://router.project-osrm.org/trip/v1/driving/${coords}?roundtrip=false&source=first&destination=any&overview=full&geometries=geojson`
        : `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`;
    infoMapaRuta('Calculando recorrido por las calles...');
    try {
        const r = await fetch(url);
        const d = await r.json();
        if (d.code !== 'Ok') throw new Error(d.message || d.code);
        const t = optimizar ? d.trips[0] : d.routes[0];
        if (optimizar) {
            const orden = planBarrios.map((p, i) => ({ p, pos: d.waypoints[i].waypoint_index })).sort((a, b) => a.pos - b.pos);
            planBarrios = orden.map(o => o.p);
        }
        planGeometria = t.geometry; planDistancia = t.distance; planDuracion = t.duration;
        dibujarRecorrido(); refrescarEstiloBarrios();
        infoMapaRuta(optimizar ? 'Orden optimizado: sale del primer barrio que elegiste.' : 'Recorrido calculado.');
        return true;
    } catch (err) { infoMapaRuta('No se pudo calcular el recorrido por calles: ' + err.message, true); return false; }
}

function dibujarRecorrido() {
    capaRecorrido.clearLayers();
    if (!planGeometria) return;
    const c = document.getElementById('planColor').value || '#2563eb';
    L.geoJSON(planGeometria, { style: { color: c, weight: 5, opacity: 0.85 } }).addTo(capaRecorrido);
    planBarrios.forEach((p, i) => L.marker([p.lat, p.lng], { icon: L.divIcon({ className: '', iconSize: [26, 26],
        html: `<div style="background:${c}; color:#fff; width:26px; height:26px; border-radius:50%; border:2px solid #fff; display:grid; place-items:center; font-weight:800; font-size:12px; box-shadow:0 1px 4px rgba(0,0,0,.4);">${i + 1}</div>` }) })
        .bindTooltip(p.barrio).addTo(capaRecorrido));
    try { mapaRutas.fitBounds(capaRecorrido.getBounds(), { padding: [30, 30] }); } catch (e) {}
}

/* ---------- Barrios del mapa ----------
   Los barrios vienen de OpenStreetMap (los mismos nombres que se ven en el mapa). Los límites de las
   8 comunas y las veredas de Floridablanca también son de OpenStreetMap (data/floridablanca_comunas.json):
   se dibujan de fondo y sirven para saber a qué comuna pertenece cada barrio. Si falta un barrio,
   se agrega tocando el mapa o al importar el PDF de una empresa. */
let comunasFlorida = null, capaComunas = null;
async function cargarComunasFloridablanca() {
    if (comunasFlorida) return comunasFlorida;
    try {
        const r = await fetch('data/floridablanca_comunas.json?v=1');
        comunasFlorida = r.ok ? (await r.json()).features.filter(f => f.properties.tipo === 'comuna')
            .map(f => ({ ...f, properties: { ...f.properties, comuna: f.properties.numero, comuna_nombre: f.properties.nombre } })) : [];
    } catch (e) { comunasFlorida = []; }
    return comunasFlorida;
}
async function dibujarComunasMapa(mun) {
    if (!capaComunas) capaComunas = L.featureGroup().addTo(mapaRutas);
    capaComunas.clearLayers();
    if (mun !== 'Floridablanca') return;
    (await cargarComunasFloridablanca()).forEach(f => L.geoJSON(f, { interactive: false,
        style: { color: COLORES_COMUNA[f.properties.comuna] || '#64748b', weight: 2, dashArray: '5 4', fillColor: COLORES_COMUNA[f.properties.comuna] || '#94a3b8', fillOpacity: 0.06 } }).addTo(capaComunas));
    capaComunas.bringToBack();
}

function puntoEnPoligono(lng, lat, anillo) {
    let dentro = false;
    for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
        const [xi, yi] = anillo[i], [xj, yj] = anillo[j];
        if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) dentro = !dentro;
    }
    return dentro;
}

// Comuna de un punto de Floridablanca según el plano de Planeación (el sector más cercano si cae en un borde)
async function comunaDePunto(municipio, lat, lng) {
    if (municipio !== 'Floridablanca' || lat == null || lng == null) return { comuna: null, comuna_nombre: null };
    const secs = await cargarComunasFloridablanca();
    let mejor = null, dMin = Infinity;
    for (const f of secs) {
        const g = f.geometry || {}, polis = g.type === 'MultiPolygon' ? g.coordinates : (g.type === 'Polygon' ? [g.coordinates] : []);
        if (polis.some(p => puntoEnPoligono(lng, lat, p[0]))) { mejor = f; dMin = 0; break; }
        const c = L.geoJSON(f).getBounds().getCenter(), d = Math.hypot(c.lat - lat, c.lng - lng);
        if (d < dMin) { dMin = d; mejor = f; }
    }
    if (!mejor || dMin > 0.02) return { comuna: null, comuna_nombre: null };   // ~2 km: fuera del casco urbano
    return { comuna: mejor.properties.comuna, comuna_nombre: mejor.properties.comuna_nombre };
}

async function descargarLimitesOSM() {
    const mun = document.getElementById('mapaRutaMun').value;
    if (!window.osmtogeojson) { infoMapaRuta('No se pudo cargar el conversor de mapas (osmtogeojson).', true); return; }
    infoMapaRuta(`Descargando barrios de ${mun} desde OpenStreetMap (puede tardar hasta un minuto)...`);
    const q = `[out:json][timeout:90];rel["name"="${mun}"]["boundary"="administrative"](6.6,-73.6,7.6,-72.7);map_to_area->.m;
(relation(area.m)["boundary"="administrative"]["admin_level"~"^(9|10)$"];relation(area.m)["place"~"^(suburb|neighbourhood|quarter)$"];way(area.m)["place"~"^(suburb|neighbourhood|quarter)$"];node(area.m)["place"~"^(suburb|neighbourhood|quarter|hamlet)$"];);out geom;`;
    try {
        const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q) });
        if (!r.ok) throw new Error('Overpass respondió ' + r.status);
        const fc = window.osmtogeojson(await r.json());
        // Primero los polígonos: si un barrio está como área y como punto, se queda el área
        fc.features.sort((a, b) => (/Polygon/.test(b.geometry?.type || '') ? 1 : 0) - (/Polygon/.test(a.geometry?.type || '') ? 1 : 0));
        const vistos = new Set(), filas = [];
        for (const f of fc.features) {
            const nombre = f.properties && (f.properties.name || (f.properties.tags && f.properties.tags.name));
            if (!nombre || !f.geometry || !/Polygon|Point/.test(f.geometry.type) || /^(Comuna|Perímetro)/i.test(nombre)) continue;
            const k = normNombre(nombre);
            if (vistos.has(k)) continue;
            vistos.add(k);
            const c = L.geoJSON(f).getBounds().getCenter();
            const com = await comunaDePunto(mun, c.lat, c.lng);
            filas.push({ municipio: mun, barrio: nombre, osm_id: String(f.id || ''), geojson: f, centro_lat: c.lat, centro_lng: c.lng,
                comuna: com.comuna, comuna_nombre: com.comuna_nombre, fuente: 'OpenStreetMap', oculto: false });
        }
        if (!filas.length) { infoMapaRuta(`OpenStreetMap no tiene barrios para ${mun}. Agrégalos con "➕ Agregar barrio".`, true); return; }
        const { error } = await supabaseClient.from('barrios_geo').upsert(filas, { onConflict: 'municipio,barrio' });
        if (error) throw error;
        // El plano de Planeación (sectores con nombres que no corresponden) queda oculto; no se borra porque puede tener propuestas asociadas
        if (mun === 'Floridablanca') {
            const nombres = new Set(filas.map(f => normNombre(f.barrio)));
            const { data: viejos } = await supabaseClient.from('barrios_geo').select('id,barrio').eq('municipio', mun).or('fuente.ilike.Secretar%,fuente.ilike.Alcald%');
            const ocultar = (viejos || []).filter(v => !nombres.has(normNombre(v.barrio))).map(v => v.id);
            if (ocultar.length) await supabaseClient.from('barrios_geo').update({ oculto: true }).in('id', ocultar);
        }
        await cargarBarriosMapa();
        infoMapaRuta(`✅ ${filas.length} barrios de ${mun} cargados desde OpenStreetMap. Si falta alguno, usa "➕ Agregar barrio".`);
    } catch (err) { infoMapaRuta('No se pudieron descargar los barrios: ' + err.message, true); }
}

// Agregar a mano un barrio que no está en el mapa: se escribe el nombre y se toca el punto donde queda
function agregarBarrioManual() {
    const mun = document.getElementById('mapaRutaMun').value;
    const nombre = (prompt(`Nombre del barrio que falta en ${mun} (como lo conoce la gente):`) || '').trim();
    if (!nombre) return;
    if (barriosGeo.some(b => normNombre(b.barrio) === normNombre(nombre))) { infoMapaRuta(`"${nombre}" ya está en el mapa.`, true); return; }
    infoMapaRuta(`📍 Ahora toca en el mapa el centro del barrio "${nombre}".`);
    document.getElementById('mapaRutas').style.cursor = 'crosshair';
    mapaRutas.once('click', async (e) => {
        document.getElementById('mapaRutas').style.cursor = '';
        const { lat, lng } = e.latlng;
        const com = await comunaDePunto(mun, lat, lng);
        const fila = { municipio: mun, barrio: nombre, osm_id: null, centro_lat: lat, centro_lng: lng, comuna: com.comuna, comuna_nombre: com.comuna_nombre,
            fuente: 'Agregado manualmente', oculto: false,
            geojson: { type: 'Feature', properties: { name: nombre }, geometry: { type: 'Point', coordinates: [lng, lat] } } };
        const { error } = await supabaseClient.from('barrios_geo').upsert([fila], { onConflict: 'municipio,barrio' });
        if (error) { infoMapaRuta('No se pudo agregar: ' + error.message, true); return; }
        await cargarBarriosMapa();
        infoMapaRuta(`✅ Barrio "${nombre}" agregado${com.comuna ? ` (comuna ${com.comuna})` : ''}.`);
    });
}

// Clic derecho sobre un barrio: se oculta (no se borra, por si tiene rutas o propuestas asociadas)
async function ocultarBarrioMapa(b) {
    if (!confirm(`¿Ocultar "${b.barrio}"? Dejará de aparecer en el mapa y en la lista de barrios de la app.`)) return;
    const { error } = await supabaseClient.from('barrios_geo').update({ oculto: true }).eq('id', b.id);
    if (error) { infoMapaRuta('No se pudo ocultar: ' + error.message, true); return; }
    await cargarBarriosMapa();
}

async function guardarPlanRuta() {
    const nombre = document.getElementById('planNombre').value.trim();
    const dias = diasSeleccionadosRuta(), hora = document.getElementById('planHora').value;
    if (!planBarrios.length) { infoMapaRuta('Toca al menos un barrio en el mapa.', true); return; }
    if (!nombre) { infoMapaRuta('Escribe un nombre para la ruta.', true); document.getElementById('planNombre').focus(); return; }
    if (!dias) { infoMapaRuta('Marca al menos un día de paso.', true); return; }
    if (!hora) { infoMapaRuta('Indica la hora de inicio.', true); document.getElementById('planHora').focus(); return; }
    if (planBarrios.length > 1 && !planGeometria) await calcularRecorrido(false);
    const anterior = planEditandoId ? planesGuardados.find(x => String(x.id) === String(planEditandoId)) : null;
    const fila = {
        nombre, municipio: document.getElementById('mapaRutaMun').value, color: document.getElementById('planColor').value,
        barrios: planBarrios, geometria: planGeometria, distancia_m: planDistancia, duracion_s: planDuracion,
        dias, hora, tipo_servicio: document.getElementById('planServicio').value.trim() || 'Recolección de residuos ordinarios', updated_at: new Date().toISOString(),
        servicio: document.getElementById('planTipo').value || 'recoleccion',
        disposicion_final: (document.getElementById('planDisposicion') || {}).value ? document.getElementById('planDisposicion').value.trim() : null,
        vehiculo_placa: (document.getElementById('planPlaca') || {}).value ? document.getElementById('planPlaca').value.trim().toUpperCase() : null
    };
    const emp = document.getElementById('planEmpresa');
    if (emp && emp.value) fila.organizacion_id = emp.value;
    const t = supabaseClient.from('rutas_planes');
    const { data, error } = planEditandoId ? await t.update(fila).eq('id', planEditandoId).select() : await t.insert([{ ...fila, activo: true, estado_hoy: 'programada', fecha_estado: hoyLocal(), creado_por: emailActual }]).select();
    if (error || !data || !data[0]) { infoMapaRuta('No se pudo guardar: ' + ((error && error.message) || 'sin respuesta') + ' (¿ejecutaste el SQL 28?)', true); return; }
    const sync = await supabaseClient.rpc('rutas_sincronizar_plan', { p_plan: data[0].id });
    if (sync.error) { infoMapaRuta('Ruta guardada, pero no se pudo sincronizar con la app ciudadana: ' + sync.error.message, true); }
    else infoMapaRuta(planEditandoId ? 'Cambios guardados.' : '✅ Ruta guardada como Programada. Pasará a "En curso" sola a la hora indicada.');
    // El horario nuevo (o cambiado) le llega a los vecinos de cada barrio desde la base de datos (aviso "ruta_nueva")
    limpiarPlanRuta();
    await cargarPlanesGuardados(); cargarRutas();
}

async function cargarPlanesGuardados() {
    const [p, n] = await Promise.all([
        supabaseClient.from('rutas_planes').select('*').order('created_at', { ascending: false }).limit(100),
        supabaseClient.from('rutas_novedades').select('*').eq('fecha', hoyLocal()).order('created_at', { ascending: false }).limit(300)
    ]);
    planesGuardados = p.data || [];
    novedadesHoy = {};
    (n.data || []).forEach(x => { (novedadesHoy[x.plan_id] = novedadesHoy[x.plan_id] || []).push(x); });
    if (p.error) { const c = document.getElementById('planesGuardados'); if (c) c.innerHTML = `<span style="color:#b71c1c;">Error: ${escaparHTML(p.error.message)} (¿ejecutaste el SQL 28?)</span>`; return; }
    pintarPlanesGuardados(); pintarRutasHoy(); refrescarEstiloBarrios();
}

const horaCorta = iso => new Date(iso).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bogota' });

function pintarRutasHoy() {
    const c = document.getElementById('rutasHoy'), f = document.getElementById('rutasHoyFecha');
    if (!c) return;
    f.textContent = '· ' + diaHoyNombre() + ' ' + hoyLocal();
    const hoy = planesGuardados.filter(p => p.activo !== false && planPasaHoy(p)).sort((a, b) => String(a.hora).localeCompare(String(b.hora)));
    if (!hoy.length) { c.innerHTML = '<div class="rt-vacio">No hay rutas programadas para hoy.</div>'; return; }
    c.innerHTML = hoy.map(p => {
        const est = p.estado_hoy || 'programada', id = p.id;
        const btn = (e, t, cls) => `<button type="button" class="rt-btn ${cls || ''}" data-ruta="estado" data-id="${id}" data-est="${e}">${t}</button>`;
        const acciones = est === 'programada' ? btn('en_curso', '▶ Iniciar ahora', 'rt-ok') + btn('suspendida', '⏸ Suspender hoy')
            : est === 'en_curso' ? btn('completada', '✅ Finalizar', 'rt-ok') + btn('incumplida', '❌ No se cumplió', 'rt-mal') + btn('suspendida', '⏸ Suspender')
            : btn('en_curso', '↩ Reabrir como En curso');
        const nov = (novedadesHoy[id] || []).slice(0, 3).map(x => `<li><b>${horaCorta(x.created_at)}</b> ${escaparHTML(TIPOS_NOVEDAD[x.tipo] || TIPOS_VER[x.tipo] || x.tipo)}${x.detalle ? ' — ' + escaparHTML(x.detalle) : ''}</li>`).join('');
        return `<div class="rt-card rt-borde-${est}">
            <div class="rt-card-top"><span class="rt-barrita" style="background:${escaparHTML(p.color || '#2563eb')}"></span><div style="flex:1;"><strong>${escaparHTML(p.nombre)}</strong><br><small>🕒 ${escaparHTML(p.hora || '--:--')} · ${(p.barrios || []).length} barrio(s)</small></div>${chipEstado(est)}</div>
            <div class="rt-barrios">${(p.barrios || []).map(b => escaparHTML(b.barrio)).join(' → ')}</div>
            ${nov ? `<ul class="rt-nov">${nov}</ul>` : ''}
            <div class="rt-acciones">${acciones}</div>
            <details class="rt-det"><summary>➕ Registrar novedad</summary>
                <div class="rt-novform"><select id="nvTipo_${id}">${Object.entries(TIPOS_NOVEDAD).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
                <input type="text" id="nvTxt_${id}" placeholder="¿Qué pasó? (opcional)"><button type="button" class="rt-btn" data-ruta="novedad" data-id="${id}">Registrar</button></div></details>
        </div>`;
    }).join('');
}

function pintarPlanesGuardados() {
    const c = document.getElementById('planesGuardados');
    if (!c) return;
    c.innerHTML = planesGuardados.length ? planesGuardados.map(p => {
        const pasaHoy = planPasaHoy(p) && p.activo !== false;
        const chip = p.activo === false ? chipEstado('suspendida').replace('Suspendida', 'Pausada') : (pasaHoy ? chipEstado(p.estado_hoy || 'programada') : '<span class="rt-chip rt-programada">🕒 Programada</span>');
        return `<div class="rt-card">
            <div class="rt-card-top"><span class="rt-barrita" style="background:${escaparHTML(p.color || '#2563eb')}"></span><div style="flex:1;"><strong>${p.servicio === 'barrido' ? '🧹 ' : ''}${escaparHTML(p.nombre)}</strong><br><small>${escaparHTML(p.dias || 'Sin días')} · 🕒 ${escaparHTML(p.hora || '--:--')}${p.hora_fin ? '–' + escaparHTML(p.hora_fin) : ''}${p.organizacion_id ? ' · ' + escaparHTML(rutasEmpresa.nombreEmpresa(p.organizacion_id)) : ''}</small></div>${chip}</div>
            <div class="rt-barrios">${(p.barrios || []).length} barrio(s)${(p.tramos || []).length ? ' · ' + p.tramos.length + ' tramo(s)' : ''}${p.distancia_m ? ' · ' + (p.distancia_m / 1000).toFixed(1) + ' km' : ''} · ${escaparHTML(p.municipio || '')}</div>${p.disposicion_final || p.vehiculo_placa ? `<div class="rt-barrios">${p.disposicion_final ? '♻️ Disposición final: ' + escaparHTML(p.disposicion_final) : ''}${p.vehiculo_placa ? ' · 🚛 ' + escaparHTML(p.vehiculo_placa) : ''}</div>` : ''}
            <div class="rt-acciones"><button type="button" class="rt-btn" data-ruta="ver" data-id="${p.id}">👁 Ver en mapa</button><button type="button" class="rt-btn" data-ruta="editar" data-id="${p.id}">✏️ Editar</button>
            <button type="button" class="rt-btn" data-ruta="pausa" data-id="${p.id}">${p.activo === false ? '▶ Reanudar' : '⏸ Pausar'}</button><button type="button" class="rt-btn rt-mal" data-ruta="borrar" data-id="${p.id}">🗑️</button></div></div>`;
    }).join('') : '<div class="rt-vacio">Todavía no hay rutas. Crea la primera desde el mapa.</div>';
}

function cargarPlanEnFormulario(p) {
    const sel = document.getElementById('mapaRutaMun');
    if (p.municipio && sel.value !== p.municipio) { sel.value = p.municipio; cargarBarriosMapa(); }
    planBarrios = (p.barrios || []).map(b => ({ ...b })); planGeometria = p.geometria; planDistancia = p.distancia_m; planDuracion = p.duracion_s;
    document.getElementById('planNombre').value = p.nombre || '';
    document.getElementById('planColor').value = p.color || '#2563eb';
    document.getElementById('planHora').value = p.hora || '';
    document.getElementById('planServicio').value = p.tipo_servicio || 'Recolección de residuos ordinarios';
    if (document.getElementById('planDisposicion')) document.getElementById('planDisposicion').value = p.disposicion_final || '';
    if (document.getElementById('planPlaca')) document.getElementById('planPlaca').value = p.vehiculo_placa || '';
    document.getElementById('planTipo').value = p.servicio || 'recoleccion';
    const emp = document.getElementById('planEmpresa'); if (emp && emp.tagName === 'SELECT') emp.value = p.organizacion_id || '';
    marcarDiasRuta(p.dias);
    dibujarRecorrido(); refrescarEstiloBarrios();
}

function verPlanGuardado(id) {
    const p = planesGuardados.find(x => String(x.id) === String(id));
    if (!p) return;
    planEditandoId = null; cargarPlanEnFormulario(p);
    document.getElementById('cardMapaRutas').scrollIntoView({ behavior: 'smooth' });
    infoMapaRuta('Vista de la ruta. Usa "Editar" para modificarla.');
}

function editarPlan(id) {
    const p = planesGuardados.find(x => String(x.id) === String(id));
    if (!p) { infoMapaRuta('Esa ruta ya no existe.', true); return; }
    planEditandoId = p.id; cargarPlanEnFormulario(p);
    document.getElementById('rtTitulo').textContent = '✏️ Editando: ' + p.nombre;
    document.getElementById('btnGuardarPlan').textContent = '💾 Guardar cambios';
    document.getElementById('cardMapaRutas').scrollIntoView({ behavior: 'smooth' });
}

async function borrarPlanGuardado(id) {
    if (!confirm('¿Eliminar esta ruta? También se quitará de la app de los ciudadanos.')) return;
    await supabaseClient.from('rutas_recoleccion').delete().eq('plan_id', id);
    const { error } = await supabaseClient.from('rutas_planes').delete().eq('id', id);
    if (error) { infoMapaRuta('No se pudo eliminar: ' + error.message, true); return; }
    if (String(planEditandoId) === String(id)) limpiarPlanRuta();
    await cargarPlanesGuardados(); cargarRutas();
}

async function alternarActivoPlan(id) {
    const p = planesGuardados.find(x => String(x.id) === String(id));
    if (!p) return;
    const { error } = await supabaseClient.from('rutas_planes').update({ activo: p.activo === false, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) { alert('No se pudo cambiar: ' + error.message); return; }
    await supabaseClient.rpc('rutas_sincronizar_plan', { p_plan: Number(id) });
    await cargarPlanesGuardados(); cargarRutas();
}

async function cambiarEstadoPlan(id, estado) {
    const p = planesGuardados.find(x => String(x.id) === String(id));
    if (!p) return;
    let detalle = null;
    if (['incumplida', 'suspendida'].includes(estado)) {
        detalle = prompt(estado === 'incumplida' ? '¿Por qué no se cumplió la ruta?' : '¿Por qué se suspende la ruta hoy?');
        if (detalle === null) return;
        detalle = detalle.trim() || (estado === 'incumplida' ? 'No se cumplió' : 'Suspendida');
    } else if (estado === 'completada') detalle = 'Ruta finalizada';
    else if (estado === 'en_curso') detalle = p.estado_hoy === 'programada' ? 'Iniciada manualmente' : 'Reabierta';
    const { error } = await supabaseClient.rpc('rutas_cambiar_estado', { p_plan: Number(id), p_estado: estado, p_tipo: estado === 'en_curso' ? 'inicio' : estado === 'completada' ? 'finalizada' : estado, p_detalle: detalle, p_autor: emailActual, p_origen: 'ecostan' });
    if (error) { alert('No se pudo cambiar el estado: ' + error.message); return; }
    if (['incumplida', 'suspendida'].includes(estado)) {
        for (const b of (p.barrios || [])) await notificarCambioRuta({ dia_semana: p.dias, hora_estimada: p.hora, estado_recorrido: p.estado_hoy },
            { barrio: b.barrio, municipio: b.municipio, dia_semana: p.dias, hora_estimada: p.hora, estado_recorrido: estado });
    }
    await cargarPlanesGuardados(); cargarRutas();
}

async function registrarNovedad(id) {
    const tipo = document.getElementById('nvTipo_' + id).value, txt = document.getElementById('nvTxt_' + id).value.trim();
    const { error } = await supabaseClient.rpc('rutas_cambiar_estado', { p_plan: Number(id), p_estado: null, p_tipo: tipo, p_detalle: txt || (TIPOS_NOVEDAD[tipo] || tipo), p_autor: emailActual, p_origen: 'ecostan' });
    if (error) { alert('No se pudo registrar: ' + error.message); return; }
    await cargarPlanesGuardados();
}

/* Refresco: tiempo real + respaldo cada minuto mientras se ve el módulo */
setInterval(() => { const s = document.getElementById('selectBandeja'); if (s && s.value === 'gestion_rutas' && !document.hidden) cargarPlanesGuardados(); }, 60000);

/* ============================================================
   OPERACIÓN DE RECICLADORES (datos de CicloGo mediante el puente seguro)
   El navegador nunca habla con CicloGo: llama a la función puente-ciclogo de EcoSTAN,
   que valida tu permiso y consulta a CicloGo con un secreto guardado en el servidor.
   ============================================================ */
let opCache = { recicladores: null, pesajes: null, empresas: null, solicitudes: [] };
const puedeOperarCiclo = () => esSuperadmin || ['aseo', 'recicladores'].includes(dependenciaUsuario);
const kgFmt = n => (Number(n) || 0).toLocaleString('es-CO', { maximumFractionDigits: 1 });
let MATERIALES_OP = ['PET', 'Cartón', 'Papel', 'Vidrio', 'Chatarra / Metal', 'Plástico (otros)', 'Textil', 'Aparatos y cables'];

// Limita lo que viene de CicloGo a la organización del usuario (y a las empresas de su territorio)
async function alcanceCiclo(accion, datos) {
    const al = alcanceActual;
    if (!al || !al.limitado) return datos;
    const ids = new Set((al.recicladores || []).map(String)), emp = new Set((al.empresas_ciclogo || []).map(String));
    const recOk = r => ids.has(String(r.id)) || emp.has(String(r.empresa_id));
    // Las ECA y básculas aliadas pesan el material de cualquier reciclador verificado
    const esBascula = /^eca/.test(String(al.organizacion && al.organizacion.tipo || ''));
    if (esBascula && accion === 'recicladores') return Array.isArray(datos) ? datos.filter(r => r.verificado || recOk(r)) : datos;
    if (esBascula && accion === 'solicitudes_pesables') return datos;
    if (accion === 'recicladores') return Array.isArray(datos) ? datos.filter(recOk) : datos;
    if (accion === 'empresas') return Array.isArray(datos) ? datos.filter(e => emp.has(String(e.id))) : datos;
    if (accion === 'pesajes' || accion === 'solicitudes_pesables') return Array.isArray(datos) ? datos.filter(p => ids.has(String(p.reciclador_id)) || emp.has(String(p.empresa_id))) : datos;
    if (accion === 'resumen') {
        const [r, p] = await Promise.all([puenteCiclo('recicladores'), puenteCiclo('pesajes')]);
        const lr = r || [], lp = (p || []).filter(x => Date.now() - new Date(x.created_at) <= 30 * 86400000);
        return { ...datos, recicladores: lr.length, en_linea: lr.filter(x => x.en_linea).length, sin_verificar: lr.filter(x => !x.verificado).length, kg_30d: lp.reduce((a, x) => a + Number(x.peso_kg || 0), 0) };
    }
    return datos;
}

async function puenteCiclo(accion, extra) {
    try {
        const { data, error } = await supabaseClient.functions.invoke('puente-ciclogo', { body: { accion, ...(extra || {}) } });
        if (error) {
            let msg = error.message;
            try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) {}
            throw new Error(msg);
        }
        if (data && data.error) throw new Error(data.error);
        return data ? await alcanceCiclo(accion, data.data) : null;
    } catch (err) {
        console.warn('[Puente CicloGo]', accion, err.message);
        puenteCiclo.ultimoError = err.message;
        return null;
    }
}

function avisoPuente(c) {
    c.innerHTML = `<div class="card" style="padding:18px;"><h4>No se pudo leer CicloGo</h4>
        <p style="font-size:13px; color:#b71c1c; margin:8px 0;">${escaparHTML(puenteCiclo.ultimoError || 'Sin respuesta')}</p>
        <p style="font-size:12px; color:#666;">Revisa que estén desplegadas las funciones <b>puente-ciclogo</b> (EcoSTAN) y <b>puente-lectura</b> (CicloGo) y los secrets <b>PUENTE_SECRET</b> y <b>CICLOGO_PUENTE_URL</b>.</p></div>`;
}

async function cargarOperacion(tabla) {
    const c = document.getElementById('operacionContenido');
    c.innerHTML = '<p style="padding:20px; color:#666;">Consultando CicloGo...</p>';
    if (tabla === 'operacion_recicladores') {
        const [rr, ee] = await Promise.all([puenteCiclo('recicladores'), puenteCiclo('empresas')]);
        if (!rr) return avisoPuente(c);
        opCache.recicladores = rr; opCache.empresas = ee || [];
        return pintarRecicladores();
    }
    if (tabla === 'operacion_pesajes') {
        await cargarMaterialesPolitica();
        const [p, r, s] = await Promise.all([puenteCiclo('pesajes'), puenteCiclo('recicladores'), puedeOperarCiclo() ? puenteCiclo('solicitudes_pesables') : Promise.resolve([])]);
        if (!p) return avisoPuente(c);
        opCache.pesajes = p; opCache.recicladores = r || []; opCache.solicitudes = s || [];
        await cargarTiquetesYEvidencias();
        return pintarPesajes();
    }
    if (tabla === 'operacion_puntos') return cargarPuntosEntrega();
    if (tabla === 'operacion_interesados') return cargarInteresados();
    if (tabla === 'operacion_politica') return cargarPoliticaEco();
    if (tabla === 'operacion_ecas') {
        const [e, p, r] = await Promise.all([puenteCiclo('empresas'), puenteCiclo('pesajes'), puenteCiclo('recicladores')]);
        if (!e) return avisoPuente(c);
        opCache.empresas = e; opCache.pesajes = p || []; opCache.recicladores = r || [];
        return pintarEcas();
    }
}

function pintarRecicladores() {
    const c = document.getElementById('operacionContenido');
    const q = normTxt(document.getElementById('opBuscar') ? document.getElementById('opBuscar').value : '');
    const est = document.getElementById('opEstado') ? document.getElementById('opEstado').value : 'todos';
    const todos = opCache.recicladores || [];
    let lista = todos.filter(r => (!q || normTxt([r.nombre_completo, r.cedula, r.telefono].join(' ')).includes(q))
        && (est === 'todos' || (est === 'en_linea' && r.en_linea) || (est === 'off' && !r.en_linea) || (est === 'sin_verificar' && !r.verificado)));
    const tarj = (t, v, n) => `<div class="kpi-card"><h4>${t}</h4><div class="kpi-valor">${v}</div><small>${n}</small></div>`;
    c.innerHTML = `
      <div class="cards-grid" style="margin-bottom:16px;">
        ${tarj('Recicladores registrados', todos.length, 'En la red CicloGo')}
        ${tarj('En línea ahora', todos.filter(r => r.en_linea).length, 'Disponibles en campo')}
        ${tarj('Sin verificar', todos.filter(r => !r.verificado).length, 'Pendientes de validación')}
      </div>
      <div class="filters-card" style="margin-bottom:12px;">
        <div class="filter-group"><label>Buscar (nombre, cédula, teléfono)</label><input type="text" id="opBuscar" oninput="pintarRecicladores()" value="${escaparHTML(document.getElementById('opBuscar') ? document.getElementById('opBuscar').value : '')}"></div>
        <div class="filter-group"><label>Estado</label><select id="opEstado" onchange="pintarRecicladores()">
          <option value="todos">Todos</option><option value="en_linea">En línea</option><option value="off">Desconectados</option><option value="sin_verificar">Sin verificar</option></select></div>
      </div>
      <div class="table-container"><table><thead><tr><th>Reciclador</th><th>Cédula / Teléfono</th><th>Vehículo / Zona</th><th>RUPS</th><th>Asociación</th><th>Estado</th>${esSuperadmin ? '<th>Verificación</th>' : ''}${puedeOperarCiclo() ? '<th>Vinculación</th>' : ''}</tr></thead><tbody>
      ${lista.length ? lista.map(r => `<tr>
        <td><strong>${escaparHTML(r.nombre_completo)}</strong>${r.verificado ? ' ✅' : ''}</td>
        <td>${escaparHTML(r.cedula || '—')}<br><small>${escaparHTML(r.telefono || '')}</small></td>
        <td>${escaparHTML(r.vehiculo || '—')}<br><small>${escaparHTML(r.zona || '')}</small></td>
        <td>${escaparHTML(r.rups || 'SIN RUPS')}</td><td>${escaparHTML(r.asociacion || 'Ninguna')}</td>
        <td><span class="status-badge status-${r.en_linea ? 'resuelto' : 'pendiente'}">${r.en_linea ? 'EN LÍNEA' : 'OFF'}</span></td>
        ${esSuperadmin ? `<td><button class="btn-chat-admin" onclick="verificarReciclador('${escaparHTML(String(r.id))}', ${r.verificado ? 'false' : 'true'})">${r.verificado ? 'Quitar verificación' : '✅ Verificar'}</button></td>` : ''}
        ${puedeOperarCiclo() ? celdaVinculacion(r) : ''}
      </tr>`).join('') : `<tr><td colspan="8" style="text-align:center; padding:18px;">Sin recicladores con ese filtro.</td></tr>`}
      </tbody></table></div>`;
    const sel = document.getElementById('opEstado'); if (sel) sel.value = est;
}

async function verificarReciclador(id, valor) {
    if (!confirm(valor ? '¿Marcar a este reciclador como verificado?' : '¿Quitar la verificación a este reciclador?')) return;
    const ok = await puenteCiclo('verificar_reciclador', { id, verificado: valor });
    if (!ok) { alert('No se pudo actualizar: ' + (puenteCiclo.ultimoError || '')); return; }
    cargarOperacion('operacion_recicladores');
}

function celdaVinculacion(r) {
    const id = escaparHTML(String(r.id));
    if (r.empresa_id) return `<td><small>${escaparHTML(r.asociacion || '')}</small><br><button class="btn-logout" style="padding:4px 8px; font-size:12px;" onclick="desvincularReciclador('${id}')">Desvincular</button></td>`;
    const ops = (opCache.empresas || []).map(e => `<option value="${escaparHTML(String(e.id))}">${escaparHTML(e.nombre)}</option>`).join('');
    return `<td><select id="vinc-${id}" style="max-width:150px;">${ops}</select><br><button class="btn-chat-admin" style="margin-top:4px;" onclick="vincularReciclador('${id}')">➕ Vincular</button></td>`;
}

async function vincularReciclador(id) {
    const sel = document.getElementById('vinc-' + id);
    if (!sel || !sel.value) { alert('No hay empresas registradas para vincular.'); return; }
    if (!confirm('¿Vincular este reciclador a "' + sel.options[sel.selectedIndex].text + '"?')) return;
    const ok = await puenteCiclo('vincular_reciclador', { id, empresa_id: sel.value });
    if (!ok) { alert('No se pudo vincular: ' + (puenteCiclo.ultimoError || '')); return; }
    cargarOperacion('operacion_recicladores');
}

async function desvincularReciclador(id) {
    if (!confirm('¿Desvincular a este reciclador de su empresa?')) return;
    const ok = await puenteCiclo('desvincular_reciclador', { id });
    if (!ok) { alert('No se pudo desvincular: ' + (puenteCiclo.ultimoError || '')); return; }
    cargarOperacion('operacion_recicladores');
}

async function alternarPremiumEmpresa(id, activar) {
    if (!confirm(activar ? '¿Activar el plan Premium para esta empresa?' : '¿Desactivar el plan Premium de esta empresa?')) return;
    const ok = await puenteCiclo('toggle_premium', { id, activar });
    if (!ok) { alert('No se pudo cambiar el plan: ' + (puenteCiclo.ultimoError || '')); return; }
    cargarOperacion('operacion_ecas');
}

// ---- Registro de pesaje en báscula (acredita EcoPuntos a los ciudadanos) ----
function formularioPesaje() {
    const vinc = opCache.recicladores || [];
    return `<div class="card" style="padding:16px; margin-bottom:18px;">
      <h4 style="margin-bottom:10px;">⚖️ Registrar pesaje de entrada y acreditar EcoPuntos</h4>
      <div class="form-banner-grid">
        <div class="form-banner-group"><label>Reciclador *</label><select id="pesReciclador" onchange="pintarSolicitudesPesaje()"><option value="">Selecciona...</option>${vinc.map(r => `<option value="${escaparHTML(String(r.id))}">${escaparHTML(r.nombre_completo)} (CC ${escaparHTML(r.cedula || '—')})${r.verificado ? '' : ' · sin verificar'}</option>`).join('')}</select></div>
        <div class="form-banner-group"><label>Municipio de origen *</label><select id="pesMuni"><option>Bucaramanga</option><option>Floridablanca</option><option>Girón</option><option>Piedecuesta</option></select></div>
      </div>
      <label style="font-size:12px; font-weight:700; display:block; margin:10px 0 4px;">Materiales pesados en la báscula (agrega una fila por cada material)</label>
      <div id="pesFilas">${filaMaterialPesaje()}</div>
      <button type="button" class="btn-chat-admin" style="margin-top:6px;" onclick="agregarFilaPesaje()">➕ Agregar otro material</button>
      <label style="font-size:12px; font-weight:700; display:block; margin:12px 0 4px;">Recogidas con QR verificado de este reciclador (marca todas las casas de la ruta)</label>
      <div id="pesSolicitudes" style="border:1px solid #ddd; border-radius:8px; padding:8px; max-height:210px; overflow:auto; background:#fff;"><small style="color:#666;">Selecciona primero un reciclador...</small></div>
      <button class="btn-publicar-banner" id="btnRegistrarPesaje" style="margin-top:12px;" onclick="registrarPesaje()">✅ Guardar pesaje y acreditar EcoPuntos</button>
    </div>`;
}

function filaMaterialPesaje() {
    return `<div class="pes-fila" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-bottom:6px;">
        <select class="pes-mat" style="min-width:170px;">${MATERIALES_OP.map(m => `<option>${escaparHTML(m)}</option>`).join('')}</select>
        <input type="number" class="pes-kg" step="0.1" min="0.1" placeholder="kg" style="width:100px;">
        <select class="pes-cal"><option value="limpio_seco">Limpio y seco</option><option value="humedo">Húmedo</option><option value="contaminado">Contaminado</option></select>
        <button type="button" class="btn-logout" style="padding:4px 10px; font-size:12px;" onclick="this.closest('.pes-fila').remove()" title="Quitar fila">✕</button>
    </div>`;
}
function agregarFilaPesaje() { document.getElementById('pesFilas').insertAdjacentHTML('beforeend', filaMaterialPesaje()); }

function pintarSolicitudesPesaje() {
    const id = document.getElementById('pesReciclador').value, c = document.getElementById('pesSolicitudes');
    if (!id) { c.innerHTML = '<small style="color:#666;">Selecciona primero un reciclador...</small>'; return; }
    const propias = (opCache.solicitudes || []).filter(s => String(s.reciclador_id || '').trim() === String(id).trim());
    if (!propias.length) { c.innerHTML = '<small style="color:#666;">Este reciclador no tiene recogidas con QR verificado. Si no marcas ninguna, el pesaje se guarda sin EcoPuntos.</small>'; return; }
    c.innerHTML = propias.map(s => {
        const queda = s.plazo_pesaje_hasta ? (new Date(s.plazo_pesaje_hasta) - Date.now()) / 36e5 : null;
        const plazo = queda === null ? '' : (queda <= 0 ? ' · <b style="color:#b91c1c;">plazo vencido</b>' : ` · quedan ${Math.floor(queda)} h`);
        return `<label style="display:flex; gap:8px; align-items:center; padding:5px 2px; border-bottom:1px solid #eee; font-size:13px;">
            <input type="checkbox" class="pes-chk" value="${escaparHTML(String(s.id))}">
            <span style="flex:1;">${badgeEvidencia(s.id)}#${escaparHTML(String(s.codigo || s.id))} · ${escaparHTML(s.nombre_reporte || 'Ciudadano')} (${escaparHTML(s.tipo_residuo || '')}${s.cantidad_aproximada ? ' · declaró ' + escaparHTML(s.cantidad_aproximada) : ''})${plazo}</span>
            <input type="number" class="pes-rel" min="0.1" step="0.1" value="1" title="Peso relativo (kg estimados). Si no sabes, deja 1" style="width:64px;"></label>`;
    }).join('') + '<small style="color:#666; display:block; margin-top:6px;">Deja 1 en todas y el peso se reparte según lo que declaró cada casa. A ninguna casa se le asigna más de lo que declaró (con la tolerancia de la política); lo que sobra queda como material propio del reciclador, sin EcoPuntos para nadie.</small>';
}

async function registrarPesaje() {
    const rec = document.getElementById('pesReciclador').value;
    const filas = [...document.querySelectorAll('#pesFilas .pes-fila')].map(f => ({
        material: f.querySelector('.pes-mat').value, peso_kg: parseFloat(f.querySelector('.pes-kg').value), calidad: f.querySelector('.pes-cal').value
    })).filter(f => f.peso_kg > 0);
    if (!rec || !filas.length) { alert('Selecciona un reciclador y escribe el peso de al menos un material.'); return; }
    const marcadas = [...document.querySelectorAll('#pesSolicitudes .pes-chk:checked')];
    const solicitudes = marcadas.map(c => c.value);
    const pesos = marcadas.map(c => parseFloat(c.closest('label').querySelector('.pes-rel').value) || 1);
    const resumen = filas.map(f => `${f.material}: ${f.peso_kg} kg`).join('\n');
    if (!confirm(`¿Registrar este pesaje?\n\n${resumen}\n\nRecogidas: ${solicitudes.length || 'ninguna (sin EcoPuntos)'}`)) return;
    const btn = document.getElementById('btnRegistrarPesaje');
    btn.disabled = true; btn.textContent = 'Registrando y acreditando puntos...';
    let puntos = 0; const notas = [], errores = [];
    for (const f of filas) {   // un pesaje por material, todos sobre las mismas recogidas
        const r = await puenteCiclo('registrar_pesaje', { pesaje: { reciclador_id: rec, ...f, municipio: document.getElementById('pesMuni').value, solicitudes, pesos } });
        if (!r) { errores.push(`${f.material}: ${puenteCiclo.ultimoError || 'no se pudo registrar'}`); continue; }
        puntos += Number(r.puntos) || 0;
        if (r.mensaje) notas.push(`${f.material}: ${r.mensaje}`);
    }
    btn.disabled = false; btn.textContent = '✅ Guardar pesaje y acreditar EcoPuntos';
    alert((errores.length ? '⚠️ Algunos materiales no se registraron:\n' + errores.join('\n') + '\n\n' : '')
        + (puntos > 0 ? `¡Pesaje guardado! ${Number(puntos).toLocaleString()} EcoPuntos acreditados.` : 'Pesaje registrado.')
        + (notas.length ? '\n\n' + notas.join('\n') : ''));
    cargarOperacion('operacion_pesajes');
}

function pintarPesajes() {
    const c = document.getElementById('operacionContenido');
    const mapaRec = {}; (opCache.recicladores || []).forEach(r => { mapaRec[r.id] = r; });
    const d1 = document.getElementById('opDesde') ? document.getElementById('opDesde').value : '';
    const d2 = document.getElementById('opHasta') ? document.getElementById('opHasta').value : '';
    const lista = (opCache.pesajes || []).filter(p => (!d1 || (p.created_at || '').slice(0, 10) >= d1) && (!d2 || (p.created_at || '').slice(0, 10) <= d2));
    const total = lista.reduce((a, p) => a + Number(p.peso_kg || 0), 0);
    const porMat = {}; MATERIALES_OP.forEach(m => porMat[m] = 0);
    lista.forEach(p => { const k = MATERIALES_OP.find(m => normTxt(m) === normTxt(p.material)) || 'Plástico (otros)'; porMat[k] += Number(p.peso_kg || 0); });
    c.innerHTML = (puedeOperarCiclo() ? htmlTiquetesPendientes() + formularioPesaje() : '') + `
      <div class="filters-card" style="margin-bottom:12px;">
        <div class="filter-group"><label>Desde</label><input type="date" id="opDesde" value="${d1}" onchange="pintarPesajes()"></div>
        <div class="filter-group"><label>Hasta</label><input type="date" id="opHasta" value="${d2}" onchange="pintarPesajes()"></div>
        <button class="btn-excel" onclick="exportarPesajesCSV()">📊 Exportar CSV (SUI)</button>
      </div>
      <div class="cards-grid" style="margin-bottom:16px;">
        <div class="kpi-card"><h4>Pesajes</h4><div class="kpi-valor">${lista.length}</div><small>En el periodo</small></div>
        <div class="kpi-card"><h4>Kilogramos</h4><div class="kpi-valor">${kgFmt(total)}</div><small>${(total / 1000).toFixed(3)} toneladas (SUI)</small></div>
      </div>
      <div class="quick-grid" style="margin-bottom:18px;">${MATERIALES_OP.map(m => `<div class="quick-btn" style="cursor:default;"><strong>${escaparHTML(m)}</strong><br>${kgFmt(porMat[m])} kg <small style="color:#888;">(${total ? (porMat[m] / total * 100).toFixed(1) : '0.0'}%)</small></div>`).join('')}</div>
      <div class="table-container"><table><thead><tr><th>Fecha</th><th>Reciclador</th><th>Material</th><th>Peso (kg)</th><th>Calidad</th><th>Municipio</th></tr></thead><tbody>
      ${lista.slice(0, 300).map(p => `<tr><td>${new Date(p.created_at).toLocaleString()}</td><td>${escaparHTML((mapaRec[p.reciclador_id] || {}).nombre_completo || '—')}</td><td>${escaparHTML(p.material || '')}</td><td>${kgFmt(p.peso_kg)}</td><td>${escaparHTML(p.calidad || '')}</td><td>${escaparHTML(p.municipio || '')}</td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center; padding:18px;">Sin pesajes en el periodo.</td></tr>'}
      </tbody></table></div>${lista.length > 300 ? '<p style="font-size:12px; color:#666; margin-top:8px;">Se muestran los 300 más recientes; el CSV incluye todos.</p>' : ''}`;
}

function exportarPesajesCSV() {
    const mapaRec = {}; (opCache.recicladores || []).forEach(r => { mapaRec[r.id] = r; });
    const d1 = document.getElementById('opDesde').value, d2 = document.getElementById('opHasta').value;
    const filas = (opCache.pesajes || []).filter(p => (!d1 || (p.created_at || '').slice(0, 10) >= d1) && (!d2 || (p.created_at || '').slice(0, 10) <= d2));
    const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const csv = '﻿' + ['Fecha,Reciclador,Cédula,Material,Peso_kg,Calidad,Municipio'].concat(filas.map(p => {
        const r = mapaRec[p.reciclador_id] || {};
        return [p.created_at, r.nombre_completo, r.cedula, p.material, p.peso_kg, p.calidad, p.municipio].map(q).join(',');
    })).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `pesajes_ciclogo_${hoyLocal()}.csv`; a.click();
}

function pintarEcas() {
    const c = document.getElementById('operacionContenido');
    const pes = opCache.pesajes || [], rec = opCache.recicladores || [];
    c.innerHTML = `<div class="table-container"><table><thead><tr><th>Empresa / Asociación</th><th>NIT / RUPS</th><th>Municipio</th><th>Barrios asignados</th><th>Recicladores</th><th>Toneladas (SUI)</th><th>IA Premium</th></tr></thead><tbody>
      ${(opCache.empresas || []).map(e => {
          const vinc = rec.filter(r => r.empresa_id === e.id || (r.asociacion && normTxt(r.asociacion) === normTxt(e.nombre)));
          const kg = pes.filter(p => p.empresa_id === e.id).reduce((a, p) => a + Number(p.peso_kg || 0), 0);
          return `<tr><td><strong>${escaparHTML(e.nombre)}</strong><br><small>${escaparHTML(e.representante_legal || '')}</small></td>
            <td>${escaparHTML(e.nit || '—')}<br><small>RUPS: ${escaparHTML(e.rups || 'En trámite')}</small></td><td>${escaparHTML(e.municipio || '—')}</td>
            <td>${escaparHTML(e.barrios_asignados || 'Acuerdo municipal general')}</td>
            <td>${vinc.length} <small>(${vinc.filter(r => r.en_linea).length} en línea)</small></td><td>${(kg / 1000).toFixed(3)}</td><td>${e.ia_premium ? '💎 Activa' : '—'}${esSuperadmin ? `<br><button class="btn-chat-admin" style="margin-top:4px;" onclick="alternarPremiumEmpresa('${escaparHTML(String(e.id))}', ${e.ia_premium ? 'false' : 'true'})">${e.ia_premium ? 'Desactivar' : 'Activar'}</button>` : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="7" style="text-align:center; padding:18px;">No hay empresas registradas.</td></tr>'}
      </tbody></table></div>`;
}

// Funciones que admin.html invoca desde atributos onclick / onchange / onsubmit

/* ============================================================
   ANALÍTICA GENERAL Y PLAN PREMIUM POR PROVEEDOR (ver analitica.js)
   ============================================================ */
const analitica = crearAnalitica({
    db: supabaseClient, puente: puenteCiclo, puenteError: () => puenteCiclo.ultimoError,
    esc: escaparHTML, norm: normTxt, tablas: TABLAS_REPORTES, nombres: NOMBRES_TABLAS,
    umbral: () => UMBRAL_EFICIENCIA, rol: () => ({ superadmin: esSuperadmin, dep: dependenciaUsuario }),
    filtros: () => ({ mun: document.getElementById('filtroMunicipio').value, d1: document.getElementById('filtroFechaInicio').value, d2: document.getElementById('filtroFechaFin').value }),
    puede: v => bandejaDisponible(v), competencia: filtrarPorCompetencia, bitacora: () => renderBitacora(null), crearRuta: crearRutaSugerida, fmtHoras: formatoHoras, alcance: () => alcanceActual,
    pgirs: crearPGIRS({ db: supabaseClient, esc: escaparHTML, email: () => emailActual })
});
const rutasEmpresa = crearRutasEmpresa({
    db: supabaseClient, esc: escaparHTML, alcance: () => alcanceActual, email: () => emailActual,
    refrescarRutas: () => { cargarPlanesGuardados(); cargarRutas(); }
});
const equipoOrg = crearEquipoOrg({
    db: supabaseClient, esc: escaparHTML, esSuper: () => esSuperadmin, alcance: () => alcanceActual, email: () => emailActual,
    alCrearOrg: () => { territorios.cargar(); }
});
const territorios = crearTerritorios({
    db: supabaseClient, esc: escaparHTML, puente: puenteCiclo, puenteError: () => puenteCiclo.ultimoError,
    modulos: () => { const v = new Set(), r = []; MENU_AREAS.forEach(a => a.items.forEach(i => { const k = i.mod || i.v; if (i.v === 'superadmin_panel' || v.has(k)) return; v.add(k); r.push({ ...i, v: k }); })); return r; }
});

// Abre Rutas con los barrios sugeridos ya marcados en el mapa
async function crearRutaSugerida(p) {
    irAModulo('gestion_rutas');
    for (let i = 0; i < 40 && !mapaRutasListo; i++) await new Promise(r => setTimeout(r, 250));
    const sel = document.getElementById('mapaRutaMun');
    sel.value = p.municipio; await cargarBarriosMapa();
    limpiarPlanRuta();
    p.barrios.forEach(n => { const b = barriosGeo.find(x => normNombre(x.barrio) === normNombre(n)); if (b && enPlan(b) < 0) alternarBarrioPlan(b); });
    document.getElementById('planNombre').value = p.nombre || '';
    marcarDiasRuta(p.dia || '');
    document.getElementById('planHora').value = p.hora || '06:00';
    refrescarEstiloBarrios();
    infoMapaRuta('Ruta sugerida lista: revisa los barrios, ajusta días y hora, y pulsa "Guardar ruta".');
    if (planBarrios.length > 1) calcularRecorrido(true);
    document.getElementById('cardMapaRutas').scrollIntoView({ behavior: 'smooth' });
}

/* ==========================================
   PUNTOS DE ENTREGA (PLAN B DE RECICLAJE)
   Si ningún reciclador acepta una solicitud en 24 h, la app ciudadana muestra
   las ECA / puntos de acopio y bodegas más cercanas (tabla puntos_aprovechamiento).
   La ruta de aprovechamiento sale de "Rutas de recolección" (tipo de servicio con "aprovechamiento").
========================================== */
const HORAS_PLAN_B = 24;
const TIPOS_PUNTO = { eca: '🏭 ECA / punto de acopio', bodega: '🏪 Bodega o chatarrería' };
let puntosEntrega = [], solicitudesSinAtender = [];

async function cargarPuntosEntrega() {
    const c = document.getElementById('operacionContenido');
    c.innerHTML = '<p style="padding:20px; color:#666;">Cargando puntos de entrega...</p>';
    const limite = new Date(Date.now() - HORAS_PLAN_B * 36e5).toISOString();
    const [rp, rs] = await Promise.all([
        supabaseClient.from('puntos_aprovechamiento').select('*').order('municipio').order('nombre'),
        supabaseClient.from('reportes_reciclaje').select('id, codigo, created_at, nombre_reporte, tipo_residuo, lugar_direccion, municipio, estado, reciclador_id')
            .eq('estado', 'pendiente').is('reciclador_id', null).lt('created_at', limite).order('created_at', { ascending: true }).limit(200)
    ]);
    if (rp.error) {
        c.innerHTML = `<div class="card" style="padding:18px;"><h4>No se pudieron leer los puntos</h4>
            <p style="font-size:13px; color:#b71c1c;">${escaparHTML(rp.error.message)}</p>
            <p style="font-size:12px; color:#666;">¿Ya ejecutaste en Supabase el SQL de <b>puntos_aprovechamiento</b>?</p></div>`;
        return;
    }
    puntosEntrega = rp.data || [];
    solicitudesSinAtender = rs.data || [];
    pintarPuntosEntrega();
}

function pintarPuntosEntrega(editando) {
    const c = document.getElementById('operacionContenido');
    const p = editando || {};
    const coords = (p.lat != null && p.lng != null) ? `${p.lat}, ${p.lng}` : '';
    const muni = ['Bucaramanga', 'Floridablanca', 'Girón', 'Piedecuesta'];
    const horasDe = f => Math.floor((Date.now() - new Date(f)) / 36e5);
    const tarj = (t, v, n) => `<div class="kpi-card"><h4>${t}</h4><div class="kpi-valor">${v}</div><small>${n}</small></div>`;

    c.innerHTML = `
      <div class="cards-grid" style="margin-bottom:16px;">
        ${tarj('Solicitudes sin reciclador', solicitudesSinAtender.length, `Más de ${HORAS_PLAN_B} h esperando`)}
        ${tarj('ECA / puntos de acopio', puntosEntrega.filter(x => x.tipo === 'eca' && x.activo).length, 'Activos')}
        ${tarj('Bodegas y chatarrerías', puntosEntrega.filter(x => x.tipo === 'bodega' && x.activo).length, 'Activas')}
      </div>
      ${solicitudesSinAtender.length ? `<div class="card" style="padding:14px; margin-bottom:18px; border-left:4px solid #e65100;">
        <h4 style="margin-bottom:8px;">⚠️ Solicitudes de reciclaje sin atender (más de ${HORAS_PLAN_B} h)</h4>
        <p style="font-size:12px; color:#666; margin-bottom:8px;">A estos ciudadanos la app ya les está mostrando los puntos de entrega. Puedes avisar a los recicladores de la zona.</p>
        <div class="table-container"><table><thead><tr><th>Solicitud</th><th>Material</th><th>Dirección / Municipio</th><th>Esperando</th></tr></thead><tbody>
        ${solicitudesSinAtender.map(s => `<tr><td><strong>#${escaparHTML(String(s.codigo || s.id))}</strong><br><small>${escaparHTML(s.nombre_reporte || '')}</small></td>
          <td>${escaparHTML(s.tipo_residuo || '—')}</td><td>${escaparHTML(s.lugar_direccion || '—')}<br><small>${escaparHTML(s.municipio || '')}</small></td>
          <td><b style="color:#b91c1c;">${horasDe(s.created_at)} h</b></td></tr>`).join('')}
        </tbody></table></div></div>` : ''}
      <div class="card" style="padding:16px; margin-bottom:18px;">
        <h4 style="margin-bottom:10px;">${p.id ? '✏️ Editar punto de entrega' : '➕ Agregar punto de entrega'}</h4>
        <input type="hidden" id="ptoId" value="${escaparHTML(String(p.id || ''))}">
        <div class="form-banner-grid">
          <div class="form-banner-group"><label>Tipo *</label><select id="ptoTipo">${Object.entries(TIPOS_PUNTO).map(([v, t]) => `<option value="${v}" ${p.tipo === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
          <div class="form-banner-group"><label>Nombre *</label><input type="text" id="ptoNombre" maxlength="120" value="${escaparHTML(p.nombre || '')}" placeholder="Ej: ECA Asociación Recicladores del Norte"></div>
          <div class="form-banner-group"><label>Municipio *</label><select id="ptoMunicipio">${muni.map(m => `<option ${p.municipio === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
          <div class="form-banner-group"><label>Dirección</label><input type="text" id="ptoDireccion" maxlength="200" value="${escaparHTML(p.direccion || '')}" placeholder="Calle 10 # 20-30, barrio..."></div>
          <div class="form-banner-group"><label>Coordenadas (latitud, longitud)</label><input type="text" id="ptoCoords" value="${escaparHTML(coords)}" placeholder="7.1193, -73.1227"><small style="color:#666;">En Google Maps, mantén presionado el lugar y copia los números que aparecen.</small></div>
          <div class="form-banner-group"><label>Teléfono</label><input type="text" id="ptoTelefono" maxlength="40" value="${escaparHTML(p.telefono || '')}"></div>
          <div class="form-banner-group"><label>Horario</label><input type="text" id="ptoHorario" maxlength="120" value="${escaparHTML(p.horario || '')}" placeholder="Lunes a sábado, 7 a. m. a 5 p. m."></div>
          <div class="form-banner-group"><label>Materiales que recibe</label><input type="text" id="ptoMateriales" maxlength="200" value="${escaparHTML(p.materiales || '')}" placeholder="Cartón, PET, vidrio, chatarra"></div>
        </div>
        <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn-primary" style="padding:10px 18px; border-radius:20px;" onclick="guardarPuntoEntrega()">💾 Guardar</button>
          ${p.id ? '<button class="btn-logout" style="padding:10px 18px;" onclick="pintarPuntosEntrega()">Cancelar</button>' : ''}
        </div>
      </div>
      <div class="table-container"><table><thead><tr><th>Punto</th><th>Tipo</th><th>Municipio / Dirección</th><th>Horario / Materiales</th><th>Ubicación</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
      ${puntosEntrega.length ? puntosEntrega.map(x => {
          const id = escaparHTML(String(x.id));
          return `<tr><td><strong>${escaparHTML(x.nombre)}</strong><br><small>${escaparHTML(x.telefono || '')}</small></td>
            <td>${TIPOS_PUNTO[x.tipo] || escaparHTML(x.tipo)}</td>
            <td>${escaparHTML(x.municipio || '—')}<br><small>${escaparHTML(x.direccion || '')}</small></td>
            <td><small>${escaparHTML(x.horario || '—')}<br>${escaparHTML(x.materiales || '')}</small></td>
            <td>${x.lat != null && x.lng != null ? `<a href="https://www.google.com/maps/search/?api=1&query=${x.lat},${x.lng}" target="_blank" rel="noopener">Ver mapa</a>` : '<small style="color:#b71c1c;">Sin coordenadas</small>'}</td>
            <td><span class="status-badge status-${x.activo ? 'resuelto' : 'cancelada'}">${x.activo ? 'Activo' : 'Oculto'}</span></td>
            <td><button class="btn-chat-admin" onclick="editarPuntoEntrega('${id}')">✏️ Editar</button>
              <button class="btn-chat-admin" onclick="alternarPuntoEntrega('${id}', ${x.activo ? 'false' : 'true'})">${x.activo ? 'Ocultar' : 'Mostrar'}</button>
              <button class="btn-logout" style="padding:6px 10px; font-size:12px;" onclick="eliminarPuntoEntrega('${id}')">🗑️</button></td></tr>`;
      }).join('') : '<tr><td colspan="7" style="text-align:center; padding:18px;">Aún no hay puntos registrados. Agrega el primero con el formulario de arriba.</td></tr>'}
      </tbody></table></div>`;
}

function leerCoordenadas(texto) {
    const t = String(texto || '').trim();
    if (!t) return { lat: null, lng: null };
    const m = t.match(/(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)/);
    if (!m) return null;
    const lat = parseFloat(m[1].replace(',', '.')), lng = parseFloat(m[2].replace(',', '.'));
    if (isNaN(lat) || isNaN(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat, lng };
}

async function guardarPuntoEntrega() {
    const v = id => (document.getElementById(id)?.value || '').trim();
    const nombre = v('ptoNombre');
    if (!nombre) { alert('Escribe el nombre del punto.'); return; }
    const coords = leerCoordenadas(v('ptoCoords'));
    if (!coords) { alert('Las coordenadas no son válidas. Escríbelas así: 7.1193, -73.1227'); return; }
    if (coords.lat == null && !v('ptoDireccion')) { alert('Escribe al menos la dirección o las coordenadas para que el ciudadano pueda llegar.'); return; }
    const fila = {
        tipo: v('ptoTipo'), nombre, municipio: v('ptoMunicipio'), direccion: v('ptoDireccion') || null,
        telefono: v('ptoTelefono') || null, horario: v('ptoHorario') || null, materiales: v('ptoMateriales') || null,
        lat: coords.lat, lng: coords.lng, updated_at: new Date().toISOString()
    };
    const id = v('ptoId');
    const q = id ? supabaseClient.from('puntos_aprovechamiento').update(fila).eq('id', id)
                 : supabaseClient.from('puntos_aprovechamiento').insert([fila]);
    const { error } = await q;
    if (error) { alert('No se pudo guardar: ' + error.message); return; }
    cargarPuntosEntrega();
}

function editarPuntoEntrega(id) {
    const p = puntosEntrega.find(x => String(x.id) === String(id));
    if (!p) return;
    pintarPuntosEntrega(p);
    document.getElementById('operacionContenido').scrollIntoView({ behavior: 'smooth' });
}

async function alternarPuntoEntrega(id, activo) {
    const { error } = await supabaseClient.from('puntos_aprovechamiento').update({ activo, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) { alert('No se pudo actualizar: ' + error.message); return; }
    cargarPuntosEntrega();
}

async function eliminarPuntoEntrega(id) {
    if (!confirm('¿Eliminar este punto de entrega? Si solo quieres que no aparezca por un tiempo, usa "Ocultar".')) return;
    const { error } = await supabaseClient.from('puntos_aprovechamiento').delete().eq('id', id);
    if (error) { alert('No se pudo eliminar: ' + error.message); return; }
    cargarPuntosEntrega();
}

/* ==========================================
   QUIERO PARTICIPAR: interesados en "Entregar a recicladores" (función en Próximamente)
   Los deja la app ciudadana (recicladores-proximamente.js) en interesados_recicladores.
========================================== */
const PERFILES_INTERES = { reciclador: 'Reciclador(a) de oficio', asociacion: 'Asociación / ECA', ciudadano: 'Ciudadano(a)', empresa: 'Empresa / conjunto', otro: 'Otro' };
const ESTADOS_INTERES = { nuevo: ['Nuevo', 'pendiente'], contactado: ['Contactado', 'resuelto'], descartado: ['Descartado', 'cancelada'] };
let interesados = [], filtroInteres = { perfil: '', estado: '' };

async function cargarInteresados() {
    const c = document.getElementById('operacionContenido');
    c.innerHTML = '<p style="padding:20px; color:#666;">Cargando interesados...</p>';
    const { data, error } = await supabaseClient.from('interesados_recicladores').select('*').order('created_at', { ascending: false }).limit(1000);
    if (error) {
        c.innerHTML = `<div class="card" style="padding:18px;"><h4>No se pudieron leer los interesados</h4>
            <p style="font-size:13px; color:#b71c1c;">${escaparHTML(error.message)}</p>
            <p style="font-size:12px; color:#666;">¿Ya existe en Supabase la tabla <b>interesados_recicladores</b>?</p></div>`;
        return;
    }
    interesados = data || [];
    pintarInteresados();
}

function filtrarInteresados(campo, valor) { filtroInteres[campo] = valor; pintarInteresados(); }

function pintarInteresados() {
    const c = document.getElementById('operacionContenido');
    const tarj = (t, v, n) => `<div class="kpi-card"><h4>${t}</h4><div class="kpi-valor">${v}</div><small>${n}</small></div>`;
    const cuenta = f => interesados.filter(f).length;
    const lista = interesados.filter(x => (!filtroInteres.perfil || x.perfil === filtroInteres.perfil) && (!filtroInteres.estado || x.estado === filtroInteres.estado));
    const opciones = (obj, sel, todos) => `<option value="">${todos}</option>` + Object.entries(obj).map(([v, t]) => `<option value="${v}" ${sel === v ? 'selected' : ''}>${Array.isArray(t) ? t[0] : t}</option>`).join('');
    const fecha = f => new Date(f).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' });
    const wa = t => { const d = String(t || '').replace(/\D/g, ''); return d.length >= 10 ? `https://wa.me/${d.length === 10 ? '57' + d : d}` : ''; };

    c.innerHTML = `
      <div class="cards-grid" style="margin-bottom:16px;">
        ${tarj('Interesados', interesados.length, 'Total registrados')}
        ${tarj('Sin contactar', cuenta(x => x.estado === 'nuevo'), 'Estado "Nuevo"')}
        ${tarj('Recicladores de oficio', cuenta(x => x.perfil === 'reciclador'), 'Personas')}
        ${tarj('Asociaciones / ECA', cuenta(x => x.perfil === 'asociacion'), 'Organizaciones')}
      </div>
      <div class="card" style="padding:14px; margin-bottom:14px; border-left:4px solid #e65100;">
        <p style="font-size:13px; color:#555; margin:0;">"Entregar a recicladores" está en <b>Próximamente</b> en la app. Aquí llegan quienes tocaron <b>Quiero participar</b>.</p>
      </div>
      <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:12px; align-items:center;">
        <select onchange="filtrarInteresados('perfil', this.value)" style="padding:8px; border-radius:8px;">${opciones(PERFILES_INTERES, filtroInteres.perfil, 'Todos los perfiles')}</select>
        <select onchange="filtrarInteresados('estado', this.value)" style="padding:8px; border-radius:8px;">${opciones(ESTADOS_INTERES, filtroInteres.estado, 'Todos los estados')}</select>
        <button class="btn-chat-admin" onclick="exportarInteresadosCSV()">⬇️ Exportar CSV</button>
        <button class="btn-chat-admin" onclick="cargarInteresados()">🔄 Actualizar</button>
      </div>
      <div class="table-container"><table><thead><tr><th>Fecha</th><th>Persona</th><th>Contacto</th><th>Perfil / Municipio</th><th>Mensaje</th><th>Estado</th><th>Notas internas</th></tr></thead><tbody>
      ${lista.length ? lista.map(x => {
          const id = escaparHTML(String(x.id)), w = wa(x.telefono), est = ESTADOS_INTERES[x.estado] || [x.estado, 'pendiente'];
          return `<tr><td><small>${fecha(x.created_at)}</small></td>
            <td><strong>${escaparHTML(x.nombre)}</strong></td>
            <td>${escaparHTML(x.telefono)}${w ? ` · <a href="${w}" target="_blank" rel="noopener">WhatsApp</a>` : ''}<br><small>${x.correo ? `<a href="mailto:${escaparHTML(x.correo)}">${escaparHTML(x.correo)}</a>` : '—'}</small></td>
            <td>${escaparHTML(PERFILES_INTERES[x.perfil] || x.perfil)}<br><small>${escaparHTML(x.municipio || '—')}</small></td>
            <td style="max-width:260px;"><small>${escaparHTML(x.mensaje || '—')}</small></td>
            <td><span class="status-badge status-${est[1]}">${est[0]}</span><br>
              <select onchange="cambiarEstadoInteresado('${id}', this.value)" style="margin-top:6px; padding:4px; border-radius:6px; font-size:12px;">${Object.entries(ESTADOS_INTERES).map(([v, t]) => `<option value="${v}" ${x.estado === v ? 'selected' : ''}>${t[0]}</option>`).join('')}</select></td>
            <td><textarea rows="2" maxlength="1000" style="width:180px; font-size:12px; padding:4px; border-radius:6px;" onchange="guardarNotaInteresado('${id}', this.value)" placeholder="Ej: llamado el 12/12">${escaparHTML(x.notas || '')}</textarea></td></tr>`;
      }).join('') : '<tr><td colspan="7" style="text-align:center; padding:18px;">Aún no hay interesados con estos filtros.</td></tr>'}
      </tbody></table></div>`;
}

async function actualizarInteresado(id, cambios) {
    const { error } = await supabaseClient.from('interesados_recicladores').update(cambios).eq('id', id);
    if (error) { alert('No se pudo guardar: ' + error.message); return false; }
    const x = interesados.find(i => String(i.id) === String(id));
    if (x) Object.assign(x, cambios);
    return true;
}

async function cambiarEstadoInteresado(id, estado) { if (await actualizarInteresado(id, { estado })) pintarInteresados(); }
async function guardarNotaInteresado(id, notas) { await actualizarInteresado(id, { notas: String(notas || '').trim() || null }); }

function exportarInteresadosCSV() {
    const cel = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const filas = [['Fecha', 'Nombre', 'Teléfono', 'Correo', 'Perfil', 'Municipio', 'Mensaje', 'Estado', 'Notas']]
        .concat(interesados.map(x => [new Date(x.created_at).toLocaleString('es-CO'), x.nombre, x.telefono, x.correo, PERFILES_INTERES[x.perfil] || x.perfil, x.municipio, x.mensaje, (ESTADOS_INTERES[x.estado] || [x.estado])[0], x.notas]));
    const blob = new Blob(['﻿' + filas.map(f => f.map(cel).join(';')).join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `interesados_recicladores_${hoyLocal()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ==========================================
   POLÍTICA DE ECOPUNTOS (solo superadmin / equipo EcoSTAN)
   Tarifas por material, topes, anticipo, bonos y valor del EcoPunto.
   Los valores viven en Supabase (eco_parametros y eco_tarifas); las funciones de puntos los leen.
   Un cambio aplica a los pesajes nuevos, nunca a los puntos ya ganados.
========================================== */
let politicaEco = null;
const GRUPOS_POLITICA = { general: '💲 Valor y vigencia', recogida: '🚲 Recogida y reparto', topes: '🧱 Topes', calidad: '🧪 Calidad', bonos: '🎁 Bonos' };

async function cargarMaterialesPolitica() {
    try {
        const { data } = await supabaseClient.rpc('eco_politica_publica');
        if (data && Array.isArray(data.tarifas) && data.tarifas.length) {
            politicaEco = data;
            MATERIALES_OP = data.tarifas.filter(t => t.activo).map(t => t.material);
        }
    } catch (e) { /* si falla, se queda la lista por defecto */ }
}

async function cargarPoliticaEco() {
    const c = document.getElementById('operacionContenido');
    c.innerHTML = '<p style="padding:20px; color:#666;">Cargando la política de EcoPuntos...</p>';
    const [pol, hist] = await Promise.all([
        supabaseClient.rpc('eco_politica_publica'),
        supabaseClient.rpc('eco_politica_historial_listar', { p_limite: 50 })
    ]);
    if (pol.error || !pol.data) {
        c.innerHTML = `<div class="card" style="padding:18px;"><h4>No se pudo leer la política</h4><p style="font-size:13px; color:#b71c1c;">${escaparHTML(pol.error ? pol.error.message : 'Sin datos')}</p><p style="font-size:12px; color:#666;">¿Ya ejecutaste el SQL de la política de EcoPuntos?</p></div>`;
        return;
    }
    politicaEco = pol.data;
    pintarPoliticaEco(hist.data || []);
}

function pintarPoliticaEco(historial) {
    const c = document.getElementById('operacionContenido');
    const pol = politicaEco, cop = Number(pol.parametros.valor_cop) || 10;
    const editable = esSuperadmin;
    const dis = editable ? '' : 'disabled';
    const fmtCop = n => '$' + Math.round(n).toLocaleString('es-CO');
    const grupos = {};
    (pol.detalle || []).forEach(p => { (grupos[p.grupo] = grupos[p.grupo] || []).push(p); });

    c.innerHTML = `
      ${editable ? '' : '<div class="card" style="padding:12px; margin-bottom:12px; background:#fff8e1;">Solo el superadmin puede cambiar estos valores. Aquí puedes consultarlos.</div>'}
      <div class="card" style="padding:16px; margin-bottom:16px;">
        <h4 style="margin-bottom:4px;">⭐ EcoPuntos por kilo de cada material</h4>
        <p style="font-size:12px; color:#666; margin-bottom:10px;">Ajusta según el precio del mercado. Junto a cada tarifa ves su equivalencia en pesos con el valor actual del EcoPunto (${fmtCop(cop)}).</p>
        <div class="table-container"><table><thead><tr><th>Material</th><th>EcoPuntos por kg</th><th>Equivale a</th><th>Sin tope diario de kg</th><th>Activo</th></tr></thead>
        <tbody id="polTarifas">${(pol.tarifas || []).map(t => filaTarifaPolitica(t, cop, dis)).join('')}</tbody></table></div>
        ${editable ? '<button type="button" class="btn-chat-admin" style="margin-top:8px;" onclick="agregarMaterialPolitica()">➕ Agregar material</button>' : ''}
      </div>
      ${Object.keys(GRUPOS_POLITICA).filter(g => grupos[g]).map(g => `
        <div class="card" style="padding:16px; margin-bottom:16px;">
          <h4 style="margin-bottom:10px;">${GRUPOS_POLITICA[g]}</h4>
          <div class="form-banner-grid">${grupos[g].map(p => `
            <div class="form-banner-group"><label>${escaparHTML(p.nombre)} <small style="color:#888;">(${escaparHTML(p.unidad || '')})</small></label>
              <input type="number" class="pol-param" data-clave="${escaparHTML(p.clave)}" data-original="${p.valor}" value="${p.valor}" min="0" step="${['factor_humedo', 'factor_contaminado', 'tolerancia_reparto'].includes(p.clave) ? '0.05' : '1'}" ${dis}>
              ${p.actualizado_por ? `<small style="color:#888;">Último cambio: ${escaparHTML(p.actualizado_por)} · ${new Date(p.actualizado_at).toLocaleDateString('es-CO')}</small>` : ''}
            </div>`).join('')}</div>
        </div>`).join('')}
      ${editable ? `<div class="card" style="padding:16px; margin-bottom:16px; position:sticky; bottom:0; z-index:5;">
          <button class="btn-primary" style="padding:12px 22px; border-radius:20px;" onclick="guardarPoliticaEco()">💾 Guardar cambios</button>
          <span style="font-size:12px; color:#666; margin-left:10px;">Rige desde ya para los pesajes nuevos. Recuerda avisar a los ciudadanos si cambian las tarifas.</span>
        </div>` : ''}
      <div class="card" style="padding:16px;">
        <h4 style="margin-bottom:10px;">🕒 Historial de cambios</h4>
        ${historial.length ? `<div class="table-container"><table><thead><tr><th>Fecha</th><th>Qué cambió</th><th>Antes</th><th>Ahora</th><th>Quién</th></tr></thead><tbody>
          ${historial.map(h => `<tr><td>${new Date(h.created_at).toLocaleString('es-CO')}</td><td>${h.tipo === 'tarifa' ? 'Tarifa · ' : ''}${escaparHTML(nombreParametro(h.clave))}</td>
            <td>${h.valor_anterior ?? '—'}</td><td><b>${h.valor_nuevo ?? '—'}</b></td><td>${escaparHTML(h.usuario || '')}</td></tr>`).join('')}
        </tbody></table></div>` : '<p style="font-size:13px; color:#666;">Aún no hay cambios registrados.</p>'}
      </div>`;
    c.querySelectorAll('.pol-tarifa').forEach(i => i.oninput = () => {
        const v = Number(i.value) || 0, celda = i.closest('tr').querySelector('.pol-equiv');
        if (celda) celda.textContent = fmtCop(v * cop) + ' por kg';
    });
}

function filaTarifaPolitica(t, cop, dis) {
    return `<tr data-material="${escaparHTML(t.material)}">
        <td><strong>${escaparHTML(t.material)}</strong></td>
        <td><input type="number" class="pol-tarifa" min="0" step="1" value="${t.puntos_kg}" data-original="${t.puntos_kg}" style="width:90px;" ${dis}></td>
        <td class="pol-equiv">$${Math.round(t.puntos_kg * cop).toLocaleString('es-CO')} por kg</td>
        <td><input type="checkbox" class="pol-exento" ${t.exento_tope_diario ? 'checked' : ''} data-original="${t.exento_tope_diario}" ${dis}></td>
        <td><input type="checkbox" class="pol-activo" ${t.activo ? 'checked' : ''} data-original="${t.activo}" ${dis}></td></tr>`;
}

function nombreParametro(clave) {
    const p = politicaEco && (politicaEco.detalle || []).find(x => x.clave === clave);
    return p ? p.nombre : clave;
}

function agregarMaterialPolitica() {
    const nombre = (prompt('Nombre del material nuevo (ej: Aluminio):') || '').trim();
    if (!nombre) return;
    if ([...document.querySelectorAll('#polTarifas tr')].some(tr => normTxt(tr.dataset.material) === normTxt(nombre))) { alert('Ese material ya existe.'); return; }
    document.getElementById('polTarifas').insertAdjacentHTML('beforeend',
        filaTarifaPolitica({ material: nombre, puntos_kg: 0, exento_tope_diario: false, activo: true }, Number(politicaEco.parametros.valor_cop) || 10, ''));
    const fila = document.getElementById('polTarifas').lastElementChild;
    fila.querySelectorAll('[data-original]').forEach(x => x.dataset.original = '__nuevo');
    fila.querySelector('.pol-tarifa').focus();
}

async function guardarPoliticaEco() {
    const parametros = {}, tarifas = [], cambios = [];
    document.querySelectorAll('.pol-param').forEach(i => {
        if (i.value === '' || Number(i.value) < 0) return;
        if (Number(i.value) !== Number(i.dataset.original)) { parametros[i.dataset.clave] = Number(i.value); cambios.push(`${nombreParametro(i.dataset.clave)}: ${i.dataset.original} → ${i.value}`); }
    });
    document.querySelectorAll('#polTarifas tr').forEach(tr => {
        const v = tr.querySelector('.pol-tarifa'), ex = tr.querySelector('.pol-exento'), ac = tr.querySelector('.pol-activo');
        const nuevo = v.dataset.original === '__nuevo';
        const cambio = nuevo || Number(v.value) !== Number(v.dataset.original) || String(ex.checked) !== ex.dataset.original || String(ac.checked) !== ac.dataset.original;
        if (!cambio) return;
        tarifas.push({ material: tr.dataset.material, puntos_kg: Number(v.value) || 0, exento_tope_diario: ex.checked, activo: ac.checked });
        cambios.push(`${tr.dataset.material}: ${nuevo ? 'nuevo' : v.dataset.original} → ${v.value} EcoPuntos/kg${ac.checked ? '' : ' (inactivo)'}`);
    });
    if (!cambios.length) { alert('No hay cambios para guardar.'); return; }
    if (!confirm('¿Guardar estos cambios en la política de EcoPuntos?\n\n' + cambios.join('\n') + '\n\nAplican desde ya a los pesajes nuevos.')) return;
    const { data, error } = await supabaseClient.rpc('eco_politica_guardar', { p_parametros: parametros, p_tarifas: tarifas });
    if (error) { alert('No se pudo guardar: ' + error.message); return; }
    alert(`✅ Política actualizada (${data && data.cambios || cambios.length} cambios).`);
    cargarPoliticaEco();
}

/* ==========================================
   TIQUETES DE BÁSCULAS NO REGISTRADAS Y EVIDENCIAS DE RECOGIDA
   El reciclador sube desde CicloGo la foto del tiquete (y en cada casa, foto + ubicación).
   Aquí se revisan: al aprobar se reparten los kilos con las mismas reglas de la báscula.
========================================== */
async function cargarTiquetesYEvidencias() {
    opCache.tiquetes = []; opCache.evidencias = {};
    try {
        const { data: t } = await supabaseClient.from('pesajes_pendientes').select('*').eq('estado', 'pendiente').order('created_at', { ascending: true });
        opCache.tiquetes = t || [];
        const ids = [...new Set([...(opCache.solicitudes || []).map(x => String(x.id)), ...opCache.tiquetes.flatMap(x => x.solicitudes || [])])];
        if (ids.length) {
            const { data: ev } = await supabaseClient.from('evidencias_recogida').select('reporte_id, foto_path, distancia_m, materiales, kg_estimado, created_at').in('reporte_id', ids.slice(0, 300));
            (ev || []).forEach(e => { (opCache.evidencias[e.reporte_id] = opCache.evidencias[e.reporte_id] || []).push(e); });
        }
    } catch (e) { /* si aún no se ejecutó el SQL, la sección no aparece */ }
}

function badgeEvidencia(reporteId) {
    const ev = (opCache.evidencias || {})[String(reporteId)];
    if (!ev || !ev.length) return '<span title="Sin foto de la entrega" style="color:#999;">○ </span>';
    const d = ev[ev.length - 1].distancia_m;
    const lejos = d != null && Number(d) > 300;
    return `<a href="#" onclick="verFotoEvidencia('${escaparHTML(ev[ev.length - 1].foto_path)}'); return false;" title="Foto de la entrega${d != null ? ' a ' + d + ' m de la dirección' : ''}" style="text-decoration:none; color:${lejos ? '#b45309' : '#15803d'};">📸${lejos ? '⚠️' : ''} </a>`;
}

function htmlTiquetesPendientes() {
    const t = opCache.tiquetes || [];
    if (!t.length) return '';
    const mapaSol = {}; (opCache.solicitudes || []).forEach(x => { mapaSol[String(x.id)] = x; });
    return `<div class="card" style="padding:16px; margin-bottom:18px; border-left:4px solid #d97706;">
      <h4 style="margin-bottom:6px;">🧾 Tiquetes por revisar (${t.length})</h4>
      <p style="font-size:12px; color:#666; margin-bottom:10px;">Pesajes en bodegas no registradas. Revisa que la foto del tiquete coincida con los kilos. Al aprobar, se reparten entre las casas con la tolerancia de la política.</p>
      ${t.map(x => `<div style="border:1px solid #eee; border-radius:10px; padding:10px; margin-bottom:10px;">
          <div style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
            <strong>${escaparHTML(x.reciclador_nombre || 'Reciclador ' + x.reciclador_id)} · ${escaparHTML(x.bascula || '')}</strong>
            <small>${new Date(x.created_at).toLocaleString('es-CO')}</small>
          </div>
          <p style="margin:6px 0; font-size:13px;">${(x.materiales || []).map(m => `<b>${escaparHTML(m.material)}</b>: ${kgFmt(m.kg)} kg`).join(' · ')}</p>
          <p style="margin:0 0 8px; font-size:12px; color:#555;">Recogidas: ${(x.solicitudes || []).map(id => `${badgeEvidencia(id)}#${escaparHTML(String((mapaSol[id] || {}).codigo || id))}${(mapaSol[id] || {}).cantidad_aproximada ? ' (declaró ' + escaparHTML(mapaSol[id].cantidad_aproximada) + ')' : ''}`).join(', ')}</p>
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            ${x.foto_path ? `<button class="btn-chat-admin" onclick="verFotoEvidencia('${escaparHTML(x.foto_path)}')">🖼️ Ver tiquete</button>` : ''}
            <select id="tiqCal-${x.id}"><option value="limpio_seco">Limpio y seco</option><option value="humedo">Húmedo</option><option value="contaminado">Contaminado</option></select>
            <button class="btn-chat-admin" style="background:#15803d; color:#fff;" onclick="revisarTiquete(${x.id}, true)">✅ Aprobar</button>
            <button class="btn-logout" style="padding:6px 10px; font-size:12px;" onclick="revisarTiquete(${x.id}, false)">✕ Rechazar</button>
          </div></div>`).join('')}
    </div>`;
}

async function verFotoEvidencia(ruta) {
    const { data, error } = await supabaseClient.storage.from('evidencias').createSignedUrl(ruta, 600);
    if (error || !data) { alert('No se pudo abrir la foto: ' + (error ? error.message : '')); return; }
    window.open(data.signedUrl, '_blank', 'noopener');
}

async function revisarTiquete(id, aprobar) {
    let motivo = null;
    if (aprobar) {
        if (!confirm('¿Aprobar este tiquete y abonar los EcoPuntos a los ciudadanos?')) return;
    } else {
        motivo = (prompt('¿Por qué se rechaza? (queda registrado en el tiquete)') || '').trim();
        if (!motivo) return;
    }
    const cal = document.getElementById('tiqCal-' + id);
    const { data, error } = await supabaseClient.rpc('eco_revisar_tiquete', { p_id: id, p_aprobar: aprobar, p_calidad: cal ? cal.value : 'limpio_seco', p_motivo: motivo });
    if (error) { alert('No se pudo: ' + error.message); return; }
    alert(aprobar ? `✅ Tiquete aprobado. ${Number(data && data.puntos || 0).toLocaleString()} EcoPuntos abonados.` : 'Tiquete rechazado.');
    cargarOperacion('operacion_pesajes');
}

Object.assign(window, {
    verFotoEvidencia, revisarTiquete,
    guardarPoliticaEco, agregarMaterialPolitica, agregarFilaPesaje,
    pintarPuntosEntrega, guardarPuntoEntrega, editarPuntoEntrega, alternarPuntoEntrega, eliminarPuntoEntrega,
    cargarInteresados, filtrarInteresados, cambiarEstadoInteresado, guardarNotaInteresado, exportarInteresadosCSV,
    pintarRecicladores, verificarReciclador, pintarPesajes, exportarPesajesCSV,
    vincularReciclador, desvincularReciclador, alternarPremiumEmpresa, pintarSolicitudesPesaje, registrarPesaje,
    cargarBarriosMapa, descargarLimitesOSM, agregarBarrioManual, calcularRecorrido, guardarPlanRuta, limpiarPlanRuta, refrescarEstiloBarrios,
    irAModulo, alternarSidebar,
    eliminarReporte, eliminarCerradosBandeja, exportarBitacora,
    mantRevisarConfirmacion, ejecutarMantenimiento,
    abrirChatModal,
    actualizarEstado,
    alternarBannerActivo, filtrarBarriosBanner, elegirBarrioBanner,
    alternarPremiumUsuario,
    alternarTipoEnlaceBanner,
    alternarUsuarioPanel,
    aplicarFiltros,
    avisarPasoCamion,
    bloquearUsuario,
    cambiarBandeja,
    cargarAnalitica, cargarPremium, crearRutaSugerida,
    cargarMetricasBanners,
    cerrarChatModal,
    cerrarSesion,
    crearUsuarioPanel,
    desbloquearUsuario,
    editarPlan, verPlanGuardado, filtrarBuscadorBarrios, registrarNovedad, cambiarEstadoPlan, alternarActivoPlan, borrarPlanGuardado,
    editarUsuarioPanel,
    eliminarBanner,
    eliminarRuta,
    enviarMensajeAdmin,
    exportarExcel,
    guardarConfigAlerta,
    limpiarFiltros,
    refrescarYVerAlerta,
    renderizarRutas,
    restablecerClaveUsuario
});

/* ==========================================
   ARRANQUE (al final del archivo para que todas las variables ya existan)
========================================== */
// alDOMListo ejecuta de inmediato si el DOM ya cargó (con módulos ES el evento puede haber pasado)
alDOMListo(() => {
    const select = document.getElementById('selectBandeja');
    const optAbandonados = document.getElementById('optAbandonados');
    const optViolenciaAnimal = document.getElementById('optViolenciaAnimal');
    const optCiudadania = document.getElementById('optCiudadania');
    const optUsuarios = document.getElementById('optUsuarios');
    const optBloqueados = document.getElementById('optBloqueados');

    if (dependenciaUsuario === 'publicidad' || dependenciaUsuario === 'marketing') {
        select.value = 'gestion_banners';
    } else if (dependenciaUsuario === 'recicladores' || dependenciaUsuario === 'aseo') {
        if (optAbandonados) optAbandonados.remove();
        if (optViolenciaAnimal) optViolenciaAnimal.remove();
        if (optCiudadania) optCiudadania.remove();
        document.getElementById('optPropuestas')?.remove();
        if (optUsuarios) optUsuarios.remove();
        if (optBloqueados) optBloqueados.remove();
        const optKpi = document.getElementById('optKpi');
        if (optKpi) optKpi.remove();
        select.value = 'inicio_resumen';
    }

    construirMenuLateral();
    cargarDatosBandeja();
    iniciarEscuchaRealtimeAdmin();
    setInterval(refrescarContadores, 90000);
    escucharRutasAdmin();
    permisosPromesa = aplicarPermisosDependencia();
    permisosPromesa.then(() => {
        // Avisos de radicados por vencer, respuestas y documentos: solo si el usuario tiene el módulo
        if (document.querySelector('#selectBandeja option[value="propuestas_ciudadania"]')) ciudadaniaAdmin.iniciarVigilancia(notificarEscritorio);
    });
    solicitarPermisoNotificacionesEscritorio();
    inicializarFormularioBanners();
});
