import { findEcomAngle, findEcomCategory, type EcomAngleId, type EcomCategoryId } from "@/constant/ecom/categories";
import type { EcomPalette, EcomStyle } from "@/constant/ecom/styles";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { describeColor } from "@/lib/ecom/main-color";
import { buildFramingBlock } from "@/lib/ecom/framing";
import type { EcomAnglePolicy, EcomProductAnalysis, EcomReferenceDigest, EcomReferenceMode, EcomSubjectAnchor, EcomSubjectBox, EcomSubjectScale } from "@/types/ecom";

type DigestTextField = "scene" | "lighting" | "composition" | "texture";

/** 每种拆解模式允许写哪些字段，参考图不能越权覆盖。 */
const MODE_FIELDS: Record<EcomReferenceMode, string[]> = {
    style: ["scene", "lighting", "composition", "palette", "texture", "avoid"],
    scene: ["scene", "lighting"],
    layout: ["composition"],
    color: ["palette"],
    texture: ["texture"],
};

/** 有按键 / 接口 / 指示灯的产品，单独锁一次控件布局。 */
const CONTROL_CATEGORIES: EcomCategoryId[] = ["remote", "presenter", "mini-keyboard", "audio", "power", "smart-home"];

function mergeText(digests: EcomReferenceDigest[], field: DigestTextField) {
    for (const digest of digests) {
        if (!MODE_FIELDS[digest.mode].includes(field)) continue;
        const value = digest[field];
        if (value?.trim()) return value.trim();
    }
    return "";
}

function mergePalette(digests: EcomReferenceDigest[], fallback: EcomPalette): EcomPalette {
    for (const digest of digests) {
        if (!MODE_FIELDS[digest.mode].includes("palette")) continue;
        if (digest.palette) return { name: fallback.name, ...digest.palette };
    }
    return fallback;
}

function mergeAvoid(digests: EcomReferenceDigest[]) {
    return Array.from(new Set(digests.filter((item) => MODE_FIELDS[item.mode].includes("avoid")).flatMap((item) => item.avoid ?? [])));
}

export type BuildEcomPromptInput = {
    analysis: EcomProductAnalysis;
    style: EcomStyle;
    angle: EcomAngleId;
    palette: EcomPalette;
    /** 参考图拆解结果，按上传顺序；同一字段取第一份非空值。 */
    digests?: EcomReferenceDigest[];
    /** 默认保角：只换环境，不重投影产品。 */
    anglePolicy?: EcomAnglePolicy;
    /** 参考图是否也随请求提交（需模型支持多图），决定是否声明参考图的角色。 */
    withReferenceImage?: boolean;
    /** 实际随请求提交的参考图数量（1~3），缺省时由 withReferenceImage 推导为 1 或 0。 */
    referenceImageCount?: number;
    /**
     * 是否保留风格自带的承托物（亚克力垫块 / 石膏台 / 展示台）。
     * 关掉时明确下「产品直接落在场景表面上」，否则模型会自己补一块板出来。
     */
    showRiser?: boolean;
    /**
     * 操作者手写的补充描述。只做「场景 / 道具 / 氛围」的加法，
     * 并在 prompt 里显式声明它不得覆盖产品锁、品牌与配色锁。
     * 空字符串必须等于不传，保证不填时提示词与旧版逐字一致。
     */
    extraPrompt?: string;
    /** 成片比例，例如 "3:4"；只用于构图块，缺省时按方图算。 */
    frameRatio?: string;
    /** 产品占比档位，auto 表示跟随风格（不写构图块）。 */
    subjectScale?: EcomSubjectScale;
    /** 产品落点，center 为默认（不干预）。 */
    subjectAnchor?: EcomSubjectAnchor;
    /** 画布上拖出来的自由构图框；给了就按精确百分比写，压过 subjectScale / subjectAnchor。 */
    subjectBox?: EcomSubjectBox | null;
    /** 输入图已经按框合成过（产品已在正确位置），此时构图块改为「保持这个布局」而不是「摆成这个布局」。 */
    framingLocked?: boolean;
    /** 合成画布给出的产品四边百分比，让 `[Framing]` 明确写清上下左右留白。 */
    frameRect?: { left: number; top: number; width: number; height: number } | null;
};

