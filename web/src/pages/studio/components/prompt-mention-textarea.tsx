import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";

/**
 * 自由生图的提示词输入框：带 `@` 引用的多行文本域。
 *
 * 与画布生成配置里的 `CanvasResourceMentionTextarea` 是同一套交互：敲 `@` 弹出候选、
 * 插入的是「图片N」整块标签、退格整块删。但那边绑死画布节点与画布主题（缩放、深色面板），
 * 这里照表单的观感重写了一份：候选就是上面那排参考图槽位，标签用的是提交时同一套编号
 * （`imageReferenceLabel`），所以提示词里写的「图片2」与请求里第二张图永远指同一张。
 *
 * 文本域保持 antd TextArea 的尺寸感（14px / 24px 行高、9 行起、18 行封顶），
 * 高亮层与原生文本逐字对齐：标签只加底色，不加内边距、不改字重，避免整段文字被推开。
 */

type MentionState = { start: number; query: string };

export type PromptMentionCandidate = {
    label: string;
    title: string;
    previewUrl?: string;
};

type Props = {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    maxLength: number;
    /** 当前可引用的标签，按槽位顺序：图片1、图片2…；空数组时 @ 不弹菜单。 */
    labels: string[];
    candidates: PromptMentionCandidate[];
};

// 9 行正文（9×24）+ 上下 4px 内边距 + 1px 边框，与原来的 antd TextArea 等高
const MIN_HEIGHT = 9 * 24 + 8 + 2;
const MAX_HEIGHT = 18 * 24 + 8 + 2;
const MENU_WIDTH = 256;
const MENU_MAX_HEIGHT = 224;
const MENU_GAP = 6;

/**
 * 触发 `@` 的前一个字符：行首、空白，或中日文字符 / 全角标点。
 *
 * 画布那边只认「行首或空白」，而中文用户常直接写成「把@图片1换成红色」，
 * 不认中日文就得先补一个空格才能弹菜单。这里放宽到「紧跟在汉字后面」也触发，
 * 插入结果与画布完全一样（还是「图片N + 空格」），只是多点一次也能用。
 */
