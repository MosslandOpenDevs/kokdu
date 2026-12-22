// State machine layers: body + face running together, shared params and triggers, own tracks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeleton, AnimationState, StateMachine, validateSkeleton } from '../dist-runtime/skel-runtime.js';
import { bone } from './helpers/skeleton.mjs';

const anim = (duration) => ({ duration, bones: {}, slots: {} });
const doc = () =>
  parseSkeleton({
    version: 1, name: 't', fps: 30,
    bones: [bone('root', null)],
    animations: { idle: anim(1), cheer: anim(0.5), neutral: anim(1), smile: anim(0.4), blink: anim(0.2) },
    stateMachines: {
      body: {
        initial: 'idle',
        params: { mood: 0 },
        states: { idle: { animation: 'idle' }, cheer: { animation: 'cheer', loop: false } },
        transitions: [
          { from: 'idle', to: 'cheer', on: 'cheer' },
          { from: 'cheer', to: 'idle', when: 'complete' },
        ],
        layers: {
          face: {
            initial: 'neutral',
            states: { neutral: { animation: 'neutral' }, smile: { animation: 'smile', loop: false, actions: { start: [{ type: 'event', name: 'smiled' }] } }, blink: { animation: 'blink', loop: false, track: 5 } },
            transitions: [
              { from: 'neutral', to: 'smile', on: 'cheer' },
              { from: 'smile', to: 'neutral', when: 'complete' },
              { from: '*', to: 'blink', on: 'blink' },
              { from: 'blink', to: 'neutral', when: 'complete' },
              { from: 'neutral', to: 'smile', conditions: [{ param: 'mood', op: '>=', value: 5 }] },
            ],
          },
        },
      },
    },
  });

const run = (st, sm, seconds) => {
  for (let i = 0; i < Math.round(seconds * 60); i++) {
    st.update(1 / 60);
    sm.update();
  }
};

test('layers are parsed with default tracks and validated', () => {
  const d = doc();
  assert.equal(d.stateMachines.body.layers.face.states.neutral.track, 1, 'layer 1 defaults to track 1');
  assert.equal(d.stateMachines.body.layers.face.states.blink.track, 5, 'explicit track kept');
  assert.deepEqual(validateSkeleton(d).errors, []);
  d.stateMachines.body.layers.face.transitions.push({ from: 'nowhere', to: 'smile', on: 'x' });
  assert.ok(validateSkeleton(d).errors.some((e) => e.includes('layer "face"') && e.includes('nowhere')));
});

test('a trigger reaches every layer; layers play on their own tracks', () => {
  const d = doc();
  const st = new AnimationState(d);
  const sm = new StateMachine('body', d, st).start();
  assert.deepEqual(sm.states, { '': 'idle', face: 'neutral' });
  assert.equal(st.getCurrent(0).animationName, 'idle');
  assert.equal(st.getCurrent(1).animationName, 'neutral');
  assert.equal(sm.fire('cheer'), 'cheer');
  assert.equal(sm.layer('face').state, 'smile');
  assert.ok(sm.events.includes('smiled'));
  assert.equal(st.getCurrent(1).animationName, 'smile');
  run(st, sm, 0.45);
  assert.equal(sm.layer('face').state, 'neutral', 'face returned after smile completed');
  assert.equal(sm.state, 'cheer', 'body still in cheer (0.5 s)');
  run(st, sm, 0.1);
  assert.equal(sm.state, 'idle');
  // a trigger only a layer knows about still returns that layer's new state
  assert.equal(sm.fire('blink'), 'blink');
  assert.equal(sm.state, 'idle');
  assert.equal(st.getCurrent(5).animationName, 'blink');
  assert.ok(sm.history.some((h) => h.layer === 'face' && h.to === 'blink'));
});

test('shared params drive layer conditions', () => {
  const d = doc();
  const st = new AnimationState(d);
  const sm = new StateMachine('body', d, st).start();
  assert.equal(sm.set('mood', 3), null);
  assert.equal(sm.set('mood', 7), 'smile');
  assert.equal(sm.layer('face').state, 'smile');
  sm.restart();
  assert.deepEqual(sm.states, { '': 'idle', face: 'neutral' });
});
