/* ==========================================
   core/cuenta.js
   Edad y cuentas de menores.
   - Menos de 13: no puede tener cuenta.
   - De 13 a 17: la cuenta queda en pausa hasta que el acudiente autorice con un código
     que llega a su correo (Edge Function autorizacion-menor).
   - 18 o más: uso normal.
   Aquí solo se muestran u ocultan pantallas; quien de verdad lo hace cumplir es la base de
   datos (reglas "eco edad" en Supabase).
========================================== */
import { supabaseClient } from './supabaseClient.js';
import { cerrarSesionGlobal, datosUsuarioApp, estaLogueado, guardarUsuarioLocal, irALogin, leerPerfilUsuario } from './authService.js';
import { mostrarToast } from './utils.js';
import { bloquearSeccion, cerrarMenu } from './navigation.js';

export const EDAD_MINIMA = 13;
export const CORREO_AYUDA = 'contacto@territoriocivico.com';

export const esMenor = (u = datosUsuarioApp()) => Number(u.edad) > 0 && Number(u.edad) < 18;

// Lo que un menor no puede abrir, aunque su acudiente ya lo haya autorizado
const SECCIONES_SOLO_ADULTOS = ['reporte-retirar-residuo', 'reporte-reciclaje-ciclogo', 'reporte-ciudadania-activa', 'mis-propuestas-ca', 'mi-junta'];

/* ---------- Autorización del acudiente ---------- */
export async function llamarAutorizacion(cuerpo) {
    const { data, error } = await supabaseClient.functions.invoke('autorizacion-menor', { body: cuerpo });
    if (error) {
        let msg = 'No se pudo completar. Revisa tu conexión.';
        try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) {}
        throw new Error(msg);
    }
    if (data && data.error) throw new Error(data.error);
    return data;
}

/* ---------- Estado de la cuenta ---------- */
// Trae del servidor edad, barrio y autorización. Sin conexión se usa lo último guardado en el celular.
async function sincronizarCuenta() {
    const espera = new Promise(r => setTimeout(() => r(null), 6000));
    const p = await Promise.race([leerPerfilUsuario(), espera]);
    const u = datosUsuarioApp();
    if (!p) return { usuario: u, conServidor: false };
    ['edad', 'barrio', 'municipio'].forEach(k => { if (p[k]) u[k] = p[k]; });
    u.autorizado = !!p.autorizacion_responsable_at;
    guardarUsuarioLocal(u);
    return { usuario: u, conServidor: true };
}

/* ---------- Ventana que no se puede cerrar hasta resolverla ---------- */
function ventana(html) {
    document.getElementById('modalCuenta')?.remove();
    const fondo = document.createElement('div');
    fondo.id = 'modalCuenta';
    fondo.className = 'modal-politicas activo';
    fondo.innerHTML = `<div class="modal-politicas-contenido mc-caja" role="dialog" aria-modal="true" aria-labelledby="mcTitulo">${html}
        <p class="mc-error" id="mcError" role="alert"></p>
        <button type="button" class="mc-salir" id="mcSalir">Cerrar sesión</button></div>`;
    document.body.appendChild(fondo);
    fondo.querySelector('#mcSalir').onclick = async () => { await cerrarSesionGlobal(); irALogin(); };
    return fondo;
}
const el = id => document.getElementById(id);
const error = t => { el('mcError').textContent = t || ''; };

function pedirEdad() {
    ventana(`<h3 id="mcTitulo">¿Cuántos años tienes?</h3>
        <p>La necesitamos para saber qué puedes usar en EcoSTAN. Solo te la pedimos una vez.</p>
        <form id="mcForm" class="mc-form">
            <label>Tu edad<input type="number" id="mcEdad" inputmode="numeric" min="1" max="120" required></label>
            <button type="submit" class="primary-btn">Continuar</button>
        </form>`);
    el('mcForm').onsubmit = async e => {
        e.preventDefault();
        const edad = parseInt(el('mcEdad').value, 10);
        const boton = e.target.querySelector('button');
        if (!(edad > 0 && edad <= 120)) { error('Escribe tu edad en números.'); return; }
        if (edad < EDAD_MINIMA) { avisoMenorDe13(); return; }
        boton.disabled = true; error('');
        const u = datosUsuarioApp();
        const { error: falla } = await supabaseClient.from('usuarios_registrados').upsert({ id: u.id, email: u.email, nombre: u.nombre, edad });
        if (falla) { boton.disabled = false; error('No se pudo guardar. Revisa tu conexión e inténtalo de nuevo.'); return; }
        guardarUsuarioLocal({ ...u, edad });
        window.location.reload();
    };
    el('mcEdad').focus();
}

