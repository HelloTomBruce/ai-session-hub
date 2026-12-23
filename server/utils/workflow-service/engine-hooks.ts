/**
 * 引擎→调度器的轻量回调桥（避免 engine ↔ scheduler 循环 import）：
 * engine 在派发回执处理后 fire；scheduler 启动时注册消费方。
 */
type StageCompletedListener = () => void

const listeners = new Set<StageCompletedListener>()

export function setOnStageCompleted(listener: StageCompletedListener): void {
  listeners.add(listener)
}

export function fireStageCompleted(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // 调度器异常不阻塞派发流程
    }
  }
}

/** 测试辅助 */
export function clearStageCompletedListenersForTest(): void {
  listeners.clear()
}
