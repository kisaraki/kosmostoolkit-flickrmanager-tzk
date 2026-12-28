import { albumUnavailable } from "./membershipPages";
export function Problem({
  reason,
  summary,
}: {
  reason: string;
  summary?: string;
}) {
  const message =
    summary ||
    (/HTTP 429\b|限流|額度不足|每小時最多/.test(reason)
      ? "請求量已達限制，請稍後再試。"
      : /已核實加入目標.*筆未送出解除/.test(reason)
        ? "部分選片尚未送出解除，已保留在作業區。請先核對歸屬，確認已加入目標後，只需解除原相簿。"
        : albumUnavailable(reason)
          ? reason.includes("來源未核實")
            ? "Flickr 找不到來源相簿，尚未送出變更。請確認相簿是否仍存在，選片已保留。"
            : "Flickr 找不到相簿。請先核對選片歸屬，勿重送變更。"
          : /來源已無符合項目/.test(reason)
            ? "選片已不在指定來源，無須再次解除。作業區選片已保留。"
            : /不在指定來源，整批尚未轉移/.test(reason)
              ? "部分選片不在指定來源，尚未轉移任何項目。請核對作業區選片，或選「依作業區各自來源」。"
              : /來源未核實/.test(reason) && /分頁/.test(reason)
                ? "Flickr 回傳的來源清單不完整或已變動。未送出變更，選片已保留。請稍後再比對來源。"
                : /相簿歸屬與預期不符|來源仍有/.test(reason)
                  ? "來源相簿與選片不一致。請同步後重新比對來源。"
                  : /授權|登入|權限|HTTP 40[13]\b/.test(reason)
                    ? "請重新連線並確認操作權限。"
                    : /網路|offline|timeout|連線失敗/i.test(reason)
                      ? "請確認網路連線，並先核對同步狀態。"
                      : /來源未核實/.test(reason)
                        ? "無法核對來源，尚未變更。選片已保留，請查看下方原因。"
                        : "操作未完成。請依下方提示處理，若已送出變更，請先核對同步狀態。");
  return (
    <span role="alert">
      {message}
      <br />
      <small>技術原因　{reason}</small>
    </span>
  );
}
