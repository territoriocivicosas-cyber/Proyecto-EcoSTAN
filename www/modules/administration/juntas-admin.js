/* ============================================================
   MIJUNTA (juntas de acción comunal) – solo superadministrador
   - Cuántos vecinos de cada barrio quieren participar en su junta (solo cantidades, sin nombres).
   - Marcar que la junta de un barrio ya está en MiJunta: a quienes dijeron que sí les llega un aviso.
   Todo pasa por las funciones SQL admin_juntas_interes y admin_guardar_junta.
   ============================================================ */
import { mijunta } from '../juntas/datos.js';

export function crearJuntasAdmin(ctx) {
    const db = ctx.db, esc = ctx.esc;
    const el = id => document.getElementById(id);
    const estilo = 'padding:10px;border-radius:8px;border:1px solid #ccc;width:100%;box-sizing:border-box;';
    let filas = [], conectada = null;   // conectada: id en MiJunta de la junta que se está registrando

    // Con el código (MJ-482913) trae de MiJunta el identificador interno y el nombre
    async function buscarJunta(codigo) {
        const { data, error } = await mijunta().rpc('jac_junta_por_codigo', { p_codigo: codigo });
        if (error) throw new Error('No se pudo consultar MiJunta. Revisa que hayas ejecutado allá el SQL del código.');
        if (!data.length) throw new Error('No hay una junta activa con ese código en MiJunta.');
        return data[0];
    }

    function estructura() {
        const c = el('panelJuntasAdmin');
        if (!c || c.dataset.listo) return;
        c.dataset.listo = '1';
        c.innerHTML = `
            <div id="jtKpis" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px;"></div>
            <div style="overflow-x:auto;"><table>
                <thead><tr><th>Barrio</th><th>Vecinos en EcoSTAN</th><th>Quieren participar</th><th>Más tarde</th><th>No</th><th>Junta en MiJunta</th><th></th></tr></thead>
                <tbody id="jtCuerpo"><tr><td colspan="7" style="text-align:center;">Cargando...</td></tr></tbody></table></div>
            <form id="jtForm" style="margin-top:16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;align-items:end;">
                <label>Municipio<input name="municipio" required style="${estilo}"></label>
                <label>Barrio<input name="barrio" required style="${estilo}"></label>
                <label>Código de la junta<input name="codigo" autocomplete="off" pattern="[Mm][Jj]-?[0-9]{6}" title="MJ- y seis números. Está en el panel de MiJunta" placeholder="MJ-482913" style="${estilo}"></label>
                <label>Nombre de la junta<input name="nombre" required style="${estilo}"></label>
                <label style="display:flex;gap:8px;align-items:center;padding:10px 0;"><input name="activa" type="checkbox" checked> Ya está disponible</label>
                <button type="submit" class="btn-accion-tabla">Guardar junta</button></form>`;
        el('jtForm').onsubmit = guardar;
        el('jtForm').codigo.onchange = async e => {
            const f = el('jtForm'), codigo = f.codigo.value.trim();
            if (!codigo || !e.target.checkValidity()) return;
            try { const j = await buscarJunta(codigo); if (f.codigo.value.trim() === codigo) f.nombre.value = j.nombre; } catch (err) { alert(err.message); }
        };
    }

    async function guardar(e) {
        e.preventDefault();
        const f = e.target, boton = f.querySelector('button');
        let id = conectada;
        if (f.codigo.value.trim()) {
            try { id = (await buscarJunta(f.codigo.value.trim())).id; } catch (err) { return alert(err.message); }
        }
        if (f.activa.checked && !id) return alert('Escribe el código de la junta. Está en el panel de MiJunta.');
        const interesados = filas.find(x => x.municipio === f.municipio.value && x.barrio === f.barrio.value)?.interesados || 0;
        if (f.activa.checked && !confirm(`Se marcará como disponible y se avisará a los vecinos que dijeron que sí y aún no han sido avisados (${interesados} interesados). ¿Continuar?`)) return;
        boton.disabled = true;
        const { data, error } = await db.rpc('admin_guardar_junta', { p_municipio: f.municipio.value, p_barrio: f.barrio.value, p_nombre: f.nombre.value, p_mijunta_id: id, p_activa: f.activa.checked });
        boton.disabled = false;
        if (error) return alert('No se pudo guardar: ' + error.message);
        alert(data ? `Junta guardada. Se avisó a ${data} vecinos.` : 'Junta guardada.');
        f.reset();
        conectada = null;
        pintar();
    }

    async function pintar() {
        estructura();
        const { data, error } = await db.rpc('admin_juntas_interes');
        if (error) { el('jtCuerpo').innerHTML = `<tr><td colspan="7" style="color:#b91c1c;text-align:center;">${esc(error.message)}</td></tr>`; return; }
        filas = data || [];
        const suma = k => filas.reduce((s, x) => s + Number(x[k]), 0);
        const kpi = (t, v) => `<div style="background:#f4f8f5;border-radius:12px;padding:12px;"><div style="font-size:12px;color:#555;">${t}</div><div style="font-size:22px;font-weight:800;color:#1d5c3a;">${v}</div></div>`;
        el('jtKpis').innerHTML = kpi('Quieren participar', suma('interesados')) + kpi('Barrios con interesados', filas.filter(x => x.interesados > 0).length) + kpi('Juntas disponibles', filas.filter(x => x.activa).length);
        el('jtCuerpo').innerHTML = filas.length ? filas.map((x, i) => `<tr>
            <td><b>${esc(x.barrio)}</b><br><small style="color:#777;">${esc(x.municipio)}</small></td>
            <td>${x.vecinos}</td><td><b>${x.interesados}</b></td><td>${x.despues}</td><td>${x.no_quieren}</td>
            <td>${x.junta ? esc(x.junta) + (x.activa ? '' : ' (no disponible)') : '—'}</td>
            <td><button type="button" class="btn-accion-tabla" data-jt="${i}">${x.junta ? 'Editar' : 'Registrar junta'}</button></td></tr>`).join('')
            : '<tr><td colspan="7" style="text-align:center;">Aún no hay vecinos con barrio registrado.</td></tr>';
        el('jtCuerpo').querySelectorAll('[data-jt]').forEach(b => {
            b.onclick = () => {
                const x = filas[b.dataset.jt], f = el('jtForm');
                f.municipio.value = x.municipio; f.barrio.value = x.barrio; f.nombre.value = x.junta || ''; f.codigo.value = '';
                conectada = x.mijunta_id;
                f.codigo.placeholder = conectada ? 'Ya conectada' : 'MJ-482913';
                f.activa.checked = x.junta ? x.activa : true;
                f.scrollIntoView({ behavior: 'smooth', block: 'center' });
                f.codigo.focus();
            };
        });
    }
    return { pintar };
}