const CHAR_BEFORE_LABEL = "(^|[\\s\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef])";
/** 与 CHAR_BEFORE_LABEL 同一套边界，判断「@」前一个字符是否允许起菜单。 */
const MENTION_BOUNDARY = /[\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

export function PromptMentionTextarea({ value, onChange, placeholder, maxLength, labels, candidates }: Props) {
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);
    const [mention, setMention] = useState<MentionState | null>(null);
    const [activeIndex, setActiveIndex] = useState(0);
    const [hasSelection, setHasSelection] = useState(false);

    const filtered = useMemo(() => {
        if (!mention) return [];
        const query = mention.query.trim().toLowerCase();
        if (!query) return candidates;
        return candidates.filter((item) => `${item.label} ${item.title}`.toLowerCase().includes(query));
    }, [candidates, mention]);

    // 长的标签先匹配，避免「图片1」抢走「图片10」
    const activeLabels = useMemo(() => Array.from(new Set(labels)).sort((a, b) => b.length - a.length), [labels]);
    // 只有正文里真的出现标签时才切到「透明文字 + 高亮层」：否则空有图、提示词里没引用，
    // 文字会跟着变透明，输入框看起来是空的
    const hasLabel = Boolean(value) && activeLabels.some((label) => value.includes(label));
    const showOverlay = hasLabel && !hasSelection;

    const updateValue = (next: string, caret?: number) => {
        onChange(next);
        if (typeof caret !== "number") return;
        requestAnimationFrame(() => {
            const element = textareaRef.current;
            if (!element) return;
            element.focus();
            element.setSelectionRange(caret, caret);
        });
    };

    const closeMention = () => {
        setMention(null);
        setActiveIndex(0);
    };

    const syncMention = (nextValue: string, caret: number) => {
        const prefix = nextValue.slice(0, caret);
        const match = /@([^\s@]*)$/.exec(prefix);
        const start = match ? caret - match[1].length - 1 : -1;
        // 行首也可以起菜单；前面若是汉字 / 空白 / 全角标点同样允许，英文单词中间则不弹
        const boundaryOk = start === 0 || (start > 0 && MENTION_BOUNDARY.test(prefix[start - 1]));
        if (!match || !boundaryOk || !activeLabels.length) {
            closeMention();
            return;
        }
        setMention({ start, query: match[1] });
        setActiveIndex(0);
    };

    const insertCandidate = (candidate: PromptMentionCandidate) => {
        if (!mention) return;
        const element = textareaRef.current;
        const caret = element?.selectionStart ?? value.length;
        const insert = `${candidate.label} `;
        const next = `${value.slice(0, mention.start)}${insert}${value.slice(caret)}`;
        closeMention();
        updateValue(next.slice(0, maxLength), Math.min(mention.start + insert.length, maxLength));
    };

    const updateSelectionState = () => {
        const element = textareaRef.current;
        setHasSelection(Boolean(element && element.selectionStart !== element.selectionEnd));
    };

    const syncOverlayScroll = () => {
        const element = textareaRef.current;
        if (!overlayRef.current || !element) return;
        overlayRef.current.scrollTop = element.scrollTop;
        overlayRef.current.scrollLeft = element.scrollLeft;
    };

    // 高度跟着内容走，和 autoSize 的 minRows/maxRows 一致：到 18 行后不再长，改为内部滚动
    useLayoutEffect(() => {
        const element = textareaRef.current;
        if (!element) return;
        element.style.height = "auto";
        const next = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, element.scrollHeight + 2));
        element.style.height = `${next}px`;
        element.style.overflowY = element.scrollHeight + 2 > MAX_HEIGHT ? "auto" : "hidden";
        syncOverlayScroll();
    }, [value]);

    const menu = mention && filtered.length && textareaRef.current ? (
        <MentionMenu
            menuRef={menuRef}
            anchor={textareaRef.current}
            caretIndex={mention.start}
            candidates={filtered}
            activeIndex={Math.min(activeIndex, filtered.length - 1)}
            onSelect={insertCandidate}
        />
    ) : null;

    // 菜单跟着外层滚走时位置就错了，直接收起；但文本域自身或菜单自身内部滚动时不关
    useEffect(() => {
        if (!mention) return;
        const onScroll = (event: Event) => {
            const target = event.target;
            if (target === textareaRef.current) return;
            if (target instanceof Node && menuRef.current?.contains(target)) return;
            closeMention();
        };
        const close = () => closeMention();
        window.addEventListener("scroll", onScroll, true);
        window.addEventListener("resize", close);
        return () => {
            window.removeEventListener("scroll", onScroll, true);
            window.removeEventListener("resize", close);
        };
    }, [mention]);

    return (
        <div className="relative rounded-md bg-card">
            {showOverlay ? (
                <div
                    ref={overlayRef}
                    aria-hidden
                    className="pointer-events-none absolute inset-0 overflow-hidden rounded-md border border-transparent px-[11px] py-1 text-sm leading-6 break-words whitespace-pre-wrap text-foreground"
                >
                    <HighlightedText value={value} labels={activeLabels} />
                </div>
            ) : null}
            <textarea
                ref={textareaRef}
                value={value}
                onChange={(event) => {
                    const next = event.target.value;
                    onChange(next.slice(0, maxLength));
                    syncMention(next, event.target.selectionStart);
                    requestAnimationFrame(() => {
                        syncOverlayScroll();
                        updateSelectionState();
                    });
                }}
                onSelect={() => updateSelectionState()}
                onKeyUp={() => updateSelectionState()}
                onPointerUp={() => updateSelectionState()}
                onScroll={() => syncOverlayScroll()}
                onBlur={() => {
                    setHasSelection(false);
                    window.setTimeout(closeMention, 120);
                }}
                onKeyDown={(event) => handleKeyDown(event, mention, filtered, activeIndex, setActiveIndex, closeMention, insertCandidate, value, textareaRef, activeLabels, updateValue)}
                placeholder={placeholder}
                spellCheck={false}
                className={cn(
                    "relative block w-full resize-none rounded-md border border-input bg-transparent px-[11px] py-1 text-sm leading-6 outline-none transition",
                    "placeholder:text-muted-foreground/70 focus:border-primary focus:ring-2 focus:ring-primary/15",
                )}
                style={showOverlay ? ({ color: "transparent", caretColor: "var(--foreground)" } as CSSProperties) : undefined}
            />
            {menu}
        </div>
    );
}

