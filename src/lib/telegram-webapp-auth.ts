// Проверка Telegram Mini App initData -- официально задокументированный
// Telegram алгоритм (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app):
// 1) secret = HMAC_SHA256(key="WebAppData", data=BOT_TOKEN)
// 2) data-check-string = все пары "ключ=значение" ИЗ initData, КРОМЕ hash,
//    отсортированные по ключу, склеенные через "\n"
// 3) ожидаемый hash = hex(HMAC_SHA256(key=secret, data=data-check-string))
// 4) совпадает с присланным hash -- initData подлинная, Telegram сам её
//    подписал, и .user внутри неё -- реальный Telegram-пользователь,
//    открывший Mini App, а не что угодно, что мог прислать браузер сам по
//    себе. Без этой проверки Mini App API (src/handlers/triggers-api.ts)
//    поверил бы ЛЮБОМУ числу, присланному как telegram id, и отдавал/менял
//    бы чужие триггеры.
//
// crypto.subtle (Web Crypto API) -- доступен в Cloudflare Workers нативно,
// без каких-либо дополнительных зависимостей.

export interface TelegramWebAppUser {
  id: number;
  username?: string;
  first_name?: string;
}

export interface ValidatedTelegramInitData {
  user: TelegramWebAppUser;
  authDateUnixSeconds: number;
}

// initData выдаётся заново при каждом открытии Mini App -- сутки с большим
// запасом на случай, если человек не закрывал открытое окно Telegram долго,
// но всё же не "навсегда", если initData каким-то образом утечёт (ссылка
// попала в чужие руки, лог и т.п.).
const MAX_INIT_DATA_AGE_SECONDS = 24 * 60 * 60;
// Небольшой допуск в прошлое НЕ нужен (auth_date не может быть "из
// будущего" у подлинных данных), но небольшое расхождение часов между
// серверами -- обычное дело, поэтому допускаем до минуты вперёд, а не
// отклоняем вообще любое положительное расхождение.
const CLOCK_SKEW_TOLERANCE_SECONDS = 60;

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(keyBytes), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return new Uint8Array(signature);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Сравнение без ранних выходов по первому несовпавшему байту -- не
 * критично в рамках Worker-а за сетевой задержкой (замерить такую разницу
 * удалённо практически невозможно), но раз сравнение всё равно короткое и
 * нечастое, разумная лишняя осторожность ничего не стоит. */
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Возвращает подтверждённые user/auth_date из initData, или null, если
 * initData отсутствует, подписана неверно, слишком стара, или не содержит
 * ожидаемых полей. Ничего не бросает -- вызывающий код (triggers-api.ts)
 * всегда получает либо однозначный успех, либо null, который превращается
 * в HTTP 401. */
export async function validateTelegramInitData(initData: string, botToken: string): Promise<ValidatedTelegramInitData | null> {
  if (!initData) return null;

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(initData);
  } catch {
    return null;
  }

  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");

  const dataCheckString = Array.from(params.entries())
    .sort(([keyA], [keyB]) => (keyA < keyB ? -1 : keyA > keyB ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = await hmacSha256(new TextEncoder().encode("WebAppData"), botToken);
  const computedHash = toHex(await hmacSha256(secretKey, dataCheckString));
  if (!timingSafeEqualHex(computedHash, hash.toLowerCase())) return null;

  const authDateRaw = params.get("auth_date");
  const authDateUnixSeconds = authDateRaw ? Number(authDateRaw) : NaN;
  if (!Number.isFinite(authDateUnixSeconds)) return null;
  const ageSeconds = Date.now() / 1000 - authDateUnixSeconds;
  if (ageSeconds > MAX_INIT_DATA_AGE_SECONDS || ageSeconds < -CLOCK_SKEW_TOLERANCE_SECONDS) return null;

  const userRaw = params.get("user");
  if (!userRaw) return null;
  let user: TelegramWebAppUser;
  try {
    const parsed = JSON.parse(userRaw) as Record<string, unknown>;
    if (typeof parsed.id !== "number") return null;
    user = {
      id: parsed.id,
      username: typeof parsed.username === "string" ? parsed.username : undefined,
      first_name: typeof parsed.first_name === "string" ? parsed.first_name : undefined,
    };
  } catch {
    return null;
  }

  return { user, authDateUnixSeconds };
}

/** Достаёт initData из заголовка Authorization в формате, который сам
 * Telegram сейчас рекомендует для Mini App запросов к своему backend --
 * "Authorization: tma <initData>" (см. секцию "Validating data" в
 * документации Telegram, ссылка в комментарии файла выше). Возвращает
 * null, если заголовка нет или он не в этом формате -- без паники/лишних
 * исключений на отсутствующий заголовок. */
export function extractInitDataFromAuthHeader(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const match = /^tma\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1] ?? null : null;
}
