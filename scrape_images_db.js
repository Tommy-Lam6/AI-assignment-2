import { chromium } from "playwright"; // 用 Playwright 控制瀏覽器
import db from "./db.js";               // 匯入資料庫設定

// 🧩 多組搜尋關鍵字
const keywords = [
  "人類 動漫角色 女性",
  "人形 動漫角色 魔法師",
  "人形 動漫角色 戰士",
  "人類 動漫角色 校園 制服",
  "人類 動漫角色 和服",
  "人類 動漫角色 現代",
  "人類 動漫角色 未來風",
  "人類 動漫角色 科幻"
];

// ✨ 統一的圖片過濾器：根據 keyword 自動判斷要保留嘅圖片
function isRelevantImage(altText, keyword) {
  const text = (altText + keyword).toLowerCase();

  // 👩‍🦰 女性類角色
  if (keyword.includes("女性") || keyword.includes("女")) {
    return (
      text.includes("女") ||
      text.includes("女性") ||
      text.includes("女孩") ||
      text.includes("girl") ||
      text.includes("woman") ||
      text.includes("lady") ||
      text.includes("female")
    );
  }

  // 🧙 魔法師／魔導士類角色
  if (keyword.includes("魔法") || keyword.includes("魔法師") || keyword.includes("wizard")) {
    return (
      text.includes("魔法") ||
      text.includes("wizard") ||
      text.includes("mage") ||
      text.includes("sorcerer") ||
      text.includes("魔導士")
    );
  }

  // ⚔️ 戰士類角色
  if (keyword.includes("戰士") || keyword.includes("fighter") || keyword.includes("warrior")) {
    return (
      text.includes("戰士") ||
      text.includes("fighter") ||
      text.includes("warrior") ||
      text.includes("劍士") ||
      text.includes("兵") ||
      text.includes("knight")
    );
  }

  // 🏫 校園制服類角色
  if (keyword.includes("校園") || keyword.includes("制服") || keyword.includes("學生")) {
    return (
      text.includes("校園") ||
      text.includes("制服") ||
      text.includes("學生") ||
      text.includes("school") ||
      text.includes("class") ||
      text.includes("student")
    );
  }

  // 👘 和服角色
  if (keyword.includes("和服") || keyword.includes("kimono")) {
    return (
      text.includes("和服") ||
      text.includes("kimono") ||
      text.includes("浴衣")
    );
  }

  // 🏙 現代風角色
  if (keyword.includes("現代") || keyword.includes("modern")) {
    return (
      text.includes("現代") ||
      text.includes("modern") ||
      text.includes("都市") ||
      text.includes("casual")
    );
  }

  // 🤖 未來風／科幻角色
  if (keyword.includes("未來") || keyword.includes("科幻") || keyword.includes("sci-fi")) {
    return (
      text.includes("未來") ||
      text.includes("未來風") ||
      text.includes("科幻") ||
      text.includes("sci-fi") ||
      text.includes("cyber") ||
      text.includes("robot") ||
      text.includes("mecha")
    );
  }

  // 🚫 如果唔符合以上任何分類，就直接略過
  return false;
}

// 🧠 抓取圖片連結
async function fetchImageLinks(keyword, maxImages = 400) {
  const browser = await chromium.launch({ headless: false }); // 開一個可見瀏覽器視窗
  const page = await browser.newPage();

  // Google 圖片搜尋網址
  const searchUrl = `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(keyword)}`;
  console.log(`🔍 搜尋中：「${keyword}」`);
  await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4000);

  // 建立插入語句
  const insert = db.prepare("INSERT OR IGNORE INTO images (keyword, url, alt) VALUES (?, ?, ?)");
  const imageSet = new Set(
    db.prepare("SELECT url FROM images WHERE keyword = ?").all(keyword).map(r => r.url)
  );

  let lastHeight = 0;
  let retries = 0;

  // 持續滾動直到達標或無新內容
  while (imageSet.size < maxImages && retries < 20) {
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(5000);

    const newImages = await page.$$eval("img", imgs =>
      imgs.map(img => ({
        src:
          img.getAttribute("src") ||
          img.getAttribute("data-src") ||
          img.getAttribute("data-iurl"),
        alt: img.alt || ""
      }))
    );

    // 🧩 新增過濾條件：只插入符合主題圖片
    for (const { src, alt } of newImages) {
      if (
        src &&
        src.startsWith("http") &&
        !imageSet.has(src) &&
        isRelevantImage(alt, keyword)
      ) {
        insert.run(keyword, src, alt);
        imageSet.add(src);
      }
    }

    console.log(`📸 ${keyword}：目前共 ${imageSet.size} 張`);

    const newHeight = await page.evaluate("document.body.scrollHeight");
    if (newHeight === lastHeight) {
      retries++;
      try {
        await page.click("input[value='顯示更多結果']");
        console.log("🔄 嘗試載入更多結果...");
      } catch {}
    } else {
      retries = 0;
    }
    lastHeight = newHeight;
  }

  console.log(`✅ 「${keyword}」共收集 ${imageSet.size} 張`);
  await browser.close();
}

// 🚀 主程式入口
async function main() {
  console.log("🚀 開始多關鍵字爬取動漫角色圖片（含主題過濾）...");
  for (const keyword of keywords) {
    try {
      await fetchImageLinks(keyword, 400);
    } catch (err) {
      console.error(`❌ 關鍵字 ${keyword} 抓取失敗：`, err.message);
    }
  }

  const total = db.prepare("SELECT COUNT(*) AS c FROM images").get().c;
  console.log(`🎉 所有關鍵字完成，共收集 ${total} 張圖片`);
}

main();
