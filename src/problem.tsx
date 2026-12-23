export function Problem({
  reason,
  summary,
}: {
  reason: string;
  summary?: string;
}) {
  const message =
    summary ||
    (reason.includes("已保留自動上傳歸屬")
      ? "相簿已建立，但部分照片尚未確認。請先核對新相簿，勿重複新增。"
      : undefined) ||
    (/HTTP 429\b|限流|額度不足|每小時最多/.test(reason)
      ? "請求量已達限制，請稍後再試。"
      : /來源未核實|相簿歸屬與預期不符/.test(reason)
        ? "來源相簿與選片不一致。請同步後重新比對來源。"
        : /授權|登入|權限|HTTP 40[13]\b/.test(reason)
          ? "請重新連線並確認操作權限。"
          : /網路|offline|timeout|連線失敗/i.test(reason)
            ? "請確認網路連線，並先核對同步狀態。"
            : "操作未完成。請依下方提示處理，若已送出變更，請先核對同步狀態。");
  return (
    <span role="alert">
      {message}
      <br />
      <small>技術原因　{reason}</small>
    </span>
  );
}
