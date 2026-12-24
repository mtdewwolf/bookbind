import type { LucideIcon } from "lucide-react";
import { Moon, Sun } from "lucide-react";
import { type ReactNode, useState } from "react";
import { BUILD_VERSION, CHANNEL_SPEC } from "./build";
import { session } from "./session";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="brand" title={`${CHANNEL_SPEC.productName} v${BUILD_VERSION}`}>
      <svg aria-hidden="true" width="28" height="28" viewBox="0 0 32 32" fill="none">
        <title>{CHANNEL_SPEC.productName}</title>
        <path
          fill="currentColor"
          d="M2 5.4c5-.2 9.6 1.8 13 5.1v17C11.6 24 7.4 22.7 2 22.8zM30 5.4c-5-.2-9.6 1.8-13 5.1v17c3.4-3.5 7.6-4.8 13-4.7z"
        />
        <path
          stroke="var(--background)"
          strokeWidth="1.5"
          strokeLinecap="round"
          d="M6 10c2 .4 3.8 1.1 5.5 2.4m-5.5 2c2 .4 3.8 1.1 5.5 2.4m9-4.4c1.7-1.3 3.5-2 5.5-2.4m-5.5 6.8c1.7-1.3 3.5-2 5.5-2.4"
        />
      </svg>
      {!compact && <span className="brand-name">Bookbind</span>}
      {CHANNEL_SPEC.badge && (
        <span className="channel-badge" data-channel={CHANNEL_SPEC.id}>
          {CHANNEL_SPEC.badge}
        </span>
      )}
    </span>
  );
}

export function IconButton({
  label,
  icon: Icon,
  onClick,
  pressed,
  disabled,
  className,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={label}
          type="button"
          variant="ghost"
          size="icon-sm"
          className={className}
          onClick={onClick}
          aria-pressed={pressed}
          disabled={disabled}
        >
          <Icon size={17} />
        </Button>
      </TooltipTrigger>
      <TooltipContent sideOffset={5}>{label}</TooltipContent>
    </Tooltip>
  );
}
export function Theme() {
  const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));
  return (
    <IconButton
      label={dark ? "Light theme" : "Dark theme"}
      icon={dark ? Sun : Moon}
      onClick={() => {
        setDark(!dark);
        document.documentElement.classList.toggle("dark", !dark);
        localStorage.setItem("bookbind.theme", dark ? "light" : "dark");
      }}
    />
  );
}
export function Modal({
  title,
  description,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className={`studio-modal ${wide ? "wide" : ""}`}>
        <DialogHeader>
          <DialogTitle className="heading">{title}</DialogTitle>
          <DialogDescription className={description ? "modal-description" : "sr-only"}>
            {description || title}
          </DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}
export function useAction() {
  const [busy, setBusy] = useState(false);
  return {
    busy,
    run: async (task: () => Promise<unknown>) => {
      if (busy) return;
      setBusy(true);
      try {
        await task();
      } catch (error) {
        session.report(error);
      } finally {
        setBusy(false);
      }
    },
  };
}
export function dateLabel(time: number) {
  return new Date(time).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
export function countLabel(count: number, word: string) {
  return `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;
}
