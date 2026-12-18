// D1 query helpers for the Worker. Covers both the bot's configuration
// tables (users, channels, streamers, social_accounts, extra_links) and,
// since the YouTube/TikTok checker moved here from a separate GitHub
// Actions script (see src/scheduled.ts), the posts/post_platforms tables
// too.
import type {
  ActivisionSessionRow,
  AdBroadcastRow,
  AdTarget,
  ChannelRow,
  CodAuthorizationRow,
  CodOnboardingProgressRow,
  Env,
  ExtraLinkRow,
  KickTokenRow,
  PendingMessageDeletionRow,
  Platform,
  PostKind,
  PostPlatformRow,
  PostRow,
  SessionState,
  SocialAccountRow,
  SocialAccountWithStreamer,
  StreamerRow,
  TriggerMatchMode,
  TriggerRow,
  UserRow,
} from "./types.js";
import { IDLE_SESSION } from "./types.js";

// ---------------------------------------------------------------------------
// users / session
// ---------------------------------------------------------------------------

export async function getOrCreateUser(
  env: Env,
  telegramUserId: number,
  username: string | undefined,
  firstName: string | undefined,
): Promise<UserRow> {
  const existing = await env.DB.prepare("SELECT * FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<UserRow>();

  if (existing) {
    if (existing.username !== (username ?? null) || existing.first_name !== (firstName ?? null)) {
      await env.DB.prepare(
        "UPDATE users SET username = ?, first_name = ?, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(username ?? null, firstName ?? null, existing.id)
        .run();
    }
    return existing;
  }

  const inserted = await env.DB.prepare(
    "INSERT INTO users (telegram_user_id, username, first_name) VALUES (?, ?, ?) RETURNING *",
  )
    .bind(telegramUserId, username ?? null, firstName ?? null)
    .first<UserRow>();

  if (!inserted) throw new Error("Failed to create user");
  return inserted;
}

export async function getUserById(env: Env, id: number): Promise<UserRow | null> {
  const row = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();
  return row ?? null;
}

/** Read-only lookup, unlike getOrCreateUser above -- used by the triggers
 * Mini App API (src/handlers/triggers-api.ts), which authenticates a
 * request via its validated Telegram initData (see
 * src/lib/telegram-webapp-auth.ts) rather than through the bot's own
 * ctx.dbUser middleware (src/bot.ts). Returns null rather than creating a
 * row for an unknown id -- by the time someone can open the Mini App at
 * all (a bot button, see buildTriggersSettingsView), they have already
 * talked to the bot at least once (e.g. /start), so a real visitor always
 * already has a row; null here means the initData, while cryptographically
 * genuine, names a Telegram user this bot has simply never seen. */
export async function getUserByTelegramId(env: Env, telegramUserId: number): Promise<UserRow | null> {
  const row = await env.DB.prepare("SELECT * FROM users WHERE telegram_user_id = ?").bind(telegramUserId).first<UserRow>();
  return row ?? null;
}

export async function getSession(env: Env, userId: number): Promise<SessionState> {
  const row = await env.DB.prepare("SELECT session_state FROM users WHERE id = ?")
    .bind(userId)
    .first<{ session_state: string | null }>();
  if (!row?.session_state) return IDLE_SESSION;
  try {
    return JSON.parse(row.session_state) as SessionState;
  } catch {
    return IDLE_SESSION;
  }
}

export async function setSession(env: Env, userId: number, state: SessionState): Promise<void> {
  const value = state.step === "idle" ? null : JSON.stringify(state);
  await env.DB.prepare("UPDATE users SET session_state = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(value, userId)
    .run();
}

// ---------------------------------------------------------------------------
// channels
// ---------------------------------------------------------------------------

export async function listChannelsByOwner(env: Env, ownerUserId: number): Promise<ChannelRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM channels WHERE owner_user_id = ? ORDER BY created_at ASC",
  )
    .bind(ownerUserId)
    .all<ChannelRow>();
  return results ?? [];
}

/** EVERY registered channel/group across the WHOLE bot, regardless of
 * owner -- deliberately NOT scoped by owner_user_id, unlike every other
 * listChannelsBy* function here. Only used by the "📢 РЕКЛАМА" feature's
 * "во все группы" target (src/lib/ad-broadcast.ts) -- that feature is
 * itself gated to two hardcoded super-admin usernames
 * (src/lib/super-admins.ts), not by channel ownership, so this
 * cross-tenant listing is intentional and safe to expose only there. */
export async function listAllChannels(env: Env): Promise<ChannelRow[]> {
  const { results } = await env.DB.prepare("SELECT * FROM channels ORDER BY created_at ASC").all<ChannelRow>();
  return results ?? [];
}

/** One row per DISTINCT owner across every registered channel -- a person
 * who owns three groups appears here once, not three times. Backs the
 * "📢 РЕКЛАМА" feature's "только админам групп" target: each distinct
 * owner gets the ad post as a single private message, never one copy per
 * group they happen to own. Same cross-tenant scope and the same
 * super-admin gating as listAllChannels above. */
export async function listDistinctChannelOwners(env: Env): Promise<UserRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT DISTINCT u.* FROM users u JOIN channels c ON c.owner_user_id = u.id",
  ).all<UserRow>();
  return results ?? [];
}

export async function getChannelById(env: Env, id: number): Promise<ChannelRow | null> {
  const row = await env.DB.prepare("SELECT * FROM channels WHERE id = ?").bind(id).first<ChannelRow>();
  return row ?? null;
}

export async function getChannelByOwnerAndChatId(
  env: Env,
  ownerUserId: number,
  telegramChatId: number,
): Promise<ChannelRow | null> {
  const row = await env.DB.prepare("SELECT * FROM channels WHERE owner_user_id = ? AND telegram_chat_id = ?")
    .bind(ownerUserId, telegramChatId)
    .first<ChannelRow>();
  return row ?? null;
}

/** Wipes every bot configuration for a Telegram chat — the channels row(s)
 * and, via ON DELETE CASCADE (D1 enforces foreign keys on every query, see
 * schema.sql's PRAGMA foreign_keys = ON and Cloudflare's docs on this --
 * unlike plain SQLite, this isn't a per-connection setting that could be
 * silently unset here), everything under them: streamers, social_accounts,
 * extra_links, posts, post_platforms, kick_tokens, kick_oauth_states,
 * post_claims. Matches on telegram_chat_id alone, not a specific owner --
 * channels has no UNIQUE constraint on telegram_chat_id by itself (only on
 * the (owner_user_id, telegram_chat_id) pair), so in principle more than
 * one admin could have registered the same physical chat; when the bot is
 * removed, all of them should be cleared, not just whichever owner's row
 * happens to be looked up first. Called from the my_chat_member handler
 * when the bot's own status in a chat becomes "left" or "kicked". */
