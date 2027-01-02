const strip = document.querySelector(".film");
const frames = [...strip.querySelectorAll(".frame")];
const image = document.querySelector("#landscape");
const credit = document.querySelector("#credit");
let position = 0;
let request = 0;

// Keep the visible image and its credit paired while a larger file loads.
function show(index) {
  position = (index + frames.length) % frames.length;
  const frame = frames[position];
  const { title, user, url, src } = frame.dataset;
  const thumb = frame.querySelector("img");
  const ticket = ++request;
  frames.forEach((button) =>
    button.setAttribute("aria-pressed", String(button === frame)),
  );
  document.querySelector("#current").textContent = String(
    position + 1,
  ).padStart(2, "0");
  document.querySelector("#title").textContent = title;
  credit.textContent = "@" + user + " / Unsplash ↗";
  credit.href = url;
  image.alt = thumb.alt;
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
