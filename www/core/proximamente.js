/* ==========================================
   core/proximamente.js
   Interruptores de las funciones que aún no están abiertas al público y la ventana
   "Próximamente" que comparten.
   - CICLOGO_ACTIVO: entrega de material a recicladores (modules/collections/recicladores-proximamente.js)
   - ECOPUNTOS_ACTIVO: saldo, canje en comercios, vencimientos y reglas de EcoPuntos
     (modules/rewards/rewards.js y modules/education/education.js). Mientras esté apagado,
     la Educación Ambiental muestra "hojas" y un árbol de aprendizaje en lugar de EcoPuntos.
   Para abrir una función: poner su interruptor en true (y revisar los textos legales).
   Los estilos .rp-* están en modules/collections/collections.css.
========================================== */
import { registrarCapaCerrable } from './navigation.js';

export const CICLOGO_ACTIVO = false;
export const ECOPUNTOS_ACTIVO = false;

const ID_CAPA = 'capaProximamente';

function capa() {
    let el = document.getElementById(ID_CAPA);
    if (el) return el;
    el = document.createElement('div');
    el.id = ID_CAPA;
    el.className = 'rp-capa';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.addEventListener('click', e => { if (e.target === el) cerrarProximamente(); });
    document.body.appendChild(el);
    return el;
}

// Abre (o reemplaza el contenido de) la ventana. html ya debe venir escapado.
export function abrirProximamente(html) {
    const el = capa();
    el.innerHTML = `<div class="rp-caja"><button type="button" class="rp-cerrar" aria-label="Cerrar" onclick="cerrarProximamente()">✕</button>${html}</div>`;
    el.classList.add('abierta');
}

export function cerrarProximamente() {
    document.getElementById(ID_CAPA)?.classList.remove('abierta');
}

registrarCapaCerrable({
    estaAbierta: () => !!document.getElementById(ID_CAPA)?.classList.contains('abierta'),
    cerrar: cerrarProximamente
});

/* ---------- EcoPuntos: ventana informativa ---------- */
export function abrirEcoPuntosProximamente() {
    abrirProximamente(`
        <span class="rp-insignia">Próximamente</span>
        <h3>EcoPuntos</h3>
        <p>Estamos preparando un programa para reconocer a quienes reciclan bien: entregar tu material a un reciclador verificado sumará <b>EcoPuntos</b> que podrás cambiar por beneficios en comercios de tu barrio.</p>
        <p>Antes de lanzarlo publicaremos sus reglas y te pediremos aceptarlas. Por ahora no se pueden usar ni canjear.</p>
        <p>🎁 Si recibiste <b>EcoPuntos de bienvenida</b> al registrarte, ya están reservados: cuando se habilite el programa se sumarán a tu cuenta.</p>
        <p class="rp-destacado">Mientras tanto: ¡haz crecer tu árbol! 🌳</p>
        <ul class="rp-lista">
            <li>Responde la <b>trivia diaria</b>: +20 hojas 🍃 si aciertas.</li>
            <li>Completa los <b>módulos</b> de la Eco-Academia: cada uno da sus propias hojas.</li>
            <li>Con más hojas tu árbol sube de nivel: Semilla → Brote → Arbusto → Árbol → Bosque.</li>
        </ul>
        <p style="font-size:0.85rem;">Las hojas son un reconocimiento simbólico de tu aprendizaje: no son dinero ni se canjean.</p>
        <div class="rp-botones">
            <button type="button" class="secondary-btn" onclick="cerrarProximamente()">Cerrar</button>
            <button type="button" class="primary-btn" onclick="cerrarProximamente(); mostrarSeccion('educacion')">Ir a aprender</button>
        </div>`);
}

/* ---------- Árbol de aprendizaje (reemplaza el saldo de EcoPuntos mientras no estén activos) ----------
   Las hojas son el total histórico ganado en trivias y módulos (no se gastan ni vencen). */
export const ETAPAS_ARBOL = [
    { desde: 0,   icono: '🌰', nombre: 'Semilla' },
    { desde: 50,  icono: '🌱', nombre: 'Brote' },
    { desde: 150, icono: '🌿', nombre: 'Arbusto' },
    { desde: 300, icono: '🌳', nombre: 'Árbol' },
    { desde: 600, icono: '🌲', nombre: 'Bosque' }
];

export function etapaArbol(hojas) {
    const h = Math.max(0, Number(hojas) || 0);
    let i = 0;
    ETAPAS_ARBOL.forEach((e, k) => { if (h >= e.desde) i = k; });
    const actual = ETAPAS_ARBOL[i], sig = ETAPAS_ARBOL[i + 1] || null;
    const pct = sig ? Math.min(100, Math.round(((h - actual.desde) / (sig.desde - actual.desde)) * 100)) : 100;
    return { ...actual, nivel: i + 1, hojas: h, siguiente: sig, faltan: sig ? sig.desde - h : 0, pct };
}

Object.assign(window, { abrirProximamente, cerrarProximamente, abrirEcoPuntosProximamente });
