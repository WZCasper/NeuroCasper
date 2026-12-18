// Cloudflare Cron Trigger handler (see wrangler.toml's [triggers] and
// src/index.ts's scheduled() export). Runs every 5 minutes, on Cloudflare's
// own infrastructure rather than a GitHub Actions runner -- the previous
// approach (scripts/checker.ts on a GitHub Actions cron) worked, but
// GitHub's scheduled-workflow timing isn't precise; delays of up to an hour
// are a known, documented GitHub Actions limitation for low-traffic repos,
// not a bug in the checker logic itself. Cloudflare Cron Triggers run on
// the same platform as the Worker and keep much tighter to schedule.
//
// Polls YouTube (fast /live redirect check + RSS + optional Data API) and
// TikTok (best-effort page check) for every tracked account, publishing or
// merging alerts via src/lib/publish.ts.
import { Api, GrammyError } from "grammy";
import {
  contentAlreadyPosted,
  deleteAdBroadcast,
  deletePendingMessageDeletion,
  findOpenPostPlatformForAccount,
  getChannelById,
  getUserById,
  listDueAdBroadcasts,
  listDuePendingMessageDeletions,
  listSocialAccountsByPlatform,
  touchLastCheckedAt,
  updateLastVideoId,
} from "./db.js";
import { broadcastAd, formatAdBroadcastSummary } from "./lib/ad-broadcast.js";
import { DEFAULT_CONCURRENCY, runWithConcurrency } from "./lib/concurrency.js";
import { closeLivePlatform, publishOrMerge } from "./lib/publish.js";
import { StreamerSerializer } from "./lib/streamer-serializer.js";
import { checkTiktokStatus } from "./lib/tiktok.js";
import {
  checkChannelLiveNow,
  checkIsCurrentlyLive,
  checkIsShort,
  fetchLatestVideo,
  getLiveBroadcastStatusForNewContent,
} from "./lib/youtube.js";
import type { Env, SocialAccountWithStreamer } from "./types.js";

async function checkYoutubeAccount(
  env: Env,
  api: Api,
  account: SocialAccountWithStreamer,
): Promise<void> {
  if (!account.platform_user_id) return;

  // Re-check anything already tracked as live, in case it ended since the
  // last run (a live stream keeps the same video id for its whole duration,
  // so the RSS feed alone never signals "it ended").
  const openPlatformRow = await findOpenPostPlatformForAccount(env, account.id);
  if (openPlatformRow) {
    const stillLive = await checkIsCurrentlyLive(openPlatformRow.content_id, env.YOUTUBE_API_KEY);
    if (!stillLive) await closeLivePlatform(env, api, account.id);
  }

  // Fast path: the channel's permanent /live redirect reflects live status
  // immediately, unlike the RSS feed below, which can take a long time
  // (minutes, sometimes tens of minutes) to list a just-started broadcast.
  // Only worth checking if nothing is already tracked as live for this
  // account -- otherwise the openPlatformRow re-check above already covers
  // it (findOpenPostPlatformForAccount is scoped to this social_account_id,
  // so a row found here is always this same YouTube account's own live
  // post, never some other platform's).
  if (!openPlatformRow) {
    const liveNow = await checkChannelLiveNow(account.platform_user_id, env.YOUTUBE_API_KEY);
    if (liveNow && !(await contentAlreadyPosted(env, account.id, liveNow.videoId))) {
      const channel = await getChannelById(env, account.streamer_channel_id);
      if (channel) {
        await publishOrMerge({
          env,
          api,
          channel,
          streamerId: account.streamer_id,
          streamerName: account.streamer_display_name,
          socialAccountId: account.id,
          platform: "youtube",
          kind: "live",
          url: `https://www.youtube.com/watch?v=${liveNow.videoId}`,
          contentId: liveNow.videoId,
          title: liveNow.title,
          thumbnailUrl: liveNow.thumbnailUrl,
        });
        await updateLastVideoId(env, account.id, liveNow.videoId);
        // Already posted this run via the fast path -- skip the RSS check
        // below so a still-lagging feed entry for the same video doesn't
        // get processed a second time in this same pass.
        return;
      }
    }
  }

  const latest = await fetchLatestVideo(account.platform_user_id);
  await touchLastCheckedAt(env, account.id);
  if (!latest || latest.videoId === account.last_video_id) return;

  // Belt-and-suspenders guard on top of the last_video_id check above:
  // YouTube's RSS feed can briefly stop listing a just-ended stream as the
  // latest entry while it's being converted to a VOD (see
  // contentAlreadyPosted's comment in src/db.ts), which can make
  // last_video_id drift to an older id for one poll. If that happens, the
  // feed later "reintroduces" the same video and the check above alone
  // would treat it as new. Skip (but still resync last_video_id) if this
  // exact video was already posted for this account, under either kind.
  if (await contentAlreadyPosted(env, account.id, latest.videoId)) {
    await updateLastVideoId(env, account.id, latest.videoId);
    return;
  }

  const channel = await getChannelById(env, account.streamer_channel_id);
  if (!channel) return;

  const liveStatus = await getLiveBroadcastStatusForNewContent(latest.videoId, env.YOUTUBE_API_KEY);

  if (liveStatus === "upcoming") {
    // Scheduled and saved, but not actually started -- YouTube creates and
    // lists the video resource (and fetchLatestVideo above picks it up) the
    // moment it's saved, well before the creator actually goes live. Post
    // NOTHING yet, only advance last_video_id so this same still-"upcoming"
    // entry doesn't get re-fetched and re-checked (including the 8-second
    // recheck delay above) on every single 5-minute tick between now and
    // whenever the scheduled time arrives. This does NOT depend on the fast
    // path above to notice the actual "went live" moment later: that path
    // (checkChannelLiveNow) runs independently of last_video_id on every
    // tick whenever this account has no open live post, so it still picks
    // up the transition to genuinely live on its own, with no further
    // involvement from this RSS-based path at all.
    await updateLastVideoId(env, account.id, latest.videoId);
    return;
  }

  // Shorts are never a live broadcast, so this only runs once liveStatus
  // has already come back "none" (never "live", and "upcoming" already
  // returned above) -- one fewer request on whichever of the other two
  // paths actually applies.
  const isShort = liveStatus === "none" && (await checkIsShort(latest.videoId));

  await publishOrMerge({
    env,
    api,
    channel,
    streamerId: account.streamer_id,
    streamerName: account.streamer_display_name,
    socialAccountId: account.id,
    platform: "youtube",
    kind: liveStatus === "live" ? "live" : isShort ? "short" : "video",
    url: `https://www.youtube.com/watch?v=${latest.videoId}`,
    contentId: latest.videoId,
    title: latest.title,
    thumbnailUrl: latest.thumbnailUrl,
  });

  await updateLastVideoId(env, account.id, latest.videoId);
}