/** 补充描述的字数上限。再长也不该出现：多出来的通常是自相矛盾的要求。 */
export const ECOM_EXTRA_PROMPT_MAX = 400;

const CJK_CHAR = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/;

/** 把多行手写内容压成一段，避免 prompt 里出现裸露换行打断区块结构。 */
export function normalizeExtraPrompt(text?: string) {
    const joined = (text ?? "").replace(/[ \t]+/g, " ").replace(/\s*\n+\s*/g, (match: string, offset: number, whole: string) => {
        // 中文换行本来不加空格，硬塞一个空格会让句子读起来断掉；西文之间必须留空格
        const before = whole[offset - 1] ?? "";
        const after = whole[offset + match.length] ?? "";
        return CJK_CHAR.test(before) && CJK_CHAR.test(after) ? "" : " ";
    });
    return joined.trim().slice(0, ECOM_EXTRA_PROMPT_MAX);
}

/**
 * 粗判补充描述是不是在改产品本体（改色 / 改 logo / 换材质 / 加文字）。
 * 只用来在界面上给一句提醒，不拦截、不删词——拦截会让人以为自己的输入没生效。
 * 宁可漏判也不要误报：像「桌面换成金属材质」这种说的是场景，不该被提醒。
 */
const PRODUCT_EDIT_HINTS = [
    /(?:产品|机身|外壳|外观)[^。；\n]{0,6}(?:改|换|变|涂|喷|调)/,
    /(?:改|换|变)[^。；\n]{0,4}(?:产品|机身|外壳)/,
    /(?:去掉|删除|拿掉|抹掉|移除|擦掉)[^。；\n]{0,4}(?:logo|标志|文字|标签|丝印)/i,
    /(?:加|添)[^。；\n]{0,6}(?:logo|标志|水印|文字|标签)/i,
    /重新设计(?:产品|机身|外观|外形)/,
    /\b(?:change|recolor|repaint|restyle)\b[^.]{0,24}\b(?:product|body|housing|shell)\b/i,
    /\b(?:change|swap|alter|remove|erase|delete|add)\b[^.]{0,16}\b(?:logo|watermark)\b/i,
    /\b(?:remove|erase|delete|add)\b[^.]{0,16}\b(?:text|label|lettering)\b/i,
];

export function looksLikeProductEdit(text?: string) {
    const value = (text ?? "").trim();
    if (!value) return false;
    return PRODUCT_EDIT_HINTS.some((pattern) => pattern.test(value));
}

/**
 * 保角模式的单机位透视指令：按已识别出的明确几何机位下发单一空间约束，
 * 避免四选一条件句被配方里的平视背景道具（显示器、背墙、薄圆盘）压过去。
 */
const KEEP_ANGLE_PERSPECTIVE: Partial<Record<EcomAngleId, string>> = {
    "high-45":
        "Camera elevation is a high 35–45° downward angle looking steeply down onto the surface. The continuous support surface must fill the frame behind the product all the way toward the top edge, with the horizon above the top edge of the frame — never draw a horizontal table-wall seam cutting across the middle of the frame. Render every prop, cast shadow and riser from this exact same 35–45° downward angle (showing wide top surfaces, never eye-level vertical backdrops, distant upright monitors/walls, or thin edge-on discs).",
    "top-down":
        "Camera elevation is a straight-down 90° overhead flat-lay angle. The entire background is a flat overhead surface plane with zero horizon line, zero vertical walls and zero upright side-viewed objects; every prop and riser is seen strictly from directly above.",
    "front-eye":
        "Camera elevation is a straight-on eye-level view near product mid-height. Render the support surface, riser, horizon line and background elements from that exact same eye-level perspective.",
    "three-quarter":
        "Camera elevation is a near eye-level three-quarter view. Match the support surface, riser, horizon height and background vanishing points to that exact same camera elevation.",
    "low-angle":
        "Camera elevation is a low angle looking slightly upward from below product mid-height. Keep the horizon low and render the support surface, riser and background from that same upward-looking perspective.",
};

