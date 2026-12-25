"use client";

import { useTemplateCopy } from "@/components/foundations/template-copy/template-copy";

import type { ComponentType, ReactNode } from "react";
import { SettingsCard } from "@/components/application/settings/settings-rows";
import { cx } from "@/utils/cx";


/**
 * Row chrome for the Account page. It is the settings modal's card and row
 * recipe (SettingsCard, a 52px row, a hairline under every row but the last)
 * made to fit a full-width page: the card is a size container, and a row
 * that holds a field drops its control under the label, full width, while
 * the card is narrower than 512px, instead of crushing the label. A row
 * with a button drops it under the label at the same width; a switch stays
 * beside the label.
 */

type IconComponent = ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>;

/** Width of a field control in a side-by-side row. */
export const ACCOUNT_FIELD = "w-full @lg:w-[300px] @lg:shrink-0";

/** A compact 32px select trigger, the height of a small Input. */
export const ACCOUNT_SELECT_TRIGGER = "h-8 w-full px-2.5 py-1.5";

/** SettingsCard as a size container, so rows can respond to its width. */
export function AccountCard({ className, children }: { className?: string; children: ReactNode }) {
  const localize = useTemplateCopy();
  return localize(<SettingsCard className={cx("@container", className)}>{children}</SettingsCard>);
}

export function AccountRow({
  label,
  description,
  badge,
  stack = false,
  inline = false,
  children,
}: {
  label: string;
  description?: ReactNode;
  /** Inline status next to the label (a "Verified" chip). */
  badge?: ReactNode;
  /** A field: in a narrow card it drops under the label at full width. */
  stack?: boolean;
  /** A switch: it stays beside the label at any width. Without `stack` or
   *  `inline`, the control is a button that drops under the label, at its
   *  own width, in a narrow card. */
  inline?: boolean;
  children?: ReactNode;
}) {
  const localize = useTemplateCopy();
  return localize((
    <div
      className={cx(
        "flex min-h-[52px] w-full gap-x-4 gap-y-2 border-b border-separator-border py-2.5 pe-2.5 last:border-b-0",
        inline
          ? "relative items-center justify-between"
          : cx("flex-col @lg:flex-row @lg:items-center @lg:justify-between", !stack && "items-start"),
      )}
    >
      <div className="flex min-w-0 flex-col">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <p className="text-body-regular text-text-primary">{label}</p>
          {badge}
        </div>
        {description && <div className="text-body-2-regular text-text-secondary">{description}</div>}
      </div>
      {stack ? children : children && <div className="flex shrink-0 items-center gap-1.5">{children}</div>}
    </div>
  ));
}

/** A list row: a 36px tile, a title with an optional badge, one meta line,
 *  and trailing actions. Used for passkeys, sessions and sign-in providers. */
export function AccountListRow({
  tile,
  title,
  badge,
  meta,
  children,
}: {
  tile: ReactNode;
  title: ReactNode;
  badge?: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  const localize = useTemplateCopy();
  return localize((
    <div className="relative flex w-full items-center gap-3 border-b border-separator-border py-2.5 pe-2.5 last:border-b-0">
      {tile}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <p className="min-w-0 text-body-medium break-words text-text-primary">{title}</p>
          {badge}
        </div>
        {meta && <p className="text-body-2-regular break-words text-text-secondary">{meta}</p>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-1.5">{children}</div>}
    </div>
  ));
}

/** Neutral 36px icon tile on the grey card. */
export function AccountIconTile({ icon: Icon }: { icon: IconComponent }) {
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-background-tertiary-default">
      <Icon className="size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />
    </span>
  );
}


