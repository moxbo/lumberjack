/**
 * Context Menu Component for log entries
 */
import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { BASE_MARK_COLORS } from "../../constants";
import { useI18n } from "../../utils/i18n";

interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  ctxRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  selectionCount: number;
  canRemoveMark: boolean;
  canAdoptTraceIds: boolean;
  logger?: string | null;
  thread?: string | null;
  onFilterByLogger: (value: string) => void;
  onFilterByThread: (value: string) => void;
  palette: string[];
  pickerColor: string;
  onPickerColorChange: (color: string) => void;
  onApplyMark: (color?: string) => void;
  onAddCustomColor: (color: string) => void;
  onAdoptTraceIds: () => void;
  onCopyTsMsg: () => void;
}

export function ContextMenu({ open, ...props }: ContextMenuProps) {
  return open ? <EntryActions {...props} /> : null;
}

function EntryActions({
  x,
  y,
  ctxRef,
  onClose,
  selectionCount,
  canRemoveMark,
  canAdoptTraceIds,
  logger,
  thread,
  onFilterByLogger,
  onFilterByThread,
  palette,
  pickerColor,
  onPickerColorChange,
  onApplyMark,
  onAddCustomColor,
  onAdoptTraceIds,
  onCopyTsMsg,
}: Omit<ContextMenuProps, "open">) {
  const { t } = useI18n();
  const colorInput = useRef<HTMLInputElement>(null);
  const [moreColors, setMoreColors] = useState(false);

  useLayoutEffect(() => {
    const menu = ctxRef.current;
    if (!menu) return;
    const place = () => {
      menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
    };
    place();
    menu
      .querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      ?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [ctxRef, x, y]);

  const item = { type: "button", role: "menuitem", tabIndex: -1 } as const;

  return (
    <div
      ref={ctxRef}
      className="context-menu"
      role="menu"
      aria-label={t("contextMenu.entryActions")}
      aria-describedby="entry-actions-target"
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") {
          if (event.key === "Escape") event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        const items = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role="menuitem"]:not(:disabled)',
          ),
        );
        const current = items.findIndex(
          (button) => button === document.activeElement,
        );
        let next: number;
        switch (event.key) {
          case "ArrowDown":
            next = (current + 1) % items.length;
            break;
          case "ArrowUp":
            next = (current + items.length - 1) % items.length;
            break;
          case "Home":
            next = 0;
            break;
          case "End":
            next = items.length - 1;
            break;
          default:
            return;
        }
        event.preventDefault();
        items[next]?.focus();
      }}
    >
      <div id="entry-actions-target" className="menu-target">
        {selectionCount === 1
          ? t("contextMenu.oneEntry")
          : t("contextMenu.selection", { count: selectionCount })}
      </div>
      <button {...item} className="item" onClick={onCopyTsMsg}>
        {t("contextMenu.copyTsMsg")}
      </button>
      <div className="colors">
        {palette.map((color) => {
          const label = t("contextMenu.markWith", {
            color: BASE_MARK_COLORS.includes(color.toUpperCase())
              ? t(`contextMenu.colors.${color.toUpperCase()}`)
              : color,
          });
          return (
            <button
              {...item}
              key={color}
              className="swatch"
              style={{ background: color }}
              onClick={() => onApplyMark(color)}
              title={label}
              aria-label={label}
            />
          );
        })}
      </div>
      <button
        {...item}
        className="item"
        disabled={!canRemoveMark}
        onClick={() => onApplyMark(undefined)}
      >
        {t("contextMenu.removeMark")}
      </button>
      <button
        {...item}
        className="item"
        aria-expanded={moreColors}
        onClick={() => setMoreColors(!moreColors)}
      >
        {t("contextMenu.moreColors")}
      </button>
      {moreColors && (
        <div className="custom-color">
          <input
            ref={colorInput}
            type="color"
            hidden
            value={pickerColor}
            onInput={(e) => onPickerColorChange(e.currentTarget.value)}
          />
          <button
            {...item}
            title={t("contextMenu.color")}
            aria-label={t("contextMenu.color")}
            onClick={() => colorInput.current?.click()}
            className="swatch"
            style={{ background: pickerColor }}
          />
          <button
            {...item}
            onClick={() => onApplyMark(pickerColor)}
            title={t("contextMenu.applyColorTooltip")}
          >
            {t("contextMenu.apply")}
          </button>
          <button
            {...item}
            onClick={() => onAddCustomColor(pickerColor)}
            title={t("contextMenu.addColorTooltip")}
          >
            {t("contextMenu.add")}
          </button>
        </div>
      )}
      {(logger || thread || canAdoptTraceIds) && <div className="sep" />}
      {logger?.trim() && (
        <button
          {...item}
          className="item"
          onClick={() => {
            onClose();
            onFilterByLogger(logger);
          }}
        >
          {t("contextMenu.filterLogger", { value: logger })}
        </button>
      )}
      {thread?.trim() && (
        <button
          {...item}
          className="item"
          onClick={() => {
            onClose();
            onFilterByThread(thread);
          }}
        >
          {t("contextMenu.filterThread", { value: thread })}
        </button>
      )}
      {canAdoptTraceIds && (
        <button {...item} className="item" onClick={onAdoptTraceIds}>
          {t("contextMenu.adoptTraceIds")}
        </button>
      )}
    </div>
  );
}
