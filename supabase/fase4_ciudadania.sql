-- =========================================================
-- CIUDADANÍA ACTIVA · FASE 4-5: PANEL, RADICADOS, RESPUESTAS,
-- DOCUMENTOS MUNICIPALES, ALERTAS Y AVISOS AL CIUDADANO
-- =========================================================

-- ---------- 0. Quién es "equipo" (puede gestionar propuestas)
-- Equipo EcoSTAN + superadmin del panel + dependencias a las que el superadmin
-- les habilite la bandeja "propuestas_ciudadania" en Dependencias y casos.
create or replace function public.es_equipo()
returns boolean language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from public.equipo_ecostan where user_id = auth.uid())
      or exists (select 1 from public.profiles
                 where id = auth.uid() and lower(coalesce(rol, '')) = 'superadmin')
      or lower(coalesce(auth.jwt() ->> 'email', '')) = 'superadmin@territoriocivico.com'
      or exists (
           select 1
           from public.usuarios_panel up
           left join public.config_dependencias cd on lower(cd.dependencia) = lower(up.dependencia)
           where lower(up.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
             and coalesce(up.activo, true)
             and (lower(up.dependencia) = 'superadmin'
                  or 'propuestas_ciudadania' = any (coalesce(cd.bandejas, '{}'::text[]))));
$$;

-- ---------- 1. Días hábiles de Colombia (festivos calculados, Ley Emiliani)
create table if not exists public.festivos_extra (
  fecha date primary key,
  motivo text
);
alter table public.festivos_extra enable row level security;
drop policy if exists "festivos lectura" on public.festivos_extra;
create policy "festivos lectura" on public.festivos_extra for select using (true);
drop policy if exists "equipo gestiona festivos" on public.festivos_extra;
create policy "equipo gestiona festivos" on public.festivos_extra
  for all using (public.es_equipo()) with check (public.es_equipo());

create or replace function public.lunes_siguiente(d date)
returns date language sql immutable as $$
  select d + ((8 - extract(isodow from d)::int) % 7);
$$;

create or replace function public.festivos_colombia(p_anio int)
returns setof date language plpgsql immutable as $$
declare
  a int; b int; c int; d int; e int; f int; g int; h int; i int; k int; l int; m int;
  pascua date;
begin
  -- Domingo de Pascua (algoritmo de Meeus/Butcher)
  a := p_anio % 19; b := p_anio / 100; c := p_anio % 100; d := b / 4; e := b % 4;
  f := (b + 8) / 25; g := (b - f + 1) / 3; h := (19 * a + b - d - g + 15) % 30;
  i := c / 4; k := c % 4; l := (32 + 2 * e + 2 * i - h - k) % 7; m := (a + 11 * h + 22 * l) / 451;
  pascua := make_date(p_anio, (h + l - 7 * m + 114) / 31, ((h + l - 7 * m + 114) % 31) + 1);

  -- Fijos
  return next make_date(p_anio, 1, 1);
  return next make_date(p_anio, 5, 1);
  return next make_date(p_anio, 7, 20);
  return next make_date(p_anio, 8, 7);
  return next make_date(p_anio, 12, 8);
  return next make_date(p_anio, 12, 25);
  -- Semana Santa
  return next pascua - 3;
  return next pascua - 2;
  -- Trasladables al lunes
  return next lunes_siguiente(make_date(p_anio, 1, 6));
  return next lunes_siguiente(make_date(p_anio, 3, 19));
  return next lunes_siguiente(make_date(p_anio, 6, 29));
  return next lunes_siguiente(make_date(p_anio, 8, 15));
  return next lunes_siguiente(make_date(p_anio, 10, 12));
  return next lunes_siguiente(make_date(p_anio, 11, 1));
  return next lunes_siguiente(make_date(p_anio, 11, 11));
  return next lunes_siguiente(pascua + 39);   -- Ascensión
  return next lunes_siguiente(pascua + 60);   -- Corpus Christi
  return next lunes_siguiente(pascua + 68);   -- Sagrado Corazón
end $$;

create or replace function public.es_dia_habil(d date)
returns boolean language sql stable
set search_path = public
as $$
  select extract(isodow from d) < 6
     and d not in (select public.festivos_colombia(extract(year from d)::int))
     and not exists (select 1 from public.festivos_extra fe where fe.fecha = d);
$$;

-- El plazo se cuenta desde el día siguiente a la radicación
create or replace function public.sumar_dias_habiles(p_desde date, p_dias int)
returns date language plpgsql stable
set search_path = public
as $$
declare d date := p_desde; n int := 0;
begin
  while n < p_dias loop
    d := d + 1;
    if public.es_dia_habil(d) then n := n + 1; end if;
  end loop;
  return d;
end $$;

-- Días hábiles que faltan hasta p_hasta (negativo si ya pasó)
create or replace function public.dias_habiles_restantes(p_hasta date)
returns int language sql stable
set search_path = public
as $$
  with hoy as (select (now() at time zone 'America/Bogota')::date as d)
  select case
    when p_hasta >= (select d from hoy) then
      (select count(*)::int from generate_series((select d from hoy) + 1, p_hasta, interval '1 day') g
        where public.es_dia_habil(g::date))
    else
      -(select count(*)::int from generate_series(p_hasta + 1, (select d from hoy), interval '1 day') g
        where public.es_dia_habil(g::date))
  end;
$$;

-- ---------- 2. Radicados
create table if not exists public.radicados (
  id bigserial primary key,
  numero_radicado text not null,
  municipio_id bigint references public.territorios_municipios(id),
  entidad text not null,
  dependencia text,
  canal text,
  fecha_radicacion date not null,
  tipo_peticion text not null default 'general'
    check (tipo_peticion in ('general','documentos','consulta')),
  dias_plazo int not null,
  fecha_vencimiento date not null,
  estado text not null default 'en_tramite'
    check (estado in ('en_tramite','respondido','trasladado','cerrado')),
  notas text,
  creado_por uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_radicados_estado on public.radicados(estado, fecha_vencimiento);

create table if not exists public.radicado_propuestas (
  radicado_id bigint not null references public.radicados(id) on delete cascade,
  propuesta_id uuid not null references public.propuestas(id) on delete cascade,
  primary key (radicado_id, propuesta_id)
);
create index if not exists idx_radprop_propuesta on public.radicado_propuestas(propuesta_id);

drop trigger if exists trg_radicados_updated on public.radicados;
create trigger trg_radicados_updated before update on public.radicados
for each row execute function public.tg_set_updated_at();

-- ---------- 3. Respuestas de la entidad
create table if not exists public.respuestas_radicado (
  id bigserial primary key,
  radicado_id bigint not null references public.radicados(id) on delete cascade,
  fecha_respuesta date not null,
  tipo text not null check (tipo in ('aprobada','programada','trasladada','negada','incompleta')),
  resumen_ciudadano text not null,
  documento_url text,
  entidad_traslado text,
  compromiso_fecha date,
  compromiso_descripcion text,
  compromiso_estado text check (compromiso_estado in ('pendiente','cumplido','incumplido')),
  publicada boolean not null default false,
  publicada_at timestamptz,
  creado_por uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists idx_respuestas_radicado on public.respuestas_radicado(radicado_id);

-- ---------- 4. Documentos y fuentes municipales (con fecha de revisión)
create table if not exists public.fuentes_municipales (
  id bigserial primary key,
  municipio_id bigint references public.territorios_municipios(id),
  nombre text not null,
  tipo text not null default 'otro'
    check (tipo in ('plan_desarrollo','presupuesto','ejecucion_presupuestal','contratos','pot','informe_gestion','otro')),
  url text,
  frecuencia_dias int not null default 90 check (frecuencia_dias > 0),
  ultima_actualizacion date,
  proxima_revision date generated always as (ultima_actualizacion + frecuencia_dias) stored,
  responsable text,
  notas text,
  activo boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------- 5. Avisos personales al ciudadano (campana de la app)
create table if not exists public.notificaciones_usuario (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  titulo text not null,
  mensaje text not null,
  propuesta_id uuid references public.propuestas(id) on delete cascade,
  leida boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_notif_usuario on public.notificaciones_usuario(user_id, created_at desc);

-- ---------- 6. Seguridad
alter table public.radicados             enable row level security;
alter table public.radicado_propuestas   enable row level security;
alter table public.respuestas_radicado   enable row level security;
alter table public.fuentes_municipales   enable row level security;
alter table public.notificaciones_usuario enable row level security;

drop policy if exists "equipo radicados" on public.radicados;
create policy "equipo radicados" on public.radicados for all using (public.es_equipo()) with check (public.es_equipo());
drop policy if exists "equipo radicado_propuestas" on public.radicado_propuestas;
create policy "equipo radicado_propuestas" on public.radicado_propuestas for all using (public.es_equipo()) with check (public.es_equipo());
drop policy if exists "equipo respuestas" on public.respuestas_radicado;
create policy "equipo respuestas" on public.respuestas_radicado for all using (public.es_equipo()) with check (public.es_equipo());
drop policy if exists "equipo fuentes" on public.fuentes_municipales;
create policy "equipo fuentes" on public.fuentes_municipales for all using (public.es_equipo()) with check (public.es_equipo());

drop policy if exists "ciudadano ve sus avisos" on public.notificaciones_usuario;
create policy "ciudadano ve sus avisos" on public.notificaciones_usuario for select using (user_id = auth.uid());
drop policy if exists "ciudadano marca leidos" on public.notificaciones_usuario;
create policy "ciudadano marca leidos" on public.notificaciones_usuario for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Avisos en tiempo real
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notificaciones_usuario') then
    alter publication supabase_realtime add table public.notificaciones_usuario;
  end if;
end $$;

-- ---------- 7. Acciones del panel (todas verifican que sea equipo)
create or replace function public.exigir_equipo()
returns void language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.es_equipo() then raise exception 'SIN_PERMISO: tu usuario no puede gestionar propuestas'; end if;
end $$;

create or replace function public.avisar_ciudadanos(p_propuestas uuid[], p_titulo text, p_mensaje text)
returns void language sql security definer
set search_path = public
as $$
  insert into public.notificaciones_usuario (user_id, titulo, mensaje, propuesta_id)
  select p.ciudadano_id, p_titulo, p_mensaje, p.id
  from public.propuestas p
  where p.id = any (p_propuestas) and p.ciudadano_id is not null;
$$;

-- Cambiar estado (en revisión, descartada, cerrada) con nota para el historial
create or replace function public.admin_cambiar_estado_propuesta(p_id uuid, p_estado text, p_nota text default null)
returns void language plpgsql security definer
set search_path = public
as $$
begin
  perform public.exigir_equipo();
  if p_estado not in ('recibida','en_revision','descartada','cerrada') then
    raise exception 'ESTADO_INVALIDO: usa radicar o registrar respuesta para los demás estados';
  end if;
  if p_estado = 'descartada' and coalesce(trim(p_nota), '') = '' then
    raise exception 'FALTA_MOTIVO: indica por qué se descarta, el ciudadano lo verá';
  end if;

  update public.propuestas set estado = p_estado where id = p_id;
  if not found then raise exception 'NO_EXISTE: propuesta no encontrada'; end if;

  update public.propuesta_historial set nota = p_nota
  where id = (select max(id) from public.propuesta_historial where propuesta_id = p_id);

  if p_estado = 'en_revision' then
    perform public.avisar_ciudadanos(array[p_id], 'Tu propuesta está en revisión',
      'El equipo de EcoSTAN está revisando tu propuesta para radicarla ante la entidad responsable.');
  elsif p_estado = 'descartada' then
    perform public.avisar_ciudadanos(array[p_id], 'Tu propuesta no pudo ser radicada', p_nota);
  end if;
end $$;

-- Radicar una o varias propuestas (agrupadas) ante una entidad
create or replace function public.admin_radicar(
  p_propuestas uuid[], p_numero text, p_entidad text, p_fecha date,
  p_tipo text default 'general', p_dependencia text default null,
  p_canal text default null, p_notas text default null)
returns bigint language plpgsql security definer
set search_path = public
as $$
declare
  v_id bigint; v_dias int; v_venc date; v_mun bigint; v_n int;
begin
  perform public.exigir_equipo();
  if coalesce(array_length(p_propuestas, 1), 0) = 0 then raise exception 'SIN_PROPUESTAS: selecciona al menos una'; end if;
  if coalesce(trim(p_numero), '') = '' or coalesce(trim(p_entidad), '') = '' then
    raise exception 'DATOS_INCOMPLETOS: número de radicado y entidad son obligatorios';
  end if;

  select count(*), min(municipio_id) into v_n, v_mun from public.propuestas
  where id = any (p_propuestas) and estado in ('recibida','en_revision');
  if v_n <> array_length(p_propuestas, 1) then
    raise exception 'ESTADO_INVALIDO: solo se pueden radicar propuestas recibidas o en revisión';
  end if;

  v_dias := case p_tipo when 'documentos' then 10 when 'consulta' then 30 else 15 end;
  v_venc := public.sumar_dias_habiles(p_fecha, v_dias);

  insert into public.radicados (numero_radicado, municipio_id, entidad, dependencia, canal,
                                fecha_radicacion, tipo_peticion, dias_plazo, fecha_vencimiento, notas)
  values (trim(p_numero), v_mun, trim(p_entidad), p_dependencia, p_canal,
          p_fecha, coalesce(p_tipo, 'general'), v_dias, v_venc, p_notas)
  returning id into v_id;

  insert into public.radicado_propuestas (radicado_id, propuesta_id)
  select v_id, unnest(p_propuestas);

  update public.propuestas set estado = 'radicada' where id = any (p_propuestas);

  perform public.avisar_ciudadanos(p_propuestas, 'Tu propuesta fue radicada',
    format('Radicado N.º %s ante %s el %s. La entidad tiene plazo para responder hasta el %s.',
           trim(p_numero), trim(p_entidad), to_char(p_fecha, 'DD/MM/YYYY'), to_char(v_venc, 'DD/MM/YYYY')));
  return v_id;
end $$;

-- Publicar una respuesta al ciudadano
create or replace function public.admin_publicar_respuesta(p_respuesta bigint)
returns void language plpgsql security definer
set search_path = public
as $$
declare r record; v_props uuid[];
begin
  perform public.exigir_equipo();
  update public.respuestas_radicado set publicada = true, publicada_at = now()
  where id = p_respuesta and not publicada
  returning * into r;
  if not found then return; end if;

  select array_agg(propuesta_id) into v_props from public.radicado_propuestas where radicado_id = r.radicado_id;
  perform public.avisar_ciudadanos(v_props, 'La entidad respondió tu propuesta',
    left(r.resumen_ciudadano, 280) ||
    case when r.compromiso_fecha is not null
         then format(' Compromiso para el %s.', to_char(r.compromiso_fecha, 'DD/MM/YYYY')) else '' end);
end $$;

-- Registrar la respuesta de la entidad (puede publicarse de una vez o después de revisarla)
create or replace function public.admin_registrar_respuesta(
  p_radicado bigint, p_fecha date, p_tipo text, p_resumen text,
  p_url text default null, p_entidad_traslado text default null,
  p_compromiso_fecha date default null, p_compromiso text default null,
  p_publicar boolean default false)
returns bigint language plpgsql security definer
set search_path = public
as $$
declare v_id bigint;
begin
  perform public.exigir_equipo();
  if coalesce(trim(p_resumen), '') = '' then raise exception 'FALTA_RESUMEN: escribe el resumen para el ciudadano'; end if;
  if not exists (select 1 from public.radicados where id = p_radicado) then raise exception 'NO_EXISTE: radicado no encontrado'; end if;

  insert into public.respuestas_radicado (radicado_id, fecha_respuesta, tipo, resumen_ciudadano, documento_url,
                                          entidad_traslado, compromiso_fecha, compromiso_descripcion, compromiso_estado)
  values (p_radicado, p_fecha, p_tipo, trim(p_resumen), nullif(trim(p_url), ''), p_entidad_traslado,
          p_compromiso_fecha, p_compromiso, case when p_compromiso_fecha is not null then 'pendiente' end)
  returning id into v_id;

  update public.radicados set estado = case when p_tipo = 'trasladada' then 'trasladado' else 'respondido' end
  where id = p_radicado;

  update public.propuestas set estado = 'respondida'
  where id in (select propuesta_id from public.radicado_propuestas where radicado_id = p_radicado);

  if p_publicar then perform public.admin_publicar_respuesta(v_id); end if;
  return v_id;
end $$;

-- Marcar un compromiso como cumplido o incumplido
create or replace function public.admin_compromiso(p_respuesta bigint, p_estado text)
returns void language plpgsql security definer
set search_path = public
as $$
declare r record; v_props uuid[];
begin
  perform public.exigir_equipo();
  if p_estado not in ('cumplido','incumplido','pendiente') then raise exception 'ESTADO_INVALIDO'; end if;
  update public.respuestas_radicado set compromiso_estado = p_estado where id = p_respuesta returning * into r;
  if not found then raise exception 'NO_EXISTE: respuesta no encontrada'; end if;

  select array_agg(propuesta_id) into v_props from public.radicado_propuestas where radicado_id = r.radicado_id;
  if p_estado = 'cumplido' then
    update public.propuestas set estado = 'cerrada' where id = any (v_props);
    update public.radicados set estado = 'cerrado' where id = r.radicado_id;
    perform public.avisar_ciudadanos(v_props, '¡Compromiso cumplido!',
      coalesce(r.compromiso_descripcion, 'La entidad cumplió lo que respondió a tu propuesta.'));
  elsif p_estado = 'incumplido' then
    perform public.avisar_ciudadanos(v_props, 'Seguimos atentos a tu propuesta',
      'La fecha del compromiso pasó sin que se cumpliera. El equipo de EcoSTAN hará seguimiento ante la entidad.');
  end if;
end $$;

-- Marcar un documento municipal como actualizado
create or replace function public.admin_fuente_actualizada(p_id bigint, p_fecha date default null)
returns void language plpgsql security definer
set search_path = public
as $$
begin
  perform public.exigir_equipo();
  update public.fuentes_municipales
  set ultima_actualizacion = coalesce(p_fecha, (now() at time zone 'America/Bogota')::date)
  where id = p_id;
end $$;

-- ---------- 8. Alertas del panel
create or replace function public.admin_alertas()
returns table (nivel text, tipo text, titulo text, detalle text, referencia text, fecha date)
language plpgsql stable security definer
set search_path = public
as $$
declare hoy date := (now() at time zone 'America/Bogota')::date;
begin
  perform public.exigir_equipo();

  -- Propuestas sin revisar hace más de 2 días hábiles
  return query
  select 'media'::text, 'propuesta'::text,
         'Propuesta sin revisar'::text,
         format('%s · %s · recibida el %s', coalesce(m.nombre, ''), coalesce(c.nombre, p.categoria_ciudadano),
                to_char(p.created_at at time zone 'America/Bogota', 'DD/MM/YYYY')),
         p.id::text, (p.created_at at time zone 'America/Bogota')::date
  from propuestas p
  left join territorios_municipios m on m.id = p.municipio_id
  left join categorias c on c.id = coalesce(p.categoria_ia, p.categoria_ciudadano)
  where p.estado = 'recibida'
    and public.dias_habiles_restantes((p.created_at at time zone 'America/Bogota')::date) <= -2;

  -- Radicados vencidos o por vencer (3 días hábiles o menos)
  return query
  select case when dias < 0 then 'alta' when dias <= 1 then 'alta' else 'media' end,
         'radicado'::text,
         case when dias < 0 then 'Radicado vencido sin respuesta'
              when dias = 0 then 'Radicado vence hoy'
              else format('Radicado vence en %s día(s) hábil(es)', dias) end,
         format('N.º %s · %s · vence el %s', r.numero_radicado, r.entidad, to_char(r.fecha_vencimiento, 'DD/MM/YYYY')),
         r.id::text, r.fecha_vencimiento
  from (select r0.*, public.dias_habiles_restantes(r0.fecha_vencimiento) as dias
        from radicados r0 where r0.estado = 'en_tramite') r
  where r.dias <= 3;

  -- Respuestas registradas que aún no se publican al ciudadano
  return query
  select 'media'::text, 'respuesta'::text, 'Respuesta pendiente de publicar'::text,
         format('Radicado N.º %s · registrada el %s', r.numero_radicado, to_char(rr.created_at at time zone 'America/Bogota', 'DD/MM/YYYY')),
         rr.id::text, rr.fecha_respuesta
  from respuestas_radicado rr join radicados r on r.id = rr.radicado_id
  where not rr.publicada;

  -- Compromisos cuya fecha ya llegó
  return query
  select case when rr.compromiso_fecha < hoy - 7 then 'alta' else 'media' end,
         'compromiso'::text, 'Verificar compromiso de la entidad'::text,
         format('Radicado N.º %s · compromiso para el %s: %s', r.numero_radicado,
                to_char(rr.compromiso_fecha, 'DD/MM/YYYY'), coalesce(rr.compromiso_descripcion, '')),
         rr.id::text, rr.compromiso_fecha
  from respuestas_radicado rr join radicados r on r.id = rr.radicado_id
  where rr.compromiso_estado = 'pendiente' and rr.compromiso_fecha <= hoy;

  -- Documentos municipales por actualizar (vencidos o en los próximos 7 días)
  return query
  select case when f.ultima_actualizacion is null or f.proxima_revision < hoy then 'alta' else 'baja' end,
         'documento'::text,
         case when f.ultima_actualizacion is null then 'Documento sin cargar'
              when f.proxima_revision < hoy then 'Documento desactualizado'
              else 'Documento por actualizar pronto' end,
         format('%s · %s%s', coalesce(m.nombre, 'General'), f.nombre,
                case when f.proxima_revision is not null then ' · revisar el ' || to_char(f.proxima_revision, 'DD/MM/YYYY') else '' end),
         f.id::text, coalesce(f.proxima_revision, hoy)
  from fuentes_municipales f left join territorios_municipios m on m.id = f.municipio_id
  where f.activo and (f.ultima_actualizacion is null or f.proxima_revision <= hoy + 7);
end $$;

-- ---------- 9. "Mis propuestas" para la app del ciudadano
create or replace function public.mis_propuestas()
returns table (
  id uuid, created_at timestamptz, estado text, categoria text, icono text,
  municipio text, barrio text, resumen text,
  numero_radicado text, entidad text, fecha_radicacion date, fecha_vencimiento date,
  respuesta_tipo text, respuesta_resumen text, respuesta_url text, respuesta_fecha date,
  compromiso_fecha date, compromiso_descripcion text, compromiso_estado text)
language sql stable security definer
set search_path = public
as $$
  select p.id, p.created_at, p.estado, c.nombre, c.icono, m.nombre, b.barrio,
         coalesce(p.resumen_ia ->> 'resumen_objetivo', p.texto_ciudadano),
         r.numero_radicado, r.entidad, r.fecha_radicacion, r.fecha_vencimiento,
         rr.tipo, rr.resumen_ciudadano, rr.documento_url, rr.fecha_respuesta,
         rr.compromiso_fecha, rr.compromiso_descripcion, rr.compromiso_estado
  from propuestas p
  left join categorias c on c.id = p.categoria_ciudadano
  left join territorios_municipios m on m.id = p.municipio_id
  left join barrios_geo b on b.id = p.barrio_id
  left join lateral (
    select r0.* from radicado_propuestas rp join radicados r0 on r0.id = rp.radicado_id
    where rp.propuesta_id = p.id order by r0.created_at desc limit 1) r on true
  left join lateral (
    select rr0.* from respuestas_radicado rr0
    where rr0.radicado_id = r.id and rr0.publicada order by rr0.created_at desc limit 1) rr on true
  where p.ciudadano_id = auth.uid()
  order by p.created_at desc
  limit 50;
$$;

-- ---------- 10. Permisos de ejecución
revoke execute on function public.avisar_ciudadanos(uuid[], text, text) from public, anon, authenticated;
revoke execute on function public.admin_cambiar_estado_propuesta(uuid, text, text) from public, anon;
revoke execute on function public.admin_radicar(uuid[], text, text, date, text, text, text, text) from public, anon;
revoke execute on function public.admin_publicar_respuesta(bigint) from public, anon;
revoke execute on function public.admin_registrar_respuesta(bigint, date, text, text, text, text, date, text, boolean) from public, anon;
revoke execute on function public.admin_compromiso(bigint, text) from public, anon;
revoke execute on function public.admin_fuente_actualizada(bigint, date) from public, anon;
revoke execute on function public.admin_alertas() from public, anon;
revoke execute on function public.mis_propuestas() from public, anon;
grant execute on function public.admin_cambiar_estado_propuesta(uuid, text, text) to authenticated;
grant execute on function public.admin_radicar(uuid[], text, text, date, text, text, text, text) to authenticated;
grant execute on function public.admin_publicar_respuesta(bigint) to authenticated;
grant execute on function public.admin_registrar_respuesta(bigint, date, text, text, text, text, date, text, boolean) to authenticated;
grant execute on function public.admin_compromiso(bigint, text) to authenticated;
grant execute on function public.admin_fuente_actualizada(bigint, date) to authenticated;
grant execute on function public.admin_alertas() to authenticated;
grant execute on function public.mis_propuestas() to authenticated;

-- ---------- 11. Vistas para el panel (respetan los permisos de quien consulta)
create or replace view public.radicados_panel with (security_invoker = true) as
select r.*,
       m.nombre as municipio,
       public.dias_habiles_restantes(r.fecha_vencimiento) as dias_restantes,
       (select count(*) from public.radicado_propuestas rp where rp.radicado_id = r.id)::int as n_propuestas
from public.radicados r
left join public.territorios_municipios m on m.id = r.municipio_id;

create or replace view public.respuestas_panel with (security_invoker = true) as
select rr.*, r.numero_radicado, r.entidad, m.nombre as municipio
from public.respuestas_radicado rr
join public.radicados r on r.id = rr.radicado_id
left join public.territorios_municipios m on m.id = r.municipio_id;
grant select on public.radicados_panel, public.respuestas_panel to authenticated;
