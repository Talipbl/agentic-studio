import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTraceSummaries, type StoredSpan } from "./otel-trace-store.ts";

function span(partial: Partial<StoredSpan> & Pick<StoredSpan, "spanId" | "name">): StoredSpan {
  return {
    traceId: "trace-a",
    parentSpanId: null,
    kind: "internal",
    serviceName: "agentic-studio-server",
    status: "ok",
    statusMessage: null,
    startMs: 1_000,
    durationMs: 10,
    attributes: {},
    ...partial,
  };
}

test("builds an ordered tree with depth and offsets", () => {
  const spans: StoredSpan[] = [
    span({ spanId: "child-b", name: "step:b", parentSpanId: "root", startMs: 1_060, durationMs: 20 }),
    span({ spanId: "root", name: "HTTP POST /chat", kind: "server", startMs: 1_000, durationMs: 100 }),
    span({ spanId: "child-a", name: "step:a", parentSpanId: "root", startMs: 1_010, durationMs: 30 }),
    span({ spanId: "grandchild", name: "llm:ollama", parentSpanId: "child-a", startMs: 1_015, durationMs: 5 }),
  ];

  const [trace] = buildTraceSummaries(spans, 10);
  assert.equal(trace.rootName, "HTTP POST /chat");
  assert.equal(trace.spanCount, 4);
  assert.equal(trace.durationMs, 100);
  assert.deepEqual(
    trace.spans.map((s) => [s.name, s.depth, s.offsetMs]),
    [
      ["HTTP POST /chat", 0, 0],
      ["step:a", 1, 10],
      ["llm:ollama", 2, 15],
      ["step:b", 1, 60],
    ],
  );
  assert.equal(trace.hasError, false);
});

test("treats spans with missing parents as roots and flags errors", () => {
  const spans: StoredSpan[] = [
    span({ spanId: "orphan", name: "step:orphan", parentSpanId: "gone", startMs: 2_000, status: "error", statusMessage: "boom" }),
  ];

  const [trace] = buildTraceSummaries(spans, 10);
  assert.equal(trace.spans[0].depth, 0);
  assert.equal(trace.spans[0].status, "error");
  assert.equal(trace.spans[0].statusMessage, "boom");
  assert.equal(trace.hasError, true);
});

test("groups by trace, sorts newest first and respects the limit", () => {
  const spans: StoredSpan[] = [
    span({ traceId: "old", spanId: "o1", name: "old root", startMs: 1_000 }),
    span({ traceId: "mid", spanId: "m1", name: "mid root", startMs: 2_000 }),
    span({ traceId: "new", spanId: "n1", name: "new root", startMs: 3_000 }),
    span({ traceId: "new", spanId: "n2", name: "new child", parentSpanId: "n1", startMs: 3_005 }),
  ];

  const traces = buildTraceSummaries(spans, 2);
  assert.deepEqual(
    traces.map((t) => t.traceId),
    ["new", "mid"],
  );
  assert.equal(traces[0].spanCount, 2);
});

test("does not loop forever on cyclic parent references", () => {
  const spans: StoredSpan[] = [
    span({ spanId: "a", name: "a", parentSpanId: "b", startMs: 1_000 }),
    span({ spanId: "b", name: "b", parentSpanId: "a", startMs: 1_001 }),
  ];

  const traces = buildTraceSummaries(spans, 10);
  assert.equal(traces.length, 1);
  assert.equal(traces[0].spanCount, 2);
});
