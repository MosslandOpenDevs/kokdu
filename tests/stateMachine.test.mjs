// Declarative state machines on top of AnimationState.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeleton, Skeleton, AnimationState, StateMachine, validateSkeleton } from '../dist-runtime/skel-runtime.js';
import { bone } from './helpers/skeleton.mjs';

const anim = (duration) => ({ duration, bones: {}, slots: {} });
const doc = () =>
  parseSkeleton({
    version: 1, name: 't', fps: 30,
    bones: [bone('root', null)],
    skins: { alt: {} },
    animations: { idle: anim(1), cheer: anim(0.5), slump: anim(0.5), turn: anim(0.4), alt_idle: anim(1), blink: anim(0.2) },
    stateMachines: {
      body: {
        initial: 'idle',
        params: { breathDepth: 0 },
        states: {
          idle: { animation: 'idle' },
          cheer: { animation: 'cheer', loop: false, speed: 1.5 },
          slump: { animation: 'slump', loop: false },
          turn: { animation: 'turn', loop: false, skin: 'alt' },
          alt_idle: { animation: 'alt_idle', skin: 'alt' },
          deep_breath: { animation: 'idle', mixBlend: 'add' },
        },
        transitions: [
          { from: 'idle', to: 'cheer', on: 'cheer', mix: 0.1 },
          { from: 'idle', to: 'slump', on: 'slump' },
          { from: 'cheer', to: 'idle', when: 'complete' },
          { from: 'slump', to: 'idle', when: 'complete' },
          { from: '*', to: 'turn', on: 'change_outfit' },
          { from: 'turn', to: 'alt_idle', when: 'complete' },
          { from: 'alt_idle', to: 'idle', on: 'change_back' },
          { from: 'idle', to: 'deep_breath', condition: { param: 'breathDepth', op: '>=', value: 10 } },
        ],
      },
      face: { initial: 'blink', states: { blink: { animation: 'blink', track: 1 } }, transitions: [] },
    },
  });

test('validateSkeleton checks state machine references', () => {
  const d = doc();
  assert.ok(validateSkeleton(d).ok);
  d.stateMachines.body.transitions.push({ from: 'nowhere', to: 'idle', on: 'x' });
  d.stateMachines.body.states.bad = { animation: 'missing' };
  const v = validateSkeleton(d);
  assert.ok(v.errors.some((e) => e.includes('unknown state "nowhere"')));
  assert.ok(v.errors.some((e) => e.includes('unknown animation "missing"')));
});

test('triggers, completion and parameter conditions drive transitions', () => {
  const d = doc();
  const skel = new Skeleton(d);
  const st = new AnimationState(d);
  const sm = new StateMachine('body', d, st, skel).start();
  assert.equal(sm.state, 'idle');
  assert.equal(st.getCurrent(0).animationName, 'idle');
  assert.equal(sm.fire('nothing'), null);
  assert.equal(sm.fire('cheer'), 'cheer');
  assert.equal(st.getCurrent(0).timeScale, 1.5, 'state speed applied');
  assert.equal(st.getCurrent(0).mixDuration, 0.1, 'transition mix applied');
  // run until cheer (0.5 s at 1.5x) completes → back to idle
  for (let i = 0; i < 40; i++) { st.update(1 / 60); sm.update(); }
  assert.equal(sm.state, 'idle');
  // wildcard transition with a skin change, then completion into alt_idle
  assert.equal(sm.fire('change_outfit'), 'turn');
  assert.equal(skel.skin, 'alt');
  for (let i = 0; i < 40; i++) { st.update(1 / 60); sm.update(); }
  assert.equal(sm.state, 'alt_idle');
  assert.equal(sm.fire('change_back'), 'idle');
  // parameter condition
  assert.equal(sm.set('breathDepth', 5), null);
  assert.equal(sm.set('breathDepth', 12), 'deep_breath');
  assert.equal(st.getCurrent(0).mixBlend, 'add');
  assert.ok(sm.history.length >= 6);
  assert.deepEqual(sm.history.at(-1).via.condition, { param: 'breathDepth', op: '>=', value: 10 });
});

test('explicit source transitions beat wildcard ones; several machines run on separate tracks', () => {
  const d = doc();
  d.stateMachines.body.transitions.push({ from: 'idle', to: 'slump', on: 'change_outfit' }); // explicit beats '*'
  const st = new AnimationState(d);
  const body = new StateMachine('body', d, st).start();
  const face = new StateMachine('face', d, st).start();
  assert.equal(body.fire('change_outfit'), 'slump');
  assert.equal(face.state, 'blink');
  assert.equal(st.getCurrent(1).animationName, 'blink');
  assert.equal(st.getCurrent(0).animationName, 'slump');
});
