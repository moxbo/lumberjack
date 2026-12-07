import { createPortal, type CSSProperties, type RefObject } from "preact";
import { useCallback, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useHistoryPopovers } from "../../hooks/useHistoryPopovers";
import { useI18n } from "../../utils/i18n";

type CommitSource = "draft" | "history";
type HistoryKeyAction =
  | { type: "commit"; value: string; source: CommitSource }
  | { type: "highlight"; value: string }
  | { type: "dismiss" };

// null = closed; an open list only acquires a choice through ↑/↓.
type HistoryList = { choice: string | null } | null;
const unselected = { choice: null };

export function historyKeyAction(
  key: string,
  draft: string,
  items: readonly string[],
  list: HistoryList,
): HistoryKeyAction | undefined {
  const index = list?.choice == null ? -1 : items.indexOf(list.choice);
  if (key === "Enter") {
    return index < 0
      ? { type: "commit", source: "draft", value: draft }
      : { type: "commit", source: "history", value: items[index]! };
  }
  if (!items.length) return;
  if (key === "Escape" && list) return { type: "dismiss" };
  if (key === "ArrowDown" || key === "ArrowUp") {
    const last = items.length - 1;
    const next =
      key === "ArrowDown"
        ? Math.min(index + 1, last)
        : index < 0
          ? last
          : Math.max(0, index - 1);
    return { type: "highlight", value: items[next]! };
  }
  return undefined;
}

interface HistoryInputProps {
  resetVersion?: number;
  id: string;
  label: string;
  placeholder: string;
  value: string;
  items: readonly string[];
  onCommit: (value: string, source: CommitSource) => void;
  onClear?: () => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  type?: "text" | "search";
  disabled?: boolean;
  style?: CSSProperties;
}

export function HistoryInput({
  resetVersion,
  id,
  label,
  placeholder,
  value,
  items,
  onCommit,
  onClear,
  inputRef,
  type = "text",
  disabled = false,
  style,
}: HistoryInputProps) {
  const { t } = useI18n();
  const localRef = useRef<HTMLInputElement>(null);
  const anchor = inputRef ?? localRef;
  const [draft, setDraft] = useState(value);
  const [list, setList] = useState<HistoryList>(null);
  const canOpen = !disabled && items.length > 0;
  // A custom listbox uses a text combobox, not a search input with a native datalist.
  const inputKind =
    type === "search" && !canOpen
      ? ({ type: "search" } as const)
      : ({ type: "text", role: canOpen ? "combobox" : undefined } as const);
  const open = canOpen && list !== null;
  const dismiss = useCallback(() => setList(null), []);
  const { position, popRef } = useHistoryPopovers(anchor, open, dismiss);
  const active = open && list.choice !== null ? items.indexOf(list.choice) : -1;
  const activeRef = useRef<HTMLDivElement>(null);
  const listId = `${id}-history`;
  const hintId = `${listId}-hint`;
  const optionId = (i: number) => `${listId}-${i}`;

  useLayoutEffect(() => {
    setDraft(value);
    setList((current) => (current ? unselected : null));
  }, [value, resetVersion]);
  useLayoutEffect(() => {
    if (!canOpen) dismiss();
  }, [canOpen, dismiss]);
  useLayoutEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [active, position !== null]);

  const openUnselected = () => setList(canOpen ? unselected : null);
  function edit(text: string) {
    setDraft(text);
    openUnselected();
    if (!text) onClear?.();
  }
  function commit(text: string, source: CommitSource) {
    // The parent need not re-render when a pick equals its committed value.
    setDraft(text);
    dismiss();
    onCommit(text, source);
  }

  return (
    <>
      <input
        ref={anchor}
        id={id}
        {...inputKind}
        value={draft}
        placeholder={placeholder}
        style={style}
        disabled={disabled}
        autocomplete="off"
        aria-label={label}
        aria-autocomplete={canOpen ? "list" : undefined}
        aria-expanded={canOpen ? !!position : undefined}
        aria-controls={position ? listId : undefined}
        aria-describedby={position ? hintId : undefined}
        aria-activedescendant={
          position && active >= 0 ? optionId(active) : undefined
        }
        onFocus={openUnselected}
        onClick={openUnselected}
        onBlur={dismiss}
        onInput={(e) => edit(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" && (e.isComposing || e.defaultPrevented))
            return;
          const action = historyKeyAction(
            e.key,
            e.currentTarget.value,
            items,
            list,
          );
          if (action) {
            e.preventDefault();
            e.stopPropagation();
            if (action.type === "commit") commit(action.value, action.source);
            else if (action.type === "highlight")
              setList({ choice: action.value });
            else dismiss();
          } else if (e.key.toLowerCase() === "a" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            e.currentTarget.select();
          }
        }}
      />
      {canOpen && type === "search" && draft && (
        <button
          type="button"
          className="search-clear"
          style={{ right: "26px" }}
          aria-label={t("autocomplete.clearSearch")}
          title={t("autocomplete.clearSearch")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            anchor.current?.focus();
            edit("");
          }}
        >
          ×
        </button>
      )}
      {position &&
        createPortal(
          <div
            ref={popRef}
            className="autocomplete-dropdown"
            style={{
              position: "fixed",
              left: `${position.left}px`,
              top: `${position.top}px`,
              width: `${Math.max(position.width, type === "search" ? 300 : 250)}px`,
            }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <div id={listId} role="listbox" aria-label={label}>
              {items.map((item, i) => (
                <div
                  key={item}
                  ref={i === active ? activeRef : undefined}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === active}
                  className={`autocomplete-item${i === active ? " highlighted" : ""}`}
                  title={item}
                  onClick={() => commit(item, "history")}
                >
                  <span aria-hidden="true">🕐</span>
                  {item}
                </div>
              ))}
            </div>
            <div id={hintId} className="autocomplete-hint">
              <span>
                <kbd>Enter</kbd> {t("autocomplete.applyInput")}
              </span>
              <span>
                <kbd>↑↓</kbd> + <kbd>Enter</kbd>{" "}
                {t("autocomplete.applySuggestion")}
              </span>
              <span>
                <kbd>Esc</kbd> {t("autocomplete.close")}
              </span>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
