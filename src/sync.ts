export function photoId(value: string) {
  const s = value.trim();
  if (/^[0-9]{1,31}$/.test(s)) return s;
  try {
    const url = new URL(s);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return "";
    if (url.hostname === "flic.kr") {
      // Flickr's base58 alphabet is case sensitive. Decode locally without following redirects.
      const key = url.pathname.match(/^\/p\/([a-zA-Z0-9]{1,18})\/?$/)?.[1];
      if (!key) return "";
      const alphabet =
        "123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
      let id = 0n;
      for (const c of key) {
        const digit = alphabet.indexOf(c);
        if (digit < 0) return "";
        id = id * 58n + BigInt(digit);
      }
      return id > 0n && id.toString().length <= 31 ? id.toString() : "";
    }
    if (
      !["flickr.com", "www.flickr.com", "m.flickr.com"].includes(url.hostname)
    )
      return "";
    if (url.pathname === "/photo.gne") {
      const id = url.searchParams.get("id") ?? "";
      return /^[0-9]{1,31}$/.test(id) ? id : "";
    }
    return (
      url.pathname.match(/^\/photos\/[^/]+\/(\d{1,31})(?:\/|$)/)?.[1] ?? ""
    );
  } catch {
    return "";
  }
}
type Snapshot = { title: string; date: string };
export function comparison(
  local: Snapshot | undefined,
  remote: Snapshot | null,
) {
  if (!remote)
    return local
      ? "桌面清單仍列出此照片，Flickr 目前查不到。請核對帳號並重新整理。"
      : "目前帳號找不到此照片。單次查無資料無法證明已刪除。";
  if (!local) return "Flickr 仍有此照片。目前桌面清單未載入這張照片。";
  const fields = [
    local.title !== remote.title ? "標題" : "",
    local.date !== remote.date ? "拍攝時間" : "",
  ].filter(Boolean);
  return fields.length
    ? "桌面與 Flickr 的" + fields.join("、") + "不同，請重新整理。"
    : "桌面標題和拍攝時間與 Flickr 一致。";
}
