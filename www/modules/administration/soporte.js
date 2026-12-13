/* ============================================================
   Soporte del superadmin:
   - Errores de la app: agrupa los errores, explica qué significan, qué hacer y quién lo resuelve,
     y lleva un flujo Detectar → Entender → Corregir → Verificar.
   - Ciberseguridad: análisis bajo demanda (función eco_seguridad_analisis) + plan por pilares.
   ============================================================ */

// Catálogo de diagnósticos: patrón del mensaje → explicación en lenguaje sencillo
const DIAGNOSTICOS = [
    { re: /JWT expired|invalid JWT|refresh token|sesi[oó]n venci/i, t: 'Sesión vencida', q: 'El usuario seguía viendo la app como si tuviera sesión, pero su acceso a Supabase había caducado.', h: ['La app ya intenta renovar la sesión sola.', 'Si se repite, pide al usuario cerrar sesión y volver a entrar.'], quien: 'Usuario', grave: 1 },
    { re: /permission denied for (function|table|schema|relation)/i, t: 'Permiso denegado en la base de datos', q: 'La app pidió un dato o una acción que la base de datos no le permite a ese usuario. Casi siempre es porque la consulta llegó sin sesión (como anónimo) o porque falta un permiso (GRANT) para su rol.', h: ['Mira si el usuario tenía sesión (columna Usuario).', 'Si tenía sesión: revisar el permiso de la función o tabla nombrada en el mensaje.', 'Si no tenía: la pantalla debe pedir iniciar sesión antes de consultar.'], quien: 'Desarrollador (Supabase)', grave: 3 },
    { re: /row-level security|violates row level/i, t: 'Regla de seguridad (RLS) bloqueó un guardado', q: 'La base de datos rechazó guardar porque una regla de acceso no lo permite para ese usuario.', h: ['Revisar la política RLS de la tabla nombrada.', 'Confirmar si el usuario debía poder hacerlo (si no, el error es correcto y la pantalla debe ocultar esa opción).'], quien: 'Desarrollador (Supabase)', grave: 3 },
    { re: /Failed to fetch|NetworkError|Load failed|network|ERR_INTERNET|ERR_NAME/i, t: 'Sin conexión o señal débil', q: 'El celular no pudo comunicarse con el servidor. Normalmente es el internet del usuario, no la app.', h: ['Si son pocos casos: descártalo.', 'Si muchos usuarios lo tienen en la misma hora: revisar el estado de Supabase y Cloudflare (posible caída).'], quien: 'Nadie (o el proveedor si es masivo)', grave: 1 },
    { re: /Cannot read propert(y|ies) of (null|undefined)|undefined is not an object|null is not an object/i, t: 'Dato que no había cargado', q: 'Una pantalla intentó usar información que todavía no había llegado (o que vino vacía) y se detuvo.', h: ['Abrir el archivo y la línea que aparecen abajo.', 'Proteger ese punto para que espere el dato o use un valor vacío.', 'Publicar la corrección y verificar que no se repita.'], quien: 'Desarrollador (app)', grave: 2 },
    { re: /is not defined|is not a function|Unexpected token|SyntaxError|Failed to fetch dynamically imported module|Importing a module script failed/i, t: 'Archivos de la app desactualizados o error de código', q: 'El celular mezcló archivos viejos y nuevos después de publicar, o hay un error de programación.', h: ['Si apareció justo después de publicar: subir la versión del service worker (sw.js) para forzar la actualización.', 'Si persiste: revisar el archivo y la línea del detalle.'], quien: 'Desarrollador (app)', grave: 3 },
    { re: /timeout|timed out|AbortError|statement timeout|canceling statement/i, t: 'La consulta tardó demasiado', q: 'El servidor no respondió a tiempo: consulta pesada o red muy lenta.', h: ['Si se repite en la misma pantalla: optimizar la consulta o agregar un índice.'], quien: 'Desarrollador (Supabase)', grave: 2 },
    { re: /429|rate limit|quota|too many requests/i, t: 'Límite de uso alcanzado', q: 'Se superó el número de peticiones permitidas (Supabase, IA o mapas).', h: ['Revisar el consumo del servicio nombrado.', 'Si es la IA o los mapas: esperar o ampliar el plan.'], quien: 'Administrador del sistema', grave: 2 },
    { re: /duplicate key|already exists|unique constraint/i, t: 'Registro repetido', q: 'Se intentó guardar algo que ya existía (por ejemplo, doble toque en un botón).', h: ['Evitar el doble envío desactivando el botón mientras guarda.'], quien: 'Desarrollador (app)', grave: 1 },
    { re: /geolocation|position unavailable|User denied/i, t: 'Ubicación no disponible', q: 'El celular no dio la ubicación (permiso negado o GPS apagado).', h: ['No es una falla: la app debe pedir marcar el lugar en el mapa.'], quien: 'Usuario', grave: 1 }
];
const OTRO = { t: 'Error no clasificado', q: 'Un error poco común. Hay que leer el detalle técnico.', h: ['Abrir el detalle técnico, ubicar el archivo y la línea, y reproducirlo.'], quien: 'Desarrollador', grave: 2 };
const ESTADOS = { nuevo: '🆕 Nuevo', en_revision: '🔎 En revisión', corregido: '🛠️ Corregido', descartado: '🙈 Descartado' };

