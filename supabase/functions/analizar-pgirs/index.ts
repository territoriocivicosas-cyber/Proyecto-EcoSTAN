// ==========================================
// Edge Function: analizar-pgirs
// Lee el PDF del PGIRS (Plan de Gestión Integral de Residuos Sólidos) que se subió al bucket
// privado `pgirs-pdf` y extrae con IA (Gemini) sus programas, proyectos, metas e indicadores.
// El resultado queda en `pgirs_documentos` y `pgirs_metas` para medir el cumplimiento en el panel.
// El PDF puede ser grande (hasta 50 MB): se envía a Gemini por su File API, y el análisis
// corre en segundo plano; el panel consulta `pgirs_documentos.estado` hasta que diga 'listo'.
// POST { documento_id }   (con sesión del panel; solo superadmin, equipo interno, alcaldía o autoridad ambiental)
// Secretos: GEMINI_API_KEY (opcional GEMINI_MODEL)
// ==========================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const MODELO = Deno.env.get('GEMINI_MODEL') ?? 'gemini-3.5-flash-lite';
const API = 'https://generativelanguage.googleapis.com';

const INSTRUCCIONES = `Eres un analista experto en planes de gestión integral de residuos sólidos (PGIRS) de Colombia
(Decreto 1077 de 2015 y Resolución 754 de 2014). Recibes el documento del PGIRS. Extrae:
- titulo, territorio (municipio o área metropolitana), fecha_adopcion, acto_administrativo (decreto/acuerdo/resolución que lo adopta),
  vigencia_inicio y vigencia_fin (años).
- resumen: 4 a 6 frases en español sencillo sobre qué busca el plan y sus prioridades.
- metas: TODAS las metas del plan de acción / programas y proyectos (normalmente en las tablas de "programa", "proyecto",
  "meta", "indicador", "línea base", "plazo"). Para cada una: programa (uno de los programas del PGIRS: Institucional,
  Recolección y transporte, Barrido y limpieza, Limpieza de áreas ribereñas, Corte de césped y poda, Lavado de áreas públicas,
  Aprovechamiento, Inclusión de recicladores, Disposición final, Residuos especiales, RCD, Área rural, Gestión del riesgo, u otro
  tal como lo nombre el documento), proyecto, meta (texto corto y claro), indicador (cómo se mide), unidad (%, toneladas, número,
  km, etc.), linea_base (número o null), valor_meta (número o null; si la meta es "100%" pon 100), anio_meta (año en que debe
  cumplirse o null), responsable.
No inventes datos: si algo no está en el documento usa null. Escribe en español.`;

const ESQUEMA = {
  type: 'OBJECT',
  properties: {
    titulo: { type: 'STRING' }, territorio: { type: 'STRING' }, fecha_adopcion: { type: 'STRING' },
    acto_administrativo: { type: 'STRING' }, vigencia_inicio: { type: 'INTEGER', nullable: true }, vigencia_fin: { type: 'INTEGER', nullable: true },
    resumen: { type: 'STRING' },
    metas: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          programa: { type: 'STRING' }, proyecto: { type: 'STRING' }, meta: { type: 'STRING' }, indicador: { type: 'STRING' },
          unidad: { type: 'STRING' }, linea_base: { type: 'NUMBER', nullable: true }, valor_meta: { type: 'NUMBER', nullable: true },
          anio_meta: { type: 'INTEGER', nullable: true }, responsable: { type: 'STRING' },
        },
        required: ['programa', 'meta'],
      },
    },
  },
  required: ['resumen', 'metas'],
};

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// Fuente automática sugerida en la plataforma para medir la meta (se puede cambiar en el panel)
function sugerirFuente(m: { programa?: string; meta?: string; indicador?: string }) {
  const t = norm([m.programa, m.meta, m.indicador].filter(Boolean).join(' '));
  if (/reciclador|recuperador|inclusion/.test(t)) return 'recicladores';
  if (/barrido/.test(t)) return 'barrido_cumplimiento';
  if (/\brcd\b|escombro|construccion y demolicion/.test(t)) return 'rcd';
  if (/poda|cesped/.test(t)) return 'poda';
  if (/especial|voluminos|raee|llanta|peligros/.test(t)) return 'especiales';
  if (/aprovecha|reciclaj|material(es)? recuperad/.test(t)) return 'aprovechamiento_kg';
  if (/recoleccion|frecuencia|cobertura/.test(t)) return 'iclr';
  if (/pqr|peticion|queja|reclamo|atencion al usuario/.test(t)) return 'resolucion';
  return 'manual';
}
const txt = (v: unknown, n: number) => { const s = String(v ?? '').trim(); return s ? s.slice(0, n) : null; };
const numero = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const anio = (v: unknown) => { const n = numero(v); return n && n > 1990 && n < 2100 ? Math.round(n) : null; };

