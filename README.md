# serbia_visarun

Telegram-бот: считает 30 дней с даты въезда в Сербию и напоминает о визаране. Работает на Cloudflare Workers и D1.

## Развёртывание

```
npm install
npx wrangler login
npx wrangler d1 create visarun   # database_id вставить в wrangler.toml
npx wrangler secret put TG_BOT_TOKEN
npx wrangler secret put WEBHOOK_SECRET
npx wrangler deploy
```

Webhook:

```
curl -X POST "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  -d url=https://<worker>.workers.dev/webhook \
  -d secret_token=<WEBHOOK_SECRET>
```

## Тесты

```
npm test
```

`python-local/` — версия для локального запуска (polling).
