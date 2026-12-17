const UPSTREAM_URL = "https://nerkhara.com/api/v1/latest.json";
const TELEGRAM_API = "https://api.telegram.org";
const CACHE_KEY = "https://pars-gallery-price-cache.internal/latest";
const CACHE_TTL_SECONDS = 60;
const TROY_OUNCE_GRAMS = 31.1034768;

const tomanFormat = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 0 });
const usdFormat = new Intl.NumberFormat("fa-IR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function formatToman(value) {
  return Number.isFinite(value) ? tomanFormat.format(Math.round(value)) : "ناموجود";
}

function formatUsd(value) {
  return Number.isFinite(value) ? usdFormat.format(value) : "ناموجود";
}

function dateInTehran(value) {
  const raw = String(value || "");
  const date = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(raw) ? raw : raw + "Z");
  if (Number.isNaN(date.getTime())) return "زمان نامشخص";
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(date);
}

async function fetchSnapshot() {
  const cache = caches.default;
  const cacheRequest = new Request(CACHE_KEY);
  const cached = await cache.match(cacheRequest);
  if (cached) {
    const data = await cached.json();
    return { ...data, cache: "HIT" };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch(UPSTREAM_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
      redirect: "follow"
    });

    const raw = await response.text();
    if (!response.ok) {
      throw new Error(`NerkhAra HTTP ${response.status}: ${raw.slice(0, 300)}`);
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error("NerkhAra returned invalid JSON");
    }

    if (!Array.isArray(payload.items)) {
      throw new Error("NerkhAra response has no items array");
    }

    const ids = ["gold-18k", "gold-24k", "xau", "xag", "silver-999", "usd", "usdt"];
    const items = Object.fromEntries(ids.map((id) => {
      const item = payload.items.find((entry) => entry.id === id);
      return [id, item || null];
    }));

    const missing = ids.filter((id) => !items[id] || !Number.isFinite(Number(items[id].price)));
    const stale = ids.filter((id) => items[id]?.stale === true);
    if (missing.length) throw new Error("Missing prices: " + missing.join(", "));
    if (stale.length) throw new Error("Stale prices: " + stale.join(", "));

    for (const id of ["gold-18k", "gold-24k", "silver-999", "usd", "usdt"]) {
      if (items[id].unit !== "IRT") throw new Error(`Unexpected unit for ${id}: ${items[id].unit}`);
    }
    for (const id of ["xau", "xag"]) {
      if (items[id].unit !== "USD") throw new Error(`Unexpected unit for ${id}: ${items[id].unit}`);
    }

    const result = {
      api: payload.api || "nerkhara/v1",
      generated_utc: payload.generated_utc,
      attribution: payload.attribution || "NerkhAra — https://nerkhara.com",
      items: Object.fromEntries(ids.map((id) => [id, {
        price: Number(items[id].price),
        unit: items[id].unit,
        updated_utc: items[id].updated_utc || payload.generated_utc,
        stale: items[id].stale === true
      }]))
    };

    const cacheResponse = new Response(JSON.stringify(result), {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}` }
    });
    await cache.put(cacheRequest, cacheResponse);
    return { ...result, cache: "MISS" };
  } finally {
    clearTimeout(timeout);
  }
}

function buildPriceMessage(snapshot) {
  const p = snapshot.items;
  const silver999 = p["silver-999"].price;
  const updated = dateInTehran(snapshot.generated_utc || p["gold-18k"].updated_utc);

  return `📊 قیمت‌های بازار PARS GALLERY

🕐 آخرین به‌روزرسانی داده‌ها: ${updated} - به وقت تهران

🟡 طلای ۱۸ عیار (هر گرم): ${formatToman(p["gold-18k"].price)} تومان
🟡 طلای ۲۴ عیار (هر گرم): ${formatToman(p["gold-24k"].price)} تومان

🌍 اونس جهانی طلا: ${formatUsd(p.xau.price)} دلار
⚪ اونس جهانی نقره: ${formatUsd(p.xag.price)} دلار

🥈 نقره ۹۹۹ (هر گرم): ${formatToman(silver999)} تومان

💵 دلار: ${formatToman(p.usd.price)} تومان
💎 تتر: ${formatToman(p.usdt.price)} تومان

منبع: NerkhAra | https://nerkhara.com
قیمت‌ها مربوط به آخرین داده منتشرشده منبع هستند.`;
}

async function telegram(method, token, body) {
  const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error(`Telegram returned invalid JSON: ${raw.slice(0, 200)}`); }
  if (!response.ok || !data.ok) throw new Error(`Telegram ${method} failed: ${JSON.stringify(data)}`);
  return data;
}

async function sendPrices(chatId, env) {
  try {
    const snapshot = await fetchSnapshot();
    const text = buildPriceMessage(snapshot);
    await telegram("sendMessage", env.BOT_TOKEN, {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [[{ text: "🔄 دریافت قیمت جدید", callback_data: "get_prices" }]]
      }
    });
  } catch (error) {
    console.error("[PRICE] Failed to build/send price message:", error?.stack || String(error));
    await telegram("sendMessage", env.BOT_TOKEN, {
      chat_id: chatId,
      text: "متأسفانه دریافت آخرین قیمت‌ها موقتاً با مشکل روبه‌رو شده است. لطفاً کمی بعد دوباره تلاش کنید.",
      reply_markup: {
        inline_keyboard: [[{ text: "🔄 تلاش مجدد", callback_data: "get_prices" }]]
      }
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, service: "PARS GALLERY PRICE BOT" });
    }

    if (request.method === "GET" && url.pathname === "/prices") {
      try {
        const snapshot = await fetchSnapshot();
        return Response.json({ ok: true, ...snapshot }, {
          headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
        });
      } catch (error) {
        console.error("[PRICE TEST]", error?.stack || String(error));
        return Response.json({ ok: false, error: String(error) }, { status: 502 });
      }
    }

    // Temporary, one-shot activation endpoint. Remove immediately after webhook registration.
    if (url.pathname === "/__activate_v2_once" && request.method === "POST") {
      const cache = caches.default;
      const activationKey = new Request("https://pars-gallery-price-cache.internal/v2-activation-lock-retry");
      const alreadyUsed = await cache.match(activationKey);
      if (alreadyUsed) {
        return new Response("Activation already used", { status: 410 });
      }
      await cache.put(activationKey, new Response("used", {
        headers: { "Cache-Control": "public, max-age=600" }
      }));

      if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET) {
        return Response.json({ ok: false, error: "Worker secrets are missing" }, { status: 500 });
      }

      try {
        const webhookUrl = `${url.origin}/webhook`;
        const registration = await telegram("setWebhook", env.BOT_TOKEN, {
          url: webhookUrl,
          secret_token: env.WEBHOOK_SECRET,
          allowed_updates: ["message", "callback_query"],
          drop_pending_updates: false
        });
        await cache.put(activationKey, new Response("used", {
          headers: { "Cache-Control": "public, max-age=600" }
        }));
        const info = await telegram("getWebhookInfo", env.BOT_TOKEN, {});
        return Response.json({
          ok: true,
          registration: registration.description || "Webhook registered",
          webhook_url: info.result?.url || webhookUrl,
          pending_update_count: info.result?.pending_update_count ?? null,
          last_error_date: info.result?.last_error_date ?? null,
          last_error_message: info.result?.last_error_message ?? null
        });
      } catch (error) {
        console.error("[WEBHOOK SETUP]", error?.stack || String(error));
        return Response.json({ ok: false, error: String(error) }, { status: 502 });
      }
    }

    if (url.pathname !== "/webhook" || request.method !== "POST") {
      return new Response("Not found", { status: 404 });
    }

    const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!secret || !env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (!env.BOT_TOKEN) {
      console.error("[WEBHOOK] BOT_TOKEN is missing");
      return new Response("Configuration error", { status: 500 });
    }

    try {
      const update = await request.json();

      if (update.message?.chat?.type === "private") {
        const chatId = update.message.chat.id;
        const text = update.message.text || "";
        if (/^\/(start|price)(?:@\w+)?(?:\s|$)/i.test(text)) {
          if (/^\/start(?:@\w+)?(?:\s|$)/i.test(text)) {
            await telegram("sendMessage", env.BOT_TOKEN, {
              chat_id: chatId,
              text: "سلام! 🌹\nبه ربات قیمت پارس گالری خوش آمدید.\nآخرین قیمت‌های بازار را با دکمه زیر دریافت کنید."
            });
          }
          await sendPrices(chatId, env);
        }
      }

      if (update.callback_query) {
        const query = update.callback_query;
        await telegram("answerCallbackQuery", env.BOT_TOKEN, {
          callback_query_id: query.id,
          text: "در حال دریافت آخرین داده‌های قیمت..."
        });

        if (query.data === "get_prices" && query.message?.chat?.type === "private") {
          await sendPrices(query.message.chat.id, env);
        }
      }

      return new Response("OK", { status: 200 });
    } catch (error) {
      console.error("[WEBHOOK] ERROR:", error?.stack || String(error));
      return new Response("Internal error", { status: 500 });
    }
  }
};
