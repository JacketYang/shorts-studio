import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAnalyticsWarning, parseYoutubeAnalyticsReport, parseYoutubeRetentionCurve } from './youtube.ts';

test('parseYoutubeAnalyticsReport maps real retention, shares, subscribers, and engagedViews accurately', () => {
  const report = {
    columnHeaders: [
      { name: 'video' },
      { name: 'views' },
      { name: 'engagedViews' },
      { name: 'estimatedMinutesWatched' },
      { name: 'averageViewDuration' },
      { name: 'averageViewPercentage' },
      { name: 'likes' },
      { name: 'comments' },
      { name: 'shares' },
      { name: 'subscribersGained' },
      { name: 'subscribersLost' },
    ],
    rows: [
      ['fUdhPOCBKBo', 4561, 2919, 1890.5, 25, 102.4, 33, 2, 14, 7, 1],
      ['mA44O_HDBIY', 1200, 660, 412.0, 21, 88.2, 18, 1, 3, 2, 0],
    ],
  };

  const parsed = parseYoutubeAnalyticsReport(report);
  assert.equal(parsed.size, 2);
  const top = parsed.get('fUdhPOCBKBo')!;
  assert.equal(top.views, 4561);
  assert.equal(top.engagedViews, 2919);
  assert.equal(top.averageViewPercentage, 102.4);
  assert.equal(top.shares, 14);
  assert.equal(top.subscribersGained, 7);
  assert.equal(top.subscribersLost, 1);
  assert.equal(top.estimatedMinutesWatched, 1890.5);
});

test('parseYoutubeRetentionCurve downsamples long retention reports cleanly', () => {
  const rows = Array.from({ length: 101 }, (_, i) => [i / 100, Number((1 - i * 0.004).toFixed(3))]);
  const curve = parseYoutubeRetentionCurve({
    columnHeaders: [{ name: 'elapsedVideoTimeRatio' }, { name: 'audienceWatchRatio' }],
    rows,
  });
  assert.ok(curve);
  assert.equal(curve.length, 11);
  assert.equal(curve[0].ratio, 0);
  assert.equal(curve[curve.length - 1].ratio, 1);
});

test('parseAnalyticsWarning extracts GCP Console enable URL and detects missing scope', () => {
  const disabled = parseAnalyticsWarning(
    'YouTube Analytics API has not been used in project 59186898076 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/youtubeanalytics.googleapis.com/overview?project=59186898076 then retry.'
  );
  assert.equal(
    disabled.enableUrl,
    'https://console.developers.google.com/apis/api/youtubeanalytics.googleapis.com/overview?project=59186898076'
  );
  assert.ok(disabled.warning?.includes('59186898076'));

  const perm = parseAnalyticsWarning('Request had insufficient authentication scopes.');
  assert.equal(perm.needsReauth, true);
});

