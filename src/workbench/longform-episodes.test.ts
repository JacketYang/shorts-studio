import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LONGFORM_FORMATS,
  buildContinuousActScene,
  buildContinuousFullScene,
  buildLongformDescription,
  buildLongformPlan,
  buildLongformTags,
  renderLongformThumbnail,
} from './longform-episodes.ts';
import { THEMES } from './engine/util.ts';
import type { Ctx } from './engine/types.ts';

function makeRecordingCtx(): { ctx: Ctx; texts: string[]; ops: number } {
  const texts: string[] = [];
  let ops = 0;
  const noop = () => {
    ops++;
  };
  const grad = { addColorStop: () => {} };
  const mock: Record<string, unknown> = {
    save: noop,
    restore: noop,
    scale: noop,
    translate: noop,
    setTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    rect: noop,
    fillRect: noop,
    strokeRect: noop,
    roundRect: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    setLineDash: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (s: string) => ({ width: String(s).length * 14 }),
    fillText: (s: string) => {
      texts.push(String(s));
      ops++;
    },
    strokeText: noop,
    font: '700 24px Inter',
    textAlign: 'left',
    textBaseline: 'middle',
    fillStyle: '#fff',
    strokeStyle: '#fff',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    globalAlpha: 1,
    shadowColor: 'transparent',
    shadowBlur: 0,
  };
  return { ctx: mock as unknown as Ctx, texts, get ops() { return ops; } };
}

const CJK_RE = /[\u4e00-\u9fff]/;

test('all 4 continuous single-concept long-form formats build valid escalating 4-act plans with English-only metadata', () => {
  for (const fmt of LONGFORM_FORMATS) {
    for (const dur of [150, 180, 240] as const) {
      const plan = buildLongformPlan({ formatId: fmt.id, totalDurationSec: dur });
      assert.equal(plan.acts.length, 4);
      assert.equal(plan.totalDurationSec, dur);
      assert.equal(plan.acts[0].startSec, 0);
      assert.ok(plan.acts[3].startSec + plan.acts[3].durationSec === dur);
      assert.ok(plan.defaultThumbTimeSec > 0 && plan.defaultThumbTimeSec < dur);

      // Zero Chinese leak in YouTube-facing titles, descriptions, tags, or thumbnail hook
      assert.doesNotMatch(plan.title, CJK_RE, `${fmt.id} title must be English`);
      assert.doesNotMatch(plan.thumbHook, CJK_RE, `${fmt.id} thumbHook must be English`);
      assert.doesNotMatch(plan.thumbSub, CJK_RE, `${fmt.id} thumbSub must be English`);
      const desc = buildLongformDescription(plan);
      assert.doesNotMatch(desc, CJK_RE, `${fmt.id} description must be English`);
      assert.match(desc, /00:00/, `${fmt.id} description must include 00:00 chapter`);
      const tags = buildLongformTags(fmt.id);
      assert.ok(tags.length >= 6);
      for (const tag of tags) {
        assert.doesNotMatch(tag, CJK_RE, `${fmt.id} tag must be English`);
      }

      // No internal "(16:9 ...)" clutter in titles
      assert.doesNotMatch(plan.title, /\(16:9/i);
    }
  }
});

test('all 4 continuous engines render every act, full scrubber timeline, audio, and 1280x720 thumbnail cleanly with zero CJK canvas text', () => {
  for (const fmt of LONGFORM_FORMATS) {
    const plan = buildLongformPlan({ formatId: fmt.id, totalDurationSec: 180 });
    const theme = THEMES[plan.themeIdx % THEMES.length];

    // Check Act 1 & Act 4 audio + visual draw
    for (const actIdx of [0, 3]) {
      const actScene = buildContinuousActScene(plan, actIdx, theme, { includeAudio: true });
      assert.equal(actScene.duration, 45);
      assert.ok(actScene.audio.length >= 4, `${fmt.id} act ${actIdx} must synthesize stereo audio`);
      const rec = makeRecordingCtx();
      actScene.draw(rec.ctx, 1.2);
      actScene.draw(rec.ctx, actScene.duration - 0.5);
      assert.ok(rec.ops > 20);
      for (const t of rec.texts) {
        assert.doesNotMatch(t, CJK_RE, `${fmt.id} canvas text leaked CJK: ${t}`);
      }
    }

    // Check full-timeline lightweight scrubber across act boundaries
    const full = buildContinuousFullScene(plan, theme);
    const fullRec = makeRecordingCtx();
    full.draw(fullRec.ctx, 0.2);
    full.draw(fullRec.ctx, 45.1);
    full.draw(fullRec.ctx, 135.5);
    full.draw(fullRec.ctx, 179.5);
    assert.ok(fullRec.ops > 40);

    // Check 1280x720 custom thumbnail renderer
    const thumbRec = makeRecordingCtx();
    renderLongformThumbnail(thumbRec.ctx, plan, theme);
    assert.ok(thumbRec.ops > 20);
    for (const t of thumbRec.texts) {
      assert.doesNotMatch(t, CJK_RE, `${fmt.id} thumbnail text leaked CJK: ${t}`);
    }
    assert.ok(thumbRec.texts.some((t) => t.length >= 3));
  }
});
