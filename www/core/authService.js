/* ==========================================
   core/authService.js
   Única fuente de verdad de la sesión: ciudadano (usuarioLogueado) y administrador
   (userRole / userDependencia / userEmail), sesión de Supabase, rutas y operaciones de cuenta.
   Ningún otro archivo debe leer esas claves de localStorage ni escribir una ruta de login a mano.
========================================== */
import { supabaseClient, obtenerClienteAdmin, esPaginaAdmin } from './supabaseClient.js';

const CLAVE_USUARIO = 'usuarioLogueado';
export const CLAVE_SESION_MIJUNTA = 'mijunta-sesion';   // sesión de la junta comunal (modules/juntas/datos.js)
const CLAVES_ADMIN = ['userRole', 'userDependencia', 'userEmail'];

/* Rutas centralizadas (se resuelven respecto a este archivo, así funcionan en
   Capacitor, Live Server o la app de escritorio sin importar la carpeta raíz).
   Si mueves un HTML, solo cambias la línea correspondiente aquí. */
const aRuta = ruta => new URL(ruta, import.meta.url).href;
/* Página WEB pública a la que llegan los enlaces de los correos (activar cuenta / nueva contraseña).
   Debe ser https (la app Android no puede recibir enlaces file:// ni capacitor://) y estar agregada en
   Supabase → Authentication → URL Configuration → Redirect URLs.
   Sube www/auth-callback.html a tu web y pon aquí su dirección. */
export const URL_WEB_AUTH = 'https://ecostan.territoriocivico.com/auth-callback.html';
const urlAuthLista = () => !/CAMBIA-ESTE-DOMINIO/.test(URL_WEB_AUTH);

export const RUTAS = {
    inicio:     aRuta('../home.html'),
    login:      aRuta('../modules/auth/login.html'),
    loginAdmin: aRuta('../admin-login.html'),   // único acceso al panel (web, Android y escritorio)
    admin:      aRuta('../modules/administration/admin.html')
};

/* ---------- Ciudadano: usuario local ---------- */
export function datosUsuarioApp() {
    try { return JSON.parse(localStorage.getItem(CLAVE_USUARIO) || '{}') || {}; } catch (e) { return {}; }
}
export const emailUsuarioApp = () => String(datosUsuarioApp().email || '').trim().toLowerCase();
export const estaLogueado = () => !!localStorage.getItem(CLAVE_USUARIO);
export const guardarUsuarioLocal = usuario => localStorage.setItem(CLAVE_USUARIO, JSON.stringify(usuario));

/* ---------- Sesión de Supabase ---------- */
export async function obtenerSesionActual() {
    if (!supabaseClient) return null;
    try {
        const { data, error } = await supabaseClient.auth.getSession();
        if (error) throw error;
        return data?.session || null;
    } catch (err) {
        console.warn("No se pudo obtener la sesión actual:", err);
        return null;
    }
}

export function irALogin() { window.location.href = RUTAS.login; }

// Devuelve true si hay sesión; si no, avisa (opcional) y manda al login.
export function exigirLogin(mensaje) {
    if (estaLogueado()) return true;
    if (mensaje) alert(mensaje);
    irALogin();
    return false;
}

// Sesión del ciudadano que muestra la app; null si venció o es de otra cuenta
export async function sesionCiudadano() {
    const sesion = await obtenerSesionActual();
    return sesion && String(sesion.user?.email || '').toLowerCase() === emailUsuarioApp() ? sesion : null;
}

// En la app cierra todo (ciudadano y administrador); en el panel, solo la del administrador
export async function cerrarSesionGlobal() {
    if (supabaseClient) {
        try {
            await supabaseClient.auth.signOut();
        } catch (e) {
            console.warn("Error al cerrar sesión en Supabase:", e);
        }
    }
    if (!esPaginaAdmin) {
        try { await obtenerClienteAdmin()?.auth.signOut({ scope: 'local' }); } catch (e) { /* no había sesión de panel */ }
        localStorage.removeItem(CLAVE_USUARIO);
        localStorage.removeItem(CLAVE_SESION_MIJUNTA);
    }
    CLAVES_ADMIN.forEach(k => localStorage.removeItem(k));
}

