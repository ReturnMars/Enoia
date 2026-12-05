import { AlertTriangleIcon, ShieldOffIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { RuntimeNodeSummary } from "@/types/runtime";

type RevokeRuntimeDialogProps = {
  node: RuntimeNodeSummary | null;
  isPending: boolean;
  onClose: () => void;
  onConfirm: (node: RuntimeNodeSummary) => void;
};

export function RevokeRuntimeDialog({
  node,
  isPending,
  onClose,
  onConfirm,
}: RevokeRuntimeDialogProps) {
  const { t } = useTranslation();

  return (
    <AlertDialog
      open={Boolean(node)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isPending) {
          onClose();
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-destructive/25 bg-destructive/10 text-destructive-foreground"
            >
              <AlertTriangleIcon className="size-4" />
            </span>
            <AlertDialogTitle>
              {t("workspace:runtimes.revokeDialog.title")}
            </AlertDialogTitle>
          </div>
          <AlertDialogDescription>
            {t("workspace:runtimes.revokeDialog.description", {
              name: node?.name ?? "",
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="px-6 pb-5">
          <ul className="space-y-2 rounded-xl border border-destructive/20 bg-destructive/5 p-3.5 text-xs text-foreground">
            <li className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive"
              />
              <span>
                {t("workspace:runtimes.revokeDialog.consequenceDisconnect")}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive"
              />
              <span>
                {t("workspace:runtimes.revokeDialog.consequenceInvalidate")}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive"
              />
              <span>
                {t("workspace:runtimes.revokeDialog.consequenceLocks")}
              </span>
            </li>
          </ul>
        </div>

        <AlertDialogFooter>
          <AlertDialogClose
            render={
              <Button
                type="button"
                variant="outline"
                size="sm"
                autoFocus
                disabled={isPending}
              />
            }
          >
            {t("common:actions.cancel")}
          </AlertDialogClose>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            loading={isPending}
            disabled={isPending || !node}
            onClick={() => {
              if (node) {
                onConfirm(node);
              }
            }}
          >
            <ShieldOffIcon aria-hidden="true" className="size-3.5" />
            {isPending
              ? t("workspace:runtimes.revokeDialog.revoking")
              : t("workspace:runtimes.revokeDialog.confirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
