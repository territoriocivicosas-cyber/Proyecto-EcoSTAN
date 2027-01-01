/* ==========================================
   core/avisos-web.js
   Notificaciones en la PÁGINA WEB (en la app Android las maneja notifications.js con Capacitor).
   El permiso se pide solo cuando la persona toca "Activar avisos".
   sw.js recibe el aviso y lo muestra aunque la página esté cerrada.
========================================== */
import { supabaseClient } from './supabaseClient.js';
import { emailUsuarioApp, estaLogueado } from './authService.js';
import { mostrarToast, registrarErrorApp } from './utils.js';
import { FIREBASE_WEB, CLAVE_VAPID, avisosWebConfigurados } from './firebase-web.js';

const FIREBASE = 'https://www.gstatic.com/firebasejs/10.14.1/';
const esAppNativa = () => !!window.Capacitor?.isNativePlatform?.();
const esIphone = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const esInstalada = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const compatible = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function registrarEquipo() {
    const registro = await navigator.serviceWorker.register(new URL('../sw.js', import.meta.url));
    await navigator.serviceWorker.ready;
    const [{ initializeApp, getApps }, { getMessaging, getToken }] = await Promise.all([
        import(FIREBASE + 'firebase-app.js'), import(FIREBASE + 'firebase-messaging.js')]);
    const app = getApps()[0] || initializeApp(FIREBASE_WEB);
    const token = await getToken(getMessaging(app), { vapidKey: CLAVE_VAPID, serviceWorkerRegistration: registro });
    if (!token) throw new Error('Firebase no entregó el identificador del equipo');
    const { error } = await supabaseClient.rpc('registrar_token_push', { p_token: token, p_email: emailUsuarioApp() });
    if (error) throw error;
    localStorage.setItem('pushTokenActual', token);   // notifications.js lo borra al cerrar sesión
}

export async function activarAvisosWeb() {
    const boton = document.getElementById('btnActivarAvisos');
    if (!compatible()) {
        mostrarToast(esIphone() && !esInstalada()
            ? 'En iPhone, primero toca Compartir → Agregar a inicio. Abre EcoSTAN desde ese ícono y activa los avisos.'
            : 'Este navegador no permite avisos. Prueba con Chrome.');
        return;
    }
    if (boton) boton.disabled = true;
    try {
        const permiso = await Notification.requestPermission();   // debe ser lo primero: iPhone exige que salga del toque
        if (permiso !== 'granted') {
            mostrarToast('No diste permiso. Puedes activarlo en los ajustes del navegador, en el candado junto a la dirección.');
            return;
        }
        await registrarEquipo();
        document.getElementById('tarjetaAvisos')?.remove();
        mostrarToast('¡Listo! Te avisaremos de tus reportes y de tu barrio.');
    } catch (e) {
        registrarErrorApp('avisos-web', e);
        mostrarToast('No se pudieron activar los avisos. Inténtalo de nuevo.');
    } finally { if (boton) boton.disabled = false; }
}

// alRecibir(datos): guarda en la campana lo que llega con la página abierta
export async function iniciarAvisosWeb(alRecibir, alTocar) {
    if (esAppNativa() || !avisosWebConfigurados() || !estaLogueado()) return;
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', e => {
            if (e.data?.tipo === 'aviso-recibido') alRecibir(e.data.aviso);
            if (e.data?.tipo === 'aviso-tocado') alTocar(e.data.datos);
        });
    }
    if (compatible() && Notification.permission === 'granted') {
        // Después de cerrar sesión hay que volver a tocar el botón; si no, solo se renueva el identificador
        if (localStorage.getItem('pushTokenActual')) { registrarEquipo().catch(e => registrarErrorApp('avisos-web', e)); return; }
    }
    if (!compatible() && !(esIphone() && !esInstalada())) return;
    const tarjeta = document.getElementById('tarjetaAvisos');
    if (tarjeta) tarjeta.hidden = false;
}

Object.assign(window, { activarAvisosWeb });
