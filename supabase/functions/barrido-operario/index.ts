// ==========================================
// Edge Function: barrido-operario
// La usa CicloGo en "modo barrido": el operario entra con el código que le da su empresa
// (no necesita cuenta) y la app reporta su estado y su ubicación mientras trabaja.
// Acciones (POST, sin sesión; se valida con el código):
//   { accion: 'entrar', codigo }                         -> datos del operario, cuadrilla y ruta
//   { accion: 'estado', codigo, valor }                  -> en_linea | descanso | desconectado (abre/cierra jornada)
//   { accion: 'ubicacion', codigo, lat, lng, precision } -> guarda el punto, suma metros y barrios cubiertos
// ==========================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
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
  const codigo = String(c.codigo ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6,12}$/.test(codigo)) return responder({ error: 'Código no válido.' }, 400);

  const { data: op } = await db.from('barrido_operarios')
    .select('id, nombre, cargo, organizacion_id, cuadrilla_id, estado, activo, ultima_lat, ultima_lng, ultima_senal')
    .eq('codigo_acceso', codigo).maybeSingle();
  if (!op || !op.activo) return responder({ error: 'Código no válido o operario inactivo. Pídele el código a tu supervisor.' }, 401);

  const hoy = hoyBogota();
  const jornadaAbierta = async () => (await db.from('barrido_jornadas').select('*').eq('operario_id', op.id).is('fin', null)
    .order('inicio', { ascending: false }).limit(1).maybeSingle()).data;

  const accion = String(c.accion ?? '');

  if (accion === 'entrar') {
    const [{ data: cuad }, { data: org }] = await Promise.all([
      op.cuadrilla_id ? db.from('barrido_cuadrillas').select('id, nombre, municipio, turno, plan_id').eq('id', op.cuadrilla_id).maybeSingle() : Promise.resolve({ data: null }),
      op.organizacion_id ? db.from('organizaciones').select('nombre').eq('id', op.organizacion_id).maybeSingle() : Promise.resolve({ data: null }),
    ]);
    let ruta = null;
    if (cuad?.plan_id) {
      const { data: p } = await db.from('rutas_planes').select('nombre, macroruta, dias, hora, hora_fin, barrios, tramos, geometria').eq('id', cuad.plan_id).maybeSingle();
      ruta = p;
    }
    return responder({ ok: true, operario: { nombre: op.nombre, cargo: op.cargo, estado: op.estado }, empresa: org?.nombre ?? null, cuadrilla: cuad, ruta, jornada: await jornadaAbierta() });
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

  return responder({ error: 'Acción no válida.' }, 400);
});
