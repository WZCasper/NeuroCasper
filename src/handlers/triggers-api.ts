// HTTP-уровень (не Telegram Bot API) для словесных триггеров: сама
// страница Mini App (GET /webapp/triggers) и CRUD поверх неё
// (/api/triggers...), вызываемые JS внутри этой же страницы. Регистрация
// путей -- в src/index.ts, по тому же принципу, что и src/handlers/kick.ts
// для OAuth-колбэка/вебхука Kick.
//
// Авторизация ЗДЕСЬ -- НЕ через ctx.dbUser (это механизм бота, завязанный
// на Telegram-сессию внутри самого Telegram), а через подписанную Telegram
// initData, которую Mini App сама прикладывает к каждому запросу (см.
// validateTelegramInitData в src/lib/telegram-webapp-auth.ts). Модель
// доступа -- та же, что и у остальных настроек канала в
// src/handlers/telegram.ts (см. getOwnedChannel там же): управлять
// триггерами канала может только тот, кто его зарегистрировал
// (channels.owner_user_id), а не любой текущий админ группы в Telegram --
// для единообразия с тем, как уже работает /settings.

import {
  createTrigger,
  deleteTrigger,
  getChannelById,
  getTriggerById,
  getUserByTelegramId,
  listTriggersByChannel,
  updateTrigger,
} from "../db.js";
import { isValidMatchMode, validateResponseText, validateTriggerText } from "../lib/triggers.js";
import { extractInitDataFromAuthHeader, validateTelegramInitData } from "../lib/telegram-webapp-auth.js";
import type { ChannelRow, Env } from "../types.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

/** Подтверждает, что запрос подписан Telegram-ом И что подписавший его
 * пользователь -- владелец канала channelId (см. комментарий файла выше).
 * Возвращает канал при успехе, иначе готовый Response с нужным статусом
 * (401 -- initData отсутствует/не прошла проверку/пользователь боту не
 * знаком, 403 -- initData подлинная, но этот Telegram-пользователь не
 * владеет данным каналом, 404 -- такого канала нет вовсе), чтобы вызывающий
 * код просто делал `const result = await authorize(...); if (result instanceof Response) return result;`. */
async function authorizeChannelOwner(request: Request, env: Env, channelId: number): Promise<ChannelRow | Response> {
  const initData = extractInitDataFromAuthHeader(request.headers.get("authorization"));
  if (!initData) return jsonResponse({ error: "missing_init_data" }, 401);

  const validated = await validateTelegramInitData(initData, env.BOT_TOKEN);
  if (!validated) return jsonResponse({ error: "invalid_init_data" }, 401);

  const dbUser = await getUserByTelegramId(env, validated.user.id);
  if (!dbUser) return jsonResponse({ error: "unknown_user" }, 401);

  const channel = await getChannelById(env, channelId);
  if (!channel) return jsonResponse({ error: "channel_not_found" }, 404);
  if (channel.owner_user_id !== dbUser.id) return jsonResponse({ error: "not_owner" }, 403);

  return channel;
}