export async function deleteChannelsByTelegramChatId(env: Env, telegramChatId: number): Promise<void> {
  await env.DB.prepare("DELETE FROM channels WHERE telegram_chat_id = ?").bind(telegramChatId).run();
}

/** Wipes ONE channel row (and, via the same ON DELETE CASCADE as
 * deleteChannelsByTelegramChatId above, everything registered under it) by
 * its own id. Unlike deleteChannelsByTelegramChatId, this does NOT touch
 * any other owner's registration of the same physical chat -- it is the
 * manual "🗑 Удалить группу из бота" button in /settings, which only ever
 * acts on the one row the caller already owns (the call site in
 * telegram.ts verifies ownership via getOwnedChannel before calling this),
 * so scoping by id rather than telegram_chat_id is deliberate: a person
 * tapping this button means "stop using the bot for MY OWN setup of this
 * chat", not "wipe everyone else's setup of it too". The automatic
 * kick/demoted-from-admin cleanup in the my_chat_member handler is a
 * genuinely different situation -- there the bot can no longer serve
 * ANYONE in that chat, so every owner's row is cleared -- which is why
 * that path deliberately keeps using deleteChannelsByTelegramChatId
 * instead of this function. */
export async function deleteChannelById(env: Env, channelId: number): Promise<void> {
  await env.DB.prepare("DELETE FROM channels WHERE id = ?").bind(channelId).run();
}

export async function createChannel(
  env: Env,
  ownerUserId: number,
  telegramChatId: number,
  title: string | undefined,
): Promise<ChannelRow> {
  const row = await env.DB.prepare(
    "INSERT INTO channels (owner_user_id, telegram_chat_id, title) VALUES (?, ?, ?) RETURNING *",
  )
    .bind(ownerUserId, telegramChatId, title ?? null)
    .first<ChannelRow>();
  if (!row) throw new Error("Failed to create channel");
  return row;
}

export async function updateChannelTemplate(env: Env, channelId: number, template: string): Promise<void> {
  await env.DB.prepare("UPDATE channels SET message_template = ? WHERE id = ?").bind(template, channelId).run();
}

export async function updateChannelVideoTemplate(env: Env, channelId: number, template: string): Promise<void> {
  await env.DB.prepare("UPDATE channels SET video_message_template = ? WHERE id = ?").bind(template, channelId).run();
}

export async function updateChannelShortsTemplate(env: Env, channelId: number, template: string): Promise<void> {
  await env.DB.prepare("UPDATE channels SET shorts_message_template = ? WHERE id = ?").bind(template, channelId).run();
}

/** The chat's settings row, looked up by Telegram chat ID alone -- used by
 * the chat_member handler, which knows only which chat someone joined, not
 * who registered it. Returns null when nobody has registered the chat with
 * /add_channel (the caller then applies the built-in defaults). Nothing
 * stops two different owners registering the same chat (UNIQUE is on the
 * (owner, chat) pair), so this deterministically takes the earliest
 * registration. */
export async function getChannelByTelegramChatId(env: Env, telegramChatId: number): Promise<ChannelRow | null> {
  const row = await env.DB.prepare("SELECT * FROM channels WHERE telegram_chat_id = ? ORDER BY id ASC LIMIT 1")
    .bind(telegramChatId)
    .first<ChannelRow>();
  return row ?? null;
}

/** Sets the chat's custom welcome text; null goes back to the built-in
 * default. Returns the updated row. */
export async function updateChannelWelcomeTemplate(
  env: Env,
  channelId: number,
  template: string | null,
): Promise<ChannelRow | null> {
  await env.DB.prepare("UPDATE channels SET welcome_template = ? WHERE id = ?").bind(template, channelId).run();
  return getChannelById(env, channelId);
}

/** Sets the chat's spam-phrase list (a JSON array, see
 * serializeSpamPhrases); null goes back to the built-in default list.
 * Returns the updated row. */
export async function updateChannelSpamPhrases(
  env: Env,
  channelId: number,
  phrasesJson: string | null,
): Promise<ChannelRow | null> {
  await env.DB.prepare("UPDATE channels SET spam_phrases = ? WHERE id = ?").bind(phrasesJson, channelId).run();
  return getChannelById(env, channelId);
}

/** Sets the chat's custom leave-announcement text (shown when a member
 * leaves/is removed); null goes back to the built-in default. Mirrors
 * updateChannelWelcomeTemplate above for the opposite event. Returns the
 * updated row. */
export async function updateChannelLeaveTemplate(
  env: Env,
  channelId: number,
  template: string | null,
): Promise<ChannelRow | null> {
  await env.DB.prepare("UPDATE channels SET leave_template = ? WHERE id = ?").bind(template, channelId).run();
  return getChannelById(env, channelId);
}

/** Sets the chat's AntiLink whitelist (a JSON array of hostnames, see
 * serializeAntilinkWhitelist in src/lib/antilink.ts); null/empty-array
 * behave the same way spam_phrases' "[]" does -- see that column's own
 * comment in schema.sql. Returns the updated row. */
export async function updateChannelAntilinkWhitelist(
  env: Env,
  channelId: number,
  whitelistJson: string | null,
): Promise<ChannelRow | null> {
  await env.DB.prepare("UPDATE channels SET antilink_whitelist = ? WHERE id = ?")
    .bind(whitelistJson, channelId)
    .run();
  return getChannelById(env, channelId);
}

/** Sets the chat's URL blacklist (a JSON array of entries, see
 * serializeUrlBlacklist in src/lib/antilink.ts); null/empty-array behave
 * the same way antilink_whitelist's does. Returns the updated row. */
export async function updateChannelUrlBlacklist(
  env: Env,
  channelId: number,
  blacklistJson: string | null,
): Promise<ChannelRow | null> {
  await env.DB.prepare("UPDATE channels SET url_blacklist = ? WHERE id = ?")
    .bind(blacklistJson, channelId)
    .run();
  return getChannelById(env, channelId);
}

export async function updateExtraLinkUrl(env: Env, linkId: number, url: string): Promise<void> {
  await env.DB.prepare("UPDATE extra_links SET url = ? WHERE id = ?").bind(url, linkId).run();
}

export type ChannelFlag =
  | "auto_pin"
  | "auto_unpin"
  | "welcome_enabled"
  | "spam_filter_enabled"
  | "leave_enabled"
  | "antilink_enabled"
  | "url_blacklist_enabled"
  | "hide_service_messages"
  | "cod_summary_enabled";

