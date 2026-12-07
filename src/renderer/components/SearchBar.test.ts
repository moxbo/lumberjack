import { describe, expect, it, vi } from "vitest";
import { SearchBar, type SearchBarProps } from "./SearchBar";
import { HistoryInput } from "./HistoryInput";

vi.mock("preact/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("preact/hooks")>()),
  useState: (initial: unknown) => [initial, vi.fn()],
  useRef: (initial: unknown) => ({ current: initial }),
  useCallback: (fn: unknown) => fn,
  useLayoutEffect: vi.fn(),
}));
vi.mock("../../utils/i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

function props(overrides: Partial<SearchBarProps> = {}): SearchBarProps {
  return {
    search: "old",
    setSearch: vi.fn(),
    searchMode: "insensitive",
    setSearchMode: vi.fn(),
    showSearchOptions: false,
    setShowSearchOptions: vi.fn(),
    fltHistSearch: [],
    searchInputRef: { current: null },
    addFilterHistory: vi.fn(),
    visibleMatchPositions: [0],
    selectedOneIdx: null,
    visibleEntryIds: [42],
    gotoSearchMatch: vi.fn(),
    t: (key) => key,
    ...overrides,
  };
}

function findNode(node: any, id: string): any {
  if (node?.props?.id === id) return node;
  const children = node?.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child && typeof child === "object") {
      const found = findNode(child, id);
      if (found) return found;
    }
  }
}

function enter(value: string) {
  return {
    key: "Enter",
    currentTarget: { value },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

function searchInput(options: SearchBarProps) {
  const field = findNode(SearchBar(options), "searchText");
  return findNode(HistoryInput(field.props), "searchText").props;
}

describe("SearchBar committed search", () => {
  it("only exposes a custom text combobox when search history exists", () => {
    const empty = searchInput(props());
    expect(empty.type).toBe("search");
    expect(empty.role).toBeUndefined();
    const saved = searchInput(props({ fltHistSearch: ["old"] }));
    expect(saved).toMatchObject({
      type: "text",
      role: "combobox",
      "aria-expanded": false,
      "aria-autocomplete": "list",
    });
    expect(saved.list).toBeUndefined();
    expect(saved["aria-activedescendant"]).toBeUndefined();
  });

  it("keeps typing local but commits clearing immediately", () => {
    const options = props();
    const input = searchInput(options);
    const onInput = input.onInput ?? input.oninput;
    onInput({ currentTarget: { value: "draft" } });
    expect(options.setSearch).not.toHaveBeenCalled();
    expect(options.addFilterHistory).not.toHaveBeenCalled();
    onInput({ currentTarget: { value: "" } });
    expect(options.setSearch).toHaveBeenCalledWith("");
  });

  it("commits a new query without jumping to old matches", () => {
    const options = props();
    searchInput(options).onKeyDown(enter("new"));
    expect(options.setSearch).toHaveBeenCalledWith("new");
    expect(options.addFilterHistory).toHaveBeenCalledExactlyOnceWith(
      "search",
      "new",
    );
    expect(options.gotoSearchMatch).not.toHaveBeenCalled();
  });

  it("navigates available partial matches on repeated Enter", () => {
    const options = props();
    searchInput(options).onKeyDown(enter("old"));
    expect(options.gotoSearchMatch).toHaveBeenCalledWith(1);
  });

  it("leaves pending first-match navigation alone if no current matches are available", () => {
    const options = props({ visibleMatchPositions: [] });
    searchInput(options).onKeyDown(enter("old"));
    expect(options.setSearch).not.toHaveBeenCalled();
    expect(options.gotoSearchMatch).not.toHaveBeenCalled();
  });

  it.each(["history", "old"])(
    "applies a history pick of %s once, without advancing",
    (value) => {
      const options = props({ fltHistSearch: [value] });
      findNode(SearchBar(options), "searchText").props.onCommit(
        value,
        "history",
      );
      expect(options.setSearch).toHaveBeenCalledExactlyOnceWith(value);
      expect(options.addFilterHistory).toHaveBeenCalledExactlyOnceWith(
        "search",
        value,
      );
      expect(options.gotoSearchMatch).not.toHaveBeenCalled();
    },
  );

  it("looks up selection through stable ID positions without scanning IDs", () => {
    const ids = [42];
    const scan = vi.spyOn(ids, "indexOf").mockImplementation(() => {
      throw new Error("Full list scan");
    });
    const options = props({
      visibleEntryIds: ids,
      selectedOneIdx: 42,
      positionOfId: () => 0,
    });
    expect(() => SearchBar(options)).not.toThrow();
    expect(scan).not.toHaveBeenCalled();
  });
});
