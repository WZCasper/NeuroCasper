import { Bot, Context, GrammyError, InlineKeyboard, Keyboard } from "grammy";
import type { Message } from "grammy/types";
import {
  advanceCodOnboardingToTag,
  countDistinctReportingChats,
  createAdBroadcast,
  createChannel,
  createExtraLink,
  createKickOAuthState,
  createPendingMessageDeletion,
  createSocialAccount,
  createStreamer,
  createUserReport,
  deleteAdBroadcast,
  deleteChannelById,
  deleteChannelsByTelegramChatId,
  deleteCodOnboardingProgress,
  deleteExtraLink,
  getActivisionSession,
  getAdBroadcastById,
  getChannelById,
  getChannelByOwnerAndChatId,
  getChannelByTelegramChatId,
  getCodOnboardingProgress,
  getStreamerById,
  listChannelsByOwner,
  listCodAuthorizationsByChannel,
  listExtraLinksByStreamer,
  listPendingAdBroadcasts,
  listSocialAccountsByStreamer,
  listStreamersByChannel,
  listTriggersByChannel,
  setSession,
  startCodOnboarding,
  toggleChannelFlag,
  type ChannelFlag,
  updateChannelAntilinkWhitelist,
  updateChannelCodSummaryHour,
  updateChannelCodTitleCode,
  updateChannelShortsTemplate,
  updateChannelLeaveTemplate,
  updateChannelSpamPhrases,
  updateChannelTemplate,
  updateChannelUrlBlacklist,
  updateChannelVideoTemplate,
  updateChannelWelcomeDeleteAfter,
  updateChannelWelcomeTemplate,
  updateExtraLinkUrl,
  upsertActivisionSession,
  upsertCodAuthorization,
} from "../db.js";
import {
  broadcastAd,
  formatAdBroadcastSummary,
  formatUtcSendAtAsMinsk,
  isAdBroadcastContentValid,
  parseAdScheduleTime,
} from "../lib/ad-broadcast.js";
import { bioLooksLikeSpam, escapeHtml, isMemberStatus } from "../lib/chat-membership.js";
import { buildBotDeletePermissionWarning, toggleConfirmationText } from "../lib/moderation-permissions.js";
import { isJoinOrLeaveServiceMessage } from "../lib/service-messages.js";
import { isSuperAdminUsername } from "../lib/super-admins.js";
import { findMatchingTrigger } from "../lib/triggers.js";
import { resolveCodSummaryHourMsk, resolveCodTitleCode } from "../lib/cod-client.js";
import {
  formatOnboardingComplete,
  INVALID_TAG_FORMAT_MESSAGE,
  isValidAnswerText,
  looksLikeActivisionTag,
  QUESTION_1_NAME,
  QUESTION_2_ACTIVISION_TAG,
} from "../lib/cod-onboarding.js";
import {
  formatChannelChoiceButtonLabel,
  formatHomeButtonLabel,
  HOME_MENU_BUTTON_LABEL,
  parseChannelChoicePress,
  parseHomeKeyboardPress,
  type HomeKeyboardPress,
} from "../lib/home-keyboard.js";
import {
  DEFAULT_LEAVE_TEMPLATE,
  DEFAULT_WELCOME_DELETE_AFTER_SECONDS,
  DEFAULT_WELCOME_TEMPLATE,
  LEAVE_TEMPLATE_MAX_LENGTH,
  SPAM_PHRASE_MAX_LENGTH,
  SPAM_PHRASE_MIN_LENGTH,
  SPAM_PHRASE_PAGE_SIZE,
  TELEGRAM_CAPTION_LIMIT,
  WELCOME_TEMPLATE_MAX_LENGTH,
  addSpamPhrases,
  formatDeleteAfter,
  removeSpamPhraseAt,
  renderLeaveText,
  renderWelcomeText,
  resolveLeaveTemplate,
  resolveSpamPhrases,
  resolveWelcomeTemplate,
  serializeSpamPhrases,
  validateLeaveTemplate,
  validateWelcomeDeleteAfterMinutes,
  validateWelcomeTemplate,
  type SpamPhraseSkipReason,
} from "../lib/moderation-settings.js";
import {
  ANTILINK_WHITELIST_PAGE_SIZE,
  URL_BLACKLIST_PAGE_SIZE,
  addBlacklistEntries,
  addWhitelistEntries,
  formatDeletionReasonMessage,
  messageHasBlacklistedLink,
  messageHasDisallowedLink,
  removeBlacklistEntryAt,
  removeWhitelistEntryAt,
  resolveAntilinkWhitelist,
  resolveUrlBlacklist,
  serializeAntilinkWhitelist,
  serializeUrlBlacklist,
  type DeletionReason,
  type WhitelistSkipReason,
} from "../lib/antilink.js";
import { estimateRegistrationDate, formatApproximateRegistrationDate } from "../lib/registration-date-estimate.js";
import { buildAuthorizationUrl, generatePkcePair } from "../lib/kick.js";
import { DEFAULT_TEMPLATE } from "../lib/message-templates.js";
import { removeSocialAccount, removeStreamer } from "../lib/removal.js";
import { IDLE_SESSION } from "../types.js";
import type { AdTarget, ChannelRow, Env, Platform, SessionState, StreamerRow, UserRow } from "../types.js";

export interface BotContext extends Context {
  dbUser: UserRow;
  session: SessionState;
}

const ALL_PLATFORMS: Platform[] = ["youtube", "tiktok", "kick"];
const PLATFORM_DISPLAY: Record<Platform, string> = { youtube: "YouTube", tiktok: "TikTok", kick: "Kick" };

export function registerHandlers(bot: Bot<BotContext>, env: Env): void {
  bot.command("start", async (ctx) => {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply(
      "NeuroINFO следит за стримерами на YouTube/TikTok/Kick и присылает уведомление «в эфире» или «новое видео» " +
        "в ваш Telegram-канал или группу — с кнопкой на каждую платформу, плюс любые дополнительные ссылки " +
        "(Twitch, Discord и т.д.), которые показываются в каждом уведомлении независимо от того, какая " +
        "платформа его вызвала.\n\n" +
        "Настройка:\n" +
        "1) Добавьте меня админом (с правом «закреплять сообщения») в канал или группу.\n" +
        "2) Зарегистрируйте её:\n" +
        "   • Группа: отправьте /add_channel прямо в группе.\n" +
        "   • Канал: перешлите мне сюда, в личку, любой пост из канала.\n" +
        "3) Вернитесь в эту личку и отправьте /add_social, чтобы привязать стримера.\n" +
        "4) Команда /settings в любой момент — изменить текст уведомления, поведение закрепления, а также " +
        "отвязать, изменить или удалить любую соцсеть/ссылку стримера (раздел «👤 Управлять стримерами»).\n\n" +
        "Если один и тот же стример одновременно в эфире на нескольких отслеживаемых платформах, я объединяю " +
        "это в одно сообщение с кнопкой на каждую платформу вместо дублей.\n\n" +
        "Модерация в группах (где я админ): приветствую новых участников, а команда /report в ответ на сообщение " +
        "позволяет пожаловаться на участника — если на него жалуются минимум 2 разные группы, я блокирую его на 30 дней.",
    );
  });

  bot.command("add_channel", async (ctx) => {
    const chat = ctx.chat;
    if (chat.type === "private") {
      await ctx.reply(
        "Отправьте /add_channel прямо в группе, куда должны приходить уведомления — а для канала перешлите мне сюда любой пост из него.",
      );
      return;
    }
    if (chat.type !== "group" && chat.type !== "supergroup") {
      await ctx.reply("Это работает только в группах/супергруппах. Для каналов перешлите мне пост в личку.");
      return;
    }
    if (!ctx.from) return;

    const botMember = await ctx.getChatMember(ctx.me.id).catch(() => null);
    if (!botMember || botMember.status !== "administrator") {
      await ctx.reply(
        "Сначала сделайте меня админом здесь (права на публикацию и закрепление сообщений), потом снова отправьте /add_channel.",
      );
      return;
    }

    const userMember = await ctx.getChatMember(ctx.from.id).catch(() => null);
    if (!userMember || (userMember.status !== "creator" && userMember.status !== "administrator")) {
      await ctx.reply("Зарегистрировать эту группу может только её админ.");
      return;
    }

    const existing = await getChannelByOwnerAndChatId(env, ctx.dbUser.id, chat.id);
    if (existing) {
      await ctx.reply("Эта группа уже зарегистрирована. Напишите мне в личку /add_social, чтобы привязать стримера.");
      return;
    }

    await createChannel(env, ctx.dbUser.id, chat.id, chat.title);
    await ctx.reply("✅ Зарегистрировано! Напишите мне в личку /add_social, чтобы привязать стримера YouTube/TikTok.");
  });

  bot.command("add_social", async (ctx) => {
    if (ctx.chat.type !== "private") {
      await ctx.reply("Напишите мне в личные сообщения, чтобы добавить стримера — группы/каналы только для уведомлений.");
      return;
    }
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    const channels = await listChannelsByOwner(env, ctx.dbUser.id);
    if (channels.length === 0) {
      await ctx.reply("Вы ещё не зарегистрировали канал или группу — см. /start.");
      return;
    }
    const only = channels.length === 1 ? channels[0] : undefined;
    if (only) await promptStreamerChoice(ctx, env, only, false);
    else await promptChannelChoice(ctx, channels);
  });

  bot.command("settings", async (ctx) => {
    if (ctx.chat.type !== "private") {
      await ctx.reply("Напишите мне в личные сообщения, чтобы изменить настройки.");
      return;
    }
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    const channels = await listChannelsByOwner(env, ctx.dbUser.id);
    if (channels.length === 0) {
      await ctx.reply("Вы ещё не зарегистрировали канал или группу — см. /start.");
      return;
    }
    await sendChannelChoiceKeyboard(ctx, channels);
  });

  bot.command("report", async (ctx) => {
    await handleReportCommand(ctx, env);
  });

  bot.on("my_chat_member", async (ctx) => {
    await handleMyChatMemberUpdate(ctx, env);
  });

  bot.on("chat_member", async (ctx) => {
    await handleChatMemberUpdate(ctx, env);
  });

  bot.on("callback_query:data", async (ctx) => {
    const [scope, ...rest] = ctx.callbackQuery.data.split(":");
    // No try/finally here on purpose: Telegram only honors the FIRST
    // answerCallbackQuery call for a given callback_query_id -- a second
    // call still reports {ok: true}, but has no visible effect for the
    // user (confirmed by multiple independent real-world bot-framework
    // bug reports hitting exactly this). If a handler below throws, this
    // line is simply never reached, which leaves that one answer
    // opportunity free for bot.catch (src/bot.ts) to actually use -- to
    // show the user a real error alert instead of nothing happening. If
    // this line answered unconditionally (as it used to, in a finally
    // block) it would "use up" that one answer with an empty, silent one
    // moments before the error even reached bot.catch, which is exactly
    // what made a thrown error here look to the user like the button
    // simply doing nothing: see bot.catch's own comment for the concrete
    // case (a moderation toggle on a column a pending migration hadn't
    // added yet) that this was traced to.
    if (scope === "soc") await handleAddSocialCallback(ctx, env, rest);
    else if (scope === "set") await handleSettingsCallback(ctx, env, rest);
    else if (scope === "ad") await handleAdCallback(ctx, env, rest);
    await ctx.answerCallbackQuery().catch(() => undefined);
  });

  // Catch-all for every incoming message: private-chat messages (forwarded
  // channel posts for registration, free-text replies for the multi-step
  // flows below) and, separately, group/supergroup messages (AntiLink).
  // Channel posts are a different Bot API update type (channel_post,
  // which this bot doesn't subscribe to), so they never reach this
  // handler at all -- nothing here applies to channels.
  bot.on("message", async (ctx) => {
    if (ctx.chat.type === "group" || ctx.chat.type === "supergroup") {
      await handleGroupMessage(ctx, env);
      return;
    }
    if (ctx.chat.type !== "private") return;

    if (ctx.message.forward_origin?.type === "channel") {
      await registerChannelFromForward(ctx, env);
      return;
    }

    // Нажатие кнопки ReplyKeyboard снизу (см. HOME_SECTION_BUTTONS/
    // handleHomeKeyboardPress ниже) — Telegram прислал её текст как
    // обычное текстовое сообщение. Проверяется РАНЬШЕ цепочки
    // session.step: нажатие такой кнопки — явное намерение сменить
    // раздел, даже если пользователь был посреди ввода чего-то другого
    // (ровно как «Отмена» у инлайн-экранов ввода уже сбрасывает сессию —
    // см. комментарий у case "mod" в handleModerationCallback). Список
    // каналов владельца нужен здесь, чтобы сопоставить текст кнопки
    // (теперь содержащий НАЗВАНИЕ канала, не id — см. home-keyboard.ts)
    // с конкретным channelId.
    if (ctx.message.text) {
      const ownedChannels = await listChannelsByOwner(env, ctx.dbUser.id);

      const pressedButton = parseHomeKeyboardPress(ctx.message.text, ownedChannels);
      if (pressedButton) {
        await handleHomeKeyboardPress(ctx, env, pressedButton);
        return;
      }

      // Нажатие кнопки выбора канала (sendChannelChoiceKeyboard выше) —
      // тот же принцип: текст кнопки сверяется со СПИСКОМ реальных
      // каналов владельца, а не разбирается как число/id.
      const chosenChannelId = parseChannelChoicePress(ctx.message.text, ownedChannels);
      if (chosenChannelId !== null) {
        const channel = await getChannelById(env, chosenChannelId);
        if (channel) {
          await renderChannelSettings(ctx, env, channel);
          await sendHomeKeyboard(ctx, channel);
        }
        return;
      }

      // "📢 РЕКЛАМА" -- показывается в sendChannelChoiceKeyboard ТОЛЬКО
      // суперадминам, но нажатие ReplyKeyboard-кнопки приходит как ОБЫЧНЫЙ
      // текст, который в принципе может напечатать кто угодно, даже не
      // видевший саму кнопку -- isSuperAdminUsername поэтому проверяется
      // здесь заново, а не только один раз при показе кнопки.
      if (ctx.message.text === AD_BROADCAST_BUTTON_LABEL && isSuperAdminUsername(ctx.from?.username)) {
        await renderAdHome(ctx, env);
        return;
      }
    }

    const session = ctx.session;
    if (session.step === "awaiting_streamer_name") {
      await handleStreamerNameInput(ctx, env, session.data);
    } else if (session.step === "awaiting_social_username") {
      await handleSocialUsernameInput(ctx, env, session.data);
    } else if (session.step === "awaiting_link_label") {
      await handleLinkLabelInput(ctx, env, session.data);
    } else if (session.step === "awaiting_link_url") {
      await handleLinkUrlInput(ctx, env, session.data);
    } else if (session.step === "awaiting_link_url_edit") {
      await handleLinkUrlEditInput(ctx, env, session.data);
    } else if (session.step === "awaiting_template") {
      await handleTemplateInput(ctx, env, session.data);
    } else if (session.step === "awaiting_video_template") {
      await handleVideoTemplateInput(ctx, env, session.data);
    } else if (session.step === "awaiting_shorts_template") {
      await handleShortsTemplateInput(ctx, env, session.data);
    } else if (session.step === "awaiting_welcome_template") {
      await handleWelcomeTemplateInput(ctx, env, session.data);
    } else if (session.step === "awaiting_welcome_delete_after") {
      await handleWelcomeDeleteAfterInput(ctx, env, session.data);
    } else if (session.step === "awaiting_leave_template") {
      await handleLeaveTemplateInput(ctx, env, session.data);
    } else if (session.step === "awaiting_spam_phrases") {
      await handleSpamPhrasesInput(ctx, env, session.data);
    } else if (session.step === "awaiting_antilink_whitelist") {
      await handleAntilinkWhitelistInput(ctx, env, session.data);
    } else if (session.step === "awaiting_url_blacklist") {
      await handleUrlBlacklistInput(ctx, env, session.data);
    } else if (session.step === "awaiting_cod_cookie") {
      await handleCodCookieInput(ctx, env, session.data);
    } else if (session.step === "awaiting_cod_title_code") {
      await handleCodTitleCodeInput(ctx, env, session.data);
    } else if (session.step === "awaiting_cod_summary_hour") {
      await handleCodSummaryHourInput(ctx, env, session.data);
    } else if (session.step === "awaiting_ad_content") {
      await handleAdContentInput(ctx, env);
    } else if (session.step === "awaiting_ad_schedule_time") {
      await handleAdScheduleTimeInput(ctx, env, session.data);
    }
  });
}

// ---------------------------------------------------------------------------
// AntiLink: проверяет каждое обычное сообщение в группе/супергруппе, пока
// antilink_enabled включён у этого чата, и удаляет его, если там есть хотя
// бы одна ссылка не из белого списка (см. src/lib/antilink.ts — там же
// вся логика извлечения ссылок и сравнения с белым списком).
// ---------------------------------------------------------------------------

/** Админы и создатель группы не фильтруются -- иначе сам владелец или
 * любой назначенный им админ не смог бы отправить в своей же группе ни
 * одной ссылки, не добавив предварительно её домен в белый список. Это
 * не настраиваемая опция: освобождение администраторов от такого фильтра
 * — почти универсально ожидаемое поведение для подобных ботов, отдельный
 * тумблер на этот счёт не запрашивался. */
async function isExemptFromAntilink(ctx: BotContext, chatId: number, userId: number): Promise<boolean> {
  const member = await ctx.api.getChatMember(chatId, userId).catch((err) => {
    console.error(`getChatMember failed while checking AntiLink exemption for user ${userId} in chat ${chatId}:`, err);
    return null;
  });
  // Fails OPEN on purpose, the same reasoning as the report/bio-spam ban
  // check in handleMemberJoined above: if the status check itself fails
  // (a transient API error), wrongly deleting a real administrator's
  // message is worse than occasionally missing one spam link while the
  // API is having trouble -- and the next offending message from a
  // genuine non-admin still gets caught normally.
  if (!member) return true;
  return member.status === "creator" || member.status === "administrator";
}

/** Обрабатывает одно сообщение как возможный ответ на onboarding-диалог
 * Activision (см. startCodOnboarding в handleMemberJoined выше) для
 * конкретного (channelId, telegramUserId). Возвращает true, если
 * сообщение действительно было таким ответом и обработано -- вызывающий
 * код (handleGroupMessage) в этом случае не должен давать сообщению дойти
 * до дальнейшей обработки (АнтиСсылка и т.д.). Возвращает false, если для
 * этого пользователя сейчас нет активного диалога -- сообщение самое
 * обычное, никак не связанное с онбордингом. */