export function crearErrores(ctx) {
    const { db, esc } = ctx;
    let filas = [], filtro = 'abiertos';
    const diag = m => DIAGNOSTICOS.find(d => d.re.test(m || '')) || OTRO;
    const firma = e => String(e.mensaje || '').replace(/https?:\/\/\S+/g, '').replace(/\d+/g, '#').trim().slice(0, 120) + ' | ' + String(e.pantalla || '').split('|').pop().trim();
    const ubicacion = d => { const m = String(d || '').match(/\/([\w.-]+\.js):(\d+)/); return m ? `${m[1]}, línea ${m[2]}` : null; };
    const fecha = f => new Date(f).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' });

    function grupos() {
        const g = new Map();
        filas.forEach(e => { const k = firma(e); if (!g.has(k)) g.set(k, []); g.get(k).push(e); });
        return [...g.entries()].map(([k, es]) => {
            const d = diag(es[0].mensaje), ultimo = es[0], cerrado = es.find(x => ['corregido', 'descartado'].includes(x.estado));
            const abiertos = es.filter(x => ['nuevo', 'en_revision'].includes(x.estado));
            const reaparecio = cerrado && cerrado.resuelto_at && es.some(x => x.estado === 'nuevo' && new Date(x.created_at) > new Date(cerrado.resuelto_at));
            const estado = reaparecio ? 'nuevo' : (abiertos.length ? (abiertos.some(x => x.estado === 'en_revision') ? 'en_revision' : 'nuevo') : (cerrado ? cerrado.estado : 'nuevo'));
            const verificado = estado === 'corregido' && cerrado && Date.now() - new Date(cerrado.resuelto_at) > 7 * 864e5 && !reaparecio;
            const usuarios = new Set(es.map(x => x.usuario_email || 'anónimo'));
            const h24 = es.filter(x => Date.now() - new Date(x.created_at) < 864e5).length;
            const prioridad = estado === 'descartado' || estado === 'corregido' ? 0 : d.grave + (usuarios.size >= 3 ? 2 : 0) + (h24 >= 10 ? 2 : 0) + (reaparecio ? 2 : 0);
            return { k, es, d, ultimo, estado, reaparecio, verificado, usuarios, h24, prioridad, solucion: (cerrado || abiertos[0] || {}).solucion || '', donde: ubicacion(es.find(x => x.detalle)?.detalle) };
        }).sort((a, b) => b.prioridad - a.prioridad || new Date(b.ultimo.created_at) - new Date(a.ultimo.created_at));
    }

    async function pintar() {
        const c = document.getElementById('erroresApp'); if (!c) return;
        const { data, error } = await db.from('errores_app').select('*').order('created_at', { ascending: false }).limit(500);
        if (error) { c.innerHTML = `<p style="color:#b91c1c;">${esc(error.message)}</p>`; return; }
        filas = data || []; dibujar();
    }
    function dibujar() {
        const c = document.getElementById('erroresApp'); if (!c) return;
        const gs = grupos(), n = e => gs.filter(g => g.estado === e).length;
        const vista = filtro === 'abiertos' ? gs.filter(g => ['nuevo', 'en_revision'].includes(g.estado)) : gs;
        const nivel = p => p >= 5 ? ['rojo', '🔴 Urgente'] : p >= 3 ? ['ambar', '🟠 Importante'] : p > 0 ? ['gris', '🟡 Menor'] : ['verde', '✅ Cerrado'];
        c.innerHTML = `<div class="sp-flujo">
              <div><b>1. Detectar</b><span>${n('nuevo')}</span><small>nuevos o que reaparecieron</small></div>
              <div><b>2. Entender</b><span>${n('en_revision')}</span><small>en revisión</small></div>
              <div><b>3. Corregir</b><span>${gs.filter(g => g.estado === 'corregido' && !g.verificado).length}</span><small>corregidos, en observación 7 días</small></div>
              <div><b>4. Verificar</b><span>${gs.filter(g => g.verificado).length}</span><small>no se repitieron ✅</small></div>
            </div>
            <p class="an-ayuda">Los errores iguales se agrupan. Para cada grupo verás qué significa, qué hacer y quién lo resuelve. Cuando lo corrijas, márcalo <b>Corregido</b> con una nota: si vuelve a ocurrir, el grupo se reabre solo (🔁).</p>
            <div class="pg-pestanas"><button type="button" class="${filtro === 'abiertos' ? 'activa' : ''}" onclick="spErrFiltro('abiertos')">Por resolver (${n('nuevo') + n('en_revision')})</button><button type="button" class="${filtro === 'todos' ? 'activa' : ''}" onclick="spErrFiltro('todos')">Todos (${gs.length})</button>
              <button type="button" onclick="spErrLimpiar()" title="Borra los errores cerrados de hace más de 30 días">🧹 Limpiar cerrados antiguos</button></div>
            ${vista.length ? vista.map((g, i) => { const [cl, tx] = nivel(g.prioridad); return `<details class="sp-err ${cl}" ${i < 3 && filtro === 'abiertos' ? 'open' : ''}><summary><span class="sp-niv">${tx}</span> <b>${esc(g.d.t)}</b> · ${g.es.length} vez(ces) · ${g.usuarios.size} usuario(s) · último ${fecha(g.ultimo.created_at)} ${g.reaparecio ? '<span class="sp-re">🔁 Reapareció</span>' : ''} <span class="sp-est">${g.verificado ? '✅ Verificado' : ESTADOS[g.estado]}</span></summary>
                <div class="sp-cuerpo"><p class="sp-msg"><code>${esc(g.ultimo.mensaje)}</code></p>
                  <div class="re-dos"><div><h5>¿Qué significa?</h5><p>${esc(g.d.q)}</p><h5>¿Qué hacer?</h5><ol>${g.d.h.map(x => `<li>${esc(x)}</li>`).join('')}</ol><p><b>Quién lo resuelve:</b> ${esc(g.d.quien)}</p></div>
                  <div><h5>Datos</h5><ul class="sp-datos"><li><b>Pantalla:</b> ${esc([...new Set(g.es.map(x => x.pantalla))].slice(0, 3).join(' · '))}</li>${g.donde ? `<li><b>Dónde en el código:</b> ${esc(g.donde)}</li>` : ''}<li><b>Versiones:</b> ${esc([...new Set(g.es.map(x => x.version))].join(', '))}</li><li><b>Últimas 24 h:</b> ${g.h24}</li><li><b>Usuarios:</b> ${esc([...g.usuarios].slice(0, 4).join(', '))}${g.usuarios.size > 4 ? '…' : ''}</li></ul>
                  ${g.es.find(x => x.detalle) ? `<details><summary>Detalle técnico</summary><pre class="sp-pre">${esc(g.es.find(x => x.detalle).detalle)}</pre></details>` : ''}</div></div>
                  <div class="sp-acc"><select id="spEst${i}">${Object.entries(ESTADOS).map(([k, v]) => `<option value="${k}" ${k === g.estado ? 'selected' : ''}>${v}</option>`).join('')}</select>
                    <input id="spNota${i}" maxlength="1000" placeholder="Nota: qué se hizo para solucionarlo" value="${esc(g.solucion)}">
                    <button class="btn-publicar-banner" onclick="spErrGuardar(${i})">💾 Guardar</button></div></div></details>`; }).join('')
            : '<p style="text-align:center;padding:14px;">✅ No hay errores por resolver.</p>'}`;
        window.__spGrupos = vista;
    }
    async function guardar(i) {
        const g = window.__spGrupos[i]; if (!g) return;
        const estado = document.getElementById('spEst' + i).value, solucion = document.getElementById('spNota' + i).value.trim() || null;
        const cerrar = ['corregido', 'descartado'].includes(estado);
        const cambio = { estado, solucion, resuelto_por: cerrar ? (ctx.email ? ctx.email() : null) : null, resuelto_at: cerrar ? new Date().toISOString() : null };
        const { error } = await db.from('errores_app').update(cambio).in('id', g.es.map(x => x.id));
        if (error) { alert(error.message); return; }
        g.es.forEach(x => Object.assign(x, cambio)); dibujar();
    }
    async function limpiar() {
        if (!confirm('¿Borrar definitivamente los errores corregidos o descartados de hace más de 30 días? Esto libera espacio y no se puede deshacer.')) return;
        const { error } = await db.from('errores_app').delete().in('estado', ['corregido', 'descartado']).lt('created_at', new Date(Date.now() - 30 * 864e5).toISOString());
        if (error) { alert(error.message); return; }
        await pintar();
    }
    Object.assign(window, { spErrFiltro: f => { filtro = f; dibujar(); }, spErrGuardar: guardar, spErrLimpiar: limpiar });
    return { pintar };
}

