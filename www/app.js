/* ==========================================
   app.js — Inicializador de la app ciudadana (home.html)
   Compone los módulos en el orden correcto y contiene solo la "cáscara" de la pantalla:
   perfil, políticas, compartir y cierre de sesión. Toda la lógica de negocio vive en /modules.
   home.html debe cargarlo como módulo:  <script type="module" src="app.js"></script>
========================================== */
import { datosUsuarioApp, estaLogueado, exigirLogin, irALogin, guardarPerfilUsuario, leerPerfilUsuario, sesionCiudadano, actualizarPasswordUsuario, cerrarSesionGlobal } from './core/authService.js';
import { alDOMListo, iniciarRegistroErrores, mostrarToast, registrarErrorApp } from './core/utils.js';
import { cargarVistas } from './core/views.js';
import { supabaseClient } from './core/supabaseClient.js';
import { cerrarMenu, mostrarSeccion, iniciarNavegacion, verificarEstadoUsuarioSidebar } from './core/navigation.js';
import {
    cargarConfigAlertasApp, cargarNotificacionesServidor, escucharAlertasGeneralesYChat, escucharNotificacionesServidor,
    iniciarCampana, solicitarPermisoNotificaciones, registrarNotificacionesPush, desregistrarTokenPush
} from './core/notifications.js';
import { CORREO_AYUDA, EDAD_MINIMA, esMenor, llamarAutorizacion, prepararCuenta } from './core/cuenta.js';
import { iniciarMapa, obtenerUbicacionGPS } from './modules/map_routing/map.js';
import { iniciarColecciones } from './modules/collections/collections.js';
import { iniciarCiudadania } from './modules/ciudadania/ciudadania.js';
import { iniciarBanners } from './modules/banners/banners.js';
import { iniciarEducacion, recordarTriviaDiaria } from './modules/education/education.js';
import { sincronizarEcopuntosNovedades } from './modules/rewards/rewards.js';
import { iniciarJuntas, ofrecerJunta } from './modules/juntas/juntas.js';

/* ==========================================
   PERFIL Y SESIÓN
========================================== */
function intentarAccesoPerfil(seccionPerfil) {
    if (!estaLogueado()) {
        cerrarMenu();
        irALogin();
        return;
    }
    abrirSeccionPerfil(seccionPerfil);
}

function abrirSeccionPerfil(seccionPerfil) {
    cerrarMenu();
    mostrarSeccion('perfil-' + seccionPerfil, true);

    if (seccionPerfil === 'datos-personales' && estaLogueado()) {
        const usuario = datosUsuarioApp();
        const poner = (id, valor) => { const el = document.getElementById(id); if (el) el.value = valor || ''; };
        poner('perfilNombre', usuario.nombre);
        poner('perfilEdad', usuario.edad);
        poner('perfilBarrio', usuario.barrio);
        poner('perfilMunicipio', usuario.municipio);
        pintarDiscapacidad(usuario);
        autorizacionMenor = null;
        alternarBloqueMenor();
        // Si el perfil se llenó en otro celular, se trae de Supabase
        leerPerfilUsuario().then(p => {
            if (!p) return;
            ['edad', 'barrio', 'municipio'].forEach(k => { if (!usuario[k] && p[k]) poner('perfil' + k[0].toUpperCase() + k.slice(1), p[k]); });
            pintarDiscapacidad(p);
            autorizacionMenor = p.autorizacion_responsable_at ? p : null;
            alternarBloqueMenor();
        });
    }
}

/* ---------- Menores de 18: autorización del responsable (código al correo, Edge Function autorizacion-menor) ---------- */
let autorizacionMenor = null;   // fila con nombre_responsable, correo_responsable y autorizacion_responsable_at

const esMenorEnFormulario = () => {
    const edad = parseInt(document.getElementById('perfilEdad')?.value, 10);
    return edad > 0 && edad < 18;
};
const ocultarCorreo = c => String(c || '').replace(/^(.{2}).*(@.*)$/, '$1•••$2');

function alternarBloqueMenor() {
    const bloque = document.getElementById('perfilBloqueMenor');
    if (!bloque) return;
    bloque.style.display = esMenorEnFormulario() ? 'block' : 'none';
    alternarCamposDiscapacidad();
    const ok = document.getElementById('menorAutorizado'), pend = document.getElementById('menorPendiente');
    if (autorizacionMenor) {
        ok.style.display = 'block'; pend.style.display = 'none';
        ok.textContent = `✅ Autorizado por ${autorizacionMenor.nombre_responsable} (${ocultarCorreo(autorizacionMenor.correo_responsable)}) el ${new Date(autorizacionMenor.autorizacion_responsable_at).toLocaleDateString('es-CO')}.`;
    } else {
        ok.style.display = 'none'; pend.style.display = 'block';
    }
}

