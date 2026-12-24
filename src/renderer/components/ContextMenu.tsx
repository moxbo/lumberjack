/**
 * Context Menu Component for log entries
 */
import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { BASE_MARK_COLORS } from "../../constants";
import { useI18n } from "../../utils/i18n";
import "./ContextMenu.css";

function ActionIcon({
  name,
}: {
  name: "entry" | "copy" | "remove" | "palette" | "filter" | "trace" | "load";
}) {
  const paths = {
    entry: "M5 3h14v18H5zM8 8h8M8 12h8M8 16h5",
    copy: "M8 8h12v13H8zM16 8V3H3v13h5",
    remove: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
    palette:
      "M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.4-3.4 1.5 1.5 0 0 1 1.1-2.6H18a3 3 0 0 0 3-3 9 9 0 0 0-9-9ZM7.5 11h.01M9 7.5h.01M13 7h.01M16.5 9h.01",
    filter: "M3 4h18l-7 8v7l-4 2v-9z",
    load: "M12 3v12M7 10l5 5 5-5M4 20h16",
    trace: "M4 6h5v5H4zM15 13h5v5h-5zM9 8.5h3a3 3 0 0 1 3 3V15",
  };
  return (
    <svg
      className="entry-actions-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

const RELATED_SECONDS = [5, 10, 30, 60, 300];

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
  canLoadByTrace: boolean;
  canLoadByTime: boolean;
  onLoadByTrace: () => void;
  onLoadByTime: (seconds: number) => void;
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
  canLoadByTrace,
  canLoadByTime,
  onLoadByTrace,
  onLoadByTime,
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
      className="context-menu entry-actions-menu"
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
        <span className="entry-actions-target-icon">
          <ActionIcon name="entry" />
        </span>
        <span className="entry-actions-target-text">
          <strong>{t("contextMenu.entryActions")}</strong>
          <span>
            {selectionCount === 1
              ? t("contextMenu.oneEntry")
              : t("contextMenu.selection", { count: selectionCount })}
          </span>
        </span>
      </div>
      <button {...item} className="item" onClick={onCopyTsMsg}>
        <ActionIcon name="copy" />
        <span>{t("contextMenu.copyTsMsg")}</span>
      </button>
      <div className="sep" role="separator" />
      <div className="entry-actions-heading">{t("contextMenu.marking")}</div>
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
        <ActionIcon name="remove" />
        <span>{t("contextMenu.removeMark")}</span>
      </button>
      <button
        {...item}
        className="item"
        aria-expanded={moreColors}
        onClick={() => setMoreColors(!moreColors)}
      >
        <ActionIcon name="palette" />
        <span>{t("contextMenu.moreColors")}</span>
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
      {(logger?.trim() || thread?.trim() || canAdoptTraceIds) && (
        <div className="sep" role="separator" />
      )}
      {logger?.trim() && (
        <button
          {...item}
          className="item"
          onClick={() => {
            onClose();
            onFilterByLogger(logger);
          }}
        >
          <ActionIcon name="filter" />
          <span>{t("contextMenu.filterLogger")}</span>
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
          <ActionIcon name="filter" />
          <span>{t("contextMenu.filterThread")}</span>
        </button>
      )}
      {canAdoptTraceIds && (
        <button {...item} className="item" onClick={onAdoptTraceIds}>
          <ActionIcon name="trace" />
          <span>{t("contextMenu.adoptTraceIds")}</span>
        </button>
      )}
      {(canLoadByTrace || canLoadByTime) && (
        <div className="sep" role="separator" />
      )}
      {canLoadByTrace && (
        <button {...item} className="item" onClick={onLoadByTrace}>
          <ActionIcon name="load" />
          <span>{t("contextMenu.loadByTrace")}</span>
        </button>
      )}
      {canLoadByTime && (
        <>
          <div className="entry-actions-heading">
            {t("contextMenu.loadByTime")}
          </div>
          <div className="time-windows">
            {RELATED_SECONDS.map((seconds) => (
              <button
                {...item}
                key={seconds}
                aria-label={t("contextMenu.loadByTimeWindow", { seconds })}
                title={t("contextMenu.loadByTimeWindow", { seconds })}
                onClick={() => onLoadByTime(seconds)}
              >
                ±{seconds} s
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
