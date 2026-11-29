// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { AssetRecord } from '@baocut/protocol';
import { RuntimeContext } from '../../runtime/context.tsx';
import type { RuntimeSession } from '../../runtime/session.ts';
import { useEditor } from '../../state/editor-store.ts';
import { useVideo, type OpenVideo } from '../../state/video-store.ts';
import { sequence, track, videoItem } from '../../testing/sequence-records.ts';
import { EditorContext, type EditorActions } from './editor-context.tsx';
import { Timeline } from './timeline.tsx';

let root: Root;
let container: HTMLDivElement;
async function mount() {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  const apply = vi.fn(async () => null);
  const seq = sequence([track('v', 'visual', 0)], [videoItem('a','v',0,30),videoItem('b','v',30,30)]);
  const cache = { subscribe: () => () => {}, version: () => 0 };
  const runtime = { videos: { documents: cache, media: cache } } as unknown as RuntimeSession;
  const assets = { asset_v: { id:'asset_v', name:'Clip', revisions:{ '1': { audio:{channels:2,sampleRate:48000} } } } } as unknown as Record<string, AssetRecord>;
  const state = { video: { revision:'1', assets, documents:{}, rootSequenceId:seq.id, sequences:{ [seq.id]:seq } } };
  useVideo.setState({ video: { videoId:'video', status:'ready', state } as unknown as OpenVideo });
  useEditor.setState({ pxPerSecond: 30, selection: [] });
  await act(() => root.render(createElement(RuntimeContext.Provider, {value:runtime},
      createElement(EditorContext.Provider, {value:{apply} as unknown as EditorActions},
        createElement(Timeline, {videoId:null,sequence:seq,assets,documents:{},height:240,handle:{current:null}})))));
  return apply;
}

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  useVideo.setState({ video:null });
  useEditor.getState().select([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('commits a fast first drag at release, ignores other pointers and does not trim on a click', async () => {
    const apply = await mount();
    const edge = container.querySelector<HTMLElement>('[data-edge="end"]')!;
    edge.setPointerCapture = vi.fn();
    const pointer = (type: string, x: number, id = 1) => new PointerEvent(type, {
      bubbles: true, isPrimary: true, pointerId: id, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x,
    });
    await act(() => {
      edge.dispatchEvent(pointer('pointerdown', 180));
      window.dispatchEvent(pointer('pointerup', 180));
      edge.dispatchEvent(pointer('pointerdown', 180));
      window.dispatchEvent(pointer('pointerup', 260, 2));
      window.dispatchEvent(pointer('pointerup', 184));
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith([
      expect.objectContaining({ type: 'moveItems', moves: [{ itemId:'b', offset:{ unit:'frames', value:4 } }] }),
      expect.objectContaining({ type:'trimItem', itemId:'a', at:{unit:'frames',value:34} }),
    ], undefined);
});

it.each(['detach', 'mute'])('exposes %s on the first context click on a video', async (command) => {
  const apply = await mount();
  const clip = container.querySelector<HTMLElement>('.bc-clip-item')!;
  await act(() => { clip.dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, button:2, clientX:180, clientY:22 })); });
  const entry = document.querySelector<HTMLElement>(`[role="menuitem"][data-key="${command}"]`);
  expect(entry).not.toBeNull();
  await act(() => entry!.click());
  if (command === 'mute') expect(apply).toHaveBeenCalledWith([{ type:'setAudioMix', sequenceId:'seq', itemId:'a', muted:true }]);
  else expect(apply).toHaveBeenCalledWith([
    expect.objectContaining({ type:'addTrack', kind:'audio' }),
    expect.objectContaining({ type:'insertItems' }),
    expect.objectContaining({ type:'setAudioMix', muted:true }),
  ], expect.anything());
});
