/**
 * 🎨 圖片分類器 v9 - 簡化版
 * 
 * 7 大類別，約 30 個標籤：
 * 1. 構圖：大頭/近景、半身、全身/群體
 * 2. 外觀：短髮、長髮、雙馬尾、眼鏡、鬍鬚、小孩、成人、獸耳、尾巴
 * 3. 角色：男、女、幼年、青年、中年、可愛、酷、性感、人類、獸人
 * 4. 服裝：制服、日常服、泳裝、和服、戰鬥/奇幻
 * 5. 場景：室內、室外、城市/街道、奇幻場景
 * 6. 物件：武器、配件、寵物/動物
 * 7. 顏色：深色髮、淺色髮、多色髮、暖色調、冷色調、單色調、高對比、低對比
 */

import sharp from "sharp";
import { VALID_TAGS, TAG_CATEGORIES, VALIDITY_TYPES, REJECTED_SUBTYPES } from "./db.js";

/**
 * 關鍵字映射表 v10
 */
const KEYWORD_TAG_MAP = {
  "女性": ["女"],
  "男性": ["男"],
  "女": ["女"],
  "男": ["男"],
  "和服": ["和服"],
  "制服": ["制服"],
  "校園": ["制服"],
  "泳裝": ["泳裝"],
  "戰士": ["特殊服"],
  "魔法師": ["特殊服"],
  "奇幻": ["特殊服", "奇幻場景"],
  "未來風": ["特殊服"],
  "科幻": ["特殊服"],
  "現代": ["日常服"],
  "幼年": ["小孩"],
  "小孩": ["小孩"],
  "青年": ["青年"],
  "成年": ["青年"],
  "中年": ["中年"]
};

/**
 * 主分類函數
 */
export async function classifyImage(imagePath, keyword = "") {
  try {
    const features = await extractFeatures(imagePath);
    const validity = determineValidity(features);
    
    let tags = [];
    if (validity.isValid) {
      tags = assignTags(features, keyword);
    }
    
    return {
      tags,
      validityType: validity.type,
      rejectedSubtype: validity.rejectedSubtype,
      confidence: validity.confidence,
      reason: validity.reason
    };
  } catch (error) {
    console.error(`分類錯誤 ${imagePath}:`, error.message);
    return {
      tags: [],
      validityType: "rejected",
      rejectedSubtype: "blurry_damaged",
      confidence: 0,
      reason: "處理錯誤"
    };
  }
}

/**
 * 提取圖片特徵
 */
