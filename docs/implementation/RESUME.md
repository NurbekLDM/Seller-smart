# RESUME — ishni davom ettirish nuqtasi

**Oxirgi ishonchli checkpoint:** commit `41f17d7` (production), TASK-00 hujjatlari.

Davom ettirishdan oldin (prompt R3):

1. `STATUS.md`, `BASELINE.md`, `SCOPE.md` ni o'qing.
2. `git log --oneline -5` va serverda `git rev-parse HEAD` — `DEPLOY_COMMIT` bilan solishtiring.
3. `REVIEW` holatidagi tasklarni qaytadan yozmang — faqat dalil (test/hujjat) qo'shing.
4. Production bazaga eski backupni bosib yozmang; restore faqat yangi target/staging'da.

**Keyingi unblocked tasklar (ustuvorlik):**

| # | Task | Nega birinchi |
|---|---|---|
| 1 | TASK-21 (kichik fix) | Servis muddati Asia/Tashkent bo'yicha — bir necha qator, xavfi past |
| 2 | TASK-08 | Xodimga server tomonidan yopiq maydon/ombor berilmasligi — eng katta xavf |
| 3 | TASK-05 staging | TASK-39/40 (recover/rollback mashqi) uchun shart |
| 4 | TASK-15 / TASK-16 | Diet va Kartochka ma'lumotini serverga saqlash |
| 5 | TASK-02/03 | CODE_MAP va SERVER_AUDIT hujjatlari |

**MISSING_INPUTS:** N_TARGET, LATENCY_TARGET, RPO/RTO maqsadlari (foydalanuvchidan); staging uchun server resursi (alohida VPS yoki shu serverda alohida stack).
