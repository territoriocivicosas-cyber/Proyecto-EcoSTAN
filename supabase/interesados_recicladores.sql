-- =========================================================
-- "QUIERO PARTICIPAR": interesados en "Entregar a recicladores"
-- (función en Próximamente en la app ciudadana).
-- Ya aplicado en Supabase como migración "interesados_recicladores".
-- La app (modules/collections/recicladores-proximamente.js) solo inserta;
-- el panel (Operación de recicladores > Quiero participar) lee y actualiza.
-- =========================================================
create table if not exists public.interesados_recicladores (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid default auth.uid(),
  nombre text not null check (char_length(nombre) between 2 and 120),
  telefono text not null check (char_length(telefono) between 7 and 30),
  correo text check (correo is null or char_length(correo) <= 160),
  municipio text check (municipio is null or char_length(municipio) <= 80),
  perfil text not null check (perfil in ('reciclador','asociacion','ciudadano','empresa','otro')),
  mensaje text check (mensaje is null or char_length(mensaje) <= 1000),
  acepta_contacto boolean not null default false check (acepta_contacto),
  estado text not null default 'nuevo' check (estado in ('nuevo','contactado','descartado')),
  notas text check (notas is null or char_length(notas) <= 1000)
);
create index if not exists interesados_recicladores_created_idx on public.interesados_recicladores (created_at desc);
alter table public.interesados_recicladores enable row level security;

drop policy if exists "interesados insertar" on public.interesados_recicladores;
create policy "interesados insertar" on public.interesados_recicladores
  for insert to anon, authenticated
  with check (estado = 'nuevo' and notas is null and (user_id is null or user_id = auth.uid()));

drop policy if exists "interesados panel lee" on public.interesados_recicladores;
create policy "interesados panel lee" on public.interesados_recicladores
  for select to authenticated using (public.eco_es_panel());

drop policy if exists "interesados panel actualiza" on public.interesados_recicladores;
create policy "interesados panel actualiza" on public.interesados_recicladores
  for update to authenticated using (public.eco_es_panel()) with check (public.eco_es_panel());

grant insert on public.interesados_recicladores to anon, authenticated;
grant select, update on public.interesados_recicladores to authenticated;