async function subirAGemini(bytes: Uint8Array, nombre: string, key: string) {
  const ini = await fetch(`${API}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': key, 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(bytes.length), 'X-Goog-Upload-Header-Content-Type': 'application/pdf',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: nombre.slice(0, 100) } }),
  });
  const url = ini.headers.get('x-goog-upload-url');
  if (!url) throw new Error('Gemini no aceptó el archivo (' + ini.status + ').');
  const up = await fetch(url, { method: 'POST', headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' }, body: bytes });
  let f = (await up.json())?.file;
  for (let i = 0; i < 40 && f?.state === 'PROCESSING'; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    f = await (await fetch(`${API}/v1beta/${f.name}`, { headers: { 'x-goog-api-key': key } })).json();
  }
  if (!f?.uri || f.state === 'FAILED') throw new Error('Gemini no pudo procesar el PDF.');
  return f as { uri: string; name: string };
}

async function analizar(docId: number, key: string) {
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const falla = (m: string) => db.from('pgirs_documentos').update({ estado: 'error', error: m.slice(0, 400) }).eq('id', docId);
  let archivo: { uri: string; name: string } | null = null;
  try {
    const { data: doc } = await db.from('pgirs_documentos').select('*').eq('id', docId).single();
    const { data: blob, error } = await db.storage.from('pgirs-pdf').download(doc.archivo_path);
    if (error || !blob) throw new Error('No se encontró el PDF subido.');
    archivo = await subirAGemini(new Uint8Array(await blob.arrayBuffer()), doc.archivo_nombre || 'PGIRS.pdf', key);
    const r = await fetch(`${API}/v1beta/models/${MODELO}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: INSTRUCCIONES }] },
        contents: [{ role: 'user', parts: [
          { fileData: { mimeType: 'application/pdf', fileUri: archivo.uri } },
          { text: `Territorio esperado: ${doc.territorio}. Extrae los datos del plan y todas sus metas.` },
        ] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 60000, responseMimeType: 'application/json', responseSchema: ESQUEMA },
      }),
    });
    if (r.status === 429) throw new Error('Se agotó la cuota de la IA por ahora. Inténtalo en unos minutos.');
    if (!r.ok) { console.error('Gemini', r.status, (await r.text()).slice(0, 500)); throw new Error('La IA no pudo leer el PDF (' + r.status + ').'); }
    const datos = await r.json();
    const crudo = datos?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '';
    let a: Record<string, unknown>;
    try { a = JSON.parse(crudo); } catch { throw new Error('La respuesta de la IA quedó incompleta (el documento es muy extenso). Intenta con el capítulo del plan de acción.'); }
    const metas: Record<string, unknown>[] = (Array.isArray(a.metas) ? a.metas : []).slice(0, 400).map((m: Record<string, unknown>, i: number) => ({
      documento_id: docId, orden: i,
      programa: txt(m.programa, 200) || 'Sin programa', proyecto: txt(m.proyecto, 300), meta: txt(m.meta, 1000) || 'Meta sin texto',
      indicador: txt(m.indicador, 500), unidad: txt(m.unidad, 60), linea_base: numero(m.linea_base), valor_meta: numero(m.valor_meta),
      anio_meta: anio(m.anio_meta), responsable: txt(m.responsable, 200),
      fuente: sugerirFuente(m as { programa?: string; meta?: string; indicador?: string }),
    }));
    if (!metas.length) throw new Error('No encontramos metas en el documento. ¿Incluye el plan de acción del PGIRS?');
    // Documento complementario (p. ej. el Documento Técnico de Soporte): sus metas se suman al PGIRS principal sin borrar lo que ya tiene
    const destino = doc.complementa_id || docId;
    if (doc.complementa_id) {
      await db.from('pgirs_metas').delete().eq('origen_documento_id', docId);
      const { data: ult } = await db.from('pgirs_metas').select('orden').eq('documento_id', destino).order('orden', { ascending: false }).limit(1);
      const base = ((ult && ult[0] && ult[0].orden) || 0) + 1;
      metas.forEach((m, i) => { m.documento_id = destino; m.orden = base + i; m.origen_documento_id = docId; });
    } else await db.from('pgirs_metas').delete().eq('documento_id', docId).is('origen_documento_id', null);
    for (let i = 0; i < metas.length; i += 100) {
      const { error: e } = await db.from('pgirs_metas').insert(metas.slice(i, i + 100));
      if (e) throw new Error('No se pudieron guardar las metas: ' + e.message);
    }
    if (doc.complementa_id) {
      await db.from('pgirs_documentos').update({ estado: 'listo', error: null, vigente: false, titulo: txt(a.titulo, 300), resumen: txt(a.resumen, 4000) }).eq('id', docId);
      const { data: p } = await db.from('pgirs_documentos').select('vigencia_fin').eq('id', destino).single();
      if (p && !p.vigencia_fin && anio(a.vigencia_fin)) await db.from('pgirs_documentos').update({ vigencia_fin: anio(a.vigencia_fin) }).eq('id', destino);
      return;
    }
    await db.from('pgirs_documentos').update({
      estado: 'listo', error: null, titulo: txt(a.titulo, 300), territorio: txt(a.territorio, 120) || doc.territorio,
      fecha_adopcion: txt(a.fecha_adopcion, 60), acto_administrativo: txt(a.acto_administrativo, 200),
      vigencia_inicio: anio(a.vigencia_inicio), vigencia_fin: anio(a.vigencia_fin), resumen: txt(a.resumen, 4000),
    }).eq('id', docId);
    // Solo un PGIRS vigente por territorio
    await db.from('pgirs_documentos').update({ vigente: false }).eq('territorio', txt(a.territorio, 120) || doc.territorio).is('complementa_id', null).neq('id', docId);
  } catch (e) {
    console.error('analizar-pgirs', e instanceof Error ? e.message : e);
    await falla(e instanceof Error ? e.message : 'No se pudo analizar el PDF.');
  } finally {
    if (archivo) fetch(`${API}/v1beta/${archivo.name}`, { method: 'DELETE', headers: { 'x-goog-api-key': key } }).catch(() => {});
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder({ error: 'Método no permitido.' }, 405);
  const key = Deno.env.get('GEMINI_API_KEY');
  if (!key) return responder({ error: 'Falta configurar GEMINI_API_KEY en Supabase.' }, 500);

  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const comoUsuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: puede } = await comoUsuario.rpc('eco_puede_pgirs');
  if (puede !== true) return responder({ error: 'Solo el superadministrador, la alcaldía o la autoridad ambiental pueden cargar el PGIRS.' }, 403);

  let c: Record<string, unknown> = {};
  try { c = await req.json(); } catch { return responder({ error: 'Datos inválidos.' }, 400); }
  const id = Number(c.documento_id);
  const { data: doc } = await comoUsuario.from('pgirs_documentos').select('id, archivo_path').eq('id', id).maybeSingle();
  if (!doc?.archivo_path) return responder({ error: 'Primero sube el PDF.' }, 400);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  await db.from('pgirs_documentos').update({ estado: 'procesando', error: null }).eq('id', id);
  // @ts-ignore EdgeRuntime existe en Supabase
  EdgeRuntime.waitUntil(analizar(id, key));
  return responder({ ok: true, procesando: true });
});