async function handleCodOnboardingAnswer(
  ctx: BotContext,
  env: Env,
  channelId: number,
  telegramUserId: number,
  text: string,
): Promise<boolean> {
  const progress = await getCodOnboardingProgress(env, channelId, telegramUserId).catch((err) => {
    console.error(`getCodOnboardingProgress failed for user ${telegramUserId} in channel ${channelId}:`, err);
    return null;
  });
  if (!progress) return false;

  if (progress.step === "awaiting_name") {
    if (!isValidAnswerText(text)) {
      await ctx.reply("Имя не должно быть пустым и не длиннее 100 символов. Попробуйте ещё раз.");
      return true;
    }
    await advanceCodOnboardingToTag(env, channelId, telegramUserId, text.trim());
    await ctx.reply(QUESTION_2_ACTIVISION_TAG);
    return true;
  }

  // progress.step === "awaiting_tag" (единственный другой вариант по
  // типу CodOnboardingProgressRow.step).
  if (!isValidAnswerText(text) || !looksLikeActivisionTag(text)) {
    await ctx.reply(INVALID_TAG_FORMAT_MESSAGE);
    return true;
  }
  // display_name гарантированно не null на шаге "awaiting_tag" --
  // advanceCodOnboardingToTag выше всегда заполняет его при переходе на
  // этот шаг, и это единственное место, которое его туда ставит.
  const displayName = progress.display_name ?? "";
  const activisionTag = text.trim();
  await upsertCodAuthorization(env, channelId, telegramUserId, displayName, activisionTag);
  await deleteCodOnboardingProgress(env, channelId, telegramUserId);
  await ctx.reply(formatOnboardingComplete(displayName, activisionTag));
  return true;
}

async function handleGroupMessage(ctx: BotContext, env: Env): Promise<void> {
  const chat = ctx.chat;
  const message = ctx.message;
  // bot.on("message", ...) в registerHandlers всегда даёт контекст с
  // chat/message — тот же случай, что и в handleReportCommand выше:
  // BotContext сам по себе типизирует их как опциональные.
  if (!chat || !message) return;
  if (chat.type !== "group" && chat.type !== "supergroup") return;
  if (!ctx.from || ctx.from.is_bot) return; // ничьи сообщения от ботов (включая сервисные) не трогаем

  const channel = await getChannelByTelegramChatId(env, chat.id).catch((err) => {
    console.error(`getChannelByTelegramChatId failed for chat ${chat.id} while checking AntiLink/blacklist:`, err);
    return null;
  });
  // Ни у antilink_enabled, ни у url_blacklist_enabled, ни у
  // hide_service_messages нет предположения "включено, пока не
  // зарегистрировано иначе" — все трое выключены по умолчанию (см.
  // комментарии у этих колонок в schema.sql), так что незарегистрированный
  // чат (channel === null) просто ничего не фильтрует.
  if (!channel) return;

  // Ответ на вопрос онбординга Activision (см. startCodOnboarding в
  // handleMemberJoined выше) -- проверяется РАНЬШЕ АнтиСсылки/чёрного
  // списка ниже: ответ на вопрос 2 (сам тег) почти всегда содержит "#",
  // но это не ссылка, так что конфликта с ними по сути нет, однако если
  // участник сейчас в этом диалоге, его сообщение должно обрабатываться
  // именно как ответ, а не попадать под случайную последующую фильтрацию.
  if (message.text) {
    const handled = await handleCodOnboardingAnswer(ctx, env, channel.id, ctx.from.id, message.text);
    if (handled) return;
  }

  // Словесные триггеры (см. schema.sql / src/lib/triggers.ts) -- НЕЗАВИСИМАЯ
  // проверка, не return'ится дальше: сработавший триггер не отменяет и не
  // заменяет собой проверку АнтиСсылки/чёрного списка ниже на этом же
  // сообщении (у сообщения может одновременно быть и триггерное слово, и
  // запрещённая ссылка -- это два никак не связанных друг с другом правила).
  if (message.text) {
    const triggers = await listTriggersByChannel(env, channel.id);
    const matched = findMatchingTrigger(message.text, triggers);
    if (matched) {
      await ctx.reply(matched.response_text, { reply_parameters: { message_id: message.message_id } }).catch((err) => {
        console.error(`sendMessage (триггер ${matched.id}) не удался в чате ${chat.id}:`, err);
      });
    }
  }

  // Скрытие служебного сообщения Telegram «X вступил(а) в группу» / «X
  // покинул(а) группу» — не текст самого бота (см. welcome_enabled/
  // leave_enabled выше, они независимы от этого тумблера), а системная
  // строка, которую вставляет сама платформа. Проверяется и обрабатывается
  // раньше АнтиСсылки/чёрного списка ниже: у такого сообщения всё равно
  // нет текста/ссылок, так что раньше выйти из функции здесь не меняет их
  // результат, но избавляет от лишней работы.
  if (channel.hide_service_messages && isJoinOrLeaveServiceMessage(message)) {
    await ctx.api.deleteMessage(chat.id, message.message_id).catch((err) => {
      console.error(`deleteMessage (service message) failed for message ${message.message_id} in chat ${chat.id}:`, err);
    });
    return;
  }

  // Две независимые причины удалить сообщение — АнтиСсылка (вайтлист,
  // домен целиком) и чёрный список (конкретная ссылка/канал), каждая со
  // своим собственным тумблером. `deletionReason` (а не просто boolean)
  // запоминает, КАКАЯ именно из двух сработала, чтобы можно было
  // сообщить точную причину в группе ниже. Проверка чёрного списка
  // пропускается, если АнтиСсылка уже решила удалить — нет смысла
  // проверять оба, раз результат (удаление) один и тот же в любом случае.
  let deletionReason: DeletionReason | null = null;
  if (channel.antilink_enabled) {
    const whitelist = resolveAntilinkWhitelist(channel.antilink_whitelist);
    if (messageHasDisallowedLink(message, whitelist)) deletionReason = "antilink";
  }
  if (!deletionReason && channel.url_blacklist_enabled) {
    const blacklist = resolveUrlBlacklist(channel.url_blacklist);
    if (messageHasBlacklistedLink(message, blacklist)) deletionReason = "blacklist";
  }
  if (!deletionReason) return;

  if (await isExemptFromAntilink(ctx, chat.id, ctx.from.id)) return;

  await ctx.api.deleteMessage(chat.id, message.message_id).catch((err) => {
    console.error(`deleteMessage (AntiLink/blacklist) failed for message ${message.message_id} in chat ${chat.id}:`, err);
  });

  // Сообщаем ПОЧЕМУ сообщение удалено — отдельным сообщением в группу, а
  // не ответом (reply) на удалённое: Telegram не позволяет ответить на
  // сообщение, которого уже не существует к этому моменту. Имя
  // собирается тем же способом, что и в handleMemberJoined/
  // handleMemberLeft выше (первое+последнее имя Telegram, без общей
  // функции — то же самое прямое инлайн-выражение, что и там, ради
  // единообразия с уже существующим стилем этого файла).
  const displayName = ctx.from.last_name ? `${ctx.from.first_name} ${ctx.from.last_name}` : ctx.from.first_name;
  // Без parse_mode (обычный текст) — ровно как задокументировано в
  // formatDeletionReasonMessage: displayName — это first_name/last_name
  // из Telegram, которые пользователь задаёт сам произвольным текстом, и
  // без parse_mode Telegram не интерпретирует в нём "<"/"&" как разметку,
  // так что отдельное экранирование здесь не нужно.
  await ctx.api.sendMessage(chat.id, formatDeletionReasonMessage(displayName, deletionReason)).catch((err) => {
    console.error(`sendMessage (deletion reason) failed in chat ${chat.id}:`, err);
  });
}

// ---------------------------------------------------------------------------
// Присутствие бота в группе/канале: добавление (с проверкой, что добавил
// админ), исключение (полная очистка настроек этого чата), назначение
// прав администратора отдельным более поздним действием.
// ---------------------------------------------------------------------------

/** Сколько РАЗНЫХ групп должны пожаловаться на одного человека (через
 * /report), прежде чем бот начнёт банить его при попытке вступить в любую
 * группу, где сам является админом. См. схему user_reports и
 * countDistinctReportingChats в src/db.ts — почему это именно «разных
 * групп», а не «разных людей одной группы». */
const REPORT_BAN_THRESHOLD = 2;

/** Секунд в 30 днях — срок временного бана, как для срабатывания по
 * порогу жалоб, так и для срабатывания по bio-спам-фильтру. Единый срок
 * для обоих триггеров: разная длительность для «жалобы» и «спам-bio» не
 * была запрошена, а лишние настраиваемые параметры без явного запроса
 * добавляют сложность без пользы. */
const REPORT_BAN_DURATION_SECONDS = 30 * 24 * 60 * 60;

/** Банит userId в chatId на REPORT_BAN_DURATION_SECONDS (Telegram сам
 * снимет бан по истечении срока — until_date, а не отдельная запись в
 * нашей БД о том, до какого числа длится бан: если человек всё ещё
 * состоит в «чёрном списке» после разбана по времени и попытается
 * вступить снова, тот же самый chat_member-обработчик отработает заново и
 * забанит его на новый срок). Ошибки не выбрасывает наружу — например,
 * если у бота вдруг нет прав ограничивать участников в этом конкретном
 * чате — только логирует, чтобы разовый сбой одной операции не обрывал
 * остальную обработку обновления.
 */
async function banMemberTemporarily(ctx: BotContext, chatId: number, userId: number): Promise<void> {
  const untilDate = Math.floor(Date.now() / 1000) + REPORT_BAN_DURATION_SECONDS;
  await ctx.api
    .banChatMember(chatId, userId, { until_date: untilDate })
    .catch((err) => console.error(`banChatMember failed for user ${userId} in chat ${chatId}:`, err));
}

async function handleReportCommand(ctx: BotContext, env: Env): Promise<void> {
  const chat = ctx.chat;
  if (!chat) return; // bot.command("report", ...) всегда даёт message-контекст с chat, но BotContext сам по себе типизирует его как опциональный
  if (chat.type !== "group" && chat.type !== "supergroup") {
    await ctx.reply("Команда /report работает только в группах.");
    return;
  }

  const target = ctx.message?.reply_to_message?.from;
  if (!target) {
    await ctx.reply("Ответьте командой /report на сообщение того, на кого хотите пожаловаться.");
    return;
  }
  if (target.is_bot) {
    await ctx.reply("Нельзя пожаловаться на бота.");
    return;
  }
  const reporter = ctx.from;
  if (!reporter) return;
  if (target.id === reporter.id) {
    await ctx.reply("Нельзя пожаловаться на самого себя.");
    return;
  }

  // Заявитель должен САМ сейчас быть участником этой группы (не вышедшим
  // сразу после подачи жалобы, не кем-то без реального отношения к
  // группе) — см. обсуждение при выборе этого решения.
  const reporterMember = await ctx.api.getChatMember(chat.id, reporter.id).catch((err) => {
    console.error(`getChatMember (report) failed for reporter ${reporter.id} in chat ${chat.id}:`, err);
    return null;
  });
  if (!reporterMember || !isMemberStatus(reporterMember)) {
    await ctx.reply("Подать жалобу может только действующий участник этой группы.");
    return;
  }

  // Если БД недоступна, честно говорим, что жалоба НЕ записана, — иначе
  // человек останется уверен, что пожаловался (глобальный bot.catch
  // только пишет в лог и ничего не отвечает пользователю).
  let reportCount: number;
  try {
    const outcome = await createUserReport(env, target.id, reporter.id, chat.id);
    if (outcome === "already_reported_from_this_chat") {
      await ctx.reply("На этого участника уже есть активная жалоба от этой группы.");
      return;
    }
    reportCount = await countDistinctReportingChats(env, target.id);
  } catch (err) {
    console.error(`/report failed to record or count a report against user ${target.id} in chat ${chat.id}:`, err);
    await ctx.reply("Не удалось обработать жалобу из-за временной ошибки. Попробуйте ещё раз чуть позже.");
    return;
  }

  if (reportCount >= REPORT_BAN_THRESHOLD) {
    await banMemberTemporarily(ctx, chat.id, target.id);
    await ctx.reply(
      `Жалоба принята. На этого участника набралось ${reportCount} жалоб(ы) из разных групп — он временно заблокирован в этой группе на 30 дней.`,
    );
  } else {
    await ctx.reply(
      `Жалоба принята (${reportCount} из ${REPORT_BAN_THRESHOLD} групп, необходимых для блокировки).`,
    );
  }
}

async function handleMyChatMemberUpdate(ctx: BotContext, env: Env): Promise<void> {
  const update = ctx.myChatMember;
  if (!update) return;
  const chat = update.chat;
  if (chat.type !== "group" && chat.type !== "supergroup" && chat.type !== "channel") return;

  const wasMember = isMemberStatus(update.old_chat_member);
  const isNowMember = isMemberStatus(update.new_chat_member);
  const noun = chat.type === "channel" ? "канал" : "группу";

  // Бот только что покинул чат (исключён администратором или вышел сам) —
  // обнуляем все настройки, зарегистрированные для этого чата, у всех
  // владельцев (см. deleteChannelsByTelegramChatId в src/db.ts на тему
  // того, почему это не привязано к одному конкретному owner_user_id).
  if (wasMember && !isNowMember) {
    await deleteChannelsByTelegramChatId(env, chat.id);
    return;
  }

  // Бот только что добавлен (ранее не состоял в чате, теперь состоит —
  // независимо от того, дали ему сразу права администратора или только
  // права обычного участника).
  if (!wasMember && isNowMember) {
    const actor = update.from;

    // An admin posting/acting with "Remain Anonymous" turned on shows up
    // here as Telegram's fixed "GroupAnonymousBot" pseudo-account (id
    // 1087968824) instead of their real user id -- this includes adding
    // the bot to the group, not just sending messages (the group's own
    // name appears as the actor in the chat, e.g. "CLUB WARZONE added
    // NeuroINFO", which is the giveaway this happened). Only an admin can
    // post as that account in the first place, so its id alone already
    // answers "was this an admin" -- it's a placeholder, not a real
    // member, so it won't appear in the getChatAdministrators list below.
    const ANONYMOUS_ADMIN_ID = 1087968824;

    // getChatAdministrators, NOT getChatMember(chat.id, actor.id): at this
    // point the bot has (at most) just been added as a *regular* member --
    // any admin rights are a separate promotion that, if it happens at
    // all, happens after this. getChatMember on another user in a group
    // requires the calling bot to already be an admin itself, and fails
    // with 400 CHAT_ADMIN_REQUIRED otherwise -- which is exactly what was
    // happening here, for every admin, every time (confirmed via a
    // temporary diagnostic that printed the raw Telegram error). Unlike
    // getChatMember, getChatAdministrators has no such requirement.
    //
    // Fails closed on purpose: if this lookup itself fails (a transient
    // Telegram API error), admins stays null and actorIsAdmin below
    // becomes false -- same outcome as a confirmed non-admin. The
    // asymmetry is deliberate: worst case on a network hiccup is the bot
    // leaves and an admin re-adds it, which is a minor inconvenience; the
    // alternative (fail open, treat a lookup failure as "assume admin")
    // would let exactly the case point 4 asks to block -- a non-admin
    // adding the bot -- through undetected during any such hiccup.
    const admins = await ctx.api.getChatAdministrators(chat.id).catch((err) => {
      console.error(`getChatAdministrators failed while checking who added the bot to chat ${chat.id}:`, err);
      return null;
    });
    const actorIsAdmin =
      actor.id === ANONYMOUS_ADMIN_ID || (admins !== null && admins.some((m) => m.user.id === actor.id));

    if (!actorIsAdmin) {
      await ctx.api
        .sendMessage(
          chat.id,
          `Добавлять меня в ${noun} может только администратор. Покидаю чат — попросите администратора добавить меня снова.`,
        )
        .catch(() => undefined);
      await ctx.api.leaveChat(chat.id).catch(() => undefined);
      return;
    }

    const actorName = actor.username ? `@${actor.username}` : actor.first_name;
    await ctx.api
      .sendMessage(
        chat.id,
        "🤖 <b>NeuroINFO</b> — бот для уведомлений о стримах\n\n" +
          "Я слежу за стримерами на YouTube, TikTok и Kick и мгновенно присылаю сюда сообщение, когда " +
          "кто-то из них начинает трансляцию или выпускает новое видео — с кнопкой на каждую соцсеть " +
          "стримера (YouTube, TikTok, Kick, Twitch, Discord и другие, любые ссылки настраиваются).\n\n" +
          "<b>Как настроить для этого чата:</b>\n" +
          "1. Отправьте здесь, в группе, команду /add_channel — так вы зарегистрируете этот чат за собой.\n" +
          "2. Напишите мне в личные сообщения /add_social — привяжете стримера и его аккаунты.\n" +
          "3. Команда /settings в личке — автозакрепление, текст уведомления, стримеры, а также приветствие " +
          "новых участников и список спам-фраз для этого чата.\n\n" +
          "Чтобы приветствовать новичков и блокировать спамеров, мне нужны права администратора " +
          "(с правом блокировки участников).\n\n" +
          `Спасибо администратору ${escapeHtml(actorName)} этого чата за то, что выбрал(а) именно меня! ` +
          `Разработчик бота — <a href="https://t.me/WZ_Casper">亗 Casper</a>.`,
        { parse_mode: "HTML", link_preview_options: { is_disabled: true } },
      )
      .catch(() => undefined);
    return;
  }

  // Бот остался в чате, но у него только что забрали права администратора
  // (administrator -> member) -- без прав администратора бот физически не
  // может ни удалять сообщения (служебные уведомления/АнтиСсылка/чёрный
  // список), ни закреплять посты, ни банить по /report, так что
  // регистрация этого чата в боте приравнивается к исключению бота: те же
  // настройки стираются, как и в ветке "wasMember && !isNowMember" выше.
  // Не трогаем переход в обратную сторону (member -> administrator,
  // например, права только что ВЫДАЛИ) -- это не повод что-либо удалять.
  if (update.old_chat_member.status === "administrator" && update.new_chat_member.status === "member") {
    await deleteChannelsByTelegramChatId(env, chat.id);
    return;
  }

  // Осталось изменение статуса, при котором бот и до, и после числится
  // участником С правами администратора (например, права администратора
  // только что скорректировали, не отобрав совсем) — этому чату можно
  // продолжать отправлять команду /add_channel как обычно, дополнительной
  // реакции здесь не требуется.
}

