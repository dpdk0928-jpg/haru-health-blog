import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HEALTH_DISCLAIMER, MIN_POOL_TOPICS, GeneratorError, DEFAULT_POOL_FILE,
  kstDate, readTopicPool, listPublishedPosts, selectTopic, main, parseModelList, isRetryableError,
  extractOutputText, createGeminiClient,
} from '../scripts/generate-post.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POOL_PATH = path.join(ROOT, DEFAULT_POOL_FILE);
const CATEGORIES = ['혈당', '혈압', '관절', '수면', '식습관', '생활건강'];

async function tempRoot({ withPool = true } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haru-test-'));
  await mkdir(path.join(root, 'posts'), { recursive: true });
  if (withPool) {
    await mkdir(path.join(root, 'content'), { recursive: true });
    await copyFile(POOL_PATH, path.join(root, 'content', 'topic-pool.json'));
  }
  return root;
}

function fakeApi() {
  return {
    interactions: {
      async create({ input }) {
        const url = /https?:\/\/[^\s)]+/u.exec(input)[0];
        return { output_text: `## 쉽게 읽는 건강 이야기\n\n생활 속에서 확인할 수 있는 내용을 정리했습니다. 자세한 기준은 자료를 참고하세요. ${url}\n\n${HEALTH_DISCLAIMER}` };
      },
    },
  };
}

const quietLogger = { log() {} };

test('주제 풀 파일이 있고 최소 개수를 채운다', async () => {
  const pool = await readTopicPool(POOL_PATH);
  assert.ok(pool.length >= MIN_POOL_TOPICS, `주제 ${pool.length}개`);
});

test('모든 주제가 검증을 통과하고 slug가 겹치지 않는다', async () => {
  const pool = await readTopicPool(POOL_PATH);
  const slugs = new Set();
  for (const topic of pool) {
    assert.ok(CATEGORIES.includes(topic.category), `${topic.slug}: 분류`);
    assert.ok(topic.keyword.trim().length > 0);
    assert.ok(topic.facts.length > 0);
    assert.ok(topic.sources.length >= 1, `${topic.slug}: 출처`);
    assert.ok(!slugs.has(topic.slug), `${topic.slug}: slug 중복`);
    slugs.add(topic.slug);
  }
});

