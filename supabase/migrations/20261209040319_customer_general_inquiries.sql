begin;

create table public.general_inquiries (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null default auth.uid() references public.profiles(id),
  body text not null check (length(body) <= 5000 and body ~ '[^[:space:]　]'),
  created_at timestamptz not null default now()
);

create table public.general_inquiry_replies (
  id uuid primary key default gen_random_uuid(),
  inquiry_id uuid not null references public.general_inquiries(id),
  author_id uuid not null default auth.uid() references public.profiles(id),
  body text not null check (length(body) <= 5000 and body ~ '[^[:space:]　]'),
  created_at timestamptz not null default now()
);

create index general_inquiries_customer_created_idx
  on public.general_inquiries(customer_id, created_at, id);
create index general_inquiry_replies_inquiry_created_idx
  on public.general_inquiry_replies(inquiry_id, created_at, id);

alter table public.general_inquiries enable row level security;
alter table public.general_inquiry_replies enable row level security;
revoke all on public.general_inquiries, public.general_inquiry_replies from public, anon, authenticated;
grant select on public.general_inquiries, public.general_inquiry_replies to authenticated;
grant insert (body) on public.general_inquiries to authenticated;
grant insert (inquiry_id, body) on public.general_inquiry_replies to authenticated;

create policy general_inquiries_read on public.general_inquiries for select to authenticated
  using (
    (select public.current_role()) in ('admin', 'worker')
    or ((select public.current_role()) = 'customer' and customer_id = (select auth.uid()))
  );
create policy general_inquiries_create on public.general_inquiries for insert to authenticated
  with check ((select public.current_role()) = 'customer' and customer_id = (select auth.uid()));

-- A reply inherits the visibility of its inquiry through that table's RLS.
create policy general_inquiry_replies_read on public.general_inquiry_replies for select to authenticated
  using (exists (select 1 from public.general_inquiries where id = inquiry_id));
create policy general_inquiry_replies_create on public.general_inquiry_replies for insert to authenticated
  with check (
    (select public.current_role()) in ('admin', 'worker') and author_id = (select auth.uid())
  );

notify pgrst, 'reload schema';
commit;
