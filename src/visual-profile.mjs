/**
 * M-V4 三级视觉偏好画像：品牌 / 商品 / 任务三级，服务端唯一存储。
 *
 * 三条边界（对应实施计划 V2.0 §4.5 与诚实边界第 5 条）：
 * 1. 优先级解析 task > product > brand > default，逐字段合并；
 *    每个 resolved 字段都带 sources 来源标记，UI 必须如实展示，不得把
 *    ai_recommended 展示成"已确认偏好"。
 * 2. 来源只有三种：user_confirmed（用户明确选择）/ behavior_inferred（按操作记录）、
 *    ai_recommended（AI 建议，未经确认）。同一画像里，user_confirmed 字段
 *    不允许被 ai_recommended 写入覆盖——AI 建议只能填空白或已被用户放开的字段。
 * 3. 画像只引用 scope_id（brandKitId / projectId / runId），不复制品牌套件数据；
 *    品牌变更由既有 stale 机制处理。
 */

import { PERCEPTION_KEYS } from './perception.mjs';
import { BACKGROUNDS, COLOR_SATURATION, COLOR_BRIGHTNESS, COLOR_TONES } from './perception.mjs';
import { findScheme } from './perception.mjs';

export const PROFILE_VERSION = 'visual-profile.1';

export const PROFILE_LEVELS = Object.freeze(['brand', 'product', 'task']);
export const PROFILE_SOURCES = Object.freeze(['user_confirmed', 'behavior_inferred', 'ai_recommended']);

/** UI 展示用中文来源标签；ai_recommended 必须带「未确认」，不得写成肯定语气。 */
export const SOURCE_LABELS = Object.freeze({
  user_confirmed: '已确认',
  behavior_inferred: '按你的操作记录',
  ai_recommended: 'AI 建议，未确认',
});

/** 单个文本字段长度上限：画像不是笔记，过长说明该拆字段或另做记录。 */
const TEXT_MAX = 120;

const isText = value => typeof value === 'string' && value.trim().length > 0 && value.length <= TEXT_MAX;
const isBlank = value => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
const isStringArray = value => Array.isArray(value) && value.every(item => typeof item === 'string' && isText(item));

/** 画像主键：租户内 `${level}:${scopeId}`，与既有表主键规范一致（非空字符串）。 */
export const profileKey = (level, scopeId) => `${level}:${scopeId}`;

/** 画像空骨架：字段齐全且为空，保证读写双方都不需要判缺键。 */
export function emptyProfile(level, scopeId) {
  if (!PROFILE_LEVELS.includes(level)) throw new RangeError(`level 必须是 ${PROFILE_LEVELS.join(' / ')}`);
  if (typeof scopeId !== 'string' || scopeId.trim() === '') throw new RangeError('scope_id 必须是非空字符串');
  return {
    profile_id: profileKey(level, scopeId),
    level,
    scope_id: scopeId,
    business_positioning: {},
    perception: { primary: '', secondary: '' },
    visual_preferences: { color: {}, background: '', composition: '', lighting: '', whitespace: '', props: [], scene: '', scheme: '' },
    exclusions: { colors: [], backgrounds: [], compositions: [], elements: [] },
    sources: {},
    created_at: '',
    updated_at: '',
  };
}

const PREFERENCE_TEXT_FIELDS = ['background', 'composition', 'lighting', 'whitespace', 'scene'];
const EXCLUSION_FIELDS = ['colors', 'backgrounds', 'compositions', 'elements'];

/**
 * 校验写入补丁。返回问题数组（空数组 = 合法）。
 * 只校验画像自身的合法性，不校验 scope 归属——那是 API 层的租户职责。
 */
