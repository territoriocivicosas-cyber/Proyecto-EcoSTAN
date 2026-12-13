/* ============================================================
   PGIRS: subir el PDF del plan, leerlo con IA (función analizar-pgirs) y medir el cumplimiento
   de cada meta. Cada meta se mide con un dato automático de la plataforma (rutas, reportes,
   reciclaje…) o con el avance que registre la alcaldía / autoridad ambiental.
   ============================================================ */
export function crearPGIRS(ctx) {
    const db = ctx.db, esc = ctx.esc;
    const el = id => document.getElementById(id);
    const FUENTES = {
        manual: ['✍️ Avance registrado a mano', ''], iclr: ['🚛 Cumplimiento de rutas (ICLR)', '%'], resolucion: ['🗂️ Reportes resueltos', '%'],
        aprovechamiento_kg: ['♻️ Kg aprovechados (30 días)', 'kg'], recicladores: ['🧑‍🤝‍🧑 Recicladores verificados', 'recicladores'],
        rcd: ['🧱 Reportes de escombros (RCD)', 'reportes'], poda: ['🌳 Reportes de poda y césped', 'reportes'], especiales: ['🛋️ Reportes de residuos especiales', 'reportes'],
        barrido_cumplimiento: ['🧹 Barrido (ver Barrido › Metas y KPIs)', '%'], barrido_asistencia: ['🧹 Asistencia de barrido', '%']
    };
    let docs = [], metas = [], autos = {}, puede = false, reloj = null, abiertos = new Set();

    const semaforo = p => p == null ? 'gris' : p >= 90 ? 'verde' : p >= 50 ? 'ambar' : 'rojo';
    const fmt = (v, d = 1) => v == null ? '—' : Number(v).toLocaleString('es-CO', { maximumFractionDigits: d });
    function valorActual(m) {
        const a = autos[m.fuente];
        if (m.fuente !== 'manual' && a && a.v != null) return { v: a.v, u: FUENTES[m.fuente][1], auto: true };
        return m.avance_manual != null ? { v: Number(m.avance_manual), u: m.unidad || '', auto: false } : null;
    }
    // % de cumplimiento: (actual − base) ÷ (meta − base). Los datos automáticos que no son % solo se comparan si la meta usa la misma unidad
    function cumplimiento(m) {
        const act = valorActual(m); if (!act || m.valor_meta == null) return null;
        if (act.auto) {
            const metaPct = /%|porcentaje/i.test(m.unidad || '') || (!m.unidad && Number(m.valor_meta) <= 100);
            if (act.u === '%' ? !metaPct : String(m.unidad || '').toLowerCase().indexOf(act.u) < 0) return null;
        }
        const meta = Number(m.valor_meta), base = m.linea_base == null ? 0 : Number(m.linea_base);
        if (meta === base) return act.v >= meta ? 100 : 0;
        const p = 100 * (act.v - base) / (meta - base);
        return Math.max(0, Math.min(100, p));
    }

    async function cargar() {
        const [d, p] = await Promise.all([db.from('pgirs_documentos').select('*').order('created_at', { ascending: false }).limit(30), db.rpc('eco_puede_pgirs')]);
        if (d.error) throw d.error;
        docs = d.data || []; puede = p.data === true;
        const doc = actual();
        metas = [];
        if (doc && doc.estado === 'listo') {
            const m = await db.from('pgirs_metas').select('*').eq('documento_id', doc.id).order('orden').limit(1000);
            metas = m.data || [];
        }
    }
    const principales = () => docs.filter(x => !x.complementa_id);
    const actual = () => principales().find(x => x.vigente) || principales()[0] || null;
    const complementos = () => { const d = actual(); return d ? docs.filter(x => x.complementa_id === d.id) : []; };

    // HTML del bloque (lo llama analitica.js con los valores automáticos ya calculados)
    async function html(valores) {
        autos = valores || {};
        try { await cargar(); } catch (e) { return `<section class="an-card an-w3"><p style="color:#b91c1c;">PGIRS: ${esc(e.message)}</p></section>`; }
        setTimeout(vigilar, 50);
        return `<div id="pgirsBloque">${pintar()}</div>`;
    }
    async function refrescar() { try { await cargar(); } catch (e) { /* se mantiene lo anterior */ } const b = el('pgirsBloque'); if (b) b.innerHTML = pintar(); vigilar(); }
    function vigilar() {
        clearTimeout(reloj);
        const d = actual();
        if (el('pgirsBloque') && ((d && d.estado === 'procesando') || complementos().some(x => x.estado === 'procesando'))) reloj = setTimeout(refrescar, 8000);
    }

    function formSubir(titulo, conModo) {
        if (!puede) return '<p class="an-ayuda">La alcaldía, la autoridad ambiental o el superadministrador pueden cargar el PGIRS.</p>';
        const d = actual();
        return `${conModo && d ? `<div class="pg-comp"><label><input type="radio" name="pgModo" value="agregar" checked> <b>Agregar sus metas a este PGIRS</b> (Documento Técnico de Soporte, plan de acción o anexos). Se conservan las metas y avances que ya hay.</label><br>
              <label><input type="radio" name="pgModo" value="nuevo"> <b>Es un PGIRS nuevo</b> que reemplaza al actual.</label></div>` : ''}<form class="pg-subir" onsubmit="event.preventDefault(); pgSubir()">
            <div><label>Territorio</label><input id="pgTerr" maxlength="120" value="${esc((d && d.territorio) || 'Bucaramanga')}"></div>
            <div><label>PDF del PGIRS (máx. 50 MB)</label><input id="pgArchivo" type="file" accept="application/pdf" required></div>
            <div><button class="btn-publicar-banner" type="submit">${titulo}</button></div></form><p id="pgAviso" class="an-ayuda"></p>`;
    }

    function pintar() {
        const d = actual();
        if (!d) return `<section class="an-card an-w3 pg-vacio"><h4>📄 Cargar el PGIRS</h4>
            <p class="an-ayuda">Sube el PDF del PGIRS vigente (por ejemplo, la actualización del Área Metropolitana de Bucaramanga). La IA lee el plan de acción, saca cada programa, meta e indicador con su línea base y plazo, y aquí ves el cumplimiento de cada uno.</p>${formSubir('🤖 Subir y analizar con IA')}</section>`;
        if (d.estado === 'procesando') return `<section class="an-card an-w3"><h4>⏳ Analizando el PGIRS…</h4><p class="an-ayuda"><b>${esc(d.archivo_nombre || '')}</b>. La IA está leyendo todo el documento; en un plan extenso puede tardar unos minutos. Esta pantalla se actualiza sola.</p><div class="pg-barra-carga"><span></span></div></section>`;
        if (d.estado === 'error') return `<section class="an-card an-w3"><h4>⚠️ No se pudo analizar el PGIRS</h4><p style="color:#b91c1c;">${esc(d.error || 'Error desconocido')}</p>
            ${puede ? `<button class="btn-chat-admin" onclick="pgReintentar(${d.id})">🔁 Reintentar el análisis</button>` : ''}${formSubir('⬆️ Subir otro PDF')}</section>`;

        const ps = metas.map(m => ({ m, p: cumplimiento(m) }));
        const medidas = ps.filter(x => x.p != null);
        const n = s => ps.filter(x => semaforo(x.p) === s).length;
        const general = medidas.length ? medidas.reduce((a, x) => a + x.p, 0) / medidas.length : null;
        const anio = new Date().getFullYear();
        const vencen = ps.filter(x => x.m.anio_meta && x.m.anio_meta <= anio && (x.p == null || x.p < 100));
        const programas = [...new Set(metas.map(m => m.programa))].map(pr => {
            const ms = ps.filter(x => x.m.programa === pr), md = ms.filter(x => x.p != null);
            return { pr, ms, prom: md.length ? md.reduce((a, x) => a + x.p, 0) / md.length : null };
        }).sort((a, b) => (a.prom ?? 101) - (b.prom ?? 101));
        const cuadro = (ico, t, v, sub, s) => `<div class="pg-cuadro ${s}"><span>${ico} ${t}</span><b>${v}</b><small>${sub}</small></div>`;

        return `<section class="an-card an-w3 pg-doc"><div class="pg-cab"><div><h4>📘 ${esc(d.titulo || 'PGIRS')}</h4>
              <small>${esc(d.territorio || '')}${d.acto_administrativo ? ' · ' + esc(d.acto_administrativo) : ''}${d.fecha_adopcion ? ' · adoptado: ' + esc(d.fecha_adopcion) : ''}${d.vigencia_inicio ? (d.vigencia_fin ? ` · vigencia ${d.vigencia_inicio}–${d.vigencia_fin}` : ` · vigente desde ${d.vigencia_inicio}`) : ''}</small></div>
              <div class="pg-acc">${d.archivo_path ? `<button class="btn-chat-admin" onclick="pgVerPDF(${d.id})">📄 Ver PDF</button>` : (puede ? `<label class="btn-chat-admin" style="cursor:pointer;">📎 Adjuntar PDF del decreto<input type="file" accept="application/pdf" style="display:none;" onchange="pgAdjuntar(${d.id}, this)"></label>` : '')}${puede ? `<button class="btn-chat-admin" onclick="pgOtra()">🤖 Analizar otro PDF con IA</button>` : ''}</div></div>
              <div id="pgOtraForm" style="display:none;">${formSubir('🤖 Subir y analizar con IA', true)}</div>
              ${complementos().length ? `<div class="pg-comp"><b>📎 Documentos que alimentan este PGIRS</b><ul style="margin:6px 0 0; padding-left:18px;">${complementos().map(c => `<li>${esc(c.archivo_nombre || c.titulo || 'Documento')} — ${c.estado === 'listo' ? `✅ ${metas.filter(m => m.origen_documento_id === c.id).length} meta(s) agregadas` : c.estado === 'procesando' ? '⏳ analizando…' : `⚠️ ${esc(c.error || 'error')}`}
                  ${puede ? `${c.estado === 'error' ? ` <button class="btn-chat-admin" onclick="pgReintentar(${c.id})">🔁 Reintentar</button>` : ''} <button class="btn-chat-admin" onclick="pgQuitar(${c.id})">🗑️ Quitar</button>` : ''}</li>`).join('')}</ul></div>` : ''}
              ${d.resumen ? `<p class="pg-resumen">${esc(d.resumen)}</p>` : ''}
            <div class="pg-cuadros">
              ${cuadro('🎯', 'Avance general', general == null ? '—' : Math.round(general) + '%', `promedio de ${medidas.length} meta(s) medidas`, semaforo(general))}
              ${cuadro('✅', 'Cumplidas', n('verde'), '90% o más', 'verde')}
              ${cuadro('🟡', 'En avance', n('ambar'), 'entre 50% y 89%', 'ambar')}
              ${cuadro('🔴', 'Rezagadas', n('rojo'), 'menos de 50%', 'rojo')}
              ${cuadro('❔', 'Sin medir', n('gris'), 'falta registrar su avance', 'gris')}
              ${cuadro('⏰', 'Vencidas o del año', vencen.length, `con plazo hasta ${anio} sin cumplir`, vencen.length ? 'rojo' : 'verde')}
            </div>
            <h4 class="pg-sub">Cumplimiento por programa</h4>
            <div class="pg-programas">${programas.map(x => `<div class="pg-prog"><span class="pg-prog-n" title="${esc(x.pr)}">${esc(x.pr)}</span>
                <div class="pg-prog-t"><div class="${semaforo(x.prom)}" style="width:${x.prom == null ? 0 : Math.max(2, x.prom)}%"></div></div>
                <b>${x.prom == null ? 'sin medir' : Math.round(x.prom) + '%'}</b><small>${x.ms.length} meta(s)</small></div>`).join('')}</div>
            ${vencen.length ? `<div class="pg-alerta">⏰ <b>Atención:</b> ${vencen.length} meta(s) tenían plazo hasta ${anio} y no están cumplidas: ${vencen.slice(0, 4).map(x => esc(x.m.meta.slice(0, 70))).join(' · ')}${vencen.length > 4 ? '…' : ''}</div>` : ''}
            <h4 class="pg-sub">Metas del plan ${puede ? '<small>(registra el avance o elige cómo se mide)</small>' : ''}</h4>
            ${programas.map(x => `<details class="pg-det" ${abiertos.has(x.pr) ? 'open' : ''} ontoggle="pgAbrir(this, ${esc(JSON.stringify(x.pr))})"><summary><span class="pg-sem ${semaforo(x.prom)}"></span>${esc(x.pr)} <small>· ${x.ms.length} meta(s)</small></summary>
              <div style="overflow-x:auto;"><table class="pg-tabla"><thead><tr><th>Meta</th><th>Línea base → Meta</th><th>Plazo</th><th>Cómo se mide</th><th>Avance actual</th><th>Cumplimiento</th></tr></thead><tbody>
              ${x.ms.map(({ m, p }) => { const act = valorActual(m); return `<tr><td><b>${esc(m.meta)}</b>${m.indicador ? `<br><small>📏 ${esc(m.indicador)}</small>` : ''}${m.proyecto ? `<br><small>Proyecto: ${esc(m.proyecto)}</small>` : ''}${m.responsable ? `<br><small>Responsable: ${esc(m.responsable)}</small>` : ''}</td>
                <td>${fmt(m.linea_base)} → <b>${fmt(m.valor_meta)}</b> ${esc(m.unidad || '')}</td><td>${m.anio_meta || '—'}</td>
                <td>${puede ? `<select onchange="pgCampo(${m.id}, 'fuente', this.value)">${Object.entries(FUENTES).map(([k, f]) => `<option value="${k}" ${k === m.fuente ? 'selected' : ''}>${f[0]}</option>`).join('')}</select>` : esc(FUENTES[m.fuente][0])}
                  ${m.fuente !== 'manual' && act && act.auto ? `<br><small>Dato de la plataforma: <b>${fmt(act.v)} ${esc(act.u)}</b></small>` : ''}</td>
                <td>${m.fuente === 'manual' || !act || !act.auto ? (puede ? `<input type="number" step="any" value="${m.avance_manual ?? ''}" placeholder="Valor" onchange="pgCampo(${m.id}, 'avance_manual', this.value)" style="width:90px;"> ${esc(m.unidad || '')}` : fmt(m.avance_manual) + ' ' + esc(m.unidad || ''))
                    + (m.avance_fecha ? `<br><small>${new Date(m.avance_fecha).toLocaleDateString('es-CO')}</small>` : '') : `${fmt(act.v)} ${esc(act.u)}`}</td>
                <td><div class="pg-pct ${semaforo(p)}"><span style="width:${p || 0}%"></span></div><b>${p == null ? 'Sin medir' : Math.round(p) + '%'}</b>${p == null && act && act.auto ? '<br><small>Unidad distinta: registra el avance a mano</small>' : ''}</td></tr>`; }).join('')}
              </tbody></table></div></details>`).join('')}
            <p class="an-ayuda">Cumplimiento = (avance actual − línea base) ÷ (meta − línea base). Los datos automáticos salen de las rutas, reportes y pesajes de la plataforma; cuando la meta usa otra unidad (por ejemplo, toneladas al año), registra el avance a mano con el dato oficial.</p>
            <p id="pgAvisoMeta" class="an-ayuda"></p></section>`;
    }

    async function subir() {
        const f = el('pgArchivo').files[0];
        if (!f) return;
        if (f.size > 50 * 1024 * 1024) { el('pgAviso').textContent = 'El PDF pesa más de 50 MB.'; return; }
        const av = el('pgAviso'); av.style.color = '#555';
        av.textContent = 'Subiendo el PDF…';
        const ruta = `${Date.now()}-${f.name.replace(/[^\w.-]+/g, '_').slice(-80)}`;
        const up = await db.storage.from('pgirs-pdf').upload(ruta, f, { contentType: 'application/pdf' });
        if (up.error) { av.style.color = '#b91c1c'; av.textContent = 'No se pudo subir: ' + up.error.message; return; }
        const modo = document.querySelector('input[name="pgModo"]:checked'), d = actual();
        const complementa = modo && modo.value === 'agregar' && d ? d.id : null;
        const ins = await db.from('pgirs_documentos').insert([{ territorio: el('pgTerr').value.trim() || 'Bucaramanga', archivo_nombre: f.name, archivo_path: ruta, estado: 'procesando', complementa_id: complementa, vigente: !complementa }]).select().single();
        if (ins.error) { av.style.color = '#b91c1c'; av.textContent = ins.error.message; return; }
        await analizar(ins.data.id);
    }
    async function analizar(id) {
        const { data, error } = await db.functions.invoke('analizar-pgirs', { body: { documento_id: id } });
        if (error || (data && data.error)) {
            let m = (data && data.error) || error.message;
            try { const j = await error.context.json(); if (j && j.error) m = j.error; } catch (e) { /* sin cuerpo */ }
            await db.from('pgirs_documentos').update({ estado: 'error', error: m }).eq('id', id);
        }
        await refrescar();
    }
    async function campo(id, c, v) {
        const cambio = { [c]: c === 'avance_manual' ? (v === '' ? null : Number(v)) : v };
        if (c === 'avance_manual') { cambio.avance_fecha = new Date().toISOString(); cambio.avance_por = ctx.email ? ctx.email() : null; }
        const { error } = await db.from('pgirs_metas').update(cambio).eq('id', id);
        if (error) { const a = el('pgAvisoMeta'); if (a) { a.style.color = '#b91c1c'; a.textContent = error.message; } return; }
        const m = metas.find(x => x.id === id); if (m) Object.assign(m, cambio);
        const b = el('pgirsBloque'); if (b) b.innerHTML = pintar();
    }
    async function adjuntar(id, input) {
        const f = input.files[0]; if (!f) return;
        if (f.size > 50 * 1024 * 1024) { alert('El PDF pesa más de 50 MB.'); return; }
        const ruta = `${Date.now()}-${f.name.replace(/[^\w.-]+/g, '_').slice(-80)}`;
        const up = await db.storage.from('pgirs-pdf').upload(ruta, f, { contentType: 'application/pdf' });
        if (up.error) { alert('No se pudo subir: ' + up.error.message); return; }
        const { error } = await db.from('pgirs_documentos').update({ archivo_path: ruta, archivo_nombre: f.name }).eq('id', id);
        if (error) { alert(error.message); return; }
        await refrescar();
    }
    async function quitar(id) {
        if (!confirm('¿Quitar este documento y las metas que agregó? Las metas del PGIRS principal no se tocan.')) return;
        const { error } = await db.from('pgirs_documentos').delete().eq('id', id);
        if (error) { alert(error.message); return; }
        await refrescar();
    }
    async function verPDF(id) {
        const d = docs.find(x => x.id === id); if (!d) return;
        const { data, error } = await db.storage.from('pgirs-pdf').createSignedUrl(d.archivo_path, 600);
        if (error) { alert(error.message); return; }
        window.open(data.signedUrl, '_blank', 'noopener');
    }

    Object.assign(window, {
        pgSubir: subir, pgReintentar: analizar, pgAdjuntar: adjuntar, pgQuitar: quitar, pgCampo: campo, pgVerPDF: verPDF,
        pgOtra: () => { const f = el('pgOtraForm'); if (f) f.style.display = f.style.display === 'none' ? '' : 'none'; },
        pgAbrir: (det, pr) => { if (det.open) abiertos.add(pr); else abiertos.delete(pr); }
    });
    return { html };
}
