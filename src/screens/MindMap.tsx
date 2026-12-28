import { Download, ZoomIn, ZoomOut } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { runTool } from "../engine/client";
import type { Idea } from "../smart/quotes";
import { save } from "../ui/files";
import { useWidth } from "./shared";

const COLORS = ["#1a56ff", "#7a3df0", "#0b7285", "#c2255c", "#3b5bdb", "#c8281e"], INK = "#0f1420";
const LINE = 19, GAP = 14, ACROSS = 64, WIDEST = 210, PAD = 11, FONT = "Liberation Sans, Helvetica, Arial, sans-serif";

interface Node { idea: Idea; key: string; depth: number; color: string; lines: string[]; width: number; height: number; x: number; y: number; children: Node[]; hidden: number }

const ruler = () => { const context = document.createElement("canvas").getContext("2d")!; context.font = `600 15px ${FONT}`; return (text: string) => context.measureText(text).width; };

/** The ideas from left to right, each one beside the middle of its details. */
function place(map: Idea, closed: Set<string>): { nodes: Node[]; width: number; height: number } {
  const measure = ruler(), nodes: Node[] = [], columns: number[] = [];
  const build = (idea: Idea, key: string, depth: number, color: string): Node => {
    const lines: string[] = [];
    for (const word of idea.text.split(/(?<=[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/u)) {
      if (lines.length && measure(lines.at(-1)! + word) < WIDEST) lines[lines.length - 1] += word;
      else lines.push(word);
    }
    const width = Math.max(...lines.map(measure)) + 2 * PAD;
    columns[depth] = Math.max(columns[depth] ?? 0, width);
    const open = !closed.has(key);
    const node: Node = { idea, key, depth, color, lines, width, height: lines.length * LINE + 2 * PAD - 4, x: 0, y: 0, hidden: open ? 0 : idea.children.length, children: open ? idea.children.map((child, index) => build(child, `${key}.${index}`, depth + 1, depth ? color : COLORS[index % COLORS.length]!)) : [] };
    nodes.push(node);
    return node;
  };
  const root = build(map, "0", 0, INK);
  /** Gives heights from a line on, and says where the next ones can go. */
  const settle = (node: Node, top: number): number => {
    node.x = 20 + columns.slice(0, node.depth).reduce((sum, width) => sum + width + ACROSS, 0);
    let next = top;
    for (const child of node.children) next = settle(child, next);
    const [first, last] = [node.children[0], node.children.at(-1)];
    node.y = first && last ? Math.max(top + node.height / 2, (first.y + last.y) / 2) : top + node.height / 2;
    return Math.max(next, node.y + node.height / 2 + GAP);
  };
  const height = settle(root, 20) + 10;
  return { nodes, height, width: 60 + columns.reduce((sum, width) => sum + width, 0) + ACROSS * (columns.length - 1) };
}

const press = (action: () => void) => ({ role: "button", tabIndex: 0, onClick: action, onKeyDown: (event: KeyboardEvent) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); } } });

export function MindMap({ map, name, onIdea }: { map: Idea; name: string; onIdea: (idea: Idea) => void }) {
  const [closed, setClosed] = useState(() => new Set(map.children.length > 8 || innerWidth < 860 ? map.children.map((_, index) => `0.${index}`) : []));
  const [chosen, setZoom] = useState(0);
  const [attach, room] = useWidth<HTMLDivElement>();
  const drawing = useRef<SVGSVGElement>(null);
  const { nodes, width, height } = place(map, closed);
  const [first] = useState(width), zoom = chosen || Math.min(1, room / first); // all of its width is seen at first
  const toggle = (key: string) => setClosed((all) => (all.has(key) ? new Set([...all].filter((one) => one !== key)) : new Set([...all, key])));
  const svg = () => {
    const copy = drawing.current!.cloneNode(true) as SVGSVGElement;
    copy.setAttribute("width", String(width));
    copy.setAttribute("height", String(height));
    for (const node of copy.querySelectorAll("[role]")) for (const attribute of ["role", "tabindex", "aria-label"]) node.removeAttribute(attribute);
    return { name: `${name}-map.svg`, bytes: new TextEncoder().encode(new XMLSerializer().serializeToString(copy)), type: "image/svg+xml" };
  };
  return (
    <>
      <div className="map-view" ref={attach}>
        <svg ref={drawing} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${width} ${height}`} width={width * zoom} height={height * zoom} fontFamily={FONT} fontSize={15} aria-label={`Mind map of ${name}`}>
          <rect width={width} height={height} fill="#ffffff" />
          {nodes.flatMap((node) => node.children.map((child) => {
            const from = node.x + node.width, middle = (from + child.x) / 2;
            return <path key={child.key} d={`M ${from} ${node.y} C ${middle} ${node.y} ${middle} ${child.y} ${child.x} ${child.y}`} fill="none" stroke={child.color} strokeWidth={child.depth === 1 ? 2.5 : 1.5} opacity={0.7} />;
          }))}
          {nodes.map((node) => {
            const strong = node.depth < 2;
            return (
              <g key={node.key}>
                <g {...press(() => onIdea(node.idea))} aria-label={node.idea.text}>
                  <rect x={node.x} y={node.y - node.height / 2} width={node.width} height={node.height} rx={12} fill={node.depth ? (strong ? node.color : "#ffffff") : INK} stroke={node.color} strokeWidth={1.2} />
                  {node.lines.map((line, index) => <text key={index} x={node.x + PAD} y={node.y - ((node.lines.length - 1) * LINE) / 2 + index * LINE + 5} fill={strong ? "#ffffff" : INK} fontWeight={strong ? 600 : 400}>{line}</text>)}
                </g>
                {node.depth > 0 && node.idea.children.length > 0 && (
                  <g {...press(() => toggle(node.key))} aria-label={node.hidden ? `Show ${node.hidden} details` : "Hide the details"}>
                    <circle cx={node.x + node.width + 12} cy={node.y} r={20} fill="#ffffff" fillOpacity={0} />
                    <circle cx={node.x + node.width + 12} cy={node.y} r={9} fill="#ffffff" stroke={node.color} strokeWidth={1.5} />
                    <text x={node.x + node.width + 12} y={node.y + 4} textAnchor="middle" fontSize={12} fill={node.color}>{node.hidden ? node.hidden : "\u2212"}</text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      <div className="row">
        <button type="button" className="button" aria-label="Smaller" onClick={() => setZoom(Math.max(0.4, zoom / 1.25))}><ZoomOut aria-hidden /></button>
        <button type="button" className="button" aria-label="Larger" onClick={() => setZoom(Math.min(2.5, zoom * 1.25))}><ZoomIn aria-hidden /></button>
        <button type="button" className="button" onClick={async () => save((await runTool("svg-to-pdf", [svg()], {}, () => {}, new AbortController().signal)).files[0]!)}><Download aria-hidden /> PDF</button>
        <button type="button" className="button" onClick={() => save(svg())}><Download aria-hidden /> SVG</button>
      </div>
    </>
  );
}
