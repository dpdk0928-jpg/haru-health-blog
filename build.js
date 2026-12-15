import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import MarkdownIt from 'markdown-it';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
export const DISCLAIMER = '건강 정보이며 의학적 진단을 대신하지 않습니다. 개인의 증상·진료·치료는 의료 전문가와 상담하세요.';
export const CATEGORIES = [
  ['blood-sugar', '혈당', '식사와 일상 속 혈당 이야기'],
  ['blood-pressure', '혈압', '차근차근 알아보는 혈압 정보'],
  ['joints', '관절', '편안한 움직임을 위한 정보'],
  ['sleep', '수면', '하루의 끝, 편안한 쉼'],
  ['nutrition', '식습관', '매일의 식탁을 위한 이야기'],
  ['daily-health', '생활건강', '일상에서 시작하는 건강 읽기'],
];
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (s) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
const h = escapeHtml;
const xml = escapeHtml;

export function normalizeOrigin(value) {
  if (!value?.trim()) return '';
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('SITE_URL은 경로·인증정보 없는 http(s) 운영 도메인이어야 합니다.');
  }
  return url.origin;
}

async function readPosts(root) {
  const directory = path.join(root, 'posts');
  let files;
  try { files = (await fs.readdir(directory)).filter((file) => file.endsWith('.md')).sort(); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const posts = [];
  for (const file of files) {
    if (!/^\d{4}-\d{2}-\d{2}-[a-z0-9가-힣]+(?:-[a-z0-9가-힣]+)*\.md$/.test(file)) throw new Error(`올바르지 않은 파일명: ${file}`);
    const { data, content } = matter(await fs.readFile(path.join(directory, file), 'utf8'));
    for (const key of ['title', 'description', 'slug', 'date', 'category']) {
      if (typeof data[key] !== 'string' || !data[key].trim()) throw new Error(`${file}: ${key}는 비어 있지 않은 문자열이어야 합니다. date는 따옴표로 감싸세요.`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date) || !Number.isFinite(Date.parse(`${data.date}T00:00:00Z`)) || new Date(`${data.date}T00:00:00Z`).toISOString().slice(0, 10) !== data.date) throw new Error(`${file}: 유효하지 않은 날짜`);
    if (!/^[a-z0-9가-힣]+(?:-[a-z0-9가-힣]+)*$/.test(data.slug)) throw new Error(`${file}: 유효하지 않은 slug`);
    if (file !== `${data.date}-${data.slug}.md`) throw new Error(`${file}: date/slug와 파일명이 일치하지 않습니다.`);
    if (!CATEGORIES.some(([, name]) => name === data.category)) throw new Error(`${file}: 알 수 없는 분류 '${data.category}'`);
    for (const key of ['draft', 'sample', 'reviewed', 'generated']) {
      if (data[key] !== undefined && typeof data[key] !== 'boolean') throw new Error(`${file}: ${key}는 true/false여야 합니다.`);
    }
    if (!content.trim()) throw new Error(`${file}: 본문이 비었습니다.`);
    if (data.draft === true) continue;
    const route = `/posts/${file.slice(0, -3)}/`;
    // Article title comes from frontmatter; normalize Markdown H1 into H2.
    const body = content.replace(/^# /gm, '## ');
    posts.push({ ...data, route, html: md.render(body), reading: Math.max(1, Math.ceil(content.length / 650)) });
  }
  return posts.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, 'ko'));
}

function svgMark() {
  return '<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><rect width="40" height="40" rx="12" fill="#164c3e"/><path d="M12 26c0-12 8-17 18-16 0 12-6 18-16 18m0 0 11-13" fill="none" stroke="#f9f6ed" stroke-width="2.5" stroke-linecap="round"/></svg>';
}

