/* ==========================================
   modules/juntas/juntas.js
   Invitación a la Junta de Acción Comunal del barrio.
   - Se ofrece al guardar los datos personales, o al abrir la app si quedó pendiente.
   - La base de datos decide si se muestra: una invitación, máximo un recordatorio,
     y otra vez cuando la junta del barrio ya esté disponible.
   La sección "Mi junta" está en mi-junta.js.
========================================== */
import { supabaseClient } from '../../core/supabaseClient.js';
import { esMenor } from '../../core/cuenta.js';
import { obtenerSesionActual } from '../../core/authService.js';
import { escaparHtml, mostrarToast, registrarErrorApp } from '../../core/utils.js';
import { hayModalObligatorioAbierto, mostrarSeccion, registrarCapaCerrable } from '../../core/navigation.js';
import { consultarInvitacion, responderInvitacion } from './datos.js';
import { iniciarMiJunta } from './mi-junta.js';

const ventana = () => document.getElementById('modalJunta');
const cerrar = () => ventana()?.remove();

function invitar(inv) {
    const barrio = `<b>${escaparHtml(inv.barrio)}</b>`;
    const fondo = document.createElement('div');
    fondo.id = 'modalJunta';
    fondo.className = 'modal-politicas activo';
    fondo.innerHTML = `<div class="modal-politicas-contenido" role="dialog" aria-modal="true" aria-labelledby="tituloJunta">
        <h3 id="tituloJunta">${inv.junta ? 'Tu junta ya está en EcoSTAN' : 'Participa en tu junta'}</h3>
        <p>${inv.junta
            ? `<b>${escaparHtml(inv.junta)}</b>, la junta de tu barrio ${barrio}, ya está disponible. ¿Quieres participar y ver sus avisos, reuniones y eventos?`
            : `Pronto las juntas de acción comunal van a poder avisarte de reuniones, eventos y decisiones de tu barrio. ¿Te gustaría que la de ${barrio} estuviera aquí?`}</p>
        <p><small>Guardaremos tu respuesta y tu barrio para avisarte y para saber cuántos vecinos quieren participar. La junta solo ve tus datos si tú envías la solicitud de afiliación. Puedes cambiar tu respuesta en "Mi junta".</small></p>
        <div class="modal-botones jt-botones">
            <button type="button" class="primary-btn" data-r="si">${inv.junta ? 'Sí, quiero participar' : 'Sí, avísame'}</button>
            <button type="button" class="jt-btn" data-r="despues">Más tarde</button>
            <button type="button" class="jt-btn" data-r="no">No, gracias</button></div></div>`;
    const botones = [...fondo.querySelectorAll('button')];
    botones.forEach(b => {
        b.onclick = async () => {
            botones.forEach(x => { x.disabled = true; });
            try {
                const r = await responderInvitacion(b.dataset.r);
                cerrar();
                if (b.dataset.r !== 'si') return;
                if (r.junta_id) mostrarSeccion('mi-junta', true);
                else mostrarToast('¡Gracias! Te avisaremos cuando tu junta esté disponible.');
            } catch (e) {
                registrarErrorApp('juntas', e);
                mostrarToast('No se pudo guardar tu respuesta. Revisa tu conexión.');
                botones.forEach(x => { x.disabled = false; });
            }
        };
    });
    document.body.appendChild(fondo);
    botones[0].focus();
}

// Si algo falla, no molesta al ciudadano.
export async function ofrecerJunta() {
    try {
        if (!supabaseClient || esMenor() || hayModalObligatorioAbierto() || ventana() || !(await obtenerSesionActual())) return;
        const inv = await consultarInvitacion();
        if (inv?.mostrar && !hayModalObligatorioAbierto() && !ventana()) invitar(inv);
    } catch (e) { registrarErrorApp('juntas', e); }
}

export function iniciarJuntas() {
    registrarCapaCerrable({ estaAbierta: () => !!ventana(), cerrar });
    iniciarMiJunta();
}
