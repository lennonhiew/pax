-- Pax bill splitter. Lives in the shared "commonplace" Supabase project; every object is prefixed pax_.
-- Nothing is readable directly: the anon key only calls the pax_* functions below, and a bill is
-- fetched by its random id (the link). Host-only changes need the host token kept on the host's phone.

create table if not exists public.pax_bills (
  id text primary key,
  token_hash text not null,
  doc jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.pax_people (
  bill_id text not null references public.pax_bills (id) on delete cascade,
  id text not null,
  name text not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'paid')),
  created_at timestamptz not null default now(),
  primary key (bill_id, id)
);
alter table public.pax_people add column if not exists paid_amount numeric;
create unique index if not exists pax_people_name_key on public.pax_people (bill_id, lower(name));

create table if not exists public.pax_claims (
  bill_id text not null references public.pax_bills (id) on delete cascade,
  item_id text not null,
  person_id text not null,
  primary key (bill_id, item_id, person_id),
  foreign key (bill_id, person_id) references public.pax_people (bill_id, id) on delete cascade
);

alter table public.pax_bills enable row level security;
alter table public.pax_people enable row level security;
alter table public.pax_claims enable row level security;
revoke all on public.pax_bills, public.pax_people, public.pax_claims from anon, authenticated;

create or replace function public.pax_hash(p_token text) returns text
language sql immutable as $$ select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') $$;

create or replace function public.pax_check(p_id text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from pax_bills where id = p_id and token_hash = pax_hash(p_token)) then
    raise exception 'Only the person who made this bill can change that.';
  end if;
end $$;

create or replace function public.pax_get(p_id text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', b.id,
    'doc', b.doc,
    'updated', b.updated_at,
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'status', p.status, 'paid', p.paid_amount) order by p.created_at)
                        from pax_people p where p.bill_id = b.id), '[]'),
    'claims', coalesce((select jsonb_agg(jsonb_build_array(c.item_id, c.person_id))
                        from pax_claims c where c.bill_id = b.id), '[]'))
  from pax_bills b where b.id = p_id
$$;