async function checkTiktokAccount(env: Env, api: Api, account: SocialAccountWithStreamer): Promise<void> {
  const status = await checkTiktokStatus(account.platform_username);
  await touchLastCheckedAt(env, account.id);

  const openPlatformRow = await findOpenPostPlatformForAccount(env, account.id);
  if (openPlatformRow && !status.isLive) {
    await closeLivePlatform(env, api, account.id);
  }

  const channel = await getChannelById(env, account.streamer_channel_id);
  if (!channel) return;

  if (status.isLive && !openPlatformRow) {
    await publishOrMerge({
      env,
      api,
      channel,
      streamerId: account.streamer_id,
      streamerName: account.streamer_display_name,
      socialAccountId: account.id,
      platform: "tiktok",
      kind: "live",
      url: `https://www.tiktok.com/@${account.platform_username}/live`,
      contentId: status.roomId,
      title: "",
      // Best-effort: see extractLiveCoverUrl (src/lib/tiktok.ts) for how
      // reliable this is expected to be in practice -- often null, in
      // which case createNewPost (src/lib/publish.ts) renders the
      // generated fallback card exactly as it did before this existed.
      thumbnailUrl: status.coverUrl,
    });
  }

  if (status.latestVideoId && status.latestVideoId !== account.last_video_id) {
    await publishOrMerge({
      env,
      api,
      channel,
      streamerId: account.streamer_id,
      streamerName: account.streamer_display_name,
      socialAccountId: account.id,
      platform: "tiktok",
      kind: "video",
      url: status.latestVideoUrl ?? `https://www.tiktok.com/@${account.platform_username}`,
      contentId: status.latestVideoId,
      title: "",
      thumbnailUrl: null,
    });
    await updateLastVideoId(env, account.id, status.latestVideoId);
  }
}

interface CheckTask {
  platform: "youtube" | "tiktok";
  account: SocialAccountWithStreamer;
}

/** Runs one account's check, serialized against any other account of the
 * SAME streamer (see StreamerSerializer's comment for why), with the exact
 * per-platform error isolation the old sequential for-loops had: one
 * account failing is logged and never stops any other account's check. */
async function runAccountCheck(
  env: Env,
  api: Api,
  serializer: StreamerSerializer,
  task: CheckTask,
): Promise<void> {
  const { platform, account } = task;
  try {
    await serializer.run(account.streamer_id, () =>
      platform === "youtube" ? checkYoutubeAccount(env, api, account) : checkTiktokAccount(env, api, account),
    );
  } catch (err) {
    const label = platform === "youtube" ? "YouTube" : "TikTok";
    console.error(`${label} check failed for account ${account.id} (${account.platform_username})`, err);
  }
}

