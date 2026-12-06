import assert from "node:assert/strict";
import { test } from "node:test";
import { LinkGraph } from "../src/graph.ts";
import { ReadingOrder } from "../src/reading-order.ts";
import { recommendRelated, type RecommendationContext } from "../src/recommender.ts";

const a = { path: "资料/A.md" };
const b = { path: "资料/B.md" };
const c = { path: "资料/C.md" };
const d = { path: "资料/D.md" };
const e = { path: "资料/重名.md" };
const outside = { path: "其他/重名.md" };

function fixture() {
  const graph = new LinkGraph();
  graph.replaceOutgoing(a.path, [b.path]);
  graph.replaceOutgoing(c.path, [a.path]);
  graph.replaceOutgoing(b.path, [d.path]);
  const eligible = new Set([a, b, c, d, e]);
  function recommend(current: typeof a | undefined, recent: Array<typeof a>, draws: number[]) {
    return recommendRelated({ current, recent, eligible }, () => graph,
      (path) => [...eligible].find((note) => note.path === path), () => draws.shift() ?? 0);
  }
  return { graph, eligible, recommend };
}

test("每次从当前笔记查出链和反链，优先一阶，二阶补充", () => {
  const { graph, recommend } = fixture();
  assert.deepEqual([...graph.neighbors(a.path)], [b.path, c.path]);
  assert.deepEqual(recommend(a, [a], [0, 0]), { item: b, reason: "direct" });
  assert.deepEqual(recommend(a, [a], [0, 0.9]), { item: c, reason: "direct" });
  assert.deepEqual(recommend(a, [a, b, c], [0, 0]), { item: d, reason: "indirect" });
  assert.deepEqual(recommend(b, [b, a], [0, 0]), { item: d, reason: "direct" });
});

test("双向互链权重为 4，单向直接关联权重为 3", () => {
  const { graph, recommend } = fixture();
  graph.replaceOutgoing(b.path, [a.path, d.path]);
  assert.deepEqual(recommend(a, [a], [0, 0.53]), { item: b, reason: "direct" });
  assert.deepEqual(recommend(a, [a], [0, 0.60]), { item: c, reason: "direct" });
});

test("30% 随机分支可选孤立笔记，关联无候选时也回退", () => {
  const { recommend } = fixture();
  assert.deepEqual(recommend(a, [a], [0.7, 0.99]), { item: e, reason: "random" });
  assert.deepEqual(recommend(e, [e], [0.2, 0]), { item: a, reason: "random" });
  assert.deepEqual(recommend(undefined, [], [0]), { item: a, reason: "random" });
});

test("库外笔记只作中间节点，同名笔记按完整路径识别", () => {
  const { graph, eligible, recommend } = fixture();
  graph.replaceOutgoing(a.path, [outside.path, "其他/未解析.md", a.path]);
  graph.replaceOutgoing(c.path, []);
  graph.replaceOutgoing(outside.path, [d.path]);
  assert.deepEqual(recommend(a, [a], [0, 0]), { item: d, reason: "indirect" });
  eligible.delete(d);
  assert.deepEqual(recommend(a, [a, b, c], [0, 0]), { item: e, reason: "random" });
});

test("替换链接时更新反链，断开循环并去掉旧关联路径", () => {
  const { graph, eligible, recommend } = fixture();
  graph.replaceOutgoing(a.path, [b.path, b.path, a.path]);
  graph.replaceOutgoing(b.path, [a.path, d.path]);
  assert.deepEqual([...graph.neighbors(a.path)], [b.path, c.path]);
  graph.replaceOutgoing(a.path, [e.path]);
  graph.replaceOutgoing(b.path, []);
  eligible.delete(c);
  assert.deepEqual([...graph.neighbors(b.path)], []);
  assert.deepEqual(recommend(a, [a], [0, 0]), { item: e, reason: "direct" });
});

test("近期覆盖全库时选最早展示的其他笔记，单篇库可重复", () => {
  const { eligible, recommend } = fixture();
  assert.deepEqual(recommend(a, [a, c, e, d, b], [0, 0]), { item: b, reason: "random" });
  eligible.delete(b);
  assert.deepEqual(recommend(a, [a, c, e, d, b], [0, 0]), { item: d, reason: "random" });
  for (const item of eligible) if (item !== a) eligible.delete(item);
  assert.deepEqual(recommend(a, [a], [0, 0]), { item: a, reason: "random" });
  eligible.clear();
  assert.equal(recommend(a, [a], [0, 0]), undefined);
});

test("切换模式不重算前后历史，仅新推荐使用展示过的最近五篇", () => {
  const order = new ReadingOrder<(typeof a)>(() => 0);
  const f = { path: "资料/F.md" };
  const eligible = new Set([a, b, c, d, e, f]);
  const contexts: RecommendationContext<typeof a>[] = [];
  const recommend = (context: RecommendationContext<typeof a>) => {
    contexts.push(context);
    return { item: [b, c, d, e, f, a][contexts.length - 1]!, reason: "direct" as const };
  };
  assert.equal(order.move(1, eligible), a);
  order.markShown(a);
  for (const next of [b, c, d, e, f]) {
    assert.equal(order.move(1, eligible, recommend), next);
    order.markShown(next);
  }
  assert.equal(order.move(-1, eligible), e);
  assert.equal(order.reason, "direct");
  order.markShown(e);
  assert.equal(order.move(1, eligible, recommend), f);
  order.markShown(f);
  assert.equal(contexts.length, 5);
  assert.equal(order.move(1, eligible, recommend), a);
  assert.deepEqual(contexts[5]?.recent, [f, e, d, c, b]);
});
