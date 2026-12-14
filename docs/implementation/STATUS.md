# STATUS — 43 task holati

Sana: 30.11.2026 · tekshirilgan commit: `41f17d7` · muhit: production (Contabo) + lokal test stack.

Qoidalar (prompt §5): `DONE` faqat qabul mezoni + repodagi dalil bo'lsa.
`REVIEW` = kod yozilgan va lokal stackda sinalgan, lekin dalil repoda saqlanmagan yoki
production'da real hisob bilan tekshirilmagan. Test natijasi ko'rsatilmagan bo'lsa — `NOT_RUN`.

## A. Manbalar va tayyorgarlik

| ID | Holat | Dalil / izoh | Ochiq band |
|---|---|---|---|
| 00 | DONE | `docs/implementation/{SCOPE,STATUS,BASELINE,RESUME}.md` | — |
| 01 | DONE | Manba to'liq bizning repoda (eski IT kerak emas): Supabase migratsiyalar `supabase/`, deploy `deploy/`, chat backend o'zimizniki `server/chat119.mjs` (eski `/api/v1/chat` backend ishlatilmaydi) | Ilova B so'rovi yuborilmaydi — N/A |
| 02 | TODO | — | `CODE_MAP.md` yo'q; ERP 119.3 HTML ichidagi nuqtalar (`registerProvider`, `installAuth`, `product_barcodes`, `chatDirectory84`) hash bilan qayd etilmagan |
| 03 | REVIEW | Migratsiya paytida o'qib tekshirilgan: jadval sonlari (`counts.tsv`) hammasi `ok`, 35 profil/35 hisob, admins=1 | `SERVER_AUDIT.md` (RLS/grant eksporti) yozilmagan |
| 04 | REVIEW | Qaror: Contabo self-hosted Supabase — `deploy/SERVER.md`, `deploy/docker-compose*`, `deploy/Caddyfile` | `ARCHITECTURE.md`/`SERVICE_CONTRACT.md` alohida yo'q |
| 05 | REVIEW | `/root/sr-dump` dump + `restore.sh` bilan haqiqiy tiklash (soni mos) | Checksum manifest yo'q; **staging muhit yo'q** |

## B. Saqlash logikasi

