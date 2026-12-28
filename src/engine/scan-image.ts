export type Point = [x: number, y: number];
export type Corners = [topLeft: Point, topRight: Point, bottomRight: Point, bottomLeft: Point];
export type Look = "color" | "gray" | "black" | "photo";

const WHOLE: Corners = [[0, 0], [1, 0], [1, 1], [0, 1]];

const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const areaOf = (points: Point[]) => Math.abs(points.reduce((sum, [x, y], index) => { const [u, v] = points[(index + 1) % points.length]!; return sum + x * v - u * y; }, 0)) / 2;

function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: Point[]) => {
    const chain: Point[] = [];
    for (const point of list) {
      while (chain.length > 1 && cross(chain.at(-2)!, chain.at(-1)!, point) <= 0) chain.pop();
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** The four corners that keep the most of a rounded shape. */
function fourCorners(points: Point[]): Point[] {
  const corners = [...points];
  while (corners.length > 4) {
    let [least, at] = [Infinity, 0];
    for (let index = 0; index < corners.length; index++) {
      const loss = Math.abs(cross(corners[index]!, corners[(index + corners.length - 1) % corners.length]!, corners[(index + 1) % corners.length]!));
      if (loss < least) [least, at] = [loss, index];
    }
    corners.splice(at, 1);
  }
  return corners;
}

/** Clockwise from the corner nearest to the top left. */
function inOrder(points: Point[]): Corners {
  const [cx, cy] = [0, 1].map((axis) => points.reduce((sum, point) => sum + point[axis]!, 0) / 4) as [number, number];
  const around = [...points].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  const first = around.reduce((best, [x, y], index) => (x + y < around[best]![0] + around[best]![1] ? index : best), 0);
  return [0, 1, 2, 3].map((step) => around[(first + step) % 4]!) as Corners;
}

/** Finds a sheet of paper in a small photo: the light shape with four sides that stands out most. Corners go from 0 to 1. Without one, it is the whole photo. */
export function findPaper({ data, width, height }: ImageData): Corners {
  const total = width * height;
  // Paper is light and without color, so the darkest of the three colors tells it from wood, skin or cloth.
  const raw = new Float32Array(total);
  for (let index = 0; index < total; index++) raw[index] = Math.min(data[index * 4]!, data[index * 4 + 1]!, data[index * 4 + 2]!);
  const light = new Float32Array(total);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let [sum, count] = [0, 0];
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) { sum += raw[v * width + u]!; count++; }
      light[y * width + x] = sum / count;
    }
  }
  const at = (x: number, y: number) => light[Math.max(0, Math.min(height - 1, Math.round(y))) * width + Math.max(0, Math.min(width - 1, Math.round(x)))]!;

  let best = { score: 0.12, corners: WHOLE };
  for (let threshold = 60; threshold <= 235; threshold += 12) {
    const seen = new Uint8Array(total);
    const queue = new Int32Array(total);
    for (let start = 0; start < total; start++) {
      if (seen[start] || light[start]! < threshold) continue;
      let [read, write] = [0, 0];
      queue[write++] = start;
      seen[start] = 1;
      const [low, high] = [new Int32Array(height).fill(width), new Int32Array(height).fill(-1)];
      while (read < write) {
        const place = queue[read++]!;
        const [x, y] = [place % width, Math.floor(place / width)];
        low[y] = Math.min(low[y]!, x);
        high[y] = Math.max(high[y]!, x);
        for (const next of [x ? place - 1 : -1, x < width - 1 ? place + 1 : -1, place - width, place + width]) {
          if (next < 0 || next >= total || seen[next] || light[next]! < threshold) continue;
          seen[next] = 1;
          queue[write++] = next;
        }
      }
      if (write < total * 0.1) continue;
      const edge: Point[] = [];
      for (let y = 0; y < height; y++) if (high[y]! >= 0) edge.push([low[y]!, y], [high[y]!, y]);
      const outline = hull(edge);
      if (outline.length < 4) continue;
      const corners = fourCorners(outline);
      const area = areaOf(corners);
      const square = area / areaOf(outline); // 1 when the shape has just four sides
      // How much darker it is just outside each side. A side along the edge of the photo says nothing.
      const middle: Point = [corners.reduce((sum, [x]) => sum + x, 0) / 4, corners.reduce((sum, [, y]) => sum + y, 0) / 4];
      let contrast = 0;
      for (let side = 0; side < 4; side++) {
        const [a, b] = [corners[side]!, corners[(side + 1) % 4]!];
        for (let step = 1; step < 12; step++) {
          const [x, y] = [a[0] + ((b[0] - a[0]) * step) / 12, a[1] + ((b[1] - a[1]) * step) / 12];
          const reach = 4 / Math.max(1, Math.hypot(x - middle[0], y - middle[1]));
          const [dx, dy] = [(x - middle[0]) * reach, (y - middle[1]) * reach];
          if (x + dx < 0 || y + dy < 0 || x + dx >= width || y + dy >= height) continue;
          contrast += Math.max(0, Math.min(1, (at(x - dx, y - dy) - at(x + dx, y + dy)) / 60)) / 44;
        }
      }
      const score = square ** 6 * Math.sqrt(area / total) * contrast;
      if (score > best.score) best = { score, corners: inOrder(corners).map(([x, y]) => [Math.min(1, Math.max(0, (x + 0.5) / width)), Math.min(1, Math.max(0, (y + 0.5) / height))]) as Corners };
    }
  }
  if (best.corners === WHOLE) return WHOLE;
  // A little inside, so that no border of the table shows.
  const [cx, cy] = [0, 1].map((axis) => best.corners.reduce((sum, corner) => sum + corner[axis]!, 0) / 4) as [number, number];
  return best.corners.map(([x, y]) => [x + (cx - x) * 0.012, y + (cy - y) * 0.012]) as Corners;
}

