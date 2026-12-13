/* ============================================================
   EMPRESAS Y EQUIPOS (organigrama por organización)
   - Superadministrador: crea organizaciones (alcaldía, empresa de aseo, asociación de recicladores…)
     y les crea sus usuarios por rol.
   - Gerente / Administrador de la organización (rol_org = admin_org): ve "Mi equipo" y crea los
     usuarios de su propia organización (jefaturas y consulta; no otro administrador).
   Los roles y sus módulos salen de la tabla roles_organizacion. La creación de cuentas la hace la
   función equipo-organizacion (envía el correo para que la persona cree su contraseña).
   ============================================================ */
export function crearEquipoOrg(ctx) {
    const db = ctx.db, esc = ctx.esc;
    const el = id => document.getElementById(id);
    const TIPOS = {
        empresa_aseo_privada: '🚛 Empresa de aseo · privada', empresa_aseo_publica: '🚛 Empresa de aseo · pública',
        alcaldia: '🏛️ Alcaldía', asociacion_recicladores: '♻️ Asociación de recicladores',
        eca_privada: '🏢 ECA · privada', eca_publica: '🏢 ECA · pública', autoridad_ambiental: '🌿 Autoridad ambiental', otra: '📁 Otra'
    };
    const GRUPO = t => /^empresa_aseo/.test(t) ? 'aseo' : /^eca_|asociacion/.test(t) ? 'reciclaje' : t === 'alcaldia' ? 'alcaldia' : 'ambiental';
    const NIVELES = { 1: ['Dirección', 'Ve toda la organización y administra el equipo'], 2: ['Jefaturas por área', 'Manejan la operación de su área'], 3: ['Operación y consulta', 'Seguimiento en campo e indicadores'] };
    const NOMBRE_MOD = {
        inicio_resumen: 'Resumen', analitica_kpi: 'Analítica', plan_premium: 'Premium', equipo_org: 'Equipo', reportes_abandonados: 'Problemas de la ciudad',
        reportes_violencia_animal: 'Violencia animal', propuestas_ciudadania: 'Propuestas', reportes_ciudadania: 'Ciudadanía activa',
        gestion_rutas: 'Rutas', rutas_recoleccion: 'Rutas del camión', rutas_importar: 'Importar PDF', rutas_tripulacion: 'Tripulaciones', rutas_barrido: 'Barrido',
        operacion_recicladores: 'Recicladores', operacion_pesajes: 'Báscula', operacion_ecas: 'ECAs'
    };
    const MUNICIPIOS = ['Bucaramanga', 'Floridablanca', 'Girón', 'Piedecuesta'];
    let orgs = [], roles = [], usuarios = [], orgMuns = [], campo = {}, orgSel = null, creando = false;

    const esSuper = () => !!ctx.esSuper();
    const miOrg = () => (ctx.alcance() || {}).organizacion || null;
    const aviso = (id, t, ok) => { const e = el(id); if (e) { e.textContent = t || ''; e.style.color = ok ? '#15803d' : '#b91c1c'; } };

    async function llamar(cuerpo) {
        const { data, error } = await db.functions.invoke('equipo-organizacion', { body: cuerpo });
        if (error) {
            let m = error.message;
            try { const j = await error.context.json(); if (j && j.error) m = j.error; } catch (e) { /* sin cuerpo */ }
            throw new Error(m);
        }
        if (data && data.error) throw new Error(data.error);
        return data || {};
    }

    async function cargarDatos() {
        const [o, r, u, m, p] = await Promise.all([
            db.from('organizaciones').select('id,nombre,tipo,nit,representante,activo,municipio_sede').order('nombre'),
            db.from('roles_organizacion').select('*').order('orden'),
            db.from('usuarios_panel').select('id,nombre,email,activo,organizacion_id,rol_org,cargo,dependencia,created_at').order('nombre'),
            db.from('organizacion_municipios').select('organizacion_id,municipio'),
            db.from('barrido_operarios').select('organizacion_id,area,aprobacion,estado,activo')
        ]);
        const err = [o, r, u].find(x => x.error);
        if (err) return err.error.message;
        orgs = o.data || []; roles = r.data || []; usuarios = u.data || []; orgMuns = m.data || [];
        campo = {};
        (p.data || []).forEach(x => {
            const k = campo[x.organizacion_id] || (campo[x.organizacion_id] = { recoleccion: 0, barrido: 0, pendientes: 0, enLinea: 0 });
            if (x.aprobacion === 'pendiente') k.pendientes++;
            else if (x.aprobacion === 'aprobado' && x.activo) { k[x.area]++; if (x.estado === 'en_linea') k.enLinea++; }
        });
        if (!esSuper()) { const mo = miOrg(); orgs = orgs.filter(x => mo && x.id === mo.id); orgSel = mo ? mo.id : null; }
        else if (!orgSel || !orgs.some(x => x.id === orgSel)) orgSel = (orgs[0] || {}).id || null;
        return null;
    }

    async function cargar() {
        const c = el('panelEquipo'); if (!c) return;
        c.innerHTML = '<div class="card-admin-banner">Cargando...</div>';
        const err = await cargarDatos();
        if (err) { c.innerHTML = `<div class="card-admin-banner" style="color:#b91c1c;">${esc(err)}</div>`; return; }
        pintar();
    }

    function pintar() {
        const c = el('panelEquipo');
        if (!esSuper() && !orgSel) { c.innerHTML = '<div class="card-admin-banner">Tu cuenta no está vinculada a una organización.</div>'; return; }
        const lista = esSuper() ? `<div class="eq-lista">
              <button type="button" class="btn-publicar-banner" style="width:100%;margin-bottom:10px;" onclick="eqNuevaOrg()">➕ Crear organización</button>
              ${Object.keys(TIPOS).filter(t => orgs.some(o => o.tipo === t)).map(t => `<div class="eq-grupo">${TIPOS[t]}</div>` + orgs.filter(o => o.tipo === t).map(o => {
                  const n = usuarios.filter(u => u.organizacion_id === o.id).length, pend = (campo[o.id] || {}).pendientes || 0;
                  return `<button type="button" class="eq-org${o.id === orgSel && !creando ? ' activo' : ''}${o.activo ? '' : ' inactiva'}" onclick="eqElegir('${o.id}')"><b>${esc(o.nombre)}</b><small>${n} usuario(s)${pend ? ` · <span class="eq-alerta">${pend} por aprobar</span>` : ''}</small></button>`;
              }).join('')).join('') || '<p class="rt-ayuda">Aún no hay organizaciones.</p>'}</div>` : '';
        c.innerHTML = `<div class="card-admin-banner"><h3>${esSuper() ? '🏢 Empresas y equipos' : '👥 Mi equipo'}</h3>
            <p class="rt-ayuda">${esSuper()
                ? 'Crea la organización (alcaldía, empresa de aseo o asociación de reciclaje) y luego sus usuarios por área. Cada rol trae sus módulos ya configurados y a la persona le llega un correo para crear su contraseña.'
                : 'Crea las cuentas de tu equipo por área. Cada rol trae sus permisos y a la persona le llega un correo para crear su contraseña.'}</p>
            <div class="${esSuper() ? 'eq-layout' : ''}">${lista}<div id="eqDetalle"></div></div></div>`;
        if (creando && esSuper()) pintarNuevaOrg(); else pintarDetalle();
    }

    function pintarDetalle() {
        const d = el('eqDetalle'), o = orgs.find(x => x.id === orgSel);
        if (!o) { d.innerHTML = '<p class="rt-ayuda">Elige o crea una organización.</p>'; return; }
        const g = GRUPO(o.tipo), rs = roles.filter(r => r.grupo === g), us = usuarios.filter(u => u.organizacion_id === o.id);
        const cp = campo[o.id] || { recoleccion: 0, barrido: 0, pendientes: 0, enLinea: 0 };
        const muns = orgMuns.filter(m => m.organizacion_id === o.id).map(m => m.municipio);
        const sinRol = us.filter(u => !rs.some(r => r.rol === u.rol_org));
        const tarjetaUsuario = (u, r) => {
            const puede = esSuper() || ((!r || r.rol !== 'admin_org') && u.rol_org !== 'admin_org' && u.email.toLowerCase() !== String(ctx.email() || '').toLowerCase());
            return `<div class="eq-persona${u.activo ? '' : ' inactiva'}"><div><b>${esc(u.nombre)}</b><small>${esc(u.email)}${u.cargo && (!r || u.cargo !== r.nombre) ? ' · ' + esc(u.cargo) : ''}</small></div>
              ${puede ? `<div class="eq-acciones"><select title="Cambiar de rol" onchange="eqCambiarRol('${u.id}', this.value)">${rs.filter(x => esSuper() || x.rol !== 'admin_org').map(x => `<option value="${x.rol}" ${x.rol === u.rol_org ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}${r ? '' : '<option selected disabled>Sin rol</option>'}</select>
                <button type="button" class="rt-btn" title="Reenviar correo para crear o cambiar la contraseña" onclick="eqReenviar('${u.id}')">📧</button>
                <button type="button" class="rt-btn ${u.activo ? 'rt-mal' : ''}" title="${u.activo ? 'Desactivar' : 'Activar'}" onclick="eqActivo('${u.id}', ${!u.activo})">${u.activo ? '⏸️' : '▶️'}</button></div>` : '<span class="eq-tu">' + (r && r.rol === 'admin_org' ? 'Administrador' : '') + '</span>'}</div>`;
        };
        const tarjetaRol = r => {
            const gente = us.filter(u => u.rol_org === r.rol);
            const puedeCrear = esSuper() || r.rol !== 'admin_org';
            const mods = (r.modulos || []).filter(m => !['inicio_resumen', 'gestion_rutas'].includes(m)).map(m => `<span class="eq-mod">${esc(NOMBRE_MOD[m] || m)}</span>`).join('');
            return `<div class="eq-rol"><div class="eq-rol-top"><div><span class="eq-area">${esc(r.area)}</span><b>${esc(r.nombre)}</b></div>${puedeCrear ? `<button type="button" class="btn-chat-admin" onclick="eqFormUsuario('${r.rol}')">➕ Agregar</button>` : ''}</div>
                <p>${esc(r.descripcion || '')}</p><div class="eq-mods">${mods}</div>
                <div id="eqForm-${r.rol}"></div>
                ${gente.map(u => tarjetaUsuario(u, r)).join('') || '<div class="eq-vacio">Sin personas asignadas</div>'}</div>`;
        };
        d.innerHTML = `<div class="eq-cab"><div><h4>${esc(o.nombre)} ${o.activo ? '' : '<span class="eq-alerta">(suspendida)</span>'}</h4>
              <small>${TIPOS[o.tipo] || o.tipo}${o.nit ? ' · NIT ' + esc(o.nit) : ''}${muns.length ? ' · 📍 ' + muns.map(esc).join(', ') : ''}</small></div></div>
            ${g === 'aseo' ? `<div class="re-kpis"><div><b>${us.length}</b><span>usuarios del panel</span></div><div><b>${cp.recoleccion}</b><span>🚛 personal de recolección</span></div><div><b>${cp.barrido}</b><span>🧹 personal de barrido</span></div><div class="${cp.pendientes ? 'med' : ''}"><b>${cp.pendientes}</b><span>registros de CicloGo por aprobar</span></div><div class="ok"><b>${cp.enLinea}</b><span>🟢 en línea ahora</span></div></div>
              <div class="rt-botones"><button type="button" class="btn-chat-admin" onclick="irAModulo('gestion_rutas','tripulaciones')">🚛 Tripulaciones de camión</button><button type="button" class="btn-chat-admin" onclick="irAModulo('gestion_rutas','barrido')">🧹 Barrido y cuadrillas</button><button type="button" class="btn-chat-admin" onclick="irAModulo('gestion_rutas','mapa')">🗺️ Rutas</button></div>`
              : `<div class="re-kpis"><div><b>${us.length}</b><span>usuarios del panel</span></div><div><b>${us.filter(u => u.activo).length}</b><span>activos</span></div></div>`}
            <div class="eq-organigrama">${[1, 2, 3].map(n => { const rn = rs.filter(r => r.nivel === n); if (!rn.length) return '';
                return `<div class="eq-nivel"><div class="eq-nivel-t"><b>Nivel ${n} · ${NIVELES[n][0]}</b><small>${NIVELES[n][1]}</small></div><div class="eq-roles">${rn.map(tarjetaRol).join('')}</div></div>`; }).join('<div class="eq-flecha">▼</div>')}</div>
            ${sinRol.length ? `<div class="eq-nivel"><div class="eq-nivel-t"><b>Usuarios sin rol asignado</b><small>Creados antes de los roles. Asígnales uno para ordenar sus permisos.</small></div>${sinRol.map(u => tarjetaUsuario(u, null)).join('')}</div>` : ''}
            <p id="eqAviso" class="rt-info"></p>`;
    }

    function formUsuario(rol) {
        document.querySelectorAll('[id^="eqForm-"]').forEach(x => { x.innerHTML = ''; });
        const r = roles.find(x => x.rol === rol);
        el('eqForm-' + rol).innerHTML = `<form class="eq-form" onsubmit="event.preventDefault(); eqCrearUsuario('${rol}')">
            <input id="eqNom" required maxlength="120" placeholder="Nombre completo">
            <input id="eqMail" type="email" required maxlength="160" placeholder="Correo">
            <input id="eqCargo" maxlength="80" placeholder="Cargo (opcional)" value="${esc(r ? r.nombre : '')}">
            <div><button class="btn-publicar-banner" type="submit">📧 Crear y enviar invitación</button> <button type="button" class="btn-chat-admin" onclick="this.closest('form').remove()">Cancelar</button></div>
            <small id="eqFormAviso"></small></form>`;
        el('eqNom').focus();
    }
    async function crearUsuario(rol) {
        const b = document.querySelector('.eq-form button[type=submit]'); if (b) b.disabled = true;
        aviso('eqFormAviso', 'Creando la cuenta...', true);
        try {
            const r = await llamar({ accion: 'crear', organizacion_id: orgSel, rol, nombre: el('eqNom').value, email: el('eqMail').value, cargo: el('eqCargo').value });
            await cargarDatos(); pintar(); aviso('eqAviso', '✅ ' + (r.mensaje || 'Usuario creado.'), true);
        } catch (e) { aviso('eqFormAviso', e.message); if (b) b.disabled = false; }
    }
    async function actualizar(id, cambio) {
        try { await llamar({ accion: 'actualizar', id, ...cambio }); await cargarDatos(); pintar(); aviso('eqAviso', '✅ Cambio guardado.', true); }
        catch (e) { aviso('eqAviso', e.message); }
    }
    async function reenviar(id) {
        const u = usuarios.find(x => x.id === id); if (!u || !confirm(`¿Enviar a ${u.email} un correo para crear o cambiar su contraseña?`)) return;
        try { const r = await llamar({ accion: 'reenviar', id }); aviso('eqAviso', '✅ ' + (r.mensaje || 'Correo enviado.'), true); }
        catch (e) { aviso('eqAviso', e.message); }
    }

    // ---- Crear organización (solo superadministrador)
    function pintarNuevaOrg() {
        const d = el('eqDetalle');
        const campoTxt = (id, t, tipo = 'text', req = true) => `<div class="form-banner-group"><label>${t}${req ? ' *' : ''}</label><input id="${id}" type="${tipo}" ${req ? 'required' : ''} maxlength="160"></div>`;
        d.innerHTML = `<form onsubmit="event.preventDefault(); eqGuardarOrg()"><h4 style="margin-top:0;">➕ Nueva organización</h4>
            <div class="eq-tipos">${['empresa_aseo_privada', 'empresa_aseo_publica', 'alcaldia', 'asociacion_recicladores', 'eca_privada', 'eca_publica', 'autoridad_ambiental'].map((t, i) =>
                `<label><input type="radio" name="eqTipo" value="${t}" ${i === 0 ? 'checked' : ''}><span>${TIPOS[t]}</span></label>`).join('')}</div>
            <div class="form-banner-grid">${campoTxt('noNombre', 'Razón social / nombre')}${campoTxt('noNit', 'NIT')}${campoTxt('noRep', 'Representante legal')}${campoTxt('noDoc', 'Documento del representante')}
              ${campoTxt('noTel', 'Teléfono', 'tel')}${campoTxt('noCorreo', 'Correo de contacto', 'email')}${campoTxt('noDir', 'Dirección')}
              <div class="form-banner-group"><label>Municipio sede *</label><select id="noSede">${MUNICIPIOS.map(m => `<option>${m}</option>`).join('')}</select></div>
              ${campoTxt('noRegistro', 'Registro RUPS / habilitación', 'text', false)}${campoTxt('noResol', 'Resolución, acuerdo o contrato', 'text', false)}</div>
            <label style="font-size:13px;font-weight:600;">Municipios donde opera *</label>
            <div style="display:flex;flex-wrap:wrap;gap:4px 14px;margin:4px 0 10px;">${MUNICIPIOS.map(m => `<label style="font-size:13px;"><input type="checkbox" class="noMun" value="${m}"> ${m}</label>`).join('')}</div>
            <h4>Administrador de la organización</h4>
            <p class="rt-ayuda">Será el Gerente / Administrador: ve todo lo de su organización y crea las cuentas de su equipo. Le llega un correo para crear su contraseña.</p>
            <div class="form-banner-grid">${campoTxt('noAdmNom', 'Nombre')}${campoTxt('noAdmMail', 'Correo', 'email')}</div>
            <button class="btn-publicar-banner" type="submit">🏢 Crear organización</button> <button type="button" class="btn-chat-admin" onclick="eqElegir('')">Cancelar</button>
            <p id="noAviso" class="rt-info"></p></form>`;
    }
    async function guardarOrg() {
        const v = id => el(id).value.trim();
        const tipo = (document.querySelector('input[name=eqTipo]:checked') || {}).value;
        const muns = [...document.querySelectorAll('.noMun:checked')].map(x => x.value);
        if (!muns.length) { aviso('noAviso', 'Marca al menos un municipio donde opera.'); return; }
        const fila = { nombre: v('noNombre'), nit: v('noNit'), representante: v('noRep'), doc_representante: v('noDoc'), telefono: v('noTel'), correo: v('noCorreo'),
            direccion: v('noDir'), municipio_sede: v('noSede'), registro: v('noRegistro') || null, resolucion: v('noResol') || null, tipo, contacto: v('noRep'), activo: true };
        aviso('noAviso', 'Creando...', true);
        const r = await db.from('organizaciones').insert([fila]).select().single();
        if (r.error) { aviso('noAviso', r.error.message); return; }
        const m = await db.from('organizacion_municipios').insert(muns.map(x => ({ organizacion_id: r.data.id, municipio: x })));
        if (m.error) { aviso('noAviso', 'La organización se creó, pero no sus municipios: ' + m.error.message); return; }
        let msg = 'Organización creada.';
        try { const x = await llamar({ accion: 'crear', organizacion_id: r.data.id, rol: 'admin_org', nombre: v('noAdmNom'), email: v('noAdmMail') }); msg += ' ' + (x.mensaje || ''); }
        catch (e) { msg += ' No se pudo crear el administrador: ' + e.message + ' (puedes agregarlo en el organigrama).'; }
        creando = false; orgSel = r.data.id;
        await cargarDatos(); pintar(); aviso('eqAviso', '✅ ' + msg, true);
        if (ctx.alCrearOrg) ctx.alCrearOrg();
    }

    Object.assign(window, {
        eqElegir: id => { creando = false; if (id) orgSel = id; pintar(); },
        eqNuevaOrg: () => { creando = true; pintar(); },
        eqGuardarOrg: guardarOrg, eqFormUsuario: formUsuario, eqCrearUsuario: crearUsuario,
        eqCambiarRol: (id, rol) => actualizar(id, { rol }), eqActivo: (id, activo) => actualizar(id, { activo }), eqReenviar: reenviar
    });
    return { cargar };
}