// Literal SQL per flag rather than interpolating the column name into the
// query string — `flag` is always a hardcoded literal from the call sites
// in src/handlers/telegram.ts today, but this keeps the query text fixed
// regardless, rather than relying on that staying true.
const TOGGLE_CHANNEL_FLAG_SQL: Record<ChannelFlag, string> = {
  auto_pin: "UPDATE channels SET auto_pin = 1 - auto_pin WHERE id = ?",
  auto_unpin: "UPDATE channels SET auto_unpin = 1 - auto_unpin WHERE id = ?",
  welcome_enabled: "UPDATE channels SET welcome_enabled = 1 - welcome_enabled WHERE id = ?",
  spam_filter_enabled: "UPDATE channels SET spam_filter_enabled = 1 - spam_filter_enabled WHERE id = ?",
  leave_enabled: "UPDATE channels SET leave_enabled = 1 - leave_enabled WHERE id = ?",
  antilink_enabled: "UPDATE channels SET antilink_enabled = 1 - antilink_enabled WHERE id = ?",
  url_blacklist_enabled: "UPDATE channels SET url_blacklist_enabled = 1 - url_blacklist_enabled WHERE id = ?",
  hide_service_messages: "UPDATE channels SET hide_service_messages = 1 - hide_service_messages WHERE id = ?",
  cod_summary_enabled: "UPDATE channels SET cod_summary_enabled = 1 - cod_summary_enabled WHERE id = ?",
};

export async function toggleChannelFlag(env: Env, channelId: number, flag: ChannelFlag): Promise<ChannelRow | null> {
  await env.DB.prepare(TOGGLE_CHANNEL_FLAG_SQL[flag]).bind(channelId).run();
  return getChannelById(env, channelId);
}

// ---------------------------------------------------------------------------
// streamers
// ---------------------------------------------------------------------------

export async function listStreamersByChannel(env: Env, channelId: number): Promise<StreamerRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM streamers WHERE channel_id = ? ORDER BY created_at ASC",
  )
    .bind(channelId)
    .all<StreamerRow>();
  return results ?? [];
}

export async function createStreamer(env: Env, channelId: number, displayName: string): Promise<StreamerRow> {
  const row = await env.DB.prepare(
    "INSERT INTO streamers (channel_id, display_name) VALUES (?, ?) RETURNING *",
  )
    .bind(channelId, displayName)
    .first<StreamerRow>();
  if (!row) throw new Error("Failed to create streamer");
  return row;
}

export async function getStreamerById(env: Env, id: number): Promise<StreamerRow | null> {
  const row = await env.DB.prepare("SELECT * FROM streamers WHERE id = ?").bind(id).first<StreamerRow>();
  return row ?? null;
}

/** Deletes a streamer and everything under it: schema.sql's ON DELETE
 * CASCADE takes care of social_accounts, extra_links, kick_tokens,
 * kick_oauth_states, posts and post_platforms — nothing about a removed
 * streamer is left behind. Callers that need to clean up state OUTSIDE
 * D1 first (e.g. unsubscribing a Kick webhook via src/lib/kick.ts's
 * unsubscribeFromEvents, which needs each kick_tokens row's access token
 * while it still exists) must do that before calling this — see
 * src/lib/removal.ts's removeStreamer, which is what every caller in this
 * codebase actually uses instead of calling this directly. */
export async function deleteStreamer(env: Env, id: number): Promise<void> {
  await env.DB.prepare("DELETE FROM streamers WHERE id = ?").bind(id).run();
}

// ---------------------------------------------------------------------------
// social_accounts (monitored platforms)
// ---------------------------------------------------------------------------

export async function listSocialAccountsByStreamer(
  env: Env,
  streamerId: number,
): Promise<SocialAccountRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM social_accounts WHERE streamer_id = ? ORDER BY created_at ASC",
  )
    .bind(streamerId)
    .all<SocialAccountRow>();
  return results ?? [];
}

/** All monitored accounts for a platform, joined with their streamer —
 * what the scheduled checker iterates over. */
export async function listSocialAccountsByPlatform(
  env: Env,
  platform: Platform,
): Promise<SocialAccountWithStreamer[]> {
  const { results } = await env.DB.prepare(
    `SELECT sa.*, s.display_name AS streamer_display_name, s.channel_id AS streamer_channel_id
     FROM social_accounts sa
     JOIN streamers s ON s.id = sa.streamer_id
     WHERE sa.platform = ?`,
  )
    .bind(platform)
    .all<SocialAccountWithStreamer>();
  return results ?? [];
}

export async function createSocialAccount(
  env: Env,
  streamerId: number,
  platform: Platform,
  platformUsername: string,
  platformUserId: string | null,
): Promise<SocialAccountRow> {
  const row = await env.DB.prepare(
    `INSERT INTO social_accounts (streamer_id, platform, platform_username, platform_user_id)
     VALUES (?, ?, ?, ?)
     RETURNING *`,
  )
    .bind(streamerId, platform, platformUsername, platformUserId)
    .first<SocialAccountRow>();
  if (!row) throw new Error("Failed to create social account");
  return row;
}

/** Unlinks one monitored platform account from its streamer. schema.sql's
 * ON DELETE CASCADE also removes its kick_tokens row (if any) and any
 * post_platforms rows referencing it (a post that had OTHER platforms
 * folded in keeps existing, just loses this one's button next time its
 * keyboard is rebuilt — it never renders a stale button for a since-removed
 * account, since nothing rebuilds a post's keyboard from social_accounts
 * directly). For a Kick account, the caller MUST unsubscribe from Kick's
 * webhook first (see src/lib/kick.ts's unsubscribeFromEvents) — this
 * function only touches D1 and has no way to reach Kick's API itself. See
 * src/lib/removal.ts's removeSocialAccount, which every caller in this
 * codebase actually uses instead of calling this directly. */
export async function deleteSocialAccount(env: Env, id: number): Promise<void> {
  await env.DB.prepare("DELETE FROM social_accounts WHERE id = ?").bind(id).run();
}

export async function updateLastVideoId(env: Env, socialAccountId: number, videoId: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE social_accounts SET last_video_id = ?, last_checked_at = datetime('now') WHERE id = ?",
  )
    .bind(videoId, socialAccountId)
    .run();
}

export async function touchLastCheckedAt(env: Env, socialAccountId: number): Promise<void> {
  await env.DB.prepare("UPDATE social_accounts SET last_checked_at = datetime('now') WHERE id = ?")
    .bind(socialAccountId)
    .run();
}

// ---------------------------------------------------------------------------
// Kick OAuth (streamer-authorized webhook subscription) — see schema.sql's
// comments on kick_oauth_states / kick_tokens and src/lib/kick.ts.
// ---------------------------------------------------------------------------

const KICK_OAUTH_STATE_TTL_MINUTES = 10;

export async function createKickOAuthState(
  env: Env,
  state: string,
  codeVerifier: string,
  streamerId: number,
  requestedByUserId: number,
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO kick_oauth_states (state, code_verifier, streamer_id, requested_by) VALUES (?, ?, ?, ?)",
  )
    .bind(state, codeVerifier, streamerId, requestedByUserId)
    .run();
}

/** Consumes (deletes) a Kick OAuth state row if it exists and hasn't
 * expired. Returns null for an unknown or expired state -- the caller
 * must treat that as "reject this callback", since an expired or reused
 * state is exactly the CSRF case this table exists to catch. */
