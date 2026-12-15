/* ============================================================
   MITIENDA (tenderos de barrio) – solo superadministrador
   - Resumen, mapa de tiendas, lista con actividad, suspender/reactivar y plan.
   - Vista por barrio: solo conteos (sin plata ni datos de una tienda),
     pensada para mostrar a la alcaldía o a las juntas (Ley 1581).
   Todo pasa por funciones SQL admin_tiendas_* que validan que seas superadmin.
   ============================================================ */
export function crearTiendasAdmin(ctx) {
    const db = ctx.db, esc = ctx.esc;
    const el = id => document.getElementById(id);
    const pesos = n => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0));
    const fecha = d => d ? new Date(d).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
    let tiendas = [], porBarrio = [], mapa = null, capa = null, vista = 'tiendas', filtro = '';

    function estructura() {
        const c = el('panelTiendasAdmin');
        if (!c || c.dataset.listo) return;
        c.dataset.listo = '1';
        c.innerHTML = `
            <div id="tdKpis" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px;"></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
                <button type="button" class="btn-accion-tabla" data-tdv="tiendas">🏪 Tiendas</button>
                <button type="button" class="btn-accion-tabla" data-tdv="barrios">🏘️ Por barrio (alcaldía)</button>
                <button type="button" class="btn-accion-tabla" id="tdRefrescar">🔄 Actualizar</button>
                <button type="button" class="btn-accion-tabla" id="tdExportar">⬇️ Exportar CSV</button>
            </div>
            <div id="tdMapa" style="height:320px;border-radius:12px;margin-bottom:14px;"></div>
            <div data-tdsec="tiendas">
                <input type="search" id="tdBuscar" placeholder="Buscar tienda, barrio, municipio o correo" style="width:100%;padding:10px;border-radius:8px;border:1px solid #ccc;margin-bottom:10px;">
                <div style="overflow-x:auto;"><table>
                    <thead><tr><th>Tienda</th><th>Lugar</th><th>Dueño</th><th>Catálogo</th><th>Ventas 7 días</th><th>Ventas 30 días</th><th>Última venta</th><th>Plan</th><th>Estado</th></tr></thead>
                    <tbody id="tdCuerpo"><tr><td colspan="9" style="text-align:center;">Cargando...</td></tr></tbody>
                </table></div>
            </div>
            <div data-tdsec="barrios" style="display:none;">
                <p style="font-size:12px;color:#666;margin-bottom:8px;">Solo conteos por barrio: no muestra plata ni datos de ninguna tienda. Es la información que se puede compartir con la alcaldía o las juntas.</p>
                <div style="overflow-x:auto;"><table>
                    <thead><tr><th>Municipio</th><th>Barrio</th><th>Tiendas</th><th>Activas (30 días)</th><th>Ventas registradas (30 días)</th></tr></thead>
                    <tbody id="tdBarrios"><tr><td colspan="5" style="text-align:center;">Cargando...</td></tr></tbody>
                </table></div>
            </div>`;
        c.querySelectorAll('[data-tdv]').forEach(b => b.onclick = () => { vista = b.dataset.tdv; mostrarVista(); });
        el('tdRefrescar').onclick = () => cargar();
        el('tdExportar').onclick = exportar;
        el('tdBuscar').oninput = e => { filtro = e.target.value; pintarTabla(); };
    }

    function mostrarVista() {
        document.querySelectorAll('#panelTiendasAdmin [data-tdsec]').forEach(s => s.style.display = s.dataset.tdsec === vista ? '' : 'none');
        document.querySelectorAll('#panelTiendasAdmin [data-tdv]').forEach(b => b.style.outline = b.dataset.tdv === vista ? '2px solid #1d5c3a' : '');
    }

    async function cargar() {
        estructura(); mostrarVista();
        const [r, b] = await Promise.all([db.rpc('admin_tiendas_resumen'), db.rpc('admin_tiendas_por_barrio')]);
        if (r.error) { el('tdCuerpo').innerHTML = `<tr><td colspan="9" style="color:#b91c1c;text-align:center;">${esc(r.error.message)}</td></tr>`; return; }
        tiendas = r.data || []; porBarrio = b.data || [];
        pintarKpis(); pintarTabla(); pintarBarrios(); pintarMapa();
    }

    function pintarKpis() {
        const activas7 = tiendas.filter(t => t.ventas_7d > 0).length;
        const kpi = (t, v, s) => `<div style="background:#f4f8f5;border-radius:12px;padding:12px;"><div style="font-size:12px;color:#555;">${t}</div><div style="font-size:22px;font-weight:800;color:#1d5c3a;">${v}</div>${s ? `<div style="font-size:11px;color:#777;">${s}</div>` : ''}</div>`;
        el('tdKpis').innerHTML =
            kpi('Tiendas registradas', tiendas.length, `${tiendas.filter(t => !t.activo).length} suspendidas`) +
            kpi('Vendieron esta semana', activas7, tiendas.length ? Math.round(activas7 / tiendas.length * 100) + '% de las tiendas' : '') +
            kpi('Ventas (7 días)', tiendas.reduce((s, t) => s + Number(t.ventas_7d), 0), pesos(tiendas.reduce((s, t) => s + Number(t.monto_7d), 0))) +
            kpi('Plan pro', tiendas.filter(t => t.plan === 'pro').length, 'tiendas que pagan') +
            kpi('Con ubicación', tiendas.filter(t => t.lat != null).length, 'en el mapa');
    }

    function pintarTabla() {
        const q = (filtro || '').toLowerCase();
        const lista = tiendas.filter(t => !q || [t.nombre, t.barrio, t.municipio, t.dueno].some(x => (x || '').toLowerCase().includes(q)));
        el('tdCuerpo').innerHTML = lista.length ? lista.map(t => {
            const dias = t.ultima_venta ? Math.floor((Date.now() - new Date(t.ultima_venta)) / 864e5) : null;
            const color = !t.activo ? '#b91c1c' : dias == null || dias > 7 ? '#a26a00' : '#15803d';
            return `<tr>
                <td><b>${esc(t.nombre)}</b><br><small style="color:#777;">Desde ${new Date(t.created_at).toLocaleDateString('es-CO')}</small></td>
                <td>${esc([t.barrio, t.municipio].filter(Boolean).join(', ') || '—')}${t.lat != null ? ' 📍' : ''}</td>
                <td>${esc(t.dueno || '—')}${t.whatsapp ? `<br><a href="https://wa.me/${String(t.whatsapp).replace(/\D/g, '').replace(/^3/, '573')}" target="_blank" rel="noopener">💬 ${esc(t.whatsapp)}</a>` : ''}</td>
                <td>${t.productos} productos<br><small>${t.clientes} con fiado</small></td>
                <td>${t.ventas_7d}<br><small>${pesos(t.monto_7d)}</small></td>
                <td>${t.ventas_30d}<br><small>${pesos(t.monto_30d)}</small></td>
                <td style="color:${color};font-weight:700;">${dias == null ? 'Nunca' : dias === 0 ? 'Hoy' : 'Hace ' + dias + ' d'}</td>
                <td><button type="button" class="btn-accion-tabla" data-plan="${t.id}">${t.plan === 'pro' ? '💎 Pro' : 'Gratis'}</button></td>
                <td><button type="button" class="btn-accion-tabla" data-estado="${t.id}" style="${t.activo ? '' : 'background:#b91c1c;color:#fff;'}">${t.activo ? '✅ Activa' : '⛔ Suspendida'}</button>
                    ${!t.activo && t.suspendida_motivo ? `<br><small style="color:#777;">${esc(t.suspendida_motivo)}</small>` : ''}</td>
            </tr>`;
        }).join('') : `<tr><td colspan="9" style="text-align:center;">${tiendas.length ? 'Nada con ese filtro.' : 'Aún no hay tiendas registradas en MiTienda.'}</td></tr>`;
        el('tdCuerpo').querySelectorAll('[data-plan]').forEach(b => b.onclick = () => cambiarPlan(b.dataset.plan));
        el('tdCuerpo').querySelectorAll('[data-estado]').forEach(b => b.onclick = () => cambiarEstado(b.dataset.estado));
    }

    function pintarBarrios() {
        el('tdBarrios').innerHTML = porBarrio.length ? porBarrio.map(b => `<tr>
            <td>${esc(b.municipio)}</td><td>${esc(b.barrio)}</td><td>${b.tiendas}</td><td>${b.activas_30d}</td><td>${b.ventas_30d}</td></tr>`).join('')
            : '<tr><td colspan="5" style="text-align:center;">Sin datos todavía.</td></tr>';
    }

    function pintarMapa() {
        if (!window.L || !el('tdMapa')) return;
        if (!mapa) {
            mapa = L.map('tdMapa').setView([7.1, -73.11], 12);   // área metropolitana de Bucaramanga
            L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(mapa);
        }
        if (capa) capa.remove();
        capa = L.layerGroup().addTo(mapa);
        const puntos = tiendas.filter(t => t.lat != null && t.lng != null);
        puntos.forEach(t => {
            const color = !t.activo ? '#b91c1c' : t.ventas_7d > 0 ? '#15803d' : '#e0a400';
            L.circleMarker([t.lat, t.lng], { radius: 9, color: '#fff', weight: 2, fillColor: color, fillOpacity: .95 })
                .bindPopup(`<b>${esc(t.nombre)}</b><br>${esc(t.barrio || '')}<br>${t.ventas_7d} ventas esta semana`).addTo(capa);
        });
        if (puntos.length) mapa.fitBounds(puntos.map(t => [t.lat, t.lng]), { padding: [30, 30], maxZoom: 16 });
        setTimeout(() => mapa.invalidateSize(), 200);
    }

    async function cambiarPlan(id) {
        const t = tiendas.find(x => x.id === id);
        const nuevo = t.plan === 'pro' ? 'gratis' : 'pro';
        if (!confirm(`¿Pasar "${t.nombre}" a plan ${nuevo}?`)) return;
        const { error } = await db.rpc('admin_tienda_actualizar', { p_tienda: id, p_activo: null, p_plan: nuevo, p_motivo: null });
        if (error) return alert('Error: ' + error.message);
        cargar();
    }

    async function cambiarEstado(id) {
        const t = tiendas.find(x => x.id === id);
        let motivo = null;
        if (t.activo) {
            motivo = prompt(`¿Por qué se suspende "${t.nombre}"? (el tendero verá este mensaje)`, 'Falta de pago');
            if (motivo === null) return;
        } else if (!confirm(`¿Reactivar "${t.nombre}"?`)) return;
        const { error } = await db.rpc('admin_tienda_actualizar', { p_tienda: id, p_activo: !t.activo, p_plan: null, p_motivo: motivo });
        if (error) return alert('Error: ' + error.message);
        cargar();
    }

    function exportar() {
        const filas = vista === 'barrios'
            ? [['Municipio', 'Barrio', 'Tiendas', 'Activas 30 días', 'Ventas 30 días'], ...porBarrio.map(b => [b.municipio, b.barrio, b.tiendas, b.activas_30d, b.ventas_30d])]
            : [['Tienda', 'Municipio', 'Barrio', 'Dueño', 'WhatsApp', 'Productos', 'Clientes fiado', 'Ventas 7d', 'Monto 7d', 'Ventas 30d', 'Monto 30d', 'Última venta', 'Plan', 'Activa'],
               ...tiendas.map(t => [t.nombre, t.municipio, t.barrio, t.dueno, t.whatsapp, t.productos, t.clientes, t.ventas_7d, t.monto_7d, t.ventas_30d, t.monto_30d, fecha(t.ultima_venta), t.plan, t.activo ? 'Sí' : 'No'])];
        const csv = filas.map(f => f.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
        a.download = vista === 'barrios' ? 'MiTienda_por_barrio.csv' : 'MiTienda_tiendas.csv';
        a.click();
    }

    return { pintar: cargar };
}
