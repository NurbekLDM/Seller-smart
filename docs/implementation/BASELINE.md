# BASELINE — o'zgarishdan oldingi holat (TASK-00)

Regressiya (TASK-37) shu ro'yxat bo'yicha tekshiriladi. Sana: 30.11.2026, commit `41f17d7`.

## Muhit

| Manzil | Nima ishlaydi |
|---|---|
| `https://sellersmart.uz` | Asosiy ilova (Uzum Analitika `/`, ERP `/erp.html`), `/login.html`, `/admin.html`, `/app.html` (Mening servislarim), `/diet` (gate bilan) |
| `https://www.sellersmart.uz` | 301 → `https://sellersmart.uz{uri}` |
| `https://erp.sellersmart.uz` | SellerSmart ERP 119.3, server saqlash (`erp119/sync.js`) |
| `https://kartochka.sellersmart.uz` | Kartochka Studio (forward_auth `service=kartochka`) |
| `/healthz` | 200 |

Ma'lumot (migratsiyadan keyin): 35 hisob (auth.users/identities), 35 profil, 1 admin, barcha `counts.tsv` jadvallari manba bilan teng.

## Mavjud funksiyalar (saqlanishi shart)

**Asosiy ilova / Uzum Analitika:** login (email yoki xodim logini), mahsulotlar bo'yicha analitika, Excel import/export, hisobotlar, `workspace_kv` sinxronlash (bir nechta qurilma), yuborilmagan o'zgarishlar ogohlantirishi (`?unsaved=1`).

**ERP (`/erp.html` va ERP 119.3):** POS/savdo, ombor va WMS (zona/yacheyka), moliya, qarzdorlik, mijozlar bazasi, xodimlar va modul ruxsatlari, online chat (xonalar, vazifalar, fayllar), zaxira ZIP va "Server tiklash", dark mode.

**Admin (`/admin.html`):** hisob yaratish/tahrirlash/bloklash, muddat, mahsulotlar, 4 servis grant (boshlanish/tugash/blok), Audit jurnali.

**Servislar:** Kartochka Studio (rasm/matn generatsiya, eksport), Diet Seller (darslar, testlar, progress — brauzerda).

## Mavjud testlar

| Buyruq | Qamrov |
|---|---|
| `node scripts/test-merge.mjs` | workspace-store merge qoidalari |
| `node scripts/test-erp119.mjs` | ERP 119.3 provider/server oqimi |
| `node scripts/check-csp-origins.mjs` | CSP manzillari |
| `python -m pytest kartochka-studio/tests` | Kartochka rasm dizayni, variantlar |

Lokal integratsiya stack (fake GoTrue + HTTP testlar) e2caf3a uchun ishlatilgan, lekin repoga kiritilmagan — TASK-18/25/35 da repoga qo'shish kerak.

## Zaxiralar

- `/root/sr-dump` — cloud'dan to'liq dump (schema, data-public, auth CSV, counts.tsv). 1–2 hafta saqlanadi.
- `/root/kv-before-159dokon.csv` — 159dokon workspace_kv nusxasi.
- Eski Supabase Cloud loyihasi — o'chirilmagan.