async function enviarCodigoResponsable() {
    const v = id => (document.getElementById(id)?.value || '').trim();
    const btn = document.getElementById('menorBtnEnviar');
    if (v('menorNombreResp').length < 3) { mostrarToast('Escribe el nombre completo del responsable.'); return; }
    if (!v('menorParentesco')) { mostrarToast('Elige el parentesco.'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v('menorCorreoResp'))) { mostrarToast('Escribe un correo válido del responsable.'); return; }
    btn.disabled = true; btn.textContent = 'Enviando...';
    try {
        await llamarAutorizacion({ accion: 'enviar', nombre: v('menorNombreResp'), parentesco: v('menorParentesco'), correo: v('menorCorreoResp').toLowerCase() });
        document.getElementById('menorBloqueCodigo').style.display = 'block';
        document.getElementById('menorCodigo').focus();
        mostrarToast('Enviamos el código al correo de tu responsable.');
        btn.textContent = '📩 Volver a enviar el código';
    } catch (e) {
        mostrarToast(e.message);
        btn.textContent = '📩 Enviar código a su correo';
    } finally { btn.disabled = false; }
}

async function verificarCodigoResponsable() {
    const btn = document.getElementById('menorBtnVerificar');
    const codigo = (document.getElementById('menorCodigo')?.value || '').replace(/\D/g, '');
    if (codigo.length !== 6) { mostrarToast('El código tiene 6 números.'); return; }
    btn.disabled = true;
    try {
        const r = await llamarAutorizacion({ accion: 'verificar', codigo });
        guardarUsuarioLocal({ ...datosUsuarioApp(), autorizado: true });
        autorizacionMenor = { nombre_responsable: r.nombre_responsable, correo_responsable: r.correo_responsable, autorizacion_responsable_at: r.autorizado_at };
        alternarBloqueMenor();
        mostrarToast('¡Listo! Tu responsable te autorizó. Ya puedes guardar tus datos.');
    } catch (e) { mostrarToast(e.message); }
    finally { btn.disabled = false; }
}

/* ---------- Población con discapacidad (dato sensible: opcional y con autorización expresa) ---------- */
function pintarDiscapacidad(p) {
    const sel = document.getElementById('perfilDiscapacidad');
    if (!sel) return;
    sel.value = (p.discapacidad === 'si' || p.discapacidad === 'no') ? p.discapacidad : '';
    const tipos = Array.isArray(p.tipos_discapacidad) ? p.tipos_discapacidad : [];
    document.querySelectorAll('#perfilTiposDiscapacidad input').forEach(c => { c.checked = tipos.includes(c.value); });
    const aut = document.getElementById('perfilAutorizaSensible');
    if (aut) aut.checked = !!p.autoriza_dato_sensible;
    alternarCamposDiscapacidad();
}

function alternarCamposDiscapacidad() {
    // A los menores no se les pregunta este dato
    const caja = document.getElementById('perfilCajaDiscapacidad');
    if (caja) caja.style.display = esMenorEnFormulario() ? 'none' : 'block';
    const si = !esMenorEnFormulario() && document.getElementById('perfilDiscapacidad')?.value === 'si';
    const bloque = document.getElementById('perfilBloqueDiscapacidad');
    if (bloque) bloque.style.display = si ? 'block' : 'none';
}

// Devuelve los campos a guardar, o null si falta algo (con aviso al usuario)
function leerDiscapacidad() {
    const valor = esMenorEnFormulario() ? '' : (document.getElementById('perfilDiscapacidad')?.value || '');
    if (valor !== 'si') return { discapacidad: valor || null, tipos_discapacidad: null, autoriza_dato_sensible: false };
    const tipos = [...document.querySelectorAll('#perfilTiposDiscapacidad input:checked')].map(c => c.value);
    if (!tipos.length) { mostrarToast('Marca al menos un tipo de discapacidad, o elige "Prefiero no responder".'); return null; }
    if (!document.getElementById('perfilAutorizaSensible')?.checked) { mostrarToast('Para guardar este dato necesitamos tu autorización. Si no quieres darla, elige "Prefiero no responder".'); return null; }
    return { discapacidad: 'si', tipos_discapacidad: tipos, autoriza_dato_sensible: true };
}

function manejarClickHeaderPerfil() {
    if (!estaLogueado()) {
        cerrarMenu();
        irALogin();
    }
}