create or replace function public.pax_create(p_id text, p_token text, p_doc jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_id !~ '^[a-z0-9]{10,16}$' or length(coalesce(p_token, '')) < 20 then raise exception 'Bad bill id.'; end if;
  if pg_column_size(p_doc) > 400000 then raise exception 'Bill is too large.'; end if;
  delete from pax_bills where updated_at < now() - interval '90 days';
  insert into pax_bills (id, token_hash, doc) values (p_id, pax_hash(p_token), p_doc);
end $$;

create or replace function public.pax_save(p_id text, p_token text, p_doc jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pax_check(p_id, p_token);
  if pg_column_size(p_doc) > 400000 then raise exception 'Bill is too large.'; end if;
  -- The game result is written by whoever ran the game (pax_result); a host save never overwrites it.
  update pax_bills set doc = p_doc || jsonb_build_object('stakes', coalesce(doc -> 'stakes', p_doc -> 'stakes', 'null'), 'game', coalesce(doc -> 'game', 'null')),
    updated_at = now() where id = p_id;
  delete from pax_claims c where c.bill_id = p_id and not exists (
    select 1 from jsonb_array_elements(p_doc -> 'items') i where i ->> 'id' = c.item_id);
end $$;

create or replace function public.pax_join(p_id text, p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  n text := left(btrim(coalesce(p_name, '')), 24);
  p pax_people;
begin
  if n = '' then raise exception 'Type a name first.'; end if;
  if not exists (select 1 from pax_bills where id = p_id) then raise exception 'This bill no longer exists.'; end if;
  select * into p from pax_people where bill_id = p_id and lower(name) = lower(n);
  if not found then
    if (select count(*) from pax_people where bill_id = p_id) >= 30 then raise exception 'This table is full.'; end if;
    insert into pax_people (bill_id, id, name)
    values (p_id, 'p' || substr(md5(random()::text || clock_timestamp()::text), 1, 7), n)
    returning * into p;
    update pax_bills set updated_at = now() where id = p_id;
  end if;
  return jsonb_build_object('id', p.id, 'name', p.name, 'status', p.status);
end $$;

create or replace function public.pax_remove(p_id text, p_token text, p_person text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pax_check(p_id, p_token);
  delete from pax_people where bill_id = p_id and id = p_person;
end $$;

-- Anyone at the table can claim for anyone: friends tap for the friend without a phone.
create or replace function public.pax_claim(p_id text, p_items text[], p_people text[], p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_on then
    insert into pax_claims (bill_id, item_id, person_id)
    select p_id, i, pp from unnest(p_items) i cross join unnest(p_people) pp
    where exists (select 1 from pax_bills b, jsonb_array_elements(b.doc -> 'items') x where b.id = p_id and x ->> 'id' = i)
      and exists (select 1 from pax_people where bill_id = p_id and id = pp)
    on conflict do nothing;
  else
    delete from pax_claims where bill_id = p_id and item_id = any (p_items) and person_id = any (p_people);
  end if;
  update pax_bills set updated_at = now() where id = p_id;
end $$;

-- Guests can say "I've paid" (sent) or undo it; only the host can confirm (paid) or undo a confirm.
-- The amount at that moment is kept, so a later change to the bill shows who owes more or gets money back.
drop function if exists public.pax_status(text, text, text, text);
create or replace function public.pax_status(p_id text, p_person text, p_status text, p_token text default null, p_amount numeric default null) returns void
language plpgsql security definer set search_path = public as $$
declare cur text; strict_mode boolean;
begin
  select status into cur from pax_people where bill_id = p_id and id = p_person;
  if not found then raise exception 'That person is not on this bill.'; end if;
  if p_status not in ('pending', 'sent', 'paid') then raise exception 'Bad status.'; end if;
  -- By default friends are trusted: "I have paid" marks them paid at once. With doc.confirm the host
  -- confirms each payment, and only the host can set or undo "paid".
  select coalesce((doc ->> 'confirm')::boolean, false) into strict_mode from pax_bills where id = p_id;
  if strict_mode and (p_status = 'paid' or (cur = 'paid' and p_status = 'pending')) then perform pax_check(p_id, p_token); end if;
  update pax_people set status = p_status,
    paid_amount = case when p_status = 'pending' then null else coalesce(p_amount, paid_amount) end
  where bill_id = p_id and id = p_person;
  update pax_bills set updated_at = now() where id = p_id;
end $$;

-- The game runs on whichever phone is passed around, so anyone at the table can record its result.
create or replace function public.pax_result(p_id text, p_stakes jsonb, p_game jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if pg_column_size(p_game) > 4000 or pg_column_size(p_stakes) > 1000 then raise exception 'Result is too large.'; end if;
  update pax_bills set doc = jsonb_set(jsonb_set(doc, '{stakes}', coalesce(p_stakes, 'null')), '{game}', coalesce(p_game, 'null')),
    updated_at = now() where id = p_id;
end $$;

-- AI receipt reading costs money per photo, so the edge function (service role only) asks here first:
-- only the bill's host may scan, at most 10 photos per bill and 200 per day across all bills.
create table if not exists public.pax_scans (
  bill_id text not null,
  at timestamptz not null default now()
);
alter table public.pax_scans enable row level security;
revoke all on public.pax_scans from anon, authenticated;

create or replace function public.pax_scan_allow(p_id text, p_token text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from pax_bills where id = p_id and token_hash = pax_hash(p_token)) then return 'not_host'; end if;
  if (select count(*) from pax_scans where bill_id = p_id) >= 10 then return 'bill_limit'; end if;
  if (select count(*) from pax_scans where at > now() - interval '1 day') >= 200 then return 'daily_limit'; end if;
  delete from pax_scans where at < now() - interval '7 days';
  insert into pax_scans (bill_id) values (p_id);
  return 'ok';
end $$;
revoke all on function public.pax_scan_allow(text, text) from public, anon, authenticated;
grant execute on function public.pax_scan_allow(text, text) to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'pax_get(text)', 'pax_create(text, text, jsonb)', 'pax_save(text, text, jsonb)', 'pax_join(text, text)',
    'pax_remove(text, text, text)', 'pax_claim(text, text[], text[], boolean)', 'pax_status(text, text, text, text, numeric)', 'pax_result(text, jsonb, jsonb)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
  revoke all on function public.pax_check(text, text) from public, anon, authenticated;
end $$;