/* ------------------------------ Ciberseguridad ------------------------------ */
export function crearSeguridad(ctx) {
    const { db, esc } = ctx;
    const lista = (a, n = 8) => (a || []).length ? `<br><small>${esc(a.slice(0, n).join(', '))}${a.length > n ? ` y ${a.length - n} más` : ''}</small>` : '';

    function hallazgos(r) {
        const h = [], add = (nivel, pilar, titulo, detalle, mejora, quien) => h.push({ nivel, pilar, titulo, detalle, mejora, quien });
        // Acceso a los datos
        if (r.tablas_sin_rls.length) add(3, 'Confidencialidad', `${r.tablas_sin_rls.length} tabla(s) sin reglas de acceso (RLS)`, 'Cualquiera con la clave pública podría leerlas o cambiarlas.' + lista(r.tablas_sin_rls), 'Activar RLS y crear políticas por rol en cada tabla.', 'Desarrollador');
        else add(0, 'Confidencialidad', 'Todas las tablas tienen reglas de acceso (RLS)', 'Cada consulta pasa por las reglas de la base de datos.', 'Mantenerlo: toda tabla nueva debe nacer con RLS.', '');
        if (r.politicas_abiertas.length) add(3, 'Integridad', 'Reglas que dejan modificar o borrar a cualquiera', 'Políticas UPDATE/DELETE con condición "true" para anónimos.' + lista(r.politicas_abiertas), 'Restringirlas al dueño del registro o al personal autorizado.', 'Desarrollador');
        if (r.inserciones_anonimas.length) add(1, 'Disponibilidad', `${new Set(r.inserciones_anonimas).size} tabla(s) aceptan registros sin cuenta`, 'Son formularios públicos (contacto, chat de reportes, errores). Un robot podría llenarlos de basura.' + lista([...new Set(r.inserciones_anonimas)]), 'Limitar tamaño y frecuencia (máx. N por minuto por dispositivo) y, si hay abuso, agregar verificación anti-robots.', 'Desarrollador');
        if (r.funciones_anon.length) add(2, 'Control de acceso', `${r.funciones_anon.length} funciones privilegiadas se pueden ejecutar sin cuenta`, 'Funciones SECURITY DEFINER que el rol anónimo puede llamar. Muchas son necesarias (mapa público, trivia, barrios), pero cada una es una puerta que hay que revisar.' + lista(r.funciones_anon, 12), 'Revisar una por una y quitar el permiso a anónimos (REVOKE EXECUTE … FROM anon) en las que no sean públicas.', 'Desarrollador');
        if (r.funciones_sin_search_path) add(1, 'Integridad', `${r.funciones_sin_search_path} funciones sin "search_path" fijo`, 'Un atacante con permisos de crear objetos podría suplantar tablas que usan.', 'Agregar SET search_path = public a esas funciones.', 'Desarrollador');
        if (r.buckets_publicos.length) add(r.buckets_publicos.some(b => b !== 'banners') ? 2 : 0, 'Confidencialidad', `Almacenamiento público: ${r.buckets_publicos.join(', ')}`, r.buckets_publicos.every(b => b === 'banners') ? 'Solo las imágenes de banners son públicas, lo cual es correcto.' : 'Revisar que no haya documentos o fotos personales en carpetas públicas.', 'Fotos de evidencias, PDF y documentos deben ir en carpetas privadas con enlaces temporales.', '');
        // Identidad
        if (r.panel_sin_mfa.length) add(3, 'Identidad (IAM)', `${r.panel_sin_mfa.length} de ${r.panel_activos} cuentas del panel sin doble factor (MFA)`, 'Si alguien roba o adivina una clave del panel, entra sin más barreras.' + lista(r.panel_sin_mfa), 'Activar MFA con app autenticadora (TOTP) obligatorio para superadmin y administradores de organización. Supabase Auth ya lo soporta; falta la pantalla en el panel.', 'Desarrollador + cada usuario');
        if (r.panel_inactivos_90d.length) add(2, 'Identidad (IAM)', 'Cuentas del panel activas que no entran hace 90 días', 'Cuentas olvidadas son blanco fácil.' + lista(r.panel_inactivos_90d), 'Desactivarlas en Usuarios del panel / Mi equipo.', 'Superadmin');
        if (r.panel_sin_cuenta.length) add(1, 'Identidad (IAM)', 'Permisos de panel sin cuenta de acceso creada', 'Si alguien se registra con ese correo, recibe esos permisos.' + lista(r.panel_sin_cuenta), 'Borrar el permiso o crear la cuenta de inmediato.', 'Superadmin');
        if (r.registros_pico_hora > 20) add(2, 'Intentos de ataque', `Pico de ${r.registros_pico_hora} registros en una hora`, 'Puede ser una campaña o un robot creando cuentas para ganar EcoPuntos.', 'Revisar los correos creados en esa hora y bloquear los falsos; activar verificación anti-robots en el registro.', 'Superadmin');
        else add(0, 'Intentos de ataque', 'Sin oleadas de registros sospechosas (7 días)', `${r.registros_24h} registro(s) en las últimas 24 h; máximo ${r.registros_pico_hora} en una hora.`, '', '');
        // Fraude
        if (r.eco_puntos_altos_24h.length) add(3, 'Antifraude', 'Usuarios con EcoPuntos inusuales en 24 h', 'Más de 300 puntos o más de 20 movimientos en un día.' + lista(r.eco_puntos_altos_24h.map(x => `${x.usuario} (${x.puntos} pts, ${x.movimientos} mov.)`)), 'Revisar sus pesajes y canjes; si es fraude, anular con un ajuste negativo (nunca borrar) y bloquear la cuenta.', 'Superadmin');
        else add(0, 'Antifraude', 'EcoPuntos sin comportamientos atípicos (24 h)', 'Nadie superó 300 puntos ni 20 movimientos en un día.', '', '');
        if (r.eco_referencias_duplicadas) add(3, 'Antifraude', `${r.eco_referencias_duplicadas} acreditación(es) repetidas con la misma referencia`, 'El mismo pesaje o QR dio puntos más de una vez.', 'Revisar y anular el duplicado con un ajuste; agregar una restricción única por referencia.', 'Desarrollador');
        if (r.pesajes_rafaga.length) add(3, 'Antifraude', 'Recicladores con ráfagas de pesajes (24 h)', 'Más de 15 pesajes en un día.' + lista(r.pesajes_rafaga.map(x => `${x.reciclador} (${x.pesajes})`)), 'Verificar con fotos y ubicación; suspender temporalmente si no cuadra.', 'Coordinador de recicladores');
        if (r.pesajes_sin_foto_7d) add(2, 'Antifraude', `${r.pesajes_sin_foto_7d} pesaje(s) sin foto en 7 días`, 'Sin evidencia es más fácil inventar kilos.', 'Exigir foto de la báscula en cada pesaje.', 'Coordinador de recicladores');
        // Operación
        if (r.errores_24h > 20) add(2, 'Disponibilidad', `${r.errores_24h} errores de la app en 24 h`, 'Puede indicar una falla tras publicar o un ataque.', 'Revisar Errores de la app.', 'Desarrollador');
        // Configuración revisada con el asesor de Supabase (no se puede leer desde la base de datos)
        add(2, 'Identidad (IAM)', 'Protección contra claves filtradas desactivada', 'Supabase puede rechazar contraseñas que ya aparecieron en filtraciones (HaveIBeenPwned). Hoy está apagado. (Revisado el 13/12/2026.)', 'Supabase › Authentication › Sign In / Providers › Email › activar "Prevent use of leaked passwords" (requiere plan Pro).', 'Superadmin');
        add(1, 'Identidad (IAM)', 'Códigos de correo válidos por más de 1 hora', 'Un enlace o código de acceso robado sirve por más tiempo. (Revisado el 13/12/2026.)', 'Supabase › Authentication › Email › "Email OTP Expiration": 3600 segundos o menos.', 'Superadmin');
        return h.sort((a, b) => b.nivel - a.nivel);
    }

    const PILARES = [
        ['🔒 Integridad (que nadie altere kilos, puntos o rutas)', [
            ['ok', 'Los EcoPuntos se calculan en el servidor (funciones eco_* en Supabase), nunca en el celular.'],
            ['ok', 'Pesajes con foto y revisión humana antes de acreditar (pesajes pendientes → aprobado por).'],
            ['ok', 'Bitácora de cambios en reportes y auditoría de las operaciones con CicloGo.'],
            ['medio', 'Correcciones como ajustes, no como borrados: mantener la regla de que un pesaje o puntos mal dados se corrigen con un movimiento de ajuste y quién lo autorizó.'],
            ['pendiente', 'Firma digital de la lectura de la báscula (integración directa por Bluetooth/API) para no digitar kilos a mano.']]],
        ['🕵️ Confidencialidad (datos de ciudadanos y empresas)', [
            ['ok', 'HTTPS en toda la plataforma (Cloudflare) y datos cifrados en reposo en Supabase.'],
            ['ok', 'Cada empresa solo ve sus municipios, rutas y equipo (multi-empresa aislado por organización).'],
            ['ok', 'Operarios de barrido y recolección entran con código y no ven datos personales de ciudadanos.'],
            ['ok', 'Datos de discapacidad solo con autorización expresa de dato sensible.']]],
        ['📶 Disponibilidad (que la operación no se detenga)', [
            ['medio', 'Modo sin conexión para operarios y recicladores: guardar en el celular y enviar al volver la señal, con hora del servidor.'],
            ['medio', 'Respaldos: el plan gratis de Supabase no da respaldos descargables; exportar la base de datos al menos cada mes.'],
            ['ok', 'Registro de errores de la app con flujo de solución (Errores de la app).']]],
        ['🪪 Identidad y control de acceso (mínimo privilegio)', [
            ['ok', 'Roles jerárquicos por organización: cada cargo ve solo sus módulos.'],
            ['ok', 'Bloqueo de usuarios y desactivación de cuentas del panel.'],
            ['pendiente', 'Doble factor (MFA) obligatorio para superadmin y administradores.'],
            ['medio', 'Revisión trimestral de cuentas y permisos (quitar a quien ya no trabaja).']]],
        ['🧾 Antifraude (EcoPuntos y básculas)', [
            ['ok', 'Alertas automáticas de puntos y pesajes atípicos (este análisis).'],
            ['medio', 'Confirmación de la entrega en el mismo punto y momento: QR de un solo uso entre ciudadano y reciclador.'],
            ['medio', 'Validar distancia GPS entre reciclador y solicitud con la hora del servidor.'],
            ['pendiente', 'Límite de canjes por día y por dispositivo.']]],
        ['⚖️ Cumplimiento legal (Ley 1581 de 2012 y OWASP)', [
            ['ok', 'Autorización de tratamiento de datos, términos y política de privacidad en el registro; autorización de acudiente para menores.'],
            ['medio', 'Canal para que el ciudadano consulte, corrija o elimine sus datos (derecho de habeas data) con respuesta en 15 días hábiles.'],
            ['ok', 'El servidor toma el usuario de la sesión (no de lo que envía el celular): no se puede cambiar "user_id" o "kilos" interceptando la petición en las funciones de puntos.'],
            ['medio', 'Registrar la base de datos de ciudadanos ante la SIC (Registro Nacional de Bases de Datos) si la entidad está obligada.']]]
    ];

    async function pintar(analizar) {
        const c = document.getElementById('panelSeguridad'); if (!c) return;
        let cuerpo = '<p class="an-ayuda">Pulsa <b>Analizar ahora</b> para revisar la base de datos, las cuentas y señales de fraude o ataque.</p>';
        if (analizar) {
            c.querySelector('#spSegRes') && (c.querySelector('#spSegRes').innerHTML = '<p>⏳ Analizando…</p>');
            const { data, error } = await db.rpc('eco_seguridad_analisis');
            if (error) cuerpo = `<p style="color:#b91c1c;">${esc(error.message)}</p>`;
            else {
                const h = hallazgos(data);
                const pen = h.reduce((a, x) => a + (x.nivel === 3 ? 12 : x.nivel === 2 ? 6 : x.nivel === 1 ? 2 : 0), 0), nota = Math.max(0, 100 - pen);
                const s = nota >= 80 ? 'verde' : nota >= 60 ? 'ambar' : 'rojo';
                const ico = ['✅', '🟡', '🟠', '🔴'], cls = ['verde', 'gris', 'ambar', 'rojo'];
                cuerpo = `<div class="pg-cuadros">
                    <div class="pg-cuadro ${s}"><span>🛡️ Puntaje de seguridad</span><b>${nota}/100</b><small>${new Date(data.generado).toLocaleString('es-CO')}</small></div>
                    <div class="pg-cuadro rojo"><span>🔴 Riesgo alto</span><b>${h.filter(x => x.nivel === 3).length}</b><small>atender esta semana</small></div>
                    <div class="pg-cuadro ambar"><span>🟠 Riesgo medio</span><b>${h.filter(x => x.nivel === 2).length}</b><small>atender este mes</small></div>
                    <div class="pg-cuadro gris"><span>🟡 Riesgo bajo</span><b>${h.filter(x => x.nivel === 1).length}</b><small>mejoras</small></div>
                    <div class="pg-cuadro verde"><span>✅ Bien</span><b>${h.filter(x => x.nivel === 0).length}</b><small>controles que funcionan</small></div></div>
                  ${h.map(x => `<div class="sp-hall ${cls[x.nivel]}"><div><b>${ico[x.nivel]} ${x.titulo}</b> <span class="sp-pilar">${esc(x.pilar)}</span><p>${x.detalle}</p>${x.mejora ? `<p class="sp-mejora">👉 <b>Cómo mejorarlo:</b> ${esc(x.mejora)}${x.quien ? ` <i>(${esc(x.quien)})</i>` : ''}</p>` : ''}</div></div>`).join('')}
                  <p class="an-ayuda">Lo que este análisis no puede ver: intentos fallidos de inicio de sesión y ataques a la red. Esos quedan en Supabase › Logs (Auth) y en Cloudflare › Security › Events.</p>`;
            }
        }
        c.innerHTML = `<div class="sp-cab"><p class="an-ayuda" style="margin:0;">Revisión automática de vulnerabilidades, permisos, cuentas y señales de fraude. No cambia nada: solo informa.</p>
              <button class="btn-publicar-banner" onclick="spSegAnalizar()">🔍 Analizar ahora</button></div>
            <div id="spSegRes">${cuerpo}</div>
            <h4 class="pg-sub">🧭 Plan de seguridad por pilares</h4>
            <div class="sp-pilares">${PILARES.map(([t, items]) => `<div class="sp-pil"><h5>${t}</h5><ul>${items.map(([e, x]) => `<li class="${e}">${e === 'ok' ? '✅' : e === 'medio' ? '🟡' : '⏳'} ${esc(x)}</li>`).join('')}</ul></div>`).join('')}</div>
            <p class="an-ayuda">✅ ya existe · 🟡 parcial o por reforzar · ⏳ pendiente de construir.</p>`;
    }
    window.spSegAnalizar = () => pintar(true);
    return { pintar };
}
