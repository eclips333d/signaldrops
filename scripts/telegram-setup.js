"use strict";

/**
 * Настраивает Telegram-бот как Mini App:
 *  - ставит кнопку меню «SignalDrops» с URL приложения;
 *  - заполняет описание и команды бота.
 *
 * Запуск:
 *   node scripts/telegram-setup.js <BOT_TOKEN> <https://your-app.onrender.com>
 *
 * Токен нигде не сохраняется — используется только для запросов к Bot API.
 */

const token = process.env.BOT_TOKEN || process.argv[2];
const rawUrl = process.env.WEBAPP_URL || process.argv[3];

if (!token || !rawUrl) {
  console.error(
    [
      "Не хватает параметров.",
      "",
      "Использование:",
      "  node scripts/telegram-setup.js <BOT_TOKEN> <https://your-app.example.com>",
      "",
      "Токен можно получить у @BotFather (/newbot или /mybots → API Token).",
      "URL должен быть публичным и работать по HTTPS.",
    ].join("\n")
  );
  process.exit(1);
}

let appUrl;
try {
  appUrl = new URL(rawUrl);
} catch {
  console.error("Некорректный URL приложения.");
  process.exit(1);
}

if (appUrl.protocol !== "https:") {
  console.error("Telegram Mini App требует HTTPS. Укажи https://… URL.");
  process.exit(1);
}

const apiBase = `https://api.telegram.org/bot${token}`;

async function call(method, payload) {
  const response = await fetch(`${apiBase}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    /* ignore */
  }
  if (!response.ok || !body || body.ok !== true) {
    const description = body && body.description ? body.description : `HTTP ${response.status}`;
    throw new Error(`${method}: ${description}`);
  }
  return body.result;
}

async function main() {
  await call("setChatMenuButton", {
    menu_button: {
      type: "web_app",
      text: "SignalDrops",
      web_app: { url: appUrl.toString() },
    },
  });
  console.log("Кнопка меню Mini App установлена:", appUrl.toString());

  await call("setMyShortDescription", {
    short_description: "Бесплатные Twitch-дропсы Rust: лента, награды и отметки «Забрано».",
  });
  await call("setMyDescription", {
    description:
      "SignalDrops — бесплатный Telegram Mini App с дропсами Rust. " +
      "Смотри активные кампании, отмечай полученные награды и синхронизируй прогресс между телефоном и компьютером.",
  });

  await call("setMyCommands", {
    commands: [
      { command: "start", description: "Открыть SignalDrops" },
      { command: "drops", description: "Активные дропсы Rust" },
      { command: "help", description: "Помощь и поддержка" },
    ],
  });
  console.log("Описание и команды бота обновлены.");
  console.log("Открой бота в Telegram и нажми кнопку «SignalDrops» внизу.");
}

main().catch((error) => {
  console.error("Ошибка:", error.message);
  process.exit(1);
});
