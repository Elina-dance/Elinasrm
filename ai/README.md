# Подключение ИИ к CRM (Codex в ChatGPT)

Команды для ИИ лежат в `ai/crm.js`, правила для агента — в `AGENTS.md` в корне репозитория (Codex читает его сам).
Нужен Node.js 18+ (в Codex он уже есть), сторонние пакеты не нужны.

## Вход для ИИ

Отдельная учётная запись Firebase только для ИИ: `abenovaelina2000a+ai@gmail.com` (письма приходят на основную почту Элины).
Пароль — в Google Диске Элины, папка «CRM Движение Океана — подключение ИИ», документ «1. Доступы». В репозиторий пароль не кладём.

Отключить ИИ в любой момент: Firebase Console → Authentication → Users → `abenovaelina2000a+ai@gmail.com` → Disable account.

## Настройка Codex (один раз)

1. chatgpt.com/codex → подключить GitHub и выбрать репозиторий `elina-dance/elinasrm`.
2. Создать окружение (Environment) для этого репозитория.
3. Internet access для агента: включить и разрешить только домены
   - `ocean-crm-c8bcf-default-rtdb.europe-west1.firebasedatabase.app`
   - `identitytoolkit.googleapis.com`
   - `securetoken.googleapis.com`
4. Environment variables (не Secrets — секреты в Codex видны только скрипту установки, а не агенту):
   - `CRM_EMAIL` = `abenovaelina2000a+ai@gmail.com`
   - `CRM_PASSWORD` = пароль из документа «1. Доступы»
   - `CRM_ACTOR` = `Codex`
   - `CRM_SOURCE` = `codex`
5. Проверка: попросить Codex «Сколько не продливших?» — он запустит `node ai/crm.js expired`.

## Команды

`node ai/crm.js help` — полный список. Изменения без `--apply` только показывают план.
