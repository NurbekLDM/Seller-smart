# SCOPE — SellerSmart master prompt (TASK-00)

Manba: `SellerSmart_Task_Prompt_UZ_RU.md` v1.0 (30.11.2026), 43 task, 33 slayd.
Bu hujjat ish doirasini real repo bilan bog'laydi. Status va dalil — `STATUS.md`.

## Uch paket

| Paket | Tasklar | Repodagi asosiy joy |
|---|---|---|
| 1. Saqlash logikasi va server adapteri | 00–18 | `src/` + `public/` (asosiy ilova, `workspace_kv`), `erp119/sync.js`, `server/erp119.mjs`, `supabase/2026-09-*.sql`, `supabase/2026-11-27-erp119-kv.sql` |
| 2. Admin dashboard va 4 servis | 19–25 | `public/admin.html`, `public/app.html`, `api/admin/users.js`, `api/_audit.js`, `server/services.mjs`, `supabase/2026-11-28-erp119-team.sql` (service_grants, audit_events) |
| 3. ERP chat va xodimlar | 26–35 | `server/chat119.mjs`, `api/staff.js`, `supabase/2026-11-28-erp119-team.sql` (erp119_chat_*, erp119_put guard) |
| Yakun: migratsiya, regressiya, review, recover, rollback, topshirish | 36–42 | `deploy/migrate/*.sh`, `deploy/SERVER.md`, `scripts/test-*.mjs` |

## Kontekst (prompt §4)

| Parametr | Qiymat (audit faktlari) |
|---|---|
| REPO_ROOT | `Seller-smart` (GitHub, branch `main`) |
| BASE_COMMIT | `9a675b8` — self-hosted deploy boshlanishi |
| DEPLOY_COMMIT | `41f17d7` (serverda `git pull` qilingan oxirgi versiya; serverdan `git rev-parse HEAD` bilan tasdiqlash kerak) |
| SOURCE_ENV | Eski Supabase Cloud loyihasi (1–2 hafta zaxira sifatida saqlanadi) |
| STAGING_ENV | **Yo'q.** Hozircha faqat lokal Docker test stack (scratchpad) ishlatilgan |
| TARGET_ENV (production) | Contabo VPS `167.86.93.186`: `sellersmart.uz`, `www.` (301), `erp.`, `kartochka.` |
| HOSTING_MODE | Contabo self-hosted Supabase (Postgres 17, GoTrue, PostgREST, Realtime) + Node server (`server/index.mjs`) + Caddy |
| AUTH_PROVIDER / SESSION_MODE | Supabase GoTrue; brauzerda supabase-js sessiyasi + `sr-access-token` cookie (middleware); servislar uchun imzolangan `sr-svc` cookie (12 soat, grant har daqiqada qayta tekshiriladi) |
| TENANT_KEY / USER_ID_MAPPING | `coalesce(profiles.workspace_owner, profiles.id)`; ERP xodimi = `<login>@staff.sellersmart.uz` Auth hisobi, `workspace_owner` = egasi |
| STORAGE_PROVIDER / CHAT_TRANSPORT | Fayllar: `erp119_chat_files` (Postgres, 10 MB); realtime: Supabase Realtime (`erp119_chat_head`, `erp119_head`) + HTTP `/api/...` |
| SERVICE_CODES | `erp`, `analytics`, `diet`, `kartochka` (`service_grants_known` check) |
| PERMISSION_CATALOG | ERP 119.3 ichki modul/maydon ruxsatlari (brauzerda); server faqat kalit darajasini majburlaydi — `STATUS.md` TASK-08 |
| EXPIRY_RULE | `service_grants.starts_at/expires_at` timestamptz; admin UI sanani **brauzer vaqt zonasida** 00:00/23:59:59 qiladi — Asia/Tashkent qat'iy emas (TASK-21 ochiq bandi) |
| N_TARGET / LATENCY_TARGET | NOT_SET |
| RPO_TARGET / RTO_TARGET | NOT_SET |
| REVOCATION_SLA / FILE_URL_TTL | Servis grant: ≤ 60 s (`services.mjs` kesh). Chat fayllari signed URL emas, har so'rovda tekshiriladi |
| BACKUP_LOCATION / LAST_VERIFIED_BACKUP | `/root/sr-dump` (cloud dump, restore bilan tekshirilgan: barcha jadval soni mos, 35 hisob); `/root/kv-before-159dokon.csv`. Checksum manifest yo'q |
| PRODUCTION_AUTHORITY | Production amallarini foydalanuvchi o'zi serverda bajaradi; men faqat kod, commit/push (har safar ruxsat bilan) va o'qish tekshiruvlari |

## Majburiy chegara

`verified identity ∩ active membership ∩ active service grant ∩ permitted action ∩ allowed data scope`.
Hozirgi holat: birinchi uchtasi serverda majburlanadi (`service_allowed`, RLS, `erp119_put`).
"permitted action" kalit darajasida qisman; "allowed data scope" (ombor/ustun) serverda **yo'q** — eng katta ochiq xavf.
