import { ObjectsIcon } from "@/components/icons";

export function BuildingHeader({
  eyebrow,
  name,
  logoDataUrl,
  subtitle,
}: {
  eyebrow?: string;
  name: string;
  logoDataUrl: string | null;
  subtitle?: React.ReactNode;
}) {
  return (
    <div className="building-header">
      {logoDataUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoDataUrl} alt="" className="building-header-logo" />
      ) : (
        <div className="building-header-icon">
          <ObjectsIcon />
        </div>
      )}
      <div>
        {eyebrow && <div className="building-header-eyebrow">{eyebrow}</div>}
        <h1 className="building-header-name">{name}</h1>
        {subtitle && <div className="muted">{subtitle}</div>}
      </div>
    </div>
  );
}
