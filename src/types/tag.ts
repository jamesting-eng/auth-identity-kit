/** 模板自带的最小实体类型（原项目 types/entity.ts 属业务模块，未随登录门模板搬运）。 */
export type EntityType = 'product' | 'competitor' | 'customer' | 'project' | 'category';

export enum TagDimension {
  /** 竞品（调研资产组织） */
  COMPETITOR = 'COMPETITOR',
  CATEGORY = 'CATEGORY',
  PRICE_BAND = 'PRICE_BAND',
  /** 痛点（调研资产组织） */
  PAIN_POINT = 'PAIN_POINT',
  /** 项目（调研资产组织） */
  PROJECT = 'PROJECT',
}

export const TAG_DIMENSION_LABEL: Record<TagDimension, string> = {
  [TagDimension.COMPETITOR]: '竞品',
  [TagDimension.CATEGORY]: '品类',
  [TagDimension.PRICE_BAND]: '价格带',
  [TagDimension.PAIN_POINT]: '痛点',
  [TagDimension.PROJECT]: '项目',
};

/** 标签组（类图 TagGroup）。exclusive=true 时同组标签单选。 */
export interface TagGroup {
  id: string;
  name: string;
  dimension: TagDimension;
  exclusive: boolean;
  order: number;
}

/** 标签（类图 Tag）。 */
export interface Tag {
  id: string;
  groupId: string;
  name: string;
  color: string; // 色板 token 字符串，如 'violet'
  usageCount: number;
}

/** 引用式标签链接（类图 TagLink）；entityKey 多态引用任意对象。 */
export interface TagLink {
  tagId: string;
  entityType: EntityType;
  entityId: string;
  entityKey: string; // entityType + ':' + entityId
  taggedAt: string; // ISO
}

/** 双向索引（类图 TagIndex）。用 Record 以便 JSON 持久化（Map 不可序列化）。 */
export interface TagIndex {
  byEntity: Record<string, string[]>; // entityKey -> tagId[]
  byTag: Record<string, string[]>; // tagId -> entityKey[]
}

/** 筛选查询（类图 TagQuery）。groupsOr：组间 AND、组内 OR；keyword 模糊匹配实体名。 */
export interface TagQuery {
  groupsOr: string[][]; // 每个子数组 = 同一维度下的 OR 候选 tagId
  entityType?: EntityType;
  keyword?: string;
}

/** 构建双向索引（类图 TagService.buildIndex）。 */
export function buildIndex(links: TagLink[]): TagIndex {
  const byEntity: Record<string, string[]> = {};
  const byTag: Record<string, string[]> = {};
  for (const link of links) {
    if (!byEntity[link.entityKey]) byEntity[link.entityKey] = [];
    if (!byEntity[link.entityKey].includes(link.tagId)) {
      byEntity[link.entityKey].push(link.tagId);
    }
    if (!byTag[link.tagId]) byTag[link.tagId] = [];
    if (!byTag[link.tagId].includes(link.entityKey)) {
      byTag[link.tagId].push(link.entityKey);
    }
  }
  return { byEntity, byTag };
}

/** 取某实体标签（类图 TagIndex.tagsOf）。 */
export function tagsOf(index: TagIndex, entityKey: string): string[] {
  return index.byEntity[entityKey] ?? [];
}

/** 取某标签下实体（类图 TagIndex.entitiesOf）。 */
export function entitiesOf(index: TagIndex, tagId: string): string[] {
  return index.byTag[tagId] ?? [];
}
