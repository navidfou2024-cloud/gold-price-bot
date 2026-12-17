export default {
  async fetch(request) {
    if (request.method !== "GET") {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
      const upstream = await fetch("https://nerkhara.com/api/v1/latest.json", {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
        redirect: "follow"
      });

      const raw = await upstream.text();
      let payload;

      try {
        payload = JSON.parse(raw);
      } catch {
        return Response.json({
          ok: false,
          upstream_status: upstream.status,
          json_parsed: false,
          body_preview: raw.slice(0, 400)
        }, {
          status: 502,
          headers: { "Cache-Control": "no-store" }
        });
      }

      const ids = [
        "gold-18k",
        "gold-24k",
        "xau",
        "xag",
        "silver-999",
        "usd",
        "usdt"
      ];

      const sourceItems = Array.isArray(payload.items) ? payload.items : [];
      const items = {};

      for (const id of ids) {
        const item = sourceItems.find((entry) => entry.id === id);
        items[id] = item ? {
          price: item.price,
          unit: item.unit,
          updated_utc: item.updated_utc,
          stale: item.stale,
          sources: item.sources,
          method: item.method,
          spread_pct: item.spread_pct
        } : null;
      }

      const silver999 = items["silver-999"];
      const silver925 = silver999 && Number.isFinite(Number(silver999.price))
        ? Number((Number(silver999.price) * 0.925).toFixed(2))
        : null;

      const missing = ids.filter((id) => !items[id] || items[id].price == null);
      const stale = ids.filter((id) => items[id]?.stale === true);

      return Response.json({
        ok: upstream.ok && missing.length === 0,
        upstream_status: upstream.status,
        json_parsed: true,
        api: payload.api,
        generated_utc: payload.generated_utc,
        attribution: payload.attribution || "NerkhAra — https://nerkhara.com",
        missing,
        stale,
        silver_925_irt: silver925,
        items
      }, {
        status: upstream.ok ? 200 : 502,
        headers: {
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*"
        }
      });
    } catch (error) {
      return Response.json({
        ok: false,
        error: String(error)
      }, {
        status: 502,
        headers: { "Cache-Control": "no-store" }
      });
    } finally {
      clearTimeout(timeout);
    }
  }
};