async function handleChatMemberUpdate(ctx: BotContext, env: Env): Promise<void> {
  const update = ctx.chatMember;
  if (!update) return;
  const chat = update.chat;
  // Только группы/супергруппы — у каналов нет привычного «участник
  // вступил»/«вышел», а сам bot.on("chat_member") в принципе не
  // срабатывает для private-чатов (см. официальную документацию
  // Update.chat_member).
  if (chat.type !== "group" && chat.type !== "supergroup") return;

  const wasMember = isMemberStatus(update.old_chat_member);
  const isNowMember = isMemberStatus(update.new_chat_member);

  // Ровно два интересующих перехода: «не был участником -> стал» (вступил
  // впервые) и «был участником -> перестал» (вышел сам или был исключён
  // администратором — ChatMemberUpdated не различает эти два случая
  // отдельным полем, оба дают статус "left"/"kicked" у new_chat_member, и
  // объявление о выходе одинаково уместно в обоих случаях). Любой другой
  // переход (например, «участник» -> «администратор», или повторная
  // проверка статуса без реального изменения) этот бот не обрабатывает.
  if (!wasMember && isNowMember) {
    await handleMemberJoined(ctx, env, chat, update.new_chat_member.user);
  } else if (wasMember && !isNowMember) {
    await handleMemberLeft(ctx, env, chat, update.new_chat_member.user);
  }
}

async function handleMemberJoined(
  ctx: BotContext,
  env: Env,
  chat: { id: number; type: "group" | "supergroup"; title: string },
  newMember: NonNullable<BotContext["chatMember"]>["new_chat_member"]["user"],
): Promise<void> {
  if (newMember.is_bot) return; // приветствуем людей, не сервисных ботов (включая самого себя)

  // Настройки этого чата, если его кто-то зарегистрировал через /add_channel
  // (там же владелец меняет текст приветствия и список спам-фраз). Если чат
  // не зарегистрирован или настройки не прочитались — стандартные:
  // приветствие и проверка bio включены, тексты и фразы встроенные.
  const channel = await getChannelByTelegramChatId(env, chat.id).catch((err) => {
    console.error(`getChannelByTelegramChatId failed for chat ${chat.id}, using default moderation settings:`, err);
    return null;
  });
  const welcomeEnabled = channel ? Boolean(channel.welcome_enabled) : true;
  const spamFilterEnabled = channel ? Boolean(channel.spam_filter_enabled) : true;

  // Два независимых триггера немедленного временного бана вместо
  // приветствия: (а) на человека уже подано 2+ жалобы из разных групп
  // (порог достигнут, возможно, ещё до того, как он вступил именно сюда —
  // это тот самый механизм «банить при попытке вступить в ЛЮБУЮ группу,
  // где бот админ», см. countDistinctReportingChats/handleReportCommand);
  // (б) его bio совпало с фразой из списка этого чата (см. bioLooksLikeSpam)
  // прямо в момент именно этого вступления — жалоб на него при этом может
  // не быть вовсе. Триггер (а) от переключателя проверки bio не зависит.
  //
  // Fails OPEN on purpose, the opposite of the "who added the bot" check
  // in handleMyChatMemberUpdate: there, wrongly letting someone through
  // violated an explicit requirement (only admins may add the bot); here
  // the wrong outcome of failing closed would be a 30-day ban of an
  // innocent person because the database blinked, which is a far worse and
  // harder-to-undo harm than letting a genuinely-reported person through
  // for one join (they get re-checked on their next join, and any further
  // /report re-triggers the ban). A DB error must also not abort the whole
  // handler and take the welcome message down with it.
  const reportCount = await countDistinctReportingChats(env, newMember.id).catch((err) => {
    console.error(`countDistinctReportingChats failed for user ${newMember.id}, treating as 0 reports:`, err);
    return 0;
  });

  let bioIsSpam = false;
  if (spamFilterEnabled) {
    const chatInfo = await ctx.api.getChat(newMember.id).catch((err) => {
      console.error(`getChat failed while checking bio for user ${newMember.id}:`, err);
      return null;
    });
    const bio = chatInfo && "bio" in chatInfo ? chatInfo.bio : undefined;
    bioIsSpam = bioLooksLikeSpam(bio, resolveSpamPhrases(channel?.spam_phrases));
  }

  if (reportCount >= REPORT_BAN_THRESHOLD || bioIsSpam) {
    await banMemberTemporarily(ctx, chat.id, newMember.id);
    return;
  }

  if (!welcomeEnabled) return;

  const fullName = newMember.last_name ? `${newMember.first_name} ${newMember.last_name}` : newMember.first_name;
  const text = renderWelcomeText(resolveWelcomeTemplate(channel?.welcome_template), {
    name: fullName,
    username: newMember.username ? `@${newMember.username}` : "— не указан",
    registered: formatApproximateRegistrationDate(estimateRegistrationDate(newMember.id)),
    chat: chat.title,
  });

  // Обычный текст без parse_mode: владелец чата может написать в
  // приветствии что угодно (включая «<» и «&»), и это не превратится в
  // разметку.
  const sendPlain = async (): Promise<number | null> => {
    const msg = await ctx.api.sendMessage(chat.id, text).catch((err) => {
      console.error(`sendMessage (welcome) failed in chat ${chat.id}:`, err);
      return null;
    });
    return msg?.message_id ?? null;
  };

  const photos = await ctx.api.getUserProfilePhotos(newMember.id, { limit: 1 }).catch((err) => {
    console.error(`getUserProfilePhotos failed for user ${newMember.id}:`, err);
    return null;
  });
  const bestPhoto = photos?.photos[0]?.at(-1); // последний размер в списке — самый крупный

  // Подпись к фото у Telegram ограничена 1024 символами; если после
  // подстановок текст длиннее, шлём обычным сообщением без фото. Так же —
  // если у человека нет фото или оно скрыто настройками приватности, или
  // если сама отправка фото не удалась.
  let sentMessageId: number | null;
  if (bestPhoto && text.length <= TELEGRAM_CAPTION_LIMIT) {
    sentMessageId = await ctx.api
      .sendPhoto(chat.id, bestPhoto.file_id, { caption: text })
      .then((msg) => msg.message_id)
      .catch(async (err) => {
        console.error(`sendPhoto (welcome) failed in chat ${chat.id}, falling back to plain message:`, err);
        return sendPlain();
      });
  } else {
    sentMessageId = await sendPlain();
  }

  // Автоудаление приветствия: само удаление делает крон (src/scheduled.ts),
  // здесь только ставим сообщение в очередь. 0 — «не удалять».
  const deleteAfterSeconds = channel?.welcome_delete_after_seconds ?? DEFAULT_WELCOME_DELETE_AFTER_SECONDS;
  if (sentMessageId && deleteAfterSeconds > 0) {
    await createPendingMessageDeletion(env, chat.id, sentMessageId, deleteAfterSeconds).catch((err) =>
      console.error(`createPendingMessageDeletion failed for message ${sentMessageId} in chat ${chat.id}:`, err),
    );
  }

  // Онбординг «авторизации» Activision -- только если чат зарегистрирован
  // (channel !== null, требование channel.id как внешнего ключа) и
  // владелец явно включил cod_summary_enabled (новая функция, выключена
  // по умолчанию для всех -- см. комментарий у этой колонки в schema.sql).
  // Отдельное сообщение ПОСЛЕ приветствия, а не часть одного с ним -- у
  // приветствия уже есть собственная забота о TELEGRAM_CAPTION_LIMIT при
  // фото, плюс у него вообще может не быть sentMessageId (ошибка отправки
  // выше), что онбордингу не должно мешать.
  if (channel?.cod_summary_enabled) {
    await startCodOnboarding(env, channel.id, newMember.id).catch((err) => {
      console.error(`startCodOnboarding failed for user ${newMember.id} in channel ${channel.id}:`, err);
    });
    await ctx.api.sendMessage(chat.id, QUESTION_1_NAME).catch((err) => {
      console.error(`sendMessage (CoD onboarding question 1) failed in chat ${chat.id}:`, err);
    });
  }
}

/** Mirror of handleMemberJoined above, for the opposite transition: a
 * member left on their own, or was removed by an administrator (both give
 * the same "left"/"kicked" new_chat_member.status, and ChatMemberUpdated
 * carries no separate field distinguishing the two — see the comment in
 * handleChatMemberUpdate above). No bio/report ban checks here: those only
 * make sense when someone is trying to get IN, not on the way out. Sent as
 * a plain message with no profile-photo attachment, unlike the welcome
 * message -- there's no equivalent reason to attach one for someone who
 * just left, so it also has no TELEGRAM_CAPTION_LIMIT concern the welcome
 * path has to work around. */
async function handleMemberLeft(
  ctx: BotContext,
  env: Env,
  chat: { id: number; type: "group" | "supergroup"; title: string },
  leftMember: NonNullable<BotContext["chatMember"]>["new_chat_member"]["user"],
): Promise<void> {
  if (leftMember.is_bot) return; // не объявляем о «выходе» сервисных ботов (включая самого себя)

  const channel = await getChannelByTelegramChatId(env, chat.id).catch((err) => {
    console.error(`getChannelByTelegramChatId failed for chat ${chat.id}, using default moderation settings:`, err);
    return null;
  });
  const leaveEnabled = channel ? Boolean(channel.leave_enabled) : true;
  if (!leaveEnabled) return;

  const fullName = leftMember.last_name ? `${leftMember.first_name} ${leftMember.last_name}` : leftMember.first_name;
  const text = renderLeaveText(resolveLeaveTemplate(channel?.leave_template), {
    name: fullName,
    username: leftMember.username ? `@${leftMember.username}` : "— не указан",
    chat: chat.title,
  });

  // Обычный текст без parse_mode — по той же причине, что и у приветствия
  // выше: владелец чата может написать в тексте что угодно, включая «<»
  // и «&», и это не превратится в разметку.
  const sentMessage = await ctx.api.sendMessage(chat.id, text).catch((err) => {
    console.error(`sendMessage (leave) failed in chat ${chat.id}:`, err);
    return null;
  });

  // Та же очередь автоудаления и та же задержка, что и у приветствия выше
  // -- одна общая настройка «через сколько удалять» на оба вида
  // сообщений, а не отдельная задержка на каждое, см. комментарий у
  // channels.leave_enabled в schema.sql.
  const deleteAfterSeconds = channel?.welcome_delete_after_seconds ?? DEFAULT_WELCOME_DELETE_AFTER_SECONDS;
  if (sentMessage && deleteAfterSeconds > 0) {
    await createPendingMessageDeletion(env, chat.id, sentMessage.message_id, deleteAfterSeconds).catch((err) =>
      console.error(`createPendingMessageDeletion failed for message ${sentMessage.message_id} in chat ${chat.id}:`, err),
    );
  }
}

// ---------------------------------------------------------------------------
// Регистрация канала через пересланный пост (для broadcast-каналов)
// ---------------------------------------------------------------------------

async function registerChannelFromForward(ctx: BotContext, env: Env): Promise<void> {
  const origin = ctx.message?.forward_origin;
  if (!origin || origin.type !== "channel" || !ctx.from) return;
  const channelChat = origin.chat;

  const botMember = await ctx.api.getChatMember(channelChat.id, ctx.me.id).catch(() => null);
  if (!botMember || botMember.status !== "administrator") {
    await ctx.reply(
      "Я ещё не админ этого канала. Добавьте меня админом (права на публикацию и закрепление), потом перешлите пост ещё раз.",
    );
    return;
  }

  const userMember = await ctx.api.getChatMember(channelChat.id, ctx.from.id).catch(() => null);
  if (!userMember || (userMember.status !== "creator" && userMember.status !== "administrator")) {
    await ctx.reply("Зарегистрировать этот канал может только его админ.");
    return;
  }

  const existing = await getChannelByOwnerAndChatId(env, ctx.dbUser.id, channelChat.id);
  if (existing) {
    await ctx.reply("Этот канал уже зарегистрирован. Отправьте /add_social, чтобы привязать стримера.");
    return;
  }

  await createChannel(env, ctx.dbUser.id, channelChat.id, channelChat.title);
  await ctx.reply(
    `✅ «${channelChat.title}» зарегистрирован! Отправьте /add_social, чтобы привязать стримера YouTube/TikTok.`,
  );
}

// ---------------------------------------------------------------------------
// /add_social: канал -> стример (новый или существующий) -> платформа/ссылка -> значение
// ---------------------------------------------------------------------------

/** Выбор канала только для сценария /add_social ("soc:ch:ID" дальше ведёт
 * на выбор/создание стримера) -- остаётся инлайн-клавиатурой, в отличие
 * от /settings (см. sendChannelChoiceKeyboard выше), потому что эта
 * reply-кнопка должна знать, что дальше нужен именно флоу добавления
 * соцсети, а не настроек канала, а ReplyKeyboard-кнопка не умеет нести
 * такой скрытый контекст в своём тексте — только видимое название. */
async function promptChannelChoice(ctx: BotContext, channels: ChannelRow[]): Promise<void> {
  // .row() is only called BETWEEN buttons (never after the last one) --
  // see buildKeyboard's own comment (src/lib/buttons.ts) on why calling
  // it after every single button, including the last, always leaves a
  // trailing empty row in inline_keyboard (harmless to how Telegram
  // renders it, but still a real defect, confirmed the same way there).
  const kb = new InlineKeyboard();
  channels.forEach((ch, i) => {
    if (i > 0) kb.row();
    kb.text(ch.title ?? String(ch.telegram_chat_id), `soc:ch:${ch.id}`);
  });
  await ctx.reply("Какой канал/группа?", { reply_markup: kb });
}

async function promptStreamerChoice(
  ctx: BotContext,
  env: Env,
  channel: ChannelRow,
  edit: boolean,
): Promise<void> {
  const streamers = await listStreamersByChannel(env, channel.id);
  // Same trailing-empty-row defect and the same fix as promptChannelChoice
  // above -- .row() goes BETWEEN buttons only, never after the very last
  // one ("➕ Новый стример" here).
  const kb = new InlineKeyboard();
  for (const s of streamers) kb.text(s.display_name, `soc:str:${s.id}`).row();
  kb.text("➕ Новый стример", `soc:newstr:${channel.id}`);
  const text = `Стример для «${channel.title ?? channel.telegram_chat_id}»:`;
  if (edit) await ctx.editMessageText(text, { reply_markup: kb });
  else await ctx.reply(text, { reply_markup: kb });
}

/** Показывает выбор отслеживаемых платформ (YouTube/TikTok, кроме уже
 * привязанных) плюс всегда доступный вариант «добавить ссылку» для всего,
 * что не отслеживается по-настоящему (Twitch, Discord, ...) — см. комментарий
 * к таблице extra_links в schema.sql про то, почему Twitch там, а не в
 * настоящем мониторинге. */
async function promptPlatformChoice(
  ctx: BotContext,
  env: Env,
  streamerId: number,
  edit: boolean,
): Promise<void> {
  const existing = await listSocialAccountsByStreamer(env, streamerId);
  const taken = new Set(existing.map((a) => a.platform));
  const remaining = ALL_PLATFORMS.filter((p) => !taken.has(p));

  // Same trailing-empty-row defect and the same fix as promptChannelChoice
  // above -- .row() goes BETWEEN buttons only, never after the very last
  // one ("Добавить ссылку" here).
  const kb = new InlineKeyboard();
  for (const p of remaining) kb.text(PLATFORM_DISPLAY[p], `soc:pl:${streamerId}:${p}`).row();
  kb.text("\u{1F517} Добавить ссылку (Twitch, Discord, ...)", `soc:link:${streamerId}`);

  const text =
    remaining.length > 0
      ? "Какая платформа, или добавить ссылку?"
      : "Добавить ссылку (все отслеживаемые платформы уже привязаны):";
  if (edit) await ctx.editMessageText(text, { reply_markup: kb });
  else await ctx.reply(text, { reply_markup: kb });
}

/** Starts Kick's OAuth flow: unlike YouTube/TikTok (a public username is
 * enough), Kick requires the streamer themself to approve this bot via
 * Kick's own login, since events:subscribe is authorized per-channel. This
 * sends an authorization link the streamer opens in their own browser --
 * createSocialAccount for their Kick account only happens once they finish
 * that and Kick redirects back to /kick/oauth/callback (src/index.ts). */
async function promptKickAuthorization(ctx: BotContext, env: Env, streamerId: number): Promise<void> {
  if (!env.KICK_CLIENT_ID || !env.WORKER_URL) {
    await ctx.editMessageText(
      "Интеграция с Kick не настроена на сервере (нет KICK_CLIENT_ID или WORKER_URL). " +
        "Обратитесь к администратору бота.",
    );
    return;
  }

  const { codeVerifier, codeChallenge } = await generatePkcePair();
  const state = crypto.randomUUID();
  await createKickOAuthState(env, state, codeVerifier, streamerId, ctx.dbUser.id);

  const url = buildAuthorizationUrl({
    clientId: env.KICK_CLIENT_ID,
    redirectUri: `${env.WORKER_URL}/kick/oauth/callback`,
    state,
    codeChallenge,
  });

  // Same fix as buildKeyboard's own comment (src/lib/buttons.ts) --
  // .row() goes BETWEEN buttons only, never after the very last one.
  const kb = new InlineKeyboard().url("\u{1F7E2} Авторизовать на Kick", url).row().text("\u{2B05} Назад", `soc:str:${streamerId}`);
  await ctx.editMessageText(
    "Откройте ссылку и разрешите доступ своим аккаунтом Kick — стример должен сделать это сам, " +
      "это подтверждает его канал. Ссылка действительна 10 минут.",
    { reply_markup: kb },
  );
}

async function handleAddSocialCallback(ctx: BotContext, env: Env, rest: string[]): Promise<void> {
  const action = rest[0];

  if (action === "ch" && rest[1]) {
    const channel = await getChannelById(env, Number(rest[1]));
    if (channel) await promptStreamerChoice(ctx, env, channel, true);
    return;
  }

  if (action === "newstr" && rest[1]) {
    const channelId = Number(rest[1]);
    await setSession(env, ctx.dbUser.id, { step: "awaiting_streamer_name", data: { channel_id: channelId } });
    await ctx.editMessageText('Как зовут этого стримера? (будет показано в уведомлениях, например «Алекс»)');
    return;
  }

  if (action === "str" && rest[1]) {
    await promptPlatformChoice(ctx, env, Number(rest[1]), true);
    return;
  }

  if (action === "pl" && rest[1] && rest[2]) {
    const streamerId = Number(rest[1]);
    const platform = rest[2] as Platform;

    if (platform === "kick") {
      await promptKickAuthorization(ctx, env, streamerId);
      return;
    }

    await setSession(env, ctx.dbUser.id, {
      step: "awaiting_social_username",
      data: { streamer_id: streamerId, platform },
    });
    const hint =
      platform === "youtube"
        ? "Отправьте ID YouTube-канала (начинается с UC…) или @хэндл."
        : "Отправьте юзернейм TikTok (без @).";
    await ctx.editMessageText(hint);
    return;
  }

  if (action === "link" && rest[1]) {
    const streamerId = Number(rest[1]);
    await setSession(env, ctx.dbUser.id, { step: "awaiting_link_label", data: { streamer_id: streamerId } });
    await ctx.editMessageText('Какая надпись будет на кнопке? (например «Twitch», «Discord»)');
  }
}

