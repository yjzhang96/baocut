import type { EditOperation, Id, Sequence, SequenceItem } from '@baocut/protocol';
import { itemFrames } from './editor.ts';
import type { DragMove } from './editor-ops.ts';
import type { Span } from './timeline-window.ts';

const EPS = 1e-8;
const ceilFrame = (value: number) => Math.ceil(value - EPS);
const frames = (value: number) => ({ unit: 'frames' as const, value });
type Entry = Span & { item: SequenceItem };
type Placement = Span & { trackId: Id };

export interface DragPlan {
  placements: Map<Id, Placement>;
  operations: EditOperation[];
  blocked: boolean;
}

const empty = (blocked = false): DragPlan => ({ placements: new Map(), operations: [], blocked });

/** Index the original edit once. Every pointer sample is calculated from this snapshot. */
export function dragIndex(sequence: Sequence) {
  const lanes = new Map<Id, Entry[]>();
  const entries = new Map<Id, Entry>();
  const locked = new Set(sequence.tracks.filter((track) => track.locked).map((track) => track.id));
  for (const item of sequence.items) {
    const entry = { item, ...itemFrames(item, sequence.fps) };
    entries.set(item.id, entry);
    const lane = lanes.get(item.trackId) ?? [];
    lane.push(entry);
    lanes.set(item.trackId, lane);
  }
  for (const lane of lanes.values()) lane.sort((a, b) => a.start - b.start);
  return { sequence, entries, lanes, locked };
}
type Index = ReturnType<typeof dragIndex>;

/** Move in whole-frame increments so an audio item's original subframe offset survives. */
function shift(plan: DragPlan, entry: Entry, delta: number, trackId = entry.item.trackId) {
  if (!delta && trackId === entry.item.trackId) {
    plan.placements.delete(entry.item.id);
    return;
  }
  plan.placements.set(entry.item.id, { start: entry.start + delta, end: entry.end + delta, trackId });
}

function finishMoves(index: Index, plan: DragPlan): DragPlan {
  const moves: Extract<EditOperation, { type: 'moveItems' }>['moves'] = [];
  for (const [itemId, position] of plan.placements) {
    const entry = index.entries.get(itemId)!;
    if (entry.item.locked || index.locked.has(entry.item.trackId) || index.locked.has(position.trackId)) return empty(true);
    moves.push({ itemId, offset: frames(Math.round(position.start - entry.start)),
      ...(position.trackId !== entry.item.trackId ? { trackId: position.trackId } : {}) });
  }
  if (moves.length) plan.operations.push({ type: 'moveItems', sequenceId: index.sequence.id, moves, alignment: 'exact-frame' });
  return plan;
}

/** A single clip dropped over occupied footage inserts at a cut. A free drop keeps its exact position. */
export function planMove(index: Index, drag: DragMove, pointerFrame: number): DragPlan {
  const plan = empty();
  const selected = new Set(drag.itemIds);
  const byTrack = new Map<Id, Entry[]>();
  for (const id of selected) {
    const entry = index.entries.get(id);
    if (!entry) continue;
    const trackId = selected.size === 1 && drag.trackId ? drag.trackId : entry.item.trackId;
    const group = byTrack.get(trackId) ?? [];
    group.push(entry);
    byTrack.set(trackId, group);
    shift(plan, entry, drag.deltaFrames, trackId);
  }
  if (!plan.placements.size) return plan;
  for (const [trackId, group] of byTrack) {
    const others = (index.lanes.get(trackId) ?? []).filter((entry) => !selected.has(entry.item.id));
    const first = group[0]!;
    const start = first.start + drag.deltaFrames;
    const end = first.end + drag.deltaFrames;
    const collision = selected.size === 1 && others.some((e) => e.start < end - EPS && e.end > start + EPS);
    if (collision) {
      // Choose the cut nearest the pointer inside a clip. In a gap, insert before the first collision.
      const hit = others.find((e) => e.start <= pointerFrame && pointerFrame < e.end);
      const slot = hit ? others.indexOf(hit) + Number(pointerFrame >= (hit.start + hit.end) / 2)
        : others.findIndex((e) => e.end > start + EPS && e.start < end - EPS);
      const sameTrack = first.item.trackId === trackId;
      const originalSlot = others.filter((e) => e.start < first.start).length;
      if (sameTrack && slot === originalSlot) {
        // Dragging within the original slot can still consume the available gap.
        const min = ceilFrame((others[slot - 1]?.end ?? 0) - first.start);
        const max = Math.floor((others[slot]?.start ?? Infinity) - first.end + EPS);
        shift(plan, first, Math.max(min, Math.min(max, drag.deltaFrames)));
        continue;
      }
      // When moving forward, the crossed clips fill the space vacated by the dragged clip.
      if (sameTrack && slot > originalSlot) {
        const width = Math.floor(first.end - first.start + EPS);
        for (const other of others.slice(originalSlot, slot)) shift(plan, other, -width);
      }
      const previous = others[slot - 1];
      const previousEnd = previous ? (plan.placements.get(previous.item.id)?.end ?? previous.end) : 0;
      const next = others[slot];
      const insertAt = (hit && hit === previous) || (sameTrack && slot > originalSlot) ? previousEnd : (next?.start ?? previousEnd);
      shift(plan, first, ceilFrame(Math.max(previousEnd, insertAt) - first.start), trackId);
    }

    // Keep the chosen group rigid. Move only the neighbours it actually displaces, absorbing gaps as we go.
    const reserved = group.map((entry) => plan.placements.get(entry.item.id) ?? entry).sort((a, b) => a.start - b.start);
    let cursor = 0;
    let i = 0;
    for (const other of others) {
      const initial = plan.placements.get(other.item.id)?.start ?? other.start;
      let delta = ceilFrame(Math.max(cursor, initial) - other.start);
      while (i < reserved.length) {
        const span = reserved[i]!;
        if (other.end + delta <= span.start + EPS) break;
        if (other.start + delta < span.end - EPS) delta = ceilFrame(span.end - other.start);
        i++;
      }
      shift(plan, other, delta);
      cursor = other.end + delta;
    }
  }
  return finishMoves(index, plan);
}

/** Extend into a gap first. At a packed head, reveal earlier source at the cut by shifting the edited clip. */
export function planTrim(index: Index, item: SequenceItem, edge: 'start' | 'end', frame: number): DragPlan {
  const plan = empty();
  const entry = index.entries.get(item.id)!;
  if (frame === Math.round(entry[edge]) || (edge === 'start' ? frame >= entry.end : frame <= entry.start)) return plan;
  const lane = index.lanes.get(item.trackId)!;
  const position = lane.indexOf(entry);
  const previousEnd = lane[position - 1]?.end ?? 0;
  const lift = edge === 'start' ? Math.max(0, ceilFrame(previousEnd - frame)) : 0;
  shift(plan, entry, lift);
  const start = edge === 'start' ? frame + lift : entry.start;
  const end = edge === 'end' ? frame : entry.end + lift;
  let cursor = end;
  for (let i = position + 1; i < lane.length; i++) {
    const next = lane[i]!;
    const delta = ceilFrame(cursor - next.start);
    if (delta <= 0) break;
    shift(plan, next, delta);
    cursor = next.end + delta;
  }
  if (item.locked || index.locked.has(item.trackId) || finishMoves(index, plan).blocked) return empty(true);
  plan.operations.push({ type: 'trimItem', sequenceId: index.sequence.id, itemId: item.id, edge, at: frames(frame + lift), alignment: 'exact-frame' });
  plan.placements.set(item.id, { start, end, trackId: item.trackId });
  return plan;
}
