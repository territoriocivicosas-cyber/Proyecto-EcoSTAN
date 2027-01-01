// Sube este número cada vez que cambies archivos de la app,
// así el navegador sabe que debe reemplazar la caché vieja.
const CACHE_NAME = 'ecostan-store-v27';

const ARCHIVOS_PARA_CACHE = [
  '/',
  '/index.html',
  '/home.html',
  '/estilos.css',
  '/app.js',
  '/banners-config.js',
  '/manifest.json',
  '/logo.png',

  // core
  '/core/supabaseClient.js',
  '/core/authService.js',
  '/core/utils.js',
  '/core/ver-clave.js',
  '/core/navigation.js',
  '/core/notifications.js',
  '/core/views.js',
  '/core/cuenta.js',
  '/core/firebase-web.js',
  '/core/avisos-web.js',

  // módulos (cada uno con su HTML, CSS y JS)
  '/modules/auth/login.html',
  '/modules/auth/auth.js',
  '/modules/collections/collections.html',
  '/modules/collections/collections.css',
  '/modules/collections/collections.js',
  '/modules/collections/planb-reciclaje.js',
  '/modules/collections/recicladores-proximamente.js',
  '/core/proximamente.js',
  '/modules/ciudadania/ciudadania.html',
  '/modules/ciudadania/ciudadania.css',
  '/modules/ciudadania/ciudadania.js',
  '/modules/juntas/juntas.js',
  '/modules/juntas/mi-junta.js',
  '/modules/juntas/datos.js',
  '/modules/juntas/juntas.css',
  '/modules/map_routing/map.html',
  '/modules/map_routing/map.css',
  '/modules/map_routing/map.js',
  '/modules/rewards/rewards.html',
  '/modules/rewards/rewards.css',
  '/modules/rewards/rewards.js',
  '/modules/education/education.html',
  '/modules/education/education.css',
  '/modules/education/education.js',
  '/modules/banners/banners.html',
  '/modules/banners/banners.css',
  '/modules/banners/banners.js'
];

/* ==========================================
   INSTALACIÓN: precarga los archivos propios
========================================== */
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      // Si un archivo falla al cachear, no tumba la instalación
      // completa de los demás (antes cache.addAll fallaba todo o nada).
      return Promise.all(
        ARCHIVOS_PARA_CACHE.map((url) =>
          cache.add(url).catch((err) => console.warn('No se pudo cachear', url, err))
        )
      );
    }).then(() => self.skipWaiting()) // activa esta versión nueva de inmediato
  );
});

/* ==========================================
   ACTIVACIÓN: borra cachés viejas y toma el control
========================================== */
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((nombres) =>
      Promise.all(
        nombres
          .filter((nombre) => nombre !== CACHE_NAME)
          .map((nombre) => caches.delete(nombre))
      )
    ).then(() => self.clients.claim()) // controla las pestañas ya abiertas, sin esperar a que las cierren
  );
});

/* ==========================================
   FETCH: solo cachea GET de tu propio dominio.
   Todo lo demás (Supabase, Leaflet, CDNs, POST, etc.)
   pasa derecho a la red, sin que el service worker lo toque.
   Estrategia "red primero": si hay conexión siempre se usa la versión más
   reciente de tus archivos (así no dependes de acordarte de subir CACHE_NAME
   en cada cambio); la caché solo se usa cuando no hay conexión.
========================================== */
self.addEventListener('fetch', (e) => {
  const { request } = e;

  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) {
    return;
  }

  e.respondWith(
    fetch(request)
      .then((respuesta) => {
        if (respuesta && respuesta.ok) {
          const copia = respuesta.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copia));
        }
        return respuesta;
      })
      .catch(() => caches.match(request))
  );
});

/* ==========================================
   AVISOS (push de Firebase en la página web)
   Se muestran aunque EcoSTAN esté cerrado. Los activa core/avisos-web.js.
========================================== */
self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch (err) { /* aviso sin contenido legible */ }
  const datos = p.data || {};
  const aviso = {
    id: 'push-' + (p.fcmMessageId || Date.now()),
    titulo: p.notification?.title || 'EcoSTAN',
    mensaje: p.notification?.body || '',
    datos
  };
  const opciones = { body: aviso.mensaje, icon: '/logo.png', data: datos };
  if (datos.reporte_id) { opciones.tag = `${datos.tabla_origen}-${datos.reporte_id}`; opciones.renotify = true; }   // un solo aviso por reporte
  e.waitUntil(Promise.all([
    self.registration.showNotification(aviso.titulo, opciones),
    self.clients.matchAll({ type: 'window' }).then((v) => v.forEach((c) => c.postMessage({ tipo: 'aviso-recibido', aviso })))
  ]));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const datos = e.notification.data || {};
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ventanas) => {
    const abierta = ventanas.find((v) => /\/home(\.html)?$/.test(new URL(v.url).pathname));
    if (abierta) { abierta.postMessage({ tipo: 'aviso-tocado', datos }); return abierta.focus(); }
    return self.clients.openWindow('/home.html?aviso=' + encodeURIComponent(JSON.stringify(datos)));
  }));
});
