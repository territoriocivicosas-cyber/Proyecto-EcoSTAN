/* ==========================================
   core/ver-clave.js
   Agrega el ojito 👁 a todos los campos de contraseña o PIN de la página para ver lo que se escribe.
   También funciona con los formularios que se dibujan después (ventanas del panel).
========================================== */
const svg = trazo => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${trazo}</svg>`;
const OJO = svg('<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>');
const OJO_TACHADO = svg('<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/>');

function ponerOjito(campo) {
    campo.dataset.ojito = '1';
    const teniaFoco = document.activeElement === campo;
    const caja = document.createElement('span');
    caja.style.cssText = 'position:relative;display:block;flex:1;width:100%;min-width:0;';
    campo.replaceWith(caja);
    caja.appendChild(campo);
    campo.style.width = '100%';
    campo.style.paddingRight = '46px';
    if (campo.style.textAlign === 'center') campo.style.paddingLeft = '46px';   // el PIN sigue centrado

    const boton = document.createElement('button');
    boton.type = 'button';
    boton.style.cssText = 'position:absolute;right:0;top:0;bottom:0;width:46px;margin:0;padding:0;border:0;background:none;box-shadow:none;color:#4b5563;cursor:pointer;display:flex;align-items:center;justify-content:center;';
    const que = campo.inputMode === 'numeric' ? 'PIN' : 'contraseña';
    const pintar = () => {
        const visible = campo.type === 'text';
        boton.innerHTML = visible ? OJO_TACHADO : OJO;
        boton.setAttribute('aria-label', `${visible ? 'Ocultar' : 'Mostrar'} ${que}`);
    };
    boton.onclick = () => { campo.type = campo.type === 'password' ? 'text' : 'password'; pintar(); };
    pintar();
    caja.appendChild(boton);
    if (teniaFoco) campo.focus();
}

const revisar = () => document.querySelectorAll('input[type="password"]:not([data-ojito])').forEach(ponerOjito);
revisar();
new MutationObserver(revisar).observe(document.body, { childList: true, subtree: true });