function parseChannelIdParam(url: URL): number | null {
  const raw = url.searchParams.get("channel_id");
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function handleListTriggers(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const channelId = parseChannelIdParam(url);
  if (channelId === null) return jsonResponse({ error: "missing_channel_id" }, 400);

  const authResult = await authorizeChannelOwner(request, env, channelId);
  if (authResult instanceof Response) return authResult;

  const triggers = await listTriggersByChannel(env, channelId);
  return jsonResponse({ channel: { id: authResult.id, title: authResult.title }, triggers });
}

interface TriggerPayload {
  channel_id?: unknown;
  trigger_text?: unknown;
  match_mode?: unknown;
  response_text?: unknown;
}

export async function handleCreateTrigger(request: Request, env: Env): Promise<Response> {
  let payload: TriggerPayload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const channelId = typeof payload.channel_id === "number" ? payload.channel_id : Number(payload.channel_id);
  if (!Number.isInteger(channelId) || channelId <= 0) return jsonResponse({ error: "missing_channel_id" }, 400);

  const authResult = await authorizeChannelOwner(request, env, channelId);
  if (authResult instanceof Response) return authResult;

  const triggerText = typeof payload.trigger_text === "string" ? payload.trigger_text.trim() : "";
  const responseText = typeof payload.response_text === "string" ? payload.response_text.trim() : "";
  const matchMode = typeof payload.match_mode === "string" ? payload.match_mode : "";

  if (!validateTriggerText(triggerText)) return jsonResponse({ error: "invalid_trigger_text" }, 400);
  if (!validateResponseText(responseText)) return jsonResponse({ error: "invalid_response_text" }, 400);
  if (!isValidMatchMode(matchMode)) return jsonResponse({ error: "invalid_match_mode" }, 400);

  const trigger = await createTrigger(env, channelId, triggerText, matchMode, responseText);
  return jsonResponse({ trigger }, 201);
}

export async function handleUpdateTrigger(request: Request, env: Env, triggerId: number): Promise<Response> {
  const existing = await getTriggerById(env, triggerId);
  if (!existing) return jsonResponse({ error: "trigger_not_found" }, 404);

  const authResult = await authorizeChannelOwner(request, env, existing.channel_id);
  if (authResult instanceof Response) return authResult;

  let payload: TriggerPayload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const patch: { trigger_text?: string; match_mode?: "exact" | "contains"; response_text?: string } = {};

  if (payload.trigger_text !== undefined) {
    const triggerText = typeof payload.trigger_text === "string" ? payload.trigger_text.trim() : "";
    if (!validateTriggerText(triggerText)) return jsonResponse({ error: "invalid_trigger_text" }, 400);
    patch.trigger_text = triggerText;
  }
  if (payload.response_text !== undefined) {
    const responseText = typeof payload.response_text === "string" ? payload.response_text.trim() : "";
    if (!validateResponseText(responseText)) return jsonResponse({ error: "invalid_response_text" }, 400);
    patch.response_text = responseText;
  }
  if (payload.match_mode !== undefined) {
    const matchMode = typeof payload.match_mode === "string" ? payload.match_mode : "";
    if (!isValidMatchMode(matchMode)) return jsonResponse({ error: "invalid_match_mode" }, 400);
    patch.match_mode = matchMode;
  }

  const updated = await updateTrigger(env, triggerId, patch);
  return jsonResponse({ trigger: updated });
}

export async function handleDeleteTrigger(request: Request, env: Env, triggerId: number): Promise<Response> {
  const existing = await getTriggerById(env, triggerId);
  if (!existing) return jsonResponse({ error: "trigger_not_found" }, 404);

  const authResult = await authorizeChannelOwner(request, env, existing.channel_id);
  if (authResult instanceof Response) return authResult;

  await deleteTrigger(env, triggerId);
  return jsonResponse({ ok: true });
}

/** Сама страница Mini App -- один самодостаточный HTML-файл (инлайн
 * CSS/JS), как и всё остальное, что этот Worker отдаёт по HTTP напрямую
 * (см. src/lib/preview-image.ts для другого примера генерируемого ответа
 * без отдельного шаблонизатора). Цвета -- через переменные темы Telegram
 * (--tg-theme-*, которые сам telegram-web-app.js выставляет на
 * document.documentElement при загрузке), чтобы страница выглядела
 * нативно и в светной, и в тёмной теме Telegram, без собственной логики
 * светлая/тёмная. Текст триггера/ответа при отрисовке списка вставляется
 * через textContent, а не innerHTML — значения пришли от владельца канала
 * через собственный ввод, но exact-то, что он сам туда напишет, может
 * случайно содержать "<"/"&" и т.п.; textContent не даёт этому
 * интерпретироваться как разметка ни при каких обстоятельствах. */
export function handleTriggersWebAppPage(): Response {
  const html = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Триггеры</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
  :root {
    color-scheme: light dark;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    padding-top: calc(16px + env(safe-area-inset-top, 0px));
    padding-bottom: calc(24px + env(safe-area-inset-bottom, 0px));
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--tg-theme-bg-color, #ffffff);
    color: var(--tg-theme-text-color, #222222);
  }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .subtitle { color: var(--tg-theme-hint-color, #999999); font-size: 13px; margin-bottom: 16px; }
  .card {
    background: var(--tg-theme-secondary-bg-color, #f3f3f3);
    border-radius: 12px;
    padding: 12px 14px;
    margin-bottom: 10px;
  }
  .card .trig { font-weight: 600; word-break: break-word; }
  .card .mode {
    display: inline-block;
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--tg-theme-button-color, #3390ec);
    color: var(--tg-theme-button-text-color, #ffffff);
    margin-left: 6px;
    vertical-align: middle;
  }
  .card .resp { margin-top: 6px; color: var(--tg-theme-hint-color, #999999); font-size: 14px; white-space: pre-wrap; word-break: break-word; }
  .card .row { margin-top: 10px; display: flex; gap: 8px; }
  button {
    font: inherit;
    border: none;
    border-radius: 10px;
    padding: 9px 14px;
    cursor: pointer;
  }
  .btn-primary { background: var(--tg-theme-button-color, #3390ec); color: var(--tg-theme-button-text-color, #ffffff); width: 100%; }
  .btn-secondary { background: transparent; color: var(--tg-theme-link-color, #3390ec); padding: 9px 4px; }
  .btn-danger { background: transparent; color: #e53935; padding: 9px 4px; }
  #empty { color: var(--tg-theme-hint-color, #999999); text-align: center; padding: 24px 0; }
  #addBtn { margin-top: 4px; margin-bottom: 20px; }
  #error { color: #e53935; text-align: center; padding: 16px 0; }
  .overlay {
    position: fixed; inset: 0; background: rgba(0,0,0,0.4);
    display: flex; align-items: flex-end; justify-content: center;
    z-index: 10;
  }
  .sheet {
    background: var(--tg-theme-bg-color, #ffffff);
    width: 100%; max-width: 480px;
    border-radius: 16px 16px 0 0;
    padding: 18px 16px calc(18px + env(safe-area-inset-bottom, 0px));
  }
  .sheet h2 { font-size: 16px; margin: 0 0 14px; }
  label { display: block; font-size: 13px; color: var(--tg-theme-hint-color, #999999); margin: 12px 0 4px; }
  input[type="text"], textarea {
    width: 100%;
    font: inherit;
    padding: 10px;
    border-radius: 10px;
    border: 1px solid var(--tg-theme-hint-color, #cccccc);
    background: var(--tg-theme-bg-color, #ffffff);
    color: var(--tg-theme-text-color, #222222);
  }
  textarea { min-height: 70px; resize: vertical; }
  .mode-row { display: flex; gap: 16px; margin-top: 10px; }
  .mode-option { display: flex; align-items: center; gap: 6px; font-size: 14px; }
  .sheet .row { display: flex; gap: 10px; margin-top: 16px; }
  .sheet .row button { flex: 1; }
  .hint { font-size: 12px; color: var(--tg-theme-hint-color, #999999); margin-top: 4px; }
</style>
</head>
<body>
  <h1>🔤 Триггеры</h1>
  <div class="subtitle" id="subtitle">Загрузка…</div>
  <div id="list"></div>
  <div id="empty" style="display:none">Пока нет ни одного триггера.</div>
  <div id="error" style="display:none"></div>
  <button id="addBtn" class="btn-primary" style="display:none">+ Добавить триггер</button>

  <script>
    const tg = window.Telegram?.WebApp;
    tg?.ready();
    tg?.expand();

    const qs = new URLSearchParams(location.search);
    const channelId = qs.get("channel_id");
    const channelTitle = qs.get("channel_title") || "";
    const initData = tg?.initData || "";

    const listEl = document.getElementById("list");
    const emptyEl = document.getElementById("empty");
    const errorEl = document.getElementById("error");
    const addBtn = document.getElementById("addBtn");
    const subtitleEl = document.getElementById("subtitle");

    function authHeaders() {
      return { "Authorization": "tma " + initData, "Content-Type": "application/json" };
    }

    function showError(message) {
      errorEl.textContent = message;
      errorEl.style.display = "block";
    }

    async function api(path, options) {
      const res = await fetch(path, Object.assign({ headers: authHeaders() }, options || {}));
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || ("HTTP " + res.status));
      }
      return res.json();
    }

    function renderList(triggers) {
      listEl.innerHTML = "";
      emptyEl.style.display = triggers.length === 0 ? "block" : "none";
      for (const t of triggers) {
        const card = document.createElement("div");
        card.className = "card";

        const trig = document.createElement("div");
        const trigText = document.createElement("span");
        trigText.className = "trig";
        trigText.textContent = t.trigger_text;
        const modeBadge = document.createElement("span");
        modeBadge.className = "mode";
        modeBadge.textContent = t.match_mode === "exact" ? "точное совпадение" : "содержит слово";
        trig.appendChild(trigText);
        trig.appendChild(modeBadge);

        const resp = document.createElement("div");
        resp.className = "resp";
        resp.textContent = t.response_text;

        const row = document.createElement("div");
        row.className = "row";
        const editBtn = document.createElement("button");
        editBtn.className = "btn-secondary";
        editBtn.textContent = "✏️ Изменить";
        editBtn.onclick = () => openSheet(t);
        const delBtn = document.createElement("button");
        delBtn.className = "btn-danger";
        delBtn.textContent = "🗑 Удалить";
        delBtn.onclick = () => confirmDelete(t);
        row.appendChild(editBtn);
        row.appendChild(delBtn);

        card.appendChild(trig);
        card.appendChild(resp);
        card.appendChild(row);
        listEl.appendChild(card);
      }
    }

    function confirmDelete(trigger) {
      const doDelete = async () => {
        try {
          await api("/api/triggers/" + trigger.id, { method: "DELETE" });
          await load();
        } catch (e) {
          showError("Не удалось удалить: " + e.message);
        }
      };
      if (tg?.showConfirm) {
        tg.showConfirm("Удалить триггер «" + trigger.trigger_text + "»?", (ok) => { if (ok) doDelete(); });
      } else if (confirm("Удалить триггер «" + trigger.trigger_text + "»?")) {
        doDelete();
      }
    }

    function openSheet(trigger) {
      const overlay = document.createElement("div");
      overlay.className = "overlay";
      overlay.innerHTML =
        '<div class="sheet">' +
          '<h2>' + (trigger ? "Изменить триггер" : "Новый триггер") + '</h2>' +
          '<label>Слово или фраза</label>' +
          '<input type="text" id="f_trigger" maxlength="200">' +
          '<div class="mode-row">' +
            '<label class="mode-option"><input type="checkbox" id="f_mode_exact"> Точное совпадение</label>' +
            '<label class="mode-option"><input type="checkbox" id="f_mode_contains"> Содержит слово</label>' +
          '</div>' +
          '<div class="hint">Точное совпадение — всё сообщение должно равняться этому тексту. Содержит слово — срабатывает, если это слово/фраза встречается где-то в сообщении.</div>' +
          '<label>Ответ бота</label>' +
          '<textarea id="f_response" maxlength="2000"></textarea>' +
          '<div class="row">' +
            '<button class="btn-secondary" id="f_cancel">Отмена</button>' +
            '<button class="btn-primary" id="f_save">Сохранить</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(overlay);

      const fTrigger = overlay.querySelector("#f_trigger");
      const fResponse = overlay.querySelector("#f_response");
      const fExact = overlay.querySelector("#f_mode_exact");
      const fContains = overlay.querySelector("#f_mode_contains");

      fTrigger.value = trigger ? trigger.trigger_text : "";
      fResponse.value = trigger ? trigger.response_text : "";
      const mode = trigger ? trigger.match_mode : "contains";
      fExact.checked = mode === "exact";
      fContains.checked = mode === "contains";

      // Два чекбокса ведут себя как одна группа "выбери один" -- именно
      // так, как просил владелец бота ("галочки"), а не стандартный
      // <input type="radio">, но с тем же результатом: включение одного
      // всегда выключает другой.
      fExact.onchange = () => { if (fExact.checked) fContains.checked = false; else fContains.checked = true; };
      fContains.onchange = () => { if (fContains.checked) fExact.checked = false; else fExact.checked = true; };

      overlay.querySelector("#f_cancel").onclick = () => overlay.remove();
      overlay.querySelector("#f_save").onclick = async () => {
        const triggerText = fTrigger.value.trim();
        const responseText = fResponse.value.trim();
        const matchMode = fExact.checked ? "exact" : "contains";
        if (!triggerText || !responseText) {
          tg?.showAlert ? tg.showAlert("Заполните оба поля.") : alert("Заполните оба поля.");
          return;
        }
        try {
          if (trigger) {
            await api("/api/triggers/" + trigger.id, {
              method: "PATCH",
              body: JSON.stringify({ trigger_text: triggerText, match_mode: matchMode, response_text: responseText }),
            });
          } else {
            await api("/api/triggers", {
              method: "POST",
              body: JSON.stringify({ channel_id: Number(channelId), trigger_text: triggerText, match_mode: matchMode, response_text: responseText }),
            });
          }
          overlay.remove();
          await load();
        } catch (e) {
          tg?.showAlert ? tg.showAlert("Не удалось сохранить: " + e.message) : alert("Не удалось сохранить: " + e.message);
        }
      };
    }

    async function load() {
      try {
        const data = await api("/api/triggers?channel_id=" + encodeURIComponent(channelId));
        subtitleEl.textContent = channelTitle || data.channel?.title || "";
        renderList(data.triggers);
        addBtn.style.display = "block";
      } catch (e) {
        showError("Не удалось загрузить триггеры: " + e.message);
      }
    }

    addBtn.onclick = () => openSheet(null);

    if (!channelId || !initData) {
      showError("Откройте этот экран кнопкой из /settings бота, не напрямую.");
    } else {
      load();
    }
  </script>
</body>
</html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}
