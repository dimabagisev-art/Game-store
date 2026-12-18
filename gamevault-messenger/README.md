# GameVault Messenger

Мессенджер со **сквозным шифрованием (E2EE)**: личные чаты и группы, зашифрованные файлы, голосовые сообщения, звонки (WebRTC), контакты, профили и приватность, админ-панель. Node.js 22 + Express + WebSocket + PostgreSQL, без сборки фронтенда, без обязательных платных сервисов. Готов к развёртыванию на **Render** через GitHub.

> Честный статус: E2EE реализовано на стандартном WebCrypto и покрыто автотестами, но это **не протокол Signal** (нет двойного храповика, нет прямой секретности) и **не прошло независимый аудит**. Подробности и ограничения — в [docs/SECURITY.md](docs/SECURITY.md). Что работает и что нет — в [docs/FEATURES.md](docs/FEATURES.md).

## Быстрый старт (локально)

```bash
npm install
cp .env.example .env       # при желании отредактируйте
node --env-file=.env server/index.js     # или просто: npm start
# открыть http://localhost:3000
```
Без `DATABASE_URL` используется файл SQLite `data/messenger.db` (только для разработки). Администратор создаётся из `ADMIN_EMAIL` / `ADMIN_PASSWORD`.

Тесты:
```bash
npm test                    # 56 автотестов: SQLite и настоящий PostgreSQL (PGlite), E2EE, WebSocket, админка
npm i -D playwright && npx playwright install chromium
npm run test:e2e            # браузерная проверка двумя аккаунтами, включая WebRTC-звонок
```

## Развёртывание на Render (через GitHub)

1. Создайте репозиторий на GitHub и загрузите проект (`git init && git add . && git commit -m init && git push`).
2. Render → **New → Blueprint** → выберите репозиторий. Файл `render.yaml` создаст веб-сервис и базу PostgreSQL.
3. Render спросит значения `ADMIN_EMAIL` и `ADMIN_PASSWORD` (пароль — от 10 символов). `SECRET` и `DATABASE_URL` подставятся сами.
4. После деплоя откройте адрес `*.onrender.com`, войдите администратором. Проверка: `/healthz`.
5. Ручной вариант без Blueprint: New → Web Service (Build `npm ci --omit=dev`, Start `npm start`, Node 22), New → PostgreSQL, затем в веб-сервисе добавьте переменную `DATABASE_URL` = *Internal Database URL*.

### Переменные окружения

| Переменная | Обязательна | Назначение |
|---|---|---|
| `NODE_ENV=production` | да (в render.yaml) | включает строгие cookie `__Host-`, HSTS, проверку конфигурации |
| `DATABASE_URL` | да в проде | строка подключения PostgreSQL. Без неё в проде сервер **не стартует** (SQLite на Render теряется при перезапуске) |
| `SECRET` | да в проде | ≥ 24 символов; подпись токенов форм |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | рекомендуется | первый администратор |
| `SITE_URL` | нет | публичный адрес (Render подставляет `RENDER_EXTERNAL_URL`) |
| `RESEND_API_KEY` или `SMTP_URL` + `MAIL_FROM` | нет | почта: подтверждение email и «забыл пароль». Если задана — подтверждение включается автоматически |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | нет | TURN для звонков за строгим NAT (`STUN_URLS` — по умолчанию публичный Google STUN) |
| `MAX_UPLOAD_MB` (1–15, по умолч. 8), `USER_QUOTA_MB` (100) | нет | лимиты файлов |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | нет | капча Cloudflare Turnstile на формах |
| `TRUST_PROXY` | нет | число прокси перед приложением (на Render `1`, по умолчанию) |
| `DATABASE_SSL` | нет | `true`/`false`, если провайдер БД требует явно |

### База данных (PostgreSQL)
* Миграции применяются автоматически при старте (таблица `schema_migrations`). Новые изменения схемы добавляйте **новой** записью в конец `server/schema.js`.
* **Бесплатная база Render удаляется через 30 дней** — переходите на платный план или делайте `pg_dump` по расписанию. После потери базы все сообщения исчезают (ключи шифрования при этом остаются на устройствах).
* Файлы хранятся в БД (BYTEA) в зашифрованном виде — диск Render временный. Следите за размером базы.
* Бесплатный веб-сервис Render «засыпает» через 15 минут: WebSocket отключается, звонки и мгновенные сообщения недоступны, пока сервис спит (первый запрос будит его до минуты).

## Языки, роли и администрирование
- Интерфейс, ошибки и письма — на украинском, русском и английском. Добавить язык: словарь `public/js/i18n-xx.js`, запись в `LANGUAGES` (`public/js/i18n.js`), код в `LANGS` (`server/routes/auth.js`) и шаблоны писем в `server/mailer.js`; полноту проверяет `npm run test:i18n`.
- Владелец — пользователь с `ADMIN_EMAIL` (при первом запуске получает роль Owner). Он назначает роли (Администратор, Модератор, Поддержка) в профиле пользователя и настраивает их права во вкладке «Роли и права».
- Тесты: `npm test` (сервер, SQLite и PostgreSQL), `npm run test:i18n`, `npm run test:e2e` (Playwright).

## Архитектура
```
server/        Express-API, WebSocket-хаб, БД (SQLite для разработки / PostgreSQL), миграции
public/        SPA на чистом JS (ES-модули, без сборки): UI, E2EE (crypto.js, keystore.js, messaging.js), звонки
test/          автотесты (node --test): API, E2EE через сервер, криптография, сигнализация
e2e/           браузерная проверка (Playwright)
docs/          SECURITY.md, FEATURES.md
```
Сервер хранит только шифртекст и метаданные. WebSocket-хаб работает в памяти одного процесса — для нескольких экземпляров нужна общая шина (Postgres LISTEN/NOTIFY или Redis).

## Лицензии зависимостей
express, helmet, ws, pg, bcryptjs, nodemailer, compression, cookie-parser, express-rate-limit — MIT/ISC; `qrcode-generator` (vendored в `public/vendor`) — MIT.
