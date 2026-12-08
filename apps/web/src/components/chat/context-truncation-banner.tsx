import { ChevronDownIcon, ChevronRightIcon, ScissorsIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { ContextTruncation } from "@/types/chat";

type ContextTruncationBannerProps = {
  truncation: ContextTruncation;
};

export function ContextTruncationBanner({
  truncation,
}: ContextTruncationBannerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  if (!truncation.truncated) return null;

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-testid="context-truncation-banner"
      className="rounded-lg border border-warning/30 bg-warning/6 text-xs"
    >
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-warning-foreground hover:bg-warning/10">
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <ScissorsIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">
            {t("workspace:chat.truncation.notice", {
              defaultValue:
                "Context limit reached — lower-priority history was folded",
            })}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums opacity-85">
          <span>
            {truncation.estimatedTokens.toLocaleString()} /{" "}
            {truncation.budgetTokens.toLocaleString()}
          </span>
          {open ? (
            <ChevronDownIcon aria-hidden="true" className="size-3.5" />
          ) : (
            <ChevronRightIcon aria-hidden="true" className="size-3.5" />
          )}
        </span>
      </CollapsibleTrigger>

      <CollapsibleContent>
        <div className="space-y-1.5 border-t border-warning/20 px-2.5 py-2 text-[11px] text-muted-foreground">
          <p>
            {t("workspace:chat.truncation.budgetSummary", {
              estimated: truncation.estimatedTokens.toLocaleString(),
              budget: truncation.budgetTokens.toLocaleString(),
              defaultValue: `Estimated ${truncation.estimatedTokens.toLocaleString()} tokens (budget ${truncation.budgetTokens.toLocaleString()}).`,
            })}
          </p>
          {truncation.omittedItems.length > 0 ? (
            <ul className="space-y-1">
              {truncation.omittedItems.map((item) => (
                <li
                  key={`${item.section}-${item.originalCount}-${item.keptCount}-${item.reason}`}
                  className="flex items-center justify-between gap-2 rounded bg-background/60 px-2 py-1"
                >
                  <span className="font-mono text-[11px] text-foreground">
                    {item.section}
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {t("workspace:chat.truncation.keptCount", {
                      kept: item.keptCount,
                      total: item.originalCount,
                      defaultValue: `Kept ${item.keptCount} of ${item.originalCount}`,
                    })}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
