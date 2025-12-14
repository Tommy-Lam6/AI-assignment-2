/**
 * 🌐 Express 伺服器
 * 圖片分類管理網站
 */

import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import db, { VALID_TAGS, VALIDITY_TYPES, REJECTED_SUBTYPES, TAG_CATEGORIES } from "./db.js";
import { classifyImage } from "./classifier.js";
import fs from "fs-extra";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 9000;

app.use(express.json());
app.use(express.static("public"));
app.use("/dataset", express.static("dataset"));

// ===== API 路由 =====

// 🆕 測試單張圖片分類
app.get("/api/test-classify/:id", async (req, res) => {
  try {
    const img = db.prepare("SELECT * FROM images WHERE id = ?").get(req.params.id);
    if (!img) return res.status(404).json({ error: "圖片不存在" });
    
    const result = await classifyImage(img.local_path, img.keyword || "");
    res.json({
      id: img.id,
      keyword: img.keyword,
      path: img.local_path,
      result
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 獲取統計數據
app.get("/api/stats", (req, res) => {
  const stats = db.prepare(`
    SELECT 
      COUNT(*) as total,
      SUM(CASE WHEN status = 'downloaded' THEN 1 ELSE 0 END) as downloaded,
      SUM(CASE WHEN classified = 1 THEN 1 ELSE 0 END) as classified,
      SUM(CASE WHEN is_relevant = 1 AND classified = 1 THEN 1 ELSE 0 END) as relevant,
      SUM(CASE WHEN is_relevant = 0 THEN 1 ELSE 0 END) as rejected
    FROM images
  `).get();
  
  // 各有效性類型統計（只有 anime_character 同 rejected）
  const validityStats = {};
  for (const type of Object.values(VALIDITY_TYPES)) {
    const count = db.prepare(`
      SELECT COUNT(*) as count FROM images WHERE validity_type = ?
    `).get(type).count;
    validityStats[type] = count;
  }
  
  // 不合格圖片子分類統計
  const rejectedSubtypeStats = {};
  for (const subtype of Object.values(REJECTED_SUBTYPES)) {
    const count = db.prepare(`
      SELECT COUNT(*) as count FROM images WHERE rejected_subtype = ?
    `).get(subtype).count;
    rejectedSubtypeStats[subtype] = count;
  }
  
  // 各標籤統計
  const tagStats = {};
  for (const tag of VALID_TAGS) {
    const count = db.prepare(`
      SELECT COUNT(*) as count FROM images 
      WHERE (tag1 = ? OR tag2 = ? OR tag3 = ? OR tag4 = ? OR tag5 = ?) AND is_relevant = 1
    `).get(tag, tag, tag, tag, tag).count;
    tagStats[tag] = count;
  }
  
  // 各關鍵字統計
  const keywordStats = db.prepare(`
    SELECT keyword, COUNT(*) as count 
    FROM images 
    WHERE status = 'downloaded'
    GROUP BY keyword
  `).all();
  
  res.json({ 
    ...stats, 
    tagStats, 
    keywordStats, 
    validTags: VALID_TAGS,
    tagCategories: TAG_CATEGORIES,
    validityTypes: VALIDITY_TYPES,
    validityStats,
    rejectedSubtypes: REJECTED_SUBTYPES,
    rejectedSubtypeStats
  });
});

// 獲取圖片列表（分頁）
app.get("/api/images", (req, res) => {
  const { page = 1, limit = 50, filter = "all", tag = "", keyword = "", validityType = "", rejectedSubtype = "" } = req.query;
  const offset = (page - 1) * limit;
  
  let whereClause = "WHERE status = 'downloaded'";
  const params = [];
  
  if (filter === "classified") {
    whereClause += " AND classified = 1";
  } else if (filter === "unclassified") {
    whereClause += " AND classified = 0";
  } else if (filter === "relevant") {
    whereClause += " AND is_relevant = 1 AND classified = 1";
  } else if (filter === "rejected") {
    whereClause += " AND is_relevant = 0";
  }
  
  if (tag) {
    whereClause += " AND (tag1 = ? OR tag2 = ? OR tag3 = ? OR tag4 = ? OR tag5 = ?)";
    params.push(tag, tag, tag, tag, tag);
  }
  
  if (keyword) {
    whereClause += " AND keyword = ?";
    params.push(keyword);
  }
  
  if (validityType) {
    whereClause += " AND validity_type = ?";
    params.push(validityType);
  }
  
  // 🆕 支援不合格子分類篩選
  if (rejectedSubtype) {
    whereClause += " AND rejected_subtype = ?";
    params.push(rejectedSubtype);
  }
  
  const total = db.prepare(`SELECT COUNT(*) as count FROM images ${whereClause}`).get(...params).count;
  const images = db.prepare(`
    SELECT id, keyword, local_path, tag1, tag2, tag3, tag4, tag5, is_relevant, classified, validity_type, confidence, rejected_subtype
    FROM images ${whereClause}
    ORDER BY id
    LIMIT ? OFFSET ?
  `).all(...params, parseInt(limit), parseInt(offset));
  
  res.json({ 
    images, 
    total, 
    page: parseInt(page), 
    totalPages: Math.ceil(total / limit) 
  });
});

// 🆕 實時分類（SSE 串流）
app.get("/api/classify-stream", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  
  const sendEvent = (data) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  
  // 獲取所有未分類圖片
  const images = db.prepare(`
    SELECT id, local_path, keyword FROM images 
    WHERE status = 'downloaded' AND classified = 0 AND local_path IS NOT NULL
  `).all();
  
  if (images.length === 0) {
    sendEvent({ type: "complete", message: "所有圖片已分類完成", processed: 0 });
    res.end();
    return;
  }
  
  const total = images.length;
  sendEvent({ type: "start", total, message: `開始分類 ${total} 張圖片` });
  
  const updateStmt = db.prepare(`
    UPDATE images SET tag1 = ?, tag2 = ?, tag3 = ?, tag4 = ?, tag5 = ?, is_relevant = ?, classified = 1, validity_type = ?, confidence = ?, rejected_subtype = ? WHERE id = ?
  `);
  
  let processed = 0;
  let relevant = 0;
  const tagCount = {};
  const validityCount = {};
  
  for (const img of images) {
    try {
      const result = await classifyImage(img.local_path, img.keyword || "");
      const tags = result.tags || [];
      const validityType = result.validityType || "anime_character";
      const confidence = result.confidence || 0;
      const rejectedSubtype = result.rejectedSubtype || null;
      const isRelevant = (validityType === "anime_character") ? 1 : 0;
      
      updateStmt.run(
        tags[0] || null, tags[1] || null, tags[2] || null, tags[3] || null, tags[4] || null,
        isRelevant, validityType, confidence, rejectedSubtype, img.id
      );
      
      processed++;
      if (isRelevant) relevant++;
      
      // 統計標籤
      for (const tag of tags) {
        tagCount[tag] = (tagCount[tag] || 0) + 1;
      }
      validityCount[validityType] = (validityCount[validityType] || 0) + 1;
      
      // 每處理一張就發送進度
      sendEvent({
        type: "progress",
        processed,
        total,
        relevant,
        rejected: processed - relevant,
        percent: Math.round((processed / total) * 100),
        current: {
          id: img.id,
          keyword: img.keyword,
          tags,
          isRelevant
        },
        tagCount,
        validityCount
      });
      
    } catch (err) {
      console.error(`分類失敗 (ID: ${img.id}):`, err.message);
      sendEvent({ type: "error", id: img.id, message: err.message });
    }
  }
  
  sendEvent({
    type: "complete",
    message: `已分類 ${processed} 張圖片`,
    processed,
    relevant,
    rejected: processed - relevant,
    tagCount,
    validityCount
  });
  
  res.end();
});

// 執行自動分類（批次，非串流版）
app.post("/api/classify", async (req, res) => {
  const batchSize = req.body?.batchSize || 100;
  
  // 🔧 修復：加入 keyword 欄位
  const images = db.prepare(`
    SELECT id, local_path, keyword FROM images 
    WHERE status = 'downloaded' AND classified = 0 AND local_path IS NOT NULL
    LIMIT ?
  `).all(batchSize);
  
  if (images.length === 0) {
    return res.json({ message: "所有圖片已分類完成", processed: 0 });
  }
  
  const updateStmt = db.prepare(`
    UPDATE images SET tag1 = ?, tag2 = ?, tag3 = ?, tag4 = ?, tag5 = ?, is_relevant = ?, classified = 1, validity_type = ?, confidence = ?, rejected_subtype = ? WHERE id = ?
  `);
  
  let processed = 0;
  let relevant = 0;
  const validityCount = {};
  const rejectedSubtypeCount = {};
  
  for (const img of images) {
    try {
      // 🆕 傳遞關鍵字（資料夾名稱）給分類器
      const result = await classifyImage(img.local_path, img.keyword || "");
      const tag1 = result.tags[0] || null;
      const tag2 = result.tags[1] || null;
      const tag3 = result.tags[2] || null;
      const tag4 = result.tags[3] || null;
      const tag5 = result.tags[4] || null;
      const validityType = result.validityType || "anime_character";
      const confidence = result.confidence || 0;
      const rejectedSubtype = result.rejectedSubtype || null;
      
      // 判斷係咪相關圖片：只有 anime_character 保留
      const isRelevant = (validityType === "anime_character") ? 1 : 0;
      
      updateStmt.run(tag1, tag2, tag3, tag4, tag5, isRelevant, validityType, confidence, rejectedSubtype, img.id);
      processed++;
      if (isRelevant) relevant++;
      
      // 統計有效性類型
      validityCount[validityType] = (validityCount[validityType] || 0) + 1;
      
      // 統計不合格子分類
      if (rejectedSubtype) {
        rejectedSubtypeCount[rejectedSubtype] = (rejectedSubtypeCount[rejectedSubtype] || 0) + 1;
      }
    } catch (err) {
      console.error(`分類失敗 (ID: ${img.id}):`, err.message);
    }
  }
  
  res.json({ 
    message: `已分類 ${processed} 張圖片`,
    processed,
    relevant,
    rejected: processed - relevant,
    validityCount,
    rejectedSubtypeCount
  });
});

// 手動更新圖片標籤
app.put("/api/images/:id", (req, res) => {
  const { id } = req.params;
  const { tag1, tag2, tag3, tag4, tag5, is_relevant } = req.body;
  
  db.prepare(`
    UPDATE images SET tag1 = ?, tag2 = ?, tag3 = ?, tag4 = ?, tag5 = ?, is_relevant = ?, classified = 1 WHERE id = ?
  `).run(tag1 || null, tag2 || null, tag3 || null, tag4 || null, tag5 || null, is_relevant ? 1 : 0, id);
  
  res.json({ success: true });
});

// 執行清理（移動 rejected 圖片）
app.post("/api/cleanup", async (req, res) => {
  const rejectedImages = db.prepare(`
    SELECT id, local_path, keyword FROM images 
    WHERE is_relevant = 0 AND local_path IS NOT NULL AND status = 'downloaded'
  `).all();
  
  if (rejectedImages.length === 0) {
    return res.json({ message: "沒有需要清理的圖片", moved: 0 });
  }
  
  await fs.ensureDir("rejected");
  
  let moved = 0;
  const updateStmt = db.prepare(`UPDATE images SET status = 'rejected' WHERE id = ?`);
  
  for (const img of rejectedImages) {
    try {
      if (await fs.pathExists(img.local_path)) {
        const filename = path.basename(img.local_path);
        const destFolder = path.join("rejected", img.keyword.replace(/\s+/g, "_"));
        await fs.ensureDir(destFolder);
        
        const destPath = path.join(destFolder, filename);
        await fs.move(img.local_path, destPath, { overwrite: true });
        updateStmt.run(img.id);
        moved++;
      }
    } catch (err) {
      console.error(`移動失敗 (${img.local_path}):`, err.message);
    }
  }
  
  res.json({ message: `已移動 ${moved} 張圖片到 rejected 資料夾`, moved });
});

// 重置分類
app.post("/api/reset", (req, res) => {
  db.prepare(`UPDATE images SET tag1 = NULL, tag2 = NULL, tag3 = NULL, tag4 = NULL, tag5 = NULL, is_relevant = 1, classified = 0, validity_type = NULL, confidence = NULL, rejected_subtype = NULL`).run();
  res.json({ success: true, message: "已重置所有分類" });
});

// ===== 啟動伺服器 =====

// 🆕 啟動時自動 reset，確保每次開 server 都係未分類狀態
db.prepare(`UPDATE images SET tag1 = NULL, tag2 = NULL, tag3 = NULL, tag4 = NULL, tag5 = NULL, is_relevant = 1, classified = 0, validity_type = NULL, confidence = NULL, rejected_subtype = NULL`).run();
console.log("🔄 已重置所有分類（啟動時自動執行）");

app.listen(PORT, () => {
  console.log(`\n🚀 伺服器已啟動: http://localhost:${PORT}`);
  console.log(`📊 API 端點:`);
  console.log(`   GET  /api/stats     - 獲取統計`);
  console.log(`   GET  /api/images    - 獲取圖片列表`);
  console.log(`   POST /api/classify  - 執行自動分類`);
  console.log(`   POST /api/cleanup   - 清理 rejected 圖片`);
  console.log(`   PUT  /api/images/:id - 更新圖片標籤\n`);
});
