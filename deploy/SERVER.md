# SmartSeller: Supabase cloud → o'z serverimiz

Natija: bitta serverda **self-hosted Supabase** (ichida Postgres 17, Auth, PostgREST, Realtime)
va **SmartSeller sayti + /api**, oldida Caddy (HTTPS). Hammasi bitta domenda:
`https://DOMEN` — sayt, `https://DOMEN/auth/v1`, `/rest/v1`, `/realtime/v1` — Supabase API.
Postgres, Studio va gateway internetga ochilmaydi (faqat 127.0.0.1).

| Fayl | Vazifasi |
| --- | --- |
| `server/index.mjs` | Vercel o'rnini bosadi: `public/`, `vercel.json` sarlavhalari, `middleware.js` himoyasi, `/api/staff`, `/api/admin/users` |
| `deploy/install.sh` | Serverga Docker + Supabase o'rnatadi, `.env` ni sozlaydi, stackni ishga tushiradi |
| `deploy/docker-compose.smartseller.yml` | Supabase compose ustiga: `app` (Node) va `caddy` servislari |
| `deploy/Caddyfile` | HTTPS va marshrutlar |
| `deploy/migrate/dump.sh` | Cloud bazadan schema + ma'lumot + foydalanuvchilarni oladi |
| `deploy/migrate/restore.sh` | Yangi serverga bitta tranzaksiyada yuklaydi va qatorlar sonini solishtiradi |

## Talablar

- Ubuntu 22.04/24.04 (yoki Debian), kamida **4 GB RAM** (kam bo'lsa skript swap qo'shadi), 30 GB disk.
- Domen: A yozuvi server IP'siga qaratilgan bo'lsin, 80 va 443 portlar ochiq.

## 1. Serverni tayyorlash

```sh
ssh root@SERVER_IP
apt-get update && apt-get install -y git
git clone <repo-manzili> /opt/smartseller/app
sudo sh /opt/smartseller/app/deploy/install.sh --domain DOMEN --email admin@DOMEN
```

Tekshirish: `sh /opt/smartseller/supabase/run.sh status` — hamma servis `healthy`.
`https://DOMEN` login sahifasiga yo'naltirishi kerak (hali foydalanuvchi yo'q).

## 2. Ko'chirishdan oldin (muhim)

Supabase manzili o'zgarganda brauzer eski keshni, jumladan **yuborilmagan o'zgarishlarni**
o'chiradi. Shuning uchun:

1. Foydalanuvchilarga ~30 daqiqalik tanaffusni oldindan e'lon qiling (kechasi yaxshi).
2. Ko'chirish boshlanganda hamma ishni to'xtatsin, sinxron belgisi "Baza bilan ulangan" bo'lsin.

## 3. Ma'lumotni ko'chirish

Cloud parolini olish: Supabase dashboard → **Connect → Session pooler** connection string.
Serverda (parol buyruq tarixiga tushmasligi uchun faylga yozamiz):

```sh
cd /opt/smartseller/app
printf "SOURCE_DB_URL='%s'\n" 'postgresql://postgres.letiuzajzqejyndopwma:PAROL@HOST:5432/postgres' > deploy/migrate/.env
chmod 600 deploy/migrate/.env
sh deploy/migrate/dump.sh /root/sr-dump
cat /root/sr-dump/info.txt            # ko'rib chiqing
sudo sh deploy/migrate/restore.sh /root/sr-dump
```

`restore.sh` oxirida har bir jadval uchun `ok` chiqishi kerak. Xato bo'lsa hech narsa
yozilmaydi (bitta tranzaksiya) — xatoni ko'rib, qayta ishga tushirish mumkin.

## 4. Tekshirish

