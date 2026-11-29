/**
 * 统一国家码数据源（国际化框架底座 · 与云厂商无关）。
 *
 * 设计原则：
 * 1. 单一真相源：UI 选择器、号码校验、归一化都读这张表，杜绝"两张分裂的国家码表"。
 * 2. 一码一旗：每个国家/地区都有 24x16 规格的国旗 SVG，与中国对齐。
 * 3. smsSupported 标记当前**真正可发码**的国家码：目前只有 +86。
 *    非 +86 在 UI 可选、框架就位，但发码路径必须拦下并给"暂未开通"提示——
 *    绝不把号码交给平台：平台当前只接受 +86，且 SDK 的 normalizePhone 会把
 *    `+1 2025550100` 误改写成 `+86 12025550100`（去非数字后 11 位、1 开头，命中中国正则）。
 * 4. 将来国际化（换云）时：把对应国家 smsSupported 改 true + 接好新发码通道即可，
 *    UI / 数据 / 国旗资产全部复用，不推倒重来。
 *
 * 注意：三语标签用三参 t() 就地翻译，不进中央词典（i18n audit 多参豁免）。
 */

import flagCn from '@/assets/flag-cn.svg';
import flagUs from '@/assets/flags/flag-us.svg';
import flagGb from '@/assets/flags/flag-gb.svg';
import flagJp from '@/assets/flags/flag-jp.svg';
import flagKr from '@/assets/flags/flag-kr.svg';
import flagSg from '@/assets/flags/flag-sg.svg';
import flagDe from '@/assets/flags/flag-de.svg';
import flagFr from '@/assets/flags/flag-fr.svg';
import flagCa from '@/assets/flags/flag-ca.svg';
import flagAu from '@/assets/flags/flag-au.svg';
import flagIn from '@/assets/flags/flag-in.svg';
import flagBr from '@/assets/flags/flag-br.svg';
import flagMx from '@/assets/flags/flag-mx.svg';
import flagHk from '@/assets/flags/flag-hk.svg';
import flagMo from '@/assets/flags/flag-mo.svg';
import flagTw from '@/assets/flags/flag-tw.svg';

export interface CountryCodeOption {
  /** 拨号前缀，如 '+86'。 */
  code: string;
  /** ISO 3166-1 alpha-2，如 'CN'。 */
  iso: string;
  /** 国旗 SVG URL（24x16，与 flag-cn.svg 同规格）。 */
  flag: string;
  /** 三语名称（简 / 英 / 繁）。 */
  label: { zh: string; en: string; tw: string };
  /** 该国国内号码位数（不含国家码）。 */
  nationalLength: number;
  /** 当前是否真正可发短信验证码。当前仅 +86；其余为"框架就位、未接线"。 */
  smsSupported: boolean;
}

