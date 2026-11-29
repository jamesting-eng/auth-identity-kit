/**
 * 轻量日志器（C1 重构引入）。
 *
 * 双写助手 syncToRepo 需要把"仓库写入失败"上报出来，而不是像旧代码那样
 * 用 `.catch(() => {})` 把错误静默吞掉。浏览器环境统一走 console，
 * 加前缀便于在 DevTools 里过滤 orbit 相关日志。
 */
const PREFIX = '[orbit]';

export const logger = {
  error: (msg: string, ...args: unknown[]): void => {
    // eslint-disable-next-line no-console
    console.error(PREFIX, msg, ...args);
  },
  warn: (msg: string, ...args: unknown[]): void => {
    // eslint-disable-next-line no-console
    console.warn(PREFIX, msg, ...args);
  },
  info: (msg: string, ...args: unknown[]): void => {
    // eslint-disable-next-line no-console
    console.info(PREFIX, msg, ...args);
  },
};
