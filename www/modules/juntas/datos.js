/* ==========================================
   modules/juntas/datos.js
   Datos de la junta comunal. Hay dos bases separadas:
   - EcoSTAN guarda si el vecino quiere participar.
   - MiJunta guarda los avisos, eventos, actas y afiliados de cada junta.
   El vecino usa una sola cuenta: conectarMiJunta() cambia su sesión de EcoSTAN por una de MiJunta
   (función entrar-desde-ecostan) solo si ya dijo que sí. Lo que puede ver lo decide MiJunta (RLS).
========================================== */
import { supabaseClient } from '../../core/supabaseClient.js';
import { CLAVE_SESION_MIJUNTA, emailUsuarioApp, obtenerSesionActual } from '../../core/authService.js';

const MIJUNTA_URL = 'https://lkgunzxiqjqandnvsxrd.supabase.co';
const MIJUNTA_KEY = 'sb_publishable_93YERoKzWf4NC06Cr7wVPg_0CCJ2zCl';

export async function pedir(consulta) {
    const { data, error } = await consulta;
    if (error) throw error;
    return data;
}

/* ---------- EcoSTAN ---------- */
export const consultarInvitacion = () => pedir(supabaseClient.rpc('mi_invitacion_junta'));
export const responderInvitacion = r => pedir(supabaseClient.rpc('responder_invitacion_junta', { p_respuesta: r }));

/* ---------- MiJunta ---------- */
let cliente = null;
export const mijunta = () => cliente ||= window.supabase.createClient(MIJUNTA_URL, MIJUNTA_KEY,
    { auth: { storageKey: CLAVE_SESION_MIJUNTA, detectSessionInUrl: false } });

export async function conectarMiJunta() {
    const auth = mijunta().auth;
    const { data: { session } } = await auth.getSession();
    if (session && session.user.email?.toLowerCase() === emailUsuarioApp()) return session.user;
    if (session) await auth.signOut({ scope: 'local' });   // en este celular entró otra persona

    const ecostan = await obtenerSesionActual();
    if (!ecostan) throw new Error('Tu sesión venció. Vuelve a ingresar a EcoSTAN.');
    const r = await fetch(`${MIJUNTA_URL}/functions/v1/entrar-desde-ecostan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: MIJUNTA_KEY },
        body: JSON.stringify({ token: ecostan.access_token })
    });
    const cuerpo = await r.json().catch(() => ({}));
    if (!r.ok || !cuerpo.pase) throw new Error(cuerpo.error || 'La conexión con tu junta no está disponible por ahora.');
    const { user } = await pedir(auth.verifyOtp({ token_hash: cuerpo.pase, type: 'magiclink' }));
    return user;
}

export function mensajeError(e) {
    const m = String(e?.message || e);
    if (e?.code === '23505') {
        return /una_junta|doc_junta/.test(m)
            ? 'Ese documento ya está en el libro de afiliados. Pide a la directiva tu código de acceso y escríbelo en "Ya soy afiliado".'
            : 'Ya habías enviado tu solicitud.';
    }
    if (/failed to fetch|network/i.test(m)) return 'Sin conexión a internet. Inténtalo de nuevo.';
    if (/row-level security|permission denied/i.test(m)) return 'No tienes permiso para hacer esto.';
    return m;
}