async function handleStreamerNameInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const name = ctx.message?.text?.trim();
  if (!name) return;
  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const streamer = await createStreamer(env, data.channel_id, name);
  await promptPlatformChoice(ctx, env, streamer.id, false);
}

async function handleSocialUsernameInput(
  ctx: BotContext,
  env: Env,
  data: { streamer_id: number; platform: Platform },
): Promise<void> {
  const raw = ctx.message?.text?.trim();
  if (!raw) return;
  const username = raw.replace(/^@/, "");

  await setSession(env, ctx.dbUser.id, IDLE_SESSION);

  // Kick never reaches this function -- selecting it in promptPlatformChoice
  // goes straight to promptKickAuthorization's OAuth flow instead of this
  // username-based session step (see handleAddSocialCallback's "pl" case).
  // Written as an exhaustive check rather than an `if/else` that silently
  // treated "not youtube" as "must be tiktok", so a future platform added
  // here without updating this function fails loudly instead of being
  // misrouted to the wrong add-account logic.
  if (data.platform === "youtube") await addYoutubeSocial(ctx, env, data.streamer_id, username);
  else if (data.platform === "tiktok") await addTiktokSocial(ctx, env, data.streamer_id, username);
  else console.error(`handleSocialUsernameInput: unexpected platform "${data.platform}"`);
}

async function addYoutubeSocial(ctx: BotContext, env: Env, streamerId: number, input: string): Promise<void> {
  let channelYtId = input;

  if (!/^UC[\w-]{22}$/.test(input)) {
    await ctx.reply("Определяю канал по хэндлу…");
    try {
      channelYtId = await resolveYoutubeChannelId(input);
    } catch (err) {
      console.error("YouTube handle resolution failed", err);
      await ctx.reply(
        "Не удалось автоматически определить канал по хэндлу. Откройте канал на youtube.com, скопируйте ID из адреса (начинается с UC…) и отправьте его.",
      );
      return;
    }
  }

  await createSocialAccount(env, streamerId, "youtube", input, channelYtId);
  await ctx.reply(
    `✅ YouTube-канал привязан (ID: ${channelYtId}). Проверяется примерно раз в 5 минут.`,
  );
}

/** Best-effort: у YouTube нет бесплатного публичного способа получить
 * channelId по хэндлу, поэтому здесь парсится HTML страницы канала. Может
 * сломаться, если YouTube изменит вёрстку страницы — надёжный вариант —
 * пользователь сам вставляет ID канала (начинается с UC…). */
async function resolveYoutubeChannelId(handle: string): Promise<string> {
  const cleanHandle = handle.replace(/^@/, "");
  const res = await fetch(`https://www.youtube.com/@${encodeURIComponent(cleanHandle)}`);
  if (!res.ok) throw new Error(`YouTube page fetch failed: ${res.status}`);
  const html = await res.text();
  const match = html.match(/"channelId":"(UC[\w-]{22})"/);
  if (!match || !match[1]) throw new Error("channelId not found in page");
  return match[1];
}

async function addTiktokSocial(ctx: BotContext, env: Env, streamerId: number, username: string): Promise<void> {
  await createSocialAccount(env, streamerId, "tiktok", username, null);
  await ctx.reply(
    `✅ TikTok/@${username} привязан. Учтите: у TikTok нет публичного API статуса эфира, поэтому проверка идёт через best-effort разбор страницы, который может сломаться при изменении сайта TikTok — считайте это менее надёжным, чем YouTube.`,
  );
}

async function handleLinkLabelInput(ctx: BotContext, env: Env, data: { streamer_id: number }): Promise<void> {
  const label = ctx.message?.text?.trim();
  if (!label) return;
  await setSession(env, ctx.dbUser.id, { step: "awaiting_link_url", data: { streamer_id: data.streamer_id, label } });
  await ctx.reply(`А теперь ссылку для «${label}»?`);
}

async function handleLinkUrlInput(
  ctx: BotContext,
  env: Env,
  data: { streamer_id: number; label: string },
): Promise<void> {
  const raw = ctx.message?.text?.trim();
  if (!raw) return;
  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  await createExtraLink(env, data.streamer_id, data.label, url);
  await ctx.reply(
    `✅ Ссылка «${data.label}» привязана — будет показываться кнопкой в каждом уведомлении этого стримера, независимо от того, какая платформа его вызвала.`,
  );
}

async function handleLinkUrlEditInput(
  ctx: BotContext,
  env: Env,
  data: { streamer_id: number; link_id: number },
): Promise<void> {
  const raw = ctx.message?.text?.trim();
  if (!raw) return;
  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  await updateExtraLinkUrl(env, data.link_id, url);
  await ctx.reply("✅ Ссылка обновлена.");
}

// ---------------------------------------------------------------------------
// /settings
// ---------------------------------------------------------------------------

async function handleSettingsCallback(ctx: BotContext, env: Env, rest: string[]): Promise<void> {
  const action = rest[0];

  if (action === "menu") {
    const channels = await listChannelsByOwner(env, ctx.dbUser.id);
    await sendChannelChoiceKeyboard(ctx, channels);
    return;
  }

  if (action === "ch" && rest[1]) {
    const channel = await getChannelById(env, Number(rest[1]));
    if (channel) {
      await renderChannelSettings(ctx, env, channel);
      await sendHomeKeyboard(ctx, channel);
    }
    return;
  }

  // "🗑 Удалить группу из бота" на экране renderChannelSettings. Та же
  // модель доверия, что и у action === "ch" чуть выше и у action ===
  // "rsc" (удаление стримера) ниже по файлу: channel.id здесь приходит
  // ИСКЛЮЧИТЕЛЬНО из callback_data серверной инлайн-кнопки, которую видел
  // только сам владелец (см. комментарий у handleHomeKeyboardPress на тему
  // того, почему там, в отличие от этих мест, обязательна
  // getOwnedChannel) — отдельная проверка владения здесь не нужна.
  if (action === "delc" && rest[1]) {
    const channel = await getChannelById(env, Number(rest[1]));
    if (channel) await renderConfirmDeleteChannel(ctx, channel);
    return;
  }

  if (action === "delcy" && rest[1]) {
    const channel = await getChannelById(env, Number(rest[1]));
    if (!channel) return;
    await deleteChannelById(env, channel.id);
    await ctx
      .answerCallbackQuery({ text: `🗑 «${channel.title ?? channel.telegram_chat_id}» удалена из бота.` })
      .catch(() => undefined);
    const channels = await listChannelsByOwner(env, ctx.dbUser.id);
    await sendChannelChoiceKeyboard(ctx, channels);
    return;
  }

  if (action && MODERATION_ACTIONS.has(action) && rest[1]) {
    await handleModerationCallback(ctx, env, action, rest);
    return;
  }

  if (action && COD_ACTIONS.has(action) && rest[1]) {
    await handleCodCallback(ctx, env, action, rest);
    return;
  }

  if (action === "trg" && rest[1]) {
    const channel = await getOwnedChannel(ctx, env, Number(rest[1]));
    if (channel) {
      const triggers = await listTriggersByChannel(env, channel.id);
      await editScreen(ctx, buildTriggersSettingsView(env, channel, triggers.length));
    }
    return;
  }

  if (action === "pin" && rest[1]) {
    const channel = await toggleChannelFlag(env, Number(rest[1]), "auto_pin");
    if (channel) {
      await ctx.answerCallbackQuery({ text: toggleConfirmationText("auto_pin", Boolean(channel.auto_pin)) }).catch(() => undefined);
      await renderChannelSettings(ctx, env, channel);
    }
    return;
  }

  if (action === "unpin" && rest[1]) {
    const channel = await toggleChannelFlag(env, Number(rest[1]), "auto_unpin");
    if (channel) {
      await ctx.answerCallbackQuery({ text: toggleConfirmationText("auto_unpin", Boolean(channel.auto_unpin)) }).catch(() => undefined);
      await renderChannelSettings(ctx, env, channel);
    }
    return;
  }

  if (action === "tpl" && rest[1]) {
    const channelId = Number(rest[1]);
    await setSession(env, ctx.dbUser.id, { step: "awaiting_template", data: { channel_id: channelId } });
    await ctx.editMessageText(
      `Отправьте новый текст уведомления о НАЧАЛЕ ЭФИРА (показывается под заголовком «\u{1F534} {streamer} начал трансляцию!»). На уведомления о новом видео это не повлияет — для них отдельный пункт.\nПлейсхолдер: {title}\n\nПо умолчанию:\n${DEFAULT_TEMPLATE}`,
    );
    return;
  }

  if (action === "vtpl" && rest[1]) {
    const channelId = Number(rest[1]);
    await setSession(env, ctx.dbUser.id, { step: "awaiting_video_template", data: { channel_id: channelId } });
    await ctx.editMessageText(
      `Отправьте новый текст уведомления о НОВОМ ВИДЕО (показывается под заголовком «\u{1F3AC} Новое видео от {streamer}!»). На уведомления о начале эфира это не повлияет — для них отдельный пункт.\nПлейсхолдер: {title} (у TikTok видео может не иметь названия — тогда это место останется пустым)\n\nПо умолчанию:\n${DEFAULT_TEMPLATE}`,
    );
    return;
  }

  if (action === "stpl" && rest[1]) {
    const channelId = Number(rest[1]);
    await setSession(env, ctx.dbUser.id, { step: "awaiting_shorts_template", data: { channel_id: channelId } });
    await ctx.editMessageText(
      `Отправьте новый текст уведомления о НОВОМ SHORTS (показывается под заголовком «\u{1FA73} Новый Shorts от {streamer}!»). На уведомления о начале эфира и о новом видео это не повлияет — для них отдельные пункты.\nПлейсхолдер: {title}\n\nПо умолчанию:\n${DEFAULT_TEMPLATE}`,
    );
    return;
  }

  if (action === "strs" && rest[1]) {
    const channel = await getChannelById(env, Number(rest[1]));
    if (channel) await renderStreamerList(ctx, env, channel);
    return;
  }

  if (action === "str" && rest[1]) {
    const streamer = await getStreamerById(env, Number(rest[1]));
    if (streamer) await renderStreamerDetail(ctx, env, streamer);
    return;
  }

  if (action === "ra" && rest[1] && rest[2]) {
    await renderConfirmRemoveAccount(ctx, env, Number(rest[1]), Number(rest[2]));
    return;
  }

  if (action === "rac" && rest[1] && rest[2]) {
    const streamerId = Number(rest[1]);
    const accountId = Number(rest[2]);
    const accounts = await listSocialAccountsByStreamer(env, streamerId);
    const account = accounts.find((a) => a.id === accountId);
    if (account) await removeSocialAccount(env, account);
    const streamer = await getStreamerById(env, streamerId);
    if (streamer) await renderStreamerDetail(ctx, env, streamer);
    return;
  }

  if (action === "el" && rest[1] && rest[2]) {
    const streamerId = Number(rest[1]);
    const linkId = Number(rest[2]);
    const links = await listExtraLinksByStreamer(env, streamerId);
    const link = links.find((l) => l.id === linkId);
    if (!link) return;
    await setSession(env, ctx.dbUser.id, { step: "awaiting_link_url_edit", data: { streamer_id: streamerId, link_id: linkId } });
    await ctx.editMessageText(
      `Текущая ссылка «${link.label}»:\n${link.url}\n\nОтправьте новую ссылку — заменит текущую (название «${link.label}» останется тем же).`,
    );
    return;
  }

  if (action === "rl" && rest[1] && rest[2]) {
    await renderConfirmRemoveLink(ctx, env, Number(rest[1]), Number(rest[2]));
    return;
  }

  if (action === "rlc" && rest[1] && rest[2]) {
    const streamerId = Number(rest[1]);
    await deleteExtraLink(env, Number(rest[2]));
    const streamer = await getStreamerById(env, streamerId);
    if (streamer) await renderStreamerDetail(ctx, env, streamer);
    return;
  }

  if (action === "rs" && rest[1]) {
    await renderConfirmRemoveStreamer(ctx, env, Number(rest[1]));
    return;
  }

  if (action === "rsc" && rest[1]) {
    const streamerId = Number(rest[1]);
    const streamer = await getStreamerById(env, streamerId);
    if (!streamer) return;
    const channelId = streamer.channel_id;
    await removeStreamer(env, streamerId);
    const channel = await getChannelById(env, channelId);
    if (channel) await renderStreamerList(ctx, env, channel);
    return;
  }

  if (action === "back") {
    const channels = await listChannelsByOwner(env, ctx.dbUser.id);
    // Same fix as the "menu" case just above.
    const kb = new InlineKeyboard();
    channels.forEach((ch, i) => {
      if (i > 0) kb.row();
      kb.text(ch.title ?? String(ch.telegram_chat_id), `set:ch:${ch.id}`);
    });
    await ctx.editMessageText("Какой канал/группа?", { reply_markup: kb });
  }
}

async function renderChannelSettings(ctx: BotContext, env: Env, channel: ChannelRow): Promise<void> {
  const streamers = await listStreamersByChannel(env, channel.id);
  const lines: string[] = [];
  for (const s of streamers) {
    const [accounts, links] = await Promise.all([
      listSocialAccountsByStreamer(env, s.id),
      listExtraLinksByStreamer(env, s.id),
    ]);
    const parts = [
      ...accounts.map((a) => PLATFORM_DISPLAY[a.platform]),
      ...links.map((l) => l.label),
    ];
    lines.push(`• ${s.display_name}: ${parts.length ? parts.join(", ") : "ничего не привязано"}`);
  }
  const list = lines.length ? lines.join("\n") : "(пока никого нет — добавьте через /add_social)";

  const text =
    `⚙️ ${channel.title ?? channel.telegram_chat_id}\n\n` +
    `Автозакрепление: ${channel.auto_pin ? "вкл" : "выкл"}\n` +
    `Автооткрепление: ${channel.auto_unpin ? "вкл" : "выкл"}\n\n` +
    `Стримеры:\n${list}\n\n` +
    `Текст уведомления о начале эфира:\n${channel.message_template}\n\n` +
    `Текст уведомления о новом видео:\n${channel.video_message_template}\n\n` +
    `Текст уведомления о новом Shorts:\n${channel.shorts_message_template}`;

  const kb = new InlineKeyboard()
    .text(toggleButtonLabel("Автозакрепление", Boolean(channel.auto_pin)), `set:pin:${channel.id}`)
    .row()
    .text(toggleButtonLabel("Автооткрепление", Boolean(channel.auto_unpin)), `set:unpin:${channel.id}`)
    .row()
    .text("Изменить текст уведомления о начале эфира", `set:tpl:${channel.id}`)
    .row()
    .text("Изменить текст уведомления о новом видео", `set:vtpl:${channel.id}`)
    .row()
    .text("Изменить текст уведомления о новом Shorts", `set:stpl:${channel.id}`)
    .row()
    .text("👤 Управлять стримерами", `set:strs:${channel.id}`)
    .row()
    .text("👥 Модерация группы", `set:mod:${channel.id}`)
    .row()
    .text("🎮 Call of Duty", `set:cod:${channel.id}`)
    .row()
    .text("🔤 Триггеры", `set:trg:${channel.id}`)
    .row()
    .text("🗑 Удалить группу из бота", `set:delc:${channel.id}`)
    .row()
    .text("⬅ Назад", "set:menu")
    .row()
    .text("🏠 Меню", "set:menu");

  await editScreen(ctx, { text, kb });
}

/** Подтверждение перед удалением регистрации группы/канала из бота (см.
 * комментарий у deleteChannelById в src/db.ts на тему того, почему это
 * удаление затрагивает ТОЛЬКО регистрацию текущего владельца, а не весь
 * физический чат целиком). Сам бот из группы/канала не выходит — только
 * стирается его настройка там: стримеры, модерация, Call of Duty и т.д. */
async function renderConfirmDeleteChannel(ctx: BotContext, channel: ChannelRow): Promise<void> {
  const kb = new InlineKeyboard()
    .text("✅ Да, удалить", `set:delcy:${channel.id}`)
    .row()
    .text("❌ Отмена", `set:ch:${channel.id}`)
    .row()
    .text("🏠 Меню", "set:menu");
  const text =
    `🗑 Удалить «${channel.title ?? channel.telegram_chat_id}» из бота?\n\n` +
    "Это сотрёт ВСЮ настройку этой группы/канала в боте: стримеров, модерацию, Call of Duty, тексты " +
    "приветствия/прощания — без возможности отменить.\n\n" +
    "Сам бот при этом из группы/канала НЕ выходит — его можно будет настроить заново командой " +
    "/add_channel в любой момент.";
  await editScreen(ctx, { text, kb });
}

// ---------------------------------------------------------------------------
// "📢 РЕКЛАМА" -- доступно ТОЛЬКО isSuperAdminUsername (src/lib/super-admins.ts),
// никак не привязано к channel_id/владению каналом. Вся бизнес-логика
// (парсинг времени, сама отправка, отчёт) -- в src/lib/ad-broadcast.ts;
// здесь только экраны и сессия. Пять шагов подряд: content (текст/фото) ->
// target (кому) -> timing (когда) -> [schedule_time, только если
// "отложенно"] -> confirm. См. комментарий у соответствующих шагов в
// SessionState (src/types.ts) для полной схемы.
// ---------------------------------------------------------------------------

const AD_BROADCAST_BUTTON_LABEL = "📢 РЕКЛАМА";

async function renderAdHome(ctx: BotContext, env: Env): Promise<void> {
  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const pending = await listPendingAdBroadcasts(env);
  const kb = new InlineKeyboard()
    .text("✍️ Создать новый пост", "ad:new")
    .row()
    .text(`📋 Запланированные рассылки (${pending.length})`, "ad:list")
    .row()
    .text("🏠 Меню", "set:menu");
  const text =
    "📢 Реклама\n\n" +
    "Рекламный пост можно отправить сразу во все группы/каналы бота, либо личным сообщением каждому " +
    "отдельному владельцу группы (один раз на человека, даже если у него несколько групп).\n\n" +
    `Сейчас запланировано отложенных рассылок: ${pending.length}.`;
  await editScreen(ctx, { text, kb });
}

