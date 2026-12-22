import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { type SportFilter } from "@/lib/sport-filter";
import { cn } from "@/lib/utils";

const OPTIONS: { value: SportFilter; label: string }[] = [
  { value: "all", label: "Ambos" },
  { value: "tennis", label: "Tênis" },
  { value: "pickleball", label: "Pickleball" },
];

export function SportFilterToggle({
  value,
  onChange,
  label = "Esporte",
  className,
}: {
  value: SportFilter;
  onChange: (v: SportFilter) => void;
  label?: string | null;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1", className)}>
      {label && <Label className="text-xs">{label}</Label>}
      <div
        role="radiogroup"
        aria-label={label ?? "Esporte"}
        className="flex w-fit rounded-md border p-0.5 gap-0.5"
      >
        {OPTIONS.map((opt) => (
          <Button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={value === opt.value}
            size="sm"
            variant={value === opt.value ? "default" : "ghost"}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
