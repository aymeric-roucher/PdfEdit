import type { CSSProperties } from "react";
import type { Entry } from "../catalog";
import type { InputFile } from "../types";
import { go } from "./router";

export interface LinkItem { href: string; name: string; blurb: string; icon: Entry["icon"]; color: string }

export const tint = (color: string) => ({ "--tint": color }) as CSSProperties;

export function Badge({ icon: Icon }: Pick<LinkItem, "icon">) {
  return <span className="badge"><Icon aria-hidden /></span>;
}

export function Links({ items, files = [] }: { items: LinkItem[]; files?: InputFile[] }) {
  return (
    <ul className="tools">
      {items.map(({ href, name, blurb, icon, color }) => (
        <li key={href} style={tint(color)}><a href={href} onClick={(event) => { if (files.length) { event.preventDefault(); go(href, files); } }}><Badge icon={icon} /><span><b>{name}</b><small>{blurb}</small></span></a></li>
      ))}
    </ul>
  );
}