export function validateProfilePatch(patch = {}) {
  const problems = [];
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return ['patch 必须是对象'];
  }
  const allowedTop = ['business_positioning', 'perception', 'visual_preferences', 'exclusions'];
  for (const key of Object.keys(patch)) {
    if (!allowedTop.includes(key)) problems.push(`不支持的字段：${key}`);
  }
  if (patch.business_positioning !== undefined) {
    const positioning = patch.business_positioning;
    if (!positioning || typeof positioning !== 'object' || Array.isArray(positioning)) {
      problems.push('business_positioning 必须是对象');
    }
  }
  if (patch.perception !== undefined) {
    const perception = patch.perception;
    if (!perception || typeof perception !== 'object' || Array.isArray(perception)) {
      problems.push('perception 必须是对象');
    } else {
      for (const slot of ['primary', 'secondary']) {
        const value = perception[slot];
        if (!isBlank(value) && !PERCEPTION_KEYS.includes(value)) {
          problems.push(`perception.${slot} 只能是 ${PERCEPTION_KEYS.join(' / ')} 或留空`);
        }
      }
      const primary = perception.primary ?? '';
      const secondary = perception.secondary ?? '';
      if (primary && primary === secondary) problems.push('perception.primary 与 secondary 不能相同');
    }
  }
  if (patch.visual_preferences !== undefined) {
    const preferences = patch.visual_preferences;
    if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) {
      problems.push('visual_preferences 必须是对象');
    } else {
      for (const field of Object.keys(preferences)) {
        if (!PREFERENCE_TEXT_FIELDS.includes(field) && !['color', 'props', 'scheme'].includes(field)) {
          problems.push(`不支持的字段：visual_preferences.${field}`);
        }
      }
      for (const field of PREFERENCE_TEXT_FIELDS) {
        const value = preferences[field];
        if (value === undefined) continue;
        if (!isBlank(value) && !isText(value)) problems.push(`visual_preferences.${field} 必须是 1–${TEXT_MAX} 字的字符串或留空`);
      }
      if (preferences.background !== undefined && !isBlank(preferences.background)
        && !BACKGROUNDS.includes(preferences.background)) {
        problems.push(`visual_preferences.background 只能是 ${BACKGROUNDS.join(' / ')}`);
      }
      if (preferences.scheme !== undefined && !isBlank(preferences.scheme) && !findScheme(preferences.scheme)) {
        problems.push(`visual_preferences.scheme 未知：${preferences.scheme}`);
      }
      if (preferences.props !== undefined && !isBlank(preferences.props) && !isStringArray(preferences.props)) {
        problems.push('visual_preferences.props 必须是字符串数组');
      }
      if (preferences.color !== undefined && !isBlank(preferences.color)) {
        const color = preferences.color;
        if (!color || typeof color !== 'object' || Array.isArray(color)) {
          problems.push('visual_preferences.color 必须是对象');
        } else {
          if (color.saturation !== undefined && !COLOR_SATURATION.includes(color.saturation)) {
            problems.push(`visual_preferences.color.saturation 只能是 ${COLOR_SATURATION.join(' / ')}`);
          }
          if (color.brightness !== undefined && !COLOR_BRIGHTNESS.includes(color.brightness)) {
            problems.push(`visual_preferences.color.brightness 只能是 ${COLOR_BRIGHTNESS.join(' / ')}`);
          }
          if (color.tone !== undefined && !COLOR_TONES.includes(color.tone)) {
            problems.push(`visual_preferences.color.tone 只能是 ${COLOR_TONES.join(' / ')}`);
          }
        }
      }
    }
  }
  if (patch.exclusions !== undefined) {
    const exclusions = patch.exclusions;
    if (!exclusions || typeof exclusions !== 'object' || Array.isArray(exclusions)) {
      problems.push('exclusions 必须是对象');
    } else {
      for (const field of Object.keys(exclusions)) {
        if (!EXCLUSION_FIELDS.includes(field)) { problems.push(`不支持的字段：exclusions.${field}`); continue; }
        const value = exclusions[field];
        if (value === undefined || (Array.isArray(value) && value.length === 0)) continue;
        if (!isStringArray(value)) problems.push(`exclusions.${field} 必须是字符串数组`);
      }
    }
  }
  return problems;
}

/**
 * 把补丁写入画像，逐字段记录来源。
 *
 * 规则：
 * - 空值（'' / null / []）= 清除该字段并删掉它的来源标记（编辑 UI 的"清除"就走这里）；
 * - 每个被写入的字段 sources[path] = source；
 * - ai_recommended 不覆盖 user_confirmed：用户明确确认过的字段，AI 建议绕行，
 *   结果里用 skipped 告知调用方，不静默也不报错。
 */
