import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseHelp, searchHelp } from "./help.ts";
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const sections = parseHelp(readme);
test("README help has complete, distinct controls and principles", () => {
  assert.equal(readme.match(/<!-- HELP:(START|END) -->/g)?.length, 2);
  assert.equal(sections.length, 12);
  for (const [i, s] of sections.entries()) {
    assert.ok(s.title.startsWith(String(i + 1).padStart(2, "0")));
    assert.ok(s.principle && s.rows.length);
    assert.equal(new Set(s.rows.map((r) => r[0])).size, s.rows.length);
    for (const row of s.rows) {
      assert.equal(row.length, 3);
      assert.ok(row.every(Boolean));
    }
  }
  assert.deepEqual(parseHelp(readme.replaceAll("\n", "\r\n")), sections);
});
test("HELP filters across control, category and impact", () => {
  assert.deepEqual(searchHelp(sections, "  "), sections);
  assert.ok(searchHelp(sections, "exif  200")[0].title.includes("EXIF"));
  assert.ok(searchHelp(sections, "解除 202")[0].title.startsWith("07"));
  assert.deepEqual(searchHelp(sections, "無此項目xyz"), []);
});
test("HELP explains sync, review flags, verification and indexing together", () => {
  for (const term of [
    "同步",
    "索引",
    "核實",
    "待複核",
    "未送出解除",
    "三輪",
    "只重查歸屬",
    "自動重查歸屬",
    "30 秒",
    "不重送加入",
    "末頁筆數偏少",
    "停止補查",
    "逐張查詢",
  ]) {
    assert.ok(searchHelp(sections, term).some((s) => s.title.startsWith("10")));
  }
});

test("HELP covers video playback, filters and batch restrictions", () => {
  for (const term of [
    "只看影片",
    "在 Flickr 播放影片",
    "影片批次管理",
    "刪除選取項目",
    "同時刪除照片與影片",
    "所屬相簿",
  ])
    assert.ok(searchHelp(sections, term).length);
});

test("HELP explains the quota pie and lists only current album actions", () => {
  assert.ok(searchHelp(sections, "圓餅圖 藍色 3,000").length);
  for (const removed of ["刪除作業區媒體", "核對自動上傳"])
    assert.deepEqual(searchHelp(sections, removed), []);
});

test("HELP covers the Flickr trash album, automatic deletion and recovery", () => {
  for (const term of [
    "待刪除相簿 復原 原相簿",
    "每日清理 50 不足",
    "清空待刪除相簿 永久刪除",
    "移入待刪除相簿 手機",
    "跨機同步 本機空相簿 重讀待刪除清單",
    "待刪除相簿 Flickr 實體相簿",
    "首次讀取 最快隔天",
    "移入舊版清單",
    "無相簿媒體 重新整理 其他日期",
    "無相簿媒體 自動上傳 排除 影片",
  ])
    assert.ok(searchHelp(sections, term).length, term);
});
test("HELP explains index reuse and safeguards", () => {
  for (const text of [
    "圖庫索引 100,000",
    "每週快取 更新時間",
    "更新清單 我的相簿 相簿總數",
    "暫時唯讀 更新清單 30 秒 原授權 永久刪除",
    "每週快取 筆數不符 下次連線",
    "背景核實 逐筆",
    "加入相簿 略過寫入",
  ])
    assert.ok(searchHelp(sections, text).length, text);
});

test("HELP distinguishes index workers from Flickr verification", () => {
  for (const term of [
    "底部四色進度條 執行緒",
    "背景工作 上次核實",
    "停用 待命",
    "最後更新時間 REST",
  ])
    assert.ok(
      searchHelp(sections, term).some((s) => s.title.startsWith("11")),
      term,
    );
});

test("HELP describes creating a destination during a move and keeps quota in the sidebar", () => {
  assert.ok(searchHelp(sections, "轉移相簿 建立新相簿 封面 全部核實").length);
  assert.equal(searchHelp(sections, "底部 REST").length, 0);
});

