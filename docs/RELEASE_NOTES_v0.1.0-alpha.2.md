# v0.1.0-alpha.2 — uploads, avatars, QR download fallback

Second public pre-alpha snapshot of the independent Feishu/Lark 8.12 protocol engine and local web
client. **Unofficial / for personal trial use only.**

## Changes since v0.1.0-alpha.1

- **Local IMAGE / FILE upload** via the cookie `uni_api/upload/file` endpoint → new image_key /
  file_key → send. UI file picker (`上传并发送`) and CLI `upload-image` / `upload-file`.
- **Chat avatars** via `/api/avatar?key=...` (avatar.key on the reachable s1-imfile CDN).
- **QR web-session FILE download fallback**: optional `download_cookie` / `FEISHU_DOWNLOAD_COOKIE`
  retries `/api/file` when the primary QR session gets tenant-policy 403/321001.
- ADB QR automation (Lark `com.larksuite.suite` album scan) and wireless ADB via Tailscale.
- 8 offline tests; evidence + docs updated (upload, avatars, ADB, fallback).

## Verification

- 2026-12-27 Day-2 smoke: **14 passed / 0 failed** with QR session + download_cookie fallback
  (`164 chats`, self history `293 / lastPosition 292`, image `269,131 B`, file `27,631,588 B`).
- 2026-12-26 upload→send: IMAGE position 291, FILE position 292; upload/readback key equality.
- 2026-12-26 QR login: scan → enter_app → logged_in, 164 chats, Frontier connected.
- Search pagination: SSE 7/7; global common query 169 unique over 12 time-cursor pages.

## Known limitations

- A QR-only web session still gets HTTP 403/321001 on original FILE downloads under the test
  tenant's admin policy. Desktop-cookie session works; set optional `download_cookie` to fall back
  for attachments while keeping the QR session as primary.
- Server search `total` caps at 100; time-range cursor pagination with `max_pages` is needed for
  common queries. Calendar events are FIRST_SCREEN only. Reaction UI only has a THUMBSUP toggle.
  Complex message types are rendered approximately. Emacs client has no media rendering.
- CI is documented as `docs/ci-example.yml` (GitHub token used for publishing lacked `workflow`
  scope); no workflow file is present.
- Multi-day trial is in progress (Day 1–2 logged in `docs/TRIAL.md`); not yet declared stable.
