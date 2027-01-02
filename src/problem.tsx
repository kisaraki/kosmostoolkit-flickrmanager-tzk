import { ui, diagnostic } from "./i18n";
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
      ? ui.requestLimitReachedPleaseTryAgain
      : /已核實加入目標.*筆未送出解除/.test(reason)
        ? ui.someSelectedItemsAreStillIn2
        : albumUnavailable(reason)
          ? reason.includes("來源未核實")
            ? ui.flickrCouldNotFindTheSource
            : ui.flickrCouldNotFindTheAlbum
          : /來源已無符合項目/.test(reason)
            ? ui.selectedItemsAreNotFromThe
            : /不在指定來源，整批尚未轉移/.test(reason)
              ? ui.someSelectedItemsAreNotFrom
              : /來源未核實/.test(reason) && /分頁/.test(reason)
                ? ui.theSourceListReturnedByFlickr
                : /相簿歸屬與預期不符|來源仍有/.test(reason)
                  ? ui.sourceAlbumAndSelectedItemsDo
                  : /授權|登入|權限|HTTP 40[13]\b/.test(reason)
                    ? ui.pleaseReconnectAndConfirmYourOperation
                    : /網路|offline|timeout|連線失敗/i.test(reason)
                      ? ui.pleaseCheckYourNetworkConnectionAnd
                      : /來源未核實/.test(reason)
                        ? ui.cannotVerifySourceChangesHaveNot
                        : ui.operationNotCompletedPleaseFollowThe);
  return (
    <span role="alert">
      {diagnostic(message)}
      <br />
      <small>
        {ui.technicalReason}　{diagnostic(reason)}
      </small>
    </span>
  );
}
