// ==========================================
// Edge Function: equipo-organizacion
// Crea y administra los usuarios del panel de una organización (alcaldía, empresa de aseo,
// asociación de recicladores…) según el catálogo de roles `roles_organizacion`.
// Puede usarla el superadministrador (cualquier organización) o el "Gerente / Administrador"
// de la organización (rol_org = admin_org), solo para su propia organización y sin crear otro administrador.
// Acciones (POST, con sesión del panel):
//   { accion: 'crear', organizacion_id, rol, nombre, email, cargo? } -> invita por correo (crea su contraseña)
//   { accion: 'actualizar', id, rol?, activo?, cargo?, nombre? }
//   { accion: 'reenviar', id }                                       -> reenvía el correo para crear/cambiar la contraseña
// ==========================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const REDIRECCION = 'https://ecostan.territoriocivico.com/auth-callback.html?panel=1';
const SUPERADMIN_EMAILS = ['superadmin@territoriocivico.com'];
const DEP: Record<string, string> = { aseo: 'aseo', reciclaje: 'recicladores', alcaldia: 'alcaldia', ambiental: 'alcaldia' };
const grupoDe = (tipo: string) =>
  ['empresa_aseo_publica', 'empresa_aseo_privada'].includes(tipo) ? 'aseo'
    : ['eca_publica', 'eca_privada', 'asociacion_recicladores'].includes(tipo) ? 'reciclaje'
    : tipo === 'alcaldia' ? 'alcaldia' : 'ambiental';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder({ error: 'Método no permitido.' }, 405);
  const URL = Deno.env.get('SUPABASE_URL')!;
  const admin = createClient(URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  // Quién llama
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: quien } = await admin.auth.getUser(token);
  const email = (quien?.user?.email || '').toLowerCase();
  if (!email) return responder({ error: 'Inicia sesión en el panel.' }, 401);
  const comoUsuario = createClient(URL, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: esSuper } = await comoUsuario.rpc('eco_es_superadmin');
  const superadmin = esSuper === true || SUPERADMIN_EMAILS.includes(email);
  const { data: yo } = await admin.from('usuarios_panel').select('id, organizacion_id, rol_org, activo').ilike('email', email).maybeSingle();
  if (!superadmin && !(yo && yo.activo !== false && yo.rol_org === 'admin_org' && yo.organizacion_id))
    return responder({ error: 'Solo el superadministrador o el administrador de la organización pueden gestionar el equipo.' }, 403);

  let c: Record<string, unknown> = {};
  try { c = await req.json(); } catch { return responder({ error: 'Datos inválidos.' }, 400); }
  const accion = String(c.accion || '');

  async function orgYRol(orgId: string, rol: string) {
    const { data: org } = await admin.from('organizaciones').select('id, nombre, tipo, activo').eq('id', orgId).maybeSingle();
    if (!org) return { error: 'La organización no existe.' };
    if (!superadmin && org.id !== yo!.organizacion_id) return { error: 'Solo puedes gestionar el equipo de tu organización.' };
    const grupo = grupoDe(org.tipo);
    const { data: r } = await admin.from('roles_organizacion').select('*').eq('grupo', grupo).eq('rol', rol).maybeSingle();
    if (!r) return { error: 'Ese rol no existe para este tipo de organización.' };
    if (!superadmin && r.rol === 'admin_org') return { error: 'Solo el superadministrador puede crear otro administrador de la organización.' };
    return { org, rol: r, grupo };
  }

  if (accion === 'crear') {
    const nombre = String(c.nombre || '').trim().slice(0, 120);
    const correo = String(c.email || '').trim().toLowerCase();
    const cargo = String(c.cargo || '').trim().slice(0, 80) || null;
    if (nombre.length < 3) return responder({ error: 'Escribe el nombre de la persona.' }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) return responder({ error: 'El correo no es válido.' }, 400);
    const x = await orgYRol(String(c.organizacion_id || ''), String(c.rol || ''));
    if ('error' in x) return responder({ error: x.error }, 400);
    const { data: ya } = await admin.from('usuarios_panel').select('id, organizacion_id').ilike('email', correo).maybeSingle();
    if (ya) return responder({ error: 'Ese correo ya es usuario del panel' + (ya.organizacion_id === x.org.id ? ' en esta organización.' : ' (en otra organización o del equipo interno).') }, 409);

    // Invitación: le llega un correo para crear su contraseña
    let userId: string | null = null, invitado = true;
    const inv = await admin.auth.admin.inviteUserByEmail(correo, { redirectTo: REDIRECCION, data: { nombre } });
    if (inv.error) {
      if (!/already|registered|exists/i.test(inv.error.message)) return responder({ error: 'No se pudo enviar la invitación: ' + inv.error.message }, 400);
      // La cuenta ya existe (p. ej. usa la app ciudadana): se le da acceso al panel con su misma clave
      invitado = false;
      for (let page = 1; page <= 20 && !userId; page++) {
        const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
        const u = data?.users?.find((z) => (z.email || '').toLowerCase() === correo);
        if (u) userId = u.id;
        if (!data?.users?.length || data.users.length < 200) break;
      }
    } else userId = inv.data.user?.id ?? null;
    if (!userId) return responder({ error: 'No se encontró la cuenta de ese correo.' }, 400);

    const dependencia = DEP[x.grupo];
    const pr = await admin.from('profiles').upsert([{ id: userId, email: correo, rol: 'admin', dependencia }]);
    if (pr.error) return responder({ error: 'No se pudo registrar el perfil: ' + pr.error.message }, 400);
    const { data: muns } = await admin.from('organizacion_municipios').select('municipio').eq('organizacion_id', x.org.id);
    const fila = {
      nombre, email: correo, dependencia, activo: true, user_id: userId, organizacion_id: x.org.id,
      rol_org: x.rol.rol, cargo: cargo || x.rol.nombre, modulos: x.rol.modulos, vistas_analitica: x.rol.vistas,
      municipios: (muns || []).map((m) => m.municipio), creado_por: email,
    };
    const ins = await admin.from('usuarios_panel').insert([fila]).select('id').single();
    if (ins.error) return responder({ error: 'No se pudo crear el usuario: ' + ins.error.message }, 400);
    return responder({ ok: true, id: ins.data.id, invitado, mensaje: invitado
      ? `Se envió a ${correo} un correo para crear su contraseña.`
      : `${correo} ya tenía cuenta: puede entrar al panel con su misma contraseña.` });
  }

  // Acciones sobre un usuario existente
  const { data: u } = await admin.from('usuarios_panel').select('*').eq('id', String(c.id || '')).maybeSingle();
  if (!u) return responder({ error: 'El usuario no existe.' }, 404);
  if (!u.organizacion_id || (u.dependencia || '').toLowerCase() === 'superadmin') return responder({ error: 'Ese usuario es del equipo interno; adminístralo en "Usuarios del panel".' }, 400);
  if (!superadmin && u.organizacion_id !== yo!.organizacion_id) return responder({ error: 'Solo puedes gestionar el equipo de tu organización.' }, 403);
  if (!superadmin && u.id === yo!.id) return responder({ error: 'No puedes cambiar tu propio rol ni desactivarte.' }, 400);
  if (!superadmin && u.rol_org === 'admin_org') return responder({ error: 'Solo el superadministrador puede cambiar a un administrador de la organización.' }, 403);

  if (accion === 'actualizar') {
    const cambio: Record<string, unknown> = {};
    if (typeof c.activo === 'boolean') cambio.activo = c.activo;
    if (c.cargo !== undefined) cambio.cargo = String(c.cargo || '').trim().slice(0, 80) || null;
    if (c.nombre !== undefined && String(c.nombre).trim().length >= 3) cambio.nombre = String(c.nombre).trim().slice(0, 120);
    if (c.rol && c.rol !== u.rol_org) {
      const x = await orgYRol(u.organizacion_id, String(c.rol));
      if ('error' in x) return responder({ error: x.error }, 400);
      Object.assign(cambio, { rol_org: x.rol.rol, modulos: x.rol.modulos, vistas_analitica: x.rol.vistas });
    }
    if (!Object.keys(cambio).length) return responder({ ok: true });
    const up = await admin.from('usuarios_panel').update(cambio).eq('id', u.id);
    if (up.error) return responder({ error: up.error.message }, 400);
    return responder({ ok: true });
  }

  if (accion === 'reenviar') {
    const anon = createClient(URL, Deno.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false } });
    const { error } = await anon.auth.resetPasswordForEmail(u.email, { redirectTo: REDIRECCION });
    if (error) return responder({ error: 'No se pudo enviar el correo: ' + error.message }, 400);
    return responder({ ok: true, mensaje: `Se envió a ${u.email} un correo para crear o cambiar su contraseña.` });
  }

  return responder({ error: 'Acción no válida.' }, 400);
});
