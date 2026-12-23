-- «Полотно»: серверная часть. Выполнить один раз в Supabase > SQL Editor.
-- Таблицы закрыты полностью, снаружи доступны только функции ниже, и каждая видит лишь данные вошедшего.

create table if not exists public.pol_rows (
  owner uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('board', 'item', 'blob')),
  id text not null check (length(id) between 1 and 64),
  data jsonb not null,
  del boolean not null default false,
  rev bigint not null,
  at timestamptz not null default now(),
  primary key (owner, kind, id)
);
create index if not exists pol_rows_rev on public.pol_rows (owner, rev);

-- счётчик правок: по нему устройства узнают, что появилось новое
create table if not exists public.pol_heads (
  owner uuid primary key references auth.users on delete cascade,
  rev bigint not null default 0
);

-- прежние версии заметок, хранятся 60 дней
create table if not exists public.pol_history (
  n bigint generated always as identity primary key,
  owner uuid not null references auth.users on delete cascade,
  kind text not null, id text not null, data jsonb not null,
  at timestamptz not null default now()
);
create index if not exists pol_history_row on public.pol_history (owner, kind, id, at desc);
create index if not exists pol_history_at on public.pol_history (at);

-- регистрация только по приглашению: код приложения открыт, а место в базе - нет
create table if not exists public.pol_invites (
  code text primary key, by_user uuid references auth.users on delete cascade, at timestamptz not null default now()
);

alter table public.pol_rows enable row level security;
alter table public.pol_heads enable row level security;
alter table public.pol_history enable row level security;
alter table public.pol_invites enable row level security;
revoke all on public.pol_rows, public.pol_heads, public.pol_history, public.pol_invites from anon, authenticated;
grant select on public.pol_heads to authenticated;
drop policy if exists "own head" on public.pol_heads;
create policy "own head" on public.pol_heads for select to authenticated using (owner = (select auth.uid()));

create or replace function public.pol_check_invite() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.pol_invites where code = coalesce(new.raw_user_meta_data ->> 'invite', '') and at > now() - interval '30 days';
  if not found then raise exception 'pol_invite'; end if;
  return new;
end $$;
drop trigger if exists pol_check_invite on auth.users;
create trigger pol_check_invite before insert on auth.users for each row execute function public.pol_check_invite();

-- Приём правок. base - версия, которую устройство видело последней.
-- Если на сервере уже новее, ничего не затираем, а возвращаем чужую версию: устройство объединит и пришлёт снова.
create or replace function public.pol_push(rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid(); r jsonb; cur public.pol_rows; next bigint; out jsonb := '[]'; gone boolean;
begin
  if me is null then raise exception 'no user' using errcode = '28000'; end if;
  if jsonb_array_length(rows) > 500 then raise exception 'too many' using errcode = '22023'; end if;
  insert into public.pol_heads (owner) values (me) on conflict do nothing;
  select rev into next from public.pol_heads where owner = me for update; -- очередь: правки одного человека идут строго по порядку
  for r in select * from jsonb_array_elements(rows) loop
    if pg_column_size(r) > 4000000 then raise exception 'too big' using errcode = '22023'; end if;
    select * into cur from public.pol_rows where owner = me and kind = r ->> 'kind' and id = r ->> 'id';
    if found and cur.rev <> coalesce((r ->> 'base')::bigint, 0) then
      out := out || jsonb_build_object('kind', cur.kind, 'id', cur.id, 'rev', cur.rev, 'data', cur.data); continue;
    end if;
    gone := coalesce(r -> 'data' -> 'del', '0') not in ('0', 'false', 'null');
    if found and not cur.del and cur.kind <> 'blob' and (gone or not exists (
      select from public.pol_history h where h.owner = me and h.kind = cur.kind and h.id = cur.id and h.at > now() - interval '10 minutes')) then
      insert into public.pol_history (owner, kind, id, data) values (me, cur.kind, cur.id, cur.data);
    end if;
    next := next + 1;
    insert into public.pol_rows (owner, kind, id, data, del, rev) values (me, r ->> 'kind', r ->> 'id', r -> 'data', gone, next)
      on conflict (owner, kind, id) do update set data = excluded.data, del = excluded.del, rev = excluded.rev, at = now();
    out := out || jsonb_build_object('kind', r ->> 'kind', 'id', r ->> 'id', 'rev', next, 'ok', true);
  end loop;
  update public.pol_heads set rev = next where owner = me and rev <> next;
  if random() < .02 then delete from public.pol_history where owner = me and at < now() - interval '60 days'; end if;
  return out;
end $$;

create or replace function public.pol_pull(since bigint, lim int default 400) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'id', t.id, 'rev', t.rev, 'data', t.data) order by t.rev), '[]')
  from (select * from public.pol_rows where owner = auth.uid() and rev > since order by rev limit least(lim, 1000)) t
