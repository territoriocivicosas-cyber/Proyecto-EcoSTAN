-- =========================================================
-- Aplicado en Supabase el 12-dic-2026 (migraciones
-- "ecopuntos_vencimiento_desde_lanzamiento" y "usuarios_discapacidad").
-- =========================================================

-- 1. Mientras EcoPuntos esté en "Próximamente" ningún punto vence (incluido el bono de bienvenida).
--    AL LANZAR EL PROGRAMA ejecutar:
--      insert into eco_parametros (clave, valor) values ('lanzamiento_ecopuntos_epoch', extract(epoch from now()));
--    y la vigencia (90 días) empieza a contar desde esa fecha para los puntos ganados antes.
create or replace function public.eco_lotes(p_email text)
returns table(restante integer, vence timestamp with time zone)
language sql stable security definer
set search_path to 'public'
as $function$
  with g as (
    select puntos, created_at, sum(puntos) over (order by created_at, ctid) - puntos as antes
    from ecopuntos_movimientos where lower(usuario_email) = lower(trim(p_email)) and puntos > 0
  ), s as (
    select coalesce(sum(-puntos), 0) as gasto from ecopuntos_movimientos where lower(usuario_email) = lower(trim(p_email)) and puntos < 0
  ), l as (
    select eco_param('lanzamiento_ecopuntos_epoch', null) as epoch
  )
  select (g.puntos - least(g.puntos, greatest(0, s.gasto - g.antes)))::integer,
         case when l.epoch is null then 'infinity'::timestamptz
              else greatest(g.created_at, to_timestamp(l.epoch::double precision)) + make_interval(days => eco_param('vigencia_dias', 90)::int) end
  from g cross join s cross join l
  where g.puntos - least(g.puntos, greatest(0, s.gasto - g.antes)) > 0;
$function$;

-- 2. Población con discapacidad en el perfil (dato sensible: opcional y con autorización expresa)
alter table public.usuarios_registrados
  add column if not exists discapacidad text
    check (discapacidad is null or discapacidad in ('si', 'no', 'prefiero_no_decir')),
  add column if not exists tipos_discapacidad text[]
    check (tipos_discapacidad is null or tipos_discapacidad <@ array['fisica','auditiva','visual','sordoceguera','intelectual','psicosocial','multiple','otra']::text[]),
  add column if not exists autoriza_dato_sensible boolean not null default false;
alter table public.usuarios_registrados drop constraint if exists usuarios_discapacidad_autorizada;
alter table public.usuarios_registrados add constraint usuarios_discapacidad_autorizada
  check (discapacidad is distinct from 'si' or autoriza_dato_sensible);

-- 3. Menores de 18: autorización del responsable con código al correo (migración "autorizacion_menores").
--    Los códigos los crea/verifica la Edge Function supabase/functions/autorizacion-menor (secreto RESEND_API_KEY).
create table if not exists public.autorizaciones_menores (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  menor_id uuid not null,
  menor_email text not null,
  nombre_responsable text not null check (char_length(nombre_responsable) between 3 and 120),
  parentesco text not null check (parentesco in ('madre','padre','tutor','otro')),
  correo_responsable text not null check (char_length(correo_responsable) <= 160),
  codigo_hash text not null,
  expira timestamptz not null,
  intentos int not null default 0,
  verificado_at timestamptz
);
create index if not exists autorizaciones_menores_menor_idx on public.autorizaciones_menores (menor_id, created_at desc);
alter table public.autorizaciones_menores enable row level security;
drop policy if exists "panel lee autorizaciones" on public.autorizaciones_menores;
create policy "panel lee autorizaciones" on public.autorizaciones_menores
  for select to authenticated using (public.eco_es_panel());
revoke all on public.autorizaciones_menores from anon;
grant select on public.autorizaciones_menores to authenticated;

alter table public.usuarios_registrados
  add column if not exists nombre_responsable text,
  add column if not exists parentesco_responsable text,
  add column if not exists correo_responsable text,
  add column if not exists autorizacion_responsable_at timestamptz;

create or replace function public.proteger_autorizacion_menor()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    if tg_op = 'INSERT' then
      new.nombre_responsable := null; new.parentesco_responsable := null;
      new.correo_responsable := null; new.autorizacion_responsable_at := null;
    else
      new.nombre_responsable := old.nombre_responsable; new.parentesco_responsable := old.parentesco_responsable;
      new.correo_responsable := old.correo_responsable; new.autorizacion_responsable_at := old.autorizacion_responsable_at;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_proteger_autorizacion_menor on public.usuarios_registrados;
create trigger trg_proteger_autorizacion_menor before insert or update on public.usuarios_registrados
  for each row execute function public.proteger_autorizacion_menor();

-- Ajuste de seguridad (migración "proteger_autorizacion_menor_invoker")
alter function public.proteger_autorizacion_menor() security invoker;
revoke execute on function public.proteger_autorizacion_menor() from public, anon, authenticated;
