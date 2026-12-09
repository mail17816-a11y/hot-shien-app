begin;

alter table public.general_inquiries
  add column handling_status text not null default '未対応'
    check (handling_status in ('未対応', '対応中', '保留', '完了')),
  add column redacted_at timestamptz;

alter table public.property_messages
  add column handling_status text not null default '未対応'
    check (handling_status in ('未対応', '対応中', '保留', '完了')),
  add column redacted_at timestamptz;

alter table public.general_inquiry_replies
  add column redacted_at timestamptz;

-- Keep legacy values and the insert default compatible with the deployed app.
alter table public.work_requests
  drop constraint work_requests_status_check,
  add constraint work_requests_status_check
    check (status in ('受付待ち', '受付済み', '作業中', '未対応', '対応中', '保留', '完了')),
  add column redacted_at timestamptz;

grant update (handling_status) on public.general_inquiries, public.property_messages to authenticated;

create policy general_inquiries_handling on public.general_inquiries for update to authenticated
  using ((select public.current_role()) in ('admin', 'worker'))
  with check ((select public.current_role()) in ('admin', 'worker'));

create policy property_messages_handling on public.property_messages for update to authenticated
  using ((select public.current_role()) in ('admin', 'worker'))
  with check ((select public.current_role()) in ('admin', 'worker'));

-- Only the fixed replacement may be written by this operation.
create function palette_private.redact_customer_contact(p_kind text, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select public.current_role()) is distinct from 'admin' then
    raise exception '本文の削除には管理者権限が必要です。' using errcode = '42501';
  end if;

  case p_kind
    when 'inquiry' then
      update public.general_inquiries set body = '削除されました', redacted_at = statement_timestamp()
        where id = p_id and redacted_at is null;
    when 'inquiry-reply' then
      update public.general_inquiry_replies set body = '削除されました', redacted_at = statement_timestamp()
        where id = p_id and redacted_at is null;
    when 'message' then
      update public.property_messages set body = '削除されました', redacted_at = statement_timestamp()
        where id = p_id and redacted_at is null;
    when 'request' then
      update public.work_requests set body = '削除されました', redacted_at = statement_timestamp()
        where id = p_id and redacted_at is null;
    else
      raise exception '対象の連絡種別が無効です。' using errcode = '22023';
  end case;
end;
$$;

create function public.redact_customer_contact(p_kind text, p_id uuid)
returns void language sql security invoker set search_path = '' as $$
  select palette_private.redact_customer_contact(p_kind, p_id);
$$;

revoke all on function palette_private.redact_customer_contact(text, uuid) from public, anon, authenticated;
revoke all on function public.redact_customer_contact(text, uuid) from public, anon, authenticated;
grant execute on function palette_private.redact_customer_contact(text, uuid) to authenticated;
grant execute on function public.redact_customer_contact(text, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
