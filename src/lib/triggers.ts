// Чистая логика сопоставления сообщения со словесными триггерами (см.
// triggers в schema.sql). Сама отправка ответа, загрузка списка триггеров
// из БД и Mini App для их редактирования -- в src/handlers/telegram.ts
// (проверка на каждое сообщение группы) и src/handlers/triggers-api.ts
// (CRUD через Mini App) соответственно; этот файл не трогает ни сеть, ни
// базу данных, только строки -- тестируется без моков.

import type { TriggerMatchMode, TriggerRow } from "../types.js";

export const TRIGGER_TEXT_MAX_LENGTH = 200;
export const RESPONSE_TEXT_MAX_LENGTH = 2000; // тот же потолок, что TELEGRAM_CAPTION_LIMIT в других местах файла не даёт -- обычное sendMessage ограничено 4096, 2000 оставляет разумный запас

/** Trim + приведение к нижнему регистру -- единая точка нормализации для
 * ОБОИХ режимов (exact и contains), чтобы сравнение не зависело от
 * регистра ("Привет" из триггера совпадает с "привет" и "ПРИВЕТ" в
 * сообщении). toLowerCase() в JS корректно работает с кириллицей без
 * каких-либо настроек локали. */
function normalizeForMatch(text: string): string {
  return text.trim().toLowerCase();
}

/** Буква/цифра/подчёркивание по Unicode-категории, а НЕ стандартный класс
 * \w в регулярных выражениях -- \w (и, соответственно, граница \b) в
 * JavaScript распознаёт только ASCII [A-Za-z0-9_], кириллица туда не
 * входит. Без этой отдельной проверки "contains" либо не находил бы
 * кириллические слова как отдельные (считая букву до/после "словом" и
 * рядом стоящий пробел — тоже "не словом", то есть НЕ границей), либо
 * пришлось бы ограничивать триггеры латиницей, что для русскоязычного
 * сообщества бота не вариант. \p{L}/\p{N} с флагом u -- корректная
 * Unicode-категория "буква"/"цифра", покрывает кириллицу, эмодзи-теги в
 * духе Activision ID ("亗 Casper#7378333") и любой другой алфавит разом. */
function isWordChar(char: string): boolean {
  return /[\p{L}\p{N}_]/u.test(char);
}

/** "contains" от буквальной подстроки: trigger должен встретиться в
 * message как ОТДЕЛЬНОЕ слово/фраза, а не как часть другого слова --
 * иначе триггер "при" ложно сработал бы внутри "привет",
 * "привет" -- внутри "приветствие", и т.д. Посимвольно через Array.from
 * (кодовые точки, а не code units), как truncateLabel в
 * src/handlers/telegram.ts -- эмодзи/суррогатные пары на границе не
 * ломают сравнение. Не regex целиком (включая саму constructed-из-
 * пользовательского-текста часть) -- user-provided trigger_text мог бы
 * содержать спецсимволы регулярных выражений (., *, (, и т.д.), которые
 * пришлось бы экранировать, и экранирование — лишний источник ошибок по
 * сравнению с прямым посимвольным поиском, который здесь и так достаточно
 * быстр для длины обычного чат-сообщения. */
export function messageContainsTriggerWord(message: string, trigger: string): boolean {
  const haystack = Array.from(normalizeForMatch(message));
  const needle = Array.from(normalizeForMatch(trigger));
  if (needle.length === 0) return false;

  for (let start = 0; start <= haystack.length - needle.length; start++) {
    let matched = true;
    for (let i = 0; i < needle.length; i++) {
      if (haystack[start + i] !== needle[i]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    const before = start > 0 ? haystack[start - 1] : undefined;
    const after = start + needle.length < haystack.length ? haystack[start + needle.length] : undefined;
    const beforeIsBoundary = before === undefined || !isWordChar(before);
    const afterIsBoundary = after === undefined || !isWordChar(after);
    if (beforeIsBoundary && afterIsBoundary) return true;
    // иначе это вхождение -- часть более длинного слова; ищем дальше, а
    // не возвращаем false сразу -- то же самое trigger_text может ещё раз
    // встретиться дальше в сообщении уже как отдельное слово
  }
  return false;
}

/** Одно сообщение против ОДНОГО триггера, по режиму. */
export function messageMatchesTrigger(message: string, trigger: Pick<TriggerRow, "trigger_text" | "match_mode">): boolean {
  if (trigger.match_mode === "exact") {
    return normalizeForMatch(message) === normalizeForMatch(trigger.trigger_text);
  }
  return messageContainsTriggerWord(message, trigger.trigger_text);
}

/** Первый триггер этого чата (в порядке, в котором их вернула
 * listTriggersByChannel -- по дате создания), который совпал с
 * сообщением, или null. "Первый, а не все" -- намеренно: если завести
 * два триггера, оба совпадающие с одним и тем же сообщением, ответ один
 * раз, а не пачкой подряд. */
export function findMatchingTrigger(message: string, triggers: readonly TriggerRow[]): TriggerRow | null {
  for (const trigger of triggers) {
    if (messageMatchesTrigger(message, trigger)) return trigger;
  }
  return null;
}

/** Проверка перед сохранением (и в Mini App API, и было бы уместно
 * продублировать во фронтенде для мгновенной обратной связи, но
 * источник истины -- здесь): не пустой и не длиннее разумного предела,
 * чтобы не завести триггер, который сам не поместится в sendMessage
 * (response_text) или в заметной части другого сообщения (trigger_text). */
export function validateTriggerText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= TRIGGER_TEXT_MAX_LENGTH;
}

export function validateResponseText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= RESPONSE_TEXT_MAX_LENGTH;
}

export function isValidMatchMode(value: string): value is TriggerMatchMode {
  return value === "exact" || value === "contains";
}
