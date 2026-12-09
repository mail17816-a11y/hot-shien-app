begin;

alter table public.property_messages
  add column reply_to_id uuid references public.property_messages(id);

create index property_messages_reply_to_idx
  on public.property_messages(reply_to_id)
  where reply_to_id is not null;

grant insert (reply_to_id) on public.property_messages to authenticated;

-- The existing insert policy continues to verify the author and property access.
create function palette_private.validate_property_inquiry_reply()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.reply_to_id is not null and (
    ((select public.current_role()) in ('admin', 'worker')) is not true
    or not exists (
      select 1
      from public.property_messages as inquiry
      where inquiry.id = new.reply_to_id
        and inquiry.property_id = new.property_id
        and inquiry.kind = 'お問い合わせ'
        and inquiry.author_role = 'customer'
    )
  ) then
    raise exception '同じ物件の顧客のお問い合わせにのみ返信できます。' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function palette_private.validate_property_inquiry_reply() from public, anon, authenticated;

create trigger validate_property_inquiry_reply
  before insert on public.property_messages
  for each row execute function palette_private.validate_property_inquiry_reply();

notify pgrst, 'reload schema';
commit;
