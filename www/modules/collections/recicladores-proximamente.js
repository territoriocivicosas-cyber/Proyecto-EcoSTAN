/* ==========================================
   modules/collections/recicladores-proximamente.js
   "Entregar a recicladores" (CicloGo) todavía no está abierto al público.
   - La tarjeta del menú (collections.html) muestra la insignia "Próximamente".
   - Cualquier intento de abrir el formulario (menú, notificaciones, mapa) abre en su
     lugar una ventana con "Saber más" y "Quiero participar".
   - "Quiero participar" guarda un contacto en la tabla interesados_recicladores,
     que el panel muestra en Operación de recicladores > Quiero participar.
   Para abrir la función: CICLOGO_ACTIVO = true en core/proximamente.js y quitar la
   insignia y la clase rp-bloqueada de la tarjeta en collections.html.
========================================== */
import { supabaseClient } from '../../core/supabaseClient.js';
import { datosUsuarioApp } from '../../core/authService.js';
import { escaparHtml, mostrarToast, registrarErrorApp } from '../../core/utils.js';
import { bloquearSeccion } from '../../core/navigation.js';
import { CICLOGO_ACTIVO, abrirProximamente, cerrarProximamente } from '../../core/proximamente.js';

const SECCION = 'reporte-reciclaje-ciclogo';

const PERFILES = [
    ['reciclador', 'Soy reciclador(a) de oficio'],
    ['asociacion', 'Represento una asociación o ECA'],
    ['ciudadano', 'Soy ciudadano(a) y quiero entregar material'],
    ['empresa', 'Represento una empresa o conjunto residencial'],
    ['otro', 'Otro']
];
const MUNICIPIOS = ['Bucaramanga', 'Floridablanca', 'Girón', 'Piedecuesta', 'Otro'];

export function abrirRecicladoresProx() {
    abrirProximamente(`
        <span class="rp-insignia">Próximamente</span>
        <h3>Entregar a recicladores</h3>
        <p>Muy pronto podrás publicar tu material reciclable y un reciclador verificado de CicloGo pasará por él.</p>
        <div class="rp-botones">
            <button type="button" class="secondary-btn" onclick="saberMasRecicladores()">Saber más</button>
            <button type="button" class="primary-btn" onclick="quieroParticiparRecicladores()">Quiero participar</button>
        </div>`);
}

export function saberMasRecicladores() {
    abrirProximamente(`
        <span class="rp-insignia">Próximamente</span>
        <h3>No venimos a quitarte tu trabajo</h3>
        <p class="rp-destacado">Venimos a facilitarlo con tecnología.</p>
        <ul class="rp-lista">
            <li><b>Recicladores de oficio:</b> reciben avisos de material limpio y separado cerca de su ruta, sin intermediarios.</li>
            <li><b>Ciudadanos:</b> entregan su material a una persona verificada, en el horario que les sirve.</li>
            <li><b>Todos ganan:</b> más material aprovechado y menos residuos en la calle.</li>
        </ul>
        <p>Estamos trabajando con recicladores y asociaciones de la región para lanzarlo. Si quieres ser parte desde el comienzo, déjanos tus datos.</p>
        <div class="rp-botones">
            <button type="button" class="secondary-btn" onclick="abrirRecicladoresProx()">← Volver</button>
            <button type="button" class="primary-btn" onclick="quieroParticiparRecicladores()">Quiero participar</button>
        </div>`);
}

export function quieroParticiparRecicladores() {
    const u = datosUsuarioApp();
    const nombre = u.nombre && u.nombre !== u.email ? u.nombre : '';
    abrirProximamente(`
        <h3>Quiero participar</h3>
        <p>Te contactaremos cuando abramos la función en tu municipio.</p>
        <form id="formRecicladoresProx" class="rp-form" onsubmit="enviarInteresRecicladores(event)">
            <label>Nombre completo *<input type="text" id="rpNombre" required minlength="2" maxlength="120" value="${escaparHtml(nombre)}" autocomplete="name"></label>
            <label>Celular o WhatsApp *<input type="tel" id="rpTelefono" required minlength="7" maxlength="30" inputmode="tel" autocomplete="tel" placeholder="Ej: 300 123 4567"></label>
            <label>Correo<input type="email" id="rpCorreo" maxlength="160" value="${escaparHtml(u.email || '')}" autocomplete="email"></label>
            <label>¿Cómo quieres participar? *<select id="rpPerfil" required><option value="">Seleccione...</option>${PERFILES.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
            <label>Municipio<select id="rpMunicipio"><option value="">Seleccione...</option>${MUNICIPIOS.map(m => `<option>${m}</option>`).join('')}</select></label>
            <label>Mensaje (opcional)<textarea id="rpMensaje" rows="3" maxlength="1000" placeholder="Cuéntanos qué materiales manejas, tu zona o cómo te gustaría participar."></textarea></label>
            <label class="rp-check"><input type="checkbox" id="rpAcepta" required><span>Autorizo que me contacten para este programa y el tratamiento de mis datos según la Política de Tratamiento de Datos Personales.</span></label>
            <button type="submit" class="primary-btn" id="rpEnviar">Enviar</button>
        </form>`);
    setTimeout(() => document.getElementById(nombre ? 'rpTelefono' : 'rpNombre')?.focus(), 50);
}

export async function enviarInteresRecicladores(event) {
    event.preventDefault();
    const val = id => (document.getElementById(id)?.value || '').trim();
    const btn = document.getElementById('rpEnviar');
    const telefono = val('rpTelefono');
    if (telefono.replace(/\D/g, '').length < 7) { mostrarToast('Escribe un número de contacto válido.'); return; }
    if (!supabaseClient) { mostrarToast('Sin conexión. Inténtalo de nuevo.'); return; }
    if (btn) { btn.disabled = true; btn.textContent = 'Enviando...'; }
    const fila = {
        nombre: val('rpNombre'),
        telefono,
        correo: val('rpCorreo').toLowerCase() || null,
        perfil: val('rpPerfil'),
        municipio: val('rpMunicipio') || null,
        mensaje: val('rpMensaje') || null,
        acepta_contacto: !!document.getElementById('rpAcepta')?.checked
    };
    try {
        // Sin .select(): el ciudadano puede registrar su interés pero no leer la tabla
        const { error } = await supabaseClient.from('interesados_recicladores').insert(fila);
        if (error) throw error;
        abrirProximamente(`
            <div class="rp-ok">✅</div>
            <h3>¡Gracias, ${escaparHtml(fila.nombre.split(' ')[0])}!</h3>
            <p>Recibimos tus datos. Te escribiremos cuando "Entregar a recicladores" esté disponible en tu zona.</p>
            <div class="rp-botones"><button type="button" class="primary-btn" onclick="cerrarProximamente()">Listo</button></div>`);
    } catch (e) {
        registrarErrorApp('interesados_recicladores', e);
        mostrarToast('No se pudo enviar. Revisa tu conexión e inténtalo de nuevo.');
        if (btn) { btn.disabled = false; btn.textContent = 'Enviar'; }
    }
}

if (!CICLOGO_ACTIVO) bloquearSeccion(SECCION, abrirRecicladoresProx);

Object.assign(window, {
    abrirRecicladoresProx, cerrarRecicladoresProx: cerrarProximamente, saberMasRecicladores,
    quieroParticiparRecicladores, enviarInteresRecicladores
});
