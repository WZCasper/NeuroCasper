import { webhookCallback } from "grammy";
import { createBot } from "./bot.js";
import { handleKickOAuthCallback, handleKickWebhook } from "./handlers/kick.js";
import {
  handleCreateTrigger,
  handleDeleteTrigger,
  handleListTriggers,
  handleTriggersWebAppPage,
  handleUpdateTrigger,
} from "./handlers/triggers-api.js";
import { runScheduledCheck } from "./scheduled.js";
import { runDailyCodSummary } from "./scheduled-cod-summary.js";
import type { Env } from "./types.js";

// Код cron-расписания, вызывающего ежедневную сводку CoD -- должен
// совпадать с его записью в wrangler.toml's crons слово в слово;
// ScheduledEvent.cron несёт именно ТУ строку, что сработала, так что
// этим и различаются два настроенных триггера ниже. Было одно
// срабатывание в день (08:00 UTC, общее сразу для всех каналов); теперь
// каждый час -- у каждого канала СВОЁ время по московскому, см.
// src/scheduled-cod-summary.ts's собственный header-комментарий и
// migrations/015_add_cod_summary_schedule.sql.
const DAILY_COD_SUMMARY_CRON = "0 * * * *";

// /api/triggers/123 -- вынимает числовой id из пути, не весь путь целиком
// проверяется строгим равенством (как остальные маршруты ниже), потому
// что id переменный. null, если путь не в этой форме (например,
// "/api/triggers" без id, который обрабатывается отдельными ветками выше).
function matchTriggerIdPath(pathname: string): number | null {
  const match = /^\/api\/triggers\/(\d+)$/.exec(pathname);
  if (!match || !match[1]) return null;
  return Number(match[1]);
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("NeuroINFO is running.", { status: 200 });
    }

    if (request.method === "POST" && url.pathname === "/webhook/telegram") {
      try {
        const bot = createBot(env);
        const handleUpdate = webhookCallback(bot, "cloudflare-mod", { secretToken: env.WEBHOOK_SECRET });
        return await handleUpdate(request);
      } catch (err) {
        console.error("Telegram webhook error:", err instanceof Error ? err.stack ?? err.message : err);
        return new Response("OK", { status: 200 });
      }
    }

    if (request.method === "GET" && url.pathname === "/kick/oauth/callback") {
      return handleKickOAuthCallback(request, env);
    }

    if (request.method === "POST" && url.pathname === "/kick/webhook") {
      return handleKickWebhook(request, env);
    }

    if (request.method === "GET" && url.pathname === "/webapp/triggers") {
      return handleTriggersWebAppPage();
    }

    if (request.method === "GET" && url.pathname === "/api/triggers") {
      return handleListTriggers(request, env);
    }

    if (request.method === "POST" && url.pathname === "/api/triggers") {
      return handleCreateTrigger(request, env);
    }

    const triggerId = matchTriggerIdPath(url.pathname);
    if (triggerId !== null && request.method === "PATCH") {
      return handleUpdateTrigger(request, env, triggerId);
    }
    if (triggerId !== null && request.method === "DELETE") {
      return handleDeleteTrigger(request, env, triggerId);
    }

    return new Response("Not found", { status: 404 });
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    if (event.cron === DAILY_COD_SUMMARY_CRON) {
      ctx.waitUntil(runDailyCodSummary(env));
      return;
    }
    // Любой другой cron (сегодня — только "*/5 * * * *") — обычная
    // проверка новых стримов, как и раньше.
    ctx.waitUntil(runScheduledCheck(env));
  },
};