export async function consumeKickOAuthState(
  env: Env,
  state: string,
): Promise<{ streamerId: number; requestedByUserId: number; codeVerifier: string } | null> {
  const row = await env.DB.prepare(
    `SELECT streamer_id, requested_by, code_verifier FROM kick_oauth_states
     WHERE state = ? AND created_at >= datetime('now', ?)`,
  )
    .bind(state, `-${KICK_OAUTH_STATE_TTL_MINUTES} minutes`)
    .first<{ streamer_id: number; requested_by: number; code_verifier: string }>();
  await env.DB.prepare("DELETE FROM kick_oauth_states WHERE state = ?").bind(state).run();
  if (!row) return null;
  return { streamerId: row.streamer_id, requestedByUserId: row.requested_by, codeVerifier: row.code_verifier };
}

export async function upsertKickToken(
  env: Env,
  socialAccountId: number,
  data: {
    broadcasterUserId: number;
    accessToken: string;
    refreshToken: string;
    expiresAt: string;
    eventSubscriptionId: string | null;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO kick_tokens
       (social_account_id, broadcaster_user_id, access_token, refresh_token, expires_at, event_subscription_id)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(social_account_id) DO UPDATE SET
       broadcaster_user_id = excluded.broadcaster_user_id,
       access_token = excluded.access_token,
       refresh_token = excluded.refresh_token,
       expires_at = excluded.expires_at,
       event_subscription_id = excluded.event_subscription_id,
       updated_at = datetime('now')`,
  )
    .bind(
      socialAccountId,
      data.broadcasterUserId,
      data.accessToken,
      data.refreshToken,
      data.expiresAt,
      data.eventSubscriptionId,
    )
    .run();
}

export async function getKickTokenBySocialAccount(
  env: Env,
  socialAccountId: number,
): Promise<KickTokenRow | null> {
  const row = await env.DB.prepare("SELECT * FROM kick_tokens WHERE social_account_id = ?")
    .bind(socialAccountId)
    .first<KickTokenRow>();
  return row ?? null;
}

/** Looked up by Kick's broadcaster_user_id, the only identifier a webhook
 * payload carries — see src/lib/kick.ts's handleWebhook. */
export async function getSocialAccountByKickBroadcasterId(
  env: Env,
  broadcasterUserId: number,
): Promise<SocialAccountRow | null> {
  const row = await env.DB.prepare(
    `SELECT sa.* FROM social_accounts sa
     JOIN kick_tokens kt ON kt.social_account_id = sa.id
     WHERE kt.broadcaster_user_id = ?`,
  )
    .bind(broadcasterUserId)
    .first<SocialAccountRow>();
  return row ?? null;
}

// ---------------------------------------------------------------------------
// extra_links (unmonitored, always-shown links — Twitch lives here now)
// ---------------------------------------------------------------------------

export async function listExtraLinksByStreamer(env: Env, streamerId: number): Promise<ExtraLinkRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM extra_links WHERE streamer_id = ? ORDER BY created_at ASC",
  )
    .bind(streamerId)
    .all<ExtraLinkRow>();
  return results ?? [];
}

export async function createExtraLink(
  env: Env,
  streamerId: number,
  label: string,
  url: string,
): Promise<ExtraLinkRow> {
  const row = await env.DB.prepare(
    "INSERT INTO extra_links (streamer_id, label, url) VALUES (?, ?, ?) RETURNING *",
  )
    .bind(streamerId, label, url)
    .first<ExtraLinkRow>();
  if (!row) throw new Error("Failed to create extra link");
  return row;
}

export async function deleteExtraLink(env: Env, id: number): Promise<void> {
  await env.DB.prepare("DELETE FROM extra_links WHERE id = ?").bind(id).run();
}

// ---------------------------------------------------------------------------
// posts / post_platforms
// ---------------------------------------------------------------------------

/** Minutes a 'video' or 'short' post stays eligible for another platform to merge into
 * (see schema.sql comment on `posts.kind`). 'live' posts don't need a
 * window: they stay open for as long as is_open=1. */
export const VIDEO_POST_MERGE_WINDOW_MINUTES = 15;

export async function findOpenPost(env: Env, streamerId: number, kind: PostKind): Promise<PostRow | null> {
  if (kind === "live") {
    const row = await env.DB.prepare(
      "SELECT * FROM posts WHERE streamer_id = ? AND kind = 'live' AND is_open = 1 ORDER BY created_at DESC LIMIT 1",
    )
      .bind(streamerId)
      .first<PostRow>();
    return row ?? null;
  }
  // BUG FIXED HERE: this hardcoded 'video' literal ignored the `kind`
  // argument entirely for anything that wasn't 'live' -- harmless back when
  // 'video' really was the only other PostKind value, but once 'short' was
  // added this meant findOpenPost(env, streamerId, "short") kept matching
  // an open VIDEO post instead (merging a new Short's platform row into an
  // unrelated video announcement whenever one happened to still be open
  // within the merge window), rather than ever matching on an open SHORT
  // post of its own, or correctly finding none and letting a new post get
  // created. `kind` must be bound here, not inlined as a literal.
  const row = await env.DB.prepare(
    `SELECT * FROM posts
     WHERE streamer_id = ? AND kind = ? AND is_open = 1
       AND created_at >= datetime('now', ?)
     ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(streamerId, kind, `-${VIDEO_POST_MERGE_WINDOW_MINUTES} minutes`)
    .first<PostRow>();
  return row ?? null;
}

export async function getPostById(env: Env, id: number): Promise<PostRow | null> {
  const row = await env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<PostRow>();
  return row ?? null;
}

export async function createPost(
  env: Env,
  streamerId: number,
  channelId: number,
  kind: PostKind,
  telegramChatId: number,
  telegramMessageId: number,
): Promise<PostRow> {
  const row = await env.DB.prepare(
    `INSERT INTO posts (streamer_id, channel_id, kind, telegram_chat_id, telegram_message_id)
     VALUES (?, ?, ?, ?, ?)
     RETURNING *`,
  )
    .bind(streamerId, channelId, kind, telegramChatId, telegramMessageId)
    .first<PostRow>();
  if (!row) throw new Error("Failed to create post");
  return row;
}

export async function addPostPlatform(
  env: Env,
  postId: number,
  socialAccountId: number,
  platform: Platform,
  contentId: string | null,
  url: string,
): Promise<PostPlatformRow> {
  const row = await env.DB.prepare(
    `INSERT INTO post_platforms (post_id, social_account_id, platform, content_id, url)
     VALUES (?, ?, ?, ?, ?)
     RETURNING *`,
  )
    .bind(postId, socialAccountId, platform, contentId, url)
    .first<PostPlatformRow>();
  if (!row) throw new Error("Failed to add post platform");
  return row;
}

/** Creates a post AND its first post_platforms row as ONE atomic D1 batch
 * (D1: "batched statements are SQL transactions"): both commit or neither
 * does. createNewPost used to do createPost() then addPostPlatform() as two
 * separate awaits inside one try/catch; if the first committed and the
 * second threw (transient D1 error), the catch only logged, leaving a posts
 * row with is_open = 1 and NO post_platforms row. Nothing references such an
 * orphan's social account, so no "stream ended" event can ever close it,
 * while findOpenPost keeps matching it -- so every later live/video detection
 * for that streamer merged into the dead post and no new Telegram message was
 * ever sent again. Confirmed in production: three orphaned 'live' posts, one
 * of them silent for 9 days. The second statement uses LAST_INSERT_ROWID()
 * so no read sits between the two writes. */
export async function createPostWithPlatform(
  env: Env,
  streamerId: number,
  channelId: number,
  kind: PostKind,
  telegramChatId: number,
  telegramMessageId: number,
  socialAccountId: number,
  platform: Platform,
  contentId: string | null,
  url: string,
): Promise<{ post: PostRow; postPlatform: PostPlatformRow }> {
  const results = await env.DB.batch<PostRow | PostPlatformRow>([
    env.DB.prepare(
      `INSERT INTO posts (streamer_id, channel_id, kind, telegram_chat_id, telegram_message_id)
       VALUES (?, ?, ?, ?, ?)
       RETURNING *`,
    ).bind(streamerId, channelId, kind, telegramChatId, telegramMessageId),
    env.DB.prepare(
      `INSERT INTO post_platforms (post_id, social_account_id, platform, content_id, url)
       VALUES (LAST_INSERT_ROWID(), ?, ?, ?, ?)
       RETURNING *`,
    ).bind(socialAccountId, platform, contentId, url),
  ]);
  // noUncheckedIndexedAccess: index 0/1 are `| undefined` to the compiler.
  const post = results[0]?.results[0] as PostRow | undefined;
  const postPlatform = results[1]?.results[0] as PostPlatformRow | undefined;
  if (!post || !postPlatform) throw new Error("createPostWithPlatform: batch did not return both rows");
  return { post, postPlatform };
}

export async function listPostPlatforms(env: Env, postId: number): Promise<PostPlatformRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM post_platforms WHERE post_id = ? ORDER BY created_at ASC",
  )
    .bind(postId)
    .all<PostPlatformRow>();
  return results ?? [];
}