test("HELP directs shared commands to the strip and separates item navigation", () => {
  for (const phrase of [
    "前往作業區 右鍵",
    "膠片批次作業區 加入相簿",
    "作業區 待複核 旗標",
    "分群 同步此群",
    "依拍攝日分群 不分群 500",
    "清空膠片批次作業區 保留選片 Esc",
    "僅移出已完成 53 202",
  ])
    assert.ok(searchHelp(sections, phrase).length, phrase);
  for (const stale of ["右欄相簿管理", "清空／清除選取", "主畫面的右鍵選單"])
    assert.equal(searchHelp(sections, stale).length, 0);
});

test("HELP puts focused media, metadata and album navigation in one preview", () => {
  for (const term of [
    "拍攝時間 上傳時間",
    "Flickr ID",
    "在 Flickr 網站檢視",
    "所屬相簿",
    "收合 影片封面",
  ]) {
    const matches = searchHelp(sections, "相片預覽 " + term);
    assert.ok(
      matches.some((s) => s.title.startsWith("08 ")),
      term,
    );
  }
  for (const old of ["導覽預覽", "相片資訊"])
    assert.equal(searchHelp(sections, old).length, 0);
});

test("HELP distinguishes grid, list and API pages", () => {
  assert.ok(
    searchHelp(sections, "縮圖 500 清單 40 影片").some((s) =>
      s.title.startsWith("04 "),
    ),
  );
});

test("HELP covers separate move gates and pending reads", () => {
  for (const term of [
    "來源相簿 補查 100",
    "目標核實 補查",
    "多來源轉移 已接受 停止",
  ])
    assert.ok(searchHelp(sections, term).length, term);
});

test("HELP explains sidebar counts, duplicate additions and unavailable totals", () => {
  for (const term of ["側欄即時筆數", "待統計", "目標原有項目", "符合本數"])
    assert.ok(searchHelp(sections, term).some((s) => s.title.startsWith("02")));
});

test("HELP covers filmstrip order, playback controls, video decisions and original caching", () => {
  for (const term of [
    "拖曳排序 第 0 張",
    "幻燈片模式 開始展示",
    "固定比例 21:9 全螢幕",
    "切換秒數 0.1",
    "循環播放次數 0 無限",
    "PgUp PgDn Home End Esc",
    "影片封面 5 秒",
    "原始尺寸 符合視窗",
    "幻燈片原檔快取 90 天",
  ])
    assert.ok(searchHelp(sections, term).length, term);
});

test("HELP distinguishes local album sorting from publishing a full Flickr order", () => {
  for (const text of [
    "排序 封面縮圖 資料夾",
    "排序 名稱 正向 反向",
    "建立時間 新到舊 舊到新",
    "手動排列 拖曳 位置",
    "僅套用本機 儲存至 Flickr",
    "重新讀取網站順序 未重送",
  ])
    assert.ok(searchHelp(sections, text).length, text);
});
test("album cover help", () => {
  assert.ok(searchHelp(sections, "變更相簿封面").length > 0);
});

test("upload help covers local staging, permissions, privacy and sync", () => {
  for (const term of [
    "上傳 開啟檔案 唯讀",
    "開始上傳 僅自己可見 無相簿媒體",
    "全部清空 清空清單 不會自動重傳",
    "上傳 執行緒 外框 未確認",
  ])
    assert.ok(searchHelp(sections, term).length, term);
});

test("help covers range toggling and album search", () => {
  for (const term of [
    "縮圖 清單 上傳 Shift 取消整段",
    "尋找相簿 大小寫 全半形",
    "開始上傳 全部 不受勾選",
    "下載資料夾 執行緒",
    "下載尺寸 16:9 幻燈片快取",
    "下載結果 同名 清空作業區",
    "下載結果 補回 快取",
    "上傳 同一路徑 未確認",
    "Control Ctrl 切換單筆",
  ])
    assert.ok(searchHelp(sections, term).length, term);
});

test("tray help distinguishes minimize, quick panel, restore and exit", () => {
  for (const term of [
    "最小化 系統匣 恢復工作視窗 原尺寸",
    "隨手上傳區 拖入時間 捲動",
    "隨手上傳區 拖出 原檔",
    "隨手上傳區 鎖定 預設 250",
    "隨手上傳區 唯讀 按鈕 兩個視窗",
    "恢復 自動隱藏 最小化 重新顯示 手動關閉",
    "隨手上傳區 開始上傳 4 筆",
    "離開 結束 背景工作",
  ])
    assert.ok(searchHelp(sections, term).length, term);
});
