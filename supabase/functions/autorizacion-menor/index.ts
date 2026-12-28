// ==========================================
// Edge Function: autorizacion-menor
// Menores de 18: envía al correo del padre, madre o responsable un código de 6 dígitos
// y lo verifica. Al verificarlo, marca la autorización en usuarios_registrados
// (esas columnas solo las puede escribir el servidor).
// Acciones (POST, con la sesión del menor):
//   { accion: 'enviar', nombre, parentesco, correo }
//   { accion: 'verificar', codigo }
// Secretos necesarios: RESEND_API_KEY   (opcional: CORREO_REMITENTE)
// ==========================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const REMITENTE = Deno.env.get('CORREO_REMITENTE') ?? 'EcoSTAN <no-responder@territoriocivico.com>';
const MINUTOS_VIGENCIA = 15;
const MAX_ENVIOS_HORA = 5;
const MAX_INTENTOS = 5;
const PARENTESCOS: Record<string, string> = { madre: 'madre', padre: 'padre', tutor: 'tutor(a) legal', otro: 'responsable' };

const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const esc = (t: string) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const correoValido = (c: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c);

async function sha256(texto: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}
function codigoAleatorio(): string {
  const n = new Uint32Array(1);
  crypto.getRandomValues(n);
  return String(n[0] % 1_000_000).padStart(6, '0');
}