async function extractFeatures(imagePath) {
  const img = sharp(imagePath);
  const metadata = await img.metadata();
  const { width, height } = metadata;
  
  const resized = await img
    .resize(100, 100, { fit: "fill" })
    .raw()
    .toBuffer();
  
  const pixels = [];
  for (let i = 0; i < resized.length; i += 3) {
    pixels.push({
      r: resized[i],
      g: resized[i + 1],
      b: resized[i + 2]
    });
  }
  
  // 基本統計
  let totalR = 0, totalG = 0, totalB = 0;
  let skinCount = 0, darkCount = 0, brightCount = 0;
  let totalSaturation = 0;
  
  // 區域分析
  const regions = {
    top: { skin: 0, dark: 0, total: 0 },
    middle: { skin: 0, dark: 0, total: 0 },
    bottom: { skin: 0, dark: 0, total: 0 },
    left: { dark: 0, total: 0 },
    right: { dark: 0, total: 0 },
    topCenter: { skin: 0, total: 0 },
    center: { skin: 0, colorful: 0, total: 0 }  // 🆕 中心區域
  };
  
  // 髮色區域（頂部）
  let hairColors = { dark: 0, light: 0, colorful: 0, total: 0 };
  
  // 顏色統計
  let warmColors = 0, coolColors = 0;
  
  // 🆕 顏色多樣性 - 用於檢測文字/Logo
  const colorBuckets = new Set();
  
  // 🆕 邊緣檢測 - 文字通常有好多邊緣
  let edgeCount = 0;
  
  // 🆕 白色/純色背景檢測
  let whiteCount = 0;
  let grayCount = 0;
  
  for (let i = 0; i < pixels.length; i++) {
    const { r, g, b } = pixels[i];
    const x = i % 100;
    const y = Math.floor(i / 100);
    
    totalR += r;
    totalG += g;
    totalB += b;
    
    const brightness = (r + g + b) / 3;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const saturation = max === 0 ? 0 : (max - min) / max;
    totalSaturation += saturation;
    
    // 膚色（包括深色皮膚）
    const isSkin = isAnimeSkinColor(r, g, b);
    if (isSkin) skinCount++;
    
    // 亮度
    if (brightness < 60) darkCount++;
    if (brightness > 200) brightCount++;
    
    // 🆕 白色/灰色背景
    if (brightness > 240 && saturation < 0.1) whiteCount++;
    if (saturation < 0.08 && brightness > 100 && brightness < 200) grayCount++;
    
    // 暖色/冷色
    if (r > b + 30) warmColors++;
    if (b > r + 30) coolColors++;
    
    // 🆕 顏色分桶（用於多樣性）
    const colorBucket = `${Math.floor(r/32)}-${Math.floor(g/32)}-${Math.floor(b/32)}`;
    colorBuckets.add(colorBucket);
    
    // 🆕 簡單邊緣檢測（與相鄰像素比較）
    if (x > 0) {
      const prevPixel = pixels[i - 1];
      const diff = Math.abs(r - prevPixel.r) + Math.abs(g - prevPixel.g) + Math.abs(b - prevPixel.b);
      if (diff > 100) edgeCount++;
    }
    
    // 區域分析
    if (y < 33) {
      regions.top.total++;
      if (isSkin) regions.top.skin++;
      if (brightness < 80) regions.top.dark++;
      
      // 髮色分析
      hairColors.total++;
      if (brightness < 60 && saturation < 0.3) hairColors.dark++;
      else if (brightness > 180 && saturation < 0.4) hairColors.light++;
      else if (saturation > 0.5) hairColors.colorful++;
    } else if (y < 66) {
      regions.middle.total++;
      if (isSkin) regions.middle.skin++;
      if (brightness < 80) regions.middle.dark++;
    } else {
      regions.bottom.total++;
      if (isSkin) regions.bottom.skin++;
      if (brightness < 80) regions.bottom.dark++;
    }
    
    if (x < 33) {
      regions.left.total++;
      if (brightness < 80) regions.left.dark++;
    } else if (x > 66) {
      regions.right.total++;
      if (brightness < 80) regions.right.dark++;
    }
    
    if (y < 40 && x > 25 && x < 75) {
      regions.topCenter.total++;
      if (isSkin) regions.topCenter.skin++;
    }
    
    // 🆕 中心區域分析（大頭照特徵）
    if (x > 20 && x < 80 && y > 15 && y < 75) {
      regions.center.total++;
      if (isSkin) regions.center.skin++;
      if (saturation > 0.3) regions.center.colorful++;
    }
  }
  
  const total = pixels.length;
  const avgBrightness = (totalR + totalG + totalB) / (3 * total);
  const avgSaturation = totalSaturation / total;
  
  return {
    width, height,
    avgBrightness,
    avgSaturation,
    skinRatio: skinCount / total,
    darkRatio: darkCount / total,
    brightRatio: brightCount / total,
    warmRatio: warmColors / total,
    coolRatio: coolColors / total,
    // 🆕 新特徵
    colorDiversity: colorBuckets.size,  // 顏色多樣性（文字通常少於 50）
    edgeRatio: edgeCount / total,       // 邊緣比例（文字通常 > 0.15）
    whiteRatio: whiteCount / total,     // 白色背景比例
    grayRatio: grayCount / total,       // 灰色比例
    regions: {
      topSkinRatio: regions.top.skin / regions.top.total,
      topDarkRatio: regions.top.dark / regions.top.total,
      middleSkinRatio: regions.middle.skin / regions.middle.total,
      middleDarkRatio: regions.middle.dark / regions.middle.total,
      bottomSkinRatio: regions.bottom.skin / regions.bottom.total,
      bottomDarkRatio: regions.bottom.dark / regions.bottom.total,
      leftDarkRatio: regions.left.dark / regions.left.total,
      rightDarkRatio: regions.right.dark / regions.right.total,
      topCenterSkinRatio: regions.topCenter.skin / regions.topCenter.total,
      // 🆕 中心區域
      centerSkinRatio: regions.center.skin / regions.center.total,
      centerColorfulRatio: regions.center.colorful / regions.center.total
    },
    hairColors: {
      darkRatio: hairColors.dark / hairColors.total,
      lightRatio: hairColors.light / hairColors.total,
      colorfulRatio: hairColors.colorful / hairColors.total
    },
    contrast: Math.abs(brightCount - darkCount) / total
  };
}