async function startAdCompose(ctx: BotContext, env: Env): Promise<void> {
  await setSession(env, ctx.dbUser.id, { step: "awaiting_ad_content" });
  const kb = new InlineKeyboard().text("⬅ Отмена", "ad:home");
  const text =
    "Отправьте текст рекламного поста.\n\n" +
    "Можно приложить одну фотографию — в этом случае текст пишите подписью к ней (или отправьте " +
    "фото вообще без подписи, если текст не нужен). Изображение никуда не загружается, кроме " +
    "собственной инфраструктуры Telegram.";
  await editScreen(ctx, { text, kb });
}

async function handleAdContentInput(ctx: BotContext, env: Env): Promise<void> {
  const text = ctx.message?.text?.trim() || ctx.message?.caption?.trim() || null;
  const photos = ctx.message?.photo;
  const largestPhoto = photos && photos.length > 0 ? photos[photos.length - 1] : undefined; // Telegram отдаёт размеры по возрастанию — последний самый крупный
  const photoFileId = largestPhoto?.file_id ?? null;

  if (!isAdBroadcastContentValid({ text, photoFileId })) {
    await ctx.reply(
      "Нужен текст или фотография (можно с подписью). Отправьте ещё раз, либо «⬅ Отмена» в предыдущем сообщении.",
    );
    return;
  }

  await setSession(env, ctx.dbUser.id, { step: "awaiting_ad_target", data: { text, photo_file_id: photoFileId } });
  const kb = new InlineKeyboard()
    .text("📨 Во все группы", "ad:target:groups")
    .row()
    .text("👤 Только админам групп (в личку)", "ad:target:admins")
    .row()
    .text("⬅ Отмена", "ad:home");
  await ctx.reply("Кому отправить?", { reply_markup: kb });
}

async function handleAdTargetChoice(ctx: BotContext, env: Env, target: AdTarget): Promise<void> {
  const session = ctx.session;
  if (session.step !== "awaiting_ad_target") return; // кнопка нажата не на том экране/сессия сброшена — просто игнорируем
  await setSession(env, ctx.dbUser.id, {
    step: "awaiting_ad_timing",
    data: { text: session.data.text, photo_file_id: session.data.photo_file_id, target },
  });
  const kb = new InlineKeyboard()
    .text("🚀 Отправить сейчас", "ad:timing:now")
    .row()
    .text("⏰ Запланировать", "ad:timing:schedule")
    .row()
    .text("⬅ Отмена", "ad:home");
  await editScreen(ctx, { text: "Когда отправить?", kb });
}

async function handleAdTimingNow(ctx: BotContext, env: Env): Promise<void> {
  const session = ctx.session;
  if (session.step !== "awaiting_ad_timing") return;
  const data = { ...session.data, send_at: null };
  await setSession(env, ctx.dbUser.id, { step: "awaiting_ad_confirm", data });
  // sendAdConfirmScreen всегда шлёт ОТДЕЛЬНОЕ новое сообщение (с фото это
  // обязано быть так — см. её собственный комментарий), а не редактирует
  // текущее, поэтому кнопки "🚀 Отправить сейчас"/"⏰ Запланировать" на ЭТОМ
  // сообщении иначе остались бы видимыми и нажимаемыми после перехода
  // дальше. Снимаем клавиатуру здесь же, чтобы повторный клик по уже
  // неактуальному экрану ничего не делал молча, а просто не существовал.
  await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => undefined);
  await sendAdConfirmScreen(ctx, data);
}

async function handleAdTimingSchedule(ctx: BotContext, env: Env): Promise<void> {
  const session = ctx.session;
  if (session.step !== "awaiting_ad_timing") return;
  await setSession(env, ctx.dbUser.id, { step: "awaiting_ad_schedule_time", data: session.data });
  const kb = new InlineKeyboard().text("⬅ Отмена", "ad:home");
  const text =
    "Когда отправить? Напишите дату и время по Минску (UTC+3) в формате ДД.ММ.ГГГГ ЧЧ:ММ, например: " +
    "25.11.2026 18:00";
  await editScreen(ctx, { text, kb });
}

async function handleAdScheduleTimeInput(
  ctx: BotContext,
  env: Env,
  data: { text: string | null; photo_file_id: string | null; target: AdTarget },
): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw) return;
  const parsed = parseAdScheduleTime(raw, new Date());
  if (!parsed.ok) {
    await ctx.reply(parsed.error);
    return; // остаёмся на том же шаге — ждём ещё одну попытку
  }
  const confirmData = { ...data, send_at: parsed.value.utcSendAt };
  await setSession(env, ctx.dbUser.id, { step: "awaiting_ad_confirm", data: confirmData });
  await sendAdConfirmScreen(ctx, confirmData);
}

/** Финальный экран предпросмотра перед реальной отправкой/планированием.
 * НЕ использует универсальный View/editScreen: пост с фотографией физически
 * не может быть показан через editMessageText, поэтому с фото это всегда
 * ОТДЕЛЬНОЕ новое сообщение (replyWithPhoto) с теми же кнопками прямо под
 * фото, а без фото — обычный ctx.reply. */
async function sendAdConfirmScreen(
  ctx: BotContext,
  data: { text: string | null; photo_file_id: string | null; target: AdTarget; send_at: string | null },
): Promise<void> {
  const targetLabel = data.target === "groups" ? "во все группы" : "админам групп (в личку)";
  const timingLabel = data.send_at ? `отложенно — ${formatUtcSendAtAsMinsk(data.send_at)}` : "сейчас";
  const preview = [data.text ?? "", "—", `Кому: ${targetLabel}`, `Когда: ${timingLabel}`].filter(Boolean).join("\n");
  const confirmLabel = data.send_at ? "✅ Запланировать" : "✅ Отправить";
  const kb = new InlineKeyboard().text(confirmLabel, "ad:confirm:yes").row().text("❌ Отмена", "ad:confirm:no");
  if (data.photo_file_id) {
    await ctx.replyWithPhoto(data.photo_file_id, { caption: preview, reply_markup: kb });
  } else {
    await ctx.reply(preview, { reply_markup: kb });
  }
}

async function handleAdConfirm(ctx: BotContext, env: Env, confirmed: boolean): Promise<void> {
  const session = ctx.session;
  if (session.step !== "awaiting_ad_confirm") return;
  await setSession(env, ctx.dbUser.id, IDLE_SESSION);

  if (!confirmed) {
    await ctx.reply("Отменено.");
    return;
  }

  const { text, photo_file_id, target, send_at } = session.data;
  if (!send_at) {
    await ctx.reply("Рассылка началась, это может занять некоторое время…");
    const outcome = await broadcastAd(env, ctx.api, target, { text, photoFileId: photo_file_id });
    await ctx.reply(formatAdBroadcastSummary(outcome));
    return;
  }
  await createAdBroadcast(env, ctx.dbUser.id, text, photo_file_id, target, send_at);
  await ctx.reply(`✅ Запланировано на ${formatUtcSendAtAsMinsk(send_at)}.`);
}

async function renderAdList(ctx: BotContext, env: Env): Promise<void> {
  const pending = await listPendingAdBroadcasts(env);
  const kb = new InlineKeyboard();
  if (pending.length === 0) {
    kb.text("⬅ Назад", "ad:home");
    await editScreen(ctx, { text: "Запланированных рассылок нет.", kb });
    return;
  }
  for (const broadcast of pending) {
    const preview = (broadcast.text ?? "(фото без текста)").slice(0, 30);
    kb.text(`❌ ${formatUtcSendAtAsMinsk(broadcast.send_at)} — ${preview}`, `ad:cancel:${broadcast.id}`).row();
  }
  kb.text("⬅ Назад", "ad:home");
  await editScreen(ctx, { text: `📋 Запланированные рассылки (${pending.length}):`, kb });
}

async function renderAdCancelConfirm(ctx: BotContext, env: Env, id: number): Promise<void> {
  const broadcast = await getAdBroadcastById(env, id);
  if (!broadcast) {
    await renderAdList(ctx, env);
    return;
  }
  const kb = new InlineKeyboard().text("✅ Да, отменить", `ad:cancelyes:${id}`).row().text("❌ Нет", "ad:list");
  const preview = (broadcast.text ?? "(фото без текста)").slice(0, 60);
  const text = `Отменить рассылку «${preview}», запланированную на ${formatUtcSendAtAsMinsk(broadcast.send_at)}?`;
  await editScreen(ctx, { text, kb });
}

async function handleAdCancelConfirmed(ctx: BotContext, env: Env, id: number): Promise<void> {
  await deleteAdBroadcast(env, id);
  await renderAdList(ctx, env);
}

/** Единая точка входа для всех callback_query с scope "ad" — проверка
 * isSuperAdminUsername здесь ОДИН РАЗ покрывает вообще каждый шаг визарда
 * (включая финальное подтверждение отправки), а не только первое нажатие
 * кнопки "📢 РЕКЛАМА" (которое приходит обычным текстом, а не callback_query,
 * и поэтому проверяется отдельно в bot.on("message", ...) выше). */
async function handleAdCallback(ctx: BotContext, env: Env, rest: string[]): Promise<void> {
  if (!isSuperAdminUsername(ctx.from?.username)) return;
  const [action, idStr] = rest;
  if (action === "home") {
    await renderAdHome(ctx, env);
  } else if (action === "new") {
    await startAdCompose(ctx, env);
  } else if (action === "list") {
    await renderAdList(ctx, env);
  } else if (action === "cancel" && idStr) {
    await renderAdCancelConfirm(ctx, env, Number(idStr));
  } else if (action === "cancelyes" && idStr) {
    await handleAdCancelConfirmed(ctx, env, Number(idStr));
  } else if (action === "target" && (idStr === "groups" || idStr === "admins")) {
    await handleAdTargetChoice(ctx, env, idStr);
  } else if (action === "timing" && idStr === "now") {
    await handleAdTimingNow(ctx, env);
  } else if (action === "timing" && idStr === "schedule") {
    await handleAdTimingSchedule(ctx, env);
  } else if (action === "confirm" && idStr === "yes") {
    await handleAdConfirm(ctx, env, true);
  } else if (action === "confirm" && idStr === "no") {
    await handleAdConfirm(ctx, env, false);
  }
}

// ---------------------------------------------------------------------------
// Управление стримерами: список → карточка стримера → отвязка аккаунта/
// ссылки или удаление стримера целиком (с подтверждением на каждое
// разрушительное действие, чтобы случайное нажатие ничего не сносило).
// ---------------------------------------------------------------------------

async function renderStreamerList(ctx: BotContext, env: Env, channel: ChannelRow): Promise<void> {
  const streamers = await listStreamersByChannel(env, channel.id);

  const kb = new InlineKeyboard();
  for (const s of streamers) kb.text(`👤 ${s.display_name}`, `set:str:${s.id}`).row();
  kb.text("⬅ Назад", `set:ch:${channel.id}`).row();
  kb.text("🏠 Меню", "set:menu");

  const text = streamers.length
    ? `👤 Стримеры канала «${channel.title ?? channel.telegram_chat_id}»\n\nВыберите, кого настроить или отвязать.`
    : `В этом канале пока нет ни одного стримера — добавьте через /add_social.`;

  await editScreen(ctx, { text, kb });
}

async function renderStreamerDetail(ctx: BotContext, env: Env, streamer: StreamerRow): Promise<void> {
  const [accounts, links] = await Promise.all([
    listSocialAccountsByStreamer(env, streamer.id),
    listExtraLinksByStreamer(env, streamer.id),
  ]);

  const accountLines = accounts.map((a) => `• ${PLATFORM_DISPLAY[a.platform]} (${a.platform_username})`);
  const linkLines = links.map((l) => `• ${l.label} — ${l.url}`);
  const text =
    `👤 ${streamer.display_name}\n\n` +
    `Отслеживаемые аккаунты:\n${accountLines.length ? accountLines.join("\n") : "нет"}\n\n` +
    `Доп. ссылки:\n${linkLines.length ? linkLines.join("\n") : "нет"}`;

  const kb = new InlineKeyboard();
  for (const a of accounts) {
    kb.text(`❌ Отвязать ${PLATFORM_DISPLAY[a.platform]}`, `set:ra:${streamer.id}:${a.id}`).row();
  }
  for (const l of links) {
    kb.text(`✏️ Изменить «${l.label}»`, `set:el:${streamer.id}:${l.id}`).row();
    kb.text(`❌ Убрать «${l.label}»`, `set:rl:${streamer.id}:${l.id}`).row();
  }
  // "soc:str:ID" — тот же callback, которым promptStreamerChoice уже ведёт
  // на promptPlatformChoice при выборе существующего стримера (см.
  // handleAddSocialCallback's "str" case) -- тот самый список платформ,
  // где уже занятые (accounts выше) автоматически не предлагаются
  // повторно. Переиспользуется напрямую, без дублирования этой логики.
  if (accounts.length < ALL_PLATFORMS.length) {
    kb.text("➕ Добавить соцсеть", `soc:str:${streamer.id}`).row();
  }
  kb.text("🗑 Удалить стримера целиком", `set:rs:${streamer.id}`).row();
  kb.text("⬅ Назад", `set:strs:${streamer.channel_id}`).row();
  kb.text("🏠 Меню", "set:menu");

  await ctx.editMessageText(text, { reply_markup: kb });
}

async function renderConfirmRemoveAccount(
  ctx: BotContext,
  env: Env,
  streamerId: number,
  accountId: number,
): Promise<void> {
  const [streamer, accounts] = await Promise.all([
    getStreamerById(env, streamerId),
    listSocialAccountsByStreamer(env, streamerId),
  ]);
  const account = accounts.find((a) => a.id === accountId);
  if (!streamer || !account) return;

  const text =
    `Отвязать ${PLATFORM_DISPLAY[account.platform]} (${account.platform_username}) от стримера «${streamer.display_name}»?\n\n` +
    `Бот перестанет отслеживать этот аккаунт. Уже опубликованные посты не удаляются.`;
  const kb = new InlineKeyboard()
    .text("✅ Да, отвязать", `set:rac:${streamerId}:${accountId}`)
    .row()
    .text("❌ Отмена", `set:str:${streamerId}`)
    .row()
    .text("🏠 Меню", "set:menu");

  await ctx.editMessageText(text, { reply_markup: kb });
}

async function renderConfirmRemoveLink(ctx: BotContext, env: Env, streamerId: number, linkId: number): Promise<void> {
  const [streamer, links] = await Promise.all([
    getStreamerById(env, streamerId),
    listExtraLinksByStreamer(env, streamerId),
  ]);
  const link = links.find((l) => l.id === linkId);
  if (!streamer || !link) return;

  const text = `Убрать дополнительную ссылку «${link.label}» (${link.url}) у стримера «${streamer.display_name}»?`;
  const kb = new InlineKeyboard()
    .text("✅ Да, убрать", `set:rlc:${streamerId}:${linkId}`)
    .row()
    .text("❌ Отмена", `set:str:${streamerId}`)
    .row()
    .text("🏠 Меню", "set:menu");

  await ctx.editMessageText(text, { reply_markup: kb });
}

async function renderConfirmRemoveStreamer(ctx: BotContext, env: Env, streamerId: number): Promise<void> {
  const streamer = await getStreamerById(env, streamerId);
  if (!streamer) return;
  const accounts = await listSocialAccountsByStreamer(env, streamerId);
  const platforms = accounts.map((a) => PLATFORM_DISPLAY[a.platform]).join(", ") || "нет привязанных аккаунтов";

  const text =
    `🗑 Удалить стримера «${streamer.display_name}» целиком?\n\n` +
    `Будут отвязаны все его аккаунты (${platforms}), удалены дополнительные ссылки и история постов. ` +
    `Отменить это действие нельзя.`;
  const kb = new InlineKeyboard()
    .text("✅ Да, удалить", `set:rsc:${streamerId}`)
    .row()
    .text("❌ Отмена", `set:str:${streamerId}`)
    .row()
    .text("🏠 Меню", "set:menu");

  await ctx.editMessageText(text, { reply_markup: kb });
}

async function handleTemplateInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const text = ctx.message?.text?.trim();
  if (!text) return;
  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  await updateChannelTemplate(env, data.channel_id, text);
  await ctx.reply("✅ Текст уведомления о начале эфира обновлён.");
}

async function handleVideoTemplateInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const text = ctx.message?.text?.trim();
  if (!text) return;
  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  await updateChannelVideoTemplate(env, data.channel_id, text);
  await ctx.reply("✅ Текст уведомления о новом видео обновлён.");
}

async function handleShortsTemplateInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const text = ctx.message?.text?.trim();
  if (!text) return;
  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  await updateChannelShortsTemplate(env, data.channel_id, text);
  await ctx.reply("✅ Текст уведомления о новом Shorts обновлён.");
}

// ---------------------------------------------------------------------------
// Модерация группы: приветствие новых участников и список спам-фраз.
// Настройки свои у каждого чата; стандартные значения и вся чистая логика —
// в src/lib/moderation-settings.ts. Экран: /settings → чат → «👥 Модерация
// группы».
// ---------------------------------------------------------------------------

const MODERATION_ACTIONS = new Set([
  "mod",
  "wtg",
  "wtx",
  "wrs",
  "wdt",
  "wdr",
  "stg",
  "spl",
  "spa",
  "spd",
  "spr",
  "ltg", // leave-announcement: on/off
  "ltx", // leave-announcement: edit text
  "lrs", // leave-announcement: reset text to default
  "htg", // hide Telegram's own join/leave service messages: on/off
  "atg", // AntiLink: on/off
  "awl", // AntiLink whitelist: list (paginated)
  "awa", // AntiLink whitelist: add prompt
  "awd", // AntiLink whitelist: delete one entry
  "btg", // URL blacklist: on/off
  "bwl", // URL blacklist: list (paginated)
  "bwa", // URL blacklist: add prompt
  "bwd", // URL blacklist: delete one entry
]);

const COD_ACTIONS = new Set([
  "cod", // open the Call of Duty screen
  "codtg", // daily summary: on/off
  "codck", // set/update the bot's Activision cookie
  "codtt", // edit the per-channel title-code override
  "codht", // edit the per-channel summary send hour (Moscow time)
]);

interface View {
  text: string;
  kb: InlineKeyboard;
}

/** Чат, который зарегистрирован именно этим пользователем (через
 * /add_channel), иначе null. */
async function getOwnedChannel(ctx: BotContext, env: Env, channelId: number): Promise<ChannelRow | null> {
  const channel = await getChannelById(env, channelId);
  return channel && channel.owner_user_id === ctx.dbUser.id ? channel : null;
}

