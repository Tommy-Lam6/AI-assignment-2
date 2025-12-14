import fs from "fs-extra";
import axios from "axios";
import sharp from "sharp";
import db from "./db.js";

async function processAndSave(url, savePath) {
  try {
    const response = await axios.get(url, {
      responseType: "arraybuffer",
      timeout: 20000,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
      }
    });

    let image = sharp(response.data).resize({
      width: 500,
      height: 500,
      fit: "cover",
      position: "center"
    });

    let quality = 80;
    let buffer = await image.jpeg({ quality }).toBuffer();

    // 持續壓縮直至小於 50KB
    while (buffer.length > 50 * 1024 && quality > 30) {
      quality -= 5;
      buffer = await image.jpeg({ quality }).toBuffer();
    }

    await fs.outputFile(savePath, buffer);
    return true;
  } catch (err) {
    console.log(`❌ 下載失敗: ${url}`);
    return false;
  }
}

async function downloadBatch(keyword, batchSize = 500, delayMs = 100) {
  const outDir = `dataset/${keyword.replace(/\s+/g, "_")}`;
  await fs.ensureDir(outDir);

  // 找出 pending 圖片
  const pendingImages = db
    .prepare(`SELECT * FROM images WHERE keyword = ? AND (status IS NULL OR status = 'pending') LIMIT ?`)
    .all(keyword, batchSize);

  if (pendingImages.length === 0) {
    console.log(`⚠️ 沒有待下載圖片，請確認資料庫或重新爬取`);
    return;
  }

  const update = db.prepare("UPDATE images SET status = ?, local_path = ? WHERE id = ?");
  let count = 0;

  for (const img of pendingImages) {
    const filename = `${String(img.id).padStart(5, "0")}.jpg`;
    const savePath = `${outDir}/${filename}`;
    const ok = await processAndSave(img.url, savePath);

    if (ok) update.run("downloaded", savePath, img.id);
    else update.run("failed", null, img.id);

    count++;
    await new Promise(r => setTimeout(r, delayMs));
  }

  console.log(`✅ 已下載 ${count} 張圖片（${keyword}）`);
}

async function main() {
  // 下載所有關鍵字的圖片
  const keywords = db
    .prepare("SELECT DISTINCT keyword FROM images")
    .all()
    .map(r => r.keyword);

  console.log(`📦 將下載以下關鍵字圖片：`, keywords);

  for (const keyword of keywords) {
    await downloadBatch(keyword, 1000, 100); // 每批最多1000張
  }

  const total = db.prepare("SELECT COUNT(*) AS c FROM images WHERE status='downloaded'").get().c;
  console.log(`🎉 所有下載完成，共 ${total} 張圖片`);
}

main();
