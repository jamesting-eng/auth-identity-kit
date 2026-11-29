/**
 * 工作台引导的优先级闸门（v3 · 创始人拍板）。
 *
 * 背景：工作台曾有四个可同时出现的引导 —— ① 新建项目全屏引导（OnboardingPage，
 * 独立路由）、② 工作台导览浮动卡（WorkbenchGuide）、③ 聚光分步导览（WorkbenchTour）、
 * ④ 手机号账号安全引导卡（PhoneSecurityGuide）+ Q4 一次性设密码提示。
 * 它们各自独立挂载、只靠 z-index 分层，会互相遮挡、甚至一个的关闭动作吞掉另一个。
 *
 * 创始人裁决：**账号安全引导必须等前面的新手引导全部结束再弹**，保证每一步都看得到。
 * 顺序：新建项目引导（未完成 → 本页不渲染）→ 工作台导览卡 → 聚光导览 → 账号安全引导 → Q4 提示。
 *
 * 本模块只回答一个问题：**前台此刻是否被更高优先级的引导占用**。
 * 纯函数、零副作用，便于单测与源码守卫；不碰任何 store 写入。
 */

export interface ForegroundGuideState {
  /** 新建项目全屏引导是否已完成（或主动跳过）。未完成时不该渲染任何账号类引导。 */
  onboardingDone: boolean;
  onboardingSkipped: boolean;
  /** 工作台导览浮动卡是否已看过（false = 卡还在前台）。 */
  workbenchGuideSeen: boolean;
  /** 聚光分步导览是否正在前台。 */
  workbenchTourOpen: boolean;
}

/**
 * 前台是否有更高优先级的引导占用。
 * - 新建项目引导未完成/未跳过：它在独立全屏路由上，账号类引导必须让路。
 * - 工作台导览卡未看过：浮动卡在前台，让路。
 * - 聚光导览正在开：全屏 portal（z-70+）遮住一切，让路。
 */
export function isForegroundGuideActive(s: ForegroundGuideState): boolean {
  const onboardingPending = !s.onboardingDone && !s.onboardingSkipped;
  return onboardingPending || !s.workbenchGuideSeen || s.workbenchTourOpen;
}