/**
 * 判斷有效性（v11 - 嚴格前置過濾）
 * 
 * 目標：確保合格圖片冇混入垃圾
 * 過濾：Logo、純文字、Banner、低質素、AI殘影、真人照
 */
function determineValidity(f) {
  
  // ===== 前置過濾 1：純 Logo/文字圖 =====
  // 特徵：無膚色、低顏色多樣性、可能有白色背景
  const isPureLogo = (
    f.skinRatio < 0.03 && (
      (f.avgSaturation < 0.3 && f.colorDiversity < 80) ||
      (f.whiteRatio > 0.05) ||
      (f.edgeRatio < 0.07 && f.colorDiversity < 100) ||
      (f.colorDiversity < 60) ||
      (f.grayRatio > 0.15)  // 灰色背景
    )
  );
  
  if (isPureLogo) {
    return {
      isValid: false,
      type: "rejected",
      rejectedSubtype: "text_logo",
      confidence: 0.9,
      reason: "純 Logo 或文字"
    };
  }
  
  // ===== 前置過濾 2：文字 Banner（文字+圖片組合）=====
  // 特徵：有白邊、有灰色區域、膚色分散
  const hasBannerFeatures = (
    (f.whiteRatio > 0.08 || f.grayRatio > 0.1) &&
    f.skinRatio < 0.15 &&
    f.regions.centerSkinRatio < 0.18
  );
  
  const hasTextOverlay = (
    f.edgeRatio > 0.12 &&  // 好多邊緣（文字特徵）
    f.avgSaturation < 0.4 &&
    f.skinRatio < 0.12
  );
  
  if (hasBannerFeatures || hasTextOverlay) {
    return {
      isValid: false,
      type: "rejected",
      rejectedSubtype: "text_with_image",
      confidence: 0.85,
      reason: "文字 Banner 或廣告"
    };
  }
  
  // ===== 前置過濾 3：AI 繪圖殘影/失敗作品 =====
  // 特徵：顏色分佈異常、有大面積單色塊、邊緣模糊
  const hasAIArtifacts = (
    // 條件 A：顏色過度飽和但唔自然
    (f.avgSaturation > 0.55 && f.colorDiversity < 100) ||
    // 條件 B：有大面積純色（AI 背景）
    (f.brightRatio > 0.4 && f.colorDiversity < 80) ||
    // 條件 C：中心區域冇內容但有膚色邊緣（殘影）
    (f.regions.centerSkinRatio < 0.05 && f.skinRatio > 0.08 && f.skinRatio < 0.15)
  );
  
  if (hasAIArtifacts && f.regions.centerSkinRatio < 0.12) {
    return {
      isValid: false,
      type: "rejected",
      rejectedSubtype: "low_quality",
      confidence: 0.75,
      reason: "AI 繪圖殘影或失敗作品"
    };
  }
  
  // ===== 前置過濾 4：真人/寫實照片 =====
  // 動漫特徵：高飽和度、鮮豔顏色
  // 真人特徵：低飽和度、自然膚色、高對比度
  const isRealisticPhoto = (
    f.skinRatio > 0.1 &&
    f.avgSaturation < 0.22 &&  // 真人照片飽和度較低
    f.colorDiversity > 150 &&   // 真人照片顏色複雜
    f.contrast > 0.15 &&
    f.hairColors.colorfulRatio < 0.05  // 真人冇彩色頭髮
  );
  
  if (isRealisticPhoto) {
    return {
      isValid: false,
      type: "rejected",
      rejectedSubtype: "real_photo",
      confidence: 0.7,
      reason: "疑似真人照片"
    };
  }
  
  // ===== 前置過濾 5：風景/背景無人物 =====
  if (f.skinRatio < 0.03 && f.regions.centerSkinRatio < 0.03) {
    return {
      isValid: false,
      type: "rejected",
      rejectedSubtype: "landscape",
      confidence: 0.85,
      reason: "風景或無人物"
    };
  }
  
  // ===== 前置過濾 6：模糊/損壞圖片 =====
  const isBlurry = (
    f.edgeRatio < 0.03 && 
    f.colorDiversity < 60 && 
    f.contrast < 0.18
  );
  
  if (isBlurry) {
    return {
      isValid: false,
      type: "rejected",
      rejectedSubtype: "blurry_damaged",
      confidence: 0.8,
      reason: "模糊圖片"
    };
  }
  
  // ===== 前置過濾 7：亮度異常（過暗/過光）=====
  if (f.avgBrightness < 35 || f.avgBrightness > 248) {
    return {
      isValid: false,
      type: "rejected",
      rejectedSubtype: "low_quality",
      confidence: 0.7,
      reason: "亮度異常"
    };
  }
  
  // ===== 前置過濾 8：顏色過於單調 =====
  if (f.colorDiversity < 45 && f.skinRatio < 0.10) {
    return {
      isValid: false,
      type: "rejected",
      rejectedSubtype: "low_quality",
      confidence: 0.65,
      reason: "顏色單調"
    };
  }
  
  // ===== 前置過濾 9：邊角 Logo 檢測 =====
  // 特徵：四角有白色/灰色塊
  const hasCornerLogo = (
    f.whiteRatio > 0.03 &&
    f.skinRatio < 0.20 &&
    (f.regions.topSkinRatio < 0.05 || f.regions.bottomSkinRatio < 0.02)
  );
  
  if (hasCornerLogo && f.regions.centerSkinRatio < 0.15) {
    return {
      isValid: false,
      type: "rejected", 
      rejectedSubtype: "text_with_image",
      confidence: 0.7,
      reason: "疑似有 Logo 或水印"
    };
  }
  
  // ===== 核心判斷：有膚色就係有人物 =====
  const hasClearSkin = f.skinRatio > 0.28;
  const hasModestSkin = f.skinRatio > 0.18;
  const hasMinimalSkin = f.skinRatio > 0.10;
  const hasCenteredFace = f.regions.centerSkinRatio > 0.20;
  const hasHeadPosition = f.regions.topCenterSkinRatio > 0.16;
  
  // ===== 品質檢查：動漫風格確認 =====
  // 動漫圖特徵：較高飽和度、鮮豔顏色
  const hasAnimeStyle = (
    f.avgSaturation > 0.18 ||  // 有顏色
    f.hairColors.colorfulRatio > 0.05 ||  // 彩色頭髮
    f.warmRatio > 0.2 ||  // 暖色調
    f.coolRatio > 0.2     // 冷色調
  );
  
  // 明顯有人物 + 動漫風格：合格
  if ((hasClearSkin || hasCenteredFace) && hasAnimeStyle) {
    return {
      isValid: true,
      type: "anime_character",
      rejectedSubtype: null,
      confidence: 0.9,
      reason: "明顯動漫角色"
    };
  }
  
  // 明顯有人物但風格唔確定
  if (hasClearSkin || hasCenteredFace) {
    // 再檢查係咪真人
    if (f.avgSaturation < 0.2 && f.colorDiversity > 130) {
      return {
        isValid: false,
        type: "rejected",
        rejectedSubtype: "real_photo",
        confidence: 0.65,
        reason: "風格唔確定，疑似真人"
      };
    }
    return {
      isValid: true,
      type: "anime_character",
      rejectedSubtype: null,
      confidence: 0.75,
      reason: "動漫角色"
    };
  }
  
  // 中等膚色 + 頭部特徵 + 動漫風格：合格
  if (hasModestSkin && hasHeadPosition && hasAnimeStyle) {
    return {
      isValid: true,
      type: "anime_character",
      rejectedSubtype: null,
      confidence: 0.8,
      reason: "動漫角色大頭相"
    };
  }
  
  // 有膚色但唔夠集中：檢查係咪多人合照
  if (hasMinimalSkin) {
    const skinInTop = f.regions.topSkinRatio > 0.03;
    const skinInMiddle = f.regions.middleSkinRatio > 0.03;
    const skinInBottom = f.regions.bottomSkinRatio > 0.03;
    const skinRegions = [skinInTop, skinInMiddle, skinInBottom].filter(Boolean).length;
    
    if (skinRegions >= 3) {
      return {
        isValid: false,
        type: "rejected",
        rejectedSubtype: "multiple_chars",
        confidence: 0.7,
        reason: "多人合照"
      };
    }
    
    return {
      isValid: false,
      type: "rejected",
      rejectedSubtype: "low_quality",
      confidence: 0.6,
      reason: "人物唔夠清晰"
    };
  }
  
  // 其他情況：拒絕
  return {
    isValid: false,
    type: "rejected",
    rejectedSubtype: "other",
    confidence: 0.5,
    reason: "未能識別"
  };
}

