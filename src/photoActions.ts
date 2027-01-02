import { ui } from "./i18n";
export type Access = "read" | "write" | "delete";
export type PhotoAction = "rename" | "exif" | "delete";
export type Fields = Record<string, string>;
export const actionNames = {
  rename: ui.renamePhoto,
  exif: ui.modifyEXIF,
  delete: ui.deletePhoto,
};
export const tags = [
  ["DateTimeOriginal", ui.dateTaken2, "2026:03:15 09:30:00"],
  ["Artist", ui.author, ui.authorSName],
  ["Copyright", ui.copyright, ui.copyrightStatement],
  ["ImageDescription", ui.imageDescription, ui.exifExplanation],
  ["Make", ui.cameraBrand, "Nikon"],
  ["Model", ui.cameraModel, "Z 8"],
  ["LensModel", ui.lensModel, "NIKKOR Z 35mm"],
  ["ISO", "ISO", "100"],
  ["FNumber", ui.fStopValue, "2.8"],
  ["ExposureTime", ui.exposureTimeSeconds, ui.label1125Or0008],
  ["FocalLength", ui.focalLengthMm, "35"],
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