function handleKeyDown(
    event: KeyboardEvent<HTMLTextAreaElement>,
    mention: MentionState | null,
    filtered: PromptMentionCandidate[],
    activeIndex: number,
    setActiveIndex: (next: number) => void,
    closeMention: () => void,
    insertCandidate: (candidate: PromptMentionCandidate) => void,
    value: string,
    textareaRef: RefObject<HTMLTextAreaElement | null>,
    labels: string[],
    updateValue: (next: string, caret?: number) => void,
) {
    if (event.nativeEvent.isComposing) return;
    const element = textareaRef.current;
    const caret = element?.selectionStart ?? 0;
    const collapsed = element ? element.selectionStart === element.selectionEnd : true;

    // 退格/删除按标签整块处理：标签是普通文本，不拦就会只删掉「图」或「1」
    if ((event.key === "Backspace" || event.key === "Delete") && !mention && collapsed) {
        const result = deleteAdjacentLabel(value, caret, event.key === "Backspace" ? "backward" : "forward", labels);
        if (result) {
            event.preventDefault();
            updateValue(result.value, result.caret);
            requestAnimationFrame(() => {
                const next = textareaRef.current;
                if (next) next.setSelectionRange(result.caret, result.caret);
            });
            return;
        }
    }

    if (mention && filtered.length) {
        if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((activeIndex + 1) % filtered.length);
            return;
        }
        if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((activeIndex - 1 + filtered.length) % filtered.length);
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();
            insertCandidate(filtered[Math.min(activeIndex, filtered.length - 1)]);
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            closeMention();
        }
    }
}

function HighlightedText({ value, labels }: { value: string; labels: string[] }) {
    const pattern = new RegExp(`(${labels.map(escapeRegExp).join("|")})`, "g");
    return (
        <>
            {value.split(pattern).map((part, index) =>
                labels.includes(part) ? (
                    <span key={`${part}-${index}`} className="rounded-sm bg-primary/12 text-primary">
                        {part}
                    </span>
                ) : (
                    <span key={`${part}-${index}`}>{part}</span>
                ),
            )}
        </>
    );
}