$$;

-- «Недавно удалённые»: последние живые версии того, что удалено за 30 дней
create or replace function public.pol_trash() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'data', t.data, 'at', t.at) order by t.at desc), '[]') from (
    select r.kind, h.data, r.at from public.pol_rows r
    cross join lateral (select data from public.pol_history h where h.owner = r.owner and h.kind = r.kind and h.id = r.id order by h.at desc, h.n desc limit 1) h
    where r.owner = auth.uid() and r.del and r.kind in ('board', 'item') and coalesce(h.data ->> 'type', '') <> 'arrow' and r.at > now() - interval '30 days'
    order by r.at desc limit 200) t
$$;

-- Файлы, которых нет ни в одной заметке и ни в одной старой версии
create or replace function public.pol_unused_files() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); ids jsonb; next bigint;
begin
  if me is null then raise exception 'no user' using errcode = '28000'; end if;
  select rev into next from public.pol_heads where owner = me for update;
  with dead as (
    update public.pol_rows b set del = true, data = jsonb_build_object('id', b.id, 'del', 1), rev = next + 1, at = now()
    where b.owner = me and b.kind = 'blob' and not b.del and b.at < now() - interval '30 days'
      and not exists (select from public.pol_rows i where i.owner = me and i.kind = 'item' and not i.del and i.data ->> 'blob' = b.id)
      and not exists (select from public.pol_history h where h.owner = me and h.data ->> 'blob' = b.id and h.at > now() - interval '60 days')
    returning b.id)
  select coalesce(jsonb_agg(id), '[]') into ids from dead;
  if jsonb_array_length(ids) > 0 then update public.pol_heads set rev = next + 1 where owner = me; end if;
  return ids;
end $$;

-- Одноразовое приглашение. Его может создать только хозяин - первый зарегистрированный
create or replace function public.pol_invite() returns text
language plpgsql security definer set search_path = '' as $$
declare c text := replace(gen_random_uuid()::text, '-', '');
begin
  if auth.uid() is distinct from (select id from auth.users order by created_at limit 1) then raise exception 'only owner' using errcode = '42501'; end if;
  insert into public.pol_invites (code, by_user) values (c, auth.uid()); return c;
end $$;

revoke all on function public.pol_check_invite(), public.pol_push(jsonb), public.pol_pull(bigint, int), public.pol_trash(), public.pol_unused_files(), public.pol_invite() from public, anon, authenticated;
grant execute on function public.pol_push(jsonb), public.pol_pull(bigint, int), public.pol_trash(), public.pol_unused_files(), public.pol_invite() to authenticated;

-- сигнал другим устройствам «есть новое»
do $$ begin
  if exists (select from pg_publication where pubname = 'supabase_realtime')
    and not exists (select from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'pol_heads')
  then alter publication supabase_realtime add table public.pol_heads; end if;
end $$;

-- закрытое хранилище фото и файлов: у каждого своя папка
insert into storage.buckets (id, name, public, file_size_limit) values ('polotno', 'polotno', false, 52428800) on conflict (id) do nothing;
drop policy if exists "pol own files" on storage.objects;
create policy "pol own files" on storage.objects for all to authenticated
  using (bucket_id = 'polotno' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'polotno' and (storage.foldername(name))[1] = (select auth.uid())::text);