| ID | Holat | Dalil / izoh | Ochiq band |
|---|---|---|---|
| 06 | REVIEW | `profiles.workspace_owner`, `service_grants`, `audit_events` (`2026-11-28-erp119-team.sql`) | Diet natijalari va Kartochka loyihalari uchun owner modeli yo'q (TASK-15/16) |
| 07 | REVIEW | Asosiy ilova: `save_workspace_kv` + `write_ids` + wipe-guard (`2026-09-*.sql`); ERP 119.3: `erp119_put` revision + `epoch` | Contract test repoda faqat `scripts/test-merge.mjs`, `scripts/test-erp119.mjs` |
| 08 | REVIEW | Server doirasi: `server/scope119.mjs` (ERP `employees70Core` qoidalari vm ichida), `server/kv119.mjs` (`/api/erp119/pull|put|verify`), `supabase/2026-11-30-erp119-scope.sql` (`erp119_kv` o'qish faqat egaga; `erp119_put_staff` faqat service_role). Testlar: `scripts/test-scope119.mjs` 20/20 PASS, `scripts/test-kv119.mjs` 13/13 PASS (soxta Supabase bilan), `scripts/test-erp119.mjs` PASS | Production'da NOT_RUN; SQL migratsiya haqiqiy Postgres'da NOT_RUN. Cheklov: tannarx xodim qurilmasida (kassa uchun kerak) → TASK-12; maydon tahrir huquqi faqat klientda; eski ERP `/erp.html` (`workspace_kv`) himoyalanmagan |
| 09 | REVIEW | `erp119/sync.js` — ERP 119.3 `registerProvider` kontrakti (native Storage saqlangan) | Provider contract test repoda yo'q |
| 10 | REVIEW | `erp119/sync.js` hydrate → boot; `erp119_head` realtime + reconcile | AT-01 avtomatik test yo'q |
| 11 | REVIEW | Outbox per-tab (`workspace-store`), `epoch` almashsa eski navbat yozilmaydi | AT-04/06/07 NOT_RUN |
| 12 | TODO | ERP kalit-qiymat blob sifatida saqlanadi; server atomik sotuv/qoldiq operatsiyasi yo'q | AT-02 (10→8) NOT_RUN, AT-12 NOT_RUN |
| 13 | TODO | `product_barcodes` faqat `releases/smart-retail-v118` da topildi | ERP 119.3 da ishlatilishini audit qilish (TASK-02) |
| 14 | TODO | Uzum Analitika asosiy ilovada `workspace_kv` orqali saqlanadi | Import dedup (AT-13) tekshirilmagan |
| 15 | TODO | Diet Seller — bitta HTML, natijalar faqat brauzer `localStorage` da | Server saqlash yo'q |
| 16 | TODO | Kartochka Studio — loyihalar `ui/app.js` `localStorage` da | Server saqlash yo'q |
| 17 | REVIEW (faqat ERP) | ERP: `erp119_restore_begin/rows/verify/commit/status/abort`, arxiv `erp119_kv_archive` | 4 servis bo'yicha umumiy export/restore yo'q |
| 18 | TODO | — | `STORAGE_ACCEPTANCE.md` |

## C. Admin dashboard

| ID | Holat | Dalil / izoh | Ochiq band |
|---|---|---|---|
| 19 | REVIEW | `public/login.html`, `auth-guard.js`, `middleware.js`; login regex bug tuzatildi (`b808c58`) | Refresh/logout real backendda yozma dalilsiz |
| 20 | REVIEW | `api/admin/users.js` (service_role faqat serverda) | Qisman provisioning kompensatsiyasi (AT-16) NOT_RUN |
| 21 | REVIEW | `service_grants` + `service_allowed()`; blok ≤ 60 s. Sana endi Asia/Tashkent kuni: boshlanish `D 00:00 +05:00`, tugash = keyingi kun 00:00 +05:00 (exclusive). Reproduce: eski kod New York brauzerida +10 soat, Kiritimati'da −9 soat adashardi. `node scripts/test-tashkent-dates.mjs` — 7/7 PASS (Tashkent, New York, Kiritimati, Moscow, UTC) | Production'da admin UI orqali NOT_RUN |
| 22 | REVIEW | `public/admin.html` "Servislar" ustuni, Audit jurnali | Real admin bilan UI tekshirilmagan |
| 23 | REVIEW | `public/app.html` + `/api/gate/*` (`server/services.mjs`) | — |
| 24 | REVIEW | `audit_events` (service.open, admin/xodim amallari, restore) | Health/sync-lag diagnostika paneli yo'q |
| 25 | TODO | — | `ADMIN_ACCEPTANCE.md` |

## D. Chat va xodim huquqlari

| ID | Holat | Dalil / izoh | Ochiq band |
|---|---|---|---|
| 26 | REVIEW | ERP xodimi saqlanganda Auth hisobi avtomatik (`api/staff.js`); bloklansa hisob faolsiz | Legacy ID mapping hujjati (`PERMISSION_MAP.md`) yo'q; eski ERP xodimlari (faqat `profiles.erp_modules`) 119.3 ro'yxatiga avtomatik ko'chmaydi — egasi ERP → Xodimlar da shu login bilan qo'shadi; egasiga ogohlantirish (`erp119/sync.js` `staffNotInErp`), diagnostika `scripts/diag-erp119-staff.sql` |
| 27 | REVIEW (UI) | ERP 119.3 o'z matritsasi | Server tomoni TASK-08 ga bog'liq |
| 28 | REVIEW | `server/chat119.mjs` — identity Supabase JWT dan, rol klientdan olinmaydi | — |
| 29 | REVIEW | Xona/a'zolik ERP core qoidalari bilan serverda (`C.hasRoom`) | Alohida `chat_rooms/members` jadvallari yo'q (bitta state blob) |
| 30 | REVIEW | ERP core idempotency (bir xil buyruq ID) | AT-03 avtomatik test yo'q |
| 31 | REVIEW | `erp119_chat_files`, 10 MB, MIME allowlist, har yuklashda xona tekshiruvi | — |
| 32 | REVIEW | Realtime `erp119_chat_head`; har HTTP so'rovda grant tekshiruvi | Faol socketni server yopishi alohida tekshirilmagan |
| 33 | REVIEW | Brauzer chati bir marta serverga ko'chiriladi | Held/quarantine navbat (AT-23) NOT_RUN |
| 34 | REVIEW | ERP menyusidagi Online chat/Xodimlar | AT-24 (HTML/script) NOT_RUN |
| 35 | TODO | — | `CHAT_EMPLOYEE_ACCEPTANCE.md` |

## E. Yakun

| ID | Holat | Izoh |
|---|---|---|
| 36 | DONE (cloud → Contabo) | Haqiqiy migratsiya bajarildi: barcha jadval soni mos, 35/35 hisob, 159dokon kv 5 qator bir xil. `MIGRATION_REHEARSAL.md` yozilmagan |
| 37 | TODO | E2E/regressiya, N_TARGET NOT_SET |
| 38 | TODO | Kod review |
| 39 | TODO | Izolyatsiyalangan restore mashqi (staging kerak) |
| 40 | TODO | Rollback mashqi |
| 41 | DEPLOYED (tekshiruv qisman) | `41f17d7` production'da; healthz 200, chat health OK, www→301. `RELEASE_MANIFEST.md` yo'q |
| 42 | TODO | Yakuniy topshirish |

## Eng muhim ochiq xavflar (ustuvorlik bo'yicha)

1. **Eski ERP** (`/erp.html`, `workspace_kv`) — xodim hali butun workspace'ni o'qiydi (TASK-08 faqat ERP 119.3 ni yopdi).
2. **Staging yo'q** — TASK-05/39/40 ni production'ga tegmasdan sinab bo'lmaydi.
3. **TASK-15/16** — Diet va Kartochka ma'lumoti faqat brauzerda; qurilma almashsa yo'qoladi.
4. **TASK-12** — ikki kassa bir vaqtda sotganda qoldiq hisobi server tomonidan kafolatlanmaydi.
5. **TASK-08/21 deploy** — kod va migratsiya production'ga chiqarilmagan (NOT_RUN).

## 2026-12-04 — Excel backup

- ERP 119.3: Excel tiklash server yo'li orqali (`server/erp119.mjs` patch'lari `excel-server-restore*`, loader va ERP ichida). Mahalliy sinov (yamalgan ERP + soxta server adapteri): eski v20 parolli Excel → 2 mahsulot/1 sotuv/1 mijoz serverga, joriy loginlar saqlandi, eski parollar ketmadi, 28 000 belgidan uzun qiymat yig'ildi — PASS; ERP 119.3 parolsiz Excel eksport → qayta tiklash (52 kalit) — PASS; UI tugma/matn — PASS. Production: NOT_RUN.
- Eski `/erp.html`: `v20ConfirmAdminPassword` Supabase paroli bilan, `importFile` 100 MB. Brauzerda NOT_RUN (faqat sintaksis tekshirildi).
- `srerp_analytics_parent_state` ERP qurilmasiga yuklanmaydi (localStorage kvota xatosi). Production'da NOT_RUN.