export async function listOpenPostPlatforms(env: Env, postId: number): Promise<PostPlatformRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM post_platforms WHERE post_id = ? AND ended = 0 ORDER BY created_at ASC",
  )
    .bind(postId)
    .all<PostPlatformRow>();
  return results ?? [];
}

/**
 * Finds the currently-open post_platforms row for this social account that
 * belongs to a LIVE post specifically -- never to a 'video' post.
 *
 * BUG FIXED HERE (reported live: "video post's button disappears after a
 * few minutes"): the original query had no `posts.kind` filter at all, so
 * it matched the open post_platforms row of a 'video' post just as readily
 * as a 'live' one -- the two callers in src/scheduled.ts use this
 * function's result to ask "is the stream we're tracking for this account
 * still live?" and, if not, call closeLivePlatform to close it out. Video
 * posts have NO such "stream" concept and their post_platforms row never
 * gets `ended` set to 1 (see closeLivePlatform's own doc comment in
 * src/lib/publish.ts -- it is explicitly a no-op for 'video' posts), so on
 * the very next cron tick (every 5 minutes) after a brand-new video
 * announcement, this query used to hand that video's own still-open row
 * back as if it were a live stream to re-check. checkIsCurrentlyLive then
 * (correctly) reports a plain video as not live, and closeLivePlatform
 * trims the "button" (the platform link) right off the video post,
 * mistaking it for a stream that just ended. findOpenPost (used when
 * actually publishing/merging a post) already scopes every query by
 * `kind` for exactly this reason -- this was the one query in the file
 * that didn't, and it is the one this bug lived in.
 *
 * `post_platforms.*` (not a bare `*`) is deliberate: `posts` and
 * `post_platforms` both have their own `id` column, and a bare `*` on this
 * JOIN would return both under the same JSON key, with the later one
 * silently overwriting the row's own id when D1 turns the result into an
 * object.
 */
export async function findOpenPostPlatformForAccount(
  env: Env,
  socialAccountId: number,
): Promise<PostPlatformRow | null> {
  const row = await env.DB.prepare(
    `SELECT post_platforms.* FROM post_platforms
     JOIN posts ON posts.id = post_platforms.post_id
     WHERE post_platforms.social_account_id = ?
       AND post_platforms.ended = 0
       AND posts.kind = 'live'
     ORDER BY post_platforms.created_at DESC
     LIMIT 1`,
  )
    .bind(socialAccountId)
    .first<PostPlatformRow>();
  return row ?? null;
}

/** True if this exact piece of content (by platform content_id, e.g. a
 * YouTube video id) was already posted for this social account, in ANY
 * post -- live or video, open or closed. Was defined but unused; now used
 * by src/scheduled.ts as a guard against re-announcing the same stream
 * once it turns into a VOD: YouTube's RSS feed can briefly stop listing a
 * video as the latest entry while it's mid-transition from "live" to
 * "video", which can make last_video_id drift to an older id for one poll
 * and then "see" the same content_id again as if it were new when the feed
 * catches up. Checking post_platforms directly catches that regardless of
 * what last_video_id currently holds. */
export async function contentAlreadyPosted(
  env: Env,
  socialAccountId: number,
  contentId: string,
): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT id FROM post_platforms WHERE social_account_id = ? AND content_id = ? LIMIT 1",
  )
    .bind(socialAccountId, contentId)
    .first<{ id: number }>();
  return row !== null;
}

export async function closePostPlatform(env: Env, id: number): Promise<void> {
  await env.DB.prepare("UPDATE post_platforms SET ended = 1 WHERE id = ?").bind(id).run();
}

export async function closePost(env: Env, id: number): Promise<void> {
  await env.DB.prepare("UPDATE posts SET is_open = 0, closed_at = datetime('now') WHERE id = ?")
    .bind(id)
    .run();
}

// ---------------------------------------------------------------------------
// post_claims (cross-invocation duplicate-post guard — see schema.sql's
// comment on this table and publishOrMerge's comment in src/lib/publish.ts)
// ---------------------------------------------------------------------------

/** A claim older than this is treated as abandoned by a request that died
 * mid-flight (Worker CPU/wall-clock limit, uncaught crash) before it could
 * release its own claim, and is safe to steal — a normal claim -> send
 * Telegram message -> createPost -> release cycle finishes in well under a
 * second, so 30 seconds is generous headroom, not a tight deadline. */
const POST_CLAIM_STALE_AFTER_SECONDS = 30;

