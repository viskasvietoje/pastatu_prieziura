import { ObjectsIcon } from "@/components/icons";
import { StickyHeader } from "@/components/sticky-header";

export function BuildingHeader({
  eyebrow,
  name,
  logoDataUrl,
  subtitle,
  actions,
}: {
  eyebrow?: string;
  name: string;
  logoDataUrl: string | null;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const logo = (size: "" | " small") =>
    logoDataUrl ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={logoDataUrl} alt="" className={`building-header-logo${size}`} />
    ) : (
      <div className={`building-header-icon${size}`}>
        <ObjectsIcon />
      </div>
    );
  return (
    <StickyHeader
      compact={
        <div className="compact-header">
          {logo(" small")}
          <div>
            <div className="compact-header-name">{name}</div>
            {typeof subtitle === "string" && <div className="muted">{subtitle}</div>}
          </div>
        </div>
      }
    >
      <div className="building-header">
        <div className="building-header-left">
          {logo("")}
          <div>
            {eyebrow && <div className="building-header-eyebrow">{eyebrow}</div>}
            <h1 className="building-header-name">{name}</h1>
            {subtitle && <div className="muted">{subtitle}</div>}
          </div>
        </div>
        {actions && <div className="building-header-actions">{actions}</div>}
      </div>
    </StickyHeader>
  );
}
