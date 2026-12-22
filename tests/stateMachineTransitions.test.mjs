import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeleton, Skeleton, AnimationState, StateMachine, validateSkeleton, curveT, pingPongTime, poseSkeleton } from '../dist-runtime/skel-runtime.js';
import { bone, near } from './helpers/skeleton.mjs';

const anim = (duration, rot) => ({ duration, bones: rot === undefined ? {} : { root: { rotate: [{ time: 0, value: rot, curve: 'linear' }, { time: duration, value: rot, curve: 'linear' }] } }, slots: {} });

const doc = () =>
  parseSkeleton({
    version: 1, name: 't', fps: 30,
    bones: [bone('root', null)],
    animations: { idle: anim(1, 0), cheer: anim(0.5, 0), left: anim(1, -30), center: anim(1, 0), right: anim(1, 30), a: anim(0.5), b: anim(0.5) },
    stateMachines: {
      body: {
        initial: 'idle',
        params: { look: 0, swayAngle: 0, mode: 'n' },
        states: {
          idle: { animation: 'idle', actions: { start: [{ type: 'event', name: 'idle-started' }] } },
          cheer: { animation: 'cheer', loop: false, actions: { end: [{ type: 'set', param: 'swayAngle', value: 0 }] } },
          look: { animation: 'center', blend: { param: 'look', animations: [{ animation: 'left', value: -1 }, { animation: 'center', value: 0 }, { animation: 'right', value: 1 }] } },
          va: { animation: 'a', loop: false },
          vb: { animation: 'b', loop: false },
          pp: { animation: 'idle', pingPong: true },
        },
        transitions: [
          { from: 'idle', to: 'cheer', on: 'cheer', exitTime: 0.5, mix: 0.2, mixCurve: 'elastic', actions: { start: [{ type: 'event', name: 'cheer-start' }], end: [{ type: 'event', name: 'cheer-mixed' }] } },
          { from: 'cheer', to: 'idle', exitTime: 1 },
          { from: 'idle', to: 'look', on: 'look' },
          { from: 'look', to: 'idle', on: 'stop', interruptible: false },
          { from: 'idle', to: 'va', on: 'variation', weight: 3 },
          { from: 'idle', to: 'vb', on: 'variation', weight: 1 },
          { from: 'va', to: 'idle', when: 'complete' },
          { from: 'vb', to: 'idle', when: 'complete' },
          { from: 'idle', to: 'pp', conditions: [{ param: 'swayAngle', op: '>=', value: 5 }, { param: 'mode', op: '==', value: 'alt' }] },
          { from: 'pp', to: 'idle', on: 'stop' },
        ],
      },
    },
  });

const run = (st, sm, seconds, fps = 60) => {
  for (let i = 0; i < Math.round(seconds * fps); i++) {
    st.update(1 / fps);
    sm.update();
  }
};

test('validateSkeleton accepts transition options and flags bad ones', () => {
  const d = doc();
  const v = validateSkeleton(d);
  assert.deepEqual(v.errors, []);
  d.stateMachines.body.transitions.push({ from: 'idle', to: 'cheer', on: 'x', exitTime: 1.5, mixCurve: 'wobble' });
  d.stateMachines.body.states.look.blend.animations.push({ animation: 'nope', value: 2 });
  const v2 = validateSkeleton(d);
  assert.ok(v2.errors.some((e) => e.includes('exitTime 1.5')));
  assert.ok(v2.errors.some((e) => e.includes('bad mixCurve')));
  assert.ok(v2.errors.some((e) => e.includes('unknown animation "nope"')));
});

test('exit time holds a trigger until the source animation reaches it', () => {
  const d = doc();
  const st = new AnimationState(d);
  const sm = new StateMachine('body', d, st).start();
  assert.deepEqual(sm.events, ['idle-started']);
  run(st, sm, 0.2);
  assert.equal(sm.fire('cheer'), null, 'too early: pending');
  assert.equal(sm.pendingTransition?.to, 'cheer');
  assert.equal(sm.state, 'idle');
  run(st, sm, 0.35); // crosses 0.5 of the 1 s idle loop
  assert.equal(sm.state, 'cheer');
  assert.ok(sm.events.includes('cheer-start'));
  assert.equal(st.getCurrent(0).mixCurve, 'elastic');
  assert.ok(!sm.events.includes('cheer-mixed'), 'end action waits for the crossfade');
  run(st, sm, 0.25);
  assert.ok(sm.events.includes('cheer-mixed'));
  // exitTime 1 on a non-looping state == completion
  sm.params.swayAngle = 7;
  run(st, sm, 0.4);
  assert.equal(sm.state, 'idle');
  assert.equal(sm.params.swayAngle, 0, 'state end action ran when leaving cheer');
});