export const COUNTRY_CODES: readonly CountryCodeOption[] = [
  { code: '+86', iso: 'CN', flag: flagCn, label: { zh: '中国大陆', en: 'Chinese mainland', tw: '中國大陸' }, nationalLength: 11, smsSupported: true },
  { code: '+852', iso: 'HK', flag: flagHk, label: { zh: '中国香港', en: 'Hong Kong, China', tw: '中國香港' }, nationalLength: 8, smsSupported: false },
  { code: '+853', iso: 'MO', flag: flagMo, label: { zh: '中国澳门', en: 'Macao, China', tw: '中國澳門' }, nationalLength: 8, smsSupported: false },
  { code: '+886', iso: 'TW', flag: flagTw, label: { zh: '中国台湾', en: 'Taiwan, China', tw: '中國台灣' }, nationalLength: 9, smsSupported: false },
  { code: '+1', iso: 'US', flag: flagUs, label: { zh: '美国', en: 'United States', tw: '美國' }, nationalLength: 10, smsSupported: false },
  { code: '+1', iso: 'CA', flag: flagCa, label: { zh: '加拿大', en: 'Canada', tw: '加拿大' }, nationalLength: 10, smsSupported: false },
  { code: '+44', iso: 'GB', flag: flagGb, label: { zh: '英国', en: 'United Kingdom', tw: '英國' }, nationalLength: 10, smsSupported: false },
  { code: '+81', iso: 'JP', flag: flagJp, label: { zh: '日本', en: 'Japan', tw: '日本' }, nationalLength: 10, smsSupported: false },
  { code: '+82', iso: 'KR', flag: flagKr, label: { zh: '韩国', en: 'South Korea', tw: '韓國' }, nationalLength: 10, smsSupported: false },
  { code: '+65', iso: 'SG', flag: flagSg, label: { zh: '新加坡', en: 'Singapore', tw: '新加坡' }, nationalLength: 8, smsSupported: false },
  { code: '+61', iso: 'AU', flag: flagAu, label: { zh: '澳大利亚', en: 'Australia', tw: '澳大利亞' }, nationalLength: 9, smsSupported: false },
  { code: '+49', iso: 'DE', flag: flagDe, label: { zh: '德国', en: 'Germany', tw: '德國' }, nationalLength: 11, smsSupported: false },
  { code: '+33', iso: 'FR', flag: flagFr, label: { zh: '法国', en: 'France', tw: '法國' }, nationalLength: 9, smsSupported: false },
  { code: '+91', iso: 'IN', flag: flagIn, label: { zh: '印度', en: 'India', tw: '印度' }, nationalLength: 10, smsSupported: false },
  { code: '+55', iso: 'BR', flag: flagBr, label: { zh: '巴西', en: 'Brazil', tw: '巴西' }, nationalLength: 11, smsSupported: false },
  { code: '+52', iso: 'MX', flag: flagMx, label: { zh: '墨西哥', en: 'Mexico', tw: '墨西哥' }, nationalLength: 10, smsSupported: false },
];

/**
 * 当前对外可见列表：创始人 11-27 拍板，平台只支持 +86，故 UI 只露出中国大陆。
 * 全量 16 项数据、国旗资产、服务层闸口与拦截分支一行不动，国际化时在此逐项放开即可。
 * 刻意写成显式清单而非 `COUNTRY_CODES.filter(c => c.smsSupported)`：
 * 将来某国已开通发码但暂不展示时，filter 会自动把它放出来，显式清单才可控。
 */
export const VISIBLE_COUNTRY_CODES: readonly CountryCodeOption[] = [
  { code: '+86', iso: 'CN', flag: flagCn, label: { zh: '中国大陆', en: 'Chinese mainland', tw: '中國大陸' }, nationalLength: 11, smsSupported: true },
];

export const DEFAULT_COUNTRY_CODE = '+86';

/** 按拨号前缀查（美/加同为 +1，返回第一个=美国；iso 精确查找用 findByIso）。 */
export function findByCode(code: string): CountryCodeOption | undefined {
  return COUNTRY_CODES.find((c) => c.code === code);
}

/** 按 ISO 精确查（区分 +1 的美国与加拿大）。 */
export function findByIso(iso: string): CountryCodeOption | undefined {
  return COUNTRY_CODES.find((c) => c.iso === iso);
}

/** 当前是否真正可发码。未知国家码一律 false（不猜、不放行）。 */
export function isSmsSupported(code: string): boolean {
  return findByCode(code)?.smsSupported === true;
}

/** 号码位数校验（不含国家码）。未知国家码一律 false。 */
export function isValidNationalPhone(code: string, phone: string): boolean {
  const country = findByCode(code);
  if (!country) return false;
  const digits = phone.replace(/\D/g, '');
  return digits.length === country.nationalLength;
}

/** 组装 E.164 无空格形态，供云 auth SDK 使用（仅在 isSmsSupported 通过后才可调用）。 */
export function toE164(code: string, phone: string): string {
  return `${code}${phone.replace(/\D/g, '')}`;
}
