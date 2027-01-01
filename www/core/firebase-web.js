/* ==========================================
   core/firebase-web.js
   Datos PÚBLICOS de Firebase para los avisos en la página web (no son claves secretas).
   Se copian de Firebase → Configuración del proyecto:
   - General → Tus apps → app web: apiKey y appId
   - Cloud Messaging → Certificados push web: clave pública (claveVapid)
   Mientras estén vacíos, el botón "Activar avisos" no aparece.
========================================== */
export const FIREBASE_WEB = {
    apiKey: 'AIzaSyC95q9Ug5G-7_ZQGIQ0HCcsXI8RXSjVrGM',
    appId: '1:712791312846:web:102b9b16515e04597c839f',
    projectId: 'ecostan-d4e71',
    messagingSenderId: '712791312846'
};
export const CLAVE_VAPID = 'BPfwcpoZmderUR184e5jLnZLNY3x8t8NguRK97RlCuEP4HYNdtvvCj3yI7gVSb5ROBl5MzbZeUbSC4JuBtYFkhg';
export const avisosWebConfigurados = () => !!(FIREBASE_WEB.apiKey && FIREBASE_WEB.appId && CLAVE_VAPID);