function MentionMenu({ menuRef, anchor, caretIndex, candidates, activeIndex, onSelect }: { menuRef: RefObject<HTMLDivElement | null>; anchor: HTMLTextAreaElement; caretIndex: number; candidates: PromptMentionCandidate[]; activeIndex: number; onSelect: (candidate: PromptMentionCandidate) => void }) {
    // pointerdown 已经选过一次，后面的 click 不能再选：菜单还没卸载时会插入两份
    const selectedRef = useRef(false);
    const selectCandidate = (candidate: PromptMentionCandidate) => {
        if (selectedRef.current) return;
        selectedRef.current = true;
        onSelect(candidate);
    };
    const rect = anchor.getBoundingClientRect();
    const computed = window.getComputedStyle(anchor);
    const lineHeight = parseFloat(computed.lineHeight) || 24;
    const caret = caretPointOf(anchor, caretIndex);
    const caretLeft = rect.left + caret.left - anchor.scrollLeft;
    const caretTop = rect.top + caret.top - anchor.scrollTop;
    const left = clamp(caretLeft, 8, window.innerWidth - MENU_WIDTH - 8);
    const showAbove = caretTop + lineHeight + MENU_GAP + MENU_MAX_HEIGHT > window.innerHeight && caretTop - MENU_GAP - MENU_MAX_HEIGHT >= 8;
    const top = clamp(showAbove ? caretTop - MENU_GAP - MENU_MAX_HEIGHT : caretTop + lineHeight + MENU_GAP, 8, window.innerHeight - MENU_MAX_HEIGHT - 8);

    return createPortal(
        <div
            ref={menuRef}
            className="fixed z-[120] max-h-56 w-64 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-[var(--shadow-float)]"
            style={{ left, top }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            {candidates.map((candidate, index) => (
                <button
                    key={candidate.label}
                    type="button"
                    className={cn("flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition", index === activeIndex ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-accent")}
                    onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectCandidate(candidate);
                    }}
                    onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectCandidate(candidate);
                    }}
                >
                    {candidate.previewUrl ? <img src={candidate.previewUrl} alt="" className="size-9 shrink-0 rounded-sm object-cover" loading="lazy" decoding="async" /> : <span className="size-9 shrink-0 rounded-sm bg-muted" />}
                    <span className="min-w-0 flex-1">
                        <span className="block font-medium">{candidate.label}</span>
                        <span className={cn("block truncate", index === activeIndex ? "opacity-80" : "text-muted-foreground")}>{candidate.title}</span>
                    </span>
                </button>
            ))}
        </div>,
        document.body,
    );
}

const MIRROR_STYLE_PROPS = [
    "boxSizing",
    "width",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
    "fontStyle",
    "fontVariant",
    "fontWeight",
    "fontStretch",
    "fontSize",
    "lineHeight",
    "fontFamily",
    "textAlign",
    "textIndent",
    "letterSpacing",
    "wordSpacing",
    "tabSize",
    "textTransform",
] as const;

/** 量出光标在文本域里的像素位置：镜像一个同款 div 排一遍同样的文字。 */
function caretPointOf(textarea: HTMLTextAreaElement, index: number) {
    const computed = window.getComputedStyle(textarea);
    const mirror = document.createElement("div");
    const style = mirror.style;
    style.position = "absolute";
    style.top = "0";
    style.left = "-9999px";
    style.visibility = "hidden";
    style.whiteSpace = "pre-wrap";
    style.overflowWrap = "break-word";
    for (const prop of MIRROR_STYLE_PROPS) style[prop] = computed[prop];
    mirror.textContent = textarea.value.slice(0, index);
    const marker = document.createElement("span");
    marker.textContent = textarea.value.slice(index) || ".";
    mirror.appendChild(marker);
    document.body.appendChild(mirror);
    const point = { left: marker.offsetLeft, top: marker.offsetTop };
    document.body.removeChild(mirror);
    return point;
}

function clamp(value: number, min: number, max: number) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 标签是普通文本，没有原子性：退格只删一个字会留下「图」或「1」。
 * 这里把相邻的完整标签整块删掉，保留标签前的分隔空格。
 */
export function deleteAdjacentLabel(value: string, caret: number, direction: "backward" | "forward", labels: string[]): { value: string; caret: number } | null {
    if (direction === "backward") {
        const before = value.slice(0, caret);
        for (const label of labels) {
            if (!label) continue;
            // 最多只吞掉标签紧跟的单个行内空格，避免隔着换行或多个空格按退格时误删前面的标签
            const match = new RegExp(`${CHAR_BEFORE_LABEL}(${escapeRegExp(label)})[ \\t]?$`).exec(before);
            if (match) {
                const start = match.index + match[1].length;
                return { value: value.slice(0, start) + value.slice(caret), caret: start };
            }
        }
    } else {
        if (caret > 0 && !/[\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(value[caret - 1])) return null;
        const after = value.slice(caret);
        for (const label of labels) {
            if (!label) continue;
            const match = new RegExp(`^([ \\t]?)(${escapeRegExp(label)})(?=[\\s，。、；：,.;:!?）)]|$)`).exec(after);
            if (match) return { value: value.slice(0, caret) + value.slice(caret + match[0].length), caret };
        }
    }
    return null;
}