export async function runScheduledCheck(env: Env): Promise<void> {
  const api = new Api(env.BOT_TOKEN);

  const [youtubeAccounts, tiktokAccounts] = await Promise.all([
    listSocialAccountsByPlatform(env, "youtube"),
    listSocialAccountsByPlatform(env, "tiktok"),
  ]);

  console.log(`Checking ${youtubeAccounts.length} YouTube account(s) and ${tiktokAccounts.length} TikTok account(s)…`);

  // One combined pool across both platforms (not two separate pools run
  // back-to-back) so the two platforms' checks overlap each other too, not
  // just accounts within the same platform -- see src/lib/concurrency.ts
  // for why DEFAULT_CONCURRENCY is 6 and not "everything at once". Accounts
  // belonging to the same streamer (e.g. one streamer tracked on both
  // YouTube and TikTok) can now run concurrently with each other; `serializer`
  // is what keeps their publishOrMerge/closeLivePlatform calls from racing
  // (see StreamerSerializer's own comment for the cross-invocation case this
  // does NOT cover, which src/lib/publish.ts's claimPostSlot handles instead).
  const tasks: CheckTask[] = [
    ...youtubeAccounts.map((account): CheckTask => ({ platform: "youtube", account })),
    ...tiktokAccounts.map((account): CheckTask => ({ platform: "tiktok", account })),
  ];
  const serializer = new StreamerSerializer();

  await runWithConcurrency(tasks, DEFAULT_CONCURRENCY, (task) => runAccountCheck(env, api, serializer, task));

  // Deletes welcome messages whose configured delay has elapsed
  // (channels.welcome_delete_after_seconds, migrations/007).
  await flushDuePendingMessageDeletions(env, api).catch((err) =>
    console.error("flushDuePendingMessageDeletions failed:", err),
  );

  // Sends every "📢 РЕКЛАМА" post whose scheduled send_at has arrived
  // (migrations/013).
  await flushDueAdBroadcasts(env, api).catch((err) => console.error("flushDueAdBroadcasts failed:", err));

  console.log("Scheduled check done.");
}

/** Sends every scheduled "📢 РЕКЛАМА" post whose send_at has passed, then
 * DMs the super-admin who scheduled it an honest results summary -- they
 * are not watching live when a delayed post actually goes out, so this is
 * the only way they ever learn whether it worked. Unlike
 * flushDuePendingMessageDeletions below, a row here is deleted
 * unconditionally once broadcastAd has been attempted (success or
 * failure, in whole or in part): broadcastAd already isolates failures
 * per RECIPIENT inside one broadcast and reports them in the summary, and
 * nothing about a failed recipient would improve by retrying the entire
 * broadcast again on the next cron tick -- see deleteAdBroadcast's own
 * comment in src/db.ts. A broadcast that throws entirely (e.g. the D1
 * query itself fails) still gets its row removed rather than retried
 * forever, logged instead so it isn't silently lost. */
async function flushDueAdBroadcasts(env: Env, api: Api): Promise<void> {
  const due = await listDueAdBroadcasts(env);
  for (const broadcast of due) {
    try {
      const outcome = await broadcastAd(env, api, broadcast.target, {
        text: broadcast.text,
        photoFileId: broadcast.photo_file_id,
      });
      const createdByUser = await getUserById(env, broadcast.created_by_user_id);
      if (createdByUser) {
        await api
          .sendMessage(createdByUser.telegram_user_id, formatAdBroadcastSummary(outcome))
          .catch((err) => console.error(`Could not DM ad-broadcast results to user ${createdByUser.telegram_user_id}:`, err));
      }
    } catch (err) {
      console.error(`Scheduled ad_broadcasts row ${broadcast.id} failed entirely:`, err);
    } finally {
      await deleteAdBroadcast(env, broadcast.id);
    }
  }
}

/** Deletes every queued message whose delete_at has passed. A 400/403 from
 * Telegram (message already deleted by someone, chat gone, bot removed or
 * lacking rights) can never succeed on retry, so the row is dropped; anything
 * else (429 rate limit, 5xx, network error) leaves the row for the next run. */
async function flushDuePendingMessageDeletions(env: Env, api: Api): Promise<void> {
  const due = await listDuePendingMessageDeletions(env);
  for (const row of due) {
    try {
      await api.deleteMessage(row.telegram_chat_id, row.message_id);
      await deletePendingMessageDeletion(env, row.id);
    } catch (err) {
      const permanent = err instanceof GrammyError && (err.error_code === 400 || err.error_code === 403);
      if (permanent) {
        await deletePendingMessageDeletion(env, row.id);
      } else {
        console.error(`deleteMessage failed for message ${row.message_id} in chat ${row.telegram_chat_id}:`, err);
      }
    }
  }
}
