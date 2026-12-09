-- =====================================================================
--  QR modely – databáze a úložiště (Supabase)
--  Spusťte celý soubor jednou v Supabase → SQL Editor → New query → Run
-- =====================================================================

-- 1) Tabulka dílů ------------------------------------------------------
create table if not exists public.parts (
  id              uuid primary key default gen_random_uuid(),
  slug            text not null unique
                  check (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),   -- adresa /v/<slug>, nemění se
  name            text not null check (char_length(name) between 1 and 200),
  file_path       text,                 -- cesta k aktuálnímu .glb v bucketu "models"
  revision        integer not null default 0,
  source_filename text,                 -- původní název nahraného souboru
  size_bytes      bigint,
  dims_mm         text,                 -- např. "120 × 40 × 10 mm"
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid default auth.uid() references auth.users(id) on delete set null,
  updated_by      uuid default auth.uid() references auth.users(id) on delete set null
);

-- automatické razítko poslední změny
create or replace function public.parts_touch()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

drop trigger if exists parts_touch on public.parts;
create trigger parts_touch before update on public.parts
  for each row execute function public.parts_touch();

-- 2) Zabezpečení řádků: vidí a mění JEN přihlášení uživatelé -------------
alter table public.parts enable row level security;

drop policy if exists "parts_select_auth" on public.parts;
drop policy if exists "parts_insert_auth" on public.parts;
drop policy if exists "parts_update_auth" on public.parts;
drop policy if exists "parts_delete_auth" on public.parts;

create policy "parts_select_auth" on public.parts for select to authenticated using (true);
create policy "parts_insert_auth" on public.parts for insert to authenticated with check (true);
create policy "parts_update_auth" on public.parts for update to authenticated using (true) with check (true);
create policy "parts_delete_auth" on public.parts for delete to authenticated using (true);

-- Oprávnění k tabulce: nové projekty Supabase je k novým tabulkám nepřidávají
-- automaticky (jinak chyba "permission denied for table parts").
-- Přihlášení smí číst/zapisovat (dál je hlídá RLS výše), nepřihlášený (anon) nesmí nic.
grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.parts to authenticated;
revoke all on table public.parts from anon;

-- 3) Soukromý bucket na modely (max 50 MB = limit free tarifu) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('models', 'models', false, 52428800, array['model/gltf-binary'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 4) Přístup k souborům jen pro přihlášené -----------------------------
drop policy if exists "models_select_auth" on storage.objects;
drop policy if exists "models_insert_auth" on storage.objects;
drop policy if exists "models_update_auth" on storage.objects;
drop policy if exists "models_delete_auth" on storage.objects;

create policy "models_select_auth" on storage.objects for select to authenticated
  using (bucket_id = 'models');
create policy "models_insert_auth" on storage.objects for insert to authenticated
  with check (bucket_id = 'models');
create policy "models_update_auth" on storage.objects for update to authenticated
  using (bucket_id = 'models');
create policy "models_delete_auth" on storage.objects for delete to authenticated
  using (bucket_id = 'models');
