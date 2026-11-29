import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { type TagQuery } from '@/types/tag';

export interface ToastItem {
  id: string;
  message: string;
}

export interface UiState {
  activeModule: string;
  toasts: ToastItem[];
  notificationOpen: boolean;
  filter: TagQuery;
  sidebarExpanded: boolean;
  /** P1 #9：新手/项目启动向导首启状态（持久化）。
   *  done=已完成（不再首启重定向）；skipped=用户主动跳过（不再强制，但「新建项目」可重进）。 */
  onboardingDone: boolean;
  onboardingSkipped: boolean;
  /** P1 #9 Slice B：工作台内引导浮层——用户关过一次就不再弹；设置页「重温」可重置。 */
  workbenchGuideSeen: boolean;
  /** P1 #9 Slice B+：分步工作台导览（聚光高亮）。会话态，不持久化——
   *  浮动卡「开始使用」与设置页「重看工作台导览」都会打开它。 */
  workbenchTourOpen: boolean;
  setActiveModule: (m: string) => void;
  toast: (message: string) => void;
  dismissToast: (id: string) => void;
  openNotifications: () => void;
  closeNotifications: () => void;
  setFilter: (q: TagQuery) => void;
  toggleSidebar: () => void;
  completeOnboarding: () => void;
  skipOnboarding: () => void;
  markGuideSeen: () => void;
  replayWorkbenchGuide: () => void;
  openWorkbenchTour: () => void;
  closeWorkbenchTour: () => void;
}

let toastSeq = 0;

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      activeModule: 'feed',
      toasts: [],
      notificationOpen: false,
      filter: { groupsOr: [] },
      sidebarExpanded: false,
      onboardingDone: false,
      onboardingSkipped: false,
      workbenchGuideSeen: false,
      workbenchTourOpen: false,

      setActiveModule: (m) => set({ activeModule: m }),

      toast: (message) => {
        const id = `toast-${++toastSeq}`;
        set((s) => ({ toasts: [...s.toasts, { id, message }] }));
        setTimeout(() => {
          set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
        }, 2500);
      },

      dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

      openNotifications: () => set({ notificationOpen: true }),
      closeNotifications: () => set({ notificationOpen: false }),

      setFilter: (q) => set({ filter: q }),

      toggleSidebar: () => set((s) => ({ sidebarExpanded: !s.sidebarExpanded })),

      completeOnboarding: () => set({ onboardingDone: true, onboardingSkipped: false }),
      // 创始人 v3 拍板：引导逐个独立、挨个强制弹出，一个跳过不影响下一个。
      // 跳过启动台（onboardingSkipped=true）不再连坐置 workbenchGuideSeen=true——
      // 工作台导览浮动卡依然要弹；账号卡先让位，等导览卡关闭（markGuideSeen）后再依次弹。
      // 旧规则曾把 workbenchGuideSeen 连带置 true（为解账号卡被无限压住），11-28 作废。
      skipOnboarding: () => set({ onboardingSkipped: true, workbenchGuideSeen: false }),
      markGuideSeen: () => set({ workbenchGuideSeen: true }),
      replayWorkbenchGuide: () => set({ workbenchGuideSeen: false }),
      openWorkbenchTour: () => set({ workbenchTourOpen: true }),
      closeWorkbenchTour: () => set({ workbenchTourOpen: false }),
    }),
    {
      name: 'orbit:ui',
      version: 2,
      // 老版本 orbit:ui 可能持久化了 sidebarExpanded 状态；
      // 新版默认收起侧边栏（工作台首屏给内容区更多空间），迁移时保留用户已手动切换的状态。
      migrate: (persistedState) => {
        const s = (persistedState ?? {}) as Partial<
          Pick<UiState, 'activeModule' | 'filter' | 'sidebarExpanded' | 'onboardingDone' | 'onboardingSkipped' | 'workbenchGuideSeen'>
        >;
        return {
          activeModule: s.activeModule ?? 'feed',
          filter: s.filter ?? { groupsOr: [] },
          sidebarExpanded: s.sidebarExpanded ?? false,
          onboardingDone: s.onboardingDone ?? false,
          onboardingSkipped: s.onboardingSkipped ?? false,
          workbenchGuideSeen: s.workbenchGuideSeen ?? false,
        };
      },
      // toasts / notificationOpen 不持久化（会话态）
      partialize: (s) => ({
        activeModule: s.activeModule,
        filter: s.filter,
        sidebarExpanded: s.sidebarExpanded,
        onboardingDone: s.onboardingDone,
        onboardingSkipped: s.onboardingSkipped,
        workbenchGuideSeen: s.workbenchGuideSeen,
      }),
    },
  ),
);
