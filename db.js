import Database from "better-sqlite3";
import fs from "fs-extra";

await fs.ensureDir("data");

const db = new Database("data/images.db");

// 主圖片表
db.exec(`
CREATE TABLE IF NOT EXISTS images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  alt TEXT,
  status TEXT DEFAULT 'pending',
  local_path TEXT,
  tag1 TEXT,
  tag2 TEXT,
  is_relevant INTEGER DEFAULT 1,
  classified INTEGER DEFAULT 0
)
`);

// 檢查並添加新欄位（如果唔存在）
const columns = db.pragma("table_info(images)").map(col => col.name);
if (!columns.includes("tag1")) {
  db.exec(`ALTER TABLE images ADD COLUMN tag1 TEXT`);
}
if (!columns.includes("tag2")) {
  db.exec(`ALTER TABLE images ADD COLUMN tag2 TEXT`);
}
if (!columns.includes("is_relevant")) {
  db.exec(`ALTER TABLE images ADD COLUMN is_relevant INTEGER DEFAULT 1`);
}
if (!columns.includes("classified")) {
  db.exec(`ALTER TABLE images ADD COLUMN classified INTEGER DEFAULT 0`);
}

// 🆕 圖片有效性類型欄位
if (!columns.includes("validity_type")) {
  db.exec(`ALTER TABLE images ADD COLUMN validity_type TEXT DEFAULT 'pending'`);
  console.log("✅ 已添加 validity_type 欄位");
}

// 🆕 信心度欄位
if (!columns.includes("confidence")) {
  db.exec(`ALTER TABLE images ADD COLUMN confidence REAL DEFAULT 0`);
  console.log("✅ 已添加 confidence 欄位");
}

// 🆕 不合格圖片子分類欄位
if (!columns.includes("rejected_subtype")) {
  db.exec(`ALTER TABLE images ADD COLUMN rejected_subtype TEXT`);
  console.log("✅ 已添加 rejected_subtype 欄位");
}

// 🆕 多標籤欄位（最多 5 個標籤）
if (!columns.includes("tag3")) {
  db.exec(`ALTER TABLE images ADD COLUMN tag3 TEXT`);
}
if (!columns.includes("tag4")) {
  db.exec(`ALTER TABLE images ADD COLUMN tag4 TEXT`);
}
if (!columns.includes("tag5")) {
  db.exec(`ALTER TABLE images ADD COLUMN tag5 TEXT`);
}

// ===== 圖片有效性類型 =====
export const VALIDITY_TYPES = {
  ANIME_CHARACTER: "anime_character",  // ✅ 動漫角色圖（保留）
  REJECTED: "rejected",                // ❌ 不合格圖片
  PENDING: "pending"                   // 待分類
};

// ===== 不合格圖片子分類 =====
export const REJECTED_SUBTYPES = {
  LANDSCAPE: "landscape",              // 風景/背景無人物
  REAL_PHOTO: "real_photo",            // 真人照片
  TEXT_LOGO: "text_logo",              // 純文字/Logo
  TEXT_WITH_IMAGE: "text_with_image",  // 🆕 文字加圖片（有文字覆蓋）
  MULTIPLE_CHARS: "multiple_chars",    // 🆕 多人合照/男女合照
  BLURRY_DAMAGED: "blurry_damaged",    // 模糊/損壞
  GROUP_IMAGE: "group_image",          // 多角色群圖
  LOW_QUALITY: "low_quality",          // 🆕 低質素圖片
  OTHER: "other"                       // 其他不合格
};

// ===== 簡化標籤系統 v10 =====
// 約 28 個標籤，7 大類別
// 每張圖最多分配 5 個標籤

export const TAG_CATEGORIES = {
  // 一、構圖（4 項）
  composition: {
    name: "構圖",
    tags: ["大頭", "半身", "全身", "動態姿勢"]
  },
  
  // 二、外觀（6 項）
  appearance: {
    name: "外觀",
    tags: ["短髮", "長髮", "雙馬尾", "眼鏡", "獸耳", "尾巴"]
  },
  
  // 三、角色類型（6 項）
  character: {
    name: "角色類型",
    tags: ["男", "女", "小孩", "青年", "中年", "獸人"]
  },
  
  // 四、服裝（5 項）
  clothing: {
    name: "服裝",
    tags: ["制服", "日常服", "泳裝", "和服", "特殊服"]
  },
  
  // 五、場景（4 項）
  scene: {
    name: "場景",
    tags: ["室內", "室外", "城市/街道", "奇幻場景"]
  },
  
  // 六、髮色（6 項）
  hairColor: {
    name: "髮色",
    tags: ["黑髮", "棕髮", "金髮", "紅髮", "彩髮", "白髮"]
  },
  
  // 七、主色調（3 項）
  colorTone: {
    name: "主色調",
    tags: ["暖色調", "冷色調", "混合色調"]
  }
};

// 生成所有有效標籤列表
export const VALID_TAGS = Object.values(TAG_CATEGORIES).flatMap(cat => cat.tags);

export default db;