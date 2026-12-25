"use client";

import { useTemplateCopy } from "@/components/foundations/template-copy/template-copy";

import type { ReactNode } from "react";
import { cx } from "@/utils/cx";

/**
 * Shared row chrome for the settings modal pages (Figma "Settings/Profile"
 * node 4081:13943 and "Settings/General" node 4079:13037).
 *
 * Every settings group is the same recipe:
 *   card   bg background/secondary, radius/2xl (16px), pl 12 — the left
 *          padding lives on the card so each row's bottom border stops
 *          12px short of the left edge, exactly like Figma.
 *   row    py 10 pr 10, min-height 52, 1px border/button/default under
 *          every row except the last, label left / control right.
 *   label  Body 1/Regular text/primary, optional Body 2/Regular
 *          text/secondary description underneath.
 */


/** Grouped card — rows divide themselves with borders that respect pl-12. */
export function SettingsCard({ className, children }: { className?: string; children: ReactNode }) {
  const localize = useTemplateCopy();
  return localize((
    <div
      className={cx(
        "flex w-full flex-col rounded-2xl bg-background-secondary-default ps-3",
        className,
      )}
    >
      {children}
    </div>
  ));
}


