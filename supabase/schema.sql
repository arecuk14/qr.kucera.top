-- =====================================================================
--  QR modely – databáze a úložiště (Supabase)
--  Spusťte celý soubor v Supabase → SQL Editor → New query → Run
--  Soubor jde bezpečně spustit i opakovaně (po aktualizaci aplikace ho spusťte znovu).
-- =====================================================================

-- 1) Tabulka dílů ------------------------------------------------------
create table if not exists public.parts (
  id              uuid primary key default gen_random_uuid(),
  slug            text not null unique
                  check (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),   -- odkaz /v/<slug>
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

-- Složky (jako v průzkumníku, libovolně vnořené) – doplněno ve verzi 3
create table if not exists public.folders (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 120),
  parent_id  uuid references public.folders(id) on delete set null,   -- null = nejvyšší úroveň
  is_public  boolean not null default false,                         -- výchozí stav pro nově nahrané díly
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users(id) on delete set null
);
alter table public.parts add column if not exists folder_id uuid references public.folders(id) on delete set null;
create index if not exists parts_folder_idx on public.parts(folder_id);
create index if not exists folders_parent_idx on public.folders(parent_id);

-- Veřejné modely a změny odkazu (doplněno ve verzi 2 – pro existující databázi se sloupce přidají)
alter table public.parts add column if not exists is_public   boolean not null default false; -- zobrazit bez přihlášení
alter table public.parts add column if not exists public_path text;                            -- soubor v bucketu "public-models"
alter table public.parts add column if not exists old_slugs   text[]  not null default '{}';   -- staré odkazy, které dál fungují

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

-- 1b) Členové – jen tyto účty smí k neveřejným modelům ---------------------
-- Pojistka pro případ, že by šlo založit účet registrací: samotné přihlášení
-- NESTAČÍ, účet musí být v tabulce members. Nového kolegu přidáte takto:
--   insert into public.members (user_id) select id from auth.users where email = 'kolega@firma.cz';
create table if not exists public.members (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.members enable row level security;
drop policy if exists "members_self" on public.members;
create policy "members_self" on public.members for select to authenticated using (user_id = auth.uid());
revoke all on table public.members from anon;
grant select on table public.members to authenticated;   -- přes web jde jen zjistit „jsem člen?“, měnit jen v Supabase

-- první spuštění: členy se stanou všechny dosavadní účty (tabulka je prázdná)
insert into public.members (user_id)
select id from auth.users
where not exists (select 1 from public.members)
on conflict do nothing;

create or replace function public.is_member()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.members where user_id = auth.uid()) $$;
revoke all on function public.is_member() from public;
grant execute on function public.is_member() to authenticated;

-- 2) Zabezpečení řádků: vidí a mění JEN přihlášení ČLENOVÉ -----------------
alter table public.parts enable row level security;

drop policy if exists "parts_select_auth" on public.parts;
drop policy if exists "parts_insert_auth" on public.parts;
drop policy if exists "parts_update_auth" on public.parts;
drop policy if exists "parts_delete_auth" on public.parts;

create policy "parts_select_auth" on public.parts for select to authenticated using (public.is_member());
create policy "parts_insert_auth" on public.parts for insert to authenticated with check (public.is_member());
create policy "parts_update_auth" on public.parts for update to authenticated using (public.is_member()) with check (public.is_member());
create policy "parts_delete_auth" on public.parts for delete to authenticated using (public.is_member());

-- složky: stejná pravidla jako díly (jen přihlášení)
alter table public.folders enable row level security;
drop policy if exists "folders_all_auth" on public.folders;
create policy "folders_all_auth" on public.folders for all to authenticated using (public.is_member()) with check (public.is_member());

-- Oprávnění k tabulce: nové projekty Supabase je k novým tabulkám nepřidávají
-- automaticky (jinak chyba "permission denied for table parts").
-- Přihlášení smí číst/zapisovat (dál je hlídá RLS výše), nepřihlášený (anon) nesmí nic.
grant usage on schema public to authenticated, anon;
grant select, insert, update, delete on table public.parts to authenticated;
revoke all on table public.parts from anon;   -- nepřihlášený NEVIDÍ tabulku (ani seznam veřejných dílů)
grant select, insert, update, delete on table public.folders to authenticated;
revoke all on table public.folders from anon;

-- Veřejný díl pro nepřihlášené: jen podle přesného odkazu a jen když je veřejný.
-- Nevrací seznam, takže odkazy nejde vylistovat; náhodný odkaz (≈60 bitů) nejde uhodnout zkoušením.
create or replace function public.get_public_part(p_slug text)
returns table (name text, slug text, revision integer, dims_mm text, public_path text)
language sql stable security definer set search_path = public
as $$
  select p.name, p.slug, p.revision, p.dims_mm, p.public_path
  from public.parts p
  where p.is_public and p.public_path is not null
    and (p.slug = p_slug or p_slug = any (p.old_slugs))
  limit 1;
$$;
revoke all on function public.get_public_part(text) from public;
grant execute on function public.get_public_part(text) to anon, authenticated;

-- 3) Soukromý bucket na modely (max 50 MB = limit free tarifu) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('models', 'models', false, 52428800, array['model/gltf-binary'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 3b) Veřejný bucket: soubory jdou stáhnout přímou adresou, ale jen když ji znáte –
--     název souboru je náhodný (128 bitů) a nepřihlášený nemá právo soubory vypsat.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('public-models', 'public-models', true, 52428800, array['model/gltf-binary'])
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 4) Správa souborů jen pro přihlášené ČLENY (oba buckety; anon nemá žádné právo) --
drop policy if exists "models_select_auth" on storage.objects;
drop policy if exists "models_insert_auth" on storage.objects;
drop policy if exists "models_update_auth" on storage.objects;
drop policy if exists "models_delete_auth" on storage.objects;

create policy "models_select_auth" on storage.objects for select to authenticated
  using (bucket_id in ('models', 'public-models') and public.is_member());
create policy "models_insert_auth" on storage.objects for insert to authenticated
  with check (bucket_id in ('models', 'public-models') and public.is_member());
create policy "models_update_auth" on storage.objects for update to authenticated
  using (bucket_id in ('models', 'public-models') and public.is_member());
create policy "models_delete_auth" on storage.objects for delete to authenticated
  using (bucket_id in ('models', 'public-models') and public.is_member());