function htmlCorreo(codigo: string, menor: string, menorEmail: string, responsable: string) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta http-equiv="Content-Language" content="es"></head><body lang="es" style="margin:0;padding:0;background:#eef5f0;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef5f0;padding:24px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:16px;overflow:hidden;">
<tr><td style="background:#1b4332;padding:22px;text-align:center;color:#fff;font-size:22px;font-weight:bold;">♻️ EcoSTAN</td></tr>
<tr><td style="padding:26px;color:#333;font-size:15px;line-height:1.6;">
<h1 style="color:#1b4332;font-size:20px;margin:0 0 12px;">Hola, ${esc(responsable)}</h1>
<p style="margin:0 0 12px;"><b>${esc(menor)}</b> (${esc(menorEmail)}) se registró en <b>EcoSTAN</b>, una app de participación ciudadana y educación ambiental de Santander, e indicó que es menor de 18 años y que tú eres su responsable.</p>
<p style="margin:0 0 12px;">Si autorizas que use la app y que tratemos sus datos personales según nuestra Política de Tratamiento de Datos (Ley 1581 de 2012), entrégale este código para que lo escriba en la app:</p>
<div style="text-align:center;margin:18px 0;"><span style="display:inline-block;background:#e9f5ee;border:1px solid #b7dfc6;border-radius:12px;padding:14px 26px;font-size:30px;letter-spacing:8px;font-weight:bold;color:#1b4332;">${codigo}</span></div>
<p style="margin:0 0 12px;font-size:13px;color:#666;">El código vence en ${MINUTOS_VIGENCIA} minutos. Al entregarlo confirmas que eres su madre, padre, tutor(a) legal o responsable y que supervisarás su uso. Puedes revocar esta autorización cuando quieras escribiendo a contacto@territoriocivico.com o al WhatsApp 314 577 3872.</p>
<p style="margin:0;font-size:13px;color:#666;">Si no reconoces esta solicitud, ignora este correo: sin el código no se completa la autorización.</p>
</td></tr>
<tr><td style="background:#f6f8f7;padding:16px;color:#888;font-size:11px;text-align:center;">EcoSTAN · Territorio Cívico · Bucaramanga, Santander, Colombia<br>Este es un correo automático, no lo respondas directamente.</td></tr>
</table></td></tr></table></body></html>`;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder({ error: 'Método no permitido.' }, 405);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
  const { data: auth, error: errAuth } = await admin.auth.getUser(token);
  const usuario = auth?.user;
  if (errAuth || !usuario?.email) return responder({ error: 'Inicia sesión de nuevo.' }, 401);

  let cuerpo: Record<string, unknown> = {};
  try { cuerpo = await req.json(); } catch { /* cuerpo vacío */ }
  const accion = String(cuerpo.accion ?? '');

  if (accion === 'enviar') {
    const nombre = String(cuerpo.nombre ?? '').trim().slice(0, 120);
    const parentesco = String(cuerpo.parentesco ?? '');
    const correo = String(cuerpo.correo ?? '').trim().toLowerCase();
    if (nombre.length < 3) return responder({ error: 'Escribe el nombre completo del responsable.' }, 400);
    if (!PARENTESCOS[parentesco]) return responder({ error: 'Elige el parentesco del responsable.' }, 400);
    if (!correoValido(correo)) return responder({ error: 'Escribe un correo válido del responsable.' }, 400);
    if (correo === usuario.email.toLowerCase()) return responder({ error: 'El correo del responsable debe ser distinto al tuyo.' }, 400);

    const haceUnaHora = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await admin.from('autorizaciones_menores').select('id', { count: 'exact', head: true })
      .eq('menor_id', usuario.id).gte('created_at', haceUnaHora);
    if ((count ?? 0) >= MAX_ENVIOS_HORA) return responder({ error: 'Pediste muchos códigos seguidos. Espera una hora e inténtalo de nuevo.' }, 429);

    const apiKey = Deno.env.get('RESEND_API_KEY');
    if (!apiKey) return responder({ error: 'El envío de correos no está configurado todavía.' }, 500);

    const codigo = codigoAleatorio();
    const { data: fila, error: errIns } = await admin.from('autorizaciones_menores').insert({
      menor_id: usuario.id, menor_email: usuario.email, nombre_responsable: nombre, parentesco,
      correo_responsable: correo, codigo_hash: await sha256(`${usuario.id}:${codigo}`),
      expira: new Date(Date.now() + MINUTOS_VIGENCIA * 60_000).toISOString(),
    }).select('id').single();
    if (errIns || !fila) return responder({ error: 'No se pudo generar el código.' }, 500);

    const menor = String(usuario.user_metadata?.nombre ?? '').trim() || usuario.email;
    const envio = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: REMITENTE, to: [correo],
        subject: `Código para autorizar a ${menor} en EcoSTAN`,
        html: htmlCorreo(codigo, menor, usuario.email, nombre),
      }),
    });
    if (!envio.ok) {
      console.error('Resend', envio.status, await envio.text().catch(() => ''));
      await admin.from('autorizaciones_menores').delete().eq('id', fila.id);
      return responder({ error: 'No se pudo enviar el correo. Revisa la dirección e inténtalo de nuevo.' }, 502);
    }
    return responder({ ok: true, minutos: MINUTOS_VIGENCIA });
  }

  if (accion === 'verificar') {
    const codigo = String(cuerpo.codigo ?? '').replace(/\D/g, '');
    if (codigo.length !== 6) return responder({ error: 'El código tiene 6 números.' }, 400);
    const { data: fila } = await admin.from('autorizaciones_menores').select('*')
      .eq('menor_id', usuario.id).is('verificado_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (!fila) return responder({ error: 'Primero pide el código al correo del responsable.' }, 400);
    if (new Date(fila.expira).getTime() < Date.now()) return responder({ error: 'El código venció. Pide uno nuevo.' }, 400);
    if (fila.intentos >= MAX_INTENTOS) return responder({ error: 'Demasiados intentos. Pide un código nuevo.' }, 429);

    if (await sha256(`${usuario.id}:${codigo}`) !== fila.codigo_hash) {
      await admin.from('autorizaciones_menores').update({ intentos: fila.intentos + 1 }).eq('id', fila.id);
      return responder({ error: `Código incorrecto. Te quedan ${MAX_INTENTOS - fila.intentos - 1} intentos.` }, 400);
    }

    const ahora = new Date().toISOString();
    await admin.from('autorizaciones_menores').update({ verificado_at: ahora }).eq('id', fila.id);
    const { error: errPerfil } = await admin.from('usuarios_registrados').upsert({
      id: usuario.id, email: usuario.email,
      nombre_responsable: fila.nombre_responsable, parentesco_responsable: fila.parentesco,
      correo_responsable: fila.correo_responsable, autorizacion_responsable_at: ahora,
    }, { onConflict: 'id' });
    if (errPerfil) return responder({ error: 'Código correcto, pero no se pudo guardar. Inténtalo de nuevo.' }, 500);
    return responder({ ok: true, autorizado_at: ahora, nombre_responsable: fila.nombre_responsable, correo_responsable: fila.correo_responsable });
  }

  return responder({ error: 'Acción no válida.' }, 400);
});