function truncateLabel(text: string, max: number): string {
  const chars = Array.from(text); // по символам, а не по кодовым единицам — эмодзи не разрезается
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

/** Показывает экран. Когда апдейт пришёл с инлайн-кнопки
 * (ctx.callbackQuery существует) — правит текущее сообщение на месте, как
 * раньше. Когда апдейта с кнопки НЕТ (апдейт — обычное текстовое
 * сообщение: пользователь нажал кнопку REPLY-клавиатуры снизу, см.
 * HOME_SECTION_BUTTONS/bot.on("message:text") ниже, либо написал команду
 * заново) — редактировать нечего, поэтому отправляется НОВОЕ сообщение с
 * тем же текстом и той же инлайн-клавиатурой. Это единственное место,
 * которое решает «править или отправить» — вызывающий код всегда просто
 * показывает View, не заботясь, как именно пришёл текущий апдейт.
 *
 * Telegram отвечает ошибкой «message is not modified», если при правке
 * новый текст и клавиатура совпали с прежними (например, «сбросить к
 * стандартным», когда уже стандартное) — это не сбой: экран и так
 * актуален. */
async function editScreen(ctx: BotContext, view: View): Promise<void> {
  if (!ctx.callbackQuery) {
    await ctx.reply(view.text, { reply_markup: view.kb });
    return;
  }
  try {
    await ctx.editMessageText(view.text, { reply_markup: view.kb });
  } catch (err) {
    if (err instanceof GrammyError && err.description.includes("message is not modified")) return;
    throw err;
  }
}

/** Единственное место, которое должно собирать View экрана Модерации —
 * проверяет актуальные права бота (checkBotCanDeleteMessages) ПЕРЕД тем,
 * как строить текст, чтобы предупреждение о правах никогда не отставало
 * от реального состояния чата. Вызывается из каждого места, которое
 * показывает этот экран (и через editScreen, и через ctx.reply после
 * текстового ввода) — один лишний вызов Bot API на показ экрана, который
 * и так уже делает несколько обращений к базе, так что заметной
 * дополнительной задержки это не добавляет. */
async function buildLiveModerationView(ctx: BotContext, channel: ChannelRow): Promise<View> {
  const canDeleteMessages = await checkBotCanDeleteMessages(ctx, channel.telegram_chat_id);
  return buildModerationView(channel, canDeleteMessages);
}

async function renderModerationView(ctx: BotContext, channel: ChannelRow): Promise<void> {
  await editScreen(ctx, await buildLiveModerationView(ctx, channel));
}

/** Текст кнопки-тумблера с ВИЗУАЛЬНЫМ состоянием прямо на самой кнопке —
 * ✅ когда включено, ❌ когда выключено, а не только нейтральное
 * "Включить/Выключить X" без собственной индикации состояния. Единая
 * функция для КАЖДОЙ toggle-кнопки в боте (welcome/leave/антиспам/
 * АнтиСсылка/чёрный список/служебные сообщения/ежедневная сводка CoD и
 * любая будущая), чтобы вид был согласован везде одинаково, а не
 * изобретался заново на каждом экране. Текст кнопки остаётся тем же при
 * любом состоянии (не меняется на "Выключить X"/"Включить X") — только
 * значок перед названием показывает текущее состояние. */
function toggleButtonLabel(label: string, enabled: boolean): string {
  return `${enabled ? "✅" : "❌"} ${label}`;
}

/** Правда, если у бота ПРЯМО СЕЙЧАС есть право Telegram «Удалять
 * сообщения» в этом чате — именно то право, без которого
 * hide_service_messages/АнтиСсылка/чёрный список ссылок могут быть честно
 * включены в базе данных, но не будут удалять вообще ничего (Telegram
 * тихо отклоняет deleteMessage без этого права — см. handleGroupMessage
 * выше, где такой отказ лишь пишется в лог). null — само обращение к
 * Telegram не удалось (бот уже не в чате, временная ошибка сети и т.п.):
 * это ДЕЙСТВИТЕЛЬННО неизвестно, а не "права нет", поэтому вызывающий код
 * не должен показывать предупреждение для null так же, как для
 * подтверждённого false. */
async function checkBotCanDeleteMessages(ctx: BotContext, telegramChatId: number): Promise<boolean | null> {
  const botMember = await ctx.api.getChatMember(telegramChatId, ctx.me.id).catch((err) => {
    console.error(`getChatMember (права бота) не удался для чата ${telegramChatId}:`, err);
    return null;
  });
  if (!botMember) return null;
  if (botMember.status === "creator") return true; // у бота в принципе не бывает этого статуса в чужом чате, но на всякий случай — у creator всегда полные права
  if (botMember.status === "administrator") return botMember.can_delete_messages;
  return false; // "member"/"restricted"/"left"/"kicked" — права на удаление чужих сообщений нет ни у кого из них
}

/** ReplyKeyboard «снизу», постоянно видимая под полем ввода (persistent +
 * resized — компактная и не сворачивается после одного нажатия), для
 * одного конкретного канала/группы. Три кнопки — вход в соответствующий
 * раздел (см. HomeSection в src/lib/home-keyboard.ts), плюс «🏠 Меню»,
 * ведущая на выбор другого канала/группы. Отправляется ВМЕСТЕ с обычным
 * сообщением-экраном (как reply_markup у ctx.reply/ctx.api.sendMessage) —
 * это не замена инлайн-меню внутри разделов, а дополнительный быстрый
 * доступ к самим разделам. */
/** Экран выбора канала/группы (пункт 3: раньше был инлайн-список, теперь
 * — ReplyKeyboard снизу, по тому же принципу, что и buildHomeKeyboard
 * ниже). Если апдейт пришёл с инлайн-кнопки (⬅ Назад/🏠 Меню на каком-то
 * из экранов) — у того сообщения убирается инлайн-клавиатура (сам выбор
 * переехал на клавиатуру снизу, оставлять старые кнопки там же было бы
 * сбивающим с толку дублированием), а сама ReplyKeyboard отправляется
 * ОТДЕЛЬНЫМ сообщением следом (Telegram не даёт совместить
 * InlineKeyboardMarkup и ReplyKeyboardMarkup на одном reply_markup — та
 * же причина, по которой buildHomeKeyboard/sendHomeKeyboard ниже делают
 * то же самое для кнопок разделов). */
async function sendChannelChoiceKeyboard(ctx: BotContext, channels: readonly ChannelRow[]): Promise<void> {
  // "📢 РЕКЛАМА" не привязана ни к какому каналу (см. handleAdCallback и
  // super-admins.ts), поэтому ДАЖЕ суперадмин без единого своего
  // зарегистрированного канала/группы должен увидеть эту кнопку -- ранний
  // return ниже (раньше срабатывавший для ЛЮБОГО человека без каналов)
  // теперь учитывает это отдельно, а не просто пропускает клавиатуру
  // целиком.
  const showAdButton = isSuperAdminUsername(ctx.from?.username);

  if (channels.length === 0 && !showAdButton) {
    await editScreen(ctx, { text: "У вас пока нет зарегистрированных каналов/групп — см. /start.", kb: new InlineKeyboard() });
    return;
  }

  const promptText =
    channels.length === 0
      ? "У вас пока нет зарегистрированных каналов/групп — см. /start."
      : "Какой канал/группа? Выберите кнопкой снизу.";
  await editScreen(ctx, { text: promptText, kb: new InlineKeyboard() });

  if (!ctx.chat) return; // см. тот же комментарий про ctx.chat в sendHomeKeyboard ниже
  const kb = new Keyboard();
  channels.forEach((ch, i) => {
    if (i > 0) kb.row();
    kb.text(formatChannelChoiceButtonLabel(ch));
  });
  if (showAdButton) {
    if (channels.length > 0) kb.row();
    kb.text(AD_BROADCAST_BUTTON_LABEL);
  }
  kb.resized().persistent();
  await ctx.api.sendMessage(ctx.chat.id, "⌨️ Выберите канал/группу кнопкой снизу.", { reply_markup: kb });
}

function buildHomeKeyboard(channel: ChannelRow): Keyboard {
  return new Keyboard()
    .text(formatHomeButtonLabel("channel", channel))
    .row()
    .text(formatHomeButtonLabel("streamers", channel))
    .row()
    .text(formatHomeButtonLabel("moderation", channel))
    .row()
    .text(HOME_MENU_BUTTON_LABEL)
    .resized()
    .persistent();
}

/** Отправляет клавиатуру снизу отдельным (коротким, почти незаметным)
 * сообщением — Telegram не позволяет совместить InlineKeyboardMarkup и
 * ReplyKeyboardMarkup на одном reply_markup, так что её нельзя
 * прикрепить прямо к основному экрану (renderChannelSettings и т.д.),
 * который и так уже несёт инлайн-клавиатуру. Вызывается РОВНО один раз
 * на вход в канал (через callback set:ch или через саму reply-кнопку
 * «🏠 Меню» → выбор канала), а не при каждом editScreen/toggle внутри уже
 * открытого канала — иначе каждое нажатие toggle-кнопки плодило бы ещё
 * одно такое сообщение. */
async function sendHomeKeyboard(ctx: BotContext, channel: ChannelRow): Promise<void> {
  // ctx.chat типизирован как Chat | undefined (внутри "callback_query:data"
  // это бывает, если исходное сообщение слишком старое и Telegram уже не
  // прислал его в апдейте) -- и ctx.reply в этом случае НЕ промолчит, а
  // выбросит исключение (grammY сам вызывает chatId ?? throw изнутри),
  // так что явная проверка здесь обязательна, а не просто подстраховка:
  // без неё необработанное исключение прервало бы answerCallbackQuery()
  // чуть ниже в "callback_query:data" и показало бы человеку красную
  // ошибку в Telegram, хотя сам экран настроек к этому моменту уже успешно
  // показан -- это вспомогательная функция, а не критичная для него.
  if (!ctx.chat) return;
  await ctx.api.sendMessage(ctx.chat.id, "⌨️ Быстрый доступ к разделам — кнопки снизу.", {
    reply_markup: buildHomeKeyboard(channel),
  });
}

/** canDeleteMessages: результат checkBotCanDeleteMessages. true/null (право
 * есть или не удалось проверить) — экран как раньше, без предупреждения:
 * null НЕ считается подтверждённым отсутствием права (см. комментарий у
 * checkBotCanDeleteMessages), поэтому по умолчанию (прямой вызов без
 * этого параметра, как в тестах) тоже true — чтобы случайно не показать
 * ложную тревогу там, где право на самом деле никто не проверял.
 * confirmed false — единственный случай, когда стоит предупреждение: три
 * функции на этом экране (hide_service_messages/АнтиСсылка/чёрный список)
 * физически не могут ничего удалить без этого права, какими бы ни были их
 * собственные тумблеры. */
function buildModerationView(channel: ChannelRow, canDeleteMessages: boolean | null = true): View {
  const phrases = resolveSpamPhrases(channel.spam_phrases);
  const whitelist = resolveAntilinkWhitelist(channel.antilink_whitelist);
  const blacklist = resolveUrlBlacklist(channel.url_blacklist);
  const permissionWarning = buildBotDeletePermissionWarning(canDeleteMessages);
  const text =
    permissionWarning +
    `👥 Модерация: ${channel.title ?? channel.telegram_chat_id}\n` +
    "Работает в группах, где бот — администратор (в каналах не применяется).\n\n" +
    `Приветствие новых участников: ${channel.welcome_enabled ? "вкл" : "выкл"}\n` +
    `Уведомление о выходе участника: ${channel.leave_enabled ? "вкл" : "выкл"}\n` +
    `Удаление приветствия/уведомления о выходе через: ${formatDeleteAfter(channel.welcome_delete_after_seconds)}\n` +
    `Скрывать системные «вступил/покинул» от Telegram: ${channel.hide_service_messages ? "вкл" : "выкл"} ` +
    "(не текст бота — это строка самого Telegram)\n" +
    `Проверка описания профиля на спам: ${channel.spam_filter_enabled ? "вкл" : "выкл"} ` +
    `(фраз в списке: ${phrases.length}; при совпадении — блокировка на 30 дней)\n` +
    `АнтиСсылка: ${channel.antilink_enabled ? "вкл" : "выкл"} ` +
    `(в белом списке: ${whitelist.length} доменов; админы группы не фильтруются)\n` +
    `Чёрный список ссылок: ${channel.url_blacklist_enabled ? "вкл" : "выкл"} ` +
    `(в списке: ${blacklist.length} ссылок; работает независимо от АнтиСсылки; админы не фильтруются)\n` +
    "При удалении сообщения АнтиСсылкой или чёрным списком бот присылает в группу отдельное сообщение с указанием причины.\n\n" +
    `Текст приветствия (${channel.welcome_template ? "свой" : "стандартный"}):\n` +
    `${resolveWelcomeTemplate(channel.welcome_template)}\n\n` +
    `Текст уведомления о выходе (${channel.leave_template ? "свой" : "стандартный"}):\n` +
    resolveLeaveTemplate(channel.leave_template);
  const kb = new InlineKeyboard()
    .text(toggleButtonLabel("Приветствие новых участников", Boolean(channel.welcome_enabled)), `set:wtg:${channel.id}`)
    .row()
    .text("✏️ Изменить текст приветствия", `set:wtx:${channel.id}`)
    .row()
    .text("⏱ Время удаления приветствия/выхода", `set:wdt:${channel.id}`)
    .row()
    .text(toggleButtonLabel("Уведомление о выходе", Boolean(channel.leave_enabled)), `set:ltg:${channel.id}`)
    .row()
    .text("✏️ Изменить текст уведомления о выходе", `set:ltx:${channel.id}`)
    .row()
    .text(toggleButtonLabel("Скрывать системные «вступил/покинул»", Boolean(channel.hide_service_messages)), `set:htg:${channel.id}`)
    .row()
    .text(toggleButtonLabel("Проверка спама", Boolean(channel.spam_filter_enabled)), `set:stg:${channel.id}`)
    .row()
    .text(`📝 Спам-фразы (${phrases.length})`, `set:spl:${channel.id}:0`)
    .row()
    .text(toggleButtonLabel("АнтиСсылка", Boolean(channel.antilink_enabled)), `set:atg:${channel.id}`)
    .row()
    .text(`🔗 Белый список ссылок (${whitelist.length})`, `set:awl:${channel.id}:0`)
    .row()
    .text(toggleButtonLabel("Чёрный список ссылок", Boolean(channel.url_blacklist_enabled)), `set:btg:${channel.id}`)
    .row()
    .text(`⛔ Чёрный список ссылок (${blacklist.length})`, `set:bwl:${channel.id}:0`)
    .row()
    .text("⬅ Назад", `set:ch:${channel.id}`)
    .row()
    .text("🏠 Меню", "set:menu");
  return { text, kb };
}

/** Экран настроек Call of Duty/Activision для одного канала --
 * ВАЖНО: activisionConfigured относится к боту ЦЕЛИКОМ (служебная сессия
 * одна на весь бот, см. activision_session в schema.sql), а не к этому
 * конкретному каналу -- текст ниже это явно отражает, чтобы не создавать
 * впечатление, будто у каждого канала своя отдельная Activision-сессия. */
function buildCodSettingsView(channel: ChannelRow, activisionConfigured: boolean, authorizedCount: number): View {
  const titleCode = resolveCodTitleCode(channel.cod_title_code);
  const summaryHour = resolveCodSummaryHourMsk(channel.cod_summary_hour_msk);

  // Три шага настройки показаны по порядку, каждый со своей меткой
  // "✅ готово" / "☐ ещё нет" — владельцу сразу видно, на каком шаге он
  // сейчас остановился, а не только сухие статусы без контекста.
  const step1Done = activisionConfigured;
  const step2Done = authorizedCount > 0;
  const stepMark = (done: boolean) => (done ? "✅" : "☐");

  const text =
    `🎮 Call of Duty: ${channel.title ?? channel.telegram_chat_id}\n\n` +
    `Что это: раз в день, в ${summaryHour}:00 по московскому времени для ЭТОЙ группы ` +
    "(своё время для каждой группы — см. кнопку «🕐 Время отправки» ниже, по умолчанию 23:00), " +
    "бот присылает в эту группу сводку по играм каждого авторизованного участника. " +
    "Чтобы это заработало, нужно пройти 3 шага по порядку — ниже видно, какой уже сделан.\n\n" +
    `${stepMark(step1Done)} Шаг 1 — служебный Activision-аккаунт бота.\n` +
    `Статус: ${activisionConfigured ? "настроен" : "НЕ настроен"}. ` +
    "Это ОДИН аккаунт на весь бот, общий сразу для всех ваших групп — не отдельно для этой. " +
    "Нужен отдельный, специально созданный Activision-аккаунт (не ваш личный). " +
    "Кнопка «🔑 Задать/Обновить Activision-cookie» ниже — там же инструкция, как достать cookie из браузера.\n\n" +
    `${stepMark(step2Done)} Шаг 2 — участники должны пройти авторизацию в самой группе.\n` +
    `Авторизовано сейчас: ${authorizedCount}. ` +
    "Это происходит само: когда новый человек вступает в группу (и сводка включена — см. шаг 3), " +
    "бот сам задаёт ему 2 вопроса (имя и Activision-тег) прямо в группе. " +
    "Отдельной кнопки для этого шага нет — его не нужно запускать вручную.\n\n" +
    "Шаг 3 — включить саму сводку для этой группы.\n" +
    `Сейчас: ${channel.cod_summary_enabled ? "включена" : "выключена"}. ` +
    "Кнопка-тумблер первая в списке ниже.\n\n" +
    `Код игры (title) для этой группы: «${titleCode}»` +
    (channel.cod_title_code
      ? "."
      : " — это значение по умолчанию, оно НЕ подтверждено достоверно для Black Ops 7/Modern Warfare 4 (Activision нигде это не публикует). " +
        "Если сводка не находит статистику — попробуйте сменить код кнопкой «✏️ Изменить код игры» ниже; другие варианты для пробы: bo6, mw4, bo4.") +
    "\n\n" +
    "Также важно: у каждого участника профиль Call of Duty должен быть публичным — иначе бот не сможет прочитать его статистику, " +
    "даже если всё остальное настроено верно. Участнику нужно зайти на callofduty.com → Account Linking → включить видимость статистики для посторонних аккаунтов.";

  const kb = new InlineKeyboard()
    .text(toggleButtonLabel("Ежедневная сводка", Boolean(channel.cod_summary_enabled)), `set:codtg:${channel.id}`)
    .row()
    .text(activisionConfigured ? "🔑 Обновить Activision-cookie" : "🔑 Задать Activision-cookie", `set:codck:${channel.id}`)
    .row()
    .text("✏️ Изменить код игры (title)", `set:codtt:${channel.id}`)
    .row()
    .text(`🕐 Время отправки: ${summaryHour}:00 МСК`, `set:codht:${channel.id}`)
    .row()
    .text("⬅ Назад", `set:ch:${channel.id}`)
    .row()
    .text("🏠 Меню", "set:menu");
  return { text, kb };
}

/** В отличие от buildCodSettingsView/buildModerationView выше, сам список
 * триггеров и его редактирование -- НЕ инлайн-кнопки в чате, а отдельный
 * Mini App (src/handlers/triggers-api.ts): произвольное число строк с
 * двумя текстовыми полями и переключателем режима на каждую неудобно
 * умещать в callback_data (лимит Telegram -- 64 байта) и инлайн-клавиатуру
 * вообще. Этот экран в чате -- только счётчик и кнопка, которая открывает
 * Mini App уже для конкретного channel.id (ссылка несёт channel_id/
 * channel_title параметрами запроса -- см. саму страницу), а не общий
 * вход с выбором группы внутри. */
function buildTriggersSettingsView(env: Env, channel: ChannelRow, triggerCount: number): View {
  const text =
    `🔤 Триггеры: ${channel.title ?? channel.telegram_chat_id}\n\n` +
    "Бот отвечает заданным текстом на сообщения в группе, содержащие нужное слово/фразу (или в точности равные ей). " +
    `Сейчас настроено триггеров: ${triggerCount}.\n\n` +
    "Само добавление/редактирование — в отдельном окне ниже, список текстом в чат не поместился бы удобно.";

  const kb = new InlineKeyboard();
  if (env.WORKER_URL) {
    const url = `${env.WORKER_URL}/webapp/triggers?channel_id=${channel.id}&channel_title=${encodeURIComponent(channel.title ?? String(channel.telegram_chat_id))}`;
    kb.webApp("📝 Открыть редактор триггеров", url).row();
  }
  kb.text("⬅ Назад", `set:ch:${channel.id}`).row().text("🏠 Меню", "set:menu");
  return { text, kb };
}

function buildWelcomePromptView(channelId: number): View {
  const text =
    `Отправьте новый текст приветствия для новых участников (обычный текст, до ${WELCOME_TEMPLATE_MAX_LENGTH} символов).\n\n` +
    "Подстановки:\n" +
    "{name} — имя и фамилия\n" +
    "{username} — ник (@...)\n" +
    "{registered} — приблизительная дата регистрации\n" +
    "{chat} — название группы\n\n" +
    `Если у человека есть фото профиля, оно прикрепляется к приветствию (при тексте длиннее ${TELEGRAM_CAPTION_LIMIT} символов — без фото).\n\n` +
    `Стандартный текст:\n${DEFAULT_WELCOME_TEMPLATE}`;
  const kb = new InlineKeyboard()
    .text("↩️ Вернуть стандартный текст", `set:wrs:${channelId}`)
    .row()
    .text("⬅ Отмена", `set:mod:${channelId}`);
  return { text, kb };
}

function buildLeavePromptView(channelId: number): View {
  const text =
    `Отправьте новый текст уведомления о выходе участника (обычный текст, до ${LEAVE_TEMPLATE_MAX_LENGTH} символов).\n\n` +
    "Показывается и когда участник вышел сам, и когда его исключил администратор.\n\n" +
    "Подстановки:\n" +
    "{name} — имя и фамилия\n" +
    "{username} — ник (@...)\n" +
    "{chat} — название группы\n\n" +
    `Стандартный текст:\n${DEFAULT_LEAVE_TEMPLATE}`;
  const kb = new InlineKeyboard()
    .text("↩️ Вернуть стандартный текст", `set:lrs:${channelId}`)
    .row()
    .text("⬅ Отмена", `set:mod:${channelId}`);
  return { text, kb };
}

function buildWelcomeDeletePromptView(channelId: number, currentSeconds: number): View {
  const text =
    "Через сколько минут после отправки удалять приветствие/уведомление о выходе из группы?\n\n" +
    `Сейчас: ${formatDeleteAfter(currentSeconds)}.\n` +
    "Отправьте число минут (например, 10). 0 — не удалять вообще. Максимум — 1440 (24 часа).";
  const kb = new InlineKeyboard()
    .text(`↩️ Вернуть стандартное (${DEFAULT_WELCOME_DELETE_AFTER_SECONDS / 60} мин)`, `set:wdr:${channelId}`)
    .row()
    .text("⬅ Отмена", `set:mod:${channelId}`);
  return { text, kb };
}

/** One page of a flat, numbered, by-position list with a ❌-delete button
 * per item plus Prev/Next navigation — the shared rendering shape behind
 * both buildSpamPhraseListView and buildAntilinkWhitelistView below, so
 * the two stay visually and behaviorally consistent rather than drifting
 * apart as separate copies. `page` is clamped into range here (not by the
 * caller) so a stale "next page" button pressed after items were removed
 * can never point past the end. */
function buildPaginatedListKeyboard(params: {
  items: readonly string[];
  page: number;
  pageSize: number;
  itemLabelLength: number;
  /** `page` here is the final, already-clamped page being shown — so the
   * delete button's callback_data carries back the page the owner was
   * actually looking at, and removing an item keeps them on the same
   * page afterward instead of jumping back to page 1. */
  deleteAction: (index: number, page: number) => string;
  pageAction: (page: number) => string;
}): { kb: InlineKeyboard; page: number; totalPages: number; pageItems: Array<{ item: string; index: number }> } {
  const totalPages = Math.max(1, Math.ceil(params.items.length / params.pageSize));
  const page = Math.min(Math.max(0, params.page), totalPages - 1);
  const start = page * params.pageSize;
  const pageItems = params.items
    .slice(start, start + params.pageSize)
    .map((item, i) => ({ item, index: start + i }));

  const kb = new InlineKeyboard();
  pageItems.forEach(({ item, index }) => {
    kb.text(`❌ ${truncateLabel(item, params.itemLabelLength)}`, params.deleteAction(index, page)).row();
  });
  if (totalPages > 1) {
    if (page > 0) kb.text("⬅️ Пред.", params.pageAction(page - 1));
    kb.text(`${page + 1}/${totalPages}`, params.pageAction(page)); // неактивная кнопка-индикатор
    if (page < totalPages - 1) kb.text("След. ➡️", params.pageAction(page + 1));
    kb.row();
  }
  return { kb, page, totalPages, pageItems };
}

function buildSpamPhraseListView(channel: ChannelRow, page = 0): View {
  const phrases = resolveSpamPhrases(channel.spam_phrases);
  const { kb, pageItems, totalPages, page: clampedPage } = buildPaginatedListKeyboard({
    items: phrases,
    page,
    pageSize: SPAM_PHRASE_PAGE_SIZE,
    itemLabelLength: 28,
    deleteAction: (i, p) => `set:spd:${channel.id}:${i}:${p}`,
    pageAction: (p) => `set:spl:${channel.id}:${p}`,
  });
  const body = pageItems.length
    ? pageItems.map(({ item, index }) => `${index + 1}. ${item}`).join("\n")
    : "(список пуст — проверка ничего не ловит)";
  const text =
    `📝 Спам-фразы: ${channel.title ?? channel.telegram_chat_id}\n` +
    "Если в описании (bio) нового участника есть любая из этих фраз, бот блокирует его на 30 дней. " +
    "Регистр и лишние пробелы не важны. Ограничения на количество фраз нет — список показывается страницами.\n\n" +
    `Всего фраз: ${phrases.length}${totalPages > 1 ? `, страница ${clampedPage + 1} из ${totalPages}` : ""}\n\n` +
    `${body}\n\n` +
    `${channel.spam_phrases === null ? "Список стандартный. " : ""}` +
    "Чтобы изменить фразу — удалите её (❌) и добавьте заново.";
  kb.text("➕ Добавить фразы", `set:spa:${channel.id}`)
    .row()
    .text("↩️ Сбросить к стандартным", `set:spr:${channel.id}`)
    .row()
    .text("⬅ Назад", `set:mod:${channel.id}`)
    .row()
    .text("🏠 Меню", "set:menu");
  return { text, kb };
}

function buildSpamAddPromptView(channelId: number): View {
  const text =
    "Отправьте фразы, которые нужно добавить, — по одной на строку.\n" +
    `Длина фразы — от ${SPAM_PHRASE_MIN_LENGTH} до ${SPAM_PHRASE_MAX_LENGTH} символов. Ограничения на общее количество фраз в списке нет. ` +
    "Слишком короткая фраза совпала бы с описаниями обычных людей и привела бы к ложным блокировкам.";
  const kb = new InlineKeyboard().text("⬅ Отмена", `set:spl:${channelId}:0`);
  return { text, kb };
}

// ---------------------------------------------------------------------------
// AntiLink: on/off toggle + whitelist editor
// ---------------------------------------------------------------------------

function buildAntilinkWhitelistView(channel: ChannelRow, page = 0): View {
  const whitelist = resolveAntilinkWhitelist(channel.antilink_whitelist);
  const { kb, pageItems, totalPages, page: clampedPage } = buildPaginatedListKeyboard({
    items: whitelist,
    page,
    pageSize: ANTILINK_WHITELIST_PAGE_SIZE,
    itemLabelLength: 32,
    deleteAction: (i, p) => `set:awd:${channel.id}:${i}:${p}`,
    pageAction: (p) => `set:awl:${channel.id}:${p}`,
  });
  const body = pageItems.length
    ? pageItems.map(({ item, index }) => `${index + 1}. ${item}`).join("\n")
    : "(белый список пуст — при включённой АнтиСсылке удаляются вообще все ссылки)";
  const text =
    `🔗 Белый список ссылок: ${channel.title ?? channel.telegram_chat_id}\n` +
    `АнтиСсылка сейчас: ${channel.antilink_enabled ? "включена" : "выключена"}.\n` +
    "Пока включена — бот удаляет из группы любое сообщение со ссылкой, чей домен не в этом списке " +
    "(поддомены разрешённого домена тоже разрешены). Администраторов группы фильтр не проверяет.\n\n" +
    `Всего доменов: ${whitelist.length}${totalPages > 1 ? `, страница ${clampedPage + 1} из ${totalPages}` : ""}\n\n` +
    `${body}`;
  kb.text("➕ Добавить домены", `set:awa:${channel.id}`)
    .row()
    .text("⬅ Назад", `set:mod:${channel.id}`)
    .row()
    .text("🏠 Меню", "set:menu");
  return { text, kb };
}

function buildAntilinkWhitelistAddPromptView(channelId: number): View {
  const text =
    "Отправьте домены или ссылки, которые нужно разрешить, — по одной на строку.\n" +
    "Например:\nyoutube.com\nhttps://vk.com/\nt.me\n\n" +
    "Поддомены указанного домена разрешаются автоматически (youtube.com разрешит и www.youtube.com, и m.youtube.com). " +
    "Ограничения на количество доменов в списке нет.";
  const kb = new InlineKeyboard().text("⬅ Отмена", `set:awl:${channelId}:0`);
  return { text, kb };
}

// ---------------------------------------------------------------------------
// URL blacklist: on/off toggle + list editor. Independent of AntiLink's
// whitelist above -- works even with AntiLink itself off. See
// src/lib/antilink.ts's own top-of-file comment on why this matches the
// FULL link (channel/page), not just the domain the way the whitelist
// does.
// ---------------------------------------------------------------------------

function buildUrlBlacklistView(channel: ChannelRow, page = 0): View {
  const blacklist = resolveUrlBlacklist(channel.url_blacklist);
  // buildPaginatedListKeyboard works on plain strings; .display is what
  // the owner actually typed (see normalizeBlacklistEntry's own comment
  // on why that's what's shown, not the normalized {hostname, path}), and
  // the index into this mapped array is still the right index into
  // `blacklist` itself since .map() preserves order/position.
  const displayed = blacklist.map((e) => e.display);
  const { kb, pageItems, totalPages, page: clampedPage } = buildPaginatedListKeyboard({
    items: displayed,
    page,
    pageSize: URL_BLACKLIST_PAGE_SIZE,
    itemLabelLength: 32,
    deleteAction: (i, p) => `set:bwd:${channel.id}:${i}:${p}`,
    pageAction: (p) => `set:bwl:${channel.id}:${p}`,
  });
  const body = pageItems.length
    ? pageItems.map(({ item, index }) => `${index + 1}. ${item}`).join("\n")
    : "(чёрный список пуст)";
  const text =
    `⛔ Чёрный список ссылок: ${channel.title ?? channel.telegram_chat_id}\n` +
    `Сейчас: ${channel.url_blacklist_enabled ? "включён" : "выключен"}. Работает независимо от АнтиСсылки.\n` +
    "Пока включён — бот удаляет из группы сообщение с ссылкой на конкретный канал/страницу из этого списка " +
    "(ссылки глубже тоже блокируются: если в списке t.me/канал, заблокируется и t.me/канал/123). " +
    "Вся остальная платформа не блокируется — только то, что указано здесь. Администраторов группы фильтр не проверяет.\n\n" +
    `Всего ссылок: ${blacklist.length}${totalPages > 1 ? `, страница ${clampedPage + 1} из ${totalPages}` : ""}\n\n` +
    `${body}`;
  kb.text("➕ Добавить ссылки", `set:bwa:${channel.id}`)
    .row()
    .text("⬅ Назад", `set:mod:${channel.id}`)
    .row()
    .text("🏠 Меню", "set:menu");
  return { text, kb };
}

function buildUrlBlacklistAddPromptView(channelId: number): View {
  const text =
    "Отправьте полные ссылки на конкретные каналы/страницы, которые нужно заблокировать, — по одной на строку.\n" +
    "Например:\nt.me/спам_канал\nhttps://www.youtube.com/@спам_канал\n\n" +
    "Важно: укажите именно ссылку на конкретный канал/страницу, а не домен целиком — " +
    "«t.me» или «youtube.com» без ничего после не примутся, это заблокировало бы всю платформу, " +
    "а не один канал. Ограничения на количество ссылок в списке нет.";
  const kb = new InlineKeyboard().text("⬅ Отмена", `set:bwl:${channelId}:0`);
  return { text, kb };
}

/** Обрабатывает нажатие одной из кнопок ReplyKeyboard снизу (см.
 * HOME_SECTION_BUTTONS/HomeSection в src/lib/home-keyboard.ts) —
 * пришедшее как обычное текстовое сообщение, совпавшее с
 * parseHomeKeyboardPress в bot.on("message", ...) выше. "channel" /
 * "streamers" / "moderation" открывают тот же самый экран, что и
 * соответствующая инлайн-кнопка (set:ch / set:strs / set:mod), для того
 * же самого канала. "menu" открывает выбор канала — то же самое, что
 * set:menu.
 *
 * ВАЖНО, в отличие от action === "ch"/"strs" в handleSettingsCallback
 * (которые используют "голый" getChannelById БЕЗ проверки владения —
 * это безопасно для них ТОЛЬКО потому, что channel.id там приходит
 * исключительно из callback_data инлайн-кнопки, а её текст никогда не
 * показывается пользователю открытым текстом): здесь channel.id приходит
 * из ВИДИМОГО текста кнопки ReplyKeyboard, который теоретически можно
 * напечатать вручную с любым числом. Поэтому здесь ОБЯЗАТЕЛЬНО
 * getOwnedChannel (с проверкой owner_user_id), а не getChannelById —
 * иначе подставив чужой числовой id в скобках, можно было бы открыть
 * чужой канал. */
async function handleHomeKeyboardPress(ctx: BotContext, env: Env, press: HomeKeyboardPress): Promise<void> {
  if (press.kind === "menu") {
    await handleSettingsCallback(ctx, env, ["menu"]);
    return;
  }

  const channel = await getOwnedChannel(ctx, env, press.channelId);
  if (!channel) {
    await editScreen(ctx, {
      text: "Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы, или кнопка устарела). Откройте /settings заново.",
      kb: new InlineKeyboard().text("🏠 Меню", "set:menu"),
    });
    return;
  }

  await setSession(env, ctx.dbUser.id, IDLE_SESSION); // как и «Отмена»/вход в раздел с инлайн-кнопки — сбрасывает незавершённый ввод
  switch (press.section) {
    case "channel":
      await renderChannelSettings(ctx, env, channel);
      return;
    case "streamers":
      await renderStreamerList(ctx, env, channel);
      return;
    case "moderation":
      await renderModerationView(ctx, channel);
      return;
  }
}

async function handleModerationCallback(ctx: BotContext, env: Env, action: string, rest: string[]): Promise<void> {
  const channel = await getOwnedChannel(ctx, env, Number(rest[1]));
  if (!channel) {
    await editScreen(ctx, {
      text: "Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Откройте /settings заново.",
      kb: new InlineKeyboard().text("🏠 Меню", "set:menu"),
    });
    return;
  }

  switch (action) {
    case "mod": {
      await setSession(env, ctx.dbUser.id, IDLE_SESSION); // «Отмена» с экрана ввода тоже приходит сюда
      await renderModerationView(ctx, channel);
      return;
    }
    case "wtg":
    case "stg":
    case "ltg":
    case "atg":
    case "btg":
    case "htg": {
      // A Record (rather than a growing chain of ternaries) so adding a
      // seventh toggle later is one more line here, not one more branch to
      // thread through an already-long conditional.
      const TOGGLE_ACTION_TO_FLAG: Record<"wtg" | "stg" | "ltg" | "atg" | "btg" | "htg", ChannelFlag> = {
        wtg: "welcome_enabled",
        stg: "spam_filter_enabled",
        ltg: "leave_enabled",
        atg: "antilink_enabled",
        btg: "url_blacklist_enabled",
        htg: "hide_service_messages",
      };
      const flag = TOGGLE_ACTION_TO_FLAG[action as keyof typeof TOGGLE_ACTION_TO_FLAG];
      const updated = await toggleChannelFlag(env, channel.id, flag);
      if (updated) {
        await ctx.answerCallbackQuery({ text: toggleConfirmationText(flag, Boolean(updated[flag])) }).catch(() => undefined);
      }
      await renderModerationView(ctx, updated ?? channel);
      return;
    }
    case "wtx": {
      await setSession(env, ctx.dbUser.id, { step: "awaiting_welcome_template", data: { channel_id: channel.id } });
      await editScreen(ctx, buildWelcomePromptView(channel.id));
      return;
    }
    case "wrs": {
      const updated = await updateChannelWelcomeTemplate(env, channel.id, null);
      await setSession(env, ctx.dbUser.id, IDLE_SESSION);
      await renderModerationView(ctx, updated ?? channel);
      return;
    }
    case "ltx": {
      await setSession(env, ctx.dbUser.id, { step: "awaiting_leave_template", data: { channel_id: channel.id } });
      await editScreen(ctx, buildLeavePromptView(channel.id));
      return;
    }
    case "lrs": {
      const updated = await updateChannelLeaveTemplate(env, channel.id, null);
      await setSession(env, ctx.dbUser.id, IDLE_SESSION);
      await renderModerationView(ctx, updated ?? channel);
      return;
    }
    case "wdt": {
      await setSession(env, ctx.dbUser.id, { step: "awaiting_welcome_delete_after", data: { channel_id: channel.id } });
      await editScreen(ctx, buildWelcomeDeletePromptView(channel.id, channel.welcome_delete_after_seconds));
      return;
    }
    case "wdr": {
      const updated = await updateChannelWelcomeDeleteAfter(env, channel.id, DEFAULT_WELCOME_DELETE_AFTER_SECONDS);
      await setSession(env, ctx.dbUser.id, IDLE_SESSION);
      await renderModerationView(ctx, updated ?? channel);
      return;
    }
    case "spl": {
      await setSession(env, ctx.dbUser.id, IDLE_SESSION);
      await editScreen(ctx, buildSpamPhraseListView(channel, Number(rest[2] ?? 0)));
      return;
    }
    case "spa": {
      await setSession(env, ctx.dbUser.id, { step: "awaiting_spam_phrases", data: { channel_id: channel.id } });
      await editScreen(ctx, buildSpamAddPromptView(channel.id));
      return;
    }
    case "spd": {
      // Индекс относится к списку в момент показа экрана; если список
      // успел измениться (устаревшая кнопка), removeSpamPhraseAt вернёт null
      // и ничего не удалится — экран просто обновится. rest[3] несёт номер
      // страницы, с которой была нажата кнопка удаления, чтобы после
      // удаления остаться на той же странице, а не перескакивать на первую.
      const next = removeSpamPhraseAt(resolveSpamPhrases(channel.spam_phrases), Number(rest[2]));
      const updated = next ? await updateChannelSpamPhrases(env, channel.id, serializeSpamPhrases(next)) : channel;
      await editScreen(ctx, buildSpamPhraseListView(updated ?? channel, Number(rest[3] ?? 0)));
      return;
    }
    case "spr": {
      const updated = await updateChannelSpamPhrases(env, channel.id, null);
      await editScreen(ctx, buildSpamPhraseListView(updated ?? channel, 0));
      return;
    }
    case "awl": {
      await setSession(env, ctx.dbUser.id, IDLE_SESSION);
      await editScreen(ctx, buildAntilinkWhitelistView(channel, Number(rest[2] ?? 0)));
      return;
    }
    case "awa": {
      await setSession(env, ctx.dbUser.id, { step: "awaiting_antilink_whitelist", data: { channel_id: channel.id } });
      await editScreen(ctx, buildAntilinkWhitelistAddPromptView(channel.id));
      return;
    }
    case "awd": {
      // Та же логика «устаревшей кнопки», что и у spd выше, и то же
      // сохранение текущей страницы после удаления.
      const next = removeWhitelistEntryAt(resolveAntilinkWhitelist(channel.antilink_whitelist), Number(rest[2]));
      const updated = next ? await updateChannelAntilinkWhitelist(env, channel.id, serializeAntilinkWhitelist(next)) : channel;
      await editScreen(ctx, buildAntilinkWhitelistView(updated ?? channel, Number(rest[3] ?? 0)));
      return;
    }
    case "bwl": {
      await setSession(env, ctx.dbUser.id, IDLE_SESSION);
      await editScreen(ctx, buildUrlBlacklistView(channel, Number(rest[2] ?? 0)));
      return;
    }
    case "bwa": {
      await setSession(env, ctx.dbUser.id, { step: "awaiting_url_blacklist", data: { channel_id: channel.id } });
      await editScreen(ctx, buildUrlBlacklistAddPromptView(channel.id));
      return;
    }
    case "bwd": {
      // Та же логика «устаревшей кнопки» и сохранения текущей страницы
      // после удаления, что и у awd выше.
      const next = removeBlacklistEntryAt(resolveUrlBlacklist(channel.url_blacklist), Number(rest[2]));
      const updated = next ? await updateChannelUrlBlacklist(env, channel.id, serializeUrlBlacklist(next)) : channel;
      await editScreen(ctx, buildUrlBlacklistView(updated ?? channel, Number(rest[3] ?? 0)));
      return;
    }
  }
}

async function handleCodCallback(ctx: BotContext, env: Env, action: string, rest: string[]): Promise<void> {
  const channel = await getOwnedChannel(ctx, env, Number(rest[1]));
  if (!channel) {
    await editScreen(ctx, {
      text: "Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Откройте /settings заново.",
      kb: new InlineKeyboard().text("🏠 Меню", "set:menu"),
    });
    return;
  }

  switch (action) {
    case "cod": {
      await setSession(env, ctx.dbUser.id, IDLE_SESSION); // «Отмена» с экрана ввода тоже приходит сюда
      const [session, authorized] = await Promise.all([
        getActivisionSession(env),
        listCodAuthorizationsByChannel(env, channel.id),
      ]);
      await editScreen(ctx, buildCodSettingsView(channel, Boolean(session?.cookie_value?.trim()), authorized.length));
      return;
    }
    case "codtg": {
      const updated = await toggleChannelFlag(env, channel.id, "cod_summary_enabled");
      if (updated) {
        await ctx
          .answerCallbackQuery({ text: toggleConfirmationText("cod_summary_enabled", Boolean(updated.cod_summary_enabled)) })
          .catch(() => undefined);
      }
      const [session, authorized] = await Promise.all([
        getActivisionSession(env),
        listCodAuthorizationsByChannel(env, (updated ?? channel).id),
      ]);
      await editScreen(ctx, buildCodSettingsView(updated ?? channel, Boolean(session?.cookie_value?.trim()), authorized.length));
      return;
    }
    case "codck": {
      await setSession(env, ctx.dbUser.id, { step: "awaiting_cod_cookie", data: { return_to_channel_id: channel.id } });
      await editScreen(ctx, {
        text:
          "Пришлите значение ACT_SSO_COOKIE одним сообщением.\n\n" +
          "Как получить: зайдите на callofduty.com под служебным Activision-аккаунтом бота → откройте инструменты разработчика (Ctrl+Shift+I) → Application/Хранилище → Cookies → callofduty.com → найдите ACT_SSO_COOKIE → скопируйте значение.\n\n" +
          "Эта сессия общая для всего бота (не только для этой группы) и рано или поздно протухает — обновлять её тем же способом по мере необходимости.",
        kb: new InlineKeyboard().text("Отмена", `set:cod:${channel.id}`),
      });
      return;
    }
    case "codtt": {
      await setSession(env, ctx.dbUser.id, { step: "awaiting_cod_title_code", data: { channel_id: channel.id } });
      await editScreen(ctx, {
        text:
          `Текущий код игры: «${resolveCodTitleCode(channel.cod_title_code)}».\n\n` +
          "Пришлите новый код одним сообщением (например: bo7, mw4 — когда подтверждённый код для Modern Warfare 4 станет известен). Это тот самый неподтверждённый параметр — см. объяснение в /settings help.",
        kb: new InlineKeyboard().text("Отмена", `set:cod:${channel.id}`),
      });
      return;
    }
    case "codht": {
      await setSession(env, ctx.dbUser.id, { step: "awaiting_cod_summary_hour", data: { channel_id: channel.id } });
      await editScreen(ctx, {
        text:
          `Текущее время отправки: ${resolveCodSummaryHourMsk(channel.cod_summary_hour_msk)}:00 по московскому времени.\n\n` +
          "Пришлите одним сообщением час от 0 до 23 (например: 23 — это и есть значение по умолчанию). " +
          "Минуты не настраиваются — сводка отправляется ровно в начале указанного часа.",
        kb: new InlineKeyboard().text("Отмена", `set:cod:${channel.id}`),
      });
      return;
    }
  }
}

async function handleWelcomeTemplateInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw) return;

  const channel = await getOwnedChannel(ctx, env, data.channel_id);
  if (!channel) {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply("Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Начните с /settings.");
    return;
  }

  const checked = validateWelcomeTemplate(raw);
  if (!checked.ok) {
    await ctx.reply(checked.error); // остаёмся в режиме ввода — можно отправить исправленный текст
    return;
  }

  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const updated = await updateChannelWelcomeTemplate(env, channel.id, checked.template);
  const view = await buildLiveModerationView(ctx, updated ?? channel);
  await ctx.reply(`✅ Текст приветствия обновлён.\n\n${view.text}`, { reply_markup: view.kb });
}

async function handleWelcomeDeleteAfterInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw) return;

  const channel = await getOwnedChannel(ctx, env, data.channel_id);
  if (!channel) {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply("Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Начните с /settings.");
    return;
  }

  const checked = validateWelcomeDeleteAfterMinutes(raw);
  if (!checked.ok) {
    await ctx.reply(checked.error); // остаёмся в режиме ввода — можно отправить исправленное значение
    return;
  }

  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const updated = await updateChannelWelcomeDeleteAfter(env, channel.id, checked.seconds);
  const view = await buildLiveModerationView(ctx, updated ?? channel);
  await ctx.reply(`✅ Время удаления приветствия обновлено.\n\n${view.text}`, { reply_markup: view.kb });
}

function describeSpamSkipReason(reason: SpamPhraseSkipReason): string {
  switch (reason) {
    case "too_short":
      return `слишком короткая (нужно от ${SPAM_PHRASE_MIN_LENGTH} символов)`;
    case "too_long":
      return `слишком длинная (не больше ${SPAM_PHRASE_MAX_LENGTH} символов)`;
    case "duplicate":
      return "уже есть в списке";
  }
}

function describeWhitelistSkipReason(skip: { reason: WhitelistSkipReason; error?: string }): string {
  switch (skip.reason) {
    case "invalid":
      return skip.error ?? "не похоже на домен или ссылку";
    case "duplicate":
      return "уже есть в списке";
  }
}

