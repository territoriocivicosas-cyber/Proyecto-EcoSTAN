// ==========================================
// Edge Function: barrido-operario
// La usa CicloGo en "modo barrido": el operario entra con el código que le da su empresa
// (no necesita cuenta) y la app reporta su estado y su ubicación mientras trabaja.
// Acciones (POST, sin sesión; se valida con el código):
//   { accion: 'empresas' }                               -> empresas de aseo activas (para registrarse)
//   { accion: 'registrar', organizacion_id, nombre, documento, telefono, area, cargo } -> solicitud pendiente + código
//   { accion: 'entrar', codigo }                         -> datos del operario, cuadrilla y ruta
//   { accion: 'estado', codigo, valor }                  -> en_linea | descanso | desconectado (abre/cierra jornada)
//   { accion: 'ubicacion', codigo, lat, lng, precision } -> guarda el punto, suma metros y barrios cubiertos
// Ingreso con celular + PIN (desde el login de CicloGo):
//   { accion: 'existe', telefono }                       -> si hay personal de aseo con ese celular
//   { accion: 'entrar_pin', telefono, pin }              -> devuelve su código (o pendiente)
//   { accion: 'crear_pin', telefono, documento, pin }    -> personal creado por la empresa crea su PIN
// Trabajo de campo (con código):
//   { accion: 'reportes', codigo }                       -> reportes ciudadanos abiertos cerca de su ruta
//   { accion: 'cerrar_reporte', codigo, id, foto, nota } -> lo marca resuelto con foto de evidencia
//   { accion: 'tiquete', codigo, toneladas, numero, sitio, foto } -> tiquete de báscula de disposición final
//   { accion: 'separacion', codigo, token, lat, lng }    -> EcoPuntos al ciudadano que entregó separado
// ==========================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const telNorm = (v: unknown) => String(v ?? '').replace(/\D/g, '').slice(-10);
const PIN_RE = /^\d{6}$/;
const pinDebil = (p: string) => /^(\d)\1{5}$/.test(p) || ['123456', '654321', '012345'].includes(p);
// Foto en base64 (data URL o crudo) -> bytes JPEG/PNG de máximo 2 MB
function fotoBytes(v: unknown): { bytes: Uint8Array; tipo: string } | null {
  const t = String(v ?? ''); if (!t) return null;
  const m = t.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  const b64 = m ? m[2] : t, tipo = m ? m[1] : 'image/jpeg';
  try { const bin = atob(b64); if (bin.length > 2_000_000) return null; return { bytes: Uint8Array.from(bin, (ch) => ch.charCodeAt(0)), tipo }; } catch { return null; }
}
const hoyBogota = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
function metros(a: [number, number], b: [number, number]) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder({ error: 'Método no permitido.' }, 405);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  let c: Record<string, unknown> = {};
  try { c = await req.json(); } catch { return responder({ error: 'Datos inválidos.' }, 400); }
  // ---- Sin código: lista de empresas y auto-registro desde CicloGo (queda pendiente de aprobación) ----
  if (c.accion === 'empresas') {
    const { data } = await db.from('organizaciones').select('id, nombre, tipo').eq('activo', true)
      .in('tipo', ['empresa_aseo_publica', 'empresa_aseo_privada']).order('nombre');
    return responder({ ok: true, empresas: (data || []).map((o) => ({ id: o.id, nombre: o.nombre })) });
  }
  if (c.accion === 'registrar') {
    const nombre = String(c.nombre ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const documento = String(c.documento ?? '').replace(/[^0-9A-Za-z]/g, '').slice(0, 20);
    const telefono = String(c.telefono ?? '').replace(/[^0-9+]/g, '').slice(0, 20);
    const area = c.area === 'recoleccion' ? 'recoleccion' : 'barrido';
    const cargo = ['operario', 'conductor', 'ayudante', 'supervisor'].includes(String(c.cargo)) ? String(c.cargo) : (area === 'recoleccion' ? 'ayudante' : 'operario');
    if (nombre.length < 5 || !nombre.includes(' ')) return responder({ error: 'Escribe tu nombre y apellido.' }, 400);
    if (documento.length < 5) return responder({ error: 'Escribe tu número de documento.' }, 400);
    if (telefono.replace('+', '').length < 7) return responder({ error: 'Escribe tu número de celular.' }, 400);
    const pin = String(c.pin ?? '');
    if (pin && (!PIN_RE.test(pin) || pinDebil(pin))) return responder({ error: 'El PIN debe tener 6 dígitos y no ser tan obvio.' }, 400);
    const { data: org } = await db.from('organizaciones').select('id, tipo, activo').eq('id', String(c.organizacion_id ?? '')).maybeSingle();
    if (!org || !org.activo || !['empresa_aseo_publica', 'empresa_aseo_privada'].includes(org.tipo)) return responder({ error: 'Elige tu empresa.' }, 400);
    const { data: previo } = await db.from('barrido_operarios').select('id, aprobacion, codigo_acceso')
      .eq('organizacion_id', org.id).eq('documento', documento).limit(1).maybeSingle();
    if (previo) {
      if (previo.aprobacion === 'pendiente') return responder({ ok: true, pendiente: true, codigo: previo.codigo_acceso, mensaje: 'Ya tenías una solicitud. Sigue pendiente de aprobación.' });
      return responder({ error: previo.aprobacion === 'rechazado' ? 'Tu solicitud fue rechazada. Habla con tu supervisor.' : 'Ya estás registrado en esta empresa. Pídele tu código a tu supervisor.' }, 409);
    }
    const { count } = await db.from('barrido_operarios').select('id', { count: 'exact', head: true })
      .eq('organizacion_id', org.id).eq('aprobacion', 'pendiente');
    if ((count ?? 0) >= 300) return responder({ error: 'La empresa tiene demasiadas solicitudes pendientes. Intenta más tarde.' }, 429);
    const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let i = 0; i < 5; i++) {
      const cod = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => letras[b % letras.length]).join('');
      const { data: nuevo, error } = await db.from('barrido_operarios').insert({ organizacion_id: org.id, nombre, documento, telefono, cargo, area,
        codigo_acceso: cod, activo: true, aprobacion: 'pendiente', origen: 'ciclogo' }).select('id').single();
      if (!error && pin) await db.rpc('barrido_pin_fijar', { p_id: nuevo.id, p_pin: pin });
      if (!error) return responder({ ok: true, pendiente: true, codigo: cod, mensaje: 'Solicitud enviada. Cuando tu empresa la apruebe podrás entrar con este código.' });
      if (!/duplicate|unique/i.test(error.message)) return responder({ error: 'No se pudo registrar: ' + error.message }, 400);
    }
    return responder({ error: 'No se pudo generar el código. Intenta de nuevo.' }, 500);
  }

  if (c.accion === 'existe' || c.accion === 'entrar_pin' || c.accion === 'crear_pin') {
    const tel = telNorm(c.telefono);
    if (tel.length < 7) return responder({ error: 'Número de celular no válido.' }, 400);
    const { data: lista } = await db.from('barrido_operarios').select('id, nombre, documento, codigo_acceso, aprobacion, activo, pin_hash, pin_fallos, pin_bloqueo_hasta')
      .eq('telefono_norm', tel).eq('activo', true).neq('aprobacion', 'rechazado').order('created_at', { ascending: false }).limit(1);
    const op = (lista ?? [])[0];
    if (c.accion === 'existe') return responder({ ok: true, existe: !!op, tiene_pin: !!op?.pin_hash, pendiente: op?.aprobacion === 'pendiente' });
    if (!op) return responder({ error: 'No hay personal de aseo registrado con ese celular.' }, 404);
    const pin = String(c.pin ?? '');
    if (!PIN_RE.test(pin)) return responder({ error: 'El PIN debe tener 6 dígitos.' }, 400);
    if (op.pin_bloqueo_hasta && new Date(op.pin_bloqueo_hasta) > new Date()) return responder({ error: 'Demasiados intentos. Espera 15 minutos o pide a tu supervisor que restablezca tu PIN.' }, 429);
    if (c.accion === 'crear_pin') {
      if (op.pin_hash) return responder({ error: 'Ya tienes PIN. Ingresa con él.' }, 409);
      const doc = String(c.documento ?? '').replace(/[^0-9A-Za-z]/g, '');
      if (!doc || doc !== String(op.documento ?? '').replace(/[^0-9A-Za-z]/g, '')) {
        await db.from('barrido_operarios').update({ pin_fallos: op.pin_fallos + 1, pin_bloqueo_hasta: op.pin_fallos + 1 >= 5 ? new Date(Date.now() + 15 * 60000).toISOString() : null }).eq('id', op.id);
        return responder({ error: 'La cédula no coincide con la registrada por tu empresa.' }, 401);
      }
      if (pinDebil(pin)) return responder({ error: 'Elige un PIN menos obvio.' }, 400);
      await db.rpc('barrido_pin_fijar', { p_id: op.id, p_pin: pin });
    } else {
      if (!op.pin_hash) return responder({ error: 'Aún no tienes PIN. Créalo confirmando tu cédula.', sin_pin: true }, 409);
      const { data: bien } = await db.rpc('barrido_pin_ok', { p_id: op.id, p_pin: pin });
      if (!bien) {
        const f = op.pin_fallos + 1;
        await db.from('barrido_operarios').update({ pin_fallos: f, pin_bloqueo_hasta: f >= 5 ? new Date(Date.now() + 15 * 60000).toISOString() : null }).eq('id', op.id);
        return responder({ error: f >= 5 ? 'PIN incorrecto. Tu acceso quedó bloqueado 15 minutos.' : `PIN incorrecto. Te quedan ${5 - f} intento(s).` }, 401);
      }
      if (op.pin_fallos) await db.from('barrido_operarios').update({ pin_fallos: 0, pin_bloqueo_hasta: null }).eq('id', op.id);
    }
    return responder({ ok: true, codigo: op.codigo_acceso, pendiente: op.aprobacion === 'pendiente', nombre: op.nombre });
  }

  const codigo = String(c.codigo ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6,12}$/.test(codigo)) return responder({ error: 'Código no válido.' }, 400);

  const { data: op } = await db.from('barrido_operarios')
    .select('id, nombre, cargo, area, aprobacion, organizacion_id, cuadrilla_id, estado, activo, ultima_lat, ultima_lng, ultima_senal, pin_hash')
    .eq('codigo_acceso', codigo).maybeSingle();
  if (!op || !op.activo) return responder({ error: 'Código no válido o operario inactivo. Pídele el código a tu supervisor.' }, 401);
  if (op.aprobacion === 'pendiente') return responder({ error: 'Tu registro está pendiente de aprobación por tu empresa. Intenta más tarde.', pendiente: true }, 403);
  if (op.aprobacion === 'rechazado') return responder({ error: 'Tu registro fue rechazado por la empresa. Habla con tu supervisor.' }, 403);

  const hoy = hoyBogota();
  const jornadaAbierta = async () => (await db.from('barrido_jornadas').select('*').eq('operario_id', op.id).is('fin', null)
    .order('inicio', { ascending: false }).limit(1).maybeSingle()).data;

  const accion = String(c.accion ?? '');

  if (accion === 'entrar') {
    const [{ data: cuad }, { data: org }] = await Promise.all([
      op.cuadrilla_id ? db.from('barrido_cuadrillas').select('id, nombre, municipio, turno, plan_id, area, vehiculo_placa').eq('id', op.cuadrilla_id).maybeSingle() : Promise.resolve({ data: null }),
      op.organizacion_id ? db.from('organizaciones').select('nombre').eq('id', op.organizacion_id).maybeSingle() : Promise.resolve({ data: null }),
    ]);
    let ruta = null;
    if (cuad?.plan_id) {
      const { data: p } = await db.from('rutas_planes').select('nombre, macroruta, servicio, dias, hora, hora_fin, barrios, tramos, geometria, disposicion_final, vehiculo_placa').eq('id', cuad.plan_id).maybeSingle();
      ruta = p;
    }
    return responder({ ok: true, operario: { nombre: op.nombre, cargo: op.cargo, area: op.area, estado: op.estado, tiene_pin: !!op.pin_hash }, empresa: org?.nombre ?? null, cuadrilla: cuad, ruta, jornada: await jornadaAbierta() });
  }

  if (accion === 'estado') {
    const valor = String(c.valor ?? '');
    if (!['en_linea', 'descanso', 'desconectado'].includes(valor)) return responder({ error: 'Estado no válido.' }, 400);
    const ahora = new Date();
    let j = await jornadaAbierta();
    if (j && j.fecha !== hoy) {   // jornada olvidada de otro día: se cierra
      await db.from('barrido_jornadas').update({ fin: j.descanso_desde ?? op.ultima_senal ?? ahora.toISOString(), descanso_desde: null }).eq('id', j.id);
      j = null;
    }
    if (valor === 'en_linea') {
      if (!j) {
        const { data } = await db.from('barrido_jornadas').insert({ operario_id: op.id, cuadrilla_id: op.cuadrilla_id, organizacion_id: op.organizacion_id, fecha: hoy }).select().single();
        j = data;
      } else if (j.descanso_desde) {
        const min = Math.round((ahora.getTime() - new Date(j.descanso_desde).getTime()) / 60000);
        await db.from('barrido_jornadas').update({ descanso_desde: null, minutos_descanso: j.minutos_descanso + Math.max(0, min) }).eq('id', j.id);
      }
    } else if (valor === 'descanso') {
      if (!j) return responder({ error: 'Primero inicia la jornada.' }, 400);
      if (!j.descanso_desde) await db.from('barrido_jornadas').update({ descanso_desde: ahora.toISOString() }).eq('id', j.id);
    } else if (j) {
      const extra = j.descanso_desde ? Math.round((ahora.getTime() - new Date(j.descanso_desde).getTime()) / 60000) : 0;
      await db.from('barrido_jornadas').update({ fin: ahora.toISOString(), descanso_desde: null, minutos_descanso: j.minutos_descanso + Math.max(0, extra) }).eq('id', j.id);
    }
    await db.from('barrido_operarios').update({ estado: valor, ultima_senal: ahora.toISOString() }).eq('id', op.id);
    return responder({ ok: true, estado: valor, jornada: await jornadaAbierta() });
  }

  if (accion === 'ubicacion') {
    const lat = Number(c.lat), lng = Number(c.lng), prec = Number(c.precision ?? 0);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return responder({ error: 'Ubicación no válida.' }, 400);
    if (prec > 150) return responder({ ok: true, ignorado: 'precision' });   // señal GPS muy imprecisa
    const ahora = new Date();
    if (op.ultima_senal && ahora.getTime() - new Date(op.ultima_senal).getTime() < 15000) return responder({ ok: true, ignorado: 'frecuencia' });
    const j = await jornadaAbierta();
    const enDescanso = !!j?.descanso_desde;
    await db.from('barrido_operarios').update({
      ultima_lat: lat, ultima_lng: lng, ultima_senal: ahora.toISOString(),
      estado: j ? (enDescanso ? 'descanso' : 'en_linea') : op.estado === 'desconectado' ? 'desconectado' : op.estado,
    }).eq('id', op.id);
    if (!j || enDescanso) return responder({ ok: true });

    await db.from('barrido_ubicaciones').insert({ operario_id: op.id, jornada_id: j.id, lat, lng, precision_m: prec || null });
    const cambios: Record<string, unknown> = {};
    if (op.ultima_lat != null && op.ultima_lng != null) {
      const d = metros([op.ultima_lat, op.ultima_lng], [lat, lng]);
      if (d > 3 && d < 400) cambios.metros_recorridos = Number(j.metros_recorridos) + d;   // descarta saltos del GPS
    }
    // Barrio más cercano (a menos de 300 m del punto del barrio)
    const { data: cuad } = op.cuadrilla_id ? await db.from('barrido_cuadrillas').select('municipio').eq('id', op.cuadrilla_id).maybeSingle() : { data: null };
    if (cuad?.municipio) {
      const { data: bs } = await db.from('barrios_geo').select('barrio, centro_lat, centro_lng').eq('municipio', cuad.municipio).not('oculto', 'is', true)
        .gte('centro_lat', lat - 0.004).lte('centro_lat', lat + 0.004).gte('centro_lng', lng - 0.004).lte('centro_lng', lng + 0.004);
      let mejor: string | null = null, dMin = 300;
      for (const b of bs ?? []) { const d = metros([lat, lng], [b.centro_lat, b.centro_lng]); if (d < dMin) { dMin = d; mejor = b.barrio; } }
      if (mejor && !(j.barrios_cubiertos ?? []).includes(mejor)) cambios.barrios_cubiertos = [...(j.barrios_cubiertos ?? []), mejor];
    }
    if (Object.keys(cambios).length) await db.from('barrido_jornadas').update(cambios).eq('id', j.id);
    return responder({ ok: true });
  }

  // ---- Reportes ciudadanos abiertos cerca de la ruta (a menos de 400 m de un barrio de la ruta) ----
  const cuadrillaYRuta = async () => {
    const { data: cuad } = op.cuadrilla_id ? await db.from('barrido_cuadrillas').select('id, municipio, plan_id, vehiculo_placa').eq('id', op.cuadrilla_id).maybeSingle() : { data: null };
    const { data: plan } = cuad?.plan_id ? await db.from('rutas_planes').select('id, barrios, vehiculo_placa, disposicion_final').eq('id', cuad.plan_id).maybeSingle() : { data: null };
    return { cuad, plan };
  };
  if (accion === 'reportes') {
    const { cuad, plan } = await cuadrillaYRuta();
    const puntos = ((plan?.barrios ?? []) as { lat?: number; lng?: number }[]).filter((b) => Number.isFinite(b.lat) && Number.isFinite(b.lng)).map((b) => [Number(b.lat), Number(b.lng)] as [number, number]);
    if (!puntos.length) return responder({ ok: true, reportes: [], aviso: 'Tu cuadrilla no tiene una ruta con barrios en el mapa.' });
    let q = db.from('reportes_abandonados').select('id, codigo, created_at, tipo_afectacion, nombre_reporte, lugar_direccion, lat, lng, latitud, longitud, municipio, estado, foto_url')
      .gte('created_at', new Date(Date.now() - 45 * 864e5).toISOString()).or('estado.is.null,estado.in.(pendiente,en_proceso)').order('created_at', { ascending: false }).limit(200);
    if (cuad?.municipio) q = q.eq('municipio', cuad.municipio);
    const { data } = await q;
    const cerca = (data ?? []).map((r) => ({ ...r, la: Number(r.lat ?? r.latitud), lo: Number(r.lng ?? r.longitud) }))
      .filter((r) => Number.isFinite(r.la) && Number.isFinite(r.lo))
      .map((r) => ({ r, d: Math.min(...puntos.map((p) => metros(p, [r.la, r.lo]))) })).filter((x) => x.d <= 400).slice(0, 40)
      .map(({ r, d }) => ({ id: r.id, codigo: r.codigo, fecha: r.created_at, tipo: r.tipo_afectacion || r.nombre_reporte || 'Reporte', direccion: r.lugar_direccion, lat: r.la, lng: r.lo, estado: r.estado || 'pendiente', metros: Math.round(d) }));
    return responder({ ok: true, reportes: cerca });
  }
  if (accion === 'cerrar_reporte') {
    const id = Number(c.id), foto = fotoBytes(c.foto), nota = String(c.nota ?? '').trim().slice(0, 300);
    if (!foto) return responder({ error: 'Toma una foto de cómo quedó el lugar.' }, 400);
    const { data: rep } = await db.from('reportes_abandonados').select('id, codigo, municipio, estado').eq('id', id).maybeSingle();
    if (!rep || ['resuelto', 'cancelada'].includes(String(rep.estado))) return responder({ error: 'El reporte ya no está abierto.' }, 409);
    const { cuad } = await cuadrillaYRuta();
    if (cuad?.municipio && rep.municipio && cuad.municipio.toLowerCase() !== String(rep.municipio).toLowerCase()) return responder({ error: 'Ese reporte no es de tu municipio.' }, 403);
    const ruta = `campo/${op.organizacion_id}/${hoy}/reporte-${id}-${Date.now()}.jpg`;
    const up = await db.storage.from('evidencias').upload(ruta, foto.bytes, { contentType: foto.tipo });
    if (up.error) return responder({ error: 'No se pudo guardar la foto.' }, 500);
    await db.from('reportes_abandonados').update({ estado: 'resuelto', cerrado_at: new Date().toISOString(), foto_cierre_path: ruta, cerrado_por: `${op.nombre} (campo)`.slice(0, 160) }).eq('id', id);
    const hora = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit' }).format(new Date());
    await db.from('chat_reportes').insert({ reporte_id: String(id), tabla_origen: 'reportes_abandonados', emisor: 'institucion', hora,
      mensaje: `✅ Tu reporte ${rep.codigo ? 'nº ' + rep.codigo + ' ' : ''}fue atendido en campo por el personal de aseo.${nota ? ' Nota: ' + nota : ''}` });
    return responder({ ok: true });
  }
  // ---- Tiquete de báscula del sitio de disposición final (solo recolección) ----
  if (accion === 'tiquete') {
    if (op.area !== 'recoleccion') return responder({ error: 'El tiquete lo registra la tripulación del camión.' }, 403);
    const ton = Number(String(c.toneladas ?? '').replace(',', '.'));
    if (!Number.isFinite(ton) || ton <= 0 || ton > 60) return responder({ error: 'Escribe las toneladas del tiquete (por ejemplo 8,4).' }, 400);
    const foto = fotoBytes(c.foto);
    if (!foto) return responder({ error: 'Toma una foto del tiquete de báscula.' }, 400);
    const { cuad, plan } = await cuadrillaYRuta();
    const j = await jornadaAbierta();
    const ruta = `campo/${op.organizacion_id}/${hoy}/tiquete-${op.id}-${Date.now()}.jpg`;
    const up = await db.storage.from('evidencias').upload(ruta, foto.bytes, { contentType: foto.tipo });
    if (up.error) return responder({ error: 'No se pudo guardar la foto.' }, 500);
    const { error } = await db.from('disposicion_tiquetes').insert({ organizacion_id: op.organizacion_id, operario_id: op.id, cuadrilla_id: op.cuadrilla_id, plan_id: plan?.id ?? null,
      jornada_id: j?.id ?? null, sitio: String(c.sitio ?? plan?.disposicion_final ?? '').trim().slice(0, 120) || null, numero_tiquete: String(c.numero ?? '').trim().slice(0, 40) || null,
      toneladas: ton, vehiculo_placa: cuad?.vehiculo_placa ?? plan?.vehiculo_placa ?? null, foto_path: ruta, nota: String(c.nota ?? '').trim().slice(0, 300) || null });
    if (error) return responder({ error: 'No se pudo guardar el tiquete: ' + error.message }, 400);
    const { data: hoyT } = await db.from('disposicion_tiquetes').select('toneladas').eq('operario_id', op.id).eq('fecha', hoy);
    return responder({ ok: true, toneladas_hoy: (hoyT ?? []).reduce((a, t) => a + Number(t.toneladas), 0) });
  }
  // ---- EcoPuntos por entregar residuos separados (código del ciudadano en EcoSTAN) ----
  if (accion === 'separacion') {
    if (op.area !== 'recoleccion') return responder({ error: 'Esto lo registra la tripulación de la ruta selectiva.' }, 403);
    const j = await jornadaAbierta();
    if (!j) return responder({ error: 'Inicia la jornada para registrar entregas.' }, 400);
    const token = String(c.token ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    if (token.length < 6) return responder({ error: 'Código no válido.' }, 400);
    const lat = Number(c.lat), lng = Number(c.lng);
    const { data, error } = await db.rpc('eco_acreditar_separacion', { p_token: token, p_operario: op.id, p_lat: Number.isFinite(lat) ? lat : null, p_lng: Number.isFinite(lng) ? lng : null });
    if (error) return responder({ error: 'No se pudo registrar.' }, 500);
    if (data?.error) return responder({ error: data.error }, 400);
    return responder({ ok: true, puntos: data.puntos });
  }

  return responder({ error: 'Acción no válida.' }, 400);
});
