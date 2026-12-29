import type { Range } from "xlsx";
import { tinted, type Theme } from "./color";
import { attr, kid, kids, number } from "./dom";

/** The looks of the parts of a table, as CSS. The lines are apart, since those of the frame are not those between the cells: `striped` is between the bands, and `besideEnds` inside the first and the last column. */
interface Style { whole: string; header: string; total: string; stripes: [string, string]; first: string; last: string; frame: Partial<Record<Side, string>>; rows: string; columns: string; striped: string; besideEnds: string; underHeader: string; overTotal: string }
type Side = "top" | "bottom" | "left" | "right";

const COLORS = ["dk1", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6"];
const PLAIN: Style = { whole: "", header: "font-weight:700", total: "font-weight:700", stripes: ["", ""], first: "font-weight:700", last: "font-weight:700", frame: {}, rows: "", columns: "", striped: "", besideEnds: "", underHeader: "", overTotal: "" };

/** The styles that come with Excel, as the standard of Office files lists them: seven colors for each kind, the first one black. */
function builtIn(name: string, theme: Theme): Style | undefined {
  const [, family, digits] = /^TableStyle(Light|Medium|Dark)(\d+)$/.exec(name) ?? [];
  if (!family) return undefined;
  const at = Number(digits) - 1;
  const [group, base, isBlack] = [Math.floor(at / 7), theme[COLORS[at % 7]!]!, at % 7 === 0];
  const [black, white, gray, darker] = [`#${theme.dk1}`, `#${theme.lt1}`, `#${tinted(theme.lt1!, -0.15)}`, `#${tinted(theme.lt1!, -0.35)}`];
  const shade = (tint: number): string => `#${tinted(base, tint)}`;
  // The styles in black take their light parts from the white of the theme, and their lines stay black.
  const [color, light, lighter, soft] = [`#${base}`, isBlack ? darker : shade(0.6), isBlack ? gray : shade(0.8), isBlack ? black : shade(0.4)];
  const line = (ink: string, kind = "0.75pt solid"): string => `${kind} ${ink}`;
  const around = (ink: string): Style["frame"] => ({ top: line(ink), bottom: line(ink), left: line(ink), right: line(ink) });
  const on = (back: string): string => `background:${back};color:${white};font-weight:700`;
  const filled = on(color);
  if (family === "Light") {
    if (group === 0) return { ...PLAIN, whole: isBlack ? "" : `color:${shade(-0.25)}`, stripes: [`background:${lighter}`, ""], frame: { top: line(color), bottom: line(color) }, underHeader: line(color), overTotal: line(color) };
    if (group === 1) return { ...PLAIN, header: filled, frame: around(color), striped: line(color), overTotal: line(color, "2pt double") };
    return { ...PLAIN, stripes: [`background:${lighter}`, ""], frame: around(color), rows: line(color), columns: line(color), underHeader: line(color, "1.5pt solid"), overTotal: line(color, "2pt double") };
  }
  if (family === "Medium") {
    if (group === 0) return { ...PLAIN, header: filled, stripes: [`background:${lighter}`, ""], frame: around(soft), rows: line(soft), overTotal: line(color, "2pt double") };
    if (group === 1) return { ...PLAIN, whole: `background:${lighter}`, header: filled, total: filled, first: filled, last: filled, stripes: [`background:${light}`, ""], rows: line(white), columns: line(white), underHeader: line(white, "2pt solid"), overTotal: line(white, "2pt solid") };
    const ends = { top: line(black, "1.5pt solid"), bottom: line(black, "1.5pt solid") };
    if (group === 2) return { ...PLAIN, header: filled, total: "", first: filled, last: filled, stripes: [`background:${gray}`, ""], frame: isBlack ? { ...around(black), ...ends } : ends, ...(isBlack && { rows: line(black), columns: line(black) }), underHeader: line(black, "1.5pt solid"), overTotal: line(black, "2pt double") };
    return { ...PLAIN, whole: `background:${lighter}`, stripes: [`background:${light}`, ""], frame: around(soft), rows: line(soft), columns: line(soft), overTotal: line(color, "1.5pt solid") };
  }
  if (group === 0) {
    const [body, band, total] = isBlack ? [shade(0.45), shade(0.25), shade(0.15)] : [color, shade(-0.25), shade(-0.5)];
    return { ...PLAIN, whole: `background:${body};color:${white}`, header: on(black), total: on(total), first: on(band), last: on(band), stripes: [`background:${band}`, ""], besideEnds: line(white, "1.5pt solid"), underHeader: line(white, "1.5pt solid"), overTotal: line(white, "1.5pt solid") };
  }
  // The last four take two colors each.
  const [body, head] = [["dk1", "dk1"], ["accent1", "accent2"], ["accent3", "accent4"], ["accent5", "accent6"]][at - 7]!.map((one) => theme[one]!) as [string, string];
  const [back, band] = at === 7 ? [gray, darker] : [`#${tinted(body, 0.8)}`, `#${tinted(body, 0.6)}`];
  return { ...PLAIN, whole: `background:${back}`, header: `background:#${head};color:${white}`, stripes: [`background:${band}`, ""], overTotal: line(black, "2pt double") };
}

/** A style that somebody made, from the looks that it names. `cssOf` gives the letters and the fill of a look, `linesOf` its lines by side. */
function own(style: Element, looks: Element[], cssOf: (look: Element) => string, linesOf: (look: Element) => Record<string, string>): Style {
  const part = (name: string): Element | undefined => { const found = kids(style).find((one) => attr(one, "type") === name); return found && looks[Number(attr(found, "dxfId"))]; };
  const css = (name: string): string => { const look = part(name); return look ? cssOf(look) : ""; };
  const lines = (name: string): Record<string, string> => { const look = part(name); return look ? linesOf(look) : {}; };
  const { horizontal = "", vertical = "", ...frame } = lines("wholeTable");
  return { whole: css("wholeTable"), header: css("headerRow"), total: css("totalRow"), stripes: [css("firstRowStripe"), css("secondRowStripe")], first: css("firstColumn"), last: css("lastColumn"), frame, rows: horizontal, columns: vertical, striped: lines("firstRowStripe").top ?? "", besideEnds: lines("firstColumn").right ?? "", underHeader: lines("headerRow").bottom ?? "", overTotal: lines("totalRow").top ?? "" };
}

/** What the style of a table gives to its cells, by row and column from 1. The rows after `lastRow` are empty. */
export function tableLooks(table: Element, styles: Element | undefined, theme: Theme, areaOf: (written: string) => Range, lastRow: number, cssOf: (look: Element) => string, linesOf: (look: Element) => Record<string, string>): [row: number, column: number, css: string][] {
  const info = kid(table, "tableStyleInfo");
  const name = attr(info, "name") ?? "";
  const custom = kids(kid(styles, "tableStyles")).find((one) => attr(one, "name") === name);
  const style = custom ? own(custom, kids(kid(styles, "dxfs")), cssOf, linesOf) : builtIn(name, theme);
  if (!style) return [];
  const isOn = (setting: string): boolean => /^(1|true)$/.test(attr(info, setting) ?? "");
  const { s, e } = areaOf(attr(table, "ref")!);
  const [firstBody, afterBody] = [s.r + number(attr(table, "headerRowCount") ?? "1"), e.r + 1 - number(attr(table, "totalsRowCount"))];
  const [hasRows, hasColumns, hasFirst, hasLast] = ["showRowStripes", "showColumnStripes", "showFirstColumn", "showLastColumn"].map(isOn);
  const [between, beside] = [style.rows || (hasRows ? style.striped : ""), style.columns || (hasColumns ? style.striped : "")];
  /** The line after a column. */
  const betweenColumns = (column: number): string => (((column === s.c && hasFirst) || (column === e.c - 1 && hasLast)) && style.besideEnds) || beside;
  const found: [number, number, string][] = [];
  for (let row = s.r; row <= Math.min(e.r, lastRow - 1); row++) for (let column = s.c; column <= e.c; column++) {
    const [isHeader, isTotal] = [row < firstBody, row >= afterBody];
    const stripe = isHeader || isTotal ? "" : (hasRows && style.stripes[(row - firstBody) % 2]) || (hasColumns && style.stripes[(column - s.c) % 2]) || "";
    const side = (column === s.c && hasFirst && style.first) || (column === e.c && hasLast && style.last) || "";
    const lines: Record<Side, string | undefined> = {
      top: isTotal && row === afterBody ? style.overTotal : row === s.r ? style.frame.top : row === firstBody ? style.underHeader || between : between,
      bottom: row === e.r ? style.frame.bottom : row === firstBody - 1 ? style.underHeader || between : row === afterBody - 1 ? style.overTotal : between,
      left: column === s.c ? style.frame.left : betweenColumns(column - 1), right: column === e.c ? style.frame.right : betweenColumns(column),
    };
    found.push([row + 1, column + 1, [style.whole, stripe, side, isHeader ? style.header : isTotal ? style.total : "", ...Object.entries(lines).map(([at, line]) => (line ? `border-${at}:${line}` : ""))].filter(Boolean).join(";")]);
  }
  return found;
}