test('exitTime below 1 fires a trigger immediately when already past it', () => {
  const d = doc();
  const st = new AnimationState(d);
  const sm = new StateMachine('body', d, st).start();
  run(st, sm, 0.7);
  assert.equal(sm.fire('cheer'), 'cheer');
});

test('pending and automatic exits survive a step that crosses the loop boundary', () => {
  for (const triggered of [false, true]) {
    for (const step of [0.07, 2.1]) {
      const data = doc();
      const transition = data.stateMachines.body.transitions[0];
      transition.exitTime = 0.95;
      if (!triggered) delete transition.on;
      const state = new AnimationState(data);
      const machine = new StateMachine('body', data, state).start();
      state.update(0.94);
      machine.update();
      assert.equal(machine.state, 'idle');
      if (triggered) assert.equal(machine.fire('cheer'), null);
      state.update(step);
      machine.update();
      assert.equal(machine.state, 'cheer');
    }
  }
});

test('conditions are ANDed and evaluated every frame', () => {
  const d = doc();
  const st = new AnimationState(d);
  const sm = new StateMachine('body', d, st).start();
  assert.equal(sm.set('swayAngle', 9), null, 'mode still "n"');
  assert.equal(sm.state, 'idle');
  assert.equal(sm.set('mode', 'alt'), 'pp');
  assert.equal(st.getCurrent(0).pingPong, true);
});

test('weighted random picks among equally ranked transitions', () => {
  const d = doc();
  const st = new AnimationState(d);
  const sm = new StateMachine('body', d, st).start();
  sm.random = () => 0.1; // 0.1 * 4 = 0.4 < 3 → va
  assert.equal(sm.fire('variation'), 'va');
  run(st, sm, 0.6);
  assert.equal(sm.state, 'idle');
  sm.random = () => 0.9; // 3.6 → vb
  assert.equal(sm.fire('variation'), 'vb');
});

test('1D blend state mixes the two neighbouring animations by the parameter', () => {
  const d = doc();
  const skel = new Skeleton(d);
  const st = new AnimationState(d);
  const sm = new StateMachine('body', d, st, skel).start();
  assert.equal(sm.fire('look'), 'look');
  const rot = () => {
    st.apply(skel);
    return skel.findBone('root').rotation;
  };
  sm.set('look', 0);
  sm.update();
  assert.ok(near(rot(), 0), `center ${rot()}`);
  sm.set('look', 1);
  sm.update();
  assert.ok(near(rot(), 30), `right ${rot()}`);
  sm.set('look', -0.5);
  sm.update();
  assert.ok(near(rot(), -15), `half left ${rot()}`);
  sm.set('look', 5);
  sm.update();
  assert.ok(near(rot(), 30), 'clamped past the end');
  // interruptible:false blocks the trigger while mixing in
  const d2 = doc();
  d2.stateMachines.body.transitions[2].mix = 0.5;
  const st2 = new AnimationState(d2);
  const sm2 = new StateMachine('body', d2, st2).start();
  sm2.fire('look');
  assert.equal(sm2.fire('stop'), null, 'blocked during crossfade');
  run(st2, sm2, 0.6);
  assert.equal(sm2.state, 'idle', 'pending transition fired once the mix finished');
});

test('ping-pong time folds and elastic curve overshoots then settles', () => {
  assert.ok(near(pingPongTime(0.25, 1), 0.25));
  assert.ok(near(pingPongTime(1.25, 1), 0.75));
  assert.ok(near(pingPongTime(2.1, 1), 0.1));
  assert.ok(near(curveT('elastic', 0), 0) && near(curveT('elastic', 1), 1));
  const peak = Math.max(...Array.from({ length: 50 }, (_, i) => curveT('elastic', i / 50)));
  assert.ok(peak > 1.05, `elastic overshoots (${peak})`);
  assert.ok(curveT({ type: 'elastic', amplitude: 1.5, period: 0.5 }, 0.5) !== curveT('elastic', 0.5));
  assert.equal(curveT('stepped', 0.5), 0);
  assert.ok(near(curveT([0.42, 0, 0.58, 1], 0.5), 0.5));
  // a ping-pong entry poses from the folded time
  const d = doc();
  d.animations.sweep = { duration: 1, bones: { root: { rotate: [{ time: 0, value: 0, curve: 'linear' }, { time: 1, value: 90, curve: 'linear' }] } }, slots: {} };
  const skel = new Skeleton(d);
  const st = new AnimationState(d);
  const e = st.setAnimation(0, 'sweep', true);
  e.pingPong = true;
  st.update(1.5);
  st.apply(skel);
  assert.ok(near(skel.findBone('root').rotation, 45), `folded to 0.5 s → 45°, got ${skel.findBone('root').rotation}`);
  poseSkeleton(skel, null, 0);
});
