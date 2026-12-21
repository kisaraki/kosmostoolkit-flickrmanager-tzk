export type Access = "read" | "write" | "delete";
export type PhotoAction = "rename" | "exif" | "delete";
export type Fields = Record<string, string>;
export const actionNames = {
  rename: "照片更名",
  exif: "修改 EXIF",
  delete: "刪除照片",
};
export const tags = [
  ["DateTimeOriginal", "拍攝時間", "2026:03:15 09:30:00"],
  ["Artist", "作者", "作者姓名"],
  ["Copyright", "版權", "版權聲明"],
  ["ImageDescription", "影像說明", "EXIF 說明"],
  ["Make", "相機廠牌", "Nikon"],
  ["Model", "相機型號", "Z 8"],
  ["LensModel", "鏡頭型號", "NIKKOR Z 35mm"],
  ["ISO", "ISO", "100"],
  ["FNumber", "光圈 F 值", "2.8"],
  ["ExposureTime", "曝光時間（秒）", "1/125 或 0.008"],
  ["FocalLength", "焦距（mm）", "35"],
] as const;
export function changes(before: Fields, after: Fields): Fields {
  return Object.fromEntries(
    tags.flatMap(([k]) =>
      Object.hasOwn(after, k) && after[k] !== (before[k] ?? "")
        ? [[k, after[k]]]
        : [],
    ),
  );
}
export function permitted(access: Access, op: PhotoAction) {
  return (
    op === "exif" || (op === "delete" ? access === "delete" : access !== "read")
  );
}
export function confirmText(id: string, op: "delete" | "replace") {
  return (op === "delete" ? "刪除 " : "替換 ") + id;
}
export function shortcut(
  key: string,
  ctrl: boolean,
  meta: boolean,
  shift: boolean,
): PhotoAction | undefined {
  if (shift || ctrl) return;
  if (meta) return key === "backspace" ? "delete" : undefined;
  if (key === "f2") return "rename";
  if (key === "delete") return "delete";
}
