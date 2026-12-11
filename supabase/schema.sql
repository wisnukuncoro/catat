-- Catat — database schema for Supabase.
-- Run once in the Supabase Dashboard → SQL Editor → New query → paste → Run.
-- Safe to re-run: everything is "if not exists" / "or replace".

-- ---------------------------------------------------------------- tables

create table if not exists public.accounts (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name            text not null check (char_length(btrim(name)) between 1 and 40),
  type            text not null check (type in ('bank', 'ewallet', 'cash')),
  initial_balance bigint not null default 0,
  sort_order      integer not null default 0,
  created_at      timestamptz not null default now(),
  unique (id, user_id)
);

create table if not exists public.transactions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date             timestamptz not null,
  amount           bigint not null check (amount > 0 and amount < 1000000000000),
  type             text not null check (type in ('expense', 'income', 'transfer')),
  account_id       uuid not null,
  dest_account_id  uuid,
  category         text check (category in ('food', 'transport', 'entertainment', 'others')),
  note             text not null default '' check (char_length(note) <= 200),
  source           text not null default 'manual' check (source in ('screenshot', 'voice', 'manual')),
  reference_number text check (reference_number is null or char_length(reference_number) between 4 and 64),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  -- Accounts must belong to the same user (composite FKs), and can't be deleted while used.
  foreign key (account_id, user_id) references public.accounts (id, user_id) on delete restrict,
  foreign key (dest_account_id, user_id) references public.accounts (id, user_id) on delete restrict,
  constraint transfer_has_destination check ((type = 'transfer') = (dest_account_id is not null)),
  constraint transfer_between_accounts check (type <> 'transfer' or dest_account_id <> account_id),
  constraint expense_has_category check ((type = 'expense') = (category is not null))
);

-- One transaction per receipt reference number (duplicate screenshots are rejected).
create unique index if not exists transactions_user_reference
  on public.transactions (user_id, reference_number) where reference_number is not null;
create index if not exists transactions_user_date on public.transactions (user_id, date desc);
create index if not exists transactions_dest_account on public.transactions (dest_account_id) where dest_account_id is not null;

-- Screenshots/voice notes sent from Shortcuts that need a quick check in the app.
create table if not exists public.inbox (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  text       text not null check (char_length(text) <= 20000),
  source     text not null check (source in ('screenshot', 'voice', 'manual')),
  draft      jsonb not null default '{}'::jsonb,
  reason     text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists inbox_user_created on public.inbox (user_id, created_at desc);

-- "merchant → category" corrections the parser should remember.
create table if not exists public.merchant_categories (
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  merchant_key text not null check (char_length(merchant_key) between 1 and 120),
  category     text not null check (category in ('food', 'transport', 'entertainment', 'others')),
  updated_at   timestamptz not null default now(),
  primary key (user_id, merchant_key)
);

-- Personal token used by the iPhone Shortcut. Only its SHA-256 hash is stored.
create table if not exists public.capture_tokens (
  user_id           uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  token_hash        text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  tz_offset_minutes integer not null default 420 check (tz_offset_minutes between -720 and 840),
  created_at        timestamptz not null default now()
);

-- ---------------------------------------------------------------- updated_at

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists transactions_touch on public.transactions;
create trigger transactions_touch before update on public.transactions
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- row level security

alter table public.accounts enable row level security;
alter table public.transactions enable row level security;
alter table public.inbox enable row level security;
alter table public.merchant_categories enable row level security;
alter table public.capture_tokens enable row level security;

do $$
declare t text;
begin
  foreach t in array array['accounts', 'transactions', 'inbox', 'merchant_categories', 'capture_tokens'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format(
      'create policy "own rows" on public.%I for all to authenticated
         using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
  end loop;
end $$;

revoke all on public.accounts, public.transactions, public.inbox, public.merchant_categories, public.capture_tokens from anon;
grant select, insert, update, delete on public.accounts, public.transactions, public.inbox,
  public.merchant_categories, public.capture_tokens to authenticated;

-- ---------------------------------------------------------------- balances

-- Current balance of every account of the signed-in user (initial balance + all transactions).
create or replace function public.account_balances()
returns table (account_id uuid, balance bigint)
language sql stable security invoker set search_path = '' as $$
  select a.id,
         a.initial_balance + coalesce((
           select sum(case
                        when t.type = 'income' then t.amount
                        when t.type = 'expense' then -t.amount
                        when t.type = 'transfer' and t.account_id = a.id then -t.amount
                        else t.amount              -- transfer into this account
                      end)
           from public.transactions t
           where t.user_id = a.user_id and (t.account_id = a.id or t.dest_account_id = a.id)
         ), 0)::bigint
  from public.accounts a
  where a.user_id = (select auth.uid());
$$;

revoke execute on function public.account_balances() from anon, public;
grant execute on function public.account_balances() to authenticated;
