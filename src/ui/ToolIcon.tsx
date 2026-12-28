import { ArrowRightFromLine, ArrowRightToLine, Eye, FilePlus, Gauge, Layers, PenLine, ShieldCheck, Sparkles, type LucideIcon } from "lucide-react";
import type { Group, Tool } from "../types";

const ICONS: Record<Group, LucideIcon> = { Organize: Layers, Edit: PenLine, "Convert from PDF": ArrowRightFromLine, "Convert to PDF": ArrowRightToLine, Optimize: Gauge, Security: ShieldCheck, View: Eye, Create: FilePlus, Smart: Sparkles };

export function ToolIcon({ tool }: { tool: Tool }) {
  const Icon = ICONS[tool.group];
  return <Icon aria-hidden className="tool-icon" />;
}
