import { displayLanguage } from "./language";
import { invoke } from "@tauri-apps/api/core";

async function launch() {
  const lang = await invoke<string>("display_language").catch(
    () => navigator.language,
  );
  document.documentElement.lang = displayLanguage(lang);
  // Keep the floating panel independent of login and background jobs.
  if (location.hash === "#quick-upload") await import("./quickPanel");
  else await import("./main");
}
void launch();