/** D1 wraps the underlying SQLite error as an Error whose .message is
 * "D1_ERROR: UNIQUE constraint failed: ..." and whose .cause is itself an
 * Error with the same "UNIQUE constraint failed: ..." text but without the
 * "D1_ERROR: " prefix — confirmed empirically against a local D1 instance
 * (wrangler dev), since this exact shape isn't documented anywhere. Checked
 * on both .message and .cause so this keeps working even if a future D1
 * version stops wrapping one of the two. */
function isUniqueConstraintError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.message.includes("UNIQUE constraint failed")) return true;
  return err.cause instanceof Error && err.cause.message.includes("UNIQUE constraint failed");
}

/** Attempts to atomically claim the right to create a brand-new post for
 * this streamer+kind. Returns true if the caller may proceed (send the
 * Telegram message, then createPost + addPostPlatform, then ALWAYS
 * releasePostSlot — success or failure, in a finally); false if another
 * request already holds a live claim, meaning the caller should back off
 * briefly and retry publishOrMerge from the top instead of sending
 * anything — see its comment in src/lib/publish.ts. */
export async function claimPostSlot(env: Env, streamerId: number, kind: PostKind): Promise<boolean> {
  try {
    await env.DB.prepare("INSERT INTO post_claims (streamer_id, kind) VALUES (?, ?)").bind(streamerId, kind).run();
    return true;
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
  }

  // The INSERT above hit an existing claim. Steal it if it's stale (see
  // POST_CLAIM_STALE_AFTER_SECONDS) instead of leaving this streamer+kind
  // permanently unable to open a new post because some earlier request
  // never got to release its own claim.
  const result = await env.DB.prepare(
    `UPDATE post_claims SET claimed_at = datetime('now')
     WHERE streamer_id = ? AND kind = ? AND claimed_at < datetime('now', ?)`,
  )
    .bind(streamerId, kind, `-${POST_CLAIM_STALE_AFTER_SECONDS} seconds`)
    .run();
  return result.meta.changes > 0;
}

export async function releasePostSlot(env: Env, streamerId: number, kind: PostKind): Promise<void> {
  await env.DB.prepare("DELETE FROM post_claims WHERE streamer_id = ? AND kind = ?").bind(streamerId, kind).run();
}

// ---------------------------------------------------------------------------
// /report — see migrations/004_add_user_reports.sql for the schema and the
// collusion-guard rationale (UNIQUE(reported_user_id, chat_telegram_id)).
// ---------------------------------------------------------------------------

/** Records a report of reportedUserId, filed by reporterUserId, from the
 * chat identified by chatTelegramId. Returns "created" for a genuinely new
 * report; "already_reported_from_this_chat" if this exact chat has
 * already filed a report against this same person (the UNIQUE constraint
 * caught it) -- this is the collusion guard doing its job, not an error,
 * so the caller should tell the reporter their target already has an
 * active report from this chat rather than presenting this as a failure. */
export async function createUserReport(
  env: Env,
  reportedUserId: number,
  reporterUserId: number,
  chatTelegramId: number,
): Promise<"created" | "already_reported_from_this_chat"> {
  try {
    await env.DB.prepare(
      "INSERT INTO user_reports (reported_user_id, reporter_user_id, chat_telegram_id) VALUES (?, ?, ?)",
    )
      .bind(reportedUserId, reporterUserId, chatTelegramId)
      .run();
    return "created";
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
    return "already_reported_from_this_chat";
  }
}

/** How many DISTINCT chats have filed a report against reportedUserId.
 * This -- not a raw row count -- is the number the auto-ban threshold is
 * checked against, since the UNIQUE constraint already guarantees at most
 * one row per (reportedUserId, chat), making a plain COUNT(*) equivalent
 * to this in practice; COUNT(DISTINCT chat_telegram_id) is used anyway to
 * make that invariant explicit at the call site rather than relying on
 * readers to know it holds from the schema alone. */
export async function countDistinctReportingChats(env: Env, reportedUserId: number): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(DISTINCT chat_telegram_id) AS count FROM user_reports WHERE reported_user_id = ?",
  )
    .bind(reportedUserId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

export async function updateChannelWelcomeDeleteAfter(
  env: Env,
  channelId: number,
  seconds: number,
): Promise<ChannelRow | null> {
  await env.DB.prepare("UPDATE channels SET welcome_delete_after_seconds = ? WHERE id = ?")
    .bind(seconds, channelId)
    .run();
  return getChannelById(env, channelId);
}

// ---------------------------------------------------------------------------
// pending_message_deletions -- see migrations/007_add_welcome_delete_after.sql
// ---------------------------------------------------------------------------

/** Queues a message for deletion `deleteAfterSeconds` from now (a positive
 * integer; callers skip this entirely for "never delete"). delete_at is
 * computed once, here, as an absolute time. */
export async function createPendingMessageDeletion(
  env: Env,
  telegramChatId: number,
  messageId: number,
  deleteAfterSeconds: number,
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO pending_message_deletions (telegram_chat_id, message_id, delete_at) VALUES (?, ?, datetime('now', ?))",
  )
    .bind(telegramChatId, messageId, `+${Math.floor(deleteAfterSeconds)} seconds`)
    .run();
}

/** Rows whose delete_at has passed, oldest first, capped so one sweep after
 * a long outage can't run unbounded (the rest are picked up next run). */
export async function listDuePendingMessageDeletions(env: Env): Promise<PendingMessageDeletionRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM pending_message_deletions WHERE delete_at <= datetime('now') ORDER BY delete_at ASC LIMIT 200",
  ).all<PendingMessageDeletionRow>();
  return results ?? [];
}

export async function deletePendingMessageDeletion(env: Env, id: number): Promise<void> {
  await env.DB.prepare("DELETE FROM pending_message_deletions WHERE id = ?").bind(id).run();
}

// ---------------------------------------------------------------------------
// "📢 РЕКЛАМА" -- ad broadcasts (migrations/013). Only a DELAYED post is ever
// stored here; an immediate ("🚀 Отправить сейчас") one is sent directly from
// the callback handler in src/handlers/telegram.ts and never becomes a row
// at all -- see schema.sql's own comment on this table for why.
// ---------------------------------------------------------------------------

/** Queues a delayed ad post. `sendAt` must already be an absolute ISO-ish
 * `datetime('now', ...)`-compatible string (UTC) -- computed once by the
 * caller (see parseAdScheduleTime in src/lib/ad-broadcast.ts), never
 * recomputed here, for the same reason createPendingMessageDeletion's own
 * delete_at is absolute rather than a relative delay. */
export async function createAdBroadcast(
  env: Env,
  createdByUserId: number,
  text: string | null,
  photoFileId: string | null,
  target: AdTarget,
  sendAt: string,
): Promise<AdBroadcastRow> {
  const row = await env.DB.prepare(
    `INSERT INTO ad_broadcasts (created_by_user_id, text, photo_file_id, target, send_at)
     VALUES (?, ?, ?, ?, ?)
     RETURNING *`,
  )
    .bind(createdByUserId, text, photoFileId, target, sendAt)
    .first<AdBroadcastRow>();
  if (!row) throw new Error("Failed to create ad broadcast");
  return row;
}

