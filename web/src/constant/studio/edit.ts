/**
 * 自由生图最多几张参考图。
 *
 * 4 张是主流多图编辑模型（gpt-image 系列、nano-banana）能稳定接受的上限；
 * 再多的图模型会开始丢细节，而且在 476px 宽的控制区里也排不下一行。
 */
export const EDIT_INPUT_MAX = 4;
