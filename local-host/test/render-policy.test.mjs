import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MIN_RENDER_DPR,
  MAX_RENDER_DPR,
  MIN_RENDER_DPR,
  parseRenderDpr,
  resolveRenderPolicy,
} from "../web/render-policy.js";

test("默认把 360x632 CSS 画面提升到 3x（1080x1896）", () => {
  const policy = resolveRenderPolicy({ realDpr: 1, cssWidth: 360, cssHeight: 632 });
  assert.equal(policy.realDpr, 1);
  assert.equal(policy.minDpr, DEFAULT_MIN_RENDER_DPR);
  assert.equal(policy.renderDpr, 3);
  assert.equal(policy.pixelWidth, 1080);
  assert.equal(policy.pixelHeight, 1896);
});

test("浏览器真实 DPR 更高时保留更高值", () => {
  const policy = resolveRenderPolicy({ realDpr: 4, cssWidth: 360, cssHeight: 632 });
  assert.equal(policy.renderDpr, 4);
  assert.equal(policy.pixelWidth, 1440);
  assert.equal(policy.pixelHeight, 2528);
});

test("2.5x 的真实 DPR 会被补到默认 3x；默认值始终 >= 2x", () => {
  const policy = resolveRenderPolicy({ realDpr: 2.5, cssWidth: 360, cssHeight: 632 });
  assert.equal(policy.renderDpr, 3);
  assert.ok(policy.renderDpr >= MIN_RENDER_DPR);
});

test("renderDpr / renderScale 可下调到 2x，但不能低于 2x 或高于上限", () => {
  assert.equal(parseRenderDpr("?renderDpr=2"), 2);
  assert.equal(parseRenderDpr("?renderScale=4"), 4);
  assert.equal(parseRenderDpr("?renderDpr=1"), MIN_RENDER_DPR);
  assert.equal(parseRenderDpr("?renderDpr=99"), MAX_RENDER_DPR);
  assert.equal(parseRenderDpr("?renderDpr=abc"), DEFAULT_MIN_RENDER_DPR);
  assert.equal(parseRenderDpr(""), DEFAULT_MIN_RENDER_DPR);
});

test("显式参数不能降低真实 DPR 更高的浏览器", () => {
  const policy = resolveRenderPolicy({ realDpr: 4, search: "?renderDpr=2", cssWidth: 360, cssHeight: 632 });
  assert.equal(policy.minDpr, 2);
  assert.equal(policy.renderDpr, 4);
});

test("缺失/非法尺寸时仍给出安全策略", () => {
  const policy = resolveRenderPolicy({ realDpr: 0, cssWidth: 0, cssHeight: -1 });
  assert.equal(policy.realDpr, 1);
  assert.equal(policy.renderDpr, 3);
  assert.equal(policy.pixelWidth, 0);
  assert.equal(policy.pixelHeight, 0);
});
