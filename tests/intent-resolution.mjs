// تست واحد آفلاین الگوریتم resolveOrderIntent (درک نیت سفارش فارسی)
// منبع منو: D1 محلی (بدون تغییر داده) — اجرا: node tests/intent-resolution.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";

let serial = 0;
async function load(path, deps = {}) {
  const key = `__intent${serial++}`;
  globalThis[key] = deps;
  const source = stripTypeScriptTypes(await readFile(new URL("../" + path, import.meta.url), "utf8"), {
    mode: "transform",
  }).replace(/^import[\s\S]*?;\s*$/gm, "");
  const prefix = `const {${Object.keys(deps).join(",")}}=globalThis[${JSON.stringify(key)}];\n`;
  return import(
    "data:text/javascript;base64," + Buffer.from(prefix + source + `\n//# sourceURL=intent-${serial}.js`).toString("base64")
  );
}

// ---- منوی واقعی از D1 محلی (فقط خواندن) ----
const raw = execSync(
  `bunx wrangler d1 execute nakhl-db --local --json --command "SELECT m.id, m.name, m.isAvailable, c.name as catName FROM MenuItem m JOIN Category c ON c.id = m.categoryId ORDER BY c.sortOrder"`,
  { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" }
);
const db = JSON.parse(raw.slice(raw.indexOf("[")));
const items = db[0].results;
const categories = [];
for (const it of items) {
  let cat = categories.find((c) => c.name === it.catName);
  if (!cat) categories.push((cat = { id: "c" + categories.length, name: it.catName, items: [] }));
  cat.items.push({ id: it.id, name: it.name, isAvailable: !!it.isAvailable, isDrink: false });
}
assert.ok(categories.length >= 7, "منوی محلی باید بارگذاری شود");

const fa = await load("src/lib/fa.ts");
const parser = await load("src/lib/chat/parser.ts", fa);

const names = (arr) => arr.map((r) => `${r.item.name}×${r.quantity}`).join(" + ");

function check(label, message, expect) {
  const res = parser.resolveOrderIntent(message, categories);
  const got = names(res.resolved);
  const amb = res.ambiguous ? res.ambiguous.map((a) => a.item.name).join(" / ") : null;
  if (expect.kind === "ambiguous") {
    assert.equal(res.resolved.length, 0, `${label}: هیچ قلمی نباید اضافه شود`);
    assert.equal(res.ambiguous?.length ?? 0, expect.count, `${label}: باید ${expect.count} گزینهٔ رقیب شناسایی شود`);
  } else {
    // ترتیب resolve مهم نیست (هر دو قلم به سبد اضافه می‌شوند) — مقایسهٔ مجموعه‌ای
    const sortSet = (s) => s.split(" + ").sort().join(" + ");
    assert.equal(sortSet(got), sortSet(expect.items.join(" + ")), `${label} | پیام: «${message}»`);
    assert.ok(!res.ambiguous, `${label}: نباید ابهامی باشد`);
  }
  console.log(`PASS | ${label}`);
  console.log(`     «${message}» → ${got || "(هیچ)"}${amb ? ` | ابهام: ${amb}` : ""}`);
}

// ============ باگ‌های گزارش‌شدهٔ مالک ============
check("چلو جوجه — فقط جوجه‌کباب زعفرانی، نه هم‌ریشه‌ها", "من چلو جوجه میخوام", {
  items: ["جوجه‌کباب زعفرانی×1"],
});
check("یه نوشابه — تک‌قلم بدون اکو", "یه نوشابه", { items: ["نوشابه×1"] });
check("ابهام شربت — دو گزینهٔ هم‌توکن → هیچ‌کدام + سوال", "یه شربت", {
  kind: "ambiguous",
  count: 2,
});
check("۲ کباب کوبیده و ۱ دوغ — تعداد صحیح + بدون اقلام الکی", "۲ کباب کوبیده و ۱ دوغ", {
  items: ["کباب کوبیده×2", "دوغ محلی×1"],
});

// ============ سناریوهای تکمیلی ============
check("جوجه کباب — بدون اکو از کوبیده/بختیاری", "یه جوجه کباب لطفاً", { items: ["جوجه‌کباب زعفرانی×1"] });
check("خورشت قیمه (نکتهٔ دسته)", "یه خورشت قیمه بده", { items: ["قیمه‌سیب×1"] });
check("زرشک پلو با مرغ — بدون توقف‌واژه", "زرشک پلو با مرغ میخوام", { items: ["زرشک‌پلو با مرغ×1"] });
// سوال قیمت: resolver خام آیتم را می‌بیند (طبیعی)، اما deterministicParse هیچ اکشنی نمی‌سازد
{
  const res = parser.resolveOrderIntent("قیمت کباب کوبیده چنده؟", categories);
  assert.ok(res.resolved.length > 0, "resolver باید آیتم ذکرشده را ببیند");
  const det = parser.deterministicParse("قیمت کباب کوبیده چنده؟", "ORDERING", categories, { items: [] });
  assert.equal(det.actions.length, 0, "سوال قیمت هرگز نباید ADD_ITEM بدهد");
  console.log("PASS | قیمت = سوال، نه سفارش (deterministicParse بدون اکشن)");
}
check("دو تا کلمپه — تعداد قبل از نام", "دو تا کلمپه", { items: ["کلمپهٔ کرمانی×2"] });
check("موهیتو و سالاد — دو قلم مجزا", "یه موهیتو و یه سالاد شیرازی", {
  items: ["موهیتو×1", "سالاد شیرازی×1"],
});
check("کباب بختیاری — بدون اکو از کوبیده", "کباب بختیاری", { items: ["کباب بختیاری×1"] });
check("شله‌زرد با نیم‌فاصله", "دو تا شله زرد", { items: ["شله‌زرد×2"] });
check("فسنجان خالص", "یک فسنجان", { items: ["فسنجان×1"] });
check("باقالی پلو", "یه باقالی پلو", { items: ["باقالی‌پلو با گوشت×1"] });

// ---- پارسر قطعی: مسیر کامل deterministicParse برای پیام‌های کلیدی ----
{
  const det1 = parser.deterministicParse("من چلو جوجه میخوام", "ORDERING", categories, { items: [] });
  assert.equal(det1.actions.length, 1, "چلو جوجه باید دقیقاً یک ADD_ITEM بدهد");
  assert.equal(det1.actions[0].type, "ADD_ITEM");
  const detJoojeh = categories.flatMap((c) => c.items).find((i) => i.name === "جوجه‌کباب زعفرانی");
  assert.equal(det1.actions[0].itemId, detJoojeh.id, "آیتم باید جوجه‌کباب زعفرانی باشد");
  console.log("PASS | deterministicParse «چلو جوجه» → فقط جوجه‌کباب زعفرانی");
}
{
  const det2 = parser.deterministicParse("یه شربت", "ORDERING", categories, { items: [] });
  assert.equal(det2.actions.length, 0, "ابهام: هیچ اکشنی نباید ثبت شود");
  assert.ok(det2.reply && det2.reply.includes("کدوم"), "پاسخ باید سوال شفاف‌سازی باشد");
  assert.equal(det2.ambiguous?.length, 2, "دو گزینهٔ رقیب در ambiguous");
  console.log("PASS | deterministicParse «یه شربت» → سوال شفاف‌سازی، صفر اکشن");
}
{
  const det3 = parser.deterministicParse("دو تا کلمپه و یه دوغ محلی", "ORDERING", categories, { items: [] });
  assert.equal(det3.actions.length, 2);
  console.log("PASS | deterministicParse چندقلمی با تعداد صحیح");
}
{
  // حذف با ابهام — باید سوال بپرسد نه حذف هر دو
  const det4 = parser.deterministicParse("شربت رو حذف کن", "ORDERING", categories, {
    items: [
      { itemId: categories.flatMap((c) => c.items).find((i) => i.name === "شربت خاکشیر").id, quantity: 1 },
      { itemId: categories.flatMap((c) => c.items).find((i) => i.name === "کباب کوبیده").id, quantity: 2 },
    ],
  });
  assert.equal(det4.actions.length, 0, "حذف مبهم نباید اکشن بدهد");
  assert.ok(det4.reply?.includes("کدوم"), "باید بپرسد کدام شربت");
  console.log("PASS | حذف مبهم «شربت رو حذف کن» → سوال، نه حذف هر دو");
}

console.log("\n✓ ALL INTENT CHECKS PASSED");