test('주제 풀 출처는 https 공식 기관 주소만 쓴다', async () => {
  const pool = await readTopicPool(POOL_PATH);
  const hosts = new Set();
  for (const topic of pool) {
    for (const url of topic.sources) {
      assert.match(url, /^https:\/\//u, `${topic.slug}: ${url}`);
      hosts.add(new URL(url).hostname);
    }
  }
  for (const host of hosts) {
    assert.ok(/(^|\.)(who\.int|nhs\.uk|kdca\.go\.kr|mfds\.go\.kr)$/u.test(host), `허용되지 않은 출처 호스트: ${host}`);
  }
});

test('주제 풀에 광고·제휴 문구나 상업 링크가 없다', async () => {
  const raw = await readFile(POOL_PATH, 'utf8');
  const banned = ['coupang', '쿠팡', '파트너스', '제휴', '수수료', 'affiliate', 'adpick',
    'linkprice', 'amazon', 'ali express', 'smartstore', 'utm_', '?ref=', '추천인'];
  for (const word of banned) {
    assert.ok(!raw.toLowerCase().includes(word.toLowerCase()), `금지어 발견: ${word}`);
  }
});

test('발행되지 않은 주제를 먼저 고른다', async () => {
  const pool = await readTopicPool(POOL_PATH);
  const published = [{ date: '2026-12-12', slug: pool[0].slug }];
  assert.equal(selectTopic(pool, published).slug, pool[1].slug);
});

test('모든 주제를 썼다면 가장 오래된 주제가 돌아온다', async () => {
  const pool = await readTopicPool(POOL_PATH);
  const published = pool.map((topic, index) => ({
    date: `2026-11-${String(index + 1).padStart(2, '0')}`,
    slug: topic.slug,
  }));
  assert.equal(selectTopic(pool, published).slug, pool[0].slug);
});

test('주제 풀이 비면 고르지 않는다', () => {
  assert.equal(selectTopic([], []), null);
});

test('잘못된 주제 항목은 조용히 넘기지 않고 실패한다', async () => {
  const root = await tempRoot({ withPool: false });
  try {
    await mkdir(path.join(root, 'content'), { recursive: true });
    const broken = [{ keyword: '주제', slug: 'Has Space', category: '혈압', facts_markdown: '- 사실\nhttps://example.com/a' }];
    await writeFile(path.join(root, 'content', 'topic-pool.json'), JSON.stringify(broken));
    await assert.rejects(() => readTopicPool(path.join(root, 'content', 'topic-pool.json')), (error) => (
      error instanceof GeneratorError && error.code === 'INVALID_POOL'
    ));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('같은 slug가 두 번 있는 주제 풀은 거부한다', async () => {
  const root = await tempRoot({ withPool: false });
  try {
    await mkdir(path.join(root, 'content'), { recursive: true });
    const original = JSON.parse(await readFile(POOL_PATH, 'utf8'));
    const duplicated = [original[0], original[0]];
    await writeFile(path.join(root, 'content', 'topic-pool.json'), JSON.stringify(duplicated));
    await assert.rejects(() => readTopicPool(path.join(root, 'content', 'topic-pool.json')), (error) => (
      error instanceof GeneratorError && error.code === 'INVALID_POOL'
    ));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('발행 글 목록은 파일 이름에서 날짜와 slug를 읽는다', async () => {
  const root = await tempRoot();
  try {
    await writeFile(path.join(root, 'posts', '2026-12-13-everyday-movement.md'), 'x');
    await writeFile(path.join(root, 'posts', '.2026-12-15-generation.lock'), '');
    const posts = await listPublishedPosts(path.join(root, 'posts'));
    assert.deepEqual(posts, [{ date: '2026-12-13', slug: 'everyday-movement' }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('날짜별 브리프가 없으면 주제 풀로 오늘 글을 만든다', async () => {
  const root = await tempRoot();
  const now = new Date();
  const date = kstDate(now);
  try {
    const result = await main({
      rootDir: root, now, api: fakeApi(), logger: quietLogger,
      env: { GEMINI_API_KEY: 'test-key' },
    });
    assert.equal(result.status, 'generated');
    const file = path.join(root, 'posts', path.basename(result.outputPath));
    assert.ok(path.basename(file).startsWith(`${date}-`));
    const markdown = await readFile(file, 'utf8');
    assert.ok(markdown.includes(HEALTH_DISCLAIMER));
    assert.ok(markdown.includes('review_status: "미검토 초안"'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('본문에 주제 풀에 없는 링크가 생기면 저장하지 않는다', async () => {
  const root = await tempRoot();
  const now = new Date();
  try {
    const api = {
      interactions: {
        async create() {
          return { output_text: `## 본문\n\n문장입니다. https://shop.example.com/goods?ref=abc\n\n${HEALTH_DISCLAIMER}` };
        },
      },
    };
    await assert.rejects(() => main({
      rootDir: root, now, api, logger: quietLogger, env: { GEMINI_API_KEY: 'test-key' },
    }), (error) => error instanceof GeneratorError && error.code === 'UNKNOWN_SOURCE');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('오늘 글이 이미 있으면 다시 만들지 않는다', async () => {
  const root = await tempRoot();
  const now = new Date();
  const date = kstDate(now);
  try {
    await writeFile(path.join(root, 'posts', `${date}-already-there.md`), 'x');
    let called = 0;
    const api = { interactions: { async create() { called += 1; return { output_text: 'x' }; } } };
    const result = await main({
      rootDir: root, now, api, logger: quietLogger, env: { GEMINI_API_KEY: 'test-key' },
    });
    assert.equal(result.status, 'skipped');
    assert.equal(result.reason, 'daily-existing');
    assert.equal(called, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('API 키가 없으면 주제를 골라도 생성을 건너뛴다', async () => {
  const root = await tempRoot();
  try {
    const result = await main({
      rootDir: root, now: new Date(), api: fakeApi(), logger: quietLogger, env: {},
    });
    assert.equal(result.status, 'skipped');
    assert.equal(result.reason, 'no-key');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('모델 응답에서 본문 텍스트만 꺼낸다', () => {
  assert.equal(extractOutputText({
    steps: [
      { type: 'thought', content: [{ type: 'text', text: '생각' }] },
      { type: 'model_output', content: [{ type: 'text', text: '첫 문단' }, { type: 'text', text: '둘째 문단' }] },
      { type: 'model_output', content: [{ type: 'text', text: '셋째 문단' }] },
    ],
  }), '첫 문단\n둘째 문단\n셋째 문단');
  assert.equal(extractOutputText({}), '');
  assert.equal(extractOutputText(null), '');
});

test('REST 클라이언트는 본문을 보내고 오류 상태만 남긴다', async () => {
  const seen = [];
  const ok = createGeminiClient({
    apiKey: 'k',
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: '본문' }] }] }) };
    },
  });
  const result = await ok.interactions.create({ model: 'm', input: '요청' });
  assert.equal(result.output_text, '본문');
  assert.match(seen[0].url, /\/v1beta\/interactions$/u);
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers['x-goog-api-key'], 'k');
  assert.deepEqual(JSON.parse(seen[0].init.body), { model: 'm', input: '요청', store: false });

  const limited = createGeminiClient({
    apiKey: 'k',
    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: { message: 'secret-ish detail' } }) }),
  });
  await assert.rejects(() => limited.interactions.create({ model: 'm', input: '요청' }), (error) => (
    error.status === 429 && isRetryableError(error) && !error.message.includes('secret-ish detail')
  ));
});

test('날짜별 브리프가 있으면 주제 풀보다 먼저 쓴다', async () => {
  const root = await tempRoot();
  const now = new Date();
  const date = kstDate(now);
  try {
    await mkdir(path.join(root, 'content-briefs'), { recursive: true });
    await writeFile(path.join(root, 'content-briefs', `${date}.json`), JSON.stringify({
      keyword: '직접 쓴 브리프', slug: 'manual-brief-topic', category: '생활건강',
      facts_markdown: '- 손으로 정리한 사실\n- https://example.com/facts',
    }));
    const result = await main({
      rootDir: root, now, api: fakeApi(), logger: quietLogger, env: { GEMINI_API_KEY: 'test-key' },
    });
    assert.equal(result.status, 'generated');
    assert.ok(path.basename(result.outputPath).endsWith('-manual-brief-topic.md'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('모델 목록은 쉼표로 나누고 잘못된 ID는 거절한다', () => {
  assert.deepEqual(parseModelList('a-1, b-2 ,c'), ['a-1', 'b-2', 'c']);
  assert.deepEqual(parseModelList(''), []);
  assert.throws(() => parseModelList('bad/model'), (error) => error.code === 'INVALID_MODEL');
});

test('혼잡·한도 오류만 다시 시도 대상으로 본다', () => {
  assert.equal(isRetryableError({ status: 503 }), true);
  assert.equal(isRetryableError({ status: 429 }), true);
  assert.equal(isRetryableError(new Error('gemini-3.8-flash is currently experiencing high demand')), true);
  assert.equal(isRetryableError({ name: 'TimeoutError', message: 'request timeout' }), true);
  assert.equal(isRetryableError({ status: 400 }), false);
  assert.equal(isRetryableError(new Error('API key not valid')), false);
});

test('순간 오류는 한 번 더 시도해 글을 남긴다', async () => {
  const root = await tempRoot();
  try {
    let calls = 0;
    const api = {
      interactions: {
        async create({ input }) {
          calls += 1;
          if (calls === 1) { const error = new Error('high demand'); error.status = 503; throw error; }
          const url = /https?:\/\/[^\s)]+/u.exec(input)[0];
          return { output_text: `## 본문\n\n문장입니다. ${url}\n\n${HEALTH_DISCLAIMER}` };
        },
      },
    };
    const result = await main({
      rootDir: root, now: new Date(), api, logger: quietLogger,
      env: { GEMINI_API_KEY: 'test-key' }, retryDelayMs: 0,
    });
    assert.equal(result.status, 'generated');
    assert.equal(calls, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('기본 모델이 한도에 걸리면 다음 모델로 글을 만든다', async () => {
  const root = await tempRoot();
  try {
    const tried = [];
    const api = {
      interactions: {
        async create({ model, input }) {
          tried.push(model);
          if (model === 'gemini-3.8-flash') { const error = new Error('rate limit'); error.status = 429; throw error; }
          const url = /https?:\/\/[^\s)]+/u.exec(input)[0];
          return { output_text: `## 본문\n\n문장입니다. ${url}\n\n${HEALTH_DISCLAIMER}` };
        },
      },
    };
    const result = await main({
      rootDir: root, now: new Date(), api, logger: quietLogger, retryDelayMs: 0,
      env: { GEMINI_API_KEY: 'test-key', GEMINI_MODEL: 'gemini-3.8-flash', GEMINI_MODEL_FALLBACKS: 'gemini-3.6-flash' },
    });
    assert.equal(result.status, 'generated');
    assert.equal(result.model, 'gemini-3.6-flash');
    assert.deepEqual(tried, ['gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.6-flash']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('고칠 수 없는 요청 오류는 다시 시도하지 않고 멈춘다', async () => {
  const root = await tempRoot();
  try {
    let calls = 0;
    const api = {
      interactions: {
        async create() {
          calls += 1;
          const error = new Error('invalid request');
          error.status = 400;
          throw error;
        },
      },
    };
    await assert.rejects(() => main({
      rootDir: root, now: new Date(), api, logger: quietLogger, retryDelayMs: 0,
      env: { GEMINI_API_KEY: 'test-key' },
    }), (error) => error instanceof GeneratorError && error.code === 'API_ERROR');
    assert.equal(calls, 1);
    const posts = await listPublishedPosts(path.join(root, 'posts'));
    assert.deepEqual(posts, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
