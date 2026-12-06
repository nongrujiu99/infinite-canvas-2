import { Input } from "antd";
import { useTranslation } from "react-i18next";

import { STUDIO_PROMPT_MAX } from "@/constant/studio/prompt";
import { cn } from "@/lib/utils";
import { useEcomStudioStore } from "@/stores/studio/use-ecom-studio-store";

/**
 * 自由生图的提示词输入框。
 *
 * 高度按 9 行正文给（14px / 24px 行高，约 206px）：提示词是这个入口唯一的内容来源，
 * 写成两行的小框等于逼用户在小窗里滚一段长文本；改用大框后，
 * 常见的一整段（主体 + 场景 + 光线 + 风格）能一眼看完，也方便对照着改。
 *
 * 文案按「有没有参考图」切换：没有图时是「描述你想要的画面」，有图时是「只写要怎么改」。
 * 同一段草稿两种用法都成立，所以不再拆成两个组件、两个入口。
 *
 * 与产品图模式的「补充描述」分开：那段文字进的是 [Operator notes]，作用域只到场景层；
 * 这里的文字就是完整的提示词，不经过视觉配方，也不追加任何 [Product lock]。
 */
export function PromptField() {
    const { t } = useTranslation();
    const prompt = useEcomStudioStore((state) => state.prompt);
    const setPrompt = useEcomStudioStore((state) => state.setPrompt);
    // 有参考图时模型是在改图，提示词该写「改什么」而不是「画什么」
    const withInputs = useEcomStudioStore((state) => state.editInputs.length > 0);

    return (
        <div>
            <Input.TextArea
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder={t(withInputs ? "studio.mode.editPromptPlaceholder" : "studio.mode.promptPlaceholder")}
                maxLength={STUDIO_PROMPT_MAX}
                // 行高按 antd 的 22px 算，9 行约 206px：正好是原来那个占位框（68px）的三倍；
                // 不设上限时贴长文会把控制区整条撑开
                autoSize={{ minRows: 9, maxRows: 18 }}
                className="!rounded-lg !text-sm !leading-6"
            />
            {/* 字数自己画：antd 的 showCount 会绝对定位到边框外面，压住下面这行提示 */}
            <div className="mt-1.5 flex items-start justify-between gap-3">
                <p className="text-xs leading-4 text-muted-foreground">{t(withInputs ? "studio.mode.editPromptHint" : "studio.mode.promptHint")}</p>
                <span className={cn("shrink-0 text-xs leading-4 tabular-nums", prompt.length > STUDIO_PROMPT_MAX * 0.9 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground/60")}>
                    {prompt.length}/{STUDIO_PROMPT_MAX}
                </span>
            </div>
        </div>
    );
}
