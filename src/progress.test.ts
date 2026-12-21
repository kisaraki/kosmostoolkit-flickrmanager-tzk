import assert from "node:assert/strict";
import test from "node:test";
import { capture, restore, outstanding } from "../jury/src/progress.ts";

const local = {
  name: "日落",
  reason: "遠山和剪影層次分明",
  advice: "保留左側空間",
  scores: [15, 10, 9, 7, 13, 7, 9, 8],
};
const cloud = { ...local, name: "暮光", scores: [12, 9, 8, 7, 11, 7, 8, 8] };

test("session round-trips sparse stars, filters, selection and quotas", () => {
  const s = restore();
  const state = {
    ...s,
    group: "海邊",
    range: ["2025-01-02T11:00", ""],
    top: 5,
    extra: 0,
    selected: new Set([39, 48]),
    options: {
      ...s.options,
      text: "jpg",
      order: "stars",
      min: 3,
      stars: { 39: 4, 48: 5, 33: 0 },
    },
  };
  const data = capture(state);
  assert.equal(data.marks.length, 2);
  assert.deepEqual(restore(JSON.parse(JSON.stringify(data))), {
    ...state,
    options: { ...state.options, stars: { 39: 4, 48: 5 } },
  });
  assert.equal(restore().selected.size, 0);
  assert.equal(restore().top, 20);
});
test("recover both judging rounds without inheriting keys, billing or permissions", () => {
  for (const reviewCloud of [true, false]) {
    const s = {
      ...restore(),
      reviewCloud,
      reviews: [{ id: 7, review: reviewCloud ? cloud : local }],
      initial: [{ id: 7, review: reviewCloud ? local : cloud }],
    };
    const data = capture({
      ...s,
      ...{
        paid: true,
        consent: true,
        allowed: true,
        apiKey: "NEVER_SAVE",
        fee: "1234",
        limit: 9,
        thumbs: { 7: "data:image" },
      },
    });
    assert.equal(data.marks.length, 1);
    assert.equal(data.marks[0].cloud?.name, "暮光");
    assert.equal(data.marks[0].local?.name, "日落");
    assert.doesNotMatch(
      JSON.stringify(data),
      /NEVER_SAVE|apiKey|fee|limit|paid|consent|allowed|data:image/,
    );
    assert.deepEqual(restore(data), s);
  }
});
test("resume retains order and failures, omits previously judged photos and ignores new selections", () => {
  const batch = [8, 6, 9, 10, 1].map((id) => ({ id }));
  const reviews = [
    { id: 8, review: local },
    { id: 9, review: local },
  ];
  const pending = outstanding(batch, reviews);
  assert.deepEqual(pending, [6, 10, 1]);
  const s = restore(
    capture({ ...restore(), reviews, pending, selected: new Set([3, 7]) }),
  );
  assert.deepEqual(s.pending, [6, 10, 1]);
  assert.deepEqual(
    outstanding(
      s.pending.map((id) => ({ id })),
      [...s.reviews, { id: 10, review: local }],
    ),
    [6, 1],
  );
});
test("if one round loses all matching files, display the remaining round", () => {
  const data = capture({
    ...restore(),
    reviews: [{ id: 4, review: local }],
    initial: [{ id: 7, review: cloud }],
  });
  data.marks = data.marks.filter((m) => m.id !== 4);
  const saved = restore(data);
  assert.equal(saved.reviewCloud, true);
  assert.deepEqual(saved.reviews, [{ id: 7, review: cloud }]);
  assert.deepEqual(saved.initial, []);
});
