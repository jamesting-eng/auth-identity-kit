import { nanoid } from 'nanoid';

/** ID 前缀约定（架构第 8 节）。 */
export type IdPrefix =
  | 'cmp_' // competitor
  | 'prd_' // product
  | 'cust_' // customer
  | 'prj_' // project（调研项目，S4 铺路）
  | 'cat_' // category（品类，S4 铺路）
  | 'tag_' // tag
  | 'grp_' // tag group
  | 'alert_' // alert
  | 'snap_' // snapshot
  | 'diag_' // diagnosis report
  | 'pev_' // project event（W1 决策留痕）
  | 'ird_' // industry report（V2 P1-① 行业报告库）
  | 'org_' // organization / tenant (local session createOrg)
  | 'mem_' // membership（V6-T4：组织 ↔ 用户的成员关系行）
  | 'cns_' // consent record（V6-T4：营销同意追加式记录）
  | 'msr_' // mail send record（V6-T8：邮件外发留痕）
  | 'cau_' // contact access audit（E6-S3b：联系方式访问留痕 · 只记谁在何时看了哪个组织）
  | 'inv_' // membership invite（V6-T10：成员邀请）
  | 'ue_' // usage event（V6-T6：用量事件）
  | 'ord_' // order（V6-T6：计费订单）
  | 'ble_' // billing ledger entry（V6-T6：计费台账追加项）
  | 'usr_' // user / org member (S8 settings module)
  | 'rev_'; // report revision (slice 3: chat-driven report refine)

/** 生成带前缀的唯一 ID。 */
export function newId(prefix: IdPrefix, size = 12): string {
  return prefix + nanoid(size);
}