/* Mensajes en español para los errores más comunes de Supabase Auth */
export function mensajeAuth(error) {
    const m = String((error && error.message) || error || '').toLowerCase();
    if (m.includes('email not confirmed')) return 'Tu correo aún no está activado. Revisa tu bandeja (y spam) o pide un nuevo correo de activación.';
    if (m.includes('invalid login')) return 'Correo o contraseña incorrectos.';
    if (m.includes('already registered') || m.includes('already been registered')) return 'Ese correo ya tiene una cuenta. Inicia sesión o recupera tu contraseña.';
    if (m.includes('rate limit') || m.includes('too many') || m.includes('security purposes')) return 'Pediste muchos correos seguidos. Espera unos minutos e inténtalo de nuevo.';
    if (m.includes('password') && (m.includes('least') || m.includes('weak') || m.includes('short'))) return 'La contraseña es muy débil: usa mínimo 8 caracteres.';
    if (m.includes('valid email') || m.includes('invalid email')) return 'Escribe un correo válido.';
    if (m.includes('failed to fetch') || m.includes('network')) return 'Sin conexión a internet. Inténtalo de nuevo.';
    return (error && error.message) || 'Ocurrió un error. Inténtalo de nuevo.';
}

/* ---------- Ciudadano: cuenta (devuelven { error } en fallos esperados) ---------- */
export async function iniciarSesion(email, password) {
    if (!supabaseClient) return { error: new Error('Sin conexión con Supabase.') };
    email = String(email || '').trim().toLowerCase();
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) return { error: new Error(mensajeAuth(error)), sinConfirmar: /not confirmed/i.test(error.message || '') };

    const usuario = { id: data.user.id, nombre: data.user.user_metadata?.nombre || data.user.email, email: data.user.email };
    guardarUsuarioLocal(usuario);
    // El perfil se crea aquí (ya con sesión): al registrarse, con la confirmación de correo activa, aún no hay sesión
    try {
        await supabaseClient.from('usuarios_registrados').upsert({ id: usuario.id, email: usuario.email, nombre: data.user.user_metadata?.nombre || null, edad: parseInt(data.user.user_metadata?.edad, 10) || null }, { ignoreDuplicates: true });
    } catch (e) { /* no bloquea el ingreso */ }
    return { usuario };
}

/* Registro sin contraseña: Supabase crea la cuenta y envía el correo de bienvenida
   (plantillas "Confirm signup" y "Magic Link"). El botón del correo abre auth-callback.html,
   que activa la cuenta y pide crear la contraseña. Si el correo ya tenía cuenta, el mismo
   enlace le permite crear una contraseña nueva. */
export async function registrarUsuario(nombre, email, edad) {
    if (!supabaseClient) return { error: new Error('Sin conexión con Supabase.') };
    email = String(email || '').trim().toLowerCase();
    nombre = String(nombre || '').trim();
    if (!nombre) return { error: new Error('Escribe tu nombre.') };
    if (!(edad >= 13)) return { error: new Error('Para crear una cuenta debes tener 13 años o más.') };
    const options = { shouldCreateUser: true, data: { nombre, edad } };
    if (urlAuthLista()) options.emailRedirectTo = URL_WEB_AUTH;
    const { error } = await supabaseClient.auth.signInWithOtp({ email, options });
    if (error) return { error: new Error(mensajeAuth(error)) };
    return { requiereConfirmar: true };
}

export async function recuperarPassword(email) {
    if (!supabaseClient) return { error: new Error('Sin conexión con Supabase.') };
    email = String(email || '').trim().toLowerCase();
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo: urlAuthLista() ? URL_WEB_AUTH : RUTAS.login });
    return { error: error ? new Error(mensajeAuth(error)) : null };
}

// Reenvía el correo de activación de cuenta
export async function reenviarActivacion(email) {
    if (!supabaseClient) return { error: new Error('Sin conexión con Supabase.') };
    const options = { shouldCreateUser: false };
    if (urlAuthLista()) options.emailRedirectTo = URL_WEB_AUTH;
    const { error } = await supabaseClient.auth.signInWithOtp({ email: String(email || '').trim().toLowerCase(), options });
    return { error: error ? new Error(mensajeAuth(error)) : null };
}

export async function actualizarPasswordUsuario(nuevoPassword) {
    if (!supabaseClient) return { local: true };
    const { error } = await supabaseClient.auth.updateUser({ password: nuevoPassword });
    if (error) throw error;
    return { local: false };
}