function avisoMenorDe13() {
    ventana(`<h3 id="mcTitulo">EcoSTAN es desde los ${EDAD_MINIMA} años</h3>
        <p>Todavía no puedes usar una cuenta propia. Pídele a tu mamá, tu papá o tu acudiente que cree la suya y participen juntos.</p>`);
}

function pedirAutorizacion() {
    ventana(`<h3 id="mcTitulo">Tu cuenta está en pausa</h3>
        <p>Como tienes menos de 18 años, un adulto responsable debe autorizarte. Le enviaremos un código a su correo; pídeselo y escríbelo aquí.</p>
        <form id="mcForm" class="mc-form">
            <label>Nombre completo del adulto<input type="text" id="mcNombre" minlength="3" maxlength="120" autocomplete="off" required></label>
            <label>¿Qué es de ti?<select id="mcParentesco" required><option value="">Selecciona...</option>
                <option value="madre">Madre</option><option value="padre">Padre</option>
                <option value="tutor">Tutor(a) legal</option><option value="otro">Otro responsable</option></select></label>
            <label>Correo del adulto<input type="email" id="mcCorreo" maxlength="160" autocomplete="off" required></label>
            <button type="submit" class="primary-btn" id="mcEnviar">Enviar código a su correo</button>
        </form>
        <form id="mcFormCodigo" class="mc-form" hidden>
            <label>Código de 6 números<input type="text" id="mcCodigo" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required></label>
            <small>Vence en 15 minutos. Si no llega, revisen la carpeta de spam.</small>
            <button type="submit" class="primary-btn">Activar mi cuenta</button>
        </form>`);
    el('mcForm').onsubmit = async e => {
        e.preventDefault(); error('');
        const b = el('mcEnviar'); b.disabled = true; b.textContent = 'Enviando...';
        try {
            await llamarAutorizacion({ accion: 'enviar', nombre: el('mcNombre').value.trim(), parentesco: el('mcParentesco').value, correo: el('mcCorreo').value.trim().toLowerCase() });
            el('mcFormCodigo').hidden = false; el('mcCodigo').focus();
            b.textContent = 'Volver a enviar el código';
        } catch (err) { error(err.message); b.textContent = 'Enviar código a su correo'; }
        b.disabled = false;
    };
    el('mcFormCodigo').onsubmit = async e => {
        e.preventDefault(); error('');
        const codigo = el('mcCodigo').value.replace(/\D/g, ''), b = e.target.querySelector('button');
        if (codigo.length !== 6) { error('El código tiene 6 números.'); return; }
        b.disabled = true;
        try {
            await llamarAutorizacion({ accion: 'verificar', codigo });
            guardarUsuarioLocal({ ...datosUsuarioApp(), autorizado: true });
            window.location.reload();
        } catch (err) { error(err.message); b.disabled = false; }
    };
}

function aplicarLimitesMenor() {
    document.body.classList.add('cuenta-menor');   // estilos.css oculta lo marcado con .solo-adultos
    const avisar = () => { cerrarMenu(); mostrarToast('Esta opción es solo para mayores de 18 años.'); };
    SECCIONES_SOLO_ADULTOS.forEach(s => bloquearSeccion(s, avisar));
    window.abrirMiJunta = avisar;
    window.canjearEnCicloGo = avisar;
}

// Se llama al abrir la app. Devuelve false si la cuenta está en pausa (no se carga nada más).
export async function prepararCuenta() {
    if (!estaLogueado() || !supabaseClient) return true;
    const { usuario, conServidor } = await sincronizarCuenta();
    const edad = Number(usuario.edad) || 0;
    if (!edad) {
        if (conServidor) { pedirEdad(); return false; }
        return true;   // sin conexión no se puede guardar la edad: se pregunta la próxima vez
    }
    if (edad < EDAD_MINIMA) { avisoMenorDe13(); return false; }
    if (!esMenor(usuario)) return true;
    if (!usuario.autorizado) { pedirAutorizacion(); return false; }
    aplicarLimitesMenor();
    return true;
}