function keepAngleDirective(angle: EcomAngleId | undefined, productLabel: string) {
    const specific = angle ? KEEP_ANGLE_PERSPECTIVE[angle] : undefined;
    if (specific) return specific;
    return `Infer the exact camera elevation, horizon line and vanishing points directly from ${productLabel}'s own visible top/bottom surfaces and converging edges, and render the entire new environment — support surface, any riser, horizon height, background props and contact shadows — from that exact same single camera.`;
}

export function buildEcomPrompt({ analysis, style, angle, palette, digests = [], anglePolicy = "keep", withReferenceImage = false, referenceImageCount, showRiser = false, extraPrompt = "", frameRatio = "1:1", subjectScale = "auto", subjectAnchor = "center", subjectBox = null, framingLocked = false, frameRect = null }: BuildEcomPromptInput) {
    const productLabel = imageReferenceLabel(0);
    const refCount = referenceImageCount ?? (withReferenceImage ? 1 : 0);
    const referenceLabels = Array.from({ length: Math.max(0, refCount) }, (_, idx) => imageReferenceLabel(idx + 1));
    const angleSpec = findEcomAngle(angle);
    const envPalette = mergePalette(digests, palette);
    const sceneText = mergeText(digests, "scene");
    const lightingText = mergeText(digests, "lighting");
    const compositionText = mergeText(digests, "composition");
    const textureText = mergeText(digests, "texture");
    const itemCount = Math.max(1, Math.round(analysis.itemCount ?? 1));
    const multiItem = itemCount > 1;
    const framingBlock = buildFramingBlock({
        ratio: frameRatio,
        scale: subjectScale,
        anchor: subjectAnchor,
        box: subjectBox,
        frameRect,
        noun: multiItem ? "the whole group" : "the product",
        locked: framingLocked,
        imageLabel: productLabel,
    });
    const manualFraming = Boolean(framingBlock);
    const detectedAngle = (analysis.angleConfidence ?? 1) >= 0.55 ? analysis.angle : undefined;
    const effectiveAngle = anglePolicy === "change" && angleSpec ? angleSpec.id : detectedAngle;
    const overheadView = effectiveAngle === "high-45" || effectiveAngle === "top-down";
    // 展示台是场景道具，不是产品的一部分；关掉时必须显式禁止，否则模型会自己补一块板
    const riserText = showRiser ? (style.riser ?? "").trim() : "";
    const supportBlock = riserText
        ? `[Support]\nThe product sits on ${riserText}. That riser is a scene prop outside the product: never merge it into the product body, never enlarge it beyond the product footprint, and never let it hide or replace the product's own base.${overheadView ? ` Render the riser from the exact same overhead camera angle as ${productLabel}, showing its broad top face in steep perspective — never draw a thin flat eye-level disc or edge-on rim.` : ` Match the riser's perspective depth strictly to the camera elevation of ${productLabel}.`}${manualFraming ? " Place the riser strictly beneath the product's locked bottom edge (if the product sits close to the bottom edge, crop the lower portion of the riser at the frame border — never lift, shrink or re-centre the product to show the whole riser)." : ""}`
        : `[Support]\nThe product rests directly on the scene surface on its own base. Do not add any riser, pedestal, plinth, display stand, acrylic block, tray, slab or platform under or behind the product. Flat coverings that the scene itself calls for — a mat, cloth, rug or paper — are fine, but they must stay flat on the surface and never be raised into a block.`;
    /*
     * 一张图里摆多件（套装 / 多 SKU / 组合图）时，原来的提示词只锁「一件」：识别只挑一件当 subject，
     * [Product lock] 写死 one unique product instance，[Avoid] 还禁 duplicated product，
     * 模型于是把其余几件当多余元素删掉——这就是「多产品图只出一个产品」的来源。
     * 件数 > 1 时下面几段整段换成「整组都要保留」；单件路径的提示词逐字不变。
     */
    const itemRoster = multiItem && analysis.items?.length ? `\nThe units in ${productLabel} are: ${analysis.items.slice(0, itemCount).join(", ")}. Keep each one recognisable as itself.` : "";
    /*
     * 多件图里 "duplicated product" 会被读成「不许出现相同的第二件」，与「整组都要保留」正面冲突，
     * 所以整条替换而不是叠加；风格/品类自带的同一条也一并摘掉。
     */
    const baseAvoid = multiItem ? ["missing product unit", "extra product unit", "merged product units", "regrouped product units", "only one product shown"] : ["duplicated product"];
    const inheritedAvoid = [...style.avoid, ...(analysis.avoid ?? []), ...mergeAvoid(digests)].filter((item) => !(multiItem && /^duplicated product$/i.test(item.trim())));
    const avoid = Array.from(
        new Set([
            ...baseAvoid,
            "distorted geometry",
            "stretched or squashed proportions",
            "invented texture or invented details",
            // 结构件与装配状态是「纹理」和「按键数量」都盖不住的另一类错误
            "added hardware or attachment loop",
            "floating or half-fitted part",
            "mismatched perspective between product and scene",
            ...(overheadView ? ["eye-level horizon line", "horizontal table-wall seam behind the product"] : []),
            "changed surface finish",
            "extra or missing buttons",
            "altered logo",
            "extra text",
            "watermark",
            "CGI or 3D render look",
            "blown-out highlights",
            ...(riserText ? [] : ["riser", "pedestal", "display stand", "acrylic block under the product"]),
            ...inheritedAvoid,
        ]),
    );

    const productShape = [analysis.subject, analysis.structure].filter(Boolean).join(" — ");
    /*
     * 手写补充只做场景层的加法，而不是替换风格。
     * 说「the scene described above」而不是「this style」：参考图拆解出来的场景也拼在 [Scene] 里，
     * 只提风格会让「有参考图时这句还算不算数」变成模糊地带。
     * 同时给出场景层的优先级——道具/桌面/氛围以手写为准，其余仍听上面，避免参考图与手写各说一套。
     */
    const extraText = normalizeExtraPrompt(extraPrompt);
    /*
     * 有风格把「props / decorative elements」整条写进 [Avoid]（如纯净白底），而 [Avoid] 是最后一段，
     * 手写补充要加道具就会跟它正面冲突。这时只在 [Avoid] 行尾开一个具名例外，
     * 不删原禁区——没用这个功能的人拿到的提示词一个字都不变。
     * 只认「整条禁道具」，不认 "busy props" / "cluttered props" 这类限量描述：
     * 那是嫌多不是嫌有，交给下面那句 "Props stay secondary" 管就够了。
     */
    const BLANKET_PROPS_BAN = /^(?:no\s+)?(?:props|decorative elements)$/i;
    const propsConflict = Boolean(extraText) && avoid.some((item) => BLANKET_PROPS_BAN.test(item.trim()));
    const avoidBlock = `[Avoid]\n${avoid.join(", ")}${propsConflict ? " (the props named in [Operator notes] are allowed and expected — these bans do not apply to them)" : ""}`;
    const extraBlock = extraText
        ? `[Operator notes]\nOn top of the scene described above, the operator asked for: ${extraText}\nApply it as scene staging only — props, surface, background and atmosphere around the product. For those staged elements this note is the most specific instruction and outranks both the style and any scene reference: where they disagree about a prop, a surface or the atmosphere, follow the note for the part it names and keep everything else as described above.${propsConflict ? `\nWhere [Avoid] bans props or decorative elements, that ban does not apply to the props named here — it still applies to any other prop.` : ""}\nProps stay secondary: visually lighter than the product, never in front of it, never covering, cropping or casting a shadow across its front face, and never larger than it in the frame.\nIt can never override [Product lock], [Product finish], [Branding], [Color], [Composition] or [Camera], never puts text, logos, prices or badges into the frame, and never duplicates ${multiItem ? "the units of the set" : "the product"}. If part of it contradicts those blocks, keep ${multiItem ? "the whole set" : "the product"} exactly as in ${productLabel} and apply only the compatible part.`
        : "";
    const scaleHint = findEcomCategory(analysis.category)?.scale.trim() ?? "";
    const keepAnglePerspective = keepAngleDirective(detectedAngle, productLabel);
    const camera =
        anglePolicy === "change" && angleSpec
            ? `${angleSpec.prompt}. Rebuild ${multiItem ? `the same ${itemCount} units as a group` : "the same product"} at this angle, keeping ${multiItem ? "each unit's" : "its"} geometry, proportions, key layout and label positions consistent with ${productLabel}.\nMatch the entire scene — support surface, any riser, horizon height, props and contact shadows — to this exact same camera angle and perspective.`
            : [
                  `Keep the exact camera angle, perspective and lens of ${productLabel}. Do not rotate, re-frame or re-project ${multiItem ? "the group" : "the product"}. Only replace the environment, lighting and color.`,
                  keepAnglePerspective,
                  ...(multiItem ? [`Keep all ${itemCount} units inside the frame at their original spacing — do not spread them apart, stack them or let the edge of the frame crop one away.`] : []),
              ].join("\n");

    const finishText = [analysis.material, analysis.finish].filter(Boolean).join(", ");
    /*
     * 只剩色号时模型几乎读不出颜色：「#CFAFA1」对它是无意义字符，实测暖杏粉被画成
     * 冷玫紫。补一句色相族名，再点名它「不是紫、不是薰衣草」，颜色才咬得住。
     * 拿不到主色时整句不出现，[Color] 与旧版逐字一致。
     */
    const colorAnchor = describeColor(analysis.mainColor);
    const colorAnchorSentence = colorAnchor ? ` The body colour is ${colorAnchor.family} — ${colorAnchor.note}. It is not ${colorAnchor.wrong.slice(0, 3).join(", not ")}. Whatever colour the set carries, it never shifts the product's own hue toward any of those.` : "";
    // 只要用户主动定了构图（无论 42% / 60% / 76%），[Scale] 与 [Scene] 都不能再催模型拉远镜头塞道具，否则会把主体缩回小图并居中
    const tightFraming = manualFraming && ((subjectBox ? subjectBox.w >= 65 : false) || subjectScale === "large");
    /*
     * 单件与多件的产品锁分开写，而不是在单件那句后面追加一句：
     * "one unique product instance" 和「保留整组」是互相矛盾的，追加只会让模型挑一条听。
     */
    /*
     * 产品锁一直只防「拆」不防「没装好」和「多出来」。
     *
     * 出图里键帽悬在机身上方 3-5mm、下面露出白色轴座，机身右端还凭空多出一个挂环。
     * 这在客制化 / 精密品类眼里等同于半成品或缺件，但原措辞只说了
     * 「每个可见件都属于产品，不许拆成独立底座」——防的是把部件卸下来当垫块，
     * 模型于是认为「件数对、位置对」就已完成任务。
     *
     * 两段共用同一个常量：单件与多件路径各写一份，迟早改一处漏一处。
     * `already visible in image1` 这个限定不能省——裸轴键盘、透明外壳本来就是露轴的，
     * 一刀切禁「露轴体」会把真实产品的特征当成错误抹掉。
     */
    const assemblyLock = [
        `Every part that is attached in ${productLabel} must read as fully assembled and fully seated: keycaps sit flush down on their stems, covers and panels are closed, feet and connectors are in place.`,
        `Never render a part floating above its seat, lifted, half-fitted or pushed apart, and never expose a stem, switch housing, spring, screw hole or fastener that is not already visible in ${productLabel}.`,
        `Do not invent hardware: no hanging loop, strap lug, handle, hook, clasp, extra port, extra seam, screw or bracket that ${productLabel} does not have — anything that reads as a separate part must already exist in ${productLabel}.`,
    ].join("\n");

    const productLock = multiItem
        ? `[Product lock]\n${productLabel} holds ${itemCount} separate product units and every one of them must be rendered: same count (${itemCount}), same models, same relative sizes, same grouping and same placement in the frame.\nDo not add, drop, merge, duplicate, replace or redesign any unit. Showing only part of the set is a failure, and so is inventing a unit that is not in ${productLabel}.\nEach unit keeps its own silhouette, component count and proportions, and never degrades into a background prop, a reflection or a piece of scenery.\nKeep the width-to-height ratio, thickness, corner radius, seams and parting lines of every unit exactly as photographed. Never stretch, squash, thin or fatten any body.\nEvery visible piece belongs to its own unit — its own base, bottom plate, feet, trim, bezel, panel or attached cable. Keep each piece in place, in its own shape and its own colour, and never detach one of them into a separate stand, plinth or platform.\n${assemblyLock}${productShape ? `\n${productShape}` : ""}${itemRoster}`
        : `[Product lock]\nKeep the exact same product as ${productLabel}: same silhouette, same component count, same proportions, one unique product instance.\nDo not add, duplicate, replace or redesign it.\nKeep its width-to-height ratio, thickness, corner radius, seams and parting lines exactly as photographed. Never stretch, squash, thin or fatten the body.\nEvery visible piece belongs to the product — its own base, bottom plate, feet, trim, bezel, panel or attached cable. Keep each piece in place, in its own shape and its own colour, and never detach one of them into a separate stand, plinth or platform.\n${assemblyLock}${productShape ? `\n${productShape}` : ""}`;

    const blocks = [
        `[Priority]\nPreserving ${multiItem ? `the product set in ${productLabel} — all ${itemCount} units —` : `the product in ${productLabel}`}${framingLocked ? " at its exact pixel position and size" : ""} outranks every instruction below. Where the scene, lighting, props, riser or style request conflicts with keeping ${multiItem ? "the set" : "the product"}${framingLocked ? " locked in place" : " intact"}, keep ${multiItem ? "the set" : "the product"}${framingLocked ? " at its exact position and size" : ""} and soften or crop the conflict.`,
        `[Image roles]\n${productLabel} = ${framingLocked ? `${multiItem ? `the set of ${itemCount} products` : "the product"} ALREADY positioned at its exact final coordinates and size on a white placeholder canvas — treat this as an in-place background replacement and replace only the surrounding white canvas.` : multiItem ? `the set of ${itemCount} products to preserve, all of them.` : "the product to preserve."}${referenceLabels.length ? ` ${referenceLabels.join(", ")} = environment reference only, never use ${referenceLabels.length > 1 ? "them" : "it"} as the subject.` : ""}`,
        productLock,
        `[Product finish]\nKeep the original material and surface finish${finishText ? `: ${finishText}` : ""}. Preserve the original highlight position, intensity and surface grain.\nA matte surface stays matte, a brushed surface keeps its grain direction, a glossy surface keeps its reflection shape. Never change the finish, over-polish the surface, or swap one material for another.`,
        `[Branding]\nKeep every logo, label, print and its position unchanged. Do not add new text, price tags, badges or promotional marks, and never invent characters that are not in ${productLabel}.${analysis.labelText ? `\nThe visible text on the product reads "${analysis.labelText}" — reproduce it without alteration.` : ""}`,
        ...(CONTROL_CATEGORIES.includes(analysis.category)
            ? [`[Controls]\nKeep the exact key count, keycap legends, port count and indicator light positions of ${productLabel}. Do not add, remove, merge, relabel or relocate any button, port, switch or light.`]
            : []),
        `[Camera]\n${camera}`,
        // 紧跟机位：取景（多大、放哪）与机位是同一层的画面指令，用户手动定了构图后不再下发冲突的 [Composition]
        ...(framingBlock ? [framingBlock] : []),
        ...(scaleHint
            ? [
                  manualFraming
                      ? `[Scale]\nReal-world size: ${scaleHint}. Express that real-world scale strictly through fine material grain, subtle surface texture and shallow depth of field — NEVER zoom out, shrink or shift the product away from the locked [Framing] box to fit props or more tabletop.`
                      : `[Scale]\nReal-world size: ${scaleHint}. Sell that scale through the support surface, nearby props and depth of field. Never render it at appliance scale, and never shrink it to a miniature.`,
              ]
            : []),
        `[Scene]\n${style.scene}${sceneText ? ` ${sceneText}` : ""}\nScene elements stay behind and around ${multiItem ? "the group" : "the product"}, never covering ${multiItem ? "any unit's" : "its"} front face.${tightFraming ? " Because the framing is a tight close-up, only let the background surface, light falloff and softly blurred prop edges peek around the product — never pull the camera back to fit full props." : manualFraming ? " Place props strictly in the open area around the locked product (cropped at the frame edges if needed) — never zoom out, shrink or re-centre the product to fit props." : ""}${overheadView ? " Camera perspective outranks distant eye-level background props: if the scene mentions upright distant items (such as a vertical wall, window, curtain, cyc backdrop or standing monitor) that only appear at eye level, omit them or show only the continuous surface, cast shadows and overhead-viewed edges visible from above — never drop the camera down to eye level." : ""}`,
        supportBlock,
        // 放在场景块之后、光线块之前：位置就在它要修饰的内容旁边，模型不会把它当成全局改图指令
        ...(extraBlock ? [extraBlock] : []),
        `[Lighting]\n${style.lighting}${lightingText ? ` ${lightingText}` : ""}`,
        `[Color]\nKeep ${multiItem ? "every unit's body color" : "the product body color"} exactly as in ${productLabel}${analysis.mainColor ? ` (${analysis.mainColor})` : ""}; do not shift ${multiItem ? "their hue" : "its hue"}, saturate ${multiItem ? "them" : "it"} or add gradients onto ${multiItem ? "them" : "it"}.${colorAnchorSentence}\nMulti-part colouring must survive: if the product has a differently coloured base, panel, trim or keycap set, keep every part in its own original colour and never pull those parts toward the environment palette.\nEnvironment: ${envPalette.main} dominant, ${envPalette.sub} secondary, ${envPalette.accent} accent.`,
        // 用户主动指定构图时省略配方自带的 [Composition]，避免两套构图指令在同一个 prompt 里打架；自动构图时明确相机高度仍以 [Camera] 为准，防止老自建配方或参考图构图词反压透视
        ...(framingBlock
            ? []
            : [
                  `[Composition]\n${compositionText || style.composition}${anglePolicy === "keep" ? "\nFollow [Camera] for camera height, elevation and horizon — ignore any conflicting camera angle wording in the composition note above." : ""}`,
              ]),
    ];
    if (textureText) blocks.push(`[Env surface]\n${textureText} — applies to the background and support surface only, never to the product.`);
    blocks.push(
        `[Style]\n${style.keywords.join(", ")}`,
        `[Realism]\nPhotographic product photography shot on a real camera with a real lens. Keep natural micro-imperfections such as soft uneven reflections, faint material grain and true contact shadows. No CG or 3D-render look, no illustration, no plastic AI smoothing, no HDR over-processing.`,
        avoidBlock,
    );
    return blocks.join("\n\n");
}
