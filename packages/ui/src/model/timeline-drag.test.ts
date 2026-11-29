import { describe, expect, it } from 'vitest';
import { audioItem, sequence, track, videoItem } from '../testing/sequence-records.ts';
import { dragIndex, planMove, planTrim } from './timeline-drag.ts';

const a = videoItem('a', 'v', 0, 30);
const b = videoItem('b', 'v', 30, 60);
const c = videoItem('c', 'v', 90, 20);
const index = dragIndex(sequence([track('v', 'visual', 0)], [c, a, b]));
const move = (id: string, deltaFrames: number, pointer: number) =>
  planMove(index, { itemId: id, itemIds: [id], deltaFrames, trackId: null }, pointer);

describe('timeline drag transactions', () => {
  it('exchanges unequal adjoining clips in either direction without changing the next cut', () => {
    expect(Object.fromEntries(move('a', 63, 80).placements)).toEqual({
      b: { start: 0, end: 60, trackId: 'v' },
      a: { start: 60, end: 90, trackId: 'v' },
    });
    const left = move('b', -30, 10);
    expect(left.placements.get('b')?.start).toBe(0);
    expect(left.placements.get('a')?.start).toBe(60);
    expect(left.operations).toHaveLength(1);
  });
  it('extends through a gap and shifts only neighbours that would overlap', () => {
    const scene = dragIndex(sequence([], [a, videoItem('gap', 'v', 40, 10), c]));
    expect([...planTrim(scene, a, 'end', 46).placements.keys()]).toEqual(['gap', 'a']);
    expect(planTrim(scene, a, 'end', 38).operations).toHaveLength(1);
    const locked = dragIndex(sequence([], [a, { ...b, locked: true }]));
    expect(planTrim(locked, a, 'end', 31)).toMatchObject({ operations: [], blocked: true });
  });
  it('reveals earlier source at a packed head, with the trim expressed after the shift', () => {
    const plan = planTrim(index, b, 'start', 24);
    expect(plan.operations).toMatchObject([
      { type: 'moveItems', moves: [{ itemId: 'b', offset: { value: 6 } }, { itemId: 'c', offset: { value: 6 } }] },
      { type: 'trimItem', edge: 'start', at: { value: 30 } },
    ]);
    expect(plan.placements.get('b')).toEqual({ start: 30, end: 96, trackId: 'v' });
  });
  it('inserts vertically at zero horizontal displacement and keeps audio subframe offsets', () => {
    const one = audioItem('a1', 'one', 0, 1, { subframeOffset: { ticks: '1', timescale: 60 } });
    const two = audioItem('a2', 'two', 0, 1);
    const scene = dragIndex(sequence([track('one', 'audio', 0), track('two', 'audio', 1)], [one, two]));
    const plan = planMove(scene, { itemId: 'a1', itemIds: ['a1'], deltaFrames: 0, trackId: 'two' }, 25);
    expect(plan.operations).toMatchObject([{ moves: [{ itemId: 'a1', offset: { value: 30 }, trackId: 'two' }] }]);
    expect(plan.placements.get('a1')?.start).toBeCloseTo(30.5);
  });
  it('keeps a multi-selection rigid and resolves collisions on each selected lane', () => {
    const other = videoItem('overlay', 'v2', 0, 30);
    const scene = dragIndex(sequence([], [a, b, other, videoItem('title', 'v2', 31, 10)]));
    const plan = planMove(scene, { itemId: 'a', itemIds: ['a', 'overlay'], deltaFrames: 5, trackId: null }, 20);
    expect(['a', 'overlay', 'b', 'title'].map((id) => plan.placements.get(id)?.start)).toEqual([5, 5, 35, 35]);
  });
});