/** Every still-pending broadcast, due or not, soonest first -- for the
 * "📋 Запланированные рассылки" list screen, where a super-admin can cancel
 * one before its time comes. */
export async function listPendingAdBroadcasts(env: Env): Promise<AdBroadcastRow[]> {
  const { results } = await env.DB.prepare("SELECT * FROM ad_broadcasts ORDER BY send_at ASC LIMIT 200").all<AdBroadcastRow>();
  return results ?? [];
}

/** Broadcasts whose send_at has passed -- what the cron sweep
 * (flushDueAdBroadcasts in src/scheduled.ts) actually sends. Same shape as
 * listDuePendingMessageDeletions above. */
export async function listDueAdBroadcasts(env: Env): Promise<AdBroadcastRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM ad_broadcasts WHERE send_at <= datetime('now') ORDER BY send_at ASC LIMIT 50",
  ).all<AdBroadcastRow>();
  return results ?? [];
}

export async function getAdBroadcastById(env: Env, id: number): Promise<AdBroadcastRow | null> {
  const row = await env.DB.prepare("SELECT * FROM ad_broadcasts WHERE id = ?").bind(id).first<AdBroadcastRow>();
  return row ?? null;
}

/** Removes a broadcast -- either because a super-admin cancelled it before
 * its time, or because the cron sweep just finished attempting it (sent or
 * not; broadcastAd in src/lib/ad-broadcast.ts never retries a failed
 * target on a later tick, same one-shot philosophy as an immediate send). */
export async function deleteAdBroadcast(env: Env, id: number): Promise<void> {
  await env.DB.prepare("DELETE FROM ad_broadcasts WHERE id = ?").bind(id).run();
}

// ---------------------------------------------------------------------------
// Call of Duty / Activision integration
// ---------------------------------------------------------------------------

/** Sets the per-chat Activision API `title` code override (see
 * ChannelRow.cod_title_code's own comment); null goes back to
 * DEFAULT_COD_TITLE_CODE in src/lib/cod-client.ts. Returns the updated row. */
export async function updateChannelCodTitleCode(
  env: Env,
  channelId: number,
  titleCode: string | null,
): Promise<ChannelRow | null> {
  await env.DB.prepare("UPDATE channels SET cod_title_code = ? WHERE id = ?").bind(titleCode, channelId).run();
  return getChannelById(env, channelId);
}

/** Sets the per-chat hour (0-23, Moscow time) the daily CoD summary sends
 * at (see ChannelRow.cod_summary_hour_msk's own comment); null goes back
 * to DEFAULT_COD_SUMMARY_HOUR_MSK (23) in src/scheduled-cod-summary.ts.
 * Returns the updated row. */
export async function updateChannelCodSummaryHour(
  env: Env,
  channelId: number,
  hourMsk: number | null,
): Promise<ChannelRow | null> {
  await env.DB.prepare("UPDATE channels SET cod_summary_hour_msk = ? WHERE id = ?").bind(hourMsk, channelId).run();
  return getChannelById(env, channelId);
}

/** Records that the summary was just sent for this channel today (Moscow
 * calendar date) -- src/scheduled-cod-summary.ts's own guard against
 * sending twice if the hourly cron fires more than once within the same
 * matching hour. Called only after a successful sendMessage, never before. */
export async function updateChannelCodSummaryLastSentDate(
  env: Env,
  channelId: number,
  moscowDate: string,
): Promise<void> {
  await env.DB.prepare("UPDATE channels SET cod_summary_last_sent_date = ? WHERE id = ?").bind(moscowDate, channelId).run();
}

/** One member's "authorization" (display name + Activision tag) for one
 * chat, or null if that Telegram user hasn't gone through it in this chat. */
export async function getCodAuthorization(
  env: Env,
  channelId: number,
  telegramUserId: number,
): Promise<CodAuthorizationRow | null> {
  return env.DB.prepare("SELECT * FROM cod_authorizations WHERE channel_id = ? AND telegram_user_id = ?")
    .bind(channelId, telegramUserId)
    .first<CodAuthorizationRow>();
}

/** Creates or updates one member's authorization for one chat --
 * UNIQUE(channel_id, telegram_user_id) means a repeat run (e.g. the member
 * answers the 2 questions again) overwrites their previous answers rather
 * than creating a second row. Stored forever, as the owner asked -- there
 * is no TTL/expiry anywhere in this path. Returns the resulting row. */
export async function upsertCodAuthorization(
  env: Env,
  channelId: number,
  telegramUserId: number,
  displayName: string,
  activisionTag: string,
): Promise<CodAuthorizationRow> {
  await env.DB.prepare(
    `INSERT INTO cod_authorizations (channel_id, telegram_user_id, display_name, activision_tag)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(channel_id, telegram_user_id) DO UPDATE SET
       display_name = excluded.display_name,
       activision_tag = excluded.activision_tag,
       updated_at = datetime('now')`,
  )
    .bind(channelId, telegramUserId, displayName, activisionTag)
    .run();
  const row = await getCodAuthorization(env, channelId, telegramUserId);
  if (!row) throw new Error(`upsertCodAuthorization: row missing immediately after its own upsert (channel ${channelId}, user ${telegramUserId})`);
  return row;
}

/** Every member authorized in one chat, oldest-first -- the list the daily
 * summary (src/scheduled-cod-summary.ts) iterates over for that chat. */
export async function listCodAuthorizationsByChannel(env: Env, channelId: number): Promise<CodAuthorizationRow[]> {
  const { results } = await env.DB.prepare("SELECT * FROM cod_authorizations WHERE channel_id = ? ORDER BY created_at ASC")
    .bind(channelId)
    .all<CodAuthorizationRow>();
  return results ?? [];
}

/** Removes one member's authorization -- the one place this "forever"
 * data can go away, and only on an explicit request (owner or the member
 * themselves), never automatically. */
export async function deleteCodAuthorization(env: Env, channelId: number, telegramUserId: number): Promise<void> {
  await env.DB.prepare("DELETE FROM cod_authorizations WHERE channel_id = ? AND telegram_user_id = ?")
    .bind(channelId, telegramUserId)
    .run();
}

/** The bot's own Activision session (singleton row, id always 1), or null
 * if it has never been set up at all. */
export async function getActivisionSession(env: Env): Promise<ActivisionSessionRow | null> {
  return env.DB.prepare("SELECT * FROM activision_session WHERE id = 1").first<ActivisionSessionRow>();
}

/** Creates or updates the bot's singleton Activision session row.
 * `patch` only overwrites the fields it includes -- e.g. passing just
 * `{ cookieValue }` (the common case: the owner refreshed the manual
 * cookie but email/password haven't changed) leaves email/password as
 * they already were, rather than nulling them out. Returns the resulting
 * row. */
