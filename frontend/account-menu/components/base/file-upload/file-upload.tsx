"use client";

import { useTemplateCopy } from "@/components/foundations/template-copy/template-copy";
import { useState, type ReactNode } from "react";
import { RiUploadCloud2Line } from "@remixicon/react";
import { cx } from "@/utils/cx";

/**
 * BoardUI FileUpload, adapted for selection before form submission. The
 * form owns its native input, validation, preview and actual upload. Avoid
 * running the demo progress timer or reporting success before the save.
 */
export interface FileUploadProps {
  input: HTMLInputElement;
  onSelect: (file: File) => void;
  label: string;
  description?: string;
  title?: string;
  className?: string;
  /** A custom preview can use the same picker, keyboard and drop handling. */
  children?: ReactNode;
}

export function FileUpload({ input, onSelect, label, description, title, className, children }: FileUploadProps) {
  const localize = useTemplateCopy();
  const [dragOver, setDragOver] = useState(false);
  const busy = input.disabled;

  return localize(
    <div
      role="button"
      tabIndex={busy ? -1 : 0}
      aria-label={label}
      aria-description={description}
      aria-disabled={busy}
      data-dragging={dragOver || undefined}
      onClick={() => !input.disabled && input.click()}
      onKeyDown={(event) => {
        if (!input.disabled && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          input.click();
        }
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!input.disabled) setDragOver(true);
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setDragOver(false);
        const droppedFile = event.dataTransfer.files?.[0];
        if (droppedFile && !input.disabled) onSelect(droppedFile);
      }}
      className={cx(
        "group relative h-[164px] w-full shrink-0 rounded-2xl outline-none",
        "transition-colors duration-300 ease-out",
        busy ? "cursor-not-allowed bg-background-primary-disabled" : "cursor-pointer bg-background-secondary-default",
        "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring",
        className,
      )}
    >
      {children ?? (
        <>
          <div
            aria-hidden
            className={cx(
              "pointer-events-none absolute inset-0 rounded-2xl border-2 border-dashed",
              dragOver
                ? "border-border-button-active"
                : "border-border-checkbox-default group-hover:border-border-button-active",
              "transition-[opacity,border-color] duration-300 ease-out",
              busy && "opacity-50",
            )}
          />

          <div className="board-upload-content flex h-full items-center justify-center gap-2 text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-file-upload-icon-background p-2.5">
              <RiUploadCloud2Line
                className="size-6 shrink-0 text-file-upload-icon-foreground transition-colors duration-150 ease group-hover:text-file-upload-icon-foreground-hover"
                aria-hidden
              />
            </span>
            <div className="flex min-w-0 flex-col items-center gap-1">
              {title && <span className="text-headline-medium text-text-primary">{title}</span>}
              <span className="text-body-medium text-text-secondary">
                <span className="text-accent-500">{label}</span>
                {description && " 或拖放到这里"}
              </span>
              {description && <span className="text-body-2-regular text-text-tertiary">{description}</span>}
            </div>
          </div>
        </>
      )}
    </div>,
  );
}
