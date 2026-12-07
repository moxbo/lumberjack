import { describe, expect, it } from "vitest";
import { historyKeyAction } from "./HistoryInput";

describe("history input keyboard decisions", () => {
  const items = ["timeout database", "timeout queue"];
  const draft = "timeout";
  const open = { choice: null };

  it("commits the draft both with a closed list and with unselected suggestions", () => {
    for (const list of [null, open, { choice: "removed item" }]) {
      expect(historyKeyAction("Enter", draft, items, list)).toEqual({
        type: "commit",
        source: "draft",
        value: draft,
      });
    }
  });

  it("commits the explicitly navigated value, even if history has reordered", () => {
    expect(historyKeyAction("ArrowDown", draft, items, open)).toEqual({
      type: "highlight",
      value: "timeout database",
    });
    const list = { choice: "timeout database" };
    expect(historyKeyAction("ArrowDown", draft, items, list)).toEqual({
      type: "highlight",
      value: "timeout queue",
    });
    expect(
      historyKeyAction("Enter", draft, [...items].reverse(), list),
    ).toEqual({
      type: "commit",
      source: "history",
      value: "timeout database",
    });
  });

  it("allows Up to start at the last item and leaves caret keys to the input", () => {
    expect(historyKeyAction("ArrowUp", draft, items, open)).toEqual({
      type: "highlight",
      value: "timeout queue",
    });
    for (const key of ["Home", "End", "ArrowLeft", "ArrowRight"])
      expect(historyKeyAction(key, draft, items, open)).toBeUndefined();
  });

  it("only consumes Escape for an open, nonempty list", () => {
    expect(historyKeyAction("Escape", draft, items, open)).toEqual({
      type: "dismiss",
    });
    expect(historyKeyAction("Escape", draft, items, null)).toBeUndefined();
    expect(historyKeyAction("Escape", draft, [], open)).toBeUndefined();
    expect(historyKeyAction("ArrowDown", draft, [], null)).toBeUndefined();
  });
});