export async function upsertActivisionSession(
  env: Env,
  patch: { email?: string | null; password?: string | null; cookieValue?: string | null },
): Promise<ActivisionSessionRow> {
  const current = await getActivisionSession(env);
  const email = "email" in patch ? (patch.email ?? null) : (current?.email ?? null);
  const password = "password" in patch ? (patch.password ?? null) : (current?.password ?? null);
  const cookieValue = "cookieValue" in patch ? (patch.cookieValue ?? null) : (current?.cookie_value ?? null);
  await env.DB.prepare(
    `INSERT INTO activision_session (id, email, password, cookie_value)
     VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       email = excluded.email,
       password = excluded.password,
       cookie_value = excluded.cookie_value,
       updated_at = datetime('now')`,
  )
    .bind(email, password, cookieValue)
    .run();
  const row = await getActivisionSession(env);
  if (!row) throw new Error("upsertActivisionSession: row missing immediately after its own upsert");
  return row;
}

// ---------------------------------------------------------------------------
// Call of Duty onboarding (черновик, см. cod_onboarding_progress в schema.sql)
// ---------------------------------------------------------------------------

/** Текущий прогресс диалога для одного участника в одном чате, или null,
 * если никакого диалога сейчас не идёт (ещё не начат, уже завершён, или
 * никогда не начинался). */
export async function getCodOnboardingProgress(
  env: Env,
  channelId: number,
  telegramUserId: number,
): Promise<CodOnboardingProgressRow | null> {
  return env.DB.prepare("SELECT * FROM cod_onboarding_progress WHERE channel_id = ? AND telegram_user_id = ?")
    .bind(channelId, telegramUserId)
    .first<CodOnboardingProgressRow>();
}

/** Начинает диалог с вопроса 1 -- ON CONFLICT перезаписывает (а не
 * плодит вторую строку), если по какой-то причине для этой пары уже
 * существовал незавершённый черновик (например, бот уже один раз
 * задавал вопрос, но участник не ответил, а потом событие вступления
 * обработалось ещё раз). */
export async function startCodOnboarding(env: Env, channelId: number, telegramUserId: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO cod_onboarding_progress (channel_id, telegram_user_id, step, display_name)
     VALUES (?, ?, 'awaiting_name', NULL)
     ON CONFLICT(channel_id, telegram_user_id) DO UPDATE SET
       step = 'awaiting_name',
       display_name = NULL`,
  )
    .bind(channelId, telegramUserId)
    .run();
}

/** Переводит диалог на вопрос 2, запомнив ответ на вопрос 1. */
export async function advanceCodOnboardingToTag(
  env: Env,
  channelId: number,
  telegramUserId: number,
  displayName: string,
): Promise<void> {
  await env.DB.prepare(
    "UPDATE cod_onboarding_progress SET step = 'awaiting_tag', display_name = ? WHERE channel_id = ? AND telegram_user_id = ?",
  )
    .bind(displayName, channelId, telegramUserId)
    .run();
}

/** Убирает черновик -- вызывается после того, как оба ответа получены и
 * upsertCodAuthorization уже создал настоящую запись, либо если диалог
 * нужно отменить по другой причине. */
export async function deleteCodOnboardingProgress(env: Env, channelId: number, telegramUserId: number): Promise<void> {
  await env.DB.prepare("DELETE FROM cod_onboarding_progress WHERE channel_id = ? AND telegram_user_id = ?")
    .bind(channelId, telegramUserId)
    .run();
}

/** Every channel with cod_summary_enabled = 1 -- what the daily cron
 * (src/scheduled-cod-summary.ts) iterates over, across ALL owners (not
 * scoped to one owner's channels like listChannelsByOwner above), since
 * the cron is a single global job covering every registered chat. */
export async function listChannelsWithCodSummaryEnabled(env: Env): Promise<ChannelRow[]> {
  const { results } = await env.DB.prepare("SELECT * FROM channels WHERE cod_summary_enabled = 1 ORDER BY id ASC").all<ChannelRow>();
  return results ?? [];
}

// ---------------------------------------------------------------------------
// triggers (словесные триггеры, см. schema.sql / src/lib/triggers.ts)
// ---------------------------------------------------------------------------

/** Every trigger for one chat, oldest-first -- both what the Mini App list
 * screen shows (src/handlers/triggers-api.ts) and the order
 * findMatchingTrigger (src/lib/triggers.ts) checks them in, so the
 * first-created matching trigger is always the one that answers when more
 * than one would otherwise match the same message. */
export async function listTriggersByChannel(env: Env, channelId: number): Promise<TriggerRow[]> {
  const { results } = await env.DB.prepare("SELECT * FROM triggers WHERE channel_id = ? ORDER BY created_at ASC, id ASC")
    .bind(channelId)
    .all<TriggerRow>();
  return results ?? [];
}

export async function getTriggerById(env: Env, id: number): Promise<TriggerRow | null> {
  const row = await env.DB.prepare("SELECT * FROM triggers WHERE id = ?").bind(id).first<TriggerRow>();
  return row ?? null;
}

export async function createTrigger(
  env: Env,
  channelId: number,
  triggerText: string,
  matchMode: TriggerMatchMode,
  responseText: string,
): Promise<TriggerRow> {
  const row = await env.DB.prepare(
    `INSERT INTO triggers (channel_id, trigger_text, match_mode, response_text)
     VALUES (?, ?, ?, ?)
     RETURNING *`,
  )
    .bind(channelId, triggerText, matchMode, responseText)
    .first<TriggerRow>();
  if (!row) throw new Error(`createTrigger: INSERT ... RETURNING produced no row (channel ${channelId})`);
  return row;
}

/** `patch` only overwrites the fields it includes, same convention as
 * upsertActivisionSession above -- e.g. editing just the response text
 * doesn't require re-sending the trigger text/match mode untouched. */
export async function updateTrigger(
  env: Env,
  id: number,
  patch: { trigger_text?: string; match_mode?: TriggerMatchMode; response_text?: string },
): Promise<TriggerRow | null> {
  const current = await getTriggerById(env, id);
  if (!current) return null;
  const triggerText = patch.trigger_text ?? current.trigger_text;
  const matchMode = patch.match_mode ?? current.match_mode;
  const responseText = patch.response_text ?? current.response_text;
  await env.DB.prepare(
    `UPDATE triggers SET trigger_text = ?, match_mode = ?, response_text = ?, updated_at = datetime('now') WHERE id = ?`,
  )
    .bind(triggerText, matchMode, responseText, id)
    .run();
  return getTriggerById(env, id);
}

export async function deleteTrigger(env: Env, id: number): Promise<void> {
  await env.DB.prepare("DELETE FROM triggers WHERE id = ?").bind(id).run();
}
