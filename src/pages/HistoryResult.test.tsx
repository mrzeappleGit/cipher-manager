import { expect, it } from "vitest";
import { cutAtHits } from "./HistoryResult";

it("cuts a passage at its hits, whatever their case, and takes the longest word that fits", () => {
  expect(cutAtHits("Deploy it, then redeploy.", ["deploy"])).toEqual(["", "Deploy", " it, then re", "deploy", "."]);
  expect(cutAtHits("The deployment failed", ["deploy", "deployment"])).toEqual(["The ", "deployment", " failed"]);
});

it("reads the words as plain text and leaves a passage without a hit whole", () => {
  expect(cutAtHits("cost (USD) is $1.50", ["(usd)", "$1.50"])).toEqual(["cost ", "(USD)", " is ", "$1.50", ""]);
  expect(cutAtHits("1x50", ["1.50"])).toEqual(["1x50"]);
  expect(cutAtHits("anything", [])).toEqual(["anything"]);
});
