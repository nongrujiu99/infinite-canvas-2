/**
 * 结果图拖到参考图的载荷类型。
 *
 * 用自定义 MIME 而不是 `text/plain`：参考图槽位之间也在用 `text/plain` 传下标做排序，
 * 同一个字符串通道会让两种拖动互相误判。`dataTransfer.types` 在 dragover 阶段就能读到，
 * `getData` 只在 drop 阶段可读，所以「能不能接」与「接的是哪张」分两步判断。
 */
export const STUDIO_RESULT_DRAG_TYPE = "application/x-studio-result";