/**
 * 從關鍵字獲取標籤
 */
function getTagsFromKeyword(keyword) {
  const tags = [];
  if (!keyword) return tags;
  
  for (const [key, mappedTags] of Object.entries(KEYWORD_TAG_MAP)) {
    if (keyword.includes(key)) {
      tags.push(...mappedTags);
    }
  }
  return [...new Set(tags)];
}

/**
 * 分配標籤
 */
function assignTags(f, keyword = "") {
  const scores = {};
  
  for (const tag of VALID_TAGS) {
    scores[tag] = 0;
  }
  
  // 從關鍵字獲取標籤（高優先級）
  const keywordTags = getTagsFromKeyword(keyword);
  for (const tag of keywordTags) {
    if (scores.hasOwnProperty(tag)) {
      scores[tag] += 20;
    }
  }
  
  // ===== 一、構圖 =====
  if (f.regions.topCenterSkinRatio > 0.25) {
    scores["大頭"] += 10;
  } else if (f.regions.topSkinRatio > 0.1 && f.regions.middleSkinRatio > 0.05) {
    scores["半身"] += 8;
  } else if (f.regions.bottomSkinRatio > 0.02) {
    scores["全身"] += 6;
  }
  
  // 動態姿勢：色彩分佈不均勻、對比高
  if (f.contrast > 0.35 && Math.abs(f.regions.leftDarkRatio - f.regions.rightDarkRatio) > 0.15) {
    scores["動態姿勢"] += 6;
  }
  
  // ===== 二、外觀 =====
  // 髮型
  if (f.regions.leftDarkRatio > 0.35 || f.regions.rightDarkRatio > 0.35) {
    scores["長髮"] += 8;
  } else if (f.regions.topDarkRatio > 0.25 && f.regions.leftDarkRatio < 0.15) {
    scores["短髮"] += 8;
  }
  
  if (Math.abs(f.regions.leftDarkRatio - f.regions.rightDarkRatio) < 0.1 &&
      f.regions.leftDarkRatio > 0.25 && f.regions.rightDarkRatio > 0.25) {
    scores["雙馬尾"] += 6;
  }
  
  // ===== 三、角色類型（含年齡、性別）=====
  // 年齡判斷
  if (f.avgBrightness > 170 && f.regions.topCenterSkinRatio > 0.25) {
    scores["小孩"] += 6;
  } else if (f.avgBrightness > 130 || f.avgSaturation > 0.25) {
    scores["青年"] += 5;  // 大部分動漫角色係青年
  } else {
    scores["中年"] += 4;
  }
  
  // 性別判斷（從關鍵字 + 圖片特徵）
  const hasGenderFromKeyword = keywordTags.includes("男") || keywordTags.includes("女");
  
  if (keywordTags.includes("女")) {
    scores["女"] += 25;  // 關鍵字有女性
  } else if (keywordTags.includes("男")) {
    scores["男"] += 25;  // 關鍵字有男性
  }
  
  // 從圖片特徵推斷性別（加強版）
  // 女性特徵：高飽和度、亮色、長髮、彩色頭髮
  const femaleFeatures = (
    (f.avgSaturation > 0.25 ? 4 : f.avgSaturation > 0.2 ? 2 : 0) +
    (f.avgBrightness > 140 ? 3 : f.avgBrightness > 120 ? 1 : 0) +
    (f.hairColors.colorfulRatio > 0.1 ? 4 : 0) +   // 彩色頭髮
    (f.hairColors.lightRatio > 0.15 ? 3 : 0) +     // 淺色頭髮
    (f.regions.leftDarkRatio > 0.25 || f.regions.rightDarkRatio > 0.25 ? 3 : 0) +  // 長髮
    (f.skinRatio > 0.2 ? 2 : 0)  // 較多膚色（女性角色通常露膚多啲）
  );
  
  // 男性特徵：低飽和度、暗色、短髮
  const maleFeatures = (
    (f.avgSaturation < 0.2 ? 4 : f.avgSaturation < 0.25 ? 2 : 0) +
    (f.darkRatio > 0.3 ? 3 : f.darkRatio > 0.2 ? 1 : 0) +
    (f.hairColors.darkRatio > 0.35 ? 4 : 0) +      // 深色頭髮
    (f.regions.topDarkRatio > 0.25 && f.regions.leftDarkRatio < 0.12 ? 3 : 0)  // 短髮
  );
  
  // 大部分動漫圖係女性，所以冇明顯特徵就預設女性
  if (!hasGenderFromKeyword) {
    if (femaleFeatures >= maleFeatures) {
      scores["女"] += 12;  // 預設偏向女性
    } else if (maleFeatures > femaleFeatures + 3) {
      scores["男"] += 12;
    } else {
      scores["女"] += 8;   // 不確定時偏向女性
    }
  }
  
  // ===== 四、服裝 =====
  if (f.skinRatio > 0.25) {
    scores["泳裝"] += 8;
  } else if (f.avgBrightness > 170 && f.brightRatio > 0.3) {
    scores["制服"] += 5;
  } else {
    scores["日常服"] += 4;  // 預設
  }
  
  // ===== 五、場景 =====
  if (f.avgBrightness > 180 && f.brightRatio > 0.3) {
    scores["室內"] += 5;
  }
  if (f.regions.bottomDarkRatio > 0.4) {
    scores["室外"] += 4;
  }
  
  // ===== 六、髮色 =====
  if (f.hairColors.darkRatio > 0.4) {
    scores["黑髮"] += 8;
  } else if (f.hairColors.lightRatio > 0.3 && f.warmRatio > f.coolRatio) {
    scores["金髮"] += 8;
  } else if (f.hairColors.lightRatio > 0.3) {
    scores["白髮"] += 7;
  } else if (f.hairColors.colorfulRatio > 0.2) {
    scores["彩髮"] += 8;
  } else if (f.hairColors.darkRatio > 0.2 && f.warmRatio > 0.2) {
    scores["棕髮"] += 7;
  } else if (f.warmRatio > 0.3 && f.hairColors.colorfulRatio > 0.1) {
    scores["紅髮"] += 6;
  }
  
  // ===== 七、主色調 =====
  if (f.warmRatio > f.coolRatio + 0.1) {
    scores["暖色調"] += 6;
  } else if (f.coolRatio > f.warmRatio + 0.1) {
    scores["冷色調"] += 6;
  } else {
    scores["混合色調"] += 4;
  }
  
  // ===== 選擇最佳標籤（最多 5 個，每類別最多 1 個）=====
  const selectedTags = [];
  const usedCategories = new Set();
  
  const sortedTags = Object.entries(scores)
    .filter(([_, score]) => score >= 4)
    .sort((a, b) => b[1] - a[1]);
  
  for (const [tag, score] of sortedTags) {
    if (selectedTags.length >= 5) break;
    
    const category = findTagCategory(tag);
    if (category && usedCategories.has(category)) continue;
    
    selectedTags.push(tag);
    if (category) usedCategories.add(category);
  }
  
  return selectedTags;
}

