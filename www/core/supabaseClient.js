/* ==========================================
   CONFIGURACIÓN Y CLIENTE SUPABASE (CORE)
   Único lugar donde viven la URL y la llave del proyecto.
========================================== */

// Configuración de credenciales del proyecto de Supabase
const SUPABASE_URL = 'https://afwlonmlxzwkmiumpsyt.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_8C7CKRVixeJmD9BsnTJQ3A_aVzU-wey';

const libreriaDisponible = () => !!(window.supabase && typeof window.supabase.createClient === 'function');

/* Dos sesiones separadas en el mismo celular o navegador: la del ciudadano (app) y la del
   administrador (panel). Así, entrar al panel no reemplaza la sesión del ciudadano. */
const CLAVE_SESION_CIUDADANO = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`;   // la que usa Supabase por defecto
const CLAVE_SESION_ADMIN = 'ecostan-sesion-admin';
export const esPaginaAdmin = /\/(modules\/administration\/|admin-login|sso)/.test(window.location.pathname);

// Antes había una sola clave: si la sesión guardada es del administrador, se pasa a la suya
function separarSesionAdmin() {
    try {
        const guardada = localStorage.getItem(CLAVE_SESION_CIUDADANO);
        if (!guardada || localStorage.getItem(CLAVE_SESION_ADMIN)) return;
        const minus = v => String(v || '').trim().toLowerCase();
        const correo = minus(JSON.parse(guardada)?.user?.email);
        const ciudadano = minus(JSON.parse(localStorage.getItem('usuarioLogueado') || '{}')?.email);
        if (!correo || correo !== minus(localStorage.getItem('userEmail'))) return;
        if (correo === ciudadano && !esPaginaAdmin) return;
        localStorage.setItem(CLAVE_SESION_ADMIN, guardada);
        localStorage.removeItem(CLAVE_SESION_CIUDADANO);
    } catch (e) { console.warn('No se pudo separar la sesión del administrador:', e); }
}
separarSesionAdmin();

const crearCliente = clave => window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storageKey: clave } });

// Inicialización segura del cliente de Supabase (en las páginas del panel usa la sesión del administrador)
export const supabaseClient = libreriaDisponible()
    ? crearCliente(esPaginaAdmin ? CLAVE_SESION_ADMIN : CLAVE_SESION_CIUDADANO)
    : null;

// Cliente con la sesión del administrador, para el acceso administrativo que está dentro de la app
let clienteAdmin = null;
export function obtenerClienteAdmin() {
    if (esPaginaAdmin || !libreriaDisponible()) return supabaseClient;
    return clienteAdmin ||= crearCliente(CLAVE_SESION_ADMIN);
}

// Cliente que NO guarda sesión: sirve para crear cuentas de otros usuarios (panel del superadmin)
// sin reemplazar la sesión de quien está logueado.
export function crearClienteSinSesion() {
    if (!libreriaDisponible()) throw new Error('La librería de Supabase no está cargada.');
    return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
}

// Exposición global para compatibilidad con scripts legacy si se requiere
window.supabaseClient = supabaseClient;