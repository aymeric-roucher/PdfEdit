import { SITE } from "../site";
import { toolById } from "../tools";

export function pageTitle(path: string): string {
  const tool = toolById.get(path.slice(1));
  return tool ? `${tool.name}, free and without limits | ${SITE.name}` : `${SITE.name}: every PDF tool, free, with no account`;
}
