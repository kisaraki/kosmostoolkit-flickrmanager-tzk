export type UpdateMode = "manual" | "notify" | "auto";
export function modeFrom(value: string | null): UpdateMode {
  return value === "manual" || value === "auto" ? value : "notify";
}
export function autoInstall(
  mode: UpdateMode,
  startup: boolean,
  next: string | null,
) {
  return startup && mode === "auto" && !!next;
}
