import { BotIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { ENOIA_OPEN_CHAT_EVENT } from "@/components/v2/v2-chat-trigger";
import { EnoiaChatPanel } from "./enoia-chat-panel";

type EnoiaChatDockProps = {
  workspaceId: string;
  defaultOpen?: boolean;
};

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

const CHILD_PORTAL_SELECTOR = [
  '[data-slot="popover-popup"]',
  '[data-slot="popover-content"]',
  '[data-slot="dialog-popup"]',
  '[data-slot="alert-dialog-popup"]',
  '[data-slot="menu-popup"]',
  '[role="alertdialog"]',
  '[role="dialog"]',
  '[role="menu"]',
  "[data-base-ui-portal]",
].join(", ");

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    return true;
  }
  return (
    target.isContentEditable ||
    Boolean(target.closest("[contenteditable='true']"))
  );
}

function isInsideChildPortal(
  active: HTMLElement | null,
  drawer: HTMLElement,
): boolean {
  if (!active || drawer.contains(active)) return false;
  const portalContainer = active.closest(CHILD_PORTAL_SELECTOR);
  return Boolean(portalContainer && portalContainer !== drawer);
}

function useIsNarrowViewport(): boolean {
  const [isNarrow, setIsNarrow] = useState(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return false;
    }
    return window.matchMedia("(max-width: 1023px)").matches;
  });

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(max-width: 1023px)");
    const update = () => setIsNarrow(mq.matches);
    update();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);

  return isNarrow;
}

export function EnoiaChatDock({
  workspaceId,
  defaultOpen = false,
}: EnoiaChatDockProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const isNarrow = useIsNarrowViewport();

  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(defaultOpen);

  const closeDock = useCallback(() => {
    setOpen(false);
  }, []);

  useEffect(() => {
    const onOpenChat = () => setOpen(true);
    window.addEventListener(ENOIA_OPEN_CHAT_EVENT, onOpenChat);
    return () => window.removeEventListener(ENOIA_OPEN_CHAT_EVENT, onOpenChat);
  }, []);

  const toggleOpen = useCallback(() => {
    setOpen((prev) => {
      if (!prev && typeof document !== "undefined") {
        previouslyFocusedRef.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
      }
      return !prev;
    });
  }, []);

  // Safe global shortcut: Cmd/Ctrl + Shift + O (avoids Chrome Ctrl+J Downloads conflict),
  // ignoring key repeats and editable input targets.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (
        isEditableElement(event.target) ||
        isEditableElement(document.activeElement)
      ) {
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "o"
      ) {
        event.preventDefault();
        toggleOpen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleOpen]);

  // Narrow-screen modal drawer accessibility: initial focus, Escape to close,
  // and portal-aware Tab focus trap (never yanks focus out of open child popovers/alertdialogs).
  useEffect(() => {
    if (!open || !isNarrow) return;
    const drawer = drawerRef.current;
    if (!drawer) return;

    const focusables = Array.from(
      drawer.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    );
    if (focusables.length > 0) {
      focusables[0].focus();
    } else {
      drawer.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;

      if (event.key === "Escape") {
        if (event.defaultPrevented || isInsideChildPortal(active, drawer)) {
          return;
        }
        event.preventDefault();
        closeDock();
        return;
      }

      if (event.key === "Tab") {
        if (isInsideChildPortal(active, drawer)) {
          return;
        }
        const currentFocusables = Array.from(
          drawer.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (currentFocusables.length === 0) {
          event.preventDefault();
          drawer.focus();
          return;
        }
        const first = currentFocusables[0];
        const last = currentFocusables[currentFocusables.length - 1];

        if (event.shiftKey) {
          if (!active || active === first || !drawer.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !drawer.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, isNarrow, closeDock]);

  // Restore focus to previously focused element when closing (falling back to launcher button)
  useEffect(() => {
    if (wasOpenRef.current && !open) {
      const target = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (target && target.isConnected && target !== document.body) {
        target.focus();
      } else {
        launcherRef.current?.focus();
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  const isMac =
    typeof navigator !== "undefined" &&
    /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

  if (!open) {
    return (
      <div className="fixed right-4 bottom-4 z-30">
        <Button
          ref={launcherRef}
          type="button"
          variant="outline"
          size="sm"
          data-testid="enoia-chat-toggle"
          aria-expanded={false}
          aria-label={t("workspace:chat.dock.openAria", {
            defaultValue: "Open Enoia chat panel",
          })}
          onClick={toggleOpen}
          className="h-9 rounded-full border-border bg-card/95 px-3.5 shadow-md/10 backdrop-blur hover:bg-accent"
        >
          <BotIcon aria-hidden="true" className="size-4" />
          <span className="text-xs font-medium">
            {t("workspace:chat.title", { defaultValue: "Enoia" })}
          </span>
          <Kbd className="ms-0.5 text-[10px]">
            {isMac ? "⇧⌘O" : "Ctrl+Shift+O"}
          </Kbd>
        </Button>
      </div>
    );
  }

  return (
    <>
      {/* Narrow viewport backdrop (< lg) */}
      {isNarrow ? (
        <div
          aria-hidden="true"
          onClick={closeDock}
          className="fixed inset-0 z-30 bg-black/35 backdrop-blur-[2px] lg:hidden"
        />
      ) : null}

      {/* Docked right column on desktop (lg+), accessible modal drawer on narrow viewports */}
      <aside
        ref={drawerRef}
        role={isNarrow ? "dialog" : undefined}
        aria-modal={isNarrow ? true : undefined}
        tabIndex={isNarrow ? -1 : undefined}
        aria-label={t("workspace:chat.dock.regionLabel", {
          defaultValue: "Enoia chat panel",
        })}
        className="fixed inset-y-0 right-0 z-40 flex h-svh w-full max-w-[420px] p-2 outline-none lg:sticky lg:top-0 lg:z-auto lg:w-[380px] lg:shrink-0 lg:ps-0 xl:w-[420px]"
      >
        <div className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm/5">
          <EnoiaChatPanel workspaceId={workspaceId} onClose={closeDock} />
        </div>
      </aside>
    </>
  );
}