function shell({ title, description, route, body, origin, adClient, post, noindex = false }) {
  const canonical = origin ? `${origin}${route}` : '';
  const ad = adClient && origin && !noindex ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${h(adClient)}" crossorigin="anonymous"></script>` : '<!-- AdSense head slot: 승인 후 ADSENSE_CLIENT=ca-pub-16자리번호를 설정하세요. 현재 비활성. -->';
  const schema = post && origin ? `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'BlogPosting', headline: post.title, description: post.description, datePublished: `${post.date}T06:00:00+09:00`, mainEntityOfPage: canonical, author: { '@type': 'Organization', name: '하루건강 편집팀' } }).replace(/</g, '\\u003c')}</script>` : '';
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)} · 하루건강</title><meta name="description" content="${h(description)}">
<meta name="robots" content="${!origin || noindex ? 'noindex, nofollow' : 'index, follow'}">
<meta property="og:type" content="${post ? 'article' : 'website'}"><meta property="og:title" content="${h(title)}"><meta property="og:description" content="${h(description)}"><meta property="og:site_name" content="하루건강"><meta property="og:locale" content="ko_KR">
${canonical ? `<link rel="canonical" href="${h(canonical)}"><meta property="og:url" content="${h(canonical)}"><meta property="og:image" content="${h(origin)}/assets/share.png">` : ''}
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${h(title)}"><meta name="twitter:description" content="${h(description)}">${origin ? `<meta name="twitter:image" content="${h(origin)}/assets/share.png">` : ''}
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/styles.css">${ad}${schema}</head>
<body><a class="skip" href="#main">본문으로 바로가기</a><header class="header"><div class="header-inner"><a class="brand" href="/" aria-label="하루건강 홈">${svgMark()}<span>하루건강<small>천천히 읽고, 건강하게 오래</small></span></a><nav aria-label="주 메뉴"><a href="/#articles">건강 읽기</a><a href="/about/">소개</a><a href="/editorial/">편집 원칙</a></nav></div></header>
${!origin ? '<div class="preview-note">설정 미리보기 · SITE_URL을 등록하기 전에는 검색엔진에 노출되지 않습니다.</div>' : ''}
<main id="main">${body}</main><footer><div class="footer-inner"><div><a class="footer-brand" href="/">하루건강</a><p>하루 하나, 나를 위한 건강 읽기.</p></div><div><a href="/about/">블로그 소개</a><a href="/editorial/">편집 원칙</a><a href="/privacy/">개인정보 안내</a></div><p class="disclaimer">${DISCLAIMER}</p><small>© 하루건강 · 공식 자료와 함께 읽는 생활건강 정보</small></div></footer></body></html>\n`;
}

function postRow(post) {
  const status = post.sample ? '샘플 글' : post.generated && !post.reviewed ? 'AI 초안 · 미검토' : post.reviewed ? '편집 검토' : '정보 글';
  return `<article class="post-row"><div class="post-meta"><span class="category">${h(post.category)}</span><span>${h(post.date.replaceAll('-', '.'))}</span><span>${post.reading}분 읽기</span><span class="status">${status}</span></div><h3><a href="${h(post.route)}">${h(post.title)}<span aria-hidden="true">↗</span></a></h3><p>${h(post.description)}</p></article>`;
}

const information = {
  about: ['하루건강을 소개합니다', '50~70대 독자를 위한 읽기 편한 생활건강 블로그입니다.', '<p class="lead">건강 정보는 쉽게 읽을 수 있어야 합니다.</p><p>하루건강은 혈당·혈압·관절·수면·식습관·생활건강을 주제로, 공개된 공식 자료를 이해하기 쉬운 말로 정리하는 블로그입니다.</p><h2>신뢰를 위한 약속</h2><p>근거가 되는 출처를 남기고, 정보와 의견을 구분합니다. 의료기관이나 의료 전문가가 운영하는 진료 서비스가 아니며 개인별 진단을 제공하지 않습니다.</p><h2>지금 보고 계신 콘텐츠</h2><p>기본 포함 글은 구조를 확인하기 위한 샘플입니다. AI 생성 글에는 작성 방식과 편집 검토 여부를 표시합니다. 공개 운영 전 샘플을 교체하고 운영자 정보와 연락 창구를 실제 정보로 보완하세요.</p>'],
  editorial: ['편집 원칙', '출처·검토 여부를 공개하고 과장된 건강 정보를 피합니다.', '<p class="lead">쉽게 설명하되, 단정하지 않습니다.</p><h2>출처가 먼저입니다</h2><p>공식 기관의 공개 자료를 참고하고 원문 링크를 제공합니다. URL이 있다는 것만으로 모든 문장이 검증되는 것은 아니므로 원문과 설명을 함께 확인하세요.</p><h2>AI와 편집 검토</h2><p>자동 생성 글은 날짜별 출처 브리프 또는 저장소에 검토해 둔 건강 주제 풀(content/topic-pool.json)을 사용하며, 기본적으로 AI 초안·미검토 상태를 표시합니다. 편집자가 내용과 출처를 실제로 확인한 경우에만 reviewed: true로 변경합니다. 초안을 비공개로 보관하려면 draft: true를 지정합니다.</p><h2>광고와 제휴</h2><p>본문에는 상품 홍보나 제휴·수수료 링크를 넣지 않습니다. 생성 단계에서 브리프에 없는 주소가 본문에 들어오면 글을 저장하지 않습니다.</p><h2>다루지 않는 내용</h2><p>개인별 진단, 약 복용량의 변경·중단, 치료 대체, 건강 효과나 수익 보장, 가상의 개인 경험은 다루지 않습니다.</p><h2>수정과 최신성</h2><p>게시일과 자료의 기준일을 확인하세요. 오류를 발견하면 게시물을 수정하고 필요하면 비공개 처리합니다. 실제 운영 전 문의 창구를 이 페이지에 추가하세요.</p>'],
  privacy: ['개인정보 안내', '이 정적 블로그의 기본 데이터 처리 범위를 안내합니다.', '<p class="lead">이 사이트에는 회원가입과 입력 폼이 없습니다.</p><h2>기본 구성</h2><p>블로그 코드 자체에는 이름·전화번호·건강기록을 수집하는 폼, 로그인, 분석 스크립트가 없습니다. 호스팅 제공자는 접속 로그 등을 처리할 수 있으므로 실제 서비스의 정책을 확인하세요.</p><h2>외부 링크와 광고</h2><p>외부 링크를 열면 해당 사이트의 개인정보 정책이 적용됩니다. 기본 광고 슬롯은 비활성화되어 있습니다. 운영자가 광고를 활성화하면 Google 등 제3자가 쿠키·기기 정보를 처리할 수 있어 실제 광고 설정과 관련 법률에 맞는 고지 및 동의 절차가 별도로 필요합니다.</p><h2>운영 전 보완</h2><p>이 안내는 기본 템플릿입니다. 운영자 연락처, 실제 호스팅·광고·통계 도구, 보관기간과 적용 법률에 맞게 고지 내용을 검토하고 보완하세요.</p>'],
};

export async function buildSite({ root = ROOT, siteUrl = process.env.SITE_URL || '', adClient = process.env.ADSENSE_CLIENT || '' } = {}) {
  const origin = normalizeOrigin(siteUrl);
  if (adClient && !/^ca-pub-\d{16}$/.test(adClient)) throw new Error('ADSENSE_CLIENT는 ca-pub-로 시작하는 16자리 publisher ID여야 합니다.');
  const posts = await readPosts(root);
  const dist = path.join(root, 'dist');
  await fs.rm(dist, { recursive: true, force: true });
  await fs.mkdir(dist, { recursive: true });
  try { await fs.cp(path.join(root, 'public'), dist, { recursive: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const routes = [];
  async function page(route, title, description, body, post, noindex = false) {
    const relative = route === '/' ? 'index.html' : route === '/404.html' ? '404.html' : `${route.slice(1)}index.html`;
    const target = path.join(dist, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, shell({ title, description, route, body, origin, adClient, post, noindex }));
    if (!noindex) routes.push({ path: route, title });
  }
  const categoryLinks = CATEGORIES.map(([id, name]) => `<a class="chip" href="/category/${id}/">${h(name)} <span>${posts.filter((p) => p.category === name).length}</span></a>`).join('');
  const featured = posts[0];
  const hero = `<section class="hero wrap"><div class="hero-copy"><p class="eyebrow">50–70대를 위한 생활건강 노트</p><h1>하루 하나,<br>나를 위한 <em>건강 읽기.</em></h1><p class="hero-description">어려운 건강 정보는 쉽게.<br>공식 자료와 함께, 내 속도에 맞춰 읽어보세요.</p><a class="button" href="#articles">오늘의 건강 이야기 <span aria-hidden="true">↓</span></a></div><aside class="feature"><p class="eyebrow">처음 읽는 분께</p>${featured ? `<span class="feature-category">${h(featured.category)}</span><h2><a href="${h(featured.route)}">${h(featured.title)}</a></h2><p>${h(featured.description)}</p><a class="text-link" href="${h(featured.route)}">천천히 읽어보기 <span aria-hidden="true">→</span></a>` : '<h2>건강 정보,<br>출처부터 확인해요.</h2><p>아직 공개된 글이 없습니다. 소개와 편집 원칙을 먼저 살펴보세요.</p><a class="text-link" href="/editorial/">편집 원칙 읽기 →</a>'}<span class="feature-number" aria-hidden="true">01</span></aside></section>`;
  await page('/', '하루 하나, 나를 위한 건강 읽기', '50~70대 독자를 위한 시니어 생활건강 블로그. 혈당·혈압·관절·수면·식습관 정보를 공식 자료와 함께 쉽게 읽어보세요.', `${hero}<section class="topic-bar wrap" aria-label="건강 주제"><span>관심 있는 주제로 읽어요</span><div class="chips">${categoryLinks}</div></section><section id="articles" class="articles wrap"><div class="section-heading"><div><p class="eyebrow">HEALTH NOTES</p><h2>차근차근, 건강 이야기</h2></div><span>전체 ${posts.length}편</span></div><div class="article-layout"><div>${posts.length ? posts.map(postRow).join('') : '<p class="empty">아직 공개된 글이 없습니다.</p>'}</div><aside class="reading-note"><span class="small-rule"></span><h3>건강 정보는<br>함께 확인해요.</h3><p>숫자와 권고는 사람마다 다를 수 있습니다. 글 속 출처와 의료 전문가의 안내를 함께 살펴보세요.</p><a href="/editorial/">우리의 편집 원칙 →</a></aside></div></section>`);
  for (const [id, name, description] of CATEGORIES) {
    const selected = posts.filter((p) => p.category === name);
    await page(`/category/${id}/`, `${name} 이야기`, description, `<section class="wrap page-content"><a class="back" href="/">← 전체 이야기</a><p class="eyebrow">건강 주제</p><h1>${h(name)}</h1><p class="lead">${h(description)}</p><div class="chips">${categoryLinks}</div><div class="category-list">${selected.length ? selected.map(postRow).join('') : '<div class="empty"><h2>이 주제의 글을 준비하고 있습니다.</h2><p>다른 주제의 건강 이야기를 먼저 읽어보세요.</p><a href="/#articles">전체 글 보기 →</a></div>'}</div></section>`);
  }
  for (const post of posts) {
    await page(post.route, post.title, post.description, `<article class="article-page"><a class="back" href="/">← 전체 이야기</a><div class="post-meta"><span class="category">${h(post.category)}</span><time datetime="${h(post.date)}">${h(post.date.replaceAll('-', '.'))}</time><span>${post.reading}분 읽기</span></div><h1>${h(post.title)}</h1><p class="lead">${h(post.description)}</p>${post.sample ? '<div class="notice">구조를 확인하기 위한 샘플 글입니다. 실제 운영 전에 검토·교체하세요.</div>' : post.generated && !post.reviewed ? '<div class="notice">AI가 작성한 초안입니다. 아직 편집 검토를 마치지 않았습니다. 원문 출처와 함께 확인하세요.</div>' : ''}<div class="prose">${post.html}</div><aside class="medical-note">${DISCLAIMER}</aside><a class="text-link" href="/editorial/">이 글의 편집 원칙 →</a></article>`, post);
  }
  for (const [id, [title, description, content]] of Object.entries(information)) {
    await page(`/${id}/`, title, description, `<article class="article-page"><a class="back" href="/">← 홈으로</a><h1>${h(title)}</h1><div class="prose">${content}</div></article>`);
  }
  await page('/404.html', '페이지를 찾을 수 없습니다', '요청하신 페이지가 없습니다.', '<section class="wrap empty error-page"><p class="eyebrow">404</p><h1>이 페이지는 찾을 수 없어요.</h1><p>주소를 확인하거나 다른 건강 이야기를 읽어보세요.</p><a class="button" href="/">홈으로 돌아가기</a></section>', undefined, true);
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${origin ? routes.map(({ path: route }) => `<url><loc>${xml(origin + route)}</loc></url>`).join('') : ''}</urlset>\n`;
  await fs.writeFile(path.join(dist, 'sitemap.xml'), sitemap);
  await fs.writeFile(path.join(dist, 'robots.txt'), origin ? `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n` : 'User-agent: *\nDisallow: /\n');
  await fs.writeFile(path.join(dist, 'manus-routes.json'), JSON.stringify({ routes }, null, 2) + '\n');
  if (adClient && origin) await fs.writeFile(path.join(dist, 'ads.txt'), `google.com, ${adClient.slice(3)}, DIRECT, f08c47fec0942fa0\n`);
  console.log(`정적 빌드 완료: ${posts.length}편, ${routes.length}개 페이지 → ${dist}${origin ? '' : ' (SITE_URL 미설정: noindex)'}`);
  return { posts, routes, dist };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildSite().catch((error) => { console.error(`빌드 실패: ${error.message}`); process.exitCode = 1; });
}
