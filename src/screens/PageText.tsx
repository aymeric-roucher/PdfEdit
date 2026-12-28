import { useEffect, useState } from "react";
import { engine } from "../engine/client";
import type { Line, PageLink } from "../engine/views";

const measure = (() => {
  let context: CanvasRenderingContext2D | undefined;
  return (text: string): number => {
    context ??= document.createElement("canvas").getContext("2d")!;
    context.font = "100px sans-serif";
    return context.measureText(text).width / 100;
  };
})();

/** The text of a page, invisible, over its picture: it can be selected, copied and read by a screen reader. */
export function PageText({ pdf, page, scale }: { pdf: string; page: number; scale: number }) {
  const [lines, setLines] = useState<Line[]>([]);
  useEffect(() => {
    let alive = true;
    void engine().lines(pdf, page).then((found) => { if (alive) setLines(found); });
    return () => { alive = false; };
  }, [pdf, page]);
  return (
    <div className="page-text">
      {lines.map(({ text, box: [left, top, right, bottom], angle }, index) => {
        const upright = Math.abs(Math.sin((angle * Math.PI) / 180)) > 0.7;
        const [length, height] = (upright ? [bottom - top, right - left] : [right - left, bottom - top]).map((side) => side * scale) as [number, number];
        const start = angle === 90 ? [right, top] : angle === -90 ? [left, bottom] : [left, top];
        return <div key={index} style={{ left: start[0]! * scale, top: start[1]! * scale, fontSize: height, lineHeight: 1, transform: `rotate(${upright ? angle : 0}deg) scaleX(${length / (measure(text) * height)})` }}>{text}</div>;
      })}
    </div>
  );
}

const SAFE = /^(https?|mailto|tel):/i;

export function PageLinks({ pdf, page, scale, onPage }: { pdf: string; page: number; scale: number; onPage: (page: number) => void }) {
  const [links, setLinks] = useState<PageLink[]>([]);
  useEffect(() => {
    let alive = true;
    void engine().links(pdf, page).then((found) => { if (alive) setLinks(found); });
    return () => { alive = false; };
  }, [pdf, page]);
  return links.map(({ box: [left, top, right, bottom], uri, page: target }, index) => {
    const style = { left: left * scale, top: top * scale, width: (right - left) * scale, height: (bottom - top) * scale };
    if (target >= 0) return <button key={index} type="button" className="page-link" title={`Go to page ${target + 1}`} aria-label={`Go to page ${target + 1}`} style={style} onClick={() => onPage(target)} />;
    return SAFE.test(uri) ? <a key={index} className="page-link" title={uri} aria-label={uri} style={style} href={uri} target="_blank" rel="noopener noreferrer" /> : null;
  });
}
