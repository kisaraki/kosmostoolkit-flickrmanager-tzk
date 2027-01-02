const strip = document.querySelector(".film");
const frames = [...strip.querySelectorAll(".frame")];
const image = document.querySelector("#landscape");
const credit = document.querySelector("#credit");
let position = 0;
let english = false;
const switcher = document.querySelector(".locale");
const storageKey = "tzk.pages.language";
const bindings = [];
for (const [data, attribute] of [
  ["data-en", null],
  ["data-label-en", "aria-label"],
  ["data-content-en", "content"],
  ["data-alt-en", "alt"],
]) {
  for (const element of document.querySelectorAll("[" + data + "]")) {
    const zh = attribute
      ? element.getAttribute(attribute)
      : [...element.childNodes];
    bindings.push(() => {
      const text = english ? element.getAttribute(data) : zh;
      if (attribute) element.setAttribute(attribute, text);
      else if (english) element.textContent = text;
      else element.replaceChildren(...zh);
    });
  }
}
function caption() {
  const frame = frames[position];
  document.querySelector("#title").textContent = english
    ? frame.dataset.titleEn
    : frame.dataset.title;
  image.alt = frame.querySelector("img").alt;
  image.dataset.photo = frame.dataset.src.split("/").pop();
}
function setLanguage(lang) {
  english = lang === "en";
  document.documentElement.lang = lang;
  for (const render of bindings) render();
  caption();
  switcher.lang = switcher.hreflang = english ? "zh-Hant" : "en";
  switcher.textContent = english ? "繁體中文" : "English";
  switcher.href = "?lang=" + switcher.lang;
  switcher.hidden = false;
}
function initialLanguage() {
  const requested = new URLSearchParams(location.search).get("lang");
  if (requested === "en" || requested === "zh-Hant") return requested;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "en" || saved === "zh-Hant") return saved;
  } catch {
    /* Preferences can be disabled. */
  }
  return /^zh(-|$)/i.test(navigator.language) ? "zh-Hant" : "en";
}
setLanguage(initialLanguage());
switcher.addEventListener("click", (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const lang = switcher.lang;
  setLanguage(lang);
  try {
    localStorage.setItem(storageKey, lang);
  } catch {
    /* Session only. */
  }
  const url = new URL(location.href);
  url.searchParams.set("lang", lang);
  history.replaceState(null, "", url);
});
let request = 0;

// Keep the visible image and its credit paired while a larger file loads.
function show(index) {
  position = (index + frames.length) % frames.length;
  const frame = frames[position];
  const { user, url, src } = frame.dataset;
  const thumb = frame.querySelector("img");
  const ticket = ++request;
  frames.forEach((button) =>
    button.setAttribute("aria-pressed", String(button === frame)),
  );
  document.querySelector("#current").textContent = String(
    position + 1,
  ).padStart(2, "0");
  caption();
  credit.textContent = "@" + user + " / Unsplash ↗";
  credit.href = url;

  image.src = thumb.src;
  const full = new Image();
  full.onload = () => {
    if (ticket === request) image.src = full.src;
  };
  full.src = src;
}
frames.forEach((button, i) => button.addEventListener("click", () => show(i)));
document
  .querySelector("#prev")
  .addEventListener("click", () => show(position - 1));
document
  .querySelector("#next")
  .addEventListener("click", () => show(position + 1));
strip.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  show(position + (event.key === "ArrowLeft" ? -1 : 1));
  frames[position].focus({ preventScroll: true });
});
strip.hidden = false;

const copyPrompt = document.querySelector("#copy-prompt");
const copyResult = document.querySelector("#copy-result");
const promptText = document.querySelector("#prompt");
copyPrompt.hidden = false;
copyPrompt.addEventListener("click", async () => {
  const lang = document.documentElement.lang;
  try {
    await navigator.clipboard.writeText(promptText.innerText.trim());
    if (lang === document.documentElement.lang)
      copyResult.textContent = english ? "Copied" : "已複製";
  } catch {
    if (lang !== document.documentElement.lang) return;
    const range = document.createRange();
    range.selectNodeContents(promptText);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    copyResult.textContent = english
      ? "Text selected. Use your device’s Copy command."
      : "已選取文字，請使用裝置的複製功能。";
  }
});
switcher.addEventListener("click", () => {
  copyResult.textContent = "";
});