## 2026-12-04 — Refresh xatosi va ikki sayt sessiyasi

- ERP 119.3 login → refresh'da "Avval eski yuborish navbatini ZIP zaxiraga saqlab…": `hydrateBeforeBoot` analitika `outbox` tekshiruvi olib tashlandi (patch `analytics-outbox-hydrate`). Mahalliy sinov: yamalmagan ERP — xato qayta chiqdi; yamalgan — hydrate OK, ERP ochildi — PASS. `test-erp119` PASS. Production: NOT_RUN.
- Chiqish endi `signOut({ scope: 'local' })` (6 fayl) — boshqa saytdagi sessiya saqlanadi. Testlar (`test-scope119`, `test-kv119`) PASS; ikki sayt bitta brauzerda: NOT_RUN.

## 2026-12-04 — Avtomatik jonli sinxron (ERP 119.3)

- `erp119/sync.js`: Realtime → faqat o'zgargan kalit yuklanadi va ERP'ga yoziladi (patch `remote-apply-hook`: ERP'ning `emp70.takeSyncStorage` xotirasi), ekran `switchView` bilan qayta chiziladi (yozish/modal paytida kechiktiriladi); `erp119_head` catch-up. `server/kv119.mjs`: `/pull?keys=`.
- Indikator: analitika IndexedDB yashirin, daqiqada ≤1 yuborish; qiymat o'zgarmagan yozuv navbatga tushmaydi.
- Testlar: `test-kv119` (14, yangi `?keys=`), `test-erp119` (ilmoq), `test-scope119`, `test-merge` — PASS.
- Mahalliy ikki qurilma sinovi (real `sync.js` + xotiradagi soxta Supabase, ikki origin): bo'sh turganda chip 25 s o'zgarmadi, put 0 — PASS; A mahsulot qo'shdi → B da reload'siz ekranda, B qaytarib yubormadi — PASS; A va B bir vaqtda `srerp_products` ni o'zgartirdi → 1 conflict, ikkala o'zgarish saqlandi, A/B/server bir xil — PASS; yozish paytida ekran chizilmadi, blur'dan keyin yangilandi — PASS; 500 mahsulot (813 KB) B ga yetdi — PASS.
- NOT_RUN: xodim hisobi bilan haqiqiy server (`/api/erp119/pull?keys=`) brauzerda; production'da admin+xodim parallel ish.
- Cheklov: kalit darajasida — bitta sotuv `srerp_products` ni butunlay (yuzlab KB) qayta yuklaydi; yozuv darajasidagi farq keyingi bosqich. → 2026-12-05 da hal qilindi (pastda).

## 2026-12-05 — Yozuv darajasidagi sinxron (faqat o'zgargan yozuvlar)

- `erp119/sync.js`: `makePatch`/`applyPatch` (`{set,del}`, `del` yozuv xeshi bilan, nazorat summasi `hashText`; foyda bo'lmasa yoki tartib o'zgarsa — butun qiymat). Yuklash `POST /api/erp119/patch`, olish `GET /api/erp119/changes` (ega va xodim); 404 bo'lsa eski yo'l. IndexedDB kalitlari avvalgidek.
- `server/kv119.mjs`: `/changes`, `/patch`; eski asos qiymati keshdan (3 ta) yoki `erp119_kv_history` dan; ega yozuvi egasining sessiyasi bilan `rpc/erp119_put`, xodim — `S.merge` → `erp119_put_staff`. Migratsiya yo'q.
- Bir yozuvni ikki tomon o'zgartirsa — endi maydonma-maydon birlashtiriladi (`merge3` va eski asosli `applyPatch`); bitta maydonni ikkalasi o'zgartirsa — yuborgan qurilmaniki.
- Testlar: `test-kv119` 21 (changes/patch, eski asosda birlashish, bitta yozuv maydonma-maydon, ega sessiyasi), `test-erp119` (maydon birlashuvi), `test-scope119` 20, `test-merge` — PASS.
- Mahalliy ikki qurilma sinovi (ega 5301 + xodim "kassir" 5302; real ERP, real `sync.js` va `kv119`, Supabase soxta): 300 mahsulot (120 KB); ega 1 mahsulot qo'shdi → yuklash 361 B, xodimga 346 B, xodim ekranida, `cost` yashirin — PASS; xodim haqiqiy POS orqali sotdi → `srerp_products` patch 422 B, egada qoldiq 49, tannarx saqlandi, audit birlashdi — PASS; ega P2 narxini o'zgartirdi, xodim bir vaqtda P2 ni sotdi → narx ham, qoldiq ham saqlandi (ega/server/xodim bir xil) — PASS (o'zgartirishdan oldin narx yo'qolgan edi — FAIL, tuzatildi); 25 s bo'sh turganda chip o'zgarmadi — PASS; xodimda POS'dan tashqari `db_set` rad etildi — PASS.
- NOT_RUN: haqiqiy Supabase/production'da admin+xodim parallel ish.

## 2026-12-07 — RU tugmasi ERP'ni qotirardi; til — qurilma sozlamasi

- Sabab (Avazbek xabari tasdiqlandi): RU rejimida til moduli `refresh()` har safar `<html lang/data-language>` ni shartsiz qayta yozardi; mavzu moduli (SRTheme116) shu atributlarni kuzatib, tugmasini `innerHTML` bilan qayta chizadi → `refresh` → … cheksiz sikl. Mahalliy qayta yaratildi: RU bosilgach 3000+ atribut yozuvi, 3 s taymer 14 s kechikdi (FAIL).
- Tuzatish: ERP patch `i18n-lang-guard` (`server/erp119.mjs`) — `lang`, `data-language`, `title` faqat qiymat o'zgarsa yoziladi. Sinov: RU bosildi → 2 ta yozuv, taymer 1002 ms, ekran ruscha, bo'limlar ochiladi — PASS.
- `erp119/sync.js`: `DEVICE_PREFERENCE` (`/^srerp_interface_language_v\d+$/`, eski `erp-page.js` dagidek) — yuborilmaydi, serverdan olinmaydi (Realtime, catch-up, boot), serverdan yuklashda qurilmadagi qiymat saqlanadi, server restore'ga kirmaydi. Sinov: serverda `ru` bor, yangi qurilma `uz` ochildi; RU tanlandi → serverga 0 yuborish; reload → `ru` saqlandi; xodim qurilmasi `uz`; mahsulot sinxroni ishlaydi — PASS.
- Bazadagi eski yozuvlar: `scripts/cleanup-erp119-language.sql` (deploy'dan keyin). Production: PASS — 9231507 deploy qilindi, 3 ta `ru` yozuvi o'chirildi, `left_over` 0.
- Testlar: `test-erp119` (patch + regex), `test-kv119` 21, `test-scope119` 20, `test-merge` — PASS.

## 2026-12-14 — Qaytarish: ikki oyna, Sotuvlar tarixi, Recovery quota

- Sabab (Avazbek xabari tasdiqlandi): `#modalReturn` (eski Bootstrap) ochilganda `show.bs.modal` → `openReturnModal()` → `Return101UI.openLegacy()` — ikki oyna birga. POS'dagi "Qaytarish" tugmasi va Sotuvlar tarixidagi eski qatorlarning "↩ Qaytarish" tugmasi (`legacyReturn`) shu yo'ldan ketardi. Yangi cheklar (`returnReceipt78`) to'g'ri edi.
- Tuzatish (`server/erp119.mjs`):
  - `return-modal-single` — eski oyna ko'rsatilmaydi (`preventDefault`), faqat `Return101UI`.
  - `return-sales-history` — `legacyReturn` `resolveSale` orqali chekni ochadi va mahsulot qatoriga fokus beradi. Klassik POS sotuvlarida `receiptId`/`lineId72` yo'q (faqat `orderId`), `resolveSale` ularni rad etadi; shunda Sotuvlar tarixining o'z modeli (chek va qator bog'lanishi) ishlatiladi. Bog'lanmagan sotuv — chek ro'yxati.
  - `return-journal-recover` / `return-journal-pack` — `return101Commit` jurnali (`srerp_returns_recovery_v101`) har kalitning eski va yangi to'liq nusxasini yozardi (quota). Endi: imzolar (uzunlik + hash) va faqat o'zgargan yozuvlar, ulardan faqat o'zgargan maydonlar (kalit tartibi bilan); aniq tiklanmasa — to'liq eski qiymat. Tiklash: joriy qiymat yangi imzoga mos bo'lsa eski qiymat qayta quriladi va eski imzo bilan tekshiriladi; boshqa holat — avvalgi "ziddiyat" xatosi. Eski formatdagi jurnal avvalgidek tiklanadi.
- `erp119/sync.js`: `srerp_returns_recovery_v101` qurilmada qoladi (`DEVICE_JOURNALS`) — boshqa qurilmaning ma'lumotini tiklab yubormasligi uchun serverga yuborilmaydi.
- Sinov (mahalliy, patchlangan ERP + stand-in server):
  - POS "Qaytarish" → 1 oyna, Bootstrap oynasi va backdrop yo'q — PASS.
  - Sotuvlar tarixi "↩ Qaytarish" (klassik POS sotuvi) → kerakli chek, qatorga fokus — PASS.
  - Qaytarish (choynak 1): ombor 9→10, `RETURN` harakati, sotuvda −15 000 qatori, chek "Qisman qaytarilgan", CEO savdo 30 000 / foyda 10 000, Buxgalteriya naqd tushum 30 000, serverga yetdi; jurnal o'chirildi va serverga yuborilmadi — PASS.
  - Quota: 1,5 MB mahsulot, ~400 ming belgi bo'sh joy. Avvalgi jurnal "exceeded the quota" bilan to'xtadi (hech narsa o'zgarmadi); yangi jurnal bilan qaytarish o'tdi (18→19). Jurnal 518 belgi (avval ~3 mln) — PASS.
  - Tiklash: yakunlanmagan jurnal + reload → qoldiq eski holatga qaytdi, jurnal o'chdi, xato banneri yo'q, server yangilandi — PASS.
  - Xodim: `pos.return` yo'q — oyna ochilmaydi, tugma yo'q, `return101` rad etadi; `pos.return` bor — qaytarish o'tdi (8→9), admin ekraniga jonli keldi — PASS.
- Testlar: `test-erp119` (patch nuqtalari, jurnal pack/tiklash/ziddiyat/buzilgan jurnal), `test-kv119` 21 — PASS.
- Production: NOT_RUN (deploy kutilmoqda). Real chek bilan qaytarish sinovi: NOT_RUN.
