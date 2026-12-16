-- ============================================================================
-- Amethyst Chess — Supabase Schema, RLS Policies, Triggers & Realtime Setup
-- Paste and run this entire script once in the Supabase Dashboard -> SQL Editor
-- ============================================================================

create extension if not exists "pgcrypto";

-- 1. User Profiles & ELO Ratings (Bullet / Blitz / Rapid + W/L/D stats)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  elo_bullet integer not null default 1000,
  elo_blitz integer not null default 1000,
  elo_rapid integer not null default 1000,
  games_played integer not null default 0,
  wins integer not null default 0,
  losses integer not null default 0,
  draws integer not null default 0,
  puzzle_rating integer not null default 1000,
  puzzle_rush_best integer not null default 0,
  current_streak integer not null default 0,
  last_active_date date,
  badges jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_len check (char_length(username) between 2 and 24)
);

alter table public.profiles add column if not exists puzzle_rating integer not null default 1000;
alter table public.profiles add column if not exists puzzle_rush_best integer not null default 0;
alter table public.profiles add column if not exists current_streak integer not null default 0;
alter table public.profiles add column if not exists last_active_date date;
alter table public.profiles add column if not exists badges jsonb not null default '[]'::jsonb;

create index if not exists idx_profiles_elo_bullet on public.profiles (elo_bullet desc);
create index if not exists idx_profiles_elo_blitz  on public.profiles (elo_blitz desc);
create index if not exists idx_profiles_elo_rapid  on public.profiles (elo_rapid desc);

alter table public.profiles enable row level security;

drop policy if exists "Profiles are viewable by everyone" on public.profiles;
create policy "Profiles are viewable by everyone"
  on public.profiles for select
  using (true);

drop policy if exists "Users can insert their own profile" on public.profiles;
create policy "Users can insert their own profile"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Automatically create a 1000-ELO profile row when a new user signs up
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  raw_username text;
begin
  raw_username := coalesce(
    nullif(trim(new.raw_user_meta_data->>'username'), ''),
    split_part(coalesce(new.email, 'Player'), '@', 1)
  );
  raw_username := left(raw_username, 18);
  if char_length(raw_username) < 3 then
    raw_username := 'Player_' || left(new.id::text, 4);
  end if;

  insert into public.profiles (id, username, elo_bullet, elo_blitz, elo_rapid, games_played, wins, losses, draws)
  values (new.id, raw_username, 1000, 1000, 1000, 0, 0, 0, 0)
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 2. Ranked ELO Matchmaking Queue
create table if not exists public.matchmaking_queue (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.profiles(id) on delete cascade,
  username text not null,
  time_control text not null,
  category text not null default 'rapid',
  initial_seconds integer not null default 600,
  increment_seconds integer not null default 0,
  elo integer not null default 1000,
  min_elo integer not null default 0,
  max_elo integer not null default 9999,
  created_at timestamptz not null default now()
);

create index if not exists idx_matchmaking_queue_lookup
  on public.matchmaking_queue (time_control, elo, created_at);

alter table public.matchmaking_queue enable row level security;

drop policy if exists "Authenticated users can view matchmaking queue" on public.matchmaking_queue;
create policy "Authenticated users can view matchmaking queue"
  on public.matchmaking_queue for select
  to authenticated
  using (true);

drop policy if exists "Users can enqueue themselves" on public.matchmaking_queue;
create policy "Users can enqueue themselves"
  on public.matchmaking_queue for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own queue row" on public.matchmaking_queue;
create policy "Users can update their own queue row"
  on public.matchmaking_queue for update
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Authenticated users can claim or cancel queue rows" on public.matchmaking_queue;
create policy "Authenticated users can claim or cancel queue rows"
  on public.matchmaking_queue for delete
  to authenticated
  using (true);

