# v0.1.0-alpha.3 — richer content, reactions, calendar sync

Third public pre-alpha snapshot of the independent Feishu/Lark 8.12 protocol engine and local web
client. **Unofficial / for personal trial use only.**

## Changes since v0.1.0-alpha.2

- **Reaction picker** expanded from THUMBSUP-only to 31 common types; reaction chips use official
  Feishu emoji images (31/31 CDN URLs HTTP 200). HEART add→1→remove→0 verified.
- **Full calendar sync**: `CALENDAR_VERSION` cursor from `serverEventMaxVersion`; 25 pages →
  2414 unique events, `complete=true`; `/api/calendar_events?all=1` + CLI `--all`.
- **Complex message summaries**: SYSTEM template interpolation, CARD `jsonCard` text,
  MERGE_FORWARD count + nested previews, FOLDER name/size.
- **Reply/thread/edit metadata** in `/api/messages` + UI badges (906-msg group: 145 reply_count>0,
  616 threadIds).
- Offline test suite expanded from 8 to 13 tests (new fixture tests for the content decoders).

## Verification

- 2026-12-27: `npm test` → 13 passed / 0 failed
- 2026-12-27: 906-message group sample → 0 placeholder-like content types after decoders
- 2026-12-27: calendar full sync → 25 pages, 2414 events, 24.9s
- Day-2 smoke (QR session + download_cookie fallback) → 14/14 passed; SSE push pos293,
  reconnect push pos294, server search SSE 8/8.
- 2026-12-26: local upload→send IMAGE pos291 / FILE pos292; avatar proxy 120/164 keyed chats.

## Known limitations

- QR-only web login still returns HTTP 403/321001 for original FILE downloads under the test
  tenant's admin policy; use optional `download_cookie` fallback or desktop-cookie login.
- Thread drill-down and edit-history views are not implemented; thread/edit metadata is shown.
- Reaction picker covers 31 types; select labels use unicode approximations.
- Calendar sync returns all synced events; very large calendars may need `max_pages`.
- CI workflow is still an example (`docs/ci-example.yml`); token lacked workflow scope.
- Multi-day trial is in progress (Day 1–2 logged); not yet declared stable.
