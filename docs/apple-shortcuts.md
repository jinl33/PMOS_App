# Apple Shortcuts setup (1-tap logging)

Three routes accept the Shortcut bearer token instead of the browser session cookie:

| Shortcut | Method + path | JSON body |
|----------|---------------|-----------|
| 한약 +1 (today) | `POST /api/logs/quick` | `{ "action": "increment_han_yak" }` |
| Quick note (today) | `POST /api/parse-note` | `{ "logDate": "YYYY-MM-DD", "rawNote": "저녁 한약도 먹음" }` (optional `"language": "ko" \| "en"`) |
| Set fields for a day | `PUT /api/logs/YYYY-MM-DD` | any subset of `{ "hanYakDoses": 0-3 \| null, "cycleSignal": ..., "energyLevel": ..., "bodySignals": {...}, "supplementsTaken": [...], "rawNote": "..." }` |

The token works on these three routes only. Every other route answers 401 to a bearer request.

**Adding a note:** use `POST /api/parse-note`. It appends to the day's note. `PUT /api/logs/YYYY-MM-DD` with `"rawNote"` REPLACES the whole day note, including notes added earlier through parse-note or the app. Leave `rawNote` out of PUT Shortcuts unless you mean to overwrite it.

## Server side

1. Set `SHORTCUT_API_TOKEN` in the deployment environment (at least 32 characters; generate with `openssl rand -hex 32`). Never commit it.
2. Bearer requests act as `DEFAULT_USER_ID`.

## Building a Shortcut ("Get Contents of URL")

- URL: `https://<your-app-host>/api/logs/quick` (or one of the paths above).
- Method: `POST` (or `PUT` for `/api/logs/YYYY-MM-DD`).
- Headers:
  - `Authorization`: `Bearer <SHORTCUT_API_TOKEN>`
- Request Body: **JSON** (this makes Shortcuts send `Content-Type: application/json`). Add the keys from the table above.
  - "Form" or "File" bodies are rejected with HTTP 415 (error code `validation_error`).
- For `parse-note`, build `logDate` with "Format Date" → Custom format `yyyy-MM-dd`. `/api/logs/quick` always uses today in `APP_TIMEZONE`, so it needs no date.

## Responses

- `POST /api/logs/quick` → `{ "logDate", "log", "capped" }`. `capped: true` means the day was already at 3 doses; nothing changed.
- `POST /api/parse-note` → `status: "parsed"` (fields applied) or `status: "fallback"` with a calm message. The note is saved in both cases.
  - `400` with a "note is full" message means the day's stored note reached 16000 characters. Nothing was saved, so keep your text.
- `401` = missing or wrong token, or a route that does not accept the token.
- `413` = body over the size limit; `415` = body is not JSON.

## Security notes

- Treat the token like a password. Anyone with it can write to these three routes.
- To revoke it, change `SHORTCUT_API_TOKEN` and redeploy, then update each Shortcut.