export function applyPatch(profile, patch = {}, { source, at } = {}) {
  if (!PROFILE_SOURCES.includes(source)) throw new RangeError(`source 必须是 ${PROFILE_SOURCES.join(' / ')}`);
  const problems = validateProfilePatch(patch);
  if (problems.length > 0) throw new TypeError(problems.join('；'));
  const skipped = [];

  const ensureContainer = path => {
    const parts = path.split('.');
    let holder = profile;
    for (const part of parts.slice(0, -1)) {
      holder = holder[part];
    }
    return { holder, leaf: parts[parts.length - 1] };
  };

  const writeField = (path, value) => {
    const currentSource = profile.sources[path];
    if (source === 'ai_recommended' && currentSource === 'user_confirmed') {
      skipped.push(path);
      return;
    }
    const { holder, leaf } = ensureContainer(path);
    const cleared = value === null || value === undefined
      || (typeof value === 'string' && value.trim() === '')
      || (Array.isArray(value) && value.length === 0)
      || (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0);
    if (cleared) {
      if (Array.isArray(holder[leaf])) holder[leaf] = [];
      else if (holder[leaf] && typeof holder[leaf] === 'object') holder[leaf] = {};
      else holder[leaf] = '';
      delete profile.sources[path];
    } else {
      holder[leaf] = Array.isArray(value) ? [...value]
        : value && typeof value === 'object' ? { ...value }
          : String(value).trim();
      profile.sources[path] = source;
    }
    profile.updated_at = at;
  };

  if (patch.business_positioning !== undefined) {
    writeField('business_positioning', patch.business_positioning);
  }
  if (patch.perception !== undefined) {
    for (const slot of ['primary', 'secondary']) {
      if (patch.perception[slot] !== undefined) writeField(`perception.${slot}`, patch.perception[slot]);
    }
  }
  if (patch.visual_preferences !== undefined) {
    for (const field of ['background', 'composition', 'lighting', 'whitespace', 'scene', 'scheme']) {
      if (patch.visual_preferences[field] !== undefined) writeField(`visual_preferences.${field}`, patch.visual_preferences[field]);
    }
    if (patch.visual_preferences.props !== undefined) writeField('visual_preferences.props', patch.visual_preferences.props);
    if (patch.visual_preferences.color !== undefined) writeField('visual_preferences.color', patch.visual_preferences.color);
  }
  if (patch.exclusions !== undefined) {
    for (const field of EXCLUSION_FIELDS) {
      if (patch.exclusions[field] !== undefined) writeField(`exclusions.${field}`, patch.exclusions[field]);
    }
  }
  return { skipped };
}

/**
 * 逐字段解析：task > product > brand > default。
 * 输入里缺哪级就跳哪级（对象为 null 或字段全空视为该级没有发言权）。
 * 返回的每个字段都带 sources 与 resolved_from，UI 必须一起展示来源。
 *
 * 已失效的 scheme（目录变更后找不到）按空处理，不冒充有效偏好。
 */
export function resolveProfiles({ brand = null, product = null, task = null } = {}) {
  const levels = [
    ['brand', brand],
    ['product', product],
    ['task', task],
  ];
  const effective = emptyProfile('task', 'resolved');
  const resolvedFrom = {};
  // 字段清单从各来源画像汇总（resolved 骨架的键是固定的，但以来源为准更直白）
  const paths = new Set();
  for (const [, profile] of levels) {
    if (!profile) continue;
    for (const group of ['perception', 'visual_preferences', 'exclusions']) {
      for (const key of Object.keys(profile[group] ?? {})) paths.add(`${group}.${key}`);
    }
  }
  for (const path of paths) {
    for (const [level, profile] of [...levels].reverse()) {
      if (!profile) continue;
      const parts = path.split('.');
      const value = parts.reduce((holder, part) => (holder ? holder[part] : undefined), profile);
      if (value === undefined || value === null) continue;
      const empty = typeof value === 'string' ? value.trim() === ''
        : Array.isArray(value) ? value.length === 0
          : typeof value === 'object' ? Object.keys(value).length === 0 : false;
      if (empty) continue;
      if (path === 'visual_preferences.scheme' && !findScheme(value)) continue;
      const { holder, leaf } = (() => {
        const segments = path.split('.');
        let target = effective;
        for (const segment of segments.slice(0, -1)) target = target[segment];
        return { holder: target, leaf: segments[segments.length - 1] };
      })();
      holder[leaf] = Array.isArray(value) ? [...value]
        : value && typeof value === 'object' ? { ...value } : value;
      effective.sources[path] = profile.sources?.[path] ?? 'behavior_inferred';
      resolvedFrom[path] = level;
      break;
    }
  }
  delete effective.business_positioning;
  delete effective.level;
  delete effective.scope_id;
  delete effective.profile_id;
  delete effective.created_at;
  delete effective.updated_at;
  return { version: PROFILE_VERSION, resolved: effective, resolved_from: resolvedFrom };
}

/** 画像是否毫无内容（用于列表过滤与 resolve 的"该级没有发言权"判定）。 */
export function isProfileEmpty(profile) {
  if (!profile) return true;
  return Object.keys(profile.sources ?? {}).length === 0;
}