- Eski email/parol bilan kirish ishlaydi (parol xeshlari ko'chadi, hamma bir marta qayta kiradi).
- Ma'lumotlar joyida; ikki qurilmada o'zgarish bir-biriga yetib boradi (Realtime).
- `/admin` sahifasi foydalanuvchilar ro'yxatini ko'rsatadi; ERP "Xodimlar" ekranida xodim qo'shish ishlaydi.

## 5. Yakunlash

- Agar eski domen Vercel'da bo'lsa: domenning DNS yozuvini serverga o'tkazing, Vercel loyihasini to'xtating.
- Cloud Supabase loyihasini darhol o'chirmang — 1–2 hafta zaxira sifatida qoldiring.
- Dump papkasini o'chiring: `rm -rf /root/sr-dump deploy/migrate/.env` (ichida parol xeshlari bor).
- Zaxira: `/opt/smartseller/supabase/.env` (sirlar) va har kungi `pg_dump` — keyingi qadam.

## Yangilash

```sh
cd /opt/smartseller/app && git pull
sh /opt/smartseller/supabase/run.sh restart app
```

Studio (baza paneli): `ssh -L 8000:127.0.0.1:8000 root@SERVER_IP`, so'ng `http://localhost:8000`
(login/parol: `sh /opt/smartseller/supabase/run.sh secrets`).

## ERP 119.3 (erp.<domen>) — server bilan sinxron

ERP 119.3 endi o'z ma'lumotini serverda saqlaydi: kirish SellerSmart hisobi bilan
(email yoki xodim logini), har bir o'zgarish serverga yuboriladi, boshqa qurilmada
ochilganda ko'rinadi. Eski ERP (`sellersmart.uz/erp`) ga tegilmaydi: 119.3 alohida
jadvalda (`erp119_kv`), birinchi ochilishda eski ERP ma'lumoti unga bir marta nusxalanadi.

Birinchi marta yoqish (bir marta):

```sh
cd /opt/smartseller/app && git pull
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
  < supabase/2026-11-27-erp119-kv.sql
# "start" (docker compose up -d): app konteyneri yangi ERP119_HOST bilan qayta yaratiladi.
# "restart" bu yerda yetmaydi — u konteynerni eski sozlamasi bilan qayta yoqadi.
sh /opt/smartseller/supabase/run.sh start
sh /opt/smartseller/supabase/run.sh restart caddy
```

Qanday ishlaydi (batafsil: `erp119/sync.js`, `server/erp119.mjs`):

- Sahifa ochilishi: hisob tekshiriladi → serverdan ma'lumot yuklanadi → ERP ochiladi.
  Internet bo'lmasa, qurilmadagi oxirgi nusxa bilan ochiladi.
- Yozish: o'zgargan kalit ~1 soniyada serverga ketadi. Internet yo'q bo'lsa navbatda
  turadi (sahifa yopilsa ham), internet qaytganda o'zi yuboriladi.
- Ikki qurilma bir ro'yxatni o'zgartirsa (masalan, ikkalasi mahsulot qo'shsa), yozuvlar
  `id` bo'yicha birlashtiriladi. Bir yozuvni ikkalasi o'zgartirsa, maydonma-maydon
  birlashadi; bitta maydonni ikkalasi o'zgartirsa, oxirgi yuborgan qurilmaniki qoladi; eski qiymat `erp119_kv_history` da saqlanadi (har kalitga 10 ta).
- Pastki chap burchakdagi belgi holatni ko'rsatadi: "Serverda saqlangan",
  "Yuborilmoqda", "Internet yo'q — navbatda: N", yoki "Boshqa qurilmada o'zgarish bor —
  yangilash". Uni bossangiz: hozir yuborish, serverdan qayta yuklash, chiqish.
- Sinxronlanmaydi: asl import fayllari (faqat import qilingan qurilmada). Chat esa
  serverda (pastdagi bo'limga qarang).
- Asl 119.3 fayli (`releases/sellersmart-erp-119.3/`) o'zgartirilmaydi; server uni
  ochishda adapterni ulaydi. Yangi versiya kelsa, faylni almashtirib `npm run check`
  ni ishga tushiring: ulash nuqtalari topilmasa, test xato beradi.

## Servislar, xodimlar, chat va audit (2026-11-28)

Bir marta yoqish:

```sh
cd /opt/smartseller/app && git pull
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1   < supabase/2026-11-28-erp119-team.sql
# app konteyneri yangi APP_DOMAIN o'zgaruvchisi bilan qayta yaratiladi:
sh /opt/smartseller/supabase/run.sh start
sh /opt/smartseller/supabase/run.sh restart caddy
```

Migratsiyani qayta ishga tushirsa bo'ladi (ma'lumot o'chmaydi).

**Admin panel (`/admin`)**

- "Servislar" ustuni: har hisob uchun ERP / Analitika / Diet / Kartochka — holat
  (ochiq/bloklangan), boshlanish va tugash sanasi, izoh. Tugmani bosib o'zgartiriladi.
  "Standart qoida": ERP va Analitika — "Mahsulotlar" ustuni bo'yicha; Diet va
  Kartochka — yopiq.
- Xodim hisobi egasining servis muddatidan foydalanadi.
- "Audit jurnali": hisob yaratish/o'zgartirish/o'chirish, parol almashtirish (parolning
  o'zi yozilmaydi), servis ruxsati, xodimlar, ERP zaxiradan tiklash, servisga kirish.

**Foydalanuvchi kabineti (`/app.html`)** — "Mening servislarim": 4 ta servis, holati va
muddati, "Ochish" tugmasi.

**Kartochka Studio** endi parol bilan emas, SellerSmart hisobi bilan ochiladi: avval
`/admin` da hisobga "Kartochka" ni yoqing. Kirish `sr-svc` imzolangan cookie (12 soat)
orqali, ruxsat har daqiqada qayta tekshiriladi — bloklansa yoki muddat tugasa, ko'pi
bilan 1 daqiqada yopiladi. **Diet Seller** — `https://<domen>/diet` (shu qoida bilan).

**ERP 119.3 xodimlari**

- ERP ichida xodim qo'shilganda (egasi hisobidan) unga SellerSmart xodim hisobi
  avtomatik yaratiladi: login = ERP logini, parol = ERP da kiritilgan parol. Bloklansa,
  SellerSmart hisobi ham faolsiz qilinadi.
- Xodim `erp.<domen>` ga o'z logini bilan kiradi va ERP da **o'z roli va ruxsatlari**
  bilan ochiladi (admin bo'lib emas).
- Server himoyasi: xodim xodimlar ro'yxatini va maydon ruxsatlarini o'zgartira olmaydi,
  audit jurnaliga faqat qo'sha oladi (o'chira/qayta yoza olmaydi).

**Online chat** — serverda (`erp119_chat_state`, fayllar `erp119_chat_files`, 10 MB gacha:
PNG/JPG/WEBP/PDF/XLSX/CSV/TXT). Hamma qurilmada bir xil, yangi xabar boshqa qurilmaga
darhol keladi. Brauzerdagi eski chat birinchi ochilishda serverga bir marta ko'chiriladi.

**Zaxiradan tiklash** — ERP dagi "Server tiklash" endi haqiqiy: faqat egasi; eski
ma'lumot `erp119_kv_archive` ga saqlanadi; tiklangandan keyin boshqa qurilmalardagi
eski (yuborilmagan) o'zgarishlar serverga yozilmaydi — sahifa yangilashni so'raydi.

**Cheklov:** ERP ichidagi qator/maydon darajasidagi ruxsatlar (qaysi ombor, qaysi
ustun) brauzerda ERP o'zi tomonidan qo'llanadi. Server faqat yuqoridagi kalit darajasidagi
qoidalarni majburlaydi: texnik bilimli xodim REST orqali workspace ma'lumotini o'qiy oladi.

## Xodim ma'lumot doirasi serverda (TASK-08, 2026-11-30)

Endi xodim qurilmasi workspace'ni to'g'ridan-to'g'ri o'qimaydi: `erp119_kv` ni faqat
egasi o'qiydi, xodim esa `/api/erp119/pull|put|verify` orqali ishlaydi
(`server/kv119.mjs`). Server ERP ning o'z qoidalarini (`employees70Core`:
`projection`, `rowScope`, `accountingScope80`) ishlatadi (`server/scope119.mjs`):

- xodim faqat o'z ombori/do'koni/sotuvlari qatorlarini oladi;
- parol hash'lari, Uzum hisobotlari, AI markazi, analitika va boshqa yopiq kalitlar
  berilmaydi;
- yozishda yashirin qatorlar serverda saqlanib qoladi; doiradan tashqari qatorni
  o'zgartirish/qo'shish rad etiladi va audit'ga `erp.scope-refused` yoziladi;
- chegirmani tasdiqlovchi menejer paroli serverda tekshiriladi (daqiqasiga 10 urinish).

Bir marta yoqish (tartib muhim: avval kod, keyin migratsiya):

```sh
cd /opt/smartseller/app && git pull
sh /opt/smartseller/supabase/run.sh restart app  # kod volume orqali ulanadi: start emas, restart kerak
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1   < supabase/2026-11-30-erp119-scope.sql
```

Tekshirish: xodim bilan `erp.<domen>` ga kiring — ERP ochiladi, faqat o'z ombori
ko'rinadi. Eski sahifa ochiq qolgan xodim qurilmasi sahifani qayta yuklaguncha
yozolmaydi (`erp119-staff` xatosi) — bu kutilgan.

Cheklovlar: tannarx (cost) xodim qurilmasida qoladi — kassa uni chekda va "tannarxdan
past" tekshiruvida ishlatadi; uni yashirish sotuvni serverga ko'chirishni talab qiladi
(TASK-12). Xodimning analitika/Uzum IDB bazalari endi faqat o'sha qurilmada. Eski ERP
(`/erp.html`, `workspace_kv`) bu himoyaga kirmaydi.

### Xodim ERP 119.3 ga kira olmasa ("ro'yxatida ... loginli faol xodim yo'q")

Eski ERP (`/erp.html`) uchun yaratilgan xodim hisoblari faqat Supabase'da
(`profiles.erp_modules`) turadi; ERP 119.3 esa xodimni o'zining xodimlar ro'yxatidan
(`srerp_auth_users_v6`) shu login bilan izlaydi. Bunday hisoblar ko'chirilmagan —
ma'lumot yo'qolgan emas. Qaysilar ekanini ko'rish (faqat o'qiydi, parol/hash chiqarmaydi):

```sh
docker exec -i supabase-db psql -X -U supabase_admin -d postgres < scripts/diag-erp119-staff.sql
```

`in_erp119_list = f` bo'lgan har bir login uchun egasi ERP 119.3 → Xodimlar oynasida
**xuddi shu login** bilan xodim qo'shadi va rol/ombor/do'konni tanlaydi. Mavjud
SellerSmart hisobi qayta ishlatiladi (yangisi ochilmaydi); parol kiritilsa, hisob paroli
ham shunga o'zgaradi. Egasi ERP ni ochganda bunday loginlar sariq ogohlantirishda
ko'rsatiladi. Avtomatik yaratilmaydi: eski `erp_modules` 119.3 ruxsatlariga bir xil
mos kelmaydi, ruxsatni egasi tanlashi kerak.

`sr-auth: token refused ... status: 403` — brauzerda eskirgan yoki eski Supabase
loyihasidan qolgan sessiya. Server cookie'ni o'chirib, kirish sahifasiga yuboradi; qayta
kirish yetarli.

## Excel backup va brauzer xotirasi (2026-12-04)

- **ERP 119.3 da Excel'dan tiklash** endi server orqali ishlaydi (avval vendor kodi
  serverga ulangan rejimda Excel'ni butunlay rad etardi). Zaxira va ko'chirish → Excel
  faylni tanlang → "Serverda yangi ish maydoniga tiklash". ERP jadvallari almashadi;
  login, ruxsat, chat va analitika saqlanadi; eski baza `erp119_kv_archive` da qoladi,
  boshqa qurilmalar yangilanadi. Faqat egasi; ERP administrator paroli so'raladi.
  Eski v20 (parolli) va yangi (parolsiz) Excel fayllari ikkalasi qabul qilinadi —
  ulardagi login/parollar hech qachon tiklanmaydi.
- **Eski ERP (`/erp.html`) Excel tiklash**: parol sifatida endi SellerSmart hisobi paroli
  so'raladi (Supabase tekshiradi); fayl chegarasi 5 MB → 100 MB.
- **"exceeded the quota" (`srerp_analytics_parent_state`)**: Uzum Analitika holati ERP
  qurilmasiga endi yuklanmaydi (ERP 119.3 uni ishlatmaydi). Serverdagi nusxasi joyida.

Yangilash: `git pull` va `sh /opt/smartseller/supabase/run.sh restart app` (sahifa
patch'lari server kodida). Bazaga migratsiya kerak emas.

## Refresh xatosi va ikki sayt sessiyasi (2026-12-04)

- **"ERP ochilmadi … Avval eski yuborish navbatini ZIP zaxiraga saqlab…"** (login → refresh):
  ERP 119.3 analitika navbatini (`analytics91` `workspaces[].outbox`) "yuborilmagan amal"
  deb hisoblab ochilishni to'xtatardi. Bu navbatni faqat vendor analitika serveri
  bo'shatadi, SellerSmart'da u yo'q — navbat hech qachon bo'shamasdi. Tekshiruv olib
  tashlandi (patch `analytics-outbox-hydrate`, loader va ERP ichida). Eski
  `sr-kv-outbox*` va chat navbati tekshiruvi joyida qoldi.
- **sellersmart.uz va erp.sellersmart.uz bitta brauzerda**: bir saytdan chiqish
  (`signOut()`) foydalanuvchining barcha sessiyalarini bekor qilardi, ikkinchi sayt ham
  yopilardi. Endi `signOut({ scope: 'local' })` — faqat shu brauzer/sayt.

Yangilash: `git pull` va `sh /opt/smartseller/supabase/run.sh restart app`. Migratsiya kerak emas.

## Avtomatik jonli sinxron (2026-12-04)

- Boshqa qurilma (admin yoki xodim) saqlagan o'zgarish endi sahifani yangilamasdan
  keladi: Realtime xabaridan keyin faqat o'zgargan kalit yuklanadi (egasi —
  `erp119_kv`, xodim — `GET /api/erp119/pull?keys=[...]`, o'z doirasida), ERP
  xotirasiga yoziladi va ochiq ekran qayta chiziladi. Foydalanuvchi maydonga
  yozayotgan yoki oyna (modal) ochiq bo'lsa — ekran keyinroq yangilanadi, ma'lumot
  esa darhol joyida. Uxlab qolgan/uzilgan qurilma `erp119_head` dan yetishmagan
  o'zgarishlarni oladi (ko'rinishga qaytganda, internet qaytganda, har 2 daqiqada).
- Indikator: ERP analitika bazasi har ~8 soniyada o'zgarish e'lon qiladi; u endi
  "Yuborilmoqda" ko'rsatmaydi va daqiqasiga ko'pi bilan bir marta yuboriladi.
- Ikkala tomon bir kalitni bir vaqtda o'zgartirsa — avvalgidek yozuvma-yozuv
  birlashtiriladi (ustidan yozilmaydi).

Yangilash: `cd /opt/smartseller/app && git pull` va
`sh /opt/smartseller/supabase/run.sh restart app`. Migratsiya kerak emas.
Ochiq turgan ERP oynalarini bir marta yangilash kerak (yangi kod yuklanishi uchun).

## Faqat o'zgargan yozuvlar yuboriladi (2026-12-05)

- Ilgari bitta sotuv butun `srerp_products` ni (yuzlab KB) yuklab-yuborardi. Endi
  ikki tomonga ham faqat o'zgargan yozuvlar ketadi: `POST /api/erp119/patch` va
  `GET /api/erp119/changes` (ega ham, xodim ham app server orqali). Mahalliy sinovda
  120 KB ro'yxatda bitta mahsulot — ~0.4 KB.
- Ikki qurilma bitta yozuvni o'zgartirsa (masalan, admin narxni, kassir qoldiqni) —
  maydonma-maydon birlashtiriladi, ikkalasi ham saqlanadi.
- Eski kodli ochiq oyna buzilmaydi (eski yo'llar qolgan); server yangi yo'lni bilmasa
  (404), yangi kod eski yo'lga qaytadi.
- App server egasi ma'lumotini ham xotirada ushlaydi (oxirgi 3 ta eski qiymat bilan) —
  xotira biroz oshadi.

Yangilash: `cd /opt/smartseller/app && git pull` va
`sh /opt/smartseller/supabase/run.sh restart app`. Migratsiya kerak emas.

## RU tugmasi qotishi va til sozlamasi (2026-12-07)

- RU bosilganda ERP qotib qolardi (til va mavzu modullari bir-birini cheksiz
  chaqirardi). Tuzatildi: `server/erp119.mjs` patch `i18n-lang-guard`.
- Interfeys tili endi har qurilmaning o'z sozlamasi: serverga yuborilmaydi va
  serverdan olinmaydi (kassir rus tilini tanlasa, admin ekrani o'zgarmaydi).
- Yangilash: `cd /opt/smartseller/app && git pull` va
  `sh /opt/smartseller/supabase/run.sh restart app`. Keyin bazadagi eski til
  yozuvlarini o'chiring (biznes ma'lumotiga tegmaydi):

```
docker exec -i supabase-db psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < scripts/cleanup-erp119-language.sql
```

## Qaytarish oynasi va qaytarish xotirasi (2026-12-14)

- POS va Sotuvlar tarixidagi "Qaytarish" endi faqat bitta (yangi) oynani
  ochadi; Sotuvlar tarixidan bosilganda kerakli chek va mahsulot qatori
  o'zi ochiladi. Ruxsatlar o'zgarmagan (`pos.return`).
- Qaytarishning tiklash jurnali endi faqat o'zgargan maydonlarni saqlaydi:
  ko'p tarixli qurilmada "exceeded the quota" xatosi chiqmaydi. Jurnal
  qurilmada qoladi, serverga yuborilmaydi.
- Yangilash: `cd /opt/smartseller/app && git pull` va
  `sh /opt/smartseller/supabase/run.sh restart app`. Bazada hech narsa
  o'zgartirilmaydi.