// Guarda el perfil en el celular y lo sincroniza con Supabase (si la columna municipio no existe, reintenta sin ella).
// Devuelve true solo si quedó guardado en el servidor.
export async function guardarPerfilUsuario(usuario) {
    guardarUsuarioLocal(usuario);
    if (!supabaseClient || !usuario.id) return false;
    try {
        const base = { id: usuario.id, email: usuario.email, nombre: usuario.nombre, edad: usuario.edad, barrio: usuario.barrio };
        const discapacidad = 'discapacidad' in usuario
            ? { discapacidad: usuario.discapacidad || null, tipos_discapacidad: usuario.tipos_discapacidad || null, autoriza_dato_sensible: !!usuario.autoriza_dato_sensible }
            : {};
        const { error: errMun } = await supabaseClient.from('usuarios_registrados').upsert({ ...base, municipio: usuario.municipio, ...discapacidad });
        if (!errMun) return true;
        console.warn('Perfil completo no guardado, se reintenta con lo básico:', errMun.message);
        const { error } = await supabaseClient.from('usuarios_registrados').upsert(base);
        return !error;
    } catch (err) {
        console.error("Error al sincronizar datos de usuario en Supabase:", err);
        return false;
    }
}

// Perfil guardado en Supabase (para llenar el formulario si se completó en otro celular)
export async function leerPerfilUsuario() {
    const id = datosUsuarioApp().id;
    if (!supabaseClient || !id) return null;
    try {
        const { data } = await supabaseClient.from('usuarios_registrados')
            .select('edad, barrio, municipio, discapacidad, tipos_discapacidad, autoriza_dato_sensible, nombre_responsable, correo_responsable, autorizacion_responsable_at').eq('id', id).maybeSingle();
        return data || null;
    } catch (e) { return null; }
}

/* ---------- Administrador (superadmin y dependencias) ---------- */
// Rol y dependencia viven en la tabla profiles
export async function validarPermisosAdministrativos(userId) {
    const db = obtenerClienteAdmin();
    if (!db || !userId) return null;
    try {
        const { data, error } = await db
            .from('profiles')
            .select('rol, dependencia')
            .eq('id', userId)
            .single();

        if (error || !data) return null;
        return data;
    } catch (err) {
        console.warn("Error al validar permisos de administrador:", err);
        return null;
    }
}

// El panel actualiza la dependencia si el superadmin la cambió desde el servidor
export const guardarDependenciaAdmin = dependencia => localStorage.setItem('userDependencia', dependencia);

export const datosAdminApp = () => ({
    rol: (localStorage.getItem('userRole') || '').toLowerCase(),
    dependencia: (localStorage.getItem('userDependencia') || '').toLowerCase(),
    email: localStorage.getItem('userEmail') || ''
});

/* Login administrativo único: solo admin-login.html. Devuelve { error: 'mensaje' } o { rol, dependencia, email }. */
export async function iniciarSesionAdministrativo(emailCrudo, password) {
    const db = obtenerClienteAdmin();
    if (!db) return { error: "Error de conexión con Supabase." };
    const email = String(emailCrudo || '').trim().toLowerCase();

    // 1. Autenticación
    const { data: authData, error: authError } = await db.auth.signInWithPassword({ email, password });
    if (authError || !authData || !authData.user) return { error: "Acceso denegado: Credenciales incorrectas." };

    return completarAccesoAdministrativo(authData.user);
}

/* Pasos 2 a 4 del acceso administrativo, con una sesión ya iniciada.
   Lo usan el login de este proyecto y sso.html (acceso único desde territoriocivico.com/acceso). */
export async function completarAccesoAdministrativo(usuario) {
    const db = obtenerClienteAdmin();
    if (!db || !usuario) return { error: "No hay una sesión válida." };
    const email = String(usuario.email || '').trim().toLowerCase();

    // 2. Permisos: la tabla usuarios_panel manda (es la que administra el superadmin).
    //    profiles es opcional: las cuentas que ya existían (correo personal o de la empresa)
    //    se agregan al panel sin perfil.
    const perfil = await validarPermisosAdministrativos(usuario.id);
    const { data: panel } = await db
        .from('usuarios_panel')
        .select('activo, dependencia')
        .eq('email', email)
        .maybeSingle();

    if (panel && panel.activo === false) {
        await db.auth.signOut();
        return { error: "Tu cuenta está desactivada. Contacta al administrador del sistema." };
    }
    if (!perfil && !panel) {
        await db.auth.signOut();
        return { error: "Tu usuario no está autorizado como administrador." };
    }

    // 3. Rol y dependencia: primero lo asignado en el panel, si no, lo del perfil
    let rol = (perfil && perfil.rol) || 'admin';
    let dependencia = (perfil && perfil.dependencia) || '';
    if (panel && panel.dependencia) {
        dependencia = panel.dependencia;
        if (dependencia === 'superadmin') rol = 'superadmin';
    }

    // 4. Datos que lee el panel
    localStorage.setItem('userRole', rol);
    localStorage.setItem('userDependencia', dependencia);
    localStorage.setItem('userEmail', email);
    return { rol, dependencia, email };
}