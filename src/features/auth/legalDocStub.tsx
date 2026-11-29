/**
 * 登录/注册页条款弹窗的最小占位实现（模板自带）。
 *
 * 原产品的隐私政策 / 用户协议渲染器属于产品自有模块，不随登录门模板发布。
 * 这里只保留「先阅读并同意条款」弹窗所需的四个 API，避免页面断链；
 * 接入方请替换 DOCS 正文为你自己的协议内容（或改由后端下发）。
 */
import type { ReactNode } from 'react';
import type { Lang } from '@/i18n/langStorage';

export type LegalDoc = 'user-agreement' | 'privacy-policy' | 'experience-improvement';

interface Trilingual {
  zh: string;
  en: string;
  tw: string;
}

const DOCS: Record<LegalDoc, { title: Trilingual; body: Trilingual }> = {
  'user-agreement': {
    title: { zh: '《用户协议》', en: 'Terms of Service', tw: '《使用者協議》' },
    body: {
      zh: '请在接入时替换本占位文本为你的用户协议正文。\n\n## 账号与条款\n登录或注册即表示你已阅读并同意本产品的条款与隐私政策。',
      en: 'Replace this placeholder with your own Terms of Service.\n\n## Accounts and terms\nSigning in or registering means you have read and agreed to the terms and privacy policy.',
      tw: '請在接入時替換本佔位文字為你的使用者協議正文。\n\n## 帳號與條款\n登入或註冊即表示你已閱讀並同意本產品的條款與隱私權政策。',
    },
  },
  'privacy-policy': {
    title: { zh: '《隐私政策》', en: 'Privacy Policy', tw: '《隱私權政策》' },
    body: {
      zh: '请在接入时替换本占位文本为你的隐私政策正文。\n\n## 数据处理\n说明你收集哪些数据、如何使用、保留多久，以及用户如何行使权利。',
      en: 'Replace this placeholder with your own Privacy Policy.\n\n## Data handling\nDescribe what data you collect, how it is used, how long it is kept, and how users exercise their rights.',
      tw: '請在接入時替換本佔位文字為你的隱私權政策正文。\n\n## 資料處理\n說明你收集哪些資料、如何使用、保留多久，以及使用者如何行使權利。',
    },
  },
  'experience-improvement': {
    title: { zh: '《体验改进计划》', en: 'Experience Improvement Plan', tw: '《體驗改進計畫》' },
    body: {
      zh: '请在接入时替换本占位文本为你的体验改进计划正文。\n\n## 自愿参与\n参与与否不影响任何产品功能。',
      en: 'Replace this placeholder with your own experience improvement plan.\n\n## Voluntary\nParticipation is optional and does not affect any product feature.',
      tw: '請在接入時替換本佔位文字為你的體驗改進計畫正文。\n\n## 自願參與\n參與與否不影響任何產品功能。',
    },
  },
};

/** 取协议正文（三语），供弹窗渲染。 */
export function getDocBody(doc: LegalDoc, lang: Lang): string {
  const body = DOCS[doc].body;
  return lang === 'en' ? body.en : lang === 'zh-TW' ? body.tw : body.zh;
}

/** 取协议标题（三语），供弹窗标题。 */
export function getDocTitle(doc: LegalDoc, lang: Lang): string {
  const title = DOCS[doc].title;
  return lang === 'en' ? title.en : lang === 'zh-TW' ? title.tw : title.zh;
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={i}>{part.slice(2, -2)}</strong>
    ) : (
      part
    ),
  );
}

/** 极简 Markdown 渲染：# / ## / ### → 标题；- → 列表项；**x** → 加粗。 */
export function renderMarkdown(body: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  for (const [i, raw] of body.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    const cls = 'my-2 text-sm leading-relaxed text-text-secondary';
    if (line.startsWith('### ')) {
      nodes.push(<h4 key={i} className={cls}>{inline(line.slice(4))}</h4>);
    } else if (line.startsWith('## ')) {
      nodes.push(<h3 key={i} className={cls}>{inline(line.slice(3))}</h3>);
    } else if (line.startsWith('# ')) {
      nodes.push(<h2 key={i} className={cls}>{inline(line.slice(2))}</h2>);
    } else if (line.startsWith('- ')) {
      nodes.push(<p key={i} className={cls}>• {inline(line.slice(2))}</p>);
    } else {
      nodes.push(<p key={i} className={cls}>{inline(line)}</p>);
    }
  }
  return nodes;
}