/**
 * 找出標籤所屬類別
 */
function findTagCategory(tag) {
  for (const [catKey, cat] of Object.entries(TAG_CATEGORIES)) {
    if (cat.tags.includes(tag)) {
      return catKey;
    }
  }
  return null;
}

/**
 * 動漫膚色檢測（改進版）
 * 包括：淺色、粉色、小麥色、深色皮膚
 */
function isAnimeSkinColor(r, g, b) {
  const brightness = (r + g + b) / 3;
  
  // 淺色皮膚（典型動漫風格）
  const isLight = r > 220 && g > 190 && b > 170 && r > g && (r - b) < 60;
  
  // 粉色皮膚
  const isPink = r > 200 && g > 160 && b > 150 && r > g && g > b;
  
  // 小麥色/健康膚色
  const isTan = r > 180 && g > 140 && b > 100 && r > g && g > b && (r - b) < 100;
  
  // 深色皮膚
  const isDark = r > 100 && g > 70 && b > 50 && r > g && g > b && 
                 brightness > 80 && brightness < 160 && (r - b) > 20 && (r - b) < 80;
  
  // 動漫常見嘅暖色調膚色
  const isWarm = r > g && g > b && (r - b) > 15 && (r - b) < 100;
  
  return (isPink || isLight || isTan || isDark) && isWarm;
}

export default { classifyImage };