/** The numbers that send the unit square to four points. */
function projection([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]: Corners): number[] {
  const [dx1, dx2, dx3, dy1, dy2, dy3] = [x1 - x2, x3 - x2, x0 - x1 + x2 - x3, y1 - y2, y3 - y2, y0 - y1 + y2 - y3];
  const under = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / under;
  const h = (dx1 * dy3 - dx3 * dy1) / under;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
}

/** The size of the paper seen between four corners, in pixels of the photo. A shape close to a known paper takes its exact proportions. */
export function paperSize(corners: Corners, photo: { width: number; height: number }, proportion: number | null): { width: number; height: number } {
  const [a, b, c, d] = corners.map(([x, y]) => [x * photo.width, y * photo.height] as Point) as Corners;
  const far = (from: Point, to: Point) => Math.hypot(from[0] - to[0], from[1] - to[1]);
  const [width, height] = [Math.max(far(a, b), far(d, c)), Math.max(far(a, d), far(b, c))];
  if (!proportion) return { width, height };
  const wanted = height >= width ? proportion : 1 / proportion;
  return Math.abs(Math.log(height / width / wanted)) < 0.22 ? { width, height: width * wanted } : { width, height };
}

/** The paper between the corners, seen from above, and cleaned. */
export function straighten(photo: ImageData, corners: Corners, width: number, height: number, look: Look): ImageData {
  const [a, b, c, d, e, f, g, h] = projection(corners.map(([x, y]) => [x * photo.width, y * photo.height]) as Corners) as [number, number, number, number, number, number, number, number];
  const flat = new ImageData(width, height);
  const [from, to] = [photo.data, flat.data];
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const depth = g * u + h * v + 1;
      const px = Math.max(0, Math.min(photo.width - 1.001, (a * u + b * v + c) / depth - 0.5));
      const py = Math.max(0, Math.min(photo.height - 1.001, (d * u + e * v + f) / depth - 0.5));
      const [ix, iy] = [Math.floor(px), Math.floor(py)];
      const [fx, fy] = [px - ix, py - iy];
      const start = (iy * photo.width + ix) * 4;
      const below = iy + 1 < photo.height ? start + photo.width * 4 : start;
      const place = (y * width + x) * 4;
      for (let color = 0; color < 3; color++) {
        const above = from[start + color]! * (1 - fx) + from[start + 4 + color]! * fx;
        const under = from[below + color]! * (1 - fx) + from[below + 4 + color]! * fx;
        to[place + color] = above * (1 - fy) + under * fy;
      }
      to[place + 3] = 255;
    }
  }
  if (look !== "photo") clean(flat, look);
  return flat;
}

/** Divide each pixel by the paper around it: shadows go away, the paper becomes white and the ink dark. */
function clean({ data, width, height }: ImageData, look: Exclude<Look, "photo">): void {
  const block = Math.max(6, Math.round(Math.max(width, height) / 70));
  const [across, down] = [Math.ceil(width / block), Math.ceil(height / block)];
  if (look !== "color") for (let place = 0; place < data.length; place += 4) data[place] = data[place + 1] = data[place + 2] = 0.3 * data[place]! + 0.59 * data[place + 1]! + 0.11 * data[place + 2]!;
  for (let color = 0; color < (look === "color" ? 3 : 1); color++) {
    let paper = new Float32Array(across * down);
    const counts = new Uint32Array(256);
    for (let row = 0; row < down; row++) {
      for (let column = 0; column < across; column++) {
        counts.fill(0);
        let left = 0;
        for (let y = row * block; y < Math.min(height, (row + 1) * block); y++) for (let x = column * block; x < Math.min(width, (column + 1) * block); x++) { counts[data[(y * width + x) * 4 + color]!]!++; left++; }
        left *= 0.2;
        let value = 255;
        while (value > 0 && (left -= counts[value]!) > 0) value--;
        paper[row * across + column] = value;
      }
    }
    const around = (merge: (near: number[]) => number) => {
      paper = paper.map((_, place) => {
        const near: number[] = [];
        for (let row = Math.max(0, Math.floor(place / across) - 1); row <= Math.min(down - 1, Math.floor(place / across) + 1); row++) for (let column = Math.max(0, (place % across) - 1); column <= Math.min(across - 1, (place % across) + 1); column++) near.push(paper[row * across + column]!);
        return merge(near);
      });
    };
    around((near) => Math.max(...near));
    around((near) => Math.max(...near));
    for (let round = 0; round < 2; round++) around((near) => near.reduce((sum, value) => sum + value, 0) / near.length);

    for (let y = 0; y < height; y++) {
      const v = Math.max(0, Math.min(down - 1, y / block - 0.5));
      const top = Math.floor(v) * across, bottom = Math.min(down - 1, Math.floor(v) + 1) * across, fv = v % 1;
      for (let x = 0; x < width; x++) {
        const u = Math.max(0, Math.min(across - 1, x / block - 0.5));
        const left = Math.floor(u), right = Math.min(across - 1, left + 1), fu = u % 1;
        const white = (paper[top + left]! * (1 - fu) + paper[top + right]! * fu) * (1 - fv) + (paper[bottom + left]! * (1 - fu) + paper[bottom + right]! * fu) * fv;
        const place = (y * width + x) * 4;
        const share = data[place + color]! / Math.max(50, white);
        const value = look === "black" ? (share < 0.74 ? 0 : 255) : Math.max(0, Math.min(255, ((share - 0.15) / 0.75) * 255));
        if (look === "color") data[place + color] = value;
        else data[place] = data[place + 1] = data[place + 2] = value;
      }
    }
  }
}