-- 3. Live Ranked Matches
create table if not exists public.matches (
  id uuid primary key default gen_random_uuid(),
  white_id uuid not null references public.profiles(id) on delete cascade,
  black_id uuid not null references public.profiles(id) on delete cascade,
  white_username text not null,
  black_username text not null,
  white_elo integer not null default 1000,
  black_elo integer not null default 1000,
  time_control text not null,
  category text not null default 'rapid',
  initial_seconds integer not null default 600,
  increment_seconds integer not null default 0,
  fen text not null default 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  moves jsonb not null default '[]'::jsonb,
  last_move jsonb,
  turn text not null default 'w',
  white_time_ms integer not null default 600000,
  black_time_ms integer not null default 600000,
  draw_offer_by text,
  status text not null default 'active',
  winner text,
  result_reason text,
  elo_delta integer,
  white_elo_delta integer,
  black_elo_delta integer,
  eco_code text,
  opening_name text,
  pgn text,
  white_accuracy numeric,
  black_accuracy numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.matches add column if not exists white_elo_delta integer;
alter table public.matches add column if not exists black_elo_delta integer;
alter table public.matches add column if not exists eco_code text;
alter table public.matches add column if not exists opening_name text;
alter table public.matches add column if not exists pgn text;
alter table public.matches add column if not exists white_accuracy numeric;
alter table public.matches add column if not exists black_accuracy numeric;

create index if not exists idx_matches_players
  on public.matches (white_id, black_id, status);

alter table public.matches enable row level security;

drop policy if exists "Matches are viewable by authenticated users" on public.matches;
drop policy if exists "Completed matches are viewable by everyone" on public.matches;
create policy "Completed matches are viewable by everyone"
  on public.matches for select
  using (status = 'completed' or auth.uid() = white_id or auth.uid() = black_id);

drop policy if exists "Participants can create a ranked match" on public.matches;
create policy "Participants can create a ranked match"
  on public.matches for insert
  to authenticated
  with check (auth.uid() = white_id or auth.uid() = black_id);

drop policy if exists "Participants can update their active match" on public.matches;
create policy "Participants can update their active match"
  on public.matches for update
  to authenticated
  using (auth.uid() = white_id or auth.uid() = black_id)
  with check (auth.uid() = white_id or auth.uid() = black_id);

-- 4. Atomic Idempotent Match Finalizer & K=32 ELO Updater (updates both players safely under RLS)
create or replace function public.finalize_ranked_match(
  p_match_id uuid,
  p_winner text,          -- 'w', 'b', or 'draw'
  p_result_reason text,
  p_final_fen text default null,
  p_white_time_ms integer default null,
  p_black_time_ms integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_match public.matches%rowtype;
  v_expected_w numeric;
  v_score_w numeric;
  v_delta_w integer;
  v_delta_b integer;
  v_elo_col text;
  v_new_white_elo integer;
  v_new_black_elo integer;
begin
  select * into v_match
  from public.matches
  where id = p_match_id
  for update;

  if not found then
    raise exception 'Match not found';
  end if;

  if auth.uid() is distinct from v_match.white_id and auth.uid() is distinct from v_match.black_id then
    raise exception 'Not a participant in this match';
  end if;

  -- Idempotency: if match was already finalized by the other peer, return recorded delta!
  if v_match.status = 'completed' then
    v_delta_w := coalesce(v_match.elo_delta, 0);
    v_delta_b := -v_delta_w;
    return jsonb_build_object(
      'already_completed', true,
      'white_elo_before', v_match.white_elo,
      'black_elo_before', v_match.black_elo,
      'white_delta', v_delta_w,
      'black_delta', v_delta_b,
      'white_elo_after', greatest(100, v_match.white_elo + v_delta_w),
      'black_elo_after', greatest(100, v_match.black_elo + v_delta_b)
    );
  end if;

  v_expected_w := 1.0 / (1.0 + power(10.0, (v_match.black_elo - v_match.white_elo)::numeric / 400.0));
  if p_winner = 'w' then
    v_score_w := 1.0;
  elsif p_winner = 'b' then
    v_score_w := 0.0;
  else
    v_score_w := 0.5;
  end if;

  v_delta_w := round(32.0 * (v_score_w - v_expected_w))::integer;
  v_delta_b := -v_delta_w;
  v_new_white_elo := greatest(100, v_match.white_elo + v_delta_w);
  v_new_black_elo := greatest(100, v_match.black_elo + v_delta_b);

  update public.matches
  set
    status = 'completed',
    winner = p_winner,
    result_reason = p_result_reason,
    elo_delta = v_delta_w,
    fen = coalesce(p_final_fen, fen),
    white_time_ms = coalesce(p_white_time_ms, white_time_ms),
    black_time_ms = coalesce(p_black_time_ms, black_time_ms),
    draw_offer_by = null,
    updated_at = now()
  where id = p_match_id;

  v_elo_col := case
    when v_match.category = 'bullet' then 'bullet'
    when v_match.category = 'blitz' then 'blitz'
    else 'rapid'
  end;

  -- Update White profile
  update public.profiles
  set
    elo_bullet   = case when v_elo_col = 'bullet' then greatest(100, elo_bullet + v_delta_w) else elo_bullet end,
    elo_blitz    = case when v_elo_col = 'blitz'  then greatest(100, elo_blitz  + v_delta_w) else elo_blitz  end,
    elo_rapid    = case when v_elo_col = 'rapid'  then greatest(100, elo_rapid  + v_delta_w) else elo_rapid  end,
    games_played = games_played + 1,
    wins         = wins   + case when p_winner = 'w' then 1 else 0 end,
    losses       = losses + case when p_winner = 'b' then 1 else 0 end,
    draws        = draws  + case when p_winner = 'draw' then 1 else 0 end,
    updated_at   = now()
  where id = v_match.white_id;

  -- Update Black profile
  update public.profiles
  set
    elo_bullet   = case when v_elo_col = 'bullet' then greatest(100, elo_bullet + v_delta_b) else elo_bullet end,
    elo_blitz    = case when v_elo_col = 'blitz'  then greatest(100, elo_blitz  + v_delta_b) else elo_blitz  end,
    elo_rapid    = case when v_elo_col = 'rapid'  then greatest(100, elo_rapid  + v_delta_b) else elo_rapid  end,
    games_played = games_played + 1,
    wins         = wins   + case when p_winner = 'b' then 1 else 0 end,
    losses       = losses + case when p_winner = 'w' then 1 else 0 end,
    draws        = draws  + case when p_winner = 'draw' then 1 else 0 end,
    updated_at   = now()
  where id = v_match.black_id;

  return jsonb_build_object(
    'already_completed', false,
    'white_elo_before', v_match.white_elo,
    'black_elo_before', v_match.black_elo,
    'white_delta', v_delta_w,
    'black_delta', v_delta_b,
    'white_elo_after', v_new_white_elo,
    'black_elo_after', v_new_black_elo
  );
end;
$$;

-- 5. Enable Supabase Realtime on matches and matchmaking_queue
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'matches'
  ) then
    alter publication supabase_realtime add table public.matches;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'matchmaking_queue'
  ) then
    alter publication supabase_realtime add table public.matchmaking_queue;
  end if;
end $$;
