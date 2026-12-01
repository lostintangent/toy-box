import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { MoreHorizontal, Pin } from "lucide-react";
import type { EntityGroup } from "@/shared/entityGroup";
import { Button } from "@/shared/ui/button";
import { ScrollableFade } from "@/shared/ui/scrollable-fade";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { useViewport } from "@/shared/hooks/useViewport";
import { cn } from "@/shared/utils";
import { SidebarStatus } from "./SidebarStatus";

export type SidebarListItemProps = Omit<
  ComponentProps<"button">,
  "children" | "className" | "title"
> & {
  title: string;
  titleContent?: ReactNode;
  titleControl?: ReactNode;
  icon?: ReactNode;
  /** A pinned item shows the pin beside its title. */
  group?: EntityGroup;
  time?: ReactNode;
  badge?: ReactNode;
  menuItems: ReactNode;
  menuDisabled?: boolean;
  status?: SidebarStatus;
  isActive?: boolean;
  className?: string;
  buttonClassName?: string;
  titleClassName?: string;
};

export function SidebarListItem({
  title,
  titleContent,
  titleControl,
  icon,
  time,
  badge,
  menuItems,
  menuDisabled = false,
  status,
  isActive = false,
  className,
  buttonClassName,
  titleClassName,
  ...props
}: SidebarListItemProps) {
  return (
    <SidebarListItemLayout
      isActive={isActive}
      className={className}
      action={
        <SidebarListItemAction title={title} status={status} menuDisabled={menuDisabled}>
          {menuItems}
        </SidebarListItemAction>
      }
    >
      <SidebarListItemButton
        {...props}
        title={title}
        titleContent={titleContent}
        titleControl={titleControl}
        icon={icon}
        time={time}
        badge={badge}
        isActive={isActive}
        buttonClassName={buttonClassName}
        titleClassName={titleClassName}
      />
    </SidebarListItemLayout>
  );
}

export function SidebarListItemLayout({
  isActive,
  className,
  action,
  children,
}: {
  isActive: boolean;
  className?: string;
  action: ReactNode;
  children: ReactNode;
}) {
  const { hydrated, isMobile } = useViewport();
  const itemRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isActive || !hydrated || isMobile) return;
    itemRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [hydrated, isActive, isMobile]);

  return (
    <div
      ref={itemRef}
      className={cn(
        "flex items-center justify-between rounded-lg px-2 py-2 transition-colors [--surface-background:var(--color-panel)]",
        isActive
          ? "bg-(--surface-background) ring-1 ring-border/70 [--surface-background:color-mix(in_srgb,var(--color-foreground)_24%,var(--color-panel))]"
          : // An open preview card keeps its row highlighted while the pointer is inside it.
            "hover:bg-(--surface-background) hover:[--surface-background:color-mix(in_srgb,var(--color-foreground)_14%,var(--color-panel))] has-[[data-slot=preview-card-trigger][data-popup-open]]:bg-(--surface-background) has-[[data-slot=preview-card-trigger][data-popup-open]]:[--surface-background:color-mix(in_srgb,var(--color-foreground)_14%,var(--color-panel))]",
        className,
      )}
    >
      {children}
      {action}
    </div>
  );
}

export function SidebarListItemButton({
  title,
  titleContent,
  titleControl,
  icon,
  group,
  time,
  badge,
  isActive,
  buttonClassName,
  titleClassName,
  ...props
}: Omit<SidebarListItemProps, "className" | "menuDisabled" | "menuItems" | "status"> & {
  isActive: boolean;
}) {
  return (
    <div className="mr-2 grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)]">
      {titleControl && (
        <div className="z-10 col-start-1 row-start-1 flex items-center mr-1.5">{titleControl}</div>
      )}
      <button
        {...props}
        aria-current={isActive ? "page" : undefined}
        className={cn(
          "col-span-2 col-start-1 row-span-2 row-start-1 grid min-w-0 grid-cols-subgrid grid-rows-subgrid text-left",
          buttonClassName,
        )}
      >
        <ScrollableFade
          className={cn(
            "col-start-2 row-start-1 flex items-center gap-1.5 whitespace-nowrap text-sm",
            titleClassName,
          )}
        >
          {icon}
          {group === "pinned" && <Pin className="size-3.5 shrink-0 text-accent" aria-hidden />}
          <span className="min-h-[1lh] shrink-0">{titleContent ?? title}</span>
        </ScrollableFade>
        {(time || badge) && (
          <span className="col-span-2 col-start-1 row-start-2 mt-1 flex min-w-0 items-center gap-1.5">
            {time && (
              <span className="shrink-0 overflow-hidden text-ellipsis whitespace-nowrap text-sm text-foreground/70">
                {time}
              </span>
            )}
            {badge}
          </span>
        )}
      </button>
    </div>
  );
}

export function SidebarListItemAction({
  title,
  status,
  menuDisabled,
  children,
}: {
  title: string;
  status?: SidebarStatus;
  menuDisabled: boolean;
  children: ReactNode;
}) {
  if (status) return <SidebarStatus status={status} className="ml-2 size-8" />;

  return (
    <SidebarListItemMenu title={title} disabled={menuDisabled}>
      {children}
    </SidebarListItemMenu>
  );
}

function SidebarListItemMenu({
  title,
  disabled,
  children,
}: {
  title: string;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            disabled={disabled}
            className="ml-2 h-8 w-8 shrink-0"
            aria-label={`Actions for ${title}`}
          />
        }
      >
        <MoreHorizontal className="h-4 w-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}