/** Маркированный список, обрезанный до `max` строк, чтобы ответ на
 * добавление пачки фраз не вышел за лимит длины сообщения Telegram. */
function bulletLines(items: string[], max = 10): string[] {
  const lines = items.slice(0, max).map((item) => `• ${item}`);
  if (items.length > max) lines.push(`…и ещё ${items.length - max}`);
  return lines;
}

async function handleSpamPhrasesInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw || raw.trim() === "") return;

  const channel = await getOwnedChannel(ctx, env, data.channel_id);
  if (!channel) {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply("Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Начните с /settings.");
    return;
  }

  const result = addSpamPhrases(resolveSpamPhrases(channel.spam_phrases), raw);
  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const updated =
    result.added.length > 0
      ? ((await updateChannelSpamPhrases(env, channel.id, serializeSpamPhrases(result.phrases))) ?? channel)
      : channel;

  // Отчёт о результате отправляется ОТДЕЛЬНО от полного списка (не
  // склеивается с ним в одно сообщение): при почти заполненном списке из
  // длинных фраз и большой вставленной пачке сумма легко превышает лимит
  // Telegram в 4096 символов на сообщение, и тогда пользователь не получил
  // бы вообще никакого ответа, хотя фразы уже сохранились бы в БД. Здесь
  // каждое сообщение ограничено независимо от размера списка/пачки:
  // bulletLines сама по себе обрезает до 10 строк на секцию.
  const lines: string[] = [];
  if (result.added.length > 0) lines.push(`✅ Добавлено: ${result.added.length}`, ...bulletLines(result.added));
  else lines.push("Ничего не добавлено.");
  if (result.skipped.length > 0) {
    lines.push(
      "",
      "Пропущено:",
      ...bulletLines(
        result.skipped.map((s) => `«${truncateLabel(s.phrase, 40)}» — ${describeSpamSkipReason(s.reason)}`),
      ),
    );
  }
  await ctx.reply(lines.join("\n"));

  const view = buildSpamPhraseListView(updated, 0);
  await ctx.reply(view.text, { reply_markup: view.kb });
}

async function handleLeaveTemplateInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw) return;

  const channel = await getOwnedChannel(ctx, env, data.channel_id);
  if (!channel) {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply("Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Начните с /settings.");
    return;
  }

  const checked = validateLeaveTemplate(raw);
  if (!checked.ok) {
    await ctx.reply(checked.error); // остаёмся в режиме ввода — можно отправить исправленный текст
    return;
  }

  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const updated = await updateChannelLeaveTemplate(env, channel.id, checked.template);
  const view = await buildLiveModerationView(ctx, updated ?? channel);
  await ctx.reply(`✅ Текст уведомления о выходе обновлён.\n\n${view.text}`, { reply_markup: view.kb });
}

async function handleAntilinkWhitelistInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw || raw.trim() === "") return;

  const channel = await getOwnedChannel(ctx, env, data.channel_id);
  if (!channel) {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply("Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Начните с /settings.");
    return;
  }

  const result = addWhitelistEntries(resolveAntilinkWhitelist(channel.antilink_whitelist), raw);
  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const updated =
    result.added.length > 0
      ? ((await updateChannelAntilinkWhitelist(env, channel.id, serializeAntilinkWhitelist(result.whitelist))) ?? channel)
      : channel;

  // Та же причина разделения отчёта и полного списка на два отдельных
  // сообщения, что и в handleSpamPhrasesInput выше — см. её комментарий.
  const lines: string[] = [];
  if (result.added.length > 0) lines.push(`✅ Добавлено доменов: ${result.added.length}`, ...bulletLines(result.added));
  else lines.push("Ничего не добавлено.");
  if (result.skipped.length > 0) {
    lines.push(
      "",
      "Пропущено:",
      ...bulletLines(result.skipped.map((s) => `«${truncateLabel(s.input, 40)}» — ${describeWhitelistSkipReason(s)}`)),
    );
  }
  await ctx.reply(lines.join("\n"));

  const view = buildAntilinkWhitelistView(updated, 0);
  await ctx.reply(view.text, { reply_markup: view.kb });
}

async function handleUrlBlacklistInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw || raw.trim() === "") return;

  const channel = await getOwnedChannel(ctx, env, data.channel_id);
  if (!channel) {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply("Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Начните с /settings.");
    return;
  }

  const result = addBlacklistEntries(resolveUrlBlacklist(channel.url_blacklist), raw);
  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const updated =
    result.added.length > 0
      ? ((await updateChannelUrlBlacklist(env, channel.id, serializeUrlBlacklist(result.blacklist))) ?? channel)
      : channel;

  // Та же причина разделения отчёта и полного списка на два отдельных
  // сообщения, что и в handleAntilinkWhitelistInput выше — см. её
  // комментарий. describeWhitelistSkipReason переиспользуется напрямую:
  // причины отказа (invalid/duplicate) те же самые по смыслу, что и у
  // белого списка, своей отдельной функции-описания они не требуют.
  const lines: string[] = [];
  if (result.added.length > 0) lines.push(`✅ Добавлено ссылок: ${result.added.length}`, ...bulletLines(result.added));
  else lines.push("Ничего не добавлено.");
  if (result.skipped.length > 0) {
    lines.push(
      "",
      "Пропущено:",
      ...bulletLines(result.skipped.map((s) => `«${truncateLabel(s.input, 40)}» — ${describeWhitelistSkipReason(s)}`)),
    );
  }
  await ctx.reply(lines.join("\n"));

  const view = buildUrlBlacklistView(updated, 0);
  await ctx.reply(view.text, { reply_markup: view.kb });
}

async function handleCodCookieInput(ctx: BotContext, env: Env, data: { return_to_channel_id: number }): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw) return;

  // Проверка владения ровно тем каналом, откуда начался этот ввод -- сама
  // activision_session общая для всего бота (не принадлежит конкретному
  // каналу), но доступ к самому ВВОДУ её значения должен быть ограничен
  // владельцем какого-то зарегистрированного канала, а не кем угодно, кто
  // напишет боту в личку, оказавшись в этом состоянии сессии.
  const channel = await getOwnedChannel(ctx, env, data.return_to_channel_id);
  if (!channel) {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply("Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Начните с /settings.");
    return;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    await ctx.reply("Cookie не должна быть пустой. Пришлите значение ACT_SSO_COOKIE ещё раз, или нажмите «Отмена».");
    return; // остаёмся в режиме ввода
  }

  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  await upsertActivisionSession(env, { cookieValue: trimmed });
  const authorized = await listCodAuthorizationsByChannel(env, channel.id);
  const view = buildCodSettingsView(channel, true, authorized.length);
  await ctx.reply(`✅ Activision-cookie сохранена.\n\n${view.text}`, { reply_markup: view.kb });
}

async function handleCodTitleCodeInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw) return;

  const channel = await getOwnedChannel(ctx, env, data.channel_id);
  if (!channel) {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply("Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Начните с /settings.");
    return;
  }

  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 40) {
    await ctx.reply("Код игры не должен быть пустым и не длиннее 40 символов. Попробуйте ещё раз, или нажмите «Отмена».");
    return; // остаёмся в режиме ввода
  }

  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const updated = await updateChannelCodTitleCode(env, channel.id, trimmed);
  const [session, authorized] = await Promise.all([
    getActivisionSession(env),
    listCodAuthorizationsByChannel(env, (updated ?? channel).id),
  ]);
  const view = buildCodSettingsView(updated ?? channel, Boolean(session?.cookie_value?.trim()), authorized.length);
  await ctx.reply(`✅ Код игры обновлён.\n\n${view.text}`, { reply_markup: view.kb });
}

async function handleCodSummaryHourInput(ctx: BotContext, env: Env, data: { channel_id: number }): Promise<void> {
  const raw = ctx.message?.text;
  if (!raw) return;

  const channel = await getOwnedChannel(ctx, env, data.channel_id);
  if (!channel) {
    await setSession(env, ctx.dbUser.id, IDLE_SESSION);
    await ctx.reply("Этот чат не найден в ваших настройках (возможно, бота уже убрали из группы). Начните с /settings.");
    return;
  }

  const trimmed = raw.trim();
  const hour = Number(trimmed);
  if (!/^\d{1,2}$/.test(trimmed) || !Number.isInteger(hour) || hour < 0 || hour > 23) {
    await ctx.reply("Нужно целое число от 0 до 23 (час по московскому времени). Попробуйте ещё раз, или нажмите «Отмена».");
    return; // остаёмся в режиме ввода
  }

  await setSession(env, ctx.dbUser.id, IDLE_SESSION);
  const updated = await updateChannelCodSummaryHour(env, channel.id, hour);
  const [session, authorized] = await Promise.all([
    getActivisionSession(env),
    listCodAuthorizationsByChannel(env, (updated ?? channel).id),
  ]);
  const view = buildCodSettingsView(updated ?? channel, Boolean(session?.cookie_value?.trim()), authorized.length);
  await ctx.reply(`✅ Время отправки обновлено: ${hour}:00 МСК.\n\n${view.text}`, { reply_markup: view.kb });
}
