// A* routing over the OSM road graph.
import type { World, Edge } from './world';
import { EF } from './world';

export interface Step { edge: Edge; dir: 1 | -1 }

class Heap {
  private ids: number[] = [];
  private keys: number[] = [];
  get size() { return this.ids.length; }
  push(id: number, key: number) {
    const ids = this.ids, keys = this.keys;
    let i = ids.length;
    ids.push(id); keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      ids[i] = ids[p]; keys[i] = keys[p];
      i = p;
    }
    ids[i] = id; keys[i] = key;
  }
  pop(): number {
    const ids = this.ids, keys = this.keys;
    const top = ids[0];
    const lastId = ids.pop()!, lastKey = keys.pop()!;
    const n = ids.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= lastKey) break;
        ids[i] = ids[c]; keys[i] = keys[c];
        i = c;
      }
      ids[i] = lastId; keys[i] = lastKey;
    }
    return top;
  }
}

/** Is it legal to drive this edge in this direction? */
export function canDrive(e: Edge, dir: number, flags: number): boolean {
  if (!(e.flags & flags)) return false;
  return !(e.oneway && dir < 0);
}

/**
 * Shortest drivable route from node `from` to node `to`.
 * `flags`: EF.AI for ordinary traffic, EF.CAR for police (any drivable way).
 */
export function findRoute(world: World, from: number, to: number, flags: number = EF.CAR, maxExpand = 20000, ignoreOneway = false): Step[] | null {
  if (from === to) return [];
  const N = world.nodeEdges.length;
  const g = new Float64Array(N).fill(Infinity);
  const via = new Int32Array(N).fill(-1);
  const viaDir = new Int8Array(N);
  const closed = new Uint8Array(N);
  const nodes = world.nodes;
  const tx = nodes[to * 2], ty = nodes[to * 2 + 1];
  const h = (n: number) => Math.hypot(nodes[n * 2] - tx, nodes[n * 2 + 1] - ty);
  const heap = new Heap();
  g[from] = 0;
  heap.push(from, h(from));
  let expanded = 0;
  while (heap.size) {
    const n = heap.pop();
    if (closed[n]) continue;
    if (n === to) break;
    closed[n] = 1;
    if (++expanded > maxExpand) return null;
    for (const eid of world.nodeEdges[n]) {
      const e = world.edges[eid];
      const dir = e.a === n ? 1 : -1;
      if (ignoreOneway ? !(e.flags & flags) : !canDrive(e, dir, flags)) continue;
      const m = dir > 0 ? e.b : e.a;
      if (closed[m]) continue;
      // prefer major roads a little: cost scaled by type
      const cost = e.len * (e.type <= 4 ? 0.85 : e.type === 8 ? 1.4 : 1);
      const ng = g[n] + cost;
      if (ng < g[m]) {
        g[m] = ng;
        via[m] = eid;
        viaDir[m] = dir;
        heap.push(m, ng + h(m) * 0.85);
      }
    }
  }
  if (via[to] < 0) return null;
  const steps: Step[] = [];
  let n = to;
  while (n !== from) {
    const e = world.edges[via[n]];
    const dir = viaDir[n] as 1 | -1;
    steps.push({ edge: e, dir });
    n = dir > 0 ? e.a : e.b;
    if (steps.length > 5000) return null;
  }
  steps.reverse();
  return steps;
}

/** Closest graph node reachable by car near a point. */
export function nearestCarNode(world: World, x: number, y: number, flags: number = EF.CAR, maxDist = 150): number {
  const hit = world.nearestEdge(x, y, maxDist, flags);
  if (!hit) return -1;
  const e = hit.edge;
  return hit.s < e.len / 2 ? e.a : e.b;
}
