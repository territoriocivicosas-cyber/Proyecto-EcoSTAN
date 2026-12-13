/* ============================================================
   RUTAS DE EMPRESAS DE ASEO · Importar PDF y Barrido
   1) Importar: la empresa sube el PDF de frecuencias y horarios (recolección o barrido). La función
      importar-rutas-pdf lo lee con IA, aquí se emparejan los sectores con los barrios del mapa,
      se muestra el resumen y, al aceptar, se crean las rutas (rutas_planes).
   2) Personal de campo (área barrido o recolección): cuadrillas / tripulaciones, operarios, aprobación de registros de CicloGo (entran a CicloGo con un código), mapa en vivo
      (en línea / descanso / desconectado), horas trabajadas y metas con % de cumplimiento.
   ============================================================ */
export function crearRutasEmpresa(ctx) {
    const db = ctx.db, esc = ctx.esc;
    const el = id => document.getElementById(id);
    const MUNICIPIOS = ['Bucaramanga', 'Floridablanca', 'Girón', 'Piedecuesta'];
    const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
    const COLORES = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#db2777', '#65a30d', '#ca8a04', '#4f46e5', '#0d9488', '#be123c'];
    const ESTADOS_OP = { en_linea: ['🟢', 'En línea', '#16a34a'], descanso: ['🟡', 'En descanso', '#d97706'], desconectado: ['⚪', 'Desconectado', '#94a3b8'] };
    const INDICADORES = {
        horas_efectivas: ['Horas efectivas trabajadas', 'h'], km_barridos: ['Kilómetros recorridos', 'km'], barrios_cubiertos: ['Barrios cubiertos', 'barrios'],
        asistencia: ['Asistencia', '%'], puntualidad: ['Puntualidad al inicio', '%'], cumplimiento_ruta: ['Cumplimiento de la ruta asignada', '%']
    };
    const ROM = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
    const VACIAS = new Set(['el', 'la', 'los', 'las', 'de', 'del', 'barrio', 'sector', 'ciudadela', 'urbanizacion', 'conjunto', 'y']);
    const clave = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\(.*?\)/g, ' ')
        .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).map(w => ROM[w] ? String(ROM[w]) : w).filter(w => !VACIAS.has(w)).join('').replace(/s\b/g, '');
    const aviso = (id, t, ok) => { const e = el(id); if (e) { e.textContent = t || ''; e.style.color = ok ? '#15803d' : (ok === null ? '#555' : '#b91c1c'); } };
    const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
    const fmtHora = iso => iso ? new Date(iso).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Bogota' }) : '—';
    const haceMin = iso => { if (!iso) return 'sin señal'; const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'ahora' : m < 60 ? `hace ${m} min` : `hace ${Math.floor(m / 60)} h ${m % 60} min`; };
    const abrevDias = d => (d || []).map(x => x.slice(0, 3)).join('-');

    let empresas = [], comunasCache = {};
    const al = () => ctx.alcance() || {};
    const miEmpresa = () => { const o = al().organizacion; return o && /^empresa_aseo/.test(o.tipo || '') ? o : null; };
    async function cargarEmpresas() {
        const { data } = await db.from('organizaciones').select('id,nombre,tipo,activo').in('tipo', ['empresa_aseo_publica', 'empresa_aseo_privada']).order('nombre');
        empresas = data || [];
        return empresas;
    }
    function selectorEmpresa(id, actual) {
        const mia = miEmpresa();
        if (mia) return `<input type="hidden" id="${id}" value="${mia.id}"><div class="re-fija">🚛 ${esc(mia.nombre)}</div>`;
        return `<select id="${id}"><option value="">— Elige la empresa de aseo —</option>${empresas.map(e => `<option value="${e.id}" ${e.id === actual ? 'selected' : ''}>${esc(e.nombre)}${e.activo === false ? ' (suspendida)' : ''}</option>`).join('')}</select>`;
    }
    const nombreEmpresa = id => (empresas.find(e => e.id === id) || miEmpresa() || {}).nombre || 'Sin empresa';
    async function comunas(mun) {
        if (mun !== 'Floridablanca') return [];
        if (comunasCache[mun]) return comunasCache[mun];
        try { const r = await fetch('data/floridablanca_comunas.json?v=1'); comunasCache[mun] = r.ok ? (await r.json()).features : []; } catch (e) { comunasCache[mun] = []; }
        return comunasCache[mun];
    }
    function mapaNuevo(id) {
        const m = L.map(id).setView([7.07, -73.09], 13);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(m);
        setTimeout(() => m.invalidateSize(), 200);
        return m;
    }
    async function dibujarComunas(mapa, mun) {
        (await comunas(mun)).forEach(f => L.geoJSON(f, { style: { color: '#64748b', weight: 1, dashArray: '4 3', fill: false }, interactive: false }).addTo(mapa));
    }

    /* ================= 1) IMPORTAR PDF ================= */
    let imp = null;   // { id, municipio, organizacion_id, archivo, rutas: [{..., incluir, color, items:[{nombre, estado, barrio, lat, lng}]}] }
    let mapaImp = null, capaImp = null, ubicando = null;

    async function pintarImportar() {
        const c = el('rtImportar'); if (!c) return;
        await cargarEmpresas();
        c.innerHTML = `<div class="card-admin-banner">
            <h3>📄 Importar rutas desde el PDF de la empresa</h3>
            <p class="rt-ayuda">Sube el PDF de <b>frecuencias y horarios</b> (recolección diurna, nocturna o barrido). La plataforma lo lee, lo cruza con los barrios del mapa y te muestra un resumen. <b>Nada se guarda hasta que aceptes.</b></p>
            <div class="form-banner-grid">
                <div class="form-banner-group"><label>Empresa de aseo</label>${selectorEmpresa('impEmpresa')}</div>
                <div class="form-banner-group"><label>Municipio</label><select id="impMun">${MUNICIPIOS.map(m => `<option ${m === 'Floridablanca' ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
                <div class="form-banner-group"><label>Archivo PDF (máx. 6 MB)</label><input type="file" id="impArchivo" accept="application/pdf"></div>
                <div class="form-banner-group" style="align-self:end;"><button type="button" class="btn-publicar-banner" id="impBtnLeer" onclick="reImpLeer()">🔎 Leer PDF</button></div>
            </div>
            <p id="impAviso" class="rt-info"></p>
            <div id="impResultado"></div>
        </div>
        <div class="card-admin-banner"><h3>🗂️ Importaciones anteriores</h3><div id="impHistorial">Cargando...</div></div>`;
        pintarHistorial();
    }

    async function pintarHistorial() {
        const c = el('impHistorial'); if (!c) return;
        const { data, error } = await db.from('importaciones_rutas').select('id,created_at,municipio,archivo_nombre,servicio,estado,creado_por,aceptado_por,aceptado_at,rutas_creadas,organizacion_id').order('created_at', { ascending: false }).limit(30);
        if (error) { c.innerHTML = `<span style="color:#b91c1c;">${esc(error.message)}</span>`; return; }
        c.innerHTML = (data || []).length ? `<div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th>Fecha</th><th>Empresa</th><th>Archivo</th><th>Servicio</th><th>Estado</th><th>Rutas</th></tr></thead><tbody>
            ${data.map(i => `<tr><td>${new Date(i.created_at).toLocaleString('es-CO')}</td><td>${esc(nombreEmpresa(i.organizacion_id))}</td><td>${esc(i.archivo_nombre || '')}<br><small>${esc(i.municipio)} · ${esc(i.creado_por || '')}</small></td>
              <td>${esc(i.servicio)}</td><td><span class="re-chip re-${i.estado}">${i.estado === 'aceptada' ? '✅ Aceptada' : i.estado === 'descartada' ? '✖ Descartada' : '📝 Borrador'}</span>${i.aceptado_por ? `<br><small>${esc(i.aceptado_por)}</small>` : ''}</td>
              <td>${i.rutas_creadas || 0}${i.estado === 'borrador' ? ` <button type="button" class="rt-btn" onclick="reImpAbrir(${i.id})">Revisar</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
            : '<div class="rt-vacio">Aún no se ha importado ningún PDF.</div>';
    }

    const aBase64 = f => new Promise((ok, mal) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => mal(r.error); r.readAsDataURL(f); });

    async function leer() {
        const f = el('impArchivo').files[0], mun = el('impMun').value, org = el('impEmpresa').value || null;
        if (!org) { aviso('impAviso', 'Elige la empresa de aseo dueña de las rutas.'); return; }
        if (!f) { aviso('impAviso', 'Elige el archivo PDF.'); return; }
        if (f.type !== 'application/pdf' || f.size > 6 * 1024 * 1024) { aviso('impAviso', 'Debe ser un PDF de máximo 6 MB.'); return; }
        const btn = el('impBtnLeer'); btn.disabled = true;
        try {
            aviso('impAviso', '⏳ Leyendo el PDF con IA (puede tardar hasta un minuto)...', null);
            const b64 = await aBase64(f);
            const ruta = `${org}/${Date.now()}-${f.name.replace(/[^\w.-]+/g, '_')}`;
            const sub = await db.storage.from('rutas-pdf').upload(ruta, f, { contentType: 'application/pdf' });
            const { data, error } = await db.functions.invoke('importar-rutas-pdf', { body: { pdf_base64: b64, municipio: mun } });
            let msg = data && data.error;
            if (error) { try { msg = (await error.context.json()).error; } catch (e) { msg = msg || error.message; } }
            if (msg || !data || !data.rutas) throw new Error(msg || 'Sin respuesta');
            aviso('impAviso', '⏳ Cruzando los sectores con los barrios del mapa...', null);
            const rutas = await emparejar(data.rutas, mun);
            const servicios = new Set(rutas.map(r => r.servicio));
            const { data: fila, error: e2 } = await db.from('importaciones_rutas').insert([{ organizacion_id: org, municipio: mun, archivo_nombre: f.name, archivo_path: sub.error ? null : ruta,
                servicio: servicios.size > 1 ? 'mixto' : [...servicios][0], datos: { empresa_pdf: data.empresa, rutas } }]).select().single();
            if (e2) throw e2;
            imp = { id: fila.id, municipio: mun, organizacion_id: org, archivo: f.name, rutas };
            aviso('impAviso', `✅ Encontramos ${rutas.length} ruta(s). Revisa el resumen y acepta para cargarlas.`, true);
            pintarResumen(); pintarHistorial();
        } catch (e) { aviso('impAviso', 'No se pudo importar: ' + e.message); }
        finally { btn.disabled = false; }
    }

    async function abrir(id) {
        const { data } = await db.from('importaciones_rutas').select('*').eq('id', id).single();
        if (!data) return;
        imp = { id: data.id, municipio: data.municipio, organizacion_id: data.organizacion_id, archivo: data.archivo_nombre, rutas: data.datos.rutas || [] };
        pintarResumen();
        el('impResultado').scrollIntoView({ behavior: 'smooth' });
    }

    async function emparejar(rutas, mun) {
        const { data: bs } = await db.from('barrios_geo').select('barrio,centro_lat,centro_lng,comuna').eq('municipio', mun).not('oculto', 'is', true);
        const idx = new Map((bs || []).map(b => [clave(b.barrio), b]));
        const buscar = n => {
            const k = clave(n); if (!k) return null;
            if (idx.has(k)) return idx.get(k);
            for (const [kk, b] of idx) if (kk.length > 4 && k.length > 4 && (kk === k + 's' || k === kk + 's' || kk.startsWith(k) || k.startsWith(kk))) return b;
            return null;
        };
        const geocache = {};
        for (const [i, r] of rutas.entries()) {
            r.incluir = true; r.color = COLORES[i % COLORES.length];
            r.items = [];
            for (const s of r.sectores) {
                const b = buscar(s);
                if (b) r.items.push({ nombre: s, estado: 'mapa', barrio: b.barrio, lat: b.centro_lat, lng: b.centro_lng, comuna: b.comuna });
                else r.items.push({ nombre: s, estado: 'pendiente' });
            }
        }
        // Lo que no está en el mapa se busca en OpenStreetMap (1 consulta por segundo, como pide su política de uso)
        const pendientes = [...new Set(rutas.flatMap(r => r.items.filter(x => x.estado === 'pendiente').map(x => x.nombre)))].slice(0, 60);
        const lats = (bs || []).map(b => b.centro_lat), lngs = (bs || []).map(b => b.centro_lng);
        const caja = lats.length ? [Math.min(...lngs) - 0.02, Math.max(...lats) + 0.02, Math.max(...lngs) + 0.02, Math.min(...lats) - 0.02].join(',') : '';
        for (const [n, nombre] of pendientes.entries()) {
            aviso('impAviso', `⏳ Ubicando en el mapa los sectores que faltan (${n + 1}/${pendientes.length}): ${nombre}`, null);
            try {
                const u = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=co${caja ? '&bounded=1&viewbox=' + caja : ''}&q=${encodeURIComponent(nombre + ', ' + mun)}`;
                const j = await (await fetch(u)).json();
                const ok = (j || []).find(x => (x.category === 'place' && /neighbourhood|suburb|quarter|hamlet|locality/.test(x.type)) || (x.category === 'landuse' && x.type === 'residential'));
                if (ok && clave(ok.name).slice(0, 5) === clave(nombre).slice(0, 5)) geocache[nombre] = { lat: +ok.lat, lng: +ok.lon, osm: ok.name };
            } catch (e) {}
            await new Promise(r => setTimeout(r, 1100));
        }
        rutas.forEach(r => r.items.forEach(x => { if (x.estado === 'pendiente') { const g = geocache[x.nombre]; if (g) Object.assign(x, { estado: 'aproximado', barrio: x.nombre, lat: g.lat, lng: g.lng, ref: g.osm }); else x.estado = 'sin_ubicar'; } }));
        return rutas;
    }

    async function guardarBorrador() { if (imp) await db.from('importaciones_rutas').update({ datos: { rutas: imp.rutas } }).eq('id', imp.id); }

    function pintarResumen() {
        const c = el('impResultado'); if (!c || !imp) return;
        const inc = imp.rutas.filter(r => r.incluir);
        const items = inc.flatMap(r => r.items), unicos = new Set(items.map(x => clave(x.nombre)));
        const n = e => items.filter(x => x.estado === e).length;
        c.innerHTML = `<div class="re-kpis">
              <div><b>${inc.length}</b><span>rutas a cargar</span></div><div><b>${unicos.size}</b><span>barrios / sectores</span></div>
              <div class="ok"><b>${n('mapa')}</b><span>en el mapa</span></div><div class="med"><b>${n('aproximado')}</b><span>ubicación aproximada</span></div>
              <div class="mal"><b>${n('sin_ubicar')}</b><span>sin ubicar</span></div><div><b>${inc.reduce((a, r) => a + r.tramos.length, 0)}</b><span>tramos de vía</span></div></div>
            <div class="re-layout"><div><div id="impMapa" class="re-mapa"></div><p class="rt-leyenda">Cada color es una ruta · ● en el mapa · ◌ ubicación aproximada · las líneas punteadas son las comunas. ${ubicando ? `<b style="color:#b91c1c;">Toca el mapa para ubicar «${esc(ubicando.item.nombre)}»</b>` : ''}</p></div>
            <div class="re-rutas">${imp.rutas.map((r, i) => `<details class="re-ruta" ${i < 2 ? 'open' : ''}><summary>
                <input type="checkbox" ${r.incluir ? 'checked' : ''} onclick="event.stopPropagation(); reImpIncluir(${i}, this.checked)">
                <span class="rt-barrita" style="background:${r.color}"></span>
                <b>${esc(r.macroruta)}</b> <span class="re-chip ${r.servicio === 'barrido' ? 're-barrido' : 're-reco'}">${r.servicio === 'barrido' ? '🧹 Barrido' : '🚛 Recolección'}</span>
                <small>${esc(abrevDias(r.dias))} · ${esc(r.hora_inicio || '--:--')}–${esc(r.hora_fin || '--:--')} · ${r.turno === 'nocturno' ? '🌙' : '☀️'}</small></summary>
                <ul>${r.items.map((x, j) => `<li class="re-${x.estado}">${x.estado === 'mapa' ? '✅' : x.estado === 'aproximado' ? '🟡' : '❓'} ${esc(x.nombre)}${x.barrio && clave(x.barrio) !== clave(x.nombre) ? ` <small>→ ${esc(x.barrio)}</small>` : ''}
                  ${x.estado !== 'mapa' ? `<button type="button" class="rt-btn" onclick="reImpUbicar(${i},${j})">📍 ${x.estado === 'sin_ubicar' ? 'Ubicar' : 'Corregir'}</button>` : ''}</li>`).join('')}
                  ${r.tramos.map(t => `<li class="re-tramo">🛣️ ${esc(t)}</li>`).join('')}</ul>
                ${r.notas ? `<p class="rt-ayuda">${esc(r.notas)}</p>` : ''}</details>`).join('')}</div></div>
            <p class="rt-ayuda">Los sectores ❓ sin ubicar se guardan como texto dentro de la ruta. Si los ubicas en el mapa (📍), se agregan como barrios nuevos al aceptar.</p>
            <div class="rt-botones"><button type="button" class="btn-publicar-banner" style="margin:0;" id="impBtnAceptar" onclick="reImpAceptar()">✅ Aceptar y cargar ${inc.length} ruta(s)</button>
            <button type="button" class="btn-reset-filters" style="margin:0;" onclick="reImpDescartar()">✖ Descartar</button></div>`;
        if (mapaImp) { mapaImp.remove(); mapaImp = null; }
        mapaImp = mapaNuevo('impMapa');
        dibujarComunas(mapaImp, imp.municipio);
        capaImp = L.featureGroup().addTo(mapaImp);
        inc.forEach(r => r.items.filter(x => x.lat != null).forEach(x => {
            L.circleMarker([x.lat, x.lng], { radius: x.estado === 'mapa' ? 7 : 6, color: r.color, weight: 2, fillColor: r.color, fillOpacity: x.estado === 'mapa' ? 0.75 : 0.15, dashArray: x.estado === 'mapa' ? null : '3 3' })
                .bindTooltip(`${x.nombre} · ${r.macroruta}`).addTo(capaImp);
        }));
        try { mapaImp.fitBounds(capaImp.getBounds(), { padding: [20, 20] }); } catch (e) {}
        mapaImp.on('click', e => {
            if (!ubicando) return;
            Object.assign(ubicando.item, { estado: 'manual', barrio: ubicando.item.nombre, lat: e.latlng.lat, lng: e.latlng.lng });
            // El mismo sector en otras rutas queda ubicado también
            imp.rutas.forEach(r => r.items.forEach(x => { if (clave(x.nombre) === clave(ubicando.item.nombre) && x.lat == null) Object.assign(x, { estado: 'manual', barrio: x.nombre, lat: e.latlng.lat, lng: e.latlng.lng }); }));
            ubicando = null; guardarBorrador(); pintarResumen();
        });
    }

    async function aceptar() {
        const inc = imp.rutas.filter(r => r.incluir);
        if (!inc.length) { alert('Marca al menos una ruta.'); return; }
        if (!confirm(`¿Cargar ${inc.length} ruta(s) de ${nombreEmpresa(imp.organizacion_id)} en ${imp.municipio}? Quedarán como Programadas.`)) return;
        const btn = el('impBtnAceptar'); btn.disabled = true; btn.textContent = 'Cargando...';
        try {
            // Barrios nuevos (ubicados a mano o aproximados) se agregan al mapa del municipio
            const nuevos = new Map();
            inc.forEach(r => r.items.filter(x => ['manual', 'aproximado'].includes(x.estado)).forEach(x => nuevos.set(clave(x.nombre), x)));
            if (nuevos.size) {
                const filas = [...nuevos.values()].map(x => ({ municipio: imp.municipio, barrio: x.nombre, centro_lat: x.lat, centro_lng: x.lng, fuente: x.estado === 'manual' ? 'Ubicado al importar PDF' : 'OpenStreetMap (búsqueda)', tipo: 'barrio', oculto: false,
                    geojson: { type: 'Feature', properties: { name: x.nombre }, geometry: { type: 'Point', coordinates: [x.lng, x.lat] } } }));
                const { error } = await db.from('barrios_geo').upsert(filas, { onConflict: 'municipio,barrio', ignoreDuplicates: true });
                if (error) throw error;
            }
            let creadas = 0;
            for (const r of inc) {
                const ubicados = r.items.filter(x => x.lat != null);
                const vistos = new Set();
                const barrios = ubicados.filter(x => { const k = clave(x.barrio); if (vistos.has(k)) return false; vistos.add(k); return true; })
                    .map(x => ({ barrio: x.barrio, municipio: imp.municipio, lat: x.lat, lng: x.lng, comuna: x.comuna || null }));
                const tramos = [...r.tramos, ...r.items.filter(x => x.lat == null).map(x => 'Sector sin ubicar: ' + x.nombre)];
                const fila = {
                    nombre: `${r.macroruta} · ${abrevDias(r.dias)}${r.turno === 'nocturno' ? ' (noche)' : ''}`.slice(0, 100), municipio: imp.municipio, color: r.color,
                    barrios, geometria: null, dias: r.dias.join(', '), hora: r.hora_inicio || null, hora_fin: r.hora_fin || null, servicio: r.servicio, macroruta: r.macroruta, tramos,
                    tipo_servicio: r.servicio === 'barrido' ? 'Barrido y limpieza de vías' : 'Recolección de residuos ordinarios', organizacion_id: imp.organizacion_id, importacion_id: imp.id,
                    activo: true, estado_hoy: 'programada', fecha_estado: hoy(), creado_por: ctx.email()
                };
                const { data, error } = await db.from('rutas_planes').insert([fila]).select('id').single();
                if (error) throw error;
                await db.rpc('rutas_sincronizar_plan', { p_plan: data.id });
                creadas++;
            }
            await db.from('importaciones_rutas').update({ estado: 'aceptada', aceptado_por: ctx.email(), aceptado_at: new Date().toISOString(), rutas_creadas: creadas, datos: { rutas: imp.rutas } }).eq('id', imp.id);
            el('impResultado').innerHTML = `<div class="re-exito">✅ Se cargaron ${creadas} ruta(s). Ya aparecen en <b>Rutas de recolección</b>${inc.some(r => r.servicio === 'barrido') ? ' y las de barrido se pueden asignar a una cuadrilla en <b>Barrido y cuadrillas</b>' : ''}.</div>`;
            imp = null; pintarHistorial(); ctx.refrescarRutas();
        } catch (e) { alert('No se pudo cargar: ' + e.message); btn.disabled = false; btn.textContent = 'Reintentar'; }
    }

    async function descartar() {
        if (!imp || !confirm('¿Descartar esta importación? No se cargará ninguna ruta.')) return;
        await db.from('importaciones_rutas').update({ estado: 'descartada' }).eq('id', imp.id);
        imp = null; el('impResultado').innerHTML = ''; aviso('impAviso', 'Importación descartada.', null); pintarHistorial();
    }

    /* ================= 2) BARRIDO ================= */
    let tabBarrido = 'vivo', areaActual = 'barrido', pendientes = [], cuadrillas = [], operarios = [], planesBarrido = [], mapaVivo = null, capaVivo = null, capaRastro = null, canal = null, relojVivo = null;

    async function cargarBarrido() {
        const [c, o, p] = await Promise.all([
            db.from('barrido_cuadrillas').select('*').eq('area', areaActual).order('nombre'),
            db.from('barrido_operarios').select('*').eq('area', areaActual).order('nombre'),
            db.from('rutas_planes').select('id,nombre,municipio,dias,hora,hora_fin,barrios,organizacion_id,servicio').eq('servicio', areaActual === 'recoleccion' ? 'recoleccion' : 'barrido').order('nombre')
        ]);
        const err = [c, o, p].find(r => r.error);
        if (err) return err.error.message;
        cuadrillas = c.data || []; operarios = (o.data || []).filter(x => x.aprobacion === 'aprobado'); pendientes = (o.data || []).filter(x => x.aprobacion === 'pendiente'); planesBarrido = p.data || [];
        return null;
    }

    // Textos según el área: barrido (cuadrillas de barrido) o recolección (tripulaciones del camión)
    const TX = () => areaActual === 'recoleccion'
        ? { tit: '🚛 Tripulaciones de camión', grupo: 'Tripulación', grupos: 'Tripulaciones', ej: 'Ej: Camión 12 · Macroruta F', ruta: 'Ruta de recolección asignada', persona: 'Trabajador', personas: 'Personal', archivo: 'recoleccion',
            ayuda: 'Conductores y ayudantes del camión entran a <b>CicloGo</b> con su código (o se registran allí y tú los apruebas) y marcan <b>Iniciar jornada</b>, <b>Descanso</b> o <b>Terminar</b>. Mientras trabajan, el camión se ve aquí en vivo y se suman horas, kilómetros y barrios recorridos.' }
        : { tit: '🧹 Barrido y limpieza', grupo: 'Cuadrilla', grupos: 'Cuadrillas', ej: 'Ej: Cuadrilla F-100', ruta: 'Ruta de barrido asignada', persona: 'Operario', personas: 'Operarios', archivo: 'barrido',
            ayuda: 'Los operarios entran a <b>CicloGo</b> con su código (o se registran allí y tú los apruebas) y marcan <b>Iniciar jornada</b>, <b>Descanso</b> o <b>Terminar</b>. Mientras trabajan, su ubicación se ve aquí en vivo y se suman horas, kilómetros y barrios cubiertos.' };
    const CARGOS = () => areaActual === 'recoleccion'
        ? { conductor: 'Conductor', ayudante: 'Ayudante / operario de recolección', supervisor: 'Supervisor', otro: 'Otro' }
        : { operario: 'Operario de barrido', supervisor: 'Supervisor', conductor: 'Conductor', otro: 'Otro' };
    async function pintarBarrido(tab, area) {
        if (area && area !== areaActual) { areaActual = area; tabBarrido = 'vivo'; }
        const otro = el(areaActual === 'recoleccion' ? 'rtBarrido' : 'rtTripulacion'); if (otro) otro.innerHTML = '';
        const c = el(areaActual === 'recoleccion' ? 'rtTripulacion' : 'rtBarrido'); if (!c) return;
        if (tab) tabBarrido = tab;
        if (mapaVivo) { mapaVivo.remove(); mapaVivo = null; }
        await cargarEmpresas();
        const err = await cargarBarrido();
        const t = TX();
        const tabs = { vivo: '📡 En vivo', operarios: '👷 ' + t.personas, aprobar: '✅ Por aprobar' + (pendientes.length ? ` (${pendientes.length})` : ''), cuadrillas: '👥 ' + t.grupos, horas: '⏱️ Horas', metas: '🎯 Metas y KPIs' };
        c.innerHTML = `<div class="card-admin-banner">
            <h3>${t.tit}</h3>
            <p class="rt-ayuda">${t.ayuda}</p>
            <div class="re-tabs">${Object.entries(tabs).map(([k, t]) => `<button type="button" class="${k === tabBarrido ? 'activo' : ''}" onclick="reBarrido('${k}')">${t}</button>`).join('')}</div>
            ${err ? `<p style="color:#b91c1c;">${esc(err)}</p>` : '<div id="reBarridoCont"></div>'}</div>`;
        if (err) return;
        if (relojVivo) { clearInterval(relojVivo); relojVivo = null; }
        ({ vivo: pintarVivo, operarios: pintarOperarios, aprobar: pintarAprobar, cuadrillas: pintarCuadrillas, horas: pintarHoras, metas: pintarMetas })[tabBarrido]();
    }
    const nombreCuadrilla = id => (cuadrillas.find(c => c.id === id) || {}).nombre || 'Sin cuadrilla';
    const chipOp = e => { const x = ESTADOS_OP[e] || ESTADOS_OP.desconectado; return `<span class="re-chip" style="border-color:${x[2]};color:${x[2]}">${x[0]} ${x[1]}</span>`; };

    // ---- Cuadrillas
    function pintarCuadrillas() {
        const c = el('reBarridoCont');
        c.innerHTML = `<form class="form-banner-grid" onsubmit="event.preventDefault(); reCuadrillaGuardar()">
              <div class="form-banner-group"><label>Nombre de la ${TX().grupo.toLowerCase()}</label><input id="cuNombre" required maxlength="80" placeholder="${TX().ej}"></div>
              ${areaActual === 'recoleccion' ? '<div class="form-banner-group"><label>Placa del camión</label><input id="cuPlaca" maxlength="10" placeholder="Ej: XYZ123" style="text-transform:uppercase;"></div>' : ''}
              <div class="form-banner-group"><label>Empresa</label>${selectorEmpresa('cuEmpresa')}</div>
              <div class="form-banner-group"><label>Municipio</label><select id="cuMun">${MUNICIPIOS.map(m => `<option ${m === 'Floridablanca' ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
              <div class="form-banner-group"><label>Turno</label><select id="cuTurno"><option value="diurno">☀️ Diurno</option><option value="nocturno">🌙 Nocturno</option><option value="mixto">Mixto</option></select></div>
              <div class="form-banner-group"><label>Supervisor</label><input id="cuSupervisor" maxlength="120"></div>
              <div class="form-banner-group"><label>${TX().ruta}</label><select id="cuPlan"><option value="">— Sin ruta —</option>${planesBarrido.map(p => `<option value="${p.id}">${esc(p.nombre)} (${esc(p.municipio)})</option>`).join('')}</select></div>
              <div class="form-banner-group" style="align-self:end;"><button class="btn-publicar-banner" type="submit">➕ Crear ${TX().grupo.toLowerCase()}</button></div></form>
            <p id="cuAviso" class="rt-info"></p>
            ${planesBarrido.length ? '' : `<p class="rt-ayuda">💡 Aún no hay rutas de ${areaActual === 'recoleccion' ? 'recolección' : 'barrido'}: créalas en <b>Rutas de recolección</b> o impórtalas desde <b>Importar rutas (PDF)</b>.</p>`}
            <div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th>${TX().grupo}</th><th>Empresa</th><th>Ruta asignada</th><th>${TX().personas}</th><th>Activa</th><th></th></tr></thead><tbody>
            ${cuadrillas.map(q => `<tr><td><strong>${esc(q.nombre)}</strong><br><small>${esc(q.municipio)} · ${q.turno === 'nocturno' ? '🌙 Nocturno' : q.turno === 'mixto' ? 'Mixto' : '☀️ Diurno'}${q.supervisor ? ' · Sup.: ' + esc(q.supervisor) : ''}${q.vehiculo_placa ? ' · 🚛 ' + esc(q.vehiculo_placa) : ''}</small></td>
              <td>${esc(nombreEmpresa(q.organizacion_id))}</td>
              <td><select onchange="reCuadrillaCampo(${q.id}, 'plan_id', this.value || null)"><option value="">— Sin ruta —</option>${planesBarrido.map(p => `<option value="${p.id}" ${p.id === q.plan_id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}</select></td>
              <td>${operarios.filter(o => o.cuadrilla_id === q.id).length}</td>
              <td><input type="checkbox" ${q.activo ? 'checked' : ''} onchange="reCuadrillaCampo(${q.id}, 'activo', this.checked)"></td>
              <td><button type="button" class="rt-btn rt-mal" onclick="reCuadrillaBorrar(${q.id})">🗑️</button></td></tr>`).join('') || `<tr><td colspan="6" class="rt-vacio">Crea la primera ${TX().grupo.toLowerCase()}.</td></tr>`}</tbody></table></div>`;
    }
    async function guardarCuadrilla() {
        const org = el('cuEmpresa').value || null;
        if (!org) { aviso('cuAviso', 'Elige la empresa.'); return; }
        const { error } = await db.from('barrido_cuadrillas').insert([{ nombre: el('cuNombre').value.trim(), organizacion_id: org, municipio: el('cuMun').value, turno: el('cuTurno').value,
            supervisor: el('cuSupervisor').value.trim() || null, plan_id: el('cuPlan').value ? Number(el('cuPlan').value) : null,
            area: areaActual, vehiculo_placa: el('cuPlaca') ? (el('cuPlaca').value.trim().toUpperCase() || null) : null }]);
        if (error) { aviso('cuAviso', error.message); return; }
        pintarBarrido('cuadrillas');
    }
    async function campoCuadrilla(id, campo, valor) {
        const { error } = await db.from('barrido_cuadrillas').update({ [campo]: campo === 'plan_id' && valor ? Number(valor) : valor }).eq('id', id);
        if (error) alert(error.message);
    }
    async function borrarCuadrilla(id) {
        if (!confirm('¿Borrar la cuadrilla? Sus operarios quedan sin cuadrilla.')) return;
        const { error } = await db.from('barrido_cuadrillas').delete().eq('id', id);
        if (error) alert(error.message); else pintarBarrido('cuadrillas');
    }

    // ---- Operarios
    const nuevoCodigo = () => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', n = new Uint32Array(8); crypto.getRandomValues(n); return [...n].map(x => a[x % a.length]).join(''); };
    function pintarOperarios() {
        const c = el('reBarridoCont');
        c.innerHTML = `<form class="form-banner-grid" onsubmit="event.preventDefault(); reOperarioGuardar()">
              <div class="form-banner-group"><label>Nombre completo</label><input id="opNombre" required maxlength="120"></div>
              <div class="form-banner-group"><label>Documento</label><input id="opDoc" maxlength="20" inputmode="numeric"></div>
              <div class="form-banner-group"><label>Celular</label><input id="opTel" maxlength="20" inputmode="tel"></div>
              <div class="form-banner-group"><label>Cargo</label><select id="opCargo">${Object.entries(CARGOS()).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
              <div class="form-banner-group"><label>${TX().grupo}</label><select id="opCuadrilla"><option value="">— Sin asignar —</option>${cuadrillas.filter(q => q.activo).map(q => `<option value="${q.id}">${esc(q.nombre)}</option>`).join('')}</select></div>
              <div class="form-banner-group" style="align-self:end;"><button class="btn-publicar-banner" type="submit">➕ Agregar ${TX().persona.toLowerCase()}</button></div></form>
            <p id="opAviso" class="rt-info"></p>
            <div class="rt-botones"><input type="search" id="opBuscar" placeholder="🔎 Buscar por nombre o documento" oninput="reOperariosFiltrar()" style="flex:1; padding:8px;">
              <button type="button" class="btn-chat-admin" onclick="reOperariosCSV()">⬇️ Exportar CSV</button></div>
            <div id="opTabla"></div>`;
        filtrarOperarios();
    }
    function filtrarOperarios() {
        const q = String((el('opBuscar') || {}).value || '').toLowerCase();
        const lista = operarios.filter(o => !q || o.nombre.toLowerCase().includes(q) || String(o.documento || '').includes(q));
        el('opTabla').innerHTML = `<div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th>${TX().persona}</th><th>${TX().grupo}</th><th>Código CicloGo</th><th>Estado</th><th>Activo</th><th></th></tr></thead><tbody>
          ${lista.map(o => `<tr><td><strong>${esc(o.nombre)}</strong><br><small>${esc(CARGOS()[o.cargo] || o.cargo)}${o.origen === 'ciclogo' ? ' · 📱 registrado en CicloGo' : ''}${o.documento ? ' · CC ' + esc(o.documento) : ''}${o.telefono ? ' · ' + esc(o.telefono) : ''}</small></td>
            <td><select onchange="reOperarioCampo(${o.id}, 'cuadrilla_id', this.value ? Number(this.value) : null)"><option value="">— Sin cuadrilla —</option>${cuadrillas.map(q => `<option value="${q.id}" ${q.id === o.cuadrilla_id ? 'selected' : ''}>${esc(q.nombre)}</option>`).join('')}</select></td>
            <td><code class="re-codigo">${esc(o.codigo_acceso || '—')}</code> <button type="button" class="rt-btn" title="Copiar" onclick="navigator.clipboard.writeText('${esc(o.codigo_acceso || '')}')">📋</button><button type="button" class="rt-btn" title="Generar otro código (el anterior deja de servir)" onclick="reOperarioCodigo(${o.id})">🔄</button></td>
            <td>${chipOp(o.estado)}<br><small>${haceMin(o.ultima_senal)}</small></td>
            <td><input type="checkbox" ${o.activo ? 'checked' : ''} onchange="reOperarioCampo(${o.id}, 'activo', this.checked)"></td>
            <td><button type="button" class="rt-btn rt-mal" onclick="reOperarioBorrar(${o.id})">🗑️</button></td></tr>`).join('') || '<tr><td colspan="6" class="rt-vacio">Agrega el personal que tienes en campo, o aprueba a quienes se registren en CicloGo.</td></tr>'}</tbody></table></div>
          <p class="rt-ayuda">Entrégale a cada persona su <b>código</b>: en CicloGo entra al <b>modo operario</b> y lo escribe. Si lo pierde o se retira, usa 🔄 o desactívalo.</p>`;
    }
    async function guardarOperario() {
        const cu = el('opCuadrilla').value ? Number(el('opCuadrilla').value) : null;
        const cuad = cuadrillas.find(q => q.id === cu);
        const org = cuad ? cuad.organizacion_id : (miEmpresa() || {}).id || null;
        if (!org) { aviso('opAviso', `Elige la ${TX().grupo.toLowerCase()} (así queda asociado a su empresa).`); return; }
        const { error } = await db.from('barrido_operarios').insert([{ nombre: el('opNombre').value.trim(), documento: el('opDoc').value.trim() || null, telefono: el('opTel').value.trim() || null,
            cargo: el('opCargo').value, cuadrilla_id: cu, organizacion_id: org, codigo_acceso: nuevoCodigo(), area: areaActual }]);
        if (error) { aviso('opAviso', error.message); return; }
        pintarBarrido('operarios');
    }
    async function campoOperario(id, campo, valor) {
        const { error } = await db.from('barrido_operarios').update({ [campo]: valor }).eq('id', id);
        if (error) alert(error.message); else { const o = operarios.find(x => x.id === id); if (o) o[campo] = valor; }
    }
    async function codigoOperario(id) {
        if (!confirm('¿Generar un código nuevo? El anterior deja de funcionar.')) return;
        await campoOperario(id, 'codigo_acceso', nuevoCodigo()); filtrarOperarios();
    }
    async function borrarOperario(id) {
        if (!confirm('¿Borrar el operario y su historial de jornadas? Si solo se retiró, mejor desactívalo.')) return;
        const { error } = await db.from('barrido_operarios').delete().eq('id', id);
        if (error) alert(error.message); else pintarBarrido('operarios');
    }
    // ---- Por aprobar: personas que se registraron solas en CicloGo
    function pintarAprobar() {
        const c = el('reBarridoCont');
        const opciones = `<option value="">— Sin asignar —</option>${cuadrillas.filter(q => q.activo).map(q => `<option value="${q.id}">${esc(q.nombre)}</option>`).join('')}`;
        c.innerHTML = `<p class="rt-ayuda">Aquí llegan las personas que se registraron en <b>CicloGo</b> eligiendo tu empresa. Revisa que sean de tu personal, asígnales ${TX().grupo === 'Tripulación' ? 'una tripulación' : 'una cuadrilla'} y apruébalas: desde ese momento entran con el código que CicloGo les mostró y aparecen en el mapa en vivo.</p>
          <div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th>Persona</th><th>Cargo</th><th>Solicitó</th><th>${TX().grupo}</th><th></th></tr></thead><tbody>
          ${pendientes.map(o => `<tr><td><strong>${esc(o.nombre)}</strong><br><small>${o.documento ? 'CC ' + esc(o.documento) : ''}${o.telefono ? ' · 📞 ' + esc(o.telefono) : ''}</small><br><small>${esc(nombreEmpresa(o.organizacion_id))}</small></td>
            <td>${esc(CARGOS()[o.cargo] || o.cargo)}</td><td><small>${new Date(o.created_at).toLocaleString('es-CO', { timeZone: 'America/Bogota' })}</small></td>
            <td><select id="apCu-${o.id}">${opciones}</select></td>
            <td style="white-space:nowrap;"><button type="button" class="btn-publicar-banner" onclick="reAprobar(${o.id})">✅ Aprobar</button> <button type="button" class="rt-btn rt-mal" onclick="reRechazar(${o.id})">✖ Rechazar</button></td></tr>`).join('')
            || '<tr><td colspan="5" class="rt-vacio">No hay solicitudes pendientes.</td></tr>'}</tbody></table></div>`;
    }
    async function aprobar(id) {
        const cu = el('apCu-' + id) && el('apCu-' + id).value ? Number(el('apCu-' + id).value) : null;
        const { error } = await db.from('barrido_operarios').update({ aprobacion: 'aprobado', cuadrilla_id: cu, motivo_rechazo: null }).eq('id', id);
        if (error) { alert(error.message); return; }
        pintarBarrido('aprobar');
    }
    async function rechazar(id) {
        const m = prompt('Motivo del rechazo (opcional):', 'No pertenece a nuestro personal');
        if (m === null) return;
        const { error } = await db.from('barrido_operarios').update({ aprobacion: 'rechazado', activo: false, motivo_rechazo: m.trim().slice(0, 200) || null }).eq('id', id);
        if (error) { alert(error.message); return; }
        pintarBarrido('aprobar');
    }
    function csv(nombre, filas) {
        const t = filas.map(f => f.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\n');
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + t], { type: 'text/csv' })); a.download = nombre; a.click();
    }
    const csvOperarios = () => csv(`personal_${TX().archivo}.csv`, [['Nombre', 'Documento', 'Celular', 'Cargo', TX().grupo, 'Código', 'Activo'],
        ...operarios.map(o => [o.nombre, o.documento, o.telefono, o.cargo, nombreCuadrilla(o.cuadrilla_id), o.codigo_acceso, o.activo ? 'Sí' : 'No'])]);

    // ---- En vivo
    async function pintarVivo() {
        const c = el('reBarridoCont');
        c.innerHTML = `<div class="re-kpis" id="vivoKpis"></div>
            <div class="re-layout"><div><div id="vivoMapa" class="re-mapa"></div><p class="rt-leyenda">🟢 en línea · 🟡 descanso · ⚪ desconectado (sin señal por más de 10 min). Toca un operario para ver su recorrido de hoy.</p></div>
            <div><select id="vivoCuadrilla" onchange="reVivoPintar()" style="width:100%; padding:8px; margin-bottom:8px;"><option value="">Todas: ${TX().grupos.toLowerCase()}</option>${cuadrillas.map(q => `<option value="${q.id}">${esc(q.nombre)}${q.vehiculo_placa ? ' · ' + esc(q.vehiculo_placa) : ''}</option>`).join('')}</select><div id="vivoLista" class="re-lista"></div></div></div>`;
        if (mapaVivo) { mapaVivo.remove(); mapaVivo = null; }
        mapaVivo = mapaNuevo('vivoMapa');
        dibujarComunas(mapaVivo, 'Floridablanca');
        capaVivo = L.featureGroup().addTo(mapaVivo); capaRastro = L.featureGroup().addTo(mapaVivo);
        // Rutas de barrido asignadas, de fondo
        planesBarrido.forEach(p => (p.barrios || []).forEach(b => L.circleMarker([b.lat, b.lng], { radius: 4, color: '#94a3b8', weight: 1, fillOpacity: 0.3 }).bindTooltip(`${b.barrio} · ${p.nombre}`).addTo(mapaVivo)));
        await refrescarVivo(true);
        relojVivo = setInterval(() => { if (!document.hidden && el('vivoMapa')) refrescarVivo(false); else if (!el('vivoMapa')) clearInterval(relojVivo); }, 30000);
        if (!canal) canal = db.channel('barrido-vivo').on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'barrido_operarios' }, pl => {
            const i = operarios.findIndex(o => o.id === pl.new.id); if (i >= 0 && pl.new.aprobacion === 'aprobado') { operarios[i] = { ...operarios[i], ...pl.new }; if (el('vivoMapa')) pintarVivoDatos(false); }
        }).subscribe();
    }
    async function refrescarVivo(ajustar) {
        await db.rpc('barrido_marcar_desconectados');
        const { data } = await db.from('barrido_operarios').select('*').eq('activo', true).eq('area', areaActual).eq('aprobacion', 'aprobado');
        operarios = data || operarios;
        pintarVivoDatos(ajustar);
    }
    function pintarVivoDatos(ajustar) {
        const cu = (el('vivoCuadrilla') || {}).value;
        const lista = operarios.filter(o => o.activo && (!cu || String(o.cuadrilla_id) === cu));
        const n = e => lista.filter(o => o.estado === e).length;
        el('vivoKpis').innerHTML = `<div class="ok"><b>${n('en_linea')}</b><span>🟢 en línea</span></div><div class="med"><b>${n('descanso')}</b><span>🟡 en descanso</span></div><div><b>${n('desconectado')}</b><span>⚪ desconectados</span></div><div><b>${lista.length}</b><span>${TX().personas.toLowerCase()} activos</span></div>`;
        capaVivo.clearLayers();
        lista.filter(o => o.ultima_lat != null).forEach(o => {
            const x = ESTADOS_OP[o.estado] || ESTADOS_OP.desconectado;
            L.circleMarker([o.ultima_lat, o.ultima_lng], { radius: 9, color: '#fff', weight: 2, fillColor: x[2], fillOpacity: 0.95 })
                .bindTooltip(`${o.nombre} · ${x[1]} · ${haceMin(o.ultima_senal)}`).on('click', () => rastro(o.id)).addTo(capaVivo);
        });
        if (ajustar) try { mapaVivo.fitBounds(capaVivo.getBounds(), { padding: [30, 30], maxZoom: 15 }); } catch (e) {}
        const orden = { en_linea: 0, descanso: 1, desconectado: 2 };
        el('vivoLista').innerHTML = lista.sort((a, b) => orden[a.estado] - orden[b.estado] || a.nombre.localeCompare(b.nombre)).map(o => `<button type="button" class="re-op" onclick="reVivoRastro(${o.id})">
            <span style="flex:1; text-align:left;"><b>${esc(o.nombre)}</b><br><small>${esc(nombreCuadrilla(o.cuadrilla_id))}</small></span><span>${chipOp(o.estado)}<br><small>${haceMin(o.ultima_senal)}</small></span></button>`).join('') || '<div class="rt-vacio">No hay operarios activos.</div>';
    }
    async function rastro(id) {
        const o = operarios.find(x => x.id === id); if (!o) return;
        const { data: j } = await db.from('barrido_jornadas').select('id,inicio,fin,minutos_descanso,metros_recorridos,barrios_cubiertos').eq('operario_id', id).eq('fecha', hoy()).order('inicio');
        capaRastro.clearLayers();
        const ids = (j || []).map(x => x.id);
        if (ids.length) {
            const { data: pts } = await db.from('barrido_ubicaciones').select('lat,lng,created_at').in('jornada_id', ids).order('created_at').limit(3000);
            if ((pts || []).length > 1) { const l = L.polyline(pts.map(p => [p.lat, p.lng]), { color: '#2563eb', weight: 4, opacity: 0.8 }).addTo(capaRastro); mapaVivo.fitBounds(l.getBounds(), { padding: [30, 30] }); }
        }
        const km = (j || []).reduce((a, x) => a + Number(x.metros_recorridos || 0), 0) / 1000;
        const barrios = [...new Set((j || []).flatMap(x => x.barrios_cubiertos || []))];
        if (o.ultima_lat != null) L.popup().setLatLng([o.ultima_lat, o.ultima_lng]).setContent(`<b>${esc(o.nombre)}</b><br>${(j || []).length ? `Inició ${fmtHora(j[0].inicio)} · ${km.toFixed(1)} km<br>${barrios.length} barrio(s): ${esc(barrios.join(', '))}` : 'Sin jornada hoy'}`).openOn(mapaVivo);
    }

    // ---- Horas (jornadas)
    // Una jornada abierta de un día anterior (nadie marcó Terminar) cuenta máximo 12 horas
    const finDe = j => j.fin ? new Date(j.fin) : (j.fecha === hoy() ? new Date() : new Date(Math.min(Date.now(), new Date(j.inicio).getTime() + 12 * 3600e3)));
    const horasDe = j => { const fin = finDe(j); const desc = j.minutos_descanso + (j.descanso_desde && j.fecha === hoy() ? (Date.now() - new Date(j.descanso_desde)) / 60000 : 0); return Math.max(0, (fin - new Date(j.inicio)) / 3600000 - desc / 60); };
    async function jornadasEntre(d1, d2) {
        const { data, error } = await db.from('barrido_jornadas').select('*').gte('fecha', d1).lte('fecha', d2).order('inicio').limit(5000);
        if (error) throw error;
        const ids = new Set(operarios.map(o => o.id));
        return (data || []).filter(j => ids.has(j.operario_id));
    }
    function pintarHoras() {
        const c = el('reBarridoCont');
        const d = new Date(); const lunes = new Date(d); lunes.setDate(d.getDate() - ((d.getDay() + 6) % 7));
        c.innerHTML = `<div class="rt-botones"><label>Desde <input type="date" id="hrDesde" value="${lunes.toISOString().slice(0, 10)}"></label><label>Hasta <input type="date" id="hrHasta" value="${hoy()}"></label>
            <select id="hrCuadrilla"><option value="">Todas: ${TX().grupos.toLowerCase()}</option>${cuadrillas.map(q => `<option value="${q.id}">${esc(q.nombre)}</option>`).join('')}</select>
            <button type="button" class="btn-chat-admin" onclick="reHorasPintar()">Ver</button><button type="button" class="btn-chat-admin" onclick="reHorasCSV()">⬇️ CSV</button></div><div id="hrTabla">Cargando...</div>`;
        pintarHorasTabla();
    }
    let ultimasHoras = [];
    async function pintarHorasTabla() {
        try {
            const cu = el('hrCuadrilla').value;
            const js = (await jornadasEntre(el('hrDesde').value, el('hrHasta').value)).filter(j => !cu || String(j.cuadrilla_id) === cu);
            const por = new Map();
            js.forEach(j => { const r = por.get(j.operario_id) || { dias: new Set(), horas: 0, desc: 0, km: 0, barrios: new Set(), jornadas: 0, primera: null }; r.dias.add(j.fecha); r.horas += horasDe(j); r.desc += j.minutos_descanso; r.km += Number(j.metros_recorridos || 0) / 1000; (j.barrios_cubiertos || []).forEach(b => r.barrios.add(b)); r.jornadas++; por.set(j.operario_id, r); });
            ultimasHoras = [...por.entries()].map(([id, r]) => ({ op: operarios.find(o => o.id === id) || { nombre: 'Operario ' + id }, ...r }));
            const tot = ultimasHoras.reduce((a, r) => ({ h: a.h + r.horas, km: a.km + r.km }), { h: 0, km: 0 });
            el('hrTabla').innerHTML = `<div class="re-kpis"><div><b>${ultimasHoras.length}</b><span>${TX().personas.toLowerCase()} con jornada</span></div><div><b>${tot.h.toFixed(1)}</b><span>horas efectivas</span></div><div><b>${tot.km.toFixed(1)}</b><span>km recorridos</span></div><div><b>${js.filter(j => !j.fin).length}</b><span>jornadas abiertas</span></div></div>
              <div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th>${TX().persona}</th><th>${TX().grupo}</th><th>Días</th><th>Horas efectivas</th><th>Descanso</th><th>Km</th><th>Barrios</th></tr></thead><tbody>
              ${ultimasHoras.sort((a, b) => b.horas - a.horas).map(r => `<tr><td><b>${esc(r.op.nombre)}</b></td><td>${esc(nombreCuadrilla(r.op.cuadrilla_id))}</td><td>${r.dias.size}</td><td>${r.horas.toFixed(1)} h</td><td>${Math.round(r.desc)} min</td><td>${r.km.toFixed(1)}</td><td title="${esc([...r.barrios].join(', '))}">${r.barrios.size}</td></tr>`).join('') || '<tr><td colspan="7" class="rt-vacio">Sin jornadas en estas fechas.</td></tr>'}</tbody></table></div>`;
        } catch (e) { el('hrTabla').textContent = 'Error: ' + e.message; }
    }
    const csvHoras = () => csv(`horas_${TX().archivo}.csv`, [[TX().persona, 'Documento', TX().grupo, 'Días', 'Horas efectivas', 'Descanso (min)', 'Km', 'Barrios'],
        ...ultimasHoras.map(r => [r.op.nombre, r.op.documento, nombreCuadrilla(r.op.cuadrilla_id), r.dias.size, r.horas.toFixed(2), Math.round(r.desc), r.km.toFixed(2), [...r.barrios].join(', ')])]);

    // ---- Metas y KPIs
    function rangoPeriodo(periodo) {
        const h = new Date(hoy() + 'T12:00:00'), ini = new Date(h);
        if (periodo === 'semanal') ini.setDate(h.getDate() - ((h.getDay() + 6) % 7));
        if (periodo === 'mensual') ini.setDate(1);
        const dias = []; for (let d = new Date(ini); d <= h; d.setDate(d.getDate() + 1)) if (d.getDay() !== 0) dias.push(d.toISOString().slice(0, 10));
        return { d1: ini.toISOString().slice(0, 10), d2: hoy(), habiles: Math.max(1, dias.length) };
    }
    function medir(meta, js, rango) {
        const ops = operarios.filter(o => o.activo && (meta.alcance === 'empresa' ? o.organizacion_id === meta.organizacion_id : meta.alcance === 'cuadrilla' ? o.cuadrilla_id === meta.cuadrilla_id : o.id === meta.operario_id));
        return calcular(meta.indicador, ops, js, rango, meta.alcance === 'operario', meta.alcance === 'cuadrilla' ? cuadrillas.filter(c => c.id === meta.cuadrilla_id) : null);
    }
    // Calcula un indicador para un grupo de personas en un rango de fechas
    function calcular(indicador, ops, js, rango, porOperario, qsFijas) {
        const ids = new Set(ops.map(o => o.id));
        const mis = js.filter(j => ids.has(j.operario_id));
        const nOps = Math.max(1, ops.length);
        switch (indicador) {
            case 'horas_efectivas': return mis.reduce((a, j) => a + horasDe(j), 0) / (porOperario ? 1 : nOps);
            case 'km_barridos': return mis.reduce((a, j) => a + Number(j.metros_recorridos || 0), 0) / 1000;
            case 'barrios_cubiertos': return new Set(mis.flatMap(j => j.barrios_cubiertos || [])).size;
            case 'asistencia': return ops.length ? 100 * new Set(mis.map(j => j.operario_id + '|' + j.fecha)).size / (nOps * rango.habiles) : null;
            case 'puntualidad': {
                const conHora = mis.map(j => { const q = cuadrillas.find(c => c.id === j.cuadrilla_id); const p = q && planesBarrido.find(x => x.id === q.plan_id); return p && p.hora ? { j, hora: p.hora } : null; }).filter(Boolean);
                if (!conHora.length) return null;
                const ok = conHora.filter(({ j, hora }) => { const t = fmtHora(j.inicio); return t <= hora || (Date.parse('1970-01-01T' + t) - Date.parse('1970-01-01T' + hora)) <= 10 * 60000; }).length;
                return 100 * ok / conHora.length;
            }
            case 'cumplimiento_ruta': {
                const qs = qsFijas || cuadrillas.filter(c => ops.some(o => o.cuadrilla_id === c.id));
                const pcts = [];
                qs.forEach(q => { const p = planesBarrido.find(x => x.id === q.plan_id); if (!p || !(p.barrios || []).length) return;
                    const porDia = new Map(); mis.filter(j => j.cuadrilla_id === q.id).forEach(j => { const st = porDia.get(j.fecha) || new Set(); (j.barrios_cubiertos || []).forEach(b => st.add(b)); porDia.set(j.fecha, st); });
                    porDia.forEach(st => pcts.push(100 * p.barrios.filter(b => st.has(b.barrio)).length / p.barrios.length)); });
                return pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null;
            }
        }
        return null;
    }

    // ---- Tablero de desempeño (cuadros para decidir)
    let periodoTablero = 7;
    const diaIso = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(d);
    const semaforo = (v, verde, amarillo, alReves) => v == null ? 'gris' : (alReves ? (v <= verde ? 'verde' : v <= amarillo ? 'ambar' : 'rojo') : (v >= verde ? 'verde' : v >= amarillo ? 'ambar' : 'rojo'));
    const cuadro = (ico, titulo, valor, unidad, sem, explica, detalle) => `<div class="re-cuadro ${sem}"><div class="re-cuadro-top"><span>${ico} ${titulo}</span><i></i></div>
        <b>${valor == null ? '—' : valor}<small>${valor == null ? '' : unidad}</small></b><p>${explica}</p>${detalle ? `<small class="re-cuadro-det">${detalle}</small>` : ''}</div>`;
    async function pintarTablero() {
        const cont = el('mtResumen'); if (!cont) return;
        cont.innerHTML = '<p class="rt-ayuda">Calculando el tablero...</p>';
        const fin = new Date(hoy() + 'T12:00:00'), ini = new Date(fin); ini.setDate(fin.getDate() - (periodoTablero - 1));
        const dias = []; for (let d = new Date(ini); d <= fin; d.setDate(d.getDate() + 1)) dias.push(diaIso(d));
        const habiles = Math.max(1, dias.filter(x => new Date(x + 'T12:00:00').getDay() !== 0).length);
        let js;
        try { js = await jornadasEntre(dias[0], dias[dias.length - 1]); } catch (e) { cont.innerHTML = `<p style="color:#b91c1c;">${esc(e.message)}</p>`; return; }
        const activos = operarios.filter(o => o.activo), rango = { habiles };
        const t = TX(), grupoMin = t.grupo.toLowerCase();
        const horasTot = js.reduce((a, j) => a + horasDe(j), 0);
        const minTot = js.reduce((a, j) => a + Math.max(0, (finDe(j) - new Date(j.inicio)) / 60000), 0);
        const minDesc = js.reduce((a, j) => a + Number(j.minutos_descanso || 0), 0);
        const kmTot = js.reduce((a, j) => a + Number(j.metros_recorridos || 0), 0) / 1000;
        const conJornada = new Set(js.map(j => j.operario_id));
        const asis = calcular('asistencia', activos, js, rango);
        const horasJ = js.length ? horasTot / js.length : null;
        const desc = minTot ? 100 * minDesc / minTot : null;
        const kmP = conJornada.size ? kmTot / conJornada.size : null;
        const cumpl = calcular('cumplimiento_ruta', activos, js, rango);
        const punt = calcular('puntualidad', activos, js, rango);
        const enLinea = activos.filter(o => o.estado === 'en_linea').length;
        const olvidadas = js.filter(j => !j.fin && j.fecha < hoy()).length;
        const sinRuta = cuadrillas.filter(q => q.activo && !q.plan_id).length;
        const f1 = v => v == null ? null : v.toFixed(1), f0 = v => v == null ? null : Math.round(v);
        const per = periodoTablero === 1 ? 'hoy' : `en los últimos ${periodoTablero} días`;

        // Ranking por cuadrilla / tripulación
        const filas = cuadrillas.filter(q => q.activo).map(q => {
            const ops = activos.filter(o => o.cuadrilla_id === q.id), ids = new Set(ops.map(o => o.id)), mj = js.filter(j => ids.has(j.operario_id));
            const c = calcular('cumplimiento_ruta', ops, js, rango, false, [q]), a = calcular('asistencia', ops, js, rango);
            const nota = c != null ? c : a;
            return { q, n: ops.length, a, c, h: mj.length ? mj.reduce((x, j) => x + horasDe(j), 0) / mj.length : null, km: mj.reduce((x, j) => x + Number(j.metros_recorridos || 0), 0) / 1000, nota };
        }).sort((x, y) => (y.nota ?? -1) - (x.nota ?? -1));

        // Tendencia diaria
        const porDia = dias.map(d => { const jd = js.filter(j => j.fecha === d); return { d, h: jd.reduce((a, j) => a + horasDe(j), 0), p: new Set(jd.map(j => j.operario_id)).size }; });
        const maxH = Math.max(1, ...porDia.map(x => x.h));

        // Alertas y recomendaciones
        const alertas = [];
        filas.filter(r => r.c != null && r.c < 70).forEach(r => alertas.push(['rojo', `<b>${esc(r.q.nombre)}</b> cubrió solo el ${Math.round(r.c)}% de los barrios de su ruta. Revisa si la ruta es muy larga o si falta personal.`]));
        filas.filter(r => r.a != null && r.a < 80 && r.n).forEach(r => alertas.push(['ambar', `<b>${esc(r.q.nombre)}</b> tiene asistencia del ${Math.round(r.a)}% ${per}.`]));
        if (desc != null && desc > 20) alertas.push(['ambar', `El descanso es el ${Math.round(desc)}% del tiempo de jornada (lo normal es hasta 15%).`]);
        if (olvidadas) alertas.push(['ambar', `Hay ${olvidadas} jornada(s) de días anteriores que nadie cerró en CicloGo. Recuérdale al personal marcar <b>Terminar</b>.`]);
        const ausentes = activos.filter(o => !conJornada.has(o.id));
        if (ausentes.length && periodoTablero > 1) alertas.push(['ambar', `${ausentes.length} persona(s) activas no tuvieron ninguna jornada ${per}: ${ausentes.slice(0, 5).map(o => esc(o.nombre)).join(', ')}${ausentes.length > 5 ? '…' : ''}. ¿Siguen trabajando?`]);
        if (sinRuta) alertas.push(['gris', `${sinRuta} ${grupoMin}(s) sin ruta asignada: sin ruta no se puede medir el cumplimiento.`]);
        if (pendientes.length) alertas.push(['ambar', `${pendientes.length} registro(s) de CicloGo esperan aprobación en <b>Por aprobar</b>.`]);
        // Tiquetes de báscula del relleno que sube la tripulación desde CicloGo (toneladas reales para el PGIRS)
        let tiq = [];
        if (areaActual === 'recoleccion') {
            const r = await db.from('disposicion_tiquetes').select('id, fecha, toneladas, numero_tiquete, sitio, vehiculo_placa, cuadrilla_id, foto_path').gte('fecha', dias[0]).lte('fecha', dias[dias.length - 1]).order('created_at', { ascending: false }).limit(500);
            tiq = r.data || [];
            const sinTiq = cuadrillas.filter(q => q.activo && js.some(j => j.cuadrilla_id === q.id && j.fin) && !tiq.some(x => x.cuadrilla_id === q.id));
            if (sinTiq.length && periodoTablero <= 7) alertas.push(['ambar', `${sinTiq.length} tripulación(es) terminaron jornada sin registrar el tiquete de báscula: ${sinTiq.slice(0, 4).map(q => esc(q.nombre)).join(', ')}.`]);
        }
        const tonTot = tiq.reduce((a, x) => a + Number(x.toneladas || 0), 0);
        if (!alertas.length && js.length) alertas.push(['verde', 'Todo en orden: no hay alertas en este periodo.']);

        cont.innerHTML = `<div class="re-periodo">${[[1, 'Hoy'], [7, '7 días'], [30, '30 días']].map(([n, tx]) => `<button type="button" class="${n === periodoTablero ? 'activo' : ''}" onclick="reTableroPeriodo(${n})">${tx}</button>`).join('')}</div>
          <div class="re-cuadros">
            ${cuadro('🙋', 'Asistencia', f0(asis), '%', semaforo(asis, 95, 85), 'Personas que trabajaron ÷ personas activas por día hábil.', `${conJornada.size} de ${activos.length} personas trabajaron ${per}`)}
            ${cuadro('🗺️', 'Cumplimiento de ruta', f0(cumpl), '%', semaforo(cumpl, 90, 70), 'Barrios de la ruta asignada que se cubrieron cada día.', cumpl == null ? 'Asigna rutas para medirlo' : '')}
            ${cuadro('⏱️', 'Horas efectivas por jornada', f1(horasJ), ' h', semaforo(horasJ, 7, 6), 'Tiempo trabajado sin contar descansos.', `${f1(horasTot) || 0} h en total`)}
            ${cuadro('⏰', 'Puntualidad', f0(punt), '%', semaforo(punt, 90, 75), 'Jornadas iniciadas a tiempo (hasta 10 min después de la hora de la ruta).', '')}
            ${cuadro('☕', 'Tiempo en descanso', f0(desc), '%', semaforo(desc, 15, 20, true), 'Parte de la jornada en descanso. Ideal: 15% o menos.', `${Math.round(minDesc)} min en total`)}
            ${cuadro('📏', 'Km por persona', f1(kmP), ' km', kmP == null ? 'gris' : 'azul', 'Recorrido promedio de cada persona en el periodo.', `${f1(kmTot) || 0} km en total`)}
            ${cuadro('🟢', 'En línea ahora', enLinea, '', enLinea ? 'verde' : 'gris', 'Personas con la jornada iniciada en este momento.', `de ${activos.length} activas`)}
            ${cuadro('⚠️', 'Jornadas sin cerrar', olvidadas, '', olvidadas ? 'ambar' : 'verde', 'Jornadas de días anteriores que no se terminaron.', '')}
            ${areaActual === 'recoleccion' ? cuadro('🏭', 'Toneladas a disposición final', tiq.length ? tonTot.toLocaleString('es-CO', { maximumFractionDigits: 1 }) : null, ' t', tiq.length ? 'azul' : 'gris', 'Suma de los tiquetes de báscula del relleno registrados desde CicloGo.', `${tiq.length} tiquete(s) ${per}`) : ''}
          </div>
          <div class="re-dos">
            <div><h4>🔔 Para decidir</h4><ul class="re-alertas">${alertas.map(([c, tx]) => `<li class="${c}">${tx}</li>`).join('') || '<li class="gris">Aún no hay jornadas en este periodo.</li>'}</ul></div>
            <div><h4>📈 Horas trabajadas por día</h4><div class="re-tend">${porDia.map(x => `<div title="${x.d}: ${x.h.toFixed(1)} h · ${x.p} persona(s)"><span style="height:${Math.max(2, 100 * x.h / maxH)}%"></span><small>${x.d.slice(8)}</small></div>`).join('')}</div></div>
          </div>
          <h4>🏆 Ranking de ${t.grupos.toLowerCase()}</h4>
          <div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th></th><th>${t.grupo}</th><th>Personas</th><th>Asistencia</th><th>Cumplimiento de ruta</th><th>Horas por jornada</th><th>Km</th></tr></thead><tbody>
            ${filas.map((r, i) => { const sc = semaforo(r.c != null ? r.c : r.a, 90, 70); return `<tr><td><span class="re-sem ${sc}"></span></td><td><b>${i + 1}. ${esc(r.q.nombre)}</b>${r.q.vehiculo_placa ? ` <small>· ${esc(r.q.vehiculo_placa)}</small>` : ''}</td><td>${r.n}</td><td>${r.a == null ? '—' : Math.round(r.a) + '%'}</td><td>${r.c == null ? '<small>sin ruta</small>' : Math.round(r.c) + '%'}</td><td>${r.h == null ? '—' : r.h.toFixed(1) + ' h'}</td><td>${r.km.toFixed(1)}</td></tr>`; }).join('') || `<tr><td colspan="7" class="rt-vacio">Crea ${grupoMin}s para ver el ranking.</td></tr>`}
          </tbody></table></div>`
          + (tiq.length ? `<h4>🧾 Últimos tiquetes de báscula</h4><div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th>Fecha</th><th>Tripulación</th><th>Placa</th><th>Sitio</th><th>Tiquete</th><th>Toneladas</th><th></th></tr></thead><tbody>
            ${tiq.slice(0, 15).map(x => `<tr><td>${esc(x.fecha)}</td><td>${esc(nombreCuadrilla(x.cuadrilla_id))}</td><td>${esc(x.vehiculo_placa || '—')}</td><td>${esc(x.sitio || '—')}</td><td>${esc(x.numero_tiquete || '—')}</td><td><b>${Number(x.toneladas).toLocaleString('es-CO', { maximumFractionDigits: 2 })}</b></td><td>${x.foto_path ? `<button type="button" style="padding:4px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;" onclick="reVerFoto('${esc(x.foto_path)}')">📷 Foto</button>` : ''}</td></tr>`).join('')}
          </tbody></table></div>` : '');
    }
    async function pintarMetas() {
        const c = el('reBarridoCont');
        c.innerHTML = `<h4 class="re-sub">📊 Tablero de desempeño</h4><div id="mtResumen"></div>
            <h4 class="re-sub">🎯 Metas propias</h4>
            <form class="form-banner-grid" onsubmit="event.preventDefault(); reMetaGuardar()">
              <div class="form-banner-group"><label>Nombre de la meta</label><input id="mtNombre" required maxlength="80" placeholder="Ej: 7 horas efectivas por operario"></div>
              <div class="form-banner-group"><label>Indicador</label><select id="mtInd">${Object.entries(INDICADORES).map(([k, v]) => `<option value="${k}">${v[0]} (${v[1]})</option>`).join('')}</select></div>
              <div class="form-banner-group"><label>Aplica a</label><select id="mtAlcance" onchange="reMetaAlcance()"><option value="cuadrilla">${TX().grupo === 'Tripulación' ? 'Una tripulación' : 'Una cuadrilla'}</option><option value="operario">Una persona</option><option value="empresa">Toda la empresa</option></select></div>
              <div class="form-banner-group" id="mtObjetivoG"><label>¿Cuál?</label><select id="mtObjetivo"></select></div>
              <div class="form-banner-group" id="mtEmpresaG" style="display:none;"><label>Empresa</label>${selectorEmpresa('mtEmpresa')}</div>
              <div class="form-banner-group"><label>Valor meta</label><input id="mtValor" type="number" min="0.1" step="0.1" required></div>
              <div class="form-banner-group"><label>Periodo</label><select id="mtPeriodo"><option value="diario">Diario (hoy)</option><option value="semanal">Semanal</option><option value="mensual">Mensual</option></select></div>
              <div class="form-banner-group" style="align-self:end;"><button class="btn-publicar-banner" type="submit">🎯 Crear meta</button></div></form>
            <p id="mtAviso" class="rt-info"></p>
            <p class="rt-ayuda">Las metas se miden solas con lo que reporta CicloGo. Horas y km: promedio por operario (o total del operario). Asistencia: días con jornada ÷ días hábiles. Puntualidad: jornadas iniciadas hasta 10 min después de la hora de la ruta. Cumplimiento de ruta: % de barrios de la ruta asignada que la cuadrilla cubrió cada día.</p>
            <div id="mtTablero">Calculando...</div>`;
        alcanceMeta();
        pintarTablero();
        const { data: metas } = await db.from('barrido_metas').select('*').eq('activo', true).eq('area', areaActual).order('created_at');
        const cache = {};
        const tarjetas = [];
        for (const m of metas || []) {
            const r = rangoPeriodo(m.periodo);
            if (!cache[m.periodo]) cache[m.periodo] = await jornadasEntre(r.d1, r.d2);
            const valor = medir(m, cache[m.periodo], r);
            const pct = valor == null ? null : Math.min(100, 100 * valor / Number(m.valor_meta));
            const color = pct == null ? '#94a3b8' : pct >= 90 ? '#16a34a' : pct >= 70 ? '#d97706' : '#dc2626';
            const quien = m.alcance === 'empresa' ? nombreEmpresa(m.organizacion_id) : m.alcance === 'cuadrilla' ? nombreCuadrilla(m.cuadrilla_id) : ((operarios.find(o => o.id === m.operario_id) || {}).nombre || 'Operario');
            const u = INDICADORES[m.indicador][1];
            tarjetas.push({ pct, html: `<div class="re-meta"><div class="re-meta-top"><b>${esc(m.nombre)}</b><button type="button" class="rt-btn rt-mal" onclick="reMetaBorrar(${m.id})">🗑️</button></div>
                <small>${esc(INDICADORES[m.indicador][0])} · ${esc(quien)} · ${m.periodo}</small>
                <div class="re-barra"><span style="width:${pct || 0}%; background:${color};"></span></div>
                <div class="re-meta-num"><b style="color:${color};">${pct == null ? 'Sin datos' : Math.round(pct) + '%'}</b><span>${valor == null ? '—' : valor.toFixed(u === '%' ? 0 : 1)} / ${m.valor_meta} ${u}</span></div></div>` });
        }
        const prom = tarjetas.filter(t => t.pct != null);
        el('mtTablero').innerHTML = tarjetas.length ? `<div class="re-kpis"><div><b>${tarjetas.length}</b><span>metas activas</span></div><div class="ok"><b>${prom.filter(t => t.pct >= 90).length}</b><span>cumplidas (≥90%)</span></div><div class="med"><b>${prom.filter(t => t.pct >= 70 && t.pct < 90).length}</b><span>en riesgo</span></div><div class="mal"><b>${prom.filter(t => t.pct < 70).length}</b><span>bajo la meta</span></div><div><b>${prom.length ? Math.round(prom.reduce((a, t) => a + t.pct, 0) / prom.length) + '%' : '—'}</b><span>cumplimiento general</span></div></div>
            <div class="re-metas">${tarjetas.map(t => t.html).join('')}</div>` : `<div class="rt-vacio">Crea la primera meta para medir el cumplimiento de tus ${TX().grupos.toLowerCase()}.</div>`;
    }
    function alcanceMeta() {
        const a = el('mtAlcance').value;
        el('mtObjetivoG').style.display = a === 'empresa' ? 'none' : '';
        el('mtEmpresaG').style.display = a === 'empresa' && !miEmpresa() ? '' : 'none';
        el('mtObjetivo').innerHTML = a === 'cuadrilla' ? cuadrillas.map(q => `<option value="${q.id}">${esc(q.nombre)}</option>`).join('') : operarios.map(o => `<option value="${o.id}">${esc(o.nombre)}</option>`).join('');
    }
    async function guardarMeta() {
        const a = el('mtAlcance').value, obj = Number(el('mtObjetivo').value) || null;
        let org = null;
        if (a === 'cuadrilla') org = (cuadrillas.find(q => q.id === obj) || {}).organizacion_id;
        else if (a === 'operario') org = (operarios.find(o => o.id === obj) || {}).organizacion_id;
        else org = el('mtEmpresa').value || null;
        if (a !== 'empresa' && !obj) { aviso('mtAviso', 'Primero crea la cuadrilla u operario.'); return; }
        if (!org) { aviso('mtAviso', 'Elige la empresa.'); return; }
        const { error } = await db.from('barrido_metas').insert([{ nombre: el('mtNombre').value.trim(), indicador: el('mtInd').value, alcance: a, organizacion_id: org,
            cuadrilla_id: a === 'cuadrilla' ? obj : null, operario_id: a === 'operario' ? obj : null, valor_meta: Number(el('mtValor').value), periodo: el('mtPeriodo').value, area: areaActual }]);
        if (error) { aviso('mtAviso', error.message); return; }
        pintarBarrido('metas');
    }
    async function borrarMeta(id) {
        if (!confirm('¿Borrar esta meta?')) return;
        await db.from('barrido_metas').delete().eq('id', id); pintarBarrido('metas');
    }

    Object.assign(window, {
        reImpLeer: leer, reImpAbrir: abrir, reImpAceptar: aceptar, reImpDescartar: descartar,
        reImpIncluir: (i, v) => { imp.rutas[i].incluir = v; guardarBorrador(); pintarResumen(); },
        reImpUbicar: (i, j) => { ubicando = { item: imp.rutas[i].items[j] }; pintarResumen(); el('impMapa').scrollIntoView({ behavior: 'smooth', block: 'center' }); },
        reBarrido: pintarBarrido, reCuadrillaGuardar: guardarCuadrilla, reCuadrillaCampo: campoCuadrilla, reCuadrillaBorrar: borrarCuadrilla,
        reOperarioGuardar: guardarOperario, reOperarioCampo: campoOperario, reOperarioCodigo: codigoOperario, reOperarioBorrar: borrarOperario,
        reOperariosFiltrar: filtrarOperarios, reOperariosCSV: csvOperarios, reVivoPintar: () => pintarVivoDatos(false), reVivoRastro: rastro,
        reHorasPintar: pintarHorasTabla, reHorasCSV: csvHoras, reMetaGuardar: guardarMeta, reMetaBorrar: borrarMeta, reMetaAlcance: alcanceMeta, reAprobar: aprobar, reRechazar: rechazar, reTableroPeriodo: n => { periodoTablero = n; pintarTablero(); },
        reVerFoto: async ruta => { const { data, error } = await db.storage.from('evidencias').createSignedUrl(ruta, 600); if (error || !data) return alert('No se pudo abrir la foto.'); window.open(data.signedUrl, '_blank', 'noopener'); }
    });

    return { pintarImportar, pintarBarrido, cargarEmpresas, selectorEmpresa, nombreEmpresa, empresas: () => empresas, miEmpresa };
}