async function guardarDatosPersonales(event) {
    event.preventDefault();
    const valor = id => document.getElementById(id)?.value;

    const edadNueva = parseInt(valor('perfilEdad'), 10), antes = datosUsuarioApp();
    if (edadNueva < EDAD_MINIMA) { mostrarToast(`Para tener una cuenta debes tener ${EDAD_MINIMA} años o más.`); return; }
    if (esMenor(antes) && edadNueva > Number(antes.edad) + 1) { mostrarToast(`Para corregir tu edad escríbenos a ${CORREO_AYUDA}.`); return; }
    if (esMenorEnFormulario() && !autorizacionMenor) {
        mostrarToast('Como eres menor de 18 años, primero necesitas la autorización de tu padre, madre o responsable.');
        document.getElementById('perfilBloqueMenor')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
    }
    const discapacidad = leerDiscapacidad();
    if (!discapacidad) return;
    const usuario = datosUsuarioApp();
    Object.assign(usuario, discapacidad);
    usuario.nombre = valor('perfilNombre') || '';
    usuario.edad = document.getElementById('perfilEdad') ? parseInt(valor('perfilEdad')) : null;
    usuario.barrio = (valor('perfilBarrio') || '').trim();
    usuario.municipio = valor('perfilMunicipio') || '';

    const guardado = await guardarPerfilUsuario(usuario);
    if (!guardado) {
        if (await sesionCiudadano()) mostrarToast('No se pudieron guardar tus datos en el servidor. Revisa tu conexión e intenta de nuevo.');
        else { alert('Tu sesión venció. Vuelve a ingresar para guardar tus datos.'); irALogin(); }
        return;
    }

    if (esMenor(antes) !== esMenor(usuario)) { window.location.reload(); return; }   // cambian las opciones disponibles
    mostrarToast("¡Datos personales actualizados correctamente!");
    mostrarSeccion('inicio', true);
    ofrecerJunta();   // con el barrio guardado, se le invita a su junta de acción comunal
}

async function actualizarPassword(event) {
    event.preventDefault();
    const nuevoPassword = document.getElementById('nuevoPassword')?.value || '';

    try {
        const { local } = await actualizarPasswordUsuario(nuevoPassword);
        if (local) {
            mostrarToast("Contraseña actualizada localmente.");
        } else {
            mostrarToast("¡Contraseña actualizada con éxito!");
            document.getElementById('formCambiarPassword')?.reset();
        }
        mostrarSeccion('inicio', true);
    } catch (err) {
        alert("Error al actualizar la contraseña: " + err.message);
    }
}

async function cerrarSesionApp() {
    await desregistrarTokenPush();
    await cerrarSesionGlobal();
    mostrarToast("Has cerrado sesión correctamente.");
    irALogin();
}

function intentarCrearReporte() {
    if (!exigirLogin("Debes iniciar sesión para poder crear un reporte ciudadano.")) return;
    mostrarSeccion('menu-crear-reporte', true);
}

async function compartirApp() {
    const datos = {
        title: 'EcoSTAN',
        text: '¡Ayuda a mantener limpia nuestra ciudad! Usa esta app para reportar y consultar rutas.',
        url: window.location.href
    };

    if (navigator.share) {
        try { await navigator.share(datos); } catch (e) {}
    } else if (navigator.clipboard) {
        try {
            await navigator.clipboard.writeText(datos.url);
            mostrarToast("Enlace copiado al portapapeles.");
        } catch (err) {
            alert("No se pudo copiar el enlace.");
        }
    } else {
        alert("Tu dispositivo no permite compartir desde aquí.");
    }
}

/* ==========================================
   POLÍTICAS (primera vez)
========================================== */
function verificarPoliticasPrimeraVez() {
    const aceptoPoliticas = localStorage.getItem('politicasAceptadasCiudadLimpia');
    const modal = document.getElementById('modalPoliticas');
    if (!aceptoPoliticas && modal) {
        modal.style.display = 'flex';
        modal.classList.add('activo');
    }
}

function aceptarPoliticasPrimeraVez() {
    localStorage.setItem('politicasAceptadasCiudadLimpia', 'true');
    const modal = document.getElementById('modalPoliticas');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('activo');
    }
}

/* ==========================================
   ARRANQUE (el orden importa: primero se registran los módulos, luego se piden permisos)
========================================== */
alDOMListo(async () => {
    iniciarRegistroErrores();

    // Primero se insertan las pantallas de los módulos en home.html; después se activan.
    try {
        await cargarVistas();
    } catch (e) {
        registrarErrorApp('cargarVistas', e);
        mostrarToast('No se pudieron cargar las pantallas de la app. Revisa tu conexión y reinicia.');
        return;
    }

    iniciarNavegacion();

    verificarEstadoUsuarioSidebar();
    if (!(await prepararCuenta())) return;   // cuenta en pausa o sin edad: no se carga nada más
    verificarPoliticasPrimeraVez();

    iniciarMapa();
    iniciarBanners();
    iniciarColecciones();
    iniciarCiudadania();
    iniciarEducacion();
    iniciarJuntas();

    escucharAlertasGeneralesYChat();
    cargarConfigAlertasApp().then(() => {
        cargarNotificacionesServidor();
        sincronizarEcopuntosNovedades();
        recordarTriviaDiaria();
    });
    escucharNotificacionesServidor();
    iniciarCampana();

    await obtenerUbicacionGPS();
    await solicitarPermisoNotificaciones();
    registrarNotificacionesPush();
    ofrecerJunta();   // recordatorio pendiente, o aviso de que la junta de su barrio ya está disponible
});

// Funciones que home.html invoca desde atributos onclick/onsubmit
Object.assign(window, {
    intentarAccesoPerfil, manejarClickHeaderPerfil, guardarDatosPersonales, actualizarPassword,
    cerrarSesionApp, intentarCrearReporte, compartirApp, aceptarPoliticasPrimeraVez, alternarCamposDiscapacidad,
    alternarBloqueMenor, enviarCodigoResponsable, verificarCodigoResponsable
});